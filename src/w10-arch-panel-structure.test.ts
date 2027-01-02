/**
 * W10（2027-01-02）：ArchPanel._Panel 与 ArchStructure._Structure 静态计划 + 翻译单测。
 */
import { describe, it, expect } from 'vitest';
import { translateObject } from './feature-translate.js';
import type { FcstdDocument, FcstdObject, FcstdProperty } from './document.js';
import {
  isArchPanelProxy,
  computeArchPanelPlans,
  type ArchPanelPlan,
  type ArchPanelPlanKernel,
} from './arch-panel.js';
import {
  isArchStructureProxy,
  computeArchStructurePlans,
  type ArchStructurePlan,
  type ArchStructurePlanKernel,
} from './arch-structure.js';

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

function panelProxyProp(): [string, FcstdProperty] {
  return prop('Proxy', { name: 'Python', attrs: { module: 'ArchPanel', class: '_Panel' } });
}

function structureProxyProp(): [string, FcstdProperty] {
  return prop('Proxy', { name: 'Python', attrs: { module: 'ArchStructure', class: '_Structure' } });
}

function numberProp(name: string, kind: 'Float' | 'Integer', value: number): [string, FcstdProperty] {
  return prop(name, { name: kind, attrs: { value: String(value) } });
}

function vectorProp(name: string, v: [number, number, number]): [string, FcstdProperty] {
  return prop(name, {
    name: 'PropertyVector',
    attrs: { valueX: String(v[0]), valueY: String(v[1]), valueZ: String(v[2]) },
  });
}

function obj(type: string, name: string, props: [string, FcstdProperty][]): FcstdObject {
  return { type, name, properties: new Map(props) };
}

function docOf(objects: FcstdObject[]): FcstdDocument {
  return { objects, typeIndex: new Map(), meta: new Map() };
}

const panelKernel: ArchPanelPlanKernel = {
  fromBREP(text) {
    if (text === 'FACE') return 1;
    if (text === 'SOLID') return 2;
    if (text === 'MULTI') return 3;
    throw new Error('bad brep');
  },
  getSubShapes(h, type) {
    if (type === 'solid') {
      if (h === 2) return [21];
    }
    if (type === 'face') {
      if (h === 1) return [11];
      if (h === 3) return [31, 32];
    }
    return [];
  },
  surfaceNormal(_face, _u, _v) {
    return { x: 0, y: 0, z: -1 };
  },
  release() {},
};

const structureKernel: ArchStructurePlanKernel = {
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

function panel(
  name: string,
  extra: [string, FcstdProperty][] = [],
  base = 'Base',
  baseFile = 'F.brp',
): FcstdObject[] {
  return [
    obj('Part::FeaturePython', name, [
      panelProxyProp(),
      linkProp('Base', base),
      prop('Shape', { name: 'Part', attrs: { file: `${name}.brp` } }),
      numberProp('Thickness', 'Float', 18),
      numberProp('Sheets', 'Integer', 1),
      numberProp('Offset', 'Float', 0),
      numberProp('WaveLength', 'Float', 0),
      numberProp('WaveHeight', 'Float', 0),
      vectorProp('Normal', [0, 0, 0]),
      ...extra,
    ]),
    obj('Part::Feature', base, [prop('Shape', { name: 'Part', attrs: { file: baseFile } })]),
  ];
}

describe('W10 ArchPanel._Panel static plan', () => {
  it('recognizes only Part::FeaturePython ArchPanel._Panel', () => {
    expect(isArchPanelProxy(obj('Part::FeaturePython', 'P', [panelProxyProp()]))).toBe(true);
    expect(isArchPanelProxy(obj('Part::Feature', 'P', [panelProxyProp()]))).toBe(false);
    expect(isArchPanelProxy(obj('Part::FeaturePython', 'P', [
      prop('Proxy', { name: 'Python', attrs: { module: 'ArchPanel', class: 'Panel' } }),
    ]))).toBe(false);
  });

  it('plans auto face-normal extrude, explicit normal, sheets and same-type CloneOf', () => {
    const members = new Map<string, Uint8Array>([
      ['F.brp', new TextEncoder().encode('FACE')],
      ['S.brp', new TextEncoder().encode('SOLID')],
    ]);
    expect(computeArchPanelPlans(docOf(panel('P')), members, panelKernel).get('P')).toEqual({
      ok: true, kind: 'extrude', baseName: 'Base', normal: [0, 0, -1], thickness: 18, sheets: 1,
    });

    const explicit = panel('P', [vectorProp('Normal', [0, 0, 1]), numberProp('Sheets', 'Integer', 2)]);
    expect(computeArchPanelPlans(docOf(explicit), members, panelKernel).get('P')).toEqual({
      ok: true, kind: 'extrude', baseName: 'Base', normal: [0, 0, 1], thickness: 18, sheets: 2,
    });

    const cloneDoc = docOf([
      ...panel('Panel001', [], 'Base', 'F.brp'),
      obj('Part::FeaturePython', 'Panel002', [panelProxyProp(), linkProp('CloneOf', 'Panel001')]),
    ]);
    expect(computeArchPanelPlans(cloneDoc, members, panelKernel).get('Panel002'))
      .toEqual({ ok: true, kind: 'clone', cloneOfName: 'Panel001' });
  });

  it('static-rejects unsupported panel features and non-face/solid bases', () => {
    const members = new Map<string, Uint8Array>([
      ['F.brp', new TextEncoder().encode('FACE')],
      ['S.brp', new TextEncoder().encode('SOLID')],
      ['M.brp', new TextEncoder().encode('MULTI')],
    ]);
    expect(computeArchPanelPlans(docOf(panel('P', [linkListProp('Additions', ['X'])])), members, panelKernel).get('P'))
      .toEqual({ ok: false, reason: 'additions-unsupported' });
    expect(computeArchPanelPlans(docOf(panel('P', [linkProp('Material', 'M')])), members, panelKernel).get('P'))
      .toEqual({ ok: false, reason: 'material-layers-unsupported' });
    expect(computeArchPanelPlans(docOf(panel('P', [numberProp('Offset', 'Float', 5)])), members, panelKernel).get('P'))
      .toEqual({ ok: false, reason: 'offset-unsupported' });
    expect(computeArchPanelPlans(docOf(panel('P', [numberProp('WaveHeight', 'Float', 2)])), members, panelKernel).get('P'))
      .toEqual({ ok: false, reason: 'wave-unsupported' });
    expect(computeArchPanelPlans(docOf(panel('P', [], 'Base', 'S.brp')), members, panelKernel).get('P'))
      .toEqual({ ok: false, reason: 'base-has-solids-unsupported' });
    expect(computeArchPanelPlans(docOf(panel('P', [], 'Base', 'M.brp')), members, panelKernel).get('P'))
      .toEqual({ ok: false, reason: 'base-face-count:2' });
    const wrongClone = docOf([
      ...panel('Panel001'),
      obj('Part::FeaturePython', 'Panel002', [panelProxyProp(), linkProp('CloneOf', 'Base')]),
    ]);
    expect(computeArchPanelPlans(wrongClone, members, panelKernel).get('Panel002'))
      .toEqual({ ok: false, reason: 'cloneof-type-unsupported' });
  });
});

describe('W10 ArchStructure._Structure static plan', () => {
  it('recognizes only Part::FeaturePython ArchStructure._Structure', () => {
    expect(isArchStructureProxy(obj('Part::FeaturePython', 'S', [structureProxyProp()]))).toBe(true);
    expect(isArchStructureProxy(obj('Part::Feature', 'S', [structureProxyProp()]))).toBe(false);
    expect(isArchStructureProxy(obj('Part::FeaturePython', 'S', [
      prop('Proxy', { name: 'Python', attrs: { module: 'ArchStructure', class: 'Structure' } }),
    ]))).toBe(false);
  });

  it('requires a solid Base and rejects CloneOf/Additions/hosted references', () => {
    const members = new Map<string, Uint8Array>([
      ['S.brp', new TextEncoder().encode('SOLID')],
      ['W.brp', new TextEncoder().encode('WIRE')],
    ]);
    const make = (baseFile: string, extra: [string, FcstdProperty][] = []) => {
      const s = obj('Part::FeaturePython', 'Structure', [
        structureProxyProp(), linkProp('Base', 'Base'),
        prop('Shape', { name: 'Part', attrs: { file: 'S.brp' } }), ...extra,
      ]);
      const base = obj('Part::Feature', 'Base', [prop('Shape', { name: 'Part', attrs: { file: baseFile } })]);
      return [s, base];
    };
    expect(computeArchStructurePlans(docOf(make('S.brp')), members, structureKernel).get('Structure'))
      .toEqual({ ok: true, baseName: 'Base' });
    expect(computeArchStructurePlans(docOf(make('W.brp')), members, structureKernel).get('Structure'))
      .toEqual({ ok: false, reason: 'base-solid-required' });
    expect(computeArchStructurePlans(docOf(make('S.brp', [linkProp('CloneOf', 'Other')])), members, structureKernel).get('Structure'))
      .toEqual({ ok: false, reason: 'cloneof-unsupported' });
    expect(computeArchStructurePlans(docOf(make('S.brp', [linkListProp('Subtractions', ['Other'])])), members, structureKernel).get('Structure'))
      .toEqual({ ok: false, reason: 'subtractions-unsupported' });
    const host = make('S.brp');
    host.push(obj('Part::FeaturePython', 'Win', [linkProp('Host', 'Structure')]));
    expect(computeArchStructurePlans(docOf(host), members, structureKernel).get('Structure'))
      .toEqual({ ok: false, reason: 'hosted-subtractions-unsupported' });
  });
});

describe('W10 feature-translate emission', () => {
  const arity = (translateObject as unknown as { length: number }).length;

  function tr(
    o: FcstdObject,
    inputVar: (dep: string) => string | undefined,
    docObjects: readonly FcstdObject[],
    plans: { panel?: Map<string, ArchPanelPlan>; structure?: Map<string, ArchStructurePlan> },
    shapeCarriers?: ReadonlySet<string>,
  ) {
    const args: unknown[] = new Array(arity).fill(undefined);
    args[0] = o;
    args[1] = inputVar;
    args[2] = docObjects;
    args[3] = shapeCarriers;
    args[arity - 3] = plans.panel;
    args[arity - 2] = plans.structure;
    return (translateObject as unknown as (...a: unknown[]) => ReturnType<typeof translateObject>)(...args);
  }

  it('emits extrude+refine for one sheet and extrude+place+compound for multiple sheets', () => {
    const oneDoc = panel('Panel001');
    const single = oneDoc[0]!;
    const one = tr(single, (d) => (d === 'Base' ? 'Base' : undefined), oneDoc,
      { panel: new Map([['Panel001', { ok: true, kind: 'extrude', baseName: 'Base', normal: [0, 0, -1], thickness: 18, sheets: 1 }]]) });
    expect(one).toMatchObject({ kind: 'translated', reason: 'arch-panel-extrude' });
    if (one.kind === 'translated') {
      expect(one.calls.map((c) => c.op)).toEqual(['cad.extrude', 'cad.unifySameDomain']);
      expect(one.calls[0]).toMatchObject({ literals: [[0, 0, -18]], inputs: ['Base'] });
    }

    const manyDoc = panel('Panel', [vectorProp('Normal', [0, 0, 1]), numberProp('Sheets', 'Integer', 2)]);
    const many = manyDoc[0]!;
    const two = tr(many, (d) => (d === 'Base' ? 'Base' : undefined), manyDoc,
      { panel: new Map([['Panel', { ok: true, kind: 'extrude', baseName: 'Base', normal: [0, 0, 1], thickness: 18, sheets: 2 }]]) });
    expect(two).toMatchObject({ kind: 'translated', reason: 'arch-panel-sheets' });
    if (two.kind === 'translated') {
      expect(two.calls.map((c) => c.op)).toEqual(['cad.extrude', 'cad.place', 'cad.compound']);
      expect(two.calls[1]).toMatchObject({ inputs: ['Panel__ext0'], params: { position: [0, 0, 18] } });
      expect(two.calls[2]).toMatchObject({ params: { members: ['Panel__ext0', 'Panel__sheet1'] } });
    }
  });

  it('emits clone for CloneOf panel and falls back to shape-asset on failed plan', () => {
    const p2 = obj('Part::FeaturePython', 'Panel002', [
      panelProxyProp(), linkProp('CloneOf', 'Panel001'),
      prop('Shape', { name: 'Part', attrs: { file: 'P2.brp' } }),
    ]);
    const p1 = obj('Part::FeaturePython', 'Panel001', [panelProxyProp()]);
    const v = tr(p2, (d) => (d === 'Panel001' ? 'Panel001' : undefined), [p1, p2],
      { panel: new Map([['Panel002', { ok: true, kind: 'clone', cloneOfName: 'Panel001' }]]) });
    expect(v).toMatchObject({ kind: 'translated', reason: 'arch-panel-clone' });
    if (v.kind === 'translated') {
      expect(v.calls.map((c) => c.op)).toEqual(['cad.clone']);
      expect(v.calls[0]).toMatchObject({ inputs: ['Panel001'] });
    }

    const failed = tr(p2, () => undefined, [p2],
      { panel: new Map([['Panel002', { ok: false, reason: 'material-layers-unsupported' }]]) }, new Set(['Panel002']));
    expect(failed).toMatchObject({ kind: 'translated', reason: 'shape-asset: arch-panel-material-layers-unsupported' });
  });

  it('emits refines for ArchStructure solid Base and shape-asset fallback on failure', () => {
    const s = obj('Part::FeaturePython', 'Structure', [
      structureProxyProp(), linkProp('Base', 'Base'),
      prop('Shape', { name: 'Part', attrs: { file: 'S.brp' } }),
    ]);
    const baseObj = obj('Part::Feature', 'Base', [prop('Shape', { name: 'Part', attrs: { file: 'B.brp' } })]);
    const v = tr(s, (d) => (d === 'Base' ? 'Base' : undefined), [s, baseObj],
      { structure: new Map([['Structure', { ok: true, baseName: 'Base' }]]) });
    expect(v).toMatchObject({ kind: 'translated', reason: 'arch-structure-refine' });
    if (v.kind === 'translated') {
      expect(v.calls.map((c) => c.op)).toEqual(['cad.unifySameDomain']);
      expect(v.calls[0]).toMatchObject({ inputs: ['Base'] });
    }
    const failed = tr(s, () => undefined, [s],
      { structure: new Map([['Structure', { ok: false, reason: 'base-solid-required' }]]) }, new Set(['Structure']));
    expect(failed).toMatchObject({ kind: 'translated', reason: 'shape-asset: arch-structure-base-solid-required' });
  });
});
