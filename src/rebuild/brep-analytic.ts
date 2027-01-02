/**
 * P2-F1 / P2-R1 / P2-R2 — Part::Feature L2 analytic rebuild (plans
 * `docs/plans/2026-11-13-p2f1-part-feature-brep-analytic.md`,
 * `docs/plans/2026-11-14-p2r2-nosolid-face-shell-wire.md`).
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
 *  · tier `face` (P2-R2) — a no-solid frozen shape that is a planar face, or
 *    a compound all of whose members are planar faces (People symbols'
 *    single-face / holed-face carriers). Every edge must be a `line` (curve
 *    edges refuse the tier, never subdivided), every wire one closed loop,
 *    and the outer/hole nesting must mirror faijs' `organiseBlueprints`
 *    classification (first-segment-midpoint containment probe). Verified
 *    CONSTRUCTIVELY: the same blueprint that will be emitted is re-built in
 *    the kernel (makeFace + addHolesInFace) and area + centroid must match
 *    1e-6 relative — a mis-classified face can never ship.
 *  · tier `gap` — everything else, with an explicit machine-readable reason.
 *    P2-R2 refined the old blanket `no-solid` into sub-reasons: the
 *    tessellation-import signature (bspline/bezier surfaces, or a shell all
 *    of whose faces are triangles — STL/mesh imports FreeCAD converted to
 *    faceted BREP, no analytic parameters exist) is `no-solid:tessellation-
 *    import`; a bspline wire is `no-solid:bspline-wire`; analytic shells
 *    (Tier B, plan O2) keep a descriptive `no-solid:shell:<surfaces>` bucket;
 *    the rest describe their own topology (`no-solid:<top>[:<detail>]`).
 */
import {
  Blueprint,
  curveBounds,
  evaluateCurve2d,
} from '@faicad/faijs/geometry2d';
import { toContourBlueprints } from '@faicad/faijs/api/profile';
import {
  arcSegment,
  chainDraftEdges,
  draftTolerance,
  lineSegment,
  readDraftEdge,
  type DraftArcSegment,
  type DraftContour,
  type DraftEdge,
  type DraftSegment,
  type DraftSplineSegment,
  type Point2,
} from '../draft-draw.js';
import { analyzeStackedChamferPrismSolidHandle } from './stacked-chamfer.js';
import type {
  StackedChamferEdgeSpec,
  StackedChamferGroup,
  StackedChamferPrismRebuild,
  StackedChamferSlab,
} from './stacked-chamfer.js';
import { analyzeTurnedNutSolidHandle } from './turned-nut.js';
import type { TurnedNutRebuild } from './turned-nut.js';
import { analyzeStepUnionSolidHandle } from './step-union.js';
import type { StepUnionRebuild } from './step-union.js';
import { analyzePlanarWireShape } from './wire-rebuild.js';
import type { WireRebuild } from './wire-rebuild.js';
import { analyzeSingleEdgeShape } from './edge-rebuild.js';
import type { EdgeRebuild } from './edge-rebuild.js';

export type {
  StackedChamferEdgeSpec,
  StackedChamferGroup,
  StackedChamferPrismRebuild,
  StackedChamferSlab,
  TurnedNutRebuild,
  StepUnionRebuild,
  WireRebuild,
  EdgeRebuild,
};

/** Structural view of the occt wasm kernel this module reads (convert time). */
export interface AnalyticKernel {
  fromBREP(text: string): number;
  /** Serialize a handle back to BREP text (occt-wasm `toBREP`; used by the
   * P1-8 derived subtractive-tool path to feed the analytic analyzer).
   * Optional so existing test doubles keep compiling. */
  toBREP?(shape: number): string;
  getSubShapes(shape: number, type: string): number[];
  /** TopAbs shape type of the handle ('face' | 'shell' | 'wire' | …). */
  getShapeType(shape: number): string;
  surfaceType(face: number): string;
  surfaceNormal(face: number, u: number, v: number): { x: number; y: number; z: number };
  uvBounds(face: number): { uMin: number; uMax: number; vMin: number; vMax: number };
  getSurfaceCenterOfMass(face: number): { x: number; y: number; z: number };
  /** Surface area of a face (the face-tier constructive target). */
  getSurfaceArea(shape: number): number;
  getCenterOfMass(shape: number): { x: number; y: number; z: number };
  getVolume(shape: number): number;
  extrude(shape: number, dx: number, dy: number, dz: number): number;
  /** boolean cut `a − b` (the pocket-prism constructive check). */
  cut(a: number, b: number): number;
  /** boolean union of several shapes (cap-fragment fusing). */
  fuseAll(shapes: number[]): number;
  /** ShapeUpgrade_UnifySameDomain — merges adjacent co-planar faces back into one. */
  unifySameDomain(shape: number): number;
  curveType(edge: number): string;
  curveParameters(edge: number): { first: number; last: number };
  curvePointAtParam(edge: number, param: number): { x: number; y: number; z: number };
  /** NURBS control data of the edge's basis curve (occt-wasm `getNurbsCurveData`).
   *  Optional only so existing test doubles keep compiling; the real convert-time
   *  kernel provides it. */
  getNurbsCurveData?(edge: number): {
    degree: number;
    rational?: boolean;
    periodic?: boolean;
    knots: number[];
    multiplicities: number[];
    poles: number[];
    weights?: number[];
  };
  /** BRepAlgoAPI_Section with the infinite plane (origin, normal) — compound of edges. */
  sectionPlane(shape: number, origin: KVec3, normal: KVec3): number;
  /** BRepPrimAPI_MakeRevol around the axis (point, direction) by angleRad. */
  revolve(shape: number, axis: { point: KVec3; direction: KVec3 }, angleRad: number): number;
  /** Rigid translation by (dx, dy, dz) (the T-A slab placement). */
  translate(shape: number, dx: number, dy: number, dz: number): number;
  /** Point-in-shape classification (the T-A material vote / convexity probe). */
  containsPoint(shape: number, point: KVec3, tolerance?: number): boolean;
  /** Equal-distance chamfer of the given edge handles (the T-A constructive check). */
  chamfer(solid: number, edges: number[], distance: number): number;
  /** boolean common `a ∩ b` (the T-C turned-nut constructive check). */
  intersect(a: number, b: number): number;
  /** Orientation flip of a shape whose volume computed negative (the T-B1
   * step-union piece fallback — makeFace accepts any winding). */
  reverseShape(shape: number): number;
  makeLineEdge(start: KVec3, end: KVec3): number;
  makeArcEdge(start: KVec3, mid: KVec3, end: KVec3): number;
  /** W15 curved planar-face verification: exact circle / NURBS edges and trim. */
  makeCircleEdge?(center: KVec3, normal: KVec3, radius: number): number;
  makeBSplineEdge?(
    poles: number[],
    weights: number[],
    knots: number[],
    multiplicities: number[],
    degree: number,
    periodic?: boolean,
  ): number;
  curveSplit?(edge: number, param: number): [number, number];
  makeWire(edges: number[]): number;
  makeFace(wire: number): number;
  /** Punch hole wires into a face (the face-tier constructive rebuild). */
  addHolesInFace(face: number, holeWires: number[]): number;
  /** Arena high-water mark for {@link AnalyticKernel.releaseSince}. */
  checkpoint(): number;
  /** Free every handle allocated at or after `mark`. */
  releaseSince(mark: number): void;
  release(shape: number): void;
}

export type Vec3 = [number, number, number];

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

/** One constructively verified pocket cut of a pocket-prism (L2 `rebuilt`). */
export interface PocketCutSpec {
  /** shelf plane frame — the pocket-bottom face's sketchOnPlane plane. */
  plane: { origin: Vec3; normal: Vec3; xAxis: Vec3 };
  /** closed contours of the shelf face (outer + holes), doc order. */
  contours: DraftContour[];
  /** verified GLOBAL extrude vector of the cut tool (length == pocket depth,
   * direction == the shelf face normal — toward the cap the pocket opens to). */
  dir: Vec3;
}

/** Rebuild plan for a verified pocket prism (L2 `rebuilt`, P2-R3 Tier H). */
export interface PocketPrismRebuild {
  tier: 'pocket-prism';
  /** base cap frame (sketchOnPlane plane of the full-outline cap face). */
  plane: { origin: Vec3; normal: Vec3; xAxis: Vec3 };
  /** closed contours of the base cap (outer + holes), doc order. */
  contours: DraftContour[];
  /** verified GLOBAL extrude vector of the base prism (length == cap-pair separation). */
  dir: Vec3;
  /** constructively verified pocket cuts, cut order. */
  pockets: PocketCutSpec[];
}

/** Rebuild plan for a verified multi-solid compound (L2 `rebuilt`). */
export interface CompoundRebuild {
  tier: 'compound';
  /** per-solid verified plans (any prism/revolute/pocket-prism/stacked/turned/step-union mix), TopExp solid order */
  solids: (PrismRebuild | RevoluteRebuild | PocketPrismRebuild | StackedChamferPrismRebuild | TurnedNutRebuild | StepUnionRebuild)[];
}

/**
 * Rebuild plan for a verified planar face / compound-of-planar-faces (L2
 * `rebuilt`, P2-R2 Tier A). One `cad.sketchOnPlane` frame carries every
 * contour; faijs `organiseBlueprints` re-derives the same outer/hole nesting
 * the convert-time classification proved (constructive verification runs on
 * exactly the emitted blueprint).
 */
export interface FaceRebuild {
  tier: 'face';
  /** plane frame the contours are expressed in (sketchOnPlane plane) */
  plane: { origin: Vec3; normal: Vec3; xAxis: Vec3 };
  /** closed contours — outer + holes per face, face order, wire order */
  contours: DraftContour[];
}

/**
 * Explicit non-rebuildable verdict — L2 analytically impossible. The caller then
 * falls through to the L3′ import route; it is never a silent bake, and it is not
 * a ship-blocking state (AGENTS.md: 全量转换、无 block 终态).
 */
export interface RebuildGap {
  tier: 'gap';
  reason: string;
}

export type PartFeatureRebuild =
  | PrismRebuild
  | RevoluteRebuild
  | PocketPrismRebuild
  | StackedChamferPrismRebuild
  | TurnedNutRebuild
  | StepUnionRebuild
  | CompoundRebuild
  | FaceRebuild
  | WireRebuild
  | EdgeRebuild
  | RebuildGap;

const VOL_REL_TOL = 1e-6;
/** T-A compound member budget: a multi-solid shape that exceeds the whole-shape
 * TShape budget is only walked per solid when every member has at most this
 * many faces (a deterministic static refusal otherwise). */
const COMPOUND_SOLID_MAX_FACES = 64;
/** Legacy whole-shape budget lift is itself bounded: only modest compounds
 * inside this envelope are scanned per solid; bigger over-budget shapes keep
 * the fast `too-complex` refusal without even parsing the BREP (library/092 /
 * library/093 carry dozens of 500KB–2.4MB compounds). */
const COMPOUND_LIFT_MAX_CHARS = 400_000;
const COMPOUND_LIFT_MAX_TSHAPES = 1200;
/** Face-tier constructive verification: area must match this relative. */
const AREA_REL_TOL = 1e-6;
/** Face-tier constructive verification: centroid must match this relative. */
const POS_REL_TOL = 1e-6;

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
export function analyzePartFeatureBrp(kernel: AnalyticKernel, brpText: string, opts?: { emitQuantum?: number }): PartFeatureRebuild {
  const emitQuantum = opts?.emitQuantum;
  // qq 2026-12-22: very large / high-topology frozen shapes make the analytic
  // walks pathologically slow in the WASM kernel (BUICK Fillet_solid 1.1 MB /
  // 96 TShapes hung in a constructive section; 百花缭乱 Fusion_solid 19 MB /
  // 2828 TShapes). This is a deterministic convert-time complexity verdict:
  // the shape stays an explicit frozen shape-asset carrier instead.
  const tShapes = /(^|\n)TShapes\s+(\d+)/.exec(brpText);
  const tShapesCount = tShapes ? Number(tShapes[2]) : 0;
  // P3-2 T-A: a multi-solid compound may legitimately exceed the single-solid
  // complexity budget (its members are analyzed one by one). Hard gate for
  // pathologically large frozen shapes (library/027 15 MB / 59518 TShapes).
  if (brpText.length > 2_000_000 || tShapesCount > 8000) {
    return { tier: 'gap', reason: 'too-complex' };
  }
  const legacyTooComplex = brpText.length > 1_000_000 || tShapesCount > 400;
  if (
    legacyTooComplex
    && (brpText.length > COMPOUND_LIFT_MAX_CHARS || tShapesCount > COMPOUND_LIFT_MAX_TSHAPES)
  ) {
    return { tier: 'gap', reason: 'too-complex' };
  }
  let handle: number;
  try {
    handle = kernel.fromBREP(brpText);
  } catch {
    return { tier: 'gap', reason: 'brep-load-failed' };
  }
  if (!handle) return { tier: 'gap', reason: 'brep-load-failed' };
  try {
    const solids = kernel.getSubShapes(handle, 'solid');
    // P2-R2: a zero-solid shape is no longer a blanket gap. It walks the
    // no-solid tiers: the planar face tier (constructively verified), then
    // the machine-readable gap sub-reasons (tessellation-import /
    // bspline-wire / descriptive topology buckets). Every verdict is still
    // decided statically here, before any code is emitted.
    if (solids.length === 0) {
      if (legacyTooComplex) {
        // W16: a lone planar face past the legacy 400-TShape line (still
        // inside the bounded lift envelope above) has a linear per-edge face
        // tier — admit it (library2/068 Face008: 342 bezier/bspline edges,
        // 686 TShapes). Other over-budget zero-solid shapes keep the fast
        // census-stable verdict.
        const noSolidFaces = kernel.getSubShapes(handle, 'face');
        const lonePlanarFace =
          kernel.getShapeType(handle) === 'face' &&
          noSolidFaces.length === 1 &&
          kernel.surfaceType(noSolidFaces[0]!) === 'plane';
        if (!lonePlanarFace) return { tier: 'gap', reason: 'too-complex' };
      }
      return analyzeNoSolidShape(kernel, handle);
    }
    if (legacyTooComplex) {
      // Single solids keep the census-stable too-complex verdict. A multi-solid
      // compound is judged per member instead: the whole-shape TShape count
      // comes from many small solids (library2/030 8×22 faces, library2/044
      // 4×22 faces), none of which is pathological. The per-solid face budget
      // is a deterministic static refusal — a shared huge solid (library/028
      // 450-face member) is refused before any constructive walk runs.
      if (solids.length < 2) return { tier: 'gap', reason: 'too-complex' };
      for (const solid of solids) {
        if (kernel.getSubShapes(solid, 'face').length > COMPOUND_SOLID_MAX_FACES) {
          return { tier: 'gap', reason: `solid-count:${solids.length}` };
        }
      }
    }
    const plans: (PrismRebuild | RevoluteRebuild | PocketPrismRebuild | StackedChamferPrismRebuild | TurnedNutRebuild | StepUnionRebuild)[] = [];
    for (const solid of solids) {
      const plan = analyzeSolidHandle(kernel, solid, emitQuantum);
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
 * new verdict. The one exception (P2-R3): the blanket `not-a-prism` is
 * refined into machine-readable sub-reasons ({@link refineNotAPrism}).
 */
function analyzeSolidHandle(kernel: AnalyticKernel, solid: number, emitQuantum?: number): PrismRebuild | RevoluteRebuild | PocketPrismRebuild | StackedChamferPrismRebuild | TurnedNutRebuild | StepUnionRebuild | RebuildGap {
  // N10（2026-12-28，library/092/093 Part__Feature080）：B-spline/Bézier 曲面
  // 不可能被任何解析重建 tier 构造性验证（prism/revolute/pocket/stacked/turned/
  // step-union 的轮廓只接受 line/circle 解析边，重建面为 plane/cylinder/cone/
  // sphere/torus 解析面），最终 refineNotAPrism 的裁定必然是
  // `not-a-prism:spline-surface`。提前一次 surfaceType 扫描直接返回该裁定，
  // 避免在 WASM 里跑完六套构造性搜索（实测 483KB、332 TShapes、4 个 bspline
  // 面的 STEP 实体单件 >150s）。多实体 compound 的 `solid-count:N` 由调用方
  // 按其既有规则改写，语义不变。
  // P1-8（2026-12-29）：刀体重建需要接受带 spline 端帽的棱柱（Pocket ShapeBinder /
  // 派生刀体等）。原 N10 早退把「任意 bspline 曲面」直接判成 spline-surface；
  // 现在只在「存在 spline 曲面且（没有平面端帽候选 或 面数很多）」时保留早退——
  // 后者守住 N10 的 STEP 网格导入重样本（332 TShapes 的 bspline 实体 >150s）。
  // 小面数（≤64 面）的带平面端帽实体照常走构造性搜索，搜索失败仍由
  // refineNotAPrism 给出 census-stable 的 `not-a-prism:spline-surface`。
  {
    const faces = kernel.getSubShapes(solid, 'face');
    let hasPlanar = false;
    let hasSplineSurface = false;
    for (const f of faces) {
      const st = kernel.surfaceType(f);
      if (st === 'plane') hasPlanar = true;
      if (st === 'bspline' || st === 'bezier') hasSplineSurface = true;
    }
    if (hasSplineSurface && (!hasPlanar || faces.length > 64)) {
      return { tier: 'gap', reason: 'not-a-prism:spline-surface' };
    }
  }
  const prism = analyzePrismSolidHandle(kernel, solid, emitQuantum);
  if (prism.tier !== 'gap') return prism;
  const revolute = analyzeRevoluteSolidHandle(kernel, solid, emitQuantum);
  if (revolute.tier !== 'gap') return revolute;
  // P2-R3 Tier H (plan §3.5) — the pocket-prism walk runs after both
  // constructive refusals; a miss contributes no new verdict (like the
  // revolute attempt), the prism path's reason stays census-stable.
  const pocket = analyzePocketPrismSolidHandle(kernel, solid, emitQuantum);
  if (pocket.tier !== 'gap') return pocket;
  // P2-R4 T-A (plan §3.1, landed 2026-11-16) — the stacked-section
  // chamfered-prism walk runs LAST: it only ever sees shapes the first
  // three tiers refused (zero census drift by construction), and its
  // plan still needs the convert-time emit rehearsal
  // (rehearseStackedChamferPrism) before anything ships.
  const stacked = analyzeStackedChamferPrismSolidHandle(kernel, solid);
  if (stacked.tier !== 'gap') return stacked;
  // P2-R4 T-C (plan §3.1, landed 2026-11-16) — the turned-nut
  // (revolve∩prism) walk runs after stacked: the DIN 934 family the first
  // four tiers refuse; a miss again contributes no new verdict, and its
  // plan still needs the convert-time emit rehearsal (rehearseTurnedNut)
  // before anything ships.
  const turned = analyzeTurnedNutSolidHandle(kernel, solid);
  if (turned.tier !== 'gap') return turned;
  // P2-R4 T-B1 (plan §3.3, landing 2026-11-23) — the step-union
  // (4-piece prism union) walk runs after turned-nut: the TO220_curved
  // molded-package family the first five tiers refuse; a miss again
  // contributes no new verdict, and its plan still needs the convert-time
  // emit rehearsal (rehearseStepUnion) before anything ships.
  const stepUnion = analyzeStepUnionSolidHandle(kernel, solid);
  if (stepUnion.tier !== 'gap') return stepUnion;
  // P2-R3 — a double refusal keeps the prism path's reason (census-stable);
  // the blanket `not-a-prism` is refined into machine-readable sub-reasons so
  // the census distinguishes spline-grade refusals and tessellated solid
  // imports from the constructive-family candidates (plan §3.1).
  if (prism.reason === 'not-a-prism') return refineNotAPrism(kernel, solid);
  return prism;
}

/**
 * P2-R3 — refine the blanket `not-a-prism` refusal (both constructive walks
 * refused) into machine-readable sub-reasons. Static classification only —
 * nothing is rebuilt here:
 *  · a bspline/bezier SURFACE is the sweep/loft conversion signature —
 *    `not-a-prism:spline-surface` (Tier D grade; corpus census 85, the MK8
 *    sweeps and Switching power supply lofts).
 *  · an all-plane solid all of whose faces are triangles is the SOLID form
 *    of the tessellation import (the Foot `*_solid` shapes — 556/556
 *    triangles measured on Foot_P____100001_solid) —
 *    `not-a-prism:solid-tessellation-import` (corpus census 18; mirrors the
 *    P2-R2 triangle-shell rule for the no-solid branch). NOTE the Foot
 *    `_solid001` twins are quad-MERGED STL imports (128 quads + 58..78-edge
 *    polygons, only 2 triangles of 136 faces) — indistinguishable from a
 *    hand-modeled polyhedron by any safe static rule, so they correctly stay
 *    in the blanket `not-a-prism`.
 *  · a surface-of-revolution solid whose edges carry bspline is the
 *    spline-profile revolve (RB57 Revolve001: revolution×24, edges
 *    circle×48 + bspline×24) — `not-a-prism:revolution-surface`.
 *  · everything else keeps `not-a-prism` (the constructive-family
 *    candidates of the P2-R3 plan §3.2–3.5: chamfered/filleted/lofted/
 *    stepped-bore solids awaiting their tiers; corpus census 144).
 */
function refineNotAPrism(kernel: AnalyticKernel, solid: number): RebuildGap {
  const faces = kernel.getSubShapes(solid, 'face');
  let allPlane = true;
  let revolution = false;
  for (const f of faces) {
    const t = kernel.surfaceType(f);
    if (t === 'bspline' || t === 'bezier') {
      return { tier: 'gap', reason: 'not-a-prism:spline-surface' };
    }
    if (t !== 'plane') {
      allPlane = false;
      if (t === 'revolution') revolution = true;
    }
  }
  if (allPlane) {
    // Every face exactly 3 edges: the Foot solid tessellation signature.
    const allTriangles = faces.every((f) => kernel.getSubShapes(f, 'edge').length === 3);
    if (allTriangles) return { tier: 'gap', reason: 'not-a-prism:solid-tessellation-import' };
    return { tier: 'gap', reason: 'not-a-prism' };
  }
  if (revolution) {
    const edges = kernel.getSubShapes(solid, 'edge');
    const hasSplineEdge = edges.some((e) => {
      const t = kernel.curveType(e);
      return t === 'bspline' || t === 'bezier';
    });
    if (hasSplineEdge) return { tier: 'gap', reason: 'not-a-prism:revolution-surface' };
  }
  return { tier: 'gap', reason: 'not-a-prism' };
}

/**
 * P2-R2 — classify a zero-solid frozen shape (the old blanket `no-solid`
 * bucket, 370 census shapes) into the face tier or a machine-readable gap
 * sub-reason. Static walk, convert time only:
 *
 *  · bspline/bezier SURFACES are the STL/mesh-import conversion signature
 *    (FreeCAD writes imported tessellations as bspline surface composites) —
 *    `no-solid:tessellation-import` (Tier D; no analytic parameters exist).
 *  · a face / compound-of-faces whose faces are all planar walks the Tier A
 *    face tier (constructively verified — see {@link tryFaceTier}).
 *  · a SHELL all of whose faces are triangles is the faceted tessellation
 *    form (the `Guss&Roch\Foot all stl import` shell[540..596]:plane
 *    bucket) — `no-solid:tessellation-import` (plan O1: no sew rebuild).
 *  · any other shell keeps a descriptive `no-solid:shell:<surfaces>` bucket
 *    (Tier B — `shell:cylinder+plane`, Switching power supply; deferred per
 *    plan O2).
 *  · a wire shape with bspline/bezier edges is `no-solid:bspline-wire`
 *    (Tier C — the faijs script face has no bspline segment model yet;
 *    `interpolatePoints` approximation would violate the no-approximation
 *    discipline, so the gap stays explicit until faijs grows one).
 *  · everything else describes its own topology (`no-solid:<top>[:<detail>]`)
 *    — the blanket `no-solid` reason is gone.
 */
function analyzeNoSolidShape(kernel: AnalyticKernel, handle: number): PartFeatureRebuild {
  const top = kernel.getShapeType(handle);
  const faces = kernel.getSubShapes(handle, 'face');
  if (faces.length > 0) {
    const surfs = new Set<string>();
    for (const f of faces) surfs.add(kernel.surfaceType(f));
    const surfKey = [...surfs].sort().join('+');
    if (surfs.has('bspline') || surfs.has('bezier')) {
      return { tier: 'gap', reason: 'no-solid:tessellation-import' };
    }
    if (top === 'face' || top === 'compound') {
      if (surfs.size !== 1 || !surfs.has('plane')) {
        return { tier: 'gap', reason: `no-solid:${top}:${surfKey}` };
      }
      return tryFaceTier(kernel, faces);
    }
    if (top === 'shell') {
      // Triangulated faceting: every face exactly 3 edges (the Foot
      // shell:N:plane bucket — an STL import FreeCAD triangulated into
      // planar triangles; sewing it back is Tier D by plan O1).
      const allTriangles = faces.every((f) => kernel.getSubShapes(f, 'edge').length === 3);
      if (allTriangles) return { tier: 'gap', reason: 'no-solid:tessellation-import' };
      return { tier: 'gap', reason: `no-solid:shell:${surfKey}` };
    }
    return { tier: 'gap', reason: `no-solid:${top}:${surfKey}` };
  }
  const edges = kernel.getSubShapes(handle, 'edge');
  if (edges.length > 0) {
    // W13：top 为单条解析边（line / circle-arc）时直接重建为 cad.edge /
    // cad.circleArc；失败继续走既有 wire tier 与机读 gap 口径。
    if (top === 'edge') {
      const edgePlan = analyzeSingleEdgeShape(kernel, handle);
      if (edgePlan.tier === 'edge') return edgePlan;
    }
    // P3-1：无实体平面 wire / edge 走 L2 `wire` tier（精确 line/circle/
    // bspline/bezier 曲线按平面投影重建为 sketchOnPlane as:'wire'）。失败保持
    // 原有机读 gap 桶（bspline-wire / wire:<curves>），不改旧计数口径。
    const wirePlan = analyzePlanarWireShape(kernel, handle);
    if (wirePlan.tier === 'wire') return wirePlan;
    const curves = new Set<string>();
    for (const e of edges) curves.add(kernel.curveType(e));
    const curveKey = [...curves].sort().join('+');
    if (curves.has('bspline') || curves.has('bezier')) {
      return { tier: 'gap', reason: 'no-solid:bspline-wire' };
    }
    return { tier: 'gap', reason: `no-solid:wire:${curveKey}` };
  }
  return { tier: 'gap', reason: `no-solid:${top}` };
}

/**
 * P2-R2 Tier A — constructively verify the planar face tier: a lone face, or
 * a compound whose members are all faces, all co-planar, every edge a `line`
 * (curve identity discipline: curve edges refuse the tier, never
 * subdivided), every wire one closed loop, and the outer/hole nesting
 * exactly the classification faijs' `organiseBlueprints` will re-derive at
 * run time (first-segment-midpoint containment probe, boundary = outside).
 * The constructive check re-builds the very blueprint that will be emitted
 * (per face: outer wire → makeFace, holes → addHolesInFace) in the kernel
 * and requires area + centroid to match 1e-6 relative — a mis-classified
 * shape can never carry this verdict. Faces are NOT released — they are
 * owned by the caller's shape.
 */
function tryFaceTier(kernel: AnalyticKernel, faces: number[]): FaceRebuild | RebuildGap {
  // Common plane frame: the first face's surface centroid as origin, its
  // oriented normal; the in-plane x axis comes from the first edge run (the
  // capContours convention). Every contour of every face is expressed in
  // this ONE frame — a multi-plane compound cannot ride a single
  // sketchOnPlane call and is refused.
  const uv0 = kernel.uvBounds(faces[0]!);
  const n0 = kernel.surfaceNormal(faces[0]!, (uv0.uMin + uv0.uMax) / 2, (uv0.vMin + uv0.vMax) / 2);
  const normal = unit([n0.x, n0.y, n0.z]);
  if (!normal) return { tier: 'gap', reason: 'no-solid:face-frame-undetermined' };
  const c0 = kernel.getSurfaceCenterOfMass(faces[0]!);
  const origin: Vec3 = [c0.x, c0.y, c0.z];
  for (let i = 1; i < faces.length; i++) {
    const f = faces[i]!;
    const uv = kernel.uvBounds(f);
    const n = kernel.surfaceNormal(f, (uv.uMin + uv.uMax) / 2, (uv.vMin + uv.vMax) / 2);
    const d = unit([n.x, n.y, n.z]);
    // Either orientation is the same infinite plane (the emitted contours
    // carry the orientation for the whole face).
    if (!d || Math.abs(dot(d, normal)) < 1 - 1e-9) {
      return { tier: 'gap', reason: 'no-solid:face-not-coplanar' };
    }
    const c = kernel.getSurfaceCenterOfMass(f);
    if (Math.abs(dot(sub(c, origin), normal)) > 1e-7) {
      return { tier: 'gap', reason: 'no-solid:face-not-coplanar' };
    }
  }
  let xAxis: Vec3 | undefined;
  const project = (p: { x: number; y: number; z: number }): Point2 => {
    const rel = sub(p, origin);
    const y: Vec3 = cross(normal, xAxis!);
    return [dot(rel, xAxis!), dot(rel, y)];
  };
  // Deterministic in-plane x axis from an edge chord (or its 1/3 sample when
  // the chord degenerates, e.g. a lone closed curve), with a fixed fallback
  // orthogonal to the normal. First edge of the first wire reproduces the
  // previous all-line frame convention exactly.
  const firstAxisFrom = (edge: number): Vec3 | undefined => {
    const { first, last } = kernel.curveParameters(edge);
    const p0 = kernel.curvePointAtParam(edge, first);
    const pick = (p: { x: number; y: number; z: number }): Vec3 | undefined => {
      const run = sub(p, [p0.x, p0.y, p0.z]);
      const inPlane: Vec3 = [
        run[0] - dot(run, normal) * normal[0],
        run[1] - dot(run, normal) * normal[1],
        run[2] - dot(run, normal) * normal[2],
      ];
      return unit(inPlane);
    };
    const chord = pick(kernel.curvePointAtParam(edge, last));
    if (chord) return chord;
    const third = pick(kernel.curvePointAtParam(edge, first + (last - first) / 3));
    if (third) return third;
    const ref: Vec3 = Math.abs(normal[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    return unit(cross(normal, ref));
  };
  // Per face: wires → chained closed contours, in wire order. W15 allows
  // analytic curve edges (circle / bezier / bspline) on a single face via the
  // same exact DraftEdge reader that drives the wire tier; W16 opens
  // multi-wire curved holes on that single face now that the containment
  // probe mirrors faijs' curved Blueprint.isInside. Multi-face curved
  // compounds keep the refused gap.
  const faceContours: DraftContour[][] = [];
  const draftKernel = kernel as unknown as Parameters<typeof readDraftEdge>[0];
  for (const f of faces) {
    const wires = kernel.getSubShapes(f, 'wire');
    if (wires.length === 0) return { tier: 'gap', reason: 'no-solid:face-no-wire' };
    const contours: DraftContour[] = [];
    for (const w of wires) {
      const edges = kernel.getSubShapes(w, 'edge');
      if (edges.length === 0) return { tier: 'gap', reason: 'no-solid:wire-no-edges' };
      const draftEdges: DraftEdge[] = [];
      for (const e of edges) {
        const kind = kernel.curveType(e);
        if (kind !== 'line' && kind !== 'circle' && kind !== 'bezier' && kind !== 'bspline') {
          return { tier: 'gap', reason: `no-solid:face-edge-curve-unsupported:${kind}` };
        }
        if (kind !== 'line' && faces.length > 1) {
          return { tier: 'gap', reason: `no-solid:face-edge-curve-unsupported:${kind}` };
        }
        if (!xAxis) {
          xAxis = firstAxisFrom(e);
          if (!xAxis) return { tier: 'gap', reason: 'no-solid:face-frame-undetermined' };
        }
        if (kind === 'line') {
          const { first, last } = kernel.curveParameters(e);
          const p0 = kernel.curvePointAtParam(e, first);
          const p1 = kernel.curvePointAtParam(e, last);
          const a = project(p0);
          const b = project(p1);
          draftEdges.push({ a, b, segments: [lineSegment(a, b)] });
        } else {
          const piece = readDraftEdge(draftKernel, e, (x, y, z) => project({ x, y, z }));
          if (!piece) return { tier: 'gap', reason: `no-solid:face-edge-unreadable:${kind}` };
          draftEdges.push(piece);
        }
      }
      // One wire is one closed loop (the `cap-open-contour` discipline).
      const chained = chainDraftEdges(draftEdges, draftTolerance(draftEdges));
      if (chained.length !== 1 || !chained[0]!.closed) {
        return { tier: 'gap', reason: 'no-solid:face-open-contour' };
      }
      contours.push(chained[0]!);
    }
    faceContours.push(contours);
  }
  if (!xAxis) return { tier: 'gap', reason: 'no-solid:face-frame-undetermined' };
  // Outer/hole classification — the organiseBlueprints mirror. W16: the
  // probe point and containment test now come from faijs' own Blueprint /
  // curve2d implementation on the exact contours the script emits, so curved
  // holes (circle / bezier / bspline) are classified with the same curve
  // point-containment rules the runtime re-derives. Probe each contour at its
  // first curve's parameter midpoint; a contour is a hole of exactly the one
  // outer that contains the probe. A face whose contour is contained in
  // ANOTHER face's contour (island in a hole, nested face) has no
  // un-contained outer of its own and is refused — organise would silently
  // fold it into the wrong face.
  const all = faceContours.flat();
  let blueprints: Blueprint[];
  try {
    blueprints = all.map(faijsBlueprintOfContour);
  } catch {
    // faijs profileSegToCurve would reject the emitted contour at run time;
    // conversion-time refusal keeps the runtime failure impossible.
    return { tier: 'gap', reason: 'no-solid:face-contour-invalid' };
  }
  const probes = blueprints.map(probeOfBlueprint);
  const isIn: number[][] = blueprints.map((_, i) =>
    blueprints.reduce<number[]>((acc, other, j) => {
      if (j !== i && other.isInside(probes[i]!)) acc.push(j);
      return acc;
    }, []),
  );
  let cursor = 0;
  for (const contours of faceContours) {
    const idxs = contours.map((_, k) => cursor + k);
    cursor += contours.length;
    const outers = idxs.filter((i) => isIn[i]!.length === 0);
    if (outers.length !== 1) {
      return { tier: 'gap', reason: 'no-solid:face-nesting-unsupported' };
    }
    const outer = outers[0]!;
    for (const i of idxs) {
      const inside = isIn[i]!;
      if (i !== outer && (inside.length !== 1 || inside[0] !== outer)) {
        return { tier: 'gap', reason: 'no-solid:face-nesting-unsupported' };
      }
    }
  }
  // Constructive verification: re-build the emitted blueprint in the kernel
  // and require area + centroid to match. A kernel construction failure here
  // is a tier refusal, not an error — the emitted code would fail the same
  // way at run time, so the shape ships as an explicit gap instead.
  const mark = kernel.checkpoint();
  try {
    const p3 = (x: number, y: number): KVec3 => {
      const yAxis = cross(normal, xAxis!);
      return {
        x: origin[0] + x * xAxis![0] + y * yAxis[0],
        y: origin[1] + x * xAxis![1] + y * yAxis[1],
        z: origin[2] + x * xAxis![2] + y * yAxis[2],
      };
    };
    const wireOf = (c: DraftContour): number =>
      kernel.makeWire(c.segments.map(faceSegmentEdge));
    const faceSegmentEdge = (s: DraftSegment): number => {
      if (s.kind === 'line') {
        return kernel.makeLineEdge(p3(s.x1, s.y1), p3(s.x2, s.y2));
      }
      if (s.kind === 'arc') {
        const full = Math.hypot(s.x2 - s.x1, s.y2 - s.y1) <= 1e-9 * Math.max(1, s.radius);
        if (full) {
          if (!kernel.makeCircleEdge) throw new Error('makeCircleEdge unavailable');
          return kernel.makeCircleEdge(
            p3(s.cx, s.cy),
            { x: normal[0], y: normal[1], z: normal[2] },
            s.radius,
          );
        }
        const sweep = s.ccw
          ? norm2pi(s.endAngle - s.startAngle)
          : -norm2pi(s.startAngle - s.endAngle);
        const midAngle = s.startAngle + sweep / 2;
        return kernel.makeArcEdge(
          p3(s.x1, s.y1),
          p3(s.cx + s.radius * Math.cos(midAngle), s.cy + s.radius * Math.sin(midAngle)),
          p3(s.x2, s.y2),
        );
      }
      // W15: exact NURBS basis edge + faijs' own trimEdge subdivision.
      if (!kernel.makeBSplineEdge || !kernel.curveSplit) {
        throw new Error('makeBSplineEdge/curveSplit unavailable');
      }
      const poles: number[] = [];
      for (let i = 0; i + 1 < s.poles.length; i += 2) {
        const q = p3(s.poles[i]!, s.poles[i + 1]!);
        poles.push(q.x, q.y, q.z);
      }
      const full = kernel.makeBSplineEdge(
        poles,
        s.weights ? [...s.weights] : [],
        s.knots,
        s.multiplicities,
        s.degree,
        s.periodic,
      );
      const basis = kernel.curveParameters(full);
      const eps = 1e-9 * Math.max(1, Math.abs(basis.last - basis.first));
      let cur = full;
      if (s.last < basis.last - eps) cur = kernel.curveSplit(cur, s.last)[0];
      const trimmed = kernel.curveParameters(cur);
      if (s.first > trimmed.first + eps) cur = kernel.curveSplit(cur, s.first)[1];
      return cur;
    };
    let idx = 0;
    for (let fi = 0; fi < faces.length; fi++) {
      const contours = faceContours[fi]!;
      const outers = contours.map((_, k) => idx + k);
      idx += contours.length;
      const outerIdx = outers.find((i) => isIn[i]!.length === 0)!;
      const holeIdxs = outers.filter((i) => i !== outerIdx);
      let rebuilt = kernel.makeFace(wireOf(all[outerIdx]!));
      if (holeIdxs.length > 0) {
        rebuilt = kernel.addHolesInFace(rebuilt, holeIdxs.map((i) => wireOf(all[i]!)));
      }
      const area = kernel.getSurfaceArea(rebuilt);
      const targetArea = kernel.getSurfaceArea(faces[fi]!);
      const com = kernel.getSurfaceCenterOfMass(rebuilt);
      const tcom = kernel.getSurfaceCenterOfMass(faces[fi]!);
      const comOk =
        Math.abs(com.x - tcom.x) <= POS_REL_TOL * Math.max(1, Math.abs(tcom.x)) &&
        Math.abs(com.y - tcom.y) <= POS_REL_TOL * Math.max(1, Math.abs(tcom.y)) &&
        Math.abs(com.z - tcom.z) <= POS_REL_TOL * Math.max(1, Math.abs(tcom.z));
      if (
        !(comOk && Number.isFinite(area) && Math.abs(area - targetArea) <= AREA_REL_TOL * Math.max(1, Math.abs(targetArea)))
      ) {
        return { tier: 'gap', reason: 'no-solid:face-verify-mismatch' };
      }
    }
  } catch {
    return { tier: 'gap', reason: 'no-solid:face-verify-mismatch' };
  } finally {
    kernel.releaseSince(mark);
  }
  return {
    tier: 'face',
    plane: { origin, normal, xAxis },
    contours: all,
  };
}

/**
 * W16 — the organiseBlueprints probe point: the midpoint of the contour's
 * FIRST curve on its parameter domain (`addContainmentInfo` in faijs
 * `geometry2d/organise.js`), evaluated on the faijs curve itself.
 */
function probeOfBlueprint(bp: Blueprint): Point2 {
  const first = bp.curves[0]!;
  const b = curveBounds(first);
  return evaluateCurve2d(first, (b.first + b.last) / 2);
}

/** Snap an emitted coordinate to +0 when within the emission boundary's 1e-9. */
function snapEmitCoord(v: number): number {
  return Math.abs(v) <= 1e-9 ? 0 : v;
}

/**
 * W16 — build the faijs `Blueprint` the emitted `cad.sketchOnPlane` call
 * creates for one DraftContour. Segment lowering mirrors the script emission
 * boundary for the face-tier kinds (line / arc / spline): an arc becomes one
 * `centerStartEndArc` (a full circle two half arcs) with its end point
 * re-projected onto the start circle; a spline keeps its exact NURBS data and
 * trim span. `toContourBlueprints` then runs faijs' own `profileSegToCurve`
 * constructors (including arc validation), so a contour the runtime would
 * reject fails statically here instead of failing in the generated script.
 */
function faijsBlueprintOfContour(c: DraftContour): Blueprint {
  return toContourBlueprints([emittedContourRecord(c)])[0]!;
}

/** One contour in the exact segment-record shape the emission boundary writes. */
function emittedContourRecord(c: DraftContour): { segments: unknown[]; closed: boolean } {
  const segments: unknown[] = [];
  for (const s of c.segments) {
    if (s.kind === 'line') {
      segments.push({
        kind: 'line',
        x1: snapEmitCoord(s.x1), y1: snapEmitCoord(s.y1),
        x2: snapEmitCoord(s.x2), y2: snapEmitCoord(s.y2),
      });
      continue;
    }
    if (s.kind === 'spline') {
      segments.push({
        kind: 'spline',
        degree: s.degree,
        poles: [...s.poles],
        knots: [...s.knots],
        multiplicities: [...s.multiplicities],
        periodic: s.periodic,
        ...(s.weights ? { weights: [...s.weights] } : {}),
        first: s.first,
        last: s.last,
        x1: snapEmitCoord(s.x1), y1: snapEmitCoord(s.y1),
        x2: snapEmitCoord(s.x2), y2: snapEmitCoord(s.y2),
      });
      continue;
    }
    const ccw = s.ccw !== false;
    const cx = s.cx, cy = s.cy, radius = s.radius;
    const endpoint = (angle: number): [number, number] => [
      cx + radius * Math.cos(angle), cy + radius * Math.sin(angle),
    ];
    let x1 = s.x1, y1 = s.y1, x2 = s.x2, y2 = s.y2;
    if (![x1, y1].every(Number.isFinite)) [x1, y1] = endpoint(s.startAngle);
    if (![x2, y2].every(Number.isFinite)) [x2, y2] = endpoint(s.endAngle);
    const signed = ccw ? s.endAngle - s.startAngle : s.startAngle - s.endAngle;
    let sweep = signed;
    while (sweep <= 0) sweep += Math.PI * 2;
    while (sweep > Math.PI * 2) sweep -= Math.PI * 2;
    const pieces: { x1: number; y1: number; x2: number; y2: number }[] = [];
    if (s.startAngle === s.endAngle || sweep >= Math.PI * 2 - 1e-9) {
      const [mx, my] = endpoint(s.startAngle + (ccw ? Math.PI : -Math.PI));
      pieces.push({ x1, y1, x2: mx, y2: my }, { x1: mx, y1: my, x2: x1, y2: y1 });
    } else {
      pieces.push({ x1, y1, x2, y2 });
    }
    for (const piece of pieces) {
      const r1 = Math.hypot(piece.x1 - cx, piece.y1 - cy);
      const dx = piece.x2 - cx, dy = piece.y2 - cy;
      const d = Math.hypot(dx, dy);
      const nx2 = r1 > 0 && d > 0 ? cx + (r1 * dx) / d : piece.x2;
      const ny2 = r1 > 0 && d > 0 ? cy + (r1 * dy) / d : piece.y2;
      segments.push({
        kind: 'centerStartEndArc',
        cx: snapEmitCoord(cx), cy: snapEmitCoord(cy),
        x1: snapEmitCoord(piece.x1), y1: snapEmitCoord(piece.y1),
        x2: snapEmitCoord(nx2), y2: snapEmitCoord(ny2),
        direction: ccw ? 'ccw' : 'cw',
      });
    }
  }
  return { segments, closed: c.closed === true };
}

/**
 * Constructively verify ONE solid handle as a prism of one of its planar cap
 * faces (volume + center of mass reproduced by a convert-time kernel
 * extrude), or refute it with an explicit gap. The handle is NOT released —
 * it is owned by the caller's shape.
 */
function analyzePrismSolidHandle(kernel: AnalyticKernel, solid: number, emitQuantum?: number): PrismRebuild | RebuildGap {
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
          const dirs: Vec3[] = [];
          for (const s of [1, -1]) {
            dirs.push([s * g.normal[0] * d, s * g.normal[1] * d, s * g.normal[2] * d]);
          }
          // P1-8（斜棱柱）：端帽对是平移拷贝而非沿法向正投影时（Pocket Direction
          // 偏离草图法向，library2/015 Pocket009：t=(0,300,15)），用两端帽质心差
          // 作为平移候选再做同口径构造性核对。只在两端帽均为单面片段时启用
          // （多片段组的 ref 是首片段质心，不能当整帽质心用）。
          const other = g === ga ? gb : ga;
          if (g.faces.length === 1 && other.faces.length === 1) {
            try {
              const c1 = kernel.getSurfaceCenterOfMass(cap.face);
              const c2 = kernel.getSurfaceCenterOfMass(other.faces[0]!);
              const t: Vec3 = [c2.x - c1.x, c2.y - c1.y, c2.z - c1.z];
              const tl = norm3(t);
              if (Number.isFinite(tl) && tl > 1e-6) {
                // 只在与法向非平行时追加（正交棱柱已由法向候选覆盖）
                const u = unit(t);
                if (u && Math.abs(dot(u, g.normal)) < 1 - 1e-7) {
                  dirs.push(t, [-t[0], -t[1], -t[2]]);
                }
              }
            } catch {
              // 质心读取失败：保持原有法向候选，不追加斜棱柱
            }
          }
          for (const dir of dirs) {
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
            const res = capContours(kernel, cap.face, g.ref, g.normal, emitQuantum);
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
function analyzeRevoluteSolidHandle(kernel: AnalyticKernel, solid: number, emitQuantum?: number): RevoluteRebuild | RebuildGap {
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
  const plan = tryRevoluteAxis(kernel, solid, com, targetVol, dirs[0]!, emitQuantum);
  return plan ?? { tier: 'gap', reason: 'not-revolute' };
}

/** One axis candidate; all kernel temporaries live inside a checkpoint pair. */
function tryRevoluteAxis(
  kernel: AnalyticKernel,
  solid: number,
  com: Vec3,
  targetVol: number,
  dir: Vec3,
  emitQuantum?: number,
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
    let contours = chainDraftEdges(kept, tol, emitQuantum);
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
 * P2-R3 Tier H (plan §3.5) — constructively verify ONE solid handle as a
 * pocket prism: a base prism (a cap-face candidate of an anti-parallel cap
 * pair, extruded the pair separation) minus INTERIOR shelf-face pocket cuts.
 * A shelf is a plane face parallel to the caps, strictly between them; the
 * shelf face IS the pocket bottom, its own contour the cut footprint; the
 * tool is the shelf face extruded toward the cap the pocket opens to (depth
 * d − s upward-facing, s downward-facing), cut sequentially. Double-op
 * discipline (extrude + cut, runtime `cad.cut` exists); constructive check:
 * volume + center of mass vs the frozen solid at the shared tolerance, or
 * the tier refuses. The handle is NOT released — it is owned by the caller.
 *
 * Deterministic budgets (static verdicts, machine-independent — the corpus
 * pathological shapes measured 198 faces / 52 plane groups / 612 anti-parallel
 * pairs / 7586 summed shelf faces on ONE solid, 40 s+ per walk, and worse
 * beyond; every probe HIT measured faces ≤ 28 / groups ≤ 16 / cuts ≤ 3):
 *  · faces > 96 or oriented plane groups > 24 → refuse before any scan;
 *  · more than 8 shelf faces in one orientation → skip that orientation;
 *  · a global constructive-op budget (extrude + cut attempts) of 512 → refuse.
 * The same shape therefore always yields the same verdict at the same cost.
 */
function analyzePocketPrismSolidHandle(kernel: AnalyticKernel, solid: number, emitQuantum?: number): PocketPrismRebuild | RebuildGap {
  const targetVol = kernel.getVolume(solid);
  if (!Number.isFinite(targetVol) || targetVol <= 0) {
    return { tier: 'gap', reason: 'degenerate-volume' };
  }
  const targetCom = kernel.getCenterOfMass(solid);
  const faces = kernel.getSubShapes(solid, 'face');
  if (faces.length > 96) {
    return { tier: 'gap', reason: 'pocket-budget:faces' };
  }
  type PlaneGroup = { normal: Vec3; ref: Vec3; faces: number[] };
  const groups: PlaneGroup[] = [];
  for (const f of faces) {
    if (kernel.surfaceType(f) !== 'plane') continue;
    const c = kernel.getSurfaceCenterOfMass(f);
    const ref: Vec3 = [c.x, c.y, c.z];
    const uv = kernel.uvBounds(f);
    const n = kernel.surfaceNormal(f, (uv.uMin + uv.uMax) / 2, (uv.vMin + uv.vMax) / 2);
    const normal = unit([n.x, n.y, n.z]);
    if (!normal) continue;
    const g = groups.find(
      (g) => dot(g.normal, normal) > 1 - 1e-9 && Math.abs(dot(sub({ x: ref[0], y: ref[1], z: ref[2] }, g.ref), g.normal)) < 1e-7,
    );
    if (g) g.faces.push(f);
    else groups.push({ normal, ref, faces: [f] });
  }
  if (groups.length > 24) {
    return { tier: 'gap', reason: 'pocket-budget:plane-groups' };
  }
  const comOk = (com: { x: number; y: number; z: number }): boolean =>
    Math.abs(com.x - targetCom.x) <= 1e-6 * Math.max(1, Math.abs(targetCom.x)) &&
    Math.abs(com.y - targetCom.y) <= 1e-6 * Math.max(1, Math.abs(targetCom.y)) &&
    Math.abs(com.z - targetCom.z) <= 1e-6 * Math.max(1, Math.abs(targetCom.z));
  let contourGap: string | undefined;
  let ops = 0; // deterministic constructive-op budget (extrude + cut attempts)
  for (let i = 0; i < groups.length; i++) {
    const ga = groups[i]!;
    for (let j = i + 1; j < groups.length; j++) {
      const gb = groups[j]!;
      if (dot(ga.normal, gb.normal) > -0.999999) continue;
      const d = Math.abs(dot(sub({ x: gb.ref[0], y: gb.ref[1], z: gb.ref[2] }, ga.ref), ga.normal));
      if (!Number.isFinite(d) || d <= 1e-6) continue;
      for (const g of [ga, gb]) {
        const other = g === ga ? gb : ga;
        // u = unit direction from g's plane toward the other plane
        const sgn = Math.sign(dot(sub({ x: other.ref[0], y: other.ref[1], z: other.ref[2] }, g.ref), g.normal)) || 1;
        const u: Vec3 = [sgn * g.normal[0], sgn * g.normal[1], sgn * g.normal[2]];
        // interior shelf faces — each face is one pocket cut (probe semantics)
        const shelf: { f: number; s: number; toward: 1 | -1; normal: Vec3; ref: Vec3 }[] = [];
        let usable = true;
        for (const f of faces) {
          if (kernel.surfaceType(f) !== 'plane') continue;
          const c = kernel.getSurfaceCenterOfMass(f);
          const ref: Vec3 = [c.x, c.y, c.z];
          const s = dot(sub({ x: ref[0], y: ref[1], z: ref[2] }, g.ref), u);
          if (s <= 1e-7 || s >= d - 1e-7) continue; // on/e outside the slab — cap or wall level
          const uv = kernel.uvBounds(f);
          const n = kernel.surfaceNormal(f, (uv.uMin + uv.uMax) / 2, (uv.vMin + uv.vMax) / 2);
          const normal = unit([n.x, n.y, n.z]);
          if (!normal) {
            usable = false;
            break;
          }
          const par = dot(normal, u);
          if (par < -1 + 1e-9 || par > 1 - 1e-9) {
            shelf.push({ f, s, toward: par > 0 ? 1 : -1, normal, ref });
          }
          // non-parallel interior faces (pocket walls) are expected and skipped
        }
        if (!usable || shelf.length === 0 || shelf.length > 8) continue; // no shelf / over budget — the prism tier's business
        // base cap candidates: probe semantics — every face of the base group,
        // largest area first (the probe's verified order; a fused-group cap is
        // a DIFFERENT, stricter semantics that regressed probe-verified hits
        // whose cap level carries disjoint extra faces).
        const cands = [...g.faces].sort((a, b) => kernel.getSurfaceArea(b) - kernel.getSurfaceArea(a));
        for (const baseFace of cands) {
          if (ops >= 512) return { tier: 'gap', reason: contourGap ?? 'pocket-budget:ops' };
          ops++;
          try {
            const prism = kernel.extrude(baseFace, u[0] * d, u[1] * d, u[2] * d);
            if (!prism) continue;
            try {
              const pVol = kernel.getVolume(prism);
              if (!Number.isFinite(pVol) || pVol < targetVol * (1 - 1e-9)) continue; // pockets only remove
              let cur = prism;
              let curIsPrism = true;
              let cutOk = true;
              for (const sh of shelf) {
                if (ops >= 512) {
                  if (!curIsPrism) kernel.release(cur);
                  return { tier: 'gap', reason: contourGap ?? 'pocket-budget:ops' };
                }
                ops++;
                const depth = sh.toward > 0 ? d - sh.s : sh.s;
                const dirSign = sh.toward;
                const tool = kernel.extrude(sh.f, u[0] * depth * dirSign, u[1] * depth * dirSign, u[2] * depth * dirSign);
                if (!tool) {
                  cutOk = false;
                  break;
                }
                try {
                  const next = kernel.cut(cur, tool);
                  if (!next) {
                    cutOk = false;
                    break;
                  }
                  if (!curIsPrism) kernel.release(cur); // the previous intermediate cut result
                  cur = next;
                  curIsPrism = false;
                } finally {
                  kernel.release(tool);
                }
              }
              const releaseCur = () => {
                if (!curIsPrism) kernel.release(cur);
              };
              if (!cutOk) {
                releaseCur();
                continue;
              }
              const vol = kernel.getVolume(cur);
              const com = kernel.getCenterOfMass(cur);
              const matched =
                comOk(com) && Number.isFinite(vol) && Math.abs(vol - targetVol) <= VOL_REL_TOL * Math.max(1, Math.abs(targetVol));
              if (!matched) {
                releaseCur();
                continue;
              }
              // matched — extract the emittable plan (base cap + every shelf);
              // every source handle (baseFace, sh.f) is owned by the caller's
              // shape, the verification solid is released before returning.
              const baseRes = capContours(kernel, baseFace, g.ref, g.normal, emitQuantum);
              if ('tier' in baseRes) {
                contourGap ??= baseRes.reason;
                releaseCur();
                continue;
              }
              const pockets: PocketCutSpec[] = [];
              let chained = true;
              for (const sh of shelf) {
                const res = capContours(kernel, sh.f, sh.ref, sh.normal, emitQuantum);
                if ('tier' in res) {
                  contourGap ??= res.reason;
                  chained = false;
                  break;
                }
                const depth = sh.toward > 0 ? d - sh.s : sh.s;
                const dirSign = sh.toward;
                pockets.push({
                  plane: { origin: sh.ref, normal: sh.normal, xAxis: res.xAxis },
                  contours: res.contours,
                  dir: [sh.normal[0] * depth * dirSign, sh.normal[1] * depth * dirSign, sh.normal[2] * depth * dirSign],
                });
              }
              releaseCur();
              if (!chained) continue;
              return {
                tier: 'pocket-prism',
                plane: { origin: g.ref, normal: g.normal, xAxis: baseRes.xAxis },
                contours: baseRes.contours,
                dir: [u[0] * d, u[1] * d, u[2] * d],
                pockets,
              };
            } finally {
              kernel.release(prism);
            }
          } catch {
            continue; // OcctError (boolean/extrude failure) — honest miss
          }
        }
      }
    }
  }
  return { tier: 'gap', reason: contourGap ?? 'not-a-pocket-prism' };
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
  emitQuantum?: number,
): { contours: DraftContour[]; xAxis: Vec3 } | { tier: 'gap'; reason: string } {
  const wires = kernel.getSubShapes(face, 'wire');
  if (wires.length === 0) return { tier: 'gap', reason: 'cap-no-wire' };
  // Phase 1 — collect the raw per-edge data (ONE kernel pass). The in-plane
  // projection frame is established only in phase 2: a face whose first wire
  // starts with a FULL-CIRCLE edge (a round pocket bottom — Tier H probe hit
  // `Switching power supply` `Part__Feature009`) has p0 === p1 on that edge,
  // so a first-edge start→end frame degenerates; the frame must fall through
  // candidate runs (line/arc p1−p0, full-circle quarter-point run) until one
  // normalizes in-plane.
  type RawEdge = {
    kind: 'line' | 'circle' | 'spline';
    a: { x: number; y: number; z: number };
    b: { x: number; y: number; z: number };
    full?: boolean;
    m?: { x: number; y: number; z: number };
    q1?: { x: number; y: number; z: number };
    q3?: { x: number; y: number; z: number };
    // P1-8：bspline/bezier 边的精确 NURBS 控制数据（整条基曲线 + 本边裁剪参数）
    degree?: number;
    poles3?: number[];
    knots?: number[];
    multiplicities?: number[];
    periodic?: boolean;
    weights?: number[];
    first?: number;
    last?: number;
  };
  const MAX_CAP_SPLINE_POLES = 2048;
  let splinePoles = 0;
  const rawEdges: RawEdge[] = [];
  for (const w of wires) {
    const edges = kernel.getSubShapes(w, 'edge');
    if (edges.length === 0) return { tier: 'gap', reason: 'wire-no-edges' };
    for (const e of edges) {
      const kind = kernel.curveType(e);
      const { first, last } = kernel.curveParameters(e);
      const p0 = kernel.curvePointAtParam(e, first);
      const p1 = kernel.curvePointAtParam(e, last);
      if (kind === 'line') {
        rawEdges.push({ kind: 'line', a: p0, b: p1 });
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
          rawEdges.push({
            kind: 'circle', a: p0, b: p1, full: true,
            m: kernel.curvePointAtParam(e, first + span / 2),
            q1: kernel.curvePointAtParam(e, first + span / 4),
            q3: kernel.curvePointAtParam(e, first + (3 * span) / 4),
          });
        } else {
          rawEdges.push({ kind: 'circle', a: p0, b: p1, m: kernel.curvePointAtParam(e, (first + last) / 2) });
        }
      } else if (kind === 'bspline' || kind === 'bezier') {
        // P1-8：bspline/bezier 边保留精确曲线 — 读整条基曲线的 NURBS 控制数据，
        // 连同本边裁剪参数 (first,last) 一起交给 DraftSplineSegment（与
        // draft-draw 的 A2 exact-curve 同口径；不细分、不逼近）。
        const nd = kernel.getNurbsCurveData?.(e);
        if (
          !nd ||
          !Number.isFinite(nd.degree) ||
          nd.degree < 1 ||
          nd.poles.length < 6 ||
          nd.poles.length % 3 !== 0 ||
          nd.knots.length === 0 ||
          nd.knots.length !== nd.multiplicities.length
        ) {
          return { tier: 'gap', reason: `cap-edge-nurbs-data-unavailable:${kind}` };
        }
        const poleCount = nd.poles.length / 3;
        if (nd.rational === true && (!nd.weights || nd.weights.length !== poleCount)) {
          return { tier: 'gap', reason: 'cap-edge-spline-bad-weights' };
        }
        splinePoles += poleCount;
        if (splinePoles > MAX_CAP_SPLINE_POLES) {
          return { tier: 'gap', reason: 'cap-edge-spline-too-many-poles' };
        }
        rawEdges.push({
          kind: 'spline',
          a: p0,
          b: p1,
          m: kernel.curvePointAtParam(e, (first + last) / 2),
          degree: nd.degree,
          poles3: [...nd.poles],
          knots: [...nd.knots],
          multiplicities: [...nd.multiplicities],
          periodic: nd.periodic === true,
          ...(nd.rational === true && nd.weights ? { weights: [...nd.weights] } : {}),
          first,
          last,
        });
      } else {
        return { tier: 'gap', reason: `cap-edge-curve-unsupported:${kind}` };
      }
    }
  }
  // Phase 2 — establish the in-plane x axis from the first normalizable
  // candidate run, then project every edge in that single frame.
  let xAxis: Vec3 | undefined;
  const frameFrom = (p: { x: number; y: number; z: number }, q: { x: number; y: number; z: number }): Vec3 | undefined => {
    const run = sub(q, [p.x, p.y, p.z]);
    const inPlane: Vec3 = [
      run[0] - dot(run, normal) * normal[0],
      run[1] - dot(run, normal) * normal[1],
      run[2] - dot(run, normal) * normal[2],
    ];
    return unit(inPlane);
  };
  for (const re of rawEdges) {
    xAxis = frameFrom(re.a, re.b);
    if (!xAxis && re.kind === 'circle') {
      // a full circle's a→b run is degenerate — its quarter-point run is not
      xAxis = re.full && re.q1 ? frameFrom(re.a, re.q1) : re.m ? frameFrom(re.a, re.m) : undefined;
    }
    if (!xAxis && re.kind === 'spline' && re.m) {
      xAxis = frameFrom(re.a, re.m);
    }
    if (xAxis) break;
  }
  if (!xAxis) return { tier: 'gap', reason: 'cap-frame-undetermined' };
  const project = (p: { x: number; y: number; z: number }): Point2 => {
    const rel = sub(p, origin);
    const y: Vec3 = cross(normal, xAxis!);
    return [dot(rel, xAxis!), dot(rel, y)];
  };
  const allEdges: DraftEdge[] = [];
  for (const re of rawEdges) {
    const a = project(re.a);
    const b = project(re.b);
    if (re.kind === 'line') {
      allEdges.push({ a, b, segments: [lineSegment(a, b)] });
    } else if (re.kind === 'circle') {
      if (re.full) {
        const half1 = arcSegment(a, project(re.q1!), project(re.m!));
        const half2 = arcSegment(project(re.m!), project(re.q3!), b);
        if (!half1 || !half2) {
          return { tier: 'gap', reason: 'cap-full-circle-degenerate' };
        }
        allEdges.push({ a, b, segments: [half1, half2] });
      } else {
        allEdges.push({ a, b, segments: [arcSegment(a, project(re.m!), b) ?? lineSegment(a, b)] });
      }
    } else {
      // spline：控制点按同一端帽平面框架投影为 2D，权重/节点/重数/裁剪原样保留。
      const poles: number[] = [];
      const p3 = re.poles3!;
      for (let i = 0; i + 2 < p3.length; i += 3) {
        const pt = project({ x: p3[i]!, y: p3[i + 1]!, z: p3[i + 2]! });
        poles.push(pt[0], pt[1]);
      }
      const seg: DraftSplineSegment = {
        kind: 'spline',
        degree: re.degree!,
        poles,
        knots: re.knots!,
        multiplicities: re.multiplicities!,
        periodic: re.periodic === true,
        ...(re.weights ? { weights: re.weights } : {}),
        first: re.first!,
        last: re.last!,
        x1: a[0],
        y1: a[1],
        x2: b[0],
        y2: b[1],
      };
      allEdges.push({ a, b, segments: [seg] });
    }
  }
  // The SAME endpoint-match convention as the Draft path (`draftTolerance`,
  // 1e-5·m). A tighter hand-rolled bound (maxAbs·1e-9 ≈ 1.7e-7) was measured
  // WRONG on the corpus: boolean-derived solids carry OCCT vertex tolerances
  // up to ~1e-6·scale, so consecutive cap edges' stored endpoints disagree by
  // 6.57e-7 at 169 mm magnitude (`MIT e Ventilator` `Part__Feature`) — the
  // walk refused a chain the face's own topology guarantees closed.
  // 1e-5·m clears that by ~2500× while staying far under millimetre-scale
  // gaps between genuinely distinct vertices.
  const contours = chainDraftEdges(allEdges, draftTolerance(allEdges), emitQuantum);
  if (contours.length === 0) return { tier: 'gap', reason: 'cap-unchained' };
  if (contours.some((c) => !c.closed)) return { tier: 'gap', reason: 'cap-open-contour' };
  return { contours, xAxis };
}
