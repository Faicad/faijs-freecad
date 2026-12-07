/** N-4.4 census (2026-10-16): for every newly-replayed (legacy Sketch) Pad/Pocket,
 * compare the FROZEN sketch Shape topology against the convert-time SOLVED contours.
 * The runtime emits cad.createSketch (solve -> contour faces) + extrude; the replay
 * extrudes the FROZEN Shape. Any edge-count mismatch = ordinal domain poison.
 * Corpus result: 113 no-profile products, only 5 mismatches (3 = the 2mm-pitch
 * header RUN-FAIL regressions, 2 = already honest bake) — the N-4.4 guard in
 * src/edge-remap.ts turns each mismatch into a static honest-bake verdict.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { unpackFcstd, memberText } from '../src/unpack.js';
import { parseDocumentXml, type FcstdObject } from '../src/document.js';
import { isOk } from '@faicad/faijs/api/result';
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';
import { getBrepApi } from '@faicad/faijs/brep/handle-bridge';
import { createNodePlanegcsSolver } from '@faicad/faijs/sketch/node';
import { setSketchSolverInitFn } from '@faicad/faijs/sketch';
import { extractContours } from '@faicad/faijs/sketch';
import { createRuntime } from '@faicad/faijs/cad-runtime/runtime';
import type { HostPorts } from '@faicad/faijs/cad-runtime/ports';
import { parseSketchObject } from '../src/sketch-parse.js';
import { shapeBrpFile } from '../src/external-geo.js';

setSketchSolverInitFn(createNodePlanegcsSolver);
await initOcctWasm();
await createRuntime({ events: { emit: () => {} } } as HostPorts, 'brep').execute('const warmup = 1;');
const kernel = getBrepApi() as unknown as Record<string, (...a: unknown[]) => unknown>;
const solver = await createNodePlanegcsSolver();

const rels = readFileSync('out/n4-noprofile-rels.txt', 'utf8').split('\n').map((l) => l.trim()).filter(Boolean);
// retest outcomes
const outcome = new Map<string, string>();
for (const tag of ['b01', 'b02']) {
  const rows = JSON.parse(readFileSync(`out/n4-noprofile-retest-${tag}.json`, 'utf8')) as Array<{ rel: string; converted: boolean; ran: boolean }>;
  for (const r of rows) outcome.set(r.rel, !r.converted ? 'CONV-FAIL' : r.ran ? 'RUN-OK' : 'RUN-FAIL');
}

interface Row { rel: string; status: string; feature: string; sketch: string; frozenFaces: number; frozenEdges: number; contourEdges: number; note?: string }
const rows: Row[] = [];
for (const rel of rels) {
  let row: Row | undefined;
  try {
    const raw = new Uint8Array(readFileSync(join('D:/Faicad/FreeCAD-library', rel)));
    const unpacked = unpackFcstd(raw);
    if (!isOk(unpacked)) { rows.push({ rel, status: outcome.get(rel) ?? '?', feature: '-', sketch: '-', frozenFaces: -1, frozenEdges: -1, contourEdges: -1, note: 'unpack failed' }); continue; }
    const doc = await parseDocumentXml(memberText(unpacked.value, 'Document.xml')!);
    if (!isOk(doc)) { rows.push({ rel, status: outcome.get(rel) ?? '?', feature: '-', sketch: '-', frozenFaces: -1, frozenEdges: -1, contourEdges: -1, note: 'parse failed' }); continue; }
    const byName = new Map(doc.value.objects.map((o) => [o.name, o]));
    for (const obj of doc.value.objects) {
      if (obj.type !== 'PartDesign::Pad' && obj.type !== 'PartDesign::Pocket') continue;
      const profileProp = obj.properties.get('Profile') ?? obj.properties.get('Sections') ?? obj.properties.get('Sketch');
      const link = profileProp?.children[0]?.attributes['value'];
      if (!link) continue;
      const sketch = byName.get(link);
      if (!sketch || sketch.type !== 'Sketcher::SketchObject') continue;
      // frozen topology
      const brpFile = shapeBrpFile(sketch);
      let frozenFaces = -1, frozenEdges = -1;
      if (brpFile) {
        const brp = memberText(unpacked.value, brpFile);
        if (brp) {
          const sh = kernel.fromBREP(brp) as unknown;
          frozenFaces = (kernel.getSubShapes(sh, 'face') as unknown[]).length;
          frozenEdges = (kernel.getSubShapes(sh, 'edge') as unknown[]).length;
        }
      }
      // solved contours
      let contourEdges = -1;
      try {
        const sk = parseSketchObject(sketch.properties.get('Geometry'), sketch.properties.get('Constraints'), false);
        const r = await solver.solve(sk.geoms, sk.constraints, undefined);
        if (isOk(r)) {
          const contours = extractContours(r.value.geoms);
          contourEdges = contours.reduce((n, c) => n + (c.segments?.length ?? c.points?.length ?? 0), 0);
        }
      } catch { /* leave -1 */ }
      row = { rel, status: outcome.get(rel) ?? '(not yet retested)', feature: obj.name, sketch: sketch.name, frozenFaces, frozenEdges, contourEdges };
      break; // first newly-replayed Pad/Pocket only
    }
    if (!row) rows.push({ rel, status: outcome.get(rel) ?? '?', feature: '-', sketch: '-', frozenFaces: -1, frozenEdges: -1, contourEdges: -1, note: 'no legacy-Sketch Pad/Pocket' });
    else rows.push(row);
  } catch (e) {
    rows.push({ rel, status: outcome.get(rel) ?? '?', feature: '-', sketch: '-', frozenFaces: -1, frozenEdges: -1, contourEdges: -1, note: String(e).slice(0, 60) });
  }
}
// report
const mism = rows.filter((r) => r.frozenEdges >= 0 && r.contourEdges >= 0 && r.frozenEdges !== r.contourEdges);
const wire = rows.filter((r) => r.frozenFaces === 0 && r.frozenEdges > 0);
console.log(`total: ${rows.length}, frozenEdges!=contourEdges: ${mism.length}, frozen wire(0 faces): ${wire.length}`);
console.log('\n--- mismatch rows (domain poison suspects) ---');
for (const r of mism) console.log(`  [${r.status}] ${r.rel} :: ${r.feature}<-${r.sketch} frozen=${r.frozenFaces}f/${r.frozenEdges}e contours=${r.contourEdges}e ${r.note ?? ''}`);
console.log('\n--- match rows ---');
for (const r of rows.filter((r) => r.frozenEdges >= 0 && r.contourEdges >= 0 && r.frozenEdges === r.contourEdges)) console.log(`  [${r.status}] ${r.rel} :: ${r.feature}<-${r.sketch} frozen=${r.frozenFaces}f/${r.frozenEdges}e contours=${r.contourEdges}e`);
console.log('\n--- unresolved ---');
for (const r of rows.filter((r) => r.frozenEdges < 0 || r.contourEdges < 0)) console.log(`  [${r.status}] ${r.rel} :: ${r.note ?? `frozen=${r.frozenEdges} contours=${r.contourEdges}`}`);
