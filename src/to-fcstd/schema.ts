/**
 * 发射模板 schema（方案 v6 §5.2-1 运行时门禁）。
 *
 * 锁定「可发射的 FreeCAD 类型 × 属性名 × 属性形态（tag/type）× 扩展类型」。
 * 发射器写出的每个节点/属性都必须命中本表；未命中即转换失败（编程错误，不是 gap）。
 * 表项依据现有 42 项测试的真实产物（FreeCAD 1.1.4 重算通过）与 §2.2 实测对象表；
 * 后续 Phase 1 新类型必须连同夹具/测试一起登记到本表。
 */
import type { FcModel, FcNode, FcProp } from './ir.js';
import { FC_ENUMS } from './templates/enums.generated.js';

type Tag = FcProp['tag'];

interface PropRule {
  tags: readonly Tag[];
  /** tag==='float' 时允许的 FcProp.type（如 App::PropertyLength）。 */
  propTypes?: readonly string[];
}

const STR = (): PropRule => ({ tags: ['string'] });
const BOOL = (): PropRule => ({ tags: ['bool'] });
const FLOAT = (types?: readonly string[]): PropRule => ({ tags: ['float'], ...(types ? { propTypes: types } : {}) });
const INT = (types?: readonly string[]): PropRule => ({ tags: ['int'], ...(types ? { propTypes: types } : {}) });
const VEC = (): PropRule => ({ tags: ['vector'] });
const LINK = (): PropRule => ({ tags: ['link'] });
const XLINK = (): PropRule => ({ tags: ['xlink'], propTypes: ['App::PropertyXLink'] });
const HIDDEN_LINK = (): PropRule => ({ tags: ['hiddenLink'] });
const LINK_LIST = (): PropRule => ({ tags: ['linkList'] });
const LINK_SUB = (): PropRule => ({ tags: ['linkSub'] });
const LINK_SUB_LIST = (): PropRule => ({ tags: ['linkSubList'] });
const PLACEMENT = (): PropRule => ({ tags: ['placement'] });
const SHAPE = (): PropRule => ({ tags: ['partShape'] });

/** 所有几何/文档对象共有的基础属性。 */
const COMMON: Record<string, PropRule> = {
  Label: STR(),
  Placement: PLACEMENT(),
  Visibility: BOOL(),
  Shape: SHAPE(),
  ExpressionEngine: { tags: ['expressionEngine'] },
};

const LENGTH = FLOAT(['App::PropertyLength']);
const DISTANCE = FLOAT(['App::PropertyDistance']);
const ANGLE = FLOAT(['App::PropertyAngle', 'App::PropertyFloatConstraint']);
const QUANTITY = FLOAT(['App::PropertyQuantity']);
const ENUM = INT(['App::PropertyEnumeration']);
const INTEGER_CONSTRAINT = INT(['App::PropertyIntegerConstraint']);
const POSITION = (): PropRule => ({ tags: ['vector'], propTypes: ['App::PropertyPosition'] });
const DIRECTION = (): PropRule => ({ tags: ['vector'], propTypes: ['App::PropertyDirection'] });
const FILLET_EDGES = (): PropRule => ({ tags: ['filletEdges'] });

interface TypeSchema {
  props: Record<string, PropRule>;
  /** 是否允许 App::VarSet 式动态 Float 属性（tag='varFloat'）。 */
  dynamicFloats?: boolean;
  extensions?: readonly { type: string; name: string }[];
}

const shape = (extra: Record<string, PropRule>): TypeSchema => ({ props: { ...COMMON, ...extra } });
const plain = (extra: Record<string, PropRule>): TypeSchema => ({ props: { Label: STR(), Visibility: BOOL(), ...extra } });

export const OBJECT_SCHEMA: Record<string, TypeSchema> = {
  // ── 参数/结构 ──────────────────────────────────────────────────────────
  'App::VarSet': {
    props: { Label: STR(), Visibility: BOOL(), ExpressionEngine: { tags: ['expressionEngine'] } },
    dynamicFloats: true,
  },
  'App::Origin': {
    props: { Label: STR(), Placement: PLACEMENT(), Visibility: BOOL(), OriginFeatures: LINK_LIST() },
    extensions: [{ type: 'App::GeoFeatureGroupExtension', name: 'GeoFeatureGroupExtension' }],
  },
  'App::Line': plain({ Placement: PLACEMENT(), Role: STR() }),
  'App::Plane': plain({ Placement: PLACEMENT(), Role: STR() }),
  'App::Point': plain({ Placement: PLACEMENT(), Role: STR() }),
  'App::Part': plain({ Placement: PLACEMENT(), Group: LINK_LIST() }),
  'App::Link': {
    props: {
      Label: STR(), Placement: PLACEMENT(), Visibility: BOOL(), ExpressionEngine: { tags: ['expressionEngine'] },
      LinkedObject: XLINK(), LinkTransform: BOOL(), LinkCopyOnChange: ENUM, Scale: FLOAT(['App::PropertyFloat']),
    },
    extensions: [{ type: 'App::LinkExtension', name: 'LinkExtension' }],
  },

  // ── Part 图元 ──────────────────────────────────────────────────────────
  'Part::Box': shape({ Length: LENGTH, Width: LENGTH, Height: LENGTH }),
  'Part::Cylinder': shape({ Radius: LENGTH, Height: LENGTH, Angle: ANGLE }),
  'Part::Cone': shape({ Radius1: LENGTH, Radius2: LENGTH, Height: LENGTH, Angle: ANGLE }),
  'Part::Sphere': shape({ Radius: LENGTH, Angle1: ANGLE, Angle2: ANGLE, Angle3: ANGLE }),
  'Part::Torus': shape({ Radius1: LENGTH, Radius2: LENGTH, Angle1: ANGLE, Angle2: ANGLE, Angle3: ANGLE }),
  'Part::Helix': shape({ Radius: LENGTH, Pitch: LENGTH, Height: LENGTH, LocalCoord: ENUM }),
  'Part::Plane': shape({ Length: LENGTH, Width: LENGTH }),
  'Part::DatumPlane': {
    props: {
      Label: STR(), Placement: PLACEMENT(), Visibility: BOOL(), ExpressionEngine: { tags: ['expressionEngine'] },
      AttachmentSupport: LINK_SUB_LIST(), MapMode: ENUM, AttachmentOffset: PLACEMENT(), MapReversed: BOOL(),
      MapPathParameter: FLOAT(), AttacherEngine: ENUM, AttacherType: STR(), Role: STR(),
    },
  },
  'Part::DatumLine': {
    props: {
      Label: STR(), Placement: PLACEMENT(), Visibility: BOOL(), ExpressionEngine: { tags: ['expressionEngine'] },
      AttachmentSupport: LINK_SUB_LIST(), MapMode: ENUM, AttachmentOffset: PLACEMENT(), MapReversed: BOOL(),
      MapPathParameter: FLOAT(), AttacherEngine: ENUM, AttacherType: STR(), Role: STR(),
    },
  },

  // ── Part 特征 / 布尔 / 变换 ────────────────────────────────────────────
  'Part::Extrusion': shape({
    Base: LINK(), Dir: VEC(), DirMode: ENUM, LengthFwd: DISTANCE, LengthRev: DISTANCE,
    Reversed: BOOL(), Solid: BOOL(), Symmetric: BOOL(), TaperAngle: ANGLE, TaperAngleRev: ANGLE,
    FaceMakerClass: STR(),
  }),
  'Part::Revolution': shape({
    Source: LINK(), Axis: VEC(), Base: VEC(), Angle: ANGLE, Solid: BOOL(), Symmetric: BOOL(), FaceMakerClass: STR(),
  }),
  'Part::Fuse': shape({ Base: LINK(), Tool: LINK(), Refine: BOOL() }),
  'Part::Cut': shape({ Base: LINK(), Tool: LINK(), Refine: BOOL() }),
  'Part::Common': shape({ Base: LINK(), Tool: LINK(), Refine: BOOL() }),
  'Part::MultiFuse': shape({ Shapes: LINK_LIST(), Refine: BOOL() }),
  'Part::MultiCommon': shape({ Shapes: LINK_LIST(), Refine: BOOL() }),
  'Part::Compound': shape({ Links: LINK_LIST() }),
  'Part::Loft': shape({ Sections: LINK_LIST(), Solid: BOOL(), Ruled: BOOL(), Closed: BOOL(), Linearize: BOOL(), MaxDegree: INTEGER_CONSTRAINT }),
  'Part::Sweep': shape({ Sections: LINK_LIST(), Spine: LINK_SUB(), Solid: BOOL(), Frenet: BOOL(), Linearize: BOOL(), Transition: ENUM }),
  // 夹具实测：Mirroring.Base 是 App::PropertyPosition，Normal 是 App::PropertyDirection（序列化仍走 vector 标签）。
  'Part::Mirroring': shape({ Source: LINK(), Base: POSITION(), Normal: DIRECTION() }),
  'Part::Fillet': shape({ Base: LINK(), EdgeLinks: LINK_SUB(), Edges: FILLET_EDGES() }),
  'Part::Chamfer': shape({ Base: LINK(), EdgeLinks: LINK_SUB(), Edges: FILLET_EDGES() }),
  'Part::Thickness': shape({
    Faces: LINK_SUB(), Value: QUANTITY, Mode: ENUM, Join: ENUM, Intersection: BOOL(), SelfIntersection: BOOL(),
  }),
  'Part::Scale': shape({ Base: LINK(), Uniform: BOOL(), UniformScale: FLOAT(), XScale: FLOAT(), YScale: FLOAT(), ZScale: FLOAT() }),
  'Part::Offset': shape({
    Source: LINK(), Value: FLOAT(['App::PropertyFloat']), Mode: ENUM, Join: ENUM, Intersection: BOOL(), SelfIntersection: BOOL(), Fill: BOOL(),
  }),
  'Part::Offset2D': shape({
    Source: LINK(), Value: FLOAT(['App::PropertyFloat']), Mode: ENUM, Join: ENUM, Fill: BOOL(), Intersection: BOOL(), SelfIntersection: BOOL(),
  }),
  /** op 级 computed / imported 的通用载体（Part::Feature 不得用于未登记 op 的 BREP 兜底）。 */
  'Part::Feature': { props: { ...COMMON } },

  // ── PartDesign Body 岛 ────────────────────────────────────────────────
  'PartDesign::Body': shape({
    AllowCompound: BOOL(), BaseFeature: LINK(), Group: LINK_LIST(), Origin: LINK(), Tip: LINK(),
  }),
  'PartDesign::FeatureBase': shape({ BaseFeature: LINK(), _Body: HIDDEN_LINK(), Suppressed: BOOL() }),
  'PartDesign::Draft': shape({ Base: LINK_SUB(), Angle: ANGLE, NeutralPlane: LINK_SUB() }),

  // ── Sketcher ──────────────────────────────────────────────────────────
  'Sketcher::SketchObject': {
    props: {
      ...COMMON,
      Geometry: { tags: ['geometryList'] },
      Constraints: { tags: ['constraintList'], propTypes: ['Sketcher::PropertyConstraintList'] },
    },
    extensions: [{ type: 'Part::AttachExtension', name: 'AttachExtension' }],
  },
};

function checkProp(node: FcNode, propName: string, prop: FcProp, rule: PropRule): string | null {
  if (!rule.tags.includes(prop.tag)) {
    return `${node.name}.${propName}: prop tag '${prop.tag}' not allowed (expected ${rule.tags.join('/')})`;
  }
  if (rule.propTypes && (prop.tag === 'float' || prop.tag === 'int') && !rule.propTypes.includes(prop.type)) {
    return `${node.name}.${propName}: FreeCAD property type '${prop.type}' not allowed (expected ${rule.propTypes.join('/')})`;
  }
  if ((prop.tag === 'float' || prop.tag === 'int') && typeof prop.value !== 'number') {
    return `${node.name}.${propName}: non-numeric value`;
  }
  if (
    prop.tag === 'int' && prop.type === 'App::PropertyEnumeration'
  ) {
    if (typeof prop.value !== 'number' || !Number.isInteger(prop.value)) {
      return `${node.name}.${propName}: enum value must be integer index`;
    }
    const allowed = FC_ENUMS[node.type]?.[propName];
    if (!allowed || allowed.length === 0) {
      return `${node.name}.${propName}: enum whitelist missing for ${node.type}.${propName} (regenerate fixtures)`;
    }
    if (prop.value < 0 || prop.value >= allowed.length) {
      return `${node.name}.${propName}: enum index ${prop.value} out of range [0, ${allowed.length - 1}] for ${node.type}.${propName}`;
    }
  }
  return null;
}

/** 运行时模板 schema 校验：返回问题列表（空 = 通过）。 */
export function validateModelSchema(model: FcModel): string[] {
  const problems: string[] = [];
  for (const node of model.nodes) {
    const schema = OBJECT_SCHEMA[node.type];
    if (!schema) {
      problems.push(`${node.name}: unregistered FreeCAD type '${node.type}'`);
      continue;
    }
    for (const [propName, prop] of node.props) {
      if (prop.tag === 'varFloat') {
        if (!schema.dynamicFloats) problems.push(`${node.name}.${propName}: varFloat not allowed on ${node.type}`);
        continue;
      }
      const rule = schema.props[propName];
      if (!rule) {
        problems.push(`${node.name}.${propName}: prop not registered for ${node.type}`);
        continue;
      }
      const err = checkProp(node, propName, prop, rule);
      if (err) problems.push(err);
    }
    if (node.extensions && node.extensions.length > 0) {
      const allowed = schema.extensions ?? [];
      for (const e of node.extensions) {
        if (!allowed.some((a) => a.type === e.type && a.name === e.name)) {
          problems.push(`${node.name}: extension ${e.type}/${e.name} not registered for ${node.type}`);
        }
      }
    }
  }
  return problems;
}