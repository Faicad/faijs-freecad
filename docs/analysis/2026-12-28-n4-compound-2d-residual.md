# N4 复合 Group / 2D-view 根几何残留（根集合对齐后 32 件，2026-12-28）

输入：`out/fcstd-parity-v2-full/`（`c3c1591` 全量基线）+ N3 根集合修复（`b6a9102`）后，32 件 `rootSetEqual=true` 的复合 Group / 2D-view 根 MISMATCH。定向复跑三轮定位到 4 类真实缺陷；修复后 32/32 MATCH（`out/compfix4/parity-v2.jsonl`）。

## 根因与修复

1. **同一源对象多 call 的冻结/导出变量取错**
   - `src/convert.ts` 的 `generatedRootVariableMap` 与 `scripts/candidate-root-brep.ts` 的 `rootVariableMap` 原先取首次出现的变量；对 Pocket（中间刀体 `Pocket_cut` / 最终 `Pocket`）、多棱柱 Pad 等会把中间量当结果冻结/导出，导致布尔变成 `Pad − Pocket` 等体积、几何崩塌。
   - 改为后出现变量覆盖前者（最终 call 为准）。
2. **混合 Group 整组剔除草图成员 + 草图面误入 compound**
   - `FreeCAD` Group Shape 是可见成员 Shape 的 compound；草图成员的 Shape 是线框（Area=0），旧实现为避免 `createSketch` 的面面积泄漏而把草图成员整组剔除，结果丢失组 Shape 中草图线框的 edges/vertices 与 bbox（如 `library/038`：93 edges/60 verts vs 84/48）。
   - `src/codegen.ts` 为混合组内可见草图发射 `${v}__edges` 线框变量（`sketchEdgeWireVars` / `groupSketchNames`，与 sketch2d 的 `__edges` 同口径），组 compound 使用线框变量；无几何翻译产物的草图跳过。整组都是草图时同样用边线成员。
3. **非 solid 根/复合成员/嵌套草图成员未进入 L3′ 冻结**
   - `src/convert.ts` gate 冻结原只允许 `brepAssetHasSolid`，且 `compositeMemberNames` 只取根级语义 composites（其 `accepted` 排除 Sketch），导致 `Shape2DView` / `Clone2D` / `Line` / `Mirror` / `Compound` / `SubtractivePipe` / 嵌套 Group 内 Sketch（如 `Group286 → Group292`）继续参数化重建，产生 wire/verts 分解差与 `optimalBoundingBox` 漂移。
   - 扩展为：文档层根与复合成员（`docSemantics.roots` + 所有 `App::DocumentObjectGroup` 直接可见成员）在 `brepAssetLooksLoadable` 为真时均可静态冻结为源 `.brp` L3′（非 solid / 2D 根同样直通）。
   - 文档层根复现 `resolveCandidateDocRoots` 的 sketch2d fallback：`docSemantics.roots` 为空时复用 `resolveCandidateDocRoots`（保存态 Shape 有边/顶点的 `Sketcher::SketchObject` 即根），覆盖 `qq/13`、`qq/Cure`、`qq/Helloworld4_` 的 Sketch 根冻结。
4. **候选根 BREP 带显示三角化/折线数据，FreeCAD `optimalBoundingBox` 读到近似 bbox**
   - occt-wasm `toBREP` 调用新版 `BRepTools::Write` 默认带三角化；faijs 运行期 `solidToShape` 显示三角化还会给句柄边产生 `Polygon3D` 折线。FreeCAD 的 `optimalBoundingBox()` 默认 `useTriangulation=True`，因此候选根 BREP 与 FreeCAD 保存态 `.brp`（`Polygon3D 0` / `Triangulations 0`）在纯读口径上产生 0.1 级 bbox 漂移（vertex/体积/面积/拓扑全等）。
   - `scripts/candidate-root-brep.ts` 新增 `stripBrepTriangulations`：将 `Polygon3D` / `PolygonOnTriangulations` / `Triangulations` 段头置 0 并丢弃段体；TShapes 中删除 Edge 表示行 `5/6/7`，Face 的 `2 <tri>` 行替换为空行（保留行，避免 BRepTools 行式读取 flags 错位）。FreeCAD `Part.read` 验证 `library/038` 剥离后 bbox 与真值精确一致（`[-3,-1.2,-3.5,3,6.7,6.1]`），保留 3 solids/42 faces/93 edges/45 wires/60 verts。

## 本地验证

- 定向复跑 32 件（`out/compfix4/`）：最终 **32/32 MATCH**（targeted 清单见 `out/compgeom-files.txt`；v2 judge `parity-judge[v2] MATCH 32`，aggregateFallbacks=1）。
- 单测：新增 `src/candidate-root-brep.test.ts`（剥离 Polygon3D/三角化段与 TShapes 引用、保留精确 BRep）；更新 `src/codegen.test.ts` 混合组草图边线断言（78/78 通过）；`candidate-doc-roots`、`n4-root-policy`、`archive-contract`、`c2-root-placement-e2e`、`compound-members-e2e`、`doc-roots`、`doc-semantics`、`equivalence-gate`、`gate-coverage`、`gate-ledger-e2e` 全绿；`npm run build` 通过。
- 全量 493 件候选重跑（独立目录 `out/fcstd-parity-v2-full2/`，复用 `out/fcstd-parity-v2-full/truth` 既有 FreeCAD 真值 oracle；`FAIJS_PARITY_SKIP_STEP=1 --jobs 8 --timeout 300`）：**converted 472 / ran 466 / judged 465 = MATCH 462 / NEAR 3 / MISMATCH 0**；NOT-CONVERTED 21（全部 TIMEOUT 300s）、NOT-RUN 6（union 3、curveType 1、no-root-BREP 2）、NO-TRUTH 3（既有 truth 失败）。**G = 99.35%（462/465 judged）/ 93.7%（462/493）**；分桶 MATCH：bench 129、library 84、library2 98、qq 151（qq 仅余 3 件已知 NEAR：`vishon-women`、`vishon`、`建模010 带二维图`）；各桶非 MATCH 均为未转换 TIMEOUT / NOT-RUN / NO-TRUTH 或上述 3 NEAR，MISMATCH 为 0。
- 门账本与归档：472 converted 全部 `gateSummary` 合法（violations 0，targets **4070** = certified **726** + fallback **2817** + internal **527**，unproven 0）；归档契约 472/472 通过；`gate_false_pass` 产品级候选 **0**（`out/fcstd-parity-v2-full2/p3-census.json` 更新）。
- 全量首轮暴露辅助修复的边界 bug：初版 `stripBrepTriangulations` 直接删 TShapes 边引用行，误删了顶点坐标恰好以 `5 <整数> <整数>` 开头的 Vertex 行（`library2/021` root-Grupo006 读回 `NCollection_IndexedMap::FindKey`）；改为仅将 `Polygon3D` / `PolygonOnTriangulations` / `Triangulations` 三段置零、TShapes 原样保留（读取端越界索引守卫使引用自然失效）后，重跑 `library2/021` 转 MATCH 并全量重判，最终 `gate_false_pass=0`。