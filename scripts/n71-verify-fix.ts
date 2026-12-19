/**
 * N-7.1 fix verification (2026-10-17): regenerate the z33 sprocket with the
 * CURRENT codegen (post feature-translate fold-base fix) and run it end-to-end.
 * Prints SOLID_OK / 2D-FAIL and dumps the generated final boolean line so we
 * can confirm the Pocket now cuts from the accumulated chain head.
 *
 * Usage: node node_modules/tsx/dist/cli.mjs scripts/n71-verify-fix.ts
 */
import { convertFcstdFile } from '../src/convert.ts';
import { cliRun } from '@faicad/faijs/node';
import { setSketchSolverInitFn } from '@faicad/faijs/sketch';
import { createNodePlanegcsSolver } from '@faicad/faijs/sketch/node';
import { openContainer } from '@faicad/faijs/io/fai-zip';
import { corpusPath } from '../src/corpus-root.js';
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

setSketchSolverInitFn(createNodePlanegcsSolver);

function walk(dir: string, acc: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, acc);
    else acc.push(p);
  }
  return acc;
}

const sprocketRoot = corpusPath('Mechanical Parts/Chains/Sprocket');
const all = walk(sprocketRoot);
const target = all.find(
  (p) =>
    p.endsWith('.FCStd') &&
    p.includes('ANSI') &&
    p.includes('simplex') &&
    p.includes('½x¼') &&
    p.includes('z33'),
);
if (!target) {
  console.log('NOT_FOUND');
  process.exit(1);
}
console.error('TARGET:', target);

const summary: any = await convertFcstdFile(target, { keepGappedContainer: true });
console.error('ok=', summary.ok, 'gaps=', JSON.stringify(summary.gaps ?? []));
if (!summary.zip) {
  console.log('CONVERT_FAIL', JSON.stringify(summary.error ?? summary.gaps));
  process.exit(0);
}

const zipBytes = summary.zip instanceof Uint8Array ? summary.zip : new Uint8Array(summary.zip);
const { loader, assets, activeModel, manifest } = openContainer(zipBytes);
const scratch = mkdtempSync(join(tmpdir(), 'n71fix-'));
for (const key of loader.listModules()) {
  const p = join(scratch, 'model', key);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, await loader.readSource(key));
}
const assetsDir = join(scratch, 'assets');
mkdirSync(assetsDir, { recursive: true });
for (const [name, bytes] of Object.entries(assets as Record<string, Uint8Array>)) {
  writeFileSync(join(assetsDir, `${name}.brp`), Buffer.from(bytes));
}

// Dump the generated Body module's final boolean line for inspection.
if (loader.listModules().includes('Body.fai.js')) {
  const bodySrc = String(await loader.readSource('Body.fai.js'));
  const subLines = bodySrc
    .split('\n')
    .filter((l) => l.includes('cad.subtract') || l.includes('let assembly'));
  console.error('--- generated Body.fai.js boolean/terminal lines ---');
  for (const l of subLines) console.error(l.trim());
  console.error('--- end ---');
}

const model = activeModel ?? manifest.models[0];
const entry = join(scratch, model.entry);
const r: any = await cliRun(entry, join(scratch, 'out.step'), {
  assetsDir,
  projectRoot: scratch,
});
console.log('Z33 FINAL:', r.ok ? 'SOLID_OK' : '2D-FAIL', r.error ? String(r.error).slice(0, 160) : '');
