#!/usr/bin/env node
/**
 * P5-2 (N7) nightly/manual full-corpus fcstd-parity-v2 runner.
 *
 * Separate from the PR key-regression gate (`scripts/fcstd-parity-gate.mjs`)
 * and from the historical P0-3 ledger (`out/p0-3/`, never overwritten here).
 * Runs FreeCAD truth oracle -> fcstd->faijs conversion + candidate roots ->
 * v2 same-kernel judge over a list (default: every top-level `*.FCStd` under
 * corpus buckets), then writes `parity-v2.jsonl` + `parity-v2-summary.json`
 * and a text metrics report. Exits non-zero if any sample is not MATCH (except
 * SOURCE-GAP), if a gate ledger/archive contract invariant fails, or if any
 * `gate_false_pass` candidate (certified > 0 yet non-MATCH) exists.
 *
 * FreeCAD is installed only as test infrastructure in CI; the release
 * converter itself has no FreeCAD dependency.
 *
 * Usage:
 *   node scripts/fcstd-parity-full.mjs [--corpus fixtures]
 *     [--list <relList.txt>] [--out out/fcstd-parity-v2-full]
 *     [--freecad <freecadcmd>] [--jobs 2] [--timeout 300]
 *     [--generate-list-only] [--summarize-only]
 *
 * `--summarize-only` re-aggregates `parity-v2.jsonl` / `run/rows.jsonl`
 * already present under `--out` without touching the run outputs.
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
const explicitList = process.argv.includes('--list') ? resolve(repoRoot, arg('--list')) : null;
const out = resolve(repoRoot, arg('--out', 'out/fcstd-parity-v2-full'));
const freecad = arg('--freecad', process.env.FREECADCMD ?? 'C:/Program Files/FreeCAD 1.1/bin/freecadcmd.exe');
const jobs = String(arg('--jobs', '2'));
const timeout = String(arg('--timeout', '300'));
const generateListOnly = process.argv.includes('--generate-list-only');

function defaultRels() {
  const rels = [];
  for (const bucket of readdirSync(corpus, { withFileTypes: true })) {
    if (!bucket.isDirectory()) continue;
    // Only top-level FCStd in each corpus bucket; archive dirs (MATCH/NEAR/...) are directories, skipped.
    const dir = join(corpus, bucket.name);
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      if (ent.isFile() && ent.name.toLowerCase().endsWith('.fcstd')) {
        rels.push(`${bucket.name}/${ent.name}`);
      }
    }
  }
  return rels.sort();
}

const summarizeOnly = process.argv.includes('--summarize-only');
const list = join(out, 'input-list.txt');
let rels;
if (summarizeOnly) {
  if (!existsSync(list)) {
    console.error(`parity v2 list missing: ${list}`);
    process.exit(2);
  }
  rels = readFileSync(list, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
} else if (explicitList) {
  if (!existsSync(explicitList)) {
    console.error(`parity v2 list missing: ${explicitList}`);
    process.exit(2);
  }
  rels = readFileSync(explicitList, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
} else {
  rels = defaultRels();
}
if (rels.length === 0) {
  console.error(`parity v2 full list is empty (corpus=${corpus})`);
  process.exit(2);
}
if (!generateListOnly && !summarizeOnly) {
  for (const rel of rels) {
    if (!existsSync(join(corpus, rel))) {
      console.error(`sample missing in corpus: ${rel}`);
      process.exit(2);
    }
  }
  if (!existsSync(freecad)) {
    console.error(`freecadcmd not found: ${freecad}`);
    process.exit(2);
  }
}

if (!summarizeOnly) {
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  writeFileSync(list, `${rels.join('\n')}\n`);
}
if (generateListOnly) {
  console.log(`parity-v2 full list generated: ${rels.length} samples -> ${list}`);
  process.exit(0);
}

const tsx = join(repoRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const truthDir = join(out, 'truth');
const runDir = join(out, 'run');
const parityPath = join(out, 'parity-v2.jsonl');

function run(script, args, extraEnv = {}) {
  const r = spawnSync(process.execPath, [tsx, join(repoRoot, 'scripts', script), ...args], {
    cwd: repoRoot,
    env: { ...process.env, ...extraEnv },
    encoding: 'utf8',
    timeout: 6 * 3600 * 1000,
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  if (r.stdout) process.stdout.write(r.stdout);
  if (r.status !== 0) {
    throw new Error(`${script} failed (exit ${r.status})`);
  }
}

const readJsonl = (p) => readFileSync(p, 'utf8').split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l));

try {
  if (!summarizeOnly) {
    console.log(`[parity-v2-full] ${rels.length} samples; truth oracle ${freecad}`);
    run('p1-truth-pipeline.ts', [
      '--contract', '2', '--only', list, '--corpus', corpus,
      '--out', truthDir, '--freecad', freecad, '--jobs', jobs, '--timeout', timeout,
    ]);
    console.log('[parity-v2-full] convert + candidate root BREP');
    run('p1-parity-run.ts', [
      '--only', list, '--corpus', corpus,
      '--out', runDir, '--jobs', jobs, '--timeout', timeout,
    ], { FAIJS_PARITY_SKIP_STEP: '1' });
    console.log('[parity-v2-full] v2 judge');
    run('p1-parity-judge.ts', [
      '--contract', '2', '--run', runDir, '--truth', truthDir,
      '--out', parityPath, '--jobs', jobs, '--freecad', freecad,
    ]);
  }

  const rowsPath = join(runDir, 'rows.jsonl');
  const rows = existsSync(rowsPath) ? readJsonl(rowsPath) : [];
  const parity = existsSync(parityPath) ? readJsonl(parityPath) : [];
  const byRel = new Map(parity.map((r) => [r.rel, r]));
  const blockers = [];
  const counts = { converted: 0, ran: 0, notConverted: 0, timeouts: 0, notRun: 0 };
  let gateSummaryChecked = 0;
  let archiveContractChecked = 0;
  const ledgerViolations = [];
  const archiveViolations = [];
  const gateFalsePass = [];
  const verdicts = {};
  for (const row of rows) {
    if (row.converted) counts.converted++;
    if (row.ran) counts.ran++;
    if (!row.converted) {
      counts.notConverted++;
      if (String(row.convertError ?? '').includes('TIMEOUT')) counts.timeouts++;
    } else if (!row.ran) counts.notRun++;
    const gs = row.gateSummary;
    if (gs) {
      gateSummaryChecked++;
      if (gs.unproven !== 0) ledgerViolations.push(`${row.rel}: gateSummary.unproven=${gs.unproven}`);
      if (gs.certified + gs.fallback + gs.internal !== gs.targets) {
        ledgerViolations.push(`${row.rel}: gateSummary buckets ${gs.certified}+${gs.fallback}+${gs.internal} != ${gs.targets}`);
      }
    } else if (row.converted) {
      ledgerViolations.push(`${row.rel}: missing gateSummary`);
    }
    if (row.converted) {
      // Non-converted rows (e.g. TIMEOUT) never produce a mapping/archive.
      const archiveErrors = validateArchiveContract({ archive: row.archive });
      if (archiveErrors.length > 0) archiveViolations.push(`${row.rel}: ${archiveErrors.join('; ')}`);
      else archiveContractChecked++;
    }
  }
  for (const p of parity) {
    const v = String(p.verdict ?? 'UNKNOWN');
    verdicts[v] = (verdicts[v] ?? 0) + 1;
    if (v !== 'MATCH' && v !== 'SOURCE-GAP') blockers.push(`${p.rel}: verdict=${v} worst=${p.worst ?? '?'}`);
    if (v !== 'MATCH') {
      const row = rows.find((r) => r.rel === p.rel);
      if (row?.gateSummary && row.gateSummary.certified > 0) {
        gateFalsePass.push(`${p.rel}: certified=${row.gateSummary.certified} verdict=${v}`);
      }
    }
  }
  for (const rel of rels) {
    if (!byRel.has(rel)) blockers.push(`${rel}: missing parity row`);
  }
  for (const r of rows) {
    if (r.converted && r.ran && !byRel.has(r.rel)) blockers.push(`${r.rel}: converted/ran but no parity row`);
  }
  const summary = {
    contractVersion: 2,
    samples: rels.length,
    truthFreecad: freecad,
    counts,
    verdicts,
    gateSummaryChecked,
    archiveContractChecked,
    ledgerViolations,
    archiveViolations,
    gateFalsePass,
    blockers,
  };
  writeFileSync(join(out, 'parity-v2-summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
  const report = [
    '# fcstd parity v2 full summary',
    '',
    `- samples: ${rels.length}`,
    `- truth FreeCAD: ${freecad}`,
    `- converted/ran: ${counts.converted}/${counts.ran}; NOT-CONVERTED ${counts.notConverted} (TIMEOUT ${counts.timeouts}); NOT-RUN ${counts.notRun}`,
    `- verdicts: ${JSON.stringify(verdicts)}`,
    `- gateSummary checked: ${gateSummaryChecked}; ledger violations: ${ledgerViolations.length}`,
    `- archive contract checked: ${archiveContractChecked}; violations: ${archiveViolations.length}`,
    `- gate_false_pass candidates: ${gateFalsePass.length}`,
    `- blockers: ${blockers.length}`,
    '',
    '## verdict blockers',
    ...blockers.map((b) => `- ${b}`),
    '',
    '## gate_false_pass candidates',
    ...gateFalsePass.map((b) => `- ${b}`),
    '',
    '## ledger violations',
    ...ledgerViolations.map((b) => `- ${b}`),
    '',
    '## archive violations',
    ...archiveViolations.map((b) => `- ${b}`),
    '',
  ].join('\n');
  writeFileSync(join(out, 'parity-v2-report.md'), `${report}\n`);
  if (ledgerViolations.length > 0 || archiveViolations.length > 0 || gateFalsePass.length > 0 || blockers.length > 0) {
    console.error(`fcstd-parity-v2 full FAILED: blockers=${blockers.length} gate_false_pass=${gateFalsePass.length} ledger=${ledgerViolations.length} archive=${archiveViolations.length}`);
    process.exit(1);
  }
  console.log(`fcstd-parity-v2 full PASS: ${JSON.stringify({ samples: rels.length, verdicts, gateSummaryChecked, archiveContractChecked })}`);
} catch (e) {
  console.error(`fcstd-parity-v2 full ERROR: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
}