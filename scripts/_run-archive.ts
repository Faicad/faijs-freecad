/** 临时：从归档目录（model/** + assets/**）跑 cliRun 出 STEP。 */
import '@faicad/faijs';
import { cliRun } from '@faicad/faijs/node';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const [, , archiveDir, outStep] = process.argv;
if (!archiveDir || !outStep) throw new Error('usage: _run-archive.ts <archiveDir> <outStep>');
const entry = join(archiveDir, 'model', 'main.fai.js');
if (!existsSync(entry)) throw new Error(`no entry: ${entry}`);
const r = await cliRun(entry, outStep, {
  assetsDir: join(archiveDir, 'assets'),
  projectRoot: archiveDir,
});
console.log('__RUN__' + JSON.stringify({ ok: r.ok, error: r.ok ? undefined : String(r.error), outStep }));
