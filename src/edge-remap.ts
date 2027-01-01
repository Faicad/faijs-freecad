/**
 * edge-remap — G3-2b：FCStd EdgeN → faijs 重建链序号的转换期重映射
 *
 * 背景（G3-1 探针实证，Yellow_gearmotor_L）：PartDesign 特征形状是**累积语义**
 * ——FCStd 的 `Fillet.Base = Pad003 的 Edge16/4` 锚定在链累积体（冻结 .brp，
 * 30 条边）上；faijs 发射的 `edgeRef(Pad003, N)` 先前解析在 6 条边的单步形状
 * 上（域错，G3-1 已把基座重定向到链累积变量）；但域对了之后**枚举顺序仍漂移**
 * （TopExp::MapShapes 顺序随构建史/版本变化，运行期 edgeRef 解析到错误的边
 * ——取点产品 RUN-OK 但 volume 偏 12.7%）。
 *
 * 本模块在**转换期**重放运行期链的构造史（同一 kernel、同一 op 序、几何等价
 * 的输入——冻结 sketch/资产 .brp 已带全局坐标），对重放链与冻结累积体分别
 * 指纹（边端点坐标集），按**唯一对应**把 FCStd EdgeN 映射到重放序号 == 运行期
 * 序号。铁律：映射必须逐步唯一对应；任何一步一对多/丢失 ⇒ 显式失败（调用方
 * 判 bake），绝不静默取近似序号。
 *
 * v1 重放 op 集（实测 still-failing 语料的链上 op 分布后定型）：Pad/Revolution
 * 的面挤出/旋转（fromBREP 冻结 sketch 面 + Length/Reversed）、Pocket/Cut 的
 * 减（同上）、非累积体的 fromBREP（Part::Box/Cylinder 等图元与 import_brep
 * 资产——它们的冻结 Shape 即单步形状）。UpTo/镜像族 ⇒ 重放失败 ⇒ bake；
 * Midplane ⇒ 双臂棱柱 fuse 回放（N-4.3, 2026-10-15，镜像运行期发射）。
 *
 * N-4.4 轮廓域保真守卫（2026-10-16）：profile 特征的重放 extrusion 用的是
 * **冻结草图 Shape**（FreeCAD 存下的 geometry 线集合），而运行期发射的是
 * `cad.createSketch`（解算 → contour 构面）后的 extrude——两者的边集只当「冻结
 * 线集 ≡ contour 边集」时才相等。草图带**不在任何 contour 上的几何**（内环
 * 线，如把引脚方框切开的对角线）时冻结线集更大，两个序号域漂移，映射出的
 * 每个序号都是毒药（运行期 edgeRef 解析错边/邻面无 role lineage）。调用方
 * 经 `profileContourEdgeCounts` 传入每张草图解算 contour 的边数；计数不符
 * ⇒ 确定性域漂移 ⇒ 诚实 bake（判据是框架无关的拓扑计数）。
 */

import type { FcstdDocument, FcstdObject } from './document.js';
import { memberText, type FcstdArchive } from './unpack.js';
import { shapeBrpFile } from './external-geo.js';
import { placementOf, quatToMatrix, applyPlacement, type Placement } from './placement.js';
import { featureTypeOf, prepareContoursForEmission, resolveAxisRef, sameSideSpan, sideModeOf, sideReachPair, sideReachPairSym, type SideMode } from './feature-translate.js';
import { bidirectionalReach, pocketCutDirSignOf, propScalar, SUBTRACTIVE_TOOL_FUZZY } from './feature-translate.js';
import type { SubtractiveToolPlan } from './rebuild/subtractive-tool.js';
import type { PrismRebuild, RevoluteRebuild } from './rebuild/brep-analytic.js';
import type { DraftContour } from './draft-draw.js';
import { toContourBlueprints } from '@faicad/faijs/api/profile';
import { liftCurve2dToPlane } from '@faicad/faijs/geometry2d/bridge/lift-on-plane';
import { makePlane } from '@faicad/faijs/geometry2d/bridge/plane';

/** 一条边的指纹：两端顶点坐标（0.1 nm 量化、排序），构造史无关。 */
export type EdgeFp = [number, number, number][];

/** S2：曲线感知边身份（开放边要求端点+类型+弧长+中段采样；闭合边不依赖双顶点）。 */
export interface CurveEdgeIdentity {
  geometry: string;
  length: number;
  /** 参数域 first/mid/last 采样点（闭合边首末点相同，mid 提供相位）。 */
  samples: [number, number, number][];
  /** 顶点坐标（闭合圆仅 1 个缝顶点）；仅用于诊断/兼容旧指纹域。 */
  vertices: EdgeFp;
}

/** S2 曲线感知身份匹配的输入（与 EdgeFp 解耦，便于单测）。 */
export interface CurveEdgeMatcher {
  sameGeometry(a: CurveEdgeIdentity, b: CurveEdgeIdentity, tol?: number): boolean;
}

/** W4：接缝边邻接曲面的几何参数（occt-wasm `surfaceData` 子集）。 */
interface SeamSurfaceData {
  kind?: string;
  axis?: { x: number; y: number; z: number };
  location?: { x: number; y: number; z: number };
  semiAngle?: number;
  refRadius?: number;
}

/** 重映射判定（computeEdgeOrdinalRemap 的结果；失败 ⇒ 调用方对该特征 bake）。 */
export type EdgeOrdinalRemap = { ok: true; map: Map<number, number> } | { ok: false; reason: string };

/**
 * N-5.1：草图解算后的 2D 轮廓（sketch-local，z=0 平面）——与 faijs
 * `extractContours` 产出的 `Contour` 结构同形。运行期 `cad.createSketch` 用同样的
 * 轮廓构面后 extrude；重放走同一条路（绕过冻结草图 Shape 的边枚举序），使重放域
 * == 运行期域，序号漂移从根上消失。
 */
export type SketchContourSeg =
  | { kind: 'line'; x1: number; y1: number; x2: number; y2: number }
  // 0.54.0：legacy `arc` 已从 faijs profile/sketch 面移除，统一为 `centerAngleArc`
  // （角度字段为弧度、不带端点；与 `@faicad/faijs/sketch` 的 ContourSeg 对齐）。
  | { kind: 'centerAngleArc'; cx: number; cy: number; radius: number; startAngle: number; endAngle: number; ccw: boolean }
  // Phase 3 (G1-3/G1-7): faijs 0.48+ contour segments include spline and
  // ellipse kinds. edge-remap only processes line/arc segments; the others
  // are accepted structurally and skipped in the processing loops.
  | { kind: 'spline'; degree: number; poles: number[]; knots: number[]; multiplicities: number[]; periodic?: boolean; weights?: number[]; first?: number; last?: number; x1: number; y1: number; x2: number; y2: number }
  | { kind: 'ellipse'; cx: number; cy: number; majorRadius: number; minorRadius: number; angleXU: number; startAngle?: number; endAngle?: number; x1: number; y1: number; x2: number; y2: number }
  // Phase 5 (G1-1): hyperbola and parabola contour segments.
  | { kind: 'hyperbola'; cx: number; cy: number; majorRadius: number; minorRadius: number; angleXU: number; startParam: number; endParam: number; x1: number; y1: number; x2: number; y2: number }
  | { kind: 'parabola'; vx: number; vy: number; angleXU: number; focal: number; startParam: number; endParam: number; x1: number; y1: number; x2: number; y2: number };
export type SketchContour = { segments: SketchContourSeg[]; closed: boolean };

/**
 * 从 kernel 句柄提取边指纹（两端顶点；退化边顶点数 < 2 ⇒ 空数组，匹配自然失败）。
 */
export function edgeFingerprint(kernel: EdgeRemapKernel, edgeHandle: unknown): EdgeFp {
  const verts = kernel.getSubShapes(edgeHandle, 'vertex');
  const pts: EdgeFp = [];
  for (const v of verts) {
    try {
      const p = kernel.vertexPosition(v);
      pts.push([Number(p.x.toFixed(7)), Number(p.y.toFixed(7)), Number(p.z.toFixed(7))]);
    } catch {
      return [];
    }
  }
  pts.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
  return pts;
}

/**
 * 纯匹配器：冻结侧 EdgeN（1 起）× 重放侧序号（1 起）按指纹一一对应。
 * `only` 限定需要判定的冻结序号（1 起）——只要求**被引用的边**唯一对应；
 * 未引用边的重复/丢失不阻断（对称几何在 fuse 后常产生同指纹边，G3-2b 取点
 * 实证：Edge21 一对多但 Edge16/4 唯一——全量唯一判据过度保守，违反 R-C）。
 * 被引用边命中 0 个或 ≥2 个同指纹重放边 ⇒ 失败（调用方 bake）。
 */
export function matchEdgeOrdinals(
  frozen: EdgeFp[],
  replay: EdgeFp[],
  only?: readonly number[],
): { ok: true; map: Map<number, number> } | { ok: false; reason: string } {
  const map = new Map<number, number>();
  const wanted = only ?? frozen.map((_, i) => i + 1);
  for (const n of wanted) {
    const fp = frozen[n - 1];
    // F-2 (2026-10-07, door-rod-ring probe + bucket retest): a CLOSED edge
    // (full circle) has ONE seam vertex and its 1-point fingerprint DOES match
    // uniquely at convert time — but the bucket retest refuted the relaxed
    // guard: 8/16 products regressed gap->RUN-FAIL (runtime edgeRef rejects
    // those refs: no-role-lineage / ordinal drift the static match cannot
    // see), vs only 2 RUN-OK improvements. Per the iron rule the strict
    // guard stays: closed-edge refs keep the honest bake until the runtime
    // rejection cause is statically decidable.
    if (!fp || fp.length < 2) return { ok: false, reason: `frozen edge ${n} degenerate (vertex count ${fp?.length ?? 0})` };
    const hits: number[] = [];
    for (let j = 0; j < replay.length; j++) {
      const rp = replay[j]!;
      if (rp.length !== fp.length) continue;
      if (fp.every((p, k) => Math.abs(p[0] - rp[k]![0]!) < 1e-6 && Math.abs(p[1] - rp[k]![1]!) < 1e-6 && Math.abs(p[2] - rp[k]![2]!) < 1e-6)) {
        hits.push(j + 1);
      }
    }
    if (hits.length !== 1) {
      return { ok: false, reason: `frozen edge ${n} matched ${hits.length} replay edges (need exactly 1)` };
    }
    map.set(n, hits[0]!);
  }
  return { ok: true, map };
}

/** S2：从 kernel 句柄提取曲线感知边身份；kernel 不暴露曲线方法时返回 undefined。 */
export function curveEdgeIdentity(kernel: EdgeRemapKernel, edgeHandle: unknown): CurveEdgeIdentity | undefined {
  const k = kernel as EdgeRemapKernel & {
    curveType?: (e: unknown) => string;
    curveParameters?: (e: unknown) => { first: number; last: number };
    curvePointAtParam?: (e: unknown, p: number) => { x: number; y: number; z: number };
    curveLength?: (e: unknown) => number;
  };
  if (typeof k.curveType !== 'function' || typeof k.curveParameters !== 'function'
    || typeof k.curvePointAtParam !== 'function' || typeof k.curveLength !== 'function') {
    return undefined;
  }
  try {
    const geometry = String(k.curveType(edgeHandle));
    const { first, last } = k.curveParameters(edgeHandle);
    const mid = first + (last - first) / 2;
    const toTuple = (p: { x: number; y: number; z: number }): [number, number, number] =>
      [Number(p.x.toFixed(7)), Number(p.y.toFixed(7)), Number(p.z.toFixed(7))];
    const samples = [
      toTuple(k.curvePointAtParam(edgeHandle, first)),
      toTuple(k.curvePointAtParam(edgeHandle, mid)),
      toTuple(k.curvePointAtParam(edgeHandle, last)),
    ];
    const length = Number(k.curveLength(edgeHandle));
    if (!Number.isFinite(length)) return undefined;
    return { geometry, length, samples, vertices: edgeFingerprint(kernel, edgeHandle) };
  } catch {
    return undefined;
  }
}

/** S2：曲线感知身份相等（类型精确、采样点/弧长在 tol 内）。 */
export function sameCurveEdgeIdentity(a: CurveEdgeIdentity, b: CurveEdgeIdentity, tol = 1e-6): boolean {
  if (a.geometry !== b.geometry) return false;
  if (!Number.isFinite(a.length) || !Number.isFinite(b.length) || Math.abs(a.length - b.length) > tol) return false;
  if (a.samples.length !== b.samples.length) return false;
  const pointsNear = (sa: readonly [number, number, number][], sb: readonly [number, number, number][]): boolean => {
    if (sa.length !== sb.length) return false;
    for (let i = 0; i < sa.length; i++) {
      for (let j = 0; j < 3; j++) {
        if (Math.abs(sa[i]![j] - sb[i]![j]) > tol) return false;
      }
    }
    return true;
  };
  // 曲线方向反转（end→start）是同一几何身份：允许采样序列反向比较。
  return pointsNear(a.samples, b.samples) || pointsNear(a.samples, [...b.samples].reverse());
}

/**
 * S2：曲线感知边序号匹配。`only` 指定的每条冻结边必须在重放域唯一命中，
 * 且映射结果一对一；否则 fail-closed。
 */
export function matchCurveEdgeOrdinals(
  frozen: readonly (CurveEdgeIdentity | undefined)[],
  replay: readonly (CurveEdgeIdentity | undefined)[],
  only?: readonly number[],
): { ok: true; map: Map<number, number> } | { ok: false; reason: string } {
  const map = new Map<number, number>();
  const used = new Set<number>();
  const wanted = only ?? frozen.map((_, i) => i + 1);
  for (const n of wanted) {
    const fp = frozen[n - 1];
    if (!fp) return { ok: false, reason: `frozen edge ${n} has no curve identity` };
    const hits: number[] = [];
    for (let j = 0; j < replay.length; j++) {
      const rp = replay[j];
      if (rp && sameCurveEdgeIdentity(fp, rp)) hits.push(j + 1);
    }
    if (hits.length !== 1) return { ok: false, reason: `frozen edge ${n} matched ${hits.length} replay edges by curve identity (need exactly 1)` };
    const hit = hits[0]!;
    if (used.has(hit)) return { ok: false, reason: `replay edge ${hit} matched more than one frozen edge` };
    used.add(hit);
    map.set(n, hit);
  }
  return { ok: true, map };
}

/** 重放器的最小 kernel 面（EdgeRemapKernel）：只列实际调用的方法。 */
export interface EdgeRemapKernel {
  fromBREP(brp: string): unknown;
  getSubShapes(shape: unknown, type: 'edge' | 'vertex' | 'face' | 'solid'): unknown[];
  vertexPosition(v: unknown): { x: number; y: number; z: number };
  extrude(shape: unknown, dx: number, dy: number, dz: number): unknown;
  /** C3-D7: occt-wasm L1 `translate(id, dx, dy, dz)`——同侧跨度（Length2<0）
   *  重放时把厚度 T 的棱柱沿轴平移 lo，与运行期 `cad.place` 偏移同源。 */
  translate(shape: unknown, dx: number, dy: number, dz: number): unknown;
  /** §6.2: 旋转扫掠（BRepPrimAPI_MakeRevol）——把面绕 `{point,direction}`
   *  轴旋转 `angleRad` 弧度。签名与 occt-wasm L1 `OcctKernel.revolve` 逐项
   *  对齐（convert.ts 把 initOcctWasm() 的返回直接当本接口用，不再包一层）。 */
  revolve(shape: unknown, axis: { point: { x: number; y: number; z: number }; direction: { x: number; y: number; z: number } }, angleRad: number): unknown;
  fuse(a: unknown, b: unknown, tools: unknown[], tol: number): unknown;
  cut(a: unknown, b: unknown, tools: unknown[], tol: number): unknown;
  /** occt-wasm L1: constant-radius fillet on edge handles (G3-2f replay). */
  fillet(solid: unknown, edges: unknown[], radius: number): unknown;
  /** occt-wasm L1: chamfer on edge handles (G3-2g replay). `distance` mirrors
   *  the occt-wasm ChamferDistance (scalar = symmetric setback). */
  chamfer(solid: unknown, edges: unknown[], distance: unknown): unknown;
  /** W4: occt-wasm L1 distance+angle chamfer（PartDesign ChamferType=2）。
   *  `angleDeg` 为**度**（原始 occt-wasm `chamferDistAngle` 形参口径，与 faijs
   *  `cad.chamfer({type:'distanceAngle', angle:<rad>})` 经适配层转度后同源）。 */
  chamferDistAngle?(solid: unknown, edges: unknown[], distance: number, angleDeg: number): unknown;
  release(shape: unknown): void;
  /** N-5.1: occt-wasm L1 face construction from solved contours (raw kernel,
   *  no brep-engine assembly) — lets the replay build the SAME face the
   *  runtime `cad.createSketch` builds, so the replay ordinal domain == runtime. */
  makeVertex(x: number, y: number, z: number): unknown;
  makeEdge(v1: unknown, v2: unknown): unknown;
  makeArcEdge(start: { x: number; y: number; z: number }, mid: { x: number; y: number; z: number }, end: { x: number; y: number; z: number }): unknown;
  makeCircleEdge(center: { x: number; y: number; z: number }, normal: { x: number; y: number; z: number }, radius: number): unknown;
  makeWire(edges: unknown[]): unknown;
  makeFace(wire: unknown): unknown;
  addHolesInFace(face: unknown, holes: unknown[]): unknown;
  /** W3-4: 多岛轮廓（不相交独立闭合轮廓）合成 face compound，与运行期
   *  `cad.createSketch`（buildShapeFromBlueprints 多岛 → makeCompound(faces)）
   *  的产物同形；重放单步剖面特征必须逐字复刻。 */
  makeCompound?(shapes: unknown[]): unknown;
  /** N-5.3: world AABB of a shape — drives the upTo truncation plane. */
  getBoundingBox(shape: unknown): { xmin: number; ymin: number; zmin: number; xmax: number; ymax: number; zmax: number };
  /** N-5.3: infinite half-space solid bounded by the plane through `origin`
   *  with `normal` (fills the side `normal` points into) — clips the upTo prism. */
  halfSpace(origin: { x: number; y: number; z: number }, normal: { x: number; y: number; z: number }): unknown;
  /** N-5.3: boolean intersection (BRepAlgoAPI_Common) — long-prism ∩ half-space. */
  common(a: unknown, b: unknown): unknown;
  /** W3-4: raw occt-wasm 仿射变换（3×4 行主序 12 元；非相似矩阵用，如斜棱柱剪切）。
   *  与运行期 `cad.applyMatrix → applyAffineBrep → kernel.generalTransform` 同源。 */
  generalTransform?(shape: unknown, m12: readonly number[]): unknown;
}

/** 链上单个特征的重放指令（由 `buildReplayOps` 从 doc 对象图提取）。 */
export type ReplayOp =
  | { op: 'add'; shape: unknown; kind: 'fuse'; fuzzyValue?: number }
  | { op: 'cut'; shape: unknown; fuzzyValue?: number }
  | { op: 'base'; shape: unknown }
  /** G3-2f: constant-radius fillet on edges matched by frozen fingerprint. */
  | { op: 'fillet'; radius: number; edgeFps: EdgeFp[]; edgeKeys?: (ClosedCurveKey | undefined)[]; edgeCurves?: (CurveEdgeIdentity | undefined)[] }
  /** G3-2g: chamfer on edges matched by frozen fingerprint. `distance` 为数值 =
   *  等距倒角；`{distance1,distance2}` = 双距倒角；`angleDeg` 存在时为距离+角度
   *  （degree，FreeCAD ChamferType=2 的 Size+Angle 原值）。 */
  | { op: 'chamfer'; distance: number | { distance1: number; distance2: number }; angleDeg?: number; edgeFps: EdgeFp[]; edgeKeys?: (ClosedCurveKey | undefined)[]; edgeCurves?: (CurveEdgeIdentity | undefined)[] }
  /** N-5.3: Pad UpToLast — clip a long prism against the running chain's far
   *  bbox face (the support's last/first face along the extrude normal), then
   *  fuse (pad) / cut (pocket) it into the accumulated chain at exec time. */
  | { op: 'upToExtrude'; faceShape: unknown; normal: [number, number, number]; upTo: 'last' | 'first'; kind: 'fuse' | 'cut' };

/** `<LinkSub value="X"><Sub value="Edge3"/></LinkSub>` → { obj, subs } */
function linkSubRef(obj: FcstdObject, name: string): { obj: string; subs: string[] } | undefined {
  const el = obj.properties.get(name)?.children[0];
  const target = el?.attributes['value'];
  if (!target) return undefined;
  const subs: string[] = [];
  for (const c of el?.children ?? []) {
    const v = c.attributes['value'];
    if (v) subs.push(v);
  }
  return { obj: target, subs };
}

/** `EdgeN` 子元素名 → 1 起序号；任何非 EdgeN 项 ⇒ undefined。 */
function edgeOrdinalsOf(subs: readonly string[]): number[] | undefined {
  const out: number[] = [];
  for (const s of subs) {
    const m = /^Edge(\d+)$/.exec(s);
    if (!m) return undefined;
    const n = Number(m[1]);
    if (!Number.isInteger(n) || n < 1) return undefined;
    out.push(n);
  }
  return out;
}

/**
 * G3-2g：把链上的 PartDesign Fillet/Chamfer 翻成重放 op。
 *
 * 边指纹取自该特征 **Base 的冻结累积 Shape**（FCStd EdgeN 的锚定域，与
 * computeEdgeOrdinalRemap 的 frozenPrints 同一口径）；replayChain 执行到该 op
 * 时按指纹在当前重放链上唯一选边（多命中 ⇒ 失败 ⇒ 调用方 bake）。
 *
 * Fillet：`Radius`。Chamfer：ChamferType 0（等距 `Size`）、1（双距 Size/Size2）
 * 与 2（距离+角度 `Size`/`Angle[度]`，W4）分别由 occt-wasm 的 `chamfer` /
 * `chamferDistAngle` 重放（与运行期 `cad.chamfer` 各 type 同内核入口，同一
 * 构造历史）；缺对应内核入口或参数非法 ⇒ 诚实失败（不猜）。UseAllEdges /
 * 非 EdgeN 选择 ⇒ 失败。
 */
function replayFilletLikeOp(
  obj: FcstdObject,
  doc: FcstdDocument,
  archive: FcstdArchive,
  kernel: EdgeRemapKernel,
): { ok: true; op: ReplayOp } | { ok: false; reason: string } {
  const base = linkSubRef(obj, 'Base');
  if (!base) return { ok: false, reason: `${obj.type}: no Base link` };
  const ordinals = edgeOrdinalsOf(base.subs);
  if (!ordinals || ordinals.length === 0) {
    return { ok: false, reason: `${obj.type}: Base selection is not an EdgeN set` };
  }
  if (propBool(obj, 'UseAllEdges')) {
    // The runtime translator bakes a UseAllEdges feature (its Shape asset
    // import becomes the new chain head); replaying it as a per-edge op would
    // diverge from that emitted history.
    return { ok: false, reason: `${obj.type}: UseAllEdges` };
  }
  const baseObj = doc.objects.find((o) => o.name === base.obj);
  const brpFile = baseObj ? shapeBrpFile(baseObj) : undefined;
  if (!brpFile) return { ok: false, reason: `${obj.type}: Base ${base.obj} has no frozen Shape` };
  const brp = memberText(archive, brpFile);
  if (!brp) return { ok: false, reason: `${obj.type}: frozen member ${brpFile} missing` };
  let frozen: unknown;
  try {
    frozen = kernel.fromBREP(brp);
  } catch (e) {
    return { ok: false, reason: `fromBREP(${brpFile}) threw: ${String(e).slice(0, 80)}` };
  }
  if (!frozen) return { ok: false, reason: `fromBREP(${brpFile}) returned nothing` };
  let edges: unknown[];
  try {
    edges = kernel.getSubShapes(frozen, 'edge');
  } catch (e) {
    kernel.release(frozen);
    return { ok: false, reason: `getSubShapes(${brpFile}) threw: ${String(e).slice(0, 80)}` };
  }
  if (ordinals.some((n) => n > edges.length)) {
    kernel.release(frozen);
    return { ok: false, reason: `${obj.type}: Edge ordinal out of frozen Base range (1..${edges.length})` };
  }
  const fps: EdgeFp[] = [];
  const keys: (ClosedCurveKey | undefined)[] = [];
  const curves: (CurveEdgeIdentity | undefined)[] = [];
  for (const n of ordinals) {
    const edge = edges[n - 1]!;
    const fp = edgeFingerprint(kernel, edge);
    if (fp.length < 2) {
      // W3-4：链上 dressup 引用非圆闭合边（闭合 BSpline/Groove 旋转边）时，
      // 用一般闭合曲线身份（类型+弧长+循环采样）记录，供 replayChain 唯一匹配。
      const key = closedCurveKey(kernel, edge);
      if (!key) {
        kernel.release(frozen);
        return { ok: false, reason: `${obj.type}: a referenced edge is degenerate (vertex count < 2)` };
      }
      fps.push(fp);
      keys.push(key);
      curves.push(undefined);
      continue;
    }
    fps.push(fp);
    keys.push(undefined);
    // W3-4b：开放边端点指纹可能撞车（015 Groove046 Edge19/20 同端点，一条短
    // 弧一条长绕回 BSpline）。记录曲线身份（类型+弧长+采样）用于多命中消歧。
    curves.push(curveEdgeIdentity(kernel, edge));
  }
  kernel.release(frozen);

  if (obj.type === 'PartDesign::Fillet') {
    const radius = propNum(obj, 'Radius');
    if (radius === undefined || !(radius > 0)) return { ok: false, reason: 'fillet-bad-radius' };
    return { ok: true, op: { op: 'fillet', radius, edgeFps: fps, edgeKeys: keys, edgeCurves: curves } };
  }
  // PartDesign::Chamfer
  const type = Math.round(propNum(obj, 'ChamferType') ?? 0);
  const size = propNum(obj, 'Size');
  if (type === 0) {
    if (size === undefined || !(size > 0)) return { ok: false, reason: 'chamfer-bad-size' };
    return { ok: true, op: { op: 'chamfer', distance: size, edgeFps: fps, edgeKeys: keys, edgeCurves: curves } };
  }
  if (type === 1) {
    const size2 = propNum(obj, 'Size2');
    if (size === undefined || !(size > 0) || size2 === undefined || !(size2 > 0)) {
      return { ok: false, reason: 'chamfer-bad-two-distances' };
    }
    return { ok: true, op: { op: 'chamfer', distance: { distance1: size, distance2: size2 }, edgeFps: fps, edgeKeys: keys, edgeCurves: curves } };
  }
  if (type === 2) {
    // W4：ChamferType=2 = 距离+角度（FreeCAD 属性 Size + Angle[度]）。运行期
    // feature-translate 以 cad.chamfer({type:'distanceAngle', width, angle:弧度})
    // 发射、经适配层转度后调 kernel.chamferDistAngle；重放走同一内核入口保持
    // 同一构造历史（角度沿用 FreeCAD 原值度数，与 occt-wasm 形参一致）。
    const angleDeg = propNum(obj, 'Angle');
    if (size === undefined || !(size > 0) || angleDeg === undefined || !(angleDeg > 0 && angleDeg < 90)) {
      return { ok: false, reason: 'chamfer-bad-distance-angle' };
    }
    return { ok: true, op: { op: 'chamfer', distance: size, angleDeg, edgeFps: fps, edgeKeys: keys, edgeCurves: curves } };
  }
  return { ok: false, reason: `chamfer type ${type} (per-edge refs / unknown enum) not replayable` };
}

/**
 * 从 doc 对象图提取重放指令序列（Base 起到 fillet 的 BaseFeature 为止）。
 * 语义对齐 codegen M9.4 链折叠：首个特征 = base；加法特征 fuse；减法特征 cut；
 * 链上 Fillet/Chamfer 为**替换**语义（G3-2g）。
 * 不支持的特征形态（Midplane/UpTo/镜像/复合）返回失败（调用方 bake）。
 */
export function buildReplayOps(
  doc: FcstdDocument,
  archive: FcstdArchive,
  kernel: EdgeRemapKernel,
  chainFeatureNames: readonly string[],
  uptoFeatureName: string,
  domainCounts?: ReadonlyMap<string, number>,
  emittedSketchContours?: ReadonlyMap<string, SketchContour[]>,
  subtractiveToolPlans?: ReadonlyMap<string, SubtractiveToolPlan>,
): { ok: true; ops: ReplayOp[] } | { ok: false; reason: string } {
  const byName = new Map(doc.objects.map((o) => [o.name, o]));
  const ops: ReplayOp[] = [];
  // Datum/profile carriers live in the Body Group too but contribute no chain
  // material — skip them; unknown FEATURES fail (missing material ⇒ the
  // fingerprint match below fails ⇒ bake, which is the honest outcome).
  const SKIP_TYPES = new Set([
    'Sketcher::SketchObject', 'Part::Part2DObjectPython', 'Sketcher::SketchObjectPython',
    'App::Origin', 'App::Plane', 'App::Line', 'PartDesign::Plane', 'PartDesign::Line',
  ]);
  // Replay from the CHAIN BASE (first feature) up to and including the
  // anchoring feature — the frozen cumulative Shape of `uptoFeatureName` is
  // the accumulated result of exactly that prefix (M9.4 chain semantics).
  for (const name of chainFeatureNames) {
    if (SKIP_TYPES.has(byName.get(name)?.type ?? '')) continue;
    const obj = byName.get(name);
    if (!obj) return { ok: false, reason: `chain feature ${name} missing from document` };
    // G3-2g (2026-12-21, fixtures/library 053/054/057): a PartDesign
    // Fillet/Chamfer is a CUMULATIVE body feature — its own frozen Shape is the
    // whole Body result with the rounds applied, and the runtime codegen folds
    // it by REPLACING the chain head (`chainVar.set(body, featureVar)`, M9.4 /
    // G3-3). Feeding it through `singleStepShape`'s default branch (fromBREP of
    // that cumulative Shape) then fusing it as `add` rebuilds a different
    // topology than the runtime chain, so the replay ordinal domain drifts from
    // the runtime one and every downstream remapped edgeRef lands on the wrong
    // edge (054 Fillet208 r=30 → E_FILLET_RADIUS_TOO_LARGE). Replay it with the
    // real fillet/chamfer op instead (same construction history as the runtime
    // emission ⇒ same OCCT enumeration order).
    if (obj.type === 'PartDesign::Fillet' || obj.type === 'PartDesign::Chamfer') {
      if (ops.length === 0) {
        return { ok: false, reason: `${name}: ${obj.type} is the chain's first feature (no material to modify)` };
      }
      const r = replayFilletLikeOp(obj, doc, archive, kernel);
      if (!r.ok) return { ok: false, reason: `${name}: ${r.reason}` };
      ops.push(r.op);
      if (name === uptoFeatureName) break;
      continue;
    }
    // W3-4c：Revolution/Groove 的轴引用解析不了（如 015 Groove029 的
    // ReferenceAxis=Sketch069 Edge1）时，运行期翻译器同样返回 baked 并走
    // frozen Shape 资产导入（feature-translate `*-edge-axis-unsupported`）。
    // 运行期链在这一步被冻结结果整体替换，不是对旧累积体做 cut/revolve；
    // 重放必须同步 reset 到同一冻结 Shape，后续序号域才与运行期一致。
    if ((obj.type === 'PartDesign::Revolution' || obj.type === 'PartDesign::Groove')
      && !resolveAxisRef(obj, 'ReferenceAxis')) {
      const brpFile = shapeBrpFile(obj);
      if (!brpFile) return { ok: false, reason: `${name}: ${obj.type}-edge-axis-unsupported and no frozen Shape` };
      const brp = memberText(archive, brpFile);
      if (!brp) return { ok: false, reason: `${name}: frozen member ${brpFile} missing` };
      let shape: unknown;
      try {
        shape = kernel.fromBREP(brp);
      } catch (e) {
        return { ok: false, reason: `${name}: fromBREP(${brpFile}) threw: ${String(e).slice(0, 80)}` };
      }
      if (!shape) return { ok: false, reason: `${name}: fromBREP(${brpFile}) returned nothing` };
      ops.push({ op: 'base', shape });
      if (name === uptoFeatureName) break;
      continue;
    }
    const prism = singleStepShape(obj, doc, archive, kernel, domainCounts, emittedSketchContours, subtractiveToolPlans);
    if (!prism.ok) return { ok: false, reason: `${name}: ${prism.reason}` };
    if (prism.upTo) {
      // N-5.3: UpToLast Pad — the clip against the accumulated chain is deferred
      // to replayChain (which holds the running base); emit a self-contained op.
      ops.push({ op: 'upToExtrude', faceShape: prism.shape, normal: prism.upTo.normal, upTo: prism.upTo.upTo, kind: 'fuse' });
    } else if (ops.length === 0 && obj.type !== 'PartDesign::Pocket' && obj.type !== 'Part::Cut' && obj.type !== 'PartDesign::Groove') {
      ops.push({ op: 'base', shape: prism.shape });
    } else if (obj.type === 'PartDesign::Pocket' || obj.type === 'Part::Cut' || obj.type === 'PartDesign::Groove') {
      const fuzzyValue = obj.type === 'PartDesign::Pocket' && subtractiveToolPlans?.has(obj.name)
        ? SUBTRACTIVE_TOOL_FUZZY
        : undefined;
      ops.push({ op: 'cut', shape: prism.shape, ...(fuzzyValue !== undefined ? { fuzzyValue } : {}) });
    } else {
      ops.push({ op: 'add', shape: prism.shape, kind: 'fuse' });
    }
    if (name === uptoFeatureName) break;
  }
  if (ops.length === 0) return { ok: false, reason: `chain feature ${uptoFeatureName} not found in chain` };
  return { ok: true, ops };
}

/** Part-workbench boolean nodes: their frozen Shape is cumulative, so they
 *  contribute no leaf material of their own — their children do. */
const LOOSE_BOOLEAN_TYPES = new Set(['Part::Fuse', 'Part::MultiFuse', 'Part::Cut']);

/**
 * G3-2f: replay the ops built SO FAR (base/add/cut/fillet) into a shape —
 * shared by the final replay executor in computeEdgeOrdinalRemap.
 *
 * Exported (R-1, 2026-10-08): the G3-5 identity fallback SWALLOWS the reason
 * the replay could not run, and that reason is exactly what decides whether a
 * sample is fixable (a) or must bake (b). Diagnostic scripts replay the chain
 * directly to read it instead of guessing from the empty map.
 */
/**
 * G3-2g：fillet/chamfer 的操作对象必须是**单个 solid**——occt-wasm 的
 * `fillet`/`chamfer` 直接吃 TopoDS_Solid，而重放链的布尔结果常是只含 1 个
 * solid 的 compound（实测 054：fuse 链头 getShapeType=compound，对它 fillet
 * 抛 `KERNEL_ERROR: fillet: TopoDS::Solid`；同一几何的冻结 solid 则成功）。
 * 取唯一 solid 成员；0/多 solid ⇒ 失败（调用方诚实 bake）。
 */
function singleSolidOf(kernel: EdgeRemapKernel, shape: unknown): { ok: true; shape: unknown } | { ok: false; reason: string } {
  const solids = kernel.getSubShapes(shape, 'solid');
  if (solids.length !== 1) {
    return { ok: false, reason: `expected exactly 1 solid as a fillet/chamfer base, got ${solids.length}` };
  }
  return { ok: true, shape: solids[0] };
}

export function replayChain(
  ops: readonly ReplayOp[],
  kernel: EdgeRemapKernel,
): { ok: true; chain: unknown } | { ok: false; reason: string } {
  let chain: unknown;
  for (const op of ops) {
    if (op.op === 'base') {
      chain = op.shape;
    } else if (op.op === 'add') {
      try {
        chain = kernel.fuse(chain!, op.shape, [], 1e-7);
      } catch (e) {
        return { ok: false, reason: `chain replay fuse failed: ${String(e).slice(0, 80)}` };
      }
    } else if (op.op === 'cut') {
      try {
        if (op.fuzzyValue !== undefined) {
          // W3-4: 运行期 pdCutParams({fuzzyValue}) 经 `kernel.booleanOp` 执行；重放
          // 同一选项，否则近共面/近相切交线会被内核切成不同边域（015 Pocket009
          // 实测 replay 8 edges vs frozen/runtime 10 edges）。
          const k = kernel as unknown as {
            booleanOp?: (kind: number, args: unknown[], tools: unknown[], options: Record<string, unknown>) => { result?: unknown } | unknown;
          };
          if (typeof k.booleanOp === 'function') {
            const data = k.booleanOp(1, [chain!], [op.shape], { fuzzyValue: op.fuzzyValue });
            const res = data && typeof data === 'object' && 'result' in data ? (data as { result?: unknown }).result : data;
            if (!res) return { ok: false, reason: 'chain replay cut failed: booleanOp returned no result' };
            chain = res;
          } else {
            chain = kernel.cut(chain!, op.shape, [], op.fuzzyValue);
          }
        } else {
          chain = kernel.cut(chain!, op.shape, [], 1e-7);
        }
      } catch (e) {
        return { ok: false, reason: `chain replay cut failed: ${String(e).slice(0, 80)}` };
      }
    } else if (op.op === 'fillet') {
      // select current-chain edges matching the stored frozen fingerprints;
      // multi-hits on symmetric geometry => fail (the whole tree bakes)
      const solid = singleSolidOf(kernel, chain!);
      if (!solid.ok) return { ok: false, reason: solid.reason };
      const edges = kernel.getSubShapes(solid.shape, 'edge');
      const handles: unknown[] = [];
      for (let i = 0; i < op.edgeFps.length; i++) {
        const fp = op.edgeFps[i]!;
        const key = op.edgeKeys?.[i];
        const hits = selectFilletEdgeHits(kernel, edges, fp, key, op.edgeCurves?.[i]);
        if (hits.length !== 1) return { ok: false, reason: `fillet replay: a referenced edge matched ${hits.length} chain edges (need 1)` };
        handles.push(hits[0]);
      }
      try {
        chain = kernel.fillet(solid.shape, handles, op.radius);
      } catch (e) {
        return { ok: false, reason: `chain replay fillet failed: ${String(e).slice(0, 80)}` };
      }
    } else if (op.op === 'chamfer') {
      // G3-2g: same fingerprint edge selection as the fillet branch; the
      // chamfer REPLACES the running chain head (cumulative PartDesign feature).
      const solid = singleSolidOf(kernel, chain!);
      if (!solid.ok) return { ok: false, reason: solid.reason };
      const edges = kernel.getSubShapes(solid.shape, 'edge');
      const handles: unknown[] = [];
      for (let i = 0; i < op.edgeFps.length; i++) {
        const fp = op.edgeFps[i]!;
        const key = op.edgeKeys?.[i];
        const hits = selectFilletEdgeHits(kernel, edges, fp, key, op.edgeCurves?.[i]);
        if (hits.length !== 1) {
          return { ok: false, reason: `chamfer replay: a referenced edge matched ${hits.length} chain edges (need 1)` };
        }
        handles.push(hits[0]);
      }
      try {
        if (op.angleDeg !== undefined) {
          if (typeof kernel.chamferDistAngle !== 'function') {
            return { ok: false, reason: 'chamfer replay: kernel.chamferDistAngle unavailable' };
          }
          chain = kernel.chamferDistAngle(solid.shape, handles, op.distance as number, op.angleDeg);
        } else {
          chain = kernel.chamfer(solid.shape, handles, op.distance);
        }
      } catch (e) {
        return { ok: false, reason: `chain replay chamfer failed: ${String(e).slice(0, 80)}` };
      }
    } else if (op.op === 'upToExtrude') {
      // N-5.3: Pad UpToLast — `chain` (the accumulated support up to this
      // feature) is the baseFeature; clip the long prism against its far/first
      // bbox face, then fuse (pad) / cut (pocket) into the running chain.
      if (!chain) {
        // UpToLast as the chain's FIRST feature: there is no prior support to
        // clip against — FreeCAD itself rejects UpToLast without a previous
        // feature (the runtime translator bakes it as
        // 'pad-upTo-missing-base', feature-translate.ts:1351-1363). Clipping
        // against the profile face's own bbox would yield a garbage ~1mm
        // prism whose bottom-face edges can coincidentally match the frozen
        // base's, poisoning the ordinal map — fail honestly instead.
        return { ok: false, reason: 'chain replay upTo failed: UpToLast pad is the chain\'s first feature (no prior support to clip against)' };
      }
      const clip = extrudeUpToReplay(kernel, op.faceShape, op.normal, op.upTo, chain);
      if (!clip.ok) return { ok: false, reason: `chain replay upTo failed: ${clip.reason}` };
      try {
        chain = op.kind === 'fuse'
          ? kernel.fuse(chain, clip.shape, [], 1e-7)
          : kernel.cut(chain, clip.shape, [], 1e-7);
      } catch (e) {
        return { ok: false, reason: `chain replay upTo ${op.kind} failed: ${String(e).slice(0, 80)}` };
      }
    }
    if (!chain) return { ok: false, reason: `chain replay ${op.op} produced no shape` };
  }
  if (!chain) return { ok: false, reason: 'chain replay produced no shape' };
  return { ok: true, chain };
}

/** unordered endpoint-set equality for fingerprints */
function sameFp(a: EdgeFp, b: EdgeFp): boolean {
  if (a.length !== b.length) return false;
  return a.every((p, i) => b[i]!.every((c, j) => Math.abs(c - p[j]!) < 1e-9));
}

/** W3-3：闭合圆边的 seam 无关身份（圆心/轴/半径/整周长），不依赖单点 seam 指纹。 */
export interface ClosedCircleKey {
  kind: 'circle';
  center: [number, number, number];
  axis: [number, number, number];
  radius: number;
  length: number;
}

function finiteXYZ(p: { x: number; y: number; z: number } | undefined): [number, number, number] | undefined {
  if (!p) return undefined;
  const v: [number, number, number] = [Number(p.x), Number(p.y), Number(p.z)];
  return v.every((x) => Number.isFinite(x)) ? v : undefined;
}

function canonicalAxis(v: [number, number, number]): [number, number, number] | undefined {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (!(len > 1e-12)) return undefined;
  const n: [number, number, number] = [v[0] / len, v[1] / len, v[2] / len];
  // 轴向 ±n 描述同一圆周：固定符号使比较与边的朝向无关。
  for (const c of n) {
    if (Math.abs(c) > 1e-9) {
      if (c < 0) return [-n[0], -n[1], -n[2]];
      break;
    }
  }
  return n;
}

/**
 * W3-3：提取闭合圆边几何身份。优先读 `curveData` 的精确圆心/轴/半径；
 * 内核对该边返回 null 字段时，用参数采样 3 点重建圆并校验整周（起终点重合、
 * 弧长 == 2πr）。非闭合圆/不支持曲线返回 undefined（调用方保持 fail-closed）。
 */
export function closedCircleKey(kernel: EdgeRemapKernel, edgeHandle: unknown): ClosedCircleKey | undefined {
  const k = kernel as EdgeRemapKernel & {
    curveType?: (e: unknown) => string;
    curveData?: (e: unknown) => any;
    curveParameters?: (e: unknown) => { first: number; last: number };
    curvePointAtParam?: (e: unknown, p: number) => { x: number; y: number; z: number };
    curveLength?: (e: unknown) => number;
  };
  if (typeof k.curveType !== 'function' || typeof k.curveLength !== 'function'
    || typeof k.curveParameters !== 'function' || typeof k.curvePointAtParam !== 'function') {
    return undefined;
  }
  try {
    if (String(k.curveType(edgeHandle)) !== 'circle') return undefined;
    const length = Number(k.curveLength(edgeHandle));
    if (!(length > 0) || !Number.isFinite(length)) return undefined;
    let center: [number, number, number] | undefined;
    let axis: [number, number, number] | undefined;
    let radius = 0;
    if (typeof k.curveData === 'function') {
      try {
        const d = k.curveData(edgeHandle);
        if (d && d.kind === 'circle') {
          center = finiteXYZ(d.center);
          axis = Array.isArray(d.axis) ? canonicalAxis([Number(d.axis[0]), Number(d.axis[1]), Number(d.axis[2])]) : undefined;
          radius = Number(d.radius);
        }
      } catch { /* 回退采样重建 */ }
    }
    const { first, last } = k.curveParameters(edgeHandle);
    if (!Number.isFinite(first) || !Number.isFinite(last) || !(last > first)) return undefined;
    const span = last - first;
    const s0 = finiteXYZ(k.curvePointAtParam(edgeHandle, first));
    const s1 = finiteXYZ(k.curvePointAtParam(edgeHandle, first + span / 3));
    const s2 = finiteXYZ(k.curvePointAtParam(edgeHandle, first + (2 * span) / 3));
    const s3 = finiteXYZ(k.curvePointAtParam(edgeHandle, last));
    if (!s0 || !s1 || !s2 || !s3) return undefined;
    if (Math.hypot(s0[0] - s3[0], s0[1] - s3[1], s0[2] - s3[2]) > 1e-5) return undefined; // 必须闭合
    if (!center || !axis || !(radius > 0) || !Number.isFinite(radius)) {
      // 三点定圆（s0,s1,s2 位于整周 1/3 间隔，避免近共线）
      const u: [number, number, number] = [s1[0] - s0[0], s1[1] - s0[1], s1[2] - s0[2]];
      const v: [number, number, number] = [s2[0] - s0[0], s2[1] - s0[1], s2[2] - s0[2]];
      const cross: [number, number, number] = [
        u[1] * v[2] - u[2] * v[1],
        u[2] * v[0] - u[0] * v[2],
        u[0] * v[1] - u[1] * v[0],
      ];
      const n = canonicalAxis(cross);
      if (!n) return undefined;
      const uu = u[0] * u[0] + u[1] * u[1] + u[2] * u[2];
      const vv = v[0] * v[0] + v[1] * v[1] + v[2] * v[2];
      const uv = u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
      const det = uu * vv - uv * uv;
      if (!(Math.abs(det) > 1e-18)) return undefined;
      const ca = (uu * vv - vv * uv) / (2 * det);
      const cb = (uu * vv - uv * uu) / (2 * det);
      center = [
        s0[0] + ca * u[0] + cb * v[0],
        s0[1] + ca * u[1] + cb * v[1],
        s0[2] + ca * u[2] + cb * v[2],
      ];
      radius = Math.hypot(center[0] - s0[0], center[1] - s0[1], center[2] - s0[2]);
      axis = n;
    }
    if (!center || !axis || !(radius > 0)) return undefined;
    const dEnd = Math.hypot(s3[0] - center[0], s3[1] - center[1], s3[2] - center[2]);
    if (Math.abs(dEnd - radius) > 1e-4) return undefined;
    if (Math.abs(length - 2 * Math.PI * radius) > Math.max(1e-3, 1e-4 * length)) return undefined;
    return { kind: 'circle', center, axis, radius, length };
  } catch {
    return undefined;
  }
}

export type ClosedCurveKey = ClosedCircleKey | {
  kind: 'curve';
  geometry: string;
  length: number;
  /** 沿参数等分的闭合采样序列（不含重复的终点）；比较时允许循环移位与反向。 */
  samples: [number, number, number][];
};

export function sameClosedCurveKey(a: ClosedCurveKey, b: ClosedCurveKey, tol = 1e-4): boolean {
  if (a.kind === 'circle' || b.kind === 'circle') {
    return a.kind === 'circle' && b.kind === 'circle' && sameClosedCircleKey(a, b, tol);
  }
  if (a.geometry !== b.geometry) return false;
  if (!Number.isFinite(a.length) || !Number.isFinite(b.length)) return false;
  if (Math.abs(a.length - b.length) > Math.max(1e-3, 1e-5 * Math.max(a.length, b.length))) return false;
  const n = a.samples.length;
  if (n === 0 || b.samples.length !== n) return false;
  // 闭合曲线的 seam 起点/遍历方向取决于构造历史：允许循环移位与反向比较。
  const near = (p: [number, number, number], q: [number, number, number]): boolean =>
    Math.abs(p[0] - q[0]) <= tol && Math.abs(p[1] - q[1]) <= tol && Math.abs(p[2] - q[2]) <= tol;
  for (let shift = 0; shift < n; shift++) {
    let fwd = true; let rev = true;
    for (let i = 0; i < n; i++) {
      const p = a.samples[i]!;
      if (fwd && !near(p, b.samples[(i + shift) % n]!)) fwd = false;
      if (rev && !near(p, b.samples[((shift - i) % n + n) % n]!)) rev = false;
      if (!fwd && !rev) break;
    }
    if (fwd || rev) return true;
  }
  return false;
}

/**
 * W3-4：一般闭合边身份。圆走精确解析 key；非圆闭合曲线（如闭合 BSpline /
 * Groove 旋转出的闭合边）用曲线类型、弧长和 16 点参数采样（允许 seam 循环
 * 移位/反向）刻画。开放边/退化边返回 undefined（调用方保持 fail-closed）。
 */
export function closedCurveKey(kernel: EdgeRemapKernel, edgeHandle: unknown): ClosedCurveKey | undefined {
  const circle = closedCircleKey(kernel, edgeHandle);
  if (circle) return circle;
  const k = kernel as EdgeRemapKernel & {
    curveType?: (e: unknown) => string;
    curveParameters?: (e: unknown) => { first: number; last: number };
    curvePointAtParam?: (e: unknown, p: number) => { x: number; y: number; z: number };
    curveLength?: (e: unknown) => number;
  };
  if (typeof k.curveType !== 'function' || typeof k.curveParameters !== 'function'
    || typeof k.curvePointAtParam !== 'function' || typeof k.curveLength !== 'function') {
    return undefined;
  }
  try {
    const geometry = String(k.curveType(edgeHandle));
    if (geometry === 'point' || geometry === 'line') return undefined;
    const { first, last } = k.curveParameters(edgeHandle);
    if (!Number.isFinite(first) || !Number.isFinite(last) || !(last > first)) return undefined;
    const length = Number(k.curveLength(edgeHandle));
    // 退化极点边（revolve 把轴上线段压成点，length≈1e-14）不是闭合曲线，
    // 必须保持 key=undefined 由单点指纹处理，不能误判成"闭合曲线"。
    if (!(length > 1e-7) || !Number.isFinite(length)) return undefined;
    const span = last - first;
    const pointAt = k.curvePointAtParam.bind(k);
    const sampleAt = (fraction: number): [number, number, number] | undefined =>
      finiteXYZ(pointAt(edgeHandle, first + span * fraction));
    const start = sampleAt(0);
    const end = sampleAt(1);
    if (!start || !end) return undefined;
    if (Math.hypot(start[0] - end[0], start[1] - end[1], start[2] - end[2]) > 1e-4) return undefined;
    const samples: [number, number, number][] = [];
    const N = 32;
    for (let i = 0; i < N; i++) {
      const p = sampleAt(i / N);
      if (!p) return undefined;
      samples.push(p);
    }
    return { kind: 'curve', geometry, length, samples };
  } catch {
    return undefined;
  }
}

/**
 * W3-4：闭合曲线几何一致性判定（带内核投影兜底）。两侧由不同 OCCT 版本/构造
 * 史生成的同一条 BSpline 旋转交线，参数化会有微小漂移（实测 015 等分点坐标差
 * 达 0.011mm，但弧长一致到 1e-8）；参数等分点逐点比对会误拒。先用纯数据 key
 * 快判；不中时用 `projectPointOnEdge` 把一侧采样点投影到另一侧真实边上，要求
 * 点到曲线的最大距离 ≤ tol（默认 0.1µm）且同曲线类型/弧长。这是几何等价判据，
 * 仍 fail-closed（缺投影方法返回 false）。
 */
function sameClosedCurveEdge(
  kernel: EdgeRemapKernel,
  key: ClosedCurveKey,
  edge: unknown,
  edgeKey?: ClosedCurveKey,
  frozenEdge?: unknown,
  tol = 1e-4,
): boolean {
  const ck = edgeKey ?? closedCurveKey(kernel, edge);
  if (!ck) return false;
  if (sameClosedCurveKey(key, ck, tol)) return true;
  if (key.kind !== 'curve' || ck.kind !== 'curve') return false;
  if (key.geometry !== ck.geometry) return false;
  if (!Number.isFinite(key.length) || !Number.isFinite(ck.length)) return false;
  if (Math.abs(key.length - ck.length) > Math.max(1e-3, 1e-5 * Math.max(key.length, ck.length))) return false;
  const k = kernel as EdgeRemapKernel & {
    projectPointOnEdge?: (e: unknown, p: { x: number; y: number; z: number }) => { point?: { x: number; y: number; z: number } } | undefined;
  };
  if (typeof k.projectPointOnEdge !== 'function') return false;
  const projectAll = (samples: readonly [number, number, number][], target: unknown): boolean => {
    try {
      for (const p of samples) {
        const q = k.projectPointOnEdge!(target, { x: p[0], y: p[1], z: p[2] });
        const pt = q?.point;
        if (!pt) return false;
        const d = Math.hypot(p[0] - pt.x, p[1] - pt.y, p[2] - pt.z);
        if (!(d <= tol)) return false;
      }
      return true;
    } catch {
      return false;
    }
  };
  if (!projectAll(key.samples, edge)) return false;
  if (frozenEdge !== undefined && !projectAll(ck.samples, frozenEdge)) return false;
  return true;
}

/**
 * W3-4b：开放边曲线身份一致性（跨内核容差 + 投影兜底）。仅用于端点指纹多命中
 * 时的消歧：同几何类型、弧长一致（相对 1e-5 / 至少 1e-3），采样点直接比中或
 * 把冻结侧采样点投影到候选边（≤0.1µm）。缺投影能力时退回参数采样比对。
 */
function sameOpenCurveEdge(
  kernel: EdgeRemapKernel,
  a: CurveEdgeIdentity,
  edgeB: unknown,
  b: CurveEdgeIdentity,
  tol = 1e-4,
): boolean {
  if (a.geometry !== b.geometry) return false;
  if (!Number.isFinite(a.length) || !Number.isFinite(b.length)) return false;
  if (Math.abs(a.length - b.length) > Math.max(1e-3, 1e-5 * Math.max(a.length, b.length))) return false;
  if (sameCurveEdgeIdentity(a, b, tol)) return true;
  const k = kernel as EdgeRemapKernel & {
    projectPointOnEdge?: (e: unknown, p: { x: number; y: number; z: number }) => { point?: { x: number; y: number; z: number } } | undefined;
  };
  if (typeof k.projectPointOnEdge !== 'function') return false;
  try {
    for (const p of a.samples) {
      const q = k.projectPointOnEdge(edgeB, { x: p[0], y: p[1], z: p[2] });
      const pt = q?.point;
      if (!pt) return false;
      if (Math.hypot(p[0] - pt.x, p[1] - pt.y, p[2] - pt.z) > tol) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/** 链上 dressup 选边：开放边先按冻结端点指纹筛，多命中时用曲线身份消歧。 */
function selectFilletEdgeHits(
  kernel: EdgeRemapKernel,
  edges: readonly unknown[],
  fp: EdgeFp,
  key: ClosedCurveKey | undefined,
  curve: CurveEdgeIdentity | undefined,
): unknown[] {
  if (fp.length < 2) return key ? edges.filter((h) => sameClosedCurveEdge(kernel, key, h)) : [];
  const byFp = edges.filter((h) => sameFp(edgeFingerprint(kernel, h), fp));
  if (byFp.length <= 1 || !curve) return byFp;
  return byFp.filter((h) => {
    const id = curveEdgeIdentity(kernel, h);
    return id !== undefined && sameOpenCurveEdge(kernel, curve, h, id);
  });
}

export function sameClosedCircleKey(a: ClosedCircleKey, b: ClosedCircleKey, tol = 1e-4): boolean {
  if (a.kind !== b.kind) return false;
  if (Math.abs(a.radius - b.radius) > tol || Math.abs(a.length - b.length) > Math.max(1e-3, 1e-4 * a.length)) return false;
  for (let i = 0; i < 3; i++) {
    if (Math.abs(a.center[i]! - b.center[i]!) > tol) return false;
    if (Math.abs(a.axis[i]! - b.axis[i]!) > 1e-4) return false;
  }
  return true;
}

/** 与 matchEdgeOrdinals 同口径的近似相等（每坐标 < 1e-6，顶点已排序）。 */
function fpNear(a: EdgeFp, b: EdgeFp): boolean {
  if (a.length !== b.length) return false;
  return a.every((p, i) => Math.abs(p[0] - b[i]![0]!) < 1e-6 && Math.abs(p[1] - b[i]![1]!) < 1e-6 && Math.abs(p[2] - b[i]![2]!) < 1e-6);
}

/**
 * 周期曲面接缝边识别（W3-3）。在闭合壳体内，普通棱边被两个面共享；周期面
 * （圆柱/圆锥/圆环等）的接缝边只挂在**同一个面**上（OCCT 面线框里出现一次）。
 * 通过逐面枚举边、统计每条边关联的不同面数，返回 `边哈希 → 关联面数`；
 * 内核缺少拓扑/哈希查询或查询抛错时返回 undefined（保持严格指纹判据）。
 */
function edgeFaceCountsByScan(
  kernel: EdgeRemapKernel,
  shape: unknown,
): Map<number, number> | undefined {
  const k = kernel as EdgeRemapKernel & { hashCode?: (h: unknown, bound: number) => number };
  if (typeof k.hashCode !== 'function') return undefined;
  let faces: unknown[];
  try {
    faces = k.getSubShapes(shape, 'face');
  } catch {
    return undefined;
  }
  if (faces.length === 0) return undefined;
  const perEdge = new Map<number, Set<number>>();
  for (let fi = 0; fi < faces.length; fi++) {
    let es: unknown[];
    try {
      es = k.getSubShapes(faces[fi]!, 'edge');
    } catch {
      return undefined;
    }
    for (const e of es) {
      const h = edgeHashOf(k, e);
      if (h === undefined) return undefined;
      let s = perEdge.get(h);
      if (!s) { s = new Set(); perEdge.set(h, s); }
      s.add(fi);
    }
  }
  const counts = new Map<number, number>();
  for (const [h, s] of perEdge) counts.set(h, s.size);
  return counts;
}

/**
 * W3-4：边集几何一致性（分割/合并容忍）。冻结 BRep 与 occt-wasm 布尔对同一条
 * 相交 BSpline 的分段可能不同（015 Pocket009：冻结 4 段 ↔ 重放 2 段，总弧长与
 * 几何边界一致），边数/端点指纹多重集因此不等，但边界的点集相同。这里对两侧
 * 每条非退化边取参数采样点，用 `projectPointOnEdge` 投影到对侧全部边，要求
 * 最小距离 ≤ tol（默认 0.1µm）；零长度退化边按顶点位置多重集对应。缺投影
 * 能力即返回 false（保持原严格域守卫，fail-closed）。
 */
function edgeSetsCoincide(
  kernel: EdgeRemapKernel,
  aEdges: readonly unknown[],
  bEdges: readonly unknown[],
  tol = 1e-4,
): boolean {
  const k = kernel as EdgeRemapKernel & {
    curveType?: (e: unknown) => string;
    curveParameters?: (e: unknown) => { first: number; last: number };
    curvePointAtParam?: (e: unknown, p: number) => { x: number; y: number; z: number };
    curveLength?: (e: unknown) => number;
    projectPointOnEdge?: (e: unknown, p: { x: number; y: number; z: number }) => { point?: { x: number; y: number; z: number } } | undefined;
  };
  if (typeof k.projectPointOnEdge !== 'function' || typeof k.curveParameters !== 'function'
    || typeof k.curvePointAtParam !== 'function' || typeof k.curveLength !== 'function') return false;
  const lengthOf = (e: unknown): number | undefined => {
    try { const l = Number(k.curveLength!(e)); return Number.isFinite(l) ? l : undefined; } catch { return undefined; }
  };
  const samplePoints = (e: unknown): [number, number, number][] | undefined => {
    try {
      const { first, last } = k.curveParameters!(e);
      if (!Number.isFinite(first) || !Number.isFinite(last)) return undefined;
      const n = 8;
      const pts: [number, number, number][] = [];
      for (let i = 0; i <= n; i++) {
        const t = first + (last - first) * i / n;
        const p = k.curvePointAtParam!(e, t);
        if (![p.x, p.y, p.z].every(Number.isFinite)) return undefined;
        pts.push([p.x, p.y, p.z]);
      }
      return pts;
    } catch { return undefined; }
  };
  const degenerateSig = (e: unknown): [number, number, number] | undefined => {
    try {
      const { first, last } = k.curveParameters!(e);
      const p = k.curvePointAtParam!(e, first + (last - first) / 2);
      return [Number(p.x.toFixed(6)), Number(p.y.toFixed(6)), Number(p.z.toFixed(6))];
    } catch { return undefined; }
  };
  const split = (edges: readonly unknown[]): { live: unknown[]; degenerate: [number, number, number][] } | undefined => {
    const live: unknown[] = [];
    const degenerate: [number, number, number][] = [];
    for (const e of edges) {
      const l = lengthOf(e);
      if (l === undefined) return undefined;
      if (l <= 1e-7) {
        const sig = degenerateSig(e);
        if (!sig) return undefined;
        degenerate.push(sig);
      } else live.push(e);
    }
    degenerate.sort((p, q) => p[0] - q[0] || p[1] - q[1] || p[2] - q[2]);
    return { live, degenerate };
  };
  const A = split(aEdges); const B = split(bEdges);
  if (!A || !B) return false;
  if (A.degenerate.length !== B.degenerate.length) return false;
  for (let i = 0; i < A.degenerate.length; i++) {
    const p = A.degenerate[i]!; const q = B.degenerate[i]!;
    if (Math.abs(p[0] - q[0]) > tol || Math.abs(p[1] - q[1]) > tol || Math.abs(p[2] - q[2]) > tol) return false;
  }
  const samplesA = A.live.map((e) => samplePoints(e));
  const samplesB = B.live.map((e) => samplePoints(e));
  if (samplesA.some((s) => s === undefined) || samplesB.some((s) => s === undefined)) return false;
  const covered = (samples: ([number, number, number][] | undefined)[], targets: readonly unknown[]): boolean => {
    for (const poly of samples) {
      for (const p of poly!) {
        let best = Infinity;
        for (const e of targets) {
          try {
            const q = k.projectPointOnEdge!(e, { x: p[0], y: p[1], z: p[2] });
            const pt = q?.point;
            if (!pt) continue;
            const d = Math.hypot(p[0] - pt.x, p[1] - pt.y, p[2] - pt.z);
            if (d < best) best = d;
          } catch { /* candidate edge rejected for this point */ }
        }
        if (!(best <= tol)) return false;
      }
    }
    return true;
  };
  return covered(samplesA, B.live) && covered(samplesB, A.live);
}

/** W3-4：实体整体几何等价（体积/表面积/质心/包围盒）——分割合并导致边域不等时，
 *  与边集覆盖一起证明重放体与冻结体是同一几何体。缺方法/非有限值即 false。 */
function shapeGeometricallyEquivalent(
  kernel: EdgeRemapKernel,
  a: unknown,
  b: unknown,
  tol = 1e-4,
): boolean {
  const k = kernel as EdgeRemapKernel & {
    getVolume?: (s: unknown) => number;
    getSurfaceArea?: (s: unknown) => number;
    getCenterOfMass?: (s: unknown) => { x: number; y: number; z: number };
  };
  if (typeof k.getVolume !== 'function' || typeof k.getSurfaceArea !== 'function'
    || typeof k.getCenterOfMass !== 'function') return false;
  try {
    const va = Number(k.getVolume(a)); const vb = Number(k.getVolume(b));
    const sa = Number(k.getSurfaceArea(a)); const sb = Number(k.getSurfaceArea(b));
    if (![va, vb, sa, sb].every(Number.isFinite)) return false;
    if (va > 0 && vb > 0 && Math.abs(va - vb) > Math.max(1e-6, 1e-6 * Math.max(va, vb))) return false;
    if (sa > 0 && sb > 0 && Math.abs(sa - sb) > Math.max(1e-6, 1e-6 * Math.max(sa, sb))) return false;
    const ca = k.getCenterOfMass(a); const cb = k.getCenterOfMass(b);
    if (![ca.x, ca.y, ca.z, cb.x, cb.y, cb.z].every(Number.isFinite)) return false;
    if (Math.hypot(ca.x - cb.x, ca.y - cb.y, ca.z - cb.z) > tol) return false;
    const ba = kernel.getBoundingBox(a); const bb = kernel.getBoundingBox(b);
    for (const key of ['xmin', 'ymin', 'zmin', 'xmax', 'ymax', 'zmax'] as const) {
      if (!Number.isFinite(ba[key]) || !Number.isFinite(bb[key])) return false;
      if (Math.abs(ba[key] - bb[key]) > tol) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function edgeHashOf(
  kernel: EdgeRemapKernel,
  edge: unknown,
): number | undefined {
  const k = kernel as EdgeRemapKernel & { hashCode?: (h: unknown, bound: number) => number };
  if (typeof k.hashCode !== 'function') return undefined;
  try {
    return k.hashCode(edge, 2147483647);
  } catch {
    return undefined;
  }
}


/**
 * N-6 重放域一致性守卫（2026-12-22，fixtures/library 094 Fillet001）：
 * `matchEdgeOrdinals` 只要求**被引用边**在重放域唯一命中（R-C），可重放链与
 * 冻结 Base 是**两个不同的边域**时仍会放行——094 实测 frozen=51 / replay=33
 * （delta=-18），三个被引用棱在小子集里唯一命中后映射成 `Pocket` 的 8/5/2，
 * 而 FreeCAD 锚定的 Edge42/40/8 对应运行期序 42/40/8（用 `{40,8,2}`+r5 复算
 * 体积 123079.2307090825 与文档保存态逐位一致；已发的 8/5/2 得 123100.6909，
 * 偏 21.46 mm³）。即「子集巧合命中」≠ 序号域相同。
 *
 * 判据升级为**多重集相等**：重放必须解释冻结 Base 的每一条边（含重数），
 * 且不得携带冻结没有的边。不满足 ⇒ 确定性域漂移 ⇒ 调用方对该特征 bake
 * （导入自身冻结 `.Shape`，FCStd 保存态即真值口径）。Body-less PartDesign
 * 单步域的既有守卫（N-4.3）是本判据的真子集，保留其更具体的失败原因。
 */
function replayDomainMatches(
  frozen: readonly EdgeFp[],
  replay: readonly EdgeFp[],
  kernel?: EdgeRemapKernel,
  frozenEdges?: readonly unknown[],
  replayEdges?: readonly unknown[],
  frozenShape?: unknown,
  replayShape?: unknown,
): { ok: true } | { ok: false; reason: string } {
  const fail = (): { ok: false; reason: string } => ({
    ok: false,
    reason: `replay domain drift: frozen ${frozen.length} edges vs replay ${replay.length} (no perfect fingerprint correspondence)`,
  });
  if (frozen.length !== replay.length) return fail();
  // W3-3：闭合圆边没有两个端顶点，seam 顶点位置取决于构造（采样/拼接起点），
  // 冻结域与重放域可能只在 seam 上不同。顶点数 <2 的边改按 seam 无关的圆几何
  // 身份（圆心/轴向/半径/弧长）对应；非圆闭合边仍沿用原指纹判据。
  const k = kernel && frozenEdges && replayEdges ? kernel : undefined;
  const frozenKeys = k && frozenEdges ? frozenEdges.map((h) => closedCurveKey(k, h)) : undefined;
  const replayKeys = k && replayEdges ? replayEdges.map((h) => closedCurveKey(k, h)) : undefined;

  // W3-3：周期面接缝边的位置取决于构造（OCCT 圆柱/圆环等参数化 u=0 落在
  // 哪条母线），冻结域与重放域可能只在接缝边上不同，而实体几何相同。
  // 仅当两侧都能拿到完整的面-边关联（所有边都是 1 面接缝或 2 面共享，且不是
  // 全 1 面的开放壳）、且未命中精确指纹的边**全部**是接缝边时才允许按接缝
  // 自身几何（曲线类型/长度/直线方向）补配；非接缝边仍必须逐条精确对应。
  const frozenFaces = k && frozenShape ? edgeFaceCountsByScan(k, frozenShape) : undefined;
  const replayFaces = k && replayShape ? edgeFaceCountsByScan(k, replayShape) : undefined;
  const classifySeams = (
    counts: Map<number, number> | undefined,
    edges: readonly unknown[] | undefined,
  ): boolean[] | undefined => {
    if (!counts || !edges || !k) return undefined;
    if (edges.some((e) => edgeHashOf(k, e) === undefined)) return undefined;
    const seamFlags = edges.map((e) => counts.get(edgeHashOf(k, e)!) === 1);
    // 关联数必须全部可分类（1=接缝 / 2=两面共享），且不能整个壳体都是单面边。
    for (const e of edges) {
      const c = counts.get(edgeHashOf(k, e)!);
      if (c !== 1 && c !== 2) return undefined;
    }
    if (seamFlags.every(Boolean)) return undefined;
    return seamFlags;
  };
  const frozenIsSeam = classifySeams(frozenFaces, frozenEdges);
  const replayIsSeam = classifySeams(replayFaces, replayEdges);
  const seamClassified = frozenIsSeam !== undefined && replayIsSeam !== undefined;

  const compat = (i: number, j: number): boolean => {
    const fa = frozen[i]!; const fb = replay[j]!;
    if (seamClassified && frozenIsSeam[i] !== replayIsSeam[j]) return false;
    if (fa.length < 2 || fb.length < 2) {
      const ka = frozenKeys?.[i]; const kb = replayKeys?.[j];
      if (ka !== undefined || kb !== undefined) {
        return ka !== undefined && kb !== undefined
          && (sameClosedCurveKey(ka, kb)
            || (!!(k && frozenEdges && replayEdges) && sameClosedCurveEdge(k, ka, replayEdges[j]!, kb, frozenEdges[i]!)));
      }
      return fpNear(fa, fb);
    }
    return fpNear(fa, fb);
  };
  // 贪心完美匹配：每条冻结边占用一条不同的重放边。同指纹重复边（对称几何）
  // 不影响判定——它们彼此可互换；真正的域漂移会留下无法对应的边。
  const used = new Array<boolean>(replay.length).fill(false);
  const unmatchedFrozen: number[] = [];
  for (let i = 0; i < frozen.length; i++) {
    let hit = -1;
    for (let j = 0; j < replay.length; j++) {
      if (!used[j] && compat(i, j)) { hit = j; break; }
    }
    if (hit >= 0) used[hit] = true;
    else unmatchedFrozen.push(i);
  }
  if (unmatchedFrozen.length === 0) return { ok: true };
  if (!seamClassified || !k || !frozenEdges || !replayEdges) return fail();
  const unmatchedReplay: number[] = [];
  for (let j = 0; j < replay.length; j++) if (!used[j]) unmatchedReplay.push(j);
  if (unmatchedFrozen.some((i) => !frozenIsSeam![i])) return fail();
  if (unmatchedReplay.some((j) => !replayIsSeam![j])) return fail();
  if (unmatchedFrozen.length !== unmatchedReplay.length) return fail();
  if (unmatchedReplay.length === 0) return fail();
  // W4：圆锥接缝母线过锥顶，方向随 u=0 参考方位角转动——同一圆锥在两种构造
  // 下母线方向不平行（三星g9 / 三星galxy t9「frozen 137/216/306 vs replay
  // 同数」漂移即由此）。方向判据不成立时，改证「两条直线接缝落在同一几何圆锥
  // 上」（类型/轴/顶点/半角/参考半径一致）：接缝位置是参数化产物，不是几何差。
  const adjacentSeamSurface = (shape: unknown, edge: unknown): SeamSurfaceData | undefined => {
    const kk = k as unknown as {
      getSubShapes?: (s: unknown, t: string) => unknown[];
      surfaceData?: (f: unknown) => SeamSurfaceData | undefined;
    };
    if (typeof kk.getSubShapes !== 'function' || typeof kk.surfaceData !== 'function') return undefined;
    const eh = edgeHashOf(k, edge);
    if (eh === undefined) return undefined;
    try {
      for (const f of kk.getSubShapes(shape, 'face')) {
        for (const fe of kk.getSubShapes(f, 'edge')) {
          if (edgeHashOf(k, fe) === eh) {
            const sd = kk.surfaceData(f);
            return sd ? { kind: sd.kind, axis: sd.axis, location: sd.location, semiAngle: sd.semiAngle, refRadius: sd.refRadius } : undefined;
          }
        }
      }
    } catch { /* surface query unavailable */ }
    return undefined;
  };
  const sameConeSeam = (i: number, j: number): boolean => {
    const sa = adjacentSeamSurface(frozenShape, frozenEdges[i]!);
    const sb = adjacentSeamSurface(replayShape, replayEdges[j]!);
    if (!sa || !sb || sa.kind !== 'cone' || sb.kind !== 'cone') return false;
    if (sa.semiAngle === undefined || sb.semiAngle === undefined) return false;
    if (Math.abs(sa.semiAngle - sb.semiAngle) > 1e-6) return false;
    if (sa.refRadius === undefined || sb.refRadius === undefined) return false;
    if (Math.abs(sa.refRadius - sb.refRadius) > 1e-6) return false;
    if (!sa.axis || !sb.axis || !sa.location || !sb.location) return false;
    const la = Math.hypot(sa.axis.x, sa.axis.y, sa.axis.z);
    const lb = Math.hypot(sb.axis.x, sb.axis.y, sb.axis.z);
    if (!(la > 1e-12) || !(lb > 1e-12)) return false;
    const dot = Math.abs((sa.axis.x * sb.axis.x + sa.axis.y * sb.axis.y + sa.axis.z * sb.axis.z) / (la * lb));
    if (Math.abs(dot - 1) > 1e-6) return false;
    const locDist = Math.hypot(sa.location.x - sb.location.x, sa.location.y - sb.location.y, sa.location.z - sb.location.z);
    return locDist <= 1e-5;
  };
  // 接缝边补配：类型/长度一致（直线还要求方向平行，忽略位置与正负向）。
  const seamCompat = (i: number, j: number): boolean => {
    const a = curveEdgeIdentity(k, frozenEdges[i]!);
    const b = curveEdgeIdentity(k, replayEdges[j]!);
    if (!a || !b || a.geometry !== b.geometry) return false;
    if (Math.abs(a.length - b.length) > 1e-6) return false;
    if (a.geometry === 'line') {
      const da = [a.samples[2]![0] - a.samples[0]![0], a.samples[2]![1] - a.samples[0]![1], a.samples[2]![2] - a.samples[0]![2]];
      const db = [b.samples[2]![0] - b.samples[0]![0], b.samples[2]![1] - b.samples[0]![1], b.samples[2]![2] - b.samples[0]![2]];
      const la = Math.hypot(...da); const lb = Math.hypot(...db);
      if (!(la > 1e-12) || !(lb > 1e-12)) return false;
      const dot = Math.abs((da[0]! * db[0]! + da[1]! * db[1]! + da[2]! * db[2]!) / (la * lb));
      if (Math.abs(dot - 1) > 1e-6 && !sameConeSeam(i, j)) return false;
    }
    return true;
  };
  const seamUsed = new Array<boolean>(unmatchedReplay.length).fill(false);
  for (const i of unmatchedFrozen) {
    let hit = -1;
    for (let q = 0; q < unmatchedReplay.length; q++) {
      if (!seamUsed[q] && seamCompat(i, unmatchedReplay[q]!)) { hit = q; break; }
    }
    if (hit < 0) return fail();
    seamUsed[hit] = true;
  }
  return { ok: true };
}

function looseLink(obj: FcstdObject, prop: string): string | undefined {
  return obj.properties.get(prop)?.children[0]?.attributes['value'];
}

function looseLinkList(obj: FcstdObject, prop: string): string[] {
  const list = obj.properties.get(prop)?.children[0];
  if (!list) return [];
  return list.children.map((c) => c.attributes['value']).filter((v): v is string => !!v);
}

/**
 * G3-2d — loose (Body-less) Part-workbench boolean trees: expand the tree
 * rooted at `rootName` into a linear op sequence matching the EMITTED faijs
 * execution order (pre-order with mode flip under Cut):
 *   Cut(Fuse(A,B), C) → base A, add B, cut C
 *   Fuse(Cut(A,B), C) → base A, cut B, add C
 * Leaves (primitives / imported assets / PartDesign features) take their
 * frozen single-step Shape via singleStepShape (Part-workbench shapes are
 * per-feature results, NOT chain accumulators — only PartDesign::Body
 * features accumulate). Cycles / unsupported nodes ⇒ ok:false (bake).
 */
export function buildLooseReplayOps(
  doc: FcstdDocument,
  archive: FcstdArchive,
  kernel: EdgeRemapKernel,
  rootName: string,
  domainCounts?: ReadonlyMap<string, number>,
  emittedSketchContours?: ReadonlyMap<string, SketchContour[]>,
  subtractiveToolPlans?: ReadonlyMap<string, SubtractiveToolPlan>,
): { ok: true; ops: ReplayOp[] } | { ok: false; reason: string } {
  const byName = new Map(doc.objects.map((o) => [o.name, o]));
  const ops: ReplayOp[] = [];
  const visit = (
    name: string,
    mode: 'base' | 'add' | 'cut',
    seen: ReadonlySet<string>,
  ): { ok: true } | { ok: false; reason: string } => {
    if (seen.has(name)) return { ok: false, reason: `cyclic boolean link at ${name}` };
    const obj = byName.get(name);
    if (!obj) return { ok: false, reason: `loose-chain feature ${name} missing from document` };
    if (LOOSE_BOOLEAN_TYPES.has(obj.type)) {
      const seen2 = new Set(seen).add(name);
      // children in source order; under a Cut the Tool subtree is subtracted
      const kids: { name: string; flip: boolean }[] = [];
      const base = looseLink(obj, 'Base');
      if (base) kids.push({ name: base, flip: false });
      if (obj.type === 'Part::Cut') {
        const tool = looseLink(obj, 'Tool');
        if (tool) kids.push({ name: tool, flip: true });
      } else {
        for (const s of looseLinkList(obj, 'Shapes')) kids.push({ name: s, flip: false });
        const tool = looseLink(obj, 'Tool');
        if (tool && !kids.some((k) => k.name === tool)) kids.push({ name: tool, flip: false });
      }
      if (kids.length === 0) return { ok: false, reason: `${obj.type} ${name} has no operand links` };
      for (const k of kids) {
        const childMode: 'base' | 'add' | 'cut' =
          mode === 'base' ? (k.flip ? 'cut' : 'base')
          : k.flip ? (mode === 'add' ? 'cut' : 'add')
          : mode;
        const r = visit(k.name, childMode, seen2);
        if (!r.ok) return r;
      }
      return { ok: true };
    }
    // G3-2e/G3-2f verdict (SD_card retest evidence): a fillet/chamfer INSIDE a
    // loose chain is a cumulative intermediate node. G3-2f TRIED replaying
    // chained fillets (frozen-base fingerprint edge selection + kernel.fillet)
    // — the SD_card retest refuted it: the predicted domain diverges from the
    // runtime rebuild (Edge42 predicted vs [1,28] at runtime), so the ordinal
    // map is statically UNDECIDABLE for this shape. Honest bake stays.
    if (obj.type === 'PartDesign::Fillet' || obj.type === 'Part::Fillet'
      || obj.type === 'PartDesign::Chamfer' || obj.type === 'Part::Chamfer') {
      return { ok: false, reason: `loose-chain ${obj.type} ${name} is a cumulative intermediate node — not replayable (G3-2e)` };
    }
    // leaf: single-step frozen shape
    const prism = singleStepShape(obj, doc, archive, kernel, domainCounts, emittedSketchContours, subtractiveToolPlans);
    if (!prism.ok) return { ok: false, reason: `${name}: ${prism.reason}` };
    // the very first leaf is the chain base regardless of nominal mode —
    // unless the tree's first leaf is a subtraction target (degenerate:
    // cut-before-base), which cannot satisfy a base op; fail honestly.
    if (prism.upTo) {
      // N-5.3: UpToLast Pad inside a loose tree — self-contained op.
      ops.push({ op: 'upToExtrude', faceShape: prism.shape, normal: prism.upTo.normal, upTo: prism.upTo.upTo, kind: 'fuse' });
    } else if (ops.length === 0 && mode === 'cut') {
      return { ok: false, reason: `loose tree's first leaf ${name} is a cut operand (no base)` };
    } else if (ops.length === 0) ops.push({ op: 'base', shape: prism.shape });
    else if (mode === 'cut') {
      const fuzzyValue = obj.type === 'PartDesign::Pocket' && subtractiveToolPlans?.has(obj.name)
        ? SUBTRACTIVE_TOOL_FUZZY
        : undefined;
      ops.push({ op: 'cut', shape: prism.shape, ...(fuzzyValue !== undefined ? { fuzzyValue } : {}) });
    } else ops.push({ op: 'add', shape: prism.shape, kind: 'fuse' });
    return { ok: true };
  };
  const r = visit(rootName, 'base', new Set());
  if (!r.ok) return r;
  if (ops.length === 0) return { ok: false, reason: `loose tree ${rootName} produced no material` };
  return { ok: true, ops };
}

/**
 * W3-2 G-BOX sync：镜像运行期 `cad.extrude({ length, backwardLength })` 的单条双向
 * 棱柱（faijs extrudeRangeKernel：面沿 -n 平移 backward，再沿 +n 拉伸
 * forward+backward）。旧重放把两端异号拆成两条棱柱再 fuse，草图面上留下运行期
 * 不存在的相触缝（symmetric/TwoSides Pad 会把轮廓边各多切一份），重放域比冻结
 * 域多出一整圈边。返回 undefined 表示非双向情形，调用方走既有分支。
 */
function replayBidirectionalExtrude(
  kernel: EdgeRemapKernel,
  faceShape: unknown,
  n: readonly [number, number, number],
  pair: { a: number; b: number },
): { shape: unknown } | { error: string } | undefined {
  const reach = bidirectionalReach(pair);
  if (!reach) return undefined;
  try {
    const moved = kernel.translate(faceShape, -n[0] * reach.backward, -n[1] * reach.backward, -n[2] * reach.backward);
    const span = reach.backward + reach.forward;
    const shape = kernel.extrude(moved, n[0] * span, n[1] * span, n[2] * span);
    if (moved && typeof kernel.release === 'function') { try { kernel.release(moved); } catch { /* ignore */ } }
    if (!shape) return { error: 'kernel bidirectional extrude returned nothing' };
    return { shape };
  } catch (e) {
    return { error: `kernel bidirectional extrude threw: ${String(e).slice(0, 80)}` };
  }
}

/**
 * 单步形状：一个特征「自己这一步」贡献的几何（非累积）。
 * - Pad/Revolution：冻结 profile sketch 面（.brp 已带全局坐标）挤出/旋转；
 * - Pocket/Cut 的工具棱柱：同上（调用方决定 add/cut）；
 * - 图元/资产（Part::Box、import_brep 等）：fromBREP 自身冻结 Shape（非累积）。
 */
function singleStepShape(
  obj: FcstdObject,
  doc: FcstdDocument,
  archive: FcstdArchive,
  kernel: EdgeRemapKernel,
  domainCounts?: ReadonlyMap<string, number>,
  emittedSketchContours?: ReadonlyMap<string, SketchContour[]>,
  subtractiveToolPlans?: ReadonlyMap<string, SubtractiveToolPlan>,
): { ok: true; shape: unknown; upTo?: { normal: [number, number, number]; upTo: 'last' | 'first' } } | { ok: false; reason: string } {
  // profile-driven features: find the profile sketch / source shape.
  // N-4.3 (2026-10-15): the legacy `Sketch` property fallback mirrors
  // feature-translate's profileLink (feature-translate.ts:671-672). Old
  // FreeCAD saves store the Pad/Pocket profile link under `Sketch`, not
  // `Profile` (census: 113 CONV-FAIL products baked with
  // `no Profile link` purely because the replay engine lacked the fallback
  // the runtime translator has had all along).
  const profileProp = obj.properties.get('Profile') ?? obj.properties.get('Sections') ?? obj.properties.get('Sketch');
  const profileLink = profileProp?.children[0]?.attributes['value'];
  // §6.2: profile 面构建（Pad/Pocket/Revolution/Groove 共用）——与运行期
  // `cad.createSketch`/`cad.profile` 同一条面路径：优先用解算轮廓构面（域 ==
  // 运行期），失败回落冻结草图 Shape + N-4.4 轮廓域守卫。
  const buildProfileFace = (
    sketchName: string,
  ): { ok: true; shape: unknown } | { ok: false; reason: string } => {
    const sketch = doc.objects.find((o) => o.name === sketchName);
    if (!sketch) return { ok: false, reason: `profile sketch ${sketchName} missing` };
    const emittedContours = emittedSketchContours?.get(sketchName);
    if (emittedContours && emittedContours.length > 0) {
      const built = buildContourFace(kernel, emittedContours, placementOf(sketch));
      if (built.ok) return built;
    }
    const fb = frozenFace(sketchName, doc, archive, kernel);
    if (!fb.ok) return fb;
    const guard = guardContourDomain(kernel, fb.shape, sketchName, domainCounts);
    if (guard) return { ok: false, reason: guard };
    return { ok: true, shape: fb.shape };
  };
  // W3-4: 运行期对「自定义方向 Pocket / 非草图面 Pocket / Hole」不是按草图法向
  // 挤出，而是发射静态验证的刀体 plan（sketchOnPlane + extrude(+剪切) / revolve
  // + subtract）。重放必须逐 op 用同一 plan 构造刀体，否则切除边域与冻结累积体
  // 分叉（library2/015 Pocket009：Direction=(0,1,0.05) 斜切，旧重放沿草图法向
  // 直切 ⇒ 交点边长度 337 vs 49，全部 Fillet 域失配）。
  if (obj.type === 'PartDesign::Pocket' || obj.type === 'PartDesign::Hole') {
    const entry = subtractiveToolPlans?.get(obj.name);
    if (entry) {
      const r = replaySubtractiveToolPlan(kernel, entry.plan);
      if (!r.ok) return { ok: false, reason: r.reason };
      return { ok: true, shape: r.shape };
    }
  }
  switch (obj.type) {
    case 'PartDesign::Pad':
    case 'PartDesign::Pocket': {
      const isPad = obj.type === 'PartDesign::Pad';
      // M9.1: the stored Type label/index maps to a canonical FeatureType
      // (Pad and Pocket label tables DIFFER — see featureTypeOf).
      const ftype = featureTypeOf(obj, isPad ? 'pad' : 'pocket');
      if (!profileLink) return { ok: false, reason: 'no Profile link' };
      // N-5.1/N-7.3: build the face from the solved contours when available
      // (replay domain == runtime domain by construction), else the frozen
      // sketch Shape behind the N-4.4 contour-domain guard.
      const faceBuilt = buildProfileFace(profileLink);
      if (!faceBuilt.ok) return { ok: false, reason: faceBuilt.reason };
      const faceShape = faceBuilt.shape;
      const sketch = doc.objects.find((o) => o.name === profileLink);
      const n = sketchNormal(sketch!);
      const reversed = propBool(obj, 'Reversed');

      // N-5.3 (2026-10-17): Pad UpToLast / Pocket ThroughAll replay.
      //  • Pad UpToLast  → cad.extrude({upTo:'last', baseFeature}) returns the
      //    CLIPPED PRISM (long prism ∩ half-space at the support's far bbox
      //    face); the PartDesign body fuses it with the accumulated base. The
      //    replay clips against the RUNNING chain (available at replay-execution
      //    time) and lets the executor fuse it — so we hand back the face + the
      //    upTo mode and defer the clip to replayChain. Normal = [0,0,1] (the
      //    runtime passes no normal → default), matching cad.extrude's world-+Z
      //    convention for planar sketches (the same convention N-5.1 Length
      //    already relies on; tilted sketches are out of scope on both paths).
      //  • Pocket ThroughAll → extrude a far-beyond-depth prism (1e6, the same
      //    sentinel feature-translate emits) into the material, then subtract
      //    from the base; the subtract itself trims it, so no base-bbox
      //    dependency — a plain single-step 'cut'.
      if (isPad && ftype === 'UpToLast') {
        return { ok: true, shape: faceShape, upTo: { normal: [0, 0, 1], upTo: 'last' } };
      }
      if (!isPad && ftype === 'ThroughAll') {
        const len = 1e6;
        // FC ≥1.1：SideType 承载单侧/两侧/对称（旧 Midplane 仅 ≤1.0 文件）。
        // ThroughAll 双向贯穿，Length2 不参与 ⇒ 两个方向都是远深哨兵，与
        // feature-translate 的 Pocket ThroughAll + 非单侧分支逐字一致。
        const side: SideMode = sideModeOf(obj);
        if (side !== 'one') {
          // W3-2 G-BOX sync: ThroughAll TwoSides/Symmetric 的运行期发射走
          // bidirectionalPairExtrude（±1e6 哨兵钳到 ±1e4，单条双向棱柱）；旧重放
          // 的双棱柱 fuse 与运行期域分叉（草图面缝）。镜像同一构造。
          const half = len;
          const bidi = replayBidirectionalExtrude(kernel, faceShape, n, { a: half, b: -half });
          if (bidi) return 'error' in bidi ? { ok: false, reason: bidi.error } : { ok: true, shape: bidi.shape };
          return { ok: false, reason: 'through-all midplane bidirectional reach unavailable' };
        }
        const intoMaterial = true;
        const sign = (intoMaterial !== reversed ? -1 : 1);
        let shape: unknown;
        try {
          shape = kernel.extrude(faceShape, n[0] * len * sign, n[1] * len * sign, n[2] * len * sign);
        } catch (e) {
          return { ok: false, reason: `kernel extrude threw: ${String(e).slice(0, 80)}` };
        }
        if (!shape) return { ok: false, reason: 'kernel extrude returned nothing' };
        return { ok: true, shape };
      }

      // Length / TwoLengths — the only remaining replayable kinds here.
      if (ftype !== 'Length' && ftype !== 'TwoLengths') {
        return { ok: false, reason: `Pad/Pocket Type=${ftype} not replayable` };
      }
      const len = propNum(obj, 'Length');
      if (len === undefined || len === 0) return { ok: false, reason: 'missing/zero Length' };
      const intoMaterial = !isPad;
      const sign = (intoMaterial !== reversed ? -1 : 1);
      // 同 ThroughAll 分支：SideType（FC ≥1.1）优先，旧 Midplane 兜底。
      const side: SideMode = sideModeOf(obj);
      if (side !== 'one') {
        // N-4.3/C3-D6: 镜像运行期发射（feature-translate 的 Pad/Pocket SideMode
        // 分支）。口径 = sideReachPair(Length, Length2, mode, d)：Two sides 两条
        // 棱柱分别是 d*L 与 -d*L2（**L2 可与 L 不同**），Symmetric 为 ±L/2。
        // d 的符号由特征种类与 Reversed 决定，必须与发射端逐字一致，否则重放
        // 的边分布与真实链分叉、静默污染映射表。remap 的消费者是运行期
        // edgeRef，重放必须与发射链的构造一致。Census: 57 件产品带此形态。
        const d: 1 | -1 = isPad ? (reversed ? -1 : 1) : pocketCutDirSignOf(obj, sketch, sketch ? placementOf(sketch) : undefined);
        const pair = sideReachPair(len, propNum(obj, 'Length2'), side, d);
        // 路径选择必须与运行期一样按**符号标量（带 expr）**判定：表达式绑定的
        // 端点（如 029 的 `(p_LiPoHeight)/2`）在运行期 sameSideSpan /
        // bidirectionalReach 返回 undefined，实际发射的是双棱柱 fuse；重放若拿
        // 数值碰巧走单棱柱，几何域虽等、拓扑枚举序会与运行期分叉。
        const pairSym = sideReachPairSym(propScalar(obj, 'Length'), propScalar(obj, 'Length2'), side, d);
        // C3-D7 (2026-12-21)：与运行期发射同步——两端点同侧（L2<0）时跨度为
        // [lo,hi]，不含草图面。单次 kernel.extrude 只能表达含 0 的区间 ⇒ 拉伸
        // 厚度 T=hi−lo 再沿轴平移 lo（kernel.translate），否则 fuse 出的
        // `[0,a]∪[0,b]` 多一块贴面材料（Pocket 过切 / Pad 多料）。带表达式绑定
        // （非数字端点）时 sameSideSpan 返回 undefined，退回旧双棱柱口径。
        const span = sameSideSpan(pairSym);
        if (span) {
          let shape: unknown;
          try {
            shape = kernel.extrude(faceShape, n[0] * span.thickness.value, n[1] * span.thickness.value, n[2] * span.thickness.value);
            shape = kernel.translate(shape, n[0] * span.lo.value, n[1] * span.lo.value, n[2] * span.lo.value);
          } catch (e) {
            return { ok: false, reason: `kernel same-side extrude/translate threw: ${String(e).slice(0, 80)}` };
          }
          if (!shape) return { ok: false, reason: 'kernel same-side translate returned nothing' };
          return { ok: true, shape };
        }
        // W3-2 G-BOX sync: 两端异号时运行期发射单条双向棱柱（bidirectionalPairExtrude：
        // cad.extrude({length, backwardLength}) → extrudeRangeKernel），旧重放把两条
        // 棱柱 fuse，草图面上多出整圈相触缝（frozen 单棱柱没有）。重放改为镜像运行期
        // 的 translate + 单次 extrude，把域对齐回冻结单棱柱；含表达式绑定或同号
        // 时运行期并未走单棱柱，保持旧双棱柱 fuse。
        const bidiReach = bidirectionalReach(pairSym);
        const bidi = bidiReach
          ? replayBidirectionalExtrude(kernel, faceShape, n, { a: bidiReach.forward, b: -bidiReach.backward })
          : undefined;
        if (bidi) return 'error' in bidi ? { ok: false, reason: bidi.error } : { ok: true, shape: bidi.shape };
        let pos: unknown;
        let neg: unknown;
        let shape: unknown;
        try {
          pos = kernel.extrude(faceShape, n[0] * pair.a, n[1] * pair.a, n[2] * pair.a);
          neg = kernel.extrude(faceShape, n[0] * pair.b, n[1] * pair.b, n[2] * pair.b);
          shape = kernel.fuse(pos, neg, [], 1e-7);
        } catch (e) {
          return { ok: false, reason: `kernel side-mode extrude/fuse threw: ${String(e).slice(0, 80)}` };
        }
        if (!shape) return { ok: false, reason: 'kernel side-mode fuse returned nothing' };
        return { ok: true, shape };
      }
      // R-1 (2026-10-08): the kernel THROWS on an unprofitable profile instead
      // of returning null (`extrude: Solids are not Processed`, hit while
      // censusing the corpus). An uncaught throw here is not a verdict — it
      // aborts the whole conversion of the file with a bare OcctError, which
      // is neither a translation nor an honest gap. A predictor must be TOTAL:
      // every kernel entry point either yields a shape or a reason.
      let shape: unknown;
      try {
        shape = kernel.extrude(faceShape, n[0] * len * sign, n[1] * len * sign, n[2] * len * sign);
      } catch (e) {
        return { ok: false, reason: `kernel extrude threw: ${String(e).slice(0, 80)}` };
      }
      if (!shape) return { ok: false, reason: 'kernel extrude returned nothing' };
      return { ok: true, shape };
    }
    case 'PartDesign::Revolution':
    case 'PartDesign::Groove': {
      // §6.2 (2026-12-20): 旋转扫掠重放。基线 300 件里 `Revolution/Groove
      // replay not supported in v1` 占边血统桶 45/88——本分支是最大的单一
      // 可修缺口。与运行期发射逐项对齐（feature-translate.ts:2718-2790）：
      //   • Profile → buildProfileFace（轮廓面优先，冻结 Shape + N-4.4 守卫）；
      //   • ReferenceAxis → resolveAxisRef（sketch-local V/H/N + EdgeN 解析，
      //     与运行期同一函数；不可解析 ⇒ bake，不猜轴）；
      //   • Angle 缺省 360，直发度数（0.50 基单位）；
      //   • Reversed / Midplane / UpToFace 运行期一律忽略，重放同样忽略——
      //     重放的职责是复刻**运行期**的域，不是复刻 FreeCAD 语义。
      if (!profileLink) return { ok: false, reason: `${obj.type} no Profile link` };
      const faceBuilt = buildProfileFace(profileLink);
      if (!faceBuilt.ok) return { ok: false, reason: faceBuilt.reason };
      const axisInfo = resolveAxisRef(obj, 'ReferenceAxis');
      if (!axisInfo) return { ok: false, reason: `${obj.type}-edge-axis-unsupported` };
      const angleDeg = propNum(obj, 'Angle') ?? 360;
      let shape: unknown;
      try {
        // raw occt-wasm `revolve` 包装读取 axis.point.x / axis.direction.x（Vec3 对象），
        // 不是数组；传数组会得到 NaN 轴向并在 OCCT 内部卡死。这里显式转成对象。
        shape = kernel.revolve(faceBuilt.shape, {
          point: { x: axisInfo.at[0], y: axisInfo.at[1], z: axisInfo.at[2] },
          direction: { x: axisInfo.axis[0], y: axisInfo.axis[1], z: axisInfo.axis[2] },
        }, (angleDeg * Math.PI) / 180);
      } catch (e) {
        return { ok: false, reason: `kernel revolve threw: ${String(e).slice(0, 80)}` };
      }
      if (!shape) return { ok: false, reason: 'kernel revolve returned nothing' };
      return { ok: true, shape };
    }
    default: {
      // 非累积体（图元/资产/ShapeBinder）：自身冻结 Shape 即单步形状
      const brpFile = shapeBrpFile(obj);
      if (!brpFile) return { ok: false, reason: `${obj.type}: no frozen Shape and not a profile feature` };
      const brp = memberText(archive, brpFile);
      if (!brp) return { ok: false, reason: `frozen member ${brpFile} missing` };
      let shape: unknown;
      try {
        shape = kernel.fromBREP(brp);
      } catch (e) {
        return { ok: false, reason: `fromBREP(${brpFile}) threw: ${String(e).slice(0, 80)}` };
      }
      if (!shape) return { ok: false, reason: `fromBREP(${brpFile}) returned nothing` };
      return { ok: true, shape };
    }
  }
}

/**
 * N-4.4 轮廓域保真守卫（2026-10-16）：当重放走冻结草图 Shape 路径时，核对冻结
 * Shape 的边数与运行期解算 contour 的边数。运行期对本 profile 发射的是
 * `cad.createSketch`（解算 → contour 构面）后的 extrude，其棱柱边集 = contour 边集；
 * 冻结 Shape 携带的是全部 geometry 边（含内环线），边数更大时两个序号域漂移，
 * 指纹匹配仍可能"唯一命中"在错的域里，运行期 edgeRef 遂解析错边。计数判据框架
 * 无关（两侧都是拓扑计数），不依赖 placement。返回 reason 字符串表示域漂移（调用方 bake）。
 */
function guardContourDomain(
  kernel: EdgeRemapKernel,
  faceShape: unknown,
  profileLink: string,
  domainCounts?: ReadonlyMap<string, number>,
): string | null {
  const contourEdges = domainCounts?.get(profileLink);
  if (contourEdges === undefined) return null;
  const frozenEdges = kernel.getSubShapes(faceShape, 'edge').length;
  if (frozenEdges !== contourEdges) {
    return `profile sketch ${profileLink}: frozen Shape carries ${frozenEdges} edge(s) but the solved contours carry ${contourEdges} — replay ordinal domain diverges from the runtime emission (interior geometry)`;
  }
  return null;
}

/**
 * N-5.3: 复刻运行期 `cad.extrude({ upTo: 'last'|'first', baseFeature })` 的截断几何——
 * 沿 `normal` 长挤出（越过截断面），再用 `halfSpace`（截断面保留「含起点」一侧）求交
 * 得到被截断的棱柱。运行期该 op 只返回**截断后的棱柱**（PartDesign body 再把它与累积
 * base 融合/相减），故本函数**只返回棱柱**，融合/相减交给 `replayChain`。
 *
 * 截断面 = 基准体（baseSolid，即重放累积链）沿 `normal` 的远/近 bbox 端面；`normal`
 * 缺省 [0,0,1]（运行期不传 normal ⇒ 默认），与平面草图（XY）语义一致。半空间用
 * `kernel.halfSpace`（无限平面）而非运行期的有限盒——更稳，不会因 reach 不足致 common 为空。
 *
 * @returns 截断后的棱柱；截断方向不相交 / 平行 ⇒ ok:false（调用方诚实 bake）。
 */
function extrudeUpToReplay(
  kernel: EdgeRemapKernel,
  faceShape: unknown,
  normal: [number, number, number],
  upTo: 'last' | 'first',
  baseSolid: unknown,
): { ok: true; shape: unknown } | { ok: false; reason: string } {
  const n = norm3(normal);
  if (!n) return { ok: false, reason: 'upTo replay: degenerate (zero-length) normal' };
  if (!baseSolid) return { ok: false, reason: 'upTo replay: no base solid to clip against' };
  const bbox = kernel.getBoundingBox(baseSolid);
  const cx = (bbox.xmin + bbox.xmax) / 2;
  const cy = (bbox.ymin + bbox.ymax) / 2;
  const cz = (bbox.zmin + bbox.zmax) / 2;
  const extent = upTo === 'last' ? 1 : -1;
  const proj = (bbox.xmax - bbox.xmin) * Math.abs(n[0])
    + (bbox.ymax - bbox.ymin) * Math.abs(n[1])
    + (bbox.zmax - bbox.zmin) * Math.abs(n[2]);
  // 截断面中心 = 基准体 bbox 中心沿 normal 推到远/近端面。
  const targetCenter: [number, number, number] = [
    cx + n[0] * (proj / 2) * extent,
    cy + n[1] * (proj / 2) * extent,
    cz + n[2] * (proj / 2) * extent,
  ];
  const tn = n; // 目标面法向 = 拉伸法向
  const offset = 0;
  const planePoint: [number, number, number] = [
    targetCenter[0] + tn[0] * offset,
    targetCenter[1] + tn[1] * offset,
    targetCenter[2] + tn[2] * offset,
  ];
  const fbbox = kernel.getBoundingBox(faceShape);
  const corners: [number, number, number][] = [
    [fbbox.xmin, fbbox.ymin, fbbox.zmin], [fbbox.xmax, fbbox.ymin, fbbox.zmin],
    [fbbox.xmin, fbbox.ymax, fbbox.zmin], [fbbox.xmin, fbbox.ymin, fbbox.zmax],
    [fbbox.xmax, fbbox.ymax, fbbox.zmin], [fbbox.xmax, fbbox.ymin, fbbox.zmax],
    [fbbox.xmin, fbbox.ymax, fbbox.zmax], [fbbox.xmax, fbbox.ymax, fbbox.zmax],
  ];
  const planeD = dot3(planePoint, tn);
  const dirD = dot3(n, tn); // == 1（n === tn）
  if (Math.abs(dirD) < 1e-9) return { ok: false, reason: 'upTo replay: extrude direction parallel to target plane' };
  const tMax = corners
    .map((p) => (planeD - dot3(p, tn)) / dirD)
    .reduce((a, b) => Math.max(a, b), 0);
  const L = tMax + bboxDiag(fbbox) * 0.1 + 1;
  let longSolid: unknown;
  try {
    longSolid = kernel.extrude(faceShape, n[0] * L, n[1] * L, n[2] * L);
  } catch (e) {
    return { ok: false, reason: `upTo replay extrude threw: ${String(e).slice(0, 80)}` };
  }
  // 保留侧 = 含拉伸起点（草图面）的一侧。
  const startCenter: [number, number, number] = [
    (fbbox.xmin + fbbox.xmax) / 2, (fbbox.ymin + fbbox.ymax) / 2, (fbbox.zmin + fbbox.zmax) / 2,
  ];
  const d = dot3(sub3(startCenter, planePoint), tn);
  const keepSide: [number, number, number] = Math.abs(d) < 1e-9 ? n : scale3(tn, Math.sign(d));
  const half = kernel.halfSpace({ x: planePoint[0], y: planePoint[1], z: planePoint[2] }, { x: keepSide[0], y: keepSide[1], z: keepSide[2] });
  const clipped = kernel.common(longSolid, half);
  kernel.release(longSolid);
  kernel.release(half);
  const cbbox = kernel.getBoundingBox(clipped);
  if (!Number.isFinite(bboxDiag(cbbox)) || bboxDiag(cbbox) < 1e-9) {
    kernel.release(clipped);
    return { ok: false, reason: 'upTo replay: extrude direction does not reach the target face' };
  }
  return { ok: true, shape: clipped };
}

/** N-5.3: 向量归一化（零向量 ⇒ null）。 */
function norm3(v: [number, number, number]): [number, number, number] | null {
  const m = Math.hypot(v[0], v[1], v[2]);
  if (m < 1e-12) return null;
  return [v[0] / m, v[1] / m, v[2] / m];
}
function dot3(a: [number, number, number], b: [number, number, number]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
function sub3(a: [number, number, number], b: [number, number, number]): [number, number, number] {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
function scale3(a: [number, number, number], s: number): [number, number, number] {
  return [a[0] * s, a[1] * s, a[2] * s];
}
function bboxDiag(b: { xmin: number; ymin: number; zmin: number; xmax: number; ymax: number; zmax: number }): number {
  return Math.hypot(b.xmax - b.xmin, b.ymax - b.ymin, b.zmax - b.zmin);
}

/**
 * N-5.1: 从与运行期 `cad.createSketch` 同形的解算轮廓（sketch-local z=0 平面）构面。
 * 重放径直复用这条面（而非冻结草图 Shape 的边枚举序），使重放域 == 运行期域，
 * 序号漂移从根上消失（DIN93 实证 15/15 零漂移）。
 *
 * - 外轮廓 = |signedArea| 最大者；其余作为孔。
 * - line 段 → makeEdge；arc 段：整圆（span≈2π）→ makeCircleEdge，否则三点
 *   makeArcEdge（中点取弧长中点角）。
 * - 任意 kernel 异常或空轮廓 → ok:false，调用方回落冻结 Shape 路径（仍走 N-4.4 守卫）。
 */
export function buildContourFace(
  kernel: EdgeRemapKernel,
  contours: readonly SketchContour[],
  /** N-7.3 (2026-10-17): source sketch Placement. The solved contours are
   *  sketch-LOCAL 2D (the same coords the runtime feeds `cad.createSketch` before the
   *  sketch placement is applied). Building the face at z=0 with no placement
   *  drops the sketch plane's offset/tilt, so pads whose profile sketch sits at
   *  z≠0 (or is tilted) are rebuilt in the wrong frame — the frozen cumulative
   *  they must match then disagrees by exactly the sketch placement (e.g. a
   *  z=10 sketch plane → replay 10mm too low → fillet edge-lineage unresolvable).
   *  Applying the placement here makes the replay domain == frozen domain ==
   *  runtime domain by construction. */
  placement?: Placement,
): { ok: true; shape: unknown } | { ok: false; reason: string } {
  // transform a sketch-local 2D point into world (rigid: rotate then translate)
  const W = (x: number, y: number): [number, number, number] =>
    placement ? applyPlacement(placement, [x, y, 0]) : [x, y, 0];
  // the sketch plane's world normal (rotation of local +Z); identity when no placement
  const N: [number, number, number] = placement
    ? applyPlacement({ p: [0, 0, 0], q: placement.q }, [0, 0, 1])
    : [0, 0, 1];
  const xAxisLocal: [number, number, number] = [1, 0, 0];
  const xAxisW = placement
    ? applyPlacement({ p: [0, 0, 0], q: placement.q }, xAxisLocal)
    : xAxisLocal;
  return buildContourFaceFrame(kernel, contours, W, N, xAxisW);
}

/** W3-4: 在显式世界平面帧上构面——与运行期 `cad.sketchOnPlane`（plan.plane:
 *  origin/normal/xAxis）逐项同帧，供刀体重建 plan 的轮廓直接抬升。 */
function buildContourFaceFrame(
  kernel: EdgeRemapKernel,
  contours: readonly SketchContour[],
  W: (x: number, y: number) => [number, number, number],
  N: readonly [number, number, number],
  xAxisW: readonly [number, number, number],
): { ok: true; shape: unknown } | { ok: false; reason: string } {
  if (!contours || contours.length === 0) return { ok: false, reason: 'no contours to build face from' };
  const originW = W(0, 0);
  const sketchPlane = makePlane(
    { x: originW[0], y: originW[1], z: originW[2] },
    { x: N[0], y: N[1], z: N[2] },
    { x: xAxisW[0], y: xAxisW[1], z: xAxisW[2] },
  );
  // W3-4：轮廓环分类必须与 faijs `organiseBlueprints` 同语义——「嵌套=孔，
  // 不相交=独立岛」。旧实现取最大面积为外环、其余一律 addHolesInFace，多岛
  // 草图（如 iPhone se5 Sketch001 的长圆槽+两个独立圆）把外岛当孔喂给不
  // 相交外环，构面退化，重放链几何/边数与冻结链完全分叉，下游 Fillet 引用的
  // 闭合圆边在重放链里根本不存在（matched 0 chain edges）。这里按包含层级
  // 分层：偶数深度=独立岛、其直接子环为孔；多岛构 face compound，与运行期
  // `cad.createSketch`（buildShapeFromBlueprints 多岛 → makeCompound）同形。
  const contourPolygon = (c: SketchContour): [number, number][] => {
    const TAU = 2 * Math.PI;
    const norm = (x: number): number => ((x % TAU) + TAU) % TAU;
    const raw: [number, number][] = [];
    for (const s of c.segments) {
      if (s.kind === 'centerAngleArc') {
        const delta = s.ccw ? norm(s.endAngle - s.startAngle) : norm(s.startAngle - s.endAngle);
        const full = delta < 1e-6 || delta >= TAU - 1e-9;
        const n = full ? 24 : Math.max(2, Math.ceil(delta / (TAU / 24)));
        const dir = s.ccw ? 1 : -1;
        const sweep = full ? TAU : delta;
        const count = full ? n : n + 1;
        for (let k = 0; k < count; k++) {
          const a = s.startAngle + dir * sweep * k / n;
          raw.push([s.cx + s.radius * Math.cos(a), s.cy + s.radius * Math.sin(a)]);
        }
      } else {
        raw.push([s.x1, s.y1], [s.x2, s.y2]);
      }
    }
    const pts: [number, number][] = [];
    for (const p of raw) {
      const q = pts[pts.length - 1];
      if (!q || Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-9) pts.push(p);
    }
    if (pts.length > 1) {
      const a = pts[0]!; const b = pts[pts.length - 1]!;
      if (Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-9) pts.pop();
    }
    return pts;
  };
  const pointInPolygon = (p: [number, number], poly: readonly [number, number][]): boolean => {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const a = poly[j]!; const b = poly[i]!;
      const dy = a[1] - b[1];
      if (dy === 0) continue;
      if (((b[1] > p[1]) !== (a[1] > p[1])) && (p[0] < (a[0] - b[0]) * (p[1] - b[1]) / dy + b[0])) inside = !inside;
    }
    return inside;
  };
  const polygons = contours.map(contourPolygon);
  const depths = contours.map((_, i) => {
    const p = polygons[i]![0];
    if (!p) return 0;
    let d = 0;
    for (let j = 0; j < contours.length; j++) {
      if (j !== i && polygons[j]!.length >= 3 && pointInPolygon(p, polygons[j]!)) d++;
    }
    return d;
  });
  const parents = contours.map((_, i) => {
    if (depths[i]! === 0) return -1;
    const p = polygons[i]![0];
    if (!p) return -1;
    let best = -1; let bestDepth = -1;
    for (let j = 0; j < contours.length; j++) {
      if (j === i || polygons[j]!.length < 3) continue;
      if (!pointInPolygon(p, polygons[j]!)) continue;
      if (depths[j]! > bestDepth && depths[j]! < depths[i]!) { best = j; bestDepth = depths[j]!; }
    }
    return best;
  });
  const buildEdges = (c: SketchContour): unknown[] => {
    const edges: unknown[] = [];
    for (const s of c.segments) {
      if (s.kind === 'line') {
        const [ax, ay, az] = W(s.x1, s.y1);
        const [bx, by, bz] = W(s.x2, s.y2);
        edges.push(kernel.makeEdge(kernel.makeVertex(ax, ay, az), kernel.makeVertex(bx, by, bz)));
      } else if (s.kind === 'centerAngleArc') {
        // 0.54.0：ContourSeg 的弧段统一为 `centerAngleArc`（无端点字段，
        // 端点由 cx/cy/radius/startAngle/endAngle 推出）；按 ccw 决定扫角方向，
        // 中点必须落在实际遍历侧（跨 ±π 分支 Cut 时取角度平均会跑到对面）。
        const TAU = 2 * Math.PI;
        const norm = (x: number): number => ((x % TAU) + TAU) % TAU;
        const delta = s.ccw ? norm(s.endAngle - s.startAngle) : norm(s.startAngle - s.endAngle);
        const pt = (a: number): [number, number] => [
          s.cx + s.radius * Math.cos(a), s.cy + s.radius * Math.sin(a),
        ];
        if (delta < 1e-6 || delta >= TAU - 1e-9) {
          const [cx, cy, cz] = W(s.cx, s.cy);
          edges.push(kernel.makeCircleEdge({ x: cx, y: cy, z: cz }, { x: N[0], y: N[1], z: N[2] }, s.radius));
        } else {
          const midAngle = s.ccw ? s.startAngle + delta / 2 : s.startAngle - delta / 2;
          const [psx, psy] = pt(s.startAngle);
          const [pmx, pmy] = pt(midAngle);
          const [pex, pey] = pt(s.endAngle);
          const [s1x, s1y, s1z] = W(psx, psy);
          const [mx, my, mz] = W(pmx, pmy);
          const [s2x, s2y, s2z] = W(pex, pey);
          edges.push(kernel.makeArcEdge({ x: s1x, y: s1y, z: s1z }, { x: mx, y: my, z: mz }, { x: s2x, y: s2y, z: s2z }));
        }
      } else {
        // W3-4: 复用 faijs 运行期 profileSegToCurve + liftCurve2dToPlane，
        // 与 `cad.createSketch` 走同一套曲线抬升（整/裁剪样条、椭圆、双曲线、
        // 抛物线全部是真实解析/样条边；与冻结域逐边同形）。
        const lifted = toContourBlueprints([{ segments: [s] }] as never)[0];
        if (lifted) {
          for (const curve of lifted.curves) {
            for (const e of liftCurve2dToPlane(kernel as never, sketchPlane, curve)) edges.push(e);
          }
        }
      }
    }
    return edges;
  };
  try {
    const faces: unknown[] = [];
    for (let i = 0; i < contours.length; i++) {
      if (depths[i]! % 2 !== 0) continue;
      const outerWire = kernel.makeWire(buildEdges(contours[i]!));
      let face = kernel.makeFace(outerWire);
      if (!face) return { ok: false, reason: 'contour face construction returned nothing' };
      const holeWires = contours
        .map((_, j) => j)
        .filter((j) => parents[j] === i)
        .map((j) => kernel.makeWire(buildEdges(contours[j]!)));
      if (holeWires.length > 0) {
        face = kernel.addHolesInFace(face, holeWires);
        if (!face) return { ok: false, reason: 'contour hole face construction returned nothing' };
      }
      faces.push(face);
    }
    if (faces.length === 0) return { ok: false, reason: 'contour face construction produced no faces' };
    if (faces.length === 1) return { ok: true, shape: faces[0] };
    if (!kernel.makeCompound) {
      return { ok: false, reason: `multi-island profile needs makeCompound (${faces.length} islands)` };
    }
    const compound = kernel.makeCompound(faces);
    if (!compound) return { ok: false, reason: 'multi-island contour compound returned nothing' };
    return { ok: true, shape: compound };
  } catch (e) {
    return { ok: false, reason: `contour face construction threw: ${String(e).slice(0, 80)}` };
  }
}

/** W3-4: 刀体 plan 轮廓经 `prepareContoursForEmission`（与运行期发射逐字节同形）
 *  后转成重放构面可吃的 SketchContour。`arc` 降级后的 `centerStartEndArc`
 *  按圆心+两端点还原为 `centerAngleArc`（角度/弧度口径与草图轮廓一致）。 */
function planContoursToSketch(contours: readonly DraftContour[]): SketchContour[] {
  const prepared = prepareContoursForEmission(contours as readonly (DraftContour & { closed?: boolean })[]);
  return prepared.map((c) => ({
    closed: c.closed !== false,
    segments: (c.segments as unknown[]).map((raw): SketchContourSeg => {
      const s = raw as { kind: string; [k: string]: unknown };
      if (s.kind === 'centerStartEndArc') {
        const cx = Number(s['cx']), cy = Number(s['cy']);
        const x1 = Number(s['x1']), y1 = Number(s['y1']);
        const x2 = Number(s['x2']), y2 = Number(s['y2']);
        return {
          kind: 'centerAngleArc', cx, cy,
          radius: Math.hypot(x1 - cx, y1 - cy),
          startAngle: Math.atan2(y1 - cy, x1 - cx),
          endAngle: Math.atan2(y2 - cy, x2 - cx),
          ccw: s['direction'] === 'ccw',
        };
      }
      return raw as SketchContourSeg;
    }),
  }));
}

/** W3-4: 在 plan.plane（origin/normal/xAxis，与 `cad.sketchOnPlane` 同帧）构面。 */
function buildContourFaceOnPlan(
  kernel: EdgeRemapKernel,
  contours: readonly SketchContour[],
  plane: { origin: readonly number[]; normal: readonly number[]; xAxis: readonly number[] },
): { ok: true; shape: unknown } | { ok: false; reason: string } {
  const o = plane.origin, n = plane.normal, xa = plane.xAxis;
  if (!(o && n && xa && o.length >= 3 && n.length >= 3 && xa.length >= 3)) {
    return { ok: false, reason: 'tool plan plane frame malformed' };
  }
  const ox = Number(o[0]), oy = Number(o[1]), oz = Number(o[2]);
  const nl = Math.hypot(Number(n[0]), Number(n[1]), Number(n[2]));
  const xl = Math.hypot(Number(xa[0]), Number(xa[1]), Number(xa[2]));
  if (!(nl > 0 && xl > 0)) return { ok: false, reason: 'tool plan plane frame degenerate' };
  const nx = Number(n[0]) / nl, ny = Number(n[1]) / nl, nz = Number(n[2]) / nl;
  const xx = Number(xa[0]) / xl, xy = Number(xa[1]) / xl, xz = Number(xa[2]) / xl;
  // right-handed: yAxis = normal × xAxis
  let yx = ny * xz - nz * xy, yy = nz * xx - nx * xz, yz = nx * xy - ny * xx;
  const yl = Math.hypot(yx, yy, yz);
  if (!(yl > 0)) return { ok: false, reason: 'tool plan plane frame axes parallel' };
  yx /= yl; yy /= yl; yz /= yl;
  // re-orthogonalise xAxis against normal (defensive; generator supplies orthonormal frame)
  const xdot = xx * nx + xy * ny + xz * nz;
  const rx = xx - xdot * nx, ry = xy - xdot * ny, rz = xz - xdot * nz;
  const rl = Math.hypot(rx, ry, rz);
  if (!(rl > 0)) return { ok: false, reason: 'tool plan xAxis degenerate' };
  const ux = rx / rl, uy = ry / rl, uz = rz / rl;
  const W = (x: number, y: number): [number, number, number] => [
    ox + ux * x + yx * y,
    oy + uy * x + yy * y,
    oz + uz * x + yz * y,
  ];
  return buildContourFaceFrame(kernel, contours, W, [nx, ny, nz], [ux, uy, uz]);
}

/** 与 feature-translate `obliqueShearOf` 逐项一致：斜棱柱剪切矩阵（4×4 行主序）。 */
function obliqueShearOfPlan(plan: PrismRebuild): { extrudeVec: [number, number, number]; matrix: number[][] } | undefined {
  const n = plan.plane.normal;
  const nl = Math.hypot(n[0], n[1], n[2]);
  if (!(nl > 0)) return undefined;
  const u: [number, number, number] = [n[0] / nl, n[1] / nl, n[2] / nl];
  const d = plan.dir;
  const dl = Math.hypot(d[0], d[1], d[2]);
  if (!(dl > 0)) return undefined;
  const cos = (d[0] * u[0] + d[1] * u[1] + d[2] * u[2]) / dl;
  if (Math.abs(Math.abs(cos) - 1) <= 1e-6) return undefined;
  const h = d[0] * u[0] + d[1] * u[1] + d[2] * u[2];
  if (!Number.isFinite(h) || Math.abs(h) <= 1e-9) return undefined;
  const tp: [number, number, number] = [d[0] - h * u[0], d[1] - h * u[1], d[2] - h * u[2]];
  const l = [
    1 + (tp[0] * u[0]) / h, (tp[0] * u[1]) / h, (tp[0] * u[2]) / h,
    (tp[1] * u[0]) / h, 1 + (tp[1] * u[1]) / h, (tp[1] * u[2]) / h,
    (tp[2] * u[0]) / h, (tp[2] * u[1]) / h, 1 + (tp[2] * u[2]) / h,
  ];
  const o = plan.plane.origin;
  const off = -(u[0] * o[0] + u[1] * o[1] + u[2] * o[2]) / h;
  return {
    extrudeVec: [u[0] * h, u[1] * h, u[2] * h],
    matrix: [
      [l[0]!, l[1]!, l[2]!, tp[0] * off],
      [l[3]!, l[4]!, l[5]!, tp[1] * off],
      [l[6]!, l[7]!, l[8]!, tp[2] * off],
      [0, 0, 0, 1],
    ],
  };
}

/** W3-4: 重放一个已静态验证的减性刀体 plan（与 `emitSubtractiveToolCalls` 同构造：
 *  sketchOnPlane 构面 → extrude（斜棱柱再 applyMatrix 剪切）→ compound 成员 fuse）。
 *  重放域必须与运行期发射的刀体逐 op 同形，否则 Pocket 的切除边域与冻结累积体分叉。 */
function replaySubtractiveToolPlan(
  kernel: EdgeRemapKernel,
  plan: SubtractiveToolPlan['plan'],
): { ok: true; shape: unknown } | { ok: false; reason: string } {
  const buildMember = (member: PrismRebuild | RevoluteRebuild): { ok: true; shape: unknown } | { ok: false; reason: string } => {
    const contours = planContoursToSketch(member.contours);
    const faceRes = buildContourFaceOnPlan(kernel, contours, member.plane);
    if (!faceRes.ok) return faceRes;
    try {
      if (member.tier === 'prism') {
        const oblique = obliqueShearOfPlan(member);
        if (oblique === undefined) {
          const d = member.dir;
          const shape = kernel.extrude(faceRes.shape, d[0], d[1], d[2]);
          if (!shape) return { ok: false, reason: 'tool plan prism extrude returned nothing' };
          return { ok: true, shape };
        }
        const ext = kernel.extrude(faceRes.shape, oblique.extrudeVec[0], oblique.extrudeVec[1], oblique.extrudeVec[2]);
        if (!ext) return { ok: false, reason: 'tool plan oblique prism extrude returned nothing' };
        if (typeof kernel.generalTransform !== 'function') {
          return { ok: false, reason: 'tool plan oblique prism needs kernel.generalTransform' };
        }
        const m = oblique.matrix;
        const m12 = [m[0]![0]!, m[0]![1]!, m[0]![2]!, m[0]![3]!,
          m[1]![0]!, m[1]![1]!, m[1]![2]!, m[1]![3]!,
          m[2]![0]!, m[2]![1]!, m[2]![2]!, m[2]![3]!];
        const shape = kernel.generalTransform(ext, m12);
        if (!shape) return { ok: false, reason: 'tool plan oblique prism generalTransform returned nothing' };
        return { ok: true, shape };
      }
      const axis = member.axis;
      const at = member.at;
      const shape = kernel.revolve(
        faceRes.shape,
        { point: { x: at[0], y: at[1], z: at[2] }, direction: { x: axis[0], y: axis[1], z: axis[2] } },
        2 * Math.PI,
      );
      if (!shape) return { ok: false, reason: 'tool plan revolute revolve returned nothing' };
      return { ok: true, shape };
    } catch (e) {
      return { ok: false, reason: `tool plan replay threw: ${String(e).slice(0, 80)}` };
    }
  };
  const members: (PrismRebuild | RevoluteRebuild)[] = plan.tier === 'compound'
    ? (plan.solids as (PrismRebuild | RevoluteRebuild)[])
    : [plan];
  let acc: unknown;
  for (const member of members) {
    const built = buildMember(member);
    if (!built.ok) return built;
    acc = acc === undefined ? built.shape : kernel.fuse(acc, built.shape, [], 1e-7);
    if (!acc) return { ok: false, reason: 'tool plan compound fuse returned nothing' };
  }
  if (acc === undefined) return { ok: false, reason: 'tool plan produced no solids' };
  return { ok: true, shape: acc };
}

function frozenFace(
  sketchName: string,
  doc: FcstdDocument,
  archive: FcstdArchive,
  kernel: EdgeRemapKernel,
): { ok: true; shape: unknown; sketch: FcstdObject } | { ok: false; reason: string } {
  const sketch = doc.objects.find((o) => o.name === sketchName);
  if (!sketch) return { ok: false, reason: `profile sketch ${sketchName} missing` };
  const brpFile = shapeBrpFile(sketch);
  if (!brpFile) return { ok: false, reason: `sketch ${sketchName} has no frozen Shape` };
  const brp = memberText(archive, brpFile);
  if (!brp) return { ok: false, reason: `frozen member ${brpFile} missing` };
  let shape: unknown;
  try {
    shape = kernel.fromBREP(brp);
  } catch (e) {
    return { ok: false, reason: `fromBREP(${brpFile}) threw: ${String(e).slice(0, 80)}` };
  }
  if (!shape) return { ok: false, reason: `fromBREP(${brpFile}) returned nothing` };
  return { ok: true, shape, sketch };
}

/** 草图平面法向（全局）：placement 旋转作用于局部 +Z。 */
function sketchNormal(sketch: FcstdObject): [number, number, number] {
  const plc = placementOf(sketch);
  const m = quatToMatrix(plc.q);
  // m 为行主序旋转矩阵（feature-translate 同款约定）：global = m · local
  return [m[2]!, m[5]!, m[8]!];
}

function propNum(obj: FcstdObject, name: string): number | undefined {
  // Value lives in the child element's `value` attribute (<Float value="5"/>);
  // valueText is routinely an EMPTY STRING (not nullish — `??` would keep it,
  // and Number('') === 0 would misreport every length as zero).
  const el = obj.properties.get(name)?.children[0];
  const v = el?.attributes['value'];
  if (v === undefined || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

function propBool(obj: FcstdObject, name: string): boolean {
  const el = obj.properties.get(name)?.children[0];
  const v = el?.attributes['value'] ?? el?.valueText;
  return v === 'true' || v === '1';
}

/** 重放链路无法建模的特征类型（阵列 / 镜像 / 复合变换 / 放样 / 抽壳）。 */
export const UNSTABLE_REPLAY_FEATURE_TYPES: ReadonlySet<string> = new Set([
  'PartDesign::PolarPattern', 'PartDesign::LinearPattern', 'PartDesign::Mirrored',
  'PartDesign::MultiTransform', 'PartDesign::AdditiveLoft', 'PartDesign::SubtractiveLoft',
  'PartDesign::Thickness',
]);

/**
 * W3-1：只有重放实际覆盖的链前缀（自链首到锚定 Base 特征，含 Base）决定
 * 「unstable-chain」。`buildReplayOps` 在 `uptoFeatureName`（= 该 Base）处
 * 就停止，Base **之后**的阵列/镜像/放样/抽壳永远不会进入重放，不能作为拒绝
 * 整条链 remap 的理由——否则前缀完全可重放、只是后面挂了 Pattern 的 dressup
 * 会被一律判死。前缀内命中不可重放特征（或 Base 自身即该类型）⇒ 返回命中的
 * 特征类型串（诊断用）；否则 undefined（继续走 remap）。
 */
export function unstableReplayChainReason(
  baseFeatureName: string,
  chainFeatureNames: readonly string[],
  typeOf: (name: string) => string | undefined,
): string | undefined {
  const baseIdx = chainFeatureNames.indexOf(baseFeatureName);
  const prefix = baseIdx >= 0 ? chainFeatureNames.slice(0, baseIdx + 1) : chainFeatureNames;
  for (const name of prefix) {
    const t = typeOf(name);
    if (t !== undefined && UNSTABLE_REPLAY_FEATURE_TYPES.has(t)) return t;
  }
  return undefined;
}

/**
 * 编排器：重放链构造 → 重放序号域指纹 → 与冻结累积体（fillet Base 的
 * `Shape.brp`，EdgeN 的锚定域）指纹匹配 → EdgeN→重放序号映射。
 * 任何一步不唯一 ⇒ { ok:false, reason }（调用方对该 fillet/chamfer 判 bake）。
 */
export async function computeEdgeOrdinalRemap(deps: {
  kernel: EdgeRemapKernel;
  doc: FcstdDocument;
  archive: FcstdArchive;
  /** Body 的 Group/Model 特征序（codegen `bodyFeatureNames` 同源）；散件（无 Body）传 [baseFeatureName] */
  chainFeatureNames: readonly string[];
  /** fillet/chamfer 的 BaseFeature 名（EdgeN 的锚定特征） */
  baseFeatureName: string;
  /** 该 Base 的冻结累积 Shape 成员（Shape.brp）；缺 ⇒ 失败 */
  baseBrpFile?: string;
  /** G3-2d: loose (Body-less) Part-workbench boolean tree root — expand via
   *  buildLooseReplayOps instead of the PartDesign chain order. */
  looseTreeRoot?: string;
  /** 需要判定的冻结 EdgeN 序号（1 起，fillet/chamfer 的 Base.subs 引用集）；
   *  缺省 = 全部边（过度保守，见 matchEdgeOrdinals 的 R-C 注）。 */
  only?: readonly number[];
  /** N-4.4: 草图名 → 该草图转换期解算 contour 的边数（仅运行期以 contour
   *  形态发射的草图——parametric `cad.createSketch` 或 L0 fallback `cad.profile`）。
   *  profile 特征重放前核对冻结草图 Shape 的边数；不符 ⇒ 域漂移 ⇒ bake。
   *  不在表内的草图（L1/L2，运行期整体 bake 成资产）不触发本核对。 */
  profileContourEdgeCounts?: ReadonlyMap<string, number>;
  /** N-5.1: 草图名 → 该草图解算后的 2D 轮廓（与运行期 `cad.createSketch` 同形）。
   *  当 profile 特征的草图在此表内时，重放改为从这些轮廓构面（绕过冻结
   *  Shape 的边枚举序），使重放域 == 运行期域，序号漂移从根上消失。 */
  emittedSketchContours?: ReadonlyMap<string, SketchContour[]>;
  /** W3-4: Pocket/Hole 的静态验证减性刀体 plan（convert 已算好）；重放 Pocket
   *  必须逐 op 复刻运行期发射的刀体构造，不能按草图法向猜方向。 */
  subtractiveToolPlans?: ReadonlyMap<string, SubtractiveToolPlan>;
}): Promise<EdgeOrdinalRemap> {
  const { kernel, doc, archive, chainFeatureNames, baseFeatureName, baseBrpFile, looseTreeRoot, only, profileContourEdgeCounts, emittedSketchContours, subtractiveToolPlans } = deps;
  if (!baseBrpFile) return { ok: false, reason: `base ${baseFeatureName} has no frozen cumulative Shape` };
  const brp = memberText(archive, baseBrpFile);
  if (!brp) return { ok: false, reason: `frozen member ${baseBrpFile} missing` };
  let frozenShape: unknown;
  try {
    frozenShape = kernel.fromBREP(brp);
  } catch (e) {
    return { ok: false, reason: `fromBREP(${baseBrpFile}) threw: ${String(e).slice(0, 80)}` };
  }
  if (!frozenShape) return { ok: false, reason: `fromBREP(${baseBrpFile}) returned nothing` };

  const replay = looseTreeRoot
    ? buildLooseReplayOps(doc, archive, kernel, looseTreeRoot, profileContourEdgeCounts, emittedSketchContours, subtractiveToolPlans)
    : buildReplayOps(doc, archive, kernel, chainFeatureNames, baseFeatureName, profileContourEdgeCounts, emittedSketchContours, subtractiveToolPlans);
  if (!replay.ok) {
    // G3-5 identity fallback — **REFUTED (R-1, 2026-10-08)**. Was: a replay
    // that CANNOT RUN (Revolution/Groove unsupported, Pad without Profile
    // link…) is an infrastructure failure of the predictor — no evidence the
    // ordinals are wrong — so emit the frozen ordinals verbatim (empty map),
    // which kept T8_antibacklash_nut / DIN463_M4TabWasher RUN-OK.
    //
    // Refutation: the 2026-10-08 full-corpus terminal census
    // (fcstd-port `out/rc1-identity-cost.json`, 433 fillet/chamfer-carrying
    // products) shows the fallback is a coin flip, not a safe default —
    // **114 products RUN-FAIL** on a feature whose verdict was `ok-identity`
    // vs **35 that RUN-OK** (and 258 vs 42 at feature level). The reason-level
    // cross (`rc1-cross-identity-reason.py`) found NO gate that separates
    // them: every major failure mode (Revolution/Groove 301, Midplane 187,
    // no-Profile-link 168, replay-fuse-failed 100) is MIXED. So the ordinal
    // domain is not decidable whenever the replay cannot run, and emitting
    // verbatim violates the iron rule (a RUN-FAIL is a convert-time bug).
    // Per AGENTS.md the only legal verdicts are "prove it" or "bake" — a
    // gamble is neither. Cost of honesty is documented, not hidden: up to
    // 35 products drop RUN-OK → explicit gap; up to 114 RUN-FAIL → gap.
    return replay;
  }

  // G3-2f: unified executor (base/add/cut/fillet). Same refutation as above:
  // a replay that cannot EXECUTE (OCCT boolean reject, fingerprint multi-hit
  // on symmetric geometry) has no ordinal evidence either, so it bakes too —
  // the old Body-chain carve-out that fell back to the G3-1 identity emission
  // is gone with the fallback itself. The loose-tree verdict keeps its own
  // reason prefix (G3-2f retest: SD_card Edge42 — a loose tree that fails
  // mid-replay had a run-fail G3-1 state as well).
  const exec = replayChain(replay.ops, kernel);
  if (!exec.ok) {
    return {
      ok: false,
      reason: looseTreeRoot
        ? `loose-tree replay failed: ${exec.reason}`
        : `chain replay failed: ${exec.reason}`,
    };
  }
  const chain = exec.chain;

  const frozenEdges = kernel.getSubShapes(frozenShape, 'edge');
  const replayEdges = kernel.getSubShapes(chain, 'edge');
  const frozenPrints = frozenEdges.map((h) => edgeFingerprint(kernel, h));
  const replayPrints = replayEdges.map((h) => edgeFingerprint(kernel, h));
  // N-4.3 domain-coverage guard (2026-10-15, 2-5inch-Disk-Drive-7mm-SATA):
  // a Body-less PartDesign feature is emitted by codegen as a SINGLE-STEP
  // variable (no Body ⇒ no chain head to retarget edgeRef at), so the frozen
  // base Shape must BE that single step. Old corpus files accumulate a whole
  // implicit document-order chain into one feature's frozen Shape (110 edges
  // measured) while the replay can only rebuild the feature's own prism (36
  // edges) — every referenced frozen edge then finds a "unique" twin inside
  // that subset by coincidence, the remap looks sound, and the runtime
  // edgeRef fails on adjacent-face role lineage (RUN-FAIL = convert-time bug
  // per the iron rule). Guard: in this configuration the replay must EXPLAIN
  // the whole frozen edge population; uncovered frozen edges ⇒ honest bake.
  // Scoped to Body-less PartDesign bases on purpose: Body chains and
  // Part-workbench boolean trees replay their full construction history, and
  // the G3-2b doctrine tolerates unrefereed-edge loss there (R-C).
  if (looseTreeRoot) {
    const rootObj = doc.objects.find((o) => o.name === looseTreeRoot);
    if (rootObj && rootObj.type.startsWith('PartDesign::')) {
      const uncovered = frozenPrints.filter((fp) => !replayPrints.some((rp) => sameFp(rp, fp)));
      if (uncovered.length > 0) {
        return {
          ok: false,
          reason: `Body-less PartDesign base: frozen shape carries ${uncovered.length} edge(s) the single-step replay cannot produce (implicit cumulative chain)`,
        };
      }
    }
  }
  // N-6：先证「重放域 == 冻结域」（多重集相等），再谈被引用边的唯一对应。
  // 没有这一步，R-C 的宽松判据会在两个不同边域之间按指纹巧合放行（094）。
  const domain = replayDomainMatches(frozenPrints, replayPrints, kernel, frozenEdges, replayEdges, frozenShape, chain);
  if (!domain.ok) {
    // W3-4：重建体与冻结体若只是布尔相交曲线分段粒度不同（几何体边界点集
    // 完全一致），边数/端点指纹多重集不相等不是域漂移。仅当整体实体几何等价
    // 且边集几何相互覆盖时，才允许对**被引用边**做唯一一一映射；任何被引用边
    // 找不到完整同几何的重放边（例如被合并进更长边）仍失败——否则运行期对
    // 整条合并边倒圆角会多切。094 反例体积差 1.7e-4 / 边覆盖不符 ⇒ 仍拒绝。
    if (!(shapeGeometricallyEquivalent(kernel, frozenShape, chain)
      && edgeSetsCoincide(kernel, frozenEdges, replayEdges))) {
      return { ok: false, reason: domain.reason };
    }
    const wantedBoundary = only ?? frozenPrints.map((_, i) => i + 1);
    const closedWantedBoundary = wantedBoundary.filter((n) => (frozenPrints[n - 1]?.length ?? 0) < 2);
    if (closedWantedBoundary.length > 0) {
      const closed = matchClosedCircleOrdinals(
        kernel, frozenShape, frozenEdges, frozenPrints, chain, replayEdges, replayPrints, wantedBoundary,
      );
      if (closed.ok) return closed;
      return { ok: false, reason: `${domain.reason}; boundary-equivalent but referenced edge remap failed: ${closed.reason}` };
    }
    const strict = matchEdgeOrdinals(frozenPrints, replayPrints, only);
    if (strict.ok) return strict;
    // W3-4：边界等价但端点指纹重复（015/017 Groove046 等：两条同端点等长
    // 异侧弧线）时，用曲线身份（类型+弧长+采样/投影）唯一消歧。
    const frozenCurves = kernel.getSubShapes(frozenShape, 'edge').map((h) => curveEdgeIdentity(kernel, h));
    const replayCurves = kernel.getSubShapes(chain, 'edge').map((h) => curveEdgeIdentity(kernel, h));
    if (frozenCurves.every((v) => v !== undefined) && replayCurves.every((v) => v !== undefined)) {
      const refined = matchCurveEdgeOrdinals(frozenCurves, replayCurves, only);
      if (refined.ok) return refined;
    }
    return { ok: false, reason: `${domain.reason}; boundary-equivalent but referenced edge remap failed: ${strict.reason}` };
  }
  const legacy = matchEdgeOrdinals(frozenPrints, replayPrints, only);
  if (legacy.ok) return legacy;
  // W3-3：闭合圆边（顶点数 1）——旧 F-2 守卫一律拒绝。现在按 seam 无关的
  // 圆几何身份（圆心/轴/半径/弧长）在重放域唯一匹配，并静态核对运行时
  // `fillet`/`chamfer` 的接缝过滤条件：被引用圆边在冻结域与重放域都必须
  // **恰好邻接 2 张面**（faceCount=2），否则运行时 `rejectSeamOrDegenerate`
  // 会把它当接缝剔除并 E_SELECTION_EMPTY。两项同时满足才可证明该闭合引用
  // 既落在正确几何边上、又不会被运行期拒绝。非圆闭合边仍维持 F-2 严格拒绝。
  const wanted = only ?? frozenPrints.map((_, i) => i + 1);
  const closedWanted = wanted.filter((n) => (frozenPrints[n - 1]?.length ?? 0) < 2);
  if (closedWanted.length > 0) {
    const closed = matchClosedCircleOrdinals(
      kernel, frozenShape, frozenEdges, frozenPrints, chain, replayEdges, replayPrints, wanted,
    );
    if (closed.ok) return closed;
  }
  if (closedWanted.length > 0) return legacy;
  // S2：端点指纹无法区分同端点不同曲线（或顺序歧义）时，尝试曲线感知身份；
  // 闭合/退化边（顶点数 < 2）仍保持 F-2 严格守卫，不因曲线身份放行。
  const frozenCurves = kernel.getSubShapes(frozenShape, 'edge').map((h) => curveEdgeIdentity(kernel, h));
  const replayCurves = kernel.getSubShapes(chain, 'edge').map((h) => curveEdgeIdentity(kernel, h));
  if (frozenCurves.every((v) => v !== undefined) && replayCurves.every((v) => v !== undefined)) {
    const refined = matchCurveEdgeOrdinals(frozenCurves, replayCurves, only);
    if (refined.ok) return refined;
  }
  return legacy;
}

/**
 * W3-3：支持闭合圆引用的重放序号匹配。开放边沿用指纹唯一匹配；闭合边要求
 * 两侧都是非接缝（faceCount=2）的圆边并按 `closedCircleKey` 唯一对应。
 * 任一被引用边无法唯一映射或所属面数不是 2 ⇒ 失败（调用方回到 legacy 失败）。
 */
function matchClosedCircleOrdinals(
  kernel: EdgeRemapKernel,
  frozenShape: unknown,
  frozenEdges: readonly unknown[],
  frozenPrints: readonly EdgeFp[],
  replayShape: unknown,
  replayEdges: readonly unknown[],
  replayPrints: readonly EdgeFp[],
  wanted: readonly number[],
): { ok: true; map: Map<number, number> } | { ok: false; reason: string } {
  const frozenFc = edgeFaceCountsByScan(kernel, frozenShape);
  const replayFc = edgeFaceCountsByScan(kernel, replayShape);
  if (!frozenFc || !replayFc) return { ok: false, reason: 'closed-edge face incidence unavailable' };
  const faceCount = (fc: Map<number, number>, edge: unknown): number | undefined => {
    const h = edgeHashOf(kernel, edge);
    return h === undefined ? undefined : fc.get(h);
  };
  const map = new Map<number, number>();
  const used = new Set<number>();
  for (const n of wanted) {
    const fp = frozenPrints[n - 1];
    const fEdge = frozenEdges[n - 1];
    if (!fp || !fEdge) return { ok: false, reason: `frozen edge ${n} missing` };
    if (fp.length >= 2) {
      let hits: number[] = [];
      for (let j = 0; j < replayPrints.length; j++) {
        if (used.has(j + 1)) continue;
        const rp = replayPrints[j]!;
        if (rp.length < 2) continue;
        if (rp.length !== fp.length) continue;
        if (fp.every((p, k) => Math.abs(p[0] - rp[k]![0]!) < 1e-6 && Math.abs(p[1] - rp[k]![1]!) < 1e-6 && Math.abs(p[2] - rp[k]![2]!) < 1e-6)) {
          hits.push(j);
        }
      }
      if (hits.length > 1) {
        const fCurve = curveEdgeIdentity(kernel, fEdge);
        if (fCurve) {
          const narrowed = hits.filter((j) => {
            const rCurve = curveEdgeIdentity(kernel, replayEdges[j]!);
            return rCurve !== undefined && sameOpenCurveEdge(kernel, fCurve, replayEdges[j]!, rCurve);
          });
          if (narrowed.length === 1) hits = narrowed;
        }
      }
      if (hits.length > 1) return { ok: false, reason: `frozen edge ${n} matched >1 replay edges` };
      if (hits.length === 0) return { ok: false, reason: `frozen edge ${n} matched 0 replay edges` };
      const hit = hits[0]!;
      used.add(hit + 1);
      map.set(n, hit + 1);
      continue;
    }
    if (faceCount(frozenFc, fEdge) !== 2) {
      return { ok: false, reason: `frozen edge ${n} is seam/degenerate on frozen base (adjacent faces !== 2)` };
    }
    const fKey = closedCurveKey(kernel, fEdge);
    if (!fKey) return { ok: false, reason: `frozen edge ${n} closed but not a reproducible closed curve` };
    let hit = -1;
    for (let j = 0; j < replayEdges.length; j++) {
      if (used.has(j + 1)) continue;
      if ((replayPrints[j]?.length ?? 0) >= 2) continue;
      const rEdge = replayEdges[j]!;
      if (faceCount(replayFc, rEdge) !== 2) continue;
      const rKey = closedCurveKey(kernel, rEdge);
      if (!rKey || !sameClosedCurveEdge(kernel, fKey, rEdge, rKey, fEdge)) continue;
      if (hit >= 0) return { ok: false, reason: `frozen edge ${n} matched >1 replay closed edges` };
      hit = j;
    }
    if (hit < 0) return { ok: false, reason: `frozen edge ${n} matched 0 replay closed edges` };
    used.add(hit + 1);
    map.set(n, hit + 1);
  }
  return { ok: true, map };
}
