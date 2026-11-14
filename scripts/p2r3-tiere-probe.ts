/**
 * P2-R3 Tier E (R3b) — chamfered-prism hit-rate probe (plan §3.2/§4.2).
 *
 * Targets: the 9 true-chamfer + 9 prism-lookalike members of the
 * `chamfered-prism` / `prism-lookalike` recon families (Foot STL solids
 * excluded — they are tessellation imports, not chamfers), read straight
 * from `out/p2r3-notaprism-probe.tsv`.
 *
 * `tryChamferedPrism` (probe v1, far-plane-edge scope):
 *  1. plane groups by oriented plane; every anti-parallel cap pair tried,
 *     both orientations;
 *  2. the cap is assembled into ONE face and extruded by the pair separation
 *     toward the far plane (the plain-prism candidate);
 *  3. every far-plane LINE edge of the extrusion is matched to the NEAREST
 *     parallel intersection line (oblique frozen plane ∩ far plane) at
 *     in-plane distance w, with an equal-distance cross-check against the
 *     adjacent side plane (the FreeCAD `Part::Chamfer` / faijs `cad.chamfer`
 *     equal-distance semantics) — a mismatched plane cannot fake both;
 *  4. every far-plane CIRCLE edge is matched to a frozen cone face whose
 *     boundary circle in the far plane is concentric (hole/boss countersink
 *     chamfer — OCCT chamfers circular edges into cones);
 *  5. matched edges are grouped by width and chamfered sequentially (edge
 *     handles are re-derived geometrically after every chamfer call —
 *     handles are not stable across kernel queries);
 *  6. constructive verification: volume + center of mass vs the frozen solid
 *     at 1e-6 relative tolerance. A miss is reported with its reason — the
 *     runtime pipeline would refuse exactly the same way (explicit gap).
 *
 * Out of scope for v1 (reported as misses, never guessed): vertical
 * (lateral) edge chamfers, chamfers on BOTH caps, asymmetric distances.
 *
 * Usage: npx tsx scripts/p2r3-tiere-probe.ts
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
  uvBounds(f: number): { uMin: number; uMax: number; vMin: number; vMax: number };
  getSurfaceCenterOfMass(f: number): V3;
  getSurfaceArea(f: number): number;
  getCenterOfMass(h: number): V3;
  getVolume(h: number): number;
  extrude(h: number, dx: number, dy: number, dz: number): number;
  fuseAll(shapes: number[]): number;
  unifySameDomain(h: number): number;
  curveType(e: number): string;
  curveParameters(e: number): { first: number; last: number };
  curvePointAtParam(e: number, t: number): V3;
  chamfer(solid: number, edges: number[], distance: number): number;
  release(h: number): void;
}

const kernel = (await initOcctWasm()) as never as K;

const DEBUG = process.argv.includes('--debug');
const DEBUG_OBJ = (process.argv[process.argv.indexOf('--debug-obj') + 1] ?? '') || '';

// ---- vector helpers -------------------------------------------------------
const sub = (a: V3, b: V3): V3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const dot = (a: V3, b: V3): number => a.x * b.x + a.y * b.y + a.z * b.z;
const cross = (a: V3, b: V3): V3 => ({
  x: a.y * b.z - a.z * b.y,
  y: a.z * b.x - a.x * b.z,
  z: a.x * b.y - a.y * b.x,
});
const len = (a: V3): number => Math.sqrt(dot(a, a));
const mul = (a: V3, s: number): V3 => ({ x: a.x * s, y: a.y * s, z: a.z * s });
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
const add = (a: V3, b: V3): V3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });

// ---- geometry structures --------------------------------------------------
interface PlaneGroup {
  n: V3; // unit normal
  k: number; // plane offset: dot(x, n) = k
  ref: V3; // a point on the plane (surface centroid)
  faces: number[];
}
interface LineSpec {
  kind: 'line';
  p0: V3;
  p1: V3;
  u: V3; // unit direction
}
interface CircleSpec {
  kind: 'circle';
  center: V3;
  radius: number;
}
type EdgeSpec = LineSpec | CircleSpec;

/** point of the intersection line of two planes (direction = cross(n1, n2)). */
function planesLinePoint(g1: PlaneGroup, g2: PlaneGroup): V3 | undefined {
  const c = dot(g1.n, g2.n);
  const denom = 1 - c * c;
  if (denom < 1e-12) return undefined;
  // x = a·n1 + b·n2 with dot(x,n1)=k1, dot(x,n2)=k2:
  //   a + b·c = k1 ; a·c + b = k2
  const b = (g2.k - g1.k * c) / denom;
  const a = g1.k - b * c;
  return add(mul(g1.n, a), mul(g2.n, b));
}

// ---- tryChamferedPrism (probe v1) ------------------------------------------
interface TierEResult {
  hit: boolean;
  reason: string;
  details: string;
}

function faceNormal(f: number): V3 | undefined {
  const uv = kernel.uvBounds(f);
  const n = kernel.surfaceNormal(f, (uv.uMin + uv.uMax) / 2, (uv.vMin + uv.vMax) / 2);
  return unit(n);
}

function tryChamferedPrism(solid: number): TierEResult {
  const targetVol = kernel.getVolume(solid);
  const tcom = kernel.getCenterOfMass(solid);
  const faces = kernel.getSubShapes(solid, 'face');
  // oriented plane groups (the prism-tier discipline)
  const groups: PlaneGroup[] = [];
  const coneFaces: number[] = [];
  const surfHist = new Map<string, number>();
  for (const f of faces) {
    const t = kernel.surfaceType(f);
    surfHist.set(t, (surfHist.get(t) ?? 0) + 1);
    if (t === 'cone') {
      coneFaces.push(f);
      continue;
    }
    if (t !== 'plane') continue;
    const c = kernel.getSurfaceCenterOfMass(f);
    const n = faceNormal(f);
    if (!n) continue;
    const g = groups.find((g) => dot(g.n, n) > 1 - 1e-9 && Math.abs(dot(c, g.n) - g.k) < 1e-7);
    if (g) g.faces.push(f);
    else groups.push({ n, k: dot(c, n), ref: c, faces: [f] });
  }
  const hist = [...surfHist].map(([k, v]) => `${k}x${v}`).join(',');
  // assemble a group into ONE face (fuse + unify when fragmented)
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
  // pre-parse frozen cone circles that lie in a given far plane
  const coneCirclesIn = (far: PlaneGroup): { center: V3; radius: number }[] => {
    const out: { center: V3; radius: number }[] = [];
    for (const f of coneFaces) {
      for (const e of kernel.getSubShapes(f, 'edge')) {
        if (kernel.curveType(e) !== 'circle') continue;
        const { first, last } = kernel.curveParameters(e);
        const a = kernel.curvePointAtParam(e, first);
        const b = kernel.curvePointAtParam(e, (first + last) / 2);
        const c = kernel.curvePointAtParam(e, last);
        if (planeDist(a, far.ref, far.n) > 1e-7 || planeDist(c, far.ref, far.n) > 1e-7) continue;
        const cc = circumcircle(a, b, c);
        if (cc) out.push(cc);
      }
    }
    return out;
  };

  let best = 'no-cap-pair';
  for (let i = 0; i < groups.length; i++) {
    for (let j = 0; j < groups.length; j++) {
      if (i === j) continue;
      const cap = groups[i]!;
      const far = groups[j]!;
      // anti-parallel pair, positive separation
      if (dot(cap.n, far.n) > -0.999999) continue;
      // NB: k offsets live in opposite-signed normal frames — measure the
      // separation through the ref points (the prism-tier discipline).
      const d = Math.abs(dot(sub(far.ref, cap.ref), cap.n));
      if (!Number.isFinite(d) || d <= 1e-6) continue;
      const capA = assembleCap(cap);
      if (!capA) continue;
      // extrude the cap toward the far plane
      const s = Math.sign(dot(sub(far.ref, cap.ref), cap.n)) || 1;
      const dir = mul(cap.n, s * d);
      const sex = kernel.extrude(capA.face, dir.x, dir.y, dir.z);
      if (capA.owned) kernel.release(capA.owned);
      if (!sex) {
        best = 'extrude-failed';
        continue;
      }
      // far-plane edge specs of the extrusion
      const specs: EdgeSpec[] = [];
      for (const e of kernel.getSubShapes(sex, 'edge')) {
        const ct = kernel.curveType(e);
        if (ct !== 'line' && ct !== 'circle') continue;
        const { first, last } = kernel.curveParameters(e);
        const p0 = kernel.curvePointAtParam(e, first);
        const p1 = kernel.curvePointAtParam(e, last);
        if (planeDist(p0, far.ref, far.n) > 1e-7 || planeDist(p1, far.ref, far.n) > 1e-7) continue;
        if (ct === 'line') {
          const u = unit(sub(p1, p0));
          if (u && len(sub(p1, p0)) > 1e-9) specs.push({ kind: 'line', p0, p1, u });
        } else {
          const mid = kernel.curvePointAtParam(e, (first + last) / 2);
          const cc = circumcircle(p0, mid, p1);
          if (cc) specs.push({ kind: 'circle', center: cc.center, radius: cc.radius });
        }
      }
      // side planes of the extrusion (for the equal-distance cross-check)
      const sidePlanes: PlaneGroup[] = [];
      for (const f of kernel.getSubShapes(sex, 'face')) {
        if (kernel.surfaceType(f) !== 'plane') continue;
        const c = kernel.getSurfaceCenterOfMass(f);
        const n = faceNormal(f);
        if (!n) continue;
        if (Math.abs(dot(n, far.n)) > 1e-9) continue; // sides are ⟂ to the far plane
        sidePlanes.push({ n, k: dot(c, n), ref: c, faces: [f] });
      }
      const coneCircles = coneCirclesIn(far);
      // match every spec to a chamfer width
      interface Match {
        spec: EdgeSpec;
        w: number;
      }
      const matches: Match[] = [];
      let unmatched = 0;
      for (const spec of specs) {
        let w: number | undefined;
        if (spec.kind === 'line') {
          // nearest parallel intersection line (oblique frozen plane ∩ far)
          for (const g of groups) {
            if (g === cap || g === far) continue;
            const uL = unit(cross(g.n, far.n));
            if (!uL) continue;
            if (Math.abs(dot(uL, spec.u)) < 1 - 1e-9) continue;
            const x0 = planesLinePoint(g, far);
            if (!x0) continue;
            const rel = sub(spec.p0, x0);
            const perp = sub(rel, mul(uL, dot(rel, uL)));
            const dist = len(perp);
            if (dist <= 1e-6 || dist >= d) continue;
            // equal-distance cross-check on the adjacent side plane
            const side = sidePlanes.find((sp) => planeDist(spec.p0, sp.ref, sp.n) < 1e-7 && planeDist(spec.p1, sp.ref, sp.n) < 1e-7);
            if (!side) continue;
            const xS = planesLinePoint(g, side);
            if (!xS) continue;
            const relS = sub(spec.p0, xS);
            const perpS = sub(relS, mul(spec.u, dot(relS, spec.u)));
            const distS = len(perpS);
            if (Math.abs(dist - distS) > 1e-6 * Math.max(1, dist)) continue;
            if (w === undefined || dist < w) w = dist;
          }
        } else {
          for (const cc of coneCircles) {
            if (len(sub(cc.center, spec.center)) > 1e-7) continue;
            const dw = Math.abs(cc.radius - spec.radius);
            if (dw <= 1e-6 || dw >= d) continue;
            if (w === undefined || dw < w) w = dw;
          }
        }
        if (w !== undefined) matches.push({ spec, w });
        else unmatched++;
      }
      if (matches.length === 0) {
        kernel.release(sex);
        best = `no-chamfer-match (specs=${specs.length}, unmatched=${unmatched})`;
        if (DEBUG) console.log(`    [pair ${i}->${j}] d=${d.toPrecision(6)} specs=${specs.length} all unmatched; sidePlanes=${sidePlanes.length} obliqueGroups=${groups.filter((g) => g !== cap && g !== far && Math.abs(dot(g.n, far.n)) < 1 - 1e-9).length} coneCircles=${coneCircles.length}`);
        if (DEBUG) {
          for (const spec of specs) {
            const cands: string[] = [];
            if (spec.kind === 'line') {
              for (const g of groups) {
                if (g === cap || g === far) continue;
                const uL = unit(cross(g.n, far.n));
                if (!uL || Math.abs(dot(uL, spec.u)) < 1 - 1e-9) continue;
                const x0 = planesLinePoint(g, far);
                if (!x0) continue;
                const rel = sub(spec.p0, x0);
                cands.push(`oblique d=${len(sub(rel, mul(uL, dot(rel, uL)))).toPrecision(4)} n=[${g.n.x.toPrecision(3)},${g.n.y.toPrecision(3)},${g.n.z.toPrecision(3)}]`);
              }
            } else {
              for (const cc of coneCircles) cands.push(`cone r=${cc.radius.toPrecision(4)} dc=${len(sub(cc.center, spec.center)).toPrecision(3)} (spec r=${spec.radius.toPrecision(4)})`);
            }
            console.log(`      spec ${spec.kind}: ${cands.join(' | ') || 'NO parallel candidates'}`);
          }
        }
        continue;
      }
      if (DEBUG) {
        const wds = matches.map((m) => (m.spec.kind === 'line' ? `L${m.w.toPrecision(4)}` : `C${m.w.toPrecision(4)}`)).join(',');
        console.log(`    [pair ${i}->${j}] d=${d.toPrecision(6)} specs=${specs.length} MATCHED ${matches.length} (unmatched ${unmatched}): ${wds}`);
      }
      // group by width, chamfer sequentially (handles re-derive per step)
      const byWidth = new Map<string, { w: number; specs: EdgeSpec[] }>();
      for (const m of matches) {
        const key = m.w.toPrecision(12);
        const g = byWidth.get(key);
        if (g) g.specs.push(m.spec);
        else byWidth.set(key, { w: m.w, specs: [m.spec] });
      }
      let cur = sex;
      let failed: string | undefined;
      for (const g of byWidth.values()) {
        // re-derive edge handles on the CURRENT shape geometrically
        const handles: number[] = [];
        for (const spec of g.specs) {
          const h = kernel
            .getSubShapes(cur, 'edge')
            .find((e) => {
              const ct = kernel.curveType(e);
              if (spec.kind === 'line') {
                if (ct !== 'line') return false;
                const { first, last } = kernel.curveParameters(e);
                const a = kernel.curvePointAtParam(e, first);
                const b = kernel.curvePointAtParam(e, last);
                return linePointDist(a, spec) < 1e-7 && linePointDist(b, spec) < 1e-7;
              }
              if (ct !== 'circle') return false;
              const { first, last } = kernel.curveParameters(e);
              const a = kernel.curvePointAtParam(e, first);
              const b = kernel.curvePointAtParam(e, (first + last) / 2);
              const c = kernel.curvePointAtParam(e, last);
              const cc = circumcircle(a, b, c);
              return cc !== undefined && len(sub(cc.center, spec.center)) < 1e-7 && Math.abs(cc.radius - spec.radius) < 1e-7;
            });
          if (h === undefined) {
            failed = 'edge-deriv-failed';
            break;
          }
          handles.push(h);
        }
        if (failed) break;
        // occt-wasm THROWS (OcctError CONSTRUCTION_FAILED) on chamfer failure
        let next: number;
        try {
          next = kernel.chamfer(cur, handles, g.w);
        } catch {
          failed = 'chamfer-failed';
          break;
        }
        if (!next || kernel.getShapeType(next) !== 'solid') {
          failed = 'chamfer-failed';
          break;
        }
        kernel.release(cur);
        cur = next;
      }
      if (failed) {
        kernel.release(cur);
        best = failed;
        continue;
      }
      // constructive verification
      const vol = kernel.getVolume(cur);
      const com = kernel.getCenterOfMass(cur);
      kernel.release(cur);
      const volOk = Math.abs(vol - targetVol) <= 1e-6 * Math.max(1, Math.abs(targetVol));
      const comOk =
        Math.abs(com.x - tcom.x) <= 1e-6 * Math.max(1, Math.abs(tcom.x)) &&
        Math.abs(com.y - tcom.y) <= 1e-6 * Math.max(1, Math.abs(tcom.y)) &&
        Math.abs(com.z - tcom.z) <= 1e-6 * Math.max(1, Math.abs(tcom.z));
      const widths = [...byWidth.values()].map((g) => `${g.w.toPrecision(6)}x${g.specs.length}`).join('+');
      if (volOk && comOk) {
        return { hit: true, reason: 'ok', details: `w=${widths} specs=${specs.length}/${matches.length} matched, unmatched=${unmatched}, surfs=${hist}` };
      }
      best = `${volOk ? 'com' : 'vol'}-mismatch (w=${widths}, specs=${specs.length}/${matches.length}, vol=${vol.toPrecision(10)} vs ${targetVol.toPrecision(10)})`;
    }
  }
  return { hit: false, reason: best, details: `surfs=${hist}` };
}

function linePointDist(p: V3, spec: LineSpec): number {
  const rel = sub(p, spec.p0);
  return len(sub(rel, mul(spec.u, dot(rel, spec.u))));
}

// ---- self-test: the known-answer chamfered-box fixture (top edges d=2) -----
if (process.argv.includes('--selftest')) {
  const text = readFileSync('test/fixtures/p2r3/solid-chamfered-box.brp', 'utf8');
  const shape = kernel.fromBREP(text);
  const solid = kernel.getShapeType(shape) === 'solid' ? shape : kernel.getSubShapes(shape, 'solid')[0]!;
  const r = tryChamferedPrism(solid);
  console.log(`selftest chamfered-box: ${r.hit ? 'HIT' : 'MISS'} — ${r.reason} | ${r.details}`);
  process.exit(r.hit ? 0 : 1);
}

// ---- target collection from the recon TSV ----------------------------------
const TSV = 'out/p2r3-notaprism-probe.tsv';
interface Target {
  fam: string;
  file: string;
  obj: string;
}
const targets: Target[] = [];
for (const line of readFileSync(TSV, 'utf8').split('\n')) {
  if (!line.trim()) continue;
  const cols = line.split('\t');
  const fam = cols[0]!;
  if (fam !== 'chamfered-prism' && fam !== 'prism-lookalike') continue;
  const file = cols[1]!;
  if (file.includes('Foot all stl import')) continue; // tessellation imports
  targets.push({ fam, file, obj: cols[2]! });
}
// dedupe (the probe TSV lists shapes, not files)
const seen = new Set<string>();
const uniq = targets.filter((t) => {
  const key = `${t.file}::${t.obj}`;
  if (seen.has(key)) return false;
  seen.add(key);
  return true;
});
console.log(`targets: ${uniq.length} (${uniq.filter((t) => t.fam === 'chamfered-prism').length} chamfered + ${uniq.filter((t) => t.fam === 'prism-lookalike').length} lookalike)`);

// ---- run -------------------------------------------------------------------
const rows: string[] = ['family\tfile\tobject\thit\treason\tdetails'];
let hits = 0;
const famHits = new Map<string, { hit: number; total: number }>();
const byFile = new Map<string, Uint8Array>();
for (const t of uniq) {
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
  const r = tryChamferedPrism(solids[0]!);
  if (DEBUG_OBJ && t.obj === DEBUG_OBJ) {
    // verbose dump for the debug target: every group plane
    const shape2 = kernel.fromBREP(strFromU8(zip[shapeFile]!));
    const s2 = kernel.getShapeType(shape2) === 'solid' ? [shape2] : kernel.getSubShapes(shape2, 'solid');
    const faces2 = kernel.getSubShapes(s2[0]!, 'face');
    console.log(`  --- ${t.obj} face planes (${faces2.length} faces, vol=${kernel.getVolume(s2[0]!).toPrecision(8)}):`);
    const seen2 = new Map<string, number>();
    for (const f of faces2) {
      const st = kernel.surfaceType(f);
      if (st !== 'plane') {
        console.log(`    ${st} area=${kernel.getSurfaceArea(f).toPrecision(4)}`);
        continue;
      }
      const n = faceNormal(f)!;
      const c = kernel.getSurfaceCenterOfMass(f);
      const key = `${n.x.toFixed(3)},${n.y.toFixed(3)},${n.z.toFixed(3)}|${dot(c, n).toFixed(3)}`;
      seen2.set(key, (seen2.get(key) ?? 0) + 1);
    }
    for (const [k, cnt] of seen2) console.log(`    plane n|k = ${k} x${cnt}`);
  }
  if (r.hit) hits++;
  const fh = famHits.get(t.fam) ?? { hit: 0, total: 0 };
  fh.total++;
  if (r.hit) fh.hit++;
  famHits.set(t.fam, fh);
  const leaf = t.file.replace('C:/my/F-cad/FreeCAD-library/', '');
  console.log(`${r.hit ? 'HIT ' : 'MISS'} [${t.fam}] ${leaf} :: ${t.obj} — ${r.reason} | ${r.details}`);
  rows.push(`${t.fam}\t${leaf}\t${t.obj}\t${r.hit ? 'hit' : 'miss'}\t${r.reason}\t${r.details}`);
}
writeFileSync('out/p2r3-tiere-probe.tsv', rows.join('\n'), 'utf8');
console.log(`\n=== Tier E hit rate: ${hits}/${uniq.length} ===`);
for (const [fam, { hit, total }] of famHits) console.log(`${fam}: ${hit}/${total}`);
