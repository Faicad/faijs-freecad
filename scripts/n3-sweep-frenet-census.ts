/**
 * N-3 步骤 1b：对 94 个含 Part::Sweep 的产品补扫 `Frenet` / `Solid` /
 * Transition 联合分布（首轮普查只记了 Transition）。
 *
 * 为什么需要 Frenet：曲线脊柱探针已实锤基础 `cad.sweep`（零选项）硬编码
 * `sweepPipeShell(w, sp, false, false)`（frenet=false，sweepFns.js:234），
 * 与 `orientation:'fixed'` 逐字节同构；而 FreeCAD 语义 Frenet=true 时
 * 截面按曲率/切向重定向（wiki 原文）。故发射分流必须按 Frenet 分布决定：
 *   Frenet=true ⇒ cad.sweepAdvanced(..., { frenet: true })
 *   Frenet=false ⇒ 零选项基础 cad.sweep（内核缺省即 FreeCAD 语义）
 *
 * 用法：node node_modules/tsx/dist/cli.mjs scripts/n3-sweep-frenet-census.ts
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { unpackFcstd, memberText } from '../src/unpack.js';
import { parseDocumentXml } from '../src/document.js';
import { corpusRoot } from '../src/corpus-root.js';

const LIB = corpusRoot();

const rels = readFileSync('out/n3-sweep-rels.txt', 'utf8').split('\n').filter(Boolean);
interface Row {
  rel: string;
  feature: string;
  frenet: string;
  solid: string;
  transition: string;
  profile: string;
  spine: string;
}
const rows: Row[] = [];
let scanned = 0;
let idx = 0;
for (const rel of rels) {
  idx++;
  if (idx % 10 === 0) console.log(`  ... ${idx}/${rels.length}`);
  let raw: Buffer;
  try {
    raw = readFileSync(join(LIB, rel));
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
    const get = (n: string) => obj.properties.get(n)?.children[0]?.attributes['value'];
    rows.push({
      rel,
      feature: obj.name,
      frenet: get('Frenet') ?? '<absent>',
      solid: get('Solid') ?? '<absent>',
      transition: get('Transition') ?? '<absent>',
      profile: get('Profile') ?? '',
      spine: get('Spine') ?? '',
    });
  }
}
const dist = (key: 'frenet' | 'solid' | 'transition') => {
  const t: Record<string, number> = {};
  for (const r of rows) t[r[key]] = (t[r[key]] ?? 0) + 1;
  return t;
};
const joint: Record<string, number> = {};
for (const r of rows) {
  const k = `frenet=${r.frenet} transition=${r.transition} solid=${r.solid}`;
  joint[k] = (joint[k] ?? 0) + 1;
}
console.log(`scanned=${scanned} sweepFeatures=${rows.length}`);
console.log('Frenet distribution:', dist('frenet'));
console.log('Solid distribution:', dist('solid'));
console.log('Transition distribution:', dist('transition'));
console.log('joint (frenet x transition x solid):');
for (const [k, v] of Object.entries(joint).sort((a, b) => b[1] - a[1])) console.log(`  ${v.toString().padStart(4)}  ${k}`);
writeFileSync('out/n3-sweep-frenet-census.json', JSON.stringify(rows, null, 1));
