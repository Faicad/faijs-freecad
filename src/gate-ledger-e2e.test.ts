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
  it('certifies the solid document root when geometry matches and leaves no unproven emission', async () => {
    const summary = await convertFcstdFile(join(process.cwd(), 'fixtures/library/085.FCStd'));
    expect(summary.ok).toBe(true);
    if (!summary.ok) return;
    const zip = summary.zip instanceof Uint8Array
      ? summary.zip
      : new Uint8Array(summary.zip as unknown as ArrayBuffer);
    const files = unzipSync(zip);
    const mapping = JSON.parse(new TextDecoder().decode(files['mapping.json']!)) as {
      gateSummary?: { targets: number; certified: number; fallback: number; internal: number; unproven: number };
      objects: { name: string; parametricLevel?: string; equivalence?: { ok?: boolean } }[];
    };
    const gs = mapping.gateSummary;
    expect(gs).toBeDefined();
    expect(gs!.unproven).toBe(0);
    expect(gs!.targets).toBeGreaterThan(0);
    // N4 lifted: document roots enter the gate and may stay parametric.
    expect(gs!.certified).toBeGreaterThan(0);
    expect(gs!.fallback).toBe(0);
    expect(gs!.certified + gs!.fallback + gs!.internal).toBe(gs!.targets);
    const root = mapping.objects.find((o) => o.name === 'Extrude');
    expect(root?.parametricLevel).not.toBe('L3-prime');
    expect(root?.equivalence?.ok).toBe(true);
  });

  it('keeps internal parametric targets certified while failing members fall back to L3′', async () => {
    const summary = await convertFcstdFile(join(process.cwd(), 'fixtures/library2/085.FCStd'));
    expect(summary.ok).toBe(true);
    if (!summary.ok) return;
    const zip = summary.zip instanceof Uint8Array
      ? summary.zip
      : new Uint8Array(summary.zip as unknown as ArrayBuffer);
    const files = unzipSync(zip);
    const mapping = JSON.parse(new TextDecoder().decode(files['mapping.json']!)) as {
      gateSummary?: { targets: number; certified: number; fallback: number; internal: number; unproven: number };
      objects: { name: string; parametricLevel?: string }[];
    };
    const gs = mapping.gateSummary;
    expect(gs).toBeDefined();
    expect(gs!.unproven).toBe(0);
    expect(gs!.targets).toBeGreaterThan(0);
    expect(gs!.certified).toBeGreaterThan(0);
    expect(gs!.fallback).toBeGreaterThan(0);
    expect(gs!.certified + gs!.fallback + gs!.internal).toBe(gs!.targets);
    // Failing composite members still fail closed to L3′.
    expect(mapping.objects.find((o) => o.name === 'Pad003')?.parametricLevel).toBe('L3-prime');
  });
});