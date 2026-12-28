/**
 * N4 分层抽样分析（纯静态，不重跑）：从现有 P0-3 账本定位 NEAR 146 的漂移层级。
 * 读 `out/p0-3/parity.jsonl` + `out/p0-3/cand/rows.jsonl`，输出：
 *   - NEAR 数量、worst 分布、root channel/bbox_source/measurementAnomaly 分布；
 *   - 按 worst 最小（误差最轻）与代表性分层各抽 5 件，列 root delta（volume/area/size/center）
 *     与 gateSummary（是否 certified 参数根）。
 *
 * 用法：node node_modules/tsx/dist/cli.mjs scripts/n4-near-sample.ts \
 *   [--parity out/p0-3/parity.jsonl] [--rows out/p0-3/cand/rows.jsonl] [--out out/p0-3/n4-near-sample.json]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
interface RootRow {
  name: string; verdict?: string; worst?: number; channel?: string;
  bbox_source?: string; delta?: Record<string, unknown>; measurementAnomaly?: unknown[];
}
interface ParityRow {
  rel: string; verdict?: string; worst?: number; channel?: string; roots?: RootRow[];
}
interface MapRow { rel: string; gateSummary?: Record<string, number>; ledger?: Record<string, number> }

const parity = readFileSync(resolve(arg('--parity') ?? 'out/p0-3/parity.jsonl'), 'utf8')
  .split('\n').filter(Boolean).map((l) => JSON.parse(l) as ParityRow);
const rows = new Map(
  readFileSync(resolve(arg('--rows') ?? 'out/p0-3/cand/rows.jsonl'), 'utf8')
    .split('\n').filter(Boolean).map((l) => JSON.parse(l) as MapRow).map((r) => [r.rel, r]),
);
const near = parity.filter((p) => p.verdict === 'NEAR');
const rootChannels = new Map<string, number>();
const bboxSources = new Map<string, number>();
const anomalyKinds = new Map<string, number>();
for (const p of near) {
  for (const r of p.roots ?? []) {
    const ck = `${r.channel ?? '?'}:${r.verdict ?? '?'}`;
    rootChannels.set(ck, (rootChannels.get(ck) ?? 0) + 1);
    const bk = `${r.bbox_source ?? '?'}:${r.verdict ?? '?'}`;
    bboxSources.set(bk, (bboxSources.get(bk) ?? 0) + 1);
    for (const a of r.measurementAnomaly ?? []) {
      const k = String((a as { kind?: unknown })?.kind ?? '?');
      anomalyKinds.set(k, (anomalyKinds.get(k) ?? 0) + 1);
    }
  }
}
const sorted = [...near].sort((a, b) => (a.worst ?? 0) - (b.worst ?? 0));
const sample = [...sorted.slice(0, 5), ...sorted.slice(Math.floor(sorted.length / 2), Math.floor(sorted.length / 2) + 5)]
  .map((p) => ({
    rel: p.rel, worst: p.worst, gateSummary: rows.get(p.rel)?.gateSummary ?? null,
    roots: (p.roots ?? []).map((r) => ({
      name: r.name, verdict: r.verdict, channel: r.channel, worst: r.worst,
      bbox_source: r.bbox_source, delta: r.delta, measurementAnomaly: r.measurementAnomaly,
    })),
  }));
const out = {
  generatedAt: new Date().toISOString(),
  nearCount: near.length,
  rootVerdictChannels: Object.fromEntries(rootChannels),
  bboxSources: Object.fromEntries(bboxSources),
  anomalyKinds: Object.fromEntries(anomalyKinds),
  sample,
};
const outPath = resolve(arg('--out') ?? 'out/p0-3/n4-near-sample.json');
writeFileSync(outPath, JSON.stringify(out, null, 2), 'utf8');
console.log(JSON.stringify({
  nearCount: out.nearCount,
  rootVerdictChannels: out.rootVerdictChannels,
  bboxSources: out.bboxSources,
  anomalyKinds: out.anomalyKinds,
  sampleRels: sample.map((s) => `${s.rel} (${s.worst.toExponential(2)})`),
}, null, 2));
console.log('written:', outPath);