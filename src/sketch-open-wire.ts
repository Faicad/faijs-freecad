/**
 * sketch-open-wire — G1-open fallback for an open sketch whose AUTHORED order
 * is not a chain (P1-9 2026-12-29 扩展：支持多连通分量 / 多条分离曲线).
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
 * 它们可能是一条连续开口链，也可能是多条**互不相连的开口曲线**（多岛/多条
 * 分离曲线）。本模块在**转换器侧**做这个重排，然后走 Draft 分支已有的发射
 * 口径（`cad.sketchOnPlane({ contours, plane, as: 'wire' })`）：faijs 的
 * `sketchOnPlane(as:'wire')` 把每个 contour 组装成一条 wire，多 contour 输出
 * wire compound，所以一个 Sketch 对象仍然只映射成一个 faijs 变量。
 *
 * 铁律边界（AGENTS.md：映射不了就显式 gap，不发射）：
 *  - 只表达 `line` / `arc` / 非有理、非周期、degree ≥ 2、无裁剪的 clamped
 *    `bspline`（精确映射到 `DraftSplineSegment`，端点由 `evalBSpline` 原值求取）；
 *    遇到 rational（weights 非全 1）/ periodic / degree 1 / 坏节点向量 / 裁剪超域
 *    的 bspline，或 `ellipse` / `circle` / `hyperbola` / `parabola` 等图元返回
 *    undefined，调用方保留原 gap，禁止采样折线降级；
 *  - 只接受**全部开口**的连通分量（`chainDraftEdges` 的重排结果）。重排后
 *    出现闭合分量 ⇒ undefined（provablyOpen 已排除闭环，口径冲突按 fail-closed
 *    处理），仍按原口径记账；
 *  - 不丢边、不补连接边、不采样折线；分量顺序沿用 `chainDraftEdges` 的 seed
 *    顺序（最小原始图元下标优先），稳定确定；
 *  - 图元坐标直接取 `sketchInputs` 的 canonical geoms（FCStd 落盘的就是求解后
 *    几何），因此这是「死几何」路径，与 A5 `cad.profile` 回退同级——不做运行期
 *    约束重解（开口链没有可重解的 closed-loop 语义，且重排会破坏约束索引）。
 */
import { evalBSpline, type SketchGeom } from '@faicad/faijs/sketch';
import {
  chainDraftEdges,
  draftTolerance,
  type DraftContour,
  type DraftEdge,
  type DraftSplineSegment,
  type Point2,
} from './draft-draw.js';

/** All open contours rebuilt from one provably-open sketch. */
export interface OpenWireSet {
  /** 全部连通分量；每项 closed 必须为 false（G1-open 只处理 provablyOpen 草图） */
  contours: DraftContour[];
}

/** Point on a circle by angle — same formula `segmentStart`/`segmentEnd` derive arcs with. */
function arcPoint(cx: number, cy: number, r: number, angle: number): Point2 {
  return [cx + r * Math.cos(angle), cy + r * Math.sin(angle)];
}

/**
 * Canonical `bspline` → exact `DraftEdge` (one `spline` segment), or undefined
 * when the curve cannot be reproduced exactly by `to-fcstd`'s contour mapping.
 *
 * Rejections are static (never a silent downgrade to a sampled polyline):
 *  - degree not an integer ≥ 2 (degree 1 is expanded into lines by to-fcstd,
 *    which would change edge topology);
 *  - periodic curves (to-fcstd does not preserve periodic semantics);
 *  - rational weights (non-all-1; to-fcstd rejects them);
 *  - malformed poles / knot vector (must be a clamped expanded knot vector:
 *    `knots.length === poles.length + degree + 1`, finite and non-decreasing);
 *  - non-positive parameter domain (`lo >= hi`).
 *
 * Distinct knots/multiplicities are grouped by STRICT `===` (no approximate
 * merge); endpoints come from `evalBSpline` at the exact parameter domain.
 */
function bsplineEdge(g: Extract<SketchGeom, { kind: 'bspline' }>): DraftEdge | undefined {
  const { degree, poles, knots } = g;
  if (g.periodic === true) return undefined;
  if (!Number.isInteger(degree) || degree < 2) return undefined;
  if (!Array.isArray(poles) || poles.length < degree + 1) return undefined;
  if (!Array.isArray(knots) || knots.length !== poles.length + degree + 1) return undefined;
  if (g.weights !== undefined) {
    if (g.weights.length !== poles.length) return undefined;
    for (const w of g.weights) {
      if (!Number.isFinite(w) || Math.abs(w - 1) > 1e-12) return undefined;
    }
  }
  for (const p of poles) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return undefined;
  }
  for (let i = 0; i < knots.length; i++) {
    if (!Number.isFinite(knots[i])) return undefined;
    if (i > 0 && knots[i]! < knots[i - 1]!) return undefined;
  }
  const distinctKnots: number[] = [];
  const multiplicities: number[] = [];
  for (const k of knots) {
    if (distinctKnots.length > 0 && distinctKnots[distinctKnots.length - 1] === k) {
      multiplicities[multiplicities.length - 1] = multiplicities[multiplicities.length - 1]! + 1;
    } else {
      distinctKnots.push(k);
      multiplicities.push(1);
    }
  }
  const lo = knots[degree]!;
  const hi = knots[knots.length - degree - 1]!;
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || !(hi > lo)) return undefined;
  // weights 已静态确认全为 1（或未给出）：按非有理曲线求值，不传无意义数组。
  const data = {
    poles: poles.map((p) => ({ x: p.x, y: p.y })),
    knots: [...knots],
    degree,
    periodic: false,
  };
  const start = evalBSpline(data, lo);
  const end = evalBSpline(data, hi);
  if (![start.x, start.y, end.x, end.y].every(Number.isFinite)) return undefined;
  const flatPoles: number[] = [];
  for (const p of poles) flatPoles.push(p.x, p.y);
  const seg: DraftSplineSegment = {
    kind: 'spline',
    degree,
    poles: flatPoles,
    knots: distinctKnots,
    multiplicities,
    periodic: false,
    first: lo,
    last: hi,
    x1: start.x,
    y1: start.y,
    x2: end.x,
    y2: end.y,
  };
  return { a: [start.x, start.y], b: [end.x, end.y], segments: [seg] };
}

/** One canonical geom → exactly one DraftEdge, or undefined when not exactly expressible. */
function draftEdgeOf(g: SketchGeom): DraftEdge | undefined {
  if (g.kind === 'line') {
    const a: Point2 = [g.x1, g.y1];
    const b: Point2 = [g.x2, g.y2];
    return { a, b, segments: [{ kind: 'line', x1: g.x1, y1: g.y1, x2: g.x2, y2: g.y2 }] };
  }
  if (g.kind === 'arc') {
    // canonical arc: center + radius + start/end angles (radians); `ccw` comes
    // from the projection's normalizeArcCcw (true for FreeCAD's CCW arcs).
    const a = arcPoint(g.cx, g.cy, g.r, g.a0);
    const b = arcPoint(g.cx, g.cy, g.r, g.a1);
    return {
      a, b,
      segments: [{
        kind: 'arc', cx: g.cx, cy: g.cy, radius: g.r,
        startAngle: g.a0, endAngle: g.a1, ccw: g.ccw ?? true,
        x1: a[0], y1: a[1], x2: b[0], y2: b[1],
      }],
    };
  }
  if (g.kind === 'bspline') {
    return bsplineEdge(g);
  }
  // ellipse / circle / hyperbola / parabola: no exact DraftEdge form here —
  // refuse rather than gamble (explicit gap upstream).
  return undefined;
}

/**
 * Reorder a provably-open sketch's canonical geometry into ALL open contours.
 *
 * Why `chainDraftEdges` and not a local walk: it is the already-proven reordering
 * core for exactly this shape of problem (kernel returns edges in `TopExp` order,
 * not traversal order), including both-ends growth, per-edge reversal and
 * seam snapping. It partitions edges into connected components by shared
 * endpoints and restarts on any leftover edge (never drops an edge). Its
 * tolerance is derived from the coordinate magnitude ({@link draftTolerance});
 * analytic sketch endpoints agree far inside it.
 *
 * @param geoms canonical sketch geometry (the would-be `cad.createSketch` inputs)
 * @returns all open contours in deterministic seed order, or undefined when the
 *   sketch cannot be expressed here (unsupported geometry kind, no edges, or a
 *   component that closes after reordering) — the caller then keeps its
 *   explicit gap.
 */
export function openWireContours(geoms: readonly SketchGeom[]): OpenWireSet | undefined {
  const edges: DraftEdge[] = [];
  for (const g of geoms) {
    // Same pool rules as `extractContours` / `openChainIsContinuous`: construction
    // geometry and points never join the profile chain.
    if (g.construction || g.kind === 'point') continue;
    const edge = draftEdgeOf(g);
    if (!edge) return undefined;
    edges.push(edge);
  }
  if (edges.length === 0) return undefined;
  const contours = chainDraftEdges(edges, draftTolerance(edges));
  if (contours.length === 0) return undefined;
  // provablyOpen 已排除闭环；重排后出现闭合分量说明口径冲突，fail-closed。
  if (contours.some((c) => c.closed)) return undefined;
  return { contours };
}

/**
 * Compatibility wrapper: the single open contour when the sketch rebuilds to
 * exactly one, else undefined. Shares `openWireContours` (no second logic).
 */
export function openWireContour(geoms: readonly SketchGeom[]): DraftContour | undefined {
  const set = openWireContours(geoms);
  return set && set.contours.length === 1 ? set.contours[0] : undefined;
}