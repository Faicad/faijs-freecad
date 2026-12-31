import { describe, it, expect } from 'vitest';
import {
  computeDressupScriptMetrics,
  parseBatchCheckArgs,
  resolveBatchTargets,
  resolveBaselineImports,
  resolveFixtureInputPath,
} from './batch-dressup-metrics.js';

describe('W0 batch-dressup metrics (faijs 0.57.1)', () => {
  it('counts OCCT-kernel nth chains, selector queries and geometric exceptions', () => {
    const script = [
      'const a0 = cad.import_brep({ source: "x", asset: "a.brp" });',
      'const __topo_Fillet_0 = cad.edges(Pad).nth(4, { kernel: \'occt\' });',
      'const sel = cad.edges(Body, ">Z and %CIRCLE", { kernel: \'occt\' });',
      'const body = cad.fillet(Pad, { edges: [__topo_Fillet_0], radius: 1 });',
      'const c = cad.chamfer(body, { edges: [sel], distance: 1 });',
      'const gf = occt.faceN(Body, 3);',
      'const ge = occt.edgeN(Body, 2);',
      'const gv = occt.vertexN(Body, 1);',
    ].join('\n');
    const m = computeDressupScriptMetrics(script);
    expect(m.imports).toBe(1);
    expect(m.edgeChains).toBe(2);
    expect(m.selectorSelections).toBe(1);
    expect(m.geomEdgeCalls).toBe(3);
    expect(m.legacyCadGeomCalls).toBe(0);
    expect(m.nthMissingKernel).toBe(0);
    expect(m.fillet).toBe(1);
    expect(m.chamfer).toBe(1);
  });

  it('surfaces old cad.edgeN and kernel-less nth as violations instead of counting them', () => {
    const m = computeDressupScriptMetrics([
      'const e = cad.edges(B).nth(1);',
      'const g = cad.edgeN(B, 1);',
    ].join('\n'));
    expect(m.edgeChains).toBe(0);
    expect(m.nthMissingKernel).toBe(1);
    expect(m.legacyCadGeomCalls).toBe(1);
  });

  it('parses --list/--baseline-json/--out plus positional wanted entries', () => {
    expect(parseBatchCheckArgs([
      '--list', 'out/dressup-batch-list.txt',
      '--baseline-json=out/dressup-head-baseline-057.json',
      '--out', 'out/dressup-batch-1.jsonl',
      'library/074.FCStd',
    ])).toEqual({
      listPath: 'out/dressup-batch-list.txt',
      baselinePath: 'out/dressup-head-baseline-057.json',
      outPath: 'out/dressup-batch-1.jsonl',
      wanted: ['library/074.FCStd'],
    });
    expect(() => parseBatchCheckArgs(['--bogus', 'x'])).toThrow(/unknown option/);
    expect(() => parseBatchCheckArgs(['--list'])).toThrow(/missing value/);
  });

  it('takes the full supplied list (no opHistogram filter) and resolves baseline numbers', () => {
    const census = [
      { rel: 'library/001.FCStd', importBrepCalls: 2 },
      { rel: 'library/074.FCStd', importBrepCalls: 1 },
    ];
    const targets = resolveBatchTargets(census, [
      '# comment',
      'library/001.FCStd',
      'library/074.FCStd',
      'library2/not-in-census.FCStd',
      'library/001.FCStd',
    ], []);
    expect(targets).toEqual([
      { rel: 'library/001.FCStd', censusImport: 2 },
      { rel: 'library/074.FCStd', censusImport: 1 },
      { rel: 'library2/not-in-census.FCStd', censusImport: null },
    ]);
    expect(resolveBatchTargets(census, ['library/001.FCStd', 'library/074.FCStd'], ['library/074.FCStd']))
      .toEqual([{ rel: 'library/074.FCStd', censusImport: 1 }]);
    expect(resolveBatchTargets(census, [], [])).toEqual([
      { rel: 'library/001.FCStd', censusImport: 2 },
      { rel: 'library/074.FCStd', censusImport: 1 },
    ]);
    expect(resolveBaselineImports({ 'library/074.FCStd': 3 }, 'library/074.FCStd')).toBe(3);
    expect(resolveBaselineImports({ 'library/074.FCStd': { importBrepCalls: 4 } }, 'library/074.FCStd')).toBe(4);
    expect(resolveBaselineImports({}, 'library/074.FCStd')).toBeNull();
    expect(resolveFixtureInputPath('library/074.FCStd')).toBe('fixtures/library/074.FCStd');
    expect(resolveFixtureInputPath('library2/073.FCStd')).toBe('fixtures/library2/073.FCStd');
    expect(resolveFixtureInputPath('../library2/073.FCStd')).toBe('fixtures/library2/073.FCStd');
    expect(resolveFixtureInputPath('074.FCStd')).toBe('fixtures/library/074.FCStd');
  });
});
