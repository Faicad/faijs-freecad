/**
 * P1（plans/2026-12-29-p1-5-surface-filling-blockers.md §2.3 / §5 P1）：
 * PartDesign::Fillet / Chamfer 在 Base 变量被静态证明为「目标保存态 .brp 的直接
 * import_brep 变量」时，用 FreeCAD 同序号 `occt.edgeN(base, n)` 选边（跳过依赖重建
 * 链序号可预测性的冻结门）；无法证明时保持原有 edgeRef / 冻结路径（fail-closed）。
 */
import { describe, it, expect } from 'vitest'
import { translateObject, isJsExpr, type CadCall } from './feature-translate.js'
import { isTopoRefExpr, renderTopoRef } from './topology-ref.js'
import type { FcstdObject, FcstdProperty } from './document.js'

function prop(
  name: string,
  child: { name: string; attrs: Record<string, string> } | null = null,
  grandChildren: { name: string; attrs: Record<string, string> }[] = [],
): [string, FcstdProperty] {
  const inner = child
    ? {
        name: child.name,
        type: '',
        tagName: child.name,
        children: grandChildren.map((g) => ({ name: g.name, type: '', tagName: g.name, children: [], valueXml: '', valueText: '', attributes: g.attrs })),
        valueText: '',
        attributes: child.attrs,
      }
    : null
  return [
    name,
    {
      name,
      type: '',
      tagName: 'Property',
      children: inner ? [inner] : [],
      valueText: '',
      attributes: {},
    },
  ]
}

function obj(type: string, name: string, props: [string, FcstdProperty][]): FcstdObject {
  return { type, name, properties: new Map(props) }
}

function linkSubProp(name: string, target: string, subs: string[]): [string, FcstdProperty] {
  return [
    name,
    {
      name,
      type: 'App::PropertyLinkSub',
      tagName: 'Property',
      children: [{
        name: 'LinkSub',
        type: '',
        tagName: 'LinkSub',
        children: subs.map((s) => ({
          name: 'Sub', type: '', tagName: 'Sub', children: [], valueXml: '', valueText: '', attributes: { value: s },
        })),
        valueXml: '',
        valueText: '',
        attributes: { value: target, count: String(subs.length) },
      }],
      valueXml: '',
      valueText: '',
      attributes: {},
    },
  ]
}

function shapeProp(file: string): [string, FcstdProperty] {
  return prop('Shape', { name: 'Part', attrs: { file } })
}

function filletObj(name: string, base: string, subs: string[], radius = 2): FcstdObject {
  return obj('PartDesign::Fillet', name, [
    linkSubProp('Base', base, subs),
    ['Radius', {
      name: 'Radius', type: '', tagName: 'Property',
      children: [{ name: 'Float', type: '', tagName: 'Float', children: [], valueXml: '', valueText: '', attributes: { value: String(radius) } }],
      valueXml: '', valueText: '', attributes: {},
    }],
    shapeProp(`${name}.Shape.brp`),
  ])
}

function chamferObj(name: string, base: string, subs: string[], size = 1): FcstdObject {
  return obj('PartDesign::Chamfer', name, [
    linkSubProp('Base', base, subs),
    ['Size', {
      name: 'Size', type: '', tagName: 'Property',
      children: [{ name: 'Float', type: '', tagName: 'Float', children: [], valueXml: '', valueText: '', attributes: { value: String(size) } }],
      valueXml: '', valueText: '', attributes: {},
    }],
    shapeProp(`${name}.Shape.brp`),
  ])
}

const tr = (
  o: FcstdObject,
  inputVar: (d: string) => string | undefined,
  docObjects: readonly FcstdObject[],
  shapeCarriers: ReadonlySet<string>,
  isDirect: (v: string) => boolean,
) => translateObject(
  o, inputVar, docObjects, shapeCarriers,
  undefined, undefined, undefined, undefined, undefined, undefined, undefined,
  undefined, undefined, undefined, undefined, undefined, undefined, undefined,
  isDirect,
)

const edgeNStrings = (call: CadCall): string[] =>
  ((call.params as { edges?: unknown[] } | undefined)?.edges ?? [])
    .map((e) => (isTopoRefExpr(e) ? renderTopoRef(e) : isJsExpr(e) ? (e as { __jsExpr: string }).__jsExpr : ''))

describe('P1: PartDesign::Fillet/Chamfer edgeN on direct-import Base', () => {
  it('Fillet emits occt.edgeN(base, n) when Base var is a proven direct import', () => {
    const base = obj('Part::Feature', 'FrozenCarrier', [shapeProp('PartShape1.brp')])
    const fillet = filletObj('Fillet', 'FrozenCarrier', ['Edge3', 'Edge1'], 2)
    const v = tr(fillet, (d) => (d === 'FrozenCarrier' ? 'FrozenCarrier' : undefined),
      [base, fillet], new Set(['FrozenCarrier', 'Fillet']), () => true)
    expect(v.kind).toBe('translated')
    if (v.kind !== 'translated') return
    const call = v.calls[0]!
    expect(call.op).toBe('cad.fillet')
    expect(edgeNStrings(call)).toEqual(['cad.edges(FrozenCarrier).nth(2, { kernel: \'occt\' })', 'cad.edges(FrozenCarrier).nth(0, { kernel: \'occt\' })'])
  })

  it('Fillet without the proof keeps the fail-closed chained-dressup shape-asset fallback', () => {
    const base = obj('Part::Feature', 'FrozenCarrier', [shapeProp('PartShape1.brp')])
    const fillet = filletObj('Fillet', 'FrozenCarrier', ['Edge3'], 2)
    const v = translateObject(fillet, (d) => (d === 'FrozenCarrier' ? 'FrozenCarrier' : undefined),
      [base, fillet], new Set(['FrozenCarrier', 'Fillet']))
    expect(v.kind).toBe('translated')
    if (v.kind !== 'translated') return
    expect(v.reason).toContain('chained-dressup fallback')
    expect(v.calls[0]!.op).toBe('cad.import_brep')
  })

  it('chained Fillet (Base = another frozen Fillet) uses edgeN when that base var is a direct import', () => {
    const inner = filletObj('Fillet000', 'Pad', ['Edge1'], 1)
    const outer = filletObj('Fillet001', 'Fillet000', ['Edge4', 'Edge5'], 1)
    const pad = obj('PartDesign::Pad', 'Pad', [shapeProp('Pad.Shape.brp')])
    const vars = new Map([['Pad', 'PadVar'], ['Fillet000', 'FrozenInner']])
    const v = tr(outer, (d) => vars.get(d), [pad, inner, outer],
      new Set(['Pad', 'Fillet000', 'Fillet001']), (v2) => v2 === 'FrozenInner')
    expect(v.kind).toBe('translated')
    if (v.kind !== 'translated') return
    expect(v.calls[0]!.op).toBe('cad.fillet')
    expect(edgeNStrings(v.calls[0]!)).toEqual(['cad.edges(FrozenInner).nth(3, { kernel: \'occt\' })', 'cad.edges(FrozenInner).nth(4, { kernel: \'occt\' })'])
    // Base var itself (not the chain union) is the fillet's input
    expect(v.calls[0]!.inputs).toEqual(['FrozenInner'])
  })

  it('Chamfer emits occt.edgeN edges and keeps the chamfer shape params', () => {
    const base = obj('Part::Cut', 'Cut001', [shapeProp('Cut001.Shape.brp')])
    const chamfer = chamferObj('Chamfer', 'Cut001', ['Edge2', 'Edge6'], 1.5)
    const v = tr(chamfer, (d) => (d === 'Cut001' ? 'CutVar' : undefined),
      [base, chamfer], new Set(['Cut001', 'Chamfer']), (x) => x === 'CutVar')
    expect(v.kind).toBe('translated')
    if (v.kind !== 'translated') return
    const call = v.calls[0]!
    expect(call.op).toBe('cad.chamfer')
    expect(edgeNStrings(call)).toEqual(['cad.edges(CutVar).nth(1, { kernel: \'occt\' })', 'cad.edges(CutVar).nth(5, { kernel: \'occt\' })'])
    expect((call.params as { width?: number }).width).toBe(1.5)
  })
})