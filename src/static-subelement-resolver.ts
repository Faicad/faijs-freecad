/**
 * S1 — static sub-element verdict resolver.
 *
 * Every sub-element reference chosen for emission must carry a statically
 * proven evidence kind. If no witness is available the resolver returns an
 * explicit fallback verdict (caller bakes / imports L3′); it never guesses an
 * ordinal or presumes runtime success.
 */
import type {
  OrdinalSequenceWitnessResult,
  SubshapeType,
} from './subshape-witness.js';

export type StaticSubelementVerdict =
  | {
      kind: 'shape-expression';
      expr: string;
      evidence:
        | 'direct-import-ordinal'
        | 'parametric-ordinal-witness'
        | 'topo-lineage'
        | 'geom-selector';
    }
  | { kind: 'fallback-l3'; reason: string };

export interface StaticSubelementRequest {
  targetVar: string;
  targetName: string;
  elementType: SubshapeType;
  /** 1-based IndexedName ordinal (Edge1 → 1). */
  ordinal: number;
  directImport: boolean;
  /** S1b: parametric L1/L2 target ordinal witness — full subshape signature
   *  sequence equality between the emitted candidate and the saved `.brp`. */
  parametricOrdinalWitness?: OrdinalSequenceWitnessResult;
  /** P2/S3 C1′: rendered TopoKey role expression for this sub-element, read at
   *  conversion time from the candidate shape's TopoJournal and matched to the
   *  source EdgeN by static geometry identity. Emits `cad.topo` (persistent
   *  semantic identity), never an ordinal lookup. */
  topoRoleExpr?: string;
}

function constructorFor(elementType: SubshapeType): 'cad.edgeN' | 'cad.faceN' | 'cad.vertexN' {
  if (elementType === 'face') return 'cad.faceN';
  if (elementType === 'vertex') return 'cad.vertexN';
  return 'cad.edgeN';
}

export function resolveStaticSubelement(req: StaticSubelementRequest): StaticSubelementVerdict {
  if (!Number.isInteger(req.ordinal) || req.ordinal < 1) {
    return { kind: 'fallback-l3', reason: `invalid-${req.elementType}-ordinal:${req.ordinal}` };
  }
  const ctor = constructorFor(req.elementType);
  if (req.directImport) {
    return {
      kind: 'shape-expression',
      expr: `${ctor}(${req.targetVar}, ${req.ordinal})`,
      evidence: 'direct-import-ordinal',
    };
  }
  if (req.topoRoleExpr) {
    if (req.elementType !== 'edge') {
      return { kind: 'fallback-l3', reason: `topo-lineage-unsupported-element:${req.elementType}` };
    }
    return {
      kind: 'shape-expression',
      expr: `cad.topo('${req.elementType}', ${req.targetVar}, ${req.topoRoleExpr})`,
      evidence: 'topo-lineage',
    };
  }
  if (req.parametricOrdinalWitness) {
    if (!req.parametricOrdinalWitness.ok) {
      return {
        kind: 'fallback-l3',
        reason: `parametric-ordinal-witness-failed:${req.parametricOrdinalWitness.reason}`,
      };
    }
    const count = req.parametricOrdinalWitness.counts[req.elementType];
    if (req.ordinal > count) {
      return {
        kind: 'fallback-l3',
        reason: `parametric-ordinal-out-of-range:${req.targetName}:${req.elementType}${req.ordinal}>${count}`,
      };
    }
    return {
      kind: 'shape-expression',
      expr: `${ctor}(${req.targetVar}, ${req.ordinal})`,
      evidence: 'parametric-ordinal-witness',
    };
  }
  return { kind: 'fallback-l3', reason: `target-ordinal-unproven:${req.targetName}` };
}

/** True when the request can emit a proven shape-expression. */
export function isProvenSubelement(req: StaticSubelementRequest): boolean {
  return resolveStaticSubelement(req).kind === 'shape-expression';
}