/**
 * S5 电磁线圈（2026-12-22）回归 + N9（2026-12-28）根 L3′ 冻结/prune 回归：
 * Draft Array 极阵列 Fuse=false 的逐副本 place+compound 发射由
 * feature-translate.test 覆盖；整产品转换经 P3 gate 同核比较后，保存态
 * solid 根冻结为纯 `cad.import_brep` L3′，未冻结根（Body001 终端）与冻结根
 * （Compound）在 main 中各出现一次并聚合成 assembly，死掉的 50 副本
 * Array 链不得再被发射或保留在 Body001 模块里（否则每次执行重算 49 份
 * bspline pipe，gate 执行 >100s、300s 超时）。
 */
import { describe, it, expect } from 'vitest';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readZipEntries } from '@faicad/faijs/io/zip';
import { convertFcstdFile } from './convert.js';

const QQ = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'qq');
const dec = new TextDecoder();

describe('S5 电磁线圈: Draft Array 极阵列根聚合回归', () => {
  it('freezes saved roots to L3′ and prunes the dead Array copy chain', async () => {
    const res = await convertFcstdFile(join(QQ, '电磁线圈.FCStd'));
    expect(res.ok, `gaps: ${JSON.stringify(res.gaps)} error: ${res.error ?? ''}`).toBe(true);
    const members = new Map(readZipEntries(res.zip!));
    const main = dec.decode(members.get('model/main.faijs'));
    const body001 = dec.decode(members.get('model/Body001.faijs'));

    expect(main).not.toContain('cad.circularPattern');
    expect(main).not.toContain('cad.compound({ members: [Array] })');
    expect(main).toContain('let Compound = cad.import_brep({ asset: "PartShape14" });');
    expect(main).toContain('let assembly = cad.compound({ members: [Body001_out, Compound] });');
    // 未冻结的 Body001 终端经 P0 静态 import-only 别名归一：终端直接复用其唯一
    // 冻结 L3′ 特征（AdditivePipe = PartShape11），不再额外发射保存态 Body .brp。
    expect(body001).toContain('let AdditivePipe = cad.import_brep({ asset: "PartShape11" });');
    expect(body001).toContain('let Body001_out = AdditivePipe;');
    expect(body001).not.toContain('Array__copy');
    expect(main).not.toContain('Array');
  });
});