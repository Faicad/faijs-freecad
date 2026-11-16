/**
 * P2-R4 T-C G2 — the emit-rehearsal gate (plan §3.2, 2026-11-16).
 *
 * G1 (p2r4c-probe.ts) proved the turned-nut mechanism on the raw kernel
 * (selftest 6/6 incl. 2 constructive MISS discriminators, real 8/8 HIT).
 * This is the second gate: the same construction translated into a REAL
 * runtime `cad.*` chain, executed by CadRuntime as emitted-style source:
 *
 *   sketchOnPlane(prism cross-section @ t_min) → extrude(full span)
 *   sketchOnPlane(axis profile @ com)          → revolve(2π)
 *   intersect(prism, ring)
 *
 * with a constructive vol+COM 1e-6 gate against the fit's own target — the
 * same gate G1 passed, now through the emit layer. No selectors in this
 * family, so there is no exact-set proof (unlike T-A's R4-3); the gates are
 * chain-executes + vol + COM.
 *
 * Frames (G1 contract, both verified against the runtime's
 * yAxis = normal × xAxis convention):
 *   prism   : origin = com + u·tMin, normal = u,      xAxis = d̂
 *             (contour frame (d̂, u×d̂) — exactly the probe's to2D)
 *   profile : origin = com,           normal = u×d̂,   xAxis = u
 *             (contour frame (u, d̂) — the probe's project(); the revolve
 *              axis is the sketch's own x-axis, profile at y≥r0>0 — the
 *              proven-safe Part::Revolution form, G6-2c cannot occur)
 *
 * Members: ALL 11 fits dumped by p2r4c-probe.ts (3 selftest + 8 real);
 * plan acceptance rides on the representatives turned-hex-nut-45,
 * TO3 Nut002001 and Respirador Part__Feature013. Each member's emitted
 * source is written to out/p2r4c-g2-<tag>.fai.js for review.
 * Exit 0 iff every member passes all gates.
 *
 * Usage:
 *   node node_modules/tsx/dist/cli.mjs scripts/p2r4c-g2-emit.ts
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createRuntime } from '@faicad/faijs/cad-runtime/runtime';
import type { HostPorts } from '@faicad/faijs/cad-runtime/ports';
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';
import { setSketchSolverInitFn } from '@faicad/faijs/sketch';
import { createNodePlanegcsSolver } from '@faicad/faijs/sketch/node';

setSketchSolverInitFn(createNodePlanegcsSolver);

// ---- fit model (out/p2r4c-fits.jsonl — one JSON per line) -------------------------

type FitVec = [number, number, number];

interface FitSegment {
  kind: 'line' | 'arc';
  // line
  x1?: number;
  y1?: number;
  x2?: number;
  y2?: number;
  // arc
  cx?: number;
  cy?: number;
  radius?: number;
  startAngle?: number;
  endAngle?: number;
  ccw?: boolean;
}

interface FitContour {
  segments: FitSegment[];
  closed?: boolean;
}

interface Fit {
  tag: string;
  axis: FitVec;
  at: FitVec;
  tMin: number;
  tMax: number;
  corner: FitVec;
  targetVol: number;
  prismContours: FitContour[];
  profileContour: FitContour;
}

function readFits(path: string): Fit[] {
  const fits: Fit[] = [];
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const t = line.trim();
    if (t.length === 0) continue;
    fits.push(JSON.parse(t) as Fit);
  }
  if (fits.length === 0) throw new Error(`no fits in ${path}`);
  return fits;
}

// ---- vector helpers ---------------------------------------------------------------

const add3 = (a: FitVec, b: FitVec): FitVec => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul3 = (a: FitVec, s: number): FitVec => [a[0] * s, a[1] * s, a[2] * s];
const cross3 = (a: FitVec, b: FitVec): FitVec => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

/**
 * Emitted-number formatting (the T-A G2 convention): snap sub-1e-10 noise to
 * exact 0, round to 12 significant digits (geometric deviation ~1e-12, three
 * orders below the 1e-6 gate), print via JSON.stringify for plain decimal
 * round-tripping.
 */
function num(v: number): string {
  const s = Math.abs(v) < 1e-10 ? 0 : Number(v.toPrecision(12));
  return JSON.stringify(s);
}

/** Arc angles travel in radians on the script face — `n * RADIAN`
 * (declareContourRadianDimensions convention; 0 needs no wrap). */
function ang(v: number): string {
  return v === 0 ? '0' : `${num(v)} * RADIAN`;
}

const v3 = (v: FitVec): string => `${num(v[0])}, ${num(v[1])}, ${num(v[2])}`;

// ---- chain emission ----------------------------------------------------------------

function segSource(seg: FitSegment): string {
  if (seg.kind === 'line') {
    return `{ kind: 'line', x1: ${num(seg.x1!)}, y1: ${num(seg.y1!)}, x2: ${num(seg.x2!)}, y2: ${num(seg.y2!)} }`;
  }
  return (
    `{ kind: 'arc', cx: ${num(seg.cx!)}, cy: ${num(seg.cy!)}, radius: ${num(seg.radius!)}, ` +
    `startAngle: ${ang(seg.startAngle!)}, endAngle: ${ang(seg.endAngle!)}, ccw: ${seg.ccw === true}, ` +
    `x1: ${num(seg.x1!)}, y1: ${num(seg.y1!)}, x2: ${num(seg.x2!)}, y2: ${num(seg.y2!)} }`
  );
}

function contourSource(c: FitContour): string {
  return `{ segments: [\n        ${c.segments.map(segSource).join(',\n        ')} ]}`;
}

function emitChain(fit: Fit): string {
  const u = fit.axis;
  const com = fit.at;
  const dHat = fit.corner;
  const span = fit.tMax - fit.tMin;
  const prismOrigin = add3(com, mul3(u, fit.tMin));
  const profNormal = cross3(u, dHat);
  const prismContours = fit.prismContours.map(contourSource).join(', ');
  return [
    `// P2-R4 T-C G2 emit rehearsal — ${fit.tag}`,
    `const fPrism = cad.sketchOnPlane({ contours: [${prismContours}], ` +
      `plane: { origin: [${v3(prismOrigin)}], normal: [${v3(u)}], xAxis: [${v3(dHat)}] } })`,
    `const prism = cad.extrude(fPrism, [${v3(mul3(u, span))}])`,
    `const fProfile = cad.sketchOnPlane({ contours: [${contourSource(fit.profileContour)}], ` +
      `plane: { origin: [${v3(com)}], normal: [${v3(profNormal)}], xAxis: [${v3(u)}] } })`,
    `const ring = cad.revolve(fProfile, { axis: [${v3(u)}], at: [${v3(com)}], angle: 2 * Math.PI })`,
    `const part0 = cad.intersect(prism, ring)`,
  ].join('\n');
}

// ---- runtime execution ---------------------------------------------------------------

interface ExecOutcome {
  failed?: string;
  solid?: number;
  com?: { x: number; y: number; z: number };
  vol?: number;
  kernel?: Kernel2;
  shape?: unknown;
}

/** The BrepEngineApi slice this rehearsal queries (structural — no engine import). */
interface Kernel2 {
  getVolume(h: number): number;
  getCenterOfMass(h: number): { x: number; y: number; z: number };
}

async function runSource(src: string): Promise<ExecOutcome> {
  const ports = { events: { emit: () => {} } } as HostPorts;
  const rt = createRuntime(ports, 'brep');
  const res = await rt.execute(src);
  if (res.failedAt) {
    return { failed: `execution failed at ${res.failedAt.callee}: ${res.failedAt.message}` };
  }
  const entry = res.brepSolids?.get('part0');
  if (!entry) {
    return { failed: `no brepSolids entry 'part0' (keys: ${[...(res.brepSolids?.keys() ?? [])].join(', ')})` };
  }
  const kernel = entry.kernel as never as Kernel2;
  const solid = entry.solid as never as number;
  const shape = res.outputs.get('part0');
  if (shape === undefined) {
    return { failed: `no output named 'part0' (keys: ${[...res.outputs.keys()].join(', ')})` };
  }
  return { solid, kernel, shape, vol: kernel.getVolume(solid), com: kernel.getCenterOfMass(solid) };
}

// ---- main ---------------------------------------------------------------------------

const REPRESENTATIVES = new Set([
  'solid-turned-hex-nut-45',
  'TO3_on_heatsink_SK88::Nut002001',
  'Respirador ResistenciaTeam::Part__Feature013',
]);

async function main(): Promise<number> {
  await initOcctWasm();
  const fits = readFits('out/p2r4c-fits.jsonl');
  console.log(`fits: ${fits.length} (from out/p2r4c-fits.jsonl)`);

  let allOk = true;
  let repOk = true;
  for (const fit of fits) {
    const fileTag = fit.tag.replace(/[^A-Za-z0-9._-]+/g, '_');
    const rep = REPRESENTATIVES.has(fit.tag);
    console.log(`\n=== G2 emit rehearsal: ${fit.tag}${rep ? ' [representative]' : ''} ===`);
    console.log(
      `axis=[${fit.axis.map((v) => v.toPrecision(6)).join(',')}] t=[${fit.tMin.toPrecision(8)}, ${fit.tMax.toPrecision(8)}] ` +
        `prismContours=${fit.prismContours.length} profileSegs=${fit.profileContour.segments.length} ` +
        `target vol=${fit.targetVol.toPrecision(10)}`,
    );

    const src = emitChain(fit);
    writeFileSync(`out/p2r4c-g2-${fileTag}.fai.js`, src, 'utf8');
    const r = await runSource(src);
    if (r.failed) {
      console.log(`CHAIN FAIL: ${r.failed} (source: out/p2r4c-g2-${fileTag}.fai.js)`);
      allOk = false;
      if (rep) repOk = false;
      continue;
    }
    const t = fit.targetVol;
    const dVol = Math.abs(r.vol! - t);
    const volOk = dVol <= 1e-6 * Math.max(1, Math.abs(t));
    const tc = fit.at;
    const dCom = Math.max(
      Math.abs(r.com!.x - tc[0]),
      Math.abs(r.com!.y - tc[1]),
      Math.abs(r.com!.z - tc[2]),
    );
    const comOk =
      Math.abs(r.com!.x - tc[0]) <= 1e-6 * Math.max(1, Math.abs(tc[0])) &&
      Math.abs(r.com!.y - tc[1]) <= 1e-6 * Math.max(1, Math.abs(tc[1])) &&
      Math.abs(r.com!.z - tc[2]) <= 1e-6 * Math.max(1, Math.abs(tc[2]));
    console.log(
      `chain : vol=${r.vol!.toPrecision(12)} dVol=${dVol.toPrecision(3)} [${volOk ? 'PASS' : 'FAIL'}] ` +
        `com=(${r.com!.x.toPrecision(9)},${r.com!.y.toPrecision(9)},${r.com!.z.toPrecision(9)}) ` +
        `dCom=${dCom.toPrecision(3)} [${comOk ? 'PASS' : 'FAIL'}]`,
    );
    const ok = volOk && comOk;
    if (!ok) allOk = false;
    if (!ok && rep) repOk = false;
    console.log(`MEMBER ${ok ? 'PASS' : 'FAIL'}`);
  }
  console.log(`\n=== G2 ${allOk ? 'PASS (all 11 members)' : 'FAIL'} | representatives ${repOk ? 'PASS' : 'FAIL'} ===`);
  return allOk ? 0 : 1;
}

process.exit(await main());
