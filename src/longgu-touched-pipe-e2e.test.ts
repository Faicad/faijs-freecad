/**
 * S5 龙骨扫掠2版（2026-12-22）回归：Touched 的 SubtractivePipe 保存态 Shape
 * 是未完成计算的残片，Body 保存态仍停在 Pad；静态应 preserved-only，让 Body
 * 链头保持 BaseFeature，而不是导入损坏冻结 Shape。
 *
 * N4（2026-12-28，解除根冻结后）：BodyBottom 根进入同核等价门，保持静态失败
 * 闭锁为 L3′——终端是 Pad 的源 `.brp` 导入（PartShape9）的别名；Touched
 * SubtractivePipe 的残片 PartShape29 仍不得进入产物。
 */
import { describe, it, expect } from 'vitest';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readZipEntries } from '@faicad/faijs/io/zip';
import { convertFcstdFile } from './convert.js';

const QQ = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'qq');
const dec = new TextDecoder();

describe('S5 龙骨扫掠2版: Touched SubtractivePipe 不导入残片', () => {
  it('BodyBottom terminal stays L3′ via Pad; no PartShape29 sliver in the product', async () => {
    const res = await convertFcstdFile(join(QQ, '龙骨扫掠2版（非svg）.FCStd'));
    expect(res.ok, `gaps: ${JSON.stringify(res.gaps)} error: ${res.error ?? ''}`).toBe(true);
    const members = new Map(readZipEntries(res.zip!));
    const body = dec.decode(members.get('model/BodyBottom.faijs'));
    const main = dec.decode(members.get('model/main.faijs'));
    expect(body).toContain('let Pad = cad.import_brep({ asset: "PartShape9" });');
    expect(body).toContain('let assembly = Pad;');
    expect(body).not.toContain('SubtractivePipe');
    expect(main).not.toContain('PartShape29');
  });
});