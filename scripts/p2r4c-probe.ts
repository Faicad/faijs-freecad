/**
 * P2-R4 T-C G1 probe — the revolve∩prism family (DIN 934 turned nuts;
 * plan docs/plans/2026-11-15-p2r4-multiop-emit-chains.md §3.1, 2026-11-16).
 *
 * The eight G1-A reclassified targets (TO3/TO220/Respirador DIN 934 nuts)
 * refused every tier with `unconsumed-cone`: their crown cones flare from
 * the inscribed-circle cap rim out to the hex vertices (cone∩wall =
 * hyperbola edges), their hole flares are coaxial cones (15°-from-face M3 /
 * 45° M5) — no prism/stacked tier can consume them, but they are exactly
 *
 *     prism(hex cross-section) ∩ revolve(closed ring profile, 2π)
 *
 * Mechanism (all raw-kernel, convert-time static, constructive vol+COM 1e-6):
 *  1. axis candidates — anti-parallel plane-group normals through the COM
 *     (the caps ⊥ axis form the pair; budgets candidates ≤ 16, faces ≤ 96);
 *  2. mid-section ⊥ u at t_mid = (t_min+t_max)/2 (vertex extent from edge
 *     endpoints): chain loops (line/circle only) → the prism cross-section;
 *     the OUTER loop's farthest-from-axis vertex fixes the corner azimuth d̂;
 *  3. profile section ∥ u through the axis and d̂: project to (t, r), keep
 *     r ≥ 0, chain — exactly ONE closed contour = the ring profile;
 *  4. rebuild: prism face (outer loop + punched inner loops) translated to
 *     t_min, extruded the full extent; profile face revolved 2π; INTERSECT;
 *  5. constructive check vol+COM vs the frozen solid at 1e-6 rel — the
 *     plane-chamfer lookalikes (chamfered box, T-A hex nut) fail exactly
 *     here (revolved plane-chamfer lines are cones, volumes differ).
 *
 * Selftest fixtures (p2r3-generate-fixtures.ts): turned-hex-nut-45/-15 HIT;
 * countersink-plate HIT (dual-hit — at landing stacked runs first, zero
 * census drift); chamfered-box / hex-chamfer-nut / stepped-plate MISS.
 *
 * Usage: node node_modules/tsx/dist/cli.mjs scripts/p2r4c-probe.ts [--only substr]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { unzipSync, strFromU8 } from 'fflate';
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';
import { parseDocumentXml } from '../src/document.js';
import { isOk } from '@faicad/faijs/api/result';
import {
  arcSegment,
  chainDraftEdges,
  draftTolerance,
  lineSegment,
} from '../src/draft-draw.js';
import type { DraftArcSegment, DraftContour, DraftEdge, DraftSegment, Point2 } from '../src/draft-draw.js';

interface V3 {
  x: number;
  y: number;
  z: number;
}

interface K {
  fromBREP(t: string): number;
  getSubShapes(h: number, t: string): number[];
  getShapeType(h: number): string;
  surfaceType(f: number): string;
  surfaceNormal(f: number, u: number, v: number): V3;
  uvBounds(f: number): { uMin: number; uMax: number; vMin: number; vMax: number };
  getSurfaceArea(f: number): number;
  getVolume(h: number): number;
  getCenterOfMass(h: number): V3;
  extrude(h: number, dx: number, dy: number, dz: number): number;
  translate(shape: number, dx: number, dy: number, dz: number): number;
  intersect(a: number, b: number): number;
  sectionPlane(shape: number, origin: V3, normal: V3): number;
  makeLineEdge(a: V3, b: V3): number;
  makeArcEdge(a: V3, m: V3, b: V3): number;
  makeWire(edges: number[]): number;
  makeFace(wire: number): number;
  addHolesInFace(face: number, holeWires: number[]): number;
  revolve(shape: number, axis: { point: V3; direction: V3 }, angleRad: number): number;
  curveType(e: number): string;
  curveParameters(e: number): { first: number; last: number };
  curvePointAtParam(e: number, t: number): V3;
  release(h: number): void;
  checkpoint(): number;
  releaseSince(mark: number): void;
}

const kernel = (await initOcctWasm()) as never as K;
const ONLY = process.argv.includes('--only')
  ? (process.argv[process.argv.indexOf('--only') + 1] ?? '')
  : '';

// budgets — static verdicts, machine-independent
const FACES_BUDGET = 96;
const CANDIDATES_BUDGET = 16;
const LOOPS_BUDGET = 8;
const PROFILE_EDGES_BUDGET = 96;
const OPS_BUDGET = 64;
const VOL_REL_TOL = 1e-6;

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

function faceNormal(f: number): V3 | undefined {
  const uv = kernel.uvBounds(f);
  return unit(kernel.surfaceNormal(f, (uv.uMin + uv.uMax) / 2, (uv.vMin + uv.vMax) / 2));
}

function asSolid(h: number): number | undefined {
  if (kernel.getShapeType(h) === 'solid') return h;
  const solids = kernel.getSubShapes(h, 'solid');
  return solids.length === 1 ? solids[0] : undefined;
}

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

function circleGeom(e: number): { center: V3; radius: number; a: V3; b: V3; pt: V3 } | undefined {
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

function sectionEdges(solid: number, origin: V3, normal: V3): { edges: EGeom[]; other: number } {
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
      const g = circleGeom(h);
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

function norm2pi(x: number): number {
  const t = x % (2 * Math.PI);
  return t < 0 ? t + 2 * Math.PI : t;
}

/** plan payload of a HIT — the G2 emit rehearsal input (fit serialization). */
interface TurnedFit {
  tag: string;
  axis: V3;
  at: V3;
  tMin: number;
  tMax: number;
  corner: V3;
  targetVol: number;
  prismContours: DraftContour[];
  profileContour: DraftContour;
}

interface StageResult {
  stage: number;
  reason: string;
  details: string;
  fit?: TurnedFit;
}

// stage progress order (the best-progressed candidate's miss is reported)
const STAGE_MID = 1;
const STAGE_CORNER = 2;
const STAGE_PROFILE = 3;
const STAGE_PRISM = 4;
const STAGE_REVOLVE = 5;
const STAGE_INTERSECT = 6;
const STAGE_VOL = 7;
const STAGE_COM = 8;

/**
 * One solid: try every anti-parallel plane-group axis candidate; each
 * attempt is a full constructive rebuild inside a checkpoint pair; the
 * FIRST candidate whose rebuilt solid matches vol+COM at 1e-6 wins.
 */
function tryTurnedIntersectPrism(solid: number): StageResult {
  const targetVol = kernel.getVolume(solid);
  if (!Number.isFinite(targetVol) || targetVol <= 0) {
    return { stage: 0, reason: 'degenerate-volume', details: '-' };
  }
  const tcom = kernel.getCenterOfMass(solid);
  const com: V3 = tcom;
  const faces = kernel.getSubShapes(solid, 'face');
  if (faces.length > FACES_BUDGET) {
    return { stage: 0, reason: 'budget-faces', details: `faces=${faces.length}` };
  }
  // axis candidates: anti-parallel plane-group normals, sorted by
  // (−group size, first seen) — deterministic
  const groups: { n: V3; count: number; seen: number; anti: boolean }[] = [];
  outer: for (let fi = 0; fi < faces.length; fi++) {
    const f = faces[fi]!;
    if (kernel.surfaceType(f) !== 'plane') continue;
    const n = faceNormal(f);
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
    return { stage: 0, reason: 'no-axis-candidate', details: `groups=${groups.length}` };
  }
  // vertex extent along each candidate: from edge endpoints
  let best: StageResult | undefined;
  let ops = 0;
  for (const cand of candidates) {
    const u = cand.n;
    const mark = kernel.checkpoint();
    try {
      const r = tryAxis(solid, com, u, targetVol, () => {
        ops++;
        if (ops > OPS_BUDGET) throw new Error('ops-budget');
      });
      if (r.stage === 9) return r;
      if (!best || r.stage > best.stage) best = r;
    } catch {
      const r: StageResult = { stage: 0, reason: 'kernel-error', details: `axis=(${u.x},${u.y},${u.z})` };
      if (!best || r.stage >= best.stage) best = r;
    } finally {
      kernel.releaseSince(mark);
    }
    if (ops > OPS_BUDGET) {
      return best ?? { stage: 0, reason: 'ops-budget', details: `ops=${ops}` };
    }
  }
  return best ?? { stage: 0, reason: 'no-axis-candidate', details: '-' };
}

function tryAxis(
  solid: number,
  com: V3,
  u: V3,
  targetVol: number,
  tick: () => void,
): StageResult {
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
  const mid = sectionEdges(solid, add(com, mul(u, tMid)), u);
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
  const prof = sectionEdges(solid, com, nrm);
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
  const wires: number[] = [];
  for (const loop of loops) {
    tick();
    wires.push(kernel.makeWire(loop.map((e) => e.h)));
  }
  const outerWire = kernel.makeWire(outer.map((e) => e.h));
  const innerWires = wires.filter((w) => w !== outerWire && !outer!.some((e) => e.h === w));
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
  const prismSolid = asSolid(kernel.extrude(prismFaceAt, u.x * span, u.y * span, u.z * span));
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
  const ring = asSolid(revolved);
  if (!ring) {
    return { stage: STAGE_REVOLVE, reason: 'revolve-failed', details: axisKey };
  }
  // ---- intersect + constructive check ------------------------------------------
  tick();
  const both = kernel.intersect(prismSolid, ring);
  const nut = asSolid(both) ?? kernel.getSubShapes(both, 'solid')[0];
  if (!nut) {
    return { stage: STAGE_INTERSECT, reason: 'intersect-failed', details: axisKey };
  }
  const vol = kernel.getVolume(nut);
  if (!(Number.isFinite(vol) && Math.abs(vol - targetVol) <= VOL_REL_TOL * Math.max(1, Math.abs(targetVol)))) {
    return {
      stage: STAGE_VOL,
      reason: 'vol-mismatch',
      details: `${axisKey} vol=${vol.toFixed(6)} vs ${targetVol.toFixed(6)} (d=${(Math.abs(vol - targetVol) / Math.max(1, Math.abs(targetVol))).toExponential(2)})`,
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
      details: `${axisKey} com=(${rcom.x.toFixed(4)},${rcom.y.toFixed(4)},${rcom.z.toFixed(4)}) vs (${com.x.toFixed(4)},${com.y.toFixed(4)},${com.z.toFixed(4)})`,
    };
  }
  // ---- HIT: serialize the fit (2D prism contours in the t_min plane frame) ------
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
    reason: 'turned-intersect-prism',
    details: `${axisKey} loops=${loops.length} profileSegs=${profile.segments.length} vol=${vol.toFixed(6)}`,
    fit: {
      tag: '',
      axis: u,
      at: com,
      tMin,
      tMax,
      corner: dHat,
      targetVol,
      prismContours,
      profileContour: profile,
    },
  };
}

// ---- selftest -------------------------------------------------------------------

const SELFTEST: Array<[string, 'hit' | 'miss']> = [
  ['solid-turned-hex-nut-45.brp', 'hit'],
  ['solid-turned-hex-nut-15.brp', 'hit'],
  ['solid-countersink-plate.brp', 'hit'], // dual-hit: stacked wins at landing (tier order)
  ['solid-chamfered-box.brp', 'miss'], // plane chamfers: revolved lines are cones → vol mismatch
  ['solid-hex-chamfer-nut.brp', 'miss'], // T-A family: planar chamfers + straight hole
  ['solid-stepped-chamfer-plate.brp', 'miss'], // T-A family: stepped rectangular ledges
];

let selfFail = 0;
const FITS: TurnedFit[] = [];
for (const [name, expect] of SELFTEST) {
  const shape = kernel.fromBREP(readFileSync(`test/fixtures/p2r3/${name}`, 'utf8'));
  const solid = asSolid(shape) ?? kernel.getSubShapes(shape, 'solid')[0]!;
  const r = tryTurnedIntersectPrism(solid);
  const ok = (r.stage === 9) === (expect === 'hit');
  if (!ok) selfFail++;
  if (r.fit) {
    r.fit.tag = name.replace(/\.brp$/, '');
    FITS.push(r.fit);
  }
  console.log(`${ok ? 'OK  ' : 'FAIL'} selftest ${name}: ${r.stage === 9 ? 'HIT' : 'MISS'} (${r.reason}) ${r.details}${r.fit ? ` loopsContours=${r.fit.prismContours.length} profileSegs=${r.fit.profileContour.segments.length}` : ''}`);
}
if (selfFail > 0) {
  console.error(`\nselftest failures: ${selfFail}`);
  process.exit(1);
}

// ---- real targets -----------------------------------------------------------------

const CORPUS = 'C:/my/F-cad/FreeCAD-library';
const TARGET_PAIRS: Array<[string, string]> = [
  ['Electronics Parts/Heatsinks/TO3_on_heatsink_SK88.FCStd', 'Nut002001'],
  ['Electronics Parts/Heatsinks/TO3_on_heatsink_SK88.FCStd', 'Nut003001'],
  ['Electronics Parts/Semiconductors/TO220_on_SK09.FCStd', 'Nut001'],
  ['Medical Parts/01 Biomedical/Respirador ResistenciaTeam/Respirador ResistenciaTeam.FCStd', 'Part__Feature013'],
  ['Medical Parts/01 Biomedical/Respirador ResistenciaTeam/Respirador ResistenciaTeam.FCStd', 'Part__Feature015'],
  ['Medical Parts/01 Biomedical/Respirador ResistenciaTeam/Respirador ResistenciaTeam.FCStd', 'Part__Feature016'],
  ['Medical Parts/01 Biomedical/Respirador ResistenciaTeam/Respirador ResistenciaTeam.FCStd', 'Part__Feature017'],
  ['Medical Parts/01 Biomedical/Respirador ResistenciaTeam/Respirador ResistenciaTeam.FCStd', 'Part__Feature018'],
];

const base = (p: string): string => p.replace(/\\/g, '/').split('/').pop() ?? p;
const byFile = new Map<string, Uint8Array>();
const out: string[] = ['family\tfile\tobject\thit\treason\tdetails'];
let hits = 0;
for (const [rel, objName] of TARGET_PAIRS) {
  const file = `${CORPUS}/${rel}`;
  const b = base(file);
  if (ONLY && !b.includes(ONLY) && !objName.includes(ONLY)) continue;
  let zip = byFile.get(file);
  if (!zip) {
    zip = unzipSync(new Uint8Array(readFileSync(file)));
    byFile.set(file, zip);
  }
  const docXml = zip['Document.xml'] ? strFromU8(zip['Document.xml']) : '';
  const parsed = await parseDocumentXml(docXml);
  if (!isOk(parsed)) {
    out.push(`turned-nut\t${b}\t${objName}\tERR\tparse-failed\t-`);
    continue;
  }
  const obj = parsed.value.objects.find((o) => o.name === objName);
  const shapeFile = obj?.properties.get('Shape')?.children[0]?.attributes['file'];
  if (!obj || !shapeFile || !zip[shapeFile]) {
    out.push(`turned-nut\t${b}\t${objName}\tERR\tshape-missing\t-`);
    continue;
  }
  const shape = kernel.fromBREP(strFromU8(zip[shapeFile]));
  const solids = kernel.getSubShapes(shape, 'solid');
  if (solids.length !== 1) {
    console.log(`SKIP ${b} :: ${objName} — solids=${solids.length}`);
    out.push(`turned-nut\t${b}\t${objName}\tmiss\tsolid-count\t solids=${solids.length}`);
    continue;
  }
  const r = tryTurnedIntersectPrism(solids[0]!);
  const hit = r.stage === 9;
  if (hit) hits++;
  if (hit && r.fit) {
    r.fit.tag = `${b.replace(/\.FCStd$/i, '')}::${objName}`;
    FITS.push(r.fit);
  }
  console.log(`${hit ? 'HIT ' : 'MISS'} ${b} :: ${objName} - ${r.reason} | ${r.details}`);
  out.push(`turned-nut\t${b}\t${objName}\t${hit ? 'hit' : 'miss'}\t${r.reason}\t${r.details}`);
}
writeFileSync('out/p2r4c-probe.tsv', out.join('\n'), 'utf8');
console.log(`\n=== T-C real hit rate: ${hits}/${TARGET_PAIRS.length} ===`);
writeFileSync(
  'out/p2r4c-fits.jsonl',
  FITS.map((f) =>
    JSON.stringify({
      tag: f.tag,
      axis: [f.axis.x, f.axis.y, f.axis.z],
      at: [f.at.x, f.at.y, f.at.z],
      tMin: f.tMin,
      tMax: f.tMax,
      corner: [f.corner.x, f.corner.y, f.corner.z],
      targetVol: f.targetVol,
      prismContours: f.prismContours,
      profileContour: f.profileContour,
    }),
  ).join('\n') + '\n',
  'utf8',
);
console.log(`fits dumped: ${FITS.length} -> out/p2r4c-fits.jsonl`);
