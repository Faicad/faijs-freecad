/**
 * P2-R4 T-A (plan §3.2 landing, 2026-11-16) — the convert-time emit
 * rehearsal for a stacked-chamfer-prism plan.
 *
 * G2 (`scripts/p2r4a-g2-emit.ts`) proved the emit-layer mechanism on three
 * hand-baked members (hex-nut / countersink / interruptor: both gates PASS).
 * This module automates that gate for every plan the analysis tier
 * (`src/rebuild/stacked-chamfer.ts`) produces, at convert time, BEFORE any
 * code ships:
 *
 *   1. SELECTOR SYNTHESIS + EXACT-SET PROOF (R4-2/R4-3): every chamfer
 *      width group gets its edges addressed by a geometric selector string
 *      (ordinals are forbidden — subshape ids are per-call). The selector
 *      is synthesized by an orphan-free greedy set cover over the
 *      selector-grammar atoms (`>A and %LINE`, `>A and |B`, `>A and
 *      %CIRCLE`, …, deterministic order), then PROVEN: the combined
 *      selector's resolved edge set must equal the group's spec edge set —
 *      line specs bijectively, circle specs by total sweep ≈ 2π (a
 *      `sketchOnPlane` full circle travels as TWO seam-split half edges,
 *      R4-7), zero orphan edges.
 *   2. CONSTRUCTIVE VOL+COM GATE: the FULL chain (sketchOnPlane per slab →
 *      extrude → union → chamfer groups) is executed by a real CadRuntime
 *      and volume + center of mass must match the plan's frozen targets at
 *      1e-6 relative. The rehearsal source and the landed emission render
 *      the same numbers at full precision — what is proven here is what
 *      ships.
 *
 * A group is chamfered only after the previous groups' selectors are
 * proven, so each synthesis runs on the exact body the emitted chain will
 * present (chamfer re-derivation is incremental, G2 item 3).
 *
 * Success fills `group.selector` on the plan (the emission reads it);
 * failure returns an explicit reason — convert records the plan as an
 * `emit-chain-unsupported:<reason>` gap and nothing ships (plan §3.2's
 * sanctioned degrade path).
 *
 * P2-R4 T-C (plan §3.2 landing, 2026-11-16) adds `rehearseTurnedNut`: the
 * same convert-time gate for the turned-nut (revolve∩prism) family — its
 * chain (sketchOnPlane → extrude → sketchOnPlane → revolve → intersect)
 * carries no selector, so the gate is the full-chain constructive vol+COM
 * check alone.
 */
import { createRuntime } from '@faicad/faijs/cad-runtime/runtime';
import type { HostPorts } from '@faicad/faijs/cad-runtime/ports';
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';
import { resolveEdgeSelection } from '@faicad/faijs/api/cadquery-selectors';
import { asPartName } from '@faicad/faijs/identity';
import type {
  StackedChamferEdgeSpec,
  StackedChamferGroup,
  StackedChamferPrismRebuild,
  TurnedNutRebuild,
  StepUnionRebuild,
  WireRebuild,
  EdgeRebuild,
} from './brep-analytic.js';
import type { DraftArcSegment, DraftSegment } from '../draft-draw.js';
import { prepareContoursForEmission } from '../feature-translate.js';
import { selectorNeedsOcctKernel } from '../topology-ref.js';
import {
  certifyEmission,
  GATE_TOLERANCE,
  type EquivalenceCertificate,
} from '../equivalence-gate.js';

/** Geometric matching tolerance (the G2 emit rehearsal's CHAIN_TOL). */
const CHAIN_TOL = 1e-6;
/** Constructive verification tolerance (relative, vol + COM). */
const REL_TOL = 1e-6;

export interface RehearsalGateOptions {
  /** 源对象保存态 `.brp` 文本；提供时追加 P3 同核等价证书门（1e-8）。 */
  sourceBrepText?: string;
  translatorVersion?: string;
}

export type RehearsalOutcome =
  | { ok: true; certificate?: EquivalenceCertificate }
  | { ok: false; reason: string; certificate?: EquivalenceCertificate };

/** P3: run the same-kernel equivalence gate against the source `.brp`, if supplied. */
async function gateFinalChain(
  src: string,
  opts?: RehearsalGateOptions,
): Promise<RehearsalOutcome> {
  if (!opts?.sourceBrepText) return { ok: true };
  const certificate = await certifyEmission({
    sourceBrepText: opts.sourceBrepText,
    candidateSource: src,
    tolerance: GATE_TOLERANCE,
    channel: 'solid',
    translatorVersion: opts.translatorVersion,
  });
  if (!certificate.ok) {
    return {
      ok: false,
      reason: `equivalence-gate:${certificate.reason ?? 'failed'}`,
      certificate,
    };
  }
  return { ok: true, certificate };
}

// ---- source rendering (the landed emission's exact semantics) -----------------------

/** Full-precision literal — the landed emission (codegen renderValue)
 * serializes numbers the same way, so the rehearsal proves what ships. */
function num(v: number): string {
  return JSON.stringify(v);
}

/** Arc angles travel in radians on the script face — call form `RADIAN(n)`
 * (faijs 0.52 default radian contract; 0 needs no wrap). */
function ang(v: number): string {
  return v === 0 ? '0' : `RADIAN(${JSON.stringify(v)})`;
}

function segmentSource(s: DraftSegment): string {
  if (s.kind === 'line') {
    return `{ kind: 'line', x1: ${num(s.x1)}, y1: ${num(s.y1)}, x2: ${num(s.x2)}, y2: ${num(s.y2)} }`;
  }
  if (s.kind === 'spline') {
    const poles = s.poles.map(num).join(', ');
    const knots = s.knots.map(num).join(', ');
    const mults = s.multiplicities.map(num).join(', ');
    const weights = s.weights ? `, weights: [${s.weights.map(num).join(', ')}]` : '';
    return (
      `{ kind: 'spline', degree: ${num(s.degree)}, poles: [${poles}], ` +
      `knots: [${knots}], multiplicities: [${mults}], periodic: ${s.periodic}${weights}, ` +
      `first: ${num(s.first)}, last: ${num(s.last)}, ` +
      `x1: ${num(s.x1)}, y1: ${num(s.y1)}, x2: ${num(s.x2)}, y2: ${num(s.y2)} }`
    );
  }
  if ((s as { kind?: string }).kind === 'centerStartEndArc') {
    const c = s as unknown as {
      cx: number; cy: number; x1: number; y1: number; x2: number; y2: number;
      direction: 'ccw' | 'cw';
    };
    return (
      `{ kind: 'centerStartEndArc', cx: ${num(c.cx)}, cy: ${num(c.cy)}, ` +
      `x1: ${num(c.x1)}, y1: ${num(c.y1)}, x2: ${num(c.x2)}, y2: ${num(c.y2)}, ` +
      `direction: '${c.direction}' }`
    );
  }
  if (s.kind !== 'arc') {
    // unreachable: the stacked tier's loopSegments only ever produces
    // analytic line/arc segments (bspline edges gap upstream) — fail loudly
    // rather than render a contour this chain never verified
    throw new Error(`rehearsal segment kind '${(s as { kind?: string }).kind}' not analytic line/arc/spline`);
  }
  const a: DraftArcSegment = s;
  return (
    `{ kind: 'centerAngleArc', cx: ${num(a.cx)}, cy: ${num(a.cy)}, radius: ${num(a.radius)}, ` +
    `startAngle: ${ang(a.startAngle)}, endAngle: ${ang(a.endAngle)}, ccw: ${a.ccw} }`
  );
}

/**
 * The chain source: `chamferCount` = how many of the plan's width groups
 * are chamfered at the tail (their selectors must already be filled). The
 * terminal variable is always `part0`. Mirrors the landed emission's call
 * layout one-to-one (sketchOnPlane per slab → extrude → variadic union →
 * per-group `cad.chamfer` with `{ edges: selector, type: 'equal', width }`).
 */
function renderChainSource(plan: StackedChamferPrismRebuild, chamferCount: number, tag: string): string {
  const single = plan.slabs.length === 1;
  const lines: string[] = [`// P2-R4 T-A emit rehearsal — ${tag}`];
  const slabVars: string[] = [];
  plan.slabs.forEach((slab, i) => {
    const out = single && chamferCount === 0 ? 'part0' : `s${i}`;
    const contours = slab.contours
      .map((c) => `{ segments: [${c.segments.map(segmentSource).join(', ')}] }`)
      .join(', ');
    lines.push(
      `const f${i} = cad.sketchOnPlane({ contours: [${contours}], ` +
        `plane: { origin: [${slab.plane.origin.map(num).join(', ')}], ` +
        `normal: [${slab.plane.normal.map(num).join(', ')}], ` +
        `xAxis: [${slab.plane.xAxis.map(num).join(', ')}] } })`,
    );
    lines.push(
      `const ${out} = cad.extrude(f${i}, [${slab.dir.map(num).join(', ')}])`,
    );
    slabVars.push(out);
  });
  let bodyVar = slabVars[0]!;
  if (!single) {
    bodyVar = chamferCount > 0 ? 'body' : 'part0';
    lines.push(`const ${bodyVar} = cad.union(${slabVars.join(', ')})`);
  }
  for (let g = 0; g < chamferCount; g++) {
    const grp = plan.groups[g]!;
    const cur = g === 0 ? bodyVar : `ch${g - 1}`;
    const out = g === chamferCount - 1 ? 'part0' : `ch${g}`;
    // faijs 0.57.1：OCCT 专有 %TYPE 选择器字符串不能直接进 op 槽位，须先经
    // cad.edges(..., { kernel: 'occt' }) 得到显式 Selection。
    if (selectorNeedsOcctKernel(grp.selector)) {
      const sel = `sel${g}`;
      lines.push(`const ${sel} = cad.edges(${cur}, '${grp.selector}', { kernel: 'occt' })`);
      lines.push(
        `const ${out} = cad.chamfer(${cur}, { edges: ${sel}, type: 'equal', width: ${num(grp.width)} })`,
      );
    } else {
      lines.push(
        `const ${out} = cad.chamfer(${cur}, { edges: '${grp.selector}', type: 'equal', width: ${num(grp.width)} })`,
      );
    }
  }
  return lines.join('\n');
}

// ---- runtime execution (G2's runSource, verbatim shape) ----------------------------

/** The kernel slice this rehearsal queries (structural — no engine import). */
interface KernelSlice {
  getVolume(h: number): number;
  getCenterOfMass(h: number): { x: number; y: number; z: number };
  getSubShapes(shape: number, type: string): number[];
  curveType(e: number): string;
  curveParameters(e: number): { first: number; last: number };
  curvePointAtParam(e: number, t: number): { x: number; y: number; z: number };
}

interface ExecOutcome {
  failed?: string;
  kernel?: KernelSlice;
  solid?: number;
  shape?: unknown;
  vol?: number;
  com?: { x: number; y: number; z: number };
}

async function runChainSource(src: string): Promise<ExecOutcome> {
  const ports = { events: { emit: () => {} } } as HostPorts;
  const rt = createRuntime(ports);
  const res = await rt.execute(src);
  if (res.failedAt) {
    return { failed: `chain execution failed at ${res.failedAt.callee}: ${res.failedAt.message}` };
  }
  const part0 = asPartName('part0');
  const entry = res.brepSolids?.get(part0);
  if (!entry) {
    return { failed: `no brepSolids entry 'part0' (keys: ${[...(res.brepSolids?.keys() ?? [])].join(', ')})` };
  }
  const kernel = entry.kernel as never as KernelSlice;
  const solid = entry.solid as never as number;
  const shape = res.outputs.get(part0);
  if (shape === undefined) {
    return { failed: `no output named 'part0' (keys: ${[...res.outputs.keys()].join(', ')})` };
  }
  return { solid, kernel, shape, vol: kernel.getVolume(solid), com: kernel.getCenterOfMass(solid) };
}

// ---- geometric edge classification (G2's exact-set machinery) -----------------------

interface P3 {
  x: number;
  y: number;
  z: number;
}

const nearP = (p: P3, q: P3): boolean =>
  Math.abs(p.x - q.x) <= CHAIN_TOL && Math.abs(p.y - q.y) <= CHAIN_TOL && Math.abs(p.z - q.z) <= CHAIN_TOL;
const distP = (p: P3, q: P3): number => Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z);

function circumcircle3(a: P3, b: P3, c: P3): { center: P3; radius: number } | undefined {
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
  const center: P3 = { x: s / d, y: t / d, z: a.z };
  return { center, radius: Math.hypot(a.x - center.x, a.y - center.y) };
}

/** One body edge, geometrically classified against the group's specs. */
interface EdgeView {
  kind: 'line' | 'circle' | 'other';
  /** line: endpoints; circle: sampled points (a, third, 2/3, b). */
  pa?: P3;
  pb?: P3;
  center?: P3;
  radius?: number;
  /** the matched spec index, or −1 (orphan). */
  spec: number;
  /** circle: the edge's sweep in radians (closed edge = 2π). */
  sweep?: number;
}

function classifyBodyEdge(kernel: KernelSlice, h: number, specs: StackedChamferEdgeSpec[]): EdgeView {
  const kind = kernel.curveType(h);
  const { first, last } = kernel.curveParameters(h);
  if (kind === 'line') {
    const pa = kernel.curvePointAtParam(h, first);
    const pb = kernel.curvePointAtParam(h, last);
    let spec = -1;
    for (let i = 0; i < specs.length && spec < 0; i++) {
      const s = specs[i]!;
      if (s.kind !== 'line') continue;
      const sa = { x: s.a[0], y: s.a[1], z: s.a[2] };
      const sb = { x: s.b[0], y: s.b[1], z: s.b[2] };
      if ((nearP(sa, pa) && nearP(sb, pb)) || (nearP(sa, pb) && nearP(sb, pa))) spec = i;
    }
    return { kind, pa, pb, spec };
  }
  if (kind === 'circle') {
    const pa = kernel.curvePointAtParam(h, first);
    const p1 = kernel.curvePointAtParam(h, first + (last - first) / 3);
    const p2 = kernel.curvePointAtParam(h, first + (2 * (last - first)) / 3);
    const pb = kernel.curvePointAtParam(h, last);
    const g = circumcircle3(pa, p1, p2);
    if (!g) return { kind, spec: -1 };
    let spec = -1;
    for (let i = 0; i < specs.length && spec < 0; i++) {
      const s = specs[i]!;
      if (s.kind !== 'circle') continue;
      const sc = { x: s.center[0], y: s.center[1], z: s.center[2] };
      if (nearP(sc, g.center) && Math.abs(s.radius - g.radius) <= CHAIN_TOL) spec = i;
    }
    const sweep = distP(pa, pb) < 1e-9 ? 2 * Math.PI : 2 * Math.asin(Math.min(1, distP(pa, pb) / (2 * g.radius)));
    return { kind, pa, pb, center: g.center, radius: g.radius, spec, sweep };
  }
  return { kind: 'other', spec: -1 };
}

// ---- selector synthesis (orphan-free greedy set cover) + exact-set proof ------------

/** Deterministic candidate order: axis X→Y→Z, dir >→<, refinement families
 * in the order the G2-proven members need them (line minmax, line
 * parallel-refined, circle minmax, bare minmax). */
function candidateSelectors(): string[] {
  const axes = ['X', 'Y', 'Z'];
  const out: string[] = [];
  for (const a of axes) out.push(`>${a} and %LINE`, `<${a} and %LINE`);
  for (const a of axes) {
    for (const b of axes) {
      if (a === b) continue;
      out.push(`>${a} and |${b}`, `<${a} and |${b}`);
    }
  }
  for (const a of axes) out.push(`>${a} and %CIRCLE`, `<${a} and %CIRCLE`);
  for (const a of axes) out.push(`>${a}`, `<${a}`);
  return out;
}

interface SelectorOutcome {
  ok: boolean;
  selector?: string;
  reason?: string;
}

/**
 * Synthesize one group's selector on the CURRENT body and prove it. The
 * greedy only ever accepts a candidate whose resolved edge set is entirely
 * within the group's target edge set (orphan-free), maximizing newly
 * covered specs; the combined selector is then re-resolved and proven the
 * G2 way (line bijection, circle sweep coverage, zero orphans).
 */
function synthesizeSelector(body: ExecOutcome, group: StackedChamferGroup): SelectorOutcome {
  const kernel = body.kernel!;
  const specs = group.specs;
  // all body edges, geometrically classified (kernel enumeration — never
  // compare subshape ids across calls, R4-7)
  const views: EdgeView[] = [];
  for (const h of kernel.getSubShapes(body.solid!, 'edge')) {
    views.push(classifyBodyEdge(kernel, h, specs));
  }

  const resolveViews = (sel: string): EdgeView[] | undefined => {
    let handles: unknown[];
    try {
      handles = resolveEdgeSelection(body.shape as never, sel) as unknown[];
    } catch {
      return undefined;
    }
    const byHandle = new Map<number, EdgeView>();
    // re-classify the resolved handles directly — same geometry, no id juggling
    const out: EdgeView[] = [];
    for (const hRaw of handles) {
      const h = hRaw as never as number;
      if (!byHandle.has(h)) {
        byHandle.set(h, classifyBodyEdge(kernel, h, specs));
      }
      const v = byHandle.get(h)!;
      if (v !== undefined) out.push(v);
    }
    return out;
  };

  // greedy: orphan-free parts, most newly covered specs, earliest candidate
  const candidates = candidateSelectors();
  const resolved = new Map<string, EdgeView[]>();
  const covered = new Set<number>();
  const parts: string[] = [];
  for (;;) {
    if (covered.size === [...new Set(specs.map((_, i) => i))].length) break;
    if (covered.size >= specs.length) break;
    let bestSel = '';
    let bestViews: EdgeView[] | undefined;
    let bestCover = 0;
    for (const sel of candidates) {
      if (parts.includes(sel)) continue;
      let vs = resolved.get(sel);
      if (vs === undefined) {
        vs = resolveViews(sel);
        if (vs === undefined) continue; // engine cannot parse/resolve — skip
        resolved.set(sel, vs);
      }
      if (vs.some((v) => v.spec < 0)) continue; // orphan — unusable
      const newCover = new Set(vs.filter((v) => v.spec >= 0).map((v) => v.spec).filter((s) => !covered.has(s))).size;
      if (newCover > bestCover) {
        bestCover = newCover;
        bestSel = sel;
        bestViews = vs;
      }
    }
    if (bestViews === undefined || bestCover === 0) {
      return { ok: false, reason: 'selector-unreachable' };
    }
    parts.push(bestSel);
    for (const v of bestViews) covered.add(v.spec);
  }
  // grammar precedence: `and` binds weaker than `or` — a union of
  // conjunctions MUST be parenthesized (R4-8)
  const combined = parts.length === 1 ? parts[0]! : `(${parts.join(') or (')})`;

  // ---- exact-set proof on the combined selector (G2's proveExactSet) ----
  const selected = resolveViews(combined);
  if (selected === undefined) return { ok: false, reason: `selector-proof-failed: cannot resolve '${combined}'` };
  const lineTaken = new Array<boolean>(specs.length).fill(false);
  const circleSweep = new Array<number>(specs.length).fill(0);
  let orphans = 0;
  for (const v of selected) {
    if (v.spec < 0) {
      orphans++;
      continue;
    }
    if (v.kind === 'line') {
      lineTaken[v.spec] = true;
    } else if (v.kind === 'circle') {
      circleSweep[v.spec] += v.sweep ?? 0;
    } else {
      orphans++;
    }
  }
  const linesOk = specs.every((s, i) => s.kind !== 'line' || lineTaken[i]);
  const circlesOk = specs.every((s, i) => s.kind !== 'circle' || Math.abs(circleSweep[i]! - 2 * Math.PI) <= 1e-6);
  if (!linesOk || !circlesOk || orphans > 0) {
    const why = !linesOk
      ? 'line spec unmatched'
      : !circlesOk
        ? 'circle sweep coverage incomplete (expected 2pi per circle spec)'
        : `${orphans} orphan selected edge(s)`;
    return { ok: false, reason: `selector-proof-failed: ${why} [${combined}]` };
  }
  return { ok: true, selector: combined };
}

// ---- the gate ----------------------------------------------------------------------

/**
 * Convert-time emit rehearsal of one stacked-chamfer-prism plan. On
 * success every width group carries its proven selector and the full
 * chain passed the constructive vol+COM gate. On failure the plan must
 * NOT emit (convert records `emit-chain-unsupported:<reason>`).
 *
 * The kernel singleton is initialized first (`initOcctWasm` is an
 * idempotent singleton — convert.ts:474 precedent); each group's selector
 * is synthesized on the body the previous groups' chamfers produce, then
 * the full chain runs once for the constructive gate.
 */
export async function rehearseStackedChamferPrism(
  plan: StackedChamferPrismRebuild,
  opts?: RehearsalGateOptions,
): Promise<RehearsalOutcome> {
  await initOcctWasm();
  for (let k = 0; k < plan.groups.length; k++) {
    const group = plan.groups[k]!;
    // the body as the emitted chain presents it after groups 0..k−1
    const body = await runChainSource(renderChainSource(plan, k, `group ${k} body`));
    if (body.failed) return { ok: false, reason: body.failed };
    const sel = synthesizeSelector(body, group);
    if (!sel.ok || sel.selector === undefined) return { ok: false, reason: sel.reason ?? 'selector-synthesis-failed' };
    group.selector = sel.selector;
  }
  // the full chain through a real CadRuntime, constructive vol+COM gate
  const finalSrc = renderChainSource(plan, plan.groups.length, 'final');
  const r = await runChainSource(finalSrc);
  if (r.failed) return { ok: false, reason: r.failed };
  const volOk = Math.abs(r.vol! - plan.targetVol) <= REL_TOL * Math.max(1, Math.abs(plan.targetVol));
  if (!volOk) return { ok: false, reason: `chain-vol-mismatch: ${r.vol!.toPrecision(8)} vs ${plan.targetVol.toPrecision(8)}` };
  const tc = plan.targetCom;
  const comOk =
    Math.abs(r.com!.x - tc[0]) <= REL_TOL * Math.max(1, Math.abs(tc[0])) &&
    Math.abs(r.com!.y - tc[1]) <= REL_TOL * Math.max(1, Math.abs(tc[1])) &&
    Math.abs(r.com!.z - tc[2]) <= REL_TOL * Math.max(1, Math.abs(tc[2]));
  if (!comOk) {
    return {
      ok: false,
      reason: `chain-com-mismatch: (${r.com!.x.toPrecision(8)},${r.com!.y.toPrecision(8)},${r.com!.z.toPrecision(8)})`,
    };
  }
  return gateFinalChain(finalSrc, opts);
}

// ---- P2-R4 T-C: the turned-nut (revolve∩prism) rehearsal gate ------------------------

/**
 * The T-C chain source: the prism sketch (ALL mid-section loops — faijs'
 * `organiseBlueprints` re-derives the nesting the analysis proved) extruded
 * the full extent, the profile sketch (the single closed ring contour,
 * revolve axis = the sketch's own x-axis — the proven-safe Part::Revolution
 * form) revolved 2π, then `cad.intersect`. Mirrors the landed emission's
 * call layout one-to-one. The terminal variable is always `part0`.
 */
function renderTurnedNutSource(plan: TurnedNutRebuild, tag: string): string {
  const prismContours = plan.prismContours
    .map((c) => `{ segments: [${c.segments.map(segmentSource).join(', ')}] }`)
    .join(', ');
  const prof = plan.profileContour;
  return [
    `// P2-R4 T-C emit rehearsal — ${tag}`,
    `const fPrism = cad.sketchOnPlane({ contours: [${prismContours}], ` +
      `plane: { origin: [${plan.prismPlane.origin.map(num).join(', ')}], ` +
      `normal: [${plan.prismPlane.normal.map(num).join(', ')}], ` +
      `xAxis: [${plan.prismPlane.xAxis.map(num).join(', ')}] } })`,
    `const prism = cad.extrude(fPrism, [${plan.prismDir.map(num).join(', ')}])`,
    `const fProfile = cad.sketchOnPlane({ contours: [{ segments: [${prof.segments.map(segmentSource).join(', ')}] }], ` +
      `plane: { origin: [${plan.profilePlane.origin.map(num).join(', ')}], ` +
      `normal: [${plan.profilePlane.normal.map(num).join(', ')}], ` +
      `xAxis: [${plan.profilePlane.xAxis.map(num).join(', ')}] } })`,
    `const ring = cad.revolve(fProfile, { axis: [${plan.axis.map(num).join(', ')}], ` +
      `axisPoint: [${plan.at.map(num).join(', ')}], angle: ${num(2 * Math.PI)} })`,
    `const part0 = cad.intersect(prism, ring)`,
  ].join('\n');
}

/**
 * Convert-time emit rehearsal of one turned-nut plan (plan §3.2 landing,
 * 2026-11-16). The family has NO selector (no chamfer/draft tail —
 * R4-2/R4-3/R4-8 do not apply): the gate is the full chain through a real
 * CadRuntime with the constructive vol+COM check at 1e-6 (the same gate G1
 * and G2 passed; the emit layer's own measured deviation is ~3e-7 rel —
 * sketch-solver convergence — so the gate stays at 1e-6, never tighter).
 * Failure means the plan must NOT emit (convert records
 * `emit-chain-unsupported:<reason>`).
 */
export async function rehearseTurnedNut(
  plan: TurnedNutRebuild,
  opts?: RehearsalGateOptions,
): Promise<RehearsalOutcome> {
  await initOcctWasm();
  const finalSrc = renderTurnedNutSource(plan, 'final');
  const r = await runChainSource(finalSrc);
  if (r.failed) return { ok: false, reason: r.failed };
  const volOk = Math.abs(r.vol! - plan.targetVol) <= REL_TOL * Math.max(1, Math.abs(plan.targetVol));
  if (!volOk) return { ok: false, reason: `chain-vol-mismatch: ${r.vol!.toPrecision(8)} vs ${plan.targetVol.toPrecision(8)}` };
  const tc = plan.targetCom;
  const comOk =
    Math.abs(r.com!.x - tc[0]) <= REL_TOL * Math.max(1, Math.abs(tc[0])) &&
    Math.abs(r.com!.y - tc[1]) <= REL_TOL * Math.max(1, Math.abs(tc[1])) &&
    Math.abs(r.com!.z - tc[2]) <= REL_TOL * Math.max(1, Math.abs(tc[2]));
  if (!comOk) {
    return {
      ok: false,
      reason: `chain-com-mismatch: (${r.com!.x.toPrecision(8)},${r.com!.y.toPrecision(8)},${r.com!.z.toPrecision(8)})`,
    };
  }
  return gateFinalChain(finalSrc, opts);
}

// ---- P3-1: planar wire / edge (sketchOnPlane as:'wire') rehearsal gate -------

function renderWireSource(plan: WireRebuild, tag: string): string {
  const prepared = prepareContoursForEmission(
    plan.contours.map((c) => ({ segments: c.segments, closed: c.closed })),
  );
  const contourSrc = prepared
    .map((c) => `{ segments: [${c.segments.map((s) => segmentSource(s as DraftSegment)).join(', ')}], closed: ${c.closed} }`)
    .join(', ');
  return [
    `// P3-1 wire emit rehearsal — ${tag}`,
    `const part0 = cad.sketchOnPlane({ contours: [${contourSrc}], ` +
      `plane: { origin: [${plan.plane.origin.map(num).join(', ')}], ` +
      `normal: [${plan.plane.normal.map(num).join(', ')}], ` +
      `xAxis: [${plan.plane.xAxis.map(num).join(', ')}] }, as: 'wire' })`,
  ].join('\n');
}

/**
 * Convert-time emit rehearsal of one planar wire / edge plan: execute the
 * exact `sketchOnPlane(as:'wire')` emission through a real CadRuntime and
 * compare it against the source `.brp` with the same-kernel surface channel
 * equivalence certificate. Failure rewrites the plan to an explicit
 * `emit-chain-unsupported:*` gap in convert.ts; no unproven wire ships.
 */
export async function rehearseWire(
  plan: WireRebuild,
  opts?: RehearsalGateOptions,
): Promise<RehearsalOutcome> {
  if (!opts?.sourceBrepText) return { ok: false, reason: 'missing-source-brep' };
  await initOcctWasm();
  const finalSrc = renderWireSource(plan, 'final');
  const certificate = await certifyEmission({
    sourceBrepText: opts.sourceBrepText,
    candidateSource: finalSrc,
    tolerance: GATE_TOLERANCE,
    channel: 'surface',
    translatorVersion: opts.translatorVersion,
  });
  if (!certificate.ok) {
    return {
      ok: false,
      reason: `equivalence-gate:${certificate.reason ?? 'failed'}`,
      certificate,
    };
  }
  return { ok: true, certificate };
}

/** W13: exact landed emission source for a single raw analytic edge. */
function renderEdgeSource(plan: EdgeRebuild, tag: string): string {
  if (plan.kind === 'line') {
    return [
      `// P3 T-O single-edge line emit rehearsal — ${tag}`,
      `const part0 = cad.edge([${plan.p0.map(num).join(', ')}], [${plan.p1.map(num).join(', ')}])`,
    ].join('\n');
  }
  if (plan.kind === 'circle') {
    return [
      `// P3 T-O single-edge circle arc emit rehearsal — ${tag}`,
      `const part0 = cad.circleArc([${plan.center.map(num).join(', ')}], ` +
        `[${plan.normal.map(num).join(', ')}], ${num(plan.radius)}, ` +
        `${num(plan.startAngle)}, ${num(plan.endAngle)})`,
    ].join('\n');
  }
  return [
    `// P3 T-O single-edge bspline emit rehearsal (W14) — ${tag}`,
    `const part0 = cad.nurbsCurve(${JSON.stringify({
      degree: plan.degree,
      poles: plan.poles,
      knots: plan.knots,
      multiplicities: plan.multiplicities,
    })})`,
  ].join('\n');
}

/**
 * Convert-time emit rehearsal for a single raw edge plan (W13): compare the
 * exact cad.edge / cad.circleArc emission against the source .brp with the
 * same-kernel surface-channel equivalence certificate. Failure keeps the
 * existing L3′ shape-asset outcome (no unproven curve ships).
 */
export async function rehearseEdge(
  plan: EdgeRebuild,
  opts?: RehearsalGateOptions,
): Promise<RehearsalOutcome> {
  if (!opts?.sourceBrepText) return { ok: false, reason: 'missing-source-brep' };
  await initOcctWasm();
  const finalSrc = renderEdgeSource(plan, 'final');
  const certificate = await certifyEmission({
    sourceBrepText: opts.sourceBrepText,
    candidateSource: finalSrc,
    tolerance: GATE_TOLERANCE,
    channel: 'surface',
    translatorVersion: opts.translatorVersion,
  });
  if (!certificate.ok) {
    return {
      ok: false,
      reason: `equivalence-gate:${certificate.reason ?? 'failed'}`,
      certificate,
    };
  }
  return { ok: true, certificate };
}

/**
 * The T-B1 chain source: per piece a `sketchOnPlane` of its closed
 * all-line polygon contour (the plan's serialized 2D projection) followed
 * by its `extrude`, then the VARIADIC `cad.union` of all pieces (one of the
 * plan's unverified ops — the probe's G2 is its first evidence). Mirrors
 * the landed emission's call layout one-to-one. The terminal variable is
 * always `part0`.
 */
function renderStepUnionSource(plan: StepUnionRebuild, tag: string): string {
  const lines: string[] = [`// P2-R4 T-B1 emit rehearsal — ${tag}`];
  const partVars: string[] = [];
  plan.pieces.forEach((pc, i) => {
    const contour = `{ segments: [${pc.contour.segments.map(segmentSource).join(', ')}] }`;
    lines.push(
      `const f${i} = cad.sketchOnPlane({ contours: [${contour}], ` +
        `plane: { origin: [${pc.plane.origin.map(num).join(', ')}], ` +
        `normal: [${pc.plane.normal.map(num).join(', ')}], ` +
        `xAxis: [${pc.plane.xAxis.map(num).join(', ')}] } })`,
    );
    lines.push(`const p${i} = cad.extrude(f${i}, [${pc.dir.map(num).join(', ')}])`);
    partVars.push(`p${i}`);
  });
  lines.push(`const part0 = cad.union(${partVars.join(', ')})`);
  return lines.join('\n');
}

/**
 * Convert-time emit rehearsal of one step-union plan (plan §3.3 landing,
 * 2026-11-23). The family has NO selector (no chamfer/draft tail —
 * R4-2/R4-3/R4-8 do not apply): the gate is the full chain through a real
 * CadRuntime with the constructive vol+COM check at 1e-6 (the same dual
 * gate the probe's G1+G2 passed). Failure means the plan must NOT emit
 * (convert records `emit-chain-unsupported:<reason>`).
 */
export async function rehearseStepUnion(
  plan: StepUnionRebuild,
  opts?: RehearsalGateOptions,
): Promise<RehearsalOutcome> {
  await initOcctWasm();
  const finalSrc = renderStepUnionSource(plan, 'final');
  const r = await runChainSource(finalSrc);
  if (r.failed) return { ok: false, reason: r.failed };
  const volOk = Math.abs(r.vol! - plan.targetVol) <= REL_TOL * Math.max(1, Math.abs(plan.targetVol));
  if (!volOk) return { ok: false, reason: `chain-vol-mismatch: ${r.vol!.toPrecision(8)} vs ${plan.targetVol.toPrecision(8)}` };
  const tc = plan.targetCom;
  const comOk =
    Math.abs(r.com!.x - tc[0]) <= REL_TOL * Math.max(1, Math.abs(tc[0])) &&
    Math.abs(r.com!.y - tc[1]) <= REL_TOL * Math.max(1, Math.abs(tc[1])) &&
    Math.abs(r.com!.z - tc[2]) <= REL_TOL * Math.max(1, Math.abs(tc[2]));
  if (!comOk) {
    return {
      ok: false,
      reason: `chain-com-mismatch: (${r.com!.x.toPrecision(8)},${r.com!.y.toPrecision(8)},${r.com!.z.toPrecision(8)})`,
    };
  }
  return gateFinalChain(finalSrc, opts);
}
