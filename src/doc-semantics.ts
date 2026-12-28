/**
 * DocSemanticsResolver — 文档级对象形状/根/复合体语义的静态求解（N2 / P1-2）。
 *
 * 所有规则来自 FreeCAD 源码（固定基线 commit 4fd3bf320 = truth oracle 所用
 * FreeCAD 1.1.4.20260928），sourceRef 见 {@link DOC_SEMANTICS_SOURCE_REFS}：
 *
 *   - 任意对象的 `o.Shape`（Python 属性）在没有 Shape 属性时回退到
 *     `Part.getShape(o)` → `Feature::getTopoShape`（doc.shape-attr-fallback /
 *     doc.getshape-entry）；
 *   - 普通 group（App::DocumentObjectGroup，非 GeoFeatureGroup，doc.nongeo-group）
 *     的 subObjects = Group 列表全部成员（doc.group-subobjects），运行时 Shape =
 *     **可见**（Visibility=true）成员的形状 compound，嵌套 group 递归
 *     （doc.group-runtime-shape / doc.group-visible-member）；
 *   - App::Link 的运行时 Shape 来自链接目标（ElementCount 对普通 group 链接不生效；
 *     doc.link-element-count / doc.link-visibility）；
 *   - Part::Compound 的 Shape = Links 去重后各目标的 compound，空 Links ⇒ 空
 *     （doc.compound-execute）；
 *   - 根判定（truth RootManifest v2 口径）：有 Shape 且未被「有 Shape 的非容器
 *     消费者」通过 InList 引用（doc.inlist-consumers）。纯容器 App::Part /
 *     App::PartGroup / App::LinkGroup、datum、sketch 既不作根也不消费；
 *     PartDesign::Body 有 Shape 时消费其 Group 成员（pd.body-execute）。
 *
 * 本模块只做转换期静态判定：不读 FreeCAD、不跑内核。
 */
import type { FcstdDocument, FcstdObject, FcstdProperty } from './document.js';
import { collectLinkValues } from './feature-translate.js';
import { FREECAD_SEMANTIC_RULES } from './freecad-semantics.js';
import { isDrawingStructural, isFemStructural } from './structural-types.js';

/** 根/复合体语义规则的源码锚点（id 顺序固定，供 freecad-semantics.test 校验）。 */
export const DOC_SEMANTICS_RULE_IDS = [
  'doc.shape-attr-fallback',
  'doc.getshape-entry',
  'doc.group-subobjects',
  'doc.nongeo-group',
  'doc.group-runtime-shape',
  'doc.group-visible-member',
  'doc.inlist-consumers',
  'doc.link-element-count',
  'doc.link-visibility',
  'doc.compound-execute',
] as const;

export const DOC_SEMANTICS_SOURCE_REFS = DOC_SEMANTICS_RULE_IDS.map(
  (id) => FREECAD_SEMANTIC_RULES[id].sourceRef,
) as readonly string[];

/** truth pick_roots 的 PURE_CONTAINER_TYPES：有复合 Shape 但不是根、也不消费子对象。 */
export const PURE_CONTAINER_TYPES: ReadonlySet<string> = new Set([
  'App::Part', 'App::PartGroup', 'App::LinkGroup',
]);

/** truth pick_roots 的 DATUM_TYPES：无限大基准形状，排除出根与消费者。 */
export const DATUM_TYPES: ReadonlySet<string> = new Set([
  'App::Line', 'App::Plane', 'App::Point',
  'PartDesign::Plane', 'PartDesign::Line', 'PartDesign::Point', 'PartDesign::CoordinateSystem',
  'Part::DatumPoint', 'Part::DatumPlane', 'Part::DatumLine', 'Part::Line', 'Part::Plane',
]);

/** truth pick_roots 的 SKETCH_TYPES：线框形状，不作根也不消费。 */
export const SKETCH_TYPES: ReadonlySet<string> = new Set(['Sketcher::SketchObject']);

export type ShapeSourceKind =
  | 'saved-brp'
  | 'group-compound'
  | 'link-target'
  | 'body-tip'
  | 'compound-links'
  | 'proxy-derived'
  | 'none';

export interface ShapeSource {
  kind: ShapeSourceKind;
  /** 决定该判定的源码锚点 id（无源码锚点的经验规则为空） */
  ruleIds: readonly string[];
  /** 经验规则说明（README 规则 3：临时兼容规则必须显式标 empirical） */
  empirical?: string;
  /** 判定说明（调试/审计） */
  note?: string;
}

export interface CompositeInfo {
  /** truth `_composite_info` 口径：Group 成员（或 OutList）中有 Shape 的非 datum/sketch 对象 */
  memberNames: string[];
  multiplicity: Record<string, number>;
  /** 该复合根实际参与几何 compound 的成员（普通 group 只含可见成员） */
  visibleMemberNames: string[];
}

export interface ResolvedObject {
  name: string;
  type: string;
  /** 是否被 truth pick_roots 视为「有非空 Shape」的对象（不含被排除的容器/datum/sketch） */
  shapeBearing: boolean;
  shapeSource: ShapeSource;
  /** 被其他有 Shape 的消费者引用 */
  consumed: boolean;
  /** 被排除出 shape_objs 的类型类别（纯容器 / datum / sketch / 图纸 / FEM / 标注） */
  excluded: 'pure-container' | 'datum' | 'sketch' | 'structural' | null;
  /** 静态无法判定形状来源（保留审计） */
  unresolved?: string;
}

export interface DocSemantics {
  objects: Map<string, ResolvedObject>;
  outgoing: Map<string, Set<string>>;
  consumed: Set<string>;
  /** 文档层根（文档顺序） */
  roots: string[];
  /** 根对象的复合成员信息（仅 truth 认为 composite 的类型） */
  composites: Map<string, CompositeInfo>;
  /** 存在文档对象但无任何形状根（annotation-only） */
  emptyGeometry: boolean;
  /** 是否含容器（truth has_container：App::Part/.../PartDesign::Body） */
  hasContainer: boolean;
}

function childValue(prop: FcstdProperty | undefined): string | undefined {
  if (!prop) return undefined;
  if (prop.attributes['value'] !== undefined) return prop.attributes['value'];
  for (const c of prop.children) {
    if (c.attributes['value'] !== undefined) return c.attributes['value'];
  }
  return prop.valueText?.trim() || undefined;
}

function visibilityOf(obj: FcstdObject): boolean {
  const v = childValue(obj.properties.get('Visibility'));
  return v === undefined ? true : v !== 'false' && v !== '0';
}

function savedShapeFile(obj: FcstdObject): string | undefined {
  const shape = obj.properties.get('Shape');
  if (!shape) return undefined;
  for (const c of shape.children) {
    const f = c.attributes['file'];
    if (f) return f;
  }
  return undefined;
}

function linkTargetsOrdered(prop: FcstdProperty | undefined): string[] {
  if (!prop) return [];
  const tmp: string[] = [];
  collectLinkValues(prop, tmp);
  return tmp;
}

function isExcludedType(type: string): ResolvedObject['excluded'] {
  if (PURE_CONTAINER_TYPES.has(type)) return 'pure-container';
  if (DATUM_TYPES.has(type)) return 'datum';
  if (SKETCH_TYPES.has(type)) return 'sketch';
  if (isDrawingStructural(type) || isFemStructural(type)) return 'structural';
  if (
    type === 'App::Annotation' || type === 'App::TextDocument' || type === 'App::MeasureDistance' ||
    type === 'Measure::MeasureLength' || type === 'Image::ImagePlane' || type === 'Mesh::Feature' ||
    type === 'Spreadsheet::Sheet' || type === 'App::VarSet'
  ) {
    return 'structural';
  }
  return null;
}

const isPlainGroupType = (type: string): boolean =>
  type === 'App::DocumentObjectGroup' || type === 'App::DocumentObjectGroupPython';
const isLinkType = (type: string): boolean =>
  (type === 'App::Link' || type.startsWith('App::LinkPython')) && type !== 'App::LinkGroup';

/**
 * 求解文档级形状/消费/根/复合体语义。
 *
 * @param doc 已解析的 FCStd 文档
 * @param nullShapeFiles 0 字节 `.brp` 成员名集合（读取为 null Shape）
 */
export function resolveDocSemantics(
  doc: FcstdDocument,
  nullShapeFiles?: ReadonlySet<string>,
): DocSemantics {
  const byName = new Map(doc.objects.map((o) => [o.name, o]));
  const outgoing = new Map<string, Set<string>>();
  for (const obj of doc.objects) {
    const refs = new Set<string>();
    for (const [propName, prop] of obj.properties) {
      // 隐藏属性（`_Body`、`_ElementMapVersion`、`Context` 等）不进入运行期 InList。
      if (propName.startsWith('_') || propName === 'Context') continue;
      for (const r of linkTargetsOrdered(prop)) {
        if (r !== obj.name && byName.has(r)) refs.add(r);
      }
    }
    outgoing.set(obj.name, refs);
  }

  const memo = new Map<string, { has: boolean; src: ShapeSource }>();
  const visiting = new Set<string>();
  const NO_SHAPE: ShapeSource = { kind: 'none', ruleIds: [] };

  const resolveShape = (obj: FcstdObject): { has: boolean; src: ShapeSource } => {
    const cached = memo.get(obj.name);
    if (cached) return cached;
    if (visiting.has(obj.name)) return { has: false, src: NO_SHAPE };
    visiting.add(obj.name);
    let result: { has: boolean; src: ShapeSource };
    const type = obj.type;

    // 1) 保存态 Shape（.brp 成员存在且非 0 字节）
    const savedFile = savedShapeFile(obj);
    if (savedFile !== undefined) {
      if (nullShapeFiles?.has(savedFile)) {
        result = { has: false, src: { kind: 'none', ruleIds: ['doc.shape-attr-fallback'], note: `0-byte ${savedFile}` } };
      } else {
        result = { has: true, src: { kind: 'saved-brp', ruleIds: ['doc.shape-attr-fallback'], note: savedFile } };
      }
      memo.set(obj.name, result);
      visiting.delete(obj.name);
      return result;
    }

    // 2) 几何 group（App::Part / App::PartGroup / App::LinkGroup）：虽被根策略
    // 排除，但 Part.getShape 仍会为它们构造子对象 compound，App::Link 链接到
    // 容器时以此派生 Shape（doc.group-runtime-shape / doc.getshape-entry）。
    if (PURE_CONTAINER_TYPES.has(type)) {
      const members = linkTargetsOrdered(obj.properties.get('Group'));
      const visible = members.filter((m) => {
        const t = byName.get(m);
        return !!t && visibilityOf(t) && resolveShape(t).has;
      });
      result = visible.length > 0
        ? { has: true, src: { kind: 'group-compound', ruleIds: ['doc.group-runtime-shape', 'doc.getshape-entry'] } }
        : { has: false, src: NO_SHAPE };
      memo.set(obj.name, result);
      visiting.delete(obj.name);
      return result;
    }

    // 3) PartDesign::Body：运行时 Shape = Tip.Shape（无 Tip ⇒ 无 Shape）
    if (type === 'PartDesign::Body') {
      const tip = childValue(obj.properties.get('Tip'));
      const tipObj = tip ? byName.get(tip) : undefined;
      if (tip === undefined || tip === '') {
        result = { has: false, src: { kind: 'none', ruleIds: ['pd.body-execute'], note: 'no Tip' } };
      } else if (!tipObj) {
        result = { has: false, src: { kind: 'none', ruleIds: ['pd.body-execute'], note: `Tip ${tip} missing` }, };
      } else {
        const t = resolveShape(tipObj);
        result = t.has
          ? { has: true, src: { kind: 'body-tip', ruleIds: ['pd.body-execute', 'doc.getshape-entry'] } }
          : { has: false, src: NO_SHAPE };
      }
      memo.set(obj.name, result);
      visiting.delete(obj.name);
      return result;
    }

    // 3) 普通 group（非 GeoFeatureGroup）：可见成员形状的 compound（递归）
    if (isPlainGroupType(type)) {
      const members = linkTargetsOrdered(obj.properties.get('Group'));
      const visible = members.filter((m) => {
        const t = byName.get(m);
        return !!t && visibilityOf(t) && resolveShape(t).has;
      });
      result = visible.length > 0
        ? {
            has: true,
            src: {
              kind: 'group-compound',
              ruleIds: ['doc.group-runtime-shape', 'doc.group-visible-member', 'doc.group-subobjects'],
            },
          }
        : {
            has: false,
            src: { kind: 'none', ruleIds: ['doc.group-visible-member'], note: 'no visible shape member' },
          };
      memo.set(obj.name, result);
      visiting.delete(obj.name);
      return result;
    }

    // 4) App::Link：运行时 Shape 来自链接目标（ElementCount 重复不影响非空性）
    if (isLinkType(type)) {
      // LinkedObject 可能是 Link(`value`) 或 XLink(`name`)，统一走 collectLinkValues。
      const target = linkTargetsOrdered(obj.properties.get('LinkedObject'))[0];
      const elementList = linkTargetsOrdered(obj.properties.get('ElementList'));
      const candidates = [target, ...elementList].filter((n): n is string => !!n);
      const anyHas = candidates.some((n) => {
        const t = byName.get(n);
        return !!t && resolveShape(t).has;
      });
      result = anyHas
        ? {
            has: true,
            src: { kind: 'link-target', ruleIds: ['doc.getshape-entry', 'doc.link-element-count', 'doc.link-visibility'] },
          }
        : { has: false, src: NO_SHAPE };
      memo.set(obj.name, result);
      visiting.delete(obj.name);
      return result;
    }

    // 5) Part::Compound：Links 中任一目标有 Shape
    if (type === 'Part::Compound') {
      const links = linkTargetsOrdered(obj.properties.get('Links'));
      const anyHas = links.some((n) => {
        const t = byName.get(n);
        return !!t && resolveShape(t).has;
      });
      result = anyHas
        ? { has: true, src: { kind: 'compound-links', ruleIds: ['doc.compound-execute'] } }
        : { has: false, src: { kind: 'none', ruleIds: ['doc.compound-execute'], note: 'empty Links' } };
      memo.set(obj.name, result);
      visiting.delete(obj.name);
      return result;
    }

    // 6) 经验分支：Part::FeaturePython（Draft 数组/Arch 等 Python proxy）未保存
    // Shape 时，运行期 Shape 由 Python Proxy 从输入链接（Base/ElementList/...）派生。
    // 无 C++ 源码锚点，显式标 empirical（README 规则 3）。
    if (type === 'Part::FeaturePython' && obj.properties.has('Proxy')) {
      const baseProp = obj.properties.get('Base');
      const refs = baseProp ? linkTargetsOrdered(baseProp) : [];
      const inputs = refs.length > 0 ? refs : [...(outgoing.get(obj.name) ?? [])];
      const anyHas = inputs.some((n) => {
        const t = byName.get(n);
        return !!t && resolveShape(t).has;
      });
      result = anyHas
        ? {
            has: true,
            src: {
              kind: 'proxy-derived',
              ruleIds: [],
              empirical: 'Part::FeaturePython proxy Shape derived from input links (Draft array-style)',
            },
          }
        : { has: false, src: NO_SHAPE };
      memo.set(obj.name, result);
      visiting.delete(obj.name);
      return result;
    }

    result = { has: false, src: NO_SHAPE };
    memo.set(obj.name, result);
    visiting.delete(obj.name);
    return result;
  };

  const objects = new Map<string, ResolvedObject>();
  for (const obj of doc.objects) {
    const excluded = isExcludedType(obj.type);
    if (excluded) {
      // 仍需求解其运行期 Shape（供 App::Link→容器 等目标派生），但根策略排除。
      const shape = resolveShape(obj);
      objects.set(obj.name, {
        name: obj.name, type: obj.type, shapeBearing: false, shapeSource: shape.src,
        consumed: false, excluded,
      });
      continue;
    }
    const shape = resolveShape(obj);
    const entry: ResolvedObject = {
      name: obj.name, type: obj.type, shapeBearing: shape.has, shapeSource: shape.src,
      consumed: false, excluded: null,
    };
    if (!shape.has && shape.src.ruleIds.length === 0 && savedShapeFile(obj) === undefined) {
      // 无保存态 Shape、也不是已知派生类型：静态无法证明有形状（经验分支）。
      entry.unresolved = `no static shape source for ${obj.type}`;
    }
    objects.set(obj.name, entry);
  }

  const consumed = new Set<string>();
  for (const obj of doc.objects) {
    const info = objects.get(obj.name)!;
    if (!info.shapeBearing) continue;
    for (const r of outgoing.get(obj.name) ?? []) consumed.add(r);
  }
  for (const name of consumed) {
    const info = objects.get(name);
    if (info) info.consumed = true;
  }

  const roots = doc.objects
    .filter((o) => {
      const info = objects.get(o.name)!;
      return info.shapeBearing && !consumed.has(o.name);
    })
    .map((o) => o.name);

  // 复合体信息（truth `_composite_info`：Group 优先，否则 OutList）
  const composites = new Map<string, CompositeInfo>();
  for (const rootName of roots) {
    const obj = byName.get(rootName)!;
    const t = obj.type;
    const maybeComposite =
      isExcludedType(t) !== null ||
      t.includes('Group') || t.includes('Compound') || t.includes('MultiFuse') ||
      t.includes('MultiCommon') || t.includes('Link') || t === 'PartDesign::Body';
    if (!maybeComposite) continue;
    const accepted = (m: string): boolean => {
      const target = byName.get(m);
      if (!target || m === obj.name) return false;
      if (DATUM_TYPES.has(target.type) || SKETCH_TYPES.has(target.type)) return false;
      return objects.get(m)?.shapeBearing === true;
    };
    let memberNames = linkTargetsOrdered(obj.properties.get('Group')).filter(accepted);
    if (memberNames.length === 0) {
      memberNames = [...(outgoing.get(rootName) ?? [])].filter(accepted);
    }
    const multiplicity: Record<string, number> = {};
    for (const n of memberNames) multiplicity[n] = (multiplicity[n] ?? 0) + 1;
    let visibleMemberNames = memberNames;
    if (isPlainGroupType(t)) {
      visibleMemberNames = memberNames.filter((m) => visibilityOf(byName.get(m)!));
    }
    composites.set(rootName, { memberNames, multiplicity, visibleMemberNames });
  }

  const hasContainer =
    doc.objects.some((o) => PURE_CONTAINER_TYPES.has(o.type) || o.type === 'PartDesign::Body');
  return {
    objects, outgoing, consumed, roots, composites,
    emptyGeometry: doc.objects.length > 0 && roots.length === 0,
    hasContainer,
  };
}