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
  getCenterOfMass(shape: number): { x: number; y: number; z: number };
  getVolume(shape: number): number;
  extrude(shape: number, dx: number, dy: number, dz: number): number;
  /** boolean union of several shapes (cap-fragment fusing). */
  fuseAll(shapes: number[]): number;
  /** ShapeUpgrade_UnifySameDomain — merges adjacent co-planar faces back into one. */
  unifySameDomain(shape: number): number;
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
  let handle: number;
  try {
    handle = kernel.fromBREP(brpText);
  } catch {
    return { tier: 'gap', reason: 'brep-load-failed' };
  }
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
    // The constructive check compares VOLUME and CENTER OF MASS: volume alone
    // is position-blind — extruding a cap AWAY from the material gives the
    // same volume (measured on the smoke fixture: Block bbox x [-30,0] vs
    // truth [0,30], LShape z [10,20] vs [0,10], parity fail on com/bbox
    // while volume passed). The extrude that reproduces the solid must land
    // on it, and its centroid is then the solid's centroid.
    const targetCom = kernel.getCenterOfMass(solid);
    const faces = kernel.getSubShapes(solid, 'face');
    // planar faces grouped by ORIENTED PLANE — boolean-derived solids
    // routinely fragment one cap into several co-planar faces (the smoke
    // fixture's fused L-prism saves its z=0 cap as three faces; extruding
    // any single fragment gives a partial volume and the prism tier was
    // wrongly refused). A cap candidate is therefore a GROUP:
    // multi-fragment groups are fused and same-domain-unified back into one
    // face before the constructive volume check.
    type PlaneGroup = { normal: Vec3; ref: Vec3; faces: number[] };
    const groups: PlaneGroup[] = [];
    for (const f of faces) {
      if (kernel.surfaceType(f) !== 'plane') continue;
      const c = kernel.getSurfaceCenterOfMass(f);
      const center: Vec3 = [c.x, c.y, c.z];
      const uv = kernel.uvBounds(f);
      const n = kernel.surfaceNormal(f, (uv.uMin + uv.uMax) / 2, (uv.vMin + uv.vMax) / 2);
      const normal = unit([n.x, n.y, n.z]);
      if (!normal) continue;
      const g = groups.find(
        (g) =>
          dot(g.normal, normal) > 1 - 1e-9 &&
          Math.abs(dot(sub({ x: center[0], y: center[1], z: center[2] }, g.ref), g.normal)) < 1e-7,
      );
      if (g) g.faces.push(f);
      else groups.push({ normal, ref: center, faces: [f] });
    }
    // assemble a group into ONE usable cap face; `owned` (non-zero) must be
    // released by the caller, single fragments stay owned by the solid.
    // Disjoint multi-fragment groups (unify leaves > 1 face) are not
    // assembleable — a cap must be one connected face for both the volume
    // check and the contour extraction.
    const assembleCap = (g: PlaneGroup): { face: number; owned: number } | undefined => {
      if (g.faces.length === 1) return { face: g.faces[0]!, owned: 0 };
      const fused = kernel.fuseAll(g.faces);
      const unified = kernel.unifySameDomain(fused);
      kernel.release(fused);
      const ufaces = kernel.getSubShapes(unified, 'face');
      if (ufaces.length === 1) return { face: ufaces[0]!, owned: unified };
      kernel.release(unified);
      return undefined;
    };
    // candidate cap pairs: anti-parallel oriented planes, positive separation
    for (let i = 0; i < groups.length; i++) {
      const ga = groups[i]!;
      for (let j = i + 1; j < groups.length; j++) {
        const gb = groups[j]!;
        if (dot(ga.normal, gb.normal) > -0.999999) continue;
        const d = Math.abs(dot(sub({ x: gb.ref[0], y: gb.ref[1], z: gb.ref[2] }, ga.ref), ga.normal));
        if (!Number.isFinite(d) || d <= 1e-6) continue;
        for (const g of [ga, gb]) {
          const cap = assembleCap(g);
          if (!cap) continue;
          for (const s of [1, -1]) {
            const dir: Vec3 = [s * g.normal[0] * d, s * g.normal[1] * d, s * g.normal[2] * d];
            const cand = kernel.extrude(cap.face, dir[0], dir[1], dir[2]);
            if (!cand) continue;
            const vol = kernel.getVolume(cand);
            const com = kernel.getCenterOfMass(cand);
            kernel.release(cand);
            const comOk =
              com !== undefined &&
              Math.abs(com.x - targetCom.x) <= 1e-6 * Math.max(1, Math.abs(targetCom.x)) &&
              Math.abs(com.y - targetCom.y) <= 1e-6 * Math.max(1, Math.abs(targetCom.y)) &&
              Math.abs(com.z - targetCom.z) <= 1e-6 * Math.max(1, Math.abs(targetCom.z));
            if (comOk && Number.isFinite(vol) && Math.abs(vol - targetVol) <= VOL_REL_TOL * Math.max(1, Math.abs(targetVol))) {
              const res = capContours(kernel, cap.face, g.ref, g.normal);
              if (cap.owned) kernel.release(cap.owned);
              if ('tier' in res) return { tier: 'gap', reason: res.reason };
              return {
                tier: 'prism',
                plane: { origin: g.ref, normal: g.normal, xAxis: res.xAxis },
                contours: res.contours,
                dir,
              };
            }
          }
          if (cap.owned) kernel.release(cap.owned);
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
      if (kind === 'line') {
        allEdges.push({ a, b, segments: [lineSegment(a, b)] });
      } else if (kind === 'circle') {
        // Orientation-aware arc through start/mid/end — the 3-point fit keeps
        // the sweep direction the face boundary actually has. A FULL circle
        // (param span ≈ 2π) must be built explicitly: its projected endpoints
        // coincide exactly (the evaluation noise sits below one ulp at
        // cap-coordinate magnitude) so the 3-point fit degenerates, and
        // `arcSegment` documents that full circles are the extractor's job.
        // Split into two half arcs through the quarter points — each a
        // proper 3-point fit, direction preserved by the fits themselves.
        const span = last - first;
        if (Math.abs(span - 2 * Math.PI) < 1e-9) {
          const m = kernel.curvePointAtParam(e, first + span / 2);
          const q1 = kernel.curvePointAtParam(e, first + span / 4);
          const q3 = kernel.curvePointAtParam(e, first + (3 * span) / 4);
          const half1 = arcSegment(a, project(q1), project(m));
          const half2 = arcSegment(project(m), project(q3), b);
          if (!half1 || !half2) {
            return { tier: 'gap', reason: 'cap-full-circle-degenerate' };
          }
          allEdges.push({ a, b, segments: [half1, half2] });
        } else {
          const pm = kernel.curvePointAtParam(e, (first + last) / 2);
          allEdges.push({ a, b, segments: [arcSegment(a, project(pm), b) ?? lineSegment(a, b)] });
        }
      } else {
        return { tier: 'gap', reason: `cap-edge-curve-unsupported:${kind}` };
      }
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
