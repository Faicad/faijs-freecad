/**
 * P0-3 全量 v2 基线汇总（只读 out/ 产物，生成 markdown 报告 + JSON 摘要）。
 *
 * usage:
 *   tsx scripts/parity-v2-baseline-report.ts \
 *     --truth out/p0-3/truth --cand out/p0-3/cand \
 *     --parity out/p0-3/parity.jsonl --list out/p0-3-all.txt \
 *     --md docs/analysis/2026-12-27-parity-v2-baseline.md \
 *     --json out/p0-3/baseline-summary.json
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const arg = (name: string, dflt?: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && process.argv[i + 1]) return process.argv[i + 1]!;
  if (dflt !== undefined) return dflt;
  throw new Error(`missing --${name}`);
};
const TRUTH_DIR = arg('truth');
const CAND_DIR = arg('cand');
const PARITY = arg('parity');
const LIST = arg('list', '');
const OUT_MD = arg('md');
const OUT_JSON = arg('json');

const readJsonl = (p: string): Record<string, any>[] => {
  if (!existsSync(p)) return [];
  return readFileSync(p, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
};
const bucketOf = (rel: string): string => rel.split('/')[0] ?? '(root)';

const list = LIST && existsSync(LIST)
  ? readFileSync(LIST, 'utf8').split('\n').map((s) => s.trim()).filter(Boolean)
  : [];
const truthRows = readJsonl(join(TRUTH_DIR, 'truth.jsonl'));
const candRows = readJsonl(join(CAND_DIR, 'rows.jsonl'));
const parityRows = readJsonl(PARITY);
const truthBy = new Map(truthRows.map((r) => [String(r.file), r]));
const candBy = new Map(candRows.map((r) => [String(r.rel ?? r.file), r]));
const parityBy = new Map(parityRows.map((r) => [String(r.rel), r]));
const allRels = [...new Set([
  ...list, ...truthBy.keys(), ...candBy.keys(), ...parityBy.keys(),
])].sort();

const buckets = [...new Set(allRels.map(bucketOf))].sort();
const verdictKeys = ['MATCH', 'NEAR', 'MISMATCH', 'SOURCE-GAP', 'NO-TRUTH', 'NOT-RUN', 'NO-CAND-ROOTS', 'NO-RECORD'] as const;

interface BucketStat {
  total: number;
  truthOk: number; truthFail: number;
  converted: number; convertedFail: number;
  ran: number; ranFail: number;
  judged: number;
  verdicts: Record<string, number>;
  nearOrMismatchReasons: Record<string, number>;
  rootFailureReasons: Record<string, number>;
  gate: { rows: number; targets: number; certified: number; fallback: number; internal: number; unproven: number };
  ledger: { total: number; l3Prime: number; certified: number; native: number; rebuilt: number };
}
const emptyStat = (): BucketStat => ({
  total: 0, truthOk: 0, truthFail: 0, converted: 0, convertedFail: 0, ran: 0, ranFail: 0, judged: 0,
  verdicts: {}, nearOrMismatchReasons: {}, rootFailureReasons: {},
  gate: { rows: 0, targets: 0, certified: 0, fallback: 0, internal: 0, unproven: 0 },
  ledger: { total: 0, l3Prime: 0, certified: 0, native: 0, rebuilt: 0 },
});
const statOf = new Map<string, BucketStat>();
const missingVerdict: string[] = [];
const nonMatchSamples: Array<{ rel: string; verdict: string; worst?: number; reasons: string[] }> = [];
const nearSamples: Array<{ rel: string; worst: number; channel?: string }> = [];

for (const rel of allRels) {
  const b = bucketOf(rel);
  if (!statOf.has(b)) statOf.set(b, emptyStat());
  const st = statOf.get(b)!;
  st.total++;
  const t = truthBy.get(rel);
  if (t?.ok) st.truthOk++; else st.truthFail++;
  const c = candBy.get(rel);
  if (c?.converted) st.converted++; else if (c) st.convertedFail++;
  if (c?.ran) st.ran++; else if (c) st.ranFail++;
  const p = parityBy.get(rel);
  let verdict: string;
  const reasons: string[] = [];
  if (p) {
    verdict = String(p.verdict ?? 'UNKNOWN');
    const roots: Record<string, any>[] = Array.isArray(p.roots) ? p.roots : [];
    for (const r of roots) {
      if (r.verdict === 'MATCH') continue;
      const why = String(r.reason || r.channel || r.verdict || '?');
      st.nearOrMismatchReasons[why] = (st.nearOrMismatchReasons[why] ?? 0) + 1;
      reasons.push(`${r.name}:${why}`);
    }
    if (verdict === 'NEAR' || verdict === 'MISMATCH') {
      nearSamples.push({ rel, worst: Number(p.worst ?? 0), channel: p.channel });
      nonMatchSamples.push({ rel, verdict, worst: Number(p.worst ?? 0), reasons: reasons.slice(0, 6) });
    } else if (verdict !== 'MATCH') {
      nonMatchSamples.push({ rel, verdict, worst: Number(p.worst ?? 0), reasons: reasons.slice(0, 6) });
    }
  } else if (!c?.converted) {
    verdict = 'NOT-CONVERTED';
  } else if (!t?.ok) {
    verdict = 'NO-TRUTH';
  } else if (!c?.ran) {
    verdict = 'NOT-RUN';
  } else {
    verdict = 'NO-CAND-ROOTS';
    missingVerdict.push(rel);
  }
  st.verdicts[verdict] = (st.verdicts[verdict] ?? 0) + 1;
  if (verdict === 'MATCH') st.judged++;
  if (c) {
    if (c.gateSummary && typeof c.gateSummary === 'object') {
      const gs = c.gateSummary as Record<string, number>;
      st.gate.rows++;
      for (const k of ['targets', 'certified', 'fallback', 'internal', 'unproven'] as const) {
        st.gate[k] += Number(gs[k] ?? 0);
      }
    }
    if (c.ledger && typeof c.ledger === 'object') {
      const lg = c.ledger as Record<string, number>;
      for (const k of ['total', 'l3Prime', 'certified', 'native', 'rebuilt'] as const) {
        st.ledger[k] += Number(lg[k] ?? 0);
      }
    }
  }
}

// Stage-level failure reasons (top 10 per bucket).
const stageReasons = new Map<string, Record<string, number>>();
const bump = (map: Map<string, Record<string, number>>, b: string, why: string) => {
  if (!map.has(b)) map.set(b, {});
  const m = map.get(b)!;
  m[why] = (m[why] ?? 0) + 1;
};
const normWhy = (s: string): string => {
  const str = String(s || '(empty)');
  const head = str.split(':')[0]!.slice(0, 80);
  return head;
};
for (const rel of allRels) {
  const b = bucketOf(rel);
  const c = candBy.get(rel);
  if (!c) continue;
  if (c.convertError) bump(stageReasons, `${b}:convert`, normWhy(c.convertError));
  else if (c.converted && !c.ran && c.runError) bump(stageReasons, `${b}:run`, normWhy(c.runError));
  else if (!c.ran) bump(stageReasons, `${b}:run`, '(no step / timeout)');
}
const truthFailReasons = new Map<string, Record<string, number>>();
for (const rel of allRels) {
  const t = truthBy.get(rel);
  if (t && !t.ok) bump(truthFailReasons, bucketOf(rel), normWhy(t.error ?? 'truth-fail'));
}
const topEntries = (m: Record<string, number> | undefined, n = 8): Array<[string, number]> =>
  Object.entries(m ?? {}).sort((a, b) => b[1] - a[1]).slice(0, n);

const totalAll = { ...emptyStat() };
const mergeStat = (dst: BucketStat, src: BucketStat) => {
  dst.total += src.total; dst.truthOk += src.truthOk; dst.truthFail += src.truthFail;
  dst.converted += src.converted; dst.convertedFail += src.convertedFail;
  dst.ran += src.ran; dst.ranFail += src.ranFail; dst.judged += src.judged;
  for (const k of Object.keys(src.verdicts)) dst.verdicts[k] = (dst.verdicts[k] ?? 0) + src.verdicts[k]!;
  for (const [a, b] of [['gate', src.gate], ['ledger', src.ledger]] as const) {
    for (const k of Object.keys(b)) (dst[a] as Record<string, number>)[k] = ((dst[a] as Record<string, number>)[k] ?? 0) + (b as Record<string, number>)[k]!;
  }
};
for (const st of statOf.values()) mergeStat(totalAll, st);

const pct = (n: number, d: number): string => (d > 0 ? `${((n / d) * 100).toFixed(1)}%` : '-');
const verdictCols = ['MATCH', 'NEAR', 'MISMATCH', 'SOURCE-GAP', 'NOT-CONVERTED', 'NO-TRUTH', 'NOT-RUN', 'NO-CAND-ROOTS'] as const;

const md: string[] = [];
md.push('# P0-3 全量 v2 基线（2026-12-27）');
md.push('');
md.push('口径：TruthContract v2（`--contract v2` 归一化修复后重跑，逐根 `.brp` + `shapeSha256` 齐备）；候选为 HEAD 工作树（含 P3 fail-closed 证书门与 P2-3 纯 L3′ 直通）；v2 judge 无 witness 升级。');
md.push('');
md.push('## 分桶总表');
md.push('');
md.push('| 桶 | 样本 | truth ok | 转换成功 | 运行出根 | ' + verdictCols.join(' | ') + ' |');
md.push('|---|---:|---:|---:|---:|' + verdictCols.map(() => '---:').join('|') + '|');
for (const [b, st] of [...statOf.entries()].sort((a, c) => a[0].localeCompare(c[0]))) {
  md.push(`| ${b} | ${st.total} | ${st.truthOk} (${pct(st.truthOk, st.total)}) | ${st.converted} (${pct(st.converted, st.total)}) | ${st.ran} (${pct(st.ran, st.total)}) | `
    + verdictCols.map((v) => st.verdicts[v] ?? 0).join(' | ') + ' |');
}
md.push(`| **合计** | ${totalAll.total} | ${totalAll.truthOk} (${pct(totalAll.truthOk, totalAll.total)}) | ${totalAll.converted} (${pct(totalAll.converted, totalAll.total)}) | ${totalAll.ran} (${pct(totalAll.ran, totalAll.total)}) | `
  + verdictCols.map((v) => totalAll.verdicts[v] ?? 0).join(' | ') + ' |');
md.push('');
md.push('## P3 证书门覆盖（仅转换成功产物，来自 rows.jsonl 的 gateSummary）');
md.push('');
md.push('| 桶 | 有 gateSummary 的产物 | targets | certified | fallback | internal | unproven | L3′ 对象 | 持证参数化对象 | native | rebuilt |');
md.push('|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
for (const [b, st] of [...statOf.entries()].sort((a, c) => a[0].localeCompare(c[0]))) {
  md.push(`| ${b} | ${st.gate.rows} | ${st.gate.targets} | ${st.gate.certified} | ${st.gate.fallback} | ${st.gate.internal} | ${st.gate.unproven} | ${st.ledger.l3Prime} | ${st.ledger.certified} | ${st.ledger.native} | ${st.ledger.rebuilt} |`);
}
md.push(`| **合计** | ${totalAll.gate.rows} | ${totalAll.gate.targets} | ${totalAll.gate.certified} | ${totalAll.gate.fallback} | ${totalAll.gate.internal} | ${totalAll.gate.unproven} | ${totalAll.ledger.l3Prime} | ${totalAll.ledger.certified} | ${totalAll.ledger.native} | ${totalAll.ledger.rebuilt} |`);
md.push('');
md.push('## 非 MATCH 归因');
md.push('');
for (const [b, st] of [...statOf.entries()].sort((a, c) => a[0].localeCompare(c[0]))) {
  md.push(`### ${b}`);
  md.push('');
  md.push(`- v2 判定：${Object.entries(st.verdicts).map(([k, v]) => `${k} ${v}`).join('，')}`);
  md.push(`- 逐根非 MATCH 原因 Top：${topEntries(st.nearOrMismatchReasons).map(([k, v]) => `\`${k}\` ×${v}`).join('；') || '无'}`);
  const sr = stageReasons.get(`${b}:convert`);
  if (sr) md.push(`- 转换失败原因 Top：${topEntries(sr).map(([k, v]) => `\`${k}\` ×${v}`).join('；')}`);
  const rr = stageReasons.get(`${b}:run`);
  if (rr) md.push(`- 运行失败原因 Top：${topEntries(rr).map(([k, v]) => `\`${k}\` ×${v}`).join('；')}`);
  const tf = truthFailReasons.get(b);
  if (tf) md.push(`- truth 失败原因：${topEntries(tf).map(([k, v]) => `\`${k}\` ×${v}`).join('；')}`);
  md.push('');
}
md.push('## NEAR / MISMATCH 明细（按 worst 降序，前 40）');
md.push('');
md.push('| 样本 | 判定 | worst | 原因 |');
md.push('|---|---|---:|---|');
for (const s of nonMatchSamples.sort((a, b) => (b.worst ?? 0) - (a.worst ?? 0)).slice(0, 40)) {
  md.push(`| ${s.rel} | ${s.verdict} | ${s.worst ?? ''} | ${s.reasons.join('; ').slice(0, 160)} |`);
}
md.push('');
md.push('## 产物');
md.push('');
md.push(`- 列表：${LIST || '(来自 jsonl)'}`);
md.push(`- truth：\`${TRUTH_DIR}\`；候选：\`${CAND_DIR}\`；v2 判定：\`${PARITY}\``);
md.push(`- JSON 摘要：\`${OUT_JSON}\``);
md.push('');

mkdirSync(dirname(OUT_MD), { recursive: true });
writeFileSync(OUT_MD, md.join('\n'));
const summary = {
  generatedAt: new Date().toISOString(),
  buckets: Object.fromEntries([...statOf.entries()].sort((a, c) => a[0].localeCompare(c[0]))),
  total: totalAll,
  stageReasons: Object.fromEntries(stageReasons),
  truthFailReasons: Object.fromEntries(truthFailReasons),
};
mkdirSync(dirname(OUT_JSON), { recursive: true });
writeFileSync(OUT_JSON, `${JSON.stringify(summary, null, 2)}\n`);
console.log(`report: ${OUT_MD}`);
for (const [b, st] of [...statOf.entries()].sort((a, c) => a[0].localeCompare(c[0]))) {
  console.log(b, JSON.stringify(st.verdicts), `conv=${st.converted}/${st.total} ran=${st.ran}/${st.total} gate=${JSON.stringify(st.gate)}`);
}
console.log('total', JSON.stringify(totalAll.verdicts), `conv=${totalAll.converted}/${totalAll.total} ran=${totalAll.ran}/${totalAll.total}`);