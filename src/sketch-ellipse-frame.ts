/**
 * 整椭圆（未裁剪）在倾斜平面上的内核轴向补偿 —— 转换器侧规避（2026-12-27）。
 *
 * 缺陷现场（faijs core `geometry2d/bridge/lift-on-plane.js` 的 `case 'ellipse'`）：
 * 整椭圆走 `kernel.makeEllipseEdge(center, normal, major, minor)`，occt-wasm 原样
 * 透传 `gp_Elips(gp_Ax2(center, normal), a, b)`，长轴落在**内核自选 XDirection**
 * 上；随后只按 `xDirAngle` 绕 `(center, normal)` 补转。该分支的注释假设「+Z 法向时
 * 默认 +X」，倾斜法向时不成立 ⇒ 长轴与世界系期望方向错位 ρ。
 *
 * 实证（bench `freecad-ea9e0049d3_reference` Sketch008，FC 真值 MajorRadius=30 /
 * MinorRadius=20 / AngleXU=-π，平面法向 (0,-1,0)、xAxis=(-1,0,0)）：期望世界
 * bbox x±30 / z±20，实测候选 x±20 / z±30，dv=8.42e-4 NEAR。
 *
 * 对照：椭圆**弧**走 `makeEllipseArc → ellipseArcOcct`，那里已用探针法量出内核
 * XDirection 的旋转 ρ 并转回契约帧 `u`，所以裁剪椭圆不受影响；把整椭圆写成 2π
 * 弧会退化成 64 段折线（面积 -0.16%），不能改用。
 *
 * 补偿公式（运行时实证 9 组法向/u/角度，bbox 全部命中，残差 < 3e-3 = OCCT
 * Bnd_Box 对解析椭圆的保守裕量，见 out/_seam-exp/ellprobe4）：
 *   kx(n) = OCCT `gp_Ax2(P, n)` 的内核默认 XDirection（gp_Ax2.cxx 构造公式）
 *   d     = cos Φ · u + sin Φ · v，Φ = angle + (rx<ry ? π/2 : 0)（几何长轴方向，
 *           rx/ry 与 angle 同为 canonical ellipse 字段；rx<ry 时 toFreeCadGeoms
 *           会交换半径并把角加 π/2，故几何长轴恒在 Φ 上）
 *   δ     = atan2((kx×d)·n, kx·d)（kx → d 绕 n 的有向角；椭圆轴无向，mod π 等价）
 *   发射角 = δ − (rx<ry ? π/2 : 0)
 * 与原子弹角 mod π 一致时保持原值不动（避免无谓的脚本文本漂移）。
 *
 * 符号约定由判别探针钉死（out/_seam-exp/ellprobe5）：平面 n=(0,−1,0)、
 * u=(0.5,0,−0.866)（ρ=π/6，非 π/2 整数倍），发射 +π/6 实测长轴落在 u 线
 * （顶点 (±15,0,−25.98)）；若按「发射 = Φ−ρ」则会落在 π/3 线（顶点
 * (±25.98,0,−15)），未出现。即内核实际映射是「结果方向 = 发射角 − ρ」。
 *
 * ⚠ core 修复警示：若日后 faijs core 修好 lift-on-plane 的整椭圆对齐（ρ 恒为 0），
 * 本补偿会把已经正确的角度再次扭转、反而错位。升级依赖后必须移除本模块；
 * `sketch-ellipse-frame-e2e.test.ts` 会在那时失败报警。
 */
import type { SketchGeom } from '@faicad/faijs/sketch';

/** 与 codegen 发射的 `plane: { origin, normal, xAxis }` 同形（数组而非 {x,y,z}）。 */
export interface EllipsePlaneFrame {
  origin: [number, number, number];
  normal: [number, number, number];
  xAxis: [number, number, number];
}

type Vec3 = [number, number, number];

function norm(v: Vec3): Vec3 {
  const l = Math.hypot(v[0], v[1], v[2]);
  return l > 1e-14 ? [v[0] / l, v[1] / l, v[2] / l] : [1, 0, 0];
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

/**
 * OCCT `gp_Ax2(P, V)` 的内核默认 XDirection（gp_Ax2.cxx 构造函数逐行移植）。
 * occt-wasm 的 `makeEllipseEdge` 直连该构造，长轴落在返回向量上。
 */
export function occtDefaultXDir(nRaw: Vec3): Vec3 {
  const [A, B, C] = norm(nRaw);
  const Aabs = Math.abs(A);
  const Babs = Math.abs(B);
  const Cabs = Math.abs(C);
  let d: Vec3;
  if (Babs <= Aabs && Babs <= Cabs) {
    d = Aabs > Cabs ? [-C, 0, A] : [C, 0, -A];
  }
  else if (Aabs <= Babs && Aabs <= Cabs) {
    d = Babs > Cabs ? [0, -C, B] : [0, C, -B];
  }
  else {
    d = Aabs > Babs ? [-B, A, 0] : [B, -A, 0];
  }
  return norm(d);
}

/**
 * 整椭圆内核轴向补偿：返回新数组（不改输入）。仅处理**未裁剪**椭圆
 * （`a0`/`a1` 均未定义）——裁剪椭圆走 `ellipseArcOcct` 的探针对齐路径，
 * 补偿反而会错位。
 *
 * @param geoms - 待发射的 canonical sketch 图元。
 * @param plane - 运行时会用的平面帧；缺省（草图 Placement 为单位阵）按 XY
 *   命名平面处理（n=+Z、u=+X，与 `resolvePlane(undefined)` 一致）。
 */
export function compensateFullEllipseAngles(
  geoms: readonly SketchGeom[],
  plane: EllipsePlaneFrame | undefined,
): SketchGeom[] {
  const n = norm(plane ? plane.normal : [0, 0, 1]);
  const u = norm(plane ? plane.xAxis : [1, 0, 0]);
  const v = norm(cross(n, u));
  const kx = occtDefaultXDir(n);
  return geoms.map((g): SketchGeom => {
    if (g.kind !== 'ellipse' || g.a0 !== undefined || g.a1 !== undefined) return g;
    // canonical ellipse 没有内建 angle 字段时按 0 处理（FC AngleXU 缺省即 0）。
    const original = g.angle ?? 0;
    const swap = g.rx < g.ry ? Math.PI / 2 : 0;
    const phi = original + swap;
    const d: Vec3 = [
      Math.cos(phi) * u[0] + Math.sin(phi) * v[0],
      Math.cos(phi) * u[1] + Math.sin(phi) * v[1],
      Math.cos(phi) * u[2] + Math.sin(phi) * v[2],
    ];
    const delta = Math.atan2(dot(n, cross(kx, d)), dot(kx, d));
    const emitted = delta - swap;
    // 椭圆轴无向：mod π 相同即同一个几何朝向，保持原值以免脚本无谓漂移。
    const diff = ((emitted - original) % Math.PI + Math.PI) % Math.PI;
    const sameAxis = Math.min(diff, Math.PI - diff) < 1e-9;
    if (sameAxis) return g;
    return { ...g, angle: emitted };
  });
}
