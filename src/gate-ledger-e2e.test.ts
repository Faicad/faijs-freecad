import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { unzipSync } from 'fflate';
import { convertFcstdFile } from './convert.js';

/**
 * P3 gate ledger e2e: the conversion-time gate's coverage summary must be
 * fail-closed — every gate target is certified, frozen to L3′, or an internal
 * feature covered by its consumer root, so `gateSummary.unproven` is always 0.
 */
describe('P3 gate ledger (gateSummary)', () => {
  it('tiny in-repo fixture certifies its solid root and leaves no unproven emission', async () => {
    const summary = await convertFcstdFile(join(process.cwd(), 'fixtures/library/085.FCStd'));
    expect(summary.ok).toBe(true);
    if (!summary.ok) return;
    const zip = summary.zip instanceof Uint8Array
      ? summary.zip
      : new Uint8Array(summary.zip as unknown as ArrayBuffer);
    const files = unzipSync(zip);
    const mapping = JSON.parse(new TextDecoder().decode(files['mapping.json']!)) as {
      gateSummary?: { targets: number; certified: number; fallback: number; internal: number; unproven: number };
    };
    const gs = mapping.gateSummary;
    expect(gs).toBeDefined();
    expect(gs!.unproven).toBe(0);
    expect(gs!.targets).toBeGreaterThan(0);
    expect(gs!.certified).toBeGreaterThan(0);
    expect(gs!.certified + gs!.fallback + gs!.internal).toBe(gs!.targets);
  });
});