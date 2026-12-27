import { describe, it, expect } from 'vitest';
import { createRuntime } from '@faicad/faijs/cad-runtime/runtime';
import type { HostPorts } from '@faicad/faijs/cad-runtime/ports';
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';
import { asPartName } from '@faicad/faijs/identity';
import { certifyEmission, certifyGeneratedProduct, evaluateHandlePair, executeGeneratedProduct, GATE_VERSION, GATE_TOLERANCE } from './equivalence-gate';
import type { BrepEngineApi, BrepHandle } from '@faicad/faijs/brep/engine/primitives';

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

  it('solid gate requires true COM (bbox center alone can collide) and records topology as diagnostic', () => {
    type Counts = { solid: number; shell: number; face: number; wire: number; edge: number; vertex: number };
    interface StubShape { counts: Counts; com: [number, number, number] }
    const truth: StubShape = {
      counts: { solid: 1, shell: 1, face: 6, wire: 6, edge: 12, vertex: 8 },
      com: [5, 10, 15],
    };
    const stubKernel = (shapes: Map<number, StubShape>): BrepEngineApi => ({
      getSubShapes: (h: BrepHandle, kind: string) => {
        const n = shapes.get(h as unknown as number)!.counts[kind as keyof Counts] ?? 0;
        return Array.from({ length: n }, (_, i) => i);
      },
      getBoundingBox: () => ({ xmin: 0, ymin: 0, zmin: 0, xmax: 10, ymax: 20, zmax: 30 }),
      getVolume: () => 6000,
      getCenterOfMass: (h: BrepHandle) => {
        const c = shapes.get(h as unknown as number)!.com;
        return { x: c[0], y: c[1], z: c[2] };
      },
      getSurfaceArea: () => 2200,
      getLength: () => 0,
      surfaceType: () => 'plane',
      isSame: () => false,
      toBREP: () => undefined,
    } as unknown as BrepEngineApi);
    const run = (cand: StubShape) => evaluateHandlePair({
      kernel: stubKernel(new Map([[1, truth], [2, cand]])),
      srcHandle: 1 as unknown as BrepHandle,
      candHandle: 2 as unknown as BrepHandle,
      sourceBrepSha256: 'x',
      tolerance: GATE_TOLERANCE,
      channel: 'solid',
    });

    const identical = run({ counts: { ...truth.counts }, com: [5, 10, 15] });
    expect(identical.ok).toBe(true);

    const extraFace = run({ counts: { ...truth.counts, face: 7 }, com: [5, 10, 15] });
    // Representation-level topology differences are diagnostic only: the v2
    // judge solid channel does not require exact face/edge counts either.
    expect(extraFace.ok).toBe(true);
    expect(extraFace.topologyEqual).toBe(false);
    expect(extraFace.truth?.counts.faces).toBe(6);
    expect(extraFace.candidate?.counts.faces).toBe(7);

    const shiftedCom = run({ counts: { ...truth.counts }, com: [5.5, 10, 15] });
    expect(shiftedCom.ok).toBe(false);
    expect(shiftedCom.delta?.com && Math.max(...shiftedCom.delta.com)).toBeGreaterThan(GATE_TOLERANCE * 1e4);

    // P3-1 face signature: a different surface-kind SET (not merely different
    // counts/areas) fails the solid channel even when every aggregate invariant
    // matches bit-for-bit.
    const kindKernel = (() => {
      const base = stubKernel(new Map([[1, truth], [2, truth]]));
      return {
        ...base,
        getSubShapes: (h: BrepHandle, kind: string) => {
          if (kind === 'face' && h === 2) return Array.from({ length: 6 }, (_, i) => i + 6);
          return base.getSubShapes(h, kind as never);
        },
        surfaceType: (f: BrepHandle) => (f >= 6 ? 'cylinder' : 'plane'),
      } as unknown as BrepEngineApi;
    })();
    const kindMismatch = evaluateHandlePair({
      kernel: kindKernel,
      srcHandle: 1 as unknown as BrepHandle,
      candHandle: 2 as unknown as BrepHandle,
      sourceBrepSha256: 'x',
      tolerance: GATE_TOLERANCE,
      channel: 'solid',
    });
    expect(kindMismatch.truth?.faceSignature.areaByKind).toEqual({ plane: 2200 * 6 });
    expect(kindMismatch.candidate?.faceSignature.areaByKind).toEqual({ cylinder: 2200 * 6 });
    expect(kindMismatch.delta?.faceSignature?.kindSetsEqual).toBe(false);
    expect(kindMismatch.ok).toBe(false);
    expect(kindMismatch.reason).toContain('solid-delta-exceeds-tolerance');
  });
});