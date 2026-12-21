/**
 * P2-R4 T-D recon — dump the face structure of the PT-10 filleted-pocket
 * targets (PT-10LH01/Assembly Fillet001001 + PT-10LV10 twin) to design the
 * pocket-prism + slot-fillet mechanism (plan §3.1 T-D).
 *
 * Question to answer: WHERE are the fillets (vertical corner edges of the
 * slots → extrudable rounded contour; or horizontal wall/floor transition →
 * needs cad.fillet tail or torus subtract), and what radius.
 */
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
  pointOnSurface(f: number, u: number, v: number): V3;
  getSurfaceCenterOfMass(f: number): V3;
  getSurfaceArea(f: number): number;
  getVolume(h: number): number;
  getCenterOfMass(h: number): number;
  getFaceCylinderData(f: number): { radius: number } | undefined;
  shapeOrientation(f: number): string;
  getSurfaceCenterOfMass(f: number): V3;
}
const kernel = (await initOcctWasm()) as never as K;

const TARGETS: { tag: string; file: string; obj: string }[] = [
  { tag: 'pt10lh', file: 'C:/my/F-cad/FreeCAD-library/Electronics Parts/Potentiometer/Piher/PT-10LH01/Assembly.FCStd', obj: 'Fillet001001' },
  { tag: 'pt10lv', file: 'C:/my/F-cad/FreeCAD-library/Electronics Parts/Potentiometer/Piher/PT-10LV10/Assembly.FCStd', obj: 'Fillet001001' },
];

const dot = (a: V3, b: V3) => a.x * b.x + a.y * b.y + a.z * b.z;
const sub = (a: V3, b: V3): V3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const len = (a: V3) => Math.sqrt(dot(a, a));
const unit = (a: V3): V3 => ({ x: a.x / len(a), y: a.y / len(a), z: a.z / len(a) });
const p = (n: number, d = 4) => n.toPrecision(d);

// ---- feature tree dump (PT-10LH01 only) ---------------------------------------
{
  const zip = unzipSync(new Uint8Array(readFileSync(TARGETS[0]!.file)));
  const docXml = strFromU8(zip['Document.xml']!);
  const objRe = /<Object name="([^"]+)"[^>]*>/g;
  const names: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = objRe.exec(docXml)) !== null) names.push(m[1]!);
  console.log('==== feature tree objects:', names.join(', '));
  for (const n of names) {
    const re = new RegExp(`"${n}"[\\s\\S]{0,3000}?file="([^"]+\\.brp)"`);
    const mm = docXml.match(re);
    console.log(`  ${n}: brp=${mm?.[1] ?? '(none)'}`);
  }
}

for (const t of TARGETS) {
  const zip = unzipSync(new Uint8Array(readFileSync(t.file)));
  const docXml = zip['Document.xml'] ? strFromU8(zip['Document.xml']) : '';
  const parsed = await parseDocumentXml(docXml);
  if (!isOk(parsed)) { console.log(`${t.tag}: parse failed`); continue; }
  const obj = parsed.value.objects.find((o) => o.name === t.obj);
  const shapeFile = obj?.properties.get('Shape')?.children[0]?.attributes['file'];
  if (!obj || !shapeFile || !zip[shapeFile]) { console.log(`${t.tag}: shape missing`); continue; }
  const shape = kernel.fromBREP(strFromU8(zip[shapeFile]!));
  const solids = kernel.getShapeType(shape) === 'solid' ? [shape] : kernel.getSubShapes(shape, 'solid');
  if (solids.length !== 1) { console.log(`${t.tag}: solids=${solids.length}`); continue; }
  const s = solids[0]!;
  const vol = kernel.getVolume(s);
  const com = kernel.getCenterOfMass(s);
  const faces = kernel.getSubShapes(s, 'face');
  console.log(`\n==== ${t.tag} :: ${t.obj}: vol=${p(vol, 10)} com=(${p(com.x)},${p(com.y)},${p(com.z)}) faces=${faces.length}`);
  const cyls: { f: number; r: number; axis: V3; origin: V3; area: number; span: number }[] = [];
  const planes: { f: number; n: V3; k: number; area: number; com: V3 }[] = [];
  for (const f of faces) {
    const st = kernel.surfaceType(f);
    const area = kernel.getSurfaceArea(f);
    const uv = kernel.uvBounds(f);
    const c = kernel.getSurfaceCenterOfMass(f);
    if (st === 'plane') {
      const nn = kernel.surfaceNormal(f, (uv.uMin + uv.uMax) / 2, (uv.vMin + uv.vMax) / 2);
      const nl = len(nn);
      if (nl < 1e-12) continue;
      const n = unit(nn);
      planes.push({ f, n, k: dot(c, n), area, com: c });
    } else if (st === 'cylinder') {
      const cd = kernel.getFaceCylinderData(f);
      if (!cd) continue;
      const p0 = kernel.pointOnSurface(f, uv.uMin, uv.vMin);
      const p1 = kernel.pointOnSurface(f, uv.uMin, uv.vMin + 1);
      const axis = unit(sub(p1, p0));
      let sn = kernel.surfaceNormal(f, uv.uMin, uv.vMin);
      if (kernel.shapeOrientation(f) === 'reversed') sn = { x: -sn.x, y: -sn.y, z: -sn.z };
      const origin: V3 = { x: p0.x - cd.radius * sn.x, y: p0.y - cd.radius * sn.y, z: p0.z - cd.radius * sn.z };
      cyls.push({ f, r: cd.radius, axis, origin, area, span: uv.vMax - uv.vMin });
    } else {
      // torus + others: dump COM and sampled surface points to infer placement
      const c = kernel.getSurfaceCenterOfMass(f);
      const samples: string[] = [];
      for (const [du, dv] of [[0.5, 0.5], [0.1, 0.5], [0.9, 0.5], [0.5, 0.1], [0.5, 0.9]]) {
        const q = kernel.pointOnSurface(f, uv.uMin + (uv.uMax - uv.uMin) * du, uv.vMin + (uv.vMax - uv.vMin) * dv);
        samples.push(`(${p(q.x, 3)},${p(q.y, 3)},${p(q.z, 3)})`);
      }
      console.log(
        `  [${st}] f=${f} area=${p(area, 6)} com=(${p(c.x, 3)},${p(c.y, 3)},${p(c.z, 3)}) uv=[${p(uv.uMin, 3)},${p(uv.uMax, 3)}]x[${p(uv.vMin, 3)},${p(uv.vMax, 3)}]`,
      );
      console.log(`      samples: ${samples.join(' ')}`);
    }
  }
  planes.sort((a, b) => b.area - a.area);
  cyls.sort((a, b) => a.r - b.r);
  console.log(`  planes=${planes.length} cylinders=${cyls.length}`);
  for (const g of planes) {
    console.log(
      `  P n=(${p(g.n.x, 3)},${p(g.n.y, 3)},${p(g.n.z, 3)}) k=${p(g.k, 6)} area=${p(g.area, 6)} com=(${p(g.com.x, 3)},${p(g.com.y, 3)},${p(g.com.z, 3)})`,
    );
  }
  for (const c of cyls) {
    console.log(
      `  C r=${p(c.r, 6)} axis=(${p(c.axis.x, 3)},${p(c.axis.y, 3)},${p(c.axis.z, 3)}) origin=(${p(c.origin.x, 3)},${p(c.origin.y, 3)},${p(c.origin.z, 3)}) area=${p(c.area, 6)} vspan=${p(c.span, 4)}`,
    );
  }
}
