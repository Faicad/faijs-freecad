/**
 * N5 静态 census（不重新转换、不调 FreeCAD）：读现有 P0-3 账本产物
 * `out/p0-3/cand/rows.jsonl`（+ `out/p0-3/parity.jsonl`）做全量账本审计。
 *
 * - 493 行状态分桶：converted / ran / NOT-CONVERTED（TIMEOUT 或具体错误）/
 *   NOT-RUN（rootBrepError 错误家族）；
 * - 401 已转换逐件 `checkGateSummaryInvariants`（unproven=0、四桶和=targets）；
 * - 383 件 v2 verdict 与 gateSummary/ledger join，量化 gate_false_pass 候选
 *   （certified>0 但非 MATCH 的产品及根级 MISMATCH 列表）。
 *
 * 说明：P0-3 候选归档只保留 rows.jsonl + roots/*.brp，没有逐产品 mapping.json
 * 全文，故对象级 `collectUnprovenParamEmissions` 的静态审计需等待
 * `fcstd-parity-v2` 归档契约（N7）保留 mapping；本脚本明确记录该覆盖边界。
 *
 * 用法：node node_modules/tsx/dist/cli.mjs scripts/p3-ledger-census.ts \
 *   [--run out/p0-3/cand] [--parity out/p0-3/parity.jsonl] [--out out/p0-3/p3-census.json]
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { checkGateSummaryInvariants } from '../src/gate-coverage.js';
import type { FaiMapping } from '../src/container.js';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
interface Row {
  rel: string;
  stem?: string;
  converted?: boolean;
  ran?: boolean;
  convertError?: string;
  runError?: string;
  rootBrepError?: string;
  gateSummary?: FaiMapping['gateSummary'];
  ledger?: { total?: number; l3Prime?: number; certified?: number; native?: number; rebuilt?: number };
  rootBrps?: unknown[];
}
interface ParityRow {
  rel: string;
  verdict?: string;
  worst?: number;
  channel?: string;
  rootSetEqual?: boolean;
  roots?: { name: string; verdict?: string; worst?: number; channel?: string }[];
}
function verdictBucket(r: Row): string {
  if (!r.converted) {
    const e = String(r.convertError ?? 'unknown');
    if (e.includes('TIMEOUT')) return 'not-converted:TIMEOUT';
    if (e.includes('codegen failed')) return `not-converted:codegen-failed:${e.replace(/^codegen failed:\s*/, '').slice(0, 60)}`;
    return `not-converted:${e.slice(0, 60)}`;
  }
  if (!r.ran) {
    const e = String(r.rootBrepError ?? r.runError ?? '');
    if (e.includes('extrude') && e.includes('Solids are not Processed')) return 'not-run:extrude-solids-not-processed';
    if (e.includes('revolve') && e.includes('Solids are not Processed')) return 'not-run:revolve-solids-not-processed';
    if (e.includes('curveType') && e.includes('No geometry')) return 'not-run:curveType-no-geometry';
    if (e.includes('exported no root BREP')) return 'not-run:no-root-brep';
    return `not-run:${(e || 'unknown').slice(0, 60)}`;
  }
  return 'ran';
}

const runDir = resolve(arg('--run') ?? 'out/p0-3/cand');
const parityPath = resolve(arg('--parity') ?? 'out/p0-3/parity.jsonl');
const outPath = resolve(arg('--out') ?? 'out/p0-3/p3-census.json');
const rows = readFileSync(resolve(runDir, 'rows.jsonl'), 'utf8')
  .split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as Row);
const parity = existsSync(parityPath)
  ? readFileSync(parityPath, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as ParityRow)
  : [];
const parityByRel = new Map(parity.map((p) => [p.rel, p]));

const status = new Map<string, string[]>();
for (const r of rows) {
  const b = verdictBucket(r);
  if (!status.has(b)) status.set(b, []);
  status.get(b)!.push(r.rel);
}
const converted = rows.filter((r) => r.converted);
let missingGateSummary = 0;
const invariantViolations: { rel: string; details: string[] }[] = [];
for (const r of converted) {
  if (!r.gateSummary) { missingGateSummary++; continue; }
  const findings = checkGateSummaryInvariants(r.gateSummary);
  if (findings.length > 0) invariantViolations.push({ rel: r.rel, details: findings.map((f) => f.detail ?? f.reason) });
}
const agg = { targets: 0, certified: 0, fallback: 0, internal: 0, unproven: 0 };
for (const r of converted) {
  const gs = r.gateSummary;
  if (!gs) continue;
  for (const k of Object.keys(agg) as (keyof typeof agg)[]) agg[k] += gs[k] ?? 0;
}

const verdictCounts: Record<string, number> = {};
const certifiedByVerdict: Record<string, number> = {};
const falsePassCandidates: { rel: string; verdict: string; worst: number; certified: number; fallback: number; rootMismatches: number }[] = [];
for (const p of parity) {
  const v = p.verdict ?? 'UNKNOWN';
  verdictCounts[v] = (verdictCounts[v] ?? 0) + 1;
  const r = rows.find((x) => x.rel === p.rel);
  const cert = r?.gateSummary?.certified ?? 0;
  if (cert > 0) {
    certifiedByVerdict[v] = (certifiedByVerdict[v] ?? 0) + 1;
    if (v !== 'MATCH') {
      falsePassCandidates.push({
        rel: p.rel,
        verdict: v,
        worst: p.worst ?? 0,
        certified: cert,
        fallback: r?.gateSummary?.fallback ?? 0,
        rootMismatches: (p.roots ?? []).filter((x) => x.verdict === 'MISMATCH').length,
      });
    }
  }
}
const summary = {
  generatedAt: new Date().toISOString(),
  source: { rows: resolve(runDir, 'rows.jsonl'), parity: parityPath },
  total: rows.length,
  statusBuckets: Object.fromEntries([...status.entries()].sort((a, b) => b[1].length - a[1].length).map(([k, v]) => [k, v.length])),
  converted: converted.length,
  gateLedger: {
    convertedWithGateSummary: converted.length - missingGateSummary,
    missingGateSummary,
    objectLevelAuditNote: 'P0-3 archives keep rows.jsonl + root BRPs only (no mapping.json); object-level collectUnprovenParamEmissions deferred to N7 archive contract',
    aggregate401: agg,
    invariantViolations,
  },
  parityJoin: {
    parityRows: parity.length,
    verdictCounts,
    certifiedGt0ProductsByVerdict: certifiedByVerdict,
    gateFalsePassCandidateCount: falsePassCandidates.length,
    gateFalsePassCandidates: falsePassCandidates.sort((a, b) => b.worst - a.worst),
  },
};
writeFileSync(outPath, JSON.stringify(summary, null, 2), 'utf8');
console.log(JSON.stringify({
  total: summary.total,
  statusBuckets: summary.statusBuckets,
  converted: summary.converted,
  gateLedger: { missingGateSummary, violations: invariantViolations.length, aggregate401: agg },
  parityJoin: { verdictCounts, certifiedGt0ProductsByVerdict: certifiedByVerdict, gateFalsePassCandidateCount: falsePassCandidates.length },
}, null, 2));
console.log('written:', outPath);