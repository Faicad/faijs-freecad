import { describe, it, expect } from 'vitest';
import {
  analyzeSingleEdgeShape,
  type EdgeKernel,
  type EdgeNurbsCurveData,
  type EdgeNurbsRebuild,
} from './rebuild/edge-rebuild.js';
import type { PartFeatureRebuild } from './rebuild/brep-analytic.js';
import { translateObject } from './feature-translate.js';
import type { FcstdObject } from './document.js';

interface FakeNurbs {
  first?: number;
  last?: number;
  data?: EdgeNurbsCurveData | null;
  throws?: boolean;
}

function fakeKernel(opts: FakeNurbs): EdgeKernel {
  return {
    getShapeType: () => 'edge',
    getSubShapes: (_h: number, type: string) => (type === 'edge' ? [10] : []),
    curveType: () => 'bspline',
    curveParameters: () => ({ first: opts.first ?? 0, last: opts.last ?? 1 }),
    curvePointAtParam: () => ({ x: 0, y: 0, z: 0 }),
    getNurbsCurveData: () => {
      if (opts.throws) throw new Error('nurbs unavailable');
      return opts.data === undefined
        ? {
            degree: 2,
            rational: false,
            periodic: false,
            // cubic? degree 2 clamped, 3 poles, knots [0, 1], multiplicities [3, 3]
            knots: [0, 1],
            multiplicities: [3, 3],
            poles: [0, 0, 0, 5, 3, 0, 10, 0, 0],
          }
        : opts.data;
    },
  };
}

describe('W14 raw single-edge bspline tier analyzer', () => {
  it('rebuilds an untrimmed non-rational non-periodic basis curve with exact control data', () => {
    const res = analyzeSingleEdgeShape(fakeKernel({}), 1);
    expect(res).toEqual({
      tier: 'edge',
      kind: 'nurbs',
      degree: 2,
      poles: [[0, 0, 0], [5, 3, 0], [10, 0, 0]],
      knots: [0, 1],
      multiplicities: [3, 3],
    });
  });

  it('accepts a higher-degree multi-span basis curve with matching parameter domain', () => {
    const res = analyzeSingleEdgeShape(
      fakeKernel({
        first: 0,
        last: 2,
        data: {
          degree: 3,
          knots: [0, 1, 2],
          multiplicities: [4, 1, 4],
          poles: [0, 0, 0, 1, 2, 0, 3, 2, 0, 4, 0, 0, 5, -1, 0],
        },
      }),
      1,
    );
    expect(res.tier).toBe('edge');
    if (res.tier !== 'edge' || res.kind !== 'nurbs') return;
    expect(res.degree).toBe(3);
    expect(res.poles).toHaveLength(5);
    expect(res.knots).toEqual([0, 1, 2]);
    expect(res.multiplicities).toEqual([4, 1, 4]);
  });

  it('refuses trimmed bspline edges (keeps L3′ instead of emitting an untrimmed curve)', () => {
    expect(analyzeSingleEdgeShape(fakeKernel({ first: 0, last: 0.989631000122374 }), 1))
      .toEqual({ tier: 'gap', reason: 'no-solid:edge-nurbs-trimmed:bspline' });
  });

  it('refuses rational/periodic/unavailable/malformed NURBS data', () => {
    expect(analyzeSingleEdgeShape(
      fakeKernel({ data: { degree: 1, rational: true, knots: [0, 1], multiplicities: [2, 2], poles: [0, 0, 0, 1, 0, 0], weights: [1, 1] } }),
      1,
    )).toEqual({ tier: 'gap', reason: 'no-solid:edge-nurbs-rational-unsupported:bspline' });
    expect(analyzeSingleEdgeShape(
      fakeKernel({ data: { degree: 1, periodic: true, knots: [0, 1], multiplicities: [2, 2], poles: [0, 0, 0, 1, 0, 0] } }),
      1,
    )).toEqual({ tier: 'gap', reason: 'no-solid:edge-nurbs-periodic-unsupported:bspline' });
    expect(analyzeSingleEdgeShape(fakeKernel({ data: null }), 1))
      .toEqual({ tier: 'gap', reason: 'no-solid:edge-nurbs-data-unavailable:bspline' });
    expect(analyzeSingleEdgeShape(fakeKernel({ throws: true }), 1))
      .toEqual({ tier: 'gap', reason: 'no-solid:edge-nurbs-data-unreadable:bspline' });
    // multiplicity sum must equal degree + poleCount + 1
    expect(analyzeSingleEdgeShape(
      fakeKernel({ data: { degree: 2, knots: [0, 1], multiplicities: [2, 2], poles: [0, 0, 0, 5, 3, 0, 10, 0, 0] } }),
      1,
    )).toEqual({ tier: 'gap', reason: 'no-solid:edge-nurbs-data-invalid:bspline' });
    // knots must be strictly increasing
    expect(analyzeSingleEdgeShape(
      fakeKernel({ data: { degree: 1, knots: [0, 0], multiplicities: [2, 2], poles: [0, 0, 0, 1, 0, 0] } }),
      1,
    )).toEqual({ tier: 'gap', reason: 'no-solid:edge-nurbs-data-invalid:bspline' });
    // non-finite pole
    expect(analyzeSingleEdgeShape(
      fakeKernel({ data: { degree: 1, knots: [0, 1], multiplicities: [2, 2], poles: [0, NaN, 0, 1, 0, 0] } }),
      1,
    )).toEqual({ tier: 'gap', reason: 'no-solid:edge-nurbs-data-invalid:bspline' });
  });
});

describe('W14 raw single-edge bspline emission (brep-rebuilt:edge)', () => {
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

  it('emits cad.nurbsCurve with exact degree/poles/knots/multiplicities', () => {
    const plan: EdgeNurbsRebuild = {
      tier: 'edge',
      kind: 'nurbs',
      degree: 2,
      poles: [[0, 0, 0], [5, 3, 0], [10, 0, 0]],
      knots: [0, 1],
      multiplicities: [3, 3],
    };
    const v = emit(plan);
    expect(v.kind).toBe('translated');
    if (v.kind !== 'translated') return;
    expect(v.reason).toBe('brep-rebuilt:edge');
    expect(v.calls).toHaveLength(1);
    expect(v.calls[0]!.op).toBe('cad.nurbsCurve');
    expect(v.calls[0]!.literals).toBeUndefined();
    expect(v.calls[0]!.params).toEqual({
      degree: 2,
      poles: [[0, 0, 0], [5, 3, 0], [10, 0, 0]],
      knots: [0, 1],
      multiplicities: [3, 3],
    });
  });
});
