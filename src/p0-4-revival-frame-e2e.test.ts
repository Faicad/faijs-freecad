/**
 * P0-4 e2e (2026-12-18) — the revival boundary must not re-apply a frame the
 * emitted build ALREADY carries.
 *
 * `Industrial Design/Connectors/Ironsmith Parts/SAE380_80_2.fcstd` is a
 * Body-less PartDesign document: Pad + Pad001 + six Pockets, every feature
 * carrying a Document Placement of Rx(90°)@origin while its profile sketch sits
 * on a DIFFERENT attachment frame (Sketch002 Ry(90°)@[42,0,0], Sketch004002
 * Rz(180°)@[0,0,-75], …). The E6b-2 revival wrap therefore emitted a `cad.place`
 * for all 8 roots on top of geometry that already stands in its sketch frame —
 * the same double-apply as C3/Winch, just reached through the revival path.
 *
 * Ground truth = the STEP/STL shipped next to the sample in the corpus (a
 * FreeCAD export of the same document):
 *   lib STL bounds min=[-86,-84,-77] max=[86,0,75]
 *   revived-with-place (pre-fix) min=[-86,-75,-84] max=[86,77,0]  ← y/z swapped
 *   revived-without-place (fixed)  min=[-86,-84,-77] max=[86,0,75] ← exact match
 * i.e. the placement script's `brep_local ∘ Placement` reading is itself the
 * double-apply here; importing the `.brp` as-is is what FreeCAD displays.
 *
 * The static contract (plan §4.4): no root may be wrapped in `cad.place`, and
 * no revival `__fp` frame wrapper may appear. (faijs 0.54.0 additionally turns
 * Sketch003/Sketch003001 into `cad.profile` fallbacks, so the transient pocket
 * cut tools Pocket001_cut/Pocket003_cut legitimately carry their own sketch
 * Placement — those are tool-local, not roots; see the assertion below.)
 *
 * GOTCHA (same corpus-skip pattern as c3-sketch-frame-e2e.test.ts): the sample
 * lives in the sibling `FreeCAD-library` checkout; when absent the suite skips.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, mkdirSync, writeFileSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { convertFcstdFile } from './convert.js';
import { corpusPath } from './corpus-root.js';
import { openContainer } from '@faicad/faijs/io/fai-zip';
import { cliRun } from '@faicad/faijs/node';
import { setSketchSolverInitFn } from '@faicad/faijs/sketch';
import { createNodePlanegcsSolver } from '@faicad/faijs/sketch/node';

setSketchSolverInitFn(createNodePlanegcsSolver);

const SAMPLE = corpusPath('Industrial Design/Connectors/Ironsmith Parts/SAE380_80_2.fcstd');
const sampleAvailable = existsSync(SAMPLE);

/** Binary-STL bounds (80-byte header, uint32 count, 50 bytes per triangle). */
function stlBounds(buf: Buffer): { min: [number, number, number]; max: [number, number, number] } {
  expect(buf.length).toBeGreaterThan(84);
  const n = buf.readUInt32LE(80);
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let t = 0; t < n; t++) {
    const base = 84 + t * 50;
    for (let v = 0; v < 3; v++) {
      const o = base + 12 + v * 12;
      for (let a = 0; a < 3; a++) {
        const x = buf.readFloatLE(o + a * 4);
        if (x < min[a]) min[a] = x;
        if (x > max[a]) max[a] = x;
      }
    }
  }
  return { min, max };
}

async function runProduct(): Promise<{ src: string; bounds: ReturnType<typeof stlBounds> }> {
  const summary = await convertFcstdFile(SAMPLE);
  expect(summary.ok, `conversion failed: ${JSON.stringify(summary.gaps)}`).toBe(true);
  if (!summary.zip) throw new Error('no product');
  const { loader, assets } = openContainer(summary.zip);
  const src = await loader.readSource('main.faijs');

  const scratch = mkdtempSync(join(tmpdir(), 'p04-sae-e2e-'));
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
    join(scratch, 'model', 'main.faijs'),
    join(scratch, 'out.stl'),
    { assetsDir, projectRoot: scratch },
  );
  expect(run.ok, `run failed: ${JSON.stringify((run as { error?: unknown }).error ?? '')}`).toBe(true);

  const stls = readdirSync(scratch).filter((f) => f.endsWith('.stl'));
  expect(stls.length).toBeGreaterThan(0);
  const all = stls.map((f) => stlBounds(readFileSync(join(scratch, f))));
  return {
    src,
    bounds: {
      min: [0, 1, 2].map((a) => Math.min(...all.map((b) => b.min[a]))) as [number, number, number],
      max: [0, 1, 2].map((a) => Math.max(...all.map((b) => b.max[a]))) as [number, number, number],
    },
  };
}

describe.skipIf(!sampleAvailable)('P0-4 revival frame (SAE380_80_2)', () => {
  it('emits no cad.place on any root — the sketch plane frames already place every root', async () => {
    const { src } = await runProduct();
    // GOTCHA (faijs 0.54.0): Sketch003/Sketch003001 now classify as conflicting
    // in the upstream solver, so their Pocket cuts come from a `cad.profile`
    // fallback and legitimately carry that profile's own Placement
    // (Pocket001__place / Pocket003__place on the transient `*_cut` tools). The
    // revival contract is about ROOTS: no member of the emitted compound may be
    // wrapped in cad.place, and no revival `__fp` frame wrapper may appear.
    expect(src).not.toContain('__fp');
    const membersMatch = /let assembly = cad\.compound\(\{ members: \[([^\]]*)\]/.exec(src);
    expect(membersMatch, 'assembly compound not found').not.toBeNull();
    const roots = new Set(membersMatch![1]!.split(',').map((s) => s.trim()).filter(Boolean));
    const placedTargets = [...src.matchAll(/cad\.place\(\s*([A-Za-z0-9_$]+)/g)].map((m) => m[1]!);
    const placedRoots = placedTargets.filter((t) => roots.has(t));
    expect(placedRoots, `roots wrapped in cad.place: ${placedRoots.join(', ')}`).toEqual([]);
  });

  it('lands the roots in the library STL frame (min [-86,-84,-77] / max [86,0,75])', async () => {
    const { bounds } = await runProduct();
    // Tolerance covers mesh tessellation only; the pre-fix double-apply moved
    // the box to y[-75,77] / z[-84,0], far outside this band.
    expect(bounds.min[0]).toBeCloseTo(-86, 1);
    expect(bounds.min[1]).toBeCloseTo(-84, 1);
    expect(bounds.min[2]).toBeCloseTo(-77, 1);
    expect(bounds.max[0]).toBeCloseTo(86, 1);
    expect(bounds.max[1]).toBeCloseTo(0, 1);
    expect(bounds.max[2]).toBeCloseTo(75, 1);
  });
});
