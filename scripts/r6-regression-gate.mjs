#!/usr/bin/env node
/**
 * R-6 regression gate.
 *
 * Compares a (partial or full) re-run sweep against the terminal baseline
 * (scripts/r6-build-baseline.mjs → out/full-0309-baseline.json) and enforces
 * the two acceptance rules from the convergence plan (§6 R-6 / 路线 5):
 *
 *   1. PASS set must not regress: every product whose BASELINE status was
 *      RUN-OK must still be RUN-OK (or better) on the re-run. A RUN-OK →
 *      non-RUN-OK flip is a hard gate failure (non-zero exit).
 *   2. Every RUN-FAIL / CONV-FAIL must carry a known reason (逐条裁决):
 *      RUN-FAIL ⇒ a non-empty runError; CONV-FAIL ⇒ a non-empty gaps[] reason
 *      (or convertError). Products failing this are listed as warnings.
 *
 * The re-run may cover only the products affected by a change (incremental
 * gate); products not present in the re-run are simply not checked. Provide a
 * full re-run to assert the whole PASS set.
 *
 * Usage:
 *   node scripts/r6-regression-gate.mjs [sweepLog ...] [--baseline OUT]
 * Exit code: 1 if any RUN-OK→non-RUN-OK regression, else 0.
 */
import { existsSync, readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const baselineArg = args.indexOf('--baseline');
const BASELINE = baselineArg >= 0 ? args[baselineArg + 1] : 'D:/Faicad/faijs-freecad/out/full-0309-baseline.json';
const logs = args.filter((a, i) => a !== '--baseline' && args[i - 1] !== '--baseline');

if (logs.length === 0) {
  console.error('R-6 gate: provide one or more re-run sweep logs (JSON-line).');
  console.error('  node scripts/r6-regression-gate.mjs out/r5-convfail-sweep.log');
  process.exit(2);
}
if (!existsSync(BASELINE)) {
  console.error(`R-6 gate: baseline not found: ${BASELINE}`);
  console.error('  run: node scripts/r6-build-baseline.mjs');
  process.exit(2);
}

function norm(s) {
  const t = String(s == null ? '' : s);
  return t.replace(/[A-Za-z]:[\\/][^ ]+/g, '<path>').replace(/\d+/g, '#').slice(0, 120);
}

// baseline: stem -> { status, rel }
const base = JSON.parse(readFileSync(BASELINE, 'utf8'));
const baseMap = new Map(base.products.map((p) => [p.stem, p]));

// current re-run: stem -> { status, rel, gaps, runError, convertError }
const curMap = new Map();
for (const log of logs) {
  if (!existsSync(log)) { console.error(`R-6 gate: re-run log missing: ${log}`); process.exit(2); }
  for (const line of readFileSync(log, 'utf8').split('\n')) {
    const s = line.trim();
    if (!s.startsWith('{')) continue;
    let r;
    try { r = JSON.parse(s); } catch { continue; }
    const stem = r.stem || r.rel;
    if (!stem) continue;
    curMap.set(stem, r);
  }
}

const regressions = []; // baseline RUN-OK -> current != RUN-OK (hard fail)
const fixed = [];       // baseline != RUN-OK -> current RUN-OK (good news)
const noReason = [];    // current RUN-FAIL/CONV-FAIL without a reason (warn)
const inBaseline = [];  // current products that exist in baseline

for (const [stem, cur] of curMap) {
  const b = baseMap.get(stem);
  if (b) inBaseline.push(stem);
  const curStatus = cur.status || '(none)';

  // rule 1: PASS regression
  if (b && b.status === 'RUN-OK' && curStatus !== 'RUN-OK') {
    regressions.push({ stem, rel: cur.rel || b.rel, baseline: 'RUN-OK', current: curStatus });
  }
  // positive flip
  if (b && b.status !== 'RUN-OK' && curStatus === 'RUN-OK') {
    fixed.push({ stem, rel: cur.rel || b.rel, baseline: b.status, current: 'RUN-OK' });
  }

  // rule 2: reason coverage for failure buckets
  if (curStatus === 'RUN-FAIL' || curStatus === 'CONV-FAIL') {
    let reason = null;
    if (curStatus === 'RUN-FAIL') {
      reason = cur.runError ? norm(cur.runError) : null;
    } else {
      const gaps = Array.isArray(cur.gaps) ? cur.gaps : [];
      reason = gaps.length ? gaps.map((g) => g.reason || '(empty)').join(';') : (cur.convertError ? norm(cur.convertError) : null);
    }
    if (!reason) noReason.push({ stem, rel: cur.rel || (b && b.rel), status: curStatus, raw: cur.runError || cur.convertError || '(none)' });
  }
}

// report
console.log('=== R-6 regression gate ===');
console.log(`baseline: ${base.total} products (${JSON.stringify(base.counts)})`);
console.log(`re-run  : ${curMap.size} products (${inBaseline.length} matched in baseline)`);
console.log('');
console.log(`RUN-OK → non-RUN-OK regressions : ${regressions.length}  ${regressions.length ? '<<< GATE FAIL' : '(none)'}`);
for (const r of regressions) console.log(`  REGRESS ${r.stem}  ${r.rel}\n          baseline=RUN-OK current=${r.current}`);
console.log(`non-RUN-OK → RUN-OK fixed         : ${fixed.length}`);
for (const r of fixed.slice(0, 20)) console.log(`  FIXED   ${r.stem}  ${r.rel}  (was ${r.baseline})`);
if (fixed.length > 20) console.log(`  ... and ${fixed.length - 20} more`);
console.log(`RUN-FAIL/CONV-FAIL without reason : ${noReason.length}  ${noReason.length ? '(warn)' : '(all adjudicated)'}`);
for (const r of noReason) console.log(`  NO-REASON ${r.stem} [${r.status}] ${r.rel} :: ${norm(r.raw)}`);

const ok = regressions.length === 0;
console.log('');
console.log(ok ? 'GATE: PASS (no RUN-OK regression)' : 'GATE: FAIL (RUN-OK regression present)');
process.exit(ok ? 0 : 1);
