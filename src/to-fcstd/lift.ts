/**
 * F4 PartDesign Body 提升 pass：把顶层可见实体 Part 节点包进 PartDesign::Body。
 *
 * 采用 FreeCAD 的 BaseFeature 承载：Body.BaseFeature 指向既有 Part 结果，内部生成
 * PartDesign::FeatureBase（Tip），Body.Shape 经 FreeCAD 重算等于原实体。这样不改变
 * 已由 Part 后端验证过的几何，只把结果组织成 PartDesign 树（Body + Origin + Tip）。
 * 仅当调用方显式启用（CLI --lift-body）时运行；曲线/草图/非实体节点不提升。
 */
import { IDENTITY_PLACEMENT, type FcModel, type FcNode, type FcProp } from './ir.js';
import { fprops } from './xml.js';

interface LiftNames {
  body: string;
  origin: string;
  axes: [string, string, string];
  planes: [string, string, string];
  point: string;
  featureBase: string;
}

function makeAllocator(model: FcModel): (want: string) => string {
  const used = new Set(model.nodes.map((n) => n.name));
  return (want: string) => {
    let base = want.replace(/[^A-Za-z0-9_]/g, '_');
    if (!base || /^[0-9]/.test(base)) base = `Obj_${base}`;
    let name = base;
    let i = 2;
    while (used.has(name)) name = `${base}_${i++}`;
    used.add(name);
    return name;
  };
}

function baseProps(label: string): Map<string, FcProp> {
  const p = new Map<string, FcProp>();
  p.set('Label', fprops.string(label));
  p.set('Placement', fprops.placement(IDENTITY_PLACEMENT));
  return p;
}

function makeOriginFeature(
  name: string,
  type: 'App::Line' | 'App::Plane' | 'App::Point',
  label: string,
  role: string,
  statementId: string,
): FcNode {
  const props = baseProps(label);
  props.set('Role', fprops.string(role));
  props.set('Visibility', fprops.bool(false));
  return { name, type, statementId, fidelity: 'datum', props };
}

function makeLiftNodes(base: FcNode, names: LiftNames): FcNode[] {
  const sid = base.statementId;
  const nodes: FcNode[] = [];

  const originProps = baseProps(names.origin);
  originProps.set('OriginFeatures', fprops.linkList([
    ...names.axes, ...names.planes, names.point,
  ]));
  originProps.set('Visibility', fprops.bool(false));
  nodes.push({
    name: names.origin, type: 'App::Origin', statementId: sid, fidelity: 'datum', props: originProps,
    extensions: [{ type: 'App::GeoFeatureGroupExtension', name: 'GeoFeatureGroupExtension' }],
  });

  const axisLabels = ['X-axis', 'Y-axis', 'Z-axis'];
  const axisRoles = ['X_Axis', 'Y_Axis', 'Z_Axis'];
  names.axes.forEach((n, i) => nodes.push(makeOriginFeature(n, 'App::Line', axisLabels[i]!, axisRoles[i]!, sid)));
  const planeLabels = ['XY-plane', 'XZ-plane', 'YZ-plane'];
  const planeRoles = ['XY_Plane', 'XZ_Plane', 'YZ_Plane'];
  names.planes.forEach((n, i) => nodes.push(makeOriginFeature(n, 'App::Plane', planeLabels[i]!, planeRoles[i]!, sid)));
  nodes.push(makeOriginFeature(names.point, 'App::Point', 'Origin', 'Origin', sid));

  const fbProps = baseProps(names.featureBase);
  fbProps.set('BaseFeature', fprops.link(base.name));
  fbProps.set('_Body', fprops.hiddenLink(names.body));
  fbProps.set('Suppressed', fprops.bool(false));
  fbProps.set('Visibility', fprops.bool(false));
  nodes.push({
    name: names.featureBase, type: 'PartDesign::FeatureBase', statementId: sid, fidelity: 'native', props: fbProps,
    extensions: [
      { type: 'App::SuppressibleExtension', name: 'SuppressibleExtension' },
      { type: 'Part::PreviewExtension', name: 'PreviewExtension' },
    ],
  });

  const bodyProps = baseProps(names.body);
  bodyProps.set('AllowCompound', fprops.bool(true));
  bodyProps.set('BaseFeature', fprops.link(base.name));
  bodyProps.set('Group', fprops.linkList([names.featureBase]));
  bodyProps.set('Origin', fprops.link(names.origin));
  bodyProps.set('Tip', fprops.link(names.featureBase));
  bodyProps.set('Visibility', fprops.bool(true));
  nodes.push({
    name: names.body, type: 'PartDesign::Body', statementId: sid, fidelity: 'native', props: bodyProps,
    extensions: [{ type: 'App::OriginGroupExtension', name: 'OriginGroupExtension' }],
  });

  return nodes;
}

/**
 * 把模型中 `isLiftable(node)` 为真的顶层可见实体节点提升为 PartDesign::Body。
 * 不修改被提升节点本身的属性（仅隐藏可见性），追加 Body/Origin/FeatureBase 节点。
 */
export function liftToBodies(model: FcModel, isLiftable: (node: FcNode) => boolean): FcModel {
  const alloc = makeAllocator(model);
  const original = [...model.nodes];
  const added: FcNode[] = [];
  const lifted: { base: FcNode; body: string }[] = [];
  for (const n of original) {
    if (!n.outputVar || !isLiftable(n)) continue;
    const body = alloc(`${n.name}_Body`);
    const origin = alloc(`${n.name}_Origin`);
    const names: LiftNames = {
      body,
      origin,
      axes: [alloc(`${n.name}_X_Axis`), alloc(`${n.name}_Y_Axis`), alloc(`${n.name}_Z_Axis`)],
      planes: [alloc(`${n.name}_XY_Plane`), alloc(`${n.name}_XZ_Plane`), alloc(`${n.name}_YZ_Plane`)],
      point: alloc(`${n.name}_OriginPoint`),
      featureBase: alloc(`${n.name}_BaseFeature`),
    };
    n.props.set('Visibility', fprops.bool(false));
    added.push(...makeLiftNodes(n, names));
    lifted.push({ base: n, body });
  }
  if (lifted.length === 0) return model;
  const visibleSet = new Set(model.ledger.visible);
  for (const l of lifted) {
    visibleSet.delete(l.base.name);
    visibleSet.add(l.body);
  }
  return {
    nodes: [...original, ...added],
    ledger: { ...model.ledger, visible: [...visibleSet] },
  };
}