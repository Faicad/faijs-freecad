#!/usr/bin/env node
/**
 * 对拍门禁单样本 worker：在**独立进程**里跑完一个样本的 fcstd → faijs → fcstd 与几何比对，
 * 把结果以单行 JSON 打到 stdout（`__GATE_RESULT__ {...}`）。
 *
 * 为什么必须独立进程：faijs/occt-wasm 的内核是进程级单例，个别样本的失败（如 063 的
 * circularPattern fuseAll）会让 wasm 堆直接 OOM（实测 RSS 280MB → 4.2GB），同进程后续
 * 样本全部误报 `fromBREP: std::bad_alloc`。父进程每样本 spawn 一次即可彻底隔离。
 *
 * 判据（几何一致性，容差）：solids 数相等；体积相对误差 ≤ 1e-6 且绝对误差 ≤ 1e-6 mm³；
 * 重心每轴绝对误差 ≤ 1e-4 mm、表面积相对误差 ≤ 1e-5；松包围盒每轴绝对误差
 * ≤ max(1e-5, 1e-1 × bbox 尺度)（W4：仅作宏观合理性检查——未裁剪 B-spline
 * 控制凸包在 V1 读入 / V3 读回时可外扩不等，015/016 Body019 差 14.2mm 而体积/
 * 重心/面积差 1e-9 / 1e-7 / 2e-9）。严格几何等价由三个积分不变量承担，不放宽体积门。
 *
 * 比对口径 = **真值根（truth roots）**，不是「每个带 Shape 的对象」：转换器按设计折叠
 * PartDesign Body 链（Body 成员由链尖/终端代表，中间特征不单独出对象），并给带
 * Placement 的图元额外发 `<name>__place`。因此：
 *   - 原档侧只取「未被其它形状对象消费」的实体对象（XML 里的 Link/LinkSub/Group 引用，
 *     排除草图/基准/纯容器作为消费者）——等价于 truth 的 pick_roots（无 FreeCAD 版）；
 *   - 再生成侧取全部实体载体，逐个按 `名字 → 名字__place/__invplace → 度量匹配` 对齐。
 * 这样「Body 链折叠」「克隆二次放置」这类结构性改名不会再被误报为几何缺失。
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
import { effectiveMetricsByObject } from './roundtrip-gate-metrics.mjs';

// 转换产物归档的读取预算：源文档量级而非通用容器缺省（512MB 解压后）。
// 大文档（library/099：源 413MB → 产物解压 618MB）会超过 @faicad/faijs
// io/zip 的缺省上限，旧代码在 readZipEntries(conv.zip) 处直接抛
// "content exceeds limit"，把真实样本误报成 exception。与 rebased-convert-one
// 的 FCSTD_ZIP_CAPS 同口径（可信本仓语料/本仓转换器产物）。
const ZIP_READ_CAPS = { maxEntries: 1_000_000, maxTotalBytes: 2 * 1024 * 1024 * 1024 };

const VOL_REL_TOL = 1e-6;
const VOL_ABS_TOL = 1e-6;
const COM_ABS_TOL = 1e-4;
const AREA_REL_TOL = 1e-5;
const BBOX_ABS_TOL = 1e-5;
const BBOX_SANITY_REL_TOL = 1e-1;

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
    // 零体积退化 solid（保存态残片）不计入 solids，与 _gate-metrics 同口径。
    let solids = 0;
    for (const s of kernel.getSubShapes(handle, 'solid')) {
      let v;
      try {
        const n = Number(kernel.getVolume(s));
        if (Number.isFinite(n)) v = Math.abs(n);
      } catch {
        /* 取不到体积按有效计 */
      }
      if (v === undefined || v > 1e-9) solids++;
    }
    const volume = Math.abs(Number(kernel.getVolume(handle)));
    // 与 roundtrip-gate-metrics.mjs 同口径：取内核松包围盒（precise:false），
    // 避免 occt-wasm 精确极值搜索在 V1 读入 / V3 读回同一 B-spline 旋转面时
    // 给出互相矛盾的外扩结果（library2/015 Body028，见 metrics 模块注释）。
    const b = kernel.getBoundingBox(handle, { precise: false });
    const bbox = [b.xmin, b.ymin, b.zmin, b.xmax, b.ymax, b.zmax];
    let com = null;
    try { const c = kernel.getCenterOfMass(handle); com = [c.x, c.y, c.z]; } catch { /* */ }
    let area = 0;
    try { area = Math.abs(Number(kernel.getSurfaceArea(handle))); } catch { /* */ }
    return { solids, volume, area, com, bbox };
  } finally {
    try {
      if (typeof kernel.release === 'function') kernel.release(handle);
    } catch {
      /* 句柄释放失败不影响度量 */
    }
  }
}

function metricsClose(a, b) {
  if (a.solids !== b.solids) return false;
  if (Math.abs(a.volume - b.volume) > Math.max(VOL_ABS_TOL, VOL_REL_TOL * Math.max(Math.abs(a.volume), Math.abs(b.volume)))) return false;
  const bbTol = Math.max(BBOX_ABS_TOL, BBOX_SANITY_REL_TOL * Math.max(
    1e-9,
    a.bbox[3] - a.bbox[0], a.bbox[4] - a.bbox[1], a.bbox[5] - a.bbox[2],
  ));
  for (let i = 0; i < 6; i++) if (Math.abs(a.bbox[i] - b.bbox[i]) > bbTol) return false;
  // W4：积分型几何不变量（重心 / 表面积）是严格判据，不受 B-spline 控制凸包影响。
  // 内核缺少重心时退回严格 bbox 容差（保守 fail-closed），不放宽。
  if (a.com && b.com) {
    for (let i = 0; i < 3; i++) if (Math.abs(a.com[i] - b.com[i]) > COM_ABS_TOL) return false;
    if (Math.abs(a.area - b.area) > Math.max(VOL_ABS_TOL, AREA_REL_TOL * Math.max(a.area, b.area))) return false;
  } else {
    for (let i = 0; i < 6; i++) if (Math.abs(a.bbox[i] - b.bbox[i]) > BBOX_ABS_TOL) return false;
  }
  return true;
}

const PURE_CONTAINER_TYPES = new Set(['App::Part', 'App::PartGroup', 'App::LinkGroup']);
const DATUM_TYPES = new Set(['App::Line', 'App::Plane', 'App::Point']);
const SKETCH_TYPES = new Set(['Sketcher::SketchObject']);
const NON_CONSUMER_TYPES = new Set([...PURE_CONTAINER_TYPES, ...DATUM_TYPES, ...SKETCH_TYPES]);

function shapeFileOf(o) {
  return o.properties.get('Shape')?.children[0]?.attributes['file']
    ?? o.properties.get('SubShape')?.children[0]?.attributes['file'];
}

/** 复刻 codegen.ts collectShapeObjectLinkRefs 的 XML 面提取（无 FreeCAD 版）。 */
function collectLinkRefs(doc) {
  const refs = new Set();
  const walk = (p) => {
    if (!p) return;
    if (p.tagName === 'Link' && p.attributes.value) refs.add(p.attributes.value);
    if (p.tagName === 'Link' && p.attributes.obj) refs.add(p.attributes.obj);
    if (p.tagName === 'LinkSub' && p.attributes.value) refs.add(p.attributes.value);
    if (p.tagName === 'LinkSub' && p.attributes.obj) refs.add(p.attributes.obj);
    if ((p.tagName === 'XLink' || p.tagName === 'XLinkSub') && p.attributes.name) refs.add(p.attributes.name);
    if (p.tagName === 'Object' && p.attributes.name && Object.keys(p.attributes).some((k) => k === 'link' || k.startsWith('element'))) refs.add(p.attributes.name);
    for (const c of p.children ?? []) walk(c);
  };
  for (const o of doc.objects) {
    if (NON_CONSUMER_TYPES.has(o.type)) continue;
    if (shapeFileOf(o) === undefined) continue;
    for (const p of o.properties.values()) walk(p);
  }
  return refs;
}

/** 原 FCStd：真值根（未被消费的实体对象）→ 度量。 */
async function originalRootMembers(fcstdPath) {
  const data = readFileSync(fcstdPath);
  const unpacked = unpackFcstd(new Uint8Array(data));
  if (!unpacked.ok) throw new Error(`unpack failed: ${unpacked.error.message}`);
  const xml = memberText(unpacked.value, 'Document.xml');
  if (!xml) throw new Error('no Document.xml');
  const parsed = await parseDocumentXml(xml);
  if (!parsed.ok) throw new Error(`Document.xml parse failed: ${parsed.error.message}`);
  const members = unpacked.value.members;
  const solidObjs = [];
  for (const o of parsed.value.objects) {
    if (PURE_CONTAINER_TYPES.has(o.type) || DATUM_TYPES.has(o.type) || SKETCH_TYPES.has(o.type)) continue;
    const file = shapeFileOf(o);
    if (!file) continue;
    const bytes = members.get(file);
    if (!bytes || bytes.length === 0) continue;
    let m;
    try {
      m = brepMetrics(bytes);
    } catch {
      continue;
    }
    if (m.solids > 0) solidObjs.push({ name: o.name, type: o.type, metrics: m });
  }
  const consumed = collectLinkRefs(parsed.value);
  return solidObjs.filter((s) => !consumed.has(s.name));
}

/**
 * 再生成 FCStd：Document.xml + 成员 BREP 递归组装成世界系有效形状再取度量。
 *
 * 不能只读 `<name>.Shape.brp`：带非单位 Placement 的节点缓存里已注入顶层
 * Location（`Locations 1`，见 rehearse.ts applyBrepLocation），而折叠 PartDesign
 * Body 发 `<Body>__bodyplace`（Part::Compound + Links）时 Placement 在容器上、
 * 成员保持局部坐标——只读叶子 brp 会丢容器位移，实测 037/055/078/094/101 全误报。
 * effectiveMetricsByObject 按 FreeCAD 语义（容器递归组合 + 需要时叠加 Placement）
 * 统一求值，并自动跳过已烘焙 Location 的缓存。
 */
async function regeneratedSolidMembers(resEntries) {
  const entries = {};
  for (const [k, v] of Object.entries(resEntries)) entries[k] = v instanceof Uint8Array ? v : new Uint8Array(v);
  const xml = entries['Document.xml'];
  if (!xml) return new Map();
  const parsedDoc = await parseDocumentXml(new TextDecoder().decode(xml));
  if (!parsedDoc.ok) return new Map();
  const eff = effectiveMetricsByObject({ doc: parsedDoc.value, entries, kernel });
  const out = new Map();
  for (const [name, m] of eff) if (m.solids > 0) out.set(name, m);
  return out;
}

const rec = { rel: basename(sample, '.FCStd'), status: 'pass', problems: [] };

/**
 * 已知上游失败登记（xfail 语义，见 scripts/roundtrip-xfail.json）：命中条目的
 * fail 记 xfail 不计失败；样本未按预期失败（pass/skip）则判 xpass=fail，强制
 * 移除过期条目。不得用于掩盖本仓转换回归。
 */
let XFAIL_ENTRIES = [];
try {
  XFAIL_ENTRIES = JSON.parse(readFileSync(new URL('./roundtrip-xfail.json', import.meta.url), 'utf8')).entries ?? [];
} catch {
  /* 无登记文件时按空处理 */
}
function xfailEntryFor(r) {
  const problems = r.problems ?? [];
  return XFAIL_ENTRIES.find((e) => {
    if (e.rel !== r.rel && e.rel !== `${r.rel}.FCStd`) return false;
    if (e.stage && e.stage !== r.stage) return false;
    if (e.callee && !problems.some((p) => String(p).includes(e.callee))) return false;
    if (e.match && !problems.some((p) => new RegExp(e.match).test(String(p)))) return false;
    return true;
  });
}
const problem = (stage, message) => {
  rec.status = 'fail';
  rec.stage = stage;
  rec.problems.push(message);
};
/**
 * 声明式 gap：源档含当前转换器/faijs 尚不支持的语义（convertFcstdFile 不产 zip，
 * 或 convertFaijsToFcstd 抛 FcGapError）。这类样本无法进入几何对拍，记 skip
 * （带原因），不计失败——否则门禁会把「能力边界」当成回归。真实执行期/几何失败仍计 fail。
 */
const skip = (stage, reason) => {
  rec.status = 'skip';
  rec.stage = stage;
  rec.skipReason = reason;
};

try {
  if (!existsSync(sample)) {
    problem('missing', `sample not found: ${sample}`);
  } else {
    // 1) FCStd → faijs
    const conv = await convertFcstdFile(sample);
    if (!conv.ok || !conv.zip) {
      skip('fcstd-to-faijs-gap', `${conv.gaps?.[0]?.reason ?? conv.error ?? 'unknown'}`);
    } else {
      const members = readZipEntries(conv.zip, ZIP_READ_CAPS);
      const codeBytes = members instanceof Map ? members.get('model/main.faijs') : members['model/main.faijs'];
      if (!codeBytes) {
        problem('faijs-to-fcstd', 'no model/main.faijs in product zip');
      } else {
        const code = new TextDecoder().decode(codeBytes);
        const assets = {};
        const modules = {};
        const entriesOf = members instanceof Map ? [...members.entries()] : Object.entries(members);
        for (const [k, v] of entriesOf) {
          if (typeof k === 'string' && /^assets\/.+\.(?:brp|brep)$/i.test(k)) {
            const u8 = v instanceof Uint8Array ? v : new Uint8Array(v);
            assets[basename(k).replace(/\.(?:brp|brep)$/i, '')] = u8;
          } else if (typeof k === 'string' && /^model\/.+\.(?:faijs|fai\.js)$/i.test(k) && k !== 'model/main.faijs' && k !== 'model/main.fai.js') {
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
            skip('faijs-to-fcstd-gap', e.gaps.map((g) => `${g.callee}:${g.reason}`).join('; '));
          } else {
            problem('faijs-to-fcstd', e instanceof Error ? e.message : String(e));
          }
        }

        // 3) 几何一致性：真值根 vs 再生成实体载体（名字 → __place/__invplace → 度量匹配）
        if (res) {
          let roots;
          try {
            roots = await originalRootMembers(sample);
          } catch (e) {
            problem('read-original', e instanceof Error ? e.message : String(e));
            roots = undefined;
          }
          if (roots) {
            const carriers = await regeneratedSolidMembers(res.entries);
            const used = new Set();
            const missing = [];
            for (const root of roots) {
              const named = [
                root.name,
                `${root.name}__place`,
                `${root.name}__invplace`,
                `${root.name}__bodyplace`,
                `${root.name}__chain`,
              ].filter((n) => carriers.has(n) && !used.has(n));
              let hit = named.find((n) => metricsClose(carriers.get(n), root.metrics));
              if (!hit) {
                for (const [n, met] of carriers) {
                  if (used.has(n)) continue;
                  if (metricsClose(met, root.metrics)) { hit = n; break; }
                }
              }
              if (hit) used.add(hit);
              else missing.push(`${root.name}(${root.type}) vol=${root.metrics.volume.toFixed(4)} bbox=[${root.metrics.bbox.map((v) => v.toFixed(3)).join(',')}]`);
            }
            for (const m of missing) problem('geometry', `root not reproduced: ${m}`);
            rec.detail = {
              roots: roots.length,
              regenerated: carriers.size,
              matched: roots.length - missing.length,
              missing,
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
{
  const xf = xfailEntryFor(rec);
  if (xf && rec.status === 'fail') {
    rec.status = 'xfail';
    rec.xfailReason = `${xf.reason} (${xf.issue})`;
  } else if (xf && rec.status !== 'fail') {
    // 登记的上游失败没有复现（样本转 pass/skip）⇒ 条目已过期，必须移除。
    rec.status = 'fail';
    rec.stage = 'xpass';
    rec.problems = [`known-upstream-failure entry did not reproduce; remove ${rec.rel} from scripts/roundtrip-xfail.json (${xf.issue})`];
  }
}
console.log(`__GATE_RESULT__ ${JSON.stringify(rec)}`);
