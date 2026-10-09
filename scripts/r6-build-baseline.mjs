#!/usr/bin/env node
/**
 * R-6 baseline builder.
 *
 * Rebuilds the full-0309 *terminal* per-product status snapshot from the four
 * 2026-10-08 sweep logs (full-0309*.log in the fcstd-port out dir). The 0309
 * terminal run is the contract baseline for the regression gate: every product
 * has exactly one terminal status (RUN-OK / RUN-FAIL / CONV-FAIL / TIMEOUT /
 * MISSING). The gate (scripts/r6-regression-gate.mjs) asserts that no product
 * whose baseline status was RUN-OK regresses on a later re-run, and that every
 * RUN-FAIL / CONV-FAIL carries a known reason (逐条裁决).
 *
 * The 0309 logs were produced by an older rebased-sweep that emitted a flat
 * `status` string (not the instrumented `gaps`-bearing form used by R-5), so
 * this builder only reads { rel, stem, status, runError?, convertError? }.
 *
 * Usage:
 *   node scripts/r6-build-baseline.mjs
 * Writes D:/Faicad/faijs-freecad/out/full-0309-baseline.json
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const LOG_DIR = 'D:/Faicad/fcstd-port/out';
const OUT = 'D:/Faicad/faijs-freecad/out/full-0309-baseline.json';
const LOGS = ['full-0309.log', 'full-0309b.log', 'full-0309c.log', 'full-0309d.log'];

// Merge policy matches export-fcstd-full0309-final.py: later batch wins per
// stem (`merged.update(load(fn))`). The 0309 run was split across four shards
// (the first died at product 245 on a 2 GB V8 OOM, later shards resumed /
// re-covered), so a product may appear in several logs with different statuses
// as the run progressed; the last-seen status is the terminal one.
const byStem = new Map();
let rawLines = 0;
let dupOverwrite = 0;
for (const f of LOGS) {
  const p = `${LOG_DIR}/${f}`;
  if (!existsSync(p)) { console.error(`R-6 baseline: MISSING log ${p} — skipped`); continue; }
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const s = line.trim();
    if (!s.startsWith('{')) continue;
    let r;
    try { r = JSON.parse(s); } catch { continue; }
    const stem = r.stem || r.rel;
    if (!stem) continue;
    rawLines++;
    if (byStem.has(stem)) dupOverwrite++;
    byStem.set(stem, {
      rel: r.rel,
      stem,
      status: r.status || '(none)',
      runError: r.runError,
      convertError: r.convertError,
    });
  }
}

const products = [...byStem.values()];
const counts = {};
for (const p of products) counts[p.status] = (counts[p.status] || 0) + 1;

const result = {
  source: 'full-0309*.log (2026-10-08 terminal sweep, 3202 products)',
  generated: new Date().toISOString(),
  total: products.length,
  counts,
  products,
};

writeFileSync(OUT, JSON.stringify(result, null, 2));
console.log(`R-6 baseline: ${products.length} products (raw ${rawLines} lines, later-wins overwrites ${dupOverwrite})`);
console.log('counts:', JSON.stringify(counts));
console.log(`wrote ${OUT}`);
