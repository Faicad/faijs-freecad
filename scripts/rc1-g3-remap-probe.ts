/**
 * R-1 probe: replay the convert-time edge-remap verdict for every G3 target
 * (PartDesign/Part fillet+chamfer) of a corpus file, WITHOUT emitting code.
 *
 * Why it exists: the 2026-10-08 full run left 30 G3-family samples RUN-FAIL.
 * Every one of them is an `edgeRef` (or fillet-kernel) rejection that the
 * convert-time predictor let through. The iron rule says a RUN-FAIL is a
 * predictor bug: the verdict must have been an honest bake. To find out which
 * branch each sample took we need the verdict itself, and `convertFcstdFile`
 * keeps it internal — so this script replays the same loop (convert.ts:388-439)
 * over the same inputs and prints the branch per feature:
 *
 *   ok-map        remap succeeded, N frozen ordinals re-anchored
 *   ok-identity   G3-5 identity fallback (predictor infrastructure failed,
 *                 empty map ⇒ frozen ordinals emitted verbatim)
 *   fail          honest bake (predictor proved the ordinals unusable)
 *
 * Usage:
 *   node node_modules/tsx/dist/cli.mjs scripts/rc1-g3-remap-probe.ts \
 *     --only <rel-list.txt> [--corpus <dir>] [--out <json>]
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { unpackFcstd, memberText } from '../src/unpack.js';
import { parseDocumentXml, type FcstdObject } from '../src/document.js';
import { shapeBrpFile } from '../src/external-geo.js';
import {
  buildLooseReplayOps,
  buildReplayOps,
  computeEdgeOrdinalRemap,
  replayChain,
  type EdgeRemapKernel,
} from '../src/edge-remap.js';
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';
import { bodyFeatureNames } from '../src/codegen.js';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..');

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const onlyList = arg('--only');
if (!onlyList) {
  console.error('usage: rc1-g3-remap-probe.ts --only <rel-list.txt> [--corpus dir] [--out json]');
  process.exit(2);
}
const CORPUS = resolve(arg('--corpus') ?? join(repoRoot, '..', 'FreeCAD-library'));
const OUT = resolve(arg('--out') ?? join(repoRoot, 'out', 'rc1-g3-remap.json'));

const G3_TYPES = new Set(['PartDesign::Fillet', 'PartDesign::Chamfer', 'Part::Fillet', 'Part::Chamfer']);

function linkSubOf(o: FcstdObject, name: string): { obj: string; subs: string[] } | undefined {
  const el = o.properties.get(name)?.children[0];
  const objName = el?.attributes['value'];
  if (!objName) return undefined;
  return { obj: objName, subs: (el?.children ?? []).map((c) => c.attributes['value'] ?? '') };
}

interface TargetRow {
  feature: string;
  type: string;
  base: string;
  baseHasBrp: boolean;
  looseTreeRoot?: string;
  only: number[];
  branch: 'ok-map' | 'ok-identity' | 'fail';
  reason?: string;
  /** identity only: why the predictor could not produce a map (G3-5 swallows it) */
  swallowed?: string;
  mapSize: number;
}

// Sharding: the OCCT wasm heap keeps growing across files inside one process
// (the same ~2 GB OOM that hit the full sweep at product 245), so a long list
// is run as several short invocations — each shard gets a fresh heap.
const skip = arg('--skip') ? Number(arg('--skip')) : 0;
const limit = arg('--limit') ? Number(arg('--limit')) : Infinity;
const targets = readFileSync(onlyList, 'utf8')
  .split('\n')
  .map((l) => l.trim())
  .filter((l) => l && !l.startsWith('#'))
  .slice(skip, limit === Infinity ? undefined : skip + limit);

const kernel = (await initOcctWasm()) as unknown as EdgeRemapKernel;

const rows: { rel: string; error?: string; targets: TargetRow[] }[] = [];
for (const rel of targets) {
  const abs = join(CORPUS, rel);
  if (!existsSync(abs)) {
    rows.push({ rel, error: 'missing file', targets: [] });
    console.log(JSON.stringify({ rel, error: 'missing file' }));
    continue;
  }
  const unpacked = unpackFcstd(readFileSync(abs));
  if (!unpacked.ok) {
    rows.push({ rel, error: unpacked.error.message, targets: [] });
    console.log(JSON.stringify({ rel, error: unpacked.error.message }));
    continue;
  }
  const parsed = await parseDocumentXml(memberText(unpacked.value, 'Document.xml') ?? '');
  if (!parsed.ok) {
    rows.push({ rel, error: parsed.error.message, targets: [] });
    console.log(JSON.stringify({ rel, error: parsed.error.message }));
    continue;
  }
  const doc = parsed.value;
  const g3Targets = doc.objects.filter((o) => G3_TYPES.has(o.type));
  const BOOLEAN = new Set(['Part::Fuse', 'Part::MultiFuse', 'Part::Cut']);
  const looseTreeRootOf = (startName: string): string | undefined => {
    let current = startName;
    const seen = new Set<string>();
    for (;;) {
      if (seen.has(current)) return current;
      seen.add(current);
      const o = doc.objects.find((x) => x.name === current);
      if (!o) return current;
      const parent = doc.objects.find((x) =>
        BOOLEAN.has(x.type)
        && (x.properties.get('Base')?.children[0]?.attributes['value'] === current
          || x.properties.get('Tool')?.children[0]?.attributes['value'] === current
          || (x.properties.get('Shapes')?.children[0]?.children.some((c) => c.attributes['value'] === current) ?? false)),
      );
      if (!parent) return current;
      current = parent.name;
    }
  };

  const trows: TargetRow[] = [];
  for (const obj of g3Targets) {
    const baseRef = linkSubOf(obj, 'Base');
    if (!baseRef) {
      trows.push({ feature: obj.name, type: obj.type, base: '(no Base link)', baseHasBrp: false, only: [], branch: 'fail', reason: 'no Base link', mapSize: 0 });
      continue;
    }
    const baseFeatureName = baseRef.obj;
    const baseObj = doc.objects.find((o) => o.name === baseFeatureName);
    const baseBrpFile = baseObj ? shapeBrpFile(baseObj) : undefined;
    const ownerBody = doc.objects.find(
      (o) => o.type === 'PartDesign::Body' && bodyFeatureNames(o, doc.objects).includes(baseFeatureName),
    );
    const chainFeatureNames = ownerBody ? bodyFeatureNames(ownerBody, doc.objects) : [baseFeatureName];
    const looseTreeRoot = ownerBody ? undefined : looseTreeRootOf(baseFeatureName);
    const only = (baseRef.subs ?? [])
      .map((s) => /^Edge(\d+)$/.exec(s)?.[1])
      .filter((n): n is string => n !== undefined)
      .map(Number);
    const verdict = await computeEdgeOrdinalRemap({
      kernel, doc, archive: unpacked.value, chainFeatureNames, baseFeatureName, baseBrpFile,
      looseTreeRoot, only: only.length > 0 ? only : undefined,
    });
    // R-1: the identity fallback discards WHY the predictor could not run.
    // Re-derive it here — that reason is what separates "fixable" from "bake".
    let swallowed: string | undefined;
    if (verdict.ok && verdict.map.size === 0) {
      const replay = looseTreeRoot
        ? buildLooseReplayOps(doc, unpacked.value, kernel, looseTreeRoot)
        : buildReplayOps(doc, unpacked.value, kernel, chainFeatureNames, baseFeatureName);
      swallowed = replay.ok
        ? (() => {
            const exec = replayChain(replay.ops, kernel);
            return exec.ok ? 'replay+exec ok but empty map (no referenced edges?)' : `exec: ${exec.reason}`;
          })()
        : `build: ${replay.reason}`;
    }
    const row: TargetRow = {
      feature: obj.name,
      type: obj.type,
      base: baseFeatureName,
      baseHasBrp: Boolean(baseBrpFile),
      looseTreeRoot,
      only,
      branch: verdict.ok ? (verdict.map.size > 0 ? 'ok-map' : 'ok-identity') : 'fail',
      reason: verdict.ok ? undefined : verdict.reason,
      swallowed,
      mapSize: verdict.ok ? verdict.map.size : 0,
    };
    trows.push(row);
  }
  rows.push({ rel, targets: trows });
  console.log(JSON.stringify({ rel, targets: trows.map((t) => `${t.feature}(${t.type}) base=${t.base} ${t.branch}${t.reason ? ` reason=${t.reason}` : ''}${t.swallowed ? ` [${t.swallowed}]` : ''}`) }));
  // incremental: a kernel throw must not cost the whole shard (see the
  // `extrude: Solids are not Processed` crash that killed shard 1)
  writeFileSync(OUT, JSON.stringify(rows, null, 2));
}

writeFileSync(OUT, JSON.stringify(rows, null, 2));
console.log(`\n=== ${rows.length} files → ${OUT} ===`);
