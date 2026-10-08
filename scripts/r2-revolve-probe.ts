/**
 * R-2 probe: can the kernel revolve a bolt profile AT ALL, and in which unit?
 *
 * The 411-sample bolt family fails identically at run time
 * (`revolve: CONSTRUCTION_FAILED`) and every sample has the same shape:
 * one `Part::Revolution` over a sketch, `Base=(0,0,0)`, `Axis=(0,0,1)`,
 * `Angle=360`. The emitted call is
 * `cad.revolve(Sketch, { axis:[0,0,1], at:[0,0,0], angle: 2π })`.
 *
 * The unit question is the first thing to settle:
 *   - `occt-wasm` `OcctKernel.revolve(shape, axis, angleRad)` documents RADIANS
 *     (`node_modules/occt-wasm/dist/index.js:281`);
 *   - core `api/revolve.js:136` calls `kernel.revolveVec(handle, at, axis,
 *     (angle * 180) / Math.PI)` — i.e. it converts radians back to DEGREES.
 *
 * If the kernel really wants radians, a full turn arrives as `360` and OCCT is
 * being asked for ~57 revolutions — which is exactly the kind of input that
 * comes back as `construction failed`. This probe tries both units on the real
 * frozen profile and reports which one produces a solid.
 *
 * Usage:
 *   node node_modules/tsx/dist/cli.mjs scripts/r2-revolve-probe.ts <file.fcstd> [...]
 */
import { readFileSync } from 'node:fs';
import { unpackFcstd, memberText } from '../src/unpack.js';
import { parseDocumentXml } from '../src/document.js';
import { shapeBrpFile } from '../src/external-geo.js';
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';

interface ProbeKernel {
  fromBREP(brp: string): unknown;
  makeFace(wire: unknown): unknown;
  makeWire(edges: unknown[]): unknown;
  revolve(shape: unknown, axis: { point: [number, number, number]; direction: [number, number, number] }, angle: number): unknown;
  getSubShapes(shape: unknown, type: 'face' | 'solid' | 'edge' | 'vertex'): unknown[];
  release(shape: unknown): void;
}

const files = process.argv.slice(2);
if (files.length === 0) {
  console.error('usage: r2-revolve-probe.ts <file.fcstd> [...]');
  process.exit(2);
}

const kernel = (await initOcctWasm()) as unknown as ProbeKernel;

for (const file of files) {
  console.log(`\n=== ${file}`);
  const unpacked = unpackFcstd(readFileSync(file));
  if (!unpacked.ok) {
    console.log('  unpack failed:', unpacked.error.message);
    continue;
  }
  const parsed = await parseDocumentXml(memberText(unpacked.value, 'Document.xml') ?? '');
  if (!parsed.ok) {
    console.log('  parse failed:', parsed.error.message);
    continue;
  }
  const doc = parsed.value;
  const rev = doc.objects.find((o) => o.type === 'Part::Revolution');
  if (!rev) {
    console.log('  no Part::Revolution');
    continue;
  }
  const srcName = rev.properties.get('Source')?.children[0]?.attributes['value'];
  const src = doc.objects.find((o) => o.name === srcName);
  const brpFile = src ? shapeBrpFile(src) : undefined;
  if (!brpFile) {
    console.log(`  profile ${srcName} has no frozen Shape`);
    continue;
  }
  const brp = memberText(unpacked.value, brpFile);
  if (!brp) {
    console.log(`  frozen member ${brpFile} missing`);
    continue;
  }
  const counts = (s: unknown) => ({
    face: kernel.getSubShapes(s, 'face').length,
    solid: kernel.getSubShapes(s, 'solid').length,
    edge: kernel.getSubShapes(s, 'edge').length,
  });

  const wire = kernel.fromBREP(brp);
  console.log(`  profile ${srcName} (${src?.type}) from ${brpFile}: ${JSON.stringify(counts(wire))}`);

  // The run-time revolves the FACE the sketch produced, not the sketch's frozen
  // WIRE (a FreeCAD Sketch Shape is a wire). Rebuild the face the way the
  // platform does before asking the same question of the kernel.
  let face: unknown;
  try {
    face = kernel.makeFace(wire);
    console.log(`  makeFace(wire) -> ${JSON.stringify(counts(face))}`);
  } catch (e) {
    console.log(`  makeFace(wire) THREW ${String(e).slice(0, 120)}`);
    continue;
  }

  // ground truth: what FreeCAD actually stored for this revolution
  const resultBrp = shapeBrpFile(rev);
  if (resultBrp) {
    const rb = memberText(unpacked.value, resultBrp);
    if (rb) {
      try {
        console.log(`  frozen result ${resultBrp}: ${JSON.stringify(counts(kernel.fromBREP(rb)))}`);
      } catch (e) {
        console.log(`  frozen result ${resultBrp}: fromBREP threw ${String(e).slice(0, 80)}`);
      }
    }
  }

  const axis = { point: [0, 0, 0] as [number, number, number], direction: [0, 0, 1] as [number, number, number] };
  for (const [label, angle] of [
    ['2*PI — radians (what occt-wasm documents)', Math.PI * 2],
    ['360 — what core passes today', 360],
  ] as [string, number][]) {
    for (const [what, shape] of [['wire', wire], ['face', face]] as [string, unknown][]) {
      try {
        const out = kernel.revolve(shape, axis, angle);
        console.log(`  revolve ${what} angle=${angle} (${label}) -> ok ${JSON.stringify(counts(out))}`);
        kernel.release(out);
      } catch (e) {
        console.log(`  revolve ${what} angle=${angle} (${label}) -> THREW ${String(e).slice(0, 140)}`);
      }
    }
  }
}
