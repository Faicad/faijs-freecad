import { describe, expect, it } from 'vitest';
import { parseDocumentXml } from './document.js';
import type { FcstdDocument } from './document.js';
import { resolveDocSemantics, DOC_SEMANTICS_SOURCE_REFS } from './doc-semantics.js';

interface ObjSpec {
  name: string;
  type: string;
  /** raw <Property ...>...</Property> XML fragments */
  props?: string[];
}

const shape = (file: string) =>
  `<Property name="Shape" type="Part::PropertyPartShape"><Part file="${file}" /></Property>`;
const group = (...members: string[]) =>
  `<Property name="Group" type="App::PropertyLinkList"><LinkList count="${members.length}">` +
  members.map((m) => `<Link value="${m}"/>`).join('') +
  `</LinkList></Property>`;
const links = (propName: string, ...members: string[]) =>
  `<Property name="${propName}" type="App::PropertyLinkList"><LinkList count="${members.length}">` +
  members.map((m) => `<Link value="${m}"/>`).join('') +
  `</LinkList></Property>`;
const link = (propName: string, value: string) =>
  `<Property name="${propName}" type="App::PropertyLink"><Link value="${value}"/></Property>`;
const xlink = (propName: string, value: string) =>
  `<Property name="${propName}" type="App::PropertyXLink"><XLink file="" stamp="" name="${value}"/></Property>`;
const hidden = `<Property name="Visibility" type="App::Bool"><Bool value="false"/></Property>`;

async function build(objs: ObjSpec[], nullShapeFiles?: string[]): Promise<{
  doc: FcstdDocument;
  sem: ReturnType<typeof resolveDocSemantics>;
}> {
  const xml =
    `<Document><Objects>` +
    objs.map((o) => `<Object type="${o.type}" name="${o.name}" />`).join('') +
    `</Objects><ObjectData Count="${objs.length}">` +
    objs
      .map(
        (o) =>
          `<Object name="${o.name}"><Properties Count="${o.props?.length ?? 0}">` +
          (o.props ?? []).join('') +
          `</Properties></Object>`,
      )
      .join('') +
    `</ObjectData></Document>`;
  const parsed = await parseDocumentXml(xml);
  if (!parsed.ok) throw new Error(parsed.error.message);
  return { doc: parsed.value, sem: resolveDocSemantics(parsed.value, new Set(nullShapeFiles ?? [])) };
}

describe('DocSemanticsResolver (N2: Group/Compound/Link/container root semantics)', () => {
  it('registers FreeCAD sourceRefs for every root rule', () => {
    expect(DOC_SEMANTICS_SOURCE_REFS.length).toBe(10);
    for (const ref of DOC_SEMANTICS_SOURCE_REFS) expect(ref).toMatch(/^src\/.+:\d+$/);
  });

  it('plain group with visible members is the only root; hidden member stays consumed but excluded from group geometry', async () => {
    const { sem } = await build([
      { name: 'A', type: 'Part::Feature', props: [shape('PartShape.brp')] },
      { name: 'B', type: 'Part::Feature', props: [shape('PartShape1.brp'), hidden] },
      { name: 'C', type: 'App::DocumentObjectGroup', props: [group('D')] },
      { name: 'D', type: 'Part::Feature', props: [shape('PartShape2.brp')] },
      { name: 'G', type: 'App::DocumentObjectGroup', props: [group('A', 'B', 'C')] },
    ]);
    expect(sem.roots).toEqual(['G']);
    expect(sem.consumed.has('A')).toBe(true);
    expect(sem.consumed.has('B')).toBe(true);
    expect(sem.consumed.has('C')).toBe(true);
    expect(sem.consumed.has('D')).toBe(true);
    expect(sem.objects.get('G')?.shapeSource.kind).toBe('group-compound');
    expect(sem.composites.get('G')?.memberNames).toEqual(['A', 'B', 'C']);
    expect(sem.composites.get('G')?.visibleMemberNames).toEqual(['A', 'C']);
    expect(sem.composites.get('G')?.multiplicity).toEqual({ A: 1, B: 1, C: 1 });
  });

  it('group whose members are all hidden has no runtime Shape: hidden members become roots themselves', async () => {
    const { sem } = await build([
      { name: 'A', type: 'Part::Feature', props: [shape('PartShape.brp'), hidden] },
      { name: 'B', type: 'Part::Feature', props: [shape('PartShape1.brp'), hidden] },
      { name: 'G', type: 'App::DocumentObjectGroup', props: [group('A', 'B')] },
    ]);
    expect(sem.objects.get('G')?.shapeBearing).toBe(false);
    expect(sem.roots).toEqual(['A', 'B']);
    expect(sem.consumed.size).toBe(0);
  });

  it('nested group with no visible shape member does not make outer group a root', async () => {
    const { sem } = await build([
      { name: 'D', type: 'Part::Feature', props: [shape('PartShape.brp'), hidden] },
      { name: 'C', type: 'App::DocumentObjectGroup', props: [group('D')] },
      { name: 'G', type: 'App::DocumentObjectGroup', props: [group('C')] },
    ]);
    expect(sem.objects.get('C')?.shapeBearing).toBe(false);
    expect(sem.objects.get('G')?.shapeBearing).toBe(false);
    expect(sem.roots).toEqual(['D']);
  });

  it('App::Part is a pure container: not a root, does not consume; Body consumes its Group and is a root via Tip', async () => {
    const { sem } = await build([
      { name: 'A', type: 'Part::Feature', props: [shape('PartShape.brp')] },
      { name: 'Sketch', type: 'Sketcher::SketchObject', props: [shape('PartShape1.brp')] },
      { name: 'Pad', type: 'Part::Feature', props: [shape('PartShape2.brp')] },
      {
        name: 'Body', type: 'PartDesign::Body',
        props: [group('Sketch', 'Pad'), link('Tip', 'Pad')],
      },
      { name: 'Part', type: 'App::Part', props: [group('A', 'Body')] },
    ]);
    expect(sem.roots).toEqual(['A', 'Body']);
    expect(sem.objects.get('Part')?.excluded).toBe('pure-container');
    expect(sem.objects.get('Body')?.shapeSource.kind).toBe('body-tip');
    expect(sem.composites.get('Body')?.memberNames).toEqual(['Pad']);
    expect(sem.hasContainer).toBe(true);
  });

  it('PartDesign::Body without Tip has no Shape and does not consume its members', async () => {
    const { sem } = await build([
      { name: 'Bind', type: 'Part::Feature', props: [shape('PartShape.brp')] },
      { name: 'Body', type: 'PartDesign::Body', props: [group('Bind')] },
    ]);
    expect(sem.objects.get('Body')?.shapeBearing).toBe(false);
    expect(sem.roots).toEqual(['Bind']);
  });

  it('Part::Compound is a composite root consuming its Links; empty Links produces no root', async () => {
    const nonEmpty = await build([
      { name: 'A', type: 'Part::Feature', props: [shape('PartShape.brp')] },
      { name: 'B', type: 'Part::Feature', props: [shape('PartShape1.brp')] },
      { name: 'C', type: 'Part::Compound', props: [links('Links', 'A', 'B', 'A')] },
    ]);
    expect(nonEmpty.sem.roots).toEqual(['C']);
    expect(nonEmpty.sem.objects.get('C')?.shapeSource.kind).toBe('compound-links');
    expect(nonEmpty.sem.composites.get('C')?.memberNames).toEqual(['A', 'B']);

    const empty = await build([
      { name: 'C', type: 'Part::Compound', props: [links('Links')] },
    ]);
    expect(empty.sem.roots).toEqual([]);
    expect(empty.sem.emptyGeometry).toBe(true);
  });

  it('App::Link derives its Shape from the linked target, consumes it, and keeps one composite member regardless of ElementCount', async () => {
    const { sem } = await build([
      { name: 'A', type: 'Part::Feature', props: [shape('PartShape.brp')] },
      {
        name: 'L', type: 'App::Link',
        props: [
          xlink('LinkedObject', 'A'),
          `<Property name="ElementCount" type="App::PropertyIntegerConstraint"><Integer value="4"/></Property>`,
        ],
      },
    ]);
    expect(sem.roots).toEqual(['L']);
    expect(sem.objects.get('L')?.shapeSource.kind).toBe('link-target');
    expect(sem.consumed.has('A')).toBe(true);
    expect(sem.composites.get('L')?.memberNames).toEqual(['A']);
    expect(sem.composites.get('L')?.multiplicity).toEqual({ A: 1 });
  });

  it('App::Link to an all-hidden group has no Shape; the hidden members stay roots', async () => {
    const { sem } = await build([
      { name: 'A', type: 'Part::Feature', props: [shape('PartShape.brp'), hidden] },
      { name: 'G', type: 'App::DocumentObjectGroup', props: [group('A')] },
      { name: 'L', type: 'App::Link', props: [xlink('LinkedObject', 'G')] },
    ]);
    expect(sem.objects.get('L')?.shapeBearing).toBe(false);
    expect(sem.roots).toEqual(['A']);
  });

  it('datum and sketch objects neither become roots nor consume others', async () => {
    const { sem } = await build([
      { name: 'Plane', type: 'PartDesign::Plane' },
      { name: 'Sketch', type: 'Sketcher::SketchObject', props: [shape('PartShape.brp'), link('Support', 'A')] },
      { name: 'A', type: 'Part::Feature', props: [shape('PartShape1.brp')] },
    ]);
    expect(sem.objects.get('Plane')?.excluded).toBe('datum');
    expect(sem.objects.get('Sketch')?.excluded).toBe('sketch');
    expect(sem.roots).toEqual(['A']);
  });

  it('0-byte .brp Shape means null runtime Shape: not a root and not a consumer', async () => {
    const { sem } = await build(
      [
        { name: 'A', type: 'Part::Feature', props: [shape('PartShape.brp')] },
        { name: 'F', type: 'Part::Feature', props: [shape('PartShape1.brp')] },
        { name: 'K', type: 'Part::MultiFuse', props: [shape('PartShape2.brp'), links('Shapes', 'A', 'F')] },
      ],
      ['PartShape2.brp'],
    );
    expect(sem.objects.get('K')?.shapeBearing).toBe(false);
    // K 无运行时 Shape ⇒ 不消费 A/F，两者都仍是根（truth pick_roots 同口径）
    expect(sem.roots).toEqual(['A', 'F']);
  });
});