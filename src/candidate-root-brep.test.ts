import { describe, expect, it } from 'vitest';
import { stripBrepTriangulations } from '../scripts/candidate-root-brep.js';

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