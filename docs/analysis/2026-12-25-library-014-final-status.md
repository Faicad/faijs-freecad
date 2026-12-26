# library 014 终态：转换完成 + 判定与容器根口径归因（2026-12-25）

> **更正（2026-12-25 晚些）**：本文 §2「候选只重建 Compound004005/006，不含 Group
> 等容器根几何」已被随后生成的 `_p014asm`/`_lib-014-final` 模型推翻——候选 assembly
> 已含全部 6 个 DocumentObjectGroup/Compound roots，逐 root 体积和与 truth 内存一致；
> truth BREP vs 候选 assembly BREP 判 **MATCH**（worst 6.78e-8、solids 109=109）。
> residual 是候选 STEP 导出丢 6 solid。详见
> `docs/analysis/2026-12-25-w2-w5-container-and-export.md`。


样本：`fixtures/library/014.FCStd`（96 个顶层形状对象；转换期望终端
`Compound004005`/`Compound004006`）。真值 `out/library-truth/steps/0013-e991b505.step`
（及本次生成的 BREP 聚合 `out/_lib-014-final/014.truth.brp`）。

## 1. 转换与判定

`scripts/rebased-convert-one.ts`：converted=true / ran=true（execute 111.5 s +
measureTerminals 262 s + export 8.7 s），候选 `out/_lib-014-final/014.step`。
`scripts/parity-judge-fc.py`（STEP 真值）：

| verdict | worst | solids t/c | d_vol | d_area | bbox/center |
|---|---|---|---|---|---|
| MISMATCH | 1.1436e-3 | 103/103 | 1.14e-3 | 2.01e-4 | ~1e-13 一致 |

worst 仅超 NEAR 门（1e-3）14%，实体数相等、外廓与质心逐位一致；counts_equal=false
（faces 3700 vs 4046、edges 10042 vs 10813）。几何主体近精确。

## 2. 真值侧口径差（容器根）

truth worker（`fcstd-truth-worker.py`，内存聚合）的 root 名册含
**`App::DocumentObjectGroup`**：`Group`（volume 98,066.51，占 69%）、`Group001`
（15.70）、`Group002`（0 solids 线框）、`Group005`（57.05），加两个 Compound
（29,199.62 / 14,870.01），合计 142,208.88 / 109 solids；而 `exportStep` 写出的
STEP 回读是 142,458.64 / 103 solids——两条真值通道本身不自洽（容器组聚合 vs 导出）。
候选只重建转换期望的 `Compound004005`/`Compound004006`，不含 Group 等容器根几何。

结论：014 的残余与 DFN-8 同族——**truth 名册把 `App::DocumentObjectGroup` 容器
计为根**的容器根建模缺口（不在批准清单），不是转换器回归；体积级残差
（1.14e-3）落在两口径差（142,208.88 ↔ 142,458.64，rel 1.75e-3）之内，亦非几何错误。

## 3. 归档

`scripts/_archive-one.ts` 生成五件套入 `fixtures/library/MISMATCH/014/`
（manifest.json / mapping.json / product.fai.zip / model/main.fai.js /
assets ×50），维持 MISMATCH 桶不变。
