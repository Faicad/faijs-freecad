#!/usr/bin/env node
/**
 * P5-4 (N7) no-FreeCAD bidirectional smoke.
 *
 * Environment: PATH stripped of any FreeCAD entry and FREECADCMD pointed at a
 * nonexistent path. Runs the built CLIs only (dist/, no tsx / scripts):
 *   1. faijs-freecad-convert on fixtures/library/008.FCStd -> product.fai
 *   2. validate mapping.json archive contract inside the produced archive
 *   3. faijs-freecad-to-fcstd on the archive's model/main.faijs -> roundtrip.FCStd
 *   4. faijs-freecad-convert on roundtrip.FCStd again (occt-wasm readback)
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readZipEntries } from '@faicad/faijs/io/zip';
import { validateArchiveContract } from '../dist/archive-contract.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sample = process.argv.find((a) => !a.startsWith('-') && a.toLowerCase().endsWith('.fcstd'))
  ?? join(repoRoot, 'fixtures', 'library', '008.FCStd');
if (!existsSync(sample)) {
  console.error(`smoke sample missing: ${sample}`);
  process.exit(2);
}

const cleanEnv = { ...process.env };
cleanEnv.PATH = (cleanEnv.PATH ?? '').split(delimiter).filter((p) => !/freecad/i.test(p)).join(delimiter);
cleanEnv.PATH = (cleanEnv.Path ?? '').split(delimiter).filter((p) => !/freecad/i.test(p)).join(delimiter);
delete cleanEnv.Path;
cleanEnv.FREECADCMD = join(tmpdir(), 'definitely-missing-freecadcmd');

function runCli(entry, args) {
  const r = spawnSync(process.execPath, [join(repoRoot, 'dist', entry), ...args], {
    cwd: repoRoot,
    env: cleanEnv,
    encoding: 'utf8',
    timeout: 180000,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (r.status !== 0) {
    throw new Error(`${entry} exited ${r.status}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
  }
  return r;
}

const dir = mkdtempSync(join(tmpdir(), 'faijs-no-freecad-'));
try {
  const out1 = join(dir, 'roundtrip1.fai');
  const r1 = runCli('cli.js', [sample, out1]);
  const summary = JSON.parse(r1.stdout.trim().split('\n').pop());
  if (summary.ok !== true) throw new Error(`convert summary not ok: ${r1.stdout.slice(0, 400)}`);
  if (r1.stderr.trim() !== '') throw new Error(`convert wrote stderr: ${r1.stderr}`);
  if (!existsSync(out1)) throw new Error('convert produced no archive');

  const entries = readZipEntries(readFileSync(out1));
  const map = entries instanceof Map ? entries : new Map(Object.entries(entries));
  const mappingBytes = map.get('mapping.json');
  if (!mappingBytes) throw new Error('mapping.json missing in archive');
  const mapping = JSON.parse(new TextDecoder().decode(mappingBytes));
  const contractErrors = validateArchiveContract(mapping);
  if (contractErrors.length > 0) throw new Error(`archive contract invalid: ${contractErrors.join('; ')}`);

  const modelBytes = map.get('model/main.faijs');
  if (!modelBytes) throw new Error('model/main.faijs missing in archive');
  const modelPath = join(dir, 'main.faijs');
  writeFileSync(modelPath, modelBytes);

  const out2 = join(dir, 'roundtrip1.FCStd');
  const assetsDir = join(dir, 'assets');
  mkdirSync(assetsDir, { recursive: true });
  for (const [path, bytes] of map) {
    if (/^assets\/.*\.brp$/i.test(path)) {
      writeFileSync(join(assetsDir, path.split('/').pop()), bytes);
    }
  }
  const r2 = runCli('to-fcstd/cli.js', [modelPath, '--assets', assetsDir, '-o', out2]);
  if (r2.stderr.trim() !== '') throw new Error(`to-fcstd wrote stderr: ${r2.stderr}`);
  if (!existsSync(out2)) throw new Error('to-fcstd produced no FCStd');

  const out3 = join(dir, 'roundtrip2.fai');
  const r3 = runCli('cli.js', [out2, out3]);
  const summary3 = JSON.parse(r3.stdout.trim().split('\n').pop());
  if (summary3.ok !== true) throw new Error(`reverse readback convert not ok: ${r3.stdout.slice(0, 400)}`);
  if (!existsSync(out3)) throw new Error('reverse readback produced no archive');

  if (/freecadcmd|FREECADCMD/i.test(r1.stderr + r2.stderr + r3.stderr)) {
    throw new Error('FreeCAD referenced during no-FreeCAD smoke');
  }
  console.log(`no-FreeCAD bidirectional smoke PASS: ${sample} -> ${out1} -> ${out2} -> ${out3}; archive contract ok`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}