#!/usr/bin/env node
/**
 * fcstd → faijs → fcstd 对拍门禁（几何一致性）。
 *
 * 链路：对每个 FCStd 样本
 *   1. `convertFcstdFile`（FCStd → .fai）；
 *   2. 取 `model/main.faijs` + `assets/*.brp` + `model/*.faijs`；
 *   3. `convertFaijsToFcstd`（.faijs → FCStd）；
 *   4. 用 occt-wasm 分别读「原 FCStd 各对象的 Shape .brp」与「再生成 FCStd 的
 *      `<name>.Shape.brp`」，逐对象比对 solids 数 / 精确体积 / 包围盒。
 *
 * 判据（容差）：solids 数必须相等；体积相对误差 ≤ 1e-6 且绝对误差 ≤ 1e-6 mm³；
 * 包围盒每轴绝对误差 ≤ 1e-5 mm（BREP 重写噪声量级，远小于任何真实几何差异）。
 *
 * 实现：父进程只做清单/分片/汇总，**每个样本交给独立子进程**
 * （scripts/roundtrip-gate-worker.mjs）执行。原因：faijs/occt-wasm 内核是进程级单例，
 * 个别样本失败会让 wasm 堆 OOM 并污染同进程后续样本（实测 063 失败后 RSS 280MB→4.2GB，
 * 后续全部误报 std::bad_alloc）；逐样本进程隔离后结果与执行顺序无关。
 *
 * 该门禁**不依赖 FreeCAD**：读回走 faijs 自带的 occt-wasm，Linux CI 与 Windows
 * 本地同一条路径、同一判据（开发期另可用 scripts/to-fcstd-roundtrip.mjs 走真实
 * freecadcmd 复核）。
 *
 * 用法：
 *   node scripts/roundtrip-gate.mjs [--corpus <FCStd 根>] [--only <清单>]
 *                                  [--all] [--shard i/n]
 *                                  [--limit N] [--report out/roundtrip-gate.json]
 *
 * `--only` 清单：每行一个相对 corpus 的路径（或裸文件名），`#` 开头为注释。
 * 缺省为仓库内通过清单 `scripts/roundtrip-pass.txt`。
 * `--all`：忽略清单，跑 corpus **顶层**全部 `.FCStd`（CI 全库门禁；桶目录里的
 * 归档副本不是独立样本，故只取顶层）。
 * `--shard i/n`：只跑下标满足 `idx % n === i` 的样本（0 基），用于 CI 矩阵分片；
 * 每片把结果写进自己的 --report，由 scripts/roundtrip-gate-summary.mjs 汇总。
 * `--limit N`：只跑清单前 N 项（本地省算力用；CI 不传，跑全量）。
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const workerPath = join(repoRoot, 'scripts', 'roundtrip-gate-worker.mjs');

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const corpus = resolve(arg('--corpus', process.env.FAIJS_FCSTD_CORPUS || join(repoRoot, 'fixtures', 'library')));
const allFlag = process.argv.includes('--all');
const shardArg = arg('--shard', '');
const onlyArg = arg('--only', allFlag ? '' : join(repoRoot, 'scripts', 'roundtrip-pass.txt'));
const limit = Number(arg('--limit', '0')) || Infinity;
const reportPath = arg('--report', join(repoRoot, 'out', 'roundtrip-gate.json'));

const VOL_REL_TOL = 1e-6;
const VOL_ABS_TOL = 1e-6;
const BBOX_ABS_TOL = 1e-5;

if (!existsSync(corpus)) {
  console.error(`corpus not found: ${corpus}`);
  process.exit(2);
}
if (!allFlag && !existsSync(onlyArg)) {
  console.error(`pass list not found: ${onlyArg}`);
  process.exit(2);
}
if (!existsSync(workerPath)) {
  console.error(`worker not found: ${workerPath}`);
  process.exit(2);
}

/** 读通过清单：相对 corpus 的路径或裸文件名；`#` 注释、空行忽略。 */
function readList(file) {
  return readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => l.replaceAll('\\', '/'));
}

/** `--all`：corpus 顶层的全部 `.FCStd`（桶目录里的归档副本不重复计入）。 */
function listCorpus(corpusDir) {
  return readdirSync(corpusDir)
    .filter((name) => /\.FCStd$/i.test(name))
    .sort()
    .map((name) => ({ rel: name, abs: resolve(corpusDir, name) }));
}

// 分片：idx % n === i（0 基）；非法写法直接报错退出，避免静默跑成全量。
let shard = null;
if (shardArg) {
  const m = /^(\d+)\/(\d+)$/.exec(shardArg);
  if (!m) {
    console.error(`bad --shard "${shardArg}" (want "i/n", 0-based)`);
    process.exit(2);
  }
  shard = { index: Number(m[1]), total: Number(m[2]) };
  if (shard.index >= shard.total) {
    console.error(`bad --shard "${shardArg}": index must be < total`);
    process.exit(2);
  }
}

const allTargets = allFlag
  ? listCorpus(corpus)
  : readList(onlyArg).map((rel) => ({ rel: rel.replace(/^\.\//, ''), abs: resolve(corpus, rel) }));

const targets = allTargets.slice(0, limit).filter((t, idx) => (shard ? idx % shard.total === shard.index : true));
const shardLabel = shard ? ` shard ${shard.index + 1}/${shard.total}` : '';

console.log(`parity gate: corpus=${corpus} list=${allFlag ? '(--all)' : onlyArg} samples=${targets.length}${shardLabel}`);

const results = [];
let pass = 0;
let fail = 0;
let skip = 0;
let xfail = 0;

/** 子进程 stdout 里解析最后一条结果 JSON；拿不到就如实报 worker 失败（含 stderr 尾部）。 */
function runWorker(target) {
  const proc = spawnSync(process.execPath, [workerPath, '--sample', target.abs], {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    // 0.57.1 重型样本在 Node occt-wasm（Linux CI / native 静态回退）下实测：050 ≈ 33.5min、
    // 051 ≈ 27.4min、092/093 ≈ 18.5min；30min 会误杀 050，故放宽到 60min（仅样本级超时）。
    timeout: 60 * 60 * 1000,
  });
  const stdout = proc.stdout ?? '';
  for (const line of stdout.split('\n').reverse()) {
    const m = /^__GATE_RESULT__ (\{.*\})$/.exec(line.trim());
    if (m) {
      try {
        return JSON.parse(m[1]);
      } catch {
        /* 落到下面的 worker 失败分支 */
      }
    }
  }
  const stderrTail = (proc.stderr ?? '').trim().split('\n').slice(-3).join(' | ');
  const sig = proc.signal ? ` signal=${proc.signal}` : '';
  const code = proc.status === null ? 'no-status' : `exit=${proc.status}`;
  return {
    rel: target.rel,
    status: 'fail',
    stage: 'worker',
    problems: [`worker ${code}${sig}: ${stderrTail || 'no result line'}`],
  };
}

// 逐样本进度：无论成败都继续跑完，最后一次性汇总失败（不中途退出）。
let index = 0;
for (const target of targets) {
  index++;
  const rec = runWorker(target);
  // 统一用清单/corpus 侧的相对路径（worker 只报裸文件名，桶内样本需要完整 rel）。
  rec.rel = target.rel;
  results.push(rec);
  if (rec.status === 'pass') pass++;
  else if (rec.status === 'skip') skip++;
  else if (rec.status === 'xfail') xfail++;
  else fail++;
  const tag = rec.status === 'pass' ? 'PASS' : rec.status === 'skip' ? `SKIP(${rec.stage})` : rec.status === 'xfail' ? 'XFAIL' : `FAIL(${rec.stage})`;
  const firstProblem = rec.status === 'skip'
    ? ` :: ${rec.skipReason ?? ''}`
    : rec.status === 'xfail'
      ? ` :: ${rec.xfailReason ?? ''}`
      : rec.problems?.length ? ` :: ${rec.problems[0]}` : '';
  console.log(`[${index}/${targets.length}]${shardLabel} ${tag} ${target.rel}${firstProblem}`);
}

const summary = {
  corpus,
  list: allFlag ? '(--all)' : onlyArg,
  all: allFlag,
  shard: shard ? `${shard.index + 1}/${shard.total}` : null,
  total: targets.length,
  pass,
  fail,
  skip,
  xfail,
  volRelTol: VOL_REL_TOL,
  volAbsTol: VOL_ABS_TOL,
  bboxAbsTol: BBOX_ABS_TOL,
  failed: results.filter((r) => r.status === 'fail'),
  skipped: results.filter((r) => r.status === 'skip').map((r) => ({ rel: r.rel, stage: r.stage, reason: r.skipReason })),
  xfailed: results.filter((r) => r.status === 'xfail').map((r) => ({ rel: r.rel, stage: r.stage, reason: r.xfailReason })),
  results,
};
const rp = resolve(reportPath);
if (!existsSync(dirname(rp))) mkdirSync(dirname(rp), { recursive: true });
writeFileSync(rp, JSON.stringify(summary, null, 2));
console.log(JSON.stringify({
  shard: summary.shard,
  total: summary.total,
  pass: summary.pass,
  fail: summary.fail,
  skip: summary.skip,
  xfail: summary.xfail,
  failed: summary.failed.map((r) => ({ rel: r.rel, stage: r.stage, problems: r.problems.slice(0, 3) })),
  skipped: summary.skipped,
  xfailed: summary.xfailed,
  report: rp,
}, null, 2));
process.exit(fail === 0 ? 0 : 1);
