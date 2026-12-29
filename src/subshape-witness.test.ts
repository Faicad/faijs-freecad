import { describe, expect, it } from 'vitest';
import {
  buildPlacedImportWitness,
  compareSubshapeSignatures,
  extractSubshapeSignatures,
  placementMatrix3x4,
  type SubshapeWitnessKernel,
} from './subshape-witness.js';
import { resolveStaticSubelement, isProvenSubelement } from './static-subelement-resolver.js';

interface FakeEdge { type: string; a: [number, number, number]; b: [number, number, number]; len: number }
interface FakeFace { type: string; c: [number, number, number]; area: number }
interface FakeShape { edges: FakeEdge[]; faces: FakeFace[]; vertices: [number, number, number][] }

function makeShape(): FakeShape {
  return {
    edges: [
      { type: 'line', a: [0, 0, 0], b: [10, 0, 0], len: 10 },
      { type: 'circle', a: [10, 0, 0], b: [10, 5, 0], len: Math.PI * 5 },
    ],
    faces: [{ type: 'plane', c: [5, 2.5, 0], area: 50 }],
    vertices: [[0, 0, 0], [10, 0, 0]],
  };
}

function fakeKernel(transformMover: (p: [number, number, number]) => [number, number, number]): SubshapeWitnessKernel {
  void transformMover;
  const live = new Map<unknown, FakeShape>();
  return {
    fromBREP: () => {
      const s = makeShape();
      live.set(s, s);
      return s;
    },
    getSubShapes: (shape, type) => {
      const s = live.get(shape) as FakeShape;
      if (type === 'edge') return s.edges;
      if (type === 'face') return s.faces;
      return s.vertices;
    },
    vertexPosition: (v) => {
      const [x, y, z] = v as [number, number, number];
      return { x, y, z };
    },
    curveType: (e) => (e as FakeEdge).type,
    curvePointAtParam: (edge, param) => {
      const e = edge as FakeEdge;
      if (e.type === 'line') {
        const x = e.a[0] + (e.b[0] - e.a[0]) * param;
        const y = e.a[1] + (e.b[1] - e.a[1]) * param;
        const z = e.a[2] + (e.b[2] - e.a[2]) * param;
        return { x, y, z };
      }
      // circle: param 0, .5, 1 → a, b, a (enough for witness tests)
      const p = param === 0 || param === 1 ? e.a : e.b;
      return { x: p[0], y: p[1], z: p[2] };
    },
    curveParameters: () => ({ first: 0, last: 1 }),
    curveLength: (e) => (e as FakeEdge).len,
    surfaceType: (f) => (f as FakeFace).type,
    getSurfaceArea: (f) => (f as FakeFace).area,
    surfaceCenterOfMass: (f) => {
      const [x, y, z] = (f as FakeFace).c;
      return { x, y, z };
    },
    transform: (shape, matrix) => {
      // matrix is a 4x3? Our witness emits 3x4 row-major; decode translation.
      const tx = matrix[3]!, ty = matrix[7]!, tz = matrix[11]!;
      expect(matrix[0]).toBeCloseTo(1);
      const s = live.get(shape) as FakeShape;
      const out = {
        edges: s.edges.map((e) => ({
          ...e,
          a: [e.a[0] + tx, e.a[1] + ty, e.a[2] + tz] as [number, number, number],
          b: [e.b[0] + tx, e.b[1] + ty, e.b[2] + tz] as [number, number, number],
        })),
        faces: s.faces.map((f) => ({
          ...f,
          c: [f.c[0] + tx, f.c[1] + ty, f.c[2] + tz] as [number, number, number],
        })),
        vertices: s.vertices.map((p) => [p[0] + tx, p[1] + ty, p[2] + tz] as [number, number, number]),
      };
      live.set(out, out);
      return out;
    },
    release: (shape) => {
      live.delete(shape);
    },
  };
}

describe('subshape-witness S1', () => {
  const placement = { p: [100, 20, 3] as [number, number, number], q: [0, 0, 0, 1] as [number, number, number, number] };

  it('builds a placed-import witness for an order-preserving rigid transform', () => {
    const k = fakeKernel((p) => [p[0] + 100, p[1] + 20, p[2] + 3]);
    const res = buildPlacedImportWitness(k, 'dummy', placement);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.counts).toEqual({ edge: 2, face: 1, vertex: 2 });
      expect(res.tokens.edge).toHaveLength(2);
    }
  });

  it('fails closed when the transformed ordinal order drifts', () => {
    const k = fakeKernel((p) => [p[0] + 100, p[1] + 20, p[2] + 3]);
    const original = k.transform;
    k.transform = (shape, matrix) => {
      const out = original(shape, matrix) as FakeShape;
      // swap subshape order (mimics an unstable kernel enumeration)
      out.edges.reverse();
      return out;
    };
    const res = buildPlacedImportWitness(k, 'dummy', placement);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toMatch(/edge1/);
  });

  it('compares signatures strictly and exposes placement matrix', () => {
    const k = fakeKernel((p) => p);
    const shape = k.fromBREP('dummy');
    const sig = extractSubshapeSignatures(k, shape);
    if ('error' in sig) throw new Error(sig.error);
    expect(compareSubshapeSignatures(sig, sig).ok).toBe(true);
    const drifted = {
      ...sig,
      edge: sig.edge.map((s, i) => (i === 0 ? { ...s, points: [[9, 9, 9] as [number, number, number]] } : s)),
    };
    expect(compareSubshapeSignatures(sig, drifted).ok).toBe(false);
    expect(placementMatrix3x4(placement).slice(0, 4)).toEqual([1, 0, 0, 100]);
  });
});

describe('static-subelement-resolver S1', () => {
  it('resolves direct imports and witnessed placed imports, otherwise falls back', () => {
    const base = {
      targetVar: 'Pad__place',
      targetName: 'Pad',
      elementType: 'face' as const,
      ordinal: 2,
      directImport: false,
    };
    expect(resolveStaticSubelement({ ...base, directImport: true })).toEqual({
      kind: 'shape-expression',
      expr: 'cad.faceN(Pad__place, 2)',
      evidence: 'direct-import-ordinal',
    });
    expect(
      resolveStaticSubelement({
        ...base,
        placedImportWitness: {
          ok: true,
          counts: { edge: 4, face: 2, vertex: 4 },
          tokens: { edge: [], face: [], vertex: [] },
        },
      }),
    ).toEqual({
      kind: 'shape-expression',
      expr: 'cad.faceN(Pad__place, 2)',
      evidence: 'placed-import-witness',
    });
    expect(
      resolveStaticSubelement({
        ...base,
        ordinal: 3,
        placedImportWitness: {
          ok: true,
          counts: { edge: 4, face: 2, vertex: 4 },
          tokens: { edge: [], face: [], vertex: [] },
        },
      }),
    ).toMatchObject({ kind: 'fallback-l3' });
    expect(
      resolveStaticSubelement({
        ...base,
        placedImportWitness: { ok: false, reason: 'edge1 drift' },
      }),
    ).toEqual({ kind: 'fallback-l3', reason: 'placed-import-witness-failed:edge1 drift' });
    expect(resolveStaticSubelement(base)).toEqual({
      kind: 'fallback-l3',
      reason: 'target-ordinal-unproven:Pad',
    });
    expect(isProvenSubelement({ ...base, ordinal: 0, directImport: true })).toBe(false);
  });
});