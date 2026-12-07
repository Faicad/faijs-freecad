/**
 * N-4.3 probe (2026-10-15): does `cad.extrude(profile, { length, normal })`
 * (the plane-framed form codegen.ts:816 emits for parametric sketches on a
 * rotated plane) keep the face-role lineage that `edgeRef` needs?
 *
 * Trigger: the legacy-`Sketch`-property fix (113 products) unblocked
 * 2-5inch-Disk-Drive-7mm-SATA end-to-end, but its chamfer now RUN-FAILs with
 *   `edgeRef: adjacent face ordinal 8 has no role lineage`
 * on `Pad001 = cad.extrude(Sketch004, { length: 5, normal: [-1,0,0] })`.
 * A successful fingerprint remap says nothing about adjacent-face roles — if
 * the {length,normal} form (normal != +Z ⇒ a rotation inside the op) drops the
 * role table, that is a STATIC, decidable emission condition.
 *
 * Variants (same 10x10 square profile, same 1mm chamfer on edge 4):
 *   A  plane normal [0,0,1]  + {length, normal:[0,0,1]}   (no rotation)
 *   B  plane normal [-1,0,0] + {length, normal:[-1,0,0]}  (90° rotation)
 *   C  no plane frame        + vector [0,0,5]             (legacy control)
 *   D  plane normal [0,0,1]  + vector [0,0,5]            (plane + vector)
 *
 * Usage: node node_modules/tsx/dist/cli.mjs scripts/n4-extrude-normal-probe.ts
 */
import { createRuntime } from '@faicad/faijs/cad-runtime/runtime';
import type { HostPorts } from '@faicad/faijs/cad-runtime/ports';
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';
import { setSketchSolverInitFn } from '@faicad/faijs/sketch';
import { createNodePlanegcsSolver } from '@faicad/faijs/sketch/node';

setSketchSolverInitFn(createNodePlanegcsSolver);
await initOcctWasm();

const SQUARE = (plane?: string) => `cad.createSketch({ geoms: [
  { kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },
  { kind: 'line', x1: 10, y1: 0, x2: 10, y2: 10 },
  { kind: 'line', x1: 10, y1: 10, x2: 0, y2: 10 },
  { kind: 'line', x1: 0, y1: 10, x2: 0, y2: 0 },
]${plane ? `, plane: ${plane}` : ''} })`;

const PLANE_Z = `{ origin: [0,0,0], normal: [0,0,1], xAxis: [1,0,0] }`;
const PLANE_NEGX = `{ origin: [0,0,0], normal: [-1,0,0], xAxis: [0,0,1] }`;

const VARIANTS: Array<{ name: string; code: string }> = [
  {
    name: 'A plane +Z, {length,normal:+Z}',
    code: `let sk = ${SQUARE(PLANE_Z)};
let pad = cad.extrude(sk, { length: 5, normal: [0,0,1] });
let ch = cad.chamfer(pad, { edges: [cad.edgeRef(pad, 4)], size: 1 });`,
  },
  {
    name: 'B plane -X, {length,normal:-X}',
    code: `let sk = ${SQUARE(PLANE_NEGX)};
let pad = cad.extrude(sk, { length: 5, normal: [-1,0,0] });
let ch = cad.chamfer(pad, { edges: [cad.edgeRef(pad, 4)], size: 1 });`,
  },
  {
    name: 'C no plane, vector [0,0,5]',
    code: `let sk = ${SQUARE()};
let pad = cad.extrude(sk, [0,0,5]);
let ch = cad.chamfer(pad, { edges: [cad.edgeRef(pad, 4)], size: 1 });`,
  },
  {
    name: 'D plane +Z, vector [0,0,5]',
    code: `let sk = ${SQUARE(PLANE_Z)};
let pad = cad.extrude(sk, [0,0,5]);
let ch = cad.chamfer(pad, { edges: [cad.edgeRef(pad, 4)], size: 1 });`,
  },
];

for (const v of VARIANTS) {
  const ports = { events: { emit: () => {} } } as HostPorts;
  const rt = createRuntime(ports, 'brep');
  try {
    const r = await rt.execute(v.code);
    const terminal = r.terminals?.[0];
    console.log(`${v.name}: OK  terminals=${r.terminals?.length ?? 0} name=${terminal?.name ?? '-'}`);
  } catch (e) {
    console.log(`${v.name}: THROW ${String(e).slice(0, 160)}`);
  }
}
