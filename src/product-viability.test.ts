import { describe, it, expect } from 'vitest'
import { checkProductViability, countBrepTopology, countSolidsInBrep } from './product-viability.js'
import type { CadCall } from './feature-translate.js'

function call(op: string, params: Record<string, unknown> = {}): CadCall {
  return { out: 'v', op, params, inputs: [], source: 'obj' }
}

/** CASCADE Topology V1 的最小骨架：`TShapes` 段里每条记录的类型 token 独占一行。 */
const brep = (types: string[]) =>
  ['DBRep_DrawableShape', '', 'CASCADE Topology V1, (c) Matra-Datavision', 'Locations 1', 'TShapes ' + types.length, ...types].join('\n')

const noBrep = () => undefined
const withBrep = (map: Record<string, string>) => (asset: string) => map[asset]

describe('countSolidsInBrep / countBrepTopology', () => {
  it('数出 So 记录数', () => {
    expect(countSolidsInBrep(brep(['Ve', 'Ed', 'Wi', 'Fa', 'Sh', 'So']))).toBe(1)
    expect(countSolidsInBrep(brep(['Ve', 'Ed', 'Wi', 'Fa']))).toBe(0)
  })
  it('按 token 分桶统计拓扑', () => {
    expect(countBrepTopology(brep(['Ve', 'Ve', 'Ed', 'Wi', 'Fa', 'Sh', 'So', 'Co']))).toEqual({
      solids: 1, shells: 1, faces: 1, wires: 1, edges: 1, vertices: 2,
    })
  })
  it('非 CASCADE 格式 ⇒ undefined（调用方必须保守放行，不得判死）', () => {
    expect(countSolidsInBrep('not a brep at all')).toBeUndefined()
    expect(countSolidsInBrep(undefined)).toBeUndefined()
    expect(countBrepTopology('garbage')).toBeUndefined()
  })
})

describe('checkProductViability (ModelKind 契约, plan §2.1)', () => {
  it('零语句 + 建模对象仍然存在 ⇒ no-statements（quad_robot_* 真因）', () => {
    expect(checkProductViability([], noBrep)).toEqual({ ok: false, reason: 'no-statements' })
    expect(checkProductViability([], noBrep, { objectCount: 16 })).toEqual({ ok: false, reason: 'no-statements' })
  })

  it('文档无任何对象 ⇒ kind=empty，不报 no-statements（26）', () => {
    expect(checkProductViability([], noBrep, { objectCount: 0 })).toEqual({ ok: true, kind: 'empty' })
  })

  it('仅 metadata/标注对象 ⇒ kind=annotation', () => {
    expect(checkProductViability([], noBrep, { objectCount: 4, annotationOnly: true })).toEqual({ ok: true, kind: 'annotation' })
  })

  it('有成形 op ⇒ kind=solid', () => {
    for (const op of ['cad.extrude', 'cad.revolve', 'cad.loft', 'cad.union']) {
      expect(checkProductViability([call(op)], noBrep)).toEqual({ ok: true, kind: 'solid' })
    }
  })

  it('未知 op ⇒ 保守放行 kind=solid（绝不因为不认识就把真产品打成 gap）', () => {
    expect(checkProductViability([call('cad.something_new')], noBrep)).toEqual({ ok: true, kind: 'solid' })
  })

  it('冻结形状里有实体 ⇒ kind=solid', () => {
    const calls = [call('cad.import_brep', { asset: 'PartShape' }), call('cad.place')]
    expect(checkProductViability(calls, withBrep({ PartShape: brep(['Fa', 'Sh', 'So']) }))).toEqual({ ok: true, kind: 'solid' })
  })

  it('冻结形状零实体但有面/壳/线框 ⇒ 放行 kind=surface（不按 no-solid 拒绝）', () => {
    const calls = [call('cad.import_brep', { asset: 'PartShape' }), call('cad.place')]
    expect(checkProductViability(calls, withBrep({ PartShape: brep(['Ve', 'Ed', 'Wi', 'Fa']) }))).toEqual({ ok: true, kind: 'surface' })
    expect(checkProductViability(calls, withBrep({ PartShape: brep(['Ve', 'Ed', 'Wi']) }))).toEqual({ ok: true, kind: 'surface' })
  })

  it('冻结形状只有边/顶点（参考线/轴/点）⇒ kind=annotation', () => {
    const calls = [call('cad.import_brep', { asset: 'AxisShape' })]
    expect(checkProductViability(calls, withBrep({ AxisShape: brep(['Ve', 'Ve', 'Ed']) }))).toEqual({ ok: true, kind: 'annotation' })
  })

  it('只有二维 op、没有 import_brep ⇒ 放行 kind=sketch2d（13/Cure/Helloworld4_/main）', () => {
    for (const op of ['cad.createSketch', 'cad.profile', 'cad.sketchOnPlane', 'cad.faceFromWire']) {
      expect(checkProductViability([call(op)], noBrep)).toEqual({ ok: true, kind: 'sketch2d' })
    }
  })

  it('优先级：surface > sketch2d，annotation 兜底', () => {
    const calls = [
      call('cad.createSketch'),
      call('cad.import_brep', { asset: 'F' }),
    ]
    expect(checkProductViability(calls, withBrep({ F: brep(['Fa']) }))).toEqual({ ok: true, kind: 'surface' })
    expect(checkProductViability([call('cad.createSketch'), call('cad.helix')], noBrep)).toEqual({ ok: true, kind: 'sketch2d' })
    expect(checkProductViability([call('cad.helix')], noBrep)).toEqual({ ok: true, kind: 'annotation' })
  })

  it('.brp 成员缺失 / 非 CASCADE ⇒ 保守放行 kind=solid（漏判可以，误杀不行）', () => {
    const calls = [call('cad.import_brep', { asset: 'PartShape' })]
    expect(checkProductViability(calls, noBrep)).toEqual({ ok: true, kind: 'solid' })
    expect(checkProductViability(calls, withBrep({ PartShape: 'garbage' }))).toEqual({ ok: true, kind: 'solid' })
  })

  it('asset 名读不出 ⇒ 保守放行 kind=solid', () => {
    expect(checkProductViability([call('cad.import_brep', {})], noBrep)).toEqual({ ok: true, kind: 'solid' })
  })

  it('只剩维度中性 op 且无任何几何来源 ⇒ no-geometry（判不了不猜）', () => {
    expect(checkProductViability([call('cad.place'), call('cad.compound')], noBrep)).toEqual({ ok: false, reason: 'no-geometry' })
    expect(checkProductViability([call('cad.place')], noBrep)).toEqual({ ok: false, reason: 'no-geometry' })
  })

  // 变异守卫（2026-10-09）：零语句**不是**无条件判死。K 组契约要求「源档里只有
  // 真空草图（skipped-empty）」时产物照发（ok=true）——那份空产物是源档的忠实
  // 镜像，不是漏判。quad_robot_* 是反例：16 个 preserved-only 对象、0 个
  // skipped-empty，即源档明明有可建模内容却一条语句都没产出来 ⇒ 判死。
  it('零语句 + 源档本就无可建模对象（vacuous）⇒ 放行 kind=empty', () => {
    expect(checkProductViability([], noBrep, true)).toEqual({ ok: true, kind: 'empty' })
    expect(checkProductViability([], noBrep, { vacuous: true, objectCount: 1 })).toEqual({ ok: true, kind: 'empty' })
  })
})