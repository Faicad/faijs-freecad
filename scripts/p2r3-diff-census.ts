/** P2-R3: diff two census TSVs (tier<TAB>abs-path<TAB>object) row by row. */
import { readFileSync } from 'node:fs';
const [aPath, bPath] = process.argv.slice(2) as [string, string];
const load = (p: string): Map<string, string> => {
  const m = new Map<string, string>();
  for (const line of readFileSync(p, 'utf8').split(/\r?\n/)) {
    if (!line.trim()) continue;
    const [tier, file, obj] = line.split('\t');
    m.set(`${file}::${obj}`, tier);
  }
  return m;
};
const a = load(aPath);
const b = load(bPath);
let same = 0;
const flips: Array<[string, string, string]> = [];
for (const [k, ta] of a) {
  const tb = b.get(k);
  if (tb === undefined) { flips.push([k, ta, '<MISSING-IN-NEW>']); continue; }
  if (ta === tb) same++; else flips.push([k, ta, tb]);
}
for (const [k, tb] of b) if (!a.has(k)) flips.push([k, '<NEW>', tb]);
console.log(`same: ${same}, flips/missing: ${flips.length}, old-total: ${a.size}, new-total: ${b.size}`);
for (const [k, ta, tb] of flips) {
  const short = k.replace('C:\\my\\F-cad\\FreeCAD-library\\', '');
  console.log(`  ${ta}  ->  ${tb}   ${short}`);
}
