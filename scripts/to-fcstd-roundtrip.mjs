#!/usr/bin/env node
/**
 * Phase 4 往返语料回归（S-A 口径，无 frozen 兜底）：FCStd → faijs(.fai) → FCStd → FreeCAD 重算校验。
 *
 * 用法（先 build 出 dist）：
 *   node scripts/to-fcstd-roundtrip.mjs [--corpus <FCStd 根>] [--limit 30] [--report out/roundtrip.json] [--out-dir out]
 *
 * 默认语料：fixtures/library（仓库内 93 个 FCStd 语料 + mapping.csv）。
 * 统计口径：
 * - fcstdConverted：FCStd → faijs(.fai) 成功；
 * - toFcstdOk：faijs → FCStd 严格模式成功（无 gap；S-A 无 frozen）；
 * - freecadVerified：本机 freecadcmd touch + recompute 全部通过；
 * - consistent：freecadVerified 全过（几何一致）；
 * - dispositions / byCallee：所有成功输出的处置分布与每 op 覆盖率（native+composed 计原生）；
 * - residuals：失败/残差定位（stage + status + reason/callee/problems），逐条写入 report。
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { convertFaijsToFcstd } from '../dist/to-fcstd/convert.js';
// 先加载 to-fcstd 入口：@faicad/faijs 0.51.2 的 ESM API 命名空间存在循环初始化，
// FCStd→faijs 侧（dist/convert.js）若先求值会在 api-namespace.js 抛 sketchOnPlane TDZ。
import { convertFcstdFile } from '../dist/convert.js';
import { verifyWithFreeCad } from '../dist/to-fcstd/verify.js';
import { FcGapError } from '../dist/to-fcstd/ir.js';
import { ledgerCoverage, ALL_DISPOSITIONS } from '../dist/to-fcstd/coverage.js';
import { readZipEntries } from '@faicad/faijs/io/zip';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
const corpus = resolve(arg('--corpus', process.env.FAIJS_FCSTD_CORPUS || join(repoRoot, 'fixtures', 'library')));
const limit = Number(arg('--limit', '30'));
const offset = Number(arg('--offset', '0'));
const reportPath = arg('--report', join(repoRoot, 'out', 'to-fcstd-roundtrip.json'));
const outDir = arg('--out-dir', '');

if (!existsSync(corpus)) {
  console.error(`corpus not found: ${corpus}`);
  process.exit(2);
}

function walk(dir, acc) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    let st;
    try { st = statSync(p); } catch { continue; }
    if (st.isDirectory()) walk(p, acc);
    else if (/\.FCStd$/i.test(name)) acc.push(p);
  }
  return acc;
}

const files = walk(corpus, []).sort().slice(Math.max(0, offset), Math.max(0, offset) + Math.max(0, limit));
const stats = {
  corpus,
  offset,
  limit,
  total: files.length,
  fcstdConverted: 0,
  toFcstdOk: 0,
  freecadVerified: 0,
  consistent: 0,
  gapFiles: 0,
  fcstdConvertFailed: 0,
  toFcstdFailed: 0,
  verifyFailed: 0,
  gapReasons: {},
  gapCallees: {},
  dispositions: Object.fromEntries(ALL_DISPOSITIONS.map((d) => [d, 0])),
  byCallee: {},
  residuals: [],
  results: [],
};

const calleeAgg = new Map();
for (const file of files) {
  const rel = file.slice(corpus.length + 1).replaceAll('\\', '/');
  const rec = { rel };
  const residual = (stage, status, extra = {}) => {
    rec.stage = stage;
    rec.status = status;
    Object.assign(rec, extra);
    stats.residuals.push({ rel, stage, status, ...extra });
  };
  try {
    const conv = await convertFcstdFile(file);
    if (!conv.ok || !conv.zip) {
      stats.fcstdConvertFailed++;
      residual('fcstd-to-faijs', 'fcstd-convert-failed', { reason: conv.gaps?.[0]?.reason ?? conv.error ?? 'unknown' });
      stats.results.push(rec);
      continue;
    }
    stats.fcstdConverted++;
    const members = readZipEntries(conv.zip);
    const codeBytes = members instanceof Map ? members.get('model/main.faijs') : members['model/main.faijs'];
    if (!codeBytes) {
      stats.toFcstdFailed++;
      residual('faijs-to-fcstd', 'no-main-fai-js');
      stats.results.push(rec);
      continue;
    }
    const code = new TextDecoder().decode(codeBytes);
    // 容器内 assets/*.brp 作为 import_brep 的资产表传入（key 为去目录去扩展名的 asset 名）。
    const assets = {};
    const modules = {};
    const entries = members instanceof Map ? [...members.entries()] : Object.entries(members);
    for (const [k, v] of entries) {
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
    let res;
    try {
      res = await convertFaijsToFcstd(code, { label: basename(file, '.FCStd'), assets, modules });
    } catch (e) {
      if (e instanceof FcGapError) {
        stats.gapFiles++;
        const gaps = e.gaps.map((g) => ({ callee: g.callee, statementId: g.statementId, reason: g.reason }));
        for (const g of gaps) {
          stats.gapReasons[g.reason] = (stats.gapReasons[g.reason] ?? 0) + 1;
          stats.gapCallees[g.callee] = (stats.gapCallees[g.callee] ?? 0) + 1;
        }
        residual('faijs-to-fcstd', 'gap', { gaps });
      } else {
        stats.toFcstdFailed++;
        residual('faijs-to-fcstd', 'to-fcstd-failed', { reason: e instanceof Error ? e.message : String(e) });
      }
      stats.results.push(rec);
      continue;
    }
    stats.toFcstdOk++;
    const cov = ledgerCoverage(res.ledger);
    rec.coverage = cov.coverage;
    rec.dispositionCounts = cov.counts;
    for (const d of ALL_DISPOSITIONS) stats.dispositions[d] += cov.counts[d];
    for (const [callee, c] of Object.entries(cov.byCallee)) {
      let agg = calleeAgg.get(callee);
      if (!agg) {
        agg = { counts: Object.fromEntries(ALL_DISPOSITIONS.map((d) => [d, 0])), modelingStatements: 0, nativeParametric: 0 };
        calleeAgg.set(callee, agg);
      }
      for (const d of ALL_DISPOSITIONS) agg.counts[d] += c.counts[d];
      agg.modelingStatements += c.modelingStatements;
      agg.nativeParametric += c.nativeParametric;
    }
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    rec.freecadVerify = { ran: v.ran, ok: v.ok };
    if (!v.ran) {
      residual('freecad-verify', 'freecad-not-found');
      stats.verifyFailed++;
      stats.results.push(rec);
      continue;
    }
    if (!v.ok) {
      stats.verifyFailed++;
      residual('freecad-verify', 'verify-failed', { problems: v.problems.slice(0, 5) });
      stats.results.push(rec);
      continue;
    }
    stats.freecadVerified++;
    stats.consistent++;
    rec.status = 'consistent';
    if (outDir) {
      mkdirSync(outDir, { recursive: true });
      const outPath = join(outDir, basename(file).replace(/\.FCStd$/i, '.out.FCStd'));
      writeFileSync(outPath, res.bytes);
      rec.out = outPath;
    }
    stats.results.push(rec);
  } catch (e) {
    stats.toFcstdFailed++;
    residual('exception', 'exception', { reason: e instanceof Error ? e.message : String(e) });
    stats.results.push(rec);
  }
}

for (const [callee, agg] of [...calleeAgg.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
  stats.byCallee[callee] = {
    counts: agg.counts,
    modelingStatements: agg.modelingStatements,
    nativeParametric: agg.nativeParametric,
    coverage: agg.modelingStatements === 0 ? null : agg.nativeParametric / agg.modelingStatements,
  };
}
stats.consistencyRate = stats.toFcstdOk > 0
  ? Number((stats.consistent / stats.toFcstdOk).toFixed(4))
  : null;
const rp = resolve(reportPath);
if (!existsSync(dirname(rp))) mkdirSync(dirname(rp), { recursive: true });
writeFileSync(rp, JSON.stringify(stats, null, 2));
console.log(JSON.stringify({
  total: stats.total,
  fcstdConverted: stats.fcstdConverted,
  toFcstdOk: stats.toFcstdOk,
  freecadVerified: stats.freecadVerified,
  consistent: stats.consistent,
  consistencyRate: stats.consistencyRate,
  gapFiles: stats.gapFiles,
  verifyFailed: stats.verifyFailed,
  dispositions: stats.dispositions,
  topGapCallees: Object.entries(stats.gapCallees).sort((a, b) => b[1] - a[1]).slice(0, 10),
  residuals: stats.residuals.length,
  report: rp,
}, null, 2));