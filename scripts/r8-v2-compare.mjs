// R-8 v2 verdict: compare the v2 rerun (this working tree, rotated local axes)
// against two references at once:
//
//   * v1 log   (out/r8-rerun-sweep.log) — the same products under R-8 v1
//     (table fix only). A v1 RUN-OK that becomes non-RUN-OK here is v2's own
//     regression: that is the change under test.
//   * baseline (out/full-0309-baseline.json) — the 2026-10-08 full-corpus
//     snapshot, i.e. BEFORE R-1/R-3/R-4/R-5b too. Differences here include the
//     honest costs those batches already paid, so they are reported separately
//     and must not be mistaken for fresh R-8 damage.
//
// Usage: node scripts/r8-v2-compare.mjs <v2-sweep.log...>
import { readFileSync } from 'node:fs';

const V1_LOG = 'out/r8-rerun-sweep.log';
const BASELINE = 'out/full-0309-baseline.json';
const norm = (p) => (p || '').replace(/\\/g, '/').toLowerCase();

const readRows = (p) =>
  readFileSync(p, 'utf8').split('\n').filter((l) => l.trim().startsWith('{')).map((l) => JSON.parse(l));

const v1 = readRows(V1_LOG);
const v1ByRel = new Map(v1.map((r) => [norm(r.rel), r.status]));
const base = JSON.parse(readFileSync(BASELINE, 'utf8'));
const baseByStem = new Map(base.products.map((p) => [p.stem, p]));

const logs = process.argv.slice(2);
let all = [];
for (const f of logs) all = all.concat(readRows(f));

const v2ByRel = new Map();
const statusCount = {};
for (const r of all) {
  v2ByRel.set(norm(r.rel), r);
  statusCount[r.status || '(none)'] = (statusCount[r.status || '(none)'] || 0) + 1;
}

const v2Regress = [];   // v1 RUN-OK -> v2 non-RUN-OK  (R-8 v2's own debt)
const v2Improve = [];
const baseRegress = [];
const noV1Ref = [];
for (const [key, r] of v2ByRel) {
  const v1s = v1ByRel.get(key);
  if (!v1s) { noV1Ref.push(r.rel); continue; }
  if (v1s === 'RUN-OK' && r.status !== 'RUN-OK') {
    v2Regress.push({ rel: r.rel, from: v1s, to: r.status, gaps: (r.gaps || []).map((g) => g.reason), runError: r.runError });
  }
  if (v1s !== 'RUN-OK' && r.status === 'RUN-OK') v2Improve.push({ rel: r.rel, from: v1s });
  const b = baseByStem.get(r.stem);
  if (b && b.status === 'RUN-OK' && r.status !== 'RUN-OK') baseRegress.push({ rel: r.rel, from: b.status, to: r.status });
}

console.log('=== R-8 v2 verdict ===');
console.log('v2 products measured:', v2ByRel.size, '| status:', JSON.stringify(statusCount));
if (noV1Ref.length) console.log('WARN not present in the v1 rerun (cannot compare):', noV1Ref.length, noV1Ref.slice(0, 5));
console.log('');
console.log('--- (A) v1 RUN-OK -> v2 non-RUN-OK : the R-8 v2 debt ---');
console.log('count:', v2Regress.length);
for (const x of v2Regress) {
  console.log(`  REGRESS ${x.rel} (${x.from} -> ${x.to})`);
  for (const g of x.gaps.slice(0, 3)) console.log(`      gap: ${g}`);
  if (x.runError) console.log(`      run: ${String(x.runError).slice(0, 160)}`);
}
console.log('');
console.log('--- (B) v1 non-RUN-OK -> v2 RUN-OK : v2 gains ---');
console.log('count:', v2Improve.length);
for (const x of v2Improve) console.log(`  IMPROVE ${x.rel} (${x.from} -> RUN-OK)`);
console.log('');
console.log('--- (C) 2026-10-08 baseline RUN-OK -> v2 non-RUN-OK (includes R-1/R-3/R-4/R-5b honest costs) ---');
console.log('count:', baseRegress.length);
for (const x of baseRegress.slice(0, 40)) console.log(`  BASE-REGRESS ${x.rel} (${x.from} -> ${x.to})`);
console.log('');
console.log(v2Regress.length === 0 ? 'VERDICT: no v1->v2 regression' : `VERDICT: ${v2Regress.length} v1->v2 regression(s)`);
