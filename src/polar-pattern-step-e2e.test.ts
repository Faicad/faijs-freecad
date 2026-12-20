/**
 * P0-2 — PolarPattern step semantics, pinned against real FreeCAD documents.
 *
 * FreeCAD's PolarPattern `Angle` is the TOTAL span from the first to the last
 * instance (`Part::PolarPatternExtension::calculateTransformations`:
 *   |Angle − 360| < Precision::Confusion() ⇒ step = Angle / Occurrences,
 *   otherwise                               ⇒ step = Angle / (Occurrences − 1)).
 * faijs `circularPattern(shape, axis, count, angleStep)` takes the PER-COPY
 * STEP（2026-12-19 起角度基单位是**弧度**，缺省 `2π/count`）且 count > 1 时
 * 拒绝 `|angleStep| >= 2π`（`E_PATTERN_INVALID_STEP`）。早期发射把总张角
 * 当作 step 直传，导致下面这些 docs/plans §4.2 点名的语料件在运行期失败。
 * 转换本身才是重点：断言发射调用携带正确的 step——摘要计数器造不出这个。
 *
 * Corpus-dependent like the sibling e2e files: SKIPS (never fails) when the
 * FreeCAD library is absent.
 */
import { describe, it, expect } from 'vitest';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { readZipEntries } from '@faicad/faijs/io/zip';
import { convertFcstdFile } from './convert.js';
import { corpusRoot } from './corpus-root.js';

const CORPUS = corpusRoot();

/** The fixtures the plan names, with the step FreeCAD actually uses. */
const FIXTURES = [
  {
    label: 'DN15_Stamped_Flange (Angle 360°, 4 occurrences)',
    rel: join('Pipes and tubes', 'DN15_Stamped_Flange.FCStd'),
    count: 4,
    step: Math.PI / 2,
  },
  {
    label: 'Sprocket ISO606 simplex 8x3,0 z21 (Angle 360°, 21 occurrences)',
    rel: join(
      'Mechanical Parts', 'Chains', 'Sprocket', 'ISO 606', 'Simplex 8x3,0',
      'Sprocket ISO606 simplex 8x3,0 z21.FCStd',
    ),
    count: 21,
    step: (2 * Math.PI) / 21,
  },
] as const;

function modelSource(zip: Uint8Array): string {
  return [...readZipEntries(zip)]
    .filter(([n]) => n.endsWith('.fai.js'))
    .map(([, b]) => new TextDecoder().decode(b))
    .join('\n');
}

/**
 * Parse `cad.circularPattern(shape, [axis], count[, angleStep])` statements.
 * Only the trailing numeric literals are read (the axis array's numbers are
 * not mistaken for count/step), so a 3-arg call yields `step: undefined`
 * (faijs 0.51 起默认 `2π/count`)。
 */
function circularCalls(src: string): Array<{ count?: number; step?: number }> {
  const out: Array<{ count?: number; step?: number }> = [];
  const num = String.raw`-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?`;
  const tail = new RegExp(String.raw`,\s*(${num})\s*(?:,\s*(${num})\s*)?\);`);
  for (const m of src.matchAll(/cad\.circularPattern\(/g)) {
    const t = tail.exec(src.slice(m.index! + m[0].length));
    if (!t) continue;
    out.push({ count: Number(t[1]), step: t[2] === undefined ? undefined : Number(t[2]) });
  }
  return out;
}

describe.skipIf(!existsSync(CORPUS))('P0-2 PolarPattern per-copy step (real FreeCAD documents)', () => {
  for (const fx of FIXTURES) {
    it.skipIf(!existsSync(join(CORPUS, fx.rel)))(
      `${fx.label}: emits angleStep ${fx.step}`,
      async () => {
        const s = await convertFcstdFile(join(CORPUS, fx.rel));
        expect(s.ok, `gaps: ${JSON.stringify(s.gaps)} error: ${s.error}`).toBe(true);
        const calls = circularCalls(modelSource(s.zip!));
        expect(calls.length).toBeGreaterThan(0);
        for (const c of calls) {
          // Global invariant: whatever the count, a supplied step must be a
          // legal faijs angleStep (this is what E_PATTERN_INVALID_STEP guards).
          if (c.step !== undefined) {
            expect(Number.isFinite(c.step), `step ${String(c.step)}`).toBe(true);
            expect(c.step).not.toBe(0);
            expect(Math.abs(c.step)).toBeLessThan(2 * Math.PI - 1e-12);
          }
        }
        const main = calls.find((c) => c.count === fx.count);
        expect(main, `no circularPattern with count ${fx.count} in ${JSON.stringify(calls)}`).toBeDefined();
        expect(main!.step).toBeCloseTo(fx.step, 9);
      },
      600_000,
    );
  }
});
