/**
 * GOTCHA — `scripts/fix-import-extensions.mjs` 曾把 `.faijs` 制品名误当 TS 源路径。
 *
 * 后缀迁移（`.fai.js` → `.faijs`）后，codegen 发射的模块说明符 `` `./${b}.faijs` ``
 * 不再以 `.js` 结尾，被 post-build 脚本按「extensionless 相对导入」补成
 * `./Body.faijs.js`。dist 消费者（roundtrip gate / cliRun）随后报
 * `E_IMPORT: local module not found: ./Body.faijs.js`——每一个多文件产品都跑不起来。
 *
 * 本用例直接以子进程跑真实脚本（不 import 内部函数），同时钉住两件事：
 *   1. `.faijs` 制品说明符必须原样保留；
 *   2. 真正的无扩展名 TS 源导入仍要被补上 `.js`。
 */
import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('../scripts/fix-import-extensions.mjs', import.meta.url));

/** The script resolves argv[2] against cwd, so pass a bare name and run inside the temp root. */
function runFixer(dir: string): void {
  execFileSync(process.execPath, [SCRIPT, '.'], { cwd: dir, stdio: 'pipe' });
}

describe('fix-import-extensions', () => {
  it('leaves .faijs artifact specifiers untouched (regression: dist consumer E_IMPORT)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fix-ext-'));
    const codegen = join(dir, 'codegen.js');
    const source = "lines.push(`import { tname } from './Body.faijs'; // module Body`)";
    writeFileSync(codegen, source);
    runFixer(dir);
    expect(readFileSync(codegen, 'utf8')).toBe(source);
  });

  it('still appends .js to a genuinely extensionless relative source import', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fix-ext-'));
    const foo = join(dir, 'foo.js');
    writeFileSync(foo, "import { x } from './types'\n");
    runFixer(dir);
    expect(readFileSync(foo, 'utf8')).toBe("import { x } from './types.js'\n");
  });

  it('keeps already-extensioned paths (.js/.json) unchanged', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fix-ext-'));
    const bar = join(dir, 'bar.js');
    const source = "export { y } from './y.js'\nimport data from './d.json'\n";
    writeFileSync(bar, source);
    runFixer(dir);
    expect(existsSync(bar)).toBe(true);
    expect(readFileSync(bar, 'utf8')).toBe(source);
  });
});
