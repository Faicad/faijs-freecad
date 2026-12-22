/**
 * S5 扇叶（2026-12-22）回归：松散 PolarPattern（不在任何 Body.Group，
 * BaseFeature 与原件的 BaseFeature 相同）FreeCAD 重算只含 k=1..occ-1 旋转
 * 副本；不能发射 circularPattern（含恒等原件会多一片叶子）。
 */
import { describe, it, expect } from 'vitest';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readZipEntries } from '@faicad/faijs/io/zip';
import { convertFcstdFile } from './convert.js';

const QQ = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'qq');
const dec = new TextDecoder();

describe('S5 扇叶: 松散 PolarPattern 回归', () => {
  it('emits 5 rotated copies (k=1..5) and unions without identity copy', async () => {
    const res = await convertFcstdFile(join(QQ, '扇叶.FCStd'));
    expect(res.ok, `gaps: ${JSON.stringify(res.gaps)} error: ${res.error ?? ''}`).toBe(true);
    const members = new Map(readZipEntries(res.zip!));
    const main = dec.decode(members.get('model/main.fai.js'));
    expect(main).not.toContain('cad.circularPattern');
    for (let k = 1; k <= 5; k++) {
      expect(main).toContain(`let PolarPattern__rot0_${k} = cad.place(AdditivePipe,`);
    }
    expect(main).not.toContain('PolarPattern__rot0_0');
    expect(main).toContain('let PolarPattern = cad.union(PolarPattern__acc3, PolarPattern__rot0_5);');
  });
});