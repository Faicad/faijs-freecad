/**
 * P2-R4 T-A G2 — the emit-rehearsal gate (plan §3.2, 2026-11-16).
 *
 * G1 (p2r4a-probe.ts) proved the stacked-chamfer-prism mechanism on the raw
 * kernel (selftest 3/3, interruptor HIT 1/1 real). This script is the second
 * gate: the same construction translated into a REAL runtime `cad.*` chain —
 * sketchOnPlane → extrude → union → chamfer — executed by CadRuntime as
 * emitted-style source, selector-addressed (no ordinals — R4-2), with:
 *
 *   1. a constructive vol+COM 1e-6 gate against the fit's own target (the
 *      same gate G1 passed, now through the emit layer), and
 *   2. an EXACT-SET proof of every chamfer selector (R4-3): the selector's
 *      resolved edge set must equal the fit's chamfer edge set bijectively —
 *      verified edge by edge on the pre-chamfer body, not inferred from the
 *      volume alone.
 *
 * Members (plan acceptance: interruptor + Nut representative; countersink
 * rides along as the Respirador-shaped circle-chamfer case):
 *   hex-nut       solid-hex-chamfer-nut.brp     1 slab, sel '(>Z and %LINE) or (<Z and %LINE)'
 *   countersink   solid-countersink-plate.brp   1 slab, sel '>Z and %CIRCLE'
 *   interruptor   Chamfer001 (real corpus)      3 slabs + variadic union (G2 item 3), sel '>Z and |X'
 *
 * The selector grammar precedence is `and` (lowest) < `or` (grammar.js), so a
 * union of two conjunctions MUST be parenthesized — `(>Z and %LINE) or (<Z and
 * %LINE)`; the unparenthesized form parses as `>Z and (%LINE or <Z) and %LINE`
 * and degenerates to the top edges only.
 *
 * The stepped-plate fixture is deliberately NOT rehearsed: its 0.3-group sits
 * at intermediate x-levels (x=2.5/5.5) where DirectionMinMax selectors cannot
 * reach (max-z over that body is the 3.8 pocket rim, so `>X and >Z` is empty)
 * — no corpus target needs it; it moves to the landing backlog.
 *
 * Inputs: the `[fit]` JSON lines produced by p2r4a-probe.ts --dump-fit
 *   (out/p2r4a-fit-selftest.log, out/p2r4a-fit-interruptor.log).
 * Each member's emitted source is written to out/p2r4a-g2-<member>.fai.js for
 * review. Exit 0 iff every member passes BOTH gates.
 *
 * Usage:
 *   node ../../node_modules/tsx/dist/cli.mjs scripts/p2r4a-g2-emit.ts
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createRuntime } from '@faicad/faijs/cad-runtime/runtime';
import type { HostPorts } from '@faicad/faijs/cad-runtime/ports';
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';
import { setSketchSolverInitFn } from '@faicad/faijs/sketch';
import { createNodePlanegcsSolver } from '@faicad/faijs/sketch/node';
import { resolveEdgeSelection } from '@faicad/faijs/api/cadquery-selectors';

setSketchSolverInitFn(createNodePlanegcsSolver);

// ---- fit model (the [fit] JSON contract of p2r4a-probe.ts --dump-fit) ----------

type FitVec = [number, number, number];

interface FitEdge {
  kind: 'line' | 'circle';
  a: FitVec;
  b: FitVec;
  center?: FitVec;
  radius?: number;
  closed?: boolean;
}

interface FitLoop {
  material: boolean;
  edges: FitEdge[];
}

interface FitSlab {
  l0: number;
  l1: number;
  loops: FitLoop[];
}

interface FitMatch {
  kind: 'line' | 'circle';
  level: number;
  side: number;
  w: number;
  a: FitVec;
  b: FitVec;
  dir: FitVec;
  center: FitVec;
  radius: number;
}

interface Fit {
  u: FitVec;
  levels: number[];
  targetVol: number;
  targetCom: FitVec;
  slabs: FitSlab[];
  matches: FitMatch[];
}

function readFits(path: string): Fit[] {
  const fits: Fit[] = [];
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.startsWith('[fit] ')) continue;
    fits.push(JSON.parse(line.slice('[fit] '.length)) as Fit);
  }
  if (fits.length === 0) throw new Error(`no [fit] lines in ${path}`);
  return fits;
}

// ---- vector helpers (tuple space) ----------------------------------------------

const sub3 = (a: FitVec, b: FitVec): FitVec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot3 = (a: FitVec, b: FitVec): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross3 = (a: FitVec, b: FitVec): FitVec => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const len3 = (a: FitVec): number => Math.sqrt(dot3(a, a));
const mul3 = (a: FitVec, s: number): FitVec => [a[0] * s, a[1] * s, a[2] * s];

/**
 * Emitted-number formatting: snap near-zero section noise (1e-15 vertex
 * wobble, -6.16e-33 level ghosts) to exact 0, round everything to 12
 * significant digits (readable literals; the resulting geometric deviation is
 * ~1e-12, three orders below the 1e-6 gate), and print via JSON.stringify so
 * the value round-trips as plain decimal notation (no 1e-17 exponents).
 */
function num(v: number): string {
  const s = Math.abs(v) < 1e-10 ? 0 : Number(v.toPrecision(12));
  return JSON.stringify(s);
}

/** Arc angles travel in radians on the script face — wrap as `n * RADIAN`
 * (declareContourRadianDimensions convention; 0 needs no wrap). */
function ang(v: number): string {
  return v === 0 ? '0' : `${num(v)} * RADIAN`;
}

// ---- plane frame -----------------------------------------------------------------

function planeFrame(u: FitVec): { xAxis: FitVec; yAxis: FitVec } {
  const axes: FitVec[] = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  let best = axes[0]!;
  let bestD = Infinity;
  for (const e of axes) {
    const d = Math.abs(dot3(e, u));
    if (d < bestD) {
      bestD = d;
      best = e;
    }
  }
  const pr = sub3(best, mul3(u, dot3(best, u)));
  const xAxis = mul3(pr, 1 / len3(pr));
  return { xAxis, yAxis: cross3(u, xAxis) };
}

// ---- contour emission --------------------------------------------------------------

const CHAIN_TOL = 1e-6;

function orderLineEdges(edges: FitEdge[]): Array<[FitVec, FitVec]> {
  const near = (p: FitVec, q: FitVec): boolean => len3(sub3(p, q)) < CHAIN_TOL;
  const chain: Array<[FitVec, FitVec]> = [[edges[0]!.a, edges[0]!.b]];
  const rest = edges.slice(1);
  let end = edges[0]!.b;
  while (rest.length > 0) {
    const i = rest.findIndex((e) => near(e.a, end) || near(e.b, end));
    if (i < 0) throw new Error('loop chain broken — section edges do not close');
    const e = rest.splice(i, 1)[0]!;
    if (near(e.a, end)) {
      chain.push([e.a, e.b]);
      end = e.b;
    } else {
      chain.push([e.b, e.a]);
      end = e.a;
    }
  }
  return chain;
}

function loopSource(loop: FitLoop, origin: FitVec, xAxis: FitVec, yAxis: FitVec): string {
  const to2 = (p: FitVec): [number, number] => [
    dot3(sub3(p, origin), xAxis),
    dot3(sub3(p, origin), yAxis),
  ];
  const segs: string[] = [];
  if (loop.edges.length === 1 && loop.edges[0]!.kind === 'circle' && loop.edges[0]!.closed) {
    // full circle → two half arcs through the quarter points (the established
    // full-circle contour form — profile.d.ts: 整圆拆两段弧)
    const c = to2(loop.edges[0]!.center!);
    const r = loop.edges[0]!.radius!;
    segs.push(
      `{ kind: 'arc', cx: ${num(c[0])}, cy: ${num(c[1])}, radius: ${num(r)}, ` +
        `startAngle: 0, endAngle: ${ang(Math.PI)}, ccw: true, ` +
        `x1: ${num(c[0] + r)}, y1: ${num(c[1])}, x2: ${num(c[0] - r)}, y2: ${num(c[1])} }`,
    );
    segs.push(
      `{ kind: 'arc', cx: ${num(c[0])}, cy: ${num(c[1])}, radius: ${num(r)}, ` +
        `startAngle: ${ang(Math.PI)}, endAngle: ${ang(2 * Math.PI)}, ccw: true, ` +
        `x1: ${num(c[0] - r)}, y1: ${num(c[1])}, x2: ${num(c[0] + r)}, y2: ${num(c[1])} }`,
    );
  } else {
    for (const [p, q] of orderLineEdges(loop.edges)) {
      const a = to2(p);
      const b = to2(q);
      if (len3(sub3(p, q)) < 1e-9) throw new Error('degenerate zero-length contour edge');
      segs.push(
        `{ kind: 'line', x1: ${num(a[0])}, y1: ${num(a[1])}, x2: ${num(b[0])}, y2: ${num(b[1])} }`,
      );
    }
  }
  return `{ segments: [\n        ${segs.join(',\n        ')} ]}`;
}

// ---- chain emission -----------------------------------------------------------------

/**
 * Emit the member's construction as fai.js source. `chamfer` present → the
 * full chain, terminal `part0` = chamfer result; absent → body-only (terminal
 * `part0` = union/extrude result), for the selector exact-set proof.
 */
function emitChain(fit: Fit, chamfer: { sel: string; w: number } | undefined, tag: string): string {
  const { xAxis, yAxis } = planeFrame(fit.u);
  const single = fit.slabs.length === 1;
  const lines: string[] = [`// P2-R4 T-A G2 emit rehearsal — ${tag}`];
  const solidVars: string[] = [];
  fit.slabs.forEach((slab, i) => {
    const origin = mul3(fit.u, slab.l0);
    const d = slab.l1 - slab.l0;
    const u = fit.u;
    const contours = slab.loops.map((lp) => loopSource(lp, origin, xAxis, yAxis)).join(', ');
    lines.push(
      `const f${i} = cad.sketchOnPlane({ contours: [${contours}], ` +
        `plane: { origin: [${num(origin[0])}, ${num(origin[1])}, ${num(origin[2])}], ` +
        `normal: [${num(u[0])}, ${num(u[1])}, ${num(u[2])}], ` +
        `xAxis: [${num(xAxis[0])}, ${num(xAxis[1])}, ${num(xAxis[2])}] } })`,
    );
    const out = single && !chamfer ? 'part0' : `s${i}`;
    lines.push(
      `const ${out} = cad.extrude(f${i}, [${num(u[0] * d)}, ${num(u[1] * d)}, ${num(u[2] * d)}])`,
    );
    solidVars.push(out);
  });
  let bodyVar = solidVars[0]!;
  if (!single) {
    bodyVar = chamfer ? 'body' : 'part0';
    lines.push(`const ${bodyVar} = cad.union(${solidVars.join(', ')})`);
  }
  if (chamfer) {
    lines.push(
      `const part0 = cad.chamfer(${bodyVar}, { edges: '${chamfer.sel}', type: 'equal', width: ${num(chamfer.w)} })`,
    );
  }
  return lines.join('\n');
}

// ---- runtime execution ----------------------------------------------------------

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
  curveType(e: number): string;
  curveParameters(e: number): { first: number; last: number };
  curvePointAtParam(e: number, t: number): { x: number; y: number; z: number };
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

// ---- selector exact-set proof (R4-3) ------------------------------------------------

function circumcircle3(
  a: { x: number; y: number; z: number },
  b: { x: number; y: number; z: number },
  c: { x: number; y: number; z: number },
): { center: FitVec; radius: number } | undefined {
  const d = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y));
  if (Math.abs(d) < 1e-12) return undefined;
  const s =
    (a.x * a.x + a.y * a.y) * (b.y - c.y) +
    (b.x * b.x + b.y * b.y) * (c.y - a.y) +
    (c.x * c.x + c.y * c.y) * (a.y - b.y);
  const t =
    (a.x * a.x + a.y * a.y) * (c.x - b.x) +
    (b.x * b.x + b.y * b.y) * (a.x - c.x) +
    (c.x * c.x + c.y * c.y) * (b.x - a.x);
  const center: FitVec = [s / d, t / d, a.z];
  return { center, radius: Math.hypot(a.x - center[0], a.y - center[1]) };
}

/**
 * Resolve `sel` against the pre-chamfer body and prove the resolved set equals
 * the fit's chamfer edge set:
 *   - LINE specs: bijective — each selected line edge matches exactly one
 *     spec, each spec gets exactly one selected edge;
 *   - CIRCLE specs: coverage-based — a `sketchOnPlane` full circle travels as
 *     TWO seam-split half edges (one per emitted half arc, G2-measured), so a
 *     circle spec is proven by its selected circle edges' total sweep ≈ 2π
 *     (a closed single edge counts as 2π directly);
 *   - no orphan selected edges.
 */
function proveExactSet(
  kernel: Kernel2,
  shape: unknown,
  sel: string,
  matches: FitMatch[],
): { ok: boolean; report: string } {
  const handles = resolveEdgeSelection(shape as never, sel) as unknown[];
  const nearV = (p: FitVec, q: { x: number; y: number; z: number }): boolean =>
    Math.abs(p[0] - q.x) <= CHAIN_TOL && Math.abs(p[1] - q.y) <= CHAIN_TOL && Math.abs(p[2] - q.z) <= CHAIN_TOL;
  const distV = (p: { x: number; y: number; z: number }, q: { x: number; y: number; z: number }): number =>
    Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z);
  const lineTaken = new Array<boolean>(matches.length).fill(false);
  const circleSweep = new Array<number>(matches.length).fill(0);
  let orphans = 0;
  let lineSelected = 0;
  let circleSelected = 0;
  for (const hRaw of handles) {
    const h = hRaw as never as number;
    const kind = kernel.curveType(h);
    const { first, last } = kernel.curveParameters(h);
    if (kind === 'line') {
      lineSelected++;
      const p = kernel.curvePointAtParam(h, first);
      const q = kernel.curvePointAtParam(h, last);
      let hit = false;
      for (let i = 0; i < matches.length && !hit; i++) {
        const m = matches[i]!;
        if (lineTaken[i] || m.kind !== 'line') continue;
        if ((nearV(m.a, p) && nearV(m.b, q)) || (nearV(m.a, q) && nearV(m.b, p))) {
          lineTaken[i] = true;
          hit = true;
        }
      }
      if (!hit) orphans++;
    } else if (kind === 'circle') {
      circleSelected++;
      const pa = kernel.curvePointAtParam(h, first);
      const p1 = kernel.curvePointAtParam(h, first + (last - first) / 3);
      const p2 = kernel.curvePointAtParam(h, first + (2 * (last - first)) / 3);
      const pb = kernel.curvePointAtParam(h, last);
      const g = circumcircle3(pa, p1, p2);
      if (!g) {
        orphans++;
        continue;
      }
      const si = matches.findIndex(
        (m) =>
          m.kind === 'circle' &&
          nearV(m.center, { x: g.center[0], y: g.center[1], z: g.center[2] }) &&
          Math.abs(m.radius - g.radius) <= CHAIN_TOL,
      );
      if (si < 0) {
        orphans++;
        continue;
      }
      if (distV(pa, pb) < 1e-9) {
        circleSweep[si] += 2 * Math.PI;
      } else {
        circleSweep[si] += 2 * Math.asin(Math.min(1, distV(pa, pb) / (2 * g.radius)));
      }
    } else {
      orphans++;
    }
  }
  const expectedLines = matches.filter((m) => m.kind === 'line').length;
  const expectedCircles = matches.filter((m) => m.kind === 'circle').length;
  const linesOk = matches.every((m, i) => m.kind !== 'line' || lineTaken[i]);
  const circlesOk = matches.every((m, i) => m.kind !== 'circle' || Math.abs(circleSweep[i]! - 2 * Math.PI) <= 1e-6);
  const ok = linesOk && circlesOk && orphans === 0;
  const parts: string[] = [`selected ${handles.length} edges (${lineSelected} line + ${circleSelected} circle)`];
  parts.push(`expected ${expectedLines} line + ${expectedCircles} circle spec(s)`);
  if (!linesOk) parts.push(`${matches.filter((m, i) => m.kind === 'line' && !lineTaken[i]).length} line spec(s) unmatched`);
  if (!circlesOk) parts.push('circle sweep coverage incomplete (expected 2pi per circle spec)');
  if (orphans > 0) parts.push(`${orphans} orphan selected edge(s)`);
  return { ok, report: parts.join(', ') };
}

// ---- main ---------------------------------------------------------------------------

interface Member {
  tag: string;
  fit: Fit;
  sel: string;
}

async function main(): Promise<number> {
  await initOcctWasm();
  const selfFits = readFits('out/p2r4a-fit-selftest.log');
  const intrFits = readFits('out/p2r4a-fit-interruptor.log');
  if (selfFits.length !== 3) throw new Error(`expected 3 selftest fits, got ${selfFits.length}`);
  if (intrFits.length !== 1) throw new Error(`expected 1 interruptor fit, got ${intrFits.length}`);
  const members: Member[] = [
    { tag: 'hex-nut', fit: selfFits[0]!, sel: '(>Z and %LINE) or (<Z and %LINE)' },
    { tag: 'countersink', fit: selfFits[2]!, sel: '>Z and %CIRCLE' },
    { tag: 'interruptor', fit: intrFits[0]!, sel: '>Z and |X' },
  ];

  let allOk = true;
  for (const m of members) {
    const w = m.fit.matches[0]!.w;
    console.log(`\n=== G2 emit rehearsal: ${m.tag} ===`);
    console.log(
      `slabs=${m.fit.slabs.length} chamfer w=${w.toPrecision(6)} sel='${m.sel}' ` +
        `target vol=${m.fit.targetVol.toPrecision(10)}`,
    );

    // gate 1: full chain through the runtime, constructive vol+COM
    const src = emitChain(m.fit, { sel: m.sel, w }, m.tag);
    writeFileSync(`out/p2r4a-g2-${m.tag}.fai.js`, src, 'utf8');
    const r = await runSource(src);
    if (r.failed) {
      console.log(`CHAIN FAIL: ${r.failed} (source: out/p2r4a-g2-${m.tag}.fai.js)`);
      allOk = false;
      continue;
    }
    const t = m.fit.targetVol;
    const dVol = Math.abs(r.vol! - t);
    const volOk = dVol <= 1e-6 * Math.max(1, Math.abs(t));
    const tc = m.fit.targetCom;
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

    // gate 2: selector exact-set proof on the pre-chamfer body
    const bodySrc = emitChain(m.fit, undefined, `${m.tag} (body)`);
    const rb = await runSource(bodySrc);
    if (rb.failed) {
      console.log(`EXACT-SET FAIL: body run: ${rb.failed}`);
      allOk = false;
      continue;
    }
    const ex = proveExactSet(rb.kernel!, rb.shape, m.sel, m.fit.matches);
    console.log(`exact : ${ex.report} [${ex.ok ? 'PASS' : 'FAIL'}]`);

    const memberOk = volOk && comOk && ex.ok;
    console.log(`MEMBER ${memberOk ? 'PASS' : 'FAIL'}`);
    if (!memberOk) allOk = false;
  }
  console.log(`\n=== G2 ${allOk ? 'PASS (all members, both gates)' : 'FAIL'} ===`);
  return allOk ? 0 : 1;
}

process.exit(await main());
