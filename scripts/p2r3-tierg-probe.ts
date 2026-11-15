/**
 * P2-R3 Tier G (R3d) — two-section ruled-loft hit-rate probe (plan §3.4).
 *
 * Primary targets: the 15 `tapered-loft` recon members (parallel cap pairs of
 * unequal area, planar/ruled sides — pallet blocks, cabinet, battery cover),
 * read straight from `out/p2r3-notaprism-probe.tsv`.
 * Secondary targets: the 7 drafted-molding members falsified out of Tier E
 * (§3.2) — a uniformly drafted pad IS a ruled loft of its two contours, so a
 * single-level drafted member can hit here; stepped tops / sloped tops
 * (TO220-style back slope) will honestly miss (multi-op, out of Tier G scope).
 *
 * `tryRuledLoft` (probe v1):
 *  1. oriented plane groups; every anti-parallel cap pair tried, both ends;
 *  2. both caps assembled into ONE face each (fuse + unify when fragmented);
 *  3. each cap face must carry exactly ONE wire — holes are out of scope v1
 *     (explicit `cap-wires` reason, never guessed);
 *  4. `kernel.loft([wireA, wireB], true)` (ruled) — the occt adapter takes
 *     WIRES only (a face handle risks a wasm hard abort, see
 *     occt-primitives.js loft contract);
 *  5. constructive verification: volume + center of mass vs the frozen solid
 *     at 1e-6 relative tolerance. A miss is reported with its reason — the
 *     runtime pipeline would refuse exactly the same way (explicit gap).
 *
 * Usage: npx tsx scripts/p2r3-tierg-probe.ts [--selftest | --debug]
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
  getCenterOfMass(h: number): V3;
  getVolume(h: number): number;
  fuseAll(shapes: number[]): number;
  unifySameDomain(h: number): number;
  loft(sections: number[], ruled: boolean): number;
  release(h: number): void;
}

const kernel = (await initOcctWasm()) as never as K;
const DEBUG = process.argv.includes('--debug');

// ---- vector helpers ---------------------------------------------------------
const sub = (a: V3, b: V3): V3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const dot = (a: V3, b: V3): number => a.x * b.x + a.y * b.y + a.z * b.z;
const len = (a: V3): number => Math.sqrt(dot(a, a));
const mul = (a: V3, s: number): V3 => ({ x: a.x * s, y: a.y * s, z: a.z * s });
const unit = (a: V3): V3 | undefined => {
  const l = len(a);
  return l < 1e-12 ? undefined : mul(a, 1 / l);
};

interface PlaneGroup {
  n: V3;
  ref: V3;
  faces: number[];
}

function faceNormal(f: number): V3 | undefined {
  const uv = kernel.uvBounds(f);
  return unit(kernel.surfaceNormal(f, (uv.uMin + uv.uMax) / 2, (uv.vMin + uv.vMax) / 2));
}

interface LoftResult {
  hit: boolean;
  reason: string;
  details: string;
}

/** every anti-parallel cap pair → single-wire ruled loft → vol/COM check */
function tryRuledLoft(solid: number): LoftResult {
  const targetVol = kernel.getVolume(solid);
  const tcom = kernel.getCenterOfMass(solid);
  const faces = kernel.getSubShapes(solid, 'face');
  const groups: PlaneGroup[] = [];
  const surfHist = new Map<string, number>();
  for (const f of faces) {
    const t = kernel.surfaceType(f);
    surfHist.set(t, (surfHist.get(t) ?? 0) + 1);
    if (t !== 'plane') continue;
    const c = kernel.getSurfaceCenterOfMass(f);
    const n = faceNormal(f);
    if (!n) continue;
    const g = groups.find((g) => dot(g.n, n) > 1 - 1e-9 && Math.abs(dot(sub(c, g.ref), g.n)) < 1e-7);
    if (g) g.faces.push(f);
    else groups.push({ n, ref: c, faces: [f] });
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
  let best = 'no-cap-pair';
  for (let i = 0; i < groups.length; i++) {
    for (let j = 0; j < groups.length; j++) {
      if (i === j) continue;
      const capA = groups[i]!;
      const capB = groups[j]!;
      // anti-parallel pair, positive separation (measured through the ref
      // points — k offsets live in opposite-signed normal frames)
      if (dot(capA.n, capB.n) > -0.999999) continue;
      const d = Math.abs(dot(sub(capB.ref, capA.ref), capA.n));
      if (!Number.isFinite(d) || d <= 1e-6) continue;
      const faceA = assembleCap(capA);
      if (!faceA) continue;
      const faceB = assembleCap(capB);
      if (!faceB) {
        if (faceA.owned) kernel.release(faceA.owned);
        best = 'cap-fragmented';
        continue;
      }
      // single-wire caps only — holes are out of scope v1 (explicit, never guessed)
      const wiresA = kernel.getSubShapes(faceA.face, 'wire');
      const wiresB = kernel.getSubShapes(faceB.face, 'wire');
      if (wiresA.length !== 1 || wiresB.length !== 1) {
        if (DEBUG) console.log(`    [pair ${i}-${j}] d=${d.toPrecision(6)} wires A=${wiresA.length} B=${wiresB.length} → out of scope`);
        best = `cap-wires A=${wiresA.length}/B=${wiresB.length}`;
        if (faceA.owned) kernel.release(faceA.owned);
        if (faceB.owned) kernel.release(faceB.owned);
        continue;
      }
      // ruled loft of the two section wires (adapter takes wires ONLY)
      let lofted: number | undefined;
      try {
        lofted = kernel.loft([wiresA[0]!, wiresB[0]!], true);
      } catch {
        lofted = undefined;
      }
      if (!lofted || kernel.getShapeType(lofted) !== 'solid') {
        if (lofted) kernel.release(lofted);
        best = 'loft-failed';
        if (faceA.owned) kernel.release(faceA.owned);
        if (faceB.owned) kernel.release(faceB.owned);
        continue;
      }
      const vol = kernel.getVolume(lofted);
      const com = kernel.getCenterOfMass(lofted);
      kernel.release(lofted);
      const volOk = Math.abs(vol - targetVol) <= 1e-6 * Math.max(1, Math.abs(targetVol));
      const comOk =
        Math.abs(com.x - tcom.x) <= 1e-6 * Math.max(1, Math.abs(tcom.x)) &&
        Math.abs(com.y - tcom.y) <= 1e-6 * Math.max(1, Math.abs(tcom.y)) &&
        Math.abs(com.z - tcom.z) <= 1e-6 * Math.max(1, Math.abs(tcom.z));
      if (volOk && comOk) {
        if (faceA.owned) kernel.release(faceA.owned);
        if (faceB.owned) kernel.release(faceB.owned);
        return { hit: true, reason: 'ok', details: `d=${d.toPrecision(6)}, surfs=${hist}` };
      }
      best = `${volOk ? 'com' : 'vol'}-mismatch (vol=${vol.toPrecision(10)} vs ${targetVol.toPrecision(10)}, d=${d.toPrecision(6)})`;
      if (DEBUG) console.log(`    [pair ${i}-${j}] d=${d.toPrecision(6)} ${best}`);
      if (faceA.owned) kernel.release(faceA.owned);
      if (faceB.owned) kernel.release(faceB.owned);
    }
  }
  return { hit: false, reason: best, details: `surfs=${hist}` };
}

// ---- self-test: the known-answer ruled-loft fixture (rect 10×10 → rect 6×6)
if (process.argv.includes('--selftest')) {
  const text = readFileSync('test/fixtures/p2r3/solid-spline-surface.brp', 'utf8');
  const shape = kernel.fromBREP(text);
  const solid = kernel.getShapeType(shape) === 'solid' ? shape : kernel.getSubShapes(shape, 'solid')[0]!;
  const r = tryRuledLoft(solid);
  console.log(`selftest ruled-loft fixture: ${r.hit ? 'HIT' : 'MISS'} — ${r.reason} | ${r.details}`);
  process.exit(r.hit ? 0 : 1);
}

// ---- target collection --------------------------------------------------------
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
  if (cols[0] !== 'tapered-loft') continue;
  const key = `${cols[1]}::${cols[2]}`;
  if (seen.has(key)) continue;
  seen.add(key);
  targets.push({ fam: 'tapered-loft', file: cols[1]!, obj: cols[2]! });
}
// secondary: the 7 drafted-molding members from the Tier E falsification (§3.2)
const SECONDARY: { file: string; obj: string }[] = [
  { file: 'C:/my/F-cad/FreeCAD-library/Electronics Parts/Semiconductors/TO220_Std.FCStd', obj: 'Chamfer001' },
  { file: 'C:/my/F-cad/FreeCAD-library/Electronics Parts/Semiconductors/TO220_curved.FCStd', obj: 'Cut002002' },
  { file: 'C:/my/F-cad/FreeCAD-library/Electronics Parts/Microcontroller/IntCirc-DIL/DIP14.FCStd', obj: 'Pocket001' },
  { file: 'C:/my/F-cad/FreeCAD-library/Electronics Parts/Microcontroller/IntCirc-DIL/DIP16.FCStd', obj: 'Pocket001' },
  { file: 'C:/my/F-cad/FreeCAD-library/Electronics Parts/Displays/Display 7 segmentos/Archivos/Display 7 segmentos.FCStd', obj: 'Cut001001' },
  { file: 'C:/my/F-cad/FreeCAD-library/Electronics Parts/Displays/Display 7 segmentos/Archivos/Display 7 segmentos.FCStd', obj: 'Cut001003_solid' },
  { file: 'C:/my/F-cad/FreeCAD-library/Electronics Parts/Switch/Mini toggle switch 1P2T/interruptor conmuntador 1P2T PCB .FCStd', obj: 'Chamfer001' },
];
for (const s of SECONDARY) targets.push({ fam: 'drafted-secondary', ...s });
console.log(`targets: ${targets.length} (${targets.filter((t) => t.fam === 'tapered-loft').length} tapered-loft + ${targets.filter((t) => t.fam === 'drafted-secondary').length} drafted)`);

// ---- run ----------------------------------------------------------------------
const rows: string[] = ['family\tfile\tobject\thit\treason\tdetails'];
let hits = 0;
const famStats = new Map<string, { hit: number; total: number }>();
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
  const r = tryRuledLoft(solids[0]!);
  if (r.hit) hits++;
  const fh = famStats.get(t.fam) ?? { hit: 0, total: 0 };
  fh.total++;
  if (r.hit) fh.hit++;
  famStats.set(t.fam, fh);
  const leaf = t.file.replace('C:\\my\\F-cad\\FreeCAD-library\\', '').replace('C:/my/F-cad/FreeCAD-library/', '');
  console.log(`${r.hit ? 'HIT ' : 'MISS'} [${t.fam}] ${leaf} :: ${t.obj} — ${r.reason} | ${r.details}`);
  rows.push(`${t.fam}\t${leaf}\t${t.obj}\t${r.hit ? 'hit' : 'miss'}\t${r.reason}\t${r.details}`);
}
writeFileSync('out/p2r3-tierg-probe.tsv', rows.join('\n'), 'utf8');
console.log(`\n=== Tier G hit rate: ${hits}/${targets.length} ===`);
for (const [fam, { hit, total }] of famStats) console.log(`${fam}: ${hit}/${total}`);
