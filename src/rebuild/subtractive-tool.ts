/**
 * P1-8 — convert-time analytic reconstruction of subtractive tool bodies
 * (PartDesign::Pocket face-profile / fallback branches, PartDesign::Hole).
 *
 * The translator (`feature-translate.ts`) is synchronous and never touches the
 * OCCT kernel; the frozen `.brp` reads happen here at convert time (the same
 * sanctioned static-read pattern as `analyzePartFeatureBrp` /
 * `resolveMirrorPlaneFace`). Every verdict is decided BEFORE any code is
 * emitted; a failed verification returns no entry and the caller keeps its
 * existing L3′ fallback unchanged (iron rule: no run-time attempts).
 *
 * Candidate order for one feature object (Pocket or Hole):
 *  A. `AddSubShape` — FreeCAD stores the tool body on the feature. It is only
 *     trusted when the kernel CONSTRUCTIVELY proves it is the removed volume:
 *     `cut(base.Shape, AddSubShape)` must reproduce the feature's result
 *     `Shape` (volume relative error ≤ 1e-6). Measured corpus fact: modern
 *     FCStd files store AddSubShape in local coordinates for 11/26 Hole
 *     objects (the cut removes nothing) — such entries fail this check.
 *  B. Derived tool — `tool = cut(base.Shape, result.Shape)`, then analyze the
 *     tool body (prism/revolute/compound). This covers the mismatch cases
 *     (the difference IS the removed volume by construction).
 *
 * Accepted plans are narrowed to the tiers the shared emitter knows how to
 * emit as pure faijs calls: `prism` (including oblique translation prisms),
 * `revolute`, and `compound` whose members are all prism/revolute.
 */
import type { FcstdObject } from '../document.js';
import { placementOf, quatToMatrix } from '../placement.js';
import { analyzePartFeatureBrp } from './brep-analytic.js';
import type {
  AnalyticKernel,
  CompoundRebuild,
  PartFeatureRebuild,
  PrismRebuild,
  RevoluteRebuild,
} from './brep-analytic.js';

export interface SubtractiveToolPlan {
  /** Which stored geometry proved the tool body. */
  source: 'addsub' | 'derived';
  /** Verified analytic plan of the tool solid (or compound of solids). */
  plan: PrismRebuild | RevoluteRebuild | CompoundRebuild;
}

export type AcceptedToolPlan = SubtractiveToolPlan['plan'];

/** A `.brp` this large is the ShapeString / STEP-mesh class: skip the
 *  convert-time boolean + analysis entirely (it can only return a gap and the
 *  kernel walk is expensive — measured: library/099 8-11 MB shapes hang the
 *  derived `cut` for minutes). Mirrors `brep-analytic`'s own 400-TShape cap. */
const MAX_TOOL_BRP_TEXT = 1_500_000;
const MAX_TOOL_BRP_TSHAPES = 4000;
/** 刀体轮廓的发射精度：默认 Draft 量子 1e-6 会把解析坐标舍入出 ~1e-8 相对体积差，
 *  越过等价门 1e-8 容差（library/032 Body001/2/5 实测 3.4e-8 被整件冻结回 L3′）。
 *  刀体是静态重建的解析几何，用 1e-12 保留核读回精度（1e-9 在 library/032
 *  Body001/2 仍留 6.4e-8 相对差），门可逐案放行。 */
const TOOL_EMIT_QUANTUM = 1e-12;

function propLinkValue(obj: FcstdObject, name: string): string | undefined {
  const el = obj.properties.get(name)?.children[0];
  const v = el?.attributes['value'];
  return v && v.length > 0 ? v : undefined;
}

function propFile(obj: FcstdObject, name: string): string | undefined {
  const f = obj.properties.get(name)?.children[0]?.attributes['file'];
  return f && f.length > 0 ? f : undefined;
}

function propVecXYZ(obj: FcstdObject, name: string): [number, number, number] | undefined {
  const a = obj.properties.get(name)?.children[0]?.attributes;
  if (!a) return undefined;
  const x = Number(a['valueX']), y = Number(a['valueY']), z = Number(a['valueZ']);
  if (![x, y, z].every(Number.isFinite)) return undefined;
  return [x, y, z];
}

function tooComplex(text: string): boolean {
  if (text.length > MAX_TOOL_BRP_TEXT) return true;
  const m = /TShapes\s+(\d+)/.exec(text);
  if (m && Number(m[1]) > MAX_TOOL_BRP_TSHAPES) return true;
  return false;
}

function accepted(plan: PartFeatureRebuild): AcceptedToolPlan | undefined {
  if (plan.tier === 'prism' || plan.tier === 'revolute') return plan;
  if (plan.tier === 'compound' && plan.solids.every((s) => s.tier === 'prism' || s.tier === 'revolute')) {
    return plan as CompoundRebuild;
  }
  return undefined;
}

/** Pocket candidates: profile is a non-sketch face (G1 pocket-face-profile) OR
 *  the stored Direction is not parallel to the sketch normal (the
 *  `pocket-direction-off-profile-normal` fallback). Native sketch-profile
 *  pockets keep their existing parametric path untouched. */
function isPocketToolCandidate(obj: FcstdObject, byName: ReadonlyMap<string, FcstdObject>): boolean {
  const profName = propLinkValue(obj, 'Profile') ?? propLinkValue(obj, 'Sketch');
  const prof = profName ? byName.get(profName) : undefined;
  if (!prof) return false;
  if (prof.type !== 'Sketcher::SketchObject') return true;
  const dir = propVecXYZ(obj, 'Direction');
  if (!dir) return false;
  try {
    const m = quatToMatrix(placementOf(prof).q);
    const n: [number, number, number] = [m[2]!, m[5]!, m[8]!];
    const dl = Math.hypot(dir[0], dir[1], dir[2]);
    const nl = Math.hypot(n[0], n[1], n[2]);
    if (!(dl > 0 && nl > 0)) return false;
    const cos = Math.abs((dir[0] * n[0] + dir[1] * n[1] + dir[2] * n[2]) / (dl * nl));
    return cos < 1 - 1e-6;
  } catch {
    return false;
  }
}

/**
 * Pre-compute verified tool plans for every eligible Pocket/Hole in one doc.
 * Keys are object names; absent key ⇒ no analytic plan ⇒ caller keeps its
 * existing L3′ fallback.
 */
export function computeSubtractiveToolPlans(
  kernel: AnalyticKernel,
  objects: readonly FcstdObject[],
  memberText: (file: string) => string | undefined,
): Map<string, SubtractiveToolPlan> {
  const map = new Map<string, SubtractiveToolPlan>();
  const byName = new Map(objects.map((o) => [o.name, o]));
  for (const obj of objects) {
    if (obj.type !== 'PartDesign::Hole' && obj.type !== 'PartDesign::Pocket') continue;
    if (obj.type === 'PartDesign::Pocket' && !isPocketToolCandidate(obj, byName)) continue;

    const resultFile = propFile(obj, 'Shape');
    const baseName = propLinkValue(obj, 'BaseFeature');
    const baseObj = baseName ? byName.get(baseName) : undefined;
    const baseFile = baseObj ? propFile(baseObj, 'Shape') : undefined;
    if (!resultFile || !baseFile) continue;
    const resultText = memberText(resultFile);
    const baseText = memberText(baseFile);
    if (!resultText || !baseText) continue;
    if (tooComplex(baseText) || tooComplex(resultText)) continue;

    const addFile = propFile(obj, 'AddSubShape');
    const addText = addFile ? memberText(addFile) : undefined;

    let hb: number | undefined;
    let hs: number | undefined;
    let ha: number | undefined;
    try {
      hb = kernel.fromBREP(baseText);
      hs = kernel.fromBREP(resultText);
      if (!hb || !hs) continue;
      const resultVol = kernel.getVolume(hs);
      if (!Number.isFinite(resultVol)) continue;

      let chosen: SubtractiveToolPlan | undefined;

      // Candidate A — AddSubShape, only when it constructively reproduces the
      // removed volume (cut(base, addsub) == result).
      if (addText && !tooComplex(addText)) {
        try {
          ha = kernel.fromBREP(addText);
          if (ha) {
            const diff = kernel.cut(hb, ha);
            if (diff) {
              const dv = kernel.getVolume(diff);
              kernel.release(diff);
              const rel = Math.abs(dv - resultVol) / Math.max(1, Math.abs(resultVol));
              if (Number.isFinite(dv) && rel <= 1e-6) {
                const plan = accepted(analyzePartFeatureBrp(kernel, addText, { emitQuantum: TOOL_EMIT_QUANTUM }));
                if (plan) chosen = { source: 'addsub', plan };
              }
            }
          }
        } catch {
          // candidate A may fail (bad AddSubShape / boolean error) — try B
        }
      }

      // Candidate B — derived tool = cut(base.Shape, result.Shape).
      if (!chosen) {
        try {
          const tool = kernel.cut(hb, hs);
          if (tool) {
            try {
              const tv = kernel.getVolume(tool);
              if (Number.isFinite(tv) && tv > 0) {
                const brp = kernel.toBREP?.(tool);
              if (brp) {
                const plan = accepted(analyzePartFeatureBrp(kernel, brp, { emitQuantum: TOOL_EMIT_QUANTUM }));
                if (plan) chosen = { source: 'derived', plan };
              }
              }
            } finally {
              kernel.release(tool);
            }
          }
        } catch {
          // derived boolean failed — keep the L3′ fallback
        }
      }

      if (chosen) map.set(obj.name, chosen);
    } catch {
      // unparseable shape / kernel refusal — leave no entry (fallback intact)
    } finally {
      if (ha) kernel.release(ha);
      if (hs) kernel.release(hs);
      if (hb) kernel.release(hb);
    }
  }
  return map;
}