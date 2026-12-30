/**
 * S3 — unified static dressup edge verdict.
 *
 * One adjudicator for PartDesign/Part Fillet/Chamfer edge selection. It runs the
 * fixed short-circuit order C1 (offline evidence / policy gates) → C2 (full
 * subshape signature ordinal witness) → C3 (convert-time edge remap / identity)
 * → explicit L3′ fallback. The translator must emit only the returned
 * `shape-expression`; every other outcome is a structured `fallback-l3` with a
 * concrete reason. No runtime attempt or runtime ordinal probing is allowed.
 *
 * S3 gate release: the old policy freeze gates (`chained-dressup`,
 * `transformed-base`, `non-partdesign-base`, `on-subtractive-base`) are released
 * only when `releasePolicyGatesWithC2` is set (the convert-time certificate is
 * available) AND every selected edge carries either the persistent
 * `topo-lineage` witness (candidate TopoJournal role matched to the source
 * EdgeN by static geometry identity) or the S1b `parametric-ordinal-witness`
 * (C2 full-sequence signature equality between the emitted candidate and the
 * saved `.brp`). Persistent TopoKey emission takes precedence. Without such a
 * proof the gates stay closed with the exact legacy reasons.
 */
import type { EdgeOrdinalRemap } from './edge-remap.js';
import type { StaticSubelementRequest, StaticSubelementVerdict } from './static-subelement-resolver.js';

export type DressupVariant = 'pd-fillet' | 'pd-chamfer' | 'part-fillet' | 'part-chamfer';

export const TRANSFORMED_DRESSUP_BASE_TYPES: ReadonlySet<string> = new Set([
  'PartDesign::Mirrored',
  'Part::Mirroring',
  'PartDesign::MultiTransform',
  'PartDesign::LinearPattern',
  'PartDesign::PolarPattern',
]);

const UNSTABLE_DRESSED_BASE_TYPES: ReadonlySet<string> = new Set([
  'PartDesign::PolarPattern',
  'PartDesign::LinearPattern',
  'PartDesign::Mirrored',
  'PartDesign::MultiTransform',
  'PartDesign::AdditiveLoft',
  'PartDesign::SubtractiveLoft',
  'PartDesign::Thickness',
]);

export interface DressupEdgeAdjudicationInput {
  variant: DressupVariant;
  baseName?: string;
  baseVar?: string;
  baseType?: string;
  /** 1-based EdgeN ordinals parsed from Base.subs / binary FilletEdges. */
  edgeOrdinals?: readonly number[];
  /** True when Base has at least one Sub element (PartDesign branches). */
  hasBaseSubs: boolean;
  /** Part::Fillet/Chamfer binary FilletEdges member absent or empty. */
  entriesMissing?: boolean;
  useAllEdges?: boolean;
  isDirectImportVar: boolean;
  sharedBaseDressup: boolean;
  shapeCarrier: boolean;
  resolve?: (req: StaticSubelementRequest) => StaticSubelementVerdict;
  remap?: EdgeOrdinalRemap;
  /** Explicit reason when a FaceN selection could not be expanded statically. */
  unexpandableSubReason?: string;
  /** True when ordinals came from a FaceN→edge expansion (requires C2/direct proof). */
  faceExpanded?: boolean;
  /** Branch-specific numeric validation run after edge-sub checks, before remap. */
  validate?: () => string | undefined;
  /** Set only when the convert-time C2 witness certificate is wired in. */
  releasePolicyGatesWithC2?: boolean;
}

export type DressupEdgeVerdict =
  | {
      kind: 'shape-expression';
      argStyle: 'edgeN' | 'edgeRef' | 'topoRef';
      ordinals: number[];
      /** For argStyle=topoRef: per-edge `cad.topo(...)` expressions. */
      edgeExprs?: string[];
      evidence:
        | 'direct-import-ordinal'
        | 'parametric-ordinal-witness'
        | 'topo-lineage'
        | 'edge-remap'
        | 'identity-remap';
      releasedPolicies: string[];
    }
  | {
      kind: 'fallback-l3';
      style: 'generic' | 'chained-dressup' | 'non-edge-sub';
      reason: string;
      /** For style=chained-dressup / non-edge-sub when no shape carrier exists. */
      bakedReason?: string;
    };

function dressupKind(variant: DressupVariant): 'fillet' | 'chamfer' {
  return variant.endsWith('fillet') ? 'fillet' : 'chamfer';
}

function fallback(
  reason: string,
  style: 'generic' | 'chained-dressup' | 'non-edge-sub' = 'generic',
  bakedReason?: string,
): DressupEdgeVerdict {
  return { kind: 'fallback-l3', style, reason, bakedReason };
}

export function adjudicateDressupEdges(input: DressupEdgeAdjudicationInput): DressupEdgeVerdict {
  const kind = dressupKind(input.variant);
  const isPd = input.variant === 'pd-fillet' || input.variant === 'pd-chamfer';
  if (!input.baseVar) return fallback(`${kind}-missing-base`);

  const ordinals = input.edgeOrdinals ? [...input.edgeOrdinals] : undefined;
  const hasOrdinals = ordinals !== undefined && ordinals.length > 0;
  const proofs = (
    evidence: 'parametric-ordinal-witness' | 'topo-lineage',
    ns: readonly number[] | undefined,
  ): StaticSubelementVerdict[] | undefined => {
    if (!input.resolve || !input.baseName || ns === undefined || ns.length === 0) return undefined;
    const out = ns.map((n) => input.resolve!({
      targetVar: input.baseVar!, targetName: input.baseName!, elementType: 'edge', ordinal: n, directImport: false,
    }));
    return out.every((proof) =>
      proof.kind === 'shape-expression' && proof.evidence === evidence,
    )
      ? out
      : undefined;
  };
  const mappedPre = ordinals?.map((n) => (input.remap?.ok ? (input.remap.map.get(n) ?? n) : n));

  const directRaw = input.isDirectImportVar;
  const directLike = directRaw;
  // C2: PartDesign checks the requested ordinals; Part-workbench's legacy path
  // checks the remapped ordinals (then emits the original EdgeN on success).
  const c2CheckOrdinals = isPd ? ordinals : mappedPre;
  const witnessProven = !directLike && proofs('parametric-ordinal-witness', c2CheckOrdinals) !== undefined;
  // Persistent TopoKey lineage is matched against the *source* EdgeN ordinals.
  // It does not depend on remap's runtime ordinal, but remap drift still fails
  // closed below (never bypassed).
  const topoProofs = !directLike ? proofs('topo-lineage', ordinals) : undefined;
  const topoProven = topoProofs !== undefined;
  const paramProven = witnessProven || topoProven;
  const release = input.releasePolicyGatesWithC2 === true && paramProven;
  const releasedPolicies: string[] = [];

  // --- policy gates (C1) ----------------------------------------------------
  if (input.baseType && TRANSFORMED_DRESSUP_BASE_TYPES.has(input.baseType)) {
    const blocked = isPd ? !directLike && !release : !release;
    if (blocked) return fallback(`${kind}-transformed-base:${input.baseType}`, 'generic');
    releasedPolicies.push('transformed-base');
  }

  if (isPd) {
    const unstableDressupBase =
      (input.baseType !== undefined && UNSTABLE_DRESSED_BASE_TYPES.has(input.baseType)) ||
      (input.baseType !== undefined && !input.baseType.startsWith('PartDesign::') && input.shapeCarrier);
    const chainedDressup =
      input.baseType === 'PartDesign::Fillet' ||
      input.baseType === 'PartDesign::Chamfer' ||
      input.sharedBaseDressup ||
      unstableDressupBase;
    if (!directLike && chainedDressup && !release) {
      return fallback(
        'chained-dressup',
        'chained-dressup',
        `${kind}-chained-dressup-no-shape-asset:${input.baseName}`,
      );
    }
    if (!directLike && chainedDressup && release) releasedPolicies.push('chained-dressup');
    if (
      input.variant === 'pd-chamfer' && !directLike &&
      (input.baseType === 'PartDesign::Pocket' || input.baseType === 'Part::Cut') && !release
    ) {
      return fallback(`chamfer-on-subtractive-base:${input.baseName}`, 'generic');
    }
    if (
      input.variant === 'pd-chamfer' && !directLike &&
      (input.baseType === 'PartDesign::Pocket' || input.baseType === 'Part::Cut') && release
    ) releasedPolicies.push('on-subtractive-base');
  } else {
    if (
      input.baseType !== undefined && !input.baseType.startsWith('PartDesign::') && input.shapeCarrier && !release
    ) {
      return fallback(`${kind}-non-partdesign-base:${input.baseType}`, 'generic');
    }
    if (
      input.baseType !== undefined && !input.baseType.startsWith('PartDesign::') && input.shapeCarrier && release
    ) releasedPolicies.push('non-partdesign-base');
    if (input.baseType === 'Part::Offset') return fallback(`${kind}-on-thicken-nameless`, 'generic');
  }

  if (isPd && input.useAllEdges) return fallback(`${kind}-all-edges-unsupported`, 'generic');
  if (!isPd && input.entriesMissing) return fallback(`${kind}-edges-data-missing`, 'generic');
  if (isPd && !input.hasBaseSubs) return fallback(`${kind}-no-edges`, 'generic');
  if (isPd && !ordinals) {
    if (input.unexpandableSubReason) return fallback(input.unexpandableSubReason, 'generic');
    return fallback(`${kind}-non-edge-sub`, 'non-edge-sub', `${kind}-non-edge-sub`);
  }
  if (!hasOrdinals) return fallback(`${kind}-no-edges`, 'generic');
  if (input.validate) {
    const bad = input.validate();
    if (bad) return fallback(bad, 'generic');
  }

  // edge-remap drift detection stays fail-closed (C1) and is never bypassed by C2.
  if (!directLike && input.remap && !input.remap.ok) {
    return fallback(`${kind}-edge-lineage-unresolvable: ${input.remap.reason}`, 'generic');
  }
  // A FaceN expansion may only ship when the base target ordinal domain is
  // statically proven (direct import / placed / C2 parametric witness); runtime
  // edgeRef over an expanded face boundary list is ambiguous and forbidden.
  if (isPd && input.faceExpanded && !directLike && !paramProven) {
    return fallback(`${kind}-face-expand-ordinal-unproven:${input.baseName}`, 'generic');
  }

  // --- C2 / C3 emission -----------------------------------------------------
  if (isPd && directLike) {
    return {
      kind: 'shape-expression', argStyle: 'edgeN', ordinals,
      evidence: 'direct-import-ordinal', releasedPolicies,
    };
  }
  if (topoProven && topoProofs) {
    return {
      kind: 'shape-expression',
      argStyle: 'topoRef',
      ordinals,
      edgeExprs: topoProofs.map((p) => (p.kind === 'shape-expression' ? p.expr : '')),
      evidence: 'topo-lineage',
      releasedPolicies,
    };
  }
  if (isPd && paramProven) {
    return {
      kind: 'shape-expression', argStyle: 'edgeN', ordinals,
      evidence: 'parametric-ordinal-witness', releasedPolicies,
    };
  }
  if (!isPd && paramProven) {
    return {
      kind: 'shape-expression', argStyle: 'edgeN', ordinals,
      evidence: 'parametric-ordinal-witness', releasedPolicies,
    };
  }
  const mapped = mappedPre ?? ordinals;
  return {
    kind: 'shape-expression',
    argStyle: 'edgeRef',
    ordinals: mapped,
    evidence: input.remap?.ok ? 'edge-remap' : 'identity-remap',
    releasedPolicies,
  };
}

export interface SubelementReferenceInput {
  targetVar: string;
  targetName: string;
  elementType: 'edge' | 'face' | 'vertex';
  ordinal: number;
  directImport: boolean;
  resolve?: (req: StaticSubelementRequest) => StaticSubelementVerdict;
}

export type SubelementReferenceVerdict =
  | {
      kind: 'shape-expression';
      expr: string;
      evidence: 'direct-import-ordinal' | 'parametric-ordinal-witness' | 'topo-lineage' | 'geom-selector';
    }
  | { kind: 'fallback-l3'; reason: string };

/**
 * S3: single static proof gate for non-dressup sub-element consumers
 * (Surface::Filling boundary edges/faces, Binder sub elements). Preserves the
 * legacy reason shape: only parametric witness failures keep their detailed
 * reason, everything else reports `target-ordinal-unproven:<name>`.
 */
export function adjudicateSubelementReference(input: SubelementReferenceInput): SubelementReferenceVerdict {
  if (!input.resolve) {
    if (!input.directImport) return { kind: 'fallback-l3', reason: `target-ordinal-unproven:${input.targetName}` };
    const ctor = input.elementType === 'face' ? 'cad.faceN' : input.elementType === 'vertex' ? 'cad.vertexN' : 'cad.edgeN';
    return { kind: 'shape-expression', expr: `${ctor}(${input.targetVar}, ${input.ordinal})`, evidence: 'direct-import-ordinal' };
  }
  const proof = input.resolve({
    targetVar: input.targetVar,
    targetName: input.targetName,
    elementType: input.elementType,
    ordinal: input.ordinal,
    directImport: input.directImport,
  });
  if (proof.kind === 'shape-expression') {
    return { kind: 'shape-expression', expr: proof.expr, evidence: proof.evidence };
  }
  return {
    kind: 'fallback-l3',
    reason: proof.reason.startsWith('parametric-ordinal-witness-failed:')
      ? proof.reason
      : `target-ordinal-unproven:${input.targetName}`,
  };
}