/**
 * S2（docs/plans/2026-12-29-static-subelement-edge-lineage-plan.md §4）：
 * PartDesign::ShapeBinder / SubShapeBinder 的整对象克隆与单一显式子元素
 * 经 StaticSubelementVerdict 发射；无法静态证明的形态显式回退 L3′。
 */
import { describe, expect, it } from 'vitest';
import {
  translateObject,
  isWhitelisted,
  propLinkSubEntries,
} from './feature-translate.js';
import type { FcstdObject, FcstdProperty } from './document.js';
import type { StaticSubelementRequest } from './static-subelement-resolver.js';

function propWith(name: string, tagName: string, children: FcstdProperty[], attrs: Record<string, string> = {}): [string, FcstdProperty] {
  return [name, {
    name, type: '', tagName: 'Property',
    children: [{
      name: tagName, type: '', tagName, children,
      valueXml: '', valueText: '', attributes: attrs,
    }],
    valueXml: '', valueText: '', attributes: {},
  }];
}
function leaf(tag: string, attrs: Record<string, string>): FcstdProperty {
  return { name: tag, type: '', tagName: tag, children: [], valueXml: '', valueText: '', attributes: attrs };
}
function linkSubList(entries: { obj: string; sub?: string }[]): [string, FcstdProperty] {
  return propWith('Support', 'LinkSubList', entries.map((e) => leaf('Link', {
    obj: e.obj, ...(e.sub !== undefined ? { sub: e.sub } : {}),
  })), { count: String(entries.length) });
}
function xlinkSubList(name: string, attrs: Record<string, string>, subs?: string[]): [string, FcstdProperty] {
  const link = subs
    ? leaf('XLink', { name, ...attrs, count: String(subs.length) })
    : leaf('XLink', { name, ...attrs });
  if (subs) link.children = subs.map((s) => leaf('Sub', { value: s }));
  return propWith('Support', 'XLinkSubList', [link], { count: '1' });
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
function boolProp(name: string, value: boolean): [string, FcstdProperty] {
  return propWith(name, 'Bool', [], { value: String(value) });
}
function intProp(name: string, value: number): [string, FcstdProperty] {
  return propWith(name, 'Integer', [], { value: String(value) });
}
function linkProp(name: string, value: string): [string, FcstdProperty] {
  return propWith(name, 'Link', [], { value });
}

const shapeExpressionResolver: Parameters<typeof translateObject>[20] = (req) => ({
  kind: 'shape-expression',
  expr: `cad.${req.elementType === 'face' ? 'faceN' : req.elementType === 'vertex' ? 'vertexN' : 'edgeN'}(${req.targetVar}, ${req.ordinal})`,
  evidence: 'direct-import-ordinal',
});
const fallbackResolver: Parameters<typeof translateObject>[20] = () => ({
  kind: 'fallback-l3', reason: 'target-ordinal-unproven:Pad001',
});

const tr = (
  o: FcstdObject,
  inputVar: (d: string) => string | undefined,
  docObjects: readonly FcstdObject[],
  resolve: Parameters<typeof translateObject>[20],
  shapeCarriers?: ReadonlySet<string>,
  binderEdgeOnly?: ReadonlySet<string>,
  binderWholeProof?: ReadonlySet<string>,
) => translateObject(
  o, inputVar, docObjects,
  shapeCarriers, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
  undefined, undefined, undefined, undefined, undefined, undefined, undefined,
  () => false, undefined, resolve, undefined, binderEdgeOnly, binderWholeProof,
);

const dep = (d: string): string | undefined => (d === 'Body' ? 'Body_out' : d);

describe('S2: Binder Support parsing', () => {
  it('parses LinkSubList Link obj/sub and XLinkSubList XLink name/sub', () => {
    const a = obj('PartDesign::ShapeBinder', 'SB', [linkSubList([{ obj: 'Pocket003', sub: 'Edge184' }])]);
    expect(propLinkSubEntries(a, 'Support')).toEqual([
      { obj: 'Pocket003', sub: 'Edge184', container: 'LinkSubList' },
    ]);
    const b = obj('PartDesign::SubShapeBinder', 'Binder', [xlinkSubList('Body', { sub: 'Pad005.Edge9' })]);
    expect(propLinkSubEntries(b, 'Support')).toEqual([
      { obj: 'Body', sub: 'Pad005.Edge9', container: 'LinkSubList' },
    ]);
    const c = obj('PartDesign::SubShapeBinder', 'Binder', [
      xlinkSubList('Body', {}, ['Fillet002.Edge11', 'Fillet002.Edge9']),
    ]);
    expect(propLinkSubEntries(c, 'Support')?.map((e) => e.sub)).toEqual(['Fillet002.Edge11', 'Fillet002.Edge9']);
  });
});

describe('S2: PartDesign::ShapeBinder translation', () => {
  it('is whitelisted', () => {
    expect(isWhitelisted('PartDesign::ShapeBinder')).toBe(true);
    expect(isWhitelisted('PartDesign::SubShapeBinder')).toBe(true);
  });

  it('emits cad.clone for a whole-object Support', () => {
    const sb = obj('PartDesign::ShapeBinder', 'ShapeBinder', [linkSubList([{ obj: 'Chamfer' }]), shapeProp('ShapeBinder.Shape.brp')]);
    const v = tr(sb, dep, [sb], fallbackResolver, new Set(['ShapeBinder']));
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(v.calls).toEqual([{ out: 'ShapeBinder', op: 'cad.clone', source: 'ShapeBinder', inputs: ['Chamfer'], params: {} }]);
      expect(v.reason).toBe('shapebinder-whole-object-clone');
    }
  });

  it('falls back for a whole-object Sketch Support (sketch variable frame differs)', () => {
    const sketch = obj('Sketcher::SketchObject', 'Sketch', []);
    const sb = obj('PartDesign::ShapeBinder', 'ShapeBinder', [linkSubList([{ obj: 'Sketch' }]), shapeProp('ShapeBinder.Shape.brp')]);
    const v = tr(sb, dep, [sketch, sb], fallbackResolver, new Set(['ShapeBinder']));
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(v.calls[0]?.op).toBe('cad.import_brep');
      expect(v.reason).toContain('binder-sketch-whole-unsupported');
    }
  });

  it('emits occt.faceN when StaticSubelementVerdict proves the ordinal', () => {
    const sb = obj('PartDesign::ShapeBinder', 'ShapeBinder', [linkSubList([{ obj: 'Pocket003', sub: 'Face56' }]), shapeProp('ShapeBinder.Shape.brp')]);
    const reqs: StaticSubelementRequest[] = [];
    const resolver: Parameters<typeof translateObject>[20] = (req) => {
      reqs.push(req);
      return shapeExpressionResolver!(req);
    };
    const v = tr(sb, dep, [sb], resolver, new Set(['ShapeBinder']));
    expect(reqs).toEqual([{ targetVar: 'Pocket003', targetName: 'Pocket003', elementType: 'face', ordinal: 56, directImport: false }]);
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(v.calls).toEqual([{
        out: 'ShapeBinder', op: 'occt.faceN', source: 'ShapeBinder', inputs: ['Pocket003'], literals: [56], params: {},
      }]);
      expect(v.reason).toBe('shapebinder-subshape-direct-import-ordinal');
    }
  });

  it('falls back with the resolver reason when no ordinal witness exists', () => {
    const sb = obj('PartDesign::ShapeBinder', 'ShapeBinder', [linkSubList([{ obj: 'Pad001', sub: 'Edge7' }]), shapeProp('ShapeBinder.Shape.brp')]);
    const v = tr(sb, dep, [sb], fallbackResolver, new Set(['ShapeBinder']));
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(v.calls[0]?.op).toBe('cad.import_brep');
      expect(v.reason).toContain('binder-subshape-unproven:target-ordinal-unproven:Pad001');
    }
  });

  it('expands multi-support / multi-sub Support into clone/edgeN members + compound', () => {
    const empty = obj('PartDesign::ShapeBinder', 'SB0', [linkSubList([]), shapeProp('SB0.Shape.brp')]);
    const v0 = tr(empty, dep, [empty], shapeExpressionResolver, new Set(['SB0']));
    expect(v0.kind === 'translated' && v0.reason).toContain('binder-empty-support');

    const multi = obj('PartDesign::ShapeBinder', 'SB1', [linkSubList([{ obj: 'A' }, { obj: 'B' }]), shapeProp('SB1.Shape.brp')]);
    const v1 = tr(multi, dep, [multi], shapeExpressionResolver, new Set(['SB1']));
    expect(v1.kind).toBe('translated');
    if (v1.kind === 'translated') {
      expect(v1.reason).toBe('shapebinder-multi-compound:2');
      expect(v1.calls.map((c) => c.op)).toEqual(['cad.clone', 'cad.clone', 'cad.compound']);
      expect(v1.calls[2]).toMatchObject({
        out: 'SB1', op: 'cad.compound', inputs: ['SB1__m0', 'SB1__m1'],
        params: { members: ['SB1__m0', 'SB1__m1'] },
      });
    }

    const subMulti = obj('PartDesign::ShapeBinder', 'SB2', [linkSubList([{ obj: 'A', sub: 'Face1/Face2' }]), shapeProp('SB2.Shape.brp')]);
    const v2 = tr(subMulti, dep, [subMulti], shapeExpressionResolver, new Set(['SB2']));
    expect(v2.kind).toBe('translated');
    if (v2.kind === 'translated') {
      expect(v2.reason).toBe('shapebinder-multi-compound:2');
      expect(v2.calls.map((c) => c.op)).toEqual(['occt.faceN', 'occt.faceN', 'cad.compound']);
      expect(v2.calls[0]).toMatchObject({ out: 'SB2__m0', literals: [1] });
      expect(v2.calls[1]).toMatchObject({ out: 'SB2__m1', literals: [2] });
      expect(v2.calls[2]).toMatchObject({
        params: { members: ['SB2__m0', 'SB2__m1'] },
      });
    }
  });

  it('resolves a Body sub-path only when the owner is Body.Tip', () => {
    const pad = obj('PartDesign::Pad', 'Pad005', []);
    const body = obj('PartDesign::Body', 'Body', [linkProp('Tip', 'Pad005')]);
    const sb = obj('PartDesign::ShapeBinder', 'ShapeBinder', [
      xlinkSubList('Body', { sub: 'Pad005.Edge9' }), shapeProp('ShapeBinder.Shape.brp'),
    ]);
    const reqs: StaticSubelementRequest[] = [];
    const resolver: Parameters<typeof translateObject>[20] = (req) => {
      reqs.push(req);
      return shapeExpressionResolver!(req);
    };
    const v = tr(sb, dep, [pad, body, sb], resolver, new Set(['ShapeBinder']));
    expect(reqs[0]).toMatchObject({ targetVar: 'Body_out', targetName: 'Body', elementType: 'edge', ordinal: 9 });
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(v.calls[0]).toMatchObject({ out: 'ShapeBinder', op: 'occt.edgeN', inputs: ['Body_out'], literals: [9] });
    }

    const notTip = obj('PartDesign::ShapeBinder', 'ShapeBinder2', [
      xlinkSubList('Body', { sub: 'Pad004.Edge9' }), shapeProp('ShapeBinder2.Shape.brp'),
    ]);
    const v2 = tr(notTip, dep, [pad, body, notTip], resolver, new Set(['ShapeBinder2']));
    expect(v2.kind).toBe('translated');
    if (v2.kind === 'translated') {
      expect(v2.calls[0]?.op).toBe('cad.import_brep');
      expect(v2.reason).toContain('binder-subpath-not-body-tip');
    }
  });
});

describe('S2: PartDesign::SubShapeBinder translation', () => {
  it('falls back for MakeFace=true edge selection (static face-vs-wire undecidable)', () => {
    const pad = obj('PartDesign::Pad', 'Pad005', []);
    const body = obj('PartDesign::Body', 'Body', [linkProp('Tip', 'Pad005')]);
    const sb = obj('PartDesign::SubShapeBinder', 'Binder', [
      xlinkSubList('Body', { sub: 'Pad005.Edge9' }),
      boolProp('MakeFace', true), shapeProp('Binder.Shape.brp'),
    ]);
    const v = tr(sb, dep, [pad, body, sb], shapeExpressionResolver, new Set(['Binder']));
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(v.calls[0]?.op).toBe('cad.import_brep');
      expect(v.reason ?? '').toContain('subshapebinder-makeface-edge-unsupported');
    }
  });

  it('allows MakeFace=true edge selection only when binder shape is proven edge-only', () => {
    const pad = obj('PartDesign::Pad', 'Pad005', []);
    const body = obj('PartDesign::Body', 'Body', [linkProp('Tip', 'Pad005')]);
    const sb = obj('PartDesign::SubShapeBinder', 'Binder', [
      xlinkSubList('Body', { sub: 'Pad005.Edge9' }),
      boolProp('MakeFace', true), shapeProp('Binder.Shape.brp'),
    ]);
    // No conversion-time edge-only proof ⇒ still falls back.
    const v0 = tr(sb, dep, [pad, body, sb], shapeExpressionResolver, new Set(['Binder']));
    expect(v0.kind === 'translated' && v0.reason).toContain('subshapebinder-makeface-edge-unsupported');
    // Proven edge-only saved .brp ⇒ single edge emission.
    const v1 = tr(sb, dep, [pad, body, sb], shapeExpressionResolver, new Set(['Binder']), new Set(['Binder']));
    expect(v1.kind).toBe('translated');
    if (v1.kind === 'translated') {
      expect(v1.calls[0]).toMatchObject({ out: 'Binder', op: 'occt.edgeN', inputs: ['Body_out'], literals: [9] });
      expect(v1.reason).toBe('subshapebinder-subshape-direct-import-ordinal');
    }
    // Multi edge selection with proof emits intermediate edgeN members + compound.
    const sb2 = obj('PartDesign::SubShapeBinder', 'Binder2', [
      xlinkSubList('Body', {}, ['Pad005.Edge9', 'Pad005.Edge10']),
      boolProp('MakeFace', true), shapeProp('Binder2.Shape.brp'),
    ]);
    const v2 = tr(sb2, dep, [pad, body, sb2], shapeExpressionResolver, new Set(['Binder2']), new Set(['Binder2']));
    expect(v2.kind).toBe('translated');
    if (v2.kind === 'translated') {
      expect(v2.reason).toBe('subshapebinder-multi-compound:2');
      expect(v2.calls.map((c) => c.op)).toEqual(['occt.edgeN', 'occt.edgeN', 'cad.compound']);
    }
  });

  it('allows MakeFace=true whole-object only when conversion-time whole-clone proof exists', () => {
    const sb = obj('PartDesign::SubShapeBinder', 'Binder', [
      xlinkSubList('Proj', {}),
      boolProp('MakeFace', true), shapeProp('Binder.Shape.brp'),
    ]);
    const v0 = tr(sb, dep, [sb], shapeExpressionResolver, new Set(['Binder']), undefined, new Set());
    expect(v0.kind === 'translated' && v0.reason).toContain('subshapebinder-makeface-whole-unsupported');
    const v1 = tr(sb, dep, [sb], shapeExpressionResolver, new Set(['Binder']), undefined, new Set(['Binder']));
    expect(v1.kind).toBe('translated');
    if (v1.kind === 'translated') {
      expect(v1.calls[0]).toMatchObject({ out: 'Binder', op: 'cad.clone', inputs: ['Proj'] });
      expect(v1.reason).toBe('subshapebinder-whole-object-clone');
    }
    const multi = obj('PartDesign::SubShapeBinder', 'Binder2', [
      xlinkSubList('A', {}, []),
      boolProp('MakeFace', true), shapeProp('Binder2.Shape.brp'),
    ]);
    // Rebuild as LinkSubList with two whole targets, since xlinkSubList only emits one link.
    const entries = propWith('Support', 'LinkSubList', [
      leaf('Link', { obj: 'A' }),
      leaf('Link', { obj: 'B' }),
    ], { count: '2' });
    multi.properties.set(entries[0], entries[1]);
    const v2 = tr(multi, dep, [multi], shapeExpressionResolver, new Set(['Binder2']), undefined, new Set(['Binder2']));
    expect(v2.kind).toBe('translated');
    if (v2.kind === 'translated') {
      expect(v2.reason).toBe('subshapebinder-multi-compound:2');
      expect(v2.calls.map((c) => c.op)).toEqual(['cad.clone', 'cad.clone', 'cad.compound']);
    }
  });

  it('emits occt.faceN for MakeFace=true face selection through the resolver', () => {
    const clone = obj('PartDesign::Boolean', 'Clone004', []);
    const body = obj('PartDesign::Body', 'Body', [linkProp('Tip', 'Clone004')]);
    const sb = obj('PartDesign::SubShapeBinder', 'Binder', [
      xlinkSubList('Body', { sub: 'Clone004.Face3' }),
      boolProp('MakeFace', true), shapeProp('Binder.Shape.brp'),
    ]);
    const v = tr(sb, dep, [clone, body, sb], shapeExpressionResolver, new Set(['Binder']));
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(v.calls[0]).toMatchObject({ out: 'Binder', op: 'occt.faceN', inputs: ['Body_out'], literals: [3] });
      expect(v.reason).toBe('subshapebinder-subshape-direct-import-ordinal');
    }
  });

  it('emits cad.clone for MakeFace=false whole-object Support and rejects non-default BindMode', () => {
    const sb = obj('PartDesign::SubShapeBinder', 'Binder', [
      xlinkSubList('Body', { ...{ sub: '' } }),
      boolProp('MakeFace', false), shapeProp('Binder.Shape.brp'),
    ]);
    const v = tr(sb, dep, [sb], shapeExpressionResolver, new Set(['Binder']));
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(v.calls[0]).toMatchObject({ out: 'Binder', op: 'cad.clone', inputs: ['Body_out'] });
      expect(v.reason).toBe('subshapebinder-whole-object-clone');
    }
    const badMode = obj('PartDesign::SubShapeBinder', 'Binder2', [
      xlinkSubList('Body', { sub: 'Pad005.Face1' }),
      boolProp('MakeFace', false), intProp('BindMode', 1), shapeProp('Binder2.Shape.brp'),
    ]);
    const v2 = tr(badMode, dep, [badMode], shapeExpressionResolver, new Set(['Binder2']));
    expect(v2.kind).toBe('translated');
    if (v2.kind === 'translated') expect(v2.reason).toContain('subshapebinder-bindmode-unsupported:1');
  });
});