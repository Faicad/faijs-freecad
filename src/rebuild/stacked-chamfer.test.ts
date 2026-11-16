/**
 * P2-R4 T-A unit tests — the stacked-chamfer-prism analysis tier
 * (analyzePartFeatureBrp wiring, `src/rebuild/stacked-chamfer.ts`) and the
 * convert-time emit rehearsal (`src/rebuild/emit-rehearsal.ts`) against the
 * three known-answer .brp fixtures of G1/G2 (`scripts/p2r4a-probe.ts`
 * selftest 3/3; `scripts/p2r4a-g2-emit.ts` both gates PASS — plan
 * `docs/plans/2026-11-15-p2r4-multiop-emit-chains.md` §3.2).
 *
 * A rehearsal `ok:true` below means the EXACT chain the translator will
 * emit (sketchOnPlane per slab → extrude → union → chamfer, selector
 * strings, full-precision numbers) already executed through a real
 * CadRuntime and reproduced the fixture's own volume + center of mass at
 * 1e-6 relative — decided at convert time, before any code ships (iron
 * rule). The stepped plate is the sanctioned negative: its 0.3-group sits
 * at intermediate levels no DirectionMinMax selector reaches, so the
 * rehearsal must refuse it (landing backlog, never an unproven chain).
 */
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, beforeAll } from 'vitest';
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';
import {
  analyzePartFeatureBrp,
  type AnalyticKernel,
  type StackedChamferPrismRebuild,
} from './brep-analytic.js';
import { rehearseStackedChamferPrism } from './emit-rehearsal.js';

const here = dirname(fileURLToPath(import.meta.url));
const fixtures = join(here, '..', '..', 'test', 'fixtures', 'p2r3');

let kernel: AnalyticKernel;
beforeAll(async () => {
  kernel = (await initOcctWasm()) as unknown as AnalyticKernel;
}, 120_000);

function brp(name: string): string {
  return readFileSync(join(fixtures, name), 'utf8');
}

function stackedOf(name: string): StackedChamferPrismRebuild {
  const v = analyzePartFeatureBrp(kernel, brp(name));
  if (v.tier !== 'stacked-chamfer-prism') {
    throw new Error(`expected stacked-chamfer-prism for ${name}, got ${JSON.stringify(v)}`);
  }
  return v;
}

describe('P2-R4 T-A analysis — the three known-answer fixtures (constructively verified)', () => {
  it('hex chamfer nut: 1 slab (hex outer + circle hole), ONE w=0.4 group of 12 line edges', () => {
    const plan = stackedOf('solid-hex-chamfer-nut.brp');
    // stack axis ±z, levels 0 and 2
    expect(Math.abs(plan.u[2])).toBeCloseTo(1, 9);
    expect(plan.levels).toHaveLength(2);
    expect(plan.levels[0]!).toBeCloseTo(0, 6);
    expect(plan.levels[1]!).toBeCloseTo(2, 6);
    // one slab: hex outer + full-circle hole, extruded 2 along the axis
    expect(plan.slabs).toHaveLength(1);
    const slab = plan.slabs[0]!;
    expect(slab.contours).toHaveLength(2);
    expect(Math.hypot(...slab.dir)).toBeCloseTo(2, 6);
    // ONE width group: all 12 hex rim edges, w = 0.4
    expect(plan.groups).toHaveLength(1);
    const grp = plan.groups[0]!;
    expect(grp.width).toBeCloseTo(0.4, 6);
    expect(grp.specs).toHaveLength(12);
    expect(grp.specs.every((s) => s.kind === 'line')).toBe(true);
    // the fit's own constructive target (G1: 12.7292260526)
    expect(plan.targetVol).toBeCloseTo(12.7292260526, 6);
  });

  it('stepped chamfer plate: 3 slabs, TWO groups (w=0.5 x2 end lines, w=0.3 x2 rim lines)', () => {
    const plan = stackedOf('solid-stepped-chamfer-plate.brp');
    // stack axis ±x, levels 0 / 2.5 / 5.5 / 8
    expect(Math.abs(plan.u[0])).toBeCloseTo(1, 9);
    expect(plan.levels.map((l) => Number(l.toPrecision(6)))).toEqual([0, 2.5, 5.5, 8]);
    expect(plan.slabs).toHaveLength(3);
    // largest width first: the 0.5 end group, then the 0.3 rim group
    expect(plan.groups).toHaveLength(2);
    expect(plan.groups[0]!.width).toBeCloseTo(0.5, 6);
    expect(plan.groups[0]!.specs).toHaveLength(2);
    expect(plan.groups[1]!.width).toBeCloseTo(0.3, 6);
    expect(plan.groups[1]!.specs).toHaveLength(2);
    expect(plan.groups.every((g) => g.specs.every((s) => s.kind === 'line'))).toBe(true);
    expect(plan.targetVol).toBeCloseTo(108.3626666667, 6);
  });

  it('countersink plate: 1 slab, ONE w=0.5 group addressing a full circle (r=1.2)', () => {
    const plan = stackedOf('solid-countersink-plate.brp');
    expect(Math.abs(plan.u[2])).toBeCloseTo(1, 9);
    expect(plan.slabs).toHaveLength(1);
    expect(plan.groups).toHaveLength(1);
    const grp = plan.groups[0]!;
    expect(grp.width).toBeCloseTo(0.5, 6);
    expect(grp.specs).toHaveLength(1);
    expect(grp.specs[0]!.kind).toBe('circle');
    expect(grp.specs[0]!.radius).toBeCloseTo(1.2, 6);
    expect(plan.targetVol).toBeCloseTo(117.8788356677, 6);
  });
});

describe('P2-R4 T-A emit rehearsal — real CadRuntime, both gates (R4-2/R4-3 + vol/COM 1e-6)', () => {
  it(
    'hex chamfer nut: ok — the w=0.4 group carries a proven selector',
    async () => {
      const plan = stackedOf('solid-hex-chamfer-nut.brp');
      const r = await rehearseStackedChamferPrism(plan);
      expect(r.ok).toBe(true);
      expect(plan.groups[0]!.selector).not.toBe('');
    },
    120_000,
  );

  it(
    'countersink plate: ok — the circle chamfer group carries a proven selector (seam-split 2π coverage)',
    async () => {
      const plan = stackedOf('solid-countersink-plate.brp');
      const r = await rehearseStackedChamferPrism(plan);
      expect(r.ok).toBe(true);
      expect(plan.groups[0]!.selector).not.toBe('');
    },
    120_000,
  );

  it(
    'stepped chamfer plate: refuses — the intermediate-level 0.3 group is selector-unreachable (backlog, never an unproven chain)',
    async () => {
      const plan = stackedOf('solid-stepped-chamfer-plate.brp');
      const r = await rehearseStackedChamferPrism(plan);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.reason).toBe('selector-unreachable');
    },
    120_000,
  );
});
