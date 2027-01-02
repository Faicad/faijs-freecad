/**
 * W8（2027-01-02）阶段 2 A 类 Python 代理单测：
 *   ArchBuildingPart.BuildingPart、JoinFeatures._PartJoinFeature、
 *   Draft PathArray、Draft Array（ortho 重写）。
 */
import { describe, it, expect } from 'vitest';
import { translateObject } from './feature-translate.js';
import type { FcstdDocument, FcstdObject, FcstdProperty } from './document.js';
import {
  isBuildingPartProxy,
  expandBuildingPartLeaves,
  computeBuildingPartPlans,
  type BuildingPartPlanKernel,
} from './arch-buildingpart.js';
import {
  isPartJoinProxy,
  readPartJoinMode,
  computePartJoinPlans,
  type PartJoinPlanKernel,
} from './partjoin.js';
import {
  isPathArrayProxy,
  computePathArrayPlans,
  type PathArrayPlanKernel,
} from './patharray.js';
import type { Placement } from './placement.js';

function prop(
  name: string,
  child: { name: string; attrs: Record<string, string> } | null = null,
  grandChildren: { name: string; attrs: Record<string, string> }[] = [],
): [string, FcstdProperty] {
  const inner = child
    ? {
        name: child.name,
        type: '',
        tagName: child.name,
        children: grandChildren.map((g) => ({ name: g.name, type: '', tagName: g.name, children: [], valueXml: '', valueText: '', attributes: g.attrs })),
        valueText: '',
        attributes: child.attrs,
      }
    : null;
  return [
    name,
    {
      name,
      type: '',
      tagName: 'Property',
      children: inner ? [inner] : [],
      valueText: '',
      attributes: {},
    },
  ];
}

function obj(type: string, name: string, props: [string, FcstdProperty][]): FcstdObject {
  return { type, name, properties: new Map(props) };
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
      name: 'LinkList', type: '', tagName: 'LinkList',
      children: targets.map((value) => ({
        name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value },
      })),
      valueXml: '', valueText: '', attributes: { count: String(targets.length) },
    }],
    valueText: '', attributes: {},
  }];
}

function proxyProp(module: string, cls: string): [string, FcstdProperty] {
  return prop('Proxy', { name: 'Python', attrs: { module, class: cls } });
}

function docOf(objects: FcstdObject[]): FcstdDocument {
  return { objects, typeIndex: new Map(), meta: new Map() };
}

interface W8Plans {
  buildingPart?: Map<string, unknown>;
  partJoin?: Map<string, unknown>;
  pathArray?: Map<string, unknown>;
  archComponent?: Map<string, unknown>;
  archPanel?: Map<string, unknown>;
  archStructure?: Map<string, unknown>;
}

/** translateObject 的位置参数按 arity 填充，末尾六项为 W8/W9/W10 计划注入。 */
function translateWithW8Plans(
  o: FcstdObject,
  inputVar: (dep: string) => string | undefined,
  docObjects: readonly FcstdObject[],
  shapeCarriers: ReadonlySet<string> | undefined,
  plans: W8Plans,
) {
  const arity = (translateObject as unknown as { length: number }).length;
  const args: unknown[] = new Array(arity).fill(undefined);
  args[0] = o;
  args[1] = inputVar;
  args[2] = docObjects;
  args[3] = shapeCarriers;
  args[arity - 6] = plans.buildingPart;
  args[arity - 5] = plans.partJoin;
  args[arity - 4] = plans.pathArray;
  args[arity - 3] = plans.archComponent;
  args[arity - 2] = plans.archPanel;
  args[arity - 1] = plans.archStructure;
  return (translateObject as unknown as (...a: unknown[]) => ReturnType<typeof translateObject>)(...args);
}

describe('W8 ArchBuildingPart.BuildingPart', () => {
  it('recognizes only ArchBuildingPart.BuildingPart proxy', () => {
    expect(isBuildingPartProxy(obj('App::GeometryPython', 'BP', [proxyProp('ArchBuildingPart', 'BuildingPart')]))).toBe(true);
    expect(isBuildingPartProxy(obj('App::GeometryPython', 'BP', [proxyProp('ArchBuildingPart', 'Floor')]))).toBe(false);
    expect(isBuildingPartProxy(obj('App::GeometryPython', 'BP', [proxyProp('Other', 'BuildingPart')]))).toBe(false);
  });

  it('expands nested Arch groups recursively, stable-order and deduplicated', () => {
    const bp = obj('App::GeometryPython', 'BP', [
      proxyProp('ArchBuildingPart', 'BuildingPart'),
      linkListProp('Group', ['Floor', 'Solo', 'LeafA']),
    ]);
    const floor = obj('Part::FeaturePython', 'Floor', [
      proxyProp('ArchBuildingPart', 'Floor'),
      linkListProp('Group', ['LeafA', 'LeafB']),
    ]);
    const leafNames = ['LeafA', 'LeafB', 'Solo'].map((n) => obj('Part::Feature', n, []));
    const byName = new Map([bp, floor, ...leafNames].map((o) => [o.name, o]));
    expect(expandBuildingPartLeaves(bp, byName)).toEqual(['LeafA', 'LeafB', 'Solo']);
  });

  it('computes per-solid face counts statically and rejects OnlySolids', () => {
    const faces = (h: number): number[] => {
      if (h === 21) return [1, 2, 3, 4, 5, 6];
      if (h === 22) return [1, 2, 3, 4];
      if (h === 23) return [1, 2, 3];
      return [];
    };
    const kernel: BuildingPartPlanKernel = {
      fromBREP(text) {
        if (text === 'SOLO') return 1;
        if (text === 'COMPOUND') return 2;
        if (text === 'LEAFB') return 3;
        throw new Error('bad brep');
      },
      getShapeType(h) {
        if (h === 2) return 'compound';
        if (h === 1 || h === 3) return 'solid';
        return 'unknown';
      },
      getSubShapes(h, type) {
        if (type === 'solid' && h === 2) return [21, 22];
        if (type === 'face') {
          if (h === 1) return [1, 2, 3, 4, 5, 6];
          if (h === 2) return [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
          if (h === 3) return [1, 2, 3];
          return faces(h);
        }
        return [];
      },
      release() {},
    };
    const bp = obj('App::GeometryPython', 'BP', [
      proxyProp('ArchBuildingPart', 'BuildingPart'),
      linkListProp('Group', ['Floor', 'Solo']),
    ]);
    const floor = obj('Part::FeaturePython', 'Floor', [
      proxyProp('ArchBuildingPart', 'Floor'),
      linkListProp('Group', ['LeafA', 'LeafB']),
    ]);
    const leafA = obj('Part::Feature', 'LeafA', [prop('Shape', { name: 'Part', attrs: { file: 'A.brp' } })]);
    const leafB = obj('Part::Feature', 'LeafB', [prop('Shape', { name: 'Part', attrs: { file: 'B.brp' } })]);
    const solo = obj('Part::Feature', 'Solo', [prop('Shape', { name: 'Part', attrs: { file: 'Solo.brp' } })]);
    const members = new Map<string, Uint8Array>([
      ['A.brp', new TextEncoder().encode('COMPOUND')],
      ['B.brp', new TextEncoder().encode('LEAFB')],
      ['Solo.brp', new TextEncoder().encode('SOLO')],
    ]);
    const doc = docOf([bp, floor, leafA, leafB, solo]);
    expect(computeBuildingPartPlans(doc, members, kernel).get('BP')).toEqual({
      ok: true,
      members: [
        { name: 'LeafA', kind: 'compound-of-solids', faceCounts: [6, 4] },
        { name: 'LeafB', kind: 'solid', faceCounts: [3] },
        { name: 'Solo', kind: 'solid', faceCounts: [6] },
      ],
    });

    const strict = obj('App::GeometryPython', 'BP', [
      proxyProp('ArchBuildingPart', 'BuildingPart'),
      prop('OnlySolids', { name: 'Boolean', attrs: { value: 'true' } }),
      linkListProp('Group', ['Solo']),
    ]);
    expect(computeBuildingPartPlans(docOf([strict, solo]), members, kernel).get('BP'))
      .toEqual({ ok: false, reason: 'onlysolids-unsupported' });
  });

  it('translates plan into childShapes face extraction + compound, falls back to shape-asset', () => {
    const bp = obj('App::GeometryPython', 'BuildingPart', [
      proxyProp('ArchBuildingPart', 'BuildingPart'),
      prop('Shape', { name: 'Part', attrs: { file: 'BP.brp' } }),
    ]);
    const plan = new Map([['BuildingPart', {
      ok: true,
      members: [{ name: 'MemberA', kind: 'solid', faceCounts: [2] }],
    }]]);
    const v = translateWithW8Plans(
      bp, (d) => (d === 'MemberA' ? 'MemberA0' : undefined), [bp], new Set(['BuildingPart']), { buildingPart: plan },
    );
    expect(v).toMatchObject({ kind: 'translated', reason: 'arch-buildingpart-face-compound' });
    if (v.kind !== 'translated') return;
    expect(v.calls.map((c) => c.op)).toEqual(['cad.childShapes', 'cad.childShapes', 'cad.childShapes', 'cad.compound']);
    expect(v.calls[0]).toMatchObject({ inputs: ['MemberA0'], params: { index: 0 } });
    expect(v.calls[3]!.params).toEqual({ members: ['BuildingPart__bpf1', 'BuildingPart__bpf2'] });

    const missing = translateWithW8Plans(
      bp, (d) => (d === 'MemberA' ? 'MemberA0' : undefined), [bp], new Set(['BuildingPart']), {},
    );
    expect(missing).toMatchObject({ kind: 'translated', reason: 'shape-asset: buildingpart-plan-missing' });
  });
});

describe('W8 JoinFeatures._PartJoinFeature', () => {
  const joinObj = (mode: string, extra: [string, FcstdProperty][] = []): FcstdObject =>
    obj('Part::FeaturePython', 'Join', [
      proxyProp('JoinFeatures', '_PartJoinFeature'),
      prop('Mode', { name: 'Enum', attrs: { value: mode } }),
      linkProp('Base', 'Base'),
      linkProp('Tool', 'Tool'),
      ...extra,
    ]);

  it('recognizes proxy and parses enum modes', () => {
    expect(isPartJoinProxy(joinObj('Connect'))).toBe(true);
    expect(isPartJoinProxy(obj('Part::Feature', 'Join', [proxyProp('JoinFeatures', '_PartJoinFeature')]))).toBe(false);
    expect(readPartJoinMode(joinObj('Connect'))).toBe('Connect');
    const indexed = obj('Part::FeaturePython', 'Join', [
      ['Mode', {
        name: 'Mode', type: '', tagName: 'Property',
        children: [
          { name: 'Integer', type: '', tagName: 'Integer', children: [], valueXml: '', valueText: '', attributes: { value: '1' } },
          {
            name: 'CustomEnumList', type: '', tagName: 'CustomEnumList', valueXml: '', valueText: '', attributes: { count: '3' },
            children: ['Connect', 'Embed', 'Cutout'].map((v) => ({
              name: 'Enum', type: '', tagName: 'Enum', children: [], valueXml: '', valueText: '', attributes: { value: v },
            })),
          },
        ],
        valueXml: '', valueText: '', attributes: {},
      }],
    ]);
    expect(readPartJoinMode(indexed)).toBe('Embed');
  });

  it('computes static max-volume child index and rejects tied volumes', () => {
    const vols: Record<number, number> = { 101: 5, 102: 9, 201: 3, 202: 7 };
    const kernel: PartJoinPlanKernel = {
      fromBREP(text) { if (text === 'BASE') return 1; if (text === 'TOOL') return 2; throw new Error('bad'); },
      cut(a, b) {
        if (a === 1 && b === 2) return 10;
        return 20;
      },
      getShapeType(h) { return h === 10 || h === 20 ? 'compound' : 'solid'; },
      getSubShapes(h, type) {
        if (type !== 'solid') return [];
        if (h === 10) return [101, 102];
        if (h === 20) return [201, 202];
        return [];
      },
      getVolume(h) { return vols[h] ?? 0; },
      release() {},
    };
    const join = joinObj('Connect');
    const base = obj('Part::Feature', 'Base', [prop('Shape', { name: 'Part', attrs: { file: 'B.brp' } })]);
    const tool = obj('Part::Feature', 'Tool', [prop('Shape', { name: 'Part', attrs: { file: 'T.brp' } })]);
    const members = new Map<string, Uint8Array>([
      ['B.brp', new TextEncoder().encode('BASE')],
      ['T.brp', new TextEncoder().encode('TOOL')],
    ]);
    const plan = computePartJoinPlans(docOf([join, base, tool]), members, kernel).get('Join');
    expect(plan).toEqual({
      ok: true,
      cut1: { kind: 'child', index: 1 },
      cut2: { kind: 'child', index: 1 },
    });

    // Equal volumes in cut1 => fail-closed.
    vols[101] = 5; vols[102] = 5;
    expect(computePartJoinPlans(docOf([join, base, tool]), members, kernel).get('Join'))
      .toEqual({ ok: false, reason: 'cut1:equal-volumes' });
  });

  it('bypass emits compound and Connect uses plan-fixed child index', () => {
    const bypass = joinObj('bypass');
    const vb = translateWithW8Plans(
      bypass, (d) => (d === 'Base' ? 'B0' : d === 'Tool' ? 'T0' : undefined), [bypass], undefined, {},
    );
    expect(vb).toMatchObject({ kind: 'translated', reason: 'partjoin-bypass-compound' });
    if (vb.kind === 'translated') {
      expect(vb.calls[0]).toMatchObject({ op: 'cad.compound', params: { members: ['B0', 'T0'] } });
    }

    const connect = joinObj('Connect');
    const plan = new Map([['Join', {
      ok: true, cut1: { kind: 'child', index: 1 }, cut2: { kind: 'shape' },
    }]]);
    const v = translateWithW8Plans(
      connect, (d) => (d === 'Base' ? 'B0' : d === 'Tool' ? 'T0' : undefined), [connect], undefined, { partJoin: plan },
    );
    expect(v).toMatchObject({ kind: 'translated', reason: 'partjoin-connect' });
    if (v.kind !== 'translated') return;
    expect(v.calls.map((c) => c.op)).toEqual([
      'cad.subtract', 'cad.compound', 'cad.childShapes', 'cad.subtract', 'cad.intersect', 'cad.union',
    ]);
    expect(v.calls[2]!.params).toEqual({ index: 1 });
    expect(v.calls[5]).toMatchObject({ out: 'Join', inputs: ['Join__join_2', 'Join__join_3', 'Join__join_4'] });
  });
});

describe('W8 Draft PathArray', () => {
  const pathArrayObj = (extra: [string, FcstdProperty][] = []): FcstdObject =>
    obj('Part::FeaturePython', 'Arr', [
      proxyProp('draftobjects.patharray', 'PathArray'),
      linkProp('Base', 'Base'),
      linkProp('PathObject', 'Sketch'),
      prop('Count', { name: 'Integer', attrs: { value: '3' } }),
      prop('StartOffset', { name: 'Float', attrs: { value: '0' } }),
      prop('EndOffset', { name: 'Float', attrs: { value: '0' } }),
      prop('ExtraTranslation', { name: 'PropertyVector', attrs: { valueX: '0', valueY: '0', valueZ: '2' } }),
      ...extra,
    ]);

  const identity: Placement = { p: [0, 0, 0], q: [0, 0, 0, 1] };
  const kernel: PathArrayPlanKernel = {
    fromBREP(text) { if (text === 'PATH') return 1; throw new Error('bad'); },
    getShapeType() { return 'wire'; },
    getSubShapes(h, type) {
      if (h === 1 && type === 'wire') return [2];
      if (h === 2 && type === 'edge') return [3];
      if (h === 3 && type === 'vertex') return [4];
      if (type === 'edge') return [];
      return [];
    },
    curveType() { return 'line'; },
    curveParameters() { return { first: 0, last: 1 }; },
    curvePointAtParam(_h, p) { return { x: p * 10, y: 0, z: 0 }; },
    curveLength() { return 10; },
    curveIsClosed() { return false; },
    vertexPosition() { return { x: 0, y: 0, z: 0 }; },
    release() {},
  };

  it('computes equal-arc placements on a line with extra translation and offsets', () => {
    expect(isPathArrayProxy(pathArrayObj())).toBe(true);
    const base = obj('Part::Feature', 'Base', []);
    const sketch = obj('Sketcher::SketchObject', 'Sketch', [prop('Shape', { name: 'Part', attrs: { file: 'P.brp' } })]);
    const members = new Map([['P.brp', new TextEncoder().encode('PATH')]]);
    const doc = docOf([pathArrayObj(), base, sketch]);
    const plan = computePathArrayPlans(doc, members, kernel, () => identity).get('Arr');
    expect(plan).toEqual({
      ok: true,
      copies: [
        { rotation: [0, 0, 0, 1], position: [0, 0, 2] },
        { rotation: [0, 0, 0, 1], position: [5, 0, 2] },
        { rotation: [0, 0, 0, 1], position: [10, 0, 2] },
      ],
    });

    const offsetObj = obj('Part::FeaturePython', 'Arr', [
      proxyProp('draftobjects.patharray', 'PathArray'),
      linkProp('Base', 'Base'),
      linkProp('PathObject', 'Sketch'),
      prop('Count', { name: 'Integer', attrs: { value: '2' } }),
      prop('StartOffset', { name: 'Float', attrs: { value: '2' } }),
      prop('EndOffset', { name: 'Float', attrs: { value: '2' } }),
    ]);
    const p2 = computePathArrayPlans(docOf([offsetObj, base, sketch]), members, kernel, () => identity).get('Arr');
    expect(p2).toEqual({
      ok: true,
      copies: [
        { rotation: [0, 0, 0, 1], position: [2, 0, 0] },
        { rotation: [0, 0, 0, 1], position: [8, 0, 0] },
      ],
    });
  });

  it('rejects Align=true statically rather than attempting runtime alignment', () => {
    const aligned = pathArrayObj([prop('Align', { name: 'Boolean', attrs: { value: 'true' } })]);
    const base = obj('Part::Feature', 'Base', []);
    const sketch = obj('Sketcher::SketchObject', 'Sketch', [prop('Shape', { name: 'Part', attrs: { file: 'P.brp' } })]);
    const members = new Map([['P.brp', new TextEncoder().encode('PATH')]]);
    expect(computePathArrayPlans(docOf([aligned, base, sketch]), members, kernel, () => identity).get('Arr'))
      .toEqual({ ok: false, reason: 'align-unsupported' });
  });

  it('emits identity base + placed copies in compound, copies marked keepInMain', () => {
    const arr = pathArrayObj();
    const plan = new Map([['Arr', {
      ok: true,
      copies: [
        { rotation: [0, 0, 0, 1], position: [0, 0, 0] },
        { rotation: [0, 0, 0, 1], position: [10, 0, 0] },
      ],
    }]]);
    const v = translateWithW8Plans(
      arr, (d) => (d === 'Base' ? 'Base0' : undefined), [arr], undefined, { pathArray: plan },
    );
    expect(v).toMatchObject({ kind: 'translated', reason: 'patharray-placements' });
    if (v.kind !== 'translated') return;
    expect(v.calls.map((c) => c.op)).toEqual(['cad.place', 'cad.compound']);
    expect(v.calls[0]).toMatchObject({
      out: 'Arr__copy1', inputs: ['Base0'], keepInMain: true,
      params: { rotation: [0, 0, 0, 1], position: [10, 0, 0] },
    });
    expect(v.calls[1]!.params).toEqual({ members: ['Base0', 'Arr__copy1'] });
  });
});

describe('W8 Draft Array ortho', () => {
  it('emits FreeCAD rect_placements order offsets relative to base', () => {
    const arr = obj('Part::FeaturePython', 'Array', [
      proxyProp('draftobjects.array', 'Array'),
      prop('ArrayType', { name: 'Integer', attrs: { value: '0' } }),
      linkProp('Base', 'Base'),
      prop('NumberX', { name: 'Integer', attrs: { value: '2' } }),
      prop('NumberY', { name: 'Integer', attrs: { value: '1' } }),
      prop('NumberZ', { name: 'Integer', attrs: { value: '0' } }),
      prop('IntervalX', { name: 'PropertyVector', attrs: { valueX: '10', valueY: '0', valueZ: '0' } }),
      prop('Fuse', { name: 'Boolean', attrs: { value: 'false' } }),
    ]);
    const v = translateObject(
      arr,
      (d) => (d === 'Base' ? 'Base0' : undefined),
      [arr, obj('Part::Feature', 'Base', [])],
    );
    expect(v).toMatchObject({ kind: 'translated', reason: 'draft-array-ortho' });
    if (v.kind !== 'translated') return;
    expect(v.calls.map((c) => c.op)).toEqual(['cad.place', 'cad.compound']);
    expect(v.calls[0]).toMatchObject({
      out: 'Array__copy1', inputs: ['Base0'],
      params: { rotation: [0, 0, 0, 1], position: [10, 0, 0] },
    });
    expect(v.calls[1]!.params).toEqual({ members: ['Base0', 'Array__copy1'] });
  });

  it('polar count=0 stays a single-member compound (FreeCAD number<=1 → [base])', () => {
    const arr = obj('Part::FeaturePython', 'Array', [
      proxyProp('draftobjects.array', 'Array'),
      prop('ArrayType', { name: 'Integer', attrs: { value: '1' } }),
      prop('NumberPolar', { name: 'Integer', attrs: { value: '0' } }),
      prop('Angle', { name: 'Float', attrs: { value: '360' } }),
      linkProp('Base', 'Base'),
    ]);
    const v = translateObject(
      arr,
      (d) => (d === 'Base' ? 'Base0' : undefined),
      [arr, obj('Part::Feature', 'Base', [])],
    );
    expect(v).toMatchObject({ kind: 'translated', reason: 'draft-array-polar-unfused' });
    if (v.kind !== 'translated') return;
    expect(v.calls.map((c) => c.op)).toEqual(['cad.compound']);
    expect(v.calls[0]!.params).toEqual({ members: ['Base0'] });
  });
});
