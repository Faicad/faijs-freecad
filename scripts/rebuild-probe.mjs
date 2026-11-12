#!/usr/bin/env node
/**
 * P2 rebuild probe — TS/tsx driver（强制参数化计划 §6 P2，2026-11-12）。
 *
 * 目的：在动手写 `src/rebuild/brep-analytic.ts` 之前，先用地面真值把
 * 「纯 Shape 载体」家族的 .brp 内容分桶——L2 解析重建的可行域必须静态
 * 可数，不许凭印象选族：
 *
 *   - 每个带 Shape/SubShape `file` 成员的非建模辅助对象，其 .brp 由
 *     FreeCAD python（同 OCCT 引擎）加载分类：根形状类型（Solid/Face/
 *     Wire/Shell/Compound…）、面曲面种类直方图、边曲线种类直方图、
 *     拓扑计数、体积/面积/闭合性；
 *   - 派生桶（merge 阶段，静态判据）：
 *       no-face        — 无面（wire/vertex 级 2D 线稿）→ profile 路线；
 *       planar-linework— 全 Plane 面 + 全 Line 边 → 棱柱/折线体候选；
 *       analytic       — 曲面 ⊆ {Plane,Cylinder,Cone,Sphere,Torus} 且
 *                        曲线 ⊆ {Line,Circle,Ellipse} → 解析体候选；
 *       spline-or-other— 含 Bezier/BSpline/Offset/Other → P4 依赖候选；
 *   - 按对象类型（Part::Feature / Part::FeaturePython / SubShape 载体…）
 *     交叉汇总，产出 P2 选族依据。
 *
 * 产出（显式 UTF-8，不写 fcstd-port 的 state/）：
 *   <out>/manifest.json、<out>/rows.json、<out>/summary.json、<out>/probe.md
 *
 * 用法（repo 根）：
 *   node node_modules/tsx/dist/cli.mjs scripts/rebuild-probe.mjs
 * 选项：
 *   --corpus <dir>    语料根（缺省 ../F-cad/FreeCAD-library）
 *   --baseline <json> P0 基线（缺省 ../fcstd-port/out/purity-baseline.json）
 *   --out <dir>       输出目录（缺省 ../fcstd-port/out/rebuild-probe）
 *   --python <exe>    FreeCAD python（缺省 FREECAD_PYTHON 或
 *                     C:/Users/zhang/AppData/Local/Programs/FreeCAD 1.1/bin/python.exe）
 *   --limit <n>       只跑前 n 个产品（调试用）
 */

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..');
const DEFAULT_CORPUS = resolve(repoRoot, '..', 'F-cad', 'FreeCAD-library');
const DEFAULT_BASELINE = resolve(repoRoot, '..', 'fcstd-port', 'out', 'purity-baseline.json');
const DEFAULT_OUT = resolve(repoRoot, '..', 'fcstd-port', 'out', 'rebuild-probe');
const DEFAULT_PYTHON = process.env.FREECAD_PYTHON
  ?? 'C:/Users/zhang/AppData/Local/Programs/FreeCAD 1.1/bin/python.exe';

function arg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

/** 桶派生（merge 阶段的静态判据；rows 里的直方图是地面真值）。 */
const ANALYTIC_SURFACES = new Set(['Plane', 'Cylinder', 'Cone', 'Sphere', 'Torus']);
const ANALYTIC_CURVES = new Set(['Line', 'Circle', 'Ellipse']);

function deriveClass(row) {
  if (!row.ok) return 'load-failed';
  const surf = Object.keys(row.surfaces ?? {});
  const curv = Object.keys(row.curves ?? {});
  if ((row.faceCount ?? 0) === 0) return 'no-face';
  if (surf.every((s) => s === 'Plane') && curv.every((c) => c === 'Line')) return 'planar-linework';
  if (surf.every((s) => ANALYTIC_SURFACES.has(s)) && curv.every((c) => ANALYTIC_CURVES.has(c))) return 'analytic';
  return 'spline-or-other';
}

function slugify(rel) {
  return rel.replace(/[^\w.-]+/g, '__');
}

async function main() {
  const corpusRoot = resolve(arg('--corpus') ?? DEFAULT_CORPUS);
  const baselinePath = resolve(arg('--baseline') ?? DEFAULT_BASELINE);
  const outDir = resolve(arg('--out') ?? DEFAULT_OUT);
  const python = arg('--python') ?? DEFAULT_PYTHON;
  const limit = arg('--limit') !== undefined ? Number(arg('--limit')) : undefined;
  if (!existsSync(corpusRoot)) throw new Error(`corpus not found: ${corpusRoot}`);
  if (!existsSync(baselinePath)) throw new Error(`baseline not found: ${baselinePath}`);
  if (!existsSync(python)) throw new Error(`freecad python not found: ${python}`);
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(join(outDir, 'brp'), { recursive: true });

  const baseline = JSON.parse(readFileSync(baselinePath, { encoding: 'utf-8' }));
  const rowsIn = baseline.rows ?? [];
  const files = limit !== undefined ? rowsIn.slice(0, limit) : rowsIn;
  console.log(`[probe] ${files.length} products from ${baselinePath}`);

  const { unpackFcstd, memberText } = await import('../src/unpack.ts');
  const { parseDocumentXml } = await import('../src/document.ts');
  const { isNonModelingType } = await import('../src/structural-types.ts');

  // 1) 收集：每个产品的 Shape/SubShape 载体 → 抽取 .brp 到磁盘。
  const manifest = [];
  for (const row of files) {
    const abs = join(corpusRoot, row.rel);
    if (!existsSync(abs)) continue;
    const unpacked = unpackFcstd(new Uint8Array(readFileSync(abs)));
    if (!unpacked.ok) continue;
    const xml = memberText(unpacked.value, 'Document.xml');
    if (xml === undefined) continue;
    const doc = await parseDocumentXml(xml);
    if (!doc.ok) continue;
    const slug = slugify(row.rel);
    let extracted = 0;
    for (const obj of doc.value.objects) {
      if (isNonModelingType(obj.type)) continue;
      for (const [prop, suffix] of [['Shape', 'Shape'], ['SubShape', 'SubShape']]) {
        const file = obj.properties.get(prop)?.children[0]?.attributes['file'];
        if (!file) continue;
        const bytes = memberText(unpacked.value, file);
        if (!bytes || bytes.length === 0) continue;
        const brpPath = join(outDir, 'brp', slug, `${obj.name}.${suffix}.brp`);
        mkdirSync(dirname(brpPath), { recursive: true });
        writeFileSync(brpPath, Buffer.from(bytes));
        manifest.push({
          id: `${slug}::${obj.name}::${suffix}`,
          rel: row.rel,
          objName: obj.name,
          objType: obj.type,
          prop: suffix,
          member: file,
          brpPath,
        });
        extracted += 1;
      }
    }
    if (extracted === 0) rmSync(join(outDir, 'brp', slug), { recursive: true, force: true });
  }
  console.log(`[probe] extracted ${manifest.length} .brp members`);
  writeFileSync(join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 1), { encoding: 'utf-8' });

  // 2) 分类：FreeCAD python 一次进程跑完全部（同引擎地面真值）。
  const rowsPath = join(outDir, 'rows.json');
  await new Promise((res, rej) => {
    const p = spawn(python, [join(here, 'rebuild-probe.py'), join(outDir, 'manifest.json'), rowsPath], {
      stdio: ['ignore', 'inherit', 'inherit'],
    });
    p.on('close', (code) => (code === 0 ? res(undefined) : rej(new Error(`probe python exited ${code}`))));
    p.on('error', rej);
  });

  // 3) 合并 + 聚合。
  const classified = JSON.parse(readFileSync(rowsPath, { encoding: 'utf-8' }));
  const entries = manifest.map((m) => ({ ...m, ...(classified[m.id] ?? { ok: false, error: 'missing-from-rows' }) }));
  for (const e of entries) e.cls = deriveClass(e);

  const byTypeClass = new Map(); // `${objType}|${cls}` -> {products:Set, objects, viaSubShape}
  const byClass = new Map(); // cls -> {products:Set, objects, sampleRels:[]}
  const shapeTypeHist = new Map();
  for (const e of entries) {
    const key = `${e.objType}|${e.cls}`;
    const b = byTypeClass.get(key) ?? { objType: e.objType, cls: e.cls, products: new Set(), objects: 0, viaSubShape: 0 };
    b.products.add(e.rel);
    b.objects += 1;
    if (e.prop === 'SubShape') b.viaSubShape += 1;
    byTypeClass.set(key, b);

    const c = byClass.get(e.cls) ?? { cls: e.cls, products: new Set(), objects: 0, sampleRels: [] };
    c.products.add(e.rel);
    c.objects += 1;
    if (c.sampleRels.length < 5) c.sampleRels.push(e.rel);
    byClass.set(e.cls, c);

    const st = e.ok ? e.shapeType : `!${e.error?.split(':')[0] ?? 'error'}`;
    shapeTypeHist.set(st, (shapeTypeHist.get(st) ?? 0) + 1);
  }

  const surfaceHist = new Map();
  const curveHist = new Map();
  for (const e of entries) {
    if (!e.ok) continue;
    for (const [k, v] of Object.entries(e.surfaces ?? {})) surfaceHist.set(k, (surfaceHist.get(k) ?? 0) + v);
    for (const [k, v] of Object.entries(e.curves ?? {})) curveHist.set(k, (curveHist.get(k) ?? 0) + v);
  }

  const summary = {
    meta: {
      generated: new Date().toISOString(),
      corpus: corpusRoot,
      baseline: baselinePath,
      products: files.length,
      members: manifest.length,
      engine: 'freecad-python Part.read (ground truth)',
    },
    byClass: [...byClass.values()].map((c) => ({ cls: c.cls, products: c.products.size, objects: c.objects, sampleRels: c.sampleRels })),
    byTypeClass: [...byTypeClass.values()]
      .map((b) => ({ objType: b.objType, cls: b.cls, products: b.products.size, objects: b.objects, viaSubShape: b.viaSubShape }))
      .sort((a, b) => b.objects - a.objects),
    shapeTypeHist: Object.fromEntries([...shapeTypeHist.entries()].sort((a, b) => b[1] - a[1])),
    surfaceHist: Object.fromEntries([...surfaceHist.entries()].sort((a, b) => b[1] - a[1])),
    curveHist: Object.fromEntries([...curveHist.entries()].sort((a, b) => b[1] - a[1])),
  };
  writeFileSync(join(outDir, 'summary.json'), JSON.stringify(summary, null, 1), { encoding: 'utf-8' });
  writeFileSync(join(outDir, 'entries.json'), JSON.stringify(entries, null, 1), { encoding: 'utf-8' });

  const lines = [
    '# P2 rebuild probe — .brp 载体分桶（FreeCAD 地面真值）',
    '',
    `- products: ${summary.meta.products}, members: ${summary.meta.members}`,
    '',
    '## by class',
    '',
    '| class | products | objects |',
    '|---|---:|---:|',
    ...summary.byClass.map((c) => `| ${c.cls} | ${c.products} | ${c.objects} |`),
    '',
    '## by type × class (top 30)',
    '',
    '| objType | class | products | objects | viaSubShape |',
    '|---|---|---:|---:|---:|',
    ...summary.byTypeClass.slice(0, 30).map((b) => `| ${b.objType} | ${b.cls} | ${b.products} | ${b.objects} | ${b.viaSubShape} |`),
    '',
    '## root shape type histogram',
    '',
    ...Object.entries(summary.shapeTypeHist).map(([k, v]) => `- ${k}: ${v}`),
    '',
    '## surface kinds (faces)',
    '',
    ...Object.entries(summary.surfaceHist).map(([k, v]) => `- ${k}: ${v}`),
    '',
    '## curve kinds (edges)',
    '',
    ...Object.entries(summary.curveHist).map(([k, v]) => `- ${k}: ${v}`),
    '',
  ];
  writeFileSync(join(outDir, 'probe.md'), lines.join('\n'), { encoding: 'utf-8' });
  console.log(`[probe] summary -> ${join(outDir, 'summary.json')}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
