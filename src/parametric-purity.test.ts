/**
 * P1 unit tests — parametric purity gate + ledger annotation
 * (docs/plans/2026-11-11-forced-parametric-fcstd-plan.md §6 P1 验收)：
 *
 *   - 含 `cad.import_brep` 的 calls 必 FAIL；
 *   - `assets/*.brp` 成员必 FAIL；
 *   - `shape-asset`（含零调用变体）必 FAIL；
 *   - model 源码引用 `freecad/` 必 FAIL；
 *   - 纯参数化 + 空 assets 必 PASS；
 *   - L2 重建（profile / sketchOnPlane / contour.json）账本必带 `rebuilt` 标记。
 */
import { describe, it, expect } from 'vitest';
import { checkParametricPurity, annotateParametricLevels, BREPPENDENCY_FAMILY } from './parametric-purity.js';
import type { CadCall } from './feature-translate.js';
import type { FaiMapping, ObjectMappingEntry } from './container.js';
import type { GenObjectResult } from './codegen.js';

function call(op: string, source: string, extra: Record<string, unknown> = {}): CadCall {
  return { out: `v_${source}`, op, source, inputs: [], params: { ...extra } };
}

function mappingEntry(partial: Partial<ObjectMappingEntry> & { name: string }): ObjectMappingEntry {
  return {
    type: 'Part::Feature',
    disposition: 'translated',
    artifacts: [],
    ...partial,
  };
}

function mappingOf(...objects: ObjectMappingEntry[]): FaiMapping {
  return { objects };
}

function genOf(partial: Partial<GenObjectResult> & { name: string }): GenObjectResult {
  return {
    type: 'Part::Feature',
    calls: [],
    disposition: 'translated',
    ...partial,
  };
}

describe('checkParametricPurity (P1 G1 gate)', () => {
  it('passes a pure parametric product with empty assets', () => {
    const violations = checkParametricPurity({
      calls: [call('cad.createSketch', 'Sketch'), call('cad.extrude', 'Pad')],
      memberNames: ['model/main.faijs', 'manifest.json', 'mapping.json'],
      modelTexts: ['const a = cad.createSketch({}); const b = cad.extrude(a);'],
      mapping: mappingOf(mappingEntry({ name: 'Sketch' }), mappingEntry({ name: 'Pad' })),
    });
    expect(violations).toEqual([]);
  });

  it('fails when the call plan emits cad.import_brep', () => {
    const violations = checkParametricPurity({
      calls: [
        call('cad.createSketch', 'Sketch'),
        call('cad.import_brep', 'PartShape', { asset: 'PartShape' }),
      ],
      memberNames: ['model/main.faijs'],
      modelTexts: ['const a = cad.createSketch({}); const b = cad.import_brep({ asset: "PartShape" });'],
      mapping: mappingOf(mappingEntry({ name: 'Sketch' })),
    });
    expect(violations.length).toBe(1);
    expect(violations[0]!.name).toBe('PartShape');
    expect(violations[0]!.reason.startsWith(`${BREPPENDENCY_FAMILY}:`)).toBe(true);
    expect(violations[0]!.reason).toContain('cad.import_brep');
  });

  it('fails when assets/ carries a .brp member (E2)', () => {
    const violations = checkParametricPurity({
      calls: [call('cad.box', 'Box')],
      memberNames: ['model/main.faijs', 'assets/PartShape.brp'],
      modelTexts: ['const a = cad.box({});'],
      mapping: mappingOf(mappingEntry({ name: 'Box' })),
    });
    expect(violations.length).toBe(1);
    expect(violations[0]!.name).toBe('assets/PartShape.brp');
    expect(violations[0]!.reason).toContain('assets/*.brp');
  });

  it('fails a zero-call shape-asset object (E7 Part::Feature variant)', () => {
    const violations = checkParametricPurity({
      calls: [call('cad.box', 'Box')],
      memberNames: ['model/main.faijs'],
      modelTexts: ['const a = cad.box({});'],
      mapping: mappingOf(
        mappingEntry({ name: 'Box' }),
        mappingEntry({ name: 'FrozenPart', reason: 'shape-asset' }),
      ),
    });
    expect(violations.length).toBe(1);
    expect(violations[0]!.name).toBe('FrozenPart');
    expect(violations[0]!.reason).toContain('shape-asset');
  });

  it('does not double-report an object that is both an import_brep source and a shape-asset', () => {
    const violations = checkParametricPurity({
      calls: [call('cad.import_brep', 'FrozenPart', { asset: 'FrozenPart' })],
      memberNames: ['model/main.faijs'],
      modelTexts: ['const a = cad.import_brep({ asset: "FrozenPart" });'],
      mapping: mappingOf(mappingEntry({ name: 'FrozenPart', reason: 'shape-asset' })),
    });
    expect(violations.length).toBe(1);
  });

  it('fails when a model source references the freecad/ shadow (E1 backstop)', () => {
    const violations = checkParametricPurity({
      calls: [call('cad.box', 'Box')],
      memberNames: ['model/main.faijs'],
      modelTexts: ['const t = read("freecad/PartShape.brp");'],
      mapping: mappingOf(mappingEntry({ name: 'Box' })),
    });
    expect(violations.length).toBe(1);
    expect(violations[0]!.reason).toContain('freecad/');
  });

  it('fails when the emitted source carries import_brep beyond the call plan', () => {
    const violations = checkParametricPurity({
      calls: [call('cad.box', 'Box')],
      memberNames: ['model/main.faijs'],
      modelTexts: ['const a = cad.box({}); const b = cad.import_brep({ asset: "Sneaky" });'],
      mapping: mappingOf(mappingEntry({ name: 'Box' })),
    });
    expect(violations.length).toBe(1);
    expect(violations[0]!.reason).toContain('beyond call plan');
  });

  // 2026-12-29（P3-1 回归修复 qq/齿轮）：多 Body 文档的 `model/*.faijs` 模块会
  // 逐字 re-emit 它消费的共享 import_brep 语句（带各自不同的 `// sN` 尾注释）。
  // E1 兜底按语句去重后计数：同一条计划内 import 跨模块重复不得误报。
  it('does not flag a planned import_brep statement re-emitted verbatim across modules', () => {
    const violations = checkParametricPurity({
      calls: [call('cad.import_brep', 'FrozenPart', { asset: 'PartShape' })],
      memberNames: ['model/main.faijs', 'model/Body001.faijs', 'model/Body002.faijs'],
      modelTexts: [
        'let FrozenPart = cad.import_brep({ asset: "PartShape" }); // s0 FrozenPart\n',
        'let FrozenPart = cad.import_brep({ asset: "PartShape" }); // s0 FrozenPart\nlet Body001_out = cad.box({}); // s1\n',
        'let FrozenPart = cad.import_brep({ asset: "PartShape" }); // s1 FrozenPart\n',
      ],
      mapping: mappingOf(mappingEntry({ name: 'FrozenPart', reason: 'shape-asset' })),
    });
    // 未登记 L3′ 的 import 仍按对象记违规（collectL3PrimeViolations），但不得
    // 因跨模块重复出现而再报产品级 `beyond call plan`。
    expect(violations.every((v) => !v.reason.includes('beyond call plan'))).toBe(true);
  });
});

describe('annotateParametricLevels (P1 ledger marking)', () => {
  it('marks L2 rebuild ops as rebuilt and native parametric as native', () => {
    const mapping = mappingOf(
      mappingEntry({ name: 'DraftWire' }),
      mappingEntry({ name: 'Sketch', type: 'Sketcher::SketchObject' }),
      mappingEntry({ name: 'Pad', type: 'PartDesign::Pad' }),
    );
    annotateParametricLevels(mapping, [
      genOf({ name: 'DraftWire', calls: [call('cad.sketchOnPlane', 'DraftWire')] }),
      genOf({ name: 'Sketch', type: 'Sketcher::SketchObject', calls: [call('cad.createSketch', 'Sketch')] }),
      genOf({ name: 'Pad', type: 'PartDesign::Pad', calls: [call('cad.extrude', 'Pad')] }),
    ]);
    expect(mapping.objects[0]!.parametricLevel).toBe('rebuilt');
    expect(mapping.objects[1]!.parametricLevel).toBe('native');
    expect(mapping.objects[2]!.parametricLevel).toBe('native');
  });

  it('marks contour-asset-backed sketches as rebuilt', () => {
    const mapping = mappingOf(
      mappingEntry({
        name: 'Sketch',
        type: 'Sketcher::SketchObject',
        artifacts: ['assets/Sketch.contour.json'],
      }),
    );
    annotateParametricLevels(mapping, [genOf({ name: 'Sketch', type: 'Sketcher::SketchObject' })]);
    expect(mapping.objects[0]!.parametricLevel).toBe('rebuilt');
  });

  it('marks shape-asset objects as gap and preserved-only as datum', () => {
    const mapping = mappingOf(
      mappingEntry({ name: 'FrozenPart', reason: 'shape-asset' }),
      mappingEntry({ name: 'Origin', type: 'App::Origin', disposition: 'preserved-only', reason: 'datum' }),
    );
    annotateParametricLevels(mapping, [
      genOf({ name: 'FrozenPart', calls: [call('cad.import_brep', 'FrozenPart')] }),
      genOf({ name: 'Origin', type: 'App::Origin', disposition: 'preserved-only', reason: 'datum' }),
    ]);
    expect(mapping.objects[0]!.parametricLevel).toBe('gap');
    expect(mapping.objects[1]!.parametricLevel).toBe('datum');
  });

  it('leaves python-baked and skipped-empty unmarked in P1', () => {
    const mapping = mappingOf(
      mappingEntry({ name: 'PyFeature', disposition: 'python-baked', reason: 'python-opaque' }),
      mappingEntry({ name: 'EmptySketch', disposition: 'skipped-empty', reason: 'sketch-empty-geoms' }),
    );
    annotateParametricLevels(mapping, []);
    expect(mapping.objects[0]!.parametricLevel).toBeUndefined();
    expect(mapping.objects[1]!.parametricLevel).toBeUndefined();
  });
});

describe('checkParametricPurity (P3-1 gate coverage assertion)', () => {
  const CERTIFIED = { ok: true } as ObjectMappingEntry['equivalence'];

  function purityInput(mapping: FaiMapping) {
    return {
      calls: [call('cad.createSketch', 'Sketch'), call('cad.extrude', 'Pad')],
      memberNames: ['model/main.fai.js', 'manifest.json', 'mapping.json'],
      modelTexts: [],
      mapping,
    };
  }

  it('ignores archives without a gate ledger (pre-P3 output)', () => {
    const mapping = mappingOf(mappingEntry({ name: 'Pad', parametricLevel: 'native' }));
    expect(checkParametricPurity(purityInput(mapping))).toEqual([]);
  });

  it('asserts unproven_param_emissions = 0 over the ledger', () => {
    // 一个 native 发射既无证书又无覆盖标注 → 必须被抓出。
    const mapping = mappingOf(
      mappingEntry({ name: 'Pad', parametricLevel: 'native' }),
      mappingEntry({ name: 'Body', parametricLevel: 'native', equivalence: CERTIFIED }),
      // 草图走 sketch2d 保真阶梯，不进 solid 门覆盖口径。
      mappingEntry({ name: 'Sketch', type: 'Sketcher::SketchObject', parametricLevel: 'native' }),
    );
    mapping.gateSummary = { targets: 1, certified: 1, fallback: 0, internal: 0, unproven: 0 };
    const violations = checkParametricPurity(purityInput(mapping));
    expect(violations).toHaveLength(1);
    expect(violations[0]!.name).toBe('Pad');
    expect(violations[0]!.reason.startsWith('gate-coverage: uncertified-parametric-emission')).toBe(true);
  });

  it('accepts a fully covered ledger (certified / consumer-root / not-gate-target)', () => {
    const mapping = mappingOf(
      mappingEntry({ name: 'Pad', parametricLevel: 'native', equivalence: CERTIFIED }),
      mappingEntry({ name: 'Internal', parametricLevel: 'rebuilt', gateCoverage: 'consumer-root' }),
      mappingEntry({ name: 'Surface', parametricLevel: 'rebuilt', gateCoverage: 'not-gate-target' }),
    );
    mapping.gateSummary = { targets: 2, certified: 1, fallback: 0, internal: 1, unproven: 0 };
    expect(checkParametricPurity(purityInput(mapping))).toEqual([]);
  });

  it('flags a non-zero unproven bucket even when no object is individually named', () => {
    const mapping = mappingOf(
      mappingEntry({ name: 'Pad', parametricLevel: 'native', equivalence: CERTIFIED }),
    );
    mapping.gateSummary = { targets: 2, certified: 1, fallback: 0, internal: 0, unproven: 1 };
    const violations = checkParametricPurity(purityInput(mapping));
    expect(violations.map((v) => v.reason)).toContainEqual(
      expect.stringContaining('gate-coverage: ledger-invariant-violated'),
    );
  });
});
