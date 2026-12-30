/**
 * S3 C3 — convert-time FaceN selection expansion for PartDesign dressups.
 *
 * FreeCAD's PartDesign Fillet/Chamfer accepts a Face selection meaning "every
 * edge of this face" (plus explicit EdgeN selections when mixed). cad.fillet
 * and cad.chamfer take one explicit edge list, so the translator receives a
 * precomputed, static expansion from selected faces to the base target's
 * 1-based edge ordinals. Matching is curve-aware and fail-closed: every face
 * boundary edge must hit exactly one base-shape edge by curve identity, else
 * the expansion reports an explicit reason and the feature keeps its L3′
 * fallback. No runtime probing is emitted.
 */
import {
  curveEdgeIdentity,
  sameCurveEdgeIdentity,
  type CurveEdgeIdentity,
  type EdgeRemapKernel,
} from './edge-remap.js';

export type DressupFaceExpansion =
  | { ok: true; faceOrdinals: number[]; edgeOrdinals: number[] }
  | { ok: false; reason: string };

export interface DressupFaceExpandInput {
  /** Frozen base target `.brp` text; missing ⇒ explicit failure. */
  brpText?: string;
  /** Raw Base sub names (EdgeN / FaceN selections). */
  subs: readonly string[];
  kernel: EdgeRemapKernel;
}

function parseSubselection(subs: readonly string[]):
  | { ok: true; edgeOrdinals: number[]; faceOrdinals: number[] }
  | { ok: false; reason: string } {
  const edgeOrdinals: number[] = [];
  const faceOrdinals: number[] = [];
  for (const sub of subs) {
    const em = /^Edge([1-9][0-9]*)$/.exec(sub);
    if (em) {
      edgeOrdinals.push(Number(em[1]));
      continue;
    }
    const fm = /^Face([1-9][0-9]*)$/.exec(sub);
    if (fm) {
      faceOrdinals.push(Number(fm[1]));
      continue;
    }
    return { ok: false, reason: `unsupported-link-sub:${sub}` };
  }
  return { ok: true, edgeOrdinals, faceOrdinals };
}

export function expandDressupFaceSelection(input: DressupFaceExpandInput): DressupFaceExpansion {
  const parsed = parseSubselection(input.subs);
  if (!parsed.ok) return parsed;
  if (parsed.faceOrdinals.length === 0) return { ok: false, reason: 'no-face-selection' };
  if (!input.brpText) return { ok: false, reason: 'base-brp-missing' };

  const k = input.kernel;
  let shape: unknown;
  try {
    shape = k.fromBREP(input.brpText);
  } catch (e) {
    return { ok: false, reason: `base-brp-unreadable:${String(e).slice(0, 80)}` };
  }
  try {
    const faces = k.getSubShapes(shape, 'face');
    const shapeEdges = k.getSubShapes(shape, 'edge');
    if (shapeEdges.length === 0) return { ok: false, reason: 'base-shape-has-no-edges' };

    const edgeOrdinals = new Set<number>();
    for (const n of parsed.edgeOrdinals) {
      if (n > shapeEdges.length) return { ok: false, reason: `edge-out-of-range:${n}>${shapeEdges.length}` };
      edgeOrdinals.add(n);
    }

    let edgeIds: (CurveEdgeIdentity | undefined)[] | undefined;
    const getEdgeIds = (): (CurveEdgeIdentity | undefined)[] => {
      edgeIds ??= shapeEdges.map((e) => curveEdgeIdentity(k, e));
      return edgeIds;
    };

    for (const faceOrdinal of parsed.faceOrdinals) {
      if (faceOrdinal > faces.length) {
        return { ok: false, reason: `face-out-of-range:Face${faceOrdinal}>${faces.length}` };
      }
      const faceEdges = k.getSubShapes(faces[faceOrdinal - 1]!, 'edge');
      if (faceEdges.length === 0) {
        return { ok: false, reason: `face-${faceOrdinal}-has-no-edges` };
      }
      const ids = getEdgeIds();
      for (const fe of faceEdges) {
        const id = curveEdgeIdentity(k, fe);
        if (!id) return { ok: false, reason: `curve-identity-unavailable:Face${faceOrdinal}` };
        const hits: number[] = [];
        for (let j = 0; j < ids.length; j++) {
          const sid = ids[j];
          if (sid && sameCurveEdgeIdentity(id, sid)) hits.push(j + 1);
        }
        if (hits.length !== 1) {
          return { ok: false, reason: `face-${faceOrdinal}-edge-match-${hits.length}` };
        }
        edgeOrdinals.add(hits[0]!);
      }
    }
    if (edgeOrdinals.size === 0) return { ok: false, reason: 'face-expansion-empty' };
    return {
      ok: true,
      faceOrdinals: [...parsed.faceOrdinals],
      edgeOrdinals: [...edgeOrdinals],
    };
  } finally {
    k.release(shape);
  }
}