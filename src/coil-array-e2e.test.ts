/**
 * S5 电磁线圈（2026-12-22）回归：Draft Array 极阵列 Fuse=false 必须逐副本
 * place+compound；松散根 Compound/Array 不能路由进 Body 模块被 DCE 丢弃；
 * 复用源需显式 keep；Body 终端与内部 head 共享同一 BREP 句柄时，根聚合需
 * 物化独立副本以保留 truth 的重复 solid（51 solids MATCH）。
 */
import { describe, it, expect } from 'vitest';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readZipEntries } from '@faicad/faijs/io/zip';
import { convertFcstdFile } from './convert.js';

const QQ = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'qq');
const dec = new TextDecoder();

describe('S5 电磁线圈: Draft Array 极阵列根聚合回归', () => {
  it('emits unfused copies, keeps fanout source, and preserves duplicate Body root', async () => {
    const res = await convertFcstdFile(join(QQ, '电磁线圈.FCStd'));
    expect(res.ok, `gaps: ${JSON.stringify(res.gaps)} error: ${res.error ?? ''}`).toBe(true);
    const members = new Map(readZipEntries(res.zip!));
    const main = dec.decode(members.get('model/main.fai.js'));
    const body001 = dec.decode(members.get('model/Body001.fai.js'));

    expect(main).not.toContain('cad.circularPattern');
    expect(body001).toContain('AdditivePipe.keep();');
    expect(body001).toContain('let Array__copy1 = cad.place(AdditivePipe,');
    expect(body001).toContain('let Array__copy49 = cad.place(AdditivePipe,');
    expect(main).toContain('let Compound = cad.compound({ members: [Array] });');
    expect(main).toContain('let Body001_out__rootcopy = cad.place(Body001_out,');
    expect(main).toContain('let assembly = cad.compound({ members: [Body001_out__rootcopy, Compound] });');
  });
});