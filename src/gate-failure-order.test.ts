import { describe, it, expect } from 'vitest'
import { collectVariableDeps, partitionGateFailures } from './gate-failure-order.js'

describe('gate-failure-order（W3-1 附带：失败根分层冻结）', () => {
  const deps = new Map<string, Set<string>>([
    ['Fillet', new Set(['Extrude'])],
    ['Mirroring', new Set(['Fillet'])],
    ['Group', new Set(['Mirroring', 'Window'])],
    ['Other', new Set(['Box'])],
  ])

  it('上游 + 下游同 pass 失败：只冻结最上游，下游推迟重裁', () => {
    const r = partitionGateFailures(
      [{ key: 'Fillet', varName: 'Fillet' }, { key: 'Mirroring', varName: 'Mirroring' }],
      deps,
    )
    expect([...r.freeze]).toEqual(['Fillet'])
    expect([...r.defer]).toEqual(['Mirroring'])
  })

  it('三层依赖链：只冻结最上游那一层', () => {
    const r = partitionGateFailures(
      [{ key: 'Fillet', varName: 'Fillet' }, { key: 'Mirroring', varName: 'Mirroring' }, { key: 'Group', varName: 'Group' }],
      deps,
    )
    expect([...r.freeze]).toEqual(['Fillet'])
    expect([...r.defer].sort()).toEqual(['Group', 'Mirroring'])
  })

  it('互不依赖的失败根同 pass 全部冻结', () => {
    const r = partitionGateFailures(
      [{ key: 'Fillet', varName: 'Fillet' }, { key: 'Other', varName: 'Other' }],
      deps,
    )
    expect([...r.freeze].sort()).toEqual(['Fillet', 'Other'])
    expect(r.defer.size).toBe(0)
  })

  it('依赖环没有上游可冻结时全部冻结（保证收敛）', () => {
    const cyc = new Map<string, Set<string>>([
      ['A', new Set(['B'])],
      ['B', new Set(['A'])],
    ])
    const r = partitionGateFailures(
      [{ key: 'A', varName: 'A' }, { key: 'B', varName: 'B' }],
      cyc,
    )
    expect([...r.freeze].sort()).toEqual(['A', 'B'])
    expect(r.defer.size).toBe(0)
  })

  it('从生成代码与调用表收集变量依赖（注释/字符串/属性名不算）', () => {
    const code = [
      '// Mirroring uses Fillet',
      'let Fillet = cad.fillet(Extrude, { edges: [cad.edges(Extrude).nth(0, { kernel: "occt" })] });',
      'let Mirroring = cad.mirror(Fillet, { normal: [0,1,0], at: [0,0,0] }); // Fillet',
    ].join('\n')
    const d = collectVariableDeps([code], [
      { calls: [{ out: 'Helper', inputs: ['Base'] }] },
    ])
    expect(d.get('Fillet')?.has('Extrude')).toBe(true)
    expect(d.get('Fillet')?.has('Mirroring')).toBe(false)
    expect(d.get('Mirroring')?.has('Fillet')).toBe(true)
    expect(d.get('Mirroring')?.has('Extrude')).toBe(false)
    expect(d.get('Helper')?.has('Base')).toBe(true)
  })
})
