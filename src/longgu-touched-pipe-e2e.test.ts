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
    const body = dec.decode(members.get('model/BodyBottom.fai.js'));
    const main = dec.decode(members.get('model/main.fai.js'));
    expect(body).toContain('let Pad = cad.import_brep({ asset: "PartShape9" });');
    expect(body).toContain('let assembly = Pad;');
    expect(body).not.toContain('SubtractivePipe');
    expect(main).not.toContain('PartShape29');
  });
});