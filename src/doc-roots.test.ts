/**
 * S4 tests — resolveDocumentRoots: document-object-level consumption graph
 * (plan §3.1). Mirrors truth pick_roots: a non-container/non-datum/non-sketch
 * object referencing another object consumes it; sketches/containers never do.
 */
import { describe, it, expect } from 'vitest';
import { resolveDocumentRoots, NON_CONSUMING_TYPES } from './doc-roots.js';
import type { FcstdDocument, FcstdObject, FcstdProperty } from './document.js';

function prop(name: string, children: FcstdProperty['children']): FcstdProperty {
  return { name, type: '', tagName: 'Property', children, valueXml: '', valueText: '', attributes: {} };
}
function link(tag: string, name: string, attrs: Record<string, string>): FcstdProperty {
  return { name, type: '', tagName: tag, children: [], valueXml: '', valueText: '', attributes: attrs };
}
function linkList(name: string, members: string[]): FcstdProperty {
  return prop(name, [{
    name, type: '', tagName: 'LinkList',
    children: members.map((m) => link('Link', 'Link', { value: m })),
    valueXml: '', valueText: '', attributes: { count: String(members.length) },
  }]);
}
/** `propName` → single Link value. */
function withLink(type: string, name: string, propName: string, target: string): FcstdObject {
  return { type, name, properties: new Map([[propName, prop(propName, [link('Link', 'Link', { value: target })])]]) };
}
function docOf(...objects: FcstdObject[]): FcstdDocument {
  return { objects, typeIndex: new Map(), meta: new Map() };
}

describe('resolveDocumentRoots', () => {
  it('Link value (Fusion.Base=Body) consumes Body', () => {
    const g = resolveDocumentRoots(docOf(
      { type: 'PartDesign::Body', name: 'Body', properties: new Map() },
      withLink('Part::Feature', 'Fusion', 'Base', 'Body'),
    ));
    expect(g.outgoing.get('Fusion')?.has('Body')).toBe(true);
    expect(g.consumed.has('Body')).toBe(true);
    expect(g.roots.has('Body')).toBe(false);
    expect(g.roots.has('Fusion')).toBe(true);
  });

  it('LinkList (Compound.Links=[Body]) consumes Body', () => {
    const g = resolveDocumentRoots(docOf(
      { type: 'PartDesign::Body', name: 'Body', properties: new Map() },
      { type: 'Part::Feature', name: 'Compound', properties: new Map([['Links', linkList('Links', ['Body'])]]) },
    ));
    expect(g.consumed.has('Body')).toBe(true);
    expect(g.roots.has('Compound')).toBe(true);
  });

  it('hidden `_Body` / `Context` XLink do not enter InList consumption (扇叶 Body+Binder)', () => {
    const g = resolveDocumentRoots(docOf(
      { type: 'PartDesign::Body', name: 'Body', properties: new Map() },
      { type: 'PartDesign::SubShapeBinder', name: 'Binder', properties: new Map([
        ['_Body', prop('_Body', [link('Link', 'Link', { value: 'Body' })])],
        ['Context', prop('Context', [link('XLink', 'XLink', { name: 'Body', sub: 'Binder.' })])],
      ]) },
    ));
    expect(g.outgoing.get('Binder')?.has('Body')).toBe(false);
    expect(g.consumed.has('Body')).toBe(false);
    expect(g.roots.has('Body')).toBe(true);
  });

  it('sketches do not consume their Support, and sketches are never roots', () => {
    const g = resolveDocumentRoots(docOf(
      withLink('PartDesign::Pad', 'Pad', 'Base', 'Sketch'),
      withLink('Sketcher::SketchObject', 'Sketch', 'Support', 'Pad'),
    ));
    expect(g.outgoing.get('Sketch')?.has('Pad')).toBe(true);
    expect(g.consumed.has('Pad')).toBe(false);
    expect(g.roots.has('Pad')).toBe(true);
    expect(g.roots.has('Sketch')).toBe(false);
  });

  it('datum/container types are non-consuming and never roots; unknown/self refs are ignored', () => {
    const g = resolveDocumentRoots(docOf(
      withLink('App::Origin', 'Origin', 'Base', 'Body'),
      { type: 'PartDesign::Body', name: 'Body', properties: new Map([['Self', prop('Self', [link('Link', 'Link', { value: 'Body' })])], ['Ghost', prop('Ghost', [link('Link', 'Link', { value: 'Missing' })])]]) },
    ));
    expect(NON_CONSUMING_TYPES.has('App::Origin')).toBe(true);
    expect(g.outgoing.get('Body')?.size).toBe(0);
    expect(g.roots.has('Body')).toBe(true);
    expect(g.roots.has('Origin')).toBe(false);
  });

  it('DocumentObjectGroup: 有可见成员才消费（轴线 Group / keys GrExplode_Slice002），全隐藏组不消费（投影曲面示例 / buick022）', () => {
    const g = resolveDocumentRoots(docOf(
      { type: 'Part::FeaturePython', name: 'Axis001', properties: new Map() },
      { type: 'Part::FeaturePython', name: 'Line', properties: new Map() },
      { type: 'App::DocumentObjectGroup', name: 'Group', properties: new Map([['Group', linkList('Group', ['Axis001'])]]) },
      { type: 'App::GeometryPython', name: 'BuildingPart', properties: new Map([['Group', linkList('Group', ['Group'])]]) },
    ));
    expect(g.consumed.has('Axis001')).toBe(true);
    expect(g.consumed.has('Group')).toBe(true);
    expect(g.consumed.has('Line')).toBe(false);
    expect(g.roots.has('Line')).toBe(true);

    const vis = (value: string) => prop('Visibility', [link('Bool', 'Bool', { value })]);
    const tq = resolveDocumentRoots(docOf(
      { type: 'Part::FeaturePython', name: 'Slice_child0', properties: new Map([['Visibility', vis('false')]]) },
      { type: 'App::DocumentObjectGroup', name: 'GrExplode_Slice', properties: new Map([['Group', linkList('Group', ['Slice_child0'])]]) },
    ));
    expect(tq.consumed.has('Slice_child0')).toBe(false);
    expect(tq.roots.has('Slice_child0')).toBe(true);
    expect(tq.roots.has('GrExplode_Slice')).toBe(false);

    // 组自身隐藏、但有可见成员 ⇒ FreeCAD 仍有运行时 Shape ⇒ 作 root 且消费成员。
    const keys = resolveDocumentRoots(docOf(
      { type: 'Part::FeaturePython', name: 'Slice003_child1', properties: new Map([['Visibility', vis('true')]]) },
      { type: 'App::DocumentObjectGroup', name: 'GrExplode_Slice002', properties: new Map([
        ['Group', linkList('Group', ['Slice003_child1'])], ['Visibility', vis('false')],
      ]) },
    ));
    expect(keys.consumed.has('Slice003_child1')).toBe(true);
    expect(keys.roots.has('GrExplode_Slice002')).toBe(true);
  });

  it('all-hidden-member DocumentObjectGroup (buick022 GrExplode_Slice) 不消费成员、也不作 root', () => {
    const vis = (value: string) => prop('Visibility', [link('Bool', 'Bool', { value })]);
    const g = resolveDocumentRoots(docOf(
      { type: 'Part::FeaturePython', name: 'Slice_child1', properties: new Map([['Visibility', vis('false')]]) },
      { type: 'App::DocumentObjectGroup', name: 'GrExplode_Slice', properties: new Map([
        ['Group', linkList('Group', ['Slice_child1'])],
        ['Visibility', vis('false')],
      ]) },
      { type: 'Part::FeaturePython', name: 'GrExplode_Slice003', properties: new Map([
        ['Visibility', vis('true')],
      ]) },
    ));
    expect(g.consumed.has('Slice_child1')).toBe(false);
    expect(g.roots.has('Slice_child1')).toBe(true);
    expect(g.roots.has('GrExplode_Slice')).toBe(false);
    expect(g.roots.has('GrExplode_Slice003')).toBe(true);
  });

  it('empty document yields empty graph', () => {
    const g = resolveDocumentRoots(docOf());
    expect(g.consumed.size).toBe(0);
    expect(g.roots.size).toBe(0);
    expect(g.outgoing.size).toBe(0);
  });
});