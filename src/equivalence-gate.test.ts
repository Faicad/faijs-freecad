import { describe, it, expect } from 'vitest';
import { createRuntime } from '@faicad/faijs/cad-runtime/runtime';
import type { HostPorts } from '@faicad/faijs/cad-runtime/ports';
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';
import { asPartName } from '@faicad/faijs/identity';
import { certifyEmission, certifyGeneratedProduct, executeGeneratedProduct, GATE_VERSION, GATE_TOLERANCE } from './equivalence-gate';

async function brepTextOf(source: string, varName = 'part0'): Promise<string> {
  await initOcctWasm();
  const rt = createRuntime({ events: { emit: () => {} } } as HostPorts);
  const res = await rt.execute(source);
  expect(res.failedAt).toBeUndefined();
  const entry = res.brepSolids?.get(asPartName(varName));
  expect(entry).toBeTruthy();
  const toBrep = entry!.kernel.toBREP;
  expect(toBrep).toBeTruthy();
  return toBrep!(entry!.solid);
}

describe('P3 equivalence gate (conversion-time, same occt-wasm kernel)', () => {
  it('same box passes with full measurements and certificate fields', async () => {
    const source = await brepTextOf('let part0 = cad.box(10, 20, 30);');
    const cert = await certifyEmission({
      sourceBrepText: source,
      candidateSource: 'let part0 = cad.box(10, 20, 30);',
      translatorVersion: 'test-1',
    });
    expect(cert.gateVersion).toBe(GATE_VERSION);
    expect(cert.schemaVersion).toBe(1);
    expect(cert.ok).toBe(true);
    expect(cert.verdict).toBe('PASS');
    expect(cert.channel).toBe('solid');
    expect(cert.tolerance).toBe(GATE_TOLERANCE);
    expect(cert.truth?.volume).toBeCloseTo(6000, 9);
    expect(cert.candidate?.volume).toBeCloseTo(6000, 9);
    expect(cert.truth?.counts.solids).toBe(1);
    expect(cert.sensitive.crossKernelSensitive).toBe(false);
    expect(cert.sourceBrepSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(cert.truth?.counts).toEqual(cert.candidate?.counts);
    expect(JSON.parse(JSON.stringify(cert)).verdict).toBe('PASS');
  });

  it('dimension mismatch fails with geometry delta reason', async () => {
    const source = await brepTextOf('let part0 = cad.box(10, 20, 30);');
    const cert = await certifyEmission({
      sourceBrepText: source,
      candidateSource: 'let part0 = cad.box(10, 20, 31);',
    });
    expect(cert.ok).toBe(false);
    expect(cert.verdict).toBe('FAIL');
    expect(cert.reason).toContain('solid-delta-exceeds-tolerance');
    expect(cert.delta?.volume).toBeGreaterThan(1e-4);
  });

  it('candidate runtime failure is a static FAIL certificate, not a throw', async () => {
    const source = await brepTextOf('let part0 = cad.box(10, 20, 30);');
    const cert = await certifyEmission({
      sourceBrepText: source,
      candidateSource: 'let part0 = cad.box(10, 20, 30); let bad = cad.union(part0, missingSymbol);',
    });
    expect(cert.ok).toBe(false);
    expect(cert.reason).toMatch(/^candidate-execution-failed:/);
  });

  it('unreadable source BREP reports source-import-failed', async () => {
    const cert = await certifyEmission({
      sourceBrepText: 'not a valid BREP payload',
      candidateSource: 'let part0 = cad.box(10, 20, 30);',
    });
    expect(cert.ok).toBe(false);
    expect(cert.reason).toMatch(/^source-import-failed:/);
  });

  it('analytic cylinder round-trip passes (non-sensitive surface types)', async () => {
    const source = await brepTextOf('let part0 = cad.cylinder(4, 12, { pnt: [0, 0, 0] });');
    const cert = await certifyEmission({
      sourceBrepText: source,
      candidateSource: 'let part0 = cad.cylinder(4, 12, { pnt: [0, 0, 0] });',
    });
    expect(cert.ok).toBe(true);
    expect(cert.sensitive.crossKernelSensitive).toBe(false);
    expect(cert.truth?.volume).toBeCloseTo(Math.PI * 16 * 12, 6);
  });

  it('certifyGeneratedProduct certifies root outputs of a generated product (pass + fail)', async () => {
    const source = await brepTextOf('let part0 = cad.box(10, 20, 30);');
    const pass = await certifyGeneratedProduct({
      mainSource: 'let part0 = cad.box(10, 20, 30);',
      modules: [],
      sources: [{ name: 'Box', variable: 'part0', sourceBrepText: source }],
    });
    expect(pass.runtimeError).toBeUndefined();
    expect(pass.results[0]?.certificate?.ok).toBe(true);
    expect(pass.results[0]?.certificate?.channel).toBe('solid');

    const wrongSource = await brepTextOf('let part0 = cad.box(11, 20, 30);');
    const fail = await certifyGeneratedProduct({
      mainSource: 'let part0 = cad.box(10, 20, 30);',
      modules: [],
      sources: [{ name: 'Box', variable: 'part0', sourceBrepText: wrongSource }],
    });
    expect(fail.results[0]?.certificate?.ok).toBe(false);
    expect(fail.results[0]?.certificate?.reason).toContain('solid-delta-exceeds-tolerance');
  });

  it('virtual project loader resolves imported modules and virtual assets', async () => {
    const source = await brepTextOf('let part0 = cad.box(5, 6, 7);');
    const exec = await executeGeneratedProduct({
      mainSource: "import { bodyShape } from './Body.faijs';\nlet part0 = bodyShape;",
      modules: [{ path: 'model/Body.faijs', code: 'let bodyShape = cad.box(5, 6, 7);' }],
    });
    expect(exec.failed).toBeUndefined();
    expect(exec.outputs?.has(asPartName('part0'))).toBe(true);

    const viaAsset = await certifyGeneratedProduct({
      mainSource: "let part0 = cad.import_brep({ asset: 'PartShape' });",
      modules: [],
      assets: { 'assets/PartShape.brp': new TextEncoder().encode(source) },
      sources: [{ name: 'Box', variable: 'part0', sourceBrepText: source }],
    });
    expect(viaAsset.results[0]?.certificate?.ok).toBe(true);
  });
});