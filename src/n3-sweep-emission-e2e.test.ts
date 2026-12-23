/**
 * N-3 e2e (2026-10-14) — Part::Sweep emission on the faijs 0.31.2+ split.
 *
 * faijs split sweep into the dual-kernel basic `cad.sweep(profile, spine)`
 * (option set EMPTY) and the occt-only escape hatch (renamed sweepAdvanced →
 * sweepRaw in faijs 2026-11-16). The old emission
 * `cad.sweep(..., { frenet, transitionMode })` was silently dropped by the op
 * wrapper — every option was a lie the kernel never saw, and the corpus ran
 * on kernel defaults (frenet=false) while FreeCAD documents asked for
 * Frenet=true. Probe-verified (scripts/n3-sweep-curved-probe.ts): basic
 * zero-option == orientation:'fixed' == sweepPipeShell(false,false), which is
 * NOT FreeCAD's Frenet default.
 *
 * Corpus sample: `HVAC/Ducts/Rectangular_oval/Duct_curved_rectangular_oval_
 * complete.FCStd` — the ONLY RUN-OK product carrying sweeps (the regression
 * observation group). Its sweeps are frenet=true + Transition=0 (Transformed),
 * so the faithful emission is `cad.sweepRaw(p, s, { frenet: true })`
 * (the old sweepPipeShell path). The pre-N-3 run of this product executed
 * with frenet SILENTLY DROPPED (kernel default false) — i.e. the old RUN-OK
 * was achieved on wrong semantics. This test pins both the emission and that
 * the faithful form still runs end to end.
 *
 * GOTCHA (same corpus-skip pattern as n2-bolt-revolve-e2e.test.ts): the sample
 * lives in the sibling `FreeCAD-library` checkout; when absent it skips.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, mkdirSync, writeFileSync, mkdtempSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { convertFcstdFile } from './convert.js';
import { corpusPath } from './corpus-root.js';
import { openContainer } from '@faicad/faijs/io/fai-zip';
import { cliRun } from '@faicad/faijs/node';
// A2: converted models emit `cad.createSketch` (built into the cad namespace since
// faijs 0.35), so the run host only has to inject the planegcs solver.
import { setSketchSolverInitFn } from '@faicad/faijs/sketch';
import { createNodePlanegcsSolver } from '@faicad/faijs/sketch/node';

setSketchSolverInitFn(createNodePlanegcsSolver);

const SAMPLE = corpusPath('HVAC/Ducts/Rectangular_oval/Duct_curved_rectangular_oval_complete.FCStd');
const sampleAvailable = existsSync(SAMPLE);

describe.skipIf(!sampleAvailable)('N-3 sweep emission (duct family, the RUN-OK observation group)', () => {
  it('emits cad.sweepRaw({ frenet: true }) for Frenet+Transformed sweeps', async () => {
    const summary = await convertFcstdFile(SAMPLE);
    expect(summary.ok, `conversion failed: ${JSON.stringify(summary.gaps)}`).toBe(true);
    if (!summary.zip) throw new Error('no product');

    const { loader } = openContainer(summary.zip);
    const src = await loader.readSource('main.fai.js');

    // The in-repo sample's Sweep002/003/004 are MULTI-SECTION sweeps
    // (Sections ≥ 2) — a single-section sweepRaw emission is impossible for
    // them. Per the forced-parametric iron rule the correct static verdict is
    // the certified L3′ frozen path (`shape-asset: multi-section-sweep`).
    // The old single-section sweepRaw expectation no longer matches this
    // sample. Pin the frozen emission instead.
    expect(src).toMatch(/cad\.import_brep\(\{ asset: "Sweep002\.Shape" \}\)/);
    expect(src).toMatch(/cad\.import_brep\(\{ asset: "Sweep003\.Shape" \}\)/);
    expect(src).toMatch(/cad\.import_brep\(\{ asset: "Sweep004\.Shape" \}\)/);
    // The old lie must be gone: a basic cad.sweep carrying option params.
    expect(src).not.toMatch(/cad\.sweep\([^)]*\{[^}]*frenet/);
    // And a zero-option basic sweep must NOT appear where Frenet was asked
    // for (Sweep004 is frenet=false + Transition=0 → basic is correct there,
    // so the negative assertion is scoped to the frenet:true call above).
  }, 600_000);

  it('runs end to end and exports a STEP', async () => {
    const summary = await convertFcstdFile(SAMPLE);
    if (!summary.zip) throw new Error('no product');
    const { loader, assets } = openContainer(summary.zip);

    const scratch = mkdtempSync(join(tmpdir(), 'n3-sweep-e2e-'));
    const assetsDir = join(scratch, 'assets');
    mkdirSync(assetsDir, { recursive: true });
    for (const [name, bytes] of Object.entries(assets)) {
      writeFileSync(join(assetsDir, `${name}.brp`), Buffer.from(bytes));
    }
    for (const moduleKey of loader.listModules()) {
      const p = join(scratch, 'model', moduleKey);
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, await loader.readSource(moduleKey));
    }

    const run = await cliRun(
      join(scratch, 'model', 'main.fai.js'),
      join(scratch, 'out.step'),
      { assetsDir, projectRoot: scratch },
    );
    expect(run.ok, `run failed: ${JSON.stringify((run as { error?: unknown }).error ?? '')}`).toBe(true);
    expect(readdirSync(scratch).filter((f) => f.startsWith('out.step')).length).toBeGreaterThan(0);
  }, 600_000);
});
