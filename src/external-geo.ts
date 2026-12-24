/**
 * M6.3 — external geometry resolution: decode ExternalGeometry links
 * (App::PropertyLinkSubList), load the source object's .brp via OCCT,
 * extract the named sub-element (TopExp::MapShapes + IndexedMap order —
 * Edge13 = wireframe edgeGroups[12], verified against hole_puzzle.fcstd),
 * and project it into sketch-local 2D via the sketch Placement inverse.
 *
 * Sub-elements arrive either as an `EdgeN` (discretized to a polyline) or as a
 * `VertexN` (a single point — GOTCHA, corner-corpus 2026-09-28: links like
 * `Revolution005.Vertex19` were rejected with "unsupported sub-element" and
 * failed 16/904 corpus files before vertices were handled).
 *
 * The source `.brp` stores shape coordinates in the DOCUMENT frame, not the
 * source object's local frame — verified by probe-brpframe.mjs on
 * door-keeper.FCStd, whose `Sketch001.Vertex1` sits at y = 110 = the source
 * Placement translation. So the sketch's own inverse Placement is the whole
 * transform; the source object's Placement must NOT be composed again.
 *
 * Result: fixed 2D segments/points that the solver treats as immutable
 * constraints targets (geoId -3, -4, ... in link order).
 */
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';
import { memberText, type FcstdArchive } from './unpack.js';
import type { FcstdDocument, FcstdObject, FcstdProperty } from './document.js';

/**
 * One resolved external-geometry link of a sketch.
 */
export interface ExternalLink {
  /** source object name, e.g. "Chamfer002" */
  obj: string;
  /** sub-element name, e.g. "Edge13" or "Vertex19" */
  sub: string;
  /**
   * Zero-based position of this link in the sketch's ExternalGeometry list.
   * The solver's geoId is `-3 - linkIndex` and FreeCAD keeps that slot even
   * when a link fails to resolve, so the caller must use THIS index rather
   * than the position inside the successfully-resolved subset.
   */
  linkIndex: number;
  /** resolved sketch-local 2D polyline; a single point for a `VertexN` link */
  polyline: [number, number][];
}

/**
 * Result of external-geometry resolution: successfully projected links plus
 * per-link failures (with a human-readable reason) for the caller to report.
 */
export interface ExternalGeoResult {
  links: ExternalLink[];
  failures: { obj: string; sub: string; reason: string }[];
}

/** Per-link alternative candidates returned by {@link resolveExternalAlternatives}. */
export type ExternalAlternatives = Map<number, ExternalLink[]>;

/** Quaternion (x,y,z,w) inverse-rotate + translate into sketch-local frame. */
function makeInverseTransformer(q: [number, number, number, number], p: [number, number, number]) {
  const n = Math.hypot(q[0], q[1], q[2], q[3]);
  const [qx, qy, qz, qw] = [-q[0] / n, -q[1] / n, -q[2] / n, q[3] / n]; // conjugate
  return (w: [number, number, number]): [number, number, number] => {
    // local = R⁻¹ · (world − P): subtract the translation FIRST, then rotate
    // by the conjugate quaternion. GOTCHA (probe-hole-ext.ts): rotating first
    // and subtracting after (R⁻¹·v − P) is only correct for identity rotation
    // — with Sketch005's 90° placement it shifted projected points by the
    // rotated translation (−140,30 instead of (−40,40)) and the solver chased
    // the wrong frame (delta 1.0e2).
    const [vx, vy, vz] = [w[0] - p[0], w[1] - p[1], w[2] - p[2]];
    const tx = 2 * (qy * vz - qz * vy);
    const ty = 2 * (qz * vx - qx * vz);
    const tz = 2 * (qx * vy - qy * vx);
    const rx = vx + qw * tx + (qy * tz - qz * ty);
    const ry = vy + qw * ty + (qz * tx - qx * tz);
    const rz = vz + qw * tz + (qx * ty - qy * tx);
    return [rx, ry, rz];
  };
}

function placementOf(obj: FcstdObject): { q: [number, number, number, number]; p: [number, number, number] } {
  const el = obj.properties.get('Placement')?.children[0];
  const a = el?.attributes ?? {};
  return {
    p: [Number(a['Px'] ?? 0), Number(a['Py'] ?? 0), Number(a['Pz'] ?? 0)],
    q: [Number(a['Q0'] ?? 0), Number(a['Q1'] ?? 0), Number(a['Q2'] ?? 0), Number(a['Q3'] ?? 1)],
  };
}

/**
 * The `.brp` member holding an object's shape: the `Shape` property when
 * present, else `SubShape` (GOTCHA, hole_puzzle corpus 2026-09-20: PartDesign
 * features like Chamfer002/Pocket002 store their result cache in SubShape and
 * have NO Shape property — external links pointing at them failed with
 * "source shape not loadable" before the fallback existed).
 *
 * @param obj - the FCStd object to inspect.
 * @returns the .brp member file name, or undefined when neither Shape nor SubShape carries one.
 */
export function shapeBrpFile(obj: FcstdObject): string | undefined {
  return obj.properties.get('Shape')?.children[0]?.attributes['file']
    ?? obj.properties.get('SubShape')?.children[0]?.attributes['file'];
}

/**
 * Resolve every external link of a sketch to sketch-local 2D polylines.
 *
 * @param externalGeoProp - the sketch's ExternalGeometry property.
 * @param doc - the parsed FCStd document, used to locate source objects and their shapes.
 * @param archive - the FCStd container, used to read the source `.brp` shape files.
 * @param sketchPlacement - the sketch's Placement property, whose inverse maps
 *   source geometry into sketch-local coordinates.
 * @returns the resolved sketch-local polylines per link, plus a failure entry
 *   (with reason) for every link that could not be resolved.
 */
export async function resolveExternalGeometry(
  externalGeoProp: FcstdProperty | undefined,
  doc: FcstdDocument,
  archive: FcstdArchive,
  sketchPlacement: FcstdProperty | undefined,
): Promise<ExternalGeoResult> {
  const links: ExternalLink[] = [];
  const failures: ExternalGeoResult['failures'] = [];
  const listEl = externalGeoProp?.children[0];
  if (!listEl) return { links, failures };

  const skPl = placementOf({ name: '', type: '', properties: new Map([['Placement', sketchPlacement ?? { name: 'Placement', type: '', tagName: 'Property', children: [], valueXml: '', valueText: '', attributes: {} } as FcstdProperty]]) as never });
  const toLocal = makeInverseTransformer(skPl.q, skPl.p);

  const kernel: {
    fromBREP: (s: string) => unknown;
    wireframe: (s: unknown, deflection: number) => { points: Float32Array; edgeGroups: Int32Array | number[] };
    getSubShapes: (s: unknown, type: 'vertex' | 'edge' | 'face' | 'wire' | 'solid') => unknown[];
    vertexPosition: (v: unknown) => { x: number; y: number; z: number };
    release: (s: unknown) => void;
  } = (await initOcctWasm()) as never;

  const shapeCache = new Map<string, unknown>();
  const shapeOf = (objName: string): unknown => {
    if (shapeCache.has(objName)) return shapeCache.get(objName);
    const src = doc.objects.find((o) => o.name === objName);
    const brpFile = src ? shapeBrpFile(src) : undefined;
    const brp = brpFile ? memberText(archive, brpFile) : undefined;
    let shape: unknown;
    if (brp) {
      try {
        shape = kernel.fromBREP(brp);
      } catch {
        shape = undefined;
      }
    }
    shapeCache.set(objName, shape);
    return shape;
  };

  const wfCache = new Map<string, { points: Float32Array; edgeGroups: Int32Array | number[] } | undefined>();
  const wireframeOf = (objName: string) => {
    if (wfCache.has(objName)) return wfCache.get(objName);
    const shape = shapeOf(objName);
    let wf: { points: Float32Array; edgeGroups: Int32Array | number[] } | undefined;
    if (shape) {
      try {
        wf = kernel.wireframe(shape, 0.01);
      } catch {
        wf = undefined;
      }
    }
    wfCache.set(objName, wf);
    return wf;
  };

  // Vertex ordinals are 1-based in link names (like Edge) and index the same
  // TopExp map order getSubShapes yields. Positions are cached per source
  // object so several links onto one shape do not re-walk its vertices.
  const vtxCache = new Map<string, [number, number, number][] | undefined>();
  const verticesOf = (objName: string): [number, number, number][] | undefined => {
    if (vtxCache.has(objName)) return vtxCache.get(objName);
    const shape = shapeOf(objName);
    let out: [number, number, number][] | undefined;
    if (shape) {
      try {
        const handles = kernel.getSubShapes(shape, 'vertex');
        out = handles.map((h) => {
          const p = kernel.vertexPosition(h);
          return [p.x, p.y, p.z];
        });
        for (const h of handles) kernel.release(h);
      } catch {
        out = undefined;
      }
    }
    vtxCache.set(objName, out);
    return out;
  };

  // qq 2026-12-22: FreeCAD 1.x datum sub-element names carry no ordinal:
  // DarumPoint.link = "Point", DatumLine.link = "Line"; a Sketcher link can
  // also target a whole `FaceN` (projects its boundary wire). Normalize them
  // to the same ordinal paths as VertexN / EdgeN.
  const wfPolylines = (
    wf: { points: Float32Array; edgeGroups: Int32Array | number[] },
  ): [number, number][][] => {
    const out: [number, number][][] = [];
    const groups = wf.edgeGroups.length / 3;
    for (let idx = 0; idx < groups; idx++) {
      const g0 = wf.edgeGroups[idx * 3]!;
      const g1 = wf.edgeGroups[idx * 3 + 1]!;
      if (g0 === undefined || g1 === undefined) continue;
      const n = Math.floor(g1 / 3);
      const polyline: [number, number][] = [];
      for (let p = 0; p < n; p++) {
        const w: [number, number, number] = [
          wf.points[g0 + p * 3]!, wf.points[g0 + p * 3 + 1]!, wf.points[g0 + p * 3 + 2]!,
        ];
        const l = toLocal(w);
        polyline.push([l[0], l[1]]);
      }
      // drop consecutive duplicates (perpendicular edges collapse to a point)
      const deduped = polyline.filter(
        (pt, i) => i === 0 || Math.hypot(pt[0] - polyline[i - 1]![0], pt[1] - polyline[i - 1]![1]) > 1e-9,
      );
      if (deduped.length >= 1) out.push(deduped);
    }
    return out;
  };

  for (const [linkIndex, link] of Array.from(listEl.children).entries()) {
    const obj = link.attributes['obj'] ?? '';
    const rawSub = link.attributes['sub'] ?? '';
    const sub = rawSub === 'Point' ? 'Vertex1' : rawSub === 'Line' ? 'Edge1' : rawSub;
    const faceOrd = sub.startsWith('Face') ? Number(sub.slice('Face'.length)) : NaN;
    const edgeOrd = sub.startsWith('Edge') ? Number(sub.slice('Edge'.length)) : NaN;
    const vertOrd = sub.startsWith('Vertex') ? Number(sub.slice('Vertex'.length)) : NaN;
    const isFace = Number.isInteger(faceOrd) && faceOrd >= 1;
    const isEdge = Number.isInteger(edgeOrd) && edgeOrd >= 1;
    const isVertex = Number.isInteger(vertOrd) && vertOrd >= 1;
    if (!obj || (!isEdge && !isVertex && !isFace)) {
      failures.push({ obj, sub: rawSub, reason: `unsupported sub-element: ${rawSub}` });
      continue;
    }
    if (!shapeOf(obj)) {
      failures.push({ obj, sub: rawSub, reason: 'source shape not loadable' });
      continue;
    }

    if (isFace) {
      // A face reference projects its whole boundary wire into the sketch.
      const shape = shapeOf(obj);
      let face: unknown;
      try {
        const faces = kernel.getSubShapes(shape, 'face');
        face = faces[faceOrd - 1];
        for (let i = 0; i < faces.length; i++) if (i !== faceOrd - 1) kernel.release(faces[i]);
      } catch {
        face = undefined;
      }
      if (!face) {
        failures.push({ obj, sub: rawSub, reason: `face ordinal out of range` });
        continue;
      }
      let wf: ReturnType<typeof kernel.wireframe> | undefined;
      try { wf = kernel.wireframe(face, 0.02); } catch { wf = undefined; }
      kernel.release(face);
      const polys = wf ? wfPolylines(wf) : [];
      if (polys.length === 0) {
        failures.push({ obj, sub: rawSub, reason: 'face boundary projected to no curve' });
        continue;
      }
      // Pick the longest boundary loop as the representative face polyline
      // (the solver takes one external curve per linkIndex slot).
      let best = polys[0]!;
      let bestLen = 0;
      for (const pl of polys) {
        let len = 0;
        for (let i = 1; i < pl.length; i++) len += Math.hypot(pl[i]![0] - pl[i - 1]![0], pl[i]![1] - pl[i - 1]![1]);
        if (len > bestLen) { bestLen = len; best = pl; }
      }
      links.push({ obj, sub: rawSub, linkIndex, polyline: best.length >= 2 ? best : [best[0]!, best[0]!] });
      continue;
    }

    if (isVertex) {
      const verts = verticesOf(obj);
      if (!verts) {
        failures.push({ obj, sub, reason: 'source shape not loadable' });
        continue;
      }
      const w = verts[vertOrd - 1];
      if (!w) {
        failures.push({ obj, sub, reason: `vertex ordinal out of range (${verts.length} vertices)` });
        continue;
      }
      const l = toLocal(w);
      links.push({ obj, sub, linkIndex, polyline: [[l[0], l[1]]] });
      continue;
    }

    const wf = wireframeOf(obj);
    if (!wf) {
      failures.push({ obj, sub, reason: 'source shape not loadable' });
      continue;
    }
    const idx = edgeOrd - 1; // Edge13 → edgeGroups[12]
    const g0 = wf.edgeGroups[idx * 3];
    const g1 = wf.edgeGroups[idx * 3 + 1];
    if (g0 === undefined || g1 === undefined) {
      failures.push({ obj, sub, reason: `edge ordinal out of range (${wf.edgeGroups.length / 3} edges)` });
      continue;
    }
    const n = Math.floor(g1 / 3);
    const polyline: [number, number][] = [];
    for (let p = 0; p < n; p++) {
      const w: [number, number, number] = [
        wf.points[g0 + p * 3]!, wf.points[g0 + p * 3 + 1]!, wf.points[g0 + p * 3 + 2]!,
      ];
      const l = toLocal(w);
      polyline.push([l[0], l[1]]);
    }
    // drop consecutive duplicates
    const deduped = polyline.filter(
      (pt, i) => i === 0 || Math.hypot(pt[0] - polyline[i - 1]![0], pt[1] - polyline[i - 1]![1]) > 1e-9,
    );
    if (deduped.length >= 2) links.push({ obj, sub, linkIndex, polyline: deduped });
    else if (deduped.length === 1) {
      // GOTCHA (2026-10-05, Metal_Box): an external edge PERPENDICULAR to the
      // sketch plane projects to a single point — that is the TRUE geometry,
      // not a resolution failure (the old code rejected it as `degenerate
      // polyline` and gapped the sketch). Downgrade to a 1-point link: the
      // backend pins single-point polylines as fixed vertices (pos 1), so
      // endpoint refs resolve statically.
      links.push({ obj, sub, linkIndex, polyline: deduped });
    } else failures.push({ obj, sub, reason: 'degenerate polyline' });
  }
  return { links, failures };
}

/**
 * Stale-source alternative candidates for external-geometry links.
 *
 * MOTIVATION (019, 2026-12-24): a FCStd can store an ExternalGeometry link whose
 * named sub-element no longer matches the geometry the sketch constraints were
 * built against — the source feature's frozen `.brp` was rewritten by a later
 * feature while the link still names the old edge. Resolving `Pad.Edge4`
 * against the stale shape yields the WRONG edge; the solver then reports
 * `conflicting` and the sketch dies with `E_SKETCHC_CONFLICTING`.
 *
 * Rather than trusting the ordinal blindly, this enumerates every edge of the
 * SAME source object (projected into the sketch frame, same projection as
 * {@link resolveExternalGeometry}) and returns them as ranked alternatives,
 * excluding the already-chosen polyline. The caller performs a coordinate-descent
 * search over the per-link candidate sets and keeps the combination that makes
 * the sketch converge with the smallest drift (see convert.ts). Cap per link at
 * {@link EXT_ALT_LIMIT} to keep the search bounded.
 *
 * Only `EdgeN` links participate: `VertexN` links have a unique position, and
 * `FaceN` links already project their whole boundary. Links whose source shape
 * cannot be loaded get no entry.
 */
export const EXT_ALT_LIMIT = 24;

/** Polyline identity used to drop the already-selected edge and exact duplicates. */
function extPolyKey(pl: [number, number][]): string {
  if (pl.length === 0) return '';
  const [x, y] = pl[0]!;
  // quantize the start point: projection noise is ~1e-7, distinct edges differ
  // by far more; the point count breaks ties between parallel edges.
  return `${Math.round(x * 1e6)},${Math.round(y * 1e6)}:${pl.length}`;
}

export async function resolveExternalAlternatives(
  externalGeoProp: FcstdProperty | undefined,
  doc: FcstdDocument,
  archive: FcstdArchive,
  sketchPlacement: FcstdProperty | undefined,
  chosen: ExternalLink[],
): Promise<ExternalAlternatives> {
  const out: ExternalAlternatives = new Map();
  const listEl = externalGeoProp?.children[0];
  if (!listEl || chosen.length === 0) return out;

  const skPl = placementOf({ name: '', type: '', properties: new Map([['Placement', sketchPlacement ?? { name: 'Placement', type: '', tagName: 'Property', children: [], valueXml: '', valueText: '', attributes: {} } as FcstdProperty]]) as never });
  const toLocal = makeInverseTransformer(skPl.q, skPl.p);

  const kernel: {
    fromBREP: (s: string) => unknown;
    wireframe: (s: unknown, deflection: number) => { points: Float32Array; edgeGroups: Int32Array | number[] };
    release: (s: unknown) => void;
  } = (await initOcctWasm()) as never;

  const shapeCache = new Map<string, unknown>();
  const shapeOf = (objName: string): unknown => {
    if (shapeCache.has(objName)) return shapeCache.get(objName);
    const src = doc.objects.find((o) => o.name === objName);
    const brpFile = src ? shapeBrpFile(src) : undefined;
    const brp = brpFile ? memberText(archive, brpFile) : undefined;
    let shape: unknown;
    if (brp) {
      try {
        shape = kernel.fromBREP(brp);
      } catch {
        shape = undefined;
      }
    }
    shapeCache.set(objName, shape);
    return shape;
  };

  const wfCache = new Map<string, { points: Float32Array; edgeGroups: Int32Array | number[] } | undefined>();
  const wireframeOf = (objName: string) => {
    if (wfCache.has(objName)) return wfCache.get(objName);
    const shape = shapeOf(objName);
    let wf: { points: Float32Array; edgeGroups: Int32Array | number[] } | undefined;
    if (shape) {
      try {
        wf = kernel.wireframe(shape, 0.01);
      } catch {
        wf = undefined;
      }
    }
    wfCache.set(objName, wf);
    return wf;
  };

  // Same projection as resolveExternalGeometry: sketch-local 2D, consecutive
  // duplicates dropped (perpendicular edges collapse to a point).
  const wfPolylines = (
    wf: { points: Float32Array; edgeGroups: Int32Array | number[] },
  ): [number, number][][] => {
    const polys: [number, number][][] = [];
    const groups = wf.edgeGroups.length / 3;
    for (let idx = 0; idx < groups; idx++) {
      const g0 = wf.edgeGroups[idx * 3]!;
      const g1 = wf.edgeGroups[idx * 3 + 1]!;
      if (g0 === undefined || g1 === undefined) continue;
      const n = Math.floor(g1 / 3);
      const polyline: [number, number][] = [];
      for (let p = 0; p < n; p++) {
        const w: [number, number, number] = [
          wf.points[g0 + p * 3]!, wf.points[g0 + p * 3 + 1]!, wf.points[g0 + p * 3 + 2]!,
        ];
        const l = toLocal(w);
        polyline.push([l[0], l[1]]);
      }
      const deduped = polyline.filter(
        (pt, i) => i === 0 || Math.hypot(pt[0] - polyline[i - 1]![0], pt[1] - polyline[i - 1]![1]) > 1e-9,
      );
      if (deduped.length >= 2) polys.push(deduped);
    }
    return polys;
  };

  for (const link of chosen) {
    const m = /^Edge(\d+)$/.exec(link.sub);
    if (!m) continue; // Vertex/Face links: no alternative enumeration
    const shape = shapeOf(link.obj);
    if (!shape) continue;
    const wf = wireframeOf(link.obj);
    if (!wf) continue;
    const chosenKey = extPolyKey(link.polyline);
    const seen = new Set<string>(chosenKey);
    const cands: ExternalLink[] = [];
    for (const pl of wfPolylines(wf)) {
      const key = extPolyKey(pl);
      if (seen.has(key)) continue;
      seen.add(key);
      cands.push({ obj: link.obj, sub: link.sub, linkIndex: link.linkIndex, polyline: pl });
      if (cands.length >= EXT_ALT_LIMIT) break;
    }
    if (cands.length > 0) out.set(link.linkIndex, cands);
  }
  // kernel shapes are process-lifetime cached elsewhere; release what we opened
  for (const s of shapeCache.values()) if (s) kernel.release(s);
  return out;
}

/**
 * Resolve a PartDesign::Mirrored face reference (`<Feature>.FaceN`) to a
 * mirror plane `{ normal, at }` — read statically from the feature's frozen
 * `.brp` via the occt kernel (IRON RULE: a convert-time static decision, no
 * run-time attempt). Returns undefined (with the failure reason) when the
 * sub-element is not a face, the ordinal is out of range, or the face is not
 * planar (surfaceNormal at the UV centre is only trustworthy for planes; a
 * curved mirror face stays an explicit gap).
 *
 * @param featureName the PartDesign feature owning the referenced face (used to locate its frozen `.brp`)
 * @param faceSub the sub-element selector, e.g. `FaceN`
 * @param doc the parsed FCStd object graph (source of the feature's shape)
 * @param archive the FCStd ZIP archive (provides the frozen `.brp` member text)
 * @returns the resolved mirror plane `{ normal, at }`, or `{ failure }` with the reason
 */
export async function resolveMirrorPlaneFace(
  featureName: string,
  faceSub: string,
  doc: FcstdDocument,
  archive: FcstdArchive,
): Promise<{ normal: [number, number, number]; at: [number, number, number] } | { failure: string }> {
  const m = /^Face(\d+)$/.exec(faceSub);
  if (!m) return { failure: `unsupported sub-element: ${faceSub}` };
  const ord = Number(m[1]);
  const kernel = (await initOcctWasm()) as never as {
    fromBREP: (s: string) => unknown;
    getSubShapes: (s: unknown, type: 'face') => unknown[];
    uvBounds: (f: unknown) => { uMin: number; uMax: number; vMin: number; vMax: number };
    surfaceNormal: (f: unknown, u: number, v: number) => { x: number; y: number; z: number };
    getSurfaceCenterOfMass: (f: unknown) => { x: number; y: number; z: number };
    isPlanarFace?: (f: unknown) => boolean;
    release: (s: unknown) => void;
  };
  const src = doc.objects.find((o) => o.name === featureName);
  const brpFile = src ? shapeBrpFile(src) : undefined;
  const brp = brpFile ? memberText(archive, brpFile) : undefined;
  if (!brp) return { failure: 'source shape not loadable' };
  let shape: unknown;
  try {
    shape = kernel.fromBREP(brp);
  } catch {
    return { failure: 'source shape not loadable' };
  }
  if (!shape) return { failure: 'source shape not loadable' };
  const faces = kernel.getSubShapes(shape, 'face');
  const face = faces[ord - 1];
  if (!face) {
    kernel.release(shape);
    return { failure: `face ordinal out of range (${faces.length} faces)` };
  }
  // planarity guard when the kernel exposes it: a non-planar mirror face has
  // no single normal — keep that an explicit gap rather than guess.
  if (kernel.isPlanarFace && !kernel.isPlanarFace(face)) {
    kernel.release(shape);
    return { failure: `mirror face ${faceSub} is not planar` };
  }
  const uv = kernel.uvBounds(face);
  const n = kernel.surfaceNormal(face, (uv.uMin + uv.uMax) / 2, (uv.vMin + uv.vMax) / 2);
  // Some kernel builds do not expose isPlanarFace; a cone/cylinder/sphere
  // face still yields a "normal" at one sample. Probe off-center samples:
  // on a true plane every sampled normal is identical (|dot|≈1); on a curved
  // surface it rotates. Static reject ⇒ callers fall back to frozen Shape
  // instead of emitting a planar faceRef/plane that fails at run time.
  if (!kernel.isPlanarFace) {
    const du = (uv.uMax - uv.uMin) * 0.25;
    const dv = (uv.vMax - uv.vMin) * 0.25;
    const um = (uv.uMin + uv.uMax) / 2;
    const vm = (uv.vMin + uv.vMax) / 2;
    let planar = true;
    try {
      for (const [u, v] of [[um - du, vm], [um + du, vm], [um, vm - dv], [um, vm + dv]] as const) {
        const s = kernel.surfaceNormal(face, u, v);
        const dot = (s.x * n.x + s.y * n.y + s.z * n.z) / (Math.hypot(s.x, s.y, s.z) * Math.hypot(n.x, n.y, n.z) || 1);
        if (Number.isFinite(dot) && Math.abs(dot) < 1 - 1e-6) { planar = false; break; }
      }
    } catch { /* sample failure is not evidence of curvature */ }
    if (!planar) {
      kernel.release(shape);
      return { failure: `mirror face ${faceSub} is not planar` };
    }
  }
  const c = kernel.getSurfaceCenterOfMass(face);
  kernel.release(shape);
  return { normal: [n.x, n.y, n.z], at: [c.x, c.y, c.z] };
}
