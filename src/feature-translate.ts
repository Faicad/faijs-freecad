/**
 * M4 — whitelisted feature translation: FCStd objects → cad-op call plan.
 *
 * M4.1 whitelist: anything not listed → baked (S3, no silent loss).
 * M4.2 primitives → cad.box/cylinder/cone/sphere
 * M4.3 booleans   → cad.union/subtract/intersect
 * M4.6 Pad/Pocket → cad.extrude/cad.subtract over the M3 sketch contour (M6: sketch is a cad.profile face)
 *
 * The call plan is an intermediate representation: M5 lowers it to .faijs
 * (statements sN, variables partN). Geometry values are already mm (D7).
 */
import type { FcstdObject, FcstdProperty } from './document.js';
import { parseSketchObject } from './sketch-parse.js';
import { parseExpressionEngine, evalWithDoc, evalWithDocExpr, type ExpressionBinding } from './expressions.js';
import type { ParamTable } from './params.js';
import { type Placement, applyPlacement, composePlacement, invertPlacement, isIdentityPlacement, placementOf, planeBasis, quatToMatrix } from './placement.js';
import { shapeBrpFile } from './external-geo.js';
import { parseGeometryList } from './sketch-parse.js';
import { isNonModelingType } from './structural-types.js';
import type { FilletEdgeEntry } from './fillet-edges.js';
import type { EdgeOrdinalRemap } from './edge-remap.js';
import type { PartFeatureRebuild, PrismRebuild, RevoluteRebuild } from './rebuild/brep-analytic.js';
import type { SubtractiveToolPlan } from './rebuild/subtractive-tool.js';
import type { StaticSubelementRequest, StaticSubelementVerdict } from './static-subelement-resolver.js';
import { adjudicateDressupEdges, adjudicateSubelementReference, type DressupEdgeVerdict } from './dressup-edge-verdict.js';
import type { DressupFaceExpansion } from './dressup-face-expand.js';
import { isCompoundFilterProxy, type CompoundFilterPlan } from './compound-filter.js';
import type { BuildingPartPlan } from './arch-buildingpart.js';
import { isPartJoinProxy, readPartJoinMode, type PartJoinPlan, type MaxVolStep } from './partjoin.js';
import type { PathArrayPlan } from './patharray.js';
import { isPathArrayProxy } from './patharray.js';
import { isArchComponentProxy, type ArchComponentPlan } from './arch-component.js';
import { isArchPanelProxy, type ArchPanelPlan } from './arch-panel.js';
import { isArchStructureProxy, type ArchStructurePlan } from './arch-structure.js';
import { isDraftCurveProxy, type DraftCurvePlan } from './draft-curve.js';
import { isDraftWireProxy, type DraftWirePlan } from './draft-wire.js';
import { propEnum, propLinks } from './proxy-replay/index.js';
import {
  selectorNeedsOcctKernel,
  topoRef,
  type TopoRefExpr,
  topologySlotError,
} from './topology-ref.js';

/** FreeCAD 属性角度以「度」序列化；faijs 0.51 起脚本面角度槽基单位是**弧度**。 */
const DEG_TO_RAD = Math.PI / 180;

/**
 * pocket-prism 链里 `cad.subtract` 的 BOP Fuzzy 容差（mm）。
 *
 * faijs core 缺陷（fixtures/library 016 Feature009 复现）：`cad.subtract(实体, 完全位于其实
 * 内部的刀体)` 会**静默**返回零体积壳（area 非零、solids 0），既不抛错也不发 W_BOOLEAN_AUTO_
 * RECOVERED —— 出口体检放过了「有面无体」的结果。同一算式独立执行却给出另一（仍错）体积，即
 * 结果依赖上下文。显式 `{ fuzzyValue: 1e-6 }` 后实测得到精确几何（016 最终 solid 体积 =
 * 真值 17738.815…）。faijs 侧 bug 已上报，转换器侧先加稳定化保证交付正确。
 *
 * 同一取值也用于**极/环阵列的减性折叠布尔**（036 Body010 PolarPattern006）：
 * 阵列刀体（定长 Pocket 的拉伸棱柱）远端盖与基体面精确共面时，无 fuzzy 的 BOP
 * 会留下零体积搭边（面积 +74.28mm²、faces +1，体积几乎不变）。实测 fuzzy
 * ≥ 1e-6 逐位消除（1044.100766 = 真值 1044.1008），1e-7 仍留——与 pocket-prism
 * 的可行区间一致，故共用本常量而非另立阈值。
 */
const POCKET_PRISM_FUZZY = 1e-6;
/** P1-8 减性刀体 plan 的运行时 `cad.subtract` 必须带此 fuzzyValue；重放侧读取以镜像
 *  同一内核布尔选项（occt `booleanOp` 的 fuzzy 会改变相交边分裂/合并域）。 */
export const SUBTRACTIVE_TOOL_FUZZY = POCKET_PRISM_FUZZY;

/** 极/环阵列减性折叠布尔的 BOP Fuzzy：与 pocket-prism 同口径（见上）。 */
const PATTERN_CUT_FUZZY = POCKET_PRISM_FUZZY;

/**
 * Pocket ThroughAll **双向**哨兵刀体（Midplane / 两端异号）的 BOP Fuzzy（mm），
 * 与定长 Pocket 的 1e-6 分开。
 *
 * ThroughAll 用 ±1e6 深拉伸，轮廓侧壁常与基体表面**近共面**：草图外部几何按
 * float32 记数（Gear Box Sketch122 求解 y=-140.844559 vs 真值 -140.844566，
 * 漂移 ~7e-6）。fuzzy=1e-6 时 OCCT 留下约 1e-5 厚的零体积残膜（Pocket077
 * 低层 0.76 mm³、bbox ymin 外扩 34mm）；fuzzy=1e-5 更把残膜撕成**第二个
 * solid**（solids=2，直接 MISMATCH）。实测 ≥3e-5 恢复单固体且 bbox/体积对齐
 * （3,783,327.021 vs 真值 3,783,327.181，rel 4.2e-8）。取 1e-4 留余量。
 *
 * 单向深哨兵（Reversed/普通 Type，单条拉伸）没有双向棱柱的相接缝，无需放大：
 * 见 {@link POCKET_THROUGH_ALL_FUZZY_UNI}（033 Pocket010 实证）。
 */
const POCKET_THROUGH_ALL_FUZZY = 1e-4;

/**
 * Pocket ThroughAll **单向**哨兵刀体的 BOP Fuzzy（mm）：1e-6（与定长一致）。
 *
 * 033 Pocket010：斜平面法向的超长哨兵刀（extrude length 1e6 normal -n）切小
 * Pad011。fuzzy=1e-4 时 BOP 把刀尖附近面放宽，面积相对差 1.3e-4（faces 数量
 * 不变但面片拟合变粗）；fuzzy=1e-6 实测 worst 3.0e-8、体积差 6.6e-6 mm³，
 * 逐位精确。单向拉伸无双向棱柱的相接缝，故不放大。
 */
const POCKET_THROUGH_ALL_FUZZY_UNI = 1e-6;

/**
 * 双向棱柱哨兵深度的钳制上限（mm），见 bidirectionalPairExtrude。
 *
 * GOTCHA（2026-12-25，fixtures/library 055 Body014）：`cad.boolean` 对**深拉伸
 * 刀体**在曲面目标上会静默降级——同一轮廓实测 |depth| ≤ 1e4 正常切除；1e5 只
 * 切到一半（结果等价单向）；≥1e6 完全 no-op（返回值 = 基体，不抛错、无告警）。
 * Gear Box 的 ThroughAll 刀体正是靠单条双向哨兵棱柱消除 union 相触缝
 * （Pocket077），不能退回双棱柱；故把哨兵量级行程钳到 1e4：仍远超任何零件
 * 尺寸、保持单体无接缝，且落在内核可靠区。有限真实尺寸不受影响。
 */
const BIDIRECTIONAL_SENTINEL_CLAMP = 1e4;

/** 视为哨兵量级的行程下限（mm）：|行程| ≥ 此值按 BIDIRECTIONAL_SENTINEL_CLAMP 钳制。 */
const SENTINEL_MAGNITUDE = 1e5;

/**
 * Groove 刀体的 BOP Fuzzy 取值（与 POCKET_PRISM_FUZZY 分开）：两个样本把可行区间夹在
 * (1e-9, 1e-6] 之外——083 的刀体是「两支分离锥体」，fuzzy=1e-9/无 fuzzy 时内核
 * isValid 校验不过（invalid-shape）；064 的刀体是单实体，fuzzy=1e-6 时 BOP 会造出
 * 零体积 sliver（E_BOOLEAN_INVALID_SHAPE）。实测 1e-4 同时满足两者：
 * 083 Body 5621.3322 / bbox [-4,-4,0,4,4,150] 逐位复现；064 Body 4109592.1026
 * （真值 4109592.1018，rel 2e-10）、bbox 一致、solids=1。
 */
const GROOVE_FUZZY = 1e-4;

/**
 * 大数量环形阵列的分块融合上限。faijs `circularPattern` 内部**无条件**
 * `kernel.fuseAll(raw)`（api/replicate.js），副本互相交叠且数量大时 OCCT wasm
 * 会抛 `BOOLEAN_FAILED: fuseAll: unreachable`——063（76 份涡轮叶片、整周交叠）
 * 实测中招；而合成几何 76 份不交叠时不复现，故不能只按计数推断失败。
 * 对 occ > 本上限的**单原件**环形阵列改走「分块 circularPattern + 逐块 union」：
 * 每块仍由内核 fuseAll（块内融合语义不变），块间两体 union；布尔融合满足结合律，
 * 体积/实体数与一次融合一致（063 实测 81636.029734、solids=1、bbox 逐位一致）。
 */
const CIRCULAR_PATTERN_CHUNK_LIMIT = 32;

/**
 * PartDesign 减性特征 cut 的 `clearance`（mm）：0 = 显式关闭贴面自动外扩。
 *
 * faijs core 的 coincident-cut guard（COINCIDENT_EPS=0.01）判据是
 * `|tMax - bMin| < eps` / `|tMin - bMax| < eps`——只看「刀体某极端面与基体**相对**
 * 面的距离」，**不区分刀体是否已侵入基体**。刀体厚度 ≤ eps 且与基体某面贴齐时
 * （055：Pocket Length=0.01 恰等于 eps，刀体 y∈[0,0.01]、基体 y∈[0,0.8]），正常的
 * 「浅切入」被误判成「刀体在基体外」，guard 在刀体上多补 0.01mm 薄壳 → 多切一层
 * （Body003 体积 2339.1068 → 2338.4992、solids 1 → 2）。core 已在 0.53 修此判据
 * （补 `tMax <= bMin + OUTSIDE_EPS` 的外侧条件），本仓依赖的 0.52 线没有该修复。
 *
 * FreeCAD 的 PartDesign 减性特征刀体与基体必然真实相交（零体积切除在 FC 侧不是
 * 有效特征），guard 在这是纯误伤；关掉即逐位复现真值。`cad.subtract` 把 eps 硬编码
 * 在 api/boolean.js 里且**不支持** clearance 选项，只有 `cad.boolean('cut', { clearance })`
 * 支持——故 M5 见到带 `clearance` 的 subtract 调用时降级渲染成后者。
 *
 * 只给 PartDesign 减性特征用；`Part::Cut` 这类通用布尔保留默认 guard（它可能真的
 * 遇到完全在基体外的刀体）。
 */
export const PD_CUT_CLEARANCE = 0;

/** PartDesign 减性 cut 的 params：在 extra（如 fuzzyValue）之上强制 `clearance: 0`。 */
export function pdCutParams(extra?: Record<string, unknown>): Record<string, unknown> {
  return { ...(extra ?? {}), clearance: PD_CUT_CLEARANCE };
}


/**
 * One cad-op call in the M4 call plan (lowered to .faijs by M5).
 */
export interface CadCall {
  /** target variable name (partN, assigned by M5) */
  out: string;
  /** cad-op name, e.g. "cad.box" */
  op: string;
  /** positional + named params, JSON-serializable */
  params: Record<string, unknown>;
  /** variable names this call consumes (rendered positionally before literals) */
  inputs: string[];
  /** positional literal values appended after `inputs` (e.g. a direction Vec3) */
  literals?: unknown[];
  /** FCStd object this call came from */
  source: string;
  /**
   * When true, `inputs` is bookkeeping-only (dependency tracking / variable
   * remapping / consumed-set) and must NOT be rendered as positional args —
   * the real args come from `params`. Used by params-only ops like
   * `cad.compound` whose members live in `params.members` (rendering `inputs`
   * positionally would shadow `params`).
   */
  noPositionalArgs?: boolean;
  /**
   * 该 document 对象的根调用必须留在 main 模块（即使它发的是 `out !== source`
   * 的合成辅助变量）。PathArray 的副本 `cad.place` 发生在无自属 Body 的松散
   * 对象上，默认启发式会把 `out !== source` 当成 Body 链辅助调用而按输入
   * Body 路由，导致副本先于 `<Body>_out` 声明并引用未导出的终端别名。
   */
  keepInMain?: boolean;
  /**
   * 文档容器语义（App::DocumentObjectGroup / App::Part 的运行时 Shape）：真值
   * （freecad-parity）把每个可见成员形状**按出现次数**累加进容器的 compound。
   * 而 `cad.compound` 走 occt-wasm 的 `TopExp::MapShapes` 语义——按 TShape
   * 去重：当两个成员共享同一 TShape（faijs 的 boolean/clone 会复用输入
   * TShape，例如 029 的 Array/Fusion 链），容器会静默丢掉重复材料
   * （029 实测 613→310 solids、少 1950.22 mm³）。
   *
   * 置位后 `renderArgs` 把 `params.members` 的每个成员渲染成
   * `cad.clone(<var>)`：`kernel.copy` 产出独立 TShape，compound 的名册与体积
   * 恢复「出现次数」口径，与真值一致（faijs 平台侧的深拷贝修复落地前，这是
   * 转换器侧的定向补偿）。只应给**文档容器**发射用；普通几何 compound 不要开
   * （无谓深拷贝大 BREP）。
   */
  cloneMembers?: boolean;
  /**
   * 分叉弦保留草图的挤出产物是共面贴合的多 solid compound（FC Body
   * AllowMultiSolid=false 会融合成单实体，faijs extrude 逐面出实体后留
   * 下相贴碎片）。置位后 lowerBody 在渲染该调用时把产物写进 `<out>__raw`
   * 并追加一条扁平子-solid union 链，最终把 `<out>` 绑定到融合结果；单
   * solid 时链退化为恒等别名（零副作用）。见 codegen.ts
   * markBranchChordsConstruction 的 kept 分支（bench 805633）。
   */
  fuseChildren?: boolean;
  /**
   * 容器成员是否构成「消费」（055 Digital_caliper，2026-12-23）。
   *
   * `cad.compound({ members })` 的成员天然出现在 `inputsOf()` 里，而 main 的
   * root 过滤把 `inputsOf` 全部当消费。对 `App::DocumentObjectGroup` 这是对的
   * （truth InList：组引用成员 ⇒ 成员被消费）；但对**纯容器**
   * （`App::Part`/`App::PartGroup`/`App::LinkGroup`）恰恰相反——truth
   * `pick_roots` 的 `PURE_CONTAINER_TYPES` 明确不消费子对象，容器成员的 Body
   * 终端仍是独立 root。055 实测：Part001 含 Body010..013，若按消费处理，
   * 这四个 Body 会被从 `activeBodyTerms` 里误删（真值 10 roots 变 6），
   * 体积少 2070.4 mm³。置 `false` 后 mainConsumed 跳过该 call 的 members，
   * 只保留 `inputs`/`docConsumes`。缺省（undefined/true）维持既有语义。
   */
  memberConsumes?: boolean;
  /**
   * G1-open fallback（sketch-open-wire）: the emitted shape is a PATH carrier
   * only（开口导线，`as:'wire'`）。真值口径里草图/导线不是 root（truth 排除
   * wireframe 形状），所以未被任何 op 消费时**不得**进 root 聚合；被
   * sweep/loft 消费时照常参与。与 `PROFILE_OPS` 同义但按调用标记，避免把
   * `cad.sketchOnPlane` 整体当成非 root（Draft 闭轮廓仍是真实可见对象）。
   */
  profileOnly?: boolean;
  /**
   * P2-R3: document-graph names this call's source object links to (every
   * `Link value` in its properties). Bookkeeping-only, never rendered: the
   * flat root sweep consumes them so a SELF-CONTAINED rebuild (constructed
   * from the frozen shape, not from its code inputs) still marks its
   * document-linked upstreams as truth intermediates — a MultiCommon rebuilt
   * as a pocket-prism does not code-consume Pad/Pocket, yet the document's
   * `Shapes` links make them non-roots for the truth reference
   * (export-fcstd-truth compounds only unreferenced objects).
   */
  docConsumes?: string[];
  /**
   * P1.4 (fixtures/library 035, 2026-12-22): for a LOOSE (non-Body) PartDesign
   * subtractive feature, `BODY_CHAIN_BASE` is only an implied document-order
   * heuristic. When the FCStd carries an EXPLICIT, resolvable `BaseFeature`
   * link, that reference is authoritative — FreeCAD computes the feature from
   * its linked base, not from whatever loose feature happens to be last in
   * document order. codegen retargets the marker at this var outside a Body;
   * inside a Body the accumulated chain head stays authoritative (N-7.1).
   * Bookkeeping-only, never rendered.
   */
  chainBaseRef?: string;
}

/**
 * A raw JS expression argument that M5 renders verbatim instead of JSON-encoding.
 *
 * Needed when a call argument is itself a function call against a variable that
 * only exists at run time — e.g. `cad.edges(baseShape).nth(16, { kernel: 'occt' })` for the edge selection
 * of a Fillet/Chamfer (the EdgeTopoRef must be resolved against the live base
 * shape, so it cannot be baked into the IR as a literal).
 */
export interface JsExpr {
  /** the JS source to emit in the argument position */
  readonly __jsExpr: string;
}

/**
 * Wrap raw JS source as a verbatim argument (`JsExpr`).
 *
 * @param code - the JS expression source to emit in the argument position.
 * @returns the `JsExpr` marker carrying that source.
 */
export function jsExpr(code: string): JsExpr {
  return { __jsExpr: code };
}

/**
 * True for a `JsExpr` marker (used by M5 to render verbatim).
 *
 * @param v - the value to test.
 * @returns true when `v` is a `JsExpr` marker.
 */
export function isJsExpr(v: unknown): v is JsExpr {
  return typeof v === 'object' && v !== null && typeof (v as { __jsExpr?: unknown }).__jsExpr === 'string';
}

/**
 * P2-R3: collect every `Link`/`LinkSub` target reachable under a property node
 * (the document-graph edges export-fcstd-truth uses to exclude intermediates
 * from its root compound). Recurses through list wrappers (`LinkList` etc.) so
 * `Shapes`-style multi-inputs yield every member.
 *
 * P1-A (2026-12-20, Tapa / DN15): the truth reference consumes a shape object
 * whenever ANY other shape-carrying object references it at run time, and
 * FreeCAD's property model carries many such edges as `LinkSub` (Fillet.Base,
 * Thickness.Faces, Chamfer.Base, Profile, ...), never as `Link`. Reading only
 * `Link` left every referenced intermediate a live terminal: Tapa compounded
 * [Pad, Common001] instead of [Common001], DN15 all five loose solids. A
 * `LinkSub`'s `value` is the linked OBJECT (sub-elements are names, not graph
 * nodes), so collecting `value` matches InList consumption exactly.
 */
export function collectLinkValues(node: FcstdProperty, out: string[]): void {
  if (node.tagName === 'Link' || node.tagName === 'LinkSub') {
    // FreeCAD serializes LinkSubList entries as `<Link obj="X" sub="EdgeN"/>`
    // (e.g. Surface::Filling.BoundaryEdges), while plain links use `value`.
    const v = node.attributes['value'] ?? node.attributes['obj'];
    if (v !== undefined && v !== '') out.push(v);
  } else if (node.tagName === 'XLink' || node.tagName === 'XLinkSub') {
    // App::PropertyXLinkSubList (e.g. SubShapeBinder.Support) uses `name`.
    const v = node.attributes['name'] ?? node.attributes['value'];
    if (v !== undefined && v !== '') out.push(v);
  }
  for (const child of node.children) collectLinkValues(child, out);
}

type SegmentedContour = { segments: ReadonlyArray<unknown>; closed?: unknown };

/** A `centerStartEndArc` segment: center + endpoints + traversal direction. */
interface CenterStartEndArcSeg {
  kind: 'centerStartEndArc';
  cx: number;
  cy: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  direction: 'ccw' | 'cw';
}

function arcEndpoint(cx: number, cy: number, radius: number, angle: number): [number, number] {
  return [cx + radius * Math.cos(angle), cy + radius * Math.sin(angle)];
}

function centerStartEndArc(
  cx: number, cy: number,
  x1: number, y1: number, x2: number, y2: number,
  ccw: boolean,
): CenterStartEndArcSeg {
  return { kind: 'centerStartEndArc', cx, cy, x1, y1, x2, y2, direction: ccw ? 'ccw' : 'cw' };
}

/**
 * prepareContoursForEmission — normalize 2D contour segments at the single
 * boundary where canonical contours become `cad.profile` / `cad.sketchOnPlane`
 * params.
 *
 * Why this exists (2026-12-18, Sprocket ANSI simplex 1¾x1¼ z21): faijs 0.50.x
 * read every legacy `arc` `startAngle`/`endAngle` through
 * `angleSlotToRadians`, whose `isRadianByValue` heuristic re-interpreted ANY
 * resolved value in `(0, 2π)` with a non-zero 3rd decimal as RADIANS. Script
 * angles travelled in the base unit (degree), so a radian value of 0.0939
 * became 5.38° and was then read back as 5.38 rad; the endpoint derived from
 * center/angles no longer matched the emitted `x2/y2` and the op threw
 * `E_PROFILE_ARC_INCONSISTENT` (9 of 128 arcs on the Sprocket).
 *
 * faijs 0.51 removed that heuristic (角度槽基单位即弧度)，但**发射口径不变**：
 * arc 一律走无角度槽的 `centerStartEndArc`（圆心 + 两端点 + 方向）。它让端点
 * 与轮廓其它段 BIT-EXACT 相接（见 {@link unifyContourJunctions}），也不给
 * 发射边界留任何单位解释空间。A full circle
 * (`startAngle === endAngle`, no chord to decide a direction from) is split
 * into the two half arcs the wire builder would have produced anyway. Lines,
 * splines and every other segment kind pass through unchanged.
 *
 * Secondly, it unifies every junction so consecutive segments share their
 * endpoints BIT-EXACTLY (see {@link unifyContourJunctions}).
 *
 * Returns NEW contours (never mutates the inputs — callers later read the
 * originals for stats).
 *
 * @param contours - the contours whose arcs are radians around `(cx, cy)`.
 * @returns new contours with every arc lowered to `centerStartEndArc` and
 *   every intended junction made exactly coincident.
 */
export function prepareContoursForEmission<T extends SegmentedContour>(contours: readonly T[]): T[] {
  return contours.map((c) => ({
    ...c,
    segments: unifyContourJunctions(
      c.segments
        .flatMap((s) => lowerContourArc(s))
        .map(normalizeArcEndpoints)
        .map(snapContourSegmentZeros),
      c.closed === true,
    ),
  }) as T);
}

/**
 * 坐标近零吸附：|v| ≤ {@link COORD_ZERO_TOL} 的分量一律写成 +0。
 *
 * 2026-12-26（library 092/093）：faijs 0.54 的 `geometry2d/curve2d.ts`
 * `addCurveToBBox` 对圆弧只检查**非负**轴极值角（k·π/2，必要时 +2π），
 * 而 `centerStartEndArc` 的 2D 放置会把整圆拆成两条半圆弧、参数区间由
 * `atan2(端点−圆心)` 决定——端点上 1e-15 量级的残渣（FC 双精度里
 * sin(π)≈1.2e-16 经半径放大即 ~1e-15）足以让区间落在负半轴
 * （如 [−π, 0]），于是 **−π/2（底部极值）被漏检**，外轮廓 bbox 的
 * yMin 从 −r 缩到 ≈0。随后的 `organiseBlueprints` 包含性判定
 * （`Blueprint.isInside` 先做 `containsBoxPoint`）就把内孔轮廓判到
 * 外轮廓之外：孔环被当成独立材料岛挤出——实测 092 的 Part__Feature082
 * （同心双圆 r8/r4.2 拉伸 1.8）内孔变成独立圆柱，候选 139 solids vs 真值
 * 138、净体积 +2×π·4.2²·1.8（=+199.50）。吸附后 262.1596 单 solid，逐位对齐真值。
 *
 * 触发幅度与残渣大小无关（1e-16…1e-3 全部复现），本质是**离散的符号
 * 判定**，故阈值只需覆盖转换链上的双精度残渣；1e-9 比任何真实几何
 * 特征小 6 个数量级以上，且只影响发射数字（不动源档）。
 */
const COORD_ZERO_TOL = 1e-9;

function snapZero(v: number): number {
  return Math.abs(v) <= COORD_ZERO_TOL ? 0 : v;
}

/** Snap every near-zero coordinate component of one emitted segment to +0. */
function snapContourSegmentZeros(s: unknown): unknown {
  if (!s || typeof s !== 'object') return s;
  const seg = s as Record<string, unknown>;
  const out: Record<string, unknown> = { ...seg };
  for (const key of ['x1', 'y1', 'x2', 'y2', 'cx', 'cy'] as const) {
    const v = out[key];
    if (typeof v === 'number' && Number.isFinite(v)) out[key] = snapZero(v);
  }
  return out;
}

/**
 * Put an arc's two endpoints on ONE circle.
 *
 * A producer rounds center, radius and endpoints independently (Draft rounds
 * every coordinate to 1e-6), so the emitted start and end can sit at distances
 * differing by ~1e-6 from the center. faijs checks that mismatch only against
 * `1e-7·max(1, r1, r2)` and then builds the curve from ONE of the two radii, so
 * the far endpoint comes back displaced by the mismatch itself — measured
 * 1.0128e-6 on the Sprocket, just past the closure gate's 1e-6. Re-projecting
 * the END onto the circle through the START makes `r1 === r2` by construction;
 * the move is the same sub-nanometre quantization residue the producer already
 * accepted. Anything but `centerStartEndArc` passes through.
 */
function normalizeArcEndpoints(s: unknown): unknown {
  if (!s || typeof s !== 'object') return s;
  const seg = s as ContourSeg;
  if (seg.kind !== 'centerStartEndArc') return s;
  const cx = numValue(seg.cx), cy = numValue(seg.cy);
  const x1 = numValue(seg.x1), y1 = numValue(seg.y1);
  const x2 = numValue(seg.x2), y2 = numValue(seg.y2);
  if (![cx, cy, x1, y1, x2, y2].every(Number.isFinite)) return s;
  const r1 = Math.hypot(x1 - cx, y1 - cy);
  const dx = x2 - cx, dy = y2 - cy;
  const d = Math.hypot(dx, dy);
  if (!(r1 > 0) || !(d > 0)) return s;
  return { ...seg, x2: cx + (r1 * dx) / d, y2: cy + (r1 * dy) / d };
}

/** A segment shape this module may rewrite; every emitted kind carries x1..y2. */
interface ContourSeg {
  kind?: unknown;
  x1?: unknown; y1?: unknown; x2?: unknown; y2?: unknown;
  cx?: unknown; cy?: unknown;
}

interface Pt2 { x: number; y: number }

function numValue(v: unknown): number {
  return typeof v === 'number' ? v : NaN;
}

function segStartPoint(s: ContourSeg): Pt2 | null {
  const x = numValue(s.x1), y = numValue(s.y1);
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
}

function segEndPoint(s: ContourSeg): Pt2 | null {
  const x = numValue(s.x2), y = numValue(s.y2);
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
}

/**
 * Move a segment's START onto `p`. Only endpoint-carrying kinds are movable:
 * a line just takes the new coordinates; a `centerStartEndArc` is re-centered
 * (see {@link arcWithStartAt}) so both of its endpoints stay on one circle.
 * Anything else (spline / ellipse / …) returns null — its endpoints are
 * implied by control data and must not be edited in isolation.
 */
function withStartAt(s: ContourSeg, p: Pt2): ContourSeg | null {
  if (s.kind === 'line') return { ...s, x1: p.x, y1: p.y };
  if (s.kind === 'centerStartEndArc') return arcWithStartAt(s, p);
  return null;
}

/** Move a segment's END onto `p`; the mirror of {@link withStartAt}. */
function withEndAt(s: ContourSeg, p: Pt2): ContourSeg | null {
  if (s.kind === 'line') return { ...s, x2: p.x, y2: p.y };
  if (s.kind === 'centerStartEndArc') return arcWithEndAt(s, p);
  return null;
}

/**
 * Project `c` onto the perpendicular bisector of the chord `a`–`b`.
 *
 * A center on that line is equidistant from both endpoints, so a circle
 * centered there passes through them EXACTLY (`r1 === r2`, bit-for-bit up to
 * float rounding). Returns null for a degenerate chord (endpoints coincide),
 * where no such center exists.
 */
function centerOnChordBisector(c: Pt2, a: Pt2, b: Pt2): Pt2 | null {
  const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
  const dx = b.x - a.x, dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (!(len > 1e-12)) return null;
  const ux = dx / len, uy = dy / len;
  const t = (c.x - mx) * ux + (c.y - my) * uy;
  return { x: c.x - t * ux, y: c.y - t * uy };
}

/**
 * Move an arc's START onto `p`, re-centering on the perpendicular bisector of
 * the (new start, untouched end) chord. The center shifts by at most the
 * junction gap (≤ the chainer tolerance, ~1e-6 mm at drawing scale) and BOTH
 * endpoints stay on one circle — faijs' `|r1 − r2| ≤ 1e-7·max(1,r1,r2)` check
 * then holds with room to spare instead of being the failure point.
 */
function arcWithStartAt(s: ContourSeg, p: Pt2): ContourSeg | null {
  const cx = numValue(s.cx), cy = numValue(s.cy);
  const x2 = numValue(s.x2), y2 = numValue(s.y2);
  if (![cx, cy, x2, y2].every(Number.isFinite)) return null;
  const c = centerOnChordBisector({ x: cx, y: cy }, p, { x: x2, y: y2 });
  if (!c) return null;
  return { ...s, cx: c.x, cy: c.y, x1: p.x, y1: p.y };
}

/** Move an arc's END onto `p`; the mirror of {@link arcWithStartAt}. */
function arcWithEndAt(s: ContourSeg, p: Pt2): ContourSeg | null {
  const cx = numValue(s.cx), cy = numValue(s.cy);
  const x1 = numValue(s.x1), y1 = numValue(s.y1);
  if (![cx, cy, x1, y1].every(Number.isFinite)) return null;
  const c = centerOnChordBisector({ x: cx, y: cy }, { x: x1, y: y1 }, p);
  if (!c) return null;
  return { ...s, cx: c.x, cy: c.y, x2: p.x, y2: p.y };
}

/**
 * Scale-aware junction tolerance — the same rule `draftTolerance` uses, so a
 * join the producer intended (it chained within this bound) is repaired, and
 * a genuinely broken chain is left for faijs to reject honestly.
 */
function junctionTolerance(segs: readonly ContourSeg[]): number {
  let mag = 0;
  for (const s of segs) {
    for (const v of [s.x1, s.y1, s.x2, s.y2, s.cx, s.cy]) {
      const n = numValue(v);
      if (Number.isFinite(n)) mag = Math.max(mag, Math.abs(n));
    }
  }
  return Math.max(1e-9, 1e-5 * mag);
}

/**
 * Make consecutive segments share endpoints bit-exactly.
 *
 * Why this exists (2026-12-18, Sprocket ANSI simplex 1¾x1¼ z21): faijs' closure
 * gate (`api/internal/contour-closure.js`) rejects neighbours more than 1e-6
 * apart, but a producer that quantizes every coordinate independently (the
 * Draft path rounds to 1e-6) leaves up to ~1.4e-6 of drift between a line end
 * and an arc end even after angle snapping — measured gap 1.0176e-6 on the
 * Sprocket. Rather than shrink the global quantum (which would only reduce,
 * never eliminate, the drift), one side of each intended junction is moved
 * onto the other: a line takes the exact point; an arc is re-centered by the
 * same sub-nanometre amount so both of its endpoints stay on one circle.
 *
 * Only junctions within `junctionTolerance` are touched; anything wider is a
 * chain the producer did not intend to join and is left alone. The closed
 * seam gets the same treatment when the contour is flagged `closed`.
 *
 * @param segments - lowered segments of ONE contour.
 * @param closed - true when the producer declared the contour a loop.
 * @returns a new array; segment objects are copied before any edit.
 */
function unifyContourJunctions(segments: readonly unknown[], closed: boolean): unknown[] {
  const segs = [...segments] as ContourSeg[];
  if (segs.length < 2) return segs;
  const tol = junctionTolerance(segs);
  for (let i = 1; i < segs.length; i++) {
    const prevEnd = segEndPoint(segs[i - 1]!);
    const curStart = segStartPoint(segs[i]!);
    if (!prevEnd || !curStart) continue;
    const d = Math.hypot(prevEnd.x - curStart.x, prevEnd.y - curStart.y);
    if (!(d > 0) || d > tol) continue;
    const movedCur = withStartAt(segs[i]!, prevEnd);
    if (movedCur) {
      segs[i] = movedCur;
      continue;
    }
    const movedPrev = withEndAt(segs[i - 1]!, curStart);
    if (movedPrev) segs[i - 1] = movedPrev;
  }
  if (closed) {
    const firstStart = segStartPoint(segs[0]!);
    const lastEnd = segEndPoint(segs[segs.length - 1]!);
    if (firstStart && lastEnd) {
      const d = Math.hypot(lastEnd.x - firstStart.x, lastEnd.y - firstStart.y);
      if (d > 0 && d <= tol) {
        const movedLast = withEndAt(segs[segs.length - 1]!, firstStart);
        if (movedLast) segs[segs.length - 1] = movedLast;
      }
    }
  }
  return segs;
}

/** Lower one segment; an arc becomes one `centerStartEndArc` (or two halves). */
function lowerContourArc(s: unknown): unknown {
  if (!s || typeof s !== 'object') return s;
  const seg = s as {
    kind?: unknown; cx?: unknown; cy?: unknown; radius?: unknown;
    startAngle?: unknown; endAngle?: unknown; ccw?: unknown;
    x1?: unknown; y1?: unknown; x2?: unknown; y2?: unknown;
  };
  // 0.54.0：faijs 的 ContourSeg 已移除 legacy `arc`，弧段统一为
  // `centerAngleArc`（无端点、角度为弧度）；legacy `arc` 仅作历史输入保留。
  if (seg.kind !== 'arc' && seg.kind !== 'centerAngleArc') return s;
  const num = (v: unknown): number => (typeof v === 'number' ? v : NaN);
  const cx = num(seg.cx), cy = num(seg.cy), radius = num(seg.radius);
  const startAngle = num(seg.startAngle), endAngle = num(seg.endAngle);
  const ccw = seg.ccw !== false;
  let x1 = num(seg.x1), y1 = num(seg.y1), x2 = num(seg.x2), y2 = num(seg.y2);
  if (![x1, y1].every(Number.isFinite)) [x1, y1] = arcEndpoint(cx, cy, radius, startAngle);
  if (![x2, y2].every(Number.isFinite)) [x2, y2] = arcEndpoint(cx, cy, radius, endAngle);
  // G-OOM（2026-12-21）：整圆的来源不止 `startAngle === endAngle` 一种写法。
  // faijs `extractContours` 把 GeomCircle 吐成 `startAngle:0, endAngle:2π`
  // （端点重合），旧判据漏掉它 → 落成 `centerStartEndArc(x1==x2)` → 内核
  // `E_PROFILE_ARC_DEGENERATE: start point equals end point`（实测
  // freecad-2002df3ce7_reference：19 个圆全部如此）。按归一化扫角判定，
  // 与 faijs `centerArcCurve` 的整圆口径（sweep ≥ 2π−eps）一致。
  const signed = ccw ? endAngle - startAngle : startAngle - endAngle;
  let sweep = signed;
  while (sweep <= 0) sweep += Math.PI * 2;
  while (sweep > Math.PI * 2) sweep -= Math.PI * 2;
  if (startAngle === endAngle || sweep >= Math.PI * 2 - 1e-9) {
    // Full circle: two half arcs, same traversal direction throughout.
    const [mx, my] = arcEndpoint(cx, cy, radius, startAngle + (ccw ? Math.PI : -Math.PI));
    return [
      centerStartEndArc(cx, cy, x1, y1, mx, my, ccw),
      centerStartEndArc(cx, cy, mx, my, x1, y1, ccw),
    ];
  }
  return centerStartEndArc(cx, cy, x1, y1, x2, y2, ccw);
}

/**
 * Outcome of translating one FCStd object: a cad-op call plan, an explicit
 * bake with reason, or preserved-only (no geometry emitted).
 *
 * `chainComplete`（阵列类特征专用）：calls 已经把「基体（BODY_CHAIN_BASE，由
 * codegen 重定向到 Body 链头）与逐原件的阵列副本布尔」算成**新的链头**，
 * codegen 不得再 union/subtract 一次——多原件阵列里加性/减性原件混排，
 * 链折叠的「最后一条调用」判据无法表达（见 PolarPattern/LinearPattern 分支）。
 */
export type TranslateVerdict =
  | { kind: 'translated'; calls: CadCall[]; reason: string; chainComplete?: boolean }
  | { kind: 'baked'; reason: string }
  | { kind: 'preserved-only'; reason: string };

/**
 * FreeCAD 减法特征（从基体上移除材料）——阵列源特征语义判定用。必须与 codegen
 * 的 Body 链折叠（`isSubtractive`）同一口径：漏一个类型，该原件的阵列刀体就会被
 * 当加性实体 fuse 回链上（被挖掉的材料泄漏成独立实体）。
 */
export function isSubtractiveFeatureType(type: string): boolean {
  switch (type) {
    case 'PartDesign::Pocket':
    case 'PartDesign::Hole':
    case 'PartDesign::Groove':
    case 'PartDesign::Slot':
    case 'PartDesign::Thread':
    case 'PartDesign::SubtractiveLoft':
    case 'PartDesign::SubtractivePipe':
    // 083（2026-12-23，fixtures/library）：SubtractiveHelix 曾被当加性原件——
    // PolarPattern 直接把「减去之后的累积体」当刀体旋转并 union，既叠两遍
    // 切除又把阵列结果 fuse 回基体，Body 体积 7516.78 vs 真值 5621.33。
    // 它与 Pocket/Groove 同为减性特征：阵列源取 AddSubShape 刀体，再从累积体减。
    // falls through
    case 'PartDesign::SubtractiveHelix':
    case 'Part::Cut':
      return true;
    default:
      return false;
  }
}

/**
 * 减性源特征 → 其**刀具体**变量后缀。FC 的 Transformed 特征阵列的是原件的
 * AddSubShape（Pocket 的切削棱柱 / Groove 的旋转刀体），不是原件「减去之后」的
 * 结果——后者再减一次等于把原件效果叠两遍。命名必须与上面的分支逐字一致：
 * Pocket 全部路径用 `${out}_cut`（含 UpToFace/UpToFirst/Midplane），
 * Groove 用 `${out}_groove`。
 */
const SUBTRACTIVE_TOOL_VAR_SUFFIX: Readonly<Record<string, string>> = {
  'PartDesign::Pocket': '_cut',
  'PartDesign::Groove': '_groove',
};

/**
 * G3-2k（2026-12-21，fixtures/library 078）：Transformed 特征的 `Originals`
 * 偶尔混入基准/原点对象——078 Body023 的 Mirrored 是
 * `Originals=[Pad002, XZ_Plane023]`。freecadcmd 实测该 datum 原件 0 solids、
 * 对 AddSubShape 无任何贡献（Mirrored.AddSubShape 恰为 mirror(Pad002)）。
 * 转换器若把这类条目当「原件未翻译」报 `original-baked-upstream` gap，会把整条
 * 链判死；跳过它们即与 FC 的布尔语义一致（无实体材料可镜像/阵列）。
 */
const PATTERN_DATUM_TYPES = new Set([
  'App::Origin', 'App::Plane', 'App::Line', 'App::Point',
  'PartDesign::Plane', 'PartDesign::Line', 'PartDesign::Point',
]);

/**
 * 2026-12-25（fixtures/library 036）：Transformed 特征的 `Originals` 可以包含
 * dressup（PartDesign::Chamfer/Fillet）。FC 的重建对这些条目**取各自的
 * AddSubShape（被 dressup 移除的倒角/圆角片）做切除变换**——036
 * PolarPattern007（`Originals=[Pad015, Chamfer004]`，BaseFeature=Chamfer004）：
 * 逐份实测 base(Chamfer004) ∪ 6×Pad015.AddSubShape = 974.1234；再切
 * 6×Chamfer004.AddSubShape(0.376337) = 971.8654，与 FC PP007 保存态**逐位
 * 吻合**；Body012 链继续切削后即真值 971.4972。反之把 dressup 当加性 fuse
 * （累计 Shape 或 AddSubShape）会多出材料，跳过该条目也会少切（本函数早期
 * 版本两种做法实测都差 +2.258mm³）。故 dressup 原件按**减性**处理：import 其
 * AddSubShape 刀体，随阵列变换后从累积体减去。
 */
const PATTERN_DRESSUP_ORIGINAL_TYPES = new Set([
  'PartDesign::Chamfer',
  'PartDesign::Fillet',
]);

/**
 * G3-2o（2026-12-21，fixtures/library 033 Fillet002）：dressup（Fillet/Chamfer）
 * 的 Base 是「实例生成式变换」特征时，其运行期重建体的边枚举序不被任何静态血缘
 * 锚定——edge-remap 对这类 base 只能取到冻结 Shape，映射退化为恒等，序号漂移
 * 不可检出。033 实测 `fillet(PartDesign::Mirrored, EdgeN=71)` 与真值差 ~1.6e-3
 * （体积），回退导入该 dressup 自身冻结 `.Shape` 后 worst 2.7e-8（真值口径）。
 * 冻结 Shape 即 truth 采集对象，故直接回退、不赌序号；参数化重放仅在 Base 是
 * 稳定可重建特征（Pad/Pocket/Revolution/布尔树…）时保留。
 */

/**
 * H7 (hole_puzzle corpus, 2026-09-20): marker input for a subtract whose base
 * is implied by the Body's feature order (no explicit BaseFeature property).
 * Codegen retargets this at the chain head when folding the feature into its
 * Body chain. Never a legal variable name (contains `::`), so it cannot be
 * confused with a real input.
 */
export const BODY_CHAIN_BASE = '::body-chain-base::';

/**
 * N-2 (2026-10-14, Hirth-joint-generator.FCStd): FCStd object types whose
 * Shape is a VERTEX (0D). `cad.loft` adapts every section through
 * `toProfileWireView` (face → outer wire, curve → borrowed handle) and passes
 * anything else through untouched — a vertex then reaches OCCT's ThruSections
 * where a wire is expected and the kernel rejects it
 * (`E_LOFT_FAILED: loft: TopoDS::Wire`, measured on `Loft.Sections =
 * [Sketch003, PartDesign::Point]`). faijs exposes no vertex-section loft, so a
 * point-typed section is statically unsupported (iron rule: no run-time
 * attempts). A loft with such a section prefers its frozen Shape .brp
 * (shape-asset fallback, cf. fillet-non-edge-sub) and bakes honestly when the
 * asset is missing. Datum LINES would fail by the same mechanism (edge ≠ wire)
 * but no corpus product lofts to one — unobserved, deliberately not gated.
 */
const LOFT_POINT_SECTION_TYPES = new Set(['PartDesign::Point', 'Draft::Point']);

/** M4.1 whitelist (plan §5.5.5 measurable types only). */
const WHITELIST = new Set([
  'Part::Box',
  // P1-8（2026-12-29）：PartDesign::Hole 加入白名单 —— 有静态验证刀体计划时
  // 发射参数化刀体（sketchOnPlane + extrude/revolve + subtract）；没有计划时
  // case 分支显式回退原有 shape-asset L3′（与加白名单前逐位一致）。
  'Part::Cylinder',
  'Part::Thickness',
  'Part::Cut',
  'Part::MultiFuse',
  'Part::Extrusion',
  'PartDesign::Pad',
  'PartDesign::Pocket',
  'PartDesign::Hole',
  'PartDesign::Revolution',
  // P2-2 (2026-09-24): Groove is Revolution + subtractive — same Profile/
  // ReferenceAxis/Angle shape as Revolution, but cuts from the base feature
  // instead of fusing. Previously absent from the whitelist it silently fell
  // to preservedOnly (26 objects in Mannequin_mp alone).
  'PartDesign::Groove',
  'PartDesign::LinearPattern',
  'PartDesign::PolarPattern',
  // K 组（2026-10-03, Metal_Box_170x130x80）：PartDesign::Mirrored — 镜像
  // Body 链实体跨越 sketch 轴/origin 平面并 fuse（cad.mirrorJoin）。
  'PartDesign::Mirrored',
  'PartDesign::Fillet',
  'PartDesign::Chamfer',
  'PartDesign::Thickness',
  // M13.1 (probed on real corpus — fcstd-port/tools/probe-m13-types.ts):
  // Part::Compound carries a Links PropertyLinkList; Part::Sphere carries
  // Radius (+ optional Angle like Cylinder).
  'Part::Compound',
  'Part::Sphere',
  // P5 (2026-09-24): Part::Mirroring mirrors its Source across the plane
  // through Base with normal Normal (253 corpus occurrences).
  'Part::Mirroring',
  // P6 (2026-09-24): Part::Revolution revolves Source around the axis
  // through Base with direction Axis by Angle degrees (425 corpus
  // occurrences — highest-frequency untranslated Part::* type after P5).
  'Part::Revolution',
  // P7 (2026-09-24): Part::Fuse fuses Base + Tool (two PropertyLinks, same
  // serialization shape as Part::Cut — 42 corpus occurrences).
  'Part::Fuse',
  // P8 (2026-09-24): Part::Chamfer — Base link + edge selection AND sizes in
  // the binary PropertyFilletEdges ZIP member (109 corpus occurrences).
  'Part::Chamfer',
  // P9 (2026-09-24): Part::Fillet — same binary PropertyFilletEdges member as
  // Part::Chamfer (196 corpus occurrences). cad.fillet (M1) takes ONE uniform
  // radius for all edges, so per-edge / two-distance differences bake.
  'Part::Fillet',
  // P2-3 (2026-09-24): sweep/loft/helix translation branch. The kernel ops
  // `cad.sweep` / `cad.loft` / `cad.helix` (core, a4f9f30 / b0c4a92) are
  // already implemented; this wires the FCStd translator to emit them.
  // Corpus (library-profile.md): Part::Sweep 268, Part::Loft 107, Part::Helix <63.
  'Part::Sweep',
  'Part::Loft',
  'Part::Helix',
  // P1-4 (2026-12-29): PartDesign Additive/Subtractive Pipe & Loft →
  // cad.sweep / cad.sweepRaw / cad.loft (single-section, sketch inputs;
  // everything else falls back to its frozen Shape asset).
  'PartDesign::AdditivePipe',
  'PartDesign::SubtractivePipe',
  'PartDesign::AdditiveLoft',
  'PartDesign::SubtractiveLoft',
  // P1-6 (2026-12-29): PartDesign::FeatureBase clones an upstream Body's
  // Tip. (S2 2026-12-30 completes the previously missing binder translator
  // below: whole-object clone + single explicit sub-element extraction.)
  'PartDesign::FeatureBase',
  // S2（2026-12-30）：Binder 翻译——整对象引用克隆（ShapeBinder/SubShapeBinder
  // 允许时）或单一显式子元素经 StaticSubelementVerdict 提取（cad.faceN/edgeN/
  // vertexN）。任何无法静态证明的形态（空/多目标 Support、多子元素、非 Body
  // Tip 路径、SubShapeBinder MakeFace 边成面等）一律显式回退冻结资产 L3′。
  'PartDesign::ShapeBinder',
  'PartDesign::SubShapeBinder',
  // P2（2026-12-29）：Surface::Filling → cad.fillSurface（边界直接导入态选边）。
  'Surface::Filling',
]);

/**
 * Geometry-input properties the translator resolves through `inputVar()` —
 * single-value links / link-subs (`App::PropertyLink`, `App::PropertyLinkSub`).
 *
 * `depsOf` (codegen.ts) MUST wait on exactly these; the two lists used to live
 * in separate files and drifted apart. `Sections` (Part::Loft / Part::Sweep
 * profile) and `Spine` (Part::Sweep path) were absent from `depsOf`, so Kahn
 * placed the feature at its document position — BEFORE its profile sketches.
 * `inputVar()` then returned undefined and the feature baked as
 * `loft-section-baked-upstream:<sketch>`, a pure ordering artifact reported as
 * an upstream gap (B2, Beds.FCStd `Loft002`).
 *
 * `UpToFace` (Pad/Pocket "up to face") is deliberately NOT listed: it may
 * reference geometry produced by a LATER feature, which would deadlock the
 * topological sort (codegen breaks cycles, so it would only reorder, but the
 * dependency is not an ordering requirement we can honour).
 *
 * @see LINK_LIST_INPUT_PROPS for the multi-value counterparts.
 */
export const LINK_INPUT_PROPS = [
  'Base', 'Tool', 'Profile', 'BaseFeature', 'Source', 'Sketch', 'Spine', 'Faces',
  // G3-2j (2026-12-21, fixtures/library 073): a profile sketch ATTACHED to a
  // prior solid feature (`Support=Pad[Face7]`) makes the feature's pad/pocket
  // fuse onto that support (`padSupportFusion`), which reads the support's
  // variable via `inputVar`. Without a dep edge the sketch builds first and
  // Kahn can emit the consumer before the support itself (one pass builds
  // Sketch001 then Pad001 while Pad, earlier in doc order, is still waiting on
  // its own Sketch) → `pad-support-base-untranslated` on a fully translatable
  // chain. Support is LinkSub; only its object name orders the graph.
  'Support',
  // W10（2027-01-02）：ArchPanel CloneOf 同类型克隆需要先翻译克隆源（library2/013 Panel002→Panel001）。
  'CloneOf',
] as const;

/**
 * Geometry-input properties the translator resolves as a LIST of links
 * (`App::PropertyLinkList`) — the multi-value counterpart of
 * {@link LINK_INPUT_PROPS}. `Sections` (Part::Loft / Part::Sweep) and
 * `Originals` (pattern source features) belong here, not in the single-value
 * list: their `<Link value="...">` entries sit one level deeper, so reading
 * them as a single link silently yielded nothing.
 */
export const LINK_LIST_INPUT_PROPS = [
  'Shapes', 'Links', 'Sections', 'Originals',
  // P2：Surface::Filling 的边界/自由边/点引用（LinkSubList）必须排在目标对象之后翻译
  'BoundaryEdges', 'UnboundEdges', 'Points',
] as const;

/**
 * True when the object type is on the M4.1 translation whitelist.
 *
 * @param type - the FCStd object type, e.g. "Part::Box".
 * @returns true when the type is whitelisted for translation.
 */
export function isWhitelisted(type: string): boolean {
  return WHITELIST.has(type);
}

/**
 * H10 (plan §3.1/§3.5): C4's Python exception, decided by PROPERTY presence —
 * NOT by the `Python` type-name suffix. Matches the library profile's
 * pythonObjects口径 (profile.mjs: type contains "Python" or carries
 * Python/Proxy properties); here only the property evidence qualifies, so a
 * Python-suffixed type without the property stays a plain translation gap.
 * @param obj - the FCStd object to inspect.
 * @returns true when the object is a Python-scripted feature whose serialized
 *   shape is opaque (legitimate `python-baked` under C4).
 */
export function isPythonOpaque(obj: FcstdObject): boolean {
  for (const [name, prop] of obj.properties) {
    if (name === 'Python' || name === 'Proxy') return true;
    if (prop.type === 'App::PropertyPythonObject') return true;
  }
  return false;
}

function propNum(obj: FcstdObject, name: string): number | undefined {
  // M11.1: an ExpressionEngine binding overrides the stored <Float> value
  // (FreeCAD recomputes bound properties from expressions on load). A
  // non-constant binding is reported via exprBindingOf, not guessed here.
  const bound = expressionBindingOf(obj, name);
  if (bound && bound.value !== undefined) return bound.value;
  const p = obj.properties.get(name);
  if (!p) return undefined;
  const el = p.children[0];
  const v = el?.attributes['value'];
  return v === undefined ? undefined : Number(v);
}

/**
 * M11.1/M11.2: the ExpressionEngine binding for `name`, if any. `value` is
 * undefined for non-constant expressions (references/arithmetic) — the caller
 * must bake with an explicit reason instead of estimating.
 *
 * @param obj - the FCStd object whose ExpressionEngine to inspect.
 * @param name - the property name to look up.
 * @returns the binding for `name`, or undefined when the object has no
 *   ExpressionEngine binding for it.
 */
export function expressionBindingOf(obj: FcstdObject, name: string): ExpressionBinding | undefined {
  const bindings = parseExpressionEngine(obj.properties.get('ExpressionEngine') as never);
  if (bindings.length === 0) return undefined;
  const norm = (p: string): string => (p.startsWith('.') ? p.slice(1) : p);
  const b = bindings.find((b) => norm(b.path) === name);
  // P1-1（参数载体）：非常量绑定尝试三跳解析（<<Label>>.Alias → 单元格值）。
  // docObjects 由 translateObject 入口注入（模块级上下文，见 docContext）。
  if (b && b.value === undefined && docContext) {
    const v = evalWithDoc(b.expression, docContext);
    if (v !== undefined) return { ...b, value: v };
  }
  return b;
}

/** P1-1: translateObject 入口注入的文档对象上下文（表达式的引用解析需要全文档）。 */
let docContext: readonly FcstdObject[] | undefined;

/**
 * C3 (2026-09-28 plan): the document's leaf-parameter table, injected by
 * `convertFcstdFile` before codegen. Same module-context pattern as
 * {@link docContext} — the translator is reached through `translateObject`,
 * whose signature the whole call graph shares, so threading a second document
 * argument through it would touch every case for no benefit.
 */
let paramContext: ParamTable | undefined;

/**
 * Inject the leaf-parameter table used to keep bindings symbolic (C3).
 *
 * @param table - the table built by `collectLeafParams`, or undefined to clear it.
 */
export function setParamContext(table: ParamTable | undefined): void {
  paramContext = table;
}

/**
 * C3: the inline parameter EXPRESSION for a bound property, e.g.
 * `<<Data>>.width * 2` → `p_width * 2`.
 *
 * Only arithmetic over lifted `const p_*` leaves is expressible; every other
 * binding returns undefined so the caller keeps its existing behaviour (the
 * numeric bake, or an explicit bake reason when even that fails) — never a
 * guess.
 *
 * @param obj - the bound FCStd object.
 * @param name - the property name the binding drives.
 * @returns safe JS source for the expression, or undefined when not expressible.
 */
function paramExprOf(obj: FcstdObject, name: string): string | undefined {
  if (!docContext || !paramContext) return undefined;
  const b = expressionBindingOf(obj, name);
  if (!b) return undefined;
  const table = paramContext;
  return evalWithDocExpr(
    b.expression, docContext,
    (label, seg, sub) => table.refName(label, seg, sub),
    obj,
  );
}

/**
 * C3: a scalar property that may be emitted as a parameter expression.
 * `value` is always the convert-time number (used for parity and defaults);
 * `expr` is set only when the property is bound to arithmetic over lifted
 * parameters, in which case the emitted argument must stay symbolic.
 */
interface SymScalar {
  value: number;
  expr?: string;
}

/**
 * Resolve a numeric property to a possibly-symbolic scalar (C3).
 *
 * GOTCHA: an UNRESOLVABLE binding must return undefined, not the stored
 * property value. `propNum` deliberately falls back to the stored `<Float>`
 * when the binding cannot be evaluated, and using that here would silently
 * cancel the caller's explicit `*-expression-non-constant` bake — the pad would
 * emit a stale length instead of reporting the gap.
 */
export function propScalar(obj: FcstdObject, name: string): SymScalar | undefined {
  const bound = expressionBindingOf(obj, name);
  if (bound && bound.value === undefined) return undefined;
  const value = propNum(obj, name);
  if (value === undefined) return undefined;
  const expr = paramExprOf(obj, name);
  return expr === undefined ? { value } : { value, expr };
}

/** Symbolic `s / k` (C3 helper). */
function symDiv(s: SymScalar, k: number): SymScalar {
  return { value: s.value / k, expr: s.expr === undefined ? undefined : `(${s.expr}) / ${k}` };
}

/** Symbolic `-s`; normalizes `-0` to `0` so the emitted literal stays clean. */
function symNeg(s: SymScalar): SymScalar {
  return { value: -s.value || 0, expr: s.expr === undefined ? undefined : `-(${s.expr})` };
}

/** Render a symbolic scalar: a plain number, or a verbatim JsExpr. */
function emitScalar(s: SymScalar): number | JsExpr {
  return s.expr === undefined ? s.value : jsExpr(s.expr);
}

/**
 * M11.2: detect a non-constant expression binding on a property.
 *
 * @param obj - the FCStd object whose ExpressionEngine to inspect.
 * @param name - the property name to look up.
 * @returns true when `name` has a binding that is NOT a constant expression.
 */
export function hasNonConstantBinding(obj: FcstdObject, name: string): boolean {
  const b = expressionBindingOf(obj, name);
  return b !== undefined && b.value === undefined;
}

function propBool(obj: FcstdObject, name: string): boolean {
  const el = obj.properties.get(name)?.children[0];
  return el?.attributes['value'] === 'true';
}

function propLink(obj: FcstdObject, name: string): string | undefined {
  const el = obj.properties.get(name)?.children[0];
  const v = el?.attributes['value'];
  return v && v.length > 0 ? v : undefined;
}


/** Read a string-valued property (e.g. ReferenceAxis). */
function propStr(obj: FcstdObject, name: string): string | undefined {
  const el = obj.properties.get(name)?.children[0];
  const v = el?.attributes['value'];
  return v && v.length > 0 ? v : undefined;
}

/**
 * Resolve a ReferenceAxis/Direction/Axis LinkSub into an axis + pivot.
 *
 * Tries, in order: ① `EdgeN` against the linked sketch's geometry list
 * ({@link resolveSketchEdgeAxis} — needs docContext); ② the standard body-axis
 * names via {@link parseReferenceAxis} (H_Axis/V_Axis/…; also used when the
 * property carries no <Sub> child). Returns undefined when the reference names
 * geometry that cannot be resolved — callers bake with an explicit reason.
 *
 * GOTCHA (2026-09-27, W1 revolve REVOLVE_FAILED): `ReferenceAxis` is an
 * `App::PropertyLinkSub` — `value="Sketch075"` names the linked OBJECT and the
 * referenced geometry (`H_Axis` / `V_Axis` / an edge id) lives in a child
 * `<Sub>` element. `propStr` only reads the `value` attribute, so it returned
 * `"Sketch075"`, which `parseReferenceAxis` matched against no standard axis
 * and silently fell back to the +Z default — revolving an XY-plane profile
 * about an in-plane Z axis degenerates and OCCT fails with REVOLVE_FAILED.
 * Hence `subs[0]` first, `propStr` only as the last resort.
 */
/**
 * R-REV：FC 旋转类特征（Revolution / Groove / Part::Revolution）的 `Reversed`
 * 把扫掠方向整体取反。faijs `cad.revolve` 没有方向开关，几何上等价于「轴取负、
 * 角度不变」（绕 −a 转 θ = 绕 a 转 −θ），故在这里折算。
 *
 * 实测（fixtures/library 079/Body009 Revolution007，Angle=180、Reversed=true）：
 * 旧实现忽略该属性时实体落在镜像侧（bb[-2.11,-2.11,6.27,0,2.11,8.5]，体积
 * 13.473881），与 FC 工具形状（bb[0,6.27,-2.11,2.11,8.5,2.11]，同体积）相差一次
 * 镜面；取负轴后两者一致。360° 旋转不受影响（两个方向扫出同一实体）。
 */
function reversedAxis(axis: [number, number, number], obj: FcstdObject): [number, number, number] {
  if (!propBool(obj, 'Reversed')) return axis;
  return [-axis[0], -axis[1], -axis[2]];
}

/**
 * A5 bake path 的旋转轴换算（PartDesign::Revolution / Groove）。
 *
 * `cad.profile`（A5 回退）**没有 `plane` 参数**（codegen.ts 注释 C3），轮廓面
 * 落在草图局部 XY 平面，随后由 codegen 的 M8.3 对**特征结果**施一次草图
 * Placement（`pl = placements.get(sketchLink)`）。而 `resolveAxisRef` 返回的
 * 是**世界系**轴线（V_Axis/H_Axis 已按草图 Placement 旋转、`at` 为草图原点）。
 * 旧实现直接把世界轴线交给 `cad.revolve`：剖面在世界系的垂直平面上空转，
 * faijs 报 `E_REVOLVE_ZERO_THICKNESS`（实测 fixtures/library 036 Body010
 * Revolution004：volume=9.31e-13、bbox z=0，整份 036 RUN-FAIL）。
 *
 * 修法（与 M8.3 单帧口径一致，不再叠加第二次 place）：把轴线/支点反变换进
 * 草图局部系（a_local = Rᵀ·a_world，p_local = Rᵀ·(p_world − t)），绕局部轴
 * 旋转，M8.3 再把结果放回世界系。A3（`frameCarriers`，平面已烤进
 * `cad.createSketch({plane})`）不在此列——那里轮廓本就在世界系。
 */
function localFrameRevolveAxis(
  profile: string | undefined,
  axisInfo: { axis: [number, number, number]; at: [number, number, number] },
  docObjects: readonly FcstdObject[] | undefined,
  frameCarrierSketchNames: ReadonlySet<string> | undefined,
): { axis: [number, number, number]; at: [number, number, number] } {
  const src = profile ? docObjects?.find((o) => o.name === profile) : undefined;
  if (!src || src.type !== 'Sketcher::SketchObject') return axisInfo;
  if (profile !== undefined && (frameCarrierSketchNames?.has(profile) ?? false)) return axisInfo;
  const plc = placementOf(src);
  if (!plc || isIdentityPlacement(plc)) return axisInfo;
  const m = quatToMatrix(plc.q);
  // Rᵀ·v（行主序 R，与 M4.6 extrusion 的 effDir 换算同一口径）
  const rot = (v: [number, number, number]): [number, number, number] => [
    m[0]! * v[0]! + m[3]! * v[1]! + m[6]! * v[2]!,
    m[1]! * v[0]! + m[4]! * v[1]! + m[7]! * v[2]!,
    m[2]! * v[0]! + m[5]! * v[1]! + m[8]! * v[2]!,
  ];
  return {
    axis: normalize3(rot(axisInfo.axis)),
    at: rot([axisInfo.at[0]! - plc.p[0]!, axisInfo.at[1]! - plc.p[1]!, axisInfo.at[2]! - plc.p[2]!]),
  };
}

export function resolveAxisRef(obj: FcstdObject, name: string): { axis: [number, number, number]; at: [number, number, number] } | undefined {  const ls = propLinkSub(obj, name);
  if (ls) {
    const sub = ls.subs[0];
    if (sub) {
      const edge = /Edge(\d+)/i.exec(sub);
      if (edge) return resolveSketchEdgeAxis(ls.obj, Number(edge[1]));
      // FreeCAD 1.x：草图内构造线在 ReferenceAxis 里序列化为 `AxisN`（N 为
      // 构造几何在构造子集中的 0-based 序号，不是普通几何下标；见 练习08
      // Sketch002 的 Axis2 = 第 3 条构造线）。轴线取该构造线两端点经草图
      // Placement 变换后的世界坐标，支点取起点（与 FC Groove.Base 一致）。
      const axisN = /^Axis(\d+)$/i.exec(sub);
      if (axisN) {
        const sketch = docContext?.find((o) => o.name === ls.obj);
        const geomProp = sketch?.properties.get('Geometry');
        if (sketch && sketch.type === 'Sketcher::SketchObject' && geomProp) {
          const geoms = parseGeometryList(geomProp);
          const construction = geoms.filter((g) => g.construction === true);
          const g = construction[Number(axisN[1])];
          if (g && g.kind === 'line') {
            const plc = placementOf(sketch);
            const m = quatToMatrix(plc.q);
            const mapPt = (x: number, y: number): [number, number, number] => [
              m[0]! * x + m[1]! * y + plc.p[0]!,
              m[3]! * x + m[4]! * y + plc.p[1]!,
              m[6]! * x + m[7]! * y + plc.p[2]!,
            ];
            const p1 = mapPt(g.x1, g.y1);
            const p2 = mapPt(g.x2, g.y2);
            const dx = p2[0] - p1[0], dy = p2[1] - p1[1], dz = p2[2] - p1[2];
            const len = Math.hypot(dx, dy, dz);
            if (len > 0) return { axis: [dx / len, dy / len, dz / len], at: p1 };
          }
        }
      }
      // V_Axis/H_Axis/N_Axis name the LINKED sketch's LOCAL axes. Their true
      // world direction is the local axis rotated by the sketch's placement —
      // a fixed world vector is wrong for any rotated sketch and makes
      // profileTouchesRevolveAxis mis-classify an in-plane axis as a normal
      // axis, falsely gapping the revolve (see Tapon/Caisson e2e regressions
      // from the R-8 table fix). MirrorPlane (below) already does this; bring
      // Revolution/Groove/LinearPattern/PolarPattern to parity.
      // G3-2l（2026-12-21，fixtures/library 078/079）：ReferenceAxis 的 sub
      // `"Axis"` 指草图的**基准轴线**——FreeCAD `Sketch.getAxis(i)` 返回的正是
      // 草图的**构造几何**（受控实测：1 条构造线 → AxisCount=1，getAxis(0)
      // 即该线；sub 'Axis' 旋转结果与 Edge1 逐位一致、无构造几何时报
      // "Invalid shape name Axis"）。旧实现把 "Axis" 当未知名回落 +Z，XY 轮廓
      // 绕法向空转成零厚度（078 Body011 revolve 运行时 bbox z=0）。
      if (/^Axis$/i.test(sub)) {
        const axisGeom = resolveSketchAxisGeometry(ls.obj);
        if (axisGeom) return axisGeom;
        return undefined; // 无构造轴线：显式不可解，绝不回落世界 +Z
      }
      const local = sketchAxisLocal(sub);
      if (local) {
        const sketch = docContext?.find((o) => o.name === ls.obj);
        if (sketch && /Sketch/.test(sketch.type)) {
          const m = quatToMatrix(placementOf(sketch).q);
          const axis: [number, number, number] = [
            m[0]! * local[0]! + m[1]! * local[1]! + m[2]! * local[2]!,
            m[3]! * local[0]! + m[4]! * local[1]! + m[5]! * local[2]!,
            m[6]! * local[0]! + m[7]! * local[1]! + m[8]! * local[2]!,
          ];
          return { axis, at: placementOf(sketch).p };
        }
        // No sketch context (e.g. unit test with a value-only LinkSub): the
        // sketch-local axis IS the best-effort world vector.
        return { axis: local, at: [0, 0, 0] };
      }
      return parseReferenceAxis(sub);
    }
    // Datum axis (PartDesign::Line / PartDesign::Plane, 以及 Body 原点的
    // App::Line X_Axis/Y_Axis/Z_Axis): the LinkSub names a DATUM OBJECT with an
    // empty `<Sub>`（bench 实测 18 处：Revolution/Groove 的 ReferenceAxis、
    // PolarPattern 的 Axis）。方向列按 datum 类区分（见 datumAxisOf），支点即
    // Placement 原点。缺这一支时 `parseReferenceAxis("DatumLine")` 会静默回落
    // 到 +Z 默认——真实轴线通常不在原点/不在 Z（如 freecad-7f1816e911 的
    // DatumLine 在 y=33.86、绕 X 转 90°，真值 bbox 94×49.9×94 vs 候选
    // 187×187×36）。
    const datum = datumAxisOf(ls.obj);
    if (datum) return datum;
  }
  return parseReferenceAxis(propStr(obj, name));
}

/**
 * Resolve a PartDesign/App datum line or plane into an axis + pivot.
 *
 * The axis column depends on the datum CLASS (FreeCAD 1.1 实证，探针
 * `scripts/_probe-datum-line.py` 打印 `Shape.Edges[0].Curve.Direction`)：
 *   - `App::Line` / `Part::Line`（含 Body 原点的 X_Axis/Y_Axis/Z_Axis）几何沿
 *     局部 **X**——原点 Y_Axis 存的就是把 X 旋到 Y 的 Placement；
 *   - `PartDesign::Line` 基准线沿局部 **Z**（7f1816e911 实测 dir=(0,±1,0)）；
 *   - 两类 Plane 的法向都是局部 Z。
 * 一刀切用局部 Z 会把原点轴指错方向（实测 7 件 bench 因此误判 revolve 贴轴）。
 * The object's `Placement` maps the local direction to world space; the pivot
 * is the Placement translation. Returns undefined for anything that is not a
 * datum line/plane (caller keeps its previous fallback).
 */
function datumAxisOf(name: string): { axis: [number, number, number]; at: [number, number, number] } | undefined {
  const obj = docContext?.find((o) => o.name === name);
  if (!obj || !/^(?:PartDesign|App|Part)::(Line|Plane)$/.test(obj.type)) return undefined;
  const pl = placementOf(obj);
  const m = quatToMatrix(pl.q);
  // App::Line/Part::Line 沿局部 X；PartDesign::Line 与所有 Plane 沿局部 Z。
  const col = obj.type.endsWith('::Line') && !obj.type.startsWith('PartDesign::') ? 0 : 2;
  const axis: [number, number, number] = [m[col]!, m[3 + col]!, m[6 + col]!];
  return { axis: normalize3(axis), at: pl.p };
}

/**
 * Sketch-local axis vectors for the H/V/N axis names (NOT the body X/Y/Z
 * axes). A revolve/groove/pattern referencing `V_Axis` means the sketch's
 * local vertical line — which, after the sketch's placement, points along an
 * arbitrary world direction. The corresponding body axes (X_Axis/Y_Axis/
 * Z_Axis) are returned by {@link parseReferenceAxis} as fixed world vectors.
 */
function sketchAxisLocal(sub: string): [number, number, number] | undefined {
  if (/V_Axis/i.test(sub)) return [0, 1, 0];
  if (/H_Axis/i.test(sub)) return [1, 0, 0];
  if (/N_Axis/i.test(sub)) return [0, 0, 1];
  return undefined;
}

/**
 * G3-2l：`ReferenceAxis` sub `"Axis"` → 草图的构造基准线（`Sketch.getAxis(0)`）。
 * FreeCAD 把草图构造几何暴露为 axis 列表（实测 AxisCount == 构造几何条数，
 * 顺序一致），只取**第一条直线构造**；非直线/无构造线一律 undefined（显式
 * 不可解）。方向与支点按草图 Placement 变换到世界系。
 *
 * GOTCHA（fixtures/library 078 Body011 实测）：支点是构造线**自身**的点经
 * Placement 变换，不是 Placement 原点——`Sketch.getAxis(i)` 返回 `Base.Axis`
 * （`Axis [Base=(-5,7.5,0), Direction=(10,0,0)]`，即带位置的构造线），旧实现
 * 用 `at=plc.p` 会让绕线旋转变成绕草图原点旋转：078 Body011 候选体积
 * 4.576326 vs 真值 0.072079（手工 `revolve(Sketch019,{axis:[1,0,0],
 * axisPoint:[-5,7.5,0]})` 逐位复现真值）。
 */
function resolveSketchAxisGeometry(sketchName: string): { axis: [number, number, number]; at: [number, number, number] } | undefined {
  const sketch = docContext?.find((o) => o.name === sketchName);
  if (!sketch || sketch.type !== 'Sketcher::SketchObject') return undefined;
  const parsed = parseSketchObject(sketch.properties.get('Geometry'), undefined, false);
  const line = parsed.geoms.find((g) => g.construction && g.kind === 'line'
    && Math.hypot(g.x2 - g.x1, g.y2 - g.y1) > 0);
  if (!line || line.kind !== 'line') return undefined;
  const plc = placementOf(sketch);
  const m = quatToMatrix(plc.q);
  const dx = line.x2 - line.x1, dy = line.y2 - line.y1;
  const len = Math.hypot(dx, dy);
  const local = [dx / len, dy / len, 0];
  const axis: [number, number, number] = [
    m[0]! * local[0]! + m[1]! * local[1]!,
    m[3]! * local[0]! + m[4]! * local[1]!,
    m[6]! * local[0]! + m[7]! * local[1]!,
  ];
  const mag = Math.hypot(...axis);
  if (mag <= 0) return undefined;
  // 轴支点 = 构造线起点（草图局部坐标）经 Placement 变换；绝不能用 plc.p。
  const at = applyPlacement(plc, [line.x1, line.y1, 0]);
  return { axis: [axis[0]! / mag, axis[1]! / mag, axis[2]! / mag], at };
}

/**
 * M9.1 — Pad/Pocket `Type` enumeration (App::PropertyEnumeration, stored as
 * the string enum label OR its integer index — both seen in the corpus).
 * FreeCAD sources: Pad.h / Pocket.h TypeEnum lists (differs between the two):
 *   Pad:    0=Length 1=UpToLast 2=UpToFirst 3=UpToFace 4=TwoLengths
 *   Pocket: 0=Length 1=ThroughAll 2=UpToFirst 3=UpToFace 4=TwoLengths
 * A missing Type property means Length (0) — the FreeCAD default.
 */
export type FeatureType =
  | 'Length' | 'ThroughAll' | 'UpToLast' | 'UpToFirst' | 'UpToFace' | 'TwoLengths' | 'unknown';

const PAD_TYPES: Record<string, FeatureType> = {
  '0': 'Length', '1': 'UpToLast', '2': 'UpToFirst', '3': 'UpToFace', '4': 'TwoLengths',
  Length: 'Length', UpToLast: 'UpToLast', UpToFirst: 'UpToFirst', UpToFace: 'UpToFace', TwoLengths: 'TwoLengths',
};
const POCKET_TYPES: Record<string, FeatureType> = {
  '0': 'Length', '1': 'ThroughAll', '2': 'UpToFirst', '3': 'UpToFace', '4': 'TwoLengths',
  Length: 'Length', ThroughAll: 'ThroughAll', UpToFirst: 'UpToFirst', UpToFace: 'UpToFace', TwoLengths: 'TwoLengths',
};

/**
 * Read the Pad/Pocket `Type` enumeration of an object (M9.1).
 *
 * @param obj - the FCStd Pad or Pocket object.
 * @param kind - which type-enum table to apply (Pad vs Pocket labels differ).
 * @returns the parsed feature type; 'Length' when Type is missing, 'unknown'
 *   when the stored label/index is not recognized.
 */
export function featureTypeOf(obj: FcstdObject, kind: 'pad' | 'pocket'): FeatureType {
  const el = obj.properties.get('Type')?.children[0];
  const raw = el?.attributes['value'];
  if (raw === undefined || raw === '') return 'Length';
  const table = kind === 'pad' ? PAD_TYPES : POCKET_TYPES;
  return table[raw] ?? 'unknown';
}

/**
 * `FeatureExtrude::SideType`（FC ≥1.1；XML 存 Integer 索引，枚举表实测
 * `["One side","Two sides","Symmetric"]`）。
 *
 * 语义（FC 1.1.4 **受控实测**：合成圆轮廓 Pad/Pocket，读 Shape.BoundBox）：
 *   One side   → [0, L]          单侧（旧 `Midplane=false`；Reversed 换向）
 *   Two sides  → [-L2, +L]       正向 Length、反向 Length2（**两者可不同**）
 *   Symmetric  → [-L/2, +L/2]    对称且 L 为全长（旧 `Midplane=true`），
 *                                Reversed / Direction 均为几何无操作
 * `Direction` 对 Two sides / Symmetric 无影响（实测 (0,0,±1) 结果一致）；
 * 只有 `Reversed` 会交换两条棱柱。Pocket 的 Length 指向材料内部，故同一
 * SideType 下 Pocket 的正负方向与 Pad 相反（见 sideReachPairSym 的 d）。
 *
 * GOTCHA（2026-12-20 bench 实测，fixtures/bench 共 101 处）：FC 1.1 保存时把
 * 已弃用的 `Midplane` 一律写成 false，真实语义只在 `SideType` 里——只读
 * `Midplane` 会把这 101 处全部当单侧，体积恰好差一半（如
 * freecad-0efef4e85c_reference_base：真值 ±20、候选 [0,20]）。
 * 同类第二缺陷：旧实现把 Two sides 当「两侧各 L」（即忽略 Length2），
 * L≠L2 时反向少伸 |L2−L|（如 freecad-1338adbf8b_reference Extrude8
 * L=1.5/L2=8.0：真值 z[-8,+1.5]、候选只做 ±1.5，worst 5%）。
 */
export type SideMode = 'one' | 'two' | 'symmetric';

const SIDE_TYPES: Record<string, SideMode> = {
  '0': 'one', '1': 'two', '2': 'symmetric',
  'One side': 'one', 'Two sides': 'two', Symmetric: 'symmetric',
};

/**
 * Read the Pad/Pocket extrusion side mode.
 *
 * @param obj - the FCStd Pad or Pocket object.
 * @returns 'one' | 'two' | 'symmetric'. Files without `SideType` (FC ≤1.0)
 *   fall back to the deprecated `Midplane` boolean (= Symmetric when true).
 */
export function sideModeOf(obj: FcstdObject): SideMode {
  const el = obj.properties.get('SideType')?.children[0];
  const raw = el?.attributes['value'];
  if (raw !== undefined && raw !== '') {
    const mapped = SIDE_TYPES[raw];
    if (mapped) return mapped;
  }
  return propBool(obj, 'Midplane') ? 'symmetric' : 'one';
}

/**
 * 非单侧模式的两条棱柱伸长量（相对草图法线 +n）。
 *
 * `d` 为基准方向符号：Pad = `reversed ? -1 : +1`；Pocket 的 Length 指向材料
 * 内部，故 d = `reversed ? +1 : -1`。FC 的两个棱柱恰为 `[0, d*L]` 与
 * `[0, -d*L2]`（受控实测，见 sideModeOf）：
 *   Two sides → (d*L, -d*L2)，L2 可与 L 不同；
 *   Symmetric → (+L/2, -L/2)，与 Reversed 无关。
 */
export function sideReachPair(
  len: number | undefined,
  len2: number | undefined,
  mode: SideMode,
  d: 1 | -1,
): { a: number; b: number } {
  if (mode === 'symmetric') {
    const half = (len ?? 0) / 2;
    return { a: half, b: -half };
  }
  const L = len ?? 0;
  const L2 = len2 ?? 0;
  return d > 0 ? { a: L, b: -L2 } : { a: -L, b: L2 };
}

/** 符号版 sideReachPair（C3：`expr` 存在时保持内联表达式，如 `(Params.L)/2`）。 */
export function sideReachPairSym(
  len: SymScalar | undefined,
  len2: SymScalar | undefined,
  mode: SideMode,
  d: 1 | -1,
): { a: SymScalar; b: SymScalar } {
  if (mode === 'symmetric') {
    const half = symDiv(len ?? { value: 0 }, 2);
    return { a: half, b: symNeg(half) };
  }
  const L = len ?? { value: 0 };
  const L2 = len2 ?? { value: 0 };
  return d > 0 ? { a: L, b: symNeg(L2) } : { a: symNeg(L), b: L2 };
}

/** 标量是否静态为 0（无表达式绑定）——用于跳过退化零长棱柱。 */
function scalarIsZero(s: SymScalar): boolean {
  return s.expr === undefined && s.value === 0;
}

/**
 * C3-D7 (2026-12-21, fixtures/bench)：`Two sides` 的 `Length2` 是**带符号**值，
 * L2 < 0 时真实跨度 [min(a,b), max(a,b)] 完全落在草图面**一侧**（FC 1.1.4 受控
 * 实测：Pocket norev L=55/L2=-10 → z∈[-55,-10]；Pad rev L=14/L2=-8 → [-14,-8]）。
 *
 * 旧发射把两条棱柱写成 `[0,a] ∪ [0,b]`——**恒含草图面**：同侧时多出一块贴面
 * 材料（Pocket 过切、Pad 多料）。而单次 `cad.extrude`（含 `backwardLength`）
 * 只能表达含 0 的区间，同侧跨度必须「厚度 T = hi−lo + 沿轴平移 lo」。
 *
 * 仅在两端点**静态同号且无表达式绑定**时判定（bench 8/8 处均为数字）；带参数
 * 表达式时返回 undefined，退回旧双棱柱口径（显式留痕，不猜符号）。
 *
 * @param pair - `sideReachPairSym` 的输出（a/b 为相对草图法线 +n 的带符号端点）。
 * @returns `{ lo, hi, thickness }`（均无 `expr`）或 undefined（异号 / 含表达式）。
 */
export function sameSideSpan(
  pair: { a: number | SymScalar; b: number | SymScalar },
): { lo: SymScalar; hi: SymScalar; thickness: SymScalar } | undefined {
  // 数字（edge-remap 的数值对）与 SymScalar（feature-translate 的符号对）共用。
  const a = typeof pair.a === 'number' ? pair.a : pair.a.expr !== undefined ? undefined : pair.a.value;
  const b = typeof pair.b === 'number' ? pair.b : pair.b.expr !== undefined ? undefined : pair.b.value;
  if (a === undefined || b === undefined) return undefined;
  if (!(a > 0 && b > 0) && !(a < 0 && b < 0)) return undefined;
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  return { lo: { value: lo }, hi: { value: hi }, thickness: { value: hi - lo } };
}

/**
 * 剖面草图的拉伸轴（与 codegen 的 `sketchCarriesFrame` 判定同源，见 codegen.ts
 * M8.3/C3-D2）：
 *   - frame carrier（A3 参数化 `cad.createSketch({plane})`）⇒ 轮廓面已在世界系，
 *     棱柱由 codegen 改写成世界法向 `n` 拉伸 ⇒ 偏移必须取世界向量 `n*lo`；
 *   - 其余（含 A5 `cad.profile` 回退）⇒ 棱柱建在草图局部系、之后由 M8.3 的
 *     `cad.place` 整体放置 ⇒ 偏移取局部 `[0,0,lo]`（与 `literals:[[0,0,len]]`
 *     同一约定）。
 *
 * 缺省（无 placements / 无 frameCarrierSketchNames）按局部系处理——与旧实现
 * 的 literal 口径一致，不会引入新的帧假设。
 */
function sketchExtrudeAxis(
  profile: string | undefined,
  docObjects: readonly FcstdObject[] | undefined,
  placements?: ReadonlyMap<string, Placement>,
  frameCarrierSketchNames?: ReadonlySet<string>,
): { carriesFrame: boolean; n: [number, number, number] } {
  const pl = profile ? placements?.get(profile) : undefined;
  const carriesFrame =
    profile !== undefined &&
    pl !== undefined &&
    !isIdentityPlacement(pl) &&
    frameCarrierSketchNames?.has(profile) === true;
  const sk = profile ? docObjects?.find((o) => o.name === profile) : undefined;
  const base = pl ?? (sk ? placementOf(sk) : undefined);
  return { carriesFrame, n: base ? planeBasis(base).n : [0, 0, 1] };
}

/**
 * Pocket 切削方向符号（与发射端共用的唯一口径）：默认沿 -草图法向，
 * Reversed 翻转；文件中显式 `Direction` 与草图法向平行时以它为准。
 * edge-remap 的重放棱柱端点必须用同一个符号，否则 Two sides / Symmetric
 * 双向棱柱的 forward/backward 会对调（重放域与运行期域错位）。
 */
export function pocketCutDirSignOf(
  obj: FcstdObject,
  sketch: FcstdObject | undefined,
  sketchPlacement?: Placement,
): 1 | -1 {
  const reversed = propBool(obj, 'Reversed');
  let cutDirSign: 1 | -1 = reversed ? 1 : -1;
  const pocketDir = propVecXYZ(obj, 'Direction');
  if (pocketDir && sketch) {
    const skPl = sketchPlacement ?? placementOf(sketch);
    const skM = quatToMatrix(skPl.q);
    const n: [number, number, number] = [skM[2]!, skM[5]!, skM[8]!];
    const dl = Math.hypot(pocketDir[0]!, pocketDir[1]!, pocketDir[2]!);
    const nl = Math.hypot(n[0]!, n[1]!, n[2]!);
    const dot = dl > 0 && nl > 0
      ? (pocketDir[0]! * n[0]! + pocketDir[1]! * n[1]! + pocketDir[2]! * n[2]!) / (dl * nl)
      : 0;
    if (Math.abs(Math.abs(dot) - 1) < 1e-5) {
      cutDirSign = ((dot > 0 ? 1 : -1) * (reversed ? -1 : 1)) as 1 | -1;
    }
  }
  return cutDirSign;
}

/**
 * G-BOX（2026-12-25，fixtures/qq `Gear Box` Body065）：两条**只在草图面相触**
 * 的拉伸棱柱经 `cad.union` 合成的刀具体有缺陷——Pocket077 切后残留近零厚度
 * 共面残膜（低层 0.76 mm³、bbox ymin 比真值低 34mm），且 union 缝使面数膨胀
 * （Pad066 10 vs FC 6）。faijs 单次双向 `cad.extrude(profile,{length,
 * backwardLength})` 生成跨 [-backward,+forward] 的**单体**（extrudeRangeKernel，
 * 输入面成为内部平面），无相触缝：Pad066 面数 10→6、体积逐位一致；Pocket076
 * 面数 20→16；Pocket077 面数 26→23。
 *
 * 仅两端点**静态异号**时可用（同侧走 sameSideSpan 的「厚度+平移」，带表达式
 * 保持符号发射）。返回 undefined 时调用方回落旧双棱柱口径。
 *
 * 哨兵量级（ThroughAll ±1e6）行程钳到 BIDIRECTIONAL_SENTINEL_CLAMP：内核对
 * 超深单向刀体在曲面目标上静默截断（1e5 半切、1e6 全无操作），钳深后仍
 * 贯穿零件且保留单体无接缝收益。
 *
 * 运行期与 edge-remap 重放共用此口径：两端异号时返回
 * `{forward > 0, backward > 0}`；表达式绑定（非数值）或同号/含零时返回
 * undefined（回落双棱柱）。
 */
export function bidirectionalReach(pair: { a: number | SymScalar; b: number | SymScalar }): { forward: number; backward: number } | undefined {
  const a = typeof pair.a === 'number' ? pair.a : pair.a.expr !== undefined ? undefined : pair.a.value;
  const b = typeof pair.b === 'number' ? pair.b : pair.b.expr !== undefined ? undefined : pair.b.value;
  if (a === undefined || b === undefined) return undefined;
  if (!(a > 0 && b < 0) && !(a < 0 && b > 0)) return undefined;
  const clampSentinel = (v: number) =>
    Math.abs(v) >= SENTINEL_MAGNITUDE ? Math.sign(v) * BIDIRECTIONAL_SENTINEL_CLAMP : v;
  return { forward: clampSentinel(Math.max(a, b)), backward: -clampSentinel(Math.min(a, b)) };
}

export function bidirectionalPairExtrude(
  out: string,
  obj: FcstdObject,
  profileVar: string,
  pair: { a: SymScalar; b: SymScalar },
  axis?: { carriesFrame: boolean; n: [number, number, number] },
): CadCall | undefined {
  const reach = bidirectionalReach(pair);
  if (!reach) return undefined;
  const params: Record<string, unknown> = {
    length: reach.forward,
    backwardLength: reach.backward,
  };
  // frame carrier 的轮廓面已在世界系：params 形态不会被 codegen M8.3 改写，
  // 必须自带世界法向（否则内核缺省 +Z 拉出轮廓平面）。局部系保持缺省 +Z，
  // 与旧 literals [[0,0,len]] 同一约定（随后由特征 Placement 整体定向）。
  if (axis?.carriesFrame) params.normal = axis.n;
  return { out, op: 'cad.extrude', source: obj.name, inputs: [profileVar], params };
}

/** C3-D7 同侧偏移的世界/局部位置向量。 */
function sameSideOffset(
  span: { lo: SymScalar },
  axis: { carriesFrame: boolean; n: [number, number, number] },
): [number, number, number] {
  const lo = span.lo.value;
  // 与 codegen 一致：把 -0 归一成 0，避免 `position: [-0,0,0]` 之类的噪声。
  if (!axis.carriesFrame) return [0, 0, Object.is(lo, -0) ? 0 : lo];
  return axis.n.map((x) => (Object.is(x * lo, -0) ? 0 : x * lo)) as [number, number, number];
}

/** Read an App::PropertyVector (`value="x y z"`) as a Vec3. */
function propVec(obj: FcstdObject, name: string): [number, number, number] | undefined {
  const raw = propStr(obj, name);
  if (!raw) return undefined;
  const parts = raw.trim().split(/\s+/).map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return undefined;
  return [parts[0]!, parts[1]!, parts[2]!];
}

/**
 * Read an App::PropertyVector serialized as a `<PropertyVector valueX= valueY=
 * valueZ=/>` child element (P5: Part::Mirroring Base/Normal use this form —
 * GOTCHA: propVec expects `value="x y z"`, a DIFFERENT serialization).
 */
function propVecXYZ(obj: FcstdObject, name: string): [number, number, number] | undefined {
  const a = obj.properties.get(name)?.children[0]?.attributes;
  if (!a) return undefined;
  const x = Number(a['valueX']), y = Number(a['valueY']), z = Number(a['valueZ']);
  if (![x, y, z].every(Number.isFinite)) return undefined;
  return [x, y, z];
}

/** Normalize a Vec3 to unit length (zero-safe: returns input if |v| = 0). */
function normalize3(v: [number, number, number]): [number, number, number] {
  const mag = Math.hypot(v[0], v[1], v[2]);
  if (mag <= 0) return v;
  return [v[0] / mag, v[1] / mag, v[2] / mag];
}

/**
 * One entry of an `App::PropertyLinkSub` / `App::PropertyLinkSubList` with its
 * optional TNaming `shadow` preserved. `shadow` is the persistent ElementMap
 * evidence (`;#... .Face1`) that S0 reads offline; callers that only need the
 * legacy `{ obj, subs }` view use `propLinkSub`.
 */
export interface LinkSubEntry {
  obj: string;
  sub?: string;
  shadow?: string;
  /** Serialized container that produced this entry. */
  container: 'LinkSub' | 'LinkSubList';
}

function linkSubEntriesOf(el: FcstdProperty, container: 'LinkSub' | 'LinkSubList'): LinkSubEntry[] {
  const target = el.attributes['value'] ?? el.attributes['obj'];
  if (target && target.length > 0) {
    const out: LinkSubEntry[] = [];
    for (const child of el.children) {
      const sub = child.attributes['value'] ?? child.attributes['sub'];
      if (sub !== undefined || child.attributes['shadow'] !== undefined) {
        out.push({
          obj: target,
          ...(sub !== undefined ? { sub } : {}),
          ...(child.attributes['shadow'] !== undefined
            ? { shadow: child.attributes['shadow'] }
            : {}),
          container,
        });
      }
    }
    if (out.length > 0) return out;
    // `<Link value="X">`（App::PropertyLink）或没有任何 <Sub> 的 `<LinkSub value="X">`：
    // 仍是单目标整对象引用，不能返回空数组（S0 曾因此让 propLinkSub 丢失 Link 目标）。
    const sub = el.attributes['sub'];
    return [{
      obj: target,
      ...(sub !== undefined ? { sub } : {}),
      ...(el.attributes['shadow'] !== undefined ? { shadow: el.attributes['shadow'] } : {}),
      container,
    }];
  }
  const out: LinkSubEntry[] = [];
  for (const link of el.children) {
    if (link.tagName !== 'Link' && link.tagName !== 'LinkSub'
      && link.tagName !== 'XLink' && link.tagName !== 'XLinkSub') continue;
    // S2：SubShapeBinder 的 App::PropertyXLinkSubList 用 `name` 指目标
    // （<XLink name="Body" sub="Pad005.Edge9"/> 或带 <Sub value=...> 子节点）。
    const linkTarget = link.attributes['value'] ?? link.attributes['obj'] ?? link.attributes['name'];
    if (!linkTarget || linkTarget.length === 0) continue;
    // `<Link obj="X" sub="Y" shadow="..."/>` or nested `<Sub>` children.
    const nested = link.children.filter((c) => c.tagName === 'Sub' || c.tagName === 'Link');
    if (nested.length > 0 && link.attributes['sub'] === undefined) {
      for (const c of nested) {
        const sub = c.attributes['value'] ?? c.attributes['sub'];
        if (sub !== undefined || c.attributes['shadow'] !== undefined) {
          out.push({
            obj: linkTarget,
            ...(sub !== undefined ? { sub } : {}),
            ...(c.attributes['shadow'] !== undefined ? { shadow: c.attributes['shadow'] } : {}),
            container: 'LinkSubList',
          });
        }
      }
      continue;
    }
    const sub = link.attributes['sub'];
    out.push({
      obj: linkTarget,
      ...(sub !== undefined ? { sub } : {}),
      ...(link.attributes['shadow'] !== undefined ? { shadow: link.attributes['shadow'] } : {}),
      container: 'LinkSubList',
    });
  }
  return out;
}

/**
 * Read all entries of an `App::PropertyLinkSub` / `App::PropertyLinkSubList`,
 * keeping every link and its `shadow` attribute. S0 uses this read-only view to
 * correlate `<Sub shadow>` values with `Shape.Map.txt` Evidence; it does not
 * alter conversion behavior.
 */
export function propLinkSubEntries(obj: FcstdObject, name: string): LinkSubEntry[] | undefined {
  const el = obj.properties.get(name)?.children[0];
  if (!el) return undefined;
  const container: 'LinkSub' | 'LinkSubList' = el.tagName === 'LinkSubList' ? 'LinkSubList' : 'LinkSub';
  const entries = linkSubEntriesOf(el, container);
  return entries.length > 0 ? entries : undefined;
}

/**
 * Read an `App::PropertyLinkSub` / `App::PropertyLinkSubList`: the target object
 * name plus its sub-element names. FreeCAD serializes a single link as
 * `<LinkSub value="Pad001" count="2"><Sub value="Edge17"/><Sub value="Edge18"/></LinkSub>`,
 * while a list (e.g. Sketch.Support in FreeCAD 1.1 - Winch Roll-Vertical) is
 * `<LinkSubList count="1"><Link obj="Pad" sub="Face3"/></LinkSubList>`.
 */
function propLinkSub(obj: FcstdObject, name: string): { obj: string; subs: string[] } | undefined {
  const entries = propLinkSubEntries(obj, name);
  if (!entries || entries.length === 0) return undefined;
  const first = entries[0]!;
  // Preserve the historical LinkSubList behavior: only the first `<Link>`
  // entry was returned; LinkSub keeps every `<Sub>` under its one target.
  const relevant =
    first.container === 'LinkSub' ? entries : entries.filter((e) => e.obj === first.obj).slice(0, 1);
  const subs: string[] = [];
  for (const e of relevant) {
    if (e.sub) subs.push(e.sub);
  }
  return { obj: first.obj, subs };
}

/**
 * Parse FreeCAD edge sub-element names (`Edge17`) into 1-based ordinals.
 * Returns undefined when any entry is not an `EdgeN` reference (a Face/Vertex
 * selection cannot be expressed as a faijs `EdgeTopoRef`).
 */
function parseEdgeSubs(subs: readonly string[]): number[] | undefined {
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
 * Parse a FreeCAD face sub-element name (`Face3`) into a 1-based ordinal.
 * Returns undefined when the selection is not a plain `FaceN` reference (e.g. a
 * TNaming-modified name `"Face__20f_..."`, an `Edge*`/`Vertex*` selection, or a
 * multi-face set) so the caller can bake with an explicit reason instead of
 * guessing. The ordinal is consumed by `cad.faces(base).nth(n - 1)`, whose face
 * enumeration order is calibrated to match FreeCAD's `FaceN` (plan §4.3-C2 / R-A).
 */
function parseFaceSub(subs: readonly string[]): number | undefined {
  if (subs.length !== 1) return undefined;
  const m = /^Face(\d+)$/.exec(subs[0]!);
  if (!m) return undefined;
  const n = Number(m[1]);
  return Number.isInteger(n) && n >= 1 ? n : undefined;
}

/**
 * Build the `openFaces` argument for a shell call: one
 * `cad.faces(base).nth(N - 1)` topological reference per FreeCAD face ordinal.
 * Retargetable: codegen may re-anchor both the shell input and the references
 * at the accumulated Body chain head.
 */
function faceEntityArgs(baseVar: string, ordinals: readonly number[]): TopoRefExpr[] {
  return ordinals.map((n) => topoRef('face', baseVar, n, true));
}

/** Parse every `FaceN` sub-element name into 1-based ordinals (all-or-nothing). */
function parseFaceSubs(subs: readonly string[]): number[] | undefined {
  const out: number[] = [];
  for (const s of subs) {
    const m = /^Face(\d+)$/.exec(s);
    if (!m) return undefined;
    const n = Number(m[1]);
    if (!Number.isInteger(n) || n < 1) return undefined;
    out.push(n);
  }
  return out.length > 0 ? out : undefined;
}

/**
 * Remapped fallback edge references: `cad.edges(base).nth(N - 1)`.
 * Retargetable: codegen re-anchors the input and references at the Body chain head.
 */
function edgeEntityArgs(baseVar: string, ordinals: readonly number[]): TopoRefExpr[] {
  return ordinals.map((n) => topoRef('edge', baseVar, n, true));
}

/**
 * P0/P1（2026-12-29 plans/2026-12-29-p1-5-surface-filling-blockers.md §2.3）：
 * FreeCAD `EdgeN` 同序号选边——仅当 baseVar **静态证明**是「直接 import_brep 该
 * 目标自身保存态 .brp 字节、且未被 cad.place 包装」的直接导入变量时使用
 * （或参数化全序列签名见证 ok）。序号权威 = 同一份 BREP 字节在内核里的 TopExp
 * 枚举序（FreeCAD 与 faijs 同核），不存在重建链/变换引入的漂移；结果对错仍由
 * 转换期等价门裁决，失败即冻结 L3′。锚定保存态基体，retargetable=false。
 */
function anchoredEdgeEntityArgs(baseVar: string, ordinals: readonly number[]): TopoRefExpr[] {
  return ordinals.map((n) => topoRef('edge', baseVar, n, false));
}

/**
 * Parse a PartDesign ReferenceAxis reference into a 3D axis + pivot point.
 *
 * FreeCAD stores this as an `App::PropertyLinkSub` string that either names a
 * standard body axis (`V_Axis` / `H_Axis` / `N_Axis`, or the generic `Axis`
 * that PartDesign revolves around = +Z) or an edge/vertex of another feature.
 * Edge/vertex axes require resolving referenced geometry, which the port does
 * not yet do (explicit downgrade, no silent loss).
 *
 * @param ref - the ReferenceAxis (or Direction) LinkSub string, may be undefined.
 * @returns a unit axis and pivot point, or undefined when the reference names
 *   edge/vertex geometry (unsupported).
 */
export function parseReferenceAxis(ref: string | undefined): { axis: [number, number, number]; at: [number, number, number] } | undefined {
  const at: [number, number, number] = [0, 0, 0];
  if (!ref) return { axis: [0, 0, 1], at };
  if (/Edge|Vertex/i.test(ref)) return undefined; // geometry-referenced axis: unsupported
  // Standard body axes. PartDesign LinearPattern stores Direction as a LinkSub
  // naming X_Axis/Y_Axis/Z_Axis; older ReferenceAxis uses V_Axis/H_Axis/N_Axis.
  if (/X_Axis|H_Axis/i.test(ref)) return { axis: [1, 0, 0], at };
  if (/Y_Axis/i.test(ref)) return { axis: [0, 1, 0], at };
  if (/Z_Axis/i.test(ref)) return { axis: [0, 0, 1], at };
  // R-8 (2026-10-09): V_Axis is the sketch's vertical (local Y) axis, NOT +Z.
  // The prior V_Axis→+Z merge with Z_Axis was a legacy error (see §14.y). The
  // correct sketch-local convention (H=+X, V=+Y, N=+Z) is already used inline
  // by the MirrorPlane path at the bottom of this file; this table now matches.
  if (/V_Axis/i.test(ref)) return { axis: [0, 1, 0], at };
  // N_Axis is the sketch's normal (local Z) axis — was wrongly mapped to +X.
  if (/N_Axis/i.test(ref)) return { axis: [0, 0, 1], at };
  // The generic "Axis" or anything else defaults to +Z (sketch normal)
  return { axis: [0, 0, 1], at };
}

/**
 * Resolve a `EdgeN` ReferenceAxis against the linked sketch's geometry list.
 *
 * W1 (2026-09-27, Mannequin_mp corpus): Revolution037/Groove029 reference
 * `Sketch069` + `Edge3` — the axis is a sketch edge (a horizontal construction
 * line), which FreeCAD places at the sketch's in-plane coordinates. The axis
 * must be read from the sketch's `Geometry` property (1-based EdgeN order)
 * and transformed by the sketch's Placement into body coordinates.
 *
 * Only straight line segments resolve (the only edge kind the corpus uses as
 * a revolve axis); arcs/other kinds return undefined (explicit unsupported,
 * no silent fallback).
 *
 * GOTCHA（2026-12-21）：支点是边**起点**经 Placement 变换，不是 Placement
 * 原点——FreeCAD 的 EdgeN 轴同样带位置（草图平面内坐标）。旧实现 `at=plc.p`
 * 只在草图 Placement 平移为 0 时侥幸正确。
 *
 * @param sketchName - the linked sketch object name.
 * @param edgeOrdinal - 1-based edge ordinal from the `<Sub value="EdgeN"/>`.
 * @returns unit axis (sketch Placement applied) + axis base point, or
 *   undefined when the sketch/edge cannot be resolved.
 */
function resolveSketchEdgeAxis(sketchName: string, edgeOrdinal: number): { axis: [number, number, number]; at: [number, number, number] } | undefined {
  const sketch = docContext?.find((o) => o.name === sketchName);
  if (!sketch || sketch.type !== 'Sketcher::SketchObject') return undefined;
  const geomProp = sketch.properties.get('Geometry');
  const list = geomProp?.children[0];
  if (!list) return undefined;
  const edges = list.children.filter((c) => c.tagName === 'Geometry');
  const edge = edges[edgeOrdinal - 1]; // EdgeN is 1-based
  if (!edge) return undefined;
  const line = edge.children.find((c) => c.tagName === 'LineSegment');
  if (!line) return undefined; // arc/other edge as axis: unsupported
  const a = line.attributes;
  const sx = Number(a['StartX']), sy = Number(a['StartY']);
  const ex = Number(a['EndX']), ey = Number(a['EndY']);
  if (![sx, sy, ex, ey].every(Number.isFinite)) return undefined;
  const dx = ex - sx, dy = ey - sy;
  const len = Math.hypot(dx, dy);
  if (len <= 0) return undefined;
  // Sketch-local direction → body coordinates via the sketch Placement
  // (sketches here carry identity or simple placements; rotate the 2D
  // direction by the placement quaternion, then normalize).
  const plc = placementOf(sketch);
  const m = quatToMatrix(plc.q);
  const local = [dx / len, dy / len, 0];
  const axis: [number, number, number] = [
    m[0]! * local[0]! + m[1]! * local[1]!,
    m[3]! * local[0]! + m[4]! * local[1]!,
    m[6]! * local[0]! + m[7]! * local[1]!,
  ];
  const mag = Math.hypot(...axis);
  if (mag <= 0) return undefined;
  const at = applyPlacement(plc, [sx, sy, 0]);
  return { axis: [axis[0]! / mag, axis[1]! / mag, axis[2]! / mag], at };
}

/**
 * Resolve a Pad/Pocket profile link. Modern files use `Profile`; files saved
 * by FreeCAD ≤ 0.19 store the sketch directly under `Sketch` (observed in
 * PadTest.fcstd, ProgramVersion 0.14/0.17 era).
 */
function profileLink(obj: FcstdObject): string | undefined {
  return propLink(obj, 'Profile') ?? propLink(obj, 'Sketch');
}

/**
 * E6b — a PartDesign::Body's feature-member names, checked LOCALLY (this
 * module cannot import `bodyFeatureNames` from codegen.ts: codegen already
 * imports `translateObject` from here, and the reverse edge would be a
 * cycle). Same extraction: `Model` (FreeCAD 0.19+) first, legacy `Group`
 * fallback.
 */
function bodyMemberNames(obj: FcstdObject): string[] {
  for (const prop of ['Model', 'Group']) {
    const list = obj.properties.get(prop)?.children[0];
    if (!list) continue;
    const names: string[] = [];
    for (const link of list.children) {
      const v = link.attributes['value'];
      if (v) names.push(v);
    }
    if (names.length > 0) return names;
  }
  return [];
}

/** E6b (support-chain root mirroring) — verdict for a Body-less Pad's sketch-support fusion. */
type PadSupportFusion =
  | { kind: 'fuse'; supportVar: string }
  | { kind: 'standalone' }
  | { kind: 'bake'; reason: string };

/**
 * E6b (support-chain root mirroring) — resolve a Body-less Pad's fusion base
 * from its profile sketch's `Support` link (`App::PropertyLinkSub` —
 * `<LinkSub value="…">`, invisible to truth's `<Link value=…>` ref extraction).
 *
 * FreeCAD fuses a Body-less Pad's extrusion onto the prior PartDesign feature
 * the sketch is attached to (probe, Dir_F: `common(Pocket, Pad001)` equals
 * Pocket's full volume — the pad GROWS the support, it is not a standalone
 * prism). Without the fusion every downstream invariant diverges.
 *
 * Verdicts (all static, convert-time):
 * - `fuse` — emit `<out>__ext = cad.extrude(profile, …)` +
 *   `<out> = cad.union(<supportVar>, <out>__ext)`.
 * - `standalone` — no fusion is semantically warranted: no Support link, the
 *   support is a datum/origin plane or a non-PartDesign object, the Pad is a
 *   PartDesign::Body member (Body chains fuse through the M9.4 chain
 *   discipline, never via Support), or the sketch's frame makes the union
 *   frame-unsafe (see below). The legacy standalone extrusion is exact.
 * - `bake` — the support IS a prior PartDesign solid feature but carries no
 *   translated variable; emitting a standalone prism would ship knowingly
 *   wrong geometry, so the feature bakes explicitly instead.
 *
 * Frame safety: the fused union consumes the support's WORLD-frame var, so
 * the extrusion must land in world frame too. A frame-carried sketch emission
 * (A3/A5 — codegen `frameCarriers`) already does; an identity sketch
 * placement needs no frame at all. Any other combo would let codegen's M8.3
 * `cad.place` fire on the POST-union var and double-place the support —
 * refuse the fusion there (standalone, pre-existing behavior).
 */
/**
 * 附着基面判据（`padSupportFusion` / Pocket 的 `supportBaseVar` 共用）。
 *
 * 判据是「目标**承载实体材料**」，不是「目标是 PartDesign 特征」：
 * - non-modeling（datum / 容器 / 图纸 / FEM）一律排除——附着参照，不承载材料；
 * - `PartDesign::*` 实体特征（非 Body）恒为基面；
 * - 其余类型看保存态 `Shape`/`SubShape` `.brp` 成员（`shapeBrpFile`）——有实体
 *   成员即承载材料（`Part::Cut` / `Part::Fuse` / `Part::Feature` …）。
 *
 * 020（FreeCAD 0.14 Body-less）实证：`Sketch012.Support` 指向 `Part::Cut`（Part
 * 工作台布尔实体）。旧口径只认 `PartDesign::*` ⇒ 判 standalone ⇒ 只发裸 extrude
 * （体积 2.8274 = π·3²·0.1）；而真值 `Pad002001003003.Shape` = Cut(32792.7232) ∪
 * plate(2.8275) = 32795.5507——整块基座被丢掉。放宽到「带 Shape 成员」后 fuse 分支
 * 命中，与真值一致。
 */
function isSolidSupportTarget(target: FcstdObject): boolean {
  if (isNonModelingType(target.type)) return false;
  if (target.type.startsWith('PartDesign::')) return target.type !== 'PartDesign::Body';
  return shapeBrpFile(target) !== undefined;
}

function padSupportFusion(
  pad: FcstdObject,
  profile: string | undefined,
  docObjects: readonly FcstdObject[] | undefined,
  inputVar: (depName: string) => string | undefined,
  frameCarrierSketchNames?: ReadonlySet<string>,
): PadSupportFusion {
  if (!profile || !docObjects) return { kind: 'standalone' };
  // Body members fuse through the Body chain (M9.4), never via Support.
  for (const o of docObjects) {
    if (o.type !== 'PartDesign::Body') continue;
    if (bodyMemberNames(o).includes(pad.name)) return { kind: 'standalone' };
  }
  const sketch = docObjects.find((o) => o.name === profile);
  if (!sketch) return { kind: 'standalone' };
  const support = propLinkSub(sketch, 'Support') ?? propLinkSub(sketch, 'AttachmentSupport');
  if (!support) return { kind: 'standalone' };
  const target = docObjects.find((o) => o.name === support.obj);
  if (!target) return { kind: 'standalone' };
  // Only a prior SOLID feature is a fusion base. Datum planes / origin planes /
  // sketches are attachment-only (see isSolidSupportTarget).
  if (!isSolidSupportTarget(target)) return { kind: 'standalone' };
  const pl = placementOf(sketch);
  if (!isIdentityPlacement(pl) && !(frameCarrierSketchNames?.has(sketch.name) ?? false)) {
    return { kind: 'standalone' };
  }
  const supportVar = inputVar(support.obj);
  if (!supportVar) return { kind: 'bake', reason: 'pad-support-base-untranslated' };
  return { kind: 'fuse', supportVar };
}

/**
 * G6-2c (2026-10-06, Mannequin_mp family, 9 revolve CONSTRUCTION_FAILED):
 * static convert-time check — does the revolve PROFILE touch the rotation
 * axis? A profile segment lying ON the axis (e.g. the closing line of a
 * half-disc profile at x = -1.01e-14, rotationally coincident with x = 0)
 * makes the kernel's face construction fail (`CONSTRUCTION_FAILED`) at run
 * time. FreeCAD accepts this shape (OCC rotates the degenerate strip into a
 * seam); the faijs kernel does not. The verdict must be made HERE, not at
 * run time (iron rule): profile-touches-axis ⇒ explicit gap, no emission.
 *
 * Detection works in SKETCH-LOCAL 2D: a standard body axis (X/Y/Z via
 * parseReferenceAxis) maps to the sketch plane's horizontal/vertical/normal
 * direction, so the axis line in sketch coordinates is x=0 (V_Axis → body Z),
 * y=0 (H_Axis → body X), or degenerate (Z_Axis → sketch normal, profile
 * cannot touch it from within the plane). Edge axes (resolveSketchEdgeAxis)
 * return the body-space line; intersect it with the sketch plane and map
 * back — for the corpus the axis always passes through the sketch origin,
 * so the in-plane axis line through `at` is used via its 2D projection.
 * Anything unresolvable returns false (do not gap what we cannot judge).
 */
function profileTouchesRevolveAxis(
  profileName: string,
  axisInfo: { axis: [number, number, number]; at: [number, number, number] },
): boolean {
  const sketch = docContext?.find((o) => o.name === profileName);
  if (!sketch || sketch.type !== 'Sketcher::SketchObject') return false;
  const geomProp = sketch.properties.get('Geometry');
  const list = geomProp?.children[0];
  if (!list) return false;
  const edges = list.children.filter((c) => c.tagName === 'Geometry');
  if (edges.length === 0) return false;

  // The axis line, in SKETCH-LOCAL 2D. Standard body axes are the sketch's
  // own H/V axes (PartDesign revolves profiles around the sketch's axes);
  // any geometric axis (`at` + direction) is mapped into sketch-local space
  // by the INVERSE placement and projected onto the sketch plane.
  const plc = placementOf(sketch);
  const m = quatToMatrix(plc.q);
  // world direction → local direction (transpose of rotation matrix)
  const dLocal: [number, number, number] = [
    m[0]! * axisInfo.axis[0]! + m[3]! * axisInfo.axis[1]! + m[6]! * axisInfo.axis[2]!,
    m[1]! * axisInfo.axis[0]! + m[4]! * axisInfo.axis[1]! + m[7]! * axisInfo.axis[2]!,
    m[2]! * axisInfo.axis[0]! + m[5]! * axisInfo.axis[1]! + m[8]! * axisInfo.axis[2]!,
  ];
  // world point → local point
  const rel: [number, number, number] = [
    axisInfo.at[0]! - plc.p[0]!,
    axisInfo.at[1]! - plc.p[1]!,
    axisInfo.at[2]! - plc.p[2]!,
  ];
  const pLocal: [number, number, number] = [
    m[0]! * rel[0]! + m[3]! * rel[1]! + m[6]! * rel[2]!,
    m[1]! * rel[0]! + m[4]! * rel[1]! + m[7]! * rel[2]!,
    m[2]! * rel[0]! + m[5]! * rel[1]! + m[8]! * rel[2]!,
  ];
  // Touch rule, narrowed by evidence (2026-10-06 full-suite run): ONLY the
  // normal-axis interior crossing is a proven kernel failure (Mannequin
  // Sketch063). The in-plane cases are PROVEN SAFE by taperedballnose — its
  // profile carries a segment lying exactly ON V_Axis (x = -3e-13, y 0..63.5)
  // and has always translated + executed fine — so an in-plane axis never
  // gaps here (do not gap what the corpus proves works).
  const isNormalAxis = Math.abs(dLocal[2]!) > 0.999;
  if (!isNormalAxis) return false;
  // axis ≈ sketch normal: it pierces the sketch plane at one point P. A
  // segment passing through P as an INTERIOR point straddles the axis ⇒
  // invalid. A segment merely ENDING on P stays on one side (OCC
  // seam-handles it, observed working: Mannequin Sketch061) ⇒ allowed.
  const segHitsPointInterior = (ax: number, ay: number, bx: number, by: number): boolean => {
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    if (len2 <= 0) return false;
    const t = ((pLocal[0]! - ax) * dx + (pLocal[1]! - ay) * dy) / len2;
    if (t <= 1e-9 || t >= 1 - 1e-9) return false; // endpoint touch is allowed
    const px = ax + t * dx, py = ay + t * dy;
    return Math.hypot(px - pLocal[0]!, py - pLocal[1]!) <= 1e-9;
  };

  for (const e of edges) {
    const line = e.children.find((c) => c.tagName === 'LineSegment');
    if (line) {
      const a = line.attributes;
      const sx = Number(a['StartX']), sy = Number(a['StartY']);
      const ex = Number(a['EndX']), ey = Number(a['EndY']);
      if (![sx, sy, ex, ey].every(Number.isFinite)) continue;
      // axis ≈ normal: interior crossing of the piercing point ⇒ invalid
      // (in-plane axes never reach here — proven safe, see comment above)
      if (segHitsPointInterior(sx, sy, ex, ey)) return true;
      continue;
    }
    const arc = e.children.find((c) => c.tagName === 'Arc');
    if (arc) {
      const a = arc.attributes;
      const cx = Number(a['CenterX']), cy = Number(a['CenterY']);
      const r = Number(a['Radius']);
      if (![cx, cy, r].every(Number.isFinite)) continue;
      // Arc touch: the axis piercing point lies ON the arc circle
      // (|centerDist − r| ≈ 0). Crossing interiors are handled above.
      const d = Math.hypot(cx - pLocal[0]!, cy - pLocal[1]!);
      if (Math.abs(d - r) <= 1e-9) return true;
    }
  }
  return false;
}

/**
 * Placement position (translation) of an object.
 *
 * @param obj - the FCStd object to read.
 * @returns the (Px, Py, Pz) translation from its Placement, or (0,0,0) when absent.
 */
export function placementPos(obj: FcstdObject): [number, number, number] {
  // Property → <PropertyPlacement Px=... Py=... Pz=.../>
  const pp = obj.properties.get('Placement')?.children[0];
  if (!pp) return [0, 0, 0];
  return [
    Number(pp.attributes['Px'] ?? 0),
    Number(pp.attributes['Py'] ?? 0),
    Number(pp.attributes['Pz'] ?? 0),
  ];
}

/**
 * A frozen `.brp` shape delivered through the container's `assets/` becomes an
 * addressable Shape via `cad.import_brep` — the **platform** BREP-asset import
 * op (`api/import-brep.ts`), which reads through the host asset resolver and
 * returns a BREP-backed Shape the rest of the chain can consume.
 *
 * GOTCHA (2026-09-21, found while verifying ArchDetail): the shape-asset rounds
 * used to emit a made-up `cad.import_shape`, which is **not** in the cad
 * namespace. 42 of the 50 corpus products therefore parsed clean but could not
 * RUN — `cliCheck` validates syntax and script-local references, never the
 * callee's existence, so only a real `run --mode brep` exposes this.
 *
 * Contract details:
 * - asset: the asset file name WITHOUT extension — that is the key rule of the
 *   documented directory mode of `FsAssetResolver` (`key = basename(file)`),
 *   which is how a container's `assets/` directory is exposed.
 *
 * C6 (non-solid first-class): `cad.import_brep` always imports with
 * `allowNonSolid` (wire/face/shell are first-class). There is no `format`
 * hint — the op goes straight to `loadBrep` on the OCCT kernel, which needs
 * no format detection. Booleans / up-to targets that require a solid still
 * fail at the **use site**, never at the import site.
 *
 * @param obj - the FCStd object whose frozen shape is being imported.
 * @param assetFile - the `.brp` member name recorded on the object's Shape/SubShape property.
 * @returns the `cad.import_brep` call binding `obj.name` to the imported geometry.
 */
function shapeAssetCall(obj: FcstdObject, assetFile: string): CadCall {
  const asset = assetFile.replace(/^.*[/\\]/, '').replace(/\.brp$/i, '');
  // P1-A (2026-12-20): a frozen `.brp` import is a self-contained emission,
  // but the DOCUMENT graph may still treat this object as a boolean/feature
  // consumer of other loose shapes (Tapa `Pad -> Common`, DN15's Thickness /
  // Connect chain). Those upstreams are code-unconsumed here, so the flat root
  // sweep in codegen.ts compounded every intermediate too. Carry the same
  // bookkeeping-only `docConsumes` the rebuild path does (P2-R3) so lower()'s
  // root filter sees the truth's InList consumption.
  const consumes: string[] = [];
  for (const prop of obj.properties.values()) collectLinkValues(prop, consumes);
  const call: CadCall = {
    out: obj.name, op: 'cad.import_brep', source: obj.name, inputs: [],
    params: { asset },
  };
  if (consumes.length > 0) call.docConsumes = [...new Set(consumes)].filter((n) => n !== obj.name);
  return call;
}

/**
 * G3-2i（2026-12-21，fixtures/library）：dressup / 依赖缺失等无法参数化重放时，
 * 若该特征自身的冻结 `.Shape` 可用，则以 `cad.import_brep` 忠实发射——不赌运行期
 * 拓扑引用序号、不静默降级为 gap。仅允许在调用点已经判定参数化路径不可行后使用
 * （成功路径仍走原参数化分支）。
 *
 * 与 G3-2h 同族：G3-2h 只覆盖「Base 本身是 dressup」的链式情形；本兜底覆盖
 * edge-lineage 失败 / missing-base / UseAllEdges / 非法半径尺寸等一切
 * 已判定的不可重放理由。返回 baked 时 reason 保持调用方给出的诚实原因。
 */
function frozenShapeFallback(
  obj: FcstdObject,
  shapeCarriers: ReadonlySet<string> | undefined,
  reason: string,
): { kind: 'translated'; calls: CadCall[]; reason: string } | { kind: 'baked'; reason: string } {
  if (shapeCarriers?.has(obj.name)) {
    return {
      kind: 'translated',
      calls: [shapeAssetCall(obj, shapeBrpFile(obj) ?? `${obj.name}.Shape.brp`)],
      reason: `shape-asset: ${reason} fallback`,
    };
  }
  return { kind: 'baked', reason };
}

/**
 * S3: render a dressup adjudicator fallback verdict with the legacy fallback
 * shapes (shape-asset import when a carrier exists, baked otherwise).
 */
function dressupFallbackResult(
  obj: FcstdObject,
  shapeCarriers: ReadonlySet<string> | undefined,
  verdict: Extract<DressupEdgeVerdict, { kind: 'fallback-l3' }>,
  kind: 'fillet' | 'chamfer',
): { kind: 'translated'; calls: CadCall[]; reason: string } | { kind: 'baked'; reason: string } {
  if (verdict.style === 'chained-dressup') {
    if (shapeCarriers?.has(obj.name)) {
      return {
        kind: 'translated',
        calls: [shapeAssetCall(obj, shapeBrpFile(obj) ?? `${obj.name}.Shape.brp`)],
        reason: 'shape-asset: chained-dressup fallback',
      };
    }
    return { kind: 'baked', reason: verdict.bakedReason ?? verdict.reason };
  }
  if (verdict.style === 'non-edge-sub') {
    if (shapeCarriers?.has(obj.name)) {
      return {
        kind: 'translated',
        calls: [shapeAssetCall(obj, shapeBrpFile(obj) ?? `${obj.name}.Shape.brp`)],
        reason: `shape-asset: ${kind}-non-edge-sub fallback`,
      };
    }
    return { kind: 'baked', reason: verdict.bakedReason ?? verdict.reason };
  }
  return frozenShapeFallback(obj, shapeCarriers, verdict.reason);
}

/** S3: turn a shape-expression verdict into cad.fillet/chamfer edges args. */
function dressupEdgeArgs(baseVar: string, verdict: Extract<DressupEdgeVerdict, { kind: 'shape-expression' }>): TopoRefExpr[] {
  return verdict.argStyle === 'anchored'
    ? anchoredEdgeEntityArgs(baseVar, verdict.ordinals)
    : edgeEntityArgs(baseVar, verdict.ordinals);
}

/** 阵列原件解析结果（PolarPattern/LinearPattern 共用）。 */
interface PatternOriginalPlan {
  /** FCStd 原件对象名 */
  name: string;
  /** FCStd 原件类型（docObjects 缺失时为空串 → 按加性处理） */
  type: string;
  /** true = 加性原件（ fuse 其副本）；false = 减性原件（减其刀具体副本） */
  additive: boolean;
  /** 被阵列的变量：加性 = 原件自身结果；减性 = 原件的刀具体（`<名>_cut`/`_groove`） */
  toolVar: string;
  /**
   * G1-pipe（2026-12-21，fixtures/bench freecad-20ed84daa5 CircularPattern2 →
   * Sweep1:PartDesign::SubtractivePipe）：减性原件类型没有参数化刀体变量时，
   * FCStd 的 `AddSubShape` 属性正是该特征的刀体（与 Pocket 的 AddSubShape
   * 同义）。在该阵列自己的调用序里先 import 它，再逐实例布尔——import 调用
   * 只属于本特征，不会泄漏成未被消费的 loose root。
   */
  prelude?: CadCall[];
  /**
   * dressup 原件（Chamfer/Fillet）标记（2026-12-25，library 036）。
   *
   * 这类原件在 FC 里的语义是「把它的 AddSubShape 随阵列变换后**全部 occ 份**
   * 从累积体切除」，而**不是**自发原件的「基态已含恒等份、只补 occ−1 份」。
   * 036 实测：PolarPattern007/009 的 BaseFeature 正是 dressup（Chamfer004/
   * Chamfer006），原件名与 BaseFeature 同名 → `emitPolarPatternCalls` 的
   * `self = o.name === baseName` 误判为自发原件，只切 occ−1=5 份，比 FC
   * 保存态少切一份 0.376337mm³（#43/#44/#45 各 +0.376337）。dressup 必须始终
   * 走非自发口径（count=occ、无相位预置）。
   */
  dressup?: boolean;
}

/**
 * 把减性原件的 AddSubShape BRep 载入成可复制的刀体变量。AddSubShape 存的是
 * 特征局部坐标系里的刀体；原件物体自身带非恒等 Placement 时必须补一次
 * cad.place（096 SubtractiveHelix：Placement 绕 X 90°，刀体长轴沿 y，不旋正时
 * 阵列沿错误方向切，PolarPattern001 只切掉 51.6 而非 135 mm³）。
 */
function addSubShapePrelude(outVar: string, sourceName: string, asset: string, origObj?: FcstdObject): CadCall[] {
  const imp: CadCall = {
    out: outVar, op: 'cad.import_brep', source: sourceName, inputs: [],
    params: { asset },
  };
  if (!origObj) return [imp];
  const pl = placementOf(origObj);
  const isIdentity =
    Math.hypot(pl.p[0], pl.p[1], pl.p[2]) < 1e-12 &&
    Math.hypot(pl.q[0], pl.q[1], pl.q[2]) < 1e-12 &&
    Math.abs(Math.abs(pl.q[3]) - 1) < 1e-12;
  if (isIdentity) return [imp];
  const rawVar = `${outVar}__raw`;
  return [
    { ...imp, out: rawVar },
    {
      out: outVar, op: 'cad.place', source: sourceName, inputs: [rawVar],
      params: {
        rotation: [...pl.q] as [number, number, number, number],
        position: [...pl.p] as [number, number, number],
      },
    },
  ];
}

/**
 * 解析 Transformed 特征的原件表。FreeCAD ≥0.20 把被阵列的特征序列化在
 * `Originals`（PropertyLinkList，可多原件混排加性/减性）；旧文件用单个 `Source`。
 *
 * 语义（FeatureTransformed::rebuild）：基体 = BaseFeature 的形状，逐个原件把它的
 * **AddSubShape**（刀体）变换后布尔上去——减性原件 cut、加性原件 fuse。因此减性
 * 原件必须取刀具体变量（`<原件名>_cut`），拿「减去之后的结果」去阵列会把原件效果
 * 叠加两遍（原件位置那份副本本来就在基体里）。
 *
 * 返回 gap 的情形全部是**显式**不可解（缺原件 / 原件已被上游 bake / 减性原件类型
 * 无刀具体命名 / 刀具体变量未登记），绝不猜。
 */
function planPatternOriginals(
  obj: FcstdObject,
  docObjects: readonly FcstdObject[] | undefined,
  inputVar: (depName: string) => string | undefined,
  lookupVar: ((key: string) => string | undefined) | undefined,
): { originals: PatternOriginalPlan[] } | { gap: string } {
  const source = propLink(obj, 'Source');
  const names = source ? [source] : propLinkList(obj, 'Originals');
  if (names.length === 0) return { gap: 'missing-source' };
  const out: PatternOriginalPlan[] = [];
  for (const name of names) {
    const type = docObjects?.find((o) => o.name === name)?.type ?? '';
    // G3-2k：基准/原点原件不产生实体材料（078 实测 0 solids），FC 的布尔
    // 变换对它们无操作——跳过，不得报 original-baked-upstream gap。
    if (PATTERN_DATUM_TYPES.has(type)) continue;
    // dressup 条目（Chamfer/Fillet）：FC 重建取该 dressup 的 AddSubShape（被
    // 移除的倒角/圆角片）随阵列变换后**切除**，见 PATTERN_DRESSUP_ORIGINAL_TYPES
    // 的逐份实测注释（036：少切 6×0.3763 即 +2.258mm³ 偏差）。
    if (PATTERN_DRESSUP_ORIGINAL_TYPES.has(type)) {
      const addSubFile = docObjects?.find((o) => o.name === name)
        ?.properties.get('AddSubShape')?.children[0]?.attributes['file'];
      if (!addSubFile) return { gap: `dressup-addsub-shape-missing:${name}` };
      // L3′ 登记按「一对象一份资产」认证；同一原件重复出现会让先登记的那份
      // 失去覆盖——显式 gap 而非发货不完整的阵列。
      if (out.some((p) => p.prelude && p.name === name)) {
        return { gap: `dressup-original-duplicated:${name}` };
      }
      const asset = addSubFile.replace(/^.*[/\\]/, '').replace(/\.brp$/i, '');
      const toolVar = `${obj.name}__dstool${out.length}`;
      const origObj = docObjects?.find((o) => o.name === name);
      out.push({
        name, type, additive: false, toolVar, dressup: true,
        prelude: addSubShapePrelude(toolVar, obj.name, asset, origObj),
      });
      continue;
    }
    if (!isSubtractiveFeatureType(type)) {
      const origObj = docObjects?.find((o) => o.name === name);
      // 加性原件的阵列语义只复制「原件新增的那块材料」，不是原件累计结果
      // （025 Pad002：AddShape 是 arm 挤出体 67.0，累计 Shape 还含它之前的
      // 六孔圆盘 6422.279；整体复制会多出 279.9mm³）。旧文档直接存 AddShape。
      const addShapeFile = origObj?.properties.get('AddShape')?.children[0]?.attributes['file'];
      if (addShapeFile) {
        const asset = addShapeFile.replace(/^.*[/\\]/, '').replace(/\.brp$/i, '');
        const toolVar = `${obj.name}__addtool${out.length}`;
        out.push({
          name, type, additive: true, toolVar,
          prelude: addSubShapePrelude(toolVar, obj.name, asset, origObj),
        });
        continue;
      }
      const v = inputVar(name);
      if (!v) return { gap: `original-baked-upstream:${name}` };
      out.push({ name, type, additive: true, toolVar: v });
      continue;
    }
    const suffix = SUBTRACTIVE_TOOL_VAR_SUFFIX[type];
    if (suffix) {
      // Pocket 的正常路径产出 `<name>_cut`；当 Profile 是非草图（如 Binder）
      // 时翻译走冻结 AddSubShape 工具分支，变量名是 `<name>__tool`。两者都是
      // 同一把「刀具体」，按实际已发射的变量静默选定，找不到仍是显式 gap。
      const toolVar = lookupVar?.(`${name}${suffix}`) ?? lookupVar?.(`${name}__tool`);
      if (!toolVar) return { gap: `subtractive-tool-var-missing:${name}${suffix}` };
      out.push({ name, type, additive: false, toolVar });
      continue;
    }
    // P1-8：参数化翻译的 Hole 已发射刀体变量 `<name>_cut`；阵列原件直接复用
    // 这把刀体，不再走下方「import base − import hole」的冻结 prelude。
    // 没有参数化刀体的 Hole（如 library/082）保持原有冻结路径不变。
    if (type === 'PartDesign::Hole') {
      const holeToolVar = lookupVar?.(`${name}_cut`) ?? lookupVar?.(`${name}__tool`);
      if (holeToolVar) {
        out.push({ name, type, additive: false, toolVar: holeToolVar });
        continue;
      }
    }
    // G1-pipe（2026-12-21）：SubtractivePipe 等类型没有 `_cut`/`_groove` 变量，
    // 但 FCStd 的 `AddSubShape` 成员就是刀体。只在**恰好一个**这类原件时支持：
    // L3′ 登记按「一对象一份资产」认证，多份 import 会让先登记的那份失去
    // 覆盖（certifiedAssetFor 单键匹配）——与其发货一份不完整的阵列，不如显式
    // gap（AGENTS.md：映射不了就显式 gap）。
    // 2026-12-22（007）：PartDesign::Hole 的保存态 AddSubShape 不是实际钻孔
// 刀体（bb 错位且与 Hole 切除量不符；FreeCAD 重算后亦然）。原件 Hole 的
// Shape 与 BaseFeature（如 Fillet）的 Shape 都是冻结资产：用
// `subtract(base.Shape, hole.Shape)` 静态还原被挖掉的刀体（就是那块钻孔
// 体积），再交给阵列旋转/布尔，避免引用损坏的 AddSubShape 或猜 Hole 参数。
if (type === 'PartDesign::Hole' && !out.some((p) => p.prelude)) {
  const holeObj = docObjects?.find((o) => o.name === name);
  const holeBaseName = holeObj ? propLink(holeObj, 'BaseFeature') : undefined;
  const holeBaseObj = holeBaseName ? docObjects?.find((o) => o.name === holeBaseName) : undefined;
  const holeVar = lookupVar?.(name) ?? inputVar(name);
  const holeAssetFile = holeObj ? shapeBrpFile(holeObj) : undefined;
  const baseAssetFile = holeBaseObj ? shapeBrpFile(holeBaseObj) : undefined;
  if (holeBaseObj && holeVar && holeAssetFile && baseAssetFile) {
    const strip = (f: string): string => f.replace(/^.*[/\\]/, '').replace(/\.brp$/i, '');
    const idx = out.length;
    const baseVar = `${obj.name}__holebase${idx}`;
    const toolVar = `${obj.name}__tool${idx}`;
    out.push({
      name, type, additive: false, toolVar,
      prelude: [
        { out: baseVar, op: 'cad.import_brep', source: obj.name, inputs: [], params: { asset: strip(baseAssetFile) } },
        { out: toolVar, op: 'cad.subtract', source: obj.name, inputs: [baseVar, holeVar], params: pdCutParams() },
      ],
    });
    continue;
  }
}
const origObj = docObjects?.find((o) => o.name === name);
    const addSubFile = origObj?.properties.get('AddSubShape')?.children[0]?.attributes['file'];
    if (addSubFile && !out.some((p) => p.prelude)) {
      const asset = addSubFile.replace(/^.*[/\\]/, '').replace(/\.brp$/i, '');
      const toolVar = `${obj.name}__tool${out.length}`;
      out.push({
        name, type, additive: false, toolVar,
        prelude: addSubShapePrelude(toolVar, obj.name, asset, origObj),
      });
      continue;
    }
    return { gap: `subtractive-original-unsupported:${name}:${type}` };
  }
  // G3-2k：全部原件都是基准/原点（0 solids）时阵列无任何材料可变换。此时
  // emitPatternCalls 会产出零调用（特征等于空操作），显式 gap 更诚实。
  if (out.length === 0) return { gap: 'originals-all-datum' };
  return { originals: out };
}

/**
 * 阵列的基体变量。与 Pocket/Groove 同口径：FreeCAD 的 BaseFeature 指向链上该
 * 特征之前的那个 tip，重建成「累积链头」才是同一件事——所以只要有可解的
 * BaseFeature 就发 BODY_CHAIN_BASE，由 codegen 重定向；显式 BaseFeature 不可解
 * 保持 gap（绝不退回裸原件变量，那会静默丢掉中间特征的累积效果）。
 */
function patternBaseVar(
  obj: FcstdObject,
  inputVar: (depName: string) => string | undefined,
): string | undefined {
  const base = propLink(obj, 'BaseFeature');
  if (!base) return BODY_CHAIN_BASE;
  return inputVar(base) ? BODY_CHAIN_BASE : undefined;
}

/**
 * 把阵列原件表铺成调用序列：`inst_i = <patternOp>(toolVar_i, …)`，然后逐个
 * `union/subtract(累积, inst_i)`。最后一条调用的 out 即特征变量，且整个序列
 * 以基体变量为锚 → verdict 标 `chainComplete`，codegen 不再折叠一次。
 */
function emitPatternCalls(
  obj: FcstdObject,
  out: string,
  patternOp: string,
  literals: unknown[],
  baseVar: string,
  originals: readonly PatternOriginalPlan[],
  options?: Record<string, unknown>,
): CadCall[] {
  const calls: CadCall[] = [];
  // G1-pipe：先把「冻结刀体」import 出来（变量即原件的 toolVar），再逐实例布尔。
  for (const o of originals) if (o.prelude) calls.push(...o.prelude);
  let acc = baseVar;
  originals.forEach((o, i) => {
    const inst = `${out}__inst${i}`;
    calls.push({
      out: inst, op: patternOp, source: obj.name, inputs: [o.toolVar], literals,
      params: options ?? {},
    });
    const last = i === originals.length - 1;
    const nv = last ? out : `${out}__acc${i}`;
    calls.push({
      out: nv, op: o.additive ? 'cad.union' : 'cad.subtract', source: obj.name,
      inputs: [acc, inst], params: o.additive ? {} : pdCutParams({ fuzzyValue: PATTERN_CUT_FUZZY }),
    });
    acc = nv;
  });
  return calls;
}

/**
 * 极阵列（in-body）调用序。与 `emitPatternCalls` 的差别只在**恒等副本**：
 * faijs `cad.circularPattern(shape, axis, count, step, center)` 的副本集是
 * k=0..count-1（含恒等——实测 count=2/step=π/2 → 0° 与 90° 两份），而 FreeCAD
 * 对「BaseFeature 就是原件」的自发阵列只补 k=1..occ-1 份（恒等由基体携带）：
 * 078 Body009 实证 occ=7 传 7 份会多融一个恒等副本（体积 +12.66 = 一个 tool），
 * 传 occ-1 份与 FC 重算 85.391114 一致到 4e-6；三个自发的 PolarPattern 的
 * AddSubShape 成员也都是恰 occ-1=6 个 solid（k=1..6），减性原件（Groove/Pocket）
 * 同理。故自发原件先 `cad.place` 预置 +step、再取 count=occ-1，落在 k=1..occ-1；
 * 非自发原件（材料不在基体里）保持原 occ 份口径不变。
 */
function emitPolarPatternCalls(
  obj: FcstdObject,
  out: string,
  originals: readonly PatternOriginalPlan[],
  baseVar: string,
  baseName: string | undefined,
  axisInfo: { axis: [number, number, number]; at: [number, number, number] },
  occ: number,
  stepRad: number,
): CadCall[] {
  const calls: CadCall[] = [];
  const rawLen = Math.hypot(axisInfo.axis[0], axisInfo.axis[1], axisInfo.axis[2]);
  const u: [number, number, number] = rawLen > 1e-12
    ? [axisInfo.axis[0] / rawLen, axisInfo.axis[1] / rawLen, axisInfo.axis[2] / rawLen]
    : [0, 0, 1];
  // cad.place 是 p' = R(q)·p + t；把「绕 center 转 θ」表成 q 与 t。
  const placeAt = (ang: number): { rotation: [number, number, number, number]; position: [number, number, number] } => {
    const s = Math.sin(ang / 2), c = Math.cos(ang / 2);
    const q: [number, number, number, number] = [u[0]! * s, u[1]! * s, u[2]! * s, c];
    const m = quatToMatrix(q);
    const c0 = axisInfo.at;
    const rc: [number, number, number] = [
      m[0]! * c0[0]! + m[1]! * c0[1]! + m[2]! * c0[2]!,
      m[3]! * c0[0]! + m[4]! * c0[1]! + m[5]! * c0[2]!,
      m[6]! * c0[0]! + m[7]! * c0[1]! + m[8]! * c0[2]!,
    ];
    return { rotation: q, position: [c0[0]! - rc[0], c0[1]! - rc[1], c0[2]! - rc[2]] };
  };
  let acc = baseVar;
  originals.forEach((o, i) => {
    if (o.prelude) calls.push(...o.prelude);
    // dressup 原件（036）绝不能按自发原件处理：它的名字可能正好等于
    // BaseFeature（dressup 就是链尖），但 FC 语义是切全部 occ 份 AddSubShape。
    // 同理，**减性**原件也不能跳恒等副本：BaseFeature==原件时基体里并不一定
    // 已含 k=0 那一份切除（0.51.x 37e718eb2a：跳过 pocket0 后加性原件的 k=0
    // 副本把空腔填回，worst 0.033 vs v18 的 5.4e-9）。故 self-skip 仅限加性
    // 原件——基体的 fuse 已含其 k=0，union 恒等可省；减性则必须 occ 份全切。
    const self = !o.dressup && o.additive && baseName !== undefined && o.name === baseName;
    const startK = self ? 1 : 0;
    const count = self ? Math.max(1, occ - 1) : occ;
    let toolVar = o.toolVar;
    if (startK !== 0) {
      const ph = `${out}__phase${i}`;
      calls.push({
        out: ph, op: 'cad.place', source: obj.name, inputs: [toolVar],
        params: placeAt(startK * stepRad),
      });
      toolVar = ph;
    }
    const inst = `${out}__inst${i}`;
    calls.push({
      out: inst, op: 'cad.circularPattern', source: obj.name, inputs: [toolVar],
      literals: [axisInfo.axis, count, stepRad, axisInfo.at], params: {},
    });
    const last = i === originals.length - 1;
    const nv = last ? out : `${out}__acc${i}`;
    calls.push({
      out: nv, op: o.additive ? 'cad.union' : 'cad.subtract', source: obj.name,
      inputs: [acc, inst], params: o.additive ? {} : pdCutParams({ fuzzyValue: PATTERN_CUT_FUZZY }),
    });
    acc = nv;
  });
  return calls;
}

/**
 * 大数量单原件环形阵列：把 occ 份拆成若干 ≤ CIRCULAR_PATTERN_CHUNK_LIMIT 的
 * 连续角度块，每块 `circularPattern`（内核 fuseAll），块间两体 union 融合成
 * 单一结果，再按原件加减性折叠回 Body 链。几何等价于一次 fuseAll（见常量注释）。
 *
 * 只处理单原件：多原件混排（加/减混合）时原件间的折叠顺序是有语义的，
 * 不在本函数里重排；那种情况仍走 emitPatternCalls。
 */
function emitCircularPatternChunked(
  obj: FcstdObject,
  out: string,
  literals: readonly unknown[],
  baseVar: string,
  original: PatternOriginalPlan,
  opts?: { firstK?: number; total?: number },
): CadCall[] {
  const [axis, count, step, center] = literals as [
    readonly [number, number, number],
    number,
    number,
    readonly [number, number, number],
  ];
  const calls: CadCall[] = [];
  if (original.prelude) calls.push(...original.prelude);
  const rawLen = Math.hypot(axis[0], axis[1], axis[2]);
  const u: [number, number, number] = rawLen > 1e-12
    ? [axis[0] / rawLen, axis[1] / rawLen, axis[2] / rawLen]
    : [0, 0, 1];
  // cad.place 是 p' = R(q)·p + t（place.js，绕局部原点）。把「绕 center 转 θ」
  // 表成 q = (u·sin(θ/2), cos(θ/2)) 与 t = center − R(q)·center。
  const placeFor = (ang: number): { rotation: [number, number, number, number]; position: [number, number, number] } => {
    const s = Math.sin(ang / 2);
    const c = Math.cos(ang / 2);
    const q: [number, number, number, number] = [u[0]! * s, u[1]! * s, u[2]! * s, c];
    const m = quatToMatrix(q);
    const rc: [number, number, number] = [
      m[0]! * center[0]! + m[1]! * center[1]! + m[2]! * center[2]!,
      m[3]! * center[0]! + m[4]! * center[1]! + m[5]! * center[2]!,
      m[6]! * center[0]! + m[7]! * center[1]! + m[8]! * center[2]!,
    ];
    return { rotation: q, position: [center[0]! - rc[0], center[1]! - rc[1], center[2]! - rc[2]] };
  };
  const groups: number[] = [];
  // 自发原件（BaseFeature == 原件）排除恒等副本：总数 occ-1、起始相位 k=1
  // （见 emitPolarPatternCalls 注释；078 Body009 实证）。
  const total = opts?.total ?? Math.round(count);
  for (let left = total; left > 0;) {
    const g = Math.min(CIRCULAR_PATTERN_CHUNK_LIMIT, left);
    groups.push(g);
    left -= g;
  }
  const chunkVars: string[] = [];
  let start = opts?.firstK ?? 0;
  groups.forEach((g, gi) => {
    const pl = placeFor(start * step);
    const rb = `${out}__chunkbase${gi}`;
    calls.push({
      out: rb, op: 'cad.place', source: obj.name, inputs: [original.toolVar],
      params: { rotation: pl.rotation, position: pl.position },
    });
    const cv = `${out}__chunk${gi}`;
    calls.push({
      out: cv, op: 'cad.circularPattern', source: obj.name, inputs: [rb],
      params: {}, literals: [axis, g, step, center],
    });
    chunkVars.push(cv);
    start += g;
  });
  let inst = chunkVars[0]!;
  for (let i = 1; i < chunkVars.length; i++) {
    const nv = `${out}__chunkacc${i}`;
    calls.push({ out: nv, op: 'cad.union', source: obj.name, inputs: [inst, chunkVars[i]!], params: {} });
    inst = nv;
  }
  // 与 emitPatternCalls 同口径：末条调用即特征变量，verdict 标 chainComplete。
  calls.push({
    out,
    op: original.additive ? 'cad.union' : 'cad.subtract',
    source: obj.name,
    inputs: [baseVar, inst],
    params: original.additive ? {} : pdCutParams({ fuzzyValue: PATTERN_CUT_FUZZY }),
  });
  return calls;
}

/**
 * P1-8：把静态验证过的刀体计划（prism / revolute / compound(prism|revolute…)）
 * 发射为纯参数化 cad 调用。`toolVar` 是最终刀体变量名：
 *  - 单 solid：prism → sketchOnPlane + extrude（斜棱柱追加 applyMatrix 剪切），
 *    revolute → sketchOnPlane + revolve(2π)；
 *  - 多 solid（compound）：各 solid 发到 `${toolVar}__solid${i}`，末尾 cad.union
 *    合成一个刀体变量 `toolVar`（可直接喂给 subtract，也可被阵列原件复用）。
 * 与 `brep-rebuilt` 完全同款发射形状：plan 的轮廓已在转换期构造性验证
 * （体积 + 质心 1e-6），发射的就是被证明的那条链。
 */
function emitSubtractiveToolCalls(
  objName: string,
  toolVar: string,
  entry: SubtractiveToolPlan,
): CadCall[] {
  const plans: (PrismRebuild | RevoluteRebuild)[] =
    entry.plan.tier === 'compound'
      ? (entry.plan.solids as (PrismRebuild | RevoluteRebuild)[])
      : [entry.plan];
  const single = plans.length === 1;
  const calls: CadCall[] = [];
  const memberVars: string[] = [];
  for (let i = 0; i < plans.length; i++) {
    const plan = plans[i]!;
    const solidVar = single ? toolVar : `${toolVar}__solid${i}`;
    if (plan.tier === 'prism') {
      const capVar = single ? `${toolVar}__cap` : `${toolVar}__cap${i}`;
      calls.push({
        out: capVar, op: 'cad.sketchOnPlane', source: objName, inputs: [],
        params: {
          contours: prepareContoursForEmission(
            plan.contours.map((c) => ({ segments: c.segments, closed: c.closed })),
          ),
          plane: {
            origin: [...plan.plane.origin],
            normal: [...plan.plane.normal],
            xAxis: [...plan.plane.xAxis],
          },
        },
      });
      const oblique = obliqueShearOf(plan);
      // P1-8 修正（qq/10mm Hole002 实证）：端帽在 WORLD 系、方向是已验证的世界向量。
      // 若用 literals [[dx,dy,dz]]，codegen 的 sketch-frame 重定向（M8.3/D2）会把它
      // 当成「草图局部 +Z 标量」再乘 Profile 草图法向——Hole002 的 Profile 法向是 -Z，
      // 正 +9 被改写成 -Z ⇒ 刀体做在实体外、切除为空，门拒整件回退 L3′。直接用
      // `{ length, normal: 单位方向 }` 发射世界方向，codegen 不对 object 形态重写。
      const worldExtrude = (vec: [number, number, number]) => {
        const len = Math.hypot(vec[0], vec[1], vec[2]);
        return { length: len, normal: [vec[0] / len, vec[1] / len, vec[2] / len] as [number, number, number] };
      };
      if (oblique === undefined) {
        calls.push({
          out: solidVar, op: 'cad.extrude', source: objName, inputs: [capVar],
          params: worldExtrude(plan.dir),
        });
      } else {
        // 斜棱柱：先沿端帽法向 extrude，再对结果施加剪切仿射矩阵（det=1），
        // 等价于沿任意平移向量 plan.dir 平移端帽。
        const extVar = single ? `${toolVar}__ext` : `${toolVar}__ext${i}`;
        calls.push(
          {
            out: extVar, op: 'cad.extrude', source: objName, inputs: [capVar],
            params: worldExtrude(oblique.extrudeVec as [number, number, number]),
          },
          {
            out: solidVar, op: 'cad.applyMatrix', source: objName, inputs: [extVar],
            literals: [oblique.matrix],
            params: {},
          },
        );
      }
    } else {
      const profVar = single ? `${toolVar}__profile` : `${toolVar}__profile${i}`;
      calls.push(
        {
          out: profVar, op: 'cad.sketchOnPlane', source: objName, inputs: [],
          params: {
            contours: prepareContoursForEmission(
              plan.contours.map((c) => ({ segments: c.segments, closed: c.closed })),
            ),
            plane: {
              origin: [...plan.plane.origin],
              normal: [...plan.plane.normal],
              xAxis: [...plan.plane.xAxis],
            },
          },
        },
        {
          // positional input profile + { axis, axisPoint, angle } — Part::Revolution 口径。
          out: solidVar, op: 'cad.revolve', source: objName, inputs: [profVar],
          params: {
            axis: [...plan.axis],
            axisPoint: [...plan.at],
            angle: 2 * Math.PI,
          },
        },
      );
    }
    memberVars.push(solidVar);
  }
  if (!single) {
    calls.push({ out: toolVar, op: 'cad.union', source: objName, inputs: memberVars, params: {} });
  }
  return calls;
}

/**
 * 斜棱柱剪切矩阵：plan.dir 与端帽法向不平行时，返回
 *   extrudeVec = n̂·h（先沿法向做出高 |h| 的正棱柱）
 *   matrix = [[L, t],[0,1]]，L = I + (t_perp ⊗ n̂)/h，t = −(n̂·origin/h)·t_perp
 * 使得端帽平面上的点不动，任意点 p 映射为 p + ((n̂·(p−origin))/h)·t_perp，
 * 即沿 dir = h·n̂ + t_perp 平移得到斜棱柱（det(L)=1）。
 * 正交棱柱（dir ∥ 法向）返回 undefined。
 */
function obliqueShearOf(
  plan: PrismRebuild,
): { extrudeVec: [number, number, number]; matrix: number[][] } | undefined {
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

/**
 * M4 translate one object. `inputVar` maps a dependency object name to the
 * variable holding its geometry (sketch contours or prior solid).
 *
 * `docObjects` (optional) is the full document object list — needed by the
 * UpToFace datum-plane path to read the target plane's Placement (plan
 * extrude-upto-face §4.3-C1). When absent, UpToFace keeps the explicit bake.
 *
 * @param obj - the FCStd object to translate.
 * @param inputVar - resolves a dependency object name to the variable holding
 *   its geometry (sketch contours or prior solid).
 * @param docObjects - the full document object list, needed by the UpToFace
 *   datum-plane path; optional.
 * @param shapeCarriers - objects whose Shape is stored as a .brp member; optional.
 * @param brokenShapeAssets - objects whose Shape `file` attribute points at a missing/empty member (explicit gap); optional.
 * @param filletEdgesData - parsed PropertyFilletEdges binaries keyed by object name (Part::Chamfer/Fillet); optional.
 * @param mirrorPlanes - Pre-resolved PartDesign::Mirrored face-reference planes, keyed `<MirrorPlaneObj>` (see `resolveMirrorPlaneFace`) — the translator is synchronous, so face normals must arrive resolved.
 * @returns the cad-op call plan, or an explicit bake/preserve verdict with reason.
 */
export function translateObject(
  obj: FcstdObject,
  inputVar: (depName: string) => string | undefined,
  docObjects?: readonly FcstdObject[],
  /** H7: names of objects whose Shape is stored as a .brp member (probed from the ZIP). */
  shapeCarriers?: ReadonlySet<string>,
  /** E4: objects whose Shape `file` attribute points at a missing/empty member. */
  brokenShapeAssets?: ReadonlySet<string>,
  /** P8: parsed PropertyFilletEdges binaries keyed by object name (Part::Chamfer/Fillet). */
  filletEdgesData?: ReadonlyMap<string, FilletEdgeEntry[]>,
  /** Pre-resolved PartDesign::Mirrored face-reference planes, keyed `<MirrorPlaneObj>`:
   *  convert-time kernel reads of the frozen .brp (resolveMirrorPlaneFace) —
   *  the translator is synchronous, so face normals must arrive resolved. */
  mirrorPlanes?: ReadonlyMap<string, { normal: [number, number, number]; at: [number, number, number] }>,
  /** G3-2b: FCStd EdgeN → rebuilt-chain ordinal remaps per PartDesign fillet/chamfer
   *  (convert-time fingerprint pre-play on the frozen cumulative Base shape vs the
   *  kernel-replayed chain — see edge-remap.ts). ok:false ⇒ the lineage is
   *  unresolvable ⇒ the feature bakes (iron rule: no unverified emission). */
  edgeRemaps?: ReadonlyMap<string, EdgeOrdinalRemap>,
  /** N-2 (2026-10-14): names of sketch objects codegen emitted PARAMETRICALLY
   *  with a non-identity `plane` frame (`cad.createSketch({..., plane})` — codegen's
   *  `frameCarriers`). Such a sketch's profile ALREADY lands in world
   *  coordinates, so a consumer that would rigidly `cad.place` the profile by
   *  the sketch's own Placement (Part::Revolution, Part::Loft sections) must
   *  SUPPRESS that place — applying the frame twice throws the profile off its
   *  revolve axis (bolt family: 411/411 `CONSTRUCTION_FAILED`). Sketches on the
   *  A5 bake path (`cad.profile`, which has no `plane` parameter) are NOT in
   *  this set and keep their place. Passed by reference: codegen populates it
   *  while emitting sketches, and Kahn's topological order guarantees every
   *  sketch a feature consumes was emitted (and registered) before the feature
 *  is translated — otherwise `inputVar` resolves undefined and the feature
 *  bakes upstream without reaching the place decision. */
  frameCarrierSketchNames?: ReadonlySet<string>,
  /** P2-F1/P2-R1: convert-time analytic rebuild plans for Part::Feature shape
   *  carriers, keyed object name (analyzePartFeatureBrp — kernel walk of the
   *  frozen .brp, the mirrorPlanes sanctioned pre-resolution pattern). A
   *  `tier:'prism'`/`'revolute'`/`'compound'` entry (constructively
   *  volume-verified at convert time) emits `cad.sketchOnPlane` +
   *  `cad.extrude`/`cad.revolve` (+ `cad.compound` for multi-solid) as L2
   *  `rebuilt` (reason `brep-rebuilt:prism`/`revolute`/`compound`); a gap
   *  entry or a missing key keeps the explicit shape-asset verdict, and the
   *  object continues down the certified L3′ import route (AGENTS.md 出路
   * 优先级：L1 → L2 → L3，导入是合法终点). */
  partFeatureRebuilds?: ReadonlyMap<string, PartFeatureRebuild>,
  /** 按**原始 out 名**查已登记变量的回调（codegen 传 `(k) => variables.get(k)`）。
   *  阵列特征需要取源特征的刀具体变量（`<源名>_cut` / `<源名>_groove`）——那是
   *  同一个 verdict 内部的中间 out，`inputVar(源对象名)` 只能拿到源对象的结果
   *  变量。可选：缺省时减性原件路径退回显式 gap（绝不猜名）。 */
  lookupVar?: (key: string) => string | undefined,
  /** G1-open: sketch names emitted as 1D `as:'wire'`. A frozen Part::Extrusion
   *  over such a sketch falls back to its shape-asset instead of feeding a wire
   *  to cad.extrude. */
  openSketchNames?: ReadonlySet<string>,
  /** H3: attachment-resolved per-object Placement（convert.ts `effectivePlacement`
   *  建图，codegen 已持有）。C3-D7 同侧跨度发射 `cad.place` 偏移时用它判定轮廓面
   *  是否已在世界系（与 codegen M8.3 的 `sketchCarriesFrame` 同源）——缺省按局部
   *  系处理，与旧 literal 口径一致。 */
  placements?: ReadonlyMap<string, Placement>,
  /** 只有面/壳没有实体的 shape-asset（convert.ts 静态嗅探 `.brp`）。Draft Array
   *  的 Base 若落在这些无实体对象上（Surface::Filling / 冻结面复合体），
   *  cad.circularPattern 的 fuseAll 会因无 solid 失败；改发逐副本 cad.place +
   *  cad.compound。 */
  solidlessShapeAssets?: ReadonlySet<string>,
  /** 冻结 .brp 实体体积为负（壳朝向反转，如 keys Connect003_solid）。布尔
   *  内核拒绝负体积 union 操作数，MultiFuse 静态过滤这些操作数。 */
  negativeSolidAssets?: ReadonlySet<string>,
  /** 参数化路径失败后改为冻结 `.brp` 导入的草图名（纯曲线 Shape，无面）。
   *  Pad/Pocket/Revolution/Groove/Sweep 等轮廓消费特征遇到它们时应直接回退
   *  自身冻结 Shape，不能把 wire 喂给需要 face/wire 的参数化 op。 */
  frozenSketchNames?: ReadonlySet<string>,
  /** 冻结 Shape 自身多 solid 的载体：MultiCommon 不能把这种 import 结果当
   *  单实体/可分布化合物喂给 cad.intersect（实测返回空集），静态退回冻结资产。 */
  multiSolidShapeAssets?: ReadonlySet<string>,
  /** G-wire 集合（convert.ts 由 `.brp` 文本 `Surfaces 0` 静态嗅探）：Shape 是纯
   *  wire 的对象名。P1-7：Part::Extrusion 的非草图 Base 命中它时可参数化发射
   *  `cad.extrude`（codegen 自动补 `cad.faceFromWire`），未命中保持冻结资产。 */
  wireProfileObjects?: ReadonlySet<string>,
  /** P1（2026-12-29）：静态判定「该变量是目标对象保存态 .brp 的直接 import_brep 结果、
   *  未被 cad.place 包装」——只有这种变量上的 FreeCAD EdgeN 序号可被静态证明
   *  （同核同字节同枚举序）。由 codegen 以**实时集合**提供（Kahn 顺序保证目标先翻译），
   *  缺省保守返回 false（走原有选择链/冻结路径）。 */
  isDirectImportVar?: (varName: string) => boolean,
  /** P1-8（2026-12-29）：转换期静态验证的减性刀体重建计划（Pocket / Hole），
   *  keyed 对象名（computeSubtractiveToolPlans）。缺省/无键 ⇒ 保持原有 L3′ 回退。 */
  subtractiveToolRebuilds?: ReadonlyMap<string, SubtractiveToolPlan>,
  /** S1：静态子元素裁决器（直接导入序 / 参数化目标序号签名见证等）。缺省时退回
   *  旧的 isDirectImportVar 口径，保持已有调用方行为不变。 */
  resolveSubelement?: (req: StaticSubelementRequest) => StaticSubelementVerdict,
  /** S3 C3：转换期 PartDesign dressup FaceN 选择 → 基座边序号展开（convert 预计算）。 */
  dressupFaceExpansions?: ReadonlyMap<string, DressupFaceExpansion>,
  /** P1-6（2026-12-30）：转换期静态读冻结 Shape `.brp` 判定「纯边/顶点复合体、
   *  零 solid/face/shell」的 Binder 名。SubShapeBinder MakeFace=true 时仅当命中
   *  此集合（保存态证明 MakeFace 未把边面化）才允许按边 compound 发射。 */
  binderEdgeOnlyNames?: ReadonlySet<string>,
  /** P1-6 续（2026-12-30）：SubShapeBinder MakeFace=true 整对象 Support 的
   *  同核签名证明集合（Binder.Shape == compound(目标 Shape)），命中才允许整对象
   *  clone 成员；未命中保持 `subshapebinder-makeface-whole-unsupported`。 */
  binderWholeCloneProofNames?: ReadonlySet<string>,
  /** 转换期 import_brep 不增校验用：true 时关闭 P1-6 的 Binder 多支持/纯边证明
   *  展开（恢复旧 L3′ 行为），仅供 convert.ts 计算基线 import 数比较，不写入最终产物。 */
  binderStaticDisabled?: boolean,
  /** 以 A5 `cad.profile` 冻结闭环轮廓回退发射的草图名（非参数化网格）。
   *  Pipe 的 Spine 需要真实路径 wire；闭环面轮廓不能静态证明可作为 sweep 路径，
   *  必须保持 L3′（如 曲面异形吊坠 Sketch003 → sweepRaw 运行期体积不匹配）。 */
  profileFaceSketchNames?: ReadonlySet<string>,
  /** W6 阶段 2（2027-01-01）：CompoundFilter._CompoundFilter 静态计划（convert.ts
   *  用 occt 内核读 Base 保存态 .brp 的同质子件表 + items 解析验证后预计算）。
   *  ok 才发射 `cad.childShapes(Base)[idx]`；缺省/失败保持对象自身 L3′ shape-asset。 */
  compoundFilterPlans?: ReadonlyMap<string, CompoundFilterPlan>,
  /** W6c（2027-01-01）：冻结 Shape 是「无 solid 但含 shell」的面壳复合体对象名。
   *  FreeCAD FeatureSlice 的面壳切分结果保留 shell 层级；faijs cad.split 在面壳
   *  输入上会退去 shell 包装（v2 判 shell 数 1→0 的 NEAR）。此类 slice 不静态
   *  翻译，保持 L3′ shape-asset；纯面（无 shell）与 solid 仍可静态翻译。 */
  surfaceShellShapeAssets?: ReadonlySet<string>,
  /** W8（2027-01-02）：ArchBuildingPart.BuildingPart 面提取配方（arch-buildingpart.ts
   *  convert.ts 用 occt 内核读成员保存态 .brp 预计算）。 */
  buildingPartPlans?: ReadonlyMap<string, BuildingPartPlan>,
  /** W8（2027-01-02）：JoinFeatures._PartJoinFeature 的 shapeOfMaxVol 静态子件序号配方
   *  （partjoin.ts，convert.ts 用 occt 内核在保存态 Base/Tool 形状上复算 cut 后预计算）。 */
  partJoinPlans?: ReadonlyMap<string, PartJoinPlan>,
  /** W8（2027-01-02）：Draft PathArray 副本刚体变换静态计划（patharray.ts，
   *  convert.ts 用 occt 内核读路径保存态 .brp 按弧长等分预计算）。 */
  pathArrayPlans?: ReadonlyMap<string, PathArrayPlan>,
  /** W9（2027-01-02）：ArchComponent.Component 纯 Base 拷贝/refine 静态计划（arch-component.ts，
   *  convert.ts 用 occt 内核检查 Base 保存态 .brp 是否含 solid 后预计算）。 */
  archComponentPlans?: ReadonlyMap<string, ArchComponentPlan>,
  /** W10（2027-01-02）：ArchPanel._Panel 克隆/单面挤出静态计划（arch-panel.ts，convert.ts 用 occt 内核
   *  读 Base 保存态单面法向并校验 Width/Wave/Material/Sheets 等静态条件后预计算）。 */
  archPanelPlans?: ReadonlyMap<string, ArchPanelPlan>,
  /** W10（2027-01-02）：ArchStructure._Structure 纯 Base solid 拷贝/refine 静态计划（arch-structure.ts，
   *  convert.ts 用 occt 内核检查 Base 保存态 .brp 含 solid 后预计算）。 */
  archStructurePlans?: ReadonlyMap<string, ArchStructurePlan>,
  /** W11（2027-01-02）：Draft BSpline / BezCurve 转换期静态计划（draft-curve.ts，convert.ts 读 Points/Parameterization 预计算）。 */
  draftCurvePlans?: ReadonlyMap<string, DraftCurvePlan>,
  /** W12（2027-01-02）：Draft Wire / Draft._Wire 静态折线/闭合多边形计划。 */
  draftWirePlans?: ReadonlyMap<string, DraftWirePlan>,
): TranslateVerdict {
  // P1-1（参数载体）：注入文档上下文，让 expressionBindingOf 能做
  // <<Label>>.Alias 三跳解析（引用算术需要全文档找 Spreadsheet 数据源）。
  if (docObjects) docContext = docObjects;
  // E4 (H12): a Shape/SubShape `file` attribute whose member is missing or
  // zero-bytes in the archive is a BROKEN asset, not a shape-asset — surface
  // it as an explicit convert-time gap instead of letting the object fall
  // through to python-opaque (which would silently swallow the defect).
  //
  // GOTCHA (2026-09-26): the evidence must NOT preempt a type we can actually
  // translate. `RND_455_00194.fcstd` stores a zero-byte `PartShape69.brp` for
  // `LinearPattern` and zero-byte caches for 23 `PartDesign::Mirrored`
  // features; FreeCAD routinely saves an empty shape cache for a feature whose
  // geometry is folded into the Body. Preempting turned a perfectly
  // translatable `PartDesign::PolarPattern`/`LinearPattern` (own branch below)
  // into a gap for a fact that says nothing about translatability. The check
  // therefore only applies to types that fall through to python-opaque /
  // type-not-whitelisted — which is exactly the fall-through E4 was written
  // for.
  if (brokenShapeAssets?.has(obj.name) && !isWhitelisted(obj.type)) {
    return { kind: 'baked', reason: 'shape-asset-broken: frozen .brp member missing or empty' };
  }
  // P2-F1 (plan 2026-11-13-p2f1-part-feature-brep-analytic): a Part::Feature
  // (P2-R3 Tier H: or a Part::MultiCommon — its frozen boolean result is just
  // another shape carrier the kernel walk can verify; the HJC_040 Insert
  // family's `Common` is a constructively verified pocket-prism, and it was
  // the LAST import_brep blocking those files from shipping) whose frozen
  // solid the convert-time kernel walk CONSTRUCTIVELY verified as a
  // prism of one of its planar cap faces (candidate cap extruded in the
  // kernel at convert time, volume matched to 1e-6 relative — a mis-classified
  // shape can never carry this verdict) is re-emitted analytically instead of
  // the frozen-load path: `cad.sketchOnPlane` (cap contours — line/arc segments
  // keep their curve identity, never tessellated — laid on the cap-plane frame)
  // then `cad.extrude` by the verified GLOBAL vector.
  //
  // Placement contract: the cap frame is the .brp's own (the same kernel read
  // the truth reference performs), so codegen's M8.3/H13 machinery applies the
  // Document Placement exactly once on top — the same `truth = Placement ∘
  // brep_local` contract every other feature carries (E6b-2). A gap entry (or
  // no entry — the map only lists Part::Feature/Part::MultiCommon shape
  // carriers) falls through to the existing explicit paths below; nothing here
  // changes them.
  //
  // ORDER: this branch must precede the SubShape preemption and the
  // non-whitelisted shape-carrier fallback below — `Part::Feature` is not on
  // the whitelist, so a carrier would otherwise return `cad.import_brep`
  // (shape-asset) before the rebuild plan is ever consulted, and a verified
  // prism would ship as a certain `brep-dependency` gap instead of an L2
  // `rebuilt` emission (the P2-E6 lesson inverted: the frozen path must not
  // preempt a verified parametric path either).
  // P2-R3 (Tier H acceptance, 2026-11-15): a Part::MultiCommon translates
  // SEMANTICALLY first — the boolean common of its `Shapes` members, exactly
  // like Part::MultiFuse emits `cad.union`. This strictly dominates any
  // frozen-shape rebuild: L1 parametric (members stay live code inputs) vs
  // L2 rebuilt, and it keeps the members code-consumed so the flat root
  // sweep never sweeps an upstream the document graph treats as an
  // intermediate (HJC_040 Insert: Common = intersect(Pad, Pocket); truth
  // compounds only [Common, Common001]). Only when a member fails to
  // resolve (gap/no var) does the rebuild/frozen path below take over.
  if (obj.type === 'Part::MultiCommon' && shapeCarriers?.has(obj.name)) {
    const commonShapes = propLinkList(obj, 'Shapes');
    const commonInputs = commonShapes.map(inputVar);
    if (commonShapes.length >= 2 && !commonInputs.some((i) => i === undefined)) {
      // A Part::Compound operand is a container of disjoint solids; the faijs
      // kernel's intersect does not distribute over a compound (005 Common002/
      // Common003 returned empty). Static distribution: A ∩ (B1 ∪ B2) =
      // (A ∩ B1) ∪ (A ∩ B2), emitted as pairwise intersects + union.
      if (commonShapes.length === 2 && docObjects !== undefined) {
        const compIdx = commonShapes.findIndex(
          (n) => docObjects.find((o) => o.name === n)?.type === 'Part::Compound',
        );
        if (compIdx >= 0) {
          const compName = commonShapes[compIdx]!;
          const compObj = docObjects.find((o) => o.name === compName)!;
          const members = propLinkList(compObj, 'Links');
          const memberVars = members.map(inputVar);
          const otherVar = commonInputs[1 - compIdx];
          if (members.length >= 2 && !memberVars.some((v) => v === undefined) && otherVar !== undefined) {
            const partCalls: CadCall[] = [];
            const partVars: string[] = [];
            members.forEach((m, i) => {
              const pv = `${obj.name}__part${i}`;
              partVars.push(pv);
              partCalls.push({
                out: pv, op: 'cad.intersect', source: obj.name,
                inputs: [otherVar, memberVars[i]!], params: {},
              });
              // consumption bookkeeping: the compound itself is consumed via
              // its expanded members, not as a whole.
              void m;
            });
            const finalCall: CadCall = {
              out: obj.name, op: 'cad.union', source: obj.name,
              inputs: partVars, params: {}, docConsumes: [...commonShapes],
            };
            return { kind: 'translated', calls: [...partCalls, finalCall], reason: 'common-member-decomposed' };
          }
        }
      }
      // 109: Extrude001 的冻结资产是 CompSolid（6 solids），faijs 只能把多体
      // import 成 compound；intersect 对 compound 操作数不会分布（静默空集）。
      // 静态识别多 solid 载体，退回 Common 自身冻结 Shape（同真值结果缓存），
      // 不在运行期试探分布。
      const multiSolidOperand = commonShapes.some((n) => multiSolidShapeAssets?.has(n) === true);
      if (!multiSolidOperand) {
        return {
          kind: 'translated',
          calls: [{ out: obj.name, op: 'cad.intersect', source: obj.name, inputs: commonInputs as string[], params: {} }],
          reason: 'common-intersect',
        };
      }
    }
  }
  if ((obj.type === 'Part::Feature' || obj.type === 'Part::MultiCommon') && shapeCarriers?.has(obj.name)) {
    const rebuild = partFeatureRebuilds?.get(obj.name);
    if (rebuild !== undefined && rebuild.tier !== 'gap') {
      // P2-R3: every `Link value` in the object's properties — the document
      // graph edges the truth reference uses to exclude intermediates from
      // its root compound. The rebuild emission below is SELF-CONTAINED
      // (constructed from the frozen shape), so it must carry these names as
      // bookkeeping-only docConsumes on the RESULT call: the flat root sweep
      // then consumes them exactly like export-fcstd-truth's referenced-set,
      // instead of sweeping an upstream the document treats as an
      // intermediate (HJC_040 Insert: Common's `Shapes` links Pad/Pocket,
      // truth compounds only [Common, Common001]).
      const docConsumes: string[] = [];
      for (const prop of obj.properties.values()) {
        collectLinkValues(prop, docConsumes);
      }
      const attachDocConsumes = (calls: CadCall[]): void => {
        if (docConsumes.length === 0) return;
        const result = calls.find((c) => c.out === obj.name);
        if (result !== undefined) result.docConsumes = docConsumes;
      };
      // P2-R2 face tier: a no-solid frozen shape constructively verified as a
      // planar face (or a co-planar compound of faces) re-emits as ONE
      // `cad.sketchOnPlane`: every wire contour of every face — outer and
      // hole — on the common plane frame. faijs' `organiseBlueprints`
      // re-derives the same outer/hole nesting at run time (the convert-time
      // classification mirrored its first-segment-midpoint containment
      // probe exactly), and the constructive check already re-built this
      // very blueprint in the kernel (area + centroid matched 1e-6), so the
      // emission reproduces the frozen shape by construction. The face IS
      // the result — no extrude/revolve step, the sketch var is the object.
      if (rebuild.tier === 'face') {
        const faceCalls: CadCall[] = [
          {
            out: obj.name, op: 'cad.sketchOnPlane', source: obj.name, inputs: [],
            params: {
              contours: prepareContoursForEmission(
                rebuild.contours.map((c) => ({ segments: c.segments, closed: c.closed })),
              ),
              plane: {
                origin: [...rebuild.plane.origin],
                normal: [...rebuild.plane.normal],
                xAxis: [...rebuild.plane.xAxis],
              },
            },
          },
        ];
        attachDocConsumes(faceCalls);
        return {
          kind: 'translated',
          calls: faceCalls,
          reason: 'brep-rebuilt:face',
        };
      }
      // P3-1：无实体平面 wire / edge 重建为 `sketchOnPlane(..., as:'wire')`。
      // 每条源 wire 一条 contour（line/arc/spline 保持曲线身份），多 wire 时
      // faijs 返回 wire compound；convert.ts 的同核等价门已对发射链出证。
      if (rebuild.tier === 'wire') {
        const wireCalls: CadCall[] = [
          {
            out: obj.name, op: 'cad.sketchOnPlane', source: obj.name, inputs: [],
            params: {
              contours: prepareContoursForEmission(
                rebuild.contours.map((c) => ({ segments: c.segments, closed: c.closed })),
              ),
              plane: {
                origin: [...rebuild.plane.origin],
                normal: [...rebuild.plane.normal],
                xAxis: [...rebuild.plane.xAxis],
              },
              as: 'wire',
            },
          },
        ];
        attachDocConsumes(wireCalls);
        return {
          kind: 'translated',
          calls: wireCalls,
          reason: 'brep-rebuilt:wire',
        };
      }
      // W13 (2026-01-02): raw single-edge Part::Feature (line / circle arc)
      // rebuilds as the direct analytic curve primitive. cad.circleArc's
      // angle datum is faijs circleFrame(normal), which edge-rebuild.ts
      // mirrored when deriving start/end angles from the source edge.
      if (rebuild.tier === 'edge') {
        // W14: untrimmed single-edge bspline basis curve -> exact cad.nurbsCurve
        // from the saved NURBS control data (untrimmed/non-rational/non-periodic
        // guarded in edge-rebuild.ts; failed verdicts stay L3′ shape-asset).
        const edgeCalls: CadCall[] = rebuild.kind === 'line'
          ? [{
              out: obj.name, op: 'cad.edge', source: obj.name, inputs: [], params: {},
              literals: [[...rebuild.p0], [...rebuild.p1]],
            }]
          : rebuild.kind === 'circle'
            ? [{
                out: obj.name, op: 'cad.circleArc', source: obj.name, inputs: [], params: {},
                literals: [
                  [...rebuild.center],
                  [...rebuild.normal],
                  rebuild.radius,
                  rebuild.startAngle,
                  rebuild.endAngle,
                ],
              }]
            : [{
                out: obj.name, op: 'cad.nurbsCurve', source: obj.name, inputs: [],
                params: {
                  degree: rebuild.degree,
                  poles: rebuild.poles,
                  knots: rebuild.knots,
                  multiplicities: rebuild.multiplicities,
                },
              }];
        attachDocConsumes(edgeCalls);
        return {
          kind: 'translated',
          calls: edgeCalls,
          reason: 'brep-rebuilt:edge',
        };
      }
      // A multi-solid shape rebuilds as a COMPOUND of independently verified
      // solids (any prism/revolute/pocket-prism mix): per-solid emission, then
      // cad.compound. Each member's constructive check already reproduced ITS
      // solid exactly, so the compound reproduces the frozen shape by
      // construction.
      const plans =
        rebuild.tier === 'prism' || rebuild.tier === 'revolute' || rebuild.tier === 'pocket-prism'
          || rebuild.tier === 'stacked-chamfer-prism' || rebuild.tier === 'turned-nut'
          || rebuild.tier === 'step-union'
          ? [rebuild]
          : rebuild.solids;
      const single = plans.length === 1;
      const calls: CadCall[] = [];
      const memberVars: string[] = [];
      for (let p = 0; p < plans.length; p++) {
        const plan = plans[p]!;
        const solidVar = single ? obj.name : `${obj.name}__solid${p}`;
        if (plan.tier === 'pocket-prism') {
          // P2-R3 Tier H: the verified base prism (sketchOnPlane + extrude)
          // minus the verified shelf-contour pocket cuts (sketchOnPlane +
          // extrude + cad.subtract each, cut order = the constructive check).
          const msfx = single ? '' : `${p}`;
          const capVar = `${obj.name}__cap${msfx}`;
          // the base extrude keeps its own variable; only the LAST cut result
          // takes the member's name (codegen variable uniqueness — the base
          // and the final solid must never collide).
          const baseVar = plan.pockets.length > 0 ? `${obj.name}__pbase${msfx}` : solidVar;
          calls.push(
            {
              out: capVar, op: 'cad.sketchOnPlane', source: obj.name, inputs: [],
              params: {
                contours: prepareContoursForEmission(
                  plan.contours.map((c) => ({ segments: c.segments, closed: c.closed })),
                ),
                plane: {
                  origin: [...plan.plane.origin],
                  normal: [...plan.plane.normal],
                  xAxis: [...plan.plane.xAxis],
                },
              },
            },
            {
              out: baseVar, op: 'cad.extrude', source: obj.name, inputs: [capVar],
              literals: [[plan.dir[0], plan.dir[1], plan.dir[2]]],
              params: {},
            },
          );
          // sequential subtract chain: cur − tool, the result keeps the
          // member's variable name only at the last cut.
          let curVar = baseVar;
          for (let k = 0; k < plan.pockets.length; k++) {
            const pk = plan.pockets[k]!;
            const suffix = `${msfx}_${k}`;
            const pkVar = `${obj.name}__pocket${suffix}`;
            const toolVar = `${obj.name}__ptool${suffix}`;
            const last = k === plan.pockets.length - 1;
            const outVar = last ? solidVar : `${obj.name}__pcut${suffix}`;
            calls.push(
              {
                out: pkVar, op: 'cad.sketchOnPlane', source: obj.name, inputs: [],
                params: {
                  contours: prepareContoursForEmission(
                    pk.contours.map((c) => ({ segments: c.segments, closed: c.closed })),
                  ),
                  plane: {
                    origin: [...pk.plane.origin],
                    normal: [...pk.plane.normal],
                    xAxis: [...pk.plane.xAxis],
                  },
                },
              },
              {
                out: toolVar, op: 'cad.extrude', source: obj.name, inputs: [pkVar],
                literals: [[pk.dir[0], pk.dir[1], pk.dir[2]]],
                params: {},
              },
              {
                out: outVar, op: 'cad.subtract', source: obj.name, inputs: [curVar, toolVar],
                // faijs core 布尔静默退化缓解（见 POCKET_PRISM_FUZZY）：合法实体减完全
                // 内部刀体时会返回零体积壳且不告警；显式 fuzzyValue 走 BOP Fuzzy 得到精确几何。
                // clearance:0（见 PD_CUT_CLEARANCE）另关贴面自动外扩，避免薄刀体贴面被多切一层。
                params: pdCutParams({ fuzzyValue: POCKET_PRISM_FUZZY }),
              },
            );
            curVar = outVar;
          }
        } else if (plan.tier === 'stacked-chamfer-prism') {
          // P2-R4 T-A: the rehearsal-proven stacked-section chamfered-prism
          // chain — per-slab sketchOnPlane + extrude, variadic union, then
          // ONE cad.chamfer per width group addressed by its PROVEN
          // geometric selector (R4-2: never ordinals; R4-3: exact-set
          // proof). The convert-time rehearsal (emit-rehearsal.ts) already
          // executed exactly this chain through a real CadRuntime and gated
          // vol+COM at 1e-6 — what ships here is what was proven.
          const msfx = single ? '' : `${p}`;
          const singleSlab = plan.slabs.length === 1;
          const chamfered = plan.groups.length > 0;
          // belt-and-braces: a group whose selector the rehearsal never
          // filled must not emit — the honest verdict is an explicit bake,
          // never an unproven chain (the iron rule).
          if (plan.groups.some((g) => g.selector === '')) {
            return { kind: 'baked', reason: 'stacked-chamfer-selector-unproven' };
          }
          const slabVars: string[] = [];
          for (let i = 0; i < plan.slabs.length; i++) {
            const slab = plan.slabs[i]!;
            const skVar = `${obj.name}__stack${msfx}_sk${i}`;
            // a lone unchamfered slab's extrude IS the member (terminal
            // var); everything else goes through slab vars (→ union →
            // chamfer chain).
            const outVar = singleSlab && !chamfered ? solidVar : `${obj.name}__stack${msfx}_slab${i}`;
            calls.push(
              {
                out: skVar, op: 'cad.sketchOnPlane', source: obj.name, inputs: [],
                params: {
                  contours: prepareContoursForEmission(
                    slab.contours.map((c) => ({ segments: c.segments, closed: c.closed })),
                  ),
                  plane: {
                    origin: [...slab.plane.origin],
                    normal: [...slab.plane.normal],
                    xAxis: [...slab.plane.xAxis],
                  },
                },
              },
              {
                out: outVar, op: 'cad.extrude', source: obj.name, inputs: [skVar],
                literals: [[slab.dir[0], slab.dir[1], slab.dir[2]]],
                params: {},
              },
            );
            slabVars.push(outVar);
          }
          let bodyVar = slabVars[0]!;
          if (!singleSlab) {
            // the union is an intermediate unless the chain ends here
            bodyVar = chamfered ? `${obj.name}__stack${msfx}_body` : solidVar;
            calls.push({
              out: bodyVar, op: 'cad.union', source: obj.name, inputs: slabVars, params: {},
            });
          }
          for (let g = 0; g < plan.groups.length; g++) {
            const grp = plan.groups[g]!;
            const last = g === plan.groups.length - 1;
            const outVar = last ? solidVar : `${obj.name}__stack${msfx}_chamfer${g}`;
            // faijs 0.57.1：含 OCCT 专有 %TYPE 原子的选择器字符串不能直接进
            // op 槽位（槽位没有 options 通道，会 E_SELECTOR_KERNEL_REQUIRED）。
            // 先经 cad.edges(base, selector, { kernel: 'occt' }) 生成显式
            // Selection，再把该 EntityInput 传入 chamfer。
            let edgesArg: unknown = grp.selector;
            if (selectorNeedsOcctKernel(grp.selector)) {
              const selVar = `${obj.name}__stack${msfx}_sel${g}`;
              calls.push({
                out: selVar, op: 'cad.edges', source: obj.name, inputs: [bodyVar],
                literals: [grp.selector],
                params: { kernel: 'occt' },
              });
              edgesArg = jsExpr(selVar);
            }
            calls.push({
              out: outVar, op: 'cad.chamfer', source: obj.name, inputs: [bodyVar],
              params: { edges: edgesArg, type: 'equal', width: grp.width },
            });
            bodyVar = outVar;
          }
        } else if (plan.tier === 'turned-nut') {
          // P2-R4 T-C: the rehearsal-proven turned-nut (revolve∩prism)
          // chain — the prism sketch (ALL mid-section loops, nesting
          // re-derived by organiseBlueprints) extruded the full extent,
          // the profile sketch (single closed ring contour, revolve axis
          // = the sketch's own x-axis — the proven-safe Part::Revolution
          // form) revolved 2π, then cad.intersect. The convert-time
          // rehearsal (emit-rehearsal.ts rehearseTurnedNut) already
          // executed exactly this chain through a real CadRuntime and
          // gated vol+COM at 1e-6 — what ships here is what was proven.
          const msfx = single ? '' : `${p}`;
          const prismSkVar = `${obj.name}__nut${msfx}_prism`;
          const prismVar = `${obj.name}__nut${msfx}_prismbody`;
          const profVar = `${obj.name}__nut${msfx}_profile`;
          const ringVar = `${obj.name}__nut${msfx}_ring`;
          calls.push(
            {
              out: prismSkVar, op: 'cad.sketchOnPlane', source: obj.name, inputs: [],
              params: {
                contours: prepareContoursForEmission(
                  plan.prismContours.map((c) => ({ segments: c.segments, closed: c.closed })),
                ),
                plane: {
                  origin: [...plan.prismPlane.origin],
                  normal: [...plan.prismPlane.normal],
                  xAxis: [...plan.prismPlane.xAxis],
                },
              },
            },
            {
              out: prismVar, op: 'cad.extrude', source: obj.name, inputs: [prismSkVar],
              literals: [[plan.prismDir[0], plan.prismDir[1], plan.prismDir[2]]],
              params: {},
            },
            {
              out: profVar, op: 'cad.sketchOnPlane', source: obj.name, inputs: [],
              params: {
                contours: prepareContoursForEmission(
                  [{ segments: plan.profileContour.segments, closed: plan.profileContour.closed }],
                ),
                plane: {
                  origin: [...plan.profilePlane.origin],
                  normal: [...plan.profilePlane.normal],
                  xAxis: [...plan.profilePlane.xAxis],
                },
              },
            },
            {
              // positional input profile + { axis, axisPoint, angle } — the Part::
              // Revolution form (A3 GOTCHA: never noPositionalArgs here).
              out: ringVar, op: 'cad.revolve', source: obj.name, inputs: [profVar],
              params: {
                axis: [...plan.axis],
                axisPoint: [...plan.at],
                angle: 2 * Math.PI,
              },
            },
            {
              out: solidVar, op: 'cad.intersect', source: obj.name, inputs: [prismVar, ringVar],
              params: {},
            },
          );
        } else if (plan.tier === 'step-union') {
          // P2-R4 T-B1: the rehearsal-proven step-union (4-piece prism
          // union) chain — per piece a sketchOnPlane of its closed all-line
          // polygon contour (the plan's serialized emission-frame
          // projection) + its verified extrude, then the VARIADIC
          // cad.union. The convert-time rehearsal (emit-rehearsal.ts
          // rehearseStepUnion) already executed exactly this chain through
          // a real CadRuntime and gated vol+COM at 1e-6 — what ships here
          // is what was proven.
          const msfx = single ? '' : `${p}`;
          const pieceVars: string[] = [];
          for (let i = 0; i < plan.pieces.length; i++) {
            const pc = plan.pieces[i]!;
            const skVar = `${obj.name}__su${msfx}_sk${i}`;
            const pieceVar = `${obj.name}__su${msfx}_piece${i}`;
            calls.push(
              {
                out: skVar, op: 'cad.sketchOnPlane', source: obj.name, inputs: [],
                params: {
                  contours: prepareContoursForEmission(
                        [{ segments: pc.contour.segments, closed: pc.contour.closed }],
                  ),
                  plane: {
                    origin: [...pc.plane.origin],
                    normal: [...pc.plane.normal],
                    xAxis: [...pc.plane.xAxis],
                  },
                },
              },
              {
                out: pieceVar, op: 'cad.extrude', source: obj.name, inputs: [skVar],
                literals: [[pc.dir[0], pc.dir[1], pc.dir[2]]],
                params: {},
              },
            );
            pieceVars.push(pieceVar);
          }
          calls.push({
            out: solidVar, op: 'cad.union', source: obj.name, inputs: pieceVars, params: {},
          });
        } else if (plan.tier === 'prism') {
          const capVar = single ? `${obj.name}__cap` : `${obj.name}__cap${p}`;
          calls.push(
            {
              out: capVar, op: 'cad.sketchOnPlane', source: obj.name, inputs: [],
              params: {
                contours: prepareContoursForEmission(
                  plan.contours.map((c) => ({ segments: c.segments, closed: c.closed })),
                ),
                plane: {
                  origin: [...plan.plane.origin],
                  normal: [...plan.plane.normal],
                  xAxis: [...plan.plane.xAxis],
                },
              },
            },
            {
              out: solidVar, op: 'cad.extrude', source: obj.name, inputs: [capVar],
              // the verified global extrude vector — its length IS the prism
              // height (the constructive check guarantees it), so the positional
              // vector form `cad.extrude(face, [dx, dy, dz])` needs no length.
              literals: [[plan.dir[0], plan.dir[1], plan.dir[2]]],
              params: {},
            },
          );
        } else {
          // revolute: the verified half-profile on the section-plane frame
          // (origin on the axis, xAxis ALONG it), revolved the full 2π
          // around the same axis. The profile may touch the axis with a
          // full edge (the lathe closing segment) — in-plane axis touch is
          // PROVEN SAFE at run time (taperedballnose); only the normal-axis
          // interior crossing fails (G6-2c), which this frame cannot
          // express (the axis is the sketch's own x-axis).
          const profVar = single ? `${obj.name}__profile` : `${obj.name}__profile${p}`;
          calls.push(
            {
              out: profVar, op: 'cad.sketchOnPlane', source: obj.name, inputs: [],
              params: {
                contours: prepareContoursForEmission(
                  plan.contours.map((c) => ({ segments: c.segments, closed: c.closed })),
                ),
                plane: {
                  origin: [...plan.plane.origin],
                  normal: [...plan.plane.normal],
                  xAxis: [...plan.plane.xAxis],
                },
              },
            },
            {
              // positional input profile + { axis, axisPoint, angle } — the Part::
              // Revolution form (A3 GOTCHA: never noPositionalArgs here).
              out: solidVar, op: 'cad.revolve', source: obj.name, inputs: [profVar],
              params: {
                axis: [...plan.axis],
                axisPoint: [...plan.at],
                angle: 2 * Math.PI,
              },
            },
          );
        }
        memberVars.push(solidVar);
      }
      if (!single) {
        calls.push({
          out: obj.name, op: 'cad.compound', source: obj.name, inputs: memberVars,
          noPositionalArgs: true, params: { members: memberVars },
        });
      }
      attachDocConsumes(calls);
      return {
        kind: 'translated', calls,
        reason: single
          ? plans[0]!.tier === 'prism'
            ? 'brep-rebuilt:prism'
            : plans[0]!.tier === 'pocket-prism'
              ? 'brep-rebuilt:pocket-prism'
              : plans[0]!.tier === 'stacked-chamfer-prism'
                ? 'brep-rebuilt:stacked-chamfer-prism'
                : plans[0]!.tier === 'turned-nut'
                  ? 'brep-rebuilt:turned-nut'
                  : plans[0]!.tier === 'step-union'
                    ? 'brep-rebuilt:step-union'
                    : 'brep-rebuilt:revolute'
          : 'brep-rebuilt:compound',
      };
    } else if (rebuild !== undefined && rebuild.tier === 'gap' && rebuild.reason.startsWith('emit-chain-unsupported')) {
      // P2-R4 T-A: a failed convert-time emit rehearsal is an explicit
      // verdict of its own. If the object carries its frozen Shape .brp
      // (static convert-time evidence), emit the faithful L3′ shape-asset
      // rather than dropping the feature; otherwise surface the reason.
      const rehearsalFrozen = shapeBrpFile(obj);
      if (rehearsalFrozen && shapeCarriers?.has(obj.name)) {
        return {
          kind: 'translated',
          calls: [shapeAssetCall(obj, rehearsalFrozen)],
          reason: `shape-asset: ${rebuild.reason}`,
        };
      }
      return { kind: 'baked', reason: rebuild.reason };
    }
  }
  // H7 follow-up (Body-less CAM corpus, 2026-09-20): a SubShape property whose
  // .brp member exists is the feature's own RESULT cache — the pocketed/
  // filleted geometry is already a fact delivered via assets/. shape-asset
  // beats an honest-but-useless dependency gap for Body-less files.
  //
  // C3c-2 (2026-10-02) — THAT PREMISE WAS WRONG FOR SUBTRACTIVE FEATURES.
  // `SubShape` is FreeCAD's `AddSubShape`: the TOOL the feature adds or
  // removes, not its result. On a `PartDesign::Pocket` the tool is the
  // material REMOVED, so importing it composites the cut back on as positive
  // volume. Measured over the corpus: 1028 Pockets carry both properties and
  // the two brps differ in EVERY one of them; 0 of them have a missing or
  // empty `Shape` member, so `Shape` is always available to prefer. ISO4762
  // M6x30 read SubShape (112.197, the hex socket) and reported 1423.277
  // instead of the Shape member's 1198.832.
  //
  // The lookup therefore goes through `shapeBrpFile` (Shape first, SubShape as
  // the fallback for the Body-less features that carry ONLY a SubShape —
  // hole_puzzle's Chamfer002), instead of taking SubShape unconditionally.
  //
  // P2-E6 (2026-11-12, forced-parametric plan §6 P2): the preemption now
  // applies ONLY to non-whitelisted types. Post-P1, any `cad.import_brep`
  // emission is a `brep-dependency` violation, so preempting a WHITELISTED
  // (parametrically translatable) feature can only turn a possibly-parametric
  // translation into a certain product gap. Measured on the P0 baseline
  // (out/rebuild-probe): 123 Pocket SubShape carriers across 65/300 products
  // were shadowed this way (E6, the largest single L3 entry). Whitelisted
  // features now run their parametric branch first; the frozen-asset path
  // survives only as the branch-internal `shape-asset: *-missing-* fallback`
  // (D8 honest fact, gate-rejected) and, for non-whitelisted types, here.
  // qq 2026-12-22: Part::Offset (Skin mode + Fill) on a shell source. The
  // stored .brp of Offset is the INVERTED / stale shape in some files (150:
  // PartShape12 volume −1155 vs FreeCAD-recomputed +2425), so importing it
  // poisons downstream Part::Fuse with a negative-volume input. Translate the
  // live op instead: Offset(Mode=Skin, Fill=true, Join=Arc) is thicken(source,
  // Value).
  if (obj.type === 'Part::Offset' && obj.properties.has('Source')) {
    const srcName = propLink(obj, 'Source');
    const srcVar = srcName ? inputVar(srcName) : undefined;
    const value = propNum(obj, 'Value');
    const mode = propNum(obj, 'Mode') ?? 0;
    const fill = propBool(obj, 'Fill');
    // faijs cad.thicken 对 2 面开放壳只返回壳（不填充闭合）；FreeCAD 的
    // Skin+Fill 偏置则把该壳封成实体。源是 Solid=false 的 Part::Extrusion 时
    // 冻结 Shape 才是那个实体（150：PartShape12 volume 2425.28），按 shape-asset
    // 导入，后续 draft Array/Fuse 才能继续参数化。
    const srcObj = docObjects?.find((o) => o.name === srcName);
    if (
      (srcObj?.type === 'Part::Extrusion' &&
        srcObj.properties.has('Solid') && !propBool(srcObj, 'Solid')) ||
      (srcName !== undefined && solidlessShapeAssets?.has(srcName) === true)
    ) {
      const offFrozen = shapeBrpFile(obj);
      if (offFrozen) {
        return { kind: 'translated', calls: [shapeAssetCall(obj, offFrozen)], reason: 'shape-asset: offset-of-open-shell' };
      }
    }
    if (srcVar && value !== undefined && value !== 0 && mode === 0 && fill && !propBool(obj, 'Intersection')) {
      return {
        kind: 'translated',
        calls: [{
          out: obj.name, op: 'cad.thicken', source: obj.name, inputs: [srcVar],
          params: {}, literals: [value],
        }],
        reason: 'offset-thicken',
      };
    }
  }
  // W6b-2 (2027-01-01): BOPTools SplitFeatures FeatureSlice (Split mode,
  // Tolerance=0) → cad.split(Base, Tools). FreeCAD SplitAPI.slice wraps each
  // tool in a compound and runs generalFuse + splitAggregates(piecesFromSource);
  // faijs 0.58.0 cad.split runs BRepAlgoAPI_Splitter on the base with the tool
  // solids and returns the split compound. A direct kernel probe on qq/01
  // Slice showed identical volume/bbox/face split (52478.538… + 3125.921…);
  // the conversion-time equivalence gate remains the static arbiter and
  // rewrites any mismatch to the honest L3′ shape asset.
  if (obj.type === 'Part::FeaturePython') {
    const bopAttrs = obj.properties.get('Proxy')?.children[0]?.attributes;
    if (
      bopAttrs?.['module'] === 'BOPTools.SplitFeatures' &&
      bopAttrs?.['class'] === 'FeatureSlice'
    ) {
      const mode = propEnum(obj, 'Mode');
      const tolerance = propNum(obj, 'Tolerance') ?? 0;
      if (mode === 'Split' && Math.abs(tolerance) <= 1e-12
        && surfaceShellShapeAssets?.has(obj.name) !== true) {
        const baseName = propLink(obj, 'Base');
        const baseVar = baseName ? inputVar(baseName) : undefined;
        const toolNames = propLinks(obj, 'Tools');
        const toolVars = toolNames.map((n) => inputVar(n));
        if (
          baseVar &&
          baseName !== obj.name &&
          toolNames.length > 0 &&
          toolVars.every((v): v is string => typeof v === 'string' && v.length > 0) &&
          toolNames.every((n) => n !== obj.name)
        ) {
          return {
            kind: 'translated',
            calls: [{
              out: obj.name, op: 'cad.split', source: obj.name,
              inputs: [baseVar, ...toolVars],
              params: {},
            }],
            reason: 'boptools-slice-split',
          };
        }
      }
    }
  }

  // W7b（2027-01-02）：Part::FeaturePython + BasicShapes.Shapes.TubeFeature。
  // FreeCAD 源码 makeTube：外圆柱（沿 +Z）减内圆柱（仅当 0 < inner < outer）；
  // 参数全部在 XML 属性里，静态发射 cad.cylinder / cad.subtract，零 import。
  // 非法参数/缺属性保持既有 shape-asset（有冻结 Shape 时）或 baked。
  if (obj.type === 'Part::FeaturePython') {
    const pa = obj.properties.get('Proxy')?.children[0]?.attributes;
    if (pa?.['module'] === 'BasicShapes.Shapes' && pa?.['class'] === 'TubeFeature') {
      const outer = propNum(obj, 'OuterRadius');
      const inner = propNum(obj, 'InnerRadius');
      const height = propNum(obj, 'Height');
      if (
        outer === undefined || inner === undefined || height === undefined ||
        !Number.isFinite(outer) || !Number.isFinite(inner) || !Number.isFinite(height) ||
        outer <= 0 || height <= 0 || inner < 0 || inner >= outer
      ) {
        if (shapeCarriers?.has(obj.name)) {
          return {
            kind: 'translated',
            calls: [shapeAssetCall(obj, shapeBrpFile(obj) ?? `${obj.name}.Shape.brp`)],
            reason: 'shape-asset: tube-invalid-params',
          };
        }
        return { kind: 'baked', reason: 'tube-invalid-params' };
      }
      const outerVar = `${obj.name}__outer`;
      const calls: CadCall[] = [{
        out: outerVar, op: 'cad.cylinder', source: obj.name, inputs: [],
        params: { radius: outer, height, pnt: [0, 0, 0] },
      }];
      if (inner > 0) {
        const innerVar = `${obj.name}__inner`;
        calls.push({
          out: innerVar, op: 'cad.cylinder', source: obj.name, inputs: [],
          params: { radius: inner, height, pnt: [0, 0, 0] },
        });
        calls.push({ out: obj.name, op: 'cad.subtract', source: obj.name, inputs: [outerVar, innerVar], params: {} });
      } else {
        // 无内孔：外圆柱本身就是 Tube 结果，但输出变量必须是对象名而不是辅助变量。
        calls[0]!.out = obj.name;
      }
      return { kind: 'translated', calls, reason: 'basic-tube' };
    }
  }

  // W8（2027-01-02）：ArchBuildingPart.BuildingPart → 面复合体（逐成员取面再 cad.compound）。
  // 源码与语料依据见 arch-buildingpart.ts 头注释。计划（arch-buildingpart.ts，convert.ts
  // 用 occt 内核读保存态 .brp 预计算）给出每个组内成员的顶层形状类型与逐 solid 面数；
  // 这里静态展开 cad.childShapes(solid)[0]→shell、childShapes(shell)[k]→face，
  // 输出与保存态真值同拓扑计数（0 solid / 36 face…）的 cad.compound。计划缺失/失败
  // 或成员变量未解析时保持既有 shape-asset（L3′），不运行期试探。
  {
    const pa = obj.properties.get('Proxy')?.children[0]?.attributes;
    if (pa?.['module'] === 'ArchBuildingPart' && pa?.['class'] === 'BuildingPart') {
      const plan = buildingPartPlans?.get(obj.name);
      const fallback = (why: string) => {
        if (shapeCarriers?.has(obj.name)) {
          return {
            kind: 'translated' as const,
            calls: [shapeAssetCall(obj, shapeBrpFile(obj) ?? `${obj.name}.Shape.brp`)],
            reason: `shape-asset: ${why}`,
          };
        }
        return { kind: 'baked' as const, reason: why };
      };
      if (!plan) return fallback('buildingpart-plan-missing');
      if (!plan.ok) return fallback(`buildingpart-${plan.reason}`);
      const calls: CadCall[] = [];
      const faceVars: string[] = [];
      const memberVars = plan.members.map((m) => inputVar(m.name));
      if (memberVars.some((v) => v === undefined)) return fallback('buildingpart-member-var-unresolved');
      let n = 0;
      const emitFace = (shellVar: string, k: number): void => {
        const f = `${obj.name}__bpf${n++}`;
        calls.push({ out: f, op: 'cad.childShapes', source: obj.name, inputs: [shellVar], params: { index: k } });
        faceVars.push(f);
      };
      for (let mi = 0; mi < plan.members.length; mi++) {
        const m = plan.members[mi]!;
        const mv = memberVars[mi]!;
        if (m.kind === 'solid') {
          const shell = `${obj.name}__bpsh${n++}`;
          calls.push({ out: shell, op: 'cad.childShapes', source: obj.name, inputs: [mv], params: { index: 0 } });
          for (let k = 0; k < m.faceCounts[0]!; k++) emitFace(shell, k);
        } else {
          for (let si = 0; si < m.faceCounts.length; si++) {
            const solid = `${obj.name}__bpso${n++}`;
            calls.push({ out: solid, op: 'cad.childShapes', source: obj.name, inputs: [mv], params: { index: si } });
            const shell = `${obj.name}__bpsh${n++}`;
            calls.push({ out: shell, op: 'cad.childShapes', source: obj.name, inputs: [solid], params: { index: 0 } });
            for (let k = 0; k < m.faceCounts[si]!; k++) emitFace(shell, k);
          }
        }
      }
      calls.push({
        out: obj.name, op: 'cad.compound', source: obj.name, inputs: faceVars,
        noPositionalArgs: true, params: { members: faceVars },
      });
      return { kind: 'translated', reason: 'arch-buildingpart-face-compound', calls };
    }
  }

  // W9（2027-01-02）：ArchComponent.Component 纯 Base 拷贝分支。
  // 源码：Base.Shape 去 Placement → processSubShapes（无 Additions/Subtractions 时恒等）
  // → applyShape（solid 走 removeSplitter，非 solid 原样）→ 写入 Shape 并由 M8.3 施加自身
  // Placement。转换期计划（arch-component.ts）已检查独占条件并用 occt 内核读 Base 保存态
  // `.brp` 判定是否含 solid；这里静态剥离 Base 自身 Placement（与 Draft Clone 同法），
  // solid 发射 cad.unifySameDomain，非 solid 发射 cad.clone，最后一环由 codegen M8.3 施加
  // 对象自身 Placement。计划失败/未解析保持既有 L3′ shape-asset。
  if (isArchComponentProxy(obj)) {
    const plan = archComponentPlans?.get(obj.name);
    const baseName = propLink(obj, 'Base');
    const baseObj = baseName ? docObjects?.find((o) => o.name === baseName) : undefined;
    const baseVar = baseName ? inputVar(baseName) : undefined;
    const fallback = (why: string) => {
      if (shapeCarriers?.has(obj.name)) {
        return {
          kind: 'translated' as const,
          calls: [shapeAssetCall(obj, shapeBrpFile(obj) ?? `${obj.name}.Shape.brp`)],
          reason: `shape-asset: arch-component-${why}`,
        };
      }
      return { kind: 'baked' as const, reason: `arch-component-${why}` };
    };
    if (!plan) return fallback('plan-missing');
    if (!plan.ok) return fallback(plan.reason);
    if (!baseObj || !baseVar) return fallback('base-var-unresolved');
    const basePl = placements?.get(baseName!) ?? placementOf(baseObj);
    const invBase = invertPlacement(basePl);
    const calls: CadCall[] = [];
    let cur = baseVar;
    if (!isIdentityPlacement(invBase)) {
      const unbased = `${obj.name}__unbase`;
      calls.push({
        out: unbased, op: 'cad.place', source: obj.name, inputs: [cur],
        params: { rotation: [...invBase.q], position: [...invBase.p] },
      });
      cur = unbased;
    }
    if (plan.baseHasSolids) {
      calls.push({ out: obj.name, op: 'cad.unifySameDomain', source: obj.name, inputs: [cur], params: {} });
    } else {
      calls.push({ out: obj.name, op: 'cad.clone', source: obj.name, inputs: [cur], params: {} });
    }
    return { kind: 'translated', reason: `arch-component-${plan.baseHasSolids ? 'refine' : 'copy'}`, calls };
  }

  // W10（2027-01-02）：ArchPanel._Panel 单面挤出/多 sheet compound 与同类型 CloneOf。
  // 计划已静态校验 Base 保存态单面/无 solid/法向/Thickness/Sheets，并拒绝 Offset/Wave/Material/
  // Additions/Subtractions/Axis/Host；这里只把静态计划落成 extrude(+place/compound) 或 clone。
  if (isArchPanelProxy(obj)) {
    const plan = archPanelPlans?.get(obj.name);
    const fallback = (why: string) => {
      if (shapeCarriers?.has(obj.name)) {
        return {
          kind: 'translated' as const,
          calls: [shapeAssetCall(obj, shapeBrpFile(obj) ?? `${obj.name}.Shape.brp`)],
          reason: `shape-asset: arch-panel-${why}`,
        };
      }
      return { kind: 'baked' as const, reason: `arch-panel-${why}` };
    };
    if (!plan) return fallback('plan-missing');
    if (!plan.ok) return fallback(plan.reason);
    if (plan.kind === 'clone') {
      const cloneObj = docObjects?.find((o) => o.name === plan.cloneOfName);
      const cloneVar = inputVar(plan.cloneOfName);
      if (!cloneObj || !cloneVar) return fallback('clone-var-unresolved');
      const clonePl = placements?.get(plan.cloneOfName) ?? placementOf(cloneObj);
      const invClone = invertPlacement(clonePl);
      const calls: CadCall[] = [];
      let cur = cloneVar;
      if (!isIdentityPlacement(invClone)) {
        const unbased = `${obj.name}__unbase`;
        calls.push({
          out: unbased, op: 'cad.place', source: obj.name, inputs: [cur],
          params: { rotation: [...invClone.q], position: [...invClone.p] },
        });
        cur = unbased;
      }
      calls.push({ out: obj.name, op: 'cad.clone', source: obj.name, inputs: [cur], params: {} });
      return { kind: 'translated', reason: 'arch-panel-clone', calls };
    }
    const baseObj = docObjects?.find((o) => o.name === plan.baseName);
    const baseVar = inputVar(plan.baseName);
    if (!baseObj || !baseVar) return fallback('base-var-unresolved');
    const basePl = placements?.get(plan.baseName) ?? placementOf(baseObj);
    if (!isIdentityPlacement(basePl)) return fallback('base-placement-unsupported');
    const calls: CadCall[] = [];
    const vec: [number, number, number] = [
      plan.normal[0] * plan.thickness,
      plan.normal[1] * plan.thickness,
      plan.normal[2] * plan.thickness,
    ];
    const ext0 = plan.sheets > 1 ? `${obj.name}__ext0` : `${obj.name}__ext`;
    calls.push({
      out: ext0, op: 'cad.extrude', source: obj.name, inputs: [baseVar],
      literals: [[vec[0], vec[1], vec[2]]], params: {},
    });
    if (plan.sheets === 1) {
      calls.push({ out: obj.name, op: 'cad.unifySameDomain', source: obj.name, inputs: [ext0], params: {} });
      return { kind: 'translated', reason: 'arch-panel-extrude', calls };
    }
    const members = [ext0];
    for (let i = 1; i < plan.sheets; i += 1) {
      const cpy = `${obj.name}__sheet${i}`;
      calls.push({
        out: cpy, op: 'cad.place', source: obj.name, inputs: [ext0],
        params: {
          rotation: [0, 0, 0, 1],
          position: [plan.normal[0] * plan.thickness * i, plan.normal[1] * plan.thickness * i, plan.normal[2] * plan.thickness * i],
        },
      });
      members.push(cpy);
    }
    calls.push({
      out: obj.name, op: 'cad.compound', source: obj.name, inputs: members,
      noPositionalArgs: true, params: { members },
    });
    return { kind: 'translated', reason: 'arch-panel-sheets', calls };
  }

  // W11（2027-01-02）：Draft BSpline / BezCurve 静态曲线重建。
  // BSpline Parameterization=1.0 且 Closed=false → cad.interpolateCurve(points,{periodic:false})，
  // 产物与 FreeCAD 保存态 NURBS 逐极点/节点一致；
  // BezCurve 单段开放（len(Points)-1===Degree）→ cad.nurbsCurve + cad.wireFromEdges
  // 得到与源相同的 wire 拓扑。计划失败时保持既有 L3′ shape-asset。
  if (isDraftCurveProxy(obj)) {
    const plan = draftCurvePlans?.get(obj.name);
    const fallback = (why: string) => {
      if (shapeCarriers?.has(obj.name)) {
        return {
          kind: 'translated' as const,
          calls: [shapeAssetCall(obj, shapeBrpFile(obj) ?? `${obj.name}.Shape.brp`)],
          reason: `shape-asset: draft-curve-${why}`,
        };
      }
      return { kind: 'baked' as const, reason: `draft-curve-${why}` };
    };
    if (!plan) return fallback('plan-missing');
    if (!plan.ok) return fallback(plan.reason);
    if (plan.kind === 'bspline') {
      return {
        kind: 'translated',
        reason: 'draft-bspline-interpolate',
        calls: [{
          out: obj.name, op: 'cad.interpolateCurve', source: obj.name, inputs: [],
          literals: [plan.points, { periodic: false }], params: {},
        }],
      };
    }
    const curveVar = `${obj.name}__curve`;
    return {
      kind: 'translated',
      reason: 'draft-bezcurve-nurbs',
      calls: [
        {
          out: curveVar, op: 'cad.nurbsCurve', source: obj.name, inputs: [],
          params: {
            degree: plan.degree,
            poles: plan.points,
            knots: [0, 1],
            multiplicities: [plan.degree + 1, plan.degree + 1],
          },
        },
        {
          out: obj.name, op: 'cad.wireFromEdges', source: obj.name, inputs: [curveVar], params: {},
        },
      ],
    };
  }

  // W12（2027-01-02）：Draft Wire / Draft._Wire 折线静态重建（3D 点列不再因
  // draft-draw 平面投影门槛退化为 L3′ shape-asset）。计划失败时保持既有 L3′。
  if (isDraftWireProxy(obj)) {
    const plan = draftWirePlans?.get(obj.name);
    const fallback = (why: string) => {
      if (shapeCarriers?.has(obj.name)) {
        return {
          kind: 'translated' as const,
          calls: [shapeAssetCall(obj, shapeBrpFile(obj) ?? `${obj.name}.Shape.brp`)],
          reason: `shape-asset: draft-wire-${why}`,
        };
      }
      return { kind: 'baked' as const, reason: `draft-wire-${why}` };
    };
    if (!plan) return fallback('plan-missing');
    if (!plan.ok) return fallback(plan.reason);
    if (!plan.closed || !plan.makeFace) {
      return {
        kind: 'translated',
        reason: plan.closed ? 'draft-wire-polygon-wire' : 'draft-wire-polyline',
        calls: [{
          out: obj.name, op: 'cad.wire', source: obj.name, inputs: [],
          literals: [plan.points, { closed: plan.closed }], params: {},
        }],
      };
    }
    const wireVar = `${obj.name}__wire`;
    return {
      kind: 'translated',
      reason: 'draft-wire-polygon-face',
      calls: [
        {
          out: wireVar, op: 'cad.wire', source: obj.name, inputs: [],
          literals: [plan.points, { closed: true }], params: {},
        },
        {
          out: obj.name, op: 'cad.faceFromWire', source: obj.name, inputs: [wireVar], params: {},
        },
      ],
    };
  }

  // W10（2027-01-02）：ArchStructure._Structure 纯 Base solid 拷贝/refine。
  // 计划仅在 Base 保存态含 solid 且无 CloneOf/Additions/Subtractions/Axis/Host 时成立；
  // 与 ArchComponent 同法剥离 Base 自身 Placement，solid 发射 cad.unifySameDomain，
  // 对象自身 Placement 由 codegen M8.3 施加。
  if (isArchStructureProxy(obj)) {
    const plan = archStructurePlans?.get(obj.name);
    const fallback = (why: string) => {
      if (shapeCarriers?.has(obj.name)) {
        return {
          kind: 'translated' as const,
          calls: [shapeAssetCall(obj, shapeBrpFile(obj) ?? `${obj.name}.Shape.brp`)],
          reason: `shape-asset: arch-structure-${why}`,
        };
      }
      return { kind: 'baked' as const, reason: `arch-structure-${why}` };
    };
    if (!plan) return fallback('plan-missing');
    if (!plan.ok) return fallback(plan.reason);
    const baseObj = docObjects?.find((o) => o.name === plan.baseName);
    const baseVar = inputVar(plan.baseName);
    if (!baseObj || !baseVar) return fallback('base-var-unresolved');
    const basePl = placements?.get(plan.baseName) ?? placementOf(baseObj);
    const invBase = invertPlacement(basePl);
    const calls: CadCall[] = [];
    let cur = baseVar;
    if (!isIdentityPlacement(invBase)) {
      const unbased = `${obj.name}__unbase`;
      calls.push({
        out: unbased, op: 'cad.place', source: obj.name, inputs: [cur],
        params: { rotation: [...invBase.q], position: [...invBase.p] },
      });
      cur = unbased;
    }
    calls.push({ out: obj.name, op: 'cad.unifySameDomain', source: obj.name, inputs: [cur], params: {} });
    return { kind: 'translated', reason: 'arch-structure-refine', calls };
  }

  // W8（2027-01-02）：JoinFeatures._PartJoinFeature（FreeCAD v0.16 遗留代理，
  // Mod/Part/JoinFeatures.py）。语料唯一实例 library/095 Connect（Mode=Connect，
  // Refine=false，Base=Thickness，Tool=Thickness001）：
  //   bypass  → Part.makeCompound([Base.Shape, Tool.Shape])
  //   Connect → cut1=maxVol(Base−Tool); cut2=maxVol(Tool−Base);
  //             rst = cut1.multiFuse([cut2, Tool∩Base])
  //   Embed   → cut1.fuse(Tool)；Cutout → cut1
  //   Refine=true → rst.removeSplitter()
  // shapeOfMaxVol（Compound 时取体积最大的直接子件，并列 1e-8 失败）由转换期
  // 计划（partjoin.ts）用同一 occt 内核在 Base/Tool 保存态 .brp 上执行同款 cut 后
  // 静态固定序号，这里只发射确定的布尔组合，不含运行期选择或试探；候选几何由
  // 转换期等价门禁认证，不满足（如本机内核布尔容差差 ~1e-7）即按铁律冻结回 L3′。
  if (isPartJoinProxy(obj)) {
    const mode = readPartJoinMode(obj);
    const baseName = propLink(obj, 'Base');
    const toolName = propLink(obj, 'Tool');
    const baseVar = baseName ? inputVar(baseName) : undefined;
    const toolVar = toolName ? inputVar(toolName) : undefined;
    const fallback = (why: string) => {
      if (shapeCarriers?.has(obj.name)) {
        return {
          kind: 'translated' as const,
          calls: [shapeAssetCall(obj, shapeBrpFile(obj) ?? `${obj.name}.Shape.brp`)],
          reason: `shape-asset: ${why}`,
        };
      }
      return { kind: 'baked' as const, reason: why };
    };
    if (mode === 'bypass' && baseVar && toolVar) {
      return {
        kind: 'translated',
        reason: 'partjoin-bypass-compound',
        calls: [{
          out: obj.name, op: 'cad.compound', source: obj.name, inputs: [baseVar, toolVar],
          noPositionalArgs: true, params: { members: [baseVar, toolVar] },
        }],
      };
    }
    if (!mode || !baseVar || !toolVar) return fallback(`partjoin-unresolved(${mode ?? 'no-mode'})`);
    const plan = partJoinPlans?.get(obj.name);
    if (!plan) return fallback('partjoin-plan-missing');
    if (!plan.ok) return fallback(`partjoin-${plan.reason}`);
    const refine = propBool(obj, 'Refine');
    const calls: CadCall[] = [];
    let seq = 0;
    const step = (op: string, inputs: string[], params: Record<string, unknown> = {}): string => {
      const out = `${obj.name}__join_${seq++}`;
      calls.push({ out, op, source: obj.name, inputs, params });
      return out;
    };
    const maxVol = (shapeVar: string, sel: MaxVolStep): string => {
      if (sel.kind === 'shape') return shapeVar;
      const wrap = step('cad.compound', [shapeVar], {});
      // cad.compound 的成员经 params.members 传入（inputs 仅承载消费关系）。
      const wrapCall = calls[calls.length - 1]!;
      wrapCall.noPositionalArgs = true;
      wrapCall.params = { members: [shapeVar] };
      return step('cad.childShapes', [wrap], { index: sel.index });
    };
    const cut1Var = step('cad.subtract', [baseVar, toolVar]);
    const m1 = maxVol(cut1Var, plan.cut1);
    let cur: string;
    if (mode === 'Connect') {
      if (!plan.cut2) return fallback('partjoin-plan-missing-cut2');
      const cut2Var = step('cad.subtract', [toolVar, baseVar]);
      const m2 = maxVol(cut2Var, plan.cut2);
      const common = step('cad.intersect', [toolVar, baseVar]);
      cur = step('cad.union', [m1, m2, common]);
    } else if (mode === 'Embed') {
      cur = step('cad.union', [m1, toolVar]);
    } else {
      cur = m1;
    }
    if (refine) step('cad.unifySameDomain', [cur]);
    const last = calls.pop()!;
    calls.push({ ...last, out: obj.name });
    return { kind: 'translated', reason: `partjoin-${mode.toLowerCase()}${refine ? '-refine' : ''}`, calls };
  }

  // W8（2027-01-02）：Draft PathArray（draftobjects.patharray.PathArray）。
  // 计划（patharray.ts）在转换期用 occt 内核读 PathObject 保存态路径，按 FreeCAD
  // placements_on_path 的固定数量等分规则算出每个副本相对 baseVar 的刚体变换
  // pla_i ∘ inv(Base.Placement)；Fuse=false 发射 cad.place + cad.compound，
  // 对象自身 Placement 仍由 codegen M8.3 统一施加（与保存态 Shape 含对象 Placement 一致）。
  if (isPathArrayProxy(obj)) {
    const plan = pathArrayPlans?.get(obj.name);
    const baseName = propLink(obj, 'Base');
    const baseVar = baseName ? inputVar(baseName) : undefined;
    const why = !plan ? 'missing-plan' : !plan.ok ? plan.reason : !baseVar ? 'missing-base-var' : undefined;
    if (why !== undefined || !plan || !plan.ok || baseVar === undefined) {
      if (shapeCarriers?.has(obj.name)) {
        return {
          kind: 'translated',
          calls: [shapeAssetCall(obj, shapeBrpFile(obj) ?? `${obj.name}.Shape.brp`)],
          reason: `shape-asset: patharray-${why ?? 'unresolved'}`,
        };
      }
      return { kind: 'baked', reason: `patharray-${why ?? 'unresolved'}` };
    }
    const calls: CadCall[] = [];
    const members: string[] = [];
    plan.copies.forEach((copy, idx) => {
      const rel: Placement = { p: copy.position, q: copy.rotation };
      if (idx === 0 && isIdentityPlacement(rel, 1e-12)) {
        members.push(baseVar);
      } else {
        const copyVar = `${obj.name}__copy${idx}`;
        calls.push({
          out: copyVar, op: 'cad.place', source: obj.name, inputs: [baseVar],
          params: { rotation: [...copy.rotation], position: [...copy.position] },
          keepInMain: true,
        });
        members.push(copyVar);
      }
    });
    calls.push({
      out: obj.name, op: 'cad.compound', source: obj.name, inputs: members,
      noPositionalArgs: true, params: { members },
    });
    return { kind: 'translated', calls, reason: 'patharray-placements' };
  }

  // qq 2026-12-22: Draft Array (Part::FeaturePython with ArrayType/Base,
  // Proxy "Array") has NO stored Shape file (Shape is live Python output), so
  // it fell through to python-opaque and any Part::Fuse(Base=Body,
  // Tool=Array) baked as fuse-missing-dependency (150, 涡轮叶片).
  // Polar arrays map onto cad.circularPattern with FreeCAD's own total-angle
  // step rule (same as PartDesign::PolarPattern: full 360 ⇒ Angle/count,
  // partial ⇒ Angle/(count-1)).
  if (obj.type === 'Part::FeaturePython' && obj.properties.has('ArrayType') && obj.properties.has('Base')) {
    // W8（2027-01-02）：Draft Array 静态参数化翻译。FreeCAD draftobjects/array.py
    // + draftlink.py::buildShape 的语义是：先用 Base.Placement 把 Base 的局部几何
    // 摆到世界帧得到 placements（pla_0 = Base.Placement），再对每个 pla 变形，
    // 最终 Fuse=false 时 makeCompound(各副本)、Fuse=true 时 multiFuse+removeSplitter；
    // 对象自己的 Placement 是数组整体的刚体变换（由 codegen M8.3 统一施加）。
    // 因而相对已经摆好的 baseVar（= Base.Placement · 局部几何）：
    //   ortho 副本 = 全局平移 (i·IntervalX + j·IntervalY + k·IntervalZ)（无旋转）；
    //   polar 副本 = 绕 center/axis 旋转 currangle，再全局平移 IntervalAxis·(i+1)。
    // 副本顺序按 FreeCAD rect_placements / polar_placements 的生成顺序（几何集合
    // 与旧 k/j/i 循环等价，但保持与 FreeCAD 一致便于逐项核对）。
    const fallbackAsset = (why: string) => shapeCarriers?.has(obj.name)
      ? {
          kind: 'translated' as const,
          calls: [shapeAssetCall(obj, shapeBrpFile(obj) ?? `${obj.name}.Shape.brp`)],
          reason: `shape-asset: draft-array-fallback-${why}`,
        }
      : { kind: 'baked' as const, reason: `draft-array-${why}` };
    const baseName = propLink(obj, 'Base');
    const baseVar = baseName ? inputVar(baseName) : undefined;
    if (!baseVar) return fallbackAsset('missing-base');
    const arrayType = propNum(obj, 'ArrayType') ?? 0;
    const fuse = propBool(obj, 'Fuse');
    if (arrayType === 1) {
      const count = Math.round(propNum(obj, 'NumberPolar') ?? 0);
      if (!Number.isFinite(count) || count < 0) return fallbackAsset('polar-invalid-count');
      const angle = propNum(obj, 'Angle') ?? 360;
      const axis = propVec(obj, 'Axis') ?? propVecXYZ(obj, 'Axis') ?? [0, 0, 1];
      const center = propVec(obj, 'Center') ?? propVecXYZ(obj, 'Center') ?? [0, 0, 0];
      const intervalAxis = propVec(obj, 'IntervalAxis') ?? propVecXYZ(obj, 'IntervalAxis') ?? [0, 0, 0];
      const baseObj = docObjects?.find((o) => o.name === baseName);
      const baseIsSolidless = !!baseObj && (
        baseObj.type === 'Sketcher::SketchObject' ||
        baseObj.type === 'Part::Part2DObjectPython' ||
        baseObj.type.startsWith('Surface::') ||
        solidlessShapeAssets?.has(baseObj.name) === true
      );
      // Draft Array Fuse=false 是各刚体副本的 Compound；实心 Base 且 Fuse=true 沿用
      // cad.circularPattern（对齐 2026-12-22 已认证的无保存态阵列路径），其余逐副本
      // cad.place + cad.compound。
      if (baseIsSolidless || !fuse || count <= 1) {
        const rawLen = Math.hypot(axis[0], axis[1], axis[2]);
        const ax: [number, number, number] = rawLen > 1e-12
          ? [axis[0] / rawLen, axis[1] / rawLen, axis[2] / rawLen]
          : [0, 0, 1];
        const rot = (v: readonly number[], ang: number): [number, number, number] => {
          const s = Math.sin(ang), c = Math.cos(ang);
          const dot = ax[0] * v[0]! + ax[1] * v[1]! + ax[2] * v[2]!;
          const cross: [number, number, number] = [
            ax[1] * v[2]! - ax[2] * v[1]!,
            ax[2] * v[0]! - ax[0] * v[2]!,
            ax[0] * v[1]! - ax[1] * v[0]!,
          ];
          return [
            v[0]! * c + cross[0] * s + ax[0] * dot * (1 - c),
            v[1]! * c + cross[1] * s + ax[1] * dot * (1 - c),
            v[2]! * c + cross[2] * s + ax[2] * dot * (1 - c),
          ];
        };
        const calls: CadCall[] = [];
        const members: string[] = [baseVar];
        if (count > 1) {
          const fraction = Math.abs(angle - 360) < 1e-9 ? angle / count : angle / (count - 1);
          const stepRad = fraction * DEG_TO_RAD;
          for (let k = 1; k < count; k++) {
            const ang = k * stepRad;
            const s = Math.sin(ang / 2), c = Math.cos(ang / 2);
            const q: [number, number, number, number] = [ax[0] * s, ax[1] * s, ax[2] * s, c];
            const rc = rot(center, ang);
            const shift = k;
            const pos: [number, number, number] = [
              center[0] - rc[0] + intervalAxis[0]! * shift,
              center[1] - rc[1] + intervalAxis[1]! * shift,
              center[2] - rc[2] + intervalAxis[2]! * shift,
            ];
            const copyVar = `${obj.name}__copy${k}`;
            calls.push({
              out: copyVar, op: 'cad.place', source: obj.name, inputs: [baseVar],
              params: { rotation: q, position: pos },
            });
            members.push(copyVar);
          }
        }
        calls.push({
          out: obj.name, op: 'cad.compound', source: obj.name, inputs: members,
          noPositionalArgs: true, params: { members },
        });
        return { kind: 'translated', calls, reason: baseIsSolidless ? 'draft-array-polar-nonsolid' : 'draft-array-polar-unfused' };
      }
      const stepDeg = Math.abs(angle - 360) < 1e-9 ? angle / count : angle / (count - 1);
      const stepRad = stepDeg * DEG_TO_RAD;
      return {
        kind: 'translated',
        calls: [{
          out: obj.name, op: 'cad.circularPattern', source: obj.name, inputs: [baseVar],
          params: {},
          literals: [axis, count, stepRad, center],
        }],
        reason: 'draft-array-polar-circular',
      };
    }
    if (arrayType === 0) {
      // Draft Ortho array: 副本位置 = Base.Placement ∘ (i·IntervalX + j·IntervalY + k·IntervalZ)，
      // 相对 baseVar 即全局平移 i·IntervalX + j·IntervalY + k·IntervalZ（无旋转）；
      // 副本顺序按 rect_placements：先 x 轴独立副本，再 y，再 z。Fuse=false 是各副本
      // 的 Compound；Fuse=true 才并成实体。
      const nx = Math.round(propNum(obj, 'NumberX') ?? 1);
      const ny = Math.round(propNum(obj, 'NumberY') ?? 1);
      const nz = Math.round(propNum(obj, 'NumberZ') ?? 1);
      if (!(nx >= 0 && ny >= 0 && nz >= 0)) return fallbackAsset('ortho-invalid-count');
      const ix = propVec(obj, 'IntervalX') ?? propVecXYZ(obj, 'IntervalX') ?? [0, 0, 0];
      const iy = propVec(obj, 'IntervalY') ?? propVecXYZ(obj, 'IntervalY') ?? [0, 0, 0];
      const iz = propVec(obj, 'IntervalZ') ?? propVecXYZ(obj, 'IntervalZ') ?? [0, 0, 0];
      const offsets: [number, number, number][] = [[0, 0, 0]];
      for (let xc = 0; xc < nx; xc++) {
        if (xc !== 0) offsets.push([xc * ix[0]!, xc * ix[1]!, xc * ix[2]!]);
        for (let yc = 0; yc < ny; yc++) {
          if (yc !== 0) offsets.push([xc * ix[0]! + yc * iy[0]!, xc * ix[1]! + yc * iy[1]!, xc * ix[2]! + yc * iy[2]!]);
          for (let zc = 0; zc < nz; zc++) {
            if (zc !== 0) offsets.push([
              xc * ix[0]! + yc * iy[0]! + zc * iz[0]!,
              xc * ix[1]! + yc * iy[1]! + zc * iz[1]!,
              xc * ix[2]! + yc * iy[2]! + zc * iz[2]!,
            ]);
          }
        }
      }
      const calls: CadCall[] = [];
      const members: string[] = [];
      let idx = 0;
      for (const off of offsets) {
        if (idx === 0) {
          members.push(baseVar);
        } else {
          const copyVar = `${obj.name}__copy${idx}`;
          calls.push({
            out: copyVar, op: 'cad.place', source: obj.name, inputs: [baseVar],
            params: { rotation: [0, 0, 0, 1], position: off },
          });
          members.push(copyVar);
        }
        idx++;
      }
      if (fuse && members.length > 1) {
        let acc = members[0]!;
        for (let n = 1; n < members.length; n++) {
          const next = n === members.length - 1 ? obj.name : `${obj.name}__union${n}`;
          calls.push({ out: next, op: 'cad.union', source: obj.name, inputs: [acc, members[n]!], params: {} });
          acc = next;
        }
      } else {
        calls.push({
          out: obj.name, op: 'cad.compound', source: obj.name, inputs: members,
          noPositionalArgs: true, params: { members },
        });
      }
      return { kind: 'translated', calls, reason: 'draft-array-ortho' };
    }
    return fallbackAsset(`unhandled-type-${arrayType}`);
  }
  // FreeCAD recompute failure: a feature saved as Touched whose upstream link is
  // Invalid (e.g. bwbpt19 Sketch002 "redundant constraints") fails on the truth
  // pipeline's recompute; its frozen Shape is stale from an older state. FreeCAD
  // then leaves the Body at the previous valid feature — emit nothing so the
  // chain head stays on that feature instead of importing the stale cache.
  if (obj.state?.touched && docObjects) {
    const deps: string[] = [];
    for (const prop of obj.properties.values()) collectLinkValues(prop, deps);
    const invalidDep = deps.find((d) => docObjects.some((o) => o.name === d && o.state?.invalid));
    if (invalidDep) {
      return { kind: 'preserved-only', reason: `feature-recompute-failed:invalid-dependency:${invalidDep}` };
    }
    // 2026-12-22（龙骨扫掠2版）：SubtractivePipe 标记 Touched（dirty）且无
    // Invalid 链接时，保存态 Shape 是未完成计算的残片（V≈0.046），Body 保存态
    // Shape 仍等于前一有效特征 Pad；FreeCAD 未采用该 touched 结果。静态保持
    // preserved-only，让 Body 链头停在 BaseFeature，不导入损坏的冻结 Shape。
    if (obj.type === 'PartDesign::SubtractivePipe') {
      return { kind: 'preserved-only', reason: 'feature-recompute-pending:subtractive-pipe' };
    }
  }
  // P1-2 (docs/plans/2026-12-28-import-brep-reduction-plan.md): Draft `_Clone`
  // (Part::FeaturePython, Proxy class `_Clone` module `Draft`, `Objects` LinkList
  // of 1 + `Scale` + Placement). Saved Shape = Clone.Placement ∘ Scale ∘
  // base_local (base_local = base.Placement⁻¹ ∘ base global). Emit
  // `cad.place(baseVar, base.Placement⁻¹)` → `cad.scale(..., Scale)` →
  // `cad.clone(...)`; codegen M8.3 then applies the Clone's own Placement (the
  // verdict is no longer a pre-placed .brp import). The convert-time equivalence
  // gate certifies the candidate against the frozen Shape; a mismatch freezes
  // the object back to its L3′ shape-asset. Multi-object / non-positive-scale /
  // unresolvable-base clones fall through to the existing shape-asset route.
  if (obj.type === 'Part::FeaturePython') {
    const proxyAttrs = obj.properties.get('Proxy')?.children[0]?.attributes;
    const proxyModule = proxyAttrs?.['module'];
    const proxyClass = proxyAttrs?.['class'];
    // FreeCAD 0.21+/1.x aliases: legacy Draft._Clone (module 'Draft' or unset,
    // class '_Clone') and new draftobjects.clone.Clone share one implementation
    // (draftobjects/clone.py `_Clone = Clone`). Both persist Objects/Scale/Fuse
    // and the clone's own Placement; current corpus has single-object/unfused
    // instances only, multi-object clones still fall through to shape-asset.
    const isDraftCloneProxy =
      (proxyClass === '_Clone' && (proxyModule === undefined || proxyModule === 'Draft')) ||
      (proxyClass === 'Clone' && proxyModule === 'draftobjects.clone');
    if (isDraftCloneProxy && docObjects) {
      const members = propLinkList(obj, 'Objects');
      if (members.length === 1) {
        const baseName = members[0]!;
        const baseObj = docObjects.find((o) => o.name === baseName);
        const baseVar = inputVar(baseName);
        const scale = propVecXYZ(obj, 'Scale') ?? propVec(obj, 'Scale') ?? [1, 1, 1];
        const scalePositive = scale.every((v) => Number.isFinite(v) && v > 0);
        if (baseObj && baseVar && baseName !== obj.name && scalePositive) {
          const basePl = placements?.get(baseName) ?? placementOf(baseObj);
          const invBase = invertPlacement(basePl);
          const calls: CadCall[] = [];
          let cur = baseVar;
          if (!isIdentityPlacement(invBase)) {
            const unbased = `${obj.name}__unbase`;
            calls.push({
              out: unbased, op: 'cad.place', source: obj.name, inputs: [cur],
              params: { rotation: [...invBase.q], position: [...invBase.p] },
            });
            cur = unbased;
          }
          if (scale.some((v) => Math.abs(v - 1) > 1e-12)) {
            const scaled = `${obj.name}__scaled`;
            calls.push({
              out: scaled, op: 'cad.scale', source: obj.name, inputs: [cur],
              params: { factor: [scale[0], scale[1], scale[2]] },
            });
            cur = scaled;
          }
          calls.push({ out: obj.name, op: 'cad.clone', source: obj.name, inputs: [cur], params: {} });
          return { kind: 'translated', calls, reason: 'draft-clone' };
        }
      }
    }
  }
  // W6 阶段 2（docs/analysis/2026-12-30-python-proxy-usage-analysis.md A 类条件项）：
  // CompoundFilter (Part::FeaturePython, Proxy=CompoundTools.CompoundFilter._CompoundFilter)
  // specific items 模式。转换期预计算计划（compound-filter.ts）已用 occt 内核核过
  // Base 保存态是同质子件复合体且 items 全部落在子件数内；这里只做确定性发射：
  //   单选中项 → cad.childShapes(Base)[idx]（FreeCAD 单子项直接取该子形状）
  //   多选中项 → 逐项取子件再 cad.compound({ members })（FreeCAD makeCompound(rst)）
  // 缺计划/计划失败：保持对象自身保存态 Shape 的 L3′ shape-asset（不静默丢弃）。
  if (obj.type === 'Part::FeaturePython' && isCompoundFilterProxy(obj)) {
    const plan = compoundFilterPlans?.get(obj.name);
    if (!plan || !plan.ok) {
      const why = plan ? plan.reason : 'compound-filter-plan-missing';
      if (shapeCarriers?.has(obj.name)) {
        return {
          kind: 'translated',
          calls: [shapeAssetCall(obj, shapeBrpFile(obj) ?? `${obj.name}.Shape.brp`)],
          reason: `shape-asset: ${why}`,
        };
      }
      return { kind: 'baked', reason: why };
    }
    const baseName = propLink(obj, 'Base');
    const baseVar = baseName ? inputVar(baseName) : undefined;
    if (!baseName || !baseVar) {
      const why = `compound-filter-base-var-unresolved:${baseName ?? 'none'}`;
      if (shapeCarriers?.has(obj.name)) {
        return {
          kind: 'translated',
          calls: [shapeAssetCall(obj, shapeBrpFile(obj) ?? `${obj.name}.Shape.brp`)],
          reason: `shape-asset: ${why}`,
        };
      }
      return { kind: 'baked', reason: why };
    }
    const selected = plan.selected;
    if (plan.selectBaseSelf) {
      // Base 保存态是「单 solid 的 compound」。faijs import_brep 会把它解包成
      // solid，而原生建模 op 可能保留 compound；用单成员 compound 包一层再
      // childShapes[0] 取回其唯一 solid，两种运行态都得到确定性的 solid 结果，
      // 等同 FreeCAD 对单子件 solid 的选择。
      const baseTmp = `${obj.name}__cfbase`;
      return {
        kind: 'translated',
        calls: [
          {
            out: baseTmp, op: 'cad.compound', source: obj.name, inputs: [baseVar],
            noPositionalArgs: true, params: { members: [baseVar] },
          },
          {
            out: obj.name, op: 'cad.childShapes', source: obj.name, inputs: [baseTmp],
            params: { index: 0 },
          },
        ],
        reason: 'compound-filter-specific-item',
      };
    }
    if (plan.preNormalizeSolid) {
      // Base 保存态本身是 solid：先把 BaseVar（可能是 solid，也可能是被原生布尔
      // 包成单 solid 的 compound）规范化为确定性的 solid，再取 FreeCAD 直接
      // 子件（solid→shell）。
      const baseTmp = `${obj.name}__cfbase`;
      const solidTmp = `${obj.name}__cfsolid`;
      const calls: CadCall[] = [
        {
          out: baseTmp, op: 'cad.compound', source: obj.name, inputs: [baseVar],
          noPositionalArgs: true, params: { members: [baseVar] },
        },
        {
          out: solidTmp, op: 'cad.childShapes', source: obj.name, inputs: [baseTmp],
          params: { index: 0 },
        },
      ];
      if (selected.length === 1) {
        calls.push({
          out: obj.name, op: 'cad.childShapes', source: obj.name, inputs: [solidTmp],
          params: { index: selected[0]! },
        });
        return { kind: 'translated', calls, reason: 'compound-filter-specific-item' };
      }
      const memberVars: string[] = [];
      for (let k = 0; k < selected.length; k++) {
        const v = `${obj.name}__cf${k}`;
        calls.push({
          out: v, op: 'cad.childShapes', source: obj.name, inputs: [solidTmp],
          params: { index: selected[k]! },
        });
        memberVars.push(v);
      }
      calls.push({
        out: obj.name, op: 'cad.compound', source: obj.name, inputs: memberVars,
        noPositionalArgs: true, params: { members: memberVars },
      });
      return { kind: 'translated', calls, reason: 'compound-filter-specific-items' };
    }
    if (selected.length === 1) {
      return {
        kind: 'translated',
        calls: [{
          out: obj.name, op: 'cad.childShapes', source: obj.name, inputs: [baseVar],
          params: { index: selected[0]! },
        }],
        reason: 'compound-filter-specific-item',
      };
    }
    const calls: CadCall[] = [];
    const memberVars: string[] = [];
    for (let k = 0; k < selected.length; k++) {
      const v = `${obj.name}__cf${k}`;
      calls.push({
        out: v, op: 'cad.childShapes', source: obj.name, inputs: [baseVar],
        params: { index: selected[k]! },
      });
      memberVars.push(v);
    }
    calls.push({
      out: obj.name, op: 'cad.compound', source: obj.name, inputs: memberVars,
      noPositionalArgs: true, params: { members: memberVars },
    });
    return { kind: 'translated', calls, reason: 'compound-filter-specific-items' };
  }
  if (!isWhitelisted(obj.type) && shapeCarriers?.has(obj.name) && obj.properties.has('SubShape')) {
    // The result cache is a real, addressable solid: downstream features
    // (Fillet Base→Pocket, Cut Base→…) must resolve it as a variable, so the
    // verdict emits a real load call instead of zero calls (hole_puzzle
    // GOTCHA: zero-call objects got no codegen variable and consumers gapped
    // with fillet-missing-base / cut-missing-dependency).
    const assetFile = shapeBrpFile(obj) ?? `${obj.name}.SubShape.brp`;
    return {
      kind: 'translated',
      calls: [shapeAssetCall(obj, assetFile)],
      reason: 'shape-asset',
    };
  }
  if (!isWhitelisted(obj.type)) {
    // GOTCHA (EngineBlock corpus, 2026-09-20): Shape-asset evidence PRECEDES
    // python-opaque. Draft circles carry Proxy (python evidence) AND a real
    // Shape .brp member; python-opaque baked them silently and downstream
    // Part::Extrusion gapped with extrusion-missing-base. Geometry is an
    // existing fact — import it.
    if (shapeCarriers?.has(obj.name)) {
      const assetFile = shapeBrpFile(obj) ?? `${obj.name}.Shape.brp`;
      return {
        kind: 'translated',
        calls: [shapeAssetCall(obj, assetFile)],
        reason: 'shape-asset',
      };
    }
    // H10: property-evidenced Python features bake legitimately (C4) —
    // auditMapping renames this reason to `python-baked`. Everything else is
    // a plain translation gap.
    if (isPythonOpaque(obj)) return { kind: 'baked', reason: 'python-opaque' };
    // H7 first cut: a Part::Feature is a pure Shape carrier (corpus probe:
    // property surface is Shape [+ShapeMaterial] only; geometry lives in the
    // ZIP's .brp member). With shape evidence there is nothing to translate —
    // the geometry is delivered via assets/ (build-fai-zip M2.3 already copies
    // it), so record `translated` with no cad calls. Without evidence it is an
    // explicit gap, never a silent bake.
    if (obj.type === 'Part::Feature') {
      if (shapeCarriers?.has(obj.name)) return { kind: 'translated', calls: [], reason: 'shape-asset' };
      return { kind: 'baked', reason: 'shape-asset-missing' };
    }
    return { kind: 'baked', reason: `type-not-whitelisted: ${obj.type}` };
  }
  /**
   * Map FreeCAD Part::Sweep `Transition` (enum index or label) → faijs
   * sweepAdvanced `transitionMode`.
   *
   * FreeCAD enum order (wiki "Part Sweep" → DataTransition, verified
   * 2026-10-14): **Transformed(0) / Right corner(1) / Round corner(2)** —
   * corpus-verified storage form is the INTEGER index (268 features:
   * 0×5, 1×210, 2×53; `Mode` is absent on every feature — orientation lives
   * in the separate `Frenet` bool property, not a Mode enum).
   *
   * GOTCHA — the 2026-10-03 mapping ('1'→transformed, '2'→round) was wrong on
   * BOTH counts: it labeled Right corner as Transformed, and 'round' is not
   * even a valid faijs name. faijs 0.33.2 (sweepFns.js SWEEP_TRANSITION_CODE)
   * accepts 'transformed'(0) / 'rightCorner'(1) / 'roundCorner'(2), plus the
   * legacy alias 'right' (== the kernel-default Transformed).
   */
  function normalizeSweepTransition(raw: string | undefined): 'right' | 'rightCorner' | 'roundCorner' | undefined {
    // Absent = FreeCAD default = Transformed = the kernel default → 'right'.
    if (raw === undefined) return 'right';
    if (raw === '0' || raw === 'Transformed') return 'right';
    if (raw === '1' || raw === 'Right corner' || raw === 'RightCorner') return 'rightCorner';
    if (raw === '2' || raw === 'Round corner' || raw === 'RoundCorner') return 'roundCorner';
    return undefined; // unmapped label → caller bakes honestly, never a silent default
  }

  // `out` is the source object's own name. The M5 codegen uses it verbatim as
  // the generated variable name (sanitized by emitVar) — faijs variable names
  // are ANY legal JS identifier, never a `partN` counter. `partN` is only a
  // UI-layer detail (lang/allocate-id.ts derivePartName) and must not be
  // depended on here.
  const out = obj.name;
  switch (obj.type) {
    case 'Part::Box': {
      const l = propNum(obj, 'Length') ?? 0;
      const w = propNum(obj, 'Width') ?? 0;
      const h = propNum(obj, 'Height') ?? 0;
      // FCStd Box: corner at Placement, extends +X/+Y/+Z
      const [x, y, z] = placementPos(obj);
      return {
        kind: 'translated',
        calls: [{
          out, op: 'cad.box', source: obj.name, inputs: [],
          // P0-1: FCStd Box 的角点在 Placement、沿 +X/+Y/+Z 延伸，等价于
          // faijs box 的「min corner 在 pnt」缺省语义；`centered` / 旧 `at`
          // 均已不在 0.52 对象键契约内（E_ARGS_REMOVED / parser 闭键校验）。
          // 要居中/贴面用 `cad.alignTo(...)` 表达式。
          // P1-B (2026-12-19, parity §8.7-B): FCStd Length=X / Width=Y, while
          // faijs `cad.box` is width=X / depth=Y. The old code wrote
          // width=w, depth=l (swapped); volume/area are invariant under L↔W,
          // so only the outer frame showed it (xtal-2016 xMax 0.8 vs 0.5;
          // T-slot nut y 13.5 vs 7). Map axes directly.
          params: { width: l, depth: w, height: h, pnt: [x, y, z] },
        }],
        reason: 'box',
      };
    }
    case 'PartDesign::Thickness': {
      const base = propLinkSub(obj, 'Base');
      const baseVar = base ? inputVar(base.obj) : undefined;
      if (!base || !baseVar || base.subs.length === 0) {
        return frozenShapeFallback(obj, shapeCarriers, 'thickness-missing-base');
      }
      const faces = parseFaceSubs(base.subs);
      const value = propNum(obj, 'Value');
      if (!faces || value === undefined || !(value > 0)) {
        return frozenShapeFallback(obj, shapeCarriers, 'thickness-unsupported-params');
      }
      const join = propNum(obj, 'Join') ?? 0;
      const joinType = join === 1 ? 'intersection' : (join === 0 || join === 2) ? 'arc' : undefined;
      if (joinType === undefined) {
        return frozenShapeFallback(obj, shapeCarriers, `thickness-unsupported-join:${join}`);
      }
      // FreeCAD Thickness.Reversed=true 表示向实体内部偏置；faijs shell
      // `outward` 默认 false（向内），只在不 Reversed 时向外。
      const outward = !propBool(obj, 'Reversed');
      const openFaces = faceEntityArgs(baseVar, faces);
      const slotErr = topologySlotError(openFaces, 'face', 'openFaces');
      if (slotErr) return frozenShapeFallback(obj, shapeCarriers, slotErr);
      return {
        kind: 'translated',
        calls: [{
          out, op: 'cad.shell', source: obj.name, inputs: [baseVar],
          params: { openFaces, thickness: value, joinType, outward },
        }],
        reason: 'pd-thickness-shell',
      };
    }
    case 'Part::Thickness': {
      const facesProp = propLinkSub(obj, 'Faces');
      const baseVar = facesProp ? inputVar(facesProp.obj) : undefined;
      if (!facesProp || !baseVar || facesProp.subs.length === 0) {
        return frozenShapeFallback(obj, shapeCarriers, 'thickness-missing-base');
      }
      const faces = parseFaceSubs(facesProp.subs);
      const signed = propNum(obj, 'Value');
      if (!faces || signed === undefined || signed === 0) {
        return frozenShapeFallback(obj, shapeCarriers, 'thickness-unsupported-params');
      }
      const join = propNum(obj, 'Join') ?? 0;
      const joinType = join === 1 ? 'intersection' : (join === 0 || join === 2) ? 'arc' : undefined;
      if (joinType === undefined) {
        return frozenShapeFallback(obj, shapeCarriers, `thickness-unsupported-join:${join}`);
      }
      const openFaces = faceEntityArgs(baseVar, faces);
      const slotErr = topologySlotError(openFaces, 'face', 'openFaces');
      if (slotErr) return frozenShapeFallback(obj, shapeCarriers, slotErr);
      return {
        kind: 'translated',
        calls: [{
          out, op: 'cad.shell', source: obj.name, inputs: [baseVar],
          params: {
            openFaces,
            thickness: Math.abs(signed),
            joinType,
            outward: signed > 0,
          },
        }],
        reason: 'thickness-shell',
      };
    }
    case 'Part::Cylinder': {
      const r = propNum(obj, 'Radius') ?? 0;
      const h = propNum(obj, 'Height') ?? 0;
      const [x, y, z] = placementPos(obj);
      const angle = propNum(obj, 'Angle') ?? 360;
      if (angle !== 360) {
        // P1.7 (2026-09-28, 28BYJ-48 corpus): same frozen-result fallback as
        // the sphere branch — a partial-angle cylinder bakes with no variable
        // and cascades cut/fuse-missing-dependency downstream. With its frozen
        // Shape present, import it as a shape-asset (D8: honest fact).
        if (shapeCarriers?.has(obj.name)) {
          return {
            kind: 'translated',
            calls: [shapeAssetCall(obj, shapeBrpFile(obj) ?? `${obj.name}.Shape.brp`)],
            reason: 'shape-asset: cylinder-partial-angle fallback',
          };
        }
        return { kind: 'baked', reason: 'cylinder-partial-angle' };
      }
      return {
        kind: 'translated',
        calls: [{
          out, op: 'cad.cylinder', source: obj.name, inputs: [],
          // P0-1: FCStd Cylinder 的底面圆心在 Placement、沿 +Z 拉伸，等价于
          // faijs cylinder 的「base center 在 pnt」缺省语义；`centered` / 旧 `at`
          // 均已不在 0.52 对象键契约内。
          params: { radius: r, height: h, pnt: [x, y, z] },
        }],
        reason: 'cylinder',
      };
    }
    case 'PartDesign::FeatureBase': {
      // P1-6 (2026-12-29, revised): FreeCAD's legacy BaseFeature wrapper adopts
      // the BaseFeature's geometry with its OWN Placement as the global frame:
      // saved Shape = base shape transformed by Δ = P_fb ∘ P_base⁻¹. Identity
      // is only the special case Δ = I; when P_fb = P_base a bare clone is
      // already exact, and when they differ we emit cad.clone + cad.place(Δ)
      // exactly like FreeCAD applies the wrapper placement. (Codegen M8.3 does
      // NOT place PartDesign::* own Placement — ownPlacementIgnored — and
      // FeatureBase has no sketch link, so this branch is the single place
      // authority.) Missing / self references keep the frozen shape asset.
      const base = propLink(obj, 'BaseFeature');
      const baseVar = base && base !== obj.name ? inputVar(base) : undefined;
      if (!baseVar || !base) {
        return frozenShapeFallback(obj, shapeCarriers, 'featurebase-missing-base');
      }
      const fbPl = placements?.get(obj.name) ?? placementOf(obj);
      const baseObj = docObjects?.find((o) => o.name === base);
      // Base variable is the base object's document-framed output: for a
      // PartDesign::Body the codegen routing wires cross-Body references to
      // the module terminal (`<Body>_out` / `assembly`, which already carries
      // the Body Placement); other bases resolve to variables with their own
      // Placement baked. Either way the saved FeatureBase shape is
      // P_fb ∘ P_base⁻¹ applied to that variable.
      const basePl = placements?.get(base) ?? (baseObj ? placementOf(baseObj) : undefined);
      if (!basePl) {
        if (!isIdentityPlacement(fbPl)) {
          return frozenShapeFallback(obj, shapeCarriers, 'featurebase-missing-base-placement');
        }
      }
      const delta = basePl ? composePlacement(fbPl, invertPlacement(basePl)) : ({ p: [0, 0, 0], q: [0, 0, 0, 1] } as Placement);
      if (isIdentityPlacement(delta)) {
        return {
          kind: 'translated',
          calls: [{ out, op: 'cad.clone', source: obj.name, inputs: [baseVar], params: {} }],
          reason: 'featurebase-clone',
        };
      }
      const rawVar = `${out}__raw`;
      return {
        kind: 'translated',
        calls: [
          { out: rawVar, op: 'cad.clone', source: obj.name, inputs: [baseVar], params: {} },
          {
            out, op: 'cad.place', source: obj.name, inputs: [rawVar],
            params: {
              rotation: [...delta.q] as [number, number, number, number],
              position: [...delta.p] as [number, number, number],
            },
          },
        ],
        reason: 'featurebase-clone-place',
      };
    }
    case 'PartDesign::ShapeBinder':
    case 'PartDesign::SubShapeBinder': {
      // S2（docs/plans/2026-12-29-static-subelement-edge-lineage-plan.md §4）：
      // FreeCAD 的 ShapeBinder/SubShapeBinder 只是在 Body 外框内对 Support 的
      // 引用（PartDesign 特征的 Placement 不参与形状）：
      //   · 单目标整对象引用 ⇒ cad.clone(targetVar)（独立 TShape，参与 root/组
      //     时不被 compound 按 TShape 去重吞掉）；
      //   · 单目标单一显式 FaceN/EdgeN/VertexN ⇒ StaticSubelementVerdict 证明后
      //     发射 cad.faceN/edgeN/vertexN(targetVar, N)（direct-import 或 S1b
      //     全序列签名序号见证，绝不在无见证时猜序号）；
      //   · 其余一切形态（空/多目标 Support、多子元素、Body 非 Tip 路径、
      //     SubShapeBinder MakeFace 边成面/整对象、非默认 BindMode/Fuse）显式
      //     回退冻结 Shape 资产 L3′，reason 写具体原因。
      const isSubBinder = obj.type === 'PartDesign::SubShapeBinder';
      const fallback = (why: string): TranslateVerdict =>
        frozenShapeFallback(obj, shapeCarriers, why);
      const binding = propLinkSubEntries(obj, 'Support');
      if (!binding || binding.length === 0) {
        return fallback('binder-empty-support');
      }
      const isMultiBinding = !binderStaticDisabled && (binding.length > 1
        || binding.some((e) => (e.sub ?? '').includes('/')));
      if (binderStaticDisabled && binding.length > 1) {
        return fallback(`binder-multi-support-unsupported:${binding.length}`);
      }
      if (binderStaticDisabled) {
        const rawDisabled = (binding[0]?.sub ?? '').trim();
        if (rawDisabled.includes('/')) {
          return fallback(`binder-multi-subselection-unsupported:${rawDisabled.slice(0, 40)}`);
        }
      }
      if (isSubBinder) {
        const bindMode = propNum(obj, 'BindMode');
        if (bindMode !== undefined && bindMode !== 0) {
          return fallback(`subshapebinder-bindmode-unsupported:${bindMode}`);
        }
        if (propBool(obj, 'Fuse')) {
          return fallback('subshapebinder-fuse-unsupported');
        }
      }
      if (isMultiBinding) {
        // P1-6（2026-12-30）：多 Support / 多子元素 Binder = 所选子形状的
        // compound（FreeCAD ShapeBinder/SubShapeBinder 的参考语义）。转换期逐项
        // 静态解析：整对象引用发 cad.clone(target)；FaceN/EdgeN/VertexN 必须由
        // resolveSubelement 证明（direct import 同核序号或参数化全序列签名见证，
        // 无见证不猜序号）。SubShapeBinder MakeFace=true 的边选择只在该 Binder
        // 保存态 .brp 被转换期证为「零 solid/face/shell 的纯边复合体」
        // （binderEdgeOnlyNames，MakeFace 未成面）时才允许；整对象 MakeFace 仍
        // 保守回退。每项先建中间变量，最后 cad.compound({ members })。
        const isSubBinderMulti = isSubBinder;
        const makeFace = isSubBinderMulti
          ? (!obj.properties.has('MakeFace') || propBool(obj, 'MakeFace'))
          : false;
        const specs: {
          targetVar: string;
          whole: boolean;
          op?: 'occt.faceN' | 'occt.edgeN' | 'occt.vertexN';
          ordinal?: number;
          evidence?: string;
        }[] = [];
        for (const ent of binding) {
          const raw = (ent.sub ?? '').trim();
          const leaves = raw === '' ? [''] : raw.split('/').map((s) => s.trim()).filter((s) => s.length > 0);
          if (leaves.length === 0) return fallback('binder-empty-support');
          for (const leafRaw of leaves) {
            const targetObjName = ent.obj;
            let leaf = leafRaw;
            const dot = leaf.indexOf('.');
            if (dot >= 0) {
              const owner = leaf.slice(0, dot);
              const rest = leaf.slice(dot + 1);
              if (rest.includes('.')) return fallback(`binder-subpath-unparsed:${leafRaw.slice(0, 40)}`);
              const ownerObj = docObjects?.find((o) => o.name === ent.obj);
              if (!ownerObj || ownerObj.type !== 'PartDesign::Body') {
                return fallback(`binder-subpath-unsupported:${ent.obj}.${leafRaw.slice(0, 40)}`);
              }
              const tip = ownerObj.properties.get('Tip')?.children[0]?.attributes['value'];
              if (!tip || owner !== tip) {
                return fallback(`binder-subpath-not-body-tip:${ent.obj}.${leafRaw.slice(0, 40)}`);
              }
              leaf = rest;
            }
            const targetVar = inputVar(targetObjName);
            if (!targetVar) return fallback(`binder-target-untranslated:${targetObjName}`);
            const targetObj = docObjects?.find((o) => o.name === targetObjName);
            if (targetObj && targetObj.type !== 'PartDesign::Body') {
              // Part::Cut/Part::Boolean 这类中间布尔结果不是 root；展开 Binder
              // 引用会强制把它的上游 shape-asset 一起拉进模块（日月同辉：
              // Cut+Extrude 各 +1，总 import 12→14）。转换期无法证明它们
              // 已由其他 root 消费 ⇒ 不展开，保持 L3′。
              if (/^Part::(Cut|Common|Fuse|MultiFuse|MultiCommon|Extrusion|Compound)$/.test(targetObj.type)) {
                return fallback(`binder-target-boolean-dependency-unsupported:${targetObjName}`);
              }
              // 目标若是某个 Body 的非 Tip 中间特征，展开 Binder 引用会把该
              // 中间特征（及其上游）重新拉进模块消费图，导致该模块新增
              // import_brep（qq/日月同辉 Body003/004：Cut+Extrude 各 +1，
              // 总 import 12→14）。这类目标只在已由其他 root 消费时安全，
              // 转换期无从确认 ⇒ 保守回退 L3′，绝不新增 import_brep。
              const ownerBody = (docObjects ?? []).find((o) => {
                if (o.type !== 'PartDesign::Body') return false;
                const list = o.properties.get('Model')?.children[0] ?? o.properties.get('Group')?.children[0];
                return (list?.children ?? []).some((c) => c.attributes['value'] === targetObjName);
              });
              if (ownerBody) {
                const tip = ownerBody.properties.get('Tip')?.children[0]?.attributes['value'];
                if (tip && tip !== targetObjName) {
                  return fallback(`binder-target-body-intermediate:${targetObjName}`);
                }
              }
            }
            if (leaf === '') {
              if (targetObj?.type === 'Sketcher::SketchObject') {
                return fallback(`binder-sketch-whole-unsupported:${targetObjName}`);
              }
              if (isSubBinderMulti && makeFace
              && !(binderWholeCloneProofNames?.has(obj.name) ?? false)) {
                return fallback('subshapebinder-makeface-whole-unsupported');
              }
              specs.push({ targetVar, whole: true });
              continue;
            }
            const mm = /^(Face|Edge|Vertex)(\d+)$/.exec(leaf);
            if (!mm) return fallback(`binder-sub-unparsed:${leaf.slice(0, 40)}`);
            const elementType = mm[1] === 'Face' ? 'face' as const : mm[1] === 'Edge' ? 'edge' as const : 'vertex' as const;
            const ordinal = Number(mm[2]);
            if (!Number.isInteger(ordinal) || ordinal < 1) {
              return fallback(`binder-sub-invalid-ordinal:${leaf}`);
            }
            if (isSubBinderMulti && makeFace && elementType === 'edge'
              && !(binderEdgeOnlyNames?.has(obj.name) ?? false)) {
              return fallback('subshapebinder-makeface-edge-unsupported');
            }
            if (!resolveSubelement) {
              return fallback(`binder-subshape-unproven:target-ordinal-unproven:${targetObjName}`);
            }
            const verdict = resolveSubelement({
              targetVar, targetName: targetObjName, elementType, ordinal, directImport: false,
            });
            if (verdict.kind !== 'shape-expression') {
              return fallback(`binder-subshape-unproven:${verdict.reason}`);
            }
            specs.push({
              targetVar,
              whole: false,
              op: elementType === 'face' ? 'occt.faceN' : elementType === 'vertex' ? 'occt.vertexN' : 'occt.edgeN',
              ordinal,
              evidence: verdict.evidence,
            });
          }
        }
        if (specs.length === 0) return fallback('binder-empty-support');
        const calls: CadCall[] = [];
        const memberVars: string[] = [];
        for (let i = 0; i < specs.length; i++) {
          const sp = specs[i]!;
          const v = specs.length === 1 ? out : `${out}__m${i}`;
          if (sp.whole) {
            calls.push({ out: v, op: 'cad.clone', source: obj.name, inputs: [sp.targetVar], params: {} });
          } else {
            calls.push({
              out: v, op: sp.op!, source: obj.name, inputs: [sp.targetVar],
              literals: [sp.ordinal!], params: {},
            });
          }
          memberVars.push(v);
        }
        const tag = isSubBinder ? 'subshapebinder' : 'shapebinder';
        if (specs.length === 1) {
          return { kind: 'translated', calls, reason: `${tag}-multi-single` };
        }
        calls.push({
          out, op: 'cad.compound', source: obj.name, inputs: memberVars,
          noPositionalArgs: true, params: { members: memberVars },
        });
        return { kind: 'translated', calls, reason: `${tag}-multi-compound:${specs.length}` };
      }
      const entry = binding[0]!;
      const rawSub = (entry.sub ?? '').trim();
      if (rawSub.includes('/')) {
        return fallback(`binder-multi-subselection-unsupported:${rawSub.slice(0, 40)}`);
      }
      if (isSubBinder) {
        const makeFace = !obj.properties.has('MakeFace') || propBool(obj, 'MakeFace');
        // 空/整对象 Support 在 MakeFace=true 下的成面语义（尤其 Sketch/开放
        // 线框）没有静态判据：保持 L3′。
        if (rawSub === '' && makeFace
          && (binderStaticDisabled || !(binderWholeCloneProofNames?.has(obj.name) ?? false))) {
          return fallback('subshapebinder-makeface-whole-unsupported');
        }
      }
      const dot = rawSub.indexOf('.');
      const targetObjName = entry.obj;
      let leaf = rawSub;
      if (dot >= 0) {
        const owner = rawSub.slice(0, dot);
        const rest = rawSub.slice(dot + 1);
        if (rest.includes('.')) return fallback(`binder-subpath-unparsed:${rawSub.slice(0, 40)}`);
        const ownerObj = docObjects?.find((o) => o.name === entry.obj);
        if (!ownerObj || ownerObj.type !== 'PartDesign::Body') {
          return fallback(`binder-subpath-unsupported:${entry.obj}.${rawSub.slice(0, 40)}`);
        }
        const tip = ownerObj.properties.get('Tip')?.children[0]?.attributes['value'];
        if (!tip || owner !== tip) {
          return fallback(`binder-subpath-not-body-tip:${entry.obj}.${rawSub.slice(0, 40)}`);
        }
        leaf = rest;
      }
      const targetVar = inputVar(targetObjName);
      if (!targetVar) {
        return fallback(`binder-target-untranslated:${targetObjName}`);
      }
      const targetObj = docObjects?.find((o) => o.name === targetObjName);
      if (leaf === '') {
        // 整对象引用。草图变量的几何口径（face/profile）与 Sketch.Shape（wire）
        // 未必一致，不做无证据 clone。
        if (targetObj?.type === 'Sketcher::SketchObject') {
          return fallback(`binder-sketch-whole-unsupported:${targetObjName}`);
        }
        return {
          kind: 'translated',
          calls: [{ out, op: 'cad.clone', source: obj.name, inputs: [targetVar], params: {} }],
          reason: isSubBinder ? 'subshapebinder-whole-object-clone' : 'shapebinder-whole-object-clone',
        };
      }
      const m = /^(Face|Edge|Vertex)(\d+)$/.exec(leaf);
      if (!m) {
        return fallback(`binder-sub-unparsed:${leaf.slice(0, 40)}`);
      }
      const elementType = m[1] === 'Face' ? 'face' as const : m[1] === 'Edge' ? 'edge' as const : 'vertex' as const;
      const ordinal = Number(m[2]);
      if (!Number.isInteger(ordinal) || ordinal < 1) {
        return fallback(`binder-sub-invalid-ordinal:${leaf}`);
      }
      if (isSubBinder) {
        const makeFace = !obj.properties.has('MakeFace') || propBool(obj, 'MakeFace');
        if (makeFace && elementType === 'edge'
          && (binderStaticDisabled || !(binderEdgeOnlyNames?.has(obj.name) ?? false))) {
          // MakeFace=true 会把闭合边变成面（或对开放链保持 wire），需要运行期
          // 几何判据；只有转换期从保存态 .brp 证明该 Binder 为纯边复合体
          // （零 solid/face/shell）时才允许按边发射。
          return fallback('subshapebinder-makeface-edge-unsupported');
        }
      }
      if (resolveSubelement) {
        const verdict = resolveSubelement({
          targetVar, targetName: targetObjName, elementType, ordinal, directImport: false,
        });
        if (verdict.kind === 'shape-expression') {
          const op = elementType === 'face' ? 'occt.faceN' : elementType === 'vertex' ? 'occt.vertexN' : 'occt.edgeN';
          return {
            kind: 'translated',
            calls: [{
              out, op, source: obj.name, inputs: [targetVar],
              literals: [ordinal], params: {},
            }],
            reason: `${isSubBinder ? 'subshapebinder' : 'shapebinder'}-subshape-${verdict.evidence}`,
          };
        }
        return fallback(`binder-subshape-unproven:${verdict.reason}`);
      }
      return fallback(`binder-subshape-unproven:target-ordinal-unproven:${targetObjName}`);
    }
    case 'Part::Compound': {
      // M13.1 probe (ArchDetail.FCStd): members live in a `Links`
      // PropertyLinkList; every corpus instance also stores a baked .brp,
      // but translating the member group keeps the chain explicit.
      const linksEl = obj.properties.get('Links')?.children[0];
      const members: string[] = [];
      for (const link of linksEl?.children ?? []) {
        const v = link.attributes['value'];
        if (v) members.push(v);
      }
      // C5 (2026-09-28, FCBL_curtain / FCBL_bed_double / FCBL_nightstand):
      // a `Part::Compound` Links list routinely contains NON-MODELING objects —
      // the FCBL family lists `App::VarSet` (a parameter container the Extrudes
      // read their expressions from) FIRST. FreeCAD's Part::Compound ignores
      // members without a Shape, but requiring all links to resolve a geometry
      // variable gapped the whole file. Skip members whose TYPE is non-modeling;
      // the predicate is the one shared with codegen's pre-translation
      // short-circuit and the C4 audit (structural-types.ts), so a member can
      // never be dropped here yet emitted as a modeling feature elsewhere.
      // A member absent from `docObjects` (translator called without the
      // document, as in unit tests) stays REQUIRED — never drop on ignorance.
      const objectsByName = new Map((docObjects ?? []).map((o) => [o.name, o]));
      const geometryMembers = members.filter((m) => {
        const member = objectsByName.get(m);
        if (!member) return true;
        // PartDesign::Body 是 container，但它的 Shape = Tip 结果，是**真实几何**：
        // FreeCAD 的 Part::Compound 会把它当成员（曲面头盔 Compound.Links =
        // Body..Body005 + Offset，漏掉 Body 只剩 1 个 solid / 真理 6 个）。
        // 只滤掉确实没有 Shape 语义的类型。
        if (member.type === 'PartDesign::Body') return true;
        // 简单 App::Link 可能是成员几何别名（SectionCutCompound -> Tube_CutLink
        // -> Tube）；保留给下面的别名解析，非恒等/多元素 Link 仍会落到 fallback。
        if (member.type === 'App::Link') return true;
        return !isNonModelingType(member.type);
      });
      const vars = geometryMembers.map((m) => {
        const direct = inputVar(m);
        if (direct) return direct;
        const member = objectsByName.get(m);
        if (!member || member.type !== 'App::Link') return undefined;
        // 本地同文档、恒等 LinkPlacement/Placement、Scale=1、无元素展开的简单
        // App::Link 只是 linked object 的别名；Part::Compound 里可直接用其变量。
        const xlink = member.properties.get('LinkedObject')?.children[0];
        const target = xlink?.attributes['name'] ?? xlink?.attributes['value'];
        if (!target) return undefined;
        if (!isIdentityPlacement(placementOf(member))) return undefined;
        const lp = member.properties.get('LinkPlacement')?.children[0]?.attributes;
        if (lp && (
          Number(lp['Px'] ?? 0) !== 0 || Number(lp['Py'] ?? 0) !== 0 || Number(lp['Pz'] ?? 0) !== 0 ||
          Number(lp['Q0'] ?? 0) !== 0 || Number(lp['Q1'] ?? 0) !== 0 || Number(lp['Q2'] ?? 0) !== 0 ||
          Number(lp['Q3'] ?? 1) !== 1
        )) return undefined;
        const scale = propNum(member, 'Scale');
        if (scale !== undefined && Math.abs(scale - 1) > 1e-12) return undefined;
        const scaleVec = propVec(member, 'ScaleVector');
        if (scaleVec && scaleVec.some((x) => Math.abs(x - 1) > 1e-12)) return undefined;
        const elemCount = propNum(member, 'ElementCount');
        if (elemCount !== undefined && elemCount !== 0) return undefined;
        return inputVar(target);
      });
      // P1.6 (2026-09-28, arduino-mega corpus): a Part::Compound with an EMPTY
      // Links list (`<LinkList count="0">`) serializes no members at all —
      // FreeCAD dissolved them. The compound still carries its frozen result
      // Shape (.brp member): shape-asset import is the honest fallback (D8),
      // keeping downstream consumers alive.
      if (vars.length === 0 || vars.some((v) => v === undefined)) {
        if (shapeCarriers?.has(obj.name)) {
          return {
            kind: 'translated',
            calls: [shapeAssetCall(obj, shapeBrpFile(obj) ?? `${obj.name}.Shape.brp`)],
            reason: 'shape-asset: compound-missing-members fallback',
          };
        }
        return { kind: 'baked', reason: 'compound-missing-members' };
      }
      // `Part::Compound` 是几何对象（`Part::Feature` 子类，带 Shape + Placement）。
      // 用平台几何 compound（`cad.compound`，内核 `makeCompound`，持 OCCT 句柄，
      // 可变换/可导出），不再借用 ../3d_editor 的结构分组 op `cad.group`。
      // members 经 `params.members` 传递；`inputs` 仅作依赖登记（consumed / 变量重映射），
      // 由 `noPositionalArgs` 保证不被 renderArgs 当作位置参数渲染。
      return {
        kind: 'translated',
        calls: [{
          out, op: 'cad.compound', source: obj.name, inputs: vars as string[],
          noPositionalArgs: true, params: { members: vars },
        }],
        reason: 'compound',
      };
    }
    case 'Part::Sphere': {
      const r = propNum(obj, 'Radius');
      if (r === undefined || r <= 0) return { kind: 'baked', reason: 'sphere-missing-radius' };
      const angle1 = propNum(obj, 'Angle1') ?? -90;
      const angle2 = propNum(obj, 'Angle2') ?? 90;
      const angle3 = propNum(obj, 'Angle3') ?? 360;
      if (angle1 !== -90 || angle2 !== 90 || angle3 !== 360) {
        // P1.1 (2026-09-28, multifuse-missing-dependency): a partial-angle
        // sphere used to bake with NO variable, so any Part::MultiFuse listing
        // it in `Shapes` gaped with `multifuse-missing-dependency` (led-5mm /
        // RGB-led-5mm corpus: Fusion.Shapes = [Cylinder, Cylinder001, Sphere]).
        // The sphere still carries its frozen result Shape (.brp member) —
        // importing it as a shape-asset is an honest fact, not fake
        // parametrization (D8), and keeps the fusion chain alive.
        if (shapeCarriers?.has(obj.name)) {
          return {
            kind: 'translated',
            calls: [shapeAssetCall(obj, shapeBrpFile(obj) ?? `${obj.name}.Shape.brp`)],
            reason: 'shape-asset: sphere-partial-angle fallback',
          };
        }
        return { kind: 'baked', reason: 'sphere-partial-angle' };
      }
      const [x, y, z] = placementPos(obj);
      return {
        kind: 'translated',
        calls: [{
          out, op: 'cad.sphere', source: obj.name, inputs: [],
          params: { radius: r, pnt: [x, y, z] },
        }],
        reason: 'sphere',
      };
    }
    case 'Part::Mirroring': {
      // P5: mirror Source across the plane through Base with normal Normal.
      // The result is the mirrored copy alone (FreeCAD does NOT fuse the
      // original in Part::Mirroring — the corpus pairs it with explicit
      // fusion features when needed), so this maps to `cad.mirror`, not
      // `cad.mirrorJoin`.
      const src = propLink(obj, 'Source');
      const s = src ? inputVar(src) : undefined;
      // P1.5 (2026-09-28): same frozen-result fallback as the pattern branches
      // below — an unresolvable Source must not orphan the downstream chain
      // when the mirror carries its own frozen Shape.
      if (!s) {
        if (shapeCarriers?.has(obj.name)) {
          return {
            kind: 'translated',
            calls: [shapeAssetCall(obj, shapeBrpFile(obj) ?? `${obj.name}.Shape.brp`)],
            reason: 'shape-asset: mirroring-missing-source fallback',
          };
        }
        return { kind: 'baked', reason: 'mirroring-missing-source' };
      }
      const base = propVecXYZ(obj, 'Base') ?? [0, 0, 0];
      const normalRaw = propVecXYZ(obj, 'Normal');
      if (!normalRaw || Math.hypot(...normalRaw) <= 0) {
        return { kind: 'baked', reason: 'mirroring-missing-normal' };
      }
      const normal = normalize3(normalRaw);
      // FC 语义（FeatureMirrored/Mirroring::execute）：镜像面就是过 `Base`、
      // 法向 `Normal` 的平面，**不含**对象自身 Placement；Placement 由特征
      // 外部统一施加（codegen M8.3 的 `cad.place`）。旧实现把 Placement 平移
      // 也加进 `at`，于是同一个平移被算两遍：005 Part__Mirroring010
      // Base=(0,0,0)/Normal=+Y/Placement y=140，Fillet010 y∈[-10,0]，真值
      // 镜像+place 后 y∈[140,150]，候选却是 [420,430]（worst 0.1414，唯一
      // 失配 solid，体积/面积全对）。全语料侧证：所有 MATCH 样本的
      // `cad.mirror` at 都是 [0,0,0]，两个非零 at（140/150）全在 MISMATCH。
      const at = [base[0]!, base[1]!, base[2]!] as [number, number, number];
      return {
        kind: 'translated',
        calls: [{
          // GOTCHA (2026-09-25, A1 mirror E_OP_FAILED): `cad.mirror(input,
          // options)` takes the SOURCE SHAPE as a POSITIONAL arg. Do NOT set
          // `noPositionalArgs` here — that flag is only for ops with zero
          // positional inputs (e.g. cad.compound({ members })), and setting it
          // made renderArgs drop `inputs[0]`, emitting
          // `cad.mirror({ normal, at })` with no geometry → E_OP_FAILED at run.
          out, op: 'cad.mirror', source: obj.name, inputs: [s],
          params: { normal, at },
        }],
        reason: 'mirroring',
      };
    }
    case 'Part::Cut': {
      const base = propLink(obj, 'Base');
      const tool = propLink(obj, 'Tool');
      const b = base ? inputVar(base) : undefined;
      const t = tool ? inputVar(tool) : undefined;
      const cutFrozen = shapeBrpFile(obj);
      if ((!b || !t) && cutFrozen && shapeCarriers?.has(obj.name)) {
        return { kind: 'translated', calls: [shapeAssetCall(obj, cutFrozen)], reason: 'shape-asset: cut-missing-dependency' };
      }
      if (!b || !t) return { kind: 'baked', reason: 'cut-missing-dependency' };
      // 非实体输入（Part::Refine 壳/面，无 solid）做 cad.subtract 会被内核
      // 体积不变量拒绝（RE-TOP：Cut 结果 84060 > base 79555，两者都 solids=0）。
      // FreeCAD 保存的 Cut.Shape 是壳级布尔结果，直接按冻结 Shape 导入。
      const cutBaseObj = base ? docObjects?.find((o) => o.name === base) : undefined;
      const cutToolObj = tool ? docObjects?.find((o) => o.name === tool) : undefined;
      const cutNonSolid =
        (!!cutBaseObj && solidlessShapeAssets?.has(cutBaseObj.name) === true) ||
        (!!cutToolObj && solidlessShapeAssets?.has(cutToolObj.name) === true);
      if (cutNonSolid && cutFrozen) {
        return { kind: 'translated', calls: [shapeAssetCall(obj, cutFrozen)], reason: 'shape-asset: cut-nonsolid' };
      }
      // Part::Sweep operands are emitted as frozen curve assets when their
      // spine cannot be replayed parametrically; the saved Cut.Shape is the
      // authoritative static result of that frozen tool (recompute from the
      // current Base/Tool can disagree with the saved cached shape).
      const cutHasFrozenSweep =
        cutBaseObj?.type === 'Part::Sweep' || cutToolObj?.type === 'Part::Sweep';
      if (cutHasFrozenSweep && cutFrozen && shapeCarriers?.has(obj.name)) {
        return { kind: 'translated', calls: [shapeAssetCall(obj, cutFrozen)], reason: 'shape-asset: cut-over-frozen-sweep' };
      }
      // Part::Thickness is not in WHITELIST: it is emitted as a frozen shape
      // asset (the saved Shape is the authoritative fact). Cut over that frozen
      // operand uses the saved Cut.Shape directly as another static frozen
      // result — recomputing a boolean between two frozen BREPs at run time is
      // both redundant and prohibitively slow (library/050 Cut008 >90s).
      const cutHasFrozenThickness =
        cutBaseObj?.type === 'Part::Thickness' || cutToolObj?.type === 'Part::Thickness';
      if (cutHasFrozenThickness && cutFrozen && shapeCarriers?.has(obj.name)) {
        return { kind: 'translated', calls: [shapeAssetCall(obj, cutFrozen)], reason: 'shape-asset: cut-over-frozen-thickness' };
      }
      return {
        kind: 'translated',
        calls: [{ out, op: 'cad.subtract', source: obj.name, inputs: [b, t], params: {} }],
        reason: 'cut-subtract',
      };
    }
    case 'Part::Fuse': {
      // P7: same Base/Tool PropertyLink serialization as Part::Cut, but
      // fuses instead of cutting.
      const fuseBase = propLink(obj, 'Base');
      const fuseTool = propLink(obj, 'Tool');
      const fb = fuseBase ? inputVar(fuseBase) : undefined;
      const ft = fuseTool ? inputVar(fuseTool) : undefined;
      const fuseFrozen = shapeBrpFile(obj);
      // Draft Array (Part::FeaturePython) 的 Shape 是 Python 实时几何；FreeCAD
      // 保存的 Fuse.Shape 是最终事实（150：重算 fuse 与保存 Shape 不一致，
      // truth 只读保存 Shape）。与 Python 阵列的 Fuse 直接按冻结 Shape 导入。
      const fuseToolObj = fuseTool ? docObjects?.find((o) => o.name === fuseTool) : undefined;
      if (fuseToolObj?.type === 'Part::FeaturePython' && fuseFrozen) {
        return { kind: 'translated', calls: [shapeAssetCall(obj, fuseFrozen)], reason: 'shape-asset: fuse-with-python-array' };
      }
      if (!fb || !ft) {
        if (fuseFrozen) return { kind: 'translated', calls: [shapeAssetCall(obj, fuseFrozen)], reason: 'shape-asset: fuse-missing-dependency' };
        return { kind: 'baked', reason: 'fuse-missing-dependency' };
      }
      return {
        kind: 'translated',
        calls: [{ out, op: 'cad.union', source: obj.name, inputs: [fb, ft], params: {} }],
        reason: 'fuse-union',
      };
    }
    case 'Part::MultiFuse': {
      // <LinkList count="N"><Link value="A"/>...</LinkList>
      const shapes = propLinkList(obj, 'Shapes');
      const inputs = shapes.map(inputVar);
      const hasOffsetOperand = shapes.some((s) => docObjects?.find((o) => o.name === s)?.type === 'Part::Offset');
      if (hasOffsetOperand && shapeCarriers?.has(obj.name)) {
        // Offset(Thicken) 产物与主体在共面处容差极近，OCCT fuse 后体积会超出
        // 输入和 ~1.9mm³ 触发布尔不变量（瓶子造型切割）。保存态 MultiFuse.Shape
        // 是 FreeCAD 精确结果，按 shape-asset 承接。
        return {
          kind: 'translated',
          calls: [shapeAssetCall(obj, shapeBrpFile(obj) ?? `${obj.name}.Shape.brp`)],
          reason: 'shape-asset: multifuse-with-offset fallback',
        };
      }
      // P1.1 (2026-12-21, fixtures/library 100): a SINGLE-operand MultiFuse is
      // degenerate but real — FreeCAD computes the result as the operand itself
      // (a no-op fuse). Emitting `cad.union(x)` would throw E_BOOLEAN_NO_ARGS
      // (normalizeBooleanOperands requires >=2 operands for union/intersect).
      // A compound-of-one preserves the solid set/volume/bbox exactly and keeps
      // the downstream chain (here Part::Scale -> Group) alive instead of baking.
      if (negativeSolidAssets && shapes.some((s) => negativeSolidAssets.has(s))) {
        const positiveInputs = shapes
          .filter((s) => !negativeSolidAssets.has(s))
          .map(inputVar)
          .filter((v): v is string => v !== undefined);
        if (positiveInputs.length === 1) {
          return {
            kind: 'translated',
            reason: 'multifuse-filter-negative-solid:single-operand',
            calls: [{
              out, op: 'cad.compound', source: obj.name,
              inputs: [positiveInputs[0]!], noPositionalArgs: true,
              params: { members: [positiveInputs[0]!] },
            }],
          };
        }
        if (positiveInputs.length >= 2) {
          return {
            kind: 'translated',
            reason: 'multifuse-filter-negative-solid',
            calls: [{ out, op: 'cad.union', source: obj.name, inputs: positiveInputs, params: {} }],
          };
        }
        return { kind: 'preserved-only', reason: 'multifuse-negative-solid-only' };
      }
      // P1.2 (2026-12-22, fixtures/library 100): 「单操作数 = 恒等」只是意图，
      // 保存态 `.Shape` 才是事实。100 的 `Fusion = MultiFuse([Extrude])` 里
      // Extrude.Shape（PartShape7：11 solids / 161.25）与 Fusion.Shape
      // （PartShape8：7 solids / 153.2018）并不一致——操作数的缓存是陈旧的，
      // truth 直读 `o.Shape`，故有冻结资产时按 shape-asset 忠实承接；只有
      // 确实没有 .brp 成员时才退回 compound-of-one 恒等发射。
      if (shapes.length === 1 && inputs[0] !== undefined) {
        const singleFrozen = shapeBrpFile(obj);
        if (singleFrozen && shapeCarriers?.has(obj.name)) {
          return {
            kind: 'translated',
            reason: 'shape-asset: multifuse-single-operand',
            calls: [shapeAssetCall(obj, singleFrozen)],
          };
        }
        return {
          kind: 'translated',
          reason: 'multifuse-single-operand identity (compound-of-one)',
          calls: [{
            out, op: 'cad.compound', source: obj.name,
            // `inputs` stays bookkeeping-only (`noPositionalArgs`): it registers
            // the operand in the consumed set so the upstream shape is not
            // re-classified as a truth root by the lower's root filter.
            inputs: [inputs[0]!], noPositionalArgs: true,
            params: { members: [inputs[0]!] },
          }],
        };
      }
      if (shapes.length < 2 || inputs.some((i) => i === undefined)) {
        const fuseMissingFrozen = shapeBrpFile(obj);
        if (fuseMissingFrozen && shapeCarriers?.has(obj.name)) {
          return { kind: 'translated', calls: [shapeAssetCall(obj, fuseMissingFrozen)], reason: 'shape-asset: multifuse-missing-dependency' };
        }
        return { kind: 'baked', reason: 'multifuse-missing-dependency' };
      }
      return {
        kind: 'translated',
        calls: [{ out, op: 'cad.union', source: obj.name, inputs: inputs as string[], params: {} }],
        reason: 'multifuse-union',
      };
    }
    case 'PartDesign::Pad': {
      const profile = profileLink(obj);
      const lenSym = propScalar(obj, 'Length');
      const reversed = propBool(obj, 'Reversed');
      const profileVar = profile ? inputVar(profile) : undefined;
      // 非草图 Profile（例如 Pad.Profile = Clone003.Face20，引用实体上的一个面）：
      // inputVar 拿到的是整个实体，cad.extrude 必报 "Solids are not Processed"。
      // 冻结 Pad.Shape 已是该特征的精确结果，直接按 shape-asset 承接。
      const padProfObj = profile ? docObjects?.find((o) => o.name === profile) : undefined;
      if (padProfObj && padProfObj.type !== 'Sketcher::SketchObject' && padProfObj.type !== 'Part::Part2DObjectPython') {
        const padNonSketch = shapeBrpFile(obj);
        if (padNonSketch) {
          return { kind: 'translated', calls: [shapeAssetCall(obj, padNonSketch)], reason: 'shape-asset: pad-non-sketch-profile' };
        }
        return { kind: 'baked', reason: `pad-non-sketch-profile:${profile}` };
      }
      if (!profileVar) {
        const padMissingFrozen = shapeBrpFile(obj);
        if (padMissingFrozen && shapeCarriers?.has(obj.name)) {
          return { kind: 'translated', calls: [shapeAssetCall(obj, padMissingFrozen)], reason: 'shape-asset: pad-missing-profile' };
        }
        return { kind: 'baked', reason: 'pad-missing-profile' };
      }
      // 轮廓草图参数化失败后改为冻结曲线 Shape 导入（wire，无面）时，cad.extrude
      // 运行期必报 E_EXTRUDE_NEEDS_FACE（投影曲面示例 / 折刀 / 猫爪）。冻结的
      // Pad.Shape 是同一特征的完整结果，直接按 shape-asset 承接链头。
      if (profile && frozenSketchNames?.has(profile)) {
        const padFrozen = shapeBrpFile(obj);
        if (padFrozen) {
          return { kind: 'translated', calls: [shapeAssetCall(obj, padFrozen)], reason: 'shape-asset: pad-frozen-profile' };
        }
        return { kind: 'baked', reason: 'pad-profile-frozen-wire' };
      }
      // GOTCHA (2026-12-20 bench): FC ≥1.1 的 SideType 枚举承载单侧/两侧/对称，
      // 弃用的 Midplane 保存时恒为 false——必须读 SideMode，见 sideModeOf。
      const sideMode = sideModeOf(obj);
      // M11.2: a non-constant expression binding (cross-object reference /
      // identifier arithmetic) leaves the length unknown — explicit bake,
      // never estimate (plan §12). C3 (2026-09-28): a binding that resolves to
      // arithmetic over lifted `const p_*` parameters is NOT unknown — it stays
      // symbolic and is emitted inline (`propScalar` reports it), so only a
      // genuinely unresolvable binding bakes here.
      if (!lenSym && hasNonConstantBinding(obj, 'Length')) {
        return { kind: 'baked', reason: 'pad-length-expression-non-constant' };
      }
      // M9.1/M9.2: Type-driven semantics — no silent Length fallback.
      const ftype = featureTypeOf(obj, 'pad');
      if (ftype === 'TwoLengths') {
        const len2Sym = propScalar(obj, 'Length2') ?? { value: 0 };
        // TwoLengths: 正向 Length、反向 Length2（Reversed 交换；受控口径见
        // sideReachPairSym）。与下方 sideMode!=='one' 同构，包括 C3-D7：
        // Length2 带符号，L2<0 ⇒ 两端点同侧 ⇒ 单条「厚度 T + 平移 lo」。
        // Gear Box Body073 Pad085（L=80/L2=-75）真值只加 5mm 厚的一条，
        // 旧发射 [0,80]∪[0,75]=[0,80] 多料 3014mm³。
        const d: 1 | -1 = reversed ? -1 : 1;
        const pair = sideReachPairSym(lenSym, len2Sym, 'two', d);
        const axis = sketchExtrudeAxis(profile, docObjects, placements, frameCarrierSketchNames);
        const span = sameSideSpan(pair);
        if (span) {
          return {
            kind: 'translated',
            reason: 'pad-TwoLengths-same-side-offset',
            calls: [
              { out: `${out}__ext`, op: 'cad.extrude', source: obj.name, inputs: [profileVar], literals: [[0, 0, span.thickness.value]], params: {} },
              { out, op: 'cad.place', source: obj.name, inputs: [`${out}__ext`], params: { position: sameSideOffset(span, axis) } },
            ],
          };
        }
        // G-BOX：两端异号 → 单条双向棱柱（无相触缝；见 bidirectionalPairExtrude）。
        const bidi = bidirectionalPairExtrude(out, obj, profileVar, pair, axis);
        if (bidi) return { kind: 'translated', reason: 'pad-TwoLengths-bidirectional', calls: [bidi] };
        const pos = `${out}__pos`;
        const neg = `${out}__neg`;
        const prisms: CadCall[] = [];
        if (!scalarIsZero(pair.a)) {
          prisms.push({ out: pos, op: 'cad.extrude', source: obj.name, inputs: [profileVar], literals: [[0, 0, emitScalar(pair.a)]], params: {} });
        }
        if (!scalarIsZero(pair.b)) {
          prisms.push({ out: neg, op: 'cad.extrude', source: obj.name, inputs: [profileVar], literals: [[0, 0, emitScalar(pair.b)]], params: {} });
        }
        if (prisms.length === 0) {
          return { kind: 'baked', reason: 'pad-TwoLengths-zero-reach' };
        }
        if (prisms.length === 1) {
          prisms[0]!.out = out;
          return { kind: 'translated', reason: 'pad-TwoLengths-single-prism', calls: prisms };
        }
        return {
          kind: 'translated',
          reason: 'pad-TwoLengths-two-prisms',
          calls: [...prisms, { out, op: 'cad.union', source: obj.name, inputs: [pos, neg], params: {} }],
        };
      }
      if (ftype === 'UpToFace') {
        // extrude-upto-face plan §4.3-C1: when the target is a datum plane
        // (PartDesign::Plane — an infinite plane, not a solid face), the
        // extrude length is the exact signed distance from the profile plane
        // to the datum plane. Zero bake, no face reference needed.
        const upTo = propLinkSub(obj, 'UpToFace');
        if (upTo && docObjects) {
          const target = docObjects.find((o) => o.name === upTo.obj);
          // C1 (extrude-upto-face §4.3-C1): datum plane (infinite plane) →
          // exact signed distance → cad.extrude({ length }). No face reference needed.
          if (target && target.type === 'PartDesign::Plane') {
            const pl = placementOf(target);
            // datum plane normal = placement R * local +Z
            const m = quatToMatrix(pl.q);
            const normal: [number, number, number] = [m[2]!, m[5]!, m[8]!];
            // sketch normal (the extrude direction); the profile sketch lies on
            // its own placement, and the feature extrudes along it.
            const skPl = placementOf(docObjects.find((o) => o.name === (profile ?? '')) ?? target);
            const skM = quatToMatrix(skPl.q);
            const dir: [number, number, number] = [skM[2]!, skM[5]!, skM[8]!];
            // GOTCHA (probe-upto-padtest-verify.ts, PadTest Pad001): the datum
            // plane is an arbitrary plane, NOT axis-aligned to the extrude
            // direction. The signed distance to reach it along `dir` is
            //   t = ((pl.p - skPl.p) · n) / (dir · n)
            // where n is the datum plane normal — NOT the naive (Δp · dir),
            // which only works when n ∥ dir (axis-aligned). The naive form
            // yields −50 for PadTest while the true distance is +10; the
            // corrected form matches FreeCAD's Tip bbox exactly (diag 156.84).
            const denom = dir[0] * normal[0] + dir[1] * normal[1] + dir[2] * normal[2];
            // plane parallel to the extrude direction → no finite intersection
            if (!Number.isFinite(denom) || Math.abs(denom) < 1e-9) {
              return { kind: 'baked', reason: 'uptoface-datum-plane-parallel' };
            }
            const dpn =
              (pl.p[0] - skPl.p[0]) * normal[0] +
              (pl.p[1] - skPl.p[1]) * normal[1] +
              (pl.p[2] - skPl.p[2]) * normal[2];
            const t = dpn / denom;
            if (Number.isFinite(t) && Math.abs(t) > 1e-9) {
              // GOTCHA (PadTest V6 residual, relErr 3.02%): the datum plane may
              // be TILTED relative to the extrude direction (Pad001: datum
              // normal (−0.038·…) not parallel to the sketch normal). A fixed
              // length `signed` gives a FLAT top; FreeCAD's Pad reaches the
              // PLANE, producing a slanted top (truth AddShape 4860.42 vs flat
              // disc 1874.83). Emit an explicit plane target instead and let
              // the kernel's half-space intersection produce the slanted cut.
              // The extrude runs in sketch-local coords, so transform the
              // global plane into the sketch frame: p_local = R⁻¹(p_g − sk.p),
              // n_local = R⁻¹(n_g) (R⁻¹ = Rᵀ).
              const inv = [0, 1, 2].map((c) => [
                skM[c]!, skM[3 + c]!, skM[6 + c]!,
              ]);
              const d = [
                pl.p[0] - skPl.p[0], pl.p[1] - skPl.p[1], pl.p[2] - skPl.p[2],
              ] as [number, number, number];
              const ptLocal: [number, number, number] = [
                inv[0]![0]! * d[0] + inv[0]![1]! * d[1] + inv[0]![2]! * d[2],
                inv[1]![0]! * d[0] + inv[1]![1]! * d[1] + inv[1]![2]! * d[2],
                inv[2]![0]! * d[0] + inv[2]![1]! * d[1] + inv[2]![2]! * d[2],
              ];
              const nLocal: [number, number, number] = [
                inv[0]![0]! * normal[0] + inv[0]![1]! * normal[1] + inv[0]![2]! * normal[2],
                inv[1]![0]! * normal[0] + inv[1]![1]! * normal[1] + inv[1]![2]! * normal[2],
                inv[2]![0]! * normal[0] + inv[2]![1]! * normal[1] + inv[2]![2]! * normal[2],
              ];
              return {
                kind: 'translated',
                reason: 'uptoface-via-datum-plane-distance',
                calls: [{
                  out, op: 'cad.extrude', source: obj.name, inputs: [profileVar],
                  params: { upTo: { plane: { point: ptLocal, normal: nLocal } } },
                }],
              };
            }
            return { kind: 'baked', reason: 'uptoface-datum-plane-degenerate-distance' };
          }
          // C2.2 (extrude-upto-face §4.3-C2 point 2): solid-feature target →
          // reference its face by ordinal via `cad.extrude({ upTo:
          // cad.faces(targetVar).nth(N - 1) })`. The ordinal is calibrated to
          // match FreeCAD's `FaceN` (R-A, same TopExp::MapShapes + IndexedMap
          // enumeration as edges); faijs 0.57 accepts an EntityRef in the upTo
          // slot, so it enters the IR as a structured TopoRefExpr.
          if (target) {
            const targetVar = inputVar(upTo.obj);
            if (targetVar) {
              const faceN = parseFaceSub(upTo.subs);
              if (faceN !== undefined) {
                // 非平面目标面（007：Revolution 的圆锥面）没有单一法向，
                // kernel up-to 运行期必然 E_UP_TO_NONPLANAR_TARGET；转换期
                // resolveMirrorPlaneFace 未写入 `<target>:<FaceN>` ⇒ 该 Pad
                // 的冻结累积 Shape 即真值，按 shape-asset 导入（静态判定，
                // 不运行期试错）。
                const planeKey = `${upTo.obj}:${upTo.subs[0]}`;
                if (mirrorPlanes && !mirrorPlanes.has(planeKey)) {
                  const frozen = shapeBrpFile(obj);
                  if (frozen) {
                    return {
                      kind: 'translated',
                      calls: [shapeAssetCall(obj, frozen)],
                      reason: 'shape-asset: pad-uptoface-nonplanar',
                    };
                  }
                  return { kind: 'baked', reason: 'uptoface-nonplanar-missing-shape' };
                }
                const upToRef = topoRef('face', targetVar, faceN, false);
                const slotErr = topologySlotError(upToRef, 'face', 'upTo');
                if (slotErr) return { kind: 'baked', reason: slotErr };
                return {
                  kind: 'translated',
                  reason: 'uptoface-via-faceRef',
                  calls: [{
                    out, op: 'cad.extrude', source: obj.name, inputs: [profileVar],
                    params: { upTo: upToRef },
                  }],
                };
              }
              // sub present but not a plain FaceN reference → explicit bake
              return { kind: 'baked', reason: 'uptoface-sub-unparseable' };
            }
          }
        }
        return { kind: 'baked', reason: 'uptoface-solid-face-unsupported' };
      }
      if (ftype === 'UpToLast' || ftype === 'UpToFirst') {
        // plan §4.3-C2: UpToLast/UpToFirst extrude to the far/near face of the
        // support (BaseFeature) via `cad.extrude({ upTo: 'last' | 'first' })`
        // (up-to lives on the platform op cad.extrude, never on fai_extrude).
        // The kernel up-to does the truncation; baseFeature must be resolvable
        // or we bake explicitly — no silent bbox-derived length guess.
        const base = propLink(obj, 'BaseFeature');
        const baseVar = base ? inputVar(base) : undefined;
        // P-next (2026-09-28, LED_0603 corpus): Body-less files serialize
        // "implied base" by OMITTING BaseFeature entirely (Type=UpToLast, no
        // BaseFeature property). The kernel up-to needs an explicit support we
        // cannot recover — but the pad carries its frozen result Shape:
        // shape-asset fallback keeps the chain alive (D8: honest fact).
        if (!baseVar) {
          if (shapeCarriers?.has(obj.name)) {
            return {
              kind: 'translated',
              calls: [shapeAssetCall(obj, shapeBrpFile(obj) ?? `${obj.name}.Shape.brp`)],
              reason: 'shape-asset: pad-upTo-missing-base fallback',
            };
          }
          return { kind: 'baked', reason: 'pad-upTo-missing-base' };
        }
        // C3-D4 (2026-12-20, bench)：FreeCAD 的 UpToFirst/UpToLast 语义是「沿拉伸
        // 方向遇到的第 1 / 最后 1 个面」，而内核 `'first'`/`'last'` 是**以 base
        // bbox 中心为原点**的近/远端面（up-to.js resolveUpToPlane extent 分支）。
        // 当轮廓面本身贴在 base 边界上（bench 里 Pocket 从表面入刀的典型情形），
        // `'first'` 的截断面正好落在轮廓面上 ⇒ 切深≈0（9a876c182b Extrude2/3
        // 实测体积只差一个 pad 厚）。`'next'` 用面心投影取「沿方向遇到的下一个
        // 终止面」，与 FreeCAD 口径一致（实测 9a876c182b Extrude2 真值切深=整块
        // 70，Extrude3=整块 24；aee2c7e191 Extrude2 真值切深=2，`'next'` 亦得 2）。
        if (ftype === 'UpToLast') {
          // S5 65-34（2026-12-22）：斜向拉伸的 UpToLast，内核 `'last'` 以 base
          // bbox 远端投影面收口，会越过支撑体实际最后面（Pad001 实测真值 zmin=0，
          // 内核裁到 z=-51.6，体积 156k vs 139.9k）；轴对齐时 bbox 远面恰好等于
          // 支撑体最后面所以不触发。斜向（法向 ≥2 个非零分量）且 FCStd 带冻结
          // Shape 时静态按 L3′ 导入该特征结果，避免内核口径偏差。
          const axis = sketchExtrudeAxis(profile, docObjects, placements, frameCarrierSketchNames);
          const oblique = axis.n.filter((x) => Math.abs(x) > 1e-6).length >= 2;
          const frozen = oblique ? shapeBrpFile(obj) : undefined;
          if (frozen) {
            return {
              kind: 'translated',
              calls: [shapeAssetCall(obj, frozen)],
              reason: 'shape-asset: pad-uptolast-oblique-bbox-overshoot',
            };
          }
        }
        const upTo = ftype === 'UpToLast' ? 'last' : 'next';
        return {
          kind: 'translated',
          reason: `pad-${ftype}-via-baseFeature`,
          calls: [{
            out, op: 'cad.extrude', source: obj.name, inputs: [profileVar],
            params: { upTo, baseFeature: jsExpr(baseVar) },
          }],
        };
      }
      if (ftype !== 'Length') {
        // anything still non-Length (e.g. 'unknown') → explicit bake, never guess
        return { kind: 'baked', reason: `pad-type-${ftype}-unsupported` };
      }
      // cad.extrude extrudes the sketch face into a prism along +Z (the sketch
      // normal in body-local frame); length sign encodes direction.
      if (sideMode !== 'one') {
        // FC ≥1.1：Two sides = 正向 Length、反向 Length2（两者可不同，Reversed
        // 交换）；Symmetric = ±L/2。受控实测口径见 sideModeOf / sideReachPairSym。
        const d: 1 | -1 = reversed ? -1 : 1;
        const pair = sideReachPairSym(lenSym, propScalar(obj, 'Length2'), sideMode, d);
        // C3-D7：L2<0 ⇒ 两端点同侧，真实跨度 [lo,hi] 不含草图面。单次拉伸
        // 只能表达含 0 的区间 ⇒ 发「厚度 T + cad.place 平移 lo」（见 sameSideSpan）。
        const axis = sketchExtrudeAxis(profile, docObjects, placements, frameCarrierSketchNames);
        const span = sameSideSpan(pair);
        if (span) {
          return {
            kind: 'translated',
            reason: `pad-${sideMode}-same-side-offset`,
            calls: [
              { out: `${out}__ext`, op: 'cad.extrude', source: obj.name, inputs: [profileVar], literals: [[0, 0, span.thickness.value]], params: {} },
              { out, op: 'cad.place', source: obj.name, inputs: [`${out}__ext`], params: { position: sameSideOffset(span, axis) } },
            ],
          };
        }
        // G-BOX：两端异号 → 单条双向棱柱（无相触缝；见 bidirectionalPairExtrude）。
        const bidi = bidirectionalPairExtrude(out, obj, profileVar, pair, axis);
        if (bidi) return { kind: 'translated', reason: `pad-${sideMode}-bidirectional`, calls: [bidi] };
        const prisms: CadCall[] = [];
        if (!scalarIsZero(pair.a)) {
          prisms.push({ out: `${out}__pos`, op: 'cad.extrude', source: obj.name, inputs: [profileVar], literals: [[0, 0, emitScalar(pair.a)]], params: {} });
        }
        if (!scalarIsZero(pair.b)) {
          prisms.push({ out: `${out}__neg`, op: 'cad.extrude', source: obj.name, inputs: [profileVar], literals: [[0, 0, emitScalar(pair.b)]], params: {} });
        }
        if (prisms.length === 0) {
          return { kind: 'baked', reason: 'pad-side-mode-zero-reach' };
        }
        if (prisms.length === 1) {
          prisms[0]!.out = out;
          return { kind: 'translated', reason: `pad-${sideMode}-single-prism`, calls: prisms };
        }
        const [pa, pb] = prisms;
        return {
          kind: 'translated',
          reason: `pad-${sideMode}-two-prisms`,
          calls: [...prisms, { out, op: 'cad.union', source: obj.name, inputs: [pa!.out!, pb!.out!], params: {} }],
        };
      }
      // E6b (support-chain root mirroring): a Body-less Pad whose profile
      // sketch attaches to a prior PartDesign feature FUSES onto it in
      // FreeCAD — see padSupportFusion. The support var is consumed DIRECTLY
      // (never BODY_CHAIN_BASE): Support semantics point at the attached
      // feature, which the P1.3 loose-chain heuristic only approximates.
      const fusion = padSupportFusion(obj, profile, docObjects, inputVar, frameCarrierSketchNames);
      if (fusion.kind === 'bake') {
        return { kind: 'baked', reason: fusion.reason };
      }
      if (fusion.kind === 'fuse') {
        const signed = emitScalar(reversed ? symNeg(lenSym ?? { value: 0 }) : (lenSym ?? { value: 0 }));
        const ext = `${out}__ext`;
        return {
          kind: 'translated',
          reason: 'pad-support-fusion',
          calls: [
            { out: ext, op: 'cad.extrude', source: obj.name, inputs: [profileVar], literals: [[0, 0, signed]], params: {} },
            { out, op: 'cad.union', source: obj.name, inputs: [fusion.supportVar, ext], params: {} },
          ],
        };
      }
      const signed = emitScalar(reversed ? symNeg(lenSym ?? { value: 0 }) : (lenSym ?? { value: 0 }));
      return {
        kind: 'translated',
        calls: [{ out, op: 'cad.extrude', source: obj.name, inputs: [profileVar], literals: [[0, 0, signed]], params: {} }],
        reason: 'pad-extrude',
      };
    }
    // P1-8（2026-12-29）：PartDesign::Hole translator。FreeCAD 的 Hole 没有可
    // 投影的孔形参数链（每种 HoleCutType/螺纹变体各异），但它的保存态结果
    // `Shape` 与基体 `BaseFeature.Shape` 让转换期能静态还原刀体：
    // computeSubtractiveToolPlans 先验证 AddSubShape 是否等于切除量，不一致
    // 时用 `cut(base.Shape, hole.Shape)` 派生刀体并做解析重建（prism / revolute
    // / compound）。有验证计划 → 发射纯参数化刀体 + cad.subtract；无计划
    // （如 library/082 ModelThread 实体螺纹）→ 保持原有 shape-asset L3′。
    case 'PartDesign::Hole': {
      const base = propLink(obj, 'BaseFeature');
      const baseVar = base ? (inputVar(base) ? BODY_CHAIN_BASE : undefined) : BODY_CHAIN_BASE;
      const explicitBaseVar = base ? inputVar(base) : undefined;
      let supportBaseVar: string | undefined;
      const holeProfile = profileLink(obj);
      if (!explicitBaseVar && holeProfile && docObjects) {
        const sk = docObjects.find((o) => o.name === holeProfile);
        const support = sk
          ? propLinkSub(sk, 'Support') ?? propLinkSub(sk, 'AttachmentSupport')
          : undefined;
        const target = support ? docObjects.find((o) => o.name === support.obj) : undefined;
        if (target !== undefined && isSolidSupportTarget(target) && support) {
          supportBaseVar = inputVar(support.obj);
        }
      }
      if (baseVar !== undefined) {
        const entry = subtractiveToolRebuilds?.get(obj.name);
        if (entry) {
          const tool = `${out}_cut`;
          const subtractCall: CadCall = {
            out, op: 'cad.subtract', source: obj.name,
            inputs: [baseVar, tool],
            params: pdCutParams({ fuzzyValue: POCKET_PRISM_FUZZY }),
            ...((explicitBaseVar ?? supportBaseVar) !== undefined
              ? { chainBaseRef: explicitBaseVar ?? supportBaseVar }
              : {}),
          };
          return {
            kind: 'translated',
            reason: `hole-rebuilt:${entry.plan.tier}`,
            calls: [...emitSubtractiveToolCalls(obj.name, tool, entry), subtractCall],
          };
        }
      }
      if (shapeCarriers?.has(obj.name)) {
        return {
          kind: 'translated',
          calls: [shapeAssetCall(obj, shapeBrpFile(obj) ?? `${obj.name}.Shape.brp`)],
          reason: 'shape-asset',
        };
      }
      return { kind: 'baked', reason: 'hole-no-base-or-tool' };
    }
    case 'PartDesign::Pocket': {
      const profile = profileLink(obj);
      const lenSym = propScalar(obj, 'Length');
      // Stored `Direction` (when present and parallel to the sketch normal) is
      // authoritative for which side of the sketch the cut grows toward;
      // `Reversed` flips it. Default (no Direction property) is the historical
      // FreeCAD face-sketch convention: Pocket cuts along -normal, Reversed
      // flips to +normal. (015/016/017 Pocket014-017 store Direction=+normal on
      // free-standing sketches; ignoring it cut the empty side and left the
      // body uncut.)
      const cutDirSign = pocketCutDirSignOf(obj, profile ? docObjects?.find((o) => o.name === profile) : undefined, profile ? placements?.get(profile) : undefined);
      // 同 Pad：FC ≥1.1 走 SideType（弃用的 Midplane 保存时恒 false）。
      const sideMode = sideModeOf(obj);
      const base = propLink(obj, 'BaseFeature');
      const profileVar = profile ? inputVar(profile) : undefined;
      // GOTCHA fix (N-7.1, 2026-10-17): a sequential PartDesign feature cuts
      // from the BODY's ACCUMULATED tip (the chain head), NOT from the bare
      // feature variable that inputVar(BaseFeature) returns. Those two diverge
      // whenever the base feature was folded into the chain by a prior union —
      // e.g. a Pad→Groove→Pad001→Pocket body: Pocket.BaseFeature = Pad001, but
      // the tip at that point is union(Groove, Pad001) = `Body__chain`. Using
      // the bare `Pad001` as the minuend feeds OCCT a logic-wrong boolean and
      // silently yields an empty compound. So emit BODY_CHAIN_BASE for ANY
      // resolvable BaseFeature and let codegen retarget it at the chain head
      // (codegen.ts H7/§M9.4). A MISSING BaseFeature is still implied by the
      // body's feature order (chain head). Only an EXPLICIT BaseFeature that
      // fails to resolve remains a dependency gap.
      const baseVar = base
        ? (inputVar(base) ? BODY_CHAIN_BASE : undefined)
        : BODY_CHAIN_BASE;
      // P1.4（fixtures/library 035）：Body-less 文档里 FCStd 的**显式**基面链接
      // 优先于「文档顺序链头」启发式。显式 BaseFeature 之外还有第二权威源：
      // 轮廓草图的 Support（`<LinkSub value="Pad"><Sub value="Face10"/>`，FreeCAD
      // 1.1 读成 OutList 依赖）。035 实测：Pocket 无 BaseFeature，Sketch002 附着在
      // Pad.Face10 上（Pad z∈[0.1,2.3] 的顶面），真值 Pocket.Shape=Pad−cut
      // （40.54765）；而文档顺序最后一个松散特征是 Pad001（z∈[0,0.1]），旧口径
      // subtract(Pad001, cut) 静默丢掉整块。Body 内不受影响——折叠已先按 N-7.1
      // 把 BODY_CHAIN_BASE 重定向到累积链头。
      const explicitBaseVar = base ? inputVar(base) : undefined;
      let supportBaseVar: string | undefined;
      if (!explicitBaseVar && profile && docObjects) {
        const sk = docObjects.find((o) => o.name === profile);
        const support = sk
          ? propLinkSub(sk, 'Support') ?? propLinkSub(sk, 'AttachmentSupport')
          : undefined;
        const target = support ? docObjects.find((o) => o.name === support.obj) : undefined;
        // 与 padSupportFusion 同口径（isSolidSupportTarget）：只有**先前的实体特
        // 征**才算基面；基准面/草图/容器仅是附着参照，不承载材料。
        if (target !== undefined && isSolidSupportTarget(target) && support) {
          supportBaseVar = inputVar(support.obj);
        }
      }
      // P1-8（2026-12-29）：转换期静态验证过的刀体计划优先发射（零 import_brep）。
      // 计划由 computeSubtractiveToolPlans 在转换期构造性验证（AddSubShape 与切除量
      // 一致、或派生刀体 base−result 可分析，体积/质心 1e-6）；这里只读结果 map。
      // 无计划 / baseVar 不可解 ⇒ 返回 undefined，原 L3′ 回退逐位保留。
      const emitPocketToolRebuilt = (
        reasonPrefix: 'pocket-face-profile-rebuilt' | 'pocket-tool-rebuilt',
      ): TranslateVerdict | undefined => {
        if (baseVar === undefined) return undefined;
        const entry = subtractiveToolRebuilds?.get(obj.name);
        if (!entry) return undefined;
        const tool = `${out}_cut`;
        const cutCall: CadCall = {
          out, op: 'cad.subtract', source: obj.name,
          inputs: [baseVar, tool],
          params: pdCutParams({ fuzzyValue: POCKET_PRISM_FUZZY }),
          ...((explicitBaseVar ?? supportBaseVar) !== undefined
            ? { chainBaseRef: explicitBaseVar ?? supportBaseVar }
            : {}),
        };
        return {
          kind: 'translated',
          reason: `${reasonPrefix}:${entry.plan.tier}`,
          calls: [...emitSubtractiveToolCalls(obj.name, tool, entry), cutCall],
        };
      };
      // P-next (2026-09-28, Foot corpus): the profile sketch often depends on
      // SOLID FEATURE edges (Pad.Edge8) whose projection degenerates to
      // 0/1 points — the sketch bakes (external-geometry-unresolved) and the
      // pocket loses its profile. The pocket carries its frozen result Shape:
      // shape-asset fallback keeps the chain alive (D8: honest fact).
      if (!profileVar || !baseVar || (profile !== undefined && frozenSketchNames?.has(profile) === true)) {
        const rebuiltTool = emitPocketToolRebuilt('pocket-tool-rebuilt');
        if (rebuiltTool) return rebuiltTool;
        if (shapeCarriers?.has(obj.name)) {
          return {
            kind: 'translated',
            calls: [shapeAssetCall(obj, shapeBrpFile(obj) ?? `${obj.name}.Shape.brp`)],
            reason: 'shape-asset: pocket-missing-dependency fallback',
          };
        }
        return { kind: 'baked', reason: 'pocket-missing-dependency' };
      }
      // P1.4：baseVar 已收窄为非 undefined；显式引用随行携带（仅 Body-less 生效）。
      const pocketCut = (cut: string, fuzzy: number = POCKET_PRISM_FUZZY): CadCall => ({
        out, op: 'cad.subtract', source: obj.name,
        inputs: [baseVar, cut],
        // faijs core 布尔静默退化缓解（同 POCKET_PRISM_FUZZY）：刀体边界与基体外
        // 壁**共面贴齐**时（020：Pocket_cut 的 x/y/z 三个方向的边界平面与 Pad 外
        // 壁重合），普通 BOP 会留下零厚 sliver 面——020 实测多出 4 个 7.92 mm²
        // 面（面数 15→24，面积 +63.36），体积却正确；显式 fuzzyValue 走 BOP Fuzzy
        // 后几何与真值逐位一致（worst 6.7e-9）。全 Pocket 统一加，避免按文档硬编码。
        // ThroughAll 哨兵刀体传更大值（POCKET_THROUGH_ALL_FUZZY）。
        // clearance:0（见 PD_CUT_CLEARANCE）另关贴面自动外扩：薄刀体与基体表面贴齐时
        // guard 会误判成「刀在体外」而多补 0.01mm 薄壳（055 Body003）。
        params: pdCutParams({ fuzzyValue: fuzzy }),
        ...((explicitBaseVar ?? supportBaseVar) !== undefined
          ? { chainBaseRef: explicitBaseVar ?? supportBaseVar }
          : {}),
      });
      if (!lenSym && hasNonConstantBinding(obj, 'Length')) {
        return { kind: 'baked', reason: 'pocket-length-expression-non-constant' };
      }
      // G1-pocket-face-profile（2026-12-21，fixtures/library 057）：FreeCAD 允许
      // Pocket 的 Profile 直接引用**上一特征 Shape 上的一个面**
      // （`<LinkSub value="Fillet006"><Sub value="Face4"/>`），语义 = 以该面为
      // 轮廓沿其法向切 Length。此时没有草图可挤出：旧口径把 `inputVar(Fillet006)`
      // （实体）当轮廓喂给 cad.extrude，运行期 E_EXTRUDE_FAILED
      // 「Solids are not Processed」。FCStd 的 `AddSubShape` 成员恰是该 Pocket
      // 的刀体（057 Pocket001：AddSubShape=PartShape20.brp，Length=5），导入刀体
      // 再从链头减掉即忠实发射（与阵列原件的 AddSubShape 口径同源）。刀体缺失
      // 时保持显式 gap，绝不拿实体当轮廓赌。
      const profileObjType = profile ? docObjects?.find((o) => o.name === profile)?.type : undefined;
      if (profile && profileObjType && profileObjType !== 'Sketcher::SketchObject') {
        const rebuiltFace = emitPocketToolRebuilt('pocket-face-profile-rebuilt');
        if (rebuiltFace) return rebuiltFace;
        const addSubFile = obj.properties.get('AddSubShape')?.children[0]?.attributes['file'];
        if (addSubFile) {
          const asset = addSubFile.replace(/^.*[/\\]/, '').replace(/\.brp$/i, '');
          const tool = `${out}__tool`;
          return {
            kind: 'translated',
            reason: 'pocket-face-profile-addsubshape',
            calls: [
              { out: tool, op: 'cad.import_brep', source: obj.name, inputs: [], params: { asset } },
              pocketCut(tool),
            ],
          };
        }
        return { kind: 'baked', reason: `pocket-face-profile-no-addsubshape:${profile}` };
      }
      // 2026-12-22（山峰吊坠）：Pocket 的保存态 `Shape` 按对象上的
      // `Direction` 拉伸轮廓（如 Sketch001 法向 = (−0.9397,0,0.342)，Direction
      // = (−1,0,0)，保存态刀体是沿 X 的斜拉伸面 SurfaceOfExtrusion）；faijs 的
      // `cad.extrude` 只能沿草图法向拉伸，无法复现该方向。静态检测到
      // Direction 与草图法向不平行且保存态 Shape 可用时，直接按 L3′ 冻结
      // 该 Pocket 结果，不发射猜测方向的参数化刀体。
      if (profileObjType === 'Sketcher::SketchObject' && shapeCarriers?.has(obj.name)) {
        const dir = propVecXYZ(obj, 'Direction');
        const sk = profile ? docObjects?.find((o) => o.name === profile) : undefined;
        if (dir && sk) {
          const skM = quatToMatrix(placementOf(sk).q);
          const n: [number, number, number] = [skM[2]!, skM[5]!, skM[8]!];
          const dl = Math.hypot(dir[0]!, dir[1]!, dir[2]!);
          const nl = Math.hypot(n[0]!, n[1]!, n[2]!);
          const dot = dl > 0 && nl > 0
            ? Math.abs((dir[0]! * n[0]! + dir[1]! * n[1]! + dir[2]! * n[2]!) / (dl * nl))
            : 1;
          if (dot < 1 - 1e-6) {
            const rebuiltOblique = emitPocketToolRebuilt('pocket-tool-rebuilt');
            if (rebuiltOblique) return rebuiltOblique;
            // P1-8 剩余清理（2026-12-30）：ThroughAll + 斜方向（典型 qq/山峰吊坠
            // Type=ThroughAll、Direction=(-1,0,0) 偏离草图法向）不需要猜方向：
            // ThroughAll 双向贯穿 ⇔ 沿 authored Direction 的对称长棱柱与基体求交
            // 后整体切除。faijs `cad.extrude` 的 `normal` 显式方向已支持任意方向
            // （源码 api/extrude.js「显式 normal 不变」）；方向必须换到轮廓所在帧
            // （局部草图系 Rᵀ·Direction，frame carrier 已是世界系直接用）。只允许
            // ThroughAll，其余 Type 仍回退 L3′，不猜长度/单侧方向。
            if (featureTypeOf(obj, 'pocket') === 'ThroughAll') {
              const dl = Math.hypot(dir[0]!, dir[1]!, dir[2]!);
              const dirN: [number, number, number] = [dir[0]! / dl, dir[1]! / dl, dir[2]! / dl];
              const axis = sketchExtrudeAxis(profile, docObjects, placements, frameCarrierSketchNames);
              let effDir: [number, number, number] = dirN;
              if (!axis.carriesFrame) {
                const skPl = placements?.get(profile!) ?? placementOf(sk);
                if (!isIdentityPlacement(skPl)) {
                  const m = quatToMatrix(skPl.q);
                  effDir = normalize3([
                    m[0]! * dirN[0] + m[3]! * dirN[1] + m[6]! * dirN[2],
                    m[1]! * dirN[0] + m[4]! * dirN[1] + m[7]! * dirN[2],
                    m[2]! * dirN[0] + m[5]! * dirN[1] + m[8]! * dirN[2],
                  ]);
                }
              }
              const cutVar = `${out}_cut`;
              return {
                kind: 'translated',
                reason: 'pocket-ThroughAll-oblique-symmetric',
                calls: [
                  {
                    out: cutVar, op: 'cad.extrude', source: obj.name, inputs: [profileVar],
                    params: {
                      length: BIDIRECTIONAL_SENTINEL_CLAMP,
                      backwardLength: BIDIRECTIONAL_SENTINEL_CLAMP,
                      normal: effDir,
                    },
                  },
                  pocketCut(cutVar, POCKET_THROUGH_ALL_FUZZY),
                ],
              };
            }
            return {
              kind: 'translated',
              calls: [shapeAssetCall(obj, shapeBrpFile(obj) ?? `${obj.name}.Shape.brp`)],
              reason: 'shape-asset: pocket-direction-off-profile-normal fallback',
            };
          }
        }
      }
      // M9.1/M9.2/M9.3: Type-driven semantics — explicit bake for anything
      // beyond the supported set (no silent downgrade).
      const ftype = featureTypeOf(obj, 'pocket');
      if (ftype === 'UpToFace') {
        // C2.3 (extrude-upto-face §4.3-C2 point 4): Pocket UpToFace — same
        // datum-plane path as Pad (plane target in sketch-local frame); the
        // cut direction is handled by the kernel's auto-orientation toward
        // the plane (GOTCHA: Pocket cuts INTO the material, the plane lies
        // on the far side, and the kernel flips the extrude direction).
        const upTo = propLinkSub(obj, 'UpToFace');
        if (upTo && docObjects) {
          const target = docObjects.find((o) => o.name === upTo.obj);
          if (target && target.type === 'PartDesign::Plane') {
            const pl = placementOf(target);
            const m = quatToMatrix(pl.q);
            const normal: [number, number, number] = [m[2]!, m[5]!, m[8]!];
            const skPl = placementOf(docObjects.find((o) => o.name === (profile ?? '')) ?? target);
            const skM = quatToMatrix(skPl.q);
            const dir: [number, number, number] = [skM[2]!, skM[5]!, skM[8]!];
            const denom = dir[0] * normal[0] + dir[1] * normal[1] + dir[2] * normal[2];
            if (!Number.isFinite(denom) || Math.abs(denom) < 1e-9) {
              return { kind: 'baked', reason: 'pocket-uptoface-datum-plane-parallel' };
            }
            // plane → sketch-local frame (p_local = R⁻¹(p_g − sk.p), n_local = R⁻¹ n)
            const inv = [0, 1, 2].map((c) => [skM[c]!, skM[3 + c]!, skM[6 + c]!]);
            const d = [pl.p[0] - skPl.p[0], pl.p[1] - skPl.p[1], pl.p[2] - skPl.p[2]] as [number, number, number];
            const ptLocal: [number, number, number] = [
              inv[0]![0]! * d[0] + inv[0]![1]! * d[1] + inv[0]![2]! * d[2],
              inv[1]![0]! * d[0] + inv[1]![1]! * d[1] + inv[1]![2]! * d[2],
              inv[2]![0]! * d[0] + inv[2]![1]! * d[1] + inv[2]![2]! * d[2],
            ];
            const nLocal: [number, number, number] = [
              inv[0]![0]! * normal[0] + inv[0]![1]! * normal[1] + inv[0]![2]! * normal[2],
              inv[1]![0]! * normal[0] + inv[1]![1]! * normal[1] + inv[1]![2]! * normal[2],
              inv[2]![0]! * normal[0] + inv[2]![1]! * normal[1] + inv[2]![2]! * normal[2],
            ];
            const cutVar = `${out}_cut`;
            const calls: CadCall[] = [
              {
                out: cutVar, op: 'cad.extrude', source: obj.name, inputs: [profileVar],
                params: { upTo: { plane: { point: ptLocal, normal: nLocal } } },
              },
              pocketCut(cutVar),
            ];
            return { kind: 'translated', reason: 'pocket-uptoface-via-datum-plane', calls };
          }
          // Solid-face target (`<Feature>.FaceN`): resolved statically at
          // convert time (resolveMirrorPlaneFace → mirrorPlanes map, key
          // `<feature>:<FaceN>`) — same contract as the Mirrored face refs.
          // No entry = pre-resolution failed (not planar / not loadable) →
          // keep the explicit gap, never guess.
          const pre = upTo ? mirrorPlanes?.get(`${upTo.obj}:${upTo.subs[0] ?? ''}`) : undefined;
          if (upTo && pre && docObjects) {
            const skPl = placementOf(docObjects.find((o) => o.name === (profile ?? '')) ?? obj);
            const skM = quatToMatrix(skPl.q);
            const dir: [number, number, number] = [skM[2]!, skM[5]!, skM[8]!];
            const denom = dir[0] * pre.normal[0] + dir[1] * pre.normal[1] + dir[2] * pre.normal[2];
            if (!Number.isFinite(denom) || Math.abs(denom) < 1e-9) {
              return { kind: 'baked', reason: 'pocket-uptoface-datum-plane-parallel' };
            }
            const inv = [0, 1, 2].map((c) => [skM[c]!, skM[3 + c]!, skM[6 + c]!]);
            const d = [pre.at[0] - skPl.p[0], pre.at[1] - skPl.p[1], pre.at[2] - skPl.p[2]] as [number, number, number];
            const ptLocal: [number, number, number] = [
              inv[0]![0]! * d[0] + inv[0]![1]! * d[1] + inv[0]![2]! * d[2],
              inv[1]![0]! * d[0] + inv[1]![1]! * d[1] + inv[1]![2]! * d[2],
              inv[2]![0]! * d[0] + inv[2]![1]! * d[1] + inv[2]![2]! * d[2],
            ];
            const nLocal: [number, number, number] = [
              inv[0]![0]! * pre.normal[0] + inv[0]![1]! * pre.normal[1] + inv[0]![2]! * pre.normal[2],
              inv[1]![0]! * pre.normal[0] + inv[1]![1]! * pre.normal[1] + inv[1]![2]! * pre.normal[2],
              inv[2]![0]! * pre.normal[0] + inv[2]![1]! * pre.normal[1] + inv[2]![2]! * pre.normal[2],
            ];
            const cutVar = `${out}_cut`;
            const calls: CadCall[] = [
              {
                out: cutVar, op: 'cad.extrude', source: obj.name, inputs: [profileVar],
                params: { upTo: { plane: { point: ptLocal, normal: nLocal } } },
              },
              pocketCut(cutVar),
            ];
            return { kind: 'translated', reason: 'pocket-uptoface-via-preresolved-face', calls };
          }
          // UpToFace 指向非平面实体面（如 vishon Pad.Face2 圆柱面）时无法用解析
    // 平面直接发射 cad.extrude upTo plane；该 Pocket 自身保存的冻结 Shape 就是
    // FreeCAD 已算出的精确结果，直接按 shape-asset 承接 Body 链头。
    const rebuiltUpToSolid = emitPocketToolRebuilt('pocket-tool-rebuilt');
    if (rebuiltUpToSolid) return rebuiltUpToSolid;
    if (shapeCarriers?.has(obj.name)) {
      return {
        kind: 'translated',
        calls: [shapeAssetCall(obj, shapeBrpFile(obj) ?? `${obj.name}.Shape.brp`)],
        reason: 'shape-asset: pocket-uptoface-solid-face fallback',
      };
    }
    return { kind: 'baked', reason: 'pocket-uptoface-solid-face-unsupported' };
        }
        return { kind: 'baked', reason: 'pocket-uptoface-sub-unparseable' };
      }
      if (ftype === 'UpToFirst') {
        // C2.3/C3-D4：Pocket UpToFirst = 沿切方向遇到的**第一个**终止面（见上面
        // Pad 分支的同段注释）。旧写法 `'first'` 是「base bbox 近端」，轮廓面贴
        // 表面时退化成零切深；改用内核 `'next'`（面心投影近似，口径与 FreeCAD
        // UpToFirst 对齐）。
        const baseVarUp = baseVar;
        const cutVar = `${out}_cut`;
        const calls: CadCall[] = [
          {
            out: cutVar, op: 'cad.extrude', source: obj.name, inputs: [profileVar],
            params: { upTo: 'next', baseFeature: jsExpr(baseVarUp) },
          },
          pocketCut(cutVar),
        ];
        return { kind: 'translated', reason: 'pocket-uptofirst-via-baseFeature', calls };
      }
      if (ftype !== 'Length' && ftype !== 'TwoLengths' && ftype !== 'ThroughAll') {
        return { kind: 'baked', reason: `pocket-type-${ftype}-unsupported` };
      }
      // FC ≥1.1：Pocket 的非单侧切削棱柱与 Pad 同构、方向相反——Length 指向
      // 材料内部（−n），另一侧才是 Length2。受控实测见 sideModeOf。
      // Type=TwoLengths（旧版枚举，如 Gear Box Body065 Pocket076）恒为双棱柱：
      // 即使文件无 SideType（FC≤1.0）或 SideType=One side，也优先按两侧口径，
      // 否则 Length2 被整条丢弃（实测真值切 A×(80+110)、候选只切 A×80）。
      const effMode: SideMode = ftype === 'TwoLengths' ? 'two' : sideMode;
      if (effMode !== 'one') {
        const THROUGH_ALL_DEPTH = 1e6;
        // ThroughAll 双向贯穿：Length/Length2 均不参与，两个方向都用远深哨兵。
        const pair = ftype === 'ThroughAll'
          ? { a: { value: THROUGH_ALL_DEPTH }, b: { value: -THROUGH_ALL_DEPTH } }
          : sideReachPairSym(lenSym, propScalar(obj, 'Length2'), effMode, cutDirSign);
        // C3-D7：与 Pad 同构——L2<0 时跨度整体位于草图面一侧（实测 Pocket norev
        // L=55/L2=-10 → z∈[-55,-10]）。发射「厚度 T + 平移 lo」的刀具体，再减。
        const axis = sketchExtrudeAxis(profile, docObjects, placements, frameCarrierSketchNames);
        const span = sameSideSpan(pair);
        if (span) {
          const cutVar = `${out}_cut`;
          return {
            kind: 'translated',
            reason: `pocket-${ftype}-${effMode}-same-side-offset`,
            calls: [
              { out: `${out}__ext`, op: 'cad.extrude', source: obj.name, inputs: [profileVar], literals: [[0, 0, span.thickness.value]], params: {} },
              { out: cutVar, op: 'cad.place', source: obj.name, inputs: [`${out}__ext`], params: { position: sameSideOffset(span, axis) } },
              pocketCut(cutVar, ftype === 'ThroughAll' ? POCKET_THROUGH_ALL_FUZZY_UNI : POCKET_PRISM_FUZZY),
            ],
          };
        }
        // G-BOX：两端异号 → 单条双向棱柱刀具体（无相触缝；见 bidirectionalPairExtrude）。
        const bidiCut = bidirectionalPairExtrude(`${out}_cut`, obj, profileVar, pair, axis);
        if (bidiCut) {
          return {
            kind: 'translated',
            reason: `pocket-${ftype}-${effMode}-bidirectional`,
            calls: [bidiCut, pocketCut(`${out}_cut`, ftype === 'ThroughAll' ? POCKET_THROUGH_ALL_FUZZY : POCKET_PRISM_FUZZY)],
          };
        }
        const prisms: CadCall[] = [];
        if (!scalarIsZero(pair.a)) {
          prisms.push({ out: `${out}_cut_pos`, op: 'cad.extrude', source: obj.name, inputs: [profileVar], literals: [[0, 0, emitScalar(pair.a)]], params: {} });
        }
        if (!scalarIsZero(pair.b)) {
          prisms.push({ out: `${out}_cut_neg`, op: 'cad.extrude', source: obj.name, inputs: [profileVar], literals: [[0, 0, emitScalar(pair.b)]], params: {} });
        }
        if (prisms.length === 0) {
          return { kind: 'baked', reason: 'pocket-side-mode-zero-reach' };
        }
        const cutVar = `${out}_cut`;
        const calls: CadCall[] = prisms.length === 1
          ? [{ ...prisms[0]!, out: cutVar }]
          : [...prisms, { out: cutVar, op: 'cad.union', source: obj.name, inputs: [prisms[0]!.out!, prisms[1]!.out!], params: {} }];
        calls.push(pocketCut(cutVar));
        return { kind: 'translated', reason: `pocket-${ftype}-${effMode}`, calls };
      }
      // Pocket cuts INTO the material: extrude the profile opposite the normal
      // (or along it when Reversed), then subtract from base.
      // ThroughAll (hole_puzzle corpus, 2026-09-20): FreeCAD truncates the
      // prism against the base solid, so a depth far beyond any realistic
      // base extent is safe — the subtract is exact either way.
      const THROUGH_ALL_DEPTH = 1e6;
      const depthSym = ftype === 'ThroughAll' ? { value: THROUGH_ALL_DEPTH } : (lenSym ?? { value: 0 });
      // C3: a Length bound to lifted parameters stays symbolic; ThroughAll is a
      // constant by construction, so only the Length branch ever carries `expr`.
      const signed = emitScalar(cutDirSign > 0 ? depthSym : symNeg(depthSym));
      const cutVar = `${out}_cut`;
      const calls: CadCall[] = [{
        out: cutVar, op: 'cad.extrude', source: obj.name, inputs: [profileVar], literals: [[0, 0, signed]], params: {},
      }];
      // ThroughAll **双向**哨兵刀体与基体表面近共面（外部几何 float32 漂移）
      // ⇒ 需更大 fuzzy 合并残膜，见 POCKET_THROUGH_ALL_FUZZY；单向深哨兵无接缝，
      // 用 1e-6 精确档（033 Pocket010），见 POCKET_THROUGH_ALL_FUZZY_UNI。
      calls.push(pocketCut(cutVar, ftype === 'ThroughAll' ? POCKET_THROUGH_ALL_FUZZY_UNI : POCKET_PRISM_FUZZY));
      return { kind: 'translated', calls, reason: 'pocket-prism-cut' };
    }
    case 'Part::Extrusion': {
      const base = propLink(obj, 'Base');
      const baseVar = base ? inputVar(base) : undefined;
      const openProfile = base !== undefined && openSketchNames?.has(base) === true;
      if (!baseVar || openProfile) {
        // 退化壳拉伸（源草图可证开放，如语料 010）不能喂给 cad.extrude：
        // 有冻结 Shape 时按 shape-asset 携带真实几何（与 zero-length 分支同策略）。
        const frozen = shapeBrpFile(obj);
        if (frozen) return { kind: 'translated', calls: [shapeAssetCall(obj, frozen)], reason: 'shape-asset' };
        return { kind: 'baked', reason: openProfile ? 'extrusion-open-profile' : 'extrusion-missing-base' };
      }
      // `Solid=false` 的 Part::Extrusion 结果是面壳（无实体，fuse 时体积负值），
      // faijs cad.extrude 只产出实体，不能直接替代；冻结 Shape 是同一面壳的
      // 忠实例化，后续 Offset(thicken) 仍按参数化调用。此判必须在 P1-7 非草图
      // wire 基座之前：面壳不能走实体挤出分支。
      if (obj.properties.has('Solid') && !propBool(obj, 'Solid')) {
        const shellFrozen = shapeBrpFile(obj);
        if (shellFrozen) {
          return { kind: 'translated', calls: [shapeAssetCall(obj, shellFrozen)], reason: 'shape-asset: extrusion-shell' };
        }
        return { kind: 'baked', reason: 'extrusion-shell-missing-shape' };
      }
      // Non-sketch bases (e.g. a Python/Part::Feature body or a transformed
      // solid) cannot be replayed by cad.extrude as a profile sweep; the
      // frozen Shape is the exact stored geometry (benz Extrude001).
      // P1-7 (docs/plans/2026-12-28-import-brep-reduction-plan.md): a non-sketch
      // base that is statically a pure WIRE (`Surfaces 0` frozen .brp — the
      // convert.ts `wireProfileObjects` set) IS extrusible parametrically:
      // codegen's G-wire pass wraps the frozen wire import with `cad.faceFromWire`
      // immediately before `cad.extrude`, and the convert-time equivalence gate
      // certifies (or statically freezes back to) the result. Any other
      // non-sketch base (solid / face / shell) keeps the frozen shape-asset.
      if (docObjects && base) {
        const baseObj = docObjects.find((o) => o.name === base);
        const baseIsSketch = baseObj?.type === 'Sketcher::SketchObject' || baseObj?.type === 'Part::Part2DObjectPython';
        if (baseObj && !baseIsSketch && wireProfileObjects?.has(base) !== true) {
          const frozen = shapeBrpFile(obj);
          if (frozen) {
            return { kind: 'translated', calls: [shapeAssetCall(obj, frozen)], reason: 'shape-asset: extrusion-non-sketch-base' };
          }
        }
      }
      const dir = propVecXYZ(obj, 'Dir') ?? propVec(obj, 'Dir') ?? [0, 0, 1];
      // FreeCAD 0.20+ serializes the flag as `Reversed`; older files used
      // `Reverse`. Accept both.
      const reversed = propBool(obj, 'Reversed') || propBool(obj, 'Reverse');
      // W2 (2026-09-27, Shutter Double doors): `Part::Extrusion` extrudes a
      // GLOBAL `Dir` against a profile that codegen emits in the SKETCH-LOCAL
      // frame (M8.3 — `cad.profile` lays the face on the sketch's own plane,
      // the result is re-placed afterwards). When the base sketch carries a
      // rotated Placement, the global Dir must be rotated INTO that local
      // frame (Rᵀ·dir) before extruding, or the sweep direction lies IN the
      // profile plane → zero-area degenerate solid (sketch on XZ: Q=(0,.7071,0,
      // .7071), Dir=(0,-10,0) → all faces at z≈0, volume 0). Non-sketch bases
      // (solids) are already in the global frame — leave them untouched.
      // codegen's M8.3 placement step resolves the sketch via the SAME `Base`
      // link (see its baseLinkResolution note) and re-places the result.
      let effDir = dir;
      if (docObjects && base) {
        const baseObj = docObjects.find((o) => o.name === base);
        if (baseObj?.type === 'Sketcher::SketchObject') {
          const skPl = placementOf(baseObj);
          if (!isIdentityPlacement(skPl)) {
            const m = quatToMatrix(skPl.q);
            // Rᵀ (inverse rotation): global dir → sketch-local dir
            effDir = [
              m[0]! * dir[0]! + m[3]! * dir[1]! + m[6]! * dir[2]!,
              m[1]! * dir[0]! + m[4]! * dir[1]! + m[7]! * dir[2]!,
              m[2]! * dir[0]! + m[5]! * dir[1]! + m[8]! * dir[2]!,
            ];
          }
        }
      }
      // E4 (2026-09-23): Part::Extrusion serializes in three shapes. New
      // format: LengthFwd/LengthRev (unit Dir). Old format: only Dir, whose
      // magnitude IS the extrusion length. Legacy: Length + Dir. The previous
      // code only knew the legacy shape → len=0 → E_EXTRUDE_ZERO_VECTOR on
      // 918 corpus runs.
      const lengthFwd = propNum(obj, 'LengthFwd');
      const lengthRev = propNum(obj, 'LengthRev');
      const taperAngle = propNum(obj, 'TaperAngle') ?? 0;
      if (taperAngle !== 0) {
        // No-heuristic-fallback: silently ignoring a taper would produce wrong
        // geometry. Bake with an explicit reason instead.
        return { kind: 'baked', reason: 'extrusion-taper-unsupported' };
      }
      const unitDir = normalize3(effDir);
      const calls: CadCall[] = [];
      const emitExtrude = (outName: string, fwdLen: number, revLen: number) => {
        // K 组（2026-10-03, Duct_curved_circular Extrude002）：FreeCAD 允许
        // LengthFwd/LengthRev 为负（常由 VarSet 表达式驱动，如
        // `-VarSet.Flange_Thickness`）——负值语义是「沿反方向挤 |len|」，
        // 不是零长度。旧代码只在 len>0 时发射，负长度被静默吞掉 →
        // extrusion-zero-length gap。符号折进方向：len<0 → -unitDir*|len|。
        if (fwdLen > 0) {
          calls.push({
            out: revLen !== 0 ? `${outName}_fwd` : outName,
            op: 'cad.extrude', source: obj.name, inputs: [baseVar],
            literals: [[unitDir[0] * fwdLen, unitDir[1] * fwdLen, unitDir[2] * fwdLen]], params: {},
          });
        } else if (fwdLen < 0) {
          calls.push({
            out: revLen !== 0 ? `${outName}_fwd` : outName,
            op: 'cad.extrude', source: obj.name, inputs: [baseVar],
            literals: [[(-unitDir[0] * -fwdLen) || 0, (-unitDir[1] * -fwdLen) || 0, (-unitDir[2] * -fwdLen) || 0]], params: {},
          });
        }
        if (revLen > 0) {
          calls.push({
            out: fwdLen !== 0 ? `${outName}_rev` : outName,
            op: 'cad.extrude', source: obj.name, inputs: [baseVar],
            literals: [[(-unitDir[0] * revLen) || 0, (-unitDir[1] * revLen) || 0, (-unitDir[2] * revLen) || 0]], params: {},
          });
        } else if (revLen < 0) {
          calls.push({
            out: fwdLen !== 0 ? `${outName}_rev` : outName,
            op: 'cad.extrude', source: obj.name, inputs: [baseVar],
            literals: [[(unitDir[0] * -revLen) || 0, (unitDir[1] * -revLen) || 0, (unitDir[2] * -revLen) || 0]], params: {},
          });
        }
      };
      if (lengthFwd !== undefined || lengthRev !== undefined) {
        const symmetric = propBool(obj, 'Symmetric');
        const fwd = lengthFwd ?? 0;
        const revRaw = lengthRev ?? 0;
        // FreeCAD semantics: Symmetric splits LengthFwd as HALF on each side of
        // the sketch plane (total extrusion length = LengthFwd, verified on
        // Doors_windows Extrude039223: LengthFwd=400 + Symmetric=true gives
        // Z=[-200,200], not [-400,400]); Reversed swaps the sides otherwise.
        const half = fwd / 2;
        const fwdLen = symmetric ? half : (reversed ? revRaw : fwd);
        const revLen = symmetric ? half : (reversed ? fwd : revRaw);
        // Opposite-sign lengths (e.g. Reversed=true with LengthFwd=5,
        // LengthRev=-1 - Doors_windows Extrude039431) also emit two parts
        // that must be unioned into `out`; otherwise downstream consumers
        // reference an undeclared variable (`_fwd`/`_rev` only).
        if (fwdLen !== 0 && revLen !== 0) {
          emitExtrude(out, fwdLen, revLen);
          calls.push({ out, op: 'cad.union', source: obj.name, inputs: [`${out}_fwd`, `${out}_rev`], params: {} });
        } else {
          emitExtrude(out, fwdLen, revLen);
        }
        if (calls.length === 0) {
          // GOTCHA (2026-10-05, UPE-Profiles): LengthFwd=LengthRev=0 with a
          // frozen Shape (`Shape: PartShape1.brp`) is STALE bookkeeping —
          // FreeCAD's solid lives in the frozen .brp, the zero lengths are
          // never re-evaluated on load. Baking it as a zero-length gap would
          // be wrong; the static shape-asset path carries the real geometry.
          const frozen = shapeBrpFile(obj);
          if (frozen) return { kind: 'translated', calls: [shapeAssetCall(obj, frozen)], reason: 'shape-asset' };
          return { kind: 'baked', reason: 'extrusion-zero-length' };
        }
        return { kind: 'translated', calls, reason: 'extrusion-two-sided' };
      }
      const legacyLen = propNum(obj, 'Length');
      if (legacyLen !== undefined) {
        // Legacy shape: Length + unit Dir.
        const s = reversed ? -1 : 1;
        return {
          kind: 'translated',
          calls: [{
            out, op: 'cad.extrude', source: obj.name, inputs: [baseVar],
            literals: [[s * effDir[0]! * legacyLen, s * effDir[1]! * legacyLen, s * effDir[2]! * legacyLen]], params: {},
          }],
          reason: 'extrusion-legacy-length',
        };
      }
      // Old format: |Dir| IS the extrusion length; Dir is the vector.
      const mag = Math.hypot(effDir[0], effDir[1], effDir[2]);
      if (mag <= 0) {
        // Same stale-zero bookkeeping as above (UPE-Profiles GOTCHA): a frozen
        // Shape carries the real geometry — take the static shape-asset path.
        const frozen = shapeBrpFile(obj);
        if (frozen) return { kind: 'translated', calls: [shapeAssetCall(obj, frozen)], reason: 'shape-asset' };
        return { kind: 'baked', reason: 'extrusion-zero-length' };
      }
      return {
        kind: 'translated',
        calls: [{
          out, op: 'cad.extrude', source: obj.name, inputs: [baseVar],
          literals: [reversed ? [-effDir[0], -effDir[1], -effDir[2]] : effDir], params: {},
        }],
        reason: 'extrusion-vector-dir',
      };
    }
    case 'Part::Revolution': {
      // P6: Part-workbench revolve — Source profile + axis given DIRECTLY as
      // Base/Axis PropertyVector (GOTCHA: valueX/Y/Z child-element form, NOT
      // the value="x y z" attribute form propVec reads; PartDesign::Revolution
      // instead stores a ReferenceAxis string — different serialization, so
      // this is a separate branch, not a shared one).
      const revSrc = propLink(obj, 'Source');
      const revVar = revSrc ? inputVar(revSrc) : undefined;
      if (!revVar) {
        return { kind: 'baked', reason: revSrc ? `part-revolution-source-baked-upstream:${revSrc}` : 'part-revolution-missing-source' };
      }
      // Same static gate as PartDesign::Revolution: a frozen sketch asset is a
      // raw placeholder (not a solved planar profile), so revolving it yields a
      // zero-thickness degenerate solid (Doors_windows Revolve001:
      // volume=-28298). Use the feature's own frozen Shape when present.
      if (revSrc && frozenSketchNames?.has(revSrc)) {
        const revFrozen = shapeBrpFile(obj);
        if (revFrozen) {
          return { kind: 'translated', calls: [shapeAssetCall(obj, revFrozen)], reason: 'shape-asset: part-revolution-frozen-profile' };
        }
        return { kind: 'baked', reason: 'part-revolution-profile-frozen-wire' };
      }
      const axisRaw = propVecXYZ(obj, 'Axis');
      if (!axisRaw || Math.hypot(...axisRaw) <= 0) {
        return { kind: 'baked', reason: 'part-revolution-missing-axis' };
      }
      const axis = normalize3(axisRaw);
      const base = propVecXYZ(obj, 'Base') ?? [0, 0, 0];
      const [rpx, rpy, rpz] = placementPos(obj);
      const at = [base[0]! + rpx, base[1]! + rpy, base[2]! + rpz] as [number, number, number];
      // FreeCAD 的 Angle 属性是「度」；faijs 0.51 起 `cad.revolve.angle` 基单位
      // 是**弧度**（`|angle| > 2π` 抛 E_ANGLE_OUT_OF_RANGE）。范围仍按度校验
      // （语义等价），发射时一次性折算，不做运行期猜测（见 AGENTS.md）。
      const revAngleDeg = propNum(obj, 'Angle') ?? 360;
      // FreeCAD 允许负角（反向旋转，TWS Angle=-180）；faijs revolve 只禁
      // |angle|>2π / 0，负角合法并自然反旋。
      if (revAngleDeg === 0 || Math.abs(revAngleDeg) > 360) {
        return { kind: 'baked', reason: 'part-revolution-angle-out-of-range' };
      }
      // `Solid=false` 的 Part::Revolution 是**壳体**（TWS Revolve：真值 0 solids、
      // Shape=Shell；FreeCAD 的 Part::Revolution 用 Solid 属性区分实体/壳）。
      // faijs `cad.revolve` 只产实体，且出口 `assertNonZeroSolidCount` 会把
      // 「半周轮廓扫出的开放壳」判成 0 solids 直接抛 E_PROFILE_WIRE_TRUNCATED
      // （实测 TWS revolve(Clone2D, -π)）。这类对象的参数化重放不可表达，
      // 按 L3′ 取自身冻结 Shape（Revolve.Shape.brp 即真值壳体），静态可决。
      if (obj.properties.has('Solid') && !propBool(obj, 'Solid')) {
        const shellFrozen = shapeBrpFile(obj);
        if (shellFrozen) {
          return { kind: 'translated', calls: [shapeAssetCall(obj, shellFrozen)], reason: 'shape-asset: part-revolution-solid-false-shell' };
        }
        return { kind: 'baked', reason: 'part-revolution-solid-false-no-frozen' };
      }
      const revAngle = revAngleDeg * DEG_TO_RAD;
      if (propStr(obj, 'Symmetric') === 'true') {
        return { kind: 'baked', reason: 'part-revolution-symmetric-unsupported' };
      }
      // R-2 (2026-10-08, bolt family 411/435): the Source sketch is emitted as a
      // bare `cad.profile` face in SKETCH-LOCAL frame — `cad.profile` has no
      // `plane` parameter (codegen.ts:440), and codegen's M8.3 step places only
      // the FEATURE result, never a feature's profile. So a sketch whose
      // Placement is not identity collapses onto the global XY plane (z=0)
      // while `axis`/`at` stay in the global frame — and revolving a face about
      // an axis PERPENDICULAR to that (wrong) plane is degenerate:
      // `CONSTRUCTION_FAILED: revolve: construction failed`, 411 samples strong
      // (all `Part::Revolution`, Base=(0,0,0), Axis=(0,0,1), Angle=360, Source=a
      // sketch whose Placement is the 120° cyclic rotation Q=(.5,.5,.5,.5)).
      // Same defect class as H14 (Beds loft sections, feature-translate.ts:2154):
      // place the profile by its OWN sketch Placement before revolving.
      // Non-sketch sources (shape assets / features) are already placed by their
      // own emitting statement — leave them untouched (no double-place).
      const calls: CadCall[] = [];
      let profileVar = revVar;
      const srcObj = revSrc ? docObjects?.find((o) => o.name === revSrc) : undefined;
      if (srcObj && srcObj.type === 'Sketcher::SketchObject') {
        const pl = placementOf(srcObj);
        // N-2 (2026-10-14, bolt family 411/411 RUN-FAIL): the place below exists
        // for the A5 BAKE path — `cad.profile` has no `plane` parameter
        // (codegen.ts), so a baked profile lands in sketch-LOCAL frame and must
        // be rigidly placed by the sketch's own Placement before revolving
        // around the world axis. But a PARAMETERIZABLE sketch now emits
        // `cad.createSketch({..., plane})` (faijs-sketch 0.30.10 projection fix), and
        // codegen bakes the SAME Placement into that plane frame
        // (`frameCarriers`) — the profile is ALREADY in world coordinates, so
        // this place would apply the frame a SECOND time and rotate the contour
        // off the revolve axis. Measured on ISO4762 M1,6x10:
        // `revolve(plane-sketch, Z)` OK vs `revolve(place(plane-sketch, Q), Z)`
        // → `CONSTRUCTION_FAILED: revolve: construction failed`. Suppress the
        // place exactly when codegen registered the sketch as a frame carrier;
        // the bake path (not registered) keeps the R-2 place unchanged.
        const framedByPlane = revSrc !== undefined && (frameCarrierSketchNames?.has(revSrc) ?? false);
        if (!isIdentityPlacement(pl) && !framedByPlane) {
          const pv = `${out}__profile`;
          calls.push({
            out: pv, op: 'cad.place', source: obj.name, inputs: [revVar],
            params: { rotation: [...pl.q] as [number, number, number, number], position: [...pl.p] as [number, number, number] },
          });
          profileVar = pv;
        }
      }
      calls.push({
        // GOTCHA (2026-09-25, A3 revolve REVOLVE_FAILED): same root cause as
        // the mirror branch — `cad.revolve(input, { axis, axisPoint, angle })`
        // takes the source shape as a POSITIONAL arg. `noPositionalArgs: true`
        // made renderArgs drop `inputs[0]`, emitting
        // `cad.revolve({ axis, axisPoint, angle })` with no geometry →
        // REVOLVE_FAILED at run.
        out, op: 'cad.revolve', source: obj.name, inputs: [profileVar],
        // R-REV (fixtures/library 079 Body009)：FC 的 `Reversed` 把扫掠方向
        // 整体取反（等价于「同轴反向、同角」）。faijs 的 revolve 没有方向参数，
        // 只能把轴取负来表达——旧实现从不读该属性，180° 旋转特征的实体落在
        // 镜像侧（实测候选 bb[-2.11,-2.11,6.27,0,2.11,8.5] vs 真值工具
        // bb[0,6.27,-2.11,2.11,8.5,2.11]，体积同为 13.473881）。
        params: { axis: reversedAxis(axis, obj), axisPoint: at, angle: revAngle },
      });
      return { kind: 'translated', calls, reason: 'revolution' };
    }
    case 'PartDesign::Revolution': {
      const profile = profileLink(obj);
      const profileVar = profile ? inputVar(profile) : undefined;
      if (!profileVar) {
        // P2-1 (2026-09-24, Mannequin_mp): a `revolution-missing-profile`
        // cascade lie — 13 Revolutions had a VALID Profile link (e.g.
        // Revolution033 → Sketch061) whose target sketch was baked upstream
        // (unsupported-geometry), so inputVar resolved undefined. Distinguish
        // "no link at all" from "link exists but upstream not translated".
        return { kind: 'baked', reason: profile ? `revolution-profile-baked-upstream:${profile}` : 'revolution-missing-profile' };
      }
      if (profile && frozenSketchNames?.has(profile)) {
        const revFrozen = shapeBrpFile(obj);
        if (revFrozen) {
          return { kind: 'translated', calls: [shapeAssetCall(obj, revFrozen)], reason: 'shape-asset: revolution-frozen-profile' };
        }
        return { kind: 'baked', reason: 'revolution-profile-frozen-wire' };
      }
      const angleDeg = propNum(obj, 'Angle') ?? 360;
      // ReferenceAxis is a LinkSub: the axis name (H_Axis/V_Axis/EdgeN…) is the
      // <Sub> child, not the value attribute (which names the linked sketch).
      const axisInfo = resolveAxisRef(obj, 'ReferenceAxis');
      if (!axisInfo) return { kind: 'baked', reason: 'revolution-edge-axis-unsupported' };
      // G6-2c: profile touching the rotation axis fails kernel face
      // construction at run time — judge statically NOW and gap instead.
      // (profile is non-empty here: profileVar above resolved from it.)
      if (profile && profileTouchesRevolveAxis(profile, axisInfo)) {
        return { kind: 'baked', reason: 'revolve-profile-touches-axis' };
      }
      // A5 bake path（`cad.profile` 无 plane）：轴线是世界系、剖面在草图局部系，
      // 必须反变换进局部系（见 localFrameRevolveAxis；036 Body010 实测 RUN-FAIL）。
      const localAxes = localFrameRevolveAxis(profile, axisInfo, docObjects, frameCarrierSketchNames);
      return {
        kind: 'translated',
        calls: [{
          out, op: 'cad.revolve', source: obj.name, inputs: [profileVar],
          // FC 的 Angle 是度，脚本面 0.51 起是弧度；at → axisPoint。
          params: { axis: reversedAxis(localAxes.axis, obj), axisPoint: localAxes.at, angle: angleDeg * DEG_TO_RAD },
        }],
        reason: 'pd-revolution',
      };
    }
    case 'PartDesign::Groove': {
      // P2-2 (2026-09-24): Groove = Revolution + subtract — revolve the
      // profile around the axis, then cut it from the base feature. Same
      // Profile/ReferenceAxis/Angle serialization as Revolution.
      const grooveProfile = profileLink(obj);
      const grooveProfileVar = grooveProfile ? inputVar(grooveProfile) : undefined;
      if (!grooveProfileVar) {
        return {
          kind: 'baked',
          reason: grooveProfile ? `groove-profile-baked-upstream:${grooveProfile}` : 'groove-missing-profile',
        };
      }
      if (grooveProfile && frozenSketchNames?.has(grooveProfile)) {
        const grooveFrozen = shapeBrpFile(obj);
        if (grooveFrozen) {
          return { kind: 'translated', calls: [shapeAssetCall(obj, grooveFrozen)], reason: 'shape-asset: groove-frozen-profile' };
        }
        return { kind: 'baked', reason: 'groove-profile-frozen-wire' };
      }
      // GOTCHA fix (N-7.1, 2026-10-17): same folded-base bug as Pocket — a
      // Groove cuts from the BODY's accumulated tip, not the bare BaseFeature
      // variable. Emit BODY_CHAIN_BASE for a resolvable BaseFeature so codegen
      // retargets it at the chain head; an unresolvable explicit base stays a
      // gap. A missing BaseFeature also gaps (conservative — keep Groove's
      // prior behavior) rather than implying the chain head.
      const grooveBase = propLink(obj, 'BaseFeature');
      if (!grooveBase) return { kind: 'baked', reason: 'groove-missing-base' };
      const grooveBaseObj = docObjects?.find((o) => o.name === grooveBase);
      if (
        grooveBaseObj?.type === 'PartDesign::AdditiveHelix' ||
        grooveBaseObj?.type === 'PartDesign::SubtractiveHelix'
      ) {
        const grooveHelixFrozen = shapeBrpFile(obj);
        if (grooveHelixFrozen) {
          return { kind: 'translated', calls: [shapeAssetCall(obj, grooveHelixFrozen)], reason: 'shape-asset: groove-on-helix' };
        }
      }
      const baseVar = inputVar(grooveBase) ? BODY_CHAIN_BASE : undefined;
      if (!baseVar) return { kind: 'baked', reason: 'groove-missing-base' };
      const gAngleDeg = propNum(obj, 'Angle') ?? 360;
      const gAxis = resolveAxisRef(obj, 'ReferenceAxis');
      if (!gAxis) return { kind: 'baked', reason: 'groove-edge-axis-unsupported' };
      // G6-2c: same axis-touch check as Revolution — the Groove profile lies
      // on the axis in the Mannequin family and fails kernel construction.
      if (profileTouchesRevolveAxis(grooveProfile!, gAxis)) {
        return { kind: 'baked', reason: 'groove-profile-touches-axis' };
      }
      // A5 bake path：与世界系轴线/局部系剖面同在一个 Groove 里（同 Revolution）。
      const gLocalAxes = localFrameRevolveAxis(grooveProfile, gAxis, docObjects, frameCarrierSketchNames);
      const grooveVar = `${out}_groove`;
      return {
        kind: 'translated',
        calls: [
          {
            out: grooveVar, op: 'cad.revolve', source: obj.name, inputs: [grooveProfileVar],
            // FC 的 Angle 是度，脚本面 0.51 起是弧度；at → axisPoint。
            params: { axis: reversedAxis(gLocalAxes.axis, obj), axisPoint: gLocalAxes.at, angle: gAngleDeg * DEG_TO_RAD },
          },
          // 083（2026-12-23，fixtures/library）：Groove 的刀体是「两支分离锥体」
          // （轮廓草图在 z=0 与 z=150 各有一个三角形），普通 subtract / fuzzy=1e-9
          // 的结果通不过内核 isValid 校验（invalid-shape）；显式 fuzzyValue 走 BOP Fuzzy
          // 后逐位复现真值（5621.332202，bbox 一致）。取值见 GROOVE_FUZZY：1e-4 是
          // 083 与 064 的共同可行窗（064 在 1e-6 会造出零体积 sliver）。
          // clearance:0（见 PD_CUT_CLEARANCE）：同为 PartDesign 减性 cut，关掉贴面自动外扩。
          { out, op: 'cad.subtract', source: obj.name, inputs: [baseVar, grooveVar], params: pdCutParams({ fuzzyValue: GROOVE_FUZZY }) },
        ],
        reason: 'groove-revolve-cut',
      };
    }
    case 'PartDesign::LinearPattern': {
      // P3-1 (2026-09-23): FreeCAD serializes Transformed features with the
      // patterned features in `Originals` (PropertyLinkList，可多原件混排加性/
      // 减性）；`Source` only exists on some versions.
      // 2026-12-20（fixtures/bench）：原件按 **AddSubShape** 语义解析——减性原件
      // （Pocket/Groove…）阵列的是刀具体，基体取链头；旧实现只取 Originals[0] 的
      // 「结果变量」再 union 回链，对减性原件等于把切削棱柱当加性实体 fuse
      // （7f1816e911、2874c3c966_target 实测体积/外廓翻倍）。
      const linPlan = planPatternOriginals(obj, docObjects, inputVar, lookupVar);
      if ('gap' in linPlan) {
        if (shapeCarriers?.has(obj.name)) {
          return {
            kind: 'translated',
            calls: [shapeAssetCall(obj, shapeBrpFile(obj) ?? `${obj.name}.Shape.brp`)],
            reason: `shape-asset: linear-pattern-${linPlan.gap} fallback`,
          };
        }
        if (linPlan.gap === 'missing-source') {
          // P1.5 (2026-09-28, DIP 28 corpus): Transformed features sometimes
          // serialize NEITHER Source NOR Originals (LinkList count=0) — the
          // patterned feature is implied and unrecoverable from Document.xml.
          // The pattern still carries its frozen result Shape: shape-asset
          // fallback keeps the chain alive (D8: honest fact, no fake pattern).
          if (shapeCarriers?.has(obj.name)) {
            return {
              kind: 'translated',
              calls: [shapeAssetCall(obj, shapeBrpFile(obj) ?? `${obj.name}.Shape.brp`)],
              reason: 'shape-asset: linear-pattern-missing-source fallback',
            };
          }
          return { kind: 'baked', reason: 'linear-pattern-missing-source' };
        }
        return { kind: 'baked', reason: `linear-pattern-${linPlan.gap}` };
      }
      const dirInfo = resolveAxisRef(obj, 'Direction');
      // P-next (2026-09-28, USB-2_0-type-A corpus): `Direction` routinely
      // references a SOLID FEATURE edge (`<LinkSub value="Pad003"><Sub
      // value="Edge6"/>`), not a sketch edge — resolveSketchEdgeAxis only
      // resolves sketch geometry, so the axis is unrecoverable. The pattern
      // still carries its frozen result Shape: shape-asset fallback keeps the
      // chain alive (D8: honest fact, no fake axis guess).
      if (!dirInfo) {
        if (shapeCarriers?.has(obj.name)) {
          return {
            kind: 'translated',
            calls: [shapeAssetCall(obj, shapeBrpFile(obj) ?? `${obj.name}.Shape.brp`)],
            reason: 'shape-asset: linear-pattern-edge-dir-unsupported fallback',
          };
        }
        return { kind: 'baked', reason: 'linear-pattern-edge-dir-unsupported' };
      }
      const linBase = patternBaseVar(obj, inputVar);
      if (!linBase) return { kind: 'baked', reason: 'linear-pattern-base-unresolvable' };
      const occ = Math.max(2, Math.round(propNum(obj, 'Occurrences') ?? 2));
      const length = propNum(obj, 'Length') ?? 0;
      const spacing = occ > 1 ? length / (occ - 1) : 0;
      // fixtures/bench 81ef58aebd 实测（truth Occurrences=2 / Length=40 /
      // Reversed=true）：第二份落在 **−Direction** 侧（bb x[-20,0]），即 FC 的
      // `Reversed` 把阵列方向整体取反。旧实现从不读该属性 → 副本跑到 +40 悬空
      // （solids 1→2、bboxMaxDiff=40；总体积精确相等，故 compare 只在拓扑/外廓
      // 暴露）。语料其余 LinearPattern 的 Offset 恒等于 Length/(Occurrences-1)，
      // 与本式一致。
      const reversed = propBool(obj, 'Reversed');
      // `-0` 归一成 `0`：发射进脚本的向量不该带负零（影响字节级 golden）。
      const axis = reversed
        ? dirInfo.axis.map((c) => (c === 0 ? 0 : -c))
        : dirInfo.axis;
      return {
        kind: 'translated',
        chainComplete: true,
        calls: emitPatternCalls(obj, out, 'cad.linearPattern', [axis, occ, spacing], linBase, linPlan.originals),
        reason: 'linear-pattern',
      };
    }
    case 'PartDesign::MultiTransform': {
      // FreeCAD 的 MultiTransform 把多个变换（Mirrored/LinearPattern/PolarPattern）
      // 复合到同一批 Originals 上，子变换自身不携带 Originals/BaseFeature（它们
      // 由 MultiTransform 统一引用，codegen 会跳过这些子对象）。复合变换的
      // 组合语义在 faijs 侧没有单一对应算子；特征的冻结 Shape 就是整条 Body
      // 到该特征为止的累积体，按既有 shape-asset 通道忠实导入（静态认证，
      // 不猜轴/不运行期重放），codegen 对 PartDesign 的单个 import_brep 直接
      // 替换链头。
      const mtFrozen = shapeBrpFile(obj);
      if (mtFrozen) {
        return {
          kind: 'translated',
          calls: [shapeAssetCall(obj, mtFrozen)],
          reason: 'shape-asset: multi-transform',
        };
      }
      return { kind: 'baked', reason: 'multi-transform-missing-shape' };
    }
    case 'PartDesign::Mirrored': {
      // P1-1（docs/plans/2026-12-28-import-brep-reduction-plan.md）：
      // 原「只要 Mirrored 存了 Shape 就无条件 shape-asset: mirrored-frozen 早退」
      // 已移除——它让所有 Mirrored 都退成 import_brep，参数化路径永远不可达。
      // 现在一律先尝试参数化（cad.mirrorJoin / cad.mirror），由转换期同核等价门
      // 认证：通过才发射；失败（镜像共面/共边 fuse 失败等）由门静态降级回 L3′
      // （fail-closed），不再在翻译器里预判。无法静态解析镜面/原件的形态仍按
      // 既有 baked / shape-asset fallback 分支处理。
      // K 组（2026-10-03, Metal_Box_170x130x80 / FCBL_table_parametric）：
      // PartDesign::Mirrored 镜像 Originals（或 BaseFeature 链上实体）跨越
      // MirrorPlane。主流形态：Originals count=0 + BaseFeature 空（语义 = 镜像
      // Body 链当前实体）+ MirrorPlane → 某 sketch 的 V_Axis/H_Axis；cad.mirrorJoin
      // = 原体 + 镜像体 fuse，正是 Mode::WholeShape / 无原件时的语义。
      // 有原件时走 AddSubShape 口径（见下方 normal/at 之后的分支说明）。
      // 镜像面：LinkSub → sketch 轴（V_Axis/H_Axis/N_Axis 相对 sketch placement；
      // 原点平面 XY_Plane/XZ_Plane/YZ_Plane 相对 Body origin）。
      const planeRef = propLinkSub(obj, 'MirrorPlane');
      if (!planeRef) return { kind: 'baked', reason: 'mirrored-missing-plane' };
      const planeObj = docObjects?.find((o) => o.name === planeRef.obj);
      let normal: [number, number, number] | undefined;
      let at: [number, number, number] = [0, 0, 0];
      if (planeObj && /Sketch/.test(planeObj.type)) {
        const sub = planeRef.subs[0] ?? '';
        const bodyAxis = resolveAxisRef(obj, 'MirrorPlane');
        void bodyAxis;
        // 被引用轴**位于镜像面内**，法向是 sketch 内的另一条轴。FC 源码
        // （FeatureMirrored.cpp，axisOfSketch）明确互换：`H_Axis` → getAxis(V_Axis)、
        // `V_Axis` → getAxis(H_Axis)；N_Axis 无显式分支（保持局部 +Z）。033 实测：
        // MirrorPlane=Sketch011 H_Axis（placement 恒等）时真值只与「法向 = 全局 Y」
        // 的镜面一致（体积差 2.8e-14、面积差 2.3e-13），旧实现取法向 X 得 7.520659
        // vs 真值 7.434193（差 0.0865）。
        const local = /H_Axis/.test(sub) ? [0, 1, 0] : /V_Axis/.test(sub) ? [1, 0, 0] : [0, 0, 1];
        const skM = quatToMatrix(placementOf(planeObj).q);
        normal = [
          skM[0]! * local[0]! + skM[1]! * local[1]! + skM[2]! * local[2]!,
          skM[3]! * local[0]! + skM[4]! * local[1]! + skM[5]! * local[2]!,
          skM[6]! * local[0]! + skM[7]! * local[1]! + skM[8]! * local[2]!,
        ];
        at = placementPos(planeObj);
      } else if (planeObj && /Plane/.test(planeObj.type)) {
        // origin 平面：法向 = 平面 placement 的 Z 轴
        const m = quatToMatrix(placementOf(planeObj).q);
        normal = [m[2]!, m[5]!, m[8]!];
        at = placementPos(planeObj);
      }
      if (!normal) {
        // Face reference (`<Feature>.FaceN`): resolved statically at convert
        // time by the kernel (resolveMirrorPlaneFace) and injected via
        // mirrorPlanes — the translator is synchronous. A missing entry means
        // the pre-resolution failed (not planar / not loadable) and the
        // specific failure reason was recorded there.
        const pre = mirrorPlanes?.get(planeRef.obj);
        if (pre) {
          normal = pre.normal;
          at = pre.at;
        }
      }
      if (!normal) return { kind: 'baked', reason: `mirrored-plane-ref-unsupported:${planeRef.obj}` };
      // FC 语义（FeatureTransformed::execute + Mirrored::getTransformations，1.1 源码）：
      // 变换表 = [identity, mirror]，每个原件取 **AddSubShape**（减性=刀具体、加性=
      // 挤出体）后只应用非 identity 的镜像；基体 = BaseFeature/Tip 链头。旧实现
      // `mirrorJoin(原件结果)` 对减性原件等于把「已切削完的实体」再 fuse 一次——零效果
      // （37e718eb2a：候选 Mirror5 10,392,442 vs 真值 9,484,249；真值 = 链头 − Σ
      // mirror(刀具体)，三件体积和精确吻合）。与 Linear/CircularPattern 同构，复用
      // planPatternOriginals / emitPatternCalls（chainComplete 阻止二次折叠）。
      const mirOriginals = propLinkList(obj, 'Originals');
      const mirBaseName = propLink(obj, 'BaseFeature');
      const wholeShape =
        propNum(obj, 'TransformMode') === 1 || (mirOriginals.length === 0 && !mirBaseName);
      if (wholeShape) {
        // Mode::WholeShape / 无原件无基体：镜像整个 Body 链当前实体。
        const wholeTarget = mirBaseName ? inputVar(mirBaseName) : BODY_CHAIN_BASE;
        if (!wholeTarget) return { kind: 'baked', reason: 'mirrored-missing-base' };
        return {
          kind: 'translated',
          calls: [{
            out, op: 'cad.mirrorJoin', source: obj.name, inputs: [wholeTarget],
            params: { normal, at },
          }],
          reason: 'mirror-join-whole',
        };
      }
      const mirPlan = planPatternOriginals(obj, docObjects, inputVar, lookupVar);
      if ('gap' in mirPlan) {
        // 2026-12-29（P3-1 回归修复，qq/qiuwang）：原件计划不可解析（如减性原件
        // PartDesign::Groove 的刀体变量 `<name>_groove` 未登记 →
        // subtractive-tool-var-missing）时，Mirrored 仍带有保存态 Shape（Body 链
        // 累积体）：与 LinearPattern/PolarPattern 同口径冻结回 shape-asset（L3′，
        // 同核门 fail-closed 认证），不得让不可解析的原件计划升级为产品级 gap
        // （那会把整件 converted 打成 false）。无保存态 Shape 时仍诚实 baked。
        return frozenShapeFallback(obj, shapeCarriers, `mirrored-${mirPlan.gap}`);
      }
      const mirBaseVar = patternBaseVar(obj, inputVar);
      if (!mirBaseVar) return { kind: 'baked', reason: 'mirrored-base-unresolvable' };
      return {
        kind: 'translated',
        chainComplete: true,
        calls: emitPatternCalls(obj, out, 'cad.mirror', [], mirBaseVar, mirPlan.originals, { normal, at }),
        reason: 'mirror-pattern',
      };
    }
    case 'PartDesign::PolarPattern': {
      // 2026-12-20（fixtures/bench）：与 LinearPattern 同构——Originals 可多原件
      // 混排，减性原件阵列刀具体，基体取链头（见 planPatternOriginals）。旧实现
      // 只取 Originals[0] 的「结果变量」再 union 回链：7f1816e911 的两个 Pocket
      // 原件（Extrude1/Extrude2）其中一个被漏掉，另一个被当加性实体 fuse。
      const polPlan = planPatternOriginals(obj, docObjects, inputVar, lookupVar);
      if ('gap' in polPlan) {
        if (shapeCarriers?.has(obj.name)) {
          return {
            kind: 'translated',
            calls: [shapeAssetCall(obj, shapeBrpFile(obj) ?? `${obj.name}.Shape.brp`)],
            reason: `shape-asset: polar-pattern-${polPlan.gap} fallback`,
          };
        }
        if (polPlan.gap === 'missing-source') {
          // P1.5 (2026-09-28): same empty-Originals / frozen-result fallback as
          // the LinearPattern branch above.
          if (shapeCarriers?.has(obj.name)) {
            return {
              kind: 'translated',
              calls: [shapeAssetCall(obj, shapeBrpFile(obj) ?? `${obj.name}.Shape.brp`)],
              reason: 'shape-asset: polar-pattern-missing-source fallback',
            };
          }
          return { kind: 'baked', reason: 'polar-pattern-missing-source' };
        }
        return { kind: 'baked', reason: `polar-pattern-${polPlan.gap}` };
      }
      const axisInfo = resolveAxisRef(obj, 'Axis');
      if (!axisInfo) return { kind: 'baked', reason: 'polar-pattern-edge-axis-unsupported' };
      const polBase = patternBaseVar(obj, inputVar);
      if (!polBase) return { kind: 'baked', reason: 'polar-pattern-base-unresolvable' };
      const occ = Math.max(2, Math.round(propNum(obj, 'Occurrences') ?? 2));
      // P0-2: FreeCAD PolarPattern 的 `Angle` 是**首尾实例张开的总角**（度），
      // 不是相邻两份的夹角。精确步距公式（Part::PolarPatternExtension::
      // calculateTransformations，FreeCAD main，已核对源码）：
      //   |Angle − 360| < Precision::Confusion() ⇒ step = Angle / Occurrences
      //   否则                                     ⇒ step = Angle / (Occurrences − 1)
      // （整周要除以份数：两份 360° 应相隔 180°；非整周首末实例各在一端。）
      // faijs `circularPattern(shape, axis, count, angleStep)` 的第 4 参是
      // **相邻两份夹角**，0.51 起基单位是**弧度**（缺省 2π/count），且 count > 1
      // 时要求 |step| < 2π——把总角原样传进去即 E_PATTERN_INVALID_STEP
      // （DN15_Stamped_Flange occ4/Angle360、Plate Wheel occ8/Angle360 实测中招）。
      // Mode=Spacing（枚举值 "1"）是另一种口径：步距直接取 Offset。
      const modeRaw = propStr(obj, 'Mode');
      const spacingMode = modeRaw === '1' || modeRaw === 'Spacing';
      const angle = propNum(obj, 'Angle') ?? 360;
      let stepDeg: number;
      if (spacingMode) {
        const offset = propNum(obj, 'Offset');
        if (offset === undefined || !Number.isFinite(offset)) {
          return { kind: 'baked', reason: 'polar-pattern-spacing-mode-missing-offset' };
        }
        stepDeg = offset;
      } else {
        stepDeg = Math.abs(angle - 360) < 1e-9 ? angle / occ : angle / (occ - 1);
      }
      // FC 的 `Reversed` 反转阵列方向（极阵列 = 步进取负）。语料现状：
      // Rev=true 的 PolarPattern **全部** Angle=360，此时实例集合对 step 取负
      // 封闭（-k·step ≡ (occ-k)·step），几何等价——即本分支当前无 fixtures
      // 覆盖，按 FC 属性语义实现，留待非整周样本验证。
      if (propBool(obj, 'Reversed')) stepDeg = -stepDeg;
      // 2026-12-22（扇叶）：损坏/松散 FCStd 里 PolarPattern 不在任何 Body.Group，
      // BaseFeature=Pad 而 Originals=AdditivePipe（AdditivePipe 自己也挂在
      // BaseFeature=Pad 下，且不在 Body.Group 中）。FreeCAD 重算后 PolarPattern
      // 只含 k=1..occ-1 的旋转副本（不含 k=0 原件，也不含独立 base）；常规
      // Body 内特征阵列仍走 cad.circularPattern 路径，已有大量 MATCH 依赖它。
      const polBaseLink = propLink(obj, 'BaseFeature');
      const inAnyBody = docObjects?.some((o) =>
        o.type === 'PartDesign::Body' && propLinkList(o, 'Group').includes(obj.name)) ?? false;
      const originalsShareBase = polBaseLink !== undefined && polPlan.originals.length > 0 &&
        polPlan.originals.every((o) => {
          const orig = docObjects?.find((x) => x.name === o.name);
          return orig !== undefined && propLink(orig, 'BaseFeature') === polBaseLink;
        });
      if (!inAnyBody && originalsShareBase && polPlan.originals.every((o) => o.additive)) {
        const rawLen = Math.hypot(axisInfo.axis[0], axisInfo.axis[1], axisInfo.axis[2]);
        const ax: [number, number, number] = rawLen > 1e-12
          ? [axisInfo.axis[0] / rawLen, axisInfo.axis[1] / rawLen, axisInfo.axis[2] / rawLen]
          : [0, 0, 1];
        const center = axisInfo.at;
        const rotVec = (v: readonly number[], ang: number): [number, number, number] => {
          const s = Math.sin(ang), c = Math.cos(ang);
          const dot = ax[0] * v[0]! + ax[1] * v[1]! + ax[2] * v[2]!;
          const cross: [number, number, number] = [
            ax[1] * v[2]! - ax[2] * v[1]!,
            ax[2] * v[0]! - ax[0] * v[2]!,
            ax[0] * v[1]! - ax[1] * v[0]!,
          ];
          return [
            v[0]! * c + cross[0] * s + ax[0] * dot * (1 - c),
            v[1]! * c + cross[1] * s + ax[1] * dot * (1 - c),
            v[2]! * c + cross[2] * s + ax[2] * dot * (1 - c),
          ];
        };
        const calls: CadCall[] = [];
        const rotCopyVars: string[] = [];
        for (let oi = 0; oi < polPlan.originals.length; oi++) {
          const toolVar = polPlan.originals[oi]!.toolVar;
          for (let k = 1; k < occ; k++) {
            const ang = k * stepDeg * DEG_TO_RAD;
            const s = Math.sin(ang / 2), c = Math.cos(ang / 2);
            const q: [number, number, number, number] = [ax[0] * s, ax[1] * s, ax[2] * s, c];
            const rc = rotVec(center, ang);
            const pos: [number, number, number] = [center[0] - rc[0], center[1] - rc[1], center[2] - rc[2]];
            const cv = `${out}__rot${oi}_${k}`;
            calls.push({
              out: cv, op: 'cad.place', source: obj.name, inputs: [toolVar],
              params: { rotation: q, position: pos },
            });
            rotCopyVars.push(cv);
          }
        }
        let acc = rotCopyVars[0]!;
        for (let i = 1; i < rotCopyVars.length; i++) {
          const nv = i === rotCopyVars.length - 1 ? out : `${out}__acc${i}`;
          calls.push({
            out: nv, op: 'cad.union', source: obj.name,
            inputs: [acc, rotCopyVars[i]!], params: {},
          });
          acc = nv;
        }
        return {
          kind: 'translated',
          chainComplete: true,
          reason: 'polar-pattern-loose-exclude-identity',
          calls,
        };
      }
      // 第 5 槽 `center` = 轴线上一点（缺省原点）。PolarPattern 的 Axis
      // 可以是**偏移**的 datum line（bench：7f1816e911 DatumLine001 @
      // y=92.91、b463e06803 @ y=-80），只传方向会把副本绕原点转，
      // 半径全错——必须把 resolveAxisRef 的 `at` 一起投出去。
      if (occ > CIRCULAR_PATTERN_CHUNK_LIMIT && polPlan.originals.length === 1) {
        // 大数量整周交叠阵列：一次 fuseAll 会抛 `BOOLEAN_FAILED: fuseAll:
        // unreachable`（063，76 份叶片）。分块融合几何等价，见常量注释。
        const chunkSelf = polBaseLink !== undefined &&
          !polPlan.originals[0]!.dressup &&
          polPlan.originals[0]!.additive &&
          polPlan.originals[0]!.name === polBaseLink;
        return {
          kind: 'translated',
          chainComplete: true,
          reason: 'polar-pattern-chunked-fuse',
          calls: emitCircularPatternChunked(
            obj, out,
            [axisInfo.axis, occ, stepDeg * DEG_TO_RAD, axisInfo.at],
            polBase, polPlan.originals[0]!,
            chunkSelf ? { firstK: 1, total: occ - 1 } : undefined,
          ),
        };
      }
      return {
        kind: 'translated',
        chainComplete: true,
        calls: emitPolarPatternCalls(
          obj, out, polPlan.originals, polBase, polBaseLink,
          axisInfo, occ, stepDeg * DEG_TO_RAD,
        ),
        reason: 'polar-pattern',
      };
    }
    case 'PartDesign::Fillet': {
      const base = propLinkSub(obj, 'Base');
      const baseVar = base ? inputVar(base.obj) : undefined;
      const baseObj = base ? docObjects?.find((o) => o.name === base.obj) : undefined;
      const ordinals = base ? parseEdgeSubs(base.subs) : undefined;
      const faceExpansion = !ordinals && base && base.subs.length > 0 ? dressupFaceExpansions?.get(obj.name) : undefined;
      const expandedOrdinals = ordinals ?? (faceExpansion?.ok ? faceExpansion.edgeOrdinals : undefined);
      const unexpandableSubReason = !ordinals && faceExpansion && !faceExpansion.ok
        ? `static-subelement:fillet-face-expand-failed:${faceExpansion.reason}`
        : undefined;
      const radius = propNum(obj, 'Radius');
      const idx = docObjects ? docObjects.indexOf(obj) : -1;
      const sharedBaseDressup = !!base && !!docObjects && idx >= 0 && docObjects.some((o, i) => {
        if (i >= idx) return false;
        if (o.type !== 'PartDesign::Fillet' && o.type !== 'PartDesign::Chamfer') return false;
        return propLinkSub(o, 'Base')?.obj === base.obj;
      });
      // S3：统一 dressup 裁决器（C1 策略门 → C2 全序列序号见证 → C3 remap）。
      const verdict = adjudicateDressupEdges({
        variant: 'pd-fillet',
        baseName: base?.obj,
        baseVar,
        baseType: baseObj?.type,
        edgeOrdinals: expandedOrdinals,
        hasBaseSubs: !!base && base.subs.length > 0,
        useAllEdges: propBool(obj, 'UseAllEdges'),
        isDirectImportVar: baseVar ? isDirectImportVar?.(baseVar) === true : false,
        sharedBaseDressup,
        shapeCarrier: shapeCarriers?.has(obj.name) === true,
        resolve: resolveSubelement,
        remap: edgeRemaps?.get(obj.name),
        unexpandableSubReason,
        faceExpanded: !!faceExpansion?.ok,
        validate: () => (radius === undefined || !(radius > 0) ? 'fillet-bad-radius' : undefined),
        releasePolicyGatesWithC2: true,
      });
      if (verdict.kind === 'fallback-l3') return dressupFallbackResult(obj, shapeCarriers, verdict, 'fillet');
      const filletEdges = dressupEdgeArgs(baseVar as string, verdict);
      const filletSlotErr = topologySlotError(filletEdges, 'edge', 'edges');
      if (filletSlotErr) return frozenShapeFallback(obj, shapeCarriers, filletSlotErr);
      return {
        kind: 'translated',
        calls: [{
          out, op: 'cad.fillet', source: obj.name, inputs: [baseVar as string],
          params: { edges: filletEdges, radius: radius as number },
        }],
        reason: 'fillet',
      };
    }
    case 'PartDesign::Chamfer': {
      const base = propLinkSub(obj, 'Base');
      const baseVar = base ? inputVar(base.obj) : undefined;
      const baseObj = base ? docObjects?.find((o) => o.name === base.obj) : undefined;
      const ordinals = base ? parseEdgeSubs(base.subs) : undefined;
      const faceExpansion = !ordinals && base && base.subs.length > 0 ? dressupFaceExpansions?.get(obj.name) : undefined;
      const expandedOrdinals = ordinals ?? (faceExpansion?.ok ? faceExpansion.edgeOrdinals : undefined);
      const unexpandableSubReason = !ordinals && faceExpansion && !faceExpansion.ok
        ? `static-subelement:chamfer-face-expand-failed:${faceExpansion.reason}`
        : undefined;
      const idx = docObjects ? docObjects.indexOf(obj) : -1;
      const sharedBaseDressup = !!base && !!docObjects && idx >= 0 && docObjects.some((o, i) => {
        if (i >= idx) return false;
        if (o.type !== 'PartDesign::Fillet' && o.type !== 'PartDesign::Chamfer') return false;
        return propLinkSub(o, 'Base')?.obj === base.obj;
      });
      // S3：统一 dressup 裁决器（同 Fillet；D2 减性基门保留在 C1，C2 见证可放行）。
      const verdict = adjudicateDressupEdges({
        variant: 'pd-chamfer',
        baseName: base?.obj,
        baseVar,
        baseType: baseObj?.type,
        edgeOrdinals: expandedOrdinals,
        hasBaseSubs: !!base && base.subs.length > 0,
        useAllEdges: propBool(obj, 'UseAllEdges'),
        isDirectImportVar: baseVar ? isDirectImportVar?.(baseVar) === true : false,
        sharedBaseDressup,
        shapeCarrier: shapeCarriers?.has(obj.name) === true,
        resolve: resolveSubelement,
        remap: edgeRemaps?.get(obj.name),
        unexpandableSubReason,
        faceExpanded: !!faceExpansion?.ok,
        releasePolicyGatesWithC2: true,
      });
      if (verdict.kind === 'fallback-l3') return dressupFallbackResult(obj, shapeCarriers, verdict, 'chamfer');
      const edges = dressupEdgeArgs(baseVar as string, verdict);
      const pdChamferSlotErr = topologySlotError(edges, 'edge', 'edges');
      if (pdChamferSlotErr) return frozenShapeFallback(obj, shapeCarriers, pdChamferSlotErr);
      // ChamferType enum (FeatureChamfer.cpp:55): 0 "Equal distance" (the
      // default when the property is absent, i.e. files predating it),
      // 1 "Two distances", 2 "Distance and Angle".
      const type = Math.round(propNum(obj, 'ChamferType') ?? 0);
      const size = propNum(obj, 'Size');
      if (type === 1) {
        const size2 = propNum(obj, 'Size2');
        if (size === undefined || !(size > 0) || size2 === undefined || !(size2 > 0)) {
          return frozenShapeFallback(obj, shapeCarriers, 'chamfer-bad-two-distances');
        }
        return {
          kind: 'translated',
          calls: [{
            out, op: 'cad.chamfer', source: obj.name, inputs: [baseVar as string],
            params: { edges, type: 'twoDistances', width1: size, width2: size2 },
          }],
          reason: 'chamfer-two-distances',
        };
      }
      if (type === 2) {
        // FreeCAD's Angle is degrees, range 0–180 (floatAngle); cad.chamfer 的
        // distanceAngle.angle 基单位是**弧度**（0.51 起），只收开区间 (0, π/2)。
        const angleDeg = propNum(obj, 'Angle');
        if (size === undefined || !(size > 0) || angleDeg === undefined || !(angleDeg > 0 && angleDeg < 90)) {
          return frozenShapeFallback(obj, shapeCarriers, 'chamfer-bad-distance-angle');
        }
        // W4 (2026-01-01, iPhone se5)：45° 距离角倒角 = 两面等距的 equal 倒角。
        // occt-wasm 0.58 的 raw `chamferDistAngle` 只收 TopoDS_Solid，而
        // `cad.union`（Pad 链头合并）返回单 solid 的 Compound 句柄——对链头发射
        // distanceAngle 会在运行期炸 `chamferDistAngle: TopoDS::Solid`（实测
        // cad.box 双体 union 后 distanceAngle 失败、equal 成功）。equal 走
        // chamferWithHistory 接受 compound，且 45° 几何逐位相同（occt 对拍：
        // vol 5993.6625 / area 2188.154664466 两者一致）。这里静态改写，发射
        // 的脚本永不撞内核的 Solid 强转；非 45° 仍走 distanceAngle。
        if (Math.abs(angleDeg - 45) < 1e-9) {
          return {
            kind: 'translated',
            calls: [{
              out, op: 'cad.chamfer', source: obj.name, inputs: [baseVar as string],
              params: { edges, type: 'equal', width: size },
            }],
            reason: 'chamfer-distance-angle-45-equal',
          };
        }
        return {
          kind: 'translated',
          calls: [{
            out, op: 'cad.chamfer', source: obj.name, inputs: [baseVar as string],
            params: { edges, type: 'distanceAngle', width: size, angle: angleDeg * DEG_TO_RAD },
          }],
          reason: 'chamfer-distance-angle',
        };
      }
      if (type !== 0) return frozenShapeFallback(obj, shapeCarriers, `chamfer-unknown-type: ${type}`);
      if (size === undefined || !(size > 0)) return frozenShapeFallback(obj, shapeCarriers, 'chamfer-bad-size');
      return {
        kind: 'translated',
        calls: [{
          out, op: 'cad.chamfer', source: obj.name, inputs: [baseVar as string],
          params: { edges, type: 'equal', width: size },
        }],
        reason: 'chamfer-equal',
      };
    }
    case 'Part::Chamfer': {
      // P8: Part-workbench chamfer. GOTCHA: edge selection AND sizes do NOT
      // live in Document.xml — the `Edges` property points at a binary
      // PropertyFilletEdges ZIP member (parsed by convert, passed in via
      // filletEdgesData). XML-only reading yields no size at all.
      const chBase = propLink(obj, 'Base');
      const chBaseVar = chBase ? inputVar(chBase) : undefined;
      const chBaseObj = chBase ? docObjects?.find((o) => o.name === chBase) : undefined;
      const chEntries = filletEdgesData?.get(obj.name);
      const chOrdinals = chEntries?.map((e) => e.edge);
      // S3：Part-workbench 倒角统一裁决（变换/非 PartDesign 基门 + remap/C2 见证）。
      const verdict = adjudicateDressupEdges({
        variant: 'part-chamfer',
        baseName: chBase,
        baseVar: chBaseVar,
        baseType: chBaseObj?.type,
        edgeOrdinals: chOrdinals,
        hasBaseSubs: true,
        entriesMissing: !chEntries || chEntries.length === 0,
        isDirectImportVar: false,
        sharedBaseDressup: false,
        shapeCarrier: shapeCarriers?.has(obj.name) === true,
        resolve: resolveSubelement,
        remap: edgeRemaps?.get(obj.name),
        validate: () => {
          if (!chEntries || chEntries.length === 0) return undefined;
          const sizes = new Set(chEntries.map((e) => e.size1));
          return sizes.size > 1 ? 'chamfer-mixed-sizes' : undefined;
        },
        releasePolicyGatesWithC2: true,
      });
      if (verdict.kind === 'fallback-l3') return dressupFallbackResult(obj, shapeCarriers, verdict, 'chamfer');
      const chLooseEdges = dressupEdgeArgs(chBaseVar as string, verdict);
      const chSlotErr = topologySlotError(chLooseEdges, 'edge', 'edges');
      if (chSlotErr) return frozenShapeFallback(obj, shapeCarriers, chSlotErr);
      // Asymmetric size1 != size2 (two-distance chamfer): 0 corpus
      // occurrences; the Size1/Size2 face-side correspondence to
      // cad.chamfer twoDistances width1/width2 is unverified — frozen Shape.
      if (chEntries!.some((e) => e.size1 !== e.size2)) {
        return frozenShapeFallback(obj, shapeCarriers, 'chamfer-asymmetric-sizes');
      }
      const chSize = chEntries![0]!.size1;
      if (!(chSize > 0)) return frozenShapeFallback(obj, shapeCarriers, 'chamfer-bad-size');
      return {
        kind: 'translated',
        calls: [{
          out, op: 'cad.chamfer', source: obj.name, inputs: [chBaseVar as string],
          params: { edges: chLooseEdges, type: 'equal', width: chSize },
        }],
        reason: 'part-chamfer-equal',
      };
    }
    case 'Part::Fillet': {
      // P9: Part-workbench fillet. Same binary PropertyFilletEdges member as
      // Part::Chamfer (parsed by convert, passed in via filletEdgesData). The
      // radius lives ONLY in that binary member — Document.xml carries no
      // usable radius.
      const fBase = propLink(obj, 'Base');
      const fBaseVar = fBase ? inputVar(fBase) : undefined;
      const fBaseObj = fBase ? docObjects?.find((o) => o.name === fBase) : undefined;
      const fEntries = filletEdgesData?.get(obj.name);
      const fOrdinals = fEntries?.map((e) => e.edge);
      // S3：Part-workbench 圆角统一裁决（变换/非 PartDesign 基门 + remap/C2 见证）。
      const verdict = adjudicateDressupEdges({
        variant: 'part-fillet',
        baseName: fBase,
        baseVar: fBaseVar,
        baseType: fBaseObj?.type,
        edgeOrdinals: fOrdinals,
        hasBaseSubs: true,
        entriesMissing: !fEntries || fEntries.length === 0,
        isDirectImportVar: false,
        sharedBaseDressup: false,
        shapeCarrier: shapeCarriers?.has(obj.name) === true,
        resolve: resolveSubelement,
        remap: edgeRemaps?.get(obj.name),
        validate: () => {
          if (!fEntries || fEntries.length === 0) return undefined;
          if (fEntries.some((e) => e.size1 !== e.size2)) return 'fillet-asymmetric-sizes';
          const radii = new Set(fEntries.map((e) => e.size1));
          if (radii.size > 1) return 'fillet-variable-radius';
          if (!(fEntries[0]!.size1 > 0)) return 'fillet-bad-radius';
          return undefined;
        },
        releasePolicyGatesWithC2: true,
      });
      if (verdict.kind === 'fallback-l3') return dressupFallbackResult(obj, shapeCarriers, verdict, 'fillet');
      const fLooseEdges = dressupEdgeArgs(fBaseVar as string, verdict);
      const fSlotErr = topologySlotError(fLooseEdges, 'edge', 'edges');
      if (fSlotErr) return frozenShapeFallback(obj, shapeCarriers, fSlotErr);
      return {
        kind: 'translated',
        calls: [{
          out, op: 'cad.fillet', source: obj.name, inputs: [fBaseVar as string],
          params: { edges: fLooseEdges, radius: fEntries![0]!.size1 },
        }],
        reason: 'part-fillet',
      };
    }
    case 'PartDesign::AdditivePipe':
    case 'PartDesign::SubtractivePipe': {
      // P1-4: PartDesign Pipe → cad.sweep / cad.sweepRaw.
      // Only the single-section Constant mode over sketch profile + sketch
      // spine is statically replayable. Multi-section (Transformation !=
      // Constant, Sections non-empty), Auxiliary/Binormal steering, and
      // Reversed/Midplane are properties of this object alone → frozen Shape.
      const pipeTrans = propStr(obj, 'Transformation') ?? '0';
      if ((pipeTrans !== '0' && pipeTrans !== 'Constant') || propLinkList(obj, 'Sections').length > 0) {
        return frozenShapeFallback(obj, shapeCarriers, 'pipe-multisection-unsupported');
      }
      if (propBool(obj, 'Reversed') || propBool(obj, 'Midplane')) {
        return frozenShapeFallback(obj, shapeCarriers, 'pipe-reversed-midplane-unsupported');
      }
      const pipeModeRaw = propStr(obj, 'Mode') ?? '0';
      const pipeMode =
        pipeModeRaw === 'Standard' ? '0'
          : pipeModeRaw === 'Fixed' ? '1'
            : pipeModeRaw === 'Frenet' ? '2'
              : pipeModeRaw;
      if (pipeMode !== '0' && pipeMode !== '1' && pipeMode !== '2') {
        return frozenShapeFallback(obj, shapeCarriers, `pipe-mode-unsupported:${pipeModeRaw}`);
      }
      const pipeTransitionRaw = propStr(obj, 'Transition');
      const pipeTransition: 'transformed' | 'rightCorner' | 'roundCorner' | undefined =
        pipeTransitionRaw === undefined || pipeTransitionRaw === '0' || pipeTransitionRaw === 'Transformed'
          ? 'transformed'
          : pipeTransitionRaw === '1' || pipeTransitionRaw === 'Right corner' || pipeTransitionRaw === 'RightCorner'
            ? 'rightCorner'
            : pipeTransitionRaw === '2' || pipeTransitionRaw === 'Round corner' || pipeTransitionRaw === 'RoundCorner'
              ? 'roundCorner'
              : undefined;
      if (pipeTransition === undefined) {
        return frozenShapeFallback(obj, shapeCarriers, `pipe-transition-unmapped:${pipeTransitionRaw ?? ''}`);
      }
      const pipeProfileSub = propLinkSub(obj, 'Profile');
      const pipeSpineSub = propLinkSub(obj, 'Spine');
      const pipeProfileName = pipeProfileSub?.obj;
      const pipeSpineName = pipeSpineSub?.obj;
      const pipeProfileObj = pipeProfileName ? docObjects?.find((o) => o.name === pipeProfileName) : undefined;
      const pipeSpineObj = pipeSpineName ? docObjects?.find((o) => o.name === pipeSpineName) : undefined;
      const pipeNonReplay =
        !pipeProfileName || !pipeSpineName ||
        pipeProfileObj?.type !== 'Sketcher::SketchObject' ||
        pipeSpineObj?.type !== 'Sketcher::SketchObject' ||
        (pipeProfileSub?.subs.length ?? 0) > 0 ||
        frozenSketchNames?.has(pipeProfileName) === true ||
        frozenSketchNames?.has(pipeSpineName) === true ||
        profileFaceSketchNames?.has(pipeSpineName) === true ||
        !sketchSelectedEdgesCoverAll(pipeSpineObj!, pipeSpineSub?.subs ?? []);
      if (pipeNonReplay) {
        return frozenShapeFallback(obj, shapeCarriers, 'pipe-nonreplay-input');
      }
      const pipeProfileVar = inputVar(pipeProfileName!);
      const pipeSpineVar = inputVar(pipeSpineName!);
      if (!pipeProfileVar) {
        return { kind: 'baked', reason: `pipe-profile-baked-upstream:${pipeProfileName}` };
      }
      if (!pipeSpineVar) {
        return { kind: 'baked', reason: `pipe-spine-baked-upstream:${pipeSpineName}` };
      }
      // Mode: Standard(0) / Fixed(1) → fixed trihedron; Frenet(2) → frenet.
      // Always use sweepRaw: basic cad.sweep's auto strategy altered the
      // surface/area of 001's circular pipe (63359.127/17956.04 vs truth
      // 63359.215/17249.22), while sweepRaw{transitionMode:'transformed'}
      // matches FreeCAD's OCCT pipe exactly.
      const pipeFrenet = pipeMode === '2';
      const adv: Record<string, unknown> = { transitionMode: pipeTransition };
      if (pipeFrenet) adv.orientation = 'frenet';
      return {
        kind: 'translated',
        calls: [{
          out, op: 'cad.sweepRaw', source: obj.name, inputs: [pipeProfileVar, pipeSpineVar], params: adv,
        }],
        reason: 'pipe-sweepRaw',
      };
    }
    case 'PartDesign::AdditiveLoft':
    case 'PartDesign::SubtractiveLoft': {
      // P1-4: PartDesign Loft → cad.loft([Profile, ...Sections], opts).
      // Sketch sections are emitted in world frame by their plane carriers;
      // an unframed fallback sketch needs the same per-section `cad.place`
      // as Part::Loft. Non-sketch / point-section / <2 sections → frozen Shape.
      if (propBool(obj, 'Reversed') || propBool(obj, 'Midplane')) {
        return frozenShapeFallback(obj, shapeCarriers, 'loft-reversed-midplane-unsupported');
      }
      const loftProfileSub = propLinkSub(obj, 'Profile');
      if (!loftProfileSub || loftProfileSub.subs.length > 0) {
        return frozenShapeFallback(obj, shapeCarriers, 'loft-profile-link-unsupported');
      }
      const loftSections = [loftProfileSub.obj, ...propLinkList(obj, 'Sections')];
      const loftClosed = propBool(obj, 'Closed');
      if (loftSections.length < 2 || (loftClosed && loftSections.length < 3)) {
        return frozenShapeFallback(obj, shapeCarriers, 'loft-missing-sections');
      }
      const loftObjs = loftSections.map((n) => docObjects?.find((o) => o.name === n));
      const loftNonReplay =
        loftObjs.some((o) => o === undefined || o.type !== 'Sketcher::SketchObject' || LOFT_POINT_SECTION_TYPES.has(o.type)) ||
        loftSections.some((n) => frozenSketchNames?.has(n) === true);
      if (loftNonReplay) {
        return frozenShapeFallback(obj, shapeCarriers, 'loft-nonreplay-input');
      }
      const loftSectionVars = loftSections.map((n) => inputVar(n));
      const loftMissingIdx = loftSectionVars.findIndex((v) => v === undefined);
      if (loftMissingIdx >= 0) {
        return frozenShapeFallback(obj, shapeCarriers, `loft-section-baked-upstream:${loftSections[loftMissingIdx]}`);
      }
      const loftCalls: CadCall[] = [];
      const loftPlacedVars = loftSectionVars.map((v, i) => {
        const sec = loftObjs[i]!;
        const pl = placementOf(sec);
        const framedByPlane = frameCarrierSketchNames?.has(loftSections[i]!) ?? false;
        if (isIdentityPlacement(pl) || framedByPlane) return v!;
        const pv = `${out}__sec${i}`;
        loftCalls.push({
          out: pv, op: 'cad.place', source: obj.name, inputs: [v!],
          params: {
            rotation: [...pl.q] as [number, number, number, number],
            position: [...pl.p] as [number, number, number],
          },
        });
        return pv;
      });
      const loftParams: Record<string, unknown> = {};
      if (propBool(obj, 'Ruled') === false) loftParams.ruled = false;
      if (loftClosed) loftParams.closed = true;
      loftCalls.push({
        out, op: 'cad.loft', source: obj.name, inputs: [],
        literals: [jsExpr(`[${loftPlacedVars.join(', ')}]`)], params: loftParams,
      });
      return { kind: 'translated', calls: loftCalls, reason: 'loft-parametric' };
    }
    case 'Part::Sweep': {
      // P2-3: FreeCAD Part::Sweep → cad.sweep(profile, spine, opts).
      // Real FCStd (corpus-verified 2026-09-24): the section is carried in
      // `Sections` (App::PropertyLinkList, usually length 1) — NOT `Profile`,
      // which is absent in the corpus. We accept either, preferring the
      // standard `Profile` and falling back to `Sections[0]`.
      // The path is `Spine` (App::PropertyLinkSub): { obj: sketch, subs: edges }.
      // We pass the base object as the spine; cad.sweep now tolerates a face
      // argument and takes its outer-ring wire as the path (api/sweep.ts
      // toProfileWireView), which is exact for the dominant case where the
      // selected sub-edges ARE the full outline. Multi-edge sub-path selection
      // that is a strict subset is a P4-1 refinement (curve/attachment).
      // Mode: Frenet (0, default) / Binormal (1) / Auxiliary (2). Auxiliary
      // needs a second supporting spine we do not carry → honest bake. Check
      // this BEFORE dependency resolution: an unsupported mode is a property of
      // this object alone, independent of whether its profile/spine resolved
      // (cf. the "Auxiliary mode" test where inputVar is stubbed away).
      // NOTE (N-3 census, 2026-10-14): `Mode` is ABSENT on all 268 corpus
      // sweep features — orientation lives in the `Frenet` BOOL property
      // (wiki: "Frenet: true or false (default)"). The Mode branches below are
      // therefore legacy-defensive only.
      const modeRaw = propStr(obj, 'Mode');
      if (modeRaw === 'Auxiliary' || modeRaw === '2') {
        return { kind: 'baked', reason: 'sweep-auxiliary-unsupported' };
      }
      // Frenet=false is the FreeCAD default (wiki) AND the faijs kernel default
      // (basic cad.sweep hardwires sweepPipeShell(frenet=false) — probe-measured
      // identical to orientation:'fixed'), so an absent Frenet means FALSE.
      const frenet = modeRaw === 'Frenet' || modeRaw === '0' || propBool(obj, 'Frenet');
      const transition = normalizeSweepTransition(propStr(obj, 'Transition'));
      if (transition === undefined) {
        return { kind: 'baked', reason: `sweep-transition-unmapped:${propStr(obj, 'Transition')}` };
      }
      const sweepProfile = propLink(obj, 'Profile') ?? propLinkList(obj, 'Sections')[0];
      // 多截面扫掠（Sections 有 2+ 个截面）不是单截面 sweepRaw：只取第一个
      // 截面会沿错位的路径扫出失败（01：Sweep 的 Sections=[Sketch, Sketch001]）。
      // 冻结 Shape 是该 PipeShell 的精确结果，直接按 shape-asset 导入。
      if (propLinkList(obj, 'Sections').length > 1) {
        const multiFrozen = shapeBrpFile(obj);
        if (multiFrozen) {
          return { kind: 'translated', calls: [shapeAssetCall(obj, multiFrozen)], reason: 'shape-asset: multi-section-sweep' };
        }
        return { kind: 'baked', reason: 'sweep-multi-section-unsupported' };
      }
      const sweepSpineSub = propLinkSub(obj, 'Spine');
      const sweepSpine = sweepSpineSub?.obj;
      const sweepProfileVar = sweepProfile ? inputVar(sweepProfile) : undefined;
      const profileVar = sweepProfileVar;
      const spineVar = sweepSpine ? inputVar(sweepSpine) : undefined;
      // 冻结草图/非草图曲面（Connect / Connect002 等 Python 生成体，或 Spine 多
      // 子边选择）喂给 cad.sweepRaw 会因 section/spine 拓扑不是单个 face/wire 失败
      // （ClassA+Surface / demo / NewMI）。这些输入无法静态重放时直接用冻结 Sweep。
      const sweepProfObj = sweepProfile ? docObjects?.find((o) => o.name === sweepProfile) : undefined;
      const sweepSpineObj = sweepSpine ? docObjects?.find((o) => o.name === sweepSpine) : undefined;
      const sweepNonReplayInput =
        (sweepProfile !== undefined && frozenSketchNames?.has(sweepProfile) === true) ||
        (sweepSpine !== undefined && frozenSketchNames?.has(sweepSpine) === true) ||
        // Any explicit sub-edge selection is dropped when the emitted call
        // passes the whole base sketch/feature as the spine. A subset (e.g.
        // Kitchen_cabinet_base Sweep001: Sketch022 Edge4/3/2 = open U path
        // out of 8 edges) sweeps the wrong wire/face; the frozen Shape is the
        // exact reference. Previously the SketchObject case was excluded.
        (sweepSpineSub !== undefined && sweepSpineSub.subs.length > 0) ||
        sweepProfObj?.type === 'Part::FeaturePython' ||
        sweepProfObj?.type === 'Part::Part2DObjectPython' ||
        sweepSpineObj?.type === 'Part::FeaturePython' ||
        sweepSpineObj?.type === 'Part::Part2DObjectPython' ||
        // Sweeping a section along a Part::Helix (threads; Screw M3x12)
        // exercises a kernel path whose volume/section solve drifts from
        // FreeCAD (18.61 vs 36.25 mm3) - take the frozen Shape statically.
        sweepSpineObj?.type === 'Part::Helix' ||
        sweepSpineObj?.type === 'Part::Feature';
      if (sweepNonReplayInput) {
        const sweepFrozen = shapeBrpFile(obj);
        if (sweepFrozen) {
          return { kind: 'translated', calls: [shapeAssetCall(obj, sweepFrozen)], reason: 'shape-asset: sweep-nonreplay-input' };
        }
      }
      if (!profileVar) {
        return { kind: 'baked', reason: sweepProfile ? `sweep-profile-baked-upstream:${sweepProfile}` : 'sweep-missing-profile' };
      }
      if (!spineVar) {
        return { kind: 'baked', reason: sweepSpine ? `sweep-spine-baked-upstream:${sweepSpine}` : 'sweep-missing-spine' };
      }
      // N-3 (2026-10-14): faijs 0.31.2 split sweep into the dual-kernel basic
      // `cad.sweep(profile, spine)` — option set EMPTY (two-kernel
      // intersection) — and the occt-only escape hatch. The old
      // emission `cad.sweep(..., { frenet, transitionMode })` was silently
      // dropped by the op wrapper (define-op `runImpl(...args)` ignores extra
      // positionals), i.e. every option we "passed" was a lie the kernel
      // never saw. Emission is now a static function of (Frenet, Transition):
      //
      //   Frenet=false + Transformed(0)  → zero-option basic cad.sweep
      //       (kernel default IS FreeCAD's Frenet=false + Transformed;
      //        probe: basic zero-option == orientation:'fixed' ==
      //        sweepPipeShell(false,false), and OCCT's default transition is
      //        Transformed — 'right' is its legacy alias)
      //   Frenet=true  + Transformed(0)  → sweepRaw { frenet: true }
      //       (old sweepPipeShell path — documented byte-compatible with the
      //        pre-S3 behavior; FreeCAD Frenet=true is SetMode(true))
      //   *            + Right corner(1) → sweepRaw { [orientation:
      //       'frenet',] transitionMode: 'rightCorner' }   (sweepFull path)
      //   *            + Round corner(2) → sweepRaw { [orientation:
      //       'frenet',] transitionMode: 'roundCorner' }
      //
      // GOTCHA: in the sweepFull path `frenet` is IGNORED (sweepFns.js
      // toSweepFullOptions maps only `orientation`) — Frenet must travel as
      // orientation:'frenet' there or it is silently dropped (the very defect
      // class this branch is fixing). Probe-verified all three sweepFull
      // forms run on occt-wasm, and rightCorner vs roundCorner produce
      // measurably different solids (vol 3571.754 vs 3529.416).
      // sweepRaw (renamed from sweepAdvanced in faijs 2026-11-16, same option
      // object) is occt-only; this pipeline's consumption surface is
      // occt-wasm — documented, not gated (feature-translate is
      // engine-agnostic and has no engine input).
      const calls: CadCall[] = [];
      if (transition === 'right') {
        if (frenet) {
          calls.push({
            out, op: 'cad.sweepRaw', source: obj.name, inputs: [profileVar, spineVar],
            params: { frenet: true },
          });
        } else {
          calls.push({
            out, op: 'cad.sweep', source: obj.name, inputs: [profileVar, spineVar], params: {},
          });
        }
      } else {
        const adv: Record<string, unknown> = { transitionMode: transition };
        if (frenet) adv.orientation = 'frenet';
        calls.push({
          out, op: 'cad.sweepRaw', source: obj.name, inputs: [profileVar, spineVar], params: adv,
        });
      }
      return { kind: 'translated', calls, reason: 'part-sweep' };
    }
    case 'Part::Loft': {
      // P2-3: FreeCAD Part::Loft → cad.loft([sections], opts). `Sections` is a
      // PropertyLinkList of already-translated profile faces/wires; cad.loft
      // adapts each face → outer-ring wire (api/loft.ts toProfileWireView).
      const sections = propLinkList(obj, 'Sections');
      // Closed loft needs a `closed` option cad.loft does not expose → honest
      // bake. Check this BEFORE dependency resolution: an unsupported option is
      // a property of this object alone, independent of whether its sections
      // resolved (cf. the "Closed=true" test where inputVar is stubbed away).
      if (propBool(obj, 'Closed')) return { kind: 'baked', reason: 'loft-closed-unsupported' };
      // N-2 audit (2026-10-14, Hirth-joint-generator): a VERTEX section
      // (PartDesign::Point / Draft::Point — see LOFT_POINT_SECTION_TYPES)
      // cannot be consumed by cad.loft. Static check on the section TYPES
      // alone (no dependency resolution needed — same placement discipline as
      // the Closed check above).
      const pointSections = sections.filter((s) => {
        const o = docObjects?.find((x) => x.name === s);
        return o !== undefined && LOFT_POINT_SECTION_TYPES.has(o.type);
      });
      if (pointSections.length > 0) {
        if (shapeCarriers?.has(obj.name)) {
          return {
            kind: 'translated',
            calls: [shapeAssetCall(obj, shapeBrpFile(obj) ?? `${obj.name}.Shape.brp`)],
            reason: `shape-asset: loft-point-section-unsupported fallback (${pointSections.join(',')})`,
          };
        }
        return { kind: 'baked', reason: `loft-point-section-unsupported:${pointSections[0]}` };
      }
      const sectionVars = sections.map((s) => inputVar(s));
      const frozenSections = sections.some((s) => frozenSketchNames?.has(s) === true);
      const nonSketchSections = sections.some((s) => {
        const sec = docObjects?.find((o) => o.name === s);
        return sec !== undefined && sec.type !== 'Sketcher::SketchObject';
      });
      if (frozenSections || nonSketchSections) {
        const loftFrozen = shapeBrpFile(obj);
        if (loftFrozen) {
          return {
            kind: 'translated',
            calls: [shapeAssetCall(obj, loftFrozen)],
            reason: nonSketchSections ? 'shape-asset: loft-non-sketch-section' : 'shape-asset: loft-frozen-section',
          };
        }
      }
      if (sections.length < 2) {
        // Genuinely fewer than two profiles. A saved Part::Loft shape (old
        // FreeCAD files that lost their Sections link list, e.g. 030 Nordic
        // NRF24L01_plus) is still the exact frozen result → L3 shape asset.
        if (shapeCarriers?.has(obj.name)) {
          return {
            kind: 'translated',
            calls: [shapeAssetCall(obj, shapeBrpFile(obj) ?? `${obj.name}.Shape.brp`)],
            reason: 'shape-asset: loft-missing-sections fallback',
          };
        }
        return { kind: 'baked', reason: 'loft-missing-sections' };
      }
      const missingIdx = sectionVars.findIndex((v) => v === undefined);
      if (missingIdx >= 0) {
        // 某截面本身无法参数化（例如纯点草图 Sketch010 = 顶点截面，benz）：
        // 冻结 Loft.Shape 是该 ThruSections 的精确结果，可直接承接。
        if (shapeCarriers?.has(obj.name)) {
          return {
            kind: 'translated',
            calls: [shapeAssetCall(obj, shapeBrpFile(obj) ?? `${obj.name}.Shape.brp`)],
            reason: `shape-asset: loft-section-baked-upstream fallback (${sections[missingIdx]})`,
          };
        }
        // A section resolved to an object that itself got baked upstream → we
        // cannot reconstruct its geometry here → honest bake with the culprit.
        return { kind: 'baked', reason: `loft-section-baked-upstream:${sections[missingIdx]}` };
      }
      const ruled = propBool(obj, 'Ruled'); // FC default true; emit only when false
      const params: Record<string, unknown> = {};
      if (ruled === false) params.ruled = false;
      // H14 (Beds, 2026-09-26): sketch sections are emitted as bare
      // `cad.profile` faces in sketch-LOCAL frame — codegen's M8.3 placement
      // step places only the FEATURE result (a Pad places its extrude by the
      // sketch's Placement), and a loft has NO single 'Sketch' property, so
      // nothing re-orients its sections. Each sketch section must be rigidly
      // placed by its OWN sketch Placement before skinning; otherwise every
      // section collapses onto the local XY plane and ThruSections yields a
      // degenerate zero-height "solid" (Beds s13/s25/s26/s32: 7 faces,
      // volume 0 → parity solids 10vs6, volume/area/com off). Non-sketch
      // sections (shape assets / features) are already placed by their own
      // emitting statement — leave them untouched (no double-place).
      const calls: CadCall[] = [];
      const placedVars = sectionVars.map((v, i) => {
        const sec = docObjects?.find((o) => o.name === sections[i]);
        if (!sec || sec.type !== 'Sketcher::SketchObject') return v!;
        const pl = placementOf(sec);
        // N-2 (2026-10-14): same suppression as Part::Revolution above — a
        // sketch emitted parametrically with a plane frame (`frameCarriers`)
        // already lands its contour in world coordinates, so placing the
        // section again by the sketch's own Placement double-frames it
        // (Hirth-joint-generator: `Loft__sec0 = cad.place(Sketch003, Q)` on a
        // plane-framed Sketch003). Bake-path sections (no plane) keep the H14
        // place. Non-sketch sections are placed by their own statement.
        const framedByPlane = frameCarrierSketchNames?.has(sections[i]!) ?? false;
        if (isIdentityPlacement(pl) || framedByPlane) return v!;
        const pv = `${out}__sec${i}`;
        calls.push({
          out: pv, op: 'cad.place', source: obj.name, inputs: [v!],
          params: { rotation: [...pl.q] as [number, number, number, number], position: [...pl.p] as [number, number, number] },
        });
        return pv;
      });
      // Sections rendered as a positional array literal. Remap-safe: inputVar
      // already returns the renamed var (deps are processed before dependents,
      // cf. the fillet edgeEntityArgs TopoRefExpr precedent).
      calls.push({
        out, op: 'cad.loft', source: obj.name, inputs: [],
        literals: [jsExpr(`[${placedVars.join(', ')}]`)], params,
      });
      return { kind: 'translated', calls, reason: 'part-loft' };
    }
    case 'Part::Helix': {
      // P2-3: FreeCAD Part::Helix (3D curve primitive) → cad.helix({radius,pitch,turns}).
      // cad.helix yields a 1D curve usable as a sweep spine. FC Helix props:
      // Radius / Pitch / Height (+ optional Angle cone taper, Turns alias).
      // The object's own Placement is applied by codegen's normal cad.place step,
      // so we do NOT bake origin here (that would double-place).
      const hRadius = propNum(obj, 'Radius');
      const hPitch = propNum(obj, 'Pitch');
      const hHeight = propNum(obj, 'Height');
      const hTurns = propNum(obj, 'Turns');
      const hAngle = propNum(obj, 'Angle') ?? 0;
      if (!(hRadius !== undefined && hRadius > 0)) return { kind: 'baked', reason: 'helix-missing-radius' };
      if (!(hPitch !== undefined && hPitch !== 0)) return { kind: 'baked', reason: 'helix-missing-pitch' };
      // cad.helix is cylindrical; a cone-taper helix is unsupported. When the
      // object carries its frozen Shape .brp (static convert-time evidence),
      // import that faithful curve asset instead of dropping the feature.
      if (hAngle !== 0) {
        const helixFrozen = shapeBrpFile(obj);
        if (helixFrozen && shapeCarriers?.has(obj.name)) {
          return {
            kind: 'translated',
            calls: [shapeAssetCall(obj, helixFrozen)],
            reason: 'shape-asset: helix-cone-unsupported',
          };
        }
        return { kind: 'baked', reason: 'helix-cone-unsupported' };
      }
      const turns = hHeight !== undefined ? hHeight / hPitch : hTurns;
      if (!(turns !== undefined && turns > 0)) return { kind: 'baked', reason: 'helix-missing-turns' };
      return {
        kind: 'translated',
        calls: [{
          out, op: 'cad.helix', source: obj.name, inputs: [],
          params: { radius: hRadius, pitch: hPitch, turns },
        }],
        reason: 'helix',
      };
    }
    case 'Surface::Filling': {
      // P2（plans/2026-12-29-p1-5-surface-filling-blockers.md §4）：Surface::Filling →
      // cad.fillSurface。所选边/支撑面必须是「直接导入变量」的保存态句柄（与 P1
      // 同一静态编号可证明性口径，cad.edgeN/faceN 序号 = 目标 .brp 枚举序）。
      // 未映射的 SubShape 型属性（Unbound*/Points/InitialFace/Free*）按 reason 回退，
      // 绝不静默丢弃，也不运行期试错。
      const fail = (reason: string) => frozenShapeFallback(obj, shapeCarriers, `filling-${reason}`);
      const boundaryEdges = propLinkSubListEntries(obj, 'BoundaryEdges');
      if (!boundaryEdges || boundaryEdges.length === 0) return fail('unsupported-link-sub');
      for (const unsupported of ['UnboundEdges', 'UnboundFaces', 'Points', 'FreeFaces', 'FreeOrder', 'UnboundOrder'] as const) {
        const p = obj.properties.get(unsupported);
        if (!p) continue;
        const kind = unsupported === 'UnboundEdges' || unsupported === 'Points' || unsupported === 'FreeFaces'
          ? (propLinkSubListEntries(obj, unsupported)?.length ?? 1)
          : unsupported === 'UnboundFaces'
            ? (propStringListEntries(obj, unsupported)?.some((s) => s.length > 0) ? 1 : 0)
            : (propIntegerListEntries(obj, unsupported)?.length ?? 1);
        if (kind > 0) return fail(`unsupported-property:${unsupported}`);
      }
      const initialFaceEl = obj.properties.get('InitialFace')?.children[0];
      if (initialFaceEl && ((initialFaceEl.attributes['value'] ?? '').length > 0 || initialFaceEl.children.length > 0)) {
        return fail('unsupported-property:InitialFace');
      }
      const boundaryFaces = propStringListEntries(obj, 'BoundaryFaces');
      const boundaryOrder = propIntegerListEntries(obj, 'BoundaryOrder');
      if (!boundaryFaces || !boundaryOrder) return fail('unsupported-property:BoundaryFaces');
      if (boundaryFaces.length !== boundaryEdges.length || boundaryOrder.length !== boundaryEdges.length) {
        return fail('unsupported-property:BoundaryFaces');
      }
      // FreeCAD 默认求解参数（FeatureFilling.cpp）逐项映射到 fillSurface options；非法值回退。
      const numericSpec: [string, string, number, boolean][] = [
        ['Degree', 'degree', 3, true],
        ['PointsOnCurve', 'pointsOnCurve', 15, true],
        ['Iterations', 'iterations', 2, true],
        ['Tolerance2d', 'tolerance2d', 1e-5, false],
        ['Tolerance3d', 'tolerance3d', 1e-4, false],
        ['TolAngular', 'toleranceAngular', 0.01, false],
        ['TolCurvature', 'toleranceCurvature', 0.1, false],
        ['MaximumDegree', 'maxDegree', 8, true],
        ['MaximumSegments', 'maxSegments', 9, true],
      ];
      const options: Record<string, number | boolean> = {};
      for (const [fcName, faKey, def, integer] of numericSpec) {
        const raw = propNum(obj, fcName) ?? def;
        if (!Number.isFinite(raw) || !(raw > 0) || (integer && !Number.isInteger(raw))) {
          return fail(`unsupported-property:${fcName}`);
        }
        options[faKey] = raw;
      }
      options.anisotropy = propBool(obj, 'Anisotropy');
      const boundary: JsExpr[] = [];
      const consumed: string[] = [];
      for (let i = 0; i < boundaryEdges.length; i++) {
        const e = boundaryEdges[i]!;
        const edgeMatch = /^Edge([1-9][0-9]*)$/.exec(e.sub);
        if (!edgeMatch) return fail('unsupported-link-sub');
        const order = boundaryOrder[i]!;
        if (order !== 0 && order !== 1 && order !== 2) return fail(`unsupported-boundary-order:${order}`);
        const targetVar = inputVar(e.obj);
        if (!targetVar) return fail(`missing-target:${e.obj}`);
        const direct = isDirectImportVar?.(targetVar) === true;
        const approve = (elementType: 'edge' | 'face', ordinal: number):
          { expr: string } | { reason: string } => {
          const proof = adjudicateSubelementReference({
            targetVar, targetName: e.obj, elementType, ordinal, directImport: direct, resolve: resolveSubelement,
          });
          if (proof.kind === 'shape-expression') {
            return { expr: proof.expr };
          }
          return { reason: proof.reason };
        };
        const nEdge = Number(edgeMatch[1]);
        const edgeProof = approve('edge', nEdge);
        if (!('expr' in edgeProof)) return fail(edgeProof.reason);
        const edgeExpr = edgeProof.expr;
        if (!consumed.includes(targetVar)) consumed.push(targetVar);
        const faceStr = boundaryFaces[i] ?? '';
        if (faceStr === '') {
          if (order !== 0) return fail(`unsupported-boundary-order:${order}`);
          boundary.push(jsExpr(edgeExpr));
          continue;
        }
        const faceMatch = /^Face([1-9][0-9]*)$/.exec(faceStr);
        if (!faceMatch) return fail('unsupported-link-sub');
        // fillSurface 契约：supportFace 与 G0 互斥（有支撑面只接受 G1/G2）。
        if (order === 0) return fail('unsupported-boundary-order:0-with-support-face');
        const cont = order === 1 ? 'G1' : 'G2';
        const nFace = Number(faceMatch[1]);
        const faceProof = approve('face', nFace);
        if (!('expr' in faceProof)) return fail(faceProof.reason);
        const faceExpr = faceProof.expr;
        boundary.push(jsExpr(
          `{ edge: ${edgeExpr}, supportFace: ${faceExpr}, continuity: '${cont}' }`,
        ));
      }
      return {
        kind: 'translated',
        calls: [{
          out, op: 'cad.fillSurface', source: obj.name,
          // inputs 仅承载消费关系（DCE/根过滤），不渲染为位置实参：
          // codegen.renderCadCall 对 cad.fillSurface 按 `(boundary, options)` 渲染。
          inputs: consumed, noPositionalArgs: true,
          params: { boundary, options },
        }],
        reason: 'filling-fillSurface',
      };
    }
    default:
      return { kind: 'baked', reason: `type-not-implemented: ${obj.type}` };
  }
}

/** App::PropertyLinkSubList → `{obj,sub}[]`（`<Link obj sub/>` 项）；形态不符返回 undefined。 */
function propLinkSubListEntries(obj: FcstdObject, name: string): { obj: string; sub: string }[] | undefined {
  const prop = obj.properties.get(name);
  if (!prop) return [];
  const list = prop.children[0];
  if (!list) return [];
  if (list.tagName !== 'LinkSubList') return undefined;
  const out: { obj: string; sub: string }[] = [];
  for (const c of list.children) {
    if (c.tagName !== 'Link' && c.tagName !== 'LinkSub') return undefined;
    const target = c.attributes['obj'] ?? c.attributes['value'];
    if (!target) return undefined;
    out.push({ obj: target, sub: c.attributes['sub'] ?? '' });
  }
  return out;
}

/** App::PropertyStringList → string[]；形态不符返回 undefined。 */
function propStringListEntries(obj: FcstdObject, name: string): string[] | undefined {
  const prop = obj.properties.get(name);
  if (!prop) return [];
  const list = prop.children[0];
  if (!list) return [];
  if (list.tagName !== 'StringList') return undefined;
  const out: string[] = [];
  for (const c of list.children) {
    if (c.tagName !== 'String') return undefined;
    out.push(c.attributes['value'] ?? '');
  }
  return out;
}

/** App::PropertyIntegerList → number[]；形态不符/非整数返回 undefined。 */
function propIntegerListEntries(obj: FcstdObject, name: string): number[] | undefined {
  const prop = obj.properties.get(name);
  if (!prop) return [];
  const list = prop.children[0];
  if (!list) return [];
  if (list.tagName !== 'IntegerList') return undefined;
  const out: number[] = [];
  for (const c of list.children) {
    if (c.tagName !== 'I' && c.tagName !== 'Integer') return undefined;
    const raw = c.attributes['v'] ?? c.attributes['value'];
    const n = Number(raw);
    if (raw === undefined || !Number.isInteger(n)) return undefined;
    out.push(n);
  }
  return out;
}

function propLinkList(obj: FcstdObject, name: string): string[] {
  const listEl = obj.properties.get(name)?.children[0];
  if (!listEl) return [];
  const out: string[] = [];
  for (const link of listEl.children) {
    const v = link.attributes['value'];
    if (v) out.push(v);
  }
  return out;
}

/**
 * P1-4: whether a PartDesign Pipe `Spine` LinkSub selects the sketch's entire
 * non-construction outline in its canonical order (`Edge1..EdgeN`). Empty subs
 * means the whole object is selected. A strict subset would sweep the wrong
 * sub-path when we pass the sketch as a whole, so caller falls back to the
 * frozen Shape asset instead.
 */
function sketchSelectedEdgesCoverAll(sketch: FcstdObject, subs: readonly string[]): boolean {
  if (subs.length === 0) return true;
  const parsed = parseSketchObject(sketch.properties.get('Geometry'), undefined, false);
  const edgeGeoms = parsed.geoms.filter(
    (g) => !g.construction && (g as { virtual?: boolean }).virtual !== true && g.kind !== 'point',
  );
  if (edgeGeoms.length === 0 || subs.length !== edgeGeoms.length) return false;
  for (let i = 0; i < subs.length; i++) {
    if (subs[i] !== `Edge${i + 1}`) return false;
  }
  return true;
}
