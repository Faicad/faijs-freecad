/**
 * M4 tests — whitelist feature translation (M4.1 table, M4.2 primitives,
 * M4.3 booleans, M4.6 Pad/Pocket).
 */
import { describe, it, expect } from 'vitest';
import { translateObject, isWhitelisted, placementPos, isJsExpr, prepareContoursForEmission, pocketCutDirSignOf, bidirectionalReach, type CadCall } from './feature-translate.js';
import type { FcstdObject, FcstdProperty } from './document.js';
import { parseFilletEdges, type FilletEdgeEntry } from './fillet-edges.js';
import { arcSegment, lineSegment, type DraftContour } from './draft-draw.js';
import type { FaceRebuild, PartFeatureRebuild, PrismRebuild, StackedChamferEdgeSpec, StackedChamferPrismRebuild, TurnedNutRebuild, WireRebuild } from './rebuild/brep-analytic.js';
import type { SubtractiveToolPlan } from './rebuild/subtractive-tool.js';
import type { Placement } from './placement.js';
import { isTopoRefExpr, renderTopoRef } from './topology-ref.js';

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

/**
 * An `App::PropertyLinkSub` with sub-element names, exactly as FreeCAD saves it:
 * `<LinkSub value="Pad001" count="2"><Sub value="Edge17"/><Sub value="Edge18"/></LinkSub>`.
 */
function linkSubProp(name: string, target: string, subs: string[]): [string, FcstdProperty] {
  return [
    name,
    {
      name,
      type: 'App::PropertyLinkSub',
      tagName: 'Property',
      children: [{
        name: 'LinkSub',
        type: '',
        tagName: 'LinkSub',
        children: subs.map((s) => ({
          name: 'Sub', type: '', tagName: 'Sub', children: [], valueXml: '', valueText: '', attributes: { value: s },
        })),
        valueXml: '',
        valueText: '',
        attributes: { value: target, count: String(subs.length) },
      }],
      valueXml: '',
      valueText: '',
      attributes: {},
    },
  ];
}

/** Rendered topology reference expressions carried in a call's params (M6.1 edge anchors). */
function edgeExprs(call: { params: Record<string, unknown> }): string[] {
  const edges = call.params['edges'];
  if (!Array.isArray(edges)) throw new Error('edges param is not an array');
  return edges.map((e) =>
    isTopoRefExpr(e) ? renderTopoRef(e) : isJsExpr(e) ? e.__jsExpr : JSON.stringify(e));
}

describe('M4.1 whitelist', () => {
  it('admits listed types and rejects others', () => {
    expect(isWhitelisted('Part::Box')).toBe(true);
    expect(isWhitelisted('PartDesign::Pad')).toBe(true);
    expect(isWhitelisted('Part::FeaturePython')).toBe(false);
    expect(isWhitelisted('PartDesign::Revolution')).toBe(true);
    expect(isWhitelisted('Part::Extrusion')).toBe(true);
  });
});

describe('E4 broken shape assets (GOTCHA 2026-09-26)', () => {
  // `RND_455_00194.fcstd` stores a ZERO-BYTE `PartShape69.brp` for
  // `LinearPattern` and empty caches for 23 `PartDesign::Mirrored` features.
  // FreeCAD routinely saves an empty shape cache for a feature whose geometry
  // is folded into the Body, so "empty cache" says nothing about whether the
  // feature is translatable.
  it('does not preempt translation of a whitelisted translatable type', () => {
    const box = obj('Part::Box', 'Box', [
      prop('Length', { name: 'Float', attrs: { value: '30' } }),
      prop('Width', { name: 'Float', attrs: { value: '20' } }),
      prop('Height', { name: 'Float', attrs: { value: '10' } }),
    ]);
    const v = translateObject(box, () => undefined, undefined, undefined, new Set(['Box']));
    expect(v.kind).toBe('translated');
  });

  it('still reports the broken asset for a type that would fall through to python-opaque', () => {
    const opaque = obj('Part::FeaturePython', 'Site', [prop('Proxy', { name: 'Python', attrs: {} })]);
    const v = translateObject(opaque, () => undefined, undefined, undefined, new Set(['Site']));
    expect(v.kind).toBe('baked');
    if (v.kind === 'baked') expect(v.reason).toBe('shape-asset-broken: frozen .brp member missing or empty');
  });
});

describe('M4.2 primitives', () => {
  it('translates Part::Box with placement corner', () => {
    const box = obj('Part::Box', 'Box', [
      prop('Length', { name: 'Float', attrs: { value: '30' } }),
      prop('Width', { name: 'Float', attrs: { value: '20' } }),
      prop('Height', { name: 'Float', attrs: { value: '10' } }),
      prop('Placement', { name: 'PropertyPlacement', attrs: {} }),
    ]);
    // inject placement values: Property → PropertyPlacement (real structure)
    const placement = box.properties.get('Placement')!;
    placement.children = [{
      name: 'PropertyPlacement', type: '', tagName: 'PropertyPlacement',
      children: [], valueXml: '', valueText: '',
      attributes: { Px: '5', Py: '0', Pz: '1', Q0: '0', Q1: '0', Q2: '0', Q3: '1' },
    }];
    void placement;
    expect(placementPos(box)).toEqual([5, 0, 1]);
    const v = translateObject(box, () => undefined);
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(v.calls[0]!.op).toBe('cad.box');
      // P1-B (2026-12-20): FCStd `Length` is X and `Width` is Y, matching
      // faijs `width`/`depth`; the old code swapped them (xtal xMax 0.8 vs
      // 0.5, T-slot y 13.5 vs 7 in parity §8.7-E).
      expect(v.calls[0]!.params).toEqual({ width: 30, depth: 20, height: 10, pnt: [5, 0, 1] });
      // P0-1 regression: `centered` is a REMOVED faijs parameter
      // (rejectAlignParams only admits `at`); emitting it throws
      // E_ARGS_REMOVED at run time. FCStd's corner-at-placement semantics is
      // exactly faijs box's default (min corner at pnt).
      expect('centered' in v.calls[0]!.params).toBe(false);
      expect(JSON.stringify(v.calls[0]!.params)).not.toContain('centered');
    }
  });

  it('translates Part::Cylinder without the removed centered parameter', () => {
    const cyl = obj('Part::Cylinder', 'Cyl', [
      prop('Radius', { name: 'Float', attrs: { value: '7.5' } }),
      prop('Height', { name: 'Float', attrs: { value: '40' } }),
      prop('Angle', { name: 'Float', attrs: { value: '360' } }),
      prop('Placement', { name: 'PropertyPlacement', attrs: {} }),
    ]);
    const v = translateObject(cyl, () => undefined);
    expect(v.kind).toBe('translated');
    if (v.kind !== 'translated') return;
    expect(v.calls[0]!.op).toBe('cad.cylinder');
    // P0-1: base center at placement is faijs cylinder's default; no `centered`.
    expect(v.calls[0]!.params).toEqual({ radius: 7.5, height: 40, pnt: [0, 0, 0] });
    expect('centered' in v.calls[0]!.params).toBe(false);
    expect(JSON.stringify(v.calls[0]!.params)).not.toContain('centered');
  });
});

describe('M4.3 booleans', () => {
  it('translates Part::Cut into cad.subtract with resolved inputs', () => {
    const cut = obj('Part::Cut', 'Cut', [
      prop('Base', { name: 'Link', attrs: { value: 'Box' } }),
      prop('Tool', { name: 'Link', attrs: { value: 'Cyl' } }),
    ]);
    const v = translateObject(cut, (dep) => (dep === 'Box' ? 'Box' : dep === 'Cyl' ? 'Cyl' : undefined));
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(v.calls[0]!.op).toBe('cad.subtract');
      expect(v.calls[0]!.inputs).toEqual(['Box', 'Cyl']);
    }
  });

  it('bakes Part::Cut with unresolved dependency', () => {
    const cut = obj('Part::Cut', 'Cut', [
      prop('Base', { name: 'Link', attrs: { value: 'Box' } }),
      prop('Tool', { name: 'Link', attrs: { value: 'Ghost' } }),
    ]);
    const v = translateObject(cut, () => undefined);
    expect(v).toMatchObject({ kind: 'baked', reason: 'cut-missing-dependency' });
  });
});

describe('P5 Part::Mirroring', () => {
  // GOTCHA: Mirroring Base/Normal are <PropertyVector valueX= valueY= valueZ=/>
  // CHILD elements — the `value="x y z"` attribute form used by Extrusion.Dir
  // is a DIFFERENT serialization. Reading attributes for these returns NaN.
  function vecXYZ(name: string, x: number, y: number, z: number): [string, FcstdProperty] {
    return prop(name, { name: 'PropertyVector', attrs: { valueX: String(x), valueY: String(y), valueZ: String(z) } });
  }

  it('translates Source + Base/Normal plane into cad.mirror (P5)', () => {
    const mir = obj('Part::Mirroring', 'Mir', [
      prop('Source', { name: 'Link', attrs: { value: 'Fillet007' } }),
      vecXYZ('Base', 0, 0, 0),
      vecXYZ('Normal', 0, 2, 0), // unnormalized on purpose
      prop('Placement', { name: 'PropertyPlacement', attrs: { Px: '0', Py: '190', Pz: '0', Q0: '0', Q1: '0', Q2: '0', Q3: '1' } }),
    ]);
    const v = translateObject(mir, (dep) => (dep === 'Fillet007' ? 'Fillet007' : undefined));
    expect(v.kind).toBe('translated');
    if (v.kind !== 'translated') return;
    expect(v.calls[0]!.op).toBe('cad.mirror');
    expect(v.calls[0]!.inputs).toEqual(['Fillet007']);
    // normal normalized; plane point = Base ONLY. The object's own Placement
    // (Py=190) must NOT be folded into `at`: codegen applies it separately via
    // `cad.place`, so folding it here double-translates (fixtures/library 005:
    // Fillet010 y∈[-10,0] mirrored about +Y then placed +140 → truth y∈[140,150],
    // old code produced [420,430], worst 0.1414).
    expect(v.calls[0]!.params).toMatchObject({ normal: [0, 1, 0], at: [0, 0, 0] });
  });

  it('bakes with explicit reason when Source is missing', () => {
    const mir = obj('Part::Mirroring', 'Mir', [
      vecXYZ('Base', 0, 0, 0),
      vecXYZ('Normal', 0, 1, 0),
    ]);
    const v = translateObject(mir, () => undefined);
    expect(v).toMatchObject({ kind: 'baked', reason: 'mirroring-missing-source' });
  });

  it('bakes with explicit reason when Normal is zero/missing', () => {
    const mir = obj('Part::Mirroring', 'Mir', [
      prop('Source', { name: 'Link', attrs: { value: 'A' } }),
      vecXYZ('Base', 0, 0, 0),
    ]);
    const v = translateObject(mir, (dep) => (dep === 'A' ? 'partA' : undefined));
    expect(v).toMatchObject({ kind: 'baked', reason: 'mirroring-missing-normal' });
  });

  it('is whitelisted (P5)', () => {
    expect(isWhitelisted('Part::Mirroring')).toBe(true);
  });
});

describe('P8 Part::Chamfer', () => {
  // GOTCHA: edge selection AND sizes live in the binary PropertyFilletEdges
  // ZIP member (int32 count + per-entry {int32 edge, float64 size1,
  // float64 size2}, 20 bytes/entry), NOT in Document.xml — the `Edges`
  // property only carries <FilletEdges file="EdgesN"/>. There is no Size
  // property to read; XML-only parsing yields no chamfer size at all.
  function filletEdgesBin(entries: Array<[number, number, number]>): Uint8Array {
    const buf = new ArrayBuffer(4 + entries.length * 20);
    const view = new DataView(buf);
    view.setInt32(0, entries.length, true);
    entries.forEach(([e, s1, s2], k) => {
      const off = 4 + k * 20;
      view.setInt32(off, e, true);
      view.setFloat64(off + 4, s1, true);
      view.setFloat64(off + 12, s2, true);
    });
    return new Uint8Array(buf);
  }

  function chamferObj(): FcstdObject {
    return obj('Part::Chamfer', 'Chamfer007', [
      prop('Base', { name: 'Link', attrs: { value: 'Cut048' } }),
      prop('Edges', { name: 'FilletEdges', attrs: { file: 'Edges' } }),
    ]);
  }

  it('GOTCHA: parseFilletEdges reads the binary member format', () => {
    expect(parseFilletEdges(filletEdgesBin([[38, 7, 7], [12, 2, 2]]))).toEqual([
      { edge: 38, size1: 7, size2: 7 },
      { edge: 12, size1: 2, size2: 2 },
    ]);
  });

  it('parseFilletEdges returns undefined for missing/truncated data (no silent loss)', () => {
    expect(parseFilletEdges(undefined)).toBeUndefined();
    expect(parseFilletEdges(new Uint8Array(2))).toBeUndefined();
    // count claims 3 entries but only 1 is present
    const buf = new ArrayBuffer(24);
    const view = new DataView(buf);
    view.setInt32(0, 3, true);
    view.setInt32(4, 1, true);
    view.setFloat64(8, 1, true);
    view.setFloat64(16, 1, true);
    expect(parseFilletEdges(new Uint8Array(buf))).toBeUndefined();
  });

  it('translates Base + binary edges into cad.chamfer equal (P8)', () => {
    const data = new Map<string, FilletEdgeEntry[]>([
      ['Chamfer007', [{ edge: 38, size1: 7, size2: 7 }, { edge: 12, size1: 7, size2: 7 }]],
    ]);
    const v = translateObject(chamferObj(), (dep) => (dep === 'Cut048' ? 'Cut048' : undefined), undefined, undefined, undefined, data);
    expect(v.kind).toBe('translated');
    if (v.kind !== 'translated') return;
    expect(v.calls[0]!.op).toBe('cad.chamfer');
    expect(v.calls[0]!.inputs).toEqual(['Cut048']);
    expect(edgeExprs(v.calls[0]!)).toEqual(['cad.edges(Cut048).nth(37, { kernel: \'occt\' })', 'cad.edges(Cut048).nth(11, { kernel: \'occt\' })']);
    expect(v.calls[0]!.params).toMatchObject({ type: 'equal', width: 7 });
  });

  it('bakes with explicit reason when the binary edges data is absent', () => {
    const v = translateObject(chamferObj(), (dep) => (dep === 'Cut048' ? 'Cut048' : undefined));
    expect(v).toMatchObject({ kind: 'baked', reason: 'chamfer-edges-data-missing' });
  });

  it('bakes on mixed per-edge sizes (edge ordinals shift after each chamfer)', () => {
    const data = new Map<string, FilletEdgeEntry[]>([
      ['Chamfer007', [{ edge: 38, size1: 7, size2: 7 }, { edge: 12, size1: 2, size2: 2 }]],
    ]);
    const v = translateObject(chamferObj(), (dep) => (dep === 'Cut048' ? 'Cut048' : undefined), undefined, undefined, undefined, data);
    expect(v).toMatchObject({ kind: 'baked', reason: 'chamfer-mixed-sizes' });
  });

  it('bakes on asymmetric size1 != size2 (two-distance, unverified mapping)', () => {
    const data = new Map<string, FilletEdgeEntry[]>([
      ['Chamfer007', [{ edge: 38, size1: 7, size2: 3 }]],
    ]);
    const v = translateObject(chamferObj(), (dep) => (dep === 'Cut048' ? 'Cut048' : undefined), undefined, undefined, undefined, data);
    expect(v).toMatchObject({ kind: 'baked', reason: 'chamfer-asymmetric-sizes' });
  });

  it('is whitelisted (P8)', () => {
    expect(isWhitelisted('Part::Chamfer')).toBe(true);
  });
});

describe('P9 Part::Fillet', () => {
  // GOTCHA: identical binary PropertyFilletEdges member as Part::Chamfer
  // (int32 count + per-entry {int32 edge, float64 size1, float64 size2}, 20
  // bytes/entry). For a constant fillet size1 === size2 === radius.
  function filletObj(): FcstdObject {
    return obj('Part::Fillet', 'Fillet007', [
      prop('Base', { name: 'Link', attrs: { value: 'Sweep014' } }),
      prop('Edges', { name: 'FilletEdges', attrs: { file: 'Edges2' } }),
    ]);
  }

  it('translates Base + binary edges into cad.fillet (uniform radius, P9)', () => {
    const data = new Map<string, FilletEdgeEntry[]>([
      ['Fillet007', [
        { edge: 1, size1: 2, size2: 2 },
        { edge: 3, size1: 2, size2: 2 },
        { edge: 13, size1: 2, size2: 2 },
      ]],
    ]);
    const v = translateObject(filletObj(), (dep) => (dep === 'Sweep014' ? 'Sweep014' : undefined), undefined, undefined, undefined, data);
    expect(v.kind).toBe('translated');
    if (v.kind !== 'translated') return;
    expect(v.calls[0]!.op).toBe('cad.fillet');
    expect(v.calls[0]!.inputs).toEqual(['Sweep014']);
    expect(edgeExprs(v.calls[0]!)).toEqual([
      'cad.edges(Sweep014).nth(0, { kernel: \'occt\' })',
      'cad.edges(Sweep014).nth(2, { kernel: \'occt\' })',
      'cad.edges(Sweep014).nth(12, { kernel: \'occt\' })',
    ]);
    expect(v.calls[0]!.params).toMatchObject({ radius: 2 });
  });

  it('bakes with explicit reason when the binary edges data is absent', () => {
    const v = translateObject(filletObj(), (dep) => (dep === 'Sweep014' ? 'Sweep014' : undefined));
    expect(v).toMatchObject({ kind: 'baked', reason: 'fillet-edges-data-missing' });
  });

  it('bakes on asymmetric size1 != size2 (malformed fillet, P9)', () => {
    const data = new Map<string, FilletEdgeEntry[]>([
      ['Fillet007', [{ edge: 1, size1: 2, size2: 3 }]],
    ]);
    const v = translateObject(filletObj(), (dep) => (dep === 'Sweep014' ? 'Sweep014' : undefined), undefined, undefined, undefined, data);
    expect(v).toMatchObject({ kind: 'baked', reason: 'fillet-asymmetric-sizes' });
  });

  it('bakes on variable radius (differing size1 across edges, M1 unsupported)', () => {
    const data = new Map<string, FilletEdgeEntry[]>([
      ['Fillet007', [{ edge: 1, size1: 2, size2: 2 }, { edge: 3, size1: 5, size2: 5 }]],
    ]);
    const v = translateObject(filletObj(), (dep) => (dep === 'Sweep014' ? 'Sweep014' : undefined), undefined, undefined, undefined, data);
    expect(v).toMatchObject({ kind: 'baked', reason: 'fillet-variable-radius' });
  });

  it('is whitelisted (P9)', () => {
    expect(isWhitelisted('Part::Fillet')).toBe(true);
  });
});

describe('P7 Part::Fuse', () => {
  it('translates Base + Tool into cad.union (P7)', () => {
    const fuse = obj('Part::Fuse', 'Fusion', [
      prop('Base', { name: 'Link', attrs: { value: 'Box' } }),
      prop('Tool', { name: 'Link', attrs: { value: 'Cyl' } }),
    ]);
    const v = translateObject(fuse, (dep) => (dep === 'Box' ? 'Box' : dep === 'Cyl' ? 'Cyl' : undefined));
    expect(v.kind).toBe('translated');
    if (v.kind !== 'translated') return;
    expect(v.calls[0]!.op).toBe('cad.union');
    expect(v.calls[0]!.inputs).toEqual(['Box', 'Cyl']);
  });

  it('bakes with explicit reason when a dependency is missing', () => {
    const fuse = obj('Part::Fuse', 'Fusion', [
      prop('Base', { name: 'Link', attrs: { value: 'Box' } }),
      prop('Tool', { name: 'Link', attrs: { value: 'Ghost' } }),
    ]);
    const v = translateObject(fuse, () => undefined);
    expect(v).toMatchObject({ kind: 'baked', reason: 'fuse-missing-dependency' });
  });

  it('is whitelisted (P7)', () => {
    expect(isWhitelisted('Part::Fuse')).toBe(true);
  });
});

describe('P6 Part::Revolution', () => {
  // GOTCHA: Part::Revolution stores the axis as Base/Axis PropertyVector
  // CHILD elements (valueX/Y/Z) — PartDesign::Revolution instead stores a
  // ReferenceAxis STRING. Different serializations, different branches.
  function vecXYZ(name: string, x: number, y: number, z: number): [string, FcstdProperty] {
    return prop(name, { name: 'PropertyVector', attrs: { valueX: String(x), valueY: String(y), valueZ: String(z) } });
  }

  it('translates Source + Base/Axis into cad.revolve (P6)', () => {
    const rev = obj('Part::Revolution', 'Revolve', [
      prop('Source', { name: 'Link', attrs: { value: 'Sketch1242' } }),
      vecXYZ('Base', 0, -5, 712.877),
      vecXYZ('Axis', 0, 0.0000000000000002, 1), // near-axis noise → normalized
      prop('Angle', { name: 'Float', attrs: { value: '360' } }),
      prop('Symmetric', { name: 'Bool', attrs: { value: 'false' } }),
      prop('Placement', { name: 'PropertyPlacement', attrs: { Px: '0', Py: '0', Pz: '0', Q0: '0', Q1: '0', Q2: '0', Q3: '1' } }),
    ]);
    const v = translateObject(rev, (dep) => (dep === 'Sketch1242' ? 'sk0' : undefined));
    expect(v.kind).toBe('translated');
    if (v.kind !== 'translated') return;
    expect(v.calls[0]!.op).toBe('cad.revolve');
    expect(v.calls[0]!.inputs).toEqual(['sk0']);
    const p = v.calls[0]!.params as { axis: number[]; axisPoint: number[]; angle: number };
    expect(p.axis[2]).toBeCloseTo(1, 10);
    // faijs 0.51：脚本面角度基单位是弧度，FC 的 360° → 2π。
    expect(p.angle).toBeCloseTo(2 * Math.PI, 12);
    expect(p.axisPoint).toEqual([0, -5, 712.877]);
  });

  // R-2 (2026-10-08, bolt family 411/435 RUN-FAIL): `cad.profile` has no
  // `plane` parameter (codegen.ts:440) and codegen's M8.3 step places only the
  // FEATURE result, never a feature's profile — so a Source sketch whose
  // Placement is not identity collapsed onto the global XY plane while
  // `axis`/`at` stayed global, and revolving a face about an axis PERPENDICULAR
  // to its (wrong) plane is degenerate: `CONSTRUCTION_FAILED`. Same defect class
  // as H14 (Beds loft sections). The profile must be placed by its own sketch
  // Placement before it is revolved.
  it('R-2: places a non-identity-placed Source sketch before revolving', () => {
    const sketch = obj('Sketcher::SketchObject', 'Sketch1242', [
      prop('Placement', { name: 'PropertyPlacement', attrs: { Px: '0', Py: '0', Pz: '0', Q0: '0.5', Q1: '0.5', Q2: '0.5', Q3: '0.5' } }),
    ]);
    const rev = obj('Part::Revolution', 'Revolve', [
      prop('Source', { name: 'Link', attrs: { value: 'Sketch1242' } }),
      vecXYZ('Base', 0, 0, 0),
      vecXYZ('Axis', 0, 0, 1),
      prop('Angle', { name: 'Float', attrs: { value: '360' } }),
    ]);
    const v = translateObject(rev, (dep) => (dep === 'Sketch1242' ? 'sk0' : undefined), [sketch]);
    expect(v.kind).toBe('translated');
    if (v.kind !== 'translated') return;
    // 变异守卫：旧代码只发射一条 cad.revolve，输入是未定位的 sk0
    expect(v.calls.map((c) => c.op)).toEqual(['cad.place', 'cad.revolve']);
    const place = v.calls[0]!;
    expect(place.inputs).toEqual(['sk0']);
    expect((place.params as { rotation: number[] }).rotation).toEqual([0.5, 0.5, 0.5, 0.5]);
    expect(v.calls[1]!.inputs).toEqual([place.out]);
  });

  it('R-2: an identity-placed Source sketch is NOT placed twice', () => {
    const sketch = obj('Sketcher::SketchObject', 'Sketch1242', [
      prop('Placement', { name: 'PropertyPlacement', attrs: { Px: '0', Py: '0', Pz: '0', Q0: '0', Q1: '0', Q2: '0', Q3: '1' } }),
    ]);
    const rev = obj('Part::Revolution', 'Revolve', [
      prop('Source', { name: 'Link', attrs: { value: 'Sketch1242' } }),
      vecXYZ('Base', 0, 0, 0),
      vecXYZ('Axis', 0, 0, 1),
      prop('Angle', { name: 'Float', attrs: { value: '360' } }),
    ]);
    const v = translateObject(rev, (dep) => (dep === 'Sketch1242' ? 'sk0' : undefined), [sketch]);
    expect(v.kind).toBe('translated');
    if (v.kind !== 'translated') return;
    expect(v.calls.map((c) => c.op)).toEqual(['cad.revolve']);
    expect(v.calls[0]!.inputs).toEqual(['sk0']);
  });

  it('bakes with explicit reason when Source is missing', () => {
    const rev = obj('Part::Revolution', 'Revolve', [
      vecXYZ('Base', 0, 0, 0),
      vecXYZ('Axis', 0, 0, 1),
      prop('Angle', { name: 'Float', attrs: { value: '360' } }),
    ]);
    const v = translateObject(rev, () => undefined);
    expect(v).toMatchObject({ kind: 'baked', reason: 'part-revolution-missing-source' });
  });

  it('bakes with upstream reason when Source link exists but is not translated', () => {
    const rev = obj('Part::Revolution', 'Revolve', [
      prop('Source', { name: 'Link', attrs: { value: 'Ghost' } }),
      vecXYZ('Axis', 0, 0, 1),
    ]);
    const v = translateObject(rev, () => undefined);
    expect(v).toMatchObject({ kind: 'baked', reason: 'part-revolution-source-baked-upstream:Ghost' });
  });

  it('bakes on Symmetric=true (unsupported)', () => {
    const rev = obj('Part::Revolution', 'Revolve', [
      prop('Source', { name: 'Link', attrs: { value: 'S' } }),
      vecXYZ('Axis', 0, 0, 1),
      prop('Symmetric', { name: 'Bool', attrs: { value: 'true' } }),
    ]);
    const v = translateObject(rev, (dep) => (dep === 'S' ? 'sk0' : undefined));
    expect(v).toMatchObject({ kind: 'baked', reason: 'part-revolution-symmetric-unsupported' });
  });

  it('is whitelisted (P6)', () => {
    expect(isWhitelisted('Part::Revolution')).toBe(true);
  });
});

describe('W1 (2026-09-27): PartDesign::Revolution ReferenceAxis LinkSub', () => {
  // GOTCHA (2026-09-27, Mannequin_mp corpus, 8 files REVOLVE_FAILED):
  // `ReferenceAxis` is an `App::PropertyLinkSub` — the LINKED OBJECT is the
  // value attribute (`value="Sketch075"`) and the referenced geometry
  // (`H_Axis` / `V_Axis` / EdgeN) lives in a child `<Sub value="..."/>`.
  // Reading it with propStr (value-attribute only) returned "Sketch075",
  // which parseReferenceAxis matched against no standard axis and silently
  // fell back to +Z — revolving an XY-plane profile about an in-plane Z axis
  // degenerates and OCCT fails with REVOLVE_FAILED. The axis name must be
  // read from the <Sub> child (real FCStd: Revolution040 → Sketch075 H_Axis
  // → axis [1,0,0], not the +Z fallback).
  it('reads H_Axis from the LinkSub <Sub> child, not the value attribute', () => {
    const rev = obj('PartDesign::Revolution', 'Revolution040', [
      linkSubProp('Profile', 'Sketch075', []),
      linkSubProp('ReferenceAxis', 'Sketch075', ['H_Axis']),
      prop('Angle', { name: 'Float', attrs: { value: '360' } }),
    ]);
    const v = translateObject(rev, (dep) => (dep === 'Sketch075' ? 'sk0' : undefined));
    expect(v.kind).toBe('translated');
    if (v.kind !== 'translated') return;
    const p = v.calls[0]!.params as { axis: number[]; at: number[] };
    expect(p.axis[0]).toBeCloseTo(1, 10); // H_Axis → +X, NOT the +Z fallback
    expect(p.axis[2]).toBeCloseTo(0, 10);
  });

  it('reads V_Axis from the LinkSub <Sub> child', () => {
    const rev = obj('PartDesign::Revolution', 'Rev', [
      linkSubProp('Profile', 'S', []),
      linkSubProp('ReferenceAxis', 'S', ['V_Axis']),
      prop('Angle', { name: 'Float', attrs: { value: '180' } }),
    ]);
    const v = translateObject(rev, (dep) => (dep === 'S' ? 'sk0' : undefined));
    expect(v.kind).toBe('translated');
    if (v.kind !== 'translated') return;
    const p = v.calls[0]!.params as { axis: number[] };
    expect(p.axis[1]).toBeCloseTo(1, 10); // R-8: V_Axis → +Y (sketch vertical axis), not +Z
    expect(p.axis[2]).toBeCloseTo(0, 10);
  });

  it('falls back to +Z only when the LinkSub carries no <Sub> child', () => {
    const rev = obj('PartDesign::Revolution', 'Rev', [
      linkSubProp('Profile', 'S', []),
      linkSubProp('ReferenceAxis', 'S', []),
      prop('Angle', { name: 'Float', attrs: { value: '360' } }),
    ]);
    const v = translateObject(rev, (dep) => (dep === 'S' ? 'sk0' : undefined));
    expect(v.kind).toBe('translated');
    if (v.kind !== 'translated') return;
    const p = v.calls[0]!.params as { axis: number[] };
    expect(p.axis[2]).toBeCloseTo(1, 10); // no Sub → sketch-normal +Z default
  });

  it('bakes with edge-axis reason when <Sub> names an Edge (geometry-referenced)', () => {
    const rev = obj('PartDesign::Revolution', 'Rev', [
      linkSubProp('Profile', 'S', []),
      linkSubProp('ReferenceAxis', 'S', ['Edge5']),
      prop('Angle', { name: 'Float', attrs: { value: '360' } }),
    ]);
    const v = translateObject(rev, (dep) => (dep === 'S' ? 'sk0' : undefined));
    expect(v).toMatchObject({ kind: 'baked', reason: 'revolution-edge-axis-unsupported' });
  });

  it('W1b: resolves EdgeN axis from the linked sketch geometry (docContext present)', () => {
    // Real FCStd shape (Mannequin_mp Sketch069): Edge3 is a horizontal line
    // (124,257)→(244,257) — the revolve axis is +X in sketch coordinates,
    // NOT the +Z default that the old propStr path silently produced.
    const sketch = obj('Sketcher::SketchObject', 'Sketch069', [
      prop('Placement', { name: 'PropertyPlacement', attrs: { Px: '0', Py: '0', Pz: '0', Q0: '0', Q1: '0', Q2: '0', Q3: '1' } }),
      ['Geometry', {
        name: 'Geometry',
        type: 'Part::PropertyGeometryList',
        tagName: 'Property',
        children: [{
          name: 'GeometryList',
          type: '',
          tagName: 'GeometryList',
          attributes: { count: '4' },
          children: [0, 1, 2].map((i) => ({
            name: 'Geometry',
            type: '',
            tagName: 'Geometry',
            attributes: { type: 'Part::GeomLineSegment' },
            children: [{
              name: 'LineSegment',
              type: '',
              tagName: 'LineSegment',
              attributes: {
                StartX: String(100 + i * 10), StartY: '257', StartZ: '0',
                EndX: String(150 + i * 10), EndY: '257', EndZ: '0',
              },
              children: [], valueXml: '', valueText: '',
            }],
            valueXml: '', valueText: '',
          })),
        }],
        valueText: '',
        attributes: {},
      } as unknown as FcstdProperty],
    ]);
    const rev = obj('PartDesign::Revolution', 'Revolution037', [
      linkSubProp('Profile', 'Sketch069', []),
      linkSubProp('ReferenceAxis', 'Sketch069', ['Edge3']),
      prop('Angle', { name: 'Float', attrs: { value: '360' } }),
    ]);
    const v = translateObject(rev, (dep) => (dep === 'Sketch069' ? 'sk0' : undefined), [sketch]);
    expect(v.kind, JSON.stringify(v)).toBe('translated');
    if (v.kind !== 'translated') return;
    const p = v.calls[0]!.params as { axis: number[]; at: number[] };
    expect(p.axis[0]).toBeCloseTo(1, 10); // horizontal edge → +X
    expect(p.axis[1]).toBeCloseTo(0, 10);
    expect(p.axis[2]).toBeCloseTo(0, 10);
  });
});

describe('M4.6 Pad/Pocket', () => {
  it('translates Pad over a sketch profile', () => {
    const pad = obj('PartDesign::Pad', 'Pad', [
      prop('Profile', { name: 'Link', attrs: { value: 'Sketch' } }),
      prop('Length', { name: 'Float', attrs: { value: '12' } }),
      prop('Reversed', { name: 'Bool', attrs: { value: 'false' } }),
      prop('Midplane', { name: 'Bool', attrs: { value: 'false' } }),
    ]);
    const v = translateObject(pad, (dep) => (dep === 'Sketch' ? 'sketch0' : undefined));
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(v.calls[0]!.op).toBe('cad.extrude');
      expect(v.calls[0]!.inputs).toEqual(['sketch0']);
      // length is carried as a directional literal (Vec3 along +Z)
      expect(v.calls[0]!.literals).toEqual([[0, 0, 12]]);
      expect(v.calls[0]!.params).toEqual({});
    }
  });

  it('translates Part::Extrusion over a base with directional length', () => {
    const ext = obj('Part::Extrusion', 'Ext', [
      prop('Base', { name: 'Link', attrs: { value: 'Sketch' } }),
      prop('Length', { name: 'Float', attrs: { value: '10' } }),
      prop('Dir', { name: 'Vector', attrs: { value: '0 0 1' } }),
      prop('Reverse', { name: 'Bool', attrs: { value: 'false' } }),
    ]);
    const v = translateObject(ext, (dep) => (dep === 'Sketch' ? 'sketch0' : undefined));
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(v.calls[0]!.op).toBe('cad.extrude');
      expect(v.calls[0]!.inputs).toEqual(['sketch0']);
      expect(v.calls[0]!.literals).toEqual([[0, 0, 10]]);
    }
  });

  // P1-7（docs/plans/2026-12-28-import-brep-reduction-plan.md）：Part::Extrusion
  // 的非草图 Base 若静态是纯 wire（`wireProfileObjects`，`.brp` 文本 Surfaces 0），
  // 不做 shape-asset 早退，改发 `cad.extrude(baseVar, ...)`（codegen 的 G-wire
  // 遍历会在其前补 `cad.faceFromWire`），由转换期等价门认证；其余非草图基座
  // （实体/面/壳）保持冻结资产。
  it('P1-7: non-sketch wire base in wireProfileObjects extrudes parametrically', () => {
    const base = obj('Part::Feature', 'path4264', [
      prop('Shape', { name: 'Part', attrs: { file: 'PartShape55.brp' } }),
    ]);
    const ext = obj('Part::Extrusion', 'Extrude', [
      prop('Base', { name: 'Link', attrs: { value: 'path4264' } }),
      prop('Dir', { name: 'PropertyVector', attrs: { valueX: '0', valueY: '0', valueZ: '1' } }),
      prop('Solid', { name: 'Bool', attrs: { value: 'true' } }),
      prop('TaperAngle', { name: 'Float', attrs: { value: '0' } }),
      prop('Shape', { name: 'Part', attrs: { file: 'PartShape71.brp' } }),
    ]);
    const wireProfileObjects = new Set(['path4264']);
    const v = translateObject(
      ext,
      (dep) => (dep === 'path4264' ? 'path0' : undefined),
      [base, ext],
      new Set(['path4264']),
      undefined, undefined, undefined, undefined, undefined, undefined,
      undefined, undefined, undefined, undefined, undefined, undefined,
      undefined,
      wireProfileObjects,
    );
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(v.reason ?? '').not.toContain('extrusion-non-sketch-base');
      expect(v.calls).toHaveLength(1);
      expect(v.calls[0]).toMatchObject({ op: 'cad.extrude', inputs: ['path0'], literals: [[0, 0, 1]] });
    }
  });

  it('P1-7: non-sketch base NOT in wireProfileObjects keeps the frozen shape-asset', () => {
    const base = obj('Part::Feature', 'solidBase', [
      prop('Shape', { name: 'Part', attrs: { file: 'Base.brp' } }),
    ]);
    const ext = obj('Part::Extrusion', 'Extrude', [
      prop('Base', { name: 'Link', attrs: { value: 'solidBase' } }),
      prop('Dir', { name: 'PropertyVector', attrs: { valueX: '0', valueY: '0', valueZ: '1' } }),
      prop('Shape', { name: 'Part', attrs: { file: 'Extrude.brp' } }),
    ]);
    const v = translateObject(
      ext,
      (dep) => (dep === 'solidBase' ? 'base0' : undefined),
      [base, ext],
      new Set(['solidBase']),
      undefined, undefined, undefined, undefined, undefined, undefined,
      undefined, undefined, undefined, undefined, undefined, undefined,
      undefined,
      new Set(['otherWire']),
    );
    expect(v).toMatchObject({ kind: 'translated', reason: 'shape-asset: extrusion-non-sketch-base' });
    if (v.kind === 'translated') {
      expect(v.calls[0]).toMatchObject({ op: 'cad.import_brep', params: { asset: 'Extrude' } });
    }
  });

  // P1-2（docs/plans/2026-12-28-import-brep-reduction-plan.md）：Draft `_Clone`
  // （Part::FeaturePython，Proxy class=_Clone module=Draft，单 Objects 链接）。
  // 冻结 Shape = Clone.Placement ∘ Scale ∘ Base.Placement⁻¹ ∘ baseGlobal，
  // 因此发射「去基座 Placement → Scale → cad.clone」，克隆自身 Placement 交给
  // codegen M8.3 施加；转换期等价门认证（失败则回退 L3′）。
  const draftCloneObj = (
    name: string,
    objects: string[],
    opts: { placement?: string; scale?: [number, number, number]; module?: string; cls?: string } = {},
  ): FcstdObject =>
    obj('Part::FeaturePython', name, [
      prop('Objects', { name: 'LinkList', attrs: { count: String(objects.length) } },
        objects.map((o) => ({ name: 'Link', attrs: { value: o } }))),
      prop('Proxy', { name: 'Python', attrs: { module: opts.module ?? 'Draft', class: opts.cls ?? '_Clone', value: 'IkNsb25lIg==', encoded: 'yes' } }),
      prop('Placement', { name: 'PropertyPlacement', attrs: { Px: '0', Py: '0', Pz: '0', Q0: '0', Q1: '0', Q2: '0', Q3: '1' } }),
      prop('Scale', { name: 'PropertyVector', attrs: {
        valueX: String(opts.scale?.[0] ?? 1), valueY: String(opts.scale?.[1] ?? 1), valueZ: String(opts.scale?.[2] ?? 1),
      } }),
      prop('Shape', { name: 'Part', attrs: { file: `${name}.Shape.brp` } }),
    ]);

  it('P1-2: Draft Clone with identity base placement emits cad.clone over the base variable', () => {
    const base = obj('PartDesign::Pad', 'Pad001', []);
    const clone = draftCloneObj('Clone', ['Pad001']);
    const v = translateObject(
      clone,
      (dep) => (dep === 'Pad001' ? 'pad0' : undefined),
      [base, clone],
      new Set(['Clone']),
    );
    expect(v).toMatchObject({ kind: 'translated', reason: 'draft-clone' });
    if (v.kind === 'translated') {
      expect(v.calls).toHaveLength(1);
      expect(v.calls[0]).toMatchObject({ out: 'Clone', op: 'cad.clone', inputs: ['pad0'] });
    }
  });

  it('P1-2: Draft Clone strips a non-identity base placement before cloning', () => {
    const base = obj('PartDesign::Pad', 'Pad001', [
      prop('Placement', { name: 'PropertyPlacement', attrs: { Px: '10', Py: '0', Pz: '0', Q0: '0', Q1: '0', Q2: '0', Q3: '1' } }),
    ]);
    const clone = draftCloneObj('Clone', ['Pad001']);
    const v = translateObject(
      clone,
      (dep) => (dep === 'Pad001' ? 'pad0' : undefined),
      [base, clone],
      new Set(['Clone']),
    );
    expect(v).toMatchObject({ kind: 'translated', reason: 'draft-clone' });
    if (v.kind === 'translated') {
      expect(v.calls.map((c) => c.op)).toEqual(['cad.place', 'cad.clone']);
      expect(v.calls[0]!.inputs).toEqual(['pad0']);
      const p0 = v.calls[0]!.params as { rotation: number[]; position: number[] };
      expect(p0.position.map((n) => Number(n.toFixed(9)))).toEqual([-10, 0, 0]);
      expect(p0.rotation[3]).toBeCloseTo(1, 9);
      expect(v.calls[1]).toMatchObject({ out: 'Clone', op: 'cad.clone', inputs: ['Clone__unbase'] });
    }
  });

  it('P1-2: Draft Clone with a non-unit Scale emits cad.scale before cloning', () => {
    const base = obj('PartDesign::Pad', 'Pad001', []);
    const clone = draftCloneObj('Clone', ['Pad001'], { scale: [0.5, 0.5, 1] });
    const v = translateObject(
      clone,
      (dep) => (dep === 'Pad001' ? 'pad0' : undefined),
      [base, clone],
      new Set(['Clone']),
    );
    expect(v).toMatchObject({ kind: 'translated', reason: 'draft-clone' });
    if (v.kind === 'translated') {
      expect(v.calls.map((c) => c.op)).toEqual(['cad.scale', 'cad.clone']);
      expect(v.calls[0]).toMatchObject({ inputs: ['pad0'], params: { factor: [0.5, 0.5, 1] } });
    }
  });

  it('P1-2: new Draft Clone alias (draftobjects.clone.Clone) emits the same clone chain', () => {
    const base = obj('PartDesign::Pad', 'Pad001', []);
    const clone = draftCloneObj('Clone', ['Pad001'], { module: 'draftobjects.clone', cls: 'Clone' });
    const v = translateObject(
      clone,
      (dep) => (dep === 'Pad001' ? 'pad0' : undefined),
      [base, clone],
      new Set(['Clone']),
    );
    expect(v).toMatchObject({ kind: 'translated', reason: 'draft-clone' });
    if (v.kind === 'translated') {
      expect(v.calls).toHaveLength(1);
      expect(v.calls[0]).toMatchObject({ out: 'Clone', op: 'cad.clone', inputs: ['pad0'] });
    }
  });

  it('P1-2: multi-object Draft Clone keeps the frozen shape-asset route', () => {
    const a = obj('PartDesign::Pad', 'Pad001', []);
    const b = obj('PartDesign::Pad', 'Pad002', []);
    const clone = draftCloneObj('Clone', ['Pad001', 'Pad002']);
    const v = translateObject(
      clone,
      (dep) => (dep === 'Pad001' ? 'pad0' : dep === 'Pad002' ? 'pad1' : undefined),
      [a, b, clone],
      new Set(['Clone']),
    );
    expect(v).toMatchObject({ kind: 'translated', reason: 'shape-asset' });
    if (v.kind === 'translated') {
      expect(v.calls[0]).toMatchObject({ op: 'cad.import_brep', params: { asset: 'Clone.Shape' } });
    }
  });

  // GOTCHA (E4, corpus 2026-09-23): Part::Extrusion serializes in three
  // shapes. New format (626 sampled objects): LengthFwd/LengthRev + unit Dir.
  // Old format (76): only Dir, whose magnitude IS the length. Legacy
  // (~0): Length + Dir. The legacy-only code produced len=0 →
  // E_EXTRUDE_ZERO_VECTOR on 918 corpus runs.
  it('translates new-format Part::Extrusion via LengthFwd/LengthRev with unit Dir', () => {
    const ext = obj('Part::Extrusion', 'Ext', [
      prop('Base', { name: 'Link', attrs: { value: 'Sketch' } }),
      prop('LengthFwd', { name: 'Float', attrs: { value: '50' } }),
      prop('LengthRev', { name: 'Float', attrs: { value: '0' } }),
      prop('Dir', { name: 'Vector', attrs: { value: '0 0 1' } }),
    ]);
    const v = translateObject(ext, (dep) => (dep === 'Sketch' ? 'sketch0' : undefined));
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(v.calls[0]!.literals).toEqual([[0, 0, 50]]);
    }
  });

  it('GOTCHA: negative LengthFwd (VarSet expression) folds the sign into the direction — NOT extrusion-zero-length (K, Duct Extrude002)', () => {
    // Wrong (old) reading: `fwdLen > 0` gate silently dropped negative
    // lengths → `extrusion-zero-length` gap. FreeCAD semantics: a negative
    // LengthFwd extrudes |len| along −Dir (Duct_curved Extrude002:
    // LengthFwd=-1 via `-VarSet.Flange_Thickness`, Reversed=true).
    const ext = obj('Part::Extrusion', 'Ext', [
      prop('Base', { name: 'Link', attrs: { value: 'Sketch' } }),
      prop('LengthFwd', { name: 'Float', attrs: { value: '-1' } }),
      prop('LengthRev', { name: 'Float', attrs: { value: '0' } }),
      prop('Dir', { name: 'Vector', attrs: { value: '0 0 1' } }),
    ]);
    const v = translateObject(ext, (dep) => (dep === 'Sketch' ? 'sketch0' : undefined));
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      // −1 along +Dir ⇒ extrude (0,0,-1)*1 — the sign became direction
      expect(v.calls[0]!.literals).toEqual([[0, 0, -1]]);
    }
  });

  // GOTCHA (2026-10-05, UPE-Profiles): LengthFwd=LengthRev=0 with a frozen
  // Shape (`Shape: PartShape1.brp`) is STALE bookkeeping — FreeCAD's solid
  // lives in the frozen .brp and the zero lengths are never re-evaluated on
  // load. The static shape-asset path (import_brep) carries the real
  // geometry; baking it as extrusion-zero-length would wrongly gap 15 files.
  it('GOTCHA: zero-length Extrusion with a frozen Shape takes the shape-asset path, NOT extrusion-zero-length', () => {
    const ext = obj('Part::Extrusion', 'Ext', [
      prop('Base', { name: 'Link', attrs: { value: 'Sketch' } }),
      prop('LengthFwd', { name: 'Float', attrs: { value: '0' } }),
      prop('LengthRev', { name: 'Float', attrs: { value: '0' } }),
      prop('Dir', { name: 'Vector', attrs: { value: '0 0 1' } }),
      // shapeBrpFile reads properties.Shape.children[0].attributes.file —
      // the file attr must sit on prop()'s FIRST child level.
      prop('Shape', { name: 'Part', attrs: { file: 'PartShape1.brp' } }),
    ]);
    const v = translateObject(ext, (dep) => (dep === 'Sketch' ? 'sketch0' : undefined));
    expect(v).toMatchObject({ kind: 'translated', reason: 'shape-asset' });
    if (v.kind === 'translated') {
      expect(v.calls[0]).toMatchObject({ op: 'cad.import_brep', params: { asset: 'PartShape1' } });
    }
  });

  it('GOTCHA: zero-length Extrusion WITHOUT a frozen Shape still bakes as extrusion-zero-length', () => {
    const ext = obj('Part::Extrusion', 'Ext', [
      prop('Base', { name: 'Link', attrs: { value: 'Sketch' } }),
      prop('LengthFwd', { name: 'Float', attrs: { value: '0' } }),
      prop('LengthRev', { name: 'Float', attrs: { value: '0' } }),
      prop('Dir', { name: 'Vector', attrs: { value: '0 0 1' } }),
    ]);
    const v = translateObject(ext, (dep) => (dep === 'Sketch' ? 'sketch0' : undefined));
    expect(v).toMatchObject({ kind: 'baked', reason: 'extrusion-zero-length' });
  });

  it('GOTCHA: old-format Part::Extrusion has no Length — |Dir| IS the extrusion vector', () => {
    // Wrong (legacy) reading: Length missing → len 0 → zero vector.
    // Correct: Dir itself is the extrude vector (Flat Bar truth: vol
    // 162500 = 130×25×50 with Dir=(0,0,50), no Length).
    const ext = obj('Part::Extrusion', 'Ext', [
      prop('Base', { name: 'Link', attrs: { value: 'Sketch' } }),
      prop('Dir', { name: 'Vector', attrs: { value: '0 0 50' } }),
    ]);
    const v = translateObject(ext, (dep) => (dep === 'Sketch' ? 'sketch0' : undefined));
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(v.calls[0]!.literals).toEqual([[0, 0, 50]]);
    }
  });

  // GOTCHA (E4 corpus 2026-09-24): FCStd serializes App::PropertyVector as
  // <PropertyVector valueX=… valueY=… valueZ=…/> child element, NOT the
  // value="x y z" attribute form. propVec reads value="…"; propVecXYZ reads
  // valueX/Y/Z. The old-format Dir (no LengthFwd/LengthRev/Length) must use
  // propVecXYZ first, else Dir falls back to [0,0,1] default → extrude len 1
  // instead of |Dir|. This caused 918 E4 zero-vector runs to remain unfixed
  // after P0-4 because the single-test used value="0 0 50" (wrong form).
  it('GOTCHA: Part::Extrusion Dir uses valueX/valueY/valueZ child-element form', () => {
    const ext = obj('Part::Extrusion', 'Ext', [
      prop('Base', { name: 'Link', attrs: { value: 'Sketch' } }),
      prop('Dir', { name: 'PropertyVector', attrs: { valueX: '0', valueY: '0', valueZ: '50' } }),
    ]);
    const v = translateObject(ext, (dep) => (dep === 'Sketch' ? 'sketch0' : undefined));
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(v.calls[0]!.literals).toEqual([[0, 0, 50]]);
    }
  });

  // GOTCHA (W2, 2026-09-27, Shutter "Double doors with shutters and trim"):
  // Part::Extrusion with a rotated-sketch base. codegen emits `cad.profile`
  // faces in the SKETCH-LOCAL frame (M8.3), but this branch fed the GLOBAL
  // `Dir` to cad.extrude — with Sketch199 on XZ (Q=(0.7071,0,0,0.7071)) and
  // Dir=(0,-10,0), the sweep direction lay IN the profile plane → a
  // zero-area degenerate solid whose role classification then failed
  // downstream (`edgeRef: adjacent face ordinal 7 has no role lineage`).
  // Wrong usage: extrude the global dir as-is. Correct usage: rotate the
  // global dir into the sketch frame (Rᵀ·dir) first — here (0,-10,0) global
  // becomes (0,0,10) local (the sketch normal).
  it('GOTCHA: Part::Extrusion rotates global Dir into a rotated sketch frame (Rᵀ)', () => {
    const sketch = obj('Sketcher::SketchObject', 'Sketch199', [
      prop('Placement', {
        name: 'PropertyPlacement',
        attrs: { Px: '0', Py: '0', Pz: '0', Q0: '0.707106781187', Q1: '0', Q2: '0', Q3: '0.707106781187' },
      }),
    ]);
    const ext = obj('Part::Extrusion', 'Extrude_Sketch199', [
      prop('Base', { name: 'Link', attrs: { value: 'Sketch199' } }),
      prop('Dir', { name: 'PropertyVector', attrs: { valueX: '0', valueY: '-10', valueZ: '0' } }),
    ]);
    const v = translateObject(ext, (dep) => (dep === 'Sketch199' ? 'sk199' : undefined), [sketch, ext]);
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      // global (0,-10,0) → sketch-local (0,0,10): extrude along the sketch
      // normal, not within its plane. (closeTo: 0.7071² is not bit-exact.)
      const lit = v.calls[0]!.literals![0] as number[];
      expect(Math.abs(lit[0]!)).toBeLessThan(1e-9);
      expect(Math.abs(lit[1]!)).toBeLessThan(1e-9);
      expect(lit[2]!).toBeCloseTo(10, 9);
    }
  });

  // The rotation must NOT apply to non-sketch bases (solids already live in
  // the global frame) nor to identity-placed sketches.
  it('keeps global Dir for non-sketch and identity-sketch Part::Extrusion bases', () => {
    const solidBase = obj('Part::Feature', 'Slab', []);
    const extSolid = obj('Part::Extrusion', 'Ext1', [
      prop('Base', { name: 'Link', attrs: { value: 'Slab' } }),
      prop('Dir', { name: 'PropertyVector', attrs: { valueX: '0', valueY: '-10', valueZ: '0' } }),
    ]);
    const v1 = translateObject(extSolid, (dep) => (dep === 'Slab' ? 'slab' : undefined), [solidBase, extSolid]);
    expect(v1.kind).toBe('translated');
    if (v1.kind === 'translated') expect(v1.calls[0]!.literals).toEqual([[0, -10, 0]]);

    const idSketch = obj('Sketcher::SketchObject', 'S0', []);
    const extId = obj('Part::Extrusion', 'Ext2', [
      prop('Base', { name: 'Link', attrs: { value: 'S0' } }),
      prop('Dir', { name: 'PropertyVector', attrs: { valueX: '0', valueY: '-10', valueZ: '0' } }),
    ]);
    const v2 = translateObject(extId, (dep) => (dep === 'S0' ? 's0' : undefined), [idSketch, extId]);
    expect(v2.kind).toBe('translated');
    if (v2.kind === 'translated') expect(v2.calls[0]!.literals).toEqual([[0, -10, 0]]);
  });

  it('normalizes Dir and applies Reversed for new-format Part::Extrusion', () => {
    const ext = obj('Part::Extrusion', 'Ext', [
      prop('Base', { name: 'Link', attrs: { value: 'Sketch' } }),
      prop('LengthFwd', { name: 'Float', attrs: { value: '10' } }),
      prop('Dir', { name: 'Vector', attrs: { value: '0 3 4' } }),
      prop('Reversed', { name: 'Bool', attrs: { value: 'true' } }),
    ]);
    const v = translateObject(ext, (dep) => (dep === 'Sketch' ? 'sketch0' : undefined));
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      // Reversed with no LengthRev → extrude 10 backwards along unit Dir.
      expect(v.calls[0]!.literals).toEqual([[0, -6, -8]]);
    }
  });

  it('bakes TaperAngle≠0 Part::Extrusion with an explicit reason (no silent ignore)', () => {
    const ext = obj('Part::Extrusion', 'Ext', [
      prop('Base', { name: 'Link', attrs: { value: 'Sketch' } }),
      prop('LengthFwd', { name: 'Float', attrs: { value: '50' } }),
      prop('Dir', { name: 'Vector', attrs: { value: '0 0 1' } }),
      prop('TaperAngle', { name: 'Float', attrs: { value: '5' } }),
    ]);
    const v = translateObject(ext, (dep) => (dep === 'Sketch' ? 'sketch0' : undefined));
    expect(v).toMatchObject({ kind: 'baked', reason: 'extrusion-taper-unsupported' });
  });

  it('GOTCHA: symmetric new-format Extrusion splits LengthFwd in half on each side and unions the two prisms', () => {
    const ext = obj('Part::Extrusion', 'Ext', [
      prop('Base', { name: 'Link', attrs: { value: 'Sketch' } }),
      prop('LengthFwd', { name: 'Float', attrs: { value: '20' } }),
      prop('Dir', { name: 'Vector', attrs: { value: '0 0 1' } }),
      prop('Symmetric', { name: 'Bool', attrs: { value: 'true' } }),
    ]);
    const v = translateObject(ext, (dep) => (dep === 'Sketch' ? 'sketch0' : undefined));
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(v.calls).toHaveLength(3);
      // FreeCAD symmetric extrusion: total length LengthFwd split ±LengthFwd/2.
      expect(v.calls[0]!.literals).toEqual([[0, 0, 10]]);
      expect(v.calls[1]!.literals).toEqual([[0, 0, -10]]);
      expect(v.calls[2]!.op).toBe('cad.union');
    }
  });

  // GOTCHA (P1-1b, corpus 2026-09-23): Pocket Midplane was baked as
  // `pocket-midplane-unsupported` (30-file bucket + blocked Sprocket z08).
  // Symmetric cut = two half-prisms fused then subtracted (same construction
  // as the Pad midplane branch).
  it('translates Pocket Midplane as symmetric ±len/2 prisms unioned then subtracted', () => {
    const pocket = obj('PartDesign::Pocket', 'Pocket', [
      prop('Profile', { name: 'Link', attrs: { value: 'Sketch001' } }),
      prop('Length', { name: 'Float', attrs: { value: '8' } }),
      prop('BaseFeature', { name: 'Link', attrs: { value: 'Pad' } }),
      prop('Midplane', { name: 'Bool', attrs: { value: 'true' } }),
    ]);
    const v = translateObject(pocket, (dep) => (dep === 'Sketch001' ? 'Sketch001' : dep === 'Pad' ? 'Pad' : undefined));
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      // G-BOX：对称双向改单条 {length:4, backwardLength:4}（无相触缝）。
      expect(v.calls).toHaveLength(2);
      expect(v.calls[0]!.op).toBe('cad.extrude');
      expect(v.calls[0]!.params).toEqual({ length: 4, backwardLength: 4 });
      expect(v.calls[1]!.op).toBe('cad.subtract');
      expect(v.calls[1]!.inputs).toEqual(['::body-chain-base::', 'Pocket_cut']);
    }
  });

  // C3-D6 (2026-12-20, fixtures/bench): FC ≥1.1 的 `Two sides` 不是「两侧各 L」，
  // 而是**正向 Length、反向 Length2**（受控实测：合成圆轮廓 Pad L=10/L2=3 →
  // z∈[-3,+10]；Reversed=true → [-10,+3]）。旧实现忽略 Length2，L≠L2 时少伸
  // |L2−L|（freecad-1338adbf8b_reference Extrude8 L=1.5/L2=8.0 真值 z[-8,1.5]）。
  it('translates Pad Two sides as forward Length + backward Length2', () => {
    const pad = obj('PartDesign::Pad', 'Pad', [
      prop('Profile', { name: 'Link', attrs: { value: 'Sketch' } }),
      prop('Type', { name: 'Integer', attrs: { value: '0' } }),
      prop('SideType', { name: 'Integer', attrs: { value: '1' } }),
      prop('Length', { name: 'Float', attrs: { value: '1.5' } }),
      prop('Length2', { name: 'Float', attrs: { value: '8' } }),
      prop('Reversed', { name: 'Bool', attrs: { value: 'false' } }),
    ]);
    const v = translateObject(pad, (dep) => (dep === 'Sketch' ? 'sketch0' : undefined));
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      // G-BOX：单条双向棱柱 {length:1.5, backwardLength:8}。
      expect(v.calls).toHaveLength(1);
      expect(v.calls[0]!.op).toBe('cad.extrude');
      expect(v.calls[0]!.params).toEqual({ length: 1.5, backwardLength: 8 });
    }
  });

  it('swaps the two prisms when Pad Two sides is Reversed', () => {
    const pad = obj('PartDesign::Pad', 'Pad', [
      prop('Profile', { name: 'Link', attrs: { value: 'Sketch' } }),
      prop('Type', { name: 'Integer', attrs: { value: '0' } }),
      prop('SideType', { name: 'Integer', attrs: { value: '1' } }),
      prop('Length', { name: 'Float', attrs: { value: '10' } }),
      prop('Length2', { name: 'Float', attrs: { value: '3' } }),
      prop('Reversed', { name: 'Bool', attrs: { value: 'true' } }),
    ]);
    const v = translateObject(pad, (dep) => (dep === 'Sketch' ? 'sketch0' : undefined));
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      // rev ⇒ 端点 (-10,+3)，跨度和方向不变：length=3、backwardLength=10。
      expect(v.calls).toHaveLength(1);
      expect(v.calls[0]!.op).toBe('cad.extrude');
      expect(v.calls[0]!.params).toEqual({ length: 3, backwardLength: 10 });
    }
  });

  it('keeps Pocket Two sides mirroring the runtime emission (Length into material)', () => {
    const pocket = obj('PartDesign::Pocket', 'Pocket', [
      prop('Profile', { name: 'Link', attrs: { value: 'Sketch001' } }),
      prop('BaseFeature', { name: 'Link', attrs: { value: 'Pad' } }),
      prop('Type', { name: 'Integer', attrs: { value: '0' } }),
      prop('SideType', { name: 'Integer', attrs: { value: '1' } }),
      prop('Length', { name: 'Float', attrs: { value: '5' } }),
      prop('Length2', { name: 'Float', attrs: { value: '3' } }),
      prop('Reversed', { name: 'Bool', attrs: { value: 'false' } }),
    ]);
    const v = translateObject(pocket, (dep) => (dep === 'Sketch001' ? 'Sketch001' : dep === 'Pad' ? 'Pad' : undefined));
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      // Pocket d=-1：端点 (-5,+3) ⇒ 单条双向刀具体 {length:3, backwardLength:5}。
      expect(v.calls).toHaveLength(2);
      expect(v.calls[0]!.op).toBe('cad.extrude');
      expect(v.calls[0]!.params).toEqual({ length: 3, backwardLength: 5 });
      expect(v.calls[1]!.op).toBe('cad.subtract');
    }
  });

  // Gear Box（fixtures/qq/Gear Box.FCStd，2026-12-25）：旧版枚举 Type=4
  // （TwoLengths）的文件**没有 SideType**（FC≤1.0），Pocket 走 sideMode='one'
  // 把 Length2 整条丢掉——Body065 Pocket076 真值切 A×(80+110)=19.228M，
  // 候选只切 A×80=8.096M（体积差 11.13M，整个齿轮箱候选偏大）。
  it('Pocket Type=TwoLengths applies Length2 even without SideType (Gear Box Pocket076)', () => {
    const pocket = obj('PartDesign::Pocket', 'Pocket076', [
      prop('Profile', { name: 'Link', attrs: { value: 'Sketch121' } }),
      prop('BaseFeature', { name: 'Link', attrs: { value: 'Pad066' } }),
      prop('Type', { name: 'Integer', attrs: { value: '4' } }),
      prop('Length', { name: 'Float', attrs: { value: '80' } }),
      prop('Length2', { name: 'Float', attrs: { value: '110' } }),
      prop('Midplane', { name: 'Bool', attrs: { value: 'false' } }),
      prop('Reversed', { name: 'Bool', attrs: { value: 'false' } }),
    ]);
    const v = translateObject(pocket, (dep) => (dep === 'Sketch121' ? 'Sketch121' : dep === 'Pad066' ? 'Pad066' : undefined));
    expect(v.kind).toBe('translated');
    if (v.kind !== 'translated') return;
    // Pocket d=-1：端点 (-80, +110) ⇒ 单条双向刀具体 {length:110, backwardLength:80}。
    expect(v.calls.map((c) => c.op)).toEqual(['cad.extrude', 'cad.subtract']);
    expect(v.calls[0]!.params).toEqual({ length: 110, backwardLength: 80 });
  });

  // Gear Box Body065 Pocket077：ThroughAll+Midplane。旧双棱柱 union 在
  // y=-140.8446 处留 ~1e-5 厚残膜（低层 0.76 mm³、bbox ymin 外扩 34mm）；
  // 单条双向棱柱 + 提升 fuzzy（1e-4）后 bbox/体积与真值一致。哨兵行程由
  // bidirectionalPairExtrude 钳到 1e4（内核对 ≥1e5 深刀体在曲面目标上静默
  // 截断，见 BIDIRECTIONAL_SENTINEL_CLAMP）。
  it('emits single bidirectional clamped tool + raised fuzzy for Pocket ThroughAll (Gear Box Pocket077)', () => {
    const pocket = obj('PartDesign::Pocket', 'Pocket077', [
      prop('Profile', { name: 'Link', attrs: { value: 'Sketch122' } }),
      prop('BaseFeature', { name: 'Link', attrs: { value: 'Pocket076' } }),
      prop('Type', { name: 'Integer', attrs: { value: '1' } }),
      prop('Length', { name: 'Float', attrs: { value: '5' } }),
      prop('Midplane', { name: 'Bool', attrs: { value: 'true' } }),
      prop('Reversed', { name: 'Bool', attrs: { value: 'false' } }),
    ]);
    const v = translateObject(pocket, (dep) => (dep === 'Sketch122' ? 'Sketch122' : dep === 'Pocket076' ? 'Pocket076' : undefined));
    expect(v.kind).toBe('translated');
    if (v.kind !== 'translated') return;
    expect(v.calls.map((c) => c.op)).toEqual(['cad.extrude', 'cad.subtract']);
    expect(v.calls[0]!.params).toEqual({ length: 1e4, backwardLength: 1e4 });
    expect((v.calls[1]!.params as { fuzzyValue: number }).fuzzyValue).toBe(1e-4);
  });

  // library 033 Pocket010：ThroughAll 单向深哨兵（无 Midplane）。双向棱柱的
  // 相接缝不存在 ⇒ fuzzy 用精确档 1e-6：实测 worst 3.0e-8、体积差 6.6e-6 mm³
  // （1e-4 会把刀尖面放宽到相对面积差 1.3e-4，超 MATCH 线）。
  it('emits precise fuzzy for unidirectional ThroughAll sentinel (library 033 Pocket010)', () => {
    const pocket = obj('PartDesign::Pocket', 'Pocket010', [
      prop('Profile', { name: 'Link', attrs: { value: 'Sketch023' } }),
      prop('BaseFeature', { name: 'Link', attrs: { value: 'Pad011' } }),
      prop('Type', { name: 'Integer', attrs: { value: '1' } }),
      prop('Length', { name: 'Float', attrs: { value: '5' } }),
      prop('Midplane', { name: 'Bool', attrs: { value: 'false' } }),
      prop('Reversed', { name: 'Bool', attrs: { value: 'true' } }),
    ]);
    const v = translateObject(pocket, (dep) => (dep === 'Sketch023' ? 'Sketch023' : dep === 'Pad011' ? 'Pad011' : undefined));
    expect(v.kind).toBe('translated');
    if (v.kind !== 'translated') return;
    expect(v.calls.map((c) => c.op)).toEqual(['cad.extrude', 'cad.subtract']);
    // Reversed 单向哨兵：literals [[0,0,+1e6]]（codegen 结合草图法向发出
    // normal=-n、length=1e6 的贯穿刀）。
    expect(v.calls[0]!.literals).toEqual([[0, 0, 1e6]]);
    expect((v.calls[1]!.params as { fuzzyValue: number }).fuzzyValue).toBe(1e-6);
  });

  // 055 Body014 回归防护：内核对 ≥1e5 单向深刀体在曲面目标上静默截断
  // （1e5 半切、1e6 no-op），哨兵量级钳到 1e4；有限真实行程（<1e5）不动。
  it('clamps only sentinel-magnitude depths in bidirectional extrude (055 Pocket029 GOTCHA)', () => {
    const pad = obj('PartDesign::Pad', 'Pad', [
      prop('Profile', { name: 'Link', attrs: { value: 'Sketch' } }),
      prop('Type', { name: 'Integer', attrs: { value: '0' } }),
      prop('SideType', { name: 'Integer', attrs: { value: '1' } }),
      prop('Length', { name: 'Float', attrs: { value: '200000' } }),
      prop('Length2', { name: 'Float', attrs: { value: '100' } }),
      prop('Reversed', { name: 'Bool', attrs: { value: 'false' } }),
    ]);
    const v = translateObject(pad, (dep) => (dep === 'Sketch' ? 'sketch0' : undefined));
    expect(v.kind).toBe('translated');
    if (v.kind !== 'translated') return;
    expect(v.calls[0]!.params).toEqual({ length: 1e4, backwardLength: 100 });
  });

  it('keeps finite bidirectional depths below the sentinel threshold untouched', () => {
    const pad = obj('PartDesign::Pad', 'Pad', [
      prop('Profile', { name: 'Link', attrs: { value: 'Sketch' } }),
      prop('Type', { name: 'Integer', attrs: { value: '0' } }),
      prop('SideType', { name: 'Integer', attrs: { value: '1' } }),
      prop('Length', { name: 'Float', attrs: { value: '99999' } }),
      prop('Length2', { name: 'Float', attrs: { value: '100' } }),
      prop('Reversed', { name: 'Bool', attrs: { value: 'false' } }),
    ]);
    const v = translateObject(pad, (dep) => (dep === 'Sketch' ? 'sketch0' : undefined));
    expect(v.kind).toBe('translated');
    if (v.kind !== 'translated') return;
    expect(v.calls[0]!.params).toEqual({ length: 99999, backwardLength: 100 });
  });

  it('emits a single offset prism for Pad Type=TwoLengths when Length2 < 0 (Gear Box Pad085)', () => {
    const pad = obj('PartDesign::Pad', 'Pad085', [
      prop('Profile', { name: 'Link', attrs: { value: 'Sketch160' } }),
      prop('Type', { name: 'Integer', attrs: { value: '4' } }),
      prop('Length', { name: 'Float', attrs: { value: '80' } }),
      prop('Length2', { name: 'Float', attrs: { value: '-75' } }),
      prop('Midplane', { name: 'Bool', attrs: { value: 'false' } }),
      prop('Reversed', { name: 'Bool', attrs: { value: 'false' } }),
    ]);
    const v = translateObject(pad, (dep) => (dep === 'Sketch160' ? 'sketch0' : undefined));
    expect(v.kind).toBe('translated');
    if (v.kind !== 'translated') return;
    // 端点 (80, +75) 同侧 ⇒ 跨度 [75,80]，厚 5（真值 Pad085 只加 270mm³）。
    expect(v.calls.map((c) => c.op)).toEqual(['cad.extrude', 'cad.place']);
    expect(v.calls[0]!.literals).toEqual([[0, 0, 5]]);
    expect(v.calls[1]!.params).toEqual({ position: [0, 0, 75] });
    expect(v.calls[1]!.inputs).toEqual(['Pad085__ext']);
    expect(v.calls[1]!.out).toBe('Pad085');
  });

  // C3-D7 (2026-12-21, fixtures/bench)：`Two sides` 的 Length2 带符号，L2<0 ⇒
  // 真实跨度完全位于草图面一侧。旧发射 `[0,a]∪[0,b]` 恒含草图面（Pocket 过切、
  // Pad 多料；实测 bench：0280cda4fc Extrude3 真值 z∈[-55,-10] vs 旧发射
  // [-55,0]）。单次 cad.extrude 只能表达含 0 的区间 ⇒ 改发「厚度 T + 平移 lo」。
  it('emits a single offset prism for Pad Two sides when Length2 < 0 (same side)', () => {
    const pad = obj('PartDesign::Pad', 'Pad', [
      prop('Profile', { name: 'Link', attrs: { value: 'Sketch' } }),
      prop('Type', { name: 'Integer', attrs: { value: '0' } }),
      prop('SideType', { name: 'Integer', attrs: { value: '1' } }),
      prop('Length', { name: 'Float', attrs: { value: '14' } }),
      prop('Length2', { name: 'Float', attrs: { value: '-8' } }),
      prop('Reversed', { name: 'Bool', attrs: { value: 'true' } }),
    ]);
    const v = translateObject(pad, (dep) => (dep === 'Sketch' ? 'sketch0' : undefined));
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(v.calls).toHaveLength(2);
      // rev ⇒ 端点 (-14, -8) ⇒ 跨度 [-14,-8]，厚 6。
      expect(v.calls[0]!.op).toBe('cad.extrude');
      expect(v.calls[0]!.literals).toEqual([[0, 0, 6]]);
      expect(v.calls[1]!.op).toBe('cad.place');
      expect(v.calls[1]!.params).toEqual({ position: [0, 0, -14] });
      expect(v.calls[1]!.inputs).toEqual(['Pad__ext']);
      expect(v.calls[1]!.out).toBe('Pad');
    }
  });

  it('mirrors the same-side offset for Pocket (cut tool shifted off the sketch plane)', () => {
    const pocket = obj('PartDesign::Pocket', 'Pocket', [
      prop('Profile', { name: 'Link', attrs: { value: 'Sketch001' } }),
      prop('BaseFeature', { name: 'Link', attrs: { value: 'Pad' } }),
      prop('Type', { name: 'Integer', attrs: { value: '0' } }),
      prop('SideType', { name: 'Integer', attrs: { value: '1' } }),
      prop('Length', { name: 'Float', attrs: { value: '55' } }),
      prop('Length2', { name: 'Float', attrs: { value: '-10' } }),
      prop('Reversed', { name: 'Bool', attrs: { value: 'false' } }),
    ]);
    const v = translateObject(pocket, (dep) => (dep === 'Sketch001' ? 'Sketch001' : dep === 'Pad' ? 'Pad' : undefined));
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(v.calls).toHaveLength(3);
      // Pocket norev ⇒ 端点 (-55,-10) ⇒ 跨度 [-55,-10]，厚 45。
      expect(v.calls[0]!.literals).toEqual([[0, 0, 45]]);
      expect(v.calls[1]!.op).toBe('cad.place');
      expect(v.calls[1]!.params).toEqual({ position: [0, 0, -55] });
      expect(v.calls[2]!.op).toBe('cad.subtract');
      expect(v.calls[2]!.inputs).toEqual(['::body-chain-base::', 'Pocket_cut']);
    }
  });

  it('uses the WORLD normal for the same-side offset when the profile sketch carries its plane frame', () => {
    const pad = obj('PartDesign::Pad', 'Pad', [
      prop('Profile', { name: 'Link', attrs: { value: 'Sketch' } }),
      prop('Type', { name: 'Integer', attrs: { value: '0' } }),
      prop('SideType', { name: 'Integer', attrs: { value: '1' } }),
      prop('Length', { name: 'Float', attrs: { value: '10' } }),
      prop('Length2', { name: 'Float', attrs: { value: '-4' } }),
      prop('Reversed', { name: 'Bool', attrs: { value: 'false' } }),
    ]);
    // 草图平面法向 +X（绕 Y 轴 +90°），且该草图为 A3 参数化 frame carrier。
    const q: [number, number, number, number] = [0, Math.SQRT1_2, 0, Math.SQRT1_2];
    const placements = new Map<string, Placement>([
      ['Sketch', { p: [0, 0, 0], q }],
    ]);
    const v = translateObject(
      pad,
      (dep) => (dep === 'Sketch' ? 'sketch0' : undefined),
      undefined, // docObjects
      undefined, // shapeCarriers
      undefined, // brokenShapeAssets
      undefined, // filletEdgesData
      undefined, // mirrorPlanes
      undefined, // edgeRemaps
      new Set(['Sketch']), // frameCarrierSketchNames
      undefined, // partFeatureRebuilds
      undefined, // lookupVar
      undefined, // openSketchNames
      placements,
    );
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      // 端点 (+10,+4) ⇒ 跨度 [+4,+10]，厚 6；世界系偏移 = n*4 = [4,0,0]。
      expect(v.calls[0]!.literals).toEqual([[0, 0, 6]]);
      expect(v.calls[1]!.op).toBe('cad.place');
      const pos = (v.calls[1]!.params as { position: number[] }).position;
      expect(pos[0]).toBeCloseTo(4, 9);
      expect(pos[1]).toBeCloseTo(0, 9);
      expect(pos[2]).toBeCloseTo(0, 9);
    }
  });

  it('treats SideType=Symmetric as ±Length/2 regardless of Reversed', () => {
    const pad = obj('PartDesign::Pad', 'Pad', [
      prop('Profile', { name: 'Link', attrs: { value: 'Sketch' } }),
      prop('Type', { name: 'Integer', attrs: { value: '0' } }),
      prop('SideType', { name: 'Integer', attrs: { value: '2' } }),
      prop('Length', { name: 'Float', attrs: { value: '10' } }),
      prop('Length2', { name: 'Float', attrs: { value: '3' } }),
      prop('Reversed', { name: 'Bool', attrs: { value: 'true' } }),
    ]);
    const v = translateObject(pad, (dep) => (dep === 'Sketch' ? 'sketch0' : undefined));
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      // G-BOX：±L/2 改单条双向棱柱 {length:5, backwardLength:5}。
      expect(v.calls).toHaveLength(1);
      expect(v.calls[0]!.op).toBe('cad.extrude');
      expect(v.calls[0]!.params).toEqual({ length: 5, backwardLength: 5 });
    }
  });

  it('bidirectionalReach mirrors runtime single-prism only for numeric opposite pair; expr-bound pair stays two-prism', () => {
    // W3-2：edge-remap 重放必须与运行期发射走同一条路径。运行期 pair 若带
    // 参数表达式（082 Pad Length=<<Spreadsheet>>.L_dim），bidirectionalPairExtrude
    // 返回 undefined → 发射双棱柱；重放不能拿数值碰巧走单棱柱（拓扑域错位）。
    expect(bidirectionalReach({ a: { value: 5 }, b: { value: -5 } })).toEqual({ forward: 5, backward: 5 });
    expect(bidirectionalReach({ a: { value: 5, expr: '(p_L) / 2' }, b: { value: -5, expr: '-((p_L) / 2)' } })).toBeUndefined();
    expect(bidirectionalReach({ a: 1e6, b: -1e6 })).toEqual({ forward: 1e4, backward: 1e4 });
  });

  it('pocketCutDirSignOf: stored Direction parallel to sketch normal overrides default; Reversed flips', () => {
    const sketch = obj('Sketcher::SketchObject', 'Sketch', []);
    const pl: Placement = { p: [0, 0, 0], q: [0, 0, 0, 1] }; // normal +Z
    const dir = (z: string, reversed: boolean) => obj('PartDesign::Pocket', 'Pocket', [
      prop('Direction', { name: 'PropertyVector', attrs: { valueX: '0', valueY: '0', valueZ: z } }),
      prop('Reversed', { name: 'Bool', attrs: { value: reversed ? 'true' : 'false' } }),
    ]);
    expect(pocketCutDirSignOf(dir('1', false), sketch, pl)).toBe(1); // Direction=+normal
    expect(pocketCutDirSignOf(dir('-1', false), sketch, pl)).toBe(-1); // Direction=-normal
    expect(pocketCutDirSignOf(dir('1', true), sketch, pl)).toBe(-1);
    const noDir = obj('PartDesign::Pocket', 'Pocket', [prop('Reversed', { name: 'Bool', attrs: { value: 'false' } })]);
    expect(pocketCutDirSignOf(noDir, sketch, pl)).toBe(-1); // 默认 -normal
  });

  // GOTCHA (P3-1, corpus 2026-09-23): FreeCAD serializes Transformed features
  // with the patterned features in `Originals` (PropertyLinkList) — `Source`
  // only exists on some versions. Reading Source only baked 113+16+8 files
  // with polar/linear-pattern-missing-source.
  it('resolves LinearPattern source from Originals when Source is absent', () => {
    const pat = obj('PartDesign::LinearPattern', 'Pat', [
      prop('Occurrences', { name: 'Integer', attrs: { value: '4' } }),
      prop('Length', { name: 'Float', attrs: { value: '30' } }),
      prop('Direction', { name: 'LinkSub', attrs: { value: 'N_Axis' } }),
    ]);
    pat.properties.set('Originals', {
      name: 'Originals',
      type: 'App::PropertyLinkList',
      tagName: 'Property',
      children: [{
        name: 'LinkList', type: '', tagName: 'LinkList', children: [
          { name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value: 'Pocket' } },
        ], valueXml: '', valueText: '', attributes: { count: '1' },
      }],
      valueText: '',
      attributes: {},
    });
    const v = translateObject(pat, (dep) => (dep === 'Pocket' ? 'Pocket' : undefined));
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(v.calls[0]!.op).toBe('cad.linearPattern');
      expect(v.calls[0]!.inputs).toEqual(['Pocket']);
      expect(v.calls[0]!.literals).toEqual([expect.anything(), 4, 10]);
    }
  });

  it('translates PartDesign::Revolution around the body Z axis', () => {
    const rev = obj('PartDesign::Revolution', 'Rev', [
      prop('Profile', { name: 'Link', attrs: { value: 'Sketch' } }),
      prop('Angle', { name: 'Float', attrs: { value: '360' } }),
      prop('ReferenceAxis', { name: 'LinkSub', attrs: { value: 'Z_Axis' } }),
    ]);
    const v = translateObject(rev, (dep) => (dep === 'Sketch' ? 'sketch0' : undefined));
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(v.calls[0]!.op).toBe('cad.revolve');
      expect(v.calls[0]!.inputs).toEqual(['sketch0']);
      expect(v.calls[0]!.params).toMatchObject({ axis: [0, 0, 1], axisPoint: [0, 0, 0] });
    }
  });

  // R-REV（fixtures/library 079 Body009，2026-12-22）：FC 的 `Reversed` 反转
  // 扫掠方向；faijs revolve 无方向参数，等价于把轴取负。旧实现忽略该属性，
  // 180° 旋转特征落到镜像侧（体积相同、外廓镜像）。
  it('negates the revolve axis when PartDesign::Revolution is Reversed', () => {
    const rev = obj('PartDesign::Revolution', 'Rev', [
      prop('Profile', { name: 'Link', attrs: { value: 'Sketch' } }),
      prop('Angle', { name: 'Float', attrs: { value: '180' } }),
      prop('ReferenceAxis', { name: 'LinkSub', attrs: { value: 'V_Axis' } }),
      prop('Reversed', { name: 'Bool', attrs: { value: 'true' } }),
    ]);
    const v = translateObject(rev, (dep) => (dep === 'Sketch' ? 'sketch0' : undefined));
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(v.calls[0]!.op).toBe('cad.revolve');
      const p = v.calls[0]!.params as { axis: number[] };
      expect(p.axis.every((c) => c <= 0)).toBe(true);
      expect(p.axis).not.toEqual([0, 0, 1]);
    }
  });

  // A5 bake path（fixtures/library 036 Body010，2026-12-22）：`cad.profile`
  // 没有 `plane` 参数，轮廓面落在草图局部 XY 平面；codegen M8.3 之后只对
  // **特征结果**施一次草图 Placement。若把 `resolveAxisRef` 的世界系轴线直接
  // 交给 `cad.revolve`，剖面会在世界系的垂直平面上空转 →
  // `E_REVOLVE_ZERO_THICKNESS`（实测 036 Revolution004 volume=9.3e-13、bbox
  // z=0，整份 RUN-FAIL）。必须把轴线/支点反变换进草图局部系（localFrameRevolveAxis）。
  function sketchPlacement(
    px: number, py: number, pz: number,
    q0: number, q1: number, q2: number, q3: number,
  ): [string, FcstdProperty] {
    return ['Placement', {
      name: 'Placement', type: 'App::PropertyPlacement', tagName: 'Property',
      children: [{
        name: 'PropertyPlacement', type: '', tagName: 'PropertyPlacement',
        children: [], valueXml: '', valueText: '',
        attributes: { Px: String(px), Py: String(py), Pz: String(pz), Q0: String(q0), Q1: String(q1), Q2: String(q2), Q3: String(q3) },
      }],
      valueXml: '', attributes: {},
    }];
  }

  it('revolves in the sketch-local frame on the A5 bake path (036 Body010)', () => {
    // Rx(+90°)：R·[0,1,0] = [0,0,1]，即 V_Axis 的世界方向是 +Z，支点 = 草图原点。
    const sketch = obj('Sketcher::SketchObject', 'Sketch', [
      sketchPlacement(5, 7, 0, 0.7071067811865476, 0, 0, 0.7071067811865476),
    ]);
    const rev = obj('PartDesign::Revolution', 'Rev', [
      prop('Profile', { name: 'Link', attrs: { value: 'Sketch' } }),
      prop('Angle', { name: 'Float', attrs: { value: '360' } }),
      linkSubProp('ReferenceAxis', 'Sketch', ['V_Axis']),
    ]);
    const v = translateObject(rev, (dep) => (dep === 'Sketch' ? 'sketch0' : undefined), [sketch]);
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(v.calls[0]!.op).toBe('cad.revolve');
      // 局部化后应还原为草图自身的 V_Axis / 原点（Rᵀ·a、Rᵀ·(p−t)）。
      expect(v.calls[0]!.params).toMatchObject({ axis: [0, 1, 0], axisPoint: [0, 0, 0] });
      expect(v.calls[0]!.inputs).toEqual(['sketch0']);
    }
  });

  it('converts a Groove axis into the sketch-local frame as well', () => {
    const sketch = obj('Sketcher::SketchObject', 'Sketch', [
      sketchPlacement(5, 7, 0, 0.7071067811865476, 0, 0, 0.7071067811865476),
    ]);
    const groove = obj('PartDesign::Groove', 'Groove', [
      prop('Profile', { name: 'Link', attrs: { value: 'Sketch' } }),
      prop('BaseFeature', { name: 'Link', attrs: { value: 'Pad' } }),
      prop('Angle', { name: 'Float', attrs: { value: '360' } }),
      linkSubProp('ReferenceAxis', 'Sketch', ['V_Axis']),
    ]);
    const v = translateObject(
      groove,
      (dep) => (dep === 'Sketch' ? 'sketch0' : dep === 'Pad' ? 'pad0' : undefined),
      [sketch],
    );
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(v.calls.map((c) => c.op)).toEqual(['cad.revolve', 'cad.subtract']);
      expect(v.calls[0]!.params).toMatchObject({ axis: [0, 1, 0], axisPoint: [0, 0, 0] });
    }
  });

  it('leaves the world-space axis untouched for an A3 frame-carrier sketch', () => {
    // frameCarrierSketchNames：草图的平面已经烤进 `cad.createSketch({plane})`，
    // 轮廓本身就在世界系——这里绝不能再反变换一次（否则 M8.3 的 place 与
    // 局部轴叠加成二次变换）。
    const sketch = obj('Sketcher::SketchObject', 'Sketch', [
      sketchPlacement(5, 7, 0, 0.7071067811865476, 0, 0, 0.7071067811865476),
    ]);
    const rev = obj('PartDesign::Revolution', 'Rev', [
      prop('Profile', { name: 'Link', attrs: { value: 'Sketch' } }),
      prop('Angle', { name: 'Float', attrs: { value: '360' } }),
      linkSubProp('ReferenceAxis', 'Sketch', ['V_Axis']),
    ]);
    const v = translateObject(
      rev,
      (dep) => (dep === 'Sketch' ? 'sketch0' : undefined),
      [sketch],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      new Set(['Sketch']),
    );
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      const p = v.calls[0]!.params as { axis: number[]; axisPoint: number[] };
      expect(p.axis[0]).toBeCloseTo(0, 9);
      expect(p.axis[1]).toBeCloseTo(0, 9);
      expect(p.axis[2]).toBeCloseTo(1, 9);
      expect(p.axisPoint).toEqual([5, 7, 0]);
    }
  });

  it('keeps the axis when Reversed is false/absent', () => {
    const rev = obj('PartDesign::Revolution', 'Rev', [
      prop('Profile', { name: 'Link', attrs: { value: 'Sketch' } }),
      prop('Angle', { name: 'Float', attrs: { value: '360' } }),
      prop('ReferenceAxis', { name: 'LinkSub', attrs: { value: 'Z_Axis' } }),
      prop('Reversed', { name: 'Bool', attrs: { value: 'false' } }),
    ]);
    const v = translateObject(rev, (dep) => (dep === 'Sketch' ? 'sketch0' : undefined));
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(v.calls[0]!.params).toMatchObject({ axis: [0, 0, 1] });
    }
  });

  it('bakes Revolution referencing an edge/vertex axis (unsupported)', () => {
    const rev = obj('PartDesign::Revolution', 'Rev', [
      prop('Profile', { name: 'Link', attrs: { value: 'Sketch' } }),
      prop('Angle', { name: 'Float', attrs: { value: '360' } }),
      prop('ReferenceAxis', { name: 'LinkSub', attrs: { value: 'Edge1' } }),
    ]);
    const v = translateObject(rev, (dep) => (dep === 'Sketch' ? 'sketch0' : undefined));
    expect(v).toMatchObject({ kind: 'baked', reason: 'revolution-edge-axis-unsupported' });
  });

  // GOTCHA (P2-1, Mannequin_mp 2026-09-24): a Revolution with a VALID Profile
  // link whose target sketch was baked upstream (unsupported-geometry) used
  // to bake as `revolution-missing-profile` — a cascade lie (the link was
  // there). It must bake with `revolution-profile-baked-upstream:<name>` so
  // the report points at the upstream sketch, not at a phantom missing link.
  it('bakes Revolution whose profile was baked upstream with an explicit cascade reason', () => {
    const rev = obj('PartDesign::Revolution', 'Rev', [
      prop('Profile', { name: 'LinkSub', attrs: { value: 'Sketch061' } }),
      prop('Angle', { name: 'Angle', attrs: { value: '360' } }),
      prop('ReferenceAxis', { name: 'LinkSub', attrs: { value: 'Sketch061' } }),
    ]);
    const v = translateObject(rev, () => undefined);
    expect(v).toMatchObject({ kind: 'baked', reason: 'revolution-profile-baked-upstream:Sketch061' });
  });

  // GOTCHA (P2-2, Mannequin_mp 2026-09-24): PartDesign::Groove was NOT in the
  // whitelist, so all 26 Grooves silently fell to preservedOnly — never even
  // reaching the translate layer. Groove = Revolution + subtract.
  it('translates PartDesign::Groove as revolve + subtract from base', () => {
    const groove = obj('PartDesign::Groove', 'Groove', [
      prop('Profile', { name: 'LinkSub', attrs: { value: 'Sketch' } }),
      prop('BaseFeature', { name: 'Link', attrs: { value: 'Pad' } }),
      prop('Angle', { name: 'Angle', attrs: { value: '360' } }),
      prop('ReferenceAxis', { name: 'LinkSub', attrs: { value: 'Z_Axis' } }),
    ]);
    const v = translateObject(groove, (dep) => (dep === 'Sketch' ? 'Sketch' : dep === 'Pad' ? 'Pad' : undefined));
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(v.calls).toHaveLength(2);
      expect(v.calls[0]!.op).toBe('cad.revolve');
      expect(v.calls[0]!.params).toMatchObject({ axis: [0, 0, 1], axisPoint: [0, 0, 0] });
      expect(v.calls[1]!.op).toBe('cad.subtract');
      expect(v.calls[1]!.inputs).toEqual(['::body-chain-base::', 'Groove_groove']);
    }
  });

  it('bakes Groove missing its base feature with an explicit reason', () => {
    const groove = obj('PartDesign::Groove', 'Groove', [
      prop('Profile', { name: 'LinkSub', attrs: { value: 'Sketch' } }),
      prop('Angle', { name: 'Angle', attrs: { value: '360' } }),
      prop('ReferenceAxis', { name: 'LinkSub', attrs: { value: 'Z_Axis' } }),
    ]);
    const v = translateObject(groove, (dep) => (dep === 'Sketch' ? 'sketch0' : undefined));
    expect(v).toMatchObject({ kind: 'baked', reason: 'groove-missing-base' });
  });

  it('translates Pocket as extrude + subtract from base', () => {
    const pocket = obj('PartDesign::Pocket', 'Pocket', [
      prop('Profile', { name: 'Link', attrs: { value: 'Sketch001' } }),
      prop('Length', { name: 'Float', attrs: { value: '5' } }),
      prop('BaseFeature', { name: 'Link', attrs: { value: 'Pad' } }),
      prop('Reversed', { name: 'Bool', attrs: { value: 'false' } }),
      prop('Midplane', { name: 'Bool', attrs: { value: 'false' } }),
    ]);
    const v = translateObject(pocket, (dep) => (dep === 'Sketch001' ? 'Sketch001' : dep === 'Pad' ? 'Pad' : undefined));
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(v.calls.length).toBe(2);
      expect(v.calls[1]!.op).toBe('cad.subtract');
      expect(v.calls[1]!.inputs).toEqual(['::body-chain-base::', 'Pocket_cut']);
    }
  });

  it('GOTCHA (hole_puzzle corpus 2026-09-20): Pocket WITHOUT a BaseFeature property must NOT be a dependency gap — codegen resolves the base from the Body chain', () => {
    // FreeCAD 0.20+ PartDesign files routinely omit BaseFeature on interior
    // features: the base is implied by the Body's feature order (chain head).
    // hole_puzzle has 9 Pockets, ALL without BaseFeature — every one gapped
    // with pocket-missing-dependency even though their Profile sketches were
    // translated + solved. The translator must treat a missing BaseFeature
    // property as "no explicit base" (kind of translated), NOT as a missing
    // dependency; codegen then retargets the subtract at the chain head.
    const pocket = obj('PartDesign::Pocket', 'Pocket', [
      prop('Profile', { name: 'Link', attrs: { value: 'Sketch001' } }),
      prop('Length', { name: 'Float', attrs: { value: '5' } }),
      prop('Reversed', { name: 'Bool', attrs: { value: 'true' } }),
      prop('Midplane', { name: 'Bool', attrs: { value: 'false' } }),
    ]);
    const v = translateObject(pocket, (dep) => (dep === 'Sketch001' ? 'Sketch001' : undefined));
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(v.calls.length).toBe(2);
      expect(v.calls[1]!.op).toBe('cad.subtract');
      // the subtract's base input must carry the chain-head marker so codegen
      // can retarget it; it must NOT be the profile var
      expect(v.calls[1]!.inputs[0]).not.toBe('sketch1');
    }
  });

  it('Pocket with a BaseFeature property whose target is unresolvable is STILL a gap (explicit base must resolve)', () => {
    const pocket = obj('PartDesign::Pocket', 'Pocket', [
      prop('Profile', { name: 'Link', attrs: { value: 'Sketch001' } }),
      prop('Length', { name: 'Float', attrs: { value: '5' } }),
      prop('BaseFeature', { name: 'Link', attrs: { value: 'Ghost' } }),
    ]);
    const v = translateObject(pocket, (dep) => (dep === 'Sketch001' ? 'Sketch001' : undefined));
    expect(v).toMatchObject({ kind: 'baked', reason: 'pocket-missing-dependency' });
  });

  it('GOTCHA (hole_puzzle corpus 2026-09-20): Pocket Type=ThroughAll translates like Length with a deep prism, not a gap', () => {
    // ThroughAll means "cut through the whole base" — FreeCAD truncates the
    // prism against the base solid, so a depth larger than the base bbox is
    // safe. The corpus CAM demo parts (hole_puzzle ×9, motor_mount_inch ×2,
    // strange_part_with_holes ×2) use ThroughAll exclusively; without this
    // they gap with pocket-type-ThroughAll-unsupported.
    const pocket = obj('PartDesign::Pocket', 'Pocket', [
      prop('Profile', { name: 'Link', attrs: { value: 'Sketch001' } }),
      prop('Type', { name: 'String', attrs: { value: 'ThroughAll' } }),
      prop('BaseFeature', { name: 'Link', attrs: { value: 'Pad' } }),
      prop('Reversed', { name: 'Bool', attrs: { value: 'true' } }),
    ]);
    const v = translateObject(pocket, (dep) => (dep === 'Sketch001' ? 'Sketch001' : dep === 'Pad' ? 'Pad' : undefined));
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(v.calls.length).toBe(2);
      expect(v.calls[0]!.op).toBe('cad.extrude');
      // the through prism must be deep in the cut direction (Reversed → +Z)
      const lit = v.calls[0]!.literals?.[0];
      expect((lit as number[])?.[2]).toBeGreaterThan(0);
      expect(v.calls[1]!.op).toBe('cad.subtract');
      expect(v.calls[1]!.inputs).toEqual(['::body-chain-base::', 'Pocket_cut']);
    }
  });

  it('bakes Python-feature types with reason', () => {
    const py = obj('Part::FeaturePython', 'Py1', []);
    const v = translateObject(py, () => undefined);
    expect(v.kind).toBe('baked');
    if (v.kind === 'baked') expect(v.reason).toContain('type-not-whitelisted');
  });
});

describe('M4.6b UpToFace datum-plane (extrude-upto-face §4.3-C1)', () => {
  // PadTest Pad001 geometry: sketch normal = +X, datum plane is TILTED
  // (normal ≈ [0.705, 0.071, 0.705]); the signed distance to it along the
  // sketch normal is +10 (the naive (Δp·dir) form wrongly yields −50).
  function placementProp(px: number, py: number, pz: number, q0: number, q1: number, q2: number, q3: number): [string, FcstdProperty] {
    return ['Placement', {
      name: 'Placement', type: 'App::PropertyPlacement', tagName: 'Property',
      children: [{ name: 'PropertyPlacement', type: '', tagName: 'PropertyPlacement', children: [], valueXml: '', valueText: '', attributes: { Px: String(px), Py: String(py), Pz: String(pz), Q0: String(q0), Q1: String(q1), Q2: String(q2), Q3: String(q3) } }],
      valueText: '', attributes: {},
    }];
  }
  function linkProp(name: string, target: string): [string, FcstdProperty] {
    return [name, {
      name, type: 'App::PropertyLink', tagName: 'Property',
      children: [{ name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value: target } }],
      valueText: '', attributes: {},
    }];
  }
  // App::PropertyEnumeration as a `[name, prop]` tuple (NOT a bare object —
  // `obj()` does `new Map(props)`, so a bare object is silently dropped and
  // featureTypeOf falls back to the Length default).
  function enumProp(name: string, value: string): [string, FcstdProperty] {
    return [name, {
      name, type: 'App::PropertyEnumeration', tagName: 'Property',
      children: [{ name: 'Integer', type: '', tagName: 'Integer', children: [], valueXml: '', valueText: '', attributes: { value } }],
      valueText: '', attributes: {},
    }];
  }
  const datumPlane = obj('PartDesign::Plane', 'DatumPlane', [placementProp(-40, 100, 50, -0.038192735828, 0.381927358277, 0, 0.923402841629)]);
  const sketch001 = obj('Sketcher::SketchObject', 'Sketch001', [placementProp(10, 0, 0, 0, 0.707106781187, 0, 0.707106781187)]);
  const pad001 = obj('PartDesign::Pad', 'Pad001', [
    linkProp('Profile', 'Sketch001'),
    enumProp('Type', '3'),
    linkSubProp('UpToFace', 'DatumPlane', ['Plane']),
  ]);

  it('translates UpToFace→datum plane as cad.extrude with an explicit plane target (tilted-datum GOTCHA)', () => {
    const v = translateObject(pad001, (dep) => (dep === 'Sketch001' ? 'sketch0' : undefined), [pad001, datumPlane, sketch001]);
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      const call = v.calls[0]!;
      expect(call.op).toBe('cad.extrude');
      expect(call.inputs).toEqual(['sketch0']);
      // GOTCHA (PadTest V6): a TILTED datum plane must NOT become a fixed
      // length (flat top disc 1874.83 vs truth slanted 4860.42) — it becomes
      // an explicit plane target; the kernel half-space cut yields the slant.
      // The plane is expressed in SKETCH-LOCAL coords (extrude frame).
      const upTo = (call.params as { upTo?: { plane?: { point: number[]; normal: number[] } } }).upTo;
      expect(upTo?.plane).toBeDefined();
      // GOTCHA: the sketch origin is NOT on the tilted datum plane (signed
      // distance along local +Z is t = 10, the old flat-length value). Any
      // point ON the plane is valid for a plane spec — verify semantics via
      // the axis intersection: t = (point·n)/n[2] must be +10.
      const pt = upTo!.plane!.point!;
      const n = upTo!.plane!.normal!;
      expect(Math.hypot(n[0]!, n[1]!, n[2]!)).toBeCloseTo(1, 6);
      expect(n[2]!).toBeGreaterThan(0);
      const t = (pt[0]! * n[0]! + pt[1]! * n[1]! + pt[2]! * n[2]!) / n[2]!;
      expect(t).toBeCloseTo(10, 3);
      expect(v.reason).toBe('uptoface-via-datum-plane-distance');
    }
  });

  it('bakes with uptoface-datum-plane-parallel when the datum plane is parallel to the extrude dir', () => {
    // datum plane normal = +Y, sketch normal = +X → dir·n = 0
    const parallelPlane = obj('PartDesign::Plane', 'DatumPlane', [placementProp(0, 0, 0, -0.707106781187, 0, 0, 0.707106781187)]);
    const p = obj('PartDesign::Pad', 'Pad001', [
      linkProp('Profile', 'Sketch001'),
      enumProp('Type', '3'),
      linkSubProp('UpToFace', 'DatumPlane', ['Plane']),
    ]);
    const v = translateObject(p, (dep) => (dep === 'Sketch001' ? 'sketch0' : undefined), [p, parallelPlane, sketch001]);
    expect(v).toMatchObject({ kind: 'baked', reason: 'uptoface-datum-plane-parallel' });
  });

  it('bakes with uptoface-solid-face-unsupported when the UpToFace target is a solid, not a datum plane', () => {
    const solid = obj('PartDesign::Pad', 'OtherPad', []);
    const p = obj('PartDesign::Pad', 'Pad001', [
      linkProp('Profile', 'Sketch001'),
      enumProp('Type', '3'),
      linkSubProp('UpToFace', 'OtherPad', ['Face1']),
    ]);
    const v = translateObject(p, (dep) => (dep === 'Sketch001' ? 'sketch0' : undefined), [p, solid, sketch001]);
    expect(v).toMatchObject({ kind: 'baked', reason: 'uptoface-solid-face-unsupported' });
  });
});

describe('M4.6c Pad UpToLast/UpToFirst (extrude-upto-face §4.3-C2)', () => {
  // Helpers (kept local; M4.6b defines its own copies).
  function linkProp(name: string, target: string): [string, FcstdProperty] {
    return [name, {
      name, type: 'App::PropertyLink', tagName: 'Property',
      children: [{ name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value: target } }],
      valueText: '', attributes: {},
    }];
  }
  function enumProp(name: string, value: string): [string, FcstdProperty] {
    return [name, {
      name, type: 'App::PropertyEnumeration', tagName: 'Property',
      children: [{ name: 'Integer', type: '', tagName: 'Integer', children: [], valueXml: '', valueText: '', attributes: { value } }],
      valueText: '', attributes: {},
    }];
  }

  it('translates Pad UpToLast as cad.extrude upTo:"last" with baseFeature ref', () => {
    const base = obj('PartDesign::Pad', 'BasePad', [enumProp('Type', '0'), linkProp('Profile', 'Sketch0')]);
    const pad = obj('PartDesign::Pad', 'Pad002', [
      linkProp('Profile', 'Sketch001'),
      linkProp('BaseFeature', 'BasePad'),
      enumProp('Type', '1'),
    ]);
    const v = translateObject(
      pad,
      (dep) => (dep === 'Sketch001' ? 'sketch0' : dep === 'BasePad' ? 'base0' : undefined),
      [pad, base],
    );
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      const call = v.calls[0]!;
      expect(call.op).toBe('cad.extrude');
      expect(call.inputs).toEqual(['sketch0']);
      expect(call.params.upTo).toBe('last');
      const bf = call.params.baseFeature;
      expect(isJsExpr(bf) ? bf.__jsExpr : bf).toBe('base0');
      expect(v.reason).toBe('pad-UpToLast-via-baseFeature');
    }
  });

  // C3-D4 (2026-12-20, bench)：FreeCAD 的 UpToFirst/UpToLast 语义是「沿拉伸
  // 方向遇到的第 1 / 最后 1 个面」，内核 `'first'`/`'last'` 则是以 base bbox
  // 中心为原点的近/远端面。轮廓面贴 base 边界时（bench 里从表面入刀的典型
  // 情形），`'first'` 的截断面落在轮廓面上 ⇒ 切深≈0，所以 UpToFirst 改发
  // `'next'`（实测 9a876c182b Extrude2 真值切深=整块 70）。UpToLast 仍是
  // `'last'`——两种语义在「最远面」上一致。
  it('translates Pad UpToFirst as cad.extrude upTo:"next" (C3-D4)', () => {
    const base = obj('PartDesign::Pad', 'BasePad', [enumProp('Type', '0'), linkProp('Profile', 'Sketch0')]);
    const pad = obj('PartDesign::Pad', 'Pad001', [
      linkProp('Profile', 'Sketch001'),
      linkProp('BaseFeature', 'BasePad'),
      enumProp('Type', '2'),
    ]);
    const v = translateObject(
      pad,
      (dep) => (dep === 'Sketch001' ? 'sketch0' : dep === 'BasePad' ? 'base0' : undefined),
      [pad, base],
    );
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      const call = v.calls[0]!;
      expect(call.op).toBe('cad.extrude');
      expect(call.params.upTo).toBe('next');
      const bf = call.params.baseFeature;
      expect(isJsExpr(bf) ? bf.__jsExpr : bf).toBe('base0');
      expect(v.reason).toBe('pad-UpToFirst-via-baseFeature');
    }
  });

  it('bakes UpToLast/UpToFirst without a resolvable BaseFeature (no silent fallback)', () => {
    const pad = obj('PartDesign::Pad', 'Pad002', [
      linkProp('Profile', 'Sketch001'),
      enumProp('Type', '1'),
    ]);
    const v = translateObject(pad, (dep) => (dep === 'Sketch001' ? 'sketch0' : undefined), [pad]);
    expect(v).toMatchObject({ kind: 'baked', reason: 'pad-upTo-missing-base' });
  });
});

describe('M4.6d Pad UpToFace solid-face (extrude-upto-face §4.3-C2.2)', () => {
  // Helpers (kept local; M4.6b/M4.6c define their own copies).
  function linkProp(name: string, target: string): [string, FcstdProperty] {
    return [name, {
      name, type: 'App::PropertyLink', tagName: 'Property',
      children: [{ name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value: target } }],
      valueText: '', attributes: {},
    }];
  }
  function enumProp(name: string, value: string): [string, FcstdProperty] {
    return [name, {
      name, type: 'App::PropertyEnumeration', tagName: 'Property',
      children: [{ name: 'Integer', type: '', tagName: 'Integer', children: [], valueXml: '', valueText: '', attributes: { value } }],
      valueText: '', attributes: {},
    }];
  }
  // linkSubProp is module-level (defined near the top of this file).

  it('translates Pad UpToFace solid-face as cad.extrude upTo: cad.faceRef(targetVar, N)', () => {
    const target = obj('PartDesign::Pad', 'OtherPad', [enumProp('Type', '0'), linkProp('Profile', 'Sketch0')]);
    const pad = obj('PartDesign::Pad', 'Pad001', [
      linkProp('Profile', 'Sketch001'),
      enumProp('Type', '3'),
      linkSubProp('UpToFace', 'OtherPad', ['Face3']),
    ]);
    const v = translateObject(
      pad,
      (dep) => (dep === 'Sketch001' ? 'sketch0' : dep === 'OtherPad' ? 'other0' : undefined),
      [pad, target],
    );
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      const call = v.calls[0]!;
      expect(call.op).toBe('cad.extrude');
      expect(call.inputs).toEqual(['sketch0']);
      // FaceN ordinal passes through verbatim into the faceRef argument;
      // faceRef's enum order is calibrated to FreeCAD's FaceN (plan R-A).
      const upTo = call.params.upTo;
      expect(isTopoRefExpr(upTo) ? renderTopoRef(upTo) : upTo).toBe('cad.faces(other0).nth(2, { kernel: \'occt\' })');
      expect(v.reason).toBe('uptoface-via-faceRef');
    }
  });

  it('bakes uptoface-sub-unparseable when the sub is not a plain FaceN reference', () => {
    // FreeCAD TNaming-modified face names (e.g. "Face__20f_...") are not a
    // stable ordinal → explicit bake, never guess.
    const target = obj('PartDesign::Pad', 'OtherPad', []);
    const pad = obj('PartDesign::Pad', 'Pad001', [
      linkProp('Profile', 'Sketch001'),
      enumProp('Type', '3'),
      linkSubProp('UpToFace', 'OtherPad', ['Face__20f_']),
    ]);
    const v = translateObject(
      pad,
      (dep) => (dep === 'Sketch001' ? 'sketch0' : dep === 'OtherPad' ? 'other0' : undefined),
      [pad, target],
    );
    expect(v).toMatchObject({ kind: 'baked', reason: 'uptoface-sub-unparseable' });
  });

  it('still bakes uptoface-solid-face-unsupported when the target var is unresolvable', () => {
    // regression: target is a solid but its var cannot be resolved → bake the
    // same reason as before C2.2 (no silent faceRef against an unknown shape).
    const solid = obj('PartDesign::Pad', 'OtherPad', []);
    const pad = obj('PartDesign::Pad', 'Pad001', [
      linkProp('Profile', 'Sketch001'),
      enumProp('Type', '3'),
      linkSubProp('UpToFace', 'OtherPad', ['Face1']),
    ]);
    const v = translateObject(pad, (dep) => (dep === 'Sketch001' ? 'sketch0' : undefined), [pad, solid]);
    expect(v).toMatchObject({ kind: 'baked', reason: 'uptoface-solid-face-unsupported' });
  });
});

describe('M4.7 patterns (LinearPattern / PolarPattern)', () => {
  it('translates LinearPattern over a source with axis + spacing', () => {
    const lp = obj('PartDesign::LinearPattern', 'LP', [
      prop('Source', { name: 'Link', attrs: { value: 'Pad' } }),
      prop('Direction', { name: 'LinkSub', attrs: { value: 'X_Axis' } }),
      prop('Length', { name: 'Float', attrs: { value: '20' } }),
      prop('Occurrences', { name: 'Integer', attrs: { value: '3' } }),
    ]);
    const v = translateObject(lp, (dep) => (dep === 'Pad' ? 'Pad' : undefined));
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(v.calls[0]!.op).toBe('cad.linearPattern');
      expect(v.calls[0]!.inputs).toEqual(['Pad']);
      // X axis, count 3, spacing = length/(occ-1) = 20/2 = 10
      expect(v.calls[0]!.literals).toEqual([[1, 0, 0], 3, 10]);
    }
  });

  // fixtures/bench 81ef58aebd 实测：FC `Reversed=true` 把阵列方向整体取反
  // （truth 第二份 bb x[-20,0]，即 −Direction 侧）。旧实现从不读该属性，
  // 副本落在 +40 悬空（solids 1→2、bboxMaxDiff=40）。
  it('negates the direction when LinearPattern Reversed is set', () => {
    const lp = obj('PartDesign::LinearPattern', 'LP', [
      prop('Source', { name: 'Link', attrs: { value: 'Pad' } }),
      prop('Direction', { name: 'LinkSub', attrs: { value: 'X_Axis' } }),
      prop('Length', { name: 'Float', attrs: { value: '40' } }),
      prop('Occurrences', { name: 'Integer', attrs: { value: '2' } }),
      prop('Reversed', { name: 'Bool', attrs: { value: 'true' } }),
    ]);
    const v = translateObject(lp, (dep) => (dep === 'Pad' ? 'Pad' : undefined));
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(v.calls[0]!.literals).toEqual([[-1, 0, 0], 2, 40]);
    }
  });

  it('keeps the direction when LinearPattern Reversed is unset/false', () => {
    for (const rev of [undefined, 'false']) {
      const extra = rev === undefined ? [] : [prop('Reversed', { name: 'Bool', attrs: { value: rev } })];
      const lp = obj('PartDesign::LinearPattern', 'LP', [
        prop('Source', { name: 'Link', attrs: { value: 'Pad' } }),
        prop('Direction', { name: 'LinkSub', attrs: { value: 'X_Axis' } }),
        prop('Length', { name: 'Float', attrs: { value: '40' } }),
        prop('Occurrences', { name: 'Integer', attrs: { value: '2' } }),
        ...extra,
      ]);
      const v = translateObject(lp, (dep) => (dep === 'Pad' ? 'Pad' : undefined));
      expect(v.kind).toBe('translated');
      if (v.kind === 'translated') expect(v.calls[0]!.literals).toEqual([[1, 0, 0], 2, 40]);
    }
  });

  it('bakes LinearPattern referencing an edge direction (unsupported)', () => {
    const lp = obj('PartDesign::LinearPattern', 'LP', [
      prop('Source', { name: 'Link', attrs: { value: 'Pad' } }),
      prop('Direction', { name: 'LinkSub', attrs: { value: 'Edge12' } }),
      prop('Length', { name: 'Float', attrs: { value: '20' } }),
      prop('Occurrences', { name: 'Integer', attrs: { value: '3' } }),
    ]);
    const v = translateObject(lp, (dep) => (dep === 'Pad' ? 'Pad' : undefined));
    expect(v).toMatchObject({ kind: 'baked', reason: 'linear-pattern-edge-dir-unsupported' });
  });

  // P0-2: FreeCAD `Angle` is the TOTAL span; the emitted `angleStep` is the
  // per-copy step and follows calculateTransformations exactly:
  //   |Angle−360| < eps ⇒ step = Angle/Occurrences   (two copies in 360° are 180° apart)
  //   otherwise         ⇒ step = Angle/(Occurrences−1) (first and last sit at the ends)
  // faijs rejects |angleStep| >= 2π for count > 1, so the raw total is invalid.
  // 脚本面 0.51 起是弧度：期望步距一律按弧度断言。
  const polarLiterals = (
    angle: string,
    occurrences: string,
    extra: Array<{ name: string; child: string; attrs: Record<string, string> }> = [],
  ) => {
    const pp = obj('PartDesign::PolarPattern', 'PP', [
      prop('Source', { name: 'Link', attrs: { value: 'Pad' } }),
      prop('Axis', { name: 'LinkSub', attrs: { value: 'Z_Axis' } }),
      prop('Angle', { name: 'Float', attrs: { value: angle } }),
      prop('Occurrences', { name: 'Integer', attrs: { value: occurrences } }),
      ...extra.map((e) => prop(e.name, { name: e.child, attrs: e.attrs })),
    ]);
    const v = translateObject(pp, (dep) => (dep === 'Pad' ? 'Pad' : undefined));
    expect(v.kind).toBe('translated');
    if (v.kind !== 'translated') return [];
    expect(v.calls[0]!.op).toBe('cad.circularPattern');
    expect(v.calls[0]!.inputs).toEqual(['Pad']);
    return v.calls[0]!.literals as unknown[];
  };
  const expectPolar = (
    angle: string,
    occurrences: string,
    count: number,
    stepRad: number,
    extra: Array<{ name: string; child: string; attrs: Record<string, string> }> = [],
  ) => {
    const lits = polarLiterals(angle, occurrences, extra);
    expect(lits[0]).toEqual([0, 0, 1]);
    expect(lits[1]).toBe(count);
    expect(lits[2]).toBeCloseTo(stepRad, 12);
  };

  it('translates a full-turn PolarPattern to a per-copy step of Angle/Occurrences', () => {
    expectPolar('360', '4', 4, Math.PI / 2);
  });

  it('translates a partial-angle PolarPattern to Angle/(Occurrences−1)', () => {
    // 180° over 3 instances spans 0/90/180 (not 0/60/120).
    expectPolar('180', '3', 3, Math.PI / 2);
    // Corpus shape: OpenLung Flapper — 24° over 4 instances.
    expectPolar('24', '4', 4, 8 * Math.PI / 180);
  });

  // FC `Reversed` 反转极阵列方向（步进取负）。语料中 Rev=true 的 PolarPattern
  // 全部 Angle=360，实例集合对取负封闭 ⇒ 当前无 fixtures 覆盖非整周场景，
  // 按属性语义留锚。
  it('negates the step when PolarPattern Reversed is set (non-full-turn)', () => {
    const lits = polarLiterals('180', '3', [
      { name: 'Reversed', child: 'Bool', attrs: { value: 'true' } },
    ]);
    expect(lits[2]).toBeCloseTo(-Math.PI / 2, 12);
  });

  it('reads the step from Offset in Spacing mode instead of dividing the total angle', () => {
    expectPolar('180', '5', 5, Math.PI / 6, [
      { name: 'Mode', child: 'Integer', attrs: { value: '1' } },
      { name: 'Offset', child: 'Float', attrs: { value: '30' } },
    ]);
  });

  it('bakes a Spacing-mode PolarPattern whose Offset cannot be read (never a guessed step)', () => {
    const pp = obj('PartDesign::PolarPattern', 'PP', [
      prop('Source', { name: 'Link', attrs: { value: 'Pad' } }),
      prop('Axis', { name: 'LinkSub', attrs: { value: 'Z_Axis' } }),
      prop('Mode', { name: 'Integer', attrs: { value: '1' } }),
      prop('Occurrences', { name: 'Integer', attrs: { value: '5' } }),
    ]);
    const v = translateObject(pp, (dep) => (dep === 'Pad' ? 'Pad' : undefined));
    expect(v).toMatchObject({ kind: 'baked', reason: 'polar-pattern-spacing-mode-missing-offset' });
  });

  it('bakes PolarPattern referencing an edge/vertex axis (unsupported)', () => {
    const pp = obj('PartDesign::PolarPattern', 'PP', [
      prop('Source', { name: 'Link', attrs: { value: 'Pad' } }),
      prop('Axis', { name: 'LinkSub', attrs: { value: 'Vertex1' } }),
      prop('Angle', { name: 'Float', attrs: { value: '360' } }),
      prop('Occurrences', { name: 'Integer', attrs: { value: '4' } }),
    ]);
    const v = translateObject(pp, (dep) => (dep === 'Pad' ? 'Pad' : undefined));
    expect(v).toMatchObject({ kind: 'baked', reason: 'polar-pattern-edge-axis-unsupported' });
  });

  // GOTCHA 留档（2026-10-03, K 组 Metal_Box_170x130x80 / FCBL_table_parametric）：
  // PartDesign::Mirrored 语料主流形态是 Originals count=0 + BaseFeature 空
  // （语义 = 镜像 Body 链当前实体）+ MirrorPlane → 某 sketch 的 V_Axis。
  // 旧代码无此分支，0 字节 .brp 缓存把它拉成 shape-asset-broken gap（27 文件）。
  it('translates Mirrored with empty Originals over a sketch V_Axis into cad.mirrorJoin on the body chain base', () => {
    const mir = obj('PartDesign::Mirrored', 'Mirrored', [
      prop('BaseFeature', { name: 'Link', attrs: { value: '' } }),
      linkSubProp('MirrorPlane', 'Sketch002', ['V_Axis']),
      prop('Originals', { name: 'LinkList', attrs: { count: '0' } }, []),
    ]);
    // 镜像面引用的 sketch 必须在 docObjects 里可解析（真实文件中它总存在）
    const sk = obj('Sketcher::SketchObject', 'Sketch002', []);
    const v = translateObject(mir, () => undefined, [sk, mir]);
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(v.calls[0]!.op).toBe('cad.mirrorJoin');
      // Originals 空 ⇒ 镜像目标是 Body 链基（BODY_CHAIN_BASE 标记）
      expect(v.calls[0]!.inputs).toEqual(['::body-chain-base::']);
      const params = v.calls[0]!.params as { normal: number[]; at: number[] };
      // V_Axis 在镜像面内 ⇒ 法向取局部 (1,0,0)（H↔V 互换，见下方回归）；
      // 恒等 placement 下经旋转后仍是单位向量；at = sketch 原点
      expect(params.normal).toHaveLength(3);
      expect(Math.hypot(...params.normal)).toBeCloseTo(1, 6);
    }
  });

  // P1-1（docs/plans/2026-12-28-import-brep-reduction-plan.md）：移除「存了
  // Mirrored.Shape 就无条件 shape-asset: mirrored-frozen 早退」。即使对象带冻结
  // Shape 资产、shapeCarriers 命中，也先走参数化（cad.mirrorJoin / cad.mirror），
  // 由转换期同核等价门认证；失败再由门静态降级回 L3′。
  it('P1-1: Mirrored with a saved Shape asset is no longer force-frozen — parametric emission is attempted', () => {
    const mir = obj('PartDesign::Mirrored', 'Mirrored', [
      prop('BaseFeature', { name: 'Link', attrs: { value: '' } }),
      linkSubProp('MirrorPlane', 'Sketch002', ['V_Axis']),
      prop('Originals', { name: 'LinkList', attrs: { count: '0' } }, []),
      prop('Shape', { name: 'Part', attrs: { file: 'PartShape7.brp' } }),
    ]);
    const sk = obj('Sketcher::SketchObject', 'Sketch002', []);
    const v = translateObject(mir, () => undefined, [sk, mir], new Set(['Mirrored']));
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(v.calls[0]!.op).toBe('cad.mirrorJoin');
      expect(String(v.reason ?? '')).not.toContain('mirrored-frozen');
    }
  });

  // P3-1 回归修复（qq/qiuwang，2026-12-29）：减性原件（PartDesign::Groove）的刀体
  // 变量 `<name>_groove` 未登记（planPatternOriginals 返回
  // `subtractive-tool-var-missing` gap）时，Mirrored 仍带保存态 Shape（Body 链累积
  // 体）：须按 LinearPattern/PolarPattern 同口径冻结回 shape-asset（L3′，由同核门
  // fail-closed 认证），不得让单对象的原件计划 gap 升级为产品级 gap（那会把整件
  // converted 打成 false）；无保存态 Shape 时保持诚实 baked。
  it('P3-1: Mirrored with an unresolvable subtractive original falls back to its frozen Shape asset', () => {
    const groove = obj('PartDesign::Groove', 'Groove', []);
    const mkMir = () => obj('PartDesign::Mirrored', 'Mirrored', [
      prop('BaseFeature', { name: 'Link', attrs: { value: '' } }),
      linkSubProp('MirrorPlane', 'Sketch002', ['V_Axis']),
      prop('Originals', { name: 'LinkList', attrs: { count: '1' } }, [{ name: 'Link', attrs: { value: 'Groove' } }]),
      prop('Shape', { name: 'Part', attrs: { file: 'PartShape9.brp' } }),
    ]);
    const sk = obj('Sketcher::SketchObject', 'Sketch002', []);
    const mir = mkMir();
    const v = translateObject(
      mir, (dep) => (dep === 'Groove' ? 'Groove' : undefined), [sk, groove, mir],
      new Set(['Mirrored']), undefined, undefined, undefined, undefined, undefined, undefined,
      () => undefined, // lookupVar：Groove_groove 未登记
    );
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(v.reason).toBe('shape-asset: mirrored-subtractive-tool-var-missing:Groove_groove fallback');
      expect(v.calls.some((c) => c.op === 'cad.import_brep')).toBe(true);
    }
    const bare = mkMir();
    const v2 = translateObject(
      bare, (dep) => (dep === 'Groove' ? 'Groove' : undefined), [sk, groove, bare],
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, () => undefined,
    );
    expect(v2).toMatchObject({ kind: 'baked', reason: 'mirrored-subtractive-tool-var-missing:Groove_groove' });
  });

  // FC 口径（FeatureMirrored.cpp `axisOfSketch`）：被引用轴**位于镜像面内**，
  // 法向是 sketch 内的另一条轴——H_Axis→getAxis(V_Axis)、V_Axis→getAxis(H_Axis)。
  // 033 实测确证：MirrorPlane=Sketch011 H_Axis（placement 恒等）时真值只与
  // 「法向 = 全局 Y」一致（体积差 2.8e-14）；旧实现取法向 X 得 7.520659 vs
  // 真值 7.434193。
  it('resolves a sketch-axis MirrorPlane normal to the OTHER in-plane axis (H↔V)', () => {
    const normalFor = (sub: string): number[] => {
      const mir = obj('PartDesign::Mirrored', 'Mirrored', [
        prop('BaseFeature', { name: 'Link', attrs: { value: '' } }),
        linkSubProp('MirrorPlane', 'Sketch002', [sub]),
        prop('Originals', { name: 'LinkList', attrs: { count: '0' } }, []),
      ]);
      const sk = obj('Sketcher::SketchObject', 'Sketch002', []);
      const v = translateObject(mir, () => undefined, [sk, mir]);
      if (v.kind !== 'translated') throw new Error(`expected translated, got ${v.kind}`);
      return (v.calls[0]!.params as { normal: number[] }).normal;
    };
    const hx = normalFor('H_Axis');
    const vx = normalFor('V_Axis');
    expect(hx[0]).toBeCloseTo(0, 9);
    expect(hx[1]).toBeCloseTo(1, 9);
    expect(hx[2]).toBeCloseTo(0, 9);
    expect(vx[0]).toBeCloseTo(1, 9);
    expect(vx[1]).toBeCloseTo(0, 9);
    expect(vx[2]).toBeCloseTo(0, 9);
  });

  it('bakes Mirrored with no MirrorPlane', () => {
    const mir = obj('PartDesign::Mirrored', 'Mirrored', [
      prop('Originals', { name: 'LinkList', attrs: { count: '0' } }, []),
    ]);
    const v = translateObject(mir, () => undefined, [mir]);
    expect(v).toMatchObject({ kind: 'baked', reason: 'mirrored-missing-plane' });
  });

  // GOTCHA（2026-10-05, Inserto tapa lboxx 等 5 文件）：MirrorPlane 引用实体
  // 特征的面（<Feature>.FaceN）——翻译层是同步的、拿不到 kernel，面法向必须
  // 在转换期由 resolveMirrorPlaneFace 从冻结 .brp 静态读出（UV 中点法向 + 面
  // 质心），经 mirrorPlanes map 注入。旧代码直接 bake
  // mirrored-plane-ref-unsupported。无预解析条目时仍显式 gap（不猜）。
  it('GOTCHA: Mirrored with a FaceN MirrorPlane uses the pre-resolved mirrorPlanes entry', () => {
    const mir = obj('PartDesign::Mirrored', 'Mirrored', [
      prop('BaseFeature', { name: 'Link', attrs: { value: '' } }),
      linkSubProp('MirrorPlane', 'Pad', ['Face3']),
      prop('Originals', { name: 'LinkList', attrs: { count: '0' } }, []),
    ]);
    const pad = obj('PartDesign::Pad', 'Pad', []);
    const mirrorPlanes = new Map([['Pad', { normal: [0, 1, 0] as [number, number, number], at: [0, 0, 0] as [number, number, number] }]]);
    const v = translateObject(mir, () => undefined, [pad, mir], undefined, undefined, undefined, mirrorPlanes);
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(v.calls[0]!.op).toBe('cad.mirrorJoin');
      expect(v.calls[0]!.params).toMatchObject({ normal: [0, 1, 0] });
    }
  });

  it('GOTCHA: Mirrored with a FaceN MirrorPlane and NO pre-resolved entry still bakes (no guessing)', () => {
    const mir = obj('PartDesign::Mirrored', 'Mirrored', [
      prop('BaseFeature', { name: 'Link', attrs: { value: '' } }),
      linkSubProp('MirrorPlane', 'Pad', ['Face3']),
      prop('Originals', { name: 'LinkList', attrs: { count: '0' } }, []),
    ]);
    const pad = obj('PartDesign::Pad', 'Pad', []);
    const v = translateObject(mir, () => undefined, [pad, mir]);
    expect(v).toMatchObject({ kind: 'baked', reason: 'mirrored-plane-ref-unsupported:Pad' });
  });
});

describe('M6.1 Fillet / Chamfer (anchored edge selection chains)', () => {
  const base = (target: string, subs: string[]): [string, FcstdProperty] => linkSubProp('Base', target, subs);
  const dep = (d: string): string | undefined => (d === 'Pad001' ? 'Pad001' : undefined);

  it('translates Fillet into cad.fillet over anchored selection-chain edges', () => {
    const f = obj('PartDesign::Fillet', 'Fillet', [
      base('Pad001', ['Edge17', 'Edge18']),
      prop('Radius', { name: 'Float', attrs: { value: '4' } }),
    ]);
    const v = translateObject(f, dep);
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      const call = v.calls[0]!;
      expect(call.op).toBe('cad.fillet');
      expect(call.inputs).toEqual(['Pad001']);
      expect(edgeExprs(call)).toEqual(['cad.edges(Pad001).nth(16, { kernel: \'occt\' })', 'cad.edges(Pad001).nth(17, { kernel: \'occt\' })']);
      expect(call.params['radius']).toBe(4);
    }
  });

  it('translates Chamfer (no ChamferType → Equal distance) with Size as width', () => {
    const c = obj('PartDesign::Chamfer', 'Chamfer', [
      base('Pad001', ['Edge11']),
      prop('Size', { name: 'Float', attrs: { value: '1' } }),
    ]);
    const v = translateObject(c, dep);
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      const call = v.calls[0]!;
      expect(call.op).toBe('cad.chamfer');
      expect(edgeExprs(call)).toEqual(['cad.edges(Pad001).nth(10, { kernel: \'occt\' })']);
      expect(call.params).toMatchObject({ type: 'equal', width: 1 });
    }
  });

  it('translates ChamferType=1 as twoDistances (Size + Size2)', () => {
    const c = obj('PartDesign::Chamfer', 'Chamfer', [
      base('Pad001', ['Edge10', 'Edge4']),
      prop('ChamferType', { name: 'Integer', attrs: { value: '1' } }),
      prop('Size', { name: 'Float', attrs: { value: '1' } }),
      prop('Size2', { name: 'Float', attrs: { value: '3' } }),
    ]);
    const v = translateObject(c, dep);
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(edgeExprs(v.calls[0]!)).toEqual(['cad.edges(Pad001).nth(9, { kernel: \'occt\' })', 'cad.edges(Pad001).nth(3, { kernel: \'occt\' })']);
      expect(v.calls[0]!.params).toMatchObject({ type: 'twoDistances', width1: 1, width2: 3 });
    }
  });

  it('translates ChamferType=2 with a 45° angle as the symmetric equal chamfer', () => {
    // W4: 45° distance+angle == equal distance; avoids occt-wasm
    // chamferDistAngle's TopoDS_Solid cast failure on a union-compound base.
    const c = obj('PartDesign::Chamfer', 'Chamfer', [
      base('Pad001', ['Edge7']),
      prop('ChamferType', { name: 'Integer', attrs: { value: '2' } }),
      prop('Size', { name: 'Float', attrs: { value: '2' } }),
      prop('Angle', { name: 'Float', attrs: { value: '45' } }),
    ]);
    const v = translateObject(c, dep);
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(v.calls[0]!.params).toMatchObject({ type: 'equal', width: 2 });
      expect(v.reason).toBe('chamfer-distance-angle-45-equal');
    }
  });

  it('translates ChamferType=2 as distanceAngle (FC 度 → 脚本面弧度)', () => {
    const c = obj('PartDesign::Chamfer', 'Chamfer', [
      base('Pad001', ['Edge7']),
      prop('ChamferType', { name: 'Integer', attrs: { value: '2' } }),
      prop('Size', { name: 'Float', attrs: { value: '2' } }),
      prop('Angle', { name: 'Float', attrs: { value: '30' } }),
    ]);
    const v = translateObject(c, dep);
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      // FC 的 30° 属性 → 脚本面 π/6 弧度（faijs 0.51 角度基单位）。
      expect(v.calls[0]!.params).toMatchObject({ type: 'distanceAngle', width: 2 });
      expect((v.calls[0]!.params as { angle: number }).angle).toBeCloseTo(Math.PI / 6, 12);
    }
  });

  it('bakes Chamfer with Angle outside cad.chamfer (0, 90)', () => {
    const c = obj('PartDesign::Chamfer', 'Chamfer', [
      base('Pad001', ['Edge7']),
      prop('ChamferType', { name: 'Integer', attrs: { value: '2' } }),
      prop('Size', { name: 'Float', attrs: { value: '2' } }),
      prop('Angle', { name: 'Float', attrs: { value: '90' } }),
    ]);
    expect(translateObject(c, dep)).toMatchObject({ kind: 'baked', reason: 'chamfer-bad-distance-angle' });
  });

  it('bakes UseAllEdges for both Fillet and Chamfer', () => {
    const f = obj('PartDesign::Fillet', 'Fillet', [
      base('Pad001', ['Edge1']),
      prop('Radius', { name: 'Float', attrs: { value: '1' } }),
      prop('UseAllEdges', { name: 'Bool', attrs: { value: 'true' } }),
    ]);
    expect(translateObject(f, dep)).toMatchObject({ kind: 'baked', reason: 'fillet-all-edges-unsupported' });
    const c = obj('PartDesign::Chamfer', 'Chamfer', [
      base('Pad001', ['Edge1']),
      prop('Size', { name: 'Float', attrs: { value: '1' } }),
      prop('UseAllEdges', { name: 'Bool', attrs: { value: 'true' } }),
    ]);
    expect(translateObject(c, dep)).toMatchObject({ kind: 'baked', reason: 'chamfer-all-edges-unsupported' });
  });

  it('bakes Fillet/Chamfer referencing a non-edge sub-element', () => {
    const f = obj('PartDesign::Fillet', 'Fillet', [
      base('Pad001', ['Face1']),
      prop('Radius', { name: 'Float', attrs: { value: '1' } }),
    ]);
    expect(translateObject(f, dep)).toMatchObject({ kind: 'baked', reason: 'fillet-non-edge-sub' });
    const c = obj('PartDesign::Chamfer', 'Chamfer', [
      base('Pad001', ['Vertex1']),
      prop('Size', { name: 'Float', attrs: { value: '1' } }),
    ]);
    expect(translateObject(c, dep)).toMatchObject({ kind: 'baked', reason: 'chamfer-non-edge-sub' });
  });

  // P1.4 GOTCHA (Shopping Handle corpus, 2026-09-28): a PartDesign
  // Fillet/Chamfer selecting FACES (FaceN = "fillet every edge of this face")
  // cannot be emitted (cad.fillet takes explicit edge ordinals that shift
  // after each op), but the feature still carries its frozen result Shape.
  // With .brp evidence it must fall back to a shape-asset import — an honest
  // fact (D8) that keeps the downstream Base chain alive — instead of baking
  // and cascading fillet-missing-base into every downstream fillet.
  it('GOTCHA (P1.4): face-selected Fillet/Chamfer WITH a frozen .brp → shape-asset fallback; WITHOUT → explicit bake', () => {
    const withBrp = (type: string, name: string): FcstdObject =>
      obj(type, name, [
        base('Pad001', ['Face57', 'Face1']),
        prop('Radius', { name: 'Float', attrs: { value: '2' } }),
        prop('Shape', { name: 'Part', attrs: { file: `${name}.Shape.brp` } }),
      ]);
    for (const [type, reason] of [
      ['PartDesign::Fillet', 'shape-asset: fillet-non-edge-sub fallback'],
      ['PartDesign::Chamfer', 'shape-asset: chamfer-non-edge-sub fallback'],
    ] as const) {
      const r = translateObject(withBrp(type, 'F'), dep, undefined, new Set(['F']));
      expect(r).toMatchObject({ kind: 'translated', reason });
      if (r.kind === 'translated') {
        expect(r.calls[0]!.op).toBe('cad.import_brep');
        expect(r.calls[0]!.params).toEqual({ asset: 'F.Shape' });
      }
    }
    // no frozen Shape → still the explicit non-edge-sub bake
    const bare = obj('PartDesign::Fillet', 'FilletBare', [
      base('Pad001', ['Face1']),
      prop('Radius', { name: 'Float', attrs: { value: '2' } }),
    ]);
    expect(translateObject(bare, dep)).toMatchObject({ kind: 'baked', reason: 'fillet-non-edge-sub' });
  });

  // G3-2o（2026-12-21，fixtures/library 033 Fillet002）：dressup 的 Base 是
  // 实例生成式变换特征（PartDesign::Mirrored/Pattern…）时，其运行期重建体的边
  // 枚举序不被静态血缘锚定（edge-remap 只能取冻结 Shape、映射恒等），序号漂移
  // 不可检出。033 实测 live fillet(Mirrored, EdgeN=71) 差真值 ~1.6e-3；回退到
  // 自身冻结 `.Shape`（truth 采集口径）后 worst 2.7e-8。有 .brp 走 import，
  // 无 .brp 诚实 bake。
  it('G3-2o: dressup on a transformed Base (Mirrored/Pattern) falls back to frozen Shape', () => {
    const mirrored = obj('PartDesign::Mirrored', 'Mirrored', []);
    const cases = [
      ['PartDesign::Fillet', 'F', 'fillet', prop('Radius', { name: 'Float', attrs: { value: '0.2' } })],
      ['PartDesign::Chamfer', 'C', 'chamfer', prop('Size', { name: 'Float', attrs: { value: '0.2' } })],
      ['Part::Fillet', 'LF', 'fillet', prop('Radius', { name: 'Float', attrs: { value: '0.2' } })],
      ['Part::Chamfer', 'LC', 'chamfer', prop('Size', { name: 'Float', attrs: { value: '0.2' } })],
    ] as const;
    for (const [type, name, kind, sizeProp] of cases) {
      const withBrp = obj(type, name, [
        base('Mirrored', ['Edge71']),
        sizeProp,
        prop('Shape', { name: 'Part', attrs: { file: `${name}.Shape.brp` } }),
      ]);
      const r = translateObject(withBrp, () => 'Mirrored', [mirrored, withBrp], new Set([name]));
      expect(r).toMatchObject({
        kind: 'translated',
        reason: `shape-asset: ${kind}-transformed-base:PartDesign::Mirrored fallback`,
      });
      if (r.kind === 'translated') {
        expect(r.calls[0]).toMatchObject({ op: 'cad.import_brep', params: { asset: `${name}.Shape` } });
      }
      // 无冻结 Shape → 诚实 bake（不静默重放）
      const bare = obj(type, name + 'Bare', [base('Mirrored', ['Edge71']), sizeProp]);
      expect(translateObject(bare, () => 'Mirrored', [mirrored, bare]))
        .toMatchObject({ kind: 'baked', reason: `${kind}-transformed-base:PartDesign::Mirrored` });
    }
  });

  // P1.5 GOTCHA (DIP 28 corpus, 2026-09-28): Transformed features
  // (LinearPattern/PolarPattern/Part::Mirroring) sometimes serialize NEITHER
  // Source NOR Originals (LinkList count=0) — the patterned feature is implied
  // and unrecoverable from Document.xml. With a frozen result Shape the
  // feature must fall back to a shape-asset import (honest fact, D8) instead
  // of baking and cascading *-missing-source into the chain.
  it('GOTCHA (P1.5): pattern/mirror with NO source but a frozen .brp → shape-asset fallback; WITHOUT → explicit bake', () => {
    const linear = obj('PartDesign::LinearPattern', 'LinearPattern', [
      prop('Originals', { name: 'LinkList', attrs: {} }),
      prop('Shape', { name: 'Part', attrs: { file: 'LinearPattern.Shape.brp' } }),
    ]);
    const rLin = translateObject(linear, dep, undefined, new Set(['LinearPattern']));
    expect(rLin).toMatchObject({ kind: 'translated', reason: 'shape-asset: linear-pattern-missing-source fallback' });
    const polar = obj('PartDesign::PolarPattern', 'PolarPattern', [
      prop('Originals', { name: 'LinkList', attrs: {} }),
      prop('Shape', { name: 'Part', attrs: { file: 'PolarPattern.Shape.brp' } }),
    ]);
    const rPol = translateObject(polar, dep, undefined, new Set(['PolarPattern']));
    expect(rPol).toMatchObject({ kind: 'translated', reason: 'shape-asset: polar-pattern-missing-source fallback' });
    const mirror = obj('Part::Mirroring', 'Mirror', [
      prop('Shape', { name: 'Part', attrs: { file: 'Mirror.Shape.brp' } }),
    ]);
    const rMir = translateObject(mirror, dep, undefined, new Set(['Mirror']));
    expect(rMir).toMatchObject({ kind: 'translated', reason: 'shape-asset: mirroring-missing-source fallback' });
    // no frozen Shape → still the explicit missing-source bake
    const bare = obj('PartDesign::LinearPattern', 'LPBare', [
      prop('Originals', { name: 'LinkList', attrs: {} }),
    ]);
    expect(translateObject(bare, dep)).toMatchObject({ kind: 'baked', reason: 'linear-pattern-missing-source' });
  });

  // 2026-12-23（曲面头盔建模实例 实证）：Part::Compound 的 Links 里出现
  // PartDesign::Body 时，Body 的 Shape（= Tip 结果）是真实几何成员，不能按
  // STRUCTURAL_TYPES 过滤掉（否则 6 个 Body 只剩 1 个 loose 成员，候选 1 solid
  // vs 真值 6 solid）。只保留「有 Shape 语义」的容器的排除规则。
  it('Part::Compound keeps PartDesign::Body members (曲面头盔 Compound.Links = Body..Body005)', () => {
    const compound = obj('Part::Compound', 'Compound', [
      prop('Links', { name: 'LinkList', attrs: { count: '2' } }, [
        { name: 'Link', attrs: { value: 'Body' } },
        { name: 'Link', attrs: { value: 'Offset' } },
      ]),
    ]);
    const objects = [
      obj('PartDesign::Body', 'Body', []),
      obj('Part::Offset', 'Offset', []),
    ];
    const r = translateObject(compound, (d) => (d === 'Body' ? 'Body_out' : d === 'Offset' ? 'Offset' : undefined), objects);
    expect(r.kind).toBe('translated');
    if (r.kind === 'translated') {
      expect(r.calls[0]!.op).toBe('cad.compound');
      expect((r.calls[0]!.params as { members: string[] }).members).toEqual(['Body_out', 'Offset']);
    }
  });

  // P1.6 GOTCHA (arduino-mega corpus, 2026-09-28): a Part::Compound with an
  // EMPTY Links list (`<LinkList count="0">`) serializes no members — FreeCAD
  // dissolved them. With a frozen result Shape it must fall back to a
  // shape-asset import (honest fact, D8) instead of baking
  // compound-missing-members and orphaning downstream consumers.
  it('GOTCHA (P1.6): Part::Compound with EMPTY Links but a frozen .brp → shape-asset fallback; WITHOUT → explicit bake', () => {
    const empty = obj('Part::Compound', 'Compound', [
      prop('Links', { name: 'LinkList', attrs: {} }),
      prop('Shape', { name: 'Part', attrs: { file: 'Compound.Shape.brp' } }),
    ]);
    const r = translateObject(empty, dep, undefined, new Set(['Compound']));
    expect(r).toMatchObject({ kind: 'translated', reason: 'shape-asset: compound-missing-members fallback' });
    if (r.kind === 'translated') {
      expect(r.calls[0]!.op).toBe('cad.import_brep');
      expect(r.calls[0]!.params).toEqual({ asset: 'Compound.Shape' });
    }
    // no frozen Shape → still the explicit missing-members bake
    const bare = obj('Part::Compound', 'CompoundBare', [
      prop('Links', { name: 'LinkList', attrs: {} }),
    ]);
    expect(translateObject(bare, dep)).toMatchObject({ kind: 'baked', reason: 'compound-missing-members' });
  });

  // P-next GOTCHA (USB-2_0-type-A corpus, 2026-09-28): a LinearPattern whose
  // `Direction` references a SOLID FEATURE edge (`Pad003.Edge6`) cannot be
  // resolved (resolveSketchEdgeAxis only reads sketch geometry). With a frozen
  // result Shape it must fall back to a shape-asset import (D8); without one
  // it stays an explicit bake.
  it('GOTCHA (P-next): solid-edge Direction WITH a frozen .brp → shape-asset fallback; WITHOUT → explicit bake', () => {
    // source resolves (dep returns a var) so the failure lands on Direction
    const depOk = (): string | undefined => 'Sketch';
    // Originals LinkList WITH one <Link value="Sketch"/> child (prop() cannot
    // nest grandchildren, so build the two-level structure inline)
    const originalsProp = (name: string): [string, FcstdProperty] => [
      name,
      {
        name, type: 'App::PropertyLinkList', tagName: 'Property',
        children: [{
          name: 'LinkList', type: '', tagName: 'LinkList',
          children: [{ name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value: 'Sketch' } }],
          valueXml: '', valueText: '', attributes: { count: '1' },
        }],
        valueText: '', attributes: {},
      },
    ];
    // Direction LinkSub WITH a Sub child (`Edge6` of a SOLID feature —
    // prop() cannot nest grandchildren, so build it inline). Without the Sub
    // child parseReferenceAxis would treat "Pad003" as the default +Z axis.
    const dirProp = (): [string, FcstdProperty] => [
      'Direction',
      {
        name: 'Direction', type: 'App::PropertyLinkSub', tagName: 'Property',
        children: [{
          name: 'LinkSub', type: '', tagName: 'LinkSub',
          children: [{ name: 'Sub', type: '', tagName: 'Sub', children: [], valueXml: '', valueText: '', attributes: { value: 'Edge6' } }],
          valueXml: '', valueText: '', attributes: { value: 'Pad003', count: '1' },
        }],
        valueText: '', attributes: {},
      },
    ];
    const withBrp = obj('PartDesign::LinearPattern', 'LP', [
      originalsProp('Originals'),
      dirProp(),
      prop('Shape', { name: 'Part', attrs: { file: 'LP.Shape.brp' } }),
    ]);
    const r = translateObject(withBrp, depOk, undefined, new Set(['LP']));
    expect(r).toMatchObject({ kind: 'translated', reason: 'shape-asset: linear-pattern-edge-dir-unsupported fallback' });
    const bare = obj('PartDesign::LinearPattern', 'LPBare', [
      originalsProp('Originals'),
      dirProp(),
    ]);
    expect(translateObject(bare, depOk)).toMatchObject({ kind: 'baked', reason: 'linear-pattern-edge-dir-unsupported' });
  });

  // P-next GOTCHA (LED_0603 corpus, 2026-09-28): a Body-less PartDesign Pad
  // with Type=UpToLast serializes "implied base" by OMITTING BaseFeature —
  // the kernel up-to support is unrecoverable. With a frozen result Shape the
  // pad must fall back to a shape-asset import (D8); without one it stays an
  // explicit bake.
  it('GOTCHA (P-next): UpTo pad with NO BaseFeature but a frozen .brp → shape-asset fallback; WITHOUT → explicit bake', () => {
    // sketch resolves so the failure lands on the missing BaseFeature branch
    const sketchDep = (): string | undefined => 'Sketch005';
    const withBrp = obj('PartDesign::Pad', 'Pad003', [
      prop('Sketch', { name: 'Link', attrs: { value: 'Sketch005' } }),
      prop('Type', { name: 'String', attrs: { value: 'UpToLast' } }),
      prop('Shape', { name: 'Part', attrs: { file: 'Pad003.Shape.brp' } }),
    ]);
    const r = translateObject(withBrp, sketchDep, undefined, new Set(['Pad003']));
    expect(r).toMatchObject({ kind: 'translated', reason: 'shape-asset: pad-upTo-missing-base fallback' });
    const bare = obj('PartDesign::Pad', 'PadBare', [
      prop('Sketch', { name: 'Link', attrs: { value: 'Sketch005' } }),
      prop('Type', { name: 'String', attrs: { value: 'UpToLast' } }),
    ]);
    expect(translateObject(bare, sketchDep)).toMatchObject({ kind: 'baked', reason: 'pad-upTo-missing-base' });
  });

  // P-next GOTCHA (Foot corpus, 2026-09-28): a Pocket whose profile sketch
  // bakes (external refs to SOLID feature edges degenerate) loses its profile
  // → pocket-missing-dependency. With a frozen result Shape the pocket must
  // fall back to a shape-asset import (D8); without one it stays a bake.
  it('GOTCHA (P-next): pocket with unresolvable profile but a frozen .brp → shape-asset fallback; WITHOUT → explicit bake', () => {
    const withBrp = obj('PartDesign::Pocket', 'Pocket', [
      prop('Profile', { name: 'Link', attrs: { value: 'Sketch001' } }),
      prop('Type', { name: 'String', attrs: { value: 'ThroughAll' } }),
      prop('Shape', { name: 'Part', attrs: { file: 'Pocket.Shape.brp' } }),
    ]);
    const r = translateObject(withBrp, dep, undefined, new Set(['Pocket']));
    expect(r).toMatchObject({ kind: 'translated', reason: 'shape-asset: pocket-missing-dependency fallback' });
    if (r.kind === 'translated') {
      expect(r.calls[0]!.op).toBe('cad.import_brep');
      expect(r.calls[0]!.params).toEqual({ asset: 'Pocket.Shape' });
    }
    const bare = obj('PartDesign::Pocket', 'PocketBare', [
      prop('Profile', { name: 'Link', attrs: { value: 'Sketch001' } }),
      prop('Type', { name: 'String', attrs: { value: 'ThroughAll' } }),
    ]);
    expect(translateObject(bare, dep)).toMatchObject({ kind: 'baked', reason: 'pocket-missing-dependency' });
  });

  // P1.7 GOTCHA (28BYJ-48 corpus, 2026-09-28): a partial-angle cylinder bakes
  // with no variable and cascades cut/fuse-missing-dependency downstream. With
  // a frozen result Shape it must fall back to a shape-asset import (D8);
  // without one it stays an explicit bake.
  it('GOTCHA (P1.7): partial-angle cylinder WITH a frozen .brp → shape-asset fallback; WITHOUT → explicit bake', () => {
    const withBrp = obj('Part::Cylinder', 'Cyl', [
      prop('Radius', { name: 'Float', attrs: { value: '2.5' } }),
      prop('Height', { name: 'Float', attrs: { value: '6' } }),
      prop('Angle', { name: 'Float', attrs: { value: '270' } }),
      prop('Shape', { name: 'Part', attrs: { file: 'Cyl.Shape.brp' } }),
    ]);
    const r = translateObject(withBrp, dep, undefined, new Set(['Cyl']));
    expect(r).toMatchObject({ kind: 'translated', reason: 'shape-asset: cylinder-partial-angle fallback' });
    if (r.kind === 'translated') {
      expect(r.calls[0]!.op).toBe('cad.import_brep');
      expect(r.calls[0]!.params).toEqual({ asset: 'Cyl.Shape' });
    }
    const bare = obj('Part::Cylinder', 'CylBare', [
      prop('Radius', { name: 'Float', attrs: { value: '2.5' } }),
      prop('Height', { name: 'Float', attrs: { value: '6' } }),
      prop('Angle', { name: 'Float', attrs: { value: '270' } }),
    ]);
    expect(translateObject(bare, dep)).toMatchObject({ kind: 'baked', reason: 'cylinder-partial-angle' });
  });

  it('bakes Fillet/Chamfer with an unresolved base or a bad size', () => {
    const orphan = obj('PartDesign::Fillet', 'Fillet', [
      base('Ghost', ['Edge1']),
      prop('Radius', { name: 'Float', attrs: { value: '1' } }),
    ]);
    expect(translateObject(orphan, dep)).toMatchObject({ kind: 'baked', reason: 'fillet-missing-base' });

    const zeroRadius = obj('PartDesign::Fillet', 'Fillet', [
      base('Pad001', ['Edge1']),
      prop('Radius', { name: 'Float', attrs: { value: '0' } }),
    ]);
    expect(translateObject(zeroRadius, dep)).toMatchObject({ kind: 'baked', reason: 'fillet-bad-radius' });

    const zeroSize = obj('PartDesign::Chamfer', 'Chamfer', [
      base('Pad001', ['Edge1']),
      prop('Size', { name: 'Float', attrs: { value: '0' } }),
    ]);
    expect(translateObject(zeroSize, dep)).toMatchObject({ kind: 'baked', reason: 'chamfer-bad-size' });

    const emptySubs = obj('PartDesign::Chamfer', 'Chamfer', [
      base('Pad001', []),
      prop('Size', { name: 'Float', attrs: { value: '1' } }),
    ]);
    expect(translateObject(emptySubs, dep)).toMatchObject({ kind: 'baked', reason: 'chamfer-no-edges' });
  });

  it('whitelists Fillet/Chamfer', () => {
    expect(isWhitelisted('PartDesign::Fillet')).toBe(true);
    expect(isWhitelisted('PartDesign::Chamfer')).toBe(true);
  });
});

// H10 (plan §3.1 correction + §3.5): Python-opaque objects are C4-legitimate
// bakes, decided by PROPERTY presence (App::PropertyPythonObject type attr, or
// Python/Proxy property name) — never by the `Python` type-name suffix alone.
// Before H10 the producer was missing and every Python object fell into the
// `type-not-whitelisted` gap (convert.ts:95-97 rename consumer was dead code).
describe('H10 python-opaque verdict (property-based)', () => {
  // local dep: these Python objects reference nothing translatable
  const dep = (d: string): string | undefined => (d === 'Pad001' ? 'Pad001' : undefined);

  function pythonProp(name: string, attrType: string): [string, FcstdProperty] {
    return [
      name,
      {
        name,
        type: attrType,
        tagName: 'Property',
        children: [],
        valueXml: name === 'Proxy' ? '<Python module="foo" class="Bar"/>' : undefined,
        valueText: '',
        attributes: {},
      },
    ];
  }

  it('GOTCHA: Part::FeaturePython carries PropertyPythonObject → baked python-opaque, NOT type-not-whitelisted', () => {
    const o = obj('Part::FeaturePython', 'Legacy', [
      pythonProp('Proxy', 'App::PropertyPythonObject'),
    ]);
    expect(translateObject(o, dep)).toMatchObject({ kind: 'baked', reason: 'python-opaque' });
  });

  it('type name ending in Python but WITHOUT the property is still a plain gap (suffix alone never qualifies)', () => {
    const o = obj('Some::FeaturePython', 'Suspicious', [
      prop('Length', { name: 'Float', attrs: { value: '1' } }),
    ]);
    const r = translateObject(o, dep);
    expect(r.kind).toBe('baked');
    if (r.kind === 'baked') expect(r.reason).toContain('type-not-whitelisted');
  });

  it('Proxy property with non-PythonObject storage type also qualifies (FreeCAD saves Proxy as App::PropertyPythonObject; older files may differ)', () => {
    const o = obj('App::FeaturePython', 'Dyn', [pythonProp('Proxy', '')]);
    expect(translateObject(o, dep)).toMatchObject({ kind: 'baked', reason: 'python-opaque' });
  });

  it('V-C6 no free ride: a whitelisted Part::Box WITH a stray Proxy property stays translated', () => {
    const o = obj('Part::Box', 'Box', [
      prop('Length', { name: 'Float', attrs: { value: '30' } }),
      prop('Width', { name: 'Float', attrs: { value: '20' } }),
      prop('Height', { name: 'Float', attrs: { value: '10' } }),
      pythonProp('Proxy', 'App::PropertyPythonObject'),
    ]);
    expect(translateObject(o, dep)).toMatchObject({ kind: 'translated' });
  });
});

// H7 first cut (2026-09-20 corpus probe): Part::Feature in the 56-sample
// corpus is ALWAYS a pure Shape carrier — property surface is Shape
// (+ShapeMaterial) only, geometry lives in the ZIP's .brp member
// (`file="Face005.Shape.brp"`). There is no parameter semantics to
// translate; the shape is an existing fact delivered via assets/.
// Contract: translateObject with a shape-bearing signal → translated
// (no cad calls, reason 'shape-asset'); without it → explicit gap
// (never a silent bake).
describe('H7 Part::Feature pure-Shape carrier', () => {
  const dep = (): string | undefined => undefined;

  function shapeCarrier(name: string, withMaterial = false): FcstdObject {
    const shape = prop('Shape', { name: 'Part', attrs: { file: `${name}.Shape.brp` } });
    return obj('Part::Feature', name, withMaterial ? [shape, prop('ShapeMaterial', { name: 'Mat', attrs: {} })] : [shape]);
  }

  it('GOTCHA: Part::Feature with a Shape property → translated via cad.import_brep (shape delivered via assets/, addressable variable)', () => {
    const r = translateObject(shapeCarrier('Face005'), dep, undefined, new Set(['Face005']));
    expect(r).toMatchObject({ kind: 'translated', reason: 'shape-asset' });
    // 2026-09-20 update: the asset became an addressable solid — one real
    // load call (was: zero calls; downstream consumers could not resolve the
    // variable and gapped with cut-missing-dependency).
    // 2026-09-21 GOTCHA: the op was a made-up `cad.import_shape` (absent from
    // the cad namespace) until the run-level check caught it; it now emits the
    // platform `cad.import_brep` op (asset = extension-less .brp name).
    if (r.kind === 'translated') {
      expect(r.calls.length).toBe(1);
      expect(r.calls[0]!.op).toBe('cad.import_brep');
      expect(r.calls[0]!.params).toEqual({ asset: 'Face005.Shape' });
    }
  });

  it('Part::Feature WITHOUT shape evidence → explicit gap, never silent bake', () => {
    const bare = obj('Part::Feature', 'Ghost', []);
    const r = translateObject(bare, dep, undefined, new Set());
    expect(r.kind).toBe('baked');
    if (r.kind === 'baked') expect(r.reason).toContain('shape-asset-missing');
  });

  // P1.1 (2026-09-28, multifuse-missing-dependency): a partial-angle
  // Part::Sphere used to bake with NO variable, so Part::MultiFuse members
  // listing it gaped (led-5mm corpus: Fusion.Shapes = [Cylinder, Cylinder001,
  // Sphere]). The sphere still carries a frozen result Shape — shape-asset
  // import is the honest fallback (D8: no fake parametrization), keeping the
  // fusion chain alive. Without .brp evidence it must still bake explicitly.
  it('GOTCHA (P1.1): partial-angle sphere WITH a frozen .brp → shape-asset fallback; WITHOUT → explicit bake', () => {
    const partial = (name: string): FcstdObject =>
      obj('Part::Sphere', name, [
        prop('Radius', { name: 'Float', attrs: { value: '2.5' } }),
        prop('Angle1', { name: 'Float', attrs: { value: '-90' } }),
        prop('Angle2', { name: 'Float', attrs: { value: '45' } }),
        prop('Angle3', { name: 'Float', attrs: { value: '360' } }),
        prop('Shape', { name: 'Part', attrs: { file: `${name}.Shape.brp` } }),
      ]);
    const withBrp = translateObject(partial('Sphere'), dep, undefined, new Set(['Sphere']));
    expect(withBrp).toMatchObject({ kind: 'translated', reason: 'shape-asset: sphere-partial-angle fallback' });
    if (withBrp.kind === 'translated') {
      expect(withBrp.calls[0]!.op).toBe('cad.import_brep');
      expect(withBrp.calls[0]!.params).toEqual({ asset: 'Sphere.Shape' });
    }
    const bare = obj('Part::Sphere', 'SphereBare', [
      prop('Radius', { name: 'Float', attrs: { value: '2.5' } }),
      prop('Angle1', { name: 'Float', attrs: { value: '-90' } }),
      prop('Angle2', { name: 'Float', attrs: { value: '45' } }),
      prop('Angle3', { name: 'Float', attrs: { value: '360' } }),
    ]);
    const without = translateObject(bare, dep, undefined, new Set());
    expect(without).toMatchObject({ kind: 'baked', reason: 'sphere-partial-angle' });
  });

  it('works for both plain and ShapeMaterial variants (corpus shapes 41× / 29×)', () => {
    for (const carrier of [shapeCarrier('Face001'), shapeCarrier('Face002', true)]) {
      const r = translateObject(carrier, dep, undefined, new Set([carrier.name]));
      expect(r).toMatchObject({ kind: 'translated', reason: 'shape-asset' });
    }
  });

  it('GOTCHA (Body-less CAM corpus 2026-09-20): a feature with SubShape cache evidence → shape-asset (result cache, no cad calls)', () => {
    // Body-less PartDesign files (motor_mount_inch etc.) carry SubShape
    // result caches on their Pockets — the pocketed geometry already exists
    // as a .brp member. shape-asset beats an honest-but-useless
    // pocket-missing-dependency gap.
    // P2-E6 (2026-11-12): whitelisted features now take the PARAMETRIC
    // branch first; with no resolvable profile the Pocket falls back to the
    // same import via the branch-internal shape-asset fallback.
    const pocket = obj('PartDesign::Pocket', 'Pocket', [
      prop('Profile', { name: 'Link', attrs: { value: 'Sketch001' } }),
      prop('Type', { name: 'String', attrs: { value: 'ThroughAll' } }),
      prop('SubShape', { name: 'Part', attrs: { file: 'PartShape5.brp' } }),
    ]);
    const r = translateObject(pocket, () => undefined, undefined, new Set(['Pocket']));
    expect(r).toMatchObject({ kind: 'translated', reason: 'shape-asset: pocket-missing-dependency fallback' });
    if (r.kind === 'translated') {
      // 2026-09-20 update: the result cache is an addressable solid —
      // a real load call (was: zero calls; consumers could not resolve
      // the variable and gapped with fillet-missing-base).
      expect(r.calls.length).toBe(1);
      expect(r.calls[0]!.op).toBe('cad.import_brep');
      expect(r.calls[0]!.params).toEqual({ asset: 'PartShape5' });
    }
  });

  it('C3c-2 (2026-10-02): a Pocket carrying BOTH Shape and SubShape imports Shape — SubShape is the cut TOOL, not the result', () => {
    // `SubShape` is FreeCAD's AddSubShape: the solid the feature adds or
    // removes. On a Pocket that is the material REMOVED, so importing it
    // composites the cut back on as positive volume. Measured over the
    // corpus: 1028 Pockets carry both properties and the two brps differ in
    // every one of them, while none has a missing/empty Shape member.
    // ISO4762 M6x30 read SubShape (112.197) and reported 1423.277 where the
    // Shape member (1198.832) is the truth.
    const pocket = obj('PartDesign::Pocket', 'Pocket', [
      prop('Profile', { name: 'Link', attrs: { value: 'Sketch001' } }),
      prop('Shape', { name: 'Part', attrs: { file: 'PartShape3.brp' } }),
      prop('SubShape', { name: 'Part', attrs: { file: 'PartShape4.brp' } }),
    ]);
    const r = translateObject(pocket, () => undefined, undefined, new Set(['Pocket']));
    // P2-E6 (2026-11-12): parametric branch first; the unresolvable profile
    // lands on the branch-internal fallback, which still imports via
    // `shapeBrpFile` (Shape first) — the C3c-2 invariant is unchanged.
    expect(r).toMatchObject({ kind: 'translated', reason: 'shape-asset: pocket-missing-dependency fallback' });
    if (r.kind === 'translated') {
      expect(r.calls[0]!.op).toBe('cad.import_brep');
      expect(r.calls[0]!.params).toEqual({ asset: 'PartShape3' });
    }
  });

  it('GOTCHA: a Shape-carrier WITHOUT SubShape (e.g. a Pad) is NOT hijacked into shape-asset — normal translation path applies', () => {
    // Pads also carry a Shape property in Body-less files; only SubShape
    // (the feature's own result cache) qualifies as shape-asset evidence.
    const pad = obj('PartDesign::Pad', 'Pad', [
      prop('Profile', { name: 'Link', attrs: { value: 'Sketch' } }),
      prop('Length', { name: 'Float', attrs: { value: '10' } }),
      prop('Shape', { name: 'Part', attrs: { file: 'PartShape1.brp' } }),
    ]);
    const r = translateObject(pad, (d) => (d === 'Sketch' ? 'sketch0' : undefined), undefined, new Set(['Pad']));
    expect(r.kind).toBe('translated');
    if (r.kind === 'translated') {
      expect(r.reason).not.toBe('shape-asset');
      expect(r.calls.length).toBeGreaterThan(0);
    }
  });

  it('SubShape evidence ABSENT from the carriers set → normal path (Pocket still gaps on missing base)', () => {
    const pocket = obj('PartDesign::Pocket', 'Pocket', [
      prop('Profile', { name: 'Link', attrs: { value: 'Sketch001' } }),
      prop('SubShape', { name: 'Part', attrs: { file: 'Ghost.brp' } }),
    ]);
    const r = translateObject(pocket, () => undefined, undefined, new Set());
    expect(r).toMatchObject({ kind: 'baked', reason: 'pocket-missing-dependency' });
  });

  it('GOTCHA (ArchDetail 2026-09-20): a NON-whitelisted type with a Shape asset resolves to shape-asset import, not a gap', () => {
    // Draft wires (Part::Part2DObjectPython) as Compound members carry real
    // Shape .brp members — same "geometry is an existing fact" rationale as
    // H7 Part::Feature. Whitelisted types (Box/Pad…) are unaffected: they
    // keep the normal translation path.
    const wire = obj('Part::Part2DObjectPython', 'Wire045', [
      prop('Shape', { name: 'Part', attrs: { file: 'Wire045.Shape.brp' } }),
    ]);
    const r = translateObject(wire, () => undefined, undefined, new Set(['Wire045']));
    expect(r).toMatchObject({ kind: 'translated', reason: 'shape-asset' });
    if (r.kind === 'translated') {
      expect(r.calls[0]!.op).toBe('cad.import_brep');
      expect(r.calls[0]!.params).toEqual({ asset: 'Wire045.Shape' });
    }
    // whitelisted type stays on the normal path (no hijack)
    const box = obj('Part::Box', 'Box', [prop('Shape', { name: 'Part', attrs: { file: 'Box.brp' } })]);
    const rb = translateObject(box, () => undefined, undefined, new Set(['Box']));
    expect(rb.kind).toBe('translated');
    if (rb.kind === 'translated') expect(rb.reason).not.toBe('shape-asset');
  });

  it('bwbpt19: Touched feature depending on Invalid sketch is preserved-only (stale Shape not imported)', () => {
    const sketch = obj('Sketcher::SketchObject', 'Sketch002', []);
    sketch.state = { touched: true, invalid: true, error: 'Sketch with redundant constraints' };
    const pipe = obj('PartDesign::AdditivePipe', 'AdditivePipe', [
      prop('Profile', { name: 'Link', attrs: { value: 'Sketch002' } }),
      prop('Shape', { name: 'Part', attrs: { file: 'PartShape12.brp' } }),
    ]);
    pipe.state = { touched: true, invalid: false };
    const r = translateObject(pipe, () => undefined, [sketch, pipe], new Set(['AdditivePipe']));
    expect(r).toMatchObject({ kind: 'preserved-only', reason: 'feature-recompute-failed:invalid-dependency:Sketch002' });
  });

  it('GOTCHA (EngineBlock 2026-09-20): Shape-asset evidence PRECEDES python-opaque — a Proxy-bearing Draft circle with a Shape asset imports, not bakes', () => {
    // Draft circles carry Proxy (python-opaque evidence) AND a real Shape
    // .brp member. python-opaque baked them silently, downstream
    // Part::Extrusion got no variable → extrusion-missing-base. The asset
    // check must run first: geometry is an existing fact.
    const circle = obj('Part::Part2DObjectPython', 'Circle003', [
      prop('Proxy', { name: 'PythonObject', attrs: {} }),
      prop('Shape', { name: 'Part', attrs: { file: 'Circle003.Shape.brp' } }),
    ]);
    const r = translateObject(circle, () => undefined, undefined, new Set(['Circle003']));
    expect(r).toMatchObject({ kind: 'translated', reason: 'shape-asset' });
  });

  it('GOTCHA (hole_puzzle 2026-09-20): a shape-asset feature is a REAL variable — consumers (Fillet Base→Pocket) must resolve it', () => {
    // codegen registers variables only from calls (or non-identity
    // placements); a zero-call shape-asset object had NO variable, so a
    // downstream Fillet with Base→Pocket gapped fillet-missing-base even
    // though the dependency exists. The verdict must emit a real
    // cad.import_brep call so the asset becomes an addressable solid.
    const pocket = obj('PartDesign::Pocket', 'Pocket', [
      prop('Profile', { name: 'Link', attrs: { value: 'Sketch001' } }),
      prop('SubShape', { name: 'Part', attrs: { file: 'PartShape5.brp' } }),
    ]);
    const r = translateObject(pocket, () => undefined, undefined, new Set(['Pocket']));
    // P2-E6 (2026-11-12): parametric branch first; unresolvable profile lands
    // on the branch-internal fallback — same real import_brep call.
    expect(r).toMatchObject({ kind: 'translated', reason: 'shape-asset: pocket-missing-dependency fallback' });
    if (r.kind === 'translated') {
      expect(r.calls.length).toBe(1);
      expect(r.calls[0]!.op).toBe('cad.import_brep');
      // source carries the object identity; asset is the .brp member's
      // extension-less name (the asset resolver's directory-mode key rule)
      expect(r.calls[0]!.source).toBe('Pocket');
      expect(r.calls[0]!.params).toEqual({ asset: 'PartShape5' });
    }
  });
});

describe('P2-3 sweep / loft / helix (Part-workbench curve/loft features)', () => {
  function linkProp(name: string, target: string): [string, FcstdProperty] {
    return [name, {
      name, type: 'App::PropertyLink', tagName: 'Property',
      children: [{ name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value: target } }],
      valueText: '', attributes: {},
    }];
  }
  function linkListProp(name: string, targets: string[]): [string, FcstdProperty] {
    return [name, {
      name, type: 'App::PropertyLinkList', tagName: 'Property',
      children: [{
        name: 'LinkList', type: '', tagName: 'LinkList',
        children: targets.map((t) => ({
          name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value: t },
        })), valueXml: '', valueText: '', attributes: {},
      }],
      valueText: '', attributes: {},
    }];
  }
  function enumProp(name: string, value: string): [string, FcstdProperty] {
    return [name, {
      name, type: 'App::PropertyEnumeration', tagName: 'Property',
      children: [{ name: 'Integer', type: '', tagName: 'Integer', children: [], valueXml: '', valueText: '', attributes: { value } }],
      valueText: '', attributes: {},
    }];
  }

  it('whitelists the three Part-workbench sweep/loft/helix types', () => {
    expect(isWhitelisted('Part::Sweep')).toBe(true);
    expect(isWhitelisted('Part::Loft')).toBe(true);
    expect(isWhitelisted('Part::Helix')).toBe(true);
  });

  it('translates Part::Sweep Frenet+default transition → cad.sweepRaw({ frenet: true }) (N-3)', () => {
    // N-3 (2026-10-14): basic cad.sweep takes ZERO options (dual-kernel
    // intersection) — the old `{ frenet }` param was silently dropped by the
    // op wrapper. Frenet orientation must travel on sweepRaw.
    const profile = obj('Part::Circle', 'Circle', [prop('Radius', { name: 'Float', attrs: { value: '5' } })]);
    const spine = obj('Part::Line', 'Line', []);
    const sweep = obj('Part::Sweep', 'Sweep', [
      linkProp('Profile', 'Circle'),
      linkProp('Spine', 'Line'),
      enumProp('Mode', '0'), // Frenet
    ]);
    const v = translateObject(
      sweep,
      (dep) => (dep === 'Circle' ? 'circle0' : dep === 'Line' ? 'line0' : undefined),
      [sweep, profile, spine],
    );
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      const call = v.calls[0]!;
      expect(call.op).toBe('cad.sweepRaw');
      expect(call.inputs).toEqual(['circle0', 'line0']);
      expect(call.params).toEqual({ frenet: true });
    }
  });

  it('translates Part::Sweep Frenet=false + default transition → zero-option cad.sweep (N-3)', () => {
    // Frenet=false + Transformed is exactly the faijs kernel default
    // (basic sweep == sweepPipeShell(frenet=false), probe-verified identical
    // to orientation:'fixed') — the neutral dual-kernel op is correct here.
    const sweep = obj('Part::Sweep', 'Sweep', [
      linkProp('Profile', 'Circle'),
      linkProp('Spine', 'Line'),
      prop('Frenet', { name: 'Bool', attrs: { value: 'false' } }),
    ]);
    const v = translateObject(
      sweep,
      (dep) => (dep === 'Circle' ? 'circle0' : dep === 'Line' ? 'line0' : undefined),
      [sweep],
    );
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      const call = v.calls[0]!;
      expect(call.op).toBe('cad.sweep');
      expect(call.inputs).toEqual(['circle0', 'line0']);
      expect(call.params).toEqual({});
    }
  });

  it('maps Part::Sweep Transition enum indices to the CORRECT faijs names (N-3)', () => {
    // FreeCAD enum order (wiki, corpus-verified integer storage):
    // Transformed(0) / Right corner(1) / Round corner(2). The 2026-10-03
    // mapping ('1'→transformed, '2'→round) was wrong on both counts — it
    // labeled Right corner as Transformed and used a name faijs 0.33.2
    // does not accept.
    const expectTransition = (raw: string, expected: unknown, frenet = true) => {
      const sweep = obj('Part::Sweep', 'Sweep', [
        linkProp('Profile', 'Circle'),
        linkProp('Spine', 'Line'),
        prop('Frenet', { name: 'Bool', attrs: { value: frenet ? 'true' : 'false' } }),
        prop('Transition', { name: 'String', attrs: { value: raw } }),
      ]);
      const v = translateObject(
        sweep,
        (dep) => (dep === 'Circle' ? 'circle0' : dep === 'Line' ? 'line0' : undefined),
        [sweep],
      );
      expect(v.kind, `transition '${raw}'`).toBe('translated');
      if (v.kind === 'translated') {
        expect(v.calls[0]!.op, `transition '${raw}'`).toBe('cad.sweepRaw');
        expect(v.calls[0]!.params, `transition '${raw}'`).toEqual(expected);
      }
    };
    // 0 / Transformed → legacy alias 'right' == kernel default; Frenet rides
    // on the old sweepPipeShell path as a plain `frenet` flag.
    expectTransition('0', { frenet: true });
    expectTransition('Transformed', { frenet: true });
    // 1 / Right corner → sweepFull; GOTCHA: in the sweepFull path `frenet`
    // is ignored (toSweepFullOptions maps only `orientation`) — Frenet must
    // travel as orientation:'frenet' or it is silently dropped.
    expectTransition('1', { orientation: 'frenet', transitionMode: 'rightCorner' });
    expectTransition('Right corner', { orientation: 'frenet', transitionMode: 'rightCorner' });
    // 2 / Round corner → same shape of emission.
    expectTransition('2', { orientation: 'frenet', transitionMode: 'roundCorner' });
    expectTransition('Round corner', { orientation: 'frenet', transitionMode: 'roundCorner' });
    // Frenet=false + corner transitions: orientation must NOT be emitted.
    expectTransition('1', { transitionMode: 'rightCorner' }, false);
    expectTransition('2', { transitionMode: 'roundCorner' }, false);
  });

  it('bakes Part::Sweep with an unmapped Transition label (explicit, no silent default) (N-3)', () => {
    const sweep = obj('Part::Sweep', 'Sweep', [
      linkProp('Profile', 'Circle'),
      linkProp('Spine', 'Line'),
      prop('Transition', { name: 'String', attrs: { value: 'Bogus' } }),
    ]);
    const v = translateObject(sweep, () => undefined, [sweep]);
    expect(v).toMatchObject({ kind: 'baked', reason: 'sweep-transition-unmapped:Bogus' });
  });

  it('bakes Part::Sweep with Auxiliary mode (needs a second spine — unsupported)', () => {
    const sweep = obj('Part::Sweep', 'Sweep', [
      linkProp('Profile', 'Circle'),
      linkProp('Spine', 'Line'),
      enumProp('Mode', '2'), // Auxiliary
    ]);
    const v = translateObject(sweep, () => undefined, [sweep]);
    expect(v).toMatchObject({ kind: 'baked', reason: 'sweep-auxiliary-unsupported' });
  });

  it('bakes Part::Sweep missing its profile (explicit, no silent loss)', () => {
    const sweep = obj('Part::Sweep', 'Sweep', [linkProp('Spine', 'Line')]);
    const v = translateObject(sweep, () => undefined, [sweep]);
    expect(v).toMatchObject({ kind: 'baked', reason: 'sweep-missing-profile' });
  });

  it('translates Part::Sweep with the real corpus structure (Sections + Spine LinkSub)', () => {
    // 2026-09-24 corpus finding: real Part::Sweep carries the section in
    // `Sections` (App::PropertyLinkList, len 1), NOT `Profile`, and the path in
    // `Spine` (App::PropertyLinkSub { obj, subs }). The spine base is passed as
    // the spine argument; cad.sweep tolerates the face and uses its outer ring.
    // N-3 (2026-10-14): the real corpus never carries `Mode` at all —
    // orientation is the `Frenet` bool property; Mode='0' here is the legacy
    // defensive spelling. Frenet=true + default transition → sweepRaw.
    const sweep = obj('Part::Sweep', 'Sweep', [
      linkListProp('Sections', ['SketchA']),
      linkSubProp('Spine', 'SketchB', ['Edge2', 'Edge1']),
      enumProp('Mode', '0'),
    ]);
    const v = translateObject(
      sweep,
      (dep) => (dep === 'SketchA' ? 'a0' : dep === 'SketchB' ? 'b0' : undefined),
      [sweep],
    );
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      const call = v.calls[0]!;
      expect(call.op).toBe('cad.sweepRaw');
      expect(call.inputs).toEqual(['a0', 'b0']);
      expect(call.params).toEqual({ frenet: true });
    }
  });

  it('translates Part::Loft → cad.loft([s1, s2]) with sections as a positional array literal', () => {
    const loft = obj('Part::Loft', 'Loft', [linkListProp('Sections', ['SketchA', 'SketchB'])]);
    const v = translateObject(
      loft,
      (dep) => (dep === 'SketchA' ? 'a0' : dep === 'SketchB' ? 'b0' : undefined),
      [loft],
    );
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      const call = v.calls[0]!;
      expect(call.op).toBe('cad.loft');
      const lit = call.literals?.[0];
      // GOTCHA: the section array is a JsExpr literal so it survives codegen
      // renaming (inputVar already returns the renamed var), cf. edgeRefArgs.
      expect(isJsExpr(lit) ? lit.__jsExpr : lit).toBe('[a0, b0]');
    }
  });

  it('bakes Part::Loft with fewer than two sections', () => {
    const loft = obj('Part::Loft', 'Loft', [linkListProp('Sections', ['SketchA'])]);
    const v = translateObject(loft, () => undefined, [loft]);
    expect(v).toMatchObject({ kind: 'baked', reason: 'loft-missing-sections' });
  });

  it('bakes Part::Loft with Closed=true (option not exposed by cad.loft)', () => {
    const loft = obj('Part::Loft', 'Loft', [
      linkListProp('Sections', ['SketchA', 'SketchB']),
      prop('Closed', { name: 'Bool', attrs: { value: 'true' } }),
    ]);
    const v = translateObject(loft, () => undefined, [loft]);
    expect(v).toMatchObject({ kind: 'baked', reason: 'loft-closed-unsupported' });
  });

  // H14 (Beds, 2026-09-26): sketch sections are emitted in sketch-LOCAL frame
  // (cad.profile, no placement), and a Part::Loft has no 'Sketch' property so
  // codegen's M8.3 feature-placement step cannot re-orient them. Each sketch
  // section with a non-identity Placement must get its own cad.place BEFORE
  // the loft, otherwise all sections collapse onto the local XY plane and
  // ThruSections yields a degenerate zero-height solid (7 faces, volume 0).
  it('places sketch sections with non-identity Placement before lofting (H14 Beds regression)', () => {
    const sketchA = obj('Sketcher::SketchObject', 'SketchA', [
      // identity → must NOT be wrapped in a place call
      prop('Placement', { name: 'App::PropertyPlacement', attrs: {} }),
    ]);
    const sketchB = obj('Sketcher::SketchObject', 'SketchB', [
      prop('Placement', { name: 'PropertyPlacement', attrs: { Px: '0', Py: '0', Pz: '250', Q0: '0', Q1: '0', Q2: '0', Q3: '1' } }),
    ]);
    const loft = obj('Part::Loft', 'Loft', [linkListProp('Sections', ['SketchA', 'SketchB'])]);
    const v = translateObject(
      loft,
      (dep) => (dep === 'SketchA' ? 'a0' : dep === 'SketchB' ? 'b0' : undefined),
      [sketchA, sketchB, loft],
    );
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(v.calls).toHaveLength(2); // 1 place (SketchB only) + loft
      const place = v.calls[0]!;
      expect(place.op).toBe('cad.place');
      expect(place.inputs).toEqual(['b0']);
      expect(place.params.position).toEqual([0, 0, 250]);
      expect(place.params.rotation).toEqual([0, 0, 0, 1]);
      const loftCall = v.calls[1]!;
      expect(loftCall.op).toBe('cad.loft');
      const lit = loftCall.literals?.[0];
      // placed copy replaces the raw section var inside the array literal
      expect(isJsExpr(lit) ? lit.__jsExpr : lit).toBe('[a0, Loft__sec1]');
    }
  });

  it('does not place non-sketch sections (their emitting statement already placed them)', () => {
    const asset = obj('Part::Feature', 'SecAsset', []);
    const loft = obj('Part::Loft', 'Loft', [linkListProp('Sections', ['SecAsset', 'SketchB'])]);
    const sketchB = obj('Sketcher::SketchObject', 'SketchB', [
      prop('Placement', { name: 'PropertyPlacement', attrs: { Px: '0', Py: '0', Pz: '450', Q0: '0', Q1: '0', Q2: '0', Q3: '1' } }),
    ]);
    const v = translateObject(
      loft,
      (dep) => (dep === 'SecAsset' ? 'a0' : dep === 'SketchB' ? 'b0' : undefined),
      [asset, sketchB, loft],
    );
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      const placeCalls = v.calls.filter((c) => c.op === 'cad.place');
      expect(placeCalls).toHaveLength(1);
      expect(placeCalls[0]!.inputs).toEqual(['b0']); // only the sketch section
    }
  });

  it('translates Part::Helix → cad.helix({radius,pitch,turns}) deriving turns from Height/Pitch', () => {
    const h = obj('Part::Helix', 'Helix', [
      prop('Radius', { name: 'Float', attrs: { value: '5' } }),
      prop('Pitch', { name: 'Float', attrs: { value: '2' } }),
      prop('Height', { name: 'Float', attrs: { value: '20' } }),
    ]);
    const v = translateObject(h, () => undefined, [h]);
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      const call = v.calls[0]!;
      expect(call.op).toBe('cad.helix');
      expect(call.params).toEqual({ radius: 5, pitch: 2, turns: 10 });
    }
  });

  it('bakes Part::Helix with a cone Angle (helix-cone-unsupported)', () => {
    const h = obj('Part::Helix', 'Helix', [
      prop('Radius', { name: 'Float', attrs: { value: '5' } }),
      prop('Pitch', { name: 'Float', attrs: { value: '2' } }),
      prop('Height', { name: 'Float', attrs: { value: '20' } }),
      prop('Angle', { name: 'Float', attrs: { value: '15' } }),
    ]);
    const v = translateObject(h, () => undefined, [h]);
    expect(v).toMatchObject({ kind: 'baked', reason: 'helix-cone-unsupported' });
  });

  it('bakes Part::Helix missing radius (explicit, no silent loss)', () => {
    const h = obj('Part::Helix', 'Helix', [
      prop('Pitch', { name: 'Float', attrs: { value: '2' } }),
      prop('Height', { name: 'Float', attrs: { value: '20' } }),
    ]);
    const v = translateObject(h, () => undefined, [h]);
    expect(v).toMatchObject({ kind: 'baked', reason: 'helix-missing-radius' });
  });
});

describe('P2-F1 Part::Feature prism rebuild (brep-analytic wiring)', () => {
  // The rebuild map carries convert-time verdicts produced by
  // analyzePartFeatureBrp (kernel walk of the frozen .brp, constructive
  // volume verification). Here only the EMISION side is under test — the
  // verdicts are fixtures.
  const lineContour = (pts: [number, number][]): DraftContour => ({
    segments: pts.slice(0, -1).map((p, i) => lineSegment(p, pts[i + 1]!)),
    closed: true,
  });

  const prism = (contours: DraftContour[]): PrismRebuild => ({
    tier: 'prism',
    plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    contours,
    dir: [0, 0, 10],
  });

  const partFeature = obj('Part::Feature', 'Block', []);

  it('emits cad.sketchOnPlane + cad.extrude for a verified prism (reason brep-rebuilt:prism)', () => {
    const rebuilds = new Map<string, PartFeatureRebuild>([['Block', prism([lineContour([[0, 0], [30, 0], [30, 20], [0, 20], [0, 0]])])]]);
    const v = translateObject(partFeature, () => undefined, undefined, new Set(['Block']), undefined, undefined, undefined, undefined, undefined, rebuilds);
    expect(v.kind).toBe('translated');
    if (v.kind !== 'translated') return;
    expect(v.reason).toBe('brep-rebuilt:prism');
    expect(v.calls).toHaveLength(2);
    const face = v.calls[0]!;
    const solid = v.calls[1]!;
    expect(face.op).toBe('cad.sketchOnPlane');
    expect(face.out).toBe('Block__cap');
    expect(face.params['plane']).toEqual({ origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] });
    expect(solid.op).toBe('cad.extrude');
    expect(solid.out).toBe('Block');
    expect(solid.inputs).toEqual(['Block__cap']);
    expect(solid.literals).toEqual([[0, 0, 10]]);
  });

  it('emits sketchOnPlane + extrude + sketchOnPlane + extrude + subtract for a pocket prism (reason brep-rebuilt:pocket-prism)', () => {
    const pocketPrism: PartFeatureRebuild = {
      tier: 'pocket-prism',
      plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      contours: [lineContour([[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]])],
      dir: [0, 0, 4],
      pockets: [
        {
          plane: { origin: [5, 5, 2.5], normal: [0, 0, 1], xAxis: [1, 0, 0] },
          contours: [lineContour([[3.5, 3.5], [6.5, 3.5], [6.5, 6.5], [3.5, 6.5], [3.5, 3.5]])],
          dir: [0, 0, 1.5],
        },
      ],
    };
    const rebuilds = new Map<string, PartFeatureRebuild>([['Block', pocketPrism]]);
    const v = translateObject(partFeature, () => undefined, undefined, new Set(['Block']), undefined, undefined, undefined, undefined, undefined, rebuilds);
    expect(v.kind).toBe('translated');
    if (v.kind !== 'translated') return;
    expect(v.reason).toBe('brep-rebuilt:pocket-prism');
    expect(v.calls).toHaveLength(5);
    const [cap, base, pkFace, tool, cut] = v.calls as [typeof v.calls[0], typeof v.calls[0], typeof v.calls[0], typeof v.calls[0], typeof v.calls[0]];
    expect(cap.op).toBe('cad.sketchOnPlane');
    expect(cap.out).toBe('Block__cap');
    expect(base.op).toBe('cad.extrude');
    expect(base.out).toBe('Block__pbase');
    expect(base.inputs).toEqual(['Block__cap']);
    expect(pkFace.op).toBe('cad.sketchOnPlane');
    expect(pkFace.out).toBe('Block__pocket_0');
    expect(tool.op).toBe('cad.extrude');
    expect(tool.out).toBe('Block__ptool_0');
    expect(tool.literals).toEqual([[0, 0, 1.5]]);
    // the LAST subtract result takes the object's variable name
    expect(cut.op).toBe('cad.subtract');
    expect(cut.out).toBe('Block');
    expect(cut.inputs).toEqual(['Block__pbase', 'Block__ptool_0']);
    // faijs core subtract 静默退化缓解（016 Feature009）：必须显式 fuzzyValue，
    // 否则「实体 − 完全内部刀体」会返回零体积壳且无告警。
    expect(cut.params['fuzzyValue']).toBe(1e-6);
  });

  it('rebuilds a Part::MultiCommon through the same wiring (HJC Insert Common family)', () => {
    // P2-R3 Tier H: the MultiCommon's frozen boolean result is a shape carrier
    // like any Part::Feature — a constructively verified pocket-prism must
    // emit the same 5-op chain, not the shape-asset import_brep that blocked
    // the HJC_040 Insert files from shipping.
    const pocketPrism: PartFeatureRebuild = {
      tier: 'pocket-prism',
      plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      contours: [lineContour([[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]])],
      dir: [0, 0, 4],
      pockets: [
        {
          plane: { origin: [5, 5, 2.5], normal: [0, 0, 1], xAxis: [1, 0, 0] },
          contours: [lineContour([[3.5, 3.5], [6.5, 3.5], [6.5, 6.5], [3.5, 6.5], [3.5, 3.5]])],
          dir: [0, 0, 1.5],
        },
      ],
    };
    const multiCommon = obj('Part::MultiCommon', 'Common', [
      // `Shapes` LinkList exactly as FreeCAD saves it: common(Pad, Pocket)
      prop('Shapes', { name: 'LinkList', attrs: { 'type': 'App::PropertyLinkList' } }, [
        { name: 'Link', attrs: { value: 'Pad' } },
        { name: 'Link', attrs: { value: 'Pocket' } },
      ]),
    ]);
    const rebuilds = new Map<string, PartFeatureRebuild>([['Common', pocketPrism]]);
    const v = translateObject(multiCommon, () => undefined, undefined, new Set(['Common']), undefined, undefined, undefined, undefined, undefined, rebuilds);
    expect(v.kind).toBe('translated');
    if (v.kind !== 'translated') return;
    expect(v.reason).toBe('brep-rebuilt:pocket-prism');
    expect(v.calls).toHaveLength(5);
    const cut = v.calls[4]!;
    expect(cut.op).toBe('cad.subtract');
    expect(cut.out).toBe('Common');
    // P2-R3: the rebuild is self-contained, so its document-graph links
    // (Shapes → Pad/Pocket) travel as bookkeeping-only docConsumes on the
    // RESULT call — the flat root sweep must not compound the upstreams the
    // truth reference treats as referenced intermediates.
    expect(cut.docConsumes).toEqual(['Pad', 'Pocket']);
    // and WITHOUT a rebuild verdict it keeps the explicit shape-asset path
    // (kind 'translated' — the L3 import_brep call is the PURITY GATE's
    // rejection, not the translator's)
    const bare = translateObject(multiCommon, () => undefined, undefined, new Set(['Common']), undefined, undefined, undefined, undefined, undefined, new Map());
    expect(bare.kind).toBe('translated');
    if (bare.kind === 'translated') {
      expect(bare.calls.some((c) => c.op === 'cad.import_brep')).toBe(true);
    }
  });

  it('translates a resolvable Part::MultiCommon as cad.intersect first (semantic boolean beats rebuild)', () => {
    // 2026-11-15 MultiCommon endgame: when every `Shapes` member has a live
    // emitted variable, the honest translation is the parametric boolean
    // common `cad.intersect(Pad, Pocket)` — L1, members code-consumed, no
    // frozen rebuild needed. The rebuild path stays only as the fallback for
    // members that failed to resolve (the test above).
    const multiCommon = obj('Part::MultiCommon', 'Common', [
      prop('Shapes', { name: 'LinkList', attrs: { 'type': 'App::PropertyLinkList' } }, [
        { name: 'Link', attrs: { value: 'Pad' } },
        { name: 'Link', attrs: { value: 'Pocket' } },
      ]),
    ]);
    const rebuilds = new Map<string, PartFeatureRebuild>([['Common', prism([lineContour([[0, 0], [1, 1], [2, 0], [0, 0]])])]]);
    const inputVar = (name: string): string | undefined =>
      name === 'Pad' ? 'Pad' : name === 'Pocket' ? 'Pocket' : undefined;
    const v = translateObject(multiCommon, inputVar, undefined, new Set(['Common']), undefined, undefined, undefined, undefined, undefined, rebuilds);
    expect(v.kind).toBe('translated');
    if (v.kind !== 'translated') return;
    expect(v.calls).toHaveLength(1);
    const call = v.calls[0]!;
    expect(call.op).toBe('cad.intersect');
    expect(call.out).toBe('Common');
    expect(call.inputs).toEqual(['Pad', 'Pocket']);
  });

  it('lowers cap arcs to centerStartEndArc (never an angle slot at the degree-read boundary)', () => {
    // A contour with one arc: canonical contours carry RADIANS around (cx, cy).
    // 历史上（faijs 0.50）`arc` 角度槽要过 `angleSlotToRadians` 的纯数值启发式，
    // 会把小角度误判成度；0.51 起角度槽即弧度、该启发式已删，但发射端仍坚持
    // **不带角度**：`centerStartEndArc` 被直接消费，两个端点必须恰在同一圆上
    // （同时规避发射边界的任何单位歧义）。
    const arc = arcSegment([0, 0], [10, 5], [20, 0]);
    expect(arc).toBeDefined();
    const contour: DraftContour = { segments: [arc!, lineSegment([20, 0], [0, 0])], closed: true };
    const rebuilds = new Map<string, PartFeatureRebuild>([['Block', prism([contour])]]);
    const v = translateObject(partFeature, () => undefined, undefined, new Set(['Block']), undefined, undefined, undefined, undefined, undefined, rebuilds);
    expect(v.kind).toBe('translated');
    if (v.kind !== 'translated') return;
    const face = v.calls[0]!;
    const contours = face.params['contours'] as {
      segments: { kind: string; cx?: unknown; cy?: unknown; x1?: unknown; y1?: unknown; x2?: unknown; y2?: unknown; direction?: unknown }[];
    }[];
    const [seg, line] = contours[0]!.segments;
    expect(seg!.kind).toBe('centerStartEndArc');
    expect(seg!.direction).toBe('cw');
    for (const k of ['cx', 'cy', 'x1', 'y1', 'x2', 'y2'] as const) {
      expect(typeof seg![k], k).toBe('number');
    }
    // Exactly on one circle: |start−c| === |end−c| (faijs rebuilds the curve
    // from one radius; a mismatch here resurfaces as E_PROFILE_OPEN).
    const num = (v: unknown): number => v as number;
    const cx = num(seg!.cx), cy = num(seg!.cy);
    const r1 = Math.hypot(num(seg!.x1) - cx, num(seg!.y1) - cy);
    const r2 = Math.hypot(num(seg!.x2) - cx, num(seg!.y2) - cy);
    expect(Math.abs(r1 - r2)).toBeLessThan(1e-9);
    // Junction unification: this arc's end IS the line's start, its start IS
    // the line's end (closed seam) — bit-exact, not merely close.
    expect([seg!.x2, seg!.y2]).toEqual([line!.x1, line!.y1]);
    expect([seg!.x1, seg!.y1]).toEqual([line!.x2, line!.y2]);
  });

  it('falls through to the explicit shape-asset path on a gap verdict (never a silent prism)', () => {
    const rebuilds = new Map<string, PartFeatureRebuild>([['Block', { tier: 'gap', reason: 'not-a-prism' }]]);
    const v = translateObject(partFeature, () => undefined, undefined, new Set(['Block']), undefined, undefined, undefined, undefined, undefined, rebuilds);
    // current explicit path for a non-whitelisted carrier: the frozen-load
    // call the purity gate turns into a brep-dependency KNOWN-GAP downstream.
    expect(v.kind).toBe('translated');
    if (v.kind !== 'translated') return;
    expect(v.reason).toBe('shape-asset');
    expect(v.calls[0]!.op).toBe('cad.import_brep');
  });

  it('keeps the pre-P2-F1 behavior when no rebuild plan exists', () => {
    const v = translateObject(partFeature, () => undefined, undefined, new Set(['Block']));
    expect(v.kind).toBe('translated');
    if (v.kind !== 'translated') return;
    expect(v.reason).toBe('shape-asset');
  });

  it('emits per-solid prism rebuilds + cad.compound for a verified compound', () => {
    const twoSolids: PartFeatureRebuild = {
      tier: 'compound',
      solids: [
        { ...prism([lineContour([[0, 0], [5, 0], [5, 5], [0, 5], [0, 0]])]), dir: [5, 0, 0] },
        { ...prism([lineContour([[0, 0], [5, 0], [5, 5], [0, 5], [0, 0]])]), dir: [5, 0, 0] },
      ],
    };
    const rebuilds = new Map<string, PartFeatureRebuild>([['Block', twoSolids]]);
    const v = translateObject(partFeature, () => undefined, undefined, new Set(['Block']), undefined, undefined, undefined, undefined, undefined, rebuilds);
    expect(v.kind).toBe('translated');
    if (v.kind !== 'translated') return;
    expect(v.reason).toBe('brep-rebuilt:compound');
    expect(v.calls).toHaveLength(5);
    const [cap0, solid0, cap1, solid1, compound] = v.calls as [CadCall, CadCall, CadCall, CadCall, CadCall];
    expect(cap0.op).toBe('cad.sketchOnPlane');
    expect(cap0.out).toBe('Block__cap0');
    expect(solid0.op).toBe('cad.extrude');
    expect(solid0.out).toBe('Block__solid0');
    expect(solid0.inputs).toEqual(['Block__cap0']);
    expect(cap1.out).toBe('Block__cap1');
    expect(solid1.out).toBe('Block__solid1');
    expect(compound.op).toBe('cad.compound');
    expect(compound.out).toBe('Block');
    expect(compound.params['members']).toEqual(['Block__solid0', 'Block__solid1']);
    expect(compound.inputs).toEqual(['Block__solid0', 'Block__solid1']);
  });
});

describe('P2-R1 Part::Feature revolute rebuild (brep-analytic wiring)', () => {
  const lineContour = (pts: [number, number][]): DraftContour => ({
    segments: pts.slice(0, -1).map((p, i) => lineSegment(p, pts[i + 1]!)),
    closed: true,
  });

  const partFeature = obj('Part::Feature', 'Can', []);

  const revolute: PartFeatureRebuild = {
    tier: 'revolute',
    // shaft about z, half-profile 0..20 axial x 0..6 radial y
    plane: { origin: [0, 0, 7], normal: [0, 1, 0], xAxis: [0, 0, 1] },
    contours: [lineContour([[0, 0], [0, 6], [20, 6], [20, 0], [0, 0]])],
    axis: [0, 0, 1],
    at: [0, 0, 7],
  };

  it('emits cad.sketchOnPlane + cad.revolve for a verified revolute (reason brep-rebuilt:revolute)', () => {
    const rebuilds = new Map<string, PartFeatureRebuild>([['Can', revolute]]);
    const v = translateObject(partFeature, () => undefined, undefined, new Set(['Can']), undefined, undefined, undefined, undefined, undefined, rebuilds);
    expect(v.kind).toBe('translated');
    if (v.kind !== 'translated') return;
    expect(v.reason).toBe('brep-rebuilt:revolute');
    expect(v.calls).toHaveLength(2);
    const [profile, solid] = v.calls as [CadCall, CadCall];
    expect(profile.op).toBe('cad.sketchOnPlane');
    expect(profile.out).toBe('Can__profile');
    expect(profile.params['plane']).toEqual({ origin: [0, 0, 7], normal: [0, 1, 0], xAxis: [0, 0, 1] });
    expect(solid.op).toBe('cad.revolve');
    expect(solid.out).toBe('Can');
    // positional profile input (A3 GOTCHA) + full turn.
    // faijs 0.51：angle 单位是弧度（2π = 整周），at 改名 axisPoint。
    expect(solid.inputs).toEqual(['Can__profile']);
    expect(solid.params['axis']).toEqual([0, 0, 1]);
    expect(solid.params['axisPoint']).toEqual([0, 0, 7]);
    expect(solid.params['angle']).toBeCloseTo(2 * Math.PI, 12);
  });

  it('emits per-solid mixed rebuilds (prism extrude + revolute revolve) + cad.compound', () => {
    const mixed: PartFeatureRebuild = {
      tier: 'compound',
      solids: [
        {
          tier: 'prism',
          plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
          contours: [lineContour([[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]])],
          dir: [0, 0, 10],
        },
        revolute,
      ],
    };
    const rebuilds = new Map<string, PartFeatureRebuild>([['Can', mixed]]);
    const v = translateObject(partFeature, () => undefined, undefined, new Set(['Can']), undefined, undefined, undefined, undefined, undefined, rebuilds);
    expect(v.kind).toBe('translated');
    if (v.kind !== 'translated') return;
    expect(v.reason).toBe('brep-rebuilt:compound');
    expect(v.calls).toHaveLength(5);
    const [cap0, solid0, profile1, solid1, compound] = v.calls as [CadCall, CadCall, CadCall, CadCall, CadCall];
    expect(cap0.op).toBe('cad.sketchOnPlane');
    expect(solid0.op).toBe('cad.extrude');
    expect(solid0.out).toBe('Can__solid0');
    expect(profile1.op).toBe('cad.sketchOnPlane');
    expect(profile1.out).toBe('Can__profile1');
    expect(solid1.op).toBe('cad.revolve');
    expect(solid1.out).toBe('Can__solid1');
    expect(solid1.inputs).toEqual(['Can__profile1']);
    expect(compound.op).toBe('cad.compound');
    expect(compound.params['members']).toEqual(['Can__solid0', 'Can__solid1']);
  });
});

describe('P2-R2 Part::Feature face rebuild (brep-analytic wiring)', () => {
  const lineContour = (pts: [number, number][]): DraftContour => ({
    segments: pts.slice(0, -1).map((p, i) => lineSegment(p, pts[i + 1]!)),
    closed: true,
  });

  const partFeature = obj('Part::Feature', 'Symbol', []);

  // Man04/Woman02 shape class: one planar face, 10×10 outer + 4×4 square
  // hole (contours in the face's own plane frame, origin at its centroid).
  const face: FaceRebuild = {
    tier: 'face',
    plane: { origin: [5, 5, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    contours: [
      lineContour([[-5, -5], [5, -5], [5, 5], [-5, 5], [-5, -5]]),
      lineContour([[-2, -2], [2, -2], [2, 2], [-2, 2], [-2, -2]]),
    ],
  };

  it('emits ONE cad.sketchOnPlane carrying outer + hole contours (reason brep-rebuilt:face)', () => {
    const rebuilds = new Map<string, PartFeatureRebuild>([['Symbol', face]]);
    const v = translateObject(partFeature, () => undefined, undefined, new Set(['Symbol']), undefined, undefined, undefined, undefined, undefined, rebuilds);
    expect(v.kind).toBe('translated');
    if (v.kind !== 'translated') return;
    expect(v.reason).toBe('brep-rebuilt:face');
    // the face IS the result: one call, the sketch var is the object itself
    expect(v.calls).toHaveLength(1);
    const call = v.calls[0]!;
    expect(call.op).toBe('cad.sketchOnPlane');
    expect(call.out).toBe('Symbol');
    expect(call.inputs).toEqual([]);
    expect(call.params['plane']).toEqual({ origin: [5, 5, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] });
    const contours = call.params['contours'] as { segments: { kind: string }[] }[];
    expect(contours).toHaveLength(2);
    expect(contours.every((c) => c.segments.length === 4)).toBe(true);
    expect(contours.every((c) => c.segments.every((s) => s.kind === 'line'))).toBe(true);
  });
});

describe('P3-1 Part::Feature planar wire rebuild (brep-analytic wiring)', () => {
  const partFeature = obj('Part::Feature', 'Path', []);
  const wire: WireRebuild = {
    tier: 'wire',
    plane: { origin: [1, 2, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    contours: [{
      closed: false,
      segments: [
        lineSegment([0, 0], [5, 0]),
        {
          kind: 'spline', degree: 2, poles: [5, 0, 6, 1, 7, 0],
          knots: [0, 1], multiplicities: [3, 3], periodic: false,
          first: 0, last: 1, x1: 5, y1: 0, x2: 7, y2: 0,
        },
      ],
    }],
  };

  it('emits ONE cad.sketchOnPlane(as:wire) preserving line + spline segments', () => {
    const rebuilds = new Map<string, PartFeatureRebuild>([['Path', wire]]);
    const v = translateObject(partFeature, () => undefined, undefined, new Set(['Path']), undefined, undefined, undefined, undefined, undefined, rebuilds);
    expect(v.kind).toBe('translated');
    if (v.kind !== 'translated') return;
    expect(v.reason).toBe('brep-rebuilt:wire');
    expect(v.calls).toHaveLength(1);
    const call = v.calls[0]!;
    expect(call.op).toBe('cad.sketchOnPlane');
    expect(call.out).toBe('Path');
    expect(call.inputs).toEqual([]);
    expect(call.params['as']).toBe('wire');
    expect(call.params['plane']).toEqual({ origin: [1, 2, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] });
    const contours = call.params['contours'] as DraftContour[];
    expect(contours).toHaveLength(1);
    expect(contours[0]!.closed).toBe(false);
    expect(contours[0]!.segments.map((s) => s.kind)).toEqual(['line', 'spline']);
    const spline = contours[0]!.segments[1]!;
    if (spline.kind !== 'spline') return;
    expect(spline.degree).toBe(2);
    expect(spline.poles).toEqual([5, 0, 6, 1, 7, 0]);
    expect(spline.first).toBe(0);
    expect(spline.last).toBe(1);
  });
});

describe('P2-R4 T-A Part::Feature stacked-chamfer-prism rebuild (brep-analytic wiring)', () => {
  const lineContour = (pts: [number, number][]): DraftContour => ({
    segments: pts.slice(0, -1).map((p, i) => lineSegment(p, pts[i + 1]!)),
    closed: true,
  });

  const partFeature = obj('Part::Feature', 'Nut', []);

  /** audit-only spec (the emission reads selector + width, never the specs). */
  const lineSpec = (a: [number, number, number], b: [number, number, number]): StackedChamferEdgeSpec => ({
    kind: 'line',
    level: 2,
    side: -1,
    a,
    b,
    dir: [b[0] - a[0], b[1] - a[1], b[2] - a[2]],
    center: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2],
    radius: 0,
  });

  // hex-nut-shaped plan: 2 slabs (stack along z) + one w=0.3 chamfer group
  // whose selector the convert-time rehearsal already proved.
  const stacked: StackedChamferPrismRebuild = {
    tier: 'stacked-chamfer-prism',
    u: [0, 0, 1],
    levels: [0, 1, 2],
    slabs: [
      {
        plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
        contours: [lineContour([[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]])],
        dir: [0, 0, 1],
      },
      {
        plane: { origin: [0, 0, 1], normal: [0, 0, 1], xAxis: [1, 0, 0] },
        contours: [lineContour([[1, 1], [9, 1], [9, 9], [1, 9], [1, 1]])],
        dir: [0, 0, 1],
      },
    ],
    groups: [
      {
        width: 0.3,
        selector: '>Z and %LINE',
        specs: [lineSpec([0, 1, 2], [10, 1, 2]), lineSpec([0, 9, 2], [10, 9, 2])],
      },
    ],
    targetVol: 190,
    targetCom: [5, 5, 0.9736842105263158],
  };

  it('emits per-slab sketchOnPlane + extrude, variadic union, then one chamfer per proven width group', () => {
    const rebuilds = new Map<string, PartFeatureRebuild>([['Nut', stacked]]);
    const v = translateObject(partFeature, () => undefined, undefined, new Set(['Nut']), undefined, undefined, undefined, undefined, undefined, rebuilds);
    expect(v.kind).toBe('translated');
    if (v.kind !== 'translated') return;
    expect(v.reason).toBe('brep-rebuilt:stacked-chamfer-prism');
    // 2 slabs × (sketch + extrude) + union + chamfer
    expect(v.calls).toHaveLength(6);
    const [sk0, sl0, sk1, sl1, union, chamfer] = v.calls as [CadCall, CadCall, CadCall, CadCall, CadCall, CadCall];
    expect(sk0.op).toBe('cad.sketchOnPlane');
    expect(sk0.out).toBe('Nut__stack_sk0');
    expect(sl0.op).toBe('cad.extrude');
    expect(sl0.out).toBe('Nut__stack_slab0');
    expect(sl0.inputs).toEqual(['Nut__stack_sk0']);
    expect(sl0.literals).toEqual([[0, 0, 1]]);
    expect(sk1.out).toBe('Nut__stack_sk1');
    expect(sl1.out).toBe('Nut__stack_slab1');
    expect(union.op).toBe('cad.union');
    expect(union.out).toBe('Nut__stack_body');
    expect(union.inputs).toEqual(['Nut__stack_slab0', 'Nut__stack_slab1']);
    // the LAST chamfer result takes the object's variable name
    expect(chamfer.op).toBe('cad.chamfer');
    expect(chamfer.out).toBe('Nut');
    expect(chamfer.inputs).toEqual(['Nut__stack_body']);
    expect(chamfer.params['edges']).toBe('>Z and %LINE');
    expect(chamfer.params['type']).toBe('equal');
    expect(chamfer.params['width']).toBeCloseTo(0.3, 12);
  });

  it('OCCT-only %TYPE selector emits an explicit cad.edges(base, sel, { kernel: \'occt\' }) Selection for the chamfer slot', () => {
    const plan: StackedChamferPrismRebuild = {
      ...stacked,
      groups: [{ width: 0.3, selector: '>Z and %CIRCLE', specs: stacked.groups[0]!.specs }],
    };
    const rebuilds = new Map<string, PartFeatureRebuild>([['Nut', plan]]);
    const v = translateObject(partFeature, () => undefined, undefined, new Set(['Nut']), undefined, undefined, undefined, undefined, undefined, rebuilds);
    expect(v.kind).toBe('translated');
    if (v.kind !== 'translated') return;
    expect(v.calls).toHaveLength(7);
    const [, , , , , sel, chamfer] = v.calls as [CadCall, CadCall, CadCall, CadCall, CadCall, CadCall, CadCall];
    expect(sel.op).toBe('cad.edges');
    expect(sel.out).toBe('Nut__stack_sel0');
    expect(sel.inputs).toEqual(['Nut__stack_body']);
    expect(sel.literals).toEqual(['>Z and %CIRCLE']);
    expect(sel.params).toEqual({ kernel: 'occt' });
    expect(chamfer.op).toBe('cad.chamfer');
    expect(chamfer.params['edges']).toEqual({ __jsExpr: 'Nut__stack_sel0' });
  });

  it('a lone unchamfered slab stack is the plain prism chain: sketches + extrudes + union, terminal var is the object', () => {
    const plan: StackedChamferPrismRebuild = { ...stacked, groups: [] };
    const rebuilds = new Map<string, PartFeatureRebuild>([['Nut', plan]]);
    const v = translateObject(partFeature, () => undefined, undefined, new Set(['Nut']), undefined, undefined, undefined, undefined, undefined, rebuilds);
    expect(v.kind).toBe('translated');
    if (v.kind !== 'translated') return;
    expect(v.reason).toBe('brep-rebuilt:stacked-chamfer-prism');
    expect(v.calls).toHaveLength(5);
    const [sk0, sl0, _sk1, sl1, union] = v.calls as [CadCall, CadCall, CadCall, CadCall, CadCall];
    expect(sk0.op).toBe('cad.sketchOnPlane');
    expect(sl0.out).toBe('Nut__stack_slab0');
    expect(sl1.out).toBe('Nut__stack_slab1');
    // no chamfer follows: the union IS the member (terminal var)
    expect(union.op).toBe('cad.union');
    expect(union.out).toBe('Nut');
  });

  it('a single unchamfered slab extrudes straight to the object var (no union, no intermediate)', () => {
    const plan: StackedChamferPrismRebuild = { ...stacked, slabs: [stacked.slabs[0]!], groups: [] };
    const rebuilds = new Map<string, PartFeatureRebuild>([['Nut', plan]]);
    const v = translateObject(partFeature, () => undefined, undefined, new Set(['Nut']), undefined, undefined, undefined, undefined, undefined, rebuilds);
    expect(v.kind).toBe('translated');
    if (v.kind !== 'translated') return;
    expect(v.calls).toHaveLength(2);
    const [sk0, ext] = v.calls as [CadCall, CadCall];
    expect(sk0.op).toBe('cad.sketchOnPlane');
    expect(sk0.out).toBe('Nut__stack_sk0');
    expect(ext.op).toBe('cad.extrude');
    expect(ext.out).toBe('Nut');
  });

  it('a group without its rehearsal-proven selector never emits (baked stacked-chamfer-selector-unproven)', () => {
    const plan: StackedChamferPrismRebuild = {
      ...stacked,
      groups: [{ width: 0.3, selector: '', specs: stacked.groups[0]!.specs }],
    };
    const rebuilds = new Map<string, PartFeatureRebuild>([['Nut', plan]]);
    const v = translateObject(partFeature, () => undefined, undefined, new Set(['Nut']), undefined, undefined, undefined, undefined, undefined, rebuilds);
    expect(v).toMatchObject({ kind: 'baked', reason: 'stacked-chamfer-selector-unproven' });
  });

  it('a failed convert-time rehearsal surfaces as an explicit emit-chain-unsupported bake, never the generic fall-through', () => {
    const rebuilds = new Map<string, PartFeatureRebuild>([
      ['Nut', { tier: 'gap', reason: 'emit-chain-unsupported:selector-unreachable' }],
    ]);
    const v = translateObject(partFeature, () => undefined, undefined, new Set(['Nut']), undefined, undefined, undefined, undefined, undefined, rebuilds);
    expect(v).toMatchObject({ kind: 'baked', reason: 'emit-chain-unsupported:selector-unreachable' });
  });
});

describe('P2-R4 T-C Part::Feature turned-nut rebuild (revolve∩prism emission)', () => {
  const partFeature = obj('Part::Feature', 'Nut', []);

  it('emits the rehearsal-proven chain: prism sketch + extrude, profile sketch + revolve 2π, intersect — terminal var is the object', () => {
    // hex outer loop (6 lines) + bore circle (two half arcs) — the mid-section
    const hex: DraftContour = {
      segments: [
        lineSegment([1, 0], [0.5, Math.sqrt(3) / 2]),
        lineSegment([0.5, Math.sqrt(3) / 2], [-0.5, Math.sqrt(3) / 2]),
        lineSegment([-0.5, Math.sqrt(3) / 2], [-1, 0]),
        lineSegment([-1, 0], [-0.5, -Math.sqrt(3) / 2]),
        lineSegment([-0.5, -Math.sqrt(3) / 2], [0.5, -Math.sqrt(3) / 2]),
        lineSegment([0.5, -Math.sqrt(3) / 2], [1, 0]),
      ],
      closed: true,
    };
    const bore: DraftContour = {
      segments: [arcSegment([0.5, 0], [-0.5, 0], [0, 0.5])!, arcSegment([-0.5, 0], [0.5, 0], [0, -0.5])!],
      closed: true,
    };
    const plan: TurnedNutRebuild = {
      tier: 'turned-nut',
      prismPlane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      prismContours: [hex, bore],
      prismDir: [0, 0, 2.4],
      profilePlane: { origin: [0, 0, 0], normal: [0, 1, 0], xAxis: [0, 0, 1] },
      profileContour: {
        segments: [
          lineSegment([0, 0.5], [0, 1.1]),
          lineSegment([0, 1.1], [0.4, 1.2]),
          lineSegment([0.4, 1.2], [0.4, 1.5]),
          lineSegment([0.4, 1.5], [0, 1.6]),
          lineSegment([0, 1.6], [0, 2.4]),
          lineSegment([0, 2.4], [-0.4, 1.5]),
          lineSegment([-0.4, 1.5], [-0.4, 1.2]),
          lineSegment([-0.4, 1.2], [0, 0.5]),
        ],
        closed: true,
      },
      axis: [0, 0, 1],
      at: [0, 0, 0],
      targetVol: 43.28630686052812,
      targetCom: [0, 0, 1.2],
    };
    const rebuilds = new Map<string, PartFeatureRebuild>([['Nut', plan]]);
    const v = translateObject(partFeature, () => undefined, undefined, new Set(['Nut']), undefined, undefined, undefined, undefined, undefined, rebuilds);
    expect(v.kind).toBe('translated');
    if (v.kind !== 'translated') return;
    expect(v.reason).toBe('brep-rebuilt:turned-nut');
    // prism sketch + extrude + profile sketch + revolve + intersect
    expect(v.calls).toHaveLength(5);
    const [prismSk, ext, profSk, rev, inter] = v.calls as [CadCall, CadCall, CadCall, CadCall, CadCall];
    expect(prismSk.op).toBe('cad.sketchOnPlane');
    expect(prismSk.out).toBe('Nut__nut_prism');
    expect((prismSk.params['contours'] as unknown[]).length).toBe(2);
    expect(prismSk.params['plane']).toEqual({ origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] });
    expect(ext.op).toBe('cad.extrude');
    expect(ext.out).toBe('Nut__nut_prismbody');
    expect(ext.inputs).toEqual(['Nut__nut_prism']);
    expect(ext.literals).toEqual([[0, 0, 2.4]]);
    expect(profSk.op).toBe('cad.sketchOnPlane');
    expect(profSk.out).toBe('Nut__nut_profile');
    expect((profSk.params['contours'] as unknown[]).length).toBe(1);
    expect(rev.op).toBe('cad.revolve');
    expect(rev.out).toBe('Nut__nut_ring');
    expect(rev.inputs).toEqual(['Nut__nut_profile']);
    expect(rev.params['axis']).toEqual([0, 0, 1]);
    expect(rev.params['axisPoint']).toEqual([0, 0, 0]);
    expect(rev.params['angle']).toBeCloseTo(2 * Math.PI, 12);
    expect(inter.op).toBe('cad.intersect');
    expect(inter.out).toBe('Nut');
    expect(inter.inputs).toEqual(['Nut__nut_prismbody', 'Nut__nut_ring']);
  });
});

describe('S5 65-34: oblique Pad UpToLast 静态冻结（L3′）', () => {
  function linkProp(name: string, target: string): [string, FcstdProperty] {
    return [name, {
      name, type: 'App::PropertyLink', tagName: 'Property',
      children: [{ name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value: target } }],
      valueText: '', attributes: {},
    }];
  }
  function sketchWithQuat(qx: string, qw: string): FcstdObject {
    const sk = obj('Sketcher::SketchObject', 'Sketch001', [prop('Placement', { name: 'PropertyPlacement', attrs: {} })]);
    sk.properties.get('Placement')!.children = [{
      name: 'PropertyPlacement', type: '', tagName: 'PropertyPlacement',
      children: [], valueXml: '', valueText: '',
      attributes: { Px: '0', Py: '0', Pz: '0', Q0: qx, Q1: '0', Q2: '0', Q3: qw },
    }];
    return sk;
  }
  function padWithFrozenShape(): { pad: FcstdObject; base: FcstdObject } {
    const base = obj('PartDesign::Pad', 'BasePad', [
      prop('Type', { name: 'String', attrs: { value: 'Length' } }),
      linkProp('Profile', 'Sketch0'),
    ]);
    const pad = obj('PartDesign::Pad', 'Pad001', [
      linkProp('Profile', 'Sketch001'),
      linkProp('BaseFeature', 'BasePad'),
      prop('Type', { name: 'String', attrs: { value: 'UpToLast' } }),
      prop('Shape', { name: 'Part', attrs: { file: 'Pad001.Shape.brp' } }),
    ]);
    return { pad, base };
  }
  const dep = (name: string): string | undefined =>
    name === 'Sketch001' || name === 'Sketch0' ? 'sketch0' : name === 'BasePad' ? 'base0' : undefined;

  it('oblique normal + frozen Shape → shape-asset L3-prime import (no kernel last overshoot)', () => {
    const { pad, base } = padWithFrozenShape();
    const sketch = sketchWithQuat('0.3826834323650898', '0.9238795325112867');
    const v = translateObject(pad, dep, [pad, base, sketch], new Set(['Pad001']));
    expect(v).toMatchObject({ kind: 'translated', reason: 'shape-asset: pad-uptolast-oblique-bbox-overshoot' });
    if (v.kind === 'translated') {
      expect(v.calls[0]!.op).toBe('cad.import_brep');
      expect(v.calls[0]!.params).toEqual({ asset: 'Pad001.Shape' });
    }
  });

  it('axis-aligned normal keeps parametric cad.extrude upTo:last even with frozen Shape', () => {
    const { pad, base } = padWithFrozenShape();
    const sketch = sketchWithQuat('0', '1');
    const v = translateObject(pad, dep, [pad, base, sketch], new Set(['Pad001']));
    expect(v).toMatchObject({ kind: 'translated', reason: 'pad-UpToLast-via-baseFeature' });
    if (v.kind === 'translated') expect(v.calls[0]!.op).toBe('cad.extrude');
  });
});

describe('S6 keys: MultiFuse 静态过滤负体积操作数', () => {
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
  function multiFuse(name: string, targets: readonly string[]): FcstdObject {
    return obj('Part::MultiFuse', name, [linkListProp('Shapes', targets)]);
  }
  const dep = (name: string): string | undefined => name;
  function translateWithNegatives(o: FcstdObject, negatives: ReadonlySet<string>) {
    return translateObject(
      o, dep,
      undefined, undefined, undefined, undefined, undefined, undefined,
      undefined, undefined, undefined, undefined, undefined, undefined,
      negatives,
    );
  }

  it('filters a negative-volume operand and keeps remaining union (two positives)', () => {
    const v = translateWithNegatives(multiFuse('Fusion', ['Extrude002', 'Connect003_solid', 'Tool']), new Set(['Connect003_solid']));
    expect(v).toMatchObject({ kind: 'translated', reason: 'multifuse-filter-negative-solid' });
    if (v.kind === 'translated') {
      expect(v.calls[0]!.op).toBe('cad.union');
      expect(v.calls[0]!.inputs).toEqual(['Extrude002', 'Tool']);
    }
  });

  it('emits compound-of-one when filtering leaves a single positive operand', () => {
    const v = translateWithNegatives(multiFuse('Fusion', ['Connect003_solid', 'Extrude002']), new Set(['Connect003_solid']));
    expect(v).toMatchObject({ kind: 'translated', reason: 'multifuse-filter-negative-solid:single-operand' });
    if (v.kind === 'translated') {
      expect(v.calls[0]!.op).toBe('cad.compound');
      expect(v.calls[0]!.inputs).toEqual(['Extrude002']);
      expect(v.calls[0]!.params).toEqual({ members: ['Extrude002'] });
    }
  });

  it('degrades to preserved-only when every operand is negative', () => {
    const v = translateWithNegatives(multiFuse('Fusion', ['BadA', 'BadB']), new Set(['BadA', 'BadB']));
    expect(v).toMatchObject({ kind: 'preserved-only', reason: 'multifuse-negative-solid-only' });
  });

  it('leaves normal all-positive MultiFuse as cad.union', () => {
    const v = translateWithNegatives(multiFuse('Fusion', ['A', 'B']), new Set());
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(v.calls[0]!.op).toBe('cad.union');
      expect(v.calls[0]!.inputs).toEqual(['A', 'B']);
    }
  });

  it('imports the frozen Shape when a single-operand MultiFuse has one (100)', () => {
    const o = multiFuse('Fusion', ['Extrude']);
    o.properties.set('Shape', {
      name: 'Shape', type: 'Part::PropertyPartShape', tagName: 'Property',
      children: [{ name: 'Part', type: '', tagName: 'Part', children: [], valueXml: '', valueText: '', attributes: { file: 'PartShape8.brp' } }],
      valueText: '', attributes: {},
    });
    const v = translateObject(
      o, dep, undefined, new Set(['Fusion']), undefined, undefined, undefined,
      undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    );
    expect(v).toMatchObject({ kind: 'translated', reason: 'shape-asset: multifuse-single-operand' });
    if (v.kind === 'translated') {
      expect(v.calls[0]!.op).toBe('cad.import_brep');
      expect(v.calls[0]!.params).toEqual({ asset: 'PartShape8' });
      // 操作数仍登记为被消费，避免上游形状被 lower() 误判为 truth root。
      expect(v.calls[0]!.docConsumes).toEqual(['Extrude']);
    }
  });

  it('falls back to compound-of-one when a single-operand MultiFuse has no .brp member', () => {
    const v = translateObject(
      multiFuse('Fusion', ['Extrude']), dep, undefined, new Set(['Fusion']),
      undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      undefined, undefined, undefined,
    );
    expect(v).toMatchObject({ kind: 'translated', reason: 'multifuse-single-operand identity (compound-of-one)' });
    if (v.kind === 'translated') expect(v.calls[0]!.op).toBe('cad.compound');
  });
});

describe('S5 电磁线圈: Draft Array 极阵列 Fuse=false 逐副本 compound', () => {
  function linkProp(name: string, target: string): [string, FcstdProperty] {
    return [name, {
      name, type: 'App::PropertyLink', tagName: 'Property',
      children: [{ name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value: target } }],
      valueText: '', attributes: {},
    }];
  }
  function draftPolar(fuse?: string): FcstdObject {
    const props: [string, FcstdProperty][] = [
      prop('ArrayType', { name: 'Integer', attrs: { value: '1' } }),
      prop('NumberPolar', { name: 'Integer', attrs: { value: '3' } }),
      prop('Angle', { name: 'Float', attrs: { value: '360' } }),
      linkProp('Base', 'BaseShape'),
    ];
    if (fuse !== undefined) props.push(prop('Fuse', { name: 'Boolean', attrs: { value: fuse } }));
    return obj('Part::FeaturePython', 'Array', props);
  }
  const base = obj('Part::Feature', 'BaseShape', []);
  const dep = (name: string): string | undefined => name === 'BaseShape' ? 'BaseShape' : undefined;

  it('Fuse=false (default absent): emits place copies + compound, no fused circularPattern', () => {
    const arr = draftPolar();
    const v = translateObject(arr, dep, [arr, base], undefined);
    expect(v).toMatchObject({ kind: 'translated', reason: 'draft-array-polar-unfused' });
    if (v.kind === 'translated') {
      expect(v.calls.map((c) => c.op)).toEqual(['cad.place', 'cad.place', 'cad.compound']);
      expect(v.calls[2]!.params).toEqual({ members: ['BaseShape', 'Array__copy1', 'Array__copy2'] });
    }
  });

  it('Fuse=true keeps fused circularPattern path', () => {
    const arr = draftPolar('true');
    const v = translateObject(arr, dep, [arr, base], undefined);
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(v.calls.map((c) => c.op)).toEqual(['cad.circularPattern']);
    }
  });
});

describe('library 036: dressup entries in pattern Originals cut their AddSubShape', () => {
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

  // FC 036 PolarPattern007.Originals = [Pad015, Chamfer004]（BaseFeature=Chamfer004）。
  const pad = obj('PartDesign::Pad', 'Pad015', []);
  const chamfer = obj('PartDesign::Chamfer', 'Chamfer004', [
    prop('AddSubShape', { name: 'Part', attrs: { file: 'PartShape153.brp' } }),
  ]);
  const pp = obj('PartDesign::PolarPattern', 'PolarPattern007', [
    linkProp('BaseFeature', 'Chamfer004'),
    linkListProp('Originals', ['Pad015', 'Chamfer004']),
    prop('Axis', { name: 'LinkSub', attrs: { value: 'Z_Axis013' } }),
    prop('Angle', { name: 'Float', attrs: { value: '360' } }),
    prop('Occurrences', { name: 'Integer', attrs: { value: '6' } }),
  ]);

  it('cuts the dressup AddSubShape after fusing the additive original', () => {
    const v = translateObject(
      pp,
      (dep) => (dep === 'Pad015' ? 'Pad015' : dep === 'Chamfer004' ? 'Chamfer004' : undefined),
      [pad, chamfer, pp],
    );
    expect(v.kind).toBe('translated');
    if (v.kind !== 'translated') return;
    // dressup 的 AddSubShape 刀体经 prelude import，随阵列变换后从累积体切除
    const imports = v.calls.filter((c) => c.op === 'cad.import_brep');
    expect(imports).toHaveLength(1);
    // prelude 调用挂在模式特征上（与 Hole/G1-pipe 同约定）：source=模式对象名，
    // 变量 out=PolarPattern007__dstool1，资产是该 dressup 的 AddSubShape。
    expect(imports[0]!).toMatchObject({
      source: 'PolarPattern007',
      out: 'PolarPattern007__dstool1',
      params: { asset: 'PartShape153' },
    });
    const pats = v.calls.filter((c) => c.op === 'cad.circularPattern');
    expect(pats).toHaveLength(2);
    // Pad015 不是 BaseFeature（BaseFeature=Chamfer004）→ occ 份全量。
    expect(pats[0]!.inputs).toEqual(['Pad015']);
    expect(pats[0]!.literals![1]).toBe(6);
    // Chamfer004 虽与 BaseFeature 同名，但它是 dressup 原件：FC 语义是把它
    // 的 AddSubShape **全部 occ 份**随阵列变换后切除，绝不按自发原件补 occ−1
    // （036 实测少切一份 = +0.376337mm³）。故无 place 预置、count=occ。
    expect(pats[1]!.inputs).toEqual(['PolarPattern007__dstool1']);
    expect(pats[1]!.literals![1]).toBe(6);
    expect(v.calls.some((c) => c.op === 'cad.place')).toBe(false);
    const subs = v.calls.filter((c) => c.op === 'cad.subtract');
    expect(subs).toHaveLength(1);
    expect(v.calls[v.calls.length - 1]).toMatchObject({ out: 'PolarPattern007', op: 'cad.subtract' });
    // 阵列减性折叠布尔与 pocket-prism 同口径：显式 fuzzyValue=1e-6（消共盖零体积
    // 搭边，见 PATTERN_CUT_FUZZY），并仍强制 clearance=0。
    expect(v.calls[v.calls.length - 1]!.params).toMatchObject({ clearance: 0, fuzzyValue: 1e-6 });
    expect(v.calls.some((c) => (c.inputs as readonly string[]).includes('Chamfer004'))).toBe(false);
  });

  // bench 37e718eb2a（2026-12-27）：PolarPattern 的 BaseFeature 就是一个**减性**
  // 原件（Pocket）时，旧版按自发原件跳过 k=0。但基体里那份切除并未生效——链上
  // 随后的加性原件把 k=0 副本 fuse 回去重填了空腔：候选−真值布尔差恰为一个
  // 刀体（386,520.49，bbox 与原刀一致），worst 0.033 vs v18 纯参数化产物的
  // 5.4e-9。故 self-skip 只对加性原件成立（基体的 fuse 已含其 k=0，恒等可省）。
  it('subtractive self original is NOT identity-skipped (bench 37e718eb2a)', () => {
    const pocket = obj('PartDesign::Pocket', 'Pocket076', []);
    const pp = obj('PartDesign::PolarPattern', 'PolarPattern', [
      linkProp('BaseFeature', 'Pocket076'),
      linkListProp('Originals', ['Pocket076']),
      prop('Axis', { name: 'LinkSub', attrs: { value: 'Z_Axis' } }),
      prop('Angle', { name: 'Float', attrs: { value: '360' } }),
      prop('Occurrences', { name: 'Integer', attrs: { value: '4' } }),
    ]);
    const v = translateObject(
      pp,
      (dep) => (dep === 'Pocket076' ? 'Pocket076' : undefined),
      [pocket, pp],
      undefined, // shapeCarriers
      undefined, // brokenShapeAssets
      undefined, // filletEdgesData
      undefined, // mirrorPlanes
      undefined, // edgeRemaps
      undefined, // frameCarrierSketchNames
      undefined, // partFeatureRebuilds
      (key) => (key === 'Pocket076_cut' ? 'Pocket076_cut' : undefined), // lookupVar
    );
    expect(v.kind).toBe('translated');
    if (v.kind !== 'translated') return;
    const pats = v.calls.filter((c) => c.op === 'cad.circularPattern');
    expect(pats).toHaveLength(1);
    expect(pats[0]!.inputs).toEqual(['Pocket076_cut']);
    expect(pats[0]!.literals![1]).toBe(4); // count=occ，不跳恒等副本
    expect(v.calls.some((c) => c.op === 'cad.place')).toBe(false);
    expect(v.calls[v.calls.length - 1]).toMatchObject({ out: 'PolarPattern', op: 'cad.subtract' });
  });

  it('all-dressup Originals become a subtract-only pattern instead of a gap', () => {
    const bare = obj('PartDesign::Fillet', 'Fillet001', [
      prop('AddSubShape', { name: 'Part', attrs: { file: 'Fillet001.AddSub.brp' } }),
    ]);
    const pp2 = obj('PartDesign::LinearPattern', 'LinearPattern001', [
      linkProp('BaseFeature', 'Fillet001'),
      linkListProp('Originals', ['Fillet001']),
      prop('Direction', { name: 'LinkSub', attrs: { value: 'Z_Axis' } }),
      prop('Length', { name: 'Float', attrs: { value: '30' } }),
      prop('Occurrences', { name: 'Integer', attrs: { value: '3' } }),
    ]);
    const v = translateObject(pp2, () => 'Fillet001', [bare, pp2]);
    expect(v.kind).toBe('translated');
    if (v.kind !== 'translated') return;
    expect(v.calls.some((c) => c.op === 'cad.import_brep')).toBe(true);
    expect(v.calls[v.calls.length - 1]).toMatchObject({ out: 'LinearPattern001', op: 'cad.subtract' });
  });

  it('dressup without a serialized AddSubShape is an explicit gap', () => {
    const bare = obj('PartDesign::Fillet', 'Fillet001', []);
    const pp3 = obj('PartDesign::LinearPattern', 'LinearPattern002', [
      linkProp('BaseFeature', 'Fillet001'),
      linkListProp('Originals', ['Fillet001']),
      prop('Direction', { name: 'LinkSub', attrs: { value: 'Z_Axis' } }),
      prop('Length', { name: 'Float', attrs: { value: '30' } }),
      prop('Occurrences', { name: 'Integer', attrs: { value: '3' } }),
    ]);
    const v = translateObject(pp3, () => 'Fillet001', [bare, pp3]);
    expect(v.kind).toBe('baked');
    if (v.kind === 'baked') expect(v.reason).toContain('dressup-addsub-shape-missing:Fillet001');
  });
});

describe('S5 扇叶: 松散 PolarPattern 排除恒等原件（FreeCAD 重算口径）', () => {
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
  const pad = obj('PartDesign::Pad', 'Pad', []);
  const pipe = obj('PartDesign::AdditivePipe', 'AdditivePipe', [
    linkProp('BaseFeature', 'Pad'),
    prop('Shape', { name: 'Part', attrs: { file: 'AdditivePipe.Shape.brp' } }),
  ]);
  const pp = obj('PartDesign::PolarPattern', 'PolarPattern', [
    linkProp('BaseFeature', 'Pad'),
    linkListProp('Originals', ['AdditivePipe']),
    prop('Axis', { name: 'LinkSub', attrs: { value: 'Z_Axis' } }),
    prop('Angle', { name: 'Float', attrs: { value: '360' } }),
    prop('Occurrences', { name: 'Integer', attrs: { value: '6' } }),
  ]);

  it('loose pattern with BaseFeature=original.BaseFeature emits rotations k=1..occ-1 only', () => {
    const v = translateObject(
      pp,
      (dep) => (dep === 'AdditivePipe' ? 'AdditivePipe' : dep === 'Pad' ? 'Pad' : undefined),
      [pad, pipe, pp],
    );
    expect(v).toMatchObject({ kind: 'translated', reason: 'polar-pattern-loose-exclude-identity' });
    if (v.kind === 'translated') {
      expect(v.calls.filter((c) => c.op === 'cad.place')).toHaveLength(5);
      expect(v.calls.filter((c) => c.op === 'cad.union')).toHaveLength(4);
      expect(v.calls.some((c) => c.op === 'cad.circularPattern')).toBe(false);
      expect(v.calls[v.calls.length - 1]).toMatchObject({ out: 'PolarPattern', op: 'cad.union' });
    }
  });
});

describe('prepareContoursForEmission — near-zero coordinate snap', () => {
  // faijs 0.54 `geometry2d/curve2d.ts addCurveToBBox` 只检查非负轴极值角；
  // 端点上 ~1e-15 的残渣让整圆拆出的半圆弧参数区间落入负半轴，−π/2（底部）
  // 极值被漏检 → 外轮廓 bbox 缩水 → organiseBlueprints 把内孔判到外轮廓之外
  // （孔环变材料岛）。发射边界把 |v|≤1e-9 的分量吸附为 +0 即规避该缺陷。
  const epsA = -4.532431118118384e-15;
  const epsB = -3.1086244689504383e-15;

  it('snaps sub-tolerance components to +0, leaves real-scale residue alone, never mutates input', () => {
    const contour = {
      closed: false,
      segments: [
        { kind: 'line', x1: -8, y1: 0, x2: 8, y2: epsA },
        { kind: 'centerStartEndArc', cx: 0, cy: epsB, x1: 8, y1: epsB, x2: -8, y2: epsA, direction: 'ccw' as const },
        { kind: 'line', x1: -8, y1: 0, x2: 8, y2: 1e-6 },
      ],
    };
    const before = JSON.stringify(contour);
    const out = prepareContoursForEmission([contour]);
    const segs = out[0]!.segments as Record<string, unknown>[];
    // junction unification first pulls neighbours onto each other's endpoints;
    // the snap then zeroes every residue that unification preserved.
    expect(segs[0]).toMatchObject({ y1: 0, y2: 0 });
    expect(segs[1]).toMatchObject({ cx: 0, cy: 0, x1: 8, y1: 0, x2: -8, y2: 0 });
    expect(segs[2]!.y2).toBe(1e-6); // 1e-6 是真实尺度残渣，不得吸附
    expect(JSON.stringify(contour)).toBe(before);
  });
});

describe('P1-3 Thickness -> cad.shell', () => {
  const base = (target: string, subs: string[]): [string, FcstdProperty] => linkSubProp('Base', target, subs);
  const faces = (target: string, subs: string[]): [string, FcstdProperty] => linkSubProp('Faces', target, subs);
  const dep = (d: string): string | undefined => (d === 'Pad001' ? 'Pad001' : undefined);

  it('maps PartDesign::Thickness to cad.shell with faceRef openFaces and Reversed->outward', () => {
    const t = obj('PartDesign::Thickness', 'Thickness', [
      base('Pad001', ['Face5']),
      prop('Value', { name: 'Float', attrs: { value: '3' } }),
      prop('Reversed', { name: 'Bool', attrs: { value: 'true' } }),
      prop('Join', { name: 'Integer', attrs: { value: '0' } }),
    ]);
    const v = translateObject(t, dep);
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      const call = v.calls[0]!;
      expect(call.op).toBe('cad.shell');
      expect(call.inputs).toEqual(['Pad001']);
      expect(call.params).toMatchObject({ thickness: 3, joinType: 'arc', outward: false });
      const open = call.params['openFaces'] as unknown[];
      expect(open.map((e) => (isTopoRefExpr(e) ? renderTopoRef(e) : isJsExpr(e) ? e.__jsExpr : e))).toEqual(['cad.faces(Pad001).nth(4, { kernel: \'occt\' })']);
    }
  });

  it('maps Part::Thickness signed Value to thickness/outward and Join=1 to intersection', () => {
    const t = obj('Part::Thickness', 'Thickness', [
      faces('Pad001', ['Face2', 'Face3']),
      prop('Value', { name: 'Float', attrs: { value: '1.5' } }),
      prop('Join', { name: 'Integer', attrs: { value: '1' } }),
    ]);
    const v = translateObject(t, dep);
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      const call = v.calls[0]!;
      expect(call.op).toBe('cad.shell');
      expect(call.inputs).toEqual(['Pad001']);
      expect(call.params).toMatchObject({ thickness: 1.5, joinType: 'intersection', outward: true });
      const open = call.params['openFaces'] as unknown[];
      expect(open.map((e) => (isTopoRefExpr(e) ? renderTopoRef(e) : isJsExpr(e) ? e.__jsExpr : e))).toEqual([
        'cad.faces(Pad001).nth(1, { kernel: \'occt\' })', 'cad.faces(Pad001).nth(2, { kernel: \'occt\' })',
      ]);
    }
  });
});

describe('P1-4 PartDesign Pipe / Loft -> cad.sweepRaw / cad.loft', () => {
  const linkList = (name: string, targets: string[]): [string, FcstdProperty] => [
    name,
    {
      name,
      type: 'App::PropertyLinkList',
      tagName: 'Property',
      children: [{
        name: 'LinkList',
        type: '',
        tagName: 'LinkList',
        children: targets.map((value) => ({
          name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value },
        })),
        valueXml: '', valueText: '', attributes: { count: String(targets.length) },
      }],
      valueXml: '', valueText: '', attributes: {},
    },
  ];
  const sketch = (name: string): FcstdObject => obj('Sketcher::SketchObject', name, []);
  const deps = (d: string): string | undefined =>
    ['SketchProfile', 'SketchSpine', 'SketchA', 'SketchB'].includes(d) ? d : undefined;

  it('maps AdditivePipe Standard/Transformed to cad.sweepRaw with explicit transitionMode', () => {
    const pipe = obj('PartDesign::AdditivePipe', 'AdditivePipe', [
      linkSubProp('Profile', 'SketchProfile', []),
      linkSubProp('Spine', 'SketchSpine', []),
      prop('Mode', { name: 'Enumeration', attrs: { value: '0' } }),
      prop('Transformation', { name: 'Enumeration', attrs: { value: '0' } }),
      prop('Transition', { name: 'Enumeration', attrs: { value: '0' } }),
    ]);
    const v = translateObject(pipe, deps, [sketch('SketchProfile'), sketch('SketchSpine'), pipe]);
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(v.calls[0]).toMatchObject({
        out: 'AdditivePipe', op: 'cad.sweepRaw', inputs: ['SketchProfile', 'SketchSpine'],
        params: { transitionMode: 'transformed' },
      });
    }
  });

  it('rejects pipe whose spine sketch is an A5 cad.profile face fallback', () => {
    const pipe = obj('PartDesign::AdditivePipe', 'AdditivePipe', [
      linkSubProp('Profile', 'SketchProfile', []),
      linkSubProp('Spine', 'SketchSpine', []),
      prop('Mode', { name: 'Enumeration', attrs: { value: '0' } }),
      prop('Transformation', { name: 'Enumeration', attrs: { value: '0' } }),
      prop('Transition', { name: 'Enumeration', attrs: { value: '0' } }),
      prop('Shape', { name: 'Part', attrs: { file: 'AdditivePipe.Shape.brp' } }),
    ]);
    const v = translateObject(
      pipe, deps, [sketch('SketchProfile'), sketch('SketchSpine'), pipe], new Set(['AdditivePipe']),
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      undefined, new Set(['SketchSpine']),
    );
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(v.calls[0]?.op).toBe('cad.import_brep');
      expect(v.reason).toContain('pipe-nonreplay-input');
    }
  });

  it('maps SubtractivePipe Frenet/RightCorner to sweepRaw orientation:frenet + rightCorner', () => {
    const pipe = obj('PartDesign::SubtractivePipe', 'SubtractivePipe', [
      linkSubProp('Profile', 'SketchProfile', []),
      linkSubProp('Spine', 'SketchSpine', []),
      prop('Mode', { name: 'Enumeration', attrs: { value: '2' } }),
      prop('Transformation', { name: 'Enumeration', attrs: { value: '0' } }),
      prop('Transition', { name: 'Enumeration', attrs: { value: '1' } }),
    ]);
    const v = translateObject(pipe, deps, [sketch('SketchProfile'), sketch('SketchSpine'), pipe]);
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(v.calls[0]).toMatchObject({
        out: 'SubtractivePipe', op: 'cad.sweepRaw',
        params: { transitionMode: 'rightCorner', orientation: 'frenet' },
      });
    }
  });

  it('falls back pipe Mode=Auxiliary to frozen Shape asset', () => {
    const pipe = obj('PartDesign::AdditivePipe', 'AdditivePipe', [
      linkSubProp('Profile', 'SketchProfile', []),
      linkSubProp('Spine', 'SketchSpine', []),
      prop('Mode', { name: 'Enumeration', attrs: { value: '3' } }),
      prop('Transformation', { name: 'Enumeration', attrs: { value: '0' } }),
      prop('Transition', { name: 'Enumeration', attrs: { value: '0' } }),
      prop('Shape', { name: 'Part', attrs: { file: 'AdditivePipe.Shape.brp' } }),
    ]);
    const v = translateObject(pipe, deps, [sketch('SketchProfile'), sketch('SketchSpine'), pipe],
      new Set(['AdditivePipe']));
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(v.calls[0]?.op).toBe('cad.import_brep');
      expect(v.reason).toContain('pipe-mode-unsupported');
    }
  });

  it('maps AdditiveLoft Profile + Sections to cad.loft and carries ruled:false/closed', () => {
    const loft = obj('PartDesign::AdditiveLoft', 'AdditiveLoft', [
      linkSubProp('Profile', 'SketchA', []),
      linkList('Sections', ['SketchB']),
      prop('Ruled', { name: 'Bool', attrs: { value: 'false' } }),
      prop('Closed', { name: 'Bool', attrs: { value: 'true' } }),
      prop('Reversed', { name: 'Bool', attrs: { value: 'false' } }),
      prop('Midplane', { name: 'Bool', attrs: { value: 'false' } }),
    ]);
    // closed 需要 >=3 截面 → 2 截面按静态判定回退
    const v2 = translateObject(loft, deps, [sketch('SketchA'), sketch('SketchB'), loft],
      new Set(['AdditiveLoft']));
    expect(v2.kind).toBe('translated');
    if (v2.kind === 'translated') expect(v2.calls[0]?.op).toBe('cad.import_brep');
    const openLoft = obj('PartDesign::AdditiveLoft', 'AdditiveLoft', [
      linkSubProp('Profile', 'SketchA', []),
      linkList('Sections', ['SketchB']),
      prop('Ruled', { name: 'Bool', attrs: { value: 'false' } }),
      prop('Closed', { name: 'Bool', attrs: { value: 'false' } }),
      prop('Reversed', { name: 'Bool', attrs: { value: 'false' } }),
      prop('Midplane', { name: 'Bool', attrs: { value: 'false' } }),
    ]);
    const v = translateObject(openLoft, deps, [sketch('SketchA'), sketch('SketchB'), openLoft]);
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      const call = v.calls.at(-1)!;
      expect(call).toMatchObject({ out: 'AdditiveLoft', op: 'cad.loft', params: { ruled: false } });
      expect(call.literals?.map((l) => (isJsExpr(l) ? l.__jsExpr : l))).toEqual(['[SketchA, SketchB]']);
    }
  });
});


describe('P1-6 FeatureBase -> cad.clone', () => {
  const shapeProp = (name: string): [string, FcstdProperty] =>
    prop('Shape', { name: 'Part', attrs: { file: `${name}.Shape.brp` } });

  it('maps PartDesign::FeatureBase with resolvable BaseFeature to cad.clone', () => {
    const fb = obj('PartDesign::FeatureBase', 'Clone', [prop('BaseFeature', { name: 'Link', attrs: { value: 'Body001' } })]);
    const v = translateObject(fb, (d) => (d === 'Body001' ? 'Body001' : undefined), undefined, new Set(['Clone']));
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(v.calls[0]).toMatchObject({ out: 'Clone', op: 'cad.clone', inputs: ['Body001'] });
      expect(v.reason).toBe('featurebase-clone');
    }
  });

  it('falls back FeatureBase with missing BaseFeature to its frozen Shape asset', () => {
    const fb = obj('PartDesign::FeatureBase', 'Clone', [shapeProp('Clone')]);
    const v = translateObject(fb, () => undefined, undefined, new Set(['Clone']));
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(v.calls[0]?.op).toBe('cad.import_brep');
      expect(v.reason).toContain('featurebase-missing-base');
    }
  });

  it('clones without place for a world-frame base when FeatureBase Placement equals the base', () => {
    const pl = { Px: '0', Py: '4', Pz: '0', Q0: '0', Q1: '0', Q2: '0', Q3: '1' };
    const fb = obj('PartDesign::FeatureBase', 'Clone', [
      prop('BaseFeature', { name: 'Link', attrs: { value: 'Base' } }),
      prop('Placement', { name: 'PropertyPlacement', attrs: pl }),
      shapeProp('Clone'),
    ]);
    const base = obj('Part::Feature', 'Base', [
      prop('Placement', { name: 'PropertyPlacement', attrs: pl }),
    ]);
    const v = translateObject(fb, (d) => (d === 'Base' ? 'Base' : undefined), [base], new Set(['Clone']));
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(v.calls).toHaveLength(1);
      expect(v.calls[0]).toMatchObject({ out: 'Clone', op: 'cad.clone', inputs: ['Base'] });
      expect(v.reason).toBe('featurebase-clone');
    }
  });

  it('emits cad.clone + cad.place(delta) for a world-frame base with different Placement', () => {
    const fb = obj('PartDesign::FeatureBase', 'Clone', [
      prop('BaseFeature', { name: 'Link', attrs: { value: 'Base' } }),
      prop('Placement', { name: 'PropertyPlacement', attrs: { Px: '0', Py: '4', Pz: '0', Q0: '0', Q1: '0', Q2: '0', Q3: '1' } }),
      shapeProp('Clone'),
    ]);
    const base = obj('Part::Feature', 'Base', [
      prop('Placement', { name: 'PropertyPlacement', attrs: { Px: '0', Py: '3', Pz: '0', Q0: '0', Q1: '0', Q2: '0', Q3: '1' } }),
    ]);
    const v = translateObject(fb, (d) => (d === 'Base' ? 'Base' : undefined), [base], new Set(['Clone']));
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(v.calls).toHaveLength(2);
      expect(v.calls[0]).toMatchObject({ out: 'Clone__raw', op: 'cad.clone', inputs: ['Base'] });
      expect(v.calls[1]).toMatchObject({ out: 'Clone', op: 'cad.place', inputs: ['Clone__raw'] });
      const params = v.calls[1]!.params as { rotation: number[]; position: number[] };
      expect(params.position.map((x) => Math.round(x * 1e9) / 1e9)).toEqual([0, 1, 0]);
      expect(params.rotation.map((x) => Math.round(x * 1e9) / 1e9)).toEqual([0, 0, 0, 1]);
      expect(v.reason).toBe('featurebase-clone-place');
    }
  });

  it('clones without place when FeatureBase Placement equals the base Body Placement', () => {
    const pl = { Px: '0', Py: '4', Pz: '0', Q0: '0', Q1: '0', Q2: '0', Q3: '1' };
    const fb = obj('PartDesign::FeatureBase', 'Clone', [
      prop('BaseFeature', { name: 'Link', attrs: { value: 'Body001' } }),
      prop('Placement', { name: 'PropertyPlacement', attrs: pl }),
      shapeProp('Clone'),
    ]);
    const base = obj('PartDesign::Body', 'Body001', [
      prop('Placement', { name: 'PropertyPlacement', attrs: pl }),
    ]);
    const v = translateObject(fb, (d) => (d === 'Body001' ? 'Body001' : undefined), [base], new Set(['Clone']));
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(v.calls).toHaveLength(1);
      expect(v.calls[0]).toMatchObject({ out: 'Clone', op: 'cad.clone', inputs: ['Body001'] });
      expect(v.reason).toBe('featurebase-clone');
    }
  });

  it('emits cad.clone + cad.place(delta) when FeatureBase Placement differs from the base Body Placement', () => {
    const fb = obj('PartDesign::FeatureBase', 'Clone', [
      prop('BaseFeature', { name: 'Link', attrs: { value: 'Body001' } }),
      prop('Placement', { name: 'PropertyPlacement', attrs: { Px: '0', Py: '4', Pz: '0', Q0: '0', Q1: '0', Q2: '0', Q3: '1' } }),
      shapeProp('Clone'),
    ]);
    const base = obj('PartDesign::Body', 'Body001', [
      prop('Placement', { name: 'PropertyPlacement', attrs: { Px: '0', Py: '3', Pz: '0', Q0: '0', Q1: '0', Q2: '0', Q3: '1' } }),
    ]);
    const v = translateObject(fb, (d) => (d === 'Body001' ? 'Body001' : undefined), [base], new Set(['Clone']));
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(v.calls).toHaveLength(2);
      expect(v.calls[0]).toMatchObject({ out: 'Clone__raw', op: 'cad.clone', inputs: ['Body001'] });
      expect(v.calls[1]).toMatchObject({ out: 'Clone', op: 'cad.place', inputs: ['Clone__raw'] });
      const params = v.calls[1]!.params as { rotation: number[]; position: number[] };
      expect(params.position.map((x) => Math.round(x * 1e9) / 1e9)).toEqual([0, 1, 0]);
      expect(params.rotation.map((x) => Math.round(x * 1e9) / 1e9)).toEqual([0, 0, 0, 1]);
      expect(v.reason).toBe('featurebase-clone-place');
    }
  });

  it('freezes non-identity FeatureBase when the base Placement is unknown', () => {
    const fb = obj('PartDesign::FeatureBase', 'Clone', [
      prop('BaseFeature', { name: 'Link', attrs: { value: 'Body001' } }),
      prop('Placement', { name: 'PropertyPlacement', attrs: { Px: '0', Py: '4', Pz: '0', Q0: '0', Q1: '0', Q2: '0', Q3: '1' } }),
      shapeProp('Clone'),
    ]);
    const v = translateObject(fb, (d) => (d === 'Body001' ? 'Body001' : undefined), undefined, new Set(['Clone']));
    expect(v.kind).toBe('translated');
    if (v.kind === 'translated') {
      expect(v.calls[0]?.op).toBe('cad.import_brep');
      expect(v.reason).toContain('featurebase-missing-base-placement');
    }
  });
});

describe('P1-8 Pocket/Hole parametric tool rebuild (zero import_brep)', () => {
  const lineContour = (pts: [number, number][]): DraftContour => ({
    segments: pts.slice(0, -1).map((p, i) => lineSegment(p, pts[i + 1]!)),
    closed: true,
  });
  const holeObj = () => obj('PartDesign::Hole', 'Hole', [
    prop('BaseFeature', { name: 'Link', attrs: { value: 'Base' } }),
  ]);
  const baseObj = () => obj('PartDesign::Pad', 'Base', []);

  it('Hole with a verified prism tool emits sketchOnPlane + extrude + subtract (reason hole-rebuilt:prism)', () => {
    const plan: SubtractiveToolPlan = {
      source: 'addsub',
      plan: {
        tier: 'prism',
        plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
        contours: [lineContour([[0, 0], [4, 0], [4, 4], [0, 4], [0, 0]])],
        dir: [0, 0, -5],
      },
    };
    const rebuilds = new Map<string, SubtractiveToolPlan>([['Hole', plan]]);
    const hole = holeObj();
    const v = translateObject(
      hole,
      (d) => (d === 'Base' ? 'Base' : undefined),
      [baseObj(), hole],
      undefined, undefined, undefined, undefined, undefined, undefined,
      undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      undefined, undefined, undefined, rebuilds,
    );
    expect(v.kind).toBe('translated');
    if (v.kind !== 'translated') return;
    expect(v.reason).toBe('hole-rebuilt:prism');
    expect(v.calls.map((c) => c.op)).toEqual(['cad.sketchOnPlane', 'cad.extrude', 'cad.subtract']);
    expect(v.calls[0]!.out).toBe('Hole_cut__cap');
    expect(v.calls[1]!.out).toBe('Hole_cut');
    expect(v.calls[1]!.inputs).toEqual(['Hole_cut__cap']);
    // 世界方向用 object 形态发射（{length, normal}），避免 codegen 的 sketch-frame
    // 重定向把 [0,0,-5] 再乘 Profile 草图法向（qq/10mm Hole002 实证）。
    expect(v.calls[1]!.literals).toBeUndefined();
    expect(v.calls[1]!.params).toEqual({ length: 5, normal: [0, 0, -1] });
    const cut = v.calls[2]!;
    expect(cut.out).toBe('Hole');
    expect(cut.inputs).toEqual(['::body-chain-base::', 'Hole_cut']);
    expect(cut.params['fuzzyValue']).toBe(1e-6);
  });

  it('oblique prism tool emits normal extrude + shear applyMatrix (det=1)', () => {
    const plan: SubtractiveToolPlan = {
      source: 'addsub',
      plan: {
        tier: 'prism',
        plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
        contours: [lineContour([[0, 0], [2, 0], [2, 2], [0, 2], [0, 0]])],
        dir: [0, 30, 5],
      },
    };
    const rebuilds = new Map<string, SubtractiveToolPlan>([['Hole', plan]]);
    const hole = holeObj();
    const v = translateObject(
      hole,
      (d) => (d === 'Base' ? 'Base' : undefined),
      [baseObj(), hole],
      undefined, undefined, undefined, undefined, undefined, undefined,
      undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      undefined, undefined, undefined, rebuilds,
    );
    expect(v.kind).toBe('translated');
    if (v.kind !== 'translated') return;
    expect(v.calls.map((c) => c.op)).toEqual([
      'cad.sketchOnPlane', 'cad.extrude', 'cad.applyMatrix', 'cad.subtract',
    ]);
    // 先沿端帽法向（+Z * h=5）拉出正棱柱，再用剪切矩阵把 z=5 端帽平移到 dir。
    expect(v.calls[1]!.literals).toBeUndefined();
    expect(v.calls[1]!.params).toEqual({ length: 5, normal: [0, 0, 1] });
    const m = v.calls[2]!.literals![0] as number[][];
    expect(m).toHaveLength(4);
    expect(m[3]).toEqual([0, 0, 0, 1]);
    // 端帽 z=0 固定：L*[x,y,0] = [x,y,0]
    expect(m[0]!.slice(0, 3)).toEqual([1, 0, 0]);
    expect(m[1]!.slice(0, 3)).toEqual([0, 1, 6]);
    expect(m[2]!.slice(0, 3)).toEqual([0, 0, 1]);
    // 顶盖 z=5 平移 +30 in y：L*[0,0,5]+t = [0,30,5]
    const y = m[1]![2]! * 5 + m[1]![3]!;
    expect(y).toBeCloseTo(30, 6);
  });

  it('Hole without a verified plan keeps the shape-asset L3′ fallback reason', () => {
    const hole = holeObj();
    const v = translateObject(
      hole,
      (d) => (d === 'Base' ? 'Base' : undefined),
      [baseObj(), hole],
      new Set(['Hole']),
    );
    expect(v.kind).toBe('translated');
    if (v.kind !== 'translated') return;
    expect(v.reason).toBe('shape-asset');
    expect(v.calls[0]!.op).toBe('cad.import_brep');
  });
});

describe('W6b-2: BOPTools FeatureSlice → cad.split', () => {
  const realEnum = (name: string, index: number, values: string[]): [string, FcstdProperty] => [
    name,
    {
      name, type: 'App::PropertyEnumeration', tagName: 'Property', valueXml: '', valueText: '', attributes: {},
      children: [
        { name: 'Mode', type: '', tagName: 'Integer', children: [], valueXml: '', valueText: '', attributes: { value: String(index), CustomEnum: 'true' } },
        {
          name: 'Mode', type: '', tagName: 'CustomEnumList', valueXml: '', valueText: '', attributes: { count: String(values.length) },
          children: values.map((v) => ({ name: 'Enum', type: '', tagName: 'Enum', children: [], valueXml: '', valueText: '', attributes: { value: v } })),
        },
      ],
    },
  ];

  const sliceObj = (mode: [string, FcstdProperty], tolerance = '0'): FcstdObject =>
    obj('Part::FeaturePython', 'Slice', [
      prop('Base', { name: 'Link', attrs: { value: 'Base' } }),
      prop('Tools', { name: 'LinkList', attrs: { count: '2' } }, [
        { name: 'Link', attrs: { value: 'T1' } },
        { name: 'Link', attrs: { value: 'T2' } },
      ]),
      mode,
      prop('Tolerance', { name: 'Float', attrs: { value: tolerance } }),
      prop('Proxy', { name: 'Python', attrs: { module: 'BOPTools.SplitFeatures', class: 'FeatureSlice' } }),
    ]);

  it('Split mode with zero tolerance emits cad.split(base, [tools])', () => {
    const slice = sliceObj(realEnum('Mode', 1, ['Standard', 'Split', 'CompSolid']));
    const v = translateObject(
      slice,
      (d) => ({ Base: 'base0', T1: 't10', T2: 't20' } as Record<string, string>)[d],
      [slice],
      new Set(['Slice']),
    );
    expect(v).toMatchObject({ kind: 'translated', reason: 'boptools-slice-split' });
    if (v.kind === 'translated') {
      expect(v.calls).toHaveLength(1);
      expect(v.calls[0]).toMatchObject({ out: 'Slice', op: 'cad.split', inputs: ['base0', 't10', 't20'] });
    }
  });

  it('non-zero Tolerance and Standard mode keep the honest shape-asset L3′ route', () => {
    const fuzzy = sliceObj(realEnum('Mode', 1, ['Standard', 'Split', 'CompSolid']), '0.1');
    const v1 = translateObject(fuzzy, (d) => ({ Base: 'base0', T1: 't10', T2: 't20' } as Record<string, string>)[d], [fuzzy], new Set(['Slice']));
    expect(v1).toMatchObject({ kind: 'translated', reason: 'shape-asset' });
    const std = sliceObj(realEnum('Mode', 0, ['Standard', 'Split', 'CompSolid']));
    const v2 = translateObject(std, (d) => ({ Base: 'base0', T1: 't10', T2: 't20' } as Record<string, string>)[d], [std], new Set(['Slice']));
    expect(v2).toMatchObject({ kind: 'translated', reason: 'shape-asset' });
  });

  it('surface-shell Shape keeps L3′ shape-asset (avoids cad.split shell wrapper loss)', () => {
    const slice = sliceObj(realEnum('Mode', 1, ['Standard', 'Split', 'CompSolid']));
    const arity = (translateObject as unknown as { length: number }).length;
    const args: unknown[] = new Array(arity).fill(undefined);
    args[0] = slice;
    args[1] = (d: string) => ({ Base: 'base0', T1: 't10', T2: 't20' } as Record<string, string>)[d];
    args[3] = new Set(['Slice']);
    args[arity - 8] = new Set(['Slice']);
    const v = (translateObject as unknown as (...a: unknown[]) => ReturnType<typeof translateObject>)(...args);
    expect(v).toMatchObject({ kind: 'translated', reason: 'shape-asset' });
  });
});

describe('W7b: TubeFeature and Part::Compound simple App::Link alias', () => {
  const tubeObj = (outer = '18', inner = '15', height = '20'): FcstdObject =>
    obj('Part::FeaturePython', 'Tube', [
      prop('Proxy', { name: 'Python', attrs: { module: 'BasicShapes.Shapes', class: 'TubeFeature' } }),
      prop('OuterRadius', { name: 'Float', attrs: { value: outer } }),
      prop('InnerRadius', { name: 'Float', attrs: { value: inner } }),
      prop('Height', { name: 'Float', attrs: { value: height } }),
    ]);

  it('emits outer cylinder minus inner cylinder; no import', () => {
    const tube = tubeObj();
    const v = translateObject(tube, () => undefined);
    expect(v).toMatchObject({ kind: 'translated', reason: 'basic-tube' });
    if (v.kind !== 'translated') return;
    expect(v.calls.map((c) => c.op)).toEqual(['cad.cylinder', 'cad.cylinder', 'cad.subtract']);
    expect(v.calls[0]!.params).toMatchObject({ radius: 18, height: 20 });
    expect(v.calls[1]!.params).toMatchObject({ radius: 15, height: 20 });
    expect(v.calls[2]).toMatchObject({ out: 'Tube', inputs: ['Tube__outer', 'Tube__inner'] });
  });

  it('invalid inner>=outer falls back to shape-asset when frozen carrier exists', () => {
    const tube = tubeObj('10', '10', '20');
    const arity = (translateObject as unknown as { length: number }).length;
    const args: unknown[] = new Array(arity).fill(undefined);
    args[0] = tube;
    args[1] = () => undefined;
    args[3] = new Set(['Tube']);
    const v = (translateObject as unknown as (...a: unknown[]) => ReturnType<typeof translateObject>)(...args);
    expect(v).toMatchObject({ kind: 'translated', reason: 'shape-asset: tube-invalid-params' });
  });

  it('Part::Compound resolves identity single App::Link to linked object variable', () => {
    const link = obj('App::Link', 'Tube_CutLink', [
      prop('LinkedObject', { name: 'XLink', attrs: { name: 'Tube' } }),
      prop('Scale', { name: 'Float', attrs: { value: '1' } }),
      prop('ElementCount', { name: 'Integer', attrs: { value: '0' } }),
      prop('LinkPlacement', { name: 'PropertyPlacement', attrs: { Px: '0', Py: '0', Pz: '0', Q0: '0', Q1: '0', Q2: '0', Q3: '1' } }),
    ]);
    const compound = obj('Part::Compound', 'SectionCutCompound', [
      prop('Links', { name: 'LinkList', attrs: { count: '1' } }, [{ name: 'Link', attrs: { value: 'Tube_CutLink' } }]),
    ]);
    const v = translateObject(
      compound,
      (d) => (d === 'Tube' ? 'Tube0' : undefined),
      [link, compound],
    );
    expect(v).toMatchObject({ kind: 'translated', reason: 'compound' });
    if (v.kind === 'translated') {
      expect(v.calls[0]).toMatchObject({ op: 'cad.compound', inputs: ['Tube0'], params: { members: ['Tube0'] } });
    }
  });
});

