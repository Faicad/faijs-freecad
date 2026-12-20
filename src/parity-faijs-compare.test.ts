/**
 * 第二判据通道回归锚（2026-12-20）：`@faicad/faijs/node` 的 compareStepBuffers。
 *
 * 背景：parity 主判据（scripts/parity-judge-fc.py，FreeCAD 侧）只看聚合不变量
 * （volume/area/bbox/com/solids）。两个件可以总量全对、却在 solid 级错位；主判据
 * 说不出是哪一件错、错多少。faijs 0.51.x 的 compare API（WP-01 多实体逐实体配对布尔、
 * WP-10 单实体明细、WP-07 结构化诊断）正好补这一层，scripts/p1-parity-compare.ts
 * 把它接成并行审计通道。
 *
 * 本文件是那条通道的最小回归锚：不依赖外部语料，用合成 .fai.js 模型经 cliRun 生成
 * STEP，再断言比较结论与逐实体配对行为。
 *
 * GOTCHA：compareStepBuffers 内部自行 initOcctWasm（Node 从 node_modules 解析 WASM），
 * 所以这里不需要也不能手工注入 kernel——传 buffer 即可。
 */
import { describe, it, expect, afterAll } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { cliRun, compareStepBuffers } from '@faicad/faijs/node';

const tmpRoot = mkdtempSync(join(tmpdir(), 'faijs-freecad-parity-compare-'));

afterAll(() => {
  rmSync(tmpRoot, { recursive: true, force: true });
});

/** 跑一个 .fai.js 模型并取回它导出的 STEP 字节。 */
async function stepOf(name: string, src: string): Promise<Uint8Array> {
  const model = join(tmpRoot, `${name}.fai.js`);
  writeFileSync(model, src);
  const out = join(tmpRoot, `${name}.step`);
  const run = await cliRun(model, out, { projectRoot: tmpRoot });
  expect(run.ok, `cliRun failed for ${name}: ${String((run as { error?: unknown }).error ?? '')}`).toBe(true);
  return readFileSync(out);
}

const BOX_AT_ORIGIN = `const part = cad.box(20, 10, 5, { pnt: [0, 0, 0] })`;
const BOX_SHIFTED = `const part = cad.box(20, 10, 5, { pnt: [5, 0, 0] })`;
// 两件独立实体组成的装配：顺序不同即「同一装配的另一种合法导出」。
// GOTCHA：`cad.compound` 的成员走**对象形参** `{ members: [...] }`（转换器
// codegen.ts 的发射口径）；写成位置数组 `cad.compound([a, b])` 不会报错，但
// 导出的是空 COMPOUND（实测 STEP 只剩一个没有 representation item 的壳）——
// 建模时别踩。
const ASSY_AB =
  `const a = cad.box(20, 10, 5, { pnt: [0, 0, 0] })\n`
  + `const b = cad.cylinder(4, 12, { pnt: [0, 0, 0] })\n`
  + `const asm = cad.compound({ members: [a, b] })`;
const ASSY_BA =
  `const a = cad.box(20, 10, 5, { pnt: [0, 0, 0] })\n`
  + `const b = cad.cylinder(4, 12, { pnt: [0, 0, 0] })\n`
  + `const asm = cad.compound({ members: [b, a] })`;

describe('faijs compareStepBuffers 作为 parity 第二判据通道', () => {
  it('相同几何判等价，且带布尔信任等级（grade=OK）', async () => {
    const a = await stepOf('box-a', BOX_AT_ORIGIN);
    const b = await stepOf('box-b', BOX_AT_ORIGIN);
    const r = await compareStepBuffers({ data: a, label: 'a' }, { data: b, label: 'b' }, { booleanMode: 'paired' });

    expect(r.equivalent, `details=${JSON.stringify(r.details)}`).toBe(true);
    // WP-07：布尔证据必须给出结构化等级，而不是只有一个 bool。
    expect(r.booleanDiff.diagnostics?.grade).toBe('OK');
    expect(r.booleanDiff.status ?? 'measured').toBe('measured');
    expect(r.topology.a.solids).toBe(1);
    expect(r.volume.diffPct).toBeLessThan(1e-6);
  });

  it('平移 5mm 判不等价（远超默认 1e-4 线性容差）', async () => {
    const a = await stepOf('box-o', BOX_AT_ORIGIN);
    const b = await stepOf('box-s', BOX_SHIFTED);
    const r = await compareStepBuffers({ data: a, label: 'a' }, { data: b, label: 'b' }, { booleanMode: 'paired' });

    expect(r.equivalent).toBe(false);
    expect(r.booleanDiff.diagnostics?.grade).toBe('DIVERGENT');
    expect(r.bbox.maxDiff).toBeGreaterThanOrEqual(5);
  });

  it('多实体装配有逐实体配对明细，且不随成员顺序改变结论（WP-01）', async () => {
    const ab = await stepOf('assy-ab', ASSY_AB);
    const ba = await stepOf('assy-ba', ASSY_BA);
    const r = await compareStepBuffers({ data: ab, label: 'ab' }, { data: ba, label: 'ba' }, { booleanMode: 'paired', solidDetails: true });

    expect(r.equivalent, `details=${JSON.stringify(r.details)}`).toBe(true);
    expect(r.topology.a.solids).toBe(2);
    expect(r.topology.b.solids).toBe(2);
    // WP-10：多实体输入必须给出逐实体配对明细，且两侧 1:1 对上。
    expect(r.solidDetails).toBeDefined();
    expect(r.solidDetails).toHaveLength(2);
    expect(r.solidDetails!.every((s) => s.matched)).toBe(true);
    expect(new Set(r.solidDetails!.map((s) => s.aIndex))).toEqual(new Set([0, 1]));
    expect(new Set(r.solidDetails!.map((s) => s.bIndex))).toEqual(new Set([0, 1]));
    expect(r.solidDetails!.every((s) => (s.centerDistance ?? Infinity) < 1e-6)).toBe(true);
  });

  it('丢一件的装配判不等价，并在明细里留下未配对项', async () => {
    const both = await stepOf('assy-two', ASSY_AB);
    const one = await stepOf('assy-one', BOX_AT_ORIGIN);
    const r = await compareStepBuffers({ data: both, label: 'two' }, { data: one, label: 'one' }, { booleanMode: 'paired', solidDetails: true });

    expect(r.equivalent).toBe(false);
    expect(r.topology.a.solids).toBe(2);
    expect(r.topology.b.solids).toBe(1);
    expect(r.solidDetails).toBeDefined();
    // 配对是 1:1 的贪心/质心匹配：必然出现 bIndex=null 的未配对项，
    // 这正是「总量对不上」之外的定位信息。
    expect(r.solidDetails!.some((s) => !s.matched || s.bIndex === null)).toBe(true);
  });
});
