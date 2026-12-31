import { describe, it, expect } from 'vitest';
import {
  topoRef,
  isTopoRefExpr,
  renderTopoRef,
  parseTopoRefText,
  topologySlotError,
  collectTopoRefs,
  rewriteTopoRefBases,
  hasForbiddenTopologySlotCallText,
} from './topology-ref.js';

describe('faijs 0.57 topology reference IR', () => {
  it('renders structured refs as 0-based selection chains and parses them back', () => {
    const edge = topoRef('edge', 'Base', 17, true);
    expect(renderTopoRef(edge)).toBe('cad.edges(Base).nth(16, { kernel: \'occt\' })');
    expect(parseTopoRefText('cad.edges(Base).nth(16, { kernel: \'occt\' })')).toEqual({ kind: 'edge', baseVar: 'Base', ordinal: 17 });
    expect(renderTopoRef(topoRef('face', 'Pad', 3, false))).toBe('cad.faces(Pad).nth(2, { kernel: \'occt\' })');
    expect(parseTopoRefText('cad.faces(Pad).nth(2, { kernel: \'occt\' })')).toEqual({ kind: 'face', baseVar: 'Pad', ordinal: 3 });
    expect(parseTopoRefText('cad.vertices(V).nth(0, { kernel: \'occt\' })')).toEqual({ kind: 'vertex', baseVar: 'V', ordinal: 1 });
    expect(parseTopoRefText('cad.edgeRef(Base, 17)')).toBeUndefined();
    expect(parseTopoRefText('cad.edges(Base).nth(-1, { kernel: \'occt\' })')).toBeUndefined();
    expect(parseTopoRefText('cad.edges(Base).nth(16)')).toBeUndefined();
  });

  it('validates topology slots against legacy/geometric expressions', () => {
    expect(topologySlotError(topoRef('edge', 'B', 1, true), 'edge', 'edges')).toBeUndefined();
    expect(topologySlotError([topoRef('edge', 'B', 1, true)], 'edge', 'edges')).toBeUndefined();
    expect(topologySlotError('|Z', 'edge', 'edges')).toBeUndefined();
    expect(topologySlotError(topoRef('face', 'B', 1, false), 'edge', 'edges'))
      .toBe('topology-slot-kind-mismatch:edges:face');
    expect(topologySlotError('occt.edgeN(B, 1)', 'edge', 'edges'))
      .toBe('topology-slot-geometric-shape:edges');
    expect(topologySlotError('cad.edgeN(B, 1)', 'edge', 'edges'))
      .toBe('topology-slot-legacy-api:edges');
    expect(topologySlotError('cad.edgeRef(B, 1)', 'edge', 'edges'))
      .toBe('topology-slot-legacy-api:edges');
    expect(topologySlotError({ __jsExpr: 'occt.faceN(B, 1)' }, 'edge', 'edges'))
      .toBe('topology-slot-geometric-shape:edges');
    expect(topologySlotError('B', 'edge', 'edges')).toBeUndefined(); // selector-like string allowed
    expect(topologySlotError({ __jsExpr: 'someShape' }, 'edge', 'edges'))
      .toBe('topology-slot-non-entity:edges');
    expect(topologySlotError([], 'face', 'openFaces')).toBe('topology-slot-empty:openFaces');
    expect(topologySlotError(undefined, 'face', 'upTo')).toBe('topology-slot-empty:upTo');
  });

  it('collects and rewrites nested base variables', () => {
    const value = {
      edges: [topoRef('edge', 'A', 1, true)],
      nested: { upTo: topoRef('face', 'A', 2, false) },
    };
    expect(collectTopoRefs(value).map((r) => r.kind)).toEqual(['edge', 'face']);
    const rewritten = rewriteTopoRefBases(value, 'Chain');
    expect(rewritten.edges[0]!.baseVar).toBe('Chain');
    expect(rewritten.nested.upTo.baseVar).toBe('Chain');
    expect(isTopoRefExpr(rewritten.nested.upTo)).toBe(true);
    expect(hasForbiddenTopologySlotCallText('cad.topo(...)')).toBe(true);
  });
});
