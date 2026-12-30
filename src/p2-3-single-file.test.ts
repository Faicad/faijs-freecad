import { describe, it, expect } from 'vitest';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { corpusRoot } from './corpus-root.js';

async function runSubprocess(args: string[]): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const child = spawn(process.execPath, ['--import', 'tsx', ...args], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => { stdout += String(d); });
  child.stderr.on('data', (d) => { stderr += String(d); });
  const code = await new Promise<number | null>((resolve) => child.on('exit', (c) => resolve(c)));
  return { code, stdout, stderr };
}

/**
 * P2-3 single-file acceptance (2026-09-24): prove the sweep/loft/helix
 * translation branch (committed in 8727eb2) actually handles REAL FreeCAD
 * documents — not just the synthetic fixtures in feature-translate.test.ts.
 *
 * The in-flight 10h re-baseline (fcstd-port/state/manifest.jsonl) runs against
 * the PUBLISHED faicad-faijs-0.15.1.tgz, which predates this commit, so it
 * cannot exercise P2-3. This test runs entirely from monorepo source: the
 * conversion path imports packages/faijs-freecad source (P2-3 live), while execution
 * goes through @faicad/faijs/node (core dist — sweep/loft/helix kernel ops
 * already shipped in 0.15.1, unaffected by this change).
 *
 * GOTCHA (same corpus-skip pattern as cli-smoke.test.ts): the corpus lives in
 * the external `<CORPUS_ROOT>` checkout (see corpus-root.ts); when absent the
 * suite skips instead of failing.
 */

// corpusRoot(): FAIJS_FCSTD_CORPUS first, else the in-repo fixtures/library.
const CORPUS = corpusRoot();
const TARGET_TYPES = new Set(['Part::Sweep', 'Part::Loft', 'Part::Helix']);

const CASES = [
  { name: 'Doors_windows', rel: join('Architectural Parts', 'Doors_Windows', 'Doors_windows.FCStd') },
  { name: 'plastic_bottle', rel: join('Generic objects', 'plastic_bottle.FCStd') },
];

function targetGaps(gaps: { name: string; type: string; reason: string }[]) {
  return gaps.filter((g) => TARGET_TYPES.has(g.type));
}
// A target-type gap is a P2-3 DISPATCH DEFECT only if the object was never
// recognized (type-not-whitelisted) — i.e. my property-name mapping was wrong
// for real documents. Every other reason means the dispatch correctly
// classified the object and only declined for a legitimate reason: an
// unsupported option (*-unsupported), a missing required sub-shape
// (sweep-missing-*), or an upstream dependency that was baked before it reached
// here (*-baked-upstream). Those are HONEST behaviour, not silent loss, and the
// user explicitly wanted them surfaced — not hidden behind a gap-free claim.
const DEFECT_REASON = 'type-not-whitelisted';
function defectGaps(gaps: { name: string; type: string; reason: string }[]) {
  return targetGaps(gaps).filter((g) => g.reason === DEFECT_REASON);
}
// Doors_windows 的 cliRun+STEP 实测约 10.5 分钟（2026-12-26，faijs 0.54 /
// occt-wasm 5.29，631,898ms），远超 vitest 默认 5 分钟；这是真实耗时、不是挂死，
// 显式放宽到 15 分钟，避免默认超时把通过判成失败。
const SLOW_TEST_TIMEOUT_MS = 15 * 60 * 1000;

describe.skipIf(!existsSync(CORPUS))('P2-3 single-file acceptance (real FreeCAD sweep/loft/helix)', () => {
  for (const c of CASES) {
    const file = join(CORPUS, c.rel);
    const available = existsSync(file);
    it.skipIf(!available)(`${c.name}: converts with target types recognized (no type-not-whitelisted gap)`, async () => {
      // Heavy conversion must also run in a child process: on slow machines a
      // single convertFcstdFile blocks the worker event loop past birpc's 60s
      // RPC timeout (same failure mode as the e2e test below).
      const runner = fileURLToPath(new URL('../scripts/p2-3-convert-runner.ts', import.meta.url));
      const { code, stdout, stderr } = await runSubprocess([runner, file]);
      expect(code, `p2-3 convert runner failed:\n${stderr.trimEnd()}`).toBe(0);
      const summaryLine = stdout
        .split(/\r?\n/)
        .reverse()
        .find((line) => line.startsWith('P2_3_SUMMARY '));
      expect(summaryLine, `missing P2_3_SUMMARY in runner output:\n${stdout}`).toBeDefined();
      const summary = JSON.parse(summaryLine!.slice('P2_3_SUMMARY '.length)) as {
        ok: boolean;
        counts: { translated: number; pythonBaked: number; preservedOnly: number };
        gaps: { name: string; type: string; reason: string }[];
      };
      // The core assertion for P2-3: none of the sweep/loft/helix objects fell
      // through to a translation gap BECAUSE THEY WERE UNRECOGNIZED. If my
      // dispatch property names were wrong for real documents, these would
      // appear here as type-not-whitelisted. Honest upstream bakes
      // (*-baked-upstream) and explicitly-unsupported options (*-unsupported)
      // are NOT defects — they prove the dispatch classified the object and only
      // declined for a legitimate reason. See defectGaps().
      const leaked = targetGaps(summary.gaps);
      if (leaked.length) {
        console.log(`[${c.name}] TARGET GAPS: ${JSON.stringify(leaked)}`);
      }
      const defects = defectGaps(summary.gaps);
      expect(defects, `target types unrecognized (P2-3 dispatch defect): ${JSON.stringify(defects)}`).toEqual([]);
      // They must have been counted as translated, not silently dropped.
      expect(summary.counts.translated).toBeGreaterThan(0);
      // Surface the full disposition so a human can see what else (if anything)
      // in the document is still a gap — that is unrelated to P2-3.
      console.log(`[${c.name}] ok=${summary.ok} translated=${summary.counts.translated} ` +
        `pythonBaked=${summary.counts.pythonBaked} preservedOnly=${summary.counts.preservedOnly} ` +
        `gapCount=${summary.gaps.length}` +
        (summary.gaps.length ? ` gapTypes=${JSON.stringify(summary.gaps.map((g) => g.type))}` : ''));
      // 与下面的端到端用例同口径：Doors_windows（1008 对象）单次转换实测可超
      // 默认 5 分钟（2026-12-29 并行负载下 359s），按 SLOW_TEST_TIMEOUT_MS 放宽，
      // 避免把真实耗时误判成超时失败。
    }, SLOW_TEST_TIMEOUT_MS);

    it.skipIf(!available)(
      `${c.name}: runs end-to-end (cliRun + STEP) when conversion is gap-free`,
      async () => {
        // 重负载（convert + cliRun + STEP，实测 10~15 分钟）放独立子进程执行：
        // vitest worker 若被长 wasm 负载占住事件循环，会在 birpc 内部 60s 超时后
        // 抛 `[vitest-worker]: Timeout calling "onTaskUpdate"` 未处理错误。详见
        // scripts/p2-3-e2e-runner.ts。
        const runner = fileURLToPath(new URL('../scripts/p2-3-e2e-runner.ts', import.meta.url));
        const { code, stdout, stderr } = await runSubprocess([runner, file]);
        if (stdout.trim()) console.log(stdout.trimEnd());
        expect(code, `p2-3 e2e runner failed:\n${stderr.trimEnd()}`).toBe(0);
      },
      SLOW_TEST_TIMEOUT_MS,
    );
  }
});
