import { describe, expect, it } from 'vitest';
import { injectRootKeeps, moduleImportVarsByName, pruneSourceToVars, stripBrepTriangulations } from '../scripts/candidate-root-brep.js';

const SAMPLE = `DBRep_DrawableShape

CASCADE Topology V1, (c) Matrix, 2012
Locations 1
1
0 0 0 1 0 0 0 1 0 0 0 1
Curve2ds 1
1 0 0 1 0
Curves 1
1 0 0 0 1 0 0 0 1 0 0 0 1 0 0 0 1 0
Polygon3D 1
1 0 1
0 0 0
1 1 0
PolygonOnTriangulations 1
1 0 1
0 0 0
1 1 0
Surfaces 1
1 0 0 0 1 0 0 0 1 0 0 0 1 0
Triangulations 1
1 0 0
0 0 0 1 0 0 0 1 0
TShapes 3
Ve
1e-07
0 0 0
0 0

Ed
1 1 0
2 1 0
5 1 0
6 1 1 0
7 1 1 1 0

Fa
0 0 0
2 1

0
`;

describe('N4 stripBrepTriangulations', () => {
  it('zeros Polygon3D / triangulation sections but leaves TShapes intact', () => {
    const out = stripBrepTriangulations(SAMPLE);
    expect(out).toContain('Polygon3D 0\n');
    expect(out).toContain('PolygonOnTriangulations 0\n');
    expect(out).toContain('Triangulations 0\n');
    expect(out).not.toContain('\n1 0 1\n0 0 0\n1 1 0');
    // TShapes 保持原样：含可能被误伤为 Vertex 坐标的 `5 x y` / Face 行
    expect(out).toContain('Ve\n1e-07\n0 0 0\n0 0');
    expect(out).toContain('5 1 0\n6 1 1 0\n7 1 1 1 0');
    expect(out).toContain('Fa\n0 0 0\n2 1\n\n0\n');
    expect(out).toContain('Surfaces 1\n1 0 0 0 1 0 0 0 1 0 0 0 1 0\n');
  });

  it('leaves BREP without display-data sections untouched', () => {
    expect(stripBrepTriangulations('header\nTShapes 0\n')).toBe('header\nTShapes 0\n');
  });

  it('handles huge TShapes sections without exceeding V8 argument stack (library/036)', () => {
    const big = `Polygon3D 1\n0\nPolygonOnTriangulations 1\n0\nSurfaces 1\ns\nTriangulations 1\n0\nTShapes 150000\n${'1 0 0\n'.repeat(150_000)}`;
    const out = stripBrepTriangulations(big);
    expect(out.startsWith('Polygon3D 0\nPolygonOnTriangulations 0\nSurfaces 1\ns\nTriangulations 0\nTShapes 150000\n')).toBe(true);
    expect(out.endsWith('1 0 0\n')).toBe(true);
    expect(out.length).toBeLessThan(big.length);
  });
});

describe('N10 pruneSourceToVars', () => {
  const SOURCE = [
    '// header',
    'let a = cad.import_brep({ asset: "A" }); // s1 A',
    'let b = cad.import_brep({ asset: "B" }); // s2 B',
    'let c = cad.union(a, b); // s3 C',
    'let dead = cad.cylinder({ radius: 1, height: 1 }); // s4 Dead',
    'let root = cad.place(c); // s5 Root',
  ].join('\n');

  it('keeps transitive dependencies of runtime roots and drops pass-through branches', () => {
    const out = pruneSourceToVars(SOURCE, new Set(['root']));
    expect(out).not.toBeNull();
    expect(out).toContain('// header');
    expect(out).toContain('let a =');
    expect(out).toContain('let b =');
    expect(out).toContain('let c =');
    expect(out).toContain('let root =');
    expect(out).not.toContain('let dead =');
    // pass-through branch b 未被 root 引用时同样可被裁掉
    const out2 = pruneSourceToVars(SOURCE.replace('let root = cad.place(c)', 'let root = cad.place(a)'), new Set(['root']));
    expect(out2).toContain('let a =');
    expect(out2).not.toContain('let b =');
    expect(out2).not.toContain('let c =');
  });

  it('returns null for multi-line declarations (conservative bail-out)', () => {
    expect(pruneSourceToVars('let a = cad.union(\n  1,\n);\n', new Set(['a']))).toBeNull();
  });

  it('drops stray keep() lines for pruned declarations (library/014)', () => {
    const src = [
      'let a = cad.import_brep({ asset: "A" }); // s1 A',
      'a.keep();',
      'let live = cad.place(a); // s2 Live',
    ].join('\n');
    const out = pruneSourceToVars(src, new Set(['live']));
    expect(out).not.toBeNull();
    expect(out).toContain('let live =');
    expect(out).toContain('let a =');
    expect(out).toContain('a.keep();');
    const out2 = pruneSourceToVars(src.replace('let live = cad.place(a)', 'let live = cad.cylinder({ radius: 1, height: 1 })'), new Set(['live']));
    expect(out2).not.toContain('let a =');
    expect(out2).not.toContain('a.keep();');
  });
});

describe('P3-1 injectRootKeeps (doc-root intermediates)', () => {
  const SOURCE = [
    'let Pad = cad.extrude(Sketch, [0,0,7]); // s1 Pad',
    'let Pocket_cut = cad.extrude(Sketch001, { length: 4.5 }); // s3 Pocket',
    'let Pocket = cad.boolean([Pad], [Pocket_cut], "cut"); // s4 Pocket',
    'let Tail = cad.import_brep({ asset: "T" }); // s7 Tail',
    'let assembly = cad.compound({ members: [Pad, Pocket, Tail] }); // s8',
  ].join('\n');

  it('pins pruned intermediate doc roots with keep() so the runtime does not dispose them (library/011)', () => {
    const pinned = injectRootKeeps(SOURCE, new Set(['Pocket']));
    expect(pinned).toMatch(/let Pocket = [^\n]*\nPocket\.keep\(\);/);
    expect(pinned).not.toContain('Pad.keep();');
    const pruned = pruneSourceToVars(pinned, new Set(['Pocket']));
    expect(pruned).not.toBeNull();
    expect(pruned).toContain('let Pad =');
    expect(pruned).toContain('Pocket.keep();');
    // 聚合 compound 被裁掉后 Pocket 已无后续消费者，keep() 是它留在 brepSolids 里的唯一保障
    expect(pruned).not.toContain('assembly');
  });
});

describe('P3-1 moduleImportVarsByName (Body-module doc roots)', () => {
  it('maps module-local bare imports back to their source object name (qq/尝试9 (1))', () => {
    const main = [
      "import { assembly } from './BodyBottom.faijs'; // module BodyBottom",
      'let product = cad.compound({ members: [assembly] });',
    ].join('\n');
    const body = [
      'let SubtractivePipe003 = cad.import_brep({ asset: "PartShape29" }); // s7 SubtractivePipe003',
      'let BodyBottom__chain_4 = cad.boolean([BodyBottom__chain_3], [SubtractivePipe003], "cut"); // s8 SubtractivePipe003',
    ].join('\n');
    const map = moduleImportVarsByName([main, body]);
    expect(map.get('SubtractivePipe003')).toBe('SubtractivePipe003');
    // 非 bare-import 的布尔行（无 asset、同事同名注释）不登记
    expect(map.size).toBe(1);
  });
});