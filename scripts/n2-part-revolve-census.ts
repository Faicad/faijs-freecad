/**
 * N-2 blast-radius census (2026-10-14): `Part::Revolution` and `Part::Loft`
 * are exactly the two branches the N-2 fix touches (profile / section
 * `cad.place` suppression for plane-framed parametric sketches). R-3b
 * profiled ONLY the PartDesign family, so the fix's real regression surface
 * was never measured. This scan is XML-only (no conversion — reuses the
 * R-3b method) and lists:
 *   - every `Part::Revolution` whose Source sketch has a NON-IDENTITY
 *     Placement (its emission changed: place suppressed iff the sketch is a
 *     parametric frame carrier),
 *   - every `Part::Loft` with at least one section sketch carrying a
 *     NON-IDENTITY Placement.
 * Cross-reference the output with out/full-0309-baseline.json to split the
 * population into RUN-OK (regression risk — place removal must not break a
 * passing product) and RUN-FAIL (expected to improve; the 411-bolt family
 * lives here).
 *
 * Usage:
 *   node node_modules/tsx/dist/cli.mjs scripts/n2-part-revolve-census.ts
 * Writes out/n2-part-revolve-census.json + console summary.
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

function profileLink(obj: FcstdObject): string | undefined {
  return obj.properties.get('Source')?.children[0]?.attributes['value'];
}

const rels: string[] = [];
for (const line of readFileSync(MANIFEST, 'utf8').split('\n')) {
  const t = line.trim();
  if (!t) continue;
  const r = JSON.parse(t) as { rel?: string };
  if (r.rel) rels.push(r.rel.replace(/\\/g, '/'));
}

interface Row {
  rel: string;
  feature: string;
  type: 'Part::Revolution' | 'Part::Loft';
  profile: string;
  placement: string;
  /** Loft only: how many of the feature's sections are non-identity sketches. */
  nonIdentitySections?: number;
  sectionCount?: number;
}
const rows: Row[] = [];
let scanned = 0;

let idx = 0;
for (const rel of rels) {
  idx++;
  if (idx % 500 === 0) console.log(`  ... ${idx}/${rels.length}`);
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
    continue; // corpus has bad zips / malformed XML — never let one kill the scan
  }
  scanned++;
  for (const obj of doc.objects) {
    if (obj.type === 'Part::Revolution') {
      const src = profileLink(obj);
      if (!src) continue;
      const srcObj = doc.objects.find((o) => o.name === src);
      if (!srcObj || srcObj.type !== 'Sketcher::SketchObject') continue;
      const pl = placementOf(srcObj);
      if (isIdentityPlacement(pl)) continue;
      rows.push({
        rel,
        feature: obj.name,
        type: 'Part::Revolution',
        profile: src,
        placement: `q=[${pl.q.map((n) => n.toFixed(4))}] p=[${pl.p.map((n) => n.toFixed(4))}]`,
      });
    } else if (obj.type === 'Part::Loft') {
      const sections = (obj.properties.get('Sections')?.children ?? [])
        .map((c) => c.attributes['value'])
        .filter((v): v is string => typeof v === 'string' && v.length > 0);
      if (sections.length === 0) continue;
      const nonIdentity: string[] = [];
      for (const s of sections) {
        const so = doc.objects.find((o) => o.name === s);
        if (!so || so.type !== 'Sketcher::SketchObject') continue;
        if (!isIdentityPlacement(placementOf(so))) nonIdentity.push(s);
      }
      if (nonIdentity.length === 0) continue;
      const pl = placementOf(doc.objects.find((o) => o.name === nonIdentity[0]!)!);
      rows.push({
        rel,
        feature: obj.name,
        type: 'Part::Loft',
        profile: nonIdentity.join(','),
        placement: `q=[${pl.q.map((n) => n.toFixed(4))}] p=[${pl.p.map((n) => n.toFixed(4))}]`,
        nonIdentitySections: nonIdentity.length,
        sectionCount: sections.length,
      });
    }
  }
}

console.log(`scanned=${scanned} products; N-2-affected features (non-identity profile/section placement): ${rows.length}`);
const byType: Record<string, number> = {};
for (const r of rows) byType[r.type] = (byType[r.type] ?? 0) + 1;
console.log('by type:', byType);

writeFileSync('out/n2-part-revolve-census.json', JSON.stringify(rows, null, 2));
const relSet = [...new Set(rows.map((r) => r.rel))];
writeFileSync('out/n2-part-revolve-rels.txt', relSet.join('\n') + '\n');
console.log(`\nwrote out/n2-part-revolve-census.json + out/n2-part-revolve-rels.txt (${relSet.length} products)`);
