/**
 * N-2 audit item 2 e2e (2026-10-14) — Hirth-joint-generator.FCStd, the corpus's
 * ONLY `SEC_FREE_IDENT` failure. The product stacked TWO defects, both fixed in
 * this batch:
 *
 * 1. Cross-module JsExpr references (main-side D4a-3 gap): `cad.loft` passes
 *    its sections as a JsExpr ARRAY LITERAL (`inputs: []`), and main.fai.js's
 *    import collection scanned `inputs` + `params.members` only — so
 *    `Loft__sec0` / `DatumPoint__place` (defined in Body.fai.js) were emitted
 *    as bare identifiers in main.fai.js and the parser killed the file:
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
    const main = await loader.readSource('main.fai.js');
    const body = await loader.readSource('Body.fai.js');

    // The vertex-section lofts become their frozen shapes — never a cad.loft
    // the kernel would reject, never a double-framed section place.
    // 聚合层 DCE（2026-12-23）后，main 只保留能到达 product 成员的语句：
    // Loft/Loft001 的冻结 import（PartShape10/11）在 main 里无任何消费者，
    // 属于「独立存活终端」缺陷类，被 DCE 剪掉；subtract 工具是 Array/Array001
    // 自身的冻结缓存（PartShape12/13）。
    expect(main).toContain('cad.import_brep({ asset: "PartShape12" })');
    expect(main).toContain('cad.import_brep({ asset: "PartShape13" })');
    expect(main).toContain('cad.subtract(assembly, Array)');
    expect(main, `unexpected loft/place:\n${main}`).not.toContain('cad.loft');
    expect(main).not.toContain('Loft__sec0');
    expect(main).not.toContain('Loft001__sec0');
    // No free identifiers: every main statement binds a local or imported name.
    expect(main).not.toMatch(/^\s*import .*Loft__sec/m);
    // The Body module keeps its own chain (assembly terminal).
    expect(body).toContain('cad.revolve(');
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
      join(scratch, 'model', 'main.fai.js'),
      join(scratch, 'out.step'),
      { assetsDir, projectRoot: scratch },
    );
    expect(run.ok, `run failed: ${JSON.stringify((run as { error?: unknown }).error ?? '')}`).toBe(true);
    // Terminals: assembly (Body chain) + the two frozen-shape lofts + the cut chain.
    expect(readdirSync(scratch).filter((f) => f.startsWith('out.step')).length).toBeGreaterThan(0);
  });
});
