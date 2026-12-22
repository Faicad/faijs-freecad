/**
 * R-4 (2026-10-09) / 2D 契约（2026-12-22 plan §2.1）: 产物可行性静态判定。
 *
 * 背景：2026-10-08 全量终版 3202 里 RUN-FAIL 43 条（R-1 + R-3 收口后的残余）中
 * 有 27 条属于同一类——**转换期明明握有全部事实，却放行了一个不存在的产物**：
 *
 *   1. `No statements to export`（8 条，全是 `Robots/…/quad_robot_*`）：
 *      codegen 一条 CadCall 都没产出，`main.fai.js` 只剩注释；
 *      `auditMapping` 看不见它，因为每个对象都被重分类成 preserved-only /
 *      skipped-empty / python-baked，`gaps` 为空 ⇒ `ok=true` 发货。
 *   2. `All N live terminal(s) are 2D (no solid)`（19 条）：源档本身就没有实体
 *      （People symbols 是二维平面符号；Arduino / Pump / AmboVent 的冻结形状
 *      全是面），导出器必然报「没有可导出的 3D 零件」。
 *
 * 两条都是**纯静态**可判的，不需要内核、不需要试运行：
 *   - 零语句 = `calls.length === 0`；
 *   - 维度 = 成形 op / 二维 op / 冻结 `.brp` 的拓扑 token 计数。`.brp` 是
 *     **CASCADE Topology V1 文本格式**，`TShapes` 段里每条记录的类型 token
 *     独占一行（`Ve`/`Ed`/`Wi`/`Fa`/`Sh`/`So`/`CS`/`Co`），数这些行即可判定
 *     实体/面/壳/线框/边/顶点数——比拉内核便宜几个数量级。
 *
 * 2026-12-22（plan §2.1）：不再把「没有 solid」当作拒绝理由。产物按显式
 * `ModelKind` 分类放行：
 *   - `solid`      有成形 op / 未知 op / 冻结 .brp 含 So；
 *   - `surface`    无 solid，但冻结 .brp 含面/壳/线框（Fa/Sh/Wi）；
 *   - `sketch2d`   纯二维 op（`cad.createSketch` / `cad.profile` /
 *                  `cad.sketchOnPlane` / `cad.faceFromWire`）；
 *   - `annotation` 仅参考线/轴/点（冻结 .brp 只有边/顶点、`cad.helix`）或
 *                  源档只含 metadata/标注对象（测量、组、图片平面…）；
 *   - `empty`      空文档（0 对象）或源档只有真空草图（skipped-empty）。
 *
 * 保守原则（防止把 RUN-OK 打成 gap，回归比漏判更贵）：
 *   - 未识别的 op ⇒ 按「能成形」处理，不判死；
 *   - `.brp` 不是 CASCADE 文本格式 / 成员缺失 / asset 名读不出 ⇒ 按「能成形」处理；
 *   - 判不了 ⇒ 显式 gap（`no-geometry`），不猜。
 *
 * 两条失败理由**只在没有其他 gap 时**才发射（调用方负责，见 `convert.ts`）：
 * 已经有了别的 gap ⇒ 产物本来就不发货，再挂一条理由纯属噪声，还会打破
 * 「gap 理由白名单」类契约（`compound-members-e2e.test.ts` 的 FCBL_curtain
 * 就是这么被误伤的：它早已有 `extrusion-missing-base`）。
 */
import type { CadCall } from './feature-translate.js';

/** 产物类别：决定 truth/parity 走哪条通道（plan §2.6）。 */
export type ModelKind = 'solid' | 'surface' | 'sketch2d' | 'annotation' | 'empty';

/** 能产生实体的 op（保守清单：只要出现任一条，就认为产物可能有实体）。 */
const SOLID_OPS: ReadonlySet<string> = new Set([
  'cad.extrude', 'cad.revolve', 'cad.loft', 'cad.sweep',
  'cad.union', 'cad.subtract', 'cad.intersect',
  'cad.box', 'cad.cylinder', 'cad.sphere',
]);

/** 已知「不改变维度」的 op（透传输入维度；不构成实体证据，但也不是未知 op）。 */
const DIM_NEUTRAL_OPS: ReadonlySet<string> = new Set([
  'cad.place', 'cad.mirror', 'cad.compound', 'cad.fillet', 'cad.chamfer',
]);

/** 已知「二维」的 op（plan §2.1：放行，kind='sketch2d'）。 */
const SKETCH2D_OPS: ReadonlySet<string> = new Set([
  'cad.profile', 'cad.createSketch', 'cad.sketchOnPlane', 'cad.faceFromWire',
]);

/** 参考曲线/辅助几何：不构成实体，也不是闭合轮廓（kind='annotation'）。 */
const ANNOTATION_OPS: ReadonlySet<string> = new Set([
  'cad.helix',
]);

/** 冻结加载 op：维度由 `.brp` 拓扑决定。 */
const IMPORT_OP = 'cad.import_brep';

export type ProductViability =
  | { ok: true; kind: ModelKind }
  | { ok: false; reason: 'no-statements' | 'no-geometry' };

/** CASCADE Topology V1 文本里的拓扑 token 计数。 */
export interface BrepTopology {
  solids: number;
  shells: number;
  faces: number;
  wires: number;
  edges: number;
  vertices: number;
}

/** 源档侧的静态事实（决定零语句文档是 empty / annotation 还是真缺口）。 */
export interface ViabilitySource {
  /** 源档本身是否就没有可建模对象（全部 `skipped-empty`）：真空产物是源档的忠实镜像 ⇒ `empty`。 */
  vacuous?: boolean;
  /** 源文档对象总数；0 ⇒ 空文档 ⇒ `empty`（不报 no-statements）。 */
  objectCount?: number;
  /** 源文档只含 metadata/标注/参考对象（无任何建模对象）⇒ `annotation`。 */
  annotationOnly?: boolean;
}

/**
 * 数一份 CASCADE Topology 文本里的拓扑记录数。
 *
 * @returns 拓扑计数；`undefined` 表示**无法判定**（不是 CASCADE 格式），调用方
 *          必须按「可能有实体」的保守方向处理。
 */
export function countBrepTopology(text: string | undefined): BrepTopology | undefined {
  if (text === undefined) return undefined;
  // `DBRep_DrawableShape` 前缀 + 空行是 FreeCAD 部分导出的前缀，格式本体一致。
  if (!text.includes('CASCADE Topology V1')) return undefined;
  const topo: BrepTopology = { solids: 0, shells: 0, faces: 0, wires: 0, edges: 0, vertices: 0 };
  for (const line of text.split('\n')) {
    switch (line.trim()) {
      case 'So': topo.solids++; break;
      case 'Sh': topo.shells++; break;
      case 'Fa': topo.faces++; break;
      case 'Wi': topo.wires++; break;
      case 'Ed': topo.edges++; break;
      case 'Ve': topo.vertices++; break;
      default: break;
    }
  }
  return topo;
}

/**
 * 数一份 CASCADE Topology 文本里的 `So`（Solid）记录数。
 *
 * @returns 实体数；`undefined` 表示**无法判定**（不是 CASCADE 格式），调用方
 *          必须按「可能有实体」的保守方向处理。
 */
export function countSolidsInBrep(text: string | undefined): number | undefined {
  return countBrepTopology(text)?.solids;
}

/** 维度优先级：solid > surface > sketch2d > annotation > empty。 */
const KIND_RANK: Record<ModelKind, number> = {
  empty: 0, annotation: 1, sketch2d: 2, surface: 3, solid: 4,
};

/**
 * 判定「这份产物是否可能存在」，并给出产物类别。
 *
 * @param calls codegen 产出的全部 CadCall（多文件模式下也是全集）。
 * @param brepText 按 asset 名（不含 `.brp`）取冻结形状文本；缺失返回 undefined。
 * @param source 源档侧静态事实；省略等价于 `{}`（历史调用 `boolean` 视作 `{ vacuous }`）。
 * @returns `{ ok: true, kind }` 放行并分类，或显式失败理由。
 */
export function checkProductViability(
  calls: readonly CadCall[],
  brepText: (asset: string) => string | undefined,
  source: boolean | ViabilitySource = {},
): ProductViability {
  const src: ViabilitySource = typeof source === 'boolean' ? { vacuous: source } : source;

  if (calls.length === 0) {
    if (src.objectCount === 0) return { ok: true, kind: 'empty' };
    if (src.vacuous) return { ok: true, kind: 'empty' };
    if (src.annotationOnly) return { ok: true, kind: 'annotation' };
    return { ok: false, reason: 'no-statements' };
  }

  let kind: ModelKind | undefined;
  const see = (k: ModelKind): void => {
    if (kind === undefined || KIND_RANK[k] > KIND_RANK[kind]) kind = k;
  };

  for (const c of calls) {
    if (SOLID_OPS.has(c.op)) return { ok: true, kind: 'solid' };
    if (SKETCH2D_OPS.has(c.op)) { see('sketch2d'); continue; }
    if (ANNOTATION_OPS.has(c.op)) { see('annotation'); continue; }
    if (DIM_NEUTRAL_OPS.has(c.op)) continue;
    if (c.op === IMPORT_OP) continue;
    // 未知 op 也可能是成形的（比如以后新增的 op）——保守放行，绝不因为不认识
    // 就把一个真产品打成 gap。
    return { ok: true, kind: 'solid' };
  }

  for (const c of calls) {
    if (c.op !== IMPORT_OP) continue;
    const asset = typeof c.params['asset'] === 'string' ? c.params['asset'] : undefined;
    if (asset === undefined) return { ok: true, kind: 'solid' }; // 读不出资产名 ⇒ 不判死
    const topo = countBrepTopology(brepText(asset));
    if (topo === undefined) return { ok: true, kind: 'solid' }; // 非 CASCADE / 缺失 ⇒ 保守放行
    if (topo.solids > 0) return { ok: true, kind: 'solid' };
    if (topo.faces > 0 || topo.shells > 0 || topo.wires > 0) see('surface');
    else if (topo.edges > 0 || topo.vertices > 0) see('annotation');
    // 空拓扑（只有 Co 记录）不贡献任何几何。
  }

  if (kind !== undefined) return { ok: true, kind };
  // 只剩维度中性 op 且没有任何几何来源：判不了 ⇒ 显式 gap，不猜。
  return { ok: false, reason: 'no-geometry' };
}