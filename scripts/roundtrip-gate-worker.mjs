#!/usr/bin/env node
/**
 * 对拍门禁单样本 worker：在**独立进程**里跑完一个样本的 fcstd → faijs → fcstd 与几何比对，
 * 把结果以单行 JSON 打到 stdout（`__GATE_RESULT__ {...}`）。
 *
 * 为什么必须独立进程：faijs/occt-wasm 的内核是进程级单例，个别样本的失败（如 063 的
 * circularPattern fuseAll）会让 wasm 堆直接 OOM（实测 RSS 280MB → 4.2GB），同进程后续
 * 样本全部误报 `fromBREP: std::bad_alloc`。父进程每样本 spawn 一次即可彻底隔离。
 *
 * 用法：node scripts/roundtrip-gate-worker.mjs --sample <abs.fcstd>
 */
import '@faicad/faijs';
import { existsSync, readFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { convertFaijsToFcstd } from '../dist/to-fcstd/convert.js';
// 先加载 to-fcstd 入口后再进 convert.js：@faicad/faijs 0.51.2 的 ESM 命名空间
// 存在循环初始化，顺序错误会在 api-namespace.js 抛 sketchOnPlane TDZ。
import { convertFcstdFile } from '../dist/convert.js';
import { unpackFcstd, memberText, parseDocumentXml } from '../dist/index.js';
import { FcGapError } from '../dist/to-fcstd/ir.js';
import { readZipEntries } from '@faicad/faijs/io/zip';
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';

const VOL_REL_TOL = 1e-6;
const VOL_ABS_TOL = 1e-6;
const BBOX_ABS_TOL = 1e-5;

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const sample = resolve(arg('--sample', ''));

const kernel = await initOcctWasm();

/** 读 BREP 文本的精确度量：solids 数、体积、包围盒。 */
function brepMetrics(bytes) {
  const text = new TextDecoder('utf-8').decode(bytes);
  const handle = kernel.fromBREP(text);
  if (handle === undefined || handle === null) throw new Error('fromBREP returned no handle');
  try {
    const solids = kernel.getSubShapes(handle, 'solid').length;
    const volume = Math.abs(Number(kernel.getVolume(handle)));
    const b = kernel.getBoundingBox(handle);
    const bbox = [b.xmin, b.ymin, b.zmin, b.xmax, b.ymax, b.zmax];
    return { solids, volume, bbox };
  } finally {
    try {
      if (typeof kernel.release === 'function') kernel.release(handle);
    } catch {
      /* 句柄释放失败不影响度量 */
    }
  }
}

/** 原 FCStd：对象名 → Shape/SubShape 成员字节（仅取有实体者）。 */
async function originalSolidMembers(fcstdPath) {
  const data = readFileSync(fcstdPath);
  const unpacked = unpackFcstd(new Uint8Array(data));
  if (!unpacked.ok) throw new Error(`unpack failed: ${unpacked.error.message}`);
  const xml = memberText(unpacked.value, 'Document.xml');
  if (!xml) throw new Error('no Document.xml');
  const parsed = await parseDocumentXml(xml);
  if (!parsed.ok) throw new Error(`Document.xml parse failed: ${parsed.error.message}`);
  const members = unpacked.value.members;
  const out = new Map();
  for (const obj of parsed.value.objects) {
    const file = obj.properties.get('Shape')?.children[0]?.attributes['file']
      ?? obj.properties.get('SubShape')?.children[0]?.attributes['file'];
    if (!file) continue;
    const bytes = members.get(file);
    if (!bytes || bytes.length === 0) continue;
    let m;
    try {
      m = brepMetrics(bytes);
    } catch {
      continue;
    }
    if (m.solids > 0) out.set(obj.name, m);
  }
  return out;
}

/** 再生成 FCStd：`<name>.Shape.brp` → 度量。 */
function regeneratedSolidMembers(entries) {
  const out = new Map();
  for (const [k, v] of Object.entries(entries)) {
    const m = /^(.+)\.Shape\.brp$/.exec(k);
    if (!m) continue;
    let metrics;
    try {
      metrics = brepMetrics(v);
    } catch {
      continue;
    }
    if (metrics.solids > 0) out.set(m[1], metrics);
  }
  return out;
}

const rec = { rel: basename(sample, '.FCStd'), status: 'pass', problems: [] };
const problem = (stage, message) => {
  rec.status = 'fail';
  rec.stage = stage;
  rec.problems.push(message);
};

try {
  if (!existsSync(sample)) {
    problem('missing', `sample not found: ${sample}`);
  } else {
    // 1) FCStd → faijs
    const conv = await convertFcstdFile(sample);
    if (!conv.ok || !conv.zip) {
      problem('fcstd-to-faijs', `convert failed: ${conv.gaps?.[0]?.reason ?? conv.error ?? 'unknown'}`);
    } else {
      const members = readZipEntries(conv.zip);
      const codeBytes = members instanceof Map ? members.get('model/main.fai.js') : members['model/main.fai.js'];
      if (!codeBytes) {
        problem('faijs-to-fcstd', 'no model/main.fai.js in product zip');
      } else {
        const code = new TextDecoder().decode(codeBytes);
        const assets = {};
        const modules = {};
        const entriesOf = members instanceof Map ? [...members.entries()] : Object.entries(members);
        for (const [k, v] of entriesOf) {
          if (typeof k === 'string' && /^assets\/.+\.(?:brp|brep)$/i.test(k)) {
            const u8 = v instanceof Uint8Array ? v : new Uint8Array(v);
            assets[basename(k).replace(/\.(?:brp|brep)$/i, '')] = u8;
          } else if (typeof k === 'string' && /^model\/.+\.fai\.js$/i.test(k) && k !== 'model/main.fai.js') {
            const rel = k.slice('model/'.length);
            const text = new TextDecoder().decode(v instanceof Uint8Array ? v : new Uint8Array(v));
            modules[rel] = text;
            modules[`./${rel}`] = text;
          }
        }

        // 2) faijs → FCStd
        let res;
        try {
          res = await convertFaijsToFcstd(code, { label: basename(sample, '.FCStd'), assets, modules });
        } catch (e) {
          if (e instanceof FcGapError) {
            problem('faijs-to-fcstd-gap', e.gaps.map((g) => `${g.callee}:${g.reason}`).join('; '));
          } else {
            problem('faijs-to-fcstd', e instanceof Error ? e.message : String(e));
          }
        }

        // 3) 几何一致性：原档 vs 再生成档，逐实体载体对象比对
        if (res) {
          let origMembers;
          try {
            origMembers = await originalSolidMembers(sample);
          } catch (e) {
            problem('read-original', e instanceof Error ? e.message : String(e));
            origMembers = undefined;
          }
          if (origMembers) {
            const regenMembers = regeneratedSolidMembers(res.entries);
            for (const [name, om] of origMembers) {
              const rm = regenMembers.get(name);
              if (!rm) {
                problem('geometry', `object ${name}: missing solid shape in regenerated FCStd`);
                continue;
              }
              if (rm.solids !== om.solids) {
                problem('geometry', `object ${name}: solids ${rm.solids} vs original ${om.solids}`);
                continue;
              }
              const dv = Math.abs(rm.volume - om.volume);
              const vmax = Math.max(Math.abs(rm.volume), Math.abs(om.volume));
              if (dv > Math.max(VOL_ABS_TOL, VOL_REL_TOL * vmax)) {
                problem('geometry', `object ${name}: volume ${rm.volume} vs original ${om.volume} (diff ${dv.toExponential(3)})`);
                continue;
              }
              for (let i = 0; i < 6; i++) {
                if (Math.abs(rm.bbox[i] - om.bbox[i]) > BBOX_ABS_TOL) {
                  problem('geometry', `object ${name}: bbox[${i}] ${rm.bbox[i]} vs original ${om.bbox[i]}`);
                  break;
                }
              }
            }
            rec.detail = {
              originalSolids: origMembers.size,
              regeneratedSolids: regenMembers.size,
              compared: [...origMembers.keys()].filter((n) => regenMembers.has(n)).length,
            };
          }
        }
      }
    }
  }
} catch (e) {
  problem('exception', e instanceof Error ? e.message : String(e));
}
if (rec.status === 'fail' && !rec.stage) rec.stage = 'unknown';
console.log(`__GATE_RESULT__ ${JSON.stringify(rec)}`);
