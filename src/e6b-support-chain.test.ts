/**
 * E6b — support-chain root mirroring (docs/plans/2026-11-12-e6b-support-chain-root-mirroring.md).
 *
 * Two translator changes, both statically decided at convert time:
 *
 * 1. Pad Support fusion (feature-translate.ts): a Body-less Pad whose profile
 *    sketch attaches to a prior PartDesign feature (`Sketch.Support`, a
 *    LinkSub — invisible to truth's `<Link value=…>` ref extraction) FUSES its
 *    extrusion onto that support in FreeCAD, so we emit
 *    `<Pad>__ext = cad.extrude(profile)` + `<Pad> = cad.union(<support>, <Pad>__ext)`.
 *
 * 2. Truth-root revival (codegen.ts lower()): in container-less documents,
 *    truth compounds EVERY shape-carrying object that no `<Link value=…>`
 *    references (Support chains hide in `<LinkSub>`, so chain intermediates are
 *    all truth roots), then applies drop_cumulative_part_design. We mirror
 *    that terminal set: revived truth roots (ANY type — `Part::Revolution`
 *    support chains compound exactly like PD features) rejoin the compound in
 *    doc order; `dropSubsumed` participants stay PD-gated (the kernel port of
 *    the truth drop never drops or subsumes via a non-PD member).
 *    Link-referenced intermediates (BaseFeature chains) and container-full
 *    documents revive nothing — emission byte-identical.
 */
import { describe, it, expect } from 'vitest';
import { translateObject } from './feature-translate.js';
import { generateModel } from './codegen.js';
import type { FcstdDocument, FcstdObject, FcstdProperty } from './document.js';
import type { Contour, SketchGeom, SketchConstraint } from '@faicad/faijs/sketch';

// ---------------------------------------------------------------- fixtures

function simpleObj(type: string, name: string, props: Record<string, Record<string, string>> = {}): FcstdObject {
  const properties = new Map(
    Object.entries(props).map(([k, attrs]) => [
      k,
      {
        name: k,
        type: '',
        tagName: 'Property',
        children: [{ name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: attrs }],
        valueXml: '',
        valueText: '',
        attributes: {},
      } as never,
    ]),
  );
  return { type, name, properties };
}

/** `<Property name="…"><LinkSub value="…" count="N"><Sub value="…"/></LinkSub></Property>` */
function withLinkSub(obj: FcstdObject, name: string, target: string, subs: string[]): FcstdObject {
  obj.properties.set(name, {
    name, type: 'App::PropertyLinkSub', tagName: 'Property',
    children: [{
      name: 'LinkSub', type: '', tagName: 'LinkSub',
      children: subs.map((s) => ({
        name: 'Sub', type: '', tagName: 'Sub', children: [], valueXml: '', valueText: '', attributes: { value: s },
      })),
      valueXml: '', valueText: '', attributes: { value: target, count: String(subs.length) },
    }],
    valueXml: '', valueText: '', attributes: {},
  });
  return obj;
}

/** `<Property name="Model"><LinkList><Link value=…/>…</LinkList></Property>` (a Body's member list). */
function bodyWithMembers(members: string[]): FcstdObject {
  const o = simpleObj('PartDesign::Body', 'Body', {});
  o.properties.set('Model', {
    name: 'Model', type: 'App::PropertyLinkList', tagName: 'Property',
    children: [{
      name: 'Model', type: '', tagName: 'LinkList',
      children: members.map((m) => ({
        name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value: m },
      })),
      valueXml: '', valueText: '', attributes: { count: String(members.length) },
    }],
    valueXml: '', valueText: '', attributes: {},
  });
  return o;
}

/** A non-identity sketch Placement property (`<PropertyPlacement Px… Q3/>`). */
function withPlacement(obj: FcstdObject, px: number): FcstdObject {
  obj.properties.set('Placement', {
    name: 'Placement', type: 'App::PropertyPlacement', tagName: 'Property',
    children: [{
      name: 'PropertyPlacement', type: '', tagName: 'PropertyPlacement', children: [],
      valueXml: '', valueText: '',
      attributes: {
        Px: String(px), Py: '0', Pz: '0',
        Q0: '0', Q1: '0', Q2: '0', Q3: '1',
      },
    }],
    valueXml: '', valueText: '', attributes: {},
  } as FcstdProperty);
  return obj;
}

/** A feature Placement with an arbitrary quaternion (x,y,z,w) — the SAE shape
 * (every feature carries Rx(90°): Q0=Q3≈0.7071). */
function withQuatPlacement(obj: FcstdObject, q0: string, q1: string, q2: string, q3: string, px = '0'): FcstdObject {
  obj.properties.set('Placement', {
    name: 'Placement', type: 'App::PropertyPlacement', tagName: 'Property',
    children: [{
      name: 'PropertyPlacement', type: '', tagName: 'PropertyPlacement', children: [],
      valueXml: '', valueText: '',
      attributes: { Px: px, Py: '0', Pz: '0', Q0: q0, Q1: q1, Q2: q2, Q3: q3 },
    }],
    valueXml: '', valueText: '', attributes: {},
  } as FcstdProperty);
  return obj;
}

/** A unit square of 4 lines — the parametric sketch input for the codegen cases. */
function squareGeoms(): SketchGeom[] {
  return [
    { kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },
    { kind: 'line', x1: 10, y1: 0, x2: 10, y2: 10 },
    { kind: 'line', x1: 10, y1: 10, x2: 0, y2: 10 },
    { kind: 'line', x1: 0, y1: 10, x2: 0, y2: 0 },
  ];
}

const NO_CONTOURS = new Map<string, Contour[]>();

function docOf(objects: FcstdObject[]): FcstdDocument {
  return { objects, typeIndex: new Map(), meta: new Map() };
}

// ------------------------------------------------------- Pad Support fusion

describe('E6b Pad Support fusion (Body-less support chains)', () => {
  const supportSketch = () =>
    withLinkSub(simpleObj('Sketcher::SketchObject', 'Sketch002', {}), 'Support', 'Pocket', ['Face6']);
  const pad001 = () =>
    simpleObj('PartDesign::Pad', 'Pad001', {
      Profile: { value: 'Sketch002' },
      Length: { value: '10' },
      Shape: { file: 'Pad001.Shape.brp' },
    });
  /** Pocket exists, was translated (var 'Pocket'), and carries a Shape member. */
  const pocketDoc = () => [
    supportSketch(),
    pad001(),
    simpleObj('PartDesign::Pocket', 'Pocket', { Shape: { file: 'Pocket.Shape.brp' } }),
  ];

  it('fuses onto the sketch Support target: extrude + union(support, ext)', () => {
    const v = translateObject(
      pad001(),
      (dep) => (dep === 'Sketch002' ? 'Sketch002' : dep === 'Pocket' ? 'Pocket' : undefined),
      pocketDoc(),
    );
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(v.reason).toBe('pad-support-fusion');
      expect(v.calls.map((c) => c.op)).toEqual(['cad.extrude', 'cad.union']);
      expect(v.calls[0]!.out).toBe('Pad001__ext');
      expect(v.calls[0]!.inputs).toEqual(['Sketch002']);
      expect(v.calls[1]!.out).toBe('Pad001');
      expect(v.calls[1]!.inputs).toEqual(['Pocket', 'Pad001__ext']);
    }
  });

  it('stays standalone when the sketch has no Support (legacy Pad)', () => {
    const docObjects = [simpleObj('Sketcher::SketchObject', 'Sketch002', {}), pad001(), pocketDoc()[2]!];
    const v = translateObject(
      pad001(),
      (dep) => (dep === 'Sketch002' ? 'Sketch002' : dep === 'Pocket' ? 'Pocket' : undefined),
      docObjects,
    );
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(v.reason).toBe('pad-extrude');
      expect(v.calls.map((c) => c.op)).toEqual(['cad.extrude']);
    }
  });

  it('stays standalone when the Support is a datum plane (attachment-only)', () => {
    const docObjects = [
      withLinkSub(simpleObj('Sketcher::SketchObject', 'Sketch002', {}), 'Support', 'Plane', ['']),
      pad001(),
      simpleObj('PartDesign::Plane', 'Plane', {}),
    ];
    const v = translateObject(
      pad001(),
      (dep) => (dep === 'Sketch002' ? 'Sketch002' : undefined),
      docObjects,
    );
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') expect(v.calls.map((c) => c.op)).toEqual(['cad.extrude']);
  });

  it('stays standalone when the Pad is a PartDesign::Body member (chain discipline owns fusion)', () => {
    const docObjects = [...pocketDoc(), bodyWithMembers(['Pad001'])];
    const v = translateObject(
      pad001(),
      (dep) => (dep === 'Sketch002' ? 'Sketch002' : dep === 'Pocket' ? 'Pocket' : undefined),
      docObjects,
    );
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') expect(v.calls.map((c) => c.op)).toEqual(['cad.extrude']);
  });

  it('bakes explicitly when the Support target is a PartDesign solid with no translated var', () => {
    // Pocket present in the doc but NOT translated (no var).
    const v = translateObject(
      pad001(),
      (dep) => (dep === 'Sketch002' ? 'Sketch002' : undefined),
      pocketDoc(),
    );
    expect(v.kind).toBe('baked');
    if (v.kind === 'baked') expect(v.reason).toBe('pad-support-base-untranslated');
  });

  it('refuses the fusion when a non-identity sketch placement is not frame-carried (frame-unsafe union)', () => {
    const docObjects = [withPlacement(supportSketch(), 5), pad001(), pocketDoc()[2]!];
    const v = translateObject(
      pad001(),
      (dep) => (dep === 'Sketch002' ? 'Sketch002' : dep === 'Pocket' ? 'Pocket' : undefined),
      docObjects,
    );
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') expect(v.calls.map((c) => c.op)).toEqual(['cad.extrude']);
  });

  it('fuses when the placed sketch IS frame-carried (A3 plane frame lands it in world coords)', () => {
    const docObjects = [withPlacement(supportSketch(), 5), pad001(), pocketDoc()[2]!];
    const v = translateObject(
      pad001(),
      (dep) => (dep === 'Sketch002' ? 'Sketch002' : dep === 'Pocket' ? 'Pocket' : undefined),
      docObjects,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      new Set(['Sketch002']),
    );
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(v.reason).toBe('pad-support-fusion');
      expect(v.calls.map((c) => c.op)).toEqual(['cad.extrude', 'cad.union']);
    }
  });
});

// -------------------------------------------------------- truth-root revival

describe('E6b truth-root revival (container-less terminal set mirroring)', () => {
  /** Sketch001→Pad, Sketch002→Pocket, Sketch003→Pocket001 — a Body-less chain
   * via the P1.3 loose-chain head (no Support, no BaseFeature, no containers).
   * Every feature is a truth root: nothing `<Link value=…>`-references them. */
  function looseChainDoc(): FcstdDocument {
    return docOf([
      simpleObj('Sketcher::SketchObject', 'Sketch001', { Shape: { file: 'Sketch001.Shape.brp' } }),
      simpleObj('PartDesign::Pad', 'Pad', {
        Profile: { value: 'Sketch001' }, Length: { value: '10' }, Shape: { file: 'Pad.Shape.brp' },
      }),
      simpleObj('Sketcher::SketchObject', 'Sketch002', { Shape: { file: 'Sketch002.Shape.brp' } }),
      simpleObj('PartDesign::Pocket', 'Pocket', {
        Profile: { value: 'Sketch002' }, Length: { value: '5' }, Shape: { file: 'Pocket.Shape.brp' },
      }),
      simpleObj('Sketcher::SketchObject', 'Sketch003', { Shape: { file: 'Sketch003.Shape.brp' } }),
      simpleObj('PartDesign::Pocket', 'Pocket001', {
        Profile: { value: 'Sketch003' }, Length: { value: '2' }, Shape: { file: 'Pocket001.Shape.brp' },
      }),
    ]);
  }

  const sketchInputsOf = (names: string[]) =>
    new Map(names.map((n) => [n, { geoms: squareGeoms(), constraints: [] as SketchConstraint[] }]));
  const verdictsOf = (names: string[]) =>
    new Map(names.map((n) => [n, { level: 'L0' as const, loopCount: 1 }]));

  it('revives chain-intermediate truth roots in doc order and marks them dropSubsumed', () => {
    const doc = looseChainDoc();
    const r = generateModel(
      doc,
      verdictsOf(['Sketch001', 'Sketch002', 'Sketch003']),
      NO_CONTOURS,
      'test',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      sketchInputsOf(['Sketch001', 'Sketch002', 'Sketch003']),
    );
    // The chain consumed Pad and Pocket; the structural root is Pocket001 alone.
    // Truth compounds all three (no `<Link value=…>` refs) — the revival must
    // mirror that terminal set, doc-ordered, with every member drop-eligible.
    expect(r.code).toContain(
      'let assembly = cad.compound({ members: [Pad, Pocket, Pocket001], dropSubsumed: [0, 1, 2] });',
    );
  });

  it('does not revive `<Link value=…>`-referenced intermediates (BaseFeature chains)', () => {
    const doc = looseChainDoc();
    // BaseFeature Links make Pad/Pocket referenced — they are NOT truth roots,
    // truth drops nothing, and the revival list must stay empty.
    doc.objects[3]!.properties.set('BaseFeature', {
      name: 'BaseFeature', type: 'App::PropertyLink', tagName: 'Property',
      children: [{ name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value: 'Pad' } }],
      valueXml: '', valueText: '', attributes: {},
    });
    doc.objects[5]!.properties.set('BaseFeature', {
      name: 'BaseFeature', type: 'App::PropertyLink', tagName: 'Property',
      children: [{ name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value: 'Pocket' } }],
      valueXml: '', valueText: '', attributes: {},
    });
    const r = generateModel(
      doc,
      verdictsOf(['Sketch001', 'Sketch002', 'Sketch003']),
      NO_CONTOURS,
      'test',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      sketchInputsOf(['Sketch001', 'Sketch002', 'Sketch003']),
    );
    expect(r.code).not.toContain('dropSubsumed');
    expect(r.code).not.toContain('cad.compound');
  });

  it('never revives in container-full documents (truth applies no drop there either)', () => {
    const doc = looseChainDoc();
    doc.objects.push(bodyWithMembers([]));
    const r = generateModel(
      doc,
      verdictsOf(['Sketch001', 'Sketch002', 'Sketch003']),
      NO_CONTOURS,
      'test',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      sketchInputsOf(['Sketch001', 'Sketch002', 'Sketch003']),
    );
    expect(r.code).not.toContain('dropSubsumed');
  });

  it('models a non-empty DocumentObjectGroup as a compound that consumes its members', () => {
    const doc = looseChainDoc();
    // G-group (2026-12-21, fixtures/library 015): FreeCAD ≥1.1 gives a
    // non-empty App::DocumentObjectGroup a RUNTIME Shape equal to the compound
    // of its members' shapes (`_Part_ShapeCache`; empty group → Shape None).
    // Truth reads `o.Shape` directly, so it roots the group AND the Group link
    // puts every member in its InList (consumed). Mirror both halves: emit an
    // explicit compound and consume Pocket through it.
    const group = simpleObj('App::DocumentObjectGroup', 'Group', {});
    group.properties.set('Group', {
      name: 'Group', type: 'App::PropertyLinkList', tagName: 'Property',
      children: [{
        name: 'Group', type: '', tagName: 'LinkList',
        children: [{ name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value: 'Pocket' } }],
        valueXml: '', valueText: '', attributes: { count: '1' },
      }],
      valueXml: '', valueText: '', attributes: {},
    });
    doc.objects.push(group);
    const r = generateModel(
      doc,
      verdictsOf(['Sketch001', 'Sketch002', 'Sketch003']),
      NO_CONTOURS,
      'test',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      sketchInputsOf(['Sketch001', 'Sketch002', 'Sketch003']),
    );
    // 容器成员各自 clone：真值按出现次数累加，共享 TShape 不能被 compound 去重。
    expect(r.code).toContain('let Group = cad.compound({ members: [cad.clone(Pocket)] });');
    expect(r.code).not.toContain('members: [Pad, Pocket, Pocket001]');
  });

  it('wires the fused support chain end to end (Dir_F shape: Pad→Pocket→Pad001 with Support fusion)', () => {
    const doc = docOf([
      simpleObj('Sketcher::SketchObject', 'Sketch001', { Shape: { file: 'Sketch001.Shape.brp' } }),
      simpleObj('PartDesign::Pad', 'Pad', {
        Profile: { value: 'Sketch001' }, Length: { value: '10' }, Shape: { file: 'Pad.Shape.brp' },
      }),
      // Sketch002 attaches to Pad; the Pocket cuts from the loose chain head.
      withLinkSub(simpleObj('Sketcher::SketchObject', 'Sketch002', { Shape: { file: 'Sketch002.Shape.brp' } }), 'Support', 'Pad', ['Face6']),
      simpleObj('PartDesign::Pocket', 'Pocket', {
        Profile: { value: 'Sketch002' }, Length: { value: '5' }, Shape: { file: 'Pocket.Shape.brp' },
      }),
      // Sketch003 attaches to Pocket; Pad001 FUSES onto it via Support.
      withLinkSub(simpleObj('Sketcher::SketchObject', 'Sketch003', { Shape: { file: 'Sketch003.Shape.brp' } }), 'Support', 'Pocket', ['Face6']),
      simpleObj('PartDesign::Pad', 'Pad001', {
        Profile: { value: 'Sketch003' }, Length: { value: '3' }, Shape: { file: 'Pad001.Shape.brp' },
      }),
    ]);
    const r = generateModel(
      doc,
      verdictsOf(['Sketch001', 'Sketch002', 'Sketch003']),
      NO_CONTOURS,
      'test',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      sketchInputsOf(['Sketch001', 'Sketch002', 'Sketch003']),
    );
    // The fusion consumed Pocket; the terminal set still mirrors truth.
    expect(r.code).toContain('let Pad001 = cad.union(Pocket, Pad001__ext);');
    expect(r.code).toContain(
      'let assembly = cad.compound({ members: [Pad, Pocket, Pad001], dropSubsumed: [0, 1, 2] });',
    );
  });
});

// ------------------------------------------- E6b-2: revived-root Placement

describe('E6b-2 revived-root Placement (truth applies each root brep\'s own Placement)', () => {
  /** Same loose chain, with per-feature Placements: Pad Rx(90°) (the SAE
   * shape), Pocket translated +2 x (identity rotation), Pocket001 identity
   * (no wrap — byte-identical legacy emission for that member). */
  function placedLooseChainDoc(): FcstdDocument {
    const doc = docOf([
      simpleObj('Sketcher::SketchObject', 'Sketch001', { Shape: { file: 'Sketch001.Shape.brp' } }),
      withQuatPlacement(
        simpleObj('PartDesign::Pad', 'Pad', {
          Profile: { value: 'Sketch001' }, Length: { value: '10' }, Shape: { file: 'Pad.Shape.brp' },
        }),
        '0.7071067811865476', '0', '0', '0.7071067811865476',
      ),
      simpleObj('Sketcher::SketchObject', 'Sketch002', { Shape: { file: 'Sketch002.Shape.brp' } }),
      withPlacement(
        simpleObj('PartDesign::Pocket', 'Pocket', {
          Profile: { value: 'Sketch002' }, Length: { value: '5' }, Shape: { file: 'Pocket.Shape.brp' },
        }),
        2,
      ),
      simpleObj('Sketcher::SketchObject', 'Sketch003', { Shape: { file: 'Sketch003.Shape.brp' } }),
      simpleObj('PartDesign::Pocket', 'Pocket001', {
        Profile: { value: 'Sketch003' }, Length: { value: '2' }, Shape: { file: 'Pocket001.Shape.brp' },
      }),
    ]);
    return doc;
  }

  const sketchInputsOf = (names: string[]) =>
    new Map(names.map((n) => [n, { geoms: squareGeoms(), constraints: [] as SketchConstraint[] }]));
  const verdictsOf = (names: string[]) =>
    new Map(names.map((n) => [n, { level: 'L0' as const, loopCount: 1 }]));

  it('wraps only non-identity-Placement roots in cad.place copies before the compound', () => {
    const r = generateModel(
      placedLooseChainDoc(),
      verdictsOf(['Sketch001', 'Sketch002', 'Sketch003']),
      NO_CONTOURS,
      'test',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      sketchInputsOf(['Sketch001', 'Sketch002', 'Sketch003']),
    );
    // Rotated feature: the full SAE-style Rx(90°) placement.
    expect(r.code).toContain(
      'let Pad__fp = cad.place(Pad, { rotation: [0.7071067811865476,0,0,0.7071067811865476], position: [0,0,0] });',
    );
    // Translated feature: identity rotation still renders explicitly.
    expect(r.code).toContain(
      'let Pocket__fp = cad.place(Pocket, { rotation: [0,0,0,1], position: [2,0,0] });',
    );
    // Identity-Placement feature: no copy, legacy bare member.
    expect(r.code).not.toContain('Pocket001__fp');
    // The compound consumes the placed copies; drop indices follow the
    // renamed members (doc order preserved).
    expect(r.code).toContain(
      'let assembly = cad.compound({ members: [Pad__fp, Pocket__fp, Pocket001], dropSubsumed: [0, 1, 2] });',
    );
  });

  it('emits no cad.place when every feature Placement is identity (byte-identical legacy)', () => {
    const doc = placedLooseChainDoc();
    // Strip back to identity: Pad and Pocket lose their Placement properties.
    doc.objects[1]!.properties.delete('Placement');
    doc.objects[3]!.properties.delete('Placement');
    const r = generateModel(
      doc,
      verdictsOf(['Sketch001', 'Sketch002', 'Sketch003']),
      NO_CONTOURS,
      'test',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      sketchInputsOf(['Sketch001', 'Sketch002', 'Sketch003']),
    );
    expect(r.code).not.toContain('cad.place');
    expect(r.code).toContain(
      'let assembly = cad.compound({ members: [Pad, Pocket, Pocket001], dropSubsumed: [0, 1, 2] });',
    );
  });

  it('never places revived roots in container-full documents (no revival at all)', () => {
    const doc = placedLooseChainDoc();
    doc.objects.push(bodyWithMembers([]));
    const r = generateModel(
      doc,
      verdictsOf(['Sketch001', 'Sketch002', 'Sketch003']),
      NO_CONTOURS,
      'test',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      sketchInputsOf(['Sketch001', 'Sketch002', 'Sketch003']),
    );
    expect(r.code).not.toContain('__fp');
    expect(r.code).not.toContain('dropSubsumed');
  });
});

// --------------------------------- E6b-3: all-type revival, PD-gated drop

describe('E6b-3 all-type truth roots (Part::Revolution support chains — ISO4762 screws)', () => {
  /** The screw shape: Sketch → Part::Revolution (Part workbench!),
   * Sketch001 attaches to Revolve via Support (LinkSub), Pocket cuts the hex
   * socket from the loose chain head. Truth roots = Revolve + Pocket (any
   * type), drop participants = Pocket only (`is_pd`). */
  function screwDoc(): FcstdDocument {
    return docOf([
      simpleObj('Sketcher::SketchObject', 'Sketch', { Shape: { file: 'Sketch.Shape.brp' } }),
      simpleObj('Part::Revolution', 'Revolve', {
        Source: { value: 'Sketch' },
        Angle: { value: '360' },
        Axis: { valueX: '0', valueY: '0', valueZ: '1' },
        Shape: { file: 'Revolve.Shape.brp' },
      }),
      withLinkSub(
        simpleObj('Sketcher::SketchObject', 'Sketch001', { Shape: { file: 'Sketch001.Shape.brp' } }),
        'Support', 'Revolve', ['Face1'],
      ),
      simpleObj('PartDesign::Pocket', 'Pocket', {
        Profile: { value: 'Sketch001' }, Length: { value: '1.56' }, Shape: { file: 'Pocket.Shape.brp' },
      }),
    ]);
  }

  const sketchInputsOf = (names: string[]) =>
    new Map(names.map((n) => [n, { geoms: squareGeoms(), constraints: [] as SketchConstraint[] }]));
  const verdictsOf = (names: string[]) =>
    new Map(names.map((n) => [n, { level: 'L0' as const, loopCount: 1 }]));

  it('revives non-PD truth roots into the compound (members mirror truth)', () => {
    const r = generateModel(
      screwDoc(),
      verdictsOf(['Sketch', 'Sketch001']),
      NO_CONTOURS,
      'test',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      sketchInputsOf(['Sketch', 'Sketch001']),
    );
    // The chain consumed Revolve (subtract input) — truth still compounds it
    // next to Pocket: members [Revolve, Pocket], doc order.
    expect(r.code).toContain('let assembly = cad.compound({ members: [Revolve, Pocket] });');
    // Only Pocket is PD → a single drop participant → drop cannot fire →
    // no dropSubsumed (kernel: unlisted members never participate).
    expect(r.code).not.toContain('dropSubsumed');
  });

  it('wraps a non-PD revived root by its own non-identity Placement', () => {
    const doc = screwDoc();
    doc.objects[1] = withQuatPlacement(doc.objects[1]!, '0.7071067811865476', '0', '0', '0.7071067811865476');
    const r = generateModel(
      doc,
      verdictsOf(['Sketch', 'Sketch001']),
      NO_CONTOURS,
      'test',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      sketchInputsOf(['Sketch', 'Sketch001']),
    );
    expect(r.code).toContain(
      'let Revolve__fp = cad.place(Revolve, { rotation: [0.7071067811865476,0,0,0.7071067811865476], position: [0,0,0] });',
    );
    expect(r.code).toContain('let assembly = cad.compound({ members: [Revolve__fp, Pocket] });');
  });

  it('keeps non-PD members out of dropSubsumed when PD members coexist', () => {
    // Revolve (Part::) + Pad + Pocket (both PD): the drop participants are
    // the PD members only — Revolve compounds but neither drops nor subsumes.
    const doc = docOf([
      simpleObj('Sketcher::SketchObject', 'Sketch001', { Shape: { file: 'Sketch001.Shape.brp' } }),
      simpleObj('Part::Revolution', 'Revolve', {
        Source: { value: 'Sketch001' },
        Angle: { value: '360' },
        Axis: { valueX: '0', valueY: '0', valueZ: '1' },
        Shape: { file: 'Revolve.Shape.brp' },
      }),
      simpleObj('Sketcher::SketchObject', 'Sketch002', { Shape: { file: 'Sketch002.Shape.brp' } }),
      simpleObj('PartDesign::Pad', 'Pad', {
        Profile: { value: 'Sketch002' }, Length: { value: '10' }, Shape: { file: 'Pad.Shape.brp' },
      }),
      simpleObj('Sketcher::SketchObject', 'Sketch003', { Shape: { file: 'Sketch003.Shape.brp' } }),
      simpleObj('PartDesign::Pocket', 'Pocket', {
        Profile: { value: 'Sketch003' }, Length: { value: '2' }, Shape: { file: 'Pocket.Shape.brp' },
      }),
    ]);
    const r = generateModel(
      doc,
      verdictsOf(['Sketch001', 'Sketch002', 'Sketch003']),
      NO_CONTOURS,
      'test',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      sketchInputsOf(['Sketch001', 'Sketch002', 'Sketch003']),
    );
    // Revolve is member 0 but NOT a drop participant; Pad/Pocket are.
    expect(r.code).toContain(
      'let assembly = cad.compound({ members: [Revolve, Pad, Pocket], dropSubsumed: [1, 2] });',
    );
  });
});
