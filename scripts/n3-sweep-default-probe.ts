/**
 * N-3 步骤 2 实证探针：0.33.2 基础 `cad.sweep`（零选项）的行为是否等于
 * FreeCAD 的 Frenet 默认。
 *
 * 背景（审计 §2.5 / 计划 §3）：`cad.sweep(profile, spine)` 选项集已清空，
 * 现有发射 `cad.sweep(..., { frenet: true })` 的选项被 op 层静默忽略。
 * 分流决策需要一颗钉子：**内核缺省朝向 == FreeCAD Frenet 默认吗？**
 *   - 若相等 ⇒ Mode=Frenet + Transition=默认 的产品可安全发零选项基础 sweep；
 *   - 若不等 ⇒ 默认路径必须改发 `cad.sweepAdvanced(..., { frenet: true })`。
 *
 * 方法：同一非平面脊柱（3D 弯折，含挠率）+ 同一 8×8 方截面，跑四个变体，
 * 比体积 / 包围盒 / 面数：
 *   A  cad.sweep(section, path)                            零选项基础（现状内核行为）
 *   B  cad.sweepAdvanced(section, path, { frenet: true })   FreeCAD Frenet 默认
 *   C  cad.sweepAdvanced(section, path, { transitionMode: 'transformed' })
 *   D  cad.sweepAdvanced(section, path, { orientation: 'fixed' })  Binormal 参考
 * 另跑一条直脊柱对照，验证harness本身。
 *
 * 用法：node node_modules/tsx/dist/cli.mjs scripts/n3-sweep-default-probe.ts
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
// GOTCHA: `getBrepApi()` throws "backends not configured" until the runtime
// has executed at least once (CadRuntime configures backends on first run) —
// probe-d2-faces.ts likewise acquires the kernel only AFTER rt.execute.
let kernel: ReturnType<typeof getBrepApi> | undefined;
const kern = () => {
  if (!kernel) kernel = getBrepApi();
  return kernel;
};

const SECTION = `cad.profile({ contours: [{ segments: [
  { kind: 'line', x1: -4, y1: -4, x2: 4, y2: -4 },
  { kind: 'line', x1: 4, y1: -4, x2: 4, y2: 4 },
  { kind: 'line', x1: 4, y1: 4, x2: -4, y2: 4 },
  { kind: 'line', x1: -4, y1: 4, x2: -4, y2: -4 },
] }] })`;

/** 非平面脊柱：先 +Z，再弯 +X/+Y，再 +Z——含挠率，Frenet 与 fixed 帧在此必然分叉。 */
const SPINE_3D = `cad.wire([[0,0,0],[0,0,20],[12,8,35],[12,8,50]])`;
/** 直脊柱对照。 */
const SPINE_STRAIGHT = `cad.wire([[0,0,0],[0,0,50]])`;

const VARIANTS: Array<{ name: string; spine: string; call: string }> = [
  { name: 'A basic zero-opt', spine: SPINE_3D, call: 'cad.sweep(sec, path)' },
  { name: 'B adv frenet:true', spine: SPINE_3D, call: 'cad.sweepAdvanced(sec, path, { frenet: true })' },
  { name: 'C adv transition:transformed', spine: SPINE_3D, call: "cad.sweepAdvanced(sec, path, { transitionMode: 'transformed' })" },
  { name: 'D adv orientation:fixed', spine: SPINE_3D, call: "cad.sweepAdvanced(sec, path, { orientation: 'fixed' })" },
  { name: 'E basic zero-opt (straight)', spine: SPINE_STRAIGHT, call: 'cad.sweep(sec, path)' },
  { name: 'F adv frenet:true (straight)', spine: SPINE_STRAIGHT, call: 'cad.sweepAdvanced(sec, path, { frenet: true })' },
];

async function runOne(name: string, spineExpr: string, call: string): Promise<void> {
  const code = `
let sec = ${SECTION};
let path = ${spineExpr};
let p = ${call};
`;
  const ports = { events: { emit: () => {} } } as HostPorts;
  const rt = new CadRuntime(ports, 'brep', { cad: CAD_NS as never });
  const result = await rt.execute(code);
  if (result.failedAt) {
    console.log(`${name.padEnd(30)} FAILED at ${result.failedAt.callee}: ${result.failedAt.message}`);
    return;
  }
  const shape = result.outputs.get(asPartName('p'));
  if (!shape) {
    console.log(`${name.padEnd(30)} no output 'p'; have ${[...result.outputs.keys()].join(',')}`);
    return;
  }
  const h = brepOf(shape as object) as Parameters<ReturnType<typeof getBrepApi>['getVolume']>[0];
  const k = kern();
  const vol = k.getVolume(h);
  const bb = k.getBoundingBox(h);
  const faces = k.getSubShapes(h, 'face').length;
  const solids = k.getSubShapes(h, 'solid').length;
  console.log(
    `${name.padEnd(30)} vol=${vol.toFixed(4).padStart(12)} faces=${String(faces).padStart(3)} solids=${solids} ` +
    `bbox=[${bb.xmin.toFixed(2)},${bb.xmax.toFixed(2)}]×[${bb.ymin.toFixed(2)},${bb.ymax.toFixed(2)}]×[${bb.zmin.toFixed(2)},${bb.zmax.toFixed(2)}]`,
  );
}

console.log('=== N-3 sweep default-behavior probe (non-planar spine) ===');
for (const v of VARIANTS) await runOne(v.name, v.spine, v.call);
console.log('=== decision rule ===');
console.log('  A ≈ B  ⇒ 基础零选项 == FreeCAD Frenet 默认 ⇒ 默认路径可发零选项 cad.sweep');
console.log('  A ≉ B  ⇒ 默认路径必须发 cad.sweepAdvanced({ frenet: true })');
