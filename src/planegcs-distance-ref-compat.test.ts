/**
 * faijs 0.54.0 planegcs Distance 点引用回归锚（见 planegcs-distance-ref-compat.ts）。
 *
 * 场景：Distance 约束连接「圆心」（circle, pos=3）与「线端点」（line, pos=1）。
 * 0.54.0 的按几何种类分派（circle↔line → c2ldistance）忽略 pos，把它当成
 * 「圆到直线的垂直距离」，于是方程含义整个变了：解出的几何不再满足点间距。
 * 正确语义（0.54.0 前的通用尾部）是两点间距 p2p_distance(圆心, 线端点)。
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { createNodePlanegcsSolver } from '@faicad/faijs/sketch/node';
import { installPlanegcsDistanceRefCompat } from './planegcs-distance-ref-compat.js';
import type { FcstdSketchGeom, FcstdSketchCon } from '@faicad/faijs/sketch';
import type { SketchSolver } from '@faicad/faijs/sketch';
import { isOk } from '@faicad/faijs/api/result';

let solver: SketchSolver;
beforeAll(async () => {
  await installPlanegcsDistanceRefCompat();
  solver = await createNodePlanegcsSolver();
});

describe('planegcs Distance point-ref compat', () => {
  it('treats a centre↔endpoint Distance as point-to-point, not circle-to-line', async () => {
    const geoms = [
      { kind: 'circle', index: 0, cx: 0, cy: 0, cz: 0, radius: 5 },
      { kind: 'line', index: 1, x1: 30, y1: 0, z1: 0, x2: 30, y2: 20, z2: 0 },
    ] as FcstdSketchGeom[];
    const cons = [
      // Distance(圆心, 线起点) = 20 —— 两个都是点引用（pos 3 / 1）
      { index: 0, type: 6, refs: [{ geoId: 0, pos: 3 }, { geoId: 1, pos: 1 }], value: 20, isDriving: true, name: '' },
      // 轻量定位，避免极小欠约束系统的数值简并
      { index: 1, type: 2, refs: [{ geoId: 1, pos: 0 }], value: 0, isDriving: true, name: '' }, // line horizontal
    ] as FcstdSketchCon[];

    const result = await solver.solve(geoms, cons);
    expect(isOk(result)).toBe(true);
    const outcome = (result as { value: { geoms: typeof geoms; converged: boolean; reason?: string; droppedConstraints: number[] } }).value;
    expect(outcome.converged, `reason: ${outcome.reason}`).toBe(true);
    expect(outcome.droppedConstraints).toEqual([]);

    const circle = outcome.geoms[0] as unknown as { cx: number; cy: number };
    const line = outcome.geoms[1] as unknown as { x1: number; y1: number };
    const d = Math.hypot(circle.cx - line.x1, circle.cy - line.y1);
    // 0.54.0 未打补丁时这里会是 c2l 语义（垂直距离），点间距不是 20。
    expect(d).toBeCloseTo(20, 6);
  });
});
