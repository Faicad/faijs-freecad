/**
 * P2-R4 T-B1 landing end-to-end — the TO220_curved molded package's
 * convert flip (plan docs/plans/2026-11-15-p2r4-multiop-emit-chains.md
 * §3.3, landing 2026-11-23).
 *
 * G1+G2 (`scripts/p2r4b-probe.ts`, dual gate) proved the step-union
 * mechanism on the raw kernel AND through a real CadRuntime (the real
 * TO220_curved Cut002002 and the `solid-step-union.brp` fixture both
 * PASS). This script is the LANDED proof: the full `convertFcstdFile`
 * pipeline (analysis tier → convert-time emit rehearsal → translator
 * emission) runs against the real corpus file, and the target's mapping
 * entry must record the flip:
 *
 *   Cut002002: translated, reason `brep-rebuilt:step-union` (pre-T-B1:
 *   the frozen-Part::Feature gap fall-through), and the emitted module
 *   executes to a STEP terminal.
 *
 * Usage:
 *   node node_modules/tsx/dist/cli.mjs scripts/p2r4b-land-flip.ts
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

const FILE = 'C:/my/F-cad/FreeCAD-library/Electronics Parts/Semiconductors/TO220_curved.FCStd';
const TARGET = 'Cut002002';

interface MappingEntry {
  name: string;
  type: string;
  disposition: string;
  reason?: string;
  parametricLevel?: string;
}

let failures = 0;

console.log(`\n==== to220curved: ${FILE}`);
const summary = await convertFcstdFile(FILE, { keepGappedContainer: true });
console.log(`ok=${summary.ok}`);
if (!summary.zip) {
  console.error('FATAL: no container bytes');
  process.exit(1);
}
const members = readZipEntries(new Uint8Array(summary.zip));
const mapping = JSON.parse(new TextDecoder().decode(members.get('mapping.json')!)) as {
  objects: MappingEntry[];
};
const entry = mapping.objects.find((o) => o.name === TARGET);
const flipped = entry?.disposition === 'translated' && entry?.reason === 'brep-rebuilt:step-union';
console.log(`${TARGET}=${JSON.stringify(entry)} flip=${flipped ? 'OK' : 'MISS'}`);
if (!flipped) failures++;

// the landed chain itself, for review: every statement that names the target
const modelSrc = new TextDecoder().decode(members.get('model/main.fai.js')!);
for (const line of modelSrc.split('\n')) {
  if (line.includes(TARGET)) {
    console.log(`  | ${line.trim()}`);
  }
}
const byDisposition = new Map<string, number>();
for (const o of mapping.objects) {
  byDisposition.set(o.disposition, (byDisposition.get(o.disposition) ?? 0) + 1);
}
console.log(`dispositions=${JSON.stringify([...byDisposition.entries()])}`);

// ---- execute the emitted module to a STEP terminal --------------------------
const scratch = mkdtempSync(join(tmpdir(), 'p2r4b-land-flip-'));
mkdirSync(join(scratch, 'model'), { recursive: true });
for (const [name, bytes] of members) {
  if (name.startsWith('model/')) writeFileSync(join(scratch, name), bytes);
}
const assetsDir = join(scratch, 'assets');
mkdirSync(assetsDir, { recursive: true });
for (const [name, bytes] of members) {
  if (name.startsWith('assets/')) writeFileSync(join(assetsDir, name.slice('assets/'.length)), bytes);
}
// the gapped shadow objects' import_brep carriers reference the FCStd's own
// `freecad/PartShape*.brp` members by stem; FsAssetResolver registers
// top-level stems, so land them directly in the assets dir
for (const [name, bytes] of members) {
  if (name.startsWith('freecad/') && name.endsWith('.brp')) {
    writeFileSync(join(assetsDir, name.slice('freecad/'.length)), bytes);
  }
}
const manifest = JSON.parse(new TextDecoder().decode(members.get('manifest.json')!)) as {
  models: { entry: string }[];
};
const modelEntry = join(scratch, manifest.models[0]!.entry);
const productOut = join(scratch, 'product');
mkdirSync(productOut, { recursive: true });
const r = await cliRun(modelEntry, join(productOut, 'out.step'), {
  mode: 'brep',
  assetsDir,
  projectRoot: scratch,
});
console.log(`run.ok=${r.ok} run.error=${JSON.stringify(r.ok ? undefined : String((r as { error?: unknown }).error))}`);
if (!r.ok) failures++;
if (r.ok) {
  const outDir = join('out', 'p2r4b-land-flip');
  mkdirSync(outDir, { recursive: true });
  const steps = readdirSync(productOut).filter((f) => f === 'out.step' || f.startsWith('out.step_'));
  for (const f of steps) copyFileSync(join(productOut, f), join(outDir, f));
  console.log(`steps=${JSON.stringify(steps)}`);
}

console.log(`\n==== ${failures === 0 ? 'ALL FLIPS OK' : `${failures} FAILURES`}`);
process.exit(failures === 0 ? 0 : 1);
