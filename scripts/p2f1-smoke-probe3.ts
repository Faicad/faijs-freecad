// P2-F1 probe3: dump the LShape z=0 cap group assembly internals — why does
// the unified cap report only 1 wire (hole missing) when the volume check
// proves the hole is excluded?
import { readFileSync } from 'node:fs';
import { isOk } from '@faicad/faijs/api/result';
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';
import { unpackFcstd, memberText } from '../src/unpack.js';
import { parseDocumentXml } from '../src/document.js';

const file = 'C:/Users/zhang/AppData/Local/Temp/deveco/p2f1-smoke.FCStd';
const kernel = (await initOcctWasm()) as never;
const unpacked = unpackFcstd(readFileSync(file));
if (!isOk(unpacked)) throw new Error('unpack failed');
const parsedDoc = await parseDocumentXml(memberText(unpacked.value, 'Document.xml') ?? '');
if (!isOk(parsedDoc)) throw new Error(String(parsedDoc.error));
const doc = parsedDoc.value;
const o = doc.objects.find((x) => x.name === 'LShape')!;
const shapeFile = o.properties.get('Shape')?.children[0]?.attributes['file'];
const text = memberText(unpacked.value, shapeFile!)!;
const h = kernel.fromBREP(text);
const solid = kernel.getSubShapes(h, 'solid')[0]!;
const faces = kernel.getSubShapes(solid, 'face');
console.log('faces', faces.length);
const z0: number[] = [];
for (const f of faces) {
  const c = kernel.getSurfaceCenterOfMass(f);
  if (Math.abs(c.z) < 1e-6) z0.push(f);
}
console.log('z0 fragments', z0.length);
const fused = kernel.fuseAll(z0);
const fusedFaces = kernel.getSubShapes(fused, 'face');
console.log('fused sub-faces', fusedFaces.length);
for (const f of fusedFaces) {
  console.log('  fused face wires', kernel.getSubShapes(f, 'wire').length);
}
const unified = kernel.unifySameDomain(fused);
const ufaces = kernel.getSubShapes(unified, 'face');
console.log('unified faces', ufaces.length);
for (const f of ufaces) {
  const ws = kernel.getSubShapes(f, 'wire');
  console.log('  unified face wires', ws.length);
  for (const w of ws) {
    const es = kernel.getSubShapes(w, 'edge');
    console.log('    wire edges', es.length, es.map((e) => kernel.curveType(e)).join(','));
  }
}
// also: wires directly on the fused compound (not per-face)
console.log('fused top-level wires', kernel.getSubShapes(fused, 'wire').length);
console.log('unified top-level wires', kernel.getSubShapes(unified, 'wire').length);
