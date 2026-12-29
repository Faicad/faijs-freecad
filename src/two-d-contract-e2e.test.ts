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
 * N4 lifted（2026-12-28）更新：文档根/复合成员进入转换期同核等价门，通过证书
 * 的线框根保持参数化（`cad.sketchOnPlane` 等），失败者仍静态回退 L3′。只要
 * 产物含冻结线框资产或纯线框几何，modelKind 仍按契约判为 surface。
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
    it(`${name}: sketch-only 文档按 modelKind=surface 放行，仍发射参数化 createSketch 与边装配`, async () => {
      const { res, manifest, main } = await convert(name);
      // 草图几何本身由 `cad.createSketch` 参数化发射；边导出（`__edges`）逐对象
      // 过同核等价门：证书通过 → 参数化，失败 → 静态 L3′ 回退。
      expect(res.modelKind).toBe('surface');
      expect(manifest.modelKind).toBe('surface');
      expect(manifest.empty).toBeUndefined();
      expect(main).toContain('cad.createSketch(');
      expect(main).toMatch(/__edges = (cad\.import_brep\(|cad\.sketchOnPlane\()/);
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

  it('Cure: 草图为根时边导出按同核等价门裁决（Sketch002 参数化，其余按证书回退）', async () => {
    const { main } = await convert('Cure.FCStd');
    // N4 lifted 后 Sketch002 的 `__edges` 经同核门认证，直接以参数化
    // `cad.sketchOnPlane` 发射（含 spline segment 与 multiplicities），不再无条件
    // 冻结为源保存态 `.brp`；控制多边形点仍在参数化草图里，且不出现采样折线展开。
    expect(main).toContain('"cx":27.8827,"cy":15.9381');
    expect(main).toContain('let Sketch002__edges = cad.sketchOnPlane(');
    expect(main).not.toContain('let Sketch002__edges = cad.import_brep');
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
      objects: { name: string; disposition: string; parametricLevel?: string; reason?: string }[];
      gateSummary?: { certified: number; fallback: number; unproven: number };
    };
    const l3 = mapping.objects.filter((o) => o.parametricLevel === 'L3-prime').length;
    // N4 lifted 后部分根/复合成员由等价门认证为参数化；P3-1（2026-12-29，平面
    // wire tier）再把 14 个纯线框 Part::Feature 以 `cad.sketchOnPlane` 重建
    // （`brep-rebuilt:wire`，surface 通道同核证书），L3′ 由 17 降为 3（仅剩
    // 3 个非线框 shape-asset）；其余未过证书者继续 fail-closed 回退，unproven 恒 0。
    expect(l3).toBe(3);
    expect(mapping.objects.filter((o) => o.reason === 'brep-rebuilt:wire').length).toBe(14);
    expect(mapping.gateSummary?.unproven).toBe(0);
    expect(mapping.objects.find((o) => o.name === 'Projection_Object_cs')).toMatchObject({
      disposition: 'preserved-only',
    });
  });
});