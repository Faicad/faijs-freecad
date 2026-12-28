#!/usr/bin/env node
/**
 * P5-2 (N7) fcstd-parity-v2 CI gate (PR / seeded regression list).
 *
 * Runs the full v2 pipeline on a committed key-regression list:
 *   FreeCAD truth oracle (developer/CI only) -> fcstd->faijs conversion +
 *   candidate root BREP -> v2 same-kernel judge -> assertions.
 *
 * The gate FAILS if any sample is not MATCH (source-gap is reported, not
 * silently accepted for this MATCH-list gate), if a converted ledger has
 * uncovered / uncertified parametric emissions (gateSummary.unproven != 0 or
 * bucket sum != targets), or if the mapping.json archive contract is missing.
 *
 * This is deliberately separate from the faijs->fcstd roundtrip gate
 * (`scripts/roundtrip-gate.mjs` / roundtrip-pass.txt). FreeCAD is installed
 * only in this CI job as truth oracle; the converter itself runs without it.
 *
 * Usage:
 *   node scripts/fcstd-parity-gate.mjs [--corpus fixtures]
 *     [--list scripts/fcstd-parity-v2-gate.txt]
 *     [--out out/fcstd-parity-v2]
 *     [--freecad <freecadcmd>] [--jobs 2] [--timeout 180]
 *
 * Run after `npm run build` (archive contract validator is imported from dist).
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateArchiveContract } from '../dist/archive-contract.js';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');
const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : fallback;
};
const corpus = resolve(repoRoot, arg('--corpus', 'fixtures'));
const list = resolve(repoRoot, arg('--list', 'scripts/fcstd-parity-v2-gate.txt'));
const out = resolve(repoRoot, arg('--out', 'out/fcstd-parity-v2'));
const freecad = arg('--freecad', process.env.FREECADCMD ?? 'C:/Program Files/FreeCAD 1.1/bin/freecadcmd.exe');
const jobs = String(arg('--jobs', '2'));
const timeout = String(arg('--timeout', '180'));

if (!existsSync(list)) {
  console.error(`parity v2 gate list missing: ${list}`);
  process.exit(2);
}
if (!existsSync(freecad)) {
  console.error(`freecadcmd not found: ${freecad}`);
  process.exit(2);
}
const rels = readFileSync(list, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
if (rels.length === 0) {
  console.error('parity v2 gate list is empty');
  process.exit(2);
}
for (const rel of rels) {
  if (!existsSync(join(corpus, rel))) {
    console.error(`gate sample missing in corpus: ${rel}`);
    process.exit(2);
  }
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const tsx = join(repoRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const truthDir = join(out, 'truth');
const runDir = join(out, 'run');
const parityPath = join(out, 'parity.jsonl');

function run(script, args, extraEnv = {}) {
  const r = spawnSync(process.execPath, [tsx, join(repoRoot, 'scripts', script), ...args], {
    cwd: repoRoot,
    env: { ...process.env, ...extraEnv },
    encoding: 'utf8',
    timeout: 3600000,
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  if (r.stdout) process.stdout.write(r.stdout);
  if (r.status !== 0) {
    throw new Error(`${script} failed (exit ${r.status})`);
  }
}

try {
  console.log(`[parity-v2] truth oracle (${rels.length} samples) using ${freecad}`);
  run('p1-truth-pipeline.ts', [
    '--contract', '2', '--only', list, '--corpus', corpus,
    '--out', truthDir, '--freecad', freecad, '--jobs', jobs, '--timeout', timeout,
  ]);
  console.log('[parity-v2] convert + candidate root BREP');
  run('p1-parity-run.ts', [
    '--only', list, '--corpus', corpus,
    '--out', runDir, '--jobs', jobs, '--timeout', timeout,
  ], { FAIJS_PARITY_SKIP_STEP: '1' });
  console.log('[parity-v2] v2 judge');
  run('p1-parity-judge.ts', [
    '--contract', '2', '--run', runDir, '--truth', truthDir,
    '--out', parityPath, '--jobs', jobs,
  ]);

  const readJsonl = (p) => readFileSync(p, 'utf8').split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l));
  const rowsPath = join(runDir, 'rows.jsonl');
  const rows = existsSync(rowsPath) ? readJsonl(rowsPath) : [];
  const parity = existsSync(parityPath) ? readJsonl(parityPath) : [];
  const failures = [];

  if (rows.length !== rels.length) failures.push(`rows count ${rows.length} != list ${rels.length}`);
  for (const row of rows) {
    if (!row.converted || !row.ran) {
      failures.push(`${row.rel}: converted=${row.converted} ran=${row.ran}${row.timeout ? ` timeout=${row.timeout}` : ''}${row.convertError ? ` error=${row.convertError}` : ''}`);
    }
    const gs = row.gateSummary;
    if (!gs) {
      failures.push(`${row.rel}: missing gateSummary`);
    } else {
      if (gs.unproven !== 0) failures.push(`${row.rel}: gateSummary.unproven=${gs.unproven}`);
      if (gs.certified + gs.fallback + gs.internal !== gs.targets) {
        failures.push(`${row.rel}: gateSummary buckets ${gs.certified}+${gs.fallback}+${gs.internal} != ${gs.targets}`);
      }
    }
    const archiveErrors = validateArchiveContract({ archive: row.archive });
    if (archiveErrors.length > 0) failures.push(`${row.rel}: archive contract: ${archiveErrors.join('; ')}`);
  }

  if (parity.length !== rels.length) failures.push(`parity rows ${parity.length} != list ${rels.length}`);
  for (const row of parity) {
    if (row.contractVersion !== 2) failures.push(`${row.rel}: contractVersion=${row.contractVersion}`);
    if (row.verdict !== 'MATCH') {
      failures.push(`${row.rel}: verdict=${row.verdict} worst=${row.worst ?? '?'}`);
    }
  }

  const verdicts = {};
  for (const row of parity) verdicts[row.verdict ?? 'UNKNOWN'] = (verdicts[row.verdict ?? 'UNKNOWN'] ?? 0) + 1;
  const summary = {
    contractVersion: 2,
    samples: rels.length,
    truthFreecad: freecad,
    verdicts,
    gateSummaryChecked: rows.length,
    archiveContractChecked: rows.filter((r) => r.archive !== undefined && r.archive !== null).length,
    failures,
  };
  writeFileSync(join(out, 'gate-summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
  if (failures.length > 0) {
    console.error(`fcstd-parity-v2 gate FAILED (${failures.length}):`);
    for (const f of failures) console.error(`  - ${f}`);
    process.exit(1);
  }
  console.log(`fcstd-parity-v2 gate PASS: ${JSON.stringify({ samples: rels.length, verdicts, gateSummaryChecked: summary.gateSummaryChecked, archiveContractChecked: summary.archiveContractChecked })}`);
} catch (e) {
  console.error(`fcstd-parity-v2 gate ERROR: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
}