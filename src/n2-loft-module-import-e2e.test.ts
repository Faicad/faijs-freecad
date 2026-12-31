/**
 * N-2 audit item 2 e2e (2026-10-14) — Hirth-joint-generator.FCStd, the corpus's
 * ONLY `SEC_FREE_IDENT` failure. The product stacked TWO defects, both fixed in
 * this batch:
 *
 * 1. Cross-module JsExpr references (main-side D4a-3 gap): `cad.loft` passes
 *    its sections as a JsExpr ARRAY LITERAL (`inputs: []`), and main.faijs's
 *    import collection scanned `inputs` + `params.members` only — so
 *    `Loft__sec0` / `DatumPoint__place` (defined in Body.faijs) were emitted
 *    as bare identifiers in main.faijs and the parser killed the file:
 *    `[parser] line 4: [security] SEC_FREE_IDENT ... unknown identifier
 *    "Loft__sec0"`. The Body side fixed exactly this class in D4a-3 via
 *    `inputsOf` (inputs + JsExpr identifier scan + members); main now uses the
 *    same helper, plus the A-9 re-emit rule for vars consumed by an op inside
 *    their owning Body module (importing those fails BINDING_NOT_EXPORTED).
 *    Pinned statically in codegen.test.ts (three branch shapes) — with the
 *    vertex-section gate below, this product itself no longer emits a loft.
 * 2. Loft vertex section: `Loft.Sections = [Sketch003, PartDesign::Point]` —
 *    a VERTEX. `cad.loft` adapts sections through toProfileWireView (face →
 *    outer wire, curve → borrowed handle) and passes a vertex through
 *    untouched; OCCT's ThruSections then rejects it
 *    (`E_LOFT_FAILED: loft: TopoDS::Wire`, measured after fix 1 cleared the
 *    parse error). Iron rule: judge statically — the feature falls back to its
 *    frozen Shape .brp (PartShape10/11, an honest fact that keeps the chain
 *    alive, the fillet-non-edge-sub precedent) instead of exploding in the
 *    kernel. The plane-framed sections (Sketch003/Sketch) must not be
 *    re-placed either (N-2 core) — both places were double frames.
 *
 * N4（2026-12-28，解除根冻结后）：main 的存活终端 Cut001 仍为 L3′ 源 BREP，
 * 顶点截面 Loft/Loft001 与 Array/Array001 冻结资产被 DCE 剪掉，main 只剩这一条
 * 语句；Body 根进入同核等价门后 fail-closed 整根回退为 L3′。P1-6（2026-12-30）
 * 在生成期按导入闭包剪掉不可达 Body 模块后，Cut001 的冻结覆盖不再引用 Body，
 * 因此 Body.faijs 不再随产物发射（避免不可执行的 import_brep 虚高计数）。
 * 缺陷 1/2 的回归锚点由 codegen 单测（D4a-3 三分支）与 feature-translate 的
 * vertex-section gate 承担；本 e2e 保留「无 cad.loft / 无自由标识符 / 不发射
 * 错误方向特征 / 不可达 Body 模块被剪枝」的可判事实。
 *
 * GOTCHA (same corpus-skip pattern as c3-sketch-frame-e2e.test.ts): the sample
 * lives in the sibling `FreeCAD-library` checkout; when absent it skips.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, mkdirSync, writeFileSync, mkdtempSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { convertFcstdFile } from './convert.js';
import { corpusPath } from './corpus-root.js';
import { openContainer } from '@faicad/faijs/io/fai-zip';
import { cliRun } from '@faicad/faijs/node';
import { setSketchSolverInitFn } from '@faicad/faijs/sketch';
import { createNodePlanegcsSolver } from '@faicad/faijs/sketch/node';

setSketchSolverInitFn(createNodePlanegcsSolver);

const SAMPLE = corpusPath('Mechanical Parts/Coupling/Hirth-joint/Hirth-joint-generator.FCStd');
const sampleAvailable = existsSync(SAMPLE);

describe.skipIf(!sampleAvailable)('N-2 audit: Hirth-joint loft sections bind across modules', () => {
  it('falls back to the frozen shape for the vertex-section loft (no cad.loft, no section places)', async () => {
    const summary = await convertFcstdFile(SAMPLE);
    expect(summary.ok, `conversion failed: ${JSON.stringify(summary.gaps)}`).toBe(true);
    if (!summary.zip) throw new Error('no product');

    const { loader } = openContainer(summary.zip);
    const main = await loader.readSource('main.faijs');

    // N4：终态根 Cut001 冻结为源 BREP；顶点截面 loft 与 Array 冻结资产不再
    // 进入 main。绝不允许出现的仍会炸内核的两条路径保留为断言：
    //   - `cad.loft`（顶点截面必被 OCCT ThruSections 拒绝）；
    //   - 跨模块自由标识符 `Loft__sec0` / `Loft001__sec0`（SEC_FREE_IDENT）。
    expect(main).toContain('let Cut001 = cad.import_brep({ asset: "PartShape15" })');
    expect(main, `unexpected loft/place:\n${main}`).not.toContain('cad.loft');
    expect(main).not.toContain('Loft__sec0');
    expect(main).not.toContain('Loft001__sec0');
    // No free identifiers: every main statement binds a local or imported name.
    expect(main).not.toMatch(/^\s*import .*Loft__sec/m);
    // Cut001 冻结后 Body 不再被任何可达模块引用，P1-6 静态可达性剪枝将其移除。
    const modules = loader.listModules();
    expect(modules).toContain('main.faijs');
    expect(modules).not.toContain('Body.faijs');
  });

  it('runs end to end (SEC_FREE_IDENT and E_LOFT_FAILED both gone)', async () => {
    const summary = await convertFcstdFile(SAMPLE);
    if (!summary.zip) throw new Error('no product');
    const { loader, assets } = openContainer(summary.zip);

    const scratch = mkdtempSync(join(tmpdir(), 'n2-hirth-e2e-'));
    const assetsDir = join(scratch, 'assets');
    mkdirSync(assetsDir, { recursive: true });
    for (const [name, bytes] of Object.entries(assets)) {
      writeFileSync(join(assetsDir, `${name}.brp`), Buffer.from(bytes));
    }
    for (const moduleKey of loader.listModules()) {
      const p = join(scratch, 'model', moduleKey);
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, await loader.readSource(moduleKey));
    }

    const run = await cliRun(
      join(scratch, 'model', 'main.faijs'),
      join(scratch, 'out.step'),
      { assetsDir, projectRoot: scratch },
    );
    expect(run.ok, `run failed: ${JSON.stringify((run as { error?: unknown }).error ?? '')}`).toBe(true);
    // Terminals: assembly (Body chain) + the two frozen-shape lofts + the cut chain.
    expect(readdirSync(scratch).filter((f) => f.startsWith('out.step')).length).toBeGreaterThan(0);
  });
});
