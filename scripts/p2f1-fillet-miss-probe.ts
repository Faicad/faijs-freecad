// P2-F1 probe: why does the convert pre-pass miss Fuse_5x20's Fillet prism?
// Prints the Shape property structure of every Part::Feature in the file.
import { readFileSync } from 'node:fs';
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';
import { unpackFcstd, memberText } from '../src/unpack.js';
import { parseDocumentXml } from '../src/document.js';
import { analyzePartFeatureBrp } from '../src/rebuild/brep-analytic.js';

const file = 'C:/my/F-cad/FreeCAD-library/Electronics Parts/Fuses/Fuse_5x20/Assembly.FCStd';
const kernel = (await initOcctWasm()) as never;
const unpacked = unpackFcstd(readFileSync(file));
if (!('value' in unpacked)) throw new Error('unpack failed');
const parsedDoc = await parseDocumentXml(memberText(unpacked.value, 'Document.xml') ?? '');
if (!isOk2(parsedDoc)) throw new Error(String((parsedDoc as { error: unknown }).error));
const doc = (parsedDoc as { value: { objects: Array<{ name: string; type: string; properties: Map<string, { children: Array<{ attributes: Record<string, string> }> }> }> } }).value;
for (const o of doc.objects) {
  if (o.type !== 'Part::Feature') continue;
  const shape = o.properties.get('Shape');
  const child = shape?.children[0];
  const shapeFile = child?.attributes['file'];
  console.log(`obj=${o.name} shapeProps=${shape ? 'yes' : 'NO'} children=${shape?.children.length ?? 0} childAttrs=${JSON.stringify(child?.attributes ?? null)}`);
  if (!shapeFile) { console.log('  -> NO shapeFile (pre-pass would skip)'); continue; }
  const brpText = memberText(unpacked.value, shapeFile);
  if (!brpText) { console.log(`  -> member ${shapeFile} MISSING`); continue; }
  const v = analyzePartFeatureBrp(kernel, brpText);
  console.log(`  brp=${shapeFile} bytes=${brpText.length} tier=${v.tier}${v.tier === 'gap' ? ' reason=' + v.reason : ''}`);
}
function isOk2(x: unknown): boolean { return typeof x === 'object' && x !== null && 'value' in x; }
