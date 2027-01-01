/**
 * Python proxy 重放骨架（`docs/plans/2026-12-23-python-proxy-l2-replay-plan.md` §4）。
 *
 * 本模块只做**静态判定**：把 FCStd 里 `Part::FeaturePython` 的
 * `Proxy`（`App::PropertyPythonObject`）解成 `{module, class, data}`，按类做属性契约
 * 校验，再核对该类参数化重放所需的 faijs 算子是否已具备，返回「可重放（ready）/
 * 重放不可用（unsupported，附原因）」。
 *
 * 它**不发射任何几何**：真正的 `cad.*` 语句由 `src/feature-translate.ts` 的接线点
 * 在 `ready` 时发射。当前 P0 各类所需的内核算子尚未齐备（见 {@link PROXY_REPLAY_CAPS}），
 * 因此返回值只是**路线信息**，不是转换终点：重放不可用的对象照常走既有
 * L1→L2→L3 路线落地（当前为 L3′ 导入），产品照常转换发货；缺的是**上游待补
 * 能力清单**（信息项），不是 block。接线保持关闭（不猜着发）。
 *
 * 纪律（AGENTS.md）：
 *   - 不执行 Python、不跑内核、不做运行期兜底；
 *   - 状态不是 JSON / 缺字段 / 枚举不在白名单 ⇒ 明确 `unsupported` + reason，
 *     **不得**静默忽略字段后继续；
 *   - `unsupported` 只表示「参数化重放不可用」：由调用方保持既有 L2/L3 路径
 *     （当前行为），不得把它写成拒发结论，也不得改成运行期修补。
 */
import type { FcstdObject } from '../document.js';

/** 解码后的 proxy 引用。 */
export interface ProxyState {
  module: string;
  class: string;
  /** `Proxy.value` 的 base64 → UTF-8 JSON（当前语料恒为 `{"Type": "..."}`）。 */
  data: Record<string, unknown>;
}

export type ProxyStateRead =
  | { ok: true; state: ProxyState }
  | { ok: false; reason: string };

function decodeBase64Utf8(b64: string): string | undefined {
  try {
    return Buffer.from(b64, 'base64').toString('utf8');
  } catch {
    return undefined;
  }
}

/**
 * 读 `Proxy` 属性。`encoded="yes"` 时 `value` 是 base64(UTF-8 JSON)；
 * 非 encoded 的情况当前语料未出现，按可读文本尝试一次 JSON 解析。
 */
export function readProxyState(obj: FcstdObject): ProxyStateRead {
  const prop = obj.properties.get('Proxy');
  const node = prop?.children[0];
  if (!node) return { ok: false, reason: 'proxy-missing' };
  const module = node.attributes['module'];
  const cls = node.attributes['class'];
  if (!module || !cls) return { ok: false, reason: 'proxy-missing-module-class' };
  const raw = node.attributes['value'] ?? '';
  const encoded = node.attributes['encoded'] === 'yes';
  const text = encoded ? decodeBase64Utf8(raw) : raw;
  if (text === undefined) return { ok: false, reason: 'proxy-state-bad-base64' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'proxy-state-not-json' };
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, reason: 'proxy-state-not-object' };
  }
  return { ok: true, state: { module, class: cls, data: parsed as Record<string, unknown> } };
}

/** 属性读取小工具（只读 XML 已解析结构，不碰几何）。 */
export function propLink(obj: FcstdObject, name: string): string | undefined {
  const v = obj.properties.get(name)?.children[0]?.attributes['value'];
  return v ? v : undefined;
}

export function propLinks(obj: FcstdObject, name: string): string[] {
  const list = obj.properties.get(name)?.children[0];
  if (!list) return [];
  const out: string[] = [];
  for (const link of list.children) {
    const v = link.attributes['value'];
    if (v) out.push(v);
  }
  return out;
}

export function propEnum(obj: FcstdObject, name: string): string | undefined {
  // FreeCAD 的 PropertyEnumeration 落盘成「若干同级子节点」：第一个带
  // `value="<index>" CustomEnum="true"`，随后是 `<CustomEnumList><Enum value="…"/>…`
  // （索引 → 字符串）；部分测试夹具把枚举字符串压成同级最后一个节点。
  // 两种形态都按索引/末节点值还原。
  const kids = obj.properties.get(name)?.children ?? [];
  if (kids.length === 0) return undefined;
  const list = kids.find((k) => k.tagName === 'CustomEnumList')
    ?? kids.find((k) => k.children.some((c) => c.tagName === 'Enum'));
  if (list) {
    const enumVals = list.children
      .filter((c) => c.tagName === 'Enum' || c.attributes['value'] !== undefined)
      .map((c) => c.attributes['value'])
      .filter((v): v is string => v !== undefined);
    const index = Number(kids[0]?.attributes['value']);
    if (Number.isInteger(index) && index >= 0 && index < enumVals.length) return enumVals[index];
    if (enumVals.length > 0) return enumVals[0];
  }
  const last = kids.at(-1)?.attributes['value'];
  return last && !/^\d+$/.test(last) ? last : undefined;
}

export function propNum(obj: FcstdObject, name: string): number | undefined {
  const v = obj.properties.get(name)?.children[0]?.attributes['value'];
  if (v === undefined) return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

export function propStr(obj: FcstdObject, name: string): string | undefined {
  const v = obj.properties.get(name)?.children[0]?.attributes['value'];
  return v;
}

/** 一类 proxy 的重放规格。 */
export interface ReplaySpec {
  module: string;
  class: string;
  /** 必需属性（缺一即 `unsupported`，reason 带字段名）。 */
  required: readonly string[];
  /** `Mode` 白名单（未列的取值 ⇒ `unsupported`）。 */
  modes?: readonly string[];
  /** 参数化重放所需的 faijs 脚本面能力键（上游待补清单，见 {@link PROXY_REPLAY_CAPS}）。 */
  caps: readonly string[];
}

/**
 * 参数化重放所需的 faijs 内核能力（**上游待补清单**）；值为该能力当前是否已具备。
 *
 * 这是信息项，不是门禁：`false` 只说明「参数化重放还发不出来」，对象照 L1→L2→L3
 * 落地。事实来源：`@faicad/faijs` 0.53.2（2026-12-24 实测）+ FreeCAD 26.3 的
 * `Mod/Part/BOPTools/SplitAPI.py` / `JoinAPI.py` 语义。上游补齐一项就在此置 `true`，
 * converter 不得据此「猜着发」。
 */
export const PROXY_REPLAY_CAPS: Record<string, boolean> = {
  // SplitAPI.slice(Standard)：generalFuse + piecesFromSource；faijs `split` 走
  // BOPAlgo_Splitter，且默认丢弃零面积退化件（ship 实证：第 3 个 child 丢失）。
  'cad.split(degenerate-preserving)': false,
  // 取 compound 顶层子件的**真实** TopoDS_Iterator 序。0.53.2 的 `cad.childShapes`
  // 对 compound 按 solid/shell/face/wire/edge/vertex 各档拼接，混杂子件序不保证。
  'cad.childShapes(direct-children)': false,
  // generalFuse(objects) 的全单元输出（含各 source 的碎片），不等于 split(fuseAll(...))。
  'cad.booleanFragments': false,
  // JoinAPI.connect 的「保留最大悬垂件 + 相触相交件」启发式。
  'cad.connect': false,
};

/** 能力键的人类可读说明（写进 reason，便于逐项追踪上游待补项）。 */
const CAP_LABELS: Readonly<Record<string, string>> = {
  'cad.split(degenerate-preserving)': 'split keeps degenerate fragments and enumerates direct children in TopoDS order',
  'cad.childShapes(direct-children)': 'compound top-level child enumeration in TopoDS_Iterator order',
  'cad.booleanFragments': 'generalFuse pieces over an arbitrary object list (not expressible as split(fuseAll(objects), objects))',
  'cad.connect': 'connect heuristic (largest dangling piece per source + touching intersection pieces)',
};

/**
 * P0 支持表。`draftobjects.array.Array` / `clone.Clone` / `shapestring.ShapeString`
 * 已有等价发射，**不列入**（避免双重实现），见计划 §4.4(f)。
 */
export const REPLAY_SPECS: readonly ReplaySpec[] = [
  {
    module: 'BOPTools.SplitFeatures',
    class: 'FeatureSlice',
    required: ['Base', 'Tools', 'Mode', 'Tolerance'],
    // 实测 fixtures/qq 全部是 'Split'（splitAggregates：wire/shell 也在交点切开），
    // 'Standard' 未在语料出现；两者都依赖内核 split 语义对齐（见 caps）。
    modes: ['Standard', 'Split'],
    caps: ['cad.split(degenerate-preserving)', 'cad.childShapes(direct-children)'],
  },
  {
    module: 'BOPTools.SplitFeatures',
    class: 'FeatureBooleanFragments',
    required: ['Objects', 'Mode', 'Tolerance'],
    modes: ['Standard'],
    caps: ['cad.booleanFragments'],
  },
  {
    // FreeCAD `FeatureConnect` 的属性是 Objects(LinkList) + Refine(Bool) + Tolerance(Length)，
    // **没有** Mode/Base/Tools（JoinFeatures.py 的 FeatureConnect.__init__/execute）。
    module: 'BOPTools.JoinFeatures',
    class: 'FeatureConnect',
    required: ['Objects', 'Refine', 'Tolerance'],
    caps: ['cad.connect'],
  },
];

/** 该类参数化重放还缺哪些上游能力（空数组 = 只待接线）。 */
export function pendingCaps(spec: ReplaySpec): string[] {
  return spec.caps.filter((c) => PROXY_REPLAY_CAPS[c] === false);
}

export function specFor(state: ProxyState): ReplaySpec | undefined {
  return REPLAY_SPECS.find((s) => s.module === state.module && s.class === state.class);
}

export type ReplayPlan =
  | { kind: 'ready'; spec: ReplaySpec; base?: string; tools: string[]; objects: string[] }
  | { kind: 'unsupported'; reason: string };

/**
 * 静态判定某个 proxy 是否可以重放。
 *
 * 判定顺序（任一不过即 `unsupported`，reason 指向**第一个**不满足项）：
 *   ① Proxy 状态可解 → ② 类在支持表 → ③ 属性契约齐全 → ④ `Mode` 在白名单
 *   → ⑤ `Tolerance` 为零 → ⑥ 参数化重放所需内核能力齐备（{@link PROXY_REPLAY_CAPS}）
 *   → ⑦ 若被 `_CompoundFilter.Base` 引用，还需要按序号取子件。
 *
 * `unsupported` **不是转换终点**：它只说明该对象无法参数化重放，调用方按既有
 * L1→L2→L3 路线落地（当前为 L3′ 导入），产品照常转换发货。
 *
 * @param obj 文档对象
 * @param referencedByFilter 该对象是否被任意 `_CompoundFilter.Base` 引用。
 *   一旦被引用，就需要按序号取子件 ⇒ 不重放，走既有 L2/L3 路径。
 */
export function planProxyReplay(obj: FcstdObject, referencedByFilter: boolean): ReplayPlan {
  const read = readProxyState(obj);
  if (!read.ok) return { kind: 'unsupported', reason: read.reason };
  const spec = specFor(read.state);
  if (!spec) {
    return { kind: 'unsupported', reason: `proxy-class-not-supported:${read.state.module}.${read.state.class}` };
  }
  for (const name of spec.required) {
    const present = propLink(obj, name) !== undefined || propLinks(obj, name).length > 0;
    if (!present) return { kind: 'unsupported', reason: `proxy-replay-missing-prop:${read.state.class}:${name}` };
  }
  if (spec.modes) {
    const mode = propEnum(obj, 'Mode');
    if (mode === undefined) return { kind: 'unsupported', reason: `proxy-replay-missing-prop:${read.state.class}:Mode` };
    if (!spec.modes.includes(mode)) {
      return { kind: 'unsupported', reason: `proxy-replay-unsupported-mode:${read.state.class}:${mode}` };
    }
  }
  // Tolerance 非零 ⇒ 需要 fuzzy 语义，`cad.split` 当前不接收容差 ⇒ 重放不可用。
  const tol = propNum(obj, 'Tolerance');
  if (tol !== undefined && Math.abs(tol) > 1e-12) {
    return { kind: 'unsupported', reason: `proxy-replay-unavailable:${read.state.class}:tolerance=${tol} fuzzy split not expressible` };
  }
  // 上游待补能力清单：重放发不出来 ≠ 拒发；记下缺哪几项，对象照常走 L2/L3。
  const pending = pendingCaps(spec);
  if (pending.length > 0) {
    return {
      kind: 'unsupported',
      reason: `proxy-replay-unavailable:${read.state.class}:pending-upstream-caps=${pending.join(',')} (${pending.map((c) => CAP_LABELS[c] ?? c).join('; ')})`,
    };
  }
  if (referencedByFilter) {
    return { kind: 'unsupported', reason: `proxy-replay-unavailable:${read.state.class}:compound-child-index-selection` };
  }
  return {
    kind: 'ready',
    spec,
    base: propLink(obj, 'Base'),
    tools: propLinks(obj, 'Tools'),
    objects: propLinks(obj, 'Objects'),
  };
}

/** 收集文档里所有 `_CompoundFilter` 的 `Base` 引用（供 {@link planProxyReplay}）。 */
export function compoundFilterBases(objects: readonly FcstdObject[]): Set<string> {
  const out = new Set<string>();
  for (const obj of objects) {
    const read = readProxyState(obj);
    if (!read.ok || read.state.module !== 'CompoundTools.CompoundFilter') continue;
    const base = propLink(obj, 'Base');
    if (base) out.add(base);
  }
  return out;
}

/**
 * `CompoundFilter.items` 解析：FreeCAD 存的是**0 起**、逗号分隔的序号字符串
 * （实测 `01`：`Slice_child0.items="0"`、`Slice_child1.items="1"`，且
 * `Slice.Shape.childShapes()` 顺序 = [面积 6165.27, 897.51]，与 `cad.split`
 * 的碎片序一致 —— 见计划 §7.1 证据）。
 */
export function parseFilterItems(raw: string | undefined): number[] | undefined {
  if (raw === undefined) return undefined;
  const parts = raw.split(',').map((s) => s.trim()).filter(Boolean);
  const out: number[] = [];
  for (const p of parts) {
    const n = Number(p);
    if (!Number.isInteger(n) || n < 0) return undefined;
    out.push(n);
  }
  return out;
}
