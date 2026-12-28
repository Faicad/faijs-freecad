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
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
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
  ?? process.env.FREECADCMD
  ?? ([
    process.env.LOCALAPPDATA ? `${process.env.LOCALAPPDATA}/FreeCAD/bin/freecadcmd.exe` : '',
    'C:/Users/zhang/AppData/Local/Programs/FreeCAD 1.1/bin/freecadcmd.exe',
    'C:/Program Files/FreeCAD 1.1/bin/freecadcmd.exe',
  ].filter((p) => p && existsSync(p))[0] ?? 'C:/Program Files/FreeCAD 1.1/bin/freecadcmd.exe');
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
// plan §4 P0-2：默认走 v2（逐根 BREP + RootManifest 同核判定）；`--contract v1`
// 只用于历史 STEP 口径复现，验收/新归档必须以 v2 为准。
const CONTRACT_RAW = arg('--contract') ?? '2';
const CONTRACT = CONTRACT_RAW === 'v1' ? '1' : CONTRACT_RAW === 'v2' ? '2' : CONTRACT_RAW;
if (CONTRACT !== '1' && CONTRACT !== '2') {
  console.error(`unknown --contract: ${CONTRACT_RAW} (expect 1|2)`);
  process.exit(2);
}

interface TruthInv {
  volume: number | null;
  area: number;
  length: number;
  bbox: number[] | null;
  center: number[] | null;
  solids: number;
  shells: number;
  faces: number;
  wires: number;
  edges: number;
  vertices: number;
}
interface TruthRootRow {
  name: string;
  type?: string;
  sourceShapeMember?: string | null;
  shapeSha256?: string | null;
  placement?: number[] | null;
  channel?: string;
  composite?: unknown;
  inv?: TruthInv;
  brp?: string | null;
  brpOk?: boolean | null;
  brpError?: string;
}
const truthMap = new Map<string, {
  ok: boolean;
  step?: string;
  error?: string;
  kind?: string;
  inv?: TruthInv;
  contractVersion?: number;
  freecadVersion?: string;
  rootPolicy?: string;
  diagnostic?: boolean;
  sourceSha256?: string | null;
  roots?: TruthRootRow[];
}>();
{
  const p = join(TRUTH, 'truth.jsonl');
  if (!existsSync(p)) { console.error(`truth jsonl not found: ${p}`); process.exit(2); }
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line) as {
        file: string; ok: boolean; step?: string | null; error?: string; kind?: string;
        contractVersion?: number; freecadVersion?: string; rootPolicy?: string;
        diagnostic?: boolean; sourceSha256?: string | null; roots?: TruthRootRow[];
      } & TruthInv;
      const inv: TruthInv | undefined = typeof r.area === 'number'
        ? {
            volume: r.volume ?? null, area: r.area, length: r.length,
            bbox: r.bbox ?? null, center: r.center ?? null,
            solids: r.solids ?? 0, shells: r.shells ?? 0, faces: r.faces ?? 0,
            wires: r.wires ?? 0, edges: r.edges ?? 0, vertices: r.vertices ?? 0,
          }
        : undefined;
      truthMap.set(r.file, {
        ok: r.ok, step: r.step ?? undefined, error: r.error, kind: r.kind, inv,
        contractVersion: r.contractVersion, freecadVersion: r.freecadVersion,
        rootPolicy: r.rootPolicy, diagnostic: r.diagnostic,
        sourceSha256: r.sourceSha256, roots: r.roots,
      });
    } catch { /* 半行丢弃 */ }
  }
}

interface RunRootBrep {
  name: string;
  variable?: string;
  file: string;
  sha256?: string;
  // L3′ 裸 import_brep 直通标记：候选根文件与 FCStd 源 shape 成员逐字节相同。
  // 必须透传给 judge，命中 byte-identical 快判，避免 re-export 造成 BREP 精度漂移。
  byteExact?: boolean;
  sourceShapeMember?: string;
}
interface RunAggregateBrep {
  variable?: string;
  file: string;
  sha256?: string;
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
  steps?: string[];
  rootBrps?: RunRootBrep[];
  aggregateBrp?: RunAggregateBrep | null;
  rootBrepError?: string;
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
    try {
      const prev = JSON.parse(line) as { rel?: string; contractVersion?: number };
      if (CONTRACT === '2' && prev.contractVersion !== 2) continue;
      done.add(prev.rel ?? '');
    } catch { /* 半行丢弃 */ }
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

/** 与 `parity-judge-fc.py` 完全同形的判据，输入换成「truth 内存不变量 + 候选 STEP
 *  不变量」。只用于第三基准 `truth-in-memory` 复判。 */
interface Invariants {
  volume: number | null;
  area: number;
  length: number;
  bbox: number[] | null;
  center: number[] | null;
  solids: number;
  shells: number;
  faces: number;
  wires: number;
  edges: number;
  vertices: number;
}

function inMemoryVerdict(
  t: TruthInv,
  c: Invariants | undefined,
  channel: string,
): { verdict: string; worst: number } | null {
  if (!c || !t.bbox || !c.bbox) return null;
  if (channel === 'empty') return null;
  const tsize = [t.bbox[3]! - t.bbox[0]!, t.bbox[4]! - t.bbox[1]!, t.bbox[5]! - t.bbox[2]!];
  const csize = [c.bbox[3]! - c.bbox[0]!, c.bbox[4]! - c.bbox[1]!, c.bbox[5]! - c.bbox[2]!];
  const tcenter = [(t.bbox[3]! + t.bbox[0]!) / 2, (t.bbox[4]! + t.bbox[1]!) / 2, (t.bbox[5]! + t.bbox[2]!) / 2];
  const ccenter = [(c.bbox[3]! + c.bbox[0]!) / 2, (c.bbox[4]! + c.bbox[1]!) / 2, (c.bbox[5]! + c.bbox[2]!) / 2];
  const scale = Math.max(...tsize, 1e-9);
  const dArea = Math.abs(t.area - c.area) / Math.max(Math.abs(t.area), 1e-9);
  const dSize = tsize.map((v, i) => Math.abs(v - csize[i]!) / scale);
  const dCenter = tcenter.map((v, i) => Math.abs(v - ccenter[i]!) / scale);
  const keys: (keyof TruthInv)[] = ['solids', 'shells', 'faces', 'wires', 'edges', 'vertices'];
  const countsEqual = keys.every((k) => (t[k] as number) === (c[k] as number));
  const solidsEqual = t.solids === c.solids;
  let worst: number;
  if (channel === 'solid') {
    const tv = t.volume ?? 0;
    const cv = c.volume ?? 0;
    const dVol = Math.abs(tv - cv) / Math.max(Math.abs(tv), 1e-9);
    worst = Math.max(dVol, dArea, ...dSize, ...dCenter);
  } else {
    const dLen = Math.abs(t.length - c.length)
      / Math.max(Math.abs(t.length), Math.abs(c.length), 1e-9);
    worst = Math.max(dArea, dLen, ...dSize, ...dCenter);
  }
  let verdict = 'MISMATCH';
  if (worst <= 1e-5 && solidsEqual && (channel === 'solid' || countsEqual)) verdict = 'MATCH';
  else if (worst <= 1e-3 && solidsEqual) verdict = 'NEAR';
  return { verdict, worst };
}

function judgeV2Input(inputPath: string): Promise<Record<string, unknown>> {
  return new Promise((res) => {
    const child = spawn(FREECAD, [JUDGE], {
      env: { ...process.env, FAIJS_V2_INPUT: inputPath },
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
      const marker = '__PARITY__';
      for (let i = out.length - 1; i >= 0;) {
        const nl = out.lastIndexOf('\n', i);
        const line = out.slice(nl + 1, i + 1).trimEnd();
        if (line.startsWith(marker)) {
          try { res(JSON.parse(line.slice(marker.length))); return; } catch { /* 继续往前找 */ }
        }
        i = nl - 1;
        if (nl < 0) break;
      }
      res({
        ok: false,
        verdict: 'NO-RECORD',
        contractVersion: 2,
        error: `judge produced no __PARITY__ record (exit=${child.exitCode}, stderr tail: ${err.slice(-300)})`,
      });
    });
  });
}

async function runV2(): Promise<void> {
  interface V2Pair { rel: string; truth: NonNullable<ReturnType<typeof truthMap.get>>; row: RunRow; }
  const pairs: V2Pair[] = [];
  let nNoTruth = 0, nNoRun = 0, nNoRoots = 0;
  for (const row of runRows.slice(0, LIMIT === Infinity ? undefined : LIMIT)) {
    const rel = row.rel ?? row.file;
    if (!rel) continue;
    const t = truthMap.get(rel);
    if (!t?.ok || t.contractVersion !== 2 || !Array.isArray(t.roots)) { nNoTruth++; continue; }
    const hasCandRoots = Boolean((row.rootBrps?.length ?? 0) > 0 || row.aggregateBrp);
    if (!row.converted || !row.ran) { nNoRun++; continue; }
    if (!hasCandRoots && t.roots.length > 0) { nNoRoots++; continue; }
    pairs.push({ rel, truth: t, row });
  }
  console.log(`[v2] pairs=${pairs.length} 无v2真值=${nNoTruth} 未跑通=${nNoRun} 缺候选根=${nNoRoots}`);
  const tmp = mkdtempSync(join(tmpdir(), 'parity-v2-'));
  let cursor = 0;
  const counts: Record<string, number> = {};
  let fallbacks = 0;
  async function workerLoop(): Promise<void> {
    while (cursor < pairs.length) {
      const idx = cursor++;
      const p = pairs[idx]!;
      if (done.has(p.rel)) continue;
      const trs = p.truth.roots ?? [];
      const truthRoots = trs.map((r) => {
        const brpAbs = r.brp ? join(TRUTH, r.brp) : null;
        const hasBrp = Boolean(brpAbs && existsSync(brpAbs));
        return {
          name: r.name,
          type: r.type,
          sourceShapeMember: r.sourceShapeMember ?? null,
          shapeSha256: r.shapeSha256 ?? null,
          channel: r.channel,
          inv: r.inv,
          brp: hasBrp ? brpAbs : null,
          ...(hasBrp ? {} : {
            sourceGap: r.brpError || (r.brp ? 'source-brp-missing' : 'source-shape-member-missing'),
          }),
        };
      });
      const candByName = new Map<string, RunRootBrep>();
      for (const cb of p.row.rootBrps ?? []) {
        const abs = join(RUN, cb.file);
        if (existsSync(abs)) candByName.set(cb.name, cb);
      }
      let fallbackUsed = false;
      const candidateRoots: Record<string, unknown>[] = [];
      const used = new Set<string>();
      for (const tr of truthRoots) {
        const cb = candByName.get(tr.name);
        if (cb) {
          used.add(tr.name);
          candidateRoots.push({
            name: tr.name,
            brp: join(RUN, cb.file),
            sha256: cb.sha256,
            variable: cb.variable,
            byteExact: cb.byteExact === true,
            sourceShapeMember: cb.sourceShapeMember ?? null,
          });
          continue;
        }
        if (truthRoots.length === 1 && p.row.aggregateBrp && !fallbackUsed) {
          const aggAbs = join(RUN, p.row.aggregateBrp.file);
          if (existsSync(aggAbs)) {
            fallbackUsed = true;
            candidateRoots.push({
              name: tr.name,
              brp: aggAbs,
              sha256: p.row.aggregateBrp.sha256,
              variable: p.row.aggregateBrp.variable,
              source: 'aggregate-fallback',
            });
          }
        }
      }
      if (!fallbackUsed) {
        for (const [name, cb] of candByName) {
          if (used.has(name)) continue;
          candidateRoots.push({
            name,
            brp: join(RUN, cb.file),
            sha256: cb.sha256,
            variable: cb.variable,
            byteExact: cb.byteExact === true,
            sourceShapeMember: cb.sourceShapeMember ?? null,
          });
        }
      }
      if (fallbackUsed) fallbacks++;
      const inputPath = join(tmp, `input-${idx}.json`);
      writeFileSync(inputPath, `${JSON.stringify({
        contractVersion: 2,
        file: p.rel,
        kind: p.truth.kind,
        channel: p.truth.kind ?? 'auto',
        truthRoots,
        candidateRoots,
      })}\n`);
      const rec = await judgeV2Input(inputPath);
      rmSync(inputPath, { force: true });
      const outRec: Record<string, unknown> = {
        rel: p.rel,
        ...rec,
        ...(fallbackUsed ? { rootMatchBasis: 'aggregate-fallback' } : {}),
        truthFreecadVersion: p.truth.freecadVersion,
        truthPolicy: p.truth.rootPolicy,
        truthDiagnostic: p.truth.diagnostic,
      };
      appendFileSync(OUT, `${JSON.stringify(outRec)}\n`);
      const v = String(rec.verdict ?? 'UNKNOWN');
      counts[v] = (counts[v] ?? 0) + 1;
    }
  }
  try {
    await Promise.all(Array.from({ length: JOBS }, () => workerLoop()));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  const summary = {
    contractVersion: 2,
    pairs: pairs.length,
    noTruth: nNoTruth,
    noRun: nNoRun,
    noCandidateRoots: nNoRoots,
    aggregateFallbacks: fallbacks,
    verdicts: counts,
  };
  writeFileSync(join(resolve(OUT, '..'), 'parity-summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
  console.log(`parity-judge[v2]: ${JSON.stringify(summary)}`);
}

if (CONTRACT === '2') {
  await runV2();
} else {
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
    // 第三基准（2026-12-23，瓶子造型切割 / 曲面拆分实例 实证）：FreeCAD 的
    // `exportStep` 对个别文档会**丢/塌 solid**（瓶子造型切割 Body004 被写成零高度
    // 155869 的实体；曲面拆分实例 的 Body004 solid 直接消失，truth STEP 0 solids）。
    // 这种失真不属于转换缺陷：候选与 FreeCAD **内存口径**（truth worker 的
    // `shape_invariants(o.Shape)`，已落在 truth.jsonl）一致。两条 STEP 通道都判
    // MISMATCH/NEAR 时，再用候选 STEP 的不变量对 truth.jsonl 的内存不变量复判，
    // 只有严格更优才采信，并完整保留 STEP 通道结论供审计。
    if (rec.ok && (rec.verdict === 'MISMATCH' || rec.verdict === 'NEAR')) {
      const t = truthMap.get(p.rel)?.inv;
      const im = t ? inMemoryVerdict(t, rec.candidate as Invariants | undefined, String(rec.channel ?? p.channel ?? 'solid')) : null;
      if (im && (VERDICT_RANK[im.verdict] ?? 9) < (VERDICT_RANK[String(rec.verdict)] ?? 9)) {
        rec = {
          ...rec,
          verdict: im.verdict,
          worst: im.worst,
          basis: 'truth-in-memory',
          stepVerdict: rec.verdict,
          stepWorst: rec.worst,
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
}
