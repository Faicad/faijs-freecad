import { describe, it, expect } from 'vitest';
import { collectStaticImportOnlyVariables } from './codegen.js';

describe('collectStaticImportOnlyVariables', () => {
  it('recognises direct cad.import_brep and plain alias chains', () => {
    const code = [
      'let Boolean = cad.import_brep({ asset: "Boolean.Shape" }); // s0 Boolean',
      'let assembly = Boolean; // s? Body terminal',
      'let Sketch = cad.createSketch({});',
      'let Revolution = cad.revolve({ profile: Sketch });',
    ].join('\n');
    const pure = collectStaticImportOnlyVariables([code]);
    expect(pure.has('Boolean')).toBe(true);
    expect(pure.has('assembly')).toBe(true);
    expect(pure.has('Sketch')).toBe(false);
    expect(pure.has('Revolution')).toBe(false);
  });

  it('does not treat a parametric op or unrelated alias as a frozen import', () => {
    const code = [
      'let Pad = cad.extrude({ sketch: Sketch });',
      'let copy = Pad;',
    ].join('\n');
    const pure = collectStaticImportOnlyVariables([code]);
    expect(pure.has('Pad')).toBe(false);
    expect(pure.has('copy')).toBe(false);
  });
});
