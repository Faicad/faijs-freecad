/**
 * Constraint-topology closed-loop discriminator for the parametric
 * `cad.createSketch` emission gate.
 *
 * Background (K 组 2026-10-04): the convert-time zero-loop verdict
 * (`verdict.loopCount === 0`) CANNOT gate the emission by itself —
 * Kitchen_cabinet's Sketch037 et al. precheck as zero-loop yet run fine,
 * because the run-time op RE-SOLVES the constraints first and the coincident
 * endpoints snap together before `extractContours` chains by coordinates.
 * Maxim Air's Sketch188 (a genuinely open 2-line V) throws
 * E_SKETCHC_NO_CONTOUR with the SAME convert-time verdict. The two are
 * separated only by the CONSTRAINT TOPOLOGY: does the profile segment graph —
 * endpoints identified through `coincident` constraints and numeric
 * coincidence (≤ 1e-7, the same tolerance the run-time chaining uses) —
 * contain a cycle?
 *
 * Connectivity mirrors `contour.ts::extractContours` exactly:
 * - joinable profile segments: non-construction `line` / `arc` / `bspline`
 *   (a bspline chains via its first/last pole);
 * - self-closed: non-construction `circle` → loop by itself;
 * - everything else (points, ellipses — `segEnds` returns undefined for them)
 *   and construction geometry does NOT participate;
 * - construction-mediated closure does NOT count: a coincident chain THROUGH
 *   a construction line does not make two profile endpoints meet (the
 *   construction segment is not in the run-time contour pool).
 */
import type { At, Contour, Ref, SketchConstraint, SketchGeom } from '@faicad/faijs/sketch';

interface P {
  x: number
  y: number
}

/** The two chainable endpoints of a segment geometry, or undefined when the kind cannot join a contour chain. */
function endpointPair(g: SketchGeom): [P, P] | undefined {
  switch (g.kind) {
    case 'line':
      return [{ x: g.x1, y: g.y1 }, { x: g.x2, y: g.y2 }];
    case 'arc':
      // canonical arc: center + radius + start/end angles (radians)
      return [
        { x: g.cx + g.r * Math.cos(g.a0), y: g.cy + g.r * Math.sin(g.a0) },
        { x: g.cx + g.r * Math.cos(g.a1), y: g.cy + g.r * Math.sin(g.a1) },
      ];
    case 'bspline': {
      const first = g.poles[0];
      const last = g.poles[g.poles.length - 1];
      if (!first || !last) return undefined;
      return [{ x: first.x, y: first.y }, { x: last.x, y: last.y }];
    }
    default:
      return undefined; // circle self-closes; ellipse/point never join (segEnds default)
  }
}

/** Map a Ref's `at` to a segment endpoint ordinal, or undefined for non-endpoint anchors (mid/center/exotic numerics). */
function endOrdinal(at: At | undefined): 0 | 1 | undefined {
  if (at === undefined || at === 'start' || at === 0) return 0;
  if (at === 'end' || at === 1) return 1;
  return undefined;
}

/**
 * G1-open (plan §6.1): static mirror of the run-time OPEN-CHAIN builder
 * (`contour.js::chainOpenSegments`, `OPEN_CHAIN_TOL = 1e-6`).
 *
 * A provably-open sketch can be emitted as `as:'wire'`, which makes the
 * run-time op chain the authored segments in order and throw
 * `E_SKETCHC_DISJOINT` on the first join that misses. This predicate runs the
 * SAME decision at convert time on the projected inputs, so a broken chain is
 * baked with an explicit gap instead of shipping a guaranteed run failure.
 *
 * Same three rules as the kernel: authored order (no reordering), each segment
 * may be flipped, never skip a break. Construction geometry and points do not
 * participate; any other non-chainable profile kind (an ellipse arc) returns
 * false — its endpoints cannot be verified statically, so the caller must not
 * gamble on it.
 *
 * @param geoms canonical sketch geometry (the would-be `cad.createSketch` inputs)
 * @param tol join tolerance (default mirrors `OPEN_CHAIN_TOL`)
 * @returns true when the profile segments form ONE continuous authored chain.
 */
export function openChainIsContinuous(geoms: SketchGeom[], tol = 1e-6): boolean {
  let tail: P | undefined;
  for (const g of geoms) {
    if (g.construction || g.kind === 'point') continue;
    const ends = endpointPair(g);
    if (!ends) return false; // ellipse arc / unknown kind — cannot verify statically
    const [a, b] = ends;
    if (tail === undefined) {
      tail = b;
      continue;
    }
    const near = (p: P, q: P): boolean => Math.hypot(p.x - q.x, p.y - q.y) <= tol;
    if (near(tail, a)) {
      tail = b;
      continue;
    }
    if (near(tail, b)) {
      tail = a;
      continue;
    }
    return false;
  }
  return true;
}

/**
 * GOTCHA（2026-12-20，fixtures/bench freecad-805633e8a2 Sketch004 / -65b5cf6dcd）：
 * `contour.js::reverseSeg` 对样条**只交换端点坐标**，并不反转曲线数据
 * （注释自认 "requires knot reversal + weight reversal"）。于是闭轮廓里一旦
 * DFS 需要反向穿过一条 bspline，链内相邻段在放置管线重放时就对不上：实测
 * 报 `E_PROFILE_OPEN: segment N ends at [x,y] but next point is [x',y']`，
 * 差值恰是该样条两端点间距（805633 约 1.0mm）。线段/圆弧的 reverseSeg 会
 * 完整翻转自身字段，只有样条有这个洞。
 *
 * 修法（转换器侧、静态可判）：发射前把每条闭轮廓/开放链**预定向**——按
 * `extractContours` 的同一 DFS 语义找出会被反向的样条，用精确的 NURBS 反向
 * （极点逆序 + 节点向量关于域中点反射 + 权重逆序）改写其数据。这样运行期
 * DFS 沿链正向走，永远不会再反向样条。几何集合不变（同一条曲线），只是参数
 * 方向反过来，因此体积/轮廓 parity 不受影响。
 *
 * 迭代到不动点：翻转一条样条会改变 DFS 的候选匹配，最多 6 轮；仍失败则原样
 * 返回（运行期照旧报错，不掩盖）。
 */

/** Exact reversal of a canonical bspline geometry (same curve, opposite parameter direction). */
function reverseBspline(g: Extract<SketchGeom, { kind: 'bspline' }>): SketchGeom {
  const d0 = g.knots[0]!;
  const d1 = g.knots[g.knots.length - 1]!;
  const reflect = (u: number): number => d1 - (u - d0);
  return {
    ...g,
    poles: [...g.poles].reverse(),
    knots: [...g.knots].reverse().map(reflect),
    ...(g.weights ? { weights: [...g.weights].reverse() } : {}),
  };
}

interface ChainPoolEntry { i: number; a: P; b: P; reversed: boolean }

/** Run the `extractContours` DFS semantics over `entries` and report which geom indices it traverses backwards. */
function dfsReversedIndices(entries: ChainPoolEntry[], tol: number): Set<number> {
  const near = (p: P, q: P): boolean => Math.hypot(p.x - q.x, p.y - q.y) <= tol;
  const used = new Array<boolean>(entries.length).fill(false);
  const reversed = new Set<number>();
  // Map entry position → geom index for reporting; entries preserve geom order.
  for (let s = 0; s < entries.length; s++) {
    if (used[s]) continue;
    used[s] = true;
    const head = entries[s]!.a;
    const walk: number[] = [];
    const dfs = (tail: P): boolean => {
      if (walk.length > 0 && near(tail, head)) return true;
      for (let c = 0; c < entries.length; c++) {
        if (used[c]) continue;
        const cand = entries[c]!;
        used[c] = true;
        let ok = false;
        if (near(tail, cand.a)) {
          walk.push(c);
          ok = dfs(cand.b);
        } else if (near(tail, cand.b)) {
          walk.push(c);
          reversed.add(cand.i);
          ok = dfs(cand.a);
        }
        if (ok) return true;
        used[c] = false;
        walk.pop();
      }
      return false;
    };
    if (!dfs(entries[s]!.b)) {
      // Unclosed chain (open profile emitted as wire): the authored-order walk is
      // what chainOpenSegments will do. Record its backwards traversals instead.
      // Reset and replay the linear authored walk.
      reversed.clear();
      let tail: P | undefined;
      for (let c = 0; c < entries.length; c++) {
        const e = entries[c]!;
        if (tail === undefined) { tail = e.b; continue; }
        if (near(tail, e.a)) { tail = e.b; continue; }
        if (near(tail, e.b)) { reversed.add(e.i); tail = e.a; continue; }
        break; // disjoint — nothing more to learn
      }
      return reversed;
    }
  }
  return reversed;
}

/**
 * Pre-orient a sketch's bspline geometry so the run-time contour walk never has
 * to reverse a spline ({@link reverseBspline} exact reversal). Returns NEW geoms
 * (same order / same indices / same constraints refs) — inputs are never mutated.
 *
 * @param geoms canonical sketch geometry (would-be `cad.createSketch` inputs)
 * @returns geoms with any DFS-reversed bspline replaced by its exact opposite
 */
export function orientSplinesForClosure(geoms: readonly SketchGeom[]): SketchGeom[] {
  return orientSplinesCore(geoms).geoms;
}

function orientSplinesCore(geoms: readonly SketchGeom[]): { geoms: SketchGeom[]; reversed: Set<number> } {
  const out: SketchGeom[] = geoms.map((g) => ({ ...g }) as SketchGeom);
  const touched = new Set<number>();
  const chainable = (g: SketchGeom): g is Extract<SketchGeom, { kind: 'line' | 'arc' | 'bspline' }> =>
    !g.construction && (g.kind === 'line' || g.kind === 'arc' || g.kind === 'bspline');
  const entriesOf = (): ChainPoolEntry[] => {
    const list: ChainPoolEntry[] = [];
    for (let i = 0; i < out.length; i++) {
      const g = out[i]!;
      if (!chainable(g)) continue;
      const ends = endpointPair(g);
      if (!ends) continue;
      list.push({ i, a: ends[0], b: ends[1], reversed: false });
    }
    return list;
  };
  for (let round = 0; round < 6; round++) {
    const rev = dfsReversedIndices(entriesOf(), 1e-7);
    const bsplines = [...rev].filter((i) => out[i]!.kind === 'bspline');
    if (bsplines.length === 0) return { geoms: out, reversed: touched };
    for (const i of bsplines) {
      const g = out[i] as Extract<SketchGeom, { kind: 'bspline' }>;
      if (g.periodic) continue; // periodic reversal is a different transform — leave it
      out[i] = reverseBspline(g);
      if (touched.has(i)) touched.delete(i); else touched.add(i);
    }
  }
  return { geoms: out, reversed: touched };
}

/**
 * qq 2026-12-22: reversing a bspline's poles swaps its start/end parameter
 * direction, so every constraint endpoint reference (`at: 'start' | 'end'`,
 * or numeric 0/1) pointing at that geometry must swap ends too — otherwise the
 * solver attaches the neighbor to the WRONG end, warps the profile and the
 * run-time contour chain breaks with `E_PROFILE_OPEN`. Returns NEW constraint
 * objects; constraints not referencing a reversed spline are passed through.
 */
export function orientSplinesAndConstraints(
  geoms: readonly SketchGeom[],
  constraints: readonly SketchConstraint[],
): { geoms: SketchGeom[]; constraints: SketchConstraint[] } {
  const { geoms: out, reversed } = orientSplinesCore(geoms);
  if (reversed.size === 0) return { geoms: out, constraints: [...constraints] };
  const swapAt = (at: unknown): unknown => {
    if (at === 'start') return 'end';
    if (at === 'end') return 'start';
    if (at === 0) return 1;
    if (at === 1) return 0;
    return at;
  };
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      const isRef = typeof o.index === 'number' && 'at' in o && reversed.has(o.index);
      const copy: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(o)) copy[k] = walk(val);
      if (isRef) copy.at = swapAt(o.at);
      return copy;
    }
    return v;
  };
  return {
    geoms: out,
    constraints: constraints.map((c) => walk(c) as SketchConstraint),
  };
}

/**
 * Decide whether canonical sketch geometry + constraints guarantee a closed
 * profile loop (gate for baking a parametric `cad.createSketch`).
 *
 * @param geoms canonical sketch geometry (the would-be `cad.createSketch` inputs)
 * @param constraints canonical constraints travelling with them
 * @returns true when a closed profile loop is topologically guaranteed —
 *   emit the parametric `cad.createSketch`; false when the profile is provably open
 *   (the run-time op will throw E_SKETCHC_NO_CONTOUR — bake with an explicit
 *   gap instead of shipping a guaranteed run failure).
 */
export function hasConstraintClosedLoop(geoms: SketchGeom[], constraints: SketchConstraint[]): boolean {
  // self-closed profiles: any non-construction circle is a loop on its own
  for (const g of geoms) {
    if (!g.construction && g.kind === 'circle' && g.r > 0) return true;
  }

  // profile segments that can chain (same set extractContours pools)
  const segs: { i: number; a: P; b: P }[] = [];
  for (let i = 0; i < geoms.length; i++) {
    const g = geoms[i]!;
    if (g.construction) continue;
    const ends = endpointPair(g);
    if (ends) segs.push({ i, a: ends[0], b: ends[1] });
  }
  if (segs.length === 0) return false;

  // union-find over endpoint nodes keyed `${geomIndex}:${0|1}`
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let root = parent.get(x) ?? x;
    while (root !== (parent.get(root) ?? root)) root = parent.get(root) ?? root;
    let cur = x;
    while (cur !== root) {
      const nxt = parent.get(cur) ?? cur;
      parent.set(cur, root);
      cur = nxt;
    }
    return root;
  };
  /** false = the two nodes were ALREADY connected (a cycle closes) */
  const union = (x: string, y: string): boolean => {
    const rx = find(x);
    const ry = find(y);
    if (rx === ry) return false;
    parent.set(rx, ry);
    return true;
  };

  // 1. coincident constraints between two PROFILE endpoints (construction
  //    refs are ignored: they anchor construction geometry, they never merge
  //    two profile points)
  const tagIdx = new Map<string, number>();
  for (let i = 0; i < geoms.length; i++) {
    const t = geoms[i]?.tag;
    if (t !== undefined) tagIdx.set(t, i);
  }
  const profileSeg = new Set(segs.map((s) => s.i));
  const resolve = (ref: Ref): { i: number; end: 0 | 1 } | undefined => {
    const i = 'index' in ref ? ref.index : tagIdx.get(ref.tag);
    if (i === undefined || !profileSeg.has(i)) return undefined;
    const end = endOrdinal(ref.at);
    return end === undefined ? undefined : { i, end };
  };
  for (const c of constraints) {
    if (c.kind !== 'coincident') continue;
    const p = resolve(c.a);
    const q = resolve(c.b);
    if (!p || !q) continue;
    if (p.i === q.i && p.end === q.end) continue;
    union(`${p.i}:${p.end}`, `${q.i}:${q.end}`);
  }

  // 2. numeric coincidence between endpoints of DIFFERENT profile segments —
  //    the run-time chaining joins coordinates within 1e-7 with or without a
  //    constraint, so the topology check must see the same identity
  const eps = 1e-7;
  for (let x = 0; x < segs.length; x++) {
    const sx = segs[x]!;
    for (let y = x + 1; y < segs.length; y++) {
      const sy = segs[y]!;
      for (const [ex, ey] of [[0, 0], [0, 1], [1, 0], [1, 1]] as const) {
        const px = ex === 0 ? sx.a : sx.b;
        const py = ey === 0 ? sy.a : sy.b;
        if (Math.hypot(px.x - py.x, px.y - py.y) <= eps) {
          union(`${sx.i}:${ex}`, `${sy.i}:${ey}`);
        }
      }
    }
  }

  // 3. cycle detection: add each profile segment as an edge between its
  //    endpoint classes; an edge whose ends are already connected closes a
  //    cycle — exactly the chain extractContours' DFS would find
  for (const s of segs) {
    if (!union(`${s.i}:0`, `${s.i}:1`)) return true;
  }
  return false;
}

/**
 * qq 2026-12-22: `extractContours` drops a SINGLE self-closed segment because
 * its DFS accepts only chains with `solved.length > 1` (`contour.js`). A
 * clamped non-periodic B-spline whose first pole equals its last pole is a
 * closed profile in FreeCAD (基本曲线图形 (1) Pad). Recover it statically from
 * the solved geometry so it follows the same L2 dead-profile fallback path
 * (never a guaranteed run-time E_SKETCHC_NO_CONTOUR `createSketch`).
 */
export function selfClosedSplineContours(
  geoms: readonly {
    kind: string; construction?: boolean;
    poles?: readonly { x: number; y: number }[]; knots?: readonly number[];
    degree?: number; periodic?: boolean; weights?: readonly number[];
    x1?: number; y1?: number; x2?: number; y2?: number;
  }[],
): Contour[] {
  const out: Contour[] = [];
  for (const g of geoms) {
    if (g.construction || g.kind !== 'bspline' || g.periodic) continue;
    const poles = g.poles ?? [];
    const knots = g.knots ?? [];
    const degree = g.degree ?? 0;
    if (poles.length < 2 || knots.length === 0) continue;
    const p0 = poles[0]!;
    const p1 = poles[poles.length - 1]!;
    const x1 = g.x1 ?? p0.x;
    const y1 = g.y1 ?? p0.y;
    const x2 = g.x2 ?? p1.x;
    const y2 = g.y2 ?? p1.y;
    if (Math.hypot(x1 - x2, y1 - y2) > 1e-7) continue;
    // distinct knots + multiplicities (same layout as toSplineSeg)
    const dk: number[] = [];
    const mult: number[] = [];
    for (const k of knots) {
      if (dk.length > 0 && dk[dk.length - 1] === k) mult[mult.length - 1]! += 1;
      else { dk.push(k); mult.push(1); }
    }
    const lo = knots[degree] ?? 0;
    const hi = knots[knots.length - degree - 1] ?? lo;
    out.push({
      closed: true,
      segments: [{
        kind: 'spline',
        degree,
        poles: poles.flatMap((p) => [p.x, p.y]),
        knots: dk,
        multiplicities: mult,
        ...(g.weights && g.weights.length > 0 ? { weights: [...g.weights] } : {}),
        ...(lo !== hi ? { first: lo, last: hi } : {}),
        x1, y1, x2, y2,
      } as unknown as Contour['segments'][number]],
    });
  }
  return out;
}
