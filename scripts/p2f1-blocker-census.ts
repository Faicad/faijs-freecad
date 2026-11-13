// P2-F1 probe: classify the import_brep-emitting objects of the 20 prism files
// by document type and (for Part::Feature) by the analyzer tier from the exact
// census — decides which tier unblocks the most files.
import { readFileSync } from 'node:fs';
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';
import { unzipSync, strFromU8 } from 'fflate';
import { isOk } from '@faicad/faijs/api/result';
import { parseDocumentXml } from '../src/document.js';
import { analyzePartFeatureBrp } from '../src/rebuild/brep-analytic.js';
import { memberText } from '../src/unpack.js';

const CORPUS = 'C:/my/F-cad/FreeCAD-library';
const emitters: { file: string; obj: string }[] = JSON.parse(
  readFileSync('C:/Users/zhang/AppData/Local/Temp/deveco/p2f1-importbrep-emitters.json', 'utf8'),
);
const kernel = (await initOcctWasm()) as never;

// group emitters by file
const byFile = new Map<string, string[]>();
for (const e of emitters) {
  const list = byFile.get(e.file) ?? [];
  list.push(e.obj);
  byFile.set(e.file, list);
}

const typeCount = new Map<string, number>();
const tierCount = new Map<string, number>();
const fileBlockers = new Map<string, string[]>(); // file -> blocker descriptions

for (const [file, objs] of byFile) {
  const zip = unzipSync(new Uint8Array(readFileSync(`${CORPUS}/${file}`)));
  const parsed = await parseDocumentXml(strFromU8(zip['Document.xml']!));
  if (!isOk(parsed)) continue;
  const doc = parsed.value;
  const blockers: string[] = [];
  for (const name of objs) {
    const o = doc.objects.find((x) => x.name === name);
    if (!o) { blockers.push(`${name}:NOT-IN-DOC`); continue; }
    const tKey = `${o.type}`;
    typeCount.set(tKey, (typeCount.get(tKey) ?? 0) + 1);
    if (o.type !== 'Part::Feature') { blockers.push(`${name}:${o.type}`); continue; }
    const shapeFile = o.properties.get('Shape')?.children[0]?.attributes['file'];
    const text = shapeFile ? memberText({ members: new Map(Object.entries(zip).map(([k, v]) => [k, v as Uint8Array])) }, shapeFile) ?? '' : '';
    if (!text) { blockers.push(`${name}:NO-BRP`); continue; }
    const v = analyzePartFeatureBrp(kernel, text);
    const key = v.tier === 'prism' ? 'prism' : v.reason;
    tierCount.set(key, (tierCount.get(key) ?? 0) + 1);
    blockers.push(`${name}:${key}`);
  }
  fileBlockers.set(file, blockers);
}

console.log('=== emitter TYPES ===');
for (const [k, v] of [...typeCount].sort((a, b) => b[1] - a[1])) console.log(`${v}  ${k}`);
console.log('=== Part::Feature emitter TIERS ===');
for (const [k, v] of [...tierCount].sort((a, b) => b[1] - a[1])) console.log(`${v}  ${k}`);
console.log('=== per-file blockers ===');
for (const [f, b] of fileBlockers) console.log(`${f}\n   ${b.join(', ')}`);
