# 最终 faijs 脚本级构成统计（2026-12-28）

## 口径订正

此前把 `rows.jsonl` 的 `ledger.parametricLevel` 当作最终脚本构成，结论失真。`ledger` 来自转换产物 `mapping.json` 的登记对象计数（含根/复合/非直接发射条目），不等于 `model/*.faijs` / `model/*.fai.js` 里实际出现的 `cad.<op>(` 调用。例如 `bench/freecad-06d3f63e25_reference_base` 的 ledger 记有 `l3Prime=6/native=5`，但最终脚本只有 `createSketch 5 / extrude 6 / union 1 / subtract 4`，没有任何 `cad.import_brep`。

本统计以**最终脚本**为唯一事实来源：只读 `product.fai.zip` 中 `model/*.faijs`、`model/*.fai.js`（去注释/字符串后按 `cad.<op>(` 计数）与 `assets/*.brp`、`assets/*.contour.json` 资产数量。

## 自动化入口

```powershell
npm run census:faijs -- `
  --only out/fcstd-parity-v2-full2/input-list.txt `
  --corpus fixtures `
  --archives fixtures `
  --out out/fcstd-parity-v2-full2/script-census.json `
  --md out/fcstd-parity-v2-full2/script-census.md `
  --timeout 300
```

脚本：`scripts/faijs-script-census.mjs`。默认优先使用 `fixtures/<bucket>/MATCH/<stem>/product.fai.zip`；没有 MATCH 归档时用当前转换代码现场重转并直接分析内存 zip；`--fresh` 可强制全部重转，`--allow-any-status` 可复用旧桶归档。

## 本次结果（493/493 成功分析）

来源：MATCH 归档 468 件，现场转换 25 件（无 MATCH 归档的样本，含 `library2/059`、`library2/073`）。

| 产品级指标 | 件数 | 占 493 |
|---|---:|---:|
| 含 `cad.import_brep` | 329 | 66.73% |
| 不含 `cad.import_brep` | 164 | 33.27% |
| 含 `cad.profile` | 18 | 3.65% |
| 含 `cad.sketchOnPlane` | 68 | 13.79% |
| 含 L2（profile / sketchOnPlane / contour 任一） | 121 | 24.54% |
| 含 `cad.createSketch` | 361 | 73.23% |
| 纯 L1（无 import_brep、无 L2，有 createSketch 或基本体/布尔） | 149 | 30.22% |
| 纯 L2（无 import_brep、有 profile/sketchOnPlane/contour） | 12 | 2.43% |
| 仅 import_brep（无 createSketch/L2） | 84 | 17.04% |
| import_brep + L1/L2 混合 | 245 | 49.70% |

互斥脚本分类（按最终脚本优先级：import_brep > profile/L2 > L1）：`import_brep 329 (66.73%)`、`l1_parametric 149 (30.22%)`、`profile_l2 12 (2.43%)`、`structural_non_geometric 1 (0.20%)`、`non_geometric 2 (0.41%)`（最后 3 件为无几何的 annotation/空文档/纯 compound）。

调用与资产总量：`cad.import_brep` 6,948 次，`assets/*.brp` 7,945 个；`cad.profile` 35 次，`cad.sketchOnPlane` 562 次，`assets/*.contour.json` 137 个；`cad.createSketch` 1,971 次。

分桶产品数（含 import_brep / 含 profile / 纯 L1 / 纯 L2 / 仅 import_brep / 混合）：

| 桶 | 样本 | import_brep | profile | sketchOnPlane | createSketch | 纯 L1 | 纯 L2 | 仅 import_brep | 混合 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| bench | 130 | 12 | 1 | 2 | 129 | 117 | 1 | 0 | 12 |
| library | 93 | 81 | 7 | 19 | 67 | 10 | 2 | 18 | 63 |
| library2 | 109 | 87 | 4 | 23 | 76 | 18 | 2 | 19 | 68 |
| qq | 161 | 149 | 6 | 24 | 89 | 4 | 7 | 47 | 102 |

## 与旧基线关系

旧全库归档口径为 499 件中 329 件含 `import_brep`（65.9%）、170 件不含（34.1%）。当前 493 件中同样 329 件含 `import_brep`（66.73%），不含 164 件（33.27%）；不是转换退步。此前“99.4% 含 L3”只是 ledger 对象登记口径的记录噪声，不是最终脚本事实。