/**
 * W2 dressup fallback-reason census (faijs 0.57.1).
 *
 * Converts each fixture in `--list` and reads every dressup object's
 * disposition / parametricLevel / reason from the generated `mapping.json`,
 * then attaches the W2 mutually-exclusive primary bucket.
 *
 * Usage:
 *   npx tsx scripts/dressup-reason-census.ts --list out/dressup-batch-list.txt \
 *     --out out/dressup-reasons-057.jsonl
 */
import '@faicad/faijs';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { unzipSync } from 'fflate';
import { convertFcstdFile } from '../src/convert.js';
import {
  computeDressupScriptMetrics,
  parseBatchCheckArgs,
  resolveBatchTargets,
  resolveFixtureInputPath,
} from '../src/batch-dressup-metrics.js';
import {
  classifyDressupReason,
  isDressupObjectType,
  isReleasedDressup,
} from '../src/dressup-reason-classify.js';

interface CensusRow {
  rel: string;
  importBrepCalls?: number;
}

interface MappingObject {
  name: string;
  type: string;
  disposition: string;
  parametricLevel?: string;
  reason?: string;
}

const args = parseBatchCheckArgs(process.argv.slice(2));
if (!args.outPath) throw new Error('--out <jsonl> is required');
const censusPath = 'out/p3-1-closure/script-census.json';
const census = JSON.parse(readFileSync(censusPath, 'utf8')) as { rows: CensusRow[] };
const targets = resolveBatchTargets(
  census.rows.map((r) => ({ rel: r.rel, importBrepCalls: r.importBrepCalls ?? null })),
  args.listPath ? readFileSync(args.listPath, 'utf8').split(/\r?\n/) : [],
  args.wanted,
);

const outAbs = resolve(args.outPath);
mkdirSync(dirname(outAbs), { recursive: true });
writeFileSync(outAbs, '', 'utf8');

const emit = (row: Record<string, unknown>): void => {
  appendFileSync(outAbs, `${JSON.stringify(row)}\n`, 'utf8');
};

let done = 0;
for (const target of targets) {
  const rel = target.rel;
  const started = Date.now();
  try {
    const s = await convertFcstdFile(resolveFixtureInputPath(rel));
    if (!s.zip) {
      emit({ rel, ok: false, objects: [], elapsed: Date.now() - started, error: s.error ?? 'missing zip output' });
      continue;
    }
    const z = unzipSync(s.zip);
    const metrics = { imports: 0, fillet: 0, chamfer: 0, edgeChains: 0, geomEdgeCalls: 0 };
    for (const [k, v] of Object.entries(z)) {
      if (!k.endsWith('.faijs')) continue;
      const m = computeDressupScriptMetrics(new TextDecoder().decode(v));
      metrics.imports += m.imports;
      metrics.fillet += m.fillet;
      metrics.chamfer += m.chamfer;
      metrics.edgeChains += m.edgeChains;
      metrics.geomEdgeCalls += m.geomEdgeCalls;
    }
    const mappingBytes = z['mapping.json'];
    if (!mappingBytes) {
      emit({ rel, ok: false, objects: [], elapsed: Date.now() - started, error: 'mapping.json missing' });
      continue;
    }
    const mapping = JSON.parse(new TextDecoder().decode(mappingBytes)) as { objects?: MappingObject[] };
    const objects = (mapping.objects ?? [])
      .filter((o) => isDressupObjectType(o.type))
      .map((o) => {
        const reason = o.reason ?? '';
        const released = isReleasedDressup(o.parametricLevel, reason);
        const cls = classifyDressupReason(reason, o.parametricLevel);
        return {
          name: o.name,
          type: o.type,
          disposition: o.disposition,
          parametricLevel: o.parametricLevel ?? null,
          reason,
          normalizedReason: cls.normalizedReason,
          bucket: cls.bucket,
          subBucket: cls.subBucket ?? null,
          released,
        };
      });
    emit({
      rel, ok: true, ...metrics,
      objects,
      elapsed: Date.now() - started,
    });
  } catch (e) {
    emit({
      rel, ok: false, objects: [], elapsed: Date.now() - started,
      error: String((e as Error)?.message ?? e),
    });
  }
  done++;
  if (done % 10 === 0 || done === targets.length) {
    console.error(`dressup-reason-census: ${done}/${targets.length} ${rel}`);
  }
}
console.error(`dressup-reason-census: wrote ${targets.length} fixture row(s) to ${args.outPath}`);
