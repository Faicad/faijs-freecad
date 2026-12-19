/**
 * P0.5 unit tests — L3′ 认证制冻结加载（方案 §5.2，docs/plans/2026-12-18-…§9 KPI）：
 *
 *   - **未登记**的 `cad.import_brep` 仍被拒（政策松动只对已登记生效）；
 *   - 已登记（四元组完整 + 资产在容器 + sha256 相符）⇒ 放行；
 *   - sha256 与真实字节不符 ⇒ 拒（登记绑定发货资产）；
 *   - `assets/*.brp` 无登记背书 ⇒ 拒；
 *   - 有登记却无对应调用（死登记）⇒ 拒；
 *   - 账本把已登记对象标成 `L3-prime` 而非 `gap`。
 */
import { describe, it, expect } from 'vitest';
import {
  collectL3PrimeViolations, makeProvenance, isL3PrimeCertified, brepAssetLooksLoadable, sha256Hex,
} from './l3-prime.js';
import { checkParametricPurity, annotateParametricLevels } from './parametric-purity.js';
import type { CadCall } from './feature-translate.js';
import type { FaiMapping, ObjectMappingEntry } from './container.js';
import type { GenObjectResult } from './codegen.js';

/** 一份能通过静态可读性校验的假 `.brp`（CASCADE Topology V1 文本头 + 拓扑记录）。 */
function fakeBrp(tag: string): Uint8Array {
  return new TextEncoder().encode(
    `CASCADE Topology V1, (c) Matra-Datavision\nDBRep_DrawableShape\nCASCADE Topology V1\n${tag}\nSo\n1 1 0 0 0\n`,
  );
}

const BYTES = fakeBrp('Section.Shape.brp');

function mappingEntry(partial: Partial<ObjectMappingEntry> & { name: string }): ObjectMappingEntry {
  return { type: 'Part::Feature', disposition: 'translated', artifacts: [], ...partial };
}

function genOf(partial: Partial<GenObjectResult> & { name: string }): GenObjectResult {
  return { type: 'Part::Feature', calls: [], disposition: 'translated', ...partial };
}

function importCall(source: string, asset: string): CadCall {
  return { out: source, op: 'cad.import_brep', source, inputs: [], params: { asset } };
}

const MEMBER = 'assets/Section.Shape.brp';

describe('brepAssetLooksLoadable (§5.2 第 4 条静态自检)', () => {
  it('accepts a CASCADE Topology text asset', () => {
    expect(brepAssetLooksLoadable(BYTES)).toBe(true);
  });

  it('rejects empty and non-CASCADE input', () => {
    expect(brepAssetLooksLoadable(undefined)).toBe(false);
    expect(brepAssetLooksLoadable(new Uint8Array(0))).toBe(false);
    expect(brepAssetLooksLoadable(new TextEncoder().encode('not a brep at all'))).toBe(false);
  });
});

describe('collectL3PrimeViolations', () => {
  const base = { calls: [] as CadCall[], memberNames: [] as string[] };

  it('rejects an unregistered cad.import_brep (the policy relaxation is registration-scoped)', () => {
    const v = collectL3PrimeViolations({
      ...base,
      calls: [importCall('Section', 'Section.Shape')],
      memberNames: ['model/main.fai.js', MEMBER],
      mapping: { objects: [mappingEntry({ name: 'Section', reason: 'shape-asset' })] },
    });
    expect(v.some((x) => x.name === 'Section' && x.reason.includes('without L3-prime registration'))).toBe(true);
    // 同一份未登记事实在「发射点」与「容器成员」两侧各记一条（与 P1 旧口径一致，
    // 不归并成一条）。
    expect(v.filter((x) => x.reason.includes('without L3-prime registration')).length).toBe(2);
  });

  it('passes a registered frozen load whose asset shipped', () => {
    const entry = mappingEntry({
      name: 'Section',
      reason: 'shape-asset',
      parametricLevel: 'L3-prime',
      provenance: makeProvenance(MEMBER, BYTES, 'shape-asset', 'Part::Section'),
    });
    const v = collectL3PrimeViolations({
      ...base,
      calls: [importCall('Section', 'Section.Shape')],
      memberNames: ['model/main.fai.js', MEMBER],
      mapping: { objects: [entry] },
      memberBytes: () => BYTES,
    });
    expect(v).toEqual([]);
    expect(isL3PrimeCertified(entry)).toBe(true);
    expect(entry.provenance!.sha256).toBe(sha256Hex(BYTES));
    // 四元组的 L1/L2 陈述必须可核查，不是空话。
    expect(entry.provenance!.l1Attempt).toContain('Part::Section');
    expect(entry.provenance!.apiChecked).toContain('@faicad/faijs@0.50.2');
  });

  it('rejects a registration whose sha256 does not match the shipped bytes', () => {
    const entry = mappingEntry({
      name: 'Section',
      parametricLevel: 'L3-prime',
      provenance: makeProvenance(MEMBER, BYTES, 'shape-asset', 'Part::Section'),
    });
    const v = collectL3PrimeViolations({
      ...base,
      calls: [importCall('Section', 'Section.Shape')],
      memberNames: ['model/main.fai.js', MEMBER],
      mapping: { objects: [entry] },
      memberBytes: () => fakeBrp('tampered'),
    });
    expect(v.length).toBe(1);
    expect(v[0]!.reason).toContain('sha256 mismatch');
  });

  it('rejects a registered asset that is absent from the container', () => {
    const entry = mappingEntry({
      name: 'Section',
      parametricLevel: 'L3-prime',
      provenance: makeProvenance(MEMBER, BYTES, 'shape-asset', 'Part::Section'),
    });
    const v = collectL3PrimeViolations({
      ...base,
      calls: [importCall('Section', 'Section.Shape')],
      memberNames: ['model/main.fai.js'],
      mapping: { objects: [entry] },
    });
    expect(v.length).toBe(1);
    expect(v[0]!.reason).toContain('missing from container');
  });

  it('rejects an assets/*.brp member with no registration behind it', () => {
    const v = collectL3PrimeViolations({
      ...base,
      memberNames: ['model/main.fai.js', MEMBER],
      mapping: { objects: [mappingEntry({ name: 'Section', reason: 'shape-asset' })] },
    });
    expect(v.length).toBe(1);
    expect(v[0]!.name).toBe(MEMBER);
    expect(v[0]!.reason).toContain('without L3-prime registration');
  });

  it('rejects a dead registration (provenance without a matching call)', () => {
    const entry = mappingEntry({
      name: 'Section',
      parametricLevel: 'L3-prime',
      provenance: makeProvenance(MEMBER, BYTES, 'shape-asset', 'Part::Section'),
    });
    const v = collectL3PrimeViolations({
      ...base,
      memberNames: ['model/main.fai.js', MEMBER],
      mapping: { objects: [entry] },
    });
    expect(v.length).toBe(1);
    expect(v[0]!.reason).toContain('without a matching cad.import_brep call');
  });

  it('treats an incomplete four-tuple as unregistered', () => {
    const entry = mappingEntry({
      name: 'Section',
      parametricLevel: 'L3-prime',
      provenance: { asset: MEMBER, sha256: sha256Hex(BYTES), l1Attempt: '', l2Attempt: 'x', apiChecked: 'y' },
    });
    expect(isL3PrimeCertified(entry)).toBe(false);
    const v = collectL3PrimeViolations({
      ...base,
      calls: [importCall('Section', 'Section.Shape')],
      memberNames: ['model/main.fai.js'],
      mapping: { objects: [entry] },
    });
    expect(v.some((x) => x.reason.includes('without L3-prime registration'))).toBe(true);
  });
});

describe('checkParametricPurity / annotateParametricLevels (L3′)', () => {
  function inputWith(entry: ObjectMappingEntry, calls: CadCall[], memberNames: string[]) {
    return {
      calls,
      memberNames,
      modelTexts: ['const a = cad.box({});'],
      mapping: { objects: [entry] } satisfies FaiMapping,
      memberBytes: (m: string) => (m === MEMBER ? BYTES : undefined),
    };
  }

  it('passes a certified product end to end', () => {
    const entry = mappingEntry({
      name: 'Section',
      reason: 'shape-asset',
      parametricLevel: 'L3-prime',
      provenance: makeProvenance(MEMBER, BYTES, 'shape-asset', 'Part::Section'),
    });
    expect(checkParametricPurity(inputWith(entry, [importCall('Section', 'Section.Shape')], ['model/main.fai.js', MEMBER]))).toEqual([]);
    annotateParametricLevels({ objects: [entry] }, [genOf({ name: 'Section', calls: [importCall('Section', 'Section.Shape')] })]);
    expect(entry.parametricLevel).toBe('L3-prime');
  });

  it('still rejects an unregistered product (regression guard for the relaxation)', () => {
    const entry = mappingEntry({ name: 'Section', reason: 'shape-asset' });
    const violations = checkParametricPurity(inputWith(entry, [importCall('Section', 'Section.Shape')], ['model/main.fai.js']));
    expect(violations.length).toBeGreaterThan(0);
    expect(violations.some((v) => v.reason.includes('without L3-prime registration'))).toBe(true);
  });

  it('marks an unregistered shape-asset object as gap', () => {
    const entry = mappingEntry({ name: 'Section', reason: 'shape-asset' });
    annotateParametricLevels({ objects: [entry] }, [genOf({ name: 'Section', calls: [importCall('Section', 'Section.Shape')] })]);
    expect(entry.parametricLevel).toBe('gap');
  });
});
