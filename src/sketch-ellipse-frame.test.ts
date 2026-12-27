/**
 * 整椭圆内核轴向补偿的单元锚（2026-12-27）。
 *
 * 9 组法向/u/角度来自 out/_seam-exp/ellprobe4（运行时实测 bbox 全部命中的
 * 探针矩阵，gen.py 的 emit = ang − ρ）；本测试把每条期望值按「椭圆轴无向、
 * mod π 等价」对齐后钉死。另覆盖：XY 缺省平面不动、rx<ry 交换分支、裁剪
 * 椭圆跳过、非椭圆图元原样、输入不被原地修改。
 */
import { describe, it, expect } from 'vitest';
import { compensateFullEllipseAngles, occtDefaultXDir, type EllipsePlaneFrame } from './sketch-ellipse-frame.js';
import type { SketchGeom } from '@faicad/faijs/sketch';

/** 椭圆轴无向：两角 mod π 同余即同一几何朝向。 */
function sameAxisModPi(a: number, b: number): boolean {
  const d = ((a - b) % Math.PI + Math.PI) % Math.PI;
  return Math.min(d, Math.PI - d) < 1e-9;
}

interface Case { name: string; n: [number, number, number]; u: [number, number, number]; ang: number; emit: number }

/** ellprobe4 探针矩阵（pred.json）：n/u/ang 为输入，emit 为运行时验证过的发射角。 */
const PROBES: Case[] = [
  { name: 'A', n: [0, -1, 0], u: [-1, 0, 0], ang: 0, emit: Math.PI / 2 },
  { name: 'B', n: [1, 0, 0], u: [0, 0, -1], ang: 0, emit: -Math.PI },
  { name: 'C', n: [0, 0, -1], u: [1, 0, 0], ang: 0, emit: -Math.PI },
  { name: 'D', n: [0.7071067811865475, 0.7071067811865475, 0], u: [0.7071067811865475, -0.7071067811865475, 0], ang: 0, emit: 0 },
  { name: 'E', n: [0.3030457633656632, -0.8081220356417687, 0.5050762722761053], u: [-0.9529760045804524, -0.25698229337000966, 0.16061393335625598], ang: 0, emit: Math.PI / 2 },
  { name: 'F', n: [0.6021414097779044, 0.2007138032593015, -0.7727481425483107], u: [-0.12336865422371691, 0.9796499217481653, 0.15832310625377005], ang: 0, emit: -Math.PI / 2 },
  { name: 'G', n: [0, -1, 0], u: [-1, 0, 0], ang: Math.PI / 2, emit: Math.PI },
  { name: 'H', n: [1, 0, 0], u: [0, 0, -1], ang: Math.PI / 2, emit: -Math.PI / 2 },
  { name: 'I', n: [0, 0, -1], u: [1, 0, 0], ang: Math.PI / 2, emit: -Math.PI / 2 },
  // 判别用例（out/_seam-exp/ellprobe5）：ρ=π/6 不是 π/2 的整数倍，能区分
  // 「发射角 = Φ+ρ」与「Φ−ρ」两种符号约定。实测发射 +π/6 时椭圆长轴落在
  // u 线上（顶点 (±15,0,−25.98)），即模块公式正确。
  { name: 'J', n: [0, -1, 0], u: [0.5, 0, -0.8660254037844386], ang: 0, emit: Math.PI / 6 },
];

describe('occtDefaultXDir', () => {
  it('与 gp_Ax2(P,V) 默认 XDirection 公式一致（含符号分支）', () => {
    // n=+Z → +X；n=-Z → -X；n=+Y → +Z（第二分支 (0,-C,B)）。
    expect(occtDefaultXDir([0, 0, 1]).map((v) => Math.abs(v))).toEqual([1, 0, 0]);
    expect(occtDefaultXDir([0, 0, -1])[0]).toBeCloseTo(-1, 12);
    const y = occtDefaultXDir([0, 1, 0]);
    expect(y[0]).toBeCloseTo(0, 12);
    expect(y[1]).toBeCloseTo(0, 12);
    expect(y[2]).toBeCloseTo(1, 12);
    // 每个返回向量都单位化且与法向垂直。
    for (const c of PROBES) {
      const k = occtDefaultXDir(c.n as [number, number, number]);
      const len = Math.hypot(k[0], k[1], k[2]);
      expect(len).toBeCloseTo(1, 12);
      expect(k[0] * c.n[0] + k[1] * c.n[1] + k[2] * c.n[2]).toBeCloseTo(0, 12);
    }
  });
});

describe('compensateFullEllipseAngles', () => {
  it('9 组探针：发射角与运行时实证值 mod π 同余', () => {
    for (const c of PROBES) {
      const plane: EllipsePlaneFrame = {
        origin: [0, 0, 0],
        normal: c.n as [number, number, number],
        xAxis: c.u as [number, number, number],
      };
      const g: SketchGeom = { kind: 'ellipse', cx: 0, cy: 0, rx: 30, ry: 20, angle: c.ang };
      const out = compensateFullEllipseAngles([g], plane);
      expect(out).toHaveLength(1);
      const e = out[0] as Extract<SketchGeom, { kind: 'ellipse' }>;
      expect(e.kind).toBe('ellipse');
      expect(e.angle, `case ${c.name}`).toBeDefined();
      expect(sameAxisModPi(e.angle!, c.emit), `case ${c.name}: got ${e.angle}, want ≡ ${c.emit}`).toBe(true);
    }
  });

  it('XY 缺省平面（n=+Z,u=+X）：整椭圆角度原样不动', () => {
    const g: SketchGeom = { kind: 'ellipse', cx: 5, cy: -3, rx: 30, ry: 20, angle: 0.7 };
    const out = compensateFullEllipseAngles([g], undefined);
    expect(out[0]).toBe(g); // 连对象身份都不变
  });

  it('rx<ry 交换分支：Φ=angle+π/2 参与方向计算，再减回 π/2', () => {
    // XY 平面、rx=20<ry=30：长轴在 angle 指定的 Φ 上；核 kx=+X，补偿后应保持 0。
    const g: SketchGeom = { kind: 'ellipse', cx: 0, cy: 0, rx: 20, ry: 30, angle: 0 };
    const out = compensateFullEllipseAngles([g], undefined);
    expect((out[0] as Extract<SketchGeom, { kind: 'ellipse' }>).angle).toBe(0);

    // 倾斜平面 + 交换分支：rx<ry 时契约角指 rx 轴（短轴）方向，故同一几何
    // 的交换写法与非交换写法的发射角应恰好差 π/2。
    const plane: EllipsePlaneFrame = { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [-1, 0, 0] };
    const swapped: SketchGeom = { kind: 'ellipse', cx: 0, cy: 0, rx: 20, ry: 30, angle: 0.2 };
    const canon: SketchGeom = { kind: 'ellipse', cx: 0, cy: 0, rx: 30, ry: 20, angle: 0.2 + Math.PI / 2 };
    const a = compensateFullEllipseAngles([swapped], plane)[0] as Extract<SketchGeom, { kind: 'ellipse' }>;
    const b = compensateFullEllipseAngles([canon], plane)[0] as Extract<SketchGeom, { kind: 'ellipse' }>;
    expect(((a.angle ?? 0) - ((b.angle ?? 0) - Math.PI / 2)) % (2 * Math.PI)).toBeCloseTo(0, 12);
  });

  it('裁剪椭圆（a0/a1 已定义）不补偿——它走 ellipseArcOcct 探针对齐路径', () => {
    const g: SketchGeom = { kind: 'ellipse', cx: 0, cy: 0, rx: 30, ry: 20, angle: 0, a0: 0.1, a1: 2.0 };
    const plane: EllipsePlaneFrame = { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [-1, 0, 0] };
    expect(compensateFullEllipseAngles([g], plane)[0]).toBe(g);
  });

  it('非椭圆图元原样透传，输入数组与元素均不被原地修改', () => {
    const line: SketchGeom = { kind: 'line', a: [0, 0], b: [1, 1] } as unknown as SketchGeom;
    const arc: SketchGeom = { kind: 'arc', cx: 0, cy: 0, r: 5, a0: 0, a1: 1 } as unknown as SketchGeom;
    const e: SketchGeom = { kind: 'ellipse', cx: 0, cy: 0, rx: 30, ry: 20, angle: 0 };
    const input: SketchGeom[] = [line, arc, e];
    const snapshot = JSON.stringify(input);
    // ea9e 平面：ρ=−π/2，整椭圆角度 0 会被补偿成新对象（非模 π 等价）。
    const plane: EllipsePlaneFrame = { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [-1, 0, 0] };
    const out = compensateFullEllipseAngles(input, plane);
    expect(out[0]).toBe(line);
    expect(out[1]).toBe(arc);
    expect(out[2]).not.toBe(e); // 需要补偿 ⇒ 新对象
    expect(JSON.stringify(input)).toBe(snapshot); // 输入未变
    expect(input[2]).toBe(e);
  });
});
