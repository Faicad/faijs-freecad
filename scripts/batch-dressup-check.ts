/**
 * W0 dressup batch runner (faijs 0.57.1).
 *
 * Usage:
 *   npx tsx scripts/batch-dressup-check.ts --list out/dressup-batch-list.txt \
 *     --baseline-json out/dressup-head-baseline-057.json --out out/dressup-batch-1.jsonl
 *
 * - `--list` reads one fixture rel per line (relative to `fixtures/`) with no
 *   opHistogram filter; `--out` is overwritten per batch, never appended across runs.
 * - Positional args (e.g. `library/074.FCStd`) filter to those rels / run single smoke.
 * - Without `--list` or positional args it runs all census rows.
 * - Output is one JSON row per fixture with imports=null, ok=false, error on failure.
 */
import '@faicad/faijs';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { convertFcstdFile } from '../src/convert.js';
import { unzipSync } from 'fflate';
import {
  computeDressupScriptMetrics,
  parseBatchCheckArgs,
  resolveBaselineImports,
  resolveBatchTargets,
  resolveFixtureInputPath,
} from '../src/batch-dressup-metrics.js';
import type { DressupScriptMetrics } from '../src/batch-dressup-metrics.js';

interface CensusRow {
  rel: string;
  purity?: { importBrepCalls?: number };
}

const args = parseBatchCheckArgs(process.argv.slice(2));
const census = JSON.parse(readFileSync('out/p3-1-closure/script-census.json', 'utf8')) as { rows: CensusRow[] };
const censusRows = census.rows.map((r) => ({
  rel: r.rel,
  importBrepCalls: typeof r.purity?.importBrepCalls === 'number' ? r.purity.importBrepCalls : null,
}));
const listLines = args.listPath ? readFileSync(args.listPath, 'utf8').split(/\r?\n/) : [];
const targets = resolveBatchTargets(censusRows, listLines, args.wanted);

let baseline: unknown = null;
if (args.baselinePath) {
  if (!existsSync(args.baselinePath)) {
    if (!args.outPath && targets.length === 1) {
      // Allow single-file smoke runs before the full baseline JSON exists.
    } else {
      throw new Error(`baseline JSON not found: ${args.baselinePath}`);
    }
  } else {
    baseline = JSON.parse(readFileSync(args.baselinePath, 'utf8'));
  }
}

if (args.outPath) {
  const abs = resolve(args.outPath);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, '', 'utf8');
}
let emitted = 0;
const emit = (row: Record<string, unknown>): void => {
  const line = JSON.stringify(row);
  emitted++;
  if (args.outPath) appendFileSync(resolve(args.outPath), `${line}\n`, 'utf8');
  else console.log(line);
  if (emitted % 10 === 0 || emitted === targets.length) {
    console.error(`batch-dressup-check: ${emitted}/${targets.length} ${String(row.rel)}`);
  }
};

const ZERO_METRICS: DressupScriptMetrics = {
  imports: 0,
  edgeChains: 0,
  selectorSelections: 0,
  geomEdgeCalls: 0,
  legacyCadGeomCalls: 0,
  nthMissingKernel: 0,
  fillet: 0,
  chamfer: 0,
};

let started = Date.now();
for (const target of targets) {
  const rel = target.rel;
  const prevImport = resolveBaselineImports(baseline, rel);
  const baseRow = {
    rel,
    prevImport,
    censusImport: target.censusImport,
  };
  started = Date.now();
  try {
    const inputPath = resolveFixtureInputPath(rel);
    const s = await convertFcstdFile(inputPath);
    if (!s.zip) {
      emit({
        ...baseRow, imports: null, l3: s.counts?.l3Prime ?? null, trans: s.counts?.translated ?? null,
        preserved: s.counts?.preservedOnly ?? null, edgeChains: 0, selectorSelections: 0,
        geomEdgeCalls: 0, legacyCadGeomCalls: 0, nthMissingKernel: 0, fillet: 0, chamfer: 0,
        gaps: s.gaps?.slice(0, 2) ?? [], elapsed: Date.now() - started, ok: false,
        error: s.error ?? 'missing zip output',
      });
      continue;
    }
    const z = unzipSync(s.zip);
    const metrics: DressupScriptMetrics = { ...ZERO_METRICS };
    for (const [k, v] of Object.entries(z)) {
      if (!k.endsWith('.faijs')) continue;
      const m = computeDressupScriptMetrics(new TextDecoder().decode(v));
      for (const key of Object.keys(metrics) as (keyof DressupScriptMetrics)[]) metrics[key] += m[key];
    }
    emit({
      ...baseRow,
      imports: metrics.imports,
      l3: s.counts?.l3Prime,
      trans: s.counts?.translated,
      preserved: s.counts?.preservedOnly,
      edgeChains: metrics.edgeChains,
      selectorSelections: metrics.selectorSelections,
      geomEdgeCalls: metrics.geomEdgeCalls,
      legacyCadGeomCalls: metrics.legacyCadGeomCalls,
      nthMissingKernel: metrics.nthMissingKernel,
      fillet: metrics.fillet,
      chamfer: metrics.chamfer,
      gaps: s.gaps?.slice(0, 2) ?? [],
      elapsed: Date.now() - started,
      ok: s.ok === true,
    });
  } catch (e) {
    emit({
      ...baseRow, imports: null, l3: null, trans: null, preserved: null,
      edgeChains: 0, selectorSelections: 0, geomEdgeCalls: 0, legacyCadGeomCalls: 0,
      nthMissingKernel: 0, fillet: 0, chamfer: 0, gaps: [],
      elapsed: Date.now() - started, ok: false,
      error: String((e as Error)?.message ?? e),
    });
  }
}
console.error(`batch-dressup-check: wrote ${targets.length} target(s)${args.outPath ? ` to ${args.outPath}` : ''}`);
