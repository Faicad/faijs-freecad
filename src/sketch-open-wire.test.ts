// G1-open（方案 §6.1，2026-12-19）：可证开口的草图是「路径」，不是坏轮廓。
//
// 旧行为：`provablyOpen`（loopCount=0 且约束拓扑无环）一律 `baked` +
// `sketch-solved-no-closed-loop`，把扫掠脊柱/放样导轨静默删掉，并级联出
// `sweep-spine-baked-upstream` / `loft-section-baked-upstream` /
// `part-revolution-source-baked-upstream`。语料实测 44 条。
//
// 现行为：发射参数化 `cad.createSketch({..., as:'wire'})`，运行期按作者书写
// 顺序串链（内核 `chainOpenSegments`）。两道静态门：
//  1. 消费者角色——被 `Profile`/`Source` 引用的草图必须是面（wire 会让
//     `cad.revolve` 抛 E_REVOLVE_ZERO_THICKNESS）；
//  2. 链条连续性——转换期用与内核同一算法/同一容差预判，断链不赌运行期。
//
// P1-9（2026-12-29）：断链但可精确表达的多岛/多条分离曲线不再整体烘焙，而是
// 重排为**全部**开口轮廓，单次 `cad.sketchOnPlane({ contours, as:'wire' })`
// 发射（多 contour → wire compound）；不可表达（含不支持图元/重排后闭合）仍
// 保留 `sketch-open-chain-broken` L3′ 回退。
import { describe, it, expect } from 'vitest';
import { generateModel } from './codegen.js';
import { openWireContour, openWireContours } from './sketch-open-wire.js';
import { openChainIsContinuous } from './sketch-loop-topology.js';
import { evalBSpline, type SketchGeom, type SketchConstraint } from '@faicad/faijs/sketch';
import type { FcstdDocument, FcstdObject, FcstdProperty } from './document.js';

function prop(name: string, children: FcstdProperty[], attributes: Record<string, string> = {}): FcstdProperty {
  return { name, type: '', tagName: 'Property', children, valueXml: '', valueText: '', attributes };
}

function linkProp(name: string, target: string): FcstdProperty {
  return prop(name, [{ name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value: target } }]);
}

function obj(type: string, name: string, props: FcstdProperty[] = []): FcstdObject {
  return { type, name, properties: new Map(props.map((p) => [p.name, p])) } as FcstdObject;
}

/** 开口 V：两条线首尾精确相接但首尾开放。 */
const OPEN_V: SketchGeom[] = [
  { kind: 'line', x1: 0, y1: 0, x2: 10, y2: 20 },
  { kind: 'line', x1: 10, y1: 20, x2: 20, y2: 0 },
];

/** 断开的两条线（互不相连且不闭合）。 */
const BROKEN: SketchGeom[] = [
  { kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },
  { kind: 'line', x1: 50, y1: 50, x2: 60, y2: 50 },
];

/** 101 类型：三条连续线 + 一条独立线（书写顺序把独立线夹在链前）。 */
const CHAIN_PLUS_ISLAND: SketchGeom[] = [
  { kind: 'line', x1: 8.318105, y1: 0, x2: 8.318105, y2: -0.87 },
  { kind: 'line', x1: 0, y1: 0, x2: 0, y2: -2.3 },
  { kind: 'line', x1: 0, y1: -2.3, x2: 0, y2: -5.6 },
  { kind: 'line', x1: 0, y1: 5.35, x2: 0, y2: 0 },
];

const NO_CONSTRAINTS: SketchConstraint[] = [];

function sketchDoc(consumerType: string, consumerProp: string): FcstdDocument {
  const sketch = obj('Sketcher::SketchObject', 'Sketch');
  const consumer = obj(consumerType, 'Consumer', [linkProp(consumerProp, 'Sketch')]);
  return { objects: [sketch, consumer] } as unknown as FcstdDocument;
}

function emit(doc: FcstdDocument, geoms: SketchGeom[]) {
  const verdict = new Map([['Sketch', { level: 'L0' as const, loopCount: 0 }]]);
  const inputs = new Map([['Sketch', { geoms, constraints: NO_CONSTRAINTS }]]);
  return generateModel(doc, verdict, new Map(), 't', undefined, undefined, undefined, undefined, undefined, inputs);
}

describe('openChainIsContinuous（G1-open 静态镜像 chainOpenSegments）', () => {
  it('authored order + 翻向都算连续', () => {
    expect(openChainIsContinuous(OPEN_V)).toBe(true);
    // 第二段反着写：起点接上游终点的是它的"终点" → 翻向后连续
    expect(openChainIsContinuous([
      { kind: 'line', x1: 0, y1: 0, x2: 10, y2: 20 },
      { kind: 'line', x1: 20, y1: 0, x2: 10, y2: 20 },
    ])).toBe(true);
  });

  it('断链 → false（不得发射 createSketch wire，否则运行期 E_SKETCHC_DISJOINT）', () => {
    expect(openChainIsContinuous(BROKEN)).toBe(false);
  });

  it('构造几何与点不参与链条', () => {
    expect(openChainIsContinuous([
      { kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },
      { kind: 'line', x1: 0, y1: 0, x2: 0, y2: 10, construction: true },
      { kind: 'point', x: 3, y: 3 },
    ])).toBe(true);
  });

  it('无法静态验证的段类型（椭圆弧）→ false，宁可 bake', () => {
    expect(openChainIsContinuous([
      { kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },
      {
        kind: 'ellipse', cx: 10, cy: 5, majorRadius: 5, minorRadius: 2,
        angleXU: 0, startAngle: -Math.PI / 2, endAngle: Math.PI / 2,
      } as unknown as SketchGeom,
    ])).toBe(false);
  });
});

describe('openWireContours（P1-9：多轮廓 line/arc 重建）', () => {
  it('两条分离 line → 2 条开口轮廓，段数与输入一致', () => {
    const set = openWireContours(BROKEN);
    expect(set).toBeDefined();
    expect(set!.contours).toHaveLength(2);
    expect(set!.contours.every((c) => c.closed === false)).toBe(true);
    expect(set!.contours.map((c) => c.segments.length)).toEqual([1, 1]);
    // 分量顺序按最小原始图元下标（seed 顺序）稳定
    expect(set!.contours[0]!.segments[0]).toMatchObject({ kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 });
    expect(set!.contours[1]!.segments[0]).toMatchObject({ kind: 'line', x1: 50, y1: 50, x2: 60, y2: 50 });
  });

  it('101 类型：三条连续线 + 一条独立线 → 2 条轮廓，不丢独立线', () => {
    const set = openWireContours(CHAIN_PLUS_ISLAND);
    expect(set).toBeDefined();
    expect(set!.contours).toHaveLength(2);
    const lens = set!.contours.map((c) => c.segments.length).sort((a, b) => a - b);
    expect(lens).toEqual([1, 3]);
    // 3 段链首尾贯通 5.35 → -5.6；独立线保留
    const chain = set!.contours.find((c) => c.segments.length === 3)!;
    expect(chain.closed).toBe(false);
    const island = set!.contours.find((c) => c.segments.length === 1)!;
    expect(island.segments[0]).toMatchObject({ kind: 'line', x1: 8.318105, y1: 0, x2: 8.318105, y2: -0.87 });
  });

  it('多条 arc / line 分离轮廓：逐分量保留、不强行连接', () => {
    const geoms: SketchGeom[] = [
      { kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },
      { kind: 'arc', cx: 0, cy: 0, r: 5, a0: 0, a1: Math.PI / 2, ccw: true },
      { kind: 'line', x1: 100, y1: 100, x2: 120, y2: 100 },
      { kind: 'arc', cx: 50, cy: 50, r: 10, a0: 0, a1: Math.PI / 2, ccw: false },
    ];
    const set = openWireContours(geoms);
    expect(set).toBeDefined();
    expect(set!.contours).toHaveLength(4);
    expect(set!.contours.every((c) => c.closed === false)).toBe(true);
    expect(set!.contours[0]!.segments[0]!.kind).toBe('line');
    expect(set!.contours[1]!.segments[0]!.kind).toBe('arc');
  });

  it('重排后闭合 → undefined（provablyOpen 口径冲突，fail-closed）', () => {
    const triangle: SketchGeom[] = [
      { kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },
      { kind: 'line', x1: 10, y1: 0, x2: 5, y2: 8 },
      { kind: 'line', x1: 5, y1: 8, x2: 0, y2: 0 },
    ];
    expect(openWireContours(triangle)).toBeUndefined();
    // 一个闭合分量 + 一个独立开口分量：只要存在闭合分量就整体 fail-closed
    expect(openWireContours([
      ...triangle,
      { kind: 'line', x1: 50, y1: 50, x2: 60, y2: 50 },
    ])).toBeUndefined();
  });

  it('存在不受支持 kind（circle / ellipse / hyperbola / parabola）→ undefined', () => {
    expect(openWireContours([
      { kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },
      { kind: 'circle', cx: 40, cy: 40, r: 5 },
    ])).toBeUndefined();
    expect(openWireContours([
      { kind: 'ellipse', cx: 10, cy: 5, rx: 5, ry: 2, a0: 0, a1: Math.PI / 2 },
    ])).toBeUndefined();
    expect(openWireContours([
      { kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },
      { kind: 'hyperbola', cx: 0, cy: 0, rx: 5, ry: 2, a0: 0, a1: 1 },
    ] as unknown as SketchGeom[])).toBeUndefined();
    expect(openWireContours([
      { kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },
      { kind: 'parabola', cx: 0, cy: 0, p: 2, a0: 0, a1: 1 },
    ] as unknown as SketchGeom[])).toBeUndefined();
  });

  it('空输入 / 仅构造几何 / 仅点 → undefined', () => {
    expect(openWireContours([])).toBeUndefined();
    expect(openWireContours([
      { kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0, construction: true },
      { kind: 'point', x: 1, y: 2 },
    ])).toBeUndefined();
  });

  it('单链行为与旧实现一致（openWireContour 兼容包装仅单轮廓时返回）', () => {
    const set = openWireContours(OPEN_V);
    expect(set!.contours).toHaveLength(1);
    const one = openWireContour(OPEN_V);
    expect(one).toBeDefined();
    expect(one!.closed).toBe(false);
    expect(one!.segments).toHaveLength(2);
    expect(openWireContour(BROKEN)).toBeUndefined();
  });
});

/** 一个 canonical clamped 二次 bspline（3 极点，节点 [0,0,0,1,1,1]）。 */
function quadBspline(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): Extract<SketchGeom, { kind: 'bspline' }> {
  return {
    kind: 'bspline',
    degree: 2,
    poles: [{ x: ax, y: ay }, { x: bx, y: by }, { x: cx, y: cy }],
    knots: [0, 0, 0, 1, 1, 1],
  };
}

describe('openWireContours（P1-9：bspline 精确段支持）', () => {
  it('canonical 非有理 clamped bspline → 精确 DraftSplineSegment（字段与 evalBSpline 端点逐项断言）', () => {
    const g = quadBspline(0, 0, 5, 10, 10, 0);
    const set = openWireContours([g]);
    expect(set).toBeDefined();
    expect(set!.contours).toHaveLength(1);
    const contour = set!.contours[0]!;
    expect(contour.closed).toBe(false);
    expect(contour.segments).toHaveLength(1);
    const seg = contour.segments[0]!;
    expect(seg.kind).toBe('spline');
    if (seg.kind !== 'spline') throw new Error('unreachable');
    const start = evalBSpline({ poles: g.poles, knots: g.knots, degree: g.degree, periodic: false }, 0);
    const end = evalBSpline({ poles: g.poles, knots: g.knots, degree: g.degree, periodic: false }, 1);
    expect(seg).toMatchObject({
      kind: 'spline',
      degree: 2,
      poles: [0, 0, 5, 10, 10, 0],
      knots: [0, 1],
      multiplicities: [3, 3],
      periodic: false,
      first: 0,
      last: 1,
      x1: start.x,
      y1: start.y,
      x2: end.x,
      y2: end.y,
    });
    expect(seg.weights).toBeUndefined();
    expect(seg.x1).toBe(0);
    expect(seg.y1).toBe(0);
    expect(seg.x2).toBe(10);
    expect(seg.y2).toBe(0);
  });

  it('两条 / 四条分离 bspline → 多条开口轮廓，每条控制数据与 canonical 完全一致', () => {
    const a = quadBspline(0, 0, 5, 10, 10, 0);
    const b = quadBspline(50, 50, 55, 60, 60, 50);
    const two = openWireContours([a, b]);
    expect(two).toBeDefined();
    expect(two!.contours).toHaveLength(2);
    expect(two!.contours.every((c) => c.closed === false)).toBe(true);
    expect(two!.contours.map((c) => c.segments.length)).toEqual([1, 1]);
    expect(two!.contours[0]!.segments[0]).toMatchObject({
      kind: 'spline', degree: 2, poles: [0, 0, 5, 10, 10, 0], knots: [0, 1], multiplicities: [3, 3], first: 0, last: 1,
    });
    expect(two!.contours[1]!.segments[0]).toMatchObject({
      kind: 'spline', degree: 2, poles: [50, 50, 55, 60, 60, 50], knots: [0, 1], multiplicities: [3, 3], first: 0, last: 1,
    });
    const four = openWireContours([
      a, b,
      quadBspline(-40, 0, -35, 10, -30, 0),
      quadBspline(0, -40, 5, -30, 10, -40),
    ]);
    expect(four).toBeDefined();
    expect(four!.contours).toHaveLength(4);
    expect(four!.contours.every((c) => c.closed === false && c.segments[0]!.kind === 'spline')).toBe(true);
  });

  it('arc + bspline 端点不接 → 2 条轮廓，不强行连接', () => {
    const arc: SketchGeom = { kind: 'arc', cx: 0, cy: 0, r: 5, a0: 0, a1: Math.PI / 2, ccw: true };
    const spline = quadBspline(100, 0, 105, 10, 110, 0);
    const set = openWireContours([arc, spline]);
    expect(set).toBeDefined();
    expect(set!.contours).toHaveLength(2);
    expect(set!.contours.every((c) => c.closed === false)).toBe(true);
    expect(set!.contours.map((c) => c.segments[0]!.kind).sort()).toEqual(['arc', 'spline']);
  });

  it('bspline 反向链时由 reverseSplineSegment 精确反向（节点反射、pole 反序、端点互换）', () => {
    // line (0,0)->(10,0)；bspline 写成 (20,5)->(10,0)（终点接上链尾）→ 会被反向为 (10,0)->(20,5)。
    const line: SketchGeom = { kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 };
    const rev = quadBspline(20, 5, 15, 10, 10, 0);
    const set = openWireContours([line, rev]);
    expect(set).toBeDefined();
    expect(set!.contours).toHaveLength(1);
    const contour = set!.contours[0]!;
    expect(contour.closed).toBe(false);
    expect(contour.segments.map((s) => s.kind)).toEqual(['line', 'spline']);
    const seg = contour.segments[1]!;
    if (seg.kind !== 'spline') throw new Error('unreachable');
    // 反向：poles 反序 [10,0,15,10,20,5]；节点 [0,1] 反射为 [0,1]（域端点精确互换）；
    // x1/y1 取原 x2/y2，x2/y2 取原 x1/y1。
    expect(seg).toMatchObject({
      degree: 2,
      poles: [10, 0, 15, 10, 20, 5],
      knots: [0, 1],
      multiplicities: [3, 3],
      first: 0,
      last: 1,
      x1: 10,
      y1: 0,
      x2: 20,
      y2: 5,
    });
  });

  it('degree 1 / periodic / rational weights / 坏 knots → undefined', () => {
    const degree1 = {
      kind: 'bspline', degree: 1,
      poles: [{ x: 0, y: 0 }, { x: 10, y: 0 }],
      knots: [0, 0, 1, 1],
    } as unknown as SketchGeom;
    expect(openWireContours([degree1])).toBeUndefined();
    expect(openWireContours([{ ...quadBspline(0, 0, 5, 10, 10, 0), periodic: true }])).toBeUndefined();
    expect(openWireContours([{ ...quadBspline(0, 0, 5, 10, 10, 0), weights: [1, 0.5, 1] }])).toBeUndefined();
    // 全 1 weights 等价于非有理：接受并省略 weights
    const allOne = openWireContours([{ ...quadBspline(0, 0, 5, 10, 10, 0), weights: [1, 1, 1] }]);
    expect(allOne).toBeDefined();
    expect((allOne!.contours[0]!.segments[0] as { weights?: number[] }).weights).toBeUndefined();
    // 坏 knots：数量不符 / 非单调 / 重复值被拆成不同的近似节点（严格 === 分组，不近似合并）
    expect(openWireContours([{ ...quadBspline(0, 0, 5, 10, 10, 0), knots: [0, 0, 0, 1, 1] }])).toBeUndefined();
    expect(openWireContours([{ ...quadBspline(0, 0, 5, 10, 10, 0), knots: [0, 1, 0, 1, 1, 1] }])).toBeUndefined();
    // 节点域退化（lo === hi）：[0,0,0,0,0,0] 非递减但无长度
    expect(openWireContours([{ ...quadBspline(0, 0, 5, 10, 10, 0), knots: [0, 0, 0, 0, 0, 0] }])).toBeUndefined();
    // poles 少于 degree+1
    expect(openWireContours([{
      kind: 'bspline', degree: 3,
      poles: [{ x: 0, y: 0 }, { x: 5, y: 5 }, { x: 10, y: 0 }],
      knots: [0, 0, 0, 0, 1, 1, 1, 1],
    } as SketchGeom])).toBeUndefined();
  });

  it('多个重复节点严格按 === 分组（含内节点重数）', () => {
    // degree 2，5 极点，内节点 0.5 重复 2 次：knots [0,0,0,0.5,0.5,1,1,1]
    const g: SketchGeom = {
      kind: 'bspline', degree: 2,
      poles: [{ x: 0, y: 0 }, { x: 2, y: 5 }, { x: 5, y: 5 }, { x: 8, y: 5 }, { x: 10, y: 0 }],
      knots: [0, 0, 0, 0.5, 0.5, 1, 1, 1],
    };
    const set = openWireContours([g]);
    expect(set).toBeDefined();
    const seg = set!.contours[0]!.segments[0]!;
    if (seg.kind !== 'spline') throw new Error('unreachable');
    expect(seg.knots).toEqual([0, 0.5, 1]);
    expect(seg.multiplicities).toEqual([3, 2, 3]);
    expect(seg.first).toBe(0);
    expect(seg.last).toBe(1);
    expect(seg.poles).toEqual([0, 0, 2, 5, 5, 5, 8, 5, 10, 0]);
  });
});

describe('G1-open 发射门禁（codegen）', () => {
  it('路径角色消费者（Spine）→ 参数化 createSketch + as:"wire"', () => {
    const r = emit(sketchDoc('Part::Sweep', 'Spine'), OPEN_V);
    const sk = r.objects.find((o) => o.name === 'Sketch')!;
    expect(sk.disposition).toBe('translated');
    expect(sk.calls[0]).toMatchObject({ op: 'cad.createSketch' });
    expect((sk.calls[0]!.params as Record<string, unknown>).as).toBe('wire');
  });

  it('闭合轮廓角色（Profile）→ 仍 bake，原因明示（wire 会让运行期失败）', () => {
    const r = emit(sketchDoc('PartDesign::Pad', 'Profile'), OPEN_V);
    const sk = r.objects.find((o) => o.name === 'Sketch')!;
    expect(sk.disposition).toBe('baked');
    expect(sk.reason).toBe('sketch-open-but-closed-profile-consumer');
  });

  it('断链但多轮廓可表达 → 单次 sketchOnPlane 多 contour + reason 含轮廓数/总段数', () => {
    const r = emit(sketchDoc('Part::Sweep', 'Spine'), BROKEN);
    const sk = r.objects.find((o) => o.name === 'Sketch')!;
    expect(sk.disposition).toBe('translated');
    expect(sk.calls).toHaveLength(1);
    const call = sk.calls[0]!;
    expect(call.op).toBe('cad.sketchOnPlane');
    const params = call.params as Record<string, unknown>;
    expect(params.as).toBe('wire');
    const contours = params.contours as { segments: unknown[]; closed: boolean }[];
    expect(contours).toHaveLength(2);
    expect(contours.every((c) => c.closed === false)).toBe(true);
    expect(sk.reason).toBe('sketch-open-wire(2 contours, 2 segs)');
  });

  it('三条连续线 + 独立线 → 2 contours（3 + 1 段），不丢独立线', () => {
    const r = emit(sketchDoc('Part::Sweep', 'Spine'), CHAIN_PLUS_ISLAND);
    const sk = r.objects.find((o) => o.name === 'Sketch')!;
    expect(sk.disposition).toBe('translated');
    const params = sk.calls[0]!.params as Record<string, unknown>;
    const contours = params.contours as { segments: unknown[] }[];
    expect(contours).toHaveLength(2);
    expect(contours.map((c) => c.segments.length).sort((a, b) => a - b)).toEqual([1, 3]);
    expect(sk.reason).toBe('sketch-open-wire(2 contours, 4 segs)');
  });

  it('不可精确表达（ellipse 弧）→ 仍 bake，原因 sketch-open-chain-broken', () => {
    const r = emit(sketchDoc('Part::Sweep', 'Spine'), [
      { kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },
      { kind: 'ellipse', cx: 40, cy: 40, rx: 5, ry: 2, a0: 0, a1: Math.PI / 2 },
    ]);
    const sk = r.objects.find((o) => o.name === 'Sketch')!;
    expect(sk.disposition).toBe('baked');
    expect(sk.reason).toBe('sketch-open-chain-broken');
  });

  it('两条分离 bspline → 单次 sketchOnPlane 2 contours（spline 控制数据原样保留）', () => {
    const r = emit(sketchDoc('Part::Sweep', 'Spine'), [
      quadBspline(0, 0, 5, 10, 10, 0),
      quadBspline(50, 50, 55, 60, 60, 50),
    ]);
    const sk = r.objects.find((o) => o.name === 'Sketch')!;
    expect(sk.disposition).toBe('translated');
    expect(sk.calls).toHaveLength(1);
    const params = sk.calls[0]!.params as Record<string, unknown>;
    expect(sk.calls[0]!.op).toBe('cad.sketchOnPlane');
    expect(params.as).toBe('wire');
    const contours = params.contours as { closed: boolean; segments: Record<string, unknown>[] }[];
    expect(contours).toHaveLength(2);
    expect(contours.every((c) => c.closed === false)).toBe(true);
    expect(contours[0]!.segments[0]).toMatchObject({
      kind: 'spline', degree: 2, poles: [0, 0, 5, 10, 10, 0], knots: [0, 1], multiplicities: [3, 3], first: 0, last: 1,
    });
    expect(contours[1]!.segments[0]).toMatchObject({
      kind: 'spline', degree: 2, poles: [50, 50, 55, 60, 60, 50], knots: [0, 1], multiplicities: [3, 3],
    });
    expect(sk.reason).toBe('sketch-open-wire(2 contours, 2 segs)');
  });

  it('rational bspline（weights 非全 1）→ 仍 bake，原因 sketch-open-chain-broken', () => {
    const r = emit(sketchDoc('Part::Sweep', 'Spine'), [
      { ...quadBspline(0, 0, 5, 10, 10, 0), weights: [1, 0.8, 1] },
      { ...quadBspline(50, 50, 55, 60, 60, 50), weights: [1, 0.8, 1] },
    ]);
    const sk = r.objects.find((o) => o.name === 'Sketch')!;
    expect(sk.disposition).toBe('baked');
    expect(sk.reason).toBe('sketch-open-chain-broken');
  });
});