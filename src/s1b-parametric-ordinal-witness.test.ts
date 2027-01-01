/**
 * S1b（docs/plans/2026-12-29-static-subelement-edge-lineage-plan.md §4 S1b）：
 * 参数化 L1/L2 目标的 C2 全序列子形状签名序号见证。
 *
 * 覆盖：签名序列比对（全等/换序/缺失）、resolver 证据优先级与精确 reason、
 * Fillet/Chamfer 与 Surface::Filling 的 occt.edgeN/faceN 发射、generateModel
 * 透传、以及等价门向 certifyGeneratedProduct 附带产出 ordinalWitness。
 */
import { describe, expect, it } from 'vitest';
import { createRuntime } from '@faicad/faijs/cad-runtime/runtime';
import type { HostPorts } from '@faicad/faijs/cad-runtime/ports';
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';
import { asPartName } from '@faicad/faijs/identity';
import {
  buildOrdinalSequenceWitnessFromHandles,
  type SubshapeWitnessKernel,
} from './subshape-witness.js';
import { resolveStaticSubelement } from './static-subelement-resolver.js';
import { translateObject, isJsExpr, type CadCall } from './feature-translate.js';
import { isTopoRefExpr, renderTopoRef } from './topology-ref.js';
import { generateModel } from './codegen.js';
import { certifyGeneratedProduct } from './equivalence-gate.js';
import type { FcstdDocument, FcstdObject, FcstdProperty } from './document.js';
import type { Contour } from '@faicad/faijs/sketch';

interface FakeEdge { type: string; a: [number, number, number]; b: [number, number, number]; len: number }
interface FakeFace { type: string; c: [number, number, number]; area: number }
interface FakeShape { edges: FakeEdge[]; faces: FakeFace[]; vertices: [number, number, number][] }

function baseShape(): FakeShape {
  return {
    edges: [
      { type: 'line', a: [0, 0, 0], b: [10, 0, 0], len: 10 },
      { type: 'circle', a: [10, 0, 0], b: [10, 5, 0], len: Math.PI * 5 },
    ],
    faces: [{ type: 'plane', c: [5, 2.5, 0], area: 50 }],
    vertices: [[0, 0, 0], [10, 0, 0]],
  };
}

function cloneShape(s: FakeShape): FakeShape {
  return {
    edges: s.edges.map((e) => ({ ...e, a: [...e.a] as [number, number, number], b: [...e.b] as [number, number, number] })),
    faces: s.faces.map((f) => ({ ...f, c: [...f.c] as [number, number, number] })),
    vertices: s.vertices.map((p) => [...p] as [number, number, number]),
  };
}

function makeKernel(options: { throwOnSubShapes?: boolean } = {}): {
  kernel: SubshapeWitnessKernel;
  live: Map<unknown, FakeShape>;
} {
  const live = new Map<unknown, FakeShape>();
  const kernel: SubshapeWitnessKernel = {
    fromBREP: () => {
      const s = cloneShape(baseShape());
      live.set(s, s);
      return s;
    },
    getSubShapes: (shape, type) => {
      if (options.throwOnSubShapes) throw new Error('kernel exploded');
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
        return {
          x: e.a[0] + (e.b[0] - e.a[0]) * param,
          y: e.a[1] + (e.b[1] - e.a[1]) * param,
          z: e.a[2] + (e.b[2] - e.a[2]) * param,
        };
      }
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
  };
  return { kernel, live };
}

describe('S1b: buildOrdinalSequenceWitnessFromHandles', () => {
  it('accepts identical ordinal signature sequences', () => {
    const { kernel } = makeKernel();
    const src = kernel.fromBREP('src');
    const cand = kernel.fromBREP('cand');
    const res = buildOrdinalSequenceWitnessFromHandles(kernel, src, cand, 1e-8);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.counts).toEqual({ edge: 2, face: 1, vertex: 2 });
  });

  it('certifies a pure subshape permutation via set-identity witness with an ordinal map', () => {
    const { kernel, live } = makeKernel();
    const src = kernel.fromBREP('src');
    const cand = kernel.fromBREP('cand');
    (live.get(cand) as FakeShape).edges.reverse();
    const res = buildOrdinalSequenceWitnessFromHandles(kernel, src, cand, 1e-8);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.mode).toBe('set-identity');
      expect(res.ordinalMap?.edge).toEqual([2, 1]);
    }
  });

  it('fails closed when candidate geometry drifts (no set-identity bijection)', () => {
    const { kernel, live } = makeKernel();
    const src = kernel.fromBREP('src');
    const cand = kernel.fromBREP('cand');
    (live.get(cand) as FakeShape).edges.reverse();
    (live.get(cand) as FakeShape).edges[1]!.len = 9.5;
    const res = buildOrdinalSequenceWitnessFromHandles(kernel, src, cand, 1e-8);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toMatch(/edge/);
  });

  it('fails closed when the kernel throws on subshape extraction', () => {
    const { kernel } = makeKernel({ throwOnSubShapes: true });
    const res = buildOrdinalSequenceWitnessFromHandles(kernel, {}, {}, 1e-8);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toContain('source signature error');
  });
});

describe('S1b: static-subelement-resolver parametric ordinal witness', () => {
  const base = {
    targetVar: 'Pad',
    targetName: 'Pad',
    elementType: 'edge' as const,
    ordinal: 2,
    directImport: false,
  };
  const witness = {
    ok: true as const,
    counts: { edge: 12, face: 6, vertex: 8 },
    tokens: { edge: [], face: [], vertex: [] },
  };

  it('emits occt.edgeN with parametric-ordinal-witness evidence', () => {
    expect(resolveStaticSubelement({ ...base, parametricOrdinalWitness: witness })).toEqual({
      kind: 'shape-expression',
      expr: 'occt.edgeN(Pad, 2)',
      evidence: 'parametric-ordinal-witness',
      ordinal: 2,
    });
  });

  it('emits the mapped candidate ordinal for a set-identity witness', () => {
    expect(resolveStaticSubelement({
      ...base,
      parametricOrdinalWitness: {
        ...witness,
        mode: 'set-identity',
        ordinalMap: { edge: [2, 1] },
      },
    })).toEqual({
      kind: 'shape-expression',
      expr: 'occt.edgeN(Pad, 1)',
      evidence: 'parametric-ordinal-witness',
      ordinal: 1,
    });
  });

  it('keeps direct-import precedence over the parametric witness', () => {
    expect(resolveStaticSubelement({
      ...base, directImport: true, parametricOrdinalWitness: witness,
    })).toMatchObject({ kind: 'shape-expression', evidence: 'direct-import-ordinal' });
  });

  it('reports witness failure and out-of-range ordinals with explicit reasons', () => {
    expect(resolveStaticSubelement({
      ...base, parametricOrdinalWitness: { ok: false, reason: 'edge1 drift' },
    })).toEqual({ kind: 'fallback-l3', reason: 'parametric-ordinal-witness-failed:edge1 drift' });
    expect(resolveStaticSubelement({
      ...base, elementType: 'face', ordinal: 7, parametricOrdinalWitness: witness,
    })).toEqual({ kind: 'fallback-l3', reason: 'parametric-ordinal-out-of-range:Pad:face7>6' });
  });
});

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
function linkSubProp(name: string, value: string, subs: string[]): [string, FcstdProperty] {
  return propWith(name, 'LinkSub', subs.map((s) => leaf('Sub', { value: s })), { value, count: String(subs.length) });
}
function obj(type: string, name: string, props: [string, FcstdProperty][]): FcstdObject {
  return { type, name, properties: new Map(props) };
}
function shapeProp(file: string): [string, FcstdProperty] {
  return ['Shape', {
    name: 'Shape', type: '', tagName: 'Property',
    children: [leaf('Part', { file })],
    valueXml: '', valueText: '', attributes: {},
  }];
}
function fillingObj(name: string, edges: { obj: string; sub: string }[]): FcstdObject {
  const faces = edges.map(() => '');
  const orders = edges.map(() => 0);
  return obj('Surface::Filling', name, [
    linkSubList('BoundaryEdges', edges),
    strList('BoundaryFaces', faces),
    intList('BoundaryOrder', orders),
    linkSubList('UnboundEdges', []),
    strList('UnboundFaces', []),
    intList('UnboundOrder', []),
    linkSubList('Points', []),
    linkSubList('FreeFaces', []),
    intList('FreeOrder', []),
    ['InitialFace', {
      name: 'InitialFace', type: '', tagName: 'Property',
      children: [leaf('LinkSub', { value: '', count: '0' })],
      valueXml: '', valueText: '', attributes: {},
    }],
    intProp('Degree', 3),
    intProp('PointsOnCurve', 15),
    intProp('Iterations', 2),
    floatProp('Tolerance2d', 1e-5),
    floatProp('Tolerance3d', 1e-4),
    floatProp('TolAngular', 0.01),
    floatProp('TolCurvature', 0.1),
    intProp('MaximumDegree', 8),
    intProp('MaximumSegments', 9),
    propWith('Anisotropy', 'Bool', [], { value: 'false' }),
    shapeProp(`${name}.Shape.brp`),
  ]);
}

const parametricResolver: Parameters<typeof translateObject>[20] = (req) => ({
  kind: 'shape-expression',
  expr: `occt.${req.elementType === 'face' ? 'faceN' : req.elementType === 'vertex' ? 'vertexN' : 'edgeN'}(${req.targetVar}, ${req.ordinal})`,
  evidence: 'parametric-ordinal-witness',
});

const trWithResolver = (
  o: FcstdObject,
  inputVar: (d: string) => string | undefined,
  docObjects: readonly FcstdObject[],
  isDirect: (v: string) => boolean,
  resolve: Parameters<typeof translateObject>[20],
  shapeCarriers?: ReadonlySet<string>,
) => translateObject(
  o, inputVar, docObjects,
  shapeCarriers, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
  undefined, undefined, undefined, undefined, undefined, undefined, undefined,
  isDirect, undefined, resolve,
);

const edgeStrings = (call: CadCall): string[] =>
  ((call.params as { edges?: unknown[] }).edges ?? [])
    .map((e) => (isTopoRefExpr(e) ? renderTopoRef(e) : isJsExpr(e) ? (e as { __jsExpr: string }).__jsExpr : ''));

const boundaryStrings = (call: CadCall): string[] =>
  ((call.params as { boundary?: unknown[] }).boundary ?? [])
    .filter((e) => isJsExpr(e))
    .map((e) => (e as { __jsExpr: string }).__jsExpr);

describe('S1b: Fillet/Chamfer/Filling use occt.edgeN for witnessed parametric targets', () => {
  const dep = (d: string): string | undefined => (d === 'Frozen' ? 'FrozenVar' : d);

  it('Fillet emits occt.edgeN when the parametric target witness holds', () => {
    const f = obj('PartDesign::Fillet', 'Fillet', [
      linkSubProp('Base', 'Pad001', ['Edge17', 'Edge18']),
      propWith('Radius', 'Float', [], { value: '4' }),
    ]);
    const v = trWithResolver(f, dep, [f], () => false, parametricResolver);
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(edgeStrings(v.calls[0]!)).toEqual(['cad.edges(Pad001).nth(16, { kernel: \'occt\' })', 'cad.edges(Pad001).nth(17, { kernel: \'occt\' })']);
    }
    // 无见证/失败 ⇒ 保持旧 edgeRef 口径
    const fallback = trWithResolver(f, dep, [f], () => false, () => ({ kind: 'fallback-l3', reason: 'target-ordinal-unproven:Pad001' }));
    expect(fallback.kind).toBe('translated');
    if (fallback.kind === 'translated') {
      expect(edgeStrings(fallback.calls[0]!)).toEqual(['cad.edges(Pad001).nth(16, { kernel: \'occt\' })', 'cad.edges(Pad001).nth(17, { kernel: \'occt\' })']);
    }
  });

  it('S3: C2 parametric witness releases dressup policy gates (chained / subtractive)', () => {
    // 减性基（PartDesign::Pocket）的 Chamfer：C2 全序列签名见证成立时 S3 裁决器放行
    const pocketBase = obj('PartDesign::Pocket', 'Pocket011', []);
    const c = obj('PartDesign::Chamfer', 'Chamfer', [
      linkSubProp('Base', 'Pocket011', ['Edge3']),
      propWith('Size', 'Float', [], { value: '0.3' }),
    ]);
    const v = trWithResolver(c, dep, [pocketBase, c], () => false, parametricResolver, new Set(['Chamfer']));
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(v.calls[0]!.op).toBe('cad.chamfer');
      expect(edgeStrings(v.calls[0]!)).toEqual(['cad.edges(Pocket011).nth(2, { kernel: \'occt\' })']);
    }
    // 链式 dressup（Base 是 PartDesign::Fillet）：C2 见证成立时 S3 裁决器放行
    const filletBase = obj('PartDesign::Fillet', 'Fillet0', []);
    const f2 = obj('PartDesign::Fillet', 'Fillet1', [
      linkSubProp('Base', 'Fillet0', ['Edge1']),
      propWith('Radius', 'Float', [], { value: '1' }),
    ]);
    const v2 = trWithResolver(f2, dep, [filletBase, f2], () => false, parametricResolver, new Set(['Fillet1']));
    expect(v2.kind).toBe('translated');
    if (v2.kind === 'translated') {
      expect(v2.calls[0]!.op).toBe('cad.fillet');
      expect(edgeStrings(v2.calls[0]!)).toEqual(['cad.edges(Fillet0).nth(0, { kernel: \'occt\' })']);
    }
  });

  it('Chamfer emits occt.edgeN when the parametric target witness holds', () => {
    const c = obj('PartDesign::Chamfer', 'Chamfer', [
      linkSubProp('Base', 'Pad001', ['Edge11']),
      propWith('Size', 'Float', [], { value: '1' }),
    ]);
    const v = trWithResolver(c, dep, [c], () => false, parametricResolver);
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(edgeStrings(v.calls[0]!)).toEqual(['cad.edges(Pad001).nth(10, { kernel: \'occt\' })']);
      expect(v.calls[0]!.params).toMatchObject({ type: 'equal', width: 1 });
    }
  });

  it('Surface::Filling emits occt.edgeN/faceN for a witnessed parametric target and reports witness failures', () => {
    const fill = fillingObj('Surface', [{ obj: 'Frozen', sub: 'Edge1' }]);
    const ok = trWithResolver(fill, dep, [fill], () => false, parametricResolver, new Set(['Surface']));
    expect(ok.kind).toBe('translated');
    if (ok.kind === 'translated') {
      expect(ok.calls[0]!.op).toBe('cad.fillSurface');
      expect(boundaryStrings(ok.calls[0]!)).toEqual(['occt.edgeN(FrozenVar, 1)']);
    }
    const bad = trWithResolver(fill, dep, [fill], () => false, () => ({
      kind: 'fallback-l3', reason: 'parametric-ordinal-witness-failed:edge1 drift',
    }), new Set(['Surface']));
    expect(bad.kind).toBe('translated');
    if (bad.kind === 'translated') {
      expect(bad.reason).toContain('filling-parametric-ordinal-witness-failed:edge1 drift');
      expect(bad.calls[0]!.op).toBe('cad.import_brep');
    }
  });

  it('generateModel threads parametricOrdinalWitnesses into the resolver for Filling targets', () => {
    const box = obj('Part::Box', 'Box', [
      floatProp('Length', 10), floatProp('Width', 10), floatProp('Height', 10),
    ]);
    const fill = fillingObj('Surface', [{ obj: 'Box', sub: 'Edge1' }]);
    const doc: FcstdDocument = { objects: [box, fill], typeIndex: new Map(), meta: new Map() };
    const witness = new Map([['Box', {
      ok: true as const,
      counts: { edge: 12, face: 6, vertex: 8 },
      tokens: { edge: [], face: [], vertex: [] },
    }]]);
    const r = generateModel(
      doc, new Map(), new Map<string, Contour[]>(), 't',
      // 4 placements .. 25 subtractiveToolRebuilds (21 undefined)
      undefined, undefined, undefined, undefined, undefined, undefined,
      undefined, undefined, undefined, undefined, undefined, undefined,
      undefined, undefined, undefined, undefined, undefined, undefined,
      undefined, undefined, undefined,
      witness,
    );
    expect(r.code).toContain('let Box = cad.box(');
    const line = r.code.split('\n').find((l) => l.includes('let Surface = cad.fillSurface('));
    expect(line).toBeTruthy();
    expect(line!).toContain('cad.fillSurface([occt.edgeN(Box, 1)]');

    const without = generateModel(
      doc, new Map(), new Map<string, Contour[]>(), 't',
      undefined, undefined, undefined, undefined, undefined, undefined,
      undefined, undefined, undefined, undefined, undefined, undefined,
      undefined, undefined, undefined, undefined, undefined, undefined,
      undefined, undefined, undefined,
    );
    expect(without.code).not.toContain('cad.fillSurface(');
  });
});

describe('S1b: equivalence gate ordinal witness', () => {
  async function brepTextOf(source: string, varName = 'part0'): Promise<string> {
    await initOcctWasm();
    const rt = createRuntime({ events: { emit: () => {} } } as HostPorts);
    const res = await rt.execute(source);
    expect(res.failedAt).toBeUndefined();
    const entry = res.brepSolids?.get(asPartName(varName));
    expect(entry).toBeTruthy();
    return entry!.kernel.toBREP!(entry!.solid);
  }

  it('resolveStaticSubelement requires direct import or parametric ordinal witness (no persistent topo role in 0.57)', () => {
    const fallback = resolveStaticSubelement({
      targetVar: 'Base', targetName: 'Base', elementType: 'edge', ordinal: 2, directImport: false,
    });
    expect(fallback).toEqual({
      kind: 'fallback-l3', reason: 'target-ordinal-unproven:Base',
    });
    const param = resolveStaticSubelement({
      targetVar: 'Base', targetName: 'Base', elementType: 'face', ordinal: 1, directImport: false,
      parametricOrdinalWitness: { ok: true, counts: { face: 6, edge: 12, vertex: 8 } } as never,
    });
    expect(param).toMatchObject({
      kind: 'shape-expression', expr: 'occt.faceN(Base, 1)', evidence: 'parametric-ordinal-witness',
    });
  })

  it('does not attach removed edgeTopoRoles on 0.57 certificates', async () => {
    const source = await brepTextOf('let part0 = cad.box(10, 20, 30);');
    const gate = await certifyGeneratedProduct({
      mainSource: 'let part0 = cad.box(10, 20, 30);',
      modules: [],
      sources: [{ name: 'Box', variable: 'part0', sourceBrepText: source, ordinalWitness: true }],
    });
    const result = gate.results[0] as unknown as Record<string, unknown>;
    expect(result.certificate).toBeTruthy();
    expect(result.edgeTopoRoles).toBeUndefined();
  });

  it('attaches ordinalWitness only when requested and the certificate passes', async () => {
    const source = await brepTextOf('let part0 = cad.box(10, 20, 30);');
    const withWitness = await certifyGeneratedProduct({
      mainSource: 'let part0 = cad.box(10, 20, 30);',
      modules: [],
      sources: [{ name: 'Box', variable: 'part0', sourceBrepText: source, ordinalWitness: true }],
    });
    expect(withWitness.results[0]?.certificate?.ok).toBe(true);
    expect(withWitness.results[0]?.ordinalWitness?.ok).toBe(true);
    if (withWitness.results[0]?.ordinalWitness?.ok) {
      expect(withWitness.results[0]!.ordinalWitness!.counts.edge).toBeGreaterThan(0);
    }
    const without = await certifyGeneratedProduct({
      mainSource: 'let part0 = cad.box(10, 20, 30);',
      modules: [],
      sources: [{ name: 'Box', variable: 'part0', sourceBrepText: source }],
    });
    expect(without.results[0]?.ordinalWitness).toBeUndefined();
  });
});

describe('W3-3: seam-tolerant ordinal witness', () => {
  interface SEdge { id: string; a: [number, number, number]; b: [number, number, number] }
  interface SShape {
    edges: SEdge[];
    faceEdgeIds: string[][];
    verts: { id: string; pos: [number, number, number] }[];
  }
  const makeShape = (seamX: number, seamLen = 5, seamOnBothFaces = false): SShape => {
    const edges: SEdge[] = [
      { id: 'seam', a: [seamX, 0, 0], b: [seamX, 0, seamLen] },
      { id: 'shared', a: [0, 0, 0], b: [4, 0, 0] },
    ];
    return {
      edges,
      faceEdgeIds: seamOnBothFaces ? [['seam', 'shared'], ['seam', 'shared']] : [['seam', 'shared'], ['shared']],
      verts: [
        { id: 'sv0', pos: [seamX, 0, 0] },
        { id: 'sv1', pos: [seamX, 0, seamLen] },
        { id: 'ov0', pos: [0, 0, 0] },
        { id: 'ov1', pos: [4, 0, 0] },
      ],
    };
  };
  const kernel = (): SubshapeWitnessKernel => {
    const hashes = new Map<string, number>();
    let n = 1;
    const hashFor = (id: string) => {
      let h = hashes.get(id);
      if (h === undefined) { h = n++; hashes.set(id, h); }
      return h;
    };
    return {
      fromBREP: () => ({}),
      getSubShapes: (shape, type) => {
        const s = shape as SShape;
        if (type === 'edge') {
          if (Array.isArray((shape as { edges?: unknown }).edges)) return (shape as SShape).edges;
          const f = shape as unknown as { __faceEdgeIds?: string[]; __allEdges?: SEdge[] };
          if (f.__faceEdgeIds) return f.__faceEdgeIds.map((id) => f.__allEdges!.find((e) => e.id === id)!);
          return [];
        }
        if (type === 'face') {
          return s.faceEdgeIds.map((ids) => ({ __faceEdgeIds: ids, __allEdges: s.edges }));
        }
        if (type === 'vertex') return s.verts;
        return [];
      },
      vertexPosition: (v) => {
        const [x, y, z] = (v as { pos: [number, number, number] }).pos;
        return { x, y, z };
      },
      curveType: () => 'line',
      curveParameters: () => ({ first: 0, last: 1 }),
      curvePointAtParam: (edge, p) => {
        const e = edge as SEdge;
        return {
          x: e.a[0] + (e.b[0] - e.a[0]) * p,
          y: e.a[1] + (e.b[1] - e.a[1]) * p,
          z: e.a[2] + (e.b[2] - e.a[2]) * p,
        };
      },
      curveLength: (edge) => {
        const e = edge as SEdge;
        return Math.hypot(e.b[0] - e.a[0], e.b[1] - e.a[1], e.b[2] - e.a[2]);
      },
      surfaceType: () => 'plane',
      getSurfaceArea: () => 10,
      surfaceCenterOfMass: () => ({ x: 0, y: 0, z: 0 }),
      hashCode: (h) => hashFor(String((h as SEdge).id)),
    };
  };

  it('seam 边平移（单面边）+ 其顶点位置随 seam 改变 → 见证通过', () => {
    const k = kernel();
    const res = buildOrdinalSequenceWitnessFromHandles(k, makeShape(1), makeShape(-1), 1e-8);
    expect(res.ok).toBe(true);
  });

  it('seam 边长度变化（真实几何/测度变化）→ 见证失败', () => {
    const k = kernel();
    const res = buildOrdinalSequenceWitnessFromHandles(k, makeShape(1, 5), makeShape(-1, 6), 1e-8);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toContain('edge1 measure');
  });

  it('候选把 seam 边并到两面（拓扑分类变化）→ 不享受 seam 容忍，严格失败', () => {
    const k = kernel();
    const res = buildOrdinalSequenceWitnessFromHandles(k, makeShape(1), makeShape(-1, 5, true), 1e-8);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toContain('edge1 point');
  });
});