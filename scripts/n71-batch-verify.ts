/**
 * N-7.1 batch verification (2026-10-17): run EVERY sprocket fcstd under
 * Mechanical Parts/Chains/Sprocket whose name contains one of the given
 * z-numbers (default: the 12-bucket z set) through the CURRENT codegen and
 * report SOLID_OK / 2D-FAIL / gaps / CONVERT_FAIL per file.
 *
 * Usage: node node_modules/tsx/dist/cli.mjs scripts/n71-batch-verify.ts [z18 z21 ...]
 */
import { convertFcstdFile } from '../src/convert.ts';
import { cliRun } from '@faicad/faijs/node';
import { setSketchSolverInitFn } from '@faicad/faijs/sketch';
import { createNodePlanegcsSolver } from '@faicad/faijs/sketch/node';
import { openContainer } from '@faicad/faijs/io/fai-zip';
import { corpusPath } from '../src/corpus-root.js';
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, basename } from 'node:path';

setSketchSolverInitFn(createNodePlanegcsSolver);

function walk(dir: string, acc: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, acc);
    else acc.push(p);
  }
  return acc;
}

const zFilter = process.argv.slice(2);
const zSet = new Set(zFilter.length ? zFilter : ['z18', 'z21', 'z27', 'z30', 'z33', 'z37', 'z39']);
const sprocketRoot = corpusPath('Mechanical Parts/Chains/Sprocket');
const all = walk(sprocketRoot).filter(
  (p) => p.endsWith('.FCStd') && [...zSet].some((z) => {
    // match " z33." or " z33.FCStd" but not " z330"
    const i = p.indexOf(z);
    return i >= 0 && (p[i + z.length] === '.' || p[i + z.length] === undefined);
  }),
);
console.error(`== ${all.length} sprocket files matching ${[...zSet].join(' ')}`);

let okCount = 0;
let failCount = 0;
const fails: string[] = [];
for (const f of all) {
  const name = basename(f).replace(/\.FCStd$/, '');
  const summary: any = await convertFcstdFile(f, { keepGappedContainer: true });
  if (!summary.zip) {
    console.log(`${name}\tCONVERT_FAIL\t${JSON.stringify(summary.gaps ?? summary.error ?? '').slice(0, 120)}`);
    failCount++;
    fails.push(name);
    continue;
  }
  const zipBytes = summary.zip instanceof Uint8Array ? summary.zip : new Uint8Array(summary.zip);
  const { loader, assets, activeModel, manifest } = openContainer(zipBytes);
  const scratch = mkdtempSync(join(tmpdir(), 'n71b-'));
  for (const key of loader.listModules()) {
    const p = join(scratch, 'model', key);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, await loader.readSource(key));
  }
  const assetsDir = join(scratch, 'assets');
  mkdirSync(assetsDir, { recursive: true });
  for (const [an, bytes] of Object.entries(assets as Record<string, Uint8Array>)) {
    writeFileSync(join(assetsDir, `${an}.brp`), Buffer.from(bytes));
  }
  const model = activeModel ?? manifest.models[0];
  const entry = join(scratch, model.entry);
  const r: any = await cliRun(entry, join(scratch, 'out.step'), {
    assetsDir,
    projectRoot: scratch,
  });
  const tag = r.ok ? 'SOLID_OK' : '2D-FAIL';
  console.log(`${name}\t${tag}\t${r.error ? String(r.error).slice(0, 100) : ''}`);
  if (r.ok) okCount++;
  else { failCount++; fails.push(name); }
}
console.error(`\n== DONE ok=${okCount} fail=${failCount}`);
if (fails.length) console.error('FAILS:', fails.join(', '));
