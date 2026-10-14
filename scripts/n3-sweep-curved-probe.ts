/**
 * N-3 步骤 2 实证探针 v2：曲线（螺旋）脊柱上暴露 frenet 差异。
 *
 * v1（折线脊柱）结论：A/B/C/D 体积/包围盒/面数全等——折线的直段上 Frenet 与
 * fixed 帧重合，指标太钝。但 kernel 侧已实锤基础 sweep 硬编码
 * `sweepPipeShell(w, sp, false, false)`（frenet=false，sweepFns.js:234），
 * 而 FreeCAD 默认 Mode=Frenet 是 `SetMode(true)`。本探针换螺旋脊柱
 * （曲率+挠率连续），Frenet 帧会持续旋转截面、fixed 不会 ⇒ 差异必须可见。
 *
 * 判定：
 *   A（基础零选项）≈ D（fixed）且 A ≉ B（frenet:true）
 *     ⇒ 基础 sweep 的内核缺省朝向 == fixed，**不是** FreeCAD 的 Frenet 默认
 *        ⇒ 默认路径（Mode=Frenet）必须发 `cad.sweepAdvanced(..., { frenet: true })`，
 *           发零选项基础 sweep 就是静默丢选项（违反铁律）。
 *
 * 用法：node node_modules/tsx/dist/cli.mjs scripts/n3-sweep-curved-probe.ts
 */
import { CadRuntime } from '@faicad/faijs/cad-runtime/runtime';
import type { HostPorts } from '@faicad/faijs/cad-runtime/ports';
import { asPartName } from '@faicad/faijs/identity';
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';
import { createApiNamespace } from '@faicad/faijs';
import { mergeSketchNamespace, installSketchSolver } from '@faicad/faijs-sketch';
import { createNodePlanegcsSolver } from '@faicad/faijs-sketch/node';
import { getBrepApi } from '@faicad/faijs/brep/handle-bridge';
import { brepOf } from '@faicad/faijs/shape';

installSketchSolver(createNodePlanegcsSolver);
const CAD_NS = mergeSketchNamespace(createApiNamespace()) as Record<string, unknown>;

await initOcctWasm();
// GOTCHA: getBrepApi() throws until the runtime has executed once (backends
// are configured on first run) — acquire lazily.
let kernel: ReturnType<typeof getBrepApi> | undefined;
const kern = () => {
  if (!kernel) kernel = getBrepApi();
  return kernel;
};

/** 8×8 方截面，放在螺旋起点 (20,0,0) 的 XY 平面内。 */
const SECTION = `cad.profile({ contours: [{ segments: [
  { kind: 'line', x1: 16, y1: -4, x2: 24, y2: -4 },
  { kind: 'line', x1: 24, y1: -4, x2: 24, y2: 4 },
  { kind: 'line', x1: 24, y1: 4, x2: 16, y2: 4 },
  { kind: 'line', x1: 16, y1: 4, x2: 16, y2: -4 },
] }] })`;

/** 螺旋脊柱：半径 20、节距 15、1.5 圈——起点 (20,0,0)，与截面同平面。 */
const SPINE = `cad.helix({ radius: 20, pitch: 15, turns: 1.5, axis: [0,0,1], origin: [0,0,0] })`;

/** 非平面折线脊柱（带转角——exercises transitionMode）。 */
const SPINE_BENT = `cad.wire([[0,0,0],[0,0,20],[12,8,35],[12,8,50]])`;

const VARIANTS: Array<{ name: string; call: string; spine?: string }> = [
  { name: 'A basic zero-opt', call: 'cad.sweep(sec, path)' },
  { name: 'B adv frenet:true', call: 'cad.sweepAdvanced(sec, path, { frenet: true })' },
  { name: 'D adv orientation:fixed', call: "cad.sweepAdvanced(sec, path, { orientation: 'fixed' })" },
  // N-3 新发射形式（sweepFull 路径）：Frenet 必须走 orientation，因为
  // toSweepFullOptions 只映射 orientation 不映射 frenet（sweepFns.js:157-158）。
  { name: 'G adv orientation:frenet+rightCorner', call: "cad.sweepAdvanced(sec, path, { orientation: 'frenet', transitionMode: 'rightCorner' })", spine: SPINE_BENT },
  { name: 'H adv rightCorner (frenet absent)', call: "cad.sweepAdvanced(sec, path, { transitionMode: 'rightCorner' })", spine: SPINE_BENT },
  { name: 'I adv orientation:frenet+roundCorner', call: "cad.sweepAdvanced(sec, path, { orientation: 'frenet', transitionMode: 'roundCorner' })", spine: SPINE_BENT },
];

async function runOne(name: string, call: string, spineOverride?: string): Promise<void> {
  const code = `
let sec = ${SECTION};
let path = ${spineOverride ?? SPINE};
let p = ${call};
`;
  const ports = { events: { emit: () => {} } } as HostPorts;
  const rt = new CadRuntime(ports, 'brep', { cad: CAD_NS as never });
  const result = await rt.execute(code);
  if (result.failedAt) {
    console.log(`${name.padEnd(28)} FAILED at ${result.failedAt.callee}: ${result.failedAt.message}`);
    return;
  }
  const shape = result.outputs.get(asPartName('p'));
  if (!shape) {
    console.log(`${name.padEnd(28)} no output 'p'; have ${[...result.outputs.keys()].join(',')}`);
    return;
  }
  const k = kern();
  const h = brepOf(shape as object) as Parameters<typeof k.getVolume>[0];
  const vol = k.getVolume(h);
  const bb = k.getBoundingBox(h);
  const faces = k.getSubShapes(h, 'face').length;
  const verts = k.getSubShapes(h, 'vertex').length;
  console.log(
    `${name.padEnd(28)} vol=${vol.toFixed(3).padStart(11)} faces=${String(faces).padStart(3)} verts=${String(verts).padStart(3)} ` +
    `bbox=[${bb.xmin.toFixed(2)},${bb.xmax.toFixed(2)}]×[${bb.ymin.toFixed(2)},${bb.ymax.toFixed(2)}]×[${bb.zmin.toFixed(2)},${bb.zmax.toFixed(2)}]`,
  );
}

console.log('=== N-3 sweep curved-spine probe (helix spine + bent-polyline sweepFull forms) ===');
for (const v of VARIANTS) await runOne(v.name, v.call, v.spine);
