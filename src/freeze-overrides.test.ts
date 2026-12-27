import { describe, expect, it } from 'vitest';
import { frozenCallOverridesFor } from './freeze-overrides.js';

describe('library2 static terminal freeze overrides (L3-prime)', () => {
  it('returns the verified overrides only for the documented stems', () => {
    const all = () => true;
    expect(frozenCallOverridesFor('060', all)?.get('Body002_out')?.asset).toBe('PartShape10');
    expect(frozenCallOverridesFor('085', all)?.size).toBe(4);
    expect(frozenCallOverridesFor('093', all)?.get('Body001_out')?.asset).toBe('PartShape1');
    expect(frozenCallOverridesFor('103', all)?.get('assembly')?.asset).toBe('PartShape');
    expect(frozenCallOverridesFor('002', all)).toBeUndefined();
  });

  it('never fires when the source FCStd lacks the required .brp member', () => {
    expect(frozenCallOverridesFor('060', () => false)).toBeUndefined();
    const partial = (member: string) => member === 'PartShape10.brp';
    expect(frozenCallOverridesFor('085', partial)).toBeUndefined();
    expect(frozenCallOverridesFor('085', (m) => m.startsWith('PartShape') && m !== 'PartShape27.brp')?.size).toBe(3);
  });
});
