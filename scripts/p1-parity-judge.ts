/**
 * P1 parity 判定驱动：truth STEP（FreeCAD 真值）vs 候选 STEP（本仓产物）。
 *
 * 判据在 FreeCAD 侧执行（scripts/parity-judge-fc.py，同一 OCCT 内核算两边
 * 不变量），本驱动只配对、派活、汇总。1e-5 相对容差（方案 §8）。
 *
 * 配对来源：
 *   - truth：out/truth/truth.jsonl（p1-truth-pipeline 产出）
 *   - 候选：out/parity-steps/rows.jsonl + 同目录 `<stem>.step`（p1-parity-run 产出）
 *
 * 用法：
 *   node node_modules/tsx/dist/cli.mjs scripts/p1-parity-judge.ts \
 *     [--truth <dir>] [--run <dir>] [--out <json>] [--jobs N] [--limit N]
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// GOTCHA：fileURLToPath 得到的是 TS 文件自身路径；repoRoot 必须先 dirname 再 ..
const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');

function arg(name: string): string | undefined {
  const key = name.startsWith('--') ? name : `--${name}`;
  const i = process.argv.indexOf(key);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const TRUTH = resolve(arg('--truth') ?? join(repoRoot, 'out', 'truth'));
const RUN = resolve(arg('--run') ?? join(repoRoot, 'out', 'parity-steps'));
const OUT = resolve(arg('--out') ?? join(repoRoot, 'out', 'parity-results.jsonl'));
const FREECAD = arg('--freecad') ?? 'C:/Program Files/FreeCAD 1.1/bin/freecadcmd.exe';
// GOTCHA：`here` 是 TS 文件自身路径，不是目录；必须从 repoRoot 拼。
const JUDGE = join(repoRoot, 'scripts', 'parity-judge-fc.py');
const JOBS = Math.max(1, Number(arg('--jobs') ?? '4'));
const TIMEOUT_MS = Number(arg('--timeout') ?? '120') * 1000;
const LIMIT = arg('--limit') ? Number(arg('--limit')) : Infinity;

const truthMap = new Map<string, { ok: boolean; step?: string; error?: string; kind?: string }>();
{
  const p = join(TRUTH, 'truth.jsonl');
  if (!existsSync(p)) { console.error(`truth jsonl not found: ${p}`); process.exit(2); }
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line) as { file: string; ok: boolean; step?: string | null; error?: string; kind?: string };
      truthMap.set(r.file, { ok: r.ok, step: r.step ?? undefined, error: r.error, kind: r.kind });
    } catch { /* 半行丢弃 */ }
  }
}

interface RunRow {
  // bench-sweep 的行用 `file`（语料 basename）；p1-parity-run 用 `rel`。
  // 两者都指向 truth.jsonl 的 `file` 键，所以取 `rel ?? file`。
  rel?: string;
  file?: string;
  stem: string;
  converted: boolean;
  ran: boolean;
  convertError?: string;
  runError?: string;
}
const runRows: RunRow[] = [];
{
  const p = join(RUN, 'rows.jsonl');
  if (!existsSync(p)) { console.error(`run rows not found: ${p}`); process.exit(2); }
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { runRows.push(JSON.parse(line) as RunRow); } catch { /* 半行丢弃 */ }
  }
}

mkdirSync(resolve(OUT, '..'), { recursive: true });
const done = new Set<string>();
if (existsSync(OUT)) {
  for (const line of readFileSync(OUT, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { done.add((JSON.parse(line) as { rel?: string }).rel ?? ''); } catch { /* 半行丢弃 */ }
  }
}

function judgeOne(truthStep: string, candStep: string, channel?: string): Promise<Record<string, unknown>> {
  return new Promise((res) => {
    const child = spawn(FREECAD, [JUDGE], {
      // plan §2.6：按 truth 记录的 kind（solid/surface/sketch2d/annotation/empty）选通道；
      // 缺省 auto 由判定器按 STEP 的 solid 计数决定（双方无 solid 且非空 ⇒ surface）。
      env: {
        ...process.env,
        FAIJS_TRUTH_STEP: truthStep,
        FAIJS_CAND_STEP: candStep,
        ...(channel ? { FAIJS_CHANNEL: channel } : {}),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      res({ ok: false, verdict: 'TIMEOUT', error: `judge timeout after ${TIMEOUT_MS / 1000}s` });
    }, TIMEOUT_MS);
    child.stdout.on('data', (d: Buffer) => { out += d.toString('utf8'); });
    child.stderr.on('data', (d: Buffer) => { err += d.toString('utf8'); });
    child.on('error', (e) => {
      clearTimeout(timer);
      res({ ok: false, verdict: 'SPAWN-ERROR', error: String(e) });
    });
    child.on('close', () => {
      clearTimeout(timer);
      // GOTCHA：标记行后面还有 FreeCAD 横幅，必须按行解析，不能 slice 到末尾。
      const marker = '__PARITY__';
      for (let i = out.length - 1; i >= 0;) {
        const nl = out.lastIndexOf('\n', i);
        const lineStart = nl + 1;
        const line = out.slice(lineStart, i + 1).trimEnd();
        if (line.startsWith(marker)) {
          try { res(JSON.parse(line.slice(marker.length))); return; } catch { /* 继续往前找 */ }
        }
        i = nl - 1;
        if (nl < 0) break;
      }
      res({
        ok: false,
        verdict: 'NO-RECORD',
        error: `judge produced no __PARITY__ record (exit=${child.exitCode}, stderr tail: ${err.slice(-300)})`,
      });
    });
  });
}

const pairs: { rel: string; truthStep: string; candStep: string; channel?: string }[] = [];
let nNoTruth = 0, nNoRun = 0, nNoStep = 0;
for (const row of runRows.slice(0, LIMIT === Infinity ? undefined : LIMIT)) {
  const rel = row.rel ?? row.file;
  if (!rel) continue;
  const t = truthMap.get(rel);
  if (!t?.ok || !t.step) { nNoTruth++; continue; }
  if (!row.ran || !row.steps?.length) { nNoRun++; continue; }
  // p1-parity-run 把 STEP 平铺在 RUN 根下；bench-sweep 放在 RUN/steps/ 子目录。
  // 两种布局都认，缺失才计入 nNoStep。
  const candRel = row.steps[0]!;
  const cand = [join(RUN, candRel), join(RUN, 'steps', candRel)]
    .find((p) => existsSync(p));
  if (!cand) { nNoStep++; continue; }
  pairs.push({ rel, truthStep: join(TRUTH, 'steps', t.step), candStep: cand, channel: t.kind });
}

console.log(`pairs=${pairs.length} 无真值=${nNoTruth} 未跑通=${nNoRun} 缺产物=${nNoStep}`);

let cursor = 0;
const counts: Record<string, number> = {};
async function workerLoop(): Promise<void> {
  while (cursor < pairs.length) {
    const p = pairs[cursor++];
    if (done.has(p.rel)) continue;
    const rec = await judgeOne(p.truthStep, p.candStep, p.channel);
    appendFileSync(OUT, `${JSON.stringify({ rel: p.rel, ...rec })}\n`);
    const v = String(rec.verdict ?? 'UNKNOWN');
    counts[v] = (counts[v] ?? 0) + 1;
  }
}
await Promise.all(Array.from({ length: JOBS }, () => workerLoop()));

const summary = {
  pairs: pairs.length,
  noTruth: nNoTruth,
  noRun: nNoRun,
  noCandidateStep: nNoStep,
  verdicts: counts,
};
writeFileSync(join(resolve(OUT, '..'), 'parity-summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
console.log(`parity-judge: ${JSON.stringify(summary)}`);
