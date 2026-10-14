/**
 * N-2 audit item 1 follow-up (2026-10-14): cross-reference the profile-emission
 * census (scripts/n2-partdesign-revolve-census.ts → out/n2-partdesign-revolve-census.json)
 * against the R-6 authoritative baseline (out/full-0309-baseline.json).
 *
 * Why: the N-2 fix suppresses the `cad.place` re-orientation for features whose
 * profile sketch is emitted with a parametric plane frame. Features whose
 * profile took the A5 BAKE path are untouched (place still emitted). The
 * regression-risk population is therefore exactly:
 *   baseline RUN-OK products ∩ census 'parametric' classification.
 * Those products changed behaviour and must stay RUN-OK. Baked-classification
 * products are byte-identical to before the fix, so they cannot regress.
 *
 * Usage:
 *   node scripts/n2-census-xbase.mjs
 * Writes out/n2-census-xbase.json + console summary.
 */
import { readFileSync, writeFileSync } from 'node:fs';

const census = JSON.parse(readFileSync('out/n2-partdesign-revolve-census.json', 'utf8'));
const base = JSON.parse(readFileSync('out/full-0309-baseline.json', 'utf8'));
const baseByRel = new Map(base.products.map((p) => [p.rel, p]));

const byRel = new Map();
for (const v of census) {
  if (!byRel.has(v.rel)) byRel.set(v.rel, []);
  byRel.get(v.rel).push(v);
}

const rows = [];
for (const [rel, feats] of byRel) {
  const b = baseByRel.get(rel);
  const parametric = feats.filter((f) => f.classification === 'parametric').length;
  const baked = feats.filter((f) => f.classification === 'baked').length;
  rows.push({
    rel,
    baseStatus: b?.status ?? 'NOT-IN-BASELINE',
    features: feats.length,
    parametric,
    baked,
    unknown: feats.length - parametric - baked,
    convertOk: feats.every((f) => f.convertOk),
    types: [...new Set(feats.map((f) => f.type))].join(','),
  });
}

const tally = {};
for (const r of rows) {
  const key = `${r.baseStatus}|param=${r.parametric > 0}`;
  tally[key] = (tally[key] ?? 0) + 1;
}
console.log('=== baseline status × (has parametric revolution/groove profile) ===');
for (const [k, v] of Object.entries(tally).sort()) console.log(`  ${v}\t${k}`);

const atRisk = rows.filter((r) => r.baseStatus === 'RUN-OK' && r.parametric > 0);
console.log(`\n=== REGRESSION-RISK population (RUN-OK ∩ parametric): ${atRisk.length} products ===`);
for (const r of atRisk) console.log(`  ${r.rel}  [${r.types}] param=${r.parametric} baked=${r.baked} convertOk=${r.convertOk}`);

const runFailParam = rows.filter((r) => r.baseStatus === 'RUN-FAIL' && r.parametric > 0);
console.log(`\n=== RUN-FAIL ∩ parametric (expected to flip to RUN-OK): ${runFailParam.length} products ===`);

const runFailBakedOnly = rows.filter((r) => r.baseStatus === 'RUN-FAIL' && r.parametric === 0 && r.baked > 0);
console.log(`=== RUN-FAIL ∩ baked-only (untouched by fix, other root cause): ${runFailBakedOnly.length} products ===`);

const unknownRows = rows.filter((r) => r.unknown > 0);
console.log(`\n=== products with unknown-classification features (profile not emitted): ${unknownRows.length} ===`);
for (const r of unknownRows.slice(0, 25)) console.log(`  ${r.rel}  unknown=${r.unknown}/${r.features} base=${r.baseStatus}`);

writeFileSync('out/n2-census-xbase.json', JSON.stringify(rows, null, 2));
console.log('\nwrote out/n2-census-xbase.json');
