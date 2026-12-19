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
import { describe, it, expect } from 'vitest';
import { generateModel } from './codegen.js';
import { openChainIsContinuous } from './sketch-loop-topology.js';
import type { FcstdDocument, FcstdObject, FcstdProperty } from './document.js';
import type { SketchGeom, SketchConstraint } from '@faicad/faijs/sketch';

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

  it('断链 → false（不得发射 wire，否则运行期 E_SKETCHC_DISJOINT）', () => {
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

  it('断链 → 仍 bake，原因 sketch-open-chain-broken', () => {
    const r = emit(sketchDoc('Part::Sweep', 'Spine'), BROKEN);
    const sk = r.objects.find((o) => o.name === 'Sketch')!;
    expect(sk.disposition).toBe('baked');
    expect(sk.reason).toBe('sketch-open-chain-broken');
  });
});
