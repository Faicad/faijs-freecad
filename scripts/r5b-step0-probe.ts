/**
 * R-5b Step 0 â€?read-only probe of raw FCStd sketch constraints across the 72
 * products that hit `sketch-solved-no-closed-loop`.
 *
 * Goal: gather the empirical distribution that decides 3.2/3.5/3.6 landing
 * scope, WITHOUT running any solver or touching occt:
 *   (a) InternalAlignment `internalAlignmentType` distribution
 *   (b) 1-ref vs 2-ref structure of DistanceX / DistanceY / Angle
 *   (c) reference-driven (isDriving===false) and Weight / Block counts
 *   (d) sign cross-check: for 1-ref DistanceX/DistanceY, compare constraint
 *       value against the referenced point's coordinate (sanity for Â§3.1 axis
 *       mapping: DistanceXâ†’VAxis means value should equal point.x signed).
 *
 * Pure parse only â€?no projection, no solve.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { unpackFcstd, memberText } from '../src/unpack.js';
import { parseDocumentXml } from '../src/document.js';
import { parseSketchObject } from '../src/sketch-parse.js';
import { isOk } from '@faicad/faijs/api/result';
import { CONSTRAINT_NAMES } from '@faicad/faijs/sketch';

const CORPUS = resolve(process.argv[2] ?? join(process.cwd(), '..', 'FreeCAD-library'));
const OUT = resolve(process.cwd(), 'out');

// FreeCAD InternalAlignmentType enum (Sketcher::InternalAlignmentType)
const IA_NAMES: Record<number, string> = {
  0: 'EllipseCenter',
  1: 'EllipseFocus1',
  2: 'EllipseFocus2',
  3: 'EllipseMajorDiameter',
  4: 'EllipseMinorDiameter',
  5: 'EllipseBigAxis',
  6: 'EllipseSmallAxis',
  7: 'HyperbolaApex',
  8: 'ParabolaApex',
  9: 'ParabolaFocus',
  // tangent subtypes (used to align a line tangent to a conic / arc)
  10: 'Unknown?',
};

interface SignEx { rel: string; sketch: string; geoId: number; coord: number | null; value: number; }

function gatherRels(): string[] {
  const files = readdirSync(OUT).filter((f) => {
    if (!f.startsWith('r5b-batch-')) return false;
    if (f.endsWith('-summary.json') || f.endsWith('-rows.txt')) return false;
    return f.endsWith('.txt');
  });
  const rels: string[] = [];
  for (const f of files) {
    const txt = readFileSync(resolve(OUT, f), 'utf8');
    for (const line of txt.split('\n')) {
      const s = line.trim();
      if (s) rels.push(s);
    }
  }
  return Array.from(new Set(rels));
}

async function main() {
  const rels = gatherRels();
  const typeCounts: Record<string, number> = {};
  const iaByType: Record<string, number> = {};
  const distRefLen: Record<string, { '1': number; '2': number; other: number }> = {
    DistanceX: { '1': 0, '2': 0, other: 0 },
    DistanceY: { '1': 0, '2': 0, other: 0 },
    Angle: { '1': 0, '2': 0, other: 0 },
  };
  let referenceDriven = 0;
  let weight = 0;
  let block = 0;
  let totalConstraints = 0;
  let totalSketches = 0;
  let products = 0;
  const signX: SignEx[] = [];
  const signY: SignEx[] = [];

  for (const rel of rels) {
    const path = resolve(CORPUS, rel);
    let raw: Uint8Array;
    try { raw = new Uint8Array(readFileSync(path)); } catch { continue; }
    const unpacked = unpackFcstd(raw);
    if (!isOk(unpacked)) continue;
    const xml = memberText(unpacked.value, 'Document.xml');
    if (xml === undefined) continue;
    const doc = await parseDocumentXml(xml);
    if (!isOk(doc)) continue;
    products++;
    for (const obj of doc.value.objects) {
      if (obj.type !== 'Sketcher::SketchObject') continue;
      const sk = parseSketchObject(obj.properties.get('Geometry'), obj.properties.get('Constraints'), false);
      totalSketches++;
      const geomX = new Map<number, number>();
      for (const g of sk.geoms) {
        if (g.kind === 'point') geomX.set(g.index, g.x);
        else if (g.kind === 'line') geomX.set(g.index, (g.x1 + g.x2) / 2);
      }
      for (const c of sk.constraints) {
        totalConstraints++;
        const tname = CONSTRAINT_NAMES[c.type] ?? `type#${c.type}`;
        typeCounts[tname] = (typeCounts[tname] ?? 0) + 1;
        if (c.type === 15) {
          const key = `${c.internalAlignmentType ?? '?'}=${IA_NAMES[c.internalAlignmentType ?? -1] ?? '?'}`;
          iaByType[key] = (iaByType[key] ?? 0) + 1;
        }
        if (c.type === 7 || c.type === 8 || c.type === 9) {
          const bucket = distRefLen[CONSTRAINT_NAMES[c.type] as 'DistanceX' | 'DistanceY' | 'Angle'];
          const n = c.refs.length;
          if (n === 1) bucket['1']++;
          else if (n === 2) bucket['2']++;
          else bucket.other++;
          // sign cross-check: 1-ref referencing a point
          if (n === 1) {
            const geoId = c.refs[0]?.geoId;
            const coord = geoId !== undefined ? (geomX.get(geoId) ?? null) : null;
            const ex: SignEx = { rel, sketch: obj.name, geoId: geoId ?? -999, coord, value: c.value };
            if (c.type === 7 && signX.length < 40) signX.push(ex);
            if (c.type === 8 && signY.length < 40) signY.push(ex);
          }
        }
        if (c.isDriving === false) referenceDriven++;
        if (c.type === 19) weight++;
        if (c.type === 17) block++;
      }
    }
  }

  const out = {
    products, totalSketches, totalConstraints,
    typeCounts: sorted(typeCounts),
    internalAlignmentByType: sorted(iaByType),
    distanceRefLength: distRefLen,
    referenceDriven, weight, block,
    signExamples: {
      distanceX: signX.map((e) => ({ ...e, dx: e.coord === null ? null : e.coord - 0, match: e.coord === null ? null : approx(e.coord, e.value) })),
      distanceY: signY.map((e) => ({ ...e, match: e.coord === null ? null : approx(e.coord, e.value) })),
    },
  };
  process.stdout.write(JSON.stringify(out, null, 2) + '\n');
}

function sorted(r: Record<string, number>): [string, number][] {
  return Object.entries(r).sort((a, b) => b[1] - a[1]);
}
function approx(a: number, b: number): boolean {
  return Math.abs(a - b) < 1e-6 || Math.abs(a + b) < 1e-6;
}

main().catch((e) => { console.error('FATAL', e); process.exit(1); });
