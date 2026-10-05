/**
 * GOTCHA 防回归留档（2026-10-05，unsupported-geometry 类修补）：
 *
 * 1. FreeCAD 序列化 Part::GeomPoint 时，坐标在**子元素** <GeomPoint X=…/> 上，
 *    不在 <Geometry> 包装元素属性上（其它几何种类的 StartX/EndX 直接挂在
 *    <Geometry> 上）。旧代码只读包装属性 → x/y/z=null → unsupported-geometry
 *    gap（Doors_windows Sketch031 等 3 文件）。
 *
 * 2. Part::GeomArcOfEllipse（部分椭圆弧）此前落 default 分支降级为 NaN point
 *    → unsupported-geometry gap（soft-drink-can Sketch001/007）。canonical
 *    `ellipse` 自带 a0/a1，可静态投影。
 */
import { describe, expect, it } from 'vitest';
import { parseGeometryList } from './sketch-parse.js';
import type { FcstdProperty } from './document.js';

function mkChild(tagName: string, attributes: Record<string, string | number>, children: FcstdProperty[] = []): FcstdProperty {
  return { tagName, attributes, children, name: '', type: '' } as unknown as FcstdProperty;
}

describe('parseGeometryList: GeomPoint / ArcOfEllipse（unsupported-geometry 修补）', () => {
  it('GOTCHA: GeomPoint 坐标在子元素 <GeomPoint X= Y= Z=/> 上，不在 <Geometry> 属性上', () => {
    const prop = mkChild('Property', {}, [
      mkChild('GeometryList', {}, [
        // 包装元素无 X/Y/Z 属性（旧代码的读取路径）。注意真实 XML 的
        // GeoExtension 挂在 <GeoExtensions> 包装层（复数）——inner 选择器
        // 会跳过它，落到真正的 <GeomPoint> 子元素。
        mkChild('Geometry', { type: 'Part::GeomPoint' }, [
          mkChild('GeoExtensions', { count: '1' }, [
            mkChild('GeoExtension', { geometryModeFlags: '00000000000000000000000000000000' }),
          ]),
          mkChild('GeomPoint', { X: '43.5', Y: '-1305.22', Z: '0' }),
        ]),
      ]),
    ]) as unknown as FcstdProperty;
    const geoms = parseGeometryList(prop);
    expect(geoms[0]).toMatchObject({ kind: 'point', x: 43.5, y: -1305.22, z: 0 });
  });

  it('GOTCHA: ArcOfEllipse（部分椭圆弧）投影为带弧界的 canonical ellipse，不再是 NaN point', () => {
    const prop = mkChild('Property', {}, [
      mkChild('GeometryList', {}, [
        mkChild('Geometry', { type: 'Part::GeomArcOfEllipse' }, [
          mkChild('ArcOfEllipse', {
            CenterX: '0', CenterY: '-8', CenterZ: '0',
            MajorRadius: '12.5', MinorRadius: '10.83', AngleXU: '1.570796326795',
            StartAngle: '1.070141614390', EndAngle: '5.213043692789',
          }),
        ]),
      ]),
    ]) as unknown as FcstdProperty;
    const geoms = parseGeometryList(prop);
    expect(geoms[0]).toMatchObject({
      kind: 'ellipse',
      cx: 0, cy: -8,
      majorRadius: 12.5, minorRadius: 10.83,
      startAngle: 1.07014161439, endAngle: 5.213043692789,
    });
    // 与默认降级形态（NaN point）的判据：焦点坐标必须有限
    const g = geoms[0]!;
    expect(g.kind).toBe('ellipse');
    if (g.kind === 'ellipse') expect(Number.isFinite(g.fx1)).toBe(true);
  });
});
