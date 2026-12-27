/**
 * markBranchChordsConstruction 判定单测（2026-12-27）。
 *
 * FreeCAD 对「两端都是分叉点的非构造直弦」按外边界优先处理：内部弦
 * （040 的正方形对角线）不参与轮廓，可以标 construction 剔除；但外框骨架
 * 上的长弦（805633 的两条 40mm 边）虽然两端度数也 ≥3，剔除却会把外边界
 * 拆断 ⇒ 挤出缺料。判据 = 整组候选移除后「连通分量数不变且无奇数度顶点」。
 *
 * 回归锚：040/042 修复（drop）不得回退；805633 MISMATCH（keep + 挤出融合）
 * 由 branch-chord-extrude-e2e.test.ts 钉死。
 */
import { describe, it, expect } from 'vitest';
import { markBranchChordsConstruction } from './codegen.js';
import type { SketchGeom } from '@faicad/faijs/sketch';

const line = (x1: number, y1: number, x2: number, y2: number): SketchGeom =>
  ({ kind: 'line', x1, y1, x2, y2 }) as SketchGeom;

describe('markBranchChordsConstruction', () => {
  it('内部弦（040 正方形对角线）：可安全剔除', () => {
    const geoms = [
      line(0, 0, 10, 0),
      line(10, 0, 10, 10),
      line(10, 10, 0, 10),
      line(0, 10, 0, 0),
      line(0, 0, 10, 10), // 对角线：两端各邻两条边
    ];
    const d = markBranchChordsConstruction(geoms);
    expect(d.dropped).toBe(1);
    expect(d.kept).toBe(false);
    expect(d.geoms[4]!.construction).toBe(true);
    // 索引不变，其余边不受影响
    expect(d.geoms.slice(0, 4).every((g) => !g.construction)).toBe(true);
  });

  it('外框桥弦（805633 型：四角耳片 + 四条长边）：整组保留', () => {
    // 四条长边构成外框，四个角各带一个独立小矩形耳片；每条长边的两端
    // （角点）都还连着相邻长边与耳片的两条边 ⇒ 满足「两端分叉」候选条件，
    // 但移除全部四条会把外框拆成四个互不相通的耳片。
    const ear = (cx: number, cy: number, sx: 1 | -1, sy: 1 | -1): SketchGeom[] => [
      line(cx, cy, cx + 4 * sx, cy),
      line(cx + 4 * sx, cy, cx + 4 * sx, cy + 4 * sy),
      line(cx + 4 * sx, cy + 4 * sy, cx, cy + 4 * sy),
      line(cx, cy + 4 * sy, cx, cy),
    ];
    const geoms = [
      line(-10, 10, 10, 10),   // top（候选）
      line(10, 10, 10, -10),   // right（候选）
      line(10, -10, -10, -10), // bottom（候选）
      line(-10, -10, -10, 10), // left（候选）
      ...ear(-10, 10, -1, 1),
      ...ear(10, 10, 1, 1),
      ...ear(10, -10, 1, -1),
      ...ear(-10, -10, -1, -1),
    ];
    const d = markBranchChordsConstruction(geoms);
    expect(d.kept).toBe(true);
    expect(d.dropped).toBe(0);
    expect(d.geoms.every((g) => !g.construction)).toBe(true);
  });

  it('无分叉弦（简单矩形）：不改几何', () => {
    const geoms = [line(0, 0, 10, 0), line(10, 0, 10, 10), line(10, 10, 0, 10), line(0, 10, 0, 0)];
    const d = markBranchChordsConstruction(geoms);
    expect(d.dropped).toBe(0);
    expect(d.kept).toBe(false);
    expect(d.geoms.every((g) => !g.construction)).toBe(true);
  });
});
