import type { FcstdDocument, FcstdObject } from './document.js';
import { resolveDocSemantics } from './doc-semantics.js';
import { countBrepTopology } from './product-viability.js';

/** 冻结保存态 Shape 的静态测量（脚本侧经 occt-wasm 读取 .brp 计算）。 */
export interface SavedShapeMetrics {
  /** 正实体体积和；无实体 / 不可读为 null（truth `shape_invariants().volume` 口径） */
  volume: number | null;
  /** [xmin, ymin, zmin, xmax, ymax, zmax] */
  bbox: readonly [number, number, number, number, number, number] | null;
}

/**
 * N3（P2-1）候选根清单策略：由源 FCStd 的静态 DocSemanticsResolver 得到
 * 文档层 root 名单（source 对象名，文档顺序），替代「所有存活终端」的启发式。
 *
 * 返回 undefined 的两类样本保持旧终端启发式清单（与 N2 static conformance 的
 * skip 分类同源）：
 *   - 无实体根且无可用草图根（纯标注/空文档等）；
 *   - sketch2d fallback 也没有保存态带边/顶点的草图的文档。
 *
 * sketch2d fallback：无实体根时 truth 退到 `pick_sketch_roots`（保存态 Shape
 * 有边或顶点的 Sketcher::SketchObject），静态按同一判据（保存态 .brp 的
 * Ed/Ve 记录数）取根，避免把聚合别名 sketch-edges 当成额外根。
 *
 * `drop_cumulative_part_design`（无容器文档）：truth 对 pick_roots 之后、且
 * `!has_container` 的文档按运行期 `o.Shape` 体积 + BoundBox 做累计 PartDesign
 * 链去重（后序 PD 根体积不缩、且 bbox 包含前序 PD 根 ⇒ 前序被取代）。这里用
 * 调用方传入的冻结保存态 Shape 测量（occt-wasm 读 .brp）按同一判据静态复现；
 * 未提供 metrics 时保守保留全部根（不猜）。
 */
export function resolveCandidateDocRoots(
  doc: FcstdDocument,
  files: Readonly<Record<string, Uint8Array>>,
  metrics?: ReadonlyMap<string, SavedShapeMetrics>,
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
  if (!sem.hasContainer && sem.roots.length > 1 && metrics) {
    return dropCumulativePartDesign(sem.roots, doc, metrics);
  }
  return sem.roots;
}

/**
 * 复现 truth `drop_cumulative_part_design`（scripts/fcstd-truth-worker.py）：
 * 无容器文档里，前序 PartDesign::* 根若被后序 PartDesign::* 根取代
 * （后序体积 ≥ 前序体积 × (1−1e-6)，且前序 bbox ⊂ 后序 bbox ± tol），则丢弃前序。
 */
function dropCumulativePartDesign(
  roots: readonly string[],
  doc: FcstdDocument,
  metrics: ReadonlyMap<string, SavedShapeMetrics>,
): string[] {
  const byName = new Map(doc.objects.map((o: FcstdObject) => [o.name, o]));
  const isPd = (name: string): boolean =>
    (byName.get(name)?.type ?? '').startsWith('PartDesign::');
  const kept: string[] = [];
  for (let i = 0; i < roots.length; i++) {
    const name = roots[i]!;
    const m = metrics.get(name);
    if (!isPd(name) || !m || m.volume === null || !(m.volume > 0) || !m.bbox) {
      kept.push(name);
      continue;
    }
    let superseded = false;
    for (const later of roots.slice(i + 1)) {
      if (!isPd(later)) continue;
      const lm = metrics.get(later);
      if (!lm || lm.volume === null || lm.volume < m.volume * (1 - 1e-6)) continue;
      if (!lm.bbox) continue;
      const tol = 1e-6 * Math.max(1.0, ...lm.bbox.map((v) => Math.abs(v)));
      const a = m.bbox;
      const b = lm.bbox;
      if (
        a[0] >= b[0] - tol && a[1] >= b[1] - tol && a[2] >= b[2] - tol &&
        a[3] <= b[3] + tol && a[4] <= b[4] + tol && a[5] <= b[5] + tol
      ) {
        superseded = true;
        break;
      }
    }
    if (!superseded) kept.push(name);
  }
  return kept;
}