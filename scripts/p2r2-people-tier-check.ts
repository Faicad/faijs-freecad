/**
 * P2-R2 acceptance — run the REAL tier walk (`analyzePartFeatureBrp`) over
 * the People symbols corpus (the plan's Tier A target: 11 `face:plane` + 2
 * `compound[f1]:plane` no-solid shapes must now ship as `tier:'face'`).
 *
 * Usage: npx tsx scripts/p2r2-people-tier-check.ts
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { unzipSync, strFromU8 } from 'fflate';
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';
import { isOk } from '@faicad/faijs/api/result';
import { parseDocumentXml } from '../src/document.js';
import { analyzePartFeatureBrp, type AnalyticKernel } from '../src/rebuild/brep-analytic.js';

const CORPUS = 'C:/my/F-cad/FreeCAD-library/Architectural Parts/Symbols/People symbols';

function* walk(dir: string): Generator<string> {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (e.name.endsWith('.FCStd')) yield p;
  }
}

const kernel = (await initOcctWasm()) as unknown as AnalyticKernel;
const counts = new Map<string, number>();
let files = 0;
for (const path of walk(CORPUS)) {
  files++;
  const zip = unzipSync(new Uint8Array(readFileSync(path)));
  const parsed = await parseDocumentXml(strFromU8(zip['Document.xml']!));
  if (!isOk(parsed)) continue;
  for (const obj of parsed.value.objects) {
    if (obj.type !== 'Part::Feature') continue;
    const shapeFile = obj.properties.get('Shape')?.children[0]?.attributes['file'];
    if (!shapeFile || !/\.brp$/.test(shapeFile)) continue;
    const text = zip[shapeFile] ? strFromU8(zip[shapeFile]) : '';
    if (!text) continue;
    const v = analyzePartFeatureBrp(kernel, text);
    const key = v.tier === 'gap' ? `gap ${v.reason}` : v.tier;
    counts.set(key, (counts.get(key) ?? 0) + 1);
    const rel = path.replace(CORPUS + '/', '').replace(CORPUS + '\\', '');
    console.log(`${rel} :: ${obj.name} -> ${key}`);
  }
}
console.log(`\nfiles=${files}`);
for (const [k, n] of [...counts].sort((a, b) => b[1] - a[1])) console.log(`${n}\t${k}`);
