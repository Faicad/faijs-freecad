/**
 * N-2 e2e (2026-10-14) — bolt family: the parametric plane frame and the
 * Part::Revolution profile `cad.place` must not both apply the sketch
 * Placement.
 *
 * `Mechanical Parts/Fasteners/Bolts & Screws/Metric/ISO4762 Hexagon socket head
 * cap screws/Screw M1,6x10 ISO4762 8,8 A2K.FCStd` is the smallest member of the
 * 411-product bolt family that regressed to
 * `Execution failed at statement 2 (callee: revolve): CONSTRUCTION_FAILED`
 * after faijs-sketch 0.30.10's projection fix made bolt sketches emit
 * PARAMETRICALLY (`cad.sketch({..., plane})` — the 120° cyclic rotation
 * Q=(.5,.5,.5,.5) baked into the plane frame) while Part::Revolution's R-2
 * profile place applied the very same Placement a second time.
 *
 * Corpus measurement of the shipped product (before the fix):
 *   `revolve(place(plane-sketch, Q), Z)` → CONSTRUCTION_FAILED (the contour is
 *   rotated off the revolve axis by the doubled frame);
 *   `revolve(plane-sketch, Z)` → OK.
 * The family list is frozen at `out/n2-bolts-rels.txt` (411 rels).
 *
 * GOTCHA (same corpus-skip pattern as c3-sketch-frame-e2e.test.ts): the sample
 * lives in the sibling `FreeCAD-library` checkout; when absent it skips.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, mkdirSync, writeFileSync, mkdtempSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { convertFcstdFile } from './convert.js';
import { openContainer } from '@faicad/faijs/io/fai-zip';
import { cliRun } from '@faicad/faijs/node';
import { createApiNamespace } from '@faicad/faijs';
// A2: converted models emit `cad.sketch`, so the run host must merge the sketch
// library into the cad namespace and install the planegcs solver — the same
// assembly c3-sketch-frame-e2e.test.ts uses.
import { mergeSketchNamespace, installSketchSolver } from '@faicad/faijs-sketch';
import { createNodePlanegcsSolver } from '@faicad/faijs-sketch/node';

installSketchSolver(createNodePlanegcsSolver);
const CAD_NS = mergeSketchNamespace(createApiNamespace());

const here = dirname(fileURLToPath(import.meta.url));
const SAMPLE = join(
  here, '..', '..',
  'FreeCAD-library', 'Mechanical Parts', 'Fasteners', 'Bolts & Screws', 'Metric',
  'ISO4762 Hexagon socket head cap screws', 'Screw M1,6x10 ISO4762 8,8 A2K.FCStd',
);
const sampleAvailable = existsSync(SAMPLE);

describe.skipIf(!sampleAvailable)('N-2 bolt family: plane frame applied once (ISO4762 M1,6x10)', () => {
  it('revolves the plane-framed sketch directly — no profile cad.place', async () => {
    const summary = await convertFcstdFile(SAMPLE);
    expect(summary.ok, `conversion failed: ${JSON.stringify(summary.gaps)}`).toBe(true);
    if (!summary.zip) throw new Error('no product');

    const { loader } = openContainer(summary.zip);
    const src = await loader.readSource('main.fai.js');

    // The 120° frame rides inside cad.sketch's plane block…
    expect(src).toContain('"normal":[1,0,0]');
    // …and NOTHING may re-apply it: no place on the sketch, no place on the
    // profile (the pre-fix emission had `Revolve__profile = cad.place(Sketch, Q)`).
    expect(src, `unexpected cad.place:\n${src}`).not.toMatch(/cad\.place\(/);
    expect(src).not.toContain('Revolve__profile');
    expect(src).toMatch(/cad\.revolve\(Sketch, \{/);
  });

  it('runs end to end and exports a STEP', async () => {
    const summary = await convertFcstdFile(SAMPLE);
    if (!summary.zip) throw new Error('no product');
    const { loader, assets } = openContainer(summary.zip);

    const scratch = mkdtempSync(join(tmpdir(), 'n2-bolt-e2e-'));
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
      { mode: 'brep', assetsDir, projectRoot: scratch, libs: { cad: CAD_NS } },
    );
    expect(run.ok, `run failed: ${JSON.stringify((run as { error?: unknown }).error ?? '')}`).toBe(true);
    expect(readdirSync(scratch).filter((f) => f.startsWith('out.step')).length).toBeGreaterThan(0);
  });
});
