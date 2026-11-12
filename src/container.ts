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
 * - `native`  — L1 结构参数化（唯一计入 L1 覆盖率的形态）；
 * - `rebuilt` — L2 解析重建 / 几何固化（cad.profile、cad.sketchOnPlane、
 *   `assets/*.contour.json`）——合法过渡，必须显式标记；
 * - `datum`   — 结构 / 基准 / 数据载体；
 * - `gap`     — L3 冻结加载路径（shape-asset / import_brep），被纯度门禁拒绝。
 * `undefined` = P1 阶段不标注的口径（python-baked、skipped-empty 等）。
 */
export type ParametricLevel = 'native' | 'rebuilt' | 'datum' | 'gap';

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
