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
      // 2026-12-23：Body 的 Shape = Tip.Shape；没有 Tip 的空 Body 既不是 root
      // 也不消费成员（与 truth pick_roots 同口径）。这里给 Body 一个 Tip。
      withLink('PartDesign::Body', 'Body', 'Tip', 'Binder'),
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
      { type: 'PartDesign::Body', name: 'Body', properties: new Map([['Tip', prop('Tip', [link('Link', 'Link', { value: 'Self' })])], ['Self', prop('Self', [link('Link', 'Link', { value: 'Body' })])], ['Ghost', prop('Ghost', [link('Link', 'Link', { value: 'Missing' })])]]) },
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

    // 组自身隐藏但有可见的 Part::Feature 家族成员 ⇒ FreeCAD 仍生成运行时
    // Shape（Doors_windows Group093 实测）⇒ 作 root 且消费成员。
    const keys = resolveDocumentRoots(docOf(
      { type: 'Part::FeaturePython', name: 'Slice003_child1', properties: new Map([['Visibility', vis('true')]]) },
      { type: 'App::DocumentObjectGroup', name: 'GrExplode_Slice002', properties: new Map([
        ['Group', linkList('Group', ['Slice003_child1'])], ['Visibility', vis('false')],
      ]) },
    ));
    expect(keys.consumed.has('Slice003_child1')).toBe(true);
    expect(keys.roots.has('GrExplode_Slice002')).toBe(true);
  });

  it('DocumentObjectGroup with visible App::Link members consumes them and is a root (library2/017 Group001/Group003)', () => {
    const g = resolveDocumentRoots(docOf(
      withLink('PartDesign::Body', 'Body', 'Tip', 'Pad'),
      withLink('App::Link', 'Link003', 'LinkedObject', 'Body'),
      { type: 'App::DocumentObjectGroup', name: 'Group001', properties: new Map([['Group', linkList('Group', ['Link003'])]]) },
    ));
    expect(g.roots.has('Group001')).toBe(true);
    expect(g.consumed.has('Link003')).toBe(true);
    expect(g.roots.has('Link003')).toBe(false);

    // 链接到无 Tip 的空 Body：Link.Shape 为空 ⇒ 组无运行时 Shape，不消费、不作 root
    const empty = resolveDocumentRoots(docOf(
      { type: 'PartDesign::Body', name: 'Body', properties: new Map() },
      withLink('App::Link', 'LinkEmpty', 'LinkedObject', 'Body'),
      { type: 'App::DocumentObjectGroup', name: 'GroupEmpty', properties: new Map([['Group', linkList('Group', ['LinkEmpty'])]]) },
    ));
    expect(empty.roots.has('GroupEmpty')).toBe(false);
    expect(empty.consumed.has('LinkEmpty')).toBe(false);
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

  it('0 字节 Shape .brp 的消费者（飞羽2.2 Offset / 曲面异形吊坠 Body）不消费、不作 root', () => {
    const shapeProp = (file: string) => prop('Shape', [link('Part', 'Part', { file })]);
    const d = docOf(
      { type: 'Part::Extrusion', name: 'Extrude', properties: new Map([['Shape', shapeProp('Extrude.Shape.brp')]]) },
      { type: 'Part::Offset', name: 'Offset', properties: new Map([
        ['Base', link('Link', 'Link', { value: 'Extrude' })],
        ['Shape', shapeProp('Offset.Shape.brp')],
      ]) },
      { type: 'PartDesign::SubShapeBinder', name: 'Binder', properties: new Map([['Shape', shapeProp('PartShape7.brp')]]) },
      { type: 'PartDesign::Body', name: 'Body', properties: new Map([['Shape', shapeProp('PartShape.brp')]]) },
    );
    const g = resolveDocumentRoots(d, new Set(['Offset.Shape.brp', 'PartShape.brp']));
    expect(g.consumed.has('Extrude')).toBe(false);
    expect(g.roots.has('Extrude')).toBe(true);
    expect(g.roots.has('Offset')).toBe(false);
    expect(g.consumed.has('Binder')).toBe(false);
    expect(g.roots.has('Binder')).toBe(true);
    expect(g.roots.has('Body')).toBe(false);
    // outgoing 仍保留文档链接事实，只是不产生消费边
    expect(g.outgoing.get('Offset')?.has('Extrude')).toBe(true);

    // 带 Tip 的 Body 即使缓存 0 字节也会从 Tip 重算，仍是消费者
    const g2 = resolveDocumentRoots(docOf(
      { type: 'PartDesign::ShapeBinder', name: 'CopySectionCutY', properties: new Map([['Shape', shapeProp('PartShapeA.brp')]]) },
      { type: 'PartDesign::Body', name: 'Body', properties: new Map([
        ['Shape', shapeProp('Body.Shape.brp')],
        ['Group', linkList('Group', ['CopySectionCutY'])],
        ['Tip', prop('Tip', [link('Link', 'Link', { value: 'Hole' })])],
      ]) },
    ), new Set(['Body.Shape.brp']));
    expect(g2.consumed.has('CopySectionCutY')).toBe(true);
    expect(g2.roots.has('CopySectionCutY')).toBe(false);
  });

  it('empty document yields empty graph', () => {
    const g = resolveDocumentRoots(docOf());
    expect(g.consumed.size).toBe(0);
    expect(g.roots.size).toBe(0);
    expect(g.outgoing.size).toBe(0);
  });

  it('Tip-less Body neither consumes its members nor becomes a root (智能红外探测仪原型 Body003/Body006)', () => {
    const g = resolveDocumentRoots(docOf(
      { type: 'PartDesign::Body', name: 'Body003', properties: new Map([
        ['Group', linkList('Group', ['Binder'])],
      ]) },
      { type: 'PartDesign::SubShapeBinder', name: 'Binder', properties: new Map([
        ['Support', prop('Support', [link('Link', 'Link', { value: 'Body002' })])],
      ]) },
      withLink('PartDesign::Body', 'Body002', 'Tip', 'Pad'),
      withLink('PartDesign::Pad', 'Pad', 'Profile', 'Sketch'),
    ));
    // 空 Body（无 Tip）⇒ 不消费 Binder、自身也不是 root；Binder 与 Body002 都是 root。
    expect(g.consumed.has('Binder')).toBe(false);
    expect(g.roots.has('Binder')).toBe(true);
    expect(g.roots.has('Body003')).toBe(false);
    // Binder 自身有 Shape ⇒ 它的 Support 指向的 Body002 被消费（truth 同口径）。
    expect(g.consumed.has('Body002')).toBe(true);
  });});
