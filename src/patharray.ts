/**
 * W8（2027-01-02）：Draft PathArray 转换期静态计划。
 *
 * 源码依据（FreeCAD `src/Mod/Draft/draftobjects/patharray.py` +
 * `draftlink.py::buildShape`）：
 *   - execute() 取 PathObject 的路径线（PathSubelements 非空时取指定 Edge，
 *     否则取 Shape.Wires[0]）；Align=false 时副本旋转恒为 Base.Shape.Placement.Rotation
 *     （ReversePath 时取逆）；
 *   - placements_on_path() 在 PathObject 上按弧长等分（Fixed count）取点：
 *     totalDist = pathLength - startOffset - endOffset，闭合路径 segCount=count，
 *     否则 segCount=count-1；第 i 个副本 RefPt = path.valueAt(param(offset))；
 *     placement.Rotation = base_rotation（或逆），
 *     placement.Base = RefPt + placement.Rotation.multVec(ExtraTranslation)；
 *   - buildShape() 先把 Base.Shape 的 Placement 逆变换掉（回局部几何），再对每个
 *     placement 做 transform，最后 makeCompound（Fuse=false）或 multiFuse +
 *     removeSplitter（Fuse=true）。保存态 Shape.brp 已带对象自身 Placement，
 *     由 codegen M8.3 在发射的 compound 上再次统一施加，因此本计划只产出相对
 *     baseVar（= Base.Placement · 局部几何）的刚体副本变换 pla_i ∘ inv(basePl)。
 *
 * 语料事实（45 产品的 177 个目标代理中 35 个 PathArray，分布于 library2/001、
 * library2/008、qq/41、qq/Klle造型原型设计、qq/钻石面案例）：全部 Align=false、
 * Fuse=false、固定数量等分；路径全部是单 edge 的 line / circle（含部分圆弧），
 * 起始/结束偏移与 ExtraTranslation 可能非零。其它曲线类型、Align=true、Fuse=true、
 * 多 edge 路径一律静态拒绝（对象保持既有 L3′ shape-asset 冻结，不做运行期尝试）。
 */
import type { FcstdDocument, FcstdObject } from './document.js';
import { shapeBrpFile } from './external-geo.js';
import { applyPlacement, composePlacement, invertPlacement, type Placement } from './placement.js';

export const PATHARRAY_MODULE = 'draftobjects.patharray';

export interface PathArrayPlanKernel {
  fromBREP(text: string): number;
  getShapeType(shape: number): string;
  getSubShapes(shape: number, type: string): number[];
  curveType(edge: number): string;
  curveParameters(edge: number): { first: number; last: number };
  curvePointAtParam(edge: number, param: number): { x: number; y: number; z: number };
  curveLength(edge: number): number;
  curveIsClosed(edge: number): boolean;
  vertexPosition(vertex: number): { x: number; y: number; z: number };
  release(shape: number): void;
}

/** 相对 baseVar 的刚体副本变换（直接供 cad.place 使用）。 */
export interface PathArrayCopy {
  rotation: [number, number, number, number];
  position: [number, number, number];
}

export type PathArrayPlan =
  | { ok: true; copies: PathArrayCopy[] }
  | { ok: false; reason: string };

export function isPathArrayProxy(obj: FcstdObject): boolean {
  const attrs = obj.properties.get('Proxy')?.children[0]?.attributes;
  return attrs?.['module'] === PATHARRAY_MODULE && attrs?.['class'] === 'PathArray';
}

function propRaw(obj: FcstdObject, name: string): string | undefined {
  return obj.properties.get(name)?.children[0]?.attributes['value'];
}

function propNum(obj: FcstdObject, name: string): number | undefined {
  const raw = propRaw(obj, name);
  if (raw === undefined || raw === '') return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

function propBool(obj: FcstdObject, name: string): boolean | undefined {
  const raw = propRaw(obj, name);
  if (raw === undefined) return undefined;
  return raw === 'true' || raw === '1' || raw === 'True';
}

function propLink(obj: FcstdObject, name: string): string | undefined {
  const v = propRaw(obj, name);
  return v && v.length > 0 ? v : undefined;
}

function propVec3(obj: FcstdObject, name: string): [number, number, number] {
  const attrs = obj.properties.get(name)?.children[0]?.attributes;
  if (!attrs) return [0, 0, 0];
  const x = Number(attrs['valueX'] ?? NaN);
  const y = Number(attrs['valueY'] ?? NaN);
  const z = Number(attrs['valueZ'] ?? NaN);
  if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) return [x, y, z];
  const raw = attrs['value'];
  if (typeof raw === 'string') {
    const parts = raw.trim().split(/\s+/).map(Number);
    if (parts.length === 3 && parts.every(Number.isFinite)) return [parts[0]!, parts[1]!, parts[2]!];
  }
  return [0, 0, 0];
}

interface PathEdgeModel {
  handle: number;
  length: number;
  first: number;
  last: number;
  type: string;
  flipped: boolean;
  pFirst: [number, number, number];
  closed: boolean;
}

function vec(v: { x: number; y: number; z: number }): [number, number, number] {
  return [v.x, v.y, v.z];
}

function dist3(a: readonly number[], b: readonly number[]): number {
  return Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);
}

/** FreeCAD get_parameter_from_v0 + edge.valueAt：offset = 从 edge.Vertexes[0] 起的弧长。 */
function pointOnEdge(edge: PathEdgeModel, offset: number, kernel: PathArrayPlanKernel): [number, number, number] | string {
  const target = edge.flipped ? edge.length - offset : offset;
  const frac = edge.length > 0 ? Math.min(1, Math.max(0, target / edge.length)) : 0;
  let param: number;
  if (edge.type === 'line' || edge.type === 'circle') {
    // line 参数线性、circle 参数为角度（等弧长），参数与弧长成正比。
    param = edge.first + frac * (edge.last - edge.first);
  } else {
    return `unsupported-path-curve-type:${edge.type}`;
  }
  return vec(kernel.curvePointAtParam(edge.handle, param));
}

function planOne(
  obj: FcstdObject,
  byName: ReadonlyMap<string, FcstdObject>,
  members: ReadonlyMap<string, Uint8Array>,
  kernel: PathArrayPlanKernel,
  basePlacementOf: (name: string) => Placement | undefined,
): PathArrayPlan {
  if (propBool(obj, 'Align') === true) return { ok: false, reason: 'align-unsupported' };
  if (propBool(obj, 'Fuse') === true) return { ok: false, reason: 'fuse-unsupported' };
  const rawSpacing = propRaw(obj, 'SpacingMode');
  if (rawSpacing !== undefined && rawSpacing !== '' && rawSpacing !== '0' && rawSpacing !== 'Fixed count') {
    return { ok: false, reason: `spacing-mode-unsupported:${rawSpacing}` };
  }
  if (propBool(obj, 'UseSpacingPattern') === true) return { ok: false, reason: 'spacing-pattern-unsupported' };
  const baseName = propLink(obj, 'Base');
  if (!baseName) return { ok: false, reason: 'missing-base' };
  const baseObj = byName.get(baseName);
  if (!baseObj) return { ok: false, reason: `base-object-missing:${baseName}` };
  const basePl = basePlacementOf(baseName);
  if (!basePl) return { ok: false, reason: `base-placement-missing:${baseName}` };
  const pathName = propLink(obj, 'PathObject');
  if (!pathName) return { ok: false, reason: 'missing-path-object' };
  const pathObj = byName.get(pathName);
  if (!pathObj) return { ok: false, reason: `path-object-missing:${pathName}` };
  const pathFile = shapeBrpFile(pathObj);
  if (!pathFile) return { ok: false, reason: `path-shape-file-missing:${pathName}` };
  const pathBytes = members.get(pathFile);
  if (!pathBytes || pathBytes.length === 0) return { ok: false, reason: `path-shape-missing:${pathName}` };

  // PathSubelements：语料里为单个 "EdgeN"（可带 obj 前缀），多 edge 路径不在本计划内。
  const subEntries = (obj.properties.get('PathSubelements')?.children[0]?.children ?? [])
    .map((c) => ({ obj: c.attributes['obj'], sub: c.attributes['sub'] }))
    .filter((s) => typeof s.sub === 'string' && s.sub.length > 0);
  const selectedEdgeIdx: number[] = [];
  for (const s of subEntries) {
    if (s.obj && s.obj !== pathName) return { ok: false, reason: `path-subelement-foreign-obj:${s.obj}` };
    const names = [...s.sub!.matchAll(/Edge(\d+)/g)].map((m) => Number(m[1]) - 1);
    if (names.length === 0) return { ok: false, reason: `path-subelement-unparsed:${s.sub}` };
    selectedEdgeIdx.push(...names);
  }
  if (selectedEdgeIdx.length > 1) return { ok: false, reason: 'multi-edge-path-unsupported' };

  let pathHandle: number;
  try {
    pathHandle = kernel.fromBREP(new TextDecoder().decode(pathBytes));
  } catch (e) {
    return { ok: false, reason: `path-brep-load-failed:${e instanceof Error ? e.message : String(e)}` };
  }
  try {
    let edgeHandle: number | undefined;
    if (selectedEdgeIdx.length === 1) {
      const allEdges = kernel.getSubShapes(pathHandle, 'edge');
      edgeHandle = allEdges[selectedEdgeIdx[0]!];
    } else {
      const wires = kernel.getSubShapes(pathHandle, 'wire');
      const container = wires[0] ?? pathHandle;
      const edges = kernel.getSubShapes(container, 'edge');
      if (edges.length === 1) edgeHandle = edges[0];
    }
    if (edgeHandle === undefined) return { ok: false, reason: 'path-edge-not-found' };
    const type = kernel.curveType(edgeHandle);
    const cp = kernel.curveParameters(edgeHandle);
    const length = kernel.curveLength(edgeHandle);
    if (!(length > 0)) return { ok: false, reason: 'path-zero-length' };
    const pFirst = vec(kernel.curvePointAtParam(edgeHandle, cp.first));
    const verts = kernel.getSubShapes(edgeHandle, 'vertex');
    if (verts.length === 0) return { ok: false, reason: 'path-edge-without-vertex' };
    const v0 = vec(kernel.vertexPosition(verts[0]!));
    const flipped = dist3(v0, pFirst) > 1e-7;
    const closed = kernel.curveIsClosed(edgeHandle) === true;
    const edge: PathEdgeModel = { handle: edgeHandle, length, first: cp.first, last: cp.last, type, flipped, pFirst, closed };

    let count = Math.round(propNum(obj, 'Count') ?? 1);
    count = Math.max(count, 1);
    let startOffset = propNum(obj, 'StartOffset') ?? 0;
    let endOffset = propNum(obj, 'EndOffset') ?? 0;
    const reversePath = propBool(obj, 'ReversePath') === true;
    const extra = propVec3(obj, 'ExtraTranslation');
    const totalLen = edge.length;
    const minLength = -1e-12;
    if (startOffset > totalLen - minLength) startOffset = 0;
    if (endOffset > totalLen - startOffset - minLength) endOffset = 0;
    const totalDist = totalLen - startOffset - endOffset;
    const isClosedPath = closed && !(startOffset || endOffset);
    const segCount = Math.max(1, isClosedPath ? count : count - 1);
    const step = totalDist / segCount;

    const qBase: [number, number, number, number] = [basePl.q[0], basePl.q[1], basePl.q[2], basePl.q[3]];
    const baseInv = invertPlacement(basePl);
    const copies: PathArrayCopy[] = [];
    let travel = startOffset;
    for (let i = 0; i < count; i++) {
      let offset: number;
      if (travel <= edge.length) {
        const remains = edge.length - travel;
        offset = reversePath ? remains : edge.length - remains;
      } else {
        offset = reversePath ? 0 : edge.length;
      }
      const refPt = pointOnEdge(edge, offset, kernel);
      if (typeof refPt === 'string') return { ok: false, reason: refPt };
      const rot = reversePath
        ? ([qBase[0] * -1, qBase[1] * -1, qBase[2] * -1, qBase[3]] as [number, number, number, number])
        : qBase;
      // placement.Rotation.multVec(ExtraTranslation)
      const shifted = applyPlacement({ p: [0, 0, 0], q: rot }, extra);
      const pla: Placement = {
        p: [refPt[0] + shifted[0], refPt[1] + shifted[1], refPt[2] + shifted[2]],
        q: rot,
      };
      const rel = composePlacement(pla, baseInv);
      copies.push({ rotation: rel.q, position: rel.p });
      travel += step;
    }
    return { ok: true, copies };
  } finally {
    try { kernel.release(pathHandle); } catch { /* release best-effort */ }
  }
}

export function computePathArrayPlans(
  doc: FcstdDocument,
  members: ReadonlyMap<string, Uint8Array>,
  kernel: PathArrayPlanKernel,
  basePlacementOf: (name: string) => Placement | undefined,
): Map<string, PathArrayPlan> {
  const out = new Map<string, PathArrayPlan>();
  const byName = new Map(doc.objects.map((o) => [o.name, o]));
  for (const obj of doc.objects) {
    if (!isPathArrayProxy(obj)) continue;
    out.set(obj.name, planOne(obj, byName, members, kernel, basePlacementOf));
  }
  return out;
}
