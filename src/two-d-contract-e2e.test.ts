/**
 * plan §2.1/§2.2/§2.4/§2.5（2026-12-22）— 2D / empty / surface 文档的产物契约。
 *
 * 以前「是否有 solid」是唯一放行条件：7 件 2D/空/轴线文档全被 viability 的
 * `no-solid-geometry` / `no-statements` 拒在转换入口。现在按显式 `ModelKind`
 * 放行（solid / surface / sketch2d / annotation / empty），类别写进
 * `manifest.json.modelKind`，`empty` 时另写 `empty: true`。
 *
 * 夹具在仓内 `fixtures/qq`，无需外部语料。
 *
 * N4（2026-12-28）更新：文档层根默认静态降为源 `.brp` L3′ 直通，故裸
 * Sketch 根产物 modelKind 由 sketch2d 变为 surface（冻结线框资产有 Wi/Ed/Ve、
 * 无 Fa/Sh），边导出从 `cad.sketchOnPlane` 变为 `cad.import_brep`。详见
 * src/n4-root-policy.test.ts。
 */
import { describe, it, expect } from 'vitest';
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
  const main = dec.decode(members.get('model/main.faijs'));
  return { res, members, manifest, main };
}

describe('2D/surface/empty 文档产物契约 (modelKind)', () => {
  for (const name of ['13.FCStd', 'Cure.FCStd', 'Helloworld4_.FCStd', 'main.FCStd']) {
    it(`${name}: sketch-only 文档按 N4 走源 BREP L3′（surface），仍发射参数化 createSketch`, async () => {
      const { res, manifest, main } = await convert(name);
      // N4（2026-12-28）：文档层根（含裸 Sketch 根）默认静态降为源 `.brp`
      // L3′ 直通。草图几何本身仍由 `cad.createSketch` 参数化发射，但边导出
      // （`__edges`）改为保存态 BREP 的字节直通——vbbox/wire 分解与 FreeCAD
      // 保存态逐位一致；冻结线框资产含 Wi/Ed/Ve、无 Fa/Sh ⇒ modelKind=surface。
      expect(res.modelKind).toBe('surface');
      expect(manifest.modelKind).toBe('surface');
      expect(manifest.empty).toBeUndefined();
      expect(main).toContain('cad.createSketch(');
      expect(main).toContain('__edges = cad.import_brep({ asset: "Sketch.Shape" })');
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

  it('Cure: 草图为根时边导出按 N4 走源 BREP L3′（不再展开为 spline segment）', async () => {
    const { main } = await convert('Cure.FCStd');
    // 旧断言（bspline 边展开为 spline segment + 还原 multiplicities）在 N4 后
    // 不适用：Sketch002 是文档根，其 `__edges` 被静态替换为源保存态 `.brp`
    // 直通。保留可判事实：bspline 的控制多边形（含两个构造圆心）仍在参数化
    // 草图里，且不存在任何采样折线展开。
    expect(main).toContain('"cx":27.8827,"cy":15.9381');
    expect(main).toContain('let Sketch002__edges = cad.import_brep({ asset: "Sketch002.Shape" })');
    expect(main).not.toMatch(/pen\.polyline/);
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
    // N4（2026-12-28）后文档根及复合可见成员同样默认 L3′ 直通，投影对象也走
    // 冻结 ⇒ 20（此前 17）。
    expect(l3).toBe(20);
    expect(mapping.objects.find((o) => o.name === 'Projection_Object_cs')).toMatchObject({
      disposition: 'preserved-only',
    });
  });
});