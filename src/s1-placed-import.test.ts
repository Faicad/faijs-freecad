import { describe, expect, it } from 'vitest';
import { generateModel } from './codegen.js';
import type { FcstdDocument, FcstdObject, FcstdProperty } from './document.js';
import type { Placement } from './placement.js';

function leaf(tag: string, attrs: Record<string, string>): FcstdProperty {
  return { name: tag, type: '', tagName: tag, children: [], attributes: attrs };
}
function prop(name: string, inner: FcstdProperty): [string, FcstdProperty] {
  return [name, {
    name, type: '', tagName: 'Property', children: [inner], attributes: {},
  }];
}
function shapeProp(file: string): [string, FcstdProperty] {
  return prop('Shape', leaf('Part', { file }));
}
function placementProp(p: [number, number, number], q: [number, number, number, number]): [string, FcstdProperty] {
  return prop('Placement', leaf('PropertyPlacement', {
    Px: String(p[0]), Py: String(p[1]), Pz: String(p[2]),
    Q0: String(q[0]), Q1: String(q[1]), Q2: String(q[2]), Q3: String(q[3]),
  }));
}
function filletObj(base: string): FcstdObject {
  const baseProp = prop('Base', {
    name: 'LinkSub', type: '', tagName: 'LinkSub',
    children: [leaf('Sub', { value: 'Edge1' })],
    attributes: { value: base, count: '1' },
  });
  return {
    name: 'Fillet',
    type: 'PartDesign::Fillet',
    properties: new Map([
      baseProp,
      prop('Radius', leaf('Float', { value: '2' })),
      shapeProp('Fillet.Shape.brp'),
    ]),
  };
}

describe('S1a codegen: placed import is accepted only with witness', () => {
  const placement: Placement = { p: [10, 0, 0], q: [0, 0, 0, 1] };
  const target: FcstdObject = {
    name: 'Base',
    type: 'Part::Feature',
    properties: new Map([
      shapeProp('Base.Shape.brp'),
      placementProp(placement.p, placement.q),
    ]),
  };
  const makeDoc = (): FcstdDocument => ({ objects: [target, filletObj('Base')] }) as FcstdDocument;
  const witness = {
    ok: true as const,
    counts: { edge: 2, face: 1, vertex: 2 },
    tokens: { edge: ['e1', 'e2'], face: ['f1'], vertex: ['v1', 'v2'] },
  };

  function gen(withWitness: boolean) {
    const d = makeDoc();
    return generateModel(
      d,
      new Map(),
      new Map(),
      's1',
      new Map([['Base', placement]]),
      new Set(['Base']),
      // 7..25: brokenShapeAssets … subtractiveToolRebuilds
      undefined, undefined, undefined, undefined, undefined,
      undefined, undefined, undefined, undefined, undefined,
      undefined, undefined, undefined, undefined, undefined,
      undefined, undefined, undefined, undefined,
      // 26: placedImportWitnesses
      withWitness ? new Map([['Base', witness]]) : undefined,
    );
  }

  it('emits cad.edgeN on the placed variable without duplicating import_brep', () => {
    const g = gen(true);
    expect(g.code).toContain('cad.place(');
    expect(g.code).toContain('Base__place');
    expect(g.code).toMatch(/cad\.fillet\(Base__place,\s*\{\s*edges:\s*\[cad\.edgeN\(Base__place, 1\)\]/);
    expect(g.code.match(/cad\.import_brep/g)?.length).toBe(1);
  });

  it('falls back to edgeRef without a placed-import witness', () => {
    const g = gen(false);
    expect(g.code).not.toMatch(/cad\.edgeN\(Base__place/);
    expect(g.code).toContain('cad.edgeRef(Base__place, 1)');
  });
});