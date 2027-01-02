/**
 * W11（2027-01-02）：Draft BSpline / BezCurve 转换期静态计划。
 *
 * 源码依据（FreeCAD `src/Mod/Draft/draftobjects/bspline.py` / `bezcurve.py`）：
 *   - BSpline.execute：`Closed=false`、`Parameterization=1.0` 时直接调用
 *     `Part.BSplineCurve.interpolate(Points, PeriodicFlag=False)`，得到一条
 *     经过 Points 的非周期 B 样条边；本计划逐点读取保存态 `Points`（VectorList）
 *     与 `Parameterization`，仅在 1.0 时规划 `cad.interpolateCurve(points, {periodic:false})`。
 *   - BezCurve.execute：开放曲线按 Degree 分段构造 Bezier 段；本计划只接受单段
 *     开放 Bezier（`len(Points) - 1 === Degree`、`len(Points) >= 2`），保存态
 *     对应非有理夹持 NURBS：knots=[0,1]、multiplicities=[degree+1,degree+1]，
 *     发射 `cad.nurbsCurve(...)` 后再 `cad.wireFromEdges([curve])` 得到与源相同的
 *     wire 拓扑（源头 shape 为 1 wire）。
 *
 * 静态边界：Proxy 精确匹配；Closed=true、BSpline Parameterization != 1.0、
 * BezCurve 多段/非整数次数、Points 缺失或字节长度不符一律计划失败，对象保持既有
 * L3′ shape-asset，不做运行期尝试。
 */
import type { FcstdDocument, FcstdObject } from './document.js';

export const DRAFT_BSPLINE_MODULE = 'draftobjects.bspline';
export const DRAFT_BSPLINE_CLASS = 'BSpline';
export const DRAFT_BEZCURVE_MODULE = 'draftobjects.bezcurve';
export const DRAFT_BEZCURVE_CLASS = 'BezCurve';

export type Vec3 = [number, number, number];

export type DraftCurvePlan =
  | { ok: true; kind: 'bspline'; points: Vec3[] }
  | { ok: true; kind: 'bezcurve'; points: Vec3[]; degree: number }
  | { ok: false; reason: string };

export function isDraftBsplineProxy(obj: FcstdObject): boolean {
  if (obj.type !== 'Part::Part2DObjectPython') return false;
  const attrs = obj.properties.get('Proxy')?.children[0]?.attributes;
  return attrs?.['module'] === DRAFT_BSPLINE_MODULE && attrs?.['class'] === DRAFT_BSPLINE_CLASS;
}

export function isDraftBezCurveProxy(obj: FcstdObject): boolean {
  if (obj.type !== 'Part::Part2DObjectPython') return false;
  const attrs = obj.properties.get('Proxy')?.children[0]?.attributes;
  return attrs?.['module'] === DRAFT_BEZCURVE_MODULE && attrs?.['class'] === DRAFT_BEZCURVE_CLASS;
}

export function isDraftCurveProxy(obj: FcstdObject): boolean {
  return isDraftBsplineProxy(obj) || isDraftBezCurveProxy(obj);
}

function propScalar(obj: FcstdObject, name: string): string | undefined {
  return obj.properties.get(name)?.children[0]?.attributes?.['value'];
}

function parseBool(raw: string | undefined): boolean | undefined {
  if (raw === undefined) return undefined;
  const s = raw.trim().toLowerCase();
  if (s === 'true' || s === '1') return true;
  if (s === 'false' || s === '0') return false;
  return undefined;
}

function finiteVec3(x: number, y: number, z: number): Vec3 | undefined {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return undefined;
  return [x, y, z];
}

function findMember(members: ReadonlyMap<string, Uint8Array>, file: string): Uint8Array | undefined {
  const direct = members.get(file);
  if (direct) return direct;
  for (const [key, bytes] of members) {
    if (key.endsWith(`/${file}`)) return bytes;
  }
  return undefined;
}

/** 读取 FreeCAD PropertyVectorList：成员文件为 int32 小端计数 + count * 3 float64。 */
export function decodeVectorListBytes(bytes: Uint8Array): Vec3[] | undefined {
  if (bytes.byteLength < 4) return undefined;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = dv.getInt32(0, true);
  if (count < 0) return undefined;
  if (bytes.byteLength !== 4 + count * 24) return undefined;
  const out: Vec3[] = [];
  for (let i = 0; i < count; i += 1) {
    const off = 4 + i * 24;
    const p = finiteVec3(
      dv.getFloat64(off, true),
      dv.getFloat64(off + 8, true),
      dv.getFloat64(off + 16, true),
    );
    if (!p) return undefined;
    out.push(p);
  }
  return out;
}

function readPoints(obj: FcstdObject, members: ReadonlyMap<string, Uint8Array>): { ok: true; points: Vec3[] } | { ok: false; reason: string } {
  const prop = obj.properties.get('Points');
  const child = prop?.children[0];
  if (!prop || !child) return { ok: false, reason: 'points-missing' };
  const file = child.attributes?.['file'];
  if (typeof file === 'string' && file.length > 0) {
    const bytes = findMember(members, file);
    if (!bytes) return { ok: false, reason: `points-member-missing:${file}` };
    const decoded = decodeVectorListBytes(bytes);
    if (!decoded) return { ok: false, reason: 'points-malformed' };
    return { ok: true, points: decoded };
  }
  // 兼容内联 <Vector x= y= z= .../> 形式（无 file 属性）。
  const inline = prop.children;
  if (inline.length === 0) return { ok: false, reason: 'points-empty' };
  const out: Vec3[] = [];
  for (const c of inline) {
    const a = c.attributes;
    if (a?.['x'] === undefined || a?.['y'] === undefined || a?.['z'] === undefined) {
      return { ok: false, reason: 'points-inline-malformed' };
    }
    const p = finiteVec3(Number(a['x']), Number(a['y']), Number(a['z']));
    if (!p) return { ok: false, reason: 'points-inline-malformed' };
    out.push(p);
  }
  return { ok: true, points: out };
}

export function analyzeDraftCurve(
  obj: FcstdObject,
  members: ReadonlyMap<string, Uint8Array>,
): DraftCurvePlan {
  const isBspline = isDraftBsplineProxy(obj);
  const isBez = isDraftBezCurveProxy(obj);
  if (!isBspline && !isBez) return { ok: false, reason: 'proxy-unrecognized' };

  const closed = parseBool(propScalar(obj, 'Closed')) ?? false;
  if (closed) return { ok: false, reason: 'closed-unsupported' };

  if (isBspline) {
    const paramRaw = propScalar(obj, 'Parameterization');
    if (paramRaw === undefined) return { ok: false, reason: 'parameterization-missing' };
    const parameterization = Number(paramRaw);
    if (!Number.isFinite(parameterization) || parameterization !== 1.0) {
      return { ok: false, reason: `parameterization-unsupported:${paramRaw}` };
    }
  }

  const pts = readPoints(obj, members);
  if (!pts.ok) return pts;
  if (pts.points.length < 2) return { ok: false, reason: `points-too-few:${pts.points.length}` };

  if (isBspline) {
    return { ok: true, kind: 'bspline', points: pts.points };
  }

  const degreeRaw = propScalar(obj, 'Degree');
  if (degreeRaw === undefined) return { ok: false, reason: 'degree-missing' };
  const degree = Number(degreeRaw);
  if (!Number.isInteger(degree) || degree < 1) return { ok: false, reason: `degree-invalid:${degreeRaw}` };
  if (pts.points.length - 1 !== degree) {
    return { ok: false, reason: `multisegment-unsupported:points=${pts.points.length},degree=${degree}` };
  }
  return { ok: true, kind: 'bezcurve', points: pts.points, degree };
}

/** 为文档内全部 Draft BSpline / BezCurve 生成计划；每对象独立失败、互不影响。 */
export function computeDraftCurvePlans(
  doc: FcstdDocument,
  members: ReadonlyMap<string, Uint8Array>,
): Map<string, DraftCurvePlan> {
  const out = new Map<string, DraftCurvePlan>();
  for (const obj of doc.objects) {
    if (!isDraftCurveProxy(obj)) continue;
    out.set(obj.name, analyzeDraftCurve(obj, members));
  }
  return out;
}
