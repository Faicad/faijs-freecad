/**
 * P2-F1 / P2-R1 — Part::Feature L2 analytic rebuild (plan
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
 *  · tier `revolute` — the solid is a full revolution about an axis through
 *    its center of mass along a planar-face normal. Constructively verified
 *    the same way: the half-profile (section of the solid with a plane
 *    through the axis, split at the axis, closed along it when solid-ended)
 *    is re-built as a wire+face in the kernel and revolved 2π; volumes and
 *    centers of mass must match. Emission data: the profile contour in the
 *    section-plane frame plus the rotation axis.
 *  · tier `compound` — every constituent solid of a multi-solid shape
 *    verified on its own (any prism/revolute mix), rebuilt per member.
 *  · tier `gap` — everything else, with an explicit machine-readable reason.
 */
import {
  arcSegment,
  chainDraftEdges,
  draftTolerance,
  lineSegment,
  type DraftArcSegment,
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
  /** BRepAlgoAPI_Section with the infinite plane (origin, normal) — compound of edges. */
  sectionPlane(shape: number, origin: KVec3, normal: KVec3): number;
  /** BRepPrimAPI_MakeRevol around the axis (point, direction) by angleRad. */
  revolve(shape: number, axis: { point: KVec3; direction: KVec3 }, angleRad: number): number;
  makeLineEdge(start: KVec3, end: KVec3): number;
  makeArcEdge(start: KVec3, mid: KVec3, end: KVec3): number;
  makeWire(edges: number[]): number;
  makeFace(wire: number): number;
  /** Arena high-water mark for {@link AnalyticKernel.releaseSince}. */
  checkpoint(): number;
  /** Free every handle allocated at or after `mark`. */
  releaseSince(mark: number): void;
  release(shape: number): void;
}

type Vec3 = [number, number, number];

/** The kernel's own 3D point/direction shape ({x,y,z} objects, NOT tuples). */
interface KVec3 {
  x: number;
  y: number;
  z: number;
}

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

/** Rebuild plan for a verified full revolution (L2 `rebuilt`). */
export interface RevoluteRebuild {
  tier: 'revolute';
  /** section-plane frame the profile contour is expressed in (sketchOnPlane
   * plane: origin on the axis, xAxis ALONG the axis, normal ⟂ both) */
  plane: { origin: Vec3; normal: Vec3; xAxis: Vec3 };
  /** the closed half-profile (an open solid-ended profile carries the
   * closing segment along the axis — in-plane axis touch is proven safe at
   * run time, taperedballnose) */
  contours: DraftContour[];
  /** unit rotation axis direction (== plane.xAxis) */
  axis: Vec3;
  /** a point on the rotation axis (== plane.origin, the solid's centroid) */
  at: Vec3;
}

/** Rebuild plan for a verified multi-solid compound (L2 `rebuilt`). */
export interface CompoundRebuild {
  tier: 'compound';
  /** per-solid verified plans (any prism/revolute mix), TopExp solid order */
  solids: (PrismRebuild | RevoluteRebuild)[];
}

/** Explicit non-rebuildable verdict (KNOWN-GAP; never a silent bake). */
export interface RebuildGap {
  tier: 'gap';
  reason: string;
}

export type PartFeatureRebuild = PrismRebuild | RevoluteRebuild | CompoundRebuild | RebuildGap;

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

function norm2pi(angle: number): number {
  let a = angle % (2 * Math.PI);
  if (a < 0) a += 2 * Math.PI;
  return a;
}

/**
 * Analyze one frozen Part::Feature `Shape` .brp for analytic rebuild.
 *
 * A multi-solid shape is a COMPOUND: every constituent solid gets its own
 * constructive verification (prism, then revolute), and only when ALL of
 * them verify does the shape rebuild (as a compound of per-solid plans) — a
 * single unverifiable member keeps the whole shape an explicit
 * `solid-count:N` gap, mirroring the object-level rule that a product ships
 * only complete.
 *
 * @param kernel - the occt wasm kernel (convert-time instance).
 * @param brpText - the raw `.brp` member text.
 * @returns the rebuild plan: verified prism/revolute/compound data, or an explicit gap.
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
    const plans: (PrismRebuild | RevoluteRebuild)[] = [];
    for (const solid of solids) {
      const plan = analyzeSolidHandle(kernel, solid);
      if (plan.tier === 'gap') {
        // A compound's gap reason stays `solid-count:N` (census-stable); a
        // single solid reports its own, more specific reason.
        return solids.length > 1
          ? { tier: 'gap', reason: `solid-count:${solids.length}` }
          : plan;
      }
      plans.push(plan);
    }
    if (plans.length === 1) return plans[0]!;
    return { tier: 'compound', solids: plans };
  } finally {
    kernel.release(handle);
  }
}

/**
 * One solid: prism first (the cheaper, better-covered tier), then the full
 * revolute walk. The returned gap keeps the PRISM path's reason — the prism
 * tier is the primary classification and its reasons are census-stable; the
 * revolute attempt is a secondary candidate, its own failure contributes no
 * new verdict.
 */
function analyzeSolidHandle(kernel: AnalyticKernel, solid: number): PrismRebuild | RevoluteRebuild | RebuildGap {
  const prism = analyzePrismSolidHandle(kernel, solid);
  if (prism.tier !== 'gap') return prism;
  const revolute = analyzeRevoluteSolidHandle(kernel, solid);
  if (revolute.tier !== 'gap') return revolute;
  return prism;
}

/**
 * Constructively verify ONE solid handle as a prism of one of its planar cap
 * faces (volume + center of mass reproduced by a convert-time kernel
 * extrude), or refute it with an explicit gap. The handle is NOT released —
 * it is owned by the caller's shape.
 */
function analyzePrismSolidHandle(kernel: AnalyticKernel, solid: number): PrismRebuild | RebuildGap {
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
  // A solid can have SEVERAL anti-parallel cap pairs (the MIT ventilator's
  // base plate pairs the outer rim plane with an inner boss plane besides
  // the main z-pair). A cap whose contours fail to chain must not veto the
  // whole solid — the OTHER cap of the pair, or another pair, may carry a
  // perfectly chainable face — so contour failures are recorded and the
  // search continues; the recorded reason only becomes the gap when NO
  // candidate ever yielded a chainable cap. (Measured counter-example that
    // forced this: `MIT e Ventilator` `Part__Feature` — the first matching
    // cap chains to a 6.57e-7 head-tail gap at 169 mm coordinate magnitude
    // while the second cap's identical wire set chains cleanly; the old
    // immediate-return shipped neither.)
    let contourGap: string | undefined;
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
          let released = false;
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
            if (!(comOk && Number.isFinite(vol) && Math.abs(vol - targetVol) <= VOL_REL_TOL * Math.max(1, Math.abs(targetVol)))) {
              continue;
            }
            const res = capContours(kernel, cap.face, g.ref, g.normal);
            if (cap.owned) kernel.release(cap.owned);
            released = true;
            if ('tier' in res) {
              contourGap ??= res.reason;
              break;
            }
            return {
              tier: 'prism',
              plane: { origin: g.ref, normal: g.normal, xAxis: res.xAxis },
              contours: res.contours,
              dir,
            };
          }
          if (!released && cap.owned) kernel.release(cap.owned);
        }
      }
    }
    return { tier: 'gap', reason: contourGap ?? 'not-a-prism' };
}

/**
 * Constructively verify ONE solid handle as a FULL revolution: axis
 * candidates are the deduped planar-face normals through the solid's
 * centroid (a full 2π revolute's centroid lies ON its axis). For each
 * candidate the solid is sectioned with a plane through the axis, the
 * y ≥ 0 half of the section chained into a closed profile (an open
 * solid-ended profile closes along the axis), re-built as a kernel wire +
 * face, revolved 2π and compared against the solid's volume and centroid.
 * Verified exactly what is emitted — the same contour and axis the
 * translator re-emits as `cad.sketchOnPlane` + `cad.revolve`.
 */
function analyzeRevoluteSolidHandle(kernel: AnalyticKernel, solid: number): RevoluteRebuild | RebuildGap {
  const targetVol = kernel.getVolume(solid);
  if (!Number.isFinite(targetVol) || targetVol <= 0) {
    return { tier: 'gap', reason: 'degenerate-volume' };
  }
  const tcom = kernel.getCenterOfMass(solid);
  const com: Vec3 = [tcom.x, tcom.y, tcom.z];
  const faces = kernel.getSubShapes(solid, 'face');
  const dirs: Vec3[] = [];
  for (const f of faces) {
    if (kernel.surfaceType(f) !== 'plane') continue;
    const uv = kernel.uvBounds(f);
    const n = kernel.surfaceNormal(f, (uv.uMin + uv.uMax) / 2, (uv.vMin + uv.vMax) / 2);
    const d = unit([n.x, n.y, n.z]);
    if (!d) continue;
    if (!dirs.some((e) => Math.abs(dot(e, d)) > 1 - 1e-9)) dirs.push(d);
  }
  // THEOREM (the single-candidate refutation): every planar BOUNDARY face of
  // a full 2π solid of revolution has its normal parallel to the axis — a
  // plane containing the axis maps onto itself under the 2π rotation, so it
  // cannot bound the solid without self-intersecting. Hence >1 distinct
  // planar-normal directions (up to sign) refute the revolute tier
  // statically and cheaply (mesh-import solids carry hundreds of facet
  // normals; walking each as an axis candidate cost 10-20s per shape).
  if (dirs.length !== 1) return { tier: 'gap', reason: 'not-revolute' };
  const plan = tryRevoluteAxis(kernel, solid, com, targetVol, dirs[0]!);
  return plan ?? { tier: 'gap', reason: 'not-revolute' };
}

/** One axis candidate; all kernel temporaries live inside a checkpoint pair. */
function tryRevoluteAxis(
  kernel: AnalyticKernel,
  solid: number,
  com: Vec3,
  targetVol: number,
  dir: Vec3,
): RevoluteRebuild | undefined {
  // section plane through the axis: normal ⟂ dir, deterministic
  const w: Vec3 = Math.abs(dot(dir, [0, 0, 1])) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const nrm = unit(cross(dir, w));
  if (!nrm) return undefined;
  const ey = cross(nrm, dir); // in-plane, ⟂ axis, unit by construction
  const mark = kernel.checkpoint();
  // A kernel construction failure (section/makeFace/makeWire/revolve) on a
  // WRONG axis candidate is a candidate rejection, not an error — every
  // verdict is still decided statically before emission; the next candidate
  // (or the prism path's gap reason) decides.
  try {
    const section = kernel.sectionPlane(
      solid,
      { x: com[0], y: com[1], z: com[2] },
      { x: nrm[0], y: nrm[1], z: nrm[2] },
    );
    if (!section) return undefined;
    const edges = kernel.getSubShapes(section, 'edge');
    const project = (p: { x: number; y: number; z: number }): Point2 => {
      const rel: Vec3 = [p.x - com[0], p.y - com[1], p.z - com[2]];
      return [dot(rel, dir), dot(rel, ey)];
    };
    const draftEdges: DraftEdge[] = [];
    for (const e of edges) {
      const kind = kernel.curveType(e);
      const { first, last } = kernel.curveParameters(e);
      const p0 = kernel.curvePointAtParam(e, first);
      const p1 = kernel.curvePointAtParam(e, last);
      const a = project(p0);
      const b = project(p1);
      if (kind === 'line') {
        draftEdges.push({ a, b, segments: [lineSegment(a, b)] });
      } else if (kind === 'circle') {
        // FULL circles (torus/sphere sections) degenerate the 3-point fit —
        // split into two half arcs through the quarter points (the same
        // convention as the prism cap extractor).
        const span = last - first;
        if (Math.abs(span - 2 * Math.PI) < 1e-9) {
          const pm = kernel.curvePointAtParam(e, first + span / 2);
          const q1 = kernel.curvePointAtParam(e, first + span / 4);
          const q3 = kernel.curvePointAtParam(e, first + (3 * span) / 4);
          draftEdges.push({
            a, b,
            segments: [
              arcSegment(a, project(q1), project(pm)) ?? lineSegment(a, project(pm)),
              arcSegment(project(pm), project(q3), b) ?? lineSegment(project(pm), b),
            ],
          });
        } else {
          const pm = kernel.curvePointAtParam(e, (first + last) / 2);
          draftEdges.push({ a, b, segments: [arcSegment(a, project(pm), b) ?? lineSegment(a, b)] });
        }
      } else {
        // curve identity preserved: unsupported section kinds (bspline
        // crimps, ellipses) refuse the axis — never tessellated.
        return undefined;
      }
    }
    const tol = draftTolerance(draftEdges);
    // keep the y >= 0 half of every segment (the axis is y = 0)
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
    let contours = chainDraftEdges(kept, tol);
    // a solid-ended profile is an OPEN chain whose two ends sit ON the
    // axis: close it along the axis (the lathe centerline segment — its
    // in-plane axis touch is proven safe at run time, taperedballnose).
    if (contours.length === 1 && !contours[0]!.closed) {
      const segs = contours[0]!.segments;
      const s0 = segs[0]!;
      const sN = segs[segs.length - 1]!;
      const head: Point2 = [s0.x1, s0.y1];
      const tail: Point2 = [sN.x2, sN.y2];
      if (Math.abs(head[1]) <= tol && Math.abs(tail[1]) <= tol) {
        segs.push(lineSegment(tail, head));
        contours = [{ segments: segs, closed: true }];
      }
    }
    if (contours.length !== 1 || !contours[0]!.closed) return undefined;
    const contour = contours[0]!;
    // rebuild the profile in the kernel: wire -> face -> revolve 2π
    const p3 = (x: number, y: number): KVec3 => ({
      x: com[0] + x * dir[0] + y * ey[0],
      y: com[1] + x * dir[1] + y * ey[1],
      z: com[2] + x * dir[2] + y * ey[2],
    });
    const wireEdges: number[] = [];
    for (const seg of contour.segments) {
      if (seg.kind === 'line') {
        wireEdges.push(kernel.makeLineEdge(p3(seg.x1, seg.y1), p3(seg.x2, seg.y2)));
      } else {
        const arc = seg as DraftArcSegment;
        const sweep = arc.ccw ? norm2pi(arc.endAngle - arc.startAngle) : norm2pi(arc.startAngle - arc.endAngle);
        const thM = arc.startAngle + (arc.ccw ? 1 : -1) * (sweep / 2);
        wireEdges.push(
          kernel.makeArcEdge(
            p3(arc.x1, arc.y1),
            p3(arc.cx + arc.radius * Math.cos(thM), arc.cy + arc.radius * Math.sin(thM)),
            p3(arc.x2, arc.y2),
          ),
        );
      }
    }
    const wire = kernel.makeWire(wireEdges);
    const face = kernel.makeFace(wire);
    const revolved = kernel.revolve(
      face,
      { point: { x: com[0], y: com[1], z: com[2] }, direction: { x: dir[0], y: dir[1], z: dir[2] } },
      2 * Math.PI,
    );
    const vol = kernel.getVolume(revolved);
    const rcom = kernel.getCenterOfMass(revolved);
    const comOk =
      rcom !== undefined &&
      Math.abs(rcom.x - com[0]) <= 1e-6 * Math.max(1, Math.abs(com[0])) &&
      Math.abs(rcom.y - com[1]) <= 1e-6 * Math.max(1, Math.abs(com[1])) &&
      Math.abs(rcom.z - com[2]) <= 1e-6 * Math.max(1, Math.abs(com[2]));
    if (
      !(comOk && Number.isFinite(vol) && Math.abs(vol - targetVol) <= VOL_REL_TOL * Math.max(1, Math.abs(targetVol)))
    ) {
      return undefined;
    }
    return {
      tier: 'revolute',
      plane: { origin: com, normal: nrm, xAxis: dir },
      contours: [contour],
      axis: dir,
      at: com,
    };
  } catch {
    return undefined;
  } finally {
    kernel.releaseSince(mark);
  }
}

/**
 * Split one 2D segment at the axis line y = 0, keep the y ≥ -tol part(s).
 * Line and arc only — the section extractor refuses every other kind.
 */
function splitSegKeepUpper(s: DraftSegment, tol: number): DraftSegment[] {
  if (s.kind === 'line') {
    const { x1, y1, x2, y2 } = s;
    if (y1 >= -tol && y2 >= -tol) return [s];
    if (y1 <= tol && y2 <= tol) return [];
    // one endpoint on each side: split at the crossing, keep the upper part
    const t = y1 / (y1 - y2);
    const xc = x1 + t * (x2 - x1);
    return y1 > 0 ? [lineSegment([x1, y1], [xc, 0])] : [lineSegment([xc, 0], [x2, y2])];
  }
  const a = s as DraftArcSegment;
  const sweep = a.ccw ? norm2pi(a.endAngle - a.startAngle) : norm2pi(a.startAngle - a.endAngle);
  const sign = a.ccw ? 1 : -1;
  // crossings: sin(θ) = -cy / r → θ = asin(x) and π - asin(x)
  const ratio = Math.max(-1, Math.min(1, -a.cy / a.radius));
  const base = Math.asin(ratio);
  const ts: number[] = [];
  for (const th of [norm2pi(base), norm2pi(Math.PI - base)]) {
    const t = sign > 0 ? norm2pi(th - a.startAngle) : norm2pi(a.startAngle - th);
    if (t > 1e-12 && t < sweep - 1e-12) ts.push(t);
  }
  ts.sort((p, q) => p - q);
  const bounds = [0, ...ts, sweep];
  const pieces: DraftArcSegment[] = [];
  for (let i = 0; i + 1 < bounds.length; i++) {
    const ta = bounds[i]!;
    const tb = bounds[i + 1]!;
    if (tb - ta <= 1e-12) continue;
    const thA = a.startAngle + sign * ta;
    const thB = a.startAngle + sign * tb;
    const thM = a.startAngle + sign * ((ta + tb) / 2);
    // classify the piece by its midpoint's y — never drop a piece whose
    // interior crosses the tolerance zone without splitting it first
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
  // The SAME endpoint-match convention as the Draft path (`draftTolerance`,
  // 1e-5·m). A tighter hand-rolled bound (maxAbs·1e-9 ≈ 1.7e-7) was measured
  // WRONG on the corpus: boolean-derived solids carry OCCT vertex tolerances
  // up to ~1e-6·scale, so consecutive cap edges' stored endpoints disagree by
  // 6.57e-7 at 169 mm magnitude (`MIT e Ventilator` `Part__Feature`) — the
  // walk refused a chain the face's own topology guarantees closed.
  // 1e-5·m clears that by ~2500× while staying far under millimetre-scale
  // gaps between genuinely distinct vertices.
  const contours = chainDraftEdges(allEdges, draftTolerance(allEdges));
  if (contours.length === 0) return { tier: 'gap', reason: 'cap-unchained' };
  if (contours.some((c) => !c.closed)) return { tier: 'gap', reason: 'cap-open-contour' };
  return { contours, xAxis };
}
