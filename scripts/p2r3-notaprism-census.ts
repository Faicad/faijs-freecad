/**
 * P2-R3 recon — subclassify the `not-a-prism` census bucket (248 shapes):
 * single-solid Part::Feature shapes where BOTH the prism and the revolute
 * constructive walks refused. What are these solids actually made of?
 *
 * Per shape: surface histogram (type×count), curve histogram, face/edge
 * counts, volume — bucketed by surface composition + dumped file-level.
 * The prism/revolute verdicts are produced by the REAL `analyzePartFeatureBrp`
 * (constructive kernel checks), so the 248 set is exactly the pipeline's own
 * refusal set, not an approximation.
 *
 * Usage: npx tsx scripts/p2r3-notaprism-census.ts [--dump path.tsv]
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { unzipSync, strFromU8 } from 'fflate';
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';
import { isOk } from '@faicad/faijs/api/result';
import { parseDocumentXml } from '../src/document.js';
import { analyzePartFeatureBrp, type AnalyticKernel } from '../src/rebuild/brep-analytic.js';

const CORPUS = 'C:/my/F-cad/FreeCAD-library';
const dumpPath = process.argv[process.argv.indexOf('--dump') + 1] ?? '';

function* walk(dir: string): Generator<string> {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (e.name.endsWith('.FCStd')) yield p;
  }
}

const kernel = (await initOcctWasm()) as unknown as AnalyticKernel;

function hist(items: string[]): string {
  const m = new Map<string, number>();
  for (const it of items) m.set(it, (m.get(it) ?? 0) + 1);
  return [...m].sort((a, b) => b[1] - a[1]).map(([t, n]) => `${t}x${n}`).join(',');
}

const buckets = new Map<string, { count: number; samples: string[] }>();
const dump: string[] = [];
let scanned = 0;
let shapes = 0;
let notAPrism = 0;

for (const path of walk(CORPUS)) {
  scanned++;
  let zip: Record<string, Uint8Array>;
  try {
    zip = unzipSync(new Uint8Array(readFileSync(path)));
  } catch { continue; }
  const docXml = zip['Document.xml'] ? strFromU8(zip['Document.xml']) : '';
  if (!/"Part::Feature"/.test(docXml)) continue;
  const parsed = await parseDocumentXml(docXml);
  if (!isOk(parsed)) continue;
  for (const obj of parsed.value.objects) {
    if (obj.type !== 'Part::Feature') continue;
    const shapeFile = obj.properties.get('Shape')?.children[0]?.attributes['file'];
    if (!shapeFile || !/\.brp$/.test(shapeFile)) continue;
    const text = zip[shapeFile] ? strFromU8(zip[shapeFile]) : '';
    if (!text) continue;
    shapes++;
    let verdict;
    try {
      verdict = analyzePartFeatureBrp(kernel, text);
    } catch { continue; }
    if (verdict.tier !== 'gap' || verdict.reason !== 'not-a-prism') continue;
    notAPrism++;
    const rel = path.replace(CORPUS + '/', '');
    const handle = kernel.fromBREP(text);
    const solids = kernel.getSubShapes(handle, 'solid');
    const solid = solids[0]!;
    const faces = kernel.getSubShapes(solid, 'face');
    const edges = kernel.getSubShapes(solid, 'edge');
    const surfTypes = faces.map((f) => kernel.surfaceType(f));
    const curveTypes = edges.map((e) => kernel.curveType(e));
    const surfKey = [...new Set(surfTypes)].sort().join('+');
    const volume = kernel.getVolume(solid);
    kernel.release(handle);
    const key = `faces${faces.length}:${surfKey}`;
    const b = buckets.get(surfKey) ?? { count: 0, samples: [] };
    b.count++;
    if (b.samples.length < 6) b.samples.push(`${rel} :: ${obj.name} (faces=${faces.length} vol=${volume.toFixed(1)})`);
    buckets.set(surfKey, b);
    dump.push(
      [
        surfKey,
        `faces=${faces.length}`,
        `edges=${edges.length}`,
        `surfs=${hist(surfTypes)}`,
        `curves=${hist(curveTypes)}`,
        `vol=${volume.toFixed(3)}`,
        rel,
        obj.name,
      ].join('\t'),
    );
  }
}

console.log(`scanned=${scanned} shapes=${shapes} not-a-prism=${notAPrism}`);
if (dumpPath) {
  writeFileSync(dumpPath, dump.join('\n'), 'utf8');
  console.log(`dumped ${dump.length} entries to ${dumpPath}`);
}
for (const [k, v] of [...buckets].sort((a, b) => b[1].count - a[1].count)) {
  console.log(`${v.count}\t${k}`);
  for (const s of v.samples) console.log(`    ${s}`);
}
