import type { FcstdDocument, FcstdObject } from './document.js';
import { resolveDocSemantics } from './doc-semantics.js';
import { countBrepTopology } from './product-viability.js';

/**
 * N3（P2-1）候选根清单策略：由源 FCStd 的静态 DocSemanticsResolver 得到
 * 文档层 root 名单（source 对象名，文档顺序），替代「所有存活终端」的启发式。
 *
 * 返回 undefined 的两类样本保持旧终端启发式清单（与 N2 static conformance 的
 * skip 分类同源）：
 *   - 无实体根且无可用草图根（纯标注/空文档等）；
 *   - 无容器且 root 全为多个 PartDesign::*：truth 的
 *     `drop_cumulative_part_design` 按运行期体积 + bbox 去重，静态不可判
 *     （N2 conformance 记为 truth-drop-cumulative-partdesign，11 件）。
 *
 * sketch2d fallback：无实体根时 truth 退到 `pick_sketch_roots`（保存态 Shape
 * 有边或顶点的 Sketcher::SketchObject），静态按同一判据（保存态 .brp 的
 * Ed/Ve 记录数）取根，避免把聚合别名 sketch-edges 当成额外根。
 */
export function resolveCandidateDocRoots(
  doc: FcstdDocument,
  files: Readonly<Record<string, Uint8Array>>,
): string[] | undefined {
  const nullShapeFiles = new Set(
    Object.entries(files).filter(([, v]) => v.length === 0).map(([k]) => k),
  );
  const sem = resolveDocSemantics(doc, nullShapeFiles);
  if (sem.roots.length === 0) {
    const sketchRoots = doc.objects
      .filter((o) => o.type === 'Sketcher::SketchObject')
      .filter((o) => {
        const sf = o.properties.get('Shape')?.children[0]?.attributes['file'];
        if (!sf) return false;
        const bytes = files[sf];
        if (!bytes || bytes.length === 0) return false;
        const topo = countBrepTopology(Buffer.from(bytes).toString('utf8'));
        return topo !== undefined && (topo.edges > 0 || topo.vertices > 0);
      })
      .map((o) => o.name);
    return sketchRoots.length > 0 ? sketchRoots : undefined;
  }
  const byName = new Map(doc.objects.map((o: FcstdObject) => [o.name, o]));
  const allPD = sem.roots.every((n) => (byName.get(n)?.type ?? '').startsWith('PartDesign::'));
  if (!sem.hasContainer && allPD && sem.roots.length > 1) return undefined;
  return sem.roots;
}