/**
 * P2-R4 T-A landing end-to-end — the interruptor convert flip
 * (plan docs/plans/2026-11-15-p2r4-multiop-emit-chains.md §3.2, 2026-11-16).
 *
 * G1 (`scripts/p2r4a-probe.ts`) found the Respirador's `Chamfer001` as a
 * stacked-chamfer-prism HIT; G2 (`scripts/p2r4a-g2-emit.ts`) proved its emit
 * chain through a real CadRuntime. This script is the LANDED proof: the full
 * `convertFcstdFile` pipeline now runs the analysis tier + the convert-time
 * emit rehearsal + the translator emission against the real corpus file, and
 * the mapping must record the flip:
 *
 *   Chamfer001: translated, reason `brep-rebuilt:stacked-chamfer-prism`
 *   (pre-T-A: the frozen-shape fall-through), the emitted module executes to
 *   a STEP terminal, and the whole product keeps a clean audit (ok).
 *
 * Usage:
 *   node ../../node_modules/tsx/dist/cli.mjs scripts/p2r4a-land-flip.ts
 */
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { convertFcstdFile } from '../src/convert.js';
import { cliRun } from '@faicad/faijs/node';
import { setSketchSolverInitFn } from '@faicad/faijs/sketch';
import { createNodePlanegcsSolver } from '@faicad/faijs/sketch/node';
import { readZipEntries } from '@faicad/faijs/io';

setSketchSolverInitFn(createNodePlanegcsSolver);

const FILE = 'C:/my/F-cad/FreeCAD-library/Electronics Parts/Switch/Mini toggle switch 1P2T/interruptor conmuntador 1P2T PCB .FCStd';
const OUT_DIR = 'out/p2r4a-land-flip';

interface MappingEntry {
  name: string;
  type: string;
  disposition: string;
  reason?: string;
  parametricLevel?: string;
}

const summary = await convertFcstdFile(FILE, { keepGappedContainer: true });
console.log(`ok=${summary.ok}`);
console.log(`gaps=${JSON.stringify(summary.gaps)}`);
console.log(`counts=${JSON.stringify(summary.counts)}`);
if (!summary.zip) {
  console.error('FATAL: no container bytes');
  process.exit(1);
}

// ---- the flip evidence: mapping.json's Chamfer001 entry --------------------------
const members = readZipEntries(new Uint8Array(summary.zip));
const mapping = JSON.parse(new TextDecoder().decode(members.get('mapping.json')!)) as {
  objects: MappingEntry[];
};
const chamfer = mapping.objects.find((o) => o.name === 'Chamfer001');
console.log(`Chamfer001=${JSON.stringify(chamfer)}`);
// the landed chain itself, for review: every statement that names Chamfer001
const modelSrc = new TextDecoder().decode(members.get('model/main.fai.js')!);
for (const line of modelSrc.split('\n')) {
  if (line.includes('Chamfer001')) console.log(`  | ${line.trim()}`);
}
const byDisposition = new Map<string, number>();
for (const o of mapping.objects) {
  byDisposition.set(o.disposition, (byDisposition.get(o.disposition) ?? 0) + 1);
}
console.log(`dispositions=${JSON.stringify([...byDisposition.entries()])}`);

// ---- execute the emitted module to a STEP terminal --------------------------------
const scratch = mkdtempSync(join(tmpdir(), 'p2r4a-flip-'));
for (const [name, bytes] of members) {
  if (!name.startsWith('model/')) continue;
  const p = join(scratch, name);
  mkdirSync(join(scratch, 'model'), { recursive: true });
  writeFileSync(p, bytes);
}
const assetsDir = join(scratch, 'assets');
mkdirSync(assetsDir, { recursive: true });
for (const [name, bytes] of members) {
  if (!name.startsWith('assets/')) continue;
  writeFileSync(join(assetsDir, name.slice('assets/'.length)), bytes);
}
const manifest = JSON.parse(new TextDecoder().decode(members.get('manifest.json')!)) as {
  models: { entry: string }[];
};
const entry = join(scratch, manifest.models[0]!.entry);
const productOut = join(scratch, 'product');
mkdirSync(productOut, { recursive: true });
const r = await cliRun(entry, join(productOut, 'out.step'), {
  mode: 'brep',
  assetsDir,
  projectRoot: scratch,
});
console.log(`run.ok=${r.ok} run.error=${JSON.stringify(r.ok ? undefined : String((r as { error?: unknown }).error))}`);
if (r.ok) {
  mkdirSync(OUT_DIR, { recursive: true });
  const steps = readdirSync(productOut).filter((f) => f === 'out.step' || f.startsWith('out.step_'));
  for (const f of steps) copyFileSync(join(productOut, f), join(OUT_DIR, f));
  console.log(`steps=${JSON.stringify(steps)}`);
}
