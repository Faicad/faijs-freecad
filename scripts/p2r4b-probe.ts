/**
 * P2-R4 T-B1 probe — step-union: the 4-piece prism union for the
 * TO220_curved molded-package family (plan §3.3, recon in
 * scripts/p2r4b-recon*.ts).
 *
 * Recon verdict (2026-11-17): TO220_curved Cut002002 (13 faces,
 * vol=367.7514147) is NOT a drafted prism (Tier I best 362.78, cands=0 —
 * the shelf cut tools derived from slot-wall faces span the full x range
 * and eat the outer legs' fronts). The correct reading is a 4-piece union:
 *
 *   A = capPoly ∩ {z ≥ shelfLevel}   — extruded the full cap width (upper
 *       body; every x-dependent face lives strictly below the shelf)
 *   B = capPoly ∩ {y ≥ legLevel}     — extruded the full cap width (the
 *       material behind the middle-leg line; no x-dependence there)
 *   C/D = leg quads in (x,y) between slot-wall plane and cap plane, from
 *       the legline back edge to the chamfer-plane front edge, extruded
 *       z ∈ [zMin, shelfLevel]
 *   solid = A ∪ B ∪ C ∪ D — no draft/chamfer ops at all; the "chamfered
 *   look" is carried by the leg quads' slanted front edge.
 *
 * Derivation (all from the frozen solid, budgets are convert-time
 * refusals): oriented plane groups ≤24 / faces ≤96 / cap-poly edges ≤96;
 * per anti-parallel cap pair (u, d, k0): interior wall groups strictly
 * between the caps must number exactly 2 (anti-parallel); step faces =
 * plane faces ⟂ u whose u-extent stays within [wallLo, wallHi] must
 * number exactly 2 (the shelf + the legline — every other ⟂u face spans
 * the full width); both step faces clip the cap polygon on their material
 * side ({(q−c)·n ≤ 0}, Sutherland–Hodgman); exactly one oblique plane
 * group per leg side (chamfer, ⟂ the leg extrusion axis); the two
 * shelf/legline assignments are enumerated and decided by the
 * constructive gate, not by a heuristic.
 *
 * GATES (dual, both 1e-6 vol+COM rel):
 *   G1 — raw-kernel constructive rebuild (makeLineEdge/makeWire/makeFace
 *        → extrude → fuseAll) against the frozen solid;
 *   G2 — a REAL CadRuntime chain `cad.sketchOnPlane → cad.extrude ×4 →
 *        cad.union(p0,p1,p2,p3)` (the 4-arg variadic union is one of the
 *        plan's unverified ops — this probe is its first evidence).
 *
 * Usage:
 *   node node_modules/tsx/dist/cli.mjs scripts/p2r4b-probe.ts [--selftest] [--debug]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { unzipSync, strFromU8 } from 'fflate';
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';
import { parseDocumentXml } from '../src/document.js';
import { isOk } from '@faicad/faijs/api/result';
import { createRuntime } from '@faicad/faijs/cad-runtime/runtime';
import type { HostPorts } from '@faicad/faijs/cad-runtime/ports';
import { setSketchSolverInitFn } from '@faicad/faijs/sketch';
import { createNodePlanegcsSolver } from '@faicad/faijs/sketch/node';

setSketchSolverInitFn(createNodePlanegcsSolver);

interface V3 {
  x: number;
  y: number;
  z: number;
}
interface K {
  fromBREP(t: string): number;
  getShapeType(h: number): string;
  getSubShapes(h: number, t: string): number[];
  surfaceType(f: number): string;
  surfaceNormal(f: number, u: number, v: number): V3;
  uvBounds(f: number): { uMin: number; uMax: number; vMin: number; vMax: number };
  getSurfaceCenterOfMass(f: number): V3;
  getSurfaceArea(f: number): number;
  getVolume(h: number): number;
  getCenterOfMass(h: number): V3;
  curveType(e: number): string;
  curveParameters(e: number): { first: number; last: number };
  curvePointAtParam(e: number, t: number): V3;
  extrude(h: number, dx: number, dy: number, dz: number): number;
  fuseAll(shapes: number[]): number;
  makeLineEdge(a: V3, b: V3): number;
  makeWire(edges: number[]): number;
  makeFace(wire: number): number;
  translate(shape: number, dx: number, dy: number, dz: number): number;
  reverseShape(h: number): number;
}
const kernel = (await initOcctWasm()) as never as K;
const DEBUG = process.argv.includes('--debug');

const CANON: V3[] = [
  { x: 1, y: 0, z: 0 },
  { x: 0, y: 1, z: 0 },
  { x: 0, y: 0, z: 1 },
];
const sub = (a: V3, b: V3): V3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const dot = (a: V3, b: V3): number => a.x * b.x + a.y * b.y + a.z * b.z;
const mul = (a: V3, s: number): V3 => ({ x: a.x * s, y: a.y * s, z: a.z * s });
const add = (a: V3, b: V3): V3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
const cross = (a: V3, b: V3): V3 => ({
  x: a.y * b.z - a.z * b.y,
  y: a.z * b.x - a.x * b.z,
  z: a.x * b.y - a.y * b.x,
});
const unit = (a: V3): V3 | undefined => {
  const l = Math.sqrt(dot(a, a));
  return l > 1e-12 ? mul(a, 1 / l) : undefined;
};

function faceNormal(f: number): V3 | undefined {
  const uv = kernel.uvBounds(f);
  return unit(kernel.surfaceNormal(f, (uv.uMin + uv.uMax) / 2, (uv.vMin + uv.vMax) / 2));
}

/** min/max of dot(v, axis) over the face's edge samples (first/mid/last). */
function extentAlong(f: number, axis: V3): { min: number; max: number } {
  let lo = Infinity;
  let hi = -Infinity;
  for (const e of kernel.getSubShapes(f, 'edge')) {
    const { first, last } = kernel.curveParameters(e);
    for (const t of [first, (first + last) / 2, last]) {
      const q = kernel.curvePointAtParam(e, t);
      const s = dot(q, axis);
      if (s < lo) lo = s;
      if (s > hi) hi = s;
    }
  }
  return { min: lo, max: hi };
}

interface PlaneGroup {
  n: V3;
  ref: V3;
  faces: number[];
}

interface StepFace {
  f: number;
  n: V3;
  c: V3;
}

interface Piece {
  /** ordered 3D polygon vertices (closed implicitly, winding fixed for extrude) */
  verts: V3[];
  /** extrusion vector */
  dir: V3;
  /** emission sketch frame */
  origin: V3;
  normal: V3;
  xAxis: V3;
}

interface Fit {
  tag: string;
  pieces: Piece[];
  targetVol: number;
  targetCom: V3;
  meta: {
    u: V3;
    d: number;
    shelfLevel: number;
    legLevel: number;
    assignment: string;
  };
}

interface Miss {
  reason: string;
  details: string;
}

type DeriveResult = { fit: Fit; miss?: undefined } | { fit?: undefined; miss: Miss };

// ---- 2D helpers (Sutherland–Hodgman half-plane clip) --------------------------------

interface P2 {
  x: number;
  y: number;
}
const area2 = (poly: P2[]): number => {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    s += a.x * b.y - b.x * a.y;
  }
  return s / 2;
};
/** keep {(q−c)·n ≤ 0} (the face's material side). */
function clipHalfplane(poly: P2[], c: P2, n: P2): P2[] {
  const out: P2[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    const da = (a.x - c.x) * n.x + (a.y - c.y) * n.y;
    const db = (b.x - c.x) * n.x + (b.y - c.y) * n.y;
    if (da <= 1e-9) out.push(a);
    if (da <= 1e-9 !== (db <= 1e-9)) {
      const t = da / (da - db);
      out.push({ x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) });
    }
  }
  return out;
}
/** drop consecutive/closing duplicates (zero-length edges break makeWire). */
function dedupe(poly: P2[]): P2[] {
  const out: P2[] = [];
  for (const p of poly) {
    const last = out[out.length - 1];
    if (!last || Math.hypot(p.x - last.x, p.y - last.y) > 1e-9) out.push(p);
  }
  while (out.length > 1 && Math.hypot(out[0]!.x - out[out.length - 1]!.x, out[0]!.y - out[out.length - 1]!.y) <= 1e-9) {
    out.pop();
  }
  return out;
}
/** order the loop so the extruded face normal (frameN, right-hand) == wantN. */
function fixWinding(verts: V3[], frameE1: V3, frameE2: V3, wantN: V3): V3[] {
  const poly = verts.map((v) => ({ x: dot(v, frameE1), y: dot(v, frameE2) }));
  const s = area2(poly);
  const frameN = cross(frameE1, frameE2);
  if (s === 0) return verts;
  return s * dot(wantN, frameN) < 0 ? [...verts].reverse() : verts;
}

// ---- cap polygon (ordered vertex loop of a planar face, line edges only) -------------

function chainLoop(face: number): V3[] | undefined {
  const edges = kernel.getSubShapes(face, 'edge');
  if (edges.length === 0) return undefined;
  interface Seg {
    a: V3;
    b: V3;
  }
  const segs: Seg[] = [];
  for (const e of edges) {
    if (kernel.curveType(e) !== 'line') return undefined;
    const { first, last } = kernel.curveParameters(e);
    segs.push({ a: kernel.curvePointAtParam(e, first), b: kernel.curvePointAtParam(e, last) });
  }
  const near = (p: V3, q: V3): boolean => Math.abs(p.x - q.x) < 1e-6 && Math.abs(p.y - q.y) < 1e-6 && Math.abs(p.z - q.z) < 1e-6;
  const used = new Array<boolean>(segs.length).fill(false);
  used[0] = true;
  let cur = segs[0]!.b;
  const verts: V3[] = [segs[0]!.a, segs[0]!.b];
  for (let i = 1; i < segs.length; i++) {
    const j = segs.findIndex((s, idx) => !used[idx] && (near(s.a, cur) || near(s.b, cur)));
    if (j < 0) return undefined;
    used[j] = true;
    cur = near(segs[j]!.a, cur) ? segs[j]!.b : segs[j]!.a;
    verts.push(cur);
  }
  if (!near(cur, verts[0]!)) return undefined;
  verts.pop(); // closing vertex ≈ first
  return verts.length >= 3 ? verts : undefined;
}

// ---- raw-kernel piece construction ----------------------------------------------------

function extrudePolygon(verts: V3[], dir: V3): number | undefined {
  const n = verts.length;
  const edges: number[] = [];
  for (let i = 0; i < n; i++) {
    const e = kernel.makeLineEdge(verts[i]!, verts[(i + 1) % n]!);
    if (!Number.isFinite(e) || e <= 0) return undefined;
    edges.push(e);
  }
  const wire = kernel.makeWire(edges);
  if (!Number.isFinite(wire) || wire <= 0) return undefined;
  const face = kernel.makeFace(wire);
  if (!Number.isFinite(face) || face <= 0) return undefined;
  let s = kernel.extrude(face, dir.x, dir.y, dir.z);
  if (!Number.isFinite(s) || s <= 0) return undefined;
  if (kernel.getVolume(s) < 0) s = kernel.reverseShape(s);
  return s;
}

// ---- derivation ------------------------------------------------------------------------

function deriveStepUnion(solid: number, tag: string): DeriveResult {
  const targetVol = kernel.getVolume(solid);
  const tcom = kernel.getCenterOfMass(solid);
  const faces = kernel.getSubShapes(solid, 'face');
  if (faces.length > 96) return { miss: { reason: 'too-many-faces', details: `${faces.length}` } };

  const groups: PlaneGroup[] = [];
  for (const f of faces) {
    if (kernel.surfaceType(f) !== 'plane') continue;
    const n = faceNormal(f);
    if (!n) return { miss: { reason: 'degenerate-plane-normal', details: '-' } };
    const c = kernel.getSurfaceCenterOfMass(f);
    const g = groups.find((g) => dot(g.n, n) > 1 - 1e-9 && Math.abs(dot(sub(c, g.ref), g.n)) < 1e-7);
    if (g) g.faces.push(f);
    else groups.push({ n, ref: c, faces: [f] });
  }
  if (groups.length > 24) return { miss: { reason: 'too-many-planes', details: `${groups.length}` } };

  const attempts: string[] = [];
  for (const base of groups) {
    for (const far of groups) {
      if (far === base) continue;
      if (dot(base.n, far.n) > -1 + 1e-9) continue;
      const sgn = Math.sign(dot(sub(far.ref, base.ref), base.n)) || 1;
      const u = mul(base.n, sgn);
      const d = Math.abs(dot(sub(far.ref, base.ref), base.n));
      if (!(d > 1e-6)) continue;
      const k0 = dot(base.ref, u);
      const r = deriveForPair(solid, faces, groups, base, far, u, d, k0, targetVol, tcom, tag);
      if (r.fit) return r;
      attempts.push(`[u=(${u.x.toFixed(1)},${u.y.toFixed(1)},${u.z.toFixed(1)}) d=${d.toPrecision(5)}] ${r.miss!.reason}: ${r.miss!.details}`);
    }
  }
  return { miss: { reason: 'no-fit', details: attempts.join(' | ') || 'no-cap-pair' } };
}

function deriveForPair(
  solid: number,
  faces: number[],
  groups: PlaneGroup[],
  base: PlaneGroup,
  far: PlaneGroup,
  u: V3,
  d: number,
  k0: number,
  targetVol: number,
  tcom: V3,
  tag: string,
): DeriveResult {
  const axisU = CANON.find((a) => Math.abs(dot(a, u)) > 1 - 1e-9);
  if (!axisU) return { miss: { reason: 'cap-not-axis-aligned', details: '-' } };
  const e1 = CANON.find((a) => a !== axisU)!;
  const e2 = CANON.find((a) => a !== axisU && a !== e1)!;

  // interior wall groups (strictly between the caps, ⟂ caps)
  const walls = groups
    .filter((g) => g !== base && g !== far && Math.abs(dot(g.n, u)) > 1 - 1e-9)
    .map((g) => ({ g, s: dot(sub(g.ref, base.ref), u) }))
    .filter((w) => w.s > 1e-7 && w.s < d - 1e-7);
  if (walls.length !== 2) return { miss: { reason: 'walls-ne-2', details: `${walls.length}` } };
  const [wallNear, wallFar] = [...walls].sort((a, b) => a.s - b.s);
  if (dot(wallNear.g.n, wallFar.g.n) > -1 + 1e-9) {
    return { miss: { reason: 'walls-not-antiparallel', details: '-' } };
  }

  // cap polygon
  const capFace = [...base.faces].sort((a, b) => kernel.getSurfaceArea(b) - kernel.getSurfaceArea(a))[0]!;
  const loop = chainLoop(capFace);
  if (!loop) return { miss: { reason: 'cap-loop-broken', details: `edges=${kernel.getSubShapes(capFace, 'edge').length}` } };
  if (loop.length > 96) return { miss: { reason: 'cap-too-many-edges', details: `${loop.length}` } };
  const P = loop.map((v) => ({ x: dot(v, e1), y: dot(v, e2) }));
  if (DEBUG) {
    console.log(`    capPoly ${loop.length} verts area=${area2(P).toPrecision(8)} walls=[${wallNear.s.toPrecision(6)},${wallFar.s.toPrecision(6)}]`);
  }

  // step faces: ⟂u plane faces whose material-side clip of the cap polygon
  // is a proper strict cut. The shelf is ONE merged face (slot ceiling +
  // the thin strips over the legs' chamfer wedges — 8 edges, full cap
  // span), so an extent test cannot find it; but its plane strictly cuts
  // the cap polygon while every profile face (bottom/roofs/top/slope) is a
  // supporting plane whose clip is a noop.
  const stepFaces: StepFace[] = [];
  const clips: P2[][] = [];
  const fullArea = Math.abs(area2(P));
  for (const f of faces) {
    if (kernel.surfaceType(f) !== 'plane') continue;
    if (base.faces.includes(f) || far.faces.includes(f)) continue;
    const nf = faceNormal(f);
    if (!nf || Math.abs(dot(nf, u)) > 1e-9) continue;
    const c = kernel.getSurfaceCenterOfMass(f);
    const n2: P2 = { x: dot(nf, e1), y: dot(nf, e2) };
    const c2: P2 = { x: dot(c, e1), y: dot(c, e2) };
    const cl = dedupe(clipHalfplane(P, c2, n2));
    if (cl.length < 3) continue; // material side misses the polygon
    const a = Math.abs(area2(cl));
    if (a < 1e-12) continue; // degenerate touch — supporting plane
    if (a > fullArea - 1e-9) continue; // noop — supporting plane
    stepFaces.push({ f, n: nf, c });
    clips.push(cl);
  }
  if (stepFaces.length !== 2) return { miss: { reason: 'stepfaces-ne-2', details: `${stepFaces.length}` } };

  // chamfer candidates: oblique plane groups (neither ∥ nor ⟂ u)
  const oblique = groups.filter((g) => {
    const c = Math.abs(dot(g.n, u));
    return c > 1e-9 && c < 1 - 1e-9;
  });

  // enumerate the shelf/legline assignment — the constructive gate decides
  let last: Miss = { reason: 'no-assignment', details: '-' };
  for (const [shelf, legline] of [
    [stepFaces[0]!, stepFaces[1]!],
    [stepFaces[1]!, stepFaces[0]!],
  ]) {
    const r = buildAssignment(solid, groups, oblique, base, far, wallNear.g, wallFar.g, u, d, k0, axisU, e1, e2, shelf, legline, clips, targetVol, tcom, tag);
    if (r.fit) return r;
    last = r.miss!;
    if (DEBUG) console.log(`    assignment shelf=f${shelf.f}/leg=f${legline.f}: MISS ${last.reason} (${last.details})`);
  }
  return { miss: last };
}

function buildAssignment(
  solid: number,
  groups: PlaneGroup[],
  oblique: PlaneGroup[],
  base: PlaneGroup,
  far: PlaneGroup,
  wallNear: PlaneGroup,
  wallFar: PlaneGroup,
  u: V3,
  d: number,
  k0: number,
  axisU: V3,
  e1: V3,
  e2: V3,
  shelf: StepFace,
  legline: StepFace,
  clips: P2[][],
  targetVol: number,
  tcom: V3,
  tag: string,
): DeriveResult {
  const axisW = CANON.find((a) => Math.abs(dot(shelf.n, a)) > 1 - 1e-9);
  const axisL = CANON.find((a) => Math.abs(dot(legline.n, a)) > 1 - 1e-9);
  if (!axisW || !axisL || axisW === axisL) {
    return { miss: { reason: 'step-not-axis-aligned', details: '-' } };
  }
  const shelfLevel = dot(shelf.c, axisW);
  const legLevel = dot(legline.c, axisL);
  // global min along the leg extrusion axis (legs stand on the solid's bottom)
  let wMin = Infinity;
  for (const f of kernel.getSubShapes(solid, 'face')) {
    const ext = extentAlong(f, axisW);
    if (ext.min < wMin) wMin = ext.min;
  }
  if (!(shelfLevel > wMin + 1e-9)) return { miss: { reason: 'leg-degenerate', details: `shelf=${shelfLevel.toPrecision(6)} min=${wMin.toPrecision(6)}` } };

  const pieces: Piece[] = [];

  // A/B: clipped cap polygons extruded the full cap span
  for (const cl of clips) {
    let verts = cl.map((p) => add(mul(e1, p.x), add(mul(e2, p.y), mul(u, k0))));
    verts = fixWinding(verts, e1, e2, u);
    pieces.push({ verts, dir: mul(u, d), origin: mul(u, k0), normal: u, xAxis: e1 });
  }

  // legs: quad between wall/cap planes, legline back, chamfer front
  for (const side of [
    { wall: wallNear, cap: base },
    { wall: wallFar, cap: far },
  ]) {
    const wallX = dot(side.wall.ref, axisU);
    const capX = dot(side.cap.ref, axisU);
    const lo = Math.min(wallX, capX) - 1e-6;
    const hi = Math.max(wallX, capX) + 1e-6;
    const cands = oblique.filter((g) => {
      let extMin = Infinity;
      let extMax = -Infinity;
      for (const f of g.faces) {
        const ext = extentAlong(f, axisU);
        extMin = Math.min(extMin, ext.min);
        extMax = Math.max(extMax, ext.max);
      }
      return extMin >= lo && extMax <= hi;
    });
    if (cands.length !== 1) return { miss: { reason: 'chamfer-ne-1', details: `side=(${lo.toPrecision(4)},${hi.toPrecision(4)}) found=${cands.length}` } };
    const ch = cands[0]!;
    if (Math.abs(dot(ch.n, axisW)) > 1e-9) return { miss: { reason: 'chamfer-not-vertical', details: `|n·axisW|=${Math.abs(dot(ch.n, axisW)).toPrecision(4)}` } };
    const nL = dot(ch.n, axisL);
    if (Math.abs(nL) < 1e-9) return { miss: { reason: 'chamfer-flat', details: '-' } };
    const cU = dot(ch.ref, axisU);
    const cL = dot(ch.ref, axisL);
    const lAt = (x: number): number => cL - (dot(ch.n, axisU) / nL) * (x - cU);
    const lCap = lAt(capX);
    const lWall = lAt(wallX);
    // both corners must sit on the legline's void side
    const voidSide = (x: number, l: number): number => {
      const q = add(mul(axisU, x), add(mul(axisL, l), mul(axisW, dot(legline.c, axisW))));
      return dot(sub(q, legline.c), legline.n);
    };
    if (!(voidSide(capX, lCap) > 1e-9) || !(voidSide(wallX, lWall) > 1e-9)) {
      return { miss: { reason: 'leg-wrong-side', details: `lCap=${lCap.toPrecision(6)} lWall=${lWall.toPrecision(6)} leg=${legLevel.toPrecision(6)}` } };
    }
    let verts = [
      { x: wallX, y: legLevel },
      { x: capX, y: legLevel },
      { x: capX, y: lCap },
      { x: wallX, y: lWall },
    ].map((p) => add(mul(axisU, p.x), add(mul(axisL, p.y), mul(axisW, wMin))));
    verts = fixWinding(verts, axisU, axisL, axisW);
    pieces.push({ verts, dir: mul(axisW, shelfLevel - wMin), origin: mul(axisW, wMin), normal: axisW, xAxis: axisU });
  }

  if (pieces.length !== 4) return { miss: { reason: 'piece-count', details: `${pieces.length}` } };

  // G1: raw-kernel constructive rebuild
  const built: number[] = [];
  for (const pc of pieces) {
    const s = extrudePolygon(pc.verts, pc.dir);
    if (!s) return { miss: { reason: 'piece-extrude-failed', details: '-' } };
    built.push(s);
  }
  const fused = kernel.fuseAll(built);
  if (!Number.isFinite(fused) || fused <= 0) return { miss: { reason: 'fuse-failed', details: '-' } };
  const vol = kernel.getVolume(fused);
  const com = kernel.getCenterOfMass(fused);
  const volOk = Math.abs(vol - targetVol) <= 1e-6 * Math.max(1, Math.abs(targetVol));
  const comOk =
    Math.abs(com.x - tcom.x) <= 1e-6 * Math.max(1, Math.abs(tcom.x)) &&
    Math.abs(com.y - tcom.y) <= 1e-6 * Math.max(1, Math.abs(tcom.y)) &&
    Math.abs(com.z - tcom.z) <= 1e-6 * Math.max(1, Math.abs(tcom.z));
  if (!volOk) return { miss: { reason: 'vol-mismatch', details: `${vol.toPrecision(10)} vs ${targetVol.toPrecision(10)}` } };
  if (!comOk) return { miss: { reason: 'com-mismatch', details: `(${com.x.toPrecision(8)},${com.y.toPrecision(8)},${com.z.toPrecision(8)})` } };

  return {
    fit: {
      tag,
      pieces,
      targetVol,
      targetCom: tcom,
      meta: {
        u,
        d,
        shelfLevel,
        legLevel,
        assignment: `shelf=f${shelf.f}/leg=f${legline.f}`,
      },
    },
  };
}

// ---- G2: runtime emission rehearsal -----------------------------------------------------

const num = (v: number): string => JSON.stringify(v);

function emitG2(fit: Fit): string {
  const lines: string[] = [`// P2-R4 T-B1 step-union emit rehearsal — ${fit.tag}`];
  const partVars: string[] = [];
  fit.pieces.forEach((pc, i) => {
    const yAxis = cross(pc.normal, pc.xAxis);
    const pts = pc.verts.map((v) => {
      const o = sub(v, pc.origin);
      return { x: dot(o, pc.xAxis), y: dot(o, yAxis) };
    });
    const segments = pts
      .map((p, j) => {
        const q = pts[(j + 1) % pts.length]!;
        return `{ kind: 'line', x1: ${num(p.x)}, y1: ${num(p.y)}, x2: ${num(q.x)}, y2: ${num(q.y)} }`;
      })
      .join(', ');
    lines.push(
      `const f${i} = cad.sketchOnPlane({ contours: [{ segments: [${segments}] }], ` +
        `plane: { origin: [${num(pc.origin.x)}, ${num(pc.origin.y)}, ${num(pc.origin.z)}], ` +
        `normal: [${num(pc.normal.x)}, ${num(pc.normal.y)}, ${num(pc.normal.z)}], ` +
        `xAxis: [${num(pc.xAxis.x)}, ${num(pc.xAxis.y)}, ${num(pc.xAxis.z)}] } })`,
    );
    lines.push(`const p${i} = cad.extrude(f${i}, [${num(pc.dir.x)}, ${num(pc.dir.y)}, ${num(pc.dir.z)}])`);
    partVars.push(`p${i}`);
  });
  lines.push(`const part0 = cad.union(${partVars.join(', ')})`);
  return lines.join('\n');
}

interface ExecOutcome {
  failed?: string;
  vol?: number;
  com?: V3;
}

async function runSource(src: string): Promise<ExecOutcome> {
  const ports = { events: { emit: () => {} } } as HostPorts;
  const rt = createRuntime(ports, 'brep');
  const res = await rt.execute(src);
  if (res.failedAt) {
    return { failed: `execution failed at ${res.failedAt.callee}: ${res.failedAt.message}` };
  }
  const entry = res.brepSolids?.get('part0');
  if (!entry) {
    return { failed: `no brepSolids entry 'part0' (keys: ${[...(res.brepSolids?.keys() ?? [])].join(', ')})` };
  }
  const k = entry.kernel as never as K;
  const solid = entry.solid as never as number;
  return { vol: k.getVolume(solid), com: k.getCenterOfMass(solid) };
}

async function gateG2(fit: Fit): Promise<{ ok: boolean; detail: string }> {
  const src = emitG2(fit);
  const fileTag = fit.tag.replace(/[^A-Za-z0-9._-]+/g, '_');
  writeFileSync(`out/p2r4b-g2-${fileTag}.fai.js`, src, 'utf8');
  const r = await runSource(src);
  if (r.failed) return { ok: false, detail: r.failed };
  const t = fit.targetVol;
  const tc = fit.targetCom;
  const volOk = Math.abs(r.vol! - t) <= 1e-6 * Math.max(1, Math.abs(t));
  const comOk =
    Math.abs(r.com!.x - tc.x) <= 1e-6 * Math.max(1, Math.abs(tc.x)) &&
    Math.abs(r.com!.y - tc.y) <= 1e-6 * Math.max(1, Math.abs(tc.y)) &&
    Math.abs(r.com!.z - tc.z) <= 1e-6 * Math.max(1, Math.abs(tc.z));
  const detail = `vol=${r.vol!.toPrecision(12)} [${volOk ? 'PASS' : 'FAIL'}] com=(${r.com!.x.toPrecision(9)},${r.com!.y.toPrecision(9)},${r.com!.z.toPrecision(9)}) [${comOk ? 'PASS' : 'FAIL'}]`;
  return { ok: volOk && comOk, detail };
}

// ---- targets -----------------------------------------------------------------------------

interface Target {
  tag: string;
  file?: string;
  obj?: string;
  fixture?: string;
}

async function loadTarget(t: Target): Promise<number | undefined> {
  if (t.fixture) {
    const shape = kernel.fromBREP(readFileSync(t.fixture, 'utf8'));
    return kernel.getShapeType(shape) === 'solid' ? shape : kernel.getSubShapes(shape, 'solid')[0];
  }
  const zip = unzipSync(new Uint8Array(readFileSync(t.file!)));
  const parsed = await parseDocumentXml(strFromU8(zip['Document.xml']!));
  if (!isOk(parsed)) return undefined;
  const obj = parsed.value.objects.find((o) => o.name === t.obj);
  const shapeFile = obj?.properties.get('Shape')?.children[0]?.attributes['file'];
  if (!obj || !shapeFile || !zip[shapeFile]) return undefined;
  const shape = kernel.fromBREP(strFromU8(zip[shapeFile]!));
  return kernel.getShapeType(shape) === 'solid' ? shape : kernel.getSubShapes(shape, 'solid')[0];
}

async function main(): Promise<number> {
  const targets: Target[] = process.argv.includes('--selftest')
    ? [{ tag: 'solid-step-union', fixture: 'test/fixtures/p2r3/solid-step-union.brp' }]
    : [
        {
          tag: 'TO220_curved::Cut002002',
          file: 'C:/my/F-cad/FreeCAD-library/Electronics Parts/Semiconductors/TO220_curved.FCStd',
          obj: 'Cut002002',
        },
      ];

  let allOk = true;
  const fits: Fit[] = [];
  for (const t of targets) {
    console.log(`\n=== T-B1 step-union probe: ${t.tag} ===`);
    const solid = await loadTarget(t);
    if (!solid) {
      console.log('LOAD FAIL');
      allOk = false;
      continue;
    }
    const r = deriveStepUnion(solid, t.tag);
    if (!r.fit) {
      console.log(`G1 MISS — ${r.miss.reason}: ${r.miss.details}`);
      allOk = false;
      continue;
    }
    const fit = r.fit;
    console.log(
      `G1 PASS — vol=${fit.targetVol.toPrecision(12)} shelf=${fit.meta.shelfLevel.toPrecision(8)} leg=${fit.meta.legLevel.toPrecision(8)} ` +
        `${fit.meta.assignment} pieces=${fit.pieces.map((p) => p.verts.length).join('+')}`,
    );
    const g2 = await gateG2(fit);
    console.log(`G2 ${g2.ok ? 'PASS' : 'FAIL'} — ${g2.detail}`);
    if (!g2.ok) allOk = false;
    fits.push(fit);
  }
  if (fits.length > 0) {
    writeFileSync('out/p2r4b-fits.jsonl', fits.map((f) => JSON.stringify(f)).join('\n') + '\n', 'utf8');
    console.log(`wrote out/p2r4b-fits.jsonl (${fits.length} fits)`);
  }
  console.log(`\n=== T-B1 probe ${allOk ? 'PASS' : 'FAIL'} ===`);
  return allOk ? 0 : 1;
}

process.exit(await main());
