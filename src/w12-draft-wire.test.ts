/**
 * W12（2027-01-02）：Draft Wire / Draft._Wire 静态计划、翻译与 codegen 单测。
 */
import { describe, it, expect } from 'vitest';
import { translateObject } from './feature-translate.js';
import { generateModel } from './codegen.js';
import type { FcstdDocument, FcstdObject, FcstdProperty } from './document.js';
import {
  isDraftWireProxy,
  computeDraftWirePlans,
  type DraftWirePlan,
} from './draft-wire.js';

function encodeVectorListBytes(points: readonly Pt[]): Uint8Array {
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

function proxyProp(module: string, cls: string): [string, FcstdProperty] {
  return prop('Proxy', { name: 'Python', attrs: { module, class: cls } });
}

type Pt = [number, number, number];

function wireObj(
  name: string,
  points: readonly Pt[],
  opts: { closed?: boolean; makeFace?: boolean; extra?: [string, FcstdProperty][] } = {},
): FcstdObject {
  const extra = opts.extra ?? [];
  return obj('Part::Part2DObjectPython', name, [
    proxyProp('draftobjects.wire', 'Wire'),
    prop('Closed', { name: 'Bool', attrs: { value: String(opts.closed ?? false) } }),
    prop('MakeFace', { name: 'Bool', attrs: { value: String(opts.makeFace ?? true) } }),
    prop('Points', { name: 'VectorList', attrs: { file: `${name}.Points.bin` } }),
    prop('Shape', { name: 'Part', attrs: { file: `${name}.Shape.brp` } }),
    ...extra,
  ]);
}

const LINE3D: Pt[] = [[-2.075959795, 14.8556518177, 11], [0, 0, 10.5]];
const POLY3D: Pt[] = [[0, 0, 0], [10, 0, 0], [10, 10, 5]];
const SQUARE: Pt[] = [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0]];

describe('W12 Draft Wire static plan', () => {
  it('recognizes draftobjects.wire.Wire and Draft._Wire proxies', () => {
    expect(isDraftWireProxy(wireObj('W', LINE3D))).toBe(true);
    const legacy = obj('Part::Part2DObjectPython', 'W', [proxyProp('Draft', '_Wire')]);
    expect(isDraftWireProxy(legacy)).toBe(true);
    expect(isDraftWireProxy(obj('Part::Feature', 'W', [proxyProp('draftobjects.wire', 'Wire')]))).toBe(false);
    expect(isDraftWireProxy(obj('Part::Part2DObjectPython', 'W', [proxyProp('draftobjects.wire', 'Other')]))).toBe(false);
  });

  it('plans open 3D polyline and skips consecutive duplicate points', () => {
    const members = new Map<string, Uint8Array>([
      ['L.Points.bin', encodeVectorListBytes(LINE3D)],
      ['P.Points.bin', encodeVectorListBytes([POLY3D[0]!, POLY3D[0]!, POLY3D[1]!, POLY3D[2]!])],
    ]);
    const plans = computeDraftWirePlans(docOf([wireObj('L', LINE3D), wireObj('P', POLY3D)]), members);
    expect(plans.get('L')).toEqual({ ok: true, points: LINE3D, closed: false, makeFace: false });
    expect(plans.get('P')).toEqual({ ok: true, points: POLY3D, closed: false, makeFace: false });
  });

  it('normalizes duplicate endpoint to closed and plans face vs wire', () => {
    const dupEnd = [...SQUARE, SQUARE[0]!];
    const members = new Map<string, Uint8Array>([
      ['F.Points.bin', encodeVectorListBytes(dupEnd)],
      ['W.Points.bin', encodeVectorListBytes(SQUARE)],
    ]);
    const plans = computeDraftWirePlans(docOf([
      wireObj('F', dupEnd),
      wireObj('W', SQUARE, { closed: true, makeFace: false }),
    ]), members);
    expect(plans.get('F')).toEqual({ ok: true, points: SQUARE, closed: true, makeFace: true });
    expect(plans.get('W')).toEqual({ ok: true, points: SQUARE, closed: true, makeFace: false });
  });

  it('rejects Base/Tool/modifiers/nonplanar face and malformed points', () => {
    const members = new Map<string, Uint8Array>([
      ['B.Points.bin', encodeVectorListBytes(SQUARE)],
      ['T.Points.bin', encodeVectorListBytes(SQUARE)],
      ['S.Points.bin', encodeVectorListBytes(SQUARE)],
      ['Fi.Points.bin', encodeVectorListBytes(SQUARE)],
      ['C.Points.bin', encodeVectorListBytes(SQUARE)],
      ['NP.Points.bin', encodeVectorListBytes([[0, 0, 0], [10, 0, 0], [10, 10, 5], [0, 10, 8]])],
      ['BAD.Points.bin', new Uint8Array(6)],
    ]);
    const objs = [
      wireObj('B', SQUARE, { extra: [prop('Base', { name: 'Link', attrs: { value: 'Sketch' } })] }),
      wireObj('T', SQUARE, { extra: [prop('Tool', { name: 'Link', attrs: { value: 'Sketch' } })] }),
      wireObj('S', SQUARE, { extra: [prop('Subdivisions', { name: 'Integer', attrs: { value: '2' } })] }),
      wireObj('Fi', SQUARE, { extra: [prop('FilletRadius', { name: 'Length', attrs: { value: '1' } })] }),
      wireObj('C', SQUARE, { extra: [prop('ChamferSize', { name: 'Length', attrs: { value: '1' } })] }),
      wireObj('NP', [[0, 0, 0], [10, 0, 0], [10, 10, 5], [0, 10, 8]], { closed: true }),
      wireObj('BAD', SQUARE),
    ];
    const plans = computeDraftWirePlans(docOf(objs), members);
    expect(plans.get('B')).toEqual({ ok: false, reason: 'base-unsupported' });
    expect(plans.get('T')).toEqual({ ok: false, reason: 'tool-unsupported' });
    expect(plans.get('S')).toEqual({ ok: false, reason: 'subdivisions-unsupported:2' });
    expect(plans.get('Fi')).toEqual({ ok: false, reason: 'fillet-unsupported:1' });
    expect(plans.get('C')).toEqual({ ok: false, reason: 'chamfer-unsupported:1' });
    expect(plans.get('NP')).toEqual({ ok: false, reason: 'nonplanar-makeface-unsupported' });
    expect(plans.get('BAD')).toEqual({ ok: false, reason: 'points-malformed' });
  });
});

describe('W12 feature-translate emission', () => {
  const arity = (translateObject as unknown as { length: number }).length;

  function tr(o: FcstdObject, plan?: DraftWirePlan, shapeCarriers?: ReadonlySet<string>) {
    const args: unknown[] = new Array(arity).fill(undefined);
    args[0] = o;
    args[1] = () => undefined;
    args[2] = [o];
    args[3] = shapeCarriers;
    args[arity - 1] = plan ? new Map([[o.name, plan]]) : undefined;
    return (translateObject as unknown as (...a: unknown[]) => ReturnType<typeof translateObject>)(...args);
  }

  it('plans open/closed wire as cad.wire with literal points and options', () => {
    const open = tr(wireObj('L', LINE3D), { ok: true, points: LINE3D, closed: false, makeFace: false });
    expect(open).toMatchObject({ kind: 'translated', reason: 'draft-wire-polyline' });
    if (open.kind === 'translated') {
      expect(open.calls).toHaveLength(1);
      expect(open.calls[0]).toMatchObject({
        out: 'L', op: 'cad.wire', inputs: [], literals: [LINE3D, { closed: false }],
      });
    }
    const closedWire = tr(wireObj('W', SQUARE), { ok: true, points: SQUARE, closed: true, makeFace: false });
    expect(closedWire).toMatchObject({ kind: 'translated', reason: 'draft-wire-polygon-wire' });
    if (closedWire.kind === 'translated') {
      expect(closedWire.calls[0]).toMatchObject({ out: 'W', op: 'cad.wire', literals: [SQUARE, { closed: true }] });
    }
  });

  it('plans closed MakeFace as cad.wire + cad.faceFromWire', () => {
    const v = tr(wireObj('F', SQUARE), { ok: true, points: SQUARE, closed: true, makeFace: true });
    expect(v).toMatchObject({ kind: 'translated', reason: 'draft-wire-polygon-face' });
    if (v.kind === 'translated') {
      expect(v.calls.map((c) => c.op)).toEqual(['cad.wire', 'cad.faceFromWire']);
      expect(v.calls[0]).toMatchObject({ out: 'F__wire', literals: [SQUARE, { closed: true }] });
      expect(v.calls[1]).toMatchObject({ out: 'F', inputs: ['F__wire'] });
    }
  });

  it('keeps L3′ shape-asset fallback when plan fails or is missing', () => {
    const o = wireObj('W', LINE3D);
    const carriers = new Set(['W']);
    const bad = tr(o, { ok: false, reason: 'base-unsupported' }, carriers);
    expect(bad).toMatchObject({ kind: 'translated', reason: 'shape-asset: draft-wire-base-unsupported' });
    if (bad.kind === 'translated') expect(bad.calls.map((c) => c.op)).toEqual(['cad.import_brep']);
    const missing = tr(o, undefined, carriers);
    expect(missing).toMatchObject({ kind: 'translated', reason: 'shape-asset: draft-wire-plan-missing' });
    const baked = tr(o, { ok: false, reason: 'base-unsupported' });
    expect(baked).toMatchObject({ kind: 'baked', reason: 'draft-wire-base-unsupported' });
  });
});

describe('W12 codegen rendering', () => {
  const genArity = (generateModel as unknown as { length: number }).length;

  function gen(objects: FcstdObject[], plans: Map<string, DraftWirePlan>) {
    const args: unknown[] = new Array(genArity).fill(undefined);
    args[0] = docOf(objects);
    args[1] = new Map();
    args[2] = new Map();
    args[3] = 'w12-test';
    args[5] = new Set(objects.map((o) => o.name));
    args[genArity - 1] = plans;
    return (generateModel as unknown as (...a: unknown[]) => ReturnType<typeof generateModel>)(...args);
  }

  it('renders cad.wire literal call and faceFromWire chain', () => {
    const line = wireObj('Line', LINE3D);
    const face = wireObj('Poly', SQUARE);
    const plans = new Map<string, DraftWirePlan>([
      ['Line', { ok: true, points: LINE3D, closed: false, makeFace: false }],
      ['Poly', { ok: true, points: SQUARE, closed: true, makeFace: true }],
    ]);
    const r = gen([line, face], plans);
    expect(r.code).toContain('let Line = cad.wire([[-2.075959795,14.8556518177,11],[0,0,10.5]], {"closed":false});');
    expect(r.code).toContain('let Poly__wire = cad.wire([[0,0,0],[10,0,0],[10,10,0],[0,10,0]], {"closed":true});');
    expect(r.code).toContain('let Poly = cad.faceFromWire(Poly__wire);');
    expect(r.objects.find((o) => o.name === 'Line')?.reason).toBe('draft-wire-polyline');
    expect(r.objects.find((o) => o.name === 'Poly')?.reason).toBe('draft-wire-polygon-face');
  });
});
