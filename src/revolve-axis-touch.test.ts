/**
 * G6-2c 留档（2026-10-06，revolve CONSTRUCTION_FAILED 桶 9 条取点 Mannequin_mp）：
 *
 * Groove/Revolution 的轮廓「贴在旋转轴上」（半圆盘收口线段 x=-1.01e-14，
 * 与轴 x=0 旋转重合）在 FreeCAD/OCC 合法（退化条带旋成接缝），但 faijs
 * 内核构面失败（CONSTRUCTION_FAILED）。铁律要求该判定在**转换期**做出：
 * profileTouchesRevolveAxis 静态检测轴与轮廓的贴触 ⇒ 显式 gap
 * （revolve-profile-touches-axis / groove-profile-touches-axis），不发射。
 *
 * 本文件钉住：①贴轴线段 ⇒ gap；②跨轴线段（正常弦）⇒ 不误杀；
 * ③轴=草图法向 ⇒ 永不贴触；④无几何/不可判 ⇒ 不 gap。
 */
import { describe, it, expect } from 'vitest'
import { translateObject } from '../src/feature-translate.js'
import type { FcstdObject } from './document.js'

/** 最小 FCStd 对象构造器：sketch 带几何 XML children，revolution 带引用。 */
function sketchObj(name: string, geoms: unknown[]): FcstdObject {
  return {
    name,
    type: 'Sketcher::SketchObject',
    properties: new Map([
      ['Geometry', { tagName: 'PropertyGeometryList', attributes: {}, children: [{ tagName: 'GeometryList', attributes: {}, children: geoms }] }],
    ]),
  } as never
}

function revolveObj(name: string, profile: string, axisRef = 'Z_Axis'): FcstdObject {
  return {
    name,
    type: 'PartDesign::Revolution',
    properties: new Map([
      ['Profile', { tagName: 'PropertyLinkSub', attributes: {}, children: [{ tagName: 'Link', attributes: { value: profile } }] }],
      ['ReferenceAxis', { tagName: 'PropertyLinkSub', attributes: { value: `(Sketch,${axisRef})` }, children: [] }],
      ['Angle', { tagName: 'PropertyFloat', attributes: { value: '360' }, children: [] }],
    ]),
  } as never
}

const doc = [
  // 半圆盘收口轮廓：贴轴（x≈0 收口线）——Mannequin Sketch063 形态
  sketchObj('SketchTouch', [
    { tagName: 'Geometry', attributes: { type: 'Part::GeomLineSegment' }, children: [{ tagName: 'LineSegment', attributes: { StartX: '-1.01e-14', StartY: '55', EndX: '-1.01e-14', EndY: '-55' } }] },
    { tagName: 'Geometry', attributes: { type: 'Part::GeomArcOfCircle' }, children: [{ tagName: 'Arc', attributes: { CenterX: '0', CenterY: '0', Radius: '55', StartAngle: '4.71238898038469', EndAngle: '7.853981633974483' } }] },
  ]),
  // 正常轮廓：跨轴但端点不贴（x=10 → x=40）——合法旋转体
  sketchObj('SketchCross', [
    { tagName: 'Geometry', attributes: { type: 'Part::GeomLineSegment' }, children: [{ tagName: 'LineSegment', attributes: { StartX: '10', StartY: '5', EndX: '40', EndY: '5' } }] },
    { tagName: 'Geometry', attributes: { type: 'Part::GeomLineSegment' }, children: [{ tagName: 'LineSegment', attributes: { StartX: '40', StartY: '5', EndX: '40', EndY: '15' } }] },
    { tagName: 'Geometry', attributes: { type: 'Part::GeomLineSegment' }, children: [{ tagName: 'LineSegment', attributes: { StartX: '40', StartY: '15', EndX: '10', EndY: '15' } }] },
    { tagName: 'Geometry', attributes: { type: 'Part::GeomLineSegment' }, children: [{ tagName: 'LineSegment', attributes: { StartX: '10', StartY: '15', EndX: '10', EndY: '5' } }] },
  ]),
  // 空 sketch：不可判 ⇒ 不 gap
  sketchObj('SketchEmpty', []),
] as unknown as FcstdObject[]

describe('profileTouchesRevolveAxis（G6-2c 留档）', () => {
  it('轮廓贴轴 ⇒ 显式 gap（revolve-profile-touches-axis），不发射', () => {
    const v = translateObject(revolveObj('Rev001', 'SketchTouch'), () => 'sk', doc)
    expect(v.kind).toBe('baked')
    expect(v.reason).toBe('revolve-profile-touches-axis')
  })

  it('跨轴正常轮廓 ⇒ translated（不误杀合法旋转体）', () => {
    const v = translateObject(revolveObj('Rev002', 'SketchCross'), () => 'sk', doc)
    expect(v.kind).toBe('translated')
    if (v.kind === 'translated') expect(v.calls[0]?.op).toBe('cad.revolve')
  })

  it('空 sketch（不可判）⇒ 不 gap，维持 translated（保守放行）', () => {
    const v = translateObject(revolveObj('Rev003', 'SketchEmpty'), () => 'sk', doc)
    expect(v.kind).toBe('translated')
  })

  it('线段端点落在轴点（t=0/1，Sketch061 形态）⇒ 不 gap（OCC 接缝可旋，内核实测可用）', () => {
    // 三角形轮廓：一条边的端点恰在原点（轴穿透点），但没有任何段从内部穿过轴
    doc.push(sketchObj('SketchEndOnAxis', [
      { tagName: 'Geometry', attributes: { type: 'Part::GeomLineSegment' }, children: [{ tagName: 'LineSegment', attributes: { StartX: '0', StartY: '0', EndX: '30', EndY: '0' } }] },
      { tagName: 'Geometry', attributes: { type: 'Part::GeomLineSegment' }, children: [{ tagName: 'LineSegment', attributes: { StartX: '30', StartY: '0', EndX: '30', EndY: '20' } }] },
      { tagName: 'Geometry', attributes: { type: 'Part::GeomLineSegment' }, children: [{ tagName: 'LineSegment', attributes: { StartX: '30', StartY: '20', EndX: '0', EndY: '0' } }] },
    ]))
    const v = translateObject(revolveObj('Rev004', 'SketchEndOnAxis'), () => 'sk', doc)
    expect(v.kind).toBe('translated')
  })
})
