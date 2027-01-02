/**
 * W10（2027-01-02）：ArchPanel._Panel 转换期静态计划。
 *
 * 源码依据（FreeCAD `src/Mod/BIM/ArchPanel.py`）：
 *   - `execute()` 首先 `if self.clone(obj): return`：CloneOf 指向同类型 ArchPanel 时，
 *     克隆源 Shape 并把自身 Placement 作为对象 Placement。
 *   - 否则 Base 保存态 Shape 无 solid 且含面时：
 *       `base = base.extrude(normal)`，normal 默认取 `base.Faces[0].normalAt(0, 0) * Thickness`；
 *     显式 Normal 非零时取归一化 Normal * Thickness；
 *     `Sheets > 1` 时把同一个 ext0 沿归一化 normal 平移 `i * Thickness`，再 compound；
 *     `Offset != 0` 平移偏移、WaveLength/WaveHeight 非零走波纹分支、Material 非空走分层分支。
 *   - 最后 `processSubShapes`（无 Additions/Subtractions/Axis/Host 时恒等），单 solid 走
 *     `removeSplitter()`，多 solid compound 原样写入；对象 Placement 由 codegen M8.3 施加。
 *
 * 语料（library2/013）：
 *   - Panel    Base=DWire（单面），Normal=(0,0,1)，Thickness=18，Sheets=2 -> 两层 compound；
 *   - Panel001 Base=DWire001（单面），Normal=(0,0,0) 自动面法向，Thickness=18，Sheets=1；
 *   - Panel002 CloneOf=Panel001 -> clone + 自身 Placement。
 * 所有样本无 Offset/Wave/Material/Additions/Subtractions/Axis/Host。
 *
 * 本模块仅静态读属性与保存态 Base `.brp`（同一 occt 内核取单面及法向，无任何候选运行期尝试）；
 * 任何条件不满足一律返回失败，由调用方保持 L3′ shape-asset。
 */
import type { FcstdDocument, FcstdObject } from './document.js';
import { shapeBrpFile } from './external-geo.js';

export const ARCH_PANEL_MODULE = 'ArchPanel';

export type ArchPanelPlan =
  | { ok: true; kind: 'clone'; cloneOfName: string }
  | {
      ok: true;
      kind: 'extrude';
      baseName: string;
      /** 归一化外积方向（自动法向来自保存态单面 normalAt(0,0)）。 */
      normal: [number, number, number];
      thickness: number;
      sheets: number;
    }
  | { ok: false; reason: string };

export interface ArchPanelPlanKernel {
  fromBREP(text: string): number;
  getSubShapes(shape: number, type: string): number[];
  surfaceNormal(shape: number, u: number, v: number): { x: number; y: number; z: number };
  release(shape: number): void;
}

export function isArchPanelProxy(obj: FcstdObject): boolean {
  const attrs = obj.properties.get('Proxy')?.children[0]?.attributes;
  return obj.type === 'Part::FeaturePython' &&
    attrs?.['module'] === ARCH_PANEL_MODULE && attrs?.['class'] === '_Panel';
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

function propNumber(obj: FcstdObject, name: string): number | undefined {
  const raw = obj.properties.get(name)?.children[0]?.attributes['value'];
  if (raw === undefined) return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

function propVector(obj: FcstdObject, name: string): [number, number, number] | undefined {
  const a = obj.properties.get(name)?.children[0]?.attributes;
  if (!a) return undefined;
  const x = Number(a['valueX']), y = Number(a['valueY']), z = Number(a['valueZ']);
  if (![x, y, z].every(Number.isFinite)) return undefined;
  return [x, y, z];
}

function normalize3(v: [number, number, number]): [number, number, number] | undefined {
  const mag = Math.hypot(v[0], v[1], v[2]);
  if (!Number.isFinite(mag) || mag < 1e-12) return undefined;
  return [v[0] / mag, v[1] / mag, v[2] / mag];
}

export function analyzeArchPanel(
  obj: FcstdObject,
  byName: ReadonlyMap<string, FcstdObject>,
  members: ReadonlyMap<string, Uint8Array>,
  kernel: ArchPanelPlanKernel,
): ArchPanelPlan {
  // ArchComponent.clone(): CloneOf 指向同类型 ArchPanel 时优先于 Base 几何分支短路。
  const cloneOfName = propLink(obj, 'CloneOf');
  if (cloneOfName !== undefined) {
    const cloneObj = byName.get(cloneOfName);
    if (!cloneObj) return { ok: false, reason: `missing-clone-source:${cloneOfName}` };
    if (cloneOfName === obj.name) return { ok: false, reason: 'self-clone' };
    if (!isArchPanelProxy(cloneObj)) return { ok: false, reason: 'cloneof-type-unsupported' };
    return { ok: true, kind: 'clone', cloneOfName };
  }

  if (propLinkList(obj, 'Additions').length > 0) return { ok: false, reason: 'additions-unsupported' };
  if (propLinkList(obj, 'Subtractions').length > 0) return { ok: false, reason: 'subtractions-unsupported' };
  if (propLink(obj, 'Axis') !== undefined) return { ok: false, reason: 'axis-unsupported' };
  if (propLink(obj, 'Material') !== undefined) return { ok: false, reason: 'material-layers-unsupported' };
  for (const other of byName.values()) {
    if (other.name === obj.name) continue;
    if (propLink(other, 'Host') === obj.name || propLinkList(other, 'Hosts').includes(obj.name)) {
      return { ok: false, reason: 'hosted-subtractions-unsupported' };
    }
  }

  const thickness = propNumber(obj, 'Thickness');
  if (thickness === undefined || thickness <= 0) return { ok: false, reason: 'invalid-thickness' };
  const sheetsRaw = propNumber(obj, 'Sheets');
  const sheets = sheetsRaw === undefined ? 1 : sheetsRaw;
  if (!Number.isInteger(sheets) || sheets < 1) return { ok: false, reason: 'invalid-sheets' };
  const offset = propNumber(obj, 'Offset') ?? 0;
  if (Math.abs(offset) > 1e-12) return { ok: false, reason: 'offset-unsupported' };
  const waveLength = propNumber(obj, 'WaveLength') ?? 0;
  const waveHeight = propNumber(obj, 'WaveHeight') ?? 0;
  if (Math.abs(waveLength) > 1e-12 || Math.abs(waveHeight) > 1e-12) {
    return { ok: false, reason: 'wave-unsupported' };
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
    if (solids.length > 0) return { ok: false, reason: 'base-has-solids-unsupported' };
    const faces = kernel.getSubShapes(h, 'face');
    if (faces.length !== 1) return { ok: false, reason: `base-face-count:${faces.length}` };

    const explicit = propVector(obj, 'Normal');
    let normal: [number, number, number] | undefined;
    if (explicit && Math.hypot(explicit[0], explicit[1], explicit[2]) > 1e-12) {
      normal = normalize3(explicit);
    } else {
      const n = kernel.surfaceNormal(faces[0]!, 0, 0);
      normal = normalize3([n.x, n.y, n.z]);
    }
    if (!normal) return { ok: false, reason: 'normal-unavailable' };
    return { ok: true, kind: 'extrude', baseName, normal, thickness, sheets };
  } finally {
    try { kernel.release(h); } catch { /* release best-effort */ }
  }
}

/** 为文档内全部 ArchPanel._Panel 生成计划；每对象独立失败、互不影响。 */
export function computeArchPanelPlans(
  doc: FcstdDocument,
  members: ReadonlyMap<string, Uint8Array>,
  kernel: ArchPanelPlanKernel,
): Map<string, ArchPanelPlan> {
  const out = new Map<string, ArchPanelPlan>();
  const byName = new Map(doc.objects.map((o) => [o.name, o]));
  for (const obj of doc.objects) {
    if (!isArchPanelProxy(obj)) continue;
    out.set(obj.name, analyzeArchPanel(obj, byName, members, kernel));
  }
  return out;
}
