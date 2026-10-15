#!/usr/bin/env node
/**
 * N-4.1 (2026-10-15): product-level CONV-FAIL bucket census.
 *
 * WHY THIS EXISTS
 * ---------------
 * The N-series plan (docs/plans/2026-10-13-fcstd-port-next-phase-plan.md §4)
 * needs a STABLE, re-runnable census of the 493 CONV-FAIL products so that
 * point fixes are chosen from measured bucket populations instead of the
 * one-off "same-day aggregation" that produced the §0.2 table. This script
 * rebuilds that aggregation from the on-disk sweep artefacts and overlays the
 * N-2 / N-3 retests so resolved products drop out of the census.
 *
 * DATA SOURCES (all under out/, produced by scripts/rebased-sweep.ts):
 *   - r6-rescan-s00..s08 .json + .log  (authoritative full rescan, 2026-10-11)
 *   - r6-rescan-missing .json + .log    (346 clean-rel rescans)
 *   - n3-sweep-retest-b01..b03 .json    (94 sweep products, post-N-3)
 *   - n2-bolts-retest.log               (411 bolts, post-N-2 — RUN-FAIL family,
 *                                        recorded for completeness only)
 *
 * BRIDGING (same rule as scripts/r6-authoritative.mjs): the shard .json holds
 * the clean `rel`, the shard .log holds status/convertError/gaps; they are
 * joined by `stem`. Records whose rel is not in the 10-08 baseline are dropped
 * (the 346 GBK-garbled rels — covered by the clean missing rescan).
 *
 * OUTPUT:
 *   - stdout: bucket table (product count, gap-instance count, top feature types)
 *   - out/n4-convfail-census.json : machine-readable summary
 *   - out/n4-bucket-<bucket>.txt  : rel list per bucket (for --only retests)
 *
 * A product can carry several gap reasons, so bucket product counts sum to
 * more than the CONV-FAIL product total — same口径 as plan §0.2.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const OUT = 'out'

function readJson(p) {
  return JSON.parse(readFileSync(join(OUT, p), 'utf8'))
}

/** Parse a sweep .log (one JSON object per line) into stem -> record. */
function parseLog(p) {
  const m = new Map()
  if (!existsSync(join(OUT, p))) return m
  for (const line of readFileSync(join(OUT, p), 'utf8').split('\n')) {
    if (!line.trim().startsWith('{')) continue
    try {
      const r = JSON.parse(line)
      if (r.stem) m.set(r.stem, r)
    } catch { /* stderr leakage (planegcs redundant-solving) — skip */ }
  }
  return m
}

/** Parse a sweep .json report (array of records) into rel -> record. */
function parseJsonReport(p) {
  const m = new Map()
  if (!existsSync(join(OUT, p))) return m
  for (const r of readJson(p)) if (r.rel) m.set(r.rel, r)
  return m
}

// --- 1. baseline rel whitelist (clean rels only; never trust baseline.json
//        for rel extraction per convergence-plan §15.3.1 — here we only need
//        the rel SET, which the repair script already de-corrupted).
const baseline = readJson('full-0309-baseline.json')
const baselineRels = new Set(baseline.products.map((p) => p.rel))

// --- 2. merge the authoritative rescan shards (json rel + log status/gaps).
const shards = []
for (let i = 0; i <= 8; i++) shards.push(`r6-rescan-s${String(i).padStart(2, '0')}`)
shards.push('r6-rescan-missing')

/** rel -> { status, gaps: [{name,type,reason}] } */
const byRel = new Map()
for (const sh of shards) {
  const jsonArr = existsSync(join(OUT, `${sh}.json`)) ? readJson(`${sh}.json`) : []
  const logMap = parseLog(`${sh}.log`)
  for (const r of jsonArr) {
    if (!r.stem || !baselineRels.has(r.rel)) continue
    const logR = logMap.get(r.stem) || {}
    byRel.set(r.rel, {
      status: logR.status || (r.converted && r.ran ? 'RUN-OK' : '(none)'),
      gaps: logR.gaps || r.gaps || [],
    })
  }
}

// --- 3. overlay the N-3 sweep retest (products re-measured post-fix).
const n3 = parseJsonReport('n3-sweep-retest-b01.json')
for (const p of ['n3-sweep-retest-b02.json', 'n3-sweep-retest-b03.json']) {
  for (const [rel, r] of parseJsonReport(p)) n3.set(rel, r)
}
let resolvedByN3 = 0
for (const [rel, r] of n3) {
  const cur = byRel.get(rel)
  if (!cur) continue
  const st = r.status || (r.converted && r.ran ? 'RUN-OK' : '(none)')
  if (cur.status === 'CONV-FAIL' && st !== 'CONV-FAIL') {
    resolvedByN3++
    byRel.set(rel, { status: st, gaps: r.gaps || [] })
  }
}

// --- 4. bucket the surviving CONV-FAIL products.
/** 'sweep-transition-unsupported:transformed' -> 'sweep-transition-unsupported' */
function baseReason(reason) {
  const i = reason.indexOf(':')
  return i < 0 ? reason : reason.slice(0, i)
}
/** Group the two pattern variants so the census matches plan §0.2 口径. */
function groupedReason(reason) {
  const b = baseReason(reason)
  if (b === 'linear-pattern-missing-source' || b === 'polar-pattern-missing-source') {
    return 'pattern-missing-source'
  }
  return b
}

const convFail = [...byRel.entries()].filter(([, v]) => v.status === 'CONV-FAIL')
const buckets = new Map() // groupedReason -> { products:Set, instances:number, types:Map, rawReasons:Map, rawReasonProducts:Map }
for (const [rel, v] of convFail) {
  for (const g of v.gaps) {
    const key = groupedReason(g.reason)
    let b = buckets.get(key)
    if (!b) {
      b = { products: new Set(), instances: 0, types: new Map(), rawReasons: new Map(), rawReasonProducts: new Map() }
      buckets.set(key, b)
    }
    b.products.add(rel)
    b.instances++
    b.types.set(g.type, (b.types.get(g.type) || 0) + 1)
    b.rawReasons.set(g.reason, (b.rawReasons.get(g.reason) || 0) + 1)
    if (!b.rawReasonProducts.has(g.reason)) b.rawReasonProducts.set(g.reason, new Set())
    b.rawReasonProducts.get(g.reason).add(rel)
  }
}
// Products whose CONV-FAIL carries NO gap record at all (convertError only).
const noGap = convFail.filter(([, v]) => v.gaps.length === 0)

// --- 5. report.
const rows = [...buckets.entries()].sort((a, b) => b[1].products.size - a[1].products.size)
console.log('=== N-4 CONV-FAIL BUCKET CENSUS (product-level, dedup by rel) ===')
console.log(`shards merged: ${shards.length} (r6 authoritative + missing rescan)`)
console.log(`baseline rels: ${baselineRels.size}  merged records: ${byRel.size}`)
console.log(`CONV-FAIL products (r6, 10-11): ${[...byRel.values()].filter((v) => v.status === 'CONV-FAIL').length + resolvedByN3}`)
console.log(`resolved by N-3 retest overlay: ${resolvedByN3}`)
console.log(`CONV-FAIL products (census, post-N-3): ${convFail.length}`)
console.log(`CONV-FAIL products with zero gap records: ${noGap.length}`)
console.log('')
console.log('bucket                        products  instances  top feature types')
for (const [key, b] of rows) {
  const types = [...b.types.entries()].sort((x, y) => y[1] - x[1]).slice(0, 3)
    .map(([t, n]) => `${t}x${n}`).join(' ')
  console.log(`${key.padEnd(28)} ${String(b.products.size).padStart(8)} ${String(b.instances).padStart(11)}  ${types}`)
}
console.log('')
console.log('--- raw reason strings inside each grouped bucket (instances / products) ---')
for (const [key, b] of rows) {
  const raws = [...b.rawReasons.entries()].sort((x, y) => y[1] - x[1])
    .map(([r, n]) => `${r} (${n}/${b.rawReasonProducts.get(r).size})`).join('; ')
  console.log(`${key}: ${raws}`)
}

// --- 6. per-bucket rel lists + machine-readable summary.
for (const [key, b] of rows) {
  const rels = [...b.products].sort()
  writeFileSync(join(OUT, `n4-bucket-${key}.txt`), rels.join('\n') + '\n', 'utf8')
}
const summary = {
  generated: new Date().toISOString(),
  inputs: { shards, n3Retest: ['n3-sweep-retest-b01.json', 'n3-sweep-retest-b02.json', 'n3-sweep-retest-b03.json'] },
  merged: byRel.size,
  convFailR6: [...byRel.values()].filter((v) => v.status === 'CONV-FAIL').length + resolvedByN3,
  resolvedByN3,
  convFailCensus: convFail.length,
  convFailNoGapRecords: noGap.map(([rel]) => rel),
  buckets: Object.fromEntries(rows.map(([key, b]) => [key, {
    products: b.products.size,
    instances: b.instances,
    types: Object.fromEntries(b.types),
    rawReasons: Object.fromEntries([...b.rawReasons.entries()].map(([r, n]) =>
      [r, { instances: n, products: b.rawReasonProducts.get(r).size }])),
  }])),
}
writeFileSync(join(OUT, 'n4-convfail-census.json'), JSON.stringify(summary, null, 2), 'utf8')
console.log('')
console.log(`wrote out/n4-convfail-census.json + out/n4-bucket-<bucket>.txt (${rows.length} buckets)`)
