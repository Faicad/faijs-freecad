/**
 * Python proxy 重放骨架（`docs/plans/2026-12-23-python-proxy-l2-replay-plan.md` §4）。
 *
 * 本模块只做**静态判定**：把 FCStd 里 `Part::FeaturePython` 的
 * `Proxy`（`App::PropertyPythonObject`）解成 `{module, class, data}`，按类做属性契约
 * 校验，返回「可重放（ready）/ 静态判不了（unsupported）」。
 *
 * 它**不发射任何几何**：真正的 `cad.*` 语句由 `src/feature-translate.ts` 的接线点
 * 在 `ready` 时发射。当前 P0 的几何接线被 faijs 侧的 `childOf` op 阻塞
 * （见计划 §7.1），因此本模块的 `ready` 判定已可用于单测与账本，但接线保持关闭。
 *
 * 纪律（AGENTS.md）：
 *   - 不执行 Python、不跑内核、不做运行期兜底；
 *   - 状态不是 JSON / 缺字段 / 枚举不在白名单 ⇒ 明确 `unsupported` + reason，
 *     **不得**静默忽略字段后继续；
 *   - `unsupported` 由调用方保持既有 L3′ 认证路径（当前行为），不得改成运行期修补。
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
  // `value="<index>" CustomEnum="true"`，最后一个子节点带枚举字符串
  // （实测 01.FCStd 的 Mode：{"value":"1"} … {"value":"Standard"}）。
  const kids = obj.properties.get(name)?.children ?? [];
  const last = kids.at(-1)?.attributes['value'];
  return last ? last : undefined;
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
}

/**
 * P0 支持表。`draftobjects.array.Array` / `clone.Clone` / `shapestring.ShapeString`
 * 已有等价发射，**不列入**（避免双重实现），见计划 §4.4(f)。
 */
export const REPLAY_SPECS: readonly ReplaySpec[] = [
  {
    module: 'BOPTools.SplitFeatures',
    class: 'FeatureSlice',
    required: ['Base', 'Tools'],
    modes: ['Standard'],
  },
  {
    module: 'BOPTools.SplitFeatures',
    class: 'FeatureBooleanFragments',
    required: ['Objects'],
    modes: ['Standard'],
  },
  {
    module: 'BOPTools.JoinFeatures',
    class: 'FeatureConnect',
    required: ['Base', 'Tools'],
    modes: ['Standard'],
  },
];

export function specFor(state: ProxyState): ReplaySpec | undefined {
  return REPLAY_SPECS.find((s) => s.module === state.module && s.class === state.class);
}

export type ReplayPlan =
  | { kind: 'ready'; spec: ReplaySpec; base?: string; tools: string[]; objects: string[] }
  | { kind: 'unsupported'; reason: string };

/**
 * 静态判定某个 proxy 是否可以重放。
 *
 * @param obj 文档对象
 * @param referencedByFilter 该对象是否被任意 `_CompoundFilter.Base` 引用。
 *   一旦被引用，就需要按序号取子件（faijs 侧尚无该 op，计划 §7.1）⇒ 不重放，
 *   保持既有 L3′ 路径。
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
  // Tolerance 非零 ⇒ 需要 fuzzy 语义，`cad.split` 当前不接收容差 ⇒ 显式 blocked。
  const tol = propNum(obj, 'Tolerance');
  if (tol !== undefined && Math.abs(tol) > 1e-12) {
    return { kind: 'unsupported', reason: `proxy-replay-unsupported-tolerance:${read.state.class}:${tol}` };
  }
  if (referencedByFilter) {
    return { kind: 'unsupported', reason: `proxy-replay-needs-child-extraction:${read.state.class}` };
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
