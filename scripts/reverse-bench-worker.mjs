/**
 * MATCH 反向转换单件 worker：fixtures/bench/MATCH/<rel>/（`.fai` 产物 + 解出的 model/ assets/）
 * → faijs 脚本（按相对 import 内联为单脚本）→ `convertFaijsToFcstd` → `<outRoot>/<rel>/<rel>.FCStd`。
 *
 * 与 bench-worker.ts 同因：每件独立子进程（occt-wasm 堆隔离 + 硬超时杀点）。
 * stdout 末行固定 `__REV_ROW__<json>`。
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, posix } from 'node:path';
import { convertFaijsToFcstd } from '../dist/to-fcstd/convert.js';
import { ledgerCoverage } from '../dist/to-fcstd/coverage.js';
import { FcGapError } from '../dist/to-fcstd/ir.js';

const fixtureDir = resolve(process.argv[2] ?? '');
const outRoot = resolve(process.argv[3] ?? '');
if (!fixtureDir || !existsSync(fixtureDir) || !outRoot) {
  console.error('usage: node scripts/reverse-bench-worker.mjs <fixtureDir> <outRoot>');
  process.exit(2);
}
const rel = basename(fixtureDir);

function walkFiles(dir, acc = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walkFiles(p, acc);
    else acc.push(p);
  }
  return acc;
}

/** 读取 fixture 的 manifest 与 model 源码表（key 为相对 fixture 根的 POSIX 路径）。 */
function loadFixture() {
  const manifest = JSON.parse(readFileSync(join(fixtureDir, 'manifest.json'), 'utf8'));
  const modelDir = join(fixtureDir, 'model');
  const sources = new Map();
  if (existsSync(modelDir)) {
    for (const p of walkFiles(modelDir)) {
      // Accept both the current `.faijs` and the legacy `.fai.js` so committed
      // reference fixtures stay readable after the 0.53.x suffix rename.
      if (!/\.(?:faijs|fai\.js)$/i.test(p)) continue;
      sources.set(relative(fixtureDir, p).replaceAll('\\', '/'), readFileSync(p, 'utf8'));
    }
  }
  // product.fai 内的 model/** 是权威容器成员（与解出的 model/ 同源，兜底取之）。
  const zipPath = join(fixtureDir, 'product.fai');
  if (existsSync(zipPath)) {
    const { unzipSync } = awaitImportFflate();
    const members = unzipSync(new Uint8Array(readFileSync(zipPath)));
    for (const [k, v] of Object.entries(members)) {
      if (/^model\/.*\.(?:faijs|fai\.js)$/i.test(k) && !sources.has(k)) {
        sources.set(k, new TextDecoder().decode(v));
      }
    }
  }
  return { manifest, sources };
}

let fflateMod;
function awaitImportFflate() {
  if (!fflateMod) throw new Error('fflate not loaded');
  return fflateMod;
}
fflateMod = await import('fflate');

/** 资产表：assets/<name>.brp 的 key 按资产名（去 .brp 后缀，rehearse 的 assetLookupKeys 兼容）。 */
function loadAssets() {
  const assets = {};
  const add = (name, bytes) => {
    assets[name] = bytes;
    assets[name.replace(/\.(?:brp|brep|step|stp)$/i, '')] = bytes;
  };
  const assetsDir = join(fixtureDir, 'assets');
  if (existsSync(assetsDir)) {
    for (const p of walkFiles(assetsDir)) {
      const n = basename(p);
      if (/\.(?:brp|brep|step|stp)$/i.test(n)) add(n, new Uint8Array(readFileSync(p)));
    }
  }
  const zipPath = join(fixtureDir, 'product.fai');
  if (existsSync(zipPath)) {
    const members = fflateMod.unzipSync(new Uint8Array(readFileSync(zipPath)));
    for (const [k, v] of Object.entries(members)) {
      if (/^assets\/.+\.(?:brp|brep|step|stp)$/i.test(k)) {
        const n = basename(k);
        if (!assets[n]) add(n, new Uint8Array(v));
      }
    }
  }
  return assets;
}

const IMPORT_RE = /^\s*import\s+(.+?)\s+from\s+['"]([^'"]+)['"]\s*;?\s*(?:\/\/.*)?$/;

/**
 * 把 faijs 多模块容器脚本按相对 import 内联为单脚本（convertFaijsToFcstd 的输入约定是单脚本）。
 * 只处理 fcstd→faijs 产物使用的 `import { a, b as c } from './x.faijs'` / `import * as ns` 形态；
 * 其它形态（注册库导入等）留给转换前端按原规则判定。
 */
function flattenModule(entryKey, sources, stack = []) {
  if (stack.includes(entryKey)) throw new Error(`circular module import: ${[...stack, entryKey].join(' -> ')}`);
  const code = sources.get(entryKey);
  if (code === undefined) throw new Error(`module not found in fixture: ${entryKey}`);
  const lines = code.split(/\r?\n/);
  const prefix = [];
  const body = [];
  let strippedExport = 0;
  for (const line of lines) {
    const m = IMPORT_RE.exec(line);
    if (m) {
      const spec = m[1].trim();
      const source = m[2];
      if (!source.startsWith('.')) {
        // 非相对导入：保留原行，让转换前端判定（已注册库或 gap）。
        body.push(line);
        continue;
      }
      const target = posix.normalize(posix.join(posix.dirname(entryKey), source));
      const inlined = flattenModule(target, sources, [...stack, entryKey]);
      prefix.push(inlined);
      if (spec.startsWith('{') && spec.endsWith('}')) {
        const aliases = [];
        for (const part of spec.slice(1, -1).split(',').map((s) => s.trim()).filter(Boolean)) {
          const mm = /^([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)$/.exec(part);
          if (mm && mm[1] !== mm[2]) aliases.push(`const ${mm[2]} = ${mm[1]};`);
        }
        if (aliases.length > 0) prefix.push(aliases.join('\n'));
      } else if (spec.startsWith('* as ')) {
        // 命名空间导入内联无法在不改变语义的情况下表达：显式失败，不静默猜。
        throw new Error(`unsupported namespace import in ${entryKey}: ${line.trim()}`);
      }
      continue;
    }
    // 常见 export 前缀剥离（本批产物无 export，兼容其它容器产物）。
    if (/^\s*export\s+(?:let|const|var|function)\b/.test(line)) {
      strippedExport++;
      body.push(line.replace(/^(\s*)export\s+/, '$1'));
      continue;
    }
    if (/^\s*export\s*\{[^}]*\}\s*;?\s*$/.test(line)) {
      strippedExport++;
      continue;
    }
    body.push(line);
  }
  return [...prefix, ...body].join('\n');
}

const row = { rel, ok: false, out: null };

try {
  const { manifest, sources } = loadFixture();
  const models = Array.isArray(manifest.models) ? manifest.models : [];
  const entry = models[0]?.entry ?? 'model/main.faijs';
  const code = flattenModule(entry, sources);
  const assets = loadAssets();
  const t0 = Date.now();
  const res = await convertFaijsToFcstd(code, { label: rel, assets });
  row.elapsedMs = Date.now() - t0;
  const outDir = join(outRoot, rel);
  mkdirSync(outDir, { recursive: true });
  const outPath = join(outDir, `${rel}.FCStd`);
  writeFileSync(outPath, res.bytes);
  row.out = outPath;
  row.ok = true;
  row.entry = entry;
  row.modules = [...sources.keys()];
  row.assets = Object.keys(assets).filter((k) => !/\.(?:brp|brep|step|stp)$/i.test(k));
  const cov = ledgerCoverage(res.ledger);
  row.nodes = res.model.nodes.length;
  row.counts = cov.counts;
  row.coverage = { modelingStatements: cov.modelingStatements, nativeParametric: cov.nativeParametric, ratio: cov.coverage };
  row.byCallee = Object.fromEntries(Object.entries(cov.byCallee).map(([k, v]) => [k, v.counts]));
} catch (e) {
  if (e instanceof FcGapError) {
    row.ok = false;
    row.error = 'gap';
    row.gaps = e.gaps.map((g) => ({ statementId: g.statementId, callee: g.callee, reason: g.reason }));
  } else {
    row.ok = false;
    row.error = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
  }
}

console.log('__REV_ROW__' + JSON.stringify(row));