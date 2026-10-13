/**
 * R-2 取点：把螺栓族的 `cad.revolve` 调用当作变量，看哪一种参数组合能构造出实体�? *
 * 背景�?11 条螺栓族样本全是同一个结构（1 �?`Part::Revolution`，Base=(0,0,0)�? * Axis=(0,0,1)、Angle=360、Source=sketch），运行期全�?`CONSTRUCTION_FAILED`�? * 转换期用冻结 .brp 复刻的重放（`scripts/r2-revolve-probe.ts`�?*�?*转成实体
 * �? �?/ 1 体，冻结真�?8 �?/ 1 体）�?不是「内核不能转」这么简单，也不
 * 是轮廓贴轴（该族轮廓与轴有间隙）�? *
 * 于是�?*运行期真正拿到的�?*（`cad.profile()` 的产物，而非冻结 .brp）作�? * 输入，只�?revolve 的三个参数做定向变异，判定：
 *   - 角度单位（occt-wasm 文档写弧度，core `api/revolve.js:136` 传的是度）；
 *   - �?基座是否需要换到草图局部系�? *
 * Usage:
 *   node node_modules/tsx/dist/cli.mjs scripts/r2-revolve-runtime.ts <file.fcstd>
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { cliRun } from '@faicad/faijs/node';
import { createApiNamespace } from '@faicad/faijs';
import { mergeSketchNamespace, installSketchSolver } from '@faicad/faijs/sketch';
import { createNodePlanegcsSolver } from '@faicad/faijs/sketch/node';
import { openContainer } from '@faicad/faijs/io/fai-zip';
import { convertFcstdFile } from '../src/convert.ts';

installSketchSolver(createNodePlanegcsSolver);
const CAD_NS = mergeSketchNamespace(createApiNamespace());

const abs = process.argv[2]!;
const summary = await convertFcstdFile(abs);
console.log(`convert ok=${summary.ok} gaps=${JSON.stringify(summary.gaps)}`);
if (!summary.zip) process.exit(0);

const zipBytes = summary.zip instanceof Uint8Array ? summary.zip : new Uint8Array(summary.zip as unknown as ArrayBuffer);
const { loader, assets, activeModel, manifest } = openContainer(zipBytes);
const scratch = mkdtempSync(join(tmpdir(), 'r2-revolve-'));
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
const model = activeModel ?? manifest.models[0]!;
const entry = join(scratch, model.entry);
const src = readFileSync(entry, 'utf8');
console.log(`--- emitted ${model.entry} (${src.split('\n').length} lines) ---`);
console.log(src);

const revolveCall = /cad\.revolve\([^)]*\)/.exec(src)?.[0];
if (!revolveCall) {
  console.log('no cad.revolve call in the emitted source');
  process.exit(0);
}
console.log(`--- revolve call: ${revolveCall}`);

const variants: { label: string; src: string }[] = [
  { label: 'as emitted', src },
  { label: 'angle 360 (degrees, what core passes to the kernel)', src: src.replace(/angle:\s*6\.283185307179586/, 'angle: 360') },
  { label: 'angle 359.999999 deg', src: src.replace(/angle:\s*6\.283185307179586/, 'angle: 6.2831853071795') },
  { label: 'axis [0,1,0]', src: src.replace(/axis:\s*\[0,0,1\]/, 'axis: [0,1,0]') },
  { label: 'axis [1,0,0]', src: src.replace(/axis:\s*\[0,0,1\]/, 'axis: [1,0,0]') },
];

for (const v of variants) {
  if (v.src === src && v.label !== 'as emitted') {
    console.log(`\n[${v.label}] SKIPPED (pattern not found)`);
    continue;
  }
  const dir = mkdtempSync(join(tmpdir(), 'r2-var-'));
  for (const key of loader.listModules()) {
    const p = join(dir, 'model', key);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, key === model.entry ? v.src : await loader.readSource(key));
  }
  const vAssets = join(dir, 'assets');
  mkdirSync(vAssets, { recursive: true });
  for (const [name, bytes] of Object.entries(assets)) {
    writeFileSync(join(vAssets, `${name}.brp`), Buffer.from(bytes));
  }
  const out = join(dir, 'out.step');
  try {
    const r = await cliRun(join(dir, model.entry), out, {
      mode: 'brep', assetsDir: vAssets, projectRoot: dir, libs: { cad: CAD_NS },
    });
    const wrote = r.ok ? readdirSync(dir).filter((f) => f.startsWith('out.step')).length : 0;
    console.log(`\n[${v.label}] -> ${r.ok ? `OK (${wrote} step files)` : `FAIL ${String(r.error ?? '').slice(0, 160)}`}`);
  } catch (e) {
    console.log(`\n[${v.label}] -> THREW ${String((e as Error)?.message ?? e).slice(0, 160)}`);
  }
}
