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
  surfaceNormal(f: number, u: number, v: number): { x: number; y: number; z: number };
  uvBounds(f: number): { uMin: number; uMax: number; vMin: number; vMax: number };
  getSurfaceCenterOfMass(f: number): { x: number; y: number; z: number };
  getSurfaceArea(f: number): number;
  getVolume(h: number): number;
  reverseShape(h: number): number;
  makeArcEdge(a: { x: number; y: number; z: number }, m: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }): number;
  curveType(e: number): string;
  curveParameters(e: number): { first: number; last: number };
  curvePointAtParam(e: number, t: number): { x: number; y: number; z: number };
  fillet(s: number, edges: number[], radius: number): number;
  toBREP(h: number): string;
};

const outDir = 'test/fixtures/p2r3';
mkdirSync(outDir, { recursive: true });

const p = (x: number, y: number, z: number) => ({ x, y, z });

/** circumcenter + radius of the circle through 3 points (they lie in one plane). */
function circumcircle(
  a: { x: number; y: number; z: number },
  b: { x: number; y: number; z: number },
  c: { x: number; y: number; z: number },
): { center: { x: number; y: number; z: number }; radius: number } | undefined {
  const ab = { x: b.x - a.x, y: b.y - a.y, z: b.z - a.z };
  const ac = { x: c.x - a.x, y: c.y - a.y, z: c.z - a.z };
  const n = { x: ab.y * ac.z - ab.z * ac.y, y: ab.z * ac.x - ab.x * ac.z, z: ab.x * ac.y - ab.y * ac.x };
  const nn = n.x * n.x + n.y * n.y + n.z * n.z;
  if (nn < 1e-18) return undefined;
  const v = {
    x: ac.x * (ab.x * ab.x + ab.y * ab.y + ab.z * ab.z) - ab.x * (ac.x * ac.x + ac.y * ac.y + ac.z * ac.z),
    y: ac.y * (ab.x * ab.x + ab.y * ab.y + ab.z * ab.z) - ab.y * (ac.x * ac.x + ac.y * ac.y + ac.z * ac.z),
    z: ac.z * (ab.x * ab.x + ab.y * ab.y + ab.z * ab.z) - ab.z * (ac.x * ac.x + ac.y * ac.y + ac.z * ac.z),
  };
  const cx = v.y * n.z - v.z * n.y;
  const cy = v.z * n.x - v.x * n.z;
  const cz = v.x * n.y - v.y * n.x;
  const center = { x: a.x + cx / (2 * nn), y: a.y + cy / (2 * nn), z: a.z + cz / (2 * nn) };
  return { center, radius: Math.hypot(center.x - a.x, center.y - a.y, center.z - a.z) };
}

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

// makeDraftedBox — a 10×10×10 box at z∈[5,15] with all 4 side faces drafted
// angleDeg around the bottom contour (neutral plane z=5). The kernel here is
// the RAW OcctKernel wrapper (initOcctWasm), whose draft contract is
// `draft(shape, face, angleRad, pull)` — single face, radians, no neutral:
// the hinge is the face ∩ (plane through the origin ⟂ pull) line, so the
// shape is translated down for the draft and back after — the sides are ⟂
// to the caps, so the z-shift does not change any side plane offset, and
// the face selection (|n_z| < 0.01) works identically in both frames.
// Positive angle tilts inward (draft experiment: box(20,20,10)@3° per-face
// delta −52.4078 = ½·20·10²·tan3°, hinge at z=0). Per-face calls with
// geometric re-derivation between calls (handles are not stable across
// kernel queries; the faijs L1 multi-face fold passes stale handles).
function makeDraftedBox(angleDeg: number): number {
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const box = kernel.makeBox(10, 10, 10);
  let solid = kernel.getSubShapes(box, 'solid')[0]!;
  solid = kernel.translate(solid, 0, 0, 5); // z ∈ [5,15]
  let work = kernel.translate(solid, 0, 0, -5); // neutral plane z=0 = box bottom
  if (kernel.getShapeType(work) !== 'solid') throw new Error('translate did not preserve the solid');
  for (let i = 0; i < 4; i++) {
    const side = kernel
      .getSubShapes(work, 'face')
      .find((f) => {
        if (kernel.surfaceType(f) !== 'plane') return false;
        const uv = kernel.uvBounds(f);
        const n = kernel.surfaceNormal(f, (uv.uMin + uv.uMax) / 2, (uv.vMin + uv.vMax) / 2);
        const l = Math.hypot(n.x, n.y, n.z);
        return l > 1e-12 && Math.abs(n.z / l) < 0.01;
      });
    if (side === undefined) throw new Error(`drafted box: no vertical side face left at iteration ${i}`);
    work = kernel.draft(work, side, rad(angleDeg), p(0, 0, 1));
    if (kernel.getShapeType(work) !== 'solid') throw new Error(`draft iteration ${i} did not give a solid`);
  }
  return kernel.translate(work, 0, 0, 5);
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

// solid-drafted-box.brp — the Tier I target class: a prism whose side faces
// carry a molding draft (the DIP/TO-220 molding-draft families). 10×10×10
// box at z∈[5,15], all 4 sides drafted 3° around the bottom contour
// (neutral z=5 via the translate trick), cut NOTHING — the probe must
// rebuild it as base-cap extrusion + 4 per-face drafts. Closed form:
// cross-section (10−2tz)² at height z above the neutral, t=tan3° ⇒
// vol = ∫₀¹⁰(10−2tz)²dz = 1000−2000t+(4000/3)t² = 898.84654; the bottom cap
// stays the full 10×10 rect (area 100), 6 faces, drafted side |n_z|=sin3°.
{
  const solid = makeDraftedBox(3);
  const t = Math.tan((3 * Math.PI) / 180);
  const expect = 1000 - 2000 * t + ((4000 / 3) * t * t);
  const vol = kernel.getVolume(solid);
  if (Math.abs(vol - expect) > 1e-4) throw new Error(`drafted box volume ${vol} != ${expect}`);
  const faces = kernel.getSubShapes(solid, 'face');
  if (faces.length !== 6) throw new Error(`drafted box has ${faces.length} faces, expected 6`);
  let bottomArea = 0;
  let sides = 0;
  const sin3 = Math.sin((3 * Math.PI) / 180);
  for (const f of faces) {
    const uv = kernel.uvBounds(f);
    const n = kernel.surfaceNormal(f, (uv.uMin + uv.uMax) / 2, (uv.vMin + uv.vMax) / 2);
    const l = Math.hypot(n.x, n.y, n.z);
    const nz = Math.abs(n.z / l);
    if (nz > 0.999) {
      if (kernel.getSurfaceCenterOfMass(f).z < 10) bottomArea += kernel.getSurfaceArea(f);
    } else if (nz > 1e-6) {
      sides++;
      if (Math.abs(nz - sin3) > 1e-6) throw new Error(`drafted side |n_z| ${nz} != sin3° ${sin3}`);
    }
  }
  if (Math.abs(bottomArea - 100) > 1e-6) throw new Error(`drafted box bottom area ${bottomArea} != 100`);
  if (sides !== 4) throw new Error(`drafted box has ${sides} drafted sides, expected 4`);
  save(solid, 'solid-drafted-box.brp');
}

// solid-drafted-pocket-box.brp — the Tier I target class WITH a top pocket:
// the drafted box (sides 3° around z=5) with a rounded-end slot (centerline
// x 4..6, r=1.5, shelf z=7.5) cut from the top — pad → draft → pocket, so
// the slot walls stay vertical (the probe must draft the sides and only
// then cut the shelf). vol = 1000−2000t+(4000/3)t² − (6+2.25π)·7.5
// = 800.83217̄.
{
  const drafted = makeDraftedBox(3);
  const z = 7.5;
  const a1 = kernel.makeArcEdge(p(4, 3.5, z), p(2.5, 5, z), p(4, 6.5, z));
  const l1 = kernel.makeLineEdge(p(4, 6.5, z), p(6, 6.5, z));
  const a2 = kernel.makeArcEdge(p(6, 6.5, z), p(7.5, 5, z), p(6, 3.5, z));
  const l2 = kernel.makeLineEdge(p(6, 3.5, z), p(4, 3.5, z));
  const slotFace = kernel.makeFace(kernel.makeWire([a1, l1, a2, l2]));
  // tool overhangs above the drafted top (z 7.5..20) so the boolean is clean
  const tool = kernel.extrude(slotFace, 0, 0, 12.5);
  const cut = kernel.cut(drafted, tool);
  const cutSolid = kernel.getShapeType(cut) === 'solid' ? cut : kernel.getSubShapes(cut, 'solid')[0]!;
  if (kernel.getShapeType(cutSolid) !== 'solid') throw new Error('drafted pocket cut did not give a solid');
  const t = Math.tan((3 * Math.PI) / 180);
  const expect = 1000 - 2000 * t + ((4000 / 3) * t * t) - (6 + 2.25 * Math.PI) * 7.5;
  const vol = kernel.getVolume(cutSolid);
  if (Math.abs(vol - expect) > 1e-4) throw new Error(`drafted pocket box volume ${vol} != ${expect}`);
  save(cutSolid, 'solid-drafted-pocket-box.brp');
}

// --- P2-R4 T-A fixtures (plan 2026-11-15-p2r4 §3.1) --------------------------
// The stacked-section-prism + chamfer family: full-width material between the
// chamfer bands means the cap contour is NOT the base — the probe must section
// at mid-slab instead (sectionPlane → makeFace/addHolesInFace → extrude →
// fuse stack → chamfer the level-plane edges at derived widths).

// solid-hex-chamfer-nut.brp — the SK88/SK09 Nut class: hex prism (R=2) with
// top+bottom equal chamfers (w=0.4) and a through hole (r=1). The caps are
// small hexagons (cap-extrusion base = 0.79×); the mid-band section is the
// full hex + hole. vol = 2√3[2(a³−(a−w)³)/3 + (H−2w)a²] − πr²H, a=√3 = 12.728.
{
  const R = 2;
  const H = 2;
  const w = 0.4;
  const r = 1;
  const kp = kernel as never as {
    curveParameters(e: number): { first: number; last: number };
    curvePointAtParam(e: number, t: number): { x: number; y: number; z: number };
  };
  const pts = Array.from({ length: 6 }, (_, i) => {
    const a = (i * Math.PI) / 3;
    return p(R * Math.cos(a), R * Math.sin(a), 0);
  });
  const hexFace = kernel.makeFace(kernel.makeWire(pts.map((q, i) => kernel.makeLineEdge(q, pts[(i + 1) % 6]!))));
  const prism = kernel.extrude(hexFace, 0, 0, H);
  if (kernel.getShapeType(prism) !== 'solid') throw new Error('hex prism extrude did not give a solid');
  const capEdges: number[] = [];
  for (const e of kernel.getSubShapes(prism, 'edge')) {
    const { first, last } = kp.curveParameters(e);
    const a = kp.curvePointAtParam(e, first);
    const b = kp.curvePointAtParam(e, last);
    if (Math.abs(a.z - b.z) > 1e-9) continue;
    if (Math.abs(a.z) > 1e-9 && Math.abs(a.z - H) > 1e-9) continue;
    if (Math.hypot(a.x - b.x, a.y - b.y) < 1e-9) continue;
    capEdges.push(e);
  }
  if (capEdges.length !== 12) throw new Error(`expected 12 hex cap edges, got ${capEdges.length}`);
  const cham = kernel.chamfer(prism, capEdges, w);
  if (kernel.getShapeType(cham) !== 'solid') throw new Error('hex chamfer did not give a solid');
  const hole = kernel.translate(kernel.makeCylinder(r, H + 2), 0, 0, -1);
  const cut = kernel.cut(cham, hole);
  const nut = kernel.getShapeType(cut) === 'solid' ? cut : kernel.getSubShapes(cut, 'solid')[0]!;
  if (kernel.getShapeType(nut) !== 'solid') throw new Error('nut hole cut did not give a solid');
  const a = (Math.sqrt(3) / 2) * R;
  const expect = 2 * Math.sqrt(3) * ((2 * (a ** 3 - (a - w) ** 3)) / 3 + (H - 2 * w) * a * a) - Math.PI * r * r * H;
  const vol = kernel.getVolume(nut);
  if (Math.abs(vol - expect) > 1e-6) throw new Error(`hex chamfer nut volume ${vol} != ${expect}`);
  // section sanity — the probe's core move: mid-band section = hex (6 lines)
  // + hole (1 circle) = 7 edges in a compound (sectionPlane returns EDGES,
  // not wires — the probe chains them into loops before makeFace/makeWire).
  const sec = kernel.sectionPlane(nut, p(0, 0, H / 2), p(0, 0, 1));
  const secEdges = kernel.getSubShapes(sec, 'edge');
  if (secEdges.length !== 7) throw new Error(`mid-band section has ${secEdges.length} edges, expected 7 (hex + hole circle)`);
  save(nut, 'solid-hex-chamfer-nut.brp');
}

// solid-stepped-chamfer-plate.brp — the interruptor class: plate (8×6×2) +
// centered boss (3×3×1.8) with plate-top (w=0.5) and boss-top (w=0.3) equal
// chamfers. Two slabs sectioned at z=1 (8×6 rect) and z=2.9 (3×3 rect) fuse
// into the stepped stack, then the level-plane edges chamfer at derived
// widths. vol = 96−28·0.5²/2+4·0.5³/3 + 16.2−12·0.3²/2+4·0.3³/3 = 108.3627.
{
  const pw = 8;
  const pd = 6;
  const ph = 2;
  const bw = 3;
  const bh = 1.8;
  const wPlate = 0.5;
  const wBoss = 0.3;
  const kp = kernel as never as {
    curveParameters(e: number): { first: number; last: number };
    curvePointAtParam(e: number, t: number): { x: number; y: number; z: number };
  };
  const topEdgesAt = (solid: number, z: number): number[] => {
    const out: number[] = [];
    for (const e of kernel.getSubShapes(solid, 'edge')) {
      const { first, last } = kp.curveParameters(e);
      const a = kp.curvePointAtParam(e, first);
      const b = kp.curvePointAtParam(e, last);
      if (Math.abs(a.z - z) > 1e-9 || Math.abs(b.z - z) > 1e-9) continue;
      if (Math.hypot(a.x - b.x, a.y - b.y) < 1e-9) continue;
      out.push(e);
    }
    return out;
  };
  const plate = kernel.getSubShapes(kernel.makeBox(pw, pd, ph), 'solid')[0]!;
  const plateTop = topEdgesAt(plate, ph);
  if (plateTop.length !== 4) throw new Error(`expected 4 plate top edges, got ${plateTop.length}`);
  const plateCh = kernel.chamfer(plate, plateTop, wPlate);
  if (kernel.getShapeType(plateCh) !== 'solid') throw new Error('plate chamfer did not give a solid');
  const boss = kernel.translate(kernel.getSubShapes(kernel.makeBox(bw, bw, bh), 'solid')[0]!, (pw - bw) / 2, (pd - bw) / 2, ph);
  const bossTop = topEdgesAt(boss, ph + bh);
  if (bossTop.length !== 4) throw new Error(`expected 4 boss top edges, got ${bossTop.length}`);
  const bossCh = kernel.chamfer(boss, bossTop, wBoss);
  if (kernel.getShapeType(bossCh) !== 'solid') throw new Error('boss chamfer did not give a solid');
  const fused = kernel.fuseAll([plateCh, bossCh]);
  const solid = kernel.getShapeType(fused) === 'solid' ? fused : kernel.getSubShapes(fused, 'solid')[0]!;
  if (kernel.getShapeType(solid) !== 'solid') throw new Error('stepped plate fuse did not give a solid');
  const expect =
    pw * pd * ph - (2 * (pw + pd) * wPlate * wPlate) / 2 + (4 * wPlate ** 3) / 3 + (bw * bw * bh - (4 * bw * wBoss * wBoss) / 2 + (4 * wBoss ** 3) / 3);
  const vol = kernel.getVolume(solid);
  if (Math.abs(vol - expect) > 1e-6) throw new Error(`stepped chamfer plate volume ${vol} != ${expect}`);
  save(solid, 'solid-stepped-chamfer-plate.brp');
}

// solid-countersink-plate.brp — the Respirador countersink class: plate
// (8×8×2) with a through hole (r=1.2) and an equal top chamfer (w=0.5) on the
// hole edge → conical countersink. The mid-slab section is the square + hole
// circle; the top hole circle edge matches the frozen cone's boundary circle
// (r=1.2 at z=2, cone to r=1.7 at z=1.5). vol = 128 − πr²h − π(r+w/3)w² =
// 117.8788 (ring removal via Pappus: triangle legs w, centroid r+w/3).
{
  const s = 8;
  const h = 2;
  const r = 1.2;
  const w = 0.5;
  const kp = kernel as never as {
    curveParameters(e: number): { first: number; last: number };
    curvePointAtParam(e: number, t: number): { x: number; y: number; z: number };
  };
  const plate = kernel.getSubShapes(kernel.makeBox(s, s, h), 'solid')[0]!;
  const hole = kernel.translate(kernel.makeCylinder(r, h + 2), s / 2, s / 2, -1);
  const drilled = kernel.cut(plate, hole);
  const drillSolid = kernel.getShapeType(drilled) === 'solid' ? drilled : kernel.getSubShapes(drilled, 'solid')[0]!;
  if (kernel.getShapeType(drillSolid) !== 'solid') throw new Error('countersink drill did not give a solid');
  // the top hole circle edge (z=h, centered, radius r) — picked geometrically
  let holeEdge = -1;
  for (const e of kernel.getSubShapes(drillSolid, 'edge')) {
    if (kernel.curveType(e) !== 'circle') continue;
    const { first, last } = kp.curveParameters(e);
    // full circles are periodic (first==last point) — sample thirds instead
    const a = kp.curvePointAtParam(e, first + ((last - first) * 1) / 3);
    const b = kp.curvePointAtParam(e, first + ((last - first) * 2) / 3);
    const c = kp.curvePointAtParam(e, first + ((last - first) * 3) / 3);
    const cc = circumcircle(a, b, c);
    if (!cc) continue;
    if (Math.hypot(cc.center.x - s / 2, cc.center.y - s / 2, cc.center.z - h) > 1e-7) continue;
    if (Math.abs(cc.radius - r) > 1e-7) continue;
    holeEdge = e;
    break;
  }
  if (holeEdge < 0) throw new Error('top hole circle edge not found');
  const cham = kernel.chamfer(drillSolid, [holeEdge], w);
  const solid = kernel.getShapeType(cham) === 'solid' ? cham : kernel.getSubShapes(cham, 'solid')[0]!;
  if (kernel.getShapeType(solid) !== 'solid') throw new Error('countersink chamfer did not give a solid');
  const expect = s * s * h - Math.PI * r * r * h - Math.PI * (r + w / 3) * w * w;
  const vol = kernel.getVolume(solid);
  if (Math.abs(vol - expect) > 1e-6) throw new Error(`countersink plate volume ${vol} != ${expect}`);
  const hasCone = kernel.getSubShapes(solid, 'face').some((f) => kernel.surfaceType(f) === 'cone');
  if (!hasCone) throw new Error('countersink plate has no cone face');
  save(solid, 'solid-countersink-plate.brp');
}

// solid-turned-hex-nut-45.brp / solid-turned-hex-nut-15.brp — the DIN 934
// turned-nut class (P2-R4 T-C, revolve∩prism, plan 2026-11-15 §3.1): hex
// prism (circumradius R) ∩ revolve ring whose closed profile carries the 45°
// crown cones (inscribed-circle rim a=R√3/2 at the faces, flaring out to the
// vertices at depth c=R−a), the through hole r0, and the hole flare cones —
// 45° for the -45 fixture, 15°-from-face for the -15 fixture (the M3 corpus
// signature). Cone∩hex-wall = hyperbola edges; the cap face is the annulus
// rf..a with area π(a²−rf²) — both the G1 post-mortem invariants. The volume
// is checked against the EXACT piecewise section area
//   A(z) = hexArea − 6·A_corner(a+min(z,H−z)) − π(r0+ρ(z))²,
//   A_corner(t) = a²tan(π/6) − a²tan(acos(a/t)) − t²(π/6 − acos(a/t)),
// integrated by adaptive Simpson converged to 1e-11 (A_corner verified by
// hand at t=a: hex-corner-triangle minus inscribed-circle segment = R²√3/16
// − a²(π/6 − √3/4) = a²(tan30 − π/6) ✓).
function turnedHexNut(holeFlareFromFace: number, name: string): void {
  const R = 3;
  const a = (Math.sqrt(3) / 2) * R;
  const H = 2.4;
  const c = R - a;
  const r0 = 1.25;
  const run = holeFlareFromFace === 45 ? 0.25 : 0.3; // radial flare run
  // cone angle from the FACE plane = holeFlareFromFace → axial depth = run·tan(angle)
  const fd = run * Math.tan((holeFlareFromFace * Math.PI) / 180);
  const fr = r0 + run;
  const hexArea = (3 * Math.sqrt(3) / 2) * R * R;
  // ring profile in the xz half-plane (y=0, x=r>0), CCW, closed, never
  // touching the revolve axis — revolved 2π about z it is the ring solid.
  const pts: [number, number][] = [
    [fr, H],
    [r0, H - fd],
    [r0, fd],
    [fr, 0],
    [a, 0],
    [R, c],
    [R, H - c],
    [a, H],
  ];
  const wire = kernel.makeWire(pts.map((q, i) => kernel.makeLineEdge(p(q[0], 0, q[1]), p(pts[(i + 1) % 8]![0], 0, pts[(i + 1) % 8]![1]))));
  const ringFace = kernel.makeFace(wire);
  const rev = kernel.revolve(ringFace, { point: p(0, 0, 0), direction: p(0, 0, 1) }, Math.PI * 2);
  const ring = kernel.getShapeType(rev) === 'solid' ? rev : kernel.getSubShapes(rev, 'solid')[0]!;
  if (kernel.getShapeType(ring) !== 'solid') throw new Error('ring revolve did not give a solid');
  const hexPts = Array.from({ length: 6 }, (_, i) => {
    const t = (i * Math.PI) / 3;
    return p(R * Math.cos(t), R * Math.sin(t), 0);
  });
  const prism = kernel.extrude(kernel.makeFace(kernel.makeWire(hexPts.map((q, i) => kernel.makeLineEdge(q, hexPts[(i + 1) % 6]!)))), 0, 0, H);
  if (kernel.getShapeType(prism) !== 'solid') throw new Error('hex prism extrude did not give a solid');
  const both = kernel.intersect(prism, ring);
  const nut = kernel.getShapeType(both) === 'solid' ? both : kernel.getSubShapes(both, 'solid')[0]!;
  if (kernel.getShapeType(nut) !== 'solid') throw new Error('turned nut intersect did not give a solid');
  // exact piecewise section area, adaptive Simpson to convergence
  const aCorner = (t: number): number => {
    const u = Math.acos(a / t);
    return a * a * Math.tan(Math.PI / 6) - a * a * Math.tan(u) - t * t * (Math.PI / 6 - u);
  };
  const cot = 1 / Math.tan((holeFlareFromFace * Math.PI) / 180);
  const area = (z: number): number => {
    const h = Math.min(z, H - z);
    const corner = h <= c ? 6 * aCorner(a + h) : 0;
    const rho = z < fd ? (fd - z) * cot : z > H - fd ? (z - (H - fd)) * cot : 0;
    return hexArea - corner - Math.PI * (r0 + rho) * (r0 + rho);
  };
  const simpsonF = (f: (x: number) => number, x0: number, x1: number): number => {
    let n = 16;
    const once = (m: number): number => {
      const hstep = (x1 - x0) / m;
      let s = f(x0) + f(x1);
      for (let i = 1; i < m; i++) s += f(x0 + i * hstep) * (i % 2 ? 4 : 2);
      return (s * hstep) / 3;
    };
    let prev = once(n);
    for (;;) {
      n *= 2;
      const next = once(n);
      if (Math.abs(next - prev) < 1e-12) return next;
      prev = next;
      if (n > 4096) throw new Error('simpson piece did not converge');
    }
  };
  // integrate between the EXACT kink points (flare bands, crown bands); the
  // pieces touching z=0 / z=H carry A_corner's integrable sqrt singularity
  // (t→a) — the z=s² substitution removes it, plain Simpson handles the rest.
  const breaks = [0, fd, c, H - c, H - fd, H].filter((v, i, arr) => v > arr[i - 1]! || i === 0);
  const expect = (() => {
    let total = 0;
    for (let i = 0; i + 1 < breaks.length; i++) {
      const x0 = breaks[i]!;
      const x1 = breaks[i + 1]!;
      if (x0 === 0) total += simpsonF((s) => 2 * s * area(s * s), 0, Math.sqrt(x1));
      else if (x1 === H) total += simpsonF((s) => 2 * s * area(H - s * s), 0, Math.sqrt(H - x0));
      else total += simpsonF(area, x0, x1);
    }
    return total;
  })();
  const vol = kernel.getVolume(nut);
  if (Math.abs(vol - expect) > 1e-6) throw new Error(`${name} volume ${vol} != simpson ${expect}`);
  // the G1 post-mortem invariants: cone faces + hyperbola edges + cap annulus
  const faces = kernel.getSubShapes(nut, 'face');
  if (!faces.some((f) => kernel.surfaceType(f) === 'cone')) throw new Error(`${name} has no cone face`);
  const kinds = new Set<string>();
  for (const e of kernel.getSubShapes(nut, 'edge')) kinds.add(kernel.curveType(e));
  if (!kinds.has('hyperbola')) throw new Error(`${name} has no hyperbola edge (kinds: ${[...kinds].join(',')})`);
  const capArea = Math.PI * (a * a - fr * fr);
  let capFound = false;
  for (const f of faces) {
    if (kernel.surfaceType(f) !== 'plane') continue;
    const com = kernel.getSurfaceCenterOfMass(f);
    if (Math.abs(com.z - H) > 1e-7) continue;
    if (Math.abs(kernel.getSurfaceArea(f) - capArea) > 1e-9) continue;
    capFound = true;
    break;
  }
  if (!capFound) throw new Error(`${name} cap annulus area π(a²−rf²)=${capArea} not found`);
  console.log(`${name}: vol=${vol} (simpson ${expect}), edge kinds: ${[...kinds].sort().join(',')}`);
  save(nut, name);
}

turnedHexNut(45, 'solid-turned-hex-nut-45.brp');
turnedHexNut(15, 'solid-turned-hex-nut-15.brp');

// solid-step-union.brp — P2-R4 T-B1: the TO220_curved structure at fresh
// dimensions (caps x=±3.5, slot walls x=±2, shelf z=1.6, legline y=−3).
// capPoly (y,z) is the 7-gon (2.5,0)(3.2,1.9)(2.5,4.2)(−4.8,4.2)
// (−7.55,1.6)(−7.4,1.6)(−3,0); every edge is a supporting line, so the
// only strict cuts of the cap polygon are the shelf (z=1.6) and the
// legline (y=−3). Pieces: A = capPoly∩{y≥−3} and B = capPoly∩{z≥1.6}
// extruded the full cap span x=−3.5..3.5; legs = (x,y) quads from the
// walls (x=±2) to the caps (x=±3.5), y from the legline (−3) to the
// chamfered front (−6.9 at the wall → −7.5 at the cap), extruded z
// 0→1.6. The p5→p6 front-bottom slope face is fully consumed (slot void
// inside the walls, leg material outside), so the fused solid has the
// 13-face structure of the corpus shape with the shelf as one merged
// slot-ceiling+strip face. Expected volume exact by shoelace +
// inclusion–exclusion (only A and B overlap; the legs touch neither).
{
  const capPoly: [number, number][] = [
    [2.5, 0],
    [3.2, 1.9],
    [2.5, 4.2],
    [-4.8, 4.2],
    [-7.55, 1.6],
    [-7.4, 1.6],
    [-3, 0],
  ];
  const SHELF = 1.6;
  const lerp2 = (a: [number, number], b: [number, number], t: number): [number, number] => [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
  ];
  // Sutherland–Hodgman keep-side clip (coordinate `axis` ≥ `min`), with
  // consecutive-duplicate removal: vertices exactly on the clip line are
  // emitted both as kept endpoints and as zero-length crossings.
  const clipMin = (poly: [number, number][], axis: 0 | 1, min: number): [number, number][] => {
    const out: [number, number][] = [];
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i]!;
      const b = poly[(i + 1) % poly.length]!;
      const da = a[axis] - min;
      const db = b[axis] - min;
      if (da >= 0) out.push(a);
      if ((da >= 0) !== (db >= 0)) out.push(lerp2(a, b, da / (da - db)));
    }
    const dedup: [number, number][] = [];
    for (const q of out) {
      const last = dedup[dedup.length - 1];
      if (!last || Math.abs(last[0] - q[0]) > 1e-12 || Math.abs(last[1] - q[1]) > 1e-12) dedup.push(q);
    }
    if (dedup.length > 2) {
      const first = dedup[0]!;
      const last = dedup[dedup.length - 1]!;
      if (Math.abs(first[0] - last[0]) <= 1e-12 && Math.abs(first[1] - last[1]) <= 1e-12) dedup.pop();
    }
    return dedup;
  };
  const area2 = (poly: [number, number][]): number => {
    let s = 0;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i]!;
      const b = poly[(i + 1) % poly.length]!;
      s += a[0] * b[1] - b[0] * a[1];
    }
    return Math.abs(s) / 2;
  };
  const A = clipMin(capPoly, 0, -3); // y ≥ legline — 5 verts
  const B = clipMin(capPoly, 1, SHELF); // z ≥ shelf — 6 verts
  const AB = clipMin(A, 1, SHELF); // A∩B — 5 verts
  if (A.length !== 5 || B.length !== 6 || AB.length !== 5) {
    throw new Error(`step-union clip vert counts ${A.length}/${B.length}/${AB.length}`);
  }
  const legP: [number, number][] = [
    [2, -3],
    [3.5, -3],
    [3.5, -7.5],
    [2, -6.9],
  ];
  const legN: [number, number][] = [
    [-2, -3],
    [-3.5, -3],
    [-3.5, -7.5],
    [-2, -6.9],
  ];
  const legArea = area2(legP);
  if (Math.abs(legArea - area2(legN)) > 1e-12) throw new Error('step-union leg quads not mirror-equal');
  const expect = 7 * (area2(A) + area2(B) - area2(AB)) + SHELF * 2 * legArea;
  const prismX = (poly: [number, number][], x0: number, w: number): number => {
    const wire = kernel.makeWire(poly.map((q, i) => kernel.makeLineEdge(p(x0, q[0], q[1]), p(x0, poly[(i + 1) % poly.length]![0], poly[(i + 1) % poly.length]![1]))));
    let s = kernel.extrude(kernel.makeFace(wire), w, 0, 0);
    if (kernel.getVolume(s) < 0) s = kernel.reverseShape(s);
    return s;
  };
  const legZ = (quad: [number, number][], h: number): number => {
    const wire = kernel.makeWire(quad.map((q, i) => kernel.makeLineEdge(p(q[0], q[1], 0), p(quad[(i + 1) % quad.length]![0], quad[(i + 1) % quad.length]![1], 0))));
    let s = kernel.extrude(kernel.makeFace(wire), 0, 0, h);
    if (kernel.getVolume(s) < 0) s = kernel.reverseShape(s);
    return s;
  };
  const parts = [prismX(A, -3.5, 7), prismX(B, -3.5, 7), legZ(legP, SHELF), legZ(legN, SHELF)];
  const fusedRaw = kernel.fuseAll(parts);
  const fused = kernel.unifySameDomain(fusedRaw);
  const solidUnion = kernel.getShapeType(fused) === 'solid' ? fused : kernel.getSubShapes(fused, 'solid')[0]!;
  if (kernel.getShapeType(solidUnion) !== 'solid') throw new Error('step-union fuse did not give a solid');
  const vol = kernel.getVolume(solidUnion);
  if (Math.abs(vol - expect) > 1e-6) throw new Error(`step-union volume ${vol} != shoelace ${expect}`);
  console.log(`solid-step-union.brp: vol=${vol} (shoelace ${expect})`);
  save(solidUnion, 'solid-step-union.brp');
}

// solid-step-union-concave.brp — P2-R4 T-B1 NEGATIVE discriminator: the
// same 4-piece structure, but the cap polygon carries a NOTCH (the right
// bump's corner (3.2,1.9)→(2.5,4.2) is cut by the interior point
// (2.9,2.8)), so its two roof-side planes are NOT supporting lines — they
// strictly cut the cap polygon and the step-union walk counts 4 strict
// cutters instead of 2 (the first-version fixture's constructive refusal:
// `stepfaces-ne-2`). The full tier chain must therefore leave the shape a
// gap — a mis-judged shape never ships.
{
  const capPoly: [number, number][] = [
    [2.5, 0],
    [3.2, 1.9],
    [2.9, 2.8],
    [2.5, 4.2],
    [-4.8, 4.2],
    [-7.55, 1.6],
    [-7.4, 1.6],
    [-3, 0],
  ];
  const SHELF = 1.6;
  const lerp2 = (a: [number, number], b: [number, number], t: number): [number, number] => [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
  ];
  const clipMin = (poly: [number, number][], axis: 0 | 1, min: number): [number, number][] => {
    const out: [number, number][] = [];
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i]!;
      const b = poly[(i + 1) % poly.length]!;
      const da = a[axis] - min;
      const db = b[axis] - min;
      if (da >= 0) out.push(a);
      if ((da >= 0) !== (db >= 0)) out.push(lerp2(a, b, da / (da - db)));
    }
    const dedup: [number, number][] = [];
    for (const q of out) {
      const last = dedup[dedup.length - 1];
      if (!last || Math.abs(last[0] - q[0]) > 1e-12 || Math.abs(last[1] - q[1]) > 1e-12) dedup.push(q);
    }
    if (dedup.length > 2) {
      const first = dedup[0]!;
      const last = dedup[dedup.length - 1]!;
      if (Math.abs(first[0] - last[0]) <= 1e-12 && Math.abs(first[1] - last[1]) <= 1e-12) dedup.pop();
    }
    return dedup;
  };
  const area2 = (poly: [number, number][]): number => {
    let s = 0;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i]!;
      const b = poly[(i + 1) % poly.length]!;
      s += a[0] * b[1] - b[0] * a[1];
    }
    return Math.abs(s) / 2;
  };
  const A = clipMin(capPoly, 0, -3); // y ≥ legline
  const B = clipMin(capPoly, 1, SHELF); // z ≥ shelf
  const AB = clipMin(A, 1, SHELF); // A∩B
  if (A.length < 3 || B.length < 3 || AB.length < 3) {
    throw new Error(`step-union-concave clip degenerate ${A.length}/${B.length}/${AB.length}`);
  }
  const legP: [number, number][] = [
    [2, -3],
    [3.5, -3],
    [3.5, -7.5],
    [2, -6.9],
  ];
  const legN: [number, number][] = [
    [-2, -3],
    [-3.5, -3],
    [-3.5, -7.5],
    [-2, -6.9],
  ];
  const expect = 7 * (area2(A) + area2(B) - area2(AB)) + SHELF * (area2(legP) + area2(legN));
  const prismX = (poly: [number, number][], x0: number, w: number): number => {
    const wire = kernel.makeWire(poly.map((q, i) => kernel.makeLineEdge(p(x0, q[0], q[1]), p(x0, poly[(i + 1) % poly.length]![0], poly[(i + 1) % poly.length]![1]))));
    let s = kernel.extrude(kernel.makeFace(wire), w, 0, 0);
    if (kernel.getVolume(s) < 0) s = kernel.reverseShape(s);
    return s;
  };
  const legZ = (quad: [number, number][], h: number): number => {
    const wire = kernel.makeWire(quad.map((q, i) => kernel.makeLineEdge(p(q[0], q[1], 0), p(quad[(i + 1) % quad.length]![0], quad[(i + 1) % quad.length]![1], 0))));
    let s = kernel.extrude(kernel.makeFace(wire), 0, 0, h);
    if (kernel.getVolume(s) < 0) s = kernel.reverseShape(s);
    return s;
  };
  const parts = [prismX(A, -3.5, 7), prismX(B, -3.5, 7), legZ(legP, SHELF), legZ(legN, SHELF)];
  const fusedRaw = kernel.fuseAll(parts);
  const fused = kernel.unifySameDomain(fusedRaw);
  const solidUnion = kernel.getShapeType(fused) === 'solid' ? fused : kernel.getSubShapes(fused, 'solid')[0]!;
  if (kernel.getShapeType(solidUnion) !== 'solid') throw new Error('step-union-concave fuse did not give a solid');
  const vol = kernel.getVolume(solidUnion);
  if (Math.abs(vol - expect) > 1e-6) throw new Error(`step-union-concave volume ${vol} != shoelace ${expect}`);
  console.log(`solid-step-union-concave.brp: vol=${vol} (shoelace ${expect})`);
  save(solidUnion, 'solid-step-union-concave.brp');
}

// solid-pt10-housing.brp — P2-R4 T-D, the PT-10-style turned housing
// (plan 2026-11-15 §T-D): a coaxial revolve core with SHARP profile (bore
// r2.4 z0.6..3.4 open at the bottom, ring r4.0..4.4 z0.3..0.6, body
// r2.4..4.4, plate z3.4..3.9, central hole r1.2 through plate and boss,
// boss annulus r1.2..2.2 z3.9..4.3) + 4 tab prisms (plan {x·sx≥0.8,
// y·sy≥1.1} ∩ annulus 4.0..4.4 — 180°-symmetric, NOT 90°: the chord offsets
// differ per axis, the exact PT-10 discriminator; z 0..0.3, each filleted at
// its bottom OUTER arc ρ0.15 before the fuse so the arc is complete) + 1 lug
// prism (plan bounded by the wall arc r4.4 between x=±3.6, sides x=±3.6 up
// to y4.2, corner rounds ρ0.4 to the front y4.6 — the front clears the wall
// apex so the wire is nowhere degenerate; z 3.2..3.9) — fuseAll +
// unifySameDomain (tab tops at z0.3 and lug top at z3.9 are consumed by the
// coplanar ring/plate faces, the tab outer walls merge into the outer wall)
// — then the rim fillet ρ0.25 on the remaining top edge arc (the lug
// interrupts the full circle — all matching edges are collected, seam split
// or not). Volumes are checked against exact closed forms at every stage:
// core via annulus pieces; tab patch via ∫r·(acos(cx/r)−asin(cy/r))dr with
// antiderivatives (r²/2)acos(cx/r)−(cx/2)√(r²−cx²) and
// (r²/2)asin(cy/r)+(cy/2)√(r²−cy²); the tab fillet removal via the
// chord-clipped wedge model (near the arc ends the chord planes cut
// diagonally across the corner box, so the per-azimuth removed r-moment is
// a closed-form clipped integral composited by Simpson in azimuth; the
// unclipped swept-square-minus-quarter-disk formula
// Δθ·ρ²(1−π/4)·((r2−ρ)+(1/6)/(1−π/4)·ρ) overcounts by the wedge deficit
// ~7.2e-5); the rim fillet via the unclipped formula over the surviving edge
// span (the lug lies outside the wall so nothing clips the rim corner box);
// the OCCT end closure at the lug junction — the fillet face is trimmed by
// the lug side plane x=±LX (small-torus u-span acos(LX/R_OUT)) and the tube
// cross-section tapers to zero over the last ~0.09 rad — removes ~41% of the
// full plane-trim deficit, so the unmodeled residue is bounded by that
// deficit: total tolerance 5e-3 + rimDelta print; lug via band integrals
// against the wall-arc antiderivative
// x√(R²−x²)/2+(R²/2)asin(x/R); tab fillet tolerance 1e-6 (clipped-model
// residual ~1.8e-8), total 5e-3.
{
  const PI = Math.PI;
  const R_BORE = 2.4, Z_BORE0 = 0.6, Z_BORE1 = 3.4;
  const R_RING = 4.0, Z_LEDGE = 0.3, Z_RING = 0.6;
  const R_OUT = 4.4, Z_TOP = 3.9, Z_PLATE0 = 3.4;
  const R_HOLE = 1.2, R_BOSS = 2.2, Z_BOSSTOP = 4.3;
  const RIM_RHO = 0.25;
  const CX = 0.8, CY = 1.1, TAB_H = 0.3, TAB_RHO = 0.15;
  const LX = 3.6, LY = 4.6, LUG_RHO = 0.4, LUG_Z0 = 3.2;
  // --- core: sharp profile revolved 2π (rim fillet is a real fillet op later)
  const prof: [number, number][] = [
    [R_BORE, Z_BORE0],
    [R_RING, Z_BORE0],
    [R_RING, Z_LEDGE],
    [R_OUT, Z_LEDGE],
    [R_OUT, Z_TOP],
    [R_BOSS, Z_TOP],
    [R_BOSS, Z_BOSSTOP],
    [R_HOLE, Z_BOSSTOP],
    [R_HOLE, Z_PLATE0],
    [R_BORE, Z_PLATE0],
  ];
  const coreRaw = kernel.revolve(
    kernel.makeFace(kernel.makeWire(prof.map((q, i) =>
      kernel.makeLineEdge(p(q[0], 0, q[1]), p(prof[(i + 1) % prof.length]![0], 0, prof[(i + 1) % prof.length]![1]))))),
    { point: p(0, 0, 0), direction: p(0, 0, 1) },
    PI * 2,
  );
  let core = kernel.getShapeType(coreRaw) === 'solid' ? coreRaw : kernel.getSubShapes(coreRaw, 'solid')[0]!;
  if (kernel.getShapeType(core) !== 'solid') throw new Error('pt10 core revolve did not give a solid');
  if (kernel.getVolume(core) < 0) core = kernel.reverseShape(core);
  const V_core = PI * (
    (R_OUT * R_OUT - R_BORE * R_BORE) * (Z_BORE1 - Z_BORE0) +
    (R_OUT * R_OUT - R_RING * R_RING) * (Z_RING - Z_LEDGE) +
    (R_OUT * R_OUT - R_HOLE * R_HOLE) * (Z_TOP - Z_PLATE0) +
    (R_BOSS * R_BOSS - R_HOLE * R_HOLE) * (Z_BOSSTOP - Z_TOP));
  if (Math.abs(kernel.getVolume(core) - V_core) > 1e-7) {
    throw new Error(`pt10 core volume ${kernel.getVolume(core)} != ${V_core}`);
  }
  // --- shared closed forms
  const F1 = (r: number): number => 0.5 * r * r * Math.acos(CX / r) - 0.5 * CX * Math.sqrt(r * r - CX * CX);
  const F2 = (r: number): number => 0.5 * r * r * Math.asin(CY / r) + 0.5 * CY * Math.sqrt(r * r - CY * CY);
  const A_tab = F1(R_OUT) - F1(R_RING) - (F2(R_OUT) - F2(R_RING));
  const dThetaTab = Math.acos(CX / R_OUT) - Math.asin(CY / R_OUT);
  const kOff = (1 / 6) / (1 - PI / 4);
  const filletRemoval = (dTheta: number, r2: number, rho: number): number =>
    dTheta * (rho * rho * (1 - PI / 4)) * ((r2 - rho) + kOff * rho);
  // tab fillet removal, chord-clipped exact model: at azimuth th the corner
  // box {r in [a0, R_OUT], z in [0, rho]} (a0 = R_OUT - rho) starts at
  // m(th) = max(a0, CX/cos th, CY/sin th) — the chord planes clip it near
  // both arc ends — and the removed r-moment is
  //   Sm(m) = ∫_m^R_OUT r·(rho − sqrt(rho²−(r−a0)²)) dr
  //          = rho(R_OUT²−m²)/2 − (Fd(rho) − Fd(m−a0)),
  //   Fd(u) = (rho³−(rho²−u²)^{3/2})/3 + a0·(u/2·sqrt(rho²−u²) + rho²/2·asin(u/rho)),
  // composited by Simpson over [asin(CY/R_OUT), asin(CY/a0)] and
  // [acos(CX/a0), acos(CX/R_OUT)] plus the constant middle Sm(a0).
  const a0 = R_OUT - TAB_RHO;
  const rhoT2 = TAB_RHO * TAB_RHO;
  const rhoT3 = rhoT2 * TAB_RHO;
  const Fd = (u: number): number => {
    const q = Math.max(0, rhoT2 - u * u);
    const g = Math.sqrt(q);
    return (rhoT3 - q * g) / 3 + a0 * (0.5 * u * g + 0.5 * rhoT2 * Math.asin(Math.min(1, u / TAB_RHO)));
  };
  const Sm = (m: number): number =>
    TAB_RHO * (R_OUT * R_OUT - m * m) / 2 - (Fd(TAB_RHO) - Fd(m - a0));
  const Sth = (th: number): number =>
    Sm(Math.min(R_OUT, Math.max(a0, Math.max(CX / Math.cos(th), CY / Math.sin(th)))));
  const simpson = (f: (x: number) => number, lo: number, hi: number, n: number): number => {
    const h = (hi - lo) / n;
    let s = f(lo) + f(hi);
    for (let i = 1; i < n; i++) s += (i % 2 === 1 ? 4 : 2) * f(lo + i * h);
    return s * h / 3;
  };
  const thB2 = Math.asin(CY / R_OUT), thA2 = Math.acos(CX / R_OUT);
  const thY = Math.asin(CY / a0), thX = Math.acos(CX / a0);
  const tabRemoval = simpson(Sth, thB2, thY, 256) + Sm(a0) * (thX - thY) +
    simpson(Sth, thX, thA2, 256);
  const wedgeDeficit = filletRemoval(dThetaTab, R_OUT, TAB_RHO) - tabRemoval;
  const expectTab = A_tab * TAB_H - tabRemoval;
  // --- 4 tabs: prism + bottom-outer-arc fillet (before the fuse)
  const signs: [number, number][] = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
  const tabs: number[] = [];
  let tabVolActual = 0;
  for (const [sx, sy] of signs) {
    const a1y = Math.sqrt(R_RING * R_RING - CX * CX);
    const a2y = Math.sqrt(R_OUT * R_OUT - CX * CX);
    const b2x = Math.sqrt(R_OUT * R_OUT - CY * CY);
    const b1x = Math.sqrt(R_RING * R_RING - CY * CY);
    const thA2 = Math.acos(CX / R_OUT), thB2 = Math.asin(CY / R_OUT);
    const thA1 = Math.acos(CX / R_RING), thB1 = Math.asin(CY / R_RING);
    const mir = (x: number, y: number) => p(sx * x, sy * y, 0);
    const arcMid = (r: number, th: number) => p(sx * r * Math.cos(th), sy * r * Math.sin(th), 0);
    const edges = [
      kernel.makeLineEdge(mir(CX, a1y), mir(CX, a2y)),
      kernel.makeArcEdge(mir(CX, a2y), arcMid(R_OUT, (thA2 + thB2) / 2), mir(b2x, CY)),
      kernel.makeLineEdge(mir(b2x, CY), mir(b1x, CY)),
      kernel.makeArcEdge(mir(b1x, CY), arcMid(R_RING, (thA1 + thB1) / 2), mir(CX, a1y)),
    ];
    let tab = kernel.extrude(kernel.makeFace(kernel.makeWire(edges)), 0, 0, TAB_H);
    if (kernel.getShapeType(tab) !== 'solid') throw new Error('pt10 tab extrude did not give a solid');
    if (kernel.getVolume(tab) < 0) tab = kernel.reverseShape(tab);
    if (Math.abs(kernel.getVolume(tab) - A_tab * TAB_H) > 1e-7) {
      throw new Error(`pt10 tab prism volume ${kernel.getVolume(tab)} != ${A_tab * TAB_H}`);
    }
    let tabEdge = -1;
    for (const e of kernel.getSubShapes(tab, 'edge')) {
      if (kernel.curveType(e) !== 'circle') continue;
      const cp = kernel.curveParameters(e);
      const q = kernel.curvePointAtParam(e, (cp.first + cp.last) / 2);
      if (Math.abs(q.z) > 1e-7) continue;
      if (Math.abs(Math.hypot(q.x, q.y) - R_OUT) > 1e-7) continue;
      tabEdge = e;
      break;
    }
    if (tabEdge < 0) throw new Error('pt10 tab bottom outer arc edge not found');
    let tabF = kernel.fillet(tab, [tabEdge], TAB_RHO);
    if (kernel.getShapeType(tabF) !== 'solid') throw new Error('pt10 tab fillet did not give a solid');
    if (kernel.getVolume(tabF) < 0) tabF = kernel.reverseShape(tabF);
    const tabVol = kernel.getVolume(tabF);
    // The clipped model is exact — measured residual 1.8e-8 (OCCT numeric
    // noise); 1e-6 leaves 50x margin.
    if (Math.abs(tabVol - expectTab) > 1e-6) {
      throw new Error(`pt10 tab fillet volume ${tabVol} != ${expectTab}`);
    }
    tabVolActual = tabVol;
    tabs.push(tabF);
  }
  // --- lug: wall-arc-bounded plan with corner rounds, front clears the apex
  const yw = Math.sqrt(R_OUT * R_OUT - LX * LX);
  const wallInt = LX * yw + R_OUT * R_OUT * Math.asin(LX / R_OUT);
  const LXF = LX - LUG_RHO;
  const A_lug = 2 * (LY * LXF + (LY - LUG_RHO) * LUG_RHO + PI * LUG_RHO * LUG_RHO / 4) - wallInt;
  const cm = Math.SQRT1_2 * LUG_RHO;
  const lugEdges = [
    kernel.makeLineEdge(p(LX, yw, LUG_Z0), p(LX, LY - LUG_RHO, LUG_Z0)),
    kernel.makeArcEdge(p(LX, LY - LUG_RHO, LUG_Z0), p(LXF + cm, LY - LUG_RHO + cm, LUG_Z0), p(LXF, LY, LUG_Z0)),
    kernel.makeLineEdge(p(LXF, LY, LUG_Z0), p(-LXF, LY, LUG_Z0)),
    kernel.makeArcEdge(p(-LXF, LY, LUG_Z0), p(-LXF - cm, LY - LUG_RHO + cm, LUG_Z0), p(-LX, LY - LUG_RHO, LUG_Z0)),
    kernel.makeLineEdge(p(-LX, LY - LUG_RHO, LUG_Z0), p(-LX, yw, LUG_Z0)),
    kernel.makeArcEdge(p(-LX, yw, LUG_Z0), p(0, R_OUT, LUG_Z0), p(LX, yw, LUG_Z0)),
  ];
  let lug = kernel.extrude(kernel.makeFace(kernel.makeWire(lugEdges)), 0, 0, Z_TOP - LUG_Z0);
  if (kernel.getShapeType(lug) !== 'solid') throw new Error('pt10 lug extrude did not give a solid');
  if (kernel.getVolume(lug) < 0) lug = kernel.reverseShape(lug);
  if (Math.abs(kernel.getVolume(lug) - A_lug * (Z_TOP - LUG_Z0)) > 1e-7) {
    throw new Error(`pt10 lug volume ${kernel.getVolume(lug)} != ${A_lug * (Z_TOP - LUG_Z0)}`);
  }
  // --- fuse everything, unify, then fillet the interrupted rim edge
  const fusedRaw = kernel.fuseAll([core, ...tabs, lug]);
  const fused = kernel.unifySameDomain(fusedRaw);
  let house = kernel.getShapeType(fused) === 'solid' ? fused : kernel.getSubShapes(fused, 'solid')[0]!;
  if (kernel.getShapeType(house) !== 'solid') throw new Error('pt10 fuse did not give a solid');
  if (kernel.getVolume(house) < 0) house = kernel.reverseShape(house);
  const volFused = kernel.getVolume(house);
  const V_fusedExpect = V_core + 4 * tabVolActual + A_lug * (Z_TOP - LUG_Z0);
  if (Math.abs(volFused - V_fusedExpect) > 1e-6) {
    throw new Error(`pt10 fused volume ${volFused} != touching-sum ${V_fusedExpect}`);
  }
  const rimEdges: number[] = [];
  for (const e of kernel.getSubShapes(house, 'edge')) {
    if (kernel.curveType(e) !== 'circle') continue;
    const cp = kernel.curveParameters(e);
    const q = kernel.curvePointAtParam(e, (cp.first + cp.last) / 2);
    if (Math.abs(q.z - Z_TOP) > 1e-7) continue;
    if (Math.abs(Math.hypot(q.x, q.y) - R_OUT) > 1e-7) continue;
    rimEdges.push(e);
  }
  if (rimEdges.length < 1) throw new Error('pt10 rim edge not found');
  let rimmed = kernel.fillet(house, rimEdges, RIM_RHO);
  if (kernel.getShapeType(rimmed) !== 'solid') throw new Error('pt10 rim fillet did not give a solid');
  if (kernel.getVolume(rimmed) < 0) rimmed = kernel.reverseShape(rimmed);
  const lugArcSpan = PI - 2 * Math.atan2(yw, LX);
  const rimRemoval = filletRemoval(2 * PI - lugArcSpan, R_OUT, RIM_RHO);
  const V_expect = V_core + 4 * expectTab + A_lug * (Z_TOP - LUG_Z0) - rimRemoval;
  const vol = kernel.getVolume(rimmed);
  const faceCount = kernel.getSubShapes(rimmed, 'face').length;
  const rimDelta = (volFused - vol) - rimRemoval;
  const tabDelta = tabVolActual - expectTab;
  console.log(`solid-pt10-housing.brp: vol=${vol} (closed-form ${V_expect}), fused=${volFused}, faces=${faceCount}, rimEdges=${rimEdges.length}, wedgeDeficit=${wedgeDeficit}, tabDelta=${tabDelta}, rimDelta=${rimDelta}`);
  for (const f of kernel.getSubShapes(rimmed, 'face')) {
    if (kernel.surfaceType(f) !== 'torus') continue;
    const uv = kernel.uvBounds(f);
    console.log(`  torus: area=${kernel.getSurfaceArea(f)}, com=${JSON.stringify(kernel.getSurfaceCenterOfMass(f))}, uv=[${uv.uMin},${uv.uMax}]x[${uv.vMin},${uv.vMax}]`);
  }
  // 5e-3: the unmodeled OCCT end-closures — the tab fillet corner residual
  // (tiny, printed as tabDelta) and the rim fillet's lug-junction closing
  // (~2.2e-3 of deficit, printed as rimDelta — the same ~1% shortfall the
  // real PT-10 tori faces show) — while every real construction error moves
  // the total by >=1e-2 (wrong rho ~9e-2, missing seam-split edge ~0.13);
  // the fused touching-sum check above already pins core+tabs+lug to 1e-6,
  // and kernel vol stays the ground truth downstream.
  if (Math.abs(vol - V_expect) > 5e-3) throw new Error(`pt10 housing volume ${vol} != ${V_expect}`);
  save(rimmed, 'solid-pt10-housing.brp');
}
