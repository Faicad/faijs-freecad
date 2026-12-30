/**
 * S5 山峰吊坠（2026-12-22 / 2026-12-30 P1-8 清理）回归：
 * Pocket.Type=ThroughAll、Direction 与草图法向不平行（世界系 (-1,0,0)）。
 * ThroughAll 双向贯穿 = 沿 authored Direction 的对称长棱柱与基体求交后切除，
 * 走静态参数化 `cad.extrude({length,backwardLength,normal}) + cad.boolean(cut)`，
 * 不再把保存态斜刀体 `.brp` 当冻结导入（roundtrip gate PASS）。
 */
import { describe, it, expect } from 'vitest';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readZipEntries } from '@faicad/faijs/io/zip';
import { convertFcstdFile } from './convert.js';

const QQ = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'qq');
const dec = new TextDecoder();

describe('S5 山峰吊坠: ThroughAll 斜向 Pocket 静态对称棱柱重建', () => {
  it('emits world-frame oblique extrude + cut and registers Pocket as parametric', async () => {
    const res = await convertFcstdFile(join(QQ, '山峰吊坠.FCStd'));
    expect(res.ok, `gaps: ${JSON.stringify(res.gaps)} error: ${res.error ?? ''}`).toBe(true);
    const members = new Map(readZipEntries(res.zip!));
    const body = dec.decode(members.get('model/Body.faijs'));
    expect(body).toContain(
      'let Pocket_cut = cad.extrude(Sketch001, { length: 10000, backwardLength: 10000, normal: [-1,0,0] });',
    );
    expect(body).toContain('let Pocket = cad.boolean([Fillet001], [Pocket_cut], "cut"');
    expect(body).toContain('let assembly = Pocket;');
    const mapping = JSON.parse(dec.decode(members.get('mapping.json'))) as {
      objects: { name: string; parametricLevel?: string; reason?: string }[];
    };
    expect(mapping.objects.find((o) => o.name === 'Pocket')).toMatchObject({
      parametricLevel: 'native',
      reason: 'pocket-ThroughAll-oblique-symmetric',
    });
  });
});