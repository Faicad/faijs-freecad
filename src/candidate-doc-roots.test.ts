import { describe, expect, it } from 'vitest';
import { resolveCandidateDocRoots } from './candidate-doc-roots.js';
import type { FcstdDocument, FcstdObject, FcstdProperty } from './document.js';

function prop(name: string, children: FcstdProperty['children']): FcstdProperty {
  return { name, type: '', tagName: 'Property', children, valueXml: '', valueText: '', attributes: {} };
}
function shapeFile(name: string): FcstdProperty {
  return prop('Shape', [{
    name: 'Shape', type: '', tagName: 'Part', children: [],
    valueXml: '', valueText: '', attributes: { file: name },
  }]);
}
function sketch(name: string, file: string): FcstdObject {
  return { type: 'Sketcher::SketchObject', name, properties: new Map([['Shape', shapeFile(file)]]) };
}
function pad(name: string): FcstdObject {
  return { type: 'PartDesign::Pad', name, properties: new Map() };
}
function docOf(...objects: FcstdObject[]): FcstdDocument {
  return { objects, typeIndex: new Map(), meta: new Map() };
}
function brep(tokens: string[]): Uint8Array {
  return new TextEncoder().encode(`DBRep_DrawableShape\n\nCASCADE Topology V1\n${tokens.join('\n')}\n`);
}

describe('N3 resolveCandidateDocRoots', () => {
  it('sketch2d fallback keeps saved sketches with edges or vertices (truth pick_sketch_roots)', () => {
    expect(resolveCandidateDocRoots(
      docOf(sketch('Sketch', 'Sketch.Shape.brp'), sketch('Sketch001', 'Sketch001.Shape.brp')),
      { 'Sketch.Shape.brp': brep(['Ed', 'Ve']), 'Sketch001.Shape.brp': brep([]) },
    )).toEqual(['Sketch']);
  });

  it('sketch with 0-byte or no-topology Shape is not a fallback root; empty result is undefined', () => {
    expect(resolveCandidateDocRoots(
      docOf(sketch('Sketch', 'Sketch.Shape.brp')),
      { 'Sketch.Shape.brp': new Uint8Array(0) },
    )).toBeUndefined();
    expect(resolveCandidateDocRoots(
      docOf(sketch('Sketch', 'Sketch.Shape.brp')),
      { 'Sketch.Shape.brp': brep([]) },
    )).toBeUndefined();
  });

  it('legacy multi-PartDesign chain without container stays on terminal heuristic (runtime dedup)', () => {
    const doc = docOf(pad('Pad'), pad('Pad001'));
    // pad objects have no references: both are static roots, no container ⇒ skip.
    expect(resolveCandidateDocRoots(doc, {})).toBeUndefined();
  });
});