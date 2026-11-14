// P2-R2 recon: edge curve composition of the People-symbols planar no-solid shapes.
// usage: npx tsx scripts/p2r2-nosolid-edgeprobe.ts
import { readFileSync } from 'node:fs';
import { unzipSync, strFromU8 } from 'fflate';
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';
import { isOk } from '@faicad/faijs/api/result';
import { parseDocumentXml } from '../src/document.js';

const CORPUS = 'C:/my/F-cad/FreeCAD-library/Architectural Parts/Symbols/People symbols/';
const files: [string, string][] = [
  ['Group01.FCStd', 'Face005'],
  ['Group02.FCStd', 'Face'],
  ['Group03.FCStd', 'Face001'],
  ['Man01.FCStd', 'Face010'],
  ['Man04.FCStd', 'Cut002001'],
  ['Woman02.FCStd', 'Cut001'],
];

const kernel = (await initOcctWasm()) as {
  fromBREP(text: string): number;
  getShapeType(shape: number): string;
  getSubShapes(shape: number, type: string): number[];
  surfaceType(face: number): string;
  curveType(edge: number): string;
  release(shape: number): void;
};

for (const [file, name] of files) {
  const zip = unzipSync(new Uint8Array(readFileSync(CORPUS + file)));
  const parsed = await parseDocumentXml(strFromU8(zip['Document.xml']!));
  if (!isOk(parsed)) continue;
  const obj = parsed.value.objects.find((o) => o.name === name);
  const shapeFile = obj?.properties.get('Shape')?.children[0]?.attributes['file'];
  const text = shapeFile ? strFromU8(zip[shapeFile]!) : '';
  const h = kernel.fromBREP(text);
  const top = kernel.getShapeType(h);
  const faces = kernel.getSubShapes(h, 'face');
  const curves = new Map<string, number>();
  for (const f of faces) {
    for (const w of kernel.getSubShapes(f, 'wire')) {
      for (const e of kernel.getSubShapes(w, 'edge')) {
        const c = kernel.curveType(e);
        curves.set(c, (curves.get(c) ?? 0) + 1);
      }
    }
  }
  console.log(`${file} :: ${name} top=${top} faces=${faces.length} curves=${JSON.stringify([...curves])}`);
  kernel.release(h);
}
