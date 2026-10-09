// R-5b aggregator: merge per-batch sketch-diagnose summaries + rows.
// Robust to "Sketcher Redundant solving" stderr lines leaking into the
// summary JSON file (we only parse the LAST well-formed JSON object).
import fs from 'node:fs';
import path from 'node:path';

const OUT = path.resolve('out');

// Discover batch summary files: r5b-bNN-summary.json (NN = 01..12) + bathroom.
const wanted = ['01','02','03','04','05','06','07','08','09','10','11','12','bathroom'];
const summaries = [];
for (const w of wanted) {
  const f = path.join(OUT, `r5b-b${w}-summary.json`);
  if (fs.existsSync(f)) summaries.push({ tag: w, file: f });
}

function parseSummary(text) {
  // Last well-formed JSON object: from the last '"products"' occurrence.
  const idx = text.lastIndexOf('"products"');
  if (idx < 0) return null;
  const start = text.lastIndexOf('{', idx);
  const slice = text.slice(start);
  return JSON.parse(slice);
}

const agg = {
  batches: [],
  totals: { products: 0, sketchesScanned: 0, externalSkipped: 0,
            decisionCounts: {}, levelCounts: {} },
  perProduct: {},        // product -> { A, B, wouldEmit, external, level }
  globalUnmapped: {},    // reason string -> count
  AwithNoReason: 0,      // A-projection-failed but unmapped empty
};

for (const { tag, file } of summaries) {
  const s = parseSummary(fs.readFileSync(file, 'utf8'));
  if (!s) { console.error(`! skip ${tag}: no JSON`); continue; }
  const dc = s.decisionCounts || {};
  const lc = s.levelCounts || {};
  agg.batches.push({ tag, products: s.products, sketchesScanned: s.sketchesScanned,
                    externalSkipped: s.externalSkipped, decisionCounts: dc, levelCounts: lc });
  agg.totals.products += s.products || 0;
  agg.totals.sketchesScanned += s.sketchesScanned || 0;
  agg.totals.externalSkipped += s.externalSkipped || 0;
  for (const [k,v] of Object.entries(dc)) agg.totals.decisionCounts[k] = (agg.totals.decisionCounts[k]||0)+v;
  for (const [k,v] of Object.entries(lc)) agg.totals.levelCounts[k] = (agg.totals.levelCounts[k]||0)+v;

  // Row-level aggregation for per-product + global unmapped.
  const rowsFile = path.join(OUT, `r5b-b${tag}-rows.txt`);
  if (!fs.existsSync(rowsFile)) continue;
  const lines = fs.readFileSync(rowsFile, 'utf8').split('\n');
  for (const line of lines) {
    const t = line.trim();
    if (!t || t.startsWith('===')) continue;
    let r; try { r = JSON.parse(t); } catch { continue; }
    const p = r.rel;
    if (!agg.perProduct[p]) agg.perProduct[p] = { A:0, B:0, wouldEmit:0, external:0, level:{} };
    const pp = agg.perProduct[p];
    if (r.decision === 'A-projection-failed') { pp.A++; if (!r.unmapped || r.unmapped.length===0) agg.AwithNoReason++; }
    else if (r.decision === 'B-provably-open') pp.B++;
    else if (r.decision === 'would-emit-parametric') pp.wouldEmit++;
    else if (r.decision === 'external-skipped') pp.external++;
    pp.level[r.level] = (pp.level[r.level]||0)+1;
    if (Array.isArray(r.unmapped)) for (const u of r.unmapped) agg.globalUnmapped[u] = (agg.globalUnmapped[u]||0)+1;
  }
}

// Sort helpers
const topUnmapped = Object.entries(agg.globalUnmapped).sort((a,b)=>b[1]-a[1]);
const productsWithIssues = Object.entries(agg.perProduct)
  .filter(([,v])=>v.A>0 || v.B>0)
  .sort((a,b)=>(b[1].A+b[1].B)-(a[1].A+a[1].B));

const report = [];
report.push('=== R-5b AGGREGATE (sketch-solved-no-closed-loop root-cause) ===');
report.push(`batches merged: ${agg.batches.map(b=>b.tag).join(', ')}`);
report.push(`products: ${agg.totals.products}  sketchesScanned: ${agg.totals.sketchesScanned}  externalSkipped: ${agg.totals.externalSkipped}`);
report.push(`decisionCounts: ${JSON.stringify(agg.totals.decisionCounts)}`);
report.push(`levelCounts: ${JSON.stringify(agg.totals.levelCounts)}`);
report.push('');
report.push('--- GLOBAL Top-N unmapped reasons (drives projection-failure fix) ---');
for (const [k,v] of topUnmapped) report.push(`  ${v}\t${k}`);
report.push('');
report.push(`A-projection-failed with EMPTY unmapped reason (genuine projection miss, no label): ${agg.AwithNoReason}`);
report.push('');
report.push('--- products carrying A and/or B (sorted by issue count) ---');
report.push('  product | A(proj-fail) | B(provably-open) | wouldEmit | external');
for (const [p,v] of productsWithIssues) {
  report.push(`  ${v.A}|${v.B}|${v.wouldEmit}|${v.external}  ${p}`);
}

fs.writeFileSync(path.join(OUT,'r5b-aggregate.json'), JSON.stringify(agg,null,2));
fs.writeFileSync(path.join(OUT,'r5b-aggregate-report.txt'), report.join('\n'));
console.log(report.join('\n'));
