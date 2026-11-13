// P2-F1 probe: why do MIT e Ventilator Part::Feature caps report cap-open-contour?
// Replicates the analyzer pipeline; on the cap whose extrude matches volume+com,
// dumps per-wire per-edge projections and the chain gap diagnostics.
import { readFileSync } from 'node:fs';
import { isOk } from '@faicad/faijs/api/result';
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';
import { unpackFcstd, memberText } from '../src/unpack.js';
import { parseDocumentXml } from '../src/document.js';
import { analyzePartFeatureBrp } from '../src/rebuild/brep-analytic.js';
import { arcSegment, chainDraftEdges, lineSegment, type DraftEdge, type Point2 } from '../src/draft-draw.js';

const file = 'C:/my/F-cad/FreeCAD-library/Medical Parts/01 Biomedical/MIT E Vent/MIT e Ventilator.FCStd';
const objName = process.argv[2] ?? 'Part__Feature';
const kernel = (await initOcctWasm()) as never;
const unpacked = unpackFcstd(readFileSync(file));
if (!isOk(unpacked)) throw new Error('unpack failed');
const parsedDoc = await parseDocumentXml(memberText(unpacked.value, 'Document.xml') ?? '');
if (!isOk(parsedDoc)) throw new Error(String(parsedDoc.error));
const doc = parsedDoc.value;
const o = doc.objects.find((x) => x.name === objName)!;
const shapeFile = o.properties.get('Shape')?.children[0]?.attributes['file'];
const text = memberText(unpacked.value, shapeFile!)!;
const verdict = analyzePartFeatureBrp(kernel, text);
console.log('analyzer verdict:', JSON.stringify(verdict).slice(0, 200));

type V3 = [number, number, number];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: V3): V3 | undefined => {
  const n = Math.hypot(a[0], a[1], a[2]);
  return Number.isFinite(n) && n > 0 ? [a[0] / n, a[1] / n, a[2] / n] : undefined;
};

const h = kernel.fromBREP(text);
const solid = kernel.getSubShapes(h, 'solid')[0]!;
const targetVol = kernel.getVolume(solid);
const targetCom = kernel.getCenterOfMass(solid);
const faces = kernel.getSubShapes(solid, 'face');
type Group = { normal: V3; ref: V3; faces: number[] };
const groups: Group[] = [];
for (const f of faces) {
  if (kernel.surfaceType(f) !== 'plane') continue;
  const c = kernel.getSurfaceCenterOfMass(f);
  const center: V3 = [c.x, c.y, c.z];
  const uv = kernel.uvBounds(f);
  const n = kernel.surfaceNormal(f, (uv.uMin + uv.uMax) / 2, (uv.vMin + uv.vMax) / 2);
  const normal = unit([n.x, n.y, n.z]);
  if (!normal) continue;
  const g = groups.find(
    (g) => dot(g.normal, normal) > 1 - 1e-9 && Math.abs(dot([center[0] - g.ref[0], center[1] - g.ref[1], center[2] - g.ref[2]], g.normal)) < 1e-7,
  );
  if (g) g.faces.push(f);
  else groups.push({ normal, ref: center, faces: [f] });
}
console.log('plane groups', groups.length, 'vol', targetVol.toFixed(3), 'faces', faces.length);

const assembleCap = (g: Group): { face: number; owned: number } | undefined => {
  if (g.faces.length === 1) return { face: g.faces[0]!, owned: 0 };
  const fused = kernel.fuseAll(g.faces);
  const unified = kernel.unifySameDomain(fused);
  kernel.release(fused);
  const ufaces = kernel.getSubShapes(unified, 'face');
  if (ufaces.length === 1) return { face: ufaces[0]!, owned: unified };
  kernel.release(unified);
  return undefined;
};

for (let i = 0; i < groups.length; i++) {
  const ga = groups[i]!;
  for (let j = i + 1; j < groups.length; j++) {
    const gb = groups[j]!;
    if (dot(ga.normal, gb.normal) > -0.999999) continue;
    const d = Math.abs(dot([gb.ref[0] - ga.ref[0], gb.ref[1] - ga.ref[1], gb.ref[2] - ga.ref[2]], ga.normal));
    if (!Number.isFinite(d) || d <= 1e-6) continue;
    for (const g of [ga, gb]) {
      const cap = assembleCap(g);
      if (!cap) continue;
      for (const s of [1, -1]) {
        const dir: V3 = [s * g.normal[0] * d, s * g.normal[1] * d, s * g.normal[2] * d];
        const cand = kernel.extrude(cap.face, dir[0], dir[1], dir[2]);
        if (!cand) continue;
        const vol = kernel.getVolume(cand);
        const com = kernel.getCenterOfMass(cand);
        kernel.release(cand);
        const comOk =
          com !== undefined &&
          Math.abs(com.x - targetCom.x) <= 1e-6 * Math.max(1, Math.abs(targetCom.x)) &&
          Math.abs(com.y - targetCom.y) <= 1e-6 * Math.max(1, Math.abs(targetCom.y)) &&
          Math.abs(com.z - targetCom.z) <= 1e-6 * Math.max(1, Math.abs(targetCom.z));
        if (comOk && Math.abs(vol - targetVol) <= 1e-6 * Math.max(1, Math.abs(targetVol))) {
          console.log(`MATCH cap (group faces=${g.faces.length}) dir=${dir.map((v) => v.toFixed(3))} — dumping contours`);
          const face = cap.face;
          const origin = g.ref;
          const normal = g.normal;
          const wires = kernel.getSubShapes(face, 'wire');
          console.log('cap wires', wires.length);
          let xAxis: V3 | undefined;
          const project = (p: { x: number; y: number; z: number }): Point2 => {
            const rel: V3 = [p.x - origin[0], p.y - origin[1], p.z - origin[2]];
            const y: V3 = cross(normal, xAxis!);
            return [dot(rel, xAxis!), dot(rel, y)];
          };
          const allEdges: DraftEdge[] = [];
          let wireIdx = 0;
          for (const w of wires) {
            const edges = kernel.getSubShapes(w, 'edge');
            console.log(` wire[${wireIdx++}] edges=${edges.length}`);
            for (const e of edges) {
              const kind = kernel.curveType(e);
              const { first, last } = kernel.curveParameters(e);
              const p0 = kernel.curvePointAtParam(e, first);
              const p1 = kernel.curvePointAtParam(e, last);
              if (!xAxis) {
                const run: V3 = [p1.x - p0.x, p1.y - p0.y, p1.z - p0.z];
                const inPlane: V3 = [
                  run[0] - dot(run, normal) * normal[0],
                  run[1] - dot(run, normal) * normal[1],
                  run[2] - dot(run, normal) * normal[2],
                ];
                xAxis = unit(inPlane);
              }
              const a = project(p0);
              const b = project(p1);
              if (kind === 'circle') {
                const span = last - first;
                const full = Math.abs(span - 2 * Math.PI) < 1e-9;
                const pm = kernel.curvePointAtParam(e, (first + last) / 2);
                const arc = full ? arcSegment(a, project(pm), b) : arcSegment(a, project(pm), b);
                console.log(`  circle edge full=${full} first=${first.toFixed(4)} last=${last.toFixed(4)} a=[${a.map((v) => v.toFixed(4))}] b=[${b.map((v) => v.toFixed(4))}] arc=${arc ? arc.kind : 'UNDEFINED'}`);
                allEdges.push({ a, b, segments: [arc ?? lineSegment(a, b)] });
              } else {
                console.log(`  ${kind} edge a=[${a.map((v) => v.toFixed(4))}] b=[${b.map((v) => v.toFixed(4))}]`);
                allEdges.push({ a, b, segments: [lineSegment(a, b)] });
              }
            }
          }
          let maxAbs = 0;
          for (const e of allEdges) maxAbs = Math.max(maxAbs, Math.abs(e.a[0]), Math.abs(e.a[1]), Math.abs(e.b[0]), Math.abs(e.b[1]));
          const tol = Math.max(1e-7, maxAbs * 1e-9);
          const contours = chainDraftEdges(allEdges, tol);
          console.log('tol', tol, 'maxAbs', maxAbs.toFixed(2), 'contours', contours.length);
          for (const c of contours) {
            const start = c.segments[0]!;
            const end = c.segments[c.segments.length - 1]!;
            const sx = start.kind === 'line' ? start.x1 : start.kind === 'arc' ? start.x1 : 0;
            const ex = end.kind === 'line' ? end.x2 : end.kind === 'arc' ? end.x2 : 0;
            const sy = start.kind === 'line' ? start.y1 : start.kind === 'arc' ? start.y1 : 0;
            const ey = end.kind === 'line' ? end.y2 : end.kind === 'arc' ? end.y2 : 0;
            console.log(`  contour segs=${c.segments.length} kinds=${c.segments.map((s) => s.kind).join(',').slice(0, 80)} closed=${c.closed} headTailGap=${Math.hypot(sx - ex, sy - ey).toExponential(3)}`);
          }
          // inter-edge endpoint gap census
          for (let e = 0; e < allEdges.length; e++) {
            for (let f2 = e + 1; f2 < allEdges.length; f2++) {
              const gaps = [
                Math.hypot(allEdges[e]!.a[0] - allEdges[f2]!.a[0], allEdges[e]!.a[1] - allEdges[f2]!.a[1]),
                Math.hypot(allEdges[e]!.a[0] - allEdges[f2]!.b[0], allEdges[e]!.a[1] - allEdges[f2]!.b[1]),
                Math.hypot(allEdges[e]!.b[0] - allEdges[f2]!.a[0], allEdges[e]!.b[1] - allEdges[f2]!.a[1]),
                Math.hypot(allEdges[e]!.b[0] - allEdges[f2]!.b[0], allEdges[e]!.b[1] - allEdges[f2]!.b[1]),
              ];
              const m = Math.min(...gaps);
              if (m > tol && m < 1e-3) console.log(`  NEAR-MISS edge pair ${e},${f2} minGap=${m.toExponential(3)} (tol ${tol.toExponential(1)})`);
            }
          }
        }
      }
      if (cap.owned) kernel.release(cap.owned);
    }
  }
}
