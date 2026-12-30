import { defineConfig } from 'vitest/config';
import { testFilesFor } from './vitest.groups';

export default defineConfig({
  test: {
    environment: 'node',
    include: testFilesFor('perf'),
    testTimeout: 300000,
    hookTimeout: 300000,
    // Performance tests measure wall-clock medians; keep files isolated in
    // their own worker so other suites do not contend for CPU.
    fileParallelism: false,
    setupFiles: ['scripts/vitest-faijs-entry.ts'],
  },
});