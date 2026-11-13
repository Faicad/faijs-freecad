// P2-F1 probe: run analyzePartFeatureBrp on the smoke fixture's Shape members
// and print the verdicts (gap reasons included).
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isOk } from '@faicad/faijs/api/result';
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';
import { unpackFcstd, memberText } from '../src/unpack.js';
import { parseDocumentXml } from '../src/document.js';
import { analyzePartFeatureBrp } from '../src/rebuild/brep-analytic.js';

const file = 'C:/Users/zhang/AppData/Local/Temp/deveco/p2f1-smoke.FCStd';
const kernel = (await initOcctWasm()) as never;
const unpacked = unpackFcstd(readFileSync(file));
if (!isOk(unpacked)) throw new Error(JSON.stringify(unpacked.error));
const parsedDoc = await parseDocumentXml(memberText(unpacked.value, 'Document.xml') ?? '');
if (!isOk(parsedDoc)) throw new Error(String(parsedDoc.error));
const doc = parsedDoc.value;
for (const o of doc.objects) {
  if (o.type !== 'Part::Feature') continue;
  const shapeFile = o.properties.get('Shape')?.children[0]?.attributes['file'];
  if (!shapeFile) { console.log(o.name, 'no shape file'); continue; }
  const text = memberText(unpacked.value, shapeFile);
  if (!text) { console.log(o.name, 'empty member', shapeFile); continue; }
  const verdict = analyzePartFeatureBrp(kernel, text);
  if (verdict.tier === 'prism') {
    console.log(o.name, 'PRISM', 'dir=', verdict.dir, 'contours=', verdict.contours.length,
      'segs=', verdict.contours.map((c) => `${c.segments.length}:${c.segments.map((s) => s.kind).join('/')}`).join(' | '));
  } else {
    console.log(o.name, 'GAP', verdict.reason);
  }
}
