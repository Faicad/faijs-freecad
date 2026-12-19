/**
 * One-shot spot check (2026-10-14): validate the N-2 census classification
 *口径 on a product whose PartDesign::Revolution classified "unknown"
 * (profile not emitted). Confirms the hypothesis "the revolution feature
 * itself fell back (bake / shape-asset), so its profile sketch was never
 * emitted" — as opposed to "the census regex misses sketch emissions".
 */
import { convertFcstdFile } from '../src/convert.js';
import { corpusPath } from '../src/corpus-root.js';
import { openContainer } from '@faicad/faijs/io/fai-zip';
import { writeFileSync } from 'node:fs';

const rel = process.argv[2] ?? 'Electrical Parts/Electrical Switches/EmergencyButton_LAY37.fcstd';
const summary = await convertFcstdFile(corpusPath(rel), { keepGappedContainer: true });
if (!summary.ok || !summary.zip) {
  console.log('convert failed:', JSON.stringify(summary).slice(0, 400));
  process.exit(1);
}
const bytes = summary.zip instanceof Uint8Array ? summary.zip : new Uint8Array(summary.zip as unknown as ArrayBuffer);
const { loader } = openContainer(bytes);
for (const key of loader.listModules()) {
  const src = await loader.readSource(key);
  writeFileSync(`out/_spot-${key.replace(/[^\w.-]/g, '_')}`, src);
  console.log(`\n===== ${key} (${src.length} chars) =====`);
  for (const line of src.split('\n')) {
    if (/cad\.(revolve|profile|sketch|import_brep|place)\(/.test(line)) {
      const tail = line.length > 260 ? `…${line.slice(-140)}` : line;
      console.log(line.length > 260 ? `${line.slice(0, 120)}${tail}` : line);
    }
  }
}
