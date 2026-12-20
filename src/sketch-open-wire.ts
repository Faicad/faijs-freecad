/**
 * sketch-open-wire — G1-open fallback for an open sketch whose AUTHORED order
 * is not a chain.
 *
 * Background（fixtures/bench，2026-12-21）：`freecad-4f4363246f_reference` 的
 * Sketch001 与 `freecad-686f17ce17_reference` 的 Sketch001/003/009/011 都是
 * **合法的开口导线**（FreeCAD 实测 `Shape` 为 1 条 open wire），但在 FCStd 里
 * 图元的书写顺序并不是链序：4f43 的 5 弧 + 5 线交错书写（ authored 顺序在
 * geom0→geom1 处断开，da=10.14 / db=98.6），686f 的圆弧被夹在两条线中间。
 * codegen 的 `openChainIsContinuous`（内核 `chainOpenSegments` 的静态镜像）
 * 严格按作者顺序走、不重排——这是内核契约（「顺序就是意图」，脊柱/导轨的段序
 * 是设计信息），所以这些草图被记成 `sketch-open-chain-broken` 并整体烘焙。
 *
 * 但「作者顺序不是链序」与「几何上不连通」是两回事：把图元按共享端点重排后，
 * 它们是一条连续开口链。本模块在**转换器侧**做这个重排，然后走 Draft 分支
 * 已有的发射口径（`cad.sketchOnPlane({ contours: [{ segments, closed: false }],
 * plane, as: 'wire' })`），让下游 sweep/loft 拿到真实几何。
 *
 * 铁律边界（AGENTS.md：映射不了就显式 gap，不发射）：
 *  - 只表达 `line` / `arc`（本批两件实测图元集合）。遇到 bspline / ellipse /
 *    circle 等不可在本模块精确表达的图元返回 undefined，调用方保留原 gap；
 *  - 只接受**恰好一条开口轮廓**（`chainDraftEdges` 的重排结果）。重排不出单链
 *    （断续、多岛）或重排后闭合 ⇒ undefined，仍按原口径记账；
 *  - 图元坐标直接取 `sketchInputs` 的 canonical geoms（FCStd 落盘的就是求解后
 *    几何），因此这是「死几何」路径，与 A5 `cad.profile` 回退同级——不做运行期
 *    约束重解（开口链没有可重解的 closed-loop 语义，且重排会破坏约束索引）。
 */
import type { SketchGeom } from '@faicad/faijs/sketch';
import {
  chainDraftEdges,
  draftTolerance,
  type DraftContour,
  type DraftEdge,
  type Point2,
} from './draft-draw.js';

/** Point on a circle by angle — same formula `segmentStart`/`segmentEnd` derive arcs with. */
function arcPoint(cx: number, cy: number, r: number, angle: number): Point2 {
  return [cx + r * Math.cos(angle), cy + r * Math.sin(angle)];
}

/**
 * Reorder a provably-open sketch's canonical geometry into ONE open contour.
 *
 * Why `chainDraftEdges` and not a local walk: it is the already-proven reordering
 * core for exactly this shape of problem (kernel returns edges in `TopExp` order,
 * not traversal order), including both-ends growth, per-edge reversal and
 * seam snapping. Its tolerance is derived from the coordinate magnitude
 * ({@link draftTolerance}); analytic sketch endpoints agree far inside it.
 *
 * @param geoms canonical sketch geometry (the would-be `cad.createSketch` inputs)
 * @returns the single open contour (head-to-tail, snapped), or undefined when
 *   the sketch cannot be expressed here (non-line/arc profile geometry, more than
 *   one contour, or a run that closes) — the caller then keeps its explicit gap.
 */
export function openWireContour(geoms: readonly SketchGeom[]): DraftContour | undefined {
  const edges: DraftEdge[] = [];
  for (const g of geoms) {
    // Same pool rules as `extractContours` / `openChainIsContinuous`: construction
    // geometry and points never join the profile chain.
    if (g.construction || g.kind === 'point') continue;
    if (g.kind === 'line') {
      const a: Point2 = [g.x1, g.y1];
      const b: Point2 = [g.x2, g.y2];
      edges.push({ a, b, segments: [{ kind: 'line', x1: g.x1, y1: g.y1, x2: g.x2, y2: g.y2 }] });
      continue;
    }
    if (g.kind === 'arc') {
      // canonical arc: center + radius + start/end angles (radians); `ccw` comes
      // from the projection's normalizeArcCcw (true for FreeCAD's CCW arcs).
      const a = arcPoint(g.cx, g.cy, g.r, g.a0);
      const b = arcPoint(g.cx, g.cy, g.r, g.a1);
      edges.push({
        a, b,
        segments: [{
          kind: 'arc', cx: g.cx, cy: g.cy, radius: g.r,
          startAngle: g.a0, endAngle: g.a1, ccw: g.ccw ?? true,
          x1: a[0], y1: a[1], x2: b[0], y2: b[1],
        }],
      });
      continue;
    }
    // bspline / ellipse / circle / hyperbola / parabola: no exact DraftEdge form
    // here — refuse rather than gamble (explicit gap upstream).
    return undefined;
  }
  if (edges.length === 0) return undefined;
  const contours = chainDraftEdges(edges, draftTolerance(edges));
  if (contours.length !== 1) return undefined; // 断续 / 多岛：不是单条脊柱
  const only = contours[0]!;
  if (only.closed) return undefined; // provablyOpen 已排除闭环；重排后闭合说明口径冲突
  return only;
}
