/**
 * bench 单件 worker：一件 .FCStd →（转换）→ `.fai` + 解出的模型代码/资产 →
 * （执行）→ STEP 终端，全程一个独立子进程（新鲜 OCCT wasm 堆 + 硬超时杀点）。
 *
 * 为什么每产品一个子进程（沿用 rebased-convert-one.ts 的结论）：
 *   - planegcs 冗余解算在**同步 wasm** 里会永久占住事件循环，进程内 Promise.race
 *     拦不住，只能靠杀进程；
 *   - 单件内存峰值高，隔离避免互相污染。
 *
 * GOTCHA：必须先 `import '@faicad/faijs'`（根入口）再碰任何子路径——0.51.2 发布包
 * 的 api-namespace/face 选择器循环初始化 TDZ（详见 scripts/vitest-faijs-entry.ts）。
 * 本 worker 是脚本入口，没有 vitest setup 兜底，所以自己在第一行导入根入口。
 *
 * stdout 末行固定 `__BENCH_ROW__<json>`，驱动只认这个标记。
 */
import '@faicad/faijs';
import { convertFcstdFile } from '../src/convert.ts';
import { cliRun, cliCheck } from '@faicad/faijs/node';
import { setSketchSolverInitFn } from '@faicad/faijs/sketch';
import { createNodePlanegcsSolver } from '@faicad/faijs/sketch/node';
import { openContainer } from '@faicad/faijs/io/fai-zip';
import { readZipEntries } from '@faicad/faijs/io/zip';
import { FCSTD_UNPACK_LIMITS } from '../src/unpack.ts';
import { exportCandidateRootBreps } from './candidate-root-brep.ts';
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

setSketchSolverInitFn(createNodePlanegcsSolver);

// argv: <abs FCStd> <outRoot>
const src = process.argv[2]!;
const OUT = process.argv[3]!;
const stem = basename(src).replace(/\.fcstd$/i, '');
const prodDir = join(OUT, 'converted', stem);
const stepDir = join(OUT, 'steps');

const row: Record<string, unknown> = {
  file: basename(src), stem, ok: false, ran: false, steps: [],
  rootBrps: [],
  aggregateBrp: null,
};

try {
  const summary = await convertFcstdFile(src);
  row.ok = summary.ok;
  row.elapsedMs = summary.elapsedMs;
  row.counts = summary.counts;
  row.sketches = summary.sketches;
  if (!summary.ok) {
    row.gaps = summary.gaps;
    row.error = summary.error ?? '(no error text)';
  } else {
    const zipBytes = summary.zip instanceof Uint8Array
      ? summary.zip
      : new Uint8Array(summary.zip as unknown as ArrayBuffer);
    mkdirSync(prodDir, { recursive: true });
    writeFileSync(join(prodDir, 'product.fai'), Buffer.from(zipBytes));

    // plan §2.7: 大文档（鞋模 13,986 entries）的容器超 io/zip 默认 9999 entry
    // 上限；openContainer/readZipEntries 都要用 FCSTD 宽松上限显式传 caps。
    const zipCaps = {
      maxEntries: FCSTD_UNPACK_LIMITS.maxEntries,
      maxTotalBytes: FCSTD_UNPACK_LIMITS.maxUncompressedBytes,
    };
    const { loader, assets, activeModel, manifest: ctrManifest } = openContainer(zipBytes, { caps: zipCaps });
    // plan §2.1/§2.6: manifest.modelKind（producer-defined 字段，core 类型未列）。
    // openContainer 返回的是规范化 manifest（未知字段按规范被忽略丢弃），所以
    // 从容器成员原样读 manifest.json 拿 modelKind，并把原始 manifest 落盘。
    // 非 solid 产物（surface/sketch2d/annotation）按 2D 导出：STEP 规范支持
    // face/wire/edge（include2D），不走「必须 solid」的默认导出闸门。
    // GOTCHA: readContainerMember 不支持 caps，大容器会炸；这里用带 caps 的
    // readZipEntries 取 producer-defined 成员。
    const rawMembers = new Map(readZipEntries(zipBytes, zipCaps));
    const rawManifestBytes = rawMembers.get('manifest.json');
    const rawManifest = rawManifestBytes
      ? JSON.parse(new TextDecoder().decode(rawManifestBytes)) as Record<string, unknown>
      : undefined;
    const modelKind = typeof rawManifest?.modelKind === 'string' ? rawManifest.modelKind : undefined;
    row.modelKind = modelKind;
    // 解出「faijs 代码」本体：model/** + assets/** + mapping.json/manifest.json，
    // 让转换产物可直接被人在仓库外打开核对。
    for (const key of loader.listModules()) {
      const p = join(prodDir, 'model', key);
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, await loader.readSource(key));
    }
    const assetsDir = join(prodDir, 'assets');
    mkdirSync(assetsDir, { recursive: true });
    for (const [name, bytes] of Object.entries(assets)) {
      writeFileSync(join(assetsDir, `${name}.brp`), Buffer.from(bytes));
    }
    // mapping.json / manifest.json 是容器里的 producer-defined 成员（spec §3），
    // 用 readContainerMember 原样取出，别从 manifest 对象上猜。
    const mappingBytes = rawMembers.get('mapping.json');
    if (mappingBytes) writeFileSync(join(prodDir, 'mapping.json'), Buffer.from(mappingBytes));
    writeFileSync(join(prodDir, 'manifest.json'), rawManifestBytes
      ? Buffer.from(rawManifestBytes)
      : JSON.stringify(ctrManifest, null, 2));

    const scratch = mkdtempSync(join(tmpdir(), 'bench-'));
    const runAssets = join(scratch, 'assets');
    mkdirSync(runAssets, { recursive: true });
    for (const [name, bytes] of Object.entries(assets)) {
      writeFileSync(join(runAssets, `${name}.brp`), Buffer.from(bytes));
    }
    const model = activeModel ?? ctrManifest.models[0];
    // ContainerModel.entry 是**容器内**路径（`model/xxx.faijs`），磁盘布局与
    // 之一致（prodDir 即容器根），所以直接 join，不能再拼一次 model/。
    const entry = join(prodDir, model.entry);
    row.checkErrors = cliCheck(entry, { assetsDir: runAssets }).errors
      .map((e) => `${e.stage}: ${e.message}`);
    const productOut = join(scratch, 'product');
    mkdirSync(productOut, { recursive: true });
    // 2026-12-23（曲面拆分实例）：solid 文档的 product 里也可能有**纯面片成员**
    // （ShapeBinder 参考面）—— truth 的 STEP 含这些面，而 `include2D` 只在
    // `modelKind !== 'solid'` 时开启，会静默丢掉它们。静态判定：读已发射的 main
    // 文本，若最终 compound 的某个成员是 `import_brep` 且该 `.brp` 没有 `So`
    // 记录（无 solid），就按 2D 导出。
    let has2DRoot = false;
    {
      const entryText = await loader.readSource(model.entry).catch(() => '');
      const importOf = new Map<string, string>();
      for (const m of entryText.matchAll(/let (\w+) = cad\.import_brep\(\{ asset: "([^"]+)" \}\)/g)) {
        importOf.set(m[1]!, m[2]!);
      }
      const compoundLine = entryText.split('\n').reverse()
        .find((l) => /cad\.compound\(\{ members: \[/.test(l) && /^let (assembly|product) =/.test(l.trim()));
      const members = compoundLine
        ? (compoundLine.match(/members: \[(.*)\]/)?.[1] ?? '').split(',').map((s) => s.trim())
        : [];
      for (const v of members) {
        const asset = importOf.get(v);
        if (!asset) continue;
        const bytes = rawMembers.get(`assets/${asset}.brp`);
        if (!bytes) continue;
        const text = new TextDecoder('latin1').decode(bytes);
        const at = text.indexOf('TShapes');
        if (at >= 0 && !/^So\s*$/m.test(text.slice(at))) { has2DRoot = true; break; }
      }
    }
    try {
      const r = await cliRun(entry, join(productOut, 'out.step'), {
        assetsDir: runAssets,
        projectRoot: prodDir,
        ...(has2DRoot || (modelKind !== undefined && modelKind !== 'solid') ? { include2D: true } : {}),
      });
      if (!r.ok) {
        row.runError = String(r.error ?? '(no error text)');
        if (/2D \(no solid\)/i.test(row.runError)) {
          row.gapNote = 'sketch-face-degenerate';
        }
      } else {
        mkdirSync(stepDir, { recursive: true });
        for (const f of readdirSync(productOut)) {
          if (f !== 'out.step' && !f.startsWith('out.step_')) continue;
          const dest = f === 'out.step' ? `${stem}.step` : `${stem}__${f.slice('out.step_'.length)}`;
          copyFileSync(join(productOut, f), join(stepDir, dest));
          (row.steps as string[]).push(dest);
        }
        row.ran = (row.steps as string[]).length > 0;
        if (!row.ran) row.runError = 'cliRun ok but wrote no STEP terminal';
      }
    } catch (e) {
      row.runError = `THREW: ${String((e as Error)?.message ?? e)}`;
    }
    // P0-2：逐根 BREP（发布同一 faijs/occt-wasm 运行时现场导出）。
    if (row.ran) {
      try {
        const breps = await exportCandidateRootBreps(prodDir, entry, model.entry, OUT, stem);
        row.rootBrps = breps.roots;
        row.aggregateBrp = breps.aggregate;
      } catch (e) {
        row.rootBrepError = `THREW: ${String((e as Error)?.message ?? e)}`;
      }
    }
  }
} catch (e) {
  row.error = `THREW: ${String((e as Error)?.message ?? e).slice(0, 300)}`;
}
console.log('__BENCH_ROW__' + JSON.stringify(row));
void existsSync;
