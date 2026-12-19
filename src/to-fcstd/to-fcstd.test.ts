/**
 * faijs → FCStd 转换管线测试（F0–F2 纵向切片）：
 * 图元/布尔/草图/拉伸 → FCStd → 本仓读层自读回 → 真实 FreeCAD headless 重算比对。
 */
import { describe, it, expect } from 'vitest';
import { parseDocumentXml } from '../document.js';
import { convertFaijsToFcstd } from './convert.js';
import { FcGapError } from './ir.js';
import { verifyWithFreeCad } from './verify.js';

const BOX_CUT = `const w = 40
const box = cad.box(w, 20, 10)
const hole = cad.cylinder(5, 30, { pnt: [10, 10, -5] })
const cut = cad.subtract(box, hole)
`;

const SKETCH_EXTRUDE = `const f = cad.createSketch({
  geoms: [
    { tag: 'l1', kind: 'line', x1: 0, y1: 0, x2: 20, y2: 0 },
    { tag: 'l2', kind: 'line', x1: 20, y1: 0, x2: 20, y2: 10 },
    { tag: 'l3', kind: 'line', x1: 20, y1: 10, x2: 0, y2: 10 },
    { tag: 'l4', kind: 'line', x1: 0, y1: 10, x2: 0, y2: 0 },
  ],
  constraints: [
    { kind: 'coincident', a: { tag: 'l1', at: 'end' }, b: { tag: 'l2', at: 'start' } },
    { kind: 'coincident', a: { tag: 'l2', at: 'end' }, b: { tag: 'l3', at: 'start' } },
    { kind: 'coincident', a: { tag: 'l3', at: 'end' }, b: { tag: 'l4', at: 'start' } },
    { kind: 'coincident', a: { tag: 'l4', at: 'end' }, b: { tag: 'l1', at: 'start' } },
    { kind: 'horizontal', of: { tag: 'l1' } },
  ],
})
const e = cad.extrude(f, { length: 5 })
`;

describe('faijs → FCStd', () => {
  it('图元 + 布尔：box - cylinder → Part::Box/Cylinder/Cut，自读回与 FreeCAD 重算一致', async () => {
    const res = await convertFaijsToFcstd(BOX_CUT, { label: 'boxcut' });
    expect(res.ledger.gaps).toEqual([]);
    expect(res.ledger.entries.map((e) => e.disposition)).toEqual(['native', 'native', 'native']);
    expect(res.ledger.entries[0]!.callee).toBe('box');

    const parsed = await parseDocumentXml(res.documentXml);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.objects.map((o) => [o.name, o.type])).toEqual([
      ['box', 'Part::Box'],
      ['hole', 'Part::Cylinder'],
      ['cut', 'Part::Cut'],
    ]);
    const cutProps = parsed.value.objects[2]!.properties;
    expect(cutProps.get('Base')?.valueXml).toContain('Link value="box"');
    expect(cutProps.get('Tool')?.valueXml).toContain('Link value="hole"');
    // shape cache 成员存在
    expect(Object.keys(res.entries).sort()).toEqual([
      'Document.xml', 'box.Shape.brp', 'cut.Shape.brp', 'hole.Shape.brp',
    ]);

    const v = await verifyWithFreeCad(res.bytes, res.expected);
    expect(v.ran, 'expected local freecadcmd (D2)').toBe(true);
    expect(v.problems).toEqual([]);
    expect(v.ok).toBe(true);
  }, 180000);

  it('草图 + 拉伸：createSketch(geoms+constraints) → SketchObject + Part::Extrusion，FreeCAD 重算体积 1000', async () => {
    const res = await convertFaijsToFcstd(SKETCH_EXTRUDE, { label: 'sketchpad' });
    expect(res.ledger.entries.map((e) => [e.callee, e.disposition])).toEqual([
      ['createSketch', 'native'],
      ['extrude', 'native'],
    ]);
    const parsed = await parseDocumentXml(res.documentXml);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.objects.map((o) => [o.name, o.type])).toEqual([
      ['f', 'Sketcher::SketchObject'],
      ['e', 'Part::Extrusion'],
    ]);
    const sketch = parsed.value.objects[0]!;
    expect(sketch.properties.get('Geometry')?.valueXml).toContain('Part::GeomLineSegment');
    expect(sketch.properties.get('Constraints')?.valueXml).toContain('Type="1"');
    const extProps = parsed.value.objects[1]!.properties;
    expect(extProps.get('Base')?.valueXml).toContain('Link value="f"');
    expect(extProps.get('LengthFwd')?.valueXml).toContain('5');

    const v = await verifyWithFreeCad(res.bytes, res.expected);
    expect(v.ran).toBe(true);
    expect(v.problems).toEqual([]);
    const ext = v.report?.['e'];
    expect(ext?.volume).toBeCloseTo(1000, 1);
  }, 180000);

  it('草图圆弧角度按脚本面（度）处理，faijs 内部 ArcAngle(100) 被过滤并记账', async () => {
    const code = `const s = cad.createSketch({
  geoms: [
    { tag: 'a0', kind: 'arc', cx: 0, cy: 0, r: 5, a0: 0, a1: 90 },
    { tag: 'l1', kind: 'line', x1: 0, y1: 5, x2: 5, y2: 0 },
  ],
  constraints: [
    { kind: 'coincident', a: { tag: 'a0', at: 'end' }, b: { tag: 'l1', at: 'start' } },
    { kind: 'coincident', a: { tag: 'l1', at: 'end' }, b: { tag: 'a0', at: 'start' } },
    { kind: 'arcAngle', of: { tag: 'a0' }, value: 90 },
  ],
})
`;
    const res = await convertFaijsToFcstd(code);
    const entry = res.ledger.entries[0]!;
    expect(entry.disposition).toBe('rebuilt');
    expect(entry.droppedConstraints?.some((d) => d.type === 100)).toBe(true);
    expect(res.documentXml).not.toContain('Type="100"');
    // 弧角度已换算成弧度（90° → π/2）写入
    expect(res.documentXml).toMatch(/StartAngle="0\.0000000000000000" EndAngle="1\.5707963267948966"/);
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    expect(v.ran).toBe(true);
    expect(v.problems).toEqual([]);
  }, 180000);

  it('严格模式（D1）：未映射 op → 显式 gap 拒绝发货；--allow-frozen 时降级 Part::Feature 并记账', async () => {
    const code = `const b = cad.box(10, 20, 30)
const f = cad.fillet(b, { edges: '|Z', radius: 2 })
`;
    await expect(convertFaijsToFcstd(code)).rejects.toBeInstanceOf(FcGapError);
    try {
      await convertFaijsToFcstd(code);
    } catch (e) {
      expect(e instanceof FcGapError && e.gaps[0]?.reason).toBe('unmapped-op:fillet');
    }

    const frozen = await convertFaijsToFcstd(code, { allowFrozen: true });
    expect(frozen.ledger.gaps).toEqual([]);
    const fEntry = frozen.ledger.entries.find((e) => e.callee === 'fillet')!;
    expect(fEntry.disposition).toBe('frozen');
    expect(frozen.model.nodes.find((n) => n.name === 'f')?.type).toBe('Part::Feature');
    const v = await verifyWithFreeCad(frozen.bytes, frozen.expected);
    expect(v.ran).toBe(true);
    expect(v.problems).toEqual([]);
  }, 180000);

  it('sketchOnPlane(contours) → SketchObject + Part::Extrusion，FreeCAD 重算体积 1000', async () => {
    const code = `const prof = cad.sketchOnPlane({
  contours: [{ closed: true, segments: [
    { kind: 'line', x1: 0, y1: 0, x2: 20, y2: 0 },
    { kind: 'line', x1: 20, y1: 0, x2: 20, y2: 10 },
    { kind: 'line', x1: 20, y1: 10, x2: 0, y2: 10 },
    { kind: 'line', x1: 0, y1: 10, x2: 0, y2: 0 },
  ] }],
  plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
})
const solid = cad.extrude(prof, [0, 0, 5])
`;
    const res = await convertFaijsToFcstd(code, { label: 'skplane' });
    expect(res.ledger.gaps).toEqual([]);
    expect(res.model.nodes.map((n) => [n.name, n.type])).toEqual([
      ['prof', 'Sketcher::SketchObject'],
      ['solid', 'Part::Extrusion'],
    ]);
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    expect(v.ran).toBe(true);
    expect(v.problems).toEqual([]);
    expect(v.report?.['solid']?.volume).toBeCloseTo(1000, 1);
  }, 180000);

  it('profile(contours) + revolve(axisPoint, angle=360 度) → Part::Revolution，FreeCAD 重算体积 1500π', async () => {
    const code = `const prof = cad.profile({
  contours: [{ closed: true, segments: [
    { kind: 'line', x1: 10, y1: 0, x2: 20, y2: 0 },
    { kind: 'line', x1: 20, y1: 0, x2: 20, y2: 5 },
    { kind: 'line', x1: 20, y1: 5, x2: 10, y2: 5 },
    { kind: 'line', x1: 10, y1: 5, x2: 10, y2: 0 },
  ] }],
})
const ring = cad.revolve(prof, { axis: [0, 1, 0], axisPoint: [0, 0, 0], angle: 360 })
`;
    const res = await convertFaijsToFcstd(code, { label: 'rev' });
    expect(res.ledger.gaps).toEqual([]);
    expect(res.model.nodes.map((n) => n.type)).toEqual(['Sketcher::SketchObject', 'Part::Revolution']);
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    expect(v.ran).toBe(true);
    expect(v.problems).toEqual([]);
    expect(v.report?.['ring']?.volume).toBeCloseTo(1500 * Math.PI, 0);
  }, 180000);

  it('place(rotation/position) → Part::Compound(Placement)，带 pnt 图元缓存保留 Location', async () => {
    const code = `const b = cad.box(10, 10, 10)
const p = cad.place(b, { rotation: [0, 0, 0, 1], position: [5, 0, 0] })
const hole = cad.cylinder(2, 20, { pnt: [10, 5, -5] })
const r = cad.subtract(p, hole)
`;
    const res = await convertFaijsToFcstd(code, { label: 'placed' });
    expect(res.ledger.gaps).toEqual([]);
    expect(res.model.nodes.map((n) => n.type)).toEqual(['Part::Box', 'Part::Compound', 'Part::Cylinder', 'Part::Cut']);
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    expect(v.ran).toBe(true);
    expect(v.problems).toEqual([]);
    expect(v.report?.['r']?.volume).toBeCloseTo(1000 - Math.PI * 4 * 10, 1);
  }, 180000);
});