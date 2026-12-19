// N-2 audit item 1 diagnostic: does the Motor product's PartDesign revolution
// profile STRADDLE the in-plane revolve axis (local x=0)?
// A straddling profile revolved 360 deg self-intersects -> OCCT
// CONSTRUCTION_FAILED, while G6-2c only gaps normal-axis interior crossings.
import { convertFcstdFile } from '../src/convert.js';
import { corpusPath } from '../src/corpus-root.js';
import { openContainer } from '@faicad/faijs/io/fai-zip';

const rel = process.argv[2];
const summary = await convertFcstdFile(corpusPath(rel), { keepGappedContainer: true });
if (!summary.ok || !summary.zip) {
  console.log('convert failed');
  process.exit(1);
}
const bytes = summary.zip instanceof Uint8Array ? summary.zip : new Uint8Array(summary.zip as unknown as ArrayBuffer);
const { loader } = openContainer(bytes);
for (const key of loader.listModules()) {
  const src = await loader.readSource(key);
  for (const line of src.split('\n')) {
    const m = /let\s+(\w+)\s*=\s*cad\.createSketch\(\{ geoms: (\[.*\]), plane:/.exec(line);
    if (!m) continue;
    const geoms = JSON.parse(m[2]!) as Array<Record<string, number | string>>;
    const pts: Array<[number, number]> = [];
    for (const g of geoms) {
      if (g.kind === 'line') pts.push([Number(g.x1), Number(g.y1)], [Number(g.x2), Number(g.y2)]);
      else if (g.kind === 'arc') pts.push([Number(g.x1), Number(g.y1)], [Number(g.x2), Number(g.y2)], [Number(g.cx) + Number(g.r), Number(g.cy)]);
    }
    const xs = pts.map((p) => p[0]);
    const axisLine = /cad\.revolve\((\w+), \{ axis: \[([^\]]+)\], at: \[([^\]]+)\], angle: ([\d.]+) \}/.exec(src);
    console.log(`module ${key}: sketch ${m[1]} geoms=${geoms.length} pts=${pts.length}`);
    console.log(`  local x range: [${Math.min(...xs).toFixed(4)}, ${Math.max(...xs).toFixed(4)}]`);
    console.log(`  straddles local x=0 (V axis): ${Math.min(...xs) < -1e-9 && Math.max(...xs) > 1e-9}`);
    if (axisLine) console.log(`  revolve: var=${axisLine[1]} axis=[${axisLine[2]}] at=[${axisLine[3]}] angle=${axisLine[4]}`);
  }
}
