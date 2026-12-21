/**
 * MATCH 反向转换批量驱动：fixtures/bench/MATCH 全部产品 → out/bench-reverse。
 *
 * 用法：
 *   node scripts/reverse-bench-sweep.mjs [--dir fixtures/bench/MATCH] [--out out/bench-reverse]
 *     [--jobs 4] [--only <txt>] [--limit N] [--timeout 600]
 *
 * 每件独立子进程（reverse-bench-worker.mjs），写 rows.jsonl / summary.json。
 * 结果可 resume（rows.jsonl 里已有的 rel 默认跳过；--force 重跑）。
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');
function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const DIR = resolve(arg('dir') ?? join(repoRoot, 'fixtures', 'bench', 'MATCH'));
const OUT = resolve(arg('out') ?? join(repoRoot, 'out', 'bench-reverse'));
const JOBS = Math.max(1, Number(arg('jobs') ?? '4'));
const TIMEOUT_MS = Number(arg('timeout') ?? '600') * 1000;
const LIMIT = arg('limit') ? Number(arg('limit')) : Infinity;
const FORCE = process.argv.includes('--force');
const ONLY_FILE = arg('only') ? resolve(arg('only')) : undefined;

if (!existsSync(DIR)) { console.error(`MATCH dir not found: ${DIR}`); process.exit(2); }
const dirs = readdirSync(DIR, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
let targets = dirs;
if (ONLY_FILE) {
  const needles = readFileSync(ONLY_FILE, 'utf8').split('\n').map((s) => s.trim()).filter(Boolean);
  targets = targets.filter((d) => needles.some((n) => d.includes(n)));
}
targets = targets.slice(0, LIMIT === Infinity ? undefined : LIMIT);
mkdirSync(OUT, { recursive: true });
const ROWS = join(OUT, 'rows.jsonl');
const done = new Set();
if (existsSync(ROWS) && !FORCE) {
  for (const line of readFileSync(ROWS, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { done.add(JSON.parse(line).rel); } catch { /* 半行丢弃 */ }
  }
}

function runOne(rel) {
  return new Promise((res) => {
    const child = spawn(process.execPath, [join(here, 'reverse-bench-worker.mjs'), join(DIR, rel), OUT], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      res({ rel, ok: false, error: `TIMEOUT after ${TIMEOUT_MS / 1000}s` });
    }, TIMEOUT_MS);
    child.stdout.on('data', (d) => { out += d.toString('utf8'); });
    child.stderr.on('data', (d) => { err += d.toString('utf8'); });
    child.on('close', (code) => {
      clearTimeout(timer);
      const marker = '__REV_ROW__';
      const at = out.lastIndexOf(marker);
      if (at >= 0) {
        try { res(JSON.parse(out.slice(at + marker.length).split(/\r?\n/)[0])); return; } catch { /* fallthrough */ }
      }
      res({ rel, ok: false, error: `worker exited ${code}; no row; stderr=${err.slice(-400)}` });
    });
  });
}

let cursor = 0, idx = 0, okCount = 0, failCount = 0, skip = 0;
const t0 = Date.now();
const todo = targets.filter((r) => !done.has(r));
skip = targets.length - todo.length;
async function loop() {
  while (cursor < todo.length) {
    const rel = todo[cursor++];
    const row = await runOne(rel);
    appendFileSync(ROWS, `${JSON.stringify(row)}\n`);
    idx++;
    if (row.ok) okCount++; else failCount++;
    if (idx % 10 === 0 || idx === todo.length) {
      console.log(`[${idx}/${todo.length}] ok=${okCount} fail=${failCount} (${((Date.now() - t0) / 1000 / idx).toFixed(1)}s/件)`);
    }
  }
}
await Promise.all(Array.from({ length: JOBS }, () => loop()));

// 汇总以 rows.jsonl 最新一行为准。
const latest = new Map();
for (const line of readFileSync(ROWS, 'utf8').split('\n')) {
  if (!line.trim()) continue;
  try { const r = JSON.parse(line); latest.set(r.rel, r); } catch { /* skip */ }
}
const rows = targets.map((r) => latest.get(r)).filter(Boolean);
const gapReasons = {};
for (const r of rows) for (const g of r.gaps ?? []) gapReasons[g.reason] = (gapReasons[g.reason] ?? 0) + 1;
const summary = {
  dir: DIR,
  total: targets.length,
  resumedSkip: skip,
  ok: rows.filter((r) => r.ok).length,
  failed: rows.filter((r) => !r.ok).length,
  gapReasons,
  failures: rows.filter((r) => !r.ok).map((r) => ({ rel: r.rel, error: r.error, gaps: r.gaps })),
  elapsedSec: Math.round((Date.now() - t0) / 1000),
};
writeFileSync(join(OUT, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
console.log(`reverse-bench-sweep: ok=${summary.ok} failed=${summary.failed} / ${summary.total}`);
console.log(JSON.stringify({ gapReasons, failures: summary.failures.slice(0, 10) }, null, 2));