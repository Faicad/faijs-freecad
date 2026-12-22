/**
 * S5 007（2026-12-22）回归：PartDesign::Hole 的保存态 AddSubShape 不是真实
 * 钻孔刀体；阵列原件应通过 subtract(BaseFeature.Shape, Hole.Shape) 静态还原
 * 被挖掉的刀体，再交给 circularPattern 旋转。
 */
import { describe, it, expect } from 'vitest';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readZipEntries } from '@faicad/faijs/io/zip';
import { convertFcstdFile } from './convert.js';

const QQ = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'qq');
const dec = new TextDecoder();

describe('S5 007: Hole 阵列刀体由 BaseFeature.Shape - Hole.Shape 还原', () => {
  it('emits frozen Fillet source, tool subtract, and keeps Hole for both uses', async () => {
    const res = await convertFcstdFile(join(QQ, '007.FCStd'));
    expect(res.ok, `gaps: ${JSON.stringify(res.gaps)} error: ${res.error ?? ''}`).toBe(true);
    const members = new Map(readZipEntries(res.zip!));
    const body = dec.decode(members.get('model/Body.fai.js'));
    expect(body).toContain('let Hole = cad.import_brep({ asset: "Hole.Shape" });');
    expect(body).toContain('let PolarPattern__holebase0 = cad.import_brep({ asset: "Fillet.Shape" });');
    expect(body).toContain('Hole.keep();');
    expect(body).toContain('let PolarPattern__tool0 = cad.subtract(PolarPattern__holebase0, Hole);');
    expect(body).toContain('let PolarPattern = cad.subtract(Hole, PolarPattern__inst0);');
  });
});