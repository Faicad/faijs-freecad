import { describe, it, expect } from 'vitest';
import {
  classifyDressupReason,
  isDressupObjectType,
  isReleasedDressup,
  normalizeDressupReason,
  summarizeDressupReasons,
} from './dressup-reason-classify.js';

describe('W2 dressup reason classification', () => {
  it('recognizes the four dressup source types and native releases', () => {
    expect(isDressupObjectType('PartDesign::Fillet')).toBe(true);
    expect(isDressupObjectType('PartDesign::Chamfer')).toBe(true);
    expect(isDressupObjectType('Part::Fillet')).toBe(true);
    expect(isDressupObjectType('Part::Chamfer')).toBe(true);
    expect(isDressupObjectType('PartDesign::Pad')).toBe(false);
    expect(isReleasedDressup('native', 'fillet')).toBe(true);
    expect(isReleasedDressup('L3-prime', 'shape-asset: fillet-on-subtractive-base:Pocket fallback')).toBe(false);
    expect(classifyDressupReason('fillet', 'native')).toMatchObject({ bucket: 'released' });
  });

  it('strips shape-asset wrappers before classifying real verdict reasons', () => {
    expect(normalizeDressupReason('shape-asset: chamfer-on-subtractive-base:Pocket fallback'))
      .toBe('chamfer-on-subtractive-base:Pocket');
    expect(normalizeDressupReason('shape-asset: chained-dressup fallback')).toBe('chained-dressup');
    expect(classifyDressupReason('shape-asset: fillet-non-edge-sub fallback', 'L3-prime'))
      .toMatchObject({ bucket: 'non-edge-sub-or-face-expand' });
  });

  it('applies the fixed priority order from §7.6 W2', () => {
    expect(classifyDressupReason('fillet-missing-base', 'L3-prime').bucket).toBe('source-data-missing');
    expect(classifyDressupReason('chamfer-edges-data-missing', 'L3-prime').bucket).toBe('source-data-missing');
    expect(classifyDressupReason('static-subelement:fillet-face-expand-failed:face-3', 'L3-prime').bucket)
      .toBe('non-edge-sub-or-face-expand');
    expect(classifyDressupReason('fillet-transformed-base:PartDesign::Mirrored', 'L3-prime').bucket)
      .toBe('transformed-base');
    expect(classifyDressupReason('fillet-chained-dressup-no-shape-asset:Base', 'L3-prime').bucket)
      .toBe('chained-dressup');
    expect(classifyDressupReason('chamfer-on-subtractive-base:Pocket', 'L3-prime').bucket)
      .toBe('subtractive-or-nonpartdesign-base');
    expect(classifyDressupReason('fillet-non-partdesign-base:Part::Cut', 'L3-prime').bucket)
      .toBe('subtractive-or-nonpartdesign-base');
    expect(classifyDressupReason('fillet-edge-lineage-unresolvable: unstable-chain', 'L3-prime').bucket)
      .toBe('edge-lineage-remap');
  });

  it('splits C2 proof failures by the real subshape-witness detail', () => {
    expect(classifyDressupReason('parametric-ordinal-witness-failed:edge count 5 != 6', 'L3-prime'))
      .toMatchObject({ bucket: 'c2-proof-failed', subBucket: 'count' });
    expect(classifyDressupReason('parametric-ordinal-witness-failed:edge12 point[0][1] 750 != 150', 'L3-prime'))
      .toMatchObject({ bucket: 'c2-proof-failed', subBucket: 'point' });
    expect(classifyDressupReason('parametric-ordinal-witness-failed:edge3 measure 2 != 3', 'L3-prime'))
      .toMatchObject({ bucket: 'c2-proof-failed', subBucket: 'measure' });
    expect(classifyDressupReason('parametric-ordinal-witness-failed:source signature error: boom', 'L3-prime'))
      .toMatchObject({ bucket: 'c2-proof-failed', subBucket: 'signature' });
    expect(classifyDressupReason('parametric-ordinal-out-of-range:Pad:edge7>6', 'L3-prime'))
      .toMatchObject({ bucket: 'c2-proof-failed', subBucket: 'out-of-range' });
    expect(classifyDressupReason('target-ordinal-unproven:Base', 'L3-prime'))
      .toMatchObject({ bucket: 'c2-proof-failed', subBucket: 'unproven' });
  });

  it('keeps generic/unrecognized fallback reasons in the explicit unclassified bucket', () => {
    expect(classifyDressupReason('unspecified', 'L3-prime').bucket).toBe('unclassified-shape-asset');
    expect(classifyDressupReason('shape-asset: chained-dressup fallback', 'L3-prime').bucket)
      .toBe('chained-dressup');
  });

  it('puts native dressup emission whose ledger still fell back to L3′ in root-gate-or-other-frozen', () => {
    expect(classifyDressupReason('fillet', 'L3-prime')).toMatchObject({
      bucket: 'root-gate-or-other-frozen', normalizedReason: 'fillet',
    });
    expect(classifyDressupReason('chamfer-equal', 'L3-prime').bucket).toBe('root-gate-or-other-frozen');
    expect(isReleasedDressup('L3-prime', 'fillet')).toBe(false);
  });

  it('summarizes object-exclusive buckets and product coverage', () => {
    const pending = (reason: string, parametricLevel = 'L3-prime') => {
      const cls = classifyDressupReason(reason, parametricLevel);
      return {
        name: 'F', type: 'PartDesign::Fillet', reason, normalizedReason: cls.normalizedReason,
        bucket: cls.bucket, subBucket: cls.subBucket ?? null, released: cls.bucket === 'released',
      };
    };
    const summary = summarizeDressupReasons([
      { rel: 'a.FCStd', ok: true, objects: [
        pending('fillet', 'native'),
        pending('parametric-ordinal-witness-failed:edge count 2 != 3'),
        pending('parametric-ordinal-witness-failed:edge count 2 != 3'),
      ] },
      { rel: 'b.FCStd', ok: true, objects: [pending('chamfer-on-subtractive-base:Pocket')] },
      { rel: 'c.FCStd', ok: false, error: 'boom', objects: [] },
    ]);
    expect(summary.fixtures).toBe(3);
    expect(summary.okFixtures).toBe(2);
    expect(summary.failedFixtures).toBe(1);
    expect(summary.dressupObjects).toBe(4);
    expect(summary.releasedObjects).toBe(1);
    expect(summary.pendingObjects).toBe(3);
    expect(summary.pendingByBucket).toEqual({ 'c2-proof-failed': 2, 'subtractive-or-nonpartdesign-base': 1 });
    expect(summary.pendingProducts).toBe(2);
    expect(summary.releasedProducts).toBe(1);
    expect(summary.topPendingReasons[0]).toEqual({
      reason: 'parametric-ordinal-witness-failed:edge count 2 != 3', count: 2,
    });
  });
});
