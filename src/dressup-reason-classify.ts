/**
 * W2: classify every not-yet-released dressup object (Fillet/Chamfer) into
 * one mutually-exclusive primary reason bucket, using only real reason strings
 * emitted by the converter into `mapping.json`.
 *
 * Priority is fixed by docs/plans/2026-12-30-import-brep-status-and-elimination-plan.md
 * §7.6 W2 step 3:
 *   source-data -> non-edge/face-expand -> transformed-base -> chained-dressup
 *   -> subtractive/non-partdesign base -> edge-lineage-remap -> C2 proof
 *   -> root-gate-or-other-frozen -> unclassified-shape-asset
 */

export type DressupReasonBucket =
  | 'released'
  | 'source-data-missing'
  | 'non-edge-sub-or-face-expand'
  | 'transformed-base'
  | 'chained-dressup'
  | 'subtractive-or-nonpartdesign-base'
  | 'edge-lineage-remap'
  | 'c2-proof-failed'
  | 'root-gate-or-other-frozen'
  | 'unclassified-shape-asset';

export interface DressupReasonClassification {
  bucket: DressupReasonBucket;
  /** More specific reason key for c2-proof-failed (count/geometry/measure/point/cap/unproven/out-of-range/...). */
  subBucket?: string;
  normalizedReason: string;
}

const DRESSUP_TYPE_RE = /::(?:Fillet|Chamfer)$/;

export function isDressupObjectType(type: string): boolean {
  return DRESSUP_TYPE_RE.test(type);
}

/**
 * Strip the legacy `shape-asset: ... fallback` wrapper emitted by
 * dressupFallbackResult/frozenShapeFallback to recover the real verdict reason.
 */
export function normalizeDressupReason(reason: string): string {
  let r = reason.trim();
  if (r.startsWith('shape-asset:')) {
    r = r.slice('shape-asset:'.length).trim();
    if (r.endsWith(' fallback')) r = r.slice(0, -' fallback'.length).trim();
  }
  return r;
}

/** True only when the converter emitted a native parametrised dressup (not L3′ fallback). */
export function isReleasedDressup(
  parametricLevel: string | undefined,
  reason: string | undefined,
): boolean {
  if (parametricLevel === 'native') return true;
  if (parametricLevel !== undefined) return false;
  return isNativeDressupEmissionReason(reason ?? '');
}

/** Native cad.fillet/chamfer emission reasons; if the ledger still falls back to L3′ the bucket is root-gate. */
export function isNativeDressupEmissionReason(reason: string): boolean {
  return reason === 'fillet' || reason === 'part-fillet'
    || reason === 'chamfer-equal' || reason === 'chamfer-two-distances'
    || reason === 'chamfer-distance-angle' || reason === 'chamfer-distance-angle-45-equal'
    || reason === 'part-chamfer-equal';
}

export function classifyDressupReason(
  rawReason: string,
  parametricLevel?: string,
): DressupReasonClassification {
  const normalized = normalizeDressupReason(rawReason);
  if (isReleasedDressup(parametricLevel, normalized)) {
    return { bucket: 'released', normalizedReason: normalized };
  }
  const r = normalized;

  // 1. Source-data / selection absent.
  if (
    /(?:^|-)(?:missing-base|edges-data-missing|all-edges-unsupported|no-edges)\b/.test(r)
    || r.includes('-bad-radius') || r.includes('-bad-size')
    || r.includes('chamfer-unknown-type') || r.includes('chamfer-mixed-sizes')
    || r.includes('chamfer-asymmetric-sizes') || r.includes('fillet-asymmetric-sizes')
    || r.includes('fillet-variable-radius')
  ) {
    return { bucket: 'source-data-missing', normalizedReason: r };
  }

  // 2. Non-edge subelements / FaceN expansion.
  if (r.includes('non-edge-sub') || r.includes('face-expand-ordinal-unproven') || r.includes('face-expand-failed')) {
    return { bucket: 'non-edge-sub-or-face-expand', normalizedReason: r };
  }

  // 3. Transformed base.
  if (r.includes('-transformed-base:')) {
    return { bucket: 'transformed-base', normalizedReason: r };
  }

  // 4. Chained dressup (base is another dressup or lineage unstable).
  if (r.includes('chained-dressup')) {
    return { bucket: 'chained-dressup', normalizedReason: r };
  }

  // 5. Subtractive / non-PartDesign / thickened base gates.
  if (r.includes('on-subtractive-base') || r.includes('non-partdesign-base') || r.includes('on-thicken-nameless')) {
    return { bucket: 'subtractive-or-nonpartdesign-base', normalizedReason: r };
  }

  // 6. Edge remap / lineage drift.
  if (r.includes('edge-lineage-unresolvable')) {
    return { bucket: 'edge-lineage-remap', normalizedReason: r };
  }

  // 7. C2 proof failures (parametric ordinal witness / static resolver).
  if (r.includes('parametric-ordinal-out-of-range')) {
    return { bucket: 'c2-proof-failed', subBucket: 'out-of-range', normalizedReason: r };
  }
  if (r.includes('parametric-ordinal-witness-failed')) {
    const inner = r.slice(r.indexOf(':') + 1);
    let sub = 'other';
    if (inner.includes('subshape cap exceeded')) sub = 'cap';
    else if (/signature error/.test(inner)) sub = 'signature';
    else if (/\b(?:edge|face|vertex) count\b/.test(inner)) sub = 'count';
    else if (/point count differs|point\[/.test(inner)) sub = 'point';
    else if (/measure/.test(inner)) sub = 'measure';
    else if (/geometry/.test(inner)) sub = 'geometry';
    return { bucket: 'c2-proof-failed', subBucket: sub, normalizedReason: r };
  }
  if (r.includes('target-ordinal-unproven') || r.includes('invalid-edge-ordinal') || r.includes('invalid-face-ordinal') || r.includes('invalid-vertex-ordinal')) {
    return { bucket: 'c2-proof-failed', subBucket: 'unproven', normalizedReason: r };
  }

  // 8. Explicitly root-gate/frozen marker (if a caller records it directly), or a native
  // dressup emission whose product ledger still fell back to L3′ (selection parameterised,
  // import not reduced because another/root gate froze the product) -> W4 bucket.
  if (r.includes('root-gate-or-other-frozen') || isNativeDressupEmissionReason(r)) {
    return { bucket: 'root-gate-or-other-frozen', normalizedReason: r };
  }

  // 9. No fabricated prefixes: anything still generic stays in an explicit bucket.
  if (r === '' || r.includes('shape-asset') || r.includes('fallback') || r === 'unspecified') {
    return { bucket: 'unclassified-shape-asset', normalizedReason: r || 'unspecified' };
  }
  return { bucket: 'unclassified-shape-asset', normalizedReason: r };
}

export interface DressupReasonObjectRow {
  name: string;
  type: string;
  reason: string;
  normalizedReason: string;
  bucket: DressupReasonBucket;
  subBucket?: string | null;
  released: boolean;
}

export interface DressupReasonFixtureRow {
  rel: string;
  ok: boolean;
  error?: string;
  objects: DressupReasonObjectRow[];
}

export interface DressupReasonSummary {
  fixtures: number;
  okFixtures: number;
  failedFixtures: number;
  dressupObjects: number;
  releasedObjects: number;
  pendingObjects: number;
  pendingByBucket: Record<string, number>;
  pendingByBucketSub: Record<string, number>;
  pendingByProduct: Record<string, number>;
  releasedByProduct: Record<string, number>;
  pendingProducts: number;
  releasedProducts: number;
  topPendingReasons: { reason: string; count: number }[];
}

/** Aggregate W2 fixture rows into mutually-exclusive object counts and product coverage. */
export function summarizeDressupReasons(rows: readonly DressupReasonFixtureRow[]): DressupReasonSummary {
  const pendingByBucket: Record<string, number> = {};
  const pendingByBucketSub: Record<string, number> = {};
  const pendingByProduct: Record<string, number> = {};
  const releasedByProduct: Record<string, number> = {};
  const reasonCounts = new Map<string, number>();
  let dressupObjects = 0;
  let releasedObjects = 0;
  let pendingObjects = 0;
  let okFixtures = 0;
  let failedFixtures = 0;
  for (const row of rows) {
    if (row.ok) okFixtures++;
    else failedFixtures++;
    for (const obj of row.objects ?? []) {
      dressupObjects++;
      if (obj.released || obj.bucket === 'released') {
        releasedObjects++;
        releasedByProduct[row.rel] = (releasedByProduct[row.rel] ?? 0) + 1;
        continue;
      }
      pendingObjects++;
      pendingByBucket[obj.bucket] = (pendingByBucket[obj.bucket] ?? 0) + 1;
      const subKey = obj.subBucket ? `${obj.bucket}:${obj.subBucket}` : obj.bucket;
      pendingByBucketSub[subKey] = (pendingByBucketSub[subKey] ?? 0) + 1;
      pendingByProduct[row.rel] = (pendingByProduct[row.rel] ?? 0) + 1;
      const reasonKey = obj.normalizedReason || obj.reason || 'unspecified';
      reasonCounts.set(reasonKey, (reasonCounts.get(reasonKey) ?? 0) + 1);
    }
  }
  return {
    fixtures: rows.length,
    okFixtures,
    failedFixtures,
    dressupObjects,
    releasedObjects,
    pendingObjects,
    pendingByBucket,
    pendingByBucketSub,
    pendingByProduct,
    releasedByProduct,
    pendingProducts: Object.keys(pendingByProduct).length,
    releasedProducts: Object.keys(releasedByProduct).length,
    topPendingReasons: [...reasonCounts.entries()]
      .map(([reason, count]) => ({ reason, count }))
      .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason)),
  };
}
