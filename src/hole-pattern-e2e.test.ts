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
    const body = dec.decode(members.get('model/Body.faijs'));
    expect(body).toContain('let Hole = cad.import_brep({ asset: "Hole.Shape" });');
    expect(body).toContain('let PolarPattern__holebase0 = cad.import_brep({ asset: "Fillet.Shape" });');
    expect(body).toContain('Hole.keep();');
    // 055（2026-12-23）：PartDesign 减性 cut 带 `clearance: 0`，渲染降级为
    // cad.boolean(...,'cut',{...}) —— cad.subtract 把 COINCIDENT_EPS 硬编码且
    // 不支持 clearance，薄刀体贴面会被自动外扩 ε 多切一层（Body003 实测）。
    expect(body).toContain('let PolarPattern__tool0 = cad.boolean([PolarPattern__holebase0], [Hole], "cut", { clearance: 0 });');
    // 036（2026-12-27）：极/环阵列的减性折叠布尔统一带 fuzzyValue=1e-6
    // （PATTERN_CUT_FUZZY，消刀体共盖时的零体积搭边），仍强制 clearance: 0。
    expect(body).toContain('let PolarPattern = cad.boolean([Hole], [PolarPattern__inst0], "cut", { fuzzyValue: 0.000001, clearance: 0 });');
  });
});