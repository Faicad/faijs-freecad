/**
 * S5 龙骨扫掠2版（2026-12-22）回归：Touched 的 SubtractivePipe 保存态 Shape
 * 是未完成计算的残片，Body 保存态仍停在 Pad；静态应 preserved-only，让 Body
 * 链头保持 BaseFeature，而不是导入损坏冻结 Shape。
 */
import { describe, it, expect } from 'vitest';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readZipEntries } from '@faicad/faijs/io/zip';
import { convertFcstdFile } from './convert.js';

const QQ = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'qq');
const dec = new TextDecoder();

describe('S5 龙骨扫掠2版: Touched SubtractivePipe 不导入残片', () => {
  it('BodyBottom keeps Pad as terminal without PartShape29 sliver', async () => {
    const res = await convertFcstdFile(join(QQ, '龙骨扫掠2版（非svg）.FCStd'));
    expect(res.ok, `gaps: ${JSON.stringify(res.gaps)} error: ${res.error ?? ''}`).toBe(true);
    const members = new Map(readZipEntries(res.zip!));
    const body = dec.decode(members.get('model/BodyBottom.faijs'));
    const main = dec.decode(members.get('model/main.faijs'));
    expect(body).toContain('let Pad = cad.import_brep({ asset: "PartShape9" });');
    // 2026-12-27：BodyBottom 保存态 Shape 恰 1 solid 且未开 AllowMultiSolid，终端
    // 走单实体融合链（bench 8056 机制）而不再是裸别名。Pad 是冻结资产、几何即真值，
    // 该链在此路径退化为恒等（实测 product 体积与 Pad 逐位一致 1627374.721887815）。
    expect(body).toContain('// single-solid Body terminal fusion (AllowMultiSolid=false)');
    expect(body).toContain('let assembly__ss_members = cad.childShapes(Pad);');
    expect(body).not.toContain('SubtractivePipe');
    expect(main).not.toContain('PartShape29');
  });
});