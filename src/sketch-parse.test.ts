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
import { parseGeometryList, parseConstraintList } from './sketch-parse.js';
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

  // GOTCHA (2026-12-20, eb444124c9 Sketch001): FC stores an arc's parameter
  // range relative to its local frame rotated by AngleXU — three arcs can
  // share center/radius/StartAngle/EndAngle and differ only in AngleXU
  // (0 / ±2π/3). The canonical record carries ABSOLUTE polar angles, so the
  // parser must fold AngleXU in. Before the fix all three collapsed onto one
  // and the profile lost ~136 mm² (candidate area 37.7 vs truth 173.76).
  it('GOTCHA: ArcOfCircle 的 StartAngle/EndAngle 需叠加 AngleXU（局部帧 → 绝对极角）', () => {
    const prop = mkChild('Property', {}, [
      mkChild('GeometryList', {}, [
        mkChild('Geometry', { type: 'Part::GeomArcOfCircle' }, [
          mkChild('ArcOfCircle', {
            CenterX: '0', CenterY: '0', CenterZ: '0',
            Radius: '6.5', AngleXU: String(2 * Math.PI / 3),
            StartAngle: '2.372744595768332', EndAngle: '3.9104407114112543',
          }),
        ]),
      ]),
    ]) as unknown as FcstdProperty;
    const g = parseGeometryList(prop)[0]!;
    expect(g.kind).toBe('arc');
    if (g.kind !== 'arc') return;
    const axu = (2 * Math.PI) / 3;
    expect(g.startAngle).toBeCloseTo(2.372744595768332 + axu, 12);
    expect(g.endAngle).toBeCloseTo(3.9104407114112543 + axu, 12);
    expect(g.x1).toBeCloseTo(g.cx! + g.radius! * Math.cos(g.startAngle), 12);
    expect(g.y1).toBeCloseTo(g.cy! + g.radius! * Math.sin(g.startAngle), 12);
    expect(g.x2).toBeCloseTo(g.cx! + g.radius! * Math.cos(g.endAngle), 12);
    expect(g.y2).toBeCloseTo(g.cy! + g.radius! * Math.sin(g.endAngle), 12);
  });
});

// ── FC-6 / FC-7: virtual space + geometry/constraint id ───────────────────
//
// FC-6 (G4-1): FreeCAD stores IsInVirtualSpace in geometryModeFlags bit 2
// (SketchGeometryExtension) and as IsInVirtualSpace="1" on <Constrain>.
// FC-7 (G4-6): persistent geometry id on <GeoExtension id="…"> and
// GeometryId="…" on <Constrain>.
//
// Both are optional; absent ⇒ undefined (not false/0) so downstream code can
// distinguish "not serialized" from "serialized as false/0".

describe('FC-6: virtual space (IsInVirtualSpace)', () => {
  it('geometry: geometryModeFlags bit 2 set → virtual=true', () => {
    // bit 2 = VirtualSpace: ...100 = 0b100
    const prop = mkChild('Property', {}, [
      mkChild('GeometryList', {}, [
        mkChild('Geometry', { type: 'Part::GeomCircle' }, [
          mkChild('GeoExtensions', { count: '1' }, [
            mkChild('GeoExtension', {
              type: 'Sketcher::SketchGeometryExtension',
              geometryModeFlags: '00000000000000000000000000000100', // bit2=VirtualSpace
            }),
          ]),
          mkChild('Circle', { CenterX: '0', CenterY: '0', CenterZ: '0', Radius: '5' }),
        ]),
      ]),
    ]) as unknown as FcstdProperty;
    const geoms = parseGeometryList(prop);
    expect(geoms[0]).toMatchObject({ kind: 'circle', radius: 5 });
    expect(geoms[0]!.virtual).toBe(true);
  });

  it('geometry: geometryModeFlags bit 2 clear → virtual=undefined (not false)', () => {
    const prop = mkChild('Property', {}, [
      mkChild('GeometryList', {}, [
        mkChild('Geometry', { type: 'Part::GeomCircle' }, [
          mkChild('GeoExtensions', { count: '1' }, [
            mkChild('GeoExtension', {
              type: 'Sketcher::SketchGeometryExtension',
              geometryModeFlags: '00000000000000000000000000000000',
            }),
          ]),
          mkChild('Circle', { CenterX: '0', CenterY: '0', CenterZ: '0', Radius: '5' }),
        ]),
      ]),
    ]) as unknown as FcstdProperty;
    const geoms = parseGeometryList(prop);
    expect(geoms[0]!.virtual).toBeUndefined();
  });

  it('geometry: no GeoExtensions → virtual=undefined', () => {
    const prop = mkChild('Property', {}, [
      mkChild('GeometryList', {}, [
        mkChild('Geometry', { type: 'Part::GeomCircle' }, [
          mkChild('Circle', { CenterX: '0', CenterY: '0', CenterZ: '0', Radius: '5' }),
        ]),
      ]),
    ]) as unknown as FcstdProperty;
    const geoms = parseGeometryList(prop);
    expect(geoms[0]!.virtual).toBeUndefined();
  });

  it('constraint: IsInVirtualSpace="1" → virtual=true', () => {
    const prop = mkChild('Property', {}, [
      mkChild('ConstraintList', { count: '1' }, [
        mkChild('Constrain', {
          Type: '6', First: '0', FirstPos: '1', Second: '1', SecondPos: '1',
          Value: '10', IsDriving: '1', IsInVirtualSpace: '1',
        }),
      ]),
    ]) as unknown as FcstdProperty;
    const cons = parseConstraintList(prop);
    expect(cons[0]!.virtual).toBe(true);
  });

  it('constraint: IsInVirtualSpace absent → virtual=undefined', () => {
    const prop = mkChild('Property', {}, [
      mkChild('ConstraintList', { count: '1' }, [
        mkChild('Constrain', {
          Type: '6', First: '0', FirstPos: '1', Second: '1', SecondPos: '1',
          Value: '10', IsDriving: '1',
        }),
      ]),
    ]) as unknown as FcstdProperty;
    const cons = parseConstraintList(prop);
    expect(cons[0]!.virtual).toBeUndefined();
  });

  it('constraint: IsInVirtualSpace="0" → virtual=undefined (not false)', () => {
    const prop = mkChild('Property', {}, [
      mkChild('ConstraintList', { count: '1' }, [
        mkChild('Constrain', {
          Type: '6', First: '0', FirstPos: '1', Second: '1', SecondPos: '1',
          Value: '10', IsDriving: '1', IsInVirtualSpace: '0',
        }),
      ]),
    ]) as unknown as FcstdProperty;
    const cons = parseConstraintList(prop);
    // "0" is explicitly not virtual — but we use undefined to mean "not virtual"
    // consistent with the optional field semantics (absent ≡ not virtual).
    expect(cons[0]!.virtual).toBeUndefined();
  });

  it('constraint: ElementIds 里的 -2000 是未使用槽位，不是几何 ref', () => {
    // 真值：freecad-0280cda4fc_reference_base Sketch001。FreeCAD 把线长存成
    // `Distance` + Second=GeoUndef，ElementIds="0 -2000 -2000"。若照单全收，
    // core 会发射 distance(a=line, b={index:-2000})，运行期必抛
    // E_SKETCHC_BAD_REF（转换期却判 L0 ⇒ 违反「禁止运行期尝试」）。
    const prop = mkChild('Property', {}, [
      mkChild('ConstraintList', { count: '1' }, [
        mkChild('Constrain', {
          Type: '6', Value: '6', IsDriving: '1',
          ElementIds: '0 -2000 -2000', ElementPositions: '0 0 0',
        }),
      ]),
    ]) as unknown as FcstdProperty;
    const cons = parseConstraintList(prop);
    expect(cons[0]!.refs).toEqual([{ geoId: 0, pos: 0 }]);
  });

  it('constraint: ElementIds 中间夹 -2000 时保留两侧真实 ref', () => {
    const prop = mkChild('Property', {}, [
      mkChild('ConstraintList', { count: '1' }, [
        mkChild('Constrain', {
          Type: '1', Value: '0', IsDriving: '1',
          ElementIds: '0 7 -2000', ElementPositions: '1 2 0',
        }),
      ]),
    ]) as unknown as FcstdProperty;
    const cons = parseConstraintList(prop);
    expect(cons[0]!.refs).toEqual([{ geoId: 0, pos: 1 }, { geoId: 7, pos: 2 }]);
  });
});

describe('FC-7: geometry/constraint persistent id', () => {
  it('geometry: <GeoExtension id="42"> → id=42', () => {
    const prop = mkChild('Property', {}, [
      mkChild('GeometryList', {}, [
        mkChild('Geometry', { type: 'Part::GeomLineSegment' }, [
          mkChild('GeoExtensions', { count: '1' }, [
            mkChild('GeoExtension', {
              type: 'Sketcher::SketchGeometryExtension',
              id: '42',
              geometryModeFlags: '00000000000000000000000000000000',
            }),
          ]),
          mkChild('LineSegment', { StartX: '0', StartY: '0', StartZ: '0', EndX: '10', EndY: '0', EndZ: '0' }),
        ]),
      ]),
    ]) as unknown as FcstdProperty;
    const geoms = parseGeometryList(prop);
    expect(geoms[0]!.id).toBe(42);
  });

  it('geometry: no id attribute → id=undefined', () => {
    const prop = mkChild('Property', {}, [
      mkChild('GeometryList', {}, [
        mkChild('Geometry', { type: 'Part::GeomLineSegment' }, [
          mkChild('GeoExtensions', { count: '1' }, [
            mkChild('GeoExtension', {
              type: 'Sketcher::SketchGeometryExtension',
              geometryModeFlags: '00000000000000000000000000000000',
            }),
          ]),
          mkChild('LineSegment', { StartX: '0', StartY: '0', StartZ: '0', EndX: '10', EndY: '0', EndZ: '0' }),
        ]),
      ]),
    ]) as unknown as FcstdProperty;
    const geoms = parseGeometryList(prop);
    expect(geoms[0]!.id).toBeUndefined();
  });

  it('constraint: GeometryId="7" → id=7', () => {
    const prop = mkChild('Property', {}, [
      mkChild('ConstraintList', { count: '1' }, [
        mkChild('Constrain', {
          Type: '2', First: '0', FirstPos: '0',
          Value: '0', IsDriving: '1', GeometryId: '7',
        }),
      ]),
    ]) as unknown as FcstdProperty;
    const cons = parseConstraintList(prop);
    expect(cons[0]!.id).toBe(7);
  });

  it('constraint: no GeometryId → id=undefined', () => {
    const prop = mkChild('Property', {}, [
      mkChild('ConstraintList', { count: '1' }, [
        mkChild('Constrain', {
          Type: '2', First: '0', FirstPos: '0',
          Value: '0', IsDriving: '1',
        }),
      ]),
    ]) as unknown as FcstdProperty;
    const cons = parseConstraintList(prop);
    expect(cons[0]!.id).toBeUndefined();
  });
});
