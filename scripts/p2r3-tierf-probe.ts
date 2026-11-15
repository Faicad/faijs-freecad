/**
 * P2-R3 Tier F (R3c) — prism + cap-edge fillet hit-rate probe (plan §3.3).
 *
 * Targets: the 48 `edge-blend-fillet` recon members (the largest remaining
 * blanket family — prism bodies with tangent-cylinder blends on cap edges:
 * heatsinks, corner blocks, T-slot nuts, rectifiers; the recon warns the
 * family is heterogeneous — bent-wire sweeps (SFR25/RB57) and cap+torus
 * capacitor crimps will honestly miss).
 *
 * `tryFilletedPrism` (probe v1, far-plane-line-edge scope):
 *  1. oriented plane groups + FROZEN cylinder specs (axis point/direction +
 *     radius, derived geometrically from each cylinder face's circle edges —
 *     a cap-edge fillet's end arcs are full cross-section circles: center on
 *     the axis, radius = fillet radius; handles are never trusted);
 *  2. every anti-parallel cap pair tried, both orientations: the cap is
 *     assembled into ONE face and extruded by the pair separation (the
 *     plain-prism candidate);
 *  3. every far-plane LINE edge of the extrusion is matched to a frozen
 *     cylinder that is tangent to BOTH the far plane and the adjacent side
 *     plane at distance r = cylinder radius (the FreeCAD `Part::Fillet` /
 *     faijs `cad.fillet` equal-radius semantics) — the corner-bisector
 *     position is pinned by the additional r√2 distance from the edge line,
 *     so no face-orientation assumptions are needed;
 *  4. matched edges are grouped by radius and filleted sequentially (edge
 *     handles are re-derived geometrically after every fillet call — handles
 *     are not stable across kernel queries; kernel.fillet throws OcctError
 *     on failure, like chamfer);
 *  5. constructive verification: volume + center of mass vs the frozen solid
 *     at 1e-6 relative tolerance. A miss is reported with its reason — the
 *     runtime pipeline would refuse exactly the same way (explicit gap).
 *
 * Out of scope for v1 (reported as misses, never guessed): fillets on BOTH
 * caps, vertical (lateral) edge fillets, circle-edge fillets (torus blends
 * on curved caps), torus crimps, sweep wires.
 *
 * Usage: npx tsx scripts/p2r3-tierf-probe.ts [--selftest | --debug]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { unzipSync, strFromU8 } from 'fflate';
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';
import { parseDocumentXml } from '../src/document.js';
import { isOk } from '@faicad/faijs/api/result';

interface V3 {
  x: number;
  y: number;
  z: number;
}
interface K {
  fromBREP(t: string): number;
  getSubShapes(h: number, t: string): number[];
  getShapeType(h: number): string;
  surfaceType(f: number): string;
  surfaceNormal(f: number, u: number, v: number): V3;
  pointOnSurface(f: number, u: number, v: number): V3;
  uvBounds(f: number): { uMin: number; uMax: number; vMin: number; vMax: number };
  getSurfaceCenterOfMass(f: number): V3;
  getCenterOfMass(h: number): V3;
  getVolume(h: number): number;
  extrude(h: number, dx: number, dy: number, dz: number): number;
  fuseAll(shapes: number[]): number;
  unifySameDomain(h: number): number;
  curveType(e: number): string;
  curveParameters(e: number): { first: number; last: number };
  curvePointAtParam(e: number, t: number): V3;
  fillet(solid: number, edges: number[], radius: number): number;
  release(h: number): void;
}

const kernel = (await initOcctWasm()) as never as K;
const DEBUG = process.argv.includes('--debug');
const DEBUG_OBJ = (process.argv[process.argv.indexOf('--debug-obj') + 1] ?? '') || '';
let DEBUG_ACTIVE = false; // set while processing the --debug-obj target

// ---- vector helpers ---------------------------------------------------------
const sub = (a: V3, b: V3): V3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const dot = (a: V3, b: V3): number => a.x * b.x + a.y * b.y + a.z * b.z;
const cross = (a: V3, b: V3): V3 => ({
  x: a.y * b.z - a.z * b.y,
  y: a.z * b.x - a.x * b.z,
  z: a.x * b.y - a.y * b.x,
});
const len = (a: V3): number => Math.sqrt(dot(a, a));
const mul = (a: V3, s: number): V3 => ({ x: a.x * s, y: a.y * s, z: a.z * s });
const add = (a: V3, b: V3): V3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
const unit = (a: V3): V3 | undefined => {
  const l = len(a);
  return l < 1e-12 ? undefined : mul(a, 1 / l);
};
const planeDist = (p: V3, ref: V3, n: V3): number => Math.abs(dot(sub(p, ref), n));

/** circumcenter + radius of the circle through 3 points (they lie in one plane). */
function circumcircle(a: V3, b: V3, c: V3): { center: V3; radius: number } | undefined {
  const ab = sub(b, a);
  const ac = sub(c, a);
  const n = cross(ab, ac);
  const nn = dot(n, n);
  if (nn < 1e-18) return undefined;
  const v = sub(mul(ac, dot(ab, ab)), mul(ab, dot(ac, ac)));
  const center = add(a, mul(cross(n, v), 1 / (2 * nn)));
  return { center, radius: len(sub(center, a)) };
}

// ---- geometry structures ------------------------------------------------------
interface PlaneGroup {
  n: V3;
  ref: V3;
  faces: number[];
}
interface CylSpec {
  axisPoint: V3;
  axisDir: V3;
  radius: number;
}
interface LineSpec {
  p0: V3;
  p1: V3;
  u: V3;
}

interface TierFResult {
  hit: boolean;
  reason: string;
  details: string;
}

function faceNormal(f: number): V3 | undefined {
  const uv = kernel.uvBounds(f);
  return unit(kernel.surfaceNormal(f, (uv.uMin + uv.uMax) / 2, (uv.vMin + uv.vMax) / 2));
}

/** frozen cylinder face → axis + radius, derived from the surface itself.
 *
 * For a cylinder p(u,v) = A + r·n(u) + v·axisDir (n = radial unit normal,
 * independent of v), so two same-v samples give r = |p1−p2|/|n1−n2| and the
 * axis foot A = p1 − r·n1; a second v gives axisDir. NB: the face's edges
 * are NOT reliable for this — adjacent equal-radius fillets intersect in
 * ELLIPSE arcs (e.g. the 4-top-edge fillet box), so no circle edge exists.
 */
function cylSpec(f: number): CylSpec | undefined {
  const uv = kernel.uvBounds(f);
  const du = uv.uMax - uv.uMin;
  const dv = uv.vMax - uv.vMin;
  if (!(du > 1e-12) || !(dv > 1e-12)) return undefined;
  const vMid = uv.vMin + dv / 2;
  const u1 = uv.uMin + du * 0.3;
  const u2 = uv.uMin + du * 0.7;
  const n1 = unit(kernel.surfaceNormal(f, u1, vMid));
  const n2 = unit(kernel.surfaceNormal(f, u2, vMid));
  if (!n1 || !n2) return undefined;
  const dn = len(sub(n1, n2));
  if (dn < 1e-6) return undefined; // degenerate patch in u
  const p1 = kernel.pointOnSurface(f, u1, vMid);
  const p2 = kernel.pointOnSurface(f, u2, vMid);
  const r = len(sub(p1, p2)) / dn;
  if (!(r > 1e-9)) return undefined;
  const A = sub(p1, mul(n1, r));
  const v2 = uv.vMin + dv * 0.9;
  const p3 = kernel.pointOnSurface(f, u1, v2);
  const n3 = unit(kernel.surfaceNormal(f, u1, v2));
  if (!n3) return undefined;
  const A3 = sub(p3, mul(n3, r));
  const axisDir = unit(sub(A3, A));
  if (!axisDir) return undefined;
  return { axisPoint: A, axisDir, radius: r };
}

function tryFilletedPrism(solid: number): TierFResult {
  const targetVol = kernel.getVolume(solid);
  const tcom = kernel.getCenterOfMass(solid);
  const faces = kernel.getSubShapes(solid, 'face');
  const groups: PlaneGroup[] = [];
  const cyls: CylSpec[] = [];
  const surfHist = new Map<string, number>();
  for (const f of faces) {
    const t = kernel.surfaceType(f);
    surfHist.set(t, (surfHist.get(t) ?? 0) + 1);
    if (t === 'cylinder') {
      const cs = cylSpec(f);
      if (cs) cyls.push(cs);
      continue;
    }
    if (t !== 'plane') continue;
    const c = kernel.getSurfaceCenterOfMass(f);
    const n = faceNormal(f);
    if (!n) continue;
    const g = groups.find((g) => dot(g.n, n) > 1 - 1e-9 && Math.abs(dot(sub(c, g.ref), g.n)) < 1e-7);
    if (g) g.faces.push(f);
    else groups.push({ n, ref: c, faces: [f] });
  }
  const hist = [...surfHist].map(([k, v]) => `${k}x${v}`).join(',');
  const assembleCap = (g: PlaneGroup): { face: number; owned: number } | undefined => {
    if (g.faces.length === 1) return { face: g.faces[0]!, owned: 0 };
    const fused = kernel.fuseAll(g.faces);
    const unified = kernel.unifySameDomain(fused);
    kernel.release(fused);
    const ufaces = kernel.getSubShapes(unified, 'face');
    if (ufaces.length === 1) return { face: ufaces[0]!, owned: unified };
    kernel.release(unified);
    return undefined;
  };

  let best = 'no-cap-pair';
  for (let i = 0; i < groups.length; i++) {
    for (let j = 0; j < groups.length; j++) {
      if (i === j) continue;
      const cap = groups[i]!;
      const far = groups[j]!;
      // anti-parallel pair, positive separation (through the ref points —
      // k offsets live in opposite-signed normal frames)
      if (dot(cap.n, far.n) > -0.999999) continue;
      const d = Math.abs(dot(sub(far.ref, cap.ref), cap.n));
      if (!Number.isFinite(d) || d <= 1e-6) continue;
      const capA = assembleCap(cap);
      if (!capA) continue;
      const s = Math.sign(dot(sub(far.ref, cap.ref), cap.n)) || 1;
      const dir = mul(cap.n, s * d);
      const sex = kernel.extrude(capA.face, dir.x, dir.y, dir.z);
      if (capA.owned) kernel.release(capA.owned);
      if (!sex) {
        best = 'extrude-failed';
        continue;
      }
      // far-plane LINE edge specs + vertical (lateral) edge specs
      const dirUnit = unit(dir)!;
      const farSpecs: LineSpec[] = [];
      const vertSpecs: LineSpec[] = [];
      for (const e of kernel.getSubShapes(sex, 'edge')) {
        if (kernel.curveType(e) !== 'line') continue;
        const { first, last } = kernel.curveParameters(e);
        const p0 = kernel.curvePointAtParam(e, first);
        const p1 = kernel.curvePointAtParam(e, last);
        const u = unit(sub(p1, p0));
        if (!u || len(sub(p1, p0)) <= 1e-9) continue;
        const onFar = planeDist(p0, far.ref, far.n) < 1e-7 && planeDist(p1, far.ref, far.n) < 1e-7;
        const spans =
          (planeDist(p0, cap.ref, cap.n) < 1e-7 && planeDist(p1, far.ref, far.n) < 1e-7) ||
          (planeDist(p0, far.ref, far.n) < 1e-7 && planeDist(p1, cap.ref, cap.n) < 1e-7);
        if (onFar) farSpecs.push({ p0, p1, u });
        else if (spans && Math.abs(dot(u, dirUnit)) > 1 - 1e-9) vertSpecs.push({ p0, p1, u });
      }
      // side planes of the extrusion (sides are ⟂ to the far plane)
      const sidePlanes: PlaneGroup[] = [];
      for (const f of kernel.getSubShapes(sex, 'face')) {
        if (kernel.surfaceType(f) !== 'plane') continue;
        const c = kernel.getSurfaceCenterOfMass(f);
        const n = faceNormal(f);
        if (!n) continue;
        if (Math.abs(dot(n, far.n)) > 1e-9) continue;
        sidePlanes.push({ n, ref: c, faces: [f] });
      }
      // match every spec (far / vert class) to a tangent frozen cylinder
      interface Match {
        spec: LineSpec;
        kind: 'far' | 'vert';
        r: number;
      }
      const allSpecs: { spec: LineSpec; kind: 'far' | 'vert' }[] = [
        ...farSpecs.map((spec) => ({ spec, kind: 'far' as const })),
        ...vertSpecs.map((spec) => ({ spec, kind: 'vert' as const })),
      ];
      const matches: Match[] = [];
      let unmatched = 0;
      for (const { spec, kind } of allSpecs) {
        const adjSides = sidePlanes.filter((sp) => planeDist(spec.p0, sp.ref, sp.n) < 1e-7 && planeDist(spec.p1, sp.ref, sp.n) < 1e-7);
        let r: number | undefined;
        for (const cy of cyls) {
          if (Math.abs(dot(cy.axisDir, spec.u)) < 1 - 1e-9) continue; // axis ∥ edge
          const cr = cy.radius;
          if (cr <= 1e-9 || cr >= d) continue;
          if (kind === 'far') {
            // a far-plane edge lies on exactly ONE side plane; the fillet
            // cylinder is tangent to the far plane and that side plane at r
            if (adjSides.length !== 1) continue;
            if (Math.abs(Math.abs(dot(sub(cy.axisPoint, far.ref), far.n)) - cr) > 1e-6 * Math.max(1, cr)) continue;
            const side = adjSides[0]!;
            if (Math.abs(Math.abs(dot(sub(cy.axisPoint, side.ref), side.n)) - cr) > 1e-6 * Math.max(1, cr)) continue;
          } else {
            // a vertical edge lies on TWO side planes; the fillet cylinder
            // is tangent to both at r (lateral-edge fillet class)
            if (adjSides.length !== 2) continue;
            let ok = true;
            for (const side of adjSides) {
              if (Math.abs(Math.abs(dot(sub(cy.axisPoint, side.ref), side.n)) - cr) > 1e-6 * Math.max(1, cr)) {
                ok = false;
                break;
              }
            }
            if (!ok) continue;
          }
          // corner-bisector position: axis at distance r√2 from the edge line
          const edgeDist = len(cross(sub(cy.axisPoint, spec.p0), spec.u));
          if (Math.abs(edgeDist - cr * Math.SQRT2) > 1e-6 * Math.max(1, cr)) continue;
          if (r === undefined || cr < r) r = cr;
        }
        if (DEBUG_ACTIVE) {
          console.log(
            `      ${kind}spec [${spec.p0.x.toPrecision(4)},${spec.p0.y.toPrecision(4)},${spec.p0.z.toPrecision(4)}]->[${spec.p1.x.toPrecision(4)},${spec.p1.y.toPrecision(4)},${spec.p1.z.toPrecision(4)}] adj=${adjSides.length}: ` +
              cyls
                .slice(0, 10)
                .map((cy) => `r=${cy.radius.toPrecision(3)}(par=${Math.abs(dot(cy.axisDir, spec.u)).toPrecision(2)},eD=${len(cross(sub(cy.axisPoint, spec.p0), spec.u)).toPrecision(3)})`)
                .join(' '),
          );
        }
        if (r !== undefined) matches.push({ spec, kind, r });
        else unmatched++;
      }
      if (matches.length === 0) {
        kernel.release(sex);
        if (capA.owned) kernel.release(capA.owned);
        best = `no-fillet-match (specs=${allSpecs.length} far=${farSpecs.length} vert=${vertSpecs.length}, unmatched=${unmatched})`;
        if (DEBUG) console.log(`    [pair ${i}->${j}] d=${d.toPrecision(6)} specs=${allSpecs.length} cyls=${cyls.length} all unmatched`);
        continue;
      }
      if (DEBUG) {
        const rs = matches.map((m) => m.r.toPrecision(4)).join(',');
        console.log(`    [pair ${i}->${j}] d=${d.toPrecision(6)} specs=${allSpecs.length} MATCHED ${matches.length} (far=${farSpecs.length}, vert=${vertSpecs.length}, unmatched ${unmatched}): r=[${rs}]`);
      }
      // group by radius; ordering: 1 group → one call; ≤3 groups → all
      // permutations (FreeCAD mixed-radius chains have unknowable op order —
      // each ordering is tried from a fresh extrusion, vol/COM decides);
      // >3 groups → radius-descending only (cost cap)
      const byRadius = new Map<string, { r: number; specs: { spec: LineSpec; kind: 'far' | 'vert' }[] }>();
      for (const m of matches) {
        const key = m.r.toPrecision(12);
        const g = byRadius.get(key);
        if (g) g.specs.push({ spec: m.spec, kind: m.kind });
        else byRadius.set(key, { r: m.r, specs: [{ spec: m.spec, kind: m.kind }] });
      }
      const radiusGroups = [...byRadius.values()];
      const orders: { r: number; specs: { spec: LineSpec; kind: 'far' | 'vert' }[] }[][] = [];
      if (radiusGroups.length === 1) {
        orders.push(radiusGroups);
      } else if (radiusGroups.length <= 3) {
        for (const p of permuteIdx(radiusGroups)) orders.push(p);
      } else {
        orders.push([...radiusGroups].sort((a, b) => b.r - a.r));
      }
      const radii = radiusGroups.map((g) => `${g.r.toPrecision(6)}x${g.specs.length}`).join('+');
      let pairBest = '';
      let orderIdx = 0;
      let pairDone = false;
      for (const order of orders) {
        const start = orderIdx === 0 ? sex : kernel.extrude(capA.face, dir.x, dir.y, dir.z);
        orderIdx++;
        if (!start) {
          pairBest ||= 'extrude-failed';
          break;
        }
        let cur = start;
        let failed: string | undefined;
        for (const g of order) {
          const handles: number[] = [];
          for (const { spec } of g.specs) {
            const h = longestEdgeOnLine(cur, spec);
            if (h === undefined) {
              failed = 'edge-deriv-failed';
              break;
            }
            handles.push(h);
          }
          if (failed) break;
          // kernel.fillet THROWS (OcctError) on failure, like chamfer
          let next: number;
          try {
            next = kernel.fillet(cur, handles, g.r);
          } catch {
            failed = 'fillet-failed';
            break;
          }
          if (!next || kernel.getShapeType(next) !== 'solid') {
            failed = 'fillet-failed';
            break;
          }
          kernel.release(cur);
          cur = next;
        }
        if (failed) {
          kernel.release(cur);
          pairBest ||= failed;
          continue;
        }
        const vol = kernel.getVolume(cur);
        const com = kernel.getCenterOfMass(cur);
        kernel.release(cur);
        const volOk = Math.abs(vol - targetVol) <= 1e-6 * Math.max(1, Math.abs(targetVol));
        const comOk =
          Math.abs(com.x - tcom.x) <= 1e-6 * Math.max(1, Math.abs(tcom.x)) &&
          Math.abs(com.y - tcom.y) <= 1e-6 * Math.max(1, Math.abs(tcom.y)) &&
          Math.abs(com.z - tcom.z) <= 1e-6 * Math.max(1, Math.abs(tcom.z));
        if (volOk && comOk) {
          if (capA.owned) kernel.release(capA.owned);
          return {
            hit: true,
            reason: 'ok',
            details: `r=${radii} specs=${allSpecs.length}/${matches.length} matched, unmatched=${unmatched} (far=${farSpecs.length}, vert=${vertSpecs.length}), surfs=${hist}`,
          };
        }
        pairBest = `${volOk ? 'com' : 'vol'}-mismatch (r=${radii}, specs=${allSpecs.length}/${matches.length}, unmatched=${unmatched}, vol=${vol.toPrecision(10)} vs ${targetVol.toPrecision(10)})`;
        pairDone = true;
      }
      if (capA.owned) kernel.release(capA.owned);
      best = pairBest || best;
      if (DEBUG && pairDone) console.log(`    [pair ${i}->${j}] ${pairBest}`);
    }
  }
  return { hit: false, reason: best, details: `surfs=${hist}` };
}

function linePointDist(p: V3, spec: LineSpec): number {
  const rel = sub(p, spec.p0);
  return len(sub(rel, mul(spec.u, dot(rel, spec.u))));
}

/** longest line edge of `shape` lying on the spec's infinite line (a fillet
 * chain trims edges — the remaining piece keeps the line; take the longest). */
function longestEdgeOnLine(shape: number, spec: LineSpec): number | undefined {
  let best: number | undefined;
  let bestLen = -1;
  for (const e of kernel.getSubShapes(shape, 'edge')) {
    if (kernel.curveType(e) !== 'line') continue;
    const { first, last } = kernel.curveParameters(e);
    const a = kernel.curvePointAtParam(e, first);
    const b = kernel.curvePointAtParam(e, last);
    if (linePointDist(a, spec) >= 1e-7 || linePointDist(b, spec) >= 1e-7) continue;
    const l = len(sub(b, a));
    if (l > bestLen) {
      bestLen = l;
      best = e;
    }
  }
  return best;
}

/** all permutations (≤3 items — radius-group op orders are unknowable). */
function permuteIdx<T>(items: T[]): T[][] {
  if (items.length <= 1) return [items];
  const out: T[][] = [];
  for (let i = 0; i < items.length; i++) {
    const rest = items.filter((_, k) => k !== i);
    for (const p of permuteIdx(rest)) out.push([items[i]!, ...p]);
  }
  return out;
}

// ---- self-test: the known-answer fillet fixtures -------------------------------
if (process.argv.includes('--selftest')) {
  let failed = false;
  for (const [name, file] of [
    ['fillet-top-box (4 top edges r=2)', 'test/fixtures/p2r3/solid-fillet-top-box.brp'],
    ['fillet-mixed-box (4 top + 4 vertical edges r=1.5)', 'test/fixtures/p2r3/solid-fillet-mixed-box.brp'],
  ] as const) {
    const text = readFileSync(file, 'utf8');
    const shape = kernel.fromBREP(text);
    const solid = kernel.getShapeType(shape) === 'solid' ? shape : kernel.getSubShapes(shape, 'solid')[0]!;
    const r = tryFilletedPrism(solid);
    console.log(`selftest ${name}: ${r.hit ? 'HIT' : 'MISS'} — ${r.reason} | ${r.details}`);
    if (!r.hit) failed = true;
  }
  process.exit(failed ? 1 : 0);
}

// ---- target collection ---------------------------------------------------------
const TSV = 'out/p2r3-notaprism-probe.tsv';
interface Target {
  fam: string;
  file: string;
  obj: string;
}
const targets: Target[] = [];
const seen = new Set<string>();
for (const line of readFileSync(TSV, 'utf8').split('\n')) {
  if (!line.trim()) continue;
  const cols = line.split('\t');
  if (cols[0] !== 'edge-blend-fillet') continue;
  const key = `${cols[1]}::${cols[2]}`;
  if (seen.has(key)) continue;
  seen.add(key);
  targets.push({ fam: 'edge-blend-fillet', file: cols[1]!, obj: cols[2]! });
}
console.log(`targets: ${targets.length} edge-blend-fillet`);

// ---- run -----------------------------------------------------------------------
const rows: string[] = ['family\tfile\tobject\thit\treason\tdetails'];
let hits = 0;
const byFile = new Map<string, Uint8Array>();
for (const t of targets) {
  let zip = byFile.get(t.file);
  if (!zip) {
    zip = unzipSync(new Uint8Array(readFileSync(t.file)));
    byFile.set(t.file, zip);
  }
  const docXml = zip['Document.xml'] ? strFromU8(zip['Document.xml']) : '';
  const parsed = await parseDocumentXml(docXml);
  if (!isOk(parsed)) {
    rows.push(`${t.fam}\t${t.file}\t${t.obj}\tERR\tparse-failed\t-`);
    continue;
  }
  const obj = parsed.value.objects.find((o) => o.name === t.obj);
  const shapeFile = obj?.properties.get('Shape')?.children[0]?.attributes['file'];
  if (!obj || !shapeFile || !zip[shapeFile]) {
    rows.push(`${t.fam}\t${t.file}\t${t.obj}\tERR\tshape-missing\t-`);
    continue;
  }
  const shape = kernel.fromBREP(strFromU8(zip[shapeFile]));
  const solids = kernel.getShapeType(shape) === 'solid' ? [shape] : kernel.getSubShapes(shape, 'solid');
  if (solids.length === 0) {
    rows.push(`${t.fam}\t${t.file}\t${t.obj}\tERR\tno-solid\t-`);
    continue;
  }
  if (DEBUG_OBJ && t.obj === DEBUG_OBJ) {
    DEBUG_ACTIVE = true;
    // verbose dump: plane groups + cylinder specs of the frozen solid
    const faces2 = kernel.getSubShapes(solids[0]!, 'face');
    console.log(`  --- ${t.obj} (${faces2.length} faces, vol=${kernel.getVolume(solids[0]!).toPrecision(8)}):`);
    const groups2: PlaneGroup[] = [];
    for (const f of faces2) {
      const st = kernel.surfaceType(f);
      if (st === 'cylinder') {
        const cs = cylSpec(f);
        console.log(`    cyl r=${cs ? cs.radius.toPrecision(5) : '?'} axis=${cs ? `[${cs.axisDir.x.toPrecision(3)},${cs.axisDir.y.toPrecision(3)},${cs.axisDir.z.toPrecision(3)}]` : '?'} at=${cs ? `[${cs.axisPoint.x.toPrecision(4)},${cs.axisPoint.y.toPrecision(4)},${cs.axisPoint.z.toPrecision(4)}]` : '?'}`);
        continue;
      }
      if (st !== 'plane') {
        console.log(`    ${st}`);
        continue;
      }
      const c = kernel.getSurfaceCenterOfMass(f);
      const n = faceNormal(f)!;
      const g = groups2.find((g) => dot(g.n, n) > 1 - 1e-9 && Math.abs(dot(sub(c, g.ref), g.n)) < 1e-7);
      if (g) g.faces.push(f);
      else groups2.push({ n, ref: c, faces: [f] });
    }
    for (const g of groups2) console.log(`    plane n=[${g.n.x.toPrecision(3)},${g.n.y.toPrecision(3)},${g.n.z.toPrecision(3)}] ref=[${g.ref.x.toPrecision(4)},${g.ref.y.toPrecision(4)},${g.ref.z.toPrecision(4)}] faces=${g.faces.length}`);
  }
  const r = tryFilletedPrism(solids[0]!);
  if (r.hit) hits++;
  const leaf = t.file.replace('C:\\my\\F-cad\\FreeCAD-library\\', '').replace('C:/my/F-cad/FreeCAD-library/', '');
  console.log(`${r.hit ? 'HIT ' : 'MISS'} ${leaf} :: ${t.obj} — ${r.reason} | ${r.details}`);
  rows.push(`${t.fam}\t${leaf}\t${t.obj}\t${r.hit ? 'hit' : 'miss'}\t${r.reason}\t${r.details}`);
}
writeFileSync('out/p2r3-tierf-probe.tsv', rows.join('\n'), 'utf8');
console.log(`\n=== Tier F hit rate: ${hits}/${targets.length} ===`);
