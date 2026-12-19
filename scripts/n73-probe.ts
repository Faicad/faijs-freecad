import { convertFcstdFile } from '../src/convert.ts';
import { corpusPath } from '../src/corpus-root.js';

const targets = [
  corpusPath('Electronics Parts/Motors/DC motor/Motors/Motor-CC-6V.FCStd'),
  corpusPath('Electronics Parts/Motors/DC motor/Yellow_gearmotor/L_shape/Yellow_gearmotor_L.FCStd'),
];

for (const f of targets) {
  console.error(`\n===== CONVERT: ${f.split('/').pop()} =====`);
  const t0 = Date.now();
  const sum = await convertFcstdFile(f);
  console.error(`elapsed ${Date.now() - t0}ms ok=${sum.ok}`);
  if (sum.error) console.error('PIPELINE ERROR:', sum.error);
  console.error('COUNTS:', JSON.stringify(sum.counts));
  console.error('SKETCHES:', JSON.stringify(sum.sketches));
  const relevant = sum.gaps.filter((g) => /edge-lineage|fillet|chamfer|bake/i.test(g.reason) || /Fillet|Chamfer/.test(g.type));
  console.error(`GAPS total=${sum.gaps.length} relevant=${relevant.length}`);
  for (const g of relevant) console.error(`  gap: ${g.name} (${g.type}) -> ${g.reason}`);
  if (relevant.length === 0 && sum.gaps.length > 0) {
    console.error('  (all gaps, first 10):');
    for (const g of sum.gaps.slice(0, 10)) console.error(`    ${g.name} (${g.type}) -> ${g.reason}`);
  }
}
