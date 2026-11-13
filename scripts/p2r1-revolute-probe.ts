// P2-R1 probe: is a not-a-prism Part::Feature solid a full revolute?
// Pipeline per axis candidate (planar-face normal through the solid com):
// sectionPlane through the axis -> 2D edges in (axial, radial) frame ->
// split at y=0, keep y>=0 -> chain (open ends on-axis close along the axis)
// -> rebuild wire+face in the kernel -> revolve 2pi -> volume+com compare.
import { readFileSync } from 'node:fs';
import { isOk } from '@faicad/faijs/api/result';
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';
import { unpackFcstd, memberText } from '../src/unpack.js';
import { parseDocumentXml } from '../src/document.js';
import { analyzePartFeatureBrp } from '../src/rebuild/brep-analytic.js';
import {
  arcSegment,
  chainDraftEdges,
  draftTolerance,
  lineSegment,
  type DraftArcSegment,
  type DraftContour,
  type DraftEdge,
  type DraftSegment,
  type Point2,
} from '../src/draft-draw.js';

type V3 = [number, number, number];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: V3): V3 | undefined => {
  const n = Math.hypot(a[0], a[1], a[2]);
  return Number.isFinite(n) && n > 0 ? [a[0] / n, a[1] / n, a[2] / n] : undefined;
};
const norm2pi = (a: number) => {
  let t = a % (2 * Math.PI);
  if (t < 0) t += 2 * Math.PI;
  return t;
};

const CORPUS = 'C:/my/F-cad/FreeCAD-library/';
const files = process.argv.slice(2);
if (files.length === 0) throw new Error('usage: tsx p2r1-revolute-probe.ts <rel-file...>');
const kernel = (await initOcctWasm()) as never;

/** Split one 2D segment at y=0, keep the y >= -tol part(s). */
function splitSegKeepUpper(s: DraftSegment, tol: number): DraftSegment[] {
  if (s.kind === 'line') {
    const { x1, y1, x2, y2 } = s;
    if (y1 >= -tol && y2 >= -tol) return [s];
    if (y1 <= tol && y2 <= tol) return [];
    const t = y1 / (y1 - y2);
    const xc = x1 + t * (x2 - x1);
    return y1 > 0 ? [lineSegment([x1, y1], [xc, 0])] : [lineSegment([xc, 0], [x2, y2])];
  }
  const a = s as DraftArcSegment;
  const sweep = a.ccw ? norm2pi(a.endAngle - a.startAngle) : norm2pi(a.startAngle - a.endAngle);
  const sign = a.ccw ? 1 : -1;
  // crossings: sin(theta) = -cy/r
  const ratio = Math.max(-1, Math.min(1, -a.cy / a.radius));
  const base = Math.asin(ratio);
  const cands = [norm2pi(base), norm2pi(Math.PI - base)];
  const ts: number[] = [];
  for (const th of cands) {
    const t = sign > 0 ? norm2pi(th - a.startAngle) : norm2pi(a.startAngle - th);
    if (t > 1e-12 && t < sweep - 1e-12) ts.push(t);
  }
  ts.sort((p, q) => p - q);
  const bounds = [0, ...ts, sweep];
  const pieces: DraftArcSegment[] = [];
  for (let i = 0; i + 1 < bounds.length; i++) {
    const ta = bounds[i]!;
    const tb = bounds[i + 1]!;
    if (tb - ta <= 1e-12) continue;
    const thA = a.startAngle + sign * ta;
    const thB = a.startAngle + sign * tb;
    const thM = a.startAngle + sign * ((ta + tb) / 2);
    const ym = a.cy + a.radius * Math.sin(thM);
    if (ym < -tol) continue;
    pieces.push({
      kind: 'arc', cx: a.cx, cy: a.cy, radius: a.radius,
      startAngle: thA, endAngle: thB, ccw: a.ccw,
      x1: a.cx + a.radius * Math.cos(thA), y1: a.cy + a.radius * Math.sin(thA),
      x2: a.cx + a.radius * Math.cos(thB), y2: a.cy + a.radius * Math.sin(thB),
    });
  }
  return pieces;
}

for (const rel of files) {
  const file = CORPUS + rel;
  const unpacked = unpackFcstd(readFileSync(file));
  if (!isOk(unpacked)) throw new Error('unpack failed: ' + rel);
  const parsedDoc = await parseDocumentXml(memberText(unpacked.value, 'Document.xml') ?? '');
  if (!isOk(parsedDoc)) throw new Error(String(parsedDoc.error));
  for (const o of parsedDoc.value.objects) {
    if (o.type !== 'Part::Feature') continue;
    const shapeFile = o.properties.get('Shape')?.children[0]?.attributes['file'];
    if (!shapeFile) continue;
    const text = memberText(unpacked.value, shapeFile);
    if (!text) continue;
    const verdict = analyzePartFeatureBrp(kernel, text);
    console.log(`\n=== ${rel} :: ${o.name} -> ${verdict.tier === 'gap' ? 'gap:' + verdict.reason : verdict.tier}`);
    if (verdict.tier !== 'gap') continue;
    const h = kernel.fromBREP(text);
    for (const solid of kernel.getSubShapes(h, 'solid')) {
      const targetVol = kernel.getVolume(solid);
      const tcom = kernel.getCenterOfMass(solid);
      const com: V3 = [tcom.x, tcom.y, tcom.z];
      const faces = kernel.getSubShapes(solid, 'face');
      // axis candidates: deduped planar normals
      const dirs: V3[] = [];
      for (const f of faces) {
        if (kernel.surfaceType(f) !== 'plane') continue;
        const uv = kernel.uvBounds(f);
        const n = kernel.surfaceNormal(f, (uv.uMin + uv.uMax) / 2, (uv.vMin + uv.vMax) / 2);
        const d = unit([n.x, n.y, n.z]);
        if (!d) continue;
        if (!dirs.some((e) => Math.abs(dot(e, d)) > 1 - 1e-9)) dirs.push(d);
      }
      console.log(` solid vol=${targetVol.toFixed(3)} com=${com.map((v) => v.toFixed(2))} faces=${faces.length} axisCands=${dirs.length}`);
      for (const dir of dirs) {
        // section plane: through com, containing dir; normal = dir x least-parallel world axis
        const w: V3 = Math.abs(dot(dir, [0, 0, 1])) < 0.9 ? [0, 0, 1] : [1, 0, 0];
        const nrm = unit(cross(dir, w));
        if (!nrm) continue;
        const ey = cross(nrm, dir); // in-plane, perpendicular to the axis
        const section = kernel.sectionPlane(solid, { x: com[0], y: com[1], z: com[2] }, { x: nrm[0], y: nrm[1], z: nrm[2] });
        if (!section) { console.log(`  axis ${dir.map((v) => v.toFixed(2))}: no section`); continue; }
        const edges = kernel.getSubShapes(section, 'edge');
        kernel.release(section);
        const project = (p: { x: number; y: number; z: number }): Point2 => [
          (p.x - com[0]) * dir[0] + (p.y - com[1]) * dir[1] + (p.z - com[2]) * dir[2],
          (p.x - com[0]) * ey[0] + (p.y - com[1]) * ey[1] + (p.z - com[2]) * ey[2],
        ];
        const draftEdges: DraftEdge[] = [];
        let unsupported = false;
        for (const e of edges) {
          const kind = kernel.curveType(e);
          const { first, last } = kernel.curveParameters(e);
          const p0 = kernel.curvePointAtParam(e, first);
          const p1 = kernel.curvePointAtParam(e, last);
          const a = project(p0);
          const b = project(p1);
          if (kind === 'line') {
            draftEdges.push({ a, b, segments: [lineSegment(a, b)] });
          } else if (kind === 'circle') {
            const span = last - first;
            if (Math.abs(span - 2 * Math.PI) < 1e-9) {
              const pm = kernel.curvePointAtParam(e, first + span / 2);
              const q1 = kernel.curvePointAtParam(e, first + span / 4);
              const q3 = kernel.curvePointAtParam(e, first + (3 * span) / 4);
              draftEdges.push({ a, b, segments: [arcSegment(a, project(q1), project(pm)) ?? lineSegment(a, b), arcSegment(project(pm), project(q3), b) ?? lineSegment(project(pm), b)] });
            } else {
              const pm = kernel.curvePointAtParam(e, (first + last) / 2);
              draftEdges.push({ a, b, segments: [arcSegment(a, project(pm), b) ?? lineSegment(a, b)] });
            }
          } else {
            unsupported = true;
            break;
          }
        }
        if (unsupported) { console.log(`  axis ${dir.map((v) => v.toFixed(2))}: section edge unsupported`); continue; }
        const tol = draftTolerance(draftEdges);
        const kept: DraftEdge[] = [];
        for (const de of draftEdges) {
          const pieces: DraftSegment[] = [];
          for (const seg of de.segments) pieces.push(...splitSegKeepUpper(seg, tol));
          if (pieces.length === 0) continue;
          const firstP = pieces[0]!;
          const lastP = pieces[pieces.length - 1]!;
          kept.push({
            a: [firstP.kind === 'line' ? firstP.x1 : firstP.x1, firstP.kind === 'line' ? firstP.y1 : firstP.y1],
            b: [lastP.kind === 'line' ? lastP.x2 : lastP.x2, lastP.kind === 'line' ? lastP.y2 : lastP.y2],
            segments: pieces,
          });
        }
        let contours = chainDraftEdges(kept, tol);
        let note = '';
        if (contours.length === 1 && !contours[0]!.closed) {
          const segs = contours[0]!.segments;
          const s0 = segs[0]!;
          const sN = segs[segs.length - 1]!;
          const head: Point2 = [s0.kind === 'line' ? s0.x1 : s0.x1, s0.kind === 'line' ? s0.y1 : s0.y1];
          const tail: Point2 = [sN.kind === 'line' ? sN.x2 : sN.x2, sN.kind === 'line' ? sN.y2 : sN.y2];
          if (Math.abs(head[1]) <= tol && Math.abs(tail[1]) <= tol) {
            segs.push(lineSegment(tail, head));
            contours = [{ segments: segs, closed: true }];
            note = ' (closed along axis)';
          }
        }
        const closedOk = contours.length === 1 && contours[0]!.closed;
        console.log(`  axis ${dir.map((v) => v.toFixed(2))}: sectionEdges=${edges.length} kept=${kept.length} contours=${contours.length}${contours.map((c) => `(${c.segments.length}seg,closed=${c.closed})`).join('')}${note}`);
        if (!closedOk) continue;
        // build wire+face+revolve, compare
        const contour: DraftContour = contours[0]!;
        const p3 = (x: number, y: number) => ({
          x: com[0] + x * dir[0] + y * ey[0],
          y: com[1] + x * dir[1] + y * ey[1],
          z: com[2] + x * dir[2] + y * ey[2],
        });
        const wireEdges: number[] = [];
        for (const seg of contour.segments) {
          if (seg.kind === 'line') {
            wireEdges.push(kernel.makeLineEdge(p3(seg.x1, seg.y1), p3(seg.x2, seg.y2)));
          } else {
            const sweep = seg.ccw ? norm2pi(seg.endAngle - seg.startAngle) : norm2pi(seg.startAngle - seg.endAngle);
            const thM = seg.startAngle + (seg.ccw ? 1 : -1) * (sweep / 2);
            wireEdges.push(kernel.makeArcEdge(p3(seg.x1, seg.y1), p3(seg.cx + seg.radius * Math.cos(thM), seg.cy + seg.radius * Math.sin(thM)), p3(seg.x2, seg.y2)));
          }
        }
        const wire = kernel.makeWire(wireEdges);
        const face = kernel.makeFace(wire);
        const revolved = kernel.revolve(face, { point: { x: com[0], y: com[1], z: com[2] }, direction: { x: dir[0], y: dir[1], z: dir[2] } }, 2 * Math.PI);
        const vol = kernel.getVolume(revolved);
        const rcom = kernel.getCenterOfMass(revolved);
        kernel.release(revolved); kernel.release(face); kernel.release(wire);
        for (const we of wireEdges) kernel.release(we);
        const comOk = Math.abs(rcom.x - tcom.x) <= 1e-6 * Math.max(1, Math.abs(tcom.x)) && Math.abs(rcom.y - tcom.y) <= 1e-6 * Math.max(1, Math.abs(tcom.y)) && Math.abs(rcom.z - tcom.z) <= 1e-6 * Math.max(1, Math.abs(tcom.z));
        const volOk = Math.abs(vol - targetVol) <= 1e-6 * Math.max(1, Math.abs(targetVol));
        console.log(`    revolve: vol=${vol.toFixed(4)} (target ${targetVol.toFixed(4)}, rel=${Math.abs(vol - targetVol) / Math.max(1, Math.abs(targetVol)).toExponential(2)}) comOk=${comOk} => ${comOk && volOk ? 'REVOLUTE MATCH' : 'no'}`);
      }
    }
    kernel.release(h);
  }
}
