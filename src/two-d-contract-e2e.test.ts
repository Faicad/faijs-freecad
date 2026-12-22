/**
 * plan §2.1/§2.2/§2.4/§2.5（2026-12-22）— 2D / empty / surface 文档的产物契约。
 *
 * 以前「是否有 solid」是唯一放行条件：7 件 2D/空/轴线文档全被 viability 的
 * `no-solid-geometry` / `no-statements` 拒在转换入口。现在按显式 `ModelKind`
 * 放行（solid / surface / sketch2d / annotation / empty），类别写进
 * `manifest.json.modelKind`，`empty` 时另写 `empty: true`。
 *
 * 夹具在仓内 `fixtures/qq`，无需外部语料。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readZipEntries } from '@faicad/faijs/io/zip';
import { convertFcstdFile } from './convert.js';
import type { ModelKind } from './product-viability.js';

const QQ = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'qq');
const dec = new TextDecoder();

async function convert(name: string) {
  const res = await convertFcstdFile(join(QQ, name));
  expect(res.ok, `gaps: ${JSON.stringify(res.gaps)} error: ${res.error ?? ''}`).toBe(true);
  expect(res.gaps).toEqual([]);
  expect(res.zip).toBeDefined();
  const members = new Map(readZipEntries(res.zip!));
  const manifest = JSON.parse(dec.decode(members.get('manifest.json'))) as Record<string, unknown>;
  const main = dec.decode(members.get('model/main.fai.js'));
  return { res, members, manifest, main };
}

describe('2D/surface/empty 文档产物契约 (modelKind)', () => {
  for (const name of ['13.FCStd', 'Cure.FCStd', 'Helloworld4_.FCStd', 'main.FCStd']) {
    it(`${name}: sketch-only 文档放行为 sketch2d，参数化 createSketch 产物`, async () => {
      const { res, manifest, main } = await convert(name);
      expect(res.modelKind).toBe('sketch2d');
      expect(manifest.modelKind).toBe('sketch2d');
      expect(manifest.empty).toBeUndefined();
      expect(main).toContain('cad.createSketch(');
      // S5 续查：sketch2d 独立草图还要逐段导出草图全部边（开放链 + 闭合环），
      // 否则 createSketch 只交闭合环（Helloworld4_ 丢 11 边开放链）。
      expect(main).toContain('__edges = cad.sketchOnPlane(');
      expect(main).toContain('cad.compound({ members: [');
    });
  }

  it('13: Image::ImagePlane 只作 reference metadata，不进入几何 parity', async () => {
    const { members } = await convert('13.FCStd');
    const mapping = JSON.parse(dec.decode(members.get('mapping.json'))) as {
      objects: { name: string; type: string; disposition: string }[];
    };
    const img = mapping.objects.find((o) => o.type === 'Image::ImagePlane');
    expect(img?.disposition).toBe('preserved-only');
  });

  it('Cure: sketch2d bspline 边导出为 spline segment（multiplicities 由展开 knots 还原）', async () => {
    const { main } = await convert('Cure.FCStd');
    expect(main).toMatch(/"kind":"spline","degree":2,"poles":\[0,0,27\.8827,15\.9381,70,0\],"knots":\[0,1\],"multiplicities":\[3,3\]/);
  });

  it('26: 空文档放行为 empty，manifest.empty=true，main 发射合法空 assembly', async () => {
    const { res, manifest, main } = await convert('26.FCStd');
    expect(res.modelKind).toBe('empty');
    expect(manifest.modelKind).toBe('empty');
    expect(manifest.empty).toBe(true);
    expect(main).toContain('let assembly = cad.compound({ members: [] });');
  });

  it('轴线: 参考线/轴几何放行为 surface（空 Shape 资产静态降为 preserved-only）', async () => {
    const { res, manifest, main, members } = await convert('轴线.FCStd');
    expect(res.modelKind as ModelKind | undefined).toBe('surface');
    expect(manifest.modelKind).toBe('surface');
    // BuildingPart.Shape.brp 是零拓扑空 compound ⇒ 不发射 import_brep（运行期必炸）
    expect(main).not.toContain('"BuildingPart.Shape"');
    expect(main).toContain('cad.import_brep({ asset: "Axis001.Shape" })');
    expect(main).toContain('cad.import_brep({ asset: "Line.Shape" })');
    const mapping = JSON.parse(dec.decode(members.get('mapping.json'))) as {
      objects: { name: string; disposition: string; reason?: string }[];
    };
    expect(mapping.objects.find((o) => o.name === 'BuildingPart')).toMatchObject({
      disposition: 'preserved-only', reason: 'empty-shape-asset',
    });
    // Measure::MeasureLength / DocumentObjectGroup：metadata，不参与几何 parity
    for (const o of mapping.objects.filter((x) => x.name.startsWith('Length'))) {
      expect(o.disposition).toBe('preserved-only');
    }
  });

  it('侧面花纹尝试: 纯面/线框复合体放行为 surface；空 compound 成员不发射', async () => {
    const { res, manifest, main, members } = await convert('侧面花纹尝试.FCStd');
    expect(res.modelKind).toBe('surface');
    expect(manifest.modelKind).toBe('surface');
    expect(main).not.toContain('"PartShape19"');
    expect(main).toContain('cad.import_brep({ asset: "PartShape" })');
    expect(main).toContain('cad.compound({ members: [Path006, Path, Path001, Path002, Path003, Path004, Path005] })');
    const mapping = JSON.parse(dec.decode(members.get('mapping.json'))) as {
      objects: { name: string; disposition: string; parametricLevel?: string }[];
    };
    const l3 = mapping.objects.filter((o) => o.parametricLevel === 'L3-prime').length;
    expect(l3).toBe(17); // 18 个 Part::Feature - 1 个空 Shape（Projection_Object_cs）
    expect(mapping.objects.find((o) => o.name === 'Projection_Object_cs')).toMatchObject({
      disposition: 'preserved-only',
    });
  });
});