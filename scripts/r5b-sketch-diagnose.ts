/**
 * R-5b — root-cause drill for the `sketch-solved-no-closed-loop` CONV-FAIL bucket.
 *
 * The gap reason `sketch-solved-no-closed-loop` is emitted at codegen.ts:469 as a
 * catch-all for "verdict.level === 'L0' && loopCount === 0". It is reached ONLY
 * through the bake branch (codegen.ts:455-475), i.e. when the parametric
 * `cad.createSketch` path (codegen.ts:380-418) was NOT taken. That path requires
 *   inputs && inputs.geoms.length > 0 && !provablyOpen
 * where `provablyOpen = !!inputs && loopCount===0 && !hasConstraintClosedLoop(...)`.
 *
 * So every baked `sketch-solved-no-closed-loop` sketch is one of:
 *   (A) inputs undefined  -> constraint projection failed (verdict L0/loopCount0
 *                            MASKS the real cause; potential mislabel / fixable)
 *   (B) provablyOpen true -> constraint topology has no cycle (genuinely open
 *                            profile, e.g. Maxim Air Sketch188; asset problem)
 * This script reproduces the exact convert.ts + codegen.ts decision per sketch
 * (no occt needed — planegcs solve only) to quantify (A) vs (B) and, for (A),
 * the dominant unmapped-constraint reason (the single-point-fix candidate).
 */
import { readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { unpackFcstd, memberText } from '../src/unpack.js';
import { parseDocumentXml } from '../src/document.js';
import { parseSketchObject } from '../src/sketch-parse.js';
import { createNodePlanegcsSolver } from '@faicad/faijs/sketch/node';
import { classifySketch, extractContours, fromFreeCadGeoms, fromFreeCadConstraints } from '@faicad/faijs/sketch';
import { hasConstraintClosedLoop } from '../src/sketch-loop-topology.js';
import { isOk } from '@faicad/faijs/api/result';

const SKETCH_T1 = 1e-6;
const CORPUS = resolve(process.argv[2] ?? join(process.cwd(), '..', 'FreeCAD-library'));
const REL_LIST = process.argv[3]!; // file with rels (one per line) of products to scan

type Decision =
  | 'would-emit-parametric'   // inputs && !provablyOpen -> NOT a gap (discrepancy if real run baked it)
  | 'A-projection-failed'     // !inputs due to unmapped constraints / projection throw
  | 'B-provably-open'         // inputs && provablyOpen (genuinely open profile)
  | 'solver-error'            // solve threw or isOk false
  | 'external-skipped';       // has external geometry; not solved here (occt path)

interface Row { rel: string; sketch: string; level: string; loopCount: number; hadInputs: boolean; provablyOpen: boolean; decision: Decision; unmapped: string[]; }

async function main() {
  const rels = readFileSync(REL_LIST, 'utf8').split('\n').map((s) => s.trim()).filter(Boolean);
  const solver = await createNodePlanegcsSolver();
  const rows: Row[] = [];
  const decisionCounts: Record<string, number> = {};
  const unmappedReasonCounts: Record<string, number> = {};
  const levelCounts: Record<string, number> = {};
  let externalSkipped = 0;
  let products = 0;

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
      if (sk.externalGeoIds.length > 0) { externalSkipped++; rows.push(mkRow(rel, obj.name, '?', 0, false, false, 'external-skipped', [])); continue; }
      const geoms = fromFreeCadGeoms(sk.geoms);
      const proj = fromFreeCadConstraints(sk.constraints, geoms);
      let r: Awaited<ReturnType<typeof solver.solve>> | undefined;
      try { r = await solver.solve(sk.geoms, sk.constraints); } catch { r = undefined; }
      if (!r || !isOk(r)) { rows.push(mkRow(rel, obj.name, '?', 0, false, false, 'solver-error', [])); continue; }
      const verdict = classifySketch(r.value, sk.geoms, SKETCH_T1);
      const contours = verdict.level === 'L0' ? extractContours(r.value.geoms) : [];
      const loopCount = contours.length;
      const solveFailed = !r.value.converged && r.value.reason === 'failed';
      const hadInputs = proj.unmapped.length === 0 && !solveFailed;
      const provablyOpen = hadInputs && loopCount === 0 && !hasConstraintClosedLoop(geoms, proj.constraints);
      let decision: Decision;
      if (hadInputs && geoms.length > 0 && !provablyOpen) decision = 'would-emit-parametric';
      else if (!hadInputs) decision = 'A-projection-failed';
      else if (provablyOpen) decision = 'B-provably-open';
      else decision = 'A-projection-failed';
      const unmapped = proj.unmapped.map((u) => `${u.typeName ?? 'type#' + u.type}:${u.reason ?? ''}`);
      rows.push(mkRow(rel, obj.name, verdict.level, loopCount, hadInputs, provablyOpen, decision, unmapped));
    }
  }

  for (const r of rows) {
    decisionCounts[r.decision] = (decisionCounts[r.decision] ?? 0) + 1;
    levelCounts[r.level] = (levelCounts[r.level] ?? 0) + 1;
    if (r.decision === 'A-projection-failed') for (const u of r.unmapped) unmappedReasonCounts[u] = (unmappedReasonCounts[u] ?? 0) + 1;
  }

  console.log(JSON.stringify({
    products, sketchesScanned: rows.length, externalSkipped,
    decisionCounts, levelCounts,
    topUnmappedReasons: Object.entries(unmappedReasonCounts).sort((a, b) => b[1] - a[1]).slice(0, 20),
  }, null, 2));
  // emit rows for downstream analysis
  process.stderr.write('\n=== ROWS ===\n' + rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
}

function mkRow(rel: string, sketch: string, level: string, loopCount: number, hadInputs: boolean, provablyOpen: boolean, decision: Decision, unmapped: string[]): Row {
  return { rel, sketch, level, loopCount, hadInputs, provablyOpen, decision, unmapped };
}

main().catch((e) => { console.error('FATAL', e); process.exit(1); });
