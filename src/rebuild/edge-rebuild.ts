/**
 * P3 raw-shape edge tier (W13/W14): reconstruct a frozen Part::Feature whose
 * saved Shape is a single edge as a direct faijs curve primitive —
 * `cad.edge(p0, p1)` (line), `cad.circleArc(...)` (circle / arc), or
 * `cad.nurbsCurve({ degree, poles, knots, multiplicities })` (untrimmed
 * non-rational, non-periodic B-spline basis curve read from the saved edge) —
 * instead of a frozen L3′ `cad.import_brep`.
 *
 * Static verdict only: the convert-time kernel already has the `.brp` loaded,
 * samples the edge curve analytically / reads its exact NURBS control data; no
 * runtime probe or retry. Anything other than a supported edge (bezier /
 * ellipse, trimmed/rational/periodic B-spline, malformed data, degenerate
 * samples) or a top shape that is not a lone edge returns a gap and keeps the
 * existing census-stable no-solid gap reasons.
 */
export type EdgeVec3 = [number, number, number];

export interface EdgeLineRebuild {
  tier: 'edge';
  kind: 'line';
  p0: EdgeVec3;
  p1: EdgeVec3;
}

export interface EdgeCircleRebuild {
  tier: 'edge';
  kind: 'circle';
  center: EdgeVec3;
  normal: EdgeVec3;
  radius: number;
  /** radians on the faijs script face; datum = faijs circleFrame(normal) */
  startAngle: number;
  endAngle: number;
}

export interface EdgeNurbsRebuild {
  tier: 'edge';
  kind: 'nurbs';
  degree: number;
  poles: EdgeVec3[];
  knots: number[];
  multiplicities: number[];
}

export type EdgeRebuild = EdgeLineRebuild | EdgeCircleRebuild | EdgeNurbsRebuild;

export interface EdgeRebuildGap {
  tier: 'gap';
  reason: string;
}

export interface EdgeKernel {
  getShapeType(handle: number): string;
  getSubShapes(handle: number, type: string): number[];
  curveType(edge: number): string;
  curveParameters(edge: number): { first: number; last: number };
  curvePointAtParam(edge: number, t: number): { x: number; y: number; z: number };
  curveIsClosed?(edge: number): boolean;
  /** Exact NURBS control data of the edge's basis curve (occt-wasm). */
  getNurbsCurveData?(edge: number): EdgeNurbsCurveData | null;
}

export interface EdgeNurbsCurveData {
  degree: number;
  rational?: boolean;
  periodic?: boolean;
  knots: number[];
  multiplicities: number[];
  poles: number[];
  weights?: number[];
}

interface KVec3 {
  x: number;
  y: number;
  z: number;
}

const TWO_PI = 2 * Math.PI;
const TOL = 1e-9;

function vec(p: KVec3): EdgeVec3 {
  return [p.x, p.y, p.z];
}

function finite3(v: EdgeVec3): boolean {
  return v.every((x) => Number.isFinite(x));
}

function sub(a: EdgeVec3, b: EdgeVec3): EdgeVec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function dot(a: EdgeVec3, b: EdgeVec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross(a: EdgeVec3, b: EdgeVec3): EdgeVec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function norm(a: EdgeVec3): number {
  return Math.hypot(a[0], a[1], a[2]);
}

function unit(a: EdgeVec3): EdgeVec3 | undefined {
  const n = norm(a);
  if (!Number.isFinite(n) || n <= TOL) return undefined;
  return [a[0] / n, a[1] / n, a[2] / n];
}

function dist(a: EdgeVec3, b: EdgeVec3): number {
  return norm(sub(a, b));
}

function sameVec(a: EdgeVec3, b: EdgeVec3, tol: number): boolean {
  return dist(a, b) <= tol;
}

/** faijs circleArc angle datum: world +X projected into the circle plane. */
function circleFrame(normal: EdgeVec3): { u: EdgeVec3; v: EdgeVec3 } | undefined {
  const ref: EdgeVec3 = Math.abs(normal[0]) < 0.999 ? [1, 0, 0] : [0, 1, 0];
  const proj: EdgeVec3 = [
    ref[0] - normal[0] * dot(ref, normal),
    ref[1] - normal[1] * dot(ref, normal),
    ref[2] - normal[2] * dot(ref, normal),
  ];
  const u = unit(proj);
  if (!u) return undefined;
  const v = unit(cross(normal, u));
  if (!v) return undefined;
  return { u, v };
}

/**
 * Center/normal of the 3D circle through three ordered samples A,B,C. The
 * normal orientation follows A→B→C, i.e. the edge's increasing-parameter
 * traversal (B is sampled at 1/4 of the parameter range).
 */
function circumcircle(
  a: EdgeVec3,
  b: EdgeVec3,
  c: EdgeVec3,
): { center: EdgeVec3; normal: EdgeVec3; radius: number } | undefined {
  const ab = sub(b, a);
  const ac = sub(c, a);
  const nRaw = cross(ab, ac);
  const normal = unit(nRaw);
  if (!normal) return undefined;
  const e1 = unit(ab);
  if (!e1) return undefined;
  const e2 = unit(cross(normal, e1));
  if (!e2) return undefined;
  const bx = dot(ab, e1);
  const cx = dot(ac, e1);
  const cy = dot(ac, e2);
  if (Math.abs(cy) <= TOL) return undefined;
  const ux = bx / 2;
  const uy = (cx * cx + cy * cy - cx * bx) / (2 * cy);
  const center: EdgeVec3 = [
    a[0] + e1[0] * ux + e2[0] * uy,
    a[1] + e1[1] * ux + e2[1] * uy,
    a[2] + e1[2] * ux + e2[2] * uy,
  ];
  const radius = dist(center, a);
  if (!finite3(center) || !Number.isFinite(radius) || radius <= TOL) return undefined;
  return { center, normal, radius };
}

function norm2pi(angle: number): number {
  let a = angle % TWO_PI;
  if (a < 0) a += TWO_PI;
  return a;
}

export function analyzeSingleEdgeShape(kernel: EdgeKernel, handle: number): EdgeRebuild | EdgeRebuildGap {
  const top = kernel.getShapeType(handle);
  if (top !== 'edge') return { tier: 'gap', reason: `no-solid:edge-top-unsupported:${top}` };
  const edges = kernel.getSubShapes(handle, 'edge');
  if (edges.length !== 1) return { tier: 'gap', reason: 'no-solid:edge-topology-mismatch' };
  const edge = edges[0]!;
  const curve = kernel.curveType(edge);
  if (curve !== 'line' && curve !== 'circle' && curve !== 'bspline') {
    return { tier: 'gap', reason: `no-solid:edge-curve-unsupported:${curve}` };
  }
  const params = kernel.curveParameters(edge);
  if (!Number.isFinite(params.first) || !Number.isFinite(params.last) || params.last <= params.first) {
    return { tier: 'gap', reason: `no-solid:edge-parameters-invalid:${curve}` };
  }
  const span = params.last - params.first;

  if (curve === 'bspline') {
    return analyzeNurbsEdge(kernel, edge, params);
  }

  if (curve === 'line') {
    const a = kernel.curvePointAtParam(edge, params.first);
    const b = kernel.curvePointAtParam(edge, params.last);
    if (!a || !b) return { tier: 'gap', reason: 'no-solid:edge-nonfinite-point:line' };
    const p0 = vec(a);
    const p1 = vec(b);
    if (!finite3(p0) || !finite3(p1)) return { tier: 'gap', reason: 'no-solid:edge-nonfinite-point:line' };
    if (dist(p0, p1) <= TOL) return { tier: 'gap', reason: 'no-solid:edge-degenerate:line' };
    return { tier: 'edge', kind: 'line', p0, p1 };
  }

  // Circle / circular arc: sample the curve at 0, 1/4, 1/2 and 3/4 of the
  // parameter span plus the endpoint; A,B,C at 0/1/4/1/2 fix the circle and
  // orient its normal along the traversal.
  const at = (t: number): EdgeVec3 | undefined => {
    const p = kernel.curvePointAtParam(edge, t);
    if (!p) return undefined;
    const v = vec(p);
    return finite3(v) ? v : undefined;
  };
  const p0 = at(params.first);
  const pQ = at(params.first + span * 0.25);
  const pH = at(params.first + span * 0.5);
  const p1 = at(params.last);
  if (!p0 || !pQ || !pH || !p1) {
    return { tier: 'gap', reason: 'no-solid:edge-nonfinite-point:circle' };
  }
  let circ = circumcircle(p0, pQ, pH);
  if (!circ) {
    // Degenerate sweep where the fixed fractions collide: try the 3/4 sample
    // for small arcs, then refuse if still collinear.
    const p3Q = at(params.first + span * 0.75);
    if (p3Q) circ = circumcircle(p0, pQ, p3Q);
  }
  if (!circ) return { tier: 'gap', reason: 'no-solid:edge-degenerate:circle' };

  const { center, normal, radius } = circ;
  const frame = circleFrame(normal);
  if (!frame) return { tier: 'gap', reason: 'no-solid:edge-frame-undetermined:circle' };
  const angleOf = (p: EdgeVec3): number => {
    const r = sub(p, center);
    return Math.atan2(dot(r, frame.v), dot(r, frame.u));
  };
  const startAngle = angleOf(p0);
  const tol = Math.max(1e-7, radius * 1e-7);
  const closed =
    (typeof kernel.curveIsClosed === 'function' ? kernel.curveIsClosed(edge) : false)
    || (sameVec(p0, p1, tol) && Math.abs(span - TWO_PI) <= 1e-6);
  let sweep: number;
  if (closed) {
    sweep = TWO_PI;
  } else {
    const delta = norm2pi(angleOf(p1) - startAngle);
    // The parameter span is authoritative for a circle (OCCT's circle
    // parameter IS the angle in radians); guard against modulo wraparound on
    // near-full arcs while keeping the sampled geometry frame.
    sweep = delta > TOL ? delta : span;
  }
  if (!Number.isFinite(startAngle) || !Number.isFinite(sweep) || sweep <= TOL || sweep > TWO_PI + 1e-9) {
    return { tier: 'gap', reason: 'no-solid:edge-sweep-invalid:circle' };
  }
  const endAngle = startAngle + Math.min(sweep, TWO_PI);
  return { tier: 'edge', kind: 'circle', center, normal, radius, startAngle, endAngle };
}

/**
 * W14: exact B-spline basis curve rebuild from the saved edge's NURBS data.
 * Only an untrimmed, non-rational, non-periodic basis curve is accepted so
 * `cad.nurbsCurve` reproduces the source edge one-to-one without a trim op.
 * The corpus teardown (90 raw single-edge bspline objects) has 87 full-domain
 * curves, 0 rational, 0 periodic; the 3 trimmed keys edges stay on L3′.
 */
function analyzeNurbsEdge(
  kernel: EdgeKernel,
  edge: number,
  params: { first: number; last: number },
): EdgeNurbsRebuild | EdgeRebuildGap {
  let nd: EdgeNurbsCurveData | null | undefined;
  try {
    nd = kernel.getNurbsCurveData?.(edge) ?? null;
  } catch {
    return { tier: 'gap', reason: 'no-solid:edge-nurbs-data-unreadable:bspline' };
  }
  if (!nd) return { tier: 'gap', reason: 'no-solid:edge-nurbs-data-unavailable:bspline' };
  if (nd.rational === true || (Array.isArray(nd.weights) && nd.weights.length > 0)) {
    return { tier: 'gap', reason: 'no-solid:edge-nurbs-rational-unsupported:bspline' };
  }
  if (nd.periodic === true) {
    return { tier: 'gap', reason: 'no-solid:edge-nurbs-periodic-unsupported:bspline' };
  }
  const degree = nd.degree;
  const flatPoles = nd.poles;
  const knots = nd.knots;
  const multiplicities = nd.multiplicities;
  if (
    !Number.isInteger(degree) || degree < 1
    || !Array.isArray(flatPoles) || flatPoles.length === 0 || flatPoles.length % 3 !== 0
    || !flatPoles.every((v) => Number.isFinite(v))
    || !Array.isArray(knots) || knots.length < 2 || !knots.every((v) => Number.isFinite(v))
    || !Array.isArray(multiplicities) || multiplicities.length !== knots.length
  ) {
    return { tier: 'gap', reason: 'no-solid:edge-nurbs-data-invalid:bspline' };
  }
  for (let i = 1; i < knots.length; i++) {
    if (!(knots[i]! > knots[i - 1]!)) {
      return { tier: 'gap', reason: 'no-solid:edge-nurbs-data-invalid:bspline' };
    }
  }
  let multSum = 0;
  for (const m of multiplicities) {
    if (!Number.isInteger(m) || m < 1 || m > degree + 1) {
      return { tier: 'gap', reason: 'no-solid:edge-nurbs-data-invalid:bspline' };
    }
    multSum += m;
  }
  const poleCount = flatPoles.length / 3;
  if (multSum !== degree + poleCount + 1) {
    return { tier: 'gap', reason: 'no-solid:edge-nurbs-data-invalid:bspline' };
  }
  const kmin = knots[0]!;
  const kmax = knots[knots.length - 1]!;
  const eps = 1e-9 * Math.max(1, Math.abs(kmin), Math.abs(kmax));
  if (Math.abs(params.first - kmin) > eps || Math.abs(params.last - kmax) > eps) {
    return { tier: 'gap', reason: 'no-solid:edge-nurbs-trimmed:bspline' };
  }
  const poles: EdgeVec3[] = [];
  for (let i = 0; i < flatPoles.length; i += 3) {
    const p: EdgeVec3 = [flatPoles[i]!, flatPoles[i + 1]!, flatPoles[i + 2]!];
    if (!finite3(p)) return { tier: 'gap', reason: 'no-solid:edge-nurbs-data-invalid:bspline' };
    poles.push(p);
  }
  return { tier: 'edge', kind: 'nurbs', degree, poles, knots: [...knots], multiplicities: [...multiplicities] };
}
