import { describe, expect, it } from 'vitest';
import {
  computeCompoundFilterPlans,
  isCompoundFilterProxy,
  readCompoundFilterState,
  resolveCompoundFilterSelection,
  type CompoundFilterPlan,
  type CompoundFilterPlanKernel,
} from './compound-filter.js';
import type { FcstdDocument, FcstdObject, FcstdProperty } from './document.js';
import { translateObject } from './feature-translate.js';
import { crossKernelPolicyForReason } from './equivalence-gate.js';

function prop(name: string, attrs: Record<string, string> = {}, children: FcstdProperty[] = []): FcstdProperty {
  return { name, type: '', tagName: name, children, attributes: attrs };
}

function obj(name: string, type: string, properties: [string, FcstdProperty][]): FcstdObject {
  return { name, type, properties: new Map(properties) };
}

function baseShape(name: string, brpFile: string): FcstdObject {
  return obj(name, 'Part::Feature', [
    ['Shape', prop('Shape', {}, [prop('Part', { file: brpFile }, [])])],
  ]);
}

function cfObject(name: string, baseName: string, items: string, filterType = 'specific items', invert = 'false'): FcstdObject {
  return obj(name, 'Part::FeaturePython', [
    ['Proxy', prop('Proxy', {}, [prop('Python', { module: 'CompoundTools.CompoundFilter', class: '_CompoundFilter' }, [])])],
    ['Base', prop('Base', {}, [prop('Link', { value: baseName }, [])])],
    ['FilterType', prop('FilterType', {}, [prop('Enum', { value: filterType }, [])])],
    ['items', prop('items', {}, [prop('String', { value: items }, [])])],
    ['Invert', prop('Invert', {}, [prop('Bool', { value: invert }, [])])],
    ['Shape', prop('Shape', {}, [prop('Part', { file: `${name}.brp` }, [])])],
  ]);
}

function docOf(objects: FcstdObject[]): FcstdDocument {
  return {
    objects,
    typeIndex: new Map(objects.map((o) => [o.name, o.type])),
    meta: new Map(),
  };
}

/** 可编程假内核：每个 handle 记录类型/直接子件/递归子件表。 */
interface FakeShape {
  type: string;
  children?: number[];
  subs?: Record<string, number[]>;
}

function fakeKernel(shapes: Record<number, FakeShape>, fromBrep: Record<string, number>): CompoundFilterPlanKernel {
  return {
    fromBREP(text: string) {
      const h = fromBrep[text];
      if (h === undefined) throw new Error(`unknown brep ${text}`);
      return h;
    },
    getSubShapes(h: number, kind: string) {
      return shapes[h]?.subs?.[kind] ?? [];
    },
    iterShapes(h: number) {
      return shapes[h]?.children ?? [];
    },
    getShapeType(h: number) {
      return shapes[h]?.type ?? 'unknown';
    },
    release() { /* no-op */ },
  };
}

function members(entries: Record<string, string>): Map<string, Uint8Array> {
  const enc = new TextEncoder();
  return new Map(Object.entries(entries).map(([k, v]) => [k, enc.encode(v)]));
}

describe('CompoundFilter proxy/state parsing', () => {
  it('recognizes only Part::FeaturePython + CompoundTools.CompoundFilter._CompoundFilter', () => {
    const cf = cfObject('CF', 'Base', '0');
    expect(isCompoundFilterProxy(cf)).toBe(true);
    expect(readCompoundFilterState(cf)).toEqual({
      filterType: 'specific items',
      itemsRaw: '0',
      invert: false,
      baseName: 'Base',
    });
    expect(isCompoundFilterProxy(obj('CF2', 'Part::Feature', []))).toBe(false);
    const otherProxy = obj('CF3', 'Part::FeaturePython', [
      ['Proxy', prop('Proxy', {}, [prop('Python', { module: 'Draft', class: 'Clone' }, [])])],
    ]);
    expect(isCompoundFilterProxy(otherProxy)).toBe(false);
  });

  it('reads FilterType Integer+CustomEnumList serialization', () => {
    const cf = obj('CF', 'Part::FeaturePython', [
      ['Proxy', prop('Proxy', {}, [prop('Python', { module: 'CompoundTools.CompoundFilter', class: '_CompoundFilter' }, [])])],
      ['Base', prop('Base', {}, [prop('Link', { value: 'Base' }, [])])],
      ['FilterType', prop('FilterType', {}, [
        prop('Integer', { value: '1', CustomEnum: 'true' }, []),
        prop('CustomEnumList', {}, [
          prop('Enum', { value: 'bypass' }, []),
          prop('Enum', { value: 'specific items' }, []),
        ]),
      ])],
      ['items', prop('items', {}, [prop('String', { value: '1' }, [])])],
      ['Invert', prop('Invert', {}, [prop('Bool', { value: 'false' }, [])])],
    ]);
    expect(readCompoundFilterState(cf)?.filterType).toBe('specific items');
  });
});

describe('resolveCompoundFilterSelection (FreeCAD flags 语义)', () => {
  it('supports integers, negative indexes, slices, dedup and invert', () => {
    expect(resolveCompoundFilterSelection('1;0;1', 3, false)).toEqual({ ok: true, indices: [0, 1] });
    expect(resolveCompoundFilterSelection('-1', 3, false)).toEqual({ ok: true, indices: [2] });
    expect(resolveCompoundFilterSelection('1:3', 4, false)).toEqual({ ok: true, indices: [1, 2] });
    expect(resolveCompoundFilterSelection('::-1', 3, false)).toEqual({ ok: true, indices: [0, 1, 2] });
    expect(resolveCompoundFilterSelection('3:0:-1', 4, false)).toEqual({ ok: true, indices: [1, 2, 3] });
    expect(resolveCompoundFilterSelection('0', 3, true)).toEqual({ ok: true, indices: [1, 2] });
  });

  it('rejects invalid items statically', () => {
    expect(resolveCompoundFilterSelection('', 2, false)).toEqual({ ok: false, reason: 'compound-filter-empty-selection' });
    expect(resolveCompoundFilterSelection('5', 2, false)).toMatchObject({ ok: false });
    expect(resolveCompoundFilterSelection('-3', 2, false)).toMatchObject({ ok: false });
    expect(resolveCompoundFilterSelection('x', 2, false)).toMatchObject({ ok: false });
    expect(resolveCompoundFilterSelection('::0', 2, false)).toMatchObject({ ok: false, reason: 'compound-filter-item-zero-step:::0' });
  });
});

describe('computeCompoundFilterPlans (静态子件表 + import_brep 解包口径)', () => {
  it('Base 为「单 solid 的 compound」→ selectBaseSelf（选中唯一子件 solid）', () => {
    const doc = docOf([baseShape('Base', 'Base.brp'), cfObject('CF', 'Base', '0')]);
    const kernel = fakeKernel(
      { 1: { type: 'compound', children: [2], subs: { solid: [2] } }, 2: { type: 'solid' } },
      { 'Base.brp': 1 },
    );
    const plans = computeCompoundFilterPlans(doc, members({ 'Base.brp': 'Base.brp' }), kernel);
    expect(plans.get('CF')).toMatchObject({
      ok: true,
      baseName: 'Base',
      selected: [0],
      baseChildCount: 1,
      baseShapeType: 'compound',
      childKind: 'solid',
      selectBaseSelf: true,
    });
  });

  it('Base 为 solid → preNormalizeSolid（运行时 solid / 单 solid compound 都先规范化）', () => {
    const doc = docOf([baseShape('Base', 'Base.brp'), cfObject('CF', 'Base', '0')]);
    const kernel = fakeKernel(
      {
        1: { type: 'solid', children: [2], subs: { solid: [1], shell: [2] } },
        2: { type: 'shell', children: [3], subs: { face: [3] } },
        3: { type: 'face' },
      },
      { 'Base.brp': 1 },
    );
    const plans = computeCompoundFilterPlans(doc, members({ 'Base.brp': 'Base.brp' }), kernel);
    expect(plans.get('CF')).toMatchObject({
      ok: true,
      selected: [0],
      baseChildCount: 1,
      baseShapeType: 'solid',
      childKind: 'shell',
      preNormalizeSolid: true,
    });
  });

  it('Base 为多 shell 非实体 compound → 普通 childShapes 计划（无规范化标志）', () => {
    const doc = docOf([baseShape('Base', 'Base.brp'), cfObject('CF', 'Base', '1')]);
    const kernel = fakeKernel(
      {
        1: { type: 'compound', children: [2, 3], subs: { shell: [2, 3] } },
        2: { type: 'shell' },
        3: { type: 'shell' },
      },
      { 'Base.brp': 1 },
    );
    const plans = computeCompoundFilterPlans(doc, members({ 'Base.brp': 'Base.brp' }), kernel);
    const plan = plans.get('CF');
    expect(plan).toMatchObject({ ok: true, selected: [1], baseChildCount: 2, childKind: 'shell' });
    if (plan && plan.ok) {
      expect(plan.selectBaseSelf).toBeUndefined();
      expect(plan.preNormalizeSolid).toBeUndefined();
    }
  });

  it('混合直接子件 / nested compound / 单 solid compound 带额外子件都静态拒绝', () => {
    const cases: [string, Record<number, FakeShape>, string, string][] = [
      ['mixed', { 1: { type: 'compound', children: [2, 3], subs: { shell: [2], face: [3] } }, 2: { type: 'shell' }, 3: { type: 'face' } }, '0', 'compound-filter-mixed-base-shape'],
      ['nested', { 1: { type: 'compound', children: [2], subs: { solid: [3] } }, 2: { type: 'compound' }, 3: { type: 'solid' } }, '0', 'compound-filter-base-child-kind-unsupported'],
      ['extra', { 1: { type: 'compound', children: [2, 3], subs: { solid: [2] } }, 2: { type: 'solid' }, 3: { type: 'solid' } }, '0', 'compound-filter-base-single-solid-compound-extra-children'],
    ];
    for (const [label, shapes, items, reason] of cases) {
      const doc = docOf([baseShape('Base', 'Base.brp'), cfObject('CF', 'Base', items)]);
      const plans = computeCompoundFilterPlans(doc, members({ 'Base.brp': 'Base.brp' }), fakeKernel(shapes, { 'Base.brp': 1 }));
      const plan = plans.get('CF');
      expect(plan, label).toMatchObject({ ok: false });
      if (plan && !plan.ok) expect(plan.reason.startsWith(reason), `${label}: ${plan.reason}`).toBe(true);
    }
  });

  it('faijs childShapes 选取档与 FreeCAD 直接子件数量不一致 → 静态拒绝', () => {
    const doc = docOf([baseShape('Base', 'Base.brp'), cfObject('CF', 'Base', '0')]);
    const kernel = fakeKernel(
      {
        1: { type: 'compound', children: [2, 3], subs: { shell: [2] } },
        2: { type: 'shell' },
        3: { type: 'shell' },
      },
      { 'Base.brp': 1 },
    );
    const plan = computeCompoundFilterPlans(doc, members({ 'Base.brp': 'Base.brp' }), kernel).get('CF');
    expect(plan).toMatchObject({ ok: false });
    if (plan && !plan.ok) expect(plan.reason).toContain('compound-filter-faijs-child-mismatch');
  });

  it('FilterType 非 specific items / 缺 Base / 缺 Shape 资产都静态拒绝', () => {
    const kernel = fakeKernel({}, {});
    const d1 = docOf([baseShape('Base', 'Base.brp'), cfObject('CF', 'Base', '0', 'bypass')]);
    expect(computeCompoundFilterPlans(d1, members({ 'Base.brp': 'Base.brp' }), kernel).get('CF'))
      .toMatchObject({ ok: false, reason: 'compound-filter-unsupported-filter-type:bypass' });

    const d2 = docOf([cfObject('CF', 'Ghost', '0')]);
    expect(computeCompoundFilterPlans(d2, new Map(), kernel).get('CF'))
      .toMatchObject({ ok: false, reason: 'compound-filter-base-missing-object:Ghost' });

    const d3 = docOf([baseShape('Base', 'Missing.brp'), cfObject('CF', 'Base', '0')]);
    expect(computeCompoundFilterPlans(d3, new Map(), kernel).get('CF'))
      .toMatchObject({ ok: false, reason: 'compound-filter-base-shape-unavailable:Base' });
  });
});

describe('feature-translate CompoundFilter 发射', () => {
  const arity = (translateObject as unknown as { length: number }).length;
  function tr(objToTranslate: FcstdObject, plan: CompoundFilterPlan, shapeCarriers?: ReadonlySet<string>, surfaceShellShapeAssets?: ReadonlySet<string>) {
    const args: unknown[] = new Array(arity).fill(undefined);
    args[0] = objToTranslate;
    args[1] = (dep: string) => (dep === 'Base' ? 'Base' : undefined);
    args[3] = shapeCarriers;
    args[arity - 10] = new Map([[objToTranslate.name, plan]]);
    args[arity - 9] = surfaceShellShapeAssets;
    return (translateObject as unknown as (...a: unknown[]) => ReturnType<typeof translateObject>)(...args);
  }

  it('单选中项 → cad.childShapes(Base)[idx]', () => {
    const cf = cfObject('CF', 'Base', '0');
    const v = tr(cf, { ok: true, baseName: 'Base', selected: [0], baseChildCount: 2, baseShapeType: 'compound', childKind: 'shell' });
    expect(v).toMatchObject({
      kind: 'translated',
      reason: 'compound-filter-specific-item',
      calls: [{ out: 'CF', op: 'cad.childShapes', inputs: ['Base'], params: { index: 0 } }],
    });
  });

  it('selectBaseSelf → compound 单成员包裹 + childShapes[0]', () => {
    const cf = cfObject('CF', 'Base', '0');
    const v = tr(cf, { ok: true, baseName: 'Base', selected: [0], baseChildCount: 1, baseShapeType: 'compound', childKind: 'solid', selectBaseSelf: true });
    expect(v.kind).toBe('translated');
    if (v.kind !== 'translated') return;
    expect(v.calls.map((c) => c.op)).toEqual(['cad.compound', 'cad.childShapes']);
    expect(v.calls[0]!.params).toEqual({ members: ['Base'] });
    expect(v.calls[1]!.params).toEqual({ index: 0 });
    expect(v.calls[1]!.inputs).toEqual([v.calls[0]!.out]);
  });

  it('preNormalizeSolid → compound 包裹 → 取 solid → childShapes[idx]', () => {
    const cf = cfObject('CF', 'Base', '0');
    const v = tr(cf, { ok: true, baseName: 'Base', selected: [0], baseChildCount: 1, baseShapeType: 'solid', childKind: 'shell', preNormalizeSolid: true });
    expect(v.kind).toBe('translated');
    if (v.kind !== 'translated') return;
    expect(v.calls.map((c) => c.op)).toEqual(['cad.compound', 'cad.childShapes', 'cad.childShapes']);
    expect(v.calls[0]!.params).toEqual({ members: ['Base'] });
    expect(v.calls[1]!.params).toEqual({ index: 0 });
    expect(v.calls[2]!.inputs).toEqual([v.calls[1]!.out]);
    expect(v.calls[2]!.params).toEqual({ index: 0 });
  });

  it('计划失败且有 shape carrier → 保持对象自身 L3′ shape-asset', () => {
    const cf = cfObject('CF', 'Base', '0');
    const v = tr(cf, { ok: false, reason: 'compound-filter-mixed-base-shape:shell+face' }, new Set(['CF']));
    expect(v.kind).toBe('translated');
    if (v.kind !== 'translated') return;
    expect(v.calls[0]!.op).toBe('cad.import_brep');
    expect(v.reason).toContain('shape-asset: compound-filter-mixed-base-shape');
  });
});

describe('equivalence gate cross-kernel policy', () => {
  it('compound-filter-* 归因走结构见证；未知 reason 仍 reject', () => {
    expect(crossKernelPolicyForReason('compound-filter-specific-item')).toBe('structural-witness');
    expect(crossKernelPolicyForReason('compound-filter-specific-items')).toBe('structural-witness');
    expect(crossKernelPolicyForReason('some-other-op')).toBe('reject');
  });
});
