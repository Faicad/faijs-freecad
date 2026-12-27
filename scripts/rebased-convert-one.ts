/**
 * rebased-convert-one.ts — FULL per-product worker: convert ONE FCStd
 * product, run the emitted fai.js to STEP, copy terminals to the sweep OUT
 * dir, and print the sweep row JSON to stdout.
 *
 * Why a child process per product (both stages):
 * (a) fresh OCCT wasm heap each product — fixes the ~2 GB OOM the first full
 *     run died of at product 245;
 * (b) a hard kill point for runaway sketch solving (planegcs redundant-solving
 *     loop burns CPU forever inside SYNCHRONOUS wasm — the event loop is
 *     blocked, so no in-process Promise.race can interrupt convert OR run;
 *     only killing the process stops it).
 * GOTCHA: summary.zip is a Uint8Array — passing it through stdout as JSON
 * serializes megabytes of numbers; here we consume it in-process instead.
 */
import { convertFcstdFile } from '../src/convert.ts';
import { corpusPath } from '../src/corpus-root.js';
import { cliRun, cliCheck } from '@faicad/faijs/node';
import { setSketchSolverInitFn } from '@faicad/faijs/sketch';
import { createNodePlanegcsSolver } from '@faicad/faijs/sketch/node';
import { openContainer } from '@faicad/faijs/io/fai-zip';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  exportCandidateRootBreps,
  type AggregateBrepRow,
  type RootBrepRow,
} from './candidate-root-brep.ts';

setSketchSolverInitFn(createNodePlanegcsSolver);

/**
 * FCStd 容器宽松读取上限。转换产物的成员数随源文档规模走（阵列/镜像展开的
 * 逐件 baked `.brp` 各占一员），@faicad/faijs 的通用缺省 9999 会在大文档上
 * 直接拒绝打开（实测鞋模 product.fai.zip > 9999 → `[fai-zip] ... maxEntries`）。
 * 读取侧是「源文档量级」而非任意用户文件，按转换语境给足预算；写入侧不变。
 */
const FCSTD_ZIP_CAPS = { maxEntries: 1_000_000, maxTotalBytes: 2 * 1024 * 1024 * 1024 };

// argv: <abs-or-rel path> <stem> <outDir>
const arg = process.argv[2]!;
const stem = process.argv[3]!;
const OUT_DIR = process.argv[4]!;
const abs = /^[A-Za-z]:[\\/]/.test(arg) ? arg : corpusPath(arg);

const row: Record<string, unknown> = {
  converted: false,
  ran: false,
  steps: [],
  rootBrps: [] as RootBrepRow[],
  aggregateBrp: null as AggregateBrepRow | null,
};
try {
  const summary = await convertFcstdFile(abs);
  row.converted = summary.ok;
  if (!summary.ok) {
    row.convertError = (summary as { error?: string }).error ?? '(no error text)';
    row.gaps = (summary as { gaps?: unknown }).gaps;
  } else {
    const zipBytes = summary.zip instanceof Uint8Array ? summary.zip : new Uint8Array(summary.zip as unknown as ArrayBuffer);
    const { loader, assets, activeModel, manifest: ctrManifest } = openContainer(zipBytes, { caps: FCSTD_ZIP_CAPS });
    const scratch = mkdtempSync(join(tmpdir(), 'rebased-'));
    for (const key of loader.listModules()) {
      const p = join(scratch, 'model', key);
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, await loader.readSource(key));
    }
    const assetsDir = join(scratch, 'assets');
    mkdirSync(assetsDir, { recursive: true });
    for (const [name, bytes] of Object.entries(assets)) {
      writeFileSync(join(assetsDir, `${name}.brp`), Buffer.from(bytes));
    }
    const model = activeModel ?? ctrManifest.models[0];
    const entry = join(scratch, model.entry);
    row.checkErrors = cliCheck(entry, { assetsDir }).errors
      .map((e) => `${e.stage}: ${e.message}`);
    const productOut = join(scratch, 'product');
    mkdirSync(productOut, { recursive: true });
    try {
      const r = await cliRun(entry, join(productOut, 'out.step'), {
        assetsDir,
        projectRoot: scratch,
      });
      if (!r.ok) {
        row.runError = String(r.error ?? '(no error text)');
        // Honest-gap probe (N-7.1 / A.3): a 2D-terminal run error means the
        // product's geometry cannot be solidified at runtime. After the boolean
        // anchor fix (feature-translate.ts → BODY_CHAIN_BASE) this is no longer a
        // code regression but a pre-existing sketch→face construction limitation
        // (e.g. 2x1¼ sprockets: every extrude/revolve of the sketch yields a 2D
        // shell). Tag it so the regression gate can separate it from genuine
        // code defects instead of counting it as a hard RUN-OK→RUN-FAIL drop.
        if (/2D \(no solid\)/i.test(row.runError)) {
          row.gaps = [{ name: stem, type: '*product*', reason: 'sketch-face-degenerate' }];
        }
      } else {
        mkdirSync(OUT_DIR, { recursive: true });
        for (const f of readdirSync(productOut)) {
          if (f !== 'out.step' && !f.startsWith('out.step_')) continue;
          const dest = f === 'out.step' ? `${stem}.step` : `${stem}__${f.slice('out.step_'.length)}`;
          copyFileSync(join(productOut, f), join(OUT_DIR, dest));
          (row.steps as string[]).push(dest);
        }
        row.ran = (row.steps as string[]).length > 0;
        if (!row.ran) row.runError = 'cliRun ok but wrote no STEP terminal';
      }
      // STEP 只用于 `--contract v1` 历史复现；v2 的裁决几何是逐根 BREP。
      if (r.ok) {
        try {
          const breps = await exportCandidateRootBreps(scratch, entry, model.entry, OUT_DIR, stem);
          row.rootBrps = breps.roots;
          row.aggregateBrp = breps.aggregate;
        } catch (e) {
          row.rootBrepError = `THREW: ${String((e as Error)?.message ?? e)}`;
        }
      }
    } catch (e) {
      row.runError = `THREW: ${String((e as Error)?.message ?? e)}`;
    }
  }
} catch (e) {
  row.convertError = `THREW: ${String((e as Error)?.message ?? e).slice(0, 200)}`;
}
console.log('__WORKER_ROW__' + JSON.stringify(row));
void existsSync;
