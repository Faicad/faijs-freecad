import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { unzipSync } from 'fflate';
import { convertFcstdFile } from './convert.js';

/**
 * N3 regression (fixtures/library2/085.FCStd, Rustic hinge):
 * objects frozen to L3′ by the conversion-time gate import their saved `.brp`
 * verbatim. Those `.brp` files already embed the Document Placement in their
 * top-level Location (prePlacedAssets). Emitting the M8.3 `__place` copy on
 * top of a frozen import double-applies the frame: Fusion001 was rotated and
 * shifted twice, dragging its Group root bbox from y[-91,120.75] to y[-146,55].
 */
describe('N3 frozen L3′ import does not get a second placement copy', () => {
  it('085 Fusion001/Cylinder001/Fusion002 are frozen L3′ and have no __place clone', async () => {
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
    for (const name of ['Fusion001', 'Cylinder001', 'Fusion002']) {
      const rec = mapping.objects.find((o) => o.name === name);
      expect(rec?.parametricLevel).toBe('L3-prime');
      expect(main).not.toContain(`${name}__place`);
    }
    expect(main).toContain('cad.import_brep({ asset: "PartShape27" })');
  });
});