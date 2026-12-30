/**
 * Integration: spawn the real CLI entry points (tsx -> src/*.ts) and verify
 * their process contracts (exit codes, stdout/stderr, output files).
 */
import { afterEach, describe, it, expect } from 'vitest';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..');
const tsxCli = join(repoRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const SAMPLE = join(repoRoot, 'fixtures', 'library', '008.FCStd');
const sampleAvailable = existsSync(SAMPLE);

const tempDirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'faijs-cli-e2e-'));
  tempDirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function runCli(entry: string, args: string[], timeout = 180000): Promise<{
  status: number | null;
  stdout: string;
  stderr: string;
}> {
  // Async spawn keeps the vitest worker event loop responsive (spawnSync would
  // block past birpc's 60s onTaskUpdate timeout on slow machines).
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [tsxCli, join(repoRoot, 'src', entry), ...args], {
      cwd: repoRoot,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`CLI ${entry} timed out after ${timeout}ms`));
    }, timeout);
    child.stdout.on('data', (d) => { stdout += String(d); });
    child.stderr.on('data', (d) => { stderr += String(d); });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ status: code, stdout, stderr });
    });
  });
}

describe.skipIf(!sampleAvailable)('CLI entry points (convert + to-fcstd)', () => {
  it('convert CLI prints usage and exits 1 when no input is given', async () => {
    const r = await runCli('cli.ts', []);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('usage: faijs-freecad-convert');
  });

  it('convert CLI returns exit 0, one JSON stdout line and writes the .fai archive', async () => {
    const out = join(tempDir(), 'out.fai');
    const r = await runCli('cli.ts', [SAMPLE, out]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr.trim()).toBe('');
    const lines = r.stdout.trim().split(/\r?\n/);
    expect(lines).toHaveLength(1);
    const report = JSON.parse(lines[0]!);
    expect(report.ok).toBe(true);
    expect(report.gaps).toEqual([]);
    expect(report.zip).toBeUndefined();
    expect(report.counts.translated).toBeGreaterThan(0);
    expect(existsSync(out)).toBe(true);
    const bytes = readFileSync(out);
    expect(bytes.length).toBeGreaterThan(100);
    expect(bytes.subarray(0, 2).toString('latin1')).toBe('PK');
  });

  it('convert CLI reports internal errors as exit 1 with an error summary', async () => {
    const missing = join(tempDir(), 'does-not-exist.FCStd');
    const r = await runCli('cli.ts', [missing]);
    expect(r.status).toBe(1);
    const report = JSON.parse(r.stdout.trim());
    expect(report.ok).toBe(false);
    expect(report.error).toMatch(/^read failed:/);
    expect(report.gaps).toEqual([]);
  });

  it('to-fcstd CLI writes the FCStd and fails cleanly with exit 1 on gaps', async () => {
    const dir = tempDir();
    const src = join(dir, 'box.faijs');
    const out = join(dir, 'box.FCStd');
    writeFileSync(src, 'const b = cad.box(10, 20, 30)\nconst c = cad.cylinder(2, 40)\nconst u = cad.union(b, c)\n');
    const ok = await runCli('to-fcstd/cli.ts', [src, '-o', out]);
    expect(ok.status, ok.stderr).toBe(0);
    expect(ok.stderr.trim()).toBe('');
    expect(ok.stdout).toContain(`wrote ${out}`);
    expect(existsSync(out)).toBe(true);

    const badSrc = join(dir, 'gap.faijs');
    const badOut = join(dir, 'gap.FCStd');
    writeFileSync(badSrc, "const b = cad.import_brep({ asset: 'missing.brp' })\n");
    const bad = await runCli('to-fcstd/cli.ts', [badSrc, '-o', badOut]);
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain('conversion refused');
    expect(bad.stderr).toContain('import_brep-asset-missing');
    expect(existsSync(badOut)).toBe(false);
  });
});