/**
 * bench 批量驱动：把 `fixtures/bench` 下**所有** .FCStd 逐件跑
 * 「转换 → 落盘 .fai.zip / 模型代码 → cliRun 出 STEP」。
 *
 * 语料根默认就是 fixtures/bench（用户裁决：本项目进度参考只看 fixtures 目录，
 * 不再引用仓外 ../fcstd-port）。
 *
 * 每件一个独立子进程（bench-worker.ts），硬超时 SIGKILL，resume 友好
 * （rows.jsonl 按 file 去重；中断后重跑只补没跑过的）。
 *
 * 用法：
 *   node node_modules/tsx/dist/cli.mjs scripts/bench-sweep.ts \
 *     [--dir fixtures/bench] [--out out/bench] [--jobs 3] [--limit N] \
 *     [--only <txt>] [--timeout 600]
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');

function arg(name: string): string | undefined {
  const key = name.startsWith('--') ? name : `--${name}`;
  const i = process.argv.indexOf(key);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const DIR = resolve(arg('--dir') ?? join(repoRoot, 'fixtures', 'bench'));
const OUT = resolve(arg('--out') ?? join(repoRoot, 'out', 'bench'));
const ROWS = join(OUT, 'rows.jsonl');
const JOBS = Math.max(1, Number(arg('--jobs') ?? '3'));
const TIMEOUT_MS = Number(arg('--timeout') ?? '600') * 1000;
const LIMIT = arg('--limit') ? Number(arg('--limit')) : Infinity;
const ONLY_FILE = arg('--only') ? resolve(arg('--only')!) : undefined;

let onlyNeedles: string[] | null = null;
if (ONLY_FILE) {
  if (!existsSync(ONLY_FILE)) { console.error(`--only list not found: ${ONLY_FILE}`); process.exit(2); }
  onlyNeedles = readFileSync(ONLY_FILE, 'utf8').split('\n').map((s) => s.trim()).filter(Boolean);
}

if (!existsSync(DIR)) { console.error(`bench dir not found: ${DIR}`); process.exit(2); }

const files = readdirSync(DIR).filter((f) => f.toLowerCase().endsWith('.fcstd')).sort();
const selected = onlyNeedles
  ? files.filter((f) => onlyNeedles!.some((n) => f.includes(n)))
  : files;
const targets = selected.slice(0, LIMIT === Infinity ? undefined : LIMIT);

mkdirSync(OUT, { recursive: true });
mkdirSync(join(OUT, 'converted'), { recursive: true });
mkdirSync(join(OUT, 'steps'), { recursive: true });

const done = new Set<string>();
if (existsSync(ROWS)) {
  for (const line of readFileSync(ROWS, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { done.add((JSON.parse(line) as { file?: string }).file ?? ''); } catch { /* 半行丢弃 */ }
  }
}

console.log(`bench-sweep: dir=${DIR} files=${files.length} selected=${selected.length} targets=${targets.length} jobs=${JOBS} timeout=${TIMEOUT_MS / 1000}s`);

interface Row {
  file: string; stem: string; ok: boolean; ran: boolean; steps: string[];
  gaps?: unknown[]; error?: string; runError?: string; elapsedMs?: number;
  counts?: unknown; sketches?: unknown;
}

function runOne(abs: string, stem: string): Promise<Row> {
  return new Promise((res) => {
    const child = spawn(
      process.execPath,
      [join(repoRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs'), join(here, 'bench-worker.ts'), abs, OUT],
      { stdio: ['ignore', 'pipe', 'inherit'] },
    );
    let out = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      res({ file: basename(abs), stem, ok: false, ran: false, steps: [], error: `TIMEOUT after ${TIMEOUT_MS / 1000}s` });
    }, TIMEOUT_MS);
    child.stdout.on('data', (d: Buffer) => { out += d.toString('utf8'); });
    child.on('close', () => {
      clearTimeout(timer);
      const marker = '__BENCH_ROW__';
      const at = out.lastIndexOf(marker);
      if (at >= 0) {
        try {
          res({ file: basename(abs), ...(JSON.parse(out.slice(at + marker.length)) as Omit<Row, 'file'>) });
          return;
        } catch { /* 落到下面 */ }
      }
      res({ file: basename(abs), stem, ok: false, ran: false, steps: [], error: `worker exited ${child.exitCode}; no row` });
    });
  });
}

let nConv = 0, nRun = 0, nSkip = 0, idx = 0;
let cursor = 0;
const t0 = Date.now();

async function workerLoop(): Promise<void> {
  while (cursor < targets.length) {
    const abs = join(DIR, targets[cursor++]!);
    const file = basename(abs);
    if (done.has(file)) { nSkip++; continue; }
    const row = await runOne(abs, file.replace(/\.fcstd$/i, ''));
    appendFileSync(ROWS, `${JSON.stringify(row)}\n`);
    idx++;
    if (row.ok) nConv++;
    if (row.ran) nRun++;
    if (idx % 10 === 0 || idx === targets.length - nSkip) {
      const rate = ((Date.now() - t0) / 1000 / idx).toFixed(1);
      console.log(`[${idx}/${targets.length - nSkip}] converted=${nConv} ran=${nRun} (${rate}s/件)`);
    }
  }
}

await Promise.all(Array.from({ length: JOBS }, () => workerLoop()));

writeFileSync(join(OUT, 'summary.json'), `${JSON.stringify({
  dir: DIR,
  files: files.length,
  selected: selected.length,
  targets: targets.length,
  resumedSkip: nSkip,
  converted: nConv,
  ran: nRun,
  jobs: JOBS,
  elapsedSec: Math.round((Date.now() - t0) / 1000),
}, null, 2)}\n`);
console.log(`bench-sweep: converted=${nConv} ran=${nRun} skip(resume)=${nSkip} / ${targets.length}`);
