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
 * N4（2026-12-28，解除根冻结后）：085 的 Fusion001 仍回退 L3′（源 `.brp` 已
 * 内嵌 Placement，保持 `__place` 槽位为 import、不再叠加 cad.place）；而
 * Cylinder001/Fusion002 认证通过后保持 native 参数化，其 `__place` 槽位是
 * 正常的 `cad.place` 单次施加。
 */
describe('N3 frozen L3′ import occupies the __place slot (no second placement)', () => {
  it('085 Fusion001 stays L3′, Cylinder001/Fusion002 are native; imports replace the place copy where frozen', async () => {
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
      objects: { name: string; parametricLevel?: string }[];
    };
    expect(mapping.gateSummary?.unproven).toBe(0);
    const levelOf = (name: string) => mapping.objects.find((o) => o.name === name)?.parametricLevel;
    expect(levelOf('Fusion001')).toBe('L3-prime');
    expect(main).toContain('Fusion001__place = cad.import_brep({');
    expect(main).toContain('cad.import_brep({ asset: "PartShape27" })');
    for (const name of ['Cylinder001', 'Fusion002']) {
      expect(levelOf(name)).not.toBe('L3-prime');
      expect(main).toContain(`${name}__place = cad.place(${name},`);
    }
    expect(main, `unexpected cad.place on frozen Fusion001:\n${main}`).not.toContain('Fusion001__place = cad.place(');
  });
});