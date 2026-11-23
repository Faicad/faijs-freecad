/**
 * P2-R4 T-B recon — dump the plane-group structure of the three T-B
 * targets (TO220_Std Chamfer001, TO220_curved Cut002002, Display
 * Cut001001) to design the drafted-prism + corner-chamfer + step
 * mechanism (plan §3.1 T-B).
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
  getSurfaceCenterOfMass(f: number): V3;
  getSurfaceArea(f: number): number;
  getCenterOfMass(h: number): V3;
  getVolume(h: number): number;
}
const kernel = (await initOcctWasm()) as never as K;
const dot = (a: V3, b: V3) => a.x * b.x + a.y * b.y + a.z * b.z;
const len = (a: V3) => Math.sqrt(dot(a, a));
const p = (n: number, d = 4) => n.toPrecision(d);

const TARGETS: { tag: string; file: string; obj: string }[] = [
  { tag: 'to220std', file: 'C:/my/F-cad/FreeCAD-library/Electronics Parts/Semiconductors/TO220_Std.FCStd', obj: 'Chamfer001' },
  { tag: 'to220curved', file: 'C:/my/F-cad/FreeCAD-library/Electronics Parts/Semiconductors/TO220_curved.FCStd', obj: 'Cut002002' },
  { tag: 'display', file: 'C:/my/F-cad/FreeCAD-library/Electronics Parts/Displays/Display 7 segmentos/Archivos/Display 7 segmentos.FCStd', obj: 'Cut001001' },
];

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
  // plane groups (oriented: same unit normal + same offset)
  const groups: { n: V3; k: number; ref: V3; faces: number[]; area: number; types: string[] }[] = [];
  for (const f of faces) {
    const st = kernel.surfaceType(f);
    const uv = kernel.uvBounds(f);
    const nn = kernel.surfaceNormal(f, (uv.uMin + uv.uMax) / 2, (uv.vMin + uv.vMax) / 2);
    const nl = len(nn);
    if (nl < 1e-12) continue;
    const n = { x: nn.x / nl, y: nn.y / nl, z: nn.z / nl };
    const c = kernel.getSurfaceCenterOfMass(f);
    const k = dot(c, n);
    const g = groups.find((g) => dot(g.n, n) > 1 - 1e-9 && Math.abs(k - g.k) < 1e-7);
    const area = kernel.getSurfaceArea(f);
    if (g) { g.faces.push(f); g.area += area; g.types.push(st); }
    else groups.push({ n, k, ref: c, faces: [f], area, types: [st] });
  }
  groups.sort((a, b) => b.area - a.area);
  for (const g of groups) {
    const tset = [...new Set(g.types)].join(',');
    console.log(
      `  n=(${p(g.n.x, 3)},${p(g.n.y, 3)},${p(g.n.z, 3)}) k=${p(g.k, 6)} area=${p(g.area, 6)} faces=${g.faces.length} [${tset}]`,
    );
  }
}
