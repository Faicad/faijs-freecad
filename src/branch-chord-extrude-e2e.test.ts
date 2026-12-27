/**
 * 分叉弦「整组保留 + 挤出融合」回归锚（2026-12-27，bench 805633）。
 *
 * 缺陷链：805633 的 Sketch 有两条 40mm 长弦（x=±20 / y=+20 方向的外框边），
 * 两端度数 ≥3，被旧的纯拓扑启发式 `markBranchChordsConstruction` 误标
 * construction ⇒ 轮廓断裂，Extrude0 只剩 4433.84 mm³（真值 Pad 9911.785785）
 * 并碎成多 solid；后续切割把碎片切散 ⇒ 终态 8 solids / 2488.34 vs truth
 * 1 solid / 3803.79（缺料 1315.45）。
 *
 * 修复（codegen.ts）：① 判定加拓扑安全门——整组候选移除后须「连通分量数不
 * 变且无奇数度顶点」，否则整组保留（kept）；② kept 草图的 `cad.extrude`
 * 标记 fuseChildren，lower/lowerBody 在挤出后立即把共面贴合的子 solid
 * union 成单实体（FC Body AllowMultiSolid=false 语义）。
 *
 * 本测试钉死端到端契约：转换产物含融合链、草图几何无 construction 误标、
 * cliRun 结果恰 1 solid 且体积命中真值。
 */
import { describe, it, expect, afterAll } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readZipEntries } from '@faicad/faijs/io/zip';
import { cliRun } from '@faicad/faijs/node';
import { importStepToMesh, initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';
import { convertFcstdFile } from './convert.js';

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(here, '..', 'fixtures', 'bench', 'freecad-805633e8a2_reference.FCStd');
/** parity judge 实测真值（truth step 0053-322393ec.step，2026-12-27）。 */
const TRUTH_VOLUME = 3803.787324662456;

const tmpRoot = mkdtempSync(join(tmpdir(), 'faijs-freecad-branch-chord-'));
afterAll(() => {
  rmSync(tmpRoot, { recursive: true, force: true });
});

describe('分叉弦保留草图（bench 805633）', () => {
  it('转换含挤出融合链、cliRun 得单 solid 且体积命中真值', async () => {
    const summary = await convertFcstdFile(FIXTURE);
    expect(summary.error).toBeUndefined();
    expect(summary.gaps, `gaps: ${JSON.stringify(summary.gaps)}`).toEqual([]);
    expect(summary.ok).toBe(true);

    const zip = summary.zip;
    expect(zip, 'gap-free conversion must emit a container').toBeDefined();
    const members = readZipEntries(zip!);
    const bodyCode = new TextDecoder().decode(members.get('model/Body.faijs')!);

    // ① 外框长弦不得再被误标 construction（旧缺陷的直接证据）。
    const sketchLine = bodyCode.split('\n').find((l) => l.startsWith('let Sketch = cad.createSketch'))!;
    expect(sketchLine).not.toContain('"construction":true');

    // ② Extrude0 走融合链：原始产物 __raw + 扁平子-solid union 链。
    expect(bodyCode).toContain('let Extrude0__raw = cad.extrude(Sketch,');
    expect(bodyCode).toContain('fuse children: branch-chord sketch extrude -> single fused solid');
    expect(bodyCode).toContain('let Extrude0__fc_members = cad.childShapes(Extrude0__raw);');

    // ③ 执行：STEP 回读恰 1 solid，体积命中真值（相对 1e-5）。
    const scratch = join(tmpRoot, 'run');
    mkdirSync(join(scratch, 'assets'), { recursive: true });
    for (const [name, bytes] of members) {
      if (name === 'mapping.json' || name.endsWith('.json')) continue;
      const p = join(scratch, name);
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, bytes);
    }
    const outStep = join(scratch, 'out.step');
    const run = await cliRun(join(scratch, 'model', 'main.faijs'), outStep, {
      assetsDir: join(scratch, 'assets'),
      projectRoot: scratch,
    });
    expect(run.ok, `cliRun failed: ${String((run as { error?: unknown }).error ?? '')}`).toBe(true);

    const kernel = await initOcctWasm();
    const executed = await importStepToMesh(readFileSync(outStep));
    expect(kernel.getSubShapes(executed.shapeHandle, 'solid')).toHaveLength(1);
    const vol = kernel.getVolume(executed.shapeHandle);
    expect(Math.abs(vol - TRUTH_VOLUME)).toBeLessThan(1e-5 * Math.max(1, TRUTH_VOLUME));
  }, 300_000);
});
