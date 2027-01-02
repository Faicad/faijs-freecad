/**
 * 规划器：静态映射表。把 faijs 语句 + 转换期事实 → FCStd 节点（IR）。
 *
 * 铁律：每条语句的发射类型由 callee 与实参形态**静态**决定；未登记 op / 不可表达
 * 的形态 → 显式 gap（拒绝发货）。S-A 定稿：无 frozen 通用兜底、无 scripted 内嵌代码；
 * 无原生对象类型、但已在 REGISTERED_COMPUTED_CALLEES 登记的 op，转换期把 faijs 内核
 * 算出的结果写入 Part::Feature 载体（op 级 computed，仍带 Shape 缓存与 op 语义 notes）。
 */
import {
  expandShapes,
  toFreeCadConstraints,
  toFreeCadGeoms,
  type FcstdSketchCon,
  type FcstdSketchGeom,
  type ProjectedConstraints,
  type SketchConstraint,
  type SketchGeom,
} from '@faicad/faijs/sketch';
// 0.54.0：`contourAnglesToRadians` 已随 legacy profile `arc` 段一并移除
// （faijs 6bd714d9）；本函数自行按弧度解释 centerAngleArc 的 start/endAngle。
import {
  FcGapError,
  IDENTITY_PLACEMENT,
  type FcGap,
  type FcLedger,
  type FcLedgerEntry,
  type FcModel,
  type FcNode,
  type FcPlacement,
  type FcProp,
  type Vec3,
} from './ir.js';
import type { FrontendLine, FrontendResult } from './frontend.js';
import { evalScalarExpr, evalStaticExpr, isHostRef } from './frontend.js';
import type { AssemblyTransformFact, HostLibs, RehearsalFacts, ShapeFacts } from './rehearse.js';
import { fprops, isFreeCadConstraintType } from './xml.js';
import { selectionQueryKind, type TopoEntityKind } from '../topology-ref.js';

/** 建模语句的已知 op（用于账本/非建模分类，未列出的 callee 一律 gap）。 */
const MODELING_CALLEES = new Set([
  'box', 'cylinder', 'cone', 'sphere', 'wedge', 'torus',
  'union', 'subtract', 'intersect', 'boolean', 'cut', 'fuse',
  'compound', 'createSketch', 'sketch', 'sketchOnPlane', 'sketchOnFace', 'sketchOnSurface', 'profile',
  'extrude', 'revolve', 'sweep', 'loft',
  'fillet', 'chamfer', 'shell', 'hole', 'pocket', 'drill', 'punchHole',
  'translate', 'rotate', 'place', 'scale', 'mirror', 'alignTo', 'applyMatrix', 'pattern',
  'gridPattern', 'rectangularPattern',
  'beginSketch', 'rect', 'circle', 'build', 'line', 'polyline', 'arc', 'close', 'moveTo', 'lineTo', 'roundedRect', 'polygon', 'slot', 'trapezoid', 'ellipse', 'bspline', 'point',
  'group', 'assembly', 'do_assemble', 'text', 'svgExtrude', 'dxfExtrude', 'screw', 'import_brep', 'copy', 'clone',
  'importStep', 'load',
  'filletVariable', 'offset2d', 'thicken', 'draft', 'draftPrism', 'split', 'fai_split', 'splitByPlane', 'sectionByPlane',
  'halfSpace', 'interpolateSurface', 'defeature', 'sew', 'sewAndSolidify', 'solidFromFaces', 'reverseShape', 'unifySameDomain',
  'removeHolesFromFace', 'loftAdvanced', 'sweepRaw', 'fai_drill', 'fai_drill_tapper', 'fai_extrude',
  'edge', 'circleArc', 'ellipseEdge', 'ellipseArc', 'tangentArc', 'approximateCurve', 'interpolateCurve', 'nurbsCurve',
  'curveDegreeElevate', 'curveKnotInsert', 'curveKnotRemove',
  'wireFromEdges', 'wire', 'faceFromWire', 'makeSolid', 'reverseSurfaceU', 'outerWire', 'faceOnSurface', 'nonPlanarFace', 'liftCurve2d',
  'locate', 'offset', 'heal', 'simplify', 'fixShape', 'healSolid', 'fixSelfIntersection', 'autoHeal',
  'complexExtrude', 'twistExtrude', 'roof', 'boss', 'thread', 'convexHull', 'makeBaseBox', 'ellipsoid',
  'import_step', 'fromMesh', 'fillSurface',
]);

/**
 * S-A §4 已登记的 computed op：FreeCAD 无对应原生对象类型（或无参数化表达），
 * faijs 内核按 op 语义算出结果 → 转换期写入 Part::Feature 载体 Shape（一次性快照）。
 * 仅在语句单输出且 faijs 给出了该输出的 BREP 事实时启用；否则仍显式 gap。
 * 不属于此集合的 op 失败仍按 gap 处理（不存在通用冻结兜底）。
 */
const REGISTERED_COMPUTED_CALLEES = new Set([
  'copy',
  'defeature', 'sew', 'sewAndSolidify', 'solidFromFaces', 'reverseShape',
  'unifySameDomain', 'split', 'sectionByPlane', 'interpolateSurface',
  'fai_drill', 'fai_drill_tapper', 'thicken', 'draft', 'draftPrism', 'loftAdvanced', 'sweepRaw',
  'screw', 'svgExtrude', 'dxfExtrude',
  'edge', 'circleArc', 'ellipseEdge', 'ellipseArc', 'tangentArc',
  'wireFromEdges', 'wire', 'faceFromWire', 'makeSolid', 'reverseSurfaceU', 'outerWire', 'faceOnSurface', 'nonPlanarFace', 'liftCurve2d',
  'approximateCurve', 'interpolateCurve', 'nurbsCurve', 'curveDegreeElevate', 'curveKnotInsert', 'curveKnotRemove',
  'sketch', 'sketchOnFace', 'sketchOnSurface', 'halfSpace', 'fai_extrude', 'text', 'removeHolesFromFace',
  'rotate', 'locate', 'offset', 'heal', 'simplify', 'fixShape', 'healSolid', 'fixSelfIntersection',
  'complexExtrude', 'twistExtrude', 'roof', 'boss', 'thread', 'convexHull', 'makeBaseBox', 'ellipsoid', 'applyMatrix',
  'sweep', 'loft', 'fillSurface',
  'fromMesh',
]);

/** 已登记的多输出 computed op（每个输出变量各自一个 Part::Feature 形状快照）。 */
const MULTI_OUTPUT_COMPUTED_CALLEES = new Set(['fai_split', 'splitByPlane']);

/** 查询/非建模 op：不产生 FC 对象，也不进 gap（结果只能被转换期求值使用）。 */
const NON_MODELING_CALLEES = new Set([
  'bboxMin', 'bboxMax', 'bboxCenter', 'bboxSize', 'boundingBox', 'bbox',
  'volume', 'area', 'centerOfMass', 'faceNormal', 'faceNormalAt', 'faceAt', 'edgeAt',
  'section', 'sections', 'compareSections', 'isSolid', 'isValid', 'count', 'findFaces', 'findEdges',
  'getAppearance', 'toMesh', 'triangles',
  // 查询 / 度量 / 导出 / 诊断 / 装配与 PMI 信息查询：不产生 FC 几何对象，
  // 结果只供脚本内表达式使用（转换期已由 rehearsal 求值，不参与建模图）。
  'length', 'bounds3D', 'validateSolid', 'checkShape', 'evolution', 'lineage',
  'bandProfiles', 'sliceBandProfiles', 'formatBandProfilesSummary',
  'profileFromRings', 'sectionsToJson',
  'exportStl', 'exportBrep', 'exportStep', 'exportStepInfo', 'export3mf',
  'toSVG', 'toMultiviewSVG', 'toPNG', 'toMultiviewPNG',
  'isEdge', 'isFace', 'isShell', 'isVertex', 'isWire', 'isCompound', 'isCompSolid', 'isEqual', 'isSameShape',
  'curveIsPeriodic', 'containsPoint', 'isInside', 'distanceBetween', 'inertia',
  'linearCenterOfMass', 'volumeCenterOfMass', 'inspectMassProps',
  'shapeInfo', 'faceDetails', 'edgeDetails', 'projectPointOnEdge', 'projectPointOnFace',
  'classifyPointOnFace', 'uvFromPoint', 'vertexPosition', 'subShapeCount', 'iterShapes', 'commonCells',
  'faceCount', 'edgeCount', 'vertexCount', 'shapeType',
  'jointTrajectory', 'inverseKinematics', 'mechanismDOF',
  'viewCamera', 'projectView', 'projectSheet', 'setBooleanOperandValidation',
  'formatThreadHole', 'formatGeneralNote', 'asset',
  'faceFrame', 'planeFrame',
  'select', 'sharedEdge', 'sharedEdges', 'created', 'explainSelector', 'explainSelection',
  'pmiItems', 'pmiOn', 'pmiDatums', 'pmiThreads', 'pmiGeneralNotes',
  'pmiGeneralSurfaceTextures', 'pmiLocalSurfaceTextures',
]);

const PMI_RECEIVER_METHODS = new Set([
  'addDatum', 'addGeneralNote', 'addGeneralSurfaceTexture', 'addLocalSurfaceTexture',
]);

/** 形状接收者链式方法（`shape.fillet(...)` 等）：等价于在实参前补 receiver。 */
const SHAPE_RECEIVER_METHOD_CALLEES = new Set([
  'fillet', 'chamfer', 'shell', 'filletVariable', 'offset2d', 'thicken', 'draft',
  'translate', 'rotate', 'scale', 'mirror', 'pattern',
  'drill', 'pocket', 'punchHole', 'cut', 'fuse', 'union', 'subtract', 'intersect',
]);

const RECEIVER_QUERY_METHODS = new Set([
  'bboxMin', 'bboxMax', 'bboxCenter', 'bboxSize', 'boundingBox', 'bbox',
  'volume', 'area', 'centerOfMass', 'faceNormal', 'faceNormalAt', 'faceAt', 'edgeAt',
  'section', 'sections', 'compareSections', 'isSolid', 'isValid', 'getAppearance',
]);

const APPEARANCE_METHODS = new Set(['setColor', 'setOpacity', 'setAppearance', 'setMaterial']);

/**
 * 已解析的形状实参：`$shape` 是当前节点名（link/Base 等 FreeCAD 引用用），
 * `$var` 是脚本侧源变量名（facts / 选择器基准比对用）。两者在变量被重赋值
 * （节点改名 `b` → `b_2`）后不再相等，不得混用。
 */
interface ShapeRef { $shape: string; $var: string }
function isShapeRef(v: unknown): v is ShapeRef {
  return !!v && typeof v === 'object' && '$shape' in (v as object) && typeof (v as ShapeRef).$shape === 'string';
}

interface EntityRefMarker {
  $entityRef: { kind: TopoEntityKind; base: string; ordinal: number };
}
function isEntityRefMarker(v: unknown): v is EntityRefMarker {
  if (!v || typeof v !== 'object' || !('$entityRef' in (v as object))) return false;
  const e = (v as EntityRefMarker).$entityRef;
  return !!e
    && (e.kind === 'edge' || e.kind === 'face' || e.kind === 'vertex')
    && typeof e.base === 'string'
    && typeof e.ordinal === 'number' && Number.isInteger(e.ordinal) && e.ordinal >= 1;
}

/**
 * faijs 0.57.1 topology selection query var: `cad.edges(base[, selector, { kernel: 'occt' }])`.
 * Without a selector it is only usable as the receiver of `.nth(idx, { kernel: 'occt' })`.
 * With an OCCT selector it denotes a filtered Selection passed directly to an op slot.
 */
interface SelectionQueryMarker {
  $selection: {
    kind: TopoEntityKind;
    base: string;
    selector?: string;
    selectorStmtId?: string;
  };
}
function isSelectionQueryMarker(v: unknown): v is SelectionQueryMarker {
  if (!v || typeof v !== 'object' || !('$selection' in (v as object))) return false;
  const s = (v as SelectionQueryMarker).$selection;
  return !!s && typeof s.base === 'string'
    && (s.kind === 'edge' || s.kind === 'face' || s.kind === 'vertex');
}

/**
 * faijs 0.57.1 geometry sub-shape constructors moved to `occt.edgeN/faceN/vertexN`
 * (previously `cad.*`). They are still NOT valid topology-slot selectors.
 * Keep them as an explicit marker so resolveEdgeNumbers/faceNumbers can fail
 * closed with `topology-slot-non-entity:<callee>`.
 */
interface LegacyGeomMarker { $legacyGeom: 'edgeN' | 'faceN' | 'vertexN' }
function isLegacyGeomMarker(v: unknown): v is LegacyGeomMarker {
  if (!v || typeof v !== 'object' || !('$legacyGeom' in (v as object))) return false;
  const g = (v as LegacyGeomMarker).$legacyGeom;
  return g === 'edgeN' || g === 'faceN' || g === 'vertexN';
}

type ResolveResult = { ok: true; value: unknown } | { ok: false; reason: string };

class LineFail extends Error {
  constructor(public readonly reason: string) {
    super(reason);
  }
}

function fail(reason: string): never {
  throw new LineFail(reason);
}

function resolveRaw(raw: unknown, params: Record<string, unknown>): ResolveResult {
  if (isHostRef(raw)) {
    const name = raw.name ?? '';
    if (raw.kind === 'var-ref' || raw.kind === 'param-ref') {
      if (name in params) return { ok: true, value: params[name] };
      return { ok: false, reason: `unresolved-ref:${name}` };
    }
    return { ok: false, reason: `unsupported-arg-ref:${raw.kind}` };
  }
  if (Array.isArray(raw)) {
    const out: unknown[] = [];
    for (let i = 0; i < raw.length; i++) {
      const r = resolveRaw(raw[i], params);
      if (!r.ok) return { ok: false, reason: `${r.reason}[${i}]` };
      out.push(r.value);
    }
    return { ok: true, value: out };
  }
  if (raw && typeof raw === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      const r = resolveRaw(v, params);
      if (!r.ok) return { ok: false, reason: `${r.reason}.${k}` };
      out[k] = r.value;
    }
    return { ok: true, value: out };
  }
  return { ok: true, value: raw };
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v) && !isShapeRef(v);
}

function isVec3(v: unknown): v is Vec3 {
  return Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n));
}

function num(v: unknown, what: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) fail(`expected-number:${what}`);
  return v;
}

function vec3(v: unknown, what: string): Vec3 {
  if (!isVec3(v)) fail(`expected-vec3:${what}`);
  return [v[0], v[1], v[2]];
}

type Quat = [w: number, x: number, y: number, z: number];
function quatMul(a: Quat, b: Quat): Quat {
  const [aw, ax, ay, az] = a;
  const [bw, bx, by, bz] = b;
  return [
    aw * bw - ax * bx - ay * by - az * bz,
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
  ];
}

/** faijs rotate：轴角（弧度，绕单位轴 axis 旋转 angle）→ 四元数。 */
function axisAngleRadToQuat(axis: Vec3, angle: number): Quat {
  const h = angle / 2;
  const s = Math.sin(h);
  return [Math.cos(h), axis[0] * s, axis[1] * s, axis[2] * s];
}

/** 把本地 +Z 轴旋转到给定单位方向的四元数。 */
function quatFromZTo(d: Vec3): Quat {
  const cos = d[2];
  if (cos > 1 - 1e-12) return [1, 0, 0, 0];
  if (cos < -1 + 1e-12) return [0, 1, 0, 0];
  const w = Math.sqrt((1 + cos) / 2);
  return [w, -d[1] / (2 * w), d[0] / (2 * w), 0];
}

function rotateVecByQuat(q: Quat, v: Vec3): Vec3 {
  const [w, x, y, z] = q;
  const [vx, vy, vz] = v;
  // v' = v + 2 * cross(q.xyz, cross(q.xyz, v) + w*v)
  const cx = y * vz - z * vy;
  const cy = z * vx - x * vz;
  const cz = x * vy - y * vx;
  return [
    vx + 2 * (y * cz - z * cy + w * cx),
    vy + 2 * (z * cx - x * cz + w * cy),
    vz + 2 * (x * cy - y * cx + w * cz),
  ];
}

/** 把 faijs 装配求解得到的成员刚体变换左乘到节点 Placement 上（p' = R·(p−pivot)+pivot+translation）。 */
function applyAssemblyTransform(p0: FcPlacement, t: AssemblyTransformFact): FcPlacement {
  const qT: Quat = [t.quaternion[3], t.quaternion[0], t.quaternion[1], t.quaternion[2]];
  const q0: Quat = [p0.q3, p0.q0, p0.q1, p0.q2];
  const qNew = quatMul(qT, q0);
  const len = Math.hypot(...qNew) || 1;
  const rp = rotateVecByQuat(qT, t.pivot);
  const delta: Vec3 = [
    t.pivot[0] - rp[0] + t.translation[0],
    t.pivot[1] - rp[1] + t.translation[1],
    t.pivot[2] - rp[2] + t.translation[2],
  ];
  const rt0 = rotateVecByQuat(qT, [p0.px, p0.py, p0.pz]);
  return {
    px: rt0[0] + delta[0],
    py: rt0[1] + delta[1],
    pz: rt0[2] + delta[2],
    q0: qNew[1] / len,
    q1: qNew[2] / len,
    q2: qNew[3] / len,
    q3: qNew[0] / len,
  };
}

function shapeRef(v: unknown, what: string): string {
  if (!isShapeRef(v)) fail(`expected-shape-ref:${what}`);
  return v.$shape;
}

/** 已解析形状实参对应的脚本源变量名（转换期 facts / edgeRef 基准都用这个名字）。 */
function shapeVar(v: unknown, what: string): string {
  if (!isShapeRef(v)) fail(`expected-shape-ref:${what}`);
  return typeof v.$var === 'string' ? v.$var : v.$shape;
}

function norm(v: Vec3): Vec3 {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (len < 1e-15) fail('zero-vector');
  return [v[0] / len, v[1] / len, v[2] / len];
}
function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

/** 旋转矩阵（列向量为局部 x/y/z 在世界系的方向）→ 四元数。 */
function quatFromBasis(x: Vec3, y: Vec3, z: Vec3): { q0: number; q1: number; q2: number; q3: number } {
  const m00 = x[0], m10 = x[1], m20 = x[2];
  const m01 = y[0], m11 = y[1], m21 = y[2];
  const m02 = z[0], m12 = z[1], m22 = z[2];
  const tr = m00 + m11 + m22;
  let q0: number, q1: number, q2: number, q3: number;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1) * 2;
    q3 = 0.25 * s;
    q0 = (m21 - m12) / s;
    q1 = (m02 - m20) / s;
    q2 = (m10 - m01) / s;
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
    q3 = (m21 - m12) / s;
    q0 = 0.25 * s;
    q1 = (m01 + m10) / s;
    q2 = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
    q3 = (m02 - m20) / s;
    q0 = (m01 + m10) / s;
    q1 = 0.25 * s;
    q2 = (m12 + m21) / s;
  } else {
    const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
    q3 = (m10 - m01) / s;
    q0 = (m02 + m20) / s;
    q1 = (m12 + m21) / s;
    q2 = 0.25 * s;
  }
  return { q0, q1, q2, q3 };
}

/** 与 faijs `geometry2d/bridge/plane.ts` 的 NAMED_PLANES 同口径（xDir=xAxis, zDir=normal）。 */
const NAMED_PLANES: Record<string, { xAxis: Vec3; normal: Vec3 }> = {
  XY: { xAxis: [1, 0, 0], normal: [0, 0, 1] },
  YZ: { xAxis: [0, 1, 0], normal: [1, 0, 0] },
  ZX: { xAxis: [0, 0, 1], normal: [0, 1, 0] },
  XZ: { xAxis: [1, 0, 0], normal: [0, -1, 0] },
  YX: { xAxis: [0, 1, 0], normal: [0, 0, -1] },
  ZY: { xAxis: [0, 0, 1], normal: [-1, 0, 0] },
  front: { xAxis: [1, 0, 0], normal: [0, 0, 1] },
  back: { xAxis: [-1, 0, 0], normal: [0, 0, -1] },
  left: { xAxis: [0, 0, 1], normal: [-1, 0, 0] },
  right: { xAxis: [0, 0, -1], normal: [1, 0, 0] },
  top: { xAxis: [1, 0, 0], normal: [0, 1, 0] },
  bottom: { xAxis: [1, 0, 0], normal: [0, -1, 0] },
};

interface PlaneFrame {
  origin: Vec3;
  xAxis: Vec3;
  normal: Vec3;
}

/** 正交化平面框架（xAxis 投影到与 normal 垂直，y = normal × x）。 */
function orthonormalFrame(origin: Vec3, normalRaw: Vec3, xAxisRaw: Vec3): PlaneFrame {
  const n = norm(normalRaw);
  const x0 = norm(xAxisRaw);
  const dot = n[0] * x0[0] + n[1] * x0[1] + n[2] * x0[2];
  if (Math.abs(dot) > 1e-6) fail('plane-normal-parallel-xAxis');
  const y = norm(cross(n, x0));
  const x = norm(cross(y, n));
  return { origin, xAxis: x, normal: n };
}

function frameToPlacement(f: PlaneFrame): FcPlacement {
  const n = f.normal;
  const x = f.xAxis;
  const y = norm(cross(n, x));
  const q = quatFromBasis(x, y, n);
  return { px: f.origin[0], py: f.origin[1], pz: f.origin[2], ...q };
}

/** Placement 旋转后的局部 Z 轴（即草图平面法向）。 */
function placementNormal(p: FcPlacement): Vec3 {
  const x = p.q0, y = p.q1, z = p.q2, w = p.q3;
  return [
    2 * (x * z + y * w),
    2 * (y * z - x * w),
    1 - 2 * (x * x + y * y),
  ];
}

/** PlaneSpec（裸名字符串 / {name|plane, origin?, offset?} / {origin, normal, xAxis}）→ 平面框架。 */
function planeFrame(plane: unknown): PlaneFrame {
  if (plane === undefined || plane === null || plane === 'XY') {
    return orthonormalFrame([0, 0, 0], NAMED_PLANES.XY!.normal, NAMED_PLANES.XY!.xAxis);
  }
  if (typeof plane === 'string') {
    const named = NAMED_PLANES[plane];
    if (!named) fail(`unsupported-plane-name:${plane}`);
    return orthonormalFrame([0, 0, 0], named.normal, named.xAxis);
  }
  if (!isPlainObject(plane)) fail('invalid-plane');
  const nameRaw = plane.name ?? plane.plane;
  if (nameRaw !== undefined) {
    if (typeof nameRaw !== 'string') fail('invalid-plane-name');
    const named = NAMED_PLANES[nameRaw];
    if (!named) fail(`unsupported-plane-name:${nameRaw}`);
    if (plane.normal !== undefined) fail('plane-spec-conflict-name-and-normal');
    const base = plane.origin === undefined ? ([0, 0, 0] as Vec3) : vec3(plane.origin, 'plane.origin');
    const offset = plane.offset === undefined ? 0 : num(plane.offset, 'plane.offset');
    const n = norm(named.normal);
    const origin: Vec3 = [base[0] + offset * n[0], base[1] + offset * n[1], base[2] + offset * n[2]];
    return orthonormalFrame(origin, named.normal, named.xAxis);
  }
  const origin = plane.origin === undefined ? ([0, 0, 0] as Vec3) : vec3(plane.origin, 'plane.origin');
  if (plane.normal === undefined) fail('plane-missing-normal');
  const normal = vec3(plane.normal, 'plane.normal');
  const xAxisRaw = plane.xAxis;
  if (xAxisRaw === undefined) fail('plane-missing-xAxis');
  const xAxis = vec3(xAxisRaw, 'plane.xAxis');
  return orthonormalFrame(origin, normal, xAxis);
}

function placementFromFrames(plane: unknown): FcPlacement {
  return frameToPlacement(planeFrame(plane));
}

/** 2D 轮廓段（faijs ProfileLoop segments）→ canonical sketch geoms（弧度）。 */
function contoursToCanonicalGeoms(contoursRaw: unknown): SketchGeom[] {
  if (!Array.isArray(contoursRaw)) fail('contours-missing-array');
  // 一层嵌套数组压平（与 faijs flattenContours 一致）
  const loops: unknown[] = [];
  for (const c of contoursRaw) {
    if (Array.isArray(c)) loops.push(...c);
    else loops.push(c);
  }
  const geoms: SketchGeom[] = [];
  const TAU = 2 * Math.PI;
  const pushArcOrCircle = (cx: number, cy: number, radius: number, aStart: number, aEnd: number, ccw: boolean) => {
    if (!(radius > 0)) fail('contour-arc-nonpositive-radius');
    // FreeCAD arc 从 a0 逆时针到 a1；CW 弧交换端点。
    const a0raw = ccw ? aStart : aEnd;
    const a1raw = ccw ? aEnd : aStart;
    const a0 = a0raw;
    let a1 = a1raw;
    while (a1 <= a0 + 1e-12) a1 += TAU;
    const sweep = a1 - a0;
    if (sweep >= TAU - 1e-9) {
      geoms.push({ kind: 'circle', cx, cy, r: radius });
    } else {
      geoms.push({ kind: 'arc', cx, cy, r: radius, a0, a1 });
    }
  };
  for (let li = 0; li < loops.length; li++) {
    const loop = loops[li];
    if (!isPlainObject(loop) || !Array.isArray(loop.segments)) fail(`contours-loop-${li}-missing-segments`);
    for (const segRaw of loop.segments as unknown[]) {
      if (!isPlainObject(segRaw)) fail(`contours-loop-${li}-invalid-segment`);
      const seg = segRaw as Record<string, unknown>;
      const kind = seg.kind;
      if (kind === 'line') {
        geoms.push({
          kind: 'line',
          x1: num(seg.x1, 'line.x1'), y1: num(seg.y1, 'line.y1'),
          x2: num(seg.x2, 'line.x2'), y2: num(seg.y2, 'line.y2'),
        });
      } else if (kind === 'centerAngleArc') {
        const cx = num(seg.cx, 'arc.cx'), cy = num(seg.cy, 'arc.cy');
        const radius = num(seg.radius, 'arc.radius');
        const a0 = num(seg.startAngle, 'arc.startAngle'), a1 = num(seg.endAngle, 'arc.endAngle');
        pushArcOrCircle(cx, cy, radius, a0, a1, seg.ccw !== false);
      } else if (kind === 'centerStartEndArc') {
        const cx = num(seg.cx, 'arc.cx'), cy = num(seg.cy, 'arc.cy');
        const x1 = num(seg.x1, 'arc.x1'), y1 = num(seg.y1, 'arc.y1');
        const x2 = num(seg.x2, 'arc.x2'), y2 = num(seg.y2, 'arc.y2');
        const radius = Math.hypot(x1 - cx, y1 - cy);
        if (!(radius > 0)) fail('contour-arc-zero-radius');
        const aStart = Math.atan2(y1 - cy, x1 - cx);
        const aEnd = Math.atan2(y2 - cy, x2 - cx);
        let ccw: boolean;
        if (seg.direction === 'ccw') ccw = true;
        else if (seg.direction === 'cw') ccw = false;
        else if (seg.direction === 'short' || seg.direction === 'long') {
          let ccwDelta = aEnd - aStart;
          while (ccwDelta <= 0) ccwDelta += TAU;
          while (ccwDelta > TAU) ccwDelta -= TAU;
          if (Math.abs(ccwDelta - Math.PI) <= 1e-7) fail('contour-arc-diametric-direction-ambiguous');
          ccw = seg.direction === 'short' ? ccwDelta < Math.PI : ccwDelta > Math.PI;
        } else if (typeof seg.direction === 'string') {
          fail(`contour-arc-direction-unsupported:${seg.direction}`);
        } else {
          ccw = seg.ccw !== false;
        }
        const samePoint = Math.hypot(x2 - x1, y2 - y1) <= 1e-9 * Math.max(1, radius);
        if (samePoint) {
          geoms.push({ kind: 'circle', cx, cy, r: radius });
        } else {
          pushArcOrCircle(cx, cy, radius, aStart, aEnd, ccw);
        }
      } else if (kind === 'centerSweepArc') {
        const cx = num(seg.cx, 'arc.cx'), cy = num(seg.cy, 'arc.cy');
        const radius = num(seg.radius, 'arc.radius');
        const a0 = num(seg.startAngle, 'arc.startAngle');
        const sweep = num(seg.sweepAngle, 'arc.sweepAngle');
        // faijs centerSweepArc：有符号扫角，正=逆时针、负=顺时针。
        pushArcOrCircle(cx, cy, radius, a0, a0 + sweep, sweep > 0);
      } else if (kind === 'spline') {
        const polesFlat = Array.isArray(seg.poles) ? seg.poles : [];
        if (polesFlat.length < 4 || polesFlat.length % 2 !== 0) fail('contour-spline-bad-poles');
        const poles: { x: number; y: number }[] = [];
        for (let i = 0; i < polesFlat.length; i += 2) {
          poles.push({ x: num(polesFlat[i], 'spline.poles'), y: num(polesFlat[i + 1], 'spline.poles') });
        }
        const degree = num(seg.degree ?? 1, 'spline.degree');
        if (!(degree >= 1) || !Number.isInteger(degree)) fail('contour-spline-bad-degree');
        const rawKnots = Array.isArray(seg.knots) ? seg.knots : [];
        const rawMult = Array.isArray(seg.multiplicities) ? seg.multiplicities : undefined;
        if (rawKnots.length === 0) fail('contour-spline-bad-knots');
        const knots: number[] = [];
        if (rawMult) {
          if (rawMult.length !== rawKnots.length) fail('contour-spline-bad-multiplicities');
          for (let i = 0; i < rawKnots.length; i++) {
            const k = num(rawKnots[i], 'spline.knots');
            const m = num(rawMult[i], 'spline.multiplicities');
            if (!Number.isInteger(m) || m < 1) fail('contour-spline-bad-multiplicities');
            for (let j = 0; j < m; j++) knots.push(k);
          }
        } else {
          for (const k of rawKnots) knots.push(num(k, 'spline.knots'));
        }
        if (knots.length !== poles.length + degree + 1) fail('contour-spline-knot-count-mismatch');
        if (Array.isArray(seg.weights)) {
          const ws = seg.weights.map((w) => num(w, 'spline.weights'));
          if (ws.some((w) => Math.abs(w - (ws[0] ?? 1)) > 1e-12 || Math.abs(w - 1) > 1e-12)) fail('contour-spline-rational-unsupported');
        }
        const first = seg.first !== undefined ? num(seg.first, 'spline.first') : knots[degree]!;
        const last = seg.last !== undefined ? num(seg.last, 'spline.last') : knots[knots.length - degree - 1]!;
        const lo = knots[degree]!;
        const hi = knots[knots.length - degree - 1]!;
        if (degree === 1) {
          // 一次样条是折线：按控制点参数线性求值，裁剪到 [first,last] 后逐段发 line。
          const paramOfPole = (j: number) => knots[j + 1]!;
          const evalAt = (t: number): { x: number; y: number } => {
            if (t <= paramOfPole(0)) return { ...poles[0]! };
            if (t >= paramOfPole(poles.length - 1)) return { ...poles[poles.length - 1]! };
            for (let j = 0; j < poles.length - 1; j++) {
              const t0 = paramOfPole(j);
              const t1 = paramOfPole(j + 1);
              if (t >= t0 - 1e-12 && t <= t1 + 1e-12) {
                const span = t1 - t0;
                const u = span > 1e-15 ? (t - t0) / span : 0;
                return { x: poles[j]!.x + (poles[j + 1]!.x - poles[j]!.x) * u, y: poles[j]!.y + (poles[j + 1]!.y - poles[j]!.y) * u };
              }
            }
            return { ...poles[poles.length - 1]! };
          };
          const samples: { x: number; y: number }[] = [evalAt(first)];
          for (let j = 1; j < poles.length; j++) {
            const t = paramOfPole(j);
            if (t > first + 1e-12 && t < last - 1e-12) samples.push({ ...poles[j]! });
          }
          const end = evalAt(last);
          const prev = samples[samples.length - 1]!;
          if (Math.hypot(end.x - prev.x, end.y - prev.y) > 1e-12) samples.push(end);
          for (let i = 0; i + 1 < samples.length; i++) {
            const a = samples[i]!, b = samples[i + 1]!;
            if (Math.hypot(b.x - a.x, b.y - a.y) > 1e-12) {
              geoms.push({ kind: 'line', x1: a.x, y1: a.y, x2: b.x, y2: b.y });
            }
          }
        } else {
          if (Math.abs(first - lo) > 1e-9 || Math.abs(last - hi) > 1e-9) fail('contour-spline-trim-unsupported');
          const geom: SketchGeom = { kind: 'bspline', poles, knots, degree };
          geoms.push(geom);
        }
      } else if (kind === 'ellipse') {
        const cx = num(seg.cx, 'ellipse.cx');
        const cy = num(seg.cy, 'ellipse.cy');
        const majorRadius = num(seg.majorRadius, 'ellipse.majorRadius');
        const minorRadius = num(seg.minorRadius, 'ellipse.minorRadius');
        if (!(majorRadius > 0) || !(minorRadius > 0)) fail('contour-ellipse-nonpositive-radius');
        if (minorRadius > majorRadius) fail('contour-ellipse-minor-exceeds-major');
        const angleXU = num(seg.angleXU ?? 0, 'ellipse.angleXU');
        const startAngle = num(seg.startAngle, 'ellipse.startAngle');
        const endAngle = num(seg.endAngle, 'ellipse.endAngle');
        // Profile 段角度是椭圆参数空间（主轴 = 0），全椭圆约定 0 → 2π。
        // Canonical ellipse 用 a0/a1 表示 ArcOfEllipse；不写 a0/a1 才写
        // Part::GeomEllipse（整椭圆）。方向信息（reversed）不改变曲线几何，
        // FreeCAD 草图按几何端点重建 wire，这里取升序区间。
        const lo = Math.min(startAngle, endAngle);
        const hi = Math.max(startAngle, endAngle);
        const sweep = hi - lo;
        if (sweep <= 1e-12) fail('contour-ellipse-empty-arc');
        if (sweep > TAU + 1e-9) fail('contour-ellipse-span-exceeds-full-turn');
        if (sweep >= TAU - 1e-9) {
          geoms.push({
            kind: 'ellipse', cx, cy,
            rx: majorRadius, ry: minorRadius, angle: angleXU,
          });
        } else {
          geoms.push({
            kind: 'ellipse', cx, cy,
            rx: majorRadius, ry: minorRadius, angle: angleXU,
            a0: lo, a1: hi,
          });
        }
      } else if (kind === 'circle') {
        geoms.push({
          kind: 'circle',
          cx: num(seg.cx, 'circle.cx'), cy: num(seg.cy, 'circle.cy'),
          r: num(seg.radius ?? seg.r, 'circle.radius'),
        });
      } else {
        fail(`contour-seg-unsupported:${String(kind)}`);
      }
    }
  }
  if (geoms.length === 0) fail('contours-empty');
  return geoms;
}

function placementFromPnt(pnt: unknown): FcPlacement {
  if (pnt === undefined) return IDENTITY_PLACEMENT;
  const p = vec3(pnt, 'pnt');
  return { ...IDENTITY_PLACEMENT, px: p[0], py: p[1], pz: p[2] };
}

/**
 * 把 faijs 标量表达式源码翻译成 FreeCAD 表达式模板（仅 + - * /、括号、数字、已知标量参数、Math.PI / MM）。
 * 参数引用写成 `__PARAMS__.<name>` 占位；不可翻译（函数调用、单位常量 RADIAN 等）返回 undefined → 保留具体值不绑定。
 */
function translateLiftableExpr(text: string, knownParams: Set<string>): string | undefined {
  const tokenRe = /\s*(?:(\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|([A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*)?)|([+\-*/()]))/y;
  const tokens: { kind: 'num' | 'id' | 'op'; value: string }[] = [];
  let pos = 0;
  while (pos < text.length) {
    while (pos < text.length && /\s/.test(text[pos]!)) pos++;
    if (pos >= text.length) break;
    tokenRe.lastIndex = pos;
    const m = tokenRe.exec(text);
    if (!m) return undefined;
    if (m[1] !== undefined) tokens.push({ kind: 'num', value: m[1] });
    else if (m[2] !== undefined) tokens.push({ kind: 'id', value: m[2] });
    else if (m[3] !== undefined) tokens.push({ kind: 'op', value: m[3] });
    pos = tokenRe.lastIndex;
  }
  if (tokens.length === 0) return undefined;
  let i = 0;
  const peek = () => tokens[i];
  const parsePrimary = (): string | undefined => {
    const t = peek();
    if (!t) return undefined;
    if (t.kind === 'num') {
      i++;
      return t.value;
    }
    if (t.kind === 'id') {
      i++;
      if (t.value === 'Math.PI') return 'pi';
      if (t.value === 'MM') return '1';
      if (knownParams.has(t.value)) return `__PARAMS__.${t.value}`;
      return undefined;
    }
    if (t.kind === 'op' && t.value === '(') {
      i++;
      const inner = parseExpr();
      const close = peek();
      if (inner === undefined || !close || close.kind !== 'op' || close.value !== ')') return undefined;
      i++;
      return `(${inner})`;
    }
    return undefined;
  };
  const parseUnary = (): string | undefined => {
    const t = peek();
    if (t && t.kind === 'op' && (t.value === '+' || t.value === '-')) {
      i++;
      const operand = parseUnary();
      if (operand === undefined) return undefined;
      return t.value === '-' ? `-(${operand})` : operand;
    }
    return parsePrimary();
  };
  const parseTerm = (): string | undefined => {
    let left = parseUnary();
    if (left === undefined) return undefined;
    for (;;) {
      const t = peek();
      if (!t || t.kind !== 'op' || (t.value !== '*' && t.value !== '/')) break;
      i++;
      const right = parseUnary();
      if (right === undefined) return undefined;
      left = `(${left} ${t.value} ${right})`;
    }
    return left;
  };
  const parseExpr = (): string | undefined => {
    let left = parseTerm();
    if (left === undefined) return undefined;
    for (;;) {
      const t = peek();
      if (!t || t.kind !== 'op' || (t.value !== '+' && t.value !== '-')) break;
      i++;
      const right = parseTerm();
      if (right === undefined) return undefined;
      left = `(${left} ${t.value} ${right})`;
    }
    return left;
  };
  const out = parseExpr();
  if (out === undefined || i !== tokens.length) return undefined;
  return out;
}

/** 脚本面角度槽 → canonical 弧度（faijs 0.51.2 起角度槽已经是弧度，直接透传）。 */
function degToRad(when: boolean, v: unknown): unknown {
  return when && typeof v === 'number' ? v : v;
}

/** builder 形状的角度字段（与 faijs sketch/op.ts 的 SHAPE_ANGLE_KEYS 同表）。 */
const SHAPE_ANGLE_KEYS: Record<string, readonly string[]> = {
  rect: ['angle'], roundedRect: ['angle'], ellipse: ['angle'], polygon: ['angle'],
  slot: ['angle'], trapezoid: ['angle', 'a1', 'a2'], arc: ['a0', 'a1'],
};

/** builder 位置参数顺序（与 faijs sketch/shapes.ts SHAPE_POSITIONAL_FIELDS 同表）。 */
const SHAPE_POSITIONAL_FIELDS: Record<string, readonly string[]> = {
  rect: ['w', 'd'],
  roundedRect: ['w', 'd', 'r'],
  circle: ['r'],
  ellipse: ['rx', 'ry'],
  polygon: ['n', 'r'],
  slot: ['w', 'd'],
  trapezoid: ['w', 'h', 'a1'],
  line: ['from', 'to'],
  polyline: ['pts'],
  arc: ['cx', 'cy', 'r', 'a0', 'a1'],
  hyperbola: ['cx', 'cy', 'major', 'minor', 'u0', 'u1'],
  parabola: ['vx', 'vy', 'focal', 'u0', 'u1'],
  bspline: ['pts', 'knots', 'weights', 'periodic'],
  bsplineInterp: ['pts', 'periodic'],
  point: ['x', 'y'],
  close: [],
};

const SHAPE_ALIASES: Record<string, Record<string, string>> = {
  rect: { width: 'w', x: 'w', xLen: 'w', depth: 'd', height: 'd', y: 'd', yLen: 'd' },
  roundedRect: { width: 'w', x: 'w', xLen: 'w', depth: 'd', height: 'd', y: 'd', yLen: 'd' },
  slot: { width: 'w', x: 'w', xLen: 'w', depth: 'd', height: 'd', y: 'd', yLen: 'd' },
  circle: { radius: 'r' },
  ellipse: { radiusX: 'rx', a: 'rx', radiusY: 'ry', b: 'ry' },
  polygon: { sides: 'n', radius: 'r' },
  trapezoid: { width: 'w', height: 'h', baseAngle: 'a1' },
  arc: { radius: 'r', startAngle: 'a0', endAngle: 'a1' },
  hyperbola: { majorRadius: 'major', transverse: 'major', conjugate: 'minor' },
  parabola: { focus: 'focal', focalDistance: 'focal' },
};

const CENTERED_SHAPE_KINDS = new Set([
  'rect', 'roundedRect', 'circle', 'ellipse', 'polygon', 'slot', 'trapezoid',
]);

function sameShapeValue(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  }
  return Object.is(a, b);
}

/** builder 实参 → 语义形状对象（对齐 faijs shapeFromArgs：尾随对象并入选项 + 位置参数按表填充）。 */
function shapeFromBuilderArgs(kind: string, args: unknown[]): Record<string, unknown> {
  const out: Record<string, unknown> = { kind };
  const rest = [...args];
  const setField = (key: string, value: unknown) => {
    if (out[key] !== undefined && !sameShapeValue(out[key], value)) fail(`shape-field-conflict:${kind}.${key}`);
    out[key] = value;
  };
  while (rest.length > 0 && isPlainObject(rest[rest.length - 1])) {
    const opts = rest.pop() as Record<string, unknown>;
    for (const [key, value] of Object.entries(opts)) {
      if (key === 'kind') {
        if (value !== kind) fail(`shape-kind-mismatch:${kind}`);
        continue;
      }
      setField(key, value);
    }
  }
  const order = SHAPE_POSITIONAL_FIELDS[kind] ?? [];
  if (rest.length > order.length) fail(`shape-too-many-positional:${kind}`);
  rest.forEach((value, i) => setField(order[i]!, value));
  return out;
}

/** 语义形状归一（对齐 faijs normalizeShape：别名、hole→mode:'s'、at→cx/cy(x/y)）。 */
function normalizeSemanticShape(input: unknown): Record<string, unknown> {
  if (!isPlainObject(input)) fail('sketch-shape-not-object');
  const kind = input.kind;
  if (typeof kind !== 'string' || !(kind in SHAPE_POSITIONAL_FIELDS)) return { ...input };
  const out: Record<string, unknown> = { ...input };
  const aliases = SHAPE_ALIASES[kind];
  if (aliases) {
    for (const [alias, canonical] of Object.entries(aliases)) {
      if (out[alias] === undefined) continue;
      const value = out[alias];
      if (out[canonical] !== undefined && !sameShapeValue(out[canonical], value)) {
        fail(`shape-alias-conflict:${kind}.${canonical}/${alias}`);
      }
      out[canonical] = value;
      delete out[alias];
    }
  }
  if (out.hole !== undefined) {
    if (typeof out.hole !== 'boolean') fail(`shape-bad-hole:${kind}`);
    if (out.hole === true) {
      if (out.mode !== undefined && out.mode !== 's') fail(`shape-mode-hole-conflict:${kind}`);
      out.mode = 's';
    }
    delete out.hole;
  }
  if (out.at !== undefined) {
    const at = out.at;
    // 句柄引用（rect.corner(0) 等）不在本转换器覆盖范围，显式 gap。
    if (isPlainObject(at) && !Array.isArray(at)) fail('shape-at-handle-ref-unsupported');
    if (!Array.isArray(at) || at.length !== 2 || !Number.isFinite(at[0]) || !Number.isFinite(at[1])) fail(`shape-bad-at:${kind}`);
    if (kind === 'point') {
      if (out.x !== undefined && !sameShapeValue(out.x, at[0])) fail('shape-alias-conflict:point.x/at');
      if (out.y !== undefined && !sameShapeValue(out.y, at[1])) fail('shape-alias-conflict:point.y/at');
      out.x = at[0];
      out.y = at[1];
    } else {
      if (!CENTERED_SHAPE_KINDS.has(kind)) fail(`shape-at-unsupported:${kind}`);
      if (out.cx !== undefined && !sameShapeValue(out.cx, at[0])) fail(`shape-alias-conflict:${kind}.cx/at`);
      if (out.cy !== undefined && !sameShapeValue(out.cy, at[1])) fail(`shape-alias-conflict:${kind}.cy/at`);
      out.cx = at[0];
      out.cy = at[1];
    }
    delete out.at;
  }
  return out;
}

/** 约束引用归一（对齐 faijs resolveConstraintRefs；句柄引用 `{of:{shape,handle}}` 显式 gap）。 */
function resolveSketchConstraintRefs(constraints: Record<string, unknown>[]): Record<string, unknown>[] {
  return constraints.map((c) => {
    if (!('of' in c) && !('a' in c) && !('b' in c)) return c;
    const next: Record<string, unknown> = { ...c };
    for (const key of ['of', 'a', 'b'] as const) {
      if (!(key in c)) continue;
      const ref = c[key];
      if (isPlainObject(ref) && typeof ref.tag !== 'string' && typeof ref.of === 'object') {
        fail('constraint-shape-handle-ref-unsupported');
      }
    }
    return next;
  });
}

/**
 * 语义图元 shapes（`createSketch({shapes})` / beginSketch builder 累积）→ canonical geoms + constraints。
 * 步骤对齐 faijs sketch/op.ts：clone → normalizeShape → 角度度→弧度 → expandShapes → resolveConstraintRefs。
 */
function shapesToCanonical(
  shapesRaw: unknown,
  constraintsRaw: unknown,
): { geoms: SketchGeom[]; constraints: SketchConstraint[] } {
  if (!Array.isArray(shapesRaw)) fail('sketch-shapes-missing-array');
  let shapes: Record<string, unknown>[];
  try {
    const cloned = JSON.parse(JSON.stringify(shapesRaw));
    shapes = (cloned as unknown[]).map((s) => normalizeSemanticShape(s));
  } catch (e) {
    if (e instanceof LineFail) throw e;
    fail(`sketch-shapes-normalize-failed:${e instanceof Error ? e.message : String(e)}`);
  }
  for (const s of shapes) {
    const keys = SHAPE_ANGLE_KEYS[String(s.kind)] ?? [];
    for (const k of keys) {
      if (typeof s[k] === 'number') s[k] = degToRad(true, s[k] as number);
    }
    if (Array.isArray(s.overrides)) {
      for (const ov of s.overrides as unknown[]) {
        if (isPlainObject(ov) && typeof ov.angle === 'number') ov.angle = degToRad(true, ov.angle) as number;
      }
    }
  }
  if (constraintsRaw !== undefined && !Array.isArray(constraintsRaw)) fail('createSketch-invalid-constraints');
  let cons: Record<string, unknown>[];
  try {
    cons = JSON.parse(JSON.stringify(constraintsRaw ?? [])) as Record<string, unknown>[];
  } catch {
    fail('sketch-constraints-not-serializable');
  }
  for (const c of cons) {
    if ((c.kind === 'angle' || c.kind === 'arcAngle') && typeof c.value === 'number') {
      c.value = degToRad(true, c.value) as number;
    }
  }
  let expansion;
  let userCons;
  try {
    expansion = expandShapes(shapes as never);
    userCons = resolveSketchConstraintRefs(cons);
  } catch (e) {
    if (e instanceof LineFail) throw e;
    fail(`sketch-shapes-expand-failed:${e instanceof Error ? e.message : String(e)}`);
  }
  return {
    geoms: expansion.geoms as unknown as SketchGeom[],
    constraints: [...(expansion.constraints as unknown as SketchConstraint[]), ...(userCons as unknown as SketchConstraint[])],
  };
}

function scriptFaceSketchToCanonical(geomsRaw: unknown, constraintsRaw: unknown): { geoms: SketchGeom[]; constraints: SketchConstraint[] } {
  if (!Array.isArray(geomsRaw)) fail('createSketch-missing-geoms');
  const geoms = geomsRaw.map((g) => {
    if (!isPlainObject(g)) fail('createSketch-invalid-geom');
    const kind = g.kind;
    const out: Record<string, unknown> = { ...g };
    if (kind === 'arc') {
      out.a0 = degToRad(true, g.a0);
      out.a1 = degToRad(true, g.a1);
    } else if (kind === 'ellipse') {
      out.angle = degToRad(true, g.angle);
      out.a0 = degToRad(true, g.a0);
      out.a1 = degToRad(true, g.a1);
    }
    return out;
  });
  if (constraintsRaw !== undefined && !Array.isArray(constraintsRaw)) fail('createSketch-invalid-constraints');
  const constraints = ((constraintsRaw ?? []) as unknown[]).map((c) => {
    if (!isPlainObject(c)) fail('createSketch-invalid-constraint');
    const out: Record<string, unknown> = { ...c };
    if (c.kind === 'angle' || c.kind === 'arcAngle') out.value = degToRad(true, c.value);
    return out;
  });
  return { geoms: geoms as unknown as SketchGeom[], constraints: constraints as unknown as SketchConstraint[] };
}

export interface PlanContext {
  frontend: FrontendResult;
  facts: RehearsalFacts;
  libs?: HostLibs;
}

/** beginSketch builder 链在规划期的静态状态（逐条 receiver 语句演进）。 */
interface SketchBuilderState {
  frame: PlaneFrame;
  placement: FcPlacement;
  shapes: Record<string, unknown>[];
  constraints: unknown[];
  cursor?: [number, number];
  built: boolean;
}

const BUILDER_SHAPE_KINDS = new Set([
  'rect', 'roundedRect', 'circle', 'ellipse', 'polygon', 'slot', 'trapezoid',
  'line', 'polyline', 'arc', 'hyperbola', 'parabola', 'bspline', 'bsplineInterp', 'point', 'close',
]);

/** 执行映射，返回 FcModel；存在未消解 gap 时抛出 FcGapError（带账本）。 */
export function planFcstd(ctx: PlanContext): FcModel {
  const { frontend, facts, libs } = ctx;
  const meshVars = new Set<string>();
  const nodes: FcNode[] = [];
  const usedNames = new Set<string>();
  const varToNode = new Map<string, string>();
  /** 顶层纯别名 `let a = b;`：a 解析到 b 当前对应的节点（b 需已规划）。 */
  const aliasTarget = new Map<string, string>();
  for (const a of frontend.aliases ?? []) aliasTarget.set(a.name, a.target);
  const builderStates = new Map<string, SketchBuilderState>();
  /** 转换期标量环境：脚本参数 + rehearsal 运行上下文里的纯数据变量（数组/对象/标量）。 */
  const scalarEnv: Record<string, unknown> = {};
  for (const [k, v] of facts.scalars) {
    if (typeof v !== 'function') scalarEnv[k] = v;
  }
  for (const [k, v] of Object.entries(frontend.paramValues)) scalarEnv[k] = v;
  /** `cad.edges(base)` / `cad.faces(base)` / `cad.vertices(base)` query vars. */
  const selectionQueryVars = new Map<string, {
    kind: TopoEntityKind;
    base: string;
    selector?: string;
    selectorStmtId?: string;
  }>();
  /** `query.nth(idx0)` → EntityRef marker (1-based ordinal). */
  const entityRefVars = new Map<string, unknown>();
  /** `occt.edgeN/faceN/vertexN` (geometric sub-shape constructors; bounded geometry-parameter exception). */
  const legacyGeomVars = new Map<string, 'edgeN' | 'faceN' | 'vertexN'>();
  /** 形如 `r.shape` 的派生形状路径 → 已发射节点的 ShapeRef（autoHeal 等包装返回对象）。 */
  const shapeAliasByExpr = new Map<string, ShapeRef>();
  /** 草图节点名 → 平面法向（作为默认拉伸方向）。 */
  const sketchNormals = new Map<string, Vec3>();
  /** 草图节点名 → 平面原点（up-to 距离计算基准）。 */
  const sketchOrigins = new Map<string, Vec3>();
  /** 基础体节点名 → 原语类型（up-to last/first 的严格静态判定）。 */
  const primitiveKinds = new Map<string, string>();
  /** 草图节点名 → 已投影几何（供 pocket 复用 profile 几何）。 */
  const sketchGeoms = new Map<string, FcstdSketchGeom[]>();
  /** 单闭合轮廓草图（wire / 单 contour 的 profile/sketchOnPlane）：offset2d 原生偏移的静态前提。 */
  const singleLoopSketches = new Set<string>();
  /** 节点名 → 写入 XML 的 Placement（Part::Scale 缩放中心补偿）。 */
  const nodePlacements = new Map<string, FcPlacement>();
  /** assembly 变量名 → 成员节点名列表（求解语句的账本对象）。 */
  const assemblyMemberNodes = new Map<string, string[]>();
  /** 原生 Part::Helix 节点名 → 侧写参数（供 sweep autoPlace 计算脊线起点/切向）。 */
  const helixMeta = new Map<string, { radius: number; pitch: number; turns: number; handed: string; axis: Vec3; origin: Vec3; q: Quat }>();
  const entries: FcLedgerEntry[] = [];
  const gaps: FcGap[] = [];
  const keepSet = new Set(frontend.keep);
  /** 单对象 → native；多对象 + 链接 → composed（方案 §4 通用约定）。 */
  const composedIf = (disposition: FcLedgerEntry['disposition'], objectCount: number): FcLedgerEntry['disposition'] =>
    disposition === 'native' && objectCount > 1 ? 'composed' : disposition;

  const allocName = (want: string): string => {
    let base = want.replace(/[^A-Za-z0-9_]/g, '_');
    if (!base || /^[0-9]/.test(base)) base = `Obj_${base}`;
    let name = base;
    let i = 2;
    while (usedNames.has(name)) name = `${base}_${i++}`;
    usedNames.add(name);
    return name;
  };

  /** 当前语句执行前的实时变量事实（按语句快照推进，重赋值后取的是上一版本）。 */
  const liveFacts = new Map<string, ShapeFacts>();
  let currentStmtId: string | undefined;
  const cacheBrep = (varName: string): string | undefined =>
    (currentStmtId ? facts.statementShapes?.get(currentStmtId)?.get(varName) : undefined)?.brep
    ?? facts.shapes.get(varName)?.brep;
  /** 输入变量在当前语句执行前的几何事实（bbox 等）；缺语句快照时回退到最终输出事实。 */
  const liveFactOf = (varName: string): ShapeFacts | undefined => liveFacts.get(varName) ?? facts.shapes.get(varName);

  const resolveLine = (line: FrontendLine): { positional: unknown[]; named: Record<string, unknown> } => {
    // 形状变量在 resolver 里通过 name 判定
    const resolveOne = (raw: unknown): ResolveResult => {
      if (isHostRef(raw)) {
        const name = raw.name ?? '';
        if (raw.kind === 'var-ref' || raw.kind === 'param-ref') {
          if (varToNode.has(name)) {
            return { ok: true, value: { $shape: varToNode.get(name)!, $var: name } };
          }
          // 纯别名（`let assembly = LinearPattern;`）：目标变量已规划则等价于它。
          const aliasOf = aliasTarget.get(name);
          if (aliasOf && varToNode.has(aliasOf)) {
            return { ok: true, value: { $shape: varToNode.get(aliasOf)!, $var: name } };
          }
          if (selectionQueryVars.has(name)) {
            const q = selectionQueryVars.get(name)!;
            return {
              ok: true,
              value: {
                $selection: {
                  kind: q.kind, base: q.base,
                  ...(q.selector !== undefined ? { selector: q.selector, selectorStmtId: q.selectorStmtId } : {}),
                },
              },
            };
          }
          if (entityRefVars.has(name)) return { ok: true, value: entityRefVars.get(name) };
          if (legacyGeomVars.has(name)) return { ok: true, value: { $legacyGeom: legacyGeomVars.get(name) } };
          if (Object.prototype.hasOwnProperty.call(scalarEnv, name)) {
            const v = scalarEnv[name];
            return v === undefined ? { ok: false, reason: `unresolved-ref:${name}` } : { ok: true, value: v };
          }
          if (meshVars.has(name)) return { ok: true, value: { $mesh: name } };
        }
        if (raw.kind === 'expr-ref') {
          const text = (raw as { text?: unknown }).text;
          if (typeof text !== 'string') return { ok: false, reason: 'expr-ref-missing-text' };
          const aliased = shapeAliasByExpr.get(text.trim());
          if (aliased) return { ok: true, value: aliased };
          const res = evalStaticExpr(text, scalarEnv);
          if (res.ok) return { ok: true, value: res.value };
          const v = evalScalarExpr(text, frontend.paramValues);
          if (v !== undefined) return { ok: true, value: v };
          return { ok: false, reason: `unresolved-expr:${text}` };
        }
        if (raw.kind === 'call-ref') {
          const call = raw as unknown as { callee?: unknown; args?: unknown; namespace?: unknown };
          if (typeof call.namespace === 'string' && typeof call.callee === 'string' && Array.isArray(call.args) && libs) {
            const ns = libs[call.namespace] as Record<string, unknown> | undefined;
            const fn = ns?.[call.callee];
            if (typeof fn === 'function') {
              const callArgs: unknown[] = [];
              for (let i = 0; i < call.args.length; i++) {
                const r = resolveOne(call.args[i]);
                if (!r.ok) return { ok: false, reason: `${r.reason}[${i}]` };
                callArgs.push(r.value);
              }
              try {
                const value = (fn as (...a: unknown[]) => unknown)(...callArgs);
                if (value === undefined || typeof value === 'function') {
                  return { ok: false, reason: `lib-call-unresolved:${call.namespace}.${call.callee}` };
                }
                return { ok: true, value };
              } catch {
                return { ok: false, reason: `lib-call-failed:${call.namespace}.${call.callee}` };
              }
            }
          }
          if ((call.callee === 'edges' || call.callee === 'faces' || call.callee === 'vertices') && Array.isArray(call.args)) {
            const kind = selectionQueryKind(call.callee);
            const a0 = call.args[0] as { kind?: unknown; name?: unknown } | undefined;
            if (!kind) return { ok: false, reason: `entity-query-unsupported:${call.callee}` };
            if (!a0 || (a0.kind !== 'var-ref' && a0.kind !== 'param-ref') || typeof a0.name !== 'string') {
              return { ok: false, reason: 'entity-query-bad-base' };
            }
            if (call.args.length > 1) {
              return { ok: false, reason: 'entity-query-selector-unsupported' };
            }
            return { ok: true, value: { $selection: { kind, base: a0.name } } };
          }
          if (call.callee === 'edgeRef' || call.callee === 'faceRef' || call.callee === 'topo') {
            return { ok: false, reason: `legacy-topology-api:${call.callee}` };
          }
          if ((call.callee === 'edgeN' || call.callee === 'faceN' || call.callee === 'vertexN') && Array.isArray(call.args)) {
            return { ok: true, value: { $legacyGeom: call.callee } };
          }
          return { ok: false, reason: `unsupported-arg-ref:${raw.kind}` };
        }
      }
      if (Array.isArray(raw)) {
        const out: unknown[] = [];
        for (let i = 0; i < raw.length; i++) {
          const r = resolveOne(raw[i]);
          if (!r.ok) return { ok: false, reason: `${r.reason}[${i}]` };
          out.push(r.value);
        }
        return { ok: true, value: out };
      }
      if (raw && typeof raw === 'object' && !isShapeRef(raw) && !isHostRef(raw)) {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
          const r = resolveOne(v);
          if (!r.ok) return { ok: false, reason: `${r.reason}.${k}` };
          out[k] = r.value;
        }
        return { ok: true, value: out };
      }
      return resolveRaw(raw, scalarEnv);
    };
    const positional: unknown[] = [];
    for (let i = 0; i < line.positional.length; i++) {
      const r = resolveOne(line.positional[i]);
      if (!r.ok) fail(r.reason);
      positional.push(r.value);
    }
    const named: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(line.args)) {
      const r = resolveOne(v);
      if (!r.ok) fail(`${r.reason}.${k}`);
      named[k] = r.value;
    }
    return { positional, named };
  };

  const optionsFrom = (positional: unknown[], start: number, named: Record<string, unknown>): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (let i = start; i < positional.length; i++) {
      if (isPlainObject(positional[i])) Object.assign(out, positional[i] as Record<string, unknown>);
    }
    Object.assign(out, named);
    return out;
  };

  let filletEdgesFileCounter = 0;
  const allocFilletEdgesFile = (): string => {
    const file = filletEdgesFileCounter === 0 ? 'Edges' : `Edges${filletEdgesFileCounter}`;
    filletEdgesFileCounter++;
    return file;
  };

  /** fillet/chamfer edges 解析：字符串选择器用转换期解析事实，EntityRef 直接用 1 起序号。 */
  const resolveEdgeNumbers = (line: FrontendLine, baseVar: string, edgesRaw: unknown): number[] => {
    const specs = Array.isArray(edgesRaw) ? edgesRaw : edgesRaw === undefined ? [] : [edgesRaw];
    if (specs.length === 0) fail(`${line.callee}-no-edges`);
    const fact = facts.edgeSelections.get(line.id);
    let strIdx = 0;
    const collected: number[] = [];
    for (const spec of specs) {
      if (typeof spec === 'string') {
        if (!fact || fact.error) fail(`edge-selector-unresolved:${spec}${fact?.error ? `(${fact.error})` : ''}`);
        const picked = fact.selections[strIdx++];
        if (!picked || picked.length === 0) fail(`edge-selector-empty:${spec}`);
        collected.push(...picked);
      } else if (isEntityRefMarker(spec)) {
        if (spec.$entityRef.kind !== 'edge') fail(`entity-ref-kind-mismatch:edge:${spec.$entityRef.kind}`);
        if (spec.$entityRef.base !== baseVar) fail(`entity-ref-base-mismatch:${spec.$entityRef.base}`);
        collected.push(spec.$entityRef.ordinal);
      } else if (isLegacyGeomMarker(spec)) {
        fail(`topology-slot-non-entity:${spec.$legacyGeom}`);
      } else if (isSelectionQueryMarker(spec)) {
        if (!spec.$selection.selector || !spec.$selection.selectorStmtId) fail('topology-slot-non-entity:edge');
        if (spec.$selection.kind !== 'edge') fail(`entity-ref-kind-mismatch:edge:${spec.$selection.kind}`);
        if (spec.$selection.base !== baseVar) fail(`entity-ref-base-mismatch:${spec.$selection.base}`);
        const selFact = facts.edgeSelections.get(spec.$selection.selectorStmtId);
        if (!selFact || selFact.error) {
          fail(`edge-selector-unresolved:${spec.$selection.selector}${selFact?.error ? `(${selFact.error})` : ''}`);
        }
        const picked = selFact.selections[0];
        if (!picked || picked.length === 0) fail(`edge-selector-empty:${spec.$selection.selector}`);
        collected.push(...picked);
      } else {
        fail('edge-selection-unsupported');
      }
    }
    const unique = [...new Set(collected)].sort((a, b) => a - b);
    if (unique.length === 0) fail(`${line.callee}-no-edges`);
    return unique;
  };

  /** shell openFaces 解析：字符串选择器用转换期解析事实，EntityRef 直接用 1 起序号。 */
  const resolveFaceNumbers = (line: FrontendLine, baseVar: string, facesRaw: unknown, allowEmpty: boolean): number[] => {
    const specs = Array.isArray(facesRaw) ? facesRaw : facesRaw === undefined ? [] : [facesRaw];
    if (specs.length === 0) {
      if (allowEmpty) return [];
      fail(`${line.callee}-no-faces`);
    }
    const fact = facts.faceSelections.get(line.id);
    let strIdx = 0;
    const collected: number[] = [];
    for (const spec of specs) {
      if (typeof spec === 'string') {
        if (!fact || fact.error) fail(`face-selector-unresolved:${spec}${fact?.error ? `(${fact.error})` : ''}`);
        const picked = fact.selections[strIdx++];
        if (!picked || picked.length === 0) fail(`face-selector-empty:${spec}`);
        collected.push(...picked);
      } else if (isEntityRefMarker(spec)) {
        if (spec.$entityRef.kind !== 'face') fail(`entity-ref-kind-mismatch:face:${spec.$entityRef.kind}`);
        if (spec.$entityRef.base !== baseVar) fail(`entity-ref-base-mismatch:${spec.$entityRef.base}`);
        collected.push(spec.$entityRef.ordinal);
      } else if (isLegacyGeomMarker(spec)) {
        fail(`topology-slot-non-entity:${spec.$legacyGeom}`);
      } else if (isSelectionQueryMarker(spec)) {
        if (!spec.$selection.selector || !spec.$selection.selectorStmtId) fail('topology-slot-non-entity:face');
        if (spec.$selection.kind !== 'face') fail(`entity-ref-kind-mismatch:face:${spec.$selection.kind}`);
        if (spec.$selection.base !== baseVar) fail(`entity-ref-base-mismatch:${spec.$selection.base}`);
        const selFact = facts.faceSelections.get(spec.$selection.selectorStmtId);
        if (!selFact || selFact.error) {
          fail(`face-selector-unresolved:${spec.$selection.selector}${selFact?.error ? `(${selFact.error})` : ''}`);
        }
        const picked = selFact.selections[0];
        if (!picked || picked.length === 0) fail(`face-selector-empty:${spec.$selection.selector}`);
        collected.push(...picked);
      } else {
        fail('face-selection-unsupported');
      }
    }
    const unique = [...new Set(collected)].sort((a, b) => a - b);
    if (unique.length === 0) fail(`${line.callee}-no-faces`);
    return unique;
  };

  const emitMotionCompound = (line: FrontendLine, v: string, ref: string, placement: FcPlacement) => {
    const name = allocName(v);
    const props = baseProps(name, placement);
    props.set('Links', fprops.linkList([ref]));
    attachShapeCache(props, v, name);
    pushNode({ name, type: 'Part::Compound', statementId: line.id, fidelity: 'native', props, outputVar: v, brep: cacheBrep(v) });
    return name;
  };

  /** 生成 N 份带 Placement 的副本并 MultiFuse；单份退化为 Compound。 */
  const emitReplicasFuse = (line: FrontendLine, v: string, ref: string, placements: FcPlacement[]) => {
    if (placements.length === 0) fail('pattern-no-instances');
    if (placements.length === 1) return emitMotionCompound(line, v, ref, placements[0]!);
    const replicaNames = placements.map((placement, k) => {
      const rn = allocName(`${v}_r${k}`);
      const props = baseProps(rn, placement);
      props.set('Links', fprops.linkList([ref]));
      pushNode({ name: rn, type: 'Part::Compound', statementId: line.id, fidelity: 'native', props });
      return rn;
    });
    const name = allocName(v);
    const props = baseProps(name);
    props.set('Shapes', fprops.linkList(replicaNames));
    props.set('Refine', fprops.bool(true));
    attachShapeCache(props, v, name);
    pushNode({ name, type: 'Part::MultiFuse', statementId: line.id, fidelity: 'native', props, outputVar: v, brep: cacheBrep(v) });
    return name;
  };

  const rotateQuatAroundAxis = (axisUnit: Vec3, rad: number): Quat => {
    const half = rad / 2;
    const s = Math.sin(half);
    return [Math.cos(half), axisUnit[0] * s, axisUnit[1] * s, axisUnit[2] * s];
  };
  const placementFromQuatAtPoint = (q: Quat, center: Vec3): FcPlacement => {
    const rc = rotateVecByQuat(q, center);
    return {
      px: center[0] - rc[0], py: center[1] - rc[1], pz: center[2] - rc[2],
      q0: q[1], q1: q[2], q2: q[3], q3: q[0],
    };
  };

  const pushNode = (node: FcNode) => {
    nodes.push(node);
    if (node.outputVar) varToNode.set(node.outputVar, node.name);
  };

  const singleOut = (line: FrontendLine): string => {
    if (line.outputs.length !== 1) fail(`expected-single-output:${line.outputs.length}`);
    return line.outputs[0]!;
  };

  const baseProps = (name: string, placement: FcPlacement = IDENTITY_PLACEMENT): Map<string, FcProp> => {
    nodePlacements.set(name, placement);
    const p = new Map<string, FcProp>();
    p.set('Label', fprops.string(name));
    p.set('Placement', fprops.placement(placement));
    return p;
  };

  const attachShapeCache = (props: Map<string, FcProp>, varName: string, nodeName: string) => {
    const brep = cacheBrep(varName);
    if (brep) props.set('Shape', fprops.partShape(`${nodeName}.Shape.brp`));
  };

  // ── F2：App::VarSet 表达式提升 ─────────────────────────────────────────────
  // 仅提升「纯标量算术」顶层参数（数字、+ - * /、括号、其它已提升参数、Math.PI、MM）；
  // 其余参数（依赖 RADIAN/sqrt/函数等）保持具体值，相关属性不绑定表达式。
  const liftedParamNames: string[] = [];
  const liftableParams = new Set<string>();
  const RESERVED_VARSET_PROPS = new Set(['Label', 'Label2', 'Visibility', 'ExpressionEngine', 'Placement']);
  for (const [name, rhs] of Object.entries(frontend.paramRhs)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || RESERVED_VARSET_PROPS.has(name)) continue;
    const val = frontend.paramValues[name];
    if (typeof val !== 'number' || !Number.isFinite(val)) continue;
    if (translateLiftableExpr(rhs, liftableParams) === undefined) continue;
    liftableParams.add(name);
    liftedParamNames.push(name);
  }
  const argSourcesByStmt = new Map<string, Map<string, (typeof frontend.argSources)[number][]>>();
  for (const src of frontend.argSources) {
    let byPath = argSourcesByStmt.get(src.stmtId);
    if (!byPath) {
      byPath = new Map();
      argSourcesByStmt.set(src.stmtId, byPath);
    }
    const list = byPath.get(src.path) ?? [];
    list.push(src);
    byPath.set(src.path, list);
  }
  const pendingBindings = new Map<string, { path: string; template: string }[]>();
  const bindProp = (
    nodeName: string,
    propName: string,
    line: FrontendLine,
    pathCandidates: string[],
    opts?: { /** 脚本面是弧度、FC 属性以度求值：表达式整体乘 180/π。 */
      toDegrees?: boolean },
  ) => {
    if (liftableParams.size === 0) return;
    const byPath = argSourcesByStmt.get(line.id);
    if (!byPath) return;
    for (const path of pathCandidates) {
      for (const src of byPath.get(path) ?? []) {
        if (!src.isExpression) continue;
        const tr = translateLiftableExpr(src.text, liftableParams);
        if (tr === undefined) continue;
        // PropertyAngle 求值单位是「度」；faijs 0.51 起脚本角度槽基单位是弧度，
        // 提升表达式时整体折算，避免把弧度量当度数写回（缩小 180/π 倍）。
        const template = opts?.toDegrees ? `(${tr}) * 180 / pi` : tr;
        const list = pendingBindings.get(nodeName) ?? [];
        list.push({ path: propName, template });
        pendingBindings.set(nodeName, list);
        return;
      }
    }
  };

  const emitPrimitive = (
    line: FrontendLine,
    type: string,
    varName: string,
    dims: { prop: string; value: number; paths?: string[] }[],
    opts: Record<string, unknown>,
  ) => {
    const name = allocName(varName);
    const anchorRaw = opts.pnt;
    const props = baseProps(name, placementFromPnt(anchorRaw));
    for (const d of dims) {
      props.set(d.prop, fprops.length(d.value));
      if (d.paths) bindProp(name, d.prop, line, d.paths);
    }
    attachShapeCache(props, varName, name);
    primitiveKinds.set(name, type);
    pushNode({ name, type, statementId: line.id, fidelity: 'native', props, outputVar: varName, brep: cacheBrep(varName) });
  };

  const emitBinaryChain = (line: FrontendLine, varName: string, args: unknown[], type: 'Part::Fuse' | 'Part::Cut' | 'Part::Common') => {
    const refs = args.map((a) => shapeRef(a, 'operand'));
    if (refs.length < 2) fail('boolean-needs-two-operands');
    if (type === 'Part::Cut' && refs.length > 2) fail('variadic-subtract-unsupported');
    const name = allocName(varName);
    const props = baseProps(name);
    if (refs.length === 2) {
      props.set('Base', fprops.link(refs[0]!));
      props.set('Tool', fprops.link(refs[1]!));
    } else {
      // 多操作数 union/intersect：单节点 MultiFuse/MultiCommon（避免无 Shape 缓存的中间节点）
      props.delete('Base');
      props.delete('Tool');
      props.set('Shapes', fprops.linkList(refs));
    }
    props.set('Refine', fprops.bool(true));
    attachShapeCache(props, varName, name);
    const fcType = type === 'Part::Fuse' && refs.length > 2
      ? 'Part::MultiFuse'
      : type === 'Part::Common' && refs.length > 2
        ? 'Part::MultiCommon'
        : type;
    pushNode({ name, type: fcType, statementId: line.id, fidelity: 'native', props, outputVar: varName, brep: cacheBrep(varName) });
  };

  /** 轮廓草图（sketchOnPlane / profile）→ Sketcher::SketchObject（无约束，几何端点闭合）。 */
  const emitContourSketch = (line: FrontendLine, varName: string, cfg: Record<string, unknown>, placement: FcPlacement) => {
    const contours = cfg.contours ?? cfg.contour;
    if (contours === undefined) fail('contours-missing');
    const canonGeoms = contoursToCanonicalGeoms(contours);
    let fcGeoms: FcstdSketchGeom[];
    try {
      fcGeoms = toFreeCadGeoms(canonGeoms);
    } catch (e) {
      fail(`sketch-projection-failed:${e instanceof Error ? e.message : String(e)}`);
    }
    for (const g of fcGeoms) {
      if (!['point', 'line', 'circle', 'arc', 'ellipse', 'bspline'].includes(g.kind)) fail(`unsupported-sketch-geom:${g.kind}`);
    }
    const name = allocName(varName);
    const props = baseProps(name, placement);
    props.set('Geometry', fprops.geometryList(fcGeoms));
    props.set('Constraints', fprops.constraintList([]));
    attachShapeCache(props, varName, name);
    sketchNormals.set(name, placementNormal(placement));
    sketchOrigins.set(name, [placement.px, placement.py, placement.pz]);
    sketchGeoms.set(name, fcGeoms);
    const contourItem = Array.isArray(contours) ? contours[0] : contours;
    if (!Array.isArray(contours) || contours.length === 1) {
      const segs = isPlainObject(contourItem) ? contourItem.segments : undefined;
      if (Array.isArray(segs) && segs.length > 0) singleLoopSketches.add(name);
    }
    pushNode({ name, type: 'Sketcher::SketchObject', statementId: line.id, fidelity: 'native', props, outputVar: varName, brep: cacheBrep(varName) });
  };

  /** canonical 几何/约束 → FC 草图投影 + 丢弃约束记账。 */
  const projectSketch = (canonGeoms: SketchGeom[], canonCons: SketchConstraint[]) => {
    let fcGeoms: FcstdSketchGeom[];
    let projected: ProjectedConstraints;
    try {
      fcGeoms = toFreeCadGeoms(canonGeoms);
      projected = toFreeCadConstraints(canonCons, canonGeoms);
    } catch (e) {
      fail(`sketch-projection-failed:${e instanceof Error ? e.message : String(e)}`);
    }
    for (const g of fcGeoms) {
      if (!['point', 'line', 'circle', 'arc', 'ellipse', 'bspline'].includes(g.kind)) fail(`unsupported-sketch-geom:${g.kind}`);
    }
    const kept: FcstdSketchCon[] = [];
    const dropped: { type: number; reason: string }[] = [];
    for (const c of projected.constraints) {
      if (isFreeCadConstraintType(c.type)) kept.push({ ...c, index: kept.length });
      else dropped.push({ type: c.type, reason: c.type === 100 ? 'faijs-internal-ArcAngle' : 'outside-FreeCAD-enum' });
    }
    for (const idx of projected.noops) {
      dropped.push({ type: -1, reason: `noop:canonical-constraint#${idx}` });
    }
    return { fcGeoms, kept, dropped };
  };

  /** 发射 Sketcher::SketchObject 节点（createSketch / builder build / builder 终端共用）。 */
  const emitSketchObject = (
    line: FrontendLine,
    name: string,
    outputVar: string | undefined,
    canonGeoms: SketchGeom[],
    canonCons: SketchConstraint[],
    placement: FcPlacement,
  ): { name: string; fidelity: 'native' | 'rebuilt'; dropped: { type: number; reason: string }[] } => {
    const { fcGeoms, kept, dropped } = projectSketch(canonGeoms, canonCons);
    const props = baseProps(name, placement);
    props.set('Geometry', fprops.geometryList(fcGeoms));
    props.set('Constraints', fprops.constraintList(kept));
    if (outputVar) attachShapeCache(props, outputVar, name);
    sketchNormals.set(name, placementNormal(placement));
    sketchOrigins.set(name, [placement.px, placement.py, placement.pz]);
    sketchGeoms.set(name, fcGeoms);
    const fidelity = dropped.length > 0 ? 'rebuilt' : 'native';
    pushNode({
      name, type: 'Sketcher::SketchObject', statementId: line.id, fidelity, props, outputVar,
      brep: outputVar ? cacheBrep(outputVar) : undefined,
      notes: dropped.length > 0 ? [`dropped constraints: ${dropped.map((d) => d.reason).join(', ')}`] : undefined,
    });
    return { name, fidelity, dropped };
  };

  const emitExtrusionCore = (
    line: FrontendLine,
    v: string,
    baseName: string,
    specs: { length: number; dir: Vec3; reversed: boolean; lengthRev: number; placement?: FcPlacement; clamped?: boolean },
  ) => {
    const name = allocName(v);
    const props = baseProps(name, specs.placement);
    props.set('Base', fprops.link(baseName));
    props.set('Dir', fprops.vector(specs.dir));
    props.set('DirMode', fprops.enum(0));
    props.set('LengthFwd', fprops.distance(specs.length));
    props.set('LengthRev', fprops.distance(specs.lengthRev));
    props.set('Reversed', fprops.bool(specs.reversed));
    props.set('Solid', fprops.bool(true));
    props.set('Symmetric', fprops.bool(false));
    props.set('TaperAngle', fprops.angle(0));
    props.set('TaperAngleRev', fprops.angle(0));
    props.set('FaceMakerClass', fprops.string('Part::FaceMakerBullseye'));
    // 哨兵长度被裁的挤出体：缓存 BREP 是裁剪前的巨大棱柱，与本节点新长度不符，不写缓存，
    // 让 FreeCAD 打开时按裁剪后参数自行重算；其体积也不再纳入转换期逐对象几何自检比对。
    if (!specs.clamped) attachShapeCache(props, v, name);
    pushNode({
      name, type: 'Part::Extrusion', statementId: line.id, fidelity: 'native', props, outputVar: v,
      brep: specs.clamped ? undefined : cacheBrep(v),
      ...(specs.clamped ? { notes: ['extrude-length-clamped'] } : {}),
    });
    return name;
  };

  const parsePbrColor = (raw: unknown, where: string): { color: Vec3; opacity?: number } => {
    let r: number, g: number, b: number, alpha: number | undefined;
    if (typeof raw === 'string') {
      const m = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.exec(raw.trim());
      if (!m) fail(`appearance-color-invalid:${where}`);
      const hex = m[1]!;
      if (hex.length === 3) {
        r = parseInt(hex[0]! + hex[0]!, 16);
        g = parseInt(hex[1]! + hex[1]!, 16);
        b = parseInt(hex[2]! + hex[2]!, 16);
      } else {
        r = parseInt(hex.slice(0, 2), 16);
        g = parseInt(hex.slice(2, 4), 16);
        b = parseInt(hex.slice(4, 6), 16);
        if (hex.length === 8) alpha = parseInt(hex.slice(6, 8), 16) / 255;
      }
    } else if (Array.isArray(raw) && (raw.length === 3 || raw.length === 4)) {
      r = num(raw[0], `${where}.r`);
      g = num(raw[1], `${where}.g`);
      b = num(raw[2], `${where}.b`);
      if (raw.length === 4) alpha = num(raw[3], `${where}.a`) / 255;
      for (const v of [r, g, b]) if (v < 0 || v > 255) fail(`appearance-color-out-of-range:${where}`);
    } else {
      fail(`appearance-color-invalid:${where}`);
    }
    return { color: [r!, g!, b!], ...(alpha !== undefined ? { opacity: Math.max(0, Math.min(1, alpha)) } : {}) };
  };

  const parseOpacity = (raw: unknown, where: string): number => {
    const v = num(raw, where);
    if (v < 0 || v > 1) fail(`appearance-opacity-out-of-range:${where}`);
    return v;
  };

  const resolveExtrudeBase = (opts: Record<string, unknown>): { baseVar: string; baseNode: string } | undefined => {
    if (opts.baseFeature === undefined) return undefined;
    const baseVar = shapeVar(opts.baseFeature, 'extrude.baseFeature');
    const baseNode = shapeRef(opts.baseFeature, 'extrude.baseFeature');
    return { baseVar, baseNode };
  };

  const upToLengthAlong = (
    target: unknown,
    base: { baseVar: string; baseNode: string },
    dir: Vec3,
    origin: Vec3,
    offset: number,
    resultFact?: ShapeFacts,
  ): number => {
    const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    if (target === 'next') {
      // faijs 的 `upTo:'next'` 按基体面心投影选「下一个面」并在该平面裁剪；Part::Extrusion 只能表达
      // 等长棱柱。转换期已由 faijs rehearsal 算出该语句的真实结果 BREP/bbox，取其沿拉伸方向的
      // 最大投影跨度作为等长长度（目标面法向与拉伸方向平行时二者等价；非平行面属静态不可表达，
      // 由后续 parity/几何自检暴露）。offset 已含在结果形状里，不重复叠加。
      const bbox = resultFact?.bbox;
      if (!bbox || !bbox.every((x) => Number.isFinite(x))) fail('extrude-upTo-next-result-bbox-missing');
      let tMax = -Infinity;
      for (let i = 0; i < 8; i++) {
        const c: Vec3 = [
          i & 1 ? bbox[3]! : bbox[0]!,
          i & 2 ? bbox[4]! : bbox[1]!,
          i & 4 ? bbox[5]! : bbox[2]!,
        ];
        const rel: Vec3 = [c[0] - origin[0], c[1] - origin[1], c[2] - origin[2]];
        const t = dot(rel, dir);
        if (t > tMax) tMax = t;
      }
      return tMax;
    }
    if (target === 'last' || target === 'first') {
      if (primitiveKinds.get(base.baseNode) !== 'Part::Box') {
        fail(`extrude-upTo-${String(target)}-requires-axis-aligned-box-base`);
      }
      const bbox = liveFactOf(base.baseVar)?.bbox;
      if (!bbox) fail(`extrude-upTo-base-bbox-missing:${base.baseVar}`);
      let tMin = Infinity;
      let tMax = -Infinity;
      for (let i = 0; i < 8; i++) {
        const c: Vec3 = [
          i & 1 ? bbox[3]! : bbox[0]!,
          i & 2 ? bbox[4]! : bbox[1]!,
          i & 4 ? bbox[5]! : bbox[2]!,
        ];
        const rel: Vec3 = [c[0] - origin[0], c[1] - origin[1], c[2] - origin[2]];
        const t = dot(rel, dir);
        if (t < tMin) tMin = t;
        if (t > tMax) tMax = t;
      }
      return target === 'last' ? tMax + offset : tMin - offset;
    }
    if (isPlainObject(target) && isPlainObject(target.plane)) {
      const plane = target.plane as Record<string, unknown>;
      const point = vec3(plane.point, 'upTo.plane.point');
      const n = norm(vec3(plane.normal, 'upTo.plane.normal'));
      const denom = dot(dir, n);
      if (Math.abs(denom) < 1e-12) fail('extrude-upTo-plane-parallel');
      const rel: Vec3 = [point[0] - origin[0], point[1] - origin[1], point[2] - origin[2]];
      return dot(rel, n) / denom + offset / denom;
    }
    const kind = typeof target === 'string' ? target : (target as { type?: unknown })?.type ?? typeof target;
    fail(`extrude-upTo-target-unsupported:${String(kind)}`);
  };

  type ExtrudeSpec = {
    length: number;
    dir: Vec3;
    reversed: boolean;
    lengthRev: number;
    cutBaseName?: string;
    /** 数量级为「穿透全部」哨兵（远大于模型可见尺寸）的挤出长度已裁到静态覆盖上界。 */
    clamped?: boolean;
  };

  /**
   * 「穿透全部」哨兵长度（FCStd 移植产物使用 1e6 mm）在 FreeCAD 布尔运算里会因极端长径比
   * 触发 OCC 精度失效（实测 Part::Cut 重算结果错误/Invalid）。转换期静态裁到能覆盖全模型任何
   * 刚体摆放（阵列/镜像旋转后）的长度上界：取非哨兵事实形状的全局包围盒对角线 D，
   * 10*D+10 远小于 1e6 且大于任何图案实例的方向投影。
   */
  let modelVisibleDiagCache: number | undefined;
  const modelVisibleDiag = (): number => {
    if (modelVisibleDiagCache !== undefined) return modelVisibleDiagCache;
    let diag = 0;
    const visit = (f: ShapeFacts | undefined) => {
      const b = f?.bbox;
      if (!b || b.length !== 6 || !b.every((x) => Number.isFinite(x))) return;
      const d = Math.hypot(b[3]! - b[0]!, b[4]! - b[1]!, b[5]! - b[2]!);
      // 哨兵挤出的包围盒自身也是 ~1e6 级（含 0.5e6 对称），排除在外，只量模型本体。
      if (d > 0 && d < 5e4) diag = Math.max(diag, d);
    };
    for (const f of facts.shapes.values()) visit(f);
    for (const byVar of facts.statementShapes?.values() ?? []) for (const f of byVar.values()) visit(f);
    modelVisibleDiagCache = diag;
    return diag;
  };
  const clampSentinelLength = (len: number): { length: number; clamped: boolean } => {
    if (!Number.isFinite(len) || len < 1e5) return { length: len, clamped: false };
    const diag = modelVisibleDiag();
    if (!(diag > 0)) return { length: len, clamped: false };
    const bound = 10 * diag + 10;
    return len > bound ? { length: bound, clamped: true } : { length: len, clamped: false };
  };

  const resolveExtrudeSpec = (
    opts: Record<string, unknown>,
    defaultDir: Vec3,
    origin: Vec3,
    resultFact?: ShapeFacts,
  ): ExtrudeSpec => {
    const dir = opts.normal !== undefined ? norm(vec3(opts.normal, 'normal')) : defaultDir;
    const mode = opts.mode === undefined ? 'forward' : String(opts.mode);
    if (mode !== 'forward' && mode !== 'backward') fail(`extrude-mode:${mode}`);
    const reversed = mode === 'backward';
    let lengthRev = opts.backwardLength === undefined ? 0 : num(opts.backwardLength, 'backwardLength');
    if (lengthRev < 0) fail('extrude-negative-backwardLength');
    if (lengthRev > 0 && reversed) fail('extrude-backwardLength-with-mode-backward');
    const offset = opts.offset === undefined ? 0 : num(opts.offset, 'offset');
    const combine = opts.combine === undefined ? 'union' : String(opts.combine);
    if (combine !== 'union' && combine !== 'cut') fail(`extrude-combine:${combine}`);
    const hasThrough = opts.through !== undefined && opts.through !== false;
    const hasUpTo = opts.upTo !== undefined;
    const hasBackwardUpTo = opts.backwardUpTo !== undefined;
    const base = resolveExtrudeBase(opts);
    let cutBaseName: string | undefined;
    if (combine === 'cut') {
      if (!base) fail('extrude-combine-cut-requires-baseFeature');
      cutBaseName = base.baseNode;
    }

    if (hasThrough) {
      if (combine !== 'cut' || !base) fail('extrude-through-requires-cut-and-baseFeature');
      if (hasUpTo || hasBackwardUpTo || opts.both === true || opts.length !== undefined || lengthRev > 0) {
        fail('extrude-through-conflict');
      }
      let direction = 'both';
      let margin = 1;
      const t = opts.through;
      if (typeof t === 'string') direction = t;
      else if (isPlainObject(t)) {
        if (t.direction !== undefined) direction = String(t.direction);
        if (t.margin !== undefined) margin = num(t.margin, 'through.margin');
      }
      if (!['forward', 'backward', 'both'].includes(direction)) fail(`extrude-through-direction:${direction}`);
      if (margin < 0) fail('extrude-through-negative-margin');
      const bbox = liveFactOf(base.baseVar)?.bbox;
      if (!bbox) fail(`extrude-through-base-bbox-missing:${base.baseVar}`);
      let tMin = Infinity;
      let tMax = -Infinity;
      for (let i = 0; i < 8; i++) {
        const c: Vec3 = [i & 1 ? bbox[3]! : bbox[0]!, i & 2 ? bbox[4]! : bbox[1]!, i & 4 ? bbox[5]! : bbox[2]!];
        const p = c[0] * dir[0] + c[1] * dir[1] + c[2] * dir[2];
        if (p < tMin) tMin = p;
        if (p > tMax) tMax = p;
      }
      const t0 = origin[0] * dir[0] + origin[1] * dir[1] + origin[2] * dir[2];
      const fwd = direction === 'backward' ? 0 : Math.max(0, tMax - t0) + margin;
      const back = direction === 'forward' ? 0 : Math.max(0, t0 - tMin) + margin;
      if (direction === 'backward') {
        if (!(back > 0)) fail('extrude-through-zero-length');
        return { length: back, dir, reversed: true, lengthRev: 0, cutBaseName };
      }
      if (direction === 'forward') {
        if (!(fwd > 0)) fail('extrude-through-zero-length');
        return { length: fwd, dir, reversed: false, lengthRev: 0, cutBaseName };
      }
      return { length: fwd, dir, reversed: false, lengthRev: back, cutBaseName };
    }

    if (opts.both === true) {
      if (hasUpTo || hasBackwardUpTo || lengthRev > 0 || opts.mode === 'backward') fail('extrude-both-conflict');
      if (typeof opts.length !== 'number' || !Number.isFinite(opts.length) || opts.length === 0) fail('extrude-both-length-missing');
      const half = Math.abs(opts.length) / 2;
      return { length: half, dir, reversed: false, lengthRev: half, cutBaseName };
    }

    let length: number;
    let clamped = false;
    if (hasUpTo) {
      if (!base) fail('extrude-upTo-requires-baseFeature');
      if (lengthRev > 0 || opts.backwardLength !== undefined) fail('extrude-upTo-conflicts-backwardLength');
      if (reversed) fail('extrude-upTo-conflicts-mode-backward');
      if (opts.length !== undefined) fail('extrude-upTo-conflicts-length');
      const t = upToLengthAlong(opts.upTo, base, dir, origin, offset, resultFact);
      if (!(t > 0)) fail('extrude-upTo-no-forward-intersection');
      length = t;
    } else {
      if (offset !== 0) fail('extrude-offset-requires-upTo');
      if (opts.length === undefined) {
        if (hasBackwardUpTo) fail('extrude-backwardUpTo-requires-length');
        length = 10;
      } else {
        length = num(opts.length, 'length');
      }
    }
    const cl = clampSentinelLength(length);
    length = cl.length;
    clamped = clamped || cl.clamped;

    if (hasBackwardUpTo) {
      if (!base) fail('extrude-backwardUpTo-requires-baseFeature');
      const negDir: Vec3 = [-dir[0], -dir[1], -dir[2]];
      const t = upToLengthAlong(opts.backwardUpTo, base, negDir, origin, offset, resultFact);
      if (!(t > 0)) fail('extrude-backwardUpTo-no-backward-intersection');
      lengthRev = t;
    }
    const clr = clampSentinelLength(lengthRev);
    lengthRev = clr.length;
    clamped = clamped || clr.clamped;
    return { length, dir, reversed, lengthRev, cutBaseName, clamped };
  };

  const emitExtrudeResult = (
    line: FrontendLine,
    v: string,
    baseName: string,
    spec: ExtrudeSpec,
  ): { extName: string; finalName: string } => {
    const toolVar = spec.cutBaseName ? `${v}__cutter` : v;
    const extName = emitExtrusionCore(line, toolVar, baseName, {
      length: spec.length, dir: spec.dir, reversed: spec.reversed, lengthRev: spec.lengthRev, clamped: spec.clamped,
    });
    if (!spec.cutBaseName) return { extName, finalName: extName };
    const name = allocName(v);
    const props = baseProps(name);
    props.set('Base', fprops.link(spec.cutBaseName));
    props.set('Tool', fprops.link(extName));
    attachShapeCache(props, v, name);
    pushNode({ name, type: 'Part::Cut', statementId: line.id, fidelity: 'native', props, outputVar: v, brep: cacheBrep(v) });
    return { extName, finalName: name };
  };

  const boxTopFace = (baseVarName: string, baseNodeName: string, faceSpec: unknown, requireWorldPlane: boolean) => {
    if (primitiveKinds.get(baseNodeName) !== 'Part::Box') fail('box-face-requires-part-box-primitive');
    if (faceSpec !== undefined && faceSpec !== '>Z') fail(`box-face-unsupported:${String(faceSpec)}`);
    const bbox = liveFactOf(baseVarName)?.bbox;
    if (!bbox) fail(`box-face-bbox-missing:${baseVarName}`);
    if (requireWorldPlane && (Math.abs(bbox[0]) > 1e-9 || Math.abs(bbox[1]) > 1e-9)) {
      fail('punchHole-original-scale-requires-world-origin-face');
    }
    const cx = (bbox[0] + bbox[3]) / 2;
    const cy = (bbox[1] + bbox[4]) / 2;
    const zmax = bbox[5];
    const diag = Math.hypot(bbox[3] - bbox[0], bbox[4] - bbox[1], bbox[5] - bbox[2]);
    return { cx, cy, zmax, diag };
  };

  const emitCutWithToolSketch = (
    line: FrontendLine,
    v: string,
    baseVar: string,
    sketchName: string,
    depth: number,
    placement: FcPlacement,
  ): void => {
    const toolVar = `${v}__cutter`;
    const extName = emitExtrusionCore(line, toolVar, sketchName, {
      length: depth, dir: [0, 0, -1], reversed: false, lengthRev: 0, placement,
    });
    const name = allocName(v);
    const props = baseProps(name);
    props.set('Base', fprops.link(baseVar));
    props.set('Tool', fprops.link(extName));
    attachShapeCache(props, v, name);
    pushNode({ name, type: 'Part::Cut', statementId: line.id, fidelity: 'native', props, outputVar: v, brep: cacheBrep(v) });
  };

  /** 解析常见钻孔标注串（`fai_drill_tapper.drill`），不支持的语法返回 null 走 computed 兜底。 */
  const parseSimpleDrillSpec = (raw: unknown): { diameter: number; depth: number } | null => {
    if (typeof raw !== 'string' || raw.trim() === '' || raw.length > 64) return null;
    let s = raw.normalize('NFKC');
    if (/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/u.test(s)) return null;
    s = s
      .toUpperCase()
      .replace(/[Ø⌀Φφϕ∅]/gu, 'Ø')
      .replace(/[\u21A7\u21E9\u2913\u25BC↧↓]/gu, '↓')
      .replace(/^[\s"'(){}[\];:，。；：、「『【《]+/u, '')
      .replace(/[\s.,;:()[\]】」》』、，。；：]+$/u, '');
    s = s.replace(/完全贯穿/gu, ' THRU ').replace(/深\s*(\d+(?:\.\d+)?)/gu, '↓$1');
    let deepDepth: number | undefined;
    const deepMatch = /(?:^|\s)(\d+(?:\.\d+)?)\s+DEEP\s*$/.exec(s);
    if (deepMatch !== null) {
      deepDepth = Number(deepMatch[1]);
      if (!(deepDepth > 0)) return null;
      s = s.slice(0, deepMatch.index);
    }
    let thru = false;
    const thruMatch = /\s*(?:THROUGH|THRU)\s*$/.exec(s);
    if (thruMatch !== null) {
      thru = true;
      s = s.slice(0, thruMatch.index);
    }
    if (/\d\s+\d/u.test(s)) return null;
    s = s.replace(/\s+/gu, '').replace(/(\d),(\d)/g, '$1.$2');
    if (/[^Ø0-9↓.]/u.test(s)) return null;
    let depth = 0;
    const depthMatch = /↓(\d+(?:\.\d+)?)$/.exec(s);
    if (depthMatch !== null) {
      depth = Number(depthMatch[1]);
      if (!(depth > 0)) return null;
      s = s.slice(0, depthMatch.index);
    }
    if ((thru && depth > 0) || (thru && deepDepth !== undefined) || (depth > 0 && deepDepth !== undefined)) return null;
    if (deepDepth !== undefined) depth = deepDepth;
    const body = /^Ø(\d+(?:\.\d+)?)$/.exec(s);
    if (body === null) return null;
    const diameter = Number(body[1]);
    if (!(diameter > 0)) return null;
    return { diameter, depth };
  };

  /** 简单圆柱钻孔几何 → Part::Cylinder + Part::Cut（composed）；参数不满足则 fail 走 computed 兜底。 */
  const emitDrillCutComposed = (
    line: FrontendLine,
    callee: string,
    v: string,
    baseVar: string,
    baseName: string,
    specs: { diameter: number; depthRaw: number; pos: Vec3; faceNormal: Vec3; dirRaw: unknown },
  ): string[] => {
    const { diameter, depthRaw, pos, faceNormal, dirRaw } = specs;
    let nominal: Vec3;
    if (dirRaw === 'x') nominal = [1, 0, 0];
    else if (dirRaw === 'y') nominal = [0, 1, 0];
    else if (dirRaw === 'z') nominal = [0, 0, 1];
    else if (dirRaw === 'normal') nominal = faceNormal;
    else fail(`${callee}-direction-unsupported:${String(dirRaw)}`);
    const dot = nominal[0] * faceNormal[0] + nominal[1] * faceNormal[1] + nominal[2] * faceNormal[2];
    const dir: Vec3 = dot > 0 ? [-nominal[0], -nominal[1], -nominal[2]] : nominal;
    let height: number;
    let start: Vec3;
    if (depthRaw > 0) {
      height = depthRaw;
      start = pos;
    } else {
      const bbox = liveFactOf(baseVar)?.bbox;
      if (!bbox) fail(`${callee}-through-missing-bbox`);
      const [xmin, ymin, zmin, xmax, ymax, zmax] = bbox;
      const corners: Vec3[] = [
        [xmin, ymin, zmin], [xmax, ymin, zmin], [xmin, ymax, zmin], [xmax, ymax, zmin],
        [xmin, ymin, zmax], [xmax, ymin, zmax], [xmin, ymax, zmax], [xmax, ymax, zmax],
      ];
      let tMin = Infinity;
      let tMax = -Infinity;
      for (const c of corners) {
        const t = (c[0] - pos[0]) * dir[0] + (c[1] - pos[1]) * dir[1] + (c[2] - pos[2]) * dir[2];
        if (t < tMin) tMin = t;
        if (t > tMax) tMax = t;
      }
      const overshoot = 1;
      tMin -= overshoot;
      tMax += overshoot;
      height = tMax - tMin;
      start = [pos[0] + dir[0] * tMin, pos[1] + dir[1] * tMin, pos[2] + dir[2] * tMin];
    }
    const q = quatFromZTo(dir);
    const toolPlacement: FcPlacement = {
      px: start[0], py: start[1], pz: start[2],
      q0: q[1], q1: q[2], q2: q[3], q3: q[0],
    };
    const toolName = allocName(`${v}_tool`);
    const toolProps = baseProps(toolName, toolPlacement);
    toolProps.set('Radius', fprops.length(diameter / 2));
    toolProps.set('Height', fprops.length(height));
    pushNode({ name: toolName, type: 'Part::Cylinder', statementId: line.id, fidelity: 'native', props: toolProps });
    const cutName = allocName(v);
    const cutProps = baseProps(cutName);
    cutProps.set('Base', fprops.link(baseName));
    cutProps.set('Tool', fprops.link(toolName));
    cutProps.set('Refine', fprops.bool(true));
    attachShapeCache(cutProps, v, cutName);
    pushNode({ name: cutName, type: 'Part::Cut', statementId: line.id, fidelity: 'native', props: cutProps, outputVar: v, brep: cacheBrep(v) });
    return [toolName, cutName];
  };

  const emitRevolutionCore = (
    line: FrontendLine,
    v: string,
    baseName: string,
    specs: { axis: Vec3; at: Vec3; angleDeg: number },
  ) => {
    const name = allocName(v);
    const props = baseProps(name);
    props.set('Source', fprops.link(baseName));
    props.set('Axis', fprops.vector(specs.axis));
    props.set('Base', fprops.vector(specs.at));
    props.set('Angle', fprops.float(specs.angleDeg, 'App::PropertyFloatConstraint'));
    props.set('Solid', fprops.bool(true));
    props.set('Symmetric', fprops.bool(false));
    props.set('FaceMakerClass', fprops.string('Part::FaceMakerBullseye'));
    attachShapeCache(props, v, name);
    pushNode({ name, type: 'Part::Revolution', statementId: line.id, fidelity: 'native', props, outputVar: v, brep: cacheBrep(v) });
    return name;
  };

  const readBuilderPoint = (a: unknown, b?: unknown, what = 'point'): [number, number] => {
    const pair = Array.isArray(a) && b === undefined ? a : [a, b];
    if (pair.length !== 2 || typeof pair[0] !== 'number' || !Number.isFinite(pair[0]) || typeof pair[1] !== 'number' || !Number.isFinite(pair[1])) {
      fail(`builder-bad-${what}`);
    }
    return [pair[0], pair[1]];
  };

  const allocBuilderTag = (state: SketchBuilderState, explicit: unknown): string => {
    if (typeof explicit === 'string' && explicit.length > 0) return explicit;
    const used = new Set<string>();
    for (const s of state.shapes) {
      if (typeof s.tag === 'string') used.add(s.tag);
    }
    let n = 0;
    while (used.has(`g${n}`)) n++;
    return `g${n}`;
  };

  const handleBuilderMethod = (
    line: FrontendLine,
    state: SketchBuilderState,
    callee: string,
    positional: unknown[],
    named: Record<string, unknown>,
  ): { entryObjects: string[]; disposition: 'datum' | 'native' | 'rebuilt' } => {
    if (state.built) fail('sketch-builder-built');
    if (BUILDER_SHAPE_KINDS.has(callee)) {
      if (callee === 'close') {
        const refRaw = positional[0] ?? named.ref;
        const target = typeof refRaw === 'string'
          ? refRaw
          : isPlainObject(refRaw) && typeof refRaw.ref === 'string' ? refRaw.ref : undefined;
        state.shapes.push({ kind: 'close', ...(target !== undefined ? { ref: target } : {}) } as Record<string, unknown>);
        state.cursor = undefined;
        return { entryObjects: [], disposition: 'datum' };
      }
      let params: Record<string, unknown>;
      try {
        params = shapeFromBuilderArgs(callee, positional);
      } catch (e) {
        if (e instanceof LineFail) throw e;
        fail(`builder-shape-args:${e instanceof Error ? e.message : String(e)}`);
      }
      const tag = allocBuilderTag(state, params.tag);
      state.shapes.push({ ...params, tag });
      return { entryObjects: [], disposition: 'datum' };
    }
    switch (callee) {
      case 'constraint': {
        if (state.built) fail('sketch-builder-built');
        const c = positional[0] ?? named;
        if (!isPlainObject(c)) fail('builder-constraint-invalid');
        state.constraints.push(c);
        return { entryObjects: [], disposition: 'datum' };
      }
      case 'moveTo': {
        state.cursor = readBuilderPoint(positional[0], positional[1], 'moveTo-args');
        return { entryObjects: [], disposition: 'datum' };
      }
      case 'lineTo': {
        if (!state.cursor) fail('builder-no-cursor');
        const to = readBuilderPoint(positional[0], positional[1], 'lineTo-args');
        const tag = allocBuilderTag(state, undefined);
        state.shapes.push({ kind: 'line', from: [...state.cursor], to: [...to], tag });
        state.cursor = to;
        return { entryObjects: [], disposition: 'datum' };
      }
      case 'arcTo': {
        if (!state.cursor) fail('builder-no-cursor');
        const r = num(positional[0], 'arcTo.r');
        if (!(r > 0)) fail('builder-arcTo-radius');
        const isPair = Array.isArray(positional[1]) && (positional[2] === undefined || typeof positional[2] === 'boolean');
        const to = isPair
          ? readBuilderPoint(positional[1], undefined, 'arcTo-args')
          : readBuilderPoint(positional[1], positional[2], 'arcTo-args');
        const direction = isPair ? (positional[2] === undefined ? true : positional[2] !== false) : positional[3] !== false;
        const from = state.cursor;
        const dx = to[0] - from[0];
        const dy = to[1] - from[1];
        const chord = Math.hypot(dx, dy);
        if (chord === 0) fail('builder-arcTo-zero-chord');
        if (2 * r < chord - 1e-9) fail('builder-arcTo-radius-too-small');
        const mx = (from[0] + to[0]) / 2;
        const my = (from[1] + to[1]) / 2;
        const h = Math.sqrt(Math.max(0, r * r - (chord / 2) * (chord / 2)));
        const ux = dx / chord;
        const uy = dy / chord;
        const side = direction ? 1 : -1;
        const cx = mx - side * uy * h;
        const cy = my + side * ux * h;
        const toDeg = (rad: number): number => (rad * 180) / Math.PI;
        const a0 = toDeg(Math.atan2(from[1] - cy, from[0] - cx));
        const a1 = toDeg(Math.atan2(to[1] - cy, to[0] - cx));
        const tag = allocBuilderTag(state, undefined);
        state.shapes.push({ kind: 'arc', cx, cy, r, a0, a1, ccw: direction, tag });
        state.cursor = to;
        return { entryObjects: [], disposition: 'datum' };
      }
      case 'build': {
        if (state.shapes.length === 0) fail('sketch-builder-empty');
        state.built = true;
        const v = singleOut(line);
        const name = allocName(v);
        const { geoms, constraints } = shapesToCanonical(state.shapes, state.constraints);
        const built = emitSketchObject(line, name, v, geoms, constraints, state.placement);
        return { entryObjects: [built.name], disposition: built.fidelity };
      }
      case 'extrude': {
        if (state.shapes.length === 0) fail('sketch-builder-empty');
        state.built = true;
        const v = singleOut(line);
        const sketchName = allocName(`${v}_sketch`);
        const { geoms, constraints } = shapesToCanonical(state.shapes, state.constraints);
        const built = emitSketchObject(line, sketchName, undefined, geoms, constraints, state.placement);
        nodes[nodes.length - 1]!.brepFromBuilder = line.receiver;
        // builder 终端：`sk.extrude(10)` = `{ length: 10 }`；其余直接透传 options
        const first = positional[0];
        const opts: Record<string, unknown> = typeof first === 'number'
          ? { ...named, length: num(first, 'length') }
          : optionsFrom(positional, 0, named);
        const dir = placementNormal(state.placement);
        const resultFact = facts.statementShapes?.get(line.id)?.get(v) ?? facts.shapes.get(v);
        const spec = resolveExtrudeSpec(opts, dir, state.frame.origin, resultFact);
        const { extName } = emitExtrudeResult(line, v, built.name, spec);
        const lengthPaths = typeof first === 'number'
          ? ['positional[0]', 'args.length']
          : ['args.length', 'positional[0].length', 'positional[0]'];
        if (typeof opts.length === 'number' && spec.length === opts.length && opts.both !== true && opts.upTo === undefined) {
          bindProp(extName, 'LengthFwd', line, lengthPaths);
        }
        if (typeof opts.backwardLength === 'number' && spec.lengthRev === opts.backwardLength && opts.backwardUpTo === undefined) {
          bindProp(extName, 'LengthRev', line, ['args.backwardLength']);
        }
        return { entryObjects: [built.name, extName], disposition: built.fidelity };
      }
      case 'revolve': {
        if (state.shapes.length === 0) fail('sketch-builder-empty');
        state.built = true;
        const v = singleOut(line);
        const sketchName = allocName(`${v}_sketch`);
        const { geoms, constraints } = shapesToCanonical(state.shapes, state.constraints);
        const built = emitSketchObject(line, sketchName, undefined, geoms, constraints, state.placement);
        nodes[nodes.length - 1]!.brepFromBuilder = line.receiver;
        const first = positional[0];
        let angleRaw: unknown;
        let opts: Record<string, unknown>;
        if (typeof first === 'number') {
          angleRaw = first;
          opts = { ...named };
          if (positional[1] !== undefined) opts.axis = positional[1];
        } else {
          opts = optionsFrom(positional, 0, named);
          angleRaw = opts.angle;
        }
        if (typeof angleRaw !== 'number' || !Number.isFinite(angleRaw)) fail('revolve-angle-missing');
        const axis = opts.axis !== undefined ? norm(vec3(opts.axis, 'axis')) : state.frame.xAxis;
        const atRaw = opts.axisPoint ?? opts.at;
        const at = atRaw === undefined ? state.frame.origin : vec3(atRaw, 'axisPoint');
        const angleDeg = (angleRaw * 180) / Math.PI;
        const revName = emitRevolutionCore(line, v, built.name, { axis, at, angleDeg });
        bindProp(
          revName, 'Angle', line,
          typeof first === 'number' ? ['positional[0]', 'args.angle'] : ['args.angle', 'positional[0].angle'],
          { toDegrees: true },
        );
        return { entryObjects: [built.name, revName], disposition: built.fidelity };
      }
      default:
        fail(`receiver-method-unmapped:${callee}`);
    }
  };

  for (const rawLine of frontend.lines) {
    currentStmtId = rawLine.id;
    // 形状接收者链式建模方法（b.fillet(...) / cad.box(...).fillet(...)）：
    // 等价于把 receiver 作为首个实参的顶层 op，统一走已有 handler。
    const line = rawLine.receiver && !builderStates.has(rawLine.receiver)
      && varToNode.has(rawLine.receiver) && SHAPE_RECEIVER_METHOD_CALLEES.has(rawLine.callee)
      ? {
        ...rawLine,
        receiver: undefined,
        positional: [{ kind: 'var-ref', name: rawLine.receiver }, ...rawLine.positional],
      }
      : rawLine;
    try {
    const outVar = line.outputs.length === 1 ? line.outputs[0]! : undefined;
    const callee = line.callee;
    const nodeStart = nodes.length;
    try {
      // cad_mesh.load 只产出网格中间体（MeshShape），供后续 cad.fromMesh 焊成 BREP；
      // 自身不产生 FC 对象，记 non-modeling 并保持其输出在 meshVars 供下游解析。
      if (line.namespace === 'cad_mesh' && callee === 'load') {
        for (const v of line.outputs) meshVars.add(v);
        entries.push({ statementId: line.id, callee, outputs: line.outputs, disposition: 'non-modeling', objects: [] });
        continue;
      }
      // 链式接收者（expandChains 展开出的 `__cN.method(...)`）
      if (line.receiver) {
        if (callee === 'nth') {
          const q = selectionQueryVars.get(line.receiver);
          if (!q) fail(`entity-selection-receiver-unmapped:${line.receiver}`);
          if (q.selector !== undefined) fail('entity-selection-filtered-nth-unsupported');
          const { positional, named } = resolveLine(line);
          if (positional.length !== 2) fail('nth-kernel-option-required');
          const posOpts = positional[1];
          const mergedNamed: Record<string, unknown> = { ...named };
          if (isPlainObject(posOpts)) {
            for (const [k, v] of Object.entries(posOpts as Record<string, unknown>)) {
              if (k in mergedNamed && mergedNamed[k] !== v) fail('nth-bad-args');
              mergedNamed[k] = v;
            }
          }
          if (!isPlainObject(posOpts) || Object.keys(mergedNamed).length !== 1
            || mergedNamed.kernel !== 'occt') {
            fail('nth-kernel-option-required');
          }
          const idx = positional[0];
          if (typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0) fail('nth-bad-index');
          if (outVar) {
            entityRefVars.set(outVar, {
              $entityRef: { kind: q.kind, base: q.base, ordinal: idx + 1 },
            });
          }
          entries.push({ statementId: line.id, callee, outputs: line.outputs, disposition: 'non-modeling', objects: [] });
          continue;
        }
        if (RECEIVER_QUERY_METHODS.has(callee)) {
          entries.push({ statementId: line.id, callee, outputs: line.outputs, disposition: 'non-modeling', objects: [] });
          continue;
        }
        if (PMI_RECEIVER_METHODS.has(callee)) {
          const recvName = varToNode.get(line.receiver);
          entries.push({ statementId: line.id, callee, outputs: line.outputs, disposition: 'non-modeling', objects: recvName ? [recvName] : [] });
          continue;
        }
        if (callee === 'do_assemble' || callee === 'solve') {
          const recvName = varToNode.get(line.receiver);
          if (!recvName) fail(`assembly-receiver-unmapped:${line.receiver}`);
          const solveFact = facts.assemblySolves.get(line.id);
          const memberNodes = assemblyMemberNodes.get(line.receiver) ?? [];
          if (solveFact && !solveFact.error && solveFact.transforms.length > 0 && memberNodes.length > 0) {
            entries.push({ statementId: line.id, callee, outputs: line.outputs, disposition: 'rebuilt', objects: memberNodes, reason: 'assembly-solve-baked' });
          } else {
            entries.push({ statementId: line.id, callee, outputs: line.outputs, disposition: 'non-modeling', objects: [] });
          }
          continue;
        }
        if (APPEARANCE_METHODS.has(callee) || callee === 'setFaceColor' || callee === 'setFaceMaterial') {
          if (callee === 'setFaceColor' || callee === 'setFaceMaterial') fail('appearance-face-color-unsupported');
          const recvName = varToNode.get(line.receiver);
          const recvNode = recvName ? nodes.find((n) => n.name === recvName) : undefined;
          if (!recvNode) fail(`appearance-receiver-unmapped:${line.receiver}`);
          const { positional, named } = resolveLine(line);
          const app = recvNode.appearance ?? {};
          if (callee === 'setColor') {
            const parsed = parsePbrColor(positional[0] ?? named.color, 'setColor');
            app.color = parsed.color;
            if (parsed.opacity !== undefined) app.opacity = parsed.opacity;
          } else if (callee === 'setOpacity') {
            app.opacity = parseOpacity(positional[0] ?? named.opacity, 'setOpacity');
          } else if (callee === 'setAppearance') {
            const spec = isPlainObject(positional[0]) ? positional[0] : named;
            if (spec.color !== undefined) {
              const parsed = parsePbrColor(spec.color, 'setAppearance.color');
              app.color = parsed.color;
              if (parsed.opacity !== undefined) app.opacity = parsed.opacity;
            }
            if (spec.opacity !== undefined) app.opacity = parseOpacity(spec.opacity, 'setAppearance.opacity');
          }
          recvNode.appearance = app;
          if (outVar) {
            varToNode.set(outVar, recvNode.name);
            if (facts.shapes.has(outVar)) recvNode.outputVar = outVar;
          }
          entries.push({ statementId: line.id, callee, outputs: line.outputs, disposition: 'non-modeling', objects: [recvNode.name] });
          continue;
        }
        const state = builderStates.get(line.receiver);
        if (!state) fail(`receiver-method-unmapped:${callee}`);
        const { positional, named } = resolveLine(line);
        const result = handleBuilderMethod(line, state, callee, positional, named);
        if (outVar) builderStates.set(outVar, state);
        entries.push({ statementId: line.id, callee, outputs: line.outputs, disposition: composedIf(result.disposition, result.entryObjects.length), objects: result.entryObjects });
        continue;
      }
      if (NON_MODELING_CALLEES.has(callee)) {
        entries.push({ statementId: line.id, callee, outputs: line.outputs, disposition: 'non-modeling', objects: [] });
        continue;
      }

      const { positional, named } = resolveLine(line);

      switch (callee) {
        case 'beginSketch': {
          const first = positional[0];
          const extra = positional[1];
          let opts: Record<string, unknown>;
          if (first === undefined) {
            if (extra !== undefined) fail('beginSketch-bad-args');
            opts = {};
          } else if (typeof first === 'string') {
            if (extra !== undefined && !isPlainObject(extra)) fail('beginSketch-bad-args');
            const ex = (extra ?? {}) as Record<string, unknown>;
            if (ex.plane !== undefined) fail('beginSketch-duplicate-plane');
            opts = { ...ex, plane: first };
          } else if (isPlainObject(first)) {
            if (extra !== undefined) fail('beginSketch-bad-args');
            const hasOptionKeys = first.plane !== undefined || first.as !== undefined || first.diagnose !== undefined;
            const hasFrame = Array.isArray(first.origin) && Array.isArray(first.normal);
            if (hasOptionKeys && hasFrame) fail('beginSketch-mixed-options-frame');
            if (hasOptionKeys) opts = { ...first };
            else if (hasFrame) opts = { plane: first };
            else fail('beginSketch-bad-args');
          } else {
            fail('beginSketch-bad-args');
          }
          if (opts.as !== undefined && opts.as !== 'face') fail(`beginSketch-as-unsupported:${String(opts.as)}`);
          let planeSpec: unknown = opts.plane;
          if (opts.origin !== undefined || opts.offset !== undefined) {
            const pos: Record<string, unknown> = {};
            if (opts.origin !== undefined) pos.origin = opts.origin;
            if (opts.offset !== undefined) pos.offset = opts.offset;
            if (typeof planeSpec === 'string') planeSpec = { plane: planeSpec, ...pos };
            else if (isPlainObject(planeSpec)) planeSpec = { ...planeSpec, ...pos };
            else planeSpec = { plane: 'XY', ...pos };
          }
          const frame = planeFrame(planeSpec);
          const state: SketchBuilderState = {
            frame,
            placement: frameToPlacement(frame),
            shapes: [],
            constraints: [],
            built: false,
          };
          const v = singleOut(line);
          builderStates.set(v, state);
          entries.push({ statementId: line.id, callee, outputs: line.outputs, disposition: 'datum', objects: [] });
          continue;
        }
        case 'box': {
          let rawW: unknown; let rawD: unknown; let rawH: unknown;
          let opts: Record<string, unknown>;
          let base = 'positional';
          if (isPlainObject(positional[0])) {
            opts = { ...(positional[0] as Record<string, unknown>), ...named };
            rawW = opts.width; rawD = opts.depth; rawH = opts.height;
            base = 'positional[0]';
          } else {
            rawW = positional[0] ?? named.width;
            rawD = positional[1] ?? named.depth;
            rawH = positional[2] ?? named.height;
            opts = optionsFrom(positional, 3, named);
          }
          const w = num(rawW, 'width');
          const d = num(rawD, 'depth');
          const h = num(rawH, 'height');
          const v = singleOut(line);
          emitPrimitive(line, 'Part::Box', v, [
            { prop: 'Length', value: w, paths: [base === 'positional[0]' ? 'positional[0].width' : 'positional[0]'] },
            { prop: 'Width', value: d, paths: [base === 'positional[0]' ? 'positional[0].depth' : 'positional[1]'] },
            { prop: 'Height', value: h, paths: [base === 'positional[0]' ? 'positional[0].height' : 'positional[2]'] },
          ], opts);
          break;
        }
        case 'cylinder': {
          let rawR: unknown; let rawH: unknown;
          let opts: Record<string, unknown>;
          let objForm = false;
          if (isPlainObject(positional[0])) {
            opts = { ...(positional[0] as Record<string, unknown>), ...named };
            rawR = opts.radius; rawH = opts.height;
            objForm = true;
          } else {
            rawR = positional[0] ?? named.radius;
            rawH = positional[1] ?? named.height;
            opts = optionsFrom(positional, 2, named);
          }
          const r = num(rawR, 'radius');
          const h = num(rawH, 'height');
          const v = singleOut(line);
          emitPrimitive(line, 'Part::Cylinder', v, [
            { prop: 'Radius', value: r, paths: [objForm ? 'positional[0].radius' : 'positional[0]'] },
            { prop: 'Height', value: h, paths: [objForm ? 'positional[0].height' : 'positional[1]'] },
          ], opts);
          break;
        }
        case 'cone': {
          let rawR1: unknown; let rawR2: unknown; let rawH: unknown;
          let opts: Record<string, unknown>;
          let objForm = false;
          if (isPlainObject(positional[0])) {
            opts = { ...(positional[0] as Record<string, unknown>), ...named };
            rawR1 = opts.radiusBottom ?? opts.bottomRadius ?? opts.radius1;
            rawR2 = opts.radiusTop ?? opts.topRadius ?? opts.radius2;
            rawH = opts.height;
            objForm = true;
          } else {
            rawR1 = positional[0] ?? named.radiusBottom ?? named.bottomRadius ?? named.radius1;
            rawR2 = positional[1] ?? named.radiusTop ?? named.topRadius ?? named.radius2;
            rawH = positional[2] ?? named.height;
            opts = optionsFrom(positional, 3, named);
          }
          const r1 = num(rawR1, 'radiusBottom');
          const r2 = num(rawR2, 'radiusTop');
          const h = num(rawH, 'height');
          const v = singleOut(line);
          emitPrimitive(line, 'Part::Cone', v, [
            { prop: 'Radius1', value: r1, paths: [objForm ? 'positional[0].radiusBottom' : 'positional[0]'] },
            { prop: 'Radius2', value: r2, paths: [objForm ? 'positional[0].radiusTop' : 'positional[1]'] },
            { prop: 'Height', value: h, paths: [objForm ? 'positional[0].height' : 'positional[2]'] },
          ], opts);
          break;
        }
        case 'sphere': {
          let rawR: unknown;
          let opts: Record<string, unknown>;
          let objForm = false;
          if (isPlainObject(positional[0])) {
            opts = { ...(positional[0] as Record<string, unknown>), ...named };
            rawR = opts.radius;
            objForm = true;
          } else {
            rawR = positional[0] ?? named.radius;
            opts = optionsFrom(positional, 1, named);
          }
          const r = num(rawR, 'radius');
          const v = singleOut(line);
          emitPrimitive(line, 'Part::Sphere', v, [{ prop: 'Radius', value: r, paths: [objForm ? 'positional[0].radius' : 'positional[0]'] }], opts);
          break;
        }
        case 'torus': {
          let majorRaw: unknown;
          let minorRaw: unknown;
          let opts: Record<string, unknown> = {};
          if (isPlainObject(positional[0])) {
            const o = { ...positional[0], ...named } as Record<string, unknown>;
            majorRaw = o.majorRadius;
            minorRaw = o.minorRadius;
            opts = o;
          } else {
            majorRaw = positional[0] ?? named.majorRadius;
            minorRaw = positional[1] ?? named.minorRadius;
            if (isPlainObject(positional[2])) opts = { ...(positional[2] as Record<string, unknown>), ...named };
            else opts = named;
          }
          const major = num(majorRaw, 'torus.majorRadius');
          const minor = num(minorRaw, 'torus.minorRadius');
          if (!(major > 0) || !(minor > 0)) fail('torus-radii-nonpositive');
          const at = opts.at === undefined ? ([0, 0, 0] as Vec3) : vec3(opts.at, 'torus.at');
          const axis = opts.axis === undefined ? ([0, 0, 1] as Vec3) : norm(vec3(opts.axis, 'torus.axis'));
          const q = quatFromZTo(axis);
          const placement: FcPlacement = {
            px: at[0], py: at[1], pz: at[2], q0: q[1], q1: q[2], q2: q[3], q3: q[0],
          };
          const v = singleOut(line);
          const name = allocName(v);
          const props = baseProps(name, placement);
          props.set('Radius1', fprops.length(major));
          props.set('Radius2', fprops.length(minor));
          props.set('Angle1', fprops.angle(-180));
          props.set('Angle2', fprops.angle(180));
          props.set('Angle3', fprops.angle(360));
          attachShapeCache(props, v, name);
          pushNode({ name, type: 'Part::Torus', statementId: line.id, fidelity: 'native', props, outputVar: v, brep: cacheBrep(v) });
          break;
        }
        case 'wedge': {
          let opts: Record<string, unknown>;
          if (isPlainObject(positional[0])) {
            opts = { ...positional[0], ...named } as Record<string, unknown>;
          } else {
            const tail = isPlainObject(positional[4]) ? (positional[4] as Record<string, unknown>) : {};
            opts = {
              width: positional[0], height: positional[1], angleRad: positional[2], length: positional[3],
              ...tail, ...named,
            };
          }
          // faijs 0.52 角度字段双输入互斥：angleRad（弧度）/ angleDeg（度）；
          // 旧裸名 angle 已删除，不设兼容别名。
          if (opts.angle !== undefined) fail('wedge-legacy-angle-field');
          if (opts.angleRad !== undefined && opts.angleDeg !== undefined) fail('wedge-angle-conflict');
          let angle: number;
          if (opts.angleRad !== undefined) {
            angle = num(opts.angleRad, 'wedge.angleRad');
          } else if (opts.angleDeg !== undefined) {
            angle = num(opts.angleDeg, 'wedge.angleDeg') * Math.PI / 180;
          } else {
            fail('wedge-missing-angle');
          }
          const width = num(opts.width, 'wedge.width');
          const height = num(opts.height, 'wedge.height');
          const length = num(opts.length, 'wedge.length');
          if (!(width > 0) || !(height > 0) || !(angle > 0) || !(length > 0)) fail('wedge-params-nonpositive');
          const center = opts.center === undefined ? ([0, 0, 0] as Vec3) : vec3(opts.center, 'wedge.center');
          const hw = width / 2;
          const ht = Math.max(0, hw - height / Math.tan(angle));
          const v = singleOut(line);
          // 中间草图不带 Shape 缓存时 FreeCAD 读盘会丢 Placement，因此草图放 XY 局部系，
          // 拉伸后用 Part::Compound Placement 做轴向映射（局部 X→世界 Y，Y→世界 Z，Z→世界 X）。
          const sketchPlacement = IDENTITY_PLACEMENT;
          const canon: SketchGeom[] = [];
          const addLine = (x1: number, y1: number, x2: number, y2: number) => {
            canon.push({ kind: 'line', x1, y1, x2, y2, z1: 0, z2: 0 } as unknown as SketchGeom);
          };
          if (ht > 1e-12) {
            addLine(-hw, 0, hw, 0);
            addLine(hw, 0, ht, height);
            addLine(ht, height, -ht, height);
            addLine(-ht, height, -hw, 0);
          } else {
            addLine(-hw, 0, hw, 0);
            addLine(hw, 0, 0, height);
            addLine(0, height, -hw, 0);
          }
          const sketchName = allocName(`${v}_sketch`);
          const sketchProps = baseProps(sketchName, sketchPlacement);
          sketchProps.set('Geometry', fprops.geometryList(toFreeCadGeoms(canon)));
          sketchProps.set('Constraints', fprops.constraintList([]));
          sketchNormals.set(sketchName, placementNormal(sketchPlacement));
          pushNode({ name: sketchName, type: 'Sketcher::SketchObject', statementId: line.id, fidelity: 'native', props: sketchProps });
          const tmpVar = `${v}__ext`;
          const extName = emitExtrusionCore(line, tmpVar, sketchName, {
            length, dir: [0, 0, 1], reversed: false, lengthRev: 0,
          });
          const qb = quatFromBasis([0, 1, 0], [0, 0, 1], [1, 0, 0]);
          const orient: FcPlacement = {
            px: center[0] - length / 2, py: center[1], pz: center[2],
            q0: qb.q0, q1: qb.q1, q2: qb.q2, q3: qb.q3,
          };
          const name = allocName(v);
          const props = baseProps(name, orient);
          props.set('Links', fprops.linkList([extName]));
          pushNode({ name, type: 'Part::Compound', statementId: line.id, fidelity: 'native', props, outputVar: v });
          entries.push({
            statementId: line.id, callee, outputs: line.outputs, disposition: 'composed',
            objects: [sketchName, extName, name],
          });
          continue;
        }
        case 'helix': {
          const opts = isPlainObject(positional[0])
            ? { ...positional[0], ...named } as Record<string, unknown>
            : optionsFrom(positional, 0, named);
          const radius = num(opts.radius, 'helix.radius');
          const pitch = num(opts.pitch, 'helix.pitch');
          const turns = num(opts.turns, 'helix.turns');
          if (!(radius > 0)) fail('helix-radius-nonpositive');
          if (pitch === 0) fail('helix-zero-pitch');
          if (!(turns > 0)) fail('helix-turns-nonpositive');
          const handed = opts.handed === undefined ? 'right' : String(opts.handed);
          if (handed !== 'right' && handed !== 'left') fail(`helix-handed-invalid:${handed}`);
          const axis = opts.axis === undefined ? ([0, 0, 1] as Vec3) : norm(vec3(opts.axis, 'helix.axis'));
          const origin = opts.origin === undefined ? ([0, 0, 0] as Vec3) : vec3(opts.origin, 'helix.origin');
          const q = quatFromZTo(axis);
          const placement: FcPlacement = {
            px: origin[0], py: origin[1], pz: origin[2], q0: q[1], q1: q[2], q2: q[3], q3: q[0],
          };
          const v = singleOut(line);
          const name = allocName(v);
          const props = baseProps(name, placement);
          props.set('Radius', fprops.length(radius));
          props.set('Pitch', fprops.length(Math.abs(pitch)));
          props.set('Height', fprops.length(Math.abs(pitch) * turns));
          props.set('LocalCoord', fprops.enum(handed === 'left' ? 1 : 0));
          attachShapeCache(props, v, name);
          helixMeta.set(name, { radius, pitch, turns, handed, axis, origin, q });
          pushNode({ name, type: 'Part::Helix', statementId: line.id, fidelity: 'native', props, outputVar: v, brep: cacheBrep(v) });
          break;
        }
        case 'alignTo': {
          const baseVar = shapeRef(positional[0], 'alignTo-input');
          const planRaw = positional[1] ?? named;
          if (!isPlainObject(planRaw)) fail('alignTo-bad-plan');
          const plan = { ...(planRaw as Record<string, unknown>), ...named };
          const bbox = liveFactOf(baseVar)?.bbox;
          if (!bbox) fail('alignTo-missing-bbox');
          let dx = 0, dy = 0, dz = 0;
          let any = false;
          for (const [axis, idx] of [['x', 0], ['y', 1], ['z', 2]] as const) {
            const spec = plan[axis];
            if (spec === undefined) continue;
            if (!Array.isArray(spec) || spec.length !== 2) fail(`alignTo-bad-spec:${axis}`);
            const anchor = spec[0];
            if (anchor !== 'min' && anchor !== 'center' && anchor !== 'max') fail(`alignTo-bad-anchor:${axis}`);
            const target = num(spec[1], `alignTo.${axis}.target`);
            const lo = bbox[idx]!;
            const hi = bbox[idx + 3]!;
            const cur = anchor === 'min' ? lo : anchor === 'max' ? hi : (lo + hi) / 2;
            const delta = target - cur;
            if (axis === 'x') dx = delta;
            else if (axis === 'y') dy = delta;
            else dz = delta;
            any = true;
          }
          if (!any) fail('alignTo-empty-plan');
          const v = singleOut(line);
          emitMotionCompound(line, v, baseVar, { px: dx, py: dy, pz: dz, q0: 0, q1: 0, q2: 0, q3: 1 });
          break;
        }
        case 'applyMatrix': {
          const baseVar = shapeRef(positional[0], 'applyMatrix-input');
          const m = positional[1] ?? named.matrix;
          let rows: number[][];
          if (isPlainObject(m) && Array.isArray((m as { linear?: unknown }).linear) && Array.isArray((m as { translation?: unknown }).translation)) {
            const lin = ((m as { linear: unknown[] }).linear).map((x, i) => num(x, `matrix.linear[${i}]`));
            const tr = ((m as { translation: unknown[] }).translation).map((x, i) => num(x, `matrix.translation[${i}]`));
            if (lin.length !== 9 || tr.length !== 3) fail('applyMatrix-invalid-object');
            rows = [
              [lin[0]!, lin[1]!, lin[2]!, tr[0]!],
              [lin[3]!, lin[4]!, lin[5]!, tr[1]!],
              [lin[6]!, lin[7]!, lin[8]!, tr[2]!],
              [0, 0, 0, 1],
            ];
          } else if (Array.isArray(m) && m.length === 4 && m.every((r) => Array.isArray(r) && r.length === 4)) {
            rows = m.map((r, i) => (r as unknown[]).map((x, j) => num(x, `matrix[${i}][${j}]`)));
          } else if (Array.isArray(m) && m.length === 16) {
            const flat = m.map((x, i) => num(x, `matrix[${i}]`));
            rows = [flat.slice(0, 4), flat.slice(4, 8), flat.slice(8, 12), flat.slice(12, 16)];
          } else fail('applyMatrix-invalid-matrix');
          if (Math.abs(rows[3]![0]!) > 1e-9 || Math.abs(rows[3]![1]!) > 1e-9 || Math.abs(rows[3]![2]!) > 1e-9 || Math.abs(rows[3]![3]! - 1) > 1e-9) {
            fail('applyMatrix-non-affine');
          }
          const c0: Vec3 = [rows[0]![0]!, rows[1]![0]!, rows[2]![0]!];
          const c1: Vec3 = [rows[0]![1]!, rows[1]![1]!, rows[2]![1]!];
          const c2: Vec3 = [rows[0]![2]!, rows[1]![2]!, rows[2]![2]!];
          const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
          const near = (a: number, b: number) => Math.abs(a - b) < 1e-7;
          if (!near(dot(c0, c0), 1) || !near(dot(c1, c1), 1) || !near(dot(c2, c2), 1)
            || !near(dot(c0, c1), 0) || !near(dot(c0, c2), 0) || !near(dot(c1, c2), 0)) {
            fail('applyMatrix-non-rigid-unsupported');
          }
          const det = dot(c0, cross(c1, c2));
          if (!near(det, 1)) fail(det < 0 ? 'applyMatrix-mirror-unsupported' : 'applyMatrix-non-rigid-unsupported');
          const qb = quatFromBasis(c0, c1, c2);
          const placement: FcPlacement = {
            px: rows[0]![3]!, py: rows[1]![3]!, pz: rows[2]![3]!,
            q0: qb.q0, q1: qb.q1, q2: qb.q2, q3: qb.q3,
          };
          const v = singleOut(line);
          emitMotionCompound(line, v, baseVar, placement);
          break;
        }
        case 'union':
        case 'fuse':
        case 'subtract':
        case 'cut':
        case 'intersect': {
          let args = positional;
          if (args.length === 1 && Array.isArray(args[0])) args = args[0] as unknown[];
          // 末尾（或中间）的选项包不是操作数：frontend 会把 `{ fuzzyValue }` 这类
          // options 同时放进 positional 与 named，这里必须剔掉，否则形状实参
          // 校验会把它当成操作数报 expected-shape-ref。
          args = args.filter((a) => !isPlainObject(a));
          const v = singleOut(line);
          const type = callee === 'union' || callee === 'fuse' ? 'Part::Fuse'
            : callee === 'subtract' || callee === 'cut' ? 'Part::Cut' : 'Part::Common';
          emitBinaryChain(line, v, args, type);
          break;
        }
        case 'compound': {
          const opts = optionsFrom(positional, 0, named);
          let members: unknown = opts.members ?? opts.shapes ?? opts.children;
          if (members === undefined && positional.length > 0) members = positional[0];
          if (!Array.isArray(members) || members.length === 0) fail('compound-missing-members');
          const refs = (members as unknown[]).map((m) => shapeRef(m, 'compound-member'));
          const v = singleOut(line);
          const name = allocName(v);
          const props = baseProps(name);
          props.set('Links', fprops.linkList(refs));
          attachShapeCache(props, v, name);
          pushNode({ name, type: 'Part::Compound', statementId: line.id, fidelity: 'native', props, outputVar: v, brep: cacheBrep(v) });
          break;
        }
        case 'group':
        case 'assembly': {
          let membersRaw: unknown;
          let opts: Record<string, unknown>;
          if (positional.length === 0) {
            opts = named;
          } else if (positional.length === 1 && Array.isArray(positional[0])) {
            membersRaw = positional[0];
            opts = named;
          } else if (positional.length === 1 && isPlainObject(positional[0]) && !isShapeRef(positional[0])) {
            opts = { ...positional[0], ...named };
          } else {
            membersRaw = positional;
            opts = named;
          }
          let solveSpec = false;
          if (callee === 'assembly') {
            const constraints = opts.constraints;
            if (constraints !== undefined && !Array.isArray(constraints)) fail('assembly-constraints-invalid');
            const joints = opts.joints;
            if (joints !== undefined && !Array.isArray(joints)) fail('assembly-joints-invalid');
            if (opts.memberColors !== undefined) fail('assembly-memberColors-unsupported');
            solveSpec = ((Array.isArray(constraints) ? constraints.length : 0) > 0)
              || ((Array.isArray(joints) ? joints.length : 0) > 0)
              || opts.drive !== undefined;
          }
          membersRaw ??= opts.members ?? opts.shapes ?? opts.children;
          if (!Array.isArray(membersRaw) || membersRaw.length === 0) fail(`${callee}-missing-members`);
          const refs = (membersRaw as unknown[]).map((m) => shapeRef(m, `${callee}-member`));
          if (line.outputs.length > 1) fail(`${callee}-multi-output-unsupported`);
          const v = line.outputs[0] ?? (typeof opts.name === 'string' && opts.name.trim().length > 0 ? opts.name.trim() : 'group');
          const memberNodes = refs;
          if (line.outputs[0]) assemblyMemberNodes.set(line.outputs[0], memberNodes);
          let assemblyBaked = false;
          if (solveSpec) {
            if (!line.outputs[0]) fail('assembly-no-output');
            const factsForAsm = [...facts.assemblySolves.values()].filter((f) => f.assemblyVar === v);
            if (factsForAsm.length === 0) fail('assembly-constraints-unsolved');
            if (factsForAsm.length > 1) fail('assembly-multiple-solves-unsupported');
            const fact = factsForAsm[0]!;
            if (fact.error) fail(`assembly-solve-capture-failed:${fact.error}`);
            for (const t of fact.transforms) {
              const ref = refs[t.index];
              if (!ref) fail(`assembly-transform-index-out-of-range:${t.index}`);
              const nodeName = ref;
              const node = nodeName ? nodes.find((n) => n.name === nodeName) : undefined;
              if (!node) fail(`assembly-member-node-missing:${ref}`);
              const plProp = node.props.get('Placement');
              if (!plProp || plProp.tag !== 'placement') fail(`assembly-member-placement-missing:${ref}`);
              const newPl = applyAssemblyTransform(plProp.value, t);
              node.props.set('Placement', fprops.placement(newPl));
              nodePlacements.set(node.name, newPl);
              (node.notes ??= []).push(`assembly-solve-baked:${v}`);
              assemblyBaked = true;
            }
          }
          const name = allocName(v);
          const props = baseProps(name);
          props.set('Links', fprops.linkList(refs));
          // 不写 Shape 缓存：group/assembly 的 compound 是结构节点，由 Links 重算。
          pushNode({
            name, type: 'Part::Compound', statementId: line.id, fidelity: 'native', props, outputVar: line.outputs[0],
            notes: assemblyBaked ? [`assembly-solve-baked:${v}`] : undefined,
          });
          break;
        }
        case 'createSketch': {
          const cfgRaw = positional[0] ?? named;
          if (!isPlainObject(cfgRaw)) fail('createSketch-missing-args');
          const cfg = cfgRaw as Record<string, unknown>;
          if (cfg.as !== undefined && cfg.as !== 'face' && cfg.as !== 'wire') fail(`createSketch-as-unsupported:${String(cfg.as)}`);
          const placement = placementFromFrames(cfg.plane);
          let canonGeoms: SketchGeom[];
          let canonCons: SketchConstraint[];
          if (cfg.shapes !== undefined) {
            if (cfg.geoms !== undefined) fail('createSketch-shapes-and-geoms-conflict');
            ({ geoms: canonGeoms, constraints: canonCons } = shapesToCanonical(cfg.shapes, cfg.constraints));
          } else {
            ({ geoms: canonGeoms, constraints: canonCons } = scriptFaceSketchToCanonical(cfg.geoms, cfg.constraints));
          }
          const v = singleOut(line);
          const name = allocName(v);
          const built = emitSketchObject(line, name, v, canonGeoms, canonCons, placement);
          entries.push({
            statementId: line.id, callee, outputs: line.outputs, disposition: built.fidelity,
            objects: [built.name], droppedConstraints: built.dropped.length > 0 ? built.dropped : undefined,
          });
          continue;
        }
        case 'sketchOnPlane': {
          const cfg = optionsFrom(positional, 0, named);
          if (cfg.as !== undefined && cfg.as !== 'face' && cfg.as !== 'wire') fail(`sketchOnPlane-as-unsupported:${String(cfg.as)}`);
          const placement = placementFromFrames(cfg.plane);
          emitContourSketch(line, singleOut(line), cfg, placement);
          break;
        }
        case 'profile': {
          const cfg = optionsFrom(positional, 0, named);
          emitContourSketch(line, singleOut(line), cfg, IDENTITY_PLACEMENT);
          break;
        }
        case 'place': {
          const ref = shapeRef(positional[0], 'place-input');
          const opts = optionsFrom(positional, 1, named);
          const rotRaw = opts.rotation ?? ([0, 0, 0, 1] as const);
          const posRaw = opts.position ?? ([0, 0, 0] as const);
          if (!Array.isArray(rotRaw) || rotRaw.length !== 4) fail('place-invalid-rotation');
          if (!Array.isArray(posRaw) || posRaw.length !== 3) fail('place-invalid-position');
          const q = rotRaw.map((x, i) => num(x, `place.rotation[${i}]`));
          const pos = posRaw.map((x, i) => num(x, `place.position[${i}]`));
          const qlen = Math.hypot(q[0]!, q[1]!, q[2]!, q[3]!);
          if (qlen < 1e-12) fail('place-zero-quaternion');
          const placement: FcPlacement = {
            px: pos[0]!, py: pos[1]!, pz: pos[2]!,
            q0: q[0]! / qlen, q1: q[1]! / qlen, q2: q[2]! / qlen, q3: q[3]! / qlen,
          };
          const v = singleOut(line);
          const name = allocName(v);
          const props = baseProps(name, placement);
          props.set('Links', fprops.linkList([ref]));
          // 原生父形状可写 Shape 缓存（FreeCAD 重算失败时仍保留有效 Shape，与原 FCStd 一样）；
          // import_brep 冻结体的局部几何自带 Location，缓存无法用单一顶层 Placement 表达，保持只用 Links 重算。
          const refNodeName = varToNode.get(ref);
          const refNode = refNodeName ? nodes.find((n) => n.name === refNodeName) : undefined;
          const omitCache = refNode?.fidelity === 'imported';
          if (!omitCache) attachShapeCache(props, v, name);
          pushNode({ name, type: 'Part::Compound', statementId: line.id, fidelity: 'native', props, outputVar: v, brep: omitCache ? undefined : cacheBrep(v) });
          break;
        }
        case 'extrude': {
          const baseName = shapeRef(positional[0], 'extrude-base');
          const second = positional[1];
          let opts: Record<string, unknown>;
          let lengthPaths: string[] | undefined;
          let lengthRevPaths: string[] | undefined;
          if (typeof second === 'number') {
            opts = { length: num(second, 'length') };
            lengthPaths = ['positional[1]'];
          } else if (isVec3(second)) {
            const vv = vec3(second, 'dir');
            const len = Math.hypot(vv[0], vv[1], vv[2]);
            if (len < 1e-15) fail('extrude-zero-vector');
            opts = { length: len, normal: [vv[0] / len, vv[1] / len, vv[2] / len] };
          } else {
            opts = optionsFrom(positional, 1, named);
            if (opts.length !== undefined) lengthPaths = ['args.length', 'positional[1].length'];
            if (opts.backwardLength !== undefined) lengthRevPaths = ['args.backwardLength'];
          }
          const dir = sketchNormals.get(baseName) ?? ([0, 0, 1] as Vec3);
          const origin = sketchOrigins.get(baseName) ?? ([0, 0, 0] as Vec3);
          const v = singleOut(line);
          const resultFact = facts.statementShapes?.get(line.id)?.get(v) ?? facts.shapes.get(v);
          const spec = resolveExtrudeSpec(opts, dir, origin, resultFact);
          const { extName } = emitExtrudeResult(line, v, baseName, spec);
          if (lengthPaths && typeof opts.length === 'number' && spec.length === opts.length && opts.both !== true && opts.upTo === undefined) {
            bindProp(extName, 'LengthFwd', line, lengthPaths);
          }
          if (lengthRevPaths && typeof opts.backwardLength === 'number' && spec.lengthRev === opts.backwardLength && opts.backwardUpTo === undefined) {
            bindProp(extName, 'LengthRev', line, lengthRevPaths);
          }
          break;
        }
        case 'revolve': {
          const baseName = shapeRef(positional[0], 'revolve-base');
          let opts: Record<string, unknown>;
          if (typeof positional[1] === 'number') {
            opts = { ...optionsFrom(positional, 2, named), angle: positional[1] };
          } else {
            opts = optionsFrom(positional, 1, named);
          }
          const axis = norm(vec3(opts.axis ?? ([0, 0, 1] as Vec3), 'axis'));
          // faijs 0.51.2 脚本面：`axisPoint` 优先（`at` 为旧名），`angle` 单位是弧度，缺省 2π。
          const atRaw = opts.axisPoint ?? opts.at;
          const at = atRaw === undefined ? ([0, 0, 0] as Vec3) : vec3(atRaw, 'axisPoint');
          const angleRaw = opts.angle === undefined ? 2 * Math.PI : num(opts.angle, 'angle');
          const angleDeg = (angleRaw * 180) / Math.PI;
          const v = singleOut(line);
          const revName = emitRevolutionCore(line, v, baseName, { axis, at, angleDeg });
          const anglePathCandidates = typeof positional[1] === 'number'
            ? ['positional[1]', 'args.angle']
            : ['args.angle', 'positional[1].angle'];
          // PropertyAngle 求值为「度」，表达式提升时整体乘 180/π（脚本面是弧度）。
          bindProp(revName, 'Angle', line, anglePathCandidates, { toDegrees: true });
          break;
        }
        case 'wire': {
          const ptsRaw = positional[0];
          if (!Array.isArray(ptsRaw) || ptsRaw.length < 2) fail('wire-points-invalid');
          const opts = optionsFrom(positional, 1, named);
          const pts = ptsRaw.map((p, i) => {
            if (!Array.isArray(p) || p.length < 2) fail(`wire-point-invalid:${i}`);
            return [num(p[0], `wire.point[${i}].x`), num(p[1], `wire.point[${i}].y`), p.length > 2 ? num(p[2], `wire.point[${i}].z`) : 0];
          });
          for (let i = 0; i < pts.length; i++) {
            if (Math.abs(pts[i]![2]) > 1e-9) fail('wire-nonzero-z-unsupported');
          }
          const closed = opts.closed === true;
          const geoms: SketchGeom[] = [];
          const edges = closed ? pts.length : pts.length - 1;
          for (let i = 0; i < edges; i++) {
            const a = pts[i]!;
            const b = pts[(i + 1) % pts.length]!;
            geoms.push({ kind: 'line', x1: a[0], y1: a[1], x2: b[0], y2: b[1] } as unknown as SketchGeom);
          }
          const v = singleOut(line);
          const name = allocName(v);
          const built = emitSketchObject(line, name, v, geoms, [], IDENTITY_PLACEMENT);
          if (closed) singleLoopSketches.add(built.name);
          entries.push({ statementId: line.id, callee, outputs: line.outputs, disposition: built.fidelity, objects: [built.name] });
          continue;
        }
        case 'pocket': {
          const baseNode = shapeRef(positional[0], 'pocket-base');
          const baseVarName = shapeVar(positional[0], 'pocket-base');
          const opts = optionsFrom(positional, 1, named);
          if (opts.upTo !== undefined) fail('pocket-upTo-unsupported');
          if (opts.offset !== undefined && opts.offset !== 0) fail('pocket-offset-unsupported');
          if (opts.baseFeature !== undefined) fail('pocket-baseFeature-unsupported');
          const face = boxTopFace(baseVarName, baseNode, opts.face, false);
          const depth = num(opts.depth, 'pocket.depth');
          if (!(depth > 0)) fail('pocket-depth-nonpositive');
          const profNode = shapeRef(opts.profile, 'pocket.profile');
          const geoms = sketchGeoms.get(profNode);
          if (!geoms) fail('pocket-profile-geometry-unsupported');
          const v = singleOut(line);
          const sketchName = allocName(`${v}__profile`);
          const placement: FcPlacement = IDENTITY_PLACEMENT;
          const sprops = baseProps(sketchName, placement);
          sprops.set('Geometry', fprops.geometryList(geoms));
          sprops.set('Constraints', fprops.constraintList([]));
          pushNode({ name: sketchName, type: 'Sketcher::SketchObject', statementId: line.id, fidelity: 'native', props: sprops });
          emitCutWithToolSketch(line, v, baseNode, sketchName, depth, {
            px: face.cx, py: face.cy, pz: face.zmax, q0: 0, q1: 0, q2: 0, q3: 1,
          });
          break;
        }
        case 'punchHole': {
          const opts = optionsFrom(positional, 0, named);
          if (opts.upTo !== undefined) fail('punchHole-upTo-unsupported');
          if (opts.baseFeature !== undefined) fail('punchHole-baseFeature-unsupported');
          if (opts.offset !== undefined && opts.offset !== 0) fail('punchHole-offset-unsupported');
          const draft = opts.draftAngle === undefined ? 0 : num(opts.draftAngle, 'punchHole.draftAngle');
          if (draft !== 0) fail('punchHole-draftAngle-unsupported');
          const scaleMode = opts.scaleMode === undefined ? 'original' : String(opts.scaleMode);
          if (scaleMode !== 'original') fail(`punchHole-scaleMode-unsupported:${scaleMode}`);
          const onNode = shapeRef(opts.on, 'punchHole.on');
          const face = boxTopFace(shapeVar(opts.on, 'punchHole.on'), onNode, opts.face, true);
          let depth: number;
          if (opts.height === undefined || opts.height === null) depth = face.diag + 10;
          else {
            depth = num(opts.height, 'punchHole.height');
            if (!(depth > 0)) fail('punchHole-height-nonpositive');
          }
          if (opts.contours === undefined) fail('punchHole-contours-missing');
          const v = singleOut(line);
          const sketchName = allocName(`${v}__mouth`);
          const placement: FcPlacement = IDENTITY_PLACEMENT;
          const canonGeoms = contoursToCanonicalGeoms(opts.contours);
          let fcGeoms: FcstdSketchGeom[];
          try {
            fcGeoms = toFreeCadGeoms(canonGeoms);
          } catch (e) {
            fail(`sketch-projection-failed:${e instanceof Error ? e.message : String(e)}`);
          }
          const sprops = baseProps(sketchName, placement);
          sprops.set('Geometry', fprops.geometryList(fcGeoms));
          sprops.set('Constraints', fprops.constraintList([]));
          pushNode({ name: sketchName, type: 'Sketcher::SketchObject', statementId: line.id, fidelity: 'native', props: sprops });
          emitCutWithToolSketch(line, v, onNode, sketchName, depth, {
            px: 0, py: 0, pz: face.zmax, q0: 0, q1: 0, q2: 0, q3: 1,
          });
          break;
        }
        case 'scale': {
          const baseNode = shapeRef(positional[0], `${callee}-input`);
          let factor: Vec3;
          let centerRaw: unknown;
          if (typeof positional[1] === 'number') {
            const f = num(positional[1], 'scale.factor');
            const opts = optionsFrom(positional, 2, named);
            centerRaw = opts.center;
            factor = [f, f, f];
          } else if (isVec3(positional[1])) {
            factor = [
              num(positional[1][0], 'scale.fx'),
              num(positional[1][1], 'scale.fy'),
              num(positional[1][2], 'scale.fz'),
            ];
            centerRaw = optionsFrom(positional, 2, named).center;
          } else {
            const opts = { ...(isPlainObject(positional[1]) ? positional[1] : {}), ...named } as Record<string, unknown>;
            const rawFactor = opts.factor;
            centerRaw = opts.center;
            if (isVec3(rawFactor)) {
              factor = [num(rawFactor[0], 'scale.fx'), num(rawFactor[1], 'scale.fy'), num(rawFactor[2], 'scale.fz')];
            } else {
              const f = num(rawFactor, 'scale.factor');
              factor = [f, f, f];
            }
          }
          if (factor.some((f) => f < 0)) fail('scale-negative-factor');
          if (factor.some((f) => !(f > 0))) fail('scale-nonpositive-factor');
          const center: Vec3 = centerRaw === undefined ? [0, 0, 0] : vec3(centerRaw, 'scale.center');
          const bp = nodePlacements.get(baseNode) ?? IDENTITY_PLACEMENT;
          if (Math.abs(bp.q0) > 1e-9 || Math.abs(bp.q1) > 1e-9 || Math.abs(bp.q2) > 1e-9 || Math.abs(Math.abs(bp.q3) - 1) > 1e-9) {
            fail('scale-base-rotated-unsupported');
          }
          const t: Vec3 = [bp.px, bp.py, bp.pz];
          const d: Vec3 = [
            (factor[0] - 1) * t[0] + center[0] - factor[0] * center[0],
            (factor[1] - 1) * t[1] + center[1] - factor[1] * center[1],
            (factor[2] - 1) * t[2] + center[2] - factor[2] * center[2],
          ];
          const v = singleOut(line);
          const name = allocName(v);
          const placement: FcPlacement = { px: d[0], py: d[1], pz: d[2], q0: 0, q1: 0, q2: 0, q3: 1 };
          const props = baseProps(name, placement);
          props.set('Base', fprops.link(baseNode));
          const uniform = Math.abs(factor[0] - factor[1]) < 1e-12 && Math.abs(factor[1] - factor[2]) < 1e-12;
          props.set('Uniform', fprops.bool(uniform));
          props.set('UniformScale', fprops.float(factor[0]));
          props.set('XScale', fprops.float(factor[0]));
          props.set('YScale', fprops.float(factor[1]));
          props.set('ZScale', fprops.float(factor[2]));
          attachShapeCache(props, v, name);
          pushNode({ name, type: 'Part::Scale', statementId: line.id, fidelity: 'native', props, outputVar: v, brep: cacheBrep(v) });
          break;
        }
        case 'translate': {
          const ref = shapeRef(positional[0], 'translate-input');
          let offsetRaw: unknown;
          if (isVec3(positional[1])) offsetRaw = positional[1];
          else if (typeof positional[1] === 'number' && typeof positional[2] === 'number' && typeof positional[3] === 'number') {
            offsetRaw = [positional[1], positional[2], positional[3]];
          } else offsetRaw = optionsFrom(positional, 1, named).offset;
          const off = vec3(offsetRaw, 'translate.offset');
          const v = singleOut(line);
          const name = allocName(v);
          const props = baseProps(name, { px: off[0], py: off[1], pz: off[2], q0: 0, q1: 0, q2: 0, q3: 1 });
          props.set('Links', fprops.linkList([ref]));
          attachShapeCache(props, v, name);
          pushNode({ name, type: 'Part::Compound', statementId: line.id, fidelity: 'native', props, outputVar: v, brep: cacheBrep(v) });
          break;
        }
        case 'rotate': {
          const ref = shapeRef(positional[0], 'rotate-input');
          let angleRaw: unknown;
          let opts: Record<string, unknown>;
          if (typeof positional[1] === 'number') {
            angleRaw = positional[1];
            opts = optionsFrom(positional, 2, named);
          } else {
            opts = optionsFrom(positional, 1, named);
            angleRaw = opts.angle;
          }
          const angle = num(angleRaw, 'rotate.angle');
          const at = opts.at === undefined ? ([0, 0, 0] as Vec3) : vec3(opts.at, 'rotate.at');
          const axisRaw = opts.axis === undefined ? ([0, 0, 1] as Vec3) : vec3(opts.axis, 'rotate.axis');
          const axisLen = Math.hypot(axisRaw[0], axisRaw[1], axisRaw[2]);
          if (axisLen < 1e-15) fail('rotate-zero-axis');
          const axis: Vec3 = [axisRaw[0] / axisLen, axisRaw[1] / axisLen, axisRaw[2] / axisLen];
          const q = axisAngleRadToQuat(axis, angle);
          const rp = rotateVecByQuat(q, at);
          const placement: FcPlacement = {
            px: at[0] - rp[0], py: at[1] - rp[1], pz: at[2] - rp[2],
            q0: q[1], q1: q[2], q2: q[3], q3: q[0],
          };
          const v = singleOut(line);
          const name = allocName(v);
          const props = baseProps(name, placement);
          props.set('Links', fprops.linkList([ref]));
          attachShapeCache(props, v, name);
          pushNode({ name, type: 'Part::Compound', statementId: line.id, fidelity: 'native', props, outputVar: v, brep: cacheBrep(v) });
          break;
        }
        case 'drill': {
          const baseName = shapeRef(positional[0], 'drill-base');
          const baseVar = shapeVar(positional[0], 'drill-base');
          const opts = optionsFrom(positional, 1, named);
          if (opts.upTo !== undefined) fail('drill-upTo-unsupported');
          if (opts.baseFeature !== undefined) fail('drill-baseFeature-unsupported');
          if (opts.offset !== undefined && opts.offset !== 0) fail('drill-offset-unsupported');
          const radius = num(opts.radius, 'drill.radius');
          if (!(radius > 0)) fail('drill-radius-nonpositive');
          const atRaw = opts.at;
          if (!Array.isArray(atRaw) || (atRaw.length !== 2 && atRaw.length !== 3)) fail('drill-at-invalid');
          const atVals = atRaw.map((x, i) => num(x, `drill.at[${i}]`));
          const pos: Vec3 = atVals.length === 2 ? [atVals[0]!, atVals[1]!, 0] : [atVals[0]!, atVals[1]!, atVals[2]!];
          const axisRaw = opts.axis === undefined ? ([0, 0, 1] as Vec3) : vec3(opts.axis, 'drill.axis');
          const axisLen = Math.hypot(axisRaw[0], axisRaw[1], axisRaw[2]);
          if (axisLen < 1e-15) fail('drill-zero-axis');
          const dir: Vec3 = [axisRaw[0] / axisLen, axisRaw[1] / axisLen, axisRaw[2] / axisLen];
          // faijs 0.51.2 修复 drill 非 +Z 轴向（composeAffine 顺序与 -Z 除法零），任意方向按静态圆柱工具+Cut 发射。
          let height: number;
          let start: Vec3;
          if (opts.depth !== undefined) {
            height = num(opts.depth, 'drill.depth');
            if (!(height > 0)) fail('drill-depth-nonpositive');
            start = pos;
          } else {
            const bbox = liveFactOf(baseVar)?.bbox;
            if (!bbox) fail('drill-throughall-missing-bbox');
            const [xmin, ymin, zmin, xmax, ymax, zmax] = bbox;
            const corners: Vec3[] = [
              [xmin, ymin, zmin], [xmax, ymin, zmin], [xmin, ymax, zmin], [xmax, ymax, zmin],
              [xmin, ymin, zmax], [xmax, ymin, zmax], [xmin, ymax, zmax], [xmax, ymax, zmax],
            ];
            let tMin = Infinity;
            let tMax = -Infinity;
            for (const c of corners) {
              const t = (c[0] - pos[0]) * dir[0] + (c[1] - pos[1]) * dir[1] + (c[2] - pos[2]) * dir[2];
              if (t < tMin) tMin = t;
              if (t > tMax) tMax = t;
            }
            const overshoot = 1;
            tMin -= overshoot;
            tMax += overshoot;
            height = tMax - tMin;
            start = [pos[0] + dir[0] * tMin, pos[1] + dir[1] * tMin, pos[2] + dir[2] * tMin];
          }
          const q = quatFromZTo(dir);
          const toolPlacement: FcPlacement = {
            px: start[0], py: start[1], pz: start[2],
            q0: q[1], q1: q[2], q2: q[3], q3: q[0],
          };
          const v = singleOut(line);
          const toolName = allocName(`${v}_tool`);
          const toolProps = baseProps(toolName, toolPlacement);
          toolProps.set('Radius', fprops.length(radius));
          toolProps.set('Height', fprops.length(height));
          pushNode({ name: toolName, type: 'Part::Cylinder', statementId: line.id, fidelity: 'native', props: toolProps });
          const cutName = allocName(v);
          const cutProps = baseProps(cutName);
          cutProps.set('Base', fprops.link(baseName));
          cutProps.set('Tool', fprops.link(toolName));
          cutProps.set('Refine', fprops.bool(true));
          attachShapeCache(cutProps, v, cutName);
          pushNode({ name: cutName, type: 'Part::Cut', statementId: line.id, fidelity: 'native', props: cutProps, outputVar: v, brep: cacheBrep(v) });
          entries.push({
            statementId: line.id, callee, outputs: line.outputs, disposition: 'composed', objects: [toolName, cutName],
          });
          continue;
        }
        case 'fai_drill': {
          // Phase 1：简单光孔（simple、无 upTo/face/thread/tolerance）→ Part::Cylinder + Part::Cut（composed）。
          // 复杂孔型（screw/tapped/face 引用/upTo）保持 LineFail → 走已登记的 computed 兜底。
          const baseVar = shapeVar(positional[0], 'fai_drill-base');
          const baseName = shapeRef(positional[0], 'fai_drill-base');
          const opts = optionsFrom(positional, 1, named);
          const holeType = opts.holeType === undefined ? 'simple' : String(opts.holeType);
          if (holeType !== 'simple') fail(`fai_drill-holeType-unsupported:${holeType}`);
          if (opts.thread !== undefined) fail('fai_drill-thread-unsupported');
          if (opts.face !== undefined) fail('fai_drill-face-ref-unsupported');
          if (opts.upTo !== undefined) fail('fai_drill-upTo-unsupported');
          if (opts.baseFeature !== undefined) fail('fai_drill-baseFeature-unsupported');
          if (opts.offset !== undefined && num(opts.offset, 'fai_drill.offset') !== 0) fail('fai_drill-offset-unsupported');
          if (opts.tolerance !== undefined && num(opts.tolerance, 'fai_drill.tolerance') !== 0) fail('fai_drill-tolerance-unsupported');
          const diameter = num(opts.diameter, 'fai_drill.diameter');
          if (!(diameter > 0)) fail('fai_drill-diameter-nonpositive');
          const depthRaw = opts.depth === undefined ? 0 : num(opts.depth, 'fai_drill.depth');
          const posRaw = opts.position === undefined ? [0, 0, 0] : opts.position;
          if (!Array.isArray(posRaw) || posRaw.length !== 3) fail('fai_drill-position-invalid');
          const pos: Vec3 = [num(posRaw[0], 'fai_drill.position[0]'), num(posRaw[1], 'fai_drill.position[1]'), num(posRaw[2], 'fai_drill.position[2]')];
          let faceNormal: Vec3;
          if (opts.faceNormal === undefined) {
            faceNormal = [0, 0, 1];
          } else {
            const fn = vec3(opts.faceNormal, 'fai_drill.faceNormal');
            const len = Math.hypot(fn[0], fn[1], fn[2]);
            if (len < 1e-15) fail('fai_drill-faceNormal-zero');
            faceNormal = [fn[0] / len, fn[1] / len, fn[2] / len];
          }
          const v = singleOut(line);
          const objects = emitDrillCutComposed(line, callee, v, baseVar, baseName, {
            diameter, depthRaw, pos, faceNormal, dirRaw: opts.direction === undefined ? 'normal' : opts.direction,
          });
          entries.push({ statementId: line.id, callee, outputs: line.outputs, disposition: 'composed', objects });
          continue;
        }
        case 'fai_drill_tapper': {
          // Phase 1：攻丝孔几何只切底孔（螺纹进 PMI，不改变 BREP）→ 可解析 drill 串时同样走 Cylinder+Cut。
          const baseVar = shapeVar(positional[0], 'fai_drill_tapper-base');
          const baseName = shapeRef(positional[0], 'fai_drill_tapper-base');
          const opts = optionsFrom(positional, 1, named);
          if (opts.face !== undefined) fail('fai_drill_tapper-face-ref-unsupported');
          if (opts.partIndex !== undefined) fail('fai_drill_tapper-partIndex-unsupported');
          const parsedDrill = parseSimpleDrillSpec(opts.drill);
          if (!parsedDrill) fail('fai_drill_tapper-drill-spec-unsupported');
          const posRaw = opts.position === undefined ? [0, 0, 0] : opts.position;
          if (!Array.isArray(posRaw) || posRaw.length !== 3) fail('fai_drill_tapper-position-invalid');
          const pos: Vec3 = [num(posRaw[0], 'fai_drill_tapper.position[0]'), num(posRaw[1], 'fai_drill_tapper.position[1]'), num(posRaw[2], 'fai_drill_tapper.position[2]')];
          let faceNormal: Vec3;
          if (opts.faceNormal === undefined) {
            faceNormal = [0, 0, 1];
          } else {
            const fn = vec3(opts.faceNormal, 'fai_drill_tapper.faceNormal');
            const len = Math.hypot(fn[0], fn[1], fn[2]);
            if (len < 1e-15) fail('fai_drill_tapper-faceNormal-zero');
            faceNormal = [fn[0] / len, fn[1] / len, fn[2] / len];
          }
          const v = singleOut(line);
          const objects = emitDrillCutComposed(line, callee, v, baseVar, baseName, {
            diameter: parsedDrill.diameter,
            depthRaw: parsedDrill.depth,
            pos,
            faceNormal,
            dirRaw: opts.direction === undefined ? 'normal' : opts.direction,
          });
          entries.push({ statementId: line.id, callee, outputs: line.outputs, disposition: 'composed', objects });
          continue;
        }
        case 'loft': {
          const secRaw = positional[0] ?? named.sections;
          if (!Array.isArray(secRaw)) fail('loft-sections-invalid');
          const sections = secRaw.map((x, i) => shapeRef(x, `loft.sections[${i}]`));
          for (const s of sections) if (!usedNames.has(s)) fail(`loft-section-not-node:${s}`);
          const opts = optionsFrom(positional, 1, named);
          if (opts.endPoint !== undefined) fail('loft-endPoint-unsupported');
          if (opts.ruled !== undefined && typeof opts.ruled !== 'boolean') fail('loft-ruled-invalid');
          if (opts.closed !== undefined && typeof opts.closed !== 'boolean') fail('loft-closed-invalid');
          const v = singleOut(line);
          const name = allocName(v);
          const props = baseProps(name);
          props.set('Sections', fprops.linkList(sections));
          props.set('Solid', fprops.bool(true));
          // faijs 默认 ruled=true；FreeCAD Part::Loft 默认 false，必须显式按 faijs 语义写。
          props.set('Ruled', fprops.bool(opts.ruled === undefined ? true : opts.ruled === true));
          props.set('Closed', fprops.bool(opts.closed === true));
          props.set('Linearize', fprops.bool(false));
          props.set('MaxDegree', fprops.int(5, 'App::PropertyIntegerConstraint'));
          attachShapeCache(props, v, name);
          pushNode({ name, type: 'Part::Loft', statementId: line.id, fidelity: 'native', props, outputVar: v, brep: cacheBrep(v) });
          break;
        }
        case 'sweep': {
          const section = shapeRef(positional[0], 'sweep-section');
          const spine = shapeRef(positional[1], 'sweep-spine');
          if (!usedNames.has(section)) fail(`sweep-section-not-node:${section}`);
          if (!usedNames.has(spine)) fail(`sweep-spine-not-node:${spine}`);
          const opts = optionsFrom(positional, 2, named);
          if (opts.strategy !== undefined && opts.strategy !== 'auto' && opts.strategy !== 'single' && opts.strategy !== 'closed') {
            fail(`sweep-strategy-unsupported:${String(opts.strategy)}`);
          }
          if (opts.autoPlace !== undefined && typeof opts.autoPlace !== 'boolean') fail('sweep-autoPlace-invalid');
          const autoPlace = opts.autoPlace !== false;
          const v = singleOut(line);
          let sectionNode = section;
          if (autoPlace) {
            // faijs 默认 autoPlace：把截面中心搬到脊柱起点、法向对齐起点切向。
            const meta = helixMeta.get(spine);
            const secBBox = liveFactOf(shapeVar(positional[0], 'sweep-section'))?.bbox;
            if (!meta || !secBBox) fail(`sweep-autoPlace-unsupported-spine:${spine}`);
            const center: Vec3 = [
              (secBBox[0] + secBBox[3]) / 2,
              (secBBox[1] + secBBox[4]) / 2,
              (secBBox[2] + secBBox[5]) / 2,
            ];
            const [qx, qy, qz, qw] = meta.q;
            const rLocal: Vec3 = [meta.radius, 0, 0];
            const rWorld = rotateVecByQuat(meta.q, rLocal);
            const start: Vec3 = [meta.origin[0] + rWorld[0], meta.origin[1] + rWorld[1], meta.origin[2] + rWorld[2]];
            const h = Math.abs(meta.pitch) * meta.turns;
            const sign = meta.handed === 'left' ? -1 : 1;
            const tanLocal = norm([0, sign * 2 * Math.PI * meta.turns * meta.radius, h] as Vec3);
            const tangent = norm(rotateVecByQuat(meta.q, tanLocal));
            const qAlign = quatFromZTo(tangent);
            const rc = rotateVecByQuat(qAlign, center);
            const placedName = allocName(`${v}_section_placed`);
            const placedProps = baseProps(placedName, {
              px: start[0] - rc[0], py: start[1] - rc[1], pz: start[2] - rc[2],
              q0: qAlign[1], q1: qAlign[2], q2: qAlign[3], q3: qAlign[0],
            });
            placedProps.set('Links', fprops.linkList([section]));
            pushNode({ name: placedName, type: 'Part::Compound', statementId: line.id, fidelity: 'native', props: placedProps });
            sectionNode = placedName;
            void qx; void qy; void qz; void qw;
          }
          const name = allocName(v);
          const props = baseProps(name);
          props.set('Sections', fprops.linkList([sectionNode]));
          props.set('Spine', fprops.linkSub(spine, []));
          props.set('Solid', fprops.bool(true));
          props.set('Frenet', fprops.bool(false));
          props.set('Linearize', fprops.bool(false));
          props.set('Transition', fprops.enum(1));
          attachShapeCache(props, v, name);
          pushNode({ name, type: 'Part::Sweep', statementId: line.id, fidelity: 'native', props, outputVar: v, brep: cacheBrep(v) });
          break;
        }
        case 'mirror': {
          const ref = shapeRef(positional[0], 'mirror-input');
          const opts = optionsFrom(positional, 1, named);
          const normalRaw = opts.normal === undefined ? ([1, 0, 0] as Vec3) : vec3(opts.normal, 'mirror.normal');
          const len = Math.hypot(normalRaw[0], normalRaw[1], normalRaw[2]);
          if (len < 1e-15) fail('mirror-zero-normal');
          const normal: Vec3 = [normalRaw[0] / len, normalRaw[1] / len, normalRaw[2] / len];
          const at = opts.at === undefined ? ([0, 0, 0] as Vec3) : vec3(opts.at, 'mirror.at');
          const v = singleOut(line);
          const name = allocName(v);
          const props = baseProps(name);
          props.set('Source', fprops.link(ref));
          props.set('Base', fprops.vector(at));
          props.set('Normal', fprops.vector(normal));
          attachShapeCache(props, v, name);
          pushNode({ name, type: 'Part::Mirroring', statementId: line.id, fidelity: 'native', props, outputVar: v, brep: cacheBrep(v) });
          break;
        }
        case 'fillet': {
          const baseName = shapeRef(positional[0], 'fillet-base');
          const baseVar = shapeVar(positional[0], 'fillet-base');
          const opts = optionsFrom(positional, 1, named);
          const edges = resolveEdgeNumbers(line, baseVar, opts.edges);
          const radius = num(opts.radius, 'fillet.radius');
          if (!(radius > 0)) fail('fillet-radius-nonpositive');
          const v = singleOut(line);
          const name = allocName(v);
          const props = baseProps(name);
          props.set('Base', fprops.link(baseName));
          props.set('EdgeLinks', fprops.linkSub(baseName, edges.map((n) => `Edge${n}`)));
          props.set('Edges', fprops.filletEdges(
            allocFilletEdgesFile(),
            edges.map((edge) => ({ edge, r1: radius, r2: radius })),
          ));
          attachShapeCache(props, v, name);
          pushNode({ name, type: 'Part::Fillet', statementId: line.id, fidelity: 'native', props, outputVar: v, brep: cacheBrep(v) });
          break;
        }
        case 'filletVariable': {
          // §4.4：faijs 仅单边线性 r1→r2；Part::Fillet.Edges 原生支持 (edge, r1, r2)（§2.2 实测）。
          const baseName = shapeRef(positional[0], 'filletVariable-base');
          const baseVar = shapeVar(positional[0], 'filletVariable-base');
          const edgeArg = positional[1] ?? named.edge ?? named.edges;
          const r1Raw = positional[2] ?? named.startRadius ?? named.r1 ?? named.radius1;
          const r2Raw = positional[3] ?? named.endRadius ?? named.r2 ?? named.radius2;
          const edges = resolveEdgeNumbers(line, baseVar, edgeArg);
          if (edges.length !== 1) fail(`filletVariable-edge-count:${edges.length}`);
          const r1 = num(r1Raw, 'filletVariable.startRadius');
          const r2 = num(r2Raw, 'filletVariable.endRadius');
          if (!(r1 > 0) || !(r2 > 0)) fail('filletVariable-radius-nonpositive');
          const v = singleOut(line);
          const name = allocName(v);
          const props = baseProps(name);
          props.set('Base', fprops.link(baseName));
          props.set('EdgeLinks', fprops.linkSub(baseName, edges.map((n) => `Edge${n}`)));
          props.set('Edges', fprops.filletEdges(allocFilletEdgesFile(), [{ edge: edges[0]!, r1, r2 }]));
          attachShapeCache(props, v, name);
          pushNode({ name, type: 'Part::Fillet', statementId: line.id, fidelity: 'native', props, outputVar: v, brep: cacheBrep(v) });
          break;
        }
        case 'chamfer': {
          const baseName = shapeRef(positional[0], 'chamfer-base');
          const baseVar = shapeVar(positional[0], 'chamfer-base');
          const opts = optionsFrom(positional, 1, named);
          const ctype = opts.type === undefined ? 'equal' : String(opts.type);
          if (ctype !== 'equal' && ctype !== 'twoDistances' && ctype !== 'distanceAngle') {
            fail(`chamfer-type-unsupported:${ctype}`);
          }
          const edges = resolveEdgeNumbers(line, baseVar, opts.edges);
          let d1: number;
          let d2: number;
          if (ctype === 'equal') {
            d1 = num(opts.width, 'chamfer.width');
            d2 = d1;
          } else if (ctype === 'twoDistances') {
            d1 = num(opts.width1, 'chamfer.width1');
            d2 = num(opts.width2, 'chamfer.width2');
          } else {
            const width = num(opts.width, 'chamfer.width');
            const angleRad = num(opts.angle, 'chamfer.angle');
            if (!(angleRad > 0 && angleRad < Math.PI / 2)) fail('chamfer-angle-out-of-range');
            d1 = width;
            d2 = width * Math.tan(angleRad);
          }
          if (!(d1 > 0) || !(d2 > 0)) fail('chamfer-width-nonpositive');
          const v = singleOut(line);
          const name = allocName(v);
          const props = baseProps(name);
          props.set('Base', fprops.link(baseName));
          props.set('EdgeLinks', fprops.linkSub(baseName, edges.map((n) => `Edge${n}`)));
          props.set('Edges', fprops.filletEdges(
            allocFilletEdgesFile(),
            edges.map((edge) => ({ edge, r1: d1, r2: d2 })),
          ));
          attachShapeCache(props, v, name);
          pushNode({ name, type: 'Part::Chamfer', statementId: line.id, fidelity: 'native', props, outputVar: v, brep: cacheBrep(v) });
          break;
        }
        case 'shell': {
          const baseName = shapeRef(positional[0], 'shell-base');
          const baseVar = shapeVar(positional[0], 'shell-base');
          const opts = optionsFrom(positional, 1, named);
          if (opts.openFaces === undefined) fail('shell-missing-openFaces');
          if (Array.isArray(opts.openFaces) && opts.openFaces.length === 0) fail('shell-openFaces-empty-unsupported');
          const thickness = num(opts.thickness, 'shell.thickness');
          if (!(thickness > 0)) fail('shell-thickness-nonpositive');
          const faces = resolveFaceNumbers(line, baseVar, opts.openFaces, false);
          const v = singleOut(line);
          const name = allocName(v);
          const props = baseProps(name);
          props.set('Faces', fprops.linkSub(baseName, faces.map((n) => `Face${n}`)));
          // FreeCAD Part::Thickness 正值向外偏置，faijs/OCCT 语义为向内，取负值
          props.set('Value', fprops.quantity(-thickness));
          props.set('Mode', fprops.enum(0));
          props.set('Join', fprops.enum(0));
          props.set('Intersection', fprops.bool(false));
          props.set('SelfIntersection', fprops.bool(false));
          attachShapeCache(props, v, name);
          pushNode({ name, type: 'Part::Thickness', statementId: line.id, fidelity: 'native', props, outputVar: v, brep: cacheBrep(v) });
          break;
        }
        case 'offset2d': {
          // Phase 1：单闭合轮廓草图 → 原生 Part::Offset2D（Mode=Pipe 得闭合偏移 Wire，Join 0/1/2）。
          // 其它源（computed 面/多环草图等）走 LineFail → REGISTERED_COMPUTED_CALLEES 的 computed 兜底。
          const baseName = shapeRef(positional[0], 'offset2d-profile');
          const delta = num(positional[1] ?? named.delta, 'offset2d.delta');
          if (!Number.isFinite(delta)) fail('offset2d-delta-invalid');
          const opts = optionsFrom(positional, 2, named);
          const joinType = opts.joinType === undefined ? 'arc' : String(opts.joinType);
          const joinCode = joinType === 'arc' ? 0 : joinType === 'tangent' ? 1 : joinType === 'intersection' ? 2 : -1;
          if (joinCode < 0) fail(`offset2d-joinType-unsupported:${joinType}`);
          const baseNode = nodes.find((n) => n.name === baseName);
          if (!baseNode || baseNode.type !== 'Sketcher::SketchObject' || !singleLoopSketches.has(baseName)) {
            fail(`offset2d-native-requires-single-loop-sketch:${baseNode?.type ?? 'missing'}`);
          }
          const v = singleOut(line);
          const name = allocName(v);
          const props = baseProps(name);
          props.set('Source', fprops.link(baseName));
          props.set('Value', fprops.float(delta, 'App::PropertyFloat'));
          props.set('Mode', fprops.enum(1)); // Pipe：完整闭合偏移环（Skin/Mode=0 只出半环）
          props.set('Join', fprops.enum(joinCode));
          props.set('Fill', fprops.bool(false));
          props.set('Intersection', fprops.bool(false));
          props.set('SelfIntersection', fprops.bool(false));
          attachShapeCache(props, v, name);
          pushNode({ name, type: 'Part::Offset2D', statementId: line.id, fidelity: 'native', props, outputVar: v, brep: cacheBrep(v) });
          break;
        }
        case 'thicken': {
          // 平面草图面（cad.profile / sketchOnPlane(as:'face')）沿法向加厚 == 原生 Part::Extrusion。
          // 非平面草图面（computed 载体等）走 LineFail → REGISTERED_COMPUTED_CALLEES 的 computed 兜底。
          const baseName = shapeRef(positional[0], 'thicken-base');
          const thicknessRaw = positional[1] ?? named.thickness;
          const thickness = num(thicknessRaw, 'thicken.thickness');
          if (!Number.isFinite(thickness) || thickness === 0) fail('thicken-thickness-invalid');
          const baseNode = nodes.find((n) => n.name === baseName);
          if (!baseNode || baseNode.type !== 'Sketcher::SketchObject') {
            fail(`thicken-native-requires-planar-sketch:${baseNode?.type ?? 'missing'}`);
          }
          if (sketchGeoms.get(baseName) === undefined) fail('thicken-sketch-geometry-missing');
          const dir = sketchNormals.get(baseName);
          if (!dir) fail('thicken-sketch-normal-missing');
          const v = singleOut(line);
          emitExtrusionCore(line, v, baseName, {
            length: Math.abs(thickness), dir, reversed: thickness < 0, lengthRev: 0,
          });
          break;
        }
        case 'boolean': {
          if (!Array.isArray(positional[0]) || !Array.isArray(positional[1])) fail('boolean-bad-args');
          const argRefs = (positional[0] as unknown[]).map((x) => shapeRef(x, 'boolean-arg'));
          const toolRefs = (positional[1] as unknown[]).map((x) => shapeRef(x, 'boolean-tool'));
          if (argRefs.length === 0) fail('boolean-no-args');
          if (toolRefs.length === 0) fail('boolean-no-tools');
          const kindRaw = String(positional[2] ?? named.kind ?? '').trim().toLowerCase();
          const kind = kindRaw === 'unite' || kindRaw === 'union' || kindRaw === 'fuse'
            ? 'fuse'
            : kindRaw === 'subtract' || kindRaw === 'cut'
              ? 'cut'
              : kindRaw === 'intersect' || kindRaw === 'common'
                ? 'common'
                : '';
          if (!kind) fail(`boolean-kind-unsupported:${kindRaw}`);
          const v = singleOut(line);
          // 先按需构造多工具聚合节点
          const buildGroup = (refs: string[], label: string): string => {
            if (refs.length === 1) return refs[0]!;
            const groupName = allocName(`${v}_${label}`);
            const gp = baseProps(groupName);
            gp.set('Shapes', fprops.linkList(refs));
            gp.set('Refine', fprops.bool(true));
            pushNode({ name: groupName, type: 'Part::MultiFuse', statementId: line.id, fidelity: 'native', props: gp });
            return groupName;
          };
          if (kind === 'fuse') {
            const all = [...argRefs, ...toolRefs];
            const name = allocName(v);
            const props = baseProps(name);
            props.set('Shapes', fprops.linkList(all));
            props.set('Refine', fprops.bool(true));
            attachShapeCache(props, v, name);
            pushNode({ name, type: 'Part::MultiFuse', statementId: line.id, fidelity: 'native', props, outputVar: v, brep: cacheBrep(v) });
          } else if (kind === 'cut') {
            if (argRefs.length > 1) fail('boolean-multi-args-cut-unsupported');
            const baseRef = argRefs[0]!;
            const toolRef = buildGroup(toolRefs, 'tools');
            const name = allocName(v);
            const props = baseProps(name);
            props.set('Base', fprops.link(baseRef));
            props.set('Tool', fprops.link(toolRef));
            props.set('Refine', fprops.bool(true));
            attachShapeCache(props, v, name);
            pushNode({ name, type: 'Part::Cut', statementId: line.id, fidelity: 'native', props, outputVar: v, brep: cacheBrep(v) });
          } else {
            if (argRefs.length > 1) fail('boolean-multi-args-common-unsupported');
            const baseRef = argRefs[0]!;
            const toolRef = buildGroup(toolRefs, 'tools');
            const name = allocName(v);
            const props = baseProps(name);
            props.set('Base', fprops.link(baseRef));
            props.set('Tool', fprops.link(toolRef));
            attachShapeCache(props, v, name);
            pushNode({ name, type: 'Part::Common', statementId: line.id, fidelity: 'native', props, outputVar: v, brep: cacheBrep(v) });
          }
          break;
        }
        case 'mirrorJoin': {
          const ref = shapeRef(positional[0], 'mirrorJoin-input');
          const opts = optionsFrom(positional, 1, named);
          const normalRaw = opts.normal === undefined ? ([1, 0, 0] as Vec3) : vec3(opts.normal, 'mirrorJoin.normal');
          const nLen = Math.hypot(normalRaw[0], normalRaw[1], normalRaw[2]);
          if (nLen < 1e-15) fail('mirrorJoin-zero-normal');
          const normal: Vec3 = [normalRaw[0] / nLen, normalRaw[1] / nLen, normalRaw[2] / nLen];
          const at = opts.at === undefined ? ([0, 0, 0] as Vec3) : vec3(opts.at, 'mirrorJoin.at');
          const v = singleOut(line);
          const mirrorName = allocName(`${v}_mirror`);
          const mp = baseProps(mirrorName);
          mp.set('Source', fprops.link(ref));
          mp.set('Base', fprops.vector(at));
          mp.set('Normal', fprops.vector(normal));
          pushNode({ name: mirrorName, type: 'Part::Mirroring', statementId: line.id, fidelity: 'native', props: mp });
          const name = allocName(v);
          const props = baseProps(name);
          props.set('Shapes', fprops.linkList([ref, mirrorName]));
          props.set('Refine', fprops.bool(true));
          attachShapeCache(props, v, name);
          pushNode({ name, type: 'Part::MultiFuse', statementId: line.id, fidelity: 'native', props, outputVar: v, brep: cacheBrep(v) });
          entries.push({ statementId: line.id, callee, outputs: line.outputs, disposition: 'composed', objects: [mirrorName, name] });
          continue;
        }
        case 'linearPattern': {
          const ref = shapeRef(positional[0], 'linearPattern-input');
          let dirRaw: unknown = positional[1] ?? named.direction;
          let countRaw: unknown = positional[2] ?? named.count;
          let spacingRaw: unknown = positional[3] ?? named.spacing;
          if (isPlainObject(positional[1])) {
            const o = { ...positional[1], ...named } as Record<string, unknown>;
            dirRaw = o.direction ?? o.dir; countRaw = o.count; spacingRaw = o.spacing;
          }
          const dir = norm(vec3(dirRaw, 'linearPattern.direction'));
          const count = num(countRaw, 'linearPattern.count');
          if (!Number.isInteger(count) || count < 1) fail('pattern-invalid-count');
          const spacing = num(spacingRaw, 'linearPattern.spacing');
          const v = singleOut(line);
          const placements: FcPlacement[] = [];
          for (let k = 0; k < count; k++) {
            const off = k * spacing;
            placements.push({
              px: off * dir[0], py: off * dir[1], pz: off * dir[2], q0: 0, q1: 0, q2: 0, q3: 1,
            });
          }
          emitReplicasFuse(line, v, ref, placements);
          break;
        }
        case 'circularPattern': {
          const ref = shapeRef(positional[0], 'circularPattern-input');
          let axisRaw: unknown = positional[1] ?? named.axis;
          let countRaw: unknown = positional[2] ?? named.count;
          let stepRaw: unknown = positional[3] ?? named.angleStep;
          let centerRaw: unknown = positional[4] ?? named.center;
          if (isPlainObject(positional[1])) {
            const o = { ...positional[1], ...named } as Record<string, unknown>;
            axisRaw = o.axis; countRaw = o.count; stepRaw = o.angleStep ?? o.step; centerRaw = o.center;
          }
          const axis = norm(vec3(axisRaw, 'circularPattern.axis'));
          const count = num(countRaw, 'circularPattern.count');
          if (!Number.isInteger(count) || count < 1) fail('pattern-invalid-count');
          const step = stepRaw === undefined ? (2 * Math.PI) / count : num(stepRaw, 'circularPattern.angleStep');
          if (count > 1 && (!Number.isFinite(step) || step === 0 || Math.abs(step) >= 2 * Math.PI - 1e-12)) fail('pattern-invalid-step');
          const center = centerRaw === undefined ? ([0, 0, 0] as Vec3) : vec3(centerRaw, 'circularPattern.center');
          const v = singleOut(line);
          const placements: FcPlacement[] = [];
          for (let k = 0; k < count; k++) {
            const q = rotateQuatAroundAxis(axis, k * step);
            placements.push(placementFromQuatAtPoint(q, center));
          }
          emitReplicasFuse(line, v, ref, placements);
          break;
        }
        case 'pattern': {
          const ref = shapeRef(positional[0] ?? named.input, 'pattern-input');
          const ruleRaw = positional[1] ?? named.rule;
          if (!isPlainObject(ruleRaw)) fail('pattern-missing-rule');
          const rule = ruleRaw as Record<string, unknown>;
          const optsRaw = positional[2] ?? named.options;
          if (optsRaw !== undefined && !isPlainObject(optsRaw)) fail('pattern-bad-options');
          const opts = (optsRaw ?? {}) as Record<string, unknown>;
          if (opts.as !== undefined && opts.as !== 'fuse') fail(`pattern-as-unsupported:${String(opts.as)}`);
          const declared = rule.mode ?? rule.kind ?? rule.type;
          const mode = declared === undefined && Array.isArray(rule.sites)
            ? 'sites'
            : String(declared ?? '');
          const v = singleOut(line);
          const placements: FcPlacement[] = [];
          const idQ = { q0: 0, q1: 0, q2: 0, q3: 1 };
          if (mode === 'linear') {
            const dir = norm(vec3(rule.dir ?? ([1, 0, 0] as Vec3), 'pattern.linear.dir'));
            const count = num(rule.count, 'pattern.linear.count');
            if (!Number.isInteger(count) || count < 1) fail('pattern-invalid-count');
            const spacing = num(rule.spacing, 'pattern.linear.spacing');
            for (let k = 0; k < count; k++) {
              const off = k * spacing;
              placements.push({ px: off * dir[0], py: off * dir[1], pz: off * dir[2], ...idQ });
            }
          } else if (mode === 'polar') {
            const axis = norm(vec3(rule.axis ?? ([0, 0, 1] as Vec3), 'pattern.polar.axis'));
            const count = num(rule.count, 'pattern.polar.count');
            if (!Number.isInteger(count) || count < 1) fail('pattern-invalid-count');
            const stepRaw = rule.step ?? rule.angleStep;
            const step = stepRaw === undefined ? (2 * Math.PI) / count : num(stepRaw, 'pattern.polar.step');
            if (count > 1 && (!Number.isFinite(step) || step === 0 || Math.abs(step) >= 2 * Math.PI - 1e-12)) fail('pattern-invalid-step');
            const center = rule.center === undefined ? ([0, 0, 0] as Vec3) : vec3(rule.center, 'pattern.polar.center');
            for (let k = 0; k < count; k++) {
              placements.push(placementFromQuatAtPoint(rotateQuatAroundAxis(axis, k * step), center));
            }
          } else if (mode === 'grid') {
            const readAxis = (raw: unknown, fallbackDir: Vec3, what: string) => {
              if (!isPlainObject(raw)) fail(`pattern-grid-bad-${what}`);
              const r = raw as Record<string, unknown>;
              const dir = norm(vec3(r.dir ?? fallbackDir, `pattern.grid.${what}.dir`));
              const count = r.count === undefined ? 1 : num(r.count, `pattern.grid.${what}.count`);
              if (!Number.isInteger(count) || count < 1) fail('pattern-invalid-count');
              const spacing = r.spacing === undefined ? 0 : num(r.spacing, `pattern.grid.${what}.spacing`);
              return { dir, count, spacing };
            };
            const gx = readAxis(rule.x, [1, 0, 0], 'x');
            const gy = readAxis(rule.y, [0, 1, 0], 'y');
            for (let i = 0; i < gx.count; i++) {
              for (let j = 0; j < gy.count; j++) {
                const sx = i * gx.spacing;
                const sy = j * gy.spacing;
                placements.push({
                  px: sx * gx.dir[0] + sy * gy.dir[0],
                  py: sx * gx.dir[1] + sy * gy.dir[1],
                  pz: sx * gx.dir[2] + sy * gy.dir[2],
                  ...idQ,
                });
              }
            }
          } else if (mode === 'sites') {
            if (!Array.isArray(rule.sites) || rule.sites.length === 0) fail('pattern-sites-missing');
            for (let k = 0; k < rule.sites.length; k++) {
              const p = vec3(rule.sites[k], `pattern.sites[${k}]`);
              placements.push({ px: p[0], py: p[1], pz: p[2], ...idQ });
            }
          } else {
            fail(`pattern-mode-unsupported:${mode}`);
          }
          emitReplicasFuse(line, v, ref, placements);
          break;
        }
        case 'gridPattern':
        case 'rectangularPattern': {
          const ref = shapeRef(positional[0] ?? named.input, `${callee}-input`);
          let xDirRaw: unknown; let yDirRaw: unknown;
          let xCountRaw: unknown; let yCountRaw: unknown;
          let xSpacingRaw: unknown; let ySpacingRaw: unknown;
          if (callee === 'gridPattern') {
            xDirRaw = positional[1] ?? named.xDir ?? named.dir1;
            yDirRaw = positional[2] ?? named.yDir ?? named.dir2;
            xCountRaw = positional[3] ?? named.xCount ?? named.countX ?? named.nx;
            yCountRaw = positional[4] ?? named.yCount ?? named.countY ?? named.ny;
            xSpacingRaw = positional[5] ?? named.xSpacing ?? named.spacingX ?? named.sx;
            ySpacingRaw = positional[6] ?? named.ySpacing ?? named.spacingY ?? named.sy;
          } else {
            const opts = optionsFrom(positional, 1, named);
            xDirRaw = opts.xDir ?? opts.dirX;
            yDirRaw = opts.yDir ?? opts.dirY;
            xCountRaw = opts.xCount ?? opts.countX ?? opts.nx;
            yCountRaw = opts.yCount ?? opts.countY ?? opts.ny;
            xSpacingRaw = opts.xSpacing ?? opts.spacingX ?? opts.sx;
            ySpacingRaw = opts.ySpacing ?? opts.spacingY ?? opts.sy;
          }
          const xDir = norm(vec3(xDirRaw ?? ([1, 0, 0] as Vec3), `${callee}.xDir`));
          const yDir = norm(vec3(yDirRaw ?? ([0, 1, 0] as Vec3), `${callee}.yDir`));
          const xCount = xCountRaw === undefined ? 1 : num(xCountRaw, `${callee}.xCount`);
          const yCount = yCountRaw === undefined ? 1 : num(yCountRaw, `${callee}.yCount`);
          if (!Number.isInteger(xCount) || xCount < 1) fail(`${callee}-invalid-xCount`);
          if (!Number.isInteger(yCount) || yCount < 1) fail(`${callee}-invalid-yCount`);
          const xSpacing = xSpacingRaw === undefined ? 0 : num(xSpacingRaw, `${callee}.xSpacing`);
          const ySpacing = ySpacingRaw === undefined ? 0 : num(ySpacingRaw, `${callee}.ySpacing`);
          const v = singleOut(line);
          const placements: FcPlacement[] = [];
          const idQ = { q0: 0, q1: 0, q2: 0, q3: 1 };
          for (let i = 0; i < xCount; i++) {
            for (let j = 0; j < yCount; j++) {
              const sx = i * xSpacing;
              const sy = j * ySpacing;
              placements.push({
                px: sx * xDir[0] + sy * yDir[0],
                py: sx * xDir[1] + sy * yDir[1],
                pz: sx * xDir[2] + sy * yDir[2],
                ...idQ,
              });
            }
          }
          emitReplicasFuse(line, v, ref, placements);
          break;
        }
        case 'clone': {
          // Phase 1：clone → App::Link（composed 结构引用，不复制几何；§3.2）。
          const v = singleOut(line);
          const baseName = shapeRef(positional[0], 'clone-base');
          const name = allocName(v);
          const props = baseProps(name);
          props.set('LinkedObject', fprops.xlink(baseName));
          props.set('LinkTransform', fprops.bool(true));
          props.set('LinkCopyOnChange', fprops.enum(0));
          props.set('Scale', fprops.float(1, 'App::PropertyFloat'));
          pushNode({
            name, type: 'App::Link', statementId: line.id, fidelity: 'native', props, outputVar: v,
            extensions: [{ type: 'App::LinkExtension', name: 'LinkExtension' }],
            notes: ['op-level-composed:clone', `link-source:${baseName}`],
          });
          break;
        }
        case 'copy': {
          // S-A §4.3：独立快照，不链接源对象（不得用 App::Link / Part::Compound 链接源）。
          const v = singleOut(line);
          const brep = cacheBrep(v);
          if (!brep) fail('copy-brep-missing');
          const name = allocName(v);
          const props = baseProps(name);
          props.set('Shape', fprops.partShape(`${name}.Shape.brp`));
          pushNode({
            name, type: 'Part::Feature', statementId: line.id, fidelity: 'computed', props, outputVar: v, brep,
            notes: ['op-level-computed:copy', 'snapshot-no-link', `source-statement:${line.id}`],
          });
          break;
        }
        case 'draft': {
          // Phase 1：单面拔模 → PartDesign::Body 岛（FeatureBase + Part::Plane 中性面 + PartDesign::Draft）composed。
          // 多面/角度数组/复杂 face 选择器/非平行 pull-neutral 走 LineFail → computed 兜底。
          const baseName = shapeRef(positional[0], 'draft-base');
          const baseVar = shapeVar(positional[0], 'draft-base');
          const opts = optionsFrom(positional, 1, named);
          const faceNums = resolveFaceNumbers(line, baseVar, opts.faces, false);
          if (faceNums.length !== 1) fail(`draft-multi-face-unsupported:${faceNums.length}`);
          const faceNum = faceNums[0]!;
          let angleRad: number;
          if (typeof opts.angleRad === 'number') {
            angleRad = num(opts.angleRad, 'draft.angleRad');
          } else if (Array.isArray(opts.angleRad) && opts.angleRad.length === 1) {
            angleRad = num(opts.angleRad[0], 'draft.angleRad[0]');
          } else {
            fail('draft-angle-list-unsupported');
          }
          if (!Number.isFinite(angleRad) || angleRad === 0) fail('draft-angle-invalid');
          const pull = opts.pull === undefined ? ([0, 0, 1] as Vec3) : norm(vec3(opts.pull, 'draft.pull'));
          const neutralRaw = opts.neutral;
          if (neutralRaw !== undefined && !isPlainObject(neutralRaw)) fail('draft-neutral-invalid');
          const neutralObj = (neutralRaw ?? {}) as Record<string, unknown>;
          const neutralPoint = neutralObj.point === undefined ? ([0, 0, 0] as Vec3) : vec3(neutralObj.point, 'draft.neutral.point');
          const neutralNormal = neutralObj.normal === undefined ? pull : norm(vec3(neutralObj.normal, 'draft.neutral.normal'));
          const pnDot = pull[0] * neutralNormal[0] + pull[1] * neutralNormal[1] + pull[2] * neutralNormal[2];
          if (pnDot < 1 - 1e-9) fail('draft-pull-neutral-not-parallel');
          const bbox = liveFactOf(baseVar)?.bbox;
          let planeSize = 2000;
          if (bbox) {
            const diag = Math.hypot(bbox[3] - bbox[0], bbox[4] - bbox[1], bbox[5] - bbox[2]);
            planeSize = Math.max(200, diag * 2 + 20);
          }
          const v = singleOut(line);
          const planeName = allocName(`${v}_neutral`);
          const q = quatFromZTo(neutralNormal);
          const planePlacement: FcPlacement = {
            px: neutralPoint[0], py: neutralPoint[1], pz: neutralPoint[2],
            q0: q[1], q1: q[2], q2: q[3], q3: q[0],
          };
          const planeProps = baseProps(planeName, planePlacement);
          planeProps.set('Length', fprops.length(planeSize));
          planeProps.set('Width', fprops.length(planeSize));
          planeProps.set('Visibility', fprops.bool(false));
          pushNode({ name: planeName, type: 'Part::Plane', statementId: line.id, fidelity: 'native', props: planeProps });
          const bodyName = allocName(`${v}_body`);
          const fbName = allocName(`${v}_base`);
          const fbProps = baseProps(fbName);
          fbProps.set('BaseFeature', fprops.link(baseName));
          fbProps.set('_Body', fprops.hiddenLink(bodyName));
          fbProps.set('Suppressed', fprops.bool(false));
          fbProps.set('Visibility', fprops.bool(false));
          pushNode({ name: fbName, type: 'PartDesign::FeatureBase', statementId: line.id, fidelity: 'native', props: fbProps });
          const draftName = allocName(v);
          const draftProps = baseProps(draftName);
          draftProps.set('Base', fprops.linkSub(fbName, [`Face${faceNum}`]));
          draftProps.set('Angle', fprops.float((angleRad * 180) / Math.PI, 'App::PropertyAngle'));
          draftProps.set('NeutralPlane', fprops.linkSub(planeName, ['Face1']));
          attachShapeCache(draftProps, v, draftName);
          pushNode({
            name: draftName, type: 'PartDesign::Draft', statementId: line.id, fidelity: 'native', props: draftProps,
            outputVar: v, brep: cacheBrep(v),
          });
          const bodyProps = baseProps(bodyName);
          bodyProps.set('AllowCompound', fprops.bool(true));
          bodyProps.set('BaseFeature', fprops.link(baseName));
          bodyProps.set('Group', fprops.linkList([fbName, planeName, draftName]));
          bodyProps.set('Tip', fprops.link(draftName));
          bodyProps.set('Visibility', fprops.bool(true));
          pushNode({ name: bodyName, type: 'PartDesign::Body', statementId: line.id, fidelity: 'native', props: bodyProps });
          entries.push({
            statementId: line.id, callee, outputs: line.outputs, disposition: 'composed',
            objects: [planeName, fbName, draftName, bodyName],
          });
          continue;
        }
        case 'screw': {
          // Phase 1：无螺纹、无头型的螺钉光杆 == 居中 Part::Cylinder（原生参数化）。
          // 带螺纹/头型（Helix+Sweep/复合布尔语义不等价）保持 LineFail → 已登记 computed 兜底。
          const opts = optionsFrom(positional, 0, named);
          const thread = opts.thread === undefined ? 'coarse' : String(opts.thread);
          const head = opts.head === undefined ? 'none' : String(opts.head);
          if (thread !== 'none') fail(`screw-thread-unsupported:${thread}`);
          if (head !== 'none') fail(`screw-head-unsupported:${head}`);
          if (typeof opts.spec !== 'string') fail('screw-spec-required');
          if (opts.system !== undefined || opts.specIdx !== undefined || opts.pitchCustom !== undefined) {
            fail('screw-legacy-params-unsupported');
          }
          const specText = opts.spec.normalize('NFKC').toUpperCase().replace(/(\d),(\d)/g, '$1.$2').trim();
          const specMatch = /^M\s*(\d+(?:\.\d+)?)(?=$|[×X\-\s])/.exec(specText);
          if (!specMatch) fail(`screw-spec-unsupported:${opts.spec}`);
          const diameter = Number(specMatch[1]);
          if (!(diameter > 0)) fail('screw-diameter-invalid');
          const length = num(opts.length, 'screw.length');
          if (!(length > 0)) fail('screw-length-invalid');
          const v = singleOut(line);
          const name = allocName(v);
          const props = baseProps(name, { px: 0, py: 0, pz: -length / 2, q0: 0, q1: 0, q2: 0, q3: 1 });
          props.set('Radius', fprops.length(diameter / 2));
          props.set('Height', fprops.length(length));
          attachShapeCache(props, v, name);
          pushNode({ name, type: 'Part::Cylinder', statementId: line.id, fidelity: 'native', props, outputVar: v, brep: cacheBrep(v) });
          break;
        }
        case 'svgExtrude':
        case 'dxfExtrude': {
          // S-A §4.6：faijs 内核已完整算出几何（螺纹/字体/SVG 轮廓）；FreeCAD 无等价原生对象类型
          // → 已登记的 op 级 computed：Part::Feature 载体 + Shape 缓存 + op 语义 notes。
          const v = singleOut(line);
          const brep = cacheBrep(v);
          if (!brep) fail(`${callee}-brep-missing`);
          const name = allocName(v);
          const props = baseProps(name);
          props.set('Shape', fprops.partShape(`${name}.Shape.brp`));
          pushNode({
            name, type: 'Part::Feature', statementId: line.id, fidelity: 'computed', props, outputVar: v, brep,
            notes: [`op-level-computed:${callee}`, 'op-algorithm:faijs-kernel', 'snapshot-no-link', `source-statement:${line.id}`],
          });
          break;
        }
        case 'importStep':
        case 'import_step':
        case 'load': {
          // Phase 3：faijs JS 侧（occt-wasm）读 STEP；运行时零 FreeCAD、不冻结任意未映射 op。
          const opts = optionsFrom(positional, 0, named);
          const pathRaw = opts.path ?? opts.file;
          const path = typeof pathRaw === 'string' && pathRaw.trim().length > 0 ? pathRaw.trim() : undefined;
          if (!path) fail(`${callee}-path-missing`);
          const v = outVar;
          if (!v) fail(`${callee}-no-output`);
          const brep = cacheBrep(v);
          if (!brep) fail(`import_step-asset-missing:${path}`);
          const name = allocName(v);
          const props = baseProps(name);
          props.set('Shape', fprops.partShape(`${name}.Shape.brp`));
          pushNode({
            name, type: 'Part::Feature', statementId: line.id, fidelity: 'imported', props, outputVar: v, brep,
            notes: [`imported:${callee}`, `asset:${path}`],
          });
          break;
        }
        case 'import_brep': {
          const opts = optionsFrom(positional, 0, named);
          const asset = typeof opts.asset === 'string' && opts.asset.trim().length > 0 ? opts.asset.trim() : undefined;
          if (!asset) fail('import_brep-asset-missing');
          const v = outVar;
          if (!v) fail('import_brep-no-output');
          const brep = cacheBrep(v);
          if (!brep) fail(`import_brep-asset-missing:${asset}`);
          const name = allocName(v);
          const props = baseProps(name);
          props.set('Shape', fprops.partShape(`${name}.Shape.brp`));
          pushNode({
            name, type: 'Part::Feature', statementId: line.id, fidelity: 'imported', props, outputVar: v, brep,
            notes: ['imported:import_brep', `asset:${asset}`],
          });
          break;
        }
        case 'autoHeal': {
          shapeRef(positional[0], 'autoHeal-input');
          const v = singleOut(line);
          const brep = facts.statementShapes?.get(line.id)?.get(`${v}.shape`)?.brep
            ?? facts.shapes.get(`${v}.shape`)?.brep;
          if (!brep) fail('autoHeal-brep-missing');
          const name = allocName(v);
          const props = baseProps(name);
          props.set('Shape', fprops.partShape(`${name}.Shape.brp`));
          pushNode({
            name, type: 'Part::Feature', statementId: line.id, fidelity: 'computed', props, outputVar: v, brep,
            notes: ['op-level-computed:autoHeal', 'op-algorithm:faijs-kernel', 'snapshot-no-link', `source-statement:${line.id}`],
          });
          shapeAliasByExpr.set(`${v}.shape`, { $shape: name, $var: v });
          break;
        }
        case 'childShapes': {
          // W6 阶段 2（2027-01-01）：`cad.childShapes(base)[idx]` 取直接子件。
          // 只接受 frontend.rewriteChildShapesPickLines 合成的行形态：
          // positional = [base var-ref, 整数字面量 index]。结果几何由 faijs 内核
          // rehearsal 以真实运行算出（facts.shapes[out].brep），这里登记为已登记的
          // op 级 computed Part::Feature 快照（FreeCAD 无原生的任意层级 childShapes
          // 对象类型；语义 notes 记录 op-algorithm:faijs-kernel）。
          if (positional.length !== 2 || typeof positional[1] !== 'number'
            || !Number.isInteger(positional[1]) || positional[1] < 0) {
            fail('childShapes-index-unsupported');
          }
          shapeVar(positional[0], 'childShapes-base');
          shapeRef(positional[0], 'childShapes-base');
          const v = singleOut(line);
          const fact = facts.statementShapes?.get(line.id)?.get(v) ?? facts.shapes.get(v);
          const brep = fact?.brep;
          if (!brep) fail(`childShapes-brep-missing:${v}`);
          const name = allocName(v);
          const props = baseProps(name);
          props.set('Shape', fprops.partShape(`${name}.Shape.brp`));
          pushNode({
            name, type: 'Part::Feature', statementId: line.id, fidelity: 'computed', props, outputVar: v, brep,
            notes: [
              'op-level-computed:childShapes', 'op-algorithm:faijs-kernel', 'snapshot-no-link',
              `source-statement:${line.id}`,
            ],
          });
          if (fact) liveFacts.set(v, fact);
          break;
        }
        case 'edges':
        case 'faces':
        case 'vertices': {
          const kind = selectionQueryKind(callee);
          if (!kind) fail(`entity-query-unsupported:${callee}`);
          const baseVar = shapeVar(positional[0], `${callee}-base`);
          shapeRef(positional[0], `${callee}-base`);
          if (positional.length === 1 && Object.keys(named).length === 0) {
            if (line.outputs.length === 0) fail(`entity-selection-no-output:${callee}`);
            for (const v of line.outputs) selectionQueryVars.set(v, { kind, base: baseVar });
            entries.push({ statementId: line.id, callee, outputs: line.outputs, disposition: 'non-modeling', objects: [] });
            continue;
          }
          // faijs 0.57.1: cad.edges(base, '<selector>', { kernel: 'occt' })
          // metadata 抽取器会把末尾对象同时放进 line.args，因此允许 named 仅含 kernel。
          const selector = positional[1];
          const posOpts = positional[2];
          const mergedOpts: Record<string, unknown> = {
            ...(isPlainObject(posOpts) ? posOpts as Record<string, unknown> : {}),
            ...named,
          };
          if (positional.length === 3
            && typeof selector === 'string' && selector.trim().length > 0
            && isPlainObject(posOpts)
            && Object.keys(mergedOpts).length === 1
            && mergedOpts.kernel === 'occt') {
            if (line.outputs.length !== 1) fail(`entity-selection-no-output:${callee}`);
            selectionQueryVars.set(line.outputs[0]!, {
              kind, base: baseVar, selector, selectorStmtId: line.id,
            });
            entries.push({ statementId: line.id, callee, outputs: line.outputs, disposition: 'non-modeling', objects: [] });
            continue;
          }
          fail(`entity-selection-selector-unsupported:${callee}`);
          break;
        }
        case 'edgeRef':
        case 'faceRef':
        case 'topo': {
          // faijs 0.57 移除了旧拓扑 API；旧 to-fcstd 脚本必须迁移到
          // `cad.edges(base).nth(idx0)` / faces / vertices 选择链。
          fail(`legacy-topology-api:${callee}`);
          break;
        }
        case 'edgeN': {
          if (line.namespace !== 'occt') fail(`topology-subshape-namespace-occt-required:cad.${callee}`);
          // faijs 0.57.1 几何子形状构造器（occt.edgeN/faceN/vertexN）；不再是拓扑槽位引用（槽位里显式拒绝）。
          shapeVar(positional[0], 'edgeN-base');
          shapeRef(positional[0], 'edgeN-base');
          const edgeNo = num(positional[1], 'edgeN.edge');
          if (!Number.isInteger(edgeNo) || edgeNo < 1) fail('edgeN-bad-edge');
          const v = singleOut(line);
          legacyGeomVars.set(v, 'edgeN');
          entries.push({ statementId: line.id, callee, outputs: line.outputs, disposition: 'non-modeling', objects: [] });
          continue;
        }
        case 'faceN': {
          if (line.namespace !== 'occt') fail(`topology-subshape-namespace-occt-required:cad.${callee}`);
          shapeVar(positional[0], 'faceN-base');
          shapeRef(positional[0], 'faceN-base');
          const faceNo = num(positional[1], 'faceN.face');
          if (!Number.isInteger(faceNo) || faceNo < 1) fail('faceN-bad-face');
          const v = singleOut(line);
          legacyGeomVars.set(v, 'faceN');
          entries.push({ statementId: line.id, callee, outputs: line.outputs, disposition: 'non-modeling', objects: [] });
          continue;
        }
        case 'vertexN': {
          if (line.namespace !== 'occt') fail(`topology-subshape-namespace-occt-required:cad.${callee}`);
          shapeVar(positional[0], 'vertexN-base');
          shapeRef(positional[0], 'vertexN-base');
          const vNo = num(positional[1], 'vertexN.vertex');
          if (!Number.isInteger(vNo) || vNo < 1) fail('vertexN-bad-vertex');
          const v = singleOut(line);
          legacyGeomVars.set(v, 'vertexN');
          entries.push({ statementId: line.id, callee, outputs: line.outputs, disposition: 'non-modeling', objects: [] });
          continue;
        }
        default:
          fail(MODELING_CALLEES.has(callee) ? `unmapped-op:${callee}` : `unknown-op:${callee}`);
          break;
      }
      const node = nodes[nodes.length - 1]!;
      const created = nodes.slice(nodeStart).map((n) => n.name);
      const objects = created.length > 0 ? created : [node.name];
      let disposition = composedIf(node.fidelity, objects.length);
      // 容器语句 group / assembly（多成员容器）按 §4.7 记 composed，即使只产出一个 Compound 节点。
      if (disposition === 'native' && (callee === 'group' || callee === 'assembly' || callee === 'clone')) disposition = 'composed';
      entries.push({ statementId: line.id, callee, outputs: line.outputs, disposition, objects });
    } catch (e) {
      if (!(e instanceof LineFail)) throw e;
      // 本条语句失败：先丢弃失败前已压入的半成品节点，再按静态登记表判 computed 或 gap。
      nodes.length = nodeStart;
      const brep = outVar ? cacheBrep(outVar) : undefined;
      if (outVar && brep && REGISTERED_COMPUTED_CALLEES.has(callee)) {
        const name = allocName(outVar);
        const props = baseProps(name);
        props.set('Shape', fprops.partShape(`${name}.Shape.brp`));
        pushNode({
          name, type: 'Part::Feature', statementId: line.id, fidelity: 'computed', props, outputVar: outVar, brep,
          notes: [`op-level-computed:${callee}`, 'op-algorithm:faijs-kernel', 'snapshot-no-link', `source-statement:${line.id}`],
        });
        entries.push({ statementId: line.id, callee, outputs: line.outputs, disposition: 'computed', objects: [name], reason: `computed-op:${callee}` });
      } else if (line.outputs.length > 1 && MULTI_OUTPUT_COMPUTED_CALLEES.has(callee)) {
        const pieces = line.outputs.map((v) => ({
          v,
          brep: facts.statementShapes?.get(line.id)?.get(v)?.brep ?? facts.shapes.get(v)?.brep,
        }));
        if (pieces.every((p) => typeof p.brep === 'string' && p.brep.length > 0)) {
          const names: string[] = [];
          for (const piece of pieces) {
            const name = allocName(piece.v);
            const props = baseProps(name);
            props.set('Shape', fprops.partShape(`${name}.Shape.brp`));
            pushNode({
              name, type: 'Part::Feature', statementId: line.id, fidelity: 'computed', props,
              outputVar: piece.v, brep: piece.brep,
              notes: [`op-level-computed:${callee}`, 'op-algorithm:faijs-kernel', 'snapshot-no-link', `source-statement:${line.id}`],
            });
            names.push(name);
          }
          entries.push({ statementId: line.id, callee, outputs: line.outputs, disposition: 'computed', objects: names, reason: `computed-op:${callee}` });
        } else {
          gaps.push({ statementId: line.id, callee, reason: `${callee}-computed-brep-missing` });
          entries.push({ statementId: line.id, callee, outputs: line.outputs, disposition: 'gap', objects: [], reason: `${callee}-computed-brep-missing` });
        }
      } else {
        gaps.push({ statementId: line.id, callee, reason: e.reason });
        entries.push({ statementId: line.id, callee, outputs: line.outputs, disposition: 'gap', objects: [], reason: e.reason });
      }
    }
    } finally {
      const snap = facts.statementShapes?.get(line.id);
      if (snap) for (const [k, f] of snap) liveFacts.set(k, f);
      currentStmtId = undefined;
    }
  }

  // F2：存在表达式绑定时创建 App::VarSet（Params），前置为第一个对象。
  if (pendingBindings.size > 0) {
    const paramsName = allocName('Params');
    const varProps = new Map<string, FcProp>();
    varProps.set('Label', fprops.string(paramsName));
    varProps.set('Visibility', fprops.bool(true));
    for (const name of liftedParamNames) varProps.set(name, fprops.varFloat(frontend.paramValues[name] as number));
    for (const [nodeName, binds] of pendingBindings) {
      const node = nodes.find((n) => n.name === nodeName);
      if (!node) continue;
      const bindings = binds.map((b) => ({
        path: b.path,
        expression: b.template.replaceAll('__PARAMS__', paramsName),
      }));
      node.props.set('ExpressionEngine', fprops.expressionEngine(bindings));
    }
    nodes.unshift({
      name: paramsName, type: 'App::VarSet', statementId: 'varname', fidelity: 'datum', props: varProps,
    });
    entries.unshift({
      statementId: 'varname', callee: 'VarSet', outputs: [], disposition: 'datum', objects: [paramsName],
    });
  }

  // 可见性：未被下游消费的节点（或显式 keep 的输出）可见。
  const consumed = new Set<string>();
  for (const n of nodes) {
    for (const p of n.props.values()) {
      if ((p.tag === 'link' || p.tag === 'xlink') && p.value) consumed.add(p.value);
      if (p.tag === 'linkList') for (const v of p.value) if (v) consumed.add(v);
    }
  }
  for (const n of nodes) {
    const visible = !consumed.has(n.name) || (n.outputVar !== undefined && keepSet.has(n.outputVar));
    n.props.set('Visibility', fprops.bool(visible));
  }

  const ledger: FcLedger = {
    entries,
    gaps,
    visible: nodes.filter((n) => (n.props.get('Visibility') as { value?: boolean } | undefined)?.value === true).map((n) => n.name),
    params: { ...frontend.paramValues },
  };
  const model: FcModel = { nodes, ledger };
  if (gaps.length > 0) {
    const err = new FcGapError(gaps);
    (err as FcGapError & { model?: FcModel }).model = model;
    throw err;
  }
  return model;
}