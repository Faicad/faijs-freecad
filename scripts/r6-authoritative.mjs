#!/usr/bin/env node
/**
 * R-6 权威终版统计（修复 baseline 编码损坏后）。
 *
 * 数据来源：
 *   - 9 个 shard 的 .json 报告（rel 干净，无 status 字段）
 *   - 9 个 shard 的 .log 控制台输出（status/convertError/gaps 干净，rel 仅 ASCII 干净、unicode 分数名乱码）
 *   - out/r6-rescan-missing.json / .log（346 个编码损坏产品用干净 rel 重扫，全 RUN-OK）
 * 桥接：按 stem 合并 .json(rel) + .log(status/reason)；仅保留 rel 命中 baseline 的记录，
 * 从而丢弃 s00-s08 中 346 个乱码 rel 项（已被 missing 干净重扫覆盖）。
 *
 * 产出：门禁（0 个 RUN-OK→worse 即 PASS）+ 累计分布 + new/pre-existing 分类（对照 10-10 pre-v2 重跑）。
 */
import fs from 'node:fs';
import path from 'node:path';

const OUT = 'out';
const baseline = JSON.parse(fs.readFileSync(path.join(OUT, 'full-0309-baseline.json'), 'utf8'));
const bm = new Map(baseline.products.map((p) => [p.rel, p]));

const shards = [];
for (let i = 0; i <= 8; i++) shards.push(`r6-rescan-s${String(i).padStart(2, '0')}`);
shards.push('r6-rescan-missing');

// pre-v2（10-10 pre R-8 v2 重跑）按 rel 反查 status
const preV2 = {};
for (const l of fs.readFileSync(path.join(OUT, 'r8-rerun-sweep.log'), 'utf8').split('\n')) {
  if (!l.trim().startsWith('{')) continue;
  try { const r = JSON.parse(l); if (r.rel) preV2[r.rel] = r.status; } catch {}
}

function parseLog(file) {
  const m = new Map();
  for (const l of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!l.trim().startsWith('{')) continue;
    try {
      const r = JSON.parse(l);
      if (r.stem) m.set(r.stem, r);
    } catch {}
  }
  return m;
}

// curByRel: clean rel -> { stem, status, convertError, gaps, runError, checkErrors }
const curByRel = new Map();
for (const sh of shards) {
  const jsonArr = JSON.parse(fs.readFileSync(path.join(OUT, `${sh}.json`), 'utf8'));
  const logMap = parseLog(path.join(OUT, `${sh}.log`));
  for (const r of jsonArr) {
    const stem = r.stem;
    if (!stem) continue;
    const logR = logMap.get(stem) || {};
    const rel = r.rel;
    if (!bm.has(rel)) continue; // 丢弃乱码 rel（已被 missing 干净重扫覆盖）
    curByRel.set(rel, {
      rel,
      stem,
      status: logR.status || (r.converted && r.ran ? 'RUN-OK' : '(none)'),
      convertError: logR.convertError || null,
      gaps: logR.gaps || [],
      runError: logR.runError || null,
      checkErrors: r.checkErrors || [],
    });
  }
}

// 状态分布
const curCnt = {};
for (const rec of curByRel.values()) curCnt[rec.status] = (curCnt[rec.status] || 0) + 1;
const baseCnt = {};
for (const rel of curByRel.keys()) {
  const b = bm.get(rel);
  baseCnt[b ? b.status : 'MISSING'] = (baseCnt[b ? b.status : 'MISSING'] || 0) + 1;
}

const reg = []; // RUN-OK -> worse
const fix = []; // worse -> RUN-OK
for (const [rel, rec] of curByRel) {
  const b = bm.get(rel);
  if (!b) continue;
  if (b.status === 'RUN-OK' && rec.status !== 'RUN-OK') reg.push(rel);
  if (b.status !== 'RUN-OK' && rec.status === 'RUN-OK') fix.push(rel);
}

const preExist = [];
const news = [];
for (const rel of reg) {
  const pre = preV2[rel];
  if (pre && pre !== 'RUN-OK') preExist.push(rel);
  else news.push(rel);
}

// 门禁 rule 2：RUN-FAIL/CONV-FAIL 必须有原因
const noReason = [];
for (const [rel, rec] of curByRel) {
  if (rec.status === 'RUN-FAIL' || rec.status === 'CONV-FAIL') {
    let reason = null;
    if (rec.status === 'RUN-FAIL') reason = rec.runError || null;
    else {
      const g = Array.isArray(rec.gaps) ? rec.gaps : [];
      reason = g.length ? g.map((x) => x.reason || '(empty)').join(';') : (rec.convertError || null);
    }
    if (!reason) noReason.push(rel);
  }
}

console.log('=== R-6 权威终版（baseline 编码修复后）===');
console.log(`matched products (rel∈baseline): ${curByRel.size} / baseline total ${baseline.products.length}`);
console.log('CURRENT :', JSON.stringify(curCnt));
console.log('BASELINE(of matched):', JSON.stringify(baseCnt));
console.log(`REGRESSIONS (RUN-OK→worse): ${reg.length}  | PRE-EXISTING: ${preExist.length} | NEW: ${news.length}`);
console.log(`FIXES (worse→RUN-OK): ${fix.length}`);
console.log(`RUN-FAIL/CONV-FAIL 无原因: ${noReason.length}  ${noReason.length ? '(warn)' : '(all adjudicated)'}`);
const gateOk = reg.length === 0;
console.log(`GATE: ${gateOk ? 'PASS（无 RUN-OK 回归）' : 'FAIL（存在 RUN-OK 回归）'}`);
console.log('');
console.log('--- NEW 回归（edge-remap 诚实 bake 设计意图，非 bug；预算 ≤35）---');
for (const r of news) console.log('  N', r, curByRel.get(r).status, JSON.stringify((curByRel.get(r).gaps || []).map((g) => g.reason)));
console.log('--- PRE-EXISTING 回归（pre R-8 v2，R-1..R-5b 诚实代价）---');
for (const r of preExist) console.log('  P', r, curByRel.get(r).status);

// 写一份干净的结论 json 供文档引用
fs.writeFileSync(path.join(OUT, 'r6-authoritative.json'), JSON.stringify({
  matched: curByRel.size,
  total: baseline.products.length,
  current: curCnt,
  baselineOfMatched: baseCnt,
  regressions: reg.length,
  preExisting: preExist.length,
  new: news.length,
  fixes: fix.length,
  noReason: noReason.length,
  gate: gateOk ? 'PASS' : 'FAIL',
  newRels: news,
  preExistingRels: preExist,
}, null, 2));
