/**
 * P0 base (docs/plans/2026-12-28-import-brep-reduction-plan.md §4.2): the shared
 * convert-time **rehearsal gate** for parametric candidates.
 *
 * The gate is the single admission primitive every P1 candidate family must
 * pass BEFORE any parametric statement is allowed to ship:
 *
 *   1. STATIC ADMISSION — the candidate snippet is checked by pure text rules
 *      (must define the terminal variable, must be a constructive emission: no
 *      `cad.import_brep`, no runtime escape hatches such as `eval`/`await`). A
 *      candidate that fails admission never touches the kernel.
 *   2. SAME-KERNEL REHEARSAL — the candidate chain (optionally referencing
 *      frozen input shapes rendered as `cad.import_brep({ text })` bindings) is
 *      executed on the converter's own faijs + occt-wasm runtime and compared
 *      against the source object's saved `.brp` via {@link certifyEmission}
 *      (tolerance 1e-8, fail-closed).
 *
 * The outcome is a verdict + certificate; callers decide what "FAIL" means for
 * their family (usually: keep the existing L3′ frozen emission). Nothing is
 * thrown for bad candidates: a runtime failure is a static FAIL verdict.
 *
 * This module only reuses the existing primitives (`certifyEmission`,
 * `GATE_TOLERANCE`) — it adds no new judging criteria and no FreeCAD call.
 */
import {
  certifyEmission,
  GATE_TOLERANCE,
  type CrossKernelPolicy,
  type EquivalenceCertificate,
  type GateChannel,
} from '../equivalence-gate.js';

/** One frozen source shape made available to the candidate snippet by name. */
export interface RehearsalInputShape {
  /** Identifier the candidate snippet references (e.g. `base`). */
  name: string;
  /** Frozen source shape as OCCT BREP text (`assets/*.brp` content). */
  brepText: string;
}

/** Input of {@link rehearseCalls}. */
export interface RehearseCallsInput {
  /**
   * Candidate faijs statements. Must define the terminal variable named by
   * `candidateVar` (default `part0`). Already-rendered code: the rehearsal
   * executes exactly this text, so the landed emission must render the same
   * numbers (full precision literals, radian angle calls).
   */
  source: string;
  /** Terminal variable name defined by `source` (default `part0`). */
  candidateVar?: string;
  /** Frozen source object shape (`Shape.brp` text) the candidate is certified against. */
  sourceBrepText: string;
  /** Optional frozen inputs bound as identifiers before `source` runs. */
  inputs?: readonly RehearsalInputShape[];
  /** Gate channel (default `solid`). */
  channel?: GateChannel;
  /** Defaults to {@link GATE_TOLERANCE} (1e-8); callers should not loosen it. */
  tolerance?: number;
  /** P3 跨内核策略（默认 `'reject'`）；仅按 translator reason 白名单启用。 */
  crossKernelPolicy?: CrossKernelPolicy;
  /** Recorded on the certificate (provenance). */
  translatorVersion?: string;
  /** Extra static admission hook; return a reason string to reject the candidate. */
  admit?: (source: string, candidateVar: string) => string | undefined;
}

export type RehearsalStage = 'static' | 'runtime';

/** Outcome of {@link rehearseCalls}: a verdict, never a throw. */
export interface RehearseCallsOutcome {
  ok: boolean;
  verdict: 'PASS' | 'FAIL';
  /** Which admission layer produced the verdict. */
  stage: RehearsalStage;
  /** Present on FAIL (static rejection reason or certificate reason). */
  reason?: string;
  /** Same-kernel equivalence certificate (present once the runtime ran). */
  certificate?: EquivalenceCertificate;
}

const IDENT_RE = /^[A-Za-z_$][\w$]*$/;

/**
 * Static admission rules (pure text, no kernel):
 *  - a parametric candidate must not re-import frozen geometry (`cad.import_brep`)
 *    — that is the L3′ fallback, not a candidate;
 *  - no runtime escape hatches: the emission is plain declarative `cad.*` calls;
 *  - the terminal variable must be declared by the snippet itself.
 */
export function staticAdmission(source: string, candidateVar: string): string | undefined {
  if (!IDENT_RE.test(candidateVar)) return `invalid-candidate-var:${candidateVar}`;
  const src = source ?? '';
  if (!src.trim()) return 'empty-candidate-source';
  if (/\bcad\s*\.\s*import_brep\b/.test(src)) return 'candidate-uses-import-brep';
  if (/\b(?:eval|Function|require|process|import)\s*\(/.test(src) || /^\s*import\b/m.test(src)) {
    return 'candidate-uses-dynamic-construct';
  }
  if (/\bawait\b/.test(src) || /\btry\s*\{/.test(src) || /\bcatch\s*\(/.test(src)) {
    return 'candidate-uses-runtime-control-flow';
  }
  const decl = new RegExp(`\\b(?:let|const|var)\\s+${candidateVar.replace(/\$/g, '\\$')}\\s*=`);
  if (!decl.test(src)) return `candidate-missing-terminal:${candidateVar}`;
  return undefined;
}

/**
 * Compose the executable rehearsal source: frozen inputs bound first, then the
 * candidate statements verbatim.
 */
export function renderRehearsalSource(
  source: string,
  inputs?: readonly RehearsalInputShape[],
): string {
  const lines: string[] = ['// rehearseCalls candidate'];
  for (const inp of inputs ?? []) {
    if (!IDENT_RE.test(inp.name)) {
      throw new Error(`rehearseCalls: invalid input identifier '${inp.name}'`);
    }
    lines.push(`let ${inp.name} = cad.import_brep({ text: ${JSON.stringify(inp.brepText)} });`);
  }
  lines.push(source);
  return lines.join('\n');
}

/**
 * Run a parametric candidate through the rehearsal gate:
 * static admission first, then same-kernel equivalence against the frozen
 * source `.brp`. Never throws for a bad candidate — the failure is a static
 * `FAIL` outcome carrying the reason/certificate.
 */
export async function rehearseCalls(input: RehearseCallsInput): Promise<RehearseCallsOutcome> {
  const candidateVar = input.candidateVar ?? 'part0';
  const staticReason = staticAdmission(input.source ?? '', candidateVar)
    ?? input.admit?.(input.source ?? '', candidateVar);
  if (staticReason) {
    return { ok: false, verdict: 'FAIL', stage: 'static', reason: staticReason };
  }
  if (!input.sourceBrepText) {
    return { ok: false, verdict: 'FAIL', stage: 'static', reason: 'missing-source-brep' };
  }
  let composed: string;
  try {
    composed = renderRehearsalSource(input.source, input.inputs);
  } catch (e) {
    return { ok: false, verdict: 'FAIL', stage: 'static', reason: String((e as Error)?.message ?? e) };
  }
  const certificate = await certifyEmission({
    sourceBrepText: input.sourceBrepText,
    candidateSource: composed,
    candidateVar,
    tolerance: input.tolerance ?? GATE_TOLERANCE,
    channel: input.channel,
    crossKernelPolicy: input.crossKernelPolicy,
    translatorVersion: input.translatorVersion,
  });
  if (certificate.ok) {
    return { ok: true, verdict: 'PASS', stage: 'runtime', certificate };
  }
  return {
    ok: false,
    verdict: 'FAIL',
    stage: 'runtime',
    reason: certificate.reason ?? 'equivalence-gate-failed',
    certificate,
  };
}