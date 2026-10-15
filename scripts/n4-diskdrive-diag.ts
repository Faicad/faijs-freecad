/**
 * N-4.3 diagnostic (2026-10-15): 2-5inch-Disk-Drive-7mm-SATA — after the
 * legacy-`Sketch`-property fix the product converts end-to-end but the chamfer
 * RUN-FAILs with `edgeRef: adjacent face ordinal 8 has no role lineage`.
 *
 * This script compares the two ordinal domains the remap bridges:
 *   FROZEN  : Pad001.Shape.brp edges (what FCStd EdgeN anchors on)
 *   RUNTIME : the emitted `cad.extrude(Sketch004, {length, normal})` result
 * and prints the remap the converter computed, so a domain divergence (or a
 * mapped ordinal whose adjacent faces lost role lineage) is visible.
 *
 * Usage: node node_modules/tsx/dist/cli.mjs scripts/n4-diskdrive-diag.ts
 */
import { readFileSync } from 'node:fs';
import { unzipSync, strFromU8 } from 'fflate';
import { convertFcstdFile } from '../src/convert.js';
import { unpackFcstd, memberText } from '../src/unpack.js';
import { parseDocumentXml } from '../src/document.js';
import { isOk } from '@faicad/faijs/api/result';
import { createRuntime } from '@faicad/faijs/cad-runtime/runtime';
import type { HostPorts } from '@faicad/faijs/cad-runtime/ports';
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';
import { getBrepApi } from '@faicad/faijs/brep/handle-bridge';

const REL = 'Computing/Storage/HDD/2-5inch-Disk-Drive-7mm-SATA.fcstd';
await initOcctWasm();

// GOTCHA (same as n3-sweep-default-probe): getBrepApi() throws until the
// runtime has executed at least once — execute a no-op first.
const warmPorts = { events: { emit: () => {} } } as HostPorts;
await createRuntime(warmPorts, 'brep').execute('const warmup = 1;');
const kernel = getBrepApi() as unknown as {
  fromBREP: (s: string) => unknown;
  getSubShapes: (s: unknown, t: string) => unknown[];
  vertexPosition: (v: unknown) => { x: number; y: number; z: number };
  isSame: (a: unknown, b: unknown) => boolean;
};
// ---- 1. frozen domain: Pad001.Shape.brp edges + fingerprints ----
const raw = new Uint8Array(readFileSync(`D:/Faicad/FreeCAD-library/${REL}`));
const unpacked = unpackFcstd(raw);
if (!isOk(unpacked)) throw new Error('unpack failed');
const doc = await parseDocumentXml(memberText(unpacked.value, 'Document.xml')!);
if (!isOk(doc)) throw new Error('parse failed');
const pad001 = doc.value.objects.find((o) => o.name === 'Pad001')!;
const brpFile = pad001.properties.get('Shape')?.children[0]?.attributes['file'];
console.log(`Pad001 frozen Shape member: ${brpFile}`);
const frozenShape = kernel.fromBREP(memberText(unpacked.value, brpFile!)!);
const frozenEdges = kernel.getSubShapes(frozenShape, 'edge');
const fpOf = (h: unknown): string => {
  const vs = kernel.getSubShapes(h, 'vertex').map((v) => {
    const p = kernel.vertexPosition(v);
    return `${p.x.toFixed(4)},${p.y.toFixed(4)},${p.z.toFixed(4)}`;
  });
  return `[${vs.sort().join(' | ')}]`;
};
console.log(`FROZEN Pad001: ${frozenEdges.length} edges, ${kernel.getSubShapes(frozenShape, 'face').length} faces`);
frozenEdges.forEach((h, i) => console.log(`  frozen Edge${i + 1}: ${fpOf(h)}`));

// ---- 1b. frozen Sketch004 face (the replay profile source) ----
const sketch004 = doc.value.objects.find((o) => o.name === 'Sketch004')!;
const skBrp = sketch004.properties.get('Shape')?.children[0]?.attributes['file'];
const skShape = kernel.fromBREP(memberText(unpacked.value, skBrp!)!);
console.log(`FROZEN Sketch004 (${skBrp}): ${kernel.getSubShapes(skShape, 'edge').length} edges, ${kernel.getSubShapes(skShape, 'face').length} faces`);

// ---- 2. runtime domain: execute the emitted prefix up to Pad001 ----
const summary = await convertFcstdFile(`D:/Faicad/FreeCAD-library/${REL}`);
if (!summary.ok || !summary.zip) throw new Error(`convert failed: ${JSON.stringify(summary.gaps)}`);
const members = unzipSync(summary.zip);
const src = strFromU8(members[Object.keys(members).find((n) => n.endsWith('main.fai.js'))!]!);
const lines = src.split('\n');
// keep statements up to and including Pad001 (the line that starts `let Pad001`)
const cut = lines.findIndex((l) => l.startsWith('let Pad001 '));
const prefix = lines.slice(0, cut + 1).join('\n');
console.log(`\n--- executing ${cut + 1} lines (up to Pad001) ---`);
const zipMembers = unzipSync(summary.zip instanceof Uint8Array ? summary.zip : new Uint8Array(summary.zip as ArrayBuffer));
const assetBytes = (key: string): ArrayBuffer => {
  const m = zipMembers[`freecad/${key}.brp`] ?? zipMembers[`${key}.brp`];
  if (!m) throw new Error(`asset ${key} not in zip`);
  return m.buffer.slice(m.byteOffset, m.byteOffset + m.byteLength) as ArrayBuffer;
};
const ports = {
  events: { emit: () => {} },
  assets: {
    resolveByKey: async (key: string) => ({ bytes: assetBytes(key), format: 'brep' }),
    resolveFile: async () => new ArrayBuffer(0),
    resolveUrl: async () => new ArrayBuffer(0),
  },
} as unknown as HostPorts;
const rt = createRuntime(ports, 'brep');
const res = await rt.execute(prefix) as unknown as {
  outputs: Map<string, unknown>;
  brepSolids?: Map<string, { solid: unknown; kernel: { getSubShapes: (s: unknown, t: string) => unknown[] } }>;
  topology?: Map<string, unknown>;
  failedAt?: { message: string };
};
if (res.failedAt) throw new Error(`prefix failed: ${res.failedAt.message}`);
const entry = res.brepSolids?.get('Pad001');
if (!entry) throw new Error('Pad001 not in brepSolids');
const pad = entry.solid;
const k2 = entry.kernel as unknown as {
  getSubShapes: (s: unknown, t: string) => unknown[];
  vertexPosition: (v: unknown) => { x: number; y: number; z: number };
};
const rtEdges = k2.getSubShapes(pad, 'edge');
console.log(`RUNTIME Pad001: ${rtEdges.length} edges, ${k2.getSubShapes(pad, 'face').length} faces`);
rtEdges.forEach((h, i) => console.log(`  runtime edge ${i + 1}: ${fpOf(h)}`));

// topology named rows (face roles) if present
const topo = res.topology?.get('Pad001') as { faces?: Array<{ ordinal: number; role?: string }> } | undefined;
if (topo?.faces) {
  const noRole = topo.faces.filter((f) => !f.role);
  console.log(`RUNTIME Pad001 topology faces: ${topo.faces.length}, without role: ${noRole.length}`
    + (noRole.length ? ` (ordinals ${noRole.map((f) => f.ordinal).join(',')})` : ''));
} else {
  console.log('RUNTIME Pad001 topology: not exposed');
}

// ---- 3. frozen-vs-runtime fingerprint correspondence ----
const frozenFps = frozenEdges.map(fpOf);
const rtFps = rtEdges.map(fpOf);
const matched = frozenFps.filter((f) => rtFps.includes(f)).length;
console.log(`\nfrozen edges with a unique runtime fingerprint twin: ${matched}/${frozenFps.length}`);

// ---- 4. the remap the converter computed for the chamfer ----
import { computeEdgeOrdinalRemap } from '../src/edge-remap.js';
const chamfer = doc.value.objects.find((o) => o.type === 'Part::Chamfer' || o.type === 'PartDesign::Chamfer')!;
const baseEl = chamfer.properties.get('Base')!.children[0]!;
const baseName = baseEl.attributes['value'];
const subs = (baseEl.children ?? []).map((c) => c.attributes['value']).filter(Boolean);
console.log(`\nchamfer ${chamfer.name}: Base=${baseName} subs=[${subs.join(', ')}]`);
const remap = await computeEdgeOrdinalRemap({
  kernel: kernel as never,
  doc: doc.value,
  archive: unpacked.value,
  chainFeatureNames: [baseName!],
  baseFeatureName: baseName!,
  baseBrpFile: brpFile!,
  looseTreeRoot: baseName!,
  only: subs.map((s) => Number(/^Edge(\d+)$/.exec(s)?.[1])).filter((n) => Number.isFinite(n)),
});
if (remap.ok) {
  console.log(`remap OK: ${[...remap.map.entries()].map(([f, r]) => `Edge${f}->${r}`).join(' ')}`);
} else {
  console.log(`remap FAIL: ${remap.reason}`);
}
// does the base feature itself have a BaseFeature (loose PartDesign chain)?
const padBase = pad001.properties.get('BaseFeature')?.children[0]?.attributes['value'];
console.log(`Pad001 BaseFeature link: ${padBase ?? '(none — chain head)'}`);
