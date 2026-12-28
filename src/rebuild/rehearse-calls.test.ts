import { describe, expect, it } from 'vitest';
import { createRuntime } from '@faicad/faijs/cad-runtime/runtime';
import type { HostPorts } from '@faicad/faijs/cad-runtime/ports';
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';
import { asPartName } from '@faicad/faijs/identity';
import { GATE_TOLERANCE } from '../equivalence-gate';
import { rehearseCalls, renderRehearsalSource, staticAdmission } from './rehearse-calls';

/** Evaluate a source script on the faijs/occt-wasm runtime and return the terminal `.brp` text. */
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

describe('P0 rehearseCalls: shared convert-time rehearsal gate', () => {
  it('PASS: candidate reproducing the frozen source passes with a same-kernel certificate', async () => {
    const sourceBrep = await brepTextOf('let part0 = cad.box(10, 20, 30);');
    const out = await rehearseCalls({
      source: 'let part0 = cad.box(10, 20, 30);',
      sourceBrepText: sourceBrep,
      translatorVersion: 'test-1',
    });
    expect(out.ok).toBe(true);
    expect(out.verdict).toBe('PASS');
    expect(out.stage).toBe('runtime');
    expect(out.certificate?.ok).toBe(true);
    expect(out.certificate?.tolerance).toBe(GATE_TOLERANCE);
    expect(out.certificate?.translatorVersion).toBe('test-1');
    expect(out.certificate?.truth?.volume).toBeCloseTo(6000, 9);
  });

  it('FAIL: a dimension drift is rejected at the gate and keeps the certificate as evidence', async () => {
    const sourceBrep = await brepTextOf('let part0 = cad.box(10, 20, 30);');
    const out = await rehearseCalls({
      source: 'let part0 = cad.box(10, 20, 31);',
      sourceBrepText: sourceBrep,
    });
    expect(out.ok).toBe(false);
    expect(out.verdict).toBe('FAIL');
    expect(out.stage).toBe('runtime');
    expect(out.reason).toContain('solid-delta-exceeds-tolerance');
    expect(out.certificate?.ok).toBe(false);
    expect(out.certificate?.delta?.volume).toBeGreaterThan(1e-4);
  });

  it('FAIL: a runtime error inside the candidate is a static FAIL verdict, never a throw', async () => {
    const sourceBrep = await brepTextOf('let part0 = cad.box(10, 20, 30);');
    const out = await rehearseCalls({
      source: 'let part0 = cad.union(cad.box(10, 20, 30), missingSymbol);',
      sourceBrepText: sourceBrep,
    });
    expect(out.ok).toBe(false);
    expect(out.verdict).toBe('FAIL');
    expect(out.stage).toBe('runtime');
    expect(out.reason).toMatch(/^candidate-execution-failed:|^unknown-identifier/);
  });

  it('rejects non-constructive candidates statically (cad.import_brep is the L3′ fallback, not a candidate)', async () => {
    const out = await rehearseCalls({
      source: 'let part0 = cad.import_brep({ text: "..." });',
      sourceBrepText: 'whatever',
    });
    expect(out.ok).toBe(false);
    expect(out.stage).toBe('static');
    expect(out.reason).toBe('candidate-uses-import-brep');
    expect(out.certificate).toBeUndefined();
  });

  it('binds frozen input shapes by identifier and certifies a chain built on them', async () => {
    const boxBrep = await brepTextOf('let part0 = cad.box(10, 20, 30);');
    // source truth = box mirrored across the YZ plane and fused back
    const mirroredTruth = await brepTextOf(
      'let base = cad.box(10, 20, 30)\nlet part0 = cad.mirrorJoin(base, { normal: [1, 0, 0], at: [0, 0, 0] })',
    );
    const out = await rehearseCalls({
      source: 'let part0 = cad.mirrorJoin(base, { normal: [1, 0, 0], at: [0, 0, 0] });',
      inputs: [{ name: 'base', brepText: boxBrep }],
      sourceBrepText: mirroredTruth,
    });
    expect(out.ok).toBe(true);
    expect(out.certificate?.truth?.volume).toBeCloseTo(12000, 6);
    expect(out.certificate?.candidate?.volume).toBeCloseTo(12000, 6);
  });

  it('rejects a candidate built on the wrong input shape', async () => {
    const boxBrep = await brepTextOf('let part0 = cad.box(10, 20, 30);');
    const mirroredTruth = await brepTextOf(
      'let base = cad.box(10, 20, 30)\nlet part0 = cad.mirrorJoin(base, { normal: [1, 0, 0], at: [0, 0, 0] })',
    );
    const out = await rehearseCalls({
      // wrong plane: mirrors across XZ -> different solid
      source: 'let part0 = cad.mirrorJoin(base, { normal: [0, 0, 1], at: [0, 0, 0] });',
      inputs: [{ name: 'base', brepText: boxBrep }],
      sourceBrepText: mirroredTruth,
    });
    expect(out.ok).toBe(false);
    expect(out.stage).toBe('runtime');
  });

  it('static admission rejects missing terminal declarations, empty source and dynamic constructs', () => {
    expect(staticAdmission('let other = cad.box(1, 2, 3);', 'part0')).toBe('candidate-missing-terminal:part0');
    expect(staticAdmission('   ', 'part0')).toBe('empty-candidate-source');
    expect(staticAdmission('let part0 = eval("cad.box(1,2,3)");', 'part0')).toBe('candidate-uses-dynamic-construct');
    expect(staticAdmission('let part0 = await cad.box(1, 2, 3);', 'part0')).toBe('candidate-uses-runtime-control-flow');
    expect(staticAdmission('let part0 = cad.box(1, 2, 3);', 'part0')).toBeUndefined();
    expect(staticAdmission('let part0 = cad.box(1, 2, 3);', 'bad name')).toBe('invalid-candidate-var:bad name');
  });

  it('supports a custom candidateVar, custom admit hook and rejects missing source BREP statically', async () => {
    const sourceBrep = await brepTextOf('let body = cad.box(10, 20, 30);', 'body');
    const ok = await rehearseCalls({
      source: 'let body = cad.box(10, 20, 30);',
      candidateVar: 'body',
      sourceBrepText: sourceBrep,
    });
    expect(ok.ok).toBe(true);
    const custom = await rehearseCalls({
      source: 'let part0 = cad.box(10, 20, 30);',
      sourceBrepText: sourceBrep,
      admit: () => 'family-policy-rejected',
    });
    expect(custom).toMatchObject({ ok: false, stage: 'static', reason: 'family-policy-rejected' });
    const noBrep = await rehearseCalls({ source: 'let part0 = cad.box(10, 20, 30);', sourceBrepText: '' });
    expect(noBrep).toMatchObject({ ok: false, stage: 'static', reason: 'missing-source-brep' });
  });

  it('renders input bindings before the candidate source', () => {
    const rendered = renderRehearsalSource('let part0 = base;', [{ name: 'base', brepText: 'BRP' }]);
    expect(rendered).toContain('let base = cad.import_brep({ text: "BRP" });');
    expect(rendered.indexOf('let base =')).toBeLessThan(rendered.indexOf('let part0 = base;'));
    expect(() => renderRehearsalSource('let part0 = x;', [{ name: 'not an ident', brepText: 'BRP' }])).toThrow();
  });
});