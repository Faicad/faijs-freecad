/** P2-R3 recon spot-checks:
 *  1. Foot STL solids — all-triangle signature? (solid tessellation-import rule)
 *  2. RB57 Revolve001 — edge curve types (spline-grade revolution?)
 */
import { readFileSync } from 'node:fs';
import { unzipSync, strFromU8 } from 'fflate';
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';
import type { AnalyticKernel } from '../src/rebuild/brep-analytic.js';

const kernel = (await initOcctWasm()) as unknown as AnalyticKernel;

function load(file: string, objName: string): string | null {
  const zip = unzipSync(new Uint8Array(readFileSync(file)));
  const doc = strFromU8(zip['Document.xml']!);
  // crude: find the object's Shape file by name match via Document.xml transient dir listing
  const m = doc.match(new RegExp(`"${objName}"[\\s\\S]{0,2000}?file="([^"]+\\.brp)"`));
  return m && zip[m[1]!] ? strFromU8(zip[m[1]!]) : null;
}

// 1. Foot STL solid triangle check
const foot = load(
  'C:/my/F-cad/FreeCAD-library/Electro-pneumatic/Fixings/Guss&Roch/Foot all stl import.FCStd',
  'Foot_P____100001_solid',
);
if (foot) {
  const h = kernel.fromBREP(foot);
  const solid = kernel.getSubShapes(h, 'solid')[0]!;
  const faces = kernel.getSubShapes(solid, 'face');
  let tri = 0;
  let plane = 0;
  for (const f of faces) {
    if (kernel.surfaceType(f) !== 'plane') continue;
    plane++;
    if (kernel.getSubShapes(f, 'edge').length === 3) tri++;
  }
  console.log(`Foot_P____100001_solid: faces=${faces.length} plane=${plane} triangles=${tri}`);
  kernel.release(h);
} else {
  console.log('foot load failed');
}

// 2. RB57 Revolve001 edge curves
const rb = load(
  'C:/my/F-cad/FreeCAD-library/Electronics Parts/Resistors/RB57.FCStd',
  'Revolve001',
);
if (rb) {
  const h = kernel.fromBREP(rb);
  const solid = kernel.getSubShapes(h, 'solid')[0]!;
  const faces = kernel.getSubShapes(solid, 'face');
  const curves = new Map<string, number>();
  for (const f of faces) {
    for (const e of kernel.getSubShapes(f, 'edge')) {
      const t = kernel.curveType(e);
      curves.set(t, (curves.get(t) ?? 0) + 1);
    }
  }
  const surfTypes = new Map<string, number>();
  for (const f of faces) surfTypes.set(kernel.surfaceType(f), (surfTypes.get(kernel.surfaceType(f)) ?? 0) + 1);
  console.log(`RB57 Revolve001: faces=${faces.length} surfs=${[...surfTypes]} curves=${[...curves]}`);
  kernel.release(h);
} else {
  console.log('rb57 load failed');
}
