#!/usr/bin/env node
/**
 * fcstd → faijs → fcstd 对拍门禁（几何一致性）。
 *
 * 链路：对每个 FCStd 样本
 *   1. `convertFcstdFile`（FCStd → .fai.zip）；
 *   2. 取 `model/main.fai.js` + `assets/*.brp` + `model/*.fai.js`；
 *   3. `convertFaijsToFcstd`（.fai.js → FCStd）；
 *   4. 用 occt-wasm 分别读「原 FCStd 各对象的 Shape .brp」与「再生成 FCStd 的
 *      `<name>.Shape.brp`」，逐对象比对 solids 数 / 精确体积 / 包围盒。
 *
 * 判据（容差）：solids 数必须相等；体积相对误差 ≤ 1e-6 且绝对误差 ≤ 1e-6 mm³；
 * 包围盒每轴绝对误差 ≤ 1e-5 mm（BREP 重写噪声量级，远小于任何真实几何差异）。
 *
 * 该门禁**不依赖 FreeCAD**：读回走 faijs 自带的 occt-wasm，Linux CI 与 Windows
 * 本地同一条路径、同一判据（开发期另可用 scripts/to-fcstd-roundtrip.mjs 走真实
 * freecadcmd 复核）。
 *
 * 用法：
 *   node scripts/roundtrip-gate.mjs [--corpus <FCStd 根>] [--only <清单>]
 *                                  [--all] [--shard i/n]
 *                                  [--limit N] [--report out/roundtrip-gate.json]
 *
 * `--only` 清单：每行一个相对 corpus 的路径（或裸文件名），`#` 开头为注释。
 * 缺省为仓库内通过清单 `scripts/roundtrip-pass.txt`。
 * `--all`：忽略清单，跑 corpus **顶层**全部 `.FCStd`（CI 全库门禁；桶目录里的
 * 归档副本不是独立样本，故只取顶层）。
 * `--shard i/n`：只跑下标满足 `idx % n === i` 的样本（0 基），用于 CI 矩阵分片；
 * 每片把结果写进自己的 --report，由 scripts/roundtrip-gate-summary.mjs 汇总。
 * `--limit N`：只跑清单前 N 项（本地省算力用；CI 不传，跑全量）。
 */
import '@faicad/faijs';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { convertFaijsToFcstd } from '../dist/to-fcstd/convert.js';
// 先加载 to-fcstd 入口后再进 convert.js：@faicad/faijs 0.51.2 的 ESM 命名空间
// 存在循环初始化，顺序错误会在 api-namespace.js 抛 sketchOnPlane TDZ。
import { convertFcstdFile } from '../dist/convert.js';
import { unpackFcstd, memberText, parseDocumentXml } from '../dist/index.js';
import { FcGapError } from '../dist/to-fcstd/ir.js';
import { readZipEntries } from '@faicad/faijs/io/zip';
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const corpus = resolve(arg('--corpus', process.env.FAIJS_FCSTD_CORPUS || join(repoRoot, 'fixtures', 'library')));
const allFlag = process.argv.includes('--all');
const shardArg = arg('--shard', '');
const onlyArg = arg('--only', allFlag ? '' : join(repoRoot, 'scripts', 'roundtrip-pass.txt'));
const limit = Number(arg('--limit', '0')) || Infinity;
const reportPath = arg('--report', join(repoRoot, 'out', 'roundtrip-gate.json'));

const VOL_REL_TOL = 1e-6;
const VOL_ABS_TOL = 1e-6;
const BBOX_ABS_TOL = 1e-5;

if (!existsSync(corpus)) {
  console.error(`corpus not found: ${corpus}`);
  process.exit(2);
}
if (!allFlag && !existsSync(onlyArg)) {
  console.error(`pass list not found: ${onlyArg}`);
  process.exit(2);
}

/** 读通过清单：相对 corpus 的路径或裸文件名；`#` 注释、空行忽略。 */
function readList(file) {
  return readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => l.replaceAll('\\', '/'));
}

/** `--all`：corpus 顶层的全部 `.FCStd`（桶目录里的归档副本不重复计入）。 */
function listCorpus(corpusDir) {
  return readdirSync(corpusDir)
    .filter((name) => /\.FCStd$/i.test(name))
    .sort()
    .map((name) => ({ rel: name, abs: resolve(corpusDir, name) }));
}

// 分片：idx % n === i（0 基）；非法写法直接报错退出，避免静默跑成全量。
let shard = null;
if (shardArg) {
  const m = /^(\d+)\/(\d+)$/.exec(shardArg);
  if (!m) {
    console.error(`bad --shard "${shardArg}" (want "i/n", 0-based)`);
    process.exit(2);
  }
  shard = { index: Number(m[1]), total: Number(m[2]) };
  if (shard.index >= shard.total) {
    console.error(`bad --shard "${shardArg}": index must be < total`);
    process.exit(2);
  }
}

const allTargets = allFlag
  ? listCorpus(corpus)
  : readList(onlyArg).map((rel) => ({ rel: rel.replace(/^\.\//, ''), abs: resolve(corpus, rel) }));

const targets = allTargets.slice(0, limit).filter((t, idx) => (shard ? idx % shard.total === shard.index : true));
const shardLabel = shard ? ` shard ${shard.index + 1}/${shard.total}` : '';

const kernel = (await initOcctWasm());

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

console.log(`parity gate: corpus=${corpus} list=${allFlag ? '(--all)' : onlyArg} samples=${targets.length}${shardLabel}`);

const results = [];
let pass = 0;
let fail = 0;

// 逐样本进度：无论成败都继续跑完，最后一次性汇总失败（不中途退出）。
let index = 0;
for (const target of targets) {
  index++;
  const rec = { rel: target.rel, status: 'pass', problems: [] };
  const problem = (stage, message) => {
    rec.status = 'fail';
    rec.stage = stage;
    rec.problems.push(message);
  };
  try {
    if (!existsSync(target.abs)) {
      problem('missing', `sample not found: ${target.abs}`);
      results.push(rec);
      fail++;
      continue;
    }
    // 1) FCStd → faijs
    const conv = await convertFcstdFile(target.abs);
    if (!conv.ok || !conv.zip) {
      problem('fcstd-to-faijs', `convert failed: ${conv.gaps?.[0]?.reason ?? conv.error ?? 'unknown'}`);
      results.push(rec);
      fail++;
      continue;
    }
    const members = readZipEntries(conv.zip);
    const codeBytes = members instanceof Map ? members.get('model/main.fai.js') : members['model/main.fai.js'];
    if (!codeBytes) {
      problem('faijs-to-fcstd', 'no model/main.fai.js in product zip');
      results.push(rec);
      fail++;
      continue;
    }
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
      res = await convertFaijsToFcstd(code, { label: basename(target.abs, '.FCStd'), assets, modules });
    } catch (e) {
      if (e instanceof FcGapError) {
        problem('faijs-to-fcstd-gap', e.gaps.map((g) => `${g.callee}:${g.reason}`).join('; '));
      } else {
        problem('faijs-to-fcstd', e instanceof Error ? e.message : String(e));
      }
      results.push(rec);
      fail++;
      continue;
    }

    // 3) 几何一致性：原档 vs 再生成档，逐实体载体对象比对
    let origMembers;
    try {
      origMembers = await originalSolidMembers(target.abs);
    } catch (e) {
      problem('read-original', e instanceof Error ? e.message : String(e));
      results.push(rec);
      fail++;
      continue;
    }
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
  } catch (e) {
    problem('exception', e instanceof Error ? e.message : String(e));
  }
  if (rec.status === 'fail' && !rec.stage) rec.stage = 'unknown';
  results.push(rec);
  if (rec.status === 'pass') pass++;
  else fail++;
  const tag = rec.status === 'pass' ? 'PASS' : `FAIL(${rec.stage})`;
  const firstProblem = rec.problems.length ? ` :: ${rec.problems[0]}` : '';
  console.log(`[${index}/${targets.length}]${shardLabel} ${tag} ${target.rel}${firstProblem}`);
}

const summary = {
  corpus,
  list: allFlag ? '(--all)' : onlyArg,
  all: allFlag,
  shard: shard ? `${shard.index + 1}/${shard.total}` : null,
  total: targets.length,
  pass,
  fail,
  volRelTol: VOL_REL_TOL,
  volAbsTol: VOL_ABS_TOL,
  bboxAbsTol: BBOX_ABS_TOL,
  failed: results.filter((r) => r.status === 'fail'),
  results,
};
const rp = resolve(reportPath);
if (!existsSync(dirname(rp))) mkdirSync(dirname(rp), { recursive: true });
writeFileSync(rp, JSON.stringify(summary, null, 2));
console.log(JSON.stringify({
  shard: summary.shard,
  total: summary.total,
  pass: summary.pass,
  fail: summary.fail,
  failed: summary.failed.map((r) => ({ rel: r.rel, stage: r.stage, problems: r.problems.slice(0, 3) })),
  report: rp,
}, null, 2));
process.exit(fail === 0 ? 0 : 1);
