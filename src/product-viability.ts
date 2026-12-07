/**
 * R-4 (2026-10-09): 转换期的两个「产物根本不可能存在」静态门禁。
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
 *   - 无实体 = 既没有成形 op，且所有 `cad.import_brep` 引用的冻结 `.brp` 里
 *     `So`（Solid）记录数为 0。`.brp` 是 **CASCADE Topology V1 文本格式**，
 *     `TShapes` 段里每条记录的类型 token 独占一行（`Ve`/`Ed`/`Wi`/`Fa`/`Sh`/
 *     `So`/`CS`/`Co`），所以数 `So` 行即可得到实体数——比拉内核便宜几个数量级。
 *
 * 保守原则（防止把 RUN-OK 打成 gap，回归比漏判更贵）：
 *   - 未识别的 op ⇒ 按「能成形」处理，不判死；
 *   - `.brp` 不是 CASCADE 文本格式 / 成员缺失 ⇒ 按「能成形」处理，不判死。
 *
 * 两条**只在没有其他 gap 时**才发射（调用方负责，见 `convert.ts`）：
 * 已经有了别的 gap ⇒ 产物本来就不发货，再挂一条理由纯属噪声，还会打破
 * 「gap 理由白名单」类契约（`compound-members-e2e.test.ts` 的 FCBL_curtain
 * 就是这么被误伤的：它早已有 `extrusion-missing-base`）。
 */
import type { CadCall } from './feature-translate.js';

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

/** 已知「二维/一维」的 op（明确不构成实体证据）。 */
const PLANAR_OPS: ReadonlySet<string> = new Set([
  'cad.profile', 'cad.createSketch', 'cad.helix', 'cad.import_brep',
]);

export type ProductViability =
  | { ok: true }
  | { ok: false; reason: 'no-statements' | 'no-solid-geometry' };

/**
 * 数一份 CASCADE Topology 文本里的 `So`（Solid）记录数。
 *
 * @returns 实体数；`undefined` 表示**无法判定**（不是 CASCADE 格式），调用方
 *          必须按「可能有实体」的保守方向处理。
 */
export function countSolidsInBrep(text: string | undefined): number | undefined {
  if (text === undefined) return undefined;
  // `DBRep_DrawableShape` 前缀 + 空行是 FreeCAD 部分导出的前缀，格式本体一致。
  if (!text.includes('CASCADE Topology V1')) return undefined;
  let n = 0;
  for (const line of text.split('\n')) {
    if (line.trim() === 'So') n++;
  }
  return n;
}

/**
 * 判定「这份产物是否可能存在」。
 *
 * @param calls codegen 产出的全部 CadCall（多文件模式下也是全集）。
 * @param brepText 按 asset 名（不含 `.brp`）取冻结形状文本；缺失返回 undefined。
 * @param vacuousSource 源档本身是否就没有可建模对象（全部 `skipped-empty`）。
 *   此时空产物是**源档的忠实镜像**而不是漏判——K 组契约（真空草图是 skip 不是
 *   gap）要求这种情况 `ok=true` 发货，不得判死。
 */
export function checkProductViability(
  calls: readonly CadCall[],
  brepText: (asset: string) => string | undefined,
  vacuousSource = false,
): ProductViability {
  if (calls.length === 0) {
    return vacuousSource ? { ok: true } : { ok: false, reason: 'no-statements' };
  }

  for (const c of calls) {
    if (SOLID_OPS.has(c.op)) return { ok: true };
    // 未知 op 也可能是成形的（比如以后新增的 op）——保守放行，绝不因为不认识
    // 就把一个真产品打成 gap。
    if (!DIM_NEUTRAL_OPS.has(c.op) && !PLANAR_OPS.has(c.op)) return { ok: true };
  }

  // 走到这里：既没有成形 op，也没有未知 op ⇒ 唯一可能的实体来源是冻结形状。
  for (const c of calls) {
    if (c.op !== 'cad.import_brep') continue;
    const asset = typeof c.params['asset'] === 'string' ? c.params['asset'] : undefined;
    if (asset === undefined) return { ok: true }; // 读不出资产名 ⇒ 不判死
    const n = countSolidsInBrep(brepText(asset));
    if (n === undefined || n > 0) return { ok: true };
  }

  return { ok: false, reason: 'no-solid-geometry' };
}
