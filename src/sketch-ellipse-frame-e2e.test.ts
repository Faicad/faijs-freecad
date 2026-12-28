/**
 * 整椭圆倾斜平面轴向补偿的端到端回归锚（2026-12-27，bench ea9e）。
 *
 * 缺陷：faijs core `lift-on-plane` 的整椭圆把长轴放在内核自选 XDirection，
 * 倾斜平面上与契约 xAxis 错位 ρ。ea9e 的 Sketch008（法向 (0,−1,0)、xAxis
 * (−1,0,0)、rx=30>ry=20、真值 AngleXU=−π）因此被转成短边朝外，候选顶点
 * yMin −82.4307 vs 真值 −81.8808（差 0.55），判 NEAR。
 *
 * 修复：codegen 发射前用 `compensateFullEllipseAngles` 预扭 ρ。原测试钉死两条：
 *   ① Body.faijs 的 Sketch008 发射角 = +π/2（补偿后）；
 *   ② cliRun 执行得单 solid，顶点范围命中真值（yMin −81.8808422376，
 *      修复前是 −82.43071052342，差 0.55mm——此即缺陷探针）。
 *
 * N4（2026-12-28）：Body 是文档层根 ⇒ 整链静态降为源 `.brp` L3′ 直通，①的
 * 语句级锚点不复存在（补偿逻辑由 src/sketch-ellipse-frame.test.ts 单测与非
 * 根场景承担）；本 e2e 保留 ② 几何真值探针，并断言根冻结契约。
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
const FIXTURE = join(here, '..', 'fixtures', 'bench', 'freecad-ea9e0049d3_reference.FCStd');
/** parity judge 实测真值顶点范围（truth step 0113-89d4e9c4.step，2026-12-27）。 */
const TRUTH_VBBOX_MIN = [-85.23378271087, -81.8808422376, -5e-15];
const TRUTH_VBBOX_MAX = [88.9, 60.0, 457.2];

const tmpRoot = mkdtempSync(join(tmpdir(), 'faijs-freecad-ellipse-frame-'));
afterAll(() => {
  rmSync(tmpRoot, { recursive: true, force: true });
});

describe('整椭圆倾斜平面补偿（bench ea9e）', () => {
  it('Body root frozen to L3′; cliRun vertex range still hits truth (ellipse compensation)', async () => {
    const summary = await convertFcstdFile(FIXTURE);
    expect(summary.error).toBeUndefined();
    expect(summary.gaps, `gaps: ${JSON.stringify(summary.gaps)}`).toEqual([]);
    expect(summary.ok).toBe(true);

    const zip = summary.zip;
    expect(zip, 'gap-free conversion must emit a container').toBeDefined();
    const members = readZipEntries(zip!);
    const bodyCode = new TextDecoder().decode(members.get('model/Body.faijs')!);
    // N4：文档根 Body 冻结为源 BREP（保存态即真值口径），① 的语句级断言撤销。
    expect(bodyCode).toContain('let assembly = cad.import_brep({ asset: "Body.Shape" });');

    // ② 执行：STEP 回读单 solid，顶点范围命中真值（相对 1e-6）。
    const scratch = join(tmpRoot, 'run');
    mkdirSync(join(scratch, 'assets'), { recursive: true });
    for (const [name, bytes] of members) {
      if (name.endsWith('.json')) continue;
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

    const verts = kernel.getSubShapes(executed.shapeHandle, 'vertex');
    const xs = verts.map((h) => (kernel.vertexPosition(h) as { x: number }).x);
    const ys = verts.map((h) => (kernel.vertexPosition(h) as { y: number }).y);
    const zs = verts.map((h) => (kernel.vertexPosition(h) as { z: number }).z);
    const gotMin = [Math.min(...xs), Math.min(...ys), Math.min(...zs)];
    const gotMax = [Math.max(...xs), Math.max(...ys), Math.max(...zs)];
    for (let i = 0; i < 3; i++) {
      expect(Math.abs(gotMin[i]! - TRUTH_VBBOX_MIN[i]!), `vbbox min[${i}]`).toBeLessThan(1e-6);
      expect(Math.abs(gotMax[i]! - TRUTH_VBBOX_MAX[i]!), `vbbox max[${i}]`).toBeLessThan(1e-6);
    }
    // 缺陷探针：补偿前 yMin = −82.4307（真值 −81.8808），此处余量 > 0.5mm。
    expect(Math.abs(gotMin[1]! - (-82.43071052342))).toBeGreaterThan(0.5);
  }, 300_000);
});
