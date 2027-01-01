/**
 * Part::FeaturePython / CompoundTools.CompoundFilter._CompoundFilter 静态翻译计划。
 *
 * 源码依据（FreeCAD `src/Mod/Part/CompoundTools/CompoundFilter.py`）：
 *   shps  = obj.Base.Shape.childShapes()
 *   flags = [False] * len(shps); 对 items 里每个 int / Python slice 命中项置 True；
 *   Invert=True 时逐项取反；
 *   rst   = [s for i, s in enumerate(shps) if flags[i]]（升序、去重）；
 *   1 项 → obj.Shape = 该子形状本身；多项 → Part.makeCompound(rst)。
 *
 * 转换期静态判定（铁律：运行期不试探）：
 *   1. 只支持 FilterType === 'specific items'（语料 498/498 都是该模式）。
 *   2. Base 必须在归档里留有保存态 Shape `.brp`（Base 的冻结几何就是 FreeCAD
 *      当时 childShapes() 的输入）；用同一 occt 内核读它，判定顶层形状类型与
 *      同一类型档的子件数量。
 *   3. `cad.childShapes`（faijs 0.58.0 脚本面，occt-wasm 桥）对 compound 按
 *      `solid → shell → face → wire → edge → vertex` 的“首个非空档”返回；仅当
 *      Base 的 compound 是同质（只有一个档非空）时才与 FreeCAD TopoDS_Iterator
 *      的枚举序一致。混合 compound → 静态拒绝，保持对象自身 L3′（shape-asset）。
 *   4. 按 FreeCAD 同款 flags 规则解析 items（分号分隔的 int 或 slice），负索引 /
 *      slice 归一化后逐项验证落在 childCount 内；越界/空选/语法不合法 → 静态拒绝。
 *   5. 通过后才由 feature-translate 发射 `cad.childShapes(Base)[idx]`
 *      （多项选中时逐项取子件再 `cad.compound`）。
 */
import type { FcstdDocument, FcstdObject } from './document.js';
import { shapeBrpFile } from './external-geo.js';

export const COMPOUND_FILTER_MODULE = 'CompoundTools.CompoundFilter';
export const COMPOUND_FILTER_CLASS = '_CompoundFilter';

/** 与 faijs 0.58.0 `childShapesBrep` 相同的子件类型优先级。 */
const CHILD_KINDS = ['solid', 'shell', 'face', 'wire', 'edge', 'vertex'] as const;

/** Part::FeaturePython(Proxy=CompoundFilter) 的转换相关属性和值。 */
export interface CompoundFilterState {
  filterType: string | undefined;
  itemsRaw: string;
  invert: boolean;
  baseName: string | undefined;
}

export type CompoundFilterSelection =
  | { ok: true; indices: number[] }
  | { ok: false; reason: string };

export type CompoundFilterPlan =
  | {
    ok: true;
    baseName: string;
    /** 选中的 0 基子件序号（升序、去重，等同 FreeCAD flags 扫描顺序）。 */
    selected: number[];
    /** Base 保存态的直接子件数（用于诊断/统计）。 */
    baseChildCount: number;
    /** Base 保存态的形状类型与子件档（诊断用）。 */
    baseShapeType: string;
    childKind: string | null;
    /**
     * faijs `cad.import_brep` 单 solid 解包导致 BaseVar 运行时是 solid，而
     * FreeCAD 保存态 Base 是「单 solid 的 compound」且唯一直接子件就是该
     * solid：FreeCAD 选中的 child0 即 solid 本身，与 faijs childShapes(solid)
     * 返回 shell 不符。此标志置位时发射 `cad.clone(BaseVar)`（几何等同该 solid）。
     */
    selectBaseSelf?: boolean;
    /**
     * Base 保存态本身就是一个 solid（如 `Cut_child0`）：运行时 BaseVar 可能仍是
     * solid（import_brep 解包 / 原生建模 op 返回 solid）也可能被原生布尔等包成
     * 「单 solid 的 compound」。发射前先统一规范化：
     *   baseSolid = cad.childShapes(cad.compound({members:[BaseVar]}))[0]
     * 得到确定性的 solid，再在其上 `cad.childShapes(baseSolid)[idx]` 取 FreeCAD
     * 直接子件（solid→shell）。
     */
    preNormalizeSolid?: boolean;
  }
  | { ok: false; reason: string };

export interface CompoundFilterPlanKernel {
  fromBREP(text: string): number;
  getSubShapes(shape: number, type: string): number[];
  /** occt-wasm `iterShapes`（TopoDS_Iterator 直接子件，保持存储序）。 */
  iterShapes(shape: number): number[];
  getShapeType?(shape: number): string;
  shapeType?(shape: number): string;
  release(shape: number): void;
}

function propChildValue(obj: FcstdObject, prop: string): string | undefined {
  return obj.properties.get(prop)?.children[0]?.attributes['value'];
}

/** 读 Proxy module/class：严格匹配 CompoundTools.CompoundFilter._CompoundFilter。 */
export function isCompoundFilterProxy(obj: FcstdObject): boolean {
  if (obj.type !== 'Part::FeaturePython') return false;
  const attrs = obj.properties.get('Proxy')?.children[0]?.attributes;
  return attrs?.['module'] === COMPOUND_FILTER_MODULE && attrs?.['class'] === COMPOUND_FILTER_CLASS;
}

/**
 * 读 FilterType（App::PropertyEnumeration）：FreeCAD 归档两种形态都见得到——
 * `<Integer value="1" CustomEnum="true"/><CustomEnumList><Enum value="…"/>…` 或
 * 直接 `<Enum value="…"/>`。
 */
function readFilterType(obj: FcstdObject): string | undefined {
  const kids = obj.properties.get('FilterType')?.children ?? [];
  if (kids.length === 0) return undefined;
  const rawEnum = kids.find((k) => k.tagName === 'Enum' || k.tagName === 'String')?.attributes['value'];
  if (rawEnum !== undefined) return rawEnum;
  const idxRaw = kids.find((k) => k.tagName === 'Integer')?.attributes['value'];
  const list = kids.find((k) => k.tagName === 'CustomEnumList');
  const choices = (list?.children ?? []).map((c) => c.attributes['value']).filter((v): v is string => v !== undefined);
  if (idxRaw !== undefined && choices.length > 0) {
    const i = Number(idxRaw);
    if (Number.isInteger(i) && i >= 0 && i < choices.length) return choices[i];
  }
  return undefined;
}

/** 读 CompoundFilter 状态；不是该代理返回 undefined。 */
export function readCompoundFilterState(obj: FcstdObject): CompoundFilterState | undefined {
  if (!isCompoundFilterProxy(obj)) return undefined;
  return {
    filterType: readFilterType(obj),
    itemsRaw: propChildValue(obj, 'items') ?? '',
    invert: propChildValue(obj, 'Invert') === 'true',
    baseName: propChildValue(obj, 'Base'),
  };
}

function parseIntToken(text: string): number | undefined {
  if (!/^[+-]?\d+$/.test(text.trim())) return undefined;
  const n = Number(text.trim());
  return Number.isSafeInteger(n) ? n : undefined;
}

/** Python `slice(start, stop, step).indices(len)` 归一化后的命中序号。 */
function pythonSliceIndices(token: string, len: number): { ok: true; indices: number[] } | { ok: false; reason: string } {
  const parts = token.split(':').map((p) => p.trim());
  if (parts.length < 2 || parts.length > 3) return { ok: false, reason: `compound-filter-item-bad-slice:${token}` };
  let step = 1;
  if (parts.length === 3 && parts[2] !== '') {
    const s = parseIntToken(parts[2]!);
    if (s === undefined) return { ok: false, reason: `compound-filter-item-bad-slice:${token}` };
    step = s;
  }
  if (step === 0) return { ok: false, reason: `compound-filter-item-zero-step:${token}` };

  const norm = (raw: string | undefined): number | undefined => {
    if (raw === undefined || raw === '') return undefined;
    const n = parseIntToken(raw);
    if (n === undefined) return undefined;
    return n;
  };
  const startRaw = parts[0] === '' ? undefined : norm(parts[0]);
  const stopRaw = parts[1] === '' ? undefined : norm(parts[1]);
  if ((parts[0] !== '' && startRaw === undefined) || (parts[1] !== '' && stopRaw === undefined)) {
    return { ok: false, reason: `compound-filter-item-bad-slice:${token}` };
  }

  const adjust = (i: number, low: number, high: number): number => {
    if (i < 0) { i += len; if (i < low) i = low; } else if (i > high) i = high;
    return i;
  };
  const indices: number[] = [];
  if (step > 0) {
    const start = startRaw === undefined ? 0 : adjust(startRaw, 0, len);
    const stop = stopRaw === undefined ? len : adjust(stopRaw, 0, len);
    for (let i = start; i < stop; i += step) indices.push(i);
  } else {
    const start = startRaw === undefined ? len - 1 : adjust(startRaw, -1, len - 1);
    const stop = stopRaw === undefined ? -1 : adjust(stopRaw, -1, len - 1);
    for (let i = start; i > stop; i += step) indices.push(i);
  }
  return { ok: true, indices };
}

/**
 * 逐字复刻 FreeCAD CompoundFilter.execute 的 items 解析 + Invert 规则：
 * 分号分隔；每个 token 是整数（支持负索引）或 Python 切片 `start:stop[:step]`；
 * 命中集合按 flags 数组扫描输出（升序、去重；Invert 为补集）。
 */
export function resolveCompoundFilterSelection(
  itemsRaw: string,
  childCount: number,
  invert: boolean,
): CompoundFilterSelection {
  if (!Number.isInteger(childCount) || childCount < 0) {
    return { ok: false, reason: `compound-filter-bad-child-count:${childCount}` };
  }
  const flags = new Array<boolean>(childCount).fill(false);
  const tokens = itemsRaw.split(';');
  for (const tokenRaw of tokens) {
    const token = tokenRaw.trim();
    if (token === '') {
      // FreeCAD int('') / slice 空 token：无有效项。空串整体按“空选择”处理，
      // 由下方 empty-selection 静态拒绝（保持 fail-closed）。
      continue;
    }
    if (token.includes(':')) {
      const sl = pythonSliceIndices(token, childCount);
      if (!sl.ok) return sl;
      for (const i of sl.indices) flags[i] = true;
    } else {
      const n = parseIntToken(token);
      if (n === undefined) return { ok: false, reason: `compound-filter-item-not-integer:${token}` };
      const i = n < 0 ? n + childCount : n;
      if (i < 0 || i >= childCount) {
        return { ok: false, reason: `compound-filter-item-out-of-range:${n}>=${childCount}` };
      }
      flags[i] = true;
    }
  }
  const selected: number[] = [];
  for (let i = 0; i < childCount; i++) {
    const hit = invert ? !flags[i] : flags[i];
    if (hit) selected.push(i);
  }
  if (selected.length === 0) return { ok: false, reason: 'compound-filter-empty-selection' };
  return { ok: true, indices: selected };
}

function shapeTypeOf(kernel: CompoundFilterPlanKernel, h: number): string {
  const raw = kernel.shapeType ? kernel.shapeType(h) : kernel.getShapeType ? kernel.getShapeType(h) : 'compound';
  return String(raw).toLowerCase();
}

/** 子件档：compound 是唯一有歧义的一档（见 childShapesBrep 注释）。 */
function directChildKindsOf(type: string): readonly string[] {
  switch (type) {
    case 'compsolid': return ['solid'];
    case 'solid': return ['shell'];
    case 'shell': return ['face'];
    case 'face': return ['wire'];
    case 'wire': return ['edge'];
    case 'edge': return ['vertex'];
    default: return CHILD_KINDS;
  }
}

/**
 * 转换期预分析：对每个 _CompoundFilter 产出静态计划（ok 才允许翻译）。
 * `members` 为 FCStd 归档成员表（file → bytes）。
 */
export function computeCompoundFilterPlans(
  doc: FcstdDocument,
  members: ReadonlyMap<string, Uint8Array>,
  kernel: CompoundFilterPlanKernel,
): Map<string, CompoundFilterPlan> {
  const plans = new Map<string, CompoundFilterPlan>();
  const byName = new Map(doc.objects.map((o) => [o.name, o]));
  for (const obj of doc.objects) {
    const state = readCompoundFilterState(obj);
    if (!state) continue;
    const fail = (reason: string): void => { plans.set(obj.name, { ok: false, reason }); };
    if (state.filterType !== 'specific items') {
      fail(`compound-filter-unsupported-filter-type:${state.filterType ?? 'unknown'}`);
      continue;
    }
    if (!state.baseName) { fail('compound-filter-missing-base'); continue; }
    const baseObj = byName.get(state.baseName);
    if (!baseObj) { fail(`compound-filter-base-missing-object:${state.baseName}`); continue; }
    const brpFile = shapeBrpFile(baseObj);
    const brpBytes = brpFile ? members.get(brpFile) : undefined;
    if (brpBytes === undefined || brpBytes.length === 0) {
      fail(`compound-filter-base-shape-unavailable:${state.baseName}`);
      continue;
    }
    let h: number | undefined;
    let directChildren: number[] = [];
    try {
      h = kernel.fromBREP(new TextDecoder().decode(brpBytes));
      const type = shapeTypeOf(kernel, h);
      // FreeCAD `Shape.childShapes()` = TopoDS_Iterator：直接子件、保持存储序。
      // occt-wasm 的 `iterShapes` 正是同一语义（getSubShapes 是递归去重的，
      // 会把复合体的壳/面/线/点全部列出，不能用来数直接子件）。
      directChildren = kernel.iterShapes(h);
      if (directChildren.length === 0) {
        fail(`compound-filter-base-has-no-children:${state.baseName}:${type}`);
        continue;
      }
      const childTypes = directChildren.map((c) => shapeTypeOf(kernel, c));
      const distinct = [...new Set(childTypes)];
      if (distinct.length > 1) {
        fail(`compound-filter-mixed-base-shape:${distinct.join('+')}`);
        continue;
      }
      const childKind = distinct[0]!;
      if (!(CHILD_KINDS as readonly string[]).includes(childKind)) {
        // 直接子件是 nested compound / compsolid / 未知类型：faijs 0.58.0
        // childShapes 按类型档递归取子件，无法保序复刻，静态拒绝。
        fail(`compound-filter-base-child-kind-unsupported:${type}->${childKind}`);
        continue;
      }
      // faijs 0.58.0 `cad.import_brep` 经 loadBrep/finishLoadedBrep 会把
      // 「恰好含 1 个 solid 的 compound」解包成该 solid（0 solid 的非实体保持
      // 原 top；多 solid 用 multiSolid:'all' 保留 compound）。因此 BaseVar 的
      // 运行时形状未必等于 Base 保存态 .brp 的顶层类型；静态展开必须按解包后
      // 的有效句柄口径核对，否则会选择性错层（如对 solid 取 childShapes 得到
      // shell 而非 FreeCAD 保存态 compound 的直接子件 solid）。
      const solids = kernel.getSubShapes(h, 'solid');
      if (type === 'compound' && solids.length === 1) {
        const onlyChild = directChildren[0]!;
        const unwrappedSingleSolid = directChildren.length === 1 && childKind === 'solid';
        if (!unwrappedSingleSolid) {
          // import_brep 只解包出那一个 solid、丢弃 compound 其余子件，无法复刻
          // FreeCAD 对原 compound 的 childShapes 列表。
          fail(`compound-filter-base-single-solid-compound-extra-children:${directChildren.length}`);
          continue;
        }
        void onlyChild;
        // FreeCAD 直接子件表 = [该 solid]；items 只能选中 0。选中时输出就是
        // 解包后的 solid 本身 → selectBaseSelf（发射 cad.clone(BaseVar)）。
        const sel = resolveCompoundFilterSelection(state.itemsRaw, 1, state.invert);
        if (!sel.ok) { fail(sel.reason); continue; }
        if (sel.indices.length !== 1 || sel.indices[0] !== 0) {
          fail('compound-filter-unwrapped-single-solid-selection-unsupported');
          continue;
        }
        plans.set(obj.name, {
          ok: true,
          baseName: state.baseName,
          selected: [0],
          baseChildCount: 1,
          baseShapeType: type,
          childKind: 'solid',
          selectBaseSelf: true,
        });
        continue;
      }
      // 有效运行时 Base 句柄：solid 保存态经「compound 包裹 → 取 solid」规范化后
      // 与保存态同型；其余类型按保存态顶层口径核对。
      let effH = h;
      let effType = type;
      let preNormalizeSolid = false;
      if (type === 'solid' && solids.length === 1) {
        effH = solids[0]!;
        effType = shapeTypeOf(kernel, effH);
        preNormalizeSolid = true;
      }
      // 再按 faijs 0.58.0 childShapesBrep 的选取口径核对：非 compound 取
      // directChildKinds(effType)；compound 取 CHILD_KINDS 首档。类型/数量必须
      // 与 FreeCAD 直接子件一致，才允许发射 `cad.childShapes(Base)[idx]`。
      let faijsKind: string | null = null;
      if (effType === 'compound' || !['compsolid', 'solid', 'shell', 'face', 'wire', 'edge'].includes(effType)) {
        for (const k of CHILD_KINDS) {
          if (kernel.getSubShapes(effH, k).length > 0) { faijsKind = k; break; }
        }
      } else {
        faijsKind = directChildKindsOf(effType)[0] ?? null;
      }
      const faijsCount = faijsKind ? kernel.getSubShapes(effH, faijsKind).length : 0;
      if (faijsKind !== childKind || faijsCount !== directChildren.length) {
        fail(`compound-filter-faijs-child-mismatch:${type}->${effType}:direct=${childKind}x${directChildren.length},faijs=${faijsKind ?? 'none'}x${faijsCount}`);
        continue;
      }
      const childCount = directChildren.length;
      const sel = resolveCompoundFilterSelection(state.itemsRaw, childCount, state.invert);
      if (!sel.ok) { fail(sel.reason); continue; }
      plans.set(obj.name, {
        ok: true,
        baseName: state.baseName,
        selected: sel.indices,
        baseChildCount: childCount,
        baseShapeType: type,
        childKind,
        ...(preNormalizeSolid ? { preNormalizeSolid: true } : {}),
      });
    } catch (e) {
      fail(`compound-filter-base-shape-unreadable:${state.baseName}:${e instanceof Error ? e.message : String(e)}`);
    } finally {
      for (const c of directChildren) {
        try { kernel.release(c); } catch { /* best-effort */ }
      }
      if (h !== undefined) {
        try { kernel.release(h); } catch { /* best-effort */ }
      }
    }
  }
  return plans;
}
