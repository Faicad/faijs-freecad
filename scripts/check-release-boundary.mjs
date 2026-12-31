#!/usr/bin/env node
/**
 * P5-4 (N7) release boundary static check.
 *
 * Verifies that the npm package contents cannot invoke FreeCAD or depend on
 * repository-only scripts:
 *   - package.json#files only ships dist/ (+ NOTICE/LICENSE), never scripts/;
 *   - bin/exports point into dist/;
 *   - built dist/ JS contains no FreeCAD executable / process-spawn / path
 *     probing patterns and no import escaping into scripts/.
 *
 * Run after `npm run build` (CI: release-boundary job without FreeCAD).
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const distDir = resolve(process.argv.includes('--dist')
  ? process.argv[process.argv.indexOf('--dist') + 1]
  : join(repoRoot, 'dist'));

const errors = [];
const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));

// 1. package files whitelist
const files = Array.isArray(pkg.files) ? pkg.files : [];
if (files.length === 0) errors.push('package.json#files is empty');
for (const entry of files) {
  const norm = String(entry).replace(/\\/g, '/').replace(/^\.\//, '');
  if (norm !== 'dist' && !norm.startsWith('dist/') && norm !== 'NOTICE' && norm !== 'LICENSE') {
    errors.push(`package.json#files ships non-release entry: ${entry}`);
  }
  if (/(^|\/)(scripts|src|fixtures|test|tests)(\/|$)/.test(norm)) {
    errors.push(`package.json#files includes development path: ${entry}`);
  }
}
for (const [name, rel] of Object.entries(pkg.bin ?? {})) {
  if (typeof rel !== 'string' || !rel.replace(/^\.\//, '').startsWith('dist/')) {
    errors.push(`package.json#bin.${name} is outside dist/: ${String(rel)}`);
  }
}

// 2. built dist scan
const required = ['index.js', 'cli.js', 'to-fcstd/cli.js'];
for (const rel of required) {
  if (!existsSync(join(distDir, rel))) errors.push(`missing built entry: dist/${rel}`);
}

const FORBIDDEN = [
  { name: 'freecad executable name', re: /\bfreecadcmd\b/i },
  { name: 'FREECADCMD env probe', re: /\bFREECADCMD\b/ },
  { name: 'child_process module', re: /(?:node:)?child_process/ },
  { name: 'FreeCAD install path probe', re: /Program Files[^'"`\r\n]*FreeCAD/i },
  { name: 'FreeCAD binary path', re: /FreeCAD[^'"`\r\n]{0,80}(?:freecadcmd(?:\.exe)?|FreeCADCmd(?:\.exe)?|\.AppImage)/i },
  { name: 'import from scripts/', re: /(?:from\s+|import\s*\(|require\s*\()\s*['"][^'"]*\bscripts\// },
];

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (/\.(?:js|mjs|cjs)$/.test(name)) out.push(p);
  }
  return out;
}

let scanned = 0;
if (existsSync(distDir)) {
  for (const file of walk(distDir)) {
    scanned++;
    const text = readFileSync(file, 'utf8');
    // Strip comments only for line/block comments; source text in .map files
    // is not scanned (not executable). Keep string literals intact.
    const code = text
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:])\/\/[^\r\n]*/g, '$1');
    for (const rule of FORBIDDEN) {
      // 唯一例外：dist/to-fcstd/native-executor.js 是 faijs-native headless 子进程客户端
      // （Node 侧，用 process.getBuiltinModule 取 child_process 拉起本仓 native runner，
      // 与 FreeCAD 无关；其余 dist 文件仍全局禁止 spawn / FreeCAD 字样）。
      if (rule.name === 'child_process module' && relative(repoRoot, file).replace(/\\/g, '/') === 'dist/to-fcstd/native-executor.js') {
        continue;
      }
      if (rule.re.test(code)) {
        errors.push(`${relative(repoRoot, file)}: forbidden pattern (${rule.name})`);
      }
    }
  }
} else {
  errors.push(`dist directory not found: ${distDir}`);
}

if (errors.length > 0) {
  console.error(`release boundary check FAILED (${errors.length}):`);
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}
console.log(`release boundary check PASS: ${scanned} dist JS files, files=${JSON.stringify(files)}`);