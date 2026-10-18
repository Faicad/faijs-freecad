#!/usr/bin/env node
/**
 * N-7 full-corpus re-sweep driver.
 *
 * Re-runs the ENTIRE 3548-product universe (identical set to the r6 rescan,
 * reconstructed in `out/n7-full-rels.txt`) against the CURRENT working tree,
 * producing one JSON shard per 400 products under `out/n7-rescan-sNN.json`.
 *
 * Design mirrors the project rule ("one background task; no orphan node/occt
 * processes between batches"):
 *   - The driver is a SINGLE process that sequences shards sequentially.
 *   - Each shard is ONE `rebased-sweep.ts` invocation, which itself spawns a
 *     hardened child per product (fresh OCCT wasm heap + 120s kill point).
 *   - At most driver + 1 sweep + 1 worker coexist → no accumulation.
 *
 * Resume: a shard whose report file already exists as a non-empty JSON array
 * is skipped, so re-launching the driver after a crash continues from the
 * next shard (rebased-sweep writes its report only on clean exit, so a killed
 * shard leaves no partial report to be mistaken for complete).
 *
 * Usage (background):
 *   node scripts/n7-run.mjs
 *
 * Outputs:
 *   out/n7-rescan-s00.json .. out/n7-rescan-sNN.json  (per-shard rows)
 *   out/n7-driver.log                                  (durable shard-boundary record)
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, appendFileSync, writeFileSync, openSync, closeSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..');
const FULL_LIST = join(repoRoot, 'out', 'n7-full-rels.txt');
const CHUNK = 400;
const TSX = join(repoRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const SWEEP = join(here, 'rebased-sweep.ts');
const STEPS_BASE = 'D:/Faicad/fcstd-port/out/n7-steps';
const OUT_BASE = join(repoRoot, 'out');
const DRIVER_LOG = join(OUT_BASE, 'n7-driver.log');

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  console.log(line);
  try { appendFileSync(DRIVER_LOG, line + '\n'); } catch { /* ignore */ }
}

const total = readFileSync(FULL_LIST, 'utf8').trim().split('\n').filter(Boolean).length;
const shards = Math.ceil(total / CHUNK);
log(`N-7 driver start: ${total} products, ${shards} shards of ${CHUNK} (list=${FULL_LIST})`);

function runShard(idx) {
  return new Promise((resolve) => {
    const report = join(OUT_BASE, `n7-rescan-s${idx}.json`);
    const stepsDir = join(STEPS_BASE, `s${idx}`);
    const shardLog = join(OUT_BASE, `n7-sweep-s${idx}.log`);
    const skip = idx * CHUNK;
    // Open a synchronous fd for the child's stdout/stderr — passing a file
    // path string to spawn throws (path strings are fork-only); a real fd is
    // accepted and shared for both streams.
    const fd = openSync(shardLog, 'w');
    const child = spawn(process.execPath, [
      TSX, SWEEP,
      '--only', FULL_LIST,
      '--skip', String(skip),
      '--limit', String(CHUNK),
      '--report', report,
      '--out', stepsDir,
    ], { stdio: ['ignore', fd, fd] });
    const done = (code) => {
      try { closeSync(fd); } catch { /* ignore */ }
      log(`shard ${idx} (skip=${skip} limit=${CHUNK}) exited code=${code} -> ${report} (detail: ${shardLog})`);
      resolve(code);
    };
    child.on('close', done);
    child.on('error', (e) => {
      try { closeSync(fd); } catch { /* ignore */ }
      log(`shard ${idx} spawn error: ${String(e)}`);
      resolve(-1);
    });
  });
}

let completed = 0;
for (let i = 0; i < shards; i++) {
  const report = join(OUT_BASE, `n7-rescan-s${i}.json`);
  if (existsSync(report)) {
    try {
      const a = JSON.parse(readFileSync(report, 'utf8'));
      if (Array.isArray(a) && a.length > 0) {
        log(`shard ${i}: report exists (${a.length} rows) — SKIP (resume)`);
        completed++;
        continue;
      }
    } catch { /* not valid JSON → re-run */ }
  }
  const code = await runShard(i);
  if (code !== 0) {
    log(`shard ${i} FAILED (code=${code}) — driver stopping; resume by re-launching this script`);
    process.exit(1);
  }
  completed++;
}
log(`=== N-7 driver DONE: ${completed}/${shards} shards written to out/n7-rescan-s*.json ===`);
// Emit a tiny sentinel so a watcher can confirm completion without parsing logs.
writeFileSync(join(OUT_BASE, 'n7-driver-done.json'), JSON.stringify({ done: true, shards, completed, at: new Date().toISOString() }));
