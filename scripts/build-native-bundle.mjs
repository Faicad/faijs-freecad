#!/usr/bin/env node
// 构建 native rehearsal bundle：dist/to-fcstd/native-bundle.js
// 复用 src/to-fcstd/rehearse-core.ts，把 @faicad/faijs/* 与 node:* 全部映射到 native shim，
// 禁止把任何 @faicad/faijs core 代码或 Node 内建模块打进 bundle（由 FaijsHost 提供唯一运行时）。
import { build } from 'esbuild';
import { readFileSync, mkdirSync, existsSync, statSync, copyFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const SHIMS = resolve(ROOT, 'native', 'shims');
const OUT = resolve(ROOT, 'dist', 'to-fcstd', 'native-bundle.js');

const NODE_WHITELIST = {
  'node:fs': resolve(SHIMS, 'node-fs.mjs'),
  'node:path': resolve(SHIMS, 'node-path.mjs'),
  'node:url': resolve(SHIMS, 'node-url.mjs'),
};

const FAIJS_SUBPATHS = {
  '@faicad/faijs/cad-runtime/runtime': resolve(SHIMS, 'faijs-runtime.mjs'),
  '@faicad/faijs/node': resolve(SHIMS, 'faijs-node.mjs'),
  '@faicad/faijs/identity': resolve(SHIMS, 'faijs-identity.mjs'),
  '@faicad/faijs/occt-kernel/occtKernel': resolve(SHIMS, 'faijs-occt-kernel.mjs'),
  '@faicad/faijs/shape': resolve(SHIMS, 'faijs-shape.mjs'),
  '@faicad/faijs/brep/handle-bridge': resolve(SHIMS, 'faijs-handle-bridge.mjs'),
  '@faicad/faijs/api/cadquery-selectors': resolve(SHIMS, 'faijs-selectors.mjs'),
  '@faicad/faijs/brep/text/fontRegistry': resolve(SHIMS, 'faijs-font-registry.mjs'),
  '@faicad/faijs-all/dist-bundled/faijs-mesh/node.js': resolve(SHIMS, 'faijs-mesh.mjs'),
};

const staticGatePlugin = {
  name: 'faijs-freecad-native-gate',
  setup(b) {
    b.onResolve({ filter: /^node:/ }, (args) => {
      const mapped = NODE_WHITELIST[args.path];
      if (!mapped) return { errors: [{ text: `forbidden node builtin in native rehearsal bundle: ${args.path} (importer ${args.importer})` }] };
      return { path: mapped };
    });
    b.onResolve({ filter: /^@faicad\/faijs/ }, (args) => {
      const mapped = FAIJS_SUBPATHS[args.path];
      if (!mapped) return { errors: [{ text: `unmapped faijs import for native rehearsal bundle: ${args.path} (importer ${args.importer})` }] };
      return { path: mapped };
    });
  },
};

const banner = `(function(){
  var g = globalThis.__headlessGlobals || {};
  if (typeof globalThis.process === 'undefined') {
    globalThis.process = {
      env: Object.assign({}, g.env || {}),
      cwd: function(){ return g.cwd || 'C:\\\\'; },
      platform: 'win32', arch: 'x64', version: 'v22.0.0', versions: {},
      argv: [],
      nextTick: function(fn){ Promise.resolve().then(fn); },
      exit: function(code){ throw new Error('process.exit is not supported in native bundle: ' + code); }
    };
  }
  globalThis.global = globalThis;
  if (typeof globalThis.Buffer === 'undefined') {
    globalThis.Buffer = {
      byteLength: function(s){ if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(String(s)).length; return String(s).length * 3; },
      from: function(v){ return v instanceof Uint8Array ? v : new Uint8Array(v); },
      isBuffer: function(){ return false; }
    };
  }
})();`;

mkdirSync(dirname(OUT), { recursive: true });
const result = await build({
  entryPoints: [resolve(ROOT, 'native', 'rehearse-entry.ts')],
  outfile: OUT,
  bundle: true,
  format: 'iife',
  globalName: 'FaijsFcstdNativeBundle',
  platform: 'neutral',
  target: ['es2020'],
  plugins: [staticGatePlugin],
  banner: { js: banner },
  metafile: true,
  logLevel: 'warning',
});

const inputs = Object.keys(result.metafile?.inputs ?? {});
const dup = inputs.filter((p) => /node_modules[\\/]@faicad[\\/]faijs/.test(p.replace(/\//g, '/')));
if (dup.length > 0) {
  console.error('build-native-bundle failed: bundled a @faicad/faijs core copy:');
  for (const p of dup) console.error('  ' + p);
  process.exit(1);
}
if (!existsSync(OUT) || statSync(OUT).size === 0) {
  console.error('build-native-bundle failed: output missing or empty');
  process.exit(1);
}
// 双重保险：bundle 不得含 release boundary 禁止的 spawn/freecad 入口字样。
const text = readFileSync(OUT, 'utf8');
if (/\bchild_process\b|freecadcmd|FREECADCMD/i.test(text)) {
  console.error('build-native-bundle failed: bundle contains forbidden spawn/freecad token');
  process.exit(1);
}
console.log(`native rehearsal bundle built: ${OUT} (${(statSync(OUT).size / 1024).toFixed(1)} KiB, ${inputs.length} modules)`);

// planegcs 1.2.0 求解器 wasm：随 dist 发布，native worker 用 setSketchSolverInitFn 注册。
const PLANEGCS_SRC = resolve(ROOT, 'native', 'assets', 'planegcs.wasm');
const PLANEGCS_OUT_DIR = resolve(ROOT, 'dist', 'to-fcstd', 'native-assets');
const PLANEGCS_OUT = resolve(PLANEGCS_OUT_DIR, 'planegcs.wasm');
const PLANEGCS_SHA256 = '039601df53b11cd06d0f8626cd2e9422b07aca31b18db9ba437b7d26cf5594c5';
if (!existsSync(PLANEGCS_SRC)) {
  console.error(`build-native-bundle failed: missing ${PLANEGCS_SRC}`);
  process.exit(1);
}
const sha = createHash('sha256').update(readFileSync(PLANEGCS_SRC)).digest('hex');
if (sha !== PLANEGCS_SHA256) {
  console.error(`build-native-bundle failed: planegcs.wasm sha256 mismatch (${sha})`);
  process.exit(1);
}
mkdirSync(PLANEGCS_OUT_DIR, { recursive: true });
copyFileSync(PLANEGCS_SRC, PLANEGCS_OUT);
console.log(`native sketch solver wasm staged: ${PLANEGCS_OUT} (${statSync(PLANEGCS_OUT).size} bytes)`);
