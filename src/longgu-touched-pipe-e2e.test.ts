/**
 * S5 龙骨扫掠2版（2026-12-22）回归：Touched 的 SubtractivePipe 保存态 Shape
 * 是未完成计算的残片，Body 保存态仍停在 Pad；静态应 preserved-only，让 Body
 * 链头保持 BaseFeature，而不是导入损坏冻结 Shape。
 *
 * N4（2026-12-28）：BodyBottom 是文档层根 ⇒ 整链静态降为源 `.brp` L3′
 * 直通，残片更无从进入产物；原「Pad 单实体融合链」断言被「终端就是保存态
 * Body BREP」取代，残片不变量（无 PartShape29）保留。
 */
import { describe, it, expect } from 'vitest';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readZipEntries } from '@faicad/faijs/io/zip';
import { convertFcstdFile } from './convert.js';

const QQ = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'qq');
const dec = new TextDecoder();

describe('S5 龙骨扫掠2版: Touched SubtractivePipe 不导入残片', () => {
  it('BodyBottom root frozen to L3′; no PartShape29 sliver in the product', async () => {
    const res = await convertFcstdFile(join(QQ, '龙骨扫掠2版（非svg）.FCStd'));
    expect(res.ok, `gaps: ${JSON.stringify(res.gaps)} error: ${res.error ?? ''}`).toBe(true);
    const members = new Map(readZipEntries(res.zip!));
    const body = dec.decode(members.get('model/BodyBottom.faijs'));
    const main = dec.decode(members.get('model/main.faijs'));
    expect(body).toContain('let assembly = cad.import_brep({ asset: "PartShape" });');
    expect(body).not.toContain('SubtractivePipe');
    expect(main).not.toContain('PartShape29');
  });
});