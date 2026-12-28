import { describe, it, expect } from 'vitest';
import { existsSync, mkdirSync, writeFileSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { convertFcstdFile } from './convert.js';
import { openContainer } from '@faicad/faijs/io/fai-zip';
import { readZipEntries, DEFAULT_MAX_ENTRIES, DEFAULT_MAX_TOTAL_BYTES } from '@faicad/faijs/io';
import { cliRun } from '@faicad/faijs/node';
// A2 (2026-09-28): converted models now emit `cad.createSketch` (parametric
// sketches) — since faijs 0.35 the sketch op is built into the cad namespace;
// the host only has to inject the planegcs solver, as a real host would.
import { setSketchSolverInitFn } from '@faicad/faijs/sketch';
import { createNodePlanegcsSolver } from '@faicad/faijs/sketch/node';

// A2: install once for the whole suite — every cliRun below inherits the
// solver through the module-level install.
setSketchSolverInitFn(createNodePlanegcsSolver);

/**
 * P2/P3 — unified container acceptance (2026-09-27, format v3).
 *
 * Replaces the manual materialize-to-temp-directory approach: a converted
 * product is opened with `openContainer`, every model's entry is read through
 * the returned ProjectLoader, and each model executes via the BREP chain and
 * produces geometry. This is the same entry a host (editor) will
 * use, so it pins the writer↔reader contract end to end.
 *
 * The sample is the in-repo fixture `fixtures/taperedballnose.fcstd`; since it
 * ships with the repository the suite runs everywhere (no corpus dependency).
 */
const here = dirname(fileURLToPath(import.meta.url));
const SAMPLE = join(here, '..', 'fixtures', 'taperedballnose.fcstd');
const sampleAvailable = existsSync(SAMPLE);

describe.skipIf(!sampleAvailable)('unified .fai openContainer acceptance (format v3)', () => {
  it('converted product opens via openContainer and every model executes to geometry', async () => {
    const summary = await convertFcstdFile(SAMPLE);
    expect(summary.ok, `conversion failed: ${JSON.stringify(summary.gaps)}`).toBe(true);
    expect(summary.zip).toBeDefined();
    if (!summary.zip) return;

    const { manifest, activeModel, loader, assets } = openContainer(summary.zip);

    // Phase 3.9 (2026-09-30): the container layer inherits io/zip's default read
    // caps instead of defining its own. A real converted product must fit them —
    // measured on `hole_puzzle.fcstd`, the largest fixture here: 228 members and
    // 10.2 MiB uncompressed, i.e. ~2% of the 9999 / 512 MiB budget. The container
    // grows roughly 2x the source document (byte-exact freecad/ shadow; the P1
    // `.brp` copy into assets/ is gone), so the headroom stays ~50x a document
    // of this class. Asserted rather than measured-in-a-comment, so a future
    // default reduction or a ballooning producer fails here, not in the field.
    const members = readZipEntries(summary.zip);
    const uncompressed = [...members.values()].reduce((n, b) => n + b.byteLength, 0);
    expect(members.size).toBeLessThan(DEFAULT_MAX_ENTRIES);
    expect(uncompressed).toBeLessThan(DEFAULT_MAX_TOTAL_BYTES);

    // manifest declares the unified schema
    expect(manifest.format).toBe(3);
    expect(manifest.units).toBe('mm');
    expect(manifest.models.length).toBeGreaterThanOrEqual(1);
    // requiresBrep was removed from the manifest schema (BREP is default-required)
    expect(activeModel).toBeDefined();

    // models[] covers main + every Body script member (each executes standalone)
    const modelIds = manifest.models.map((m) => m.id);
    expect(modelIds).toContain('main');
    expect(new Set(modelIds).size).toBe(modelIds.length);
    for (const m of manifest.models) {
      expect(m.entry.startsWith('model/')).toBe(true);
      expect(loader.listModules()).toContain(m.entry.slice('model/'.length));
      const src = await loader.readSource(m.entry.slice('model/'.length));
      expect(src.length).toBeGreaterThan(0);
    }

    // P1 (forced-parametric plan, 2026-11-12) 的旧契约「零冻结资产」已被 N4
    // （2026-12-28）取代：文档层根默认静态降为源 `.brp` L3′ 直通，产物合法
    // 携带这些冻结资产。契约改为：每个 asset 都必须被某个模型以 import_brep
    // 引用（无孤儿资产），且全部模型仍可执行出几何（见下方循环）。
    const assetKeys = Object.keys(assets);
    expect(assetKeys.length).toBeGreaterThan(0);
    const allModuleSrc = (await Promise.all(loader.listModules().map((k) => loader.readSource(k)))).join('\n');
    // 每个 asset 必须「有出处」：要么被某个模型 import_brep 引用，要么是某个
    // 对象的 L3′ 冻结登记（变量被根冻结 DCE 剪掉后仍随容器交付的源形状镜像，
    // 如 taperedballnose 的 Revolution.Shape）。不允许无登记孤儿资产。
    const mapping = JSON.parse(new TextDecoder().decode(members.get('mapping.json'))) as {
      objects?: { provenance?: { asset?: string } }[];
    };
    const registered = new Set(
      (mapping.objects ?? [])
        .map((o) => o.provenance?.asset?.replace(/^assets\//, '').replace(/\.brp$/, ''))
        .filter((a): a is string => typeof a === 'string' && a.length > 0),
    );
    for (const key of assetKeys) {
      const imported = allModuleSrc.includes(`cad.import_brep({ asset: "${key}" })`);
      expect(
        imported || registered.has(key),
        `asset "${key}" is neither imported nor registered in mapping`,
      ).toBe(true);
    }
    for (const m of manifest.models) {
      const scratch = mkdtempSync(join(tmpdir(), 'fai-zip-e2e-'));
      const assetsDir = join(scratch, 'assets');
      for (const [name, bytes] of Object.entries(assets)) {
        mkdirSync(assetsDir, { recursive: true });
        writeFileSync(join(assetsDir, `${name}.brp`), Buffer.from(bytes));
      }
      // materialize the whole module graph under scratch (same layout as the
      // container), so relative imports resolve through projectRoot
      for (const moduleKey of loader.listModules()) {
        const p = join(scratch, 'model', moduleKey);
        mkdirSync(join(p, '..'), { recursive: true });
        writeFileSync(p, await loader.readSource(moduleKey));
      }
      const script = join(scratch, m.entry);
      const outStep = join(scratch, 'out.step');
      const run = await cliRun(script, outStep, { assetsDir, projectRoot: scratch });
      expect(run.ok, `model "${m.id}" (${m.entry}) failed: ${JSON.stringify((run as { error?: unknown }).error ?? '')}`).toBe(true);
      // 单终端 → out.step；多终端 → out.step_<i>_<name>.step；两者任一存在且非空即可
      const stepFiles = readdirSync(scratch).filter((f) => f.endsWith('.step'));
      expect(stepFiles.length, `model "${m.id}" produced no STEP output (dir: ${readdirSync(scratch).join(', ')})`).toBeGreaterThan(0);
      let totalBytes = 0;
      for (const f of stepFiles) totalBytes += readFileSync(join(scratch, f)).length;
      expect(totalBytes, `model "${m.id}" produced empty STEP outputs`).toBeGreaterThan(0);
    }
  });

  it('referencing a conditionally-required asset that is absent is an error, not a silent skip (§2.1.4-3)', async () => {
    const summary = await convertFcstdFile(SAMPLE);
    expect(summary.ok).toBe(true);
    expect(summary.zip).toBeDefined();
    if (!summary.zip) return;
    const { loader, assets } = openContainer(summary.zip);
    const scratch = mkdtempSync(join(tmpdir(), 'fai-zip-missing-asset-'));
    const assetsDir = join(scratch, 'assets');
    for (const [name, bytes] of Object.entries(assets)) {
      mkdirSync(assetsDir, { recursive: true });
      writeFileSync(join(assetsDir, `${name}.brp`), Buffer.from(bytes));
    }
    for (const moduleKey of loader.listModules()) {
      const p = join(scratch, 'model', moduleKey);
      mkdirSync(join(p, '..'), { recursive: true });
      writeFileSync(p, await loader.readSource(moduleKey));
    }
// a model script referencing an asset key that does not exist in the container
    const broken = join(scratch, 'broken.faijs');
    writeFileSync(broken, `let ghost = cad.import_brep({ asset: "no-such-asset" });\n`);
    const outStep = join(scratch, 'out.step');
    const run = await cliRun(broken, outStep, { assetsDir, projectRoot: scratch });
    expect(run.ok, 'missing asset must surface as an execution error').toBe(false);
    expect(JSON.stringify((run as { error?: unknown }).error ?? '')).toMatch(/no-such-asset|asset/i);
  });
});
