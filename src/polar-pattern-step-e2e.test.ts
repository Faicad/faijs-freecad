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
 * N4（2026-12-28）：文档层根默认静态降为源 `.brp` L3′ 直通，Sprocket ISO606
 * 的 PolarPattern 链属于根 Body ⇒ 整条 circularPattern 发射不再出现，该夹具
 * 转为「根冻结、无 pattern 重放」断言；per-copy step 的参数化锚点由 DN15
 * （PolarPattern 不在文档根上）继续承担。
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

/**
 * The fixtures the plan names, with the step FreeCAD actually uses.
 *
 * `emittedCount` is what the converter emits for the pattern call after the
 * W1a fix (2026-12-25): when the patterned original IS the Body's BaseFeature,
 * the identity copy (k=0) is already carried by the base solid, so only
 * k=1..occ-1 are emitted (078 Body009 empirical; see feature-translate.ts
 * `emitPolarPatternCalls`). Non-self originals keep the full `count`.
 */
interface Fixture {
  label: string;
  rel: string;
  count: number;
  emittedCount: number;
  step: number;
  /** N4（2026-12-28）后文档根被冻结为 L3′，pattern 不再发射。 */
  rootFrozen?: boolean;
}

const FIXTURES: Fixture[] = [
  {
    label: 'DN15_Stamped_Flange (Angle 360°, 4 occurrences)',
    rel: join('Pipes and tubes', 'DN15_Stamped_Flange.FCStd'),
    count: 4,
    emittedCount: 4,
    step: Math.PI / 2,
  },
  {
    label: 'Sprocket ISO606 simplex 8x3,0 z21 (Angle 360°, 21 occurrences)',
    rel: join(
      'Mechanical Parts', 'Chains', 'Sprocket', 'ISO 606', 'Simplex 8x3,0',
      'Sprocket ISO606 simplex 8x3,0 z21.FCStd',
    ),
    count: 21,
    // Self original (patterned tooth is the BaseFeature) ⇒ k=1..20 only.
    emittedCount: 20,
    step: (2 * Math.PI) / 21,
    // N4：PolarPattern 链在文档根 Body 上 ⇒ 整链冻结，不再有 circularPattern。
    rootFrozen: true,
  },
];

function modelSource(zip: Uint8Array): string {
  return [...readZipEntries(zip)]
    .filter(([n]) => n.endsWith('.faijs'))
    .map(([, b]) => new TextDecoder().decode(b))
    .join('\n');
}

/**
 * Parse `cad.circularPattern(shape, [axis], count[, angleStep[, center]])`
 * statements. Arguments are split at the top level so the axis/center arrays'
 * numbers are not mistaken for count/step; a 3-arg call yields
 * `step: undefined` (faijs 0.51 起默认 `2π/count`)。
 */
function circularCalls(src: string): Array<{ count?: number; step?: number }> {
  const out: Array<{ count?: number; step?: number }> = [];
  const marker = 'cad.circularPattern(';
  let from = 0;
  while (true) {
    const start = src.indexOf(marker, from);
    if (start < 0) break;
    let i = start + marker.length;
    let depth = 1;
    const args: string[] = [];
    let argStart = i;
    while (i < src.length && depth > 0) {
      const ch = src[i]!;
      if (ch === '(' || ch === '[' || ch === '{') depth++;
      else if (ch === ')' || ch === ']' || ch === '}') {
        depth--;
        if (depth === 0) {
          args.push(src.slice(argStart, i).trim());
          break;
        }
      } else if (ch === ',' && depth === 1) {
        args.push(src.slice(argStart, i).trim());
        argStart = i + 1;
      }
      i++;
    }
    if (args.length >= 3) {
      const count = Number(args[2]);
      const step = args[3] === undefined ? undefined : Number(args[3]);
      if (Number.isFinite(count)) out.push({ count, step: step !== undefined && Number.isFinite(step) ? step : undefined });
    }
    from = i + 1;
  }
  return out;
}

describe.skipIf(!existsSync(CORPUS))('P0-2 PolarPattern per-copy step (real FreeCAD documents)', () => {
  for (const fx of FIXTURES) {
    it.skipIf(!existsSync(join(CORPUS, fx.rel)))(
      fx.rootFrozen
        ? `${fx.label}: document root frozen to L3′ (no pattern replay)`
        : `${fx.label}: emits angleStep ${fx.step}`,
      async () => {
        const s = await convertFcstdFile(join(CORPUS, fx.rel));
        expect(s.ok, `gaps: ${JSON.stringify(s.gaps)} error: ${s.error}`).toBe(true);
        const src = modelSource(s.zip!);
        const calls = circularCalls(src);
        if (fx.rootFrozen) {
          // N4：根 Body 整链冻结为源 BREP，不再发射任何 circularPattern。
          expect(calls.length).toBe(0);
          expect(src).toContain('cad.import_brep({ asset: "PartShape" })');
          return;
        }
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
        const main = calls.find((c) => c.count === fx.emittedCount);
        expect(main, `no circularPattern with count ${fx.emittedCount} in ${JSON.stringify(calls)}`).toBeDefined();
        expect(main!.step).toBeCloseTo(fx.step, 9);
      },
      600_000,
    );
  }
});
