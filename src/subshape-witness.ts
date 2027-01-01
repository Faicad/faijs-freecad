/**
 * S1b — conversion-time ordinal subshape signature witnesses.
 *
 * A parametric L1/L2 target (`Pad`, `Fuse`, …) may be referenced with
 * `cad.edgeN/faceN/vertexN(targetVar, N)` only when the emitted candidate's
 * subshape enumeration is statically proven identical to the source object's
 * saved `.brp` enumeration. This module extracts deterministic signatures for
 * every subshape and compares the full ordinal sequence. Any mismatch, missing
 * signature, or kernel error fails closed (`ok: false`) so callers fall back to
 * a frozen import.
 */

export type SubshapeType = 'edge' | 'face' | 'vertex';

export interface WitnessVec3 {
  x: number;
  y: number;
  z: number;
}

export interface SubshapeWitnessKernel {
  fromBREP(brp: string): unknown;
  getSubShapes(shape: unknown, type: SubshapeType): unknown[];
  vertexPosition(v: unknown): WitnessVec3;
  curveType(edge: unknown): string;
  curvePointAtParam(edge: unknown, param: number): WitnessVec3;
  curveParameters(edge: unknown): { first: number; last: number };
  curveLength(edge: unknown): number;
  surfaceType(face: unknown): string;
  getSurfaceArea(face: unknown): number;
  /** BrepEngineApi adapter naming. */
  surfaceCenterOfMass?(face: unknown): WitnessVec3;
  /** Raw occt-wasm L1 kernel naming (`getSurfaceCenterOfMass`). */
  getSurfaceCenterOfMass?(face: unknown): WitnessVec3;
  /** W3-3：周期面接缝边识别所需的拓扑身份查询（可选；缺省保持严格签名比对）。 */
  isSame?(a: unknown, b: unknown): boolean;
  hashCode?(h: unknown, bound: number): number;
}

export interface SubshapeSignature {
  type: SubshapeType;
  geometry: string;
  measure: number;
  points: [number, number, number][];
}

export interface OrdinalSequenceWitness {
  ok: true;
  /** W5：'ordinal-sequence' = 全序列逐位相等；'set-identity' = 几何签名双射。 */
  mode?: 'ordinal-sequence' | 'set-identity';
  /** W5：源 1-based 序号 → 候选 1-based 序号（仅 set-identity 给出；缺省视为恒等）。 */
  ordinalMap?: Partial<Record<SubshapeType, number[]>>;
  counts: Record<SubshapeType, number>;
  /** Ordinal (1-based) → signature token, kept for audit/debug. */
  tokens: Record<SubshapeType, string[]>;
}

export interface OrdinalSequenceWitnessFailure {
  ok: false;
  reason: string;
}

export type OrdinalSequenceWitnessResult = OrdinalSequenceWitness | OrdinalSequenceWitnessFailure;

function vecToTuple(v: WitnessVec3): [number, number, number] {
  return [v.x, v.y, v.z];
}

function roundCoord(n: number): number {
  return Number(n.toFixed(9));
}

/** Extract placement-preserving signatures for every subshape of `shape`. */
export function extractSubshapeSignatures(
  kernel: SubshapeWitnessKernel,
  shape: unknown,
): Record<SubshapeType, SubshapeSignature[]> | { error: string } {
  try {
    const edgeShapes = kernel.getSubShapes(shape, 'edge');
    const edgeSig: SubshapeSignature[] = [];
    for (const edge of edgeShapes) {
      const type = String(kernel.curveType(edge));
      const { first, last } = kernel.curveParameters(edge);
      const span = last - first;
      const mid = first + span / 2;
      const pFirst = vecToTuple(kernel.curvePointAtParam(edge, first));
      const pLast = vecToTuple(kernel.curvePointAtParam(edge, last));
      // W3-3：闭合曲线的参数起点可能随周期面 seam 旋转；采样 3 个唯一等分点
      // （非 首/中/尾，其中首=尾只给两个唯一点），供圆几何不变量比对重建圆心。
      const closed = span > 0 && Math.hypot(pFirst[0] - pLast[0], pFirst[1] - pLast[1], pFirst[2] - pLast[2]) <= 1e-6;
      const points = closed
        ? [
            pFirst,
            vecToTuple(kernel.curvePointAtParam(edge, first + span / 3)),
            vecToTuple(kernel.curvePointAtParam(edge, first + (2 * span) / 3)),
          ]
        : [
            pFirst,
            vecToTuple(kernel.curvePointAtParam(edge, mid)),
            pLast,
          ];
      edgeSig.push({
        type: 'edge',
        geometry: type,
        measure: Number(kernel.curveLength(edge)),
        points,
      });
    }
    const faceShapes = kernel.getSubShapes(shape, 'face');
    const faceSig: SubshapeSignature[] = [];
    if (faceShapes.length > 0) {
      // BrepEngineApi 适配层用 surfaceCenterOfMass；convert.ts 直连的 occt-wasm
      // L1 kernel 方法名是 getSurfaceCenterOfMass。两者缺一即无面签名证据（保守失败）。
      const comFn = kernel.surfaceCenterOfMass
        ? (f: unknown) => kernel.surfaceCenterOfMass!(f)
        : kernel.getSurfaceCenterOfMass
          ? (f: unknown) => kernel.getSurfaceCenterOfMass!(f)
          : undefined;
      if (!comFn) return { error: 'kernel has no surface center-of-mass method' };
      for (const face of faceShapes) {
        faceSig.push({
          type: 'face',
          geometry: String(kernel.surfaceType(face)),
          measure: Number(kernel.getSurfaceArea(face)),
          points: [vecToTuple(comFn(face))],
        });
      }
    }
    const vertexShapes = kernel.getSubShapes(shape, 'vertex');
    const vertexSig: SubshapeSignature[] = [];
    for (const v of vertexShapes) {
      vertexSig.push({
        type: 'vertex',
        geometry: 'vertex',
        measure: 0,
        points: [vecToTuple(kernel.vertexPosition(v))],
      });
    }
    return { edge: edgeSig, face: faceSig, vertex: vertexSig };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

function tokenizeSignature(sig: SubshapeSignature): string {
  // 3 decimal places of absolute measure plus 7 decimals of point coordinates
  // is stable across identical rigid transforms while still distinguishing
  // same-ordinal drift (fuse/remap history changes move or measure subshapes).
  return [
    sig.type,
    sig.geometry,
    roundCoord(sig.measure).toFixed(6),
    ...sig.points.flatMap((p) => p.map((n) => roundCoord(n).toFixed(7))),
  ].join('|');
}

/**
 * Compare ordinal signatures produced from source+placement math against the
 * actual kernel-transformed shape. Fail closed on any count/order/value delta.
 */
export function compareSubshapeSignatures(
  expected: Record<SubshapeType, SubshapeSignature[]>,
  actual: Record<SubshapeType, SubshapeSignature[]>,
  tolerance = 1e-6,
): { ok: true } | { ok: false; reason: string } {
  for (const type of ['edge', 'face', 'vertex'] as const) {
    const e = expected[type];
    const a = actual[type];
    if (e.length !== a.length) {
      return { ok: false, reason: `${type} count ${e.length} != ${a.length}` };
    }
    for (let i = 0; i < e.length; i++) {
      const se = e[i]!;
      const sa = a[i]!;
      if (se.geometry !== sa.geometry) {
        return { ok: false, reason: `${type}${i + 1} geometry ${se.geometry} != ${sa.geometry}` };
      }
      if (Math.abs(se.measure - sa.measure) > tolerance * Math.max(1, Math.abs(se.measure))) {
        return { ok: false, reason: `${type}${i + 1} measure ${se.measure} != ${sa.measure}` };
      }
      if (se.points.length !== sa.points.length) {
        return { ok: false, reason: `${type}${i + 1} point count differs` };
      }
      for (let k = 0; k < se.points.length; k++) {
        for (let c = 0; c < 3; c++) {
          if (Math.abs(se.points[k]![c]! - sa.points[k]![c]!) > tolerance) {
            return {
              ok: false,
              reason: `${type}${i + 1} point[${k}][${c}] ${se.points[k]![c]} != ${sa.points[k]![c]}`,
            };
          }
        }
      }
    }
  }
  return { ok: true };
}

interface OrdinalSeamInfo {
  /** 边序号 → 只邻接一个面（周期面 seam 边）。 */
  edgeSingleFace: boolean[];
  /** 顶点序号 → 位于某条 seam 边端点（seam 顶点）。 */
  vertexAtSeam: boolean[];
}

function vecDist(a: readonly number[], b: readonly number[]): number {
  return Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);
}

/**
 * W3-3：识别周期面 seam 边与 seam 顶点。仅当能可靠枚举「面→边」并建立
 * 边身份映射（hashCode 或 isSame）时返回结果；否则返回 undefined，调用方
 * 退回严格全序列比对（fail-closed，不放宽未知拓扑）。
 */
function extractOrdinalSeamInfo(
  kernel: SubshapeWitnessKernel,
  shape: unknown,
  sigs: Record<SubshapeType, SubshapeSignature[]>,
): OrdinalSeamInfo | undefined {
  try {
    const edges = kernel.getSubShapes(shape, 'edge');
    const faces = kernel.getSubShapes(shape, 'face');
    if (edges.length === 0 || faces.length === 0 || sigs.edge.length !== edges.length) return undefined;
    let indexOf: ((e: unknown) => number | undefined) | undefined;
    if (typeof kernel.hashCode === 'function') {
      const byHash = new Map<number, number>();
      let unique = true;
      for (let i = 0; i < edges.length; i++) {
        const h = kernel.hashCode(edges[i], 2147483647);
        if (!Number.isFinite(h) || byHash.has(h)) { unique = false; break; }
        byHash.set(h, i);
      }
      if (unique) indexOf = (e) => byHash.get(kernel.hashCode!(e, 2147483647));
    }
    if (!indexOf && typeof kernel.isSame === 'function') {
      indexOf = (e) => {
        for (let i = 0; i < edges.length; i++) if (kernel.isSame!(edges[i], e)) return i;
        return undefined;
      };
    }
    if (!indexOf) return undefined;
    const faceCount = new Array<number>(edges.length).fill(0);
    for (const face of faces) {
      const faceEdges = kernel.getSubShapes(face, 'edge');
      const seen = new Set<number>();
      for (const fe of faceEdges) {
        const idx = indexOf(fe);
        if (idx === undefined) return undefined;
        if (seen.has(idx)) continue;
        seen.add(idx);
        faceCount[idx] = faceCount[idx]! + 1;
      }
    }
    if (faceCount.some((c) => c === 0)) return undefined;
    const edgeSingleFace = faceCount.map((c) => c === 1);
    if (edgeSingleFace.every(Boolean)) return undefined; // 开放壳/全单面边：语义不明，保守失败
    const seamEndpoints: [number, number, number][] = [];
    for (let i = 0; i < sigs.edge.length; i++) {
      if (!edgeSingleFace[i]) continue;
      const sig = sigs.edge[i]!;
      if (sig.points.length > 0) seamEndpoints.push(sig.points[0]!);
      if (sig.points.length > 1) seamEndpoints.push(sig.points[sig.points.length - 1]!);
    }
    if (seamEndpoints.length === 0) return undefined;
    const vertexAtSeam = sigs.vertex.map((vs) => {
      const p = vs.points[0];
      if (!p) return false;
      return seamEndpoints.some((q) => vecDist(p, q) <= 1e-5);
    });
    return { edgeSingleFace, vertexAtSeam };
  } catch {
    return undefined;
  }
}

interface CircleInvariant {
  center: [number, number, number];
  axis: [number, number, number];
  radius: number;
}

/** 由 3 个等分圆周采样点重建圆不变量（与参数起点/seam 无关）。 */
function circleInvariant(points: readonly (readonly number[])[]): CircleInvariant | undefined {
  if (points.length !== 3) return undefined;
  const p0 = points[0]!, p1 = points[1]!, p2 = points[2]!;
  const u = [p1[0]! - p0[0]!, p1[1]! - p0[1]!, p1[2]! - p0[2]!];
  const v = [p2[0]! - p0[0]!, p2[1]! - p0[1]!, p2[2]! - p0[2]!];
  const cross: [number, number, number] = [
    u[1]! * v[2]! - u[2]! * v[1]!,
    u[2]! * v[0]! - u[0]! * v[2]!,
    u[0]! * v[1]! - u[1]! * v[0]!,
  ];
  const clen = Math.hypot(cross[0], cross[1], cross[2]);
  if (!(clen > 1e-12)) return undefined;
  let axis: [number, number, number] = [cross[0] / clen, cross[1] / clen, cross[2] / clen];
  for (const c of axis) {
    if (Math.abs(c) > 1e-9) {
      if (c < 0) axis = [-axis[0], -axis[1], -axis[2]];
      break;
    }
  }
  const uu = u[0]! * u[0]! + u[1]! * u[1]! + u[2]! * u[2]!;
  const vv = v[0]! * v[0]! + v[1]! * v[1]! + v[2]! * v[2]!;
  const uv = u[0]! * v[0]! + u[1]! * v[1]! + u[2]! * v[2]!;
  const det = uu * vv - uv * uv;
  if (!(Math.abs(det) > 1e-18)) return undefined;
  const ca = (uu * vv - vv * uv) / (2 * det);
  const cb = (uu * vv - uv * uu) / (2 * det);
  const center: [number, number, number] = [
    p0[0]! + ca * u[0]! + cb * v[0]!,
    p0[1]! + ca * u[1]! + cb * v[1]!,
    p0[2]! + ca * u[2]! + cb * v[2]!,
  ];
  const radius = Math.hypot(center[0] - p0[0]!, center[1] - p0[1]!, center[2] - p0[2]!);
  return { center, axis, radius };
}

function compareWithSeamInfo(
  expected: Record<SubshapeType, SubshapeSignature[]>,
  actual: Record<SubshapeType, SubshapeSignature[]>,
  tolerance: number,
  expectedInfo: OrdinalSeamInfo,
  actualInfo: OrdinalSeamInfo,
): { ok: true } | { ok: false; reason: string } {
  const pointEq = (a: readonly number[], b: readonly number[]): boolean =>
    a.length === b.length && a.every((n, c) => Math.abs(n - b[c]!) <= tolerance);
  for (const type of ['edge', 'face', 'vertex'] as const) {
    const e = expected[type];
    const a = actual[type];
    if (e.length !== a.length) {
      return { ok: false, reason: `${type} count ${e.length} != ${a.length}` };
    }
    for (let i = 0; i < e.length; i++) {
      const se = e[i]!;
      const sa = a[i]!;
      if (se.geometry !== sa.geometry) {
        return { ok: false, reason: `${type}${i + 1} geometry ${se.geometry} != ${sa.geometry}` };
      }
      if (Math.abs(se.measure - sa.measure) > tolerance * Math.max(1, Math.abs(se.measure))) {
        return { ok: false, reason: `${type}${i + 1} measure ${se.measure} != ${sa.measure}` };
      }
      if (type === 'vertex') {
        if (expectedInfo.vertexAtSeam[i] && actualInfo.vertexAtSeam[i]) continue;
      } else if (type === 'edge') {
        if (expectedInfo.edgeSingleFace[i] && actualInfo.edgeSingleFace[i]) continue;
        if (se.geometry === 'circle' && se.points.length === 3 && sa.points.length === 3) {
          const ce = circleInvariant(se.points);
          const ca = circleInvariant(sa.points);
          if (ce && ca) {
            if (Math.abs(ce.radius - ca.radius) > tolerance
              || vecDist(ce.center, ca.center) > tolerance
              || vecDist(ce.axis, ca.axis) > tolerance) {
              return { ok: false, reason: `edge${i + 1} circle invariant drift` };
            }
            continue;
          }
        }
      }
      if (se.points.length !== sa.points.length) {
        return { ok: false, reason: `${type}${i + 1} point count differs` };
      }
      for (let k = 0; k < se.points.length; k++) {
        const pe = se.points[k]!;
        const pa = sa.points[k]!;
        if (!pointEq(pe, pa)) {
          for (let c = 0; c < 3; c++) {
            if (Math.abs(pe[c]! - pa[c]!) > tolerance) {
              return {
                ok: false,
                reason: `${type}${i + 1} point[${k}][${c}] ${pe[c]} != ${pa[c]}`,
              };
            }
          }
          return { ok: false, reason: `${type}${i + 1} point mismatch` };
        }
      }
    }
  }
  return { ok: true };
}

function canonicalPoints(points: readonly (readonly number[])[]): [number, number, number][] {
  return points
    .map((p) => [p[0]!, p[1]!, p[2]!] as [number, number, number])
    .sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
}

/**
 * W5：与参数起点 / 采样方向无关的子形状几何签名相等判据。
 * 圆用圆心/轴/半径不变量（等价于 compareWithSeamInfo），其余用排序后的
 * 采样点集合（允许边方向反转）；绝不跳过 seam 边的几何核对。
 */
function signatureEqual(
  se: SubshapeSignature,
  sa: SubshapeSignature,
  tolerance: number,
): boolean {
  if (se.geometry !== sa.geometry) return false;
  if (Math.abs(se.measure - sa.measure) > tolerance * Math.max(1, Math.abs(se.measure))) return false;
  if (se.geometry === 'circle' && se.points.length === 3 && sa.points.length === 3) {
    const ce = circleInvariant(se.points);
    const ca = circleInvariant(sa.points);
    if (ce && ca) {
      return Math.abs(ce.radius - ca.radius) <= tolerance
        && vecDist(ce.center, ca.center) <= tolerance
        && vecDist(ce.axis, ca.axis) <= tolerance;
    }
  }
  if (se.points.length !== sa.points.length) return false;
  const pe = canonicalPoints(se.points);
  const pa = canonicalPoints(sa.points);
  return pe.every((p, k) => vecDist(p, pa[k]!) <= tolerance);
}

/**
 * W5：集合式子形状身份见证。证明源与候选在 edge/face/vertex 三类上各自
 * 是同一几何签名多重集，并给出源 1-based 序号 → 候选 1-based 序号的双射。
 * 任一源签名无匹配、双射冲突或计数不同即 fail-closed。
 * 该证明与 C2 序号全等采用同一几何签名字典，只是不要求枚举序相同；
 * 转换期据 ordinalMap 发射候选序号，不引入运行期试探。
 */
function buildSetIdentityWitness(
  expected: Record<SubshapeType, SubshapeSignature[]>,
  actual: Record<SubshapeType, SubshapeSignature[]>,
  tolerance: number,
): { ok: true; ordinalMap: Record<SubshapeType, number[]> } | { ok: false; reason: string } {
  const ordinalMap = {} as Record<SubshapeType, number[]>;
  for (const type of ['edge', 'face', 'vertex'] as const) {
    const e = expected[type];
    const a = actual[type];
    if (e.length !== a.length) return { ok: false, reason: `${type} count ${e.length} != ${a.length}` };
    const candidates = e.map((sig, idx) => ({
      idx,
      matches: a.flatMap((t, j) => (signatureEqual(sig, t, tolerance) ? [j] : [])),
    }));
    const unmatched = candidates.find((c) => c.matches.length === 0);
    if (unmatched) return { ok: false, reason: `set-identity-unmatched:${type}${unmatched.idx + 1}` };
    // 约束最紧的先分配，保证严格双射；完全同签名的子形状可互换。
    candidates.sort((x, y) => x.matches.length - y.matches.length || x.idx - y.idx);
    const used = new Array<boolean>(a.length).fill(false);
    const map = new Array<number>(e.length).fill(0);
    for (const c of candidates) {
      const j = c.matches.find((m) => !used[m]);
      if (j === undefined) return { ok: false, reason: `set-identity-ambiguous:${type}${c.idx + 1}` };
      used[j] = true;
      map[c.idx] = j + 1;
    }
    ordinalMap[type] = map;
  }
  return { ok: true, ordinalMap };
}

/** Fail-closed cap: too many subshapes means the witness would be unbounded work. */
export const MAX_ORDINAL_WITNESS_SUBSHAPES = 4000;

/**
 * S1b / W5: compare the full subshape signature of a parametric target's
 * emitted candidate shape against the source object's saved `.brp` handle.
 *
 * 首选全序列逐位相等（'ordinal-sequence'）；若仅枚举序不同，则要求 edge /
 * face / vertex 三类签名各自构成完全相同的多重集并给出一一双射
 * （'set-identity'，附 `ordinalMap`）。两者都凭转换期静态证明确定候选序号，
 * 任何计数 / 签名 / 双射 / 内核错误与超预算均 fail-closed（`ok: false`）。
 */
export function buildOrdinalSequenceWitnessFromHandles(
  kernel: SubshapeWitnessKernel,
  sourceHandle: unknown,
  candidateHandle: unknown,
  tolerance = 1e-6,
): OrdinalSequenceWitnessResult {
  try {
    const source = extractSubshapeSignatures(kernel, sourceHandle);
    if ('error' in source) return { ok: false, reason: `source signature error: ${source.error}` };
    const total = source.edge.length + source.face.length + source.vertex.length;
    if (total > MAX_ORDINAL_WITNESS_SUBSHAPES) {
      return { ok: false, reason: `subshape cap exceeded: ${total} > ${MAX_ORDINAL_WITNESS_SUBSHAPES}` };
    }
    const candidate = extractSubshapeSignatures(kernel, candidateHandle);
    if ('error' in candidate) return { ok: false, reason: `candidate signature error: ${candidate.error}` };
    // W3-3：周期面 seam 边/顶点位置属于构造参数化选择，不是几何差异。
    // 仅当两侧都能可靠分类 seam 时启用 seam 容忍比对；否则保持严格全等。
    const srcSeam = extractOrdinalSeamInfo(kernel, sourceHandle, source);
    const candSeam = extractOrdinalSeamInfo(kernel, candidateHandle, candidate);
    const cmp = srcSeam && candSeam
      ? compareWithSeamInfo(source, candidate, tolerance, srcSeam, candSeam)
      : compareSubshapeSignatures(source, candidate, tolerance);
    const toTokens = (sigs: SubshapeSignature[]) => sigs.map(tokenizeSignature);
    const counts = { edge: candidate.edge.length, face: candidate.face.length, vertex: candidate.vertex.length };
    const tokens = {
      edge: toTokens(candidate.edge),
      face: toTokens(candidate.face),
      vertex: toTokens(candidate.vertex),
    };
    if (!cmp.ok) {
      // W5：集合式边身份见证——只有完整双射成立才提供 ordinalMap。
      const setCmp = buildSetIdentityWitness(source, candidate, tolerance);
      if (!setCmp.ok) return { ok: false, reason: cmp.reason };
      return { ok: true, mode: 'set-identity', ordinalMap: setCmp.ordinalMap, counts, tokens };
    }
    return { ok: true, mode: 'ordinal-sequence', counts, tokens };
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : String(e) };
  }
}