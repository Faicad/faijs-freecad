# P2 源 dressup 扩批与回退 reason 归类（faijs 0.57.1）

- 日期：2026-12-31
- 仓库：`C:\my\faijs-freecad`（faijs 0.57.1；W0 代码基线来自 0.57.1 native rehearsal 切换后的工作区）
- 输入清单：`out/dressup-batch-list.txt`（202 件：`fixtures/` 下 `library2/`、`qq/`、`library/`、`gears/` 等源 dressup 样本）
- 数据产物：`out/dressup-batch-w1.jsonl`、`out/dressup-batch-w1-summary.json`、`out/w1-table.md`、`out/dressup-reasons-057.jsonl`、`out/dressup-reasons-057-summary.json`、`out/w2-reason-stats.json`

## W1：202 件源 dressup 扩批结果

全量 202 件均完成转换与脚本指标统计（`ok=true` 202/202）；合并脚本 `out/merge-w1.mjs` 校验总行数 202，rel 集合与 `out/dressup-batch-list.txt` 完全一致（无 missing/extra）。

| 指标 | 数值 |
|---|---:|
| 产品数 | 202 |
| ok=true | 202 |
| imports 合计（prev → 本次） | 2306 → 2307 |
| zeroImport / withImport | 3 / 199 |
| changedVsPrev / increasedVsPrev / decreasedVsPrev | 1 / 1 / 0 |
| edgeChains / productsWithEdgeChains | 239 / 33 |
| selectorSelections | 0 |
| geomEdgeCalls（`occt.edgeN/faceN/vertexN`） | 86 |
| legacyCadGeomCalls（`cad.edgeN/...`） | 0 |
| nthMissingKernel | 0 |
| fillet / chamfer / productsWithFilletOrChamfer | 26 / 11 / 30 |
| productsWithGaps | 0 |
| 账本 L3′ / trans / preserved 合计 | 3175 / 7888 / 5715 |
| elapsed 合计 | 9,089,131 ms（约 2.53 h，含重样本与并行池等待） |

- **生成代码拓扑选择器口径**：本批 202 件产物中 `cad.edgeN/faceN/vertexN` 旧调用 0 条、缺失 `{kernel:'occt'}` 的 nth 0 条；`edgeChains=239` 全部是 `cad.edges/faces/vertices(...).nth(i,{kernel:'occt'})` 链，`selectorSelections=0`（没有显式 `cad.edges(base, selector, {kernel:'occt'})` 查询）。`geomEdgeCalls=86` 为 §7.1.2 允许的几何 Shape 形参例外（`occt.edgeN/faceN/vertexN`）。
- **anchored vs retargetable**：W1 批处理工具只采集脚本级指标（`edgeChains` 总数与 `selectorSelections`），未导出逐链的 `retargetable` 诊断字段，因此无法从本批数据给出可靠占比（按方案“能取则取”如实注明；后续 W3/W4 引入逐链诊断后再统计）。本批没有因为选择链生成变化导致 import 下降。
- **唯一硬护栏异常（`out/dressup-batch-w1-summary.json` 的 `badRows`）**：`qq/混合吊坠.FCStd` 为 prevImport=2 → imports=3。已调查：
  - W0 基线文件 `out/dressup-head-baseline-057.json` 该项记录为 2；
  - 同一 HEAD 逻辑 / W1 代码下共 4 次复跑（W1 并行池、两次单件、把 `src/to-fcstd/convert.ts` stash 回 HEAD 后单件）均稳定输出 imports=3；fixture 文件自 2026-12-22 未变（最后提交 `d52958ac`，2026-12-21）；
  - 2026-12-31 fresh census 503 件同代码下该项同样为 imports=3（`out/verify-census-w1.mjs` diffCount=0）；结论：原 W0 基线 JSON 该项是不可复现的基线制品异常（HEAD 实际为 3），不是 W1 回归。
- 202 行逐件表（样本、prevImport→imports、Δ、edgeChains、fillet/chamfer、L3′/trans/preserved、ok）：

| # | 样本 | prevImport → imports | Δ | edgeChains | fillet | chamfer | L3′ | trans | preserved | ok |
|---:|---|---|---:|---:|---:|---:|---:|---:|---:|---|
| 1 | gears/bevel_gear_example.fcstd | 4 → 4 | 0 | 0 | 0 | 0 | 4 | 7 | 0 | ✓ |
| 2 | gears/bevelgear.FCStd | 4 → 4 | 0 | 0 | 0 | 0 | 4 | 7 | 0 | ✓ |
| 3 | gears/timing_gear_example.FCStd | 1 → 1 | 0 | 1 | 1 | 0 | 2 | 11 | 8 | ✓ |
| 4 | library/005.FCStd | 9 → 9 | 0 | 0 | 0 | 0 | 9 | 19 | 0 | ✓ |
| 5 | library/006.FCStd | 4 → 4 | 0 | 0 | 0 | 0 | 4 | 13 | 0 | ✓ |
| 6 | library/007.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 1 | 8 | 8 | ✓ |
| 7 | library/011.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 1 | 13 | 0 | ✓ |
| 8 | library/013.FCStd | 4 → 4 | 0 | 0 | 0 | 0 | 4 | 18 | 0 | ✓ |
| 9 | library/014.FCStd | 88 → 88 | 0 | 0 | 0 | 0 | 88 | 158 | 0 | ✓ |
| 10 | library/015.FCStd | 12 → 12 | 0 | 0 | 0 | 0 | 12 | 88 | 0 | ✓ |
| 11 | library/018.FCStd | 13 → 13 | 0 | 0 | 0 | 0 | 13 | 47 | 0 | ✓ |
| 12 | library/019.FCStd | 30 → 30 | 0 | 0 | 0 | 0 | 30 | 82 | 0 | ✓ |
| 13 | library/020.FCStd | 38 → 38 | 0 | 4 | 1 | 0 | 38 | 101 | 0 | ✓ |
| 14 | library/030.FCStd | 18 → 18 | 0 | 0 | 0 | 0 | 18 | 27 | 0 | ✓ |
| 15 | library/031.FCStd | 14 → 14 | 0 | 0 | 0 | 0 | 14 | 107 | 1 | ✓ |
| 16 | library/032.FCStd | 7 → 7 | 0 | 8 | 0 | 1 | 7 | 56 | 80 | ✓ |
| 17 | library/033.FCStd | 17 → 17 | 0 | 9 | 2 | 0 | 17 | 94 | 0 | ✓ |
| 18 | library/034.FCStd | 12 → 12 | 0 | 0 | 0 | 0 | 12 | 27 | 0 | ✓ |
| 19 | library/036.FCStd | 27 → 27 | 0 | 0 | 0 | 0 | 38 | 188 | 240 | ✓ |
| 20 | library/037.FCStd | 7 → 7 | 0 | 15 | 1 | 2 | 7 | 54 | 112 | ✓ |
| 21 | library/038.FCStd | 7 → 7 | 0 | 0 | 0 | 0 | 7 | 48 | 0 | ✓ |
| 22 | library/041.FCStd | 30 → 30 | 0 | 0 | 0 | 0 | 30 | 39 | 0 | ✓ |
| 23 | library/047.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 1 | 23 | 0 | ✓ |
| 24 | library/052.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 1 | 15 | 8 | ✓ |
| 25 | library/053.FCStd | 1 → 1 | 0 | 3 | 3 | 0 | 3 | 16 | 16 | ✓ |
| 26 | library/054.FCStd | 1 → 1 | 0 | 4 | 1 | 0 | 1 | 15 | 8 | ✓ |
| 27 | library/055.FCStd | 16 → 16 | 0 | 0 | 0 | 0 | 29 | 166 | 174 | ✓ |
| 28 | library/056.FCStd | 6 → 6 | 0 | 0 | 0 | 0 | 6 | 9 | 0 | ✓ |
| 29 | library/057.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 6 | 24 | 8 | ✓ |
| 30 | library/058.FCStd | 2 → 2 | 0 | 0 | 0 | 0 | 2 | 16 | 0 | ✓ |
| 31 | library/061.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 1 | 7 | 0 | ✓ |
| 32 | library/062.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 3 | 28 | 49 | ✓ |
| 33 | library/067.FCStd | 2 → 2 | 0 | 0 | 0 | 0 | 2 | 10 | 24 | ✓ |
| 34 | library/068.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 1 | 5 | 0 | ✓ |
| 35 | library/069.FCStd | 2 → 2 | 0 | 0 | 0 | 0 | 2 | 16 | 0 | ✓ |
| 36 | library/070.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 1 | 7 | 0 | ✓ |
| 37 | library/071.FCStd | 4 → 4 | 0 | 0 | 0 | 0 | 4 | 23 | 24 | ✓ |
| 38 | library/073.FCStd | 1 → 1 | 0 | 1 | 0 | 1 | 1 | 8 | 0 | ✓ |
| 39 | library/074.FCStd | 0 → 0 | 0 | 2 | 1 | 0 | 0 | 3 | 0 | ✓ |
| 40 | library/076.FCStd | 4 → 4 | 0 | 0 | 0 | 0 | 4 | 6 | 0 | ✓ |
| 41 | library/077.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 1 | 3 | 8 | ✓ |
| 42 | library/078.FCStd | 6 → 6 | 0 | 0 | 0 | 0 | 7 | 55 | 186 | ✓ |
| 43 | library/079.FCStd | 6 → 6 | 0 | 0 | 0 | 0 | 7 | 65 | 187 | ✓ |
| 44 | library/080.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 1 | 5 | 24 | ✓ |
| 45 | library/081.FCStd | 2 → 2 | 0 | 0 | 0 | 0 | 3 | 11 | 32 | ✓ |
| 46 | library/082.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 3 | 5 | 17 | ✓ |
| 47 | library/084.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 4 | 13 | 16 | ✓ |
| 48 | library/087.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 1 | 15 | 8 | ✓ |
| 49 | library/089.FCStd | 5 → 5 | 0 | 0 | 0 | 0 | 5 | 15 | 0 | ✓ |
| 50 | library/090.FCStd | 9 → 9 | 0 | 0 | 0 | 0 | 9 | 27 | 0 | ✓ |
| 51 | library/094.FCStd | 17 → 17 | 0 | 0 | 0 | 0 | 18 | 36 | 104 | ✓ |
| 52 | library/097.FCStd | 1 → 1 | 0 | 1 | 1 | 0 | 4 | 13 | 8 | ✓ |
| 53 | library/098.FCStd | 2 → 2 | 0 | 0 | 0 | 0 | 2 | 10 | 19 | ✓ |
| 54 | library/099.FCStd | 2 → 2 | 0 | 12 | 1 | 0 | 23 | 53 | 40 | ✓ |
| 55 | library2/001.FCStd | 51 → 51 | 0 | 0 | 0 | 0 | 51 | 201 | 28 | ✓ |
| 56 | library2/003.FCStd | 14 → 14 | 0 | 0 | 0 | 0 | 14 | 36 | 18 | ✓ |
| 57 | library2/005.FCStd | 125 → 125 | 0 | 0 | 0 | 0 | 125 | 398 | 93 | ✓ |
| 58 | library2/007.FCStd | 3 → 3 | 0 | 0 | 0 | 0 | 10 | 31 | 33 | ✓ |
| 59 | library2/014.FCStd | 2 → 2 | 0 | 0 | 0 | 0 | 10 | 15 | 24 | ✓ |
| 60 | library2/015.FCStd | 15 → 15 | 0 | 0 | 0 | 0 | 42 | 139 | 157 | ✓ |
| 61 | library2/016.FCStd | 15 → 15 | 0 | 0 | 0 | 0 | 42 | 139 | 157 | ✓ |
| 62 | library2/017.FCStd | 9 → 9 | 0 | 0 | 0 | 0 | 25 | 96 | 103 | ✓ |
| 63 | library2/018.FCStd | 46 → 46 | 0 | 0 | 0 | 0 | 46 | 56 | 0 | ✓ |
| 64 | library2/019.FCStd | 1 → 1 | 0 | 4 | 1 | 0 | 6 | 39 | 76 | ✓ |
| 65 | library2/020.FCStd | 6 → 6 | 0 | 0 | 0 | 0 | 6 | 26 | 0 | ✓ |
| 66 | library2/021.FCStd | 12 → 12 | 0 | 3 | 0 | 1 | 12 | 57 | 0 | ✓ |
| 67 | library2/025.FCStd | 9 → 9 | 0 | 0 | 0 | 0 | 9 | 34 | 0 | ✓ |
| 68 | library2/026.FCStd | 2 → 2 | 0 | 1 | 0 | 1 | 4 | 33 | 34 | ✓ |
| 69 | library2/027.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 1 | 9 | 17 | ✓ |
| 70 | library2/028.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 1 | 9 | 17 | ✓ |
| 71 | library2/029.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 2 | 14 | 44 | ✓ |
| 72 | library2/030.FCStd | 31 → 31 | 0 | 0 | 0 | 0 | 31 | 83 | 2 | ✓ |
| 73 | library2/032.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 1 | 18 | 0 | ✓ |
| 74 | library2/037.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 2 | 14 | 17 | ✓ |
| 75 | library2/040.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 1 | 11 | 0 | ✓ |
| 76 | library2/046.FCStd | 6 → 6 | 0 | 3 | 2 | 0 | 6 | 18 | 0 | ✓ |
| 77 | library2/047.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 1 | 12 | 4 | ✓ |
| 78 | library2/048.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 3 | 15 | 24 | ✓ |
| 79 | library2/053.FCStd | 11 → 11 | 0 | 0 | 0 | 0 | 11 | 37 | 0 | ✓ |
| 80 | library2/056.FCStd | 3 → 3 | 0 | 20 | 1 | 0 | 3 | 20 | 0 | ✓ |
| 81 | library2/059.FCStd | 95 → 95 | 0 | 0 | 0 | 0 | 95 | 123 | 16 | ✓ |
| 82 | library2/060.FCStd | 2 → 2 | 0 | 0 | 0 | 0 | 4 | 8 | 33 | ✓ |
| 83 | library2/061.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 1 | 4 | 16 | ✓ |
| 84 | library2/063.FCStd | 5 → 5 | 0 | 0 | 0 | 0 | 9 | 48 | 114 | ✓ |
| 85 | library2/064.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 3 | 19 | 16 | ✓ |
| 86 | library2/065.FCStd | 2 → 2 | 0 | 0 | 0 | 0 | 8 | 22 | 24 | ✓ |
| 87 | library2/066.FCStd | 10 → 10 | 0 | 0 | 0 | 0 | 10 | 12 | 0 | ✓ |
| 88 | library2/067.FCStd | 9 → 9 | 0 | 0 | 0 | 0 | 9 | 10 | 0 | ✓ |
| 89 | library2/071.FCStd | 30 → 30 | 0 | 0 | 0 | 0 | 30 | 39 | 0 | ✓ |
| 90 | library2/073.FCStd | 4 → 4 | 0 | 8 | 0 | 2 | 4 | 13 | 0 | ✓ |
| 91 | library2/074.FCStd | 14 → 14 | 0 | 0 | 0 | 0 | 14 | 25 | 0 | ✓ |
| 92 | library2/076.FCStd | 12 → 12 | 0 | 0 | 0 | 0 | 12 | 27 | 0 | ✓ |
| 93 | library2/077.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 1 | 23 | 0 | ✓ |
| 94 | library2/082.FCStd | 2 → 2 | 0 | 1 | 1 | 0 | 2 | 5 | 0 | ✓ |
| 95 | library2/085.FCStd | 9 → 9 | 0 | 0 | 0 | 0 | 9 | 30 | 0 | ✓ |
| 96 | library2/087.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 1 | 10 | 0 | ✓ |
| 97 | library2/088.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 1 | 11 | 8 | ✓ |
| 98 | library2/091.FCStd | 5 → 5 | 0 | 0 | 0 | 0 | 6 | 22 | 65 | ✓ |
| 99 | library2/093.FCStd | 2 → 2 | 0 | 1 | 0 | 1 | 6 | 21 | 73 | ✓ |
| 100 | library2/096.FCStd | 3 → 3 | 0 | 0 | 0 | 0 | 10 | 28 | 32 | ✓ |
| 101 | library2/097.FCStd | 4 → 4 | 0 | 0 | 0 | 0 | 4 | 45 | 0 | ✓ |
| 102 | library2/099.FCStd | 0 → 0 | 0 | 8 | 1 | 0 | 0 | 3 | 16 | ✓ |
| 103 | library2/100.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 2 | 3 | 24 | ✓ |
| 104 | library2/101.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 3 | 12 | 16 | ✓ |
| 105 | library2/104.FCStd | 8 → 8 | 0 | 0 | 0 | 0 | 8 | 29 | 0 | ✓ |
| 106 | qq/007.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 3 | 12 | 34 | ✓ |
| 107 | qq/01 (1).FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 2 | 7 | 8 | ✓ |
| 108 | qq/23.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 2 | 6 | 10 | ✓ |
| 109 | qq/233.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 3 | 10 | 8 | ✓ |
| 110 | qq/3D02-05.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 4 | 33 | 81 | ✓ |
| 111 | qq/65-34 (1).FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 1 | 6 | 10 | ✓ |
| 112 | qq/65-34.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 2 | 12 | 10 | ✓ |
| 113 | qq/65-36 (1).FCStd | 2 → 2 | 0 | 0 | 0 | 0 | 2 | 9 | 8 | ✓ |
| 114 | qq/65-36.FCStd | 2 → 2 | 0 | 0 | 0 | 0 | 2 | 9 | 8 | ✓ |
| 115 | qq/65-38.FCStd | 0 → 0 | 0 | 2 | 1 | 0 | 0 | 8 | 8 | ✓ |
| 116 | qq/BUICK.FCStd | 183 → 183 | 0 | 0 | 0 | 0 | 183 | 203 | 8 | ✓ |
| 117 | qq/ESO-Phone.FCStd | 4 → 4 | 0 | 0 | 0 | 0 | 18 | 50 | 76 | ✓ |
| 118 | qq/FIML STD.FCStd | 5 → 5 | 0 | 4 | 1 | 0 | 12 | 47 | 69 | ✓ |
| 119 | qq/H5功放.FCStd | 8 → 8 | 0 | 0 | 0 | 0 | 24 | 92 | 70 | ✓ |
| 120 | qq/Klle造型原型设计.FCStd | 8 → 8 | 0 | 0 | 0 | 0 | 37 | 55 | 92 | ✓ |
| 121 | qq/LJJM-01.FCStd | 3 → 3 | 0 | 1 | 0 | 1 | 4 | 21 | 17 | ✓ |
| 122 | qq/LOCK-TISSO.FCStd | 6 → 6 | 0 | 0 | 0 | 0 | 15 | 20 | 26 | ✓ |
| 123 | qq/NewMI.FCStd | 33 → 33 | 0 | 0 | 0 | 0 | 33 | 44 | 2 | ✓ |
| 124 | qq/USB灯3.0.FCStd | 2 → 2 | 0 | 1 | 0 | 0 | 6 | 34 | 42 | ✓ |
| 125 | qq/VELUES吸顶音箱.FCStd | 4 → 4 | 0 | 0 | 0 | 0 | 17 | 87 | 43 | ✓ |
| 126 | qq/benz.FCStd | 84 → 84 | 0 | 0 | 0 | 0 | 84 | 99 | 5 | ✓ |
| 127 | qq/buick022.FCStd | 103 → 103 | 0 | 0 | 0 | 0 | 103 | 118 | 5 | ✓ |
| 128 | qq/devre.FCStd | 69 → 69 | 0 | 0 | 0 | 0 | 69 | 78 | 9 | ✓ |
| 129 | qq/devsurface.FCStd | 130 → 130 | 0 | 0 | 0 | 0 | 130 | 148 | 10 | ✓ |
| 130 | qq/eternity poly-gon.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 2 | 6 | 10 | ✓ |
| 131 | qq/eternity草案2.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 2 | 5 | 23 | ✓ |
| 132 | qq/face.FCStd | 8 → 8 | 0 | 0 | 0 | 0 | 8 | 10 | 0 | ✓ |
| 133 | qq/fiml lader.FCStd | 3 → 3 | 0 | 1 | 0 | 0 | 8 | 27 | 36 | ✓ |
| 134 | qq/hifiman耳放.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 8 | 30 | 8 | ✓ |
| 135 | qq/iPhone se5 (1).FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 8 | 33 | 8 | ✓ |
| 136 | qq/iPhone se5.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 8 | 33 | 8 | ✓ |
| 137 | qq/keys.FCStd | 194 → 194 | 0 | 0 | 0 | 0 | 194 | 216 | 7 | ✓ |
| 138 | qq/qiuwang.FCStd | 5 → 5 | 0 | 0 | 0 | 0 | 19 | 50 | 37 | ✓ |
| 139 | qq/red singer.FCStd | 17 → 17 | 0 | 3 | 1 | 0 | 35 | 176 | 192 | ✓ |
| 140 | qq/ship.FCStd | 24 → 24 | 0 | 0 | 0 | 0 | 24 | 37 | 1 | ✓ |
| 141 | qq/surface.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 4 | 10 | 10 | ✓ |
| 142 | qq/sweep扫描.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 6 | 12 | 16 | ✓ |
| 143 | qq/testaglin.FCStd | 44 → 44 | 0 | 0 | 0 | 0 | 44 | 54 | 2 | ✓ |
| 144 | qq/usb灯.FCStd | 2 → 2 | 0 | 0 | 0 | 0 | 3 | 21 | 30 | ✓ |
| 145 | qq/vishon-women.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 4 | 7 | 10 | ✓ |
| 146 | qq/vishon.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 7 | 11 | 12 | ✓ |
| 147 | qq/xx.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 5 | 7 | 8 | ✓ |
| 148 | qq/三星g9.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 5 | 29 | 8 | ✓ |
| 149 | qq/三星galxy t9 (1).FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 7 | 30 | 8 | ✓ |
| 150 | qq/三星galxy t9.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 7 | 30 | 8 | ✓ |
| 151 | qq/三角剑吊坠.FCStd | 7 → 7 | 0 | 0 | 0 | 0 | 18 | 58 | 126 | ✓ |
| 152 | qq/亚克力收纳盒.FCStd | 2 → 2 | 0 | 0 | 0 | 0 | 32 | 54 | 48 | ✓ |
| 153 | qq/充电桩外壳.FCStd | 6 → 6 | 0 | 0 | 0 | 0 | 6 | 10 | 1 | ✓ |
| 154 | qq/创意瓶子概念1.FCStd | 3 → 3 | 0 | 60 | 1 | 0 | 7 | 25 | 28 | ✓ |
| 155 | qq/启明星.FCStd | 5 → 5 | 0 | 0 | 0 | 0 | 28 | 53 | 80 | ✓ |
| 156 | qq/壹式吊坠.FCStd | 9 → 9 | 0 | 0 | 0 | 0 | 30 | 60 | 82 | ✓ |
| 157 | qq/子弹挂件.FCStd | 2 → 2 | 0 | 0 | 0 | 0 | 6 | 14 | 17 | ✓ |
| 158 | qq/小型饮水机.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 3 | 22 | 21 | ✓ |
| 159 | qq/山峰吊坠.FCStd | 1 → 1 | 0 | 2 | 1 | 0 | 1 | 6 | 13 | ✓ |
| 160 | qq/建模010 带二维图.FCStd | 5 → 5 | 0 | 0 | 0 | 0 | 7 | 21 | 42 | ✓ |
| 161 | qq/录音笔.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 3 | 18 | 10 | ✓ |
| 162 | qq/忆昔年华.FCStd | 4 → 4 | 0 | 0 | 0 | 0 | 14 | 36 | 46 | ✓ |
| 163 | qq/扭转立方吊坠.FCStd | 2 → 2 | 0 | 0 | 0 | 0 | 9 | 20 | 46 | ✓ |
| 164 | qq/投影曲面示例.FCStd | 4 → 4 | 0 | 0 | 0 | 0 | 16 | 23 | 22 | ✓ |
| 165 | qq/折刀ID外观设计.FCStd | 10 → 10 | 0 | 0 | 0 | 0 | 44 | 61 | 63 | ✓ |
| 166 | qq/拆分目标实例.FCStd | 14 → 14 | 0 | 0 | 0 | 0 | 25 | 31 | 18 | ✓ |
| 167 | qq/按摩仪.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 6 | 21 | 18 | ✓ |
| 168 | qq/播放器 (1).FCStd | 1 → 1 | 0 | 1 | 1 | 0 | 8 | 29 | 61 | ✓ |
| 169 | qq/播放器.FCStd | 1 → 1 | 0 | 1 | 1 | 0 | 8 | 29 | 61 | ✓ |
| 170 | qq/改锥一字.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 6 | 23 | 22 | ✓ |
| 171 | qq/日月同辉吊坠.FCStd | 6 → 6 | 0 | 0 | 0 | 0 | 17 | 36 | 83 | ✓ |
| 172 | qq/智能戒指原型.FCStd | 2 → 2 | 0 | 0 | 0 | 0 | 9 | 17 | 20 | ✓ |
| 173 | qq/智能红外探测仪原型.FCStd | 32 → 32 | 0 | 0 | 0 | 0 | 53 | 79 | 85 | ✓ |
| 174 | qq/曲面亚克力外壳A壳组件.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 2 | 5 | 8 | ✓ |
| 175 | qq/曲面头盔建模实例.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 18 | 51 | 76 | ✓ |
| 176 | qq/曲面拆分实例.FCStd | 3 → 3 | 0 | 0 | 0 | 0 | 17 | 32 | 43 | ✓ |
| 177 | qq/正交多面体吊坠.FCStd | 2 → 2 | 0 | 0 | 0 | 0 | 21 | 32 | 54 | ✓ |
| 178 | qq/水壶.FCStd | 2 → 2 | 0 | 0 | 0 | 0 | 4 | 8 | 9 | ✓ |
| 179 | qq/涡轮叶片.FCStd | 2 → 2 | 0 | 0 | 0 | 0 | 5 | 12 | 18 | ✓ |
| 180 | qq/混合吊坠.FCStd | 2 → 3 | +1 | 0 | 0 | 0 | 16 | 26 | 39 | ✓ |
| 181 | qq/激光探测仪.FCStd | 5 → 5 | 0 | 0 | 0 | 0 | 26 | 92 | 36 | ✓ |
| 182 | qq/激光探测器二型.FCStd | 5 → 5 | 0 | 0 | 0 | 0 | 23 | 84 | 32 | ✓ |
| 183 | qq/猫爪按摩仪.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 5 | 17 | 15 | ✓ |
| 184 | qq/瓶子切割2.FCStd | 4 → 4 | 0 | 0 | 0 | 0 | 18 | 31 | 40 | ✓ |
| 185 | qq/瓶子概念.FCStd | 5 → 5 | 0 | 1 | 0 | 0 | 7 | 23 | 40 | ✓ |
| 186 | qq/瓶子概念2.FCStd | 2 → 2 | 0 | 0 | 0 | 0 | 4 | 21 | 22 | ✓ |
| 187 | qq/瓶子造型切割.FCStd | 5 → 5 | 0 | 0 | 0 | 0 | 26 | 49 | 48 | ✓ |
| 188 | qq/电磁线圈.FCStd | 2 → 2 | 0 | 0 | 0 | 0 | 5 | 9 | 18 | ✓ |
| 189 | qq/百花缭乱.FCStd | 116 → 116 | 0 | 0 | 0 | 0 | 142 | 163 | 27 | ✓ |
| 190 | qq/箱庭镂空吊坠.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 7 | 20 | 36 | ✓ |
| 191 | qq/索尼Xperia 1 IV (1).FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 3 | 25 | 8 | ✓ |
| 192 | qq/索尼Xperia 1 IV.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 3 | 25 | 8 | ✓ |
| 193 | qq/绿松石吊坠案例.FCStd | 2 → 2 | 0 | 0 | 0 | 0 | 14 | 22 | 13 | ✓ |
| 194 | qq/莫比乌斯环吊坠.FCStd | 2 → 2 | 0 | 0 | 0 | 0 | 4 | 10 | 20 | ✓ |
| 195 | qq/钻石面戒指.FCStd | 2 → 2 | 0 | 0 | 0 | 0 | 12 | 38 | 50 | ✓ |
| 196 | qq/钻石面案例.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 3 | 8 | 11 | ✓ |
| 197 | qq/铝合金散热件.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 4 | 19 | 14 | ✓ |
| 198 | qq/镂空方体吊坠.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 5 | 20 | 41 | ✓ |
| 199 | qq/飞羽2-3.FCStd | 2 → 2 | 0 | 0 | 0 | 0 | 4 | 10 | 10 | ✓ |
| 200 | qq/飞羽2-4.FCStd | 1 → 1 | 0 | 0 | 0 | 0 | 3 | 8 | 10 | ✓ |
| 201 | qq/饮水机2.0.FCStd | 2 → 2 | 0 | 48 | 1 | 0 | 7 | 43 | 46 | ✓ |
| 202 | qq/香氛喷雾.FCStd | 7 → 7 | 0 | 5 | 0 | 1 | 14 | 110 | 99 | ✓ |

## W2：回退 reason 归类（对象级）

- 口径：对 202 件转换产物 zip 内的 `mapping.json` 逐对象读取 `{name,type,disposition,parametricLevel,reason}`；`dressupFallbackResult` 产生的 `shape-asset: <verdict> fallback` 包装先 normalize 到原始 reason。分类器实现：`src/dressup-reason-classify.ts`（单测 `src/dressup-reason-classify.test.ts` 7 用例通过）；逐 fixture 采集：`scripts/dressup-reason-census.ts`。
- 对象总览：dressup `objects=914`，已释放（`parametricLevel === 'native'`）`released=236`，待释放 / 仍回退 `pending=678`；`pending` 的桶是**互斥**的，桶和 = 678（= 待释放 dressup 对象总数）。
- 产品覆盖：含 pending 对象的产品 193/202，含 released 对象的产品 96/202（同一产品可同时有 released 和 pending，96+193=289 > 202，不可相加）。产品级桶标签可重叠（一个产品可能有多个 pending 桶），仅作覆盖参考、**不可相加**：

| 桶（对象级互斥） | 待释放对象数 | 产品级标签覆盖数（可重叠） | 该桶作为唯一 pending 桶的产品数 |
|---|---:|---:|---:|
| `edge-lineage-remap` | 406 | 123 | 69 |
| `subtractive-or-nonpartdesign-base` | 156 | 67 | 39 |
| `chained-dressup` | 38 | 30 | 10 |
| `transformed-base` | 38 | 27 | 7 |
| `root-gate-or-other-frozen` | 32 | 16 | 6 |
| `non-edge-sub-or-face-expand` | 5 | 4 | 1 |
| `source-data-missing` | 3 | 1 | 0 |

- **两层归因**：对象级主原因（直接裁决 reason，来自转换期 `dressupFallbackResult` 写入 `mapping.json` 的串）在上表互斥分桶；“底层 proof reason”是 reason 串里 `edge-lineage-unresolvable: ...` 后续的子原因（例如 unstable-chain / replay domain drift / referenced edge degenerate / chain replay fuse failed），下表的“归一原因族”即按这两层的后半段归并。两条链路统计分开，不把产品标签与对象桶混加。`parametric-ordinal-witness-failed` 等 C2 proof 串在本批 678 个 pending 对象中出现 0 次（这些对象在进入 C2 proof 前的策略门/路径已回退）；`c2-proof-failed` 桶为 0。
- **unclassified**：映射不到真实 reason 的对象进入 `unclassified-shape-asset` 桶；本批为 0。分类器不臆造前缀，所有真实串未命中时才落 unclassified。

### Top 10 归一原因族（按待释放对象数；family 仅用于聚合，原始串保存在 JSONL）

| # | 归一原因族 | 待释放对象数 | 后续动作 |
|---:|---|---:|---|
| 1 | `fillet-edge-lineage-unresolvable: unstable-chain` | 111 | W3 转换器证明增强：稳定 edge lineage / 锚定链重建（子元素再映射、Route C）；不能全证则保留 L3′ 合法终点 |
| 2 | `fillet-edge-lineage-unresolvable: replay domain drift (all)` | 88 | W3 转换器证明增强：按几何对应/域漂移收敛（面积/半径/邻接签名），同链边重查；上游 evolution 补齐 |
| 3 | `fillet-edge-lineage-unresolvable: referenced edge degenerate (all)` | 61 | W3 上游 evolution/算子补齐（退化边来自上游布尔/圆角结果）+ 转换器退化边过滤证明 |
| 4 | `chained-dressup` | 38 | W3 策略门/证明：为链式 dressup 逐边 prove C2；能全证则放行 native，否则保留 L3′ |
| 5 | `chamfer-on-subtractive-base (all)` | 37 | W3 策略门/证明：补 subtractive base 的 C2 全证/释放策略 |
| 6 | `edge-lineage-unresolvable: chain replay fuse failed (all)` | 37 | W3 上游 evolution/算子补齐（fuse 失败）+ 转换器替代重放证明；否则 L3′ |
| 7 | `chamfer-edge-lineage-unresolvable: unstable-chain` | 29 | W3 转换器证明增强：稳定倒角 edge lineage / 锚定链重建；不能全证则保留 L3′ |
| 8 | `fillet-non-partdesign-base:Part::Fillet` | 28 | W3 释放策略/证明：非 PartDesign base（Part::Fillet）的 fillet 全证；必要时上游 evolution |
| 9 | `native-dressup-emitted-but-frozen (fillet)` | 27 | W4 根链拆解：native dressup 已发射但产品仍冻结（root gate），解除上游根链阻断以降低 import |
| 10 | `fillet-non-partdesign-base:Part::Cut` | 19 | W3 策略门/证明：Cut base 的 fillet 全证；否则 L3′ 合法终点 |

- 说明：`replay domain drift` 与 `referenced edge degenerate` 是显式族名，分别合并了 fillet/chamfer 与多个变体串；`native-dressup-emitted-but-frozen` 对应 `root-gate-or-other-frozen` 桶（32 个对象：fillet 27 + chamfer-equal 等 5）：native dressup 已发射但产品级仍冻结，后续归 W4 根链拆解，不归边缘 lineage 修复。
- 待释放对象最多的产品（对象数）：`library2/015.FCStd` 27、`library2/016.FCStd` 27、`qq/激光探测仪.FCStd` 21、`qq/red singer.FCStd` 21、`qq/激光探测器二型.FCStd` 18、`library2/017.FCStd` 16、`qq/曲面头盔建模实例.FCStd` 14、`qq/H5功放.FCStd` 13、`qq/香氛喷雾.FCStd` 12、`qq/keys.FCStd` 12。

## 验证与残余风险

### W0 全量 roundtrip 回归（faijs 0.57.1，109 条）

- 4 个分片（`out/roundtrip-057-shard-{0..3}.json`）先跑完 105/109 PASS，4 个失败均为重型样本：
  - `050.FCStd`、`051.FCStd`：native `rehearse` 请求 600s 超时（050 native host 1GB 内存约 827s CPU 后停滞；051 native host CPU 冻结在 652s）。
  - `092.FCStd`、`093.FCStd`：30min 样本级 gate 超时（5.9MB 重型样本，转换+对拍在分片并行争用下超过 30min）。
- 4 个重型样本改为直接运行 `node scripts/roundtrip-gate-worker.mjs --sample fixtures/library/<nnn>.FCStd`（脱离 gate 的 30min 包装超时，不改变样本与判据），全部 PASS：
  - `050`：`status=pass`，`roots=6, regenerated=36, matched=6, missing=[]`（Node rehearsal 回退，实测约 33.5min）
  - `051`：`status=pass`，`roots=6, regenerated=34, matched=6, missing=[]`（Node rehearsal 回退，实测约 27.4min）
  - `092`：`status=pass`，`roots=102, regenerated=103, matched=102, missing=[]`（约 19min）
  - `093`：`status=pass`，`roots=102, regenerated=103, matched=102, missing=[]`（约 18.4min）
- 合并结果 `out/roundtrip-057-baseline.json`：`total=109, pass=109, fail=0, skip=0, xfail=0`（分片报告 + `out/roundtrip-057-retries.json`）。

### 0.57.1 native rehearsal 静态回退与样本级超时

- `050/051` 的生成脚本包含 3 层 `cad.compound({ members: [cad.clone(...)] })` 嵌套克隆（050/051 clone 深度 3；014 深度 2、native 240s 内完成，必须保留 native）。`rehearse.ts` 增加静态判定 `estimateCompoundCloneDepth`，克隆嵌套深度 > 2 时执行前固定走 Node 路径（不是运行期失败重试）；单测 `src/to-fcstd/rehearse-selection.test.ts` 覆盖深度 2 走 native、深度 3 走 Node。
- `scripts/roundtrip-gate.mjs` 样本级超时从 30min 放宽到 60min：0.57.1 下 050 在 Node 路径约 33.5min，30min 会误杀；CI parity job 总超时 240min 不受影响。`scripts/roundtrip-pass.txt` 仍为 109 条（4 个重型样本原本已在清单中，本轮无新增条目）。

### fresh census 503 件（faijs 0.57.1，2026-12-31）

- 输入 `out/p3-1-closure/parity/input-list.txt`（503 行，交替拆 `out/census-057-run2-a.list` 252 / `-b.list` 251），输出分片 `out/census-057-run2-{a,b}.json/.md`，合并 `out/census-057-baseline.json/.md`。
- 合并结果：**total=503，analyzed=503，failed=0，sourceCounts.freshConvert=503**（无 archived）。2 件在默认 300s 单样本超时下 FAILED（`library/092.FCStd`、`library/093.FCStd`，5.9MB 重型样本），用 `--timeout 1800` 单独重跑均 `CONVERTED`（各 `importBrep=62`、`brpAssets=62`、`sketchOnPlane=44`、`createSketch=0`、`category=import_brep`），`merge-census-057.mjs` 用重跑行覆盖同 rel 行后再聚合。
- 与 W1 202 件逐件核对（`out/verify-census-w1.mjs`）：census 的 202 行 `imports` 与 `out/dressup-batch-w1.jsonl` **diffCount=0**，failures=0；`qq/混合吊坠.FCStd` 在 fresh census 中同样为 `importBrep=3`，确认 W0 基线 JSON 中的 2 是该基线制品异常（HEAD/W1/fresh census 均为 3）。

| 指标 | faijs 0.57.1 fresh census (503) | 0.55 `09316dbf` (503) | 变化 |
|---|---:|---:|---:|
| 含 `cad.import_brep` 产品 | 343 (68.19%) | 344 (68.39%) | −1 |
| 零 import 产品 | 160 (31.81%) | 159 (31.61%) | +1 |
| — 纯 L1 参数化（`l1_parametric`） | 148 | 146 | +2 |
| — 纯 L2（`profile_l2`，无 import） | 9 | 10 | −1 |
| — 无几何/结构性产品（`non_geometric` 2 + `structural_non_geometric` 1） | 3 | 3 | 0 |
| 仅 import 主导（`productsImportOnlyNoParam`） | 127 | 123 | +4 |
| `import_brep` + `createSketch`/L2 混合（`productsMixedImportAndParam`） | 216 | 221 | −5 |
| `cad.import_brep` 调用总数 | 3,303 | 3,483 | −180（−5.2%） |
| `.brp` 资产数 | 4,344 | 4,599 | −255 |
| `cad.sketchOnPlane` / `cad.createSketch` / `cad.profile` 调用 | 4,153 / 1,774 / 24 | 4,124 / 1,806 / 26 | +29 / −32 / −2 |
| `assets/*.contour.json` | 120 | 127 | −7 |
| 含 profile 产品 / 含 sketchOnPlane 产品 / 含 L2 产品 / 含 createSketch 产品 | 14 / 88 / 132 / 318 | — | — |

- 口径说明：0.57.1 census 脚本已把 `edges/faces/vertices/nth/...` 加入 `UTILITY_OPS`，纯选择链不计入 `hasPrimitiveModelingOp`；`productsImportOnlyNoParam` 仍只是 `hasImportBrep && !hasCreateSketch && !hasL2`（不排除 box/union/fillet 等无草图建模 op），不能读作“无任何 L1/L2 的全裸导入”。

## 数据复现入口

- W1 逐件采集：`npx tsx scripts/batch-dressup-check.ts --list out/dressup-batch-list.txt`（结果合并在 `out/dressup-batch-w1.jsonl`）
- W2 逐件 reason：`npx tsx scripts/dressup-reason-census.ts --list out/dressup-batch-list.txt --out out/dressup-reasons-057.jsonl`
- 分类器单测：`npx vitest run src/dressup-reason-classify.test.ts`
