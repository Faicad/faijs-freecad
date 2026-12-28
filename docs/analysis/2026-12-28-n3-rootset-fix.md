# N3 根集合不等 16 件修复（2026-12-28）

输入：`out/fcstd-parity-v2-full/`（`c3c1591` 全量重生成）中 `rootDiff.missingCandidateRoots/extraCandidateRoots` 非空的 16 件。

## 根因（3 类）

1. **11 件无容器多 PartDesign 根文档**（`library/011,061,068,070,073,096`、`library2/024,046,052,084,090`）：truth 在 `!has_container` 时对 `pick_roots` 结果执行 `drop_cumulative_part_design`（后序 PD 根体积不缩且 bbox 包含前序 PD 根 ⇒ 前序被取代）；旧 `resolveCandidateDocRoots` 对该类返回 `undefined` 跳回 terminal-heuristic，把中间 Pad/Pocket 与 Sketch 全部当终端导出。
2. **3 件混合根文档**（`library2/058,076,097`）：resolver 返回 roots 时未做 `drop_cumulative_part_design`，保留被后序 PD 根取代的前序根（`Pad` / `Pad001` / `Pocket002`）。
3. **2 件缺根**（`qq/侧面花纹尝试` 缺 `Projection_Object_cs`、`qq/轴线` 缺 `BuildingPart`）：两者保存态 Shape `.brp` 均为 172 字节零拓扑空 compound（仅 `Co`，truth 判为非 null 空形状根），转换侧静态判 preserved-only `empty-shape-asset` 无候选变量，候选根清单因此缺同名条目。

## 修复

- `src/candidate-doc-roots.ts`：新增可选 `SavedShapeMetrics`（`volume` + `bbox`）入参；`!hasContainer` 且多根时按 truth 同口径复现 `drop_cumulative_part_design`（`later.volume >= e.volume*(1-1e-6)` 且前序 bbox ⊂ 后序 bbox ± `1e-6*max(1,|b|)`）；未提供 metrics 时保守保留全部根。
- `scripts/rebased-convert-one.ts`：无容器多根文档用 occt-wasm（`initOcctWasm` 的 `fromBREP/getVolume/getBoundingBox`）读取冻结保存态 `.brp` 得到静态测量传给 resolver（转换期静态判定，不调 FreeCAD）；同时收集 docRoots 中保存态零拓扑的源成员字节作为 `emptyRoots`。
- `scripts/candidate-root-brep.ts`：docRoot 无候选变量但命中 `emptyRoots` 时，原样写出源成员 `.brp` 作为同名空根占位（`RootBrepRow.emptyShape=true`；judge 对 truth 该空根记 `SOURCE-GAP` 而非 `missing-candidate-root`）。
- `src/candidate-doc-roots.test.ts`：更新/补充 drop_cumulative 与无 metrics 保守行为单测。

## 验证

- 单测：`src/candidate-doc-roots.test.ts` + `src/doc-semantics.test.ts` 14/14 通过；`npm run build` 通过。
- 全语料静态核对（`out/check-all-roots.ts`）：483 件可判定 truth-ok 文档的新 resolver 根名单（文档顺序严格）与 truth 根清单 **483/483 一致，0 mismatch**（其中无容器多根文档 83 件）。
- 定向复跑 16 件（`out/n4-rootfix/`，工作树含本次修复）：`rootSetEqual = true` **16/16**；**15 件新 MATCH**、1 件 MISMATCH（`qq/侧面花纹尝试`：rootSetEqual 已 true，剩余 `Compound/Compound001/Compound002` 复合根几何 MISMATCH，转入复合根几何残余；`Projection_Object_cs` 记 SOURCE-GAP；`qq/轴线` 因另一根 `Line:MATCH` 整体 MATCH）。
- 根集合不等：**16 → 0**。未重跑全量，按定向结果推算全量口径为 MATCH 373→388、MISMATCH 48→33、NEAR 25 不变（G 388/446=87.0%，388/493=78.7%）；以后续获批全量为准。