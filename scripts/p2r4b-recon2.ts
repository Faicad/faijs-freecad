/** P2-R4 T-B recon 2 — per-face bbox (via edge sampling) of TO220_curved. */
import { readFileSync } from 'node:fs';
import { unzipSync, strFromU8 } from 'fflate';
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';
import { parseDocumentXml } from '../src/document.js';
import { isOk } from '@faicad/faijs/api/result';

interface V3 { x: number; y: number; z: number }
interface K {
  fromBREP(t: string): number;
  getShapeType(h: number): string;
  getSubShapes(h: number, t: string): number[];
  surfaceType(f: number): string;
  surfaceNormal(f: number, u: number, v: number): V3;
  uvBounds(f: number): { uMin: number; uMax: number; vMin: number; vMax: number };
  getSurfaceCenterOfMass(f: number): V3;
  getSurfaceArea(f: number): number;
  curveParameters(e: number): { first: number; last: number };
  curvePointAtParam(e: number, t: number): V3;
  getVolume(h: number): number;
}
const kernel = (await initOcctWasm()) as never as K;
const p = (n: number, d = 4) => n.toPrecision(d);

const zip = unzipSync(new Uint8Array(readFileSync('C:/my/F-cad/FreeCAD-library/Electronics Parts/Semiconductors/TO220_curved.FCStd')));
const parsed = await parseDocumentXml(strFromU8(zip['Document.xml']!));
const obj = parsed.value.objects.find((o) => o.name === 'Cut002002')!;
const shapeFile = obj.properties.get('Shape')!.children[0]!.attributes['file']!;
const shape = kernel.fromBREP(strFromU8(zip[shapeFile]!));
const solid = kernel.getShapeType(shape) === 'solid' ? shape : kernel.getSubShapes(shape, 'solid')[0]!;
console.log(`vol=${p(kernel.getVolume(solid), 10)}`);
let i = 0;
for (const f of kernel.getSubShapes(solid, 'face')) {
  const uv = kernel.uvBounds(f);
  const n = kernel.surfaceNormal(f, (uv.uMin + uv.uMax) / 2, (uv.vMin + uv.vMax) / 2);
  const c = kernel.getSurfaceCenterOfMass(f);
  // bbox from edge samples
  let bx: [number, number] | undefined; let by: [number, number] | undefined; let bz: [number, number] | undefined;
  const acc = (q: V3) => {
    if (!bx) { bx = [q.x, q.x]; by = [q.y, q.y]; bz = [q.z, q.z]; return; }
    bx[0] = Math.min(bx[0], q.x); bx[1] = Math.max(bx[1], q.x);
    by[0] = Math.min(by[0], q.y); by[1] = Math.max(by[1], q.y);
    bz[0] = Math.min(bz[0], q.z); bz[1] = Math.max(bz[1], q.z);
  };
  const edges: number[] = [];
  for (const e of kernel.getSubShapes(f, 'edge')) { edges.push(e); }
  for (const e of edges) {
    const { first, last } = kernel.curveParameters(e);
    acc(kernel.curvePointAtParam(e, first));
    acc(kernel.curvePointAtParam(e, last));
    acc(kernel.curvePointAtParam(e, (first + last) / 2));
  }
  console.log(
    `  f${i++} n=(${p(n.x, 3)},${p(n.y, 3)},${p(n.z, 3)}) com=(${p(c.x)},${p(c.y)},${p(c.z)}) area=${p(kernel.getSurfaceArea(f), 6)} bbox=x[${p(bx![0], 5)},${p(bx![1], 5)}] y[${p(by![0], 5)},${p(by![1], 5)}] z[${p(bz![0], 5)},${p(bz![1], 5)}] edges=${edges.length}`,
  );
}
