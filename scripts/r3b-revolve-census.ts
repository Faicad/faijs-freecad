/**
 * R-3b 画像：`PartDesign::Revolution` / `PartDesign::Groove` 是否潜伏与螺栓族
 * 相同的「`cad.profile` 丢草图坐标系」缺陷。
 *
 * R-2 的根因是：轮廓草图若 Placement 非恒等，而 `cad.profile` 没有 `plane`
 * 参数、M8.3 只给特征结果落 `cad.place` ⇒ 轮廓被钉在全局 z=0 平面 ⇒ 绕垂直
 * 于该平面的轴回转 = 退化（`CONSTRUCTION_FAILED`）。螺栓族全族 411 条因此失败。
 *
 * R-3 的修法被 `!isIdentityPlacement(pl)` 守卫，所以对**恒等 Placement 的草图
 * 零影响**。本脚本因此只统计「非恒等」那一侧，它同时就是本次改动的回归面：
 *   - 若它只有个位数且都已在 RUN-FAIL ⇒ 可安全改；
 *   - 若它包含大量 RUN-OK ⇒ 不可凭对称性直接改（R-3b 退回）。
 *
 * 用法：
 *   node node_modules/tsx/dist/cli.mjs scripts/r3b-revolve-census.ts [--limit N]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { unpackFcstd, memberText } from '../src/unpack.js';
import { parseDocumentXml } from '../src/document.js';
import { placementOf, isIdentityPlacement } from '../src/placement.js';
import type { FcstdObject } from '../src/document.js';
import { corpusRoot } from '../src/corpus-root.js';

const LIB = corpusRoot();
const MANIFEST = 'D:/Faicad/fcstd-port/state/manifest.jsonl';
const getNum = (k: string) => {
  const i = process.argv.indexOf(`--${k}`);
  return i >= 0 ? Number(process.argv[i + 1]) : 0;
};
const LIMIT = getNum('limit');
const SKIP = getNum('skip');
const TAG = process.argv.includes('--tag') ? process.argv[process.argv.indexOf('--tag') + 1] : '';

/** 与 feature-translate.ts:612 的 `profileLink` 同口径（含旧档 `Sketch` 拼写）。 */
function profileLink(obj: FcstdObject): string | undefined {
  return obj.properties.get('Profile')?.children[0]?.attributes['value']
    ?? obj.properties.get('Sketch')?.children[0]?.attributes['value'];
}

const rels: string[] = [];
for (const line of readFileSync(MANIFEST, 'utf8').split('\n')) {
  const t = line.trim();
  if (!t) continue;
  const r = JSON.parse(t) as { rel?: string };
  if (r.rel) rels.push(r.rel.replace(/\\/g, '/'));
}
const picked = (SKIP > 0 ? rels.slice(SKIP) : rels).slice(0, LIMIT > 0 ? LIMIT : undefined);

interface Row {
  rel: string;
  feature: string;
  type: string;
  profile: string;
  profileType?: string;
  placement: string;
}
const nonIdentity: Row[] = [];
let scanned = 0, withProfile = 0, identity = 0, noProfile = 0, sketchMissing = 0;

let idx = 0;
for (const rel of picked) {
  idx++;
  if (idx % 200 === 0) console.log(`  ... ${idx}/${picked.length}`);
  const abs = join(LIB, rel);
  let raw: Buffer;
  try {
    raw = readFileSync(abs);
  } catch {
    continue;
  }
  // GOTCHA: 单个文件必须 try/catch 到底——语料里有坏 zip / 畸形 XML，一次未捕获
  // 抛出会让整份画像（3202 个文件）在最后一刻归零。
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
    if (obj.type !== 'PartDesign::Revolution' && obj.type !== 'PartDesign::Groove') continue;
    const profile = profileLink(obj);
    if (!profile) { noProfile++; continue; }
    withProfile++;
    const src = doc.objects.find((o) => o.name === profile);
    if (!src) { sketchMissing++; continue; }
    if (src.type !== 'Sketcher::SketchObject') continue; // 非草图轮廓：自有发射语句已落 place
    const pl = placementOf(src);
    const tag = `q=[${pl.q.map((n) => n.toFixed(4))}] p=[${pl.p.map((n) => n.toFixed(4))}]`;
    if (isIdentityPlacement(pl)) { identity++; continue; }
    nonIdentity.push({ rel, feature: obj.name, type: obj.type, profile, profileType: src.type, placement: tag });
  }
}

console.log(`scanned=${scanned} revolveFeaturesWithProfile=${withProfile} identityProfile=${identity} nonIdentity=${nonIdentity.length} noProfile=${noProfile} profileMissing=${sketchMissing}`);
console.log('\n=== 非恒等轮廓 Placement（本次改动的回归面）===');
for (const r of nonIdentity) {
  console.log(`  ${r.type.padEnd(24)} ${r.feature.padEnd(14)} <- ${r.profile.padEnd(12)} ${r.placement}  |  ${r.rel}`);
}
const tag = TAG ? `-${TAG}` : '';
writeFileSync(`out/r3b-nonidentity${tag}.json`, JSON.stringify(nonIdentity, null, 2));
writeFileSync(
  `D:/Faicad/fcstd-port/out/r3b-nonidentity${tag}.txt`,
  [...new Set(nonIdentity.map((r) => r.rel))].join('\n') + '\n',
);
console.log(`\nwrote out/r3b-nonidentity${tag}.json and D:/Faicad/fcstd-port/out/r3b-nonidentity${tag}.txt`);
