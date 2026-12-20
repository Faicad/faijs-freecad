/**
 * 账本统计与覆盖率：口径唯一（方案 v6 §5.1）。
 *
 * 建模语句数 = 账本 entries 中 disposition ∈ {native, composed, rebuilt, scripted, computed,
 * imported, gap} 的条目按 statementId 去重后的数量；datum / non-modeling 不计入。
 * （S-A 定稿后不再产生 scripted；此处枚举刻意保持与方案 §5.1 词表一致。）
 * 原生参数化覆盖率 = (native + composed 语句数) / 建模语句数。
 */
import type { Disposition, FcLedger } from './ir.js';

export const ALL_DISPOSITIONS: readonly Disposition[] = [
  'native', 'composed', 'rebuilt', 'computed', 'imported', 'datum', 'gap', 'non-modeling',
];

const MODELING: ReadonlySet<Disposition> = new Set(['native', 'composed', 'rebuilt', 'computed', 'imported', 'gap']);
const NATIVE_PARAMETRIC: ReadonlySet<Disposition> = new Set(['native', 'composed']);

export type DispositionCounts = Record<Disposition, number>;

export interface CoverageReport {
  /** 每条账本条目按 disposition 计数（含 datum / non-modeling）。 */
  counts: DispositionCounts;
  /** 建模语句数（去重 statementId）。 */
  modelingStatements: number;
  /** 原生参数化语句数 = native + composed（去重 statementId）。 */
  nativeParametric: number;
  /** 覆盖率；建模语句数为 0 时为 null。 */
  coverage: number | null;
  /** 按 op（callee）拆分的同口径覆盖率。 */
  byCallee: Record<string, Omit<CoverageReport, 'byCallee'>>;
}

function emptyCounts(): DispositionCounts {
  return Object.fromEntries(ALL_DISPOSITIONS.map((d) => [d, 0])) as DispositionCounts;
}

export function ledgerCoverage(ledger: FcLedger): CoverageReport {
  const counts = emptyCounts();
  const modelingStatements = new Set<string>();
  const nativeParametric = new Set<string>();
  const per = new Map<string, {
    counts: DispositionCounts;
    modeling: Set<string>;
    native: Set<string>;
  }>();
  for (const e of ledger.entries) {
    counts[e.disposition]++;
    if (MODELING.has(e.disposition)) modelingStatements.add(e.statementId);
    if (NATIVE_PARAMETRIC.has(e.disposition)) nativeParametric.add(e.statementId);
    let bucket = per.get(e.callee);
    if (!bucket) {
      bucket = { counts: emptyCounts(), modeling: new Set(), native: new Set() };
      per.set(e.callee, bucket);
    }
    bucket.counts[e.disposition]++;
    if (MODELING.has(e.disposition)) bucket.modeling.add(e.statementId);
    if (NATIVE_PARAMETRIC.has(e.disposition)) bucket.native.add(e.statementId);
  }
  const byCallee: CoverageReport['byCallee'] = {};
  for (const [callee, b] of per) {
    byCallee[callee] = {
      counts: b.counts,
      modelingStatements: b.modeling.size,
      nativeParametric: b.native.size,
      coverage: b.modeling.size === 0 ? null : b.native.size / b.modeling.size,
    };
  }
  return {
    counts,
    modelingStatements: modelingStatements.size,
    nativeParametric: nativeParametric.size,
    coverage: modelingStatements.size === 0 ? null : nativeParametric.size / modelingStatements.size,
    byCallee,
  };
}

/** 单行摘要（CLI / 报告用）。 */
export function formatCoverage(report: CoverageReport): string {
  const pct = report.coverage === null ? 'n/a' : `${(report.coverage * 100).toFixed(1)}%`;
  const c = report.counts;
  return `native=${c.native} composed=${c.composed} rebuilt=${c.rebuilt} computed=${c.computed} imported=${c.imported} datum=${c.datum} gap=${c.gap} non-modeling=${c['non-modeling']} coverage=${pct} (${report.nativeParametric}/${report.modelingStatements})`;
}