/**
 * W10（2027-01-02）：ArchStructure._Structure 转换期静态计划。
 *
 * 源码依据（FreeCAD `src/Mod/BIM/ArchStructure.py`）：
 *   - `getExtrusionData(obj)` 在 `Base.Shape.Solids` 非空时直接返回 None；
 *   - `execute()` 的 `base = obj.Base.Shape.copy()` 分支随后走 `processSubShapes`
 *     （无 Additions/Subtractions/Axis/Host 时恒等）与 `applyShape`：
 *     `shape.Solids` 时 `shape.removeSplitter()`，写入 Shape 并由对象 Placement 施加。
 *
 * 语料（library/040）唯一实例 Structure029：Base=Fusion055（保存态 PartShape5 为单 solid
 * compound，与 Structure Shape 同几何），无 CloneOf/Additions/Subtractions/Axis/Host。
 * 因此本计划只覆盖「Base 保存态含 solid 的纯拷贝/refine」分支；Base 为面/线时的
 * 长度/宽度/高度挤出、CloneOf、增删件、轴展开与 hosted 引用一律静态拒绝，保持 L3′。
 */
import type { FcstdDocument, FcstdObject } from './document.js';
import { shapeBrpFile } from './external-geo.js';

export const ARCH_STRUCTURE_MODULE = 'ArchStructure';

export type ArchStructurePlan =
  | { ok: true; baseName: string }
  | { ok: false; reason: string };

export interface ArchStructurePlanKernel {
  fromBREP(text: string): number;
  getSubShapes(shape: number, type: string): number[];
  release(shape: number): void;
}

export function isArchStructureProxy(obj: FcstdObject): boolean {
  const attrs = obj.properties.get('Proxy')?.children[0]?.attributes;
  return obj.type === 'Part::FeaturePython' &&
    attrs?.['module'] === ARCH_STRUCTURE_MODULE && attrs?.['class'] === '_Structure';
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

export function analyzeArchStructure(
  obj: FcstdObject,
  byName: ReadonlyMap<string, FcstdObject>,
  members: ReadonlyMap<string, Uint8Array>,
  kernel: ArchStructurePlanKernel,
): ArchStructurePlan {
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
    if (solids.length === 0) return { ok: false, reason: 'base-solid-required' };
    return { ok: true, baseName };
  } finally {
    try { kernel.release(h); } catch { /* release best-effort */ }
  }
}

/** 为文档内全部 ArchStructure._Structure 生成计划；每对象独立失败、互不影响。 */
export function computeArchStructurePlans(
  doc: FcstdDocument,
  members: ReadonlyMap<string, Uint8Array>,
  kernel: ArchStructurePlanKernel,
): Map<string, ArchStructurePlan> {
  const out = new Map<string, ArchStructurePlan>();
  const byName = new Map(doc.objects.map((o) => [o.name, o]));
  for (const obj of doc.objects) {
    if (!isArchStructureProxy(obj)) continue;
    out.set(obj.name, analyzeArchStructure(obj, byName, members, kernel));
  }
  return out;
}
