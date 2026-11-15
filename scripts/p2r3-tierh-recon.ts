/** P2-R3 Tier H (R3e revolve-variant) recon dump:
 *  structure of representative members to decide probe go/no-go.
 */
import { readFileSync } from 'node:fs';
import { unzipSync, strFromU8 } from 'fflate';
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';

interface V3 {
  x: number;
  y: number;
  z: number;
}
interface K {
  fromBREP(text: string): number;
  getSubShapes(shape: number, type: string): number[];
  surfaceType(face: number): string;
  surfaceNormal(face: number, u: number, v: number): V3;
  uvBounds(face: number): { uMin: number; uMax: number; vMin: number; vMax: number };
  pointOnSurface(face: number, u: number, v: number): V3;
  getSurfaceArea(face: number): number;
  getVolume(shape: number): number;
  getCenterOfMass(shape: number): V3;
  release(shape: number): number;
}
const kernel = (await initOcctWasm()) as never as K;

interface Target {
  file: string;
  obj: string;
}

const targets: Target[] = [
  {
    file: 'C:/my/F-cad/FreeCAD-library/Mechanical Parts/Enclosures/HJC_040/Insert_GND.FCStd',
    obj: 'Common001',
  },
  {
    file: 'C:/my/F-cad/FreeCAD-library/Electronics Parts/Semiconductors/TO18.FCStd',
    obj: 'Pad003',
  },
  {
    file: 'C:/my/F-cad/FreeCAD-library/Electrical Parts/Respirador ResistenciaTeam.FCStd',
    obj: 'Part__Feature',
  },
];

function load(file: string, objName: string): string | null {
  const zip = unzipSync(new Uint8Array(readFileSync(file)));
  const doc = strFromU8(zip['Document.xml']!);
  const m = doc.match(new RegExp(`"${objName}"[\\s\\S]{0,2000}?file="([^"]+\\.brp)"`));
  return m && zip[m[1]!] ? strFromU8(zip[m[1]!]) : null;
}

const sub = (a: V3, b: V3): V3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const dot = (a: V3, b: V3): number => a.x * b.x + a.y * b.y + a.z * b.z;
const len = (a: V3): number => Math.sqrt(dot(a, a));
const mul = (a: V3, s: number): V3 => ({ x: a.x * s, y: a.y * s, z: a.z * s });
const unit = (a: V3): V3 | undefined => {
  const l = len(a);
  return l > 1e-12 ? mul(a, 1 / l) : undefined;
};
const V = (p: V3): string => `[${p.x.toFixed(3)},${p.y.toFixed(3)},${p.z.toFixed(3)}]`;

function midUV(f: number): { u: number; v: number } {
  const uv = kernel.uvBounds(f);
  return { u: (uv.uMin + uv.uMax) / 2, v: (uv.vMin + uv.vMax) / 2 };
}

for (const t of targets) {
  const brep = load(t.file, t.obj);
  if (!brep) {
    console.log(`${t.obj}: load failed`);
    continue;
  }
  const h = kernel.fromBREP(brep);
  const solid = kernel.getSubShapes(h, 'solid')[0]!;
  const faces = kernel.getSubShapes(solid, 'face');
  const vol = kernel.getVolume(solid);
  const com = kernel.getCenterOfMass(solid);
  console.log(`  --- ${t.obj} (${faces.length} faces, vol=${vol.toFixed(4)}, com=${V(com)})`);
  for (const f of faces) {
    const st = kernel.surfaceType(f);
    const area = kernel.getSurfaceArea(f);
    if (st === 'plane') {
      const { u, v } = midUV(f);
      const n = unit(kernel.surfaceNormal(f, u, v))!;
      const ref = kernel.pointOnSurface(f, u, v);
      console.log(`    plane A=${area.toFixed(2)} n=${V(n)} ref=${V(ref)}`);
    } else if (st === 'cylinder') {
      const uv = kernel.uvBounds(f);
      const vMid = (uv.vMin + uv.vMax) / 2;
      const u1 = uv.uMin + (uv.uMax - uv.uMin) * 0.3;
      const u2 = uv.uMin + (uv.uMax - uv.uMin) * 0.7;
      const n1 = unit(kernel.surfaceNormal(f, u1, vMid))!;
      const n2 = unit(kernel.surfaceNormal(f, u2, vMid))!;
      const p1 = kernel.pointOnSurface(f, u1, vMid);
      const p2 = kernel.pointOnSurface(f, u2, vMid);
      const dn = len(sub(n1, n2));
      if (dn < 1e-6) {
        console.log(`    cyl A=${area.toFixed(2)} (degenerate u patch)`);
        continue;
      }
      const r = len(sub(p1, p2)) / dn;
      const A = sub(p1, mul(n1, r));
      const p3 = kernel.pointOnSurface(f, u1, uv.vMin + (uv.vMax - uv.vMin) * 0.9);
      const n3 = unit(kernel.surfaceNormal(f, u1, uv.vMin + (uv.vMax - uv.vMin) * 0.9))!;
      const A3 = sub(p3, mul(n3, r));
      const ax = unit(sub(A3, A))!;
      console.log(`    cyl A=${area.toFixed(2)} r=${r.toFixed(4)} axis=${V(ax)} at=${V(A)}`);
    } else {
      console.log(`    ${st} A=${area.toFixed(2)}`);
    }
  }
  kernel.release(h);
}
