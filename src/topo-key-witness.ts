/**
 * S3/P2 — static TopoKey lineage witness.
 *
 * Faijs shapes produced by native ops carry a TopoJournal (semantic roles such
 * as `indexed('prof-top', i)` / `fillet-rim(parent, side)`). During the
 * conversion-time gate/probe we already execute the emitted candidate shape;
 * this module reads that candidate's journal at conversion time and turns the
 * live edge role for a requested ordinal into a script expression. The
 * translator can then emit `cad.topo('edge', Base, role)` instead of relying on
 * a runtime ordinal lookup or a FreeCAD saved-enumeration ordinal.
 *
 * Matching source EdgeN → candidate edge is static:
 *   1. if the full-sequence ordinal witness already proved identical
 *      enumeration, candidate ordinal == source ordinal;
 *   2. otherwise the source edge signature must uniquely match exactly one
 *      candidate edge signature at the strict gate tolerance.
 * Any missing/ambiguous/untracked/oversized case fails closed.
 */
import { journalOfShape, shapeVariableNameOf } from '@faicad/faijs/topology/journal';
import {
  extractSubshapeSignatures,
  type SubshapeSignature,
  type SubshapeWitnessKernel,
  type OrdinalSequenceWitnessResult,
  type WitnessVec3,
} from './subshape-witness.js';

export interface EdgeTopoRoleExtraction {
  /** Source 1-based EdgeN ordinal → JS role expression for `cad.topo`. */
  roles: Map<number, string>;
  /** Per requested ordinal failure reason (only for ordinals without a role). */
  failures: Map<number, string>;
}

interface RuntimeRoleLike {
  readonly type?: unknown;
  readonly name?: unknown;
  readonly base?: unknown;
  readonly index?: unknown;
  readonly faces?: unknown;
  readonly edges?: unknown;
  readonly parent?: unknown;
  readonly side?: unknown;
}

interface RuntimeTopoKeyLike {
  readonly kind?: unknown;
  readonly origin?: unknown;
  readonly role?: RuntimeRoleLike;
}

interface RuntimeEntityLike {
  readonly role?: RuntimeRoleLike;
  readonly ordinals?: readonly number[];
  readonly state?: 'alive' | 'split';
}

function validIdentifier(name: string): boolean {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name);
}

/**
 * Render one structured Role as a JS object-literal expression. Nested TopoKeys
 * (xsect/incident/fillet-face/fillet-rim parent) embed their origin Shape as a
 * reference to the script variable bound to that Shape. Missing/ambiguous origin
 * names fail closed (`undefined`).
 */
function renderRole(role: RuntimeRoleLike | undefined): string | undefined {
  if (!role || typeof role !== 'object') return undefined;
  const type = role.type;
  switch (type) {
    case 'named':
      if (typeof role.name !== 'string') return undefined;
      return `{"type":"named","name":${JSON.stringify(role.name)}}`;
    case 'indexed':
      if (typeof role.base !== 'string' || typeof role.index !== 'number' || !Number.isInteger(role.index)) return undefined;
      return `{"type":"indexed","base":${JSON.stringify(role.base)},"index":${role.index}}`;
    case 'instance': {
      const base = renderRole(role.base as RuntimeRoleLike | undefined);
      if (!base || typeof role.index !== 'number' || !Number.isInteger(role.index)) return undefined;
      return `{"type":"instance","base":${base},"index":${role.index}}`;
    }
    case 'adjacent': {
      if (!Array.isArray(role.faces)) return undefined;
      const faces: string[] = [];
      for (const f of role.faces) {
        const r = renderRole(f as RuntimeRoleLike);
        if (!r) return undefined;
        faces.push(r);
      }
      return `{"type":"adjacent","faces":[${faces.join(',')}]}`;
    }
    case 'xsect': {
      if (!Array.isArray(role.faces) || role.faces.length !== 2) return undefined;
      const a = renderTopoKey(role.faces[0]);
      const b = renderTopoKey(role.faces[1]);
      if (!a || !b) return undefined;
      return `{"type":"xsect","faces":[${a},${b}]}`;
    }
    case 'incident': {
      if (!Array.isArray(role.edges)) return undefined;
      const edges: string[] = [];
      for (const e of role.edges) {
        const r = renderTopoKey(e);
        if (!r) return undefined;
        edges.push(r);
      }
      return `{"type":"incident","edges":[${edges.join(',')}]}`;
    }
    case 'fillet-face': {
      const parent = renderTopoKey(role.parent);
      if (!parent) return undefined;
      return `{"type":"fillet-face","parent":${parent}}`;
    }
    case 'fillet-rim': {
      const parent = renderTopoKey(role.parent);
      if (!parent || (role.side !== 'a' && role.side !== 'b' && role.side !== 'rim')) return undefined;
      return `{"type":"fillet-rim","parent":${parent},"side":${JSON.stringify(role.side)}}`;
    }
    default:
      return undefined;
  }
}

function renderTopoKey(value: unknown): string | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const key = value as RuntimeTopoKeyLike;
  if (key.kind !== 'face' && key.kind !== 'edge' && key.kind !== 'vertex') return undefined;
  let originName: string | undefined;
  try {
    originName = key.origin ? shapeVariableNameOf(key.origin as never) : undefined;
  } catch {
    originName = undefined;
  }
  if (!originName || !validIdentifier(originName)) return undefined;
  const role = renderRole(key.role);
  if (!role) return undefined;
  return `{"kind":${JSON.stringify(key.kind)},"origin":${originName},"role":${role}}`;
}

/**
 * Read the current top-layer live edge roles from a candidate Shape's journal
 * and map 0-based candidate ordinals → rendered role expression. Ambiguous
 * ordinals (split / multiple entities) are reported as failures.
 */
export function extractCandidateEdgeRoleExpressions(
  candidateShape: unknown,
): { rolesByOrdinal0: Map<number, string>; failuresByOrdinal0: Map<number, string> } | { error: string } {
  let journal: ReturnType<typeof journalOfShape>;
  try {
    journal = journalOfShape(candidateShape as never);
  } catch (e) {
    return { error: `journal-read-failed:${e instanceof Error ? e.message : String(e)}` };
  }
  if (!journal) return { error: 'no-journal' };
  if (journal.noTracking) return { error: 'no-tracking-journal' };

  const rolesByOrdinal0 = new Map<number, string>();
  const failuresByOrdinal0 = new Map<number, string>();
  const claims = new Map<number, number>();
  // Mirror faijs collectLiveBucketEntries: overlay layers top→parent, with
  // per-(origin, roleKey) first-seen wins and kind-qualified tombstones blocking
  // parent entries. Delta bucket keys are roleIndexKey(role); removed keys are
  // `${kind}\0${roleIndexKey(role)}` — no private role-key encoder needed.
  const seen = new Map<unknown, Map<string, RuntimeEntityLike>>();
  const blocked = new Map<unknown, Set<string>>();
  const prefix = 'edge\0';
  const layers: {
    edgeDeltas?: ReadonlyMap<unknown, ReadonlyMap<string, RuntimeEntityLike>>;
    removed?: ReadonlyMap<unknown, ReadonlySet<string>>;
    parent?: unknown;
  }[] = [];
  for (let layer: unknown = journal; layer; layer = (layer as { parent?: unknown }).parent) {
    layers.push(layer as (typeof layers)[number]);
  }
  for (const layer of layers) {
    for (const [origin, tombs] of layer.removed ?? []) {
      for (const key of tombs) {
        if (!key.startsWith(prefix)) continue;
        const roleKey = key.slice(prefix.length);
        if (seen.get(origin)?.has(roleKey) === true) continue;
        let set = blocked.get(origin);
        if (!set) {
          set = new Set();
          blocked.set(origin, set);
        }
        set.add(roleKey);
      }
    }
    for (const [origin, roles] of layer.edgeDeltas ?? []) {
      let seenForOrigin = seen.get(origin);
      const blockedForOrigin = blocked.get(origin);
      for (const [roleKey, entity] of roles) {
        if (seenForOrigin?.has(roleKey) === true || blockedForOrigin?.has(roleKey) === true) continue;
        if (!seenForOrigin) {
          seenForOrigin = new Map();
          seen.set(origin, seenForOrigin);
        }
        seenForOrigin.set(roleKey, entity);
      }
    }
  }
  for (const roles of seen.values()) {
    for (const entity of roles.values()) {
      const ords = Array.isArray(entity.ordinals) ? entity.ordinals : [];
      if (entity.state !== 'alive' || ords.length !== 1) {
        for (const o of ords) {
          if (Number.isInteger(o)) failuresByOrdinal0.set(o, 'journal-ambiguous-or-split');
        }
        continue;
      }
      const ordinal0 = ords[0]!;
      if (!Number.isInteger(ordinal0) || ordinal0 < 0) continue;
      claims.set(ordinal0, (claims.get(ordinal0) ?? 0) + 1);
      const roleExpr = renderRole(entity.role);
      if (!roleExpr) {
        failuresByOrdinal0.set(ordinal0, 'role-expression-unrenderable');
        continue;
      }
      if (!rolesByOrdinal0.has(ordinal0)) rolesByOrdinal0.set(ordinal0, roleExpr);
    }
  }
  for (const [ordinal0, count] of claims) {
    if (count > 1) {
      rolesByOrdinal0.delete(ordinal0);
      failuresByOrdinal0.set(ordinal0, 'journal-multiple-roles-for-ordinal');
    }
  }
  return { rolesByOrdinal0, failuresByOrdinal0 };
}

function signaturesEquivalent(
  a: SubshapeSignature,
  b: SubshapeSignature,
  tolerance: number,
): boolean {
  if (a.geometry !== b.geometry || a.points.length !== b.points.length) return false;
  if (Math.abs(a.measure - b.measure) > tolerance * Math.max(1, Math.abs(a.measure))) return false;
  for (let i = 0; i < a.points.length; i++) {
    const pa = a.points[i]!;
    const pb = b.points[i]!;
    for (let c = 0; c < 3; c++) {
      if (Math.abs(pa[c]! - pb[c]!) > tolerance) return false;
    }
  }
  return true;
}

/**
 * Match requested source EdgeN ordinals (1-based) to candidate edge ordinals
 * and render each candidate edge's persistent journal role as a JS expression.
 *
 * @param kernel - same kernel that produced handles (signature extraction).
 * @param sourceHandle - FreeCAD saved `.brp` handle for the base object.
 * @param candidateHandle - candidate handle produced by conversion-time gate/probe.
 * @param candidateShape - candidate Shape value carrying its TopoJournal.
 * @param requestedOrdinals1 - source EdgeN ordinals referenced by dressup/Binder/Filling.
 * @param tolerance - strict gate tolerance (default caller passes GATE_TOLERANCE).
 * @param witness - full-sequence ordinal witness if already computed.
 */
export function extractMatchedEdgeTopoRoleExprs(
  kernel: SubshapeWitnessKernel,
  sourceHandle: unknown,
  candidateHandle: unknown,
  candidateShape: unknown,
  requestedOrdinals1: readonly number[],
  tolerance: number,
  witness?: OrdinalSequenceWitnessResult,
): EdgeTopoRoleExtraction {
  const roles = new Map<number, string>();
  const failures = new Map<number, string>();
  const requested = [...new Set(requestedOrdinals1.filter((n) => Number.isInteger(n) && n >= 1))];
  if (requested.length === 0) return { roles, failures };

  const candidateRoles = extractCandidateEdgeRoleExpressions(candidateShape);
  if ('error' in candidateRoles) {
    for (const n of requested) failures.set(n, `candidate-${candidateRoles.error}`);
    return { roles, failures };
  }
  const sourceSigs = extractSubshapeSignatures(kernel, sourceHandle);
  if ('error' in sourceSigs) {
    for (const n of requested) failures.set(n, `source-signature-error:${sourceSigs.error}`);
    return { roles, failures };
  }
  const candidateSigs = extractSubshapeSignatures(kernel, candidateHandle);
  if ('error' in candidateSigs) {
    for (const n of requested) failures.set(n, `candidate-signature-error:${candidateSigs.error}`);
    return { roles, failures };
  }

  for (const ordinal1 of requested) {
    const sourceEdge = sourceSigs.edge[ordinal1 - 1];
    if (!sourceEdge) {
      failures.set(ordinal1, `source-edge-out-of-range:${ordinal1}>${sourceSigs.edge.length}`);
      continue;
    }
    const matches: number[] = [];
    if (
      witness?.ok &&
      ordinal1 - 1 < candidateSigs.edge.length &&
      signaturesEquivalent(sourceEdge, candidateSigs.edge[ordinal1 - 1]!, tolerance)
    ) {
      // Full-sequence witness proved enumeration equality; keep the ordinal
      // domain even if symmetric geometry would make signature matching
      // ambiguous elsewhere.
      matches.push(ordinal1 - 1);
    } else {
      for (let i = 0; i < candidateSigs.edge.length; i++) {
        if (signaturesEquivalent(sourceEdge, candidateSigs.edge[i]!, tolerance)) matches.push(i);
      }
    }
    if (matches.length === 0) {
      failures.set(ordinal1, 'no-matching-candidate-edge');
      continue;
    }
    if (matches.length > 1) {
      failures.set(ordinal1, `ambiguous-candidate-edge:${matches.length}`);
      continue;
    }
    const candidateOrdinal0 = matches[0]!;
    const roleExpr = candidateRoles.rolesByOrdinal0.get(candidateOrdinal0);
    if (!roleExpr) {
      if (process.env.FAIJS_GATE_TRACE) {
        console.error(
          `[topo-role] missing source=${ordinal1} candidateOrdinal1=${candidateOrdinal0 + 1} roles=${JSON.stringify([...candidateRoles.rolesByOrdinal0.keys()].sort((a, b) => a - b))}`,
        );
      }
      failures.set(
        ordinal1,
        `candidate-edge-role-unavailable:${candidateRoles.failuresByOrdinal0.get(candidateOrdinal0) ?? 'missing'}`,
      );
      continue;
    }
    roles.set(ordinal1, roleExpr);
  }
  return { roles, failures };
}

/** Export for tests: render a role with origin Shape bindings. */
export function renderTopoRoleExpressionForTest(role: unknown): string | undefined {
  return renderRole(role as RuntimeRoleLike);
}

// Keep the type import used when compiling without noUnusedLocals surprises.
export type _WitnessVec3 = WitnessVec3;
