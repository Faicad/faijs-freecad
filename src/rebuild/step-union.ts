/**
 * P2-R4 T-B1 (plan `docs/plans/2026-11-15-p2r4-multiop-emit-chains.md` §3.3,
 * landing 2026-11-23) — step-union (4-piece prism union) analysis.
 *
 * G1+G2 (`scripts/p2r4b-probe.ts`, dual-gate PASS on both the real
 * TO220_curved Cut002002 and the `solid-step-union.brp` fixture) proved the
 * mechanism; this module is that probe's derivation walk, verbatim, wired as
 * the 6th solid tier of `analyzeSolidHandle` (prism → revolute →
 * pocket-prism → stacked → turned-nut → HERE). The tier only ever sees
 * shapes the first five tiers refused, so the census cannot drift; a miss
 * contributes no new verdict (the prism path's reason stays census-stable).
 *
 * Mechanism (emit chain: 4 × sketchOnPlane + extrude + variadic union, the
 * probe's G2-proven `cad.union(p0,p1,p2,p3)`): for each ordered
 * anti-parallel plane-group cap pair (u, d, k0), the interior wall groups
 * strictly between the caps must number exactly 2 (anti-parallel — the slot
 * walls); the largest cap face's line-edge loop (≤96 edges) is the cap
 * polygon; step faces are the ⟂u plane faces whose material-side
 * Sutherland–Hodgman clip ({(q−c)·n ≤ 0}) of the cap polygon is a proper
 * STRICT cut (non-degenerate, non-noop) — exactly 2 (the shelf + the
 * legline; every profile face is a supporting plane whose clip is a noop,
 * and the shelf's merged face spans the full cap width so an extent test
 * cannot find it); the two shelf/legline assignments are ENUMERATED and the
 * constructive gate decides, never a heuristic; each leg side gets exactly
 * one oblique plane group (the chamfer, ⟂ the leg extrusion axis) whose
 * axisU-extent stays within the wall/cap band, both of whose chamfer-line
 * corners must sit strictly on the legline's void side; the 4 pieces (2
 * clipped cap polygons extruded the full cap span + 2 leg quads extruded
 * z ∈ [wMin, shelfLevel]) are built raw-kernel and fused; volume + center
 * of mass must match the frozen solid at 1e-6 relative. The first version's
 * concave-polygon fixture was constructively REFUSED at `stepfaces-ne-2`
 * (a non-supporting cap edge makes the ridge/slope side faces extra strict
 * cutters) — the constructive gate is what makes a mis-judged shape
 * unshippable, never a heuristic.
 *
 * The HIT plan carries everything the emit rehearsal
 * (`src/rebuild/emit-rehearsal.ts` `rehearseStepUnion`) needs to prove the
 * runtime chain at convert time: per piece the sketch frame + closed 2D
 * polygon contour (the probe's emitG2 projection, full precision) + the
 * verified extrude vector. The family has NO selector (no chamfer/draft
 * tail — R4-2/R4-3/R4-8 do not apply); the rehearsal gates are
 * chain-executes + vol + COM.
 *
 * Budgets (convert-time refusals): faces ≤ 96, oriented plane groups ≤ 24,
 * cap-polygon edges ≤ 96, and a global 256 expensive-kernel-op budget
 * (piece extrudes + fuses) per solid.
 */
import type { AnalyticKernel, RebuildGap, Vec3 } from './brep-analytic.js';
import { lineSegment } from '../draft-draw.js';
import type { DraftContour, Point2 } from '../draft-draw.js';

/** Face-count refusal (the analysis reads every face; corpus cost determinism). */
const FACES_BUDGET = 96;
/** Oriented plane-group refusal (cap-pair enumeration cost determinism). */
const PLANE_GROUPS_BUDGET = 24;
/** Cap-polygon edge refusal (the chainLoop walk). */
const CAP_EDGES_BUDGET = 96;
/** Global budget on expensive kernel ops (piece extrudes + fuses). */
const OPS_BUDGET = 256;
/** Constructive verification tolerance (relative, vol + COM). */
const VOL_REL_TOL = 1e-6;

// ---- plan type (re-exported from brep-analytic.ts) ---------------------------------

/** One constructively verified union piece (L2 `rebuilt`). */
export interface StepUnionPiece {
  /** sketch frame (sketchOnPlane plane: the probe's emitG2 frame). */
  plane: { origin: Vec3; normal: Vec3; xAxis: Vec3 };
  /** the piece's closed all-line polygon contour, 2D in the frame. */
  contour: DraftContour;
  /** verified GLOBAL extrude vector. */
  dir: Vec3;
}

/** Rebuild plan for a verified step union — 4-piece prism union (L2 `rebuilt`). */
export interface StepUnionRebuild {
  tier: 'step-union';
  /** the 2 clipped-cap pieces (A/B) then the 2 leg pieces (near/far wall). */
  pieces: StepUnionPiece[];
  /** constructive gate targets (the emit rehearsal gates vol + COM at 1e-6). */
  targetVol: number;
  targetCom: Vec3;
}

// ---- internal vector space ({x,y,z} objects — the probe's own shape) ----------------

interface V3 {
  x: number;
  y: number;
  z: number;
}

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
const tuple = (v: V3): Vec3 => [v.x, v.y, v.z];

const CANON: V3[] = [
  { x: 1, y: 0, z: 0 },
  { x: 0, y: 1, z: 0 },
  { x: 0, y: 0, z: 1 },
];

// ---- 2D helpers (Sutherland–Hodgman half-plane clip — the probe, verbatim) ----------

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

// ---- kernel reads (the probe's own helpers, verbatim) -------------------------------

function faceNormal(kernel: AnalyticKernel, f: number): V3 | undefined {
  const uv = kernel.uvBounds(f);
  return unit(kernel.surfaceNormal(f, (uv.uMin + uv.uMax) / 2, (uv.vMin + uv.vMax) / 2));
}

/** min/max of dot(v, axis) over the face's edge samples (first/mid/last). */
function extentAlong(kernel: AnalyticKernel, f: number, axis: V3): { min: number; max: number } {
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

/** ordered vertex loop of a planar face, line edges only (the probe's
 * chainLoop — a closed n-edge loop yields exactly n vertices). */
function chainLoop(kernel: AnalyticKernel, face: number): V3[] | undefined {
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

// ---- the walk -----------------------------------------------------------------------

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

/** internal piece — ordered 3D polygon + extrusion + emission frame. */
interface Piece {
  verts: V3[];
  dir: V3;
  origin: V3;
  normal: V3;
  xAxis: V3;
}

// stage progress order (the best-progressed miss is reported)
const STAGE_PAIR = 1;
const STAGE_CAP = 2;
const STAGE_STEPFACES = 3;
const STAGE_ASSIGN = 4;
const STAGE_BUILD = 5;
const STAGE_VOL = 6;
const STAGE_COM = 7;

interface StageResult {
  stage: number;
  reason: string;
  details: string;
}

interface PairOutcome {
  stage: number;
  reason: string;
  details: string;
  plan?: StepUnionRebuild;
}

/**
 * One solid: try every ordered anti-parallel plane-group cap pair; each
 * attempt is a full constructive rebuild inside a checkpoint pair; the
 * FIRST candidate whose fused 4-piece union matches vol+COM at 1e-6 wins.
 * A miss is always an explicit `step-union:` reason — never a guess.
 */
export function analyzeStepUnionSolidHandle(kernel: AnalyticKernel, solid: number): StepUnionRebuild | RebuildGap {
  const targetVol = kernel.getVolume(solid);
  if (!Number.isFinite(targetVol) || targetVol <= 0) {
    return { tier: 'gap', reason: 'step-union:degenerate-volume' };
  }
  const tcom = kernel.getCenterOfMass(solid);
  const faces = kernel.getSubShapes(solid, 'face');
  if (faces.length > FACES_BUDGET) {
    return { tier: 'gap', reason: 'step-union:budget-faces' };
  }
  // oriented plane groups (the probe's grouping, verbatim)
  const groups: PlaneGroup[] = [];
  for (const f of faces) {
    if (kernel.surfaceType(f) !== 'plane') continue;
    const n = faceNormal(kernel, f);
    if (!n) return { tier: 'gap', reason: 'step-union:degenerate-plane-normal' };
    const c = kernel.getSurfaceCenterOfMass(f);
    const g = groups.find((g) => dot(g.n, n) > 1 - 1e-9 && Math.abs(dot(sub(c, g.ref), g.n)) < 1e-7);
    if (g) g.faces.push(f);
    else groups.push({ n, ref: c, faces: [f] });
  }
  if (groups.length > PLANE_GROUPS_BUDGET) {
    return { tier: 'gap', reason: 'step-union:budget-plane-groups' };
  }
  let best: StageResult | undefined;
  let ops = 0;
  const tick = (): void => {
    ops++;
    if (ops > OPS_BUDGET) throw new Error('ops-budget');
  };
  // ordered anti-parallel cap pairs — deterministic (group discovery order)
  for (const base of groups) {
    for (const far of groups) {
      if (far === base) continue;
      if (dot(base.n, far.n) > -1 + 1e-9) continue;
      const sgn = Math.sign(dot(sub(far.ref, base.ref), base.n)) || 1;
      const u = mul(base.n, sgn);
      const d = Math.abs(dot(sub(far.ref, base.ref), base.n));
      if (!(d > 1e-6)) continue;
      const k0 = dot(base.ref, u);
      const mark = kernel.checkpoint();
      let r: PairOutcome;
      try {
        r = deriveForPair(kernel, solid, faces, groups, base, far, u, d, k0, targetVol, tcom, tick);
      } catch {
        r = { stage: 0, reason: 'kernel-error', details: `u=(${u.x},${u.y},${u.z})` };
      } finally {
        kernel.releaseSince(mark);
      }
      if (r.plan !== undefined) return r.plan;
      if (!best || r.stage > best.stage) best = r;
      if (ops > OPS_BUDGET) {
        return { tier: 'gap', reason: 'step-union:ops-budget' };
      }
    }
  }
  return { tier: 'gap', reason: `step-union:${best?.reason ?? 'no-fit'}` };
}

function deriveForPair(
  kernel: AnalyticKernel,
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
  tick: () => void,
): PairOutcome {
  const axisU = CANON.find((a) => Math.abs(dot(a, u)) > 1 - 1e-9);
  if (!axisU) return { stage: STAGE_PAIR, reason: 'cap-not-axis-aligned', details: '-' };
  const e1 = CANON.find((a) => a !== axisU)!;
  const e2 = CANON.find((a) => a !== axisU && a !== e1)!;
  const axisKey = `u=(${u.x.toFixed(1)},${u.y.toFixed(1)},${u.z.toFixed(1)})`;

  // interior wall groups (strictly between the caps, ⟂ caps)
  const walls = groups
    .filter((g) => g !== base && g !== far && Math.abs(dot(g.n, u)) > 1 - 1e-9)
    .map((g) => ({ g, s: dot(sub(g.ref, base.ref), u) }))
    .filter((w) => w.s > 1e-7 && w.s < d - 1e-7);
  if (walls.length !== 2) {
    return { stage: STAGE_PAIR, reason: 'walls-ne-2', details: `${axisKey} walls=${walls.length}` };
  }
  const [wallNear, wallFar] = [...walls].sort((a, b) => a.s - b.s);
  if (dot(wallNear.g.n, wallFar.g.n) > -1 + 1e-9) {
    return { stage: STAGE_PAIR, reason: 'walls-not-antiparallel', details: axisKey };
  }

  // cap polygon — the largest face of the base cap group
  const capFace = [...base.faces].sort((a, b) => kernel.getSurfaceArea(b) - kernel.getSurfaceArea(a))[0]!;
  const loop = chainLoop(kernel, capFace);
  if (!loop) {
    return { stage: STAGE_CAP, reason: 'cap-loop-broken', details: `${axisKey} edges=${kernel.getSubShapes(capFace, 'edge').length}` };
  }
  if (loop.length > CAP_EDGES_BUDGET) {
    return { stage: STAGE_CAP, reason: 'cap-too-many-edges', details: `${axisKey} edges=${loop.length}` };
  }
  const P = loop.map((v) => ({ x: dot(v, e1), y: dot(v, e2) }));

  // step faces: ⟂u plane faces whose material-side clip of the cap polygon
  // is a proper strict cut (the probe's supporting-plane filter, verbatim —
  // the shelf's merged face spans the full cap width, so an extent test
  // cannot find it; its plane strictly cuts the cap polygon while every
  // profile face is a supporting plane whose clip is a noop).
  const stepFaces: StepFace[] = [];
  const clips: P2[][] = [];
  const fullArea = Math.abs(area2(P));
  for (const f of faces) {
    if (kernel.surfaceType(f) !== 'plane') continue;
    if (base.faces.includes(f) || far.faces.includes(f)) continue;
    const nf = faceNormal(kernel, f);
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
  if (stepFaces.length !== 2) {
    return { stage: STAGE_STEPFACES, reason: 'stepfaces-ne-2', details: `${axisKey} stepfaces=${stepFaces.length}` };
  }

  // chamfer candidates: oblique plane groups (neither ∥ nor ⟂ u)
  const oblique = groups.filter((g) => {
    const c = Math.abs(dot(g.n, u));
    return c > 1e-9 && c < 1 - 1e-9;
  });

  // enumerate the shelf/legline assignment — the constructive gate decides
  let last: PairOutcome = { stage: STAGE_ASSIGN, reason: 'no-assignment', details: axisKey };
  for (const [shelf, legline] of [
    [stepFaces[0]!, stepFaces[1]!],
    [stepFaces[1]!, stepFaces[0]!],
  ]) {
    const r = buildAssignment(kernel, solid, groups, oblique, base, far, wallNear.g, wallFar.g, u, d, k0, axisU, e1, e2, shelf, legline, clips, targetVol, tcom, tick);
    if (r.plan !== undefined) return r;
    last = r;
  }
  return last;
}

function buildAssignment(
  kernel: AnalyticKernel,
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
  tick: () => void,
): PairOutcome {
  const axisW = CANON.find((a) => Math.abs(dot(shelf.n, a)) > 1 - 1e-9);
  const axisL = CANON.find((a) => Math.abs(dot(legline.n, a)) > 1 - 1e-9);
  if (!axisW || !axisL || axisW === axisL) {
    return { stage: STAGE_ASSIGN, reason: 'step-not-axis-aligned', details: '-' };
  }
  const shelfLevel = dot(shelf.c, axisW);
  const legLevel = dot(legline.c, axisL);
  // global min along the leg extrusion axis (legs stand on the solid's bottom)
  let wMin = Infinity;
  for (const f of kernel.getSubShapes(solid, 'face')) {
    const ext = extentAlong(kernel, f, axisW);
    if (ext.min < wMin) wMin = ext.min;
  }
  if (!(shelfLevel > wMin + 1e-9)) {
    return {
      stage: STAGE_ASSIGN,
      reason: 'leg-degenerate',
      details: `shelf=${shelfLevel.toPrecision(6)} min=${wMin.toPrecision(6)}`,
    };
  }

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
        const ext = extentAlong(kernel, f, axisU);
        extMin = Math.min(extMin, ext.min);
        extMax = Math.max(extMax, ext.max);
      }
      return extMin >= lo && extMax <= hi;
    });
    if (cands.length !== 1) {
      return {
        stage: STAGE_ASSIGN,
        reason: 'chamfer-ne-1',
        details: `side=(${lo.toPrecision(4)},${hi.toPrecision(4)}) found=${cands.length}`,
      };
    }
    const ch = cands[0]!;
    if (Math.abs(dot(ch.n, axisW)) > 1e-9) {
      return {
        stage: STAGE_ASSIGN,
        reason: 'chamfer-not-vertical',
        details: `|n·axisW|=${Math.abs(dot(ch.n, axisW)).toPrecision(4)}`,
      };
    }
    const nL = dot(ch.n, axisL);
    if (Math.abs(nL) < 1e-9) {
      return { stage: STAGE_ASSIGN, reason: 'chamfer-flat', details: '-' };
    }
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
      return {
        stage: STAGE_ASSIGN,
        reason: 'leg-wrong-side',
        details: `lCap=${lCap.toPrecision(6)} lWall=${lWall.toPrecision(6)} leg=${legLevel.toPrecision(6)}`,
      };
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

  if (pieces.length !== 4) {
    return { stage: STAGE_ASSIGN, reason: 'piece-count', details: `${pieces.length}` };
  }

  // G1: raw-kernel constructive rebuild (the probe's extrudePolygon + fuseAll)
  const built: number[] = [];
  for (const pc of pieces) {
    tick();
    const s = extrudePolygon(kernel, pc.verts, pc.dir);
    if (!s) return { stage: STAGE_BUILD, reason: 'piece-extrude-failed', details: '-' };
    built.push(s);
  }
  tick();
  const fused = kernel.fuseAll(built);
  if (!Number.isFinite(fused) || fused <= 0) {
    return { stage: STAGE_BUILD, reason: 'fuse-failed', details: '-' };
  }
  const vol = kernel.getVolume(fused);
  const com = kernel.getCenterOfMass(fused);
  if (!(Number.isFinite(vol) && Math.abs(vol - targetVol) <= VOL_REL_TOL * Math.max(1, Math.abs(targetVol)))) {
    return {
      stage: STAGE_VOL,
      reason: 'vol-mismatch',
      details: `${vol.toPrecision(10)} vs ${targetVol.toPrecision(10)}`,
    };
  }
  const comOk =
    Math.abs(com.x - tcom.x) <= VOL_REL_TOL * Math.max(1, Math.abs(tcom.x)) &&
    Math.abs(com.y - tcom.y) <= VOL_REL_TOL * Math.max(1, Math.abs(tcom.y)) &&
    Math.abs(com.z - tcom.z) <= VOL_REL_TOL * Math.max(1, Math.abs(tcom.z));
  if (!comOk) {
    return {
      stage: STAGE_COM,
      reason: 'com-mismatch',
      details: `(${com.x.toPrecision(8)},${com.y.toPrecision(8)},${com.z.toPrecision(8)})`,
    };
  }

  // ---- HIT: serialize the plan (each piece's polygon in its own emission
  // frame — the probe's emitG2 projection, full precision) ----------------------
  return {
    stage: 8,
    reason: 'step-union',
    details: `shelf=${shelfLevel.toPrecision(8)} leg=${legLevel.toPrecision(8)}`,
    plan: {
      tier: 'step-union',
      pieces: pieces.map((pc) => {
        const yAxis = cross(pc.normal, pc.xAxis);
        const pts: Point2[] = pc.verts.map((v) => {
          const o = sub(v, pc.origin);
          return [dot(o, pc.xAxis), dot(o, yAxis)];
        });
        const segments = pts.map((p, j) => lineSegment(p, pts[(j + 1) % pts.length]!));
        return {
          plane: { origin: tuple(pc.origin), normal: tuple(pc.normal), xAxis: tuple(pc.xAxis) },
          contour: { segments, closed: true },
          dir: tuple(pc.dir),
        };
      }),
      targetVol,
      targetCom: tuple(tcom),
    },
  };
}

/** the probe's extrudePolygon, verbatim — ring wire → face → extrude, with
 * the negative-volume reverseShape fallback (makeFace accepts any winding). */
function extrudePolygon(kernel: AnalyticKernel, verts: V3[], dir: V3): number | undefined {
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
