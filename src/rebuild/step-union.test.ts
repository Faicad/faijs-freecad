/**
 * P2-R4 T-B1 unit tests — the step-union (4-piece prism union) analysis
 * tier (analyzePartFeatureBrp wiring, `src/rebuild/step-union.ts`) and the
 * convert-time emit rehearsal (`src/rebuild/emit-rehearsal.ts`
 * rehearseStepUnion) against the known-answer .brp fixtures of the dual
 * gate (`scripts/p2r4b-probe.ts` selftest + real TO220_curved Cut002002
 * both PASS — plan
 * `docs/plans/2026-11-15-p2r4-multiop-emit-chains.md` §3.3).
 *
 * A rehearsal `ok:true` below means the EXACT chain the translator will
 * emit (4 × sketchOnPlane → extrude → variadic cad.union, full-precision
 * numbers) already executed through a real CadRuntime and reproduced the
 * fixture's own volume + center of mass at 1e-6 relative — decided at
 * convert time, before any code ships (iron rule).
 *
 * The concave fixture is the constructive MISS discriminator: its cap
 * polygon carries a notch, so its two roof-side planes are not supporting
 * lines and the walk counts 4 strict cutters instead of 2 — the exact
 * refusal (`step-union:stepfaces-ne-2`) that rejected the first-version
 * fixture. Through the full tier chain the shape stays a gap (the prism
 * path's reason, census-stable): a mis-judged shape never ships. The
 * countersink plate and the pocket box are the tier-order negatives:
 * stacked / pocket-prism run BEFORE step-union and claim them — zero
 * census drift by construction.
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
  type StepUnionRebuild,
} from './brep-analytic.js';
import { analyzeStepUnionSolidHandle } from './step-union.js';
import { rehearseStepUnion } from './emit-rehearsal.js';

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

function stepUnionOf(name: string): StepUnionRebuild {
  const v = analyze(name);
  if (v.tier !== 'step-union') {
    throw new Error(`expected step-union for ${name}, got ${JSON.stringify(v)}`);
  }
  return v;
}

describe('P2-R4 T-B1 analysis — the step-union fixture (constructively verified)', () => {
  it('solid-step-union: 4 pieces (2 clipped caps + 2 legs), generator-exact volume', () => {
    const plan = stepUnionOf('solid-step-union.brp');
    expect(plan.pieces).toHaveLength(4);
    // the two clipped-cap pieces carry the cap polygon's clip results
    // (6 + 5 line edges), the two leg quads 4 each — any order
    expect([...plan.pieces.map((p) => p.contour.segments.length)].sort((a, b) => b - a)).toEqual([6, 5, 4, 4]);
    for (const pc of plan.pieces) {
      expect(pc.contour.closed).toBe(true);
      expect(pc.contour.segments.every((s) => s.kind === 'line')).toBe(true);
    }
    // the fit's own constructive target (generator-verified shoelace volume)
    expect(plan.targetVol).toBeCloseTo(249.935, 6);
  });

  it('concave cap notch: the walk refuses at stepfaces-ne-2 (constructive MISS discriminator)', () => {
    const h = kernel.fromBREP(brp('solid-step-union-concave.brp'));
    const solid = kernel.getShapeType(h) === 'solid' ? h : kernel.getSubShapes(h, 'solid')[0]!;
    const v = analyzeStepUnionSolidHandle(kernel, solid);
    expect(v.tier).toBe('gap');
    if (v.tier !== 'gap') throw new Error('expected gap');
    expect(v.reason).toBe('step-union:stepfaces-ne-2');
    kernel.release(h);
  });

  it('concave cap notch: the full tier chain leaves it a gap (a mis-judged shape never ships)', () => {
    const v = analyze('solid-step-union-concave.brp');
    expect(v.tier).toBe('gap');
  });

  it('countersink plate stays with the stacked tier (tier order — zero census drift)', () => {
    const v = analyze('solid-countersink-plate.brp');
    expect(v.tier).toBe('stacked-chamfer-prism');
  });

  it('pocket box stays with the pocket-prism tier (tier order — zero census drift)', () => {
    const v = analyze('solid-pocket-box.brp');
    expect(v.tier).toBe('pocket-prism');
  });
});

describe('P2-R4 T-B1 emit rehearsal — real CadRuntime, constructive vol/COM 1e-6', () => {
  it(
    'solid-step-union: ok — the full 4-piece union chain reproduces the fixture',
    async () => {
      const plan = stepUnionOf('solid-step-union.brp');
      const r = await rehearseStepUnion(plan);
      expect(r.ok).toBe(true);
    },
    120_000,
  );
});
