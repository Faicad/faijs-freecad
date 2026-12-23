/**
 * proxy-replay 骨架单测（P0，无几何）：状态解码 + 属性契约 + 静态阻塞判定。
 * 依据 `docs/plans/2026-12-23-python-proxy-l2-replay-plan.md`。
 */
import { describe, it, expect } from 'vitest';
import type { FcstdObject, FcstdProperty } from '../document.js';
import {
  readProxyState,
  planProxyReplay,
  compoundFilterBases,
  parseFilterItems,
  propLinks,
} from './index.js';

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
  it('FeatureSlice with Base/Tools/Mode=Standard/Tolerance=0 is ready', () => {
    const plan = planProxyReplay(slice(), false);
    expect(plan.kind).toBe('ready');
    if (plan.kind === 'ready') {
      expect(plan.base).toBe('Sweep');
      expect(plan.tools).toEqual(['Extrude']);
    }
  });

  it('a Slice referenced by a CompoundFilter is blocked on child extraction (计划 §7.1)', () => {
    expect(planProxyReplay(slice(), true)).toEqual({
      kind: 'unsupported',
      reason: 'proxy-replay-needs-child-extraction:FeatureSlice',
    });
  });

  it('non-zero Tolerance and unknown Mode are explicit blocks', () => {
    const tol = obj('S2', 'Part::FeaturePython', [
      linkProp('Base', 'Sweep'), linkListProp('Tools', ['Extrude']),
      enumProp('Mode', 'Standard'), numProp('Tolerance', 0.5),
      proxy('BOPTools.SplitFeatures', 'FeatureSlice'),
    ]);
    expect(planProxyReplay(tol, false)).toEqual({
      kind: 'unsupported',
      reason: 'proxy-replay-unsupported-tolerance:FeatureSlice:0.5',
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
    const frag = (members: string[]): FcstdObject => obj('F', 'Part::FeaturePython', [
      linkListProp('Objects', members), enumProp('Mode', 'Standard'),
      proxy('BOPTools.SplitFeatures', 'FeatureBooleanFragments'),
    ]);
    expect(planProxyReplay(frag([]), false)).toEqual({
      kind: 'unsupported',
      reason: 'proxy-replay-missing-prop:FeatureBooleanFragments:Objects',
    });
    const plan = planProxyReplay(frag(['A', 'B']), false);
    expect(plan.kind).toBe('ready');
    if (plan.kind === 'ready') expect(propLinks(frag(['A', 'B']), 'Objects')).toEqual(['A', 'B']);
    expect(plan.kind === 'ready' ? plan.objects : []).toEqual(['A', 'B']);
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
