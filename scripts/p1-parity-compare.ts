/**
 * P1 parity 第二判据通道：用 `@faicad/faijs/node` 的 compareStepBuffers 复算同一批
 * truth / 候选 STEP 对（WP-01 逐实体配对布尔 + WP-10 单实体明细）。
 *
 * 定位（重要）：**并行审计通道，不改写判定语义**。主判据仍是
 * scripts/p1-parity-judge.ts（FreeCAD 侧 parity-judge-fc.py，1e-5 相对容差）；本脚本
 * 只额外给出一份独立证据，用来发现「聚合 volume/bbox 相同、但 solid 级错位」的样本——
 * 那类失配在主判据里会表现为 solids 数不等或 bbox 差，但说不清是哪一件错、错多少。
 *
 * 配对来源与 p1-parity-judge.ts 完全一致：
 *   - truth：<truth>/truth.jsonl（`step` 字段在 <truth>/steps/ 下）
 *   - 候选：<run>/rows.jsonl（`steps[0]` 在 <run>/ 下）
 *
 * 用法：
 *   node node_modules/tsx/dist/cli.mjs scripts/p1-parity-compare.ts \
 *     [--truth out/truth-v3] [--run out/parity-steps-p1fix] \
 *     [--out out/parity-compare.jsonl] [--jobs 1] [--limit N] \
 *     [--only <rels.txt>] \
 *     [--boolean-mode paired|whole|auto] [--strict-topology] \
 *     [--linear-tolerance 1e-4] [--volume-relative-tolerance 1e-4] \
 *     [--judge out/parity-results-p1fix.jsonl]
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareStepBuffers } from '@faicad/faijs/node';
import type { CompareOptions, StepCompareResult } from '@faicad/faijs/node';

// GOTCHA：fileURLToPath 得到的是 TS 文件自身路径；repoRoot 必须先 dirname 再 ..
const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');

function arg(name: string): string | undefined {
  const key = name.startsWith('--') ? name : `--${name}`;
  const i = process.argv.indexOf(key);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
function flag(name: string): boolean {
  const key = name.startsWith('--') ? name : `--${name}`;
  return process.argv.includes(key);
}
function num(name: string, dflt: number): number {
  const v = arg(name);
  const n = v === undefined ? NaN : Number(v);
  return Number.isFinite(n) ? n : dflt;
}

const TRUTH = resolve(arg('--truth') ?? join(repoRoot, 'out', 'truth-v3'));
const RUN = resolve(arg('--run') ?? join(repoRoot, 'out', 'parity-steps-p1fix'));
const OUT = resolve(arg('--out') ?? join(repoRoot, 'out', 'parity-compare.jsonl'));
const JUDGE = arg('--judge') ? resolve(arg('--judge')!) : undefined;
// GOTCHA：默认 **1**。compareStepBuffers 的 OCCT-wasm 计算是同步阻塞主线程的，
// 开 N 个 worker 并不会并行，只会让 N 个内核调用交错排队；实测 4 worker 跑 8 对
// 5 分钟零产出（单跑同样样本秒级完成）。所以这里顺序执行，`--jobs` 只留作试验。
const JOBS = Math.max(1, Math.floor(num('--jobs', 1)));
const LIMIT = num('--limit', Infinity);
// 抽样口径：`--only <txt>` 每行一个 rel 子串（大小写敏感），只跑命中的样本。
// 全量 247 对里含数千面的大件，布尔差本身很慢（FA-1 微扰动还会重算），
// 调试时按名字框一批比整跑实用得多。
const ONLY_FILE = arg('--only') ? resolve(arg('--only')!) : undefined;
let onlyNeedles: string[] | null = null;
if (ONLY_FILE) {
  if (!existsSync(ONLY_FILE)) { console.error(`--only list not found: ${ONLY_FILE}`); process.exit(2); }
  onlyNeedles = readFileSync(ONLY_FILE, 'utf8').split('\n').map((s) => s.trim()).filter(Boolean);
}
const BOOLEAN_MODE = (arg('--boolean-mode') ?? 'paired') as CompareOptions['booleanMode'];
if (BOOLEAN_MODE !== 'paired' && BOOLEAN_MODE !== 'whole' && BOOLEAN_MODE !== 'auto') {
  console.error(`--boolean-mode must be paired|whole|auto (got ${BOOLEAN_MODE})`);
  process.exit(2);
}

const OPTIONS: CompareOptions = {
  booleanMode: BOOLEAN_MODE,
  // WP-01：多实体逐实体配对布尔是默认策略；显式关掉微扰动重算会让退化样本退回
  // `unavailable`，审计价值更低（FA-1 默认即开，这里不覆盖）。
  strictTopology: flag('--strict-topology'),
  linearTolerance: num('--linear-tolerance', 1e-4),
  volumeRelativeTolerance: num('--volume-relative-tolerance', 1e-4),
  solidDetails: true,
};

interface TruthRow { file: string; ok: boolean; step?: string | null }
const truthMap = new Map<string, TruthRow>();
{
  const p = join(TRUTH, 'truth.jsonl');
  if (!existsSync(p)) { console.error(`truth jsonl not found: ${p}`); process.exit(2); }
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { const r = JSON.parse(line) as TruthRow; truthMap.set(r.file, r); } catch { /* 半行丢弃 */ }
  }
}

// bench-sweep 的 rows.jsonl 用 `file`（FCStd 名），judge 输出的旧口径用
// `rel`；两者都指向 truth.jsonl 的 `file` 键，这里一并接受。
interface RunRow { rel?: string; file?: string; ran: boolean; steps?: string[] }
const runRows: RunRow[] = [];
{
  const p = join(RUN, 'rows.jsonl');
  if (!existsSync(p)) { console.error(`run rows not found: ${p}`); process.exit(2); }
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { runRows.push(JSON.parse(line) as RunRow); } catch { /* 半行丢弃 */ }
  }
}

// 可选：载入主判据结果做一致性交叉表（只读，不影响本通道结论）。
const judgeMap = new Map<string, string>();
if (JUDGE) {
  if (!existsSync(JUDGE)) { console.error(`judge jsonl not found: ${JUDGE}`); process.exit(2); }
  for (const line of readFileSync(JUDGE, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line) as { rel?: string; verdict?: string };
      if (r.rel) judgeMap.set(r.rel, String(r.verdict ?? 'UNKNOWN'));
    } catch { /* 半行丢弃 */ }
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

const pairs: { rel: string; truthStep: string; candStep: string }[] = [];
let nNoTruth = 0, nNoRun = 0, nNoStep = 0;
for (const row of runRows.slice(0, LIMIT === Infinity ? undefined : LIMIT)) {
  const rel = row.rel ?? row.file;
  if (!rel) continue;
  if (onlyNeedles && !onlyNeedles.some((n) => rel.includes(n))) continue;
  const t = truthMap.get(rel);
  if (!t?.ok || !t.step) { nNoTruth++; continue; }
  if (!row.ran || !row.steps?.length) { nNoRun++; continue; }
  // bench-sweep 的 rows.jsonl 把 STEP 写在 <run>/steps/ 下（旧口径直接在
  // <run>/ 根），两种布局都接受。
  const stepName = row.steps[0]!;
  let cand = join(RUN, stepName);
  if (!existsSync(cand)) cand = join(RUN, 'steps', stepName);
  if (!existsSync(cand)) { nNoStep++; continue; }
  pairs.push({ rel, truthStep: join(TRUTH, 'steps', t.step), candStep: cand });
}
console.log(`pairs=${pairs.length} 无真值=${nNoTruth} 未跑通=${nNoRun} 缺产物=${nNoStep}`);

type BooleanDiagnostics = NonNullable<StepCompareResult['booleanDiff']['diagnostics']>;

function project(rel: string, r: StepCompareResult) {
  const bd = r.booleanDiff;
  const diag: BooleanDiagnostics | undefined = bd.diagnostics;
  const grade: BooleanDiagnostics['grade'] | undefined = diag?.grade;
  return {
    rel,
    equivalent: r.equivalent,
    grade: grade ?? null,
    booleanStatus: bd.status ?? 'measured',
    method: bd.method,
    degenerateReason: bd.degenerateReason,
    auditChannels: r.auditChannels ?? [],
    volumeA: r.volume.a,
    volumeB: r.volume.b,
    volumeDiffPct: r.volume.diffPct,
    bboxMaxDiff: r.bbox.maxDiff,
    comMaxDiff: r.centerOfMass.maxDiff,
    facesA: r.topology.a.faces,
    facesB: r.topology.b.faces,
    edgesA: r.topology.a.edges,
    edgesB: r.topology.b.edges,
    verticesA: r.topology.a.vertices,
    verticesB: r.topology.b.vertices,
    solidsA: r.topology.a.solids,
    solidsB: r.topology.b.solids,
    topologyMatch: r.topology.match,
    solidPairs: (r.solidDetails ?? []).map((s) => ({
      aIndex: s.aIndex,
      bIndex: s.bIndex,
      matched: s.matched,
      volumeA: s.volumeA,
      volumeB: s.volumeB,
      centerDistance: s.centerDistance,
    })),
    // WP-07/审计要求：布尔证据不可信时必须显式留痕（status=unavailable），
    // 不允许「跳过门却看起来全绿」。
    booleanTrustworthy: bd.status !== 'unavailable',
  };
}

async function compareOne(rel: string, a: Uint8Array, b: Uint8Array): Promise<Record<string, unknown>> {
  try {
    const r = await compareStepBuffers(
      { data: a, label: rel },
      { data: b, label: 'candidate' },
      OPTIONS,
    );
    return { ok: true, ...project(rel, r) };
  } catch (e) {
    const err = e as { code?: string; message?: string };
    return {
      ok: false,
      rel,
      error: `${err.code ?? 'ERROR'}: ${err.message ?? String(e)}`,
    };
  }
}

let cursor = 0;
const gradeCounts: Record<string, number> = {};
const equivCounts: Record<string, number> = {};
const cross: Record<string, Record<string, number>> = {};
async function workerLoop(): Promise<void> {
  while (cursor < pairs.length) {
    const p = pairs[cursor++];
    if (done.has(p.rel)) continue;
    const rec = await compareOne(p.rel, readFileSync(p.truthStep), readFileSync(p.candStep));
    appendFileSync(OUT, `${JSON.stringify(rec)}\n`);
    const g = rec.ok ? String((rec as { grade?: string | null }).grade ?? 'NONE') : 'ERROR';
    gradeCounts[g] = (gradeCounts[g] ?? 0) + 1;
    if (rec.ok) {
      const eq = (rec as { equivalent?: boolean }).equivalent === true ? 'EQUIV' : 'DIFF';
      equivCounts[eq] = (equivCounts[eq] ?? 0) + 1;
      if (judgeMap.size) {
        const jv = judgeMap.get(p.rel) ?? 'NO-JUDGE';
        const bucket = cross[jv] ?? (cross[jv] = {});
        bucket[eq] = (bucket[eq] ?? 0) + 1;
      }
    }
  }
}
await Promise.all(Array.from({ length: JOBS }, () => workerLoop()));

const summary = {
  truth: TRUTH,
  run: RUN,
  options: { ...OPTIONS, solidDetails: true },
  pairs: pairs.length,
  noTruth: nNoTruth,
  noRun: nNoRun,
  noCandidateStep: nNoStep,
  equivalent: equivCounts,
  grades: gradeCounts,
  judgeCrossTab: cross,
};
writeFileSync(join(resolve(OUT, '..'), 'parity-compare-summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
console.log(`parity-compare: ${JSON.stringify(summary)}`);
