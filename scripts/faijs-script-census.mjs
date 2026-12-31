#!/usr/bin/env node
/**
 * Final-faijs-script census — 按「最终 faijs 模型脚本里实际发射的 cad op」统计参数化构成。
 *
 * 与 mapping ledger 的区别：mapping.parametricLevel 统计的是登记对象层级，包含根/复合
 * 对象等非直接发射项；本脚本只读 `product.fai.zip`（或 fresh convert 的内存 zip）里的
 * `model/*.faijs` / `model/*.fai.js`，直接数实际 `cad.<op>(` 调用与 assets。
 *
 * 用法（repo 根）：
 *   node node_modules/tsx/dist/cli.mjs scripts/faijs-script-census.mjs \
 *     --only out/fcstd-parity-v2-full2/input-list.txt \
 *     --corpus fixtures \
 *     --archives fixtures \
 *     --out out/fcstd-parity-v2-full2/script-census.json \
 *     --md out/fcstd-parity-v2-full2/script-census.md
 *
 * 默认行为：对每个样本优先复用 `<archives>/<bucket>/MATCH/<stem>/product.fai.zip`；
 * 找不到 MATCH 归档时，用当前 src 现场 convert 一次并直接分析内存 zip（不落盘归档）。
 * 加 `--fresh` 可忽略归档、全部现场重转；加 `--allow-any-status` 可用非 MATCH 旧归档。
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { unzipSync } from 'fflate';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..');

const arg = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && process.argv[i + 1] !== undefined) return process.argv[i + 1];
  return dflt;
};
const hasFlag = (name) => process.argv.includes(`--${name}`);

/** Strip JS comments and string/template literals while preserving line structure. */
function stripJsNoise(src) {
  let out = '';
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === '/' && d === '/') {
      i += 2;
      while (i < n && src[i] !== '\n') i++;
      out += '\n';
      continue;
    }
    if (c === '/' && d === '*') {
      i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] === '\n') out += '\n';
        i++;
      }
      i += 2;
      out += ' ';
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      const quote = c;
      i++;
      while (i < n) {
        const ch = src[i];
        if (ch === '\\') { i += 2; continue; }
        if (ch === quote) { i++; break; }
        if (ch === '\n') out += '\n';
        i++;
      }
      out += '""';
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

const OP_RE = /\bcad\.([A-Za-z_][A-Za-z0-9_]*)\s*\(/g;
const MODEL_RE = /^model\/.*\.(?:faijs|fai\.js)$/i;
const BRP_ASSET_RE = /^assets\/.*\.brp$/i;
const CONTOUR_ASSET_RE = /^assets\/.*\.contour\.json$/i;

/** Analyze raw product.fai.zip bytes from the final emitted scripts + assets. */
export function analyzeZipBytes(bytes) {
  const members = unzipSync(new Uint8Array(bytes));
  const opHistogram = {};
  const modelFiles = [];
  let importBrepCalls = 0;
  let sketchCalls = 0;
  let profileCalls = 0;
  let sketchOnPlaneCalls = 0;
  let assetBrpCount = 0;
  let contourAssets = 0;

  for (const [path, raw] of Object.entries(members)) {
    if (MODEL_RE.test(path)) {
      modelFiles.push(path);
      const text = stripJsNoise(new TextDecoder().decode(raw));
      let m;
      OP_RE.lastIndex = 0;
      while ((m = OP_RE.exec(text)) !== null) {
        const op = m[1];
        opHistogram[op] = (opHistogram[op] ?? 0) + 1;
        if (op === 'import_brep') importBrepCalls++;
        else if (op === 'createSketch' || op === 'sketch') sketchCalls++;
        else if (op === 'profile') profileCalls++;
        else if (op === 'sketchOnPlane') sketchOnPlaneCalls++;
      }
    } else if (BRP_ASSET_RE.test(path)) {
      assetBrpCount++;
    } else if (CONTOUR_ASSET_RE.test(path)) {
      contourAssets++;
    }
  }

  const hasImportBrep = importBrepCalls > 0;
  const hasProfile = profileCalls > 0;
  const hasSketchOnPlane = sketchOnPlaneCalls > 0;
  const hasL2 = hasProfile || hasSketchOnPlane || contourAssets > 0;
  const hasCreateSketch = sketchCalls > 0;
  // Utility/inspection ops do not by themselves make a product parametric geometry.
  const UTILITY_OPS = new Set(['isSolid', 'isCompound', 'volume', 'childShapes', 'reverseShape', 'place', 'clone', 'edges', 'faces', 'vertices', 'nth', 'first', 'unique', 'compound']);
  const hasPrimitiveModelingOp = Object.entries(opHistogram).some(([op, count]) => count > 0 && !UTILITY_OPS.has(op) && op !== 'import_brep' && op !== 'profile' && op !== 'sketchOnPlane' && op !== 'createSketch' && op !== 'sketch');
  const hasAnyModelingOp = Object.keys(opHistogram).length > 0;

  // Mutually exclusive product category from actual final script ops; import_brep wins.
  let scriptCategory;
  if (hasImportBrep) scriptCategory = 'import_brep';
  else if (hasL2) scriptCategory = 'profile_l2';
  else if (hasCreateSketch || hasPrimitiveModelingOp) scriptCategory = 'l1_parametric';
  else if (hasAnyModelingOp) scriptCategory = 'structural_non_geometric';
  else scriptCategory = 'non_geometric';

  return {
    modelFileCount: modelFiles.length,
    modelFiles: modelFiles.sort(),
    importBrepCalls,
    sketchCalls,
    profileCalls,
    sketchOnPlaneCalls,
    assetBrpCount,
    contourAssets,
    opHistogram: Object.fromEntries(Object.entries(opHistogram).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))),
    hasImportBrep,
    hasProfile,
    hasSketchOnPlane,
    hasL2,
    hasCreateSketch,
    hasPrimitiveModelingOp,
    scriptCategory,
  };
}

function findArchiveZip(archivesRoot, rel, allowAnyStatus) {
  const part = rel.replace(/\\/g, '/');
  const slash = part.indexOf('/');
  if (slash < 0) return undefined;
  const bucket = part.slice(0, slash);
  const file = part.slice(slash + 1);
  const stem = file.replace(/\.fcstd$/i, '');
  const candidates = [];
  if (allowAnyStatus) {
    const bucketDir = join(archivesRoot, bucket);
    if (!existsSync(bucketDir)) return undefined;
    for (const status of readdirSync(bucketDir)) {
      const zp = join(bucketDir, status, stem, 'product.fai.zip');
      if (existsSync(zp)) candidates.push(zp);
    }
    candidates.sort((a, b) => Number(b.includes(`${bucket}/MATCH/`.replaceAll('/', process.platform === 'win32' ? '\\' : '/'))) - Number(a.includes('/MATCH/')));
  } else {
    const zp = join(archivesRoot, bucket, 'MATCH', stem, 'product.fai.zip');
    if (existsSync(zp)) candidates.push(zp);
  }
  return candidates[0];
}

// ---------------------------------------------------------------------------
// Worker mode for fresh conversion of one FCStd
// ---------------------------------------------------------------------------
async function runWorkerConvert(abs, rel, timeoutSec) {
  const child = spawn(
    process.execPath,
    [join(repoRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs'), fileURLToPath(import.meta.url), '--worker-one', abs, '--rel', rel],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let out = '';
  let err = '';
  const timer = setTimeout(() => child.kill('SIGKILL'), timeoutSec * 1000);
  child.stdout.on('data', (d) => { out += d.toString(); });
  child.stderr.on('data', (d) => { err += d.toString(); });
  const code = await new Promise((res) => child.on('close', res));
  clearTimeout(timer);
  const marker = '__SCRIPT_CENSUS_ROW__';
  const idx = out.lastIndexOf(marker);
  if (idx >= 0) {
    try { return JSON.parse(out.slice(idx + marker.length)); } catch { /* fall through */ }
  }
  return {
    rel,
    status: 'FAILED',
    error: `worker failed code=${code}${err ? `: ${err.slice(-200)}` : ''}`,
  };
}

async function workerMain() {
  const wi = process.argv.indexOf('--worker-one');
  const abs = process.argv[wi + 1];
  const rel = arg('--rel', basename(abs));
  const row = { rel };
  try {
    const { convertFcstdFile } = await import('../src/convert.ts');
    const summary = await convertFcstdFile(abs, { keepGappedContainer: true });
    row.status = summary.ok ? 'CONVERTED' : 'FAILED';
    if (!summary.ok || !summary.zip) {
      row.error = String(summary.error ?? 'conversion produced no zip').slice(0, 240);
    } else {
      row.purity = analyzeZipBytes(summary.zip);
    }
  } catch (e) {
    row.status = 'FAILED';
    row.error = String(e?.message ?? e).slice(0, 240);
  }
  process.stdout.write('__SCRIPT_CENSUS_ROW__' + JSON.stringify(row) + '\n');
}

function pct(n, d) {
  return d > 0 ? `${((n / d) * 100).toFixed(2)}%` : '-';
}

async function main() {
  if (hasFlag('worker-one')) {
    await workerMain();
    return;
  }

  const corpus = resolve(arg('corpus', 'fixtures'));
  const archivesRoot = resolve(arg('archives', 'fixtures'));
  const onlyList = arg('only');
  const outJson = resolve(arg('out', 'out/fcstd-parity-v2-full2/script-census.json'));
  const outMd = arg('md') ? resolve(arg('md')) : undefined;
  const timeoutSec = Number(arg('timeout', '300'));
  const fresh = hasFlag('fresh');
  const allowAnyStatus = hasFlag('allow-any-status');

  let targets;
  if (onlyList) {
    targets = readFileSync(resolve(onlyList), 'utf8')
      .split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))
      .map((l) => l.replace(/\\/g, '/'));
  } else {
    targets = [];
    const walk = (dir, prefix) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const rel = prefix === '' ? e.name : `${prefix}/${e.name}`;
        if (e.isDirectory()) walk(join(dir, e.name), rel);
        else if (/\.fcstd$/i.test(e.name)) targets.push(rel);
      }
    };
    walk(corpus, '');
    targets.sort();
  }

  const rows = [];
  let n = 0;
  for (const rel of targets) {
    n++;
    const row = { rel };
    const archiveZip = fresh ? undefined : findArchiveZip(archivesRoot, rel, allowAnyStatus);
    if (archiveZip) {
      try {
        row.source = `archive:${archiveZip.replace(/\\/g, '/')}`;
        row.archiveMtime = statSync(archiveZip).mtime.toISOString();
        row.purity = analyzeZipBytes(readFileSync(archiveZip));
        row.status = 'ARCHIVED';
      } catch (e) {
        row.status = 'FAILED';
        row.error = String(e?.message ?? e).slice(0, 240);
      }
    } else {
      const abs = join(corpus, rel);
      if (!existsSync(abs)) {
        row.status = 'MISSING-SOURCE';
      } else {
        const w = await runWorkerConvert(abs, rel, timeoutSec);
        Object.assign(row, w, { rel });
        row.source = 'fresh-convert';
      }
    }
    rows.push(row);
    const p = row.purity ?? {};
    console.log(JSON.stringify({
      i: n, rel, status: row.status, source: row.source,
      importBrep: p.importBrepCalls ?? 0,
      profile: p.profileCalls ?? 0,
      sketchOnPlane: p.sketchOnPlaneCalls ?? 0,
      createSketch: p.sketchCalls ?? 0,
      brpAssets: p.assetBrpCount ?? 0,
      contourAssets: p.contourAssets ?? 0,
      category: p.scriptCategory ?? null,
    }));
  }

  // -------------------------------------------------------------------------
  // Aggregation
  // -------------------------------------------------------------------------
  const okRows = rows.filter((r) => r.purity);
  const failedRows = rows.filter((r) => !r.purity);
  const byBucket = {};
  const opTotals = {};
  const summary = {
    total: rows.length,
    analyzed: okRows.length,
    failed: failedRows.length,
    sourceCounts: { archived: 0, freshConvert: 0 },
    productsWithImportBrep: 0,
    productsWithoutImportBrep: 0,
    productsWithProfile: 0,
    productsWithSketchOnPlane: 0,
    productsWithL2: 0,
    productsWithCreateSketch: 0,
    productsPureL1NoImportNoL2: 0,
    productsPureL2NoImport: 0,
    productsImportOnlyNoParam: 0,
    productsMixedImportAndParam: 0,
    productCategories: {},
    totalImportBrepCalls: 0,
    totalProfileCalls: 0,
    totalSketchOnPlaneCalls: 0,
    totalCreateSketchCalls: 0,
    totalBrpAssets: 0,
    totalContourAssets: 0,
  };
  const ensureBucket = (b) => {
    if (!byBucket[b]) {
      byBucket[b] = {
        total: 0, analyzed: 0,
        productsWithImportBrep: 0,
        productsWithProfile: 0,
        productsWithSketchOnPlane: 0,
        productsWithL2: 0,
        productsWithCreateSketch: 0,
        productsPureL1NoImportNoL2: 0,
        productsPureL2NoImport: 0,
        productsImportOnlyNoParam: 0,
        productsMixedImportAndParam: 0,
        productCategories: {},
        totalImportBrepCalls: 0,
        totalProfileCalls: 0,
        totalSketchOnPlaneCalls: 0,
        totalCreateSketchCalls: 0,
        totalBrpAssets: 0,
        totalContourAssets: 0,
      };
    }
    return byBucket[b];
  };

  for (const row of okRows) {
    const p = row.purity;
    const b = row.rel.includes('/') ? row.rel.split('/')[0] : '(root)';
    const bs = ensureBucket(b);
    bs.total++;
    if (row.source?.startsWith('archive:')) summary.sourceCounts.archived++;
    else summary.sourceCounts.freshConvert++;

    const add = (k) => { summary[k]++; bs[k]++; };
    if (p.hasImportBrep) add('productsWithImportBrep');
    else add('productsWithoutImportBrep');
    if (p.hasProfile) add('productsWithProfile');
    if (p.hasSketchOnPlane) add('productsWithSketchOnPlane');
    if (p.hasL2) add('productsWithL2');
    if (p.hasCreateSketch) add('productsWithCreateSketch');
    const pureL1 = !p.hasImportBrep && !p.hasL2 && (p.hasCreateSketch || p.hasPrimitiveModelingOp);
    const pureL2 = !p.hasImportBrep && p.hasL2;
    const importOnly = p.hasImportBrep && !p.hasCreateSketch && !p.hasL2;
    const mixed = p.hasImportBrep && (p.hasCreateSketch || p.hasL2);
    if (pureL1) add('productsPureL1NoImportNoL2');
    if (pureL2) add('productsPureL2NoImport');
    if (importOnly) add('productsImportOnlyNoParam');
    if (mixed) add('productsMixedImportAndParam');

    summary.productCategories[p.scriptCategory] = (summary.productCategories[p.scriptCategory] ?? 0) + 1;
    bs.productCategories[p.scriptCategory] = (bs.productCategories[p.scriptCategory] ?? 0) + 1;

    summary.totalImportBrepCalls += p.importBrepCalls;
    summary.totalProfileCalls += p.profileCalls;
    summary.totalSketchOnPlaneCalls += p.sketchOnPlaneCalls;
    summary.totalCreateSketchCalls += p.sketchCalls;
    summary.totalBrpAssets += p.assetBrpCount;
    summary.totalContourAssets += p.contourAssets;
    bs.totalImportBrepCalls += p.importBrepCalls;
    bs.totalProfileCalls += p.profileCalls;
    bs.totalSketchOnPlaneCalls += p.sketchOnPlaneCalls;
    bs.totalCreateSketchCalls += p.sketchCalls;
    bs.totalBrpAssets += p.assetBrpCount;
    bs.totalContourAssets += p.contourAssets;

    for (const [op, count] of Object.entries(p.opHistogram)) {
      opTotals[op] = (opTotals[op] ?? 0) + count;
    }
  }

  const faijsVersion = JSON.parse(readFileSync(join(repoRoot, 'node_modules', '@faicad', 'faijs', 'package.json'), 'utf8')).version;
  const pkgVersion = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')).version;
  let gitHead = 'unknown';
  try {
    const { execSync } = await import('node:child_process');
    gitHead = execSync('git rev-parse HEAD', { cwd: repoRoot, encoding: 'utf8' }).trim();
  } catch { /* ignore */ }

  const report = {
    meta: {
      date: new Date().toISOString(),
      gitHead,
      packageVersion: pkgVersion,
      faijsVersion,
      corpus,
      archives: archivesRoot,
      mode: fresh ? 'fresh-convert' : (allowAnyStatus ? 'archive-any-status+convert-missing' : 'archive-MATCH+convert-missing'),
      only: onlyList ?? null,
      timeoutSec,
      metricBasis: 'model/*.faijs|model/*.fai.js actual cad.<op>( calls + assets/*.brp / assets/*.contour.json',
    },
    summary,
    byBucket,
    opTotals: Object.fromEntries(Object.entries(opTotals).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))),
    failures: failedRows.map((r) => ({ rel: r.rel, status: r.status, error: r.error, source: r.source })),
    rows,
  };

  mkdirSync(dirname(outJson), { recursive: true });
  writeFileSync(outJson, JSON.stringify(report, null, 2) + '\n', 'utf8');

  if (outMd) {
    const md = [];
    md.push('# 最终 faijs 脚本级构成统计');
    md.push('');
    md.push(`- 时间：${report.meta.date}`);
    md.push(`- 口径：${report.meta.metricBasis}`);
    md.push(`- 模式：${report.meta.mode}`);
    md.push(`- 样本：${summary.total}（成功分析 ${summary.analyzed}，失败/缺失 ${summary.failed}）`);
    md.push(`- 来源：MATCH 归档 ${summary.sourceCounts.archived}，现场转换 ${summary.sourceCounts.freshConvert}`);
    md.push('');
    md.push('## 产品级分布（按最终脚本实际调用）');
    md.push('');
    md.push('| 指标 | 件数 | 占已分析 |');
    md.push('|---|---:|---:|');
    const pr = (label, key) => md.push(`| ${label} | ${summary[key]} | ${pct(summary[key], summary.analyzed)} |`);
    pr('含 `cad.import_brep`', 'productsWithImportBrep');
    pr('不含 `cad.import_brep`', 'productsWithoutImportBrep');
    pr('含 `cad.profile`', 'productsWithProfile');
    pr('含 `cad.sketchOnPlane`', 'productsWithSketchOnPlane');
    pr('含 L2（profile/sketchOnPlane/contour）', 'productsWithL2');
    pr('含 `cad.createSketch`（L1）', 'productsWithCreateSketch');
    pr('纯 L1（无 import_brep、无 L2，有 createSketch 或基本体/布尔建模）', 'productsPureL1NoImportNoL2');
    pr('纯 L2（无 import_brep、有 profile/sketchOnPlane/contour）', 'productsPureL2NoImport');
    pr('仅 import_brep（无 createSketch/L2）', 'productsImportOnlyNoParam');
    pr('import_brep + L1/L2 混合', 'productsMixedImportAndParam');
    md.push('');
    md.push('### 互斥脚本分类（import_brep 优先，其次 profile/L2，其次 L1）');
    md.push('');
    md.push('| 分类 | 件数 | 占比 |');
    md.push('|---|---:|---:|');
    for (const k of ['import_brep', 'profile_l2', 'l1_parametric', 'structural_non_geometric', 'non_geometric']) {
      const c = summary.productCategories[k] ?? 0;
      md.push(`| ${k} | ${c} | ${pct(c, summary.analyzed)} |`);
    }
    md.push('');
    md.push('## 调用/资产总量');
    md.push('');
    md.push('| 项 | 总数 |');
    md.push('|---|---:|');
    md.push(`| \`cad.import_brep(\` | ${summary.totalImportBrepCalls} |`);
    md.push(`| \`cad.profile(\` | ${summary.totalProfileCalls} |`);
    md.push(`| \`cad.sketchOnPlane(\` | ${summary.totalSketchOnPlaneCalls} |`);
    md.push(`| \`cad.createSketch(\` | ${summary.totalCreateSketchCalls} |`);
    md.push(`| \`assets/*.brp\` | ${summary.totalBrpAssets} |`);
    md.push(`| \`assets/*.contour.json\` | ${summary.totalContourAssets} |`);
    md.push('');
    md.push('## 分桶');
    md.push('');
    md.push('| 桶 | 样本 | 含 import_brep | 含 profile | 含 sketchOnPlane | 含 createSketch | 纯 L1 | 纯 L2 | 仅 import_brep | 混合 |');
    md.push('|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
    for (const b of Object.keys(byBucket).sort()) {
      const s = byBucket[b];
      md.push(`| ${b} | ${s.total} | ${s.productsWithImportBrep} | ${s.productsWithProfile} | ${s.productsWithSketchOnPlane} | ${s.productsWithCreateSketch} | ${s.productsPureL1NoImportNoL2} | ${s.productsPureL2NoImport} | ${s.productsImportOnlyNoParam} | ${s.productsMixedImportAndParam} |`);
    }
    md.push('');
    md.push('## Op 调用直方图');
    md.push('');
    md.push('| op | 次数 |');
    md.push('|---|---:|');
    for (const [op, count] of Object.entries(report.opTotals)) md.push(`| \`cad.${op}\` | ${count} |`);
    md.push('');
    if (failedRows.length > 0) {
      md.push('## 失败/缺失');
      md.push('');
      for (const r of failedRows) md.push(`- ${r.rel}: ${r.status}${r.error ? ` — ${r.error}` : ''}`);
      md.push('');
    }
    mkdirSync(dirname(outMd), { recursive: true });
    writeFileSync(outMd, md.join('\n') + '\n', 'utf8');
  }

  console.log(JSON.stringify({ out: outJson, md: outMd ?? null, summary }, null, 2));
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  await main();
}