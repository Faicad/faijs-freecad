import { describe, it, expect } from 'vitest';
import { existsSync } from 'node:fs';
import { classifyTestFile, listTestFiles, testFilesFor, INTEGRATION_EXTRAS } from '../vitest.groups.js';

describe('test taxonomy (unit / integration / performance partition)', () => {
  it('classifies every test file into exactly one group with no overlap', () => {
    const files = listTestFiles();
    expect(files.length).toBeGreaterThan(50);
    const buckets = { unit: [] as string[], integration: [] as string[], perf: [] as string[] };
    for (const f of files) buckets[classifyTestFile(f)].push(f);
    expect(buckets.unit.length + buckets.integration.length + buckets.perf.length).toBe(files.length);
    // Group selectors return disjoint sets whose union is every test file.
    const unit = new Set(testFilesFor('unit'));
    const integration = new Set(testFilesFor('integration'));
    const perf = new Set(testFilesFor('perf'));
    for (const f of files) {
      const hits = [unit.has(f), integration.has(f), perf.has(f)].filter(Boolean).length;
      expect(hits, f).toBe(1);
    }
    expect(perf.size).toBeGreaterThan(0);
    expect(integration.size).toBeGreaterThan(0);
  });

  it('routes by naming convention and documented legacy extras', () => {
    expect(classifyTestFile('src/foo.test.ts')).toBe('unit');
    expect(classifyTestFile('src/foo-e2e.test.ts')).toBe('integration');
    expect(classifyTestFile('src/foo.perf.test.ts')).toBe('perf');
    expect(classifyTestFile('src/to-fcstd/to-fcstd.test.ts')).toBe('integration');
    expect(classifyTestFile('src/rebuild/wire-rebuild.test.ts')).toBe('unit');
    expect(classifyTestFile('src/convert.perf.test.ts')).toBe('perf');
  });

  it('every INTEGRATION_EXTRAS entry exists and is classified as integration', () => {
    for (const rel of INTEGRATION_EXTRAS) {
      expect(existsSync(new URL(`../${rel}`, import.meta.url)), rel).toBe(true);
      expect(classifyTestFile(rel), rel).toBe('integration');
    }
  });
});