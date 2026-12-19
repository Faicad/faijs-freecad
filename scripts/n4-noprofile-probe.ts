/**
 * Probe (kept per repo policy): why does the G3 replay engine report
 * `no Profile link` for a Pad/Pocket?
 *
 * `singleStepShape` reads the profile via
 *   `obj.properties.get('Profile')?.children[0]?.attributes['value']`
 * If FCStd stores the link in a different shape (LinkSubList, a `valueText`
 * instead of an attribute, an indirection through `Profile` -> SubLink, or a
 * link onto a non-sketch object) the replay bakes with this reason even though
 * the profile is perfectly addressable.
 *
 * Usage: npx tsx scripts/n4-noprofile-probe.ts [rel] [objName]
 */
import { readFileSync } from 'node:fs';
import { unpackFcstd, memberText } from '../src/unpack.js';
import { parseDocumentXml } from '../src/document.js';
import { corpusPath } from '../src/corpus-root.js';
import { isOk } from '@faicad/faijs/api/result';

const rel = process.argv[2] ?? 'Computing/Storage/SD/Generic_MICRO_SD_CARD.fcstd';
const want = process.argv[3];
const raw = new Uint8Array(readFileSync(corpusPath(rel)));
const unpacked = unpackFcstd(raw);
if (!isOk(unpacked)) throw new Error(`unpack failed: ${JSON.stringify(unpacked.error)}`);
const xml = memberText(unpacked.value, 'Document.xml');
if (xml === undefined) throw new Error('Document.xml missing');
const doc = await parseDocumentXml(xml);
if (!isOk(doc)) throw new Error(`parse failed: ${doc.error?.message ?? JSON.stringify(doc)}`);

const byName = new Map(doc.value.objects.map((o) => [o.name, o]));

for (const obj of doc.value.objects) {
  if (obj.type !== 'PartDesign::Pad' && obj.type !== 'PartDesign::Pocket') continue;
  if (want && obj.name !== want) continue;
  const prop = obj.properties.get('Profile');
  const link = prop?.children[0]?.attributes['value'];
  if (link !== undefined) continue; // only the BROKEN ones
  console.log(`=== ${obj.name} (${obj.type}) ===`);
  if (!prop) {
    console.log('  NO Profile property at all. Property names present:');
    console.log('   ', [...obj.properties.keys()].join(', '));
  } else {
    console.log(`  Profile property present, ${prop.children.length} child(ren), but no value attr on child 0:`);
    console.log('  child0 attrs:', JSON.stringify(prop.children[0]?.attributes ?? null));
    console.log('  child0 valueText:', JSON.stringify(prop.children[0]?.valueText ?? null));
    console.log('  child0 children:', JSON.stringify((prop.children[0]?.children ?? []).map((c) => c.attributes)));
    console.log('  prop valueXml:', JSON.stringify(prop.valueXml?.slice(0, 400) ?? null));
  }
}
