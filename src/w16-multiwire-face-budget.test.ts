/**
 * W16 unit tests — real-fixture coverage for the two follow-ups recorded at
 * the end of W15 (`docs/analysis/2027-01-02-w15-curved-planar-face.md` §6):
 *
 *  · multi-wire curved hole planar face (qq/benz Cut003, PartShape81.brp:
 *    one planar face bounded by two full-circle wires);
 *  · 342-edge lone planar face past the legacy 400-TShape budget
 *    (library2/068 Face008 / path3051002, PartShape23.brp: 330 bezier + 12
 *    bspline edges, TShapes 686).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';
import { unpackFcstd } from './unpack.js';
import { analyzePartFeatureBrp, type AnalyticKernel } from './rebuild/brep-analytic.js';

let kernel: AnalyticKernel;

beforeAll(async () => {
  kernel = (await initOcctWasm()) as unknown as AnalyticKernel;
});

function fixtureBrp(product: string, member: string): string {
  const [dir, file] = product.split('/');
  const un = unpackFcstd(readFileSync(join(process.cwd(), 'fixtures', dir!, file!)));
  if (!un.ok) throw new Error('fixture unpack failed');
  const bytes = un.value.members.get(member);
  if (!bytes) throw new Error(`missing archive member ${member}`);
  return new TextDecoder().decode(bytes);
}

describe('W16 multi-wire curved hole planar face', () => {
  it('qq/benz Cut003 (PartShape81): two concentric circle wires rebuild as two arc contours', () => {
    const v = analyzePartFeatureBrp(kernel, fixtureBrp('qq/benz.FCStd', 'PartShape81.brp'));
    expect(v.tier).toBe('face');
    if (v.tier !== 'face') return;
    expect(v.contours).toHaveLength(2);
    expect(v.contours.every((c) => c.closed)).toBe(true);
    expect(v.contours.map((c) => c.segments.length)).toEqual([1, 1]);
    expect(v.contours.every((c) => c.segments[0]!.kind === 'arc')).toBe(true);
    // The two circles are nested: one outer + one hole on the same frame.
    expect(v.plane.origin.every(Number.isFinite)).toBe(true);
    expect(Math.abs(Math.abs(v.plane.normal[2]) - 1)).toBeLessThan(1e-9);
  });
});

describe('W16 lone planar face past the legacy TShape budget', () => {
  it('library2/068 Face008 (PartShape23): 342-edge lone planar face rebuilds as one spline contour', () => {
    const v = analyzePartFeatureBrp(kernel, fixtureBrp('library2/068.FCStd', 'PartShape23.brp'));
    expect(v.tier).toBe('face');
    if (v.tier !== 'face') return;
    expect(v.contours).toHaveLength(1);
    expect(v.contours[0]!.closed).toBe(true);
    const segs = v.contours[0]!.segments;
    expect(segs).toHaveLength(342);
    expect(segs.every((s) => s.kind === 'spline')).toBe(true);
  });

  it('the budget lift stays scoped to a LONE planar face — over-budget multi-face compounds keep too-complex', () => {
    const faceText = readFileSync(join(process.cwd(), 'test', 'fixtures', 'p2f1', 'face-only.brp'), 'utf8');
    const faceHandle = kernel.fromBREP(faceText);
    const k = kernel as unknown as {
      translate(h: number, dx: number, dy: number, dz: number): number;
      makeCompound(shapes: number[]): number;
      toBREP(h: number): string;
    };
    const members = Array.from({ length: 60 }, (_, i) => k.translate(faceHandle, i * 20, 0, 0));
    const compound = k.makeCompound(members);
    const text = k.toBREP(compound);
    const tShapes = Number(/(^|\n)TShapes\s+(\d+)/.exec(text)?.[2]);
    expect(tShapes).toBeGreaterThan(400);
    expect(tShapes).toBeLessThanOrEqual(1200);
    expect(text.length).toBeLessThan(400_000);
    const v = analyzePartFeatureBrp(kernel, text);
    expect(v).toEqual({ tier: 'gap', reason: 'too-complex' });
    for (const m of members) kernel.release(m);
    kernel.release(faceHandle);
    kernel.release(compound);
  });
});
