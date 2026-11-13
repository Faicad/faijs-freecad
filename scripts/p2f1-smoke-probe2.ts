// P2-F1 debug probe: trace analyzePartFeatureBrp's pair loop on LShape.
import { readFileSync } from 'node:fs';
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';
import { unpackFcstd, memberText } from '../src/unpack.js';
import { parseDocumentXml } from '../src/document.js';
import type { AnalyticKernel } from '../src/rebuild/brep-analytic.js';
import { isOk } from '@faicad/faijs/api/result';

const file = 'C:/Users/zhang/AppData/Local/Temp/deveco/p2f1-smoke.FCStd';
const kernel = (await initOcctWasm()) as unknown as AnalyticKernel;
const unpacked = unpackFcstd(readFileSync(file));
if (!isOk(unpacked)) throw new Error('unpack failed');
const parsedDoc = await parseDocumentXml(memberText(unpacked.value, 'Document.xml') ?? '');
if (!isOk(parsedDoc)) throw new Error('parse failed');
const doc = parsedDoc.value;
const o = doc.objects.find((x) => x.name === 'LShape')!;
const shapeFile = o.properties.get('Shape')?.children[0]?.attributes['file']!;
const text = memberText(unpacked.value, shapeFile)!;

const handle = kernel.fromBREP(text);
const solids = kernel.getSubShapes(handle, 'solid');
console.log('solids:', solids.length);
const solid = solids[0]!;
console.log('target volume:', kernel.getVolume(solid));
const faces = kernel.getSubShapes(solid, 'face');
console.log('faces:', faces.length);
type P = { i: number; f: number; c: [number, number, number]; n: [number, number, number] };
const planes: P[] = [];
faces.forEach((f, i) => {
  const t = kernel.surfaceType(f);
  const com = kernel.getSurfaceCenterOfMass(f);
  const uv = kernel.uvBounds(f);
  const n = kernel.surfaceNormal(f, (uv.uMin + uv.uMax) / 2, (uv.vMin + uv.vMax) / 2);
  const len = Math.hypot(n.x, n.y, n.z) || 1;
  console.log(`  face${i} ${t} com=(${com.x.toFixed(2)},${com.y.toFixed(2)},${com.z.toFixed(2)}) n=(${(n.x/len).toFixed(3)},${(n.y/len).toFixed(3)},${(n.z/len).toFixed(3)})`);
  if (t === 'plane' && Number.isFinite(n.x)) {
    planes.push({ i, f, c: [com.x, com.y, com.z], n: [n.x / len, n.y / len, n.z / len] });
  }
});
const dot = (a: [number, number, number], b: [number, number, number]) => a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
for (let i = 0; i < planes.length; i++) {
  for (let j = i + 1; j < planes.length; j++) {
    const a = planes[i]!, b = planes[j]!;
    if (dot(a.n, b.n) > -0.999999) continue;
    const d = Math.abs(dot([b.c[0]-a.c[0], b.c[1]-a.c[1], b.c[2]-a.c[2]], a.n));
    for (const s of [1, -1]) {
      const dir: [number, number, number] = [s*a.n[0]*d, s*a.n[1]*d, s*a.n[2]*d];
      const cand = kernel.extrude(a.f, dir[0], dir[1], dir[2]);
      if (!cand) { console.log(`pair face${a.i}->face${b.i} d=${d.toFixed(3)} s=${s}: extrude FAILED`); continue; }
      const vol = kernel.getVolume(cand);
      kernel.release(cand);
      console.log(`pair face${a.i}->face${b.i} d=${d.toFixed(3)} s=${s}: vol=${vol.toFixed(3)}`);
    }
  }
}
kernel.release(handle);
