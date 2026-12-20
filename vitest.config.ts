import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    testTimeout: 300000,
    hookTimeout: 300000,
    // 先按安全顺序加载 @faicad/faijs 根入口，规避 0.51.2 发布包的循环初始化
    // TDZ（详见 scripts/vitest-faijs-entry.ts）。上游修复后删除即可。
    setupFiles: ['scripts/vitest-faijs-entry.ts'],
  },
});
