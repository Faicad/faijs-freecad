/**
 * P2-R4 T-C (plan `docs/plans/2026-11-15-p2r4-multiop-emit-chains.md` §3.1,
 * landed 2026-11-16) — turned-nut (revolve∩prism) analysis.
 *
 * G1 (`scripts/p2r4c-probe.ts`) proved the mechanism on the raw kernel
 * (selftest 6/6 incl. two constructive MISS discriminators, real 8/8 HIT:
 * the DIN 934 nut family the first four tiers refuse with
 * `unconsumed-cone`-grade reasons); this module is that probe's walk,
 * verbatim, wired as the 5th solid tier of `analyzeSolidHandle`
 * (prism → revolute → pocket-prism → stacked → HERE). The tier only ever
 * sees shapes the first four tiers refused, so the census cannot drift; a
 * miss contributes no new verdict (the prism path's reason stays
 * census-stable).
 *
 * Mechanism (emit chain: sketchOnPlane + extrude + sketchOnPlane + revolve
 * + intersect): anti-parallel plane-group normals give candidate axes
 * (≤16); the vertex extent along u gives [tMin, tMax]; the mid-section ⊥ u
 * chains into closed loops (≤8) — the prism cross-section (hex outer + bore
 * inner), the outer loop's farthest-from-axis LINE-edge vertex fixes the
 * corner azimuth d̂; the section through the axis and d̂ projects to (t, r),
 * keeps r ≥ 0 and chains — exactly ONE closed contour (≤96 edges) is the
 * ring profile (crown-cone hyperbola + mouth flare + bore wall); the prism
 * face (outer + punched inner loops) is extruded the full extent from
 * t_min, the profile face revolved 2π, and the two intersected; the result
 * is verified constructively (volume + center of mass vs the frozen solid
 * at 1e-6 relative). The plane-chamfer lookalikes (chamfered box, T-A hex
 * nut) fail exactly at that gate — revolved plane-chamfer lines are cones,
 * the volumes differ. A miss is always an explicit reason — never a guess.
 *
 * The HIT plan carries everything the emit rehearsal
 * (`src/rebuild/emit-rehearsal.ts`) needs to prove the runtime chain at
 * convert time: the prism sketch frame + ALL section loops (faijs'
 * organiseBlueprints re-derives the nesting this walk proved) and the
 * profile sketch frame + single closed contour. The family has NO selector
 * (no chamfer/draft tail) — R4-2/R4-3/R4-8 do not apply; the rehearsal
 * gates are chain-executes + vol + COM.
 *
 * Budgets (convert-time refusals): faces ≤ 96, candidates ≤ 16, loops ≤ 8,
 * profile edges ≤ 96, and a global 64 expensive-kernel-op budget per solid.
 */
import type { AnalyticKernel, RebuildGap, Vec3 } from './brep-analytic.js';
import {
  arcSegment,
  chainDraftEdges,
  draftTolerance,
  lineSegment,
} from '../draft-draw.js';
import type { DraftArcSegment, DraftContour, DraftEdge, DraftSegment, Point2 } from '../draft-draw.js';

/** Face-count refusal (the analysis reads every face; corpus cost determinism). */
const FACES_BUDGET = 96;
/** Axis-candidate refusal (anti-parallel plane-group normals). */
const CANDIDATES_BUDGET = 16;
/** Mid-section loop refusal (the prism cross-section loops). */
const LOOPS_BUDGET = 8;
/** Profile-section edge refusal (the ring profile contour). */
const PROFILE_EDGES_BUDGET = 96;
/** Global budget on expensive kernel ops (sections/constructions/booleans). */
const OPS_BUDGET = 64;
/** Constructive verification tolerance (relative, vol + COM). */
const VOL_REL_TOL = 1e-6;

// ---- plan type (re-exported from brep-analytic.ts) ---------------------------------

/** Rebuild plan for a verified turned nut — prism ∩ revolve (L2 `rebuilt`). */
export interface TurnedNutRebuild {
  tier: 'turned-nut';
  /** prism sketch frame: origin = com + u·tMin, normal = u, xAxis = d̂
   * (the runtime's yAxis = normal × xAxis = u × d̂ — the G2-proven frame). */
  prismPlane: { origin: Vec3; normal: Vec3; xAxis: Vec3 };
  /** ALL mid-section loops (outer + bore), 2D in the prism frame — faijs'
   * `organiseBlueprints` re-derives the nesting this walk verified. */
  prismContours: DraftContour[];
  /** verified GLOBAL extrude vector (u·(tMax − tMin)). */
  prismDir: Vec3;
  /** profile sketch frame: origin = com, normal = u × d̂, xAxis = u (the
   * revolve axis is the sketch's own x-axis — the proven-safe Part::
   * Revolution form; the profile never touches the axis, G6-2c excluded). */
  profilePlane: { origin: Vec3; normal: Vec3; xAxis: Vec3 };
  /** the single closed ring profile contour, 2D in the profile frame. */
  profileContour: DraftContour;
  /** unit rotation axis direction (== profilePlane.xAxis). */
  axis: Vec3;
  /** a point on the rotation axis (== profilePlane.origin, the solid's COM). */
  at: Vec3;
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
const tuple = (v: V3): Vec3 => [v.x, v.y, v.z];

function norm2pi(x: number): number {
  const t = x % (2 * Math.PI);
  return t < 0 ? t + 2 * Math.PI : t;
}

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

// ---- section machinery (the probe's EGeom walk, verbatim) ---------------------------

/** One analytically-classified section edge (line or circle — never a spline). */
interface EGeom {
  h: number;
  kind: 'line' | 'circle';
  a: V3;
  b: V3;
  pt?: V3;
  center?: V3;
  radius?: number;
  closed: boolean;
}

function faceNormal(kernel: AnalyticKernel, f: number): V3 | undefined {
  const uv = kernel.uvBounds(f);
  return unit(kernel.surfaceNormal(f, (uv.uMin + uv.uMax) / 2, (uv.vMin + uv.vMax) / 2));
}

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
  origin: V3,
  normal: V3,
): { edges: EGeom[]; other: number } {
  const sec = kernel.sectionPlane(solid, origin, normal);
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

/** Connected components over shared endpoints (closed circles stand alone). */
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

/** Every endpoint of a closed loop must have even degree (2 per vertex). */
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

/** Split one 2D segment at the axis line y = 0, keep the y ≥ -tol part(s). */
function splitSegKeepUpper(s: DraftSegment, tol: number): DraftSegment[] {
  if (s.kind === 'line') {
    const { x1, y1, x2, y2 } = s;
    if (y1 >= -tol && y2 >= -tol) return [s];
    if (y1 <= tol && y2 <= tol) return [];
    const t = y1 / (y1 - y2);
    const xc = x1 + t * (x2 - x1);
    return y1 > 0 ? [lineSegment([x1, y1], [xc, 0])] : [lineSegment([xc, 0], [x2, y2])];
  }
  const a = s as DraftArcSegment;
  const ccwA = a.ccw ? 1 : -1;
  const sweepA = a.ccw ? norm2pi(a.endAngle - a.startAngle) : norm2pi(a.startAngle - a.endAngle);
  const ratio = Math.max(-1, Math.min(1, -a.cy / a.radius));
  const base = Math.asin(ratio);
  const ts: number[] = [];
  for (const th of [norm2pi(base), norm2pi(Math.PI - base)]) {
    const t = ccwA > 0 ? norm2pi(th - a.startAngle) : norm2pi(a.startAngle - th);
    if (t > 1e-12 && t < sweepA - 1e-12) ts.push(t);
  }
  ts.sort((p, q) => p - q);
  const bounds = [0, ...ts, sweepA];
  const pieces: DraftArcSegment[] = [];
  for (let i = 0; i + 1 < bounds.length; i++) {
    const ta = bounds[i]!;
    const tb = bounds[i + 1]!;
    if (tb - ta <= 1e-12) continue;
    const thA = a.startAngle + ccwA * ta;
    const thB = a.startAngle + ccwA * tb;
    const thM = a.startAngle + ccwA * ((ta + tb) / 2);
    if (a.cy + a.radius * Math.sin(thM) < -tol) continue;
    pieces.push({
      kind: 'arc', cx: a.cx, cy: a.cy, radius: a.radius,
      startAngle: thA, endAngle: thB, ccw: a.ccw,
      x1: a.cx + a.radius * Math.cos(thA), y1: a.cy + a.radius * Math.sin(thA),
      x2: a.cx + a.radius * Math.cos(thB), y2: a.cy + a.radius * Math.sin(thB),
    });
  }
  return pieces;
}

// ---- the walk ----------------------------------------------------------------------

// stage progress order (the best-progressed candidate's miss is reported)
const STAGE_MID = 1;
const STAGE_CORNER = 2;
const STAGE_PROFILE = 3;
const STAGE_PRISM = 4;
const STAGE_REVOLVE = 5;
const STAGE_INTERSECT = 6;
const STAGE_VOL = 7;
const STAGE_COM = 8;

interface StageResult {
  stage: number;
  reason: string;
  details: string;
}

/**
 * One solid: try every anti-parallel plane-group axis candidate; each
 * attempt is a full constructive rebuild inside a checkpoint pair; the
 * FIRST candidate whose rebuilt solid matches vol+COM at 1e-6 wins.
 */
export function analyzeTurnedNutSolidHandle(kernel: AnalyticKernel, solid: number): TurnedNutRebuild | RebuildGap {
  const targetVol = kernel.getVolume(solid);
  if (!Number.isFinite(targetVol) || targetVol <= 0) {
    return { tier: 'gap', reason: 'turned-nut:degenerate-volume' };
  }
  const tcom = kernel.getCenterOfMass(solid);
  const com: V3 = tcom;
  const faces = kernel.getSubShapes(solid, 'face');
  if (faces.length > FACES_BUDGET) {
    return { tier: 'gap', reason: 'turned-nut:budget-faces' };
  }
  // axis candidates: anti-parallel plane-group normals, sorted by
  // (−group size, first seen) — deterministic
  const groups: { n: V3; count: number; seen: number; anti: boolean }[] = [];
  outer: for (let fi = 0; fi < faces.length; fi++) {
    const f = faces[fi]!;
    if (kernel.surfaceType(f) !== 'plane') continue;
    const n = faceNormal(kernel, f);
    if (!n) continue;
    for (const g of groups) {
      if (Math.abs(dot(g.n, n)) > 1 - 1e-9) {
        g.count++;
        if (dot(g.n, n) < 0) g.anti = true;
        continue outer;
      }
    }
    groups.push({ n, count: 1, seen: fi, anti: false });
  }
  const candidates = groups
    .filter((g) => g.anti)
    .sort((a, b) => b.count - a.count || a.seen - b.seen)
    .slice(0, CANDIDATES_BUDGET);
  if (candidates.length === 0) {
    return { tier: 'gap', reason: 'turned-nut:no-axis-candidate' };
  }
  let best: StageResult | undefined;
  let ops = 0;
  for (const cand of candidates) {
    const u = cand.n;
    const mark = kernel.checkpoint();
    try {
      const r = tryAxis(kernel, solid, com, u, targetVol, () => {
        ops++;
        if (ops > OPS_BUDGET) throw new Error('ops-budget');
      });
      if (r.plan !== undefined) return r.plan;
      if (!best || r.stage > best.stage) best = r;
    } catch {
      const r: StageResult = { stage: 0, reason: 'kernel-error', details: `axis=(${u.x},${u.y},${u.z})` };
      if (!best || r.stage >= best.stage) best = r;
    } finally {
      kernel.releaseSince(mark);
    }
    if (ops > OPS_BUDGET) {
      return { tier: 'gap', reason: 'turned-nut:ops-budget' };
    }
  }
  return { tier: 'gap', reason: `turned-nut:${best?.reason ?? 'no-axis-candidate'}` };
}

interface AxisOutcome {
  stage: number;
  reason: string;
  details: string;
  plan?: TurnedNutRebuild;
}

function tryAxis(
  kernel: AnalyticKernel,
  solid: number,
  com: V3,
  u: V3,
  targetVol: number,
  tick: () => void,
): AxisOutcome {
  const axisKey = `axis=(${u.x.toFixed(3)},${u.y.toFixed(3)},${u.z.toFixed(3)})`;
  // vertex extent along u (edge endpoints)
  let tMin = Infinity;
  let tMax = -Infinity;
  for (const e of kernel.getSubShapes(solid, 'edge')) {
    const { first, last } = kernel.curveParameters(e);
    const a = kernel.curvePointAtParam(e, first);
    const b = kernel.curvePointAtParam(e, last);
    for (const p of [a, b]) {
      const t = dot(sub(p, com), u);
      if (t < tMin) tMin = t;
      if (t > tMax) tMax = t;
    }
  }
  if (!Number.isFinite(tMin) || tMax - tMin < 1e-9) {
    return { stage: STAGE_MID, reason: 'degenerate-extent', details: axisKey };
  }
  const tMid = (tMin + tMax) / 2;
  // ---- mid-section: the prism cross-section ------------------------------------
  tick();
  const mid = sectionEdges(kernel, solid, add(com, mul(u, tMid)), u);
  if (mid.other > 0) {
    return { stage: STAGE_MID, reason: 'mid-section-kinds', details: `${axisKey} other=${mid.other}` };
  }
  if (mid.edges.length === 0) {
    return { stage: STAGE_MID, reason: 'mid-section-empty', details: axisKey };
  }
  const loops = chainLoops(mid.edges);
  if (loops.length > LOOPS_BUDGET) {
    return { stage: STAGE_MID, reason: 'mid-section-loops', details: `${axisKey} loops=${loops.length}` };
  }
  if (!loops.every(loopClosed)) {
    return { stage: STAGE_MID, reason: 'mid-section-open', details: `${axisKey} loops=${loops.length}` };
  }
  // ---- corner azimuth: outer loop's farthest-from-axis vertex ------------------
  const radial = (p: V3): V3 => {
    const rel = sub(p, com);
    return sub(rel, mul(u, dot(rel, u)));
  };
  let outer: EGeom[] | undefined;
  let outerR = -1;
  let cornerP: V3 | undefined;
  let cornerR = -1;
  for (const loop of loops) {
    let maxR = -1;
    for (const e of loop) {
      for (const p of [e.a, e.b]) {
        const r = len(radial(p));
        if (r > maxR) maxR = r;
      }
    }
    if (maxR > outerR) {
      outerR = maxR;
      outer = loop;
    }
  }
  if (!outer) {
    return { stage: STAGE_CORNER, reason: 'corner-missing', details: axisKey };
  }
  for (const e of outer) {
    if (e.kind !== 'line') continue;
    for (const p of [e.a, e.b]) {
      const r = len(radial(p));
      if (r > cornerR + 1e-12) {
        cornerR = r;
        cornerP = p;
      }
    }
  }
  const dRaw = cornerP ? radial(cornerP) : undefined;
  const dHat = dRaw ? unit(dRaw) : undefined;
  if (!dHat || cornerR < 1e-9) {
    return { stage: STAGE_CORNER, reason: 'corner-missing', details: `${axisKey} outerR=${outerR}` };
  }
  // ---- profile section through the axis at the corner azimuth ------------------
  tick();
  const nrm = cross(u, dHat);
  const prof = sectionEdges(kernel, solid, com, nrm);
  if (prof.other > 0) {
    return { stage: STAGE_PROFILE, reason: 'profile-kinds', details: `${axisKey} other=${prof.other}` };
  }
  if (prof.edges.length === 0 || prof.edges.length > PROFILE_EDGES_BUDGET) {
    return { stage: STAGE_PROFILE, reason: 'profile-empty', details: `${axisKey} edges=${prof.edges.length}` };
  }
  const project = (p: V3): Point2 => [dot(sub(p, com), u), dot(sub(p, com), dHat)];
  const draftEdges: DraftEdge[] = [];
  for (const e of prof.edges) {
    const a = project(e.a);
    const b = project(e.b);
    if (e.kind === 'line') {
      draftEdges.push({ a, b, segments: [lineSegment(a, b)] });
    } else {
      const { first, last } = kernel.curveParameters(e.h);
      const span = last - first;
      if (Math.abs(span - 2 * Math.PI) < 1e-9) {
        const pm = kernel.curvePointAtParam(e.h, first + span / 2);
        const q1 = kernel.curvePointAtParam(e.h, first + span / 4);
        const q3 = kernel.curvePointAtParam(e.h, first + (3 * span) / 4);
        draftEdges.push({
          a, b,
          segments: [
            arcSegment(a, project(q1), project(pm)) ?? lineSegment(a, project(pm)),
            arcSegment(project(pm), project(q3), b) ?? lineSegment(project(pm), b),
          ],
        });
      } else {
        const pm = kernel.curvePointAtParam(e.h, (first + last) / 2);
        draftEdges.push({ a, b, segments: [arcSegment(a, project(pm), b) ?? lineSegment(a, b)] });
      }
    }
  }
  const tol = draftTolerance(draftEdges);
  const kept: DraftEdge[] = [];
  for (const de of draftEdges) {
    const pieces: DraftSegment[] = [];
    for (const seg of de.segments) pieces.push(...splitSegKeepUpper(seg, tol));
    if (pieces.length === 0) continue;
    const first = pieces[0]!;
    const last = pieces[pieces.length - 1]!;
    kept.push({
      a: [first.x1, first.y1],
      b: [last.x2, last.y2],
      segments: pieces,
    });
  }
  const contours = chainDraftEdges(kept, tol);
  if (contours.length !== 1 || !contours[0]!.closed) {
    return {
      stage: STAGE_PROFILE,
      reason: 'profile-open',
      details: `${axisKey} contours=${contours.length} closed=${contours.map((c) => c.closed).join(',')}`,
    };
  }
  const profile = contours[0]!;
  // ---- rebuild: prism face (loops) + profile face (contour) ---------------------
  tick();
  for (const loop of loops) {
    tick();
    kernel.makeWire(loop.map((e) => e.h));
  }
  const outerWire = kernel.makeWire(outer.map((e) => e.h));
  let prismFace: number;
  tick();
  if (loops.length > 1) {
    const holeWires = loops
      .filter((lp) => lp !== outer)
      .map((lp) => kernel.makeWire(lp.map((e) => e.h)));
    prismFace = kernel.addHolesInFace(kernel.makeFace(outerWire), holeWires);
  } else {
    prismFace = kernel.makeFace(outerWire);
  }
  const shift = tMid - tMin;
  const prismFaceAt = kernel.translate(prismFace, -u.x * shift, -u.y * shift, -u.z * shift);
  const span = tMax - tMin;
  const prismSolid = asSolid(kernel, kernel.extrude(prismFaceAt, u.x * span, u.y * span, u.z * span));
  if (!prismSolid) {
    return { stage: STAGE_PRISM, reason: 'prism-build-failed', details: `${axisKey} loops=${loops.length}` };
  }
  // profile face → revolve 2π
  const p3 = (x: number, y: number): V3 => add(add(com, mul(u, x)), mul(dHat, y));
  const profileEdges: number[] = [];
  for (const seg of profile.segments) {
    tick();
    if (seg.kind === 'line') {
      profileEdges.push(kernel.makeLineEdge(p3(seg.x1, seg.y1), p3(seg.x2, seg.y2)));
    } else {
      const arc = seg as DraftArcSegment;
      const sweep = arc.ccw ? norm2pi(arc.endAngle - arc.startAngle) : norm2pi(arc.startAngle - arc.endAngle);
      const thM = arc.startAngle + (arc.ccw ? 1 : -1) * (sweep / 2);
      profileEdges.push(
        kernel.makeArcEdge(
          p3(arc.x1, arc.y1),
          p3(arc.cx + arc.radius * Math.cos(thM), arc.cy + arc.radius * Math.sin(thM)),
          p3(arc.x2, arc.y2),
        ),
      );
    }
  }
  tick();
  const profileFace = kernel.makeFace(kernel.makeWire(profileEdges));
  const revolved = kernel.revolve(profileFace, { point: com, direction: u }, 2 * Math.PI);
  const ring = asSolid(kernel, revolved);
  if (!ring) {
    return { stage: STAGE_REVOLVE, reason: 'revolve-failed', details: axisKey };
  }
  // ---- intersect + constructive check ------------------------------------------
  tick();
  const both = kernel.intersect(prismSolid, ring);
  const nut = asSolid(kernel, both) ?? kernel.getSubShapes(both, 'solid')[0];
  if (!nut) {
    return { stage: STAGE_INTERSECT, reason: 'intersect-failed', details: axisKey };
  }
  const vol = kernel.getVolume(nut);
  if (!(Number.isFinite(vol) && Math.abs(vol - targetVol) <= VOL_REL_TOL * Math.max(1, Math.abs(targetVol)))) {
    return {
      stage: STAGE_VOL,
      reason: 'vol-mismatch',
      details: `${axisKey} vol=${vol.toFixed(6)} vs ${targetVol.toFixed(6)}`,
    };
  }
  const rcom = kernel.getCenterOfMass(nut);
  const comOk =
    Math.abs(rcom.x - com.x) <= VOL_REL_TOL * Math.max(1, Math.abs(com.x)) &&
    Math.abs(rcom.y - com.y) <= VOL_REL_TOL * Math.max(1, Math.abs(com.y)) &&
    Math.abs(rcom.z - com.z) <= VOL_REL_TOL * Math.max(1, Math.abs(com.z));
  if (!comOk) {
    return {
      stage: STAGE_COM,
      reason: 'com-mismatch',
      details: `${axisKey} com=(${rcom.x.toFixed(4)},${rcom.y.toFixed(4)},${rcom.z.toFixed(4)})`,
    };
  }
  // ---- HIT: serialize the plan (2D prism contours in the t_min plane frame) ----
  const yHat = cross(u, dHat);
  const origin = add(com, mul(u, tMin));
  const to2D = (p: V3): Point2 => [dot(sub(p, origin), dHat), dot(sub(p, origin), yHat)];
  const prismContours: DraftContour[] = [];
  for (const loop of loops) {
    const des: DraftEdge[] = [];
    for (const e of loop) {
      if (e.kind === 'line') {
        const a = to2D(e.a);
        const b = to2D(e.b);
        des.push({ a, b, segments: [lineSegment(a, b)] });
      } else if (e.closed) {
        // full-circle loop: canonical two-half-arc form around the in-frame
        // center (0→π→2π — the established full-circle contour form)
        const c = to2D(e.center!);
        const r = e.radius!;
        des.push(
          {
            a: [c[0] + r, c[1]],
            b: [c[0] - r, c[1]],
            segments: [{
              kind: 'arc', cx: c[0], cy: c[1], radius: r,
              startAngle: 0, endAngle: Math.PI, ccw: true,
              x1: c[0] + r, y1: c[1], x2: c[0] - r, y2: c[1],
            }],
          },
          {
            a: [c[0] - r, c[1]],
            b: [c[0] + r, c[1]],
            segments: [{
              kind: 'arc', cx: c[0], cy: c[1], radius: r,
              startAngle: Math.PI, endAngle: 2 * Math.PI, ccw: true,
              x1: c[0] - r, y1: c[1], x2: c[0] + r, y2: c[1],
            }],
          },
        );
      } else {
        // open circle arc: one or two arcs through the thirds point (angle math)
        const c = to2D(e.center!);
        const r = e.radius!;
        const a = to2D(e.a);
        const b = to2D(e.b);
        const m = to2D(e.pt!);
        const th = (p: Point2): number => Math.atan2(p[1] - c[1], p[0] - c[0]);
        const t0 = th(a);
        const lift = (t: number): number => {
          let x = t;
          while (x <= t0 + 1e-12) x += 2 * Math.PI;
          return x;
        };
        const tm = lift(th(m));
        const t1 = lift(th(b));
        const pt = (t: number): Point2 => [c[0] + r * Math.cos(t), c[1] + r * Math.sin(t)];
        const mk = (s: number, t: number): DraftArcSegment => {
          const p1 = pt(s);
          const p2 = pt(t);
          return {
            kind: 'arc', cx: c[0], cy: c[1], radius: r, startAngle: s, endAngle: t, ccw: true,
            x1: p1[0], y1: p1[1], x2: p2[0], y2: p2[1],
          };
        };
        des.push({ a, b, segments: tm < t1 ? [mk(t0, tm), mk(tm, t1)] : [mk(t0, t1)] });
      }
    }
    const chained = chainDraftEdges(des, draftTolerance(des));
    for (const c of chained) prismContours.push(c);
  }
  return {
    stage: 9,
    reason: 'turned-nut',
    details: `${axisKey} loops=${loops.length} profileSegs=${profile.segments.length}`,
    plan: {
      tier: 'turned-nut',
      prismPlane: { origin: tuple(origin), normal: tuple(u), xAxis: tuple(dHat) },
      prismContours,
      prismDir: tuple(mul(u, span)),
      profilePlane: { origin: tuple(com), normal: tuple(nrm), xAxis: tuple(u) },
      profileContour: profile,
      axis: tuple(u),
      at: tuple(com),
      targetVol,
      targetCom: tuple(com),
    },
  };
}

function asSolid(kernel: AnalyticKernel, h: number): number | undefined {
  if (kernel.getShapeType(h) === 'solid') return h;
  const solids = kernel.getSubShapes(h, 'solid');
  return solids.length === 1 ? solids[0] : undefined;
}
