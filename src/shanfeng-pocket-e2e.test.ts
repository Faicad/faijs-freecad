/**
 * S5 山峰吊坠（2026-12-22）回归：Pocket.Direction 与草图法向不平行时，
 * 保存态 Shape 是按 Direction 拉伸的斜刀体（SurfaceOfExtrusion），
 * cad.extrude 只能沿草图法向 → 必须静态走冻结 Shape，不得发射错误方向刀体。
 *
 * N4（2026-12-28）：Body 是文档层根 ⇒ 整链静态降为源 `.brp` L3′ 直通，
 * Pocket 的斜刀体不再作为链内语句出现；「不得发射错误方向刀体」的不变量
 * 由「Body 模块里没有任何 extrude/subtract」满足。
 */
import { describe, it, expect } from 'vitest';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readZipEntries } from '@faicad/faijs/io/zip';
import { convertFcstdFile } from './convert.js';

const QQ = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'qq');
const dec = new TextDecoder();

describe('S5 山峰吊坠: Pocket Direction 偏离草图法向走冻结 Shape', () => {
  it('Body root frozen to L3′; no guessed-direction extrude in the chain', async () => {
    const res = await convertFcstdFile(join(QQ, '山峰吊坠.FCStd'));
    expect(res.ok, `gaps: ${JSON.stringify(res.gaps)} error: ${res.error ?? ''}`).toBe(true);
    const members = new Map(readZipEntries(res.zip!));
    const body = dec.decode(members.get('model/Body.faijs'));
    // N4：Body 终端整体冻结（源 .brp 即真值），斜刀体不会被参数化重放。
    expect(body).toContain('let assembly = cad.import_brep({ asset: "PartShape" });');
    expect(body).not.toContain('cad.extrude');
    expect(body).not.toContain('cad.subtract');
    // Pocket 仍登记为 L3′，且其冻结资产就是斜刀体保存态 PartShape15。
    const mapping = JSON.parse(dec.decode(members.get('mapping.json'))) as {
      objects: { name: string; parametricLevel?: string; provenance?: { asset?: string } }[];
    };
    expect(mapping.objects.find((o) => o.name === 'Pocket')).toMatchObject({
      parametricLevel: 'L3-prime',
      provenance: { asset: 'assets/PartShape15.brp' },
    });
  });
});