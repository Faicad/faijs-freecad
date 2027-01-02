/**
 * W8（2027-01-02）：ArchBuildingPart.BuildingPart 转换期静态计划。
 *
 * 源码依据（FreeCAD `src/Mod/BIM/ArchBuildingPart.py`）：
 *   shapes, _ = self.getShapes(obj)            # Draft.get_group_contents(obj.Group, walls=True)
 *   if obj.OnlySolids:  obj.Shape = Part.makeCompound([s for shape in shapes for s in shape.Solids])
 *   else:               obj.Shape = Part.makeCompound(shapes)
 *
 * 语料事实（library2/011）：
 *   - BuildingPart.Shape `.brp` 是三个 ArchComponent 子对象已定位置形状的**面复合体**
 *     （0 solid / 0 shell / 36 face / 64 edge / 40 vertex）——等价于把每个成员
 *     solid 的面逐一取出再 `Part.makeCompound`；
 *   - 该对象保存态属性表里没有 `OnlySolids`（文件来自旧版本），按 false 语义处理；
 *   - faijs `cad.compound({members: [child1, child2, child3]})` 保留各成员的 solid
 *     （10 solid / 36 face），与真值的 0 solid 计数不符 → 门禁 surface 通道失败。
 *   - 面级提取：`cad.childShapes(solid)[0]` → shell；`cad.childShapes(shell)[k]` → face
 *     （faijs 0.58.0 childShapesBrep 口径：solid→shell、shell→face；compound 同质 solids
 *     枚举序 = occt `getSubShapes(compound,'solid')` 序，与本计划的逐solid面数表同源）。
 *
 * 本模块只产出「每个成员需要取多少面」的静态配方（用同一 occt 内核读源档保存态 .brp
 * 得到），不执行任何候选探索；发射与门禁认证由 feature-translate / equivalence-gate
 * 完成。OnlySolids=true（qq/轴线，子对象全为 2D 线，冻结 Shape 为空复合体，已由
 * emptyShapeAssets 先行 preserved-only）与混合 compound 成员一律静态拒绝。
 */
import type { FcstdDocument, FcstdObject } from './document.js';
import { shapeBrpFile } from './external-geo.js';

export const BUILDING_PART_MODULE = 'ArchBuildingPart';

/** 组类对象（Draft.is_group 的静态近似）：DocumentObjectGroup 派生 + BuildingPart 等 Arch 组。 */
const ARCH_GROUP_CLASSES = new Set(['BuildingPart', 'Building', 'Floor', 'Site', 'Space', 'Project']);
const GROUP_TYPES = new Set(['App::DocumentObjectGroup', 'App::DocumentObjectGroupPython']);

export interface BuildingPartMemberPlan {
  name: string;
  /** 保存态形状顶层：solid（单 solid）或 compound-of-solids（同质多 solid 复合体）。 */
  kind: 'solid' | 'compound-of-solids';
  /** 每个 solid 的直接面数（solid 成员长度恒为 1）。 */
  faceCounts: number[];
}

export type BuildingPartPlan =
  | { ok: true; members: BuildingPartMemberPlan[] }
  | { ok: false; reason: string };

export interface BuildingPartPlanKernel {
  fromBREP(text: string): number;
  getShapeType(shape: number): string;
  getSubShapes(shape: number, type: string): number[];
  release(shape: number): void;
}

/** 读 Proxy module/class：ArchBuildingPart.BuildingPart（App::GeometryPython / FeaturePython 均可能）。 */
export function isBuildingPartProxy(obj: FcstdObject): boolean {
  const attrs = obj.properties.get('Proxy')?.children[0]?.attributes;
  return attrs?.['module'] === BUILDING_PART_MODULE && attrs?.['class'] === 'BuildingPart';
}

function propBool(obj: FcstdObject, name: string): boolean | undefined {
  const raw = obj.properties.get(name)?.children[0]?.attributes['value'];
  if (raw === undefined) return undefined;
  return raw === 'true' || raw === '1';
}

function groupLinks(obj: FcstdObject): string[] {
  return (obj.properties.get('Group')?.children[0]?.children ?? [])
    .map((c) => c.attributes['value'])
    .filter((v): v is string => typeof v === 'string' && v.length > 0);
}

function isGroupLike(obj: FcstdObject): boolean {
  if (GROUP_TYPES.has(obj.type)) return true;
  const p = obj.properties.get('Proxy')?.children[0]?.attributes;
  return p?.['module'] === BUILDING_PART_MODULE && ARCH_GROUP_CLASSES.has(p?.['class'] ?? '');
}

/**
 * Draft.get_group_contents 静态展开：递归进入组对象，叶子去重保序（首次出现序）。
 */
export function expandBuildingPartLeaves(obj: FcstdObject, byName: ReadonlyMap<string, FcstdObject>): string[] {
  const leaves: string[] = [];
  const seen = new Set<string>();
  const walk = (names: readonly string[]): void => {
    for (const n of names) {
      if (seen.has(n)) continue;
      seen.add(n);
      const child = byName.get(n);
      if (!child) continue;
      if (isGroupLike(child)) walk(groupLinks(child));
      else leaves.push(n);
    }
  };
  walk(groupLinks(obj));
  return leaves;
}

function planMemberFaces(name: string, text: string, kernel: BuildingPartPlanKernel): BuildingPartMemberPlan | string {
  let h: number;
  try {
    h = kernel.fromBREP(text);
  } catch (e) {
    return `brep-load-failed:${name}:${e instanceof Error ? e.message : String(e)}`;
  }
  try {
    const type = kernel.getShapeType(h);
    const faceCount = (s: number): number => kernel.getSubShapes(s, 'face').length;
    if (type === 'solid') {
      const n = faceCount(h);
      if (n <= 0) return `empty-solid:${name}`;
      return { name, kind: 'solid', faceCounts: [n] };
    }
    if (type === 'compound') {
      const solids = kernel.getSubShapes(h, 'solid');
      if (solids.length === 0) return `compound-without-solid:${name}`;
      const counts = solids.map(faceCount);
      if (counts.some((n) => n <= 0)) return `empty-solid:${name}`;
      // 同质证明：compound 内全部 face 都必须属于这 N 个 solid（不允许混入游离 shell/face）。
      const total = kernel.getSubShapes(h, 'face').length;
      if (counts.reduce((a, b) => a + b, 0) !== total) return `mixed-compound:${name}`;
      return { name, kind: 'compound-of-solids', faceCounts: counts };
    }
    return `unsupported-shape-type:${name}:${type}`;
  } finally {
    try { kernel.release(h); } catch { /* release best-effort */ }
  }
}

/**
 * 为文档内每个 ArchBuildingPart.BuildingPart 计算面提取配方。
 * 任一成员不可静态解析时该对象记 `{ok:false, reason}`（调用方保持既有 L3′ 路径）。
 */
export function computeBuildingPartPlans(
  doc: FcstdDocument,
  members: ReadonlyMap<string, Uint8Array>,
  kernel: BuildingPartPlanKernel,
): Map<string, BuildingPartPlan> {
  const out = new Map<string, BuildingPartPlan>();
  const byName = new Map(doc.objects.map((o) => [o.name, o]));
  for (const obj of doc.objects) {
    if (!isBuildingPartProxy(obj)) continue;
    const onlySolids = propBool(obj, 'OnlySolids');
    if (onlySolids === true) {
      out.set(obj.name, { ok: false, reason: 'onlysolids-unsupported' });
      continue;
    }
    const leaves = expandBuildingPartLeaves(obj, byName);
    if (leaves.length === 0) {
      out.set(obj.name, { ok: false, reason: 'empty-group' });
      continue;
    }
    const planMembers: BuildingPartMemberPlan[] = [];
    let failure: string | undefined;
    for (const leafName of leaves) {
      const leaf = byName.get(leafName);
      if (!leaf) { failure = `member-missing:${leafName}`; break; }
      const file = shapeBrpFile(leaf);
      if (file === undefined) continue; // 无 Shape 的成员（如 ArchMaterial 容器）FreeCAD 同样跳过
      const bytes = members.get(file);
      if (bytes === undefined || bytes.length === 0) { failure = `member-shape-missing:${leafName}`; break; }
      const m = planMemberFaces(leafName, new TextDecoder().decode(bytes), kernel);
      if (typeof m === 'string') { failure = m; break; }
      planMembers.push(m);
    }
    if (failure !== undefined) out.set(obj.name, { ok: false, reason: failure });
    else if (planMembers.length === 0) out.set(obj.name, { ok: false, reason: 'no-member-shapes' });
    else out.set(obj.name, { ok: true, members: planMembers });
  }
  return out;
}
