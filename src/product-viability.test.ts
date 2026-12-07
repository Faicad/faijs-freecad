import { describe, it, expect } from 'vitest'
import { checkProductViability, countSolidsInBrep } from './product-viability.js'
import type { CadCall } from './feature-translate.js'

function call(op: string, params: Record<string, unknown> = {}): CadCall {
  return { out: 'v', op, params, inputs: [], source: 'obj' }
}

/** CASCADE Topology V1 的最小骨架：`TShapes` 段里每条记录的类型 token 独占一行。 */
const brep = (types: string[]) =>
  ['DBRep_DrawableShape', '', 'CASCADE Topology V1, (c) Matra-Datavision', 'Locations 1', 'TShapes ' + types.length, ...types].join('\n')

const noBrep = () => undefined
const withBrep = (map: Record<string, string>) => (asset: string) => map[asset]

describe('countSolidsInBrep', () => {
  it('数出 So 记录数', () => {
    expect(countSolidsInBrep(brep(['Ve', 'Ed', 'Wi', 'Fa', 'Sh', 'So']))).toBe(1)
    expect(countSolidsInBrep(brep(['Ve', 'Ed', 'Wi', 'Fa']))).toBe(0)
  })
  it('非 CASCADE 格式 ⇒ undefined（调用方必须保守放行，不得判死）', () => {
    expect(countSolidsInBrep('not a brep at all')).toBeUndefined()
    expect(countSolidsInBrep(undefined)).toBeUndefined()
  })
})

describe('checkProductViability', () => {
  it('零语句 ⇒ no-statements（quad_robot_* 8 条的真因）', () => {
    expect(checkProductViability([], noBrep)).toEqual({ ok: false, reason: 'no-statements' })
  })

  it('有成形 op ⇒ 放行', () => {
    for (const op of ['cad.extrude', 'cad.revolve', 'cad.loft', 'cad.union']) {
      expect(checkProductViability([call(op)], noBrep)).toEqual({ ok: true })
    }
  })

  it('未知 op ⇒ 保守放行（绝不因为不认识就把真产品打成 gap）', () => {
    expect(checkProductViability([call('cad.something_new')], noBrep)).toEqual({ ok: true })
  })

  it('冻结形状里有实体 ⇒ 放行（place + import_brep 的 2D 符号反例）', () => {
    const calls = [call('cad.import_brep', { asset: 'PartShape' }), call('cad.place')]
    expect(checkProductViability(calls, withBrep({ PartShape: brep(['Fa', 'Sh', 'So']) }))).toEqual({ ok: true })
  })

  it('冻结形状零实体 + 无成形 op ⇒ no-solid-geometry（People symbols 13 条真因）', () => {
    const calls = [call('cad.import_brep', { asset: 'PartShape' }), call('cad.place')]
    expect(checkProductViability(calls, withBrep({ PartShape: brep(['Ve', 'Ed', 'Wi', 'Fa']) })))
      .toEqual({ ok: false, reason: 'no-solid-geometry' })
  })

  it('只有二维 op、没有 import_brep ⇒ no-solid-geometry', () => {
    expect(checkProductViability([call('cad.profile'), call('cad.createSketch')], noBrep))
      .toEqual({ ok: false, reason: 'no-solid-geometry' })
  })

  it('.brp 成员缺失 / 非 CASCADE ⇒ 保守放行（漏判可以，误杀不行）', () => {
    const calls = [call('cad.import_brep', { asset: 'PartShape' })]
    expect(checkProductViability(calls, noBrep)).toEqual({ ok: true })
    expect(checkProductViability(calls, withBrep({ PartShape: 'garbage' }))).toEqual({ ok: true })
  })

  it('asset 名读不出 ⇒ 保守放行', () => {
    expect(checkProductViability([call('cad.import_brep', {})], noBrep)).toEqual({ ok: true })
  })

  // 变异守卫（2026-10-09）：零语句**不是**无条件判死。K 组契约要求「源档里只有
  // 真空草图（skipped-empty）」时产物照发（ok=true）——那份空产物是源档的忠实
  // 镜像，不是漏判。quad_robot_* 是反例：16 个 preserved-only 对象、0 个
  // skipped-empty，即源档明明有可建模内容却一条语句都没产出来 ⇒ 判死。
  it('零语句 + 源档本就无可建模对象 ⇒ 放行（K 组契约，不得误杀）', () => {
    expect(checkProductViability([], noBrep, true)).toEqual({ ok: true })
  })
})
