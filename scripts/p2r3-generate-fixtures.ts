/**
 * P2-R3 — generate the not-a-prism refinement test fixtures with the occt
 * kernel (plan `docs/plans/2026-11-14-p2r3-notaprism-recon.md` §3.1).
 *
 * Every fixture is a SOLID (the not-a-prism path needs solids.length > 0),
 * written as CASCADE Topology V1 text via `toBREP` — the same format
 * `analyzePartFeatureBrp` reads from frozen corpus shapes.
 *
 * API signatures verified by `scripts/p2r3-fixture-api-probe.ts`:
 *  · sewAndSolidify(closed triangle faces) → SOLID (orientation may need
 *    reverseShape — the raw tetra comes out volume-negative);
 *  · loft(rect wire, smaller rect wire, ruled) → solid with 4 bspline side
 *    faces + 2 plane caps;
 *  · revolve(planar bspline+line profile face, axis, 2π) → solid with
 *    revolution+cone surfaces and bspline edges (the RB57 signature);
 *  · chamfer(box, 4 vertical edges, d) → all-plane chamfered box.
 *
 * Usage: npx tsx scripts/p2r3-generate-fixtures.ts
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';

const kernel = (await initOcctWasm()) as never as Record<
  string,
  (...args: never[]) => number
> & {
  getShapeType(h: number): string;
  getSubShapes(h: number, t: string): number[];
  surfaceType(f: number): string;
  getVolume(h: number): number;
  reverseShape(h: number): number;
  toBREP(h: number): string;
};

const outDir = 'test/fixtures/p2r3';
mkdirSync(outDir, { recursive: true });

const p = (x: number, y: number, z: number) => ({ x, y, z });

function rectWire(x0: number, y0: number, z: number, w: number): number {
  const pts: [number, number, number][] = [
    [x0, y0, z],
    [x0 + w, y0, z],
    [x0 + w, y0 + w, z],
    [x0, y0 + w, z],
  ];
  const loop = [...pts, pts[0]!];
  const edges = loop.slice(0, -1).map((q, i) => kernel.makeLineEdge(p(q[0], q[1], q[2]), p(loop[i + 1]![0], loop[i + 1]![1], loop[i + 1]![2])));
  return kernel.makeWire(edges);
}

function save(handle: number, name: string): void {
  writeFileSync(`${outDir}/${name}`, kernel.toBREP(handle), 'utf8');
  console.log(`wrote ${name} (${kernel.getShapeType(handle)})`);
}

// solid-spline-surface.brp — ruled loft of two rect wires: 4 bspline side
// faces + 2 plane caps (the `not-a-prism:spline-surface` bucket, census 85 —
// the MK8 Sweep001 / Switching power supply loft conversions).
{
  const w1 = rectWire(0, 0, 0, 10);
  const w2 = rectWire(2, 2, 5, 6);
  const solid = kernel.loft([w1, w2], true);
  if (kernel.getShapeType(solid) !== 'solid') throw new Error('loft did not give a solid');
  const surfs = kernel.getSubShapes(solid, 'face').map((f) => kernel.surfaceType(f));
  if (!surfs.includes('bspline')) throw new Error(`loft has no bspline face: ${surfs.join(',')}`);
  save(solid, 'solid-spline-surface.brp');
}

// solid-tessellation-triangles.brp — a closed all-triangle planar SOLID (the
// Foot `*_solid` tessellation signature, 556/556 triangles measured; here a
// tetrahedron, the minimal closed form).
{
  const t1 = kernel.buildTriFace(p(0, 0, 0), p(10, 0, 0), p(0, 10, 0));
  const t2 = kernel.buildTriFace(p(0, 0, 0), p(0, 10, 0), p(0, 0, 10));
  const t3 = kernel.buildTriFace(p(0, 0, 0), p(0, 0, 10), p(10, 0, 0));
  const t4 = kernel.buildTriFace(p(10, 0, 0), p(0, 10, 0), p(0, 0, 10));
  let solid = kernel.sewAndSolidify([t1, t2, t3, t4], 1e-6);
  if (kernel.getShapeType(solid) !== 'solid') throw new Error('sewAndSolidify did not give a solid');
  if (kernel.getVolume(solid) < 0) solid = kernel.reverseShape(solid);
  if (kernel.getVolume(solid) <= 0) throw new Error('tetra volume not positive after reverse');
  const faces = kernel.getSubShapes(solid, 'face');
  if (faces.length !== 4 || !faces.every((f) => kernel.surfaceType(f) === 'plane')) {
    throw new Error('tetra is not 4 planar faces');
  }
  save(solid, 'solid-tessellation-triangles.brp');
}

// solid-revolution-bspline.brp — 2π revolve of a bspline+line planar profile:
// revolution+cone surfaces, bspline+circle+line edges (the RB57 Revolve001
// signature — `not-a-prism:revolution-surface`).
{
  const spline = kernel.makeBSplineEdge(
    [5, 0, 0, 9, 0, 2, 8, 0, 5], // poles: A(5,0,0) mid(9,0,2) B(8,0,5)
    [1, 1, 1],
    [0, 1],
    [3, 3],
    2,
  );
  const line = kernel.makeLineEdge(p(8, 0, 5), p(5, 0, 0));
  const face = kernel.makeFace(kernel.makeWire([spline, line]));
  const solid = kernel.revolve(face, { point: p(0, 0, 0), direction: p(0, 0, 1) }, Math.PI * 2);
  if (kernel.getShapeType(solid) !== 'solid') throw new Error('revolve did not give a solid');
  save(solid, 'solid-revolution-bspline.brp');
}

// solid-chamfered-box.brp — a box with the 4 TOP edges chamfered d=2: the
// bottom cap stays a 10×10 rect, the top becomes an octagon — prism caps are
// no longer congruent (a box with VERTICAL edge chamfers would ride the cap
// contour and rebuild as a plain prism), revolute is wrong, all-plane and not
// all-triangle, so it KEEPS the blanket `not-a-prism` (the constructive-
// family candidate discipline — the Tier E target class).
{
  const box = kernel.makeBox(10, 10, 10);
  const solid = kernel.getSubShapes(box, 'solid')[0]!;
  // top edges: both endpoints at z=10 (handle identity is NOT stable across
  // getSubShapes queries — pick geometrically).
  const topEdges: number[] = [];
  const edges = kernel.getSubShapes(solid, 'edge');
  for (const e of edges) {
    const { first, last } = (kernel as never as { curveParameters(e: number): { first: number; last: number } }).curveParameters(e);
    const a = (kernel as never as { curvePointAtParam(e: number, t: number): { x: number; y: number; z: number } }).curvePointAtParam(e, first);
    const b = (kernel as never as { curvePointAtParam(e: number, t: number): { x: number; y: number; z: number } }).curvePointAtParam(e, last);
    if (Math.abs(a.z - 10) < 1e-9 && Math.abs(b.z - 10) < 1e-9 && Math.hypot(a.x - b.x, a.y - b.y) > 1e-9) topEdges.push(e);
  }
  if (topEdges.length !== 4) throw new Error(`expected 4 top edges, got ${topEdges.length}`);
  const ch = kernel.chamfer(solid, topEdges, 2);
  if (kernel.getShapeType(ch) !== 'solid') throw new Error('chamfer did not give a solid');
  const vol = kernel.getVolume(ch);
  // 4 prisms of triangular cross-section 2 (×10 length) = 80 removed, plus
  // the 4 top-corner wedge overlaps added back: 1000 − 80 + 4·(8/3) = 930.6̄.
  if (Math.abs(vol - (1000 - 80 + 32 / 3)) > 1e-6) throw new Error(`chamfered box volume ${vol} unexpected`);
  save(ch, 'solid-chamfered-box.brp');
}

// solid-tessellated-compound.brp — a two-solid compound whose second member
// is a tessellated triangle solid: the compound gap stays `solid-count:2`
// (census-stable — the refinement never leaks into compound verdicts).
{
  const box = kernel.makeBox(10, 10, 10);
  const t1 = kernel.buildTriFace(p(20, 0, 0), p(30, 0, 0), p(20, 10, 0));
  const t2 = kernel.buildTriFace(p(20, 0, 0), p(20, 10, 0), p(20, 0, 10));
  const t3 = kernel.buildTriFace(p(20, 0, 0), p(20, 0, 10), p(30, 0, 0));
  const t4 = kernel.buildTriFace(p(30, 0, 0), p(20, 10, 0), p(20, 0, 10));
  let tetra = kernel.sewAndSolidify([t1, t2, t3, t4], 1e-6);
  if (kernel.getVolume(tetra) < 0) tetra = kernel.reverseShape(tetra);
  const compound = kernel.makeCompound([kernel.getSubShapes(box, 'solid')[0]!, tetra]);
  if (kernel.getSubShapes(compound, 'solid').length !== 2) throw new Error('compound does not hold 2 solids');
  save(compound, 'solid-tessellated-compound.brp');
}

// solid-fillet-top-box.brp — a box with the 4 TOP edges filleted r=2: the
// bottom cap stays a 10×10 rect, the top rect edges roll into tangent
// cylinders + corner torus patches (the `edge-blend-fillet` Tier F target
// class — prism + far-plane-edge fillet, the largest remaining blanket
// family, census 48).  Fillet removes per edge the (r² − πr²/4)·L prism
// wedge minus the quarter-cylinder: (4 − π)·10 ≈ 8.584, ×4 edges, plus
// corner corrections propagated by BRepFilletAPI — the exact value is
// verified constructively against the probe, not by closed form.
{
  const box = kernel.makeBox(10, 10, 10);
  const solid = kernel.getSubShapes(box, 'solid')[0]!;
  const topEdges: number[] = [];
  const edges = kernel.getSubShapes(solid, 'edge');
  for (const e of edges) {
    const { first, last } = (kernel as never as { curveParameters(e: number): { first: number; last: number } }).curveParameters(e);
    const a = (kernel as never as { curvePointAtParam(e: number, t: number): { x: number; y: number; z: number } }).curvePointAtParam(e, first);
    const b = (kernel as never as { curvePointAtParam(e: number, t: number): { x: number; y: number; z: number } }).curvePointAtParam(e, last);
    if (Math.abs(a.z - 10) < 1e-9 && Math.abs(b.z - 10) < 1e-9 && Math.hypot(a.x - b.x, a.y - b.y) > 1e-9) topEdges.push(e);
  }
  if (topEdges.length !== 4) throw new Error(`expected 4 top edges, got ${topEdges.length}`);
  const fl = kernel.fillet(solid, topEdges, 2);
  if (kernel.getShapeType(fl) !== 'solid') throw new Error('fillet did not give a solid');
  const vol = kernel.getVolume(fl);
  // naive 4-edge wedge sum gives 965.66; corner propagation (BRepFilletAPI)
  // adds back ≈ +3.07 — no closed form, the probe verifies constructively.
  if (vol < 960 || vol > 1000) throw new Error(`fillet box volume ${vol} out of range`);
  save(fl, 'solid-fillet-top-box.brp');
}

// solid-fillet-mixed-box.brp — a box with the 4 TOP edges AND the 4 VERTICAL
// edges filleted r=1.5 in ONE call: bottom cap stays the full 10×10 rect
// (Tier F v2 scope — far-plane-edge + lateral-edge fillets, cap edges kept),
// the top rect and the side rects shrink, one-call corner propagation gives
// spheres at the top vertices (the MKT_3steps / interruptor class).
{
  const box = kernel.makeBox(10, 10, 10);
  const solid = kernel.getSubShapes(box, 'solid')[0]!;
  const kp = kernel as never as {
    curveParameters(e: number): { first: number; last: number };
    curvePointAtParam(e: number, t: number): { x: number; y: number; z: number };
  };
  const edges = kernel.getSubShapes(solid, 'edge');
  const pick: number[] = [];
  for (const e of edges) {
    const { first, last } = kp.curveParameters(e);
    const a = kp.curvePointAtParam(e, first);
    const b = kp.curvePointAtParam(e, last);
    const vertical = Math.abs(a.x - b.x) < 1e-9 && Math.abs(a.y - b.y) < 1e-9;
    const top = Math.abs(a.z - 10) < 1e-9 && Math.abs(b.z - 10) < 1e-9;
    if (vertical || top) pick.push(e);
  }
  if (pick.length !== 8) throw new Error(`expected 4 top + 4 vertical edges, got ${pick.length}`);
  const fl = kernel.fillet(solid, pick, 1.5);
  if (kernel.getShapeType(fl) !== 'solid') throw new Error('mixed fillet did not give a solid');
  const vol = kernel.getVolume(fl);
  if (vol < 700 || vol > 1000) throw new Error(`mixed fillet box volume ${vol} out of range`);
  save(fl, 'solid-fillet-mixed-box.brp');
}

// solid-pocket-box.brp — a 10×10×4 box with a rounded-end slot pocket
// (centerline x 4..6, r=1.5, depth 1.5) cut from the top: the bottom cap
// stays the full 10×10 rect, the top cap carries the slot as an inner wire,
// the shelf plane at z=2.5 keeps the slot footprint (the `revolve-variant`
// Tier H target class — prism + shelf-contour pocket cut, the HJC_040
// insert/plate family; vol = 400 − (6 + 2.25π)·1.5 = 380.3971̄).
{
  const box = kernel.makeBox(10, 10, 4);
  const solid = kernel.getSubShapes(box, 'solid')[0]!;
  const z = 2.5;
  const a1 = kernel.makeArcEdge(p(4, 3.5, z), p(2.5, 5, z), p(4, 6.5, z));
  const l1 = kernel.makeLineEdge(p(4, 6.5, z), p(6, 6.5, z));
  const a2 = kernel.makeArcEdge(p(6, 6.5, z), p(7.5, 5, z), p(6, 3.5, z));
  const l2 = kernel.makeLineEdge(p(6, 3.5, z), p(4, 3.5, z));
  const slotFace = kernel.makeFace(kernel.makeWire([a1, l1, a2, l2]));
  // tool overhangs above the box top (z 2.5..5) so the boolean is clean
  const tool = kernel.extrude(slotFace, 0, 0, 2.5);
  const cut = kernel.cut(solid, tool);
  const cutSolid = kernel.getShapeType(cut) === 'solid' ? cut : kernel.getSubShapes(cut, 'solid')[0]!;
  if (kernel.getShapeType(cutSolid) !== 'solid') throw new Error('pocket cut did not give a solid');
  const vol = kernel.getVolume(cutSolid);
  const expect = 400 - (6 + 2.25 * Math.PI) * 1.5;
  if (Math.abs(vol - expect) > 1e-6) throw new Error(`pocket box volume ${vol} != ${expect}`);
  save(cutSolid, 'solid-pocket-box.brp');
}
