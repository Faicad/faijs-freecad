#!/usr/bin/env node
/**
 * F4 往返语料回归：FCStd → faijs(.fai.zip) → FCStd → FreeCAD 重算校验。
 *
 * 用法（先 build 出 dist）：
 *   node scripts/to-fcstd-roundtrip.mjs --corpus <FCStd 根> --limit 30 --report out/roundtrip.json [--allow-frozen]
 *
 * 统计口径：
 * - fcstdConverted：旧管线成功产出 .fai.zip；
 * - toFcstdOk：返回 .FCStd 字节（严格模式无 gap，或 --allow-frozen 时 frozen 记账）；
 * - freecadVerified：本机 freecadcmd touch + recompute 全部通过；
 * - consistent：freecadVerified 全过（几何一致）；
 * - failed 分类含 gap/verify/fcstd-convert，逐条写 report。
 * 严格模式 gap 时不会产出输出文件（脚本只在校验通过后写 out/<stem>.FCStd）。
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { convertFcstdFile } from '../dist/convert.js';
import { convertFaijsToFcstd } from '../dist/to-fcstd/convert.js';
import { verifyWithFreeCad } from '../dist/to-fcstd/verify.js';
import { FcGapError } from '../dist/to-fcstd/ir.js';
import { readZipEntries } from '@faicad/faijs/io/zip';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
const corpus = resolve(arg('--corpus', process.env.FAIJS_FCSTD_CORPUS || join(repoRoot, '..', 'F-cad', 'FreeCAD-library')));
const limit = Number(arg('--limit', '30'));
const reportPath = arg('--report', join(repoRoot, 'out', 'to-fcstd-roundtrip.json'));
const outDir = arg('--out-dir', '');
const allowFrozen = process.argv.includes('--allow-frozen');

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

const files = walk(corpus, []).sort().slice(0, Math.max(0, limit));
const stats = {
  corpus,
  limit,
  total: files.length,
  fcstdConverted: 0,
  toFcstdOk: 0,
  freecadVerified: 0,
  consistent: 0,
  frozenEntries: 0,
  gapFiles: 0,
  fcstdConvertFailed: 0,
  toFcstdFailed: 0,
  verifyFailed: 0,
  gapReasons: {},
  results: [],
};

for (const file of files) {
  const rel = file.slice(corpus.length + 1).replaceAll('\\', '/');
  const rec = { rel };
  try {
    const conv = await convertFcstdFile(file);
    if (!conv.ok || !conv.zip) {
      stats.fcstdConvertFailed++;
      rec.status = 'fcstd-convert-failed';
      rec.reason = conv.gaps?.[0]?.reason ?? conv.error ?? 'unknown';
      stats.results.push(rec);
      continue;
    }
    stats.fcstdConverted++;
    const members = readZipEntries(conv.zip);
    const codeBytes = members instanceof Map ? members.get('model/main.fai.js') : members['model/main.fai.js'];
    if (!codeBytes) {
      stats.toFcstdFailed++;
      rec.status = 'no-main-fai-js';
      stats.results.push(rec);
      continue;
    }
    const code = new TextDecoder().decode(codeBytes);
    // 容器内 assets/*.brp 作为 import_brep 的资产表传入（key 为去目录去扩展名的 asset 名）。
    const assets = {};
    const entries = members instanceof Map ? [...members.entries()] : Object.entries(members);
    for (const [k, v] of entries) {
      if (typeof k === 'string' && /^assets\/.+\.(?:brp|brep)$/i.test(k)) {
        const u8 = v instanceof Uint8Array ? v : new Uint8Array(v);
        assets[basename(k).replace(/\.(?:brp|brep)$/i, '')] = u8;
      }
    }
    let res;
    try {
      res = await convertFaijsToFcstd(code, { label: basename(file, '.FCStd'), allowFrozen, assets });
    } catch (e) {
      if (e instanceof FcGapError) {
        stats.gapFiles++;
        rec.status = 'gap';
        rec.gaps = e.gaps.map((g) => ({ callee: g.callee, reason: g.reason }));
        for (const g of e.gaps) stats.gapReasons[g.reason] = (stats.gapReasons[g.reason] ?? 0) + 1;
      } else {
        stats.toFcstdFailed++;
        rec.status = 'to-fcstd-failed';
        rec.reason = e instanceof Error ? e.message : String(e);
      }
      stats.results.push(rec);
      continue;
    }
    stats.toFcstdOk++;
    const frozen = res.ledger.entries.filter((e) => e.disposition === 'frozen').length;
    stats.frozenEntries += frozen;
    rec.frozen = frozen;
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    if (!v.ran) {
      rec.status = 'freecad-not-found';
      stats.verifyFailed++;
      stats.results.push(rec);
      continue;
    }
    if (!v.ok) {
      stats.verifyFailed++;
      rec.status = 'verify-failed';
      rec.problems = v.problems.slice(0, 5);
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
    rec.status = 'exception';
    rec.reason = e instanceof Error ? e.message : String(e);
    stats.results.push(rec);
  }
}

stats.consistencyRate = stats.fcstdConverted > 0
  ? Number((stats.consistent / stats.fcstdConverted).toFixed(4))
  : 0;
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
  report: rp,
}, null, 2));