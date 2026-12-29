#!/usr/bin/env node
/**
 * S0 read-only coverage scan for persistent ElementMap evidence in `.FCStd`
 * archives. It never modifies fixtures or converter output.
 *
 * Usage: node scripts/element-map-evidence-scan.mjs [fixturesRoot]
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { unzipSync } from 'fflate';
import { parseDocumentXml } from '../dist/document.js';
import { propLinkSubEntries } from '../dist/feature-translate.js';
import {
  collectElementMapRows,
  parseShadowEvidence,
  parseShapeMap,
  parseStringHasherTable,
  readFcstdElementMap,
} from '../dist/fcstd-element-map.js';

const root = resolve(process.argv[2] ?? 'fixtures');

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) out.push(...walk(full));
    else if (/\.fcstd$/i.test(name)) out.push(full);
  }
  return out;
}

const files = walk(root);
const stats = {
  root,
  files: files.length,
  withHasher: 0,
  hasherOk: 0,
  withShapeMap: 0,
  shapeMapOk: 0,
  documentsParsed: 0,
  documentsWithShadow: 0,
  linkSubEntries: 0,
  entriesWithSub: 0,
  entriesWithShadow: 0,
  shadowWitness: {},
  shadowTargetMapOk: 0,
  shadowTargetMapMissing: 0,
  shadowTargetMapUnavailable: 0,
  objectMapsScanned: 0,
  objectMapsOk: 0,
  rows: 0,
  witness: {},
  unknownTokenSamples: [],
};

const bump = (obj, key) => {
  obj[key] = (obj[key] ?? 0) + 1;
};

for (const file of files) {
  const bytes = new Uint8Array(readFileSync(file));
  let zip;
  try {
    zip = unzipSync(bytes);
  } catch {
    continue;
  }
  const hasherBytes = zip['StringHasher.Table.txt'];
  if (hasherBytes) stats.withHasher++;
  const mapNames = Object.keys(zip).filter((n) => n.endsWith('.Shape.Map.txt'));
  if (mapNames.length > 0) stats.withShapeMap++;

  let hasher;
  if (hasherBytes) {
    hasher = parseStringHasherTable(new TextDecoder().decode(hasherBytes));
    if (hasher.status === 'ok') stats.hasherOk++;
  }

  let okMaps = 0;
  for (const name of mapNames) {
    const parsed = parseShapeMap(new TextDecoder().decode(zip[name]));
    stats.objectMapsScanned++;
    if (parsed.status === 'ok') {
      okMaps++;
      stats.objectMapsOk++;
      const rows = collectElementMapRows(parsed.value, hasher?.status === 'ok' ? hasher.value : undefined);
      stats.rows += rows.length;
      for (const row of rows) {
        const kind = row.entry.witness.kind === 'opcode'
          ? `opcode:${row.entry.witness.opcode}`
          : row.entry.witness.kind === 'sketch-geometry'
            ? row.entry.witness.vertex !== undefined
              ? 'sketch-geometry:vertex'
              : 'sketch-geometry'
            : 'unknown';
        bump(stats.witness, kind);
        if (kind === 'unknown' && stats.unknownTokenSamples.length < 20) {
          stats.unknownTokenSamples.push(row.entry.mappedName);
        }
      }
    }
  }
  if (okMaps > 0) stats.shapeMapOk++;

  const docBytes = zip['Document.xml'];
  if (!docBytes) continue;
  const parsedDoc = await parseDocumentXml(new TextDecoder().decode(docBytes));
  if (!parsedDoc.ok) continue;
  stats.documentsParsed++;
  let docHasShadow = false;
  for (const obj of parsedDoc.value.objects) {
    for (const propName of obj.properties.keys()) {
      const entries = propLinkSubEntries(obj, propName);
      if (!entries) continue;
      stats.linkSubEntries += entries.length;
      for (const entry of entries) {
        if (entry.sub !== undefined) stats.entriesWithSub++;
        if (entry.shadow !== undefined) {
          stats.entriesWithShadow++;
          docHasShadow = true;
          const ev = parseShadowEvidence(entry.shadow);
          const shKind =
            ev.witness.kind === 'opcode'
              ? `opcode:${ev.witness.opcode}`
              : ev.witness.kind === 'sketch-geometry'
                ? 'sketch-geometry'
                : 'unknown';
          bump(stats.shadowWitness, shKind);
          const targetZip = zip[`${entry.obj}.Shape.Map.txt`];
          if (!targetZip) stats.shadowTargetMapMissing++;
          else {
            const target = readFcstdElementMap(bytes, entry.obj).shapeMap;
            if (target.status === 'ok') stats.shadowTargetMapOk++;
            else stats.shadowTargetMapUnavailable++;
          }
        }
      }
    }
  }
  if (docHasShadow) stats.documentsWithShadow++;
}

console.log(JSON.stringify(stats, null, 2));