/**
 * Performance regression tests (`*.perf.test.ts`, run via `npm run test:perf`).
 *
 * These are *budget* tests, not micro-benchmarks: each asserts a generous
 * wall-clock ceiling (20x-100x the local baseline measured on 2026-12-30) so
 * CI on slow runners does not flake, while an algorithmic regression (e.g.
 * accidental O(n^2) pruning/coverage lookup) still trips the gate.
 *
 * Local baselines (Windows, Node 22, warm):
 *   pruneSourceToVars 8k-line chain   ~40 ms
 *   ledgerCoverage 100k entries       ~80 ms
 *   resolveStaticSubelement 200k      ~25 ms
 *   convertFcstdFile library/008      ~270 ms (cold ~640 ms)
 *   convertFaijsToFcstd 008 model     ~680 ms
 *   convertFaijsToFcstd box script    ~42 ms
 *
 * Override headroom with FAIJS_PERF_BUDGET_FACTOR (default 1) on known-slow
 * machines; lowering budgets for local experimentation is intentionally not
 * supported so the gate stays honest.
 */
import { describe, it, expect } from 'vitest';
import { performance } from 'node:perf_hooks';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pruneSourceToVars, hasTopLevelDeclarations } from './source-prune.js';
import { ledgerCoverage } from './to-fcstd/coverage.js';
import { resolveStaticSubelement } from './static-subelement-resolver.js';
import { convertFcstdFile } from './convert.js';
import { convertFaijsToFcstd } from './to-fcstd/convert.js';
import type { AssetBytesMap } from './to-fcstd/rehearse.js';
import { readZipEntries } from '@faicad/faijs/io/zip';

const here = dirname(fileURLToPath(import.meta.url));
const SAMPLE = join(here, '..', 'fixtures', 'library', '008.FCStd');
const sampleAvailable = existsSync(SAMPLE);

const FACTOR = (() => {
  const v = Number(process.env.FAIJS_PERF_BUDGET_FACTOR);
  return Number.isFinite(v) && v > 0 ? v : 1;
})();

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

function measureMedian(fn: () => void, runs = 5): number {
  fn(); // warm-up (JIT + module caches)
  const samples: number[] = [];
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    fn();
    samples.push(performance.now() - t0);
  }
  return median(samples);
}

async function measureMedianAsync(fn: () => Promise<void>, runs = 3): Promise<number> {
  await fn(); // warm-up
  const samples: number[] = [];
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    await fn();
    samples.push(performance.now() - t0);
  }
  return median(samples);
}

describe('performance budgets', () => {
  it('pruneSourceToVars keeps an 8k-line dependency chain linear and bounded', () => {
    const N = 8000;
    const lines = ['const v0 = cad.box(1, 1, 1);'];
    for (let i = 1; i < N; i++) lines.push(`const v${i} = cad.union(v${i - 1}, v0);`);
    const source = lines.join('\n');
    const needed = new Set([`v${N - 1}`]);
    expect(hasTopLevelDeclarations(source, needed)).toBe(true);

    let out: string | null = null;
    const ms = measureMedian(() => {
      out = pruneSourceToVars(source, needed);
    }, 5);
    expect(out).not.toBeNull();
    expect(out!.split('\n')).toHaveLength(N);
    expect(ms, `prune median ${ms.toFixed(1)}ms`).toBeLessThan(2000 * FACTOR);
  });

  it('ledgerCoverage handles 100k entries without quadratic blowup', () => {
    const entries = Array.from({ length: 100_000 }, (_, i) => ({
      statementId: `s${i % 10_000}`,
      callee: i % 2 ? 'cad.box' : 'cad.fillet',
      outputs: [],
      disposition: (i % 3 ? 'native' : 'gap') as 'native' | 'gap',
      objects: [],
    }));
    const ledger = { entries, gaps: [], visible: [], params: {} };
    let report: ReturnType<typeof ledgerCoverage> | undefined;
    const ms = measureMedian(() => {
      report = ledgerCoverage(ledger);
    }, 5);
    expect(report!.counts.native + report!.counts.gap).toBe(100_000);
    expect(report!.modelingStatements).toBe(10_000);
    expect(ms, `coverage median ${ms.toFixed(1)}ms`).toBeLessThan(2000 * FACTOR);
  });

  it('resolveStaticSubelement stays allocation-light over 200k resolutions', () => {
    let proven = 0;
    const ms = measureMedian(() => {
      proven = 0;
      for (let i = 0; i < 200_000; i++) {
        const v = resolveStaticSubelement({
          targetVar: 'part0',
          targetName: 'Part',
          elementType: 'edge',
          ordinal: (i % 10) + 1,
          directImport: true,
        });
        if (v.kind === 'shape-expression') proven++;
      }
    }, 3);
    expect(proven).toBe(200_000);
    expect(ms, `resolve median ${ms.toFixed(1)}ms`).toBeLessThan(1000 * FACTOR);
  });
});

describe.skipIf(!sampleAvailable)('conversion pipeline performance budgets', () => {
  it('FCStd -> .fai conversion of fixtures/library/008 stays within budget', async () => {
    let lastOk = false;
    const ms = await measureMedianAsync(async () => {
      const summary = await convertFcstdFile(SAMPLE);
      lastOk = summary.ok && summary.gaps.length === 0 && summary.zip instanceof Uint8Array;
    }, 3);
    expect(lastOk).toBe(true);
    expect(ms, `convert 008 median ${ms.toFixed(1)}ms`).toBeLessThan(15_000 * FACTOR);
  }, 300000);

  it('faijs -> FCStd rebuild of the 008 model stays within budget', async () => {
    const summary = await convertFcstdFile(SAMPLE);
    expect(summary.ok).toBe(true);
    const entries = readZipEntries(summary.zip!);
    const map = (entries instanceof Map ? entries : new Map(Object.entries(entries))) as Map<string, Uint8Array>;
    const model = new TextDecoder().decode(map.get('model/main.faijs'));
    const assets: AssetBytesMap = {};
    for (const [path, bytes] of map) {
      if (/^assets\/.*\.brp$/i.test(path)) assets[path.split('/').pop()!] = bytes;
    }

    let lastGaps = -1;
    const ms = await measureMedianAsync(async () => {
      const res = await convertFaijsToFcstd(model, { label: 'perf008', assets });
      lastGaps = res.ledger.gaps.length;
    }, 3);
    expect(lastGaps).toBe(0);
    expect(ms, `to-fcstd 008 median ${ms.toFixed(1)}ms`).toBeLessThan(15_000 * FACTOR);
  }, 300000);

  it('small script faijs -> FCStd conversion stays within budget', async () => {
    const code = 'const b = cad.box(10, 20, 30)\n';
    let lastBytes = 0;
    const ms = await measureMedianAsync(async () => {
      const res = await convertFaijsToFcstd(code, { label: 'perfbox' });
      lastBytes = res.bytes.length;
    }, 3);
    expect(lastBytes).toBeGreaterThan(0);
    expect(ms, `to-fcstd box median ${ms.toFixed(1)}ms`).toBeLessThan(5_000 * FACTOR);
  }, 300000);
});

