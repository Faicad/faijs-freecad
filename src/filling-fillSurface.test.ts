/**
 * P2（plans/2026-12-29-p1-5-surface-filling-blockers.md §4 / §7.1）：
 * Surface::Filling → cad.fillSurface 的参数化映射、静态回退 reason、codegen 渲染
 * （fillSurface 原生签名 (boundary, options?)）。
 */
import { describe, it, expect } from 'vitest';
import { translateObject, isJsExpr, type CadCall } from './feature-translate.js';
import { generateModel } from './codegen.js';
import type { FcstdDocument, FcstdObject, FcstdProperty } from './document.js';
import type { Contour } from '@faicad/faijs/sketch';

function propWith(name: string, tagName: string, children: FcstdProperty[], attrs: Record<string, string> = {}): [string, FcstdProperty] {
  return [
    name,
    {
      name, type: '', tagName: 'Property',
      children: [{
        name: tagName, type: '', tagName,
        children, valueXml: '', valueText: '', attributes: attrs,
      }],
      valueXml: '', valueText: '', attributes: {},
    },
  ];
}

function leaf(tag: string, attrs: Record<string, string>): FcstdProperty {
  return { name: tag, type: '', tagName: tag, children: [], valueXml: '', valueText: '', attributes: attrs };
}

function linkSubList(name: string, entries: { obj: string; sub: string }[]): [string, FcstdProperty] {
  return propWith(name, 'LinkSubList', entries.map((e) => leaf('Link', { obj: e.obj, sub: e.sub })), { count: String(entries.length) });
}
function strList(name: string, values: string[]): [string, FcstdProperty] {
  return propWith(name, 'StringList', values.map((v) => leaf('String', { value: v })), { count: String(values.length) });
}
function intList(name: string, values: number[]): [string, FcstdProperty] {
  return propWith(name, 'IntegerList', values.map((v) => leaf('I', { v: String(v) })), { count: String(values.length) });
}
function intProp(name: string, value: number): [string, FcstdProperty] {
  return propWith(name, 'Integer', [], { value: String(value) });
}
function floatProp(name: string, value: number, tag = 'Float'): [string, FcstdProperty] {
  return propWith(name, tag, [], { value: String(value) });
}
function shapeProp(file: string): [string, FcstdProperty] {
  return ['Shape', {
    name: 'Shape', type: '', tagName: 'Property',
    children: [leaf('Part', { file })],
    valueXml: '', valueText: '', attributes: {},
  }];
}
function obj(type: string, name: string, props: [string, FcstdProperty][]): FcstdObject {
  return { type, name, properties: new Map(props) };
}

interface FillingSpec {
  edges?: { obj: string; sub: string }[];
  faces?: string[];
  orders?: number[];
  unboundEdges?: { obj: string; sub: string }[];
  points?: { obj: string; sub: string }[];
  initialFace?: string;
  degree?: number;
  anisotropy?: boolean;
}

function fillingObj(name: string, spec: FillingSpec = {}): FcstdObject {
  const edges = spec.edges ?? [{ obj: 'Frozen', sub: 'Edge1' }, { obj: 'Frozen', sub: 'Edge2' }];
  const faces = spec.faces ?? edges.map(() => '');
  const orders = spec.orders ?? edges.map(() => 0);
  const props: [string, FcstdProperty][] = [
    linkSubList('BoundaryEdges', edges),
    strList('BoundaryFaces', faces),
    intList('BoundaryOrder', orders),
    linkSubList('UnboundEdges', spec.unboundEdges ?? []),
    strList('UnboundFaces', []),
    intList('UnboundOrder', []),
    linkSubList('Points', spec.points ?? []),
    linkSubList('FreeFaces', []),
    intList('FreeOrder', []),
    ['InitialFace', {
      name: 'InitialFace', type: '', tagName: 'Property',
      children: [leaf('LinkSub', { value: spec.initialFace ?? '', count: spec.initialFace ? '1' : '0' })],
      valueXml: '', valueText: '', attributes: {},
    }],
    intProp('Degree', spec.degree ?? 3),
    intProp('PointsOnCurve', 15),
    intProp('Iterations', 2),
    floatProp('Tolerance2d', 1e-5),
    floatProp('Tolerance3d', 1e-4),
    floatProp('TolAngular', 0.01),
    floatProp('TolCurvature', 0.1),
    intProp('MaximumDegree', 8),
    intProp('MaximumSegments', 9),
    propWith('Anisotropy', 'Bool', [], { value: String(spec.anisotropy ?? false) }),
    shapeProp(`${name}.Shape.brp`),
  ];
  return obj('Surface::Filling', name, props);
}

const tr = (
  o: FcstdObject,
  inputVar: (d: string) => string | undefined,
  docObjects: readonly FcstdObject[],
  shapeCarriers: ReadonlySet<string>,
  isDirect: (v: string) => boolean = () => true,
  resolveSubelement?: Parameters<typeof translateObject>[20],
) => translateObject(
  o, inputVar, docObjects, shapeCarriers,
  undefined, undefined, undefined, undefined, undefined, undefined, undefined,
  undefined, undefined, undefined, undefined, undefined, undefined, undefined,
  isDirect, undefined, resolveSubelement,
);

const boundaryStrings = (call: CadCall): string[] =>
  ((call.params as { boundary?: unknown[] }).boundary ?? [])
    .filter((e) => isJsExpr(e))
    .map((e) => (e as { __jsExpr: string }).__jsExpr);

describe('P2: Surface::Filling → cad.fillSurface', () => {
  const frozen = obj('Part::Feature', 'Frozen', [shapeProp('Frozen.Shape.brp')]);

  it('maps BoundaryEdges/BoundaryFaces/BoundaryOrder + numeric options to fillSurface', () => {
    const fill = fillingObj('Surface', {
      edges: [
        { obj: 'Frozen', sub: 'Edge1' },
        { obj: 'Frozen', sub: 'Edge2' },
        { obj: 'Frozen', sub: 'Edge3' },
      ],
      faces: ['', 'Face4', ''],
      orders: [0, 1, 0],
      degree: 3,
      anisotropy: true,
    });
    const v = tr(fill, (d) => (d === 'Frozen' ? 'FrozenVar' : undefined), [frozen, fill], new Set(['Frozen', 'Surface']));
    expect(v.kind).toBe('translated');
    if (v.kind !== 'translated') return;
    expect(v.reason).toBe('filling-fillSurface');
    const call = v.calls[0]!;
    expect(call.op).toBe('cad.fillSurface');
    expect(call.noPositionalArgs).toBe(true);
    expect(boundaryStrings(call)).toEqual([
      'cad.edgeN(FrozenVar, 1)',
      "{ edge: cad.edgeN(FrozenVar, 2), supportFace: cad.faceN(FrozenVar, 4), continuity: 'G1' }",
      'cad.edgeN(FrozenVar, 3)',
    ]);
    expect(call.inputs).toEqual(['FrozenVar']);
    expect((call.params as { options: Record<string, unknown> }).options).toMatchObject({
      degree: 3, pointsOnCurve: 15, iterations: 2, tolerance2d: 1e-5, tolerance3d: 1e-4,
      toleranceAngular: 0.01, toleranceCurvature: 0.1, maxDegree: 8, maxSegments: 9, anisotropy: true,
    });
  });

  it('accepts a placed-import signature witness via S1 resolver and rejects a failed witness', () => {
    const fill = fillingObj('Surface', {
      edges: [{ obj: 'Frozen', sub: 'Edge1' }, { obj: 'Frozen', sub: 'Edge2' }],
      faces: ['', 'Face4'],
      orders: [0, 1],
    });
    const okResolver = (req: { elementType: 'edge' | 'face'; ordinal: number; targetVar: string }) => ({
      kind: 'shape-expression' as const,
      expr: `cad.${req.elementType}N(${req.targetVar}, ${req.ordinal})`,
      evidence: 'placed-import-witness' as const,
    });
    const ok = tr(
      fill, (d) => (d === 'Frozen' ? 'FrozenPlaceVar' : undefined), [frozen, fill], new Set(['Frozen', 'Surface']),
      () => false, okResolver as never,
    );
    expect(ok.kind).toBe('translated');
    if (ok.kind === 'translated') {
      expect(boundaryStrings(ok.calls[0]!)).toEqual([
        'cad.edgeN(FrozenPlaceVar, 1)',
        "{ edge: cad.edgeN(FrozenPlaceVar, 2), supportFace: cad.faceN(FrozenPlaceVar, 4), continuity: 'G1' }",
      ]);
    }
    const fail = tr(
      fill, (d) => (d === 'Frozen' ? 'FrozenPlaceVar' : undefined), [frozen, fill], new Set(['Frozen', 'Surface']),
      () => false,
      (() => ({ kind: 'fallback-l3', reason: 'placed-import-witness-failed:drift' })) as never,
    );
    expect(fail.kind).toBe('translated');
    if (fail.kind === 'translated') expect(fail.reason).toContain('shape-asset: filling-target-ordinal-unproven');
  });

  it('falls back with explicit reasons for unmapped properties and unsupported orders', () => {
    const cases: { spec: FillingSpec; reason: string }[] = [
      { spec: { unboundEdges: [{ obj: 'Frozen', sub: 'Edge1' }] }, reason: 'filling-unsupported-property:UnboundEdges' },
      { spec: { points: [{ obj: 'Frozen', sub: 'Vertex1' }] }, reason: 'filling-unsupported-property:Points' },
      { spec: { initialFace: 'Frozen' }, reason: 'filling-unsupported-property:InitialFace' },
      { spec: { orders: [3, 0] }, reason: 'filling-unsupported-boundary-order:3' },
      { spec: { faces: ['Face1', ''], orders: [0, 0] }, reason: 'filling-unsupported-boundary-order:0-with-support-face' },
    ];
    for (const c of cases) {
      const fill = fillingObj('Surface', c.spec);
      const v = tr(fill, (d) => (d === 'Frozen' ? 'FrozenVar' : undefined), [frozen, fill], new Set(['Frozen', 'Surface']));
      expect(v.kind).toBe('translated');
      if (v.kind !== 'translated') continue;
      expect(v.reason).toBe(`shape-asset: ${c.reason} fallback`);
      expect(v.calls[0]!.op).toBe('cad.import_brep');
    }
  });

  it('falls back when the boundary target is not a proven direct import', () => {
    const fill = fillingObj('Surface');
    const v = tr(fill, (d) => (d === 'Frozen' ? 'FrozenVar' : undefined), [frozen, fill], new Set(['Frozen', 'Surface']), () => false);
    expect(v.kind).toBe('translated');
    if (v.kind !== 'translated') return;
    expect(v.reason).toBe('shape-asset: filling-target-ordinal-unproven:Frozen fallback');
    expect(v.calls[0]!.op).toBe('cad.import_brep');
  });

  it('codegen renders cad.fillSurface([...], {...}) and proves the frozen target as a direct import', () => {
    const fill = fillingObj('Surface', {
      edges: [{ obj: 'Frozen', sub: 'Edge1' }, { obj: 'Frozen', sub: 'Edge2' }],
      faces: ['', 'Face3'],
      orders: [0, 1],
    });
    const doc: FcstdDocument = { objects: [frozen, fill], typeIndex: new Map(), meta: new Map() };
    const r = generateModel(doc, new Map(), new Map<string, Contour[]>(), 't', undefined, new Set(['Frozen', 'Surface']));
    expect(r.code).toContain('let Frozen = cad.import_brep(');
    const line = r.code.split('\n').find((l) => l.includes('let Surface = cad.fillSurface('));
    expect(line).toBeTruthy();
    expect(line!).toContain('cad.fillSurface([cad.edgeN(Frozen, 1), { edge: cad.edgeN(Frozen, 2), supportFace: cad.faceN(Frozen, 3), continuity: \'G1\' }], {');
    expect(line!).not.toContain('"boundary"');
  });

  it('codegen leaves a parametric (non direct-import) target on the fail-closed frozen asset', () => {
    const box = obj('Part::Box', 'Box', [
      floatProp('Length', 10), floatProp('Width', 10), floatProp('Height', 10, 'Float'),
    ]);
    const fill = fillingObj('Surface', { edges: [{ obj: 'Box', sub: 'Edge1' }], faces: [''], orders: [0] });
    const doc: FcstdDocument = { objects: [box, fill], typeIndex: new Map(), meta: new Map() };
    const r = generateModel(doc, new Map(), new Map<string, Contour[]>(), 't', undefined, new Set(['Surface']));
    expect(r.code).toContain('let Box = cad.box(');
    expect(r.code).not.toContain('cad.fillSurface(');
    const surfaceLine = r.code.split('\n').find((l) => l.includes('let Surface = cad.import_brep('));
    expect(surfaceLine).toBeTruthy();
  });
});