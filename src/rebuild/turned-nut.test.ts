/**
 * P2-R4 T-C unit tests — the turned-nut (revolve∩prism) analysis tier
 * (analyzePartFeatureBrp wiring, `src/rebuild/turned-nut.ts`) and the
 * convert-time emit rehearsal (`src/rebuild/emit-rehearsal.ts`
 * rehearseTurnedNut) against the known-answer .brp fixtures of G1/G2
 * (`scripts/p2r4c-probe.ts` selftest 6/6; `scripts/p2r4c-g2-emit.ts`
 * 11/11 both gates PASS — plan
 * `docs/plans/2026-11-15-p2r4-multiop-emit-chains.md` §3.2).
 *
 * A rehearsal `ok:true` below means the EXACT chain the translator will
 * emit (sketchOnPlane prism → extrude → sketchOnPlane profile → revolve
 * 2π → intersect, full-precision numbers) already executed through a real
 * CadRuntime and reproduced the fixture's own volume + center of mass at
 * 1e-6 relative — decided at convert time, before any code ships (iron
 * rule). The countersink plate is the tier-order negative: stacked runs
 * BEFORE turned-nut and claims it (the dual-hit G1 measured), so the
 * turned-nut tier never sees it — zero census drift by construction. The
 * hex chamfer nut is the family-boundary negative: its plane chamfers
 * revolve into cones, so the constructive vol gate refuses it (G1:
 * 13.6998 vs 12.7292) and the T-A tier's stacked verdict stands.
 */
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, beforeAll } from 'vitest';
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';
import {
  analyzePartFeatureBrp,
  type AnalyticKernel,
  type PartFeatureRebuild,
  type TurnedNutRebuild,
} from './brep-analytic.js';
import { rehearseTurnedNut } from './emit-rehearsal.js';

const here = dirname(fileURLToPath(import.meta.url));
const fixtures = join(here, '..', '..', 'test', 'fixtures', 'p2r3');

let kernel: AnalyticKernel;
beforeAll(async () => {
  kernel = (await initOcctWasm()) as unknown as AnalyticKernel;
}, 120_000);

function brp(name: string): string {
  return readFileSync(join(fixtures, name), 'utf8');
}

function analyze(name: string): PartFeatureRebuild {
  return analyzePartFeatureBrp(kernel, brp(name));
}

function turnedOf(name: string): TurnedNutRebuild {
  const v = analyze(name);
  if (v.tier !== 'turned-nut') {
    throw new Error(`expected turned-nut for ${name}, got ${JSON.stringify(v)}`);
  }
  return v;
}

describe('P2-R4 T-C analysis — the turned-nut fixtures (constructively verified)', () => {
  it('turned hex nut 45°: prism frame + 2 contours (hex + bore circle), single 8-segment ring profile', () => {
    const plan = turnedOf('solid-turned-hex-nut-45.brp');
    // revolve axis ±z (the caps' pair); prism extruded the full 2.4 extent
    expect(Math.abs(plan.axis[2])).toBeCloseTo(1, 9);
    expect(Math.hypot(...plan.prismDir)).toBeCloseTo(2.4, 6);
    // the prism sketch carries the hex outer loop + the bore circle
    expect(plan.prismContours).toHaveLength(2);
    // the profile sketch carries ONE closed ring contour (crown cone +
    // flare + bore wall — the G1 8-line profile)
    expect(plan.profileContour.closed).toBe(true);
    expect(plan.profileContour.segments).toHaveLength(8);
    // the fit's own constructive target (generator-verified exact volume)
    expect(plan.targetVol).toBeCloseTo(43.28630686052812, 6);
  });

  it('turned hex nut 15°: same family, its own exact volume', () => {
    const plan = turnedOf('solid-turned-hex-nut-15.brp');
    expect(Math.abs(plan.axis[2])).toBeCloseTo(1, 9);
    expect(plan.prismContours).toHaveLength(2);
    expect(plan.profileContour.segments).toHaveLength(8);
    expect(plan.targetVol).toBeCloseTo(43.60535134300852, 6);
  });

  it('countersink plate stays with the stacked tier (dual-hit, tier order — zero census drift)', () => {
    const v = analyze('solid-countersink-plate.brp');
    expect(v.tier).toBe('stacked-chamfer-prism');
  });

  it('hex chamfer nut stays with the stacked tier (plane chamfers revolve to cones — family boundary)', () => {
    const v = analyze('solid-hex-chamfer-nut.brp');
    expect(v.tier).toBe('stacked-chamfer-prism');
  });
});

describe('P2-R4 T-C emit rehearsal — real CadRuntime, constructive vol/COM 1e-6', () => {
  it(
    'turned hex nut 45°: ok — the full revolve∩prism chain reproduces the fixture',
    async () => {
      const plan = turnedOf('solid-turned-hex-nut-45.brp');
      const r = await rehearseTurnedNut(plan);
      expect(r.ok).toBe(true);
    },
    120_000,
  );

  it(
    'turned hex nut 15°: ok — the 15° flare variant reproduces too',
    async () => {
      const plan = turnedOf('solid-turned-hex-nut-15.brp');
      const r = await rehearseTurnedNut(plan);
      expect(r.ok).toBe(true);
    },
    120_000,
  );

  it(
    'P3 gate: wrong source .brp yields a FAIL equivalence certificate and gate reason',
    async () => {
      const plan = turnedOf('solid-turned-hex-nut-45.brp');
      const r = await rehearseTurnedNut(plan, { sourceBrepText: brp('solid-turned-hex-nut-15.brp') });
      expect(r.ok).toBe(false);
      if (r.ok) return;
      expect(r.reason).toMatch(/^equivalence-gate:/);
      expect(r.certificate?.ok).toBe(false);
      expect(r.certificate?.reason).toContain('solid-delta-exceeds-tolerance');
      expect(r.certificate?.sourceBrepSha256).toMatch(/^[0-9a-f]{64}$/);
    },
    120_000,
  );
});
