/**
 * P2-R2 — generate the no-solid face-tier test fixtures with the occt kernel
 * (plan `docs/plans/2026-11-14-p2r2-nosolid-face-shell-wire.md` §4.1).
 *
 * Every fixture is written as CASCADE Topology V1 text via `toBREP`, the same
 * format FreeCAD stores in FCStd `Shape` members, so `analyzePartFeatureBrp`
 * reads them exactly like a frozen corpus shape.
 *
 * Usage: npx tsx scripts/p2r2-generate-fixtures.ts
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';

const kernel = await initOcctWasm();
const outDir = 'test/fixtures/p2r2';
mkdirSync(outDir, { recursive: true });

const p = (x: number, y: number, z: number) => ({ x, y, z });

/** closed polygon wire from the given corner loop (last point implicit first) */
function polygonWire(pts: [number, number, number][]): number {
  const loop = [...pts, pts[0]!];
  const edges = loop.slice(0, -1).map((q, i) => kernel.makeLineEdge(p(q[0], q[1], q[2]), p(loop[i + 1]![0], loop[i + 1]![1], loop[i + 1]![2])));
  return kernel.makeWire(edges);
}

function save(handle: number, name: string): void {
  writeFileSync(`${outDir}/${name}`, kernel.toBREP(handle), 'utf8');
  console.log(`wrote ${name} (${kernel.getShapeType(handle)})`);
}

// face-square-hole.brp — planar face, outer 10×10 square + 4×4 square hole
// (the Man04/Woman02 single-face-with-hole shape class, line edges only).
{
  const outer = polygonWire([[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0]]);
  const hole = polygonWire([[3, 3, 0], [7, 3, 0], [7, 7, 0], [3, 7, 0]]);
  const face = kernel.makeFace(outer);
  save(kernel.addHolesInFace(face, [hole]), 'face-square-hole.brp');
}

// compound-face-hole.brp — a COMPOUND wrapping that single holed face (the
// literal census bucket `compound[f1]:plane`, Man04/Woman02).
{
  const outer = polygonWire([[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0]]);
  const hole = polygonWire([[3, 3, 0], [7, 3, 0], [7, 7, 0], [3, 7, 0]]);
  const face = kernel.addHolesInFace(kernel.makeFace(outer), [hole]);
  save(kernel.makeCompound([face]), 'compound-face-hole.brp');
}

// face-compound.brp — compound of TWO disjoint co-planar square faces (the
// multi-face face tier: one sketchOnPlane call, organise groups per face).
{
  const f1 = kernel.makeFace(polygonWire([[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0]]));
  const f2 = kernel.makeFace(polygonWire([[20, 0, 0], [30, 0, 0], [30, 10, 0], [20, 10, 0]]));
  save(kernel.makeCompound([f1, f2]), 'face-compound.brp');
}

// face-arc-edge.brp — planar face whose boundary is a FULL CIRCLE edge: the
// face tier refuses non-line curve identity (criterion 3), never tessellates.
{
  const circle = kernel.makeCircleEdge(p(5, 5, 0), p(0, 0, 1), 4);
  const wire = kernel.makeWire([circle]);
  save(kernel.makeFace(wire), 'face-arc-edge.brp');
}

// face-cylindrical.brp — a lone CYLINDER face (non-planar surface): the face
// tier's all-plane criterion refuses it.
{
  const circle = kernel.makeCircleEdge(p(0, 0, 0), p(0, 0, 1), 3);
  const solid = kernel.extrude(kernel.makeFace(kernel.makeWire([circle])), 0, 0, 10);
  const cylFace = kernel.getSubShapes(solid, 'face').find((f) => kernel.surfaceType(f) === 'cylinder');
  if (cylFace === undefined) throw new Error('no cylindrical face in extruded disc');
  save(cylFace, 'face-cylindrical.brp');
}

// shell-triangles.brp — SHELL of two sewn planar TRIANGLE faces (the Foot
// `shell:N:plane` tessellation signature: every face exactly 3 edges).
{
  const t1 = kernel.buildTriFace(p(0, 0, 0), p(10, 0, 0), p(0, 10, 0));
  const t2 = kernel.buildTriFace(p(10, 0, 0), p(10, 10, 0), p(0, 10, 0));
  save(kernel.sew([t1, t2], 1e-6), 'shell-triangles.brp');
}

// shell-analytic.brp — cylinder+plane shell (the Switching power supply
// `shell:cylinder+plane` Tier B bucket, deferred per plan O2).
{
  const circle = kernel.makeCircleEdge(p(0, 0, 0), p(0, 0, 1), 3);
  const solid = kernel.extrude(kernel.makeFace(kernel.makeWire([circle])), 0, 0, 10);
  const faces = kernel.getSubShapes(solid, 'face');
  const bottom = faces.find((f) => kernel.surfaceType(f) === 'plane');
  const side = faces.find((f) => kernel.surfaceType(f) === 'cylinder');
  if (bottom === undefined || side === undefined) throw new Error('missing cylinder/plane face');
  save(kernel.sew([bottom, side], 1e-6), 'shell-analytic.brp');
}

// wire-bspline.brp — open bspline wire (the `wire:bspline` Tier C bucket,
// soporte webcam / Batman shelf): explicit bspline-wire gap.
{
  const spline = kernel.makeBSplineEdge(
    [0, 0, 0, 5, 6, 0, 10, 0, 0], // poles (flat xyz)
    [1, 1, 1], // weights
    [0, 1], // knots
    [3, 3], // multiplicities (clamped degree-2, 3 poles)
    2, // degree
  );
  save(kernel.makeWire([spline]), 'wire-bspline.brp');
}
