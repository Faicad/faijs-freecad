/**
 * P2-R4 T-C landing end-to-end — the eight real nuts' convert flip
 * (plan docs/plans/2026-11-15-p2r4-multiop-emit-chains.md §3.2, 2026-11-16).
 *
 * G1 (`scripts/p2r4c-probe.ts`) found all 8 corpus nuts as turned-nut HITs;
 * G2 (`scripts/p2r4c-g2-emit.ts`) proved all 11 fits' emit chains through a
 * real CadRuntime at 1e-6. This script is the LANDED proof: the full
 * `convertFcstdFile` pipeline (analysis tier → convert-time emit rehearsal
 * → translator emission) runs against the three real corpus files, and each
 * target's mapping entry must record the flip:
 *
 *   Nut002001 / Nut003001 (TO3_on_heatsink_SK88), Nut001
 *   (TO220_on_SK09), Part__Feature013/015/016/017/018 (Respirador):
 *   translated, reason `brep-rebuilt:turned-nut` (pre-T-C: the
 *   frozen-Part::Feature gap fall-through), and each emitted module
 *   executes to a STEP terminal.
 *
 * Usage:
 *   node ../../node_modules/tsx/dist/cli.mjs scripts/p2r4c-land-flip.ts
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

const LIB = 'C:/my/F-cad/FreeCAD-library';
const CASES: { file: string; tag: string; targets: string[] }[] = [
  {
    file: `${LIB}/Electronics Parts/Heatsinks/TO3_on_heatsink_SK88.FCStd`,
    tag: 'to3',
    targets: ['Nut002001', 'Nut003001'],
  },
  {
    file: `${LIB}/Electronics Parts/Semiconductors/TO220_on_SK09.FCStd`,
    tag: 'to220',
    targets: ['Nut001'],
  },
  {
    file: `${LIB}/Medical Parts/01 Biomedical/Respirador ResistenciaTeam/Respirador ResistenciaTeam.FCStd`,
    tag: 'respirador',
    targets: ['Part__Feature013', 'Part__Feature015', 'Part__Feature016', 'Part__Feature017', 'Part__Feature018'],
  },
];

interface MappingEntry {
  name: string;
  type: string;
  disposition: string;
  reason?: string;
  parametricLevel?: string;
}

let failures = 0;

for (const c of CASES) {
  console.log(`\n==== ${c.tag}: ${c.file}`);
  const summary = await convertFcstdFile(c.file, { keepGappedContainer: true });
  console.log(`ok=${summary.ok}`);
  if (!summary.zip) {
    console.error('FATAL: no container bytes');
    failures++;
    continue;
  }
  const members = readZipEntries(new Uint8Array(summary.zip));
  const mapping = JSON.parse(new TextDecoder().decode(members.get('mapping.json')!)) as {
    objects: MappingEntry[];
  };
  for (const target of c.targets) {
    const entry = mapping.objects.find((o) => o.name === target);
    const flipped = entry?.disposition === 'translated' && entry?.reason === 'brep-rebuilt:turned-nut';
    console.log(`${target}=${JSON.stringify(entry)} flip=${flipped ? 'OK' : 'MISS'}`);
    if (!flipped) failures++;
  }
  // the landed chain itself, for review: every statement that names a target
  const modelSrc = new TextDecoder().decode(members.get('model/main.fai.js')!);
  for (const line of modelSrc.split('\n')) {
    for (const target of c.targets) {
      if (line.includes(target)) {
        console.log(`  | ${line.trim()}`);
        break;
      }
    }
  }
  const byDisposition = new Map<string, number>();
  for (const o of mapping.objects) {
    byDisposition.set(o.disposition, (byDisposition.get(o.disposition) ?? 0) + 1);
  }
  console.log(`dispositions=${JSON.stringify([...byDisposition.entries()])}`);

  // ---- execute the emitted module to a STEP terminal --------------------------
  const scratch = mkdtempSync(join(tmpdir(), `p2r4c-flip-${c.tag}-`));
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
  const entry = join(scratch, manifest.models[0]!.entry);
  const productOut = join(scratch, 'product');
  mkdirSync(productOut, { recursive: true });
  const r = await cliRun(entry, join(productOut, 'out.step'), {
    mode: 'brep',
    assetsDir,
    projectRoot: scratch,
  });
  console.log(`run.ok=${r.ok} run.error=${JSON.stringify(r.ok ? undefined : String((r as { error?: unknown }).error))}`);
  if (!r.ok) failures++;
  if (r.ok) {
    const outDir = join('out', 'p2r4c-land-flip', c.tag);
    mkdirSync(outDir, { recursive: true });
    const steps = readdirSync(productOut).filter((f) => f === 'out.step' || f.startsWith('out.step_'));
    for (const f of steps) copyFileSync(join(productOut, f), join(outDir, f));
    console.log(`steps=${JSON.stringify(steps)}`);
  }
}

console.log(`\n==== ${failures === 0 ? 'ALL FLIPS OK' : `${failures} FAILURES`}`);
process.exit(failures === 0 ? 0 : 1);
