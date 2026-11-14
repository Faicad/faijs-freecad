/**
 * P2-R3 recon step 2 — constructive candidate probes over the 248
 * `not-a-prism` shapes (the pipeline's own constructive refusal set).
 *
 * For each single-solid not-a-prism Part::Feature this probe derives:
 *  · cap pair — the largest-area parallel planar face pair (candidate pad caps)
 *  · per-face orientation vs the cap normal: wall (⟂), cap-parallel, slanted
 *  · cylinder axis orientation (derived from surface normals — no cylinder
 *    params in the kernel view): ∥ cap normal = extrusion-compatible,
 *    ⟂ cap normal = edge-blend (fillet) candidate, oblique = other
 *  · cap contour curve histogram (why might the prism walk have refused?)
 *  · coaxiality of all cylinder/cone axes (revolve-variant signature)
 *
 * and buckets each shape into a RECON family (labels for the P2-R3 plan,
 * NOT pipeline verdicts):
 *   spline-surface / chamfered-prism / tapered-loft / prism-lookalike /
 *   edge-blend-fillet / revolve-variant / chamfered+blended /
 *   mixed-analytic / general-polyhedron
 *
 * Usage: npx tsx scripts/p2r3-notaprism-probe.ts --dump path.tsv
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { unzipSync, strFromU8 } from 'fflate';
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';
import { isOk } from '@faicad/faijs/api/result';
import { parseDocumentXml } from '../src/document.js';
import { analyzePartFeatureBrp, type AnalyticKernel } from '../src/rebuild/brep-analytic.js';

const CORPUS = 'C:/my/F-cad/FreeCAD-library';
const dumpPath = process.argv[process.argv.indexOf('--dump') + 1] ?? '';

function* walk(dir: string): Generator<string> {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (e.name.endsWith('.FCStd')) yield p;
  }
}

interface V3 { x: number; y: number; z: number }
const dot = (a: V3, b: V3): number => a.x * b.x + a.y * b.y + a.z * b.z;
const cross = (a: V3, b: V3): V3 => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
const norm = (a: V3): number => Math.sqrt(dot(a, a));
const unit = (a: V3): V3 => {
  const l = norm(a) || 1;
  return { x: a.x / l, y: a.y / l, z: a.z / l };
};
const mid = (a: number, b: number): number => (a + b) / 2;

const kernel = (await initOcctWasm()) as unknown as AnalyticKernel;

function faceNormalAt(face: number): V3 {
  const uv = kernel.uvBounds(face);
  return unit(kernel.surfaceNormal(face, mid(uv.uMin, uv.uMax), mid(uv.vMin, uv.vMax)));
}

/** Cylinder/cone axis direction derived from surface normals. For both, the
 * normal at parameter angle θ is `cosα·radial(θ) + k·axis` (cylinder: α=90°,
 * k=0; cone: k=sinα) — so cross(n_θ1, n_θ2) is ∥ axis for two distinct θ,
 * and dot(n, axis) is CONSTANT across the surface. Verify constancy on all
 * samples. null if samples degenerate. */
function axisFromNormals(face: number): V3 | null {
  const uv = kernel.uvBounds(face);
  const u1 = uv.uMin + (uv.uMax - uv.uMin) * 0.2;
  const u2 = uv.uMin + (uv.uMax - uv.uMin) * 0.8;
  const v1 = uv.vMin + (uv.vMax - uv.vMin) * 0.2;
  const v2 = uv.vMin + (uv.vMax - uv.vMin) * 0.8;
  const s = [
    kernel.surfaceNormal(face, mid(uv.uMin, u1), mid(uv.vMin, v1)),
    kernel.surfaceNormal(face, mid(uv.uMin, u1), mid(uv.vMax, v2)),
    kernel.surfaceNormal(face, mid(uv.uMax, u2), mid(uv.vMin, v1)),
    kernel.surfaceNormal(face, mid(uv.uMax, u2), mid(uv.vMax, v2)),
  ].map(unit);
  for (let i = 0; i < s.length; i++) {
    for (let j = i + 1; j < s.length; j++) {
      const c = cross(s[i]!, s[j]!);
      if (norm(c) < 0.1) continue;
      const a = unit(c);
      const constant = s.every((m) => Math.abs(dot(a, m) - dot(a, s[0]!)) < 0.05);
      if (constant) return a;
    }
  }
  return null;
}

function hist(items: string[]): string {
  const m = new Map<string, number>();
  for (const it of items) m.set(it, (m.get(it) ?? 0) + 1);
  return [...m].sort((a, b) => b[1] - a[1]).map(([t, n]) => `${t}x${n}`).join(',');
}

const families = new Map<string, { count: number; samples: string[] }>();
const dump: string[] = [];
let notAPrism = 0;

for (const path of walk(CORPUS)) {
  let zip: Record<string, Uint8Array>;
  try {
    zip = unzipSync(new Uint8Array(readFileSync(path)));
  } catch { continue; }
  const docXml = zip['Document.xml'] ? strFromU8(zip['Document.xml']) : '';
  if (!/"Part::Feature"/.test(docXml)) continue;
  const parsed = await parseDocumentXml(docXml);
  if (!isOk(parsed)) continue;
  for (const obj of parsed.value.objects) {
    if (obj.type !== 'Part::Feature') continue;
    const shapeFile = obj.properties.get('Shape')?.children[0]?.attributes['file'];
    if (!shapeFile || !/\.brp$/.test(shapeFile)) continue;
    const text = zip[shapeFile] ? strFromU8(zip[shapeFile]) : '';
    if (!text) continue;
    let verdict;
    try {
      verdict = analyzePartFeatureBrp(kernel, text);
    } catch { continue; }
    if (verdict.tier !== 'gap' || verdict.reason !== 'not-a-prism') continue;
    notAPrism++;

    const rel = path.replace(CORPUS + '/', '');
    const handle = kernel.fromBREP(text);
    const solid = kernel.getSubShapes(handle, 'solid')[0]!;
    const faces = kernel.getSubShapes(solid, 'face');

    // per-face data
    const surfOf: string[] = [];
    const planeNormals: { n: V3; area: number; face: number }[] = [];
    const cylAxes: V3[] = [];
    const coneAxes: V3[] = [];
    const sphereCenters: V3[] = [];
    let splineFaces = 0;
    for (const f of faces) {
      const st = kernel.surfaceType(f);
      surfOf.push(st);
      if (st === 'plane') {
        planeNormals.push({ n: faceNormalAt(f), area: kernel.getSurfaceArea(f), face: f });
      } else if (st === 'cylinder') {
        const ax = axisFromNormals(f);
        if (ax) cylAxes.push(ax);
      } else if (st === 'cone') {
        const ax = axisFromNormals(f);
        if (ax) coneAxes.push(ax);
      } else if (st === 'sphere') {
        sphereCenters.push(kernel.getSurfaceCenterOfMass(f));
      } else if (st === 'bspline' || st === 'bezier') {
        splineFaces++;
      }
    }

    // cap pair: largest-area parallel plane pair
    const sorted = [...planeNormals].sort((a, b) => b.area - a.area);
    let capA: (typeof sorted)[0] | null = null;
    let capB: (typeof sorted)[0] | null = null;
    outer:
    for (let i = 0; i < sorted.length; i++) {
      for (let j = i + 1; j < sorted.length; j++) {
        if (Math.abs(dot(sorted[i]!.n, sorted[j]!.n)) > 0.999) {
          capA = sorted[i]!;
          capB = sorted[j]!;
          break outer;
        }
      }
    }
    const capN: V3 | null = capA ? capA.n : null;
    const capAreaRatio = capA && capB ? Math.min(capA.area, capB.area) / Math.max(capA.area, capB.area) : 0;

    // orientation classes
    let slantPlanes = 0;
    let wallPlanes = 0;
    for (const p of planeNormals) {
      if (!capN) break;
      const d = Math.abs(dot(p.n, capN));
      if (d < 0.001) wallPlanes++;
      else if (d < 0.999) slantPlanes++;
    }
    let cylAlong = 0; // axis ∥ cap normal (extrusion-compatible)
    let cylAcross = 0; // axis ⟂ cap normal (edge-blend / fillet)
    let cylOblique = 0;
    for (const ax of cylAxes) {
      if (!capN) break;
      const d = Math.abs(dot(ax, capN));
      if (d > 0.999) cylAlong++;
      else if (d < 0.001) cylAcross++;
      else cylOblique++;
    }

    // coaxiality: all cylinder+cone axes parallel to one direction
    const allAxes = [...cylAxes, ...coneAxes];
    let coaxial = allAxes.length >= 2;
    if (coaxial) {
      const ref = allAxes[0]!;
      coaxial = allAxes.every((a) => Math.abs(dot(a, ref)) > 0.99);
    }

    // cap contour curve histogram (edges of the cap face)
    let capCurves = '-';
    if (capA) {
      const capEdges = kernel.getSubShapes(capA.face, 'edge');
      capCurves = hist(capEdges.map((e) => kernel.curveType(e)));
    }

    // family decision (recon labels only)
    let family: string;
    if (splineFaces > 0) {
      family = 'spline-surface';
    } else if (cylAxes.length === 0 && coneAxes.length === 0 && sphereCenters.length === 0) {
      // plane-only
      if (!capN) family = 'general-polyhedron';
      else if (slantPlanes === 0) family = capAreaRatio > 0.999 ? 'prism-lookalike' : 'tapered-loft';
      else family = 'chamfered-prism';
    } else if (coaxial) {
      family = 'revolve-variant';
    } else if (capN) {
      if (slantPlanes > 0 && (cylAcross > 0 || cylOblique > 0)) family = 'chamfered+blended';
      else if (slantPlanes > 0) family = 'chamfered-prism';
      else if (cylAcross > 0 || cylOblique > 0) family = 'edge-blend-fillet';
      else family = capAreaRatio > 0.999 ? 'prism-lookalike' : 'tapered-loft';
    } else {
      family = 'mixed-analytic';
    }

    kernel.release(handle);

    const b = families.get(family) ?? { count: 0, samples: [] };
    b.count++;
    if (b.samples.length < 8) {
      b.samples.push(
        `${rel} :: ${obj.name} (faces=${faces.length} surfs=${hist(surfOf)} caps=${capN ? 'y' : 'n'} ratio=${capAreaRatio.toFixed(4)} capCurves=${capCurves} cyl(along/across/obl)=${cylAlong}/${cylAcross}/${cylOblique} slant=${slantPlanes} coax=${coaxial ? 'y' : 'n'})`,
      );
    }
    families.set(family, b);
    dump.push(
      [
        family,
        rel,
        obj.name,
        `faces=${faces.length}`,
        `caps=${capN ? 'y' : 'n'}`,
        `ratio=${capAreaRatio.toFixed(5)}`,
        `surfs=${hist(surfOf)}`,
        `capCurves=${capCurves}`,
        `cyl=${cylAlong}/${cylAcross}/${cylOblique}`,
        `slant=${slantPlanes}`,
        `wall=${wallPlanes}`,
        `coax=${coaxial ? 'y' : 'n'}`,
      ].join('\t'),
    );
  }
}

console.log(`not-a-prism probed: ${notAPrism}`);
if (dumpPath) {
  writeFileSync(dumpPath, dump.join('\n'), 'utf8');
  console.log(`dumped ${dump.length} entries to ${dumpPath}`);
}
for (const [k, v] of [...families].sort((a, b) => b[1].count - a[1].count)) {
  console.log(`\n${v.count}\t${k}`);
  for (const s of v.samples) console.log(`    ${s}`);
}
