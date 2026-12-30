/**
 * Corpus scan: which real fixtures have an explicit sub-element reference
 * (Fillet/Chamfer Base, Surface::Filling BoundaryEdges, ShapeBinder/SubShapeBinder
 * Support) onto an object whose *effectivePlacement* (stored Placement composed
 * with Attachment/Support/AttachmentOffset) is non-identity, whose target is a
 * shape carrier (.brp member) outside PartDesign::* (whose own Placement the
 * converter ignores), and whose .brp does NOT already embed that Placement
 * (prePlacedAssets). Such a target would be emitted as
 * `cad.place(cad.import_brep(...))` and referenced via an explicit EdgeN/FaceN
 * — the S1a "placed import subelement" class.
 *
 * Usage: tsx scripts/placed-subelement-scan.ts [fixturesDir]
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { unpackFcstd, memberText, brpEmbeddedLocation } from '../src/unpack.js';
import { parseDocumentXml, type FcstdDocument } from '../src/document.js';
import { effectivePlacement } from '../src/attachment.js';
import { placementOf, isIdentityPlacement, quatToMatrix, type Placement } from '../src/placement.js';
import { isNonModelingType } from '../src/structural-types.js';
import { propLinkSubEntries } from '../src/feature-translate.js';

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    const s = statSync(p);
    if (s.isDirectory()) walk(p, out);
    else if (/\.fcstd$/i.test(e)) out.push(p);
  }
  return out;
}

function embeddedEqualsPlacement(
  member: Uint8Array,
  pl: Placement,
): boolean {
  const embedded = brpEmbeddedLocation(member);
  if (!embedded) return false;
  const m = quatToMatrix(pl.q);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      if (Math.abs(embedded[r]![c]! - m[r * 3 + c]!) > 1e-6) return false;
    }
    if (Math.abs(embedded[r]![3]! - pl.p[r]!) > 1e-6) return false;
  }
  return true;
}

interface Hit {
  file: string;
  parent: string;
  parentType: string;
  relation: string;
  target: string;
  targetType: string;
  wouldEmitPlace: boolean;
  preplaced: boolean;
}

const corpus = process.argv[2] ?? 'fixtures';
const files = walk(corpus);
const hits: Hit[] = [];
let parsed = 0;

for (const f of files) {
  let raw: Uint8Array;
  try { raw = new Uint8Array(readFileSync(f)); } catch { continue; }
  const unpacked = unpackFcstd(raw);
  if (!unpacked.ok) continue;
  const xml = memberText(unpacked.value, 'Document.xml');
  if (!xml) continue;
  const parsedDoc = await parseDocumentXml(xml);
  if (!parsedDoc.ok) continue;
  const doc: FcstdDocument = parsedDoc.value;
  parsed++;
  const objects = doc.objects;
  const objectsByName = new Map(objects.map((o) => [o.name, o]));
  const placements = new Map<string, Placement>();
  for (const obj of objects) placements.set(obj.name, effectivePlacement(obj, placements, objectsByName));
  const shapeCarriers = new Set<string>();
  for (const obj of objects) {
    if (isNonModelingType(obj.type)) continue;
    const shapeFile = obj.properties.get('Shape')?.children[0]?.attributes['file'];
    const subShapeFile = obj.properties.get('SubShape')?.children[0]?.attributes['file'];
    if ((shapeFile && memberText(unpacked.value, shapeFile)) || (subShapeFile && memberText(unpacked.value, subShapeFile))) {
      shapeCarriers.add(obj.name);
    }
  }
  const report = (parent: string, parentType: string, relation: string, target: string, sub: string) => {
    if (!/^(Face|Edge|Vertex)[1-9][0-9]*$/.test(sub)) return;
    const tgt = objectsByName.get(target);
    if (!tgt) return;
    const pl = placements.get(target)!;
    if (isIdentityPlacement(pl) || isIdentityPlacement(placementOf(tgt))) return;
    if (!shapeCarriers.has(target)) return;
    if (tgt.type.startsWith('PartDesign::')) return;
    const shapeFile = tgt.properties.get('Shape')?.children[0]?.attributes['file']
      ?? tgt.properties.get('SubShape')?.children[0]?.attributes['file'];
    const member = shapeFile ? unpacked.value.members.get(shapeFile) : undefined;
    const preplaced = member ? embeddedEqualsPlacement(member, pl) : false;
    hits.push({
      file: f.replace(/\\/g, '/'), parent, parentType, relation: `${relation}:${sub}`, target,
      targetType: tgt.type, wouldEmitPlace: !preplaced, preplaced,
    });
  };
  for (const o of objects) {
    if (o.type === 'PartDesign::Fillet' || o.type === 'PartDesign::Chamfer'
      || o.type === 'Part::Fillet' || o.type === 'Part::Chamfer') {
      for (const e of propLinkSubEntries(o, 'Base') ?? []) {
        report(o.name, o.type, 'Base', e.obj, (e.sub ?? '').split('/').pop() ?? '');
      }
    } else if (o.type === 'Surface::Filling') {
      const list = o.properties.get('BoundaryEdges')?.children[0];
      for (const c of list?.children ?? []) {
        if (c.tagName !== 'Link' && c.tagName !== 'LinkSub') continue;
        const t = c.attributes['obj'] ?? c.attributes['value'];
        const sub = c.attributes['sub'] ?? '';
        if (t) report(o.name, o.type, 'Boundary', t, sub.split('/').pop() ?? '');
      }
    } else if (o.type === 'PartDesign::ShapeBinder' || o.type === 'PartDesign::SubShapeBinder'
      || o.type === 'Part::SubShapeBinder') {
      for (const e of propLinkSubEntries(o, 'Support') ?? []) {
        report(o.name, o.type, 'Support', e.obj, (e.sub ?? '').split('.').pop() ?? '');
      }
    }
  }
}

const placedCandidates = hits.filter((h) => h.wouldEmitPlace);
console.log(JSON.stringify({ files: files.length, parsed, hits: placedCandidates }, null, 2));
console.log(JSON.stringify({ files: files.length, parsed, nonIdentityCarrierSubRefs: hits.length, wouldEmitPlace: placedCandidates.length }));