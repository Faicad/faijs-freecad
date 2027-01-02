/**
 * B0 — THE FCStd → .fai conversion pipeline (batch CLI and tests share it;
 * `src/fcstd/cli.ts` is its only CLI). Returns a structured summary; the caller
 * decides exit codes and output formatting (C4: batch driver must never absorb
 * failures).
 *
 * 2026-09-20: the M5.4-era dev script `scripts/fcstd-to-fai-zip.ts` was a second
 * implementation of this same pipeline (no C4 audit, no exit-code contract) and
 * has been deleted. Whether the conversion entry is published or not, this file
 * is the single implementation.
 *
 * Dispositions (plan §2, C4): translated | python-baked | preserved-only.
 * Any other baked reason = translation gap → result.ok = false, no zip
 * written (final check `auditMapping`).
 *
 * P1 (forced-parametric plan, 2026-11-12; policy revised 2026-12-24): after
 * `auditMapping`, the ledger is annotated (`annotateParametricLevels`) and
 * statically gated (`checkParametricPurity`). The gate rejects an **uncertified**
 * frozen load (`cad.import_brep` / `assets/*.brp` / `shape-asset` without a
 * provenance quadruple) as a `brep-dependency:*` gap. A certified L3′ import
 * ships: it is the legitimate last resort on the L1 → L2 → L3 route, not a
 * failure and never a blocked state (AGENTS.md 全量转换、无 block 终态).
 */
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { buildArchiveContract } from './archive-contract.js';
import { resolveDocSemantics } from './doc-semantics.js';
import { unpackFcstd, memberText, brpEmbeddedLocation, brpHasFaces, FCSTD_UNPACK_LIMITS } from './unpack.js';
import type { FcstdArchive } from './unpack.js';
import { parseFilletEdges, type FilletEdgeEntry } from './fillet-edges.js';
import { parseDocumentXml, type FcstdObject, type FcstdDocument, type FcstdProperty } from './document.js';
import { parseSketchObject } from './sketch-parse.js';
import type { ParsedSketchGeom, ParsedSketchWithMeta } from './sketch-parse.js';
import { createNodePlanegcsSolver } from '@faicad/faijs/sketch/node';
import { installPlanegcsDistanceRefCompat } from './planegcs-distance-ref-compat.js';
import { classifySketch } from '@faicad/faijs/sketch';
import { resolveExternalGeometry, resolveExternalAlternatives, resolveMirrorPlaneFace, shapeBrpFile } from './external-geo.js';
import { computeCompoundFilterPlans, isCompoundFilterProxy, type CompoundFilterPlan, type CompoundFilterPlanKernel } from './compound-filter.js';
import { computeBuildingPartPlans, isBuildingPartProxy, type BuildingPartPlan, type BuildingPartPlanKernel } from './arch-buildingpart.js';
import { computePartJoinPlans, isPartJoinProxy, type PartJoinPlan, type PartJoinPlanKernel } from './partjoin.js';
import { computePathArrayPlans, isPathArrayProxy, type PathArrayPlan, type PathArrayPlanKernel } from './patharray.js';
import { computeArchComponentPlans, isArchComponentProxy, type ArchComponentPlan, type ArchComponentPlanKernel } from './arch-component.js';
import { computeArchPanelPlans, isArchPanelProxy, type ArchPanelPlan, type ArchPanelPlanKernel } from './arch-panel.js';
import { computeArchStructurePlans, isArchStructureProxy, type ArchStructurePlan, type ArchStructurePlanKernel } from './arch-structure.js';
import { computeDraftCurvePlans } from './draft-curve.js';
import { computeDraftWirePlans } from './draft-wire.js';
import type { ExternalLink } from './external-geo.js';
import { computeEdgeOrdinalRemap, unstableReplayChainReason, type EdgeRemapKernel, type EdgeOrdinalRemap } from './edge-remap.js';
import { collectVariableDeps, partitionGateFailures } from './gate-failure-order.js';
import { expandDressupFaceSelection, type DressupFaceExpansion } from './dressup-face-expand.js';
import { checkProductViability, countBrepTopology, type ModelKind } from './product-viability.js';
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';
import { bodyFeatureNames, featureBaseChain } from './codegen.js';
import { detectStaleBodyShapes } from './body-stale-shape.js';
import { hasConstraintClosedLoop, selfClosedSplineContours } from './sketch-loop-topology.js';
import { extractContours, solveSketch, toFreeCadGeoms, maxPointDistance } from '@faicad/faijs/sketch';
import type { Contour } from '@faicad/faijs/sketch';
import { fromFreeCadGeoms, fromFreeCadConstraints } from '@faicad/faijs/sketch';
import type { SketchGeom, SketchConstraint } from '@faicad/faijs/sketch';
import { isDraft2DObject, isArchSectionPlaneObject, extractDraftDrawing } from './draft-draw.js';
import type { DraftDrawing } from './draft-draw.js';
import { generateModel, groupMemberNames, isObjectVisible, collectStaticImportOnlyVariables, type GenResult } from './codegen.js';
import { resolveCandidateDocRoots } from './candidate-doc-roots.js';
import { analyzePartFeatureBrp, type AnalyticKernel, type PartFeatureRebuild, type StackedChamferPrismRebuild, type TurnedNutRebuild, type StepUnionRebuild } from './rebuild/brep-analytic.js';
import { computeSubtractiveToolPlans, type SubtractiveToolPlan } from './rebuild/subtractive-tool.js';
import { rehearseStackedChamferPrism, rehearseTurnedNut, rehearseStepUnion, rehearseWire, rehearseEdge } from './rebuild/emit-rehearsal.js';
import { collectLeafParams, sketchConstraintCandidate } from './params.js';
import type { SketchConstraintParam } from './params.js';
import { fcstdObjectLabel } from './expressions.js';
import { setParamContext } from './feature-translate.js';
import { propLinkSubEntries } from './feature-translate.js';
import { jsExpr } from './feature-translate.js';
import type { Placement } from './placement.js';
import { buildOrdinalSequenceWitnessFromHandles, extractSubshapeSignatures, type OrdinalSequenceWitnessResult, type SubshapeWitnessKernel } from './subshape-witness.js';
import { quatToMatrix } from './placement.js';
import { effectivePlacement } from './attachment.js';
import { buildFaiZip } from './build-fai-zip.js';
import { annotateParametricLevels, checkParametricPurity } from './parametric-purity.js';
import { brepAssetLooksLoadable, brepAssetHasSolid, makeProvenance, L3_PRIME_LEVEL } from './l3-prime.js';
import { certifyGeneratedProduct, executeGeneratedProduct, crossKernelPolicyForReason, GATE_TOLERANCE, type EquivalenceCertificate } from './equivalence-gate.js';
import { brepOf } from '@faicad/faijs/shape';
import type { GateSummary } from './container.js';
import { isOk } from '@faicad/faijs/api/result';
import { readZipEntries } from '@faicad/faijs/io/zip';
import { writeZipEntries } from '@faicad/faijs/io';
import {
  STRUCTURAL_TYPES,
  STRUCTURAL_TYPES_EXTENDED,
  isFemStructural,
  isNonModelingType,
} from './structural-types.js';

// Kept on this module's public surface: these sets are part of the
// `./fcstd-convert` contract that the batch project and its tests consume. The
// definitions live in `structural-types.ts` so codegen can share them without
// a circular import.
export { STRUCTURAL_TYPES, STRUCTURAL_TYPES_EXTENDED, isFemStructural };

/** asset key 规范化（去目录、去 `.brp`）。原属 `brep-solids.ts`，D/§7 过渡
 *  移除后只剩转换期登记一处需要。 */
function brepAssetKey(file: string): string {
  return file.replace(/^.*[/\\]/, '').replace(/\.brp$/i, '');
}

/** V2 tolerance: solver must reproduce stored geometry (single source). */
export const SKETCH_T1 = 1e-6;

type SketchSolver = Awaited<ReturnType<typeof createNodePlanegcsSolver>>;
type SketchSolveResult = Awaited<ReturnType<SketchSolver['solve']>>;

/**
 * Fallback search over external-geometry edge candidates (019, 2026-12-24).
 *
 * A sketch can name an external edge whose ordinal no longer matches the frozen
 * source shape (the source feature was rebuilt by a later feature while the link
 * kept the old `EdgeN`). Resolving that ordinal gives the wrong curve, so the
 * direct solve comes back non-converged (`conflicting`) or with a large drift,
 * and the sketch would die at run time as `E_SKETCHC_CONFLICTING`.
 *
 * When the direct solve is not clean, enumerate alternative edges of the SAME
 * source object (see `resolveExternalAlternatives`) and do a bounded
 * coordinate-descent search: hold all links at their current best, swap one
 * link to each candidate, keep any strict drift improvement, and stop at the
 * first combination that converges within `SKETCH_T1`. The search is capped at
 * `EXT_SEARCH_TRIALS` evaluations and two passes so worst-case cost stays small;
 * it only ever replaces the failed mapping with one that actually reproduces
 * the stored geometry (drift measured against the FCStd sketch itself).
 *
 * Returns undefined when no alternative beats the direct solve — the caller then
 * keeps the original behaviour (and its verdict).
 */
const EXT_SEARCH_TRIALS = 256;
const EXT_SEARCH_PASSES = 2;

async function improveExternalMapping(args: {
  externalGeoProp: FcstdProperty | undefined;
  doc: FcstdDocument;
  archive: FcstdArchive;
  placement: FcstdProperty | undefined;
  usable: ExternalLink[];
  geoms: ParsedSketchGeom[];
  drivingConstraints: ParsedSketchWithMeta['constraints'];
  solver: SketchSolver;
}): Promise<{ external: { geoId: number; polyline: [number, number][] }[]; result: SketchSolveResult } | undefined> {
  const alternatives = await resolveExternalAlternatives(
    args.externalGeoProp, args.doc, args.archive, args.placement, args.usable,
  );
  if (alternatives.size === 0) return undefined;

  const toSlot = (l: ExternalLink) => ({ geoId: -3 - l.linkIndex, polyline: l.polyline });
  const driftOf = (r: SketchSolveResult | undefined): number => {
    if (!r || !isOk(r) || !r.value.converged) return Number.POSITIVE_INFINITY;
    try {
      return maxPointDistance(r.value.geoms, args.geoms);
    } catch {
      return Number.POSITIVE_INFINITY;
    }
  };
  const evaluate = async (links: ExternalLink[]): Promise<SketchSolveResult | undefined> => {
    try {
      return await args.solver.solve(args.geoms, args.drivingConstraints, links.map(toSlot));
    } catch {
      return undefined;
    }
  };

  let current = args.usable;
  let bestLinks = current;
  let bestResult = await evaluate(current);
  let bestDrift = driftOf(bestResult);
  let trials = 0;
  // already clean? nothing to do.
  let improved = bestResult !== undefined && isOk(bestResult) && bestResult.value.converged && bestDrift <= SKETCH_T1;

  for (let pass = 0; pass < EXT_SEARCH_PASSES && !improved; pass++) {
    for (const [linkIndex, candidates] of alternatives) {
      for (const cand of candidates) {
        if (trials >= EXT_SEARCH_TRIALS) break;
        trials++;
        const trial = current.map((l) => (l.linkIndex === linkIndex ? cand : l));
        const res = await evaluate(trial);
        const d = driftOf(res);
        if (d < bestDrift) {
          bestDrift = d;
          bestLinks = trial;
          bestResult = res;
          current = trial;
          if (d <= SKETCH_T1) { improved = true; break; }
        }
      }
      if (improved || trials >= EXT_SEARCH_TRIALS) break;
    }
  }

  if (!improved) return undefined;
  return { external: bestLinks.map(toSlot), result: bestResult! };
}

/** Dispositions allowed in a conforming container (C4). */
export const ALLOWED_DISPOSITIONS = new Set(['translated', 'python-baked', 'preserved-only', 'skipped-empty']);

/**
 * Optional knobs for `convertFcstdFile`.
 */
export interface ConvertOptions {
  /**
   * Return the container bytes even when the mapping audit reports gaps.
   *
   * Diagnostics only. C4 requires that a gapped document produces **no
   * product**, and the CLI never sets this — `ok` stays false and the exit
   * code stays 2 regardless. It exists because everything the pipeline built
   * before the audit is otherwise unobservable for exactly the documents that
   * need triage: gaps and non-L0 sketches usually co-occur (a sketch the
   * solver cannot handle usually starves the features built on it), so
   * "which contour assets / mapping entries would this document have had"
   * cannot be answered from `gaps[]` alone.
   */
  keepGappedContainer?: boolean;
}

/** Structured result of one FCStd → .fai conversion; the caller decides exit codes and formatting. */
export interface ConvertSummary {
  /** input file path */
  file: string;
  /** conversion succeeded AND mapping final check passed */
  ok: boolean;
  /** translation gaps (non-Python baked) — empty when ok */
  gaps: { name: string; type: string; reason: string }[];
  /**
   * Disposition buckets (mutually exclusive). `l3Prime` is an **additive**
   * column: L3′ objects also carry one of the four dispositions above, so this
   * is not a fifth disposition and does not change `ok` / gap accounting.
   * Plan §11 KPI keeps L1/L2(rebuilt)/L3′ in separate ledgers.
   */
  counts: { translated: number; pythonBaked: number; preservedOnly: number; baked: number; l3Prime: number };
  sketches: { total: number; l0: number; l1: number; l2: number };
  /** plan §2.1: 产物类别（viability 放行时给出；同时写入 manifest.modelKind） */
  modelKind?: ModelKind;
  /** container bytes (undefined when ok=false, unless `keepGappedContainer`) */
  zip?: Uint8Array;
  /** human-readable failure when the pipeline itself failed */
  error?: string;
  elapsedMs: number;
}

/**
 * C4 final check: reclassify `baked` / leftover `unclassified` entries. A
 * baked disposition is only legitimate for Python-opaque objects
 * (python-baked), structural/datum containers (preserved-only), or preserved
 * display members. Everything else is a translation gap.
 *
 * P1: `unclassified` is the honest initial state (`initialDisposition`); by
 * the time this runs, feature translation has normally settled every entry
 * via `gen.objects` (codegen guarantees full coverage), so a survivor means
 * the pipeline lost track of the object — record it as a gap, never ship it.
 */
function auditMapping(
  mapping: { objects: { name: string; type: string; disposition: string; reason?: string }[] },
): ConvertSummary['gaps'] {
  const gaps: ConvertSummary['gaps'] = [];
  for (const o of mapping.objects) {
    if (o.disposition === 'baked' || o.disposition === 'unclassified') {
      // python-opaque stays legitimate but is renamed for the ledger
      if (o.reason === 'python-opaque') {
        o.disposition = 'python-baked';
      } else if (o.reason === 'sketch-empty-geoms') {
        // K 组（2026-10-03, endstop-v1-2-makerbot）：GeometryList count="0" 的
        // 真空草图对几何零贡献（Document.xml 实证），不构成翻译缺口——如实记为
        // skipped-empty，不再把整个产品拉成 gap。消费者（Pad/Pocket 引用空草图）
        // 会各自按 missing-dependency 记账，不在这里替它们保持红。
        o.disposition = 'skipped-empty';
      } else if (STRUCTURAL_TYPES.has(o.type) || isFemStructural(o.type) || STRUCTURAL_TYPES_EXTENDED.has(o.type)) {
        o.disposition = 'preserved-only';
        o.reason = o.reason
          ?? (isFemStructural(o.type) ? 'fem-simulation'
            : STRUCTURAL_TYPES_EXTENDED.has(o.type) ? 'container-link' : 'structural');
      } else {
        gaps.push({ name: o.name, type: o.type, reason: o.reason ?? 'unspecified' });
      }
    }
  }
  return gaps;
}

/**
 * Convert one FCStd file through the full pipeline (unpack → parse → sketch
 * solving → codegen → container build) and return a structured summary.
 * @param input path to the .FCStd file to convert
 * @param opts optional knobs (see {@link ConvertOptions}); defaults keep the C4 contract
 * @returns a summary with ok=false (and no zip, unless `keepGappedContainer`) on any pipeline failure or translation gap
 */
export async function convertFcstdFile(input: string, opts?: ConvertOptions): Promise<ConvertSummary> {
  const t0 = Date.now();
  const baseName = input.replace(/^.*[/\\]/, '').replace(/\.fcstd$/i, '');
  const fail = (error: string): ConvertSummary => ({
    file: input, ok: false, gaps: [],
    counts: { translated: 0, pythonBaked: 0, preservedOnly: 0, baked: 0, l3Prime: 0 },
    sketches: { total: 0, l0: 0, l1: 0, l2: 0 }, error, elapsedMs: Date.now() - t0,
  });

  let raw: Uint8Array;
  try {
    raw = new Uint8Array(readFileSync(input));
  } catch (e) {
    return fail(`read failed: ${(e as Error).message}`);
  }
  const unpacked = unpackFcstd(raw);
  if (!isOk(unpacked)) return fail(`unpack failed: ${JSON.stringify(unpacked.error)}`);
  const xml = memberText(unpacked.value, 'Document.xml');
  if (xml === undefined) return fail('Document.xml missing');
  const doc = await parseDocumentXml(xml);
  if (!isOk(doc)) return fail(`parse failed: ${doc.error.message}`);

  // M3: solve every sketch (same pipeline as the dev script)
  // faijs 0.54.0 planegcs regression shim — must be installed before ANY solver
  // instance lowers constraints (convert-time here, run-time via prototype).
  await installPlanegcsDistanceRefCompat();
  const solver = await createNodePlanegcsSolver();
  const sketchVerdict = new Map<string, { level: 'L0' | 'L1' | 'L2'; reason?: string; loopCount?: number }>();
  const sketchContours = new Map<string, Contour[]>();
  // A2 (2026-09-28 plan): canonical geoms+constraints per parameterizable sketch —
  // the convert-time solve is now only a FIDELITY PRECHECK; the emitted
  // `cad.createSketch` re-solves at run time (D2 decision (b)).
  const sketchInputs = new Map<string, { geoms: SketchGeom[]; constraints: SketchConstraint[]; external?: { geoId: number; polyline: [number, number][] }[] }>();
  // C2 (2026-09-28 plan): named dimensional constraints lifted to `const p_*`.
  // The candidate list feeds the shared parameter allocator; the index list says
  // which canonical constraint carries the parameter so its `value` can be
  // rewritten to the parameter reference after the table exists.
  const sketchParamCandidates: SketchConstraintParam[] = [];
  const sketchConParamIdx = new Map<string, { idx: number; name: string }[]>();
  for (const obj of doc.value.objects) {
    if (obj.type !== 'Sketcher::SketchObject') continue;
    const sk = parseSketchObject(obj.properties.get('Geometry'), obj.properties.get('Constraints'), false);
    const offPlane = sk.geoms.some((g) => {
      const zs = g.kind === 'point' ? [g.z]
        : g.kind === 'line' ? [g.z1, g.z2]
        : g.kind === 'bspline' ? [g.z1, g.z2] // P4: spline endpoints carry z
        : g.kind === 'parabola' ? [g.vz] // Phase 5: parabola uses vz
        : [g.cz];
      return zs.some((z) => Math.abs(z) > 1e-9);
    });
    const preBlocked =
      offPlane ? 'sketch-geometry-off-plane'
      : sk.geoms.some((g) => !Number.isFinite((g as { x?: number }).x ?? 0)) ? 'unsupported-geometry'
      : undefined;
    if (preBlocked) {
      sketchVerdict.set(obj.name, { level: 'L2', reason: preBlocked });
      continue;
    }
    let external: { geoId: number; polyline: [number, number][] }[] | undefined;
    let externalLinks: ExternalLink[] | undefined;
    if (sk.externalGeoIds.length > 0) {
      const ext = await resolveExternalGeometry(
        obj.properties.get('ExternalGeometry'), doc.value, unpacked.value, obj.properties.get('Placement'),
      );
      // P3-3 (2026-09-24): external EDGES are discretized to polylines — a
      // straight edge yields 2 points, an ARC yields many. The old
      // `length === 2` filter silently dropped every arc link with no
      // failure record (sketch baked `external-geometry-unresolved: no
      // links` while resolveExternalGeometry had actually succeeded). The
      // solver pins multi-point polylines as fixed sampled targets
      // (planegcs-backend M6.3), so any deduped polyline >= 2 is usable.
      // 2026-09-28: a `VertexN` link resolves to a SINGLE point — also a
      // usable fixed target — so the filter is >= 1 now.
      const usable = ext.links.filter((l) => l.polyline.length >= 1);
      if (usable.length === 0) {
        sketchVerdict.set(obj.name, {
          level: 'L2',
          reason: `external-geometry-unresolved: ${ext.failures[0]?.reason ?? 'no links'}`,
        });
        continue;
      }
      // geoId must follow the SOURCE link order (`-3 - linkIndex`), not the
      // position inside `usable`: FreeCAD keeps slot `-3 - i` for the i-th
      // ExternalGeometry entry even when an earlier link fails to resolve, so
      // deriving it from the filtered index shifted every later ref onto a
      // non-existent geoId — dropped silently by the solver's unresolvable
      // check, with no failure record anywhere.
      externalLinks = usable;
      external = usable.map((l) => ({ geoId: -3 - l.linkIndex, polyline: l.polyline }));
    }
    try {
      // G2-3 fix (sketch-capability-gap plan §4.5 step 2): filter out
      // reference (non-driving) constraints before the direct-solve call.
      // The old code passed ALL constraints to solver.solve(), treating
      // isDriving=false constraints as driving — they over-constrained the
      // system. The solver backend already skips isDriving=false on the
      // canonical path (planegcs-backend.ts), but this direct path bypasses
      // that filtering.
      const drivingConstraints = sk.constraints.filter((c) => c.isDriving !== false);
      let r = await solver.solve(sk.geoms, drivingConstraints, external);
      // 019 (2026-12-24): a stale source shape can make the named EdgeN resolve
      // to the wrong curve; the direct solve then conflicts or drifts. Re-map
      // the links by search when that happens (see improveExternalMapping).
      if (external && externalLinks) {
        const direct = isOk(r) ? r.value : undefined;
        let clean = !!direct?.converged;
        if (clean && direct) {
          try {
            clean = maxPointDistance(direct.geoms, sk.geoms) <= SKETCH_T1;
          } catch { clean = false; }
        }
        if (!clean) {
          const improved = await improveExternalMapping({
            externalGeoProp: obj.properties.get('ExternalGeometry'),
            doc: doc.value,
            archive: unpacked.value,
            placement: obj.properties.get('Placement'),
            usable: externalLinks,
            geoms: sk.geoms,
            drivingConstraints,
            solver,
          });
          if (improved) {
            external = improved.external;
            r = improved.result;
          }
        }
      }
      if (!isOk(r)) {
        sketchVerdict.set(obj.name, { level: 'L2', reason: 'solver-error' });
        continue;
      }
      const verdict = classifySketch(r.value, sk.geoms, SKETCH_T1);
      // L0（求解结果与落盘一致）或 L1 delta-exceeds-t1（求解漂移，落盘仍是
      // FreeCAD 的已解算真值）时，都先对比「求解闭环数」与「落盘闭环数」。
      // 如果求解结果丢掉了落盘里存在的闭环（典型：含 ellipse 的草图求解后
      // 断环），该草图不能当开口导线，必须静态回退到落盘的闭环轮廓。
      const solverContoursComparable = verdict.level === 'L0' || verdict.reason === 'delta-exceeds-t1';
      let solvedContours: Contour[] = [];
      if (solverContoursComparable) {
        try {
          solvedContours = extractContours(r.value.geoms);
        } catch {
          solvedContours = [];
        }
      }
      let contours = verdict.level === 'L0' ? solvedContours : [];
      // qq 2026-12-22: extractContours ignores single self-closed spline loops
      // (length>1 gate). Recover them so the sketch is not misread as open.
      if (solverContoursComparable && solvedContours.length === 0) {
        solvedContours = selfClosedSplineContours(r.value.geoms as never) as Contour[];
        if (verdict.level === 'L0') contours = solvedContours;
      }
      // Solver tolerance (~5e-7 here) is wider than contour.js JOIN_TOL (1e-7):
      // an external-geometry-pinned arc join can drift just past the join gate
      // and silently drop one wire from the solved contour set (014 Sketch001:
      // stored geometry has 2 closed loops, solved geometry only chains 1).
      // The stored sketch geometry is FreeCAD's already-solved shape; when the
      // solver loses loops relative to it, the runtime re-solve would emit the
      // same broken profile, so statically fall back to the stored loops (L1).
      let storedContours: Contour[] = [];
      if (solverContoursComparable) {
        try {
          storedContours = extractContours(sk.geoms);
        } catch {
          storedContours = [];
        }
      }
      const solvedLoopCount = verdict.level === 'L0' ? contours.length : solvedContours.length;
      if (solverContoursComparable && storedContours.length > solvedLoopCount) {
        sketchContours.set(obj.name, storedContours);
        sketchVerdict.set(obj.name, {
          ...verdict,
          level: 'L1',
          reason: `sketch-solve-lost-loop: solved ${solvedLoopCount} vs stored ${storedContours.length}`,
          loopCount: storedContours.length,
        });
        continue;
      }
      sketchVerdict.set(obj.name, { ...verdict, loopCount: contours.length });
      if (verdict.level === 'L0') sketchContours.set(obj.name, contours);
      // D2 (b): non-failed outcomes keep the parametric translation — the
      // convert-time solve above stays only as the fidelity precheck; the
      // emitted `cad.createSketch` re-solves at run time. GOTCHA: FcstdSolveOutcome
      // has no `status` field (that is the canonical SolveOutcome) — failed is
      // `!converged && reason === 'failed'`; conflicting must NOT stay
      // parametric: the run-time op rejects the same inconsistent system with
      // E_SKETCHC_CONFLICTING. It falls back statically to the stored solved
      // profile (A5 `cad.profile`), exactly like the projection-unsafe branch.
      const solveFailed = !r.value.converged && (r.value.reason === 'failed' || r.value.reason === 'conflicting');
      if (solveFailed && r.value.reason === 'conflicting') {
        let baked: Contour[] = [];
        try {
          baked = extractContours(sk.geoms);
        } catch {
          baked = [];
        }
        if (baked.length > 0) {
          sketchContours.set(obj.name, baked);
          sketchVerdict.set(obj.name, {
            ...verdict,
            level: 'L1',
            reason: 'sketch-conflicting-stored-profile',
            loopCount: baked.length,
          });
        }
      }
      if (!solveFailed) {
        const geoms = fromFreeCadGeoms(sk.geoms);
        const proj = fromFreeCadConstraints(sk.constraints, geoms);
        // IRON RULE (2026-10-04, see .agents/notes/implemented/process/
        // 2026-10-04-no-runtime-attempts-static-verdicts-only.md): only a
        // sketch whose constraints FULLY project enters the parametric path —
        // unmapped non-empty means part of the constraint set would silently
        // vanish at run time. External geometry refs DO project now (negative
        // Ref anchors): their polylines were resolved statically above and
        // travel with the inputs as `external`, so every ref resolves at
        // run time against pinned fixed points — no run-time attempt.
        if (proj.unmapped.length === 0) {
          // N-4.4 (2026-10-16, USB-micro-B Sketch009): the runtime re-solves
          // the PROJECTED inputs (the emitted `cad.createSketch` payload), not the
          // original FCStd ones. The projection is lossless for mapped kinds,
          // but the runtime hand-off RECOMPUTES arc/bspline/ellipse endpoints
          // from center/radius/angles (project.ts `toFreeCadGeoms`) instead of
          // carrying the solver's pinned endpoints — on a redundantly
          // constrained sketch the solved arc endpoints can miss the pinned
          // line endpoints by ~1e-7, just over contour.js JOIN_TOL (1e-7),
          // and the runtime throws E_SKETCHC_NO_CONTOUR (measured: 1.0048e-7
          // on both arc joins of Sketch009; the convert-time original-input
          // solve — which keeps the solver's own endpoint fields — closes the
          // loop, so the L0 precheck passes and only the run-time path dies).
          // Iron rule: a RUN-FAIL is a convert-time bug — statically decide by
          // running the SAME pipeline the runtime runs (solveSketch +
          // extractContours(toFreeCadGeoms(...)), exactly faces.js
          // shapeFromSolved's NO_CONTOUR condition) on the projected inputs.
          // Scoped to recomputing-endpoint kinds: line/circle/point-only
          // sketches cannot drift (lines carry their solved endpoints
          // verbatim; circles self-close; coincident-pinned line joins are
          // solver-exact), and skipping them keeps the corpus cost flat.
          // Scoped again to sketches codegen actually emits parametrically
          // (codegen's `provablyOpen` discriminator, sketch-loop-topology):
          // a loop-less AND topologically-open sketch is baked from FreeCAD's
          // on-disk geometry — it never reaches the runtime re-solve, so
          // re-deciding it here would only churn the verdict level (L0→L2)
          // without changing the emitted program (door-keeper Sketch001:
          // convert-time loopCount 0 + open topology ⇒ already baked as
          // `sketch-solved-no-closed-loop`; the projected path agrees — 0
          // contours — so there is no runtime attempt to protect).
          // `loopCount` mirrors the value stored in sketchVerdict (0 for
          // non-L0 verdicts — their contour list is never extracted).
          const storedLoopCount = verdict.level === 'L0' ? contours.length : 0;
          const provablyOpen =
            storedLoopCount === 0 &&
            !hasConstraintClosedLoop(geoms, proj.constraints);
          const needsProjectionCheck = !provablyOpen && geoms.some(
            (g) => g.kind === 'arc' || g.kind === 'bspline' || g.kind === 'ellipse',
          );
          let projectionUnsafe: string | undefined;
          if (needsProjectionCheck) {
            try {
              const projected = await solveSketch(geoms, proj.constraints, { solver, external });
              if (!projected.converged) {
                projectionUnsafe = `projected solve status=${projected.status}`;
              } else if (extractContours(toFreeCadGeoms(projected.geoms)).length === 0) {
                projectionUnsafe = 'projected solve produced no closed contour (runtime E_SKETCHC_NO_CONTOUR)';
              } else {
                // G3-2n（fixtures/library 079 Body023 Sketch041）：运行期重解用的
                // 是**投影后**输入，投影可能被静默削弱（外部几何离散折线无法表达
                // 「圆心」参考、InternalAlignment 直径类 refs 缺第三点被后端丢弃），
                // 于是求解器在欠约束系统上给出「最小位移」解——草图整体漂移，
                // 后续拉伸/切除的刀具变成开口薄壳，体积只掉一点点。转换期原始
                // 约束的 solve 同样漂移，但那只影响 verdict 级别；真正致命的是
                // 投影后解与落盘几何不一致。这里直接把投影解与存储几何比对
                // （同一把尺：classifySketch 的 maxPointDistance / SKETCH_T1），
                // 超差即判投影不安全，走 A5 死轮廓回退。
                const drift = maxPointDistance(toFreeCadGeoms(projected.geoms), toFreeCadGeoms(geoms));
                if (drift > SKETCH_T1) {
                  projectionUnsafe = `projected solve drifted ${drift.toExponential(3)} from stored geometry`;
                }
              }
            } catch (e) {
              projectionUnsafe = `projected solve threw: ${String((e as Error).message).slice(0, 80)}`;
            }
          }
          if (projectionUnsafe) {
            // 投影后弧端点漂移出 JOIN_TOL / 欠约束漂移 ⇒ 运行期 `cad.createSketch`
            // 得不到授权几何。不进入参数化路径（不写 sketchInputs），改用 FCStd
            // 落盘的已解算轮廓走既有 A5 死轮廓回退 `cad.profile`（convert-time
            // 静态决定）。L1 的 verdict 不带轮廓，必须在此补提，否则 codegen 的
            // `usable` 判据（level!==L2 && loopCount>0 && contours）不成立，草图
            // 会退成 gap。
            let baked: Contour[] = [];
            try {
              baked = extractContours(sk.geoms);
            } catch {
              baked = [];
            }
            if (baked.length > 0) sketchContours.set(obj.name, baked);
            sketchVerdict.set(obj.name, {
              ...verdict,
              level: baked.length > 0 ? 'L1' : verdict.level,
              reason: `sketch-projected-no-closed-loop: ${projectionUnsafe}`,
              loopCount: baked.length,
            });
            continue;
          }
          sketchInputs.set(obj.name, { geoms, constraints: proj.constraints, external });
        }
        // C2: correlate every projected constraint with its FCStd source, in
        // input order minus the unmapped indices (`unmapped` is exactly the
        // projection's own rejection ledger, so the two can never disagree).
        const unmapped = new Set(proj.unmapped.map((u) => u.index));
        const label = fcstdObjectLabel(obj) ?? obj.name;
        const lifted: { idx: number; name: string }[] = [];
        let idx = 0;
        for (let i = 0; i < sk.constraints.length; i++) {
          if (unmapped.has(i)) continue;
          const src = sk.constraints[i]!;
          const cand = sketchConstraintCandidate(obj.name, label, src);
          if (cand) {
            sketchParamCandidates.push(cand);
            lifted.push({ idx, name: cand.constraint });
          }
          idx++;
        }
        if (lifted.length > 0) sketchConParamIdx.set(obj.name, lifted);
      }
    } catch (e) {
      // G-OOM（2026-12-21，fixtures/bench freecad-2002df3ce7_reference）：
      // planegcs 的 WASM 构建是**固定 16 MiB 堆**（编译期未开
      // ALLOW_MEMORY_GROWTH，宿主传 INITIAL_MEMORY 无效——实测 heap 恒为
      // 16777216）。该系统 213 图元 / 398 约束，求解在 ~195 图元处越过上限
      // 直接 `Aborted(OOM)`；宿主无法扩容（三种算法 LM/DogLeg/BFGS 同样 OOM）。
      // 这不是「草图不可解」的证据：FCStd 里存的就是已求解的几何（FreeCAD 显示
      // 口径）。此时从**存储几何**提取闭合环，走既有的 A5 死轮廓分支
      // （codegen 对 L2 不发射轮廓，否则 Pad 必然 pad-missing-profile）——几何
      // 与源文件逐段一致，不是近似。仍无环可提时保持原 gap。
      const msg = (e as Error).message ?? '';
      if (/Aborted\(OOM\)|RuntimeError: abort/i.test(msg)) {
        try {
          const contours = extractContours(sk.geoms);
          if (contours.length > 0) {
            sketchVerdict.set(obj.name, {
              level: 'L1',
              reason: `solver-oom-stored-profile(${contours.length} loops)`,
              loopCount: contours.length,
            });
            sketchContours.set(obj.name, contours);
            continue;
          }
        } catch {
          // fall through to the plain gap — an extraction failure must not
          // masquerade as a usable profile.
        }
      }
      sketchVerdict.set(obj.name, { level: 'L2', reason: `solver-throw: ${msg.slice(0, 60)}` });
    }
  }

  // M4/M5: translate + codegen
  // H3: attachment-resolved placements — an attached sketch's stored Placement
  // is recomputed by FreeCAD from Support ∘ AttachmentOffset; resolve the chain
  // so non-XY-plane sketches land on their support frame (fall back to the
  // stored value when the attachment is deactivated or unresolvable).
  const placements = new Map<string, Placement>();
  const objectsByName = new Map(doc.value.objects.map((o) => [o.name, o]));
  for (const obj of doc.value.objects) {
    placements.set(obj.name, effectivePlacement(obj, placements, objectsByName));
  }

  // A1 (2026-09-29): rebuild Draft drawing objects (`Part::Part2DObjectPython`)
  // from their frozen Shape .brp geometry — each wire is re-emitted as a
  // `ProfileLoop` and placed by `cad.sketchOnPlane` (see codegen.ts / draft-draw.ts).
  // The superseded `cad.draw` pen-chain emission was removed.
  const draftDrawings = new Map<string, DraftDrawing>();
  for (const obj of doc.value.objects) {
    if (!isDraft2DObject(obj) && !isArchSectionPlaneObject(obj)) continue;
    if (!obj.properties.get('Shape')?.children[0]?.attributes['file']) continue; // no frozen shape → not drawable
    try {
      const d = await extractDraftDrawing(obj, unpacked.value, placements.get(obj.name));
      if (d) draftDrawings.set(obj.name, d);
    } catch {
      // leave unbuilt — the object falls through to its previous handling
    }
  }
  // H7: objects whose Shape is stored as a ZIP .brp member (pure-Shape
  // carriers, e.g. Part::Feature) — collected from the archive members so the
  // translator can record `shape-asset` instead of a translation gap.
  // H7 follow-up: SubShape carriers (feature result caches in Body-less
  // PartDesign files) join the same set — the translator only honors SubShape
  // evidence for features whose SubShape .brp member exists.
  // GOTCHA (PadTest, 2026-09-21): non-modeling types are EXCLUDED. A
  // `PartDesign::Plane` also has a Shape .brp — the plane face — so the
  // generic rule imported it as a solid and the Body chain unioned the datum
  // plane into the part (a bare face cannot take part in the boolean). A
  // datum's shape is support geometry for attachment/up-to resolution.
  const shapeCarriers = new Set<string>();
  // E4: objects whose Shape/SubShape `file` attribute points at a missing or
  // ZERO-BYTE member (FC_site_simple-102: `Site.Shape.brp` exists but is 0
  // bytes). They must surface as an explicit convert-time gap — without this
  // the object falls through to python-opaque and the broken-asset fact is
  // silently swallowed into `python-baked` (the product then reports no
  // geometry instead of naming the defect).
  const brokenShapeAssets = new Set<string>();
  for (const obj of doc.value.objects) {
    if (isNonModelingType(obj.type)) continue;
    const shapeFile = obj.properties.get('Shape')?.children[0]?.attributes['file'];
    const subShapeFile = obj.properties.get('SubShape')?.children[0]?.attributes['file'];
    const shapeOk = shapeFile !== undefined && !!memberText(unpacked.value, shapeFile);
    const subShapeOk = subShapeFile !== undefined && !!memberText(unpacked.value, subShapeFile);
    if (shapeOk || subShapeOk) shapeCarriers.add(obj.name);
    else if (shapeFile !== undefined || subShapeFile !== undefined) brokenShapeAssets.add(obj.name);
  }

  // qq 2026-12-22: shape carriers whose frozen .brp contains NO solid (faces/
  // wires only: SubShapeBinder reference surfaces, Surface::Filling, ...).
  // Statically read from the TShapes `So` records. They can stay as imported
  // reference geometry, but must never be folded into a Body's solid chain
  // (`cad.union(chain, faces)` -> kernel fuse failed).
  const solidlessShapeAssets = new Set<string>();
  // W6c（2027-01-01）：无 solid 但含 shell 的面壳复合体。FeatureSlice 的冻结
  // Shape 落在这些对象上时，faijs cad.split 会丢失 shell 包装（v2 判 shell 计数
  // 1→0），因此不静态翻译，保持 L3′ shape-asset；纯面（0 shell）与 solid 可翻译。
  const surfaceShellShapeAssets = new Set<string>();
  // plan §2.3/§2.4 (2026-12-22): 冻结 .brp 是 CASCADE 文本但零拓扑记录（只有
  // `Co` 空 compound，如 轴线 BuildingPart、侧面花纹尝试 Projection_Object_cs）。
  // `cad.import_brep` 在运行期对这种空资产必然抛错（loadBrep 的 hasAnyTopology
  // 守卫），所以转换期静态判为 preserved-only `empty-shape-asset`，不发射。
  const emptyShapeAssets = new Set<string>();
  // 冻结 Shape 自身是多 solid（CompSolid/多体）的 carrier：faijs 的 intersect
  // 不会对多体 import 结果自动分布，MultiCommon 不能直接用语义交集（会静默空集）。
  const multiSolidShapeAssets = new Set<string>();
  for (const obj of doc.value.objects) {
    if (!shapeCarriers.has(obj.name)) continue;
    const shapeFile = obj.properties.get('Shape')?.children[0]?.attributes['file']
      ?? obj.properties.get('SubShape')?.children[0]?.attributes['file'];
    if (shapeFile === undefined) continue;
    const bytes = unpacked.value.members.get(shapeFile);
    if (!brepAssetHasSolid(bytes)) solidlessShapeAssets.add(obj.name);
    const topo = countBrepTopology(bytes === undefined ? undefined : new TextDecoder().decode(bytes));
    if (!brepAssetHasSolid(bytes) && topo !== undefined && topo.shells > 0) {
      surfaceShellShapeAssets.add(obj.name);
    }
    if (topo !== undefined && topo.solids > 1) multiSolidShapeAssets.add(obj.name);
    if (topo !== undefined && topo.solids + topo.shells + topo.faces + topo.wires + topo.edges + topo.vertices === 0) {
      emptyShapeAssets.add(obj.name);
    }
  }

  // W6 阶段 2（2027-01-01）：CompoundFilter 静态计划。Base 的保存态 Shape `.brp`
  // 就是 FreeCAD 当时 childShapes() 的输入；同一 occt 内核读它判定顶层类型/同质
  // 子件档与数量，再按 FreeCAD 同款 flags 规则解析 items（int / slice / Invert），
  // 越界、混合 compound、非 specific-items 一律静态拒绝（对象保持自身 L3′）。
  const compoundFilterPlans = new Map<string, CompoundFilterPlan>();
  const compoundFilterObjects = doc.value.objects.filter((o) => isCompoundFilterProxy(o));
  if (compoundFilterObjects.length > 0) {
    try {
      const kernel = (await initOcctWasm()) as unknown as CompoundFilterPlanKernel;
      for (const [name, plan] of computeCompoundFilterPlans(doc.value, unpacked.value.members, kernel)) {
        compoundFilterPlans.set(name, plan);
      }
    } catch (e) {
      const why = `compound-filter-plan-kernel-unavailable:${e instanceof Error ? e.message : String(e)}`;
      for (const o of compoundFilterObjects) compoundFilterPlans.set(o.name, { ok: false, reason: why });
    }
  }

  // W8（2027-01-02）：ArchBuildingPart.BuildingPart 面提取配方（arch-buildingpart.ts）。
  // 仅当文档内存在 ArchBuildingPart.BuildingPart 且其保存态 Shape 非空（emptyShapeAssets
  // 优先 preserved-only）时才初始化/复用 occt 内核读各成员保存态 .brp 的顶层类型与
  // 逐 solid 面数；任一成员不可静态解析 → 计划失败，对象保持既有 L3′ shape-asset。
  const buildingPartPlans = new Map<string, BuildingPartPlan>();
  const buildingPartObjects = doc.value.objects.filter((o) => isBuildingPartProxy(o) && !emptyShapeAssets.has(o.name));
  if (buildingPartObjects.length > 0) {
    try {
      const kernel = (await initOcctWasm()) as unknown as BuildingPartPlanKernel;
      for (const [name, plan] of computeBuildingPartPlans(doc.value, unpacked.value.members, kernel)) {
        buildingPartPlans.set(name, plan);
      }
    } catch (e) {
      const why = `buildingpart-plan-kernel-unavailable:${e instanceof Error ? e.message : String(e)}`;
      for (const o of buildingPartObjects) buildingPartPlans.set(o.name, { ok: false, reason: why });
    }
  }

  // W8（2027-01-02）：JoinFeatures._PartJoinFeature 的 shapeOfMaxVol 静态序号配方
  // （partjoin.ts）。用同一 occt 内核在保存态 Base/Tool 形状上复算同款 cut 取体积最大子件。
  const partJoinPlans = new Map<string, PartJoinPlan>();
  const partJoinObjects = doc.value.objects.filter((o) => isPartJoinProxy(o));
  if (partJoinObjects.length > 0) {
    try {
      const kernel = (await initOcctWasm()) as unknown as PartJoinPlanKernel;
      for (const [name, plan] of computePartJoinPlans(doc.value, unpacked.value.members, kernel)) {
        partJoinPlans.set(name, plan);
      }
    } catch (e) {
      const why = `partjoin-plan-kernel-unavailable:${e instanceof Error ? e.message : String(e)}`;
      for (const o of partJoinObjects) partJoinPlans.set(o.name, { ok: false, reason: why });
    }
  }

  // W8（2027-01-02）：Draft PathArray 副本刚体变换静态计划（patharray.ts）。用同一
  // occt 内核读 PathObject 保存态 .brp，按 FreeCAD placements_on_path 的固定数量等分
  // 规则求弧长点并换算为相对 baseVar 的 pla_i ∘ inv(Base.Placement)。
  const pathArrayPlans = new Map<string, PathArrayPlan>();
  const pathArrayObjects = doc.value.objects.filter((o) => isPathArrayProxy(o));
  if (pathArrayObjects.length > 0) {
    try {
      const kernel = (await initOcctWasm()) as unknown as PathArrayPlanKernel;
      for (const [name, plan] of computePathArrayPlans(
        doc.value,
        unpacked.value.members,
        kernel,
        (name) => placements.get(name),
      )) {
        pathArrayPlans.set(name, plan);
      }
    } catch (e) {
      const why = `patharray-plan-kernel-unavailable:${e instanceof Error ? e.message : String(e)}`;
      for (const o of pathArrayObjects) pathArrayPlans.set(o.name, { ok: false, reason: why });
    }
  }

  // W9（2027-01-02）：ArchComponent.Component 纯 Base 拷贝/refine 静态计划（arch-component.ts）。
  // 仅当存在 ArchComponent.Component 时初始化/复用 occt 内核读 Base 保存态 .brp 判定是否含
  // solid（决定发射 cad.unifySameDomain 还是 cad.clone）；条件不满足时计划失败保持 L3′。
  const archComponentPlans = new Map<string, ArchComponentPlan>();
  const archComponentObjects = doc.value.objects.filter((o) => isArchComponentProxy(o));
  if (archComponentObjects.length > 0) {
    try {
      const kernel = (await initOcctWasm()) as unknown as ArchComponentPlanKernel;
      for (const [name, plan] of computeArchComponentPlans(doc.value, unpacked.value.members, kernel)) {
        archComponentPlans.set(name, plan);
      }
    } catch (e) {
      const why = `archcomponent-plan-kernel-unavailable:${e instanceof Error ? e.message : String(e)}`;
      for (const o of archComponentObjects) archComponentPlans.set(o.name, { ok: false, reason: why });
    }
  }

  // W10（2027-01-02）：ArchPanel._Panel 单面挤出/多 sheet/clone 静态计划（arch-panel.ts）。
  // 用同一 occt 内核读 Base 保存态 .brp 检查无 solid、恰有一面并取自动法向；条件不满足保持 L3′。
  const archPanelPlans = new Map<string, ArchPanelPlan>();
  const archPanelObjects = doc.value.objects.filter((o) => isArchPanelProxy(o));
  if (archPanelObjects.length > 0) {
    try {
      const kernel = (await initOcctWasm()) as unknown as ArchPanelPlanKernel;
      for (const [name, plan] of computeArchPanelPlans(doc.value, unpacked.value.members, kernel)) {
        archPanelPlans.set(name, plan);
      }
    } catch (e) {
      const why = `archpanel-plan-kernel-unavailable:${e instanceof Error ? e.message : String(e)}`;
      for (const o of archPanelObjects) archPanelPlans.set(o.name, { ok: false, reason: why });
    }
  }

  // W10（2027-01-02）：ArchStructure._Structure 纯 Base solid 拷贝/refine 静态计划（arch-structure.ts）。
  const archStructurePlans = new Map<string, ArchStructurePlan>();
  const archStructureObjects = doc.value.objects.filter((o) => isArchStructureProxy(o));
  if (archStructureObjects.length > 0) {
    try {
      const kernel = (await initOcctWasm()) as unknown as ArchStructurePlanKernel;
      for (const [name, plan] of computeArchStructurePlans(doc.value, unpacked.value.members, kernel)) {
        archStructurePlans.set(name, plan);
      }
    } catch (e) {
      const why = `archstructure-plan-kernel-unavailable:${e instanceof Error ? e.message : String(e)}`;
      for (const o of archStructureObjects) archStructurePlans.set(o.name, { ok: false, reason: why });
    }
  }

  // W11（2027-01-02）：Draft BSpline / BezCurve 静态曲线计划（draft-curve.ts）。
  // 纯静态读取 Points/Closed/Parameterization/Degree；不满足边界时计划失败，保持 L3′。
  const draftCurvePlans = computeDraftCurvePlans(doc.value, unpacked.value.members);
  // W12（2027-01-02）：Draft Wire / Draft._Wire 静态折线/闭合多边形计划。
  const draftWirePlans = computeDraftWirePlans(doc.value, unpacked.value.members);

  // P8: parse the binary PropertyFilletEdges members for Part::Chamfer /
  // Part::Fillet objects (edge selection + sizes do NOT live in Document.xml).
  const filletEdgesData = new Map<string, FilletEdgeEntry[]>();
  for (const obj of doc.value.objects) {
    if (obj.type !== 'Part::Chamfer' && obj.type !== 'Part::Fillet') continue;
    const file = obj.properties.get('Edges')?.children[0]?.children[0]?.attributes['file']
      ?? obj.properties.get('Edges')?.children[0]?.attributes['file'];
    if (!file) continue;
    const parsed = parseFilletEdges(unpacked.value.members.get(file));
    if (parsed) filletEdgesData.set(obj.name, parsed);
  }

  // Mirrored face references: the translator is synchronous, so any
  // `MirrorPlane → <Feature>.FaceN` ref is pre-resolved here (kernel read of
  // the frozen .brp — resolveMirrorPlaneFace). Failures stay unmapped: the
  // translator then bakes with mirrored-plane-ref-unsupported, and the
  // specific kernel-side reason is not needed twice.
  const mirrorPlanes = new Map<string, { normal: [number, number, number]; at: [number, number, number] }>();
  // inline LinkSub reader (feature-translate's propLinkSub is private):
  // <LinkSub value="Pad"><Sub value="Face3"/></LinkSub> → { obj, subs }
  const linkSubOf = (o: FcstdObject, name: string): { obj: string; subs: string[] } | undefined => {
    const el = o.properties.get(name)?.children[0];
    const objName = el?.attributes['value'];
    if (!objName) return undefined;
    return { obj: objName, subs: (el?.children ?? []).map((c) => c.attributes['value'] ?? '') };
  };
  for (const obj of doc.value.objects) {
    if (obj.type !== 'PartDesign::Mirrored') continue;
    const planeRef = linkSubOf(obj, 'MirrorPlane');
    if (!planeRef || !/^Face\d+$/.test(planeRef.subs[0] ?? '')) continue;
    const resolved = await resolveMirrorPlaneFace(planeRef.obj, planeRef.subs[0]!, doc.value, unpacked.value);
    if ('normal' in resolved) mirrorPlanes.set(planeRef.obj, resolved);
  }

  // Pocket / Pad UpToFace face references: same static pre-resolution (kernel
  // read of the frozen .brp), keyed `<feature>:<FaceN>` in the SAME map — the
  // translator is synchronous, both consumers just look up their key shape.
  // Non-planar target faces (007: Pad UpToFace on a Revolution cone) leave no
  // entry → Pad falls back to its frozen cumulative Shape instead of emitting
  // a faceRef that the kernel up-to rejects at run time.
  for (const obj of doc.value.objects) {
    if (obj.type !== 'PartDesign::Pocket' && obj.type !== 'PartDesign::Pad') continue;
    const upTo = linkSubOf(obj, 'UpToFace');
    if (!upTo || !/^Face\d+$/.test(upTo.subs[0] ?? '')) continue;
    const resolved = await resolveMirrorPlaneFace(upTo.obj, upTo.subs[0]!, doc.value, unpacked.value);
    if ('normal' in resolved) mirrorPlanes.set(`${upTo.obj}:${upTo.subs[0]}`, resolved);
  }

  // P2-F1 (plan 2026-11-13-p2f1-part-feature-brep-analytic): convert-time
  // analytic rebuild plans for Part::Feature shape carriers — the kernel walks
  // each frozen `Shape` .brp (the sanctioned static-read pattern of
  // resolveMirrorPlaneFace / draft-draw; no run-time attempts) and either
  // CONSTRUCTIVELY verifies a prism (candidate cap face extruded in the kernel
  // at convert time, volume matched to 1e-6 relative) or records an explicit
  // gap reason. Every verdict is therefore decided before any code is emitted
  // (iron rule); the translator stays synchronous by reading this map.
  const partFeatureRebuilds = new Map<string, PartFeatureRebuild>();
  // P3: source .brp text + conversion-time equivalence certificates for L2 chains.
  const partFeatureBrpText = new Map<string, string>();
  const gateCertificates = new Map<string, EquivalenceCertificate>();
  const negativeSolidAssets = new Set<string>();
  // P2-R3 Tier H: Part::MultiCommon joins the analytic-rebuild targets — its
  // frozen boolean result is just another shape carrier (the HJC_040 Insert
  // family's `Common` verifies as a pocket-prism; it was the last import_brep
  // blocking those files). Same map, same translator branch.
  const p2f1Targets = doc.value.objects.filter(
    (o) => (o.type === 'Part::Feature' || o.type === 'Part::MultiCommon') && shapeCarriers.has(o.name),
  );
  // `negativeSolidAssets` is consumed ONLY by Part::MultiFuse operand filtering
  // (feature-translate.ts). Probing every gap solid with fromBREP+getVolume is
  // dead work for all other objects and catastrophically slow on large/complex
  // BREPs (library2/068 Common003 ~13s; qq/百花缭乱 19MB BREP). Collect the
  // MultiFuse operand names once; the probe result is identical for consumers.
  const negativeProbeNeeded = new Set<string>();
  for (const obj of doc.value.objects) {
    if (obj.type !== 'Part::MultiFuse') continue;
    const listEl = obj.properties.get('Shapes')?.children[0];
    for (const link of listEl?.children ?? []) {
      const v = link.attributes['value'];
      if (v) negativeProbeNeeded.add(v);
    }
  }
  if (p2f1Targets.length > 0) {
    const kernel = (await initOcctWasm()) as unknown as AnalyticKernel;
    for (const obj of p2f1Targets) {
      const shapeFile = obj.properties.get('Shape')?.children[0]?.attributes['file'];
      if (!shapeFile) continue;
      const brpText = memberText(unpacked.value, shapeFile);
      if (!brpText) continue;
      partFeatureBrpText.set(obj.name, brpText);
      const r = analyzePartFeatureBrp(kernel, brpText);
      partFeatureRebuilds.set(obj.name, r);
      if (r.tier === 'gap' && negativeProbeNeeded.has(obj.name)) {
        const bytes = unpacked.value.members.get(shapeFile);
        if (brepAssetHasSolid(bytes)) {
          try {
            const h = kernel.fromBREP(brpText);
            if (h) {
              const vol = kernel.getVolume(h);
              kernel.release(h);
              if (Number.isFinite(vol) && vol < 0) negativeSolidAssets.add(obj.name);
            }
          } catch { /* static probe refused; leave positive/unknown */ }
        }
      }
    }
    // P2-R4 T-A (plan §3.2): every stacked-chamfer-prism plan — single or a
    // compound member — goes through the convert-time emit rehearsal BEFORE
    // any code is emitted (iron rule): selector synthesis + exact-set proof
    // (R4-2 forbids ordinals, R4-3 requires the proof) and the full-chain
    // constructive vol+COM gate through a real CadRuntime. Success fills the
    // groups' proven selectors (the translator reads them); failure rewrites
    // the whole object's rebuild to an explicit `emit-chain-unsupported` gap
    // — an unproven chain never ships, and a failed compound member gaps the
    // compound (members only ever ship complete).
    for (const [name, rebuild] of partFeatureRebuilds) {
      // P3 gate needs one source shape for one candidate chain; compound plans
      // aggregate several members and are handled by their own per-root path.
      const gateOpts = rebuild.tier === 'compound'
        ? undefined
        : { sourceBrepText: partFeatureBrpText.get(name) };
      const recordOutcome = (outcome: Awaited<ReturnType<typeof rehearseStackedChamferPrism>>): boolean => {
        if (outcome.certificate && !gateCertificates.has(name)) gateCertificates.set(name, outcome.certificate);
        if (!outcome.ok) {
          partFeatureRebuilds.set(name, { tier: 'gap', reason: `emit-chain-unsupported:${outcome.reason}` });
          return true;
        }
        return false;
      };
      const stackedMembers: StackedChamferPrismRebuild[] =
        rebuild.tier === 'stacked-chamfer-prism' ? [rebuild]
          : rebuild.tier === 'compound'
            ? rebuild.solids.filter(
                (s): s is StackedChamferPrismRebuild => s.tier === 'stacked-chamfer-prism',
              )
            : [];
      for (const plan of stackedMembers) {
        const outcome = await rehearseStackedChamferPrism(plan, gateOpts);
        if (recordOutcome(outcome)) break;
      }
      // P2-R4 T-C (plan §3.2): every turned-nut plan — single or a compound
      // member — goes through the same convert-time emit rehearsal (the
      // family has no selector; the gate is the full-chain constructive
      // vol+COM check). Failure rewrites the whole object's rebuild to an
      // explicit `emit-chain-unsupported` gap — an unproven chain never
      // ships, and a failed compound member gaps the compound.
      const turnedMembers: TurnedNutRebuild[] =
        rebuild.tier === 'turned-nut' ? [rebuild]
          : rebuild.tier === 'compound'
            ? rebuild.solids.filter(
                (s): s is TurnedNutRebuild => s.tier === 'turned-nut',
              )
            : [];
      for (const plan of turnedMembers) {
        const outcome = await rehearseTurnedNut(plan, gateOpts);
        if (recordOutcome(outcome)) break;
      }
      // P2-R4 T-B1 (plan §3.3): every step-union plan — single or a compound
      // member — goes through the same convert-time emit rehearsal (the
      // family has no selector; the gate is the full-chain constructive
      // vol+COM check through the 4×sketchOnPlane→extrude→variadic-union
      // chain). Failure rewrites the whole object's rebuild to an explicit
      // `emit-chain-unsupported` gap — an unproven chain never ships, and a
      // failed compound member gaps the compound.
      const stepUnionMembers: StepUnionRebuild[] =
        rebuild.tier === 'step-union' ? [rebuild]
          : rebuild.tier === 'compound'
            ? rebuild.solids.filter(
                (s): s is StepUnionRebuild => s.tier === 'step-union',
              )
            : [];
      for (const plan of stepUnionMembers) {
        const outcome = await rehearseStepUnion(plan, gateOpts);
        if (recordOutcome(outcome)) break;
      }
      // P3-1：平面 wire / edge 计划走 `sketchOnPlane(as:'wire')` 同核
      // surface 通道等价证书；失败整对象 `emit-chain-unsupported:*` 回退 L3′。
      if (rebuild.tier === 'wire') {
        const outcome = await rehearseWire(rebuild, gateOpts);
        recordOutcome(outcome);
      }
      // W13：单条解析边（line / circle-arc）走 cad.edge / cad.circleArc 同核
      // surface 通道等价证书；失败整对象回退 L3′。
      if (rebuild.tier === 'edge') {
        const outcome = await rehearseEdge(rebuild, gateOpts);
        recordOutcome(outcome);
      }
    }
  }

  // P1-8（2026-12-29）：Pocket（选面 profile / 方向偏离 / 依赖缺失 / UpToFace
  // 实体面回退前）与 Hole 的减性刀体静态求解。转换期 kernel 读落盘 .brp 构造性
  // 验证（AddSubShape 与切除量一致，否则派生 base−result 刀体），只把验证通过
  // 的 plan 交给同步 translator；无 plan 的对象保持原有 L3′ 回退逐位不变。
  const subtractiveToolRebuilds = new Map<string, SubtractiveToolPlan>();
  if (doc.value.objects.some((o) => o.type === 'PartDesign::Hole' || o.type === 'PartDesign::Pocket')) {
    const kernel = (await initOcctWasm()) as unknown as AnalyticKernel;
    const plans = computeSubtractiveToolPlans(
      kernel,
      doc.value.objects,
      (f) => memberText(unpacked.value, f),
    );
    for (const [name, plan] of plans) subtractiveToolRebuilds.set(name, plan);
  }

  // G3-2b: FCStd EdgeN → rebuilt-chain ordinal remaps per PartDesign
  // fillet/chamfer (convert-time fingerprint pre-play on the frozen
  // cumulative Base .brp vs the kernel-replayed chain — edge-remap.ts).
  // The translator is synchronous, so verdicts arrive pre-computed;
  // ok:false entries stay in the map and mean "bake this feature".
  const edgeRemaps = new Map<string, EdgeOrdinalRemap>();
  // S3 C3：PartDesign dressup 的 FaceN 选择 → 基座边序号静态展开（convert-time kernel）。
  const dressupFaceExpansions = new Map<string, DressupFaceExpansion>();
  // G3-2d: Part-workbench fillet/chamfer carry the same EdgeN-anchoring
  // problem as the PartDesign ones (their Base IS the boolean tree result).
  const g3Targets = doc.value.objects.filter(
    (o) => o.type === 'PartDesign::Fillet' || o.type === 'PartDesign::Chamfer'
      || o.type === 'Part::Fillet' || o.type === 'Part::Chamfer',
  );
  if (g3Targets.length > 0) {
    const kernel = (await initOcctWasm()) as unknown as EdgeRemapKernel;
    // N-4.4: 运行期以 contour 形态发射的草图（parametric `cad.createSketch` 或 L0
    // fallback `cad.profile`）→ 其解算 contour 的边数。edge-remap 用它核对
    // profile 特征重放的冻结草图 Shape 边数：不符即域漂移（内环几何），
    // 诚实 bake。L1/L2 草图（运行期整体 bake 成资产）不入表。
    const profileContourEdgeCounts = new Map<string, number>();
    for (const [name, contours] of sketchContours) {
      profileContourEdgeCounts.set(name, contours.reduce((n, c) => n + c.segments.length, 0));
    }
    // G3-2d: name of the loose boolean tree root a Part-workbench feature
    // anchors at — walk Base/Tool/Shapes links upward to the last boolean
    // node (its frozen Shape is the EdgeN domain the ordinals reference).
    const looseTreeRootOf = (startName: string): string | undefined => {
      const BOOLEAN = new Set(['Part::Fuse', 'Part::MultiFuse', 'Part::Cut']);
      let current = startName;
      const seen = new Set<string>();
      for (;;) {
        if (seen.has(current)) return current;
        seen.add(current);
        const o = doc.value.objects.find((x) => x.name === current);
        if (!o) return current;
        const parent = doc.value.objects.find((x) =>
          BOOLEAN.has(x.type)
          && (x.properties.get('Base')?.children[0]?.attributes['value'] === current
            || x.properties.get('Tool')?.children[0]?.attributes['value'] === current
            || (x.properties.get('Shapes')?.children[0]?.children.some((c) => c.attributes['value'] === current) ?? false)),
        );
        if (!parent) return current;
        current = parent.name;
      }
    };
    for (const obj of g3Targets) {
      const baseRef = linkSubOf(obj, 'Base');
      if (!baseRef) continue;
      const baseFeatureName = baseRef.obj;
      const baseObj = doc.value.objects.find((o) => o.name === baseFeatureName);
      const baseBrpFile = baseObj ? shapeBrpFile(baseObj) : undefined;
      // the chain the Base lives in (its Body's feature order); a Body-less
      // Part-workbench Base is a boolean tree — replay the whole tree (G3-2d)
      const ownerBody = doc.value.objects.find(
        (o) => o.type === 'PartDesign::Body' && bodyFeatureNames(o, doc.value.objects).includes(baseFeatureName),
      );
      const chainFeatureNames = ownerBody
        ? (featureBaseChain(doc.value.objects, baseFeatureName) ?? bodyFeatureNames(ownerBody, doc.value.objects))
        : [baseFeatureName];
      const looseTreeRoot = ownerBody ? undefined : looseTreeRootOf(baseFeatureName);
      // W3-1：unstable-chain 只看重放实际覆盖的链前缀（链首..Base，含 Base）。
      // Base 之后的 Pattern/Mirrored/Loft/Thickness 不进入 buildReplayOps，
      // 不再作为拒绝 remap 的理由；非 PartDesign 基座（Part-workbench 图元 /
      // 布尔树）交给 buildLooseReplayOps 重放（不可重放时它会给出具体 reason）。
      const unstableChain = unstableReplayChainReason(
        baseFeatureName,
        chainFeatureNames,
        (n) => doc.value.objects.find((o) => o.name === n)?.type,
      );
      if (unstableChain !== undefined) {
        // qq 的 unstable-chain 门（Pattern/Mirrored/Loft/Thickness 链前缀）跳过
        // 重放式 remap；但「跳过」不能变成「赌原始 EdgeN」——翻译器在缺
        // remap 条目时按恒等序发射 cad.fillet，078 Fillet（Base=Pocket003，
        // 链含 Mirrored）实测运行期选错边 E_FILLET_RADIUS_TOO_LARGE，
        // 整件 RUN-FAIL（v8 有 remap 时因 frozen edge 37 degenerate 诚实
        // 回退导入 Fillet.Shape.brp）。故只要该特征自带冻结 Shape 资产，
        // 就登记 ok:false，让翻译器走 frozenShapeFallback（G3-2i）导入自身
        // `.Shape`（FCStd 保存态即真值口径）；无资产时保持原行为。
        if (shapeCarriers.has(obj.name)) {
          edgeRemaps.set(obj.name, { ok: false, reason: 'unstable-chain' });
        }
        continue;
      }
      // only the REFERENCED EdgeN ordinals need a unique match (R-C: the
      // full-30 uniqueness is over-conservative on symmetric geometry)
      const only = (baseRef.subs ?? [])
        .map((s) => /^Edge(\d+)$/.exec(s)?.[1])
        .filter((n): n is string => n !== undefined)
        .map(Number);
      const __remap = await computeEdgeOrdinalRemap({
        kernel, doc: doc.value, archive: unpacked.value, chainFeatureNames, baseFeatureName, baseBrpFile,
        looseTreeRoot, only: only.length > 0 ? only : undefined,
        profileContourEdgeCounts,
        // N-5.1: pass the solved contours so parametric profiles replay from
        // the same face the runtime builds (ordinal domain == runtime domain)
        emittedSketchContours: sketchContours,
        // W3-4: 自定义方向 Pocket 的运行期发射走静态刀体 plan（P1-8）；重放必须
        // 用同一 plan 构造刀体，否则切除边域与冻结累积体分叉。
        subtractiveToolPlans: subtractiveToolRebuilds,
      });
      edgeRemaps.set(obj.name, __remap);
    }
    // S3 C3：只对含 FaceN（或 Edge+Face 混合）选择的 PartDesign Fillet/Chamfer
    // 做基座冻结 .brp 的 Face→边界边展开；失败写精确 reason，翻译器保持 L3′。
    for (const obj of doc.value.objects) {
      if (obj.type !== 'PartDesign::Fillet' && obj.type !== 'PartDesign::Chamfer') continue;
      const baseRef = linkSubOf(obj, 'Base');
      const subs = baseRef?.subs ?? [];
      if (!subs.some((s) => /^Face[1-9][0-9]*$/.test(s))) continue;
      const baseObj = doc.value.objects.find((o) => o.name === baseRef!.obj);
      const baseBrpFile = baseObj ? shapeBrpFile(baseObj) : undefined;
      const brpText = baseBrpFile ? memberText(unpacked.value, baseBrpFile) : undefined;
      dressupFaceExpansions.set(obj.name, expandDressupFaceSelection({ brpText, subs, kernel }));
    }
  }

  // S1b: conversion-time subshape witnesses for targets that are actually
  // referenced as sub-element anchors (Fillet/Chamfer Base, Surface::Filling
  // BoundaryEdges, Binder Support). Only these targets pay the kernel cost.
  // S1b：参数化 L1/L2 目标的序号见证，由转换期等价门在同一轮执行里附带产出
  // （候选 shape 的准确来源）；先按对象名收集会被子元素引用的锚点目标。
  const subshapeTargetNames = new Set<string>();
  for (const obj of doc.value.objects) {
    if (obj.type === 'PartDesign::Fillet' || obj.type === 'PartDesign::Chamfer'
      || obj.type === 'Part::Fillet' || obj.type === 'Part::Chamfer') {
      const base = linkSubOf(obj, 'Base');
      if (base?.obj) subshapeTargetNames.add(base.obj);
    } else if (obj.type === 'Surface::Filling') {
      const list = obj.properties.get('BoundaryEdges')?.children[0];
      for (const c of list?.children ?? []) {
        const link = c.tagName === 'Link' || c.tagName === 'LinkSub' ? c : null;
        if (!link) continue;
        const target = link.attributes['obj'] ?? link.attributes['value'];
        if (target) subshapeTargetNames.add(target);
      }
    } else if (obj.type === 'PartDesign::ShapeBinder' || obj.type === 'PartDesign::SubShapeBinder') {
      // S2：Binder 的单一显式子元素（FaceN/EdgeN/VertexN）要经 StaticSubelement
      // 序号见证；把它引用的目标对象纳入 S1b 全序列签名见证目标集。整对象
      // clone 不需要序号见证；多子元素/路径不支持的组合在翻译期直接回退。
      const entries = propLinkSubEntries(obj, 'Support');
      if (entries?.length === 1) {
        const e = entries[0]!;
        const rawSub = (e.sub ?? '').trim();
        if (rawSub.length > 0 && !rawSub.includes('/')) {
          const leaf = rawSub.includes('.') ? rawSub.slice(rawSub.lastIndexOf('.') + 1) : rawSub;
          if (/^(Face|Edge|Vertex)\d+$/.test(leaf)) {
            const makeFace = obj.type === 'PartDesign::SubShapeBinder'
              && (obj.properties.get('MakeFace')?.children[0]?.attributes['value'] !== 'false');
            if (!(makeFace && leaf.startsWith('Edge'))) subshapeTargetNames.add(e.obj);
          }
        }
      }
    }
  }
  const parametricOrdinalWitnesses = new Map<string, OrdinalSequenceWitnessResult>();

  // C1/C2/C4 (2026-09-28 plan): lift the document's leaf parameters BEFORE
  // codegen — the translator must know them to keep bound properties symbolic
  // (C3), and codegen emits them as `const p_*` headers in the modules that
  // reference them (C1). The table is injected as a module context exactly like
  // the existing docContext, because `translateObject`'s signature is shared by
  // the whole call graph.
  const paramTable = collectLeafParams(doc.value.objects, sketchParamCandidates);
  setParamContext(paramTable);
  // C2: rewrite each lifted sketch constraint's value to its parameter
  // reference. The canonical type declares `value?: number`; the reference is a
  // JsExpr that the M5 renderer emits verbatim, and the run-time `cad.createSketch`
  // re-solves with the parameter's value — the geometry is identical to the
  // convert-time solve (the `const` default IS that value).
  for (const [sketch, lifted] of sketchConParamIdx) {
    const inputs = sketchInputs.get(sketch);
    if (!inputs) continue;
    for (const { idx, name } of lifted) {
      const p = paramTable.refName(sketch, 'Constraints', name);
      const c = inputs.constraints[idx];
      if (p === undefined || c === undefined) continue;
      (c as unknown as { value?: unknown }).value = jsExpr(p);
    }
  }

  let gen: GenResult;
  // P3 root-level gate state (visible after the codegen try block for mapping).
  const rootGateCerts = new Map<string, EquivalenceCertificate>();
  const rootGateFailures = new Map<string, EquivalenceCertificate>();
  let gateSummary: GateSummary | undefined;
  // P3-1：门覆盖记账（fallback / consumer-root）必须在门块结束后仍可查，
  // 供 mapping.json 的静态覆盖标注与 `src/gate-coverage.ts` 断言使用。
  const gateFrozenNames = new Set<string>();
  const gateInternalNames = new Set<string>();
  let gateUnprovenGap: string | undefined;
  try {
    // Pre-placed assets: skip cad.place ONLY when the .brp's embedded location
    // EQUALS the Document Placement (Section: embedded z=1500 == doc (0,0,1500)
    // → already placed once). When they differ (Section002: embedded
    // (1500,0,600) vs doc (0,600,1500)) the two compose — the place must still
    // be emitted, targeting the residual (doc − embedded) transform.
    // 2026-10-03 (FCBL_chair_upholstered): equality now covers ROTATION too —
    // the old check compared only the translation, so a pure-rotation embed
    // (90°X, zero translation) read as "no embedding" and the child asset was
    // `cad.place`-ed a second time (degenerate sheet → kernel fuse failure).
    const prePlacedAssets = new Set<string>();
    for (const obj of doc.value.objects) {
      if (!shapeCarriers.has(obj.name)) continue;
      // 011 (Arch BuildingPart, App::GeometryPython, 2026-12-27): this scripted
      // object's saved Shape is the compound of its members ALREADY in world
      // coordinates (each child placed), while the object's own Placement is
      // NOT baked into Shape — truth reads `o.Shape` directly, so the saved
      // `.brp` IS the truth shape (bbox/area equal truth exactly). The `.brp`
      // header has no top-level Location (transform is baked per face), so
      // `brpEmbeddedLocation` returns null and the M8.3 `cad.place` re-applied
      // BuildingPart's rotation a second time (size rel 0.016/0.293/0.130).
      // Static type rule: App::GeometryPython Shape is authoritative as saved.
      if (isWorldFrameShapeObject(obj.type)) {
        prePlacedAssets.add(obj.name);
        continue;
      }
      const shapeFile = obj.properties.get('Shape')?.children[0]?.attributes['file']
        ?? obj.properties.get('SubShape')?.children[0]?.attributes['file'];
      if (!shapeFile) continue;
      const member = unpacked.value.members.get(shapeFile);
      if (!member) continue;
      const embedded = brpEmbeddedLocation(member);
      if (!embedded) continue; // identity/absent → normal place path
      const pl = placements?.get(obj.name);
      if (!pl) continue;
      // embedded rows are [r00 r01 r02 tx]; the placement quaternion gives the
      // same rotation matrix (row-major, 3×3) plus translation p.
      const m = quatToMatrix(pl.q);
      let equal = true;
      for (let r = 0; r < 3 && equal; r++) {
        for (let c = 0; c < 3; c++) {
          if (Math.abs(embedded[r]![c]! - m[r * 3 + c]!) > 1e-6) { equal = false; break; }
        }
        if (Math.abs(embedded[r]![3]! - pl.p[r]!) > 1e-6) equal = false;
      }
      if (equal) prePlacedAssets.add(obj.name);
    }
    // G-wire (2026-12-21, fixtures/library 015): shape-asset objects whose
    // frozen .brp is a pure WIRE (`Surfaces 0`). A Part::Extrusion fed by one
    // must wrap the base with `cad.faceFromWire` before `cad.extrude`.
    const wireProfileObjects = new Set<string>();
    for (const obj of doc.value.objects) {
      if (!shapeCarriers.has(obj.name)) continue;
      const shapeFile = obj.properties.get('Shape')?.children[0]?.attributes['file']
        ?? obj.properties.get('SubShape')?.children[0]?.attributes['file'];
      if (!shapeFile) continue;
      const member = unpacked.value.members.get(shapeFile);
      if (!member) continue;
      if (!brpHasFaces(member)) wireProfileObjects.add(obj.name);
    }
    // sketch-only 文档（plan §1.2 / S5 续查）：只有草图与元数据对象 ⇒ 提前告知
    // codegen 按 sketch2d 发射草图全部边（createSketch 只导出闭合环）。
    const sketchOnlyDoc =
      doc.value.objects.some((o) => o.type === 'Sketcher::SketchObject') &&
      doc.value.objects.every((o) => o.type === 'Sketcher::SketchObject' || isNonModelingType(o.type));
    // 0 字节的 `Shape` .brp 在 FreeCAD 读文档时 `Part.read` 失败、o.Shape=null：
    // 静态判定不消费、不作 root，与真值 pick_roots 对齐（飞羽2.2 Offset、
    // 曲面异形吊坠无 Tip Body）。
    const nullShapeFiles = new Set<string>(
      [...unpacked.value.members.entries()]
        .filter(([k, v]) => k.endsWith('.brp') && v.length === 0)
        .map(([k]) => k),
    );
    // P3-3（2026-12-28）：按样本名硬编码的静态冻结清单 `freeze-overrides.ts` 已删除。
    // 转换期等价门（下方 gate 块）对每个有保存态 solid `.brp` 的对象做同核比较，
    // 失败即静态降级 L3′——实证 060/085/093/103/074 停用旧清单后 v2 判定与旧清单
    // 逐件一致（见 docs/plans/2026-12-27-guaranteed-match-plan.md 实施记录）。
    // `rootOverrides` 现在只由门块写入，作为发射期的「本对象已冻结」登记表。
    const rootOverrides = new Map<string, { asset: string; source: string; reason?: string }>();
    // P1-6（2026-12-30）：SubShapeBinder MakeFace=true 的边选择静态证明。
    // 转换期读 Binder 自己保存态 Shape `.brp`：只有零 solid/shell/face 且
    // 至少一条边的纯边复合体，才证明 MakeFace 没把这些边面化（qq/41、
    // 扫描示例、启明星等语料实测），允许按边 compound 发射；其余仍回退。
    const binderEdgeOnlyNames = new Set<string>();
    const binderWholeCloneProofNames = new Set<string>();
    const binderEdgeCandidates = doc.value.objects.filter((o) =>
      o.type === 'PartDesign::SubShapeBinder'
      && (o.properties.get('MakeFace')?.children[0]?.attributes['value'] !== 'false'),
    );
    if (binderEdgeCandidates.length > 0) {
      const kernel = (await initOcctWasm()) as unknown as {
        fromBREP(text: string): number;
        getSubShapes(shape: number, type: string): number[];
        makeCompound(shapes: number[]): number;
        getVolume?(shape: number): number;
        release(shape: number): void;
      };
      const wKernel = kernel as unknown as SubshapeWitnessKernel;
      const objectsByName = new Map(doc.value.objects.map((o) => [o.name, o]));
      const sigTokens = (sigs: ReturnType<typeof extractSubshapeSignatures>, type: 'edge' | 'face' | 'vertex'): string[] => {
        if ('error' in sigs) return [];
        return sigs[type]
          .map((s) => [
            s.type, s.geometry,
            s.measure.toFixed(6),
            ...s.points.map((p) => p.map((n) => n.toFixed(7)).join(',')),
          ].join('|'))
          .sort();
      };
      for (const o of binderEdgeCandidates) {
        const f = shapeBrpFile(o);
        const brp = f ? memberText(unpacked.value, f) : undefined;
        if (!brp) continue;
        let h: number | undefined;
        try {
          h = kernel.fromBREP(brp);
          const solids = kernel.getSubShapes(h, 'solid').length;
          const shells = kernel.getSubShapes(h, 'shell').length;
          const faces = kernel.getSubShapes(h, 'face').length;
          const edges = kernel.getSubShapes(h, 'edge').length;
          if (solids === 0 && shells === 0 && faces === 0 && edges > 0) {
            binderEdgeOnlyNames.add(o.name);
          }
          // P1-6 续（2026-12-30）：SubShapeBinder MakeFace=true 的整对象
          // Support 也要静态证明。仅当所有 Support 都是整对象（无子元素）、
          // 目标非草图、且同核签名（边/面/顶点多重集 + 体积）与
          // compound(目标 .brp) 完全一致时，才证明 MakeFace 未改变整对象
          // 形状，允许 cad.clone 成员 + compound。覆盖 日月（Projection_Object）、
          // 曲面异形（4 个 Surface/Mirror 对象）、百花缭乱（Binder/Binder003）、
          // 瓶子造型切割（Binder001）等；签名不符的混合 Binder001 仍回退。
          const entries = propLinkSubEntries(o, 'Support') ?? [];
          if (entries.length > 0 && entries.every((e) => (e.sub ?? '').trim() === '')) {
            const targetHandles: number[] = [];
            let comp: number | undefined;
            try {
              let ok = true;
              for (const ent of entries) {
                const t = objectsByName.get(ent.obj);
                if (!t || t.type === 'Sketcher::SketchObject') { ok = false; break; }
                const tf = shapeBrpFile(t);
                const tbrp = tf ? memberText(unpacked.value, tf) : undefined;
                if (!tbrp) { ok = false; break; }
                targetHandles.push(kernel.fromBREP(tbrp));
              }
              if (ok && targetHandles.length > 0) {
                comp = kernel.makeCompound(targetHandles);
                const a = extractSubshapeSignatures(wKernel, h);
                const b = extractSubshapeSignatures(wKernel, comp);
                if (!('error' in a) && !('error' in b)) {
                  let eq = true;
                  for (const tp of ['edge', 'face', 'vertex'] as const) {
                    const ta = sigTokens(a, tp);
                    const tb = sigTokens(b, tp);
                    if (ta.length !== tb.length || ta.some((x, i) => x !== tb[i])) { eq = false; break; }
                  }
                  if (eq && kernel.getVolume) {
                    const va = kernel.getVolume(h);
                    const vb = kernel.getVolume(comp);
                    if (Math.abs(va - vb) > 1e-6 * Math.max(1, Math.abs(va))) eq = false;
                  }
                  if (eq) binderWholeCloneProofNames.add(o.name);
                }
              }
            } catch {
              // 任一目标/签名比较失败：不进入证明集合（保守回退 L3′）。
            } finally {
              if (comp !== undefined) {
                try { kernel.release(comp); } catch { /* best-effort */ }
              }
              for (const t of targetHandles) {
                try { kernel.release(t); } catch { /* best-effort */ }
              }
            }
          }
        } catch {
          // 读取失败保持保守：不进纯边证明集合，Binder 仍按原因回退 L3′。
        } finally {
          if (h !== undefined) {
            try { kernel.release(h); } catch { /* best-effort */ }
          }
        }
      }
    }
    let binderStaticDisabled = false;
    const countImportBrep = (g: GenResult): number => {
      const re = /cad\.import_brep\(/g;
      let n = (g.code.match(re) ?? []).length;
      for (const f of g.files) n += (f.code.match(re) ?? []).length;
      return n;
    };
    const runGenerate = (gateWitnessTargets?: ReadonlySet<string>): GenResult => generateModel(
      doc.value, sketchVerdict, sketchContours, baseName, placements, shapeCarriers,
      brokenShapeAssets, filletEdgesData, prePlacedAssets, sketchInputs, draftDrawings,
mirrorPlanes, edgeRemaps, paramTable.list, partFeatureRebuilds, wireProfileObjects, solidlessShapeAssets, negativeSolidAssets, emptyShapeAssets,
      // 空文档（0 对象）：codegen 需要提前知道，才能按 §2.5 发射空 assembly 而不是
      // 零语句脚本（其余类别由下方 viability 静态判出，写 manifest.modelKind）。
      doc.value.objects.length === 0 ? 'empty' : sketchOnlyDoc ? 'sketch2d' : undefined,
      detectStaleBodyShapes(doc.value.objects, (f) => memberText(unpacked.value, f)),
      nullShapeFiles,
      multiSolidShapeAssets,
      rootOverrides.size > 0 ? rootOverrides : undefined,
      subtractiveToolRebuilds,
      parametricOrdinalWitnesses,
      dressupFaceExpansions,
      gateWitnessTargets,
      binderEdgeOnlyNames,
      binderWholeCloneProofNames,
      binderStaticDisabled,
      compoundFilterPlans,
      surfaceShellShapeAssets,
      buildingPartPlans,
      partJoinPlans,
      pathArrayPlans,
      archComponentPlans,
      archPanelPlans,
      archStructurePlans,
      draftCurvePlans,
      draftWirePlans,
    );
    const hasBinderObjects = doc.value.objects.some((o) =>
      o.type === 'PartDesign::ShapeBinder' || o.type === 'PartDesign::SubShapeBinder');
    const tGen0 = Date.now();
    gen = runGenerate();
    if (hasBinderObjects) {
      // P1-6 铁律「不新增 import_brep」：转换期静态比较新 Binder 展开 vs 关闭
      // P1-6 的旧发射基线（纯生成、确定性，无运行期尝试）。若展开导致任何模块
      // 多带出 import_brep（典型 qq/日月同辉：引用非 Body 中间 Part::Cut 把
      // Cut+Extrude 上游拉进模块 12→14），整份文档回退旧 Binder 口径重生成，
      // 绝不提交 import 数上升的产物。
      const legacyGen = generateModel(
        doc.value, sketchVerdict, sketchContours, baseName, placements, shapeCarriers,
        brokenShapeAssets, filletEdgesData, prePlacedAssets, sketchInputs, draftDrawings,
        mirrorPlanes, edgeRemaps, paramTable.list, partFeatureRebuilds, wireProfileObjects, solidlessShapeAssets, negativeSolidAssets, emptyShapeAssets,
        doc.value.objects.length === 0 ? 'empty' : sketchOnlyDoc ? 'sketch2d' : undefined,
        detectStaleBodyShapes(doc.value.objects, (f) => memberText(unpacked.value, f)),
        nullShapeFiles,
        multiSolidShapeAssets,
        rootOverrides.size > 0 ? rootOverrides : undefined,
        subtractiveToolRebuilds,
        parametricOrdinalWitnesses,
        dressupFaceExpansions,
        undefined,
        binderEdgeOnlyNames,
        binderWholeCloneProofNames,
        true,
        compoundFilterPlans,
        surfaceShellShapeAssets,
        buildingPartPlans,
        partJoinPlans,
        pathArrayPlans,
        archComponentPlans,
        archPanelPlans,
        archStructurePlans,
        draftCurvePlans,
        draftWirePlans,
      );
      const candImports = countImportBrep(gen);
      const legacyImports = countImportBrep(legacyGen);
      if (process.env.FAIJS_GATE_TRACE) console.error(`[gate-trace] binder-imports candidate=${candImports} legacy=${legacyImports}`);
      if (candImports > legacyImports) {
        binderStaticDisabled = true;
        gen = runGenerate();
      }
    }
    if (process.env.FAIJS_GATE_TRACE) console.error(`[gate-trace] initial runGenerate ms=${Date.now() - tGen0} mainLen=${gen.code.length} modules=${gen.files.length}`);

    // P3 conversion-time gate (published faijs/occt-wasm runtime):
    // execute the generated product once, certify every shape-bearing solid
    // object with a saved `.brp` against it, and statically rewrite failing
    // objects to L3′ imports, then regenerate. No FreeCAD call, no runtime
    // try/catch in the product.
    //
    // Fail-closed (2026-12-27 hardening): an object may keep a parametric
    // emission only when the gate issued a PASS certificate against the
    // *current* generated product. Gate runtime errors, thrown gate calls,
    // missing outputs and pass-limit exhaustion all freeze the pending objects
    // to L3′ — an uncertified emission never ships silently. Certificates from
    // an earlier pass are cleared whenever regeneration changes the product.
    {
      const GATE_MAX_PASSES = 16;
      // solid 通道门目标的源 BREP 文本预算（字符≈字节）：超过则静态 fail-closed
      // 冻结 L3′，不做 GProp 同核测量（依据见 gateSources 构建处注释；068 根
      // Compound 1.73MB / 903 面实测单侧 measure 197s，1.08MB 的 Fusion 仅 ~6s）。
      const GATE_SOLID_SOURCE_BUDGET_CHARS = 1_500_000;
      const gateAttempted = new Set<string>();
      // 内部参数化基座（被 Body 模块 DCE 剪掉、非门根）的 C2 见证探测：
      // 每个目标只探测一次；失败保持缺省回退，不做重复尝试。
      const internalOrdinalProbeAttempted = new Set<string>();
      // N4 lifted（2026-12-28）：文档根与复合成员不再无条件冻结为 L3′，而是与
      // 其它有保存态的形状对象一样进入同核等价门：几何/拓扑通过证书 → 保留参数化；
      // 失败 → 静态回退 L3′（certificate 原因写入 mapping，不再用整类早退）。
      const docSemantics = resolveDocSemantics(doc.value, nullShapeFiles);
      // N4：文档层根与候选根清单（resolveCandidateDocRoots）同口径。
      // 无实体根（空 Body 等）时 truth 退到 sketch2d fallback：保存态 Shape 有
      // 边/顶点的 Sketch 自身即根（qq/13、Cure、Helloworld4_）。把这类 Sketch
      // 根纳入冻结/直通，避免非 solid 根继续走参数化重建产生 wire/verts 分解与
      // optimalBoundingBox 漂移。
      let docRootNames = new Set(docSemantics.roots);
      if (docRootNames.size === 0) {
        const candidateRoots = resolveCandidateDocRoots(
          doc.value,
          Object.fromEntries(unpacked.value.members),
        );
        if (candidateRoots) docRootNames = new Set(candidateRoots);
      }
      // Composite roots (Group/Compound) are assembled from their visible
      // members; freeze those members as well so the compound is built from
      // source BREP bytes rather than parametric rebuilds.
      // 语义 composites 只记录根级复合体、且 accepted 排除了草图；嵌套 Group
      // （如 Group286 → Group292）里的可见草图成员同样贡献组 Shape 的线框边，
      // N4 lifted（2026-12-28）：仅用于非 solid 根/复合成员的纳入判断与语义注释，
      // 根/复合成员不再走整类冻结，而是进入下方同核等价门。
      const compositeMembers = new Set<string>();
      for (const c of docSemantics.composites.values()) {
        for (const m of c.visibleMemberNames) compositeMembers.add(m);
      }
      const byDocName = new Map(doc.value.objects.map((o) => [o.name, o]));
      for (const obj of doc.value.objects) {
        if (obj.type !== 'App::DocumentObjectGroup') continue;
        for (const m of groupMemberNames(obj)) {
          const mo = byDocName.get(m);
          if (mo && isObjectVisible(mo)) compositeMembers.add(m);
        }
      }
      const compositeMemberNames = compositeMembers;
      const freezeRoot = (
        src: { name: string; shapeFile: string; overrideOut: string },
        reason: string,
      ): boolean => {
        if (rootOverrides.has(src.overrideOut)) return false;
        rootOverrides.set(src.overrideOut, {
          asset: src.shapeFile.replace(/\.brp$/, ''),
          source: src.name,
          reason,
        });
        gateCertificates.delete(src.name);
        rootGateCerts.delete(src.name);
        // S1b：目标被冻结为 L3′ 后不再是参数化见证目标；后续生成按 direct-import
        // 路径选序号，陈旧见证不得再被消费。
        parametricOrdinalWitnesses.delete(src.name);
        // N5（2026-12-28，library/101 + library2/048 桶和违规）：同一对象可能先被判
        // internal（no-output）、后在 runtimeError/重生成后路径被冻结；若不从
        // internal 集合移除就会同时计入 fallback 与 internal，导致
        // certified+fallback+internal > targets。冻结即归 fallback 桶。
        gateInternalNames.delete(src.name);
        gateFrozenNames.add(src.name);
        return true;
      };
      for (let pass = 0; ; pass++) {
        // Object-level gate over every shape-bearing solid object (covers group/
        // multi-root documents where resolveDocumentRoots leaves only containers
        // without a `.brp`, e.g. library2/085 Rustic hinge).
        const byName = new Map(gen.objects.map((o) => [o.name, o]));
        const rootVarMap = generatedRootVariableMap(gen.code);
        // W6b-2（2027-01-01）：BOPTools FeatureSlice 的 cad.split 只是候选；
        // 若下游对象（CompoundFilter 的 childShapes、Body 根等）在同核等价门
        // 里失败，先把上游 slice 候选回滚成 L3′ 形状资产（与改动前 HEAD 的
        // shape-asset 路线一致），下一 pass 再重裁下游，避免「slice 候选失败/
        // 改变拓扑身份」连带把下游冻结成额外 import_brep（import 不升门槛）。
        const callByOut = new Map<string, GenResult['objects'][number]['calls'][number]>();
        const sliceCandidateByVar = new Map<string, string>();
        for (const o of gen.objects) {
          for (const c of o.calls ?? []) callByOut.set(c.out, c);
        }
        for (const o of gen.objects) {
          if (o.variable && o.reason?.startsWith('boptools-slice-')
            && callByOut.get(o.variable)?.op === 'cad.split') {
            sliceCandidateByVar.set(o.variable, o.name);
          }
        }
        const gateDeps = collectVariableDeps(
          [gen.code, ...gen.files.map((f) => f.code)],
          gen.objects,
        );
        // 从失败对象自身的输入沿依赖图反向找上游 slice 候选（不含失败对象自己：
        // 它若本身就是 slice 候选，gate 失败时应直接按 L3′ 冻结该对象）。
        const sliceAncestorsOf = (variable: string | undefined): { name: string; variable: string }[] => {
          if (!variable) return [];
          const found = new Map<string, { name: string; variable: string }>();
          const seen = new Set<string>();
          const stack: string[] = [...(gateDeps.get(variable) ?? [])];
          while (stack.length > 0) {
            const v = stack.pop()!;
            if (seen.has(v)) continue;
            seen.add(v);
            const sliceName = sliceCandidateByVar.get(v);
            if (sliceName) found.set(sliceName, { name: sliceName, variable: v });
            for (const ref of gateDeps.get(v) ?? []) if (!seen.has(ref)) stack.push(ref);
          }
          return [...found.values()];
        };
        const freezeSliceCandidate = (name: string, variable: string, consumer: string): boolean => {
          const aObj = byDocName.get(name);
          if (!aObj) return false;
          const aShapeFile = aObj.properties.get('Shape')?.children[0]?.attributes['file'];
          if (!aShapeFile) return false;
          const aOverride = gateOverrideOut(aObj, variable, gen);
          if (!aOverride || rootOverrides.has(aOverride)) return false;
          if (!freezeRoot(
            { name, shapeFile: aShapeFile, overrideOut: aOverride },
            `equivalence-gate:slice-rollback-for:${consumer}`,
          )) return false;
          gateAttempted.add(name);
          return true;
        };
        const rollbackSliceAncestors = (variable: string | undefined, consumer: string): boolean => {
          if (sliceAncestorsOf(variable).length === 0) return false;
          // 任一门的下游失败都先一次性回滚本轮所有仍在发射 cad.split 的 slice
          // 候选（与 HEAD 的 shape-asset 路线一致），下一 pass 再重裁；这样避免
          // 多 slice 产品逐个回滚多跑昂贵门 pass，也保证 import 不升。
          let rolled = false;
          for (const [v, name] of sliceCandidateByVar) {
            if (freezeSliceCandidate(name, v, consumer)) rolled = true;
          }
          return rolled;
        };
        let preFrozen = false;
        const gateSources: {
          name: string; variable: string; sourceBrepText: string;
          shapeFile: string; overrideOut: string;
          channel?: 'surface';
          crossKernelPolicy: ReturnType<typeof crossKernelPolicyForReason>;
          ordinalWitness: boolean;
        }[] = [];
        const staticImportVars = collectStaticImportOnlyVariables([gen.code, ...gen.files.map((f) => f.code)]);
        // 前序 pass 登记过的门目标在新一轮重生成后若已不再是参数化候选
        // （变成静态 L3′ import 别名 / 被 DCE 剪掉的内部特征），它由冻结根或
        // 静态导入覆盖，归 internal 桶；否则会留在 gateAttempted 里触发
        // fail-closed 的 unproven-emission 缺口（例如 budget-freeze 触发重生成后）。
        const retireDroppedGateTarget = (name: string): void => {
          if (gateAttempted.has(name) && !rootGateCerts.has(name) && !gateFrozenNames.has(name)) {
            gateInternalNames.add(name);
            rootGateFailures.delete(name);
          }
        };
        for (const obj of doc.value.objects) {
          const name = obj.name;
          const shapeFile = obj.properties.get('Shape')?.children[0]?.attributes['file'];
          if (!shapeFile) continue;
          const bytes = unpacked.value.members.get(shapeFile);
          // 根/复合成员（含非 solid 根：2D Draft、Sketch、面/壳）也进入同核等价门；
          // 非根非 solid 对象维持既有跳过规则（仅实体特征作为门目标）。
          const isRootOrComposite = docRootNames.has(name) || compositeMemberNames.has(name);
          if (!bytes || !brepAssetLooksLoadable(bytes) || (!brepAssetHasSolid(bytes) && !isRootOrComposite)) continue;
          const variable = rootVarMap.get(name) ?? byName.get(name)?.variable;
          if (!variable) {
            // N9（2026-12-28，qq/群文件齿轮）：前序 pass 已登记为门目标的非根对象，
            // 在根冻结 L3′ 重新生成后可能被 DCE 剪掉（只被冻结根消费的死上游）。
            // 它不再发射任何输出、几何由冻结根的保存态 BREP 覆盖 ⇒ 归 internal
            // 桶，而不是留在 unproven 里触发 fail-closed 缺证据 gap。
            if (gateAttempted.has(name) && !rootGateCerts.has(name) && !gateFrozenNames.has(name)) {
              gateInternalNames.add(name);
              rootGateFailures.delete(name);
            }
            continue;
          }
          const overrideOut = gateOverrideOut(obj, variable, gen);
          if (!overrideOut || rootOverrides.has(overrideOut)) continue; // already frozen
          // The gate target's emitted terminal may itself be a plain alias to a
          // frozen L3′ import (e.g. a PartDesign::Body whose final feature is
          // shape-asset import; the Body object has no calls of its own).
          // Certifying that alias against source bytes is trivial — same static
          // rule as the direct import_brep skip below. Exposed in faijs 0.58:
          // getVolume on such imported shapes can hang the gate measurement.
          if (staticImportVars.has(variable)) {
            retireDroppedGateTarget(name);
            continue;
          }
          // Objects already emitted as a static L3′ import (shape-asset fallback
          // etc.) are not parametric candidates — certifying an import against
          // its own source bytes is trivial and says nothing about Q.
          const genObj = byName.get(name);
          if (!genObj || genObj.calls?.some((c) => c.op === 'cad.import_brep')) {
            retireDroppedGateTarget(name);
            continue;
          }
          const text = memberText(unpacked.value, shapeFile);
          if (!text) continue;
          // P3-1：平面 wire 是无实体根/复合成员，同核比较必须走 surface
          // 通道（默认 solid 通道会因体积缺失把刚通过排练的 wire 冻结回 L3′）。
          const channel = partFeatureRebuilds.get(name)?.tier === 'wire' || partFeatureRebuilds.get(name)?.tier === 'edge'
            ? 'surface' as const
            : undefined;
          const src = {
            name, variable, sourceBrepText: text, shapeFile, overrideOut,
            channel,
            crossKernelPolicy: crossKernelPolicyForReason(genObj.reason),
            // S1b：只有 Fillet/Chamfer/Surface::Filling 引用的参数化锚点目标才付
            // 全序列子形状签名比对的核开销。
            ordinalWitness: subshapeTargetNames.has(name),
          };
          gateAttempted.add(name);
          // P3-1（library2/068，2026-12-29）：solid 通道的门内测量走 OCCT GProp
          // （getVolume/getCenterOfMass/getSurfaceArea + 逐面 faceSignature），
          // occt-wasm 实测 ≈120ms/面。068 的根 `Compound`（保存态 BREP 1.73MB、
          // 903 面/22 solid）单侧 measure 197s，truth+candidate 396s 后仍判失败
          // （candidate 908 面，拓扑多 5 面）→ 冻结→重生成再跑一整轮 ≈12 分钟，
          // 必然撑爆转换预算。这里做**静态**（与超时无关、确定性）预算裁决：源
          // BREP 文本超预算的 solid 通道目标直接 fail-closed 冻结 L3′，不进昂贵
          // 的门测量；surface 通道（平面 wire/面重建）只做长度/面积测量，不受限。
          if (channel === undefined && text.length > GATE_SOLID_SOURCE_BUDGET_CHARS) {
            freezeRoot(src, `equivalence-gate:source-over-budget:bytes=${text.length}`);
            preFrozen = true;
            continue;
          }
          gateSources.push(src);
        }
        if (preFrozen) {
          // 预算冻结改变了发射（该目标改为 L3′ import）：先重生成，再在下一轮
          // 以新的产物做门测量（超预算目标已成 import，不再是门目标）。
          gen = runGenerate();
          continue;
        }
        if (gateSources.length === 0) break;
        if (pass >= GATE_MAX_PASSES) {
          // Pathological cascade: freeze every still-pending object wholesale.
          for (const src of gateSources) freezeRoot(src, 'equivalence-gate:pass-limit');
          gen = runGenerate();
          rootGateCerts.clear();
          break;
        }
        let runtimeError: string | undefined;
        let results: Awaited<ReturnType<typeof certifyGeneratedProduct>>['results'] = [];
        const gateTrace = !!process.env.FAIJS_GATE_TRACE;
        const tGatePass0 = Date.now();
        try {
          const gate = await certifyGeneratedProduct({
            mainSource: gen.code,
            modules: gen.files.map((f) => ({ path: f.path, code: f.code })),
            assets: unpacked.value.members,
            sources: gateSources.map((s) => ({
              name: s.name, variable: s.variable, sourceBrepText: s.sourceBrepText,
              crossKernelPolicy: s.crossKernelPolicy,
              channel: s.channel,
              ordinalWitness: s.ordinalWitness,
            })),
            tolerance: undefined,
          });
          runtimeError = gate.runtimeError;
          results = gate.results;
        } catch (e) {
          runtimeError = `gate-threw:${String((e as Error)?.message ?? e).slice(0, 200)}`;
        }
        if (gateTrace) {
          console.error(`[gate-trace] pass=${pass} sources=${gateSources.length} certifyMs=${Date.now() - tGatePass0} runtimeError=${runtimeError ?? ''}`);
        }
        let changed = false;
        let witnessAdded = false;
        const internalProbeCandidates = new Set<string>();
        if (runtimeError) {
          // P3-1：已经通过转换期单链排练（gateCertificates）的对象在当前
          // 多模块产品执行失败时不直接连坐冻结——先冻结其余目标重生成；若
          // 失败仍存在于只剩这些对象的产品，下方 !changed 的 pending 分支会
          // 把它们整体冻结回 L3′（仍 fail-closed）。
          // W6b-2：若失败运行时含 slice 候选，先一次性回滚这些候选到 L3′
          // 再重试（可能 snap.split 对个别 shell/参数组合不可执行）；下一 pass
          // 若仍失败则不推迟冻结。
          let sliceRolled = false;
          for (const [v, name] of sliceCandidateByVar) {
            if (freezeSliceCandidate(name, v, '__runtime-error__')) sliceRolled = true;
          }
          if (sliceRolled) changed = true;
          for (const src of gateSources) {
            if (gateCertificates.get(src.name)?.ok) continue;
            if (sliceRolled) continue;
            if (rollbackSliceAncestors(src.variable, src.name)) {
              changed = true;
              continue;
            }
            if (freezeRoot(src, `equivalence-gate:runtime-error:${runtimeError}`)) changed = true;
          }
        } else {
          const failedThisPass: { src: (typeof gateSources)[number]; reason: string }[] = [];
          let sliceRolledThisPass = false;
          for (const r of results) {
            const src = gateSources.find((s) => s.name === r.name);
            if (!src) continue;
            if (r.error?.startsWith('no-output:') || r.error?.startsWith('candidate-no-brep-handle:')) {
              // Not a terminal of the generated product (internal PartDesign
              // feature consumed by its Body/root): it is covered by its
              // consumer root's gate, so it is not a gate target here.
              rootGateFailures.delete(src.name);
              // N5 续（2026-12-29，library2/022）：已冻结为 fallback 的对象
              // 在后续 pass 仍可能被 gate 判 no-output；冻结即 fallback 桶，
              // 不得再写入 internal，否则两桶重复计数破坏 ledger 不变量。
              if (!gateFrozenNames.has(src.name)) gateInternalNames.add(src.name);
              if (subshapeTargetNames.has(src.name)
                && !gateFrozenNames.has(src.name)
                && !parametricOrdinalWitnesses.has(src.name)
                && !internalOrdinalProbeAttempted.has(src.name)) {
                internalProbeCandidates.add(src.name);
              }
              continue;
            }
            if (r.certificate?.ok) {
              rootGateCerts.set(src.name, r.certificate);
              rootGateFailures.delete(src.name);
              // 同理：曾经 no-output 的内部特征若在重生成后成为可认证输出，
              // 归 certified 桶，从 internal 移除，保持四桶互斥。
              gateInternalNames.delete(src.name);
              // S1b：证书 PASS 且全序列子形状签名见证 ok ⇒ 登记为参数化序号
              // 见证；本轮结束后按新发射（cad 拓扑选择链）重生成并重跑一次门。
              if (r.ordinalWitness?.ok && !parametricOrdinalWitnesses.has(src.name)) {
                parametricOrdinalWitnesses.set(src.name, r.ordinalWitness);
                witnessAdded = true;
              }
              continue;
            }
            if (rollbackSliceAncestors(src.variable, src.name)) {
              sliceRolledThisPass = true;
              changed = true;
              continue;
            }
            if (sliceRolledThisPass && sliceAncestorsOf(src.variable).length > 0) {
              continue;
            }
            if (r.certificate) rootGateFailures.set(src.name, r.certificate);
            const reason = `equivalence-gate:${r.certificate?.reason ?? r.error ?? 'no-certificate'}`;
            failedThisPass.push({ src, reason });
          }
          if (failedThisPass.length > 0) {
            // W3-1 附带修复：同一 pass 内只冻结最上游失败根，依赖失败根的
            // 下游根推迟到下一 pass 重裁（避免上游试验失败连带把本可通过的
            // 下游根冻结成 L3′，见 gate-failure-order.ts / library/006）。
            const deps = collectVariableDeps(
              [gen.code, ...gen.files.map((f) => f.code)],
              gen.objects,
            );
            const { freeze } = partitionGateFailures(
              failedThisPass.map((f) => ({ key: f.src.name, varName: f.src.variable })),
              deps,
            );
            for (const f of failedThisPass) {
              if (!freeze.has(f.src.name)) continue;
              if (freezeRoot(f.src, f.reason)) changed = true;
            }
          }
        }
        if (!changed && witnessAdded) {
          // S1b：新登记的参数化序号见证会把下游 Fillet/Chamfer/Filling 的选边从
          // edgeRef/回退升级为证明序号 ⇒ 产物已变，必须重生成并重跑等价门。
          changed = true;
        }
        // S3 FaceN / S1b 内部基座收口：对门执行里 no-output 的参数化基座，
        // 用转换期 probe 强制保留其发射链并通过同核执行取得真实候选 Shape，
        // 与源对象 .brp 做全序列子形状签名比对。只有全等才登记见证；探测
        // 失败保持缺省回退（不发射任何运行期尝试）。
        if (!runtimeError && internalProbeCandidates.size > 0) {
          for (const name of internalProbeCandidates) internalOrdinalProbeAttempted.add(name);
          const probeTargets = new Set<string>();
          for (const name of internalProbeCandidates) {
            if (!gateFrozenNames.has(name)
              && subshapeTargetNames.has(name)
              && !parametricOrdinalWitnesses.has(name)) probeTargets.add(name);
          }
          if (probeTargets.size > 0) {
            const probeGen = runGenerate(probeTargets);
            const aliases = probeGen.witnessAliases ?? [];
            if (process.env.FAIJS_GATE_TRACE) {
              console.error(`[gate-trace] ordinal-probe targets=${[...probeTargets].join(',')} aliases=${aliases.map((a) => `${a.targetName}:${a.alias}<=${a.variable}`).join(',')}`);
            }
            if (aliases.length > 0) {
              const byModule = new Map<string, typeof aliases>();
              for (const a of aliases) {
                const arr = byModule.get(a.module);
                if (arr) arr.push(a);
                else byModule.set(a.module, [a]);
              }
              const mainImports: string[] = [];
              const mainLines: string[] = [];
              const probes: { targetName: string; probeVar: string }[] = [];
              let probeIdx = 0;
              for (const [modulePath, arr] of byModule) {
                const rel = `./${modulePath.split('/').pop()!}`;
                mainImports.push(`import { ${arr.map((a) => a.alias).join(', ')} } from '${rel}';`);
                for (const a of arr) {
                  const probeVar = `__gate_probe_${probeIdx++}`;
                  mainLines.push(`let ${probeVar} = ${a.alias};`);
                  probes.push({ targetName: a.targetName, probeVar });
                }
              }
              const probeExec = await executeGeneratedProduct({
                mainSource: `${[...mainImports, ...mainLines].join('\n')}\n`,
                modules: probeGen.files.map((f) => ({ path: f.path, code: f.code })),
                assets: unpacked.value.members,
              });
              if (!probeExec.failed && probeExec.outputs) {
                let probeKernel: SubshapeWitnessKernel | undefined;
                for (const { targetName, probeVar } of probes) {
                  if (parametricOrdinalWitnesses.has(targetName)) continue;
                  const target = objectsByName.get(targetName);
                  const brpFile = target ? shapeBrpFile(target) : undefined;
                  const brp = brpFile ? memberText(unpacked.value, brpFile) : undefined;
                  if (!brp) continue;
                  const shapeVal = probeExec.outputs.get(probeVar);
                  if (!shapeVal) continue;
                  const candHandle = brepOf(shapeVal as never);
                  if (!candHandle) continue;
                  if (!probeKernel) probeKernel = (await initOcctWasm()) as unknown as SubshapeWitnessKernel;
                  const srcKernel = probeKernel as unknown as {
                    fromBREP(brp: string): unknown;
                    release(shape: unknown): void;
                  };
                  let srcHandle: unknown;
                  try {
                    srcHandle = srcKernel.fromBREP(brp);
                  } catch {
                    continue;
                  }
                  if (!srcHandle) continue;
                  try {
                    const witness = buildOrdinalSequenceWitnessFromHandles(
                      probeKernel,
                      srcHandle,
                      candHandle as unknown,
                      GATE_TOLERANCE,
                    );
                    if (witness.ok && !parametricOrdinalWitnesses.has(targetName)) {
                      parametricOrdinalWitnesses.set(targetName, witness);
                      witnessAdded = true;
                    }
                    if (process.env.FAIJS_GATE_TRACE) {
                      console.error(`[gate-trace] ordinal-probe ${targetName} ok=${witness.ok} mode=${witness.ok ? (witness.mode ?? 'ordinal-sequence') : '-'} reason=${witness.ok ? '' : witness.reason}`);
                    }
                  } finally {
                    try { srcKernel.release(srcHandle); } catch { /* best-effort */ }
                  }
                }
              } else if (process.env.FAIJS_GATE_TRACE) {
                console.error(`[gate-trace] ordinal-probe exec failed=${probeExec.failed ?? 'no-outputs'}`);
              }
            }
          }
        }
        if (!changed && witnessAdded) {
          // 新登记的内部基座/门目标序号见证会改变下游发射，必须重生成并重跑等价门。
          changed = true;
        }
        if (!changed) {
          // Fail-closed (P3-1): a target with no verdict on this final product
          // (neither certificate, nor frozen, nor internal) is not allowed to
          // ship parametrically. Freeze it to L3′ and regenerate once more;
          // the loop re-runs the gate over the new product.
          const pending = gateSources.filter((s) =>
            !rootGateCerts.has(s.name) && !gateFrozenNames.has(s.name) && !gateInternalNames.has(s.name));
          if (pending.length > 0 && pass + 1 < GATE_MAX_PASSES) {
            for (const src of pending) {
              if (freezeRoot(src, 'equivalence-gate:unhandled-emission')) changed = true;
            }
          }
        }
        if (!changed && sliceCandidateByVar.size > 0 && pass + 1 < GATE_MAX_PASSES) {
          // W6b-2：把 slice 参数化后可能把原本被 DCE 剪掉的 Base/Tools 上游
          // 形状资产重新拉进产物（如 拆分目标实例：split 自身省 1 个 import，
          // 却暴露 Projection_Object/001 两个 import）。纯静态比较「保留 split」
          // 与「全部 slice 回退 L3′ shape-asset」两种发射的 import_brep 计数：
          // 只有回退更少时才回退；否则保留参数化。计数是代码文本的静态扫描，
          // 不运行内核。
          const countImports = (g: typeof gen): number => {
            let n = 0;
            for (const src of [g.code, ...g.files.map((f) => f.code)]) {
              n += (src.match(/cad\.import_brep\s*\(/g) ?? []).length;
            }
            return n;
          };
          const trialKeys: string[] = [];
          for (const [v, name] of sliceCandidateByVar) {
            const aObj = byDocName.get(name);
            const aShapeFile = aObj?.properties.get('Shape')?.children[0]?.attributes['file'];
            if (!aObj || !aShapeFile) continue;
            const aOverride = gateOverrideOut(aObj, v, gen);
            if (!aOverride || rootOverrides.has(aOverride)) continue;
            trialKeys.push(aOverride);
            rootOverrides.set(aOverride, {
              asset: aShapeFile.replace(/\.brp$/, ''),
              source: name,
              reason: 'equivalence-gate:slice-rollback-import-check',
            });
          }
          if (trialKeys.length > 0) {
            const trialGen = runGenerate();
            const currentCount = countImports(gen);
            const trialCount = countImports(trialGen);
            for (const k of trialKeys) rootOverrides.delete(k);
            if (trialCount < currentCount) {
              let rolled = false;
              for (const [v, name] of sliceCandidateByVar) {
                if (freezeSliceCandidate(name, v, 'import-count-check')) rolled = true;
              }
              if (rolled) changed = true;
            }
          }
        }
        if (!changed) break;
        const tGenRegen = Date.now();
        gen = runGenerate();
        if (gateTrace) console.error(`[gate-trace] regen after pass=${pass} ms=${Date.now() - tGenRegen}`);
        // Certificates issued against the previous generated product are stale:
        // freezing one root changes downstream outputs, so every surviving
        // parametric object is re-certified on the regenerated product.
        rootGateCerts.clear();
      }
      // Coverage ledger: every attempted gate target must be certified, frozen
      // to L3′, or an internal feature covered by its consumer root. Anything
      // else would be an uncertified parametric emission (must stay 0).
      const unprovenNames = [...gateAttempted].filter((n) =>
        !rootGateCerts.has(n) && !gateFrozenNames.has(n) && !gateInternalNames.has(n));
      if (unprovenNames.length > 0) {
        // 结构上不可达（见上方 fail-closed 分支），仍按「不静默发货」处理：
        // 记显式 gap（在 auditMapping 之后并入 gaps），产物退出而不是带未认证
        // 发射走。
        gateUnprovenGap = `equivalence-gate:unproven-emission:${unprovenNames.join(',')}`;
      }
      gateSummary = {
        targets: gateAttempted.size,
        certified: rootGateCerts.size,
        fallback: gateFrozenNames.size,
        internal: gateInternalNames.size,
        unproven: unprovenNames.length,
      };
    }
  } catch (e) {
    return fail(`codegen failed: ${(e as Error).message}`);
  }

  // plan §2.1 (2026-12-22): 产物契约 —— 是否「有实体」不再是把 2D/空文档拒之门外的
  // 唯一条件；按显式 ModelKind 分类放行（solid/surface/sketch2d/annotation/empty）。
  // 纯静态判定：codegen 的 op 集合 + 冻结 .brp 的拓扑 token 计数 + 源档对象类型，
  // 不拉内核、不试运行（AGENTS.md 铁律）。kind 同时写进 manifest.modelKind。
  const vacuousSource =
    gen.objects.length > 0 &&
    gen.objects.every((o) => (o.disposition as string) !== 'translated' && o.reason === 'sketch-empty-geoms');
  const annotationOnly =
    doc.value.objects.length > 0 && doc.value.objects.every((o) => isNonModelingType(o.type));
  const viability = checkProductViability(
    gen.calls,
    (asset) => memberText(unpacked.value, `${asset}.brp`),
    { vacuous: vacuousSource, objectCount: doc.value.objects.length, annotationOnly },
  );
  const modelKind: ModelKind | undefined = viability.ok ? viability.kind : undefined;

  // M2: container with shadow, then inject model/ + updated mapping
  const built = await buildFaiZip(
    unpacked.value,
    baseName + '.FCStd',
    // unified format v3: main aggregate + one model per Body (§5 Phase 3.2)
    [
      { id: 'main', entry: 'model/main.faijs', label: baseName },
      ...gen.files.map((f) => ({ id: f.body, entry: f.path, label: f.body })),
    ],
    { modelKind },
  );
  if (built.error || !built.result) return fail(`container build failed: ${built.error ?? 'unknown'}`);
  const members: Record<string, Uint8Array> = {};
  // plan §2.7: 大文档（鞋模 13,986 entries）复制源档影子后同样超 io/zip 默认
  // 9999 entry 上限——读回自建容器时用 FCSTD 宽松上限。
  for (const [k, v] of readZipEntries(built.result.zip, {
    maxEntries: FCSTD_UNPACK_LIMITS.maxEntries,
    maxTotalBytes: FCSTD_UNPACK_LIMITS.maxUncompressedBytes,
  })) members[k] = v;
  members['model/main.faijs'] = new TextEncoder().encode(gen.code);
  for (const f of gen.files) members[f.path] = new TextEncoder().encode(f.code);

  const mapping = built.result.mapping;
  for (const o of gen.objects) {
    const entry = mapping.objects.find((e) => e.name === o.name);
    if (!entry) continue;
    entry.disposition = o.disposition;
    if (o.reason) entry.reason = o.reason;
    if (o.sketch) {
      entry.sketch = {
        level: o.sketch.level === 'L0' ? 'solved' : o.sketch.level === 'L1' ? 'initial-value' : 'baked',
        reason: o.sketch.reason,
        gcs: o.sketch,
      };
    }
    if (o.disposition === 'translated' && !entry.artifacts.includes('model/main.faijs')) {
      entry.artifacts.push('model/main.faijs');
    }
  }

  // M11.4 (G9): L1/L2 sketches persist raw geometry as a contour asset
  for (const obj of doc.value.objects) {
    if (obj.type !== 'Sketcher::SketchObject') continue;
    const verdict = sketchVerdict.get(obj.name);
    if (!verdict || verdict.level === 'L0') continue;
    const sk = parseSketchObject(obj.properties.get('Geometry'), obj.properties.get('Constraints'), false);
    const asset = {
      sketch: obj.name,
      level: verdict.level,
      reason: verdict.reason,
      geoms: sk.geoms,
      constraints: sk.constraints.map((c) => ({ index: c.index, type: c.type, refs: c.refs, value: c.value, isDriving: c.isDriving })),
    };
    const path = `assets/${obj.name}.contour.json`;
    members[path] = new TextEncoder().encode(JSON.stringify(asset, null, 2));
    const entry = mapping.objects.find((e) => e.name === obj.name);
    if (entry && !entry.artifacts.includes(path)) entry.artifacts.push(path);
  }

  // C4 (2026-09-28 plan): record every lifted leaf parameter with its source,
  // so a UI can list the drivable parameters without parsing the generated JS.
  if (paramTable.list.length > 0) {
    mapping.params = paramTable.list.map((p) => ({ name: p.name, source: p.source }));
  }
  if (gateSummary) mapping.gateSummary = gateSummary;

  // C4 final check: reclassify python-opaque; everything else baked = gap
  const gaps = auditMapping(mapping);
  if (gateUnprovenGap) {
    gaps.push({ name: '*product*', type: '*product*', reason: gateUnprovenGap });
  }

  // P1 (forced-parametric plan, 2026-11-12): ledger marking + purity gate —
  // G1 零 BREP 依赖。标注先于 mapping.json 落盘（账本带着 parametricLevel 发货）；
  // 违规按 `brep-dependency:*` 记 gap（家族名固定，与 fcstd-port 归一口径兼容），
  // 走既有 gap 路径 ⇒ ok=false、不写 zip、CLI exit 2。
  annotateParametricLevels(mapping, gen.objects);

  // P0.5（2026-12-18 方案 §5.2）：L3′ 认证登记 + 资产落盘。
  //
  // 冻结加载从 P1 的「一律非法」改为**认证制」：translator 走到 `cad.import_brep`
  // 的对象，若其 `.brp` 成员存在且通过静态可读性校验（CASCADE Topology 文本、
  // 非空、含拓扑记录 —— §5.2 第 4 条），就把**真实字节**写进容器 `assets/`、
  // 对真实字节算 sha256、把四元组写进账本；纯度门禁据此放行并单独统计为
  // `L3-prime`。资产缺失 / 空 / 非 CASCADE 文本 ⇒ **不登记**，维持 `gap`。
  //
  // 这不是运行期兜底：能不能登、登的是哪份字节，全在转换期由静态事实决定
  // （AGENTS.md 最高铁律不变）。几何对错不在登记范围内，由 parity / e2e 裁决。
  for (const call of gen.calls) {
    if (call.op !== 'cad.import_brep') continue;
    const assetKey = typeof call.params['asset'] === 'string' ? String(call.params['asset']) : '';
    if (assetKey.length === 0) continue;
    const base = brepAssetKey(assetKey);
    const entry = mapping.objects.find((e) => e.name === call.source);
    if (!entry) continue;
    const sourceBytes = unpacked.value.members.get(`${base}.brp`);
    if (!brepAssetLooksLoadable(sourceBytes)) continue; // 资产不可读 ⇒ 无法导入，只能记显式 gap（唯一真 gap 情形）
    const member = `assets/${base}.brp`;
    members[member] = sourceBytes!;
    if (!entry.artifacts.includes(member)) entry.artifacts.push(member);
    entry.provenance = makeProvenance(member, sourceBytes!, entry.reason, entry.type);
    entry.parametricLevel = L3_PRIME_LEVEL;
  }

  // P3: attach conversion-time equivalence certificates to the ledger.
  // Passing L2 chains keep parametricLevel (native/rebuilt) and gain
  // `equivalence`; gate-failed chains were statically rewritten to L3′ above,
  // so their provenance records the gate outcome and metrics.
  const attachGateCertificate = (name: string, cert: EquivalenceCertificate): void => {
    const entry = mapping.objects.find((e) => e.name === name);
    if (!entry) return;
    if (cert.ok) {
      // only parametric objects carry `equivalence`; L3′ provenance is final
      if (entry.parametricLevel !== L3_PRIME_LEVEL) entry.equivalence = cert;
      return;
    }
    if (!entry.provenance) return;
    entry.provenance.gateOutcome = cert.reason?.startsWith('cross-kernel-sensitive')
      ? 'cross-kernel-sensitive'
      : 'gate-fail';
    const maxOf = (v: number[] | null | undefined): number | null =>
      v && v.length > 0 ? Math.max(...v.map((x) => Math.abs(x))) : null;
    entry.provenance.gateMetrics = {
      reason: cert.reason,
      dVol: cert.delta?.volume ?? null,
      dArea: cert.delta?.area,
      dBBox: maxOf(cert.delta?.size),
      dCOM: maxOf(cert.delta?.com ?? cert.delta?.center),
      solidsEqual: cert.truth !== null && cert.candidate !== null
        && cert.truth.counts.solids === cert.candidate.counts.solids,
      topologyEqual: cert.topologyEqual,
      crossKernelSensitive: cert.sensitive.crossKernelSensitive,
      faceSignatureKindSetsEqual: cert.delta?.faceSignature?.kindSetsEqual ?? null,
      faceSignatureMaxAreaRel: cert.delta?.faceSignature?.maxAreaRel ?? null,
      faceSignatureTruncated: cert.delta?.faceSignature?.skipped ?? false,
      solidsSource: cert.truth?.counts.solids,
      solidsCandidate: cert.candidate?.counts.solids,
      facesSource: cert.truth?.counts.faces,
      facesCandidate: cert.candidate?.counts.faces,
      edgesSource: cert.truth?.counts.edges,
      edgesCandidate: cert.candidate?.counts.edges,
      verticesSource: cert.truth?.counts.vertices,
      verticesCandidate: cert.candidate?.counts.vertices,
    };
  };
  for (const [name, cert] of gateCertificates) attachGateCertificate(name, cert);
  for (const [name, cert] of rootGateCerts) attachGateCertificate(name, cert);
  for (const [name, cert] of rootGateFailures) attachGateCertificate(name, cert);

  // P3-1 静态覆盖标注：每个参数化（native/rebuilt）对象要么带等价证书
  // （`equivalence.ok`），要么显式标注覆盖来源；两者皆无即「未认证发射」，
  // 由 `src/gate-coverage.ts` 静态抓出。门块内冻结的对象已转为 L3′（其上头
  // 是 provenance），此处跳过。
  for (const entry of mapping.objects) {
    if (entry.parametricLevel !== 'native' && entry.parametricLevel !== 'rebuilt') continue;
    if (entry.equivalence?.ok === true) continue;
    if (gateFrozenNames.has(entry.name)) continue;
    entry.gateCoverage = gateInternalNames.has(entry.name) ? 'consumer-root' : 'not-gate-target';
  }

  const purityViolations = checkParametricPurity({
    calls: gen.calls,
    memberNames: Object.keys(members),
    modelTexts: [gen.code, ...gen.files.map((f) => f.code)],
    mapping,
    memberBytes: (m) => members[m],
  });
  for (const v of purityViolations) {
    gaps.push({ name: v.name, type: v.type, reason: v.reason });
  }

  mapping.archive = buildArchiveContract(createHash('sha256').update(raw).digest('hex'));
  members['mapping.json'] = new TextEncoder().encode(JSON.stringify(mapping, null, 2));

  const counts = { translated: 0, pythonBaked: 0, preservedOnly: 0, baked: 0, l3Prime: 0 };
  const countsAny = counts as typeof counts & { skippedEmpty?: number };
  countsAny.skippedEmpty = 0;
  for (const o of mapping.objects) {
    const d = o.disposition as string; // auditMapping may rename baked -> python-baked
    if (d === 'translated') counts.translated++;
    else if (d === 'python-baked') counts.pythonBaked++;
    else if (d === 'preserved-only') counts.preservedOnly++;
    else if (d === 'skipped-empty') countsAny.skippedEmpty!++;
    else counts.baked++;
    // 方案 §11 KPI：L3′ 单列，避免与 disposition 四桶合并成一个「成功率」。
    // 只统计拿到认证登记（provenance + assets/*.brp）的对象；未登记仍走 gap。
    if (o.parametricLevel === L3_PRIME_LEVEL) counts.l3Prime++;
  }

  // R-4 (2026-10-09): `auditMapping` 只能看见「对象级」的 bake，看不见「产物级」
  // 的空——零语句 / 无实体这两种情形里每个对象都被合法地重分类了，于是 gaps 为
  // 空、`ok=true` 发货，运行期才以 `No statements to export` /
  // `All N live terminal(s) are 2D (no solid)` 炸掉。转换期握有全部事实
  // （codegen 的调用集 + 冻结 .brp 的实体数），必须静态判掉，不许赌。
  //
  // 只在**没有其他 gap** 时才发射：已经有别的 gap ⇒ 产物本来就不发货，再挂一条
  // 理由只是噪声，还会打破「gap 理由白名单」类契约（FCBL_curtain 早有
  // `extrusion-missing-base`，被这条冗余理由误伤过）。
  if (gaps.length === 0 && !viability.ok) {
    gaps.push({ name: baseName, type: '*product*', reason: viability.reason });
  }
  const sketches = { total: sketchVerdict.size, l0: 0, l1: 0, l2: 0 };
  for (const v of sketchVerdict.values()) sketches[v.level.toLowerCase() as 'l0' | 'l1' | 'l2']++;

  if (gaps.length > 0) {
    // C4: translation gaps → no container produced (exit contract: 2).
    // `keepGappedContainer` is a diagnostics-only escape hatch (see ConvertOptions).
    if (!opts?.keepGappedContainer) {
      return { file: input, ok: false, gaps, counts, sketches, modelKind, elapsedMs: Date.now() - t0 };
    }
    const gappedZip = writeZipEntries(members);
    return { file: input, ok: false, gaps, counts, sketches, modelKind, zip: gappedZip, elapsedMs: Date.now() - t0 };
  }

  const zip = writeZipEntries(members);
  return { file: input, ok: true, gaps, counts, sketches, modelKind, zip, elapsedMs: Date.now() - t0 };
}

// Public conversion surface re-exports (former top-level `fcstd-convert` barrel).
// The batch project's tooling consumes these without reaching into `src/`.
export { createNodePlanegcsSolver as createPlanegcsSolver, planegcsWasmPath } from '@faicad/faijs/sketch/node';
export { classifySketch, maxPointDistance } from '@faicad/faijs/sketch';
export type { SketchVerdict } from '@faicad/faijs/sketch';

export { resolveExternalGeometry } from './external-geo.js';
export type { ExternalGeoResult, ExternalLink } from './external-geo.js';
export { isWhitelisted } from './feature-translate.js';

/**
 * 011 (2026-12-27): object types whose saved Shape `.brp` IS the world-frame
 * shape read by truth (`o.Shape`), even though the `.brp` header carries no
 * top-level Location equal to the object's Placement. Arch BuildingPart
 * (`App::GeometryPython`) builds its Shape as the compound of its placed
 * members while its own Placement is NOT baked into Shape and NOT reflected by
 * a header Location — re-applying it via M8.3 `cad.place` rotated the compound
 * a second time (size rel 0.016/0.293/0.130). Treat as pre-placed: never place
 * the imported asset again.
 */
export function isWorldFrameShapeObject(type: string): boolean {
  return type === 'App::GeometryPython';
}

/** root object name → runtime variable in generated main source (P3 root gate). */
function generatedRootVariableMap(mainSource: string): Map<string, string> {
  const available = new Set<string>();
  for (const m of mainSource.matchAll(/^let\s+(\w+)\s*=/gm)) available.add(m[1]!);
  for (const m of mainSource.matchAll(/^import\s*\{([^}]+)\}\s*from\s*['"]/gm)) {
    for (const s of m[1]!.split(',').map((x) => x.trim()).filter(Boolean)) {
      available.add(s.split(/\s+as\s+/).pop()!.trim());
    }
  }
  const out = new Map<string, string>();
  const impRe = /^import\s*\{([^}]+)\}\s*from\s*['"]\.\/([^'"]+)\.faijs['"]/gm;
  for (let m = impRe.exec(mainSource); m; m = impRe.exec(mainSource)) {
    const moduleName = m[2]!.replace(/^.*\//, '');
    const symbols = m[1]!.split(',').map((s) => s.trim()).filter(Boolean);
    const picked = symbols
      .map((s) => s.split(/\s+as\s+/).pop()!.trim())
      .find((s) => available.has(s));
    if (picked && !out.has(moduleName)) out.set(moduleName, picked);
  }
  const lineRe = /^let\s+(\w+)\s*=.*?;\s*\/\/\s*s\d+\s+(.+)$/gm;
  for (let m = lineRe.exec(mainSource); m; m = lineRe.exec(mainSource)) {
    const variable = m[1]!;
    const source = m[2]!.trim().split(/\s+/)[0]!;
    // 同一源对象可能有多条 call（例如 Pocket 先产 `Pocket_cut` 刀体再产最终
    // `Pocket` 结果，多棱柱 Pad 先产中间 ext 再 union）。gate 冻结的 overrideOut
    // 必须是该对象**最终**的结果变量；取首次出现会把刀体/中间量当结果冻结——
    // 冻结 `Pocket_cut` 成 Pocket 自身 Shape 后，最终布尔变成 `Pad − Pocket结果`，
    // 体积从 40.55 掉成 0.012（library/035 Group 等）。后出现的覆盖前者。
    if (available.has(variable)) out.set(source, variable);
  }
  return out;
}

/** codegen override key (`call.out`) for a root that needs static L3′ fallback. */
function gateOverrideOut(
  obj: { name: string; type: string },
  runtimeVariable: string,
  gen: GenResult,
): string | undefined {
  if (obj.type === 'PartDesign::Body') {
    const file = gen.files.find((f) => f.body === obj.name);
    if (!file) return undefined;
    // The Body module's terminal variable is chosen by codegen's single/multi-
    // Body partition (`assembly` vs `<Body>_out`), which is NOT equivalent to
    // `gen.files.length === 1`: loose document roots (e.g. Compound) can keep
    // the multi-term naming while only one Body module file exists. Prefer the
    // emitted terminal alias comment; once a pass has frozen that terminal it
    // becomes a plain `cad.import_brep` statement (`// s0 <Body>`) with no
    // `terminal` marker, so detect the single-Body `assembly` declaration too.
    const m = /^let\s+(\w+)\s*=.*;\s*\/\/\s*s\?\s+\S+ terminal\s*$/m.exec(file.code);
    if (m) return m[1]!;
    if (/^let\s+assembly\s*=/m.test(file.code)) return 'assembly';
    return `${obj.name}_out`;
  }
  return runtimeVariable;
}
