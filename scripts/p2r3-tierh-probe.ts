/**
 * P2-R3 Tier H (R3e) — prism + pocket-cut hit-rate probe (plan §3.5).
 *
 * Targets: the 19 `revolve-variant` recon members (the last unprobed blanket
 * family — the HJC_040 insert/plate class: base prism from the full-outline
 * cap + shelf-contour pocket cuts; TO18/TO39 can bodies and shelled Offset
 * bodies will honestly miss).
 *
 * `tryPocketPrism` mechanism (double-op scope: extrude + cut, runtime-expressible
 * via cad.sketchOnPlane/extrude + cad.cut):
 *  1. oriented plane groups; every anti-parallel cap pair tried, both
 *     orientations: u = unit base→opening, d = separation;
 *  2. base prism = extrude of the full-outline cap face (largest area first,
 *     then every other face of the group — vol(prism) ≥ target prefilter:
 *     pockets only remove material);
 *  3. pockets: interior plane faces parallel to the caps (0 < s < d strictly),
 *     grouped by level s and facing sign — the shelf face IS the pocket
 *     bottom: tool = extrude(shelf face, depth toward the cap it opens to,
 *     depth = d − s for upward-facing, s for downward-facing); sequential
 *     kernel.cut; shelf faces with holes extrude to hollow tools (islands) —
 *     the constructive vol/COM gate decides, never guessed;
 *  4. constructive verification: volume + center of mass vs the frozen solid
 *     at 1e-6 relative tolerance; miss ⇒ explicit gap, same as the runtime.
 *
 * Usage: npx tsx scripts/p2r3-tierh-probe.ts [--selftest | --debug]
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
  release(h: number): void;
}

const kernel = (await initOcctWasm()) as never as K;
const DEBUG = process.argv.includes('--debug');

const sub = (a: V3, b: V3): V3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const dot = (a: V3, b: V3): number => a.x * b.x + a.y * b.y + a.z * b.z;
const len = (a: V3): number => Math.sqrt(dot(a, a));
const mul = (a: V3, s: number): V3 => ({ x: a.x * s, y: a.y * s, z: a.z * s });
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

interface Pocket {
  /** shelf faces (pocket bottoms), all one level, one facing. */
  faces: number[];
  /** distance of the shelf plane from the base plane along u. */
  s: number;
  /** +1: opens toward the far cap (depth d − s); −1: opens toward the base cap (depth s). */
  toward: 1 | -1;
}

interface TierHResult {
  hit: boolean;
  reason: string;
  details: string;
}

function tryPocketPrism(solid: number): TierHResult {
  const targetVol = kernel.getVolume(solid);
  const tcom = kernel.getCenterOfMass(solid);
  const faces = kernel.getSubShapes(solid, 'face');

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

  const volOk = (v: number): boolean => Math.abs(v - targetVol) <= 1e-6 * Math.max(1, Math.abs(targetVol));
  const comOk = (com: V3): boolean =>
    Math.abs(com.x - tcom.x) <= 1e-6 * Math.max(1, Math.abs(tcom.x)) &&
    Math.abs(com.y - tcom.y) <= 1e-6 * Math.max(1, Math.abs(tcom.y)) &&
    Math.abs(com.z - tcom.z) <= 1e-6 * Math.max(1, Math.abs(tcom.z));

  let bestMiss = 'no-cap-pair';
  let bestDetails = `-`;

  for (const base of groups) {
    for (const far of groups) {
      if (far === base) continue;
      if (dot(base.n, far.n) > -1 + 1e-9) continue; // anti-parallel only
      // u = direction from the base plane toward the far plane
      const s = Math.sign(dot(sub(far.ref, base.ref), base.n)) || 1;
      const u = mul(base.n, s);
      const d = Math.abs(dot(sub(far.ref, base.ref), base.n));
      if (!(d > 1e-6)) continue; // far must sit off the base plane

      // interior pocket levels: plane faces strictly between the caps
      const pocketFaces: { f: number; s: number; toward: 1 | -1 }[] = [];
      let nonParallel = 0;
      for (const f of faces) {
        if (kernel.surfaceType(f) !== 'plane') {
          nonParallel++;
          continue;
        }
        if (base.faces.includes(f) || far.faces.includes(f)) continue;
        const nf = faceNormal(f)!;
        const c = kernel.getSurfaceCenterOfMass(f);
        const s = dot(sub(c, base.ref), u);
        if (Math.abs(s) < 1e-7 || Math.abs(s - d) < 1e-7) {
          nonParallel++; // side walls flush with the cap planes
          continue;
        }
        if (s <= 1e-7 || s >= d - 1e-7) {
          nonParallel++; // outside the slab — this orientation is not a base/far pair
          continue;
        }
        const par = Math.abs(dot(nf, u));
        if (par > 1 - 1e-9) pocketFaces.push({ f, s, toward: dot(nf, u) > 0 ? 1 : -1 });
        else nonParallel++;
      }

      // base prism candidates: full-outline face first (largest area)
      const cand = [...base.faces].sort((a, b) => kernel.getSurfaceArea(b) - kernel.getSurfaceArea(a));
      for (const baseFace of cand) {
        const prism = kernel.extrude(baseFace, u.x * d, u.y * d, u.z * d);
        const pVol = kernel.getVolume(prism);
        if (pVol < targetVol * (1 - 1e-9)) continue; // pockets only remove
        let cur = prism;
        let cutCount = 0;
        let failed = false;
        for (const pf of pocketFaces) {
          const depth = pf.toward > 0 ? d - pf.s : pf.s;
          const dirSign = pf.toward > 0 ? 1 : -1;
          const tool = kernel.extrude(pf.f, u.x * depth * dirSign, u.y * depth * dirSign, u.z * depth * dirSign);
          const next = kernel.cut(cur, tool);
          if (!Number.isFinite(next) || next <= 0) {
            failed = true;
            break;
          }
          cur = next;
          cutCount++;
        }
        if (failed) continue;
        const vol = kernel.getVolume(cur);
        const com = kernel.getCenterOfMass(cur);
        if (volOk(vol) && comOk(com)) {
          return {
            hit: true,
            reason: `pocket-prism`,
            details: `cuts=${cutCount}, nonParallel=${nonParallel}, vol=${vol.toPrecision(8)}`,
          };
        }
        if (Math.abs(vol - targetVol) < Math.abs(pVol - targetVol)) {
          // closer than the bare prism — remember the best miss
          bestMiss = `vol${volOk(vol) ? (comOk(com) ? '' : '-com') : ''}-mismatch`;
          bestDetails = `cuts=${cutCount}, vol=${vol.toPrecision(8)} vs ${targetVol.toPrecision(8)}, pockets=${pocketFaces.length}, nonParallel=${nonParallel}`;
        }
      }
    }
  }
  return { hit: false, reason: bestMiss, details: bestDetails };
}

// ---- self-test: the known-answer pocket fixture ---------------------------------
if (process.argv.includes('--selftest')) {
  const text = readFileSync('test/fixtures/p2r3/solid-pocket-box.brp', 'utf8');
  const shape = kernel.fromBREP(text);
  const solid = kernel.getShapeType(shape) === 'solid' ? shape : kernel.getSubShapes(shape, 'solid')[0]!;
  const r = tryPocketPrism(solid);
  console.log(`selftest pocket-box: ${r.hit ? 'HIT' : 'MISS'} — ${r.reason} | ${r.details}`);
  process.exit(r.hit ? 0 : 1);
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
  if (cols[0] !== 'revolve-variant') continue;
  const key = `${cols[1]}::${cols[2]}`;
  if (seen.has(key)) continue;
  seen.add(key);
  targets.push({ fam: 'revolve-variant', file: cols[1]!, obj: cols[2]! });
}
console.log(`targets: ${targets.length} revolve-variant`);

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
  const r = tryPocketPrism(solids[0]!);
  if (r.hit) hits++;
  const leaf = t.file.replace('C:\\my\\F-cad\\FreeCAD-library\\', '').replace('C:/my/F-cad/FreeCAD-library/', '');
  console.log(`${r.hit ? 'HIT ' : 'MISS'} ${leaf} :: ${t.obj} — ${r.reason} | ${r.details}`);
  rows.push(`${t.fam}\t${leaf}\t${t.obj}\t${r.hit ? 'hit' : 'miss'}\t${r.reason}\t${r.details}`);
}
writeFileSync('out/p2r3-tierh-probe.tsv', rows.join('\n'), 'utf8');
console.log(`\n=== Tier H hit rate: ${hits}/${targets.length} ===`);
