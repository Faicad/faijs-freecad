import { defineConfig } from 'vitest/config';
import { testFilesFor } from './vitest.groups';

export default defineConfig({
  test: {
    environment: 'node',
    include: testFilesFor('unit'),
    testTimeout: 300000,
    hookTimeout: 300000,
    setupFiles: ['scripts/vitest-faijs-entry.ts'],
  },
});