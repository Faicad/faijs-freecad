import { describe, expect, it } from 'vitest';
import { detectStaleBodyShapes } from './body-stale-shape.js';
import type { FcstdObject, FcstdProperty } from './document.js';

function prop(key: string, childTag: string, attrs: Record<string, string>): FcstdProperty {
  return {
    name: key, type: '', tagName: key, children: [
      { name: '', type: '', tagName: childTag, children: [], attributes: attrs },
    ], attributes: {},
  };
}

function obj(name: string, type: string, props: Record<string, [string, Record<string, string>]>): FcstdObject {
  return {
    name,
    type,
    properties: new Map(Object.entries(props).map(([k, [tag, attrs]]) => [k, prop(k, tag, attrs)])),
  };
}

function brep(surfaces: number, curves: number): string {
  return `CASCADE Topology V1, (c) Matra-Datavision\nLocations 1\nSurfaces ${surfaces}\nCurves ${curves}\n`;
}

describe('detectStaleBodyShapes (H5功放 Body002/Body003)', () => {
  it('selects Body.Shape when cached BREP has strictly fewer Surfaces and Curves than Tip', () => {
    const objects = [
      obj('Body002', 'PartDesign::Body', {
        Shape: ['Part', { file: 'PartShape144.brp' }],
        Tip: ['Link', { value: 'Fillet018' }],
      }),
      obj('Fillet018', 'PartDesign::Fillet', { Shape: ['Part', { file: 'PartShape161.brp' }] }),
    ];
    const brps: Record<string, string> = {
      'PartShape144.brp': brep(9, 15),
      'PartShape161.brp': brep(10, 19),
    };
    const found = detectStaleBodyShapes(objects, (f) => brps[f]);
    expect([...found.entries()]).toEqual([['Body002', 'PartShape144']]);
  });

  it('does not fire when Body.Shape has more or equal geometry counts than Tip', () => {
    const objects = [
      obj('Body001', 'PartDesign::Body', {
        Shape: ['Part', { file: 'PartShape131.brp' }],
        Tip: ['Link', { value: 'Fillet016' }],
      }),
      obj('Fillet016', 'PartDesign::Fillet', { Shape: ['Part', { file: 'PartShape143.brp' }] }),
    ];
    const brps: Record<string, string> = {
      'PartShape131.brp': brep(7, 10),
      'PartShape143.brp': brep(6, 10),
    };
    expect(detectStaleBodyShapes(objects, (f) => brps[f]).size).toBe(0);
  });

  it('does not fire on missing Tip/Shape assets or non-Body types', () => {
    const objects = [
      obj('Cut', 'Part::Cut', { Shape: ['Part', { file: 'A.brp' }], Tip: ['Link', { value: 'B' }] }),
      obj('Body', 'PartDesign::Body', { Shape: ['Part', { file: 'A.brp' }] }),
      obj('Body001', 'PartDesign::Body', {
        Shape: ['Part', { file: 'A.brp' }],
        Tip: ['Link', { value: 'Missing' }],
      }),
    ];
    const brps: Record<string, string> = { 'A.brp': brep(1, 2), 'B.brp': brep(9, 9) };
    expect(detectStaleBodyShapes(objects, (f) => brps[f]).size).toBe(0);
  });
});
