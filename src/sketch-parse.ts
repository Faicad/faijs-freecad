/**
 * M3.1 — FCStd sketch XML parsing: <GeometryList> → SketchGeom[],
 * <ConstraintList> → SketchCon[].
 *
 * The sketch model types and the solve pipeline now live in
 * `@faicad/faijs/sketch`; this module keeps the FCStd-specific XML parsing and
 * re-exports the types under their historical names so existing consumers of
 * the read layer keep compiling.
 *
 * Field format per plan §5.2/§5.3:
 * - geometry coordinates are 3D (X/Y/Z); sketch-local Z is usually 0
 * - <Constrain> (singular) carries Type as the ConstraintType enum integer
 * - ElementIds/ElementPositions (new) take precedence over First/Second/Third
 *   (old); 47.5% of sample constraints lack the new format (§5.3.1)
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

/**
 * FC-6/FC-7 几何元数据（virtual space 标志 / 持久化 geometry id），由
 * `<GeoExtension type="Sketcher::SketchGeometryExtension">` 解析而来。
 */
export type SketchGeomMeta = { id?: number; virtual?: boolean };

/**
 * 本仓读取层的几何类型：core `FcstdSketchGeom` + 上述元数据。
 *
 * 2026-12-17：core 的 hyperbola 变体漏声明 `id?`/`virtual?`（parabola、point、
 * line、circle、arc、ellipse、bspline 都有）——上游自身不一致，见升级审计
 * §2.3。本类型只做**读取入口的放宽**，让 `geomMeta` 的 spread 有类型落点；
 * 向 faijs sketch API 传参时它仍是 `FcstdSketchGeom`（交集可赋形）。
 */
export type ParsedSketchGeom = SketchGeom & SketchGeomMeta;

/** `parseSketchObject` 的返回：geoms 携带 FC-6/FC-7 元数据（结构上仍是 core 的 ParsedSketch）。 */
export type ParsedSketchWithMeta = Omit<ParsedSketch, 'geoms'> & { geoms: ParsedSketchGeom[] };

function num(attrs: Record<string, string>, key: string): number {
  const v = attrs[key];
  return v === undefined ? 0 : Number(v);
}

/**
 * `std::bitset<32>` `geometryModeFlags` (MSB-first string) carries the
 * Sketcher `GeometryMode` bits. FreeCAD's `SketchGeometryExtension.h`:
 * `GeometryMode { Blocked = 0, Construction = 1, VirtualSpace = 2 }`,
 * so bit index 1 = Construction, bit index 2 = VirtualSpace.
 * Indexed from the right so a trimmed (leading-zero-stripped) string is
 * still read correctly.
 */
function geometryModeIsConstruction(flags: string): boolean {
  const f = flags.trim();
  const idx = f.length - 1 - 1; // Construction = 1
  return idx >= 0 && f[idx] === '1';
}

/**
 * Check bit 2 (VirtualSpace) of `geometryModeFlags`.
 *
 * FC-6 (G4-1): FreeCAD stores the virtual-space flag in the same bitset as
 * Construction. Virtual-space geometry participates in solving but is
 * skipped when building the profile face (see canonical.ts GeomMeta.virtual).
 */
function geometryModeIsVirtual(flags: string): boolean {
  const f = flags.trim();
  const idx = f.length - 1 - 2; // VirtualSpace = 2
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
 *   type="Sketcher::SketchGeometryExtension" geometryModeFlags="…"
 *   internalGeometryType="…"/></GeoExtensions>` — the DOMINANT form in the
 *   Mannequin_mp corpus (Document.xml carries zero `<Construction>` elements
 *   but 310 `geometryModeFlags`). `internalGeometryType != 0` marks
 *   internal-alignment helper geometry (BSpline control/knot points, diameter
 *   helpers), which is likewise not profile geometry.
 *
 * GOTCHA 2026-09-27 (fillet edgeRef): the Mannequin_mp `Sketch075` carries 6
 * radius-1 CONSTRUCTION circles at its contour vertices. Form-(a)-only parsing
 * left them unflagged, so they entered the revolved solid and shifted its edge
 * ordinals — FreeCAD's `Fillet032 Base=Edge2` then resolved to a 1-adjacent-face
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
 * Extract FC-6 (virtual space) and FC-7 (geometry id) metadata from
 * `<GeoExtension type="Sketcher::SketchGeometryExtension">` elements.
 *
 * FC-6 (G4-1): `geometryModeFlags` bit 2 = VirtualSpace. Virtual-space
 * geometry participates in solving but is skipped when building the profile
 * face (see canonical.ts GeomMeta.virtual).
 *
 * FC-7 (G4-6): The `id` attribute on `SketchGeometryExtension` carries the
 * persistent geometry id. FreeCAD assigns these sequentially and they survive
 * read/write round-trips. Absent `id` ⇒ undefined (no id to carry).
 *
 * @returns `{ virtual, id }` — both optional, undefined when not serialized.
 */
function extractGeomMeta(child: FcstdProperty): { virtual?: boolean; id?: number } {
  let virtual: boolean | undefined;
  let id: number | undefined;
  for (const ext of child.children) {
    if (ext.tagName !== 'GeoExtensions') continue;
    for (const g of ext.children) {
      if (g.tagName !== 'GeoExtension') continue;
      if (g.attributes['type'] !== 'Sketcher::SketchGeometryExtension') continue;
      const flags = g.attributes['geometryModeFlags'];
      if (flags !== undefined && geometryModeIsVirtual(flags)) virtual = true;
      const idRaw = g.attributes['id'];
      if (idRaw !== undefined) {
        const v = Number(idRaw);
        if (Number.isFinite(v)) id = v;
      }
    }
  }
  return { virtual, id };
}

/**
 * Parse a sketch's `<GeometryList>` property into typed geometry elements.
 *
 * @param prop - the sketch's Geometry property.
 * @returns the parsed geometry list; unsupported element kinds degrade to a
 *   NaN point so the caller can downgrade the sketch.
 */
export function parseGeometryList(prop: FcstdProperty): ParsedSketchGeom[] {
  // <GeometryList count="N"><Geometry type="...">...</Geometry>...</GeometryList>
  const listEl = prop.children[0];
  if (!listEl) return [];
  const geoms: ParsedSketchGeom[] = [];
  let index = 0;
  for (const child of listEl.children) {
    const gtype = child.attributes['type'] ?? '';
    // <Geometry> may carry <Construction/>, <GeoExtensions/> or <UID/>
    // siblings before the actual geometry element — pick the first real
    // geometry child, and surface the Construction flag (contour.ts filters
    // reference geometry on it; splitting the parse out of the sketch library
    // dropped it, GOTCHA 2026-09-26). Both the legacy `<Construction/>` sibling
    // and the modern `geometryModeFlags`/`internalGeometryType` on
    // `<GeoExtension>` are honored — see isConstructionGeometry (GOTCHA
    // 2026-09-27).
    const isConstruction = isConstructionGeometry(child);
    // FC-6/FC-7: extract virtual-space flag and persistent geometry id from
    // <GeoExtension> metadata. Both are optional; undefined when absent.
    const geomMeta = extractGeomMeta(child);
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
          ...geomMeta,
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
          ...geomMeta,
        });
        break;
      }
      case tag === 'ArcOfCircle' || gtype.includes('GeomArcOfCircle'): {
        const cx = num(a, 'CenterX');
        const cy = num(a, 'CenterY');
        const cz = num(a, 'CenterZ');
        const r = num(a, 'Radius');
        // FC serializes StartAngle/EndAngle in the circle's LOCAL frame:
        // GeomArcOfCircle::Value(u) = Center + R·(cos(AngleXU+u),
        // sin(AngleXU+u)) (FC 1.1 实测). The canonical/planegcs record this
        // repo feeds (`startAngle`/`endAngle`, see faijs project.js
        // toFreeCadGeoms) is an ABSOLUTE polar angle, so AngleXU must be
        // folded in here. Ignoring it collapsed distinct arcs that share
        // center/radius/parameter-range but differ only in AngleXU —
        // eb444124c9 Sketch001 has three such r=6.5 arcs (AngleXU =
        // 0, ±2π/3) and the generated profile lost ~136 mm².
        const axu = num(a, 'AngleXU');
        const sa = num(a, 'StartAngle') + axu;
        const ea = num(a, 'EndAngle') + axu;
        geoms.push({
          kind: 'arc',
          index, cx, cy, cz, radius: r, startAngle: sa, endAngle: ea,
          x1: cx + r * Math.cos(sa), y1: cy + r * Math.sin(sa), z1: cz,
          x2: cx + r * Math.cos(ea), y2: cy + r * Math.sin(ea), z2: cz,
          construction: isConstruction,
          ...geomMeta,
        });
        break;
      }
      case tag === 'GeomPoint' || tag === 'Point' || gtype.includes('GeomPoint'): {
        // GOTCHA (2026-10-05, Doors_windows Sketch031): FreeCAD serializes
        // Part::GeomPoint with the coordinates on a CHILD <GeomPoint X=… Y=…/>
        // element, NOT as attributes of the <Geometry> wrapper (the other
        // geometry kinds carry StartX/EndX etc. directly on <Geometry>).
        // Reading `a` alone yielded x/y/z = null → unsupported-geometry gap
        // for otherwise-clean sketches. Read the child element when present.
        const ptEl = inner.children.find((c) => c.tagName === 'GeomPoint' || c.tagName === 'Point');
        const pa = ptEl ? ptEl.attributes : a;
        geoms.push({ kind: 'point', index, x: num(pa, 'X'), y: num(pa, 'Y'), z: num(pa, 'Z'), construction: isConstruction, ...geomMeta });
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
          ...geomMeta,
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
        // DISTINCT values (length ≪ poles + degree + 1), so `bspline.ts`
        // evaluated a dimensionally-invalid knot vector: for length < degree+2
        // it degenerated to the control polygon (endpoints happen to be the
        // poles, so short splines *appeared* fine) and for longer splines it
        // produced a degenerate proxy (all samples clamped to one point). The
        // construction-geometry filter removed the radius-1 marker circles that
        // used to mask this: line+spline chains stopped closing and every
        // revolution/groove/pad built on such a sketch gapped as
        // `sketch-solved-no-closed-loop`. `Multiplicity` is kept as a fallback
        // for hand-written fixtures.
        // G1-3 fix (sketch-capability-gap plan §4.3 step 3): read the Pole's
        // Weight attribute — FreeCAD serializes it as a child element
        // <Pole X= Y= Z= Weight=/> or as a <Weight value=/> sibling. Absent ≡
        // non-rational (weight = 1). Only include weights when at least one
        // pole has a Weight attribute that is not 1.
        const poleEls = inner.children.filter((c) => c.tagName === 'Pole');
        const poles = poleEls.map((c) => ({ x: num(c.attributes, 'X'), y: num(c.attributes, 'Y') }));
        // Read weights: FreeCAD stores Weight as an attribute on <Pole>, or
        // sometimes as a separate <PoleWeight value=/> element sequence.
        const poleWeights = poleEls.map((c) => {
          const w = c.attributes['Weight'];
          if (w === undefined) return 1;
          const v = Number(w);
          return Number.isFinite(v) ? v : 1;
        });
        // Only carry weights when the curve is rational (at least one weight ≠ 1)
        const isRational = poleWeights.some((w) => Math.abs(w - 1) > 1e-12);
        const weights = isRational ? poleWeights : undefined;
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
          ...(weights !== undefined ? { weights } : {}),
          x1: first ? first.x : NaN,
          y1: first ? first.y : NaN,
          z1: 0,
          x2: last ? last.x : NaN,
          y2: last ? last.y : NaN,
          z2: 0,
          construction: isConstruction,
          ...geomMeta,
        });
        break;
      }
      case tag === 'ArcOfEllipse' || gtype.includes('GeomArcOfEllipse'): {
        // GOTCHA (2026-10-05, soft-drink-can Sketch001/007): FreeCAD serializes
        // partial ellipse arcs as a child <ArcOfEllipse …/> element with the
        // SAME attribute vocabulary as the full Ellipse plus StartAngle /
        // EndAngle. The old default branch degraded it to a NaN point →
        // unsupported-geometry gap. Canonical `ellipse` carries a0/a1, so the
        // arc projects statically.
        //
        // G1-2 fix (sketch-capability-gap plan §4.2 step 5): the focus must be
        // computed from the focal distance c = √(major² − minor²), not from
        // the major radius — the old code placed the focus ON the ellipse
        // (at distance = major from center), which is wrong for any non-circular
        // ellipse. The full-ellipse branch (line 183) already uses this formula.
        const pa = inner.children.find((c) => c.tagName === 'ArcOfEllipse')?.attributes ?? a;
        const cx = num(pa, 'CenterX');
        const cy = num(pa, 'CenterY');
        const major = num(pa, 'MajorRadius');
        const minor = num(pa, 'MinorRadius');
        const ang = num(pa, 'AngleXU');
        const f = Math.sqrt(Math.max(0, major * major - minor * minor));
        const ca = Math.cos(ang);
        const sa2 = Math.sin(ang);
        geoms.push({
          kind: 'ellipse', index, cx, cy, cz: num(pa, 'CenterZ'),
          majorRadius: major, minorRadius: minor, angleXU: ang,
          startAngle: num(pa, 'StartAngle'), endAngle: num(pa, 'EndAngle'),
          fx1: cx + f * ca, fy1: cy + f * sa2,
          fx2: cx - f * ca, fy2: cy - f * sa2,
          construction: isConstruction,
          ...geomMeta,
        });
        break;
      }
      case tag === 'ArcOfHyperbola' || gtype.includes('GeomArcOfHyperbola'): {
        // Phase 5 (G1-1): FreeCAD serializes hyperbola arcs as <ArcOfHyperbola>
        // with Center, MajorRadius, MinorRadius, AngleXU, StartParam, EndParam.
        // The parameter u is a hyperbolic parameter (not an angle).
        // Focal distance: c = √(major² + minor²) for hyperbola.
        const pa = inner.children.find((c) => c.tagName === 'ArcOfHyperbola')?.attributes ?? a;
        const cx = num(pa, 'CenterX');
        const cy = num(pa, 'CenterY');
        const major = num(pa, 'MajorRadius');
        const minor = num(pa, 'MinorRadius');
        const ang = num(pa, 'AngleXU');
        const f = Math.sqrt(major * major + minor * minor);
        const ca = Math.cos(ang);
        const sa2 = Math.sin(ang);
        geoms.push({
          kind: 'hyperbola', index, cx, cy, cz: num(pa, 'CenterZ'),
          majorRadius: major, minorRadius: minor, angleXU: ang,
          startParam: num(pa, 'StartParam'), endParam: num(pa, 'EndParam'),
          fx1: cx - f * ca, fy1: cy - f * sa2,
          fx2: cx + f * ca, fy2: cy + f * sa2,
          construction: isConstruction,
          ...geomMeta,
        });
        break;
      }
      case tag === 'Hyperbola' || gtype.includes('GeomHyperbola'): {
        // Phase 5 (G1-1): full hyperbola (no arc bounds).
        const cx = num(a, 'CenterX');
        const cy = num(a, 'CenterY');
        const major = num(a, 'MajorRadius');
        const minor = num(a, 'MinorRadius');
        const ang = num(a, 'AngleXU');
        const f = Math.sqrt(major * major + minor * minor);
        const ca = Math.cos(ang);
        const sa2 = Math.sin(ang);
        geoms.push({
          kind: 'hyperbola', index, cx, cy, cz: num(a, 'CenterZ'),
          majorRadius: major, minorRadius: minor, angleXU: ang,
          // Full hyperbola: use a wide parameter range
          startParam: -5, endParam: 5,
          fx1: cx - f * ca, fy1: cy - f * sa2,
          fx2: cx + f * ca, fy2: cy + f * sa2,
          construction: isConstruction,
          ...geomMeta,
        });
        break;
      }
      case tag === 'ArcOfParabola' || gtype.includes('GeomArcOfParabola'): {
        // Phase 5 (G1-1): FreeCAD serializes parabola arcs as <ArcOfParabola>
        // with X/Y/Z (vertex), Focal, AngleXU, StartParam, EndParam.
        const pa = inner.children.find((c) => c.tagName === 'ArcOfParabola')?.attributes ?? a;
        const vx = num(pa, 'X');
        const vy = num(pa, 'Y');
        const focal = num(pa, 'Focal');
        const ang = num(pa, 'AngleXU');
        const ca = Math.cos(ang);
        const sa2 = Math.sin(ang);
        // Focus at distance 2*focal from vertex along axis direction
        geoms.push({
          kind: 'parabola', index,
          vx, vy, vz: num(pa, 'Z'),
          angleXU: ang, focal,
          startParam: num(pa, 'StartParam'), endParam: num(pa, 'EndParam'),
          fx: vx + 2 * focal * ca, fy: vy + 2 * focal * sa2,
          construction: isConstruction,
          ...geomMeta,
        });
        break;
      }
      case tag === 'Parabola' || gtype.includes('GeomParabola'): {
        // Phase 5 (G1-1): full parabola (no arc bounds).
        const vx = num(a, 'X');
        const vy = num(a, 'Y');
        const focal = num(a, 'Focal');
        const ang = num(a, 'AngleXU');
        const ca = Math.cos(ang);
        const sa2 = Math.sin(ang);
        geoms.push({
          kind: 'parabola', index,
          vx, vy, vz: num(a, 'Z'),
          angleXU: ang, focal,
          // Full parabola: use a wide parameter range
          startParam: -10, endParam: 10,
          fx: vx + 2 * focal * ca, fy: vy + 2 * focal * sa2,
          construction: isConstruction,
          ...geomMeta,
        });
        break;
      }
      default:
        // Unknown geometry types degrade to a NaN point so the caller can
        // downgrade the sketch to L2 (no solver).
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
        // GeoUndef (-2000) 在 ElementIds 里同样是「槽位未使用」占位，不是几何。
        // 不过滤的后果（2026-12-20 bench 实测，freecad-0280cda4fc）：FreeCAD 把
        // 线长存成 `Distance` + Second=GeoUndef，ElementIds="0 -2000 -2000"
        // 让投影得到 2 个 ref，core 因此发射
        // `distance(a=line, b={index:-2000})`——运行期必抛
        // `E_SKETCHC_BAD_REF: index -2000 out of range`，即转换期静态判定 L0
        // 但产物必炸（违反「禁止运行期尝试」铁律）。过滤后 1-ref Distance
        // 会被 core 正确投影为 `length`。
        if (ids[i] === -2000) continue;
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
    // G2-6 fix (sketch-capability-gap plan §4.5 step 3): read the Orientation
    // attribute — FreeCAD serializes ConstraintOrientations as an integer enum
    // (0=Internal, 1=External, 2=CounterClockwise, 3=Clockwise) on the
    // <Constrain> element. Absent ≡ no orientation (undefined).
    const orientationMap: Record<string, 'internal' | 'external' | 'counterClockwise' | 'clockwise'> = {
      '0': 'internal',
      '1': 'external',
      '2': 'counterClockwise',
      '3': 'clockwise',
    };
    const orientationRaw = a['Orientation'];
    const constraintOrientation = orientationRaw !== undefined ? orientationMap[orientationRaw] : undefined;

    // FC-6 (G4-1): read IsInVirtualSpace — FreeCAD serializes it as "1"/"0" on
    // <Constrain>. Absent ≡ not virtual (undefined, not false, to match the
    // optional field semantics of ConstraintMeta.virtual).
    const isVirtual = a['IsInVirtualSpace'] === '1' ? true : undefined;

    // FC-7 (G4-6): read GeometryId — FreeCAD serializes the persistent
    // constraint id as an integer attribute on <Constrain>. Absent ⇒ undefined.
    const conIdRaw = a['GeometryId'];
    const conId = conIdRaw !== undefined ? Number(conIdRaw) : undefined;
    const constraintId = conId !== undefined && Number.isFinite(conId) ? conId : undefined;

    cons.push({
      index,
      type,
      refs,
      value: num(a, 'Value'),
      isDriving,
      name: a['Name'] ?? '',
      ...(constraintOrientation !== undefined ? { constraintOrientation } : {}),
      ...(isVirtual !== undefined ? { virtual: isVirtual } : {}),
      ...(constraintId !== undefined ? { id: constraintId } : {}),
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
): ParsedSketchWithMeta {
  const geoms = geometryProp ? parseGeometryList(geometryProp) : [];
  const constraints = constraintsProp ? parseConstraintList(constraintsProp) : [];
  const externalGeoIds = new Set<number>();
  for (const c of constraints) {
    for (const r of c.refs) {
      // GeoUndef (-2000) is an unused-slot placeholder in old-format triples
      // and ElementIds — it is NOT external geometry. External refs are the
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
