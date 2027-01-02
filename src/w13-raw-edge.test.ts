import { describe, it, expect } from 'vitest';
import { analyzeSingleEdgeShape, type EdgeKernel } from './rebuild/edge-rebuild.js';
import type { PartFeatureRebuild } from './rebuild/brep-analytic.js';
import { translateObject } from './feature-translate.js';
import type { FcstdObject } from './document.js';

interface FakeEdge {
  curve: 'line' | 'circle' | 'bspline';
  first: number;
  last: number;
  a?: [number, number, number];
  b?: [number, number, number];
  radius?: number;
  closed?: boolean;
  nonFinite?: boolean;
  edgeHandlesOverride?: number[];
}

function fakeKernel(edge: FakeEdge, top = 'edge'): EdgeKernel {
  const pointAt = (t: number) => {
    if (edge.nonFinite) return { x: NaN, y: 0, z: 0 };
    if (edge.curve === 'circle') {
      const r = edge.radius ?? 1;
      return { x: r * Math.cos(t), y: r * Math.sin(t), z: 0 };
    }
    const a = edge.a ?? [0, 0, 0];
    const b = edge.b ?? [1, 0, 0];
    const u = (t - edge.first) / (edge.last - edge.first);
    return { x: a[0] + (b[0] - a[0]) * u, y: a[1] + (b[1] - a[1]) * u, z: a[2] + (b[2] - a[2]) * u };
  };
  return {
    getShapeType: (h: number) => (h === 1 ? top : 'edge'),
    getSubShapes: (h: number, type: string) =>
      h === 1 && type === 'edge' ? (edge.edgeHandlesOverride ?? [10]) : [],
    curveType: () => edge.curve,
    curveParameters: () => ({ first: edge.first, last: edge.last }),
    curvePointAtParam: (_h: number, t: number) => pointAt(t),
    curveIsClosed: () => edge.closed ?? false,
  };
}

describe('W13 raw single-edge tier analyzer (analyzeSingleEdgeShape)', () => {
  it('rebuilds a line edge into exact endpoints', () => {
    const res = analyzeSingleEdgeShape(
      fakeKernel({ curve: 'line', first: 0, last: 1, a: [1, 2, 3], b: [4, 6, 8] }),
      1,
    );
    expect(res).toEqual({ tier: 'edge', kind: 'line', p0: [1, 2, 3], p1: [4, 6, 8] });
  });

  it('rebuilds a full circle edge preserving center/radius/normal and 2π sweep', () => {
    const res = analyzeSingleEdgeShape(
      fakeKernel({ curve: 'circle', first: 0, last: 2 * Math.PI, radius: 5, closed: true }),
      1,
    );
    expect(res.tier).toBe('edge');
    if (res.tier !== 'edge' || res.kind !== 'circle') return;
    expect(res.center[0]).toBeCloseTo(0, 9);
    expect(res.center[1]).toBeCloseTo(0, 9);
    expect(res.center[2]).toBeCloseTo(0, 9);
    expect(res.normal[0]).toBeCloseTo(0, 9);
    expect(res.normal[1]).toBeCloseTo(0, 9);
    expect(Math.abs(res.normal[2])).toBeCloseTo(1, 9);
    expect(res.radius).toBeCloseTo(5, 9);
    expect(res.startAngle).toBeCloseTo(0, 9);
    expect(res.endAngle - res.startAngle).toBeCloseTo(2 * Math.PI, 9);
  });

  it('rebuilds a trimmed circle arc with its parameter sweep', () => {
    const res = analyzeSingleEdgeShape(
      fakeKernel({ curve: 'circle', first: 0.5, last: 1.5, radius: 2, closed: false }),
      1,
    );
    expect(res.tier).toBe('edge');
    if (res.tier !== 'edge' || res.kind !== 'circle') return;
    expect(res.radius).toBeCloseTo(2, 9);
    expect(res.startAngle).toBeCloseTo(0.5, 9);
    expect(res.endAngle - res.startAngle).toBeCloseTo(1.0, 9);
  });

  it('refuses non-edge tops, multi-edge tops, unsupported curves and degenerate samples', () => {
    expect(analyzeSingleEdgeShape(fakeKernel({ curve: 'line', first: 0, last: 1 }, 'wire'), 1))
      .toEqual({ tier: 'gap', reason: 'no-solid:edge-top-unsupported:wire' });
    expect(analyzeSingleEdgeShape(
      fakeKernel({ curve: 'line', first: 0, last: 1, edgeHandlesOverride: [10, 11] }),
      1,
    )).toEqual({ tier: 'gap', reason: 'no-solid:edge-topology-mismatch' });
    expect(analyzeSingleEdgeShape(fakeKernel({ curve: 'bspline', first: 0, last: 1 }), 1))
      .toEqual({ tier: 'gap', reason: 'no-solid:edge-nurbs-data-unavailable:bspline' });
    expect(analyzeSingleEdgeShape(
      fakeKernel({ curve: 'line', first: 0, last: 1, a: [1, 1, 1], b: [1, 1, 1] }),
      1,
    )).toEqual({ tier: 'gap', reason: 'no-solid:edge-degenerate:line' });
    expect(analyzeSingleEdgeShape(
      fakeKernel({ curve: 'line', first: 0, last: 1, nonFinite: true }),
      1,
    )).toEqual({ tier: 'gap', reason: 'no-solid:edge-nonfinite-point:line' });
    expect(analyzeSingleEdgeShape(
      fakeKernel({ curve: 'circle', first: 0, last: 2 * Math.PI, radius: 0, closed: true }),
      1,
    ).tier).toBe('gap');
  });
});

describe('W13 raw single-edge emission (brep-rebuilt:edge)', () => {
  const partFeature: FcstdObject = { type: 'Part::Feature', name: 'Edge', properties: new Map() };
  const emit = (rebuild: PartFeatureRebuild) => {
    const rebuilds = new Map<string, PartFeatureRebuild>([['Edge', rebuild]]);
    return translateObject(
      partFeature,
      () => undefined,
      undefined,
      new Set(['Edge']),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      rebuilds,
    );
  };

  it('emits cad.edge with literal endpoints', () => {
    const v = emit({ tier: 'edge', kind: 'line', p0: [0, 0, 0], p1: [10, 0, 0] });
    expect(v.kind).toBe('translated');
    if (v.kind !== 'translated') return;
    expect(v.reason).toBe('brep-rebuilt:edge');
    expect(v.calls).toHaveLength(1);
    expect(v.calls[0]!.op).toBe('cad.edge');
    expect(v.calls[0]!.literals).toEqual([[0, 0, 0], [10, 0, 0]]);
  });

  it('emits cad.circleArc with the faijs datum angles', () => {
    const v = emit({
      tier: 'edge', kind: 'circle',
      center: [1, 2, 3], normal: [0, 0, 1], radius: 5,
      startAngle: 0.25, endAngle: 1.25,
    });
    expect(v.kind).toBe('translated');
    if (v.kind !== 'translated') return;
    expect(v.reason).toBe('brep-rebuilt:edge');
    expect(v.calls[0]!.op).toBe('cad.circleArc');
    expect(v.calls[0]!.literals).toEqual([[1, 2, 3], [0, 0, 1], 5, 0.25, 1.25]);
  });
});
