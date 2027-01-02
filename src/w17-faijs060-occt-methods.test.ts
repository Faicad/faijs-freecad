import { describe, it, expect } from 'vitest';
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';

/**
 * W17：faijs 0.60.0 / occt-wasm 5.33.1 新增公开内核方法的实机探针。
 *
 * 6 个新增公开方法（用户口径的“5 个”不含 isDegenerate 这类挂到
 * BrepEngineApi 适配面的方法，此处按 occt-wasm index.d.ts 实际导出记录）：
 * - isDegenerate         极点/锥顶退化边精确标记（已接入 equivalence-gate 见证）
 * - shapeTolerance       vertex/edge/face 存储容差（mm）
 * - wireEdgesOnFace      按面边界遍历顺序返回 wire 的边使用
 * - curveOnSurfaceData   读 edge 在 face 上的 pcurve（2D z=0 编码）
 * - interpolateUVCurveOnSurface  在面上按 UV 点插值出带 pcurve 的边
 * - closestPoints        两形状最近点与距离
 */
interface ProbeKernel {
  makeBox(dx: number, dy: number, dz: number): unknown;
  makeSphere(radius: number): unknown;
  makeCone(r1: number, r2: number, height: number): unknown;
  translate(shape: unknown, dx: number, dy: number, dz: number): unknown;
  getSubShapes(shape: unknown, type: 'face' | 'edge' | 'vertex' | 'wire'): unknown[];
  outerWire(face: unknown): unknown;
  uvBounds(face: unknown): { uMin: number; uMax: number; vMin: number; vMax: number };
  getLength(shape: unknown): number;
  curveType(shape: unknown): string;
  isNull(shape: unknown): boolean;
  isDegenerate(edge: unknown): boolean;
  shapeTolerance(shape: unknown): number;
  wireEdgesOnFace(wire: unknown, face: unknown): unknown[];
  curveOnSurfaceData(edge: unknown, face: unknown): { kind: string; point: { x: number; y: number; z: number } };
  closestPoints(a: unknown, b: unknown): {
    distance: number;
    pointOnA: { x: number; y: number; z: number };
    pointOnB: { x: number; y: number; z: number };
  };
  interpolateUVCurveOnSurface(
    face: unknown,
    points2d: Array<{ u: number; v: number }>,
  ): unknown;
}

describe('W17 faijs 0.60 / occt-wasm 5.33 new kernel methods', () => {
  it('probes the six new public methods on planar and degenerate geometry', async () => {
    const k = (await initOcctWasm()) as unknown as ProbeKernel;
    const box = k.makeBox(10, 20, 30);
    const face = k.getSubShapes(box, 'face')[0];
    const wire = k.outerWire(face);

    // wireEdgesOnFace：盒面边界 4 条边，顺序遍历且都不是退化边。
    const wireEdges = k.wireEdgesOnFace(wire, face);
    expect(wireEdges).toHaveLength(4);
    expect(wireEdges.every((e) => k.isDegenerate(e) === false)).toBe(true);

    // shapeTolerance：vertex/edge/face 返回正的有限 mm 容差。
    expect(k.shapeTolerance(face)).toBeGreaterThan(0);
    expect(k.shapeTolerance(wireEdges[0])).toBeGreaterThan(0);
    const vertex = k.getSubShapes(wireEdges[0], 'vertex')[0];
    expect(k.shapeTolerance(vertex)).toBeGreaterThan(0);

    // curveOnSurfaceData：平面面上的边界边 pcurve 为精确 line。
    const pcurve = k.curveOnSurfaceData(wireEdges[0], face);
    expect(pcurve.kind).toBe('line');
    expect(Number.isFinite(pcurve.point.x)).toBe(true);
    expect(Number.isFinite(pcurve.point.y)).toBe(true);
    expect(pcurve.point.z).toBe(0);

    // closestPoints：平移 50 的两个盒体最近距离 40（10 宽盒：x=10 与 x=50）。
    const moved = k.translate(box, 50, 0, 0);
    const cp = k.closestPoints(box, moved);
    expect(cp.distance).toBeCloseTo(40, 9);
    expect(cp.pointOnA.x).toBeCloseTo(10, 9);
    expect(cp.pointOnB.x).toBeCloseTo(50, 9);

    // interpolateUVCurveOnSurface：平面面 UV 对角线上插值出可测长曲线。
    const uv = k.uvBounds(face);
    const edge = k.interpolateUVCurveOnSurface(face, [
      { u: uv.uMin, v: uv.vMin },
      { u: (uv.uMin + uv.uMax) / 2, v: (uv.vMin + uv.vMax) / 2 },
      { u: uv.uMax, v: uv.vMax },
    ]);
    expect(k.isNull(edge)).toBe(false);
    expect(k.getLength(edge)).toBeGreaterThan(0);
    expect(k.curveType(edge)).toBe('bspline');

    // isDegenerate：球面两极退化边被精确标记（长度启发式同时为 0）。
    const sphere = k.makeSphere(5);
    const sphereEdges = k.getSubShapes(sphere, 'edge');
    const degenerate = sphereEdges.filter((e) => k.isDegenerate(e));
    expect(degenerate).toHaveLength(2);

    // 锥顶同样以 BRep_Tool::Degenerated 精确标记退化边。
    const cone = k.makeCone(5, 0, 10);
    const coneDegenerate = k.getSubShapes(cone, 'edge').filter((e) => k.isDegenerate(e));
    expect(coneDegenerate).toHaveLength(1);
  });
});
