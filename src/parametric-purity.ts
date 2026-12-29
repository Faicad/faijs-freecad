/**
 * P1 — 参数化纯度门禁与账本标注（docs/plans/2026-11-11-forced-parametric-fcstd-plan.md §6 P1）。
 *
 * 背景：转换管线曾经存在一条被制度化的 BREP 旁路（方案 §3 入口 E1–E13）——
 * `build-fai-zip.ts` 无条件把 FCStd 的 `.brp` 复制进 `assets/`，`feature-translate.ts`
 * 对非白名单类型 / SubShape 载体 / Part::Feature 直接发射 `cad.import_brep`，而
 * `auditMapping` 把 `shape-asset` 记成 `translated`，于是含未登记 L3（冻结加载）的
 * 产品照样 `ok=true` 发货。本模块把「导入必须可核验」变成机器契约（出路与优先级见
 * AGENTS.md：L1 → L2 → L3，认证后的 L3′ 是合法终点）：
 *
 *   G1 零**未认证** BREP 依赖 —— 发射 calls 不得含未登记的 `cad.import_brep`；
 *      `assets/` 不得含未登记的 `.brp`；mapping 不得有未登记的 `shape-asset`
 *      （含 Part::Feature 的零调用变体）；`model/**` 不得引用 `freecad/` shadow。
 *
 * P0.5（2026-12-18，方案 §5.2）：冻结加载从「一律非法」改为「**认证制**」。
 * 已登记（provenance 四元组完整 + 资产在容器内 + sha256 与真实字节相符）的
 * `import_brep` 放行，单独统计为 `L3-prime`；**未登记**仍拒。判定全部在转换期
 * 静态完成，运行期不做任何尝试（AGENTS.md 最高铁律不变）。
 *
 * 2026-12-24 纲领重申：L3′ 不是失败、更不是 block —— 它是 L1/L2 都不可行时的
 * 合法兜底终点。门禁只拒绝**不可核验**的导入（无 provenance / 资产缺失 /
 * 哈希不符），不为「用了导入」这件事本身判死刑。
 *
 * 违反即 `brep-dependency` 家族 gap（`convert.ts` 在 `auditMapping` 之后追加一次调用，
 * 走既有 gap 路径 ⇒ CLI exit 2、不写 zip）。家族名固定为 `brep-dependency`（冒号前
 * 第一 token，与 fcstd-port 的 reason 归一口径兼容），冒号后携带明细。
 *
 * 同时承担账本标注（方案 §5.2 产物契约）：每个对象标注 `parametricLevel`
 *   - `native`：L1 结构参数化（cad.createSketch / 白名单特征 op，零 BREP 依赖）；
 *   - `rebuilt`：L2 解析重建 / 几何固化（cad.profile、cad.sketchOnPlane、
 *     `assets/*.contour.json`）——合法过渡但**不计入 L1 覆盖率**；
 *   - `datum`：结构 / 基准 / 数据载体（preserved-only）；
 *   - `gap`：L3 依赖（shape-asset / import_brep）**未认证**——被门禁拒绝的对象；
 *   - `L3-prime`：同一路径但已完成认证登记（见 `l3-prime.ts`）。
 *   未标注（undefined）：python-baked、skipped-empty 等 P2/P3 阶段再细分的口径。
 *
 * 本模块是纯静态检查：输入全部来自转换期已有事实（call 计划、容器成员名、
 * mapping 账本、发射源码文本），不触碰内核、不做任何运行期尝试。
 */
import type { CadCall } from './feature-translate.js';
import type { FaiMapping, ObjectMappingEntry, ParametricLevel } from './container.js';
import type { GenObjectResult } from './codegen.js';
import { collectL3PrimeViolations, isL3PrimeCertified } from './l3-prime.js';
import { checkGateLedgerInvariants, GATE_COVERAGE_FAMILY } from './gate-coverage.js';

export type { ParametricLevel } from './container.js';

/** gap reason 家族名（冒号前第一 token 固定，便于分桶归一）。 */
export const BREPPENDENCY_FAMILY = 'brep-dependency';

/** L3 冻结加载 op —— 未登记即违规（P0.5 起由 `l3-prime.ts` 统一裁决）。 */
const FROZEN_LOAD_OPS: ReadonlySet<string> = new Set(['cad.import_brep']);

/** L2 解析重建 / 几何固化 op —— 合法过渡，账本必须标 `rebuilt`。 */
const REBUILT_OPS: ReadonlySet<string> = new Set(['cad.profile', 'cad.sketchOnPlane', 'cad.fillSurface']);

/** 纯度门禁输入：全部为转换期静态事实。 */
export interface ParametricPurityInput {
  /** codegen 产出的全部 CadCall（多文件模式下也是全集）。 */
  calls: readonly CadCall[];
  /** 容器成员名全集（含 model/**、assets/**、manifest.json、mapping.json）。 */
  memberNames: readonly string[];
  /** 发射的 model/*.faijs 源码文本（按文件）。 */
  modelTexts: readonly string[];
  /** 对象级账本（auditMapping 之后的最终形态）。 */
  mapping: FaiMapping;
  /** 可选：取容器成员真实字节，用于核验 L3′ provenance 的 sha256。 */
  memberBytes?: (member: string) => Uint8Array | undefined;
}

/** 一条纯度违规；`reason` 以 `brep-dependency:` 开头。 */
export interface PurityViolation {
  name: string;
  type: string;
  reason: string;
}

/**
 * G1 静态纯度检查。返回违规清单（空数组 = 通过）。
 *
 * 检查面（方案 §3 入口 → 检测方式）：
 *   - E5/E6/E7/E8（发射点）+ E2（容器复制）：交给 `collectL3PrimeViolations`
 *     —— 未登记 `cad.import_brep` 按对象记违规，未登记 `assets/*.brp` 按成员记违规，
 *     登记资产缺失 / sha256 不符 / 死登记一并记违规（P0.5）；
 *   - E7 零调用变体（Part::Feature）：mapping `reason === 'shape-asset'` 且无登记
 *     ⇒ 按对象记违规；
 *   - E1 兜底（shadow 供几何）：`modelTexts` 引用 `freecad/` 或出现脱离 call 计划的
 *     `cad.import_brep` ⇒ 按产品记违规。
 *
 * 同一对象同时命中「发射点」与「shape-asset」时只记一条（对象名去重），
 * 保证 gap 清单不因同一事实重复而虚增。
 */
export function checkParametricPurity(input: ParametricPurityInput): PurityViolation[] {
  const violations: PurityViolation[] = collectL3PrimeViolations({
    calls: input.calls,
    memberNames: input.memberNames,
    mapping: input.mapping,
    memberBytes: input.memberBytes,
  });
  const flagged = new Set(violations.map((v) => v.name));

  // E7 zero-call variant — objects whose geometry was promised via `assets/`
  // (reason 'shape-asset') but which emit no calls; with the .brp copy gone
  // (build-fai-zip P1) their geometry silently vanishes unless gapped here.
  // A registered object is allowed through (its asset shipped and is hashed).
  for (const entry of input.mapping.objects) {
    if (entry.reason !== 'shape-asset' || flagged.has(entry.name)) continue;
    if (isL3PrimeCertified(entry)) continue;
    violations.push({
      name: entry.name,
      type: entry.type,
      reason: `${BREPPENDENCY_FAMILY}: shape-asset frozen-load path (no parametric translation, no L3-prime registration)`,
    });
    flagged.add(entry.name);
  }

  // E1 backstop — the shipped sources must not reach for the freecad/ shadow
  // or contain an import_brep the call plan does not know about.
  //
  // 跨模块 re-emit 去重（2026-12-29，P3-1 回归修复 qq/齿轮）：多 Body 文档的
  // 每个 `model/*.faijs` 模块都会在本地重新发射它消费的共享 producer 调用
  // （codegen Interleave re-emit），同一条
  // `let X = cad.import_brep({ asset: "..." });` 会在多个模块里逐字重复。E1 兜底
  // 只关心「发射了计划之外的 import」，所以按语句文本（到 `;` 为止，不含各模块
  // 各自的 `// sN` 尾注释、折叠空白）去重后再与计划条数比较；否则一个 3 模块
  // 产品 17 条计划 import 会被数成 27 条而误判为 brep-dependency gap。
  const plannedImportBrep = input.calls.filter((c) => FROZEN_LOAD_OPS.has(c.op)).length;
  const emittedImportStatements = new Set<string>();
  for (const text of input.modelTexts) {
    if (text.includes('freecad/')) {
      violations.push({
        name: '*model*',
        type: '*product*',
        reason: `${BREPPENDENCY_FAMILY}: model source references freecad/ shadow`,
      });
    }
    const re = /\bcad\.import_brep\s*\(/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const stmtStart = Math.max(text.lastIndexOf('\n', m.index), text.lastIndexOf(';', m.index)) + 1;
      const semi = text.indexOf(';', m.index);
      const stmt = (semi >= 0 ? text.slice(stmtStart, semi) : text.slice(stmtStart)).replace(/\s+/g, ' ').trim();
      emittedImportStatements.add(stmt);
    }
  }
  if (emittedImportStatements.size > plannedImportBrep) {
    violations.push({
      name: '*model*',
      type: '*product*',
      reason: `${BREPPENDENCY_FAMILY}: cad.import_brep in emitted source beyond call plan`,
    });
  }

  // P3-1 门覆盖静态断言：每个参数化发射都必须有等价证书或显式覆盖标注，
  // 且 gateSummary 四桶自洽（`unproven === 0`）。这条与转换期 fail-closed
  // 分支互为表里——那里保证结构上不可达，这里保证产物真的没带病发货。
  for (const finding of checkGateLedgerInvariants(input.mapping)) {
    violations.push({
      name: finding.name,
      type: finding.type,
      reason: `${GATE_COVERAGE_FAMILY}: ${finding.reason}`
        + (finding.detail ? ` (${finding.detail})` : ''),
    });
    flagged.add(finding.name);
  }

  return violations;
}

/**
 * 账本标注：给每个 mapping 对象写 `parametricLevel`（方案 §5.2）。
 *
 * 判定只依赖转换期事实（GenObjectResult.calls / disposition、mapping artifacts、
 * provenance），与纯度门禁同源，不引入第二套口径。规则见文件头。
 *
 * @param mapping auditMapping 之后的账本（原地标注）。
 * @param objects codegen 的逐对象结果（calls / disposition / reason）。
 */
export function annotateParametricLevels(mapping: FaiMapping, objects: readonly GenObjectResult[]): void {
  const byName = new Map(objects.map((o) => [o.name, o] as const));
  for (const entry of mapping.objects) {
    const level = parametricLevelOf(entry, byName.get(entry.name));
    if (level !== undefined) entry.parametricLevel = level;
  }
}

function parametricLevelOf(entry: ObjectMappingEntry, gen: GenObjectResult | undefined): ParametricLevel | undefined {
  // L3′ first — a registered frozen load is shippable, tracked separately from L1.
  if (isL3PrimeCertified(entry)) return 'L3-prime';
  // L3 — an object on the unregistered frozen-load path is a gap regardless of
  // what else its calls say (the purity gate will fail the product anyway).
  if (entry.reason === 'shape-asset') return 'gap';
  if (gen !== undefined && gen.calls.some((c) => c.op === 'cad.import_brep')) return 'gap';
  // L2 — analytic rebuild / geometry-freeze ops, or a contour-asset-backed sketch.
  if (gen !== undefined && gen.calls.some((c) => REBUILT_OPS.has(c.op))) return 'rebuilt';
  if (entry.artifacts.some((a) => a.endsWith('.contour.json'))) return 'rebuilt';
  // L1 — parametric translation with zero BREP dependency.
  if (gen !== undefined && gen.disposition === 'translated') return 'native';
  // Structural / datum / data carriers.
  if (entry.disposition === 'preserved-only') return 'datum';
  // python-baked / skipped-empty / baked-pending — deliberately unmarked in P1.
  return undefined;
}
