/**
 * W11（2027-01-02）：Draft BSpline / BezCurve 静态计划、翻译与 codegen 单测。
 */
import { describe, it, expect } from 'vitest';
import { translateObject } from './feature-translate.js';
import { generateModel } from './codegen.js';
import type { FcstdDocument, FcstdObject, FcstdProperty } from './document.js';
import {
  isDraftBsplineProxy,
  isDraftBezCurveProxy,
  isDraftCurveProxy,
  computeDraftCurvePlans,
  decodeVectorListBytes,
  type DraftCurvePlan,
  type Vec3,
} from './draft-curve.js';

function prop(
  name: string,
  child: { name: string; attrs: Record<string, string> } | null = null,
): [string, FcstdProperty] {
  const inner = child
    ? { name: child.name, type: '', tagName: child.name, children: [], valueXml: '', valueText: '', attributes: child.attrs }
    : null;
  return [name, {
    name, type: '', tagName: 'Property',
    children: inner ? [inner] : [], valueText: '', attributes: {},
  }];
}

function obj(type: string, name: string, props: [string, FcstdProperty][]): FcstdObject {
  return { type, name, properties: new Map(props) };
}

function docOf(objects: FcstdObject[]): FcstdDocument {
  return { objects, typeIndex: new Map(), meta: new Map() };
}

function encodePoints(points: readonly Vec3[]): Uint8Array {
  const buf = new ArrayBuffer(4 + points.length * 24);
  const dv = new DataView(buf);
  dv.setInt32(0, points.length, true);
  points.forEach((p, i) => {
    dv.setFloat64(4 + i * 24, p[0], true);
    dv.setFloat64(12 + i * 24, p[1], true);
    dv.setFloat64(20 + i * 24, p[2], true);
  });
  return new Uint8Array(buf);
}

function proxyProp(module: string, cls: string): [string, FcstdProperty] {
  return prop('Proxy', { name: 'Python', attrs: { module, class: cls } });
}

function bsplineObj(
  name: string,
  points?: readonly Vec3[],
  extra: [string, FcstdProperty][] = [],
  pointsFile?: string,
): FcstdObject {
  return obj('Part::Part2DObjectPython', name, [
    proxyProp('draftobjects.bspline', 'BSpline'),
    prop('Closed', { name: 'Bool', attrs: { value: 'false' } }),
    prop('MakeFace', { name: 'Bool', attrs: { value: 'true' } }),
    prop('Parameterization', { name: 'Float', attrs: { value: '1' } }),
    prop('Points', { name: 'VectorList', attrs: pointsFile ? { file: pointsFile } : points ? { file: `${name}.Points.bin` } : {} }),
    prop('Shape', { name: 'Part', attrs: { file: `${name}.Shape.brp` } }),
    ...extra,
  ]);
}

function bezObj(
  name: string,
  points: readonly Vec3[],
  extra: [string, FcstdProperty][] = [],
): FcstdObject {
  return obj('Part::Part2DObjectPython', name, [
    proxyProp('draftobjects.bezcurve', 'BezCurve'),
    prop('Closed', { name: 'Bool', attrs: { value: 'false' } }),
    prop('Degree', { name: 'Integer', attrs: { value: '3' } }),
    prop('Points', { name: 'VectorList', attrs: { file: `${name}.Points.bin` } }),
    prop('Shape', { name: 'Part', attrs: { file: `${name}.Shape.brp` } }),
    ...extra,
  ]);
}

const PTS: Vec3[] = [[0, 0, 0], [1, 2, 3], [-4.5, 0.25, 8]];
const QUAD: Vec3[] = [[0, 0, 0], [1, 2, 3], [4, 0, 1], [7, 5, -2]];

describe('W11 Draft BSpline / BezCurve static plan', () => {
  it('recognizes only exact Part::Part2DObjectPython proxy module/class', () => {
    expect(isDraftBsplineProxy(bsplineObj('BS', PTS))).toBe(true);
    expect(isDraftBezCurveProxy(bezObj('Bez', QUAD))).toBe(true);
    expect(isDraftCurveProxy(bsplineObj('BS', PTS))).toBe(true);
    expect(isDraftCurveProxy(bezObj('Bez', QUAD))).toBe(true);
    expect(isDraftBsplineProxy(obj('Part::Feature', 'BS', [proxyProp('draftobjects.bspline', 'BSpline')]))).toBe(false);
    expect(isDraftBsplineProxy(obj('Part::Part2DObjectPython', 'BS', [proxyProp('draftobjects.bspline', 'Other')]))).toBe(false);
    expect(isDraftBezCurveProxy(obj('Part::Part2DObjectPython', 'Bez', [proxyProp('draftobjects.bezcurve', 'Other')]))).toBe(false);
    expect(isDraftCurveProxy(obj('Part::Part2DObjectPython', 'X', [proxyProp('Draft', '_BSpline')]))).toBe(false);
  });

  it('decodes VectorList bytes exactly and rejects malformed payloads', () => {
    expect(decodeVectorListBytes(encodePoints(PTS))).toEqual(PTS);
    expect(decodeVectorListBytes(new Uint8Array(0))).toBeUndefined();
    expect(decodeVectorListBytes(new Uint8Array(4))).toEqual([]);
    const badLen = encodePoints(PTS).slice(0, 4 + 24 + 4);
    expect(decodeVectorListBytes(badLen)).toBeUndefined();
    const nonFinite = encodePoints(PTS);
    new DataView(nonFinite.buffer).setFloat64(4, Number.NaN, true);
    expect(decodeVectorListBytes(nonFinite)).toBeUndefined();
  });

  it('plans open BSpline Parameterization=1.0 and rejects closed/other parameterization', () => {
    const members = new Map<string, Uint8Array>([['BS.Points.bin', encodePoints(PTS)]]);
    expect(computeDraftCurvePlans(docOf([bsplineObj('BS', PTS)]), members).get('BS'))
      .toEqual({ ok: true, kind: 'bspline', points: PTS });

    const closed = bsplineObj('BS', PTS, [prop('Closed', { name: 'Bool', attrs: { value: 'true' } })]);
    expect(computeDraftCurvePlans(docOf([closed]), members).get('BS'))
      .toEqual({ ok: false, reason: 'closed-unsupported' });

    const param05 = bsplineObj('BS', PTS, [prop('Parameterization', { name: 'Float', attrs: { value: '0.5' } })]);
    expect(computeDraftCurvePlans(docOf([param05]), members).get('BS'))
      .toEqual({ ok: false, reason: 'parameterization-unsupported:0.5' });

    const noParam = bsplineObj('BS', PTS, [prop('Parameterization', { name: 'Float', attrs: {} })]);
    expect(computeDraftCurvePlans(docOf([noParam]), members).get('BS'))
      .toEqual({ ok: false, reason: 'parameterization-missing' });
  });

  it('plans single-segment open Bezier and rejects multi-segment/closed/invalid degree', () => {
    const members = new Map<string, Uint8Array>([['Bez.Points.bin', encodePoints(QUAD)]]);
    expect(computeDraftCurvePlans(docOf([bezObj('Bez', QUAD)]), members).get('Bez'))
      .toEqual({ ok: true, kind: 'bezcurve', points: QUAD, degree: 3 });

    const five = [...QUAD, [9, 9, 9]] as Vec3[];
    const multi = bezObj('Bez', five);
    const m5 = new Map<string, Uint8Array>([['Bez.Points.bin', encodePoints(five)]]);
    expect(computeDraftCurvePlans(docOf([multi]), m5).get('Bez'))
      .toEqual({ ok: false, reason: 'multisegment-unsupported:points=5,degree=3' });

    const closed = bezObj('Bez', QUAD, [prop('Closed', { name: 'Bool', attrs: { value: 'true' } })]);
    expect(computeDraftCurvePlans(docOf([closed]), members).get('Bez'))
      .toEqual({ ok: false, reason: 'closed-unsupported' });

    const badDeg = bezObj('Bez', QUAD, [prop('Degree', { name: 'Integer', attrs: { value: '0' } })]);
    expect(computeDraftCurvePlans(docOf([badDeg]), members).get('Bez'))
      .toEqual({ ok: false, reason: 'degree-invalid:0' });
  });

  it('rejects missing/malformed points without partial plans', () => {
    const missing = new Map<string, Uint8Array>();
    expect(computeDraftCurvePlans(docOf([bsplineObj('BS', PTS)]), missing).get('BS'))
      .toEqual({ ok: false, reason: 'points-member-missing:BS.Points.bin' });
    const badBytes = new Map<string, Uint8Array>([['BS.Points.bin', new Uint8Array(6)]]);
    expect(computeDraftCurvePlans(docOf([bsplineObj('BS', PTS)]), badBytes).get('BS'))
      .toEqual({ ok: false, reason: 'points-malformed' });
    const one = new Map<string, Uint8Array>([['BS.Points.bin', encodePoints([[1, 2, 3]])]]);
    expect(computeDraftCurvePlans(docOf([bsplineObj('BS', [[1, 2, 3]])]), one).get('BS'))
      .toEqual({ ok: false, reason: 'points-too-few:1' });
  });
});

describe('W11 feature-translate emission', () => {
  const arity = (translateObject as unknown as { length: number }).length;

  function tr(o: FcstdObject, plan?: DraftCurvePlan, shapeCarriers?: ReadonlySet<string>) {
    const args: unknown[] = new Array(arity).fill(undefined);
    args[0] = o;
    args[1] = () => undefined;
    args[2] = [o];
    args[3] = shapeCarriers;
    args[arity - 1] = plan ? new Map([[o.name, plan]]) : undefined;
    return (translateObject as unknown as (...a: unknown[]) => ReturnType<typeof translateObject>)(...args);
  }

  it('plans BSpline as cad.interpolateCurve(points,{periodic:false})', () => {
    const v = tr(bsplineObj('BS', PTS), { ok: true, kind: 'bspline', points: PTS });
    expect(v).toMatchObject({ kind: 'translated', reason: 'draft-bspline-interpolate' });
    if (v.kind === 'translated') {
      expect(v.calls.map((c) => c.op)).toEqual(['cad.interpolateCurve']);
      expect(v.calls[0]).toMatchObject({ inputs: [], literals: [PTS, { periodic: false }] });
    }
  });

  it('plans BezCurve as cad.nurbsCurve + cad.wireFromEdges([curve])', () => {
    const v = tr(bezObj('Bez', QUAD), { ok: true, kind: 'bezcurve', points: QUAD, degree: 3 });
    expect(v).toMatchObject({ kind: 'translated', reason: 'draft-bezcurve-nurbs' });
    if (v.kind === 'translated') {
      expect(v.calls.map((c) => c.op)).toEqual(['cad.nurbsCurve', 'cad.wireFromEdges']);
      expect(v.calls[0]).toMatchObject({
        out: 'Bez__curve', inputs: [],
        params: { degree: 3, poles: QUAD, knots: [0, 1], multiplicities: [4, 4] },
      });
      expect(v.calls[1]).toMatchObject({ out: 'Bez', inputs: ['Bez__curve'] });
    }
  });

  it('keeps L3′ shape-asset fallback when plan fails or is missing', () => {
    const o = bsplineObj('BS', PTS);
    const carriers = new Set(['BS']);
    const bad = tr(o, { ok: false, reason: 'parameterization-unsupported:0.5' }, carriers);
    expect(bad).toMatchObject({ kind: 'translated', reason: 'shape-asset: draft-curve-parameterization-unsupported:0.5' });
    if (bad.kind === 'translated') expect(bad.calls.map((c) => c.op)).toEqual(['cad.import_brep']);
    const missing = tr(o, undefined, carriers);
    expect(missing).toMatchObject({ kind: 'translated', reason: 'shape-asset: draft-curve-plan-missing' });
    const baked = tr(o, { ok: false, reason: 'closed-unsupported' });
    expect(baked).toMatchObject({ kind: 'baked', reason: 'draft-curve-closed-unsupported' });
  });
});

describe('W11 codegen rendering', () => {
  const genArity = (generateModel as unknown as { length: number }).length;

  function gen(objects: FcstdObject[], plans: Map<string, DraftCurvePlan>) {
    const args: unknown[] = new Array(genArity).fill(undefined);
    args[0] = docOf(objects);
    args[1] = new Map();
    args[2] = new Map();
    args[3] = 'w11-test';
    args[5] = new Set(objects.map((o) => o.name));
    args[genArity - 1] = plans;
    return (generateModel as unknown as (...a: unknown[]) => ReturnType<typeof generateModel>)(...args);
  }

  it('renders positional points/options and wireFromEdges array syntax', () => {
    const bs = bsplineObj('BS', PTS);
    const bez = bezObj('Bez', QUAD);
    const plans = new Map<string, DraftCurvePlan>([
      ['BS', { ok: true, kind: 'bspline', points: PTS }],
      ['Bez', { ok: true, kind: 'bezcurve', points: QUAD, degree: 3 }],
    ]);
    const r = gen([bs, bez], plans);
    expect(r.code).toContain('let BS = cad.interpolateCurve([[0,0,0],[1,2,3],[-4.5,0.25,8]], {"periodic":false});');
    expect(r.code).toContain('let Bez__curve = cad.nurbsCurve({');
    expect(r.code).toContain('let Bez = cad.wireFromEdges([Bez__curve]);');
    expect(r.objects.find((o) => o.name === 'BS')?.reason).toBe('draft-bspline-interpolate');
    expect(r.objects.find((o) => o.name === 'Bez')?.reason).toBe('draft-bezcurve-nurbs');
  });
});
