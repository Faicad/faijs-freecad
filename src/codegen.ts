/**
 * M5 — code generation: object graph + M4 call plans → model/*.faijs.
 *
 * M5.1 topological order: Body.Group order wins where present; otherwise
 * PropertyLink dependency order. Cycles / missing deps → baked (no fallback
 * heuristics — explicit downgrade per plan §12).
 * M5.2 lowering: params → JS constants; calls → `let <Name> = cad.x(...)` where
 * `<Name>` is the FCStd source object name (sanitized to a legal JS identifier,
 * see emitVar); statement ids sN. Sketch contours enter as blueprint literals.
 *
 * 本文件为 Placement 发射平台 `cad.place`（旋转四元数 + 平移，单点）、为产物聚合发射
 * 平台 `cad.compound`（几何复合体，内核 `makeCompound`，持 OCCT 句柄）。这两个是 faijs
 * 平台几何 op（H11，方案 §4），不再借用 `../3d_editor` 的 `cad.group` /
 * `cad.translate` / `cad.rotate`（编辑器交互 op，JSDoc 已 @deprecated）。
 */
import type { FcstdDocument, FcstdObject, FcstdProperty } from './document.js';
import type { CadCall, JsExpr, TranslateVerdict } from './feature-translate.js';
import type { EdgeOrdinalRemap } from './edge-remap.js';
import {
  translateObject, isJsExpr, jsExpr, BODY_CHAIN_BASE,
  LINK_INPUT_PROPS, LINK_LIST_INPUT_PROPS, prepareContoursForEmission,
  collectLinkValues, isSubtractiveFeatureType, pdCutParams,
} from './feature-translate.js';
import type { FilletEdgeEntry } from './fillet-edges.js';
import type { LeafParam } from './params.js';
import type { Contour, SketchGeom, SketchConstraint } from '@faicad/faijs/sketch';
import { hasConstraintClosedLoop, openChainIsContinuous, orientSplinesAndConstraints } from './sketch-loop-topology.js';
import { openWireContours } from './sketch-open-wire.js';
import { compensateFullEllipseAngles } from './sketch-ellipse-frame.js';
import { type Placement, isIdentityPlacement, invertApplyPlacement, placementOf, placementOfProp, planeBasis, composePlacement, invertPlacement } from './placement.js';
import { isNonModelingType } from './structural-types.js';
import type { DraftDrawing } from './draft-draw.js';
import type { PartFeatureRebuild } from './rebuild/brep-analytic.js';
import type { SubtractiveToolPlan } from './rebuild/subtractive-tool.js';
import { shapeBrpFile } from './external-geo.js';
import type { ModelKind } from './product-viability.js';
import { resolveDocumentRoots } from './doc-roots.js';
import type { OrdinalSequenceWitnessResult } from './subshape-witness.js';
import { resolveStaticSubelement, type StaticSubelementRequest, type StaticSubelementVerdict } from './static-subelement-resolver.js';
import type { DressupFaceExpansion } from './dressup-face-expand.js';
import type { CompoundFilterPlan } from './compound-filter.js';
import type { BuildingPartPlan } from './arch-buildingpart.js';
import type { PartJoinPlan } from './partjoin.js';
import type { PathArrayPlan } from './patharray.js';
import type { ArchComponentPlan } from './arch-component.js';
import type { ArchPanelPlan } from './arch-panel.js';
import type { ArchStructurePlan } from './arch-structure.js';
import type { DraftCurvePlan } from './draft-curve.js';
import type { DraftWirePlan } from './draft-wire.js';
import {
  renderTopoRef, isTopoRefExpr, collectTopoRefs, rewriteTopoRefBases, mapTopoRefBases,
} from './topology-ref.js';

function branchChordEnds(g: SketchGeom): [{ x: number; y: number }, { x: number; y: number }] | undefined {
  switch (g.kind) {
    case 'line':
      return [{ x: g.x1, y: g.y1 }, { x: g.x2, y: g.y2 }];
    case 'arc':
      return [
        { x: g.cx + g.r * Math.cos(g.a0), y: g.cy + g.r * Math.sin(g.a0) },
        { x: g.cx + g.r * Math.cos(g.a1), y: g.cy + g.r * Math.sin(g.a1) },
      ];
    case 'bspline': {
      const first = g.poles[0];
      const last = g.poles[g.poles.length - 1];
      return first && last ? [{ x: first.x, y: first.y }, { x: last.x, y: last.y }] : undefined;
    }
    default:
      return undefined;
  }
}

/** markBranchChordsConstruction 的判定结果（供下游决定是否需要融合补偿）。 */
interface BranchChordDecision {
  geoms: SketchGeom[];
  /** 被剔除的「分叉弦」数量（0 ⇒ 无需剔除） */
  dropped: number;
  /**
   * 存在分叉弦候选、但整组剔除会破坏外边界拓扑而**全部保留**（805633：
   * 两条长弦是外框骨架，剔掉轮廓断成两截 ⇒ 挤出缺料）。此时挤出会产生
   * 共面贴合的多 solid compound，需要消费侧立即 union 融合。
   */
  kept: boolean;
}

/**
 * 040 / 042（2026-12-27）：FreeCAD 的 Sketch.Shape/Pad 轮廓图对有分叉的
 * 非构造直弦采用「外边界优先」——端点度数为 3 的内部弦（040 正方形对角线、
 * 042 Sketch002 共享边）不参与面轮廓；faijs 平面排列会把它们当分面边，
 * 把一个实心体切成两个/三个相贴实心体（体积完全一致但 solids/area 偏大）。
 * 这里按纯静态拓扑判据把这些「两端都是分叉点」的直弦标为 construction：
 * 索引不变（约束引用继续有效），只把它们从轮廓池排除，与真值一致。
 *
 * 安全判据（2026-12-27，bench 805633 复案）：仅当**整组**候选弦移除后
 * 「连通分量数不变且无奇数度顶点」才可剔除。040（正方形+对角线）/
 * 042（共享边）满足；805633 的两条长弦不满足（外框桥 ⇒ 移除后 1 分量变
 * 2、出现悬挂奇点）——它们是外边界的一部分，剔掉会让轮廓断裂、挤出缺料
 * （实测少 5477.95 mm³）。此时整组保留，由挤出后的融合链收口。
 */
export function markBranchChordsConstruction(geoms: SketchGeom[]): BranchChordDecision {
  const tol = 1e-6;
  const segs = geoms
    .filter((g) => !g.construction && g.kind !== 'point' && g.kind !== 'circle')
    .map((g) => ({ g, ends: branchChordEnds(g) }));
  const nearCount = (p: { x: number; y: number }, self: SketchGeom): number => {
    let n = 0;
    for (const s of segs) {
      if (s.g === self || !s.ends) continue;
      if (Math.abs(s.ends[0].x - p.x) <= tol && Math.abs(s.ends[0].y - p.y) <= tol) n++;
      else if (Math.abs(s.ends[1].x - p.x) <= tol && Math.abs(s.ends[1].y - p.y) <= tol) n++;
    }
    return n;
  };
  const chords = new Set<SketchGeom>();
  for (const s of segs) {
    if (s.g.kind !== 'line' || !s.ends) continue;
    const [a, b] = s.ends;
    if (Math.hypot(a.x - b.x, a.y - b.y) <= tol) continue;
    if (nearCount(a, s.g) >= 2 && nearCount(b, s.g) >= 2) chords.add(s.g);
  }
  if (chords.size === 0) return { geoms, dropped: 0, kept: false };
  // 点等价（容差内同一点）：线性量化为整数 id，供 stats 建图。
  const uniq: { x: number; y: number }[] = [];
  const indexOf = (p: { x: number; y: number }): number => {
    for (let i = 0; i < uniq.length; i++) {
      if (Math.abs(uniq[i].x - p.x) <= tol && Math.abs(uniq[i].y - p.y) <= tol) return i;
    }
    uniq.push(p);
    return uniq.length - 1;
  };
  // GOTCHA：点等价（uniq/indexOf，容差去重）与「保留边连通分量」是两件事。
  // 共用一个并查集会把整张图缩成一个点（comps 恒 1）——必须各自独立。
  const stats = (drop: Set<SketchGeom>): { comps: number; odd: number } => {
    // 先收集保留边（同时把所有端点预热进 uniq），再按最终规模建并查集——
    // 否则 p 会短于 indexOf 返回的 id，find 越界退化成「全图一个点」。
    const edges: [number, number][] = [];
    for (const s of segs) {
      if (!s.ends || drop.has(s.g)) continue;
      edges.push([indexOf(s.ends[0]), indexOf(s.ends[1])]);
    }
    const p: number[] = [];
    for (let i = 0; i < uniq.length; i++) p.push(i);
    const find = (i: number): number => {
      while (p[i] !== i) { p[i] = p[p[i]]; i = p[i]; }
      return i;
    };
    for (const [a, b] of edges) {
      const ra = find(a), rb = find(b);
      if (ra !== rb) p[ra] = rb;
    }
    const deg = new Map<number, number>();
    const live = new Set<number>();
    for (const [a, b] of edges) {
      const ra = find(a), rb = find(b);
      deg.set(ra, (deg.get(ra) ?? 0) + 1);
      deg.set(rb, (deg.get(rb) ?? 0) + 1);
      live.add(ra);
      live.add(rb);
    }
    const roots = new Set<number>();
    for (const r of live) roots.add(find(r));
    let odd = 0;
    for (const d of deg.values()) if (d % 2 === 1) odd++;
    return { comps: roots.size, odd };
  };
  const before = stats(new Set());
  const after = stats(chords);
  const safe = after.comps === before.comps && after.odd === 0;
  if (!safe) return { geoms, dropped: 0, kept: true };
  return {
    geoms: geoms.map((g) => (chords.has(g) ? { ...g, construction: true } as SketchGeom : g)),
    dropped: chords.size,
    kept: false,
  };
}

/**
 * FreeCAD 减法特征（从基体上移除材料）：这些特征必须 `cad.subtract` 进 Body 链，而非
 * `cad.union`。漏判会把被挖掉的材料当独立实体导出——这正是 parity 里 293 个
 * "+1 额外实体" 产品（truth = |outer − inner|）的根因：减性特征被 union，被减实体泄漏。
 *
 * 覆盖 PartDesign 全部减性特征 + Part 工作台布尔减（Cut）。注意：
 *  - `PartDesign::Thickness` 是薄壳偏移（不是 base−tool 减法），不在集合内；
 *  - `Part::Common` / `Part::Section` 是交集语义、由自身布尔 op 发射，不在集合内；
 *  - `PartDesign::Boolean` 按 op 分流（Cut/Fuse/Common），其减性由 verdict.calls 里的
 *    `cad.subtract` 在 line 901 分支接管，无需在此按 type 预判。
 *
 * 权威定义在 feature-translate.ts（`isSubtractiveFeatureType`）——阵列原件的
 * 刀具体判定必须与链折叠同口径，两处各写一份必然漂移。
 */

/** Per-object codegen outcome: what was emitted for one FCStd object. */
export interface GenObjectResult {
  /** FCStd object name */
  name: string;
  /** FCStd type id */
  type: string;
  /** variable name bound in generated code (sanitized source object name) or undefined when baked */
  variable?: string;
  calls: CadCall[];
  disposition: 'translated' | 'baked' | 'preserved-only';
  reason?: string;
  /** M3 sketch verdict when the object is a sketch */
  sketch?: { level: 'L0' | 'L1' | 'L2'; reason?: string; loopCount?: number };
}

/** Full codegen output: lowered calls, per-object ledger and generated script(s). */
export interface GateWitnessAlias {
  /** FCStd object whose candidate shape is being exposed for witness probing. */
  targetName: string;
  /** Container-relative module path (`model/<Body>.faijs`). */
  module: string;
  /** Probe-only identity variable emitted in the module. */
  alias: string;
  /** The variable that actually holds the target's translated shape. */
  variable: string;
}

export interface GenResult {
  /** ordered translated calls (dependency order) */
  calls: CadCall[];
  objects: GenObjectResult[];
  /** generated .faijs source (single-file mode or the main/aggregate script) */
  code: string;
  /** M10.3: multi-file mode — one script per Body with translated geometry.
   * Empty in single-file mode. Paths are container-relative (model/<Name>.faijs). */
  files: { path: string; code: string; body: string }[];
  /** M10.3: variable in main.faijs holding the grouped result (multi-file mode) */
  rootVar?: string;
  /** Conversion-time gate witness probe aliases (only when gateWitnessTargets requested). */
  witnessAliases?: GateWitnessAlias[];
}

interface Node {
  name: string;
  obj: ReturnType<FcstdDocument['objects'][number]['properties']['get']> extends never ? never : FcstdDocument['objects'][number];
  deps: Set<string>;
  verdict?: TranslateVerdict;
  variable?: string;
}

/** Extract link dependencies relevant for ordering. */
function depsOf(obj: FcstdDocument['objects'][number]): string[] {
  const out: string[] = [];
  // Single-value links / link-subs. The list is owned by feature-translate.ts
  // so it can never drift from what the translator actually reads — see
  // LINK_INPUT_PROPS for the GOTCHA that motivated sharing it.
  for (const p of LINK_INPUT_PROPS) {
    const el = obj.properties.get(p)?.children[0];
    // S2：Support 等 LinkSubList 的元素用 `obj`，XLink 用 `name`；旧代码只认
    // `value`，Binder 因此没有对 Support 目标的依赖边（Kahn 可把 binder 排在
    // 目标之前，inputVar 返回 undefined）。
    const v = el?.attributes['value'] ?? el?.attributes['obj'] ?? el?.attributes['name'];
    if (v) out.push(v);
  }
  // GOTCHA (ArchDetail corpus, 2026-09-21): App::PropertyLinkList properties.
  // `Shapes` is the multi-input geometry list (Part::MultiFuse / MultiCommon);
  // `Links` is Part::Compound's member list; `Sections` is Part::Loft's /
  // Part::Sweep's profile list; `Originals` is a pattern's source features.
  // None is a single-value link property, so missing them here left the
  // consumer with NO dependency on its members — Kahn then placed it at its
  // document position, and ArchDetail's compounds sit at doc index 10-14 while
  // every member sits at 269+ (Draft emits the wire first, the compound last,
  // but the file order is sorted by name). inputVar() found nothing yet →
  // `compound-missing-members` for all five compounds, for a pure ordering
  // reason. The same defect hit Part::Loft `Sections` (B2, Beds.FCStd
  // `Loft002` → `loft-section-baked-upstream:Sketch262`).
  for (const p of LINK_LIST_INPUT_PROPS) {
    const el = obj.properties.get(p)?.children[0];
    if (!el) continue;
    for (const link of el.children) {
      const v = link.attributes['value'] ?? link.attributes['obj'] ?? link.attributes['name'];
      if (v) out.push(v);
    }
  }
  // S2：Support 写成 Body 路径（XLink name=Body sub=Pad005.Edge9）时，binder 的
  // 发射要读 Body 链头（chainVar），它由 Body 的 Tip 特征处理时登记；额外依赖
  // 路径首段对象（模型要求它是 Body.Tip），保证 Kahn 先翻译 Tip。
  if (obj.type === 'PartDesign::ShapeBinder' || obj.type === 'PartDesign::SubShapeBinder') {
    const sup = obj.properties.get('Support')?.children[0];
    for (const link of sup?.children ?? []) {
      const target = link.attributes['value'] ?? link.attributes['obj'] ?? link.attributes['name'];
      if (target) out.push(target);
      const sub = link.attributes['sub'] ?? '';
      if (!sub) {
        for (const c of link.children) {
          const inner = (c.attributes['value'] ?? c.attributes['sub'] ?? '');
          const owner = inner.replace(/\.*$/, '').split('.')[0];
          if (inner.includes('.') && owner) out.push(owner);
        }
        continue;
      }
      if (sub.includes('.')) {
        const owner = sub.split('.')[0];
        if (owner) out.push(owner);
      }
    }
  }
  return out;
}

/**
 * G3-2m：FC **加载期丢弃**的自指 Context SubShapeBinder。
 *
 * fixtures/library 078/079 实证（XML-vs-runtime diff）：`Part::SubShapeBinder`
 * 的 `Context` 是 `App::PropertyXLink`，其 `sub` 指向自己时在 FC 重载时被静默
 * 丢弃——078 `<XLink name="Body" sub="Import."/>`、079 `(Part,'Body.Import.')` /
 * `(Body023,'Import001.')`，三者 sub 去尾点的最后一段都等于对象自身 Name，且
 * runtime `doc.Objects` 里该对象 MISSING。转换器若把它当 Body chain 成员，会
 * 导入它的冻结 `.brp`（078 Import.Shape.brp）把体积凭空放大 ~625（候选
 * 642.67 vs 真值 18.0 量级）。判据只认「sub 最后一段 == 自身 Name」这一种自指
 * 形态；正常 binder（sub 末段是别的对象名）不受影响。
 */
export function isSelfReferentialBinder(obj: FcstdDocument['objects'][number]): boolean {
  if (obj.type !== 'Part::SubShapeBinder') return false;
  const xlink = obj.properties.get('Context')?.children.find((c) => c.tagName === 'XLink');
  const sub = xlink?.attributes['sub'];
  if (!sub) return false;
  const leaf = sub.replace(/\.*$/, '').split('.').pop() ?? '';
  return leaf.length > 0 && leaf === obj.name;
}

/**
 * GOTCHA (PadTest V6 failure): a `PartDesign::Body`'s feature list lives in
 * DIFFERENT properties depending on the FreeCAD version —
 *   - modern (0.19+): `Model` (App::PropertyLinkList), ordered
 *   - legacy: `Group` (App::PropertyLinkList)
 * The Tip is `Body.Tip`. Reading only `Group` on a modern document yields an
 * empty list → no same-Body chaining → features degrade to a loose
 * `cad.group` of overlapping siblings (PadTest rebuilt volume ≈ 5.2× the Tip's,
 * bboxDiag ≈ 2×). Prefer `Model`, fall back to `Group`.
 *
 * `objects`（可选）用于剔除 FC 加载期丢弃的自指 Context SubShapeBinder
 * （{@link isSelfReferentialBinder}）——它们在 XML 的 Model/Group 里还在，但
 * runtime 已不存在，计入链会多算几何。调用方有 doc 时应始终传入。
 */
export function bodyFeatureNames(
  obj: FcstdDocument['objects'][number],
  objects?: readonly FcstdDocument['objects'][number][],
): string[] {
  for (const prop of ['Model', 'Group']) {
    const list = obj.properties.get(prop)?.children[0];
    if (!list) continue;
    const names: string[] = [];
    for (const link of list.children) {
      const v = link.attributes['value'];
      if (!v) continue;
      // G3-2m：自指 Context binder 在 FC runtime 已被丢弃，绝不能进 Body 链。
      const target = objects?.find((o) => o.name === v);
      if (target && isSelfReferentialBinder(target)) continue;
      names.push(v);
    }
    if (names.length > 0) return names;
  }
  return [];
}

function firstLinkValue(obj: FcstdDocument['objects'][number], prop: string): string | undefined {
  const v = obj.properties.get(prop)?.children[0]?.attributes['value'];
  return v && v.length > 0 ? v : undefined;
}

/**
 * W3-4：沿 BaseFeature 链接回溯到根，返回「根 → upto」的实际累积链。
 * FreeCAD Body.Model 会保留已脱离 Tip 祖先链的隐藏/废弃分支（例如播放器的
 * Fillet002 与 Fillet003 同在 Pad001 上，但只有 Fillet003 被后续 Pad002 引用）。
 * 链重放/链折叠若照 Model 顺序把废弃分支也叠进链，第 2 个 dressup 会在被
 * 前一个分支改坏的拓扑/边指纹上找边 → matched 0 chain edges 或边数漂移。
 * 这里只按 BaseFeature[+Base] 的真实祖先关系取链（按原始链接回溯，根处可能含
 * Sketch 等材料无关来源节点；buildReplayOps / codegen 链折叠按类型跳过它们）。
 * 无法从 upto 建链时返回 undefined 交由调用方回退。
 */
export function featureBaseChain(
  objects: readonly FcstdDocument['objects'][number][],
  uptoName: string,
): string[] | undefined {
  const byName = new Map(objects.map((o) => [o.name, o]));
  if (!byName.has(uptoName)) return undefined;
  const rev: string[] = [];
  const seen = new Set<string>();
  let cur: string | undefined = uptoName;
  while (cur && !seen.has(cur)) {
    const o = byName.get(cur);
    if (!o) return undefined;
    seen.add(cur);
    rev.push(cur);
    const bf = firstLinkValue(o, 'BaseFeature');
    const baseObj = firstLinkValue(o, 'Base');
    // 少数 dressup/旧文件只序列化 Base（无 BaseFeature），Base 的首对象即真实基体。
    cur = bf ?? baseObj;
  }
  return rev.reverse();
}

const CHAIN_MATERIAL_TYPES = new Set([
  'PartDesign::Plane', 'PartDesign::Line', 'PartDesign::CoordinateSystem',
  'PartDesign::ShapeBinder', 'PartDesign::SubShapeBinder', 'Part::SubShapeBinder',
]);

/**
 * 某 Body 实际进入 Tip 累积链的特征名集合（按 BaseFeature/Base 祖先链）。
 * 用于 codegen 链折叠时跳过脱离 Tip 祖先链的隐藏分支（它们仍照常翻译/记账，
 * 但不污染活链的 prev）。若文档没有 Tip 或链链接缺失（旧式隐式顺序文件），
 * 返回 undefined → 调用方保持原有「Body.Model/文档顺序全量折叠」口径。
 */
export function bodyActiveChainNames(
  body: FcstdDocument['objects'][number],
  objects: readonly FcstdDocument['objects'][number][],
): Set<string> | undefined {
  const model = bodyFeatureNames(body, objects);
  if (model.length === 0) return undefined;
  const byName = new Map(objects.map((o) => [o.name, o]));
  const tip = firstLinkValue(body, 'Tip') ?? [...model].reverse().find((n) => {
    const o = byName.get(n);
    return o !== undefined && o.type.startsWith('PartDesign::') && !CHAIN_MATERIAL_TYPES.has(o.type);
  });
  if (!tip) return undefined;
  const chain = featureBaseChain(objects, tip);
  if (!chain || chain.length === 0) return undefined;
  const materialModel = model.filter((n) => {
    const o = byName.get(n);
    return o !== undefined && o.type.startsWith('PartDesign::') && !CHAIN_MATERIAL_TYPES.has(o.type);
  });
  // 隐式顺序旧文件：祖先链只剩 Tip 一个节点，但 Model 有多个实体特征 → 回退。
  if (chain.length === 1 && materialModel.length > 1) return undefined;
  // 祖先链接中途丢失（链覆盖不到 Model 里排在链首之前的实体特征）→ 回退。
  const firstChainIdx = materialModel.indexOf(chain.find((n) => materialModel.includes(n)) ?? '');
  if (firstChainIdx > 0) return undefined;
  return new Set(chain);
}

/**
 * Variables whose generated binding resolves — through plain identity aliases
 * only (`let A = B;`) — to a static L3′ `cad.import_brep(...)` statement.
 * Such a terminal is already a frozen import (no parametric candidate to
 * certify); callers use this static fact both to skip trivial gate targets and
 * to emit single-root main as a direct alias instead of re-wrapping the same
 * imported shape in `cad.compound` (which in faijs 0.58 computes compound
 * metrics via getVolume and can hang on imported cadquery shapes).
 */
export function collectStaticImportOnlyVariables(sources: readonly string[]): Set<string> {
  const pure = new Set<string>();
  const aliases: [string, string][] = [];
  for (const src of sources) {
    for (const m of src.matchAll(/^let\s+(\w+)\s*=\s*cad\.import_brep\s*\(/gm)) pure.add(m[1]!);
    for (const m of src.matchAll(/^let\s+(\w+)\s*=\s*(\w+)\s*;(?:[^\n]*)?$/gm)) aliases.push([m[1]!, m[2]!]);
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const [lhs, rhs] of aliases) {
      if (!pure.has(lhs) && pure.has(rhs)) { pure.add(lhs); changed = true; }
    }
  }
  return pure;
}

/**
 * M5.1/M5.2 — translate every object in dependency order and lower to JS.
 * `sketchVerdict` supplies the M3 outcome per sketch object name; sketches
 * whose contour feeds a Pad/Pocket appear as inputs.
 *
 * @param doc parsed FCStd object graph to translate
 * @param sketchVerdict per-sketch M3 verdict keyed by object name
 * @param sketchContours solved contours per L0 sketch, keyed by object name
 * @param baseName source base name used in generated file headers/labels
 * @param placements per-object Placement used to re-orient placed geometry; missing → identity
 * @param shapeCarriers objects whose Shape is a ZIP .brp member (pure-Shape carriers → shape-asset)
 * @param brokenShapeAssets objects whose Shape `file` attribute points at a missing/empty member (explicit gap)
 * @param filletEdgesData parsed PropertyFilletEdges binaries keyed by object name (Part::Chamfer/Fillet)
 * @param prePlacedAssets pre-placed .brp assets (embedded Locations ≠ identity) that must not be re-placed
 * @param sketchInputs canonical geoms+constraints per parameterizable sketch (cad.createSketch emission)
 * @param draftDrawings rebuilt Draft drawings per Part::Part2DObjectPython (cad.sketchOnPlane ProfileLoop emission)
 * @param mirrorPlanes Pre-resolved PartDesign::Mirrored face-reference planes (see `resolveMirrorPlaneFace`) — the translator is synchronous, so face normals arrive pre-resolved.
 * @param params the document's leaf parameters, emitted as `const p_*` headers in the
 *   modules that reference them (C1/C2/C4)
 * @returns the lowered call plan, per-object dispositions and generated code
 */
export function generateModel(
  doc: FcstdDocument,
  sketchVerdict: Map<string, { level: 'L0' | 'L1' | 'L2'; reason?: string; loopCount?: number }>,
  sketchContours: Map<string, Contour[]>,
  baseName: string,
  /** M8.3: per-object Placement (sketches + features); missing → identity */
  placements?: Map<string, Placement>,
  /** H7: objects whose Shape is a ZIP .brp member (pure-Shape carriers → shape-asset). */
  shapeCarriers?: ReadonlySet<string>,
  /** E4: objects whose Shape `file` attribute points at a missing/empty member (explicit gap). */
  brokenShapeAssets?: ReadonlySet<string>,
  /** P8: parsed PropertyFilletEdges binaries keyed by object name (Part::Chamfer/Fillet). */
  filletEdgesData?: ReadonlyMap<string, FilletEdgeEntry[]>,
  /** Shape-asset object names whose .brp header embeds an `Locations` transform
   *  equal to the Document Placement (`brpEmbeddedLocation` == placement). These
   *  are CANDIDATES for skipping the re-place; the skip is only honored for a
   *  CHILD shape-asset (referenced by another shape-bearing object), whose
   *  placement is already baked into the parent's frozen `.brp`. A ROOT
   *  shape-asset is always re-placed by its Document Placement (truth applies it
   *  on top) — HBS_assembly Cut002 (C2, 2026-10-01). See `childShapeAssets`. */
  prePlacedAssets?: ReadonlySet<string>,
  /** A2: canonical geoms+constraints per parameterizable sketch (cad.createSketch emission). */
  sketchInputs?: ReadonlyMap<string, { geoms: SketchGeom[]; constraints: SketchConstraint[]; external?: { geoId: number; polyline: [number, number][] }[] }>,
  /** A1: rebuilt Draft drawings per Part::Part2DObjectPython (cad.sketchOnPlane ProfileLoop emission). */
  draftDrawings?: ReadonlyMap<string, DraftDrawing>,
  /** Pre-resolved PartDesign::Mirrored face-reference planes (resolveMirrorPlaneFace) —
   *  the translator is synchronous, so face normals arrive pre-resolved. */
  mirrorPlanes?: ReadonlyMap<string, { normal: [number, number, number]; at: [number, number, number] }>,
  /** G3-2b: FCStd EdgeN → rebuilt-chain ordinal remaps per PartDesign fillet/chamfer
   *  (convert-time fingerprint pre-play, edge-remap.ts); ok:false ⇒ bake. */
  edgeRemaps?: ReadonlyMap<string, EdgeOrdinalRemap>,
  /** C1/C2/C4: the document's leaf parameters, emitted as top-level `const p_*`
   *  headers in the modules that reference them. */
  params?: readonly LeafParam[],
  /** P2-F1: convert-time analytic rebuild plans for Part::Feature shape
   *  carriers, keyed object name (analyzePartFeatureBrp — constructive
   *  prism verification). Threaded to translateObject; a `tier:'prism'` entry
   *  emits `cad.sketchOnPlane` + `cad.extrude` (L2 `rebuilt`). */
  partFeatureRebuilds?: ReadonlyMap<string, PartFeatureRebuild>,
/** G-wire (2026-12-21, fixtures/library 015): object names whose frozen
   *  Shape `.brp` carries NO face geometry (`Surfaces 0` — a pure profile
   *  wire). A `Part::Extrusion` fed by such an asset must wrap the base with
   *  `cad.faceFromWire` — faijs `cad.extrude` rejects 1D input with
   *  E_EXTRUDE_NEEDS_FACE. */
  wireProfileObjects?: ReadonlySet<string>,
  /** qq 2026-12-22: shape carriers whose frozen .brp contains no solid (faces/
   *  wires only). They are reference geometry, never Body-chain boolean operands. */
  solidlessShapeAssets?: ReadonlySet<string>,
  negativeSolidAssets?: ReadonlySet<string>,
  /** plan §2.3/§2.4 (2026-12-22): shape carriers whose frozen .brp is a CASCADE
   *  file with ZERO topology records (only `Co` — a bare empty compound, e.g.
   *  轴线 BuildingPart / 侧面花纹尝试 Projection_Object_cs). Importing those at
   *  run time fails loudly (`hasAnyTopology` false → loadBrep throws), so the
   *  static verdict is preserved-only `empty-shape-asset` — never a runtime attempt. */
  emptyShapeAssets?: ReadonlySet<string>,
  /** plan §2.1/§2.5 (2026-12-22): 产物类别。`empty` 文档不发射任何几何 op，但按
   *  faijs 契约导出空 assembly（`cad.compound({ members: [] })`）——`cliRun`
   *  对「零语句」脚本报 `No statements to export`，空 compound 是合法空产物。 */
  modelKind?: ModelKind,
  /** qq 2026-12-22 (H5功放 Body002/Body003): Body names whose cached Shape
   *  `.brp` is statically detected as stale relative to their Tip feature
   *  (detectStaleBodyShapes) → value is the `.brp` asset base name to emit as
   *  the Body terminal (L3′ certified frozen asset), matching truth `Body.Shape`. */
  staleBodyShapes?: ReadonlyMap<string, string>,
  /** 0 字节 `Shape` `.brp` 文件名（FreeCAD 运行期 Shape=null ⇒ 不消费、不作 root）。 */
  nullShapeFiles?: ReadonlySet<string>,
  /** 冻结 Shape 含多 solid（CompSolid/多体）的载体：MultiCommon 语义交集无法
   *  静态交付 compound 操作数分布，须退回冻结资产路径。 */
  multiSolidShapeAssets?: ReadonlySet<string>,
  /** 转换期等价门判失败后写入的静态终端冻结覆盖：按发射变量名把选定 call
   *  改为 L3′ `cad.import_brep`，保留 inputs 的消费关系以免上游变成多余 root。
   *  （P3-3 前是 src/freeze-overrides.ts 的按样本名硬编码清单，已删除——门的
   *  同核比较对每个有保存态 `.brp` 的对象独立给出同样裁决，见 convert.ts。） */
  frozenCallOverrides?: ReadonlyMap<string, { asset: string; source: string }>,
  /** P1-8（2026-12-29）：转换期静态验证的减性刀体计划（Pocket / Hole），
   *  keyed 对象名；透传给 translateObject，无键/缺省保持原 L3′ 回退。 */
  subtractiveToolRebuilds?: ReadonlyMap<string, SubtractiveToolPlan>,
  /** S1b：参数化 L1/L2 目标的全序列子形状签名见证（keyed 对象名）。只有目标
   *  由参数化链发射（非 direct import）且见证 ok 时，才允许
   *  `cad.edgeN/faceN/vertexN(targetVar, N)` 使用源对象序号。 */
  parametricOrdinalWitnesses?: ReadonlyMap<string, OrdinalSequenceWitnessResult>,
  /** S3 C3：PartDesign dressup FaceN 选择 → 基座边界边序号展开（keyed 对象名）。 */
  dressupFaceExpansions?: ReadonlyMap<string, DressupFaceExpansion>,
  /** Convert-time gate witness probe: force these internal object chains to stay
   * live and expose their candidate shape variables through identity aliases.
   * Used only by the conversion pipeline to build S1b/C2 ordinal witnesses for
   * internal parametric bases whose statements would otherwise be DCE'd. */
  gateWitnessTargets?: ReadonlySet<string>,
  /** P1-6（2026-12-30）：冻结 Shape 为纯边/顶点复合体（零 solid/face/shell）的
   *  Binder 名 —— 证明 SubShapeBinder MakeFace=true 未把边面化，允许静态边
   *  compound 发射。透传 translateObject。 */
  binderEdgeOnlyNames?: ReadonlySet<string>,
  /** P1-6 续（2026-12-30）：SubShapeBinder MakeFace=true 整对象 Support 的转换期
   *  同核证明集合（Binder.Shape 签名 == compound(目标 Shape)），允许整对象 clone。 */
  binderWholeCloneProofNames?: ReadonlySet<string>,
  /** P1-6：true 时关闭参考 Binder 多支持/纯边证明展开（仅供 convert.ts 算基线 import 数）。 */
  binderStaticDisabled?: boolean,
  /** W6 阶段 2（2027-01-01）：CompoundFilter 转换期静态计划（convert.ts 读取 Base
   *  保存态 .brp 的同质子件表并解析 items 后产出）。ok 才翻译为 cad.childShapes 取子件。 */
  compoundFilterPlans?: ReadonlyMap<string, CompoundFilterPlan>,
  /** W6c（2027-01-01）：冻结 Shape 为「无 solid 但含 shell」的面壳对象名（slice 不参数化）。 */
  surfaceShellShapeAssets?: ReadonlySet<string>,
  /** W8（2027-01-02）：ArchBuildingPart.BuildingPart 面提取配方（convert.ts 预计算）。 */
  buildingPartPlans?: ReadonlyMap<string, BuildingPartPlan>,
  /** W8（2027-01-02）：JoinFeatures._PartJoinFeature 静态计划（convert.ts 预计算）。 */
  partJoinPlans?: ReadonlyMap<string, PartJoinPlan>,
  /** W8（2027-01-02）：Draft PathArray 副本刚体变换静态计划（convert.ts 预计算）。 */
  pathArrayPlans?: ReadonlyMap<string, PathArrayPlan>,
  /** W9（2027-01-02）：ArchComponent.Component 纯 Base 拷贝/refine 静态计划（convert.ts 预计算）。 */
  archComponentPlans?: ReadonlyMap<string, ArchComponentPlan>,
  /** W10（2027-01-02）：ArchPanel._Panel 克隆/单面挤出静态计划（convert.ts 预计算）。 */
  archPanelPlans?: ReadonlyMap<string, ArchPanelPlan>,
  /** W10（2027-01-02）：ArchStructure._Structure 纯 Base solid 拷贝/refine 静态计划（convert.ts 预计算）。 */
  archStructurePlans?: ReadonlyMap<string, ArchStructurePlan>,
  /** W11（2027-01-02）：Draft BSpline / BezCurve 静态曲线计划（convert.ts 预计算）。 */
  draftCurvePlans?: ReadonlyMap<string, DraftCurvePlan>,
  /** W12（2027-01-02）：Draft Wire / Draft._Wire 静态折线/闭合多边形计划。 */
  draftWirePlans?: ReadonlyMap<string, DraftWirePlan>,
): GenResult {
  const byName = new Map(doc.objects.map((o) => [o.name, o]));
  // G1-open (plan §6.1): sketches consumed as a CLOSED profile (`Profile` /
  // `Source`) must not be emitted as an open wire — see
  // collectClosedProfileSketchRefs.
  const closedProfileRefs = collectClosedProfileSketchRefs(doc);
  // G1-open: sketches emitted as `as:'wire'` (provably open profile). A
  // Part::Extrusion with a frozen Shape can fall back to its shape-asset
  // instead of feeding a 1D wire to cad.extrude.
  const openSketchNames = new Set<string>();
  const frozenSketchNames = new Set<string>();
  const profileFaceSketchNames = new Set<string>();
  // GOTCHA (test_geomop corpus, 2026-09-20): a dependency on a Body
  // CONTAINER (Part::Cut with Tool→Body) really waits for the Body's
  // features to have built the chain — expand the dep to the member
  // features so Kahn orders the consumer AFTER the chain exists (and
  // chainVar.get(Body) resolves). Treating the container itself as
  // satisfiable instead let the Cut run before the chain was built.
  const nodes = new Map<string, Node>();
  for (const obj of doc.objects) {
    const deps = new Set<string>();
    for (const d of depsOf(obj)) {
      const target = byName.get(d);
      if (target?.type === 'PartDesign::Body') {
        for (const m of bodyFeatureNames(target, doc.objects)) if (byName.has(m)) deps.add(m);
      } else {
        deps.add(d);
      }
    }
    nodes.set(obj.name, { name: obj.name, obj, deps });
  }

  // P1-C (2026-12-19, parity §8.7-E/§8.9 Chair): `prePlacedAssets` skip now
  // applies to ROOTS as well as children. The old root-only re-place rule was
  // calibrated against the retired truth (`brep_local ∘ Placement`, which
  // stacked Document Placement on the raw .brp); the current truth reads
  // `o.Shape` directly (Placement already baked, long-term-memory fcstd frame
  // contract), so when the .brp header's embedded Locations equal the Document
  // Placement the read shape IS the truth shape and any further `cad.place`
  // double-applies it (DFN-8 Clone z 0.0466→0.0932; Chair Sections +600/+1000;
  // TV_50inches Rx90 rotation box). A child remains skip-worthy for the same
  // reason — the parent's frozen .brp carries its frame — so the previous
  // `childShapeAssets` distinction is obsolete.
  //
  // C3 (2026-10-04): sketches that emitted an explicit plane frame at their
  // call site (`cad.createSketch` OR the A5 `cad.profile` fallback — both carry
  // `plane:` now). The downstream M8.3 re-orient guard must consult THIS set,
  // not sketchInputs: keying on sketchInputs alone let a fallback sketch's
  // profile get placed twice (frame at emission + M8.3 re-orientation).
  const frameCarriers = new Set<string>();
  // 分叉弦「整组保留」的草图变量（markBranchChordsConstruction.kept）：其
  // cad.extrude 产物是共面贴合的多 solid compound，必须在消费前融合成单
  // solid，否则后续布尔会把碎片切散（bench 805633 终态 8 solids）。
  const keptBranchSketchVars = new Set<string>();

  // Kahn topological sort; objects with unbuilt deps fall back to insertion
  // order iteration until progress stalls (remaining are baked with reason).
  // M10.1: iteration order is Body.Group sequence FIRST (features of a Body
  // process in Group order so the D-C chain follows PartDesign semantics),
  // then leftover objects in document order.
  const groupSeq: string[] = [];
  for (const obj of doc.objects) {
    if (obj.type !== 'PartDesign::Body') continue;
    for (const m of bodyFeatureNames(obj, doc.objects)) {
      if (byName.has(m) && !groupSeq.includes(m)) groupSeq.push(m);
    }
  }
  const iterationOrder = [
    ...groupSeq,
    ...doc.objects.map((o) => o.name).filter((n) => !groupSeq.includes(n)),
  ];
  const order: string[] = [];
  const built = new Set<string>();
  let progress = true;
  while (progress) {
    progress = false;
    for (const name of iterationOrder) {
      const node = nodes.get(name)!;
      if (built.has(node.name)) continue;
      if ([...node.deps].every((d) => built.has(d) || !byName.has(d) || byName.get(d)!.type === 'PartDesign::Body')) {
        built.add(node.name);
        order.push(node.name);
        progress = true;
      }
    }
  }
  // Cycle break (B2, 2026-09-26): the loop above stalls when a dependency
  // cycle exists. Stalled objects used to be DROPPED from `order` entirely —
  // they never reach the translator, so they keep the container's initial
  // `feature-translation-pending` disposition and surface as a translation gap
  // that actually describes an ordering problem. Emitting them anyway (in
  // iteration order) lets each one degrade to its own honest bake reason
  // (`*-missing-*` / `*-baked-upstream`) instead. Adding dependency edges —
  // which is how new translator features get wired — must not be able to make
  // an object disappear from the ledger.
  if (order.length < iterationOrder.length) {
    for (const name of iterationOrder) {
      if (built.has(name)) continue;
      built.add(name);
      order.push(name);
    }
  }

  const variables = new Map<string, string>();
  const results: GenObjectResult[] = [];
  const calls: CadCall[] = [];
  // plan §3.1 / S5 续查：sketch2d 独立草图需要导出草图**全部**非构造边（真值
  // Sketch.Shape = 各边 wire，不只闭合环）；这里收集每条边的 wire 终端变量。
  const sketch2dEdgeVars: string[] = [];
  // 混合 Group（实体 + 可见草图成员）中，FreeCAD 的组 Shape 是成员 Shape 的
  // compound：草图成员贡献的是**边/线框**（Area=0），不是面。faijs 的
  // `cad.createSketch` 返回面，直接塞进 compound 会把草图面积漏进组；所以给
  // 这些组内草图另发一条 `sketchOnPlane(as:'wire')` 的边线变量（与 sketch2d
  // 的 `__edges` 同口径），组 compound 用边线变量替掉面变量。
  // 038 Grupo002 真值 3 solids + 3 sketches（各 3 edge/4 vert）→ 93 edges/60 verts；
  // 旧实现整组剔除草图成员 → 84 edges/48 verts。
  const sketchEdgeWireVars = new Map<string, string>();
  const groupSketchNames = new Set<string>();
  for (const o of doc.objects) {
    if (o.type !== 'App::DocumentObjectGroup') continue;
    for (const m of groupMemberNames(o)) {
      const mo = byName.get(m);
      if (mo?.type === 'Sketcher::SketchObject' && isObjectVisible(mo)) groupSketchNames.add(m);
    }
  }
  // faijs 变量名 = 任意合法 JS 标识符。FCStd→faijs 翻译器用**源对象的名字**
  // （`obj.name`）作变量名——可追溯、可读，且绝不可能是 `partN`。
  // `partN` 只是 UI 层生成用户操作代码的细节（`lang/allocate-id.ts` 的
  // `derivePartName`），随时可改、绝对不能依赖；翻译器自己更不准用。
  const RESERVED_JS_WORDS = new Set([
    'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default',
    'delete', 'do', 'else', 'export', 'extends', 'finally', 'for', 'function',
    'if', 'import', 'in', 'instanceof', 'let', 'new', 'return', 'super', 'switch',
    'this', 'throw', 'try', 'typeof', 'var', 'void', 'while', 'with', 'yield',
    'enum', 'await', 'static', 'implements', 'package', 'protected', 'interface',
    'private', 'public', 'arguments', 'eval', 'true', 'false', 'null', 'undefined',
    'NaN', 'Infinity',
  ]);
  const sanitizeIdent = (raw: string): string => {
    // 把任意 FCStd 对象名收敛为合法 JS 标识符：非法字符 → `_`，首字符非
    // 字母/`$`/`_` 时前置 `_`，保留字加 `_` 后缀。
    let s = raw.replace(/[^A-Za-z0-9_$]/g, '_');
    if (s.length === 0) s = '_';
    if (!/^[A-Za-z_$]/.test(s)) s = `_${s}`;
    if (RESERVED_JS_WORDS.has(s)) s = `${s}_`;
    return s;
  };
  // 变量名分配器：以源对象名（或带角色后缀的派生名）为基，去重后产出唯一合法
  // 标识符。绝不生成 `partN`。
  const emitVar = ((): ((raw: string) => string) => {
    const seen = new Set<string>();
    return (raw: string): string => {
      let name = sanitizeIdent(raw);
      if (seen.has(name)) {
        let i = 2;
        while (seen.has(`${name}_${i}`)) i++;
        name = `${name}_${i}`;
      }
      seen.add(name);
      return name;
    };
  })();
  // C4: parameters are allocated before any object variable, so a document
  // object that happens to be named like a parameter can never shadow it —
  // the object gets the `_2` suffix instead (`emitVar` is the single allocator).
  for (const p of params ?? []) emitVar(p.name);

  // D-C (M9.4): same-Body features fuse cumulatively in Body.Group order —
  // the first translated feature is the base, every later additive feature
  // (Pad/…) unions with the chain, every subtractive one (Pocket/Cut)
  // subtracts. cad.group is NOT used inside a Body (that is assembly
  // semantics); cross-Body grouping stays in lower()'s root handling (M10).
  const memberToBody = new Map<string, string>();
  const activeChainByBody = new Map<string, Set<string>>();
  for (const obj of doc.objects) {
    if (obj.type !== 'PartDesign::Body') continue;
    for (const m of bodyFeatureNames(obj, doc.objects)) {
      if (!memberToBody.has(m)) memberToBody.set(m, obj.name);
    }
    const active = bodyActiveChainNames(obj, doc.objects);
    if (active) activeChainByBody.set(obj.name, active);
  }
  // 051（2026-12-27）：DocumentObjectGroup 的运行期 Shape 会把可见的
  // Part::Plane 成员（真实矩形面）一并 compound 进来，即使真值根选择把
  // Part::Plane 本身排除在根之外。只有当它确实是某个组的直接成员时才把
  // 它翻译成矩形面，避免把普通基准面泄漏成独立根。
  const groupedMemberNames = new Set<string>();
  for (const obj of doc.objects) {
    if (obj.type !== 'App::DocumentObjectGroup') continue;
    for (const m of groupMemberNames(obj)) groupedMemberNames.add(m);
  }
  // MultiTransform 的 Transformations 子对象是定义项（自身没有 Originals/
  // BaseFeature），由 MultiTransform 统一消费；不能把它们当独立特征翻译出
  // 一组缺原件的 gap。
  const multiTransformOwned = new Set<string>();
  for (const obj of doc.objects) {
    if (obj.type !== 'PartDesign::MultiTransform') continue;
    const tfProp = obj.properties.get('Transformations');
    if (!tfProp) continue;
    const names: string[] = [];
    collectLinkValues(tfProp, names);
    for (const n of names) multiTransformOwned.add(n);
  }
  const chainVar = new Map<string, string>(); // body name → accumulated var
  // Chain head (cumulative Body shape) immediately AFTER each object was folded.
  // PartDesign features are cumulative in FreeCAD: `Pad004.Shape` is the whole
  // Body up to Pad004, while the feature-local call output (`Pad004` extrude)
  // is only that step's tool shape. Gate witness probes must compare against
  // the cumulative chain head, not the local call variable.
  const chainHeadAfterObject = new Map<string, string>();
  // F 组（2026-10-03）：whose chain BASE is an import_brep asset that is only
  // consumed as the first Pad's profile — unioning the (non-solid) base face
  // onto its own extrusion fails in OCCT, so the extrusion becomes the new
  // chain head directly.
  const chainBaseAsset = new Set<string>();
  // P1.3 (2026-09-28, Winch-Model1-Cable-Guide): Body-less PartDesign files
  // chain their features with an EMPTY BaseFeature link (`<Link value=""/>` —
  // FreeCAD 0.20+ serializes "implied by feature order" this way). propLink
  // returns undefined → the translator emits BODY_CHAIN_BASE, and the H7 guard
  // below used to bake EVERY such pocket because no Body container ever
  // creates a chain head. Track an implicit loose-chain head instead: the last
  // translated loose PartDesign feature's output, in document order — exactly
  // FreeCAD's implied ordering. Retargeting the marker at it keeps the
  // subtract chain alive without a Body. The H7 guard remains for the
  // genuinely headless case (marker present before any loose feature built).
  let looseChainHead: string | undefined;
  // E6b-2 (SAE380_80_2): vars already placed by M8.3 using the FEATURE's own
  // Placement (the non-sketch-profile fallback at the `pl` resolution). The
  // revival wrap below also applies that Placement, so these vars must be
  // excluded to avoid a double-apply.
  const placedByFeaturePlacement = new Set<string>();

  for (const name of order) {
    const node = nodes.get(name)!;
    const obj = node.obj;

    // G3-2m（fixtures/library 078/079）：自指 Context 的 SubShapeBinder 在 FC
    // 重载时被静默丢弃（XML-vs-runtime diff：对象 MISSING）。它绝不能进翻译：
    // 否则转换器会按「冻结 Shape 载体」导入它的 `.brp`，把体积凭空放大
    // （078 Body 候选 +624.67）。Body 链侧另有 bodyFeatureNames 过滤兜底。
    if (isSelfReferentialBinder(obj)) {
      results.push({ name, type: obj.type, calls: [], disposition: 'preserved-only', reason: 'fc-dropped-self-referential-binder' });
      continue;
    }

    if (obj.type === 'Sketcher::SketchObject') {
      const verdict = sketchVerdict.get(name);
      // A2 (D2 (b)): when the convert-time precheck produced canonical inputs
      // (solve status !== failed), emit a PARAMETRIC `cad.createSketch` — geometry +
      // constraints travel into the .faijs and the run-time op re-solves via
      // the same planegcs backend. The old solved-contour → `cad.profile`
      // emission becomes the A5 fallback only.
      const inputs = sketchInputs?.get(name);
      // IRON RULE (2026-10-04): sketchInputs only ever contains sketches whose
      // constraints FULLY projected (convert.ts gaps anything with unmapped
      // constraints or external geometry), so a sketch that reaches this
      // point has a static, complete contract — emit the parametric
      // `cad.createSketch` unconditionally. There is NO "predict the crash" gate
      // here anymore: a static-pass sketch failing at run time is a severe
      // bug by definition, not something to bake around.
      // `hasConstraintClosedLoop` is still used — as the static product-form
      // discriminator below: a PROVABLY OPEN profile (zero convert-time loops
      // AND no coincident/numeric cycle — Maxim Air Sketch188's open V) is a
      // PATH, not a broken face. See G1-open below.
      const provablyOpen = !!inputs &&
        verdict?.loopCount === 0 &&
        !hasConstraintClosedLoop(inputs.geoms, inputs.constraints);
      // G1-open (plan §6.1, 2026-12-19): a PROVABLY OPEN profile is not a
      // defect — it is a PATH (sweep spine / loft rail / PathArray path). The
      // previous static decision baked every such sketch from FreeCAD's solved
      // geometry, which silently deleted the spine and cascaded into
      // `sweep-spine-baked-upstream` / `loft-section-baked-upstream` /
      // `part-revolution-source-baked-upstream` gaps. Emit it instead as an
      // open wire: the run-time op re-solves the same constraints and chains
      // the authored segments (`as:'wire'` + chainOpenSegments), so the
      // consumer gets real parametric geometry. Gated on the consumer role:
      // a sketch referenced as `Profile`/`Source` still needs a FACE.
      const openWire = !!provablyOpen && inputs !== undefined &&
        !closedProfileRefs.has(name) && openChainIsContinuous(inputs.geoms);
      if (openWire) openSketchNames.add(name);
      if (inputs && inputs.geoms.length > 0 && inputs.geoms.every((g: { kind: string }) => g.kind === 'point')) {
        // 纯点草图（无任何可成边图元）在 FreeCAD 中产出 0 edge / 0 face 的空 Shape；
        // run-time createSketch 会因没有 contour 报 E_SKETCHC_NO_CONTOUR。保留为
        // preserved-only（honeyhole Sketch001），若被下游引用则 inputVar 缺失会显式 gap。
        results.push({ name, type: obj.type, calls: [], disposition: 'preserved-only', reason: 'point-only-sketch' });
        continue;
      }
      if (inputs && inputs.geoms.length > 0 && (!provablyOpen || openWire)) {
        const v = emitVar(name);
        variables.set(name, v);
        // A3 (D3 (b), 2026-09-28): the sketch's (attachment-resolved) Placement
        // becomes an explicit plane frame `{ origin, normal, xAxis }` — the
        // solved contours land on the sketch plane IN ONE STEP via the shared
        // sketchOnPlane placement core, replacing the M8.3 post-hoc
        // `cad.place` re-orientation hack for sketches.
        // GOTCHA (两帧往返): FCStd sketch-local XY maps through the placement
        // quaternion — u = R·X, n = R·Z; the run-time op re-solves in LOCAL
        // coords then lifts to this frame, so parity holds iff the axes come
        // from the SAME quaternion (planeBasis, placement.ts).
        let plane: { origin: [number, number, number]; normal: [number, number, number]; xAxis: [number, number, number] } | undefined;
        const skPl = placements?.get(name);
        if (skPl && !isIdentityPlacement(skPl)) {
          const { u, n } = planeBasis(skPl);
          plane = { origin: [...skPl.p], normal: n, xAxis: u };
        }
        // faijs >= 0.52 角度默认基准单位是弧度（units.js: RADIAN = 1、
        // DEGREE = π/180；DEGREE(x) 是声明 x 为度的正规写法，`* DEGREE` /
        // `* RADIAN` 已退役并静态报错）。`cad.createSketch` 脚本面直接接收弧度；
        // 这里的 canonical geoms/constraints 同样携带弧度（canonical.d.ts §9-12）。
        // `declareRadianDimensions` 用调用形式 `RADIAN(n)` 标出显式弧度维度。
        // We do NOT mutate `inputs`: the `provablyOpen` check above still needs the
        // raw numbers, and `inputs` is also read by downstream consumers.
        // GOTCHA (2026-12-20, bench 805633/65b5cf6dcd): 运行期 `reverseSeg`
        // 反转样条时只换端点、不反转曲线数据，闭轮廓里被反向的 bspline 一定
        // 在放置管线重放时断开（E_PROFILE_OPEN）。这里按 extractContours 的
        // DFS 语义预先把会被反向的样条**精确**反转（极点/节点/权重），几何
        // 集合不变、索引不变；样条端点 start/end 互换后，引用该样条端点的约束
        // 同步交换 start↔end（qq 2026-12-22：不换会让求解器把邻边接到错端，
        // 仍报 E_PROFILE_OPEN）。详见 sketch-loop-topology.ts。
        const chordDecision = markBranchChordsConstruction(inputs.geoms);
        if (chordDecision.kept) keptBranchSketchVars.add(v);
        const oriented = orientSplinesAndConstraints(chordDecision.geoms, inputs.constraints);
        // 整椭圆在倾斜平面上的内核轴向补偿（faijs core lift-on-plane 的已知缺陷
        // 规避，公式与「core 修复后移除」警示见 sketch-ellipse-frame.ts）。
        const compensatedGeoms = compensateFullEllipseAngles(oriented.geoms, plane);
        const { geoms: emitGeoms, constraints: emitConstraints } =
          declareRadianDimensions(compensatedGeoms, oriented.constraints);
        const sketchCall: CadCall = {
          out: v, op: 'cad.createSketch', source: name, inputs: [],
          params: {
            geoms: emitGeoms,
            constraints: emitConstraints.length > 0 ? emitConstraints : undefined,
            // IRON RULE: external refs in constraints resolve STATICALLY against
            // these converter-resolved fixed polylines — a ref without an entry
            // here would be an unresolvable constraint, so inputs only reach
            // this point when external (if any) is present.
            external: inputs.external,
            plane,
            // G1-open: 'wire' ⇒ run-time chainOpenSegments (authoring order,
            // no auto-close) instead of the closed-contour face build.
            ...(openWire ? { as: 'wire' as const } : {}),
          },
        };
        calls.push(sketchCall);
        if (modelKind === 'sketch2d' || (groupSketchNames.has(name) && !openWire)) {
          // createSketch 只导出 extractContours 找到的闭合环；sketch2d 文档的
          // 真值是 Sketch.Shape 的全部非构造边（含开放链），逐段发射 wire 补全。
          // 混合 Group 里的草图成员同理：组 compound 需要草图的边线而非面。
          const edgeContours = sketch2dEdgeContours(oriented.geoms);
          if (edgeContours) {
            const ev = `${v}__edges`;
            calls.push({
              out: ev, op: 'cad.sketchOnPlane', source: name, inputs: [],
              params: {
                contours: prepareContoursForEmission(edgeContours),
                plane: plane ?? { name: 'XY' },
                as: 'wire',
              },
            });
            if (modelKind === 'sketch2d') sketch2dEdgeVars.push(ev);
            sketchEdgeWireVars.set(name, ev);
          }
        } else if (groupSketchNames.has(name) && openWire) {
          // openWire 的 createSketch 本身就是 as:'wire' 的边线形状，可直接进组。
          sketchEdgeWireVars.set(name, v);
        }
        // C3: record that the frame (if any) is already baked into this call.
        if (plane) frameCarriers.add(name);
        results.push({
          name, type: obj.type, variable: v, calls: [sketchCall], disposition: 'translated',
          sketch: verdict,
        });
        continue;
      }
      // G1-open fallback（2026-12-21，fixtures/bench freecad-4f4363246f Sketch001 /
      // freecad-686f17ce17 Sketch001·003·009·011）：provablyOpen 但**书写顺序不是
      // 链序**（`openChainIsContinuous` 为假）的开口草图，几何上仍是一条连续导线
      // 或若干条互不相连的开口曲线（多岛/分离曲线，P1-9 2026-12-29）。把
      // canonical 图元按共享端点重排成全部开口轮廓，走 Draft 分支同一发射口径
      // （`cad.sketchOnPlane` + `as:'wire'`，多 contour → wire compound，单对象
      // 仍是单变量）。图元坐标取 FCStd 落盘的求解后坐标（死几何，与 A5
      // `cad.profile` 回退同级：开口链没有 closed-loop 的重解语义，且重排会打乱
      // 约束索引）。任一图元无法精确表达或重排后闭合 ⇒ 返回 undefined，保留原 gap。
      if (inputs && provablyOpen && !closedProfileRefs.has(name) &&
        !openChainIsContinuous(inputs.geoms)) {
        const openSet = openWireContours(inputs.geoms);
        if (openSet) {
          openSketchNames.add(name);
          const v = emitVar(name);
          variables.set(name, v);
          // Identity → plain XY, emitted explicitly: `cad.sketchOnPlane`'s
          // `resolvePlane(undefined)` dereferences `.plane` on undefined and
          // throws (measured 2026-12-21 on 4f4363246f Sketch001). Same
          // emission as the Draft branch above.
          let plane: { origin: [number, number, number]; normal: [number, number, number]; xAxis: [number, number, number] } | { name: string } = { name: 'XY' };
          const skPl = placements?.get(name);
          if (skPl && !isIdentityPlacement(skPl)) {
            const { u, n } = planeBasis(skPl);
            plane = { origin: [...skPl.p], normal: n, xAxis: u };
          }
          const wireCall: CadCall = {
            out: v, op: 'cad.sketchOnPlane', source: name, inputs: [],
            // 导线不是产品 root（真值排除 wireframe 形状）；被 sweep/loft 消费时
            // 照常参与——见 CadCall.profileOnly。
            profileOnly: true,
            params: {
              contours: prepareContoursForEmission(openSet.contours),
              plane,
              as: 'wire',
            },
          };
          calls.push(wireCall);
          // G1-open: this emission IS an open wire — register it so downstream
          // CLOSED-PROFILE consumers (e.g. Part::Extrusion via `Base`) know the
          // sketch cannot feed `cad.extrude` and fall back to their frozen
          // shape-asset instead of RUN-FAILing with E_EXTRUDE_NEEDS_FACE
          // （fixtures/library 009：Sketch095 走本回退分支，Extrude 仍发
          // `cad.extrude(Sketch095)`）。与主参数化分支（line 420）同一语义。
          openSketchNames.add(name);
          if (plane) frameCarriers.add(name);
          results.push({
            name, type: obj.type, variable: v, calls: [wireCall], disposition: 'translated',
            reason: `sketch-open-wire(${openSet.contours.length} contours, ${
              openSet.contours.reduce((n, c) => n + c.segments.length, 0)
            } segs)`,
            sketch: verdict,
          });
          continue;
        }
      }
      const contours = sketchContours.get(name);
      const usable =
        !!verdict &&
        verdict.level !== 'L2' &&
        (verdict.loopCount ?? 0) > 0 &&
        !!contours &&
        contours.length > 0;
      if (usable) {
        // A5 (2026-09-28 plan): this is now the FALLBACK branch only — the
        // parametric cad.createSketch path above handles every sketch whose
        // convert-time precheck did not fail. Reaching here means the sketch
        // was NOT parameterizable (no sketchInputs) yet its solved contour is
        // usable as a dead profile — record WHY explicitly.
        // GOTCHA (A2 semantics): verdict.level L1 (delta-exceeds-t1 /
        // solve-failed) sketches carry a verdict.reason naming the cause; L0
        // sketches without sketchInputs typically failed constraint
        // projection (external refs / unsupported types) — convert.ts only
        // fills sketchInputs when the precheck produced canonical inputs.
        const v = emitVar(name);
        variables.set(name, v);
        // GOTCHA (C3, 2026-10-04): `cad.profile` accepts ONLY `contours`/`as`
        // (packages/core/src/api/profile.ts) — it has NO `plane` parameter, so
        // the frame CANNOT ride on this call. The sketch frame is applied by
        // the existing M8.3 `cad.place` re-orientation downstream (a static,
        // convert-time decision — iron-rule compliant). Emitting `plane:`
        // here would be a silently-ignored parameter.
        const sketchCall: CadCall = {
          out: v, op: 'cad.profile', source: name, inputs: [],
          params: { contours: prepareContoursForEmission(contours) },
        };
        calls.push(sketchCall);
        profileFaceSketchNames.add(name);
        results.push({
          name, type: obj.type, variable: v, calls: [sketchCall], disposition: 'translated',
          reason: verdict?.reason ? `sketch-profile-fallback: ${verdict.reason}` : 'sketch-profile-fallback',
          sketch: verdict,
        });
      } else {
        // P3-4 (2026-09-24, Slab adjustable scaffolder): a sketch may solve to
        // L0 yet produce zero closed loops (dangling segments) — `loopCount`
        // 0 then failed `usable` and the fallback labeled it `sketch-not-
        // solved`, which lies about the cause. Give the L0-but-no-loop case
        // its own explicit reason; keep the old fallbacks for genuinely
        // missing verdicts/contours.
        // P2-1 (2026-09-28): a sketch with canonical inputs but ZERO geoms
        // (all construction / fully trimmed) used to fall through here AND,
        // before that, reach the parametric emission — the run-time op then
        // threw E_SKETCHC_NO_GEOMS. Name the cause explicitly instead.
        const reason = inputs && inputs.geoms.length === 0
          ? 'sketch-empty-geoms'
          : provablyOpen && closedProfileRefs.has(name)
            ? 'sketch-open-but-closed-profile-consumer'
          : provablyOpen && inputs !== undefined && !openChainIsContinuous(inputs.geoms)
            ? 'sketch-open-chain-broken'
          : verdict?.reason
          ?? (verdict?.level === 'L0' && (verdict.loopCount === 0 || (contours && contours.length === 0))
            ? 'sketch-solved-no-closed-loop'
            : contours ? 'sketch-not-solved' : 'sketch-no-contours');
        // 参数化草图不可得时（开口多链 / 外部引用无法投影 / 投影无闭环 / 求解失败），
        // FCStd 仍存有该草图的精确求解 Shape（*.Shape.brp）。直接按冻结 Shape 导入，
        // 至少让下游（sweep/loft/surface/或仅作为展示曲线）拿到真实边线，不把
        // 一个纯曲线草图降级成 gap。仅当 Shape 资产确实存在且非空时走此路。
        const skAsset = shapeBrpFile(obj);
        if (shapeCarriers?.has(name) && skAsset) {
          const v = emitVar(name);
          variables.set(name, v);
          const asset = skAsset.replace(/^.*[/\\]/, '').replace(/\.brp$/i, '');
          const assetCall: CadCall = {
            out: v, op: 'cad.import_brep', source: name, inputs: [],
            params: { asset },
          };
          calls.push(assetCall);
          openSketchNames.add(name);
          frozenSketchNames.add(name);
          results.push({
            name, type: obj.type, variable: v, calls: [assetCall], disposition: 'translated',
            reason: `shape-asset: sketch-fallback(${reason})`,
            sketch: verdict,
          });
          continue;
        }
        results.push({
          name, type: obj.type, calls: [], disposition: 'baked',
          reason, sketch: verdict,
        });
      }
      continue;
    }

    // A1 (2026-09-29 plan): Draft drawing objects with a rebuilt drawing →
    // `cad.sketchOnPlane` per shape kind, compounded when the drawing carries both.
    //
    // The contours are the platform's own `ProfileLoop` data form (`{segments:
    // […]}`) — the SAME form the solved-sketch path emits — so `profileSegToCurve`
    // gets analytic line/arc segments and the kernel builds real
    // `makeLineEdge`/`makeArcEdge` edges. This replaced two worse emissions:
    //  · `pen.lineTo(…)` member chains, which nest one AST level per segment and
    //    died on the parser's depth cap of 100 (10 of 15 corpus drawings), hence
    //    the single-call `pen.polyline([…])` form; and
    //  · that polyline form, which required a LOCAL FUNCTION PER CONTOUR (one
    //    `cad.draw` session carries exactly one contour — `movePointerTo` refuses
    //    to lift the pen once a curve exists) and threw away every analytic curve
    //    in favour of a tessellation (168 analytic Sprocket edges → 7010 points,
    //    and OCC never finished the wire; see draft-draw.ts).
    // A single object-literal argument has neither problem at any segment count.
    //
    // A1 follow-up (2026-09-29): CLOSED and OPEN contours are different shapes and
    // must not share one call.
    //  · A closed contour is a PROFILE: `cad.sketchOnPlane` (default `as:'face'`)
    //    builds a planar face out of it, which is what `cad.extrude` consumes.
    //  · An OPEN contour is a PATH — a Draft outline used as a `cad.sweep` spine.
    //    OCCT's `BRepBuilderAPI_MakeFace::IsDone()` is false for an open wire, so
    //    handing one to the face call fails with
    //    `CONSTRUCTION_FAILED: makeFace: construction failed`. Measured on Chair
    //    (each `Shape2DView` projection is 17 open contours) and on
    //    Kitchen_cabinet_base (spines `Clone2D004/010/017`, against closed
    //    extrude profiles `Clone2D005/006/…`).
    // So: all closed contours go to ONE face call (which keeps hole/island nesting
    // intact — splitting per contour would turn every hole into a filled face),
    // each open contour goes to its own `as:'wire'` call, and multiple parts are
    // compounded. A uniformly closed drawing — every extruded `Clone2D*`, every
    // Sprocket profile — collapses back to that single call.
    //
    // The object's own variable must end up as a Shape, because Draft objects are
    // consumed like any other shape (`cad.sweep(Clone2D001, Clone2D002)`,
    // `cad.extrude(Clone2D005, …)`), so the placement call carries the object's
    // name. No contour variable exists to leak into the root `cad.compound`
    // aggregate any more — the data lives inside the calls' `params`.
    const drawing = draftDrawings?.get(name);
    if (drawing && (obj.type === 'Part::Part2DObjectPython' || obj.type === 'App::FeaturePython')) {
      const v = emitVar(name);
      variables.set(name, v);
      // A3 parity with the sketch path: the object's Placement becomes the lift
      // frame. Identity → the plain XY plane (emitted explicitly so the generated
      // source states where the drawing lands).
      let plane: { origin: [number, number, number]; normal: [number, number, number]; xAxis: [number, number, number] } | { name: string } = { name: 'XY' };
      const drPl = placements?.get(name);
      if (drPl && !isIdentityPlacement(drPl)) {
        const { u, n } = planeBasis(drPl);
        plane = { origin: [...drPl.p], normal: n, xAxis: u };
      }
      const closedContours = drawing.contours.filter((c) => c.closed);
      const openContours = drawing.contours.filter((c) => !c.closed);
      // bwbpt10-b Clone2D005: 真值里它是未被消费的独立 Wire root（Shape 无 FACE）。
      // closed contour 默认发 face 会多出一块平面面积（123648 vs 123354）；独立根
      // 且源 Shape 无面时按 wire 发，和真值 Wire 口径一致。
      const standaloneWire = drawing.wireOnly === true && !resolveDocumentRoots(doc, nullShapeFiles).consumed.has(name);
      // One part per emitted shape: the closed group (one face / face-compound),
      // then one wire per open contour.
      const parts: { contours: DraftDrawing['contours']; as?: 'wire' }[] = [];
      if (closedContours.length > 0) parts.push({ contours: closedContours, ...(standaloneWire ? { as: 'wire' as const } : {}) });
      for (const c of openContours) parts.push({ contours: [c], as: 'wire' });
      const draftCalls: CadCall[] = [];
      // A single part IS the object; two or more are compounded under its name.
      const single = parts.length === 1;
      const partVars: string[] = [];
      for (const part of parts) {
        const out = single ? v : emitVar(`${name}__part`);
        partVars.push(out);
        draftCalls.push({
          out, op: 'cad.sketchOnPlane', source: name, inputs: [],
          params: {
            contours: prepareContoursForEmission(
              part.contours.map((c) => ({ segments: c.segments, closed: c.closed })),
            ),
            plane,
            ...(part.as ? { as: part.as } : {}),
          },
        });
      }
      if (!single) {
        // GOTCHA: `cad.compound`'s members travel as LEXICAL VARIABLE NAMES inside
        // `params.members` (renderArgs renders them bare, not as strings), while
        // `inputs` is what `lower()` uses to mark them consumed — without it the
        // part variables look unconsumed and get swept into the root `cad.compound`
        // a second time. `noPositionalArgs` keeps those inputs from being rendered
        // as positional arguments the params-only op cannot accept.
        draftCalls.push({
          out: v, op: 'cad.compound', source: name,
          inputs: [...partVars], noPositionalArgs: true,
          params: { members: [...partVars] },
        });
      }
      calls.push(...draftCalls);
      results.push({
        name, type: obj.type, variable: v, calls: draftCalls,
        disposition: 'translated',
        reason: `draft-draw(${closedContours.length} closed, ${openContours.length} open)`,
      });
      continue;
    }

    // Non-modeling objects are preserved-only and MUST be short-circuited
    // BEFORE translation. GOTCHA (PadTest, 2026-09-21): this used to list only
    // `App::Origin/Plane/Line`, so a Body's `PartDesign::Plane` went through
    // the translator, matched the shape-asset rule (datum planes store a
    // `Shape` .brp — the plane face) and was folded into the Body's chain:
    // `cad.union(pad, datumPlane)`. That both corrupts the solid and fails at
    // run time (`cad.load` requires a solid; a plane face has none). The
    // predicate is shared with the C4 audit (`structural-types.ts`) so codegen
    // and the disposition ledger can never disagree about what is non-modeling.
    // 051（2026-12-27）：组内可见的 Part::Plane 会进入 DocumentObjectGroup
    // 的运行期 Shape（真实矩形面），真值根的 area/faces 都包含它。它本身
    // 仍不应作为独立根，但作为组成员时必须给出等价面变量，否则父组因
    // 成员 unresolved 而整条消失（051 Group/Group003 均被记 preserved-only）。
    if (obj.type === 'Part::Plane' && groupedMemberNames.has(name) && isObjectVisible(obj)) {
      const length = Number(obj.properties.get('Length')?.children[0]?.attributes['value'] ?? NaN);
      const width = Number(obj.properties.get('Width')?.children[0]?.attributes['value'] ?? NaN);
      if (Number.isFinite(length) && length > 0 && Number.isFinite(width) && width > 0) {
        const pl = placementOf(obj);
        const { u, v: _v, n } = planeBasis(pl);
        const contour = {
          segments: [
            { kind: 'line' as const, x1: 0, y1: 0, x2: length, y2: 0 },
            { kind: 'line' as const, x1: length, y1: 0, x2: length, y2: width },
            { kind: 'line' as const, x1: length, y1: width, x2: 0, y2: width },
            { kind: 'line' as const, x1: 0, y1: width, x2: 0, y2: 0 },
          ],
          closed: true,
        };
        const out = emitVar(name);
        const call: CadCall = {
          out, op: 'cad.sketchOnPlane', source: name, inputs: [],
          params: {
            contours: prepareContoursForEmission([contour]),
            plane: { origin: [...pl.p], normal: [...n], xAxis: [...u] },
          },
        };
        calls.push(call);
        variables.set(name, out);
        results.push({
          name, type: obj.type, variable: out, calls: [call],
          disposition: 'translated', reason: 'part-plane-group-member',
        });
        continue;
      }
    }

    if (isNonModelingType(obj.type)) {
      results.push({ name, type: obj.type, calls: [], disposition: 'preserved-only', reason: 'structural' });
      continue;
    }
    if (multiTransformOwned.has(name)) {
      results.push({ name, type: obj.type, calls: [], disposition: 'preserved-only', reason: 'multi-transform-child' });
      continue;
    }
    // 冻结 Shape 成员缺失/0 字节的对象（空 ShapeBinder、失效 Tip 的 Hole /
// SubtractivePipe003、孤立 Comb 等）：FreeCAD 保存态本身 invalid，不参与
// 有效建模链；记 preserved-only 不再当 gap，若下游真的引用它则 inputVar
// 缺失会自然产生显式 gap。与上一行 ShapeBinder 处理合并。
    if (brokenShapeAssets?.has(name)) {
      results.push({ name, type: obj.type, calls: [], disposition: 'preserved-only', reason: 'empty-shape-asset' });
      continue;
    }

    // Sketches are now real face variables (see the Sketcher::SketchObject
    // branch above), so every dependency that resolves to one flows through.
    // N-2: `frameCarriers` (sketches emitted with a parametric plane frame) is
    // passed LIVE — Kahn's order guarantees every sketch this object consumes
    // was emitted (and registered) above, so the translator can statically
    // suppress its own profile `cad.place` for already-framed sketches.
    // P1（2026-12-29，plans/2026-12-29-p1-5-surface-filling-blockers.md §2.3）：
    // 「变量 v 是目标对象保存态 .brp 的直接 import_brep 结果、未被 cad.place 包装」的
    // 静态判据。results 已含 Kahn 顺序下先翻译的对象；若 M8.3/H13 对该对象发过
    // `cad.place`，variables 映射已改到 `__place` 变量上，baseVar 不在 results
    // 的导入变量里 ⇒ 判据为 false（保守回退，未验证的 place 后不选边）。
    const isDirectImportVar = (v: string): boolean => {
      if (frozenCallOverrides?.has(v)) return true;
      for (let r = results.length - 1; r >= 0; r--) {
        const res = results[r]!;
        if (res.variable !== v) continue;
        return res.disposition === 'translated' && res.calls?.length === 1 && res.calls[0]!.op === 'cad.import_brep';
      }
      return false;
    };
    const resolveSubelement = (req: StaticSubelementRequest): StaticSubelementVerdict => {
      const direct = req.directImport || isDirectImportVar(req.targetVar);
      // S1b: 参数化目标的序号见证只在 direct 路径不适用时消费；目标名 keyed
      // （gate 以对象名登记，与 req.targetName 同源）。
      const parametric = direct ? undefined : parametricOrdinalWitnesses?.get(req.targetName);
      return resolveStaticSubelement({ ...req, directImport: direct, parametricOrdinalWitness: parametric });
    };
    const verdict = translateObject(obj, (dep) => {
      // GOTCHA (test_geomop corpus, 2026-09-20): a dependency on a Body
      // CONTAINER (Part::Cut with Tool→Body) resolves against the Body's
      // accumulated chain head, not `variables` — the container name is
      // never registered there (its result lives in chainVar).
      return variables.get(dep) ?? chainVar.get(dep);
    }, doc.objects, shapeCarriers, brokenShapeAssets, filletEdgesData, mirrorPlanes, edgeRemaps, frameCarriers, partFeatureRebuilds,
      // 按原始 out 名查已登记变量：阵列特征借此取源特征的刀具体（`<源名>_cut`）。
      (key) => variables.get(key),
      openSketchNames,
      // C3-D7: 同侧跨度（Length2<0）的偏移方向需与 M8.3 的帧判定同源。
      placements,
      solidlessShapeAssets,
      negativeSolidAssets,
      frozenSketchNames,
      multiSolidShapeAssets,
      wireProfileObjects,
      isDirectImportVar, subtractiveToolRebuilds, resolveSubelement, dressupFaceExpansions, binderEdgeOnlyNames, binderWholeCloneProofNames, binderStaticDisabled, profileFaceSketchNames, compoundFilterPlans, surfaceShellShapeAssets, buildingPartPlans, partJoinPlans, pathArrayPlans, archComponentPlans, archPanelPlans, archStructurePlans, draftCurvePlans, draftWirePlans);
    node.verdict = verdict;
    // plan §2.3/§2.4: 冻结 .brp 是零拓扑空 compound 的对象——`cad.import_brep`
    // 在运行期必然抛 `hasAnyTopology` false（loadBrep 拒绝空资产）。转换期静态
    // 判定 ⇒ preserved-only `empty-shape-asset`，不发射、不运行期尝试。
    if (
      verdict.kind === 'translated' &&
      emptyShapeAssets?.has(name) === true &&
      verdict.calls.length > 0 &&
      verdict.calls.every((c) => c.op === 'cad.import_brep')
    ) {
      results.push({ name, type: obj.type, calls: [], disposition: 'preserved-only', reason: 'empty-shape-asset' });
      continue;
    }
    if (verdict.kind === 'translated') {
      // assign each output a stable var derived from its source object name
      // (emitVar). H14: record renames made WITHIN this verdict — JsExpr
      // literals (e.g. the loft section array) may reference INTERMEDIATE vars
      // created by the same verdict (`${out}__sec${i}` place copies), whose
      // final var names are only decided below; remap them after the loop.
      const verdictRenames = new Map<string, string>();
      for (const call of verdict.calls) {
        const v = emitVar(call.out);
        verdictRenames.set(call.out, v);
        variables.set(call.out, v);
        // remap inputs that were intermediate (Pocket_cut) or named outputs
        call.inputs = call.inputs.map((i) => variables.get(i) ?? i);
        // GOTCHA (ArchDetail s444, 2026-09-21): `cad.compound` passes its
        // members as LEXICAL VARIABLE NAMES inside `params.members` — they
        // must be remapped like `inputs`, otherwise renderArgs emits them as
        // string literals and the op receives strings (no BREP handle) and
        // throws "compound members are not all on the BREP chain".
        const members = (call.params as { members?: unknown } | undefined)?.members;
        if (Array.isArray(members)) {
          call.params!.members = members.map((m) =>
            typeof m === 'string' ? (variables.get(m) ?? m) : m,
          );
        }
        if (call.params) {
          call.params = mapTopoRefBases(call.params, (b) => variables.get(b) ?? b);
        }
        call.out = v;
        calls.push(call);
      }
      if (verdictRenames.size > 0) {
        for (const call of calls.slice(-verdict.calls.length)) {
          call.literals = call.literals?.map((l) =>
            isJsExpr(l)
              ? jsExpr(
                  [...verdictRenames].reduce(
                    (s, [old, nw]) =>
                      s.replace(new RegExp(`\\b${old.replace(/[^A-Za-z0-9_$]/g, '\\$&')}\\b`, 'g'), nw),
                    l.__jsExpr,
                  ),
                )
              : l,
          );
        }
      }
      // M8.3: features build in sketch-local coordinates (cad.profile lays the
      // face on local XY; extrude runs along local +Z). Re-orient the final
      // solid by the PROFILE SKETCH's Placement: rotate then translate,
      // so the result lands where FreeCAD puts it. Identity placements emit
      // nothing.
      // GOTCHA (PadTest V6, relErr 3.20%): a PartDesign feature's geometry is
      // built in the SKETCH frame, but FreeCAD may store a DIFFERENT Placement
      // on the feature object itself (Pad001: sketch P=(10,0,0)
      // Q=(0,.7071,0,.7071) vs feature P=0 Q=(0,.7071,.7071,0)) — re-orienting
      // by the feature's own frame drops the sketch origin offset and rotates
      // the extrude axis into the wrong direction (−3.20% volume, centroid
      // off 1.67). The sketch's Placement is the authoritative frame for the
      // built geometry; fall back to the feature's own for sketchless features.
      const lastVar = verdict.calls.at(-1)?.out;
      // M8.3 frame resolution: the profile sketch link is `Sketch` on some
      // PartDesign features, `Profile` on others (FreeCAD 0.18/0.19 mix both
      // even within one file — e.g. Wall-Hung-Toilets: the base Pad uses
      // `Sketch`, later Pad001/Pocket use `Profile`), and `Base` on
      // `Part::Extrusion` (a plain Part-workbench extrude of a sketch). Read
      // all three so face-attached sketches are re-oriented by their Placement.
      // GOTCHA (W2 type②, 2026-09-27): reading only `Sketch`/`Base` left
      // Profile-linked features (Pad001/Pocket) un-placed — `pl` fell back to
      // the feature's own identity Placement and the pocket tool landed at the
      // origin, degenerating and overrunning the fillet's edge ordinal.
      const sketchLink =
        obj.properties.get('Sketch')?.children[0]?.attributes['value'] ??
        obj.properties.get('Profile')?.children[0]?.attributes['value'] ??
        obj.properties.get('Base')?.children[0]?.attributes['value'];
      const sketchIsSketchObj =
        sketchLink !== undefined &&
        byName.get(sketchLink)?.type === 'Sketcher::SketchObject';
      // G-6B54 (2026-12-21, fixtures/bench freecad-6b54209a13_reference)：
      // PartDesign 特征自身的 `Placement` **不参与**几何。实测把 Mirror4.Placement
      // 从 Rx90 改成 Rx30 再 recompute，Body.Shape 的体积/bbox/solids 逐位不变。
      // FreeCAD 只在 Body 层应用 Placement，特征帧由草图 carrier 承载（Pad/Pocket
      // 用 Sketch 的 Placement 变换轮廓，见 G-2002）。所以 M8.3 对 `PartDesign::*`
      // 不能回落到 `placements.get(name)`，否则给累计链中间特征多叠一帧——该件
      // 候选 bbox y/z 各偏 0.70/0.72，而真值与 v15（不 place）逐位相同。
      // 草图链接的特征取草图帧；Mirrored/PolarPattern 等无草图链接者沿用其输入
      // 已有的帧（不发 place）。
      const ownPlacementIgnored =
        obj.type.startsWith('PartDesign::') && obj.type !== 'PartDesign::Body';
      const ownPl = ownPlacementIgnored ? undefined : placements?.get(name);
      const sketchPl = sketchIsSketchObj && sketchLink !== undefined ? placements?.get(sketchLink) : undefined;
      // Part::Extrusion owns a real Placement (unlike PartDesign features whose
      // feature Placement is ignored): FreeCAD transforms the sketch by its own
      // frame, extrudes in the sketch frame, then applies the Extrusion's
      // Placement. Without composing both, Sketch-identity + Extrude-P=(0,0,900)
      // (Doors Extrude039244/Extrude039375) stayed at z=0 and downstream Cut
      // tools missed. Keep the old sketch-authoritative rule for PartDesign.
      const pl =
        obj.type === 'Part::Extrusion'
          ? (ownPl && sketchPl ? composePlacement(ownPl, sketchPl) : (sketchPl ?? ownPl))
          : (sketchPl ?? ownPl);
      // GOTCHA (H13 REVISED three times: 2026-09-26, C2 2026-10-01,
      // P1-C 2026-12-19): shape-asset .brp members SOMETIMES embed the
      // Placement in their Locations header (TO92, Beds Section) and sometimes
      // don't (Beds Section002-005). Always-place double-applies pre-placed
      // shapes (Beds Section landed z=3000, truth 1500); never-place stranded
      // local-frame assets at the origin (solids 10vs6, z 2850 vs 450). The
      // caller passes `prePlacedAssets` derived from the .brp header itself
      // (`brpEmbeddedLocation`). Since the current truth reads `o.Shape`
      // directly (Placement baked), an embedded==placement asset must be left
      // as-is for ROOTS too — the retired root-only re-place came from the old
      // `brep_local ∘ Placement` truth and now double-applies frames
      // (DFN-8/Chair/TV_50inches). See the P1-C note at the top of this fn.
      // G-2002 (2026-12-21, fixtures/bench freecad-2002df3ce7_reference)：
      // `prePlacedAssets` 的语义是「我们发射的几何**就是**那份 .brp，其头部已含
      // 帧」——只有 `cad.import_brep`（shapeAssetCall）路径成立。草图重建的
      // PartDesign 特征（cad.extrude/cad.revolve/…）根本不读自己的 Shape .brp，
      // 抑制 M8.3 会把重建体滞留在草图局部系：实测该件 Pad 的 .brp 内嵌 Rx90
      // 与其自身 Placement 全等 ⇒ skip 命中 ⇒ 候选 bbox z[0,8]、真值 y[0,8]，
      // 体积/面积/实体数却逐位相同。Body-less 文档里 revival 的 `fp` wrap 会
      // 顺手补上这一帧，所以缺陷只在有 Body 的文档里现形。
      // N3（2026-12-28，library2/085）：转换期等价门判失败后写入的静态 L3′
      // 冻结覆盖（frozenCallOverrides）会把整条 call 改写成 `cad.import_brep`
      // （保存态 .brp 原样带入），其发射几何同样**就是**那份 .brp。若该 .brp
      // 头部内嵌帧与 Document Placement 全等（prePlacedAssets），M8.3 的
      // `__place` 拷贝必须一并抑制：否则冻结后的 import 被二次施放（085
      // Fusion001 旋转+平移被叠两遍 → 组根 bbox y[-146,55] vs 真值 [-91,120.75]；
      // Cylinder001/Fusion002 同理）。门命中前的发射 op 可能是 union/extrude 等，
      // 故此处以 frozenCallOverrides 命中作为「发射即 .brp」的静态判据。
      const frozenOverride = frozenCallOverrides?.has(name) ?? false;
      const isPrePlaced =
        (prePlacedAssets?.has(name) ?? false) &&
        (verdict.calls.at(-1)?.op === 'cad.import_brep'
          // P1-C 扩展（2026-12-22，fixtures/library 101 Body003001）：
          // `brep-rebuilt:*` 的发射几何同样**就是**那份 .brp（逐 solid 分析后
          // 在 kernel 里重建，帧与 .brp 头一致），不是草图局部系重建。旧判据
          // 只认 `cad.import_brep`，于是 rebuilt Part::Feature 被 M8.3 再施
          // 一次 Document Placement：101 候选 bbox z[-17.1,9.3] / xMax 7.97，
          // 真值 z[-8.55,9.3] / xMax 7.82（体积/面积/实体数却逐位相同——
          // 纯平移特征）。G-2002 的草图重建抑制依旧成立：PartDesign 特征的
          // verdict.reason 不是 `brep-rebuilt:`，不走本分支。
          || (typeof verdict.reason === 'string' && verdict.reason.startsWith('brep-rebuilt:'))
          // W8（2027-01-02）：App::GeometryPython 的保存态 Shape 即权威世界系几何
          // （convert.ts isWorldFrameShapeObject → prePlacedAssets 已含全部此类对象）。
          // 其参数化发射（ArchBuildingPart → cad.compound(组成员)）同样是世界系，
          // 不得再叠一次 M8.3 `cad.place`（否则 library2/011 bbox 相对真值偏
          // 0.016/0.293/0.130）。
          || obj.type === 'App::GeometryPython'
          || frozenOverride);
      // Subtractive features (Pocket/Cut) pair a profile-extrude CUT with an
      // already-placed base inside `cad.subtract`. Re-orient the CUT (not the
      // subtracted result) so the boolean runs in one frame — the carved result
      // then inherits that frame and must NOT be placed again (W2 type②,
      // Wall-Hung-Toilets: placing the subtract result left the cut local at the
      // origin, so the pocket missed and overran the fillet's edge ordinal).
      // G-2010（2026-12-22，fixtures/library 031 Cut026..029）：Part::Cut 是
      // Part workbench 布尔，FC 语义为 `pl_cut ∘ (pl_base·base − pl_tool·tool)`
      // ——Base/Tool 各带自己的 Placement，结果再带 Cut 自身 Placement。M8.3
      // 的「只重定向刀体」口径把 `pl_cut` 误当成 `pl_tool` 施加给 tool，又漏掉
      // 对 subtract 结果施加 `pl_cut`：031 实测候选 Cut026=完整球（工具被放到
      // [-4.2,4.2,3.3] 与原点处的球不相交）→ Fusion001 吞掉四个穹顶，worst
      // 1.26e-3（≈4×0.234572）。该口径只对 PartDesign 减性特征成立（其刀体是
      // 草图拉伸、与链头同帧，见 W2 type② / Wall-Hung-Toilets）。
      const featureIsSubtractive =
        isSubtractiveFeatureType(obj.type) && obj.type !== 'Part::Cut';
      // Locate the cut/tool: it is the subtract's SECOND input (base is first).
      // GOTCHA (W2 type② regression, 2026-09-28): the verdict's `out` values
      // were already rename-remapped at line ~369, so matching `c.out` against
      // the raw `${name}_cut` string NEVER matched and silently disabled the
      // subtractive path. Read the (renamed) input instead.
      const subCall = featureIsSubtractive ? verdict.calls.find((c) => c.op === 'cad.subtract') : undefined;
      const cutVar = subCall && subCall.inputs.length >= 2 ? subCall.inputs[1] : undefined;
      const reorientVar = cutVar ?? lastVar;
      // C3 (2026-10-01): when the profile sketch was emitted parametrically with
      // an explicit plane frame (A3, `plane: { origin, normal, xAxis }` — built
      // from that SAME sketch's attachment-resolved Placement), the extruded
      // geometry already lands in the sketch frame, and the M8.3 `cad.place`
      // below would apply the identical frame a SECOND time. A3's own comment
      // declared this place "replaced"; the guard was simply never added.
      // Measured (Winch-Model1-Roll-Vertical): Sketch002's plane origin is z=72
      // and Pad002 was placed +72 again → bbox z 154 (truth 82), com z 53.19
      // (truth 41.0). Volume is unaffected by translation, so this class shows
      // up as bbox/com failure only. 133 / 3131 products carry the pattern;
      // none of them currently passes, so no error-cancellation to preserve.
      const sketchLinkPlacement =
        sketchIsSketchObj && sketchLink !== undefined ? placements?.get(sketchLink) : undefined;
      const sketchCarriesFrame =
        sketchLinkPlacement !== undefined &&
        !isIdentityPlacement(sketchLinkPlacement) &&
        // C3: BOTH emission paths (`cad.createSketch` parametric AND the A5
        // `cad.profile` fallback) bake the plane frame into the call and
        // register here. Keying on sketchInputs alone let a fallback sketch's
        // profile get the frame twice (at emission + M8.3 re-orientation).
        sketchLink !== undefined && frameCarriers.has(sketchLink);
      // C3-D2 (2026-10-02, Sliding_door): A3 puts the parametric profile face in
      // WORLD frame (`plane: { origin, normal, xAxis }`), yet feature-translate
      // still emits `cad.extrude(profile, [0, 0, len])` — sketch-LOCAL +Z. That
      // contract assumed the M8.3 `cad.place` re-orientation that the guard above
      // now suppresses, so for any sketch whose plane normal is not +Z the prism
      // is extruded inside its own plane: a zero-thickness sheet whose faces then
      // carry no extrude role lineage (D2's `edgeRef: adjacent face ordinal N has
      // no role lineage`). Rotate the extrude direction onto the plane normal.
      if (sketchCarriesFrame && sketchLinkPlacement) {
        const { n } = planeBasis(sketchLinkPlacement);
        const reversed =
          obj.properties.get('Reversed')?.children[0]?.attributes['value'] === 'true';
        for (const c of calls.slice(-verdict.calls.length)) {
          if (c.op !== 'cad.extrude') continue;
          const vec = c.literals?.[0];
          if (!Array.isArray(vec)) {
            // C3-D3 (2026-12-20, bench up-to)：object 形态的拉伸是 up-to（长度由
            // 终止面决定），没有方向字面量。内核缺省方向 `resolveHandleNormal`
            // 对 sketch 面拿不到法向、回退 +Z，与轮廓面法向无关——轮廓面在自己的
            // 平面里沿 +Z 拉伸出零厚度/错位棱柱，最终 E_UP_TO_NO_INTERSECTION
            // （bench 9a876c182b / ba7b2958b8 / ea59801f26）。旧注释断言「up-to
            // 目标与轮廓同帧」已被实测证伪：A3 之后轮廓面在世界系，链头却被
            // __invplace 反变换进草图局部系，两帧并存。
            // 修法：静态发射世界系拉伸方向。方向取存储的 `Direction`（FreeCAD
            // Pad/Pocket 的 authored extrusion 方向，恒为单位向量），`Reversed`
            // 翻转（有效方向 = Reversed ? -Direction : Direction）。
            // GOTCHA：只在轮廓面本身处于世界系（sketchCarriesFrame）时发世界
            // 方向——否则拉伸在草图局部系进行，发世界方向会把棱柱拉出轮廓平面。
            if ((c.params as { upTo?: unknown } | undefined)?.upTo === undefined) continue;
            const da = obj.properties.get('Direction')?.children[0]?.attributes;
            const dx = da ? Number(da['valueX']) : NaN;
            const dy = da ? Number(da['valueY']) : NaN;
            const dz = da ? Number(da['valueZ']) : NaN;
            const revSign = reversed ? -1 : 1;
            let dir: [number, number, number];
            if ([dx, dy, dz].every(Number.isFinite)) {
              dir = [dx! * revSign, dy! * revSign, dz! * revSign];
            } else {
              // Direction 缺失（本语料 613/613 都存在）：退回按特征类型的 Length
              // 同约定（Pad 沿 +n、Pocket 沿 -n，Reversed 各自翻转）。不猜测其它值。
              const s = isSubtractiveFeatureType(obj.type) === reversed ? 1 : -1;
              dir = [n[0] * s, n[1] * s, n[2] * s];
            }
            c.params = { ...(c.params ?? {}), normal: dir };
            continue;
          }
          const len = vec[2];
          if (len === undefined) continue;
          let length: number | JsExpr = len as number | JsExpr;
          let sign = reversed ? -1 : 1;
          if (typeof len === 'number') {
            sign = len < 0 ? -1 : 1;
            length = Math.abs(len);
          } else if (isJsExpr(len)) {
            // `symNeg` renders a reversed symbolic length as `-(expr)`. Strip it
            // rather than emitting a negative length (extrude requires
            // length > 0) — the sign travels into the direction instead.
            const neg = /^-\(([\s\S]*)\)$/.exec(len.__jsExpr);
            if (neg) {
              length = jsExpr(neg[1]!);
              sign = -1;
            }
          }
          const dir = [n[0] * sign, n[1] * sign, n[2] * sign].map((x) => (Object.is(x, -0) ? 0 : x)) as [
            number,
            number,
            number,
          ];
          c.params = { ...(c.params ?? {}), length, normal: dir };
          c.literals = undefined;
        }
      }
      // C4 (2026-10-12, `Bolt Clearance Hole Cylinders` family — 411/411 products
      // failing): M4.2 primitives bake their Placement POSITION into the geometry
      // call's `pnt:` (feature-translate `placementPos(obj)`, e.g. Part::Cylinder /
      // Part::Box). The M8.3 `cad.place` below then applies the SAME Placement a
      // second time, DOUBLING the translation. Measured on 199/1200 re-run
      // products as a uniform dcom = 0,0,-2.5 (truth bbox z [-2.5,12.5] vs ours
      // [-5,10]) while volume / area / solids already matched — i.e. shape right,
      // pose wrong.
      // `cad.place` is rotate-then-translate (x' = Q·x + P), exactly FreeCAD's
      // Placement, so zeroing the baked `pnt:` and letting place carry the whole
      // Placement is correct for BOTH the identity-rotation and the rotated case;
      // keeping `pnt:` while zeroing the place position would instead rotate about
      // the wrong centre (x' = Q·x + Q·P).
      // GOTCHA: `at:` is NOT always a position — `cad.mirror` carries the mirror
      // PLANE's point there (feature-translate:1883) and revolve-ish ops carry an
      // axis point. Zeroing those would move a plane/axis and corrupt geometry, so
      // the whitelist is restricted to the three ops that literally bake
      // `placementPos(obj)` in: cad.box / cad.cylinder / cad.sphere.
      const POSITION_BAKING_OPS = new Set(['cad.box', 'cad.cylinder', 'cad.sphere']);
      const bakedAtCall =
        pl === undefined
          ? undefined
          : (() => {
              const c = verdict.calls.at(-1);
              if (!c || !POSITION_BAKING_OPS.has(c.op)) return undefined;
              const pnt = (c.params as { pnt?: unknown } | undefined)?.pnt;
              if (!Array.isArray(pnt) || pnt.length !== 3) return undefined;
              return pnt.every(
                (v, i) => typeof v === 'number' && Math.abs(v - pl.p[i]!) < 1e-9,
              )
                ? c
                : undefined;
            })();
      const placePl = obj.type === 'Part::Extrusion' && sketchCarriesFrame ? ownPl : pl;
      if (lastVar && placePl && !isIdentityPlacement(placePl) && !isPrePlaced && (!sketchCarriesFrame || obj.type === 'Part::Extrusion') && reorientVar) {
        // C4: neutralise the double-applied translation BEFORE the placed copy is
        // built, so `cad.place` is the single authority for the Placement.
        if (bakedAtCall) (bakedAtCall.params as Record<string, unknown>).pnt = [0, 0, 0];
        // Single rigid placement: rotate (quaternion about local origin) +
        // translate = FreeCAD Placement(P,Q). Emit `cad.place` with the ORIGINAL
        // (unplaced) var as input — do NOT pre-remap `cur` to `rv`, or the place
        // call would self-reference its own output (cad.place(X, X)): that is a
        // forward-ref at run time AND drops the real input so the call mis-routes
        // to main, leaving the Body terminal dangling (Body__chain_N undeclared).
        const cur = reorientVar;
        const rv = emitVar(`${name}__place`);
        const placeCall: CadCall = {
          out: rv, op: 'cad.place', source: name, inputs: [cur],
          params: { rotation: [...placePl.q], position: [...placePl.p] },
        };
        if (featureIsSubtractive && subCall && cutVar) {
          // Re-orient the CUT only: retarget the subtract's tool input at the
          // placed copy. The carved result (lastVar) inherits the cut's global
          // frame, so `name` stays mapped to its own (already global-frame)
          // output — the chain head must remain the carved solid, not the bare
          // cut prism. (W2 type②: placing the subtract result left the cut local
          // at the origin, so the pocket missed and overran the fillet edge.)
          // GOTCHA: faijs is a statement language that REJECTS forward refs, so
          // the placed copy must be declared BEFORE the subtract that consumes it
          // — insert the place call immediately ahead of the subtract.
          subCall.inputs[1] = rv;
          const at = calls.indexOf(subCall);
          calls.splice(at < 0 ? calls.length : at, 0, placeCall);
        } else {
          // Additive: the chain-fold (emitted later this iteration) consumes the
          // placed feature, so append and redirect consumers via `variables`.
          calls.push(placeCall);
          variables.set(cur, rv);
          if (!sketchIsSketchObj) placedByFeaturePlacement.add(rv);
        }
      }
      // M9.4 (D-C): fold the feature into its Body's chain — AFTER the placement
      // step so the chain accumulates the PLACED feature shape. Pocket/Cut
      // subtract from the chain; everything else unions onto it. The first
      // feature in the Body's feature list (Model/Group) order becomes the
      // chain base — no cad.group inside a Body; consumers (M10) read chainVar.
      // GOTCHA (PadTest V6): folding the UNPLACED feature var (the old order)
      // left the chain head in sketch-local space while each feature's Placement
      // was applied to a separate, unused variable → the exported body spanned
      // both the local and the placed copies (~2× bboxDiag, ~5× volume).
      const body = memberToBody.get(name);
      const isSubtractive = isSubtractiveFeatureType(obj.type);
      // qq 2026-12-22: a Body member that is only an imported NON-SOLID frozen
      // shape (SubShapeBinder referencing faces/surfaces) is support/reference
      // geometry. FreeCAD does not fuse it into the Body solid, and OCCT
      // rejects `fuse(solid, faces)` outright (`kernel fuse failed`) — leave
      // the chain untouched so the next solid feature becomes/extends the head.
      //
      // 032 (2026-12-22, fixtures/library): 同类「引用几何」还有 Body 内的
      // PartDesign::ShapeBinder / Part::SubShapeBinder——它们可以是**实体**
      // （ShapeBinder002 = 上一 Body Hole 的整块拷贝，vol 5.706050），所以上面
      // 按 solidless 的判据抓不到。FreeCAD 的 Body.Shape/Tip 从不包含 binder：
      // 实测 Body003.Tip=Pad003、体积 5.341878 恰为 Pad003 单件；折叠进链则把
      // 被引用件的材料又 union 一遍（032 总体积 +11.41 mm³/+0.57%，四块 0.01
      // 薄板被并成两块 0.02 厚）。故按类型排除，不参与链累积。
      const referenceMember =
        obj.type === 'PartDesign::ShapeBinder' ||
        obj.type === 'PartDesign::SubShapeBinder' ||
        obj.type === 'Part::SubShapeBinder';
      const solidlessReference =
        referenceMember ||
        (solidlessShapeAssets?.has(name) === true &&
          verdict.calls.length === 1 &&
          verdict.calls[0]!.op === 'cad.import_brep');
      if (body && !solidlessReference && (activeChainByBody.get(body)?.has(name) ?? true)) {
        const prev = chainVar.get(body);
        // UpToLast/UpToFirst: FreeCAD's "up to" support is the Body's ACCUMULATED
        // shape, NOT only the immediate BaseFeature link — retarget the kernel
        // ref at the chain head (prev). GOTCHA (PadTest V6): truncating against
        // the immediate BaseFeature (a small Pad001 disc) left an 8.06% volume
        // deficit vs the Tip; against the accumulated chain it drops to 3.20%
        // (bbox already exact at delta 0).
        if (prev) {
          for (const c of verdict.calls) {
            // H7 (hole_puzzle corpus): the Pocket had NO BaseFeature property —
            // the translator emitted BODY_CHAIN_BASE as the subtract's base
            // input; retarget it at the chain head here (after the earlier
            // inputs remap, which leaves the marker untouched since it is not
            // a variable name).
            if (c.inputs) {
              c.inputs = c.inputs.map((i) => (i === BODY_CHAIN_BASE ? prev : i));
            }
            // G3-1 (2026-10-06, Yellow_gearmotor_L): a PartDesign fillet/
            // chamfer selects edges on the CUMULATIVE Body shape (FreeCAD
            // feature shapes are cumulative; probe: frozen Pad003 .brp has 30
            // edges, the per-step rebuild has 6, fingerprint overlap of the
            // replayed chain 30/30). Retarget BOTH the op input and the
            // selection-chain base inside params.edges at the chain head — the
            // per-step shape is the wrong anchoring domain (edge ordinal 16
            // out of range [1, 6]).
            // P1（2026-12-29）：锚定选择链的选边锚定在「Base 变量的直接导入保存态」上
            // （feature-translate 的 fDirectImport/chDirectImport 静态证明），Base 的
            // 保存态 .brp 即 FreeCAD Fillet.Base.Shape 的累计形状；不得重定向到 Body
            // 链头（链头是 union 产物，序号不再等于保存态枚举序）。保留原 base 与 edges。
            // faijs 0.57：拓扑槽位只接受 EntityRef（TopoRefExpr），retargetable=false 的
            // 证明锚点保持原 base；全部可重定位时把输入与 edges base 一起改指链头。
            const edgesParam = (c.params as { edges?: unknown } | undefined)?.edges;
            const edgesTopoRefs = collectTopoRefs(edgesParam);
            const edgesAllRetargetable = edgesTopoRefs.length === 0 || edgesTopoRefs.every((r) => r.retargetable);
            // 0.57.1: stacked-chamfer OCCT-only selector emits an anchored JsExpr
            // selection var `cad.edges(cur, sel, { kernel: 'occt' })`; retargeting
            // the chamfer input without rebuilding that selection would break the
            // base binding.
            if ((c.op === 'cad.fillet' || c.op === 'cad.chamfer') && c.inputs?.[0] !== undefined
              && edgesAllRetargetable && !containsBareJsExpr(edgesParam)) {
              c.inputs[0] = prev;
              if (edgesParam !== undefined) {
                c.params = { ...(c.params ?? {}), edges: rewriteTopoRefBases(edgesParam, prev) };
              }
            }
            if (c.op === 'cad.shell' && c.inputs?.[0] !== undefined) {
              const openParam = (c.params as { openFaces?: unknown } | undefined)?.openFaces;
              const openTopoRefs = collectTopoRefs(openParam);
              const openAllRetargetable = openTopoRefs.length === 0 || openTopoRefs.every((r) => r.retargetable);
              if (openAllRetargetable) {
                c.inputs[0] = prev;
                if (openParam !== undefined) {
                  c.params = { ...(c.params ?? {}), openFaces: rewriteTopoRefBases(openParam, prev) };
                }
              }
            }
            if (c.op === 'cad.extrude' && c.params.baseFeature !== undefined) {
              // GOTCHA (PadTest V6 residual): the up-to extrude builds its
              // prism in the SKETCH-LOCAL frame, but the chain head (prev)
              // lives in the PLACED (global) frame. FreeCAD's boolean runs in
              // one frame — so transform prev back into the sketch frame
              // first: local = R^-1(global - p). Feeding the placed chain var
              // directly silently truncates at the wrong face (Pad002 truth
              // AddShape 48199 vs rebuilt deficit ~9108 mm^3 → 3.2% total).
                // C3-D3 (2026-12-20)：sketchCarriesFrame 时轮廓面已处于世界系
                // （A3），链头 prev 也是世界系——旧口径假设「up-to 棱柱建在草图
                // 局部系」在 A3 之前成立，现在会把支撑体反变换到另一帧，与轮廓
                // 面错位。此时 baseFeature 直接保持世界系链头。
                const needsInverse =
                  !sketchCarriesFrame && pl !== undefined && !isIdentityPlacement(pl);
                if (needsInverse && pl) {
                  // 逆向刚性放置（单点发射，方案 §4.7）：rotation 取共轭四元数、
                  // position 取 invertApplyPlacement(pl, 0) = -(invQ·p)，合成为
                  // 一个 cad.place，避免 euler 往返。语义 = invertApplyPlacement(pl, prev)。
                  const invQ: [number, number, number, number] = [
                    -pl.q[0]!, -pl.q[1]!, -pl.q[2]!, pl.q[3]!,
                  ];
                  const invPos = invertApplyPlacement(pl, [0, 0, 0]);
                  const rv = emitVar(`${name}__invplace`);
                  const rvCall: CadCall = {
                    out: rv, op: 'cad.place', source: name,
                    inputs: [prev],
                    params: { rotation: invQ, position: invPos },
                  };
                  // insert BEFORE the extrude call: faijs is a statement
                  // language — `baseFeature: <var>` referencing a later
                  // statement is E_REFERENCE (parser rejects forward refs).
                  const at = calls.indexOf(c);
                  calls.splice(at < 0 ? calls.length : at, 0, rvCall);
                  c.params.baseFeature = jsExpr(rv);
                } else {
                  c.params.baseFeature = jsExpr(prev);
                }
            }
          }
        }
        const featureVar = variables.get(name) ?? verdict.calls.at(-1)!.out;
        if (!prev) {
          chainVar.set(body, featureVar); // base feature
          // F 组（2026-10-03，FAULHABER/Beam-coupling 语料）：记住链头是否是
          // import_brep 资产。FreeCAD 的 ShapeBinder/冻结面常只作为后续 Pad 的
          // profile，它本身是 face（非 solid）——union(face, 该面的挤出体) 在
          // OCCT 布尔下必然失败（fuse "operation failed"，内核直测实证）。
          if (verdict.calls[0]?.op === 'cad.import_brep') chainBaseAsset.add(body);
        } else if (verdict.chainComplete) {
          // Transformed 特征（PolarPattern/LinearPattern）：calls 已把基体
          // （BODY_CHAIN_BASE → prev）与逐原件的阵列副本布尔成新链头，且多原件
          // 混排加性/减性时「最后一条调用」的 op 无法表达整体语义——直接采信。
          chainVar.set(body, featureVar);
        } else if (
          // C3-D5 (2026-12-20, bench)：PartDesign 特征的 `.Shape` 是**累积体**
          // （FreeCAD 语义：每个 PartDesign 特征的 Shape 都是当时整个 Body 的
          // 结果，Hole 亦然）。因此当某特征的唯一发射是 `import_brep(<自身>.Shape)`
          // 时，这个 import 就是新链头本身——再 union/subtract 都是错的：
          // subtract(prev, 累积体) = prev ∩ 刀具体，会把实体悄悄切没
          // （实测 066c381c7c：Sweep6.Shape=737.12 → Body__chain_4=10.75，
          // 且后续 up-to 因支撑体退化而 E_UP_TO_NEXT_NOT_FOUND；9a876c182b
          // 的 Hole4 同类，多切一刀只剩 6039.66）。
          obj.type.startsWith('PartDesign::') &&
          verdict.calls.length === 1 &&
          verdict.calls[0]!.op === 'cad.import_brep' &&
          (verdict.calls[0]!.params as { asset?: unknown } | undefined)?.asset === `${obj.name}.Shape`
        ) {
          chainVar.set(body, featureVar);
        } else if (
          // PartDesign 特征的冻结 `.Shape` 一样是累积体；shape-asset 兜底
          // （如 MultiTransform / 缺原件的阵列）导入它就是新链头，绝不能
          // 再 union 旧链头（否则整条前序几何被叠两遍）。
          obj.type.startsWith('PartDesign::') &&
          verdict.calls.length === 1 &&
          verdict.calls[0]!.op === 'cad.import_brep' &&
          verdict.reason?.startsWith('shape-asset') === true
        ) {
          chainVar.set(body, featureVar);
        } else if (isSubtractive && verdict.calls.at(-1)!.op === 'cad.subtract' && verdict.calls.at(-1)!.inputs.includes(prev)) {
          // Pocket already subtracted from the chain var itself (BaseFeature
          // resolved to the chain) — its output IS the new chain head; no
          // extra subtract (would cut twice).
          chainVar.set(body, featureVar);
        } else if (isSubtractive) {
          const nv = emitVar(`${body}__chain`);
          // PD_CUT_CLEARANCE：PartDesign 减性链折叠同样是「真实相交的刀体」，
          // 关掉贴面自动外扩（见 feature-translate.ts 的说明）。
          calls.push({ out: nv, op: 'cad.subtract', source: name, inputs: [prev, featureVar], params: pdCutParams() });
          chainVar.set(body, nv);
        } else if (chainBaseAsset.has(body) && verdict.calls.some((c) => c.inputs?.includes(prev))) {
          // F 组（2026-10-03）：the chain base is a non-solid import_brep asset
          // that THIS feature consumed as its profile (e.g. Pad009 =
          // extrude(ShapeBinder003, …)). union(face, its own extrusion) fails
          // in OCCT; the extrusion already contains the base material — it
          // IS the new chain head.
          chainVar.set(body, featureVar);
        } else if (obj.type === 'PartDesign::Fillet' || obj.type === 'PartDesign::Chamfer' || obj.type === 'PartDesign::Thickness') {
          // G3-3 (2026-12-21, fixtures/library 053/054/057)：PartDesign 的
          // Fillet/Chamfer 与 Pad 同为**累积体**特征——FreeCAD 的 `Fillet.Shape`
          // 已是整条 Body 应用圆角后的结果，faijs `cad.fillet(base,{edges,
          // radius})` 同样返回整个圆角后的体（实测 box 80000 → fillet 79991.4，
          // bbox 不变、faces 6→7）。所以折叠必须**替换**链头：旧的
          // `union(prev, Fillet)` 体积/面积逐位回到未圆角状态（= prev），既静默
          // 丢掉圆角，又把 fuse 保留下的额外面/边混入链头（faces 6→10），使后续
          // edgeRef 序号漂移 → E_FILLET_RADIUS_TOO_LARGE（054 Fillet209 r=30
          // 实测 RUN-FAIL；053/057 同谱系）。
          chainVar.set(body, featureVar);
        } else {
          const nv = emitVar(`${body}__chain`);
          calls.push({ out: nv, op: 'cad.union', source: name, inputs: [prev, featureVar], params: {} });
          chainVar.set(body, nv);
        }
        if (chainVar.has(body)) {
          chainHeadAfterObject.set(name, chainVar.get(body)!);
        }
      }
      // P1.3 (2026-09-28, Winch-Model1-Cable-Guide): retarget BODY_CHAIN_BASE
      // at the loose chain head BEFORE the H7 guard — a Body-less PartDesign
      // file chains features implicitly (empty BaseFeature link), and FreeCAD's
      // implied ordering is document order, which is exactly the order this
      // loop processes loose features in.
      const hasMarker = verdict.calls.some((c) => c.inputs?.includes(BODY_CHAIN_BASE));
      if (hasMarker && looseChainHead !== undefined && !memberToBody.has(name)) {
        const head: string = looseChainHead;
        for (const c of verdict.calls) {
          if (!c.inputs) continue;
          c.inputs = c.inputs.map((i) => {
            if (i !== BODY_CHAIN_BASE) return i;
            // P1.4（fixtures/library 035，2026-12-22）：Body-less 文档里 FCStd 的
            // 显式 BaseFeature 才是权威基面——FreeCAD 按链接算特征，不是按「文档
            // 顺序最后一个松散特征」。035：Pocket.BaseFeature=Pad，而链头启发式
            // 取到了 Pad001，候选因此静默少掉 Pad−Pocket_cut 那一块（真值 17
            // solids / 122.8386 mm³ vs 候选 16 / 82.29）。无 chainBaseRef（缺
            // BaseFeature）时保持原「文档顺序链头」启发式（P1.3）；Body 内不受
            // 影响——Body 折叠已先把标记重定向到累积链头（N-7.1）。
            if (c.chainBaseRef !== undefined) {
              return variables.get(c.chainBaseRef) ?? c.chainBaseRef;
            }
            return head;
          });
        }
      }
      // H7 guard (motor_mount_inch corpus): a feature outside a Body (or with
      // no chain head yet) never gets its BODY_CHAIN_BASE retargeted — the
      // marker would leak into the generated JS as an illegal identifier
      // (parser kills the whole file). Downgrade to an explicit gap instead.
      if (verdict.calls.some((c) => c.inputs?.includes(BODY_CHAIN_BASE))) {
        results.push({ name, type: obj.type, calls: [], disposition: 'baked', reason: 'pocket-missing-dependency' });
        continue;
      }
      results.push({ name, type: obj.type, variable: verdict.calls.at(-1)?.out, calls: verdict.calls, disposition: 'translated', reason: verdict.reason });
      // P1.3: a translated loose PartDesign feature becomes the implicit chain
      // head for the next loose feature (document order = FreeCAD's implied
      // ordering). Body members keep their own chainVar discipline above.
      if (!memberToBody.has(name) && verdict.calls.length > 0) {
        looseChainHead = verdict.calls.at(-1)!.out;
      }
    } else if (verdict.kind === 'baked') {
      results.push({ name, type: obj.type, calls: [], disposition: 'baked', reason: verdict.reason });
    } else {
      results.push({ name, type: obj.type, calls: [], disposition: 'preserved-only', reason: verdict.reason });
    }
  }

  // also mark unreachable (cycle) objects as baked
  for (const obj of doc.objects) {
    if (!results.some((r) => r.name === obj.name)) {
      results.push({ name: obj.name, type: obj.type, calls: [], disposition: 'baked', reason: 'dependency-cycle' });
    }
  }

  // Body whose ONLY member is reference geometry（2026-12-23，日月同辉吊坠 /
  // 艺术瓶子纹理2 实证）：Group 里只有 ShapeBinder / FeatureBase 克隆这类
  // 「无 solid 的冻结形状」，它在特征循环里被 `solidlessReference` 排除、不建
  // 实体链，于是整个 Body 没有 chainVar ⇒ 既不发射模块也不成为 root。但 FreeCAD
  // 真值 `pick_roots` 取的是 Body.Shape = Tip.Shape：这种 Body 仍是一个 4 面片体
  // root（日月同辉 Body003/Body004），漏掉就少 2×4 面、面积 −45%。
  // 静态判定：Body 没有实体链、`Tip` 指向**自己 Group 内**已发射的成员 ⇒ 直接
  // 把该成员的产物当作 Body 终端（与 truth 的 Tip 口径一致，不试运行）。
  for (const obj of doc.objects) {
    if (obj.type !== 'PartDesign::Body') continue;
    if (chainVar.has(obj.name)) continue;
    const tip = obj.properties.get('Tip')?.children[0]?.attributes['value'];
    if (!tip || memberToBody.get(tip) !== obj.name) continue;
    const tipVar = variables.get(tip);
    if (!tipVar) continue;
    chainVar.set(obj.name, tipVar);
  }

  // M10.3/M10.5 — split by Body: calls whose source object belongs to a Body
  // (including the chain union/subtract calls emitted for it) go to
  // model/<BodyName>.faijs; everything else (loose Part features) stays in
  // main.faijs. When no Body has geometry, everything lands in main (the
  // single-file shape). Aggregate entry compounds per-file roots via cad.compound.
  const callBody = new Map<string, string>();
  for (const r of results) {
    const b = memberToBody.get(r.name);
    if (b) for (const c of r.calls) callBody.set(c.out, b);
  }
  const bodiesWithGeo = new Set<string>();
  for (const b of new Set(memberToBody.values())) {
    if (chainVar.has(b)) bodiesWithGeo.add(b);
  }
  // G-wire (2026-12-21, fixtures/library 015): a `cad.extrude` whose profile
  // input comes from a frozen wire asset (`import_brep` of a `Surfaces 0`
  // .brp) needs `cad.faceFromWire` first — faijs extrude only accepts faces.
  // The face var is emitted immediately before its FIRST consumer (faijs is a
  // statement language: no forward references) and shared by later consumers.
  if (wireProfileObjects && wireProfileObjects.size > 0) {
    const defByOut = new Map<string, CadCall>();
    for (const c of calls) defByOut.set(c.out, c);
    const faceVars = new Map<string, string>();
    for (let i = 0; i < calls.length; i++) {
      const c = calls[i]!;
      if (c.op !== 'cad.extrude' || !c.inputs) continue;
      for (let j = 0; j < c.inputs.length; j++) {
        const v = c.inputs[j]!;
        const d = defByOut.get(v);
        if (!d) continue;
        // G-wire now also accepts P3-1 parametric planar wire variables:
        // `cad.sketchOnPlane(..., as:'wire')`, optionally wrapped once by
        // `cad.place` for a non-identity Part::Feature Placement.
        const isWireSource =
          d.op === 'cad.import_brep'
          || d.op === 'cad.place'
          || (d.op === 'cad.sketchOnPlane' && (d.params as { as?: unknown } | undefined)?.as === 'wire');
        if (!isWireSource || !wireProfileObjects.has(d.source)) continue;
        let fv = faceVars.get(v);
        if (fv === undefined) {
          fv = emitVar(`${v}__face`);
          faceVars.set(v, fv);
          calls.splice(i, 0, {
            out: fv, op: 'cad.faceFromWire', source: d.source, inputs: [v], params: {},
          });
          i++; // step over the inserted declaration
        }
        c.inputs[j] = fv;
      }
    }
  }
  // G-group (2026-12-21, fixtures/library 015): model a non-empty
  // `App::DocumentObjectGroup` as an explicit `cad.compound` of its members'
  // terminal vars. Truth roots the group's runtime Shape (= member-shape
  // compound) and its Group LinkList consumes every member; without this the
  // whole group silently vanished from the candidate (015: truth root
  // 61053.555/19 solids missing entirely). Members resolve through `variables`
  // so an M8.3 `__place` copy is what gets compounded (truth reads the placed
  // `o.Shape`). Nested groups are handled by repeating passes. Guarded to the
  // single-file shape: in a multi-Body document the member vars may be internal
  // to another Body module, which main cannot reference (SEC_FREE_IDENT).
  {
    // 多 Body 文档也允许发射组，只要组的成员全部是 main-local 变量；若成员
    // 被路由进某个 Body 模块（assigned 有归属），main 无法引用该变量，仍跳过
    // （原 guard `bodiesWithGeo.size === 0` 的 SEC_FREE_IDENT 理由）。
    // 壹式吊坠 Group001 的成员都是 main 的 Draft Wire/ShapeString，T3 把组
    // 判为消费后成员不再进 product，整组又因 guard 不发射 ⇒ 净丢 31 条面。
    const pendingGroups = new Set(
      doc.objects.filter((o) => o.type === 'App::DocumentObjectGroup').map((o) => o.name),
    );
    let progressed = true;
    while (pendingGroups.size > 0 && progressed) {
      progressed = false;
      for (const gname of [...pendingGroups]) {
        const obj = byName.get(gname)!;
        const memberNames = groupMemberNames(obj);
        if (memberNames.length === 0) {
          // Empty group: FreeCAD Shape is None — no geometry, nothing to emit.
          pendingGroups.delete(gname);
          progressed = true;
          continue;
        }
        // 2026-12-22（keys）：FreeCAD 1.1 的 DocumentObjectGroup 只有存在可见
      // 成员时才生成运行时 Shape（Shape = 可见成员的 compound）；全成员隐藏的
      // 组没有 Shape，truth pick_roots 既不把它当根，也不把它算作成员的
      // InList 消费者。旧实现把所有非空组都发 compound，既多出全隐藏组几何，
      // 又把其成员提前消费掉（keys 多 83 faces / area 近似 2×）。
      const visibleNames = memberNames.filter((m) => {
        const mo = byName.get(m);
        return mo !== undefined && isObjectVisible(mo);
      });
      if (visibleNames.length === 0) {
        // 无可读 Shape 的组：truth 不产出几何，也不消费成员。
        pendingGroups.delete(gname);
        progressed = true;
        continue;
      }
      // G-group（2026-12-22，fixtures/library 050）：FreeCAD 组的 Shape 只
      // 累加「实体/面」成员的几何——草图成员的 Shape 是线框（Area=0；实测
      // 050 Grupo011.Shape.area 恰等于其三个实体子件面积之和），不贡献面积。
      // faijs 的 `cad.createSketch` 返回的却是**面**，一旦把草图变量塞进
      // `cad.compound`，就会多出真值没有的面：050 的 Sketch026 环形轮廓
      // （外 450×300 − 内 400×250 = 35000 mm²）经 Grupo011 泄漏进 assembly，
      // 面积 +34791.6、worst 0.169 → MISMATCH。混合组剔除纯草图成员；整组
      // 都是草图时保留（2D/草图产品，truth 走 sketch_fallback 通道）。
      // 无 Shape 属性的标注成员（壹式吊坠/启明星 Group001 的 Dimension）对
      // 组 Shape 零贡献，不能让它阻塞整组发射；仅在全部成员都无 Shape 时
      // 保留原列表（保持纯标注组的既有行为）。
      // 048/049（2026-12-23）：容器型成员（DocumentObjectGroup / App::Part /
      // Link / Body）在 XML 里同样没有 Shape 属性，但运行期 Shape = 子成员
      // compound，是真实的几何载体；若只按 `has('Shape')` 过滤，混合了
      // Spreadsheet/标注 的父组会整条链解析失败（Grupo003 → Group011/Grupo031
      // 全部 unresolved），lower() 的 docConsumed 根过滤再把叶子组全部摘掉，
      // 候选只剩末条语句（048 2 solids vs 真值 16）。
      const carrierTypes = new Set([
        'App::DocumentObjectGroup', 'App::Part', 'App::PartGroup', 'App::LinkGroup',
        'PartDesign::Body', 'App::Link',
      ]);
      // Static classification of a member's runtime Shape contribution
      // (FreeCAD 1.1): DocumentObjectGroup.Shape is the compound of its
      // visible shape-carrying members; groups whose visible members are only
      // metadata (Spreadsheet/Text/Material/VarSet) or sketch-only have no
      // solid/surface payload and must not block/leak into the parent group.
      // Chair (Group286 -> Group248 solid + Group292 sketch-only + 7 metadata
      // groups) previously failed to resolve because every DocumentObjectGroup
      // counted as a carrier even when its runtime Shape was null/empty.
      const metadataTypes = new Set([
        'Spreadsheet::Sheet', 'App::VarSet', 'App::TextDocument', 'App::Annotation',
        'App::MeasureDistance', 'Measure::MeasureLength', 'App::MaterialObjectPython',
        'App::MaterialObject', 'App::DocumentObjectGroupPython',
      ]);
      const runtimeMemberKind = (name: string, stack = new Set<string>()): 'solid' | 'sketch' | 'none' => {
        const o = byName.get(name);
        if (!o) return 'none';
        if (o.type === 'Sketcher::SketchObject') return 'sketch';
        // App::FeaturePython (e.g. Part::Section) has a Shape member but is
        // NOT a Part::Feature-family object, so FreeCAD's DocumentObjectGroup
        // Shape cache ignores it (Kitchen Group002 only visible member
        // Section001 -> no runtime group Shape; Section stays a root).
        if (o.type === 'App::FeaturePython') return 'none';
        // 0-byte / missing Shape .brp ⇒ FreeCAD runtime o.Shape is null; such a
        // member contributes nothing to a parent group's compound and must not
        // block group emission (Doors_windows Prop/Prop001… inside Group242).
        if (brokenShapeAssets?.has(name)) return 'none';
        // 059（2026-12-27）：ShapeString030/033 的 .brp 存在但零拓扑（`Co` 空
        // compound）——FreeCAD 运行期 o.Shape 为空（faces 0），不进组 compound；
        // 转换侧它们 downgrade 成 preserved-only `empty-shape-asset` 无变量，
        // 旧实现只在 brokenShapeAssets 里查，漏掉 emptyShapeAssets 后它们被
        // 当作 'solid' 成员留在 effectiveMembers，`allResolved=false` 把
        // Grupo001→FcString001 整条链静默跳过（候选缺 14 个 ShapeString 面 +
        // Cut007 实体，真值 5 根变 4 根）。
        if (emptyShapeAssets?.has(name)) return 'none';
        if (carrierTypes.has(o.type)) {
          if (o.type === 'PartDesign::Body') return 'solid';
          if (o.type === 'App::Link') {
            // App::Link has no Shape property of its own: its runtime Shape is
            // the linked object's Shape (or None when the target is a pure
            // metadata source such as App::VarSet — 005 Group216 links 7 VarSets,
            // so the group must classify as no-shape and not block Group411).
            const linked: string[] = [];
            for (const prop of o.properties.values()) collectLinkValues(prop, linked);
            const targets = linked.map((n) => byName.get(n)).filter((t) => t !== undefined);
            if (targets.length === 0) return 'none';
            let kind: 'solid' | 'sketch' | 'none' = 'none';
            for (const t of targets) {
              if (metadataTypes.has(t.type) || t.type === 'App::FeaturePython') continue;
              if (t.type === 'Sketcher::SketchObject') { kind = 'sketch'; continue; }
              return 'solid';
            }
            return kind;
          }
          if (stack.has(name)) return 'none';
          stack.add(name);
          let kind: 'solid' | 'sketch' | 'none' = 'none';
          for (const m of groupMemberNames(o)) {
            const mo = byName.get(m);
            if (!mo || !isObjectVisible(mo)) continue;
            const k = runtimeMemberKind(m, stack);
            if (k === 'solid') { kind = 'solid'; break; }
            if (k === 'sketch') kind = 'sketch';
          }
          stack.delete(name);
          return kind;
        }
        if (o.properties.has('Shape')) return 'solid';
        if (metadataTypes.has(o.type)) return 'none';
        // Unit tests / hand-built docs may omit the Shape property on Part
        // primitives; treat any remaining non-metadata object as geometry.
        return 'solid';
      };
      const shapedNames = visibleNames.filter((m) => runtimeMemberKind(m) !== 'none');
      if (shapedNames.length === 0) {
        // Every visible member is metadata / broken-shape / a group with no
        // visible shape payload — FreeCAD's group runtime Shape is None, so
        // emit nothing and leave members to their own root eligibility.
        pendingGroups.delete(gname);
        progressed = true;
        continue;
      }
      const carriers = shapedNames;
      // 混合组保留草图成员：组 compound 里用其边线变量（见 sketchEdgeWireVars），
      // 不再整组剔除（剔除会丢草图贡献的 edges/verts 与 bbox 范围）。
      const effectiveMembers = carriers;
        const memberVars: string[] = [];
        let allResolved = true;
        for (const m of effectiveMembers) {
          const r = results.find((rr) => rr.name === m);
          const isSketchMember = byName.get(m)?.type === 'Sketcher::SketchObject';
          if (isSketchMember) {
            const ev = sketchEdgeWireVars.get(m);
            if (ev !== undefined) { memberVars.push(ev); continue; }
            if (!r || r.disposition !== 'translated' || !r.variable) continue; // 无几何贡献的草图成员
            memberVars.push(variables.get(r.variable) ?? r.variable);
            continue;
          }
          if (!r || r.disposition !== 'translated' || !r.variable) {
            allResolved = false;
            break;
          }
          memberVars.push(variables.get(r.variable) ?? r.variable);
        }
        if (!allResolved) continue; // retry: a nested group may not be emitted yet
        if (memberVars.length === 0) {
          pendingGroups.delete(gname);
          progressed = true;
          continue;
        }
        // 成员属于某个 Body 模块时 main 不能引用；跳过该组（原多 Body guard）。
        if (bodiesWithGeo.size > 0 && effectiveMembers.some((m) => memberToBody.has(m))) {
          pendingGroups.delete(gname);
          continue;
        }
        pendingGroups.delete(gname);
        progressed = true;
        const call: CadCall = {
          out: gname, op: 'cad.compound', source: gname,
          // `members` renders inside the options object; consumption is carried
          // by docConsumes so lower()'s root filter treats every member as an
          // InList consumer (truth's runtime Group semantics).
          inputs: [], docConsumes: [...memberNames],
          cloneMembers: true, params: { members: memberVars },
        };
        calls.push(call);
        // 组的结果条目**就地更新**：主循环已为每个对象建了 preserved-only 条目，
        // 追加第二条会让 `results.find(name)` 永远命中旧的 preserved-only（嵌套组
        // 因此永久 unresolved，父容器整条链静默消失——048/049 候选只剩末条语句）。
        const groupResult: GenObjectResult = {
          name: gname, type: obj.type, variable: gname,
          calls: [call], disposition: 'translated', reason: 'group-container',
        };
        const existing = results.findIndex((rr) => rr.name === gname);
        if (existing >= 0) results[existing] = groupResult;
        else results.push(groupResult);
      }
    }
  }
  // E6b (support-chain root mirroring): truth compounds EVERY shape-carrying
  // object that no `<Link value=…>` references — and Support chains serialize
  // as `<LinkSub value=…">`, invisible to that extraction, so a support-only
  // chain's intermediates are ALL truth roots while our parametric chain
  // consumes them and lower() collapses the terminal set to the tail. Revive
  // every translated truth root into the terminal compound in doc order (any
  // type: `Part::Revolution` support chains compound exactly like PD
  // features); the drop participants stay PD-gated per truth's
  // `drop_cumulative_part_design` (`is_pd`) AND disabled for documents that
  // contain any truth container (`has_container`), which lower() mirrors via
  // the per-entry `pd` flag. Body-full documents never revive: their
  // intermediates ARE `<Link value=…>`-referenced (BaseFeature/Model), so they
  // are not truth roots and their emission is byte-identical; pure-container
  // documents DO revive (071 实证，见下方 071 注释).
  //
  // E6b-2 (feature Placement, SAE380_80_2): truth reads each root's saved brep
  // and applies the feature's OWN Document Placement
  // (`apply_placement(s, o["placement"])` in freecad-parity.py) — the global
  // shape is Placement × brep_local. Our reconstruction mirrors brep_local
  // exactly (the sketch-plane/M8.3 platform builds the feature in its local
  // frame; measured on SAE: every solid volume equal, the whole model off by
  // exactly the features' shared Rx(90°)), so the feature Placement is still
  // un-applied on the revived var. Carry it per root; lower() wraps the
  // member in a `cad.place` copy. Identity placements (Dir_F and the
  // already-passing corpus) emit nothing — byte-identical legacy emission.
  // The PadTest V6 lesson (never re-orient the CHAIN by the feature's own
  // frame) is preserved: the wrap lands only on the revival boundary, after
  // the chain math; body-contained docs (where V6 was calibrated) never
  // revive.
  // P0-4 (2026-12-18): the revival wrap below mirrors truth's
  // `apply_placement(s, root["placement"])`, but it must NOT re-apply a frame
  // the emitted build ALREADY carries. A3 lifts an attached sketch's frame
  // into its explicit `plane:` block (`frameCarriers`), so that sketch var —
  // and every call fed by it — lands directly in world coordinates, which is
  // also the frame the stored `.brp` stands in for these Body-less documents.
  // The feature's own Document Placement is metadata on top of that, NOT a
  // second transform: applying it rotates an already-world frame (Winch
  // Roll-Vertical Sketch001 plane z=10 + revive place z=10 → bbox z [0,154] vs
  // the library-shipped STL [0,82]; SAE380_80_2 8 roots × Rx(90°) → y/z-swapped
  // box [-86,-75,-84]/[86,77,0] vs the library STL [-86,-84,-77]/[86,0,75]).
  // This supersedes E6b-2's reading, which trusted the truth script's
  // `brep_local ∘ Placement` as ground truth — the library STL shows that read
  // IS the double-apply here (same class as the i-group finding).
  // M8.3 already encodes the feature-level half of this invariant
  // (`sketchCarriesFrame` / `placedByFeaturePlacement`); carry it to the
  // revival boundary by propagating the plane-carrier vars through the emitted
  // call graph — ops preserve their primary shape input's frame (extrude/
  // revolve/boolean/pattern/fillet all run in it). `calls` is topologically
  // sorted, so one forward pass suffices.
  const worldFramedVars = new Set<string>();
  for (const n of frameCarriers) {
    const v = variables.get(n);
    if (v !== undefined) worldFramedVars.add(v);
  }
  for (const c of calls) {
    if (c.out === undefined) continue;
    if (worldFramedVars.has(c.out)) continue;
    if ((c.inputs ?? []).some((i) => worldFramedVars.has(i))) worldFramedVars.add(c.out);
  }
  const truthRootRevival: { v: string; idx: number; pd: boolean; place?: { rotation: [number, number, number, number]; position: [number, number, number] } }[] = [];
  // 071 (2026-12-22, fixtures/library)：旧门把 `App::Part`/`PartGroup` 也当作
  // 「有容器 ⇒ 不 revive」，但 truth 的 pick_roots **完全不看容器**——纯容器
  // 只是不作为根、也不消费子对象；只有 `drop_cumulative_part_design` 被
  // `has_container` 关掉。071（pure=3、无 Body）真值 5 根含 `Revolve`，而
  // Pocket 的空 BaseFeature 链把它当刀具体消费掉，候选只剩 4  solids/体积
  // -327.14。故只排除含 `PartDesign::Body` 的文档（Body 成员由 Body 终端
  // 代表），纯容器文档照常 revive。
  const docHasBody = doc.objects.some((o) => o.type === 'PartDesign::Body');
  const docHasContainer = doc.objects.some((o) => TRUTH_CONTAINER_TYPES.has(o.type));
  if (bodiesWithGeo.size === 0 && !docHasBody) {
    const linkReferenced = collectShapeObjectLinkRefs(
      doc,
      new Set(
        results
          .filter((r) => r.disposition === 'translated' && r.variable)
          .map((r) => r.name),
      ),
    );
    doc.objects.forEach((o, idx) => {
      // truth roots: EVERY shape-carrying object invisible to
      // `<Link value=…>` extraction, any type — containers carry no Shape
      // member and drop out via shapeFileMemberOf. Objects missing from
      // `results` (untranslated / preserved) stay out: their truth breps are
      // the convert-gap bucket, not revival candidates.
      if (PURE_CONTAINER_TYPES.has(o.type)) return;
      if (shapeFileMemberOf(o) === undefined) return;
      // plan §3.1 (S4) / truth SKETCH_TYPES：草图永不作为 truth root（无论它
      // 是否带 `.brp`——RE-TOP 的 Sketch/Sketch002 带着 Shape 成员，被 revive
      // 塞进 compound 后多出两块填充面：area 171066 vs 153991）。重建草图是
      // 中间载体（或独立 2D 产物），不能混进 3D product members。
      if (o.type === 'Sketcher::SketchObject') return;
      if (linkReferenced.has(o.name)) return;
      const r = results.find((rr) => rr.name === o.name);
      if (!r || r.disposition !== 'translated' || !r.variable) return;
      // Resolve the world-frame result var: codegen may have remapped the
      // feature's last-call var to its placed copy via `variables` (M8.3).
      const resolved = variables.get(r.variable) ?? r.variable;
      const fp = placementOf(o);
      const fpRot: [number, number, number, number] = [fp.q[0]!, fp.q[1]!, fp.q[2]!, fp.q[3]!];
      const fpPos: [number, number, number] = [fp.p[0]!, fp.p[1]!, fp.p[2]!];
      // P1-C (DFN-8 Clone): an import_brep asset whose .brp header embeds the
      // Document Placement already carries the frame (truth reads `o.Shape`
      // directly — baked); wrapping it again double-applies it. Same rule as
      // the M8.3 `isPrePlaced` guard, applied at the revival boundary too.
      const place =
        !isIdentityPlacement(fp) &&
        !placedByFeaturePlacement.has(resolved) &&
        !worldFramedVars.has(resolved) &&
        !(prePlacedAssets?.has(o.name) ?? false)
          ? { rotation: fpRot, position: fpPos }
          : undefined;
      // truth's drop (`drop_cumulative_part_design`) is PD-gated: only
      // PartDesign features (never the Body) join the drop participants,
      // AND truth only runs it for `not has_container` documents. A pure
      // container turns the drop off, so its PD roots must not be listed as
      // drop participants either (else the kernel would subsume intermediates
      // truth keeps). Non-PD roots compound but neither drop nor subsume —
      // lower() keeps them out of `dropSubsumed`.
      const pd =
        !docHasContainer &&
        o.type.startsWith('PartDesign::') &&
        o.type !== 'PartDesign::Body';
      truthRootRevival.push({ v: resolved, idx, pd, place });
    });
  }
  // G3-2i（2026-12-21，fixtures/library 058）：`docConsumes` 记的是**文档对象名**
  // （如 `Base=Chamfer`），而 M8.3 帧重定向会把该对象的发射变量改写成
  // `<name>__place`（`variables.set(cur, rv)`）。消费关系必须跟随最终变量：
  // 否则被冻结导入的累积 dressup（Chamfer007）不再把参数化的 Chamfer 标成
  // 已消费，两者一起进 compound → 几何翻倍（058 候选 2 solids / 体积 ≈ 2×）。
  for (const c of calls) {
    if (!c.docConsumes || c.docConsumes.length === 0) continue;
    c.docConsumes = [...new Set(c.docConsumes.map((d) => variables.get(d) ?? d))];
  }
  // 分叉弦「整组保留」的草图（markBranchChordsConstruction.kept）：其挤出
  // 产物是共面贴合的多 solid compound，标记 fuseChildren，lower/lowerBody
  // 会在挤出后立即把子 solid union 成单 solid（FC Body AllowMultiSolid=false
  // 语义），避免后续布尔把碎片切散（bench 805633 终态 8 solids）。必须在这
  // 里做——两个分支的 lower/lowerBody 都在此之后才生成 code/files。
  for (const c of calls) {
    if (c.op === 'cad.extrude' && typeof c.inputs[0] === 'string' && keptBranchSketchVars.has(c.inputs[0])) {
      c.fuseChildren = true;
    }
  }
  // 静态终端冻结（L3′）：保留原 call 的 inputs / docConsumes 消费关系，只替换
  // op 与 params —— 否则上游语句会变成未消费 root，重复进入终端 compound。
  if (frozenCallOverrides && frozenCallOverrides.size > 0) {
    for (let i = 0; i < calls.length; i++) {
      const call = calls[i]!;
      const ov = frozenCallOverrides.get(call.out);
      if (!ov) continue;
      calls[i] = {
        ...call,
        op: 'cad.import_brep',
        source: ov.source,
        params: { asset: ov.asset },
        literals: [],
        noPositionalArgs: true, // 保留 inputs 消费关系，但不渲染成位置实参
      };
    }
  }
  const files: GenResult['files'] = [];
  const witnessAliases: GateWitnessAlias[] = [];
  let code: string;
  let rootVar: string | undefined;
  if (bodiesWithGeo.size > 0) {
    // Single-Body docs: the Body module's terminal is named `assembly` (NOT
    // `<Body>_out`) and the aggregate entry imports it directly. This keeps the
    // executed program to ONE terminal — otherwise `Body_out` (a top-level `let`
    // in the Body module) leaks into the aggregate's terminal set alongside the
    // `assembly` alias, so the STEP export + parity merge_parts double-counts the
    // solid (the 922-file solids 1vs2 class). Multi-Body keeps per-Body
    // `<Body>_out` terminals folded by cad.compound (which exports a single
    // assembly STEP, so it is unaffected).
    const singleBody = bodiesWithGeo.size === 1;
    const mainCalls: CadCall[] = [];
    const perBody = new Map<string, CadCall[]>();
    // M10c partition in DEPENDENCY ORDER: `calls` is already topologically
    // sorted, so ONE forward pass assigns each call — to its own source's Body
    // when known (`callBody`), else to the Body its first body-owned input went
    // to. GOTCHA (PadTest V6): the previous implementation re-assigned such
    // calls by APPENDING them to the end of the Body file, which broke
    // dependency order — a Body file ended up referencing a variable declared
    // further down (`let` TDZ ReferenceError at run time: a later chain var used
    // an earlier one).
    // Filtering `calls` in place preserves the topological order.
    const assigned = new Map<string, string>(); // call.out → Body file name
    // chain-head var → terminal alias (and owning Body) — needed DURING
    // routing: a foreign chain head is never in `assigned` (it is a Body's
    // accumulated var, not a call output), so input-body checks must consult
    // this map to detect cross-Body references.
    const headToTerminal = new Map<string, string>();
    const headToBody = new Map<string, string>();
    const terminalToBody = new Map<string, string>();
    for (const b of bodiesWithGeo) {
      const termName = singleBody ? 'assembly' : `${b}_out`;
      headToTerminal.set(chainVar.get(b)!, termName);
      headToBody.set(chainVar.get(b)!, b);
      terminalToBody.set(termName, b);
    }
    // D4a-2 bookkeeping over the full plan: every var's defining call, and
    // which Body consumed it with a real op (NOT a terminal-alias identity).
    // A shape consumed by an op at home is not in that home module's live
    // shapes (A-9) — importing it from a sibling Body fails at run time, so
    // the consumer must re-emit the defining call locally instead.
    const defByOut = new Map<string, CadCall>();
    for (const c of calls) defByOut.set(c.out, c);
    const consumedByOpAt = new Map<string, Set<string>>(); // var → bodies consuming it by op
    // GOTCHA (D4a-3, Precast_Beam): a JsExpr param (`upTo: cad.faceRef(Pad010, 1)`)
    // embeds a VARIABLE REFERENCE as free text — `c.inputs` does not list it, so
    // a consumer that only scans `inputs` misses the dependency and the var is
    // neither imported nor re-emitted (SEC_FREE_IDENT at run time). Scan JsExpr
    // text for identifiers that name a known plan var.
    const knownVars = new Set<string>();
    const addKnown = (v: string | undefined): void => {
      if (v) knownVars.add(v);
    };
    for (const c of calls) {
      addKnown(c.out);
      for (const i of c.inputs) knownVars.add(i);
    }
    const jsExprRefs = (c: CadCall): string[] => {
      const out: string[] = [];
      const scan = (v: unknown): void => {
        if (v === null || v === undefined) return;
        if (typeof v === 'string') return;
        if (Array.isArray(v)) return void v.forEach(scan);
        if (typeof v === 'object') {
          if (isTopoRefExpr(v)) {
            if (knownVars.has(v.baseVar)) out.push(v.baseVar);
            return;
          }
          if (isJsExpr(v)) {
            for (const m of (v.__jsExpr as string).matchAll(/[A-Za-z_$][\w$]*/g)) {
              if (knownVars.has(m[0])) out.push(m[0]);
            }
            return;
          }
          return void Object.values(v as Record<string, unknown>).forEach(scan);
        }
      };
      scan(c.params);
      scan(c.literals);
      return out;
    };
    const inputsOf = (c: CadCall): readonly string[] => {
      const refs: string[] = [...c.inputs, ...jsExprRefs(c)];
      const m = (c.params as { members?: unknown } | undefined)?.members;
      if (Array.isArray(m)) for (const x of m) if (typeof x === 'string') refs.push(x);
      return refs;
    };
    const docGraph = resolveDocumentRoots(doc, nullShapeFiles);
    const mainPending: CadCall[] = [];
    const mainOuts = new Set<string>();
    for (const c of calls) {
      const own = callBody.get(c.out);
      const inputBodies = c.inputs.map((inp) => assigned.get(inp) ?? headToBody.get(inp)).filter((b): b is string => b !== undefined);
      const viaInput = inputBodies[0];
      const b = own !== undefined && bodiesWithGeo.has(own) ? own : viaInput;
      // GOTCHA (test_geomop corpus, 2026-09-20): a call whose own Body
      // differs from an input's Body (Part::Cut with Base in another Body's
      // chain) must NOT be emitted into its own Body file — the input
      // variable lives in ANOTHER module and is not declared there
      // (SEC_FREE_IDENT at check time). Same for inputs that will live in
      // MAIN (loose Part boxes): routing is a forward pass over the
      // topologically sorted calls, so main outputs are already known.
      // NOTE: Body-chain fold calls (union/subtract emitted during folding)
      // are NOT in `results`, so `own` is undefined for them — the main-input
      // check must not depend on `own`.
      //
      // D4a (SEC_FREE_IDENT corpus, 2026-10-02): the "push cross-module to
      // main" rule above ASSUMED main can see every cross-module input. It
      // cannot: an input that is an INTERNAL var of another Body (Body007's
      // `Sketch007`, Body001's `Chamfer`) is neither a terminal nor imported
      // into main, so the call landed in main with a free identifier AND the
      // owning Body (`Body008_out = Revolution001`) referenced a main var it
      // could not see (circular). Fix: a call WITH a known own Body STAYS in
      // that Body even when its inputs come from other modules — the body
      // file gains a named import for each foreign input (see
      // `bodyExtraImports` below). Only calls with NO own Body (loose Part
      // features, fold calls) keep the old "must be visible where they run"
      // rule and go to main when their inputs are not local.
      const foreignInBody = inputBodies.some((ib) => ib !== b);
      // A loose call with no own Body cannot stay anywhere but main; an
      // own'd call stays home and imports what it needs (D4a).
      const mixed = own === undefined && foreignInBody;
      const touchesMain = c.inputs.some((i) => mainOuts.has(i));
      const staysHome = own !== undefined && bodiesWithGeo.has(own) && !touchesMain;
      // A loose call (no own Body) routes into a Body only when it is a
      // Body-chain/helper call: either its source object belongs to that Body
      // (chain folds) or it is a synthetic helper whose `out` differs from its
      // source object (`Loft__sec0`, generated place copies referenced via
      // JsExpr/params). A loose document feature's own result call
      // (out === source, e.g. 电磁线圈 Draft Array / Part::Compound consuming
      // Body001's AdditivePipe) must stay in main — routing it into the Body
      // lets body DCE drop it and the root never reaches the product compound.
      const looseBodyHelper = own === undefined && !c.keepInMain &&
        (memberToBody.get(c.source) === b || c.out !== c.source);
      if (staysHome || (b !== undefined && bodiesWithGeo.has(b) && !mixed && !touchesMain && (own === undefined ? looseBodyHelper : own === b))) {
        // D4a: when a call stays home (own Body), it lands in ITS OWN Body —
        // not in `b`, which is the input's Body. `b` only governs the loose
        // (no-own) path.
        const target = staysHome ? own! : b!;
        if (!perBody.has(target)) perBody.set(target, []);
        perBody.get(target)!.push(c);
        assigned.set(c.out, target);
      } else {
        mainPending.push(c);
        mainOuts.add(c.out);
      }
    }
    // A loose main call consuming a Body CONTAINER (`Fusion.Base=Body`) is
    // wired to the module terminal (`<Body>_out`); a loose call consuming an
    // INTERNAL feature (`Array.Base=AdditivePipe` inside Body001) must keep
    // the internal var (imported by D4a below) so the Body container itself
    // stays an unconsumed product root — truth roots are Body001 + Compound.
    const remapHeadFor = (c: CadCall, ref: string): string => {
      const term = headToTerminal.get(ref);
      if (term === undefined) return ref;
      const refs = docGraph.outgoing.get(c.source);
      for (const b of bodiesWithGeo) {
        if (chainVar.get(b) === ref && refs?.has(b)) return term;
      }
      return ref;
    };
    // P1-6 (2026-12-29): a Body-home call that documents a link to ANOTHER
    // Body container (e.g. Body003's FeatureBase Clone001 with BaseFeature =
    // Body002) must consume that Body's module terminal — the foreign chain
    // head is an internal var that is not exported (A-9), so importing it or
    // re-emitting its defining call breaks (nested Clone inside Body003 used
    // to leak Chamfer001 into Body004). Route every cross-Body chain-head
    // reference to the foreign terminal, same as the mainPending pass below.
    for (const arr of perBody.values()) {
      for (const c of arr) {
        c.inputs = c.inputs.map((i) => remapHeadFor(c, i));
        if (c.docConsumes) c.docConsumes = c.docConsumes.map((d) => remapHeadFor(c, d));
      }
    }
    for (const c of mainPending) {
      // plan §3.1 (S4): 文档级消费边落到发射名——`Fusion.Base=Body` /
      // `Compound.Links=[Body]` 的 docConsumes 仍是原始对象名 `Body`，而 main
      // 里 Body 是模块导入别名 `assembly`/`<Body>_out`（truth InList 消费）。
      // 不映射 ⇒ mainConsumed 认不出消费，Body 终端与消费者一起进 compound（2×）。
      mainCalls.push({
        ...c,
        inputs: c.inputs.map((i) => remapHeadFor(c, i)),
        ...(c.docConsumes
          ? { docConsumes: c.docConsumes.map((d) => remapHeadFor(c, d)) }
          : {}),
      });
    }
    // N9 (2026-12-28): frozen L3′ overrides sever their upstream dependency edges.
    // A call whose output is consumed (transitively) ONLY by frozen override
    // calls is dead: it must neither be emitted in main nor kept alive by
    // module-level DCE as an "external reference" (电磁线圈: frozen root Compound
    // → dead Array compound → 49 dead polar-pattern place copies in Body001,
    // whose eager execution cost >100s per product run).
    const allEmitCandidates: CadCall[] = [...mainCalls];
    for (const arr of perBody.values()) allEmitCandidates.push(...arr);
    const deadBehindFrozen = new Set<CadCall>();
    {
      const consumers = new Map<string, CadCall[]>();
      for (const c of allEmitCandidates) {
        if (c.op === 'identity') continue;
        const refs = new Set<string>(c.inputs);
        const mem = (c.params as { members?: unknown } | undefined)?.members;
        if (Array.isArray(mem)) for (const x of mem) if (typeof x === 'string') refs.add(x);
        for (const r of refs) {
          if (!consumers.has(r)) consumers.set(r, []);
          consumers.get(r)!.push(c);
        }
      }
      for (const c of allEmitCandidates) if (isFrozenOverrideCall(c)) deadBehindFrozen.add(c);
      let changed = true;
      while (changed) {
        changed = false;
        for (const c of allEmitCandidates) {
          if (deadBehindFrozen.has(c) || c.op === 'identity') continue;
          const cons = consumers.get(c.out);
          if (!cons || cons.length === 0) continue; // unconsumed ⇒ root-like, live
          let allDead = true;
          for (const d of cons) if (!deadBehindFrozen.has(d)) { allDead = false; break; }
          if (allDead) { deadBehindFrozen.add(c); changed = true; }
        }
      }
    }
    // D4a-2 scan (after routing): which Body consumed each var with a real op
    // (NOT a terminal-alias identity). A shape consumed by an op at home is
    // not in that home module's live shapes (A-9) — importing it from a
    // sibling Body fails at run time, so the consumer must re-emit the
    // defining call locally instead.
    for (const c of calls) {
      if (c.op === 'identity') continue; // terminal alias — keeps the source live
      const at = assigned.get(c.out) ?? callBody.get(c.out);
      if (at === undefined) continue;
      for (const ref of inputsOf(c)) {
        if (!consumedByOpAt.has(ref)) consumedByOpAt.set(ref, new Set());
        consumedByOpAt.get(ref)!.add(at);
      }
    }
    // P1-E: a var RE-EMITTED into a Body module is that Body's internal
    // implementation detail, not a loose document root — main may still carry
    // the original statement (the Body file clones it because main owns the
    // sketch inputs), but counting both the Body terminal and its clone would
    // double the same solid in the aggregate compound (M9.4 / M-B1: a single
    // chain routed main yet re-emitted home).
    const clonedIntoBodies = new Set<string>();
    // Truth's InList consumption includes links from Body-owned features. A
    // loose main call that some Body module consumes (as op input or
    // docConsumes) is an intermediate, not a product root — otherwise frozen
    // fallback links disappear from main's graph and the intermediate gets
    // compounded a second time (绿松石吊坠案例: candidate 2 solids vs truth 1).
    const bodyConsumed = new Set<string>();
    // Body.Group members consume their document links too, even when DCE
    // removed the member's call from the Body module (a SubShapeBinder in the
    // Body group can reference an external Fillet001; truth InList consumes it).
    for (const obj of doc.objects) {
      const b = memberToBody.get(obj.name);
      if (b === undefined || !bodiesWithGeo.has(b)) continue;
      const refs: string[] = [];
      for (const prop of obj.properties.values()) collectLinkValues(prop, refs);
      for (const ref of refs) if (ref !== obj.name) bodyConsumed.add(ref);
    }
    for (const b of bodiesWithGeo) {
      const bodyCalls = perBody.get(b) ?? [];
      // terminal: alias the chain head so the aggregate entry has a stable,
      // name-independent reference to each Body's result. For a single Body the
      // terminal is named `assembly` (see `singleBody` above) so main imports it
      // directly without spawning a second `<Body>_out` terminal.
      let head = chainVar.get(b)!;
      // H5功放 Body002/Body003：Body.Shape 缓存落后于 Tip（静态 BREP 计数判据），
      // 真值 `Body.Shape` 与链尖系统性偏离 ⇒ 终端直接用 Body 自身缓存资产。
      const staleBodyCalls: CadCall[] = [];
      // 2026-12-23：不把「冻结 Tip 链」替换成 Body 自身缓存 —— 两个 `.brp` 都可能
      // 是陈旧快照，实测 瓶子概念2 / fiml lader 用 Body 缓存反而偏离 truth
      // （0.94 / 0.01）。只有 T4 的严格 stale 判据（Surfaces/Curves 同时更少）
      // 才允许改用 Body 缓存。
      const staleAsset = staleBodyShapes?.get(b);
      if (staleAsset) {
        const staleVar = emitVar(`${b}__cached_shape`);
        const staleCall: CadCall = {
          out: staleVar, op: 'cad.import_brep', source: b, inputs: [],
          params: { asset: staleAsset },
        };
        staleBodyCalls.push(staleCall);
        // `calls` is the certification ledger input (convert.ts L3′ loop);
        // Body-scoped calls must also appear there so the frozen .brp is copied.
        calls.push(staleCall);
        assigned.set(staleVar, b);
        // 被替换掉的旧链头在 home 里不再被任何 op 消费（模块 DCE 会把它剪掉），
        // 但 main 侧的消费者仍可能引用它 —— 登记为「home 已消费」让 main 走
        // A-9 re-emit，而不是发一条指向非 live 形状的 import（三角剑吊坠 /
        // 折刀ID外观设计 的 BINDING_NOT_EXPORTED）。
        if (!consumedByOpAt.has(head)) consumedByOpAt.set(head, new Set());
        consumedByOpAt.get(head)!.add(b);
        head = staleVar;
      }
      const termName = singleBody ? 'assembly' : `${b}_out`;
      // G-bodyplace (2026-12-21, fixtures/library 053/054)：PartDesign::Body
      // 自身的 `Placement` 在文档空间整体变换该 Body 的累积结果（FreeCAD 只在
      // Body 层应用；特征 `.Shape` 是 body-local，不含这一帧）。转换器此前完全
      // 忽略它：053 Body008(Back) Pz=-200 → 候选 solid z[0,900] vs 真值
      // [-200,700]；054 Body125(Chair) P(4200,9000,810)+Rz180 → 候选整体错位，
      // 体积/面积却逐位相同。在终端别名前对链头发一次 `cad.place`（旋转+平移
      // = FreeCAD Placement），聚合入口经 `<Body>_out`/`assembly` 别名拿到已放置
      // 的几何。注意与 M8.3 的特征帧不冲突：那是特征草图帧，这是 Body 帧，两者
      // 叠加才是文档口径。
      const bPl = placements?.get(b);
      let termInput = head;
      const bodyPlaceCalls: CadCall[] = [];
      if (bPl && !isIdentityPlacement(bPl)) {
        const pv = emitVar(`${b}__bodyplace`);
        bodyPlaceCalls.push({
          out: pv, op: 'cad.place', source: b, inputs: [head],
          params: { rotation: [...bPl.q], position: [...bPl.p] },
        });
        termInput = pv;
        // D4a-2（2026-12-23，三角剑吊坠 实证）：Body 级 placement 是在路由扫描
        // 之后合成的，它的输入（链头）没进 consumedByOpAt —— main 侧的消费者
        // 于是误判「该 var 在 home 还 live」而发 `import { Revolution002 }`，
        // 模块实际只导出生效形状（A-9）⇒ BINDING_NOT_EXPORTED 运行期失败。
        // 把这一步静态登记为「home 已被 op 消费」，让 main 侧走 re-emit 分支。
        if (!consumedByOpAt.has(head)) consumedByOpAt.set(head, new Set());
        consumedByOpAt.get(head)!.add(b);
      }
      // 静态终端冻结：覆盖 Body 终端别名时，直接把终端改为 L3′ `cad.import_brep`
      // （保留 inputs 消费关系）。
      const termOverride = frozenCallOverrides?.get(termName);
      const terminalCall: CadCall = termOverride
        ? {
          out: termName, op: 'cad.import_brep', source: termOverride.source,
          inputs: [termInput], params: { asset: termOverride.asset },
          noPositionalArgs: true,
        }
        : { out: termName, op: 'identity', source: b, inputs: [termInput], params: {} };
      if (termOverride) {
        calls.push(terminalCall); // L3′ 认证登记需要该 call 出现在 calls 账本中
      }
      const forcedAliasCalls: CadCall[] = [];
      if (gateWitnessTargets && gateWitnessTargets.size > 0) {
        for (const targetName of gateWitnessTargets) {
          if (memberToBody.get(targetName) !== b) continue;
          const targetRes = results.find(
            (r) => r.name === targetName && r.disposition === 'translated',
          );
          const targetVar = chainHeadAfterObject.get(targetName) ?? targetRes?.variable;
          if (!targetVar) continue;
          // The target must be defined inside this Body's call plan (or be its
          // pre-terminal chain head); otherwise an alias would reference an
          // unknown identifier.
          if (!bodyCalls.some((c) => c.out === targetVar)
            && !staleBodyCalls.some((c) => c.out === targetVar)
            && !bodyPlaceCalls.some((c) => c.out === targetVar)
            && targetVar !== termInput) continue;
          const alias = emitVar(`gate_witness_${targetName}`);
          forcedAliasCalls.push({
            out: alias, op: 'identity', source: targetName, inputs: [targetVar], params: {},
          });
          witnessAliases.push({
            targetName, module: `model/${b}.faijs`, alias, variable: targetVar,
          });
        }
      }
      const withTerminal = [
        ...bodyCalls,
        ...staleBodyCalls,
        ...bodyPlaceCalls,
        ...forcedAliasCalls,
        terminalCall,
      ];
      {
        // qq 2026-12-22: static dead-call elimination inside a Body module.
        // A frozen-shape fallback later in the chain severs its upstream
        // inputs; those old chain statements are never consumed by the
        // Body terminal. Eager execution still ran them (e.g. 改锥一字's dead
        // boolean on a 6-copy pattern / 电磁线圈's unused 50-copy pattern)
        // and the WASM kernel hung on unrelated dead geometry. Keep only
        // statements reachable from the module terminal, plus vars referenced
        // by other modules (cross-Body/main consumers).
        const byOut = new Map<string, CadCall>();
        for (const c of withTerminal) byOut.set(c.out, c);
        const externalRefs = new Set<string>();
        for (const c of allEmitCandidates) {
          if (deadBehindFrozen.has(c)) continue;
          const owner = assigned.get(c.out) ?? (mainOuts.has(c.out) ? 'main' : undefined);
          if (owner === undefined || owner === b) continue;
          for (const ref of inputsOf(c)) {
            const mapped = headToTerminal.get(ref) ?? ref;
            if (assigned.get(mapped) === b) externalRefs.add(mapped);
          }
        }
        const forcedAliasNames = forcedAliasCalls.map((c) => c.out);
        const keep = new Set<string>([termName, ...forcedAliasNames]);
        const queue: string[] = [termName, ...forcedAliasNames];
        while (queue.length > 0) {
          const out = queue.pop()!;
          if (externalRefs.has(out)) keep.add(out);
          const c = byOut.get(out);
          if (!c) continue;
          if (isFrozenOverrideCall(c)) continue; // N9: frozen L3′ override severs upstream inputs
          for (const ref of inputsOf(c)) {
            if (!keep.has(ref)) {
              keep.add(ref);
              queue.push(ref);
            }
          }
        }
        for (const ref of externalRefs) {
          if (keep.has(ref)) continue;
          keep.add(ref);
          queue.push(ref);
        }
        while (queue.length > 0) {
          const out = queue.pop()!;
          const c = byOut.get(out);
          if (!c) continue;
          if (isFrozenOverrideCall(c)) continue;
          for (const ref of inputsOf(c)) {
            if (!keep.has(ref)) {
              keep.add(ref);
              queue.push(ref);
            }
          }
        }
        const pruned = withTerminal.filter((c) => keep.has(c.out));
        withTerminal.length = 0;
        withTerminal.push(...pruned);
      }
      // D4a/D4a-2 (SEC_FREE_IDENT corpus, 2026-10-02): this Body's calls may
      // consume a var that lives in ANOTHER Body module. D4a bound those with
      // a named import — but A-9 says a shape consumed INSIDE its owning
      // module by a real op is NOT in that module's live shapes ("Sketch007"
      // is not exported by module ...), so the import only clears the parser
      // and still fails at run time. D4a-2: for such vars the consumer
      // RE-EMITS the defining call locally (same var name — each module is
      // its own scope); only genuinely-live foreign vars (terminals, chain
      // heads, vars no op consumed at home) keep the plain-import path.
      const bodyImports = new Map<string, Set<string>>(); // owner body → names
      const reemit = new Map<string, CadCall>(); // var → defining call to clone locally
      const localNames = new Set(withTerminal.map((c) => c.out));
      const queue: string[] = [];
      for (const c of withTerminal) {
        // 冻结覆盖 call 不渲染 inputs；别让 D4a-2 的 re-emit/import 扫描
        // 把它的原始上游（如 LJJM 的 Pad003/ScrewDie）重新拖回模块。
        if (!isFrozenOverrideCall(c)) queue.push(...inputsOf(c));
      }
      const visited = new Set<string>();
      while (queue.length > 0) {
        const ref = queue.pop()!;
        if (visited.has(ref)) continue;
        visited.add(ref);
        // D4a-3: `assigned` only holds Body-routed outs — a var routed to MAIN
        // (mainPending) has no entry, yet Body-side calls can reference it
        // (Precast_Beam's Body011 consumes main's `Pad010`). Treat main as a
        // pseudo-owner here. Main vars are ALWAYS re-emitted rather than
        // imported: a Body→main import would close a cycle (main imports the
        // Body's terminal), which module-registry does not support.
        const ob = assigned.get(ref) ?? (mainOuts.has(ref) ? 'main' : terminalToBody.get(ref));
        if (ob === undefined || ob === b) continue;
        if (ob !== 'main' && !consumedByOpAt.get(ref)?.has(ob)) continue; // live shape at home → importable
        const def = defByOut.get(ref);
        if (!def || localNames.has(ref)) continue;
        reemit.set(ref, def);
        localNames.add(ref);
        clonedIntoBodies.add(ref);
        // transitive: the clone's inputs may be foreign-consumed too；冻结覆盖
        // call 的原始 inputs 不渲染，不能借 re-emit 重新拖回上游语句。
        if (!isFrozenOverrideCall(def)) queue.push(...inputsOf(def));
      }
      for (const c of withTerminal) {
        if (isFrozenOverrideCall(c)) continue;
        for (const ref of inputsOf(c)) {
          if (reemit.has(ref)) continue; // satisfied by the local re-emit
          const ob = assigned.get(ref) ?? terminalToBody.get(ref);
          if (ob !== undefined && ob !== b) {
            if (!bodyImports.has(ob)) bodyImports.set(ob, new Set());
            bodyImports.get(ob)!.add(ref);
          }
        }
      }
      // Interleave each re-emit before its first local consumer (let TDZ);
      // clones appear in `calls` topo order relative to each other.
      const finalCalls: CadCall[] = [];
      const emitted = new Set<string>();
      const ensureReemits = (refs: readonly string[]): void => {
        for (const ref of refs) {
          if (emitted.has(ref)) continue;
          const def = reemit.get(ref);
          if (!def) continue;
          if (!isFrozenOverrideCall(def)) ensureReemits(inputsOf(def));
          emitted.add(ref);
          finalCalls.push(def);
        }
      };
      for (const c of withTerminal) {
        if (!isFrozenOverrideCall(c)) ensureReemits(inputsOf(c));
        finalCalls.push(c);
      }
      for (const c of finalCalls) {
        for (const ref of inputsOf(c)) bodyConsumed.add(ref);
        for (const d of c.docConsumes ?? []) bodyConsumed.add(d);
      }
      files.push({
        path: `model/${b}.faijs`,
        code: lowerBody(
          finalCalls,
          `${baseName}/${b}`,
          b,
          params,
          [...bodyImports].flatMap(([owner, vars]) => [...vars].map((v) => ({ v, owner }))),
        ),
        body: b,
      });
    }
    // main.faijs: aggregate the per-Body terminals via cad.compound. M10c:
    // cross-file references close through the standard relative-import
    // contract (module-registry D6) — each Body module's terminal alias
    // `<Body>_out` is its live shape, so a named import binds it.
    const lines: string[] = [];
    lines.push(`// Generated by faijs FCStd port — ${baseName} (aggregate entry)`);
    lines.push(`// Units: mm (faijs contract; FCStd internal units are mm)`);
    // The per-Body terminal imports are emitted BELOW, after `finalMain` and the
    // main root sweep are known: P1-E needs to know whether a loose main root
    // joins the product before it can decide between a direct `assembly` import
    // and an aliased one (`body_assembly`, so the aggregate compound can own
    // the unqualified `assembly` name).
    // D4a (SEC_FREE_IDENT): a call routed to MAIN may consume an input that is
    // an INTERNAL variable of another Body module (e.g. `Chamfer` defined in
    // Body001, `Sketch007` in Body007) rather than that Body's terminal. The
    // routing (`mixed`: own Body ≠ input Body) moves the call to main, but main
    // is only wired to each Body's terminal alias — so the internal var was
    // emitted as a bare identifier with no declaration/import → the parser
    // killed the file (SEC_FREE_IDENT) or the ESM import was missing.
    // Fix: for every main call input that `assigned` to a Body, add a named
    // import from that Body module. The var IS a top-level `let` there, so a
    // named import binds it (module-registry D6 same contract as the terminal).
    // Only identifiers actually referenced by mainCalls are imported, and the
    // terminal names already imported above are skipped (no duplicate binding).
    //
    // N-2 (2026-10-14, Hirth-joint-generator.FCStd — the corpus's ONLY
    // SEC_FREE_IDENT): this collection scanned `c.inputs` + `params.members`
    // only, but `cad.loft` passes its sections as a JsExpr ARRAY LITERAL
    // (`cad.loft([Sketch003, DatumPoint__place])`, `inputs: []`) — every
    // section reference was invisible here, so main emitted a bare identifier
    // and the parser killed the file (`unknown identifier "Loft__sec0"`). The
    // Body side fixed exactly this class in D4a-3 via `inputsOf` (inputs +
    // JsExpr identifier scan + members); main now uses the same helper.
    //
    // A-9 (module-registry live-shapes): a var CONSUMED BY AN OP inside its
    // owning Body module is NOT in that module's liveShapes, so importing it
    // fails BINDING_NOT_EXPORTED at run time — the Body-side D4a-2 re-emit
    // rule. Mirror it for main: such refs are RE-EMITTED locally (transitively,
    // before their first consumer); only vars that are live at home keep the
    // plain-import path. Unlike the Body-side import loop (which iterates
    // `withTerminal` only and can miss a clone's own foreign input), imports
    // here are collected over the FINAL statement list, re-emits included.
    const mainRefs = new Set<string>();
    for (const c of mainCalls) for (const ref of inputsOf(c)) mainRefs.add(ref);
    const mainReemit = new Map<string, CadCall>(); // var → defining call cloned into main
    const mainLocalNames = new Set(mainCalls.map((c) => c.out));
    {
      const queue = [...mainRefs];
      const seen = new Set<string>();
      while (queue.length > 0) {
        const ref = queue.pop()!;
        if (seen.has(ref)) continue;
        seen.add(ref);
        const ob = assigned.get(ref);
        // Unrouted refs are main-local vars or chain heads (already remapped to
        // terminal names in `inputs` by the mainPending pass) — nothing to bind.
        if (ob === undefined) continue;
        // Live at home → a named import binds it (D4a).
        if (!consumedByOpAt.get(ref)?.has(ob)) continue;
        const def = defByOut.get(ref);
        if (!def || mainLocalNames.has(ref)) continue;
        // Clone (never mutate the Body-side call object); remap chain-head
        // inputs to the terminal alias so the clone binds main's imports.
        mainReemit.set(ref, { ...def, inputs: def.inputs.map((i) => headToTerminal.get(i) ?? i) });
        mainLocalNames.add(ref);
        queue.push(...inputsOf(def)); // transitive: the clone's own refs may need the same treatment
      }
    }
    // Interleave each re-emit before its first local consumer (let TDZ).
    const finalMain: CadCall[] = [];
    {
      const emitted = new Set<string>();
      const ensureReemits = (refs: readonly string[]): void => {
        for (const ref of refs) {
          if (emitted.has(ref)) continue;
          const def = mainReemit.get(ref);
          if (!def) continue;
          ensureReemits(inputsOf(def));
          emitted.add(ref);
          finalMain.push(def);
        }
      };
      for (const c of mainCalls) {
        ensureReemits(inputsOf(c));
        finalMain.push(c);
      }
    }
    // 多 Body 文档的可见 DocumentObjectGroup（2026-12-22，Gear Box 空 main 回归）：
    // 2ee2bcc 确立「FreeCAD 1.1 组的运行时 Shape = 可见成员 compound」，因此
    // 可见组消费其成员（含 Body）、自身成为 root。单文件分支
    // （bodiesWithGeo.size === 0）已发射 G-group compound；多 Body 路径此前遗漏，
    // 导致 Gear Box 的 Parts 组消费掉全部 60 个 Body 后 main 零语句
    // （cliRun: No statements to export）。
    // 静态判定：仅对「自身是 root + 有可见成员 + 可见成员均可映射到 Body 终端或
    // main 本地变量」的组发射 compound，并把 Group 全部成员记入 docConsumes；
    // 判不了的组不发射（由下方 productMembers 空守卫显式判 gap，不静默产空 main）。
    for (const g of doc.objects) {
      if (g.type !== 'App::DocumentObjectGroup') continue;
      if (docGraph.consumed.has(g.name)) continue;
      const memberNames = groupMemberNames(g);
      if (memberNames.length === 0) continue;
      const visibleNames = memberNames.filter((m) => {
        const mo = byName.get(m);
        return mo !== undefined && isObjectVisible(mo);
      });
      if (visibleNames.length === 0) continue;
      const solidMembers = visibleNames.filter(
        (m) => byName.get(m)?.type !== 'Sketcher::SketchObject',
      );
      const effectiveMembers =
        solidMembers.length > 0 && solidMembers.length < visibleNames.length
          ? solidMembers
          : visibleNames;
      const memberVars: string[] = [];
      let allResolved = true;
      for (const m of effectiveMembers) {
        if (bodiesWithGeo.has(m)) {
          memberVars.push(singleBody ? 'assembly' : `${m}_out`);
        } else {
          const existing = finalMain.find((c) => c.source === m);
          if (!existing) { allResolved = false; break; }
          memberVars.push(existing.out);
        }
      }
      if (!allResolved) continue;
      finalMain.push({
        out: emitVar(g.name), op: 'cad.compound', source: g.name,
        inputs: [], docConsumes: [...memberNames],
        cloneMembers: true, params: { members: memberVars },
      });
    }
    // 容器 / App::Link 递归建模（055 Digital_caliper，2026-12-23）。
    //
    // 上面的 G-group 循环只处理「可见成员全部能静态映射到 Body 终端或 main 本地
    // 变量」的 DocumentObjectGroup。真实装配文档还有三类结构没建模，父容器的成员
    // 解析因此断裂、整支几何静默消失（055 实测：真值 37 solids / 47747.394 mm³，
    // 候选只剩 7 个 Body 终端，少 30 solids / ~33146 mm³）：
    //   ① 纯容器 App::Part / PartGroup / LinkGroup —— truth 不作为根、也不消费
    //      成员（PURE_CONTAINER_TYPES），但它常是某个 root 组的成员，必须显式
    //      重建；App::Part 的运行时 Shape = 成员 compound 后整体施加自身
    //      Placement（实测 Part001 = Ry(180°)+base(45.3,-7.6,7.3)，
    //      Part002 = base(-69,0,0)）；
    //   ② 嵌套组（Group001 → Group002 / Group003 / Part001）；
    //   ③ App::Link —— LinkedObject × LinkPlacement × ElementList 逐元件放置
    //      （Link 的两个元件 = Body009 平移两份；Link001 无元件 =
    //      Screw ∘ LinkPlacement；元件自己的 LinkedObject 可以与 Link 的不同）。
    //
    // 语义全部按 scripts/fcstd-truth-worker.py 校准：DocumentObjectGroup 消费其
    // 成员（docConsumes + memberConsumes=true）；纯容器不消费
    // （memberConsumes=false，见 CadCall 注释——否则 Part001 会把 Body010..013
    // 从 activeBodyTerms 里误删，真值 10 roots 变 6）；App::Link 消费其目标与
    // 元件（InList）。判不了的结构（循环引用、外部文件 XLink、未知类型成员）
    // ⇒ 抛显式错误（KNOWN-GAP），绝不静默丢组。
    {
      const CONTAINER_LIKE = new Set([
        'App::DocumentObjectGroup', 'App::Part', 'App::PartGroup', 'App::LinkGroup',
        'PartDesign::Body', 'App::Link',
      ]);
      const objResolved = new Map<string, string>();
      const objVisiting = new Set<string>();
      /** 运行期本就无 Shape 的容器（空组 / 全隐藏 / 无可读 Shape 成员）：truth
       * 既不把它当根也不消费成员 —— 父容器同样跳过它，不算缺口。 */
      const skippedObjs = new Set<string>();
      const whyLog: string[] = [];
      const placeArgs = (pl: Placement) => ({ rotation: [...pl.q], position: [...pl.p] });
      /** 恒等 placement（元件共轭变换的缺省 P_target）。 */
      const IDENTITY_PLACEMENT: Placement = { p: [0, 0, 0], q: [0, 0, 0, 1] };
      /** 容器成员的 Shape 载体判定：有 Shape 属性，或本身就是容器/Link/Body
       * （后者在 XML 里没有 Shape 属性，但运行期 Shape = 子形状复合体）。 */
      const carriesRuntimeShape = (m: string): boolean => {
        const mo = byName.get(m);
        if (mo === undefined) return false;
        return mo.properties.has('Shape') || CONTAINER_LIKE.has(mo.type);
      };
      const markTranslated = (obj: FcstdObject, calls: CadCall[]): void => {
        const r = results.find((rr) => rr.name === obj.name);
        if (r !== undefined) {
          r.disposition = 'translated';
          r.variable = calls[calls.length - 1]!.out;
          r.calls = calls;
          r.reason = 'container-modeled';
        }
      };
      function resolveContainerVar(obj: FcstdObject): string | undefined {
        const memberNames = groupMemberNames(obj);
        if (memberNames.length === 0) { skippedObjs.add(obj.name); return undefined; }
        const visibleNames = memberNames.filter((m) => {
          const mo = byName.get(m);
          return mo !== undefined && isObjectVisible(mo);
        });
        if (visibleNames.length === 0) { skippedObjs.add(obj.name); return undefined; }
        const shaped = visibleNames.filter(carriesRuntimeShape);
        const carriers = shaped.length > 0 ? shaped : visibleNames;
        const solidMembers = carriers.filter((m) => byName.get(m)?.type !== 'Sketcher::SketchObject');
        const effective =
          solidMembers.length > 0 && solidMembers.length < carriers.length ? solidMembers : carriers;
        const memberVars: string[] = [];
        for (const m of effective) {
          const v = resolveObjVar(m);
          if (v === undefined) {
            if (skippedObjs.has(m)) continue;
            whyLog.push(`${obj.name}: 成员 ${m} 不可解析`);
            return undefined;
          }
          memberVars.push(v);
        }
        if (memberVars.length === 0) { skippedObjs.add(obj.name); return undefined; }
        const isDocGroup = obj.type === 'App::DocumentObjectGroup';
        const out = emitVar(obj.name);
        const calls: CadCall[] = [{
          out, op: 'cad.compound', source: obj.name, inputs: [],
          docConsumes: isDocGroup ? [...memberNames] : [],
          cloneMembers: true,
          memberConsumes: isDocGroup,
          params: { members: memberVars },
        }];
        let v = out;
        if (obj.type === 'App::Part') {
          const pl = placementOf(obj);
          if (!isIdentityPlacement(pl)) {
            const pv = emitVar(`${obj.name}__part`);
            calls.push({
              out: pv, op: 'cad.place', source: obj.name, inputs: [out],
              params: placeArgs(pl),
            });
            v = pv;
          }
        }
        finalMain.push(...calls);
        markTranslated(obj, calls);
        return v;
      }
      function resolveLinkVar(obj: FcstdObject): string | undefined {
        const linkPl = placementOfProp(
          obj.properties.get('LinkPlacement') ?? obj.properties.get('Placement'),
        );
        const scaleEl = obj.properties.get('Scale')?.children[0];
        const scale = scaleEl?.attributes.value !== undefined ? Number(scaleEl.attributes.value) : 1;
        if (Number.isFinite(scale) && Math.abs(scale - 1) > 1e-9) {
          whyLog.push(`${obj.name}: Link Scale=${scale} 未建模`);
          return undefined;
        }
        // LinkTransform 的精确语义（FreeCAD App::Link；2026-12-25 受控实验 +
        // Gear Box 60 个 Link 逐件校准）：
        //   LT=false：Link.Shape = Link.Placement ∘ **目标局部形状**
        //     （目标的 Placement 被移除，不再施加；LinkPlacement 被忽略）；
        //   LT=true ：Link.Shape = Link.Placement ∘ 目标全局形状。
        // 旧实现漏掉 LT=false 时「目标自身 Placement 的逆变换」，且恒等
        // LinkPlacement 直接别名目标、零语句，导致 Gear Box 60 个顶层 Link
        // root 全部静默消失（候选 solids 60 vs 真值 120）。
        // 有元件列表（ElementList）时按同一 LT 语义逐元件建模：LT=true 用
        // P_target ∘ P_el 共轭（055），LT=false 忽略目标 Placement（036）。
        const linkTransformFalse =
          obj.properties.get('LinkTransform')?.children[0]?.attributes.value === 'false';
        const linkedNames: string[] = [];
        const lo = obj.properties.get('LinkedObject');
        if (lo) collectLinkValues(lo, linkedNames);
        if (linkedNames.length === 0) {
          whyLog.push(`${obj.name}: 无 LinkedObject`);
          return undefined;
        }
        const targetName = linkedNames[0]!;
        const elNames: string[] = [];
        const el = obj.properties.get('ElementList');
        if (el) collectLinkValues(el, elNames);
        const calls: CadCall[] = [];
        const placeOnce = (target: string, pl: Placement, tag: string): string => {
          if (isIdentityPlacement(pl)) return target;
          const pv = emitVar(`${obj.name}__${tag}`);
          calls.push({
            out: pv, op: 'cad.place', source: obj.name, inputs: [target],
            params: placeArgs(pl),
          });
          return pv;
        };
        if (elNames.length === 0) {
          const tv = resolveObjVar(targetName);
          if (tv === undefined) {
            whyLog.push(`${obj.name}: 目标 ${targetName} 不可解析`);
            return undefined;
          }
          // LT=false 必须先剥掉目标自身的 Placement（真值链接形状 = 目标局部
          // 形状再施加 Link.Placement）；见上方 LinkTransform 语义注释。
          // 两个 place 合成为一次变换：同一刚体变换连续施加两次会让 BSpline
          // 控制域包围盒（optimalBoundingBox）与单次施加产生可观测差异
          // （library2/017 Group003 bbox-x 相对差 2.6e-3，几何体积/面积/顶点
          // 完全一致）。合成后的变换在数学上等价于 ownPl ∘ inv(P_target)。
          let v: string;
          if (linkTransformFalse) {
            const tObj = byName.get(targetName);
            const inv = tObj ? invertPlacement(placementOf(tObj)) : IDENTITY_PLACEMENT;
            const ownPl = placementOfProp(obj.properties.get('Placement'));
            v = placeOnce(tv, composePlacement(ownPl, inv), 'link');
          } else {
            v = placeOnce(tv, linkPl, 'link');
          }
          // Link 净变换恒等（LT=false + 目标无 Placement + Link.Placement
          // 恒等）：Link.Shape 与目标局部形状逐位相同。但 Link 仍是独立
          // 文档对象，容器 compound 按 TShape 去重会把「与 Parts 成员共享
          // 同一 TShape」的链接材料静默吞掉（Gear Box `______45_5_2_1`：
          // 真值 120 solids，候选 119）。零语句还会让 G-group 循环因
          // `finalMain` 无 source 记录而整组放弃发射。故 materialize 一份
          // 独立 clone，既补回出现次数，也让 group 成员静态可解析。
          if (calls.length === 0) {
            const cv = emitVar(`${obj.name}__clone`);
            calls.push({ out: cv, op: 'cad.clone', source: obj.name, inputs: [v], params: {} });
            v = cv;
          }
          finalMain.push(...calls);
          if (calls.length > 0) markTranslated(obj, calls);
          return v;
        }
        const elemVars: string[] = [];
        for (let i = 0; i < elNames.length; i++) {
          const en = elNames[i]!;
          const eo = byName.get(en);
          if (eo === undefined) {
            whyLog.push(`${obj.name}: 元件 ${en} 不存在`);
            return undefined;
          }
          const elLinked: string[] = [];
          const elo = eo.properties.get('LinkedObject');
          if (elo) collectLinkValues(elo, elLinked);
          const elTargetName = elLinked[0] ?? targetName;
          const tv = resolveObjVar(elTargetName);
          if (tv === undefined) {
            whyLog.push(`${obj.name}: 元件目标 ${elTargetName} 不可解析`);
            return undefined;
          }
          // FreeCAD 语义（055 Digital_caliper 实测校准）：元件 Placement 定义在
          // **被链对象的局部坐标系**里，元件世界位姿 = P_target ∘ P_el。而 tv
          // 已是「含 P_target 的全局几何」（资产/体终端按全局口径发射），因此
          // 需要施加共轭变换 T = P_target ∘ P_el ∘ P_target⁻¹：
          //   T ∘ G = (P_target ∘ P_el ∘ P_target⁻¹) ∘ (P_target ∘ L)
          //         = P_target ∘ P_el ∘ L = 元件真实全局形状。
          // 旧实现直接对全局资产施加 P_el，漏掉 P_target 的旋转部分——当被链
          // 对象自身带旋转时整圈元件错位（055：Screw002 Rx(±90°) 的三个 Link
          // 元件 x/z 互换、Body009 系出 y 向 bbox 偏差）。
          const elTargetObj = byName.get(elTargetName);
          const pTarget = elTargetObj ? placementOf(elTargetObj) : IDENTITY_PLACEMENT;
          const pEl = placementOf(eo);
          let v: string;
          if (linkTransformFalse) {
            // LT=false 元件语义（036 Fasteners 实测）：链接忽略被链对象自身的
            // Placement，元件世界形状 = P_Link.Placement ∘ P_element ∘ 目标局部形状。
            // 036 校准：Screw 自带 Placement=(12.4,12.4,2) 被剥掉后，三个元件落
            // (12.4,-12.4,2) / (-12.4,12.4,2) / (-12.4,-12.4,2)，与直接成员
            // Screw(12.4,12.4,2) 恰好合成 ±12.4 四角阵列（含真实 Screw 共 4 颗）。
            const invT = invertPlacement(pTarget);
            v = placeOnce(tv, invT, `elu${i}`);
            v = placeOnce(v, pEl, `elp${i}`);
            v = placeOnce(v, placementOfProp(obj.properties.get('Placement')), `elk${i}`);
          } else {
            // FreeCAD 语义（055 Digital_caliper 实测校准）：元件 Placement 定义在
            // **被链对象的局部坐标系**里，元件世界位姿 = P_target ∘ P_el。而 tv
            // 已是「含 P_target 的全局几何」（资产/体终端按全局口径发射），因此
            // 需要施加共轭变换 T = P_target ∘ P_el ∘ P_target⁻¹：
            //   T ∘ G = (P_target ∘ P_el ∘ P_target⁻¹) ∘ (P_target ∘ L)
            //         = P_target ∘ P_el ∘ L = 元件真实全局形状。
            // 旧实现直接对全局资产施加 P_el，漏掉 P_target 的旋转部分——当被链
            // 对象自身带旋转时整圈元件错位（055：Screw002 Rx(±90°) 的三个 Link
            // 元件 x/z 互换、Body009 系出 y 向 bbox 偏差）。
            const relEl = composePlacement(
              composePlacement(pTarget, pEl),
              invertPlacement(pTarget),
            );
            v = placeOnce(tv, relEl, `el${i}`);
            v = placeOnce(v, linkPl, `lk${i}`);
          }
          elemVars.push(v);
        }
        const out = emitVar(obj.name);
        calls.push({
          out, op: 'cad.compound', source: obj.name, inputs: [],
          docConsumes: [...new Set([targetName, ...elNames])],
          cloneMembers: true, params: { members: elemVars },
        });
        finalMain.push(...calls);
        markTranslated(obj, calls);
        return out;
      }
      function resolveObjVar(name: string): string | undefined {
        const hit = objResolved.get(name);
        if (hit !== undefined) return hit;
        if (objVisiting.has(name)) {
          whyLog.push(`${name}: 容器循环引用`);
          return undefined;
        }
        const obj = byName.get(name);
        if (obj === undefined) {
          whyLog.push(`${name}: 对象不存在`);
          return undefined;
        }
        if (bodiesWithGeo.has(name)) {
          const t = singleBody ? 'assembly' : `${name}_out`;
          objResolved.set(name, t);
          return t;
        }
        // 036（Encoder_1 引用 Part__Feature003）：必须先取翻译台账的最终变量。
        // 台账 `variable` 是 verdict.calls 的**末条** out（pocket-prism 链 = 实体
        // 名）；而 finalMain.find 命中首条 source 记录，对多调用链会拿到中间量
        // （`…__cap` 草图面）。旧顺序使 Encoder_1 成员退化为面、丢失 913.16 实体。
        const r0 = results.find((rr) => rr.name === name);
        if (r0 !== undefined && r0.disposition === 'translated' && r0.variable !== undefined) {
          const v = variables.get(r0.variable) ?? r0.variable;
          objResolved.set(name, v);
          return v;
        }
        const already = finalMain.find((c) => c.source === name);
        if (already !== undefined) {
          objResolved.set(name, already.out);
          return already.out;
        }
        if (!CONTAINER_LIKE.has(obj.type)) {
          whyLog.push(`${name} (${obj.type}): 非容器且无已发射变量`);
          return undefined;
        }
        if (obj.type === 'PartDesign::Body') {
          whyLog.push(`${name}: Body 无几何链（bodiesWithGeo 未收录）`);
          return undefined;
        }
        objVisiting.add(name);
        const v = obj.type === 'App::Link' ? resolveLinkVar(obj) : resolveContainerVar(obj);
        objVisiting.delete(name);
        if (v !== undefined) objResolved.set(name, v);
        return v;
      }
      // 驱动：只从文档层 root 集合出发（沿成员关系递归拉入嵌套容器/Link）。
      // 已被上方 G-group 循环发射过的组在 resolveObjVar 里命中 finalMain，复用。
      for (const rootName of docGraph.roots) {
        const obj = byName.get(rootName);
        if (obj === undefined || !CONTAINER_LIKE.has(obj.type)) continue;
        if (objResolved.has(rootName)) continue;
        if (finalMain.some((c) => c.source === rootName)) continue;
        const v = resolveObjVar(rootName);
        if (v === undefined && !skippedObjs.has(rootName)) {
          throw new Error(
            `container-unresolved: ${rootName} (${obj.type}) — ${whyLog.join('; ') || '原因未知'}`,
          );
        }
      }
    }
    // P1-E (2026-12-20, parametric_axial_bearing): the aggregate used to fold
    // ONLY the Body terminals into `members`. Every unconsumed LOOSE main call
    // stayed a bare trailing statement, so the executed program exposed several
    // terminals and the STEP export kept just the last one (`Clone001`, 417.83
    // of truth's 929.85 / 17 solids). Sweep main with lower()'s root rule — op
    // inputs plus bookkeeping `docConsumes` (LinkSub edges now flow there too),
    // profile carriers excluded — then compound
    // the surviving roots together with the (unconsumed) Body terminals.
    const mainConsumed = new Set<string>();
    for (const c of finalMain) {
      const members = Array.isArray((c.params as { members?: unknown } | undefined)?.members)
        ? new Set(
            ((c.params as { members: unknown[] }).members).filter(
              (x): x is string => typeof x === 'string',
            ),
          )
        : undefined;
      for (const ref of inputsOf(c)) {
        // 纯容器（memberConsumes=false）的成员不是消费边：truth 的
        // PURE_CONTAINER_TYPES 不消费子对象，容器成员的 root 资格必须保留。
        if (c.memberConsumes === false && members?.has(ref) === true) continue;
        mainConsumed.add(ref);
      }
      for (const d of c.docConsumes ?? []) mainConsumed.add(d);
    }
    // 036：嵌套纯容器放置变量（EE_SX1105__part 等）被父 compound 以 clone
    // 引用时已计入产品，不能再作为顶层 root 重复出现（truth 只经 Group005 计
    // 一次）。仅压纯容器源，独立顶层容器不变。
    const mainCloneMemberRefs = new Set<string>();
    for (const c of finalMain) {
      const members = (c.params as { members?: unknown } | undefined)?.members;
      if (Array.isArray(members)) for (const m of members) if (typeof m === 'string') mainCloneMemberRefs.add(m);
    }
    const isMainRoot = (c: CadCall): boolean => {
      if (PROFILE_OPS.has(c.op)) return false;
      // G1-open fallback：开口导线是 path carrier，不是产品 root（未被消费时）。
      if (c.profileOnly) return false;
      // Re-emitted into a Body module = that Body's internal chain, already
      // represented by the terminal import; never a second aggregate member.
      if (clonedIntoBodies.has(c.out)) return false;
      // Consumed by a Body feature (op input or document link) = intermediate,
      // exactly like truth's InList consumption.
      if (bodyConsumed.has(c.out)) return false;
      // A feature inside a PartDesign::Body is consumed by the Body as a whole
      // (truth pick_roots: Body.OutList marks all Group features consumed),
      // even when DCE pruned its call from the Body module after a frozen
      // terminal fallback.
      const ownerBody = memberToBody.get(c.source);
      if (ownerBody !== undefined && bodiesWithGeo.has(ownerBody)) return false;
      // plan §3.1 (S4): 文档对象被其他对象通过任意属性链接引用 ⇒ 中间量。
      // source 是原始文档对象名（c.out 是发射变量名，两者可能不同）。
      if (docGraph.consumed.has(c.source)) return false;
      if (
        mainCloneMemberRefs.has(c.out) &&
        PURE_CONTAINER_TYPES.has(byName.get(c.source)?.type ?? '')
      ) {
        return false;
      }
      // D-1 修正（2026-12-21，033.FCStd 实证）：真值 pick_roots 的消费判据是
      // 「任何带 Shape 的 InList 成员」——Part::Mirroring.Source 与 Draft
      // _Clone.Objects 都是这样的成员，故镜像/克隆的**源**恒被消费、永不为
      // root；且 docConsumes 已并入 mainConsumed，文档链接消费者同样隐藏其目标。
      return !mainConsumed.has(c.out);
    };
    const mainRoots = finalMain.filter(isMainRoot).map((c) => c.out);
    // A Body terminal referenced by a loose root (a Part::Cut whose Tool is the
    // Body container) is CONSUMED, exactly like truth's InList rule — keep it
    // out of the product members or the compound double-counts the Body solid.
    // 镜像/克隆源同理（D-1 修正）：被引用即消费，不再额外保留。
    // plan §3.1 (S4)：Body 被任何文档对象引用（`Fusion.Base=Body`、跨 Body
    // Clone/BaseFeature 链的 BaseFeature=Body…）⇒ 该 Body 终端不进 product。
    const activeBodyTerms = [...bodiesWithGeo]
      .filter((b) => {
        const term = singleBody ? 'assembly' : `${b}_out`;
        return !mainConsumed.has(term) && !docGraph.consumed.has(b);
      })
      .map((b) => (singleBody ? 'assembly' : `${b}_out`));
    const productMembers = [...activeBodyTerms, ...mainRoots];
    // 聚合层 DCE（2026-12-23，sweep扫描 实证）：只有能到达 product 成员的语句
    // 才允许留在 main。被 Body 特征消费掉的松散对象（投影线 Projection_Object、
    // Binder 支撑面…）在 docGraph 里已判 `consumed`、不当 root，但旧实现仍把它
    // 作为语句发射 —— 运行期它就是一个**独立存活终端**，cliRun 导出时选中它、
    // 把真正的 assembly 当多余终端忽略（sweep扫描 候选只有 2 条边、0 solid）。
    // 静态判定：从 productMembers 沿 op 输入 / 渲染引用反向可达的调用集，其余
    // 一律不发射（它们对 product 无几何贡献，且不应成为终端）。
    const aggregateReachable = new Set<string>();
    const markReachable = (v: string): void => {
      if (aggregateReachable.has(v)) return;
      const call = finalMain.find((c) => c.out === v);
      if (!call) return;
      aggregateReachable.add(v);
      const deps = isFrozenOverrideCall(call) ? [] : [...inputsOf(call), ...renderedRefsOf(call)];
      for (const r of deps) markReachable(r);
    };
    for (const m of productMembers) markReachable(m);
    const emittedMain = finalMain.filter((c) => aggregateReachable.has(c.out));
    // 只导入真正被 main 消费/导出的 Body 模块。旧实现把 bodiesWithGeo 全量
    // import 进来——ESM import 会急切求值模块，于是文档里已被 Clone/Boolean
    // 消费的上游 Body 链也全跑一遍（3D02-05：truth 只有 Body009 一个 root，
    // 10 个 Body 却全被求值，300s 超时；且消费链上的中间布尔毫无意义）。
    const terminalImportRefs = new Set<string>();
    for (const term0 of productMembers) terminalImportRefs.add(term0);
    for (const c of emittedMain) {
      // 冻结覆盖 call 不渲染 inputs（保留 inputs 仅用于阻止上游变 root）；
      // 若仍把 inputs 当 Body 终端依赖，会把被冻结对象原先依赖的 Body 模块
      // 整包 import（如 qiuwang 的 Body002/Body003），凭空增加 import_brep。
      if (isFrozenOverrideCall(c)) continue;
      for (const ref of inputsOf(c)) terminalImportRefs.add(ref);
      for (const ref of renderedRefsOf(c)) terminalImportRefs.add(ref);
    }
    // A Body terminal aliases its chain head (`Body001_out = AdditivePipe`). If
    // a loose root consumes the INTERNAL head (Draft Array Base=AdditivePipe)
    // while the Body itself is also a truth root, both roots hold the exact
    // same BREP handle; OCCT compound dedupes identical handle+location pairs
    // and the Body root vanishes (电磁线圈 51→50 solids). Materialize a distinct
    // copy for the unconsumed Body terminal via identity placement — geometry
    // unchanged (parity worst 7e-14) but the duplicate solid is preserved
    // exactly like FreeCAD truth's Body001 + Compound roots.
    const rootRefVars = new Set<string>();
    for (const c of emittedMain) for (const ref of renderedRefsOf(c)) rootRefVars.add(ref);
    const rootPrelude: string[] = [];
    for (let i = 0; i < productMembers.length; i++) {
      const term = productMembers[i]!;
      let head: string | undefined;
      for (const [h, t] of headToTerminal) {
        if (t === term) { head = h; break; }
      }
      if (head !== undefined && head !== term && rootRefVars.has(head)) {
        const copyVar = `${term}__rootcopy`;
        rootPrelude.push(`let ${copyVar} = cad.place(${term}, { rotation: [0,0,0,1], position: [0,0,0] });`);
        productMembers[i] = copyVar;
      }
    }
    // Per-Body terminal imports (always imported when referenced as an input,
    // even if the terminal itself was consumed by a loose root). For a single
    // Body keep the historical unqualified `assembly` binding; the mixed
    // product compound below takes the neutral name `product` so the import and
    // the aggregate cannot collide.
    for (const b of bodiesWithGeo) {
      const tname = singleBody ? 'assembly' : `${b}_out`;
      if (!terminalImportRefs.has(tname)) continue;
      lines.push(`import { ${tname} } from './${b}.faijs'; // module ${b}`);
    }
    const extraImports = new Map<string, Set<string>>(); // body → var names
    for (const c of emittedMain) {
      if (isFrozenOverrideCall(c)) continue;
      for (const ref of inputsOf(c)) {
        if (mainReemit.has(ref)) continue; // satisfied by the local re-emit
        const ob = assigned.get(ref);
        if (!ob) continue;
        const term = singleBody ? 'assembly' : `${ob}_out`;
        if (ref === term) continue; // already imported above
        if (!extraImports.has(ob)) extraImports.set(ob, new Set());
        extraImports.get(ob)!.add(ref);
      }
    }
    for (const [b, vars] of extraImports) {
      for (const v of vars) lines.push(`import { ${v} } from './${b}.faijs'; // cross-module (D4a)`);
    }
    // C1/C2/C4: `const p_*` must precede every use (a `const` is not hoisted? it
    // is, but TDZ still bites), so the block goes after the imports. The id
    // arithmetic subtracts it again so existing documents keep their `sN` ids.
    const mainScan = emittedMain.map((c) => `${c.op} ${renderArgs(c)}`).join('\n');
    const mainParams = paramLines(params, mainScan);
    for (const p of mainParams) lines.push(p);
    const mainKeepVars = fanoutVars(emittedMain);
    const mainKept = new Set<string>();
    const mainTopoHoist = createTopoHoistContext(emittedMain);
    let mainHoistLines = 0;
    for (const c of emittedMain) {
      for (const ref of renderedRefsOf(c)) {
        if (mainKeepVars.has(ref) && !mainKept.has(ref)) {
          lines.push(`${ref}.keep();`);
          mainKept.add(ref);
        }
      }
      const id = `s${lines.length - 2 - mainParams.length - mainHoistLines}`;
      const hoisted = hoistCallTopoRefs(c, mainTopoHoist);
      for (const l of hoisted.prelude) {
        lines.push(l);
        mainHoistLines++;
      }
      lines.push(`let ${c.out} = ${renderCadCall(hoisted.call)}; // ${id} ${c.source}`);
    }
    for (const l of rootPrelude) lines.push(l);
    if (productMembers.length > 1) {
      // Multi-Body keeps the historical `assembly` name; a single Body mixed
      // with loose roots names the aggregate `product` to leave the imported
      // `assembly` binding free.
      rootVar = singleBody ? 'product' : 'assembly';
      lines.push(`let ${rootVar} = cad.compound({ members: [${productMembers.join(', ')}] });`);
    } else if (productMembers.length === 1) {
      const term = productMembers[0]!;
      const lastOut = finalMain.length > 0 ? finalMain[finalMain.length - 1]!.out : undefined;
      // 与 lower() 2870–2877 同构：唯一 root 不是最后一条语句（被消费的中间量 /
      // 导入的 Body 终端排在它后面，如 基本草图 / 飞羽2.2）⇒ 显式以 compound
      // 收口，使 main.faijs 自身只有一个正确终终端，任何 cliRun 消费者都得到
      // 真根；无需新增 manifest 字段或调用方传 part。singleBody 时 `assembly`
      // 已被 Body 模块 import 占用，收口名用 `product`。
      if (term !== lastOut) {
        rootVar = singleBody ? 'product' : 'assembly';
        const importOnlyTerminal = singleBody && finalMain.length === 0
          && collectStaticImportOnlyVariables(files.map((f) => f.code)).has(term);
        if (importOnlyTerminal) lines.push(`let ${rootVar} = ${term};`);
        else lines.push(`let ${rootVar} = cad.compound({ members: [${term}] });`);
      } else {
        rootVar = term;
      }
    }
    // AGENTS.md 铁律：判不了 ⇒ 显式 gap，不静默发射零语句 main 等运行期报
    // `No statements to export`（空文档已由 modelKind='empty' 在单文件分支处理）。
    if (productMembers.length === 0 && finalMain.length === 0) {
      throw new Error('no-product-roots: multi-body document has no product roots');
    }
    code = lines.join('\n') + '\n';
    // P1-6（2026-12-30，瓶子切割2 / 曲面拆分实例 / 日月同辉吊坠）：按静态模块
    // 导入图剪掉不可达的 Body 模块。冻结 root 后，某些 Body 只剩内部链或根本不再
    // 被 main/其它模块导入；它们仍会被上方 `bodiesWithGeo` 循环生成成
    // `model/<Body>.faijs`，其中的 L3′ `cad.import_brep` 既不会执行、也不属于
    // 产品，却让产物 import_brep 计数虚高（Binder 参数化后尤其明显）。这里只做
    // 生成期字符串级静态可达性判定：从 main 的 `from './X.faijs'` 出发，沿各
    // 模块自身导入做闭包；保留有 gate witness alias 的模块（转换期探针需要）。
    // 不触碰任何运行期路径，被剪掉的模块本来就不在 main 的导入闭包内。
    if (files.length > 0) {
      const bodyByPath = new Map<string, string>();
      for (const f of files) {
        const m = /^model\/(.+)\.faijs$/.exec(f.path);
        if (m) bodyByPath.set(f.path, m[1]!);
      }
      const edges = new Map<string, Set<string>>();
      const collect = (body: string, text: string): void => {
        let set = edges.get(body);
        if (!set) { set = new Set(); edges.set(body, set); }
        for (const m of text.matchAll(/from '\.\/([^']+)\.faijs'/g)) set.add(m[1]!);
      };
      collect('__main__', code);
      for (const f of files) {
        const b = bodyByPath.get(f.path);
        if (b !== undefined) collect(b, f.code);
      }
      const queue: string[] = [...(edges.get('__main__') ?? [])];
      for (const a of witnessAliases) {
        const m = /^model\/(.+)\.faijs$/.exec(a.module);
        if (m) queue.push(m[1]!);
      }
      const reachable = new Set<string>();
      while (queue.length > 0) {
        const b = queue.pop()!;
        if (reachable.has(b)) continue;
        reachable.add(b);
        for (const dep of edges.get(b) ?? []) queue.push(dep);
      }
      const kept = files.filter((f) => {
        const b = bodyByPath.get(f.path);
        return b === undefined || reachable.has(b);
      });
      files.splice(0, files.length, ...kept);
    }
  } else {
    if (modelKind === 'sketch2d' && sketch2dEdgeVars.length > 0) {
      // 消费每个 sketch 的边 wire 终端，使 assembly 成为唯一 root（lower() 的
      // 根过滤按 inputs 判消费；否则边 wire 会被各别当 root 丢掉或漏导出）。
      // docConsumes 让 lower() 的根过滤把各 sketch 边 wire 视作已消费（不渲染），
      // assembly 成为唯一终端；inputs 必须为空，否则 renderArgs 会把成员名当位置参数。
      calls.push({
        out: 'assembly', op: 'cad.compound', source: 'sketch-edges',
        inputs: [], docConsumes: [...sketch2dEdgeVars], params: { members: [...sketch2dEdgeVars] },
      });
      rootVar = 'assembly';
    }
    code = lower(
      calls,
      baseName,
      params,
      truthRootRevival,
      modelKind === 'empty',
      resolveDocumentRoots(doc, nullShapeFiles).consumed,
      new Set(doc.objects.filter((o) => PURE_CONTAINER_TYPES.has(o.type)).map((o) => o.name)),
    );
    if (calls.length === 0 && modelKind === 'empty') rootVar = 'assembly';
  }
  return {
    calls, objects: results, code, files, rootVar,
    ...(witnessAliases.length > 0 ? { witnessAliases } : {}),
  };
}

/**
 * 分叉弦保留草图（CadCall.fuseChildren）的挤出渲染：原始产物写进
 * `<out>__raw`，再追加一条平坦的子-solid union 链，最终 `<out>` 绑定到融合
 * 结果。单 solid 时链退化为恒等别名（零副作用）；非 solid 成员（shell/face
 * 碎屑）直接丢弃，与 Body 终端融合同口径。DSL 无控制流 ⇒ K=32 上限的平坦
 * 三元累加（超出部分不合并，属极端 pattern 兜底）。
 */
function pushFusedExtrudeLines(lines: string[], call: CadCall, id: string): void {
  const K = 32;
  const raw = `${call.out}__raw`;
  const arr = `${call.out}__fc_members`;
  const mem = (i: number) => `${call.out}__fc_m${i}`;
  const acc = (i: number) => `${call.out}__fc_f${i}`;
  const ori = (i: number) => `${call.out}__fc_o${i}`;
  // 缺失成员（`arr[i]` 越界为 undefined）用 `?? raw` 兜底成「非 solid 的占位形状」：
  // isCompound(raw) 为真时 isSolid(raw)=false，orient 结果仍是 undefined；为假时整条
  // 三元短路成 undefined。这样守卫不再依赖「cad.isSolid(undefined) 返回 false」这类
  // 旧内核容忍度——faijs 0.54+ 的 BREP/测量守卫会对 undefined 直接抛错，而转换器前端的
  // hoistNestedCadChains 会把三元分支里的 cad 调用提升成无条件语句（见 frontend.ts）。
  const g = (i: number) => `(${mem(i)} ?? ${raw})`;
  lines.push(`let ${raw} = ${renderCadCall(call)}; // ${id} ${call.source} (raw)`);
  lines.push('// fuse children: branch-chord sketch extrude -> single fused solid');
  lines.push(`let ${arr} = cad.childShapes(${raw});`);
  lines.push(`let ${mem(0)} = ${arr}[0];`);
  lines.push(
    `let ${ori(0)} = cad.isCompound(${raw}) ? (cad.isSolid(${g(0)}) ? ${g(0)} : undefined) : undefined;`,
  );
  lines.push(`let ${acc(0)} = ${ori(0)} ?? ${raw};`);
  for (let i = 1; i < K; i++) {
    lines.push(`let ${mem(i)} = ${arr}[${i}];`);
    lines.push(
      `let ${ori(i)} = cad.isCompound(${raw}) ? (cad.isSolid(${g(i)}) ? ${g(i)} : undefined) : undefined;`,
    );
    // 缺失成员时第二实参退化为累加器自身：union(x, x) 几何恒等，等价于原三元 else 支。
    lines.push(
      `let ${acc(i)} = cad.union(${acc(i - 1)}, ${ori(i)} ?? ${acc(i - 1)});`,
    );
  }
  lines.push(`let ${call.out} = ${acc(K - 1)}; // ${id} ${call.source} (fused)`);
}

/** M10.3 — lower one Body's calls; the last entry is the terminal alias
 * `<Body>_out` (plain JS assignment — faijs has no identity op).
 *
 * `crossImports` (D4a) lists foreign var names this Body consumes, each with
 * its owning Body module — emitted as named imports at the top so a call that
 * lives here can reference an internal var defined in another Body file. */
/** Variables read by more than one consuming call need an explicit script-level
 * `x.keep();` directive (faijs R-A/R-B consume rule: first read releases the
 * handle, later reads are E_USE_AFTER_CONSUME). Deliberately instruction-local:
 * does not change `inputs`/roots bookkeeping, only keeps the handle live. */
/** N9: a call rewritten to L3′ `cad.import_brep` by the equivalence gate. Its
 * original `inputs` are kept ONLY for consumption/root bookkeeping; the frozen
 * import does not read them, so emission-time dependency closure (DCE) must
 * treat them as severed — otherwise the dead upstream subgraph (e.g. a
 * 50-copy pattern under a frozen compound root) stays live and the runtime
 * executes it on every product run. */
function isFrozenOverrideCall(c: CadCall): boolean {
  if (c.op !== 'cad.import_brep') return false;
  if ((c as { noPositionalArgs?: boolean }).noPositionalArgs !== true) return false;
  const params = c.params as { asset?: unknown } | undefined;
  return typeof params?.asset === 'string' && Object.keys(params).length === 1;
}

function renderedRefsOf(c: CadCall): string[] {
  if (isFrozenOverrideCall(c)) return [];
  const refs = new Set<string>(c.inputs);
  const members = c.params?.members;
  if (Array.isArray(members)) {
    for (const m of members) if (typeof m === 'string') refs.add(m);
  }
  return [...refs];
}

function fanoutVars(calls: CadCall[]): Set<string> {
  const counts = new Map<string, number>();
  for (const c of calls) {
    if (c.op === 'identity') continue;
    for (const ref of renderedRefsOf(c)) counts.set(ref, (counts.get(ref) ?? 0) + 1);
  }
  const out = new Set<string>();
  for (const [v, n] of counts) if (n > 1) out.add(v);
  return out;
}


function lowerBody(
  calls: CadCall[],
  label: string,
  body: string,
  params?: readonly LeafParam[],
  crossImports?: readonly { v: string; owner: string }[],
): string {
  const lines: string[] = [];
  lines.push(`// Generated by faijs FCStd port — ${label}`);
  lines.push(`// Units: mm (faijs contract; FCStd internal units are mm)`);
  if (crossImports && crossImports.length > 0) {
    for (const { v, owner } of crossImports) {
      lines.push(`import { ${v} } from './${owner}.faijs'; // cross-module (D4a)`);
    }
  }
  // C1/C2/C4: the parameter block precedes every use.
  const plines = paramLines(params, calls.map((c) => `${c.op} ${renderArgs(c)}`).join('\n'));
  for (const p of plines) lines.push(p);
  const keepVars = fanoutVars(calls);
  const kept = new Set<string>();
  const idBase = lines.length;
  const topoHoist = createTopoHoistContext(calls);
  let hoistLines = 0;
  for (const call of calls) {
    if (call.op !== 'identity') {
      for (const ref of renderedRefsOf(call)) {
        if (keepVars.has(ref) && !kept.has(ref)) {
          lines.push(`${ref}.keep();`);
          kept.add(ref);
        }
      }
    }
    if (call.op === 'identity') {
      // terminal alias: `let <Body>_out = <chain head>;`
      // N4 lifted（2026-12-28）：不再发射 cad.childShapes 32 路三元融合前奏
      // （to-fcstd 不支持且每次执行 32 次 union）。Body 链产物是否与 FreeCAD
      // 保存态等价由转换期同核等价门裁决：单实体直接认证，否则静态回退 L3′。
      const term = call.inputs[0];
      lines.push(`let ${call.out} = ${term}; // s? ${body} terminal`);
      continue;
    }
    const id = `s${lines.length - idBase - plines.length - hoistLines}`;
    const hoisted = hoistCallTopoRefs(call, topoHoist);
    for (const l of hoisted.prelude) {
      lines.push(l);
      hoistLines++;
    }
    if (hoisted.call.fuseChildren) {
      pushFusedExtrudeLines(lines, hoisted.call, id);
      continue;
    }
    lines.push(`let ${hoisted.call.out} = ${renderCadCall(hoisted.call)}; // ${id} ${hoisted.call.source}`);
  }
  return lines.join('\n') + '\n';
}

/**
 * Ops whose product is a 2D PROFILE (a contour face), not a solid.
 *
 * I-group (2026-10-03): these must never reach the terminal
 * `cad.compound` — see the note in {@link lower}. `cad.createSketch` is the
 * parametric path (A3, re-solved at run time) and `cad.profile` the A5
 * fallback; both carry their contour only, and both are referenced by the
 * extrude/revolve ops through `params`, not `inputs`.
 */
const PROFILE_OPS = new Set(['cad.createSketch', 'cad.profile']);

/**
 * E6b (support-chain root mirroring) — truth's container set
 * (`CONTAINER_TYPES` in freecad-parity.py / export-fcstd-truth.py). A document
 * containing any of these never gets truth-root revival (nor does truth apply
 * its `drop_cumulative_part_design` there).
 */
const TRUTH_CONTAINER_TYPES = new Set(['App::Part', 'PartDesign::Body', 'App::PartGroup']);
/** 纯容器：truth `pick_roots` 既不作为根也不消费子对象（与 Body 不同）。 */
const PURE_CONTAINER_TYPES = new Set(['App::Part', 'App::PartGroup', 'App::LinkGroup']);

/**
 * E6b — truth's `o["shape"]`: the object's Shape property `<Part file="…">`
 * member (a non-empty `file` attribute — truth's regex `file="([^"]+)"`
 * requires at least one char, so a zero-byte/`file=""` asset is shapeless).
 */
function shapeFileMemberOf(o: FcstdObject): string | undefined {
  const part = o.properties.get('Shape')?.children[0];
  const file = part?.attributes.file;
  return typeof file === 'string' && file.length > 0 ? file : undefined;
}

/**
 * G-group (2026-12-21, fixtures/library 015) — the `Group` LinkList member
 * names of an `App::DocumentObjectGroup`. FreeCAD ≥1.1 gives a non-empty group
 * a runtime Shape equal to the compound of its members' shapes (`_Part_ShapeCache`;
 * an empty group has Shape None). Truth reads `o.Shape` directly, so it roots
 * the group AND the Group link puts every member in the group's InList
 * (consumed). Mirror both halves: emit `cad.compound({members:[…]})` for the
 * group and let that compound's args consume the members.
 */
export function groupMemberNames(o: FcstdObject): string[] {
  const p = o.properties.get('Group');
  if (!p) return [];
  const out: string[] = [];
  const walk = (n: FcstdProperty): void => {
    if (n.tagName === 'Link' && n.attributes.value) out.push(n.attributes.value);
    for (const c of n.children) walk(c);
  };
  walk(p);
  return out;
}

/** FreeCAD object Visibility（缺省 true；仅显式 false 视为隐藏）。 */
export function isObjectVisible(o: FcstdObject): boolean {
  const p = o.properties.get('Visibility');
  if (!p) return true;
  const el = p.children[0];
  if (!el) return true;
  return el.attributes.value !== 'false';
}

/**
 * E6b — mirror of truth's runtime-InList consumption
 * (`pick_roots`: a shape object is consumed when ANY other non-sketch /
 * non-datum / non-pure-container object with a readable Shape lists it in
 * `InList`). The serialized XML forms that produce such InList edges are
 * `<Link value>`, `<LinkSub value>` (Fillet.Base / Thickness.Faces /
 * Profile links), `<LinkSubList>` (its entries serialize as nested
 * `<LinkSub value>`), and `<Object ... link|element name>`.
 *
 * P1-A (2026-12-19, parity §8.5/§8.9): the old extractor read only
 * `<Link value>` + `<Object link|element>` and therefore treated LinkSub-referenced
 * intermediates as roots — E_clip/Tapa/DN15 compounded Pad/Thickness/etc.
 * and Cloud_shelf re-added Pad+Bend (truth runtime InList had consumed them).
 * Empty `value=""` entries (e.g. an unset LinkSub) must NOT consume anyone.
 *
 * Still collected ONLY from objects that carry a Shape file member: a pure
 * container's `<Object>` member list is not an InList edge to a shape, and
 * sketches/datum are excluded by truth anyway.
 */
function collectShapeObjectLinkRefs(
  doc: FcstdDocument,
  dynamicShapeNames?: ReadonlySet<string>,
): Set<string> {
  const refs = new Set<string>();
  // Truth (`pick_roots`) only lets NON-sketch / NON-datum / NON-pure-container
  // consumers with a readable Shape mark a target consumed. A sketch's own
  // `Support`/`Profile` LinkSub still points at a feature (E6b ISO4762:
  // Sketch001.Support = Revolve), but that edge must NOT hide the feature from
  // revival — the old LinkSub addition initially over-consumed exactly this
  // case because `shapeFileMemberOf` alone admits a `.brp`-bearing sketch.
  const NON_CONSUMER_TYPES = new Set([
    'App::Part', 'App::PartGroup', 'App::LinkGroup',
    'App::Line', 'App::Plane', 'App::Point',
    'Sketcher::SketchObject',
  ]);
  const walk = (p: FcstdProperty): void => {
    if (p.tagName === 'Link' && p.attributes.value) refs.add(p.attributes.value);
    if (p.tagName === 'Link' && p.attributes.obj) refs.add(p.attributes.obj);
    if (p.tagName === 'LinkSub' && p.attributes.value) refs.add(p.attributes.value);
    if (p.tagName === 'LinkSub' && p.attributes.obj) refs.add(p.attributes.obj);
    if ((p.tagName === 'XLink' || p.tagName === 'XLinkSub') && p.attributes.name) refs.add(p.attributes.name);
    if (
      p.tagName === 'Object' &&
      p.attributes.name &&
      Object.keys(p.attributes).some((k) => k === 'link' || k.startsWith('element'))
    ) {
      refs.add(p.attributes.name);
    }
    for (const c of p.children) walk(c);
  };
  const byName = new Map(doc.objects.map((o) => [o.name, o] as const));
  for (const o of doc.objects) {
    if (NON_CONSUMER_TYPES.has(o.type)) continue;
    // G-group: a DocumentObjectGroup carries no `<Part file>` Shape member, but
    // when it has at least one visible shape member FreeCAD gives it a runtime
    // Shape equal to the visible members' compound, and truth counts those
    // InList edges as consumption. A group whose members are all hidden has no
    // runtime Shape (truth neither roots it nor consumes its members).
    const isGroup = o.type === 'App::DocumentObjectGroup';
    if (!isGroup && shapeFileMemberOf(o) === undefined && dynamicShapeNames?.has(o.name) !== true) continue;
    if (isGroup) {
      const hasRuntimeShape = groupMemberNames(o).some((m) => {
        const mo = byName.get(m);
        if (!mo || !isObjectVisible(mo)) return false;
        if (NON_CONSUMER_TYPES.has(mo.type)) return false;
        return shapeFileMemberOf(mo) !== undefined || dynamicShapeNames?.has(m) === true || mo.type === 'Sketcher::SketchObject';
      });
      if (!hasRuntimeShape) continue;
      const gp = o.properties.get('Group');
      if (gp) walk(gp);
    } else {
      for (const p of o.properties.values()) walk(p);
    }
  }
  return refs;
}

/**
 * Sketches referenced through a CLOSED-PROFILE role: `Profile` (Pad / Pocket /
 * Extrusion / AdditivePipe) and `Source` (Part::Revolution). These consumers
 * need a face, so such a sketch must never be emitted as an open wire —
 * `cad.revolve` on a 1D curve throws `E_REVOLVE_ZERO_THICKNESS`, and a Pad on
 * an open profile fails at run time (plan §6.1, G1-open).
 *
 * Only direct Link/LinkSub values are consulted: an expression or a plain
 * dynamic-property reference does not drive a geometry op, so it imposes no
 * product-form requirement.
 */
function collectClosedProfileSketchRefs(doc: FcstdDocument): ReadonlySet<string> {
  const sketchNames = new Set(
    doc.objects.filter((o) => o.type === 'Sketcher::SketchObject').map((o) => o.name),
  );
  const refs = new Set<string>();
  for (const o of doc.objects) {
    for (const propName of ['Profile', 'Source'] as const) {
      const p = o.properties.get(propName);
      if (!p) continue;
      const vals: string[] = [];
      collectLinkValues(p, vals);
      for (const v of vals) if (sketchNames.has(v)) refs.add(v);
    }
    // Part::Extrusion consumes its base profile through `Base`, not `Profile`.
    // When the extrusion ALSO has a frozen Shape and the base sketch is
    // provably open (degenerate shell extrusion, e.g. corpus 010), the
    // translator falls back to the shape-asset; do NOT force the sketch to
    // bake as an open-profile gap.
    if (o.type === 'Part::Extrusion' && shapeBrpFile(o) === undefined) {
      const p = o.properties.get('Base');
      if (p) {
        const vals: string[] = [];
        collectLinkValues(p, vals);
        for (const v of vals) if (sketchNames.has(v)) refs.add(v);
      }
    }
  }
  return refs;
}

/** M5.2 — lower the call plan to .faijs source. faijs syntax: top-level
 * statement flow with `let <Name> = cad.x(...)` (Name = source object name);
 * no wrapper function.
 *
 * E6b: `revive` (container-less documents only, computed by the caller) lists
 * the translated truth-root result vars (ANY type — a truth root is every
 * shape-carrying object invisible to `<Link value=…>` extraction) with their
 * doc index — vars the parametric chain consumed but truth still compounds.
 * They rejoin the terminal compound's members in doc order. `pd` marks the
 * `dropSubsumed` participants (the kernel's port of truth's
 * drop_cumulative_part_design: a member is dropped iff a LATER participant
 * has ≥ volume and a containing bbox; non-PD roots never participate).
 *
 * E6b-2: a revived root with a non-identity feature Placement (truth:
 * `apply_placement(s, o["placement"])`) is wrapped in a `cad.place` copy
 * right before the terminal compound — the reconstruction mirrors the
 * feature's brep_local, so the Placement is what lifts it into the truth
 * frame. Identity placements emit nothing (byte-identical legacy). */
/**
 * sketch2d 独立草图的「全部非构造边」轮廓（plan §3.1 / S5 续查）。
 * 每段单独一个 contour：line/arc 为开口、circle 为整圆闭合；仅支持 line/arc/circle，
 * 其余（ellipse/bspline/…）返回 undefined 让调用方保留原 createSketch-only 行为。
 */
function sketch2dEdgeContours(
  geoms: readonly SketchGeom[],
): { closed: boolean; segments: Record<string, unknown>[] }[] | undefined {
  const out: { closed: boolean; segments: Record<string, unknown>[] }[] = [];
  for (const raw of geoms) {
    const g = raw as unknown as Record<string, unknown>;
    if (g.construction === true) continue;
    const kind = g.kind;
    if (kind === 'point') continue;
    if (kind === 'line') {
      const { x1, y1, x2, y2 } = g as { x1: number; y1: number; x2: number; y2: number };
      if (![x1, y1, x2, y2].every(Number.isFinite)) return undefined;
      out.push({ closed: false, segments: [{ kind: 'line', x1, y1, x2, y2 }] });
    } else if (kind === 'circle') {
      const { cx, cy, r } = g as { cx: number; cy: number; r: number };
      if (![cx, cy, r].every(Number.isFinite)) return undefined;
      // 0.54.0：profile/sketch 的 ContourSeg 已无 legacy `arc`，统一
      // `centerAngleArc`；start==end（扫角 0）由 faijs 归一为整圆。
      out.push({
        closed: true,
        segments: [{ kind: 'centerAngleArc', cx, cy, radius: r, startAngle: 0, endAngle: 0, ccw: true }],
      });
    } else if (kind === 'arc') {
      const { cx, cy, r, a0, a1 } = g as { cx: number; cy: number; r: number; a0: number; a1: number };
      if (![cx, cy, r, a0, a1].every(Number.isFinite)) return undefined;
      const ccw = g.ccw !== false;
      out.push({
        closed: false,
        segments: [{ kind: 'centerAngleArc', cx, cy, radius: r, startAngle: a0, endAngle: a1, ccw }],
      });
    } else if (kind === 'bspline') {
      const b = g as {
        degree?: number; periodic?: boolean; weights?: number[];
        poles?: { x: number; y: number }[]; knots?: number[];
        x1?: number; y1?: number; x2?: number; y2?: number;
      };
      const poles = b.poles ?? [];
      const expanded = b.knots ?? [];
      const degree = b.degree;
      if (!poles.length || expanded.length < 2 || typeof degree !== 'number') return undefined;
      // 展开 knot 向量 → (distinct knots, multiplicities)，DraftSplineSegment 口径。
      const knots: number[] = [];
      const multiplicities: number[] = [];
      for (const k of expanded) {
        if (!Number.isFinite(k)) return undefined;
        if (knots.length > 0 && knots[knots.length - 1] === k) multiplicities[multiplicities.length - 1]! += 1;
        else { knots.push(k); multiplicities.push(1); }
      }
      const first = knots[0]!;
      const last = knots[knots.length - 1]!;
      const x1 = Number.isFinite(b.x1) ? b.x1! : poles[0]!.x;
      const y1 = Number.isFinite(b.y1) ? b.y1! : poles[0]!.y;
      const x2 = Number.isFinite(b.x2) ? b.x2! : poles[poles.length - 1]!.x;
      const y2 = Number.isFinite(b.y2) ? b.y2! : poles[poles.length - 1]!.y;
      const flat: number[] = [];
      for (const p of poles) flat.push(p.x, p.y);
      out.push({
        closed: false,
        segments: [{
          kind: 'spline', degree, poles: flat, knots, multiplicities,
          periodic: b.periodic === true, ...(b.weights ? { weights: b.weights } : {}),
          first, last, x1, y1, x2, y2,
        }],
      });
    } else return undefined;
  }
  return out.length > 0 ? out : undefined;
}

function lower(
  calls: CadCall[],
  baseName: string,
  params?: readonly LeafParam[],
  revive?: readonly { v: string; idx: number; pd: boolean; place?: { rotation: [number, number, number, number]; position: [number, number, number] } }[],
  emptyProduct?: boolean,
  docConsumed?: ReadonlySet<string>,
  pureContainerSources?: ReadonlySet<string>,
): string {
  const lines: string[] = [];
  lines.push(`// Generated by faijs FCStd port — ${baseName}`);
  lines.push(`// Units: mm (faijs contract; FCStd internal units are mm)`);
  // C1/C2/C4: the parameter block precedes every use.
  const plines = paramLines(params, calls.map((c) => `${c.op} ${renderArgs(c)}`).join('\n'));
  for (const p of plines) lines.push(p);
  const keepVars = fanoutVars(calls);
  const kept = new Set<string>();
  const topoHoist = createTopoHoistContext(calls);
  let hoistLines = 0;
  for (const call of calls) {
    if (call.op !== 'identity') {
      for (const ref of renderedRefsOf(call)) {
        if (keepVars.has(ref) && !kept.has(ref)) {
          lines.push(`${ref}.keep();`);
          kept.add(ref);
        }
      }
    }
    const id = `s${lines.length - 2 - plines.length - hoistLines}`; // statement id sN
    const hoisted = hoistCallTopoRefs(call, topoHoist);
    for (const l of hoisted.prelude) {
      lines.push(l);
      hoistLines++;
    }
    if (hoisted.call.fuseChildren) {
      pushFusedExtrudeLines(lines, hoisted.call, id);
      continue;
    }
    lines.push(`let ${hoisted.call.out} = ${renderCadCall(hoisted.call)}; // ${id} ${hoisted.call.source}`);
  }
  // final shape: union of root calls that nobody consumes; faijs scripts
  // end with the output-producing statement (no return, per fixtures).
  //
  // I-group (2026-10-03, cable-chain-link-25_5x16x12_5mm): "unconsumed" is
  // NOT the same as "a solid". `cad.createSketch` / `cad.profile` emit a 2D contour
  // face and are declared with `inputs: []` (codegen.ts:368), so a profile that
  // is only referenced as an extrude's `sketch` PARAMETER — not as a positional
  // input — looks unconsumed and was swept into the root `cad.compound`.
  // That file shipped 5 sketches among its 16 members: solids 12 vs truth 11,
  // volume 21506 vs 58157 (37%), com off by 1.90. A profile carried into the
  // terminal compound is at best dead weight and at worst an extra solid, so
  // both profile carriers are excluded here.
  //
  // GOTCHA: do NOT instead mark the profile as consumed by the extrude. The
  // extrude carries it in `params.sketch` (a bare variable name rendered into
  // the options object), not in `inputs` — see the members-are-bare-names note
  // above. Fixing it at the roots filter keeps `lower()`'s single source of
  // truth for "what ends up in the product".
  // P2-R3: a rebuild emission also consumes the DOCUMENT-graph names its
  // source object links to (bookkeeping-only `docConsumes`, never rendered).
  // The rebuild is self-contained (constructed from the frozen shape), so an
  // upstream it document-links (MultiCommon `Shapes` → Pad/Pocket) stays
  // unconsumed in CODE while the truth reference excludes it as a referenced
  // intermediate — without this, the sweep compounds the upstream as an extra
  // member (HJC_040 Insert: solids 3 vs truth 2, volume 609.7 vs 406.5).
  const consumed = new Set([
    ...calls.flatMap((c) => c.inputs),
    ...calls.flatMap((c) => c.docConsumes ?? []),
  ]);
  // D-1 修正（2026-12-21，033.FCStd 实证）：真值 pick_roots 的消费判据是
  // 「任何带 Shape 的 InList 成员」——Part::Mirroring.Source 与 Draft _Clone.Objects
  // 都是这样的成员，故镜像/克隆的**源**恒被消费、永不为 root。旧例外把源折进
  // assembly，等于把真值明确排除的几何重复计入（033 solids 57→58、volume +0.3317）。
  // core 的 replicate keep(input) 只让源保持 live，并不改变产品口径；现行导出层
  // （P6）默认只写最后一个终端（assembly），多出的源终端被显式忽略，不会像老 CLI
  // 那样漏成额外 STEP——D-1 的前提已不成立。
  // 036（Fasteners）：嵌套纯容器（App::Part EE_SX1105 / NTC_thermistor_blue /
  // EE_SX1105001 位于 Encoder_1 内）的放置变量同时被父容器 compound 以
  // `clone` 引用、又作为顶层 root 重复出现 → 候选多出 4 个小型件（2×28.35 +
  // 2×1.124）。truth 只把 Encoder_1 子树经 Group005 计一次，纯容器本身从不
  // 是 root。仅当该纯容器变量已被另一 compound 引用时才压掉（独立顶层容器
  // 保持原行为，避免大面积回归）。
  const cloneMemberRefs = new Set<string>();
  for (const c of calls) {
    const members = (c.params as { members?: unknown } | undefined)?.members;
    if (Array.isArray(members)) for (const m of members) if (typeof m === 'string') cloneMemberRefs.add(m);
  }
  const isRootOut = (c: (typeof calls)[number]) => {
    if (consumed.has(c.out)) return false;
    // S5 续查（轴线.FCStd）：文档对象级消费图对单文件（无 Body）路径同样生效——
    // DocumentObjectGroup 的 Shape 是成员 compound（消费成员），它自己又被
    // GeometryPython 容器消费，真值只剩 Line。
    if (docConsumed?.has(c.source)) return false;
    if (cloneMemberRefs.has(c.out) && pureContainerSources?.has(c.source) === true) {
      return false;
    }
    return !PROFILE_OPS.has(c.op) && !c.profileOnly;
  };
  const roots = calls.filter(isRootOut).map((c) => c.out);
  // E6b: merge the revived truth roots into the member list. Eligible
  // (revival-listed) members must sit in DOC order among themselves — the
  // drop's "later member subsumes earlier" decisions are order-sensitive and
  // truth iterates its roots in document order. `Array.prototype.sort` is
  // stable, so non-listed members keep their relative order and only the
  // eligible ones are reordered by doc index. `dropSubsumed` participants
  // stay PD-gated (`revive[].pd`): truth's `drop_cumulative_part_design`
  // never drops a non-PD root and never lets one subsume — the kernel mirrors
  // that by keeping unlisted members out of both directions of the drop.
  let members = roots;
  let dropIdxOf: Map<string, number> | undefined;
  if (revive && revive.length > 0) {
    const have = new Set(roots);
    const all = [...roots];
    for (const r of revive) {
      if (!have.has(r.v)) all.push(r.v);
    }
    const order = new Map(revive.map((r) => [r.v, r.idx]));
    dropIdxOf = new Map(
      revive.filter((r) => r.pd).map((r) => [r.v, r.idx]),
    );
    all.sort((a, b) => {
      const ia = order.get(a);
      const ib = order.get(b);
      if (ia !== undefined && ib !== undefined) return ia - ib;
      return 0; // stable: keep everything else where it is
    });
    members = all;
  }
  // E6b-2: apply each revived root's own Document Placement as a `cad.place`
  // copy. The copy must be declared after every chain var (its input) and
  // before the compound (its consumer) — exactly here. Renaming keeps
  // `dropIdxOf` keyed correctly for the `dropSubsumed` emission below.
  if (revive && revive.some((r) => r.place !== undefined)) {
    const used = new Set(calls.map((c) => c.out));
    const renamed = new Map<string, string>();
    for (const r of revive) {
      if (r.place === undefined) continue;
      let nm = `${r.v}__fp`;
      while (used.has(nm)) nm += '_';
      used.add(nm);
      renamed.set(r.v, nm);
      lines.push(
        `let ${nm} = cad.place(${r.v}, { rotation: ${JSON.stringify(r.place.rotation)}, position: ${JSON.stringify(r.place.position)} });`,
      );
    }
    members = members.map((m) => renamed.get(m) ?? m);
    if (dropIdxOf) {
      for (const [oldV, nm] of renamed) {
        const i = dropIdxOf.get(oldV);
        if (i !== undefined) {
          dropIdxOf.delete(oldV);
          dropIdxOf.set(nm, i);
        }
      }
    }
  }
  if (members.length > 1) {
    // `dropSubsumed` carries the member indices that participate in the
    // kernel's subsume-drop; two or more participants are required for the
    // drop to be able to fire, so smaller lists emit the legacy form and
    // existing emissions stay byte-identical.
    const drop = dropIdxOf
      ? members.flatMap((m, i) => (dropIdxOf!.has(m) ? [i] : []))
      : undefined;
    lines.push(
      `let assembly = cad.compound({ members: [${members.join(', ')}]${drop && drop.length >= 2 ? `, dropSubsumed: [${drop.join(', ')}]` : ''} });`,
    );
  } else if (members.length === 1) {
    // 唯一 root 不是最后一条语句（被 docConsumed 过滤掉的后缀化合物/中间对象
    // 排在它后面，如 轴线：Group 是最后语句但已消费）⇒ 显式以 assembly 收口，
    // 否则 cliRun 导出的是最后一条语句（错的终端）。
    const lastOut = calls.length > 0 ? calls[calls.length - 1]!.out : undefined;
    if (members[0] !== lastOut && members[0] !== 'assembly') {
      lines.push(`let assembly = cad.compound({ members: [${members[0]}] });`);
    }
  } else if (members.length === 0) {
    if (emptyProduct) {
      // plan §2.5: 空文档（0 对象）——合法产物是一个空 assembly，而不是零语句
      // 脚本（faijs cliRun 对零语句报 No statements to export）。
      lines.push('let assembly = cad.compound({ members: [] });');
    } else {
      lines.push(`// no translated geometry (all baked)`);
    }
  }
  return lines.join('\n') + '\n';
}

/**
 * C1/C2/C4 (2026-09-28 plan) — the `const p_*` header for one generated module.
 *
 * Only parameters the module actually references are emitted: a document-wide
 * list dumped into every Body module would be noise, and a module that declares
 * a lever it never reads misleads whoever edits it. `scan` is the rendered text
 * of the module's statements (ops + args), so a parameter
 * reached only through a body's sketch constraints is still caught.
 *
 * @param params - the document's leaf parameters (undefined → none).
 * @param scan - the rendered statement text to search for parameter references.
 * @returns the header lines (empty when nothing is referenced).
 */
/**
 * declareRadianDimensions — 为 `cad.createSketch` 的角度字段加显式弧度标记。
 *
 * faijs >= 0.52 的角度基准单位是弧度（`RADIAN = 1`、`DEGREE = π/180`），
 * `cad.createSketch` 脚本面直接读弧度；`DEGREE(x)` 是声明 x 为度的正规写法，
 * `x * DEGREE` / `x * RADIAN` 已退役。我们的 canonical geoms/constraints 携带弧度
 * （faijs-sketch canonical type, canonical.d.ts §9-12）。
 *
 * 这里用调用形式 `RADIAN(n)` 标记显式弧度维度（不再是已退役的 `n * RADIAN`）。
 *
 * Returns NEW arrays (never mutates the inputs — `provablyOpen` and downstream
 * readers still need the raw numbers).
 */
function declareRadianDimensions(
  geoms: readonly SketchGeom[],
  constraints: readonly SketchConstraint[],
): { geoms: SketchGeom[]; constraints: SketchConstraint[] } {
  const rad = (v: number): number => jsExpr(`RADIAN(${v})`) as unknown as number;
  const g2 = geoms.map((g): SketchGeom => {
    switch (g.kind) {
      case 'arc':
        return { ...g, a0: rad(g.a0), a1: rad(g.a1) };
      case 'ellipse':
        return {
          ...g,
          angle: g.angle !== undefined ? rad(g.angle) : g.angle,
          a0: g.a0 !== undefined ? rad(g.a0) : g.a0,
          a1: g.a1 !== undefined ? rad(g.a1) : g.a1,
        };
      default:
        return g;
    }
  });
  const c2 = constraints.map((c): SketchConstraint => {
    if (c.kind === 'angle' && typeof c.value === 'number') {
      return { ...c, value: rad(c.value) };
    }
    return c;
  });
  return { geoms: g2, constraints: c2 };
}

/**
 * declareContourRadianDimensions lives in feature-translate.ts now (P2-F1:
 * the Part::Feature prism emission wraps its cap contours there; codegen's
 * sketch-profile-fallback and Draft A1 paths import it from the same home).
 */

function paramLines(params: readonly LeafParam[] | undefined, scan: string): string[] {
  if (!params || params.length === 0) return [];
  const used = params.filter((p) => new RegExp(`\\b${p.name}\\b`).test(scan));
  if (used.length === 0) return [];
  return used.map((p) => `const ${p.name} = ${p.value}; // ${p.source}`);
}

/**
 * M5.2 — render one IR value as JS. Plain values JSON-encode (byte-identical to
 * the pre-JsExpr output); a `JsExpr` marker renders verbatim, and a container
 * holding one renders element-wise so the expression survives into the source.
 */
function renderValue(v: unknown): string {
  if (isJsExpr(v)) return v.__jsExpr;
  if (isTopoRefExpr(v)) return renderTopoRef(v);
  if (Array.isArray(v)) {
    // GOTCHA (C3, 2026-09-28): the check is `containsJsExpr`, not `some(isJsExpr)`
    // — a parameter-bearing literal is NESTED (`literals: [[0, 0, p_x]]`, the
    // extrude direction vector), and a one-level test JSON-encoded the marker
    // itself (`{"__jsExpr":"p_x"}`) instead of emitting the expression.
    if (v.some(containsJsExpr)) return `[${v.map(renderValue).join(', ')}]`;
    return JSON.stringify(v);
  }
  if (v && typeof v === 'object') {
    const entries = Object.entries(v as Record<string, unknown>);
    if (entries.some(([, val]) => containsJsExpr(val))) {
      return `{ ${entries.map(([k, val]) => `${k}: ${renderValue(val)}`).join(', ')} }`;
    }
    return JSON.stringify(v);
  }
  return JSON.stringify(v);
}

/** True when a value is or (recursively) contains a `JsExpr` or `TopoRefExpr` marker. */
function containsJsExpr(v: unknown): boolean {
  if (isJsExpr(v) || isTopoRefExpr(v)) return true;
  if (Array.isArray(v)) return v.some(containsJsExpr);
  if (v && typeof v === 'object') return Object.values(v as Record<string, unknown>).some(containsJsExpr);
  return false;
}

/** True only for a bare `JsExpr` marker (TopoRefExpr is hoisted/rewritten separately). */
function containsBareJsExpr(v: unknown): boolean {
  if (isJsExpr(v)) return true;
  if (Array.isArray(v)) return v.some(containsBareJsExpr);
  if (v && typeof v === 'object' && !isTopoRefExpr(v)) {
    return Object.values(v as Record<string, unknown>).some(containsBareJsExpr);
  }
  return false;
}

interface TopoHoistContext {
  used: Set<string>;
}

/**
 * faijs 0.57's module parser only accepts a selection chain as a top-level
 * statement (`let e = cad.edges(base).nth(k);`); a chain nested inside an
 * argument object/array fails with `unknown identifier "cad" in expression`
 * when the module is imported. Hoist every TopoRefExpr in a call's params /
 * literals into a preceding top-level statement and pass the bound variable.
 * Names carry the defining call's output variable so hoisted bindings stay
 * unique when to-fcstd flattens multiple modules into one analysis source.
 */
function createTopoHoistContext(calls: readonly CadCall[]): TopoHoistContext {
  const used = new Set<string>();
  for (const c of calls) {
    if (c.out) used.add(c.out);
    for (const i of c.inputs ?? []) used.add(i);
    if (Array.isArray(c.params?.members)) {
      for (const m of c.params.members) if (typeof m === 'string') used.add(m);
    }
  }
  return { used };
}

function hoistCallTopoRefs(
  call: CadCall,
  ctx: TopoHoistContext,
): { call: CadCall; prelude: string[] } {
  const refs = [
    ...collectTopoRefs(call.params),
    ...collectTopoRefs(call.literals),
  ];
  if (refs.length === 0) return { call, prelude: [] };
  const prelude: string[] = [];
  const local = new Map<string, string>();
  const outTag = call.out.replace(/[^A-Za-z0-9_$]/g, '_');
  const bind = (v: unknown): unknown => {
    if (isTopoRefExpr(v)) {
      const key = `${v.kind}|${v.baseVar}|${v.ordinal}`;
      let name = local.get(key);
      if (!name) {
        const base = `__topo_${outTag}_${prelude.length}`;
        name = base;
        let n = 0;
        while (ctx.used.has(name)) name = `${base}_${n++}`;
        ctx.used.add(name);
        local.set(key, name);
        prelude.push(`let ${name} = ${renderTopoRef(v)};`);
      }
      return jsExpr(name);
    }
    if (Array.isArray(v)) {
      if (!v.some(containsJsExpr)) return v;
      return v.map(bind);
    }
    if (v && typeof v === 'object') {
      const entries = Object.entries(v as Record<string, unknown>);
      if (!entries.some(([, val]) => containsJsExpr(val))) return v;
      return Object.fromEntries(entries.map(([k, val]) => [k, bind(val)]));
    }
    return v;
  };
  return {
    call: {
      ...call,
      params: call.params ? bind(call.params) as Record<string, unknown> : call.params,
      literals: call.literals ? bind(call.literals) as unknown[] : call.literals,
    },
    prelude,
  };
}

/**
 * 渲染一条调用为 `.faijs` 表达式。
 *
 * `cad.subtract` 带 `params.clearance` 时降级为
 * `cad.boolean([base], [tool], "cut", { clearance, ... })`：`cad.subtract` 把
 * COINCIDENT_EPS 硬编码在 faijs api/boolean.js 里且**不支持** clearance 选项，
 * 只有 `cad.boolean('cut', { clearance })` 能显式关闭贴面自动外扩。详见
 * feature-translate.ts 的 PD_CUT_CLEARANCE（055 Body003 薄刀体贴面被多切一层）。
 */
function renderCadCall(c: CadCall): string {
  const params = c.params ?? {};
  if (c.op === 'cad.fillSurface') {
    // P2：fillSurface 的原生签名是 (boundary, options?)，不是 (inputs…, params 对象)：
    // `inputs` 只承载消费关系（noPositionalArgs），这里按位置渲染 boundary/options。
    const { boundary, options } = params;
    const args: string[] = [renderValue(boundary)];
    if (options !== undefined) args.push(renderValue(options));
    return `cad.fillSurface(${args.join(', ')})`;
  }
  if (c.op === 'cad.split') {
    // W6b-2: BOPTools FeatureSlice → cad.split(base, [tool...])；inputs 只承载
    // 依赖（base + tools），这里按 faijs split 的二元数组签名渲染。
    const base = c.inputs?.[0];
    const tools = c.inputs?.slice(1) ?? [];
    if (typeof base === 'string' && tools.length > 0) {
      return `cad.split(${base}, [${tools.join(', ')}])`;
    }
  }
  if (c.op === 'cad.childShapes') {
    // W6 阶段 2：CompoundFilter 取 Base 的第 index 个直接子件。faijs 0.58.0 脚本面
    // 的 cad.childShapes(shape) 返回 Shape[]，按下标取项即 `cad.childShapes(base)[idx]`。
    // `inputs` 只承载消费关系（base 变量），这里渲染带下标的取子件表达式。
    const base = c.inputs?.[0];
    const idx = params.index;
    if (typeof base === 'string' && typeof idx === 'number' && Number.isInteger(idx) && idx >= 0) {
      return `cad.childShapes(${base})[${idx}]`;
    }
  }
  if (c.op === 'cad.wireFromEdges') {
    // W11：inputs 为边/曲线变量列表，faijs 签名为 cad.wireFromEdges(edges[], opts?)。
    const edges = c.inputs ?? [];
    return `cad.wireFromEdges([${edges.join(', ')}])`;
  }
  if (c.op === 'cad.subtract' && params.clearance !== undefined) {
    const [base, tool] = c.inputs;
    if (base !== undefined && tool !== undefined) {
      const { clearance, ...rest } = params;
      const named = Object.entries(rest).filter(([, v]) => v !== undefined)
        .map(([k, v]) => `${k}: ${renderValue(v)}`);
      named.push(`clearance: ${renderValue(clearance)}`);
      return `cad.boolean([${base}], [${tool}], "cut", { ${named.join(', ')} })`;
    }
  }
  return `${c.op}(${renderArgs(c)})`;
}

function renderArgs(call: CadCall): string {
  const positional: string[] = [
    ...(call.noPositionalArgs ? [] : call.inputs.map((i) => i)),
    ...(call.literals ?? []).map((l) => renderValue(l)),
  ].filter((s) => s.length > 0); // M7.1: drop empty entries so we never emit `(, `
  const named: string[] = [];
  for (const [k, v] of Object.entries(call.params ?? {})) {
    if (v === undefined) continue;
    // GOTCHA (ArchDetail s444, 2026-09-21): `cad.compound`'s `members` are
    // LEXICAL VARIABLE NAMES, not data strings — render them bare, like
    // positional inputs. renderValue would quote them and the op would
    // receive strings with no BREP handle
    // ("compound members are not all on the BREP chain").
    if (k === 'members' && Array.isArray(v)) {
      // cloneMembers: 容器成员按「出现次数」累加（文档组语义），共享 TShape
      // 的成员必须各自 clone 出独立 TShape，否则 compound 按 TShape 去重会
      // 静默丢材料。见 CadCall.cloneMembers。
      const parts = call.cloneMembers
        ? v.map((m) => (typeof m === 'string' ? `cad.clone(${m})` : `${m}`))
        : v;
      named.push(`members: [${parts.join(', ')}]`);
      continue;
    }
    named.push(`${k}: ${renderValue(v)}`);
  }
  const namedBlock = named.length ? `{ ${named.join(', ')} }` : '';
  // M7.1: no leading comma when there are no positional args — a call with only
  // named params must render as `cad.profile({ ... })`, never `cad.profile(, {...})`.
  const rest = namedBlock ? (positional.length ? `, ${namedBlock}` : namedBlock) : '';
  return `${positional.join(', ')}${rest}`;
}
