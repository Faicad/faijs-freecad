/**
 * M5 tests — dependency ordering (M5.1), code lowering (M5.2), statement
 * ids sN / variables (FCStd source object names, sanitized), multi-root
 * grouping, and M6 sketch→cad.profile wiring (Pad/Pocket become real
 * cad.extrude / cad.subtract calls).
 */
import { describe, it, expect } from 'vitest';
import { generateModel, bodyActiveChainNames, featureBaseChain } from './codegen.js';
import { planeBasis } from './placement.js';
import type { Contour } from '@faicad/faijs/sketch';
import type { FcstdDocument, FcstdObject, FcstdProperty } from './document.js';
import type { PartFeatureRebuild } from './rebuild/brep-analytic.js';
import type { DraftContour } from './draft-draw.js';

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

/** An App::PropertyLinkSub (with `<Sub>` children) as FreeCAD saves it. */
function withLinkSub(obj: FcstdObject, name: string, target: string, subs: string[]): FcstdObject {
  const linkSub: FcstdProperty = {
    name: 'LinkSub',
    type: '',
    tagName: 'LinkSub',
    children: subs.map((s) => ({
      name: 'Sub', type: '', tagName: 'Sub', children: [], valueXml: '', valueText: '', attributes: { value: s },
    })),
    valueXml: '',
    valueText: '',
    attributes: { value: target, count: String(subs.length) },
  };
  obj.properties.set(name, {
    name, type: 'App::PropertyLinkSub', tagName: 'Property',
    children: [linkSub], valueXml: '', valueText: '', attributes: {},
  });
  return obj;
}

/** An App::PropertyLinkList (`<LinkList><Link value=…/>…`) as FreeCAD saves it. */
function withLinkList(type: string, name: string, prop: string, members: string[]): FcstdObject {
  const o = simpleObj(type, name, {});
  o.properties.set(prop, {
    name: prop, type: 'App::PropertyLinkList', tagName: 'Property',
    children: [{
      name: prop, type: '', tagName: 'LinkList',
      children: members.map((m) => ({
        name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value: m },
      })),
      valueXml: '', valueText: '', attributes: { count: String(members.length) },
    }],
    valueXml: '', valueText: '', attributes: {},
  });
  return o;
}

/** A unit square contour (closed loop of 4 lines) used for sketch wiring. */
function square(): Contour[] {
  return [{
    closed: true,
    segments: [
      { kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },
      { kind: 'line', x1: 10, y1: 0, x2: 10, y2: 10 },
      { kind: 'line', x1: 10, y1: 10, x2: 0, y2: 10 },
      { kind: 'line', x1: 0, y1: 10, x2: 0, y2: 0 },
    ],
  }];
}

/** Empty contour map (no sketch wired). */
const NO_CONTOURS = new Map<string, Contour[]>();

describe('M5 codegen', () => {
  it("excludes a rebuild's document-linked upstream from the root compound (P2-R3 docConsumes)", () => {
    // HJC_040 Insert shape: Common (Part::MultiCommon) links Pocket via its
    // `Shapes` LinkList; the rebuild is self-contained (built from the frozen
    // shape), so Pocket stays code-unconsumed — the flat root sweep must
    // still exclude it from the assembly members, exactly like
    // export-fcstd-truth's referenced-set (truth compounds only the roots).
    const pocket: FcstdObject = simpleObj('Part::Box', 'Pocket', {});
    const shapes: FcstdProperty = {
      name: 'Shapes', type: 'App::PropertyLinkList', tagName: 'Property',
      children: [{
        name: 'LinkList', type: '', tagName: 'LinkList',
        children: [{
          name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '',
          attributes: { value: 'Pocket' },
        }],
        valueXml: '', valueText: '', attributes: {},
      }],
      valueXml: '', valueText: '', attributes: {},
    };
    const common: FcstdObject = { type: 'Part::MultiCommon', name: 'Common', properties: new Map([['Shapes', shapes]]) };
    const doc: FcstdDocument = {
      objects: [pocket, common],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const rect: DraftContour = {
      segments: [
        { kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },
        { kind: 'line', x1: 10, y1: 0, x2: 10, y2: 10 },
        { kind: 'line', x1: 10, y1: 10, x2: 0, y2: 10 },
        { kind: 'line', x1: 0, y1: 10, x2: 0, y2: 0 },
      ],
      closed: true,
    };
    const rebuilds = new Map<string, PartFeatureRebuild>([
      ['Common', { tier: 'prism', plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] }, contours: [rect], dir: [0, 0, 4] }],
    ]);
    const r = generateModel(doc, new Map(), NO_CONTOURS, 't', undefined, new Set(['Common']), undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, rebuilds);
    expect(r.code).toContain('let Pocket = cad.box(');
    expect(r.code).toContain('let Common = cad.extrude(');
    // Pocket is document-referenced by Common's Shapes → NOT a root member:
    // with Pocket excluded only Common remains a root, so NO compound is
    // emitted at all (single root) — and no assembly line mentions Pocket.
    expect(r.code).not.toContain('cad.compound');
    expect(r.code).not.toContain('members: [Pocket');
  });

  it('orders Box → Cut in dependency order and lowers to sN/<source-name>', () => {
    const doc: FcstdDocument = {
      objects: [
        // deliberately out of dependency order: Cut first
        simpleObj('Part::Cut', 'Cut', { Base: { value: 'Box' }, Tool: { value: 'Cyl' } }),
        simpleObj('Part::Box', 'Box', {}),
        simpleObj('Part::Cylinder', 'Cyl', {}),
        simpleObj('App::Origin', 'Origin', {}),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const result = generateModel(doc, new Map(), NO_CONTOURS, 'test');
    expect(result.calls.map((c) => c.op)).toEqual(['cad.box', 'cad.cylinder', 'cad.subtract']);
    expect(result.calls[2]!.inputs).toEqual(['Box', 'Cyl']);
    expect(result.code).toContain('let Box = cad.box(');
    expect(result.code).toContain('s0');
    expect(result.code).toContain('let Cut = cad.subtract(');
    // Origin preserved-only
    const origin = result.objects.find((o) => o.name === 'Origin');
    expect(origin).toMatchObject({ disposition: 'preserved-only' });
  });

  // G-2010 (2026-12-22, fixtures/library 031 Cut026..029): Part::Cut 是 Part
  // workbench 布尔，FC 语义为 `pl_cut ∘ (pl_base·base − pl_tool·tool)`——Base/Tool
  // 各带自己的 Placement，结果再带 Cut 自身 Placement。M8.3 的「只重定向刀体」口径把
  // `pl_cut` 误当成 `pl_tool` 施加给 tool，又漏掉对 subtract 结果施加 `pl_cut`：
  // 031 实测 Cut026 退化成原点处的完整球（工具被搬到 [-4.2,4.2,3.3] 与原点球
  // 不相交），Fusion001 静默吞掉四个穹顶，worst 1.26e-3。该口径只对 PartDesign
  // 减性特征成立（刀体是草图拉伸、与链头同帧）。
  it('G-2010: places the subtract RESULT of a Part::Cut with non-identity Placement, never its Tool', () => {
    const cut = simpleObj('Part::Cut', 'Cut', { Base: { value: 'Box' }, Tool: { value: 'Cyl' } });
    const doc: FcstdDocument = {
      objects: [
        cut,
        simpleObj('Part::Box', 'Box'),
        simpleObj('Part::Cylinder', 'Cyl'),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const placements = new Map([
      ['Cut', { p: [-4.2, 4.2, 3.3] as [number, number, number], q: [0, 0, 0, 1] as [number, number, number, number] }],
    ]);
    const r = generateModel(doc, new Map(), NO_CONTOURS, 'test', placements);
    const places = r.calls.filter((c) => c.op === 'cad.place');
    expect(places).toHaveLength(1);
    // 施加对象是 subtract 的结果（Cut），不是刀体（Cyl）
    expect(places[0]!.inputs).toEqual(['Cut']);
    expect(r.code).toContain('cad.place(Cut,');
    expect(r.code).not.toMatch(/cad\.place\(Cyl/);
    expect(r.code).toContain('position: [-4.2,4.2,3.3]');
  });

  // library2/017 Group003：App::Link(LinkTransform=false) 的真值形状是
  // Link.Placement ∘ target.Placement⁻¹ ∘ targetGlobal。旧实现发射两个连续
  // cad.place（__unplaced 再 __link）；同一刚体变换分两次施加会让 BSpline 面的
  // optimalBoundingBox 控制域与单次施加产生差异（体积/面积/顶点全等，bbox.x
  // 相对差 2.6e-3）。转换期合成为一次 cad.place，既保持几何语义又让 FreeCAD
  // optimalBoundingBox 与真值逐位一致。
  it('LT=false App::Link composes inverse target placement and link placement into one cad.place', () => {
    const mkPlacementProp = (p: [number, number, number]) => ({
      name: 'Placement', type: 'App::PropertyPlacement', tagName: 'Property',
      children: [{
        name: 'PropertyPlacement', type: '', tagName: 'PropertyPlacement',
        children: [], valueXml: '', valueText: '',
        attributes: { Px: String(p[0]), Py: String(p[1]), Pz: String(p[2]), Q0: '0', Q1: '0', Q2: '0', Q3: '1' },
      }],
      valueXml: '', valueText: '', attributes: {},
    } as never);
    const body = simpleObj('PartDesign::Body', 'Body', {});
    body.properties.set('Group', {
      name: 'Group', type: 'App::PropertyLinkList', tagName: 'Property',
      children: [{
        name: 'LinkList', type: '', tagName: 'LinkList',
        children: [{ name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value: 'Pad' } }],
        valueXml: '', valueText: '', attributes: { count: '1' },
      }],
      valueXml: '', valueText: '', attributes: {},
    } as never);
    body.properties.set('Placement', mkPlacementProp([10, 0, 0]));
    const link = simpleObj('App::Link', 'Link', {
      LinkedObject: { value: 'Body' },
      LinkTransform: { value: 'false' },
    });
    link.properties.set('Placement', mkPlacementProp([0, 0, 5]));
    const group = simpleObj('App::DocumentObjectGroup', 'GroupRoot', {});
    group.properties.set('Group', {
      name: 'Group', type: 'App::PropertyLinkList', tagName: 'Property',
      children: [{
        name: 'LinkList', type: '', tagName: 'LinkList',
        children: [{ name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value: 'Link' } }],
        valueXml: '', valueText: '', attributes: { count: '1' },
      }],
      valueXml: '', valueText: '', attributes: {},
    } as never);
    const doc: FcstdDocument = {
      objects: [
        body,
        simpleObj('Sketcher::SketchObject', 'Sketch', {}),
        simpleObj('PartDesign::Pad', 'Pad', { Profile: { value: 'Sketch' }, Length: { value: '10' } }),
        link,
        group,
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const verdicts = new Map([['Sketch', { level: 'L0' as const, loopCount: 1 }]]);
    const contours = new Map([['Sketch', square()]]);
    const r = generateModel(doc, verdicts, contours, 'test');
    expect(r.code).not.toContain('__unplaced');
    expect(r.code.match(/cad\.place\(/g)).toHaveLength(1);
    expect(r.code).toMatch(/cad\.place\(assembly,\s*\{\s*rotation:\s*\[0,0,0,1\],\s*position:\s*\[-10,0,5\]/);
  });

  // P0-1: faijs removed `centered` (and `align`) from primitive params — its
  // `rejectAlignParams` admits only `at`, so emitting the key throws
  // E_ARGS_REMOVED at run time. FCStd's box corner / cylinder base-center
  // placement is exactly faijs's default semantics, so the emission must drop
  // the key entirely. Assert at the SOURCE level, not just the call object.
  it('emits no removed `centered` parameter for Part::Box / Part::Cylinder', () => {
    const doc: FcstdDocument = {
      objects: [
        simpleObj('Part::Box', 'Box'),
        simpleObj('Part::Cylinder', 'Cyl'),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const r = generateModel(doc, new Map(), NO_CONTOURS, 'test');
    expect(r.code).toContain('cad.box(');
    expect(r.code).toContain('cad.cylinder(');
    expect(r.code).not.toContain('centered');
  });

  // A2 (2026-09-28 plan, D2 (b)): when the convert-time precheck produced
  // canonical inputs (solve status !== failed), the sketch emits a PARAMETRIC
  // `cad.createSketch({ geoms, constraints })` — geometry AND constraints travel
  // into the .faijs and the run-time op re-solves. The old
  // solved-contour → cad.profile emission is the A5 fallback only.
  it('emits parametric cad.createSketch (geoms + constraints) when sketch inputs are provided', () => {
    const doc: FcstdDocument = {
      objects: [
        simpleObj('Sketcher::SketchObject', 'Sketch', {}),
        simpleObj('PartDesign::Pad', 'Pad', { Profile: { value: 'Sketch' }, Length: { value: '10' } }),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const geoms = [
      { kind: 'line' as const, x1: 0, y1: 0, x2: 40, y2: 0 },
      { kind: 'line' as const, x1: 40, y1: 0, x2: 40, y2: 30 },
      { kind: 'line' as const, x1: 40, y1: 30, x2: 0, y2: 30 },
      { kind: 'line' as const, x1: 0, y1: 30, x2: 0, y2: 0 },
    ];
    const constraints = [
      { kind: 'horizontal' as const, of: { index: 0 } },
      { kind: 'vertical' as const, of: { index: 1 } },
      { kind: 'length' as const, of: { index: 0 }, value: 40 },
    ];
    const inputs = new Map([['Sketch', { geoms, constraints }]]);
    const r = generateModel(doc, new Map(), NO_CONTOURS, 't', undefined, undefined, undefined, undefined, undefined, inputs);
    const sketch = r.objects.find((o) => o.name === 'Sketch');
    expect(sketch).toMatchObject({ disposition: 'translated' });
    expect(r.code).toContain('cad.createSketch');
    // constraints must survive verbatim into the generated source
    expect(r.code).toContain('"kind":"length"');
    expect(r.code).toContain('"value":40');
    // no profile fallback for parameterizable sketches
    expect(r.code).not.toContain('cad.profile');
    // the Pad still resolves the sketch as its profile face input
    const pad = r.objects.find((o) => o.name === 'Pad');
    expect(pad).toMatchObject({ disposition: 'translated' });
    expect(r.code).toContain('cad.extrude');
  });

  // A3 (D3 (b), 2026-09-28): a parametric sketch with a NON-identity
  // Placement emits the explicit plane frame { origin, normal, xAxis } inside
  // the cad.createSketch call itself (one-step placement via the shared
  // sketchOnPlane core) — the post-hoc cad.place re-orientation must NOT be
  // applied to the sketch statement.
  // GOTCHA (两帧往返): the frame axes come from the SAME placement quaternion
  // the run-time re-solve assumes (u = R·X, n = R·Z) — mixing frames would
  // double-rotate the sketch.
  it('emits a rotated sketch as cad.createSketch with an explicit plane frame (no cad.place on the sketch)', () => {
    const sketch = simpleObj('Sketcher::SketchObject', 'Sketch199', {});
    sketch.properties.set('Placement', {
      name: 'Placement', type: 'App::PropertyPlacement', tagName: 'Property',
      children: [{
        name: 'PropertyPlacement', type: '', tagName: 'PropertyPlacement',
        children: [], valueXml: '', valueText: '',
        attributes: { Px: '0', Py: '0', Pz: '250', Q0: '0', Q1: '0.707106781187', Q2: '0', Q3: '0.707106781187' },
      }],
      valueXml: '', valueText: '', attributes: {},
    } as never);
    const pad = simpleObj('PartDesign::Pad', 'Pad', { Profile: { value: 'Sketch199' }, Length: { value: '10' } });
    const doc: FcstdDocument = {
      objects: [sketch, pad],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const geoms = [{ kind: 'line' as const, x1: 0, y1: 0, x2: 40, y2: 0 }];
    const inputs = new Map([['Sketch199', { geoms, constraints: [] }]]);
    const placements = new Map([['Sketch199', { p: [0, 0, 250] as [number, number, number], q: [0, 0.707106781187, 0, 0.707106781187] as [number, number, number, number] }]]);
    const r = generateModel(doc, new Map(), NO_CONTOURS, 't', placements, undefined, undefined, undefined, undefined, inputs);
    const sketchRes = r.objects.find((o) => o.name === 'Sketch199');
    expect(sketchRes).toMatchObject({ disposition: 'translated' });
    // the frame rides INSIDE the cad.createSketch params…
    expect(r.code).toContain('cad.createSketch');
    expect(r.code).toContain('"normal"');
    expect(r.code).toContain('"origin"');
    // …and the sketch statement is not re-placed afterwards
    expect(r.code).not.toMatch(/cad\.place\([^)]*Sketch199/);
  });

  // C3 (2026-10-01): the same frame must not reach the FEATURE either. The A3
  // plane already puts the extruded solid in the sketch frame, so M8.3's
  // post-hoc `cad.place` would apply the identical Placement a SECOND time.
  // Measured (Winch-Model1-Roll-Vertical): Sketch002 plane origin z=72 + place
  // +72 → bbox z 154 (truth 82), com z 53.19 (truth 41.0). Volume is invariant
  // under translation, so this class surfaces as bbox/com failure only.
  it('C3: does not re-place the feature when its profile sketch carries the plane frame', () => {
    const sketch = simpleObj('Sketcher::SketchObject', 'Sketch199', {});
    sketch.properties.set('Placement', {
      name: 'Placement', type: 'App::PropertyPlacement', tagName: 'Property',
      children: [{
        name: 'PropertyPlacement', type: '', tagName: 'PropertyPlacement',
        children: [], valueXml: '', valueText: '',
        attributes: { Px: '0', Py: '0', Pz: '250', Q0: '0', Q1: '0', Q2: '0', Q3: '1' },
      }],
      valueXml: '', valueText: '', attributes: {},
    } as never);
    const pad = simpleObj('PartDesign::Pad', 'Pad', { Profile: { value: 'Sketch199' }, Length: { value: '10' } });
    const doc: FcstdDocument = { objects: [sketch, pad], typeIndex: new Map(), meta: new Map() };
    const inputs = new Map([['Sketch199', { geoms: [{ kind: 'line' as const, x1: 0, y1: 0, x2: 40, y2: 0 }], constraints: [] }]]);
    const placements = new Map([['Sketch199', { p: [0, 0, 250] as [number, number, number], q: [0, 0, 0, 1] as [number, number, number, number] }]]);
    const r = generateModel(doc, new Map(), NO_CONTOURS, 't', placements, undefined, undefined, undefined, undefined, inputs);
    // the frame rides inside cad.createSketch's plane…
    expect(r.code).toContain('"origin"');
    // …so the Pad must NOT be re-placed by the same +250 (double application).
    expect(r.code).not.toMatch(/cad\.place\(/);
    expect(r.code).not.toContain('Pad__place');
  });

  // N-2 (2026-10-14, bolt family 411/411 RUN-FAIL): the parametric plane frame
  // and the Part::Revolution profile `cad.place` must not both apply. R-2's
  // place exists for the A5 BAKE path (`cad.profile` has no `plane` parameter,
  // so a baked profile lands sketch-local and must be placed by the sketch's
  // own Placement before revolving around the world axis). A parameterizable
  // sketch now emits `cad.createSketch({..., plane})` with the SAME Placement baked
  // into the frame (faijs-sketch 0.30.10 projection fix), so the profile is
  // already in world coordinates and the place would apply the frame twice —
  // measured on ISO4762 M1,6x10: `revolve(plane-sketch, Z)` OK vs
  // `revolve(place(plane-sketch, Q), Z)` → CONSTRUCTION_FAILED.
  it('N-2: Part::Revolution does not place a profile sketch that carries the plane frame', () => {
    const sketch = simpleObj('Sketcher::SketchObject', 'Sketch', {});
    sketch.properties.set('Placement', {
      name: 'Placement', type: 'App::PropertyPlacement', tagName: 'Property',
      children: [{
        name: 'PropertyPlacement', type: '', tagName: 'PropertyPlacement',
        children: [], valueXml: '', valueText: '',
        attributes: { Px: '0', Py: '0', Pz: '0', Q0: '0.5', Q1: '0.5', Q2: '0.5', Q3: '0.5' },
      }],
      valueXml: '', valueText: '', attributes: {},
    } as never);
    const doc: FcstdDocument = {
      objects: [
        sketch,
        simpleObj('Part::Revolution', 'Rev', {
          Source: { value: 'Sketch' },
          Axis: { valueX: '0', valueY: '0', valueZ: '1' },
          Angle: { value: '360' },
        }),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const inputs = new Map([['Sketch', { geoms: [{ kind: 'line' as const, x1: 0, y1: 0, x2: 10, y2: 0 }], constraints: [] }]]);
    const placements = new Map([['Sketch', { p: [0, 0, 0] as [number, number, number], q: [0.5, 0.5, 0.5, 0.5] as [number, number, number, number] }]]);
    const r = generateModel(doc, new Map(), NO_CONTOURS, 't', placements, undefined, undefined, undefined, undefined, inputs);
    // The frame rides inside cad.createSketch's plane…
    expect(r.code).toContain('"normal"');
    expect(r.code).toContain('"xAxis"');
    // …so NO profile place may re-apply it, and the revolve consumes the sketch var directly.
    expect(r.code, `unexpected cad.place:\n${r.code}`).not.toMatch(/cad\.place\(/);
    expect(r.code).toContain('cad.revolve(Sketch, {');
    const revolve = r.calls.find((c) => c.op === 'cad.revolve');
    expect(revolve!.inputs[0]).toBe('Sketch');
  });

  // N-2 counterpart: the A5 BAKE path (no sketchInputs → `cad.profile`, which
  // has no `plane` parameter) still needs the R-2 place — suppressing it there
  // would strand the profile in sketch-local frame while the axis stays world.
  it('N-2: Part::Revolution keeps the profile place on the bake path (no plane frame)', () => {
    const sketch = simpleObj('Sketcher::SketchObject', 'Sketch', {});
    sketch.properties.set('Placement', {
      name: 'Placement', type: 'App::PropertyPlacement', tagName: 'Property',
      children: [{
        name: 'PropertyPlacement', type: '', tagName: 'PropertyPlacement',
        children: [], valueXml: '', valueText: '',
        attributes: { Px: '0', Py: '0', Pz: '0', Q0: '0.5', Q1: '0.5', Q2: '0.5', Q3: '0.5' },
      }],
      valueXml: '', valueText: '', attributes: {},
    } as never);
    const doc: FcstdDocument = {
      objects: [
        sketch,
        simpleObj('Part::Revolution', 'Rev', {
          Source: { value: 'Sketch' },
          Axis: { valueX: '0', valueY: '0', valueZ: '1' },
          Angle: { value: '360' },
        }),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const verdicts = new Map([['Sketch', { level: 'L0' as const, loopCount: 1 }]]);
    const contours = new Map([['Sketch', square()]]);
    // No sketchInputs → the A5 fallback emits cad.profile (local frame).
    const r = generateModel(doc, verdicts, contours, 't');
    expect(r.code).toContain('cad.profile');
    const place = r.calls.find((c) => c.op === 'cad.place');
    expect(place, 'bake-path profile must still be placed').toBeDefined();
    expect(place!.inputs[0]).toBe('Sketch');
    const revolve = r.calls.find((c) => c.op === 'cad.revolve');
    expect(revolve!.inputs[0]).toBe(place!.out);
    expect(r.code).toContain('cad.revolve(Rev__profile, {');
  });

  // N-2 audit item 2 (Hirth-joint-generator): Loft section places follow the
  // same rule — a plane-framed section is already in world coordinates.
  it('N-2: Part::Loft does not place plane-framed sections but keeps the bake-path place', () => {
    const mkSketch = (name: string, q: [number, number, number, number]): FcstdObject => {
      const s = simpleObj('Sketcher::SketchObject', name, {});
      s.properties.set('Placement', {
        name: 'Placement', type: 'App::PropertyPlacement', tagName: 'Property',
        children: [{
          name: 'PropertyPlacement', type: '', tagName: 'PropertyPlacement',
          children: [], valueXml: '', valueText: '',
          attributes: { Px: '10', Py: '0', Pz: '0', Q0: String(q[0]), Q1: String(q[1]), Q2: String(q[2]), Q3: String(q[3]) },
        }],
        valueXml: '', valueText: '', attributes: {},
      } as never);
      return s;
    };
    const doc: FcstdDocument = {
      objects: [
        mkSketch('SketchA', [0.5, 0.5, 0.5, 0.5]),
        mkSketch('SketchB', [0.707106781187, 0, 0, 0.707106781187]),
        withLinkList('Part::Loft', 'Loft', 'Sections', ['SketchA', 'SketchB']),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const inputs = new Map([
      ['SketchA', { geoms: [{ kind: 'line' as const, x1: 0, y1: 0, x2: 10, y2: 0 }], constraints: [] }],
      ['SketchB', { geoms: [{ kind: 'line' as const, x1: 0, y1: 0, x2: 10, y2: 0 }], constraints: [] }],
    ]);
    const placements = new Map([
      ['SketchA', { p: [10, 0, 0] as [number, number, number], q: [0.5, 0.5, 0.5, 0.5] as [number, number, number, number] }],
      ['SketchB', { p: [10, 0, 0] as [number, number, number], q: [0.707106781187, 0, 0, 0.707106781187] as [number, number, number, number] }],
    ]);
    const r = generateModel(doc, new Map(), NO_CONTOURS, 't', placements, undefined, undefined, undefined, undefined, inputs);
    expect(r.code, `unexpected section place:\n${r.code}`).not.toMatch(/cad\.place\(/);
    expect(r.code).not.toContain('Loft__sec0');
    // Sections render as the sketch vars themselves.
    expect(r.code).toContain('cad.loft([SketchA, SketchB]');
  });

  it('N-2: Part::Loft keeps section places on the bake path (no plane frame)', () => {
    const mkSketch = (name: string): FcstdObject => {
      const s = simpleObj('Sketcher::SketchObject', name, {});
      s.properties.set('Placement', {
        name: 'Placement', type: 'App::PropertyPlacement', tagName: 'Property',
        children: [{
          name: 'PropertyPlacement', type: '', tagName: 'PropertyPlacement',
          children: [], valueXml: '', valueText: '',
          attributes: { Px: '10', Py: '0', Pz: '0', Q0: '0.5', Q1: '0.5', Q2: '0.5', Q3: '0.5' },
        }],
        valueXml: '', valueText: '', attributes: {},
      } as never);
      return s;
    };
    const doc: FcstdDocument = {
      objects: [
        mkSketch('SketchA'),
        mkSketch('SketchB'),
        withLinkList('Part::Loft', 'Loft', 'Sections', ['SketchA', 'SketchB']),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const verdicts = new Map([
      ['SketchA', { level: 'L0' as const, loopCount: 1 }],
      ['SketchB', { level: 'L0' as const, loopCount: 1 }],
    ]);
    const contours = new Map([['SketchA', square()], ['SketchB', square()]]);
    const r = generateModel(doc, verdicts, contours, 't');
    const sec0 = r.calls.find((c) => c.op === 'cad.place' && c.out === 'Loft__sec0');
    const sec1 = r.calls.find((c) => c.op === 'cad.place' && c.out === 'Loft__sec1');
    expect(sec0, 'bake-path section 0 must still be placed').toBeDefined();
    expect(sec1, 'bake-path section 1 must still be placed').toBeDefined();
    expect(r.code).toContain('cad.loft([Loft__sec0, Loft__sec1]');
  });

  // N-2 audit item 2 (Hirth-joint-generator.FCStd): `Loft.Sections =
  // [Sketch003, PartDesign::Point]` — a VERTEX section. `cad.loft` adapts
  // sections through toProfileWireView (face → outer wire, curve → borrowed
  // handle) and passes a vertex through untouched; OCCT's ThruSections then
  // rejects it (`E_LOFT_FAILED: loft: TopoDS::Wire`, measured). Iron rule:
  // judge statically and prefer the feature's frozen Shape .brp (honest fact,
  // chain stays alive — the fillet-non-edge-sub precedent).
  it('N-2: Part::Loft with a point (vertex) section prefers the frozen shape asset', () => {
    const doc: FcstdDocument = {
      objects: [
        simpleObj('Sketcher::SketchObject', 'SketchA', {}),
        simpleObj('PartDesign::Point', 'DatumPoint', {}),
        withLinkList('Part::Loft', 'Loft', 'Sections', ['SketchA', 'DatumPoint']),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const verdicts = new Map([['SketchA', { level: 'L0' as const, loopCount: 1 }]]);
    const contours = new Map([['SketchA', square()]]);
    const r = generateModel(doc, verdicts, contours, 't', undefined, new Set(['Loft']));
    const load = r.calls.find((c) => c.op === 'cad.import_brep');
    expect(load, 'point-section loft must fall back to its frozen shape').toBeDefined();
    expect(r.objects.find((o) => o.name === 'Loft')!.reason).toContain('loft-point-section-unsupported');
    expect(r.code).not.toContain('cad.loft');
  });

  it('N-2: Part::Loft with a point section and no frozen asset bakes honestly', () => {
    const doc: FcstdDocument = {
      objects: [
        simpleObj('Sketcher::SketchObject', 'SketchA', {}),
        simpleObj('PartDesign::Point', 'DatumPoint', {}),
        withLinkList('Part::Loft', 'Loft', 'Sections', ['SketchA', 'DatumPoint']),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const verdicts = new Map([['SketchA', { level: 'L0' as const, loopCount: 1 }]]);
    const contours = new Map([['SketchA', square()]]);
    const r = generateModel(doc, verdicts, contours, 't');
    const loft = r.objects.find((o) => o.name === 'Loft')!;
    expect(loft.disposition).toBe('baked');
    expect(loft.reason).toBe('loft-point-section-unsupported:DatumPoint');
  });

  // N-2 audit item 2 (Hirth-joint-generator.FCStd — the corpus's ONLY
  // SEC_FREE_IDENT): `cad.loft` passes its sections as a JsExpr ARRAY LITERAL
  // (`inputs: []`), and main.faijs's cross-module import collection scanned
  // `inputs` + `params.members` only — every section reference defined in a
  // Body module was emitted as a bare identifier in main
  // (`unknown identifier "Loft__sec0"`). The Body side fixed this class in
  // D4a-3 via `inputsOf` (inputs + JsExpr identifier scan + members); main now
  // uses the same helper, plus A-9 (a var consumed by an op inside its owning
  // Body is not in that module's liveShapes → RE-EMIT locally instead of
  // importing). Three shapes, one per branch:
  const mkBodyObj = (name: string, members: string[]): FcstdObject => {
    const b = simpleObj('PartDesign::Body', name);
    b.properties.set('Group', {
      name: 'Group', type: 'App::PropertyLinkList', tagName: 'Property',
      children: [{
        name: 'LinkList', type: '', tagName: 'LinkList',
        children: members.map((m) => ({
          name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value: m },
        })),
        valueXml: '', valueText: '', attributes: { count: String(members.length) },
      }],
      valueXml: '', valueText: '', attributes: {},
    });
    return b;
  };
  const mkPlacedSketch = (name: string, pz: number): FcstdObject => {
    const s = simpleObj('Sketcher::SketchObject', name, {});
    s.properties.set('Placement', {
      name: 'Placement', type: 'App::PropertyPlacement', tagName: 'Property',
      children: [{
        name: 'PropertyPlacement', type: '', tagName: 'PropertyPlacement',
        children: [], valueXml: '', valueText: '',
        attributes: { Px: '10', Py: '0', Pz: String(pz), Q0: '0.5', Q1: '0.5', Q2: '0.5', Q3: '0.5' },
      }],
      valueXml: '', valueText: '', attributes: {},
    } as never);
    return s;
  };
  const geomLine = [{ kind: 'line' as const, x1: 0, y1: 0, x2: 10, y2: 0 }];
  const placeQ = { p: [10, 0, 0] as [number, number, number], q: [0.5, 0.5, 0.5, 0.5] as [number, number, number, number] };

  it('N-2: main imports JsExpr-referenced section vars that are live in their Body module', () => {
    // Plane-framed sections (frameCarriers → no section place) that no Body op
    // consumes: live at home → named imports in main.
    const doc: FcstdDocument = {
      objects: [
        mkBodyObj('Body', ['Pad', 'SketchA', 'SketchB']),
        mkPlacedSketch('SketchPad', 0),
        mkPlacedSketch('SketchA', 10),
        mkPlacedSketch('SketchB', 20),
        simpleObj('PartDesign::Pad', 'Pad', { Profile: { value: 'SketchPad' }, Length: { value: '10' } }),
        withLinkList('Part::Loft', 'Loft', 'Sections', ['SketchA', 'SketchB']),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const inputs = new Map([
      ['SketchPad', { geoms: geomLine, constraints: [] }],
      ['SketchA', { geoms: geomLine, constraints: [] }],
      ['SketchB', { geoms: geomLine, constraints: [] }],
    ]);
    const placements = new Map([
      ['SketchPad', { p: [0, 0, 0] as [number, number, number], q: [0, 0, 0, 1] as [number, number, number, number] }],
      ['SketchA', placeQ],
      ['SketchB', { ...placeQ, p: [10, 0, 20] as [number, number, number] }],
    ]);
    const r = generateModel(doc, new Map(), NO_CONTOURS, 't', placements, undefined, undefined, undefined, undefined, inputs);
    expect(r.files.map((f) => f.path)).toEqual(['model/Body.faijs']);
    // The section vars are bound by named imports — the pre-fix emission left
    // them as bare identifiers (SEC_FREE_IDENT).
    expect(r.code).toContain("import { SketchA } from './Body.faijs'");
    expect(r.code).toContain("import { SketchB } from './Body.faijs'");
    expect(r.code).toContain('cad.loft([SketchA, SketchB]');
    expect(r.code).not.toContain('Loft__sec0');
    // The Body module keeps its own chain.
    expect(r.files[0]!.code).toContain('cad.extrude');
  });

  it('N-2: main re-emits a JsExpr-referenced section var consumed by an op inside its Body (A-9)', () => {
    // SketchPad is the Pad's profile — consumed by cad.extrude INSIDE the Body
    // module, so it is not in the Body's liveShapes and cannot be imported
    // (BINDING_NOT_EXPORTED); main must re-emit the cad.createSketch call locally.
    const doc: FcstdDocument = {
      objects: [
        mkBodyObj('Body', ['Pad', 'SketchPad', 'SketchB']),
        mkPlacedSketch('SketchPad', 0),
        mkPlacedSketch('SketchB', 20),
        simpleObj('PartDesign::Pad', 'Pad', { Profile: { value: 'SketchPad' }, Length: { value: '10' } }),
        withLinkList('Part::Loft', 'Loft', 'Sections', ['SketchPad', 'SketchB']),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const inputs = new Map([
      ['SketchPad', { geoms: geomLine, constraints: [] }],
      ['SketchB', { geoms: geomLine, constraints: [] }],
    ]);
    const placements = new Map([['SketchPad', placeQ], ['SketchB', { ...placeQ, p: [10, 0, 20] as [number, number, number] }]]);
    const r = generateModel(doc, new Map(), NO_CONTOURS, 't', placements, undefined, undefined, undefined, undefined, inputs);
    // Re-emitted locally (a full cad.createSketch statement in main, before the loft)…
    expect(r.code, `expected a local re-emit of SketchPad:\n${r.code}`).toMatch(/let SketchPad = cad\.createSketch\(/);
    // …and NOT imported (importing a home-consumed shape fails A-9).
    expect(r.code).not.toContain("import { SketchPad }");
    // The live-at-home section keeps the import path.
    expect(r.code).toContain("import { SketchB } from './Body.faijs'");
    expect(r.code).toContain('cad.loft([SketchPad, SketchB]');
  });

  it('N-2: main imports Body-routed section place copies referenced via the loft literal', () => {
    // Bake-path sections (no plane frame → H14 place copies). The place calls
    // belong to the root-level Loft verdict but route to the Body module (their
    // input lives there), so the loft's JsExpr literal references Body vars —
    // the exact Hirth-joint shape (`Loft__sec0` with no binding).
    const doc: FcstdDocument = {
      objects: [
        mkBodyObj('Body', ['Pad', 'SketchPad', 'SketchA', 'SketchB']),
        simpleObj('Sketcher::SketchObject', 'SketchPad', {}),
        mkPlacedSketch('SketchA', 10),
        mkPlacedSketch('SketchB', 20),
        simpleObj('PartDesign::Pad', 'Pad', { Profile: { value: 'SketchPad' }, Length: { value: '10' } }),
        withLinkList('Part::Loft', 'Loft', 'Sections', ['SketchA', 'SketchB']),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const verdicts = new Map([
      ['SketchPad', { level: 'L0' as const, loopCount: 1 }],
      ['SketchA', { level: 'L0' as const, loopCount: 1 }],
      ['SketchB', { level: 'L0' as const, loopCount: 1 }],
    ]);
    const contours = new Map([['SketchPad', square()], ['SketchA', square()], ['SketchB', square()]]);
    const r = generateModel(doc, verdicts, contours, 't');
    expect(r.files.map((f) => f.path)).toEqual(['model/Body.faijs']);
    // The place copies live in the Body module…
    expect(r.files[0]!.code).toContain('let Loft__sec0 = cad.place(SketchA,');
    expect(r.files[0]!.code).toContain('let Loft__sec1 = cad.place(SketchB,');
    // …and main binds them via named imports (pre-fix: bare identifiers).
    expect(r.code).toContain("import { Loft__sec0 } from './Body.faijs'");
    expect(r.code).toContain("import { Loft__sec1 } from './Body.faijs'");
    expect(r.code).toContain('cad.loft([Loft__sec0, Loft__sec1]');
  });

  // C4 (2026-10-12, `Bolt Clearance Hole Cylinders` — 411/411 products failing):
  // a primitive (Part::Cylinder / Box / Sphere) bakes its Placement POSITION into
  // the geometry call's `at:` (feature-translate `placementPos`), and M8.3's
  // `cad.place` then applies the SAME placement a SECOND time, doubling the
  // translation. Measured on 199/1200 re-run products as a uniform
  // dcom = 0,0,-2.5 (truth bbox z [-2.5,12.5] vs ours [-5,10]) while
  // volume / area / solids already matched — shape right, pose wrong.
  // `cad.place` is rotate-then-translate (x' = Q·x + P, FreeCAD's Placement), so
  // the baked `pnt:` is zeroed and place carries the whole thing alone.
  it('C4: zeroes the baked `pnt:` so cad.place is the single authority for a placed primitive', () => {
    const cyl = simpleObj('Part::Cylinder', 'Cyl', {
      Radius: { value: '1' },
      Height: { value: '15' },
    });
    cyl.properties.set('Placement', {
      name: 'Placement', type: 'App::PropertyPlacement', tagName: 'Property',
      children: [{
        name: 'PropertyPlacement', type: '', tagName: 'PropertyPlacement',
        children: [], valueXml: '', valueText: '',
        attributes: { Px: '0', Py: '0', Pz: '-2.5', Q0: '0', Q1: '0', Q2: '0', Q3: '1' },
      }],
      valueXml: '', valueText: '', attributes: {},
    } as never);
    const doc: FcstdDocument = { objects: [cyl], typeIndex: new Map(), meta: new Map() };
    const placements = new Map([['Cyl', {
      p: [0, 0, -2.5] as [number, number, number],
      q: [0, 0, 0, 1] as [number, number, number, number],
    }]]);
    const r = generateModel(doc, new Map(), NO_CONTOURS, 't', placements);
    // the primitive must NOT carry the translation itself…
    const cylCall = r.calls.find((c) => c.op === 'cad.cylinder');
    expect(cylCall).toBeDefined();
    expect((cylCall!.params as { pnt: number[] }).pnt).toEqual([0, 0, 0]);
    // …and cad.place must carry the whole Placement exactly once.
    const placeCall = r.calls.find((c) => c.op === 'cad.place');
    expect(placeCall).toBeDefined();
    expect((placeCall!.params as { position: number[] }).position).toEqual([0, 0, -2.5]);
  });

  // C3 counterpart: the suppression is licensed by the PARAMETRIC sketch
  // emission only. The A5 `cad.profile` fallback builds in local coordinates and
  // still needs the M8.3 re-orientation — dropping it would strand the solid at
  // the origin.
  it('C3: still re-places the feature when the profile sketch had no parametric plane', () => {
    const sketch = simpleObj('Sketcher::SketchObject', 'Sketch199', {});
    const pad = simpleObj('PartDesign::Pad', 'Pad', { Profile: { value: 'Sketch199' }, Length: { value: '10' } });
    const doc: FcstdDocument = { objects: [sketch, pad], typeIndex: new Map(), meta: new Map() };
    // No sketchInputs → A5 fallback (cad.profile), no plane frame emitted.
    const placements = new Map([['Sketch199', { p: [0, 0, 250] as [number, number, number], q: [0, 0, 0, 1] as [number, number, number, number] }]]);
    const r = generateModel(
      doc,
      new Map([['Sketch199', { level: 'L0' as const, loopCount: 1 }]]),
      new Map([['Sketch199', square()]]),
      't',
      placements,
    );
    expect(r.code).toMatch(/cad\.place\(/);
    expect(r.code).toContain('position: [0,0,250]');
  });

  // C3-D2 (2026-10-02, Sliding_door): once A3 framed the profile sketch, the
  // face is in WORLD frame, so the Pad must extrude along the sketch plane
  // NORMAL. `feature-translate` emits sketch-local +Z (`[0, 0, len]`), a
  // contract that assumed the M8.3 `cad.place` re-orientation C3a suppresses;
  // for any normal other than +Z the prism is then extruded inside its own
  // plane — a zero-thickness sheet whose faces carry no extrude role lineage
  // (D2: `edgeRef: adjacent face ordinal N has no role lineage`).
  it('C3-D2: extrudes along the profile sketch plane normal, not sketch-local +Z', () => {
    const sketch = simpleObj('Sketcher::SketchObject', 'Sketch199', {});
    sketch.properties.set('Placement', {
      name: 'Placement', type: 'App::PropertyPlacement', tagName: 'Property',
      children: [{
        name: 'PropertyPlacement', type: '', tagName: 'PropertyPlacement',
        children: [], valueXml: '', valueText: '',
        attributes: { Px: '0', Py: '0', Pz: '250', Q0: '0', Q1: '0.707106781187', Q2: '0', Q3: '0.707106781187' },
      }],
      valueXml: '', valueText: '', attributes: {},
    } as never);
    const pad = simpleObj('PartDesign::Pad', 'Pad', { Profile: { value: 'Sketch199' }, Length: { value: '10' } });
    const doc: FcstdDocument = { objects: [sketch, pad], typeIndex: new Map(), meta: new Map() };
    const placements = new Map([['Sketch199', { p: [0, 0, 250] as [number, number, number], q: [0, 0.707106781187, 0, 0.707106781187] as [number, number, number, number] }]]);
    const inputs = new Map([['Sketch199', { geoms: [{ kind: 'line' as const, x1: 0, y1: 0, x2: 40, y2: 0 }], constraints: [] }]]);
    const r = generateModel(doc, new Map(), NO_CONTOURS, 't', placements, undefined, undefined, undefined, undefined, inputs);
    const { n } = planeBasis({ p: [0, 0, 250], q: [0, 0.707106781187, 0, 0.707106781187] });
    // the direction is the plane normal — NOT the local +Z vector
    expect(r.code).toContain(`normal: [${n.join(',')}]`);
    expect(r.code).toContain('length: 10');
    expect(r.code).not.toMatch(/cad\.extrude\(Sketch199, \[/);
    // and it is a real rotation, i.e. the normal is not +Z
    expect(n).not.toEqual([0, 0, 1]);
  });

  // C3-D2 counterpart: `Reversed` travels into the DIRECTION, not into a
  // negative length (cad.extrude requires length > 0).
  it('C3-D2: a reversed pad flips the extrude normal instead of negating the length', () => {
    const sketch = simpleObj('Sketcher::SketchObject', 'Sketch199', {});
    const pad = simpleObj('PartDesign::Pad', 'Pad', {
      Profile: { value: 'Sketch199' }, Length: { value: '10' }, Reversed: { value: 'true' },
    });
    const doc: FcstdDocument = { objects: [sketch, pad], typeIndex: new Map(), meta: new Map() };
    const q: [number, number, number, number] = [0, 0.707106781187, 0, 0.707106781187];
    const placements = new Map([['Sketch199', { p: [0, 0, 250] as [number, number, number], q }]]);
    const inputs = new Map([['Sketch199', { geoms: [{ kind: 'line' as const, x1: 0, y1: 0, x2: 40, y2: 0 }], constraints: [] }]]);
    const r = generateModel(doc, new Map(), NO_CONTOURS, 't', placements, undefined, undefined, undefined, undefined, inputs);
    const { n } = planeBasis({ p: [0, 0, 250], q });
    expect(r.code).toContain(`normal: [${n.map((x) => -x).join(',')}]`);
    expect(r.code).toContain('length: 10');
  });

  // C3-D2 guard: the rotation is licensed by the PARAMETRIC plane frame only.
  // The A5 `cad.profile` fallback builds in local coordinates and is re-oriented
  // by M8.3 afterwards — its extrude must stay on local +Z.
  it('C3-D2: keeps local +Z when the profile sketch had no parametric plane frame', () => {
    const sketch = simpleObj('Sketcher::SketchObject', 'Sketch199', {});
    const pad = simpleObj('PartDesign::Pad', 'Pad', { Profile: { value: 'Sketch199' }, Length: { value: '10' } });
    const doc: FcstdDocument = { objects: [sketch, pad], typeIndex: new Map(), meta: new Map() };
    const placements = new Map([['Sketch199', { p: [0, 0, 250] as [number, number, number], q: [0, 0, 0, 1] as [number, number, number, number] }]]);
    const r = generateModel(
      doc,
      new Map([['Sketch199', { level: 'L0' as const, loopCount: 1 }]]),
      new Map([['Sketch199', square()]]),
      't',
      placements,
    );
    expect(r.code).toMatch(/cad\.extrude\(Sketch199, \[0,0,10\]\)/);
  });

  // A5 (2026-09-28 plan): the cad.profile emission is the FALLBACK branch
  // only — it must carry an explicit reason naming why the sketch was not
  // parameterizable (sketch-profile-fallback[: cause]).
  it('records an explicit reason on the cad.profile fallback branch', () => {
    const doc: FcstdDocument = {
      objects: [
        simpleObj('Sketcher::SketchObject', 'Sketch', {}),
        simpleObj('PartDesign::Pad', 'Pad', { Profile: { value: 'Sketch' }, Length: { value: '10' } }),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    // L1 verdict (no sketchInputs) with a usable solved contour → fallback
    const r = generateModel(
      doc,
      new Map([['Sketch', { level: 'L1' as const, loopCount: 1, reason: 'delta-exceeds-t1' }]]),
      new Map([['Sketch', square()]]),
      't',
    );
    const sketch = r.objects.find((o) => o.name === 'Sketch');
    expect(sketch).toMatchObject({ disposition: 'translated' });
    expect(sketch!.reason).toBe('sketch-profile-fallback: delta-exceeds-t1');
    // verdict without a reason still gets the bare fallback marker
    const r2 = generateModel(
      doc,
      new Map([['Sketch', { level: 'L1' as const, loopCount: 1 }]]),
      new Map([['Sketch', square()]]),
      't',
    );
    expect(r2.objects.find((o) => o.name === 'Sketch')!.reason).toBe('sketch-profile-fallback');
  });

  it('bakes sketches without verdicts/contours; wires them to cad.profile when solved', () => {
    const doc: FcstdDocument = {
      objects: [
        simpleObj('Sketcher::SketchObject', 'Sketch', {}),
        simpleObj('PartDesign::Pad', 'Pad', { Profile: { value: 'Sketch' }, Length: { value: '10' } }),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    // no verdict, no contours → sketch baked, Pad can't resolve profile → baked
    const r1 = generateModel(doc, new Map(), NO_CONTOURS, 't');
    const pad1 = r1.objects.find((o) => o.name === 'Pad');
    expect(pad1).toMatchObject({ disposition: 'baked' });

    // L0 verdict + contours → sketch emits cad.profile, Pad resolves the
    // profile face and becomes a real cad.extrude call (M6 wiring).
    const r2 = generateModel(
      doc,
      new Map([['Sketch', { level: 'L0', loopCount: 1 }]]),
      new Map([['Sketch', square()]]),
      't',
    );
    const sketch2 = r2.objects.find((o) => o.name === 'Sketch');
    expect(sketch2).toMatchObject({ disposition: 'translated' });
    const pad2 = r2.objects.find((o) => o.name === 'Pad');
    expect(pad2).toMatchObject({ disposition: 'translated' });
    expect(r2.code).toContain('cad.profile');
    expect(r2.code).toContain('cad.extrude');
    // 分层红线：FCStd 链路一律落 cad.extrude（up-to 亦在平台 op 上）。历史上
    // 曾把 up-to 落到已废弃的 cad.fai_extrude 路线（M4.6 明确废弃），这条断言
    // 就是防它回流。
    expect(r2.code).not.toContain('cad.fai_extrude');
  });

  // GOTCHA (P3-4, Slab adjustable scaffolder 2026-09-24): an L0 verdict with
  // ZERO extracted contours (solve succeeded, dangling segments → no closed
  // loop) used to fall into the `sketch-not-solved` fallback — a lie about
  // the cause (the solver was fine). It must bake with the explicit
  // `sketch-solved-no-closed-loop` reason instead.
  it('bakes an L0 sketch with no closed loop as sketch-solved-no-closed-loop (not sketch-not-solved)', () => {
    const doc: FcstdDocument = {
      objects: [
        simpleObj('Sketcher::SketchObject', 'Sketch', {}),
        simpleObj('PartDesign::Pad', 'Pad', { Profile: { value: 'Sketch' }, Length: { value: '10' } }),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    // L0 verdict but empty contours map entry (extractContours returned 0 loops)
    const r = generateModel(
      doc,
      new Map([['Sketch', { level: 'L0' as const, loopCount: 0 }]]),
      new Map([['Sketch', []]]),
      't',
    );
    const sketch = r.objects.find((o) => o.name === 'Sketch');
    expect(sketch).toMatchObject({ disposition: 'baked', reason: 'sketch-solved-no-closed-loop' });
  });

  // P2-1 (2026-09-28): a sketch with canonical inputs but ZERO geoms (all
  // construction / fully trimmed) must NOT reach the parametric emission —
  // the run-time op throws E_SKETCHC_NO_GEOMS on empty geoms (see the GOTCHA
  // in packages/sketch/src/op-entry-schema-gotcha.test.ts). The codegen bakes
  // it with an explicit `sketch-empty-geoms` reason instead.
  it('bakes a sketch with canonical inputs but zero geoms as sketch-empty-geoms (no cad.createSketch emission)', () => {
    const doc: FcstdDocument = {
      objects: [
        simpleObj('Sketcher::SketchObject', 'Sketch', {}),
        simpleObj('PartDesign::Pad', 'Pad', { Profile: { value: 'Sketch' }, Length: { value: '10' } }),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const inputs = new Map([['Sketch', { geoms: [], constraints: [] }]]);
    const r = generateModel(doc, new Map(), NO_CONTOURS, 't', undefined, undefined, undefined, undefined, undefined, inputs);
    const sketch = r.objects.find((o) => o.name === 'Sketch');
    expect(sketch).toMatchObject({ disposition: 'baked', reason: 'sketch-empty-geoms' });
    expect(r.code).not.toContain('cad.createSketch(');
  });

  // GOTCHA (K 组 2026-10-04, Kitchen_cabinet vs Maxim Air): a convert-time
  // zero-loop verdict ALONE cannot gate the emission (a bake gate on it alone
  // regressed 2 e2e fixtures — Kitchen_cabinet Sketch037 et al. precheck
  // zero-loop yet run fine). The sound gate bakes only a PROVABLY OPEN profile
  // (zero convert-time loops AND no coincident/numeric cycle — the constraint
  // topology check `hasConstraintClosedLoop`): Maxim Air Sketch188's open V.
  //
  // G1-open (plan §6.1, 2026-12-19): a provably-open sketch is a PATH, not a
  // broken face — but this one is referenced as `Profile` by a Pad, so it still
  // needs a FACE and must be baked; the reason now names that product-form gate
  // (`sketch-open-but-closed-profile-consumer`) instead of the generic
  // `sketch-solved-no-closed-loop`.
  it('bakes a PROVABLY OPEN sketch consumed as Profile as sketch-open-but-closed-profile-consumer', () => {
    const doc: FcstdDocument = {
      objects: [
        simpleObj('Sketcher::SketchObject', 'Sketch', {}),
        simpleObj('PartDesign::Pad', 'Pad', { Profile: { value: 'Sketch' }, Length: { value: '10' } }),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    // 开口 V 形（Maxim Air Sketch188 的形态）：geoms 非空、无闭合约束 →
    // 拓扑可证开口；但 Pad.Profile 需要面，仍必须 bake（G1-open 消费角色门）。
    const inputs = new Map([['Sketch', {
      geoms: [
        { kind: 'line' as const, x1: 0, y1: 0, x2: 10, y2: 20 },
        { kind: 'line' as const, x1: 10, y1: 20, x2: 20, y2: 0 },
      ],
      constraints: [],
    }]]);
    const r = generateModel(
      doc,
      new Map([['Sketch', { level: 'L0' as const, loopCount: 0 }]]),
      NO_CONTOURS,
      't', undefined, undefined, undefined, undefined, undefined, inputs,
    );
    const sketch = r.objects.find((o) => o.name === 'Sketch');
    expect(sketch).toMatchObject({ disposition: 'baked', reason: 'sketch-open-but-closed-profile-consumer' });
    expect(r.code).not.toContain('cad.createSketch(');
  });

  // Kitchen 型反例：转换期零环但 coincident 约束链首尾闭合 → 照常参数化发射
  // （运行期重解吸合端点后能提出环——bake 会误杀）。
  it('emits the parametric cad.createSketch for a zero-loop verdict whose constraint topology CLOSES (Kitchen type)', () => {
    const doc: FcstdDocument = {
      objects: [
        simpleObj('Sketcher::SketchObject', 'Sketch', {}),
        simpleObj('PartDesign::Pad', 'Pad', { Profile: { value: 'Sketch' }, Length: { value: '10' } }),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    // 三角环，数值上端点断开、靠 coincident 吸合（Kitchen_cabinet Sketch037 形态）
    const inputs = new Map([['Sketch', {
      geoms: [
        { kind: 'line' as const, x1: 0, y1: 0, x2: 40, y2: 0, tag: 'g0' },
        { kind: 'line' as const, x1: 41, y1: 0, x2: 20, y2: 35, tag: 'g1' },
        { kind: 'line' as const, x1: 19, y1: 34, x2: 0, y2: 0, tag: 'g2' },
      ],
      constraints: [
        { kind: 'coincident' as const, a: { tag: 'g0', at: 'end' as const }, b: { tag: 'g1', at: 'start' as const } },
        { kind: 'coincident' as const, a: { tag: 'g1', at: 'end' as const }, b: { tag: 'g2', at: 'start' as const } },
        { kind: 'coincident' as const, a: { tag: 'g2', at: 'end' as const }, b: { tag: 'g0', at: 'start' as const } },
      ],
    }]]);
    const r = generateModel(
      doc,
      new Map([['Sketch', { level: 'L0' as const, loopCount: 0 }]]),
      NO_CONTOURS,
      't', undefined, undefined, undefined, undefined, undefined, inputs,
    );
    const sketch = r.objects.find((o) => o.name === 'Sketch');
    expect(sketch).toMatchObject({ disposition: 'translated' });
    expect(r.code).toContain('cad.createSketch(');
  });

  // reason 三元扩展（P3-4 判据的 loopCount 口径补全）：verdict L0 + loopCount 0
  // 而 contours 条目缺失时，bake fallback 仍如实命名为 sketch-solved-no-closed-loop
  // （而不是误导性的 sketch-no-contours）。
  it('labels a baked L0 zero-loop sketch sketch-solved-no-closed-loop even without a contours entry', () => {
    const doc: FcstdDocument = {
      objects: [
        simpleObj('Sketcher::SketchObject', 'Sketch', {}),
        simpleObj('PartDesign::Pad', 'Pad', { Profile: { value: 'Sketch' }, Length: { value: '10' } }),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const r = generateModel(
      doc,
      new Map([['Sketch', { level: 'L0' as const, loopCount: 0 }]]),
      NO_CONTOURS,
      't',
    );
    const sketch = r.objects.find((o) => o.name === 'Sketch');
    expect(sketch).toMatchObject({ disposition: 'baked', reason: 'sketch-solved-no-closed-loop' });
  });

  // 门禁的反面：loopCount ≥ 1（或 verdict 缺 loopCount）时，非空 inputs 照常
  // 参数化发射——门禁只拦「确定的零环」，不惩罚无法判定的情况。
  it('still emits the parametric cad.createSketch when the verdict has a loop (loopCount 1)', () => {
    const doc: FcstdDocument = {
      objects: [
        simpleObj('Sketcher::SketchObject', 'Sketch', {}),
        simpleObj('PartDesign::Pad', 'Pad', { Profile: { value: 'Sketch' }, Length: { value: '10' } }),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const inputs = new Map([['Sketch', {
      geoms: [{ kind: 'circle' as const, cx: 0, y: undefined as never, cy: 0, r: 5 } as never],
      constraints: [],
    }]]);
    const r = generateModel(
      doc,
      new Map([['Sketch', { level: 'L0' as const, loopCount: 1 }]]),
      new Map([['Sketch', square()]]),
      't', undefined, undefined, undefined, undefined, undefined, inputs,
    );
    const sketch = r.objects.find((o) => o.name === 'Sketch');
    expect(sketch).toMatchObject({ disposition: 'translated' });
    expect(r.code).toContain('cad.createSketch(');
  });

  it('groups multiple roots via cad.compound', () => {
    const doc: FcstdDocument = {
      objects: [simpleObj('Part::Box', 'A', {}), simpleObj('Part::Box', 'B', {})],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const r = generateModel(doc, new Map(), NO_CONTOURS, 't');
    expect(r.code).toContain('cad.compound({ members: [A, B] })');
  });

  it('emits Pad + Pocket as real cad.extrude / cut boolean when sketch contours are wired', () => {
    const doc: FcstdDocument = {
      objects: [
        simpleObj('Sketcher::SketchObject', 'Sketch', {}),
        simpleObj('PartDesign::Pad', 'Pad', { Profile: { value: 'Sketch' }, Length: { value: '10' } }),
        simpleObj('Sketcher::SketchObject', 'Sketch001', {}),
        simpleObj('PartDesign::Pocket', 'Pocket', { Profile: { value: 'Sketch001' }, BaseFeature: { value: 'Pad' }, Length: { value: '5' } }),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const verdicts = new Map([
      ['Sketch', { level: 'L0' as const, loopCount: 1 }],
      ['Sketch001', { level: 'L0' as const, loopCount: 1 }],
    ]);
    const contours = new Map([
      ['Sketch', square()],
      ['Sketch001', square()],
    ]);
    const r = generateModel(doc, verdicts, contours, 't');
    const sketch = r.objects.find((o) => o.name === 'Sketch');
    const sketch001 = r.objects.find((o) => o.name === 'Sketch001');
    const pad = r.objects.find((o) => o.name === 'Pad');
    const pocket = r.objects.find((o) => o.name === 'Pocket');
    expect(sketch).toMatchObject({ disposition: 'translated' });
    expect(sketch001).toMatchObject({ disposition: 'translated' });
    expect(pad).toMatchObject({ disposition: 'translated' });
    expect(pocket).toMatchObject({ disposition: 'translated' });
    // both sketches become faces; Pad extrudes, Pocket extrudes+cuts
    expect(r.code).toContain('cad.profile');
    expect(r.code).toContain('cad.extrude');
    // 055（2026-12-23）：Pocket 的 cut 带 clearance:0，渲染成 cad.boolean(...,'cut',...)
    expect(r.code).toContain('cad.boolean');
    expect(r.code).not.toContain('cad.fai_extrude');
  });

  // GOTCHA (W2, 2026-09-27, Shutter "Double doors with shutters and trim"):
  // Part::Extrusion links its profile via `Base` (not PartDesign's `Sketch`).
  // The M8.3 placement step read only `Sketch`, so an extrude built in the
  // sketch-local frame was never re-oriented by the sketch's rotated
  // Placement — all faces collapsed onto z≈0 (sketch on XZ). Correct usage:
  // resolve the sketch through `Base` too (when the linked object IS a
  // sketch) and emit the re-placing cad.place.
  it('re-orients Part::Extrusion results by a rotated sketch Placement (Base link)', () => {
    const sketch = simpleObj('Sketcher::SketchObject', 'Sketch199', {});
    sketch.properties.set('Placement', {
      name: 'Placement', type: 'App::PropertyPlacement', tagName: 'Property',
      children: [{
        name: 'PropertyPlacement', type: '', tagName: 'PropertyPlacement',
        children: [], valueXml: '', valueText: '',
        attributes: { Px: '0', Py: '0', Pz: '0', Q0: '0.707106781187', Q1: '0', Q2: '0', Q3: '0.707106781187' },
      }],
      valueXml: '', valueText: '', attributes: {},
    } as never);
    const ext = simpleObj('Part::Extrusion', 'Extrude_Sketch199', {
      Base: { value: 'Sketch199' },
      Dir: { valueX: '0', valueY: '-10', valueZ: '0' },
    });
    // give Dir the PropertyVector child shape via raw attributes is not
    // needed here — the translator reads it; this test only pins the
    // placement wiring, so a missing Dir just falls back to [0,0,1].
    const doc: FcstdDocument = {
      objects: [sketch, ext],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const r = generateModel(
      doc,
      new Map([['Sketch199', { level: 'L0' as const, loopCount: 1 }]]),
      new Map([['Sketch199', square()]]),
      't',
      new Map([['Sketch199', { p: [0, 0, 0], q: [0.707106781187, 0, 0, 0.707106781187] }]]),
    );
    expect(r.code).toContain('cad.place(');
    // the placed var replaces the raw extrude var for consumers
    expect(r.code).toMatch(/Extrude_Sketch199__place/);
  });

  // GOTCHA (W2 type②, 2026-09-28, Wall-Hung-Toilets): a subtractive feature
  // (Pocket) whose profile sketch carries a non-identity Placement must be
  // re-oriented by placing its CUT, and the feature's own boolean must consume
  // the *placed* cut — NOT the un-placed one (or the pocket lands at the origin
  // and the fillet's edge ordinal is out of range). The placement step must:
  //   (a) emit `cad.place(<original-cut-var>, …)` — never a self-reference
  //       (`cad.place(X, X)`), which is a forward-ref at parse time and also
  //        drops the real input so the call mis-routes to main;
  //   (b) retarget the subtract's tool input at the placed copy;
  //   (c) declare the placed copy BEFORE the subtract that consumes it (faijs
  //       rejects forward refs).
  it('re-orients a Pocket CUT by the profile sketch Placement and retargets the boolean tool', () => {
    const body = simpleObj('PartDesign::Body', 'Body');
    body.properties.set('Group', {
      name: 'Group', type: 'App::PropertyLinkList', tagName: 'Property',
      children: [{
        name: 'LinkList', type: '', tagName: 'LinkList',
        children: [
          { name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value: 'Pad' } },
          { name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value: 'Pocket' } },
        ],
        valueXml: '', valueText: '', attributes: { count: '2' },
      }],
      valueXml: '', valueText: '', attributes: {},
    });
    const doc: FcstdDocument = {
      objects: [
        body,
        simpleObj('Sketcher::SketchObject', 'Sketch', {}),
        simpleObj('PartDesign::Pad', 'Pad', { Profile: { value: 'Sketch' }, Length: { value: '10' } }),
        simpleObj('Sketcher::SketchObject', 'Sketch001', {}),
        simpleObj('PartDesign::Pocket', 'Pocket', { Profile: { value: 'Sketch001' }, BaseFeature: { value: 'Pad' }, Length: { value: '5' } }),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const verdicts = new Map([
      ['Sketch', { level: 'L0' as const, loopCount: 1 }],
      ['Sketch001', { level: 'L0' as const, loopCount: 1 }],
    ]);
    const contours = new Map([
      ['Sketch', square()],
      ['Sketch001', square()],
    ]);
    const placements = new Map<string, { p: [number, number, number]; q: [number, number, number, number] }>([
      ['Sketch001', { p: [0, 0, 984], q: [0, 0, 0, 1] }],
    ]);
    const r = generateModel(doc, verdicts, contours, 't', placements);
    // 聚合层 DCE（2026-12-23）：Body 内部链只在 Body 模块里发射，main 只保留
    // 能到达 product 成员的语句。断言改为跨全部产物文件检查（语义不变）。
    const all = r.files.map((f) => f.code).join('\n');
    // (a) the place call takes the ORIGINAL cut var — never a self-reference
    expect(all).toMatch(/cad\.place\(Pocket_cut,/);
    expect(all).not.toMatch(/cad\.place\(Pocket__place, Pocket__place\)/);
    // (b) the feature's own subtract consumes the placed cut (tool retargeted);
    //     pocketCut always carries the coincident-contact fuzzy guard (020:
    //     coplanar tool/base walls leave zero-thickness sliver faces otherwise)
    //     055（2026-12-23）：带 clearance:0 的减性 cut 渲染降级为 cad.boolean(...)
    expect(all).toMatch(/cad\.boolean\(\[Pad\], \[Pocket__place\], "cut", \{ fuzzyValue: 0\.000001, clearance: 0 \}\)/);
    // (c) the placed cut is declared BEFORE the subtract (no forward ref)
    const placeIdx = all.indexOf('cad.place(Pocket_cut');
    const subIdx = all.indexOf('cad.boolean([Pad], [Pocket__place]');
    expect(placeIdx).toBeGreaterThanOrEqual(0);
    expect(subIdx).toBeGreaterThan(placeIdx);
    // and the placed var resolves to the sketch placement, not the origin
    expect(all).toContain('position: [0,0,984]');
  });

  it('renders topology reference edge anchors as selection chains for Fillet/Chamfer (M6.1)', () => {
    const fillet = withLinkSub(
      simpleObj('PartDesign::Fillet', 'Fillet', { Radius: { value: '4' } }),
      'Base', 'Box', ['Edge17', 'Edge18'],
    );
    const doc: FcstdDocument = {
      objects: [simpleObj('Part::Box', 'Box', {}), fillet],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const r = generateModel(doc, new Map(), NO_CONTOURS, 't');
    const f = r.objects.find((o) => o.name === 'Fillet');
    expect(f).toMatchObject({ disposition: 'translated' });
    // faijs 0.57: the edge refs must survive as live selection chains against
    // the base variable, not as JSON-encoded literals. Selection chains nested
    // inside an argument object are rejected by the 0.57 module parser
    // (`unknown identifier "cad" in expression`), so codegen binds them to
    // preceding top-level statements and passes the variables to the call.
    expect(r.code).toContain('let __topo_Fillet_0 = cad.edges(Box).nth(16, { kernel: \'occt\' });');
    expect(r.code).toContain('let __topo_Fillet_1 = cad.edges(Box).nth(17, { kernel: \'occt\' });');
    expect(r.code).toContain('let Fillet = cad.fillet(Box, { edges: [__topo_Fillet_0, __topo_Fillet_1], radius: 4 });');
    expect(r.code).not.toContain('{ edges: [cad.edges(');
    expect(r.code).not.toContain('"__jsExpr"');
    expect(r.code).not.toContain('"__topoRef"');
  });

  it('keeps plain array params byte-identical (no JsExpr present)', () => {
    const doc: FcstdDocument = {
      objects: [simpleObj('Part::Box', 'A', {}), simpleObj('Part::Box', 'B', {})],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const r = generateModel(doc, new Map(), NO_CONTOURS, 't');
    expect(r.code).toContain('cad.compound({ members: [A, B] })');
  });

  // GOTCHA: renderArgs used to emit `cad.profile(, { ... })` for calls with no
  // positional args (inputs+literals empty) — a leading comma → SyntaxError.
  // Correct form: named-only params render as the first argument, no comma.
  it('emits no leading comma for calls with only named params (M7.1b)', () => {
    const doc: FcstdDocument = {
      objects: [simpleObj('Sketcher::SketchObject', 'Sketch', {})],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const r = generateModel(
      doc,
      new Map([['Sketch', { level: 'L0' as const, loopCount: 1 }]]),
      new Map([['Sketch', square()]]),
      't',
    );
    expect(r.code).toContain('cad.profile({ contours:');
    expect(r.code).not.toContain('(, ');
  });

  // M9.4 (D-C): features inside one Body fuse cumulatively in Body.Group
  // order — Pad unions onto the chain, Pocket subtracts from it. Product
  // aggregation (cad.compound) must NOT appear for a single Body's chain.
  it('chains same-Body features via union/subtract, no aggregation (M9.4)', () => {
    const body = simpleObj('PartDesign::Body', 'Body');
    body.properties.set('Group', {
      name: 'Group', type: 'App::PropertyLinkList', tagName: 'Property',
      // real FCStd shape: Property > LinkList > Link*
      children: [{
        name: 'LinkList', type: '', tagName: 'LinkList',
        children: [
          { name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value: 'Pad' } },
          { name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value: 'Pocket' } },
          { name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value: 'Pad001' } },
        ],
        valueXml: '', valueText: '', attributes: { count: '3' },
      }],
      valueXml: '', valueText: '', attributes: {},
    });
    const doc: FcstdDocument = {
      objects: [
        body,
        simpleObj('Sketcher::SketchObject', 'Sketch', {}),
        simpleObj('PartDesign::Pad', 'Pad', { Profile: { value: 'Sketch' }, Length: { value: '10' } }),
        simpleObj('Sketcher::SketchObject', 'Sketch001', {}),
        simpleObj('PartDesign::Pocket', 'Pocket', { Profile: { value: 'Sketch001' }, BaseFeature: { value: 'Pad' }, Length: { value: '5' } }),
        simpleObj('Sketcher::SketchObject', 'Sketch002', {}),
        simpleObj('PartDesign::Pad', 'Pad001', { Profile: { value: 'Sketch002' }, BaseFeature: { value: 'Pocket' }, Length: { value: '3' } }),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const verdicts = new Map([
      ['Sketch', { level: 'L0' as const, loopCount: 1 }],
      ['Sketch001', { level: 'L0' as const, loopCount: 1 }],
      ['Sketch002', { level: 'L0' as const, loopCount: 1 }],
    ]);
    const contours = new Map([
      ['Sketch', square()],
      ['Sketch001', square()],
      ['Sketch002', square()],
    ]);
    const r = generateModel(doc, verdicts, contours, 't');
    // Exactly 2 chain-level ops, no double-subtract: Pocket's own subtract
    // (base − cut, BaseFeature resolved to the chain head) advances the chain,
    // then Pad001 unions onto the new head. The Pocket base feature does NOT
    // get a second cad.subtract against the chain.
    // chain-level union/subtract ops: body folding never uses `__place` /
    // `__invplace` (those are cad.place), so just filter by op. (The chain
    // var is `<Body>__chain`, which intentionally contains `__`.)
    const chainOps = r.calls.filter((c) => c.op === 'cad.union' || c.op === 'cad.subtract');
    expect(chainOps.map((c) => c.op)).toEqual(['cad.subtract', 'cad.union']);
    // Pad001's union consumes the Pocket output (chain head), not the raw Pad
    const pocketOut = chainOps[0]!.out;
    expect(chainOps[1]!.inputs).toContain(pocketOut);
    // a single Body's chain must not emit any cad.compound aggregation; the
    // only compound allowed is main's trailing root closure (faijs exports the
    // last terminal, so importing `assembly` alone must be followed by a
    // terminal bound to it, otherwise residual `Body__chain` would be exported).
    expect(r.code).toContain('let product = cad.compound({ members: [assembly] });');
    expect(r.code.match(/cad\.compound\(/g)?.length).toBe(1);
  });

  // N-7.1 (2026-10-17): a subtractive feature whose BaseFeature was FOLDED
  // into the chain by a prior union must cut from the ACCUMULATED tip — not
  // from the bare (pre-union) base feature variable. Regression: a
  // Pad_A→Pad_B(union)→Pocket body where Pocket.BaseFeature = Pad_B used to
  // subtract from the bare `Pad_B` cylinder, leaving the Pad_A material
  // uncut (logic-wrong boolean that OCCT silently returns as an empty
  // compound). The fix emits BODY_CHAIN_BASE for a resolvable BaseFeature so
  // codegen retargets it at the chain head (union(Pad_A, Pad_B)).
  it('cuts a Pocket from the accumulated chain head, not a folded base feature (N-7.1)', () => {
    const body = simpleObj('PartDesign::Body', 'Body');
    body.properties.set('Group', {
      name: 'Group', type: 'App::PropertyLinkList', tagName: 'Property',
      children: [{
        name: 'LinkList', type: '', tagName: 'LinkList',
        children: [
          { name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value: 'Pad_A' } },
          { name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value: 'Pad_B' } },
          { name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value: 'Pocket' } },
        ],
        valueXml: '', valueText: '', attributes: { count: '3' },
      }],
      valueXml: '', valueText: '', attributes: {},
    });
    const doc: FcstdDocument = {
      objects: [
        body,
        simpleObj('Sketcher::SketchObject', 'Sketch', {}),
        simpleObj('PartDesign::Pad', 'Pad_A', { Profile: { value: 'Sketch' }, Length: { value: '10' } }),
        simpleObj('Sketcher::SketchObject', 'Sketch001', {}),
        simpleObj('PartDesign::Pad', 'Pad_B', { Profile: { value: 'Sketch001' }, BaseFeature: { value: 'Pad_A' }, Length: { value: '3' } }),
        simpleObj('Sketcher::SketchObject', 'Sketch002', {}),
        simpleObj('PartDesign::Pocket', 'Pocket', { Profile: { value: 'Sketch002' }, BaseFeature: { value: 'Pad_B' }, Length: { value: '5' } }),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const verdicts = new Map([
      ['Sketch', { level: 'L0' as const, loopCount: 1 }],
      ['Sketch001', { level: 'L0' as const, loopCount: 1 }],
      ['Sketch002', { level: 'L0' as const, loopCount: 1 }],
    ]);
    const contours = new Map([
      ['Sketch', square()],
      ['Sketch001', square()],
      ['Sketch002', square()],
    ]);
    const r = generateModel(doc, verdicts, contours, 't');
    // The Pocket must resolve its base to the chain head `Body__chain`
    // (union(Pad_A, Pad_B)), NOT to the bare `Pad_B`. Exactly ONE cad.subtract
    // call (the Pocket's own, which doubles as the chain advance — no
    // double-subtract), and its inputs are [<chain head>, Pocket_cut].
    const subs = r.calls.filter((c) => c.op === 'cad.subtract');
    expect(subs).toHaveLength(1);
    expect(subs[0]!.out).toBe('Pocket');
    expect(subs[0]!.inputs).toEqual(['Body__chain', 'Pocket_cut']);
    // The bare folded feature must NOT appear as a subtract minuend.
    expect(r.code).not.toContain('cad.subtract(Pad_B,');
  });

  // C3-D5 (2026-12-20, bench)：PartDesign 特征的 `.Shape` 是**累积体**
  // （FreeCAD 语义：每个 PartDesign 特征的 Shape 都是当时整个 Body 的结果）。
  // 当某特征的唯一发射是 `import_brep('<自身>.Shape')`（参数化重建不可行时的
  // 冻结资产回退），这个 import 就是新链头本身——再 union/subtract 都是错的：
  // subtract(prev, 累积体) = prev ∩ 刀具体，会把实体悄悄切没。实测
  // freecad-066c381c7c_reference 的 Sweep6（PartDesign::AdditivePipe）：链头
  // 体积 737.12 → 10.75，后续 up-to 支撑体退化到 E_UP_TO_NEXT_NOT_FOUND；
  // 9a876c182b 的 Hole4 同类（多切一刀只剩 6039.66）。
  it('treats a cumulative PartDesign .Shape import as the new chain head (C3-D5)', () => {
    const body = simpleObj('PartDesign::Body', 'Body');
    body.properties.set('Group', {
      name: 'Group', type: 'App::PropertyLinkList', tagName: 'Property',
      children: [{
        name: 'LinkList', type: '', tagName: 'LinkList',
        children: [
          { name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value: 'Pad' } },
          { name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value: 'Sweep' } },
        ],
        valueXml: '', valueText: '', attributes: { count: '2' },
      }],
      valueXml: '', valueText: '', attributes: {},
    });
    const doc: FcstdDocument = {
      objects: [
        body,
        simpleObj('Sketcher::SketchObject', 'Sketch', {}),
        simpleObj('PartDesign::Pad', 'Pad', { Profile: { value: 'Sketch' }, Length: { value: '10' } }),
        // PartDesign::AdditivePipe = FreeCAD 的 PartDesign Sweep：不在白名单里，
        // 有 .Shape 资产 ⇒ translateObject 落到 `shape-asset` 分支，唯一发射
        // 就是 import_brep('Sweep.Shape')（正是 066c381c7c 的 Sweep6 形态）。
        // `Profile → Pad` 只是为了让 Sweep 在拓扑序里排在链头之后（真实文档里
        // Pipe 总有 Profile/Spine 依赖），不参与该类型的翻译。
        simpleObj('PartDesign::AdditivePipe', 'Sweep', { Profile: { value: 'Pad' } }),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const verdicts = new Map([['Sketch', { level: 'L0' as const, loopCount: 1 }]]);
    const contours = new Map([['Sketch', square()]]);
    const r = generateModel(doc, verdicts, contours, 't', undefined, new Set(['Sweep']));
    // 关键回归点：不得把累积体当刀具体再减一次（旧行为会 emitVar + cad.subtract）。
    expect(r.calls.filter((c) => c.op === 'cad.subtract')).toEqual([]);
    expect(r.calls.filter((c) => c.op === 'cad.union')).toEqual([]);
    expect(r.code).not.toContain('cad.subtract(Pad');
    // 冻结 import 成为链头 / Body 终端本身。
    const imports = r.calls.filter((c) => c.op === 'cad.import_brep');
    expect(imports).toHaveLength(1);
    expect((imports[0]!.params as { asset?: string }).asset).toBe('Sweep.Shape');
    expect(r.files.map((f) => f.code).join('\n')).toContain('let assembly = Sweep;');
  });

  // 032 (2026-12-22, fixtures/library)：Body 内的 PartDesign::ShapeBinder 是
  // 「引用几何」——其实体形状是被引用件（上一 Body 的 Hole）整块 cumulative
  // 形状的拷贝。FreeCAD 的 Body.Shape / Tip 从不包含 binder（实测 032
  // Body003.Tip=Pad003，体积 5.341878 恰为 Pad003 单件；而 ShapeBinder002
  // 自身 vol 5.706050）。旧行为把 binder 当链基再 union 进链，等于把被引用件
  // 的材料重复计入（032 总体积 +11.41 mm³/+0.57%，四块 0.01 薄板被并成两块
  // 0.02 厚）。断言：binder 不产生任何 chain 级布尔，Body 终端就是 Pad。
  it('does not fold a Body ShapeBinder into the accumulation chain (032)', () => {
    const body = simpleObj('PartDesign::Body', 'Body');
    body.properties.set('Group', {
      name: 'Group', type: 'App::PropertyLinkList', tagName: 'Property',
      children: [{
        name: 'LinkList', type: '', tagName: 'LinkList',
        children: [
          { name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value: 'ShapeBinder' } },
          { name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value: 'Pad' } },
        ],
        valueXml: '', valueText: '', attributes: { count: '2' },
      }],
      valueXml: '', valueText: '', attributes: {},
    });
    const doc: FcstdDocument = {
      objects: [
        body,
        simpleObj('PartDesign::ShapeBinder', 'ShapeBinder', { Shape: { file: 'ShapeBinder.Shape.brp' } }),
        simpleObj('Sketcher::SketchObject', 'Sketch', {}),
        simpleObj('PartDesign::Pad', 'Pad', { Profile: { value: 'Sketch' }, Length: { value: '10' } }),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const verdicts = new Map([['Sketch', { level: 'L0' as const, loopCount: 1 }]]);
    const contours = new Map([['Sketch', square()]]);
    const r = generateModel(doc, verdicts, contours, 't', undefined, new Set(['ShapeBinder']));
    expect(r.calls.filter((c) => c.op === 'cad.union' || c.op === 'cad.subtract')).toEqual([]);
    expect(r.code).not.toContain('cad.union(ShapeBinder');
    expect(r.files.map((f) => f.code).join('\n')).toContain('let assembly = Pad;');
  });

  // M10.3: two Bodies with geometry → one file per Body + aggregate main
  // referencing <Body>_out terminals via cad.compound.
  it('splits multi-Body models into per-Body files + aggregate main (M10.3)', () => {
    const mkBody = (name: string, members: string[]): FcstdObject => {
      const b = simpleObj('PartDesign::Body', name);
      b.properties.set('Group', {
        name: 'Group', type: 'App::PropertyLinkList', tagName: 'Property',
        children: [{
          name: 'LinkList', type: '', tagName: 'LinkList',
          children: members.map((m) => ({
            name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value: m },
          })),
          valueXml: '', valueText: '', attributes: { count: String(members.length) },
        }],
        valueXml: '', valueText: '', attributes: {},
      });
      return b;
    };
    const doc: FcstdDocument = {
      objects: [
        mkBody('Body', ['Pad']),
        mkBody('Body001', ['Pad001']),
        simpleObj('Sketcher::SketchObject', 'Sketch', {}),
        simpleObj('PartDesign::Pad', 'Pad', { Profile: { value: 'Sketch' }, Length: { value: '10' } }),
        simpleObj('Sketcher::SketchObject', 'Sketch001', {}),
        simpleObj('PartDesign::Pad', 'Pad001', { Profile: { value: 'Sketch001' }, Length: { value: '5' } }),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const verdicts = new Map([
      ['Sketch', { level: 'L0' as const, loopCount: 1 }],
      ['Sketch001', { level: 'L0' as const, loopCount: 1 }],
    ]);
    const contours = new Map([
      ['Sketch', square()],
      ['Sketch001', square()],
    ]);
    const r = generateModel(doc, verdicts, contours, 't');
    expect(r.files.length).toBe(2);
    const paths = r.files.map((f) => f.path).sort();
    expect(paths).toEqual(['model/Body.faijs', 'model/Body001.faijs']);
    for (const f of r.files) {
      expect(f.code).toContain(`let ${f.body}_out =`);
    }
    // M10c: aggregate entry imports each Body's terminal via the standard
    // relative-import contract, then groups them
    expect(r.code).toContain(`import { Body_out } from './Body.faijs';`);
    expect(r.code).toContain(`import { Body001_out } from './Body001.faijs';`);
    expect(r.code).toContain('let assembly = cad.compound({ members: [Body_out, Body001_out] });');
    expect(r.rootVar).toBe('assembly');
  });

  // 3D02-05（2026-12-22）：文档里已被别的对象消费（Clone/Boolean BaseFeature）
  // 的上游 Body 模块不能被 main 无条件 import —— ESM import 会急切求值整条
  // 上游 Body 链，导致 truth 只有一个 root 的文档仍把 10 个 Body 全算一遍而
  // 超时。main 只应 import 真正出现在聚合成员或 main 语句引用里的 Body 终端。
  it('multi-Body main imports only Body terminals that are actually referenced', () => {
    const mkBody = (name: string, members: string[]): FcstdObject => {
      const b = simpleObj('PartDesign::Body', name);
      b.properties.set('Group', {
        name: 'Group', type: 'App::PropertyLinkList', tagName: 'Property',
        children: [{
          name: 'LinkList', type: '', tagName: 'LinkList',
          children: members.map((m) => ({
            name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value: m },
          })),
          valueXml: '', valueText: '', attributes: { count: String(members.length) },
        }],
        valueXml: '', valueText: '', attributes: {},
      });
      return b;
    };
    const doc: FcstdDocument = {
      objects: [
        mkBody('Body', ['Pad']),
        mkBody('Body001', ['Pad001']),
        simpleObj('Sketcher::SketchObject', 'Sketch', {}),
        simpleObj('PartDesign::Pad', 'Pad', { Profile: { value: 'Sketch' }, Length: { value: '10' } }),
        simpleObj('PartDesign::Pad', 'Pad001', { Profile: { value: 'Sketch' }, Length: { value: '20' } }),
        // Holder 的 Base 链接消费 Body（truth pick_roots 的文档层 InList 消费）
        simpleObj('Part::Feature', 'Holder', { Shape: { file: 'Holder.brp' }, Base: { value: 'Body' } }),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const verdicts = new Map([['Sketch', { level: 'L0' as const, loopCount: 1 }]]);
    const contours = new Map([['Sketch', square()]]);
    const r = generateModel(doc, verdicts, contours, 't', undefined, new Set(['Holder']));
    const imported = r.code.split('\n').filter((l) => l.startsWith('import {'));
    expect(imported.some((l) => l.includes("'./Body.faijs'"))).toBe(false);
    expect(imported.some((l) => l.includes("'./Body001.faijs'"))).toBe(true);
    // P1-6（2026-12-30）：不可达的 Body 模块直接从产物剪掉，避免其内部
    // L3′ import_brep 虚增产品 import 计数（只保留 main 导入闭包可达的模块）。
    expect(r.files.some((f) => f.path === 'model/Body.faijs')).toBe(false);
    expect(r.files.some((f) => f.path === 'model/Body001.faijs')).toBe(true);
  });

  // Gear Box（2026-12-22）：2ee2bcc 后可见 DocumentObjectGroup 消费其 Body 成员，
  // 多 Body 路径必须为这样的组发射 compound，否则全部 Body 被 docGraph.consumed
  // 排除、main 零语句（cliRun: No statements to export）。
  it('multi-Body main emits a compound for a visible DocumentObjectGroup of Bodies', () => {
    const mkBody = (name: string, pad: string): FcstdObject => {
      const b = simpleObj('PartDesign::Body', name);
      b.properties.set('Group', {
        name: 'Group', type: 'App::PropertyLinkList', tagName: 'Property',
        children: [{
          name: 'LinkList', type: '', tagName: 'LinkList',
          children: [{ name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value: pad } }],
          valueXml: '', valueText: '', attributes: { count: '1' },
        }],
        valueXml: '', valueText: '', attributes: {},
      });
      return b;
    };
    const g = simpleObj('App::DocumentObjectGroup', 'Parts');
    g.properties.set('Group', {
      name: 'Group', type: '', tagName: 'Property',
      children: ['Body', 'Body001'].map((m) => ({
        name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value: m },
      })),
      valueXml: '', valueText: '', attributes: {},
    } as never);
    const doc: FcstdDocument = {
      objects: [
        mkBody('Body', 'Pad'),
        mkBody('Body001', 'Pad001'),
        simpleObj('Sketcher::SketchObject', 'Sketch', {}),
        simpleObj('PartDesign::Pad', 'Pad', { Profile: { value: 'Sketch' }, Length: { value: '10' } }),
        simpleObj('PartDesign::Pad', 'Pad001', { Profile: { value: 'Sketch' }, Length: { value: '20' } }),
        g,
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const verdicts = new Map([['Sketch', { level: 'L0' as const, loopCount: 1 }]]);
    const contours = new Map([['Sketch', square()]]);
    const r = generateModel(doc, verdicts, contours, 't');
    // 容器成员按「出现次数」累加（真值口径）：共享 TShape 必须各自 clone，
    // 否则 cad.compound 按 TShape 去重会静默丢材料（见 CadCall.cloneMembers）。
    expect(r.code).toContain(
      'let Parts = cad.compound({ members: [cad.clone(Body_out), cad.clone(Body001_out)] });',
    );
    expect(r.code).toContain("import { Body_out } from './Body.faijs'");
    expect(r.code).toContain("import { Body001_out } from './Body001.faijs'");
  });

  // D4c (Duct_linear_rectangular_circular_complet, 2026-10-02): an `import`
  // inside the statement flow is a parser error ("import/export at top
  // level") — every generated module must keep its imports BEFORE any `let`
  // statement (they are, since D4a: imports are the first lines after the
  // generated-by header).
  it('emits imports only at the top of every generated module, never mid-statement (D4c)', () => {
    const mkBody = (name: string, members: string[]): FcstdObject => {
      const b = simpleObj('PartDesign::Body', name);
      b.properties.set('Group', {
        name: 'Group', type: 'App::PropertyLinkList', tagName: 'Property',
        children: [{
          name: 'LinkList', type: '', tagName: 'LinkList',
          children: members.map((m) => ({
            name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value: m },
          })),
          valueXml: '', valueText: '', attributes: { count: String(members.length) },
        }],
        valueXml: '', valueText: '', attributes: {},
      });
      return b;
    };
    const doc: FcstdDocument = {
      objects: [
        mkBody('Body', ['Pad']),
        mkBody('Body001', ['Pad001']),
        simpleObj('PartDesign::Pad', 'Pad', {}),
        simpleObj('PartDesign::Pad', 'Pad001', {}),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const r = generateModel(doc, new Map(), NO_CONTOURS, 't');
    const checkTopOnly = (name: string, code: string): void => {
      const lines = code.split('\n');
      let seenStatement = false;
      for (let i = 0; i < lines.length; i++) {
        const l = lines[i];
        if (/^\s*import /.test(l)) {
          expect(seenStatement, `${name} L${i + 1}: import after a statement`).toBe(false);
        }
        if (/^let /.test(l)) seenStatement = true;
      }
    };
    checkTopOnly('main', r.code);
    for (const f of r.files) checkTopOnly(f.path, f.code);
  });

  // M-B1 (2026-10-01): single-Body docs must produce EXACTLY ONE terminal.
  // The Body module's terminal is named `assembly` (not `Body_out`) and the
  // aggregate entry imports it directly — there is NO `let assembly = Body_out;`
  // alias. The alias leaked a second `Body_out` terminal into the STEP export,
  // which parity merge_parts summed → solids 1vs2 (the 922-file mismatch class).
  // GOTCHA: empirically verified — renaming the terminal to `assembly` collapses
  // the executed program to one terminal (cross-module same-named shape var
  // merges), so cliRun exports a single `out.step`.
  it('single-Body emits one terminal: Body terminal is `assembly`, main imports it directly (M-B1)', () => {
    const mkBody = (name: string, members: string[]): FcstdObject => {
      const b = simpleObj('PartDesign::Body', name);
      b.properties.set('Group', {
        name: 'Group', type: 'App::PropertyLinkList', tagName: 'Property',
        children: [{
          name: 'LinkList', type: '', tagName: 'LinkList',
          children: members.map((m) => ({
            name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value: m },
          })),
          valueXml: '', valueText: '', attributes: { count: String(members.length) },
        }],
        valueXml: '', valueText: '', attributes: {},
      });
      return b;
    };
    const doc: FcstdDocument = {
      objects: [
        mkBody('Body', ['Pad']),
        simpleObj('Sketcher::SketchObject', 'Sketch', {}),
        simpleObj('PartDesign::Pad', 'Pad', { Profile: { value: 'Sketch' }, Length: { value: '10' } }),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const verdicts = new Map([['Sketch', { level: 'L0' as const, loopCount: 1 }]]);
    const contours = new Map([['Sketch', square()]]);
    const r = generateModel(doc, verdicts, contours, 't');
    // one Body file, terminal named `assembly`
    expect(r.files.length).toBe(1);
    const bodyFile = r.files[0]!;
    expect(bodyFile.path).toBe('model/Body.faijs');
    expect(bodyFile.code).toContain('let assembly =');
    expect(bodyFile.code).not.toContain('let Body_out =');
    // main imports `assembly` directly, then closes with a single-member
    // compound so `cliRun` exports that terminal instead of a residual
    // non-root statement (`product` avoids colliding with the import binding).
    expect(r.code).toContain(`import { assembly } from './Body.faijs';`);
    expect(r.code).not.toContain('let assembly = Body_out');
    expect(r.code).toContain('let product = cad.compound({ members: [assembly] });');
    expect(r.rootVar).toBe('product');
  });

  // M10.5: loose Part features (no Body) stay in main.faijs even when
  // Bodies exist.
  it('keeps loose non-Body features in main alongside the aggregate (M10.5)', () => {
    const mkBody = (name: string, members: string[]): FcstdObject => {
      const b = simpleObj('PartDesign::Body', name);
      b.properties.set('Group', {
        name: 'Group', type: 'App::PropertyLinkList', tagName: 'Property',
        children: [{
          name: 'LinkList', type: '', tagName: 'LinkList',
          children: members.map((m) => ({
            name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value: m },
          })),
          valueXml: '', valueText: '', attributes: { count: String(members.length) },
        }],
        valueXml: '', valueText: '', attributes: {},
      });
      return b;
    };
    const doc: FcstdDocument = {
      objects: [
        mkBody('Body', ['Pad']),
        simpleObj('Sketcher::SketchObject', 'Sketch', {}),
        simpleObj('PartDesign::Pad', 'Pad', { Profile: { value: 'Sketch' }, Length: { value: '10' } }),
        simpleObj('Part::Box', 'LooseBox', {}),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const r = generateModel(
      doc,
      new Map([['Sketch', { level: 'L0' as const, loopCount: 1 }]]),
      new Map([['Sketch', square()]]),
      't',
    );
    expect(r.files.length).toBe(1);
    expect(r.files[0]!.path).toBe('model/Body.faijs');
    // LooseBox call remains in main
    expect(r.code).toContain('cad.box');
  });

  // GOTCHA (test_geomop corpus, 2026-09-20): a Part::Cut whose Tool is a
  // PartDesign::Body container — the dependency resolver used to look only
  // at `variables`, which never holds a Body name (Body results live in
  // chainVar), so the Cut gapped with cut-missing-dependency even though
  // both Base and Tool were translatable.
  it('resolves a dependency on a Body container against its chain head', () => {
    const mkBody = (name: string, members: string[]): FcstdObject => {
      const b = simpleObj('PartDesign::Body', name);
      b.properties.set('Group', {
        name: 'Group', type: 'App::PropertyLinkList', tagName: 'Property',
        children: [{
          name: 'LinkList', type: '', tagName: 'LinkList',
          children: members.map((m) => ({
            name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value: m },
          })),
          valueXml: '', valueText: '', attributes: { count: String(members.length) },
        }],
        valueXml: '', valueText: '', attributes: {},
      });
      return b;
    };
    const doc: FcstdDocument = {
      objects: [
        mkBody('Body', ['Pad']),
        simpleObj('Sketcher::SketchObject', 'Sketch', {}),
        simpleObj('PartDesign::Pad', 'Pad', { Profile: { value: 'Sketch' }, Length: { value: '10' } }),
        simpleObj('Part::Box', 'Box', {}),
        simpleObj('Part::Cut', 'Cut', { Base: { value: 'Box' }, Tool: { value: 'Body' } }),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const r = generateModel(
      doc,
      new Map([['Sketch', { level: 'L0' as const, loopCount: 1 }]]),
      new Map([['Sketch', square()]]),
      't',
    );
    const cut = r.calls.find((c) => c.source === 'Cut');
    expect(cut, 'Cut must translate, not gap').toBeDefined();
    expect(cut!.op).toBe('cad.subtract');
    // the Tool input resolves to the Body's chain head variable
    expect(cut!.inputs.length).toBe(2);
    expect(cut!.inputs[1]).not.toBe('Body');
  });

  // D4a (SEC_FREE_IDENT corpus, 2026-10-02): a Body feature that consumes a
  // sketch INTERNAL to ANOTHER Body must STAY in its own Body module and gain
  // a named import for the foreign var. The old routing pushed any cross-Body
  // call to main, where the foreign internal var was neither declared nor
  // imported → SEC_FREE_IDENT ("Sketch007" / "Chamfer" unknown), and the
  // owning Body then referenced a main variable it could not see (cycle).
  // Corpus: ComputerDesk (Sketch007 in Body007, Revolution001 in Body008),
  // Nut Tuerca M3 (Chamfer in Body001), Screw tornillo (Chamfer001 in Body002).
  it('a Body feature consuming another Body\'s internal var stays home and imports it (D4a)', () => {
    const mkBody = (name: string, members: string[]): FcstdObject => {
      const b = simpleObj('PartDesign::Body', name);
      b.properties.set('Group', {
        name: 'Group', type: 'App::PropertyLinkList', tagName: 'Property',
        children: [{
          name: 'LinkList', type: '', tagName: 'LinkList',
          children: members.map((m) => ({
            name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value: m },
          })),
          valueXml: '', valueText: '', attributes: { count: String(members.length) },
        }],
        valueXml: '', valueText: '', attributes: {},
      });
      return b;
    };
    const doc: FcstdDocument = {
      objects: [
        mkBody('Body', ['Sketch', 'Revolution']),
        mkBody('Body001', ['Revolution001']),
        simpleObj('Sketcher::SketchObject', 'Sketch', {}),
        simpleObj('PartDesign::Revolution', 'Revolution', { Profile: { value: 'Sketch' } }),
        simpleObj('PartDesign::Revolution', 'Revolution001', { Profile: { value: 'Sketch' } }),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const r = generateModel(
      doc,
      new Map([
        ['Sketch', { level: 'L0' as const, loopCount: 1 }],
      ]),
      new Map([['Sketch', square()]]),
      't',
    );
    const body = r.files.find((f) => f.body === 'Body001');
    expect(body, 'Body001 module must exist').toBeDefined();
    // D4a-2 (A-9 boundary): `Sketch` is consumed by `Revolution` INSIDE Body,
    // so it is not a live shape there and a named import would fail at run
    // time ("Sketch" is not exported by module ...). The consumer re-emits
    // the defining call locally instead — no import.
    expect(body!.code).not.toContain(`import { Sketch }`);
    expect(body!.code).toMatch(/let Sketch = cad\.(sketch|profile)\(/);
    expect(body!.code).toContain('let Revolution001 = cad.revolve(Sketch,');
    // main must NOT reference the internal sketch as a free identifier
    expect(r.code).not.toMatch(/cad\.\w+\(Sketch[,)]/);
  });

  it('a Body consuming a foreign var that IS live at home keeps the plain import (D4a/D4a-2 reverse case)', () => {
    // Body: Sketch declared, consumed by nothing at home (a loose sketch —
    // its chain head aliases it), so it IS a live shape in Body. Body001 may
    // import it.
    const mkLooseBody = (name: string, _objs: string[]): FcstdDocument['objects'][number] => {
      const b = simpleObj('PartDesign::Body', name, {});
      return b;
    };
    const doc: FcstdDocument = {
      objects: [
        mkLooseBody('Body', ['Sketch']),
        mkLooseBody('Body001', ['Revolution001']),
        simpleObj('Sketcher::SketchObject', 'Sketch', {}),
        simpleObj('PartDesign::Revolution', 'Revolution001', { Profile: { value: 'Sketch' } }),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const r = generateModel(
      doc,
      new Map([['Sketch', { level: 'L0' as const, loopCount: 1 }]]),
      new Map([['Sketch', square()]]),
      't',
    );
    const body = r.files.find((f) => f.body === 'Body001');
    if (body && body.code.includes('Sketch')) {
      // wherever the revolve landed, its input must be bound by import or a
      // local re-emit — never a free identifier.
      expect(body.code).toMatch(/import \{ Sketch \}|let Sketch = /);
    }
  });

  // GOTCHA (EngineBlock corpus, 2026-09-20): a Part::Extrusion whose Base is
  // a Draft circle (Part::Part2DObjectPython with a Shape asset) — the
  // shape-asset import makes the base an addressable variable and the
  // Extrusion must lower to cad.extrude, not gap.
  it('lowers Part::Extrusion over a shape-asset Draft base', () => {
    const doc: FcstdDocument = {
      objects: [
        simpleObj('Part::Part2DObjectPython', 'Circle003', { Shape: { file: 'Circle003.Shape.brp' } }),
        simpleObj('Part::Extrusion', 'Extrude', { Base: { value: 'Circle003' } }),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const r = generateModel(doc, new Map(), NO_CONTOURS, 't', undefined, new Set(['Circle003']));
    const ext = r.calls.find((c) => c.source === 'Extrude');
    expect(ext, 'Extrude must translate, not gap').toBeDefined();
    expect(ext!.op).toBe('cad.extrude');
    // The Base resolves to the sanitized source-name variable (Circle003 —
    // faijs variable names are the FCStd object names, never partN).
    expect(ext!.inputs[0]).toBe('Circle003');
  });

  // GOTCHA (ArchDetail corpus, 2026-09-21): `Links` is an App::PropertyLinkList
  // and Part::Compound's member list. It was absent from depsOf(), so a
  // Compound carried NO ordering edge to its members. ArchDetail declares all
  // five compounds at doc index 10-14 and every member at 269+ (FreeCAD sorts
  // the file by object name, not by build order), so every compound ran before
  // its members, inputVar() found nothing and the whole file gapped with
  // `compound-missing-members` — a pure ordering bug, no missing capability.
  it('orders Part::Compound after its Links members even when declared first', () => {
    const doc: FcstdDocument = {
      objects: [
        withLinkList('Part::Compound', 'Compound', 'Links', ['Box1', 'Box2']),
        simpleObj('Part::Box', 'Box1', {}),
        simpleObj('Part::Box', 'Box2', {}),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const r = generateModel(doc, new Map(), NO_CONTOURS, 't');
    expect(r.calls.map((c) => c.op)).toEqual(['cad.box', 'cad.box', 'cad.compound']);
    const compound = r.calls[2]!;
    expect(compound.source).toBe('Compound');
    expect(compound.inputs).toEqual([r.calls[0]!.out, r.calls[1]!.out]);
    // inputs are a dependency registration only — the op is called with named
    // params, so they must not be rendered positionally (noPositionalArgs).
    expect(compound.noPositionalArgs).toBe(true);
    expect(r.code).toContain('cad.compound({ members: [');
    expect(r.objects.find((o) => o.name === 'Compound')!.disposition).toBe('translated');
  });

  // G3-2j (2026-12-21, fixtures/library 073): a profile sketch ATTACHED to a
  // prior solid feature (`Support=Pad[Face7]`) makes the consumer pad fuse onto
  // that support, which resolves the support's variable at translate time. The
  // Support link carried NO depsOf edge, so one Kahn pass built Sketch001 and
  // then Pad001 while Pad itself (earlier in doc order) was still waiting on its
  // own Sketch → `pad-support-base-untranslated` on a fully translatable chain.
  it('orders an attached profile sketch after its Support feature', () => {
    const doc: FcstdDocument = {
      objects: [
        simpleObj('Sketcher::SketchObject', 'Sketch', {}),
        simpleObj('PartDesign::Pad', 'Pad', { Profile: { value: 'Sketch' }, Length: { value: '12' } }),
        withLinkSub(simpleObj('Sketcher::SketchObject', 'Sketch001', {}), 'Support', 'Pad', ['Face7']),
        simpleObj('PartDesign::Pad', 'Pad001', { Profile: { value: 'Sketch001' }, Length: { value: '6' } }),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const geoms = [
      { kind: 'line' as const, x1: 0, y1: 0, x2: 40, y2: 0 },
      { kind: 'line' as const, x1: 40, y1: 0, x2: 40, y2: 30 },
      { kind: 'line' as const, x1: 40, y1: 30, x2: 0, y2: 30 },
      { kind: 'line' as const, x1: 0, y1: 30, x2: 0, y2: 0 },
    ];
    const constraints = [
      { kind: 'horizontal' as const, of: { index: 0 } },
      { kind: 'vertical' as const, of: { index: 1 } },
      { kind: 'length' as const, of: { index: 0 }, value: 40 },
    ];
    const inputs = new Map([
      ['Sketch', { geoms, constraints }],
      ['Sketch001', { geoms, constraints }],
    ]);
    const r = generateModel(doc, new Map(), NO_CONTOURS, 't', undefined, undefined, undefined, undefined, undefined, inputs);
    expect(r.objects.find((o) => o.name === 'Pad001')).toMatchObject({ disposition: 'translated' });
    expect(r.objects.find((o) => o.name === 'Pad001')!.reason ?? '').not.toContain('pad-support-base-untranslated');
    // the support fusion must consume the Pad variable
    expect(r.code).toContain('cad.union(Pad,');
    expect(r.code.indexOf('let Pad =')).toBeLessThan(r.code.indexOf('let Pad001'));
  });

  // ArchDetail's actual member shape: Draft wires (Part::Part2DObjectPython)
  // carrying a real Shape .brp — non-whitelisted, so they lower to a real
  // `cad.import_brep` of the frozen BREP asset. The compound must consume those
  // variables, which only works once the Links edge exists.
  it('ArchDetail shape: compound over shape-asset Draft wires lowers to cad.compound', () => {
    const doc: FcstdDocument = {
      objects: [
        withLinkList('Part::Compound', 'Compound006', 'Links', ['Wire045', 'Wire046']),
        simpleObj('Part::Part2DObjectPython', 'Wire045', { Shape: { file: 'Wire045.Shape.brp' } }),
        simpleObj('Part::Part2DObjectPython', 'Wire046', { Shape: { file: 'Wire046.Shape.brp' } }),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const r = generateModel(doc, new Map(), NO_CONTOURS, 't', undefined, new Set(['Wire045', 'Wire046']));
    const imports = r.calls.filter((c) => c.op === 'cad.import_brep');
    expect(imports.length).toBe(2);
    // GOTCHA: the asset key follows the container's directory-mode rule
    // (basename without extension). No `format` hint and no `allowNonSolid`
    // switch — the platform import op goes straight to the OCCT kernel and
    // treats non-solid topology as first-class (C6).
    expect(imports[0]!.params).toEqual({ asset: 'Wire045.Shape' });
    const compound = r.calls.find((c) => c.source === 'Compound006')!;
    expect(compound.op).toBe('cad.compound');
    expect(compound.inputs.length).toBe(2);
    // inputs are the sanitized FCStd source-name variables (Wire045 / Wire046),
    // NOT a partN counter — pin the real names and guard against regression.
    expect(compound.inputs).toEqual(['Wire045', 'Wire046']);
    expect(compound.inputs.every((i) => /^part\d+$/.test(i))).toBe(false);
    expect(r.calls.indexOf(compound)).toBe(r.calls.length - 1);
  });

  // C6 (non-solid first-class, 2026-09-21): the frozen asset of a Draft wire is
  // a wireframe, not a solid. The lowering used to read the asset TEXT at
  // conversion time (`brepTextHasSolid`) and emit `allowNonSolid: true` for
  // those 346-of-698 sites — a per-asset switch at the *import* site. The
  // platform import op needs no such switch: it always imports non-solid
  // topology, and ops that genuinely require a solid fail at the USE site.
  // The point of this test is that the wire and the solid lower IDENTICALLY:
  // a leftover probe or format hint on one of them fails here.
  it('lowers wire and solid frozen assets identically — no per-asset non-solid switch', () => {
    const doc: FcstdDocument = {
      objects: [
        simpleObj('Part::Part2DObjectPython', 'Wire045', { Shape: { file: 'Wire045.Shape.brp' } }),
        simpleObj('Part::Part2DObjectPython', 'Structure119', { Shape: { file: 'Structure119.Shape.brp' } }),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const r = generateModel(
      doc, new Map(), NO_CONTOURS, 't', undefined,
      new Set(['Wire045', 'Structure119']),
    );
    const imports = r.calls.filter((c) => c.op === 'cad.import_brep');
    expect(imports.length).toBe(2);
    const wire = imports.find((c) => c.source === 'Wire045')!;
    const solid = imports.find((c) => c.source === 'Structure119')!;
    expect(wire.params).toEqual({ asset: 'Wire045.Shape' });
    expect(solid.params).toEqual({ asset: 'Structure119.Shape' });
    expect(r.code).not.toContain('allowNonSolid');
    expect(r.code).not.toContain("format: 'brep'");
  });

  // GOTCHA (PadTest, 2026-09-21): a Body's `Model` list contains its datum
  // planes, and a `PartDesign::Plane` stores a `Shape` .brp — the plane FACE,
  // not a solid. The "any object with shape evidence is a shape asset" rule
  // therefore imported the datum and folded it into the Body chain
  // (`cad.union(pad, datumPlane)`), which is both semantically wrong and fatal
  // at the use site: a bare datum-plane face cannot take part in a boolean.
  // Datum and
  // container types must be short-circuited to preserved-only BEFORE the
  // translator, and the Body's own Shape asset must not be imported either.
  it('datum planes and Bodies never become shape assets nor enter the Body chain', () => {
    const mkBody = (name: string, members: string[]): FcstdObject => {
      const b = simpleObj('PartDesign::Body', name, { Shape: { file: 'PartShape6.brp' } });
      b.properties.set('Group', {
        name: 'Group', type: 'App::PropertyLinkList', tagName: 'Property',
        children: [{
          name: 'LinkList', type: '', tagName: 'LinkList',
          children: members.map((m) => ({
            name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value: m },
          })),
          valueXml: '', valueText: '', attributes: { count: String(members.length) },
        }],
        valueXml: '', valueText: '', attributes: {},
      });
      return b;
    };
    const doc: FcstdDocument = {
      objects: [
        mkBody('Body', ['Pad', 'DatumPlane']),
        simpleObj('Sketcher::SketchObject', 'Sketch', {}),
        simpleObj('PartDesign::Pad', 'Pad', { Profile: { value: 'Sketch' }, Length: { value: '10' } }),
        simpleObj('PartDesign::Plane', 'DatumPlane', { Shape: { file: 'PartShape7.brp' } }),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const r = generateModel(
      doc,
      new Map([['Sketch', { level: 'L0' as const, loopCount: 1 }]]),
      new Map([['Sketch', square()]]),
      't',
      undefined,
      new Set(['Body', 'DatumPlane']), // both carry a .brp in the container
    );
    expect(r.calls.filter((c) => c.op === 'cad.import_brep'), 'no datum/container import').toEqual([]);
    // the Pad is the chain base; with the datum excluded there is nothing to
    // union it with
    expect(r.calls.filter((c) => c.op === 'cad.union' || c.op === 'cad.subtract')).toEqual([]);
    expect(r.objects.find((o) => o.name === 'DatumPlane')!.disposition).toBe('preserved-only');
    expect(r.objects.find((o) => o.name === 'Body')!.disposition).toBe('preserved-only');
  });

  // GOTCHA (H13 REVISED, Beds.FCStd 2026-09-26): the old rule skipped
  // `cad.place` for shape-asset objects (TO92 looked pre-placed). Beds'
  // root Sections save the .brp in the LOCAL frame — skipping place left
  // them at the origin (solids 10vs6, bbox z 2850 vs 450). The truth tool
  // applies the Placement exactly once for every object, so codegen must
  // ALWAYS re-emit `cad.place` for a non-identity Placement, shape asset
  // or not. Pinned here against regression.
  it('shape-asset object with non-identity Placement emits cad.place (H13 revised, Beds)', () => {
    const doc: FcstdDocument = {
      objects: [
        // pure-Shape carrier imported via cad.import_brep, carrying a placed
        // Placement (like Beds' root Sections: translation-only offset)
        simpleObj('Part::Feature', 'Cut001', { Shape: { file: 'Cut001.Shape.brp' } }),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const r = generateModel(
      doc,
      new Map(),
      NO_CONTOURS,
      't',
      // non-identity placement on the object — must surface as cad.place
      new Map([['Cut001', { p: [0, 0, 2.8] as [number, number, number], q: [0, 0, 0.7071067811865476, 0.7071067811865476] as [number, number, number, number] }]]),
      new Set(['Cut001']),
    );
    expect(r.calls.filter((c) => c.op === 'cad.import_brep').length).toBe(1);
    const places = r.calls.filter((c) => c.op === 'cad.place');
    expect(places.length, 'non-identity Placement must emit exactly one cad.place').toBe(1);
    expect(places[0]!.params.position).toEqual([0, 0, 2.8]);
  });

  // P1-C (2026-12-19, parity §8.7-E / §8.9 Chair): the current truth reads
  // `o.Shape` directly — FreeCAD has already baked Document Placement into the
  // stored shape. When a `.brp` header's embedded Locations equal the Document
  // Placement, the read shape IS the truth shape, so the M8.3 re-place must be
  // skipped for ROOTS too (the old root-only rule double-applied frames:
  // DFN-8 Clone z 0.0466→0.0932, Chair Sections +600/+1000). The retired C2
  // truth stacked `Placement ∘ brep_local`; HBS_assembly must be re-judged
  // under the current口径.
  it('embedded==placement shape-assets skip cad.place at root and child (P1-C)', () => {
    const doc: FcstdDocument = {
      objects: [
        simpleObj('Part::Feature', 'Cut001', { Shape: { file: 'PartShape1.brp' } }),
        withLinkList('Part::Compound', 'Compound', 'Links', ['Cut001']),
        simpleObj('Part::Feature', 'Cut002', { Shape: { file: 'PartShape3.brp' } }),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const identQ: [number, number, number, number] = [0, 0, 0, 1];
    const placements = new Map([
      // child: Cut001 +0.5; root: Cut002 +3; container: identity
      ['Cut001', { p: [0, 0, 0.5] as [number, number, number], q: identQ }],
      ['Cut002', { p: [0, 0, 3] as [number, number, number], q: identQ }],
      ['Compound', { p: [0, 0, 0] as [number, number, number], q: identQ }],
    ]);
    const shapeCarriers = new Set(['Cut001', 'Compound', 'Cut002']);
    // Both .brp headers embed a location EQUAL to their Document Placement
    // (brpEmbeddedLocation(PartShape1.brp)==(0,0,0.5), PartShape3.brp==(0,0,3)).
    const r = generateModel(
      doc,
      new Map(),
      NO_CONTOURS,
      't',
      placements,
      shapeCarriers,
      undefined,
      undefined,
      new Set(['Cut001', 'Cut002']),
    );
    expect(r.calls.filter((c) => c.op === 'cad.place'), 'no double place').toHaveLength(0);
    // Control: a NON-embedded root keeps its authoritative re-place.
    const r2 = generateModel(
      doc,
      new Map(),
      NO_CONTOURS,
      't',
      placements,
      shapeCarriers,
      undefined,
      undefined,
      new Set(['Cut001']), // Cut002 header does NOT match -> still placed
    );
    const places = r2.calls.filter((c) => c.op === 'cad.place');
    expect(places).toHaveLength(1);
    expect(places[0]!.source).toBe('Cut002');
    expect(places[0]!.params.position).toEqual([0, 0, 3]);
  });

  // GOTCHA (2026-09-25, A1 mirror E_OP_FAILED / A3 revolve REVOLVE_FAILED):
  // `cad.mirror(input, options)` and `cad.revolve(input, options)` take the
  // SOURCE SHAPE as a POSITIONAL argument. The translate branch must NOT set
  // `noPositionalArgs` — that flag is only valid for zero-positional-input ops
  // (e.g. cad.compound({ members })). Setting it made renderArgs drop
  // inputs[0], emitting `cad.mirror({ normal, at })` with no geometry →
  // E_OP_FAILED / REVOLVE_FAILED at run time. The source must stay positional.
  it('Part::Mirroring lowers to cad.mirror(<input>, { normal, at }) with the source as a positional arg', () => {
    const doc: FcstdDocument = {
      objects: [
        simpleObj('Part::Box', 'Box', {}),
        simpleObj('Part::Mirroring', 'Mir', {
          Source: { value: 'Box' },
          Base: { valueX: '0', valueY: '0', valueZ: '0' },
          Normal: { valueX: '1', valueY: '0', valueZ: '0' },
        }),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const r = generateModel(doc, new Map(), NO_CONTOURS, 't');
    const call = r.calls.find((c) => c.op === 'cad.mirror');
    expect(call, 'mirror must translate').toBeDefined();
    expect(call!.inputs[0], 'source shape must be a positional input').toBe('Box');
    expect(call!.noPositionalArgs, 'GOTCHA: source must NOT be suppressed by noPositionalArgs').toBeFalsy();
    expect(r.code).toContain('cad.mirror(Box, {');
  });

  it('Part::Revolution lowers to cad.revolve(<input>, { axis, axisPoint, angle }) with the source as a positional arg', () => {
    const doc: FcstdDocument = {
      objects: [
        simpleObj('Part::Box', 'Box', {}),
        simpleObj('Part::Revolution', 'Rev', {
          Source: { value: 'Box' },
          Axis: { valueX: '0', valueY: '0', valueZ: '1' },
          Angle: { value: '360' },
        }),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const r = generateModel(doc, new Map(), NO_CONTOURS, 't');
    const call = r.calls.find((c) => c.op === 'cad.revolve');
    expect(call, 'revolve must translate').toBeDefined();
    expect(call!.inputs[0], 'source shape must be a positional input').toBe('Box');
    expect(call!.noPositionalArgs, 'GOTCHA: source must NOT be suppressed by noPositionalArgs').toBeFalsy();
    // 2026-12-19（faijs 0.51.2）：angle 直发**弧度**（FC 度 × π/180），轴点参数名 axisPoint。
    expect(call!.params['angle']).toBeCloseTo(2 * Math.PI, 12);
    expect(call!.params['axisPoint']).toEqual([0, 0, 0]);
    expect(r.code).toContain('cad.revolve(Box, {');
  });

  // GOTCHA (B2, Beds.FCStd `Loft002`, 2026-09-26): `Sections` is an
  // App::PropertyLinkList, so it was absent from depsOf() — exactly the
  // ArchDetail `Links` defect one layer down. Without that ordering edge Kahn
  // placed the loft at its document position (FreeCAD sorts Document.xml by
  // object name, so `Loft002` precedes `Sketch262`), inputVar() found nothing
  // and the loft baked as `loft-section-baked-upstream:Sketch262` — reported as
  // an upstream gap when the sketch was in fact translated and solved.
  // `Loft002` is the only thing standing between Beds.FCStd and a product.
  it('orders Part::Loft after its Sections profiles even when declared first', () => {
    const doc: FcstdDocument = {
      objects: [
        withLinkList('Part::Loft', 'Loft002', 'Sections', ['Sketch262', 'Sketch263']),
        simpleObj('Sketcher::SketchObject', 'Sketch262', {}),
        simpleObj('Sketcher::SketchObject', 'Sketch263', {}),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const verdicts = new Map([
      ['Sketch262', { level: 'L0' as const, loopCount: 1 }],
      ['Sketch263', { level: 'L0' as const, loopCount: 1 }],
    ]);
    const contours = new Map([['Sketch262', square()], ['Sketch263', square()]]);
    const r = generateModel(doc, verdicts, contours, 't');
    expect(r.calls.map((c) => c.op)).toEqual(['cad.profile', 'cad.profile', 'cad.loft']);
    const loft = r.calls[2]!;
    expect(loft.source).toBe('Loft002');
    expect(r.objects.find((o) => o.name === 'Loft002')!.disposition).toBe('translated');
    // Sections are rendered as a positional array literal of the profile vars.
    expect(r.code).toContain(`cad.loft([${r.calls[0]!.out}, ${r.calls[1]!.out}]`);
  });

  // GOTCHA (B2, 2026-09-26): the Kahn loop DROPPED every object caught in a
  // dependency cycle — they never reached the translator and kept the
  // container's initial `feature-translation-pending` disposition, so the
  // ledger blamed translation for an ordering deadlock. Worse, any new
  // dependency edge added to depsOf() (see the Sections/Links GOTCHAs) could
  // silently make objects vanish. Cycles must break into iteration order so
  // each object degrades to its own honest bake reason instead.
  it('breaks dependency cycles instead of dropping the objects from the ledger', () => {
    const doc: FcstdDocument = {
      objects: [
        simpleObj('Part::Cut', 'Cut1', { Base: { value: 'Cut2' } }),
        simpleObj('Part::Cut', 'Cut2', { Base: { value: 'Cut1' } }),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const r = generateModel(doc, new Map(), NO_CONTOURS, 't');
    // Both objects must be accounted for (a dropped object would be missing).
    expect(r.objects.map((o) => o.name).sort()).toEqual(['Cut1', 'Cut2']);
    // Neither can resolve its base in a cycle → each bakes with its own reason.
    for (const o of r.objects) {
      expect(o.disposition).toBe('baked');
      expect(o.reason).toBe('cut-missing-dependency');
    }
  });

  // P1.3 GOTCHA (Winch-Model1-Cable-Guide, 2026-09-28): Body-less PartDesign
  // files serialize "implied by feature order" as an EMPTY BaseFeature link
  // (`<Link value=""/>`). propLink → undefined → BODY_CHAIN_BASE marker; with
  // no Body container there was never a chain head, so the H7 guard baked
  // EVERY loose Pocket (7/7 in winch). A translated loose feature must become
  // the implicit chain head for the next one (document order = FreeCAD's
  // implied ordering); only a marker BEFORE any loose feature is headless.
  it('chains Body-less PartDesign features via the implicit loose-chain head instead of baking them', () => {
    const doc: FcstdDocument = {
      objects: [
        simpleObj('Sketcher::SketchObject', 'Sketch', {}),
        simpleObj('PartDesign::Pad', 'Pad', { Profile: { value: 'Sketch' } }),
        simpleObj('Sketcher::SketchObject', 'Sketch001', {}),
        // empty BaseFeature link value = implied base (FreeCAD 0.20+)
        simpleObj('PartDesign::Pocket', 'Pocket', { Profile: { value: 'Sketch001' } }),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const square = () => [{
      closed: true,
      segments: [
        { kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },
        { kind: 'line', x1: 10, y1: 0, x2: 10, y2: 10 },
        { kind: 'line', x1: 10, y1: 10, x2: 0, y2: 10 },
        { kind: 'line', x1: 0, y1: 10, x2: 0, y2: 0 },
      ],
    }] as never;
    const contours = new Map([['Sketch', square()], ['Sketch001', square()]]);
    const geoms = [{ kind: 'line' as const, x1: 0, y1: 0, x2: 40, y2: 0 }];
    const inputs = new Map([['Sketch', { geoms, constraints: [] }], ['Sketch001', { geoms, constraints: [] }]]);
    const r = generateModel(doc, new Map(), contours, 't', undefined, undefined, undefined, undefined, undefined, inputs);
    const pad = r.objects.find((o) => o.name === 'Pad');
    const pocket = r.objects.find((o) => o.name === 'Pocket');
    expect(pad).toMatchObject({ disposition: 'translated' });
    // the Pocket resolved its base from the implicit chain head — no bake
    expect(pocket).toMatchObject({ disposition: 'translated' });
    expect(r.calls.some((c) => c.op === 'cad.subtract' && c.inputs.length === 2)).toBe(true);
    // the generated code must not leak the marker as an identifier
    expect(r.code).not.toContain('::body-chain-base::');
  });

  // P1.4 (fixtures/library 035, 2026-12-22): Body-less PartDesign 文档里，
  // FCStd 的**显式** BaseFeature 才是权威基面。035 的 Pocket.BaseFeature=Pad，
  // 而 P1.3 的「文档顺序链头」启发式取到的是最后一个松散特征 Pad001——旧口径
  // 因此发射 subtract(Pad001, cut)，静默丢掉 Pad−Pocket_cut 那一块实体（真值
  // 17 solids / 122.8386 mm³ vs 候选 16 / 82.29）；消融实测 subtract(Pad, cut)
  // 才逐位吻合（MATCH worst 3.48e-9）。Body 内不受影响：折叠已先按 N-7.1 把
  // BODY_CHAIN_BASE 重定向到累积链头。
  it('uses an explicit BaseFeature over the document-order chain head for a Body-less Pocket (035)', () => {
    const doc: FcstdDocument = {
      objects: [
        simpleObj('Sketcher::SketchObject', 'Sketch', {}),
        simpleObj('PartDesign::Pad', 'Pad', { Profile: { value: 'Sketch' }, Length: { value: '2.2' } }),
        simpleObj('Sketcher::SketchObject', 'Sketch001', {}),
        simpleObj('PartDesign::Pad', 'Pad001', { Profile: { value: 'Sketch001' }, Length: { value: '0.1' } }),
        simpleObj('Sketcher::SketchObject', 'Sketch002', {}),
        simpleObj('PartDesign::Pocket', 'Pocket', {
          Profile: { value: 'Sketch002' },
          BaseFeature: { value: 'Pad' }, // 显式指向 Pad，而非最后一个松散特征 Pad001
          Length: { value: '0.05' },
        }),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const verdicts = new Map([
      ['Sketch', { level: 'L0' as const, loopCount: 1 }],
      ['Sketch001', { level: 'L0' as const, loopCount: 1 }],
      ['Sketch002', { level: 'L0' as const, loopCount: 1 }],
    ]);
    const contours = new Map([
      ['Sketch', square()],
      ['Sketch001', square()],
      ['Sketch002', square()],
    ]);
    const r = generateModel(doc, verdicts, contours, 't');
    const padVar = r.objects.find((o) => o.name === 'Pad')!.variable!;
    const pad001Var = r.objects.find((o) => o.name === 'Pad001')!.variable!;
    expect(padVar).not.toBe(pad001Var);
    const pocket = r.objects.find((o) => o.name === 'Pocket');
    expect(pocket).toMatchObject({ disposition: 'translated' });
    const sub = r.calls.find((c) => c.op === 'cad.subtract');
    expect(sub).toBeDefined();
    expect(sub!.inputs[0]).toBe(padVar);
    expect(r.code).not.toContain('::body-chain-base::');
  });

  // P1.4b（fixtures/library 035 本体）：0.16 老文档的 PartDesign::Pocket **没有**
  // BaseFeature 属性；基面由轮廓草图的 Support 决定——Sketch002 附着在 Pad.Face10
  // 上，真值 Pocket.Shape=Pad−cut。旧口径只按文档顺序取链头 Pad001（中间隔着
  // 独立特征），少一块实体。Support 是 LinkSub，propLink 读不到，必须走
  // propLinkSub（与 padSupportFusion 同口径）。
  it('uses the profile sketch Support as the base for a Body-less Pocket without BaseFeature (035)', () => {
    const doc: FcstdDocument = {
      objects: [
        simpleObj('Sketcher::SketchObject', 'Sketch', {}),
        simpleObj('PartDesign::Pad', 'Pad', { Profile: { value: 'Sketch' }, Length: { value: '2.2' } }),
        simpleObj('Sketcher::SketchObject', 'Sketch001', {}),
        simpleObj('PartDesign::Pad', 'Pad001', { Profile: { value: 'Sketch001' }, Length: { value: '0.1' } }),
        withLinkSub(simpleObj('Sketcher::SketchObject', 'Sketch002', {}), 'Support', 'Pad', ['Face10']),
        simpleObj('PartDesign::Pocket', 'Pocket', { Profile: { value: 'Sketch002' }, Length: { value: '0.05' } }),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const verdicts = new Map([
      ['Sketch', { level: 'L0' as const, loopCount: 1 }],
      ['Sketch001', { level: 'L0' as const, loopCount: 1 }],
      ['Sketch002', { level: 'L0' as const, loopCount: 1 }],
    ]);
    const contours = new Map([
      ['Sketch', square()],
      ['Sketch001', square()],
      ['Sketch002', square()],
    ]);
    const r = generateModel(doc, verdicts, contours, 't');
    const padVar = r.objects.find((o) => o.name === 'Pad')!.variable!;
    const pad001Var = r.objects.find((o) => o.name === 'Pad001')!.variable!;
    expect(padVar).not.toBe(pad001Var);
    expect(r.objects.find((o) => o.name === 'Pocket')).toMatchObject({ disposition: 'translated' });
    const sub = r.calls.find((c) => c.op === 'cad.subtract');
    expect(sub).toBeDefined();
    expect(sub!.inputs[0]).toBe(padVar);
  });

  // 071 (2026-12-22, fixtures/library)：纯容器（App::Part）文档里 truth 的
  // pick_roots **不看容器**——空 BaseFeature 的 Pocket 不引用 Pad，两者都是
  // truth roots；而参数化链把 Pad 当基体消费掉。旧门「有 TRUTH 容器 ⇒ 不
  // revive」让候选只剩 Pocket（实测 solids 4 vs 5、体积 -327.14）。纯容器
  // 文档必须照常 revive。
  it('revives unconsumed loose roots in a pure-container document (071)', () => {
    const doc: FcstdDocument = {
      objects: [
        simpleObj('App::Part', 'Part', {}),
        simpleObj('Sketcher::SketchObject', 'Sketch', {}),
        simpleObj('PartDesign::Pad', 'Pad', {
          Profile: { value: 'Sketch' },
          Shape: { file: 'Pad.Shape.brp' },
        }),
        simpleObj('Sketcher::SketchObject', 'Sketch001', {}),
        simpleObj('PartDesign::Pocket', 'Pocket', {
          Profile: { value: 'Sketch001' },
          BaseFeature: { value: '' }, // 空链 ≠ 引用 Pad
          Length: { value: '5' },
          Shape: { file: 'Pocket.Shape.brp' },
        }),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const square = () => [{
      closed: true,
      segments: [
        { kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },
        { kind: 'line', x1: 10, y1: 0, x2: 10, y2: 10 },
        { kind: 'line', x1: 10, y1: 10, x2: 0, y2: 10 },
        { kind: 'line', x1: 0, y1: 10, x2: 0, y2: 0 },
      ],
    }] as never;
    const contours = new Map([['Sketch', square()], ['Sketch001', square()]]);
    const geoms = [{ kind: 'line' as const, x1: 0, y1: 0, x2: 40, y2: 0 }];
    const inputs = new Map([['Sketch', { geoms, constraints: [] }], ['Sketch001', { geoms, constraints: [] }]]);
    const r = generateModel(doc, new Map(), contours, 't', undefined, undefined, undefined, undefined, undefined, inputs);
    // 终端 compound 同时含 Pad 与 Pocket（truth 两根都在，drop 被容器关掉）
    const padVar = r.objects.find((o) => o.name === 'Pad')!.variable!;
    const pocketVar = r.objects.find((o) => o.name === 'Pocket')!.variable!;
    const assembly = r.code.split('\n').find((l) => l.includes('cad.compound'));
    expect(assembly).toBeDefined();
    expect(assembly!).toContain(padVar);
    expect(assembly!).toContain(pocketVar);
    // 容器存在 ⇒ 不得发 dropSubsumed（truth 此时不跑 PD drop）
    expect(assembly!).not.toContain('dropSubsumed');
  });
});

/**
 * A1 follow-up (2026-09-29) — a Draft drawing emits ONE shape per KIND.
 *
 * Closed contours are profiles (`cad.sketchOnPlane` → `makeFace`, what
 * `cad.extrude` consumes); open contours are paths (a `cad.sweep` spine), and
 * OCCT refuses to build a face from an open wire —
 * `CONSTRUCTION_FAILED: makeFace: construction failed`, measured on Chair's two
 * `Shape2DView` projections (17 open contours each). They therefore travel as
 * `as:'wire'`, and a drawing that carries both kinds is compounded.
 */
describe('A1 Draft emission — closed contours are faces, open contours are wires', () => {
  /** A Draft 2D object with a frozen Shape member (the A1 target class). */
  function draftDoc(): FcstdDocument {
    return {
      objects: [simpleObj('Part::Part2DObjectPython', 'Clone2D', { Shape: { file: 'Clone2D.Shape.brp' } })],
      typeIndex: new Map(),
      meta: new Map(),
    };
  }

  /** Square loop (closed). */
  function square(x: number, y: number, s: number) {
    return {
      closed: true,
      segments: [
        { kind: 'line' as const, x1: x, y1: y, x2: x + s, y2: y },
        { kind: 'line' as const, x1: x + s, y1: y, x2: x + s, y2: y + s },
        { kind: 'line' as const, x1: x + s, y1: y + s, x2: x, y2: y + s },
        { kind: 'line' as const, x1: x, y1: y + s, x2: x, y2: y },
      ],
    };
  }

  /** Open two-segment path (a sweep spine, as Kitchen_cabinet_base stores it). */
  function path(x: number, y: number) {
    return {
      closed: false,
      segments: [
        { kind: 'line' as const, x1: x, y1: y, x2: x + 10, y2: y },
        { kind: 'line' as const, x1: x + 10, y1: y, x2: x + 10, y2: y + 20 },
      ],
    };
  }

  function gen(contours: unknown[]) {
    return generateModel(
      draftDoc(), new Map(), NO_CONTOURS, 't',
      undefined, undefined, undefined, undefined, undefined, undefined,
      new Map([['Clone2D', { contours }]]) as never,
    );
  }

  it('a uniformly closed drawing is ONE face call (unchanged path, nesting intact)', () => {
    const r = gen([square(0, 0, 10), square(20, 0, 5)]);
    const sk = r.calls.filter((c) => c.op === 'cad.sketchOnPlane');
    expect(sk).toHaveLength(1);
    // No `as` → the op defaults to 'face'.
    expect(sk[0]!.params!.as).toBeUndefined();
    // A single part IS the object — no intermediate variable, no compound.
    expect(sk[0]!.out).toBe('Clone2D');
    expect(r.calls.some((c) => c.op === 'cad.compound')).toBe(false);
    expect(r.code).not.toContain('as: "wire"');
    expect(r.objects.find((o) => o.name === 'Clone2D')!.reason).toBe('draft-draw(2 closed, 0 open)');
  });

  it('a uniformly open drawing is ONE wire call (the object IS the spine)', () => {
    const r = gen([path(0, 0)]);
    const sk = r.calls.filter((c) => c.op === 'cad.sketchOnPlane');
    expect(sk).toHaveLength(1);
    expect(sk[0]!.params!.as).toBe('wire');
    expect(sk[0]!.out).toBe('Clone2D');
    expect(r.calls.some((c) => c.op === 'cad.compound')).toBe(false);
    expect(r.code).toContain('as: "wire"');
  });

  it('a mixed drawing compounds the face group with one wire per open contour', () => {
    const r = gen([square(0, 0, 10), path(0, 0), path(50, 0)]);
    const sk = r.calls.filter((c) => c.op === 'cad.sketchOnPlane');
    expect(sk).toHaveLength(3);
    // GOTCHA: the closed contours stay in ONE call. Splitting them per contour
    // would make every hole a filled face (hole/island nesting lives inside the
    // single call's `organiseBlueprints` pass).
    expect(sk[0]!.params!.as).toBeUndefined();
    expect(sk[1]!.params!.as).toBe('wire');
    expect(sk[2]!.params!.as).toBe('wire');
    const comp = r.calls.find((c) => c.op === 'cad.compound');
    expect(comp).toBeDefined();
    expect(comp!.out).toBe('Clone2D');
    // GOTCHA: members travel as LEXICAL VAR NAMES in `params.members`, and the
    // `inputs` registration is what keeps them consumed — without it `lower()`
    // sweeps the part variables into the root aggregate a second time.
    expect(comp!.params!.members).toEqual(sk.map((c) => c.out));
    expect(comp!.inputs).toEqual(sk.map((c) => c.out));
    expect(comp!.noPositionalArgs).toBe(true);
    expect(r.code).toContain('cad.compound({ members: [');
    // The parts are consumed, so the object stays the only root: no `assembly`.
    expect(r.code).not.toContain('let assembly');
  });

  it('every Draft emission keeps the object Placement as the lift frame', () => {
    const r = generateModel(
      draftDoc(), new Map(), NO_CONTOURS, 't',
      new Map([['Clone2D', { p: [0, 0, 5] as [number, number, number], q: [0, 0, 0, 1] as [number, number, number, number] }]]),
      undefined, undefined, undefined, undefined, undefined,
      new Map([['Clone2D', { contours: [square(0, 0, 10), path(0, 0)] }]]) as never,
    );
    for (const c of r.calls.filter((c) => c.op === 'cad.sketchOnPlane')) {
      expect(c.params!.plane).toEqual({ origin: [0, 0, 5], normal: [0, 0, 1], xAxis: [1, 0, 0] });
    }
  });

  // I-group (2026-10-03, cable-chain-link-25_5x16x12_5mm): a profile op is
  // declared with `inputs: []` and reaches its consumer through `params`, so
  // `lower()`'s "nobody consumes it" test swept it into the terminal
  // `cad.compound`. Real file shipped 5 sketches among 16 members; solids 12 vs
  // truth 11, volume 21506 vs 58157 (37%), com off 1.90.
  //
  // The trigger is a LOOSE profile: a sketch whose consuming feature is NOT
  // translated (in the real file the pockets fall back to `cad.import_brep`
  // of a frozen shape, leaving the sketch referenced by nothing). A fixture
  // whose sketch IS consumed proves nothing — verified by mutation: reverting
  // the filter kept that variant green.
  it('excludes a LOOSE cad.createSketch from the terminal compound', () => {
    const doc: FcstdDocument = {
      objects: [
        // The sketch's only would-be consumer is an unsupported feature type,
        // so it is translated but never consumed.
        simpleObj('Sketcher::SketchObject', 'Sketch', {}),
        simpleObj('Part::Feature', 'Blob', {}),
        // Two solids so `roots.length > 1` and a compound is emitted at all.
        simpleObj('Part::Box', 'Box', {}),
        simpleObj('Part::Cylinder', 'Cyl', {}),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const geoms = [
      { kind: 'line' as const, x1: 0, y1: 0, x2: 10, y2: 0 },
      { kind: 'line' as const, x1: 10, y1: 0, x2: 10, y2: 10 },
      { kind: 'line' as const, x1: 10, y1: 10, x2: 0, y2: 10 },
      { kind: 'line' as const, x1: 0, y1: 10, x2: 0, y2: 0 },
    ];
    const r = generateModel(
      doc, new Map(), NO_CONTOURS, 't',
      undefined, undefined, undefined, undefined, undefined,
      new Map([['Sketch', { geoms, constraints: [] }]]),
    );
    expect(r.code, 'fixture must actually emit a profile').toContain('cad.createSketch');
    const compound = r.code.match(/cad\.compound\(\{ members: \[([^\]]*)\]/);
    expect(compound, `no terminal compound in:\n${r.code}`).not.toBeNull();
    const members = compound![1]!.split(',').map((s) => s.trim());
    expect(members).not.toContain('Sketch');
    // the solids are still all there — the filter removes profiles ONLY
    expect(members).toEqual(expect.arrayContaining(['Box', 'Cyl']));
  });

  it('still emits a single-member compound when a profile is the ONLY root (no phantom member)', () => {
    // A lone profile must not leave `roots.length === 0` behind: with the
    // profile filtered out, no compound is emitted at all (the profile has no
    // solid of its own), rather than a `members: [Sketch]` compound.
    const doc: FcstdDocument = {
      objects: [simpleObj('Sketcher::SketchObject', 'Sketch', {})],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const geoms = [
      { kind: 'line' as const, x1: 0, y1: 0, x2: 10, y2: 0 },
      { kind: 'line' as const, x1: 10, y1: 0, x2: 10, y2: 10 },
    ];
    const r = generateModel(
      doc, new Map(), NO_CONTOURS, 't',
      undefined, undefined, undefined, undefined, undefined,
      new Map([['Sketch', { geoms, constraints: [] }]]),
    );
    expect(r.code).toContain('cad.createSketch');
    expect(r.code).not.toContain('cad.compound');
  });

  // G-group（2026-12-22，fixtures/library 050）：FreeCAD 组 Shape 只累加实体/面
  // 成员的几何——草图成员的 Shape 是线框（Area=0；实测 050 Grupo011.Shape.area
  // 恰等于三个实体子件面积之和）。faijs 的 `cad.createSketch` 返回的却是面，
  // 直接混进 cad.compound 就多出真值没有的面：050 的 Sketch026 环面 35000 mm² 经
  // Grupo011 泄漏进 assembly（面积 +34791.6、worst 0.169 → MISMATCH）。
  // N4（2026-12-28，library/038）：不能整组剔除草图成员，否则丢组 Shape 里
  // 草图线框贡献的 edges/vertices 与 bbox；混合组改发射 `Sketch__edges` 线框
  // 变量并用它参与 compound（无面面积、保留精确边线）。
  it('G-group: mixed group compounds sketch edge-wire member (not face), keeps sketch-only group', () => {
    function groupOf(members: string[]): FcstdObject {
      const g = simpleObj('App::DocumentObjectGroup', 'Grupo');
      g.properties.set('Group', {
        name: 'Group', type: '', tagName: 'Property',
        children: members.map((m) => ({
          name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value: m },
        })),
        valueXml: '', valueText: '', attributes: {},
      } as never);
      return g;
    }
    const geoms = [
      { kind: 'line' as const, x1: 0, y1: 0, x2: 10, y2: 0 },
      { kind: 'line' as const, x1: 10, y1: 0, x2: 10, y2: 10 },
      { kind: 'line' as const, x1: 10, y1: 10, x2: 0, y2: 10 },
      { kind: 'line' as const, x1: 0, y1: 10, x2: 0, y2: 0 },
    ];
    const doc: FcstdDocument = {
      objects: [
        groupOf(['Sketch', 'Box', 'Cyl']),
        simpleObj('Sketcher::SketchObject', 'Sketch', {}),
        simpleObj('Part::Box', 'Box'),
        simpleObj('Part::Cylinder', 'Cyl'),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const r = generateModel(
      doc, new Map(), NO_CONTOURS, 't',
      undefined, undefined, undefined, undefined, undefined,
      new Map([['Sketch', { geoms, constraints: [] }]]),
    );
    const grp = r.calls.find((c) => c.op === 'cad.compound' && c.source === 'Grupo');
    expect(grp, `group compound missing in:\n${r.code}`).toBeDefined();
    expect(grp!.params!.members).toEqual(['Sketch__edges', 'Box', 'Cyl']);
    expect(r.code).toContain('Sketch__edges');
    // 草图仍被 Group 链接消费（不另作 root 折进 assembly）
    expect(grp!.docConsumes).toEqual(['Sketch', 'Box', 'Cyl']);
    expect(r.code).not.toMatch(/cad\.compound\(\{ members: \[[^\]]*Sketch[,\]]/);

    // 整组都是草图时保留草图边线（2D/草图产品通道）
    const doc2: FcstdDocument = {
      objects: [groupOf(['Sketch']), simpleObj('Sketcher::SketchObject', 'Sketch', {})],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const r2 = generateModel(
      doc2, new Map(), NO_CONTOURS, 't',
      undefined, undefined, undefined, undefined, undefined,
      new Map([['Sketch', { geoms, constraints: [] }]]),
    );
    const grp2 = r2.calls.find((c) => c.op === 'cad.compound' && c.source === 'Grupo');
    expect(grp2).toBeDefined();
    expect(grp2!.params!.members).toEqual(['Sketch__edges']);
  });

  // keys（2026-12-22）：FreeCAD 1.1 的 DocumentObjectGroup 只有存在可见成员时
  // 才有运行时 Shape（且 Shape = 可见成员 compound）；全隐藏组不做根也不消费
  // 成员，半隐藏组只把可见成员折进 compound，但仍消费全部 Group 成员。
  it('G-group: honors Visibility — all-hidden group emits nothing and consumes nothing; mixed group compounds visible only', () => {
    function groupOf(members: string[]): FcstdObject {
      const g = simpleObj('App::DocumentObjectGroup', 'Grupo');
      g.properties.set('Group', {
        name: 'Group', type: '', tagName: 'Property',
        children: members.map((m) => ({
          name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value: m },
        })),
        valueXml: '', valueText: '', attributes: {},
      } as never);
      return g;
    }
    function withVisibility(o: FcstdObject, visible: boolean): FcstdObject {
      o.properties.set('Visibility', {
        name: 'Visibility', type: '', tagName: 'Property',
        children: [{ name: 'Bool', type: '', tagName: 'Bool', children: [], valueXml: '', valueText: '', attributes: { value: String(visible) } }],
        valueXml: '', valueText: '', attributes: {},
      } as never);
      return o;
    }
    const hiddenDoc: FcstdDocument = {
      objects: [
        groupOf(['Box', 'Cyl']),
        withVisibility(simpleObj('Part::Box', 'Box'), false),
        withVisibility(simpleObj('Part::Cylinder', 'Cyl'), false),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const rh = generateModel(hiddenDoc, new Map(), NO_CONTOURS, 't');
    expect(rh.calls.find((c) => c.op === 'cad.compound' && c.source === 'Grupo')).toBeUndefined();
    const hMembers = rh.code.match(/cad\.compound\(\{ members: \[([^\]]*)\]/)![1]!.split(',').map((s) => s.trim());
    expect(hMembers).toEqual(expect.arrayContaining(['Box', 'Cyl']));

    const mixedDoc: FcstdDocument = {
      objects: [
        groupOf(['Box', 'Cyl']),
        withVisibility(simpleObj('Part::Box', 'Box'), true),
        withVisibility(simpleObj('Part::Cylinder', 'Cyl'), false),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const rm = generateModel(mixedDoc, new Map(), NO_CONTOURS, 't');
    const grp = rm.calls.find((c) => c.op === 'cad.compound' && c.source === 'Grupo');
    expect(grp).toBeDefined();
    expect(grp!.params!.members).toEqual(['Box']);
    expect(grp!.docConsumes).toEqual(['Box', 'Cyl']);
  });

  // 059（2026-12-27）：组内成员若 Shape 资产是零拓扑空 compound（emptyShapeAssets，
  // 转换侧 preserved-only `empty-shape-asset`），FreeCAD 运行期它不贡献几何、也
  // 不进组 Shape；但它没有变量，旧实现仅看 brokenShapeAssets，把它留在
  // effectiveMembers 后 `allResolved=false` 使整组永久 unresolved（059 的
  // Grupo001→FcString001 静默消失）。组应按可发射成员照常 compound。
  it('G-group: an empty-topology member asset does not block the group compound', () => {
    const g = simpleObj('App::DocumentObjectGroup', 'Grupo');
    g.properties.set('Group', {
      name: 'Group', type: '', tagName: 'Property',
      children: ['Box', 'Empty'].map((m) => ({
        name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value: m },
      })),
      valueXml: '', valueText: '', attributes: {},
    } as never);
    const empty = simpleObj('Part::FeaturePython', 'Empty');
    empty.properties.set('Shape', {
      name: 'Shape', type: '', tagName: 'Property',
      children: [{ name: 'Part', type: '', tagName: 'Part', children: [], valueXml: '', valueText: '', attributes: { file: 'PartShape45' } }],
      valueXml: '', valueText: '', attributes: {},
    } as never);
    const doc: FcstdDocument = {
      objects: [g, simpleObj('Part::Box', 'Box'), empty],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const r = generateModel(
      doc, new Map(), NO_CONTOURS, 't',
      ...new Array(14).fill(undefined),
      new Set(['Empty']),
    );
    const grp = r.calls.find((c) => c.op === 'cad.compound' && c.source === 'Grupo');
    expect(grp, `group compound missing in:\n${r.code}`).toBeDefined();
    expect(grp!.params!.members).toEqual(['Box']);
  });
});

// G3-1 (2026-10-06, Yellow_gearmotor_L): a PartDesign fillet/chamfer selects
// edges on the CUMULATIVE Body shape (frozen Pad003 .brp: 30 edges; the
// per-step rebuild: 6; replayed-chain fingerprint overlap 30/30 — probe
// scripts, fcstd-port). The codegen must retarget both the fillet's input
// and the retargetable selection chains at the chain accumulator, or the run dies with
// `edge ordinal 16 out of range [1, 6]`.
describe('G3-1: retargetable fillet/chamfer topology refs anchor at the chain accumulator', () => {
  function bodyWith(members: string[]): FcstdObject {
    const body = simpleObj('PartDesign::Body', 'Body');
    body.properties.set('Group', {
      name: 'Group', type: 'App::PropertyLinkList', tagName: 'Property',
      children: [{
        name: 'LinkList', type: '', tagName: 'LinkList',
        children: members.map((m) => ({
          name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value: m },
        })),
        valueXml: '', valueText: '', attributes: { count: String(members.length) },
      }],
      valueXml: '', valueText: '', attributes: {},
    });
    return body;
  }

  it('retargets selection-chain bases and the fillet input at the chain head', () => {
    const doc: FcstdDocument = {
      objects: [
        bodyWith(['Pad001', 'Pad003', 'Fillet']),
        simpleObj('Sketcher::SketchObject', 'Sketch001', {}),
        simpleObj('PartDesign::Pad', 'Pad001', { Profile: { value: 'Sketch001' }, Length: { value: '5' } }),
        simpleObj('Sketcher::SketchObject', 'Sketch003', {}),
        simpleObj('PartDesign::Pad', 'Pad003', { Profile: { value: 'Sketch003' }, BaseFeature: { value: 'Pad001' }, Length: { value: '2' } }),
        withLinkSub(simpleObj('PartDesign::Fillet', 'Fillet', { Radius: { value: '1.5' } }), 'Base', 'Pad003', ['Edge16', 'Edge4']),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const verdicts = new Map([
      ['Sketch001', { level: 'L0' as const, loopCount: 1 }],
      ['Sketch003', { level: 'L0' as const, loopCount: 1 }],
    ]);
    const contours = new Map([
      ['Sketch001', square()],
      ['Sketch003', square()],
    ]);
    const r = generateModel(doc, verdicts, contours, 't');
    // the fillet input AND both edgeRef bases must name the chain head var
    // (Body__chain = Pad001 + Pad003 fused), never the 6-edge per-step Pad003.
    // 聚合层 DCE（2026-12-23）后这些语句在 Body 模块里，跨文件检查。
    const all = r.files.map((f) => f.code).join('\n');
    expect(all).toMatch(/cad\.edges\(Body__chain\)\.nth\(15, \{ kernel: 'occt' \}\)/);
    expect(all).toMatch(/cad\.edges\(Body__chain\)\.nth\(3, \{ kernel: 'occt' \}\)/);
    expect(all).toMatch(/cad\.fillet\(Body__chain,/);
    expect(all).not.toMatch(/cad\.edges\(Pad003\)/);
  });
});

// ------------------------------------------------------------------ P0-4
// Truth-root revival (container-less documents) must not re-apply a frame the
// emitted build already carries. A3 lifts an attached sketch's frame into its
// explicit `plane:` block (`frameCarriers`), so the sketch var — and every
// call fed by it — lands in world coordinates; the feature's own Document
// Placement is that SAME attachment frame, so the revival `cad.place` applies
// it a second time. Measured on Winch-Model1-Roll-Vertical (Sketch001 plane
// origin z=10 + revive place z=10 -> bbox z [0,154] vs truth [0,82]) and
// Tapon/Caisson (the revolved solid already stands in the sketch's Rx(90deg)
// plane). M8.3 has the matching guard for the feature level
// (`sketchCarriesFrame`); this locks the revival boundary.
describe('P0-4: revival does not double-apply a baked sketch plane frame', () => {
  const RX90 = {
    name: 'Placement', type: 'App::PropertyPlacement', tagName: 'Property',
    children: [{
      name: 'PropertyPlacement', type: '', tagName: 'PropertyPlacement',
      children: [], valueXml: '', valueText: '',
      attributes: { Px: '0', Py: '0', Pz: '0', Q0: '0.7071067811865476', Q1: '0', Q2: '0', Q3: '0.7071067811865476' },
    }],
    valueXml: '', valueText: '', attributes: {},
  } as never;
  const RX90_PLACEMENT = { p: [0, 0, 0] as [number, number, number], q: [0.7071067811865476, 0, 0, 0.7071067811865476] as [number, number, number, number] };

  // `frameOnSketch` decides whether the SKETCH carries its frame (A3 plane).
  // The root feature's own Document Placement is ALWAYS Rx(90deg) so the
  // revival boundary has a non-identity Placement to apply in both variants.
  function revivalDoc(frameOnSketch: boolean): FcstdDocument {
    const sketch = simpleObj('Sketcher::SketchObject', 'Sketch', { Shape: { file: 'Sketch.Shape.brp' } });
    const rev = simpleObj('Part::Revolution', 'Revolve', {
      Source: { value: 'Sketch' }, Angle: { value: '360' },
      Axis: { valueX: '0', valueY: '0', valueZ: '1' },
      Shape: { file: 'Revolve.Shape.brp' },
    });
    rev.properties.set('Placement', RX90);
    if (frameOnSketch) sketch.properties.set('Placement', RX90);
    return { objects: [sketch, rev], typeIndex: new Map(), meta: new Map() };
  }

  function generate(frameOnSketch: boolean) {
    const inputs = new Map([['Sketch', {
      geoms: [
        { kind: 'line' as const, x1: 0, y1: 0, x2: 10, y2: 0 },
        { kind: 'line' as const, x1: 10, y1: 0, x2: 10, y2: 10 },
      ],
      constraints: [],
    }]]);
    const placements = frameOnSketch ? new Map([['Sketch', RX90_PLACEMENT]]) : undefined;
    return generateModel(
      revivalDoc(frameOnSketch), new Map(), NO_CONTOURS, 't',
      placements, undefined, undefined, undefined, undefined, inputs,
    );
  }

  it('emits the plane frame and NO revival place for the root built on it', () => {
    const r = generate(true);
    // the sketch frame rides inside cad.createSketch...
    expect(r.code, 'fixture must emit a plane frame').toContain('"origin"');
    expect(r.code).toContain('"normal"');
    // ...so neither the sketch nor the revolved root may be placed again.
    expect(r.code, `unexpected cad.place:\n${r.code}`).not.toMatch(/cad\.place\(/);
    expect(r.code).not.toContain('__fp');
  });

  it('control: without the baked frame the revival place IS still emitted', () => {
    // Proves the fixture reaches the revival boundary at all — reverting the
    // suppression keeps this variant green (mutation-verified).
    const r = generate(false);
    expect(r.code).toContain('let Revolve__fp = cad.place(Revolve, { rotation: [0.7071067811865476,0,0,0.7071067811865476], position: [0,0,0] });');
  });

  // 048/049（2026-12-23，fixtures/library HVAC 两件）：嵌套容器组。FreeCAD 的
  // DocumentObjectGroup 运行时 Shape = 可见成员的 compound，父组成员里可以再
  // 是子组；而容器型对象在 XML 里没有 Shape 属性。旧实现两处缺陷叠加：
  //   ① 载体判据只认 has('Shape')，子组被剔除后整组退回 visibleNames，被同组
  //      的 Spreadsheet/标注（对组 Shape 零贡献）阻塞 ⇒ 父组永不发射；
  //   ② 组结果条目用 results.push 追加，主循环遗留的同名 preserved-only 条目
  //      让 results.find 恒命中旧值 ⇒ 子组永久 unresolved。
  // 整条父链因此静默消失，lower() 的 docConsumed 根过滤再把叶子组摘掉，候选
  // 只剩末条语句（048 候选 2 solids vs 真值 16）。
  it('nested container group: emits inner and outer compounds (carrier + in-place result)', () => {
    const groupOf = (name: string, members: string[]): FcstdObject => {
      const g = simpleObj('App::DocumentObjectGroup', name);
      g.properties.set('Group', {
        name: 'Group', type: '', tagName: 'Property',
        children: members.map((m) => ({
          name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value: m },
        })),
        valueXml: '', valueText: '', attributes: {},
      } as never);
      return g;
    };
    const doc: FcstdDocument = {
      objects: [
        groupOf('GrupoA', ['Box', 'Cyl']),
        groupOf('GrupoB', ['GrupoA', 'Sheet']),
        simpleObj('Part::Box', 'Box'),
        simpleObj('Part::Cylinder', 'Cyl'),
        simpleObj('Spreadsheet::Sheet', 'Sheet'),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const r = generateModel(doc, new Map(), NO_CONTOURS, 't');
    expect(r.code, `inner group missing in:\n${r.code}`).toContain(
      'let GrupoA = cad.compound({ members: [cad.clone(Box), cad.clone(Cyl)] });',
    );
    // Sheet 对组 Shape 零贡献，不能阻塞父组发射（同 050 的标注成员处理）。
    expect(r.code, `outer group missing in:\n${r.code}`).toContain(
      'let GrupoB = cad.compound({ members: [cad.clone(GrupoA)] });',
    );
  });

  it('gateWitnessTargets exposes the cumulative Body chain head, not the feature-local call var', () => {
    // P2 internal-base FaceN witness probe: FreeCAD feature shapes are
    // cumulative (`Pad001.Shape` = Body up to Pad001). The probe alias must
    // bind to the folded chain head (`Body__chain`), while DCE keeps the whole
    // upstream chain live; binding to the local `Pad001` extrude would expose
    // only that step's tool shape (12 edges instead of 60 in library2/088).
    const body = simpleObj('PartDesign::Body', 'Body');
    body.properties.set('Group', {
      name: 'Group', type: 'App::PropertyLinkList', tagName: 'Property',
      children: [{
        name: 'LinkList', type: '', tagName: 'LinkList',
        children: [
          { name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value: 'Pad' } },
          { name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value: 'Pad001' } },
        ],
        valueXml: '', valueText: '', attributes: { count: '2' },
      }],
      valueXml: '', valueText: '', attributes: {},
    });
    const doc: FcstdDocument = {
      objects: [
        body,
        simpleObj('Sketcher::SketchObject', 'Sketch', {}),
        simpleObj('PartDesign::Pad', 'Pad', { Profile: { value: 'Sketch' }, Length: { value: '10' } }),
        simpleObj('Sketcher::SketchObject', 'Sketch001', {}),
        simpleObj('PartDesign::Pad', 'Pad001', { Profile: { value: 'Sketch001' }, BaseFeature: { value: 'Pad' }, Length: { value: '10' } }),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const verdicts = new Map([
      ['Sketch', { level: 'L0' as const, loopCount: 1 }],
      ['Sketch001', { level: 'L0' as const, loopCount: 1 }],
    ]);
    const contours = new Map([
      ['Sketch', square()],
      ['Sketch001', square()],
    ]);
    const r = generateModel(
      doc, verdicts, contours, 't',
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      new Set(['Pad001']),
    );
    expect(r.witnessAliases).toEqual([{
      targetName: 'Pad001',
      module: 'model/Body.faijs',
      alias: 'gate_witness_Pad001',
      variable: 'Body__chain',
    }]);
    const bodyFile = r.files.find((f) => f.path === 'model/Body.faijs');
    expect(bodyFile?.code).toContain('let gate_witness_Pad001 = Body__chain;');
    expect(bodyFile?.code).toContain('let Body__chain = cad.union(Pad, Pad001);');
  });
});

describe('W3-4 active BaseFeature ancestor chain', () => {
  const obj = (type: string, name: string, props: Record<string, Record<string, string>> = {}) => simpleObj(type, name, props);

  it('featureBaseChain follows BaseFeature from root to tip, skipping detached Model branches', () => {
    const objects = [
      obj('Sketcher::SketchObject', 'Sketch'),
      obj('PartDesign::Pad', 'Pad', { BaseFeature: { value: 'Sketch' } }),
      obj('PartDesign::Fillet', 'Fillet', { BaseFeature: { value: 'Pad' } }),
      obj('PartDesign::Fillet', 'Fillet001', { BaseFeature: { value: 'Pad' } }),
      obj('PartDesign::Pad', 'Pad001', { BaseFeature: { value: 'Fillet001' } }),
    ];
    expect(featureBaseChain(objects as never, 'Pad001')).toEqual(['Sketch', 'Pad', 'Fillet001', 'Pad001']);
  });

  it('bodyActiveChainNames keeps only the Tip ancestor chain when Model carries hidden branches', () => {
    const objects = [
      obj('Sketcher::SketchObject', 'Sketch'),
      obj('PartDesign::Pad', 'Pad', { BaseFeature: { value: 'Sketch' } }),
      obj('PartDesign::Fillet', 'Fillet', { BaseFeature: { value: 'Pad' } }),
      obj('PartDesign::Fillet', 'Fillet001', { BaseFeature: { value: 'Pad' } }),
      obj('PartDesign::Pad', 'Pad001', { BaseFeature: { value: 'Fillet001' } }),
    ];
    const body = simpleObj('PartDesign::Body', 'Body', { Tip: { value: 'Pad001' } });
    body.properties.set('Model', {
      name: 'Model', type: 'App::PropertyLinkList', tagName: 'Property',
      children: [{
        name: 'Model', type: '', tagName: 'LinkList',
        children: ['Sketch', 'Pad', 'Fillet', 'Fillet001', 'Pad001'].map((m) => ({
          name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value: m },
        })),
        valueXml: '', valueText: '', attributes: { count: '5' },
      }],
      valueXml: '', valueText: '', attributes: {},
    });
    const active = bodyActiveChainNames(body, objects as never);
    expect(active).toEqual(new Set(['Sketch', 'Pad', 'Fillet001', 'Pad001']));
  });

  it('bodyActiveChainNames falls back (undefined) for implicit old-style Model without usable Tip chain', () => {
    const objects = [
      obj('PartDesign::Pad', 'Pad'),
      obj('PartDesign::Pad', 'Pad001', { BaseParent: { value: 'Body' } }),
    ];
    const body = simpleObj('PartDesign::Body', 'Body', {});
    body.properties.set('Model', {
      name: 'Model', type: 'App::PropertyLinkList', tagName: 'Property',
      children: [{
        name: 'Model', type: '', tagName: 'LinkList',
        children: ['Pad', 'Pad001'].map((m) => ({
          name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value: m },
        })),
        valueXml: '', valueText: '', attributes: { count: '2' },
      }],
      valueXml: '', valueText: '', attributes: {},
    });
    expect(bodyActiveChainNames(body, objects as never)).toBeUndefined();
  });
});

describe('W6b-2: BOPTools FeatureSlice codegen', () => {
  it('renders cad.split(base, [tools]) for Split/zero-tolerance FeatureSlice', () => {
    const realEnum: [string, FcstdProperty] = ['Mode', {
      name: 'Mode', type: 'App::PropertyEnumeration', tagName: 'Property', valueXml: '', valueText: '', attributes: {},
      children: [
        { name: 'Mode', type: '', tagName: 'Integer', children: [], valueXml: '', valueText: '', attributes: { value: '1', CustomEnum: 'true' } },
        {
          name: 'Mode', type: '', tagName: 'CustomEnumList', valueXml: '', valueText: '', attributes: { count: '3' },
          children: ['Standard', 'Split', 'CompSolid'].map((v) => ({
            name: 'Enum', type: '', tagName: 'Enum', children: [], valueXml: '', valueText: '', attributes: { value: v },
          })),
        },
      ],
    }];
    const linkList = (values: string[]): [string, FcstdProperty] => ['Tools', {
      name: 'Tools', type: 'App::PropertyLinkList', tagName: 'Property', valueXml: '', valueText: '', attributes: {},
      children: [{
        name: 'LinkList', type: '', tagName: 'LinkList', valueXml: '', valueText: '',
        attributes: { count: String(values.length) },
        children: values.map((v) => ({
          name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value: v },
        })),
      }],
    }];
    const slice = simpleObj('Part::FeaturePython', 'Slice', {
      Shape: { file: 'Slice.brp' },
      Base: { value: 'Base' },
      Proxy: { module: 'BOPTools.SplitFeatures', class: 'FeatureSlice' },
      Tolerance: { value: '0' },
    });
    slice.properties.set(...realEnum);
    slice.properties.set(...linkList(['Tool']));
    const doc: FcstdDocument = {
      objects: [
        simpleObj('Part::Feature', 'Base', { Shape: { file: 'Base.brp' } }),
        simpleObj('Part::Feature', 'Tool', { Shape: { file: 'Tool.brp' } }),
        slice,
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const r = generateModel(doc, new Map(), new Map(), 't', undefined, new Set(['Base', 'Tool', 'Slice']));
    expect(r.code).toContain('let Slice = cad.split(Base, [Tool]);');
  });
});

describe('W8 codegen routing: PathArray copy helpers stay in main', () => {
  const bodyWithPad = (name: string, sketch: string, pad: string): FcstdObject => {
    const b = simpleObj('PartDesign::Body', name);
    b.properties.set('Group', {
      name: 'Group', type: 'App::PropertyLinkList', tagName: 'Property', valueXml: '', valueText: '', attributes: {},
      children: [{
        name: 'LinkList', type: '', tagName: 'LinkList', valueXml: '', valueText: '', attributes: { count: '2' },
        children: [sketch, pad].map((v) => ({
          name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value: v },
        })),
      }],
    } as never);
    return b;
  };

  it('imports the Body terminal into main instead of routing PathArray copies into the Body module', () => {
    const doc: FcstdDocument = {
      objects: [
        bodyWithPad('Body1', 'Sketch1', 'Pad1'),
        simpleObj('Sketcher::SketchObject', 'Sketch1', {}),
        simpleObj('PartDesign::Pad', 'Pad1', { Profile: { value: 'Sketch1' }, Length: { value: '10' } }),
        bodyWithPad('Body2', 'Sketch2', 'Pad2'),
        simpleObj('Sketcher::SketchObject', 'Sketch2', {}),
        simpleObj('PartDesign::Pad', 'Pad2', { Profile: { value: 'Sketch2' }, Length: { value: '10' } }),
        simpleObj('Part::FeaturePython', 'Arr', {
          Proxy: { module: 'draftobjects.patharray', class: 'PathArray' },
          Base: { value: 'Body1' },
          PathObject: { value: 'Sketch1' },
        }),
      ],
      typeIndex: new Map(),
      meta: new Map(),
    };
    const verdicts = new Map([
      ['Sketch1', { level: 'L0' as const, loopCount: 1 }],
      ['Sketch2', { level: 'L0' as const, loopCount: 1 }],
    ]);
    const contours = new Map([['Sketch1', square()], ['Sketch2', square()]]);
    const pathArrayPlans = new Map([['Arr', {
      ok: true as const,
      copies: [
        { rotation: [0, 0, 0, 1] as [number, number, number, number], position: [0, 0, 0] as [number, number, number] },
        { rotation: [0, 0, 0, 1] as [number, number, number, number], position: [10, 0, 0] as [number, number, number] },
      ],
    }]]);
    const arity = (generateModel as unknown as { length: number }).length;
    const args: unknown[] = new Array(arity).fill(undefined);
    args[0] = doc;
    args[1] = verdicts;
    args[2] = contours;
    args[3] = 't';
    args[arity - 1] = pathArrayPlans;
    const r = (generateModel as unknown as (...a: unknown[]) => ReturnType<typeof generateModel>)(...args);
    expect(r.code).toContain("import { Body1_out } from './Body1.faijs'");
    expect(r.code).toMatch(/let Arr__copy1 = cad\.place\(Body1_out,/);
    const body1 = r.files.find((f) => f.path.endsWith('Body1.faijs'))!;
    expect(body1.code).not.toContain('Arr__copy1');
  });
});
