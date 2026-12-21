/**
 * MATCH 反向产物几何一致性驱动：逐件用真实 freecadcmd 打开「原始 FCStd」与「反向产物」，
 * 由 scripts/reverse-bench-parity-fc.py 计算聚合不变量并判定 MATCH/NEAR/MISMATCH。
 *
 * 用法：
 *   node scripts/reverse-bench-parity.mjs [--run out/bench-reverse] [--bench fixtures/bench]
 *     [--out out/bench-reverse-parity.jsonl] [--jobs 4] [--timeout 120] [--only <txt>] [--force]
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, appendFileSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** 找本机 freecadcmd（与 dist/to-fcstd/verify.ts 的 findFreeCadCmd 同口径；不 import verify 避免 faijs 命名空间循环初始化）。 */
function findFreeCadCmd() {
  if (process.env.FREECADCMD && existsSync(process.env.FREECADCMD)) return process.env.FREECADCMD;
  const candidates = [];
  const local = process.env.LOCALAPPDATA;
  if (local) {
    const programs = join(local, 'Programs');
    if (existsSync(programs)) {
      for (const d of readdirSync(programs)) {
        if (/^FreeCAD/i.test(d)) {
          candidates.push(join(programs, d, 'bin', 'freecadcmd.exe'));
          candidates.push(join(programs, d, 'bin', 'FreeCADCmd.exe'));
        }
      }
    }
  }
  for (const root of [process.env.ProgramFiles, process.env['ProgramFiles(x86)']]) {
    if (!root || !existsSync(root)) continue;
    for (const d of readdirSync(root)) {
      if (/^FreeCAD/i.test(d)) {
        candidates.push(join(root, d, 'bin', 'freecadcmd.exe'));
        candidates.push(join(root, d, 'bin', 'FreeCADCmd.exe'));
      }
    }
  }
  return candidates.find((p) => existsSync(p));
}

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');
function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const RUN = resolve(arg('run') ?? join(repoRoot, 'out', 'bench-reverse'));
const BENCH = resolve(arg('bench') ?? join(repoRoot, 'fixtures', 'bench'));
const OUT = resolve(arg('out') ?? join(repoRoot, 'out', 'bench-reverse-parity.jsonl'));
const FREECAD = arg('freecad') ?? findFreeCadCmd() ?? 'C:/Users/zhang/AppData/Local/Programs/FreeCAD 1.1/bin/freecadcmd.exe';
const JUDGE = join(here, 'reverse-bench-parity-fc.py');
const JOBS = Math.max(1, Number(arg('jobs') ?? '4'));
const TIMEOUT_MS = Number(arg('timeout') ?? '120') * 1000;
const FORCE = process.argv.includes('--force');
const ONLY_FILE = arg('only') ? resolve(arg('only')) : undefined;

if (!existsSync(FREECAD)) { console.error(`freecadcmd not found: ${FREECAD}`); process.exit(2); }
const rowsPath = join(RUN, 'rows.jsonl');
if (!existsSync(rowsPath)) { console.error(`rows not found: ${rowsPath}`); process.exit(2); }
const latest = new Map();
for (const line of readFileSync(rowsPath, 'utf8').split('\n')) {
  if (!line.trim()) continue;
  try { const r = JSON.parse(line); latest.set(r.rel, r); } catch { /* skip */ }
}
let rows = [...latest.values()].filter((r) => r.ok);
if (ONLY_FILE) {
  const needles = readFileSync(ONLY_FILE, 'utf8').split('\n').map((s) => s.trim()).filter(Boolean);
  rows = rows.filter((r) => needles.some((n) => r.rel.includes(n)));
}
mkdirSync(dirname(OUT), { recursive: true });
const done = new Set();
if (existsSync(OUT) && !FORCE) {
  for (const line of readFileSync(OUT, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { done.add(JSON.parse(line).rel); } catch { /* skip */ }
  }
}

/** 从 fixture 的 Body.fai.js 取 assembly 终端变量（= 反向产物里的最终输出对象名）。 */
function terminalOf(rel) {
  for (const f of [
    join(BENCH, 'MATCH', rel, 'model', 'Body.fai.js'),
    join(BENCH, 'MATCH', rel, 'model', 'main.fai.js'),
  ]) {
    if (!existsSync(f)) continue;
    const code = readFileSync(f, 'utf8');
    const matches = [...code.matchAll(/^\s*let\s+assembly\s*=\s*([A-Za-z_$][\w$]*)\s*;/gm)];
    if (matches.length > 0) return matches[matches.length - 1][1];
  }
  return undefined;
}

function judgeOne(rel, refPath, candPath, terminal) {
  return new Promise((res) => {
    const child = spawn(FREECAD, [JUDGE], {
      env: {
        ...process.env,
        FAIJS_REV_REF: refPath,
        FAIJS_REV_CAND: candPath,
        ...(terminal ? { FAIJS_REV_CAND_TERMINAL: terminal } : {}),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      res({ ok: false, verdict: 'TIMEOUT', error: `judge timeout after ${TIMEOUT_MS / 1000}s` });
    }, TIMEOUT_MS);
    child.stdout.on('data', (d) => { out += d.toString('utf8'); });
    child.stderr.on('data', (d) => { err += d.toString('utf8'); });
    child.on('error', (e) => { clearTimeout(timer); res({ ok: false, verdict: 'SPAWN-ERROR', error: String(e) }); });
    child.on('close', () => {
      clearTimeout(timer);
      const marker = '__REVPARITY__';
      for (let i = out.length - 1; i >= 0;) {
        const nl = out.lastIndexOf('\n', i);
        const start = nl + 1;
        const line = out.slice(start, i + 1).trimEnd();
        if (line.startsWith(marker)) {
          try { res(JSON.parse(line.slice(marker.length))); return; } catch { /* keep looking */ }
        }
        i = nl - 1;
        if (nl < 0) break;
      }
      res({ ok: false, verdict: 'NO-RECORD', error: `judge produced no record (exit=${child.exitCode}, stderr=${err.slice(-300)})` });
    });
  });
}

let cursor = 0, idx = 0;
const todo = rows.filter((r) => !done.has(r.rel) && r.out && existsSync(r.out));
const missingRef = rows.filter((r) => !existsSync(join(BENCH, `${r.rel}.FCStd`)));
if (missingRef.length > 0) console.error(`missing original FCStd for ${missingRef.length}: ${missingRef.slice(0, 5).map((r) => r.rel).join(', ')}`);
const counts = {};
async function loop() {
  while (cursor < todo.length) {
    const r = todo[cursor++];
    const refPath = join(BENCH, `${r.rel}.FCStd`);
    const rec = await judgeOne(r.rel, refPath, r.out, terminalOf(r.rel));
    appendFileSync(OUT, `${JSON.stringify({ rel: r.rel, ...rec })}\n`);
    const v = String(rec.verdict ?? (rec.ok ? 'UNKNOWN' : 'ERROR'));
    counts[v] = (counts[v] ?? 0) + 1;
    idx++;
    if (idx % 10 === 0 || idx === todo.length) console.log(`[${idx}/${todo.length}] ${JSON.stringify(counts)}`);
  }
}
await Promise.all(Array.from({ length: JOBS }, () => loop()));

const final = new Map();
for (const line of readFileSync(OUT, 'utf8').split('\n')) {
  if (!line.trim()) continue;
  try { const r = JSON.parse(line); final.set(r.rel, r); } catch { /* skip */ }
}
const recs = rows.map((r) => final.get(r.rel)).filter(Boolean);
const verdicts = {};
for (const r of recs) { const v = r.verdict ?? 'ERROR'; verdicts[v] = (verdicts[v] ?? 0) + 1; }
const summary = {
  run: RUN,
  bench: BENCH,
  freecad: FREECAD,
  total: rows.length,
  judged: recs.length,
  verdicts,
  nonMatch: recs.filter((r) => r.verdict !== 'MATCH').map((r) => ({
    rel: r.rel, verdict: r.verdict, ok: r.ok, worst: r.worst, solids_equal: r.solids_equal, delta: r.delta,
    error: r.error, candProblems: r.candDiag?.problems?.slice(0, 5),
  })),
  candProblemCount: recs.filter((r) => (r.candDiag?.problems?.length ?? 0) > 0).length,
};
writeFileSync(OUT.replace(/\.jsonl$/i, '-summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
console.log(JSON.stringify({ total: summary.total, judged: summary.judged, verdicts, candProblemCount: summary.candProblemCount }, null, 2));
console.log(JSON.stringify(summary.nonMatch.slice(0, 20), null, 2));