/**
 * P2-R2 recon — subclassify the `gap:no-solid` census bucket (370 shapes):
 * what is the frozen .brp top-level shape actually made of?
 * Per shape: getShapeType + surface/curve composition, bucketed + dumped.
 * Usage: npx tsx scripts/p2r2-nosolid-census.ts [--dump path.tsv]
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { unzipSync, strFromU8 } from 'fflate';
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';
import { isOk } from '@faicad/faijs/api/result';
import { parseDocumentXml } from '../src/document.js';

const CORPUS = 'C:/my/F-cad/FreeCAD-library';
const dumpPath = process.argv[process.argv.indexOf('--dump') + 1] ?? '';

function* walk(dir: string): Generator<string> {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (e.name.endsWith('.FCStd')) yield p;
  }
}

const kernel = (await initOcctWasm()) as {
  fromBREP(text: string): number;
  getShapeType(shape: number): string;
  getSubShapes(shape: number, type: string): number[];
  surfaceType(face: number): string;
  curveType(edge: number): string;
  release(shape: number): void;
};

function surfSet(faces: number[]): string {
  const s = new Set<string>();
  for (const f of faces) s.add(kernel.surfaceType(f));
  return [...s].sort().join('+');
}

function curveSet(edges: number[]): string {
  const s = new Set<string>();
  for (const e of edges) s.add(kernel.curveType(e));
  return [...s].sort().join('+');
}

const buckets = new Map<string, { count: number; samples: string[]; objs: string[] }>();
const dump: string[] = [];
let scanned = 0;
let shapes = 0;

for (const path of walk(CORPUS)) {
  scanned++;
  let zip: Record<string, Uint8Array>;
  try {
    zip = unzipSync(new Uint8Array(readFileSync(path)));
  } catch { continue; }
  const docXml = zip['Document.xml'] ? strFromU8(zip['Document.xml']) : '';
  if (!/"Part::Feature"/.test(docXml)) continue;
  const parsed = await parseDocumentXml(docXml);
  if (!isOk(parsed)) continue;
  for (const obj of parsed.value.objects) {
    if (obj.type !== 'Part::Feature') continue;
    const shapeFile = obj.properties.get('Shape')?.children[0]?.attributes['file'];
    if (!shapeFile || !/\.brp$/.test(shapeFile)) continue;
    const text = zip[shapeFile] ? strFromU8(zip[shapeFile]) : '';
    if (!text) continue;
    let handle: number;
    try {
      handle = kernel.fromBREP(text);
    } catch { continue; }
    if (!handle) continue;
    let solids: number[] = [];
    try {
      solids = kernel.getSubShapes(handle, 'solid');
    } catch { /* keep [] */ }
    if (solids.length > 0) { kernel.release(handle); continue; }
    shapes++;
    const rel = path.replace(CORPUS + '/', '');
    let key = 'unknown';
    try {
      const top = kernel.getShapeType(handle);
      if (top === 'face') {
        key = `face:${surfSet([handle])}`;
      } else if (top === 'shell') {
        const faces = kernel.getSubShapes(handle, 'face');
        key = `shell[${faces.length}]:${surfSet(faces)}`;
      } else if (top === 'wire') {
        const edges = kernel.getSubShapes(handle, 'edge');
        key = `wire[${edges.length}]:${curveSet(edges)}`;
      } else if (top === 'edge') {
        key = `edge:${kernel.curveType(handle)}`;
      } else if (top === 'vertex') {
        key = 'vertex';
      } else if (top === 'compound' || top === 'compsolid') {
        const faces = kernel.getSubShapes(handle, 'face');
        const shells = kernel.getSubShapes(handle, 'shell');
        const wires = kernel.getSubShapes(handle, 'wire');
        const edges = kernel.getSubShapes(handle, 'edge');
        const verts = kernel.getSubShapes(handle, 'vertex');
        key = `${top}[f${faces.length}/sh${shells.length}/w${wires.length}/e${edges.length}/v${verts.length}]`;
        if (faces.length > 0) key += `:${surfSet(faces)}`;
        else if (wires.length > 0) key += `:wire`;
        else if (edges.length > 0) key += `:${curveSet(edges)}`;
      } else {
        key = `top:${top}`;
      }
    } catch (e) {
      key = `ERR:${(e as Error).message.slice(0, 40)}`;
    }
    const b = buckets.get(key) ?? { count: 0, samples: [], objs: [] };
    b.count++;
    if (b.samples.length < 8) b.samples.push(`${rel} :: ${obj.name}`);
    b.objs.push(`${rel}\t${obj.name}`);
    buckets.set(key, b);
    dump.push(`${key}\t${rel}\t${obj.name}`);
    kernel.release(handle);
  }
}

console.log(`scanned=${scanned} no-solid shapes=${shapes}`);
if (dumpPath) {
  writeFileSync(dumpPath, dump.join('\n'), 'utf8');
  console.log(`dumped ${dump.length} entries to ${dumpPath}`);
}
for (const [k, v] of [...buckets].sort((a, b) => b[1].count - a[1].count)) {
  console.log(`${v.count}\t${k}`);
  for (const s of v.samples.slice(0, 3)) console.log(`    ${s}`);
}
