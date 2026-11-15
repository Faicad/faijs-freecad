/**
 * P2-R3 Tier I — prism + molding-draft hit-rate probe (plan §3.6).
 *
 * Targets: the 18 Tier E members (chamfered-prism + prism-lookalike — Tier E
 * constructively falsified the chamfer reading) — the molding-draft class:
 * DIP/TO packages whose prism sides carry a draft, optionally with a stepped
 * top (shelf cut).
 *
 * `tryDraftedPrism` mechanism (triple-op scope: extrude + draft + cut,
 * runtime-expressible via cad.sketchOnPlane/extrude + cad.draft + cad.cut):
 *  1. oriented plane groups; every anti-parallel cap pair tried, both
 *     orientations: u = unit base→far, d = separation;
 *  2. base prism = extrude of the base cap face (largest area first, then
 *     every other face of the group) with the prefilter
 *     vol(prism) ≥ vol(target)·(1−1e-6) — drafts and cuts only remove
 *     material from the wide-cap extrusion;
 *  3. draft candidates: the prism's PLANAR side faces (normal ⟂ u —
 *     cylindrical hole walls are skipped, assumed undrafted, v1 scope).
 *     Each one's neutral edge (the edge in the base plane) MIDPOINT is
 *     matched against the target's frozen plane groups (excluding the cap
 *     pair and any cap-parallel group): the midpoint lies ON the drafted
 *     plane (the draft hinge is the neutral edge — fixture-verified) and on
 *     no other side plane (adjacent hinges meet it only at the shared
 *     corner vertex, never at the midpoint). θ = acos(|n_prism·n_target|);
 *     θ < 0.05° ⇒ undrafted side, skipped;
 *  4. draft execution: the prism is translated so the base plane passes
 *     through the origin (the raw kernel draft hinge is
 *     face ∩ (origin plane ⟂ pull), pull = u — the sides are ⟂ to the caps,
 *     so the shift changes no side plane equation), each candidate face is
 *     drafted per call with its SIGNED angle and geometric handle
 *     re-derivation (handles are not stable across kernel queries; the L1
 *     multi-face fold passes stale handles — untrusted), then translated
 *     back to target coordinates. The signed angle is exact, no sign
 *     enumeration: the raw kernel's +φ tilts the face normal toward the
 *     pull u (pinned by the fixture selftest — all four drafted-box sides
 *     landed inward at +3°), and the face must land on the target plane g,
 *     so n(φ) = np·cosφ + u·sinφ = g.n ⇒ φ = atan2(g.n·u, g.n·np) per face
 *     (mixed in/out flares handled); |φ| > 30° is not a molding draft
 *     (chamfer/loft misreads — v1 scope), |φ| < 0.05° is vertical;
 *  5. shelf cuts (the Tier H pocket mechanism, applied AFTER the draft so
 *     pocket walls stay vertical): cap-parallel plane faces strictly
 *     between the caps (the pocket bottom / step face IS the cut profile):
 *     tool = extrude(shelf face, facing direction, depth = d−s toward far /
 *     s toward base), sequential kernel.cut;
 *  6. constructive verification: volume + center of mass vs the frozen
 *     solid at 1e-6 relative tolerance; miss ⇒ explicit gap, same as the
 *     runtime.
 *
 * Budgets (convert-time refusals, never guesses): faces ≤ 96, plane
 * groups ≤ 24, draft candidates ≤ 8, shelf levels ≤ 2.
 *
 * Usage: npx tsx scripts/p2r3-tieri-probe.ts [--selftest | --debug]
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
  cut(a: number, b: number): number;
  translate(shape: number, dx: number, dy: number, dz: number): number;
  draft(shape: number, face: number, angleRad: number, pull: V3): number;
  curveParameters(e: number): { first: number; last: number };
  curvePointAtParam(e: number, t: number): V3;
}

const kernel = (await initOcctWasm()) as never as K;
const DEBUG = process.argv.includes('--debug');

const sub = (a: V3, b: V3): V3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const dot = (a: V3, b: V3): number => a.x * b.x + a.y * b.y + a.z * b.z;
const len = (a: V3): number => Math.sqrt(dot(a, a));
const mul = (a: V3, s: number): V3 => ({ x: a.x * s, y: a.y * s, z: a.z * s });
const add = (a: V3, b: V3): V3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
const unit = (a: V3): V3 | undefined => {
  const l = len(a);
  return l > 1e-12 ? mul(a, 1 / l) : undefined;
};

function faceNormal(f: number): V3 | undefined {
  const uv = kernel.uvBounds(f);
  return unit(kernel.surfaceNormal(f, (uv.uMin + uv.uMax) / 2, (uv.vMin + uv.vMax) / 2));
}

interface PlaneGroup {
  n: V3;
  ref: V3;
  faces: number[];
}

interface DraftCand {
  /** prism side plane unit normal (outward). */
  n: V3;
  /** prism side plane offset: dot(x, n) = k. */
  k: number;
  /** SIGNED draft angle in radians: the raw kernel's +φ tilts the face
   * normal toward the pull u; φ lands the face exactly on its target plane. */
  phi: number;
}

interface ShelfFace {
  f: number;
  s: number;
  toward: 1 | -1;
  depth: number;
}

interface TierIResult {
  hit: boolean;
  reason: string;
  details: string;
}

function tryDraftedPrism(solid: number): TierIResult {
  const targetVol = kernel.getVolume(solid);
  const tcom = kernel.getCenterOfMass(solid);
  const faces = kernel.getSubShapes(solid, 'face');
  if (faces.length > 96) return { hit: false, reason: 'too-many-faces', details: `${faces.length}` };

  // oriented plane groups
  const groups: PlaneGroup[] = [];
  for (const f of faces) {
    if (kernel.surfaceType(f) !== 'plane') continue;
    const n = faceNormal(f);
    if (!n) return { hit: false, reason: 'degenerate-plane-normal', details: '-' };
    const c = kernel.getSurfaceCenterOfMass(f);
    const g = groups.find((g) => dot(g.n, n) > 1 - 1e-9 && Math.abs(dot(sub(c, g.ref), g.n)) < 1e-7);
    if (g) g.faces.push(f);
    else groups.push({ n, ref: c, faces: [f] });
  }
  if (groups.length === 0) return { hit: false, reason: 'no-plane', details: '-' };
  if (groups.length > 24) return { hit: false, reason: 'too-many-planes', details: `${groups.length}` };

  const groupArea = (g: PlaneGroup): number => g.faces.reduce((a, f) => a + kernel.getSurfaceArea(f), 0);

  const volOk = (v: number): boolean => Math.abs(v - targetVol) <= 1e-6 * Math.max(1, Math.abs(targetVol));
  const comOk = (com: V3): boolean =>
    Math.abs(com.x - tcom.x) <= 1e-6 * Math.max(1, Math.abs(tcom.x)) &&
    Math.abs(com.y - tcom.y) <= 1e-6 * Math.max(1, Math.abs(tcom.y)) &&
    Math.abs(com.z - tcom.z) <= 1e-6 * Math.max(1, Math.abs(tcom.z));

  let bestMiss = 'no-cap-pair';
  let bestDetails = '-';
  let bestDist = Infinity;
  let pairCount = 0;
  let prefilterPassed = 0;
  let bestRatio = 0; // best pVol/targetVol seen (prefilter diagnostics)

  for (const base of groups) {
    for (const far of groups) {
      if (far === base) continue;
      if (dot(base.n, far.n) > -1 + 1e-9) continue; // anti-parallel only
      const sgn = Math.sign(dot(sub(far.ref, base.ref), base.n)) || 1;
      const u = mul(base.n, sgn);
      const d = Math.abs(dot(sub(far.ref, base.ref), base.n));
      if (!(d > 1e-6)) continue;
      const k0 = dot(base.ref, u); // base plane offset along u (signed)
      pairCount++;

      // shelf faces: cap-parallel planes strictly between the caps
      const shelfFaces: ShelfFace[] = [];
      const levels = new Set<string>();
      let tooManyShelves = false;
      for (const f of faces) {
        if (kernel.surfaceType(f) !== 'plane') continue;
        if (base.faces.includes(f) || far.faces.includes(f)) continue;
        const nf = faceNormal(f)!;
        const c = kernel.getSurfaceCenterOfMass(f);
        const s = dot(sub(c, base.ref), u);
        if (s <= 1e-7 || s >= d - 1e-7) continue; // not strictly interior
        if (Math.abs(dot(nf, u)) > 1 - 1e-9) {
          const key = s.toPrecision(9);
          levels.add(key);
          if (levels.size > 2) {
            tooManyShelves = true;
            break;
          }
          const toward = dot(nf, u) > 0 ? 1 : -1;
          shelfFaces.push({ f, s, toward, depth: toward > 0 ? d - s : s });
        }
      }
      if (tooManyShelves) {
        if (bestDist === Infinity) {
          bestMiss = 'too-many-shelves';
          bestDetails = `levels>2 at pair d=${d.toPrecision(6)}`;
        }
        continue;
      }
      shelfFaces.sort((a, b) => a.s - b.s);
      // pre-build the shelf tools (target faces — independent of the prism)
      const shelfTools = shelfFaces.map((sf) =>
        kernel.extrude(sf.f, u.x * sf.depth * sf.toward, u.y * sf.depth * sf.toward, u.z * sf.depth * sf.toward),
      );

      // base prism candidates: full-outline face first (largest area)
      const cand = [...base.faces].sort((a, b) => kernel.getSurfaceArea(b) - kernel.getSurfaceArea(a));
      for (const baseFace of cand) {
        const prism = kernel.extrude(baseFace, u.x * d, u.y * d, u.z * d);
        const pVol = kernel.getVolume(prism);
        if (DEBUG) {
          console.log(
            `    [pair d=${d.toPrecision(5)} u=(${u.x.toFixed(2)},${u.y.toFixed(2)},${u.z.toFixed(2)})] baseFace area=${kernel
              .getSurfaceArea(baseFace)
              .toPrecision(6)} pVol/target=${(pVol / targetVol).toPrecision(6)} shelves=${shelfFaces.length}`,
          );
        }
        if (pVol < targetVol * (1 - 1e-6)) {
          // prefilter: drafts/cuts only remove from the wide-cap extrusion
          if (pVol / targetVol > bestRatio) bestRatio = pVol / targetVol;
          continue;
        }
        prefilterPassed++;
        // translate so the base plane passes through the origin (raw draft hinge)
        const tPrism = kernel.translate(prism, -u.x * k0, -u.y * k0, -u.z * k0);

        // draft candidates: planar side faces of the translated prism
        const cands: DraftCand[] = [];
        let deriveFailed = false;
        for (const f of kernel.getSubShapes(tPrism, 'face')) {
          if (kernel.surfaceType(f) !== 'plane') continue;
          const np = faceNormal(f);
          if (!np) {
            deriveFailed = true;
            break;
          }
          if (Math.abs(dot(np, u)) > 1e-9) continue; // cap faces
          // neutral edge: both endpoints in the base plane (dot(x,u)=0 here)
          let m: V3 | undefined;
          for (const e of kernel.getSubShapes(f, 'edge')) {
            const { first, last } = kernel.curveParameters(e);
            const a = kernel.curvePointAtParam(e, first);
            const b = kernel.curvePointAtParam(e, last);
            if (Math.abs(dot(a, u)) < 1e-6 && Math.abs(dot(b, u)) < 1e-6) {
              m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2 };
              break;
            }
          }
          if (!m) continue; // no base-plane edge — not a side face
          // match a target plane group (in target coords: m + k0·u), excluding
          // the cap pair and any cap-parallel group (a drafted side is never
          // cap-parallel); ties resolved by total group area (deterministic)
          const mt = add(m, mul(u, k0));
          const matches = groups
            .filter(
              (g) =>
                g !== base &&
                g !== far &&
                Math.abs(dot(g.n, u)) < 1 - 1e-9 &&
                Math.abs(dot(sub(mt, g.ref), g.n)) < 1e-6,
            )
            .sort((a, b) => groupArea(b) - groupArea(a));
          if (matches.length === 0) continue; // undrafted or non-planar target side
          const g = matches[0]!;
          // signed per-face angle: n(φ) = np·cosφ + u·sinφ = g.n (the raw
          // +φ tilts the normal toward the pull u — fixture-pinned)
          const phi = Math.atan2(dot(g.n, u), dot(g.n, np));
          if (Math.abs(phi) < (0.05 * Math.PI) / 180) continue; // vertical side
          if (Math.abs(phi) > (30 * Math.PI) / 180) continue; // not a molding draft (v1 scope)
          cands.push({ n: np, k: dot(kernel.getSurfaceCenterOfMass(f), np), phi });
        }
        if (deriveFailed) continue;
        if (cands.length > 8) {
          if (bestDist === Infinity) {
            bestMiss = 'too-many-draft-cands';
            bestDetails = `${cands.length} at pair d=${d.toPrecision(6)}`;
          }
          continue;
        }
        if (DEBUG) {
          const phis = cands.map((c) => `${((c.phi * 180) / Math.PI).toPrecision(4)}°`).join(',');
          console.log(
            `      → passed prefilter; cands=${cands.length} [${phis}]`,
          );
        }

        {
          let cur = tPrism;
          let failed: string | undefined;
          for (const spec of cands) {
            // re-derive the face handle on the CURRENT shape geometrically
            const h = kernel
              .getSubShapes(cur, 'face')
              .find((f) => {
                if (kernel.surfaceType(f) !== 'plane') return false;
                const nf = faceNormal(f);
                if (!nf || dot(nf, spec.n) < 1 - 1e-9) return false;
                return Math.abs(dot(kernel.getSurfaceCenterOfMass(f), spec.n) - spec.k) < 1e-6;
              });
            if (h === undefined) {
              failed = 'draft-face-deriv-failed';
              break;
            }
            let next: number;
            try {
              next = kernel.draft(cur, h, spec.phi, u);
            } catch {
              failed = 'draft-failed';
              break;
            }
            if (!next || kernel.getShapeType(next) !== 'solid') {
              failed = 'draft-failed';
              break;
            }
            cur = next;
          }
          if (failed) {
            if (bestDist === Infinity) {
              bestMiss = failed;
              bestDetails = `cands=${cands.length}`;
            }
            continue;
          }
          // translate back to target coordinates
          cur = kernel.translate(cur, u.x * k0, u.y * k0, u.z * k0);
          let cutCount = 0;
          for (const tool of shelfTools) {
            const next = kernel.cut(cur, tool);
            if (!Number.isFinite(next) || next <= 0) {
              failed = 'cut-failed';
              break;
            }
            cur = next;
            cutCount++;
          }
          if (failed) continue;
          const vol = kernel.getVolume(cur);
          const com = kernel.getCenterOfMass(cur);
          if (DEBUG) console.log(`      → vol=${vol.toPrecision(10)} (target ${targetVol.toPrecision(10)})`);
          if (volOk(vol) && comOk(com)) {
            return {
              hit: true,
              reason: 'drafted-prism',
              details: `cands=${cands.length}, cuts=${cutCount}, vol=${vol.toPrecision(8)}`,
            };
          }
          const dist = Math.abs(vol - targetVol);
          if (dist < bestDist) {
            bestDist = dist;
            bestMiss = volOk(vol) ? 'com-mismatch' : 'vol-mismatch';
            bestDetails = `cands=${cands.length}, cuts=${cutCount}, vol=${vol.toPrecision(8)} vs ${targetVol.toPrecision(8)}`;
          }
        }
      }
    }
  }
  if (pairCount === 0) return { hit: false, reason: 'no-cap-pair', details: bestDetails };
  if (prefilterPassed === 0) {
    return { hit: false, reason: 'prism-too-small', details: `pairs=${pairCount}, best pVol/target=${bestRatio.toPrecision(6)}` };
  }
  return { hit: false, reason: bestMiss, details: bestDetails };
}

// ---- self-test: the known-answer drafted fixtures -------------------------------
if (process.argv.includes('--selftest')) {
  let ok = true;
  for (const name of ['solid-drafted-box.brp', 'solid-drafted-pocket-box.brp']) {
    const text = readFileSync(`test/fixtures/p2r3/${name}`, 'utf8');
    const shape = kernel.fromBREP(text);
    const solid = kernel.getShapeType(shape) === 'solid' ? shape : kernel.getSubShapes(shape, 'solid')[0]!;
    const r = tryDraftedPrism(solid);
    console.log(`selftest ${name}: ${r.hit ? 'HIT' : 'MISS'} — ${r.reason} | ${r.details}`);
    if (!r.hit) ok = false;
  }
  process.exit(ok ? 0 : 1);
}

// ---- target collection: the 18 Tier E members -----------------------------------
const TSV = 'out/p2r3-tiere-probe.tsv';
const ONLY = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] ?? '' : '';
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
  if (cols[0] === 'family') continue;
  const key = `${cols[1]}::${cols[2]}`;
  if (seen.has(key)) continue;
  seen.add(key);
  targets.push({ fam: cols[0]!, file: cols[1]!, obj: cols[2]! });
}
const selected = ONLY ? targets.filter((t) => t.obj.includes(ONLY) || t.file.includes(ONLY)) : targets;
console.log(`targets: ${selected.length} Tier E members${ONLY ? ` (filtered by '${ONLY}')` : ''}`);

// ---- run -------------------------------------------------------------------------
const rows: string[] = ['family\tfile\tobject\thit\treason\tdetails'];
let hits = 0;
const famHits = new Map<string, { hit: number; total: number }>();
const byFile = new Map<string, Uint8Array>();
for (const t of selected) {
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
  const r = tryDraftedPrism(solids[0]!);
  if (r.hit) hits++;
  const fh = famHits.get(t.fam) ?? { hit: 0, total: 0 };
  fh.total++;
  if (r.hit) fh.hit++;
  famHits.set(t.fam, fh);
  const leaf = t.file
    .replace('C:\\my\\F-cad\\FreeCAD-library\\', '')
    .replace('C:/my/F-cad/FreeCAD-library/', '');
  console.log(`${r.hit ? 'HIT ' : 'MISS'} [${t.fam}] ${leaf} :: ${t.obj} — ${r.reason} | ${r.details}`);
  rows.push(`${t.fam}\t${leaf}\t${t.obj}\t${r.hit ? 'hit' : 'miss'}\t${r.reason}\t${r.details}`);
}
writeFileSync('out/p2r3-tieri-probe.tsv', rows.join('\n'), 'utf8');
console.log(`\n=== Tier I hit rate: ${hits}/${targets.length} ===`);
for (const [fam, { hit, total }] of famHits) console.log(`${fam}: ${hit}/${total}`);
