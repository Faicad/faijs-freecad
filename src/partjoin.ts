/**
 * W8（2027-01-02）：Part JoinFeatures._PartJoinFeature（FreeCAD v0.16 遗留代理）转换期计划。
 *
 * 源码依据（FreeCAD `src/Mod/Part/JoinFeatures.py`）：
 *   if Mode == "bypass": rst = Part.makeCompound([Base.Shape, Tool.Shape])
 *   else:
 *     cut1 = shapeOfMaxVol(Base.Shape.cut(Tool.Shape))
 *     Connect: cut2 = shapeOfMaxVol(Tool.Shape.cut(Base.Shape));
 *              rst = cut1.multiFuse([cut2, Tool.Shape.common(Base.Shape)])
 *     Embed:   rst = cut1.fuse(Tool.Shape)
 *     Cutout:  rst = cut1
 *   if obj.Refine: rst = rst.removeSplitter()
 *
 * shapeOfMaxVol(compound) 在 `ShapeType == 'Compound'` 时遍历直接子件按体积取最大
 * （并列 1e-8 内抛 ValueError），否则原样返回。这是**运行期几何选择**；转换期用同一
 * occt 内核在 Base/Tool 保存态 `.brp` 上执行同款 cut，得到与 FreeCAD 当时相同的子件
 * 体积表与序号，再把「取第 index 个子件」静态发射为
 *   compound({members:[cutVar]}) → childShapes(tmp)[index]
 * （单成员 compound 包装无论运行态 cutVar 是 solid 还是 compound-of-solids 都得到
 * 确定性的第 index 个 solid；index 静态固定，无运行期试探）。
 *
 * 语料唯一实例 library/095：Connect，cut1 = Base−Tool 为 2 solid（取 idx0），
 * cut2 = Tool−Base 为 3 solid（取 idx0）。候选最终经等价门禁认证：本机 occt-wasm 与
 * FreeCAD 保存态布尔容差差 ~1e-7，门禁失败即按铁律冻结回 L3′ shape-asset。
 */
import type { FcstdDocument, FcstdObject } from './document.js';
import { shapeBrpFile } from './external-geo.js';

export const PART_JOIN_MODULE = 'JoinFeatures';
export const PART_JOIN_CLASS = '_PartJoinFeature';

export type MaxVolStep =
  | { kind: 'shape' }            // FreeCAD cut 结果不是 Compound：shapeOfMaxVol 原样返回
  | { kind: 'child'; index: number }; // Compound：取体积最大的直接子件（0 基序号）

export type PartJoinPlan =
  | { ok: true; cut1: MaxVolStep; cut2?: MaxVolStep }
  | { ok: false; reason: string };

export interface PartJoinPlanKernel {
  fromBREP(text: string): number;
  cut(a: number, b: number): number;
  getShapeType(shape: number): string;
  getSubShapes(shape: number, type: string): number[];
  getVolume(shape: number): number;
  release(shape: number): void;
}

export function isPartJoinProxy(obj: FcstdObject): boolean {
  const attrs = obj.properties.get('Proxy')?.children[0]?.attributes;
  return obj.type === 'Part::FeaturePython'
    && attrs?.['module'] === PART_JOIN_MODULE && attrs?.['class'] === PART_JOIN_CLASS;
}

export function readPartJoinMode(obj: FcstdObject): string | undefined {
  const kids = obj.properties.get('Mode')?.children ?? [];
  if (kids.length === 0) return undefined;
  const direct = kids.find((k) => k.tagName === 'Enum' || k.tagName === 'String')?.attributes['value'];
  if (direct !== undefined) return direct;
  const idxRaw = kids.find((k) => k.tagName === 'Integer')?.attributes['value'];
  const list = kids.find((k) => k.tagName === 'CustomEnumList');
  const choices = (list?.children ?? []).map((c) => c.attributes['value']).filter((v): v is string => v !== undefined);
  if (idxRaw !== undefined && choices.length > 0) {
    const i = Number(idxRaw);
    if (Number.isInteger(i) && i >= 0 && i < choices.length) return choices[i];
  }
  return undefined;
}

function maxVolStepOf(cutShape: number, kernel: PartJoinPlanKernel): MaxVolStep | string {
  const type = kernel.getShapeType(cutShape);
  if (type !== 'compound') return { kind: 'shape' };
  const children = kernel.getSubShapes(cutShape, 'solid');
  if (children.length === 0) return 'cut-compound-without-solid';
  let maxIdx = 0;
  let maxVol = -Infinity;
  let ties = 0;
  const vols = children.map((c) => kernel.getVolume(c));
  for (let i = 0; i < vols.length; i++) {
    if (vols[i]! > maxVol + 1e-8) {
      maxVol = vols[i]!;
      maxIdx = i;
      ties = 1;
    } else if (Math.abs(vols[i]! - maxVol) <= 1e-8) {
      ties++;
    }
  }
  if (ties > 1) return 'equal-volumes';
  return { kind: 'child', index: maxIdx };
}

export function computePartJoinPlans(
  doc: FcstdDocument,
  members: ReadonlyMap<string, Uint8Array>,
  kernel: PartJoinPlanKernel,
): Map<string, PartJoinPlan> {
  const out = new Map<string, PartJoinPlan>();
  const byName = new Map(doc.objects.map((o) => [o.name, o]));
  for (const obj of doc.objects) {
    if (!isPartJoinProxy(obj)) continue;
    const mode = readPartJoinMode(obj);
    if (mode === 'bypass') { out.set(obj.name, { ok: true, cut1: { kind: 'shape' } }); continue; }
    if (mode !== 'Connect' && mode !== 'Embed' && mode !== 'Cutout') {
      out.set(obj.name, { ok: false, reason: `unsupported-mode:${mode ?? 'none'}` });
      continue;
    }
    const baseName = obj.properties.get('Base')?.children[0]?.attributes['value'];
    const toolName = obj.properties.get('Tool')?.children[0]?.attributes['value'];
    const files: { name: string; bytes: Uint8Array }[] = [];
    let fail: string | undefined;
    for (const [role, nm] of [['base', baseName], ['tool', toolName]] as const) {
      const o = nm ? byName.get(nm) : undefined;
      const f = o ? shapeBrpFile(o) : undefined;
      const b = f ? members.get(f) : undefined;
      if (!b || b.length === 0) { fail = `${role}-shape-missing:${nm ?? 'none'}`; break; }
      files.push({ name: role, bytes: b });
    }
    if (fail !== undefined) { out.set(obj.name, { ok: false, reason: fail }); continue; }
    let hb: number | undefined;
    let ht: number | undefined;
    let hc1: number | undefined;
    let hc2: number | undefined;
    try {
      hb = kernel.fromBREP(new TextDecoder().decode(files[0]!.bytes));
      ht = kernel.fromBREP(new TextDecoder().decode(files[1]!.bytes));
      hc1 = kernel.cut(hb, ht);
      const s1 = maxVolStepOf(hc1, kernel);
      if (typeof s1 === 'string') { out.set(obj.name, { ok: false, reason: `cut1:${s1}` }); continue; }
      if (mode === 'Connect') {
        hc2 = kernel.cut(ht, hb);
        const s2 = maxVolStepOf(hc2, kernel);
        if (typeof s2 === 'string') { out.set(obj.name, { ok: false, reason: `cut2:${s2}` }); continue; }
        out.set(obj.name, { ok: true, cut1: s1, cut2: s2 });
      } else {
        out.set(obj.name, { ok: true, cut1: s1 });
      }
    } catch (e) {
      out.set(obj.name, { ok: false, reason: `kernel-error:${e instanceof Error ? e.message : String(e)}` });
    } finally {
      for (const h of [hc1, hc2, hb, ht]) if (h !== undefined) { try { kernel.release(h); } catch { /* best effort */ } }
    }
  }
  return out;
}
