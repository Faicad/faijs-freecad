/**
 * P2-F1 probe — run `analyzePartFeatureBrp` over corpus Part::Feature shapes
 * and report the tier distribution + first samples per tier.
 * Per-object `Shape` .brp resolution uses the SAME property-tree walk as the
 * converter pre-pass (parseDocumentXml + properties.get('Shape')), NOT a raw
 * regex over Document.xml — the regex variant cross-matched neighbouring
 * objects' brp members (Fuse_5x20 `Fillet` read `Cut`'s PartShape.brp and
 * reported a prism it does not have).
 * Usage: npx tsx scripts/p2f1-partfeature-tier-census.ts [--limit N] [--dump path.tsv]
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { unzipSync, strFromU8 } from 'fflate';
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';
import { isOk } from '@faicad/faijs/api/result';
import { parseDocumentXml } from '../src/document.js';
import { analyzePartFeatureBrp, type PartFeatureRebuild } from '../src/rebuild/brep-analytic.js';

const CORPUS = 'C:/my/F-cad/FreeCAD-library';
const limit = Number(process.argv[process.argv.indexOf('--limit') + 1] ?? 40) || 40;
const dumpPath = process.argv[process.argv.indexOf('--dump') + 1] ?? '';

function* walk(dir: string): Generator<string> {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (e.name.endsWith('.FCStd')) yield p;
  }
}

const kernel = (await initOcctWasm()) as never as Parameters<typeof analyzePartFeatureBrp>[0];
const tiers = new Map<string, number>();
const samples = new Map<string, string[]>();
const dump: string[] = [];
let scanned = 0;
let shapes = 0;

for (const path of walk(CORPUS)) {
  if (shapes >= limit) break;
  scanned++;
  let zip: Record<string, Uint8Array>;
  try {
    zip = unzipSync(new Uint8Array(readFileSync(path)));
  } catch { continue; }
  const docXml = zip['Document.xml'] ? strFromU8(zip['Document.xml']) : '';
  if (!/"Part::Feature"/.test(docXml)) continue;
  const parsed = await parseDocumentXml(docXml);
  if (!isOk(parsed)) continue;
  const doc = parsed.value;
  for (const obj of doc.objects) {
    if (shapes >= limit) break;
    if (obj.type !== 'Part::Feature') continue;
    const shapeFile = obj.properties.get('Shape')?.children[0]?.attributes['file'];
    if (!shapeFile || !/\.brp$/.test(shapeFile)) continue;
    const text = zip[shapeFile] ? strFromU8(zip[shapeFile]) : '';
    if (!text) continue;
    shapes++;
    let verdict: PartFeatureRebuild;
    try {
      verdict = analyzePartFeatureBrp(kernel, text);
    } catch (e) {
      verdict = { tier: 'gap', reason: `THREW:${(e as Error).message}` };
    }
    const key = verdict.tier === 'gap' ? `gap:${verdict.reason}` : verdict.tier;
    // P2-R3: the not-a-prism sub-reasons (spline-surface / solid-tessellation-
    // import / revolution-surface) group under the census-stable
    // `gap:not-a-prism*` umbrella so bucket counts stay comparable across the
    // refinement; the per-sub-reason histogram prints after the main table
    // (the dump TSV keeps the exact per-shape keys).
    const bucket = key.startsWith('gap:not-a-prism') ? 'gap:not-a-prism*' : key;
    tiers.set(bucket, (tiers.get(bucket) ?? 0) + 1);
    dump.push(`${key}\t${path.replace(CORPUS + '/', '')}\t${obj.name}`);
    const list = samples.get(key) ?? [];
    if (list.length < 10) list.push(`${path.replace(CORPUS + '/', '')} :: ${obj.name}`);
    samples.set(key, list);
  }
}

console.log(`scanned=${scanned} shapes=${shapes} (limit ${limit})`);
if (dumpPath) {
  writeFileSync(dumpPath, dump.join('\n'), 'utf8');
  console.log(`dumped ${dump.length} entries to ${dumpPath}`);
}
for (const [k, v] of [...tiers].sort((a, b) => b[1] - a[1])) {
  console.log(`${k}: ${v}`);
  for (const s of samples.get(k) ?? []) console.log(`   ${s}`);
}
// P2-R3 not-a-prism sub-reason histogram (exact keys from the dump rows).
const subReasons = new Map<string, number>();
for (const row of dump) {
  const key = row.split('\t')[0]!;
  if (key.startsWith('gap:not-a-prism:')) subReasons.set(key, (subReasons.get(key) ?? 0) + 1);
}
if (subReasons.size > 0) {
  console.log('--- not-a-prism sub-reasons ---');
  for (const [k, v] of [...subReasons].sort((a, b) => b[1] - a[1])) console.log(`${k}: ${v}`);
}
