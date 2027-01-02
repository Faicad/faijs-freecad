import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';
import { unpackFcstd } from './unpack.js';
import { analyzePartFeatureBrp, type AnalyticKernel } from './rebuild/brep-analytic.js';

let kernel: AnalyticKernel;

beforeAll(async () => {
  kernel = (await initOcctWasm()) as unknown as AnalyticKernel;
});

function fixtureBrp(member: string): string {
  const un = unpackFcstd(readFileSync(join(process.cwd(), 'fixtures', 'library2', '068.FCStd')));
  if (!un.ok) throw new Error('fixture unpack failed');
  const bytes = un.value.members.get(member);
  if (!bytes) throw new Error(`missing archive member ${member}`);
  return new TextDecoder().decode(bytes);
}

describe('W15 curved-boundary planar face tier', () => {
  it('rebuilds a 14-bezier-edge planar face as one closed spline contour', () => {
    const v = analyzePartFeatureBrp(kernel, fixtureBrp('PartShape15.brp'));
    expect(v.tier).toBe('face');
    if (v.tier !== 'face') return;
    expect(v.contours).toHaveLength(1);
    expect(v.contours[0]!.closed).toBe(true);
    expect(v.contours[0]!.segments).toHaveLength(14);
    expect(v.contours[0]!.segments.every((s) => s.kind === 'spline')).toBe(true);
  });

  it('rebuilds a mixed bezier/bspline planar face preserving exact spline control data', () => {
    // Face006 (PartShape21.brp): 76 boundary edges / 72 bezier + 4 bspline.
    const v = analyzePartFeatureBrp(kernel, fixtureBrp('PartShape21.brp'));
    expect(v.tier).toBe('face');
    if (v.tier !== 'face') return;
    expect(v.contours).toHaveLength(1);
    expect(v.contours[0]!.closed).toBe(true);
    const segs = v.contours[0]!.segments;
    expect(segs).toHaveLength(76);
    expect(segs.every((s) => s.kind === 'spline')).toBe(true);
    for (const s of segs) {
      if (s.kind !== 'spline') continue;
      expect(Number.isInteger(s.degree)).toBe(true);
      expect(s.poles.length % 2).toBe(0);
      expect(s.knots.length).toBe(s.multiplicities.length);
      expect(s.knots.length).toBeGreaterThanOrEqual(2);
      expect(Number.isFinite(s.first)).toBe(true);
      expect(Number.isFinite(s.last)).toBe(true);
    }
  });
});
