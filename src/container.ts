/**
 * FCStd fidelity ledger schema (`mapping.json`, docs/fai-zip-format.md §8.2).
 *
 * `mapping.json` is a convention of **this producer**, not part of the `.fai`
 * format: the container itself — `manifest.json`, `models[]`, assets and the
 * read/write API — belongs to the format and lives in core
 * (`@faicad/faijs/io/fai-zip`). What stays here is the per-object accounting a
 * conversion must produce so that nothing is lost silently (V3).
 */
import type { FcstdObject } from './document.js';
import type { EquivalenceCertificate } from './equivalence-gate.js';

/**
 * Per-object fidelity ledger. Every `<ObjectData>` object must have exactly one
 * disposition: translated | baked | preserved-only (V3 zero-silent-loss).
 *
 * P1 (2026-11-12, forced-parametric plan): `unclassified` is the honest
 * INITIAL state — the ledger must not presume `baked` before feature
 * translation ran (避免账本先入为主)。Leftover `unclassified` after the audit
 * is a translation gap, never silently shipped.
 */
export type ObjectDisposition =
  | 'translated'
  | 'python-baked'
  | 'skipped-empty'
  | 'preserved-only'
  | 'unclassified'
  | 'baked';

/**
 * P1 对象级参数化阶梯（方案 §1.2 / §5.2）：
 * - `native`    — L1 结构参数化（唯一计入 L1 覆盖率的形态）；
 * - `rebuilt`   — L2 解析重建 / 几何固化（cad.profile、cad.sketchOnPlane、
 *   `assets/*.contour.json`）——合法过渡，必须显式标记；
 * - `datum`     — 结构 / 基准 / 数据载体；
 * - `gap`       — L3 冻结加载路径（shape-asset / import_brep）**未认证**，被纯度门禁拒绝；
 * - `L3-prime`  — 同一条冻结加载路径，但已按方案 §5.2 完成认证登记
 *   （provenance 四元组 + 资产 sha256 绑定），门禁放行、单独统计、不计入 L1。
 * `undefined` = P1 阶段不标注的口径（python-baked、skipped-empty 等）。
 */
export type ParametricLevel = 'native' | 'rebuilt' | 'datum' | 'gap' | 'L3-prime';

/** One mapping.json entry: a single object's fidelity disposition, reason and produced artifacts. */
export interface ObjectMappingEntry {
  /** FCStd object name */
  name: string;
  type: string;
  disposition: ObjectDisposition;
  /** why not translated (required when disposition !== 'translated') */
  reason?: string;
  /** produced artifacts, container-relative paths */
  artifacts: string[];
  /** M3 sketch fidelity level (D3) */
  sketch?: {
    level: 'solved' | 'initial-value' | 'baked';
    reason?: string;
    /** GCS primitives for future editable-sketch upgrade (D1) */
    gcs?: unknown;
  };
  /** P1 参数化阶梯标注（见 {@link ParametricLevel}）；缺省 = 未标注口径 */
  parametricLevel?: ParametricLevel;
  /**
   * L3′ 认证登记（方案 §5.2 第 3 条）。仅当 `parametricLevel === 'L3-prime'`
   * 时出现；四元组缺一即视为**未认证**，门禁按 `gap` 拒绝。
   */
  provenance?: L3PrimeProvenance;
  /**
   * P3 转换期等价证书（发布转换器运行时现场生成，见 `src/equivalence-gate.ts`）。
   * 仅当该对象保留了参数化发射（native/rebuilt）并通过门时写入；L3′ 对象的
   * 降级原因记在 provenance.gateOutcome / gateMetrics。
   */
  equivalence?: EquivalenceCertificate;
  /**
   * P3-1 覆盖标注：参数化发射（native/rebuilt）没有证书时的静态解释。
   * - `consumer-root`：该对象不是产物终端，几何由消费它的根对象的门证书覆盖；
   * - `not-gate-target`：不是 solid 门目标（曲面/线框/草图/无保存 .brp 等）。
   * 缺省（无标注）+ 无证书 = 未认证发射，由 `src/gate-coverage.ts` 静态抓出。
   */
  gateCoverage?: GateCoverage;
}

/** P3-1 参数化发射的覆盖来源标注（见 {@link ObjectMappingEntry.gateCoverage}）。 */
export type GateCoverage = 'consumer-root' | 'not-gate-target';

/** P3 证书门结果分类（写入 L3′ provenance，供 Q 改进队列分组）。 */
export type GateOutcome = 'exact' | 'passed' | 'gate-fail' | 'cross-kernel-sensitive' | 'no-candidate';

/** P3 证书门摘要指标（与 EquivalenceCertificate 对应，写入 L3′ provenance）。 */
export interface GateMetricsSummary {
  reason?: string;
  dVol?: number | null;
  dArea?: number;
  dBBox?: number | null;
  dCOM?: number | null;
  solidsEqual?: boolean;
  topologyEqual?: boolean;
  crossKernelSensitive?: boolean;
  /** P3-1 面签名证据（诊断记录）。 */
  faceSignatureKindSetsEqual?: boolean | null;
  faceSignatureMaxAreaRel?: number | null;
  faceSignatureTruncated?: boolean;
  /** 拓扑计数明细（诊断用；P3 判据与 false-pass 审计依据）。 */
  solidsSource?: number;
  solidsCandidate?: number;
  facesSource?: number;
  facesCandidate?: number;
  edgesSource?: number;
  edgesCandidate?: number;
  verticesSource?: number;
  verticesCandidate?: number;
}

/**
 * L3′ 冻结加载的认证四元组（方案 §5.2）：`{asset, sha256, l1Attempt,
 * l2Attempt, apiChecked}`。写入产品 manifest / mapping.json，运行时纯度门禁
 * 只放行**已登记**且资产字节与 sha256 相符的 `cad.import_brep`。
 *
 * - `asset`：容器成员路径（`assets/<Name>.brp`），不是 op 用的去扩展名 key；
 * - `sha256`：发货资产字节的 hex 摘要（转换期对真实字节计算）；
 * - `l1Attempt` / `l2Attempt`：两条静态尝试的明确 reason code（§5.2 第 1 条）；
 * - `apiChecked`：核对过的 faijs 版本与结论（§5.2 第 2 条）。
 */
export interface L3PrimeProvenance {
  asset: string;
  sha256: string;
  l1Attempt: string;
  l2Attempt: string;
  apiChecked: string;
  /** P2/P3：源档 Shape 成员名（FCStd ZIP 成员，如 `PartShape42.brp`）。 */
  sourceShapeMember?: string;
  /** P3：证书门结论分类（旧登记缺省时按 `no-candidate` 兼容）。 */
  gateOutcome?: GateOutcome;
  /** P3：证书门失败/敏感类摘要（仅诊断，不参与准入）。 */
  gateMetrics?: GateMetricsSummary;
}

/** One lifted leaf parameter, recorded so a UI can list what it may re-drive (C4). */
export interface ParamMappingEntry {
  /** emitted `const` identifier (`p_`-prefixed, deduped) */
  name: string;
  /** provenance: which FCStd leaf this came from, e.g. `Spreadsheet::Sheet.Alias:Data.width` */
  source: string;
}

/** mapping.json schema: the per-object fidelity ledger (zero silent loss, V3). */
export interface FaiMapping {
  /** one entry per <ObjectData> object */
  objects: ObjectMappingEntry[];
  /**
   * C1/C2/C4 (2026-09-28 plan): the lifted leaf parameters, in `const` emission
   * order. Omitted when the document has none.
   */
  params?: ParamMappingEntry[];
  /** P3：转换期证书门覆盖摘要（诊断/静态断言 `unproven === 0`）。 */
  gateSummary?: GateSummary;
  /** P5-1：归档契约元数据（源 hash / 转换器与内核版本 / 判据版本）。 */
  archive?: import('./archive-contract.js').FaiArchiveContract;
}

/** P3 conversion-time gate coverage summary (see docs/plans/2026-12-27-guaranteed-match-plan.md). */
export interface GateSummary {
  /** Shape-bearing solid objects (saved solid `.brp` + generation variable) the gate attempted. */
  targets: number;
  /** Gate targets keeping parametric emission with a PASS certificate on the final product. */
  certified: number;
  /** Gate targets statically frozen to L3′ by the gate (gate-fail / sensitive / runtime-error / pass-limit). */
  fallback: number;
  /** Gate targets that are internal features (not outputs of the product), covered by their consumer root. */
  internal: number;
  /** Gate targets left without a certificate on the final product — must be 0 (fail-closed). */
  unproven: number;
}

/**
 * Default disposition for an object type before feature translation (M4).
 * P1 (forced-parametric plan): the ledger never presumes `baked` up front —
 * sketches and non-datum objects start `unclassified` and are settled by
 * `auditMapping` after feature translation (leftover `unclassified` = gap).
 * @param obj the FCStd object to classify
 * @returns `unclassified` for sketches and non-datum objects, `preserved-only` for datum types
 */
export function initialDisposition(obj: FcstdObject): { disposition: ObjectDisposition; reason?: string } {
  if (obj.type === 'Sketcher::SketchObject') {
    return { disposition: 'unclassified', reason: 'pending-sketch-channel' };
  }
  if (obj.type === 'App::Origin' || obj.type === 'App::Plane' || obj.type === 'App::Line') {
    return { disposition: 'preserved-only', reason: 'datum' };
  }
  return { disposition: 'unclassified', reason: 'feature-translation-pending' };
}
