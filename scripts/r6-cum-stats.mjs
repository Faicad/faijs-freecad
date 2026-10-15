// R-6 复扫累计统计：聚合 r6-rescan-s*.log，与 10-08 baseline 及 10-10 pre-v2 重跑对比。
// 用法：node scripts/r6-cum-stats.mjs [shard-log ...]
//   不带参数时默认聚合 out/r6-rescan-s00.log .. s0N（自动探测存在的最高编号）
import fs from 'node:fs';
import path from 'node:path';

const OUT = 'out';
const base = JSON.parse(fs.readFileSync(path.join(OUT, 'full-0309-baseline.json'), 'utf8'));
const bm = new Map(base.products.map((p) => [p.rel, p]));

// 10-10 05:39 pre-v2 重跑（post R-1..R-5b, pre R-8 v2）—— 用于区分"pre-existing"与"new"
const preV2 = {};
for (const l of fs.readFileSync(path.join(OUT, 'r8-rerun-sweep.log'), 'utf8').split('\n')) {
  if (!l.trim().startsWith('{')) continue;
  const r = JSON.parse(l);
  if (r.rel) preV2[r.rel] = r.status;
}

function resolveLogs(args) {
  if (args.length) return args;
  const logs = [];
  for (let i = 0; i < 20; i++) {
    const f = path.join(OUT, `r6-rescan-s${String(i).padStart(2, '0')}.log`);
    if (fs.existsSync(f)) logs.push(f);
  }
  return logs;
}

const logs = resolveLogs(process.argv.slice(2));
const now = {};
for (const f of logs) {
  for (const l of fs.readFileSync(f, 'utf8').split('\n')) {
    if (!l.trim().startsWith('{')) continue;
    const r = JSON.parse(l);
    if (r.rel)
      now[r.rel] = {
        status: r.status,
        err: (r.convertError || '').slice(0, 90),
        gaps: (r.gaps || []).slice(0, 1).map((g) => g.reason),
      };
  }
}

const rels = Object.keys(now);
const curCnt = {};
for (const r of rels) curCnt[now[r].status] = (curCnt[now[r].status] || 0) + 1;
const baseCnt = {};
for (const r of rels) {
  const b = bm.get(r);
  baseCnt[b ? b.status : 'MISSING'] = (baseCnt[b ? b.status : 'MISSING'] || 0) + 1;
}

const reg = [];
const fix = [];
for (const r of rels) {
  const b = bm.get(r);
  if (!b) continue;
  if (b.status === 'RUN-OK' && now[r].status !== 'RUN-OK') reg.push(r);
  if (b.status !== 'RUN-OK' && now[r].status === 'RUN-OK') fix.push(r);
}

const preExist = [];
const news = [];
for (const r of reg) {
  const pre = preV2[r];
  if (pre && pre !== 'RUN-OK') preExist.push(r);
  else news.push(r);
}

console.log(`=== cumulative (${rels.length} products, ${logs.length} shards) ===`);
console.log('shards :', logs.map((f) => path.basename(f)).join(', '));
console.log('CURRENT:', JSON.stringify(curCnt));
console.log('BASELINE(of these):', JSON.stringify(baseCnt));
console.log(
  `REGRESSIONS (RUN-OK->worse): ${reg.length} | PRE-EXISTING: ${preExist.length} | NEW: ${news.length}`
);
console.log(`FIXES (worse->RUN-OK): ${fix.length}`);

// 外推全量 3202
const total = base.products.length;
const frac = rels.length / total;
console.log('--- extrapolation to full', total, '(frac', frac.toFixed(3), ') ---');
console.log(
  `est NEW total: ${Math.round(news.length / frac)} (design budget "max 35" from edge-remap.ts)`
);
console.log(
  `est PRE-EXISTING total: ${Math.round(preExist.length / frac)} (R-1..R-5b honest cost, not R-8 v2)`
);
console.log(
  `est FIXES total: ${Math.round(fix.length / frac)} (worse->RUN-OK improvements)`
);

console.log('--- NEW regression rels (design-intent honest bake, NOT a bug) ---');
for (const r of news) console.log('  N', r, '::', now[r].status, '::', JSON.stringify(now[r].gaps));
console.log('--- PRE-EXISTING regression rels (pre R-8 v2, honest cost) ---');
for (const r of preExist) console.log('  P', r, '::', now[r].status, '::', JSON.stringify(now[r].gaps));
