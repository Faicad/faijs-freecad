import { describe, it, expect } from 'vitest';
import { analyzePlanarWireShape, type WireKernel } from './wire-rebuild.js';

type P = [number, number, number];

interface FakeEdge {
  a: P;
  b: P;
  kind?: string;
  nonFinite?: boolean;
}

/**
 * Minimal in-memory WireKernel: handle 1 is the top shape, edge handles start
 * at 10, wire handles start at 100. Only the methods analyzePlanarWireShape
 * touches are implemented.
 */
function fakeKernel(opts: {
  topType: string;
  edges: FakeEdge[];
  wires?: number[][]; // indices into `edges` per wire; omitted => no wire topology
  missingWireTopology?: boolean;
  edgeCoverageOverride?: number[];
}): WireKernel {
  const edgeHandle = (i: number) => 10 + i;
  const wireHandles = (opts.wires ?? []).map((_, i) => 100 + i);
  const pointAt = (e: FakeEdge, t: number) => ({
    x: e.nonFinite ? NaN : e.a[0] + (e.b[0] - e.a[0]) * t,
    y: e.a[1] + (e.b[1] - e.a[1]) * t,
    z: e.a[2] + (e.b[2] - e.a[2]) * t,
  });
  return {
    getShapeType: (h: number) => (h === 1 ? opts.topType : h >= 100 ? 'wire' : 'edge'),
    getSubShapes: (h: number, type: string) => {
      if (type === 'edge') {
        if (h === 1) return opts.edgeCoverageOverride ?? opts.edges.map((_, i) => edgeHandle(i));
        if (h >= 100 && !opts.missingWireTopology) {
          const wi = h - 100;
          return (opts.wires?.[wi] ?? []).map(edgeHandle);
        }
      }
      if (type === 'wire' && h === 1 && !opts.missingWireTopology) return wireHandles;
      return [];
    },
    curveType: (h: number) => opts.edges[h - 10]?.kind ?? 'line',
    curveParameters: () => ({ first: 0, last: 1 }),
    curvePointAtParam: (h: number, t: number) => pointAt(opts.edges[h - 10]!, t),
    curveIsClosed: () => false,
    getNurbsCurveData: () => null,
  };
}

const SQUARE: FakeEdge[] = [
  { a: [0, 0, 0], b: [10, 0, 0] },
  { a: [10, 0, 0], b: [10, 10, 0] },
  { a: [10, 10, 0], b: [0, 10, 0] },
  { a: [0, 10, 0], b: [0, 0, 0] },
];

describe('rebuild/wire-rebuild analyzePlanarWireShape (P3-1 L2 planar wire tier)', () => {
  it('rebuilds a closed planar line square wire into one closed line contour', () => {
    const kernel = fakeKernel({ topType: 'wire', edges: SQUARE, wires: [[0, 1, 2, 3]] });
    const res = analyzePlanarWireShape(kernel, 1);
    expect(res.tier).toBe('wire');
    if (res.tier !== 'wire') return;
    expect(res.plane.normal[0]).toBeCloseTo(0, 9);
    expect(res.plane.normal[1]).toBeCloseTo(0, 9);
    expect(Math.abs(res.plane.normal[2])).toBeCloseTo(1, 9);
    expect(res.contours).toHaveLength(1);
    expect(res.contours[0]!.closed).toBe(true);
    expect(res.contours[0]!.segments).toHaveLength(4);
    for (const s of res.contours[0]!.segments) expect(s.kind).toBe('line');
  });

  it('rebuilds a compound of two wire loops into two contours', () => {
    const edges: FakeEdge[] = [
      ...SQUARE,
      { a: [20, 0, 0], b: [30, 0, 0] },
      { a: [30, 0, 0], b: [30, 10, 0] },
      { a: [30, 10, 0], b: [20, 10, 0] },
      { a: [20, 10, 0], b: [20, 0, 0] },
    ];
    const kernel = fakeKernel({
      topType: 'compound',
      edges,
      wires: [[0, 1, 2, 3], [4, 5, 6, 7]],
    });
    const res = analyzePlanarWireShape(kernel, 1);
    expect(res.tier).toBe('wire');
    if (res.tier !== 'wire') return;
    expect(res.contours).toHaveLength(2);
    expect(res.contours.every((c) => c.closed)).toBe(true);
  });

  it('rejects unsupported top shapes, missing topology and loose compound edges', () => {
    const edgeOnly = analyzePlanarWireShape(fakeKernel({ topType: 'edge', edges: SQUARE }), 1);
    expect(edgeOnly).toEqual({ tier: 'gap', reason: 'no-solid:wire-top-unsupported:edge' });

    const empty = analyzePlanarWireShape(fakeKernel({ topType: 'wire', edges: [] }), 1);
    expect(empty).toEqual({ tier: 'gap', reason: 'no-solid:wire' });

    const noTopology = analyzePlanarWireShape(
      fakeKernel({ topType: 'wire', edges: SQUARE, wires: [[0, 1, 2, 3]], missingWireTopology: true }),
      1,
    );
    expect(noTopology).toEqual({ tier: 'gap', reason: 'no-solid:wire-topology-missing:wire' });

    const mismatch = analyzePlanarWireShape(
      fakeKernel({ topType: 'wire', edges: SQUARE, wires: [[0, 1, 2, 3]], edgeCoverageOverride: [10, 11] }),
      1,
    );
    expect(mismatch).toEqual({ tier: 'gap', reason: 'no-solid:wire-edge-coverage-mismatch' });

    const loose = analyzePlanarWireShape(
      fakeKernel({ topType: 'compound', edges: SQUARE, wires: [[0, 1], [2]] }),
      1,
    );
    expect(loose).toEqual({ tier: 'gap', reason: 'no-solid:wire-compound-loose-edges' });
  });

  it('rejects unsupported curves, non-finite samples and non-planar wires', () => {
    const unsupported = SQUARE.map((e) => ({ ...e }));
    unsupported[0]!.kind = 'ellipse';
    expect(analyzePlanarWireShape(fakeKernel({ topType: 'wire', edges: unsupported, wires: [[0, 1, 2, 3]] }), 1)).toEqual({
      tier: 'gap',
      reason: 'no-solid:wire-curve-unsupported:ellipse',
    });

    const nonFinite = SQUARE.map((e, i) => (i === 0 ? { ...e, nonFinite: true } : e));
    expect(analyzePlanarWireShape(fakeKernel({ topType: 'wire', edges: nonFinite, wires: [[0, 1, 2, 3]] }), 1)).toEqual({
      tier: 'gap',
      reason: 'no-solid:wire-nonfinite-point:line',
    });

    const warped: FakeEdge[] = [
      { a: [0, 0, 0], b: [10, 0, 0] },
      { a: [10, 0, 0], b: [10, 10, 0] },
      { a: [10, 10, 0], b: [0, 10, 0] },
      { a: [0, 10, 0], b: [0, 0, 5] },
    ];
    expect(analyzePlanarWireShape(fakeKernel({ topType: 'wire', edges: warped, wires: [[0, 1, 2, 3]] }), 1)).toEqual({
      tier: 'gap',
      reason: 'no-solid:wire-not-planar',
    });
  });
});