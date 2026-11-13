// P2-F1 probe4: replicate capContours on BOTH z-cap groups of LShape and
// dump per-edge detail (kind, params, projected a/b/m, chosen segment) plus
// the chainDraftEdges outcome — find why the hole contour is dropped.
import { readFileSync } from 'node:fs';
import { isOk } from '@faicad/faijs/api/result';
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';
import { unpackFcstd, memberText } from '../src/unpack.js';
import { parseDocumentXml } from '../src/document.js';
import { arcSegment, chainDraftEdges, lineSegment, type DraftEdge, type Point2 } from '../src/draft-draw.js';

const file = 'C:/Users/zhang/AppData/Local/Temp/deveco/p2f1-smoke.FCStd';
const kernel = (await initOcctWasm()) as never;
const unpacked = unpackFcstd(readFileSync(file));
if (!isOk(unpacked)) throw new Error('unpack failed');
const parsedDoc = await parseDocumentXml(memberText(unpacked.value, 'Document.xml') ?? '');
if (!isOk(parsedDoc)) throw new Error(String(parsedDoc.error));
const doc = parsedDoc.value;
const o = doc.objects.find((x) => x.name === 'LShape')!;
const shapeFile = o.properties.get('Shape')?.children[0]?.attributes['file'];
const text = memberText(unpacked.value, shapeFile!)!;
const h = kernel.fromBREP(text);
const solid = kernel.getSubShapes(h, 'solid')[0]!;
const faces = kernel.getSubShapes(solid, 'face');

type V3 = [number, number, number];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: V3): V3 | undefined => {
  const n = Math.hypot(a[0], a[1], a[2]);
  return Number.isFinite(n) && n > 0 ? [a[0] / n, a[1] / n, a[2] / n] : undefined;
};

for (const zTarget of [0, 10]) {
  console.log(`=== z=${zTarget} group ===`);
  const frags: number[] = [];
  for (const f of faces) {
    const c = kernel.getSurfaceCenterOfMass(f);
    if (Math.abs(c.z - zTarget) < 1e-6) frags.push(f);
  }
  console.log('fragments', frags.length);
  const fused = kernel.fuseAll(frags);
  const unified = kernel.unifySameDomain(fused);
  const ufaces = kernel.getSubShapes(unified, 'face');
  console.log('unified faces', ufaces.length);
  const cap = ufaces[0]!;
  const cc = kernel.getSurfaceCenterOfMass(cap);
  const uv = kernel.uvBounds(cap);
  const nn = kernel.surfaceNormal(cap, (uv.uMin + uv.uMax) / 2, (uv.vMin + uv.vMax) / 2);
  const normal = unit([nn.x, nn.y, nn.z])!;
  const origin: V3 = [cc.x, cc.y, cc.z];
  const wires = kernel.getSubShapes(cap, 'wire');
  console.log('cap wires', wires.length);
  let xAxis: V3 | undefined;
  const project = (p: { x: number; y: number; z: number }): Point2 => {
    const rel: V3 = [p.x - origin[0], p.y - origin[1], p.z - origin[2]];
    const y: V3 = cross(normal, xAxis!);
    return [dot(rel, xAxis!), dot(rel, y)];
  };
  const allEdges: DraftEdge[] = [];
  for (const w of wires) {
    const edges = kernel.getSubShapes(w, 'edge');
    console.log(' wire edges', edges.length);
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
      let segKind = 'line';
      if (kind === 'circle') {
        const pm = kernel.curvePointAtParam(e, (first + last) / 2);
        const arc = arcSegment(a, project(pm), b);
        console.log(`  circle edge first=${first} last=${last} a=${a} b=${b} arc=${arc ? arc.kind : 'UNDEFINED'}`);
        if (!arc) segKind = 'FALLBACK-DEGENERATE-LINE';
        allEdges.push({ a, b, segments: [arc ?? lineSegment(a, b)] });
        continue;
      }
      console.log(`  ${kind} edge a=${a.map((v) => v.toFixed(3))} b=${b.map((v) => v.toFixed(3))} seg=${segKind}`);
      allEdges.push({ a, b, segments: [lineSegment(a, b)] });
    }
  }
  let maxAbs = 0;
  for (const e of allEdges) maxAbs = Math.max(maxAbs, Math.abs(e.a[0]), Math.abs(e.a[1]), Math.abs(e.b[0]), Math.abs(e.b[1]));
  const tol = Math.max(1e-7, maxAbs * 1e-9);
  const contours = chainDraftEdges(allEdges, tol);
  console.log('tol', tol, 'contours', contours.length, contours.map((c) => `${c.segments.length}:${c.segments.map((s) => s.kind).join('/')}closed=${c.closed}`));
}
