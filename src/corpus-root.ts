/**
 * 语料根解析（corpus root）。
 *
 * 本仓的**基准语料是仓内 `fixtures/`**（用户裁决：进度参考只看 fixtures，不再
 * 引用仓外转换工程目录）。批量转换/判定入口因此直接指向 `fixtures/bench`
 * （`scripts/bench-sweep.ts`），不经过本模块。
 *
 * 本模块服务的是仍按「库内相对路径」取样的 e2e/探针（`c3-sketch-frame-e2e`
 * 等）：它们需要 FreeCAD 库语料，而那是**仓外资产**，路径随机器而异——早期把
 * `D:\Faicad\FreeCAD-library` 或「仓库同级 `../../FreeCAD-library`」写死，换
 * 一台机器就静默 skip（不是 fail），覆盖率悄悄归零。
 *
 * 约定（2026-12-17 起）：
 * - 环境变量 `FAIJS_FCSTD_CORPUS` 优先；未设置时回退到仓库同级的
 *   `../../FreeCAD-library`（保持旧行为的相对推导）。
 * - 兼容别名 `FAIJS_CORPUS`（个别旧测试用过），新代码用前者。
 */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

/** 语料根目录。设置 `FAIJS_FCSTD_CORPUS` 以指向本机语料。 */
export function corpusRoot(): string {
  return (
    process.env.FAIJS_FCSTD_CORPUS ||
    process.env.FAIJS_CORPUS ||
    join(here, '..', '..', 'FreeCAD-library')
  );
}

/** 语料内某个相对路径的绝对路径。 */
export function corpusPath(rel: string): string {
  return join(corpusRoot(), rel);
}
