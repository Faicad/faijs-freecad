/**
 * P3-1 — static "uncertified emission" check over a `mapping.json` ledger.
 *
 * The conversion-time equivalence gate (`src/equivalence-gate.ts`) decides at
 * conversion time which parametric (native/rebuilt) objects may ship as code:
 * each one needs a PASS certificate against the final generated product. This
 * module is the **offline/static** counterpart: given any produced ledger, it
 * re-derives the invariant without running the converter or the kernel, so a
 * stale / hand-edited / regressed artifact can be caught by CI or by a release
 * boundary check.
 *
 * Invariants checked:
 * - every native/rebuilt, non-sketch object has either `equivalence.ok === true`
 *   or an explicit `gateCoverage` annotation (`consumer-root` / `not-gate-target`);
 * - `gateSummary.unproven === 0` and `certified + fallback + internal === targets`.
 *
 * Archives written before the P3 ledger carry no `gateSummary`; they are left
 * alone (nothing to assert — this is not a retroactive verdict on old output).
 */
import type { FaiMapping, ObjectMappingEntry } from './container.js';

/** 草图通道有自己的保真阶梯（M3 / sketch2d 门），不进 solid 门覆盖口径。 */
export const SKETCH_LIKE_TYPE = /^Sketcher::/;

/**
 * gap reason 家族名（冒号前第一 token）。与 `brep-dependency` 分开桶：这是
 * P3 门覆盖缺口，不是未登记冻结加载。
 */
export const GATE_COVERAGE_FAMILY = 'gate-coverage';

export interface UnprovenEmission {
  name: string;
  type: string;
  parametricLevel: ObjectMappingEntry['parametricLevel'];
  reason: 'uncertified-parametric-emission' | 'ledger-invariant-violated';
  detail?: string;
}

function isParametric(entry: ObjectMappingEntry): boolean {
  return entry.parametricLevel === 'native' || entry.parametricLevel === 'rebuilt';
}

/**
 * 未认证发射清单：参数化对象既无等价证书、又无覆盖标注。
 * 只对带 `gateSummary` 的账本生效（P3 之后产物）。
 */
export function collectUnprovenParamEmissions(mapping: FaiMapping): UnprovenEmission[] {
  if (!mapping.gateSummary) return [];
  const out: UnprovenEmission[] = [];
  for (const entry of mapping.objects) {
    if (!isParametric(entry)) continue;
    if (SKETCH_LIKE_TYPE.test(entry.type)) continue;
    if (entry.equivalence?.ok === true) continue;
    if (entry.gateCoverage !== undefined) continue;
    out.push({
      name: entry.name,
      type: entry.type,
      parametricLevel: entry.parametricLevel ?? 'native',
      reason: 'uncertified-parametric-emission',
    });
  }
  return out;
}

/**
 * 仅凭 gateSummary 的账本不变量（unproven=0，四桶互斥且和为 targets）。
 * 离线 census 在只有 rows.jsonl（无完整 mapping.json 归档）时复用本函数；
 * `checkGateLedgerInvariants` 也调用它，保证口径单一。
 */
export function checkGateSummaryInvariants(gs: FaiMapping['gateSummary']): UnprovenEmission[] {
  const findings: UnprovenEmission[] = [];
  if (!gs) return findings;
  if (gs.unproven !== 0) {
    findings.push({
      name: '*product*',
      type: '*product*',
      parametricLevel: 'native',
      reason: 'ledger-invariant-violated',
      detail: `gateSummary.unproven=${gs.unproven} (must be 0)`,
    });
  }
  if (gs.certified + gs.fallback + gs.internal !== gs.targets) {
    findings.push({
      name: '*product*',
      type: '*product*',
      parametricLevel: 'native',
      reason: 'ledger-invariant-violated',
      detail: `gateSummary buckets ${gs.certified}+${gs.fallback}+${gs.internal} != targets ${gs.targets}`,
    });
  }
  return findings;
}

/** 账本自身不变量：unproven 必须为 0，且四桶恰好覆盖全部目标。 */
export function checkGateLedgerInvariants(mapping: FaiMapping): UnprovenEmission[] {
  return [...collectUnprovenParamEmissions(mapping), ...checkGateSummaryInvariants(mapping.gateSummary)];
}
