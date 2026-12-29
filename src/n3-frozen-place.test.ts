import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { unzipSync } from 'fflate';
import { convertFcstdFile } from './convert.js';

/**
 * N3 regression (fixtures/library2/085.FCStd, Rustic hinge):
 * objects frozen to L3′ by the conversion-time gate import their saved `.brp`
 * verbatim. Those `.brp` files already embed the Document Placement in their
 * top-level Location (prePlacedAssets). Emitting an M8.3 `cad.place` copy on
 * top of a frozen import double-applies the frame: Fusion001 was rotated and
 * shifted twice, dragging its Group root bbox from y[-91,120.75] to y[-146,55].
 *
 * 契约（2026-12-29 收口）：085 的 Pad003/Clone003/Clone004/Fusion 恰好落在同核门
 * `solid-delta-exceeds-tolerance` 的容差边界（`maxAreaRel≈2.58e-8` vs `tol=1e-8`），
 * 不同运行环境/顺序下证书可能通过（native）或失败（L3′）——两种结果都合法
 * （失败者 fail-closed 回退）。因此本测试不再钉死某一个对象的等级，而是断言
 * 与数值边界无关的 N3 不变式：
 *   1. `gateSummary.unproven === 0`（每个门目标都有证书或静态回退）；
 *   2. 任何 L3′ 对象都不得出现 `Obj__place = cad.place(`（冻结 import 已内嵌
 *      Placement，不得再叠加一次）；
 *   3. 认证通过的 Cylinder001/Fusion002 必为 native 且单次 `cad.place`；
 *   4. Fusion001 二选一：native + 单次 `cad.place`，或 L3′ + `__place` 为 import。
 */
describe('N3 frozen L3′ import occupies the __place slot (no second placement)', () => {
  it('085: no cad.place is layered on a frozen L3′ import; certified objects keep a single cad.place', async () => {
    const summary = await convertFcstdFile(join(process.cwd(), 'fixtures/library2/085.FCStd'));
    expect(summary.ok).toBe(true);
    if (!summary.ok) return;
    const zip = summary.zip instanceof Uint8Array
      ? summary.zip
      : new Uint8Array(summary.zip as unknown as ArrayBuffer);
    const files = unzipSync(zip);
    const main = new TextDecoder().decode(files['model/main.faijs']!);
    const mapping = JSON.parse(new TextDecoder().decode(files['mapping.json']!)) as {
      gateSummary?: { unproven: number };
      objects: { name: string; parametricLevel?: string; reason?: string }[];
    };
    expect(mapping.gateSummary?.unproven).toBe(0);
    const levelOf = (name: string) => mapping.objects.find((o) => o.name === name)?.parametricLevel;

    // N3 不变式：冻结的 L3′ 对象不得被 cad.place 再包一层。
    const frozen = mapping.objects.filter((o) => o.parametricLevel === 'L3-prime');
    expect(frozen.length).toBeGreaterThan(0);
    for (const o of frozen) {
      expect(main, `cad.place layered on frozen ${o.name}:\n${main}`).not.toContain(`${o.name}__place = cad.place(`);
    }
    // 本文件里真正带 Placement 的冻结对象：若仍为 L3′，其 __place 槽位必须是 import。
    for (const [name, asset] of [['Clone003', 'PartShape16'], ['Clone004', 'PartShape20'], ['Fusion001', 'PartShape27']] as const) {
      if (levelOf(name) === 'L3-prime') {
        expect(main).toContain(`${name}__place = cad.import_brep({ asset: "${asset}" })`);
      }
    }
    // 认证通过的 native 对象：正常的单次 cad.place。
    for (const name of ['Cylinder001', 'Fusion002']) {
      expect(levelOf(name)).not.toBe('L3-prime');
      expect(main).toContain(`${name}__place = cad.place(${name},`);
    }
    // Fusion001：native 或 L3′ 都必须满足上面的槽位规则，不允许“既冻结又叠加 place”。
    if (levelOf('Fusion001') === 'L3-prime') {
      expect(main).not.toContain('Fusion001__place = cad.place(');
    } else {
      expect(main).toContain('Fusion001__place = cad.place(Fusion001,');
    }
  });
});
