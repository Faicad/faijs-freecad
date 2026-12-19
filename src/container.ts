/**
 * FCStd fidelity ledger schema (`mapping.json`, docs/fai-zip-format.md §8.2).
 *
 * `mapping.json` is a convention of **this producer**, not part of the `.fai.zip`
 * format: the container itself — `manifest.json`, `models[]`, assets and the
 * read/write API — belongs to the format and lives in core
 * (`@faicad/faijs/io/fai-zip`). What stays here is the per-object accounting a
 * conversion must produce so that nothing is lost silently (V3).
 */
import type { FcstdObject } from './document.js';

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
   * D/§7（2026-12-20）per-solid 拆分资产的登记背书：转换器把一个多 solid 冻结
   * 资产拆成 `assets/<key>@s<i>.brp` 逐份 import（见 `brep-solids.ts`）。母资产
   * 仍是 `provenance.asset`，本列表给出每份拆分资产的容器路径与真实字节 sha256；
   * 纯度门禁按「一对象多资产」核验（l3-prime.ts 判据 2/3）。
   */
  splitAssets?: { asset: string; sha256: string }[];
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
