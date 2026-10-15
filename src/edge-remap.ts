/**
 * edge-remap — G3-2b：FCStd EdgeN → faijs 重建链序号的转换期重映射
 *
 * 背景（G3-1 探针实证，Yellow_gearmotor_L）：PartDesign 特征形状是**累积语义**
 * ——FCStd 的 `Fillet.Base = Pad003 的 Edge16/4` 锚定在链累积体（冻结 .brp，
 * 30 条边）上；faijs 发射的 `edgeRef(Pad003, N)` 先前解析在 6 条边的单步形状
 * 上（域错，G3-1 已把基座重定向到链累积变量）；但域对了之后**枚举顺序仍漂移**
 * （TopExp::MapShapes 顺序随构建史/版本变化，运行期 edgeRef 解析到错误的边
 * ——取点产品 RUN-OK 但 volume 偏 12.7%）。
 *
 * 本模块在**转换期**重放运行期链的构造史（同一 kernel、同一 op 序、几何等价
 * 的输入——冻结 sketch/资产 .brp 已带全局坐标），对重放链与冻结累积体分别
 * 指纹（边端点坐标集），按**唯一对应**把 FCStd EdgeN 映射到重放序号 == 运行期
 * 序号。铁律：映射必须逐步唯一对应；任何一步一对多/丢失 ⇒ 显式失败（调用方
 * 判 bake），绝不静默取近似序号。
 *
 * v1 重放 op 集（实测 still-failing 语料的链上 op 分布后定型）：Pad/Revolution
 * 的面挤出/旋转（fromBREP 冻结 sketch 面 + Length/Reversed）、Pocket/Cut 的
 * 减（同上）、非累积体的 fromBREP（Part::Box/Cylinder 等图元与 import_brep
 * 资产——它们的冻结 Shape 即单步形状）。UpTo/镜像族 ⇒ 重放失败 ⇒ bake；
 * Midplane ⇒ 双臂棱柱 fuse 回放（N-4.3, 2026-10-15，镜像运行期发射）。
 *
 * N-4.4 轮廓域保真守卫（2026-10-16）：profile 特征的重放 extrusion 用的是
 * **冻结草图 Shape**（FreeCAD 存下的 geometry 线集合），而运行期发射的是
 * `cad.sketch`（解算 → contour 构面）后的 extrude——两者的边集只当「冻结
 * 线集 ≡ contour 边集」时才相等。草图带**不在任何 contour 上的几何**（内环
 * 线，如把引脚方框切开的对角线）时冻结线集更大，两个序号域漂移，映射出的
 * 每个序号都是毒药（运行期 edgeRef 解析错边/邻面无 role lineage）。调用方
 * 经 `profileContourEdgeCounts` 传入每张草图解算 contour 的边数；计数不符
 * ⇒ 确定性域漂移 ⇒ 诚实 bake（判据是框架无关的拓扑计数）。
 */

import type { FcstdDocument, FcstdObject } from './document.js';
import { memberText, type FcstdArchive } from './unpack.js';
import { shapeBrpFile } from './external-geo.js';
import { placementOf, quatToMatrix } from './placement.js';

/** 一条边的指纹：两端顶点坐标（0.1 nm 量化、排序），构造史无关。 */
export type EdgeFp = [number, number, number][];

/** 重映射判定（computeEdgeOrdinalRemap 的结果；失败 ⇒ 调用方对该特征 bake）。 */
export type EdgeOrdinalRemap = { ok: true; map: Map<number, number> } | { ok: false; reason: string };

/**
 * 从 kernel 句柄提取边指纹（两端顶点；退化边顶点数 < 2 ⇒ 空数组，匹配自然失败）。
 */
export function edgeFingerprint(kernel: EdgeRemapKernel, edgeHandle: unknown): EdgeFp {
  const verts = kernel.getSubShapes(edgeHandle, 'vertex');
  const pts: EdgeFp = [];
  for (const v of verts) {
    try {
      const p = kernel.vertexPosition(v);
      pts.push([Number(p.x.toFixed(7)), Number(p.y.toFixed(7)), Number(p.z.toFixed(7))]);
    } catch {
      return [];
    }
  }
  pts.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
  return pts;
}

/**
 * 纯匹配器：冻结侧 EdgeN（1 起）× 重放侧序号（1 起）按指纹一一对应。
 * `only` 限定需要判定的冻结序号（1 起）——只要求**被引用的边**唯一对应；
 * 未引用边的重复/丢失不阻断（对称几何在 fuse 后常产生同指纹边，G3-2b 取点
 * 实证：Edge21 一对多但 Edge16/4 唯一——全量唯一判据过度保守，违反 R-C）。
 * 被引用边命中 0 个或 ≥2 个同指纹重放边 ⇒ 失败（调用方 bake）。
 */
export function matchEdgeOrdinals(
  frozen: EdgeFp[],
  replay: EdgeFp[],
  only?: readonly number[],
): { ok: true; map: Map<number, number> } | { ok: false; reason: string } {
  const map = new Map<number, number>();
  const wanted = only ?? frozen.map((_, i) => i + 1);
  for (const n of wanted) {
    const fp = frozen[n - 1];
    // F-2 (2026-10-07, door-rod-ring probe + bucket retest): a CLOSED edge
    // (full circle) has ONE seam vertex and its 1-point fingerprint DOES match
    // uniquely at convert time — but the bucket retest refuted the relaxed
    // guard: 8/16 products regressed gap->RUN-FAIL (runtime edgeRef rejects
    // those refs: no-role-lineage / ordinal drift the static match cannot
    // see), vs only 2 RUN-OK improvements. Per the iron rule the strict
    // guard stays: closed-edge refs keep the honest bake until the runtime
    // rejection cause is statically decidable.
    if (!fp || fp.length < 2) return { ok: false, reason: `frozen edge ${n} degenerate (vertex count ${fp?.length ?? 0})` };
    const hits: number[] = [];
    for (let j = 0; j < replay.length; j++) {
      const rp = replay[j]!;
      if (rp.length !== fp.length) continue;
      if (fp.every((p, k) => Math.abs(p[0] - rp[k]![0]!) < 1e-6 && Math.abs(p[1] - rp[k]![1]!) < 1e-6 && Math.abs(p[2] - rp[k]![2]!) < 1e-6)) {
        hits.push(j + 1);
      }
    }
    if (hits.length !== 1) {
      return { ok: false, reason: `frozen edge ${n} matched ${hits.length} replay edges (need exactly 1)` };
    }
    map.set(n, hits[0]!);
  }
  return { ok: true, map };
}

/** 重放器的最小 kernel 面（EdgeRemapKernel）：只列实际调用的方法。 */
export interface EdgeRemapKernel {
  fromBREP(brp: string): unknown;
  getSubShapes(shape: unknown, type: 'edge' | 'vertex' | 'face' | 'solid'): unknown[];
  vertexPosition(v: unknown): { x: number; y: number; z: number };
  extrude(shape: unknown, dx: number, dy: number, dz: number): unknown;
  fuse(a: unknown, b: unknown, tools: unknown[], tol: number): unknown;
  cut(a: unknown, b: unknown, tools: unknown[], tol: number): unknown;
  /** occt-wasm L1: constant-radius fillet on edge handles (G3-2f replay). */
  fillet(solid: unknown, edges: unknown[], radius: number): unknown;
  release(shape: unknown): void;
}

/** 链上单个特征的重放指令（由 `buildReplayOps` 从 doc 对象图提取）。 */
export type ReplayOp =
  | { op: 'add'; shape: unknown; kind: 'fuse' }
  | { op: 'cut'; shape: unknown }
  | { op: 'base'; shape: unknown }
  /** G3-2f: constant-radius fillet on edges matched by frozen fingerprint. */
  | { op: 'fillet'; radius: number; edgeFps: EdgeFp[] };

/**
 * 从 doc 对象图提取重放指令序列（Base 起到 fillet 的 BaseFeature 为止）。
 * 语义对齐 codegen M9.4 链折叠：首个特征 = base；加法特征 fuse；减法特征 cut。
 * 不支持的特征形态（Midplane/UpTo/镜像/复合）返回失败（调用方 bake）。
 */
export function buildReplayOps(
  doc: FcstdDocument,
  archive: FcstdArchive,
  kernel: EdgeRemapKernel,
  chainFeatureNames: readonly string[],
  uptoFeatureName: string,
  domainCounts?: ReadonlyMap<string, number>,
): { ok: true; ops: ReplayOp[] } | { ok: false; reason: string } {
  const byName = new Map(doc.objects.map((o) => [o.name, o]));
  const ops: ReplayOp[] = [];
  // Datum/profile carriers live in the Body Group too but contribute no chain
  // material — skip them; unknown FEATURES fail (missing material ⇒ the
  // fingerprint match below fails ⇒ bake, which is the honest outcome).
  const SKIP_TYPES = new Set([
    'Sketcher::SketchObject', 'Part::Part2DObjectPython', 'Sketcher::SketchObjectPython',
    'App::Origin', 'App::Plane', 'App::Line', 'PartDesign::Plane', 'PartDesign::Line',
  ]);
  // Replay from the CHAIN BASE (first feature) up to and including the
  // anchoring feature — the frozen cumulative Shape of `uptoFeatureName` is
  // the accumulated result of exactly that prefix (M9.4 chain semantics).
  for (const name of chainFeatureNames) {
    if (SKIP_TYPES.has(byName.get(name)?.type ?? '')) continue;
    const obj = byName.get(name);
    if (!obj) return { ok: false, reason: `chain feature ${name} missing from document` };
    const prism = singleStepShape(obj, doc, archive, kernel, domainCounts);
    if (!prism.ok) return { ok: false, reason: `${name}: ${prism.reason}` };
    if (ops.length === 0 && obj.type !== 'PartDesign::Pocket' && obj.type !== 'Part::Cut') {
      ops.push({ op: 'base', shape: prism.shape });
    } else if (obj.type === 'PartDesign::Pocket' || obj.type === 'Part::Cut') {
      ops.push({ op: 'cut', shape: prism.shape });
    } else {
      ops.push({ op: 'add', shape: prism.shape, kind: 'fuse' });
    }
    if (name === uptoFeatureName) break;
  }
  if (ops.length === 0) return { ok: false, reason: `chain feature ${uptoFeatureName} not found in chain` };
  return { ok: true, ops };
}

/** Part-workbench boolean nodes: their frozen Shape is cumulative, so they
 *  contribute no leaf material of their own — their children do. */
const LOOSE_BOOLEAN_TYPES = new Set(['Part::Fuse', 'Part::MultiFuse', 'Part::Cut']);

/**
 * G3-2f: replay the ops built SO FAR (base/add/cut/fillet) into a shape —
 * shared by the final replay executor in computeEdgeOrdinalRemap.
 *
 * Exported (R-1, 2026-10-08): the G3-5 identity fallback SWALLOWS the reason
 * the replay could not run, and that reason is exactly what decides whether a
 * sample is fixable (a) or must bake (b). Diagnostic scripts replay the chain
 * directly to read it instead of guessing from the empty map.
 */
export function replayChain(
  ops: readonly ReplayOp[],
  kernel: EdgeRemapKernel,
): { ok: true; chain: unknown } | { ok: false; reason: string } {
  let chain: unknown;
  for (const op of ops) {
    if (op.op === 'base') {
      chain = op.shape;
    } else if (op.op === 'add') {
      try {
        chain = kernel.fuse(chain!, op.shape, [], 1e-7);
      } catch (e) {
        return { ok: false, reason: `chain replay fuse failed: ${String(e).slice(0, 80)}` };
      }
    } else if (op.op === 'cut') {
      try {
        chain = kernel.cut(chain!, op.shape, [], 1e-7);
      } catch (e) {
        return { ok: false, reason: `chain replay cut failed: ${String(e).slice(0, 80)}` };
      }
    } else if (op.op === 'fillet') {
      // select current-chain edges matching the stored frozen fingerprints;
      // multi-hits on symmetric geometry => fail (the whole tree bakes)
      const edges = kernel.getSubShapes(chain!, 'edge');
      const handles: unknown[] = [];
      for (const fp of op.edgeFps) {
        const hits = edges.filter((h) => sameFp(edgeFingerprint(kernel, h), fp));
        if (hits.length !== 1) {
          return { ok: false, reason: `fillet replay: a referenced edge matched ${hits.length} chain edges (need 1)` };
        }
        handles.push(hits[0]);
      }
      try {
        chain = kernel.fillet(chain!, handles, op.radius);
      } catch (e) {
        return { ok: false, reason: `chain replay fillet failed: ${String(e).slice(0, 80)}` };
      }
    }
    if (!chain) return { ok: false, reason: `chain replay ${op.op} produced no shape` };
  }
  if (!chain) return { ok: false, reason: 'chain replay produced no shape' };
  return { ok: true, chain };
}

/** unordered endpoint-set equality for fingerprints */
function sameFp(a: EdgeFp, b: EdgeFp): boolean {
  if (a.length !== b.length) return false;
  return a.every((p, i) => b[i]!.every((c, j) => Math.abs(c - p[j]!) < 1e-9));
}

function looseLink(obj: FcstdObject, prop: string): string | undefined {
  return obj.properties.get(prop)?.children[0]?.attributes['value'];
}

function looseLinkList(obj: FcstdObject, prop: string): string[] {
  const list = obj.properties.get(prop)?.children[0];
  if (!list) return [];
  return list.children.map((c) => c.attributes['value']).filter((v): v is string => !!v);
}

/**
 * G3-2d — loose (Body-less) Part-workbench boolean trees: expand the tree
 * rooted at `rootName` into a linear op sequence matching the EMITTED faijs
 * execution order (pre-order with mode flip under Cut):
 *   Cut(Fuse(A,B), C) → base A, add B, cut C
 *   Fuse(Cut(A,B), C) → base A, cut B, add C
 * Leaves (primitives / imported assets / PartDesign features) take their
 * frozen single-step Shape via singleStepShape (Part-workbench shapes are
 * per-feature results, NOT chain accumulators — only PartDesign::Body
 * features accumulate). Cycles / unsupported nodes ⇒ ok:false (bake).
 */
export function buildLooseReplayOps(
  doc: FcstdDocument,
  archive: FcstdArchive,
  kernel: EdgeRemapKernel,
  rootName: string,
  domainCounts?: ReadonlyMap<string, number>,
): { ok: true; ops: ReplayOp[] } | { ok: false; reason: string } {
  const byName = new Map(doc.objects.map((o) => [o.name, o]));
  const ops: ReplayOp[] = [];
  const visit = (
    name: string,
    mode: 'base' | 'add' | 'cut',
    seen: ReadonlySet<string>,
  ): { ok: true } | { ok: false; reason: string } => {
    if (seen.has(name)) return { ok: false, reason: `cyclic boolean link at ${name}` };
    const obj = byName.get(name);
    if (!obj) return { ok: false, reason: `loose-chain feature ${name} missing from document` };
    if (LOOSE_BOOLEAN_TYPES.has(obj.type)) {
      const seen2 = new Set(seen).add(name);
      // children in source order; under a Cut the Tool subtree is subtracted
      const kids: { name: string; flip: boolean }[] = [];
      const base = looseLink(obj, 'Base');
      if (base) kids.push({ name: base, flip: false });
      if (obj.type === 'Part::Cut') {
        const tool = looseLink(obj, 'Tool');
        if (tool) kids.push({ name: tool, flip: true });
      } else {
        for (const s of looseLinkList(obj, 'Shapes')) kids.push({ name: s, flip: false });
        const tool = looseLink(obj, 'Tool');
        if (tool && !kids.some((k) => k.name === tool)) kids.push({ name: tool, flip: false });
      }
      if (kids.length === 0) return { ok: false, reason: `${obj.type} ${name} has no operand links` };
      for (const k of kids) {
        const childMode: 'base' | 'add' | 'cut' =
          mode === 'base' ? (k.flip ? 'cut' : 'base')
          : k.flip ? (mode === 'add' ? 'cut' : 'add')
          : mode;
        const r = visit(k.name, childMode, seen2);
        if (!r.ok) return r;
      }
      return { ok: true };
    }
    // G3-2e/G3-2f verdict (SD_card retest evidence): a fillet/chamfer INSIDE a
    // loose chain is a cumulative intermediate node. G3-2f TRIED replaying
    // chained fillets (frozen-base fingerprint edge selection + kernel.fillet)
    // — the SD_card retest refuted it: the predicted domain diverges from the
    // runtime rebuild (Edge42 predicted vs [1,28] at runtime), so the ordinal
    // map is statically UNDECIDABLE for this shape. Honest bake stays.
    if (obj.type === 'PartDesign::Fillet' || obj.type === 'Part::Fillet'
      || obj.type === 'PartDesign::Chamfer' || obj.type === 'Part::Chamfer') {
      return { ok: false, reason: `loose-chain ${obj.type} ${name} is a cumulative intermediate node — not replayable (G3-2e)` };
    }
    // leaf: single-step frozen shape
    const prism = singleStepShape(obj, doc, archive, kernel, domainCounts);
    if (!prism.ok) return { ok: false, reason: `${name}: ${prism.reason}` };
    // the very first leaf is the chain base regardless of nominal mode —
    // unless the tree's first leaf is a subtraction target (degenerate:
    // cut-before-base), which cannot satisfy a base op; fail honestly.
    if (ops.length === 0 && mode === 'cut') {
      return { ok: false, reason: `loose tree's first leaf ${name} is a cut operand (no base)` };
    }
    if (ops.length === 0) ops.push({ op: 'base', shape: prism.shape });
    else if (mode === 'cut') ops.push({ op: 'cut', shape: prism.shape });
    else ops.push({ op: 'add', shape: prism.shape, kind: 'fuse' });
    return { ok: true };
  };
  const r = visit(rootName, 'base', new Set());
  if (!r.ok) return r;
  if (ops.length === 0) return { ok: false, reason: `loose tree ${rootName} produced no material` };
  return { ok: true, ops };
}

/**
 * 单步形状：一个特征「自己这一步」贡献的几何（非累积）。
 * - Pad/Revolution：冻结 profile sketch 面（.brp 已带全局坐标）挤出/旋转；
 * - Pocket/Cut 的工具棱柱：同上（调用方决定 add/cut）；
 * - 图元/资产（Part::Box、import_brep 等）：fromBREP 自身冻结 Shape（非累积）。
 */
function singleStepShape(
  obj: FcstdObject,
  doc: FcstdDocument,
  archive: FcstdArchive,
  kernel: EdgeRemapKernel,
  domainCounts?: ReadonlyMap<string, number>,
): { ok: true; shape: unknown } | { ok: false; reason: string } {
  // profile-driven features: find the profile sketch / source shape.
  // N-4.3 (2026-10-15): the legacy `Sketch` property fallback mirrors
  // feature-translate's profileLink (feature-translate.ts:671-672). Old
  // FreeCAD saves store the Pad/Pocket profile link under `Sketch`, not
  // `Profile` (census: 113 CONV-FAIL products baked with
  // `no Profile link` purely because the replay engine lacked the fallback
  // the runtime translator has had all along).
  const profileProp = obj.properties.get('Profile') ?? obj.properties.get('Sections') ?? obj.properties.get('Sketch');
  const profileLink = profileProp?.children[0]?.attributes['value'];
  switch (obj.type) {
    case 'PartDesign::Pad':
    case 'PartDesign::Pocket': {
      if (!profileLink) return { ok: false, reason: 'no Profile link' };
      // Type: only Length is replayable (UpTo*/TwoLengths/Midplane ⇒ bake).
      // GOTCHA: `Type` is an App::PropertyEnumeration — the parser stores the
      // integer in the child element's `value` attribute (e.g. <Integer value="0"/>),
      // with an empty valueText; "0" == "Length" (FreeCAD's default). An absent
      // property is also Length (same default the chamfer branch already relies on).
      const typeEl = obj.properties.get('Type')?.children[0];
      const type = typeEl?.attributes['value'] ?? typeEl?.valueText ?? 'Length';
      if (type !== 'Length' && type !== '0' && type !== '') return { ok: false, reason: `Pad/Pocket Type=${type} not replayable` };
      const len = propNum(obj, 'Length');
      if (len === undefined || len === 0) return { ok: false, reason: 'missing/zero Length' };
      const intoMaterial = obj.type === 'PartDesign::Pocket';
      const reversed = propBool(obj, 'Reversed');
      const sign = (intoMaterial !== reversed ? -1 : 1);
      const face = frozenFace(profileLink, doc, archive, kernel);
      if (!face.ok) return { ok: false, reason: face.reason };
      // N-4.4 轮廓域保真守卫（2026-10-16）：运行期对本 profile 发射的是
      // `cad.sketch`（解算 → contour 构面）后的 extrude，其棱柱边集 =
      // contour 边集；本重放 extrude 的是冻结草图 Shape（全部 geometry 边
      // 的线集合）。两者只当「冻结线集 ≡ contour 边集」时同域——草图带不
      // 在任何 contour 上的几何（内环线）时冻结线集更大，序号域漂移，
      // 指纹匹配仍可能"唯一命中"（命中在错的域里），运行期 edgeRef 遂解析
      // 错边或撞上无 role lineage 的邻面。实证：2x1/2x2/2x24 2mm-pitch
      // header（frozen 9e vs contours 8e，对角线切方框）三例全部
      // CONV-FAIL→RUN-FAIL；113 产品普查中计数不符仅 5 例，另 2 例本就
      // 诚实 bake。计数判据框架无关（两侧都是拓扑计数），不依赖 placement。
      const contourEdges = domainCounts?.get(profileLink);
      if (contourEdges !== undefined) {
        const frozenEdges = kernel.getSubShapes(face.shape, 'edge').length;
        if (frozenEdges !== contourEdges) {
          return {
            ok: false,
            reason: `profile sketch ${profileLink}: frozen Shape carries ${frozenEdges} edge(s) but the solved contours carry ${contourEdges} — replay ordinal domain diverges from the runtime emission (interior geometry)`,
          };
        }
      }
      const n = sketchNormal(face.sketch);
      if (propBool(obj, 'Midplane')) {
        // N-4.3 (2026-10-15): midplane replay — mirror the RUNTIME emission
        // (feature-translate.ts:1381-1391): two half prisms about the sketch
        // plane, fused. The remap's consumer is the runtime edgeRef, so the
        // replay must model the same construction the emitted chain builds;
        // a single translated full-length prism would produce a different
        // edge population (fuse split seams) and silently poison the map.
        // Reversed is a geometric no-op on a symmetric prism. Census: 57
        // products (all Body-ful, all `Profile` era) carried this gap.
        const half = len / 2;
        let pos: unknown;
        let neg: unknown;
        let shape: unknown;
        try {
          pos = kernel.extrude(face.shape, n[0] * half, n[1] * half, n[2] * half);
          neg = kernel.extrude(face.shape, -n[0] * half, -n[1] * half, -n[2] * half);
          shape = kernel.fuse(pos, neg, [], 1e-7);
        } catch (e) {
          return { ok: false, reason: `kernel midplane extrude/fuse threw: ${String(e).slice(0, 80)}` };
        }
        if (!shape) return { ok: false, reason: 'kernel midplane fuse returned nothing' };
        return { ok: true, shape };
      }
      // R-1 (2026-10-08): the kernel THROWS on an unprofitable profile instead
      // of returning null (`extrude: Solids are not Processed`, hit while
      // censusing the corpus). An uncaught throw here is not a verdict — it
      // aborts the whole conversion of the file with a bare OcctError, which
      // is neither a translation nor an honest gap. A predictor must be TOTAL:
      // every kernel entry point either yields a shape or a reason.
      let shape: unknown;
      try {
        shape = kernel.extrude(face.shape, n[0] * len * sign, n[1] * len * sign, n[2] * len * sign);
      } catch (e) {
        return { ok: false, reason: `kernel extrude threw: ${String(e).slice(0, 80)}` };
      }
      if (!shape) return { ok: false, reason: 'kernel extrude returned nothing' };
      return { ok: true, shape };
    }
    case 'PartDesign::Revolution':
    case 'PartDesign::Groove': {
      // v1 不重放旋转：角度/轴语义的转换期复刻风险高，先 bake（保守、显式）
      return { ok: false, reason: 'Revolution/Groove replay not supported in v1' };
    }
    default: {
      // 非累积体（图元/资产/ShapeBinder）：自身冻结 Shape 即单步形状
      const brpFile = shapeBrpFile(obj);
      if (!brpFile) return { ok: false, reason: `${obj.type}: no frozen Shape and not a profile feature` };
      const brp = memberText(archive, brpFile);
      if (!brp) return { ok: false, reason: `frozen member ${brpFile} missing` };
      let shape: unknown;
      try {
        shape = kernel.fromBREP(brp);
      } catch (e) {
        return { ok: false, reason: `fromBREP(${brpFile}) threw: ${String(e).slice(0, 80)}` };
      }
      if (!shape) return { ok: false, reason: `fromBREP(${brpFile}) returned nothing` };
      return { ok: true, shape };
    }
  }
}

function frozenFace(
  sketchName: string,
  doc: FcstdDocument,
  archive: FcstdArchive,
  kernel: EdgeRemapKernel,
): { ok: true; shape: unknown; sketch: FcstdObject } | { ok: false; reason: string } {
  const sketch = doc.objects.find((o) => o.name === sketchName);
  if (!sketch) return { ok: false, reason: `profile sketch ${sketchName} missing` };
  const brpFile = shapeBrpFile(sketch);
  if (!brpFile) return { ok: false, reason: `sketch ${sketchName} has no frozen Shape` };
  const brp = memberText(archive, brpFile);
  if (!brp) return { ok: false, reason: `frozen member ${brpFile} missing` };
  let shape: unknown;
  try {
    shape = kernel.fromBREP(brp);
  } catch (e) {
    return { ok: false, reason: `fromBREP(${brpFile}) threw: ${String(e).slice(0, 80)}` };
  }
  if (!shape) return { ok: false, reason: `fromBREP(${brpFile}) returned nothing` };
  return { ok: true, shape, sketch };
}

/** 草图平面法向（全局）：placement 旋转作用于局部 +Z。 */
function sketchNormal(sketch: FcstdObject): [number, number, number] {
  const plc = placementOf(sketch);
  const m = quatToMatrix(plc.q);
  // m 为行主序旋转矩阵（feature-translate 同款约定）：global = m · local
  return [m[2]!, m[5]!, m[8]!];
}

function propNum(obj: FcstdObject, name: string): number | undefined {
  // Value lives in the child element's `value` attribute (<Float value="5"/>);
  // valueText is routinely an EMPTY STRING (not nullish — `??` would keep it,
  // and Number('') === 0 would misreport every length as zero).
  const el = obj.properties.get(name)?.children[0];
  const v = el?.attributes['value'];
  if (v === undefined || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

function propBool(obj: FcstdObject, name: string): boolean {
  const el = obj.properties.get(name)?.children[0];
  const v = el?.attributes['value'] ?? el?.valueText;
  return v === 'true' || v === '1';
}

/**
 * 编排器：重放链构造 → 重放序号域指纹 → 与冻结累积体（fillet Base 的
 * `Shape.brp`，EdgeN 的锚定域）指纹匹配 → EdgeN→重放序号映射。
 * 任何一步不唯一 ⇒ { ok:false, reason }（调用方对该 fillet/chamfer 判 bake）。
 */
export async function computeEdgeOrdinalRemap(deps: {
  kernel: EdgeRemapKernel;
  doc: FcstdDocument;
  archive: FcstdArchive;
  /** Body 的 Group/Model 特征序（codegen `bodyFeatureNames` 同源）；散件（无 Body）传 [baseFeatureName] */
  chainFeatureNames: readonly string[];
  /** fillet/chamfer 的 BaseFeature 名（EdgeN 的锚定特征） */
  baseFeatureName: string;
  /** 该 Base 的冻结累积 Shape 成员（Shape.brp）；缺 ⇒ 失败 */
  baseBrpFile?: string;
  /** G3-2d: loose (Body-less) Part-workbench boolean tree root — expand via
   *  buildLooseReplayOps instead of the PartDesign chain order. */
  looseTreeRoot?: string;
  /** 需要判定的冻结 EdgeN 序号（1 起，fillet/chamfer 的 Base.subs 引用集）；
   *  缺省 = 全部边（过度保守，见 matchEdgeOrdinals 的 R-C 注）。 */
  only?: readonly number[];
  /** N-4.4: 草图名 → 该草图转换期解算 contour 的边数（仅运行期以 contour
   *  形态发射的草图——parametric `cad.sketch` 或 L0 fallback `cad.profile`）。
   *  profile 特征重放前核对冻结草图 Shape 的边数；不符 ⇒ 域漂移 ⇒ bake。
   *  不在表内的草图（L1/L2，运行期整体 bake 成资产）不触发本核对。 */
  profileContourEdgeCounts?: ReadonlyMap<string, number>;
}): Promise<EdgeOrdinalRemap> {
  const { kernel, doc, archive, chainFeatureNames, baseFeatureName, baseBrpFile, looseTreeRoot, only, profileContourEdgeCounts } = deps;
  if (!baseBrpFile) return { ok: false, reason: `base ${baseFeatureName} has no frozen cumulative Shape` };
  const brp = memberText(archive, baseBrpFile);
  if (!brp) return { ok: false, reason: `frozen member ${baseBrpFile} missing` };
  let frozenShape: unknown;
  try {
    frozenShape = kernel.fromBREP(brp);
  } catch (e) {
    return { ok: false, reason: `fromBREP(${baseBrpFile}) threw: ${String(e).slice(0, 80)}` };
  }
  if (!frozenShape) return { ok: false, reason: `fromBREP(${baseBrpFile}) returned nothing` };

  const replay = looseTreeRoot
    ? buildLooseReplayOps(doc, archive, kernel, looseTreeRoot, profileContourEdgeCounts)
    : buildReplayOps(doc, archive, kernel, chainFeatureNames, baseFeatureName, profileContourEdgeCounts);
  if (!replay.ok) {
    // G3-5 identity fallback — **REFUTED (R-1, 2026-10-08)**. Was: a replay
    // that CANNOT RUN (Revolution/Groove unsupported, Pad without Profile
    // link…) is an infrastructure failure of the predictor — no evidence the
    // ordinals are wrong — so emit the frozen ordinals verbatim (empty map),
    // which kept T8_antibacklash_nut / DIN463_M4TabWasher RUN-OK.
    //
    // Refutation: the 2026-10-08 full-corpus terminal census
    // (fcstd-port `out/rc1-identity-cost.json`, 433 fillet/chamfer-carrying
    // products) shows the fallback is a coin flip, not a safe default —
    // **114 products RUN-FAIL** on a feature whose verdict was `ok-identity`
    // vs **35 that RUN-OK** (and 258 vs 42 at feature level). The reason-level
    // cross (`rc1-cross-identity-reason.py`) found NO gate that separates
    // them: every major failure mode (Revolution/Groove 301, Midplane 187,
    // no-Profile-link 168, replay-fuse-failed 100) is MIXED. So the ordinal
    // domain is not decidable whenever the replay cannot run, and emitting
    // verbatim violates the iron rule (a RUN-FAIL is a convert-time bug).
    // Per AGENTS.md the only legal verdicts are "prove it" or "bake" — a
    // gamble is neither. Cost of honesty is documented, not hidden: up to
    // 35 products drop RUN-OK → explicit gap; up to 114 RUN-FAIL → gap.
    return replay;
  }

  // G3-2f: unified executor (base/add/cut/fillet). Same refutation as above:
  // a replay that cannot EXECUTE (OCCT boolean reject, fingerprint multi-hit
  // on symmetric geometry) has no ordinal evidence either, so it bakes too —
  // the old Body-chain carve-out that fell back to the G3-1 identity emission
  // is gone with the fallback itself. The loose-tree verdict keeps its own
  // reason prefix (G3-2f retest: SD_card Edge42 — a loose tree that fails
  // mid-replay had a run-fail G3-1 state as well).
  const exec = replayChain(replay.ops, kernel);
  if (!exec.ok) {
    return {
      ok: false,
      reason: looseTreeRoot
        ? `loose-tree replay failed: ${exec.reason}`
        : `chain replay failed: ${exec.reason}`,
    };
  }
  const chain = exec.chain;

  const frozenPrints = kernel.getSubShapes(frozenShape, 'edge').map((h) => edgeFingerprint(kernel, h));
  const replayPrints = kernel.getSubShapes(chain, 'edge').map((h) => edgeFingerprint(kernel, h));
  // N-4.3 domain-coverage guard (2026-10-15, 2-5inch-Disk-Drive-7mm-SATA):
  // a Body-less PartDesign feature is emitted by codegen as a SINGLE-STEP
  // variable (no Body ⇒ no chain head to retarget edgeRef at), so the frozen
  // base Shape must BE that single step. Old corpus files accumulate a whole
  // implicit document-order chain into one feature's frozen Shape (110 edges
  // measured) while the replay can only rebuild the feature's own prism (36
  // edges) — every referenced frozen edge then finds a "unique" twin inside
  // that subset by coincidence, the remap looks sound, and the runtime
  // edgeRef fails on adjacent-face role lineage (RUN-FAIL = convert-time bug
  // per the iron rule). Guard: in this configuration the replay must EXPLAIN
  // the whole frozen edge population; uncovered frozen edges ⇒ honest bake.
  // Scoped to Body-less PartDesign bases on purpose: Body chains and
  // Part-workbench boolean trees replay their full construction history, and
  // the G3-2b doctrine tolerates unrefereed-edge loss there (R-C).
  if (looseTreeRoot) {
    const rootObj = doc.objects.find((o) => o.name === looseTreeRoot);
    if (rootObj && rootObj.type.startsWith('PartDesign::')) {
      const uncovered = frozenPrints.filter((fp) => !replayPrints.some((rp) => sameFp(rp, fp)));
      if (uncovered.length > 0) {
        return {
          ok: false,
          reason: `Body-less PartDesign base: frozen shape carries ${uncovered.length} edge(s) the single-step replay cannot produce (implicit cumulative chain)`,
        };
      }
    }
  }
  return matchEdgeOrdinals(frozenPrints, replayPrints, only);
}
