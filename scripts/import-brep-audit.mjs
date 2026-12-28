#!/usr/bin/env node
/**
 * import_brep 案例审计：读取 faijs-script-census 输出与 product.fai.zip 的 mapping.json，
 * 按 L3′ 对象的 type/reason/Python proxy 归类，并给出分类反事实上限。
 *
 * 用法：
 *   node scripts/import-brep-audit.mjs \
 *     --census out/fcstd-parity-v2-full2/script-census.json \
 *     --corpus fixtures \
 *     --out out/fcstd-parity-v2-full2/import-brep-audit.json \
 *     --md out/fcstd-parity-v2-full2/import-brep-audit.md
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { unzipSync } from 'fflate';

const arg = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : dflt;
};
const hasFlag = (name) => process.argv.includes(`--${name}`);

const TYPES_PY = new Set(['Part::FeaturePython', 'App::FeaturePython', 'Part::Part2DObjectPython']);
const PROXY_RE = /<Property name="Proxy"[^>]*>\s*<Python[^>]*module="([^"]*)"[^>]*class="([^"]*)"/;

function categoryOf(type, reason) {
  if (['PartDesign::Fillet', 'PartDesign::Chamfer', 'Part::Fillet', 'Part::Chamfer'].includes(type) || /fillet|chamfer/.test(reason)) return 'dressup';
  if (['PartDesign::Thickness', 'Part::Thickness'].includes(type) || /thickness/.test(reason)) return 'thickness';
  if (['PartDesign::Mirrored', 'PartDesign::LinearPattern', 'PartDesign::PolarPattern', 'PartDesign::MultiTransform', 'Part::Mirroring'].includes(type) || /mirrored-frozen|transformed-base/.test(reason)) return 'pattern_mirror';
  if (['Part::Sweep', 'Part::Loft', 'PartDesign::AdditivePipe', 'PartDesign::AdditiveLoft', 'PartDesign::SubtractivePipe', 'PartDesign::SubtractiveLoft'].includes(type) || /sweep|loft/.test(reason)) return 'sweep_loft';
  if (type === 'Part::Extrusion' || /extrusion-/.test(reason)) return 'extrusion';
  if (/draft-array|fuse-with-python-array/.test(reason)) return 'draft_array';
  if (/compound/.test(reason) || type === 'Part::Compound') return 'compound';
  if (type === 'PartDesign::Pocket' || /pocket/.test(reason)) return 'pocket';
  if (type === 'Part::Offset' || /offset-/.test(reason)) return 'offset';
  if (/sketch-fallback/.test(reason) || type === 'Sketcher::SketchObject') return 'sketch';
  if (TYPES_PY.has(type)) return 'python_other';
  if (type === 'Part::Feature') return 'part_feature';
  if (['PartDesign::FeatureBase', 'PartDesign::SubShapeBinder', 'PartDesign::ShapeBinder', 'Surface::Filling', 'PartDesign::Hole', 'PartDesign::Pad', 'Part::Cut'].includes(type) || type.startsWith('Surface::')) return 'binder_surface_misc';
  return 'other';
}

function findAnyArchive(archivesRoot, rel) {
  const [bucket, rest] = rel.split('/', 2);
  const stem = rel.slice(bucket.length + 1).replace(/\.fcstd$/i, '');
  const bucketDir = join(archivesRoot, bucket);
  if (!existsSync(bucketDir)) return undefined;
  for (const status of readdirSync(bucketDir)) {
    const zp = join(bucketDir, status, stem, 'product.fai.zip');
    if (existsSync(zp)) return zp;
  }
  return undefined;
}

function readJsonZip(zipPath, member) {
  const members = unzipSync(new Uint8Array(readFileSync(zipPath)));
  const raw = members[member];
  if (!raw) return undefined;
  return JSON.parse(new TextDecoder().decode(raw));
}

function proxyMapForProduct(corpusRoot, rel, objectNames) {
  const src = join(corpusRoot, rel);
  if (!existsSync(src)) return {};
  try {
    const members = unzipSync(new Uint8Array(readFileSync(src)));
    const raw = members['Document.xml'];
    if (!raw) return {};
    const xml = new TextDecoder().decode(raw);
    const map = {};
    const wanted = new Set(objectNames);
    for (const m of xml.matchAll(/<Object name="([^"]+)">([\s\S]*?)<\/Object>/g)) {
      if (!wanted.has(m[1])) continue;
      const p = PROXY_RE.exec(m[2]);
      if (p) map[m[1]] = `${p[1]}.${p[2]}`;
    }
    return map;
  } catch {
    return {};
  }
}

function pct(n, d) {
  return d ? `${((n / d) * 100).toFixed(2)}%` : '-';
}

const censusPath = resolve(arg('census', 'out/fcstd-parity-v2-full2/script-census.json'));
const corpusRoot = resolve(arg('corpus', 'fixtures'));
const archivesRoot = resolve(arg('archives', 'fixtures'));
const outJson = resolve(arg('out', 'out/fcstd-parity-v2-full2/import-brep-audit.json'));
const outMd = arg('md') ? resolve(arg('md')) : undefined;
const includeFallbackArchives = hasFlag('include-fallback-archives');

const census = JSON.parse(readFileSync(censusPath, 'utf8'));
const rows = census.rows;
const importRows = rows.filter((r) => (r.purity?.importBrepCalls ?? 0) > 0);
const noImportRows = rows.filter((r) => (r.purity?.importBrepCalls ?? 0) === 0);
const totalCalls = rows.reduce((s, r) => s + (r.purity?.importBrepCalls ?? 0), 0);
const callSorted = [...importRows].sort((a, b) => b.purity.importBrepCalls - a.purity.importBrepCalls);

const typeCounts = new Map();
const reasonCounts = new Map();
const proxyCounts = new Map();
const productCategories = new Map();
let mappedProducts = 0;
let missingMapping = [];
let l3ObjectsTotal = 0;
let pyObjectsTotal = 0;

for (const r of importRows) {
  let zp;
  let mappingSource = 'archive';
  if (r.source?.startsWith('archive:')) zp = r.source.slice('archive:'.length);
  else {
    zp = findAnyArchive(archivesRoot, r.rel);
    mappingSource = 'fallback-archive';
    if (zp && !includeFallbackArchives) continue;
  }
  if (!zp) { missingMapping.push({ rel: r.rel, reason: 'no-archive-mapping' }); continue; }
  let mapping;
  try {
    mapping = readJsonZip(zp, 'mapping.json');
  } catch {
    missingMapping.push({ rel: r.rel, reason: 'unreadable-mapping' });
    continue;
  }
  const objects = mapping?.objects ?? mapping?.mapping ?? [];
  const cats = new Set();
  const pyNames = [];
  for (const o of objects) {
    if (o.parametricLevel !== 'L3-prime') continue;
    const type = o.type ?? '?';
    const reason = o.reason ?? '?';
    l3ObjectsTotal++;
    const tk = `${type}\t${reason}`;
    typeCounts.set(type, (typeCounts.get(type) ?? 0) + 1);
    reasonCounts.set(reason, (reasonCounts.get(reason) ?? 0) + 1);
    cats.add(categoryOf(type, reason));
    if (TYPES_PY.has(type) && o.name) pyNames.push(o.name);
    if (TYPES_PY.has(type)) pyObjectsTotal++;
  }
  productCategories.set(r.rel, cats);
  mappedProducts++;

  if (pyNames.length) {
    const pmap = proxyMapForProduct(corpusRoot, r.rel, pyNames);
    for (const name of pyNames) {
      const key = pmap[name] ?? '?';
      proxyCounts.set(key, (proxyCounts.get(key) ?? 0) + 1);
    }
  }
}

const byCount = (map) => [...map.entries()].sort((a, b) => b[1] - a[1]);

const categoryProductCounts = {};
const allCats = [...new Set([...productCategories.values()].flatMap((s) => [...s]))].sort();
for (const c of allCats) {
  const any = [...productCategories.entries()].filter(([, s]) => s.has(c));
  const exclusive = any.filter(([, s]) => s.size === 1 && s.has(c));
  categoryProductCounts[c] = { products: any.length, exclusiveProducts: exclusive.length };
}

const scenario = (set) => [...productCategories.values()].filter((s) => [...s].every((c) => set.includes(c))).length;
const categories = allCats;
const scenarios = {
  dressup: ['dressup'],
  dressup_thickness_pattern: ['dressup', 'thickness', 'pattern_mirror'],
  dressup_thickness_pattern_sweep_loft: ['dressup', 'thickness', 'pattern_mirror', 'sweep_loft'],
  dressup_thickness_pattern_sweep_loft_draft_array: ['dressup', 'thickness', 'pattern_mirror', 'sweep_loft', 'draft_array'],
  all_non_dressup_non_raw: categories.filter((c) => c !== 'dressup' && c !== 'part_feature' && c !== 'python_other'),
  all_except_raw: categories.filter((c) => c !== 'part_feature' && c !== 'python_other'),
};
const scenarioOutput = {};
for (const [k, set] of Object.entries(scenarios)) {
  scenarioOutput[k] = {
    mappedProductsZeroImport: scenario(set),
    mappedProducts: mappedProducts,
    projectedZeroImport: noImportRows.length + scenario(set),
    total: rows.length,
  };
}

const report = {
  meta: {
    date: new Date().toISOString(),
    census: censusPath,
    mappingBasis: includeFallbackArchives
      ? 'archive MATCH mapping + fallback legacy archive mapping (diagnostic only)'
      : 'archive MATCH mapping only (strict current products)',
  },
  scriptSummary: {
    total: rows.length,
    noImportProducts: noImportRows.length,
    importProducts: importRows.length,
    importCalls: totalCalls,
    topImportCallShare: {
      top1: callSorted.slice(0, 1).reduce((s, r) => s + r.purity.importBrepCalls, 0),
      top5: callSorted.slice(0, 5).reduce((s, r) => s + r.purity.importBrepCalls, 0),
      top10: callSorted.slice(0, 10).reduce((s, r) => s + r.purity.importBrepCalls, 0),
    },
  },
  mappingSummary: {
    mappedProducts,
    unmappedProducts: missingMapping.length,
    unmapped: missingMapping,
    l3ObjectsTotal,
    pythonObjectsTotal: pyObjectsTotal,
  },
  typesTop: byCount(typeCounts).map(([type, count]) => ({ type, count })),
  reasonsTop: byCount(reasonCounts).map(([reason, count]) => ({ reason, count })),
  pythonProxiesTop: byCount(proxyCounts).map(([proxy, count]) => ({ proxy, count })),
  categoryProductCounts,
  scenarios: scenarioOutput,
  rows: importRows.map((r) => ({
    rel: r.rel,
    importBrepCalls: r.purity.importBrepCalls,
    assetBrpCount: r.purity.assetBrpCount,
    source: r.source,
    categories: productCategories.has(r.rel) ? [...productCategories.get(r.rel)].sort() : null,
  })),
};

mkdirSync(dirname(outJson), { recursive: true });
writeFileSync(outJson, JSON.stringify(report, null, 2) + '\n', 'utf8');

if (outMd) {
  const md = [];
  md.push('# import_brep 案例审计（最终脚本口径）');
  md.push('');
  md.push(`- 时间：${report.meta.date}`);
  md.push(`- 快照：\`${censusPath}\``);
  md.push(`- 映射口径：${report.meta.mappingBasis}`);
  md.push(`- 脚本口径：${rows.length} 件，含 import_brep ${importRows.length} 件（调用 ${totalCalls} 次），不含 ${noImportRows.length} 件`);
  md.push(`- 映射覆盖：${mappedProducts} 件 / L3′ 对象 ${l3ObjectsTotal} 个（其中 Python 代理 ${pyObjectsTotal} 个）；未覆盖 ${missingMapping.length} 件`);
  md.push('');
  md.push('## 调用集中度');
  md.push('');
  md.push(`- top1：${report.scriptSummary.topImportCallShare.top1} 次（${pct(report.scriptSummary.topImportCallShare.top1, totalCalls)}）`);
  md.push(`- top5：${report.scriptSummary.topImportCallShare.top5} 次（${pct(report.scriptSummary.topImportCallShare.top5, totalCalls)}）`);
  md.push(`- top10：${report.scriptSummary.topImportCallShare.top10} 次（${pct(report.scriptSummary.topImportCallShare.top10, totalCalls)}）`);
  md.push('');
  md.push('## 分类覆盖（产品级）');
  md.push('');
  md.push('| 分类 | 涉及产品 | 仅此类产品 |');
  md.push('|---|---:|---:|');
  for (const [k, v] of Object.entries(categoryProductCounts).sort((a, b) => b[1].products - a[1].products)) {
    md.push(`| ${k} | ${v.products} | ${v.exclusiveProducts} |`);
  }
  md.push('');
  md.push('## 反事实上限（假设列出的类别全部转参数化）');
  md.push('');
  md.push('| 假设 | 映射样本中归零产品 | 全库零 import 粗估 |');
  md.push('|---|---:|---:|');
  for (const [k, v] of Object.entries(scenarioOutput)) {
    md.push(`| ${k} | ${v.mappedProductsZeroImport}/${v.mappedProducts} | ${v.projectedZeroImport}/${v.total} |`);
  }
  md.push('');
  md.push('## 对象类型 Top 20');
  md.push('');
  md.push('| type | 数量 |');
  md.push('|---|---:|');
  for (const x of report.typesTop.slice(0, 20)) md.push(`| ${x.type} | ${x.count} |`);
  md.push('');
  md.push('## 原因 Top 20');
  md.push('');
  md.push('| reason | 数量 |');
  md.push('|---|---:|');
  for (const x of report.reasonsTop.slice(0, 20)) md.push(`| ${x.reason.replaceAll('|', '\\|')} | ${x.count} |`);
  md.push('');
  md.push('## Python 代理 Top 20');
  md.push('');
  md.push('| proxy | 数量 |');
  md.push('|---|---:|');
  for (const x of report.pythonProxiesTop.slice(0, 20)) md.push(`| ${x.proxy} | ${x.count} |`);
  md.push('');
  mkdirSync(dirname(outMd), { recursive: true });
  writeFileSync(outMd, md.join('\n') + '\n', 'utf8');
}

console.log(JSON.stringify({ out: outJson, md: outMd ?? null, scriptSummary: report.scriptSummary, mappingSummary: report.mappingSummary, scenarios: scenarioOutput }, null, 2));