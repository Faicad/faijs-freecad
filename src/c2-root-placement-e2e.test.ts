/**
 * C2 e2e (2026-10-01; P1-C revised 2026-12-19) — shape-asset Placement on a REAL FreeCAD document.
 *
 * `Mechanical Parts/Enclosures/HBS/HBS_assembly.FCStd` is a flat Part document
 * (no Body): two shape-assets (`Cut`, `Cut001`) are consumed by a frozen
 * `Part::Compound`, and `Cut002` (a nut, Document Placement z=+3) is a ROOT.
 *
 * P1-C truth 口径: the converter reads `o.Shape` directly; FreeCAD has already
 * baked the Document Placement into the frozen `.brp`. When the `.brp` header's
 * embedded Location equals the Document Placement (both Cut001 +0.5 and Cut002
 * +3 do in this sample), the read shape IS the truth shape and emitting another
 * `cad.place` would double-apply the frame. The retired C2 truth compounded
 * `Placement ∘ brep_local` and required re-placing the root; that rule is now
 * obsolete (see codegen.test.ts P1-C). This e2e pins the current contract:
 * neither root nor child emits `cad.place`, and the generated model still runs
 * end to end (second test).
 *
 * GOTCHA (same corpus-skip pattern as container-open-e2e.test.ts): the sample
 * lives in the sibling `FreeCAD-library` checkout; when absent the suite skips.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, mkdirSync, writeFileSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { convertFcstdFile } from './convert.js';
import { openContainer } from '@faicad/faijs/io/fai-zip';
import { cliRun } from '@faicad/faijs/node';

const here = dirname(fileURLToPath(import.meta.url));
const SAMPLE = join(
  here, '..', '..',
  'FreeCAD-library', 'Mechanical Parts', 'Enclosures', 'HBS', 'HBS_assembly.FCStd',
);
const sampleAvailable = existsSync(SAMPLE);

describe.skipIf(!sampleAvailable)('C2 root shape-asset Placement (HBS_assembly)', () => {
  it('skips cad.place for both root Cut002 and child Cut001 when embedded==placement (P1-C)', async () => {
    const summary = await convertFcstdFile(SAMPLE);
    expect(summary.ok, `conversion failed: ${JSON.stringify(summary.gaps)}`).toBe(true);
    if (!summary.zip) throw new Error('no product');

    const { loader } = openContainer(summary.zip);
    const src = await loader.readSource('main.fai.js');

    // P1-C: frozen .brp already has the Document Placement baked in; both the
    // root Cut002 (+3) and child Cut001 (+0.5) match their embedded Locations,
    // so a further cad.place would double-apply the frame.
    expect(src, `unexpected cad.place:\n${src}`).not.toMatch(/cad\.place\(/);
    expect(src).toContain('let Cut002 = cad.import_brep({ asset: "PartShape3" });');
  });

  it('runs end to end and produces a non-empty STEP', async () => {
    const summary = await convertFcstdFile(SAMPLE);
    if (!summary.zip) throw new Error('no product');
    const { loader, assets } = openContainer(summary.zip);

    const scratch = mkdtempSync(join(tmpdir(), 'c2-hbs-e2e-'));
    const assetsDir = join(scratch, 'assets');
    mkdirSync(assetsDir, { recursive: true });
    for (const [name, bytes] of Object.entries(assets)) {
      writeFileSync(join(assetsDir, `${name}.brp`), Buffer.from(bytes));
    }
    for (const moduleKey of loader.listModules()) {
      const p = join(scratch, 'model', moduleKey);
      mkdirSync(join(p, '..'), { recursive: true });
      writeFileSync(p, await loader.readSource(moduleKey));
    }

    const run = await cliRun(
      join(scratch, 'model', 'main.fai.js'),
      join(scratch, 'out.step'),
      { assetsDir, projectRoot: scratch },
    );
    expect(run.ok, `run failed: ${JSON.stringify((run as { error?: unknown }).error ?? '')}`).toBe(true);
    const steps = readdirSync(scratch).filter((f) => f.endsWith('.step'));
    expect(steps.length).toBeGreaterThan(0);
    const bytes = steps.reduce((n, f) => n + readFileSync(join(scratch, f)).length, 0);
    expect(bytes).toBeGreaterThan(0);
  });
});
