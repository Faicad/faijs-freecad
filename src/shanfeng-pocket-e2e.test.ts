/**
 * S5 山峰吊坠（2026-12-22）回归：Pocket.Direction 与草图法向不平行时，
 * 保存态 Shape 是按 Direction 拉伸的斜刀体（SurfaceOfExtrusion），
 * cad.extrude 只能沿草图法向 → 必须静态走冻结 Shape，不得发射错误方向刀体。
 */
import { describe, it, expect } from 'vitest';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readZipEntries } from '@faicad/faijs/io/zip';
import { convertFcstdFile } from './convert.js';

const QQ = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'qq');
const dec = new TextDecoder();

describe('S5 山峰吊坠: Pocket Direction 偏离草图法向走冻结 Shape', () => {
  it('emits frozen Pocket PartShape15 without a guessed-direction extrude', async () => {
    const res = await convertFcstdFile(join(QQ, '山峰吊坠.FCStd'));
    expect(res.ok, `gaps: ${JSON.stringify(res.gaps)} error: ${res.error ?? ''}`).toBe(true);
    const members = new Map(readZipEntries(res.zip!));
    const body = dec.decode(members.get('model/Body.fai.js'));
    expect(body).toContain('let Pocket = cad.import_brep({ asset: "PartShape15" });');
    expect(body).not.toContain('cad.extrude');
    expect(body).not.toContain('cad.subtract');
  });
});