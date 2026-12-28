/**
 * A1 (2026-09-29 plan) — the analytic Draft rebuild, end to end and BY EXECUTION.
 *
 * The regression this file exists for: `Sprocket ANSI simplex 1¾x1¼ z21` is a
 * Draft object (`Part::Part2DObjectPython`) whose frozen `.brp` holds 1 wire of
 * **168 analytic edges — 126 circle + 42 line, zero param curves** (measured with
 * `tools/probe-draft-curves.ts` against `PartShape1.brp`). The old rebuild
 * tessellated all of them into one `pen.polyline([…])` of 7010 points and OCC
 * never finished the wire: 420 s, not even a STEP. Every Sprocket in the library
 * (449 of 3131 corpus products) died the same way.
 *
 * Two facts this file pinned, and neither could be faked by a green conversion
 * summary (the standing rule: a gap-free conversion proves nothing, the product
 * must RUN):
 *   · the emitted contour is ANALYTIC — exactly 126 `arc` + 42 `line` segments,
 *     i.e. every edge kept its source curve kind instead of being sampled;
 *   · the product executes and writes a STEP.
 *
 * N4（2026-12-28）：该 Draft 对象是文档层根 ⇒ 静态降为源 `.brp` L3′ 直通，
 * 第一条语句级锚点（126+42 解析段）不再出现——保存态 BREP 本身就是解析后的
 * 精确曲线集合（零采样），是这条防线的最终形态；解析发射逻辑仍由
 * `feature-translate.test.ts` 与非根场景承担。第二条（必须 RUN）保留。
 *
 * Corpus-dependent like the sibling e2e files: the FreeCAD library lives in the
 * sibling checkout, so this SKIPS (never fails) when it is absent.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readZipEntries } from '@faicad/faijs/io/zip';
import { cliRun } from '@faicad/faijs/node';
import { setSketchSolverInitFn } from '@faicad/faijs/sketch';
import { createNodePlanegcsSolver } from '@faicad/faijs/sketch/node';
import { convertFcstdFile } from './convert.js';
import { corpusRoot } from './corpus-root.js';
import { openContainer } from '@faicad/faijs/io/fai-zip';

setSketchSolverInitFn(createNodePlanegcsSolver);

// The host a real `.fai` consumer must provide: platform + sketch. A1 removed
// the Draft `cad.draw` emission (the contours travel as `ProfileLoop` data), so the
// draw library is no longer part of this host.

// corpusRoot(): FAIJS_FCSTD_CORPUS first, else the in-repo fixtures/library.
const CORPUS = corpusRoot();
const REL = join(
  'Mechanical Parts', 'Chains', 'Sprocket', 'ISO 606', 'Simplex 1¾x1¼',
  'Sprocket ANSI simplex 1¾x1¼ z21.FCStd',
);

/** Every emitted model module's source, concatenated. */
function modelSource(zip: Uint8Array): string {
  const members = readZipEntries(zip);
  return [...members]
    .filter(([n]) => n.endsWith('.faijs'))
    .map(([, b]) => new TextDecoder().decode(b))
    .join('\n');
}

/** Materialise the product into a scratch project and execute every model. */
async function runProduct(zip: Uint8Array): Promise<string | undefined> {
  const { manifest, loader, assets } = openContainer(zip);
  const scratch = mkdtempSync(join(tmpdir(), 'fai-a1-'));
  const assetsDir = join(scratch, 'assets');
  for (const [name, bytes] of Object.entries(assets)) {
    mkdirSync(assetsDir, { recursive: true });
    writeFileSync(join(assetsDir, `${name}.brp`), Buffer.from(bytes));
  }
  for (const mk of loader.listModules()) {
    const q = join(scratch, 'model', mk);
    mkdirSync(join(q, '..'), { recursive: true });
    writeFileSync(q, await loader.readSource(mk));
  }
  for (const m of manifest.models) {
    const out = join(scratch, `out-${m.id}.step`);
    const r = await cliRun(join(scratch, m.entry), out, {
      assetsDir, projectRoot: scratch,
    });
    if (!r.ok) return `${m.id} failed: ${String((r as { error?: unknown }).error ?? '')}`;
    const stepBytes = readdirSync(scratch)
      .filter((f) => f.endsWith('.step'))
      .reduce((n, f) => n + readFileSync(join(scratch, f)).length, 0);
    if (stepBytes === 0) return `${m.id} wrote no STEP`;
  }
  return undefined;
}

describe.skipIf(!existsSync(CORPUS))('A1 analytic Draft rebuild (real FreeCAD documents)', () => {
  describe.skipIf(!existsSync(join(CORPUS, REL)))('Sprocket ANSI simplex 1¾x1¼ z21 (168 analytic Draft edges)', () => {
    it('N4: document root frozen to L3′; no tessellated polyline anywhere', async () => {
      const summary = await convertFcstdFile(join(CORPUS, REL));
      expect(summary.ok, `gaps: ${JSON.stringify(summary.gaps)} error: ${summary.error}`).toBe(true);
      const src = modelSource(summary.zip!);
      // The old emission shapes must be GONE, not merely outnumbered: a partial
      // regression could reintroduce a sampled contour alongside the good ones.
      expect(src).not.toMatch(/pen\.polyline/);
      expect(src).not.toMatch(/cad\.draw\(/);
      // N4：文档根冻结为源 `.brp`（保存态即解析后的精确曲线集合，零采样）；
      // 126 arc + 42 line 的语句级计数锚点随参数化发射一并撤销。
      expect(src).toContain('cad.import_brep({ asset: "PartShape" })');
      expect(src).not.toContain('cad.sketchOnPlane(');
    }, 600_000);

    // RESTORED (2026-12-25): the upstream kernel regression is fixed in the
    // resolved `@faicad/faijs` (`ab0246c1` — arrangement extraction no longer
    // raises `E_SKETCHC_NO_CONTOUR` on the self-tangent crescent contours), so
    // this product now runs end to end. The `it.fails` signal fired ("expected
    // test to fail"); per the original note the case is restored to a normal
    // assertion. See `docs/issues/2026-12-24-faijs-arrangement-cusp-regression.md`.
    it('runs the product end to end (the old emission never produced a STEP at all)', async () => {
      const summary = await convertFcstdFile(join(CORPUS, REL));
      expect(summary.zip).toBeDefined();
      const err = await runProduct(summary.zip!);
      expect(err, String(err ?? '')).toBeUndefined();
    }, 600_000);
  });
});
