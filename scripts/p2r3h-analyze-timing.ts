/**
 * P2-R3 Tier H landing diagnostic — time analyzePartFeatureBrp per
 * Part::Feature of one corpus file (replicates the convert.ts analysis stage).
 * Usage: npx tsx scripts/p2r3h-analyze-timing.ts "<corpus-rel-path>"
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { unzipSync, strFromU8 } from 'fflate';
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';
import { parseDocumentXml } from '../src/document.js';
import { analyzePartFeatureBrp, type AnalyticKernel } from '../src/rebuild/brep-analytic.js';

const CORPUS = 'C:/my/F-cad/FreeCAD-library';
const rel = process.argv[2];
if (!rel) throw new Error('usage: p2r3h-analyze-timing.ts <corpus-rel-path>');
const kernel = (await initOcctWasm()) as unknown as AnalyticKernel;
const zip = unzipSync(new Uint8Array(readFileSync(join(CORPUS, rel))));
const docXml = strFromU8(zip['Document.xml']!);
const parsed = await parseDocumentXml(docXml);
if (!parsed.ok) throw new Error('parse failed');
for (const obj of parsed.value.objects) {
  if (obj.type !== 'Part::Feature') continue;
  const shapeFile = obj.properties.get('Shape')?.children[0]?.attributes['file'];
  if (!shapeFile) continue;
  const text = zip[shapeFile] ? strFromU8(zip[shapeFile]!) : '';
  if (!text) continue;
  const t0 = Date.now();
  let verdict: string;
  try {
    const v = analyzePartFeatureBrp(kernel, text);
    verdict = v.tier === 'gap' ? `gap:${v.reason}` : v.tier;
  } catch (e) {
    verdict = `THREW:${(e as Error).message.slice(0, 80)}`;
  }
  console.log(`${Date.now() - t0}ms  ${obj.name}  ${verdict}`);
}
console.log('done');
