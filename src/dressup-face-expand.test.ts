import { describe, it, expect } from 'vitest'
import { expandDressupFaceSelection, type DressupFaceExpansion } from './dressup-face-expand.js'
import type { EdgeRemapKernel } from './edge-remap.js'
import { translateObject, isJsExpr, type CadCall } from './feature-translate.js'
import { isTopoRefExpr, renderTopoRef } from './topology-ref.js'
import type { FcstdObject, FcstdProperty } from './document.js'
import type { StaticSubelementRequest, StaticSubelementVerdict } from './static-subelement-resolver.js'

interface FakeEdge {
  kind: 'edge'; id: string; geom: string; len: number; pts: [number, number, number][]; verts: { pos: { x: number; y: number; z: number } }[]
}
interface FakeFace { kind: 'face'; edges: FakeEdge[] }
interface FakeShape { kind: 'shape'; edges: FakeEdge[]; faces: FakeFace[] }
function edge(id: string, p0: number, p1: number, geom = 'line'): FakeEdge {
  const pts: [number, number, number][] = [[p0, 0, 0], [(p0 + p1) / 2, 0, 0], [p1, 0, 0]]
  return { kind: 'edge', id, geom, len: p1 - p0, pts, verts: [{ pos: { x: p0, y: 0, z: 0 } }, { pos: { x: p1, y: 0, z: 0 } }] }
}
function fakeKernel(shape: FakeShape): EdgeRemapKernel {
  const k = {
    fromBREP: () => shape,
    getSubShapes: (h: any, t: string) => {
      if (h?.kind === 'shape') return t === 'edge' ? h.edges : t === 'face' ? h.faces : []
      if (h?.kind === 'face' && t === 'edge') return h.edges
      if (h?.kind === 'edge' && t === 'vertex') return h.verts
      return []
    },
    vertexPosition: (v: any) => v.pos,
    curveType: (e: FakeEdge) => e.geom,
    curveParameters: (e: FakeEdge) => ({ first: 0, last: e.len }),
    curvePointAtParam: (e: FakeEdge, p: number) => ({ x: e.pts[0]![0] + p, y: 0, z: 0 }),
    curveLength: (e: FakeEdge) => e.len,
    release: () => {},
  }
  return k as unknown as EdgeRemapKernel
}

describe('S3 C3: expandDressupFaceSelection', () => {
  it('expands FaceN to boundary edge ordinals and unions explicit EdgeN selections', () => {
    const e1 = edge('e1', 0, 10)
    const e2 = edge('e2', 10, 20)
    const e3 = edge('e3', 20, 30)
    const face: FakeFace = { kind: 'face', edges: [e2, e1] }
    const shape: FakeShape = { kind: 'shape', edges: [e1, e2, e3], faces: [face] }
    const r = expandDressupFaceSelection({ brpText: 'brp', subs: ['Face1', 'Edge3', 'Edge2'], kernel: fakeKernel(shape) })
    expect(r).toEqual({ ok: true, faceOrdinals: [1], edgeOrdinals: [3, 2, 1] })
  })

  it('fails closed on ambiguous face-edge matching and out-of-range faces', () => {
    const e1 = edge('e1', 0, 10)
    const e1dup = edge('e1copy', 0, 10)
    const face: FakeFace = { kind: 'face', edges: [e1] }
    const ambiguousShape: FakeShape = { kind: 'shape', edges: [e1, e1dup], faces: [face] }
    expect(expandDressupFaceSelection({ brpText: 'brp', subs: ['Face1'], kernel: fakeKernel(ambiguousShape) }))
      .toEqual({ ok: false, reason: 'face-1-edge-match-2' })
    const noFaces: FakeShape = { kind: 'shape', edges: [e1], faces: [] }
    expect(expandDressupFaceSelection({ brpText: 'brp', subs: ['Face1'], kernel: fakeKernel(noFaces) }))
      .toEqual({ ok: false, reason: 'face-out-of-range:Face1>0' })
  })

  it('reports explicit reasons for missing brp, unsupported subs, and no face selection', () => {
    const shape: FakeShape = { kind: 'shape', edges: [edge('e1', 0, 10)], faces: [] }
    expect(expandDressupFaceSelection({ brpText: undefined, subs: ['Face1'], kernel: fakeKernel(shape) }))
      .toEqual({ ok: false, reason: 'base-brp-missing' })
    expect(expandDressupFaceSelection({ brpText: 'brp', subs: ['Vertex1'], kernel: fakeKernel(shape) }))
      .toEqual({ ok: false, reason: 'unsupported-link-sub:Vertex1' })
    expect(expandDressupFaceSelection({ brpText: 'brp', subs: ['Edge1'], kernel: fakeKernel(shape) }))
      .toEqual({ ok: false, reason: 'no-face-selection' })
  })
})

function prop(
  name: string,
  child: { name: string; attrs: Record<string, string> } | null = null,
): [string, FcstdProperty] {
  const inner = child
    ? {
        name: child.name, type: '', tagName: child.name,
        children: [], valueXml: '', valueText: '', attributes: child.attrs,
      }
    : null
  return [name, { name, type: '', tagName: 'Property', children: inner ? [inner] : [], valueText: '', attributes: {} }]
}
function linkSubProp(name: string, target: string, subs: string[]): [string, FcstdProperty] {
  return [name, {
    name, type: 'App::PropertyLinkSub', tagName: 'Property',
    children: [{
      name: 'LinkSub', type: '', tagName: 'LinkSub',
      children: subs.map((s) => ({ name: 'Sub', type: '', tagName: 'Sub', children: [], valueXml: '', valueText: '', attributes: { value: s } })),
      valueXml: '', valueText: '', attributes: { value: target, count: String(subs.length) },
    }],
    valueXml: '', valueText: '', attributes: {},
  }]
}
function obj(type: string, name: string, props: [string, FcstdProperty][]): FcstdObject {
  return { type, name, properties: new Map(props) }
}
function shapeProp(file: string): [string, FcstdProperty] {
  return prop('Shape', { name: 'Part', attrs: { file } })
}
function filletObj(name: string, base: string, subs: string[]): FcstdObject {
  return obj('PartDesign::Fillet', name, [
    linkSubProp('Base', base, subs),
    ['Radius', {
      name: 'Radius', type: '', tagName: 'Property',
      children: [{ name: 'Float', type: '', tagName: 'Float', children: [], valueXml: '', valueText: '', attributes: { value: '2' } }],
      valueXml: '', valueText: '', attributes: {},
    }],
    shapeProp(`${name}.Shape.brp`),
  ])
}
function tr(
  o: FcstdObject, dep: (d: string) => string | undefined, doc: FcstdObject[],
  carriers: Set<string>, isDirect: (v: string) => boolean,
  faceMap?: Map<string, DressupFaceExpansion>,
  resolve?: (r: StaticSubelementRequest) => StaticSubelementVerdict,
): ReturnType<typeof translateObject> {
  return translateObject(
    o, dep, doc, carriers,
    undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    undefined, undefined, undefined, undefined, undefined, undefined,
    isDirect, undefined, resolve, faceMap,
  )
}
const edgeNStrings = (call: CadCall): string[] =>
  ((call.params as { edges?: unknown[] } | undefined)?.edges ?? [])
    .map((e) => (isTopoRefExpr(e) ? renderTopoRef(e) : isJsExpr(e) ? (e as { __jsExpr: string }).__jsExpr : ''))

describe('S3 C3: FaceN expansion enters dressup translation as one call', () => {
  it('emits one cad.fillet call with the expanded edge list for a direct-import Base', () => {
    const base = obj('Part::Feature', 'BasePad', [shapeProp('BasePad.brp')])
    const fillet = filletObj('Fillet', 'BasePad', ['Face5'])
    const map = new Map<string, DressupFaceExpansion>([['Fillet', { ok: true, faceOrdinals: [5], edgeOrdinals: [4, 17] }]])
    const v = tr(fillet, (d) => (d === 'BasePad' ? 'BasePad' : undefined), [base, fillet], new Set(['BasePad', 'Fillet']), () => true, map)
    expect(v.kind).toBe('translated')
    if (v.kind !== 'translated') return
    expect(v.calls).toHaveLength(1)
    expect(v.calls[0]!.op).toBe('cad.fillet')
    expect(edgeNStrings(v.calls[0]!)).toEqual(['cad.edges(BasePad).nth(3, { kernel: \'occt\' })', 'cad.edges(BasePad).nth(16, { kernel: \'occt\' })'])
  })

  it('emits edgeN via C2 parametric witness once the base target has an ordinal witness', () => {
    const base = obj('PartDesign::Pad', 'Pad001', [shapeProp('Pad001.brp')])
    const fillet = filletObj('Fillet', 'Pad001', ['Face5'])
    const map = new Map<string, DressupFaceExpansion>([['Fillet', { ok: true, faceOrdinals: [5], edgeOrdinals: [1, 2] }]])
    const resolver = (): StaticSubelementVerdict => ({
      kind: 'shape-expression', expr: 'occt.edgeN(Pad001, 1)', evidence: 'parametric-ordinal-witness',
    })
    const v = tr(fillet, (d) => (d === 'Pad001' ? 'Pad001' : undefined), [base, fillet], new Set(['Fillet']), () => false, map, resolver)
    expect(v.kind).toBe('translated')
    if (v.kind !== 'translated') return
    expect(v.calls[0]!.op).toBe('cad.fillet')
    expect(edgeNStrings(v.calls[0]!)).toEqual(['cad.edges(Pad001).nth(0, { kernel: \'occt\' })', 'cad.edges(Pad001).nth(1, { kernel: \'occt\' })'])
  })

  it('keeps an explicit static-subelement fallback when expansion failed or no proof exists', () => {
    const base = obj('PartDesign::Pad', 'Pad001', [shapeProp('Pad001.brp')])
    const fillet = filletObj('Fillet', 'Pad001', ['Face5'])
    const failedMap = new Map<string, DressupFaceExpansion>([['Fillet', { ok: false, reason: 'face-1-edge-match-2' }]])
    const failed = tr(fillet, (d) => (d === 'Pad001' ? 'Pad001' : undefined), [base, fillet], new Set(['Fillet']), () => false, failedMap)
    expect(failed.kind).toBe('translated')
    if (failed.kind === 'translated') {
      expect(failed.calls[0]!.op).toBe('cad.import_brep')
      expect(failed.reason).toContain('static-subelement:fillet-face-expand-failed:face-1-edge-match-2')
    }
    const okMap = new Map<string, DressupFaceExpansion>([['Fillet', { ok: true, faceOrdinals: [5], edgeOrdinals: [1, 2] }]])
    const unproven = tr(fillet, (d) => (d === 'Pad001' ? 'Pad001' : undefined), [base, fillet], new Set(['Fillet']), () => false, okMap)
    expect(unproven.kind).toBe('translated')
    if (unproven.kind === 'translated') {
      expect(unproven.calls[0]!.op).toBe('cad.import_brep')
      expect(unproven.reason).toContain('fillet-face-expand-ordinal-unproven:Pad001')
    }
  })
})