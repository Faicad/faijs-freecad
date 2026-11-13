/**
 * P2-F1 probe — run `analyzePartFeatureBrp` over corpus Part::Feature shapes
 * and report the tier distribution + first samples per tier.
 * Usage: npx tsx scripts/p2f1-partfeature-tier-census.ts [--limit N]
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { unzipSync, strFromU8 } from 'fflate';
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';
import { analyzePartFeatureBrp, type PartFeatureRebuild } from '../src/rebuild/brep-analytic.js';

const CORPUS = 'C:/my/F-cad/FreeCAD-library';
const limit = Number(process.argv[process.argv.indexOf('--limit') + 1] ?? 40) || 40;

function* walk(dir: string): Generator<string> {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (e.name.endsWith('.FCStd')) yield p;
  }
}

const kernel = (await initOcctWasm()) as never as Parameters<typeof analyzePartFeatureBrp>[0];
const tiers = new Map<string, number>();
const samples = new Map<string, string[]>();
let scanned = 0;
let shapes = 0;

for (const path of walk(CORPUS)) {
  if (shapes >= limit) break;
  scanned++;
  let zip: Record<string, Uint8Array>;
  try {
    zip = unzipSync(new Uint8Array(readFileSync(path)));
  } catch { continue; }
  const doc = zip['Document.xml'] ? strFromU8(zip['Document.xml']) : '';
  if (!/"Part::Feature"/.test(doc)) continue;
  const data = zip['ObjectData.xml'] ? strFromU8(zip['ObjectData.xml']) : doc;
  const objRe = /type="Part::Feature"\s+name="([^"]+)"/g;
  let m: RegExpExecArray | null;
  while ((m = objRe.exec(doc)) !== null) {
    if (shapes >= limit) break;
    const name = m[1]!;
    const propRe = new RegExp(`name="${name}"[\\s\\S]{0,6000}?name="Shape"[\\s\\S]{0,600}?file="([^"]+\\.brp)"`, 'g');
    const pm = propRe.exec(data) ?? propRe.exec(doc);
    if (!pm) continue;
    const text = zip[pm[1]!] ? strFromU8(zip[pm[1]!]) : '';
    if (!text) continue;
    shapes++;
    let verdict: PartFeatureRebuild;
    try {
      verdict = analyzePartFeatureBrp(kernel, text);
    } catch (e) {
      verdict = { tier: 'gap', reason: `THREW:${(e as Error).message}` };
    }
    const key = verdict.tier === 'prism' ? 'prism' : `gap:${verdict.reason}`;
    tiers.set(key, (tiers.get(key) ?? 0) + 1);
    const list = samples.get(key) ?? [];
    if (list.length < 10) list.push(`${path.replace(CORPUS + '/', '')} :: ${name}`);
    samples.set(key, list);
  }
}

console.log(`scanned=${scanned} shapes=${shapes} (limit ${limit})`);
for (const [k, v] of [...tiers].sort((a, b) => b[1] - a[1])) {
  console.log(`${k}: ${v}`);
  for (const s of samples.get(k) ?? []) console.log(`   ${s}`);
}
