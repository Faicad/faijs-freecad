/** P2-R4 T-B1 landing probe — full-tier verdicts on the step-union fixtures. */
import { readFileSync } from 'node:fs';
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';
import { analyzePartFeatureBrp, type AnalyticKernel } from '../src/rebuild/brep-analytic.js';
import { analyzeStepUnionSolidHandle } from '../src/rebuild/step-union.js';

const kernel = (await initOcctWasm()) as unknown as AnalyticKernel;
for (const name of ['solid-step-union.brp', 'solid-step-union-concave.brp', 'solid-countersink-plate.brp', 'solid-pocket-box.brp']) {
  const brp = readFileSync(`test/fixtures/p2r3/${name}`, 'utf8');
  const v = analyzePartFeatureBrp(kernel, brp);
  console.log(`${name}: tier=${v.tier}${v.tier === 'gap' ? ` reason=${v.reason}` : ''}`);
  if (v.tier === 'step-union') {
    console.log(`  pieces=${v.pieces.map((p) => p.contour.segments.length).join('+')} vol=${v.targetVol}`);
  }
  // the step-union walk's own verdict, directly (misses surface as the
  // prism path's reason through the full chain — census-stable)
  const h = kernel.fromBREP(brp);
  const solid = kernel.getShapeType(h) === 'solid' ? h : kernel.getSubShapes(h, 'solid')[0]!;
  const su = analyzeStepUnionSolidHandle(kernel, solid);
  console.log(`  step-union walk: ${su.tier === 'gap' ? su.reason : `HIT vol=${su.targetVol}`}`);
  kernel.release(h);
}
