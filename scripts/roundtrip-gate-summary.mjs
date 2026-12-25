#!/usr/bin/env node
/**
 * 对拍门禁分片汇总：把 scripts/roundtrip-gate.mjs 各分片的 --report JSON 合并成
 * **一份**总结果（CI 矩阵分片后由本脚本一次性给出失败清单）。
 *
 * 用法：
 *   node scripts/roundtrip-gate-summary.mjs [--expect=N] <report.json> [...]
 *
 * `--expect=N`：期望恰好有 N 个分片（shard 1..N）的报告；缺片即判失败，
 * 避免「某片 job 早退、报告没上传」被当成通过。
 *
 * 退出码：全部分片 fail=0 且报告齐全 ⇒ 0；否则 1（缺报告/JSON 损坏也计失败，
 * 以免「静默少跑一片」被当成通过）。
 */
import { readFileSync } from 'node:fs';

const argv = process.argv.slice(2);
let expect = 0;
const paths = [];
for (const a of argv) {
  const m = /^--expect=(\d+)$/.exec(a);
  if (m) expect = Number(m[1]);
  else if (a) paths.push(a);
}
if (paths.length === 0) {
  console.error('usage: roundtrip-gate-summary.mjs [--expect=N] <report.json> [...]');
  process.exit(2);
}

let total = 0;
let pass = 0;
let fail = 0;
let skip = 0;
let xfail = 0;
const failures = [];
const skipped = [];
const xfailed = [];
const problems = [];
const shardsSeen = new Set();

for (const p of paths) {
  let json;
  try {
    json = JSON.parse(readFileSync(p, 'utf8'));
  } catch (e) {
    problems.push(`${p}: cannot read/parse report (${e instanceof Error ? e.message : String(e)})`);
    fail += 1;
    continue;
  }
  const tag = json.shard ?? '(single)';
  const idxOf = /^(\d+)\//.exec(String(tag));
  shardsSeen.add(idxOf ? idxOf[1] : String(tag));
  total += json.total ?? 0;
  pass += json.pass ?? 0;
  fail += json.fail ?? 0;
  skip += json.skip ?? 0;
  xfail += json.xfail ?? 0;
  for (const f of json.failed ?? []) {
    failures.push({ shard: tag, rel: f.rel, stage: f.stage, problems: (f.problems ?? []).slice(0, 3) });
  }
  for (const s of json.skipped ?? []) {
    skipped.push({ shard: tag, rel: s.rel, stage: s.stage, reason: s.reason });
  }
  for (const s of json.xfailed ?? []) {
    xfailed.push({ shard: tag, rel: s.rel, stage: s.stage, reason: s.reason });
  }
  console.log(`[shard ${tag}] total=${json.total} pass=${json.pass} fail=${json.fail} skip=${json.skip ?? 0} xfail=${json.xfail ?? 0}`);
}

if (expect > 0) {
  for (let i = 1; i <= expect; i++) {
    if (!shardsSeen.has(String(i))) problems.push(`missing shard ${i}/${expect} report`);
  }
}

console.log(`TOTAL samples=${total} pass=${pass} fail=${fail} skip=${skip} xfail=${xfail}`);

if (xfailed.length > 0) {
  console.log('XFAILED (known upstream failures — must flip to pass after the fix ships; stale entries fail CI as xpass):');
  for (const s of xfailed) console.log(`  - [shard ${s.shard}] ${s.rel} (${s.stage}): ${s.reason}`);
}

if (skipped.length > 0) {
  console.log('SKIPPED (declarative gaps — unsupported semantics, not regressions):');
  for (const s of skipped) console.log(`  - [shard ${s.shard}] ${s.rel} (${s.stage}): ${s.reason}`);
}

if (problems.length > 0) {
  console.log('REPORT PROBLEMS:');
  for (const m of problems) console.log(`  - ${m}`);
}
if (failures.length > 0) {
  console.log('FAILURES:');
  for (const f of failures) {
    console.log(`  - [shard ${f.shard}] ${f.rel} (${f.stage})`);
    for (const m of f.problems) console.log(`      ${m}`);
  }
}

process.exit(fail === 0 && problems.length === 0 ? 0 : 1);
