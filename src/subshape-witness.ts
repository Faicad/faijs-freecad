/**
 * S1 — conversion-time subshape signature witnesses.
 *
 * A `cad.place(import_brep(source), P)` variable is only equivalent to a direct
 * import when the OCCT kernel keeps the source subshape ordinal sequence while
 * applying the same rigid placement that FreeCAD stored. This module computes
 * signatures from the source `.brp`, applies the placement matrix to the
 * signatures' sample points, and compares them ordinal-by-ordinal against the
 * kernel-transformed shape. Any mismatch, missing signature, or kernel error
 * fails closed (`ok: false`) so callers fall back to L3′ / frozen imports.
 */
import { applyPlacement, quatToMatrix, type Placement } from './placement.js';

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
  getSurfaceArea(shape: unknown): number;
  surfaceCenterOfMass(face: unknown): WitnessVec3;
  transform(shape: unknown, matrix: number[]): unknown;
  release(shape: unknown): void;
}

export interface SubshapeSignature {
  type: SubshapeType;
  geometry: string;
  measure: number;
  points: [number, number, number][];
}

export interface PlacedImportWitness {
  ok: true;
  counts: Record<SubshapeType, number>;
  /** Ordinal (1-based) → signature token, kept for audit/debug. */
  tokens: Record<SubshapeType, string[]>;
}

export interface PlacedImportWitnessFailure {
  ok: false;
  reason: string;
}

export type PlacedImportWitnessResult = PlacedImportWitness | PlacedImportWitnessFailure;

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
      const mid = first + (last - first) / 2;
      const points = [
        vecToTuple(kernel.curvePointAtParam(edge, first)),
        vecToTuple(kernel.curvePointAtParam(edge, mid)),
        vecToTuple(kernel.curvePointAtParam(edge, last)),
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
    for (const face of faceShapes) {
      faceSig.push({
        type: 'face',
        geometry: String(kernel.surfaceType(face)),
        measure: Number(kernel.getSurfaceArea(face)),
        points: [vecToTuple(kernel.surfaceCenterOfMass(face))],
      });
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

/** Apply a placement to the sample points of signatures (rigid transform). */
export function transformSignatures(
  sigs: Record<SubshapeType, SubshapeSignature[]>,
  placement: Placement,
): Record<SubshapeType, SubshapeSignature[]> {
  const move = (s: SubshapeSignature): SubshapeSignature => ({
    ...s,
    points: s.points.map((p) => applyPlacement(placement, p)),
  });
  return {
    edge: sigs.edge.map(move),
    face: sigs.face.map(move),
    vertex: sigs.vertex.map(move),
  };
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

/** 3×4 row-major matrix matching `kernel.transform` and `cad.place` (T ∘ R). */
export function placementMatrix3x4(placement: Placement): number[] {
  const m = quatToMatrix(placement.q);
  return [
    m[0]!, m[1]!, m[2]!, placement.p[0],
    m[3]!, m[4]!, m[5]!, placement.p[1],
    m[6]!, m[7]!, m[8]!, placement.p[2],
  ];
}

/**
 * Build the placed-import witness for `cad.place(import_brep(brp), placement)`.
 * Returns fail-closed reasons for unreadable BReps, kernel errors and deltas.
 */
export function buildPlacedImportWitness(
  kernel: SubshapeWitnessKernel,
  brp: string,
  placement: Placement,
  tolerance = 1e-6,
): PlacedImportWitnessResult {
  let source: unknown;
  let placed: unknown;
  try {
    source = kernel.fromBREP(brp);
    if (!source) return { ok: false, reason: 'fromBREP returned nothing' };
    const sourceSig = extractSubshapeSignatures(kernel, source);
    if ('error' in sourceSig) return { ok: false, reason: `source signature error: ${sourceSig.error}` };
    const expected = transformSignatures(sourceSig, placement);
    placed = kernel.transform(source, placementMatrix3x4(placement));
    if (!placed) return { ok: false, reason: 'transform returned nothing' };
    const actual = extractSubshapeSignatures(kernel, placed);
    if ('error' in actual) return { ok: false, reason: `placed signature error: ${actual.error}` };
    const cmp = compareSubshapeSignatures(expected, actual, tolerance);
    if (!cmp.ok) return { ok: false, reason: cmp.reason };
    const toTokens = (sigs: SubshapeSignature[]) => sigs.map(tokenizeSignature);
    return {
      ok: true,
      counts: { edge: actual.edge.length, face: actual.face.length, vertex: actual.vertex.length },
      tokens: { edge: toTokens(actual.edge), face: toTokens(actual.face), vertex: toTokens(actual.vertex) },
    };
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : String(e) };
  } finally {
    try { if (placed) kernel.release(placed); } catch { /* best-effort release */ }
    try { if (source) kernel.release(source); } catch { /* best-effort release */ }
  }
}