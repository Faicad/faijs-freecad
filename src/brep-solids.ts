/**
 * D/§7 — 多 solid 冻结资产的 per-solid 拆分（转换器侧过渡，2026-12-20）。
 *
 * 事实：faijs@0.50.2 的 `cad.import_brep` 走
 * `loadBrep(kernel, buffer, { allowNonSolid: true })`，对 multi-solid BREP
 * **静默只取 solids[0]**（本地 core 0.51.1 已修，npm 0.51.0 未发布）。含
 * 多 solid `.brp` 的文档因此丢 solid（分层样本实测：Simple door 4→1、
 * Raspberry Pi 4B 89→1），parity MISMATCH。core 修复发布前，转换器在发射
 * 前把每个 solid 拆成独立 `assets/<key>@s<i>.brp`，聚合成一条
 * `cad.compound`，保持原 out 变量与下游引用不变。
 *
 * 本模块只做「拆」这一件事：不判断要不要拆（由调用方按 emitted import_brep
 * 决定），也不写容器、不登记（convert.ts / l3-prime.ts 各自负责）。
 */
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';

/**
 * 拆分所需的最小内核面（occt-wasm L1）。句柄在 wasm 边界是不透明编号，这里按
 * number 声明，避免与具体引擎的 `ShapeHandle` 别名耦合。
 */
export interface SolidSplitKernel {
  fromBREP(data: string): number;
  getSubShapes(shape: number, type: 'solid'): number[];
  toBREP(shape: number): string;
  release(shape: number): void;
}

/** 资产名归一：去掉目录与 `.brp` 后缀（与 `shapeAssetCall` 的 key 口径一致）。 */
export function brepAssetKey(assetFile: string): string {
  return assetFile.replace(/^.*[/\\]/, '').replace(/\.brp$/i, '');
}

/**
 * 把一份 BREP 文本拆成逐个 solid 的 BREP 文本。
 *
 * @returns 每个 solid 一份 CASCADE Topology V1 文本；**任何一步失败返回空数组**
 *   （调用方据此回退到不拆分的整块 import —— 宁可不改善，也不能丢几何）。
 */
export function splitBrepIntoSolids(kernel: SolidSplitKernel, brepText: string): string[] {
  let shape: number;
  try {
    shape = kernel.fromBREP(brepText);
  } catch {
    return [];
  }
  let solids: number[];
  try {
    solids = kernel.getSubShapes(shape, 'solid');
  } catch {
    try { kernel.release(shape); } catch { /* 句柄可能已失效 */ }
    return [];
  }
  const texts: string[] = [];
  try {
    for (const s of solids) texts.push(kernel.toBREP(s));
  } catch {
    return []; // 序列化失败：整份放弃，避免丢 solid
  } finally {
    for (const s of solids) {
      try { kernel.release(s); } catch { /* 释放失败不影响结果 */ }
    }
    try { kernel.release(shape); } catch { /* 同上 */ }
  }
  return texts;
}

/**
 * 批量拆分：只对 `keys` 里**真实存在于 archive 且含 >1 solid** 的资产产出条目。
 *
 * 内核按需初始化（没有任何候选资产时不付初始化成本）；单个资产失败静默跳过
 * （返回值不含它，调用方按未拆分处理）。查找口径 `key → members[`${key}.brp`]`
 * 与 `shapeAssetCall` / convert 的登记一致。
 *
 * @param keys 待查 asset key（已去目录、去后缀）
 * @param lookup 从 FCStd archive 取原始 `.brp` 字节
 */
export async function collectMultiSolidSplits(
  keys: Iterable<string>,
  lookup: (key: string) => Uint8Array | undefined,
  initKernel: () => Promise<SolidSplitKernel> = async () => initOcctWasm() as never as SolidSplitKernel,
): Promise<Map<string, string[]>> {
  const wanted = [...new Set(keys)].filter((k) => k.length > 0);
  const out = new Map<string, string[]>();
  if (wanted.length === 0) return out;
  // 先过滤出「 archive 里确有该成员」的候选，避免无谓的内核初始化。
  const present = wanted.filter((k) => lookup(k) !== undefined);
  if (present.length === 0) return out;
  const kernel = await initKernel();
  const decoder = new TextDecoder('latin1');
  for (const key of present) {
    const bytes = lookup(key);
    if (!bytes) continue;
    const solids = splitBrepIntoSolids(kernel, decoder.decode(bytes));
    if (solids.length > 1) out.set(key, solids);
  }
  return out;
}
