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
// GOTCHA：本机 FreeCAD 1.1 装在 AppData\Local\Programs（非 C:\Program Files）；
// 支持 --freecad 覆盖，并在两处候选路径间自动选择。
const FREECAD = arg('--freecad')
  ?? ([
    'C:/Users/zhang/AppData/Local/Programs/FreeCAD 1.1/bin/freecadcmd.exe',
    'C:/Program Files/FreeCAD 1.1/bin/freecadcmd.exe',
  ].find(existsSync) ?? 'C:/Users/zhang/AppData/Local/Programs/FreeCAD 1.1/bin/freecadcmd.exe');
// GOTCHA：`here` 是 TS 文件自身路径，不是目录；必须从 repoRoot 拼。
const JUDGE = join(repoRoot, 'scripts', 'parity-judge-fc.py');
// 第二读数通道（occt-wasm `cad.import_step`）：Part.read 对 B 样条面做重构，会把
// 真实 MATCH 判成 NEAR/MISMATCH（见 docs/analysis/2026-12-22-library-nearest-reader-recheck.md
// 与 2026-12-22-qq-post-s7-followup-plan.md §2）。仅当第二通道给出**严格更优**判定
// 时采信，避免把 reader 差异更大的件误放行。--occt-recheck=0 可关闭。
const OCCT_JUDGE = join(repoRoot, 'scripts', '_judge-occt.mjs');
const OCCT_RECHECK = arg('--occt-recheck') !== '0';
const OCCT_TIMEOUT_MS = Number(arg('--occt-timeout') ?? '180') * 1000;
const VERDICT_RANK: Record<string, number> = { MATCH: 0, NEAR: 1, MISMATCH: 2 };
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

function recheckOcct(truthStep: string, candStep: string, channel?: string): Promise<Record<string, unknown> | null> {
  return new Promise((res) => {
    const child = spawn(process.execPath, [OCCT_JUDGE, truthStep, candStep, channel ?? 'solid'], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      res(null);
    }, OCCT_TIMEOUT_MS);
    child.stdout.on('data', (d: Buffer) => { out += d.toString('utf8'); });
    child.stderr.on('data', (d: Buffer) => { err += d.toString('utf8'); });
    child.on('error', () => { clearTimeout(timer); res(null); });
    child.on('close', () => {
      clearTimeout(timer);
      const marker = '__OCCTJ__';
      for (let i = out.length - 1; i >= 0;) {
        const nl = out.lastIndexOf('\n', i);
        const line = out.slice(nl + 1, i + 1).trimEnd();
        if (line.startsWith(marker)) {
          try { res(JSON.parse(line.slice(marker.length))); return; } catch { /* 继续往前找 */ }
        }
        i = nl - 1;
        if (nl < 0) break;
      }
      console.error(`occt recheck produced no __OCCTJ__ (${err.slice(-200)})`);
      res(null);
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
    let rec = await judgeOne(p.truthStep, p.candStep, p.channel);
    // 双通道复核：FreeCAD `Part.read` 判 MISMATCH/NEAR 时以 occt-wasm 忠实通道复核；
    // 只有严格更优且 solids（surface 通道另加全拓扑计数）相等才采信，并保留原判据供审计。
    if (OCCT_RECHECK && rec.ok && p.channel !== 'empty'
        && (rec.verdict === 'MISMATCH' || rec.verdict === 'NEAR')) {
      // 通道以主判据实际选择的为准（truth.jsonl 可能无 kind，由 parity-judge-fc.py auto 推断）
      const oc = await recheckOcct(p.truthStep, p.candStep, String(rec.channel ?? p.channel ?? 'solid'));
      if (oc?.ok && (oc.verdict === 'MATCH' || oc.verdict === 'NEAR')
          && (VERDICT_RANK[String(oc.verdict)] ?? 9) < (VERDICT_RANK[String(rec.verdict)] ?? 9)) {
        rec = {
          ...oc,
          reader: 'occt-wasm',
          fcVerdict: rec.verdict,
          fcWorst: rec.worst,
          fcDelta: rec.delta,
          fcCountsEqual: rec.counts_equal,
        };
      }
    }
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
