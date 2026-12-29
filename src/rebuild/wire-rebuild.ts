/**
 * P3-1 — raw `Part::Feature` planar wire / edge L2 rebuild plan.
 *
 * Static convert-time walk of a no-solid frozen shape:
 *
 *  · every edge must be an exact curve kind the faijs profile layer supports
 *    (`line` / `circle` / `bezier` / `bspline`) — unsupported curves are an
 *    explicit gap, never tessellated;
 *  · all sampled edge points + NURBS control poles must fit one plane within
 *    the tolerance-aware planar gate (`1e-4 + 1e-5 * extent`);
 *  · every wire's edges are projected into that plane's deterministic frame and
 *    chained with the same `DraftContour` model `draft-draw.ts` emits
 *    (`line` / `arc` / `spline` segments preserve curve identity, no
 *    approximation);
 *  · the returned `wire` tier is emitted as `cad.sketchOnPlane(..., as:'wire')`.
 *    Constructive verification (same-kernel equivalence certificate) runs in
 *    convert.ts before any code ships — a failed gate rewrites the plan to an
 *    explicit `emit-chain-unsupported:*` gap (L3′ fallback).
 */
import {
  chainDraftEdges,
  draftTolerance,
  readDraftEdge,
  type DraftContour,
  type DraftEdge,
  type DraftKernel,
  type PointMapper,
} from '../draft-draw.js';

export type WireVec3 = [number, number, number];

export interface WireRebuild {
  tier: 'wire';
  /** plane frame the contours are expressed in (sketchOnPlane plane) */
  plane: { origin: WireVec3; normal: WireVec3; xAxis: WireVec3 };
  /** open or closed contours, one chain per source wire */
  contours: DraftContour[];
}

export interface WireRebuildGap {
  tier: 'gap';
  reason: string;
}

/** Kernel surface used by this analyzer (subset of AnalyticKernel). */
export interface WireKernel {
  getShapeType(shape: number): string;
  getSubShapes(shape: number, type: string): number[];
  curveType(edge: number): string;
  curveParameters(edge: number): { first: number; last: number };
  curvePointAtParam(edge: number, param: number): { x: number; y: number; z: number };
  curveIsClosed?(edge: number): boolean;
  getNurbsCurveData?(edge: number): {
    degree: number;
    rational?: boolean;
    periodic?: boolean;
    knots: number[];
    multiplicities: number[];
    poles: number[];
    weights?: number[];
  } | null;
}

interface P3 {
  x: number;
  y: number;
  z: number;
}

const EXACT_WIRE_CURVES = new Set(['line', 'circle', 'bezier', 'bspline']);

function sub(a: P3, b: P3): WireVec3 {
  return [a.x - b.x, a.y - b.y, a.z - b.z];
}

function dot(a: WireVec3, b: WireVec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross(a: WireVec3, b: WireVec3): WireVec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function norm(a: WireVec3): number {
  return Math.hypot(a[0], a[1], a[2]);
}

function unit(a: WireVec3): WireVec3 | undefined {
  const n = norm(a);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return [a[0] / n, a[1] / n, a[2] / n];
}

function dist(a: P3, b: P3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function readEdgeSamples(kernel: WireKernel, edge: number, curveKind: string): { points: P3[] } | WireRebuildGap {
  const points: P3[] = [];
  const { first, last } = kernel.curveParameters(edge);
  const span = last - first;
  const params = span === 0
    ? [first]
    : [first, first + span * 0.25, first + span * 0.5, first + span * 0.75, last];
  for (const t of params) {
    const p = kernel.curvePointAtParam(edge, t);
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z)) {
      return { tier: 'gap', reason: `no-solid:wire-nonfinite-point:${curveKind}` };
    }
    points.push({ x: p.x, y: p.y, z: p.z });
  }
  if (curveKind === 'bezier' || curveKind === 'bspline') {
    let nr: ReturnType<NonNullable<WireKernel['getNurbsCurveData']>> = null;
    try {
      nr = kernel.getNurbsCurveData?.(edge) ?? null;
    } catch {
      nr = null;
    }
    if (!nr || nr.poles.length < 6) {
      return { tier: 'gap', reason: `no-solid:wire-nurbs-data-unavailable:${curveKind}` };
    }
    for (let i = 0; i + 2 < nr.poles.length; i += 3) {
      const x = nr.poles[i]!;
      const y = nr.poles[i + 1]!;
      const z = nr.poles[i + 2]!;
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
        return { tier: 'gap', reason: `no-solid:wire-nonfinite-pole:${curveKind}` };
      }
      points.push({ x, y, z });
    }
  }
  return { points };
}

/**
 * Analyze a no-solid wire / edge / compound-of-wires shape for the planar wire
 * tier. Pure static classification; no emission side effects.
 */
export function analyzePlanarWireShape(kernel: WireKernel, handle: number): WireRebuild | WireRebuildGap {
  const top = kernel.getShapeType(handle);
  // Only pure wire objects and compounds made solely of wires are representable
  // as `sketchOnPlane(..., as:'wire')` with identical topology. A bare edge /
  // edge-only compound would come back as a wire (wires=1, edges unchanged),
  // failing the same-kernel topology gate and FreeCAD parity root shape.
  if (top !== 'wire' && top !== 'compound') {
    return { tier: 'gap', reason: `no-solid:wire-top-unsupported:${top}` };
  }
  const allEdges = kernel.getSubShapes(handle, 'edge');
  if (allEdges.length === 0) return { tier: 'gap', reason: `no-solid:${top}` };

  // Group edges by TopAbs wire when wire topology exists. A compound of wires
  // keeps one contour chain per wire; reject any loose edge not covered by a
  // wire (otherwise emission would silently drop geometry) and reject an
  // edge-only compound (same topology mismatch as a bare edge).
  let wires: number[] = [];
  try {
    wires = kernel.getSubShapes(handle, 'wire');
  } catch {
    wires = [];
  }
  if (wires.length === 0) {
    return { tier: 'gap', reason: `no-solid:wire-topology-missing:${top}` };
  }
  const groups: number[][] = [];
  let coveredEdges = 0;
  for (const w of wires) {
    let es: number[] = [];
    try {
      es = kernel.getSubShapes(w, 'edge');
    } catch {
      es = [];
    }
    if (es.length === 0) {
      return { tier: 'gap', reason: 'no-solid:wire-empty' };
    }
    if (top === 'wire' && es.length !== allEdges.length) {
      return { tier: 'gap', reason: 'no-solid:wire-edge-coverage-mismatch' };
    }
    coveredEdges += es.length;
    groups.push(es);
  }
  if (top === 'compound' && coveredEdges !== allEdges.length) {
    return { tier: 'gap', reason: 'no-solid:wire-compound-loose-edges' };
  }
  const perWire = true;

  // Exact-curve-only gate + sample collection for the plane fit.
  const samplePoints: P3[] = [];
  for (const edges of groups) {
    for (const edge of edges) {
      let kind: string;
      try {
        kind = kernel.curveType(edge);
      } catch {
        return { tier: 'gap', reason: 'no-solid:wire-edge-unreadable:curve-type' };
      }
      if (!EXACT_WIRE_CURVES.has(kind)) {
        return { tier: 'gap', reason: `no-solid:wire-curve-unsupported:${kind}` };
      }
      const sampled = readEdgeSamples(kernel, edge, kind);
      if ('tier' in sampled) return sampled;
      samplePoints.push(...sampled.points);
    }
  }
  if (samplePoints.length === 0) return { tier: 'gap', reason: 'no-solid:wire-degenerate' };

  // Toolbox extents for the tolerance-aware planarity gate.
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const p of samplePoints) {
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
    minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z);
  }
  const extent = Math.max(maxX - minX, maxY - minY, maxZ - minZ, 1e-9);
  const planarTol = 1e-4 + 1e-5 * extent;

  const centroid: P3 = {
    x: samplePoints.reduce((s, p) => s + p.x, 0) / samplePoints.length,
    y: samplePoints.reduce((s, p) => s + p.y, 0) / samplePoints.length,
    z: samplePoints.reduce((s, p) => s + p.z, 0) / samplePoints.length,
  };
  let far = samplePoints[0]!;
  let farDist = 0;
  for (const p of samplePoints) {
    const d = dist(p, centroid);
    if (d > farDist) { farDist = d; far = p; }
  }
  if (farDist <= 1e-12) return { tier: 'gap', reason: 'no-solid:wire-degenerate' };
  const v1 = unit(sub(far, centroid));
  if (!v1) return { tier: 'gap', reason: 'no-solid:wire-degenerate' };

  let bestPerp = 0;
  let bestPerpVec: WireVec3 = [0, 0, 0];
  for (const p of samplePoints) {
    const w = sub(p, centroid);
    const along = dot(w, v1);
    const perp: WireVec3 = [w[0] - along * v1[0], w[1] - along * v1[1], w[2] - along * v1[2]];
    const d = norm(perp);
    if (d > bestPerp) { bestPerp = d; bestPerpVec = perp; }
  }

  let normal: WireVec3 | undefined;
  let origin: WireVec3;
  if (bestPerp <= 1e-9 * Math.max(1, extent)) {
    // Collinear wire (single line / collinear chain): any plane containing the
    // line works. Pick a deterministic perpendicular normal from a world axis.
    const ref: WireVec3 = Math.abs(v1[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    normal = unit(cross(v1, ref));
    if (!normal) return { tier: 'gap', reason: 'no-solid:wire-frame-undetermined' };
    origin = [samplePoints[0]!.x, samplePoints[0]!.y, samplePoints[0]!.z];
  } else {
    normal = unit(cross(v1, bestPerpVec));
    if (!normal) return { tier: 'gap', reason: 'no-solid:wire-frame-undetermined' };
    origin = [centroid.x, centroid.y, centroid.z];
    // Verify every sample (including spline control poles) stays within the
    // planar gate; poles also bound the whole NURBS curve by convex hull.
    for (const p of samplePoints) {
      const d = Math.abs(dot(sub(p, centroid), normal));
      if (d > planarTol) return { tier: 'gap', reason: 'no-solid:wire-not-planar' };
    }
  }
  const xAxis = v1;
  const yAxis = cross(normal, xAxis);
  const mapPoint: PointMapper = (x, y, z) => {
    const rel: WireVec3 = [x - origin[0], y - origin[1], z - origin[2]];
    return [dot(rel, xAxis), dot(rel, yAxis)];
  };

  const draftKernel = kernel as unknown as DraftKernel;
  const contours: DraftContour[] = [];
  for (const edges of groups) {
    const pieces: DraftEdge[] = [];
    for (const edge of edges) {
      let kind: string;
      try {
        kind = kernel.curveType(edge);
      } catch {
        return { tier: 'gap', reason: 'no-solid:wire-edge-unreadable:curve-type' };
      }
      const piece = readDraftEdge(draftKernel, edge, mapPoint);
      if (!piece) return { tier: 'gap', reason: `no-solid:wire-edge-unreadable:${kind}` };
      pieces.push(piece);
    }
    const chained = chainDraftEdges(pieces, draftTolerance(pieces));
    if (chained.length === 0) return { tier: 'gap', reason: 'no-solid:wire-unchained' };
    if (perWire && chained.length !== 1) {
      return { tier: 'gap', reason: 'no-solid:wire-split-contours' };
    }
    contours.push(...chained);
  }
  if (contours.length === 0) return { tier: 'gap', reason: 'no-solid:wire-unchained' };

  return {
    tier: 'wire',
    plane: { origin, normal, xAxis },
    contours,
  };
}
