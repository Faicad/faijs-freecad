/**
 * N-3 步骤 1 画像：语料中 `Part::Sweep` 的 Mode/Transition 原始值分布。
 *
 * 背景（计划 §3 / 审计 §2.5）：0.33.2 `cad.sweep(profile, spine)` 选项集为空，
 * `frenet`/`transitionMode` 被 op 层静默忽略；完整控制面在 `cad.sweepAdvanced`
 * （仅 occt）。发射分流前必须先测准语料的真实分布——尤其是 FreeCAD
 * Transition 枚举的**原始存储值**（整数索引还是标签串），因为现有
 * `normalizeSweepTransition` 的映射（'0'→right / '1'→transformed / '2'→round）
 * 与 FreeCAD 源码枚举（Transformed=0 / RightCorner=1 / RoundCorner=2）疑似
 * 错位，直接决定 transformed/round 两桶的真实身份。
 *
 * 同时输出：
 *   - 92 个 sweep-transition-unsupported 产品的 transition 标签分布；
 *   - Mode 分布（Frenet / Binormal / Auxiliary——Binormal 若出现，
 *     零选项基础 sweep 会静默丢朝向，须按铁律处置）；
 *   - 与 baseline 状态交叉（RUN-OK 的 sweep 产品 = 回归观察组）。
 *
 * 用法：
 *   node node_modules/tsx/dist/cli.mjs scripts/n3-sweep-census.ts [--limit N]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { unpackFcstd, memberText } from '../src/unpack.js';
import { parseDocumentXml } from '../src/document.js';
import { corpusRoot } from '../src/corpus-root.js';

const LIB = corpusRoot();
const MANIFEST = 'D:/Faicad/fcstd-port/state/manifest.jsonl';
const getNum = (k: string) => {
  const i = process.argv.indexOf(`--${k}`);
  return i >= 0 ? Number(process.argv[i + 1]) : 0;
};
const LIMIT = getNum('limit');

const rels: string[] = [];
for (const line of readFileSync(MANIFEST, 'utf8').split('\n')) {
  const t = line.trim();
  if (!t) continue;
  const r = JSON.parse(t) as { rel?: string };
  if (r.rel) rels.push(r.rel.replace(/\\/g, '/'));
}
const picked = LIMIT > 0 ? rels.slice(0, LIMIT) : rels;

interface Row {
  rel: string;
  feature: string;
  mode: string;
  transition: string;
  binormal?: string;
  auxiliary?: string;
  profile: string;
  spine: string;
}
const rows: Row[] = [];
let scanned = 0;

let idx = 0;
for (const rel of picked) {
  idx++;
  if (idx % 400 === 0) console.log(`  ... ${idx}/${picked.length}`);
  const abs = join(LIB, rel);
  let raw: Buffer;
  try {
    raw = readFileSync(abs);
  } catch {
    continue;
  }
  let doc;
  try {
    const unpacked = unpackFcstd(raw);
    if (!unpacked.ok) continue;
    const parsed = await parseDocumentXml(memberText(unpacked.value, 'Document.xml') ?? '');
    if (!parsed.ok) continue;
    doc = parsed.value;
  } catch {
    continue;
  }
  scanned++;
  for (const obj of doc.objects) {
    if (obj.type !== 'Part::Sweep') continue;
    rows.push({
      rel,
      feature: obj.name,
      mode: obj.properties.get('Mode')?.children[0]?.attributes['value'] ?? '<absent>',
      transition: obj.properties.get('Transition')?.children[0]?.attributes['value'] ?? '<absent>',
      binormal: obj.properties.get('Binormal')?.children[0]?.attributes['value'],
      auxiliary: obj.properties.get('Auxiliary')?.children[0]?.attributes['value'],
      profile: obj.properties.get('Profile')?.children[0]?.attributes['value'] ?? '',
      spine: obj.properties.get('Spine')?.children[0]?.attributes['value'] ?? '',
    });
  }
}

const dist = (key: 'mode' | 'transition') => {
  const t: Record<string, number> = {};
  for (const r of rows) t[r[key]] = (t[r[key]] ?? 0) + 1;
  return t;
};
console.log(`scanned=${scanned} sweepFeatures=${rows.length} productsWithSweep=${new Set(rows.map((r) => r.rel)).size}`);
console.log('Mode distribution:', dist('mode'));
console.log('Transition distribution:', dist('transition'));

writeFileSync('out/n3-sweep-census.json', JSON.stringify(rows, null, 1));

// 与 baseline 交叉 + 92 产品清单对齐
const base = JSON.parse(readFileSync('out/full-0309-baseline.json', 'utf8'));
const m = new Map(base.products.map((p: { rel: string }) => [p.rel, p.status] as const));
const byRel = new Map<string, Row[]>();
for (const r of rows) {
  if (!byRel.has(r.rel)) byRel.set(r.rel, []);
  byRel.get(r.rel)!.push(r);
}
const statusDist: Record<string, number> = {};
for (const rel of byRel.keys()) {
  const s = m.get(rel) ?? 'NOT-IN-BASELINE';
  statusDist[s] = (statusDist[s] ?? 0) + 1;
}
console.log('products-with-sweep by baseline status:', statusDist);
writeFileSync('out/n3-sweep-rels.txt', [...byRel.keys()].join('\n') + '\n');
console.log(`wrote out/n3-sweep-census.json + out/n3-sweep-rels.txt (${byRel.size} products)`);
