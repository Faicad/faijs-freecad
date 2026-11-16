/**
 * P2-R4 T-A (plan `docs/plans/2026-11-15-p2r4-multiop-emit-chains.md` §3.1,
 * landed 2026-11-16) — stacked-section chamfered-prism analysis.
 *
 * G1 (`scripts/p2r4a-probe.ts`) proved the mechanism on the raw kernel;
 * this module is that probe's walk, verbatim, wired as the 4th solid tier
 * of `analyzeSolidHandle` (prism → revolute → pocket-prism → HERE). The
 * tier only ever sees shapes the first three tiers refused, so the census
 * cannot drift; a miss contributes no new verdict (the prism path's reason
 * stays census-stable, exactly like the revolute/pocket attempts).
 *
 * Mechanism (emit chain: sketch/profile + extrude + union + chamfer):
 * anti-parallel plane-group pairs give candidate axes; cap-parallel plane
 * groups give the levels; consecutive levels form the slabs; each slab is
 * rebuilt from a section of the frozen target at sPer (loops chained,
 * material/cavity split by a near-boundary majority vote, face + holes),
 * translated to l0 and extruded; the stack is fused and unified; the
 * stack's edges at the levels are matched against the target's 45-degree
 * chamfer planes (tilted plane groups with level-range check, per-wall
 * 45-degree cross-check, quadrant convexity probe) and against the
 * target's cone bands (countersinks); per-slab cores [l0+wBottom,
 * l1-wTop] iterate sPer to a fixed point (<= 4 rounds); stability
 * re-sections at core 0.25/0.75 and compares loop+edge signatures; the
 * surviving matches are grouped by width (largest first) and chamfered
 * with geometric handle re-derivation; the result is verified
 * constructively (volume + center of mass vs the frozen solid at 1e-6
 * relative tolerance). A miss is always an explicit reason — never a
 * guess.
 *
 * The HIT plan carries everything the emit rehearsal
 * (`src/rebuild/emit-rehearsal.ts`) needs to prove the runtime chain at
 * convert time: per-slab sketch frames + contours (ALL section loops —
 * faijs' organiseBlueprints re-derives the nesting this walk proved) and
 * per-width-group chamfer edge SPECS (geometry, never ordinals — R4-2).
 * The rehearsal synthesizes and EXACT-SET-proves one selector per group
 * (R4-3) and fills `group.selector`; only a rehearsal-proven plan emits.
 *
 * Budgets (convert-time refusals): faces <= 96, plane groups <= 24,
 * axes <= 16, levels <= 8, slabs <= 8, section edges <= 96, holes <= 8,
 * width groups <= 8, <= 32 edges per group, chain depth <= 32, and a
 * global 2048 expensive-kernel-op budget (corpus-wide cost determinism —
 * the probe only ever ran 9 targets; the landed tier runs every
 * triple-refused solid in the corpus).
 */
import type { AnalyticKernel, RebuildGap, Vec3 } from './brep-analytic.js';
import {
  arcSegment,
  lineSegment,
  type DraftContour,
  type DraftSegment,
  type Point2,
} from '../draft-draw.js';

/** Global budget on expensive kernel ops (booleans/sections/constructions). */
const OPS_BUDGET = 2048;
/** Contour chaining tolerance (3D, the G2 emit-rehearsal's CHAIN_TOL). */
const CHAIN_TOL = 1e-6;

// ---- plan types (re-exported from brep-analytic.ts) --------------------------------

/** One chamfered stack edge of one width group, as geometric truth. */
export interface StackedChamferEdgeSpec {
  kind: 'line' | 'circle';
  /** the level (height along u) the edge sits at (audit; selector drives emission). */
  level: number;
  /** chamfer side: +1 toward higher u, −1 lower (audit; selector drives emission). */
  side: 1 | -1;
  /** line: first endpoint of the FULL edge span; circle: the circle center. */
  a: Vec3;
  /** line: last endpoint of the FULL edge span; circle: the circle center. */
  b: Vec3;
  /** line: unit direction; circle: zero. */
  dir: Vec3;
  /** circle: center (== a); line: edge midpoint. */
  center: Vec3;
  /** circle: radius; line: 0. */
  radius: number;
}

/** All edges of one chamfer width — one `cad.chamfer` call, chamfer order. */
export interface StackedChamferGroup {
  /** the group's common equal-chamfer width (constructively verified). */
  width: number;
  /** the group's chamfer edge specs (<= 32 per budget). */
  specs: StackedChamferEdgeSpec[];
  /**
   * The rehearsal-proven selector string (`''` until the convert-time
   * emit rehearsal fills it; R4-2 forbids ordinals, R4-3 requires the
   * exact-set proof). A group without a proven selector never emits.
   */
  selector: string;
}

/** One slab of the stack: a sketch + extrude pair. */
export interface StackedChamferSlab {
  /** sketch plane frame: origin = u·l0, normal = u, xAxis per planeFrame. */
  plane: { origin: Vec3; normal: Vec3; xAxis: Vec3 };
  /** ALL section loops (material outer + cavities), loop order — faijs'
   * `organiseBlueprints` re-derives the nesting this walk verified. */
  contours: DraftContour[];
  /** verified GLOBAL extrude vector (length == l1 − l0). */
  dir: Vec3;
}

/** Rebuild plan for a verified stacked-section chamfered prism (L2 `rebuilt`). */
export interface StackedChamferPrismRebuild {
  tier: 'stacked-chamfer-prism';
  /** the verified stack axis (unit). */
  u: Vec3;
  /** the cap-plane levels (audit; slabs/groups carry the emission data). */
  levels: number[];
  /** one sketch + extrude per slab (<= 8), level order. */
  slabs: StackedChamferSlab[];
  /** chamfer width groups, largest width first, chamfer order (<= 8). */
  groups: StackedChamferGroup[];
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
const len = (a: V3): number => Math.sqrt(dot(a, a));
const mul = (a: V3, s: number): V3 => ({ x: a.x * s, y: a.y * s, z: a.z * s });
const add = (a: V3, b: V3): V3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
const unit = (a: V3): V3 | undefined => {
  const l = len(a);
  return l > 1e-12 ? mul(a, 1 / l) : undefined;
};
const cross = (a: V3, b: V3): V3 => ({
  x: a.y * b.z - a.z * b.y,
  y: a.z * b.x - a.x * b.z,
  z: a.x * b.y - a.y * b.x,
});
const nearV3 = (p: V3, q: V3): boolean => len(sub(p, q)) < CHAIN_TOL;
const toVec3 = (p: V3): Vec3 => [p.x, p.y, p.z];

/** circumcircle — cross(v, n) center form (fixture-verified). */
function circumcircle(a: V3, b: V3, c: V3): { center: V3; radius: number } | undefined {
  const ab = sub(b, a);
  const ac = sub(c, a);
  const n = cross(ab, ac);
  const nn = dot(n, n);
  if (nn < 1e-18) return undefined;
  const v = sub(mul(ac, dot(ab, ab)), mul(ab, dot(ac, ac)));
  const center = add(a, mul(cross(v, n), 1 / (2 * nn)));
  return { center, radius: len(sub(center, a)) };
}

/**
 * Deterministic in-plane frame of u (the G2 emit-rehearsal's own
 * construction, kept identical so the analysis plan and the rehearsal
 * source agree): the world axis of least |dot| with u, Gram–Schmidt
 * orthonormalized against u; yAxis = u × xAxis.
 */
function planeFrame(u: V3): { xAxis: V3; yAxis: V3 } {
  const axes: V3[] = [
    { x: 1, y: 0, z: 0 },
    { x: 0, y: 1, z: 0 },
    { x: 0, y: 0, z: 1 },
  ];
  let best = axes[0]!;
  let bestD = Infinity;
  for (const e of axes) {
    const d = Math.abs(dot(e, u));
    if (d < bestD) {
      bestD = d;
      best = e;
    }
  }
  const pr = sub(best, mul(u, dot(best, u)));
  const xAxis = mul(pr, 1 / len(pr));
  return { xAxis, yAxis: cross(u, xAxis) };
}

// ---- section machinery (probe verbatim) ---------------------------------------------

interface EGeom {
  h: number;
  kind: 'line' | 'circle';
  /** line: first endpoint; circle: true first endpoint (first param). */
  a: V3;
  /** line: last endpoint; circle: true last endpoint (last param). */
  b: V3;
  /** circle: on-circle point at first + T/3 (probe/classification). */
  pt?: V3;
  center?: V3;
  radius?: number;
  closed: boolean;
}

/** thirds-sampled circumcircle of a circular edge (works for full circles). */
function circleGeom(kernel: AnalyticKernel, e: number): { center: V3; radius: number; a: V3; b: V3; pt: V3 } | undefined {
  const { first, last } = kernel.curveParameters(e);
  const T = last - first;
  const a = kernel.curvePointAtParam(e, first);
  const p1 = kernel.curvePointAtParam(e, first + T / 3);
  const p2 = kernel.curvePointAtParam(e, first + (2 * T) / 3);
  const b = kernel.curvePointAtParam(e, last);
  const g = circumcircle(a, p1, p2);
  if (!g) return undefined;
  return { center: g.center, radius: g.radius, a, b, pt: p1 };
}

function sectionEdges(
  kernel: AnalyticKernel,
  solid: number,
  s: number,
  u: V3,
  ops: { n: number },
): { edges: EGeom[]; other: number } {
  const sec = kernel.sectionPlane(solid, mul(u, s), u);
  ops.n++;
  const out: EGeom[] = [];
  let other = 0;
  for (const h of kernel.getSubShapes(sec, 'edge')) {
    const kind = kernel.curveType(h);
    if (kind !== 'line' && kind !== 'circle') {
      other++;
      continue;
    }
    if (kind === 'line') {
      const { first, last } = kernel.curveParameters(h);
      const a = kernel.curvePointAtParam(h, first);
      const b = kernel.curvePointAtParam(h, last);
      if (len(sub(a, b)) < 1e-9) continue;
      out.push({ h, kind, a, b, closed: false });
    } else {
      const g = circleGeom(kernel, h);
      if (!g || g.radius < 1e-6) {
        other++;
        continue;
      }
      out.push({
        h,
        kind,
        a: g.a,
        b: g.b,
        pt: g.pt,
        center: g.center,
        radius: g.radius,
        closed: len(sub(g.a, g.b)) < 1e-9,
      });
    }
  }
  return { edges: out, other };
}

function chainLoops(edges: EGeom[]): EGeom[][] {
  const n = edges.length;
  const used = new Array<boolean>(n).fill(false);
  const loops: EGeom[][] = [];
  const near = (p: V3, q: V3): boolean => len(sub(p, q)) < 1e-7;
  for (let i = 0; i < n; i++) {
    if (used[i]) continue;
    used[i] = true;
    const comp = [edges[i]!];
    if (!(edges[i]!.kind === 'circle' && edges[i]!.closed)) {
      let grew = true;
      while (grew) {
        grew = false;
        for (let j = 0; j < n; j++) {
          if (used[j]) continue;
          const e = edges[j]!;
          const touches = comp.some((m) => near(m.a, e.a) || near(m.a, e.b) || near(m.b, e.a) || near(m.b, e.b));
          if (touches) {
            used[j] = true;
            comp.push(e);
            grew = true;
          }
        }
      }
    }
    loops.push(comp);
  }
  return loops;
}

/** closed: every endpoint cluster of the loop has degree exactly 2. */
function loopClosed(loop: EGeom[]): boolean {
  const pts: V3[] = [];
  for (const e of loop) pts.push(e.a, e.b);
  const used = new Array<boolean>(pts.length).fill(false);
  for (let i = 0; i < pts.length; i++) {
    if (used[i]) continue;
    let deg = 0;
    for (let j = i; j < pts.length; j++) {
      if (used[j]) continue;
      if (len(sub(pts[i]!, pts[j]!)) < 1e-7) {
        used[j] = true;
        deg++;
      }
    }
    if (deg !== 2) return false;
  }
  return true;
}

/**
 * Material classification by near-boundary majority vote (disk-COM is
 * wrong: a hex plate COM can fall inside the hole). Per edge: offset the
 * midpoint both ways in-plane perpendicular to the edge, pick the side
 * inside the loop's own face, then test the solid at that point.
 */
function classifyLoop(kernel: AnalyticKernel, loop: EGeom[], face: number, solid: number, u: V3): boolean {
  const area = kernel.getSurfaceArea(face);
  const eps = Math.max(1e-6, 0.001 * Math.sqrt(Math.max(area, 0)));
  let pro = 0;
  let contra = 0;
  for (const e of loop) {
    let perp: V3 | undefined;
    let m: V3;
    if (e.kind === 'line') {
      const d = unit(sub(e.b, e.a));
      if (!d) continue;
      m = mul(add(e.a, e.b), 0.5);
      perp = unit(cross(u, d));
    } else {
      m = e.pt!;
      perp = unit(sub(m, e.center!));
    }
    if (!perp) continue;
    const pPlus = add(m, mul(perp, eps));
    const pMinus = sub(m, mul(perp, eps));
    const inPlus = kernel.containsPoint(face, pPlus);
    const inMinus = kernel.containsPoint(face, pMinus);
    if (inPlus === inMinus) continue;
    const pin = inPlus ? pPlus : pMinus;
    if (kernel.containsPoint(solid, pin)) pro++;
    else contra++;
  }
  return pro > contra;
}

interface SecLoop {
  edges: EGeom[];
  wire: number;
  face: number;
  material: boolean;
  area: number;
  com: V3;
}

interface SectionProfile {
  loops: SecLoop[];
  error?: string;
}

function sectionProfile(
  kernel: AnalyticKernel,
  solid: number,
  s: number,
  u: V3,
  ops: { n: number },
): SectionProfile {
  const { edges, other } = sectionEdges(kernel, solid, s, u, ops);
  if (other > 0) return { loops: [], error: 'section-nonanalytic' };
  if (edges.length === 0) return { loops: [], error: 'section-empty' };
  if (edges.length > 96) return { loops: [], error: 'too-many-section-edges' };
  const comps = chainLoops(edges);
  const loops: SecLoop[] = [];
  for (const comp of comps) {
    if (!loopClosed(comp)) return { loops: [], error: 'chain-open' };
    let wire: number;
    let face: number;
    try {
      wire = kernel.makeWire(comp.map((e) => e.h));
      ops.n++;
      face = kernel.makeFace(wire);
      ops.n++;
    } catch {
      return { loops: [], error: 'face-failed' };
    }
    if (!Number.isFinite(face) || face <= 0) return { loops: [], error: 'face-failed' };
    loops.push({
      edges: comp,
      wire,
      face,
      material: classifyLoop(kernel, comp, face, solid, u),
      area: kernel.getSurfaceArea(face),
      com: kernel.getSurfaceCenterOfMass(face),
    });
  }
  return { loops };
}

const proj = (p: V3, u: V3): V3 => sub(p, mul(u, dot(p, u)));

interface EdgeSig {
  kind: 'line' | 'circle';
  len: number;
  px: number;
  py: number;
  pz: number;
  r: number;
}

function edgeSig(e: EGeom, u: V3): EdgeSig {
  if (e.kind === 'line') {
    const m = proj(mul(add(e.a, e.b), 0.5), u);
    return { kind: 'line', len: len(sub(e.a, e.b)), px: m.x, py: m.y, pz: m.z, r: 0 };
  }
  const c = proj(e.center!, u);
  return { kind: 'circle', len: 0, px: c.x, py: c.y, pz: c.z, r: e.radius! };
}

function edgeSigMatch(a: EdgeSig, b: EdgeSig): boolean {
  return (
    a.kind === b.kind &&
    Math.abs(a.len - b.len) <= 1e-6 &&
    Math.abs(a.px - b.px) <= 1e-6 &&
    Math.abs(a.py - b.py) <= 1e-6 &&
    Math.abs(a.pz - b.pz) <= 1e-6 &&
    Math.abs(a.r - b.r) <= 1e-6
  );
}

function edgeSigsAgree(A: EGeom[], B: EGeom[], u: V3): boolean {
  if (A.length !== B.length) return false;
  const rest = B.map((e) => edgeSig(e, u));
  for (const e of A) {
    const sa = edgeSig(e, u);
    const idx = rest.findIndex((sb) => edgeSigMatch(sa, sb));
    if (idx < 0) return false;
    rest.splice(idx, 1);
  }
  return true;
}

/** two section profiles of one slab must agree: loop sigs + edge sigs. */
function profilesAgree(a: SectionProfile, b: SectionProfile, u: V3): boolean {
  if (a.error || b.error) return false;
  for (const mat of [true, false]) {
    const X = a.loops.filter((l) => l.material === mat);
    const Y = b.loops.filter((l) => l.material === mat);
    if (X.length !== Y.length) return false;
    const rest = [...Y];
    for (const x of X) {
      const ca = proj(x.com, u);
      const idx = rest.findIndex((y) => {
        const cb = proj(y.com, u);
        return (
          Math.abs(x.area - y.area) <= 1e-6 * Math.max(1, x.area) &&
          Math.abs(ca.x - cb.x) <= 1e-6 &&
          Math.abs(ca.y - cb.y) <= 1e-6 &&
          Math.abs(ca.z - cb.z) <= 1e-6 &&
          x.edges.length === y.edges.length
        );
      });
      if (idx < 0) return false;
      if (!edgeSigsAgree(x.edges, rest[idx]!.edges, u)) return false;
      rest.splice(idx, 1);
    }
  }
  return true;
}

/** closest point to base on the line {dot(p,n1)=k1} intersect {dot(p,n2)=k2}; undefined if near-parallel. */
function planesLinePoint(base: V3, n1: V3, k1: number, n2: V3, k2: number): V3 | undefined {
  const c = dot(n1, n2);
  if (Math.abs(c) > 1 - 1e-9) return undefined;
  const d1 = k1 - dot(base, n1);
  const d2 = k2 - dot(base, n2);
  const det = 1 - c * c;
  const a = (d1 - c * d2) / det;
  const b = (d2 - c * d1) / det;
  return add(add(base, mul(n1, a)), mul(n2, b));
}

interface PlaneGroup {
  n: V3;
  ref: V3;
  faces: number[];
}

function faceNormal(kernel: AnalyticKernel, f: number): V3 | undefined {
  const uv = kernel.uvBounds(f);
  return unit(kernel.surfaceNormal(f, (uv.uMin + uv.uMax) / 2, (uv.vMin + uv.vMax) / 2));
}

/** [minH, maxH] of a group's faces' edge sample points along u. */
function groupHeightRange(kernel: AnalyticKernel, g: PlaneGroup, u: V3): { minH: number; maxH: number } {
  let minH = Infinity;
  let maxH = -Infinity;
  for (const f of g.faces) {
    for (const e of kernel.getSubShapes(f, 'edge')) {
      const { first, last } = kernel.curveParameters(e);
      for (const t of [first, (first + last) / 2, last]) {
        const h = dot(kernel.curvePointAtParam(e, t), u);
        if (h < minH) minH = h;
        if (h > maxH) maxH = h;
      }
    }
  }
  return { minH, maxH };
}

// ---- cone bands (probe verbatim) ----------------------------------------------------

interface ConeCircle {
  h: number;
  center: V3;
  radius: number;
}

interface ConeBand {
  circles: [ConeCircle, ConeCircle]; // sorted by height
  key: string; // geometric identity (subshape ids are per-call, never compare)
}

function coneCircleKey(c: ConeCircle): string {
  return `${c.h.toPrecision(9)}|${c.center.x.toPrecision(9)},${c.center.y.toPrecision(9)},${c.center.z.toPrecision(9)}|${c.radius.toPrecision(9)}`;
}

/** distinct horizontal (u-plane) circle edges of one face. */
function faceCircles(kernel: AnalyticKernel, f: number, u: V3): ConeCircle[] {
  const circles: ConeCircle[] = [];
  for (const e of kernel.getSubShapes(f, 'edge')) {
    if (kernel.curveType(e) !== 'circle') continue;
    const g = circleGeom(kernel, e);
    if (!g || g.radius < 1e-6) continue;
    const ha = dot(g.a, u);
    const hm = dot(g.pt, u);
    const hb = dot(g.b, u);
    if (Math.abs(ha - hm) > 1e-7 || Math.abs(hb - hm) > 1e-7) continue;
    const cc: ConeCircle = { h: hm, center: g.center, radius: g.radius };
    if (
      !circles.some(
        (c) =>
          Math.abs(c.h - cc.h) < 1e-7 &&
          len(sub(c.center, cc.center)) < 1e-7 &&
          Math.abs(c.radius - cc.radius) < 1e-7,
      )
    ) {
      circles.push(cc);
    }
  }
  return circles;
}

/**
 * u-aligned cone faces give bands; each face must carry exactly 2 distinct
 * horizontal circles; seam-split patches merge via band dedupe.
 */
function coneBands(kernel: AnalyticKernel, solid: number, u: V3): ConeBand[] {
  const byKey = new Map<string, ConeBand>();
  for (const f of kernel.getSubShapes(solid, 'face')) {
    if (kernel.surfaceType(f) !== 'cone') continue;
    const circles = faceCircles(kernel, f, u);
    if (circles.length !== 2) continue;
    circles.sort((x, y) => x.h - y.h);
    const key = circles.map(coneCircleKey).join('||');
    if (!byKey.has(key)) byKey.set(key, { circles: [circles[0]!, circles[1]!], key });
  }
  return [...byKey.values()];
}

/** slab solid from one section profile (exactly 1 material loop, <= 8 holes). */
function buildSlab(
  kernel: AnalyticKernel,
  profile: SectionProfile,
  l0: number,
  l1: number,
  s: number,
  u: V3,
  ops: { n: number },
): { solid?: number; error?: string } {
  const mats = profile.loops.filter((l) => l.material);
  const cavities = profile.loops.filter((l) => !l.material);
  if (mats.length === 0) return { error: 'no-material-loop' };
  if (mats.length > 1) return { error: 'too-many-regions' };
  if (cavities.length > 8) return { error: 'too-many-holes' };
  const mat = mats[0]!;
  let face = mat.face;
  if (cavities.length > 0) {
    const owned = cavities.filter((c) => kernel.containsPoint(mat.face, c.com));
    if (owned.length !== cavities.length) return { error: 'hole-assign-failed' };
    try {
      face = kernel.addHolesInFace(mat.face, cavities.map((c) => c.wire));
      ops.n++;
    } catch {
      return { error: 'face-failed' };
    }
    if (!Number.isFinite(face) || face <= 0) return { error: 'face-failed' };
  }
  const off = l0 - s;
  const d = l1 - l0;
  let slab: number;
  try {
    const placed = kernel.translate(face, u.x * off, u.y * off, u.z * off);
    ops.n++;
    slab = kernel.extrude(placed, u.x * d, u.y * d, u.z * d);
    ops.n++;
  } catch {
    return { error: 'extrude-failed' };
  }
  const sol = asSolid(kernel, slab);
  if (sol === undefined) return { error: 'extrude-failed' };
  return { solid: sol };
}

/** the shape iff it is exactly one solid (strict — build results). */
function asSolid(kernel: AnalyticKernel, h: number): number | undefined {
  if (kernel.getShapeType(h) === 'solid') return h;
  const solids = kernel.getSubShapes(h, 'solid');
  return solids.length === 1 ? solids[0] : undefined;
}

// ---- chamfer matching (probe verbatim) ----------------------------------------------

interface SidePlane {
  n: V3;
  k: number;
}

/** the stack's vertical planar walls (per-edge 45-degree cross-check). */
function stackSidePlanes(kernel: AnalyticKernel, stack: number, u: V3): SidePlane[] {
  const out: SidePlane[] = [];
  for (const f of kernel.getSubShapes(stack, 'face')) {
    if (kernel.surfaceType(f) !== 'plane') continue;
    const n = faceNormal(kernel, f);
    if (!n) continue;
    if (Math.abs(dot(n, u)) > 1e-9) continue;
    const c = kernel.getSurfaceCenterOfMass(f);
    out.push({ n, k: dot(c, n) });
  }
  return out;
}

/** quadrant convexity: exactly 1 material quadrant around m. */
function edgeConvex(kernel: AnalyticKernel, solid: number, m: V3, dL: V3, u: V3, eps: number): boolean {
  let inside = 0;
  for (const s1 of [1, -1]) {
    for (const s2 of [1, -1]) {
      const p = add(add(m, mul(dL, s1 * eps)), mul(u, s2 * eps));
      if (kernel.containsPoint(solid, p)) inside++;
    }
  }
  return inside === 1;
}

/** deduped geometric spec of a stack edge lying at a level. */
interface LevelEdgeSpec {
  level: number;
  kind: 'line' | 'circle';
  a: V3;
  b: V3;
  dir: V3; // line: unit direction
  center: V3; // circle
  radius: number; // circle
  mid: V3; // probe point (edge midpoint / on-circle point)
}

function collectLevelEdges(kernel: AnalyticKernel, stack: number, levels: number[], u: V3): LevelEdgeSpec[] {
  const specs: LevelEdgeSpec[] = [];
  for (const h of kernel.getSubShapes(stack, 'edge')) {
    const kind = kernel.curveType(h);
    if (kind !== 'line' && kind !== 'circle') continue;
    const { first, last } = kernel.curveParameters(h);
    const a = kernel.curvePointAtParam(h, first);
    const m = kernel.curvePointAtParam(h, first + (last - first) / 2);
    const b = kernel.curvePointAtParam(h, last);
    if (Math.abs(dot(sub(a, m), u)) > 1e-7 || Math.abs(dot(sub(b, m), u)) > 1e-7) continue;
    const L = levels.find((l) => Math.abs(l - dot(m, u)) < 1e-7);
    if (L === undefined) continue;
    if (kind === 'line') {
      const dir = unit(sub(b, a));
      if (!dir) continue;
      const dup = specs.some(
        (sp) =>
          sp.kind === 'line' &&
          sp.level === L &&
          Math.abs(dot(sp.dir, dir)) > 1 - 1e-9 &&
          len(cross(sub(sp.a, a), dir)) < 1e-7,
      );
      if (dup) continue;
      specs.push({ level: L, kind, a, b, dir, center: m, radius: 0, mid: mul(add(a, b), 0.5) });
    } else {
      const g = circleGeom(kernel, h);
      if (!g || g.radius < 1e-6) continue;
      const dup = specs.some(
        (sp) =>
          sp.kind === 'circle' &&
          sp.level === L &&
          len(sub(sp.center, g.center)) < 1e-7 &&
          Math.abs(sp.radius - g.radius) < 1e-7,
      );
      if (dup) continue;
      specs.push({
        level: L,
        kind,
        a: g.center,
        b: g.center,
        dir: { x: 0, y: 0, z: 0 },
        center: g.center,
        radius: g.radius,
        mid: g.pt,
      });
    }
  }
  return specs;
}

type ConsiderFail = 'w-too-small' | 'side-past-top' | 'side-past-bottom' | 'eats-slab';

function consider(w: number, side: 1 | -1, L: number, levels: number[]): ConsiderFail | undefined {
  if (w <= 1e-6) return 'w-too-small';
  const i = levels.indexOf(L);
  if (side > 0) {
    if (i === levels.length - 1) return 'side-past-top';
    if (i >= 0 && w >= levels[i + 1]! - L) return 'eats-slab';
  } else {
    if (i === 0) return 'side-past-bottom';
    if (i > 0 && w >= L - levels[i - 1]!) return 'eats-slab';
  }
  return undefined;
}

interface ChamferMatch {
  spec: LevelEdgeSpec;
  w: number;
  side: 1 | -1;
  band?: ConeBand;
}

interface AxisEnv {
  kernel: AnalyticKernel;
  stack: number;
  u: V3;
  levels: number[];
  tilted: PlaneGroup[];
  gRanges: Map<PlaneGroup, { minH: number; maxH: number }>;
  bands: ConeBand[];
  sidePlanes: SidePlane[];
  qEps: number;
}

/**
 * One stack level edge -> the narrowest valid chamfer reading.
 * LINE: tilted target plane groups g with uL = cross(g.n,u) parallel to the
 * edge, level-range membership, dist>1e-6 to the g-cut of the level plane,
 * a per-wall 45-degree cross-check on EVERY stack side plane containing the
 * edge (g parallel to a wall is rejected; |L-hS| must equal dist for each),
 * quadrant convexity on the stack, then consider(). CIRCLE: target cone
 * bands, both circle orders; A must sit at the spec's level, concentric,
 * w = |rA-rspec| > 1e-6, the other circle 45 degrees away, then consider().
 */
function matchSpec(env: AxisEnv, spec: LevelEdgeSpec): ChamferMatch | undefined {
  const { kernel, stack, u, levels, tilted, gRanges, bands, sidePlanes, qEps } = env;
  const L = spec.level;
  let dL: V3 | undefined;
  if (spec.kind === 'line') dL = unit(cross(u, spec.dir));
  else dL = unit(sub(spec.mid, spec.center));
  if (!dL) return undefined;
  if (!edgeConvex(kernel, stack, spec.mid, dL, u, qEps)) return undefined;

  let best: ChamferMatch | undefined;
  if (spec.kind === 'line') {
    for (const g of tilted) {
      const uL = unit(cross(g.n, u));
      if (!uL || Math.abs(dot(uL, spec.dir)) < 1 - 1e-9) continue;
      const range = gRanges.get(g);
      if (!range) continue;
      if (L < range.minH - 1e-7 || L > range.maxH + 1e-7) continue;
      const kg = dot(g.ref, g.n);
      const p0 = planesLinePoint(spec.mid, g.n, kg, u, L);
      if (!p0) continue;
      const dist = len(sub(spec.mid, p0));
      if (dist <= 1e-6) continue;
      const sps = sidePlanes.filter(
        (sp) => Math.abs(dot(spec.a, sp.n) - sp.k) < 1e-7 && Math.abs(dot(spec.b, sp.n) - sp.k) < 1e-7,
      );
      if (sps.length === 0) continue;
      let side: 1 | -1 | 0 = 0;
      let ok = true;
      for (const sp of sps) {
        const q0 = planesLinePoint(spec.mid, g.n, kg, sp.n, sp.k);
        if (!q0) {
          ok = false;
          break;
        }
        const hS = dot(q0, u);
        if (Math.abs(Math.abs(hS - L) - dist) > 1e-6) {
          ok = false;
          break;
        }
        const sgn: 1 | -1 = hS > L ? 1 : -1;
        if (side === 0) side = sgn;
        else if (side !== sgn) {
          ok = false;
          break;
        }
      }
      if (!ok || side === 0) continue;
      if (consider(dist, side, L, levels)) continue;
      if (!best || dist < best.w) best = { spec, w: dist, side };
    }
  } else {
    for (const band of bands) {
      for (let ci = 0; ci < 2; ci++) {
        const A = band.circles[ci]!;
        const B = band.circles[1 - ci]!;
        if (Math.abs(A.h - L) > 1e-7) continue;
        if (len(sub(A.center, spec.center)) > 1e-7) continue;
        const w = Math.abs(A.radius - spec.radius);
        if (w <= 1e-6) continue;
        if (Math.abs(Math.abs(B.h - A.h) - w) > 1e-6) continue;
        const side: 1 | -1 = B.h > A.h ? 1 : -1;
        if (consider(w, side, L, levels)) continue;
        if (!best || w < best.w) best = { spec, w, side, band };
      }
    }
  }
  return best;
}

// ---- per-axis walk → plan (probe runAxis, plus the plan build at HIT) ----------------

interface AxisOutcome {
  plan?: StackedChamferPrismRebuild;
  reason: string;
  details: string;
}

/** best-miss ranking across axes (higher stage = more informative miss). */
const STAGE: Record<string, number> = {
  'no-cap-pair': 0,
  'no-levels': 1,
  'too-many-levels': 1,
  'too-many-slabs': 1,
  'section-nonanalytic': 2,
  'section-empty': 2,
  'too-many-section-edges': 2,
  'chain-open': 2,
  'face-failed': 2,
  'extrude-failed': 2,
  'stack-build-failed': 2,
  'no-material-loop': 2,
  'too-many-regions': 2,
  'too-many-holes': 2,
  'hole-assign-failed': 2,
  'chamfer-eats-slab': 3,
  'core-iteration-diverged': 4,
  'section-unstable': 4,
  'stack-too-small': 5,
  'too-many-widths': 6,
  'too-many-chamfer-edges': 6,
  'chain-too-deep': 6,
  'deriv-failed': 6,
  'chamfer-failed': 6,
  'unconsumed-cone': 7,
  'vol-mismatch': 7,
  'com-mismatch': 7,
};

/**
 * One loop's section edges → emitted contour segments (the G2 emit-rehearsal
 * construction): a lone closed circle becomes the two exact half arcs (the
 * established full-circle contour form); anything else chains end-to-end
 * (reversing edges as needed), each circular edge fit through its own three
 * points. `undefined` = a degenerate section this tier refuses.
 */
function loopSegments(edges: EGeom[], to2: (p: V3) => Point2): DraftSegment[] | undefined {
  if (edges.length === 1 && edges[0]!.kind === 'circle' && edges[0]!.closed) {
    const c2 = to2(edges[0]!.center!);
    const r = edges[0]!.radius!;
    return [
      {
        kind: 'arc', cx: c2[0], cy: c2[1], radius: r,
        startAngle: 0, endAngle: Math.PI, ccw: true,
        x1: c2[0] + r, y1: c2[1], x2: c2[0] - r, y2: c2[1],
      },
      {
        kind: 'arc', cx: c2[0], cy: c2[1], radius: r,
        startAngle: Math.PI, endAngle: 2 * Math.PI, ccw: true,
        x1: c2[0] - r, y1: c2[1], x2: c2[0] + r, y2: c2[1],
      },
    ];
  }
  // a closed circle inside a mixed loop is a degenerate section — refuse.
  if (edges.some((e) => e.kind === 'circle' && e.closed)) return undefined;
  const used = new Array<boolean>(edges.length).fill(false);
  const order: Array<{ e: EGeom; rev: boolean }> = [{ e: edges[0]!, rev: false }];
  used[0] = true;
  let end = edges[0]!.b;
  while (order.length < edges.length) {
    let found = false;
    for (let i = 0; i < edges.length; i++) {
      if (used[i]) continue;
      const e = edges[i]!;
      if (nearV3(e.a, end)) {
        used[i] = true;
        order.push({ e, rev: false });
        end = e.b;
        found = true;
        break;
      }
      if (nearV3(e.b, end)) {
        used[i] = true;
        order.push({ e, rev: true });
        end = e.a;
        found = true;
        break;
      }
    }
    if (!found) return undefined; // loopClosed passed at 1e-7; a 1e-6 split is degenerate
  }
  const segs: DraftSegment[] = [];
  for (const { e, rev } of order) {
    const a2 = to2(rev ? e.b : e.a);
    const b2 = to2(rev ? e.a : e.b);
    if (e.kind === 'line') {
      segs.push(lineSegment(a2, b2));
    } else {
      const m2 = to2(e.pt!);
      const arc = arcSegment(a2, m2, b2);
      // sagitta at/below DRAFT_QUANTUM: the curve IS a line at the emitted
      // precision — emit the line (the emit rehearsal's vol/COM gate judges
      // the result before anything ships).
      segs.push(arc ?? lineSegment(a2, b2));
    }
  }
  return segs;
}

function runAxis(
  kernel: AnalyticKernel,
  solid: number,
  u: V3,
  groups: PlaneGroup[],
  targetVol: number,
  tcom: V3,
  ops: { n: number },
): AxisOutcome {
  // levels: cap-parallel plane groups, clustered at 1e-7
  const capLevels: number[] = [];
  for (const g of groups) {
    if (Math.abs(dot(g.n, u)) > 1 - 1e-9) capLevels.push(dot(g.ref, u));
  }
  capLevels.sort((a, b) => a - b);
  const levels: number[] = [];
  for (const h of capLevels) {
    if (levels.length === 0 || h - levels[levels.length - 1]! > 1e-7) levels.push(h);
  }
  if (levels.length < 2) return { reason: 'no-levels', details: `${levels.length}` };
  if (levels.length > 8) return { reason: 'too-many-levels', details: `${levels.length}` };
  if (levels.length - 1 > 8) return { reason: 'too-many-slabs', details: `${levels.length - 1}` };
  const span = levels[levels.length - 1]! - levels[0]!;
  if (!(span > 1e-6)) return { reason: 'no-levels', details: 'zero-span' };
  const bands = coneBands(kernel, solid, u);
  const tilted = groups.filter((g) => {
    const d = Math.abs(dot(g.n, u));
    return d > 1e-9 && d < 1 - 1e-9;
  });
  const gRanges = new Map<PlaneGroup, { minH: number; maxH: number }>();
  for (const g of tilted) gRanges.set(g, groupHeightRange(kernel, g, u));
  const qEps = Math.min(0.01, Math.max(1e-7, 0.001 * span));

  const slabDef: Array<[number, number]> = [];
  for (let i = 0; i + 1 < levels.length; i++) slabDef.push([levels[i]!, levels[i + 1]!]);
  let sPer = slabDef.map(([l0, l1]) => (l0 + l1) / 2);
  let stack = 0;
  let cores: Array<[number, number]> = [];
  let profiles: SectionProfile[] = [];
  let matches: ChamferMatch[] = [];

  for (let iter = 0; iter < 4; iter++) {
    const slabSolids: number[] = [];
    profiles = [];
    for (let i = 0; i < slabDef.length; i++) {
      const [l0, l1] = slabDef[i]!;
      const prof = sectionProfile(kernel, solid, sPer[i]!, u, ops);
      if (prof.error) {
        return { reason: prof.error, details: `slab ${i} at s=${sPer[i]!.toPrecision(6)}` };
      }
      const b = buildSlab(kernel, prof, l0, l1, sPer[i]!, u, ops);
      if (b.error !== undefined || b.solid === undefined) {
        return { reason: b.error ?? 'extrude-failed', details: `slab ${i}` };
      }
      profiles.push(prof);
      slabSolids.push(b.solid);
    }
    let st: number | undefined;
    try {
      if (slabSolids.length === 1) {
        st = slabSolids[0];
      } else {
        st = asSolid(kernel, kernel.unifySameDomain(kernel.fuseAll(slabSolids)));
        ops.n += 2;
      }
    } catch {
      st = undefined;
    }
    if (st === undefined) return { reason: 'stack-build-failed', details: `${slabSolids.length} slabs` };
    stack = st;
    if (ops.n > OPS_BUDGET) return { reason: 'budget-ops', details: `${ops.n}` };

    const specs = collectLevelEdges(kernel, stack, levels, u);
    const env: AxisEnv = {
      kernel,
      stack,
      u,
      levels,
      tilted,
      gRanges,
      bands,
      sidePlanes: stackSidePlanes(kernel, stack, u),
      qEps,
    };
    const ms: ChamferMatch[] = [];
    for (const spec of specs) {
      const m = matchSpec(env, spec);
      if (m) ms.push(m);
    }
    matches = ms;

    // per-slab cores from the matched chamfer widths
    const nc: Array<[number, number]> = [];
    for (let i = 0; i < slabDef.length; i++) {
      const [l0, l1] = slabDef[i]!;
      let wBottom = 0;
      let wTop = 0;
      for (const m of ms) {
        if (m.spec.level === l0 && m.side > 0) wBottom = Math.max(wBottom, m.w);
        if (m.spec.level === l1 && m.side < 0) wTop = Math.max(wTop, m.w);
      }
      const lo = l0 + wBottom;
      const hi = l1 - wTop;
      if (hi - lo <= 1e-9) {
        return {
          reason: 'chamfer-eats-slab',
          details: `slab ${i}: [${l0.toPrecision(6)}+${wBottom.toPrecision(4)}, ${l1.toPrecision(6)}-${wTop.toPrecision(4)}]`,
        };
      }
      nc.push([lo, hi]);
    }
    cores = nc;

    let delta = 0;
    const sNew = nc.map(([lo, hi]) => (lo + hi) / 2);
    for (let i = 0; i < sNew.length; i++) delta = Math.max(delta, Math.abs(sNew[i]! - sPer[i]!));
    sPer = sNew;
    if (delta < 1e-9) break;
    if (iter === 3) return { reason: 'core-iteration-diverged', details: `delta=${delta.toPrecision(4)}` };
  }

  // stability: re-section at core 0.25 / 0.75 and compare signatures
  for (let i = 0; i < slabDef.length; i++) {
    const [lo, hi] = cores[i]!;
    const p25 = sectionProfile(kernel, solid, lo + 0.25 * (hi - lo), u, ops);
    const p75 = sectionProfile(kernel, solid, lo + 0.75 * (hi - lo), u, ops);
    const base = profiles[i]!;
    if (p25.error || p75.error || !profilesAgree(base, p25, u) || !profilesAgree(base, p75, u)) {
      return { reason: 'section-unstable', details: `slab ${i}` };
    }
  }

  // prefilter: chamfers only remove material
  const stackVol = kernel.getVolume(stack);
  if (stackVol < targetVol * (1 - 1e-6)) {
    return {
      reason: 'stack-too-small',
      details: `stack=${stackVol.toPrecision(8)} target=${targetVol.toPrecision(8)}`,
    };
  }

  // width groups, largest first
  const byWidth = new Map<string, { w: number; ms: ChamferMatch[] }>();
  for (const m of matches) {
    const key = m.w.toPrecision(12);
    const g = byWidth.get(key);
    if (g) g.ms.push(m);
    else byWidth.set(key, { w: m.w, ms: [m] });
  }
  if (byWidth.size > 8) return { reason: 'too-many-widths', details: `${byWidth.size}` };
  const wGroups = [...byWidth.values()].sort((a, b) => b.w - a.w);
  for (const g of wGroups) {
    if (g.ms.length > 32) {
      return { reason: 'too-many-chamfer-edges', details: `w=${g.w.toPrecision(6)}: ${g.ms.length}` };
    }
  }
  if (slabDef.length + wGroups.length > 32) {
    return { reason: 'chain-too-deep', details: `${slabDef.length}+${wGroups.length}` };
  }

  let cur = stack;
  for (const g of wGroups) {
    // re-derive handles per spec on the CURRENT shape
    const perSpec: number[][] = g.ms.map(() => []);
    const owner = new Map<number, number>();
    let derivFail = '';
    for (const e of kernel.getSubShapes(cur, 'edge')) {
      const kind = kernel.curveType(e);
      if (kind !== 'line' && kind !== 'circle') continue;
      for (let si = 0; si < g.ms.length; si++) {
        const spec = g.ms[si]!.spec;
        if (spec.kind !== kind) continue;
        if (kind === 'line') {
          const { first, last } = kernel.curveParameters(e);
          const a = kernel.curvePointAtParam(e, first);
          const b = kernel.curvePointAtParam(e, last);
          const d = unit(sub(b, a));
          if (!d || Math.abs(dot(d, spec.dir)) < 1 - 1e-9) continue;
          if (len(cross(sub(a, spec.a), spec.dir)) > 1e-7) continue;
          if (len(cross(sub(b, spec.a), spec.dir)) > 1e-7) continue;
          const t1 = dot(sub(spec.b, spec.a), spec.dir);
          const ea = dot(sub(a, spec.a), spec.dir);
          const eb = dot(sub(b, spec.a), spec.dir);
          if (Math.min(ea, eb) < Math.min(0, t1) - 1e-6 || Math.max(ea, eb) > Math.max(0, t1) + 1e-6) continue;
        } else {
          const cg = circleGeom(kernel, e);
          if (!cg) continue;
          if (len(sub(cg.center, spec.center)) > 1e-7) continue;
          if (Math.abs(cg.radius - spec.radius) > 1e-7) continue;
        }
        if (owner.has(e)) {
          derivFail = `edge ${e} matches specs ${owner.get(e)} and ${si}`;
          break;
        }
        owner.set(e, si);
        perSpec[si]!.push(e);
      }
      if (derivFail) break;
    }
    if (derivFail) return { reason: 'deriv-failed', details: derivFail };
    const handles: number[] = [];
    for (let si = 0; si < g.ms.length; si++) {
      if (perSpec[si]!.length === 0) {
        return {
          reason: 'deriv-failed',
          details: `spec ${si} (w=${g.w.toPrecision(4)}) not found on current shape`,
        };
      }
      handles.push(...perSpec[si]!);
    }
    let next: number;
    try {
      next = kernel.chamfer(cur, handles, g.w);
      ops.n++;
    } catch {
      return { reason: 'chamfer-failed', details: `w=${g.w.toPrecision(6)} x${handles.length}` };
    }
    const ns = asSolid(kernel, next);
    if (ns === undefined) return { reason: 'chamfer-failed', details: `w=${g.w.toPrecision(6)} not a solid` };
    cur = ns;
  }

  const vol = kernel.getVolume(cur);
  const com = kernel.getCenterOfMass(cur);
  const volOk = Math.abs(vol - targetVol) <= 1e-6 * Math.max(1, Math.abs(targetVol));
  const comOk =
    Math.abs(com.x - tcom.x) <= 1e-6 * Math.max(1, Math.abs(tcom.x)) &&
    Math.abs(com.y - tcom.y) <= 1e-6 * Math.max(1, Math.abs(tcom.y)) &&
    Math.abs(com.z - tcom.z) <= 1e-6 * Math.max(1, Math.abs(tcom.z));
  if (volOk && comOk) {
    // ---- plan build (the emit rehearsal's contract) ----
    const frame = planeFrame(u);
    const slabs: StackedChamferSlab[] = [];
    for (let i = 0; i < slabDef.length; i++) {
      const [l0, l1] = slabDef[i]!;
      const origin = mul(u, l0);
      const d = l1 - l0;
      const to2 = (p: V3): Point2 => [
        dot(sub(p, origin), frame.xAxis),
        dot(sub(p, origin), frame.yAxis),
      ];
      const contours: DraftContour[] = [];
      for (const lp of profiles[i]!.loops) {
        const segs = loopSegments(lp.edges, to2);
        if (segs === undefined) {
          return { reason: 'contour-degenerate', details: `slab ${i}, loop ${contours.length}` };
        }
        contours.push({ segments: segs, closed: true });
      }
      slabs.push({
        plane: { origin: toVec3(origin), normal: toVec3(u), xAxis: toVec3(frame.xAxis) },
        contours,
        dir: toVec3(mul(u, d)),
      });
    }
    const chamferGroups: StackedChamferGroup[] = wGroups.map((g) => ({
      width: g.w,
      specs: g.ms.map((m) => ({
        kind: m.spec.kind,
        level: m.spec.level,
        side: m.side,
        a: toVec3(m.spec.a),
        b: toVec3(m.spec.b),
        dir: toVec3(m.spec.dir),
        center: toVec3(m.spec.center),
        radius: m.spec.radius,
      })),
      selector: '',
    }));
    return {
      plan: {
        tier: 'stacked-chamfer-prism',
        u: toVec3(u),
        levels: [...levels],
        slabs,
        groups: chamferGroups,
        targetVol,
        targetCom: toVec3(tcom),
      },
      reason: 'stacked-chamfer-prism',
      details: `slabs=${slabDef.length}, chamfer=${matches.length}e@${wGroups.length}w, vol=${vol.toPrecision(8)}`,
    };
  }
  // post-mortem: cone faces of the target that no matched 45-degree band
  // covers (DIN 934 crowns/flares, non-45 countersinks) — a revolve-family
  // signature this mechanism cannot produce. Comparison is geometric:
  // subshape ids are only valid within a single enumeration.
  const matchedBandKeys = new Set<string>();
  for (const m of matches) {
    if (m.band) matchedBandKeys.add(m.band.key);
  }
  let looseCones = 0;
  for (const f of kernel.getSubShapes(solid, 'face')) {
    if (kernel.surfaceType(f) !== 'cone') continue;
    const circles = faceCircles(kernel, f, u);
    if (circles.length === 2) {
      circles.sort((x, y) => x.h - y.h);
      if (matchedBandKeys.has(circles.map(coneCircleKey).join('||'))) continue;
    }
    looseCones++;
  }
  if (looseCones > 0) {
    return {
      reason: 'unconsumed-cone',
      details: `${looseCones} cone faces outside matched 45-degree bands; vol=${vol.toPrecision(8)} vs ${targetVol.toPrecision(8)}`,
    };
  }
  return {
    reason: volOk ? 'com-mismatch' : 'vol-mismatch',
    details: `vol=${vol.toPrecision(8)} vs ${targetVol.toPrecision(8)}`,
  };
}

/**
 * P2-R4 T-A — the stacked-section chamfered-prism walk for one solid.
 *
 * Entry contract (the 4th tier of `analyzeSolidHandle`): the solid was
 * already refused by prism, revolute and pocket-prism. A HIT returns the
 * plan the convert-time emit rehearsal must prove before anything ships;
 * a miss returns an explicit reason (discarded by the caller — the prism
 * path's reason stays census-stable, like every secondary tier).
 */
export function analyzeStackedChamferPrismSolidHandle(
  kernel: AnalyticKernel,
  solid: number,
): StackedChamferPrismRebuild | RebuildGap {
  const ops = { n: 0 };
  const targetVol = kernel.getVolume(solid);
  const tcom = kernel.getCenterOfMass(solid);
  const faces = kernel.getSubShapes(solid, 'face');
  if (faces.length > 96) return { tier: 'gap', reason: 'stacked-budget:faces' };

  // oriented plane groups
  const groups: PlaneGroup[] = [];
  for (const f of faces) {
    if (kernel.surfaceType(f) !== 'plane') continue;
    const n = faceNormal(kernel, f);
    if (!n) return { tier: 'gap', reason: 'stacked-budget:degenerate-plane-normal' };
    const c = kernel.getSurfaceCenterOfMass(f);
    const g = groups.find((g) => dot(g.n, n) > 1 - 1e-9 && Math.abs(dot(sub(c, g.ref), g.n)) < 1e-7);
    if (g) g.faces.push(f);
    else groups.push({ n, ref: c, faces: [f] });
  }
  if (groups.length === 0) return { tier: 'gap', reason: 'stacked-budget:no-plane' };
  if (groups.length > 24) return { tier: 'gap', reason: 'stacked-budget:plane-groups' };

  // axes: anti-parallel group pairs, deduped up to sign.
  // (A chamfered hex nut yields 10 candidates: cap pair + 3 wall pairs +
  // 6 chamfer-plane pairs — the plan's "7" undercounted; budget is 16.)
  const axes: V3[] = [];
  const axisKeys = new Set<string>();
  for (let i = 0; i < groups.length; i++) {
    for (let j = i + 1; j < groups.length; j++) {
      if (dot(groups[i]!.n, groups[j]!.n) > -1 + 1e-9) continue;
      const a = groups[i]!.n;
      const ax =
        Math.abs(a.x) >= Math.abs(a.y)
          ? Math.abs(a.x) >= Math.abs(a.z)
            ? 'x'
            : 'z'
          : Math.abs(a.y) >= Math.abs(a.z)
            ? 'y'
            : 'z';
      const c = ax === 'x' ? a.x : ax === 'y' ? a.y : a.z;
      const u = c < 0 ? mul(a, -1) : a;
      const key = `${u.x.toPrecision(9)},${u.y.toPrecision(9)},${u.z.toPrecision(9)}`;
      if (axisKeys.has(key)) continue;
      axisKeys.add(key);
      axes.push(u);
    }
  }
  if (axes.length === 0) return { tier: 'gap', reason: 'stacked-budget:no-cap-pair' };
  if (axes.length > 16) return { tier: 'gap', reason: 'stacked-budget:axes' };

  let best: AxisOutcome | undefined;
  let bestStage = -1;
  for (const u of axes) {
    const r = runAxis(kernel, solid, u, groups, targetVol, tcom, ops);
    if (r.plan !== undefined) return r.plan;
    const stage = STAGE[r.reason] ?? 2;
    if (stage > bestStage) {
      bestStage = stage;
      best = r;
    }
  }
  return { tier: 'gap', reason: `stacked-miss:${best?.reason ?? 'no-axis'}` };
}
