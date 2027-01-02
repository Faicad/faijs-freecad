/**
 * W12（2027-01-02）：Draft Wire / Draft._Wire 转换期静态计划。
 *
 * 源码依据（FreeCAD `src/Mod/Draft/draftobjects/wire.py` execute）：
 *   - Base/Tool 非空的对象走 sketch 拷贝或 fuse 分支，本计划不做静态推断（保持 L3′）。
 *   - 纯 Points 对象：若首尾点相等则弹出末点并视作闭合；`Closed && len > 2`
 *     时按多边形构造（`MakeFace=true` → 再转面）；否则按相邻点建开放折线 wire。
 *   - Subdivisions / FilletRadius / ChamferSize 非 0 的修饰分支不在本计划内，保持 L3′。
 * 3D 点列（含非零 Z）由 faijs `cad.wire(points, { closed })` 直接投影为 3D 折线，
 * 不再因为 draft-draw 的平面投影门槛退化为 L3′ shape-asset。对象自身 Placement 由
 * codegen M8.3 统一施加（与 W11 Draft BSpline/BezCurve 同口径）。
 */
import type { FcstdDocument, FcstdObject } from './document.js';
import { decodeVectorListBytes, type Vec3 } from './draft-curve.js';

export const DRAFT_WIRE_MODULE = 'draftobjects.wire';
export const DRAFT_WIRE_CLASS = 'Wire';

export type DraftWirePlan =
  | { ok: true; points: Vec3[]; closed: boolean; makeFace: boolean }
  | { ok: false; reason: string };

function proxyAttrs(obj: FcstdObject): Record<string, string> | undefined {
  return obj.properties.get('Proxy')?.children[0]?.attributes;
}

export function isDraftWireProxy(obj: FcstdObject): boolean {
  if (obj.type !== 'Part::Part2DObjectPython') return false;
  const a = proxyAttrs(obj);
  if (!a) return false;
  return (a['module'] === DRAFT_WIRE_MODULE && a['class'] === DRAFT_WIRE_CLASS)
    || (a['module'] === 'Draft' && a['class'] === '_Wire')
    || (a['module'] === DRAFT_WIRE_MODULE && a['class'] === '_Wire');
}

function propScalar(obj: FcstdObject, name: string): string | undefined {
  return obj.properties.get(name)?.children[0]?.attributes?.['value'];
}

function parseBool(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined) return fallback;
  const s = raw.trim().toLowerCase();
  if (s === 'true' || s === '1') return true;
  if (s === 'false' || s === '0') return false;
  return fallback;
}

function linkTarget(obj: FcstdObject, name: string): string {
  const child = obj.properties.get(name)?.children[0];
  const v = child?.attributes?.['value'] ?? child?.attributes?.['name'] ?? '';
  return String(v).trim();
}

function findMember(members: ReadonlyMap<string, Uint8Array>, file: string): Uint8Array | undefined {
  const direct = members.get(file);
  if (direct) return direct;
  for (const [key, bytes] of members) {
    if (key.endsWith(`/${file}`)) return bytes;
  }
  return undefined;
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
  const inline = prop.children;
  if (inline.length === 0) return { ok: false, reason: 'points-empty' };
  const out: Vec3[] = [];
  for (const c of inline) {
    const a = c.attributes;
    if (a?.['x'] === undefined || a?.['y'] === undefined || a?.['z'] === undefined) {
      return { ok: false, reason: 'points-inline-malformed' };
    }
    const p: Vec3 = [Number(a['x']), Number(a['y']), Number(a['z'])];
    if (!p.every(Number.isFinite)) return { ok: false, reason: 'points-inline-malformed' };
    out.push(p);
  }
  return { ok: true, points: out };
}

function sameExact(a: Vec3, b: Vec3): boolean {
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}

function sameDraftVec(a: Vec3, b: Vec3, tol = 1e-7): boolean {
  return Math.abs(a[0] - b[0]) <= tol && Math.abs(a[1] - b[1]) <= tol && Math.abs(a[2] - b[2]) <= tol;
}

function isPlanar(points: Vec3[]): boolean {
  if (points.length <= 3) return true;
  const p0 = points[0]!;
  let normal: Vec3 | undefined;
  for (let i = 1; i < points.length - 1 && !normal; i += 1) {
    const a = points[i]!;
    for (let j = i + 1; j < points.length; j += 1) {
      const b = points[j]!;
      const ux = a[0] - p0[0], uy = a[1] - p0[1], uz = a[2] - p0[2];
      const vx = b[0] - p0[0], vy = b[1] - p0[1], vz = b[2] - p0[2];
      const nx = uy * vz - uz * vy;
      const ny = uz * vx - ux * vz;
      const nz = ux * vy - uy * vx;
      const len = Math.hypot(nx, ny, nz);
      if (len > 1e-12) normal = [nx / len, ny / len, nz / len];
    }
  }
  if (!normal) return true; // all collinear/degenerate; faceFromWire will be gated/failed elsewhere
  let scale = 1;
  for (const p of points) scale = Math.max(scale, Math.abs(p[0]), Math.abs(p[1]), Math.abs(p[2]));
  const tol = 1e-7 * scale;
  for (const p of points) {
    const d = Math.abs((p[0] - p0[0]) * normal[0] + (p[1] - p0[1]) * normal[1] + (p[2] - p0[2]) * normal[2]);
    if (d > tol) return false;
  }
  return true;
}

export function analyzeDraftWire(
  obj: FcstdObject,
  members: ReadonlyMap<string, Uint8Array>,
): DraftWirePlan {
  if (!isDraftWireProxy(obj)) return { ok: false, reason: 'proxy-unrecognized' };
  if (linkTarget(obj, 'Base').length > 0) return { ok: false, reason: 'base-unsupported' };
  if (linkTarget(obj, 'Tool').length > 0) return { ok: false, reason: 'tool-unsupported' };
  const subdivisionsRaw = propScalar(obj, 'Subdivisions');
  if (subdivisionsRaw !== undefined && Number(subdivisionsRaw) !== 0) {
    return { ok: false, reason: `subdivisions-unsupported:${subdivisionsRaw}` };
  }
  const filletRaw = propScalar(obj, 'FilletRadius');
  if (filletRaw !== undefined && Number(filletRaw) !== 0) {
    return { ok: false, reason: `fillet-unsupported:${filletRaw}` };
  }
  const chamferRaw = propScalar(obj, 'ChamferSize');
  if (chamferRaw !== undefined && Number(chamferRaw) !== 0) {
    return { ok: false, reason: `chamfer-unsupported:${chamferRaw}` };
  }

  const ptsRes = readPoints(obj, members);
  if (!ptsRes.ok) return ptsRes;
  const pts = ptsRes.points.map((p) => [p[0], p[1], p[2]] as Vec3);
  if (pts.length < 2) return { ok: false, reason: `points-too-few:${pts.length}` };

  let closed = parseBool(propScalar(obj, 'Closed'), false);
  const makeFace = parseBool(propScalar(obj, 'MakeFace'), true);
  if (sameExact(pts[0]!, pts[pts.length - 1]!)) {
    closed = true;
    pts.pop();
  }
  if (closed && pts.length > 2) {
    if (makeFace && !isPlanar(pts)) return { ok: false, reason: 'nonplanar-makeface-unsupported' };
    return { ok: true, points: pts, closed: true, makeFace };
  }
  // 开放折线：与 FreeCAD execute 一致，跳过与上一个已接受点等价的重复点。
  const wirePts: Vec3[] = [pts[0]!];
  let lp = pts[0]!;
  for (const p of pts.slice(1)) {
    if (!sameDraftVec(lp, p)) {
      wirePts.push(p);
      lp = p;
    }
  }
  if (wirePts.length < 2) return { ok: false, reason: 'points-degenerate' };
  return { ok: true, points: wirePts, closed: false, makeFace: false };
}

export function computeDraftWirePlans(
  doc: FcstdDocument,
  members: ReadonlyMap<string, Uint8Array>,
): Map<string, DraftWirePlan> {
  const out = new Map<string, DraftWirePlan>();
  for (const obj of doc.objects) {
    if (!isDraftWireProxy(obj)) continue;
    out.set(obj.name, analyzeDraftWire(obj, members));
  }
  return out;
}
