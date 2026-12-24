// 修复 full-0309-baseline.json 中 346 个编码损坏（UTF-8→GBK 往返）的产品 rel/stem。
// 损坏特征：rel 含 CJK 乱码、stem 的 basename 分数字符被替换为 '_'；但 hash 前缀完好。
// 修复方法：按 hash 前缀对齐 ../fcstd-port/state/manifest.jsonl 的干净 rel/product。
// 用法：node scripts/r6-repair-baseline.mjs
import fs from 'node:fs';
import path from 'node:path';

const OUT = 'out';
const BASE = path.join(OUT, 'full-0309-baseline.json');
const MANIFEST = 'D:/Faicad/fcstd-port/state/manifest.jsonl';
const CJK = /[一-鿿]/;

const base = JSON.parse(fs.readFileSync(BASE, 'utf8'));
const man = fs
  .readFileSync(MANIFEST, 'utf8')
  .split('\n')
  .filter(Boolean)
  .map((l) => JSON.parse(l));

// manifest 按 hash 前缀索引：product 去掉 .fai 后形如 <hash>-<base>
const manByHash = new Map();
for (const m of man) {
  if (!m.product) continue;
  const stem = m.product.replace(/\.fai$/, '').replace(/\.fai\.zip$/, '');
  const hash = stem.split('-')[0];
  manByHash.set(hash, m);
}

let repaired = 0;
let orphan = 0;
const orphans = [];
for (const p of base.products) {
  if (!CJK.test(p.rel)) continue; // 仅修复损坏条目
  const hash = (p.stem || '').split('-')[0];
  const m = manByHash.get(hash);
  if (!m) {
    orphan++;
    if (orphans.length < 10) orphans.push(p.rel);
    continue;
  }
  p.rel = m.rel;
  p.stem = m.product.replace(/\.fai$/, '').replace(/\.fai\.zip$/, '');
  repaired++;
}

// 备份原文件后写回
fs.copyFileSync(BASE, BASE + '.bak');
fs.writeFileSync(BASE, JSON.stringify(base, null, 2));

console.log('repaired:', repaired, '| orphan (no manifest hash match):', orphan);
if (orphan) console.log('orphans:', JSON.stringify(orphans));

// 校验修复后是否仍有 CJK 残留
const stillBad = base.products.filter((p) => CJK.test(p.rel)).length;
console.log('residual corrupted rels after repair:', stillBad);
