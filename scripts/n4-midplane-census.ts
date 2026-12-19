/** N-4.3 census (2026-10-15): profile the 57-product midplane bucket
 * (out/n4-midplane-rels.txt) — Body-ful vs Body-less, profile property era
 * (`Profile` vs legacy `Sketch`). Result: all 57 Body-ful, all `Profile` era
 * — i.e. the legacy-Sketch fallback was NOT needed for this bucket, only the
 * midplane two-arm prism fuse replay (src/edge-remap.ts singleStepShape).
 */
import { readFileSync } from 'node:fs';
import { unpackFcstd, memberText } from '../src/unpack.js';
import { parseDocumentXml } from '../src/document.js';
import { corpusPath } from '../src/corpus-root.js';
import { isOk } from '@faicad/faijs/api/result';

const rels = readFileSync('out/n4-midplane-rels.txt', 'utf8').split('\n').filter(Boolean);
let withBody = 0, noBody = 0, unpackFail = 0;
const profileKinds = new Map<string, number>();
for (const rel of rels) {
  try {
    const raw = new Uint8Array(readFileSync(corpusPath(rel)));
    const unpacked = unpackFcstd(raw);
    if (!isOk(unpacked)) { unpackFail++; continue; }
    const xml = memberText(unpacked.value, 'Document.xml');
    if (xml === undefined) { unpackFail++; continue; }
    const doc = await parseDocumentXml(xml);
    if (!isOk(doc)) { unpackFail++; continue; }
    const hasBody = doc.value.objects.some((o) => o.type === 'PartDesign::Body');
    if (hasBody) withBody++; else noBody++;
    for (const o of doc.value.objects) {
      if (!/^(PartDesign::(Pad|Pocket))$/.test(o.type)) continue;
      const mp = o.properties.get('Midplane')?.children[0]?.attributes['value'];
      if (mp !== 'true') continue;
      const kind = o.properties.has('Profile') ? 'Profile' : o.properties.has('Sketch') ? 'Sketch' : 'neither';
      profileKinds.set(kind, (profileKinds.get(kind) ?? 0) + 1);
    }
  } catch { unpackFail++; }
}
console.log(`midplane products: ${rels.length}  withBody: ${withBody}  noBody: ${noBody}  unreadable: ${unpackFail}`);
console.log('midplane Pad/Pocket profile property kind:', Object.fromEntries(profileKinds));
