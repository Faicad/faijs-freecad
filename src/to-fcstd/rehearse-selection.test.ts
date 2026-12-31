import { describe, expect, it } from 'vitest';
import {
  estimateCompoundCloneDepth,
  isNativeRehearsalPayloadWithinLimits,
  NATIVE_REHEARSAL_MAX_ASSET_BYTES,
  NATIVE_REHEARSAL_MAX_CODE_CHARS,
} from './rehearse.js';

describe('native rehearsal payload selection', () => {
  it('accepts ordinary source and asset payloads', () => {
    expect(isNativeRehearsalPayloadWithinLimits('cad.box(10, 10, 10)')).toBe(true);
    expect(isNativeRehearsalPayloadWithinLimits('cad.box(10, 10, 10)', {
      part: new Uint8Array(1024),
    })).toBe(true);
  });

  it('rejects oversized source before execution', () => {
    expect(isNativeRehearsalPayloadWithinLimits('x'.repeat(NATIVE_REHEARSAL_MAX_CODE_CHARS))).toBe(true);
    expect(isNativeRehearsalPayloadWithinLimits('x'.repeat(NATIVE_REHEARSAL_MAX_CODE_CHARS + 1))).toBe(false);
  });

  it('rejects oversized total asset bytes before execution', () => {
    const half = new Uint8Array(NATIVE_REHEARSAL_MAX_ASSET_BYTES / 2);
    expect(isNativeRehearsalPayloadWithinLimits('code', { a: half, b: half })).toBe(true);
    expect(isNativeRehearsalPayloadWithinLimits('code', {
      a: half,
      b: new Uint8Array(half.byteLength + 1),
    })).toBe(false);
  });

  it('keeps 014-like payload on native and routes 015-like payload to node', () => {
    const code014 = 'x'.repeat(120_358);
    const assets014 = { part: new Uint8Array(9_221_793) };
    expect(isNativeRehearsalPayloadWithinLimits(code014, assets014)).toBe(true);

    const code015 = 'x'.repeat(92_520);
    const assets015 = { part: new Uint8Array(26_000_000) };
    expect(isNativeRehearsalPayloadWithinLimits(code015, assets015)).toBe(false);
  });

  it('routes deeply nested compound clones (050/051-like) to node while keeping depth<=2 native (014-like)', () => {
    const depth2 = [
      'let A = cad.import_brep({ asset: "A" });',
      'let C1 = cad.compound({ members: [cad.clone(A)] });',
      'let C2 = cad.compound({ members: [cad.clone(C1)] });',
    ].join('\n');
    expect(estimateCompoundCloneDepth(depth2)).toBe(2);
    expect(isNativeRehearsalPayloadWithinLimits(depth2)).toBe(true);

    const depth3 = [
      depth2,
      'let C3 = cad.compound({ members: [cad.clone(C2)] });',
    ].join('\n');
    expect(estimateCompoundCloneDepth(depth3)).toBe(3);
    expect(isNativeRehearsalPayloadWithinLimits(depth3)).toBe(false);
  });
});
