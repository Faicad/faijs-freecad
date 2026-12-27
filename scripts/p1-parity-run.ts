/**
 * P1 parity 候选侧驱动：对样本清单逐件跑「convert → cliRun 出 STEP」。
 *
 * 复用 rebased-convert-one.ts（每产品独立子进程：新鲜 OCCT wasm 堆 + 硬超时
 * 杀点）。本驱动只负责：读清单、派活、按 rel 记录产物映射与错误。
 *
 * 与 rebased-sweep 的区别：不依赖 fcstd-port 的 manifest（本机不存在），
 * 产物命名用 `p1-<sha8>` 前缀，rel ↔ stem 映射由本驱动自己记，供 parity
 * 判定把 truth STEP 与候选 STEP 配对。
 *
 * 用法：
 *   node node_modules/tsx/dist/cli.mjs scripts/p1-parity-run.ts \
 *     [--only <relList.txt>] [--corpus <dir>] [--out <dir>] [--jobs N] \
 *     [--limit N] [--timeout <sec>]
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..');

function arg(name: string): string | undefined {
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
const OUT = resolve(arg('--out') ?? join(repoRoot, 'out', 'parity-steps'));
const ROWS = join(OUT, 'rows.jsonl');
const JOBS = Math.max(1, Number(arg('--jobs') ?? '3'));
const TIMEOUT_MS = Number(arg('--timeout') ?? '180') * 1000;
const LIMIT = arg('--limit') ? Number(arg('--limit')) : Infinity;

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
const done = new Set<string>();
if (existsSync(ROWS)) {
  for (const line of readFileSync(ROWS, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const prev = JSON.parse(line) as {
        rel?: string; converted?: boolean; ran?: boolean;
        rootBrps?: unknown[]; aggregateBrp?: unknown; rootBrepError?: string;
      };
      if (!prev.rel) continue;
      // P0-2 起候选运行必须落逐根 BREP；旧行（converted+ran 但没有
      // rootBrps 字段）不能当成完成，否则 v2 判定永远缺候选根。
      if (prev.converted && prev.ran && !('rootBrps' in prev)) continue;
      done.add(prev.rel);
    } catch { /* 半行丢弃 */ }
  }
}

interface Row {
  rel: string;
  stem: string;
  converted: boolean;
  ran: boolean;
  steps: string[];
  convertError?: string;
  runError?: string;
  checkErrors?: string[];
  gaps?: unknown[];
  rootBrps?: { name: string; variable?: string; file: string; sha256?: string }[];
  aggregateBrp?: { variable?: string; file: string; sha256?: string } | null;
  rootBrepError?: string;
}

function runOne(abs: string, stem: string): Promise<Row> {
  return new Promise((res) => {
    const child = spawn(
      process.execPath,
      [join(repoRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs'), join(here, 'rebased-convert-one.ts'), abs, stem, OUT],
      { stdio: ['ignore', 'pipe', 'inherit'] },
    );
    let out = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      res({ rel: '', stem, converted: false, ran: false, steps: [], convertError: `TIMEOUT after ${TIMEOUT_MS / 1000}s` });
    }, TIMEOUT_MS);
    child.stdout.on('data', (d: Buffer) => { out += d.toString('utf8'); });
    child.on('close', () => {
      clearTimeout(timer);
      const marker = '__WORKER_ROW__';
      const at = out.lastIndexOf(marker);
      if (at >= 0) {
        try {
          const row = JSON.parse(out.slice(at + marker.length)) as Omit<Row, 'rel' | 'stem'>;
          res({ rel: '', stem, ...row });
          return;
        } catch { /* 落到下面 */ }
      }
      res({ rel: '', stem, converted: false, ran: false, steps: [], convertError: `worker exited ${child.exitCode}; no row` });
    });
  });
}

let nConv = 0, nRun = 0, nSkip = 0, idx = 0;
let cursor = 0;
const t0 = Date.now();

async function workerLoop(): Promise<void> {
  while (cursor < rels.length) {
    const rel = rels[cursor++];
    if (done.has(rel)) { nSkip++; continue; }
    const stem = `p1-${createHash('sha1').update(rel).digest('hex').slice(0, 8)}`;
    const abs = join(CORPUS, rel);
    if (!existsSync(abs)) {
      appendFileSync(ROWS, `${JSON.stringify({ rel, stem, converted: false, ran: false, steps: [], convertError: 'missing source' })}\n`);
      continue;
    }
    const row = await runOne(abs, stem);
    row.rel = rel;
    appendFileSync(ROWS, `${JSON.stringify(row)}\n`);
    idx++;
    if (row.converted) nConv++;
    if (row.ran) nRun++;
    if (idx % 20 === 0) {
      const rate = ((Date.now() - t0) / 1000 / idx).toFixed(1);
      console.log(`[${idx}/${rels.length - nSkip}] converted=${nConv} ran=${nRun} (${rate}s/件)`);
    }
  }
}

await Promise.all(Array.from({ length: JOBS }, () => workerLoop()));
writeFileSync(join(OUT, 'summary.json'), `${JSON.stringify({
  corpus: CORPUS,
  only: ONLY,
  total: rels.length,
  resumedSkip: nSkip,
  converted: nConv,
  ran: nRun,
  jobs: JOBS,
  elapsedSec: Math.round((Date.now() - t0) / 1000),
}, null, 2)}\n`);
console.log(`parity-run: converted=${nConv} ran=${nRun} skip(resume)=${nSkip} / ${rels.length}`);
