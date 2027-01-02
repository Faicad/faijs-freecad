/**
 * W9（2027-01-02）：ArchComponent.Component 转换期静态计划。
 *
 * 源码依据（FreeCAD `src/Mod/BIM/ArchComponent.py`）：
 *   execute()：CloneOf 为空且 Base.Shape 非 null 时
 *     base_shape = Part.Shape(obj.Base.Shape); base_shape.Placement = Identity
 *     final_shape = processSubShapes(obj, base_shape, obj.Placement)  # 无 Additions/Subtractions 时为恒等
 *     applyShape(obj, final_shape, obj.Placement, allownosolid=True)
 *   applyShape()：shape.Solids 时 shape = shape.removeSplitter()，再写入 obj.Shape 并施加 Placement；
 *     非 solid 时直接写入。
 *
 * 语料（library2/011）4 个 Component：
 *   Component      Base=Fusion   Placement=identity -> 纯 solid 拷贝/refine；
 *   Component001/2 Base=Box/Box001（自带 Placement） -> 先剥离 Base 自身 Placement，再在 codegen M8.3 施加自身 Placement；
 *   Component003   Base=Array（W8 Draft Array native） -> 同上。
 * 所有样本无 CloneOf/Additions/Subtractions/Axis/Host 引用，且保存态基体都是 solid 复合体。
 *
 * 本模块只做静态属性/保存态形状判定：用同一 occt 内核读取 Base 保存态 `.brp` 并检查是否含 solid
 * （决定发射 removeSplitter 对应的 `cad.unifySameDomain` 还是纯 `cad.clone`）；
 * 不做任何运行期尝试，任何条件不满足一律返回失败由调用方保持 L3′ shape-asset。
 */
import type { FcstdDocument, FcstdObject } from './document.js';
import { shapeBrpFile } from './external-geo.js';

export const ARCH_COMPONENT_MODULE = 'ArchComponent';

export type ArchComponentPlan =
  | { ok: true; baseName: string; baseHasSolids: boolean }
  | { ok: false; reason: string };

export interface ArchComponentPlanKernel {
  fromBREP(text: string): number;
  getSubShapes(shape: number, type: string): number[];
  release(shape: number): void;
}

export function isArchComponentProxy(obj: FcstdObject): boolean {
  const attrs = obj.properties.get('Proxy')?.children[0]?.attributes;
  return obj.type === 'Part::FeaturePython' &&
    attrs?.['module'] === ARCH_COMPONENT_MODULE && attrs?.['class'] === 'Component';
}

function propLink(obj: FcstdObject, name: string): string | undefined {
  const v = obj.properties.get(name)?.children[0]?.attributes['value'];
  return typeof v === 'string' && v.length > 0 ? v : undefined;
}

function propLinkList(obj: FcstdObject, name: string): string[] {
  return (obj.properties.get(name)?.children[0]?.children ?? [])
    .map((c) => c.attributes['value'])
    .filter((v): v is string => typeof v === 'string' && v.length > 0);
}

/**
 * 检查 ArchComponent 是否落入「纯 Base 拷贝 + 自身 Placement」分支；
 * 同时用保存态 Base Shape 判定是否含 solid（Enter applyShape removeSplitter 路径）。
 */
export function analyzeArchComponent(
  obj: FcstdObject,
  byName: ReadonlyMap<string, FcstdObject>,
  members: ReadonlyMap<string, Uint8Array>,
  kernel: ArchComponentPlanKernel,
): ArchComponentPlan {
  if (propLink(obj, 'CloneOf') !== undefined) return { ok: false, reason: 'cloneof-unsupported' };
  if (propLinkList(obj, 'Additions').length > 0) return { ok: false, reason: 'additions-unsupported' };
  if (propLinkList(obj, 'Subtractions').length > 0) return { ok: false, reason: 'subtractions-unsupported' };
  if (propLink(obj, 'Axis') !== undefined) return { ok: false, reason: 'axis-unsupported' };
  for (const other of byName.values()) {
    if (other.name === obj.name) continue;
    if (propLink(other, 'Host') === obj.name || propLinkList(other, 'Hosts').includes(obj.name)) {
      return { ok: false, reason: 'hosted-subtractions-unsupported' };
    }
  }
  const baseName = propLink(obj, 'Base');
  if (!baseName) return { ok: false, reason: 'no-base' };
  const baseObj = byName.get(baseName);
  if (!baseObj) return { ok: false, reason: `missing-base:${baseName}` };
  if (baseName === obj.name) return { ok: false, reason: 'self-base' };
  const file = shapeBrpFile(baseObj);
  if (!file) return { ok: false, reason: `base-shape-missing:${baseName}` };
  const bytes = members.get(file);
  if (!bytes || bytes.length === 0) return { ok: false, reason: `base-shape-bytes-missing:${baseName}` };
  let h: number;
  try {
    h = kernel.fromBREP(new TextDecoder().decode(bytes));
  } catch (e) {
    return { ok: false, reason: `base-brep-load-failed:${baseName}:${e instanceof Error ? e.message : String(e)}` };
  }
  try {
    const solids = kernel.getSubShapes(h, 'solid');
    return { ok: true, baseName, baseHasSolids: solids.length > 0 };
  } finally {
    try { kernel.release(h); } catch { /* release best-effort */ }
  }
}

/** 为文档内全部 ArchComponent.Component 生成计划；每对象独立失败、互不影响。 */
export function computeArchComponentPlans(
  doc: FcstdDocument,
  members: ReadonlyMap<string, Uint8Array>,
  kernel: ArchComponentPlanKernel,
): Map<string, ArchComponentPlan> {
  const out = new Map<string, ArchComponentPlan>();
  const byName = new Map(doc.objects.map((o) => [o.name, o]));
  for (const obj of doc.objects) {
    if (!isArchComponentProxy(obj)) continue;
    out.set(obj.name, analyzeArchComponent(obj, byName, members, kernel));
  }
  return out;
}
