/**
 * P2-R4 T-D recon3 — face census of the NEW selftest fixture
 * test/fixtures/p2r3/solid-pt10-housing.brp (vol=160.8929044822749,
 * faces=45), to (a) resolve the 45 vs hand-counted-38 discrepancy (rim
 * fillet lug-junction closure faces / non-merged coplanar patches) and
 * (b) feed the T-D probe's face-classification design: which faces are
 * core-revolve (cylinders + z-normal planes), attachment prism walls
 * (chord planes / x-normal planes), fillet tori, and junction closures.
 */
import { readFileSync } from 'node:fs';
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';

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
  getCenterOfMass(h: number): V3;
  getFaceCylinderData(f: number): { radius: number } | undefined;
  shapeOrientation(f: number): string;
}
const kernel = (await initOcctWasm()) as never as K;

const dot = (a: V3, b: V3) => a.x * b.x + a.y * b.y + a.z * b.z;
const sub = (a: V3, b: V3): V3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const len = (a: V3) => Math.sqrt(dot(a, a));
const unit = (a: V3): V3 => ({ x: a.x / len(a), y: a.y / len(a), z: a.z / len(a) });
const p = (n: number, d = 4) => n.toPrecision(d);

const h = kernel.fromBREP(readFileSync('test/fixtures/p2r3/solid-pt10-housing.brp', 'utf8'));
const solid = kernel.getShapeType(h) === 'solid' ? h : kernel.getSubShapes(h, 'solid')[0]!;
const com = kernel.getCenterOfMass(solid);
console.log(`solid-pt10-housing: vol=${p(kernel.getVolume(solid), 12)} com=(${p(com.x, 6)},${p(com.y, 6)},${p(com.z, 6)})`);

const faces = kernel.getSubShapes(solid, 'face');
const byType = new Map<string, number>();
for (const f of faces) {
  const st = kernel.surfaceType(f);
  byType.set(st, (byType.get(st) ?? 0) + 1);
  const uv = kernel.uvBounds(f);
  const area = kernel.getSurfaceArea(f);
  const c = kernel.getSurfaceCenterOfMass(f);
  if (st === 'plane') {
    const n = unit(kernel.surfaceNormal(f, (uv.uMin + uv.uMax) / 2, (uv.vMin + uv.vMax) / 2));
    console.log(`P  n=(${p(n.x, 3)},${p(n.y, 3)},${p(n.z, 3)}) k=${p(dot(c, n), 5)} area=${p(area, 5)} com=(${p(c.x, 3)},${p(c.y, 3)},${p(c.z, 3)})`);
  } else if (st === 'cylinder') {
    const cd = kernel.getFaceCylinderData(f);
    const p0 = kernel.pointOnSurface(f, uv.uMin, uv.vMin);
    const p1 = kernel.pointOnSurface(f, uv.uMin, uv.vMin + 1);
    const axis = unit(sub(p1, p0));
    let sn = kernel.surfaceNormal(f, uv.uMin, uv.vMin);
    if (kernel.shapeOrientation(f) === 'reversed') sn = { x: -sn.x, y: -sn.y, z: -sn.z };
    const origin = { x: p0.x - cd!.radius * sn.x, y: p0.y - cd!.radius * sn.y, z: p0.z - cd!.radius * sn.z };
    console.log(`C  r=${p(cd!.radius, 5)} axis=(${p(axis.x, 2)},${p(axis.y, 2)},${p(axis.z, 2)}) origin=(${p(origin.x, 3)},${p(origin.y, 3)},${p(origin.z, 3)}) area=${p(area, 5)} com=(${p(c.x, 3)},${p(c.y, 3)},${p(c.z, 3)})`);
  } else {
    console.log(`${st === 'torus' ? 'T' : '?'}  area=${p(area, 5)} com=(${p(c.x, 4)},${p(c.y, 4)},${p(c.z, 4)}) uv=[${p(uv.uMin, 4)},${p(uv.uMax, 4)}]x[${p(uv.vMin, 4)},${p(uv.vMax, 4)}]`);
  }
}
console.log(`faces=${faces.length} byType=${JSON.stringify([...byType.entries()])}`);

// ---- the lug bottom face (z=3.2, n=(0,0,-1)) measures 5.3924 vs the
// closed-form plan 5.4489 — dump its boundary edges to see what the fuse did.
// also dump every ledge underside piece (z=0.3, n=(0,0,-1), small): the four
// pieces sum to 3.06870 vs the annulus-minus-tabs model 3.07019 (-0.0015).
{
  for (const f of faces) {
    if (kernel.surfaceType(f) !== 'plane') continue;
    const uv = kernel.uvBounds(f);
    const n = kernel.surfaceNormal(f, (uv.uMin + uv.uMax) / 2, (uv.vMin + uv.vMax) / 2);
    const c = kernel.getSurfaceCenterOfMass(f);
    if (n.z > 0.99 || Math.abs(c.z - 0.3) > 1e-7 || kernel.getSurfaceArea(f) > 1) continue;
    console.log(`\nledge piece: area=${p(kernel.getSurfaceArea(f), 6)} com=(${p(c.x, 4)},${p(c.y, 4)})`);
    for (const e of kernel.getSubShapes(f, 'edge')) {
      const cp = kernel.curveParameters(e);
      const a = kernel.curvePointAtParam(e, cp.first);
      const b = kernel.curvePointAtParam(e, cp.last);
      const m = kernel.curvePointAtParam(e, (cp.first + cp.last) / 2);
      console.log(`  ${kernel.curveType(e).padEnd(8)} a=(${p(a.x, 5)},${p(a.y, 5)}) b=(${p(b.x, 5)},${p(b.y, 5)}) mid=(${p(m.x, 5)},${p(m.y, 5)})`);
    }
  }
}
