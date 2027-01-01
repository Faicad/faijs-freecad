/**
 * proxy-replay 骨架单测（P0，无几何）：状态解码 + 属性契约 + 静态路线判定。
 * 依据 `docs/plans/2026-12-23-python-proxy-l2-replay-plan.md`。
 */
import { describe, it, expect } from 'vitest';
import type { FcstdObject, FcstdProperty } from '../document.js';
import {
  readProxyState,
  planProxyReplay,
  compoundFilterBases,
  parseFilterItems,
  pendingCaps,
  propEnum,
  PROXY_REPLAY_CAPS,
  REPLAY_SPECS,
} from './index.js';

/**
 * 能力表在运行时是普通对象：测试临时放开以覆盖「能力齐备后的下游行为」，
 * 每个用例结束必须 {@link revokeGrantedCaps}，避免污染其它用例。
 */
let CAPS_SAVED: Record<string, boolean> | undefined;
function grantAllCaps(): void {
  if (CAPS_SAVED === undefined) {
    CAPS_SAVED = { ...PROXY_REPLAY_CAPS };
    for (const k of Object.keys(PROXY_REPLAY_CAPS)) PROXY_REPLAY_CAPS[k] = true;
  }
}
function revokeGrantedCaps(): void {
  if (CAPS_SAVED !== undefined) {
    for (const [k, v] of Object.entries(CAPS_SAVED)) PROXY_REPLAY_CAPS[k] = v;
    CAPS_SAVED = undefined;
  }
}

function prop(name: string, children: FcstdProperty['children'], type = ''): FcstdProperty {
  return { name, type, tagName: 'Property', children, valueXml: '', valueText: '', attributes: {} };
}
function node(name: string, attrs: Record<string, string>, tagName = 'Python'): FcstdProperty['children'][number] {
  return { name, type: '', tagName, children: [], valueXml: '', valueText: '', attributes: attrs };
}
function proxy(module: string, cls: string, data: Record<string, unknown> = { Type: cls }): FcstdProperty {
  const b64 = Buffer.from(JSON.stringify(data), 'utf8').toString('base64');
  return prop('Proxy', [node('Python', { value: b64, encoded: 'yes', module, class: cls })], 'App::PropertyPythonObject');
}
function linkProp(name: string, target: string): FcstdProperty {
  return prop(name, [node('Link', { value: target }, 'Link')]);
}
function linkListProp(name: string, members: string[]): FcstdProperty {
  return prop(name, [{
    name, type: '', tagName: 'LinkList',
    children: members.map((m) => node('Link', { value: m }, 'Link')),
    valueXml: '', valueText: '', attributes: { count: String(members.length) },
  }], 'App::PropertyLinkList');
}
function enumProp(name: string, value: string): FcstdProperty {
  return prop(name, [
    node(name, { value: '1', CustomEnum: 'true' }, 'PropertyEnumeration'),
    node(name, { value }, 'PropertyEnumeration'),
  ], 'App::PropertyEnumeration');
}
function numProp(name: string, value: number): FcstdProperty {
  return prop(name, [node(name, { value: value.toFixed(16) }, 'Float')], 'App::PropertyLength');
}
function obj(name: string, type: string, props: FcstdProperty[]): FcstdObject {
  return { name, type, properties: new Map(props.map((p) => [p.name, p])) };
}

const slice = (extra: FcstdProperty[] = [], name = 'Slice'): FcstdObject => obj(name, 'Part::FeaturePython', [
  linkProp('Base', 'Sweep'),
  linkListProp('Tools', ['Extrude']),
  enumProp('Mode', 'Standard'),
  numProp('Tolerance', 0),
  proxy('BOPTools.SplitFeatures', 'FeatureSlice'),
  ...extra,
]);

const filter = (name: string, base: string, items: string): FcstdObject => obj(name, 'Part::FeaturePython', [
  linkProp('Base', base),
  enumProp('FilterType', 'bypass'),
  prop('items', [node('items', { value: items }, 'String')], 'App::PropertyString'),
  proxy('CompoundTools.CompoundFilter', '_CompoundFilter'),
]);

describe('readProxyState', () => {
  it('decodes base64 JSON state (current corpus shape)', () => {
    const r = readProxyState(slice());
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.state.module).toBe('BOPTools.SplitFeatures');
      expect(r.state.class).toBe('FeatureSlice');
      expect(r.state.data).toEqual({ Type: 'FeatureSlice' });
    }
  });

  it('missing module/class and non-JSON state are explicit failures', () => {
    const noModule = obj('X', 'Part::FeaturePython', [
      prop('Proxy', [node('Python', { value: Buffer.from('{}').toString('base64'), encoded: 'yes', class: 'C' })]),
    ]);
    expect(readProxyState(noModule)).toEqual({ ok: false, reason: 'proxy-missing-module-class' });
    const badJson = obj('Y', 'Part::FeaturePython', [
      prop('Proxy', [node('Python', {
        value: Buffer.from('not-json', 'utf8').toString('base64'),
        encoded: 'yes', module: 'm', class: 'C',
      })]),
    ]);
    expect(readProxyState(badJson)).toEqual({ ok: false, reason: 'proxy-state-not-json' });
  });

  it('objects without a Proxy property are reported, not guessed', () => {
    expect(readProxyState(obj('Z', 'Part::Feature', []))).toEqual({ ok: false, reason: 'proxy-missing' });
  });
});

describe('planProxyReplay', () => {
  it('names every pending upstream capability for FeatureSlice (0.53.2 实测)', () => {
    const spec = slice();
    const plan = planProxyReplay(spec, false);
    // Mode='Standard' 过白名单、Tolerance=0 过闸 ⇒ 第一个不满足项是上游能力。
    expect(plan).toMatchObject({ kind: 'unsupported' });
    if (plan.kind === 'unsupported') {
      expect(plan.reason).toContain('proxy-replay-unavailable:FeatureSlice:pending-upstream-caps=');
      expect(plan.reason).toContain('cad.split(degenerate-preserving)');
      expect(plan.reason).toContain('cad.childShapes(direct-children)');
    }
  });

  it('pendingCaps() 与 PROXY_REPLAY_CAPS 一致（默认全缺，逐类列出）', () => {
    const byClass = new Map(REPLAY_SPECS.map((s) => [s.class, s]));
    expect(pendingCaps(byClass.get('FeatureSlice')!)).toEqual([
      'cad.split(degenerate-preserving)',
      'cad.childShapes(direct-children)',
    ]);
    expect(pendingCaps(byClass.get('FeatureBooleanFragments')!)).toEqual(['cad.booleanFragments']);
    expect(pendingCaps(byClass.get('FeatureConnect')!)).toEqual(['cad.connect']);
  });

  it('no reason ever reads as a blocking verdict (AGENTS.md: 无 block 终态)', () => {
    const samples = [
      slice(),
      obj('S5', 'Part::FeaturePython', [
        linkProp('Base', 'Sweep'), linkListProp('Tools', ['Extrude']),
        enumProp('Mode', 'Split'), numProp('Tolerance', 0),
        proxy('BOPTools.SplitFeatures', 'FeatureSlice'),
      ]),
      obj('C', 'Part::FeaturePython', [
        linkListProp('Objects', ['A', 'B']), numProp('Tolerance', 0),
        prop('Refine', [node('Refine', { value: '1' }, 'Bool')], 'App::PropertyBool'),
        proxy('BOPTools.JoinFeatures', 'FeatureConnect'),
      ]),
      obj('U', 'Part::FeaturePython', [proxy('Some.Mod', 'Thing')]),
    ];
    for (const o of samples) {
      const plan = planProxyReplay(o, false);
      if (plan.kind !== 'unsupported') continue;
      expect(plan.reason).not.toMatch(/block/i);
      expect(plan.reason).not.toMatch(/gap/i);
    }
  });

  it('with the caps granted, FeatureSlice is ready and resolves its links', () => {
    grantAllCaps();
    try {
      const plan = planProxyReplay(slice(), false);
      expect(plan.kind).toBe('ready');
      if (plan.kind === 'ready') {
        expect(plan.base).toBe('Sweep');
        expect(plan.tools).toEqual(['Extrude']);
      }
    } finally {
      revokeGrantedCaps();
    }
  });

  it("实测语料的 Mode='Split' 过白名单（仍缺上游能力）", () => {
    const splitMode = obj('S5', 'Part::FeaturePython', [
      linkProp('Base', 'Sweep'), linkListProp('Tools', ['Extrude']),
      enumProp('Mode', 'Split'), numProp('Tolerance', 0),
      proxy('BOPTools.SplitFeatures', 'FeatureSlice'),
    ]);
    const plan = planProxyReplay(splitMode, false);
    expect(plan.kind).toBe('unsupported');
    if (plan.kind === 'unsupported') {
      expect(plan.reason).not.toContain('unsupported-mode');
      expect(plan.reason).toContain('proxy-replay-unavailable:FeatureSlice:pending-upstream-caps=');
    }
  });

  it('a Slice referenced by a CompoundFilter falls back (no child-index op yet, 计划 §7.1)', () => {
    grantAllCaps();
    try {
      expect(planProxyReplay(slice(), true)).toEqual({
        kind: 'unsupported',
        reason: 'proxy-replay-unavailable:FeatureSlice:compound-child-index-selection',
      });
    } finally {
      revokeGrantedCaps();
    }
  });

  it('non-zero Tolerance and unknown Mode make replay unavailable', () => {
    const tol = obj('S2', 'Part::FeaturePython', [
      linkProp('Base', 'Sweep'), linkListProp('Tools', ['Extrude']),
      enumProp('Mode', 'Standard'), numProp('Tolerance', 0.5),
      proxy('BOPTools.SplitFeatures', 'FeatureSlice'),
    ]);
    expect(planProxyReplay(tol, false)).toMatchObject({
      kind: 'unsupported',
      reason: 'proxy-replay-unavailable:FeatureSlice:tolerance=0.5 fuzzy split not expressible',
    });
    const mode = obj('S3', 'Part::FeaturePython', [
      linkProp('Base', 'Sweep'), linkListProp('Tools', ['Extrude']),
      enumProp('Mode', 'Compsolid'), numProp('Tolerance', 0),
      proxy('BOPTools.SplitFeatures', 'FeatureSlice'),
    ]);
    expect(planProxyReplay(mode, false)).toEqual({
      kind: 'unsupported',
      reason: 'proxy-replay-unsupported-mode:FeatureSlice:Compsolid',
    });
  });

  it('missing required property names the field', () => {
    const noTools = obj('S4', 'Part::FeaturePython', [
      linkProp('Base', 'Sweep'), enumProp('Mode', 'Standard'), numProp('Tolerance', 0),
      proxy('BOPTools.SplitFeatures', 'FeatureSlice'),
    ]);
    expect(planProxyReplay(noTools, false)).toEqual({
      kind: 'unsupported',
      reason: 'proxy-replay-missing-prop:FeatureSlice:Tools',
    });
  });

  it('FeatureBooleanFragments requires a non-empty Objects list', () => {
    const frag = (members: string[], withTolerance = true): FcstdObject => obj('F', 'Part::FeaturePython', [
      linkListProp('Objects', members), enumProp('Mode', 'Standard'),
      ...(withTolerance ? [numProp('Tolerance', 0)] : []),
      proxy('BOPTools.SplitFeatures', 'FeatureBooleanFragments'),
    ]);
    expect(planProxyReplay(frag([]), false)).toEqual({
      kind: 'unsupported',
      reason: 'proxy-replay-missing-prop:FeatureBooleanFragments:Objects',
    });
    // 契约齐全但仍缺上游算子（cad.booleanFragments 不存在）⇒ 重放不可用，走 L2/L3。
    expect(planProxyReplay(frag(['A', 'B']), false)).toMatchObject({ kind: 'unsupported' });
    grantAllCaps();
    try {
      const plan = planProxyReplay(frag(['A', 'B']), false);
      expect(plan.kind).toBe('ready');
      if (plan.kind === 'ready') expect(plan.objects).toEqual(['A', 'B']);
    } finally {
      revokeGrantedCaps();
    }
    // Tolerance 非零优先于能力门禁报告（契约问题先于内核缺口）。
    const fuzzy = obj('F2', 'Part::FeaturePython', [
      linkListProp('Objects', ['A', 'B']), enumProp('Mode', 'Standard'), numProp('Tolerance', 0.25),
      proxy('BOPTools.SplitFeatures', 'FeatureBooleanFragments'),
    ]);
    expect(planProxyReplay(fuzzy, false)).toMatchObject({
      kind: 'unsupported',
      reason: 'proxy-replay-unavailable:FeatureBooleanFragments:tolerance=0.25 fuzzy split not expressible',
    });
  });

  it('FeatureConnect 的属性契约是 Objects/Refine/Tolerance（无 Mode/Base/Tools）', () => {
    const connect = (props: FcstdProperty[]): FcstdObject => obj('C', 'Part::FeaturePython', [
      proxy('BOPTools.JoinFeatures', 'FeatureConnect'), ...props,
    ]);
    const baseTools = connect([linkProp('Base', 'A'), linkListProp('Tools', ['B'])]);
    expect(planProxyReplay(baseTools, false)).toEqual({
      kind: 'unsupported',
      reason: 'proxy-replay-missing-prop:FeatureConnect:Objects',
    });
    const full = connect([
      linkListProp('Objects', ['A', 'B']), numProp('Tolerance', 0),
      prop('Refine', [node('Refine', { value: '1' }, 'Bool')], 'App::PropertyBool'),
    ]);
    const plan = planProxyReplay(full, false);
    expect(plan.kind).toBe('unsupported');
    if (plan.kind === 'unsupported') {
      expect(plan.reason).toContain('proxy-replay-unavailable:FeatureConnect:pending-upstream-caps=cad.connect');
    }
  });

  it('unsupported classes are named, never silently ignored', () => {
    const unknown = obj('U', 'Part::FeaturePython', [proxy('Some.Mod', 'Thing')]);
    expect(planProxyReplay(unknown, false)).toEqual({
      kind: 'unsupported',
      reason: 'proxy-class-not-supported:Some.Mod.Thing',
    });
  });
});

describe('CompoundFilter helpers', () => {
  it('collects Base references of every _CompoundFilter', () => {
    const bases = compoundFilterBases([filter('Slice_child0', 'Slice', '0'), filter('Slice_child1', 'Slice', '1'), slice()]);
    expect([...bases]).toEqual(['Slice']);
  });

  it('parses 0-based items (FreeCAD stores childShapes indices)', () => {
    expect(parseFilterItems('0')).toEqual([0]);
    expect(parseFilterItems('1,3')).toEqual([1, 3]);
    expect(parseFilterItems('x')).toBeUndefined();
    expect(parseFilterItems('-1')).toBeUndefined();
    expect(parseFilterItems(undefined)).toBeUndefined();
  });
});

describe('propEnum real FreeCAD serialization', () => {
  it('resolves CustomEnumList by the Integer index (Mode value 1 → Split)', () => {
    const p = prop('Mode', [
      node('Integer', { value: '1', CustomEnum: 'true' }, 'Integer'),
      node('CustomEnumList', { count: '3' }, 'CustomEnumList'),
    ], 'App::PropertyEnumeration');
    p.children[1]!.children = [
      node('Enum', { value: 'Standard' }, 'Enum'),
      node('Enum', { value: 'Split' }, 'Enum'),
      node('Enum', { value: 'CompSolid' }, 'Enum'),
    ];
    const o = obj('Slice', 'Part::FeaturePython', [p]);
    expect(propEnum(o, 'Mode')).toBe('Split');
  });
});
