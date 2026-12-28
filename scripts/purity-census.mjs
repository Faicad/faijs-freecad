#!/usr/bin/env node
/**
 * P0 purity census — 强制参数化计划的基线度量（docs/plans/2026-11-11-forced-parametric-fcstd-plan.md §6 P0）。
 *
 * 目的：用**当前 src**（进程内 import，不经 tgz / dist）对语料做转换普查，把
 * 「BREP 逃避」从定性变成可数、可追的数字：
 *
 *   - 每产品发射了多少 `cad.import_brep`（L3 冻结加载，目标为 0）；
 *   - 每产品携带多少 `assets/*.brp`（E2 无条件复制，目标为 0）；
 *   - `cad.profile` / `cad.sketchOnPlane` / `assets/*.contour.json`（L2 解析重建/几何固化）；
 *   - `cad.createSketch`（L1 参数化草图）；
 *   - mapping.json 的对象级 disposition / reason 分布；
 *   - shape-asset 对象的「根对象类型」直方图（P2 分桶选点依据）；
 *   - CONV-FAIL 产品的 gap reason 直方图。
 *
 * 产出（显式 UTF-8，绝不写 fcstd-port 的 state/）：
 *   - `out/purity-baseline.json`：逐产品行 + 汇总 + 引擎元数据 + 抽样规格；
 *   - `out/brep-dependency-buckets.md`：根对象类型 × 触发入口近似（E5–E7）分桶表。
 *
 * 用法（repo 根，无需 npx；.mjs 直接 import ../src 的 .ts 需要 tsx loader）：
 *   node node_modules/tsx/dist/cli.mjs scripts/purity-census.mjs --sample 300
 *   node node_modules/tsx/dist/cli.mjs scripts/purity-census.mjs --all
 *   node node_modules/tsx/dist/cli.mjs scripts/purity-census.mjs --only <rel-list.txt>
 *
 * 选项：
 *   --corpus <dir>    语料根（缺省 ../F-cad/FreeCAD-library，本机布局）
 *   --out <json>      基线 JSON 输出（缺省 ../fcstd-port/out/purity-baseline.json）
 *   --buckets <md>    分桶表输出（缺省 ../fcstd-port/out/brep-dependency-buckets.md）
 *   --sample <n>      均匀抽样 n 个文件（排序后等步长取点，确定性可复现）
 *   --all             全量
 *   --only <list>     只跑清单文件（语料相对路径，/ 或 \ 分隔，# 注释）
 *   --timeout <sec>   单产品硬超时（缺省 120；runaway planegcs 只有 SIGKILL 能停）
 *   --skip <n>        跳过前 n 个（分片用）
 *   --limit <n>       最多跑 n 个（分片用）
 *
 * 工程纪律（沿用 rebased-sweep.ts 的先例）：
 *   - 逐产品子进程隔离：一次 WASM abort / 内存泄漏不带垮驱动，OCCT wasm 堆每产品全新；
 *   - 串行，同一时刻只有一个 worker；超时 SIGKILL，TIMEOUT 行如实记录、不盲目重试；
 *   - stdout 一行 JSON 一个产品（flush），长跑可观察；
 *   - 全部文本读写显式 UTF-8。
 */

import { spawn, execSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..');
// 本机布局：语料与产物库都在仓库兄弟目录（方案原文的 D:/Faicad/* → C:\my/*）。
const DEFAULT_CORPUS = resolve(repoRoot, '..', 'F-cad', 'FreeCAD-library');
const DEFAULT_OUT = resolve(repoRoot, '..', 'fcstd-port', 'out', 'purity-baseline.json');
const DEFAULT_BUCKETS = resolve(repoRoot, '..', 'fcstd-port', 'out', 'brep-dependency-buckets.md');

function arg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

// ---------------------------------------------------------------------------
// Worker mode: convert ONE product in this child process, print one row.
// Fresh process per product = fresh OCCT wasm heap + SIGKILL-able timeout.
// ---------------------------------------------------------------------------
async function runWorkerOne(abs, rel) {
  const { convertFcstdFile } = await import('../src/convert.ts');
  const { readZipEntries } = await import('@faicad/faijs/io/zip');
  const { unpackFcstd, memberText } = await import('../src/unpack.ts');
  const { parseDocumentXml } = await import('../src/document.ts');
  const { isL3PrimeCertified } = await import('../src/l3-prime.ts');
  const { isOk } = await import('@faicad/faijs/api/result');

  const t0 = Date.now();
  const row = { rel, file: abs.replace(/^.*[/\\]/, ''), elapsedMs: 0 };
  try {
    const summary = await convertFcstdFile(abs, { keepGappedContainer: true });
    row.elapsedMs = Date.now() - t0;
    row.ok = summary.ok;
    row.gaps = summary.gaps;
    row.counts = summary.counts;
    row.sketches = summary.sketches;
    row.error = summary.error;
    row.status = summary.ok ? 'CONVERTED'
      : summary.error !== undefined ? 'FAILED'
      : 'GAPPED';

    // Purity metrics come from the container bytes themselves (not from the
    // summary): emitted model code + assets + mapping ledger.
    if (summary.zip) {
      const members = new Map(readZipEntries(summary.zip));
      let importBrepCalls = 0;
      let sketchCalls = 0;
      let profileCalls = 0;
      let sketchOnPlaneCalls = 0;
      let assetBrpCount = 0;
      let contourAssets = 0;
      const opHistogram = new Map();
      for (const [path, bytes] of members) {
        if (/^model\/.*\.(?:faijs|fai\.js)$/.test(path)) {
          const text = new TextDecoder().decode(bytes);
          const re = /\bcad\.([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/g;
          let m;
          while ((m = re.exec(text)) !== null) {
            const op = m[1];
            opHistogram.set(op, (opHistogram.get(op) ?? 0) + 1);
            if (op === 'import_brep') importBrepCalls++;
            // L1 草图族的真实发射名是 `cad.createSketch(`；旧口径只认 `sketch`，
            // 会把纯参数化产品全量误判成 L0（2026-12-19 基线复跑时发现并修正）。
            else if (op === 'sketch' || op === 'createSketch') sketchCalls++;
            else if (op === 'profile') profileCalls++;
            else if (op === 'sketchOnPlane') sketchOnPlaneCalls++;
          }
        } else if (/^assets\/.*\.brp$/i.test(path)) {
          assetBrpCount++;
        } else if (/^assets\/.*\.contour\.json$/.test(path)) {
          contourAssets++;
        }
      }
      row.purity = {
        importBrepCalls,
        sketchCalls,
        profileCalls,
        sketchOnPlaneCalls,
        assetBrpCount,
        contourAssets,
        opHistogram: Object.fromEntries([...opHistogram.entries()].sort((a, b) => b[1] - a[1])),
      };

      // mapping.json: per-object dispositions + shape-asset family attribution.
      const mappingBytes = members.get('mapping.json');
      if (mappingBytes) {
        const mapping = JSON.parse(new TextDecoder().decode(mappingBytes));
        const dispositions = new Map();
        const reasons = new Map();
        const levels = new Map();
        const shapeAssetObjects = [];
        const l3PrimeObjects = [];
        for (const o of mapping.objects ?? []) {
          dispositions.set(o.disposition, (dispositions.get(o.disposition) ?? 0) + 1);
          if (o.reason) reasons.set(o.reason, (reasons.get(o.reason) ?? 0) + 1);
          if (o.parametricLevel) levels.set(o.parametricLevel, (levels.get(o.parametricLevel) ?? 0) + 1);
          if (o.reason === 'shape-asset') {
            shapeAssetObjects.push({ name: o.name, type: o.type, translated: o.disposition === 'translated' });
          }
          // L3′ 认证候选：登记齐全的对象按四元组放行（§5.2）。保留
          // name/type/reason/asset，供基线报告出「认证冻结件清单」；未认证
          // 的 import_brep 发射按构造不会存在（转换期已拒绝），但字段仍在，
          // certified=false 即为回归信号。
          if (o.parametricLevel === 'L3-prime') {
            l3PrimeObjects.push({
              name: o.name,
              type: o.type,
              reason: o.reason ?? '',
              asset: o.provenance?.asset ?? '',
              certified: isL3PrimeCertified(o),
            });
          }
        }
        row.mapping = {
          dispositions: Object.fromEntries([...dispositions.entries()].sort()),
          reasons: Object.fromEntries([...reasons.entries()].sort((a, b) => b[1] - a[1])),
          levels: Object.fromEntries([...levels.entries()].sort()),
        };
        // N7/P5-1: static ledger invariants + archive contract checked on the
        // produced mapping.json itself (no kernel/FreeCAD needed).
        const { checkGateLedgerInvariants } = await import('../src/gate-coverage.ts');
        const { validateArchiveContract } = await import('../src/archive-contract.ts');
        row.gateLedgerViolations = checkGateLedgerInvariants(mapping);
        row.archiveContractErrors = validateArchiveContract(mapping);
        row.l3Prime = l3PrimeObjects;
        // E6 vs E7 attribution needs the SubShape evidence from Document.xml —
        // re-unpack is cheap (fflate, milliseconds) versus a second convert.
        if (shapeAssetObjects.length > 0) {
          const raw = await import('node:fs').then((fs) => new Uint8Array(fs.readFileSync(abs)));
          const unpacked = unpackFcstd(raw);
          if (isOk(unpacked)) {
            const xml = memberText(unpacked.value, 'Document.xml');
            const doc = xml !== undefined ? await parseDocumentXml(xml) : undefined;
            if (doc && isOk(doc)) {
              const byName = new Map(doc.value.objects.map((o) => [o.name, o]));
              for (const sa of shapeAssetObjects) {
                const o = byName.get(sa.name);
                sa.viaSubShape = o !== undefined && o.properties.has('SubShape');
              }
            }
          }
        }
        row.shapeAssetObjects = shapeAssetObjects;
      }

      // Product-level parametric level (plan §1.2 ladder): L3 beats L2 beats L1.
      // L3′（认证冻结）优先标注：只要存在认证登记对象即计 L3-prime；仍有
      // import_brep 调用却无认证登记属回归信号，保留为 L3 让报告区分。
      if (row.purity) {
        const l3p = row.l3Prime ?? [];
        row.purity.level = l3p.length > 0 ? 'L3-prime'
          : importBrepCalls > 0 ? 'L3'
          : (profileCalls > 0 || sketchOnPlaneCalls > 0 || contourAssets > 0) ? 'L2'
          : sketchCalls > 0 ? 'L1' : 'L0';
      }
    }
  } catch (e) {
    row.status = 'FAILED';
    row.error = String(e && e.message ? e.message : e).slice(0, 200);
    row.elapsedMs = Date.now() - t0;
  }
  process.stdout.write('__CENSUS_ROW__' + JSON.stringify(row) + '\n');
}

// ---------------------------------------------------------------------------
// Driver mode
// ---------------------------------------------------------------------------
async function main() {
  const { spawn } = await import('node:child_process');
  const { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } = await import('node:fs');
  const { dirname, join, resolve } = await import('node:path');
  const { execSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');

  const corpus = resolve(arg('--corpus') ?? DEFAULT_CORPUS);
  const outJson = resolve(arg('--out') ?? DEFAULT_OUT);
  const bucketsMd = resolve(arg('--buckets') ?? DEFAULT_BUCKETS);
  const onlyList = arg('--only');
  const wantAll = process.argv.includes('--all');
  const sampleN = arg('--sample') !== undefined ? Number(arg('--sample')) : 300;
  const timeoutSec = arg('--timeout') !== undefined ? Number(arg('--timeout')) : 120;
  const skip = arg('--skip') !== undefined ? Number(arg('--skip')) : 0;
  const limit = arg('--limit') !== undefined ? Number(arg('--limit')) : Infinity;

  if (!existsSync(corpus)) {
    console.error(`corpus not found: ${corpus}`);
    process.exit(2);
  }

  // Enumerate corpus rels (skip .FCStd1 backups — README 首任务口径).
  const rels = [];
  const walk = (dir, prefix) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix === '' ? e.name : `${prefix}/${e.name}`;
      if (e.isDirectory()) walk(join(dir, e.name), rel);
      else if (/\.fcstd$/i.test(e.name)) rels.push(rel);
    }
  };
  walk(corpus, '');
  rels.sort();

  // Target selection: --only > --all > uniform stride sample (deterministic).
  let targets;
  let sampleSpec;
  if (onlyList) {
    targets = readFileSync(onlyList, 'utf8')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'))
      .map((l) => l.replace(/\\/g, '/'));
    sampleSpec = { mode: 'only', list: onlyList };
  } else if (wantAll) {
    targets = rels;
    sampleSpec = { mode: 'all', total: rels.length };
  } else {
    const stride = Math.max(1, Math.floor(rels.length / sampleN));
    targets = [];
    for (let i = 0; i * stride < rels.length && targets.length < sampleN; i++) {
      targets.push(rels[i * stride]);
    }
    sampleSpec = { mode: 'stride', total: rels.length, stride, picked: targets.length };
  }
  targets = targets.slice(skip, limit === Infinity ? undefined : skip + limit);

  // Engine metadata — the baseline is only authoritative with its engine pinned.
  const faijsVersion = JSON.parse(readFileSync(join(repoRoot, 'node_modules', '@faicad', 'faijs', 'package.json'), 'utf8')).version;
  const pkgVersion = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')).version;
  let gitHead = 'unknown';
  try {
    gitHead = execSync('git rev-parse HEAD', { cwd: repoRoot, encoding: 'utf8' }).trim();
  } catch { /* not a git checkout — record unknown */ }

  const runWorker = (abs, rel) => new Promise((resolveP) => {
    const child = spawn(
      process.execPath,
      [
        join(repoRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs'),
        fileURLToPath(new URL(import.meta.url)),
        '--worker-one', abs,
        '--rel', rel,
      ],
      { stdio: ['ignore', 'pipe', 'inherit'] },
    );
    let out = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolveP({ status: 'TIMEOUT' });
    }, timeoutSec * 1000);
    child.stdout.on('data', (d) => { out += d.toString(); });
    child.on('close', () => {
      clearTimeout(timer);
      const marker = out.lastIndexOf('__CENSUS_ROW__');
      if (marker >= 0) {
        try {
          resolveP(JSON.parse(out.slice(marker + '__CENSUS_ROW__'.length)));
          return;
        } catch { /* fall through */ }
      }
      resolveP({ rel, status: 'FAILED', error: `worker died without a row${out ? ` — ${out.slice(-160)}` : ''}` });
    });
  });

  const rows = [];
  let n = 0;
  for (const rel of targets) {
    n++;
    const abs = join(corpus, rel);
    if (!existsSync(abs)) {
      const row = { rel, status: 'MISSING' };
      rows.push(row);
      console.log(JSON.stringify(row));
      continue;
    }
    const row = await runWorker(abs, rel);
    row.rel = rel;
    rows.push(row);
    const p = row.purity ?? {};
    console.log(JSON.stringify({
      i: n, rel,
      status: row.status,
      level: p.level,
      importBrep: p.importBrepCalls ?? 0,
      brpAssets: p.assetBrpCount ?? 0,
      l3p: Array.isArray(row.l3Prime) ? row.l3Prime.length : 0,
      gaps: (row.gaps ?? []).length,
      ms: row.elapsedMs,
    }));
  }

  // ---------------------------------------------------------------------------
  // Aggregation
  // ---------------------------------------------------------------------------
  const total = rows.length;
  const byStatus = new Map();
  for (const r of rows) byStatus.set(r.status, (byStatus.get(r.status) ?? 0) + 1);

  let productsWithImportBrep = 0;
  let totalImportBrepCalls = 0;
  let productsWithBrpAssets = 0;
  let totalBrpAssets = 0;
  const levelHistogram = new Map();
  const opTotals = new Map();
  const gapReasons = new Map();
  const shapeAssetByType = new Map(); // type -> {products, objects, viaSubShape}
  const dispositionTotals = new Map();
  const reasonTotals = new Map();
  const sketchTotals = { total: 0, l0: 0, l1: 0, l2: 0 };
  // L3′ 认证冻结件汇总（方案 §5.2）：对象数 / 产品数 / 类型直方图 / 未认证残留。
  let productsWithL3Prime = 0;
  let totalL3PrimeObjects = 0;
  let uncertifiedL3Prime = 0;
  const l3PrimeByType = new Map(); // type -> {objects, products:Set}
  let productsWithGateLedgerViolations = 0;
  let gateLedgerViolationCount = 0;
  let productsWithArchiveContractErrors = 0;
  let archiveContractErrorCount = 0;

  for (const r of rows) {
    const p = r.purity;
    if (p) {
      if (p.importBrepCalls > 0) {
        productsWithImportBrep++;
        totalImportBrepCalls += p.importBrepCalls;
      }
      if (p.assetBrpCount > 0) {
        productsWithBrpAssets++;
        totalBrpAssets += p.assetBrpCount;
      }
      levelHistogram.set(p.level, (levelHistogram.get(p.level) ?? 0) + 1);
      for (const [op, c] of Object.entries(p.opHistogram ?? {})) {
        opTotals.set(op, (opTotals.get(op) ?? 0) + c);
      }
    }
    for (const g of r.gaps ?? []) {
      const family = normalizeGapReason(g.reason);
      gapReasons.set(family, (gapReasons.get(family) ?? 0) + 1);
    }
    for (const sa of r.shapeAssetObjects ?? []) {
      const bucket = shapeAssetByType.get(sa.type) ?? { products: new Set(), objects: 0, viaSubShape: 0, sampleRels: [] };
      bucket.products.add(r.rel);
      bucket.objects++;
      if (sa.viaSubShape) bucket.viaSubShape++;
      if (!bucket.sampleRels.includes(r.rel) && bucket.sampleRels.length < 5) bucket.sampleRels.push(r.rel);
      shapeAssetByType.set(sa.type, bucket);
    }
    if (r.mapping) {
      for (const [d, c] of Object.entries(r.mapping.dispositions ?? {})) {
        dispositionTotals.set(d, (dispositionTotals.get(d) ?? 0) + c);
      }
      for (const [reason, c] of Object.entries(r.mapping.reasons ?? {})) {
        reasonTotals.set(reason, (reasonTotals.get(reason) ?? 0) + c);
      }
    }
    if (Array.isArray(r.l3Prime) && r.l3Prime.length > 0) {
      productsWithL3Prime++;
      totalL3PrimeObjects += r.l3Prime.length;
      for (const o of r.l3Prime) {
        if (!o.certified) uncertifiedL3Prime++;
        const bucket = l3PrimeByType.get(o.type) ?? { objects: 0, products: new Set() };
        bucket.objects++;
        bucket.products.add(r.rel);
        l3PrimeByType.set(o.type, bucket);
      }
    }
    if (r.sketches) {
      sketchTotals.total += r.sketches.total;
      sketchTotals.l0 += r.sketches.l0;
      sketchTotals.l1 += r.sketches.l1;
      sketchTotals.l2 += r.sketches.l2;
    }
    if (Array.isArray(r.gateLedgerViolations) && r.gateLedgerViolations.length > 0) {
      productsWithGateLedgerViolations++;
      gateLedgerViolationCount += r.gateLedgerViolations.length;
    }
    if (Array.isArray(r.archiveContractErrors) && r.archiveContractErrors.length > 0) {
      productsWithArchiveContractErrors++;
      archiveContractErrorCount += r.archiveContractErrors.length;
    }
  }

  const summary = {
    total,
    byStatus: Object.fromEntries([...byStatus.entries()].sort()),
    productsWithImportBrep,
    totalImportBrepCalls,
    productsWithBrpAssets,
    totalBrpAssets,
    levelHistogram: Object.fromEntries([...levelHistogram.entries()].sort()),
    opTotals: Object.fromEntries([...opTotals.entries()].sort((a, b) => b[1] - a[1])),
    gapReasons: Object.fromEntries([...gapReasons.entries()].sort((a, b) => b[1] - a[1])),
    shapeAssetByType: [...shapeAssetByType.entries()]
      .map(([type, b]) => ({ type, products: b.products.size, objects: b.objects, viaSubShape: b.viaSubShape, sampleRels: b.sampleRels }))
      .sort((a, b) => b.products - a.products),
    dispositionTotals: Object.fromEntries([...dispositionTotals.entries()].sort()),
    reasonTotals: Object.fromEntries([...reasonTotals.entries()].sort((a, b) => b[1] - a[1])),
    sketchTotals,
    l3Prime: {
      products: productsWithL3Prime,
      objects: totalL3PrimeObjects,
      uncertified: uncertifiedL3Prime,
      byType: [...l3PrimeByType.entries()]
        .map(([type, b]) => ({ type, objects: b.objects, products: b.products.size }))
        .sort((a, b) => b.objects - a.objects),
    },
    gateLedger: {
      productsWithViolations: productsWithGateLedgerViolations,
      violations: gateLedgerViolationCount,
    },
    archiveContract: {
      productsWithErrors: productsWithArchiveContractErrors,
      errors: archiveContractErrorCount,
    },
  };

  const baseline = {
    meta: {
      date: new Date().toISOString(),
      engine: { package: '@faicad/faijs-freecad', version: pkgVersion, faijs: faijsVersion, gitHead },
      corpus,
      sample: sampleSpec,
      timeoutSec,
    },
    summary,
    rows,
  };

  mkdirSync(dirname(outJson), { recursive: true });
  writeFileSync(outJson, JSON.stringify(baseline, null, 2), 'utf8');

  // Buckets markdown — P2 选点依据（根对象类型 × 触发入口近似）。
  const md = [];
  md.push('# BREP 依赖分桶表（P0 纯度基线）');
  md.push('');
  md.push(`- 生成：scripts/purity-census.mjs，引擎 @faicad/faijs-freecad ${pkgVersion} / @faicad/faijs ${faijsVersion} / git ${gitHead.slice(0, 12)}`);
  md.push(`- 语料：${corpus}`);
  md.push(`- 抽样：${JSON.stringify(sampleSpec)}；共 ${total} 产品（${JSON.stringify(summary.byStatus)}）`);
  md.push(`- 含 cad.import_brep 产品：${productsWithImportBrep}/${total}（${(100 * productsWithImportBrep / Math.max(1, total)).toFixed(1)}%），共 ${totalImportBrepCalls} 次调用`);
  md.push(`- 含 assets/*.brp 产品：${productsWithBrpAssets}/${total}，共 ${totalBrpAssets} 个`);
  md.push('');
  md.push('## 产品级参数化阶梯分布');
  md.push('');
  md.push('| level | 产品数 |');
  md.push('|---|---:|');
  for (const [lvl, c] of Object.entries(summary.levelHistogram)) md.push(`| ${lvl} | ${c} |`);
  md.push('');
  md.push('## L3′ 认证冻结件（方案 §5.2）');
  md.push('');
  md.push(`- 含 L3′ 对象的产品：${summary.l3Prime.products}/${total}，对象共 ${summary.l3Prime.objects} 个，未认证残留 ${summary.l3Prime.uncertified}`);
  md.push('- 口径：四元组齐全（asset + sha256 + l1Attempt + l2Attempt + apiChecked）才计入；几何对错由 parity/e2e 裁决，本表**不**为其背书。');
  md.push('');
  md.push('| 对象类型 | 对象数 | 产品数 |');
  md.push('|---|---:|---:|');
  for (const b of summary.l3Prime.byType) md.push(`| ${b.type} | ${b.objects} | ${b.products} |`);
  md.push('');
  md.push('## shape-asset 对象分桶（根对象类型 → 触发入口近似）');
  md.push('');
  md.push('入口近似口径：`viaSubShape>0` → E6（SubShape 结果缓存）；类型在白名单 → E5（白名单分支内的冻结回退）；');
  md.push('否则 → E7（非白名单 + .brp 即 import_brep / Part::Feature 零调用 translated）。');
  md.push('');
  md.push('| 对象类型 | 产品数 | 对象数 | 经 SubShape(E6) | 入口近似 | 样例 rel |');
  md.push('|---|---:|---:|---:|---|---|');
  for (const b of summary.shapeAssetByType) {
    const entry = b.viaSubShape > 0 ? 'E6' : isWhitelistedType(b.type) ? 'E5' : 'E7';
    md.push(`| ${b.type} | ${b.products} | ${b.objects} | ${b.viaSubShape} | ${entry} | ${b.sampleRels.slice(0, 2).map((r) => `\`${r}\``).join('<br>')} |`);
  }
  md.push('');
  md.push('## CONV-FAIL gap reason 直方图（family 归一）');
  md.push('');
  md.push('| reason family | 次数 |');
  md.push('|---|---:|');
  for (const [reason, c] of Object.entries(summary.gapReasons)) md.push(`| ${reason} | ${c} |`);
  md.push('');
  mkdirSync(dirname(bucketsMd), { recursive: true });
  writeFileSync(bucketsMd, md.join('\n') + '\n', 'utf8');

  console.log(`\n=== purity census done: ${total} products → ${outJson} ===`);
  console.log(`buckets: ${bucketsMd}`);
  console.log(`gateLedger: ${gateLedgerViolationCount} violations in ${productsWithGateLedgerViolations} products; archiveContract: ${archiveContractErrorCount} errors in ${productsWithArchiveContractErrors} products`);
  if (process.argv.includes('--strict-gate-ledger')
    && (gateLedgerViolationCount > 0 || archiveContractErrorCount > 0)) {
    console.error('strict gate-ledger/archive-contract check failed');
    process.exitCode = 1;
  }
}

/** Gap reason family 归一：取首 token（冒号前），保留 type-not-whitelisted 的类型明细。 */
function normalizeGapReason(reason) {
  const head = String(reason).split(':')[0].trim();
  if (head === 'type-not-whitelisted') {
    const m = /type-not-whitelisted:\s*(.+)$/.exec(String(reason));
    return m ? `type-not-whitelisted: ${m[1].trim()}` : head;
  }
  return head;
}

/** 白名单镜像（feature-translate.ts WHITELIST 的只读副本，仅供分桶入口近似标注）。 */
const WHITELIST_TYPES = new Set([
  'Part::Box', 'Part::Cylinder', 'Part::Cut', 'Part::MultiFuse', 'Part::Extrusion',
  'PartDesign::Pad', 'PartDesign::Pocket', 'PartDesign::Revolution', 'PartDesign::Groove',
  'PartDesign::LinearPattern', 'PartDesign::PolarPattern', 'PartDesign::Mirrored',
  'PartDesign::Fillet', 'PartDesign::Chamfer', 'Part::Compound', 'Part::Sphere',
  'Part::Mirroring', 'Part::Revolution', 'Part::Fuse', 'Part::Chamfer', 'Part::Fillet',
  'Part::Sweep', 'Part::Loft', 'Part::Helix',
]);
function isWhitelistedType(type) {
  return WHITELIST_TYPES.has(type);
}

if (process.argv.includes('--worker-one')) {
  const abs = arg('--worker-one');
  const rel = arg('--rel') ?? '';
  await runWorkerOne(abs, rel);
} else {
  await main();
}
