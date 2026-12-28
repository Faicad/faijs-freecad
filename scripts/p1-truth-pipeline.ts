/**
 * P1 parity 真值管线驱动（方案 §8：truth 生成）。
 *
 * 用本机 FreeCAD 1.1 的 `freecadcmd.exe` 逐件打开语料 .FCStd，产出：
 *   - `truth.jsonl`：每件一条记录（根对象判定、体积/面积/bbox/质心/solid 数、
 *     STEP 导出状态），resume 友好；
 *   - `steps/<seq>-<hash>.step`：根形状复合体 STEP（parity 复核的裁判几何）；
 *   - `summary.json`：ok / 失败 / 超时计数。
 *
 * 为什么不是直接读内嵌 `.brp`：FreeCAD 打开后 `Shape` 即显示口径最终几何
 * （见长期记忆里的帧口径结论）；且不需要第二套 OCP 解释器。
 *
 * 子进程纪律（与 purity-census.mjs 一致）：每件一个独立进程 + 硬超时
 * SIGKILL；超时/崩溃落成 `ok:false` 记录，绝不重试、绝不静默丢行。
 *
 * 用法：
 *   node node_modules/tsx/dist/cli.mjs scripts/p1-truth-pipeline.ts \
 *     [--only <relList.txt>] [--corpus <dir>] [--out <dir>] [--limit N] \
 *     [--timeout <sec>] [--freecad <path>]
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..');

function arg(name: string): string | undefined {
  // 容忍 `--x` / `x` 两种写法（早期调用误传 `--only`，拼成 `----only` 静默失效）。
  const key = name.startsWith('--') ? name : `--${name}`;
  const i = process.argv.indexOf(key);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const ONLY = resolve(arg('--only') ?? join(repoRoot, 'out', 'p1-stratified-sample.txt'));
const CORPUS = resolve(
  arg('--corpus')
  ?? process.env.FAIJS_FCSTD_CORPUS
  ?? (existsSync('C:/git/F-CAD/FreeCAD-library') ? 'C:/git/F-CAD/FreeCAD-library' : join(repoRoot, '..', 'FreeCAD-library')),
);
const OUT = resolve(arg('--out') ?? join(repoRoot, 'out', 'truth'));
const CONTRACT_RAW = arg('--contract') ?? '2';
// Accept both `2` and `v2` (the plan's usage examples pass `--contract v2`;
// judge already normalizes these — without this, v2 silently skipped the
// root-BREP env and produced truth rows with `brp:null`).
const CONTRACT = CONTRACT_RAW === 'v1' ? '1' : CONTRACT_RAW === 'v2' ? '2' : CONTRACT_RAW;
const RECOUNT_ONLY = process.argv.includes('--recount-only');
const FREECAD = arg('--freecad') ?? 'C:/Program Files/FreeCAD 1.1/bin/freecadcmd.exe';
const WORKER = join(here, 'fcstd-truth-worker.py');
const TIMEOUT_MS = Number(arg('--timeout') ?? '120') * 1000;
const LIMIT = arg('--limit') ? Number(arg('--limit')) : Infinity;

if (!RECOUNT_ONLY && !existsSync(FREECAD)) {
  console.error(`freecadcmd not found: ${FREECAD}（--freecad 指定路径）`);
  process.exit(2);
}
if (!existsSync(ONLY)) {
  console.error(`sample list not found: ${ONLY}`);
  process.exit(2);
}

const rels = readFileSync(ONLY, 'utf8')
  .split(/\r?\n/)
  .map((l) => l.trim())
  .filter((l) => l && !l.startsWith('#'))
  .slice(0, LIMIT === Infinity ? undefined : LIMIT);

mkdirSync(OUT, { recursive: true });
mkdirSync(join(OUT, 'steps'), { recursive: true });
mkdirSync(join(OUT, 'roots'), { recursive: true });

console.log(`truth pipeline: corpus=${CORPUS} only=${ONLY} (${rels.length} files) out=${OUT} contract=${CONTRACT} timeout=${TIMEOUT_MS / 1000}s`);

const JSONL = join(OUT, 'truth.jsonl');
const done = new Set<string>();
if (existsSync(JSONL)) {
  for (const line of readFileSync(JSONL, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line) as { file?: string; contractVersion?: number; roots?: unknown };
      // v2 默认：旧 v1 行（无 contractVersion/roots manifest）不能当成已经完成，
      // 否则重跑只会跳过、永远拿不到逐根 BREP。v1 历史复现才接受旧行。
      if (CONTRACT === '2' && r.contractVersion !== 2) continue;
      if (r.file) done.add(r.file);
    } catch { /* 半行丢弃 */ }
  }
}

interface RootManifestRec {
  name: string;
  type: string;
  sourceShapeMember?: string | null;
  shapeSha256?: string | null;
  placement?: number[] | null;
  channel?: string;
  composite?: unknown;
  inv?: Record<string, unknown>;
  brp?: string | null;
  brpOk?: boolean | null;
  brpError?: string;
}

interface Rec {
  ok: boolean;
  contractVersion?: number;
  freecadVersion?: string;
  rootPolicy?: string;
  diagnostic?: boolean;
  sourceSha256?: string | null;
  /** plan §2.6: 产物类别（solid/surface/sketch2d/annotation/empty），parity 按它选通道 */
  kind?: 'solid' | 'surface' | 'sketch2d' | 'annotation' | 'empty';
  members?: number;
  volume?: number | null;
  area?: number;
  length?: number;
  bbox?: number[] | null;
  center?: number[] | null;
  com?: number[] | null;
  solids?: number;
  shells?: number;
  faces?: number;
  wires?: number;
  edges?: number;
  vertices?: number;
  roots?: RootManifestRec[];
  step?: { path: string; ok: boolean; error: string };
  brp?: { path: string; ok: boolean; error: string } | null;
  error?: string;
}

/** 跑一个 worker 子进程；返回解析出的记录（超时/崩溃 → ok:false）。 */
function runOne(srcAbs: string, stepAbs: string, rootDirAbs: string, rootRel: string): Promise<Rec> {
  return new Promise((res) => {
    const child = spawn(FREECAD, [WORKER], {
      env: {
        ...process.env,
        FAIJS_TRUTH_SRC: srcAbs,
        FAIJS_TRUTH_OUT: stepAbs,
        ...(CONTRACT === '2' ? {
          FAIJS_TRUTH_ROOT_DIR: rootDirAbs,
          FAIJS_TRUTH_ROOT_REL: rootRel,
        } : {}),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      res({ ok: false, contractVersion: CONTRACT === '2' ? 2 : 1, error: `timeout after ${TIMEOUT_MS / 1000}s (freecadcmd killed)` });
    }, TIMEOUT_MS);
    child.stdout.on('data', (d: Buffer) => { out += d.toString('utf8'); });
    child.stderr.on('data', (d: Buffer) => { err += d.toString('utf8'); });
    child.on('close', () => {
      clearTimeout(timer);
      const marker = '__TRUTH__';
      for (let i = out.length - 1; i >= 0;) {
        const nl = out.lastIndexOf('\n', i);
        const lineStart = nl + 1;
        const line = out.slice(lineStart, i + 1);
        if (line.startsWith(marker)) {
          try { res(JSON.parse(line.slice(marker.length)) as Rec); return; } catch { /* 落到下面 */ }
        }
        i = nl - 1;
        if (nl < 0) break;
      }
      res({ ok: false, contractVersion: CONTRACT === '2' ? 2 : 1, error: `worker produced no __TRUTH__ record (stderr tail: ${err.slice(-200)})` });
    });
  });
}

const JOBS = Math.max(1, Number(arg('--jobs') ?? '1'));
let nOk = 0, nFail = 0, nSkip = 0, idx = 0;
let cursor = 0;

/**
 * 从 truth.jsonl 重算 summary（补账，不跑 FreeCAD）。
 *
 * 旧实现只在本次进程内累加计数：resume 跳过的行不进 nOk/nFail，且把
 * `rec.ok && rec.step?.ok` 混作 ok 统计（2 件 `ok:true` 但无 STEP 导出的
 * diagnostic 行被算成 fail），导致 summary.json 记 ok=489 而 truth.jsonl
 * 实为 ok=491。summary 必须能从账本重算且与 truth.jsonl 一致。
 */
function recountFromLedger(relList: string[], contract: string): {
  total: number; ok: number; fail: number; stepOk: number; stepMissing: number; rows: number;
} {
  const latest = new Map<string, { ok?: boolean; contractVersion?: number; step?: unknown }>();
  if (existsSync(JSONL)) {
    for (const line of readFileSync(JSONL, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const r = JSON.parse(line) as { file?: string; ok?: boolean; contractVersion?: number; step?: unknown };
        if (!r.file) continue;
        if (contract === '2' && r.contractVersion !== 2) continue;
        latest.set(r.file, r);
      } catch { /* 半行丢弃 */ }
    }
  }
  let ok = 0, fail = 0, stepOk = 0;
  for (const rel of relList) {
    const r = latest.get(rel);
    if (!r) { fail++; continue; }
    if (r.ok === true) {
      ok++;
      if (typeof r.step === 'string' && r.step.length > 0) stepOk++;
    } else {
      fail++;
    }
  }
  return { total: relList.length, ok, fail, stepOk, stepMissing: ok - stepOk, rows: latest.size };
}

function writeSummary(): void {
  const c = recountFromLedger(rels, CONTRACT);
  writeFileSync(join(OUT, 'summary.json'), `${JSON.stringify({
    corpus: CORPUS,
    only: ONLY,
    total: c.total,
    resumedSkip: nSkip,
    ok: c.ok,
    fail: c.fail,
    stepOk: c.stepOk,
    stepMissing: c.stepMissing,
    rows: c.rows,
    contract: CONTRACT,
    jobs: JOBS,
    freecad: FREECAD,
  }, null, 2)}\n`);
  console.log(`truth pipeline: ok=${c.ok} fail=${c.fail} (stepOk=${c.stepOk} stepMissing=${c.stepMissing}) skip(resume)=${nSkip} / ${rels.length}`);
}

if (RECOUNT_ONLY) {
  writeSummary();
  if (!existsSync(JSONL)) console.error(`truth.jsonl not found: ${JSONL}`);
  console.log(`jsonl=${JSONL}`);
  process.exit(0);
}

async function workerLoop(): Promise<void> {
  while (cursor < rels.length) {
    const my = cursor++;
    const rel = rels[my];
    if (done.has(rel)) { nSkip++; continue; }
    const srcAbs = join(CORPUS, rel);
    if (!existsSync(srcAbs)) {
      appendFileSync(JSONL, `${JSON.stringify({ file: rel, ok: false, contractVersion: CONTRACT === '2' ? 2 : 1, error: 'missing source' })}\n`);
      nFail++;
      continue;
    }
    const hash = createHash('sha1').update(rel).digest('hex').slice(0, 8);
    const stepAbs = join(OUT, 'steps', `${String(my).padStart(4, '0')}-${hash}.step`);
    const stepDirRel = `${String(my).padStart(4, '0')}-${hash}`;
    const rootDirAbs = join(OUT, 'roots', stepDirRel);
    const rec = await runOne(srcAbs, stepAbs, rootDirAbs, `roots/${stepDirRel}`);
    // 注意顺序：`...rec` 在前，`step` 覆盖在后——rec.step 是 {path,ok,error}
    // 对象，若放在后面会把 basename 字符串盖掉（judge 配对会拿到对象）。
    const row = { file: rel, ...rec, step: rec.step?.ok ? basename(stepAbs) : null };
    appendFileSync(JSONL, `${JSON.stringify(row)}\n`);
    idx++;
    if (rec.ok && rec.step?.ok) nOk++;
    else nFail++;
    if (idx % 25 === 0) console.log(`[${idx}/${rels.length - nSkip}] ok=${nOk} fail=${nFail}`);
  }
}

await Promise.all(Array.from({ length: JOBS }, () => workerLoop()));

writeSummary();
console.log(`jsonl=${JSONL}`);
