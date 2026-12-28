import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { unzipSync } from 'fflate';
import { convertFcstdFile } from './convert.js';
import { checkGateLedgerInvariants } from './gate-coverage.js';
import type { FaiMapping } from './container.js';

/**
 * N4 lifted（2026-12-28）：文档根 / 复合成员不再无条件冻结为 L3′，而是与
 * 其它有保存态的形状对象一样进入同核等价门：通过证书 → 保留参数化；
 * 失败 → 静态回退 L3′（保证 fail-closed）。
 */
describe('N4 lifted: roots are certified by the conversion-time equivalence gate', () => {
  it('library/012 root Body stays parametric with zero import_brep and ledger invariants hold', async () => {
    const summary = await convertFcstdFile(join(process.cwd(), 'fixtures/library/012.FCStd'));
    expect(summary.ok).toBe(true);
    if (!summary.ok) return;
    const zip = summary.zip instanceof Uint8Array
      ? summary.zip
      : new Uint8Array(summary.zip as unknown as ArrayBuffer);
    const files = unzipSync(zip);
    const mapping = JSON.parse(new TextDecoder().decode(files['mapping.json']!)) as FaiMapping;
    const root = mapping.objects.find((o) => o.name === 'Body');
    expect(root).toBeDefined();
    expect(root!.parametricLevel).not.toBe('L3-prime');
    expect(root!.parametricLevel).not.toBe('rebuilt');
    expect(mapping.objects.some((o) => o.parametricLevel === 'L3-prime')).toBe(false);
    expect(mapping.gateSummary?.certified ?? 0).toBeGreaterThan(0);
    expect(mapping.gateSummary?.fallback ?? 0).toBe(0);
    expect(mapping.gateSummary?.unproven).toBe(0);
    expect(checkGateLedgerInvariants(mapping)).toEqual([]);
    const modelText = Object.entries(files)
      .filter(([k]) => /^model\/.*\.faijs$/.test(k))
      .map(([, v]) => new TextDecoder().decode(v))
      .join('\n');
    expect(modelText).not.toMatch(/cad\.import_brep\(/);
  });
});