// 从 baseline.json 生成干净 UTF-8 的 rel 列表，并诊断磁盘存在性。
// 用法：node scripts/r6-build-rels.mjs [--check-disk]
import fs from 'node:fs';
import path from 'node:path';

const OUT = 'out';
const LIB = 'D:/Faicad/FreeCAD-library';
const base = JSON.parse(fs.readFileSync(path.join(OUT, 'full-0309-baseline.json'), 'utf8'));
const checkDisk = process.argv.includes('--check-disk');

const rels = base.products.map((p) => p.rel);
fs.writeFileSync(path.join(OUT, 'r6-rescan-rels.txt'), rels.join('\n') + '\n', 'utf8');

console.log('wrote', rels.length, 'rels to out/r6-rescan-rels.txt (utf8)');

if (checkDisk) {
  const used = new Set();
  for (const f of fs.readdirSync(OUT)) {
    if (/^r6-rescan-s\d+\.log$/.test(f)) {
      for (const l of fs.readFileSync(path.join(OUT, f), 'utf8').split('\n')) {
        if (!l.trim().startsWith('{')) continue;
        const r = JSON.parse(l);
        used.add(r.rel || r.stem);
      }
    }
  }
  let exist = 0;
  let gone = 0;
  const goneSamples = [];
  for (const rel of rels) {
    const p = path.join(LIB, rel);
    if (fs.existsSync(p)) exist++;
    else {
      gone++;
      if (goneSamples.length < 8) goneSamples.push(rel);
    }
  }
  console.log('on-disk: EXIST', exist, '| MISSING', gone);
  console.log('already scanned (matched by rel/stem in logs):', used.size);
  console.log('--- missing-on-disk samples ---');
  goneSamples.forEach((r) => console.log('  ', r));
}
