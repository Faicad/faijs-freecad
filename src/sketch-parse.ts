/**
 * M3.1 â€?FCStd sketch XML parsing: <GeometryList> â†?SketchGeom[],
 * <ConstraintList> â†?SketchCon[].
 *
 * The sketch model types and the solve pipeline now live in
 * `@faicad/faijs/sketch`; this module keeps the FCStd-specific XML parsing and
 * re-exports the types under their historical names so existing consumers of
 * the read layer keep compiling.
 *
 * Field format per plan Â§5.2/Â§5.3:
 * - geometry coordinates are 3D (X/Y/Z); sketch-local Z is usually 0
 * - <Constrain> (singular) carries Type as the ConstraintType enum integer
 * - ElementIds/ElementPositions (new) take precedence over First/Second/Third
 *   (old); 47.5% of sample constraints lack the new format (Â§5.3.1)
 * - IsDriving defaults to true when missing
 * - geoId: >= 0 own geometry; -1 HAxis/RtPnt; -2 VAxis; <= -3 external
 */
import type { FcstdProperty } from './document.js';
import {
  ConstraintType,
  CONSTRAINT_NAMES,
  GeoId,
  PointPos,
} from '@faicad/faijs/sketch';
import type {
  FcstdSketchGeom as SketchGeom,
  FcstdGeoRef as GeoRef,
  FcstdSketchCon as SketchCon,
  FcstdParsedSketch as ParsedSketch,
} from '@faicad/faijs/sketch';

export { ConstraintType, CONSTRAINT_NAMES, GeoId, PointPos };
export type {
  FcstdSketchGeom as SketchGeom,
  FcstdGeoRef as GeoRef,
  FcstdSketchCon as SketchCon,
  FcstdParsedSketch as ParsedSketch,
} from '@faicad/faijs/sketch';

function num(attrs: Record<string, string>, key: string): number {
  const v = attrs[key];
  return v === undefined ? 0 : Number(v);
}

/**
 * `std::bitset<32>` `geometryModeFlags` (MSB-first string) carries the
 * Sketcher `GeometryMode` bits. FreeCAD's `SketchGeometryExtension.h`:
 * `GeometryMode { Blocked = 0, Construction = 1 }`, so `test(1)` â€?bit index 1
 * â€?is the Construction flag. Indexed from the right so a trimmed
 * (leading-zero-stripped) string is still read correctly.
 */
function geometryModeIsConstruction(flags: string): boolean {
  const f = flags.trim();
  const idx = f.length - 1 - 1; // Construction = 1
  return idx >= 0 && f[idx] === '1';
}

/**
 * Is this sketch geometry construction (reference/helper) rather than profile?
 *
 * FreeCAD encodes it two ways, and BOTH must be honored or construction
 * geometry leaks into the profile:
 * - (a) legacy sibling `<Construction value="1"/>` (see the Fixed-window
 *   corpus GOTCHA 2026-09-26);
 * - (b) modern `<GeoExtensions><GeoExtension
 *   type="Sketcher::SketchGeometryExtension" geometryModeFlags="â€?
 *   internalGeometryType="â€?/></GeoExtensions>` â€?the DOMINANT form in the
 *   Mannequin_mp corpus (Document.xml carries zero `<Construction>` elements
 *   but 310 `geometryModeFlags`). `internalGeometryType != 0` marks
 *   internal-alignment helper geometry (BSpline control/knot points, diameter
 *   helpers), which is likewise not profile geometry.
 *
 * GOTCHA 2026-09-27 (fillet edgeRef): the Mannequin_mp `Sketch075` carries 6
 * radius-1 CONSTRUCTION circles at its contour vertices. Form-(a)-only parsing
 * left them unflagged, so they entered the revolved solid and shifted its edge
 * ordinals â€?FreeCAD's `Fillet032 Base=Edge2` then resolved to a 1-adjacent-face
 * seam edge and `cad.edgeRef` threw `E_TOPO_NOT_FOUND` ("edge 2 has 1 adjacent
 * face(s)").
 */
function isConstructionGeometry(child: FcstdProperty): boolean {
  if (child.children.some((c) => c.tagName === 'Construction' && c.attributes['value'] !== '0')) {
    return true;
  }
  for (const ext of child.children) {
    if (ext.tagName !== 'GeoExtensions') continue;
    for (const g of ext.children) {
      if (g.tagName !== 'GeoExtension') continue;
      if (g.attributes['type'] !== 'Sketcher::SketchGeometryExtension') continue;
      const itype = Number(g.attributes['internalGeometryType'] ?? '0');
      if (Number.isFinite(itype) && itype !== 0) return true;
      const flags = g.attributes['geometryModeFlags'];
      if (flags !== undefined && geometryModeIsConstruction(flags)) return true;
    }
  }
  return false;
}

/**
 * Parse a sketch's `<GeometryList>` property into typed geometry elements.
 *
 * @param prop - the sketch's Geometry property.
 * @returns the parsed geometry list; unsupported element kinds degrade to a
 *   NaN point so the caller can downgrade the sketch.
 */
export function parseGeometryList(prop: FcstdProperty): SketchGeom[] {
  // <GeometryList count="N"><Geometry type="...">...</Geometry>...</GeometryList>
  const listEl = prop.children[0];
  if (!listEl) return [];
  const geoms: SketchGeom[] = [];
  let index = 0;
  for (const child of listEl.children) {
    const gtype = child.attributes['type'] ?? '';
    // <Geometry> may carry <Construction/>, <GeoExtensions/> or <UID/>
    // siblings before the actual geometry element â€?pick the first real
    // geometry child, and surface the Construction flag (contour.ts filters
    // reference geometry on it; merging the parse into @faicad/faijs/sketch
    // dropped it, GOTCHA 2026-09-26). Both the legacy `<Construction/>` sibling
    // and the modern `geometryModeFlags`/`internalGeometryType` on
    // `<GeoExtension>` are honored â€?see isConstructionGeometry (GOTCHA
    // 2026-09-27).
    const isConstruction = isConstructionGeometry(child);
    const inner = child.children.find(
      (c) => c.tagName !== 'Construction' && c.tagName !== 'GeoExtensions' && c.tagName !== 'UID',
    );
    if (!inner) continue;
    const a = inner.attributes;
    const tag = inner.tagName;
    switch (true) {
      case tag === 'LineSegment' || gtype.includes('GeomLineSegment'): {
        geoms.push({
          kind: 'line',
          index,
          x1: num(a, 'StartX'), y1: num(a, 'StartY'), z1: num(a, 'StartZ'),
          x2: num(a, 'EndX'), y2: num(a, 'EndY'), z2: num(a, 'EndZ'),
          construction: isConstruction,
        });
        break;
      }
      case tag === 'Circle' || gtype.includes('GeomCircle'): {
        geoms.push({
          kind: 'circle',
          index,
          cx: num(a, 'CenterX'), cy: num(a, 'CenterY'), cz: num(a, 'CenterZ'),
          radius: num(a, 'Radius'),
          construction: isConstruction,
        });
        break;
      }
      case tag === 'ArcOfCircle' || gtype.includes('GeomArcOfCircle'): {
        const cx = num(a, 'CenterX');
        const cy = num(a, 'CenterY');
        const cz = num(a, 'CenterZ');
        const r = num(a, 'Radius');
        const sa = num(a, 'StartAngle');
        const ea = num(a, 'EndAngle');
        geoms.push({
          kind: 'arc',
          index, cx, cy, cz, radius: r, startAngle: sa, endAngle: ea,
          x1: cx + r * Math.cos(sa), y1: cy + r * Math.sin(sa), z1: cz,
          x2: cx + r * Math.cos(ea), y2: cy + r * Math.sin(ea), z2: cz,
          construction: isConstruction,
        });
        break;
      }
      case tag === 'GeomPoint' || tag === 'Point' || gtype.includes('GeomPoint'): {
        // GOTCHA (2026-10-05, Doors_windows Sketch031): FreeCAD serializes
        // Part::GeomPoint with the coordinates on a CHILD <GeomPoint X=â€?Y=â€?>
        // element, NOT as attributes of the <Geometry> wrapper (the other
        // geometry kinds carry StartX/EndX etc. directly on <Geometry>).
        // Reading `a` alone yielded x/y/z = null â†?unsupported-geometry gap
        // for otherwise-clean sketches. Read the child element when present.
        const ptEl = inner.children.find((c) => c.tagName === 'GeomPoint' || c.tagName === 'Point');
        const pa = ptEl ? ptEl.attributes : a;
        geoms.push({ kind: 'point', index, x: num(pa, 'X'), y: num(pa, 'Y'), z: num(pa, 'Z'), construction: isConstruction });
        break;
      }
      case tag === 'Ellipse' || gtype.includes('GeomEllipse'): {
        const cx = num(a, 'CenterX');
        const cy = num(a, 'CenterY');
        const major = num(a, 'MajorRadius');
        const minor = num(a, 'MinorRadius');
        const ang = num(a, 'AngleXU');
        const f = Math.sqrt(Math.max(0, major * major - minor * minor));
        const ca = Math.cos(ang);
        const sa2 = Math.sin(ang);
        geoms.push({
          kind: 'ellipse', index, cx, cy, cz: num(a, 'CenterZ'),
          majorRadius: major, minorRadius: minor, angleXU: ang,
          fx1: cx + f * ca, fy1: cy + f * sa2,
          fx2: cx - f * ca, fy2: cy - f * sa2,
          construction: isConstruction,
        });
        break;
      }
      case tag === 'BSplineCurve' || gtype.includes('GeomBSplineCurve'): {
        // P4: poles are child <Pole X= Y= Z=/> elements, knots child
        // <Knot Value= Mult=/> (attributes only carry counts).
        //
        // GOTCHA 2026-09-27 (Mannequin_mp / whole corpus): the knot
        // multiplicity attribute is **`Mult`**, NOT `Multiplicity`. A scan of
        // 500 corpus files / 3190 `<Knot>` elements found `Mult` exclusively.
        // Reading the wrong name silently collapsed every knot vector to its
        // DISTINCT values (length â‰?poles + degree + 1), so `bspline.ts`
        // evaluated a dimensionally-invalid knot vector: for length < degree+2
        // it degenerated to the control polygon (endpoints happen to be the
        // poles, so short splines *appeared* fine) and for longer splines it
        // produced a degenerate proxy (all samples clamped to one point). The
        // construction-geometry filter removed the radius-1 marker circles that
        // used to mask this: line+spline chains stopped closing and every
        // revolution/groove/pad built on such a sketch gapped as
        // `sketch-solved-no-closed-loop`. `Multiplicity` is kept as a fallback
        // for hand-written fixtures.
        const poles = inner.children
          .filter((c) => c.tagName === 'Pole')
          .map((c) => ({ x: num(c.attributes, 'X'), y: num(c.attributes, 'Y') }));
        const knots: number[] = [];
        for (const c of inner.children) {
          if (c.tagName !== 'Knot') continue;
          const raw = c.attributes['Mult'] ?? c.attributes['Multiplicity'];
          const m = raw === undefined ? 1 : Number(raw);
          const v = num(c.attributes, 'Value');
          const mult = Number.isFinite(m) && m >= 1 ? m : 1;
          for (let k = 0; k < mult; k++) knots.push(v);
        }
        const degree = num(a, 'Degree');
        const periodic = num(a, 'IsPeriodic') !== 0;
        const first = poles[0];
        const last = poles[poles.length - 1];
        geoms.push({
          kind: 'bspline',
          index,
          poles,
          knots,
          degree,
          periodic,
          x1: first ? first.x : NaN,
          y1: first ? first.y : NaN,
          z1: 0,
          x2: last ? last.x : NaN,
          y2: last ? last.y : NaN,
          z2: 0,
          construction: isConstruction,
        });
        break;
      }
      case tag === 'ArcOfEllipse' || gtype.includes('GeomArcOfEllipse'): {
        // GOTCHA (2026-10-05, soft-drink-can Sketch001/007): FreeCAD serializes
        // partial ellipse arcs as a child <ArcOfEllipse â€?> element with the
        // SAME attribute vocabulary as the full Ellipse plus StartAngle /
        // EndAngle. The old default branch degraded it to a NaN point â†?        // unsupported-geometry gap. Canonical `ellipse` carries a0/a1, so the
        // arc projects statically.
        const pa = inner.children.find((c) => c.tagName === 'ArcOfEllipse')?.attributes ?? a;
        const cx = num(pa, 'CenterX');
        const cy = num(pa, 'CenterY');
        const major = num(pa, 'MajorRadius');
        const minor = num(pa, 'MinorRadius');
        const ang = num(pa, 'AngleXU');
        geoms.push({
          kind: 'ellipse', index, cx, cy, cz: num(pa, 'CenterZ'),
          majorRadius: major, minorRadius: minor, angleXU: ang,
          startAngle: num(pa, 'StartAngle'), endAngle: num(pa, 'EndAngle'),
          fx1: cx + major * Math.cos(ang), fy1: cy + major * Math.sin(ang),
          fx2: cx - major * Math.cos(ang), fy2: cy - major * Math.sin(ang),
          construction: isConstruction,
        });
        break;
      }
      default:
        // ArcOfEllipse / hyperbola / parabola: not supported in M3
        // (sample set: 0 occurrences, plan Â§5.5.3); caller downgrades to L2.
        geoms.push({ kind: 'point', index, x: NaN, y: NaN, z: NaN });
        break;
    }
    index++;
  }
  return geoms;
}

function parseGeoRef(attrs: Record<string, string>, prefix: string): GeoRef {
  return { geoId: Math.trunc(num(attrs, prefix)), pos: Math.trunc(num(attrs, `${prefix}Pos`)) };
}

/**
 * Parse a sketch's `<ConstraintList>` property into constraint records.
 *
 * @param prop - the sketch's Constraints property.
 * @returns the parsed constraints, with element refs resolved from
 *   ElementIds/ElementPositions or the old First/Second/Third fallback.
 */
export function parseConstraintList(prop: FcstdProperty): SketchCon[] {
  // <ConstraintList count="N"><Constrain .../>...</ConstraintList>
  const listEl = prop.children[0];
  if (!listEl) return [];
  const cons: SketchCon[] = [];
  let index = 0;
  for (const child of listEl.children) {
    if (child.tagName !== 'Constrain') continue;
    const a = child.attributes;
    const type = Math.trunc(num(a, 'Type'));

    // ElementIds (new, space-separated) takes precedence; fallback First/Second/Third
    const refs: GeoRef[] = [];
    const eids = a['ElementIds']?.trim();
    const eposs = a['ElementPositions']?.trim();
    if (eids && eposs) {
      const ids = eids.split(/\s+/).map(Number);
      const poss = eposs.split(/\s+/).map(Number);
      for (let i = 0; i < ids.length; i++) {
        refs.push({ geoId: ids[i]!, pos: poss[i] ?? 0 });
      }
    } else {
      // old-style triple; Third=GeoUndef(-2000) means unused
      for (const prefix of ['First', 'Second', 'Third']) {
        const geoId = Math.trunc(num(a, prefix));
        if (geoId === -2000) continue;
        refs.push(parseGeoRef(a, prefix));
      }
    }

    const isDriving = a['IsDriving'] === undefined ? true : a['IsDriving'] === '1';

    cons.push({
      index,
      type,
      refs,
      value: num(a, 'Value'),
      isDriving,
      name: a['Name'] ?? '',
      internalAlignmentType: type === 15 ? Math.trunc(num(a, 'InternalAlignmentType')) : undefined,
    });
    index++;
  }
  return cons;
}

/**
 * Parse a sketch object's geometry and constraint properties (M3.1 entry).
 *
 * @param geometryProp - the sketch's Geometry property (may be undefined).
 * @param constraintsProp - the sketch's Constraints property (may be undefined).
 * @param fullyConstrained - the sketch's FullyConstrained flag.
 * @returns the parsed sketch, including external geoIds referenced by constraints.
 */
export function parseSketchObject(
  geometryProp: FcstdProperty | undefined,
  constraintsProp: FcstdProperty | undefined,
  fullyConstrained: boolean,
): ParsedSketch {
  const geoms = geometryProp ? parseGeometryList(geometryProp) : [];
  const constraints = constraintsProp ? parseConstraintList(constraintsProp) : [];
  const externalGeoIds = new Set<number>();
  for (const c of constraints) {
    for (const r of c.refs) {
      // GeoUndef (-2000) is an unused-slot placeholder in old-format triples
      // and ElementIds â€?it is NOT external geometry. External refs are the
      // small negative range starting at RefExt (-3).
      if (r.geoId <= GeoId.RefExt && r.geoId > -2000) externalGeoIds.add(r.geoId);
    }
  }
  return {
    geoms,
    constraints,
    fullyConstrained,
    externalGeoIds: [...externalGeoIds],
  };
}
