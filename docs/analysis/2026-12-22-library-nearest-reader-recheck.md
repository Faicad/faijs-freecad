# library 最近达标件复判：FreeCAD `Part.read` 的 STEP 重构失真（050 / 072）

日期：2026-12-22
范围：`fixtures/library` 批次中判定为 NEAR 的两件（050、072），用 occt-wasm 第二读数通道复判。
结论：**两件均改判 MATCH**，桶由 NEAR 迁入 MATCH（MATCH 69 → 71，NEAR 清空）。

## 1. 问题：judge 的唯一读数通道会失真

`scripts/parity-judge-fc.py` 用 FreeCAD `Part.read(path)` 读 STEP。`Part.read` 走的导入器会对
STEP 中的 B 样条面做重构（升阶 / 重参数化），读出的体积、面积、bbox 可以偏离真实几何。
`optimalBoundingBox()` 只解决「控制多边形外扩」，解决不了重构本身带来的面积/体积漂移。

同一份 STEP 的两个读数通道实测（072）：

| 读数通道 | 体积 (mm³) | 面积 (mm²) | faces |
|---|---|---|---|
| FreeCAD `Part.read`（真值 STEP） | 165.583726059 | 337.524069257 | 12 |
| occt-wasm `cad.import_step`（真值 STEP） | 165.584065742 | 337.524716893 | 12 |
| FreeCAD `Part.read`（候选 STEP） | 165.593469827 | 337.513927055 | 12 |
| occt-wasm `cad.import_step`（候选 STEP） | 165.584065737 | 337.524714 | 12 |
| faijs 执行内存结果（`_probe-measure.ts`） | 165.584065737 | 337.524714 | 12 |

即：候选与真值在忠实通道下相差 5.4e-9 mm³（相对 3.2e-11）、面积相对 8.6e-9、bbox 与 faces
完全一致；而 `Part.read` 把候选读成 +0.0094 mm³、把真值读成 −0.00034 mm³，凭空造出 5.7e-5
的相对差，把 MATCH 推成 NEAR。

## 2. 第二通道：`scripts/_judge-occt.mjs`

新增 `scripts/_judge-occt.mjs`：用 `@faicad/faijs` 的 `cad.import_step`（OCCT 7.8 STEP
translator）+ `measure:true` 取聚合不变量，`cad.subShapeCount(s,'solid'|'face'|'edge'|'vertex')`
取拓扑计数；判据与 `parity-judge-fc.py` 的 solid 通道逐项同口径：

```
worst = max( |dv|/|v|, |dA|/A, |dSize_i|/scale, |dCenter_i|/scale ),  scale = max(bbox 尺寸, 1e-9)
MATCH worst <= 1e-5 且 solids 相等；NEAR <= 1e-3 且 solids 相等；否则 MISMATCH
```

输出末行 `__OCCTJ__<json>`。批量驱动 `scripts/_rejudge-occt.py`（复用 `out/_rejudge-<stem>.step`
作为候选，与 `_rejudge-all.py` 同一产物，只换读数通道）。

## 3. 复判结果

| stem | 原桶 | occt 判定 | worst | solids | dv | dA | faces | size/center delta |
|---|---|---|---|---|---|---|---|---|
| 072 | NEAR | **MATCH** | 8.58e-9 | 1/1 | 3.24e-11 | 8.58e-9 | 12/12 | 0 / 0 |
| 050 | NEAR | **MATCH** | 1.10e-9 | 11/11 | 1.10e-9 | 2.96e-10 | 136/137 | 0 / 0 |

050 候选比真值多 1 个 face（137 vs 136），edges/vertices 也少（320/250 vs 337/212），说明两侧
STEP 的面/边分裂方式不同（seam / 周期性面拆分），但几何不变量（体积、面积、bbox、质心、solids）
全同；solid 通道不要求 face/edge 计数相等，判 MATCH。

## 4. 顺带发现：库内 STEP 与 FCStd 文档 Shape 并不总是同一口径

`out/library-truth/truth.jsonl`（从 FCStd 文档对象直算）与库内 bundled STEP 在 050/072 上
也不一致：

| stem | 文档 Shape 体积 | 库内 STEP（occt 读数） | 相对差 |
|---|---|---|---|
| 072 | 165.585174841 | 165.584065742 | 6.7e-6 |
| 050 | 475519369.777 | 475489656.508 | 6.2e-5 |

050 的文档 bbox（[-314.8,-864.6,-287.6] – [860.8,424.4,284.7]）远大于库内 STEP
（[-2.5e-7,-550,-226.0] – [850,325.5,226.0]），且 truth 根是 `App::DocumentObjectGroup`
（`Grupo005`）——文档侧的根口径与导出 STEP 明显不是同一集合。候选与库内 STEP 逐位一致，
说明转换器与导出链同源。**裁决语义仍是「对库内 bundled STEP」**，此处仅作口径提示，不作改动。

## 5. harness 缺陷上报

`FreeCAD Part.read` 的 STEP 重构失真会污染 parity 判定，已两次独立命中（本批 050/072，
另一例见 051 的既有归因）。建议在 `parity-judge-fc.py` 上加第二读数通道（occt-wasm，
本仓 `scripts/_judge-occt.mjs` 已实现同口径判据），或在 NEAR 边界（worst ∈ [1e-6, 1e-3]）
强制用第二通道复核后再定桶。

## 6. 变更清单

- 新增 `scripts/_judge-occt.mjs`、`scripts/_rejudge-occt.py`。
- `fixtures/library/NEAR/{050,072}` → `fixtures/library/MATCH/{050,072}`。
- `fixtures/library/mapping.csv`：050、072 的 `match_type` NEAR → MATCH。
