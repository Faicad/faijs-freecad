/**
 * S5 扇叶（2026-12-22）回归：松散 PolarPattern（不在任何 Body.Group，
 * BaseFeature 与原件的 BaseFeature 相同）FreeCAD 重算只含 k=1..occ-1 旋转
 * 副本；不能发射 circularPattern（含恒等原件会多一片叶子）。
 *
 * N4（2026-12-28）：该 PolarPattern 是文档层根 ⇒ 默认静态降为源 `.brp`
 * L3′ 直通，整条「旋转副本 + union」参数化链不再发射；「不得含恒等原件」
 * 的不变量由「根本没有 circularPattern」更强地满足。
 */
import { describe, it, expect } from 'vitest';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readZipEntries } from '@faicad/faijs/io/zip';
import { convertFcstdFile } from './convert.js';

const QQ = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'qq');
const dec = new TextDecoder();

describe('S5 扇叶: 松散 PolarPattern 回归', () => {
  it('PolarPattern 文档根按 N4 走源 BREP L3′，不发射 circularPattern/identity 副本', async () => {
    const res = await convertFcstdFile(join(QQ, '扇叶.FCStd'));
    expect(res.ok, `gaps: ${JSON.stringify(res.gaps)} error: ${res.error ?? ''}`).toBe(true);
    const members = new Map(readZipEntries(res.zip!));
    const main = dec.decode(members.get('model/main.faijs'));
    expect(main).not.toContain('cad.circularPattern');
    expect(main).not.toContain('PolarPattern__rot0_');
    expect(main).toContain('let PolarPattern = cad.import_brep({ asset: "PolarPattern.Shape" })');
  });
});