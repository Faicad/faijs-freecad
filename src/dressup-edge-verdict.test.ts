import { describe, it, expect } from 'vitest'
import { adjudicateDressupEdges, adjudicateSubelementReference, type DressupEdgeAdjudicationInput } from './dressup-edge-verdict.js'
import type { EdgeOrdinalRemap } from './edge-remap.js'

const parametricResolver: NonNullable<DressupEdgeAdjudicationInput['resolve']> = (req) => ({
  kind: 'shape-expression',
  expr: `cad.edgeN(${req.targetVar}, ${req.ordinal})`,
  evidence: 'parametric-ordinal-witness',
})
const topoResolver: NonNullable<DressupEdgeAdjudicationInput['resolve']> = (req) => ({
  kind: 'shape-expression',
  expr: `cad.topo('${req.elementType}', ${req.targetVar}, {"type":"indexed","base":"prof-top","index":0})`,
  evidence: 'topo-lineage',
})
const noProofResolver: NonNullable<DressupEdgeAdjudicationInput['resolve']> = (req) => ({
  kind: 'fallback-l3',
  reason: `target-ordinal-unproven:${req.targetName}`,
})

function baseInput(over: Partial<DressupEdgeAdjudicationInput> = {}): DressupEdgeAdjudicationInput {
  return {
    variant: 'pd-fillet',
    baseName: 'Base',
    baseVar: 'Base',
    baseType: 'PartDesign::Pad',
    edgeOrdinals: [2],
    hasBaseSubs: true,
    isDirectImportVar: false,
    sharedBaseDressup: false,
    shapeCarrier: true,
    resolve: noProofResolver,
    releasePolicyGatesWithC2: true,
    ...over,
  }
}

describe('S3 unified dressup edge verdict', () => {
  it('falls back with the exact missing-base reason', () => {
    const v = adjudicateDressupEdges(baseInput({ baseVar: undefined }))
    expect(v).toMatchObject({ kind: 'fallback-l3', style: 'generic', reason: 'fillet-missing-base' })
  })

  it('keeps chained-dressup gate closed without C2 proof and opens it with C2 proof', () => {
    const closed = adjudicateDressupEdges(baseInput({
      baseType: 'PartDesign::Fillet', resolve: noProofResolver,
    }))
    expect(closed).toMatchObject({
      kind: 'fallback-l3', style: 'chained-dressup',
      bakedReason: 'fillet-chained-dressup-no-shape-asset:Base',
    })
    const open = adjudicateDressupEdges(baseInput({
      baseType: 'PartDesign::Fillet', resolve: parametricResolver,
    }))
    expect(open).toMatchObject({
      kind: 'shape-expression', argStyle: 'edgeN', evidence: 'parametric-ordinal-witness', ordinals: [2],
    })
    if (open.kind === 'shape-expression') expect(open.releasedPolicies).toContain('chained-dressup')
  })

  it('prefers persistent topo-lineage emission and releases policy gates without C2 ordinal witness', () => {
    const open = adjudicateDressupEdges(baseInput({
      baseType: 'PartDesign::Fillet', edgeOrdinals: [2, 3], resolve: topoResolver,
    }))
    expect(open).toMatchObject({
      kind: 'shape-expression',
      argStyle: 'topoRef',
      evidence: 'topo-lineage',
      ordinals: [2, 3],
      edgeExprs: [
        `cad.topo('edge', Base, {"type":"indexed","base":"prof-top","index":0})`,
        `cad.topo('edge', Base, {"type":"indexed","base":"prof-top","index":0})`,
      ],
    })
    if (open.kind === 'shape-expression') {
      expect(open.releasedPolicies).toContain('chained-dressup')
    }
  })

  it('fails closed to edgeRef when topo-lineage is partial and C2 is absent', () => {
    const v = adjudicateDressupEdges(baseInput({
      baseType: 'PartDesign::Pad',
      edgeOrdinals: [2, 3],
      resolve: (req) => (req.ordinal === 2 ? topoResolver(req) : noProofResolver(req)),
    }))
    expect(v).toMatchObject({
      kind: 'shape-expression', argStyle: 'edgeRef', evidence: 'identity-remap', ordinals: [2, 3],
    })
  })

  it('transformed-base gate requires both C2 proof and releasePolicyGatesWithC2', () => {
    const gated = adjudicateDressupEdges(baseInput({
      baseType: 'PartDesign::Mirrored', resolve: parametricResolver, releasePolicyGatesWithC2: false,
    }))
    expect(gated).toMatchObject({ kind: 'fallback-l3', reason: 'fillet-transformed-base:PartDesign::Mirrored' })
    const open = adjudicateDressupEdges(baseInput({
      baseType: 'PartDesign::Mirrored', resolve: parametricResolver,
    }))
    expect(open.kind).toBe('shape-expression')
    if (open.kind === 'shape-expression') expect(open.releasedPolicies).toContain('transformed-base')
  })

  it('subtractive-base gate stays chamfer-only and opens with C2 proof', () => {
    const closed = adjudicateDressupEdges(baseInput({
      variant: 'pd-chamfer', baseType: 'PartDesign::Pocket', resolve: noProofResolver,
    }))
    expect(closed).toMatchObject({ kind: 'fallback-l3', reason: 'chamfer-on-subtractive-base:Base' })
    const open = adjudicateDressupEdges(baseInput({
      variant: 'pd-chamfer', baseType: 'PartDesign::Pocket', resolve: parametricResolver,
    }))
    expect(open.kind).toBe('shape-expression')
    if (open.kind === 'shape-expression') expect(open.releasedPolicies).toContain('on-subtractive-base')
    // Fillet on a subtractive base never hits the D2 gate.
    const fillet = adjudicateDressupEdges(baseInput({
      variant: 'pd-fillet', baseType: 'PartDesign::Pocket', resolve: noProofResolver,
    }))
    expect(fillet).toMatchObject({ kind: 'shape-expression', argStyle: 'edgeRef', evidence: 'identity-remap' })
  })

  it('Part non-partdesign-base gate opens only with C2 proof, on-thicken stays closed', () => {
    const closed = adjudicateDressupEdges(baseInput({
      variant: 'part-fillet', baseType: 'Part::Cut', resolve: noProofResolver,
    }))
    expect(closed).toMatchObject({ kind: 'fallback-l3', reason: 'fillet-non-partdesign-base:Part::Cut' })
    const open = adjudicateDressupEdges(baseInput({
      variant: 'part-fillet', baseType: 'Part::Cut', resolve: parametricResolver,
    }))
    expect(open.kind).toBe('shape-expression')
    if (open.kind === 'shape-expression') {
      expect(open.argStyle).toBe('edgeN')
      expect(open.releasedPolicies).toContain('non-partdesign-base')
    }
    const thicken = adjudicateDressupEdges(baseInput({
      variant: 'part-fillet', baseType: 'Part::Offset', resolve: parametricResolver,
    }))
    expect(thicken).toMatchObject({ kind: 'fallback-l3', reason: 'fillet-on-thicken-nameless' })
  })

  it('non-edge-sub reports the dedicated fallback style (FaceN is not emitted as EdgeN)', () => {
    const v = adjudicateDressupEdges(baseInput({ edgeOrdinals: undefined, hasBaseSubs: true }))
    expect(v).toMatchObject({
      kind: 'fallback-l3', style: 'non-edge-sub', reason: 'fillet-non-edge-sub',
      bakedReason: 'fillet-non-edge-sub',
    })
  })

  it('never lets C2 witness bypass an edge-remap ok:false drift failure', () => {
    const remap: EdgeOrdinalRemap = { ok: false, reason: 'unstable-chain' }
    const v = adjudicateDressupEdges(baseInput({
      baseType: 'PartDesign::Pad', resolve: parametricResolver, remap,
    }))
    expect(v).toMatchObject({
      kind: 'fallback-l3', reason: 'fillet-edge-lineage-unresolvable: unstable-chain',
    })
  })

  it('uses edgeRef with remapped ordinals when C2 proof is partial, and keeps Part mapped check', () => {
    const remap: EdgeOrdinalRemap = { ok: true, map: new Map([[2, 7], [3, 8]]) }
    const partial = adjudicateDressupEdges(baseInput({
      baseType: 'PartDesign::Pad', edgeOrdinals: [2, 3],
      resolve: (req) => (req.ordinal === 2 ? parametricResolver(req) : noProofResolver(req)),
      remap,
    }))
    expect(partial).toMatchObject({
      kind: 'shape-expression', argStyle: 'edgeRef', evidence: 'edge-remap', ordinals: [7, 8],
    })
    const part = adjudicateDressupEdges(baseInput({
      variant: 'part-fillet', baseType: 'Part::Cut', edgeOrdinals: [2],
      resolve: parametricResolver, remap,
    }))
    expect(part).toMatchObject({
      kind: 'shape-expression', argStyle: 'edgeN', evidence: 'parametric-ordinal-witness', ordinals: [2],
    })
  })

  it('unifies Surface::Filling boundary target proof with legacy reasons', () => {
    const directNoResolver = adjudicateSubelementReference({
      targetVar: 'V', targetName: 'Base', elementType: 'edge', ordinal: 3, directImport: true,
    })
    expect(directNoResolver).toMatchObject({ kind: 'shape-expression', expr: 'cad.edgeN(V, 3)' })
    const unproven = adjudicateSubelementReference({
      targetVar: 'V', targetName: 'Base', elementType: 'face', ordinal: 2, directImport: false, resolve: noProofResolver,
    })
    expect(unproven).toMatchObject({ kind: 'fallback-l3', reason: 'target-ordinal-unproven:Base' })
    const paramFail = adjudicateSubelementReference({
      targetVar: 'V', targetName: 'Base', elementType: 'face', ordinal: 2, directImport: false,
      resolve: () => ({ kind: 'fallback-l3', reason: 'parametric-ordinal-witness-failed:count-mismatch' }),
    })
    expect(paramFail).toMatchObject({ kind: 'fallback-l3', reason: 'parametric-ordinal-witness-failed:count-mismatch' })
    const topo = adjudicateSubelementReference({
      targetVar: 'V', targetName: 'Base', elementType: 'edge', ordinal: 3, directImport: false, resolve: topoResolver,
    })
    expect(topo).toMatchObject({
      kind: 'shape-expression',
      expr: `cad.topo('edge', V, {"type":"indexed","base":"prof-top","index":0})`,
      evidence: 'topo-lineage',
    })
  })
})