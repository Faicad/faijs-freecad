/**
 * FCStd Document.xml 发射器（faijs → FCStd 写侧）。
 *
 * 属性模板锁定自本机 FreeCAD 1.1.4 生成的真实样板（Part::Box/Cylinder/Cone/
 * Sphere/Fuse/Cut/Common/Compound/Extrusion/Revolution + Sketcher::SketchObject），
 * 字段名/类型/值 XML 形态与样板一致；只写必需属性，其余交给 FreeCAD 默认值。
 */
import type { FcPlacement, FcProp, Vec3 } from './ir.js';

const geomEsc = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** 数值序列化：拒绝 NaN/Infinity（静态自检的一部分）。 */
export function num(n: number): string {
  if (!Number.isFinite(n)) throw new Error(`non-finite number in FCStd writer: ${n}`);
  return n.toFixed(16);
}

function placementXml(p: FcPlacement): string {
  const q0 = p.q0, q1 = p.q1, q2 = p.q2, q3 = p.q3;
  const w = Math.max(-1, Math.min(1, q3));
  const angle = 2 * Math.acos(w);
  const s = Math.sqrt(Math.max(0, 1 - w * w));
  let ox = 0, oy = 0, oz = 1;
  if (s > 1e-12) {
    ox = q0 / s; oy = q1 / s; oz = q2 / s;
  }
  return `<PropertyPlacement Px="${num(p.px)}" Py="${num(p.py)}" Pz="${num(p.pz)}" Q0="${num(q0)}" Q1="${num(q1)}" Q2="${num(q2)}" Q3="${num(q3)}" A="${num(angle)}" Ox="${num(ox)}" Oy="${num(oy)}" Oz="${num(oz)}"/>`;
}

function geometryXml(g: import('@faicad/faijs/sketch').FcstdSketchGeom): string {
  const id = g.index + 1;
  const ext = `<GeoExtensions count="1"><GeoExtension type="Sketcher::SketchGeometryExtension" id="${id}" internalGeometryType="0" geometryModeFlags="00000000000000000000000000000000" geometryLayer="0"/></GeoExtensions>`;
  const construction = `<Construction value="${g.construction ? 1 : 0}"/>`;
  let type: string;
  let body: string;
  switch (g.kind) {
    case 'line':
      type = 'Part::GeomLineSegment';
      body = `<LineSegment StartX="${num(g.x1)}" StartY="${num(g.y1)}" StartZ="${num(g.z1)}" EndX="${num(g.x2)}" EndY="${num(g.y2)}" EndZ="${num(g.z2)}"/>`;
      break;
    case 'circle':
      type = 'Part::GeomCircle';
      body = `<Circle CenterX="${num(g.cx)}" CenterY="${num(g.cy)}" CenterZ="${num(g.cz)}" NormalX="0.0000000000000000" NormalY="0.0000000000000000" NormalZ="1.0000000000000000" AngleXU="0.0000000000000000" Radius="${num(g.radius)}"/>`;
      break;
    case 'arc':
      type = 'Part::GeomArcOfCircle';
      body = `<ArcOfCircle CenterX="${num(g.cx)}" CenterY="${num(g.cy)}" CenterZ="${num(g.cz)}" NormalX="0.0000000000000000" NormalY="0.0000000000000000" NormalZ="1.0000000000000000" AngleXU="0.0000000000000000" Radius="${num(g.radius)}" StartAngle="${num(g.startAngle)}" EndAngle="${num(g.endAngle)}"/>`;
      break;
    case 'ellipse':
      type = g.startAngle !== undefined ? 'Part::GeomArcOfEllipse' : 'Part::GeomEllipse';
      body = g.startAngle !== undefined
        ? `<ArcOfEllipse CenterX="${num(g.cx)}" CenterY="${num(g.cy)}" CenterZ="${num(g.cz)}" NormalX="0.0000000000000000" NormalY="0.0000000000000000" NormalZ="1.0000000000000000" MajorRadius="${num(g.majorRadius)}" MinorRadius="${num(g.minorRadius)}" AngleXU="${num(g.angleXU)}" StartAngle="${num(g.startAngle)}" EndAngle="${num(g.endAngle ?? 0)}"/>`
        : `<Ellipse CenterX="${num(g.cx)}" CenterY="${num(g.cy)}" CenterZ="${num(g.cz)}" NormalX="0.0000000000000000" NormalY="0.0000000000000000" NormalZ="1.0000000000000000" MajorRadius="${num(g.majorRadius)}" MinorRadius="${num(g.minorRadius)}" AngleXU="${num(g.angleXU)}" />`;
      break;
    case 'bspline': {
      type = 'Part::GeomBSplineCurve';
      // knots 是展开的节点向量（重复次数展开）→ 按连续严格相等值合并成 Value/Mult。
      // P1-9（2026-12-29）：KnotsCount 必须是**去重后的节点数**（与 FreeCAD
      // BSplineCurve 的 KnotsCount 语义一致，等于实际写出的 <Knot> 个数）；
      // 此前误写展开长度，FreeCAD 读取时按 KnotsCount 找 <Knot> 直到文档结尾，
      // 整份 Document.xml 判 Invalid（End of document reached），草图 Shape 为空。
      const pairs: { v: number; m: number }[] = [];
      for (const k of g.knots) {
        const last = pairs[pairs.length - 1];
        if (last && last.v === k) last.m += 1;
        else pairs.push({ v: k, m: 1 });
      }
      body = `<BSplineCurve PolesCount="${g.poles.length}" KnotsCount="${pairs.length}" Degree="${g.degree}" IsPeriodic="${g.periodic ? 1 : 0}">`
        + g.poles.map((p) => `<Pole X="${num(p.x)}" Y="${num(p.y)}" Z="${num(0)}" Weight="${num((p as { weight?: number }).weight ?? 1)}"/>`).join('')
        + pairs.map((k) => `<Knot Value="${num(k.v)}" Mult="${k.m}"/>`).join('')
        + `</BSplineCurve>`;
      break;
    }
    case 'point':
      type = 'Part::GeomPoint';
      body = `<Point X="${num(g.x)}" Y="${num(g.y)}" Z="${num(g.z)}"/>`;
      break;
    default:
      throw new Error(`unsupported sketch geometry kind: ${(g as { kind?: string }).kind ?? 'unknown'}`);
  }
  return `<Geometry type="${type}" id="${id}" migrated="1">${ext}${body}${construction}</Geometry>`;
}

/** FCStd 合法约束类型（FreeCAD Constraint.h 1..21）；100 等 faijs 内部枚举禁止写入。 */
export function isFreeCadConstraintType(t: number): boolean {
  return Number.isInteger(t) && t >= 1 && t <= 21;
}

function constraintXml(c: import('@faicad/faijs/sketch').FcstdSketchCon): string {
  if (!isFreeCadConstraintType(c.type)) {
    throw new Error(`refusing to write non-FreeCAD constraint type ${c.type}`);
  }
  const refs = c.refs.slice(0, 3);
  while (refs.length < 3) refs.push({ geoId: -2000, pos: 0 });
  const ids = refs.map((r) => r.geoId).join(' ');
  const pos = refs.map((r) => r.pos).join(' ');
  const name = c.name ?? '';
  return `<Constrain Name="${geomEsc(name)}" Type="${c.type}" Value="${num(c.value)}" LabelDistance="10.0000000000000000" LabelPosition="0.0000000000000000" IsDriving="${c.isDriving ? 1 : 0}" IsInVirtualSpace="${c.virtual ? 1 : 0}" IsVisible="1" IsActive="1" First="${refs[0]!.geoId}" FirstPos="${refs[0]!.pos}" Second="${refs[1]!.geoId}" SecondPos="${refs[1]!.pos}" Third="${refs[2]!.geoId}" ThirdPos="${refs[2]!.pos}" ElementIds="${ids}" ElementPositions="${pos}" />`;
}

/** 序列化单个属性（带属性名）。 */
export function serializeProperty(name: string, p: FcProp): string {
  if (p.tag === 'varFloat') {
    return `<Property name="${geomEsc(name)}" type="App::PropertyFloat" group="" doc="" attr="0" ro="0" hide="0" status="2097152"><Float value="${num(p.value)}"/></Property>`;
  }
  if (p.tag === 'expressionEngine') {
    const inner = `<ExpressionEngine count="${p.bindings.length}">${p.bindings
      .map((b) => `<Expression path="${geomEsc(b.path)}" expression="${geomEsc(b.expression)}"/>`)
      .join('')}</ExpressionEngine>`;
    return `<Property name="${geomEsc(name)}" type="App::PropertyExpressionEngine" status="67108864">${inner}</Property>`;
  }
  if (p.tag === 'linkSub') {
    const subs = p.subs.map((s) => `<Sub value="${geomEsc(s)}"/>`).join('');
    return `<Property name="${geomEsc(name)}" type="App::PropertyLinkSub"><LinkSub value="${geomEsc(p.base)}" count="${p.subs.length}">${subs}</LinkSub></Property>`;
  }
  if (p.tag === 'linkSubList') {
    const items = p.entries.map((e) => {
      const subs = e.subs.map((s) => `<Sub value="${geomEsc(s)}"/>`).join('');
      return `<LinkSub value="${geomEsc(e.base)}" count="${e.subs.length}">${subs}</LinkSub>`;
    }).join('');
    return `<Property name="${geomEsc(name)}" type="App::PropertyLinkSubList"><LinkSubList count="${p.entries.length}">${items}</LinkSubList></Property>`;
  }
  if (p.tag === 'filletEdges') {
    return `<Property name="${geomEsc(name)}" type="Part::PropertyFilletEdges"><FilletEdges file="${geomEsc(p.file)}"/></Property>`;
  }
  if (p.tag === 'hiddenLink') {
    return `<Property name="${geomEsc(name)}" type="App::PropertyLinkHidden" status="251658240"><Link value="${geomEsc(p.value)}"/></Property>`;
  }
  let inner = '';
  let type = '';
  switch (p.tag) {
    case 'string':
      type = 'App::PropertyString';
      inner = `<String value="${geomEsc(p.value)}"/>`;
      break;
    case 'bool':
      type = 'App::PropertyBool';
      inner = `<Bool value="${p.value ? 'true' : 'false'}"/>`;
      break;
    case 'float':
      type = p.type;
      inner = `<Float value="${num(p.value)}"/>`;
      break;
    case 'int':
      type = p.type;
      inner = `<Integer value="${Math.round(p.value)}"/>`;
      break;
    case 'placement':
      type = 'App::PropertyPlacement';
      inner = placementXml(p.value);
      break;
    case 'vector':
      type = 'App::PropertyVector';
      inner = `<PropertyVector valueX="${num(p.value[0])}" valueY="${num(p.value[1])}" valueZ="${num(p.value[2])}"/>`;
      break;
    case 'link':
      type = 'App::PropertyLink';
      inner = `<Link value="${geomEsc(p.value)}"/>`;
      break;
    case 'xlink':
      type = 'App::PropertyXLink';
      inner = `<XLink file="" stamp="" name="${geomEsc(p.value)}"/>`;
      break;
    case 'linkList':
      type = 'App::PropertyLinkList';
      inner = `<LinkList count="${p.value.length}">${p.value.map((v) => `<Link value="${geomEsc(v)}"/>`).join('')}</LinkList>`;
      break;
    case 'partShape':
      type = 'Part::PropertyPartShape';
      inner = p.file ? `<Part file="${geomEsc(p.file)}"/>` : '';
      break;
    case 'geometryList':
      type = 'Part::PropertyGeometryList';
      inner = `<GeometryList count="${p.geoms.length}">${p.geoms.map(geometryXml).join('')}</GeometryList>`;
      break;
    case 'constraintList':
      type = 'Sketcher::PropertyConstraintList';
      inner = `<ConstraintList count="${p.constraints.length}">${p.constraints.map(constraintXml).join('')}</ConstraintList>`;
      break;
    }
  return `<Property name="${geomEsc(name)}" type="${type}">${inner}</Property>`;
}

export interface FcObjectXml {
  type: string;
  name: string;
  props: Map<string, FcProp> | [string, FcProp][];
  extensions?: { type: string; name: string }[];
}

function propsOf(o: FcObjectXml): [string, FcProp][] {
  return o.props instanceof Map ? [...o.props.entries()] : o.props;
}

/** 从 link / 表达式属性收集对象依赖（写 `<ObjectDeps>` 用）。 */
function objectDeps(o: FcObjectXml): string[] {
  const deps = new Set<string>();
  for (const [, p] of propsOf(o)) {
    if (p.tag === 'link') if (p.value) deps.add(p.value);
    if (p.tag === 'xlink') if (p.value) deps.add(p.value);
    if (p.tag === 'hiddenLink') if (p.value) deps.add(p.value);
    if (p.tag === 'linkList') for (const v of p.value) if (v) deps.add(v);
    if (p.tag === 'linkSub' && p.base) deps.add(p.base);
    if (p.tag === 'linkSubList') for (const e of p.entries) if (e.base) deps.add(e.base);
    if (p.tag === 'expressionEngine') {
      for (const b of p.bindings) {
        for (const m of b.expression.matchAll(/([A-Za-z_][A-Za-z0-9_]*)\.[A-Za-z_]/g)) {
          if (m[1]) deps.add(m[1]);
        }
      }
    }
  }
  return [...deps];
}

export interface BuildDocumentOptions {
  label: string;
  objects: FcObjectXml[];
  /** 固定或随机生成的文档 Uid。 */
  uid?: string;
  created?: string;
}

/** 确定性默认创建/修改时间（方案 §5.2-2：同输入字节级相同；可用 opts.created 覆盖）。 */
const DEFAULT_CREATED = '2026-01-01T00:00:00.000Z';

/** 构造一份完整 Document.xml（SchemaVersion=4，对齐 FreeCAD 1.1 读入）。 */
export function buildDocumentXml(opts: BuildDocumentOptions): string {
  const objects = opts.objects;
  const names = new Set<string>();
  for (const o of objects) {
    if (names.has(o.name)) throw new Error(`duplicate FCStd object name: ${o.name}`);
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(o.name)) throw new Error(`invalid FCStd object name: ${o.name}`);
    names.add(o.name);
  }
  const now = opts.created ?? DEFAULT_CREATED;
  const uid = opts.uid ?? '00000000-0000-4000-8000-000000000001';

  const docProps = [
    `<Property name="Comment" type="App::PropertyString"><String value=""/></Property>`,
    `<Property name="Company" type="App::PropertyString"><String value=""/></Property>`,
    `<Property name="CreatedBy" type="App::PropertyString"><String value=""/></Property>`,
    `<Property name="CreationDate" type="App::PropertyString" status="16777217"><String value="${geomEsc(now)}"/></Property>`,
    `<Property name="Id" type="App::PropertyString"><String value=""/></Property>`,
    `<Property name="Label" type="App::PropertyString" status="134217728"><String value="${geomEsc(opts.label)}"/></Property>`,
    `<Property name="LastModifiedBy" type="App::PropertyString"><String value=""/></Property>`,
    `<Property name="LastModifiedDate" type="App::PropertyString" status="16777217"><String value="${geomEsc(now)}"/></Property>`,
    `<Property name="License" type="App::PropertyString"><String value=""/></Property>`,
    `<Property name="ShowHidden" type="App::PropertyBool" status="16777216"><Bool value="false"/></Property>`,
    `<Property name="TipName" type="App::PropertyString" status="524288"><String value=""/></Property>`,
    `<Property name="Uid" type="App::PropertyUUID" status="16777217"><Uuid value="${geomEsc(uid)}"/></Property>`,
    `<Property name="UnitSystem" type="App::PropertyEnumeration" status="16"><Integer value="0"/></Property>`,
  ];

  const depsXml = objects.map((o) => {
    const d = objectDeps(o);
    return `<ObjectDeps Name="${geomEsc(o.name)}" Count="${d.length}">${d.map((n) => `<Dep Name="${geomEsc(n)}"/>`).join('')}</ObjectDeps>`;
  }).join('');

  const indexXml = objects.map((o, i) => `<Object type="${geomEsc(o.type)}" name="${geomEsc(o.name)}" id="${i + 1}" />`).join('');

  const dataXml = objects.map((o) => {
    const extXml = o.extensions && o.extensions.length > 0
      ? `<Extensions Count="${o.extensions.length}">${o.extensions.map((e) => `<Extension type="${geomEsc(e.type)}" name="${geomEsc(e.name)}"></Extension>`).join('')}</Extensions>`
      : '';
    const props = propsOf(o).map(([n, p]) => serializeProperty(n, p)).join('');
    return `<Object name="${geomEsc(o.name)}"${extXml ? ' Extensions="True"' : ''}>${extXml}<Properties Count="${propsOf(o).length}">${props}</Properties></Object>`;
  }).join('');

  return `<?xml version='1.0' encoding='utf-8'?>
<Document SchemaVersion="4" ProgramVersion="1.1" FileVersion="1">
  <Properties Count="${docProps.length}">${docProps.join('')}</Properties>
  <Objects Count="${objects.length}" Dependencies="1">${depsXml}${indexXml}</Objects>
  <ObjectData Count="${objects.length}">${dataXml}</ObjectData>
</Document>
`;
}

/**
 * 构造最小 GuiDocument.xml：仅写 ShapeColor / Transparency / Visibility。
 * FreeCAD PropertyColor 的打包值布局为 0xRRGGBB00（低 8 位为 0，透明/透明度在 Transparency Percent 属性）。
 */
export function buildGuiDocumentXml(items: { name: string; visible: boolean; color?: Vec3; opacity?: number }[]): string {
  const vps = items.map((it) => {
    const props: string[] = [];
    if (it.color) {
      const [r, g, b] = it.color.map((v) => Math.max(0, Math.min(255, Math.round(v)))) as Vec3;
      const packed = (((r << 24) | (g << 16) | (b << 8)) >>> 0).toString();
      props.push(`<Property name="ShapeColor" type="App::PropertyColor" status="1"><PropertyColor value="${packed}"/></Property>`);
    }
    if (it.opacity !== undefined) {
      const transparency = Math.max(0, Math.min(100, Math.round((1 - it.opacity) * 100)));
      props.push(`<Property name="Transparency" type="App::PropertyPercent" status="1"><Integer value="${transparency}"/></Property>`);
    }
    props.push(`<Property name="Visibility" type="App::PropertyBool" status="1"><Bool value="${it.visible ? 'true' : 'false'}"/></Property>`);
    return `<ViewProvider name="${geomEsc(it.name)}" expanded="0"><Properties Count="${props.length}" TransientCount="0">${props.join('')}</Properties></ViewProvider>`;
  }).join('');
  return `<?xml version='1.0' encoding='utf-8'?>
<!--
 FreeCAD Document, see https://www.freecad.org for more information...
-->
<Document SchemaVersion="1" HasExpansion="1">
    <Expand />
    <ViewProviderData Count="${items.length}">${vps}</ViewProviderData>
</Document>
`;
}

/** 常用属性构造器。 */
export const fprops = {
  string: (value: string): FcProp => ({ tag: 'string', type: 'App::PropertyString', value }),
  bool: (value: boolean): FcProp => ({ tag: 'bool', type: 'App::PropertyBool', value }),
  length: (value: number): FcProp => ({ tag: 'float', type: 'App::PropertyLength', value }),
  quantity: (value: number): FcProp => ({ tag: 'float', type: 'App::PropertyQuantity', value }),
  distance: (value: number): FcProp => ({ tag: 'float', type: 'App::PropertyDistance', value }),
  angle: (value: number): FcProp => ({ tag: 'float', type: 'App::PropertyAngle', value }),
  float: (value: number, type = 'App::PropertyFloat'): FcProp => ({ tag: 'float', type, value }),
  int: (value: number, type: 'App::PropertyEnumeration' | 'App::PropertyInteger' | 'App::PropertyIntegerConstraint' = 'App::PropertyInteger'): FcProp => ({ tag: 'int', type, value }),
  varFloat: (value: number): FcProp => ({ tag: 'varFloat', value }),
  linkSub: (base: string, subs: string[]): FcProp => ({ tag: 'linkSub', base, subs }),
  linkSubList: (entries: { base: string; subs: string[] }[]): FcProp => ({ tag: 'linkSubList', entries }),
  filletEdges: (file: string, entries: { edge: number; r1: number; r2: number }[]): FcProp => ({ tag: 'filletEdges', file, entries }),
  enum: (value: number): FcProp => ({ tag: 'int', type: 'App::PropertyEnumeration', value }),
  placement: (value: FcPlacement): FcProp => ({ tag: 'placement', value }),
  vector: (value: Vec3): FcProp => ({ tag: 'vector', value }),
  link: (value: string): FcProp => ({ tag: 'link', value }),
  xlink: (value: string): FcProp => ({ tag: 'xlink', value }),
  hiddenLink: (value: string): FcProp => ({ tag: 'hiddenLink', value }),
  linkList: (value: string[]): FcProp => ({ tag: 'linkList', value }),
  partShape: (file?: string): FcProp => ({ tag: 'partShape', file }),
  geometryList: (geoms: import('@faicad/faijs/sketch').FcstdSketchGeom[]): FcProp => ({ tag: 'geometryList', geoms }),
  constraintList: (constraints: import('@faicad/faijs/sketch').FcstdSketchCon[]): FcProp => ({ tag: 'constraintList', constraints }),
  expressionEngine: (bindings: { path: string; expression: string }[]): FcProp => ({ tag: 'expressionEngine', bindings }),
};