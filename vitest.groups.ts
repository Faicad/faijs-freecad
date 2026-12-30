/**
 * Test-suite taxonomy shared by the vitest configs, `scripts/ci.ps1` stages
 * and `src/test-taxonomy.test.ts`.
 *
 * Rules (a file belongs to exactly one group):
 *   - `*.perf.test.ts`                 -> performance tests
 *   - `*-e2e.test.ts` or INTEGRATION_EXTRAS -> integration tests
 *     (real FCStd fixtures / full convert pipelines / CLI entry points)
 *   - everything else `src/**\/*.test.ts`  -> unit tests
 */
import { readdirSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url));

export type TestGroup = 'unit' | 'integration' | 'perf';

/**
 * Legacy integration suites whose filename does not carry the `-e2e` suffix.
 * Keep this list sorted; the taxonomy test asserts every entry still exists
 * and is classified as integration.
 */
export const INTEGRATION_EXTRAS: readonly string[] = [
  'src/cli-smoke.test.ts',
  'src/gate-coverage.test.ts',
  'src/n3-frozen-place.test.ts',
  'src/n4-root-policy.test.ts',
  'src/p2-3-single-file.test.ts',
  'src/sketch-empty-geoms-skip.test.ts',
  'src/to-fcstd/to-fcstd.test.ts',
];

function normalize(relPath: string): string {
  return relPath.split(sep).join('/').replace(/\\/g, '/');
}

export function classifyTestFile(relPath: string): TestGroup {
  const rel = normalize(relPath);
  if (rel.endsWith('.perf.test.ts')) return 'perf';
  if (rel.endsWith('-e2e.test.ts') || INTEGRATION_EXTRAS.includes(rel)) return 'integration';
  return 'unit';
}

export function listTestFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && entry.name.endsWith('.test.ts')) {
        out.push(normalize(relative(ROOT, full)));
      }
    }
  };
  walk(join(ROOT, 'src'));
  return out.sort();
}

export function testFilesFor(group: TestGroup): string[] {
  return listTestFiles().filter((f) => classifyTestFile(f) === group);
}