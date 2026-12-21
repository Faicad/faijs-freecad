/**
 * P2-R4 T-D recon2 — section-based structural dump of PT-10LH01
 * Fillet001001: horizontal sections at key z levels + vertical axis-plane
 * sections at several azimuths, to nail the exact 3D structure (revolve
 * core, 4 bottom tabs, top rim notch, boss, pin holes, fillets).
 */
import { readFileSync } from 'node:fs';
import { unzipSync, strFromU8 } from 'fflate';
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';
import { parseDocumentXml } from '../src/document.js';
import { isOk } from '@faicad/faijs/api/result';

interface V3 { x: number; y: number; z: number }
interface K {
  fromBREP(t: string): number;
  getSubShapes(h: number, t: string): number[];
  curveType(e: number): string;
  curveParameters(e: number): { first: number; last: number };
  curvePointAtParam(e: number, t: number): V3;
  sectionPlane(shape: number, origin: V3, normal: V3): number;
  getVolume(h: number): number;
  release(h: number): void;
}
const kernel = (await initOcctWasm()) as never as K;

const sub = (a: V3, b: V3): V3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const dot = (a: V3, b: V3): number => a.x * b.x + a.y * b.y + a.z * b.z;
const len = (a: V3): number => Math.sqrt(dot(a, a));
const mul = (a: V3, s: number): V3 => ({ x: a.x * s, y: a.y * s, z: a.z * s });
const p = (n: number, d = 3) => n.toPrecision(d);
const V = (q: V3) => `(${p(q.x)},${p(q.y)},${p(q.z)})`;

interface Seg {
  kind: string;
  a: V3;
  b: V3;
  mid?: V3;
}

function sectionSegs(solid: number, origin: V3, normal: V3): Seg[] {
  const sec = kernel.sectionPlane(solid, origin, normal);
  const out: Seg[] = [];
  for (const h of kernel.getSubShapes(sec, 'edge')) {
    const kind = kernel.curveType(h);
    const { first, last } = kernel.curveParameters(h);
    out.push({
      kind,
      a: kernel.curvePointAtParam(h, first),
      b: kernel.curvePointAtParam(h, last),
      mid: kernel.curvePointAtParam(h, (first + last) / 2),
    });
  }
  kernel.release(sec);
  return out;
}

/** chain segments into loops by endpoint matching, print each loop */
function printLoops(segs: Seg[], proj: (q: V3) => [number, number], label: string) {
  const tol2 = 1e-8;
  const near = (a: V3, b: V3) => dot(sub(a, b), sub(a, b)) < tol2;
  const remaining = [...segs];
  const loops: Seg[][] = [];
  while (remaining.length > 0) {
    const loop: Seg[] = [remaining.pop()!];
    for (;;) {
      const tail = loop[loop.length - 1]!.b;
      const idx = remaining.findIndex((s) => near(s.a, tail) || near(s.b, tail));
      if (idx < 0) break;
      const s = remaining.splice(idx, 1)[0]!;
      loop.push(near(s.a, tail) ? s : { ...s, a: s.b, b: s.a, mid: s.mid });
    }
    const head = loop[0]!.a;
    const tail = loop[loop.length - 1]!.b;
    loops.push(loop);
    void head;
    void tail;
  }
  console.log(`  -- ${label}: segs=${segs.length} loops=${loops.length}`);
  for (let i = 0; i < loops.length; i++) {
    const lp = loops[i]!;
    const kinds: Record<string, number> = {};
    for (const s of lp) kinds[s.kind] = (kinds[s.kind] ?? 0) + 1;
    console.log(`     loop[${i}] ${Object.entries(kinds).map(([k, n]) => `${k}x${n}`).join(' ')} closed=${near(lp[0]!.a, lp[lp.length - 1]!.b)}`);
    for (const s of lp.slice(0, 40)) {
      const [ax, ay] = proj(s.a);
      const [bx, by] = proj(s.b);
      const extra = s.kind !== 'line' && s.mid ? ` mid=${proj(s.mid).map((n) => p(n)).join(',')}` : '';
      console.log(`       ${s.kind.padEnd(7)} (${p(ax)},${p(ay)}) -> (${p(bx)},${p(by)})${extra}`);
    }
    if (lp.length > 40) console.log(`       ... ${lp.length - 40} more`);
  }
}

const FILE = 'C:/my/F-cad/FreeCAD-library/Electronics Parts/Potentiometer/Piher/PT-10LH01/Assembly.FCStd';
const zip = unzipSync(new Uint8Array(readFileSync(FILE)));
const parsed = await parseDocumentXml(strFromU8(zip['Document.xml']!));
if (!isOk(parsed)) throw new Error('parse failed');
const obj = parsed.value.objects.find((o) => o.name === 'Fillet001001');
const shapeFile = obj?.properties.get('Shape')?.children[0]?.attributes['file'];
if (!obj || !shapeFile || !zip[shapeFile]) throw new Error('shape missing');
const shape = kernel.fromBREP(strFromU8(zip[shapeFile]!));
const solid = kernel.getSubShapes(shape, 'solid')[0]!;
console.log(`vol=${p(kernel.getVolume(solid), 10)}`);

// ---- horizontal sections ------------------------------------------------------
const Z_LEVELS = [0.05, 0.15, 0.4, 0.6, 1.0, 2.0, 3.0, 3.9, 4.1, 4.25, 4.5, 4.7];
for (const z of Z_LEVELS) {
  const segs = sectionSegs(solid, { x: 0, y: 0, z }, { x: 0, y: 0, z: 1 });
  console.log(`\n== z=${z}`);
  printLoops(segs, (q) => [q.x, q.y], `z=${z}`);
}

// ---- vertical axis-plane sections ----------------------------------------------
const AZIMUTHS = [0, 16.4, 45, 90, 135];
for (const deg of AZIMUTHS) {
  const a = (deg * Math.PI) / 180;
  const dir: V3 = { x: Math.cos(a), y: Math.sin(a), z: 0 };
  const nrm: V3 = { x: -Math.sin(a), y: Math.cos(a), z: 0 };
  const segs = sectionSegs(solid, { x: 0, y: 0, z: 0 }, nrm);
  console.log(`\n== azimuth=${deg}deg (plane through z-axis, in-plane dir=(${p(dir.x)},${p(dir.y)},0))`);
  printLoops(
    segs.map((s) => ({ ...s, a: s.a, b: s.b, mid: s.mid })),
    (q) => [dot(q, dir), q.z],
    `az=${deg}`,
  );
  void dir;
}
