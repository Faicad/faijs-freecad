// Extract LShape.Shape (fuse+cut L-profile, cap fragmented into 3 co-planar
// faces by the boolean, hole = full circle) as a test fixture.
import { readFileSync, writeFileSync } from 'node:fs';
import { isOk } from '@faicad/faijs/api/result';
import { unpackFcstd, memberText } from '../src/unpack.js';
import { parseDocumentXml } from '../src/document.js';

const file = 'C:/Users/zhang/AppData/Local/Temp/deveco/p2f1-smoke.FCStd';
const unpacked = unpackFcstd(readFileSync(file));
if (!isOk(unpacked)) throw new Error('unpack failed');
const parsedDoc = await parseDocumentXml(memberText(unpacked.value, 'Document.xml') ?? '');
if (!isOk(parsedDoc)) throw new Error(String(parsedDoc.error));
const o = parsedDoc.value.objects.find((x) => x.name === 'LShape')!;
const shapeFile = o.properties.get('Shape')?.children[0]?.attributes['file'];
const text = memberText(unpacked.value, shapeFile!)!;
writeFileSync('test/fixtures/p2f1/boolean-fragmented-cap.brp', text, 'utf8');
console.log('wrote', text.length, 'chars');
