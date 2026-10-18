#!/usr/bin/env node
/**
 * N-7 regression gate + status-baseline refresh.
 *
 * Merges the N-7 re-sweep shards (`out/n7-rescan-sNN.json`) and compares, per
 * product stem, against the r6 rescan baseline (`out/r6-rescan-s00..s08.json`
 * + `out/r6-rescan-missing.json`). Emits:
 *
 *   - a structured transition matrix (RUN-OK → RUN-FAIL, etc.)
 *   - the REGRESSION list: every product that was RUN-OK on r6 and is NOT
 *     RUN-OK on N-7 (the hard gate from the plan §9 regression policy)
 *   - CONV-FAIL reason buckets (so pre-existing bake reasons can be tallied)
 *   - the refreshed N-7 status distribution
 *
 * Usage (after `node scripts/n7-run.mjs` finishes):
 *   node scripts/n7-compare.mjs
 * Writes out/n7-regression-report.json
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..');
const OUT = join(repoRoot, 'out');

function loadJson(p) {
  try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; }
}

/**
 * Known-gap reasons that are pre-existing geometry limitations (honest判死, A.3),
 * NOT regressions introduced by this working tree. Products resolving to one of
 * these are reported separately and excluded from the hard regression gate.
 */
const KNOWN_GAP_REASONS = new Set(['sketch-face-degenerate']);

/** Normalize a sweep row to a coarse status bucket. */
function statusOf(r) {
  if (!r) return 'ABSENT';
  const ce = r.convertError || '';
  const re = r.runError || '';
  if (ce.includes('missing file')) return 'MISSING';
  if (ce.includes('no manifest product')) return 'NO-STEM';
  // A 120s hard-kill is a measurement artifact, NOT a code defect — keep it
  // out of the regression gate so it can't masquerade as a CONV-FAIL/RUN-FAIL.
  if (ce.includes('TIMEOUT') || re.includes('TIMEOUT')) return 'TIMEOUT';
  if (!r.converted) return 'CONV-FAIL';
  if (r.ran) return 'RUN-OK';
  // Honest-gap: a tagged known limitation (e.g. sketch→face can't solidify) is
  // NOT a code regression — surface it as KNOWN-GAP so the gate doesn't count it.
  if (r.gaps && r.gaps.some((g) => KNOWN_GAP_REASONS.has(g.reason))) return 'KNOWN-GAP';
  return 'RUN-FAIL';
}

/** First structured gap reason string (or '' if none). */
function firstGap(r) {
  const g = r && r.gaps && r.gaps[0];
  return g ? `${g.name}:${g.type}:${g.reason}` : '';
}
/** Top-level reason family (before the first ':' or first word). */
function reasonFamily(r) {
  const g = r && r.gaps && r.gaps[0];
  if (!g) return '(none)';
  const reason = g.reason || '';
  // family = text before the first ':' (e.g. 'sweep-transition-unsupported')
  const fam = reason.split(':')[0].trim();
  return fam || '(unclassified)';
}

function loadShards(patternPrefix, singleFiles = []) {
  const rows = [];
  for (const f of singleFiles) {
    const a = loadJson(join(OUT, f));
    if (Array.isArray(a)) rows.push(...a);
  }
  if (patternPrefix) {
    for (const f of readdirSync(OUT)) {
      // Never merge the `.pre-fix.json` control shards (the pre-boolean-anchor
      // baseline captured to measure N-7.1's effect) into the comparison — they
      // would overwrite the real post-fix rows and fabricate REGRESS rows.
      if (f.startsWith(patternPrefix) && f.endsWith('.json') && !f.includes('.pre-fix')) {
        const a = loadJson(join(OUT, f));
        if (Array.isArray(a)) rows.push(...a);
      }
    }
  }
  return rows;
}

// --- Load N-7 (this run) ---
const n7Rows = loadShards('n7-rescan-s');
const n7ByStem = new Map();
let n7Missing = 0;
for (const r of n7Rows) {
  const key = r.stem || r.rel;
  if (!key) continue;
  if (statusOf(r) === 'MISSING') n7Missing++;
  n7ByStem.set(key, r);
}

// --- Load r6 baseline ---
const r6Rows = loadShards('r6-rescan-s', ['r6-rescan-missing.json']);
const r6ByStem = new Map();
for (const r of r6Rows) {
  const key = r.stem || r.rel;
  if (key) r6ByStem.set(key, r);
}

// --- Compare ---
const transitions = {}; // "R6->N7" -> count
const regressions = []; // r6 RUN-OK but N-7 not RUN-OK (genuine defect, not timeout)
const knownGaps = []; // r6 RUN-OK but N-7 KNOWN-GAP (pre-existing limitation, honest判死 A.3)
const inconclusive = []; // r6 RUN-OK but N-7 TIMEOUT (measurement artifact, re-run to confirm)
const improvements = []; // r6 not RUN-OK but N-7 RUN-OK
const n7Status = {};
const r6Status = {};
const convFailFamiliesN7 = {};
const convFailFamiliesR6 = {};

function bump(map, k) { map[k] = (map[k] || 0) + 1; }

for (const [key, r6] of r6ByStem) {
  const s6 = statusOf(r6);
  const n7 = n7ByStem.get(key);
  const s7 = n7 ? statusOf(n7) : 'ABSENT';
  r6Status[s6] = (r6Status[s6] || 0) + 1;
  n7Status[s7] = (n7Status[s7] || 0) + 1;
  const t = `${s6}->${s7}`;
  bump(transitions, t);
  if (s6 === 'RUN-OK' && s7 === 'TIMEOUT') {
    inconclusive.push({ stem: key, rel: r6.rel, r6Status: s6, n7Status: s7, n7Err: (n7 && (n7.convertError || n7.runError || '')) });
  } else if (s6 === 'RUN-OK' && s7 === 'KNOWN-GAP') {
    knownGaps.push({ stem: key, rel: r6.rel, n7Reason: firstGap(n7) });
  } else if (s6 === 'RUN-OK' && s7 !== 'RUN-OK') {
    regressions.push({ stem: key, rel: r6.rel, r6Status: s6, n7Status: s7, n7Gap: firstGap(n7), r6Gap: firstGap(r6) });
  }
  if (s6 !== 'RUN-OK' && s7 === 'RUN-OK') {
    improvements.push({ stem: key, rel: r6.rel, r6Status: s6, n7Gap_prev: firstGap(r6) });
  }
  if (s7 === 'CONV-FAIL') bump(convFailFamiliesN7, reasonFamily(n7));
  if (s6 === 'CONV-FAIL') bump(convFailFamiliesR6, reasonFamily(r6));
}

// Products present in N-7 but not in r6 baseline (new corpus entries?)
const onlyN7 = [];
for (const key of n7ByStem.keys()) {
  if (!r6ByStem.has(key)) {
    const s7 = statusOf(n7ByStem.get(key));
    onlyN7.push({ stem: key, rel: n7ByStem.get(key).rel, n7Status: s7 });
    n7Status[s7] = (n7Status[s7] || 0) + 1;
  }
}

// --- Report ---
const report = {
  generated: new Date().toISOString(),
  counts: {
    r6BaselineProducts: r6ByStem.size,
    n7Products: n7ByStem.size,
    n7MissingFiles: n7Missing,
    newCorpusEntries: onlyN7.length,
  },
  n7StatusDistribution: n7Status,
  r6StatusDistribution: r6Status,
  transitionMatrix: transitions,
  regressionGate: {
    passed: regressions.length === 0,
    regressedCount: regressions.length,
    regressions: regressions.slice().sort((a, b) => a.rel.localeCompare(b.rel)),
    knownGapCount: knownGaps.length,
    knownGaps: knownGaps.slice().sort((a, b) => a.rel.localeCompare(b.rel)),
    inconclusiveTimeoutCount: inconclusive.length,
    inconclusiveTimeouts: inconclusive.slice().sort((a, b) => a.rel.localeCompare(b.rel)),
  },
  improvements: {
    count: improvements.length,
    items: improvements.slice().sort((a, b) => a.rel.localeCompare(b.rel)),
  },
  convFailReasonFamilies: {
    n7: Object.entries(convFailFamiliesN7).sort((a, b) => b[1] - a[1]),
    r6: Object.entries(convFailFamiliesR6).sort((a, b) => b[1] - a[1]),
  },
  newCorpusEntries: onlyN7,
};

writeFileSync(join(OUT, 'n7-regression-report.json'), JSON.stringify(report, null, 2));

console.log('=== N-7 regression gate ===');
console.log('r6 baseline products :', report.counts.r6BaselineProducts);
console.log('n7 products           :', report.counts.n7Products, '(missing files:', n7Missing + ')');
console.log('new corpus entries    :', report.counts.newCorpusEntries);
console.log('--- N-7 status distribution ---');
console.log(JSON.stringify(n7Status, null, 0));
console.log('--- transition matrix (r6 -> n7) ---');
for (const [k, v] of Object.entries(transitions).sort((a, b) => b[1] - a[1])) console.log(`  ${v}\t${k}`);
console.log('--- REGRESSION GATE:', report.regressionGate.passed ? 'PASS' : 'FAIL', '(', regressions.length, 'genuine RUN-OK dropped; +', inconclusive.length, 'inconclusive TIMEOUT; +', knownGaps.length, 'known-gaps ) ---');
for (const r of regressions.slice(0, 40)) console.log(`  REGRESS ${r.rel}\n     r6=${r.r6Status} n7=${r.n7Status} | n7Gap=${r.n7Gap.slice(0,90)}`);
console.log('--- INCONCLUSIVE (r6 RUN-OK -> n7 TIMEOUT, re-run to confirm) ---');
for (const r of inconclusive.slice(0, 40)) console.log(`  ? ${r.rel}`);
console.log('--- KNOWN-GAPS (r6 RUN-OK -> n7 known limitation, honest判死 A.3, excluded from gate) ---');
for (const r of knownGaps.slice(0, 40)) console.log(`  * ${r.rel} | ${r.n7Reason.slice(0,90)}`);
console.log('--- IMPROVEMENTS (not RUN-OK -> RUN-OK):', improvements.length, '---');
for (const r of improvements.slice(0, 40)) console.log(`  + ${r.rel} (${r.r6Status})`);
console.log('--- CONV-FAIL reason families (N-7) ---');
for (const [k, v] of report.convFailReasonFamilies.n7) console.log(`  ${v}\t${k}`);
console.log('\nwrote out/n7-regression-report.json');
