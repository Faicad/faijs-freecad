/**
 * 语料根解析（corpus root）。
 *
 * 本仓的**基准语料是仓内 `fixtures/`**（用户裁决：进度参考只看 fixtures，不再
 * 引用仓外转换工程目录）。批量转换/判定入口直接指向 `fixtures/bench`
 * （`scripts/bench-sweep.ts`），不经过本模块。
 *
 * 本模块服务的是仍按「库内相对路径」取样的 e2e/探针（`c3-sketch-frame-e2e`
 * 等）：它们的样本**自包含入仓**在 `fixtures/library/`（用户裁决 2026-12-23：
 * 本项目所有 fcstd 文件都自包含），默认直接解析到仓内目录；
 * 环境变量 `FAIJS_FCSTD_CORPUS` 可覆盖为任意外部语料根（兼容别名
 * `FAIJS_CORPUS`）。缺失时这些 e2e 静默 skip（不是 fail）。
 */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

/** 语料根目录。设置 `FAIJS_FCSTD_CORPUS` 以指向本机语料。 */
export function corpusRoot(): string {
  return (
    process.env.FAIJS_FCSTD_CORPUS ||
    process.env.FAIJS_CORPUS ||
    join(here, '..', 'fixtures', 'library')
  );
}

/** 语料内某个相对路径的绝对路径。 */
export function corpusPath(rel: string): string {
  return join(corpusRoot(), rel);
}
