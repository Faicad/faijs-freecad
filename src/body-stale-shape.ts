import type { FcstdObject } from './document.js';

/**
 * qq 2026-12-22 (H5功放 Body002/Body003)：静态识别「Body 缓存 Shape 落后于 Tip」
 * 的陈旧文档。
 *
 * 背景：FreeCAD `fcstd-truth-worker.py` 的真值口径是 `Body.Shape`（FCStd 落盘
 * 的显示缓存），而转换链按 `Body.Tip` 特征链发射链尖。若文档保存时 Tip 已被
 * 改到后续特征而未重算，Body.Shape 仍是前一个特征的几何，两边就会系统性偏离
 * （H5功放：Body.Shape V=2083.2870 F=9 vs Tip Fillet018 V=2081.6140 F=12）。
 *
 * 静态判据（AGENTS.md 铁律：不试运行、不做运行期选择）：
 * OCCT BREP V1 头部 `Surfaces N` / `Curves M` 是几何实体计数。一个合法的
 * Body.Tip 结果不可能比 Body.Shape 缓存**同时更少**表面和曲线；若
 * `bodySurfaces < tipSurfaces && bodyCurves < tipCurves`，则 Body.Shape
 * 是落后于 Tip 的陈旧缓存，必须以 Body 自身的 Shape `.brp` 作为 Body 终端
 * （L3′ 认证冻结资产），与真值 `Body.Shape` 同口径。
 *
 * 全语料 315 个 Body 静态审计：仅 H5功放 Body002/Body003 命中（9/15 vs 10/19），
 * 其余 313 个 Body 不受影响。
 */
function brepGeomCounts(text: string): { surfaces: number; curves: number } | undefined {
  const s = text.match(/^Surfaces (\d+)/m);
  const c = text.match(/^Curves (\d+)/m);
  if (!s || !c) return undefined;
  return { surfaces: Number(s[1]), curves: Number(c[1]) };
}

function shapeFileOf(o: FcstdObject | undefined): string | undefined {
  return o?.properties.get('Shape')?.children[0]?.attributes['file'];
}

function linkValueOf(o: FcstdObject, name: string): string | undefined {
  return o.properties.get(name)?.children[0]?.attributes['value'];
}

export function detectStaleBodyShapes(
  objects: readonly FcstdObject[],
  brpText: (file: string) => string | undefined,
): Map<string, string> {
  const out = new Map<string, string>();
  const byName = new Map(objects.map((o) => [o.name, o]));
  for (const o of objects) {
    if (o.type !== 'PartDesign::Body') continue;
    const bodyFile = shapeFileOf(o);
    const tipName = linkValueOf(o, 'Tip');
    const tipFile = tipName ? shapeFileOf(byName.get(tipName)) : undefined;
    if (!bodyFile || !tipFile) continue;
    const bodyCounts = brepGeomCounts(brpText(bodyFile) ?? '');
    const tipCounts = brepGeomCounts(brpText(tipFile) ?? '');
    if (!bodyCounts || !tipCounts) continue;
    if (bodyCounts.surfaces < tipCounts.surfaces && bodyCounts.curves < tipCounts.curves) {
      // Return the .brp base name (without extension), matching `cad.import_brep({ asset })`.
      out.set(o.name, bodyFile.replace(/\.brp$/i, ''));
    }
  }
  return out;
}
