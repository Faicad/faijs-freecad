/**
 * W9（2027-01-02）：ArchComponent.Component 静态计划 + 翻译单测。
 */
import { describe, it, expect } from 'vitest';
import { translateObject } from './feature-translate.js';
import type { FcstdDocument, FcstdObject, FcstdProperty } from './document.js';
import {
  isArchComponentProxy,
  computeArchComponentPlans,
  type ArchComponentPlanKernel,
} from './arch-component.js';

function prop(
  name: string,
  child: { name: string; attrs: Record<string, string> } | null = null,
): [string, FcstdProperty] {
  const inner = child
    ? { name: child.name, type: '', tagName: child.name, children: [], valueXml: '', valueText: '', attributes: child.attrs }
    : null;
  return [name, {
    name, type: '', tagName: 'Property',
    children: inner ? [inner] : [], valueText: '', attributes: {},
  }];
}

function linkProp(name: string, target: string): [string, FcstdProperty] {
  return [name, {
    name, type: 'App::PropertyLink', tagName: 'Property',
    children: [{ name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value: target } }],
    valueText: '', attributes: {},
  }];
}

function linkListProp(name: string, targets: readonly string[]): [string, FcstdProperty] {
  return [name, {
    name, type: 'App::PropertyLinkList', tagName: 'Property',
    children: [{
      name: 'LinkList', type: '', tagName: 'LinkList', valueXml: '', valueText: '', attributes: { count: String(targets.length) },
      children: targets.map((value) => ({
        name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value },
      })),
    }],
    valueText: '', attributes: {},
  }];
}

function proxyProp(): [string, FcstdProperty] {
  return prop('Proxy', { name: 'Python', attrs: { module: 'ArchComponent', class: 'Component' } });
}

function obj(type: string, name: string, props: [string, FcstdProperty][]): FcstdObject {
  return { type, name, properties: new Map(props) };
}

function docOf(objects: FcstdObject[]): FcstdDocument {
  return { objects, typeIndex: new Map(), meta: new Map() };
}

const solidKernel: ArchComponentPlanKernel = {
  fromBREP(text) {
    if (text === 'SOLID') return 1;
    if (text === 'WIRE') return 2;
    throw new Error('bad brep');
  },
  getSubShapes(h, type) {
    if (type === 'solid' && h === 1) return [11];
    return [];
  },
  release() {},
};

describe('W9 ArchComponent.Component static plan', () => {
  it('recognizes only Part::FeaturePython ArchComponent.Component', () => {
    expect(isArchComponentProxy(obj('Part::FeaturePython', 'C', [proxyProp()]))).toBe(true);
    expect(isArchComponentProxy(obj('Part::Feature', 'C', [proxyProp()]))).toBe(false);
    expect(isArchComponentProxy(obj('Part::FeaturePython', 'C', [
      prop('Proxy', { name: 'Python', attrs: { module: 'ArchComponent', class: 'Panel' } }),
    ]))).toBe(false);
  });

  it('plans solid vs non-solid bases and rejects CloneOf/Additions/hosted references', () => {
    const make = (baseFile: string, extra: [string, FcstdProperty][] = []) => {
      const c = obj('Part::FeaturePython', 'Component', [
        proxyProp(), linkProp('Base', 'Base'), prop('Shape', { name: 'Part', attrs: { file: 'C.brp' } }), ...extra,
      ]);
      const base = obj('Part::Feature', 'Base', [prop('Shape', { name: 'Part', attrs: { file: baseFile } })]);
      return [c, base];
    };
    const members = new Map<string, Uint8Array>([
      ['S.brp', new TextEncoder().encode('SOLID')],
      ['W.brp', new TextEncoder().encode('WIRE')],
    ]);
    expect(computeArchComponentPlans(docOf(make('S.brp')), members, solidKernel).get('Component'))
      .toEqual({ ok: true, baseName: 'Base', baseHasSolids: true });
    expect(computeArchComponentPlans(docOf(make('W.brp')), members, solidKernel).get('Component'))
      .toEqual({ ok: true, baseName: 'Base', baseHasSolids: false });

    const cloned = make('S.brp', [linkProp('CloneOf', 'Other')]);
    expect(computeArchComponentPlans(docOf(cloned), members, solidKernel).get('Component'))
      .toEqual({ ok: false, reason: 'cloneof-unsupported' });
    const additions = make('S.brp', [linkListProp('Additions', ['Other'])]);
    expect(computeArchComponentPlans(docOf(additions), members, solidKernel).get('Component'))
      .toEqual({ ok: false, reason: 'additions-unsupported' });
    const host = make('S.brp');
    host.push(obj('Part::FeaturePython', 'Win', [linkProp('Host', 'Component')]));
    expect(computeArchComponentPlans(docOf(host), members, solidKernel).get('Component'))
      .toEqual({ ok: false, reason: 'hosted-subtractions-unsupported' });
  });

  it('translates with base placement stripping + unifySameDomain or clone, and shape-asset fallback', () => {
    const c = obj('Part::FeaturePython', 'Component', [
      proxyProp(),
      linkProp('Base', 'Box'),
      prop('Shape', { name: 'Part', attrs: { file: 'C.brp' } }),
    ]);
    const box = obj('Part::Feature', 'Box', [
      prop('Shape', { name: 'Part', attrs: { file: 'B.brp' } }),
      prop('Placement', {
        name: 'Placement',
        attrs: { Px: '10', Py: '0', Pz: '0', Q0: '0', Q1: '0', Q2: '0', Q3: '1' },
      }),
    ]);
    const arity = (translateObject as unknown as { length: number }).length;
    const call = (plan: unknown, shapeCarriers?: ReadonlySet<string>) => {
      const args: unknown[] = new Array(arity).fill(undefined);
      args[0] = c;
      args[1] = (d: string) => (d === 'Box' ? 'Box__place' : undefined);
      args[2] = [c, box];
      args[3] = shapeCarriers;
      args[arity - 4] = plan instanceof Map ? plan : undefined;
      return (translateObject as unknown as (...a: unknown[]) => ReturnType<typeof translateObject>)(...args);
    };
    const solidPlan = new Map([['Component', { ok: true, baseName: 'Box', baseHasSolids: true }]]);
    const solid = call(solidPlan);
    expect(solid).toMatchObject({ kind: 'translated', reason: 'arch-component-refine' });
    if (solid.kind === 'translated') {
      expect(solid.calls.map((x) => x.op)).toEqual(['cad.place', 'cad.unifySameDomain']);
      expect(solid.calls[0]).toMatchObject({ out: 'Component__unbase', inputs: ['Box__place'] });
      const p0 = solid.calls[0]!.params as { rotation: number[]; position: number[] };
      expect(p0.rotation.map((v) => v + 0)).toEqual([0, 0, 0, 1]);
      expect(p0.position.map((v) => v + 0)).toEqual([-10, 0, 0]);
      expect(solid.calls[1]).toMatchObject({ out: 'Component', inputs: ['Component__unbase'] });
    }

    const copyPlan = new Map([['Component', { ok: true, baseName: 'Box', baseHasSolids: false }]]);
    const copy = call(copyPlan);
    expect(copy).toMatchObject({ kind: 'translated', reason: 'arch-component-copy' });
    if (copy.kind === 'translated') {
      expect(copy.calls.map((x) => x.op)).toEqual(['cad.place', 'cad.clone']);
      expect(copy.calls[1]).toMatchObject({ out: 'Component', inputs: ['Component__unbase'] });
    }

    const failed = call(new Map([['Component', { ok: false, reason: 'additions-unsupported' }]]), new Set(['Component']));
    expect(failed).toMatchObject({ kind: 'translated', reason: 'shape-asset: arch-component-additions-unsupported' });
    if (failed.kind === 'translated') {
      expect(failed.calls[0]).toMatchObject({ op: 'cad.import_brep', params: { asset: 'C' } });
    }
  });
});
