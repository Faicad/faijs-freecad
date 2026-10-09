#!/usr/bin/env node
/**
 * R-5 gap bucket profiler.
 *
 * Reads an instrumented `rebased-sweep.ts` log (one JSON object per product,
 * each CONV-FAIL row now carrying `gaps: {name,type,reason}[]`) and buckets the
 * corpus by:
 *   - CONV-FAIL: per `gaps[].reason` product counts + gap-entry counts
 *   - TIMEOUT: product count
 *   - MISSING: product count
 *
 * The 2026-10-08 full run dropped `gaps` from the sweep log, so this profiler
 * only makes sense against a log produced AFTER `rebased-sweep.ts` was
 * instrumented to emit `gaps`.
 *
 * Usage:
 *   node scripts/r5-gap-buckets.mjs [sweepLog] [outJson]
 *   (defaults: D:/Faicad/fcstd-port/out/r5-convfail-sweep.log, out/r5-gap-buckets.json)
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const LOG = process.argv[2] ?? 'D:/Faicad/fcstd-port/out/r5-convfail-sweep.log';
const OUT = process.argv[3] ?? join(here, '..', 'out', 'r5-gap-buckets.json');

if (!existsSync(LOG)) {
  console.error(`R-5 profiler: log not found: ${LOG}`);
  console.error('Run the instrumented sweep first, e.g.:');
  console.error('  node node_modules/tsx/dist/cli.mjs scripts/rebased-sweep.ts \\');
  console.error('    --only out/r5-convfail-list.txt --out D:/Faicad/fcstd-port/out/r5-convfail-steps');
  process.exit(2);
}

// Merge by stem (later wins), mirroring rebased-sweep export semantics.
const merged = new Map();
for (const line of readFileSync(LOG, 'utf8').split('\n')) {
  const s = line.trim();
  if (!s.startsWith('{')) continue;
  let r;
  try { r = JSON.parse(s); } catch { continue; }
  const k = r.stem || r.rel;
  if (k) merged.set(k, r);
}

const rows = [...merged.values()];
const cf = rows.filter((r) => r.status === 'CONV-FAIL');
const to = rows.filter((r) => r.status === 'TIMEOUT');
const mi = rows.filter((r) => r.status === 'MISSING');

// Bucket CONV-FAIL by gap reason. A product may carry several gaps; count both
// the product (does it contain this reason at all) and the raw gap entries.
const byReasonProducts = new Map();
const byReasonEntries = new Map();
let noGapCaptured = 0;
for (const r of cf) {
  const gaps = Array.isArray(r.gaps) ? r.gaps : [];
  if (gaps.length === 0) { noGapCaptured++; continue; }
  const seen = new Set();
  for (const g of gaps) {
    const reason = g.reason || '(empty reason)';
    byReasonEntries.set(reason, (byReasonEntries.get(reason) || 0) + 1);
    if (!seen.has(reason)) { seen.add(reason); byReasonProducts.set(reason, (byReasonProducts.get(reason) || 0) + 1); }
  }
}

const reasonTable = [...byReasonProducts.entries()].sort((a, b) => b[1] - a[1]);

console.log(`=== R-5 gap bucket (source: ${LOG}) ===`);
console.log(`merged products: ${rows.length}`);
console.log(`CONV-FAIL: ${cf.length}  TIMEOUT: ${to.length}  MISSING: ${mi.length}`);
console.log(`CONV-FAIL with gaps captured: ${cf.length - noGapCaptured}  (no gaps field: ${noGapCaptured})`);
console.log('');
console.log('reason                                    | products | gap-entries');
console.log('-------------------------------------------+----------+-----------');
for (const [reason, p] of reasonTable) {
  const e = byReasonEntries.get(reason) || 0;
  console.log(`${reason.padEnd(42, ' ')}| ${String(p).padStart(8)} | ${String(e).padStart(9)}`);
}

const result = {
  source: LOG,
  mergedN: rows.length,
  buckets: { CONV_FAIL: cf.length, TIMEOUT: to.length, MISSING: mi.length },
  convFailWithGapsCaptured: cf.length - noGapCaptured,
  convFailNoGapField: noGapCaptured,
  reasons: reasonTable.map(([reason, products]) => ({ reason, products, entries: byReasonEntries.get(reason) || 0 })),
  timeoutRels: to.map((r) => r.rel),
  missingRels: mi.map((r) => r.rel),
};
writeFileSync(OUT, JSON.stringify(result, null, 2));
console.log(`\nwrote ${resolve(OUT)}`);
