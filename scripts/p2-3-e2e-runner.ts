/**
 * P2-3 端到端用例的子进程执行器。
 *
 * 背景：`Doors_windows` / `plastic_bottle` 的 convert+cliRun+STEP 实测
 * 12~15 分钟量级（occt-wasm 重负载）。vitest worker 在这么长的时间里事件循环
 * 被 wasm 占住，无法在 birpc 内部 60s 超时内应答主进程的 onTaskUpdate，产生
 * `[vitest-worker]: Timeout calling "onTaskUpdate"` 未处理错误，使整个
 * `npm test` 退出码为 1（尽管断言全过）。把重负载搬到独立子进程后，vitest
 * worker 只需 await 子进程退出、保持事件循环响应即可。
 *
 * 用法：node --import tsx scripts/p2-3-e2e-runner.ts <input.FCStd>
 */
import '@faicad/faijs';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { readZipEntries } from '@faicad/faijs/io/zip';
import { cliRun } from '@faicad/faijs/node';
import { convertFcstdFile } from '../src/convert.js';

async function main(): Promise<void> {
  const input = process.argv[2];
  if (!input) throw new Error('usage: p2-3-e2e-runner.ts <input.FCStd>');

  const summary = await convertFcstdFile(input);
  if (!summary.ok || !summary.zip) {
    // 与测试内联版本一致：转换非 gap-free 时不跑内核，只报告 disposition。
    console.log(`[runner] conversion not gap-free (ok=${summary.ok}); skip kernel run`);
    return;
  }

  const scratch = mkdtempSync(join(tmpdir(), 'p2-3-'));
  const members = readZipEntries(summary.zip);
  let mainPath: string | null = null;
  const assetsDir = join(scratch, 'assets');
  for (const [name, bytes] of members) {
    if (name.startsWith('model/') && name.endsWith('.faijs')) {
      const p = join(scratch, name.slice('model/'.length));
      mkdirSync(join(p, '..'), { recursive: true });
      writeFileSync(p, new TextDecoder().decode(bytes));
      if (!mainPath || p.endsWith('main.faijs')) mainPath = p;
    } else if (name.endsWith('.brp') || name.startsWith('assets/')) {
      mkdirSync(assetsDir, { recursive: true });
      const p = join(scratch, name.replace(/^assets\//, 'assets/'));
      mkdirSync(join(p, '..'), { recursive: true });
      writeFileSync(p, Buffer.from(bytes));
    }
  }
  if (!mainPath) throw new Error('container had no model/*.faijs');

  const outStep = join(scratch, 'out.step');
  const run = await cliRun(mainPath, outStep, { assetsDir });
  if (!run.ok) throw new Error(`cliRun failed: ${String((run as { error?: unknown }).error ?? '')}`);
  const size = readFileSync(outStep).length;
  if (!(size > 0)) throw new Error('STEP file empty');
  console.log(`[runner] run ok, STEP written: ${size} bytes`);
}

main().catch((err) => {
  console.error(err instanceof Error ? (err.stack ?? err.message) : String(err));
  process.exit(1);
});
