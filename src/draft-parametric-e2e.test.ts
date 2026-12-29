/**
 * A2 (2026-09-29 plan) — parametric Draft edges stay parametric, end to end and
 * BY EXECUTION.
 *
 * The gap this file closes: A1 gave the Draft rebuild analytic `line` / `arc`
 * emission, but every `bezier` / `bspline` edge still fell into the per-edge
 * tessellation fallback. A corpus-wide audit (`scripts/audit-draft-kinds.ts`,
 * 3201 documents / 766 Draft objects / 78 795 Draft edges) measured what that
 * costs:
 *
 *   kinds: circle=54837 line=21679 **bezier=1339 bspline=912** ellipse=28
 *   → 2279 parametric Draft edges over 20 documents
 *
 * i.e. ~2.3 k curves were being sampled into polylines. Three documents are
 * pinned here, measured per-kind with `scripts/probe-draft-kinds.ts`:
 *   · `Cloud_shelf`  — Draft `ShapeString`: bezier=76 line=57
 *   · `Batman shelf` — Draft `Shape2DView`:  bspline=8 line=26 circle=1
 *   · `Chair`        — Draft `Shape2DView` ×2: bspline=28 ellipse=6 line=48 circle=16
 *
 * Every case asserts the SAME first fact — one that no green conversion can show:
 * each parametric edge reaches the emitted source as a `spline` SEGMENT carrying
 * its real NURBS control data (poles / knots / multiplicities / degree / weights
 * + the trim), and the sampled-polyline forms are GONE.
 *
 * N4（2026-12-28）：文档层根默认静态降为源 `.brp` L3′ 直通。`Batman shelf` 的
 * Draft Shape2DView 正是文档根 ⇒ 该夹具转为「根冻结、无 spline 重放」断言；
 * spline 段契约由 `Cloud_shelf` / `Chair` 两个非根夹具继续承担（Case 上的
 * `frozenDraftRoot` 标记）。
 *
 * ── the execution legs, and their exact strength ────────────────────────────────
 * A2's risk is a payload the profile chain cannot actually lift, so the emission
 * assertions alone are not enough: the product has to run. Two of the three
 * documents are blocked DOWNSTREAM of the parametric edges by a pre-existing
 * fillet gap that has nothing to do with A2 — established, not assumed, by
 * `scripts/probe-a2-fillet-baseline.ts`, which re-runs the same product with the
 * spline segments replaced by de Boor-sampled `line` segments (the A1 form) and
 * reaches the identical error:
 *
 *   · `Cloud_shelf`  — `cad.fillet(Cut, …)`: `Cut` is `subtract(imported BREP,
 *     extruded ShapeString)` and edge 1's adjacent face has no role lineage.
 *     Both the A2 and the A1 emission fail here, verbatim.
 *   · `Batman shelf` — the failing edge selectors live in the *imported* Body
 *     modules, and ES imports are evaluated before any main statement: the run
 *     leg never even reaches the Draft statements. Hence it asserts nothing about
 *     A2 and is pinned only as a blocker.
 *
 * Those two are therefore asserted as EXACT expected errors rather than with
 * `it.fails`: `Cloud_shelf`'s error proves everything upstream ran — the spline
 * lift (`cad.sketchOnPlane`), the `cad.extrude` of that profile and the boolean
 * that consumes it — and any earlier failure (i.e. a real A2 regression) changes
 * the message and fails the test. `it.fails` would silently accept it.
 *
 * `Chair` is the honest full-run case: it already ran end to end before A2
 * (`draft-chain-e2e.test.ts`, `expectRun: true`) and still does, with 28 `bspline`
 * edges now travelling as splines. Its .brp holds 34 parametric edges of which
 * 6 are `ellipse` — a kind A2 deliberately does not cover — so the emitted
 * `spline` count is 34 − 6 = 28, which is why the count is asserted as 28 and not
 * as the raw histogram.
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


// corpusRoot(): FAIJS_FCSTD_CORPUS first, else the in-repo fixtures/library.
const CORPUS = corpusRoot();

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
  const scratch = mkdtempSync(join(tmpdir(), 'fai-a2-'));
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

interface Case {
  /** Path under the corpus root. */
  rel: string;
  /** What the document is, for the test name. */
  label: string;
  /** `spline` segments the emitted source must carry — see the header for why it
   *  is the histogram minus the kinds A2 does not cover. */
  paramEdges: number;
  /**
   * Omitted → the product must run and write a STEP.
   * Given → the exact error the product must fail with: a blocker proven
   * downstream of (and independent from) the parametric edges. Asserting the
   * exact message keeps the leg meaningful — see the header.
   */
  expectRunError?: RegExp;
  /** Why the run is blocked (rendered in the test name). */
  runBlocker?: string;
  /**
   * The honest-gap form: the document must NOT convert (`ok:false`) and the
   * listed gaps must be the reason — i.e. the blocker was moved out of the
   * run-time and into a convert-time verdict (AGENTS.md iron rule: a RUN-FAIL
   * is a convert-time bug). The A2 emission leg still runs against the gapped
   * container via `keepGappedContainer`.
   */
  expectConvertGaps?: { name: string; reason: RegExp }[];
  /**
   * N4（2026-12-28）：Draft 对象是文档层根 ⇒ 静态降为源 `.brp` L3′ 直通，
   * A2 的 spline 发射不再出现；spline 段契约由非根夹具承担。
   */
  frozenDraftRoot?: boolean;
}

const CASES: Case[] = [
  {
    rel: join('Industrial Design', 'Shelf', 'Cloud_shelf.FCStd'),
    label: 'Cloud_shelf — Draft ShapeString, 76 bezier + 57 line',
    paramEdges: 76, // GOTCHA: only bezier/bspline edges emit as spline; the 57 line edges stay as line segments
    // 2026-09-30 promoted from KNOWN BLOCKER to a full-run assertion: the old
    // blocker was `edgeRef: adjacent face ordinal 1 has no role lineage` at s7
    // `cad.fillet(Cut, …)` — `Cut` is `subtract(imported BREP, extruded
    // ShapeString)` and import_brep was a bare async function, so the defineOp
    // wrapper never registered the part-key roleTable and the imported faces
    // had no role lineage. Fixing that (import-brep.ts GOTCHA) unblocked the
    // whole product end to end.
  },
  {
    rel: join('Industrial Design', 'Shelf', 'Batman shelf.FCStd'),
    label: 'Batman shelf — Draft Shape2DView (edge compound), 8 bspline',
    paramEdges: 8,
    // 2026-10-08 (R-1): promoted from a RUN-TIME blocker to a CONVERT-TIME
    // honest gap. The old blocker was `edgeRef: edge ordinal 49 out of range
    // [1, 36]` — the three PartDesign fillets sat on a chain the convert-time
    // predictor could not replay (Pad003 Midplane / a fuse the kernel rejects),
    // and the G3-5 identity fallback emitted the frozen ordinals verbatim
    // anyway. That fallback is refuted (114 RUN-FAIL vs 35 RUN-OK, no reason
    // separates them — `scripts/rc1-cross-identity-reason.py`), so the fillets
    // bake with an explicit reason and the run-time never sees Edge49.
    // 2026-12-23 (self-contained fixtures): the in-repo sample converts
    // GAP-FREE — the unreplayable fillet/clone chains now fall back to the
    // certified L3′ frozen path (explicit shape-asset reasons: lineage
    // unresolvable / chained-dressup / FeatureBase carriers), so the honest-gap
    // assertion is obsolete and the case is promoted to a full-run assertion.
    // 2026-12-28 (N4): the Draft Shape2DView 本身是文档层根 ⇒ 整链静态冻结，
    // 不再发射 Draft 本体的 spline 段（见下）。
    // 2026-12-29 (P3-1): 同文档的非 Draft 平面线框 `path4` 由 wire tier 重建为
    // `cad.sketchOnPlane(as:'wire')`，带真实 NURBS 数据的 18 个 spline 段。
    frozenDraftRoot: true,
  },
  {
    rel: join('Architectural Parts', 'Living room', 'Chair.FCStd'),
    label: 'Chair — Draft Shape2DView ×2, 28 bspline (+6 ellipse not covered by A2)',
    paramEdges: 28,
  },
];

describe.skipIf(!existsSync(CORPUS))('A2 parametric Draft edges (real FreeCAD documents)', () => {
  for (const c of CASES) {
    const abs = join(CORPUS, c.rel);
    describe.skipIf(!existsSync(abs))(c.label, () => {
      it('GOTCHA: every parametric edge is emitted as a spline segment with real NURBS data, never sampled', async () => {
        // A gapped document produces no product (C4) unless the diagnostics
        // opt-in is set — the A2 emission leg is still observable that way.
        const summary = await convertFcstdFile(abs, c.expectConvertGaps ? { keepGappedContainer: true } : undefined);
        if (c.expectConvertGaps) {
          expect(summary.ok).toBe(false);
          for (const g of c.expectConvertGaps) {
            const found = summary.gaps.find((x) => x.name === g.name);
            expect(found, `gap ${g.name} missing from ${JSON.stringify(summary.gaps)}`).toBeDefined();
            expect(found!.reason).toMatch(g.reason);
          }
        } else {
          expect(summary.ok, `gaps: ${JSON.stringify(summary.gaps)} error: ${summary.error}`).toBe(true);
        }
        const src = modelSource(summary.zip!);
        // The superseded shapes must be GONE, not merely outnumbered: a partial
        // regression could reintroduce a sampled contour alongside the good ones.
        expect(src).not.toMatch(/pen\.polyline/);
        expect(src).not.toMatch(/cad\.draw\(/);
        if (c.frozenDraftRoot) {
          // N4：文档根 Draft 冻结为源 BREP（保存态即精确曲线集合），Draft 本体的
          // spline 发射不再出现——该夹具保留「无采样折线 + 根冻结」的可判事实。
          // P3-1（2026-12-29）：同文档里非 Draft 的平面线框 `path4`（18 bspline
          // 边）由 wire tier 以 `cad.sketchOnPlane(as:'wire')` 参数化重建（surface
          // 通道同核证书），因此允许且仅允许这 18 个带真实 NURBS 数据的 spline 段。
          expect((src.match(/"kind":"spline"/g) ?? []).length).toBe(18);
          expect(src).toMatch(/"kind":"spline","degree":\d+,"poles":\[/);
          expect(src).toMatch(/"knots":\[/);
          expect(src).toMatch(/"multiplicities":\[/);
          expect(src).toContain('let Shape2DView = cad.import_brep({ asset: "PartShape39" })');
          return;
        }
        // The count equals the .brp's own parametric-edge histogram (minus the
        // kinds A2 does not cover), so it fails if ANY of them is sampled into a
        // polyline instead (measured per case with `scripts/probe-draft-kinds.ts`).
        expect((src.match(/"kind":"spline"/g) ?? []).length).toBe(c.paramEdges);
        // A spline segment must carry control data, not a point list — the degree,
        // the knot pair and the trim are what make it a curve.
        expect(src).toMatch(/"kind":"spline","degree":\d+,"poles":\[/);
        expect(src).toMatch(/"knots":\[/);
        expect(src).toMatch(/"multiplicities":\[/);
      }, 600_000);

      const runName = c.expectConvertGaps
        ? 'HONEST GAP (unrelated to A2): no product is emitted, so the blocked run cannot happen'
        : c.expectRunError
          ? `KNOWN BLOCKER (unrelated to A2): ${c.runBlocker}`
          : 'runs the product end to end';
      it(runName, async () => {
        const summary = await convertFcstdFile(abs);
        if (c.expectConvertGaps) {
          // C4: a gapped document produces NO product — the point of the whole
          // exercise. If a zip appears here, the blocker is back in the run.
          expect(summary.zip, `gaps: ${JSON.stringify(summary.gaps)}`).toBeUndefined();
          return;
        }
        expect(summary.zip).toBeDefined();
        const err = await runProduct(summary.zip!);
        if (c.expectRunError) {
          // Not `it.fails`: the exact message proves how far execution got, so a
          // regression that fails EARLIER (e.g. the spline lift) fails this test.
          expect(err, 'the product is expected to be blocked — if it now runs, promote this case to a full-run assertion').toBeDefined();
          expect(err!).toMatch(c.expectRunError);
        } else {
          expect(err, String(err ?? '')).toBeUndefined();
        }
      }, 600_000);
    });
  }
});
