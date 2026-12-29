/**
 * S5 007（2026-12-22）回归：PartDesign::Hole 的保存态 AddSubShape 不是真实
 * 钻孔刀体；阵列原件应通过 subtract(BaseFeature.Shape, Hole.Shape) 静态还原
 * 被挖掉的刀体，再交给 circularPattern 旋转。
 *
 * N4（2026-12-28）：Body 是文档层根 ⇒ 整条 Hole/PolarPattern 链静态降为源
 * `.brp` L3′ 直通，刀体还原与阵列折叠不再发射。原不变量（不得直接拿
 * Hole.Shape 当刀体）由「Body 模块里没有 circularPattern / Hole.keep() /
 * 减性布尔」满足。
 *
 * P1-8（2026-12-29）：Hole 走转换期静态求解的刀体计划（qq/007 命中原生
 * prism 刀体），账本记 rebuilt / `hole-rebuilt:prism`，不再是 shape-asset；
 * Body 根在等价门仍冻结为 L3′（阵列链的保留不变量不变）。
 */
import { describe, it, expect } from 'vitest';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readZipEntries } from '@faicad/faijs/io/zip';
import { convertFcstdFile } from './convert.js';

const QQ = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'qq');
const dec = new TextDecoder();

describe('S5 007: Hole 阵列刀体由 BaseFeature.Shape - Hole.Shape 还原', () => {
  it('Body root frozen to L3′; no parametric hole/pattern chain is replayed', async () => {
    const res = await convertFcstdFile(join(QQ, '007.FCStd'));
    expect(res.ok, `gaps: ${JSON.stringify(res.gaps)} error: ${res.error ?? ''}`).toBe(true);
    const members = new Map(readZipEntries(res.zip!));
    const body = dec.decode(members.get('model/Body.faijs'));
    expect(body).toContain('let assembly = cad.import_brep({ asset: "Body.Shape" });');
    expect(body).not.toContain('cad.circularPattern');
    expect(body).not.toContain('Hole.keep()');
    expect(body).not.toContain('"cut"');
    // P1-8：Hole 已由转换期刀体求解接管（rebuilt），不再是 L3′ 冻结资产。
    const mapping = JSON.parse(dec.decode(members.get('mapping.json'))) as {
      objects: { name: string; reason?: string; parametricLevel?: string; provenance?: { asset?: string } }[];
    };
    const hole = mapping.objects.find((o) => o.name === 'Hole');
    expect(hole).toMatchObject({ parametricLevel: 'rebuilt', reason: 'hole-rebuilt:prism' });
    expect(hole?.provenance).toBeUndefined();
  });
});