/**
 * P2-R3: corpus-wide scan for Part boolean family types (MultiCommon etc.)
 * and their intersection with the parity anchor lists.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { unzipSync, strFromU8 } from 'fflate';
import { parseDocumentXml } from '../src/document.js';

const CORPUS = 'C:/my/F-cad/FreeCAD-library';
const FAMILY = /^Part::(Multi)?(Common|Cut|Fuse|Section)/;
function walk(dir: string, acc: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, acc);
    else if (p.endsWith('.FCStd')) acc.push(p);
  }
  return acc;
}
const files = walk(CORPUS);
console.log(`corpus files: ${files.length}`);
const hits = new Map<string, string[]>();
for (const f of files) {
  try {
    const zip = unzipSync(new Uint8Array(readFileSync(f)));
    const xml = zip['Document.xml'] ? strFromU8(zip['Document.xml']!) : '';
    if (!xml) continue;
    const parsed = await parseDocumentXml(xml);
    const types = new Set(parsed.value.objects.filter((o) => FAMILY.test(o.type)).map((o) => o.type));
    if (types.size > 0) hits.set(f, [...types]);
  } catch { /* skip unreadable */ }
}
console.log(`files with Part boolean family objects: ${hits.size}`);
const anchors = ['out/p2r3h-tierh-list.txt', 'out/p2r2-flips4-list.txt', 'out/p2r2-p0-4-list.txt', 'out/p2r2-people-list.txt'];
for (const listPath of anchors) {
  let list: string[];
  try { list = readFileSync(join('C:/my/fcstd-port', listPath), 'utf8').split(/\r?\n/).filter((l) => l.trim() && !l.startsWith('#')).map((l) => l.trim()); } catch { continue; }
  const intersect = [...hits.keys()].filter((f) => list.some((l) => f.replace(/\\/g, '/').endsWith(l.replace(/\\/g, '/'))));
  console.log(`${listPath}: ${intersect.length}/${list.length} files contain family objects`);
  for (const f of intersect.slice(0, 20)) console.log(`   [${hits.get(f)!.join(',')}] ${relative(CORPUS, f)}`);
}
const typeTally = new Map<string, number>();
for (const ts of hits.values()) for (const t of ts) typeTally.set(t, 1 + (typeTally.get(t) ?? 0));
console.log('--- type tally ---');
for (const [t, n] of typeTally) console.log(`${t}: ${n}`);
