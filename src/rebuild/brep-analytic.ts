/**
 * P2-F1 — Part::Feature L2 analytic rebuild (plan
 * `docs/plans/2026-11-13-p2f1-part-feature-brep-analytic.md`).
 *
 * Convert-time kernel walk of a frozen `Shape` .brp member (the sanctioned
 * static-read pattern of `draft-draw.ts` / `resolveMirrorPlaneFace` — no
 * run-time attempts, every verdict decided before emission):
 *
 *  · tier `prism` — the solid is a prism of one of its planar faces. The
 *    verdict is CONSTRUCTIVELY verified: the candidate face is extruded in
 *    the kernel at convert time and the volumes must match to 1e-6 relative,
 *    so a mis-classified shape can never ship. Emission data: the cap face's
 *    contours (analytic line/arc `DraftSegment`s — bspline edges keep their
 *    identity by refusing the tier, never tessellated) in the cap plane
 *    frame, plus the verified global extrude vector.
 *  · tier `gap` — everything else, with an explicit machine-readable reason.
 *
 * Revolute (tier R) is deliberately NOT implemented yet; revolute solids
 * report `tier:unsupported-surface` until that lands.
 */
import {
  arcSegment,
  chainDraftEdges,
  lineSegment,
  type DraftContour,
  type DraftEdge,
  type DraftSegment,
  type Point2,
} from '../draft-draw.js';

/** Structural view of the occt wasm kernel this module reads (convert time). */
export interface AnalyticKernel {
  fromBREP(text: string): number;
  getSubShapes(shape: number, type: string): number[];
  surfaceType(face: number): string;
  surfaceNormal(face: number, u: number, v: number): { x: number; y: number; z: number };
  uvBounds(face: number): { uMin: number; uMax: number; vMin: number; vMax: number };
  getSurfaceCenterOfMass(face: number): { x: number; y: number; z: number };
  getVolume(shape: number): number;
  extrude(shape: number, dx: number, dy: number, dz: number): number;
  curveType(edge: number): string;
  curveParameters(edge: number): { first: number; last: number };
  curvePointAtParam(edge: number, param: number): { x: number; y: number; z: number };
  release(shape: number): void;
}

type Vec3 = [number, number, number];

/** Rebuild plan for a verified prism (L2 `rebuilt`). */
export interface PrismRebuild {
  tier: 'prism';
  /** cap-plane frame the contours are expressed in (sketchOnPlane plane) */
  plane: { origin: Vec3; normal: Vec3; xAxis: Vec3 };
  /** closed contours of the cap face, outer + holes, doc order */
  contours: DraftContour[];
  /** verified GLOBAL extrude vector (length == prism height) */
  dir: Vec3;
}

/** Explicit non-rebuildable verdict (KNOWN-GAP; never a silent bake). */
export interface RebuildGap {
  tier: 'gap';
  reason: string;
}

export type PartFeatureRebuild = PrismRebuild | RebuildGap;

const VOL_REL_TOL = 1e-6;

function sub(a: { x: number; y: number; z: number }, b: Vec3): Vec3 {
  return [a.x - b[0], a.y - b[1], a.z - b[2]];
}

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function norm3(a: Vec3): number {
  return Math.hypot(a[0], a[1], a[2]);
}

function unit(a: Vec3): Vec3 | undefined {
  const n = norm3(a);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return [a[0] / n, a[1] / n, a[2] / n];
}

/**
 * Analyze one frozen Part::Feature `Shape` .brp for analytic rebuild.
 *
 * @param kernel - the occt wasm kernel (convert-time instance).
 * @param brpText - the raw `.brp` member text.
 * @returns the rebuild plan: verified prism data, or an explicit gap.
 */
export function analyzePartFeatureBrp(kernel: AnalyticKernel, brpText: string): PartFeatureRebuild {
  const handle = kernel.fromBREP(brpText);
  if (!handle) return { tier: 'gap', reason: 'brep-load-failed' };
  try {
    const solids = kernel.getSubShapes(handle, 'solid');
    if (solids.length === 0) return { tier: 'gap', reason: 'no-solid' };
    if (solids.length > 1) return { tier: 'gap', reason: `solid-count:${solids.length}` };
    const solid = solids[0]!;
    const targetVol = kernel.getVolume(solid);
    if (!Number.isFinite(targetVol) || targetVol <= 0) {
      return { tier: 'gap', reason: 'degenerate-volume' };
    }
    const faces = kernel.getSubShapes(solid, 'face');
    // planar faces with their geometric frame (center + normal)
    const planes: { face: number; center: Vec3; normal: Vec3 }[] = [];
    for (const f of faces) {
      if (kernel.surfaceType(f) !== 'plane') continue;
      const c = kernel.getSurfaceCenterOfMass(f);
      const center: Vec3 = [c.x, c.y, c.z];
      const uv = kernel.uvBounds(f);
      const n = kernel.surfaceNormal(f, (uv.uMin + uv.uMax) / 2, (uv.vMin + uv.vMax) / 2);
      const normal = unit([n.x, n.y, n.z]);
      if (normal) planes.push({ face: f, center, normal });
    }
    // candidate cap pairs: anti-parallel normals, positive separation
    for (let i = 0; i < planes.length; i++) {
      const a = planes[i]!;
      for (let j = i + 1; j < planes.length; j++) {
        const b = planes[j]!;
        if (dot(a.normal, b.normal) > -0.999999) continue;
        const d = Math.abs(dot(sub({ x: b.center[0], y: b.center[1], z: b.center[2] }, a.center), a.normal));
        if (!Number.isFinite(d) || d <= 1e-6) continue;
        for (const s of [1, -1]) {
          const dir: Vec3 = [s * a.normal[0] * d, s * a.normal[1] * d, s * a.normal[2] * d];
          const cand = kernel.extrude(a.face, dir[0], dir[1], dir[2]);
          if (!cand) continue;
          const vol = kernel.getVolume(cand);
          kernel.release(cand);
          if (Number.isFinite(vol) && Math.abs(vol - targetVol) <= VOL_REL_TOL * Math.max(1, Math.abs(targetVol))) {
            const cap = capContours(kernel, a.face, a.center, a.normal);
            if ('tier' in cap) return { tier: 'gap', reason: cap.reason };
            return {
              tier: 'prism',
              plane: { origin: a.center, normal: a.normal, xAxis: cap.xAxis },
              contours: cap.contours,
              dir,
            };
          }
        }
      }
    }
    return { tier: 'gap', reason: 'not-a-prism' };
  } finally {
    kernel.release(handle);
  }
}

/**
 * Extract the cap face's contours as analytic 2D segments in its plane frame.
 * Curve identity is preserved: line and circle edges only; any other curve
 * kind refuses the tier (no tessellation fallback).
 */
function capContours(
  kernel: AnalyticKernel,
  face: number,
  origin: Vec3,
  normal: Vec3,
): { contours: DraftContour[]; xAxis: Vec3 } | { tier: 'gap'; reason: string } {
  const wires = kernel.getSubShapes(face, 'wire');
  if (wires.length === 0) return { tier: 'gap', reason: 'cap-no-wire' };
  // in-plane x axis from the first edge's start→end run
  let xAxis: Vec3 | undefined;
  const project = (p: { x: number; y: number; z: number }): Point2 => {
    const rel = sub(p, origin);
    const y: Vec3 = cross(normal, xAxis!);
    return [dot(rel, xAxis!), dot(rel, y)];
  };
  const allEdges: DraftEdge[] = [];
  for (const w of wires) {
    const edges = kernel.getSubShapes(w, 'edge');
    if (edges.length === 0) return { tier: 'gap', reason: 'wire-no-edges' };
    for (const e of edges) {
      const kind = kernel.curveType(e);
      const { first, last } = kernel.curveParameters(e);
      const p0 = kernel.curvePointAtParam(e, first);
      const p1 = kernel.curvePointAtParam(e, last);
      if (!xAxis) {
        const run = sub(p1, [p0.x, p0.y, p0.z]);
        const inPlane: Vec3 = [
          run[0] - dot(run, normal) * normal[0],
          run[1] - dot(run, normal) * normal[1],
          run[2] - dot(run, normal) * normal[2],
        ];
        xAxis = unit(inPlane);
        if (!xAxis) return { tier: 'gap', reason: 'cap-frame-undetermined' };
      }
      const a = project(p0);
      const b = project(p1);
      let seg: DraftSegment;
      if (kind === 'line') {
        seg = lineSegment(a, b);
      } else if (kind === 'circle') {
        // orientation-aware arc through start/mid/end — the 3-point fit keeps
        // the sweep direction the face boundary actually has
        const pm = kernel.curvePointAtParam(e, (first + last) / 2);
        seg = arcSegment(a, project(pm), b) ?? lineSegment(a, b);
      } else {
        return { tier: 'gap', reason: `cap-edge-curve-unsupported:${kind}` };
      }
      allEdges.push({ a, b, segments: [seg] });
    }
  }
  if (!xAxis) return { tier: 'gap', reason: 'cap-frame-undetermined' };
  const contours = chainDraftEdges(allEdges, draftTolOf(allEdges));
  if (contours.length === 0) return { tier: 'gap', reason: 'cap-unchained' };
  if (contours.some((c) => !c.closed)) return { tier: 'gap', reason: 'cap-open-contour' };
  return { contours, xAxis };
}

function draftTolOf(edges: readonly DraftEdge[]): number {
  let maxAbs = 0;
  for (const e of edges) {
    maxAbs = Math.max(maxAbs, Math.abs(e.a[0]), Math.abs(e.a[1]), Math.abs(e.b[0]), Math.abs(e.b[1]));
  }
  return Math.max(1e-7, maxAbs * 1e-9);
}
