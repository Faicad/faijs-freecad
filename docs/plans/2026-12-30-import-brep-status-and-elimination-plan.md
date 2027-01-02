# fcstd → faijs 转换进展、import_brep 残余与去冻结实施方案（2026-12-30，2027-01-02 按 W15 全量 census / W16 收尾 / W17 依赖升级）

> 范围：`faijs-freecad` 全量 503 件语料（`out/p3-1-closure/parity/input-list.txt`）。
> **当前代码与依赖快照（2027-01-02 W17 工作树；下列 W15 段落保留为 census 沿革，最终依赖版本以 W17 记录为准）**：W10 提交 **`cef7374a`**（W6–W10 阶段 2 A 类代理翻译已双远端推送）；W11 新增 Draft BSpline / BezCurve L1 翻译器（`src/draft-curve.ts`、`src/w11-draft-curve.test.ts`，12 个产品定向核对 import 调用 304→177、`.brp` 资产 372→240，详见 `docs/analysis/2027-01-02-w11-draft-bspline-bezcurve.md` 与 §7.6 末尾 W 系列记录）；`package.json` 声明 `@faicad/faijs-all: ^0.58.0`，本仓实际安装 `node_modules/@faicad/faijs` 为 **`0.58.0`**（npm 实体目录，非软链）。2027-01-02 已用 0.58.0 重跑全量 fresh census（W10 代码）：503 输入中 **502 成功分析、1 件超时**（`qq/飞羽2-4.FCStd` 1800s 超时；0.57.1 旧值为 1 import/3 assets），结果见 `out/census-058-w10.json/.md`；§4.1/§7.5 已按当前结果刷新，旧 0.57.1 / 0.55 数字仅作对比列保留。W11 后已在 W12 HEAD `0c72acda` 重跑全量 fresh census（8 分片）。2027-01-02 已修复 `qq/飞羽2-4.FCStd` 0.58 转换超时（静态识别纯 L3′ import 别名终端：单 Body 根部不再重复 `cad.compound` 包裹，同核等价门不再对纯 import 别名目标调用 `getVolume`），`src/cli.ts` 与 `dist/cli.js` 实测均约 3–4s `ok:true`；W12 已实现 Draft Wire / Draft._Wire 3D 折线静态翻译（`src/draft-wire.ts`，20 个含 Wire 产品再转换全部 ok/gaps=0，新增 15 个 native 对象、相对 pre-W12 少 15 次 `import_brep`；079 parity MATCH/worst=0，详见 `docs/analysis/2027-01-02-w12-draft-wire.md`）；W13 已实现 Stage 3 raw 单边 line/circle 的 L2 重建（`src/rebuild/edge-rebuild.ts`、`src/w13-raw-edge.test.ts`，4 个目标产品 `import_brep` 合计 −18，`testaglin` roundtrip PASS / FreeCAD v2 parity MATCH，详见 `docs/analysis/2027-01-02-w13-raw-edge.md`）并修复全量 census 暴露的 P0b gate ledger 回归（3 件样本恢复 `ok=true, gaps=[]`）；当前工作树对 7 件（3 P0b + 4 W13）重跑并叠加 W12 全量分片，刷新为 `out/census-058-w13.json/.md`：**503/503 成功分析、0 失败；含 import 331 件、零 import 172 件、`import_brep` 调用 2495 次、`.brp` 资产 3291 个**。W12 提交 `0c72acda`、W13+P0b 提交 `511cecbe` 均已推送双远端；W14 已实现 raw 单边 B-spline 的精确 NURBS 重建（`src/rebuild/edge-rebuild.ts` 扩展、`src/w14-raw-bspline-edge.test.ts`，90 个对象中 87 个未裁剪基准曲线重建为 `cad.nurbsCurve`，8 个产品 `import_brep` 411→324 合计 **−87**，3 个 `qq/keys` 裁剪边保持 L3′，详见 `docs/analysis/2027-01-02-w14-raw-bspline-edge.md`）；当前工作树对 8 个受影响产品重跑并叠加 W13 全量分片，刷新为 `out/census-058-w14.json/.md`：**503/503 成功分析、0 失败；含 import 331 件、零 import 172 件、`import_brep` 调用 2408 次、`.brp` 资产 3204 个**。W14 提交 `9237e251` 已推送双远端；W15 已扩展 `face` tier 支持曲线边界平面面（circle / bezier / bspline，单面单 wire 精确轮廓 + kernel 构造性验证，见 `docs/analysis/2027-01-02-w15-curved-planar-face.md`），3 个产品 fresh 转换 `import_brep` 净 **−14**（`library2/068` 48→39 转 9 个曲线面、`qq/benz` 57→53 转 4 个、`qq/keys` 104→103 转 1 个；`Face008`/`Cut003` 等按复杂度/多 wire 边界 fail-closed 保持 L3′）；当前工作树对 3 件重跑并叠加 W14 全量分片，刷新为 `out/census-058-w15.json/.md`：**503/503 成功分析、0 失败；含 import 331 件、零 import 172 件、`import_brep` 调用 2394 次、`.brp` 资产 3190 个**。W15 提交 `b1f7e415` 已推送双远端；W16 已把孔包含探针升级为 faijs 曲线 `Blueprint.isInside` 并开放单面多 wire 曲线孔（`qq/benz` Cut003），同时将提升包络内零 solid 孤立平面面的 `too-complex` 预算放行（`library2/068` Face008 342 边），3 件 fresh 重转 `import_brep` 净 **−2**（benz 53→52、068 39→38、keys 103→103），census 叠加为 `out/census-058-w16.json/.md`：**503/503 成功分析、0 失败；含 import 331 件、零 import 172 件、`import_brep` 调用 2392 次、`.brp` 资产 3188 个、`sketchOnPlane` 4198**；详见 `docs/analysis/2027-01-02-w16-multiwire-hole-and-face-budget.md`。W16 改动与文档同一次提交推送。W17 已把依赖升级为 `@faicad/faijs-all: ^0.60.0`（实际 `@faicad/faijs` **0.60.0**）、`occt-wasm` **5.33.1**（peer `^5.33.0`），`src/archive-contract.ts` 同步 `FAIJS_PACKAGE_VERSION='0.60.0'` / `OCCT_WASM_PACKAGE_VERSION='5.33.0'`；等价门 `degenerateEdgeCountOf` 接入 5.33 新增 `isDegenerate` 精确标记（与原 `length < 1e-7` 启发式取保守并集，fake/旧 kernel 自动回退），新增 `src/w17-faijs060-occt-methods.test.ts` 实机探针覆盖 6 个新公开内核方法（`isDegenerate`/`shapeTolerance`/`wireEdgesOnFace`/`curveOnSurfaceData`/`interpolateUVCurveOnSurface`/`closestPoints`）并评估其余 5 个为后续 T-M 自由曲面/pcurve 与诊断候选；0.60 下 typecheck/lint/build 通过（build 新落盘 `planegcs.wasm` 508KB）、全量单测 **89 文件 1041 用例全绿**，fresh 冒烟 3 件 W16 样本 `import_brep` 52/38/103 逐项不变且 `library/015`、`library/074` CONVERTED（`library2/015` 4.2MB 在 300s 冒烟上限内超时，历史全量 census 用 1800s 口径，完整 503 census 本轮未重跑）；详见 `docs/analysis/2027-01-02-faijs-060-occt-533-upgrade.md`。W17 改动与文档同一次提交推送。
> **存量统计口径声明**：本文 §4.2–4.4 中未特别注明的对象级账本与 12-28 审计数字仍来自 0.55 时期（`09316dbf` / `out/fcstd-parity-v2-full2/object-scan.json`），用于反映问题结构与源档侧规模；§4.1/§7.5 已更新为 0.58.0 W13 fresh census（503/503 analyzed）；W10 502 口径作为历史对照保留，不可把旧对象级数字直接当作 0.58.0 验收零点。源档侧事实（如源 `Document.xml` 含 Fillet/Chamfer 的 **202 件**产品、Python 代理分布、`Part::Feature` 源对象数）与 faijs 版本无关，仍然有效。
> **定位**：本文总结现状、冻结构成与去冻结方案；既有详细方案见 `docs/plans/2026-12-28-import-brep-reduction-plan.md`、`docs/plans/2026-12-29-static-subelement-edge-lineage-plan.md`、`docs/plans/2026-12-29-p1-8-pocket-hole-parametric-rebuild-plan.md`。0.57 拓扑 API 迁移的专项方案见 `docs/plans/2026-12-31-faijs-topology-api-refactor-plan.md`，faijs 0.57.1 官方拓扑模型说明见 **`C:\my\faijs\docs\topology.zh.md`**。
>
> **0.55 时期 P2 首批记录（历史事实，非当前实现）**：`6134d171`（2026-12-30 20:08，faijs 0.55.2）曾新增 `src/topo-key-witness.ts`，读取 live TopoJournal 角色并发射 `cad.topo('edge', base, role)`，共 5 件产品发 `cad.topo` 34 处（`library/053` 2、`library/074` 2、`qq/65-38` 2、`library2/056` 20、`library2/073` 8），5 件 import 均未变化（`053` 的 2→1 来自更早的 S3 C2 序号见证）；0.55 下 v2 parity MATCH 共 6 个不同样本（`074/053/054/65-38/056` 5 件在 `out/fcstd-parity-dressup/parity.jsonl`，`073` 1 件在 `out/fcstd-parity-dressup-073/parity.jsonl`，已核实该文件 `worst:0`、`rootSetEqual:true`），roundtrip PASS 记录覆盖 `074/053/054/65-38/056` 5 件（`073` 无 roundtrip 记录、未进 `scripts/roundtrip-pass.txt`）。**上述 `src/topo-key-witness.ts`、`topo-lineage` 证据分支、`cad.topo` 与 `to-fcstd` 的 `cad.topo` 支持均已在 0.57 拓扑迁移提交 `cdab5626` 中删除**；当前磁盘上 `out/dressup-*` 与 `out/fcstd-parity-dressup*` 的时间戳均为 `2026-12-30 19:58–20:08`，属 0.55 证据，不能作为 0.57.1 验收依据。
>
> **0.57.0 → 0.57.1 拓扑重构更新记录（2026-12-31，对照 `C:\my\faijs\docs\topology.zh.md`、上游源码、`node_modules/@faicad/faijs@0.57.1` dist 与本仓 `cdab5626`/`c2e5b063` 代码、探针及单测核对）**：
> 1. **旧拓扑账本体系整体移除**：0.57 删除了 `TopoJournal` / `journalOfShape` / `role` / `cad.topo` / `edgeRef` 及 `@faicad/faijs/topology/journal` 子路径。原稿与 12-30 修订版中的“语义 role 提取、`support-table.ts` 二级门禁、`roleIndexKey` 唯一性、嵌套 origin 裸变量”等内容**全部作废**，§6.1、§6.3、§7.1–§7.6 已按 0.57.1 重写。
> 2. **0.57 新模型三层结构**（详见 `topology.zh.md`）：① 当前态选择器（`Selection` / `cad.edges(shape, sel?, opts?)` / `.nth(i, { kernel: 'occt' })`）；② 不可变快照引用 `EntityRef = { shape, kind, ordinal }`（`ordinal` 为该快照 owner 的 **0 基** `getSubShapes` 下标），建模算子的拓扑实体槽直接接收 `EntityRef`；③ 快照间演化 lineage（`lineageOfShape` / `evolutionOf` / `hasEvolutionSupport` / `resolveEntity`）。本仓转换器内部以结构化 `TopoRefExpr` 表示引用，发射时统一渲染为 **`cad.edges(baseVar).nth(ordinal0, { kernel: 'occt' })`**（0.57.1 中返回 `EntityRef`；`.first()/.nth()/.items()` 属位置访问，必须显式 `{ kernel: 'occt' }`，缺失在运行期抛 `E_SELECTOR_KERNEL_REQUIRED`、在 `to-fcstd` 报 `nth-kernel-option-required`）。
> 3. **0.57.0 迁移（`cdab5626`）与 0.57.1 迁移（`c2e5b063`）已落地**：
>    - `cdab5626` 删除 `src/topo-key-witness.ts` 与 `topo-lineage` 分支，新增 `src/topology-ref.ts`/`src/topology-ref.test.ts`；`fillet`/`chamfer`/`shell`/`upTo` 拓扑槽改发 `TopoRefExpr` 并接入 `topologySlotError` 转换期校验；`codegen` 用 `collectTopoRefs`/`rewriteTopoRefBases`/`hoistCallTopoRefs` 做链头重定向与 `__topo_` prelude 提升；`to-fcstd` 支持选择链回放。
>    - `c2e5b063` 适配 faijs 0.57.1：`topology-ref.ts` 渲染/解析强制 `{ kernel: 'occt' }`，旧 `cad.edgeN/faceN/vertexN` 判为 legacy（0.57.1 中 `cad.edgeN/faceN/vertexN` 已移除，调用抛 `E_UNKNOWN_MEMBER`），几何子 Shape 构造迁移到 `occt.edgeN/faceN/vertexN`（仅作为强制几何 Shape 形参的有限例外，见下）；`selectorNeedsOcctKernel` 识别 10 个 OCCT-only `%TYPE` 原子（`BEZIER/BSPLINE/CIRCLE/ELLIPSE/EXTRUSION/HYPERBOLA/OFFSET/OTHER/PARABOLA/REVOLUTION`），stacked-chamfer 等 OCCT-only selector 先发射 `cad.edges(body, selector, { kernel: 'occt' })` 得到显式 `Selection` 再传入槽位；`codegen` G3-1 守卫新增 `containsBareJsExpr(edgesParam)`，避免重定向时漏改锚定 Selection 变量；`to-fcstd` 增加 `nth` kernel 强制校验、`occt.faceN/edgeN/vertexN` 命名空间校验、`cad.edges/faces(base, selector, { kernel: 'occt' })` 选择器查询行与显式 Selection 变量经 `facts.edgeSelections/faceSelections` 回放；3 个 MATCH fixture（`fixtures/gears/MATCH/timing_gear_example/model/Body.faijs`、`fixtures/library2/MATCH/056/model/main.faijs`、`fixtures/library2/MATCH/099/model/Body.faijs`）补 `{ kernel: 'occt' }`。`npm run typecheck`、`npm run lint`、`npm run build` 通过；全量单测 72 文件 900 测试通过；`src/to-fcstd/to-fcstd.test.ts` 集成 50 passed / 63 skipped（本机 freecadcmd 检测不可用）。
> 4. **生成 faijs 代码的拓扑选择纪律（2026-12-31 用户明确口径，新增）**：
>    - 处理拓扑问题时，**可以在转换期/研究阶段用 `faceN/edgeN/vertexN`（0.57.1 位于 `occt` 命名空间）研究 FreeCAD 拓扑序号与 faijs 的对应关系**；**但生成 faijs 代码时应尽量避免使用 `faceN/edgeN/vertexN`，尽量用 `cad` 命名空间的拓扑选择器**（`cad.edges/faces/vertices(base[, selector], { kernel: 'occt' })`、`.nth(i, { kernel: 'occt' })`、`EntityRef` 槽位、经静态证明的 selector 字符串/显式 OCCT `Selection`）来选中同一个面、边或点。
>    - **用途二分（0.57.1 必守）**：拓扑实体槽（`fillet/chamfer.edges`、`shell.openFaces`、`extrude.upTo` 等）**只能**用 cad 选择器/`EntityRef`/经证 selector，禁止几何子 Shape；几何 Shape 形参（`fillSurface.boundary`、`boundary[i].edge`、`supportFace`、Binder 子形状提取）在 0.57.1 公开 API 中只接受几何子 Shape，而 cad 选择器返回 `EntityRef`/`Selection`（无 selector→Shape 的公开转换 API），故这里的 `occt.faceN/edgeN/vertexN` 是**受 API 约束的有限例外**，只作兜底保留、不得扩散到拓扑选边，并作为后续尽量清零/收敛的债务跟踪（§7.1.2）。
> 5. **0.57.1 实证与边界**：
>    - 拓扑实体槽传几何子 Shape 运行期抛 `E_SELECTION_BAD_INPUT`：`fillet(b0, { edges: [occt.edgeN(b0, 1)] })` 实测失败；旧 `cad.edgeN(...)` 在 0.57.1 已因成员移除失败（`E_UNKNOWN_MEMBER`）。
>    - `Selection.nth/first/items` 位置访问必须 `{ kernel: 'occt' }`；含 OCCT-only `%TYPE`（如 `%CIRCLE`）的 selector 同样必须显式 kernel，而拓扑实体槽没有 options 通道，必须先建显式 Selection（`const e = cad.edges(base, '<selector>', { kernel: 'occt' })`）再把 `e` 传入槽位。
>    - `import_brep` 仍拥有 lineage（`op:'import_brep'`、`incoming:0`、`generated.edge.length:12`），`fillet` 作用其上正常建模并记录 incoming lineage——L3′ 导入根可作为后续参数化 dressup 的锚定基座；`EVOLUTION_CAPABILITY` 对 edge 实测仅 `fillet/chamfer/union/shell/translate=true`，`extrude`（含 pad/pocket 内核形态）、`pocket`、`draft`、`offset`、`sweep`、`loft`、`revolve` 为 false；跨快照 `resolveEntity` 对被 `fillet` 消费的边抛 `E_ENTITY_DELETED`，跨 `translate` 的 vertex 抛 `E_EVOLUTION_UNAVAILABLE`。
> 6. **扩批工具与清单现状仍未修，且部分指标在 0.57 失效**：`out/batch-dressup-check.ts` 第 11 行仍内建 `opHistogram.fillet+chamfer>0` 过滤（漏掉源有 dressup 但脚本冻结的约 168 件）、`prevImport` 仍读旧 census、第 24 行统计的 `cad.topo(` 在 0.57 恒为 0（已实测跑 `library/074.FCStd`：`ok:true, imports:0, fillet:1, topo:0`，1.39s 完成）；`scripts/roundtrip-pass.txt` 第 104 行 `../library2/056.FCStd` 仍排在 `069` 后乱序，共 118 个非注释条目。
> 7. **工作区状态**：此前记录在 W0 的 `src/convert.ts` `gateOverrideOut` 与 `src/n2-loft-module-import-e2e.test.ts` 改动已随既有提交落地，不再作为未提交项；当前跟踪文件干净，仍有未跟踪的 `.homegraph/`、`docs/analysis/2026-12-30-python-proxy-usage-analysis.md`、`fixtures/bench/stl-export-map.json` 与本方案文档本身，勿误删或混入无关提交。
> 8. **历次修订沿革**：2026-12-30 曾做过一轮评审修订（修正 `cad.topo` 纯查表机制、`edgeN/edgeRef` 区分、123 件 `productsImportOnlyNoParam` 标签口径、Python 插件 `Curves 27` 与内置余项 `60` 算术、dressup 源扫描 202 件 vs `opHistogram` 34 件、45 件 dressup 独占与 135 长尾交集 28 件等）；这些**数据与统计口径修正全部保留**。2026-12-31 经 0.57.0 迁移后再次按 0.57.1 更新：新增 `occt` 子形状命名空间与 kernel 门控、生成代码优先 cad 拓扑选择器/避免 `faceN/edgeN/vertexN` 原则，并把版本号、时间线、测试与探针口径全部同步到 0.57.1。

---

## 1. 结论摘要

1. **规模已降到 2394 次（0.58.0 W15 census，`out/census-058-w15.json/.md`；503/503 全部成功分析、0 失败）**：**331 件（65.81%）仍含 `cad.import_brep`**，零 import 172 件（34.19%：纯 L1 159、纯 L2 10、无几何 3）；`import_brep` 调用 **2,394 次**、`.brp` 资产 3,190 个、`.contour` 120 个、`sketchOnPlane/createSketch/profile` 4,196/1,966/25；`cad.nurbsCurve` 全量 88 次（W14 新增 87 + W11 既有 1）。相对 0.57.1 基线（343 / 160 / 3,303 / 4,344）：含 import 产品 −12、零 import +12、调用 −909（−27.5%）、资产 −1,154；相对 W14（2,408 / 3,204 / 4,182）：调用 −14、资产 −14、sketchOnPlane +14；相对 W10 502 口径（330 / 172 / 2,652 / 3,461，另有 `qq/飞羽2-4` 旧值 1 import）：调用净 −258，零 import 产品数保持 172（W11–W15 的降调用尚未使新产品整件归零）。互斥分类：`import_brep` 331 / `profile_l2` 10 / `l1_parametric` 159 / `structural_non_geometric` 1 / `non_geometric` 2；分桶：bench 130（15 import）、gears 10（10）、library 93（81）、library2 109（80）、qq 161（145）。
2. **12-30 定向增量零星，P2 首批收益在 0.57.1 已转化为选择链形态（0.55 的 12-30 估算：344 件含 import、约 3,479 次调用，无产品归零）**：P3-2（`library2/044`、`library2/030` 各 −1 次）、S3（`library/053` 2→1，C2 序号见证）与 P1-6（`qq/TWS` 17→16）合计约 −4 次调用。0.55 的 P2 `cad.topo` 发射（5 件 34 处）在 `cdab5626` 中已迁移为 0.57.1 选择链（例如 `fixtures/library2/MATCH/056/model/main.faijs` 现有 3 处 `import_brep`、20 条 `cad.edges(...).nth(..., { kernel: 'occt' })`，由 `__topo_Fillet003_*` prelude 变量承载，0 处 `cad.topo`/`edgeRef`）；实测 0.57.1 下 `library/074` 重转仍为 `imports:0, fillet:1`。**“能发参数化 `fillet` + 选择链”与“整件零 import”之间仍隔着根终端等价门、其他冻结对象与序号锚定域的一致性。**
3. **冻结高度集中（12-28 对象级审计）**：按最近完整对象级扫描（3,395 个 L3′ 对象、305 件产品）重新归类，**Python 代理特征 32.0% + dressup 圆角/倒角 23.7% + 原始 `Part::Feature` 裸几何 15.2% ≈ 71%**；其余为曲面/Binder/基座/抽壳 9.0%、扫掠放样 4.9%、非草图拉伸 3.8% 等。泛化原因标签 `shape-asset` 占约 59%，本质是“缺翻译器/缺静态证明”的默认兜底，不是单一病因。
4. **dressup 在 0.57.1 的机制底座已切换，主线不再是持久 role，而是“当前态选择链 + 转换期序号/几何证明 + 链头重定向”**：
   - 0.57.1 不再提供跨改参稳定的账本 `role`；产物侧选边身份表达为 `cad.edges(baseVar).nth(N-1, { kernel: 'occt' })`（或经证 selector / 显式 OCCT `Selection`；优先 cad 命名空间拓扑选择器，避免生成代码使用 `faceN/edgeN/vertexN`），其参数化正确性靠**转换期静态证明**保证：C1 策略门与漂移守卫 → C2 全序列几何签名见证（证明候选当前序与源 `.brp` 完全一致）→ C3 `edge-remap`/`identity-remap`（映射序号锚点）→ `fallback-l3`（`topo-lineage` 已删除）。
   - **当前实现的三个真实边界**：① `.nth` 固定序号只锚定“当前参数 + 锚定基座快照”，用户改参后 OCCT 枚举序变化仍可能错边（除非锚定不随参数变化的直接 `import_brep` 基座，或改用经证明的几何 selector 字符串，见 §7.1.3 路线 B）；② C3 `retargetable:true` 的序号经 `codegen` `rewriteTopoRefBases` 重定向到 Body 链头后，必须靠转换期等价门与 parity 验证锚定域一致；③ 跨快照 `EntityRef` 演化（`resolveEntity`）受 `EVOLUTION_CAPABILITY` 严格限制（`extrude/pocket/draft/offset/sweep/loft/revolve` 当前 edge evolution 均为 `false`），不能作为普适跨特征引用手段（见 §7.1.3 路线 C）。
5. **彻底摆脱冻结的路线**：① dressup 按 §7.1 的 0.57.1 机制扩批——先完成 W0（0.57.1 基线重测、工具改造与残留清理），再按**源档 dressup 类型实时清单（约 202 件，而非 `opHistogram` 的 34 件）**扩批，同步提升 Binder、Filling 等子元素证明覆盖；② Python 代理重放 + 上游 faijs 布尔/子形状 op 补齐；③ 对源档无特征历史的原始 BREP 做 L2 解析重建 tier（T-A 布尔分解、T-C 解析焊合、T-M 平面面/曲线）；④ 补齐剩余翻译器（sweep/loft 多截面、Filling bspline 见证、Extrusion shell、Thickness/Offset、MultiTransform、Pocket/Hole 残差、sketch 多岛）；⑤ 上游 faijs 补齐演化 lineage 覆盖（`EVOLUTION_CAPABILITY`）、NURBS 曲面/曲线构造与选择/子形状能力，并把等价门从“bspline 一律拒收”升级为结构化见证；⑥ 对真正无构造信息的残差（网格/空 Links compound/未知 proxy）按 AGENTS.md 以 L3′ 合法落地，不设 block 终态。
6. **验收主指标**：产品级零 `import_brep` 产品数（主）+ 调用数（辅，剔除鞋模）；全量 503 件 fresh census + FreeCAD v2 parity 相对同代码 HEAD 基线不回退、任何产品 import 调用不上升、结论转换期静态判定；0.57.1 迁移后首先保证 `roundtrip-pass.txt` 既有 118 条与既有 MATCH fixture 不回退。

---

## 2. 数据口径与基线

| 口径 | 内容 | 用途/边界 |
|---|---|---|
| **当前代码与 faijs 版本** | 本仓 HEAD `c2e5b063`（2026-12-31）；`node_modules/@faicad/faijs` 实测 `0.57.1`；上游 npm 最新 `0.57.1` | **当前转换行为以 0.57.1 为准**；旧 `cad.topo`/journal 行为只作历史对照；旧 `cad.edgeN/faceN/vertexN` 在 0.57.1 已移除 |
| 脚本级全量 fresh census（0.55 存量基线） | `out/p3-1-closure/script-census.json`（`09316dbf`，503 件全部现场重转） | 最近一份**全量**脚本级基线；反映 0.55 时的产品级 import/参数化构成。`scripts/faijs-script-census.mjs:124–125` 在 0.57.1 已把 `edges/faces/vertices/nth/first/unique/compound` 列入 `UTILITY_OPS`，选择链不会被误算为 `hasPrimitiveModelingOp`，该口径在 0.57.1 仍适用 |
| 全量 parity ledger（0.55 存量基线） | `out/p3-1-closure/parity/run/rows.jsonl`（503 件） | 对象账本分桶（native/rebuilt/l3Prime）与 gateSummary；不含逐对象 reason 文本 |
| 对象级严格归档审计（12-28） | `out/fcstd-parity-v2-full2/object-scan.json`（468 件归档，3,395 个 L3′ 对象）、`import-brep-audit.json`（304 件含 import 的 MATCH 归档，3,393 个 L3′ 对象） | 最近一次完整对象级 type/reason / 产品类别覆盖；时间早于 P1/P3 与 0.57.1 迁移，绝对值此后有变化，相对结构仍可代表基本面 |
| 0.57.1 迁移已验证范围（`c2e5b063`，2026-12-31） | 依赖与包锁升至 `@faicad/faijs-all`/`@faicad/faijs` `0.57.1`、`FAIJS_PACKAGE_VERSION` 改 `0.57.1`；`topology-ref.ts` 强制 `{ kernel: 'occt' }`、区分旧 `cad.edgeN/faceN/vertexN`（legacy）与 `occt.*` 几何子 Shape、新增 `selectorNeedsOcctKernel`；`static-subelement-resolver`/`feature-translate` 几何形参迁 `occt.*`；stacked-chamfer OCCT-only selector 显式 Selection 且 `codegen` 补 `containsBareJsExpr` 守卫；`to-fcstd` 支持 kernel/命名空间/选择器查询行与 Selection 变量回放；3 个 MATCH fixture 补 kernel 选项；`typecheck`/`lint`/`build` 通过、全量单测 72 文件 900 测试通过 | **只证明编译、静态检查、全量单测通过与 3 个 fixture 已改写**；`c2e5b063` 未附全量 roundtrip 或 503 件 fresh parity 重跑报告，不能据此宣称全量 MATCH 不变；`to-fcstd.test.ts` 集成 50 passed / 63 skipped（本机 freecadcmd 检测不可用） |
| 12-30 增量（0.55 时期） | 各提交对应文档与 commit 记录（P3-2、S2/S3、P1-6、P1-8 续作、P2 `6134d171`） | 只对定向样本验证；`out/fcstd-parity-dressup/parity.jsonl`（5 件）与 `out/fcstd-parity-dressup-073/parity.jsonl`（1 件）均为 0.55 结果 |
| 源档 dressup 类型扫描（与版本无关） | 只读 503 件源 FCStd 的 `Document.xml` 中 `Object type`（脚本 `out/review-count-dressup.mjs`），对照 `09316dbf` census 的 import 标记 | 源档含 `PartDesign::Fillet/Chamfer` 或 `Part::Fillet/Chamfer` 的产品 **202 件**，其中 `09316dbf` 含 import **200 件**；而 `script-census.json` `opHistogram.fillet+chamfer>0` 仅 **34 件**。源类型清单仍是 dressup 去冻结扩批集合的正确来源（其中“当前仍含 import”的子集以 0.57.1 重测为准） |

> 说明：下文出现“当前/最新全量数字”且未特别标注 0.57.1 的，均指 `09316dbf` 的 0.55 全量基线；W0 完成后应以新落盘的 0.57.1 全量 fresh census 与 `rows.jsonl` 更新 §1、§4、§5.4、§7.5。

---

## 3. 目前进展

### 3.1 全量稳定性与判定（0.55 基线）

- P3-1 收口（0.55）：503/503 `converted+ran`，`notConverted=0`、`timeouts=0`。
- FreeCAD 26.3.0 v2 判定（0.55）：**MATCH 497 / NEAR 4 / MISMATCH 1 / 无 v2 真值 1**。
  - MISMATCH 1：`library2/017`（Group003 bbox size 相对差 0.00262）——12-30 `36b273e7` 修掉 `App::Link` `LinkTransform=false` 变换二次合成后 **已转 MATCH**，故 0.55 估算口径为 **MATCH 498 / NEAR 4 / MISMATCH 0 / 无 truth 1**。
  - NEAR 4：`library/072`、`library2/057`、`library2/102`、`library2/105`（worst 1.2e-5–8.7e-5，均为对象层级 native、无 `import_brep` 依赖的既有数值残余）。
  - `library2/089` truth 阶段失败，SOURCE-GAP 口径，不计成功。
- **0.57.1 待验证项**：上述 MATCH/NEAR 分布在 `cdab5626` → `c2e5b063` 拓扑引用改写 + 0.57.1 内核下是否完全保持，需 W0 全量重跑确认（尤其 3 个被改写 fixture 与 dressup 集中的 MATCH 样本；`c2e5b063` 已补 kernel 选项）。

### 3.2 已落地能力（12-28 → 12-31）

| 方向 | 落地内容 | 代表性效果 |
|---|---|---|
| 等价门与排练基础设施 | P0 `rehearse-calls` 转换期排练门；`equivalence-gate` 同核证书；`GATE_SOLID_SOURCE_BUDGET_CHARS=1.5MB` 超预算静态 pre-freeze；gate witness probe（内部链头 identity alias + 全序列签名） | `library2/068` 12.3min→146s；`library/053` L3 4→3 / import 2→1 |
| P1-1 Mirrored | 去掉 `mirrored-frozen` 无条件早退，`gap` 走 `frozenShapeFallback` | `qq/qiuwang` 等转 MATCH；部分对象降为 native |
| P1-2 Draft Clone / Array | Draft `_Clone` 参数化（`cad.clone`/place/scale） | `library/015` import 39→37 阶段效果 |
| P1-3 Thickness | `PartDesign/Part::Thickness` → `cad.shell` | 覆盖 Thickness 对象族 |
| P1-4 Pipe/Loft | `Additive/SubtractivePipe`、`Additive/SubtractiveLoft` 解冻（前有 P0 排练门）；12-30 补 pipe spine 回退原因 | 真实样本逐条 parity |
| P1-5 Surface::Filling | `cad.fillSurface` + structural-witness 门；子元素走 `StaticSubelementVerdict`（几何 Shape 形参；优先 cad 选择器，受 API 约束例外用 `occt.edgeN/faceN/vertexN`） | 直接导入边可证者 native；bspline 边界仍 fail-closed |
| P1-6 FeatureBase/Binder | FeatureBase → `cad.clone`；S2 Binder 整对象/单子元素/多 Support compound/MakeFace 同核证明；P1-6 不可达 Body 模块剪枝 | `library/094` 19→17、`library2/019` 7→6、`library2/093` 6→5；`qq/TWS` 17→16；根 Binder 多为 bspline 面或多面，产品级收益有限 |
| P1-7 Extrusion | 纯 wire 基座 `Part::Extrusion` → `sketchOnPlane` + extrude | `library/015` 55→39 阶段效果 |
| P1-8 Pocket/Hole | 转换期刀体 `AddSubShape`/派生 `cut(base,result)` 重建；Hole translator；斜向 ThroughAll Pocket；H5 Hole001 预算 1200→4000 | Hole `shape-asset` 26→1；目标样本 import 合计 69→57（−12），4 产品归零 |
| P1-9 Sketch | ellipse 闭环→`cad.profile`；多轮廓开放 wire 重建；bspline 节点序列化修复 | 16 个目标产品合计 −21 次 import |
| P3-1 平面 wire | 平面 `Part::Feature` wire/compound-of-wires → `cad.sketchOnPlane(as:'wire')`（L2） | 全库调用 −3,499（−50.4%） |
| P3-2 T-A 多实体 | 有界 compound 逐子体预算放行 | `library2/044` 3→2、`library2/030` 32→31 |
| 静态子元素 S0–S3 → P2（`6134d171`，0.55 历史） | S0 离线 ElementMap；S1b 参数化全序列序号见证；S2 曲线感知 edge identity + Binder；S3 统一 dressup 边裁决器；P2 曾短暂上线 `topo-lineage`/`cad.topo` | 0.55 下 `cad.topo` 5 件 34 处、import 均不变；roundtrip PASS 5 件、v2 MATCH 6 个不同样本；`roundtrip-pass.txt` 新增 `../library2/056.FCStd`（乱序未修）与 `../qq/65-38.FCStd` |
| **0.57/0.57.1 拓扑迁移（`cdab5626` → `c2e5b063`，当前实现）** | `cdab5626` 删除旧拓扑账本与 `topo-lineage`，新增 `TopoRefExpr`/`topologySlotError`/`collectTopoRefs`/`rewriteTopoRefBases`/`hoistCallTopoRefs` 并接入 `to-fcstd`；`c2e5b063` 升至 0.57.1，`renderTopoRef` 发射 `cad.edges(baseVar).nth(idx0, { kernel: 'occt' })`，`cad.edgeN/faceN/vertexN` 退场、几何 Shape 构造迁至 `occt.edgeN/faceN/vertexN`（仅限几何形参例外），OCCT-only selector 显式 Selection、G3-1 锚定变量守卫、`to-fcstd` kernel/命名空间/Selection 回放 | 拓扑槽不再出现 `cad.edgeN`/`cad.topo`；全量单测 72 文件 900 测试通过；3 个 MATCH fixture 已补 kernel 选项；全量 census/parity/roundtrip 尚未在 0.57.1 重跑 |
| 根因/导出修复 | `candidate-root-brep` keep 注入与模块 passthrough；`codegen` Link 变换静态合成；purity E1 按语句文本去重 | 8 件根缺失样本转 MATCH；`library2/017`、`qq/齿轮` 等修复 |

### 3.3 12-31（0.57.1）后的格局判断

- 翻译器与静态证明能力已覆盖大部分对象类型，但**产品级 `cad.import_brep` 计数仍由 Body 根终端等价门裁决**：若根链因数值差、bspline 敏感曲面或其他上游冻结被拒，内部已译出的 Hole/Pocket/Binder 会被模块 DCE 裁掉，产物 import 不下降。
- 0.57.1 迁移解决了“旧拓扑 API 在 faijs 0.57.1 中不存在、必须换用实体选择链”的生存问题，**顺带消除了 `topo-key-witness` 账本缺失/`noTracking`/嵌套 origin 不可表达的一整类限制**——因为现在 dressup 不再向 faijs 索要 role 表，而是直接对 Shape 快照做 `cad.edges(base).nth(k, { kernel: 'occt' })` 求值。
- 但这不等于 dressup 问题自动解决：
  1. C1 策略门（`chained-dressup`、`transformed-base`、`non-partdesign-base`、`on-subtractive-base` 等）在缺乏 C2 全序列见证放行时依然拦截链式/变换基座 dressup；
  2. C3 兜底（`edge-remap`/`identity-remap`）发 `retargetable:true` 的选择链，序号映射与链头重定向是否正确最终仍由转换期等价门裁决；
  3. 选择链的固定 `.nth(k, { kernel: 'occt' })` 在**用户改参**后的语义稳定性仍取决于锚定基座是否为固定 `import_brep`（或 C2 证明 + 改参不变的假设）——0.57.1 没有旧 `role` 替我们做跨改参身份保持，语义稳定性要么靠源参数化重建保证，要么靠几何 selector 字符串（§7.1.3 路线 B）补足。下一阶段按 §7.6 的 W0 → W1–W4 推进，而不是回到已删除的 `cad.topo`。

---

## 4. 还有多少地方依赖 `import_brep`

> 本节 4.1 已更新为 **0.58.0 / W15（2027-01-02）** census（503/503 成功分析、0 失败，W14 全量 + 3 件 W15 重跑叠加，见下；W10 502 口径表保留作对照）；4.2–4.4 数字仍为 `09316dbf`（0.55）及 12-30 定向记录。

### 4.1 脚本级（0.58.0 W15 census，503/503 成功分析；对比 0.57.1、W14、W10 与 0.55）

**当前 W15 结果（`out/census-058-w15.json/.md`）**：W14 聚合（`out/census-058-w14.json`，503 行、0 失败）叠加当前工作树 3 个 W15 受影响产品（`qq/benz`、`qq/keys`、`library2/068`）的 fresh 重跑；`analyzed=503, failed=0`。指标：含 import **331（65.81%）** / 零 import **172（34.19%；纯 L1 159、纯 L2 10、无几何 3）** / `import_brep` 调用 **2,394** / `.brp` 资产 **3,190** / `.contour` 120 / `sketchOnPlane=4,196`、`createSketch=1,966`、`profile=25` / `nurbsCurve=88`；其他：含 profile 产品 15、含 sketchOnPlane 产品 92、含 L2 产品 136、含 createSketch 产品 334。相对 0.57.1：调用 −909（−27.5%）、资产 −1,154、含 import 产品 −12、零 import +12；相对 W14：调用 2,408→2,394（−14）、资产 3,204→3,190（−14）、sketchOnPlane 4,182→4,196（+14）；相对 W10 502 口径：调用 2,652→2,394（净 −258）。

**W10 历史对照（`out/census-058-w10.json/.md`，8 分片 fresh 重转，503 行中 `analyzed=502, failed=1`，失败项 `qq/飞羽2-4.FCStd` 30min 超时，已由 §7.6 P0 修复）**：失败项为 `qq/飞羽2-4.FCStd`：`--timeout 1800` 下 30 分钟超时（`worker failed code=null`）；0.57.1 基线中该件为 `CONVERTED`、1 次 import / 3 个 `.brp` 资产。本轮独立重试（另起 `--timeout 3600`）未获得有效结果、已终止，暂不计入指标。0.57.1 旧基线见 `out/census-057-baseline.json/.md`（503/503）；0.55 历史见 `09316dbf`/`out/p3-1-closure/script-census.json`。

| 指标 | 0.58.0 W10 数值（502 analyzed） | 0.58.0 占比 | 0.57.1 数值（503） | 0.55 数值（对比） |
|---|---:|---:|---:|---:|
| 含 `cad.import_brep` 产品 | 330 | 65.74% | 343 | 344（68.39%） |
| 零 import 产品 | 172 | 34.26% | 160 | 159（31.61%） |
| — 纯 L1 参数化（无 import、无 L2、有建模 op） | 159 | 31.67% | 148 | 146（29.03%） |
| — 纯 L2（无 import、有 profile/sketchOnPlane/contour） | 10 | 1.99% | 9 | 10（1.99%） |
| — 无几何/结构性产品（`non_geometric` 2 + `structural_non_geometric` 1） | 3 | 0.60% | 3 | 3（0.60%） |
| 仅 import 主导（`hasImportBrep && !hasCreateSketch && !hasL2`，见下注） | 112 | 22.31% | 127 | 123（24.45%） |
| `import_brep` + `createSketch`/L2 混合 | 218 | 43.43% | 216 | 221（43.94%） |
| `cad.import_brep` 调用总数 | 2,652 | — | 3,303 | 3,483 |
| `.brp` 资产数 | 3,461 | — | 4,344 | 4,599 |
| `cad.sketchOnPlane` / `cad.createSketch` / `cad.profile` 调用 | 4,182 / 1,966 / 25 | — | 4,153 / 1,774 / 24 | 4,124 / 1,806 / 26 |
| `assets/*.contour.json` | 120 | — | 120 | 127 |

- 其他 0.58.0 W10 指标（502 analyzed）：含 profile 产品 15、含 sketchOnPlane 产品 92、含 L2 产品 136、含 createSketch 产品 334；互斥分类 `import_brep` 330 / `profile_l2` 10 / `l1_parametric` 159 / `structural_non_geometric` 1 / `non_geometric` 2。
- 0.57.1→0.58.0 W10 变化（已分析样本口径，注意少 1 件超时样本）：含 import 产品 343→330（−13）、零 import 160→172（+12）、纯 L1 148→159（+11）、纯 L2 9→10（+1）、`import_brep` 调用 3,303→2,652（−651，−19.7%）、`.brp` 资产 4,344→3,461（−883）、`sketchOnPlane` +29、`createSketch` +192、`profile` +1、`contour` 持平。W6–W10（CompoundFilter/Draft Array/PathArray/ArchSectionPlane/Tube/ArchComponent/ArchPanel 等）与 0.58.0 升级是本区间主要变化；无回退产品级净增。
- 分桶（0.58.0 W10，502 analyzed）：bench 130（15 含 import / 纯 L1 111 / 纯 L2 4）、gears 10（10/0/0）、library 93（81/12/0）、library2 109（80/25/2）、qq 160（144/11/4）；qq 另有 1 件 `qq/飞羽2-4` 超时未计入。
- 路径异常提示：`qq/飞羽2-4.FCStd` 在 0.58.0/W10 下 30 分钟超时，而 0.57.1 基线 <300s 成功；后续需单独排查（当前不掩盖、不沿用旧行）。**2027-01-02 已定位并静态修复（见 §7.6 末尾 P0 修复记录）：不再 30min 超时，实测 ~3–4s `ok`；下方 W10 统计仍为修复前快照，待后续全量 census 刷新。**
- 交叉校验（历史，0.57.1 基线）：该基线 fresh census 的 202 行与 W1 202 件 `imports` 逐件 diff=0（`out/verify-census-w1.mjs`），`qq/混合吊坠.FCStd` 在 HEAD/W1/fresh census 均为 3。

> **127 / 216 分类口径注（`scripts/faijs-script-census.mjs:377` 与源档实查）**：`productsImportOnlyNoParam` 的判定只是 `hasImportBrep && !hasCreateSketch && !hasL2`，**并不排除 `box`/`union`/`fillet` 等无草图建模 op**（0.55 的 123 件中有 **20 件** `hasPrimitiveModelingOp=true`），因此不能标注为“无任何 L1/L2 的全裸导入”。同样，**脚本输出以 import 为主 ≠ 源档无特征历史**：0.55 实查这 123 件源 `Document.xml`，**114 件源档含 PartDesign 特征 / Python 代理 / `Part` 拉伸扫掠圆角等非裸几何对象**（仅至多 9 件接近纯 raw 源），它们是把特征全部跑成了 L3′ 的结果。源档“无特征历史裸 BREP”应按源对象类型统计（参考 §5.1 `Part::Feature` 口径）。216 对应 `hasImportBrep && (hasCreateSketch || hasL2)`；0.57.1 的 census 脚本已把 `edges/faces/vertices/nth/...` 加入 `UTILITY_OPS`，所以纯选择链不会让 `hasPrimitiveModelingOp` 变成 true。

对比 12-28 基线（493 件共有子集，剔除 gears 10，0.55）：含 import 产品 329→344→343（+5 → −1）；调用 6,948→3,449→3,303（−50.4% → −4.2%）；`.brp` 7,945→4,564→4,344；`sketchOnPlane` 562→4,118→4,153。

### 4.2 对象账本（503 件，`09316dbf` `rows.jsonl`，0.55）

| 指标 | 数值 | 说明 |
|---|---:|---|
| 登记对象总数 | 24,984 | — |
| L3′ 对象 | 4,599 | 占 18.4%；数值上与脚本侧 `.brp` 资产数（4,599）相同（非一一对应恒等式） |
| native | 7,371 | — |
| rebuilt | 4,116 | L2 解析重建，不计 L1 |
| gateSummary：targets / certified / fallback / internal / unproven | 5,564 / 1,860 / 1,074 / 2,630 / 0 | unproven=0 |

按产品 L3′ 数量分布：**0 个 158 件；1–3 个 135 件；4–10 个 108 件；11–50 个 84 件；51+ 个 18 件**。

> 口径说明（已用 `rows.jsonl` 逐项复核）：① `native 7,371 + rebuilt 4,116 + L3′ 4,599 = 16,086 < 登记对象 24,984`，差额为 datum/结构保留/非几何落地对象；`gateSummary.certified`（1,860）是根/目标等价门桶，不等于账本 `native`（7,371）。② **账本 L3′=0（158 件）与脚本零 `import_brep`（159 件）相差 1 件**，源于账本对象与最终模型模块中实际保留的 `cad.import_brep` 语句之间的 DCE/裁剪差异。③ 135 件“近零长尾”不等同于“只差 dressup”（见 §7.3 阶段 1）。

### 4.3 调用集中度与头部产品（0.55 基线）

- 调用集中度：top1 5.6%、top5 22.2%、top10 36.2%、top20 51.2%（鞋模已在 P3-1 降至 2 次）。
- Top 20：`qq/keys` 194、`qq/BUICK` 183、`library2/089` 139、`qq/devsurface` 131、`library2/005` 125、`qq/百花缭乱` 118、`qq/buick022` 103、`library2/059` 95、`library/014` 88、`qq/benz` 84、`qq/devre` 69、`library/029` 68、`library/092` 62、`library/093` 62、`library2/001` 51、`library2/068` 48、`library2/018` 46、`qq/testaglin` 44、`library/020` 38、`qq/智能红外探测仪原型` 35。
- 头部产品以自由曲面/多实体/复杂草图为主（keys、BUICK、devsurface、benz、百花缭乱、092/093 等），是 P3 L2 重建和上游曲面能力的核心战场。

### 4.4 12-30 定向增量与 12-31 0.57/0.57.1 迁移

| 提交/项 | 产品 | import_brep 变化与说明 |
|---|---|---|
| P3-2 T-A compound | `library2/044` | 3 → 2（−1，0.55） |
| P3-2 T-A compound | `library2/030` | 32 → 31（−1，0.55） |
| S3/P2 矩阵内部基座见证 | `library/053` | 2 → 1（−1，0.55，C2 序号见证） |
| P1-6 多 Support Binder 展开 | `qq/TWS` | 17 → 16（−1，0.55） |
| P1-8 H5 Hole001 预算放宽 | `qq/H5功放` | 9 → 9（对象 shape-asset→rebuilt，import 不变） |
| P2 `6134d171`（0.55 历史） | `cad.topo` 5 件：`library/053`(2)、`library/074`(2)、`qq/65-38`(2)、`library2/056`(20)、`library2/073`(8) | 5 件 import 均不变（`056` 3→3、`073` 4→4 等）；0.55 roundtrip PASS 5 件（不含 `073`）、v2 MATCH 6 个不同样本 |
| **0.57→0.57.1 迁移 `cdab5626` → `c2e5b063`（12-31）** | `cdab5626` 改写 `gears/timing_gear_example`（`import_brep=1`、选择链 1 条）、`library2/056`（`import_brep=3`、选择链 20 条）、`library2/099`（`import_brep=0`、选择链 8 条）3 个 MATCH fixture；`c2e5b063` 为这 3 个 fixture 的选择链补 `{ kernel: 'occt' }`，并把旧 `cad.faceN/edgeN/vertexN` 迁移为 `occt.*` 有限例外或 cad 选择器；另实测重转 `library/074` 为 `imports:0, fillet:1` | 迁移本身**不以降低 import 为目标**，而是保持拓扑引用在 0.57.1 可用；全量 import 变化与 MATCH 保持情况待 W0 重测 |

---

## 5. 冻结构成分析（各类情况占比）

### 5.1 对象级根因大类（12-28 严格对象扫描，3,395 个 L3′ 对象 / 305 件产品）

| 冻结类别 | 对象数 | 占 L3′ 对象 | 涉及产品 | 仅含该类可整件归零 | 主要类型 |
|---|---:|---:|---:|---:|---|
| Python 代理特征 | 1,085 | **32.0%** | 102 | 18 | `Part::FeaturePython` 1,043、`App::FeaturePython` 26、`Part::Part2DObjectPython` 15 |
| 圆角/倒角/边链 dressup | 805 | **23.7%** | 180 | 45 | `PartDesign::Fillet` 552、`PartDesign::Chamfer` 118、`Part::Fillet` 111、`Part::Chamfer` 24 |
| 原始 `Part::Feature`/裸几何 | 516 | **15.2%** | 74 | 14 | `Part::Feature` 511、`Part::Face` 5 |
| 曲面/Binder/基座/抽壳 | 305 | 9.0% | 83 | 3 | `Surface::Filling` 86、`FeatureBase` 72、`SubShapeBinder` 53、`Thickness` 32 |
| 扫掠/放样/管 | 165 | 4.9% | 83 | 10 | `Part::Sweep` 49、`AdditivePipe` 33、`AdditiveLoft` 28、`Part::Loft` 20 |
| 非草图拉伸 `Part::Extrusion` | 128 | 3.8% | 33 | 0 | 非草图基座 / shell |
| 其他 | 108 | 3.2% | 65 | 6 | `Pad` 23、`Boolean` 9、`Torus` 8、`Draft` 7 等 |
| 阵列/镜像/变换基座 | 80 | 2.4% | 59 | 8 | `Mirrored` 49、`PolarPattern` 13、`MultiTransform` 13、`LinearPattern` 4 |
| 草图回退 | 64 | 1.9% | 32 | 0 | `Sketcher::SketchObject` |
| `Part::Compound` | 60 | 1.8% | 9 | 0 | `Links` 为空、成员仅存冻结 Shape |
| Pocket/Hole | 57 | 1.7% | 32 | 5 | `Pocket` 31、`Hole` 26 |
| Offset/Scale | 22 | 0.6% | 12 | 0 | `Part::Offset` 14、`Part::Scale` 8 |

> 口径说明：本表基于 12-28 对象扫描，**早于 P1、P3、S2/S3 与 0.57.1 迁移**。三类主要构成（Python 代理、dressup、裸几何）的相对地位仍可代表基本面，但精确占比需在 0.57.1 基线重测后刷新。

### 5.2 冻结原因标签 Top（12-28 审计，3,393 个对象）

| 原因标签 | 对象数 | 占比 | 解读 |
|---|---:|---:|---|
| `shape-asset`（泛化，无专属 reason） | 2,012 | 59.3% | 缺专属翻译器/静态证明时的默认兜底 |
| `shape-asset: chained-dressup fallback` | 275 | 8.1% | 链式圆角/倒角（dressup 作基座） |
| `shape-asset: draft-array-frozen` | 106 | 3.1% | Draft Array 有落盘 Shape 时故意冻结 |
| `shape-asset: extrusion-non-sketch-base` | 74 | 2.2% | 非草图基座 Extrusion |
| `fillet-edge-lineage-unresolvable: unstable-chain` | 65 | 1.9% | 边链不稳（12-28 旧文案；当前代码实际串为 `<kind>-edge-lineage-unresolvable: ...`） |
| `shape-asset: compound-missing-members` | 60 | 1.8% | Compound 成员引用为空 |
| `shape-asset: mirrored-frozen` | 49 | 1.4% | Mirrored 无条件冻结（P1-1 已部分解除） |
| `shape-asset: sweep-nonreplay-input` | 33 | 1.0% | sweep 不可重放输入 |
| `shape-asset: sketch-fallback(sketch-open-chain-broken)` | 32 | 0.9% | 草图开链/多岛（P1-9 已部分解除） |
| `shape-asset: fillet-non-edge-sub fallback` | 29 | 0.9% | 非边子元素选择 |
| `fillet-edge-lineage: chain replay fuse failed` | 29 | 0.9% | 链重放 fuse 失败（12-28 旧标签） |
| `fillet-non-partdesign-base:Part::Fillet fallback` | 28 | 0.8% | 非 PartDesign 基座 |
| `fillet-edge-lineage: replay domain drift` | 25 | 0.7% | 重放边域漂移（12-28 旧标签） |
| `fillet-transformed-base:PolarPattern fallback` | 23 | 0.7% | 变换基座 |
| `extrusion-shell` | 20 | 0.6% | 开口壳拉伸 |
| `pocket-face-profile-addsubshape` | 19 | 0.6% | Pocket 依赖冻结 AddSubShape（P1-8 已大部收口） |

> 注：本表是 12-28 审计落盘的历史字符串快照；0.57.1 当前代码实际产出的失败串以 §7.6 W2 列出的源码精确字符串为准。

### 5.3 Python 代理细项（全量 503 件源档重新扫描，2026-12-30；源事实不受 0.57.1 影响）

全量扫描（`out/status-1230-python-proxy-scan.mjs` / `out/status-1230-python-proxy-scan.json`）：142 件产品含 Python 代理（其中 140 件在 0.55 含 `import_brep`），共 1,843 个代理对象；**FreeCAD 内置模块代理 1,542 个（83.7%，124 件产品），外部插件代理 301 个（16.3%，32 件产品）**。内置代理必须读懂 FreeCAD 源码做对等翻译；插件代理不属于 FreeCAD 自带功能对等范围，按需另行适配或保留 L3′。完整逐代理源码分析见 `docs/analysis/2026-12-30-python-proxy-usage-analysis.md`。

| 代理/分组 | 对象 / 产品 | 归属 | 说明 |
|---|---:|---|---|
| `CompoundTools.CompoundFilter._CompoundFilter` | 498 / 25 | 内置 Part | 全部 `FilterType='specific items'`；子形状过滤后 `makeCompound` |
| `draftobjects.clone.Clone` + `Draft._Clone` | 139+130 / 10+26 | 内置 Draft | `Fuse=false` 时 compound，`Scale`/Placement |
| `draftobjects.bspline.BSpline` | 135 / 11 | 内置 Draft | `BSplineCurve.interpolate` 插值曲线（全 `Closed=false`），需 faijs 曲线构造 API 或 L2 |
| `BOPTools.SplitFeatures.FeatureSlice` | 73 / 30 | 内置 Part/BOPTools | 全 `Mode='Split'` → `SplitAPI.slice` |
| `BOPTools.SplitFeatures.FeatureBooleanFragments` | 48 / 15 | 内置 Part/BOPTools | 全 `Mode='Standard'` → `SplitAPI.booleanFragments` |
| `BOPTools.JoinFeatures.FeatureConnect` | 70 / 17 | 内置 Part/BOPTools | 全 `Refine=true` → `JoinAPI.connect` + removeSplitter |
| `draftobjects.wire.Wire` + `Draft._Wire` | 72+7 / 17+3 | 内置 Draft | 轮廓/折线/闭合面，可优先 L2 `profile` |
| `draftobjects.array.Array` + `Draft._Array` | 72+67 / 13+26 | 内置 Draft | 实际仅 ortho 108 / polar 31，`Fuse=true` 17 |
| `ArchMaterial` + `_ArchMaterialContainer` | 37+8 / 8+8 | 内置 BIM | 纯材质元数据，无几何 |
| `draftobjects.patharray.PathArray` | 35 / 5 | 内置 Draft | 沿路径布置 |
| `ArchSectionPlane._SectionPlane` | 26 / 5 | 内置 BIM | 辅助剖切平面 |
| `ShapeString` 新旧别名 | 18+23 / 9+5 | 内置 Draft | FreeType `makeWireString` 字形轮廓，需上游文字 API 或 L2 |
| `InvoluteGearFeature._InvoluteGear` | 21 / 1 | 内置 PartDesign | 渐开线齿轮线框（C++ `fcgear` 生成） |
| `SprocketFeature.Sprocket` | 1 / 1 | 内置 PartDesign | 链轮轮廓，源码在 `../FreeCAD/src/Mod/PartDesign/SprocketFeature.py` |
| `BasicShapes.Shapes.TubeFeature` | 2 / 2 | 内置 Part | 空心圆柱，源码在 `../FreeCAD/src/Mod/Part/BasicShapes/Shapes.py` |
| 其余内置 | **60**（精确余项 `1,542−1,482`） | 内置 Draft/BIM/Part | 表内前列具名内置行对象数合计 1,482 |
| 外部插件（A2plus `174+21+21`=216、FastenersCmd 34、Curves **27**、FCGear 19、SheetMetal 3、PEMInserts 2） | **301** / 32 | 插件（非内置） | `216+34+27+19+3+2=301`；`PEMInserts` 不含在 `FastenersCmd` 34 内；`freecad.gears`/`freecad.Curves` 不在 `../FreeCAD/src/Mod` |

> 数据核对（`out/status-1230-python-proxy-scan.json` 的 59 类 `proxies`）：合计 1,843 = 外部 301 + 内置 1,542。BOPTools 新三件（`FeatureSlice` 73 + `FeatureBooleanFragments` 48 + `FeatureConnect` 70）合计 **191** 对象。

### 5.4 产品级类别覆盖与反事实上限（12-28 审计，304 件严格归档 import 产品）

| 类别 | 涉及产品数 | 占 304 | 仅含该类可整件归零（exclusive） |
|---|---:|---:|---:|
| dressup | 180 | 59.2% | 45 |
| python_other | 88 | 28.9% | 16 |
| sweep_loft | 85 | 28.0% | 10 |
| binder_surface_misc | 78 | 25.7% | 4 |
| part_feature | 74 | 24.3% | 12 |
| pattern_mirror | 59 | 19.4% | 8 |
| other | 52 | 17.1% | 6 |
| extrusion | 33 | 10.9% | 0 |
| thickness | 32 | 10.5% | 2 |
| sketch | 32 | 10.5% | 0 |
| draft_array | 29 | 9.5% | 1 |
| pocket | 19 | 6.3% | 1 |
| offset | 11 | 3.6% | 0 |
| compound | 9 | 3.0% | 0 |

累计反事实上限（12-28 口径，`projectedZeroImport` 基数 = 468 件归档中 164 件零 import + 新增归零数）：

| 假设解决的类别 | 304 件中整件归零 | 全库 493 粗估零 import |
|---|---:|---:|
| 仅 `dressup` | 45 | 209 |
| `dressup + thickness + pattern_mirror` | 71 | 235 |
| 再加 `sweep_loft` | 94 | 258 |
| 再加 `draft_array` | 98 | 262 |
| 再加 `pocket/offset/compound/extrusion/sketch` | 114 | 278 |
| 再加 `binder_surface_misc + other`（排除 raw `Part::Feature`/Python 后的全部） | 171 | 335 |
| 全部类别（含 raw 与 Python，不现实） | 304 | 468/493（另 25 件现场转换另算） |

要点：① **只靠翻译器修修补补，上限约 278–335/493；再往上必须解决 raw `Part::Feature` 与 Python 代理**。② 跨时间拼接需小心：按 493 共有子集（10 件 gears 在 0.55 全部含 import），零 import 产品从 12-28 的 **164** 变为 `09316dbf` 的 **159**（净 −5）。因此 12-28 的 exclusive 数**不能无条件当作当前还能净增的产品数**（实测 dressup-only 这 45 件在 `09316dbf` 仍全部含 import、0 件提前归零；0.57.1 下是否仍全部含 import 待 W0 重测确认）。

---

## 6. 关键根因与瓶颈

### 6.1 dressup 子元素引用在 0.57.1 的现状与边界

源侧定位不变：FreeCAD 特征属性（`Base` + `EdgeN` 或 `Part::Fillet`/`Part::Chamfer` 的 `FilletEdges`）给出 1 基 `EdgeN` 序号，权威参考为源特征保存态 `.brp`（同核 `TopExp::MapShapes` 枚举序）。

**0.57.1 当前实现的真实裁决与发射链**（已核对 `src/dressup-edge-verdict.ts` 全文与 `src/feature-translate.ts`）：

1. **裁决顺序（`adjudicateDressupEdges`，`src/dressup-edge-verdict.ts:105–235`）**：
   - 先跑源数据完整性与参数校验（`missing-base` / `all-edges-unsupported` / `edges-data-missing` / `no-edges` / `non-edge-sub` / `validate`），再跑 **C1 策略门与漂移守卫**：
     - `TRANSFORMED_DRESSUP_BASE_TYPES`（`Mirrored`、`MultiTransform`、`LinearPattern`、`PolarPattern`、`Part::Mirroring`）→ `<kind>-transformed-base:<type>`；
     - PartDesign 链式/不稳基座（`PartDesign::Fillet/Chamfer`、`sharedBaseDressup`、`UNSTABLE_DRESSED_BASE_TYPES` 或非 PartDesign `shapeCarrier`）→ `chained-dressup`（`style:'chained-dressup'`，`bakedReason` 为 `<kind>-chained-dressup-no-shape-asset:<baseName>`）；
     - `pd-chamfer` on `PartDesign::Pocket`/`Part::Cut` → `chamfer-on-subtractive-base:<baseName>`；
     - `Part::Fillet`/`Chamfer` on 非 PartDesign `shapeCarrier` → `<kind>-non-partdesign-base:<baseType>`；`Part::Fillet`/`Chamfer` on `Part::Offset` → `<kind>-on-thicken-nameless`；
     - `remap && !remap.ok` → `<kind>-edge-lineage-unresolvable: <remap.reason>`（**永不被 C2 绕过**）；`faceExpanded && !directLike && !paramProven` → `<kind>-face-expand-ordinal-unproven:<baseName>`。
   - **C1 策略门放行条件（`release`）**：`releasePolicyGatesWithC2 === true && paramProven`，其中 `paramProven = witnessProven` 要求所有待选边经 `input.resolve` 返回 `evidence === 'parametric-ordinal-witness'` 的 `shape-expression`（`proofs()` 用 `out.every`，**全边覆盖或全不覆盖，不拆两次 dressup**）。`transformed-base`、`chained-dressup`、`on-subtractive-base`、`non-partdesign-base` 可凭此释放。
   - **C2 / C3 分支（不再有 `topo-lineage`）**：
     - PD `directLike` → `evidence:'direct-import-ordinal'`, `argStyle:'edgeN'`；
     - `paramProven`（PD 或非 PD）→ `evidence:'parametric-ordinal-witness'`, `argStyle:'edgeN'`（注：非 PD 检查的是 remap 后的 `mappedPre` 序号，但发射原 `ordinals`，`dressup-edge-verdict.ts:130–133,221–226`）；
     - 其余 → C3：`argStyle:'edgeRef'`, `ordinals: mapped`, `evidence: input.remap?.ok ? 'edge-remap' : 'identity-remap'`（当 `remap.ok===false` 时前面 C1 已拦截，所以走到 C3 时 `mapped` 是 remap 成功映射值或恒等值）。
2. **0.57.1 发射映射（关键：`argStyle` 字符串已不再字面发射对应 API）**：
   - `src/feature-translate.ts:2178–2181` `dressupEdgeArgs`：`argStyle === 'edgeN'` → `anchoredEdgeEntityArgs(baseVar, ordinals)` → `topoRef('edge', baseVar, n, /*retargetable=*/ false)`；`argStyle === 'edgeRef'` → `edgeEntityArgs(...)` → `topoRef('edge', baseVar, n, /*retargetable=*/ true)`。
   - `src/topology-ref.ts` `renderTopoRef` 统一输出 `cad.edges(<baseVar>).nth(<n-1>, { kernel: 'occt' })`（0.57.1 解析严格要求 kernel 选项）；`renderTopoSelection` 对含 OCCT-only `%TYPE` 的 selector 输出 `cad.edges(<baseVar>, '<selector>', { kernel: 'occt' })` 显式 Selection；`codegen.ts` `hoistCallTopoRefs` 把同一 call 内 `(kind, baseVar, ordinal)` 去重后提升为紧邻该 call 的顶层 prelude：`let __topo_<outTag>_<i> = cad.edges(<baseVar>).nth(<n-1>, { kernel: 'occt' });`，`edges` 参数里放 `jsExpr('__topo_...')`。例如 `056` fixture 的 `Fillet003` 用 `__topo_Fillet003_0..19`（分别绑定 `cad.edges(Pad002).nth(4..23, { kernel: 'occt' })`）。
   - 因此当前 `DressupEdgeVerdict` 类型里的 `argStyle: 'edgeN' | 'edgeRef'` **只是历史遗留枚举标签**：`'edgeN'` 实际意为“锚定原基座、不重定向（retargetable=false）”，`'edgeRef'` 实际意为“允许随 Body 链头重定向（retargetable=true）”。建议 W0 改名为 `'anchored' | 'retargetable'`（或加注释说明），避免后来者误以为代码还在调用 0.55 的 `edgeN`/`edgeRef`。
3. **仍未解决的边界（0.57.1 真实问题）**：
   - **策略门 + 全边证明约束**：`proofs` 要求全部待选边都有 C2 证明才置 `release`；只要一条边签名不一致、部分边失败或 `resolve` 缺失，链式/变换基座仍回 `chained-dressup` 等 L3′。`UseAllEdges`（`<kind>-all-edges-unsupported`）与部分不可展开 `FaceN`（`<kind>-non-edge-sub` 或 `face-expand-ordinal-unproven`）仍未释放。
   - **固定 `.nth` 的改参语义局限**：`anchoredEdgeEntityArgs`（`retargetable:false`）在源基座为 `import_brep` 固定资产时，序号与 `.brp` 字节枚举序严格一致（源参数不改则序号不变）；但若 `baseVar` 是参数化特征产物且 C2 仅证明当前参数一致，用户改参后 `.nth(k, { kernel: 'occt' })` 仍可能落到别的边上（显式越界会抛 `E_SELECTION_OUT_OF_RANGE`，未越界则**静默错边**）。`topoRef` 本身不解决“改参语义身份”，改参稳健性要靠源参数化重建保证基座拓扑稳定，或走 §7.1.3 路线 B（selector 字符串）。
   - **C3 重定向域正确性依赖等价门**：`codegen.ts:1605–1615` 在 `edgesAllRetargetable` 为真时把 `c.inputs[0]` 改为 `prev`（Body 链头）并 `rewriteTopoRefBases(edgesParam, prev)`。若 `identity-remap`/`edge-remap` 的序号域与链头实际枚举域不一致，产物会在该参数下错边或失败——当前由转换期等价门和 parity 裁决，因此凡 C3 产物必须过严格转换期等价门（不能跳过）。
   - **非 dressup 子元素路径的 0.57.1 命名空间（几何 Shape 形参例外）**：Binder（`feature-translate.ts:4014/4102/4206`）与 `fillSurface`（`feature-translate.ts:6830–6862` 经 `adjudicateSubelementReference`/`static-subelement-resolver`）在 0.57.1 必须发射几何子 Shape，当前实现改发 `op:'occt.edgeN'/'occt.faceN'/'occt.vertexN'` 或对应 `occt.edgeN/faceN/vertexN(...)` 字符串；这是 `fillSurface` boundary/supportFace、Binder 子形状提取等**只接收几何 Shape** 形参的受约束例外。**生成代码的总体原则仍是避免使用 `faceN/edgeN/vertexN`**：拓扑实体槽一律用 cad 命名空间拓扑选择器（`.nth(..., { kernel: 'occt' })`、selector、`EntityRef`、显式 OCCT `Selection`）选中同一面/边/点；`occt.*` 仅保留在无 cad 等价 Shape 出口的几何形参，并作为后续收敛债务跟踪，不得扩散到拓扑选边。旧 `cad.edgeN` 在 0.57.1 已是 `E_UNKNOWN_MEMBER`，不再合法（见 §7.1.2）。

根本原则：faijs 0.57.1 的拓扑引用直接绑定当前 Shape 快照或当前选择，不维护 FreeCAD 式持久历史命名。转换器要做的是**在转换期把源 `EdgeN` 到目标 Shape 序号的对应关系证清楚，并把锚点（基座变量、是否可重定向、或 selector 字符串）选正确**，而不是幻想有一个跨版本/跨改参的账本 role 可查。

### 6.2 等价门保守与“根终端裁决”

1. **bspline/自由曲面一律 fail-closed**：`rejectCrossKernelSensitive` 对跨内核敏感曲面直接拒（Surface::Filling 86 个对象全部是 Geom_BSplineSurface，P1-5 无产品级收益），部分 sweep/loft、自由曲面实体同样被拒。
2. **产品 import 数由 Body 根终端 gate 决定**：叶子翻译成功但根链未认证（或根被数值差、超预算、其他冻结拖累）时，DCE 会把已译的 Hole/Pocket/Binder 裁掉；`library2/015/016/017`、`library/055`、`library/032` 等均是根冻结吃掉对象级收益的典型。
3. **超预算预冻结**：1.5MB 以上无 channel 源直接静态预冻结（`library2/068`、`library/029/036` 等），避免超时但把大 compound 留在 L3′。
4. **0.57.1 等价门运行时口径注**：`equivalence-gate.ts` 通过运行时执行候选模块（`executeGeneratedProduct`）做几何比对；本轮实测确认 faijs 0.57.1 在 `topology:'off'` 执行选项下**仍会记录 OCCT 算子 lineage**（`import_brep` 与 `fillet` 均有 `lineageOfShape`），因此转换期可以利用 lineage 做映射辅助验证，且不需要为此打开任何额外的运行时追踪副作用。

### 6.3 能力缺口（转换器侧与上游 faijs 侧交织）

- 转换器侧：Python 代理无 replay 引擎；原始 BREP 只有平面 wire 与有限 compound 的 L2 tier；sweep/loft 多截面与非草图截面、Extrusion shell/锥度、开放壳 Offset/Thickness、MultiTransform 分解、Compound 空成员、文本字形 Pocket 等长尾未覆盖；dressup 的 C2 全序列见证对链式基座/部分映射场景证明覆盖有限，几何 selector 语义化选边尚未接入。
- 上游 faijs 0.57.1 侧（替换原 0.55 journal/`support-table.ts` 清单）：
  - **演化 lineage 能力覆盖缺口（`packages/core/src/topology/evolution/capability.ts` 的 `EVOLUTION_CAPABILITY` / `hasEvolutionSupport`）**：本轮实测 `occt` 下 edge 支持 `fillet/chamfer/union/shell/translate`（均 true），而 **`extrude`、`pocket`、`draft`、`offset`、`sweep`、`loft`、`revolve` 均为 false**（`pad` 在 faijs 内经 `extrude` 实现）。这限制了跨快照 `resolveEntity` 追踪能安全穿过的中间算子集合。
  - **实体类型演化限制**：vertex 跨 `translate` 实测抛 `E_EVOLUTION_UNAVAILABLE`（部分算子只对 face/edge 或部分 kind 支持），被 dressup 消费的边跨层解析抛 `E_ENTITY_DELETED`——这是显式报错而非静默错配，转换期可用 fail-closed 捕获处理。
  - 其余上游缺口：NURBS 曲面/曲线构造、`split`/`booleanFragments`/`connect`、脚本面批量选择子形状再 `compound` 的能力（供 `CompoundFilter` 等使用；`cad.edges(shape, selector, { kernel: 'occt' })` / `Selection` 已有单选/子集求值能力（OCCT-only `%TYPE` 如 `%CIRCLE` 需显式 kernel，位置访问 `.nth/.first/.items` 也需 `{ kernel: 'occt' }`），但转换器需要的“从 Shape 过滤子形状集合构造新几何”的纯几何 helper 与 `childShapes` 口径仍需按算子核对）、bspline 面结构化等价见证通道。
  - 选择器能力本身在 0.57.1 是完备的：`@faicad/faijs/api` 公开导出 `Selection`、`parseSelector`、`resolveSelection` 等，且 `cad.edges/faces/vertices(shape, selector?, { kernel: 'occt' })` 支持字符串 selector（`Selection.items({ kernel: 'occt' })` 给出 owner 0 基 `ordinal` 数组）；10 个 OCCT-only `%TYPE` 原子需显式 `{ kernel: 'occt' }`，拓扑实体槽无 options 通道时须先建显式 Selection 再传入；**不需要再为“选边”向上游索要 role 表**。

### 6.4 原始 BREP 的不可还原尾部

- 源档无特征历史（区别于脚本“仅 import”口径，见 §4.1 注）：脚本侧 123 件 `productsImportOnlyNoParam` 中 114 件源档其实含特征/Python 对象。真正的源档裸几何主体是 §5.1 的原始 `Part::Feature` 类（12-28 扫描 516 个 L3′ 对象 / 74 产品，其中 `Part::Feature` 511、`Part::Face` 5），以及 Python 代理无法重放而落盘的 BREP。阶段 3 的 raw L2 目标应以源对象类型/账本逐对象 type 实时筛出的 `Part::Feature` 产品集为准。
- 源档信息缺失：`Part::Compound` 的 `Links` 为空（60 个对象）无静态成员可重放；未知 Python proxy 无定义；网格化/三角面没有解析曲面可拟合。
- 这些样本在补齐上游 NURBS/曲线构造能力前无法参数化；应作为“能力边界/上游 backlog”显式跟踪，按 L3′ 合法落地，而非拒发。

---

## 7. 去冻结解决方案与实施路线

> **先厘清铁律：什么叫“禁止运行期尝试”（与“解决问题优先”不冲突）**
>
> 这里的“运行期”专指**最终发射给用户的 `.faijs` 脚本被运行的时候**（用户改参重算、查看器加载、下游消费时）；**“转换期”指转换器进程还在做决策、决定发射哪段代码的时候**。铁律禁的只有一件事：**把 L1 / L2 / L3′ 的选择，或选边、求解、容差的决定，留到产物运行期靠试错/异常处理去定**。
>
> | 做法 | 是否违反铁律 | 说明 |
> |---|---|---|
> | 发射代码里写 `try { fillet(...) } catch { import_brep(...) }`、运行期循环换边序号、求解失败自动丢约束重解、失败自动放宽容差 | **严禁** | 把转换决策推给运行期试错；用户改参后才暴露问题 |
> | 转换期已握有事实却判它能过，产物运行期必炸（如往 `fillet.edges` 塞 `occt.edgeN(...)` 或旧 `cad.edgeN(...)` 几何 Shape——前者实测必抛 `E_SELECTION_BAD_INPUT`、后者抛 `E_UNKNOWN_MEMBER`；往 `fillSurface.boundary` 塞 `EntityRef`——必抛 `E_FILLSURFACE_BAD_BOUNDARY`；约束引用 `-2000`；`.nth` 传负数或缺 `{ kernel: 'occt' }`） | **严禁** | AGENTS.md 明确定义为严重 bug：静态检查错了或不完整 |
> | 转换器在 Node 里跑内核建模、枚举边、比对几何签名、调 `cad.edges(shape, sel, { kernel: 'occt' }).items({ kernel: 'occt' })` 求值 selector、用 `lineageOfShape`/`resolveEntity` 做跨快照追踪验证 | **允许（推荐）** | 都是转换器收集事实的手段，只要在生成代码定稿前完成判断、L1/L2/L3 落点写死 |
> | 转换期等价门（生成候选模块在转换器内试跑比几何）、离线脚本验证、CI `parity` / `roundtrip`、研究阶段写脚本试参数看报错 | **允许（必需）** | 这是**离线质检与调研**，不是产物运行期行为；质检不过改的是转换器的静态判定规则，不是在产物里塞 fallback |
>
> **一句话原则**：转换期能算清楚的事实绝不偷懒留给试跑兜底；解决问题优先靠**补转换期证据、补 codegen 表达映射、补上游演化与曲面能力**，而不是靠卡死清单或放宽运行期红线。

### 7.1 拓扑引用总原则（0.57.1）：当前态选择链 + 转换期静态证明 + lineage 能力边界内追踪

0.57.1 废除了“持久拓扑 role + journal 查表”体系。根据 `C:\my\faijs\docs\topology.zh.md` 与上游源码，正确的主线是：**产物脚本优先使用 `cad` 命名空间的拓扑选择器——当前态选择链（`cad.edges/faces/vertices(base...).nth(idx0, { kernel: 'occt' })`）、经静态证明的 selector/显式 OCCT `Selection`、或 `EntityRef`——表达选边/选面/选点；尽量避免在生成代码中发射 `faceN/edgeN/vertexN`（0.57.1 中位于 `occt` 命名空间，仅用于转换期研究 FreeCAD 序号对应，或作为几何 Shape 形参的有限例外）；转换器在转换期证明“源 `EdgeN` ↔ 所选实体”的对应关系，并为每条引用选择正确的基座锚点与重定向属性。**

#### 7.1.1 0.57.1 三层模型、公开 API 与已删除的旧接口

以下均已对 `node_modules/@faicad/faijs@0.57.1` `package.json` `exports`、dist 导出和实际动态 `import()` 核对（不是只看源码文件存在就算可用）：

| 层/概念 | 0.57.1 真实形态与公开导入路径 | 关键约定（已核实） |
|---|---|---|
| 当前态选择器 | `Selection` 类（`packages/core/src/api/selection.ts`，从 `@faicad/faijs/api` 或 `@faicad/faijs` 导出）；脚本面 `cad.edges(shape, selector?, { kernel: 'occt' })`、`cad.faces(...)`、`cad.vertices(...)`；作为拓扑实体槽时也可直接传 `Selection`/非空 selector 字符串 | 构造/过滤时即求值；`.count`、`.unique()` 可用；`.items({ kernel: 'occt' }): readonly EntityRef[]`（owner **0 基** ordinal 升序去重的新冻结数组）、`.first({ kernel: 'occt' })`、`.nth(index, { kernel: 'occt' })` 的位置访问必须显式传 kernel，缺省抛 `E_SELECTOR_KERNEL_REQUIRED`；空选择调 `first()` 抛 `E_SELECTION_EMPTY`，`unique()` 多条抛 `E_SELECTION_NOT_UNIQUE`；含 OCCT-only `%TYPE` 的 selector 需显式 `{ kernel: 'occt' }` |
| 快照实体引用 `EntityRef` | `{ readonly shape: Shape; readonly kind: 'face'\|'edge'\|'vertex'; readonly ordinal: number }`（`topology/entity/types.ts`）；`entityRefOf(shape, kind, ordinal0)` 从 `@faicad/faijs/topology/entity`（或 `@faicad/faijs/api`）公开导出 | `ordinal` **恒为 owner Shape 的 0 基 `getSubShapes` 下标**；`shape` 为不可变快照对象引用。`EntityRef` 可直接作为 `fillet.edges` 等拓扑实体槽的元素 |
| `Selection.nth(i, { kernel: 'occt' })` 下标含义 | `selection.ts`：`nth(index, options)` 的 `index` 是**该选择结果数组内的 0 基下标**（越界/负数抛 `E_SELECTION_OUT_OF_RANGE`），返回 `EntityRef`；缺少 `{ kernel: 'occt' }` 运行期抛 `E_SELECTOR_KERNEL_REQUIRED` | 对未过滤的 `cad.edges(base).nth(n-1, { kernel: 'occt' })`：选择集即全部边，所以 `index = n-1` 恰对应源 `EdgeN`（1 基 `n`）。**但 `cad.edges(base, '|Z', { kernel: 'occt' }).nth(0, { kernel: 'occt' })` 的 `0` 是过滤子集里的第 0 条，不是 owner 第 0 条边**——`to-fcstd` 明确拒绝解析这种写法（`topology-plan.test.ts` 对应用例；另新增 `nth-kernel-option-required` 与旧 `cad.edgeN` 命名空间拒绝用例） |
| 跨快照演化与 lineage | `lineageOfShape(shape)`、`hasEvolutionSupport(op, engineId, kind)` 从 `@faicad/faijs/topology/evolution` 公开导出；`resolveEntity(ref, targetShape, expectedKind?)` 从 `@faicad/faijs/topology/entity` 公开导出（实现位于 `evolution/resolve.ts:80`，经 entity index 重导出） | `hasEvolutionSupport` 只查能力表，**不保证具体某条边未被删除**；`resolveEntity` 实测沿快照链追踪，遇已删除边抛 `E_ENTITY_DELETED`、未支持 kind/op 组合抛 `E_EVOLUTION_UNAVAILABLE`（转换期捕获即得静态否证） |
| 选择器字符串解析/求值 | `@faicad/faijs/api` 公开导出 `parseSelector(expr)`（返回 AST，空串抛 `SyntaxError`）、`resolveSelection` 等 | **注意**：内部求值函数 `evaluateSelectorOrdinals` 所在的 `@faicad/faijs/topology/selection` **不在 `package.json` `exports` 中**，直接 import 会抛 `ERR_PACKAGE_PATH_NOT_EXPORTED`。转换期求值 selector 字符串请直接用公开的 **`cad.edges(shape, sel, { kernel: 'occt' }).items({ kernel: 'occt' })` / `cad.faces(shape, sel, { kernel: 'occt' }).items({ kernel: 'occt' })`** 拿 `EntityRef.ordinal`（普通 selector 可省略 kernel，但 OCCT-only `%TYPE` 与位置访问 `.items` 必须显式 `{ kernel: 'occt' }`；实测公开可用、零副作用） |
| **已彻底删除/不可用的旧接口** | `cad.topo`、`cad.edgeRef`（作为拓扑引用）、`cad.edgeN/faceN/vertexN`（0.57.1 起从 `cad` 命名空间移除，改到 `occt.*`）、`journalOfShape`、`TopoJournal`、`ROLE_KIND_MATRIX`、`hasRoleSupport`、`support-table.ts`、`@faicad/faijs/topology/journal` 子路径 | 在 0.57.1 全部不存在或不可导入（`cad.edgeN/faceN/vertexN` 运行期 `E_UNKNOWN_MEMBER`）；**严禁**在方案、转换器或生成代码中再引用它们 |
| 几何子 Shape 构造器（有限例外） | `occt.faceN/edgeN/vertexN(shape, ordinal1)`（0.57.1 自 `cad.*` 迁至 `occt.*`，OCCT-only） | 返回独立几何子 `Shape`（非 `EntityRef`），供 `fillSurface.boundary/supportFace`、Binder 子形状提取等**只接收几何 Shape** 的形参；**禁止**用于拓扑实体槽，**生成代码应尽量避免使用**，优先用 cad 选择器选中同一面/边/点（§7.1.2） |

**本轮在 `node_modules/@faicad/faijs@0.57.1` 上核对的历史探针（`out/verify-057-lineage.mts`）与 0.57.1 补测结果**（`rt.execute(code, { topology: 'off' })`；0.57.1 迁移另以 tsx 探针端到端验证 `cad.edges(b, '>Z and %LINE', { kernel: 'occt' })` 传入 chamfer 得到 Edge2/Edge6/Edge10/Edge12）：
- `let imp = cad.import_brep(...)`：`lineageOfShape(imp)` 返回 `{ op: 'import_brep', incoming: [], generated: { edge: [...12 条...] } }`——**导入的 L3′ BREP 是一等 lineage 根**，在其上建 `fillet` 成功且 `lineageOfShape(fOnImp).incoming` 指向 `imp`。
- `b0`（box）→ `f1`（`fillet` 竖边）→ `ch1`（`chamfer`）：`resolveEntity(entityRefOf(b0,'edge',0), ch1, 'edge')` 抛 `E_ENTITY_DELETED`（`edge ordinal 0 was deleted by op "fillet"`）——说明演化链确实在逐跳追踪，且对“被中间算子删掉的边”显式拒绝而非错配。未消费/未改名的边在能力支持时可正常解析。
- `hasEvolutionSupport(op, 'occt', 'edge')` 实测：`fillet=true, chamfer=true, union=true, shell=true, translate=true`；`extrude=false, pad=false, pocket=false, draft=false, offset=false, sweep=false, loft=false, revolve=false`。
- `cad.fillet(b0, { edges: [occt.edgeN(b0, 1)], radius: 1 })` 实测 `failedAt` = `E_SELECTION_BAD_INPUT`（`fillet.edges: unsupported edge entry (object)`）；0.57.1 中旧 `cad.edgeN(...)` 已移除（`E_UNKNOWN_MEMBER`），且 `nth` 缺 kernel 会被 `to-fcstd` 以 `nth-kernel-option-required` 拒绝。

#### 7.1.2 槽位二分法与生成代码命名空间纪律：cad 选择器优先，避免 faceN/edgeN/vertexN

这是 0.57.1 升级后全方案最重要的一条边界（`api/subshape.ts` 头注释、`api/selection.ts` 与 `surface-face/index.ts` 源码、`topology/selection/selector-kernel.ts` 及本轮探针多重确认）：

- **0.57.1 命名空间变化**：`faceN/edgeN/vertexN` 已从 `cad` 命名空间移出，`cad.faceN/edgeN/vertexN` 调用运行期抛 `E_UNKNOWN_MEMBER`；几何子 Shape 构造器现在是 **`occt.faceN/edgeN/vertexN`**（OCCT-only），只返回独立几何 `Shape`，不返回 `EntityRef`/`Selection`。
- **生成代码原则（用户 2026-12-31 明确）**：处理拓扑问题时，转换期可以用 `faceN/edgeN/vertexN`（现为 `occt.*`）研究 FreeCAD 拓扑序号与 faijs 的对应关系；**但生成 faijs 代码时尽量避免使用 `faceN/edgeN/vertexN`，尽量用 `cad` 命名空间的拓扑选择器选中同一个面/边/点**——`cad.edges/faces/vertices(baseVar).nth(ordinal0, { kernel: 'occt' })`、`cad.edges/faces/vertices(base, selector, { kernel: 'occt' })` 生成的 `Selection`/`EntityRef`、经静态证明的 selector 字符串。`occt.edgeN/faceN/vertexN` 只允许作为“几何 Shape 形参被 faijs API 强制要求、cad 选择器无法满足”的有限例外，禁止用于拓扑实体槽，也不得作为选边主线扩散。

| 槽位类别 | 接收的值 | 0.57.1 合法性 | 选错值的运行期后果（已核实源码/实测） | 本仓当前发射现状（正确性核对） |
|---|---|---|---|---|
| **拓扑实体槽**：`fillet`/`chamfer` 的 `edges`、`shell` 的 `openFaces`、`extrude` 的 `upTo` 等 | `EntityRef`（由 `cad.edges(base).nth(k, { kernel: 'occt' })` 等产生）、`Selection`（含 OCCT-only selector 时用 `cad.edges(base, sel, { kernel: 'occt' })` 先建变量）、非空 selector 字符串；或其数组（空数组/空串不允许） | **只能用 cad 命名空间拓扑选择器/`EntityRef`/经证 selector**；几何 Shape（含 `occt.edgeN/faceN/vertexN`）一律禁用；旧 `cad.edgeN/faceN/vertexN` 已不存在 | 拓扑槽传几何子 Shape 运行抛 `E_SELECTION_BAD_INPUT`（`fillet.edges: unsupported edge entry (object)`，已实测 `occt.edgeN`）；旧 `cad.edgeN` 抛 `E_UNKNOWN_MEMBER`；`Selection.nth/first/items` 缺 `{ kernel: 'occt' }` 抛 `E_SELECTOR_KERNEL_REQUIRED` | `feature-translate.ts` 已全发 `TopoRefExpr`（渲染为 `.nth(k, { kernel: 'occt' })`），并在 `openFaces`/`upTo`/`edges` 等槽位调用 `topologySlotError` 转换期拦截；stacked-chamfer 的 OCCT-only selector 先发显式 `Selection` 变量；`to-fcstd` 强制 `nth` kernel 选项并拒绝旧 `cad.edgeN` 命名空间——**正确，保持** |
| **几何 Shape 形参**：`fillSurface` 的 `boundary`（`Shape` 或 `{edge, supportFace?, continuity?}` 中的 `edge`/`supportFace`）、Binder 子形状提取对象等 | 必须是带 BREP 句柄的几何 `Shape`（`isShape(v) === true`） | **仅此处 `occt.edgeN/faceN/vertexN` 必要且合法**（0.57.1 中 cad 选择器返回 `EntityRef`/`Selection`，公开 API 无 selector→Shape 转换；`cad.edgeN/faceN/vertexN` 已删除） | 若把 `fillSurface.boundary` 改成 `cad.edges(...).nth(...)`（返回 `EntityRef`），`surface-face/index.ts` 的 `!isShape(spec.edge)` 检查会抛 `E_FILLSURFACE_BAD_BOUNDARY` | `src/static-subelement-resolver.ts`、`dressup-edge-verdict.ts`（`adjudicateSubelementReference`）与 Binder/fillSurface 分支当前发射 `occt.edgeN/faceN/vertexN` 几何子 Shape（Call IR `op:'occt.edgeN'/'occt.faceN'/'occt.vertexN'`）——**属受 API 约束的有限例外，保持不要改成选择链；但不再推荐扩散，后续作为收敛债务跟踪** |

配套代码清理项（W0 低风险收尾，防后人误读误改）：
1. `src/topology-ref.ts` 头注释已在 `c2e5b063` 更新为 0.57.1 口径：`edgeRef`/`topo` 已删除；`cad.edgeN/faceN/vertexN` 为 legacy 禁止调用；`occt.faceN/edgeN/vertexN` 为几何子 Shape，仅允许用于几何形参例外。
2. `src/topology-ref.ts` 的 `hasLegacyTopologyCallText` 当前同时识别 `edgeRef|faceRef|topo` 与旧 `cad.edgeN/faceN/vertexN`，并新增 `GEOMETRIC_SUBSHAPE_CALLEES` 单独识别 `occt.edgeN/faceN/vertexN`；建议 W0 仍可把 `hasLegacyTopologyCallText` 重命名为 `hasForbiddenTopologySlotCallText` 并明确注释“仅限拓扑实体槽使用，不要拿去做全局禁 `occt.edgeN`（几何 Shape 形参仍需要）”。
3. `src/dressup-edge-verdict.ts` 的 `argStyle: 'edgeN' | 'edgeRef'` 仍是历史标签（实际含义为 anchored vs retargetable），建议 W0 改名 `'anchored' | 'retargetable'`；`codegen.ts` 注释中的 `cad.edgeRef`/`cad.edgeN` 旧描述同步清理。
4. **生成代码红线**：除本节明确的几何 Shape 形参例外（`fillSurface` boundary/supportFace、Binder 子形状）外，生成脚本不得再出现 `faceN/edgeN/vertexN`（包括 `occt.*`）；拓扑选边统一走 cad 命名空间选择器（含必需 `{ kernel: 'occt' }`）。

#### 7.1.3 去 import_brep 的三条 0.57.1 路线（替代原 `cad.topo` 主路径）

以下三条路线**全部是转换期静态判定**，产物代码里不含任何 `try/catch` 换边或运行期探测。

**路线 A（当前主力，已落地，继续扩批与提证明率）：锚定序号选择链 `cad.edges(baseVar).nth(n-1, { kernel: 'occt' })`**
- 适用对象：待选 `EdgeN` 能静态定位到目标 `baseVar` 在消费时的 0 基序号 `n-1` 的场景：
  1. 基座本身是固定 `import_brep`（或同字节直接导入/placed import，未被 `cad.place` 破坏枚举序且转换器已有 `isDirectImportVar` 静态证明）→ `direct-import-ordinal`，发射 `topoRef(..., retargetable=false)`。由于 `import_brep` 资产字节不变，改参时该基座边序号**不漂移**（实测它也有 lineage，后续 dressup 正常参数化）。
  2. 参数化基座满足 **C2 全序列签名见证**（`parametric-ordinal-witness`：候选基座 Shape 的全部 edge/face/vertex 数量与逐条几何类型/测度/采样点在 `GATE_TOLERANCE=1e-8` 下与源基座保存态 `.brp` 全序列一致）→ 发射 `topoRef(..., retargetable=false)`，锚定 `baseVar` 原基座。C2 还顺带释放 `chained-dressup`/`transformed-base` 等 C1 策略门（`releasePolicyGatesWithC2`）。
  3. C3 `edge-remap` / `identity-remap`（`retargetable=true`）→ 允许 codegen 随 Body 链头一起改指（G3-1 守卫）。转换期必须靠等价门确认重定向后几何一致。
- 扩展点（提高路线 A 证明率，不改机制）：提升 `resolveSubelement` 的 C2 覆盖率（例如针对源基座本身也是链式 dressup 的情况，在转换期先把基座 C2/几何重建证通，再证上层）；扩充 `edge-remap` 的严格几何匹配成功率；把 `FaceN` 到边集的静态展开接上 C2/direct 证明。全部受既有 `topologySlotError` 与等价门保护。

**路线 B（0.57.1 新增的高价值增量方向，解决“改参错边”与部分 selector 可表达选边）：几何 selector 字符串**
- 0.57.1 拓扑实体槽原生接受非空 selector 字符串（`topologySlotError` 已放行纯字符串 selector，`fillet` 等内核算子支持）。例如 `edges: ['>Z']`（或转换器判明合法的其他 selector 表达式）。**含 OCCT-only `%TYPE`（如 `%CIRCLE`）的 selector 在槽位中无 options 通道，必须先在拓扑槽外发射显式 Selection：`const sel = cad.edges(base, '<selector>', { kernel: 'occt' });` 再把 `sel` 放进 `edges`**（0.57.1 已对 stacked-chamfer 实现，见 `src/feature-translate.test.ts` 的 OCCT-only `%CIRCLE` 用例）。
- **为什么值得做**：固定 `.nth(k, { kernel: 'occt' })` 只保证当前快照正确；而几何 selector（方向、极值面邻接、位置范围、曲率等）在参数变化时仍按**几何语义**选边，能真正接近用户期望的“倒角这条顶边”，且不需要上游维护账本 role。
- **转换期静态证明流程（不靠运行期试）**：
  1. 对源 dressup 的一组目标 `EdgeN`，在源保存态几何与 faijs 候选基座 `Shape` 上分别求值候选 selector 表达式：转换期直接调用公开 `cad.edges(candidateShape, sel, { kernel: 'occt' })`（`faces` 同理）读取 `.items({ kernel: 'occt' })` 的 `ordinal`（0 基）集合，**要求非空、无异常、且与通过 C2/几何签名一一映射出的目标 0 基 ordinal 集合精确相等（排序后逐项相等）**；源侧则用 FreeCAD/源 `.brp` 几何条件独立验证该 selector 也选中同样的源边集合。
  2. 只有“源侧语义成立 + faijs 候选基座上选中集合与已证目标集完全一致”双条件同时满足，才允许在 `params.edges` 发射该字符串。求值过程在转换器内执行，任何抛错都在转换期 fail-closed 换下一个候选 selector 或回退路线 A/C3/L3′，产物里没有试错逻辑。
  3. 重定向耦合：字符串 selector 是在 `inputs[0]`（消费基座）上求值的。若 codegen G3-1 把 `inputs[0]` 重定向到 Body 链头 `prev`，而字符串本意是相对原 `baseVar` 求值，必须在重定向前证明该 selector 在 `prev` 上也选中同一目标集（或把这类选择链标记为不可重定向锚点并保证 `inputs[0]` 同步保持 `baseVar`）。`codegen.ts` 的 `edgesAllRetargetable` 在 `edgesTopoRefs.length === 0` 时为 `true`，若 `edges` 全为 selector 字符串就会跟着 `inputs[0]` 重定向——这是接入 selector 字符串**前必须先在 W0/W3 明确的守卫规则**（不要让它静默换求值域）。0.57.1 已补 `containsBareJsExpr(edgesParam)`（不能用 `containsJsExpr`，它会把 `TopoRefExpr` 也算 true），保证槽位传锚定 Selection 变量（如 stacked-chamfer 的显式 `sel`）时链头重定向会同步改到该变量的引用，不被漏改。
- **与 `to-fcstd` 的约束（0.57.1 已部分同步，仍需按此适配）**：`src/to-fcstd/plan.ts` 与 `convert.ts` 已支持 `cad.edges(base).nth(idx0, { kernel: 'occt' })`（强制 kernel 选项，缺失报 `nth-kernel-option-required`）、`const e = q.nth(...)` 局部变量别名、`cad.edges(base, '<selector>', { kernel: 'occt' })` / `cad.faces(...)` 选择器查询行（`collectEdgeSelectorJobs`），并通过 `facts.edgeSelections/faceSelections` 把选择器求值出的 ordinal 回放到 chamfer/fillet 槽位（OCCT 过滤 Selection 变量已用单测覆盖）；同时要求 `occt.edgeN/faceN/vertexN` 的 `line.namespace === 'occt'`（旧 `cad.*` 报 `topology-subshape-namespace-occt-required`）。仍拒绝 `cad.edges(b, '|Z', ...).nth(0)` 过滤后取子下标；路线 B 若直接发射裸 selector 字符串槽位，仍需同步扩展 `to-fcstd` 或约定改写为显式选择器查询行/Selection 变量。

**路线 C（辅助证明手段，受能力表严格约束）：用 0.57.1 lineage/`resolveEntity` 在转换期增强序号映射证明**
- 用途：当源 `EdgeN` 所在基座与 dressup 的锚定基座不是同一快照、中间隔着若干建模算子（例如经过一次未改边序的平移、布尔或上一层 dressup）时，可以在**转换器内部**用 `lineageOfShape` / `entityRefOf` / `resolveEntity` 追踪源边（或基座快照边）到目标快照的 0 基 ordinal，从而替代或加强 `edge-remap` 的几何猜测。
- **硬边界（必须逐跳检查，不许盲目调用）**：
  1. 链路上每一个中间算子 `op` 都必须满足 `hasEvolutionSupport(op, engineId, kind) === true`（当前 edge 实测只有 `fillet/chamfer/union/shell/translate` 为 true；`extrude/pocket/draft/offset/sweep/loft/revolve` 为 false，遇到未支持算子直接不走路线 C，回退路线 A/C3 的几何签名匹配）。
  2. 转换期实际调用 `resolveEntity(entityRefOf(srcShape, kind, ordinal0), targetShape, kind)` 并用转换器内部 try/catch 捕获 `E_ENTITY_DELETED` / `E_EVOLUTION_UNAVAILABLE` 等错误——**捕到即 fail-closed**，不把该映射写进候选。
  3. 解析出的 `targetRef`（`targetRef.shape === targetShape`、`targetRef.kind === kind`、`0 <= targetRef.ordinal < count`）只是证明了“目标快照上对应的 0 基序号是 `targetRef.ordinal`”。产物里**发射的仍是对目标锚定 Shape 变量的 `topoRef('edge', anchorVar, targetRef.ordinal + 1, retargetable)`**（即 `cad.edges(anchorVar).nth(targetRef.ordinal, { kernel: 'occt' })`），**不在产物脚本里拼装跨快照 `EntityRef` 或运行期 `resolveEntity` 调用**。这样产物无需保留中间快照变量、不引入额外 import，且满足零运行期尝试铁律。
  4. 路线 C 同样必须经过既有转换期等价门与 parity 验证（它是更强的静态证据来源，不是免检金牌）。

#### 7.1.4 0.57.1 代码链路与守卫耦合点（文件/位置速查）

| 环节 | 文件与位置（0.57.1 当前代码） | 作用与注意点 |
|---|---|---|
| 引用 IR 与槽位校验 | `src/topology-ref.ts` | `TopoRefExpr { __topoRef, kind, baseVar, ordinal(1基), retargetable }`；`renderTopoRef` → `cad.edges(base).nth(ordinal-1, { kernel: 'occt' })`；`renderTopoSelection` 发射 `cad.edges(base, '<selector>', { kernel: 'occt' })` 显式 Selection；`OCCT_KERNEL_OPTION = "{ kernel: 'occt' }"`；解析严格校验该选项；`topologySlotError` 校验实体槽（禁几何子 Shape、禁空槽、查 kind 匹配、识别 `cad.edgeN/faceN/vertexN` legacy 与 `occt.*` 几何子 Shape） |
| dressup 裁决 | `src/dressup-edge-verdict.ts` | `adjudicateDressupEdges`：C1 策略门/漂移守卫 → C2 → C3 → `fallback-l3`；`topo-lineage` 已删除；几何 Shape 子元素引用发射 `occt.faceN/edgeN/vertexN`（有限例外） |
| dressup 发射 | `src/feature-translate.ts`（`edgeEntityArgs`/`anchoredEdgeEntityArgs`、`dressupEdgeArgs`、四处 fillet/chamfer 调用点，`topologySlotError` 校验） | `topoRef` 保持结构化对象进 `CadCall.params`，**不要提前拼成字符串 `jsExpr`**——否则 `collectTopoRefs`/`rewriteTopoRefBases` 看不见它，链头重定向和依赖扫描会失效；含 OCCT-only 选择器时改发显式 `cad.edges(body, '<selector>', { kernel: 'occt' })` 选择变量后再传槽位 |
| 链头重定向（G3-1） | `src/codegen.ts`（`fillet/chamfer` 与 `shell openFaces`） | 用 `collectTopoRefs(edgesParam)` 收集引用，`every(r => r.retargetable)` 为真（或引用数为 0 且不含裸 JsExpr 槽位引用）时，把 `inputs[0]` 改为 `prev` 并 `rewriteTopoRefBases` 改所有 `TopoRefExpr.baseVar`；0.57.1 新增 `containsBareJsExpr(edgesParam)` 守卫防止重定向漏改显式 Selection 变量；C2/direct 锚点 `retargetable=false` 天然阻止链头改指，保护直接导入序号域 |
| `__topo_` prelude 提升 | `src/codegen.ts`（`hoistCallTopoRefs`，`feature-translate.ts` 与 `rebuild/emit-rehearsal.ts` 同口径） | 在发射期把 `call.params`/`call.literals` 中的 `TopoRefExpr` 按 `(kind, baseVar, ordinal)` 去重提升为 `let __topo_<outTag>_<i> = cad.edges(<baseVar>).nth(k, { kernel: 'occt' });`，并在参数位置替换为 `jsExpr(name)`。发生在重定向之后，故重定向后的新 `baseVar` 会正确写进 prelude |
| 几何 Shape 子元素路径（有限例外） | `src/static-subelement-resolver.ts`、`src/dressup-edge-verdict.ts`（`adjudicateSubelementReference`）、`src/feature-translate.ts`（Binder、`fillSurface` boundary） | 发射 `occt.edgeN/faceN/vertexN` 几何 Shape 或对应 Call IR；**只给只接收几何 Shape 的形参用**，不要加 `topologySlotError`、也不要改成 `.nth` 链；生成代码避免扩散 `faceN/edgeN/vertexN`，仅保留该有限例外 |
| 等价门与产物执行 | `src/equivalence-gate.ts`（`executeGeneratedProduct` 等） | 转换期执行候选模块并比对 FreeCAD 几何；fail-closed 回退 L3′。实测 `topology:'off'` 执行模式下 `import_brep` 与 `fillet` 仍记录 lineage |
| 反向导出回放 | `src/to-fcstd/plan.ts`、`src/to-fcstd/convert.ts`、`src/to-fcstd/topology-plan.test.ts` | 支持 `nth(idx0, { kernel: 'occt' })`（缺失报 `nth-kernel-option-required`）、局部变量别名、`cad.edges/faces(base, selector, { kernel: 'occt' })` 选择器查询行与 Selection 变量经 `facts.edgeSelections/faceSelections` 回放；要求 `occt.edgeN/faceN/vertexN` 命名空间（旧 `cad.*` 报 `topology-subshape-namespace-occt-required`）；仍拒绝过滤后取子下标与几何子 Shape 塞进拓扑槽等错误 |

### 7.2 治理口径修订（立即执行）

1. **dressup 主线按 0.57.1 选择链扩批，不再围绕已删除的 `cad.topo` 组织工作**：旧 `topo-key-witness` 相关任务全部作废。以 §7.1 的路线 A 为主力扩批，路线 C（转换期 lineage 辅助映射）与路线 B（selector 字符串/显式 OCCT Selection）作为按 Top 原因择机的增强；Binder 与 `fillSurface` 的几何 Shape 形参保留 `occt.edgeN/faceN/vertexN` 有限例外并提升静态证明率，其余生成代码优先 `cad` 拓扑选择器、避免 `faceN/edgeN/vertexN`。验收以产品级 import 变化、roundtrip PASS、FreeCAD v2 MATCH 与 `retargetable` 构成（anchored vs retargetable）为准。
2. **禁止泛化 `shape-asset` 作为最终原因**：所有 L3′ 尽量带可归类根因码（缺翻译器类型 / C1 策略门或 C2 证明失败 `<stage>:<reason>` / 等价门拒绝 `<channel>:<detail>` / 超预算 / 源档缺陷），进入可度量队列。按 AGENTS.md，L3′ 导入本身是合法终点，reason 码只用于度量与排期，不作为拒发或 block 终态依据。
3. **固定验收节奏与硬护栏**：每批次执行全量 fresh census + 受影响样本定向验证 + 阶段 FreeCAD v2 parity；主指标为产品级零 `import_brep` 产品数，辅指标为 `import_brep` 调用数（单列剔除鞋模）、L3′ 对象数与选边证明来源构成（`direct-import-ordinal` / `parametric-ordinal-witness` / `edge-remap` / `identity-remap`，及产物中 `retargetable=true/false` 的选择链占比）。**硬护栏**：任何产品 import 调用相对**同代码 HEAD 基线**不得上升（`prevImport` 必须取自当前 HEAD 预跑基线，严禁拿 `09316dbf` 旧 census 当基线）、不放松门容差（`GATE_TOLERANCE=1e-8`）、不改 judge truth、拓扑实体槽 0 个几何子 Shape 混入、0 个已删除 API（`cad.topo`/`cad.edgeRef`）出现、结论只在转换期静态判定。

### 7.3 阶段路线

| 阶段 | 目标类别（对象占比 / 产品覆盖） | 具体动作 | 验收/预期 |
|---|---|---|---|
| **阶段 1（0.57.1 基线重测 + 按源类型扩批 dressup）** | 12-28 审计：dressup 占 L3′ 对象 23.7% / 180 产品 / 45 exclusive；源档类型实时口径（与版本无关）：含 Fillet/Chamfer 对象 **202 产品**（其中 `09316dbf` 含 import **200 产品**，0.57.1 下数量以 W0 重测为准）；同步惠及 Binder、Filling 等子引用 | **W0 先行（0.57.1 基线与工具就绪）**：重测 0.57.1 全量 fresh census 与 roundtrip/parity 基线、刷新 §4 数字；确认既有 `gateOverrideOut` 已落地并修 `roundtrip-pass.txt` 中 `056` 乱序；改造批处理脚本（去 `opHistogram` 过滤、`prevImport` 用同 HEAD 基线、把死指标 `cad.topo` 换成选择链/证明来源统计）；完成 §7.1.2 注释/命名清理。随后 **W1–W4**：按源 FCStd `Document.xml` 的 Fillet/Chamfer 类型筛清单（约 202 件，**禁止**用 `opHistogram.fillet+chamfer>0` 的 34 件口径）；按 W2 归一 reason Top 定位 C1 策略门/C2 证明/remap 缺口；按 W3 提 C2 证明率、按需引入路线 C 转换期 lineage 映射或路线 B selector 字符串（同步解决 `to-fcstd` 与重定向约束）；对已发选择链但 import 未降的产品按 W4 拆根链 | **0.57.1 先行指标**：W0 重测确认既有 `roundtrip-pass.txt` 118 条全 PASS、无新增 import 回退，拿到真实 0.57.1 零点与调用数。**阶段 1 收益测算（基于 0.55 存量的理论参考，0.57.1 需按新桶重算）**：45 件 dressup 独占在 `09316dbf` 仍全部含 import，其中只有 **28 件**落在 1–3 L3′ 长尾（另 17 件有 4–10 个 L3′）。若 45 件全部归零且不新增其他冻结，在 `09316dbf` 的 159 基线上理论为 159+45=204（阶段目标 ≥200 仅在该 45 件**全部**兑现时成立，不是承诺）。所有新增/改动样本 roundtrip PASS + v2 MATCH，新 MATCH 按编号顺序写入 `roundtrip-pass.txt` |
| **阶段 2：Python 代理对等翻译（内置）+ 插件单列** | 内置代理 83.7% 对象（1,542/1,843，124 产品）；插件 16.3%（301 对象/32 产品） | 按 `docs/analysis/2026-12-30-python-proxy-usage-analysis.md` 的源码分析逐类对等翻译：① 先做 A 类静态可展开：Draft Clone/Array、Circle/Point/Rectangle/Wire、BasicShapes 空心圆柱、ArchMaterial 元数据、ArchSectionPlane 等；**CompoundFilter（498 对象）列为“条件 A 类”**——仅当 Base 在转换期已展开为已知 L1/L2 子形状列表时可静态选子体构造；若 Base 为 L3′，依赖 faijs 脚本面子形状批量过滤/提取能力（先核对 0.57.1 `Selection`/`compound` 能否满足或补几何 helper），不能当作无上游依赖速赢；② 补上游 op 打通 B 类：BOPTools `split`/`booleanFragments`/`connect`（新三件 191 对象）、Draft BSpline/BezCurve、ShapeString、PathArray/Shape2DView、InvoluteGearFeature；③ 插件（A2plus、Fasteners 含 PEMInserts、FCGear、Curves、SheetMetal）单列，按需适配或保留 L3′ | 内置代理逐类有源码依据的等价翻译与失败 reason；无上游依赖的 A 类先兑现产品级归零；不产生 blocked 终态 |
| **阶段 3：裸 BREP 的 L2 解析重建（P3）** | 原始 `Part::Feature` 15.2% 对象 / 74 产品 / 14 exclusive；以及无法 replay 的 Python 代理输出 | 按 P3 spike tier 推进：① **T-A 多实体/布尔分解**：子体识别→prism/revolute/compound→`union/subtract/compound` 重放（从全解析样板起，再做混合子体）；② **T-C 单实体全解析**（87 对象/23 产品）：解析面焊合或 CSG 反推；③ **T-M/T-K 平面 face/复合面**；④ **T-N 3D bspline wire**：待上游曲线构造能力；⑤ 每个 tier 过 `certifyEmission` 同核证书 + 真实样本 parity | 先跑通 `library2/053` prism∪wedge 布尔并等样板；`library/019` gate bbox 包络 artifact 单独评审测量口径（不放宽容差） |
| **阶段 4：剩余翻译器清零** | sweep/loft 4.9%、extrusion 3.8%、曲面/Binder/基座 9%、pattern 2.4%、sketch 1.9%、Pocket/Hole/Compound 残差 | ① sweep/loft 多截面与非草图截面 L2 轮廓重建、选定子边 Spine；② Surface::Filling 结构化见证（bspline 边界不一刀切拒收；保持 `edgeN` 几何 Shape 边界契约）；③ Extrusion shell/锥度；④ Thickness/Offset 开壳；⑤ MultiTransform 分解；⑥ Compound 无成员者转 L2；⑦ Pocket/Hole 剩余队列；⑧ sketch 多岛/分离曲线 `cad.profile` 扩展 | 逐类至少 1 个真实样本通过并更新 census；覆盖近零长尾剩余类别 |
| **阶段 5：产品级根认证与性能** | 所有“叶子已译但根未认证”的产品 | ① 根链整体认证优先；② gate witness / certificate 结果缓存；③ 大源结构化见证/预算分级替代 1.5MB 一刀切 pre-freeze；④ 继续收敛 4 件 NEAR（072/057/102/105）与 089 truth 缺口 | 把对象级收益转化为产品级零 import；重样本无超时回归 |
| **阶段 6：上游 faijs 能力清单（并行登记）** | 所有依赖上游的残差 | ① **演化 lineage 覆盖（`topology/evolution/capability.ts` 与 capture/resolve）**：按需补 `extrude`/`pocket`/`draft`/`offset`/`sweep`/`loft`/`revolve` 的 edge/face/vertex evolution（路线 C 依赖），补部分算子的 vertex evolution（实测 vertex 跨 `translate` 抛 `E_EVOLUTION_UNAVAILABLE`）；② NURBS 曲面/曲线构造 API；③ 脚本面批量几何子形状提取/过滤（供 CompoundFilter 等；与拓扑 `Selection` 区分）、`split` 扩展、`booleanFragments`、`connect`；④ 支持 bspline 面的跨内核结构化等价见证通道 | 以能力需求/issue 形式登记，不作为 blocked 终态；每项落地后立即接入对应 L2/翻译器 |

### 7.4 难点与风险对策

| 风险/难点 | 表现 | 对策 |
|---|---|---|
| **把 0.55 验证产物误当 0.57.1 证据** | `out/dressup-roundtrip-report.json`（12-30 19:58）和 `out/fcstd-parity-dressup*`（12-30 20:08）都是旧拓扑时代的报告；`c2e5b063` 完成 0.57.1 代码迁移与全量单测，但未附全量 roundtrip/parity | W0 强制在 0.57.1 下重跑 `roundtrip-pass.txt` 全量 118 条 roundtrip、全量 fresh census 与定向/全量 parity，产出带新时间戳与 commit 号的报告后再谈扩批 |
| 根终端 gate 吃掉对象级收益 | 叶子 native 但产品 import 不降（`library2/056` 0.55 已 20 处选边参数化但 import 3→3；`library/032` 等） | 阶段 5 根链认证 + witness 缓存；按产品级指标验收，不以“发了选择链”替代 import 下降；W4 逐件拆解剩余冻结 |
| **槽位二分/命名空间混淆（0.57.1 必查）** | 误把 `fillSurface`/Binder 的 `occt.edgeN` 改成 `cad.edges(...).nth` → 运行抛 `E_FILLSURFACE_BAD_BOUNDARY`；把 `occt.edgeN`/`cad.edgeN` 放进 `fillet.edges` → 分别抛 `E_SELECTION_BAD_INPUT` / `E_UNKNOWN_MEMBER`；生成代码仍用 `faceN/edgeN/vertexN` 做拓扑选边（违反“优先 cad 拓扑选择器”口径）；`Selection.nth/first/items` 缺 `{ kernel: 'occt' }` → `E_SELECTOR_KERNEL_REQUIRED` | 严格执行 §7.1.2：拓扑槽只用 cad 命名空间选择器/`EntityRef`/经证 selector；`occt.*` 仅限几何 Shape 形参例外并避免扩散；W0 清理 `topology-ref.ts` 命名与注释；单测分别覆盖旧 `cad.edgeN`、`occt.edgeN` 槽位拒绝、`nth` kernel 缺省拒绝与几何形参例外 |
| **选择链 `.nth` 改参漂移与锚点错域** | `retargetable=false` 但基座本身随参数改变拓扑枚举 → 改参静默错边；C3 `retargetable=true` 经 `rewriteTopoRefBases` 改指链头后序号域不匹配；在过滤 selector 后误用 `.nth(0, { kernel: 'occt' })` 当 owner ordinal | direct-import 锚点只用 `isDirectImportVar` 证明的固定导入基座；参数化基座走 C2 全序列见证，长期靠路线 B selector 或源参数化稳定基座；`codegen` 重定向只在 `every(r=>r.retargetable)` 时进行，不提前把 `TopoRefExpr` 转成 `jsExpr` 字符串绕过守卫；只用未过滤 `cad.edges(base).nth(idx, { kernel: 'occt' })`（或核对 `EntityRef.ordinal`） |
| 跨快照 lineage 过度外推 | 以为有 `resolveEntity` 就能跨任意特征链追踪边，结果撞 `EVOLUTION_CAPABILITY` 缺口（`extrude/loft/sweep` 等 false）、`E_ENTITY_DELETED` 或 `E_EVOLUTION_UNAVAILABLE` | 路线 C 仅作**转换期辅助映射证明**：先逐跳查 `hasEvolutionSupport(op, engine, kind)`，再实际跑 `resolveEntity` 并捕获异常 fail-closed；产物中只发最终锚定 Shape 的 `cad.edges(base).nth`；缺口登记到阶段 6 |
| selector 字符串与重定向/`to-fcstd` 冲突 | 路线 B 发 `'>Z'` 等字符串时：① `edges` 无 `TopoRefExpr` 导致 G3-1 `edgesAllRetargetable=true` 把基座改指链头、字符串求值域跟着变；② `to-fcstd` 当前只认 `.nth` 回放 | W3 接入前规定：selector 字符串若锚定原基座，必须显式阻止基座改指（或转换期在链头 `prev` 上也证明 selector 选中同一目标集）；同步扩展 `to-fcstd` 或在 `to-fcstd` 层把已证 selector 展开回静态 `EdgeN` |
| 上游 faijs 改动未进入转换器依赖（假验证） | `faijs-freecad` 从 `node_modules/@faicad/faijs`（npm `0.57.1`，**实体目录非软链**）加载，与 `C:\my\faijs` 目录独立；只改上游源码 + build 本仓不会生效 | 按 W3/§8 将上游构建产物通过 `npm pack` 安装、`file:`/`link:` 同步到 `node_modules/@faicad/faijs`，核对 `import.meta.resolve` 路径与 `dist/topology/evolution/*` mtime；`npm install` 可能按 lockfile 覆盖本地 link；长期正式接入走上游发版 + 本仓升级依赖（当前 `@faicad/faijs-all: ^0.57.1`） |
| bspline 面无法通过现有证书 | Surface::Filling 86 对象、sweep/loft 自由曲面 L3′ | 接入 `structural-witness` 通道与上游构造能力；无法证明时保持 L3′ |
| 转换耗时膨胀 | 大 BRP/大 compound 测量 100s+，`library2/068` 曾 12.3min | gate witness 与等价测量缓存；预算分级与静态预冻结只作临时边界；重样本 600–900s 回归 |
| 上游 op 缺失 | `split`/`booleanFragments`/`connect`/NURBS 未齐 | 登记能力需求并行推进；先做无依赖代理/翻译器子集；不硬编码特判 |
| 源档缺陷 | Compound Links 为空、Proxy 缺失、网格/三角面 | 单列“源档缺陷/能力边界”清单，保留 L3′ 并记录原因 |
| 口径漂移/被单件带偏 | 鞋模曾占调用 50%；跨时间基线混比 | 主指标产品级零 import；调用数剔除鞋模单列；每次汇报固定 fresh census 数据路径、faijs 版本（0.57.1）与 commit |

### 7.5 目标与 KPI

| 阶段 | 零 `import_brep` 产品（/503） | `import_brep` 调用（参考） | MATCH / roundtrip 守卫 |
|---|---:|---:|---|
| **0.58.0 W10 当前基线（2027-01-02 全量 fresh；502 analyzed + 1 timeout）** | **172 / 502 已分析（34.26%）**；含 import 330；`qq/飞羽2-4` 30 分钟超时未计入（0.57.1 旧行 1 import） | **2,652**（502 已分析；`qq/飞羽2-4` 旧行 1 次未计入） | 本轮未重跑全量 roundtrip/parity；W10 定向 roundtrip 2/2 PASS + v2 parity 1/1 MATCH；需排查 `qq/飞羽2-4` 性能回归 |
| 历史参照：0.57.1 fresh 基线（`out/census-057-baseline.json`，503/503） | 160（31.81%）；343 含 import；纯 L1 148 / 纯 L2 9 / 无几何 3 | 3,303 实测 | W0 基线（0.57.1，W10 前最近全量基线；W10 后未重跑全量 roundtrip/parity） |
| 历史参照：`09316dbf`（0.55 全量 fresh）+ 12-30 定向增量估算 | 159（31.6%）；344 件含 import，12-30 定向无新增归零 | 3,483 实测 → 估算约 3,479 | 0.55 估算 MATCH 498 / NEAR 4 / MISMATCH 0 / 无 truth 1（未经全量重跑确认） |
| 历史参照：P2 首批（0.55 `6134d171`） | 19 件定向无 import 上升；`cad.topo` 5 件 34 处但 import 均未变 | 持平 | 0.55 v2 MATCH 6 个样本；roundtrip PASS 记录 5 件（`073` 当时未做 roundtrip，12-30 已补 v2 parity MATCH）；这 5 件的选边在 0.57.1 已迁移为选择链 |
| 阶段 1 扩批完成（W0 后源 dressup 全量扩批 + 针对性证明/能力补齐） | ≥200（仅当 45 件 dressup 独占在 0.57.1 基线上仍全部成立且全兑现时，参考 `159+45=204`；以 0.57.1 fresh census 实测为准） | 视根认证与批量结果；同时记录 anchored（`retargetable=false`）与 retargetable 选择链占比 | 全量 503 converted+ran 不回退；定向样本 v2 MATCH（既有 NEAR 按基线 worst 核验不劣化）；任何产品相对同代码 HEAD 基线 import 不升 |
| 阶段 2–4 完成 | 260–300 | < 1,500 | 同上 |
| 阶段 5–6 完成 | 尽量逼近全量归零；仅保留有证据的内在残差 | 接近 0 | 同上 |

> 区间是路线目标而非承诺；每批以真实样本 roundtrip + FreeCAD v2 parity 和 fresh census 为准。反事实提醒：非 raw、非 Python 类别的 12-28 反事实上限约 335/493，到零 import 必须依赖阶段 2/3 与阶段 6 的上游演化/曲面/布尔能力。

### 7.6 实施交接卡（0.57.1 开工顺序、命令与完成定义）

> 顺序 **W0 → W1 → W2 → W3 → W4 → W5**（集合式身份见证）；**W6** 为后续阶段开工门槛。路径默认相对 `C:\my\faijs-freecad`；上游相对 `C:\my\faijs`；FreeCAD 源码相对 `../FreeCAD`（本机 `C:\my\FreeCAD` 已确认存在）。所有转换结论必须在**转换期**静态判定；转换器内部调用内核建模、`cad.edges(shape, sel)`、`lineageOfShape`/`resolveEntity` 并用 try/catch 收集静态证据是**允许的转换期行为**，产物脚本内禁止任何运行期试探/换边/兜底或降容差。

**W0 — 0.57.1 基线重测、迁移收尾与批处理工具改造（先做完再扩批）**

1. **既有未提交项的归属核对（已落地，勿重复改）**：
   - `src/convert.ts` 的 `gateOverrideOut`（读 Body 模块实际终端变量名）与 `src/n2-loft-module-import-e2e.test.ts` 的 P1-6 剪枝预期此前已提交落地，W0 只需在 0.57.1 回归中确认相关单测仍绿；若发现缺口再补测，不要回滚用户工作。
2. **在 faijs 0.57.1 下重测基线（承接 `c2e5b063` 全量验证缺口）**：
   - 全量 roundtrip 门禁清单回归：`node scripts/roundtrip-gate.mjs --all --report out/roundtrip-057-baseline.json`（若该脚本默认读 `scripts/roundtrip-pass.txt`，先确认其 `--all`/清单参数行为，命令以 `--help` 或脚本源码核对为准）。判据：退出码 0、`fail===0`、`skip===0`、通过数 == 清单条目数（当前 118 条）。若有失败，先区分是本仓 0.57.1 迁移遗漏（如 `__topo_` 重定向/锚定域问题）还是 0.57.1 内核差异，修完再继续。
   - 全量 fresh census：按 §8 命令输出到 `out/census-057-baseline.json`（`.md` 同名），刷新 §1/§4.1 的 0.57.1 真实 `import_brep` 产品数、零 import 产品数与调用数。
   - v2 parity：至少对 3 个被改写 fixture（`gears/timing_gear_example`、`library2/056`、`library2/099`）和 dressup 定向集跑 `scripts/fcstd-parity-gate.mjs` 确认 0.57.1 MATCH；资源允许时重跑全量 503 件生成新的 `rows.jsonl` 基线（替换对 `09316dbf` 的依赖）。
3. **修 `scripts/roundtrip-pass.txt` 排序与 `073` 补验**：
   - 当前第 104 行 `../library2/056.FCStd` 排在 `../library2/069.FCStd` 之后，移到 `../library2/017.FCStd`（第 101 行）与 `../library2/063.FCStd`（第 102 行）之间（序列 `014, 017, 056, 063, 069`；注意不要误动同名的 `fixtures/library/056.FCStd` 裸名条目）。
   - `../library2/073.FCStd`：它在 0.55 有 v2 parity MATCH（`out/fcstd-parity-dressup-073/parity.jsonl`），但**从未有 roundtrip PASS 记录且不在清单中**。必须在 0.57.1 下单独跑 roundtrip 拿到 PASS（报告 `fail=0, skip=0`）后，插入到 `../library2/069.FCStd` 之后。该清单改动随代码同 commit 或紧随 commit 双推（push 前先 pull）。
4. **改造批处理工具 `out/batch-dressup-check.ts`（或固化到 `scripts/` 下便于 review 与复用）**：
   - **去筛选过滤**：删掉第 11 行 `opHistogram.fillet+chamfer>0` 内建过滤（保留 `wanted` 匹配），改为支持 `--list <file>` 读入每行相对 `fixtures/` 的完整清单（202 件也能跑全）。传了清单就绝不静默漏项。
   - **同代码基线 `prevImport`**：先在本批基线代码上对清单预跑一遍写 `out/dressup-head-baseline-057.json`（`rel → importBrepCalls`），批跑时从该 JSON 读 `prevImport`，旧 census 值只放 `censusImport` 参考列。
   - **更新 0.57.1 指标字段**：第 24 行的 `topo`（正则匹配 `cad.topo(`）在 0.57.1 恒为 0，改为：
     - `edgeChains`：统计生成 `.faijs` 中 `cad.edges(...).nth(..., { kernel: 'occt' })` 链与 `cad.edges(base, selector, { kernel: 'occt' })` 选择器查询/显式 `Selection` 变量个数（含 `__topo_*` prelude 行声明与 stacked-chamfer 的 `sel` 行；直接按正则统计并单列无 kernel 的旧写法应为 0）；
     - `occtGeomCalls`：`occt.edgeN(`/`occt.faceN(`/`occt.vertexN(` 调用数（仅作为几何 Shape 形参有限例外的参考指标，不作 dressup 选边 KPI；旧 `cad.edgeN(` 应为 0）；
     - `retargetableChains` / `anchoredChains`：若从转换器诊断或 IR 账本可取则单列，取不到不强求，改用账本/裁决 evidence 计数。
     - 固定输出 `{rel, prevImport, censusImport, imports, l3, trans, preserved, edgeChains, geomEdgeCalls, fillet, chamfer, gaps, elapsed, ok, error?}`；`catch` 或 `s.zip` 缺失时输出 `imports: null, ok: false, error: ...`（杜绝 `undefined > prevImport` 恒 false 漏报）。支持 `--out <jsonl>` **覆盖写**本批文件，禁止跨批无去重追加。
   - 已实测当前旧脚本在 0.57.1 下执行 `npx tsx out/batch-dressup-check.ts library/074.FCStd` 能正常跑通（1.39s，`ok:true, imports:0, fillet:1, topo:0`），说明加载与转换链路健康，只需改过滤与统计口径。
5. **低风险注释/命名清理（不改行为，单独小 commit 或随 W0）**：
   - `src/topology-ref.ts` 头注释已在 `c2e5b063` 按 0.57.1 更新；可选把 `hasLegacyTopologyCallText` 重命名为 `hasForbiddenTopologySlotCallText`（或明确注释仅限 `topologySlotError` 内部使用），并保持 `GEOMETRIC_SUBSHAPE_CALLEES` 对 `occt.edgeN/faceN/vertexN` 的单独识别，同步更新 `src/topology-ref.test.ts`。
   - 可选：将 `DressupEdgeVerdict` 的 `argStyle: 'edgeN' | 'edgeRef'` 改名为 `'anchored' | 'retargetable'`（同步改 `feature-translate.ts` 与 `dressup-edge-verdict.test.ts` 等断言）；清理 `codegen.ts` 等处过时的 `cad.edgeRef`/`cad.edgeN` 发射注释。
   - **明确红线**：本步**不改** `static-subelement-resolver.ts` 的 `occt.edgeN/faceN/vertexN` 几何 Shape 输出，也不改 Binder 的 `op:'occt.edgeN'/'occt.faceN'/'occt.vertexN'` Call IR 和 `fillSurface` 的 `boundary` 结构（0.57.1 已迁到 `occt` 命名空间）；生成代码避免扩散 `faceN/edgeN/vertexN`，仅保留 §7.1.2 有限例外，不要为“清零 edgeN”误改几何形参契约。
6. **生成源 dressup 清单与验证**：
   - 生成 `out/dressup-batch-list.txt`（筛选规则见 W1 第 1 步，当前实测约 202 件）与 `out/dressup-head-baseline-057.json`。
   - 跑定向测试：`npx vitest run src/topology-ref.test.ts src/dressup-edge-verdict.test.ts src/feature-translate.test.ts src/codegen.test.ts src/filling-fillSurface.test.ts src/s2-binder-subelement.test.ts src/s1b-parametric-ordinal-witness.test.ts src/fillet-edgeN.test.ts src/dressup-face-expand.test.ts src/to-fcstd/topology-plan.test.ts src/to-fcstd/to-fcstd.test.ts` + `npm run typecheck && npm run lint && npm run build`（0.57.1 迁移 `c2e5b063` 实测 `typecheck`/`lint`/`build` 通过、全量单测 72 文件 900 测试通过；`to-fcstd.test.ts` 集成 50 passed / 63 skipped，本机 freecadcmd 检测不可用）。

**W0 执行记录（2026-12-31，本仓落地）**

- **代码与测试**：
  - `src/topology-ref.ts`/`src/topology-ref.test.ts`：`hasLegacyTopologyCallText` → `hasForbiddenTopologySlotCallText`（仅 `topologySlotError` 槽位检查使用，`GEOMETRIC_SUBSHAPE_CALLEES` 仍单独识别 `occt.edgeN/faceN/vertexN`）；`DressupEdgeVerdict.argStyle` → `'anchored' | 'retargetable'`，同步 `feature-translate.ts`、`dressup-edge-verdict.test.ts`；清理 `codegen.ts`/`convert.ts`/`to-fcstd/plan.ts`/`feature-translate.test.ts` 过时 `cad.edgeN`/`cad.edgeRef` 发射注释。
  - 新增 `src/batch-dressup-metrics.ts` + `src/batch-dressup-metrics.test.ts`（4 测试）与 `scripts/batch-dressup-check.ts`：去掉 `opHistogram.fillet+chamfer>0` 过滤，支持 `--list`/`--baseline-json`/`--out`（覆盖写）与 positional wanted；同代码基线 `prevImport` 从 JSON 读取，旧 census 仅作 `censusImport` 参考；输出 `edgeChains`（OCCT nth 链 + 显式 OCCT selector 查询/Selection）、`geomEdgeCalls`（`occt.edgeN/faceN/vertexN` 几何例外）以及 `legacyCadGeomCalls`/`nthMissingKernel` 违规计数（均要求 0）；`s.zip` 缺失/异常输出 `imports:null, ok:false, error`。
  - 验证：`src/topology-ref.test.ts`+`src/dressup-edge-verdict.test.ts`+`src/batch-dressup-metrics.test.ts` 18 passed；其余定向 8 文件 345 passed；全量 `npm run test:unit` **76 文件 920 测试全绿**；`vitest.integration.config.ts src/to-fcstd/to-fcstd.test.ts` **50 passed / 63 skipped**；`npm run typecheck && npm run lint && npm run build` 通过。
- **源清单与 0.57.1 同代码基线（已完成）**：
  - `out/dressup-batch-list.txt`：按源 `Document.xml` 中 `PartDesign/Part::Fillet/Chamfer` 扫描 503 件输入，**202 件**（排序去重、每行相对 `fixtures/`）。
  - `out/dressup-head-baseline-057.json`（同代码 HEAD + faijs 0.57.1 预跑，**202/202 `ok:true`**，`rel → importBrepCalls`）；辅助汇总 `out/dressup-head-summary-057.json`：`imports` 合计 **2,306**（含 import 199 件，零 import 3 件）、`edgeChains` **239**（33 件有选择链）、`geomEdgeCalls` **86**、`legacyCadGeomCalls` **0**、`nthMissingKernel` **0**、`fillet` 26 / `chamfer` 11（30 件有 dressup 调用）。相对旧 0.55 census 有 46 件变化（44 降、2 升：`library/055` 15→16、`library2/085` 8→9），后续 W1 回归以本 JSON 为 `prevImport` 基线。
- **`scripts/roundtrip-pass.txt` 与 073**：
  - `../library2/056.FCStd` 已移到 `017` 与 `063` 之间；`../library2/073.FCStd` 补验通过后插在 `069` 之后，形成序列 `014,017,056,063,069,073`，清单合计 **109 个非注释条目（文件 119 行）**。
  - `library2/073.FCStd` 在 0.57.1 下转换通过（`imports:4, edgeChains:8, chamfer:2, ok:true`）。此前 Node 执行路径在 `to-fcstd` `rehearse` 的大型 `import_brep` 资产上 >20min 未返回；提交 `f5ea31df` 将转换期 rehearsal 默认切换到 faijs-native headless 后端后，`node scripts/roundtrip-gate.mjs --only out/tmp-073-only.txt --report out/roundtrip-073-0571.json` 实测 **PASS 约 34s**：`total=1, pass=1, fail=0, skip=0`，detail `{roots:1, regenerated:12, matched:1, missing:[]}`，已按序插入清单。
- **native rehearsal 收尾（W0 续）**：
  - `native/rehearse-entry.ts` + `src/to-fcstd/native-executor.ts`：native OCCT 注入堆默认从宿主 16 MiB 提升为 512 MiB（可用 `FAIJS_NATIVE_OCCT_HEAP_BYTES` 调整），解决大样本 `injected HEAP exhausted`。
  - `src/to-fcstd/invalid-shape-inheritance.ts` + `convert.ts` + 单测：把从被豁免的外部导入（`import_brep`/`import_step`）继承 invalid 旗标的派生形状一并豁免，避免把源档自带无效 BREP 误报为本仓退化；4 测试通过。
  - `src/to-fcstd/rehearse.ts` + `rehearse-selection.test.ts`：执行前静态判定 native 负载上限——源码 192 KiB、资产 20 MiB，以及生成脚本 `cad.compound` 成员的 `cad.clone` 嵌套深度 > 2（050/051 深度 3 会卡死 native host；014 深度 2 仍走 native）；5 测试通过。
  - 验证：`npm run test:unit` 76 文件 920 测试全绿、`to-fcstd.test.ts` 50 passed/63 skipped、`typecheck`/`lint`/`build` 通过；3 个重写 fixture + 5 件 dressup 定向 v2 parity 仍 MATCH（`out/fcstd-parity-w0-rewritten/`、`out/fcstd-parity-dressup-w0-057/`）。
- **本轮已重跑的关键基线**：
  - **全量 roundtrip 109 条**：4 分片先跑 105/109，4 个重型样本（050/051 native rehearsal 600s 超时；092/093 30min gate 超时）改为直接 worker 重跑全部 PASS（050：roots 6/regenerated 36/matched 6，约 33.5min；051：6/34/6，约 27.4min；092/093：102/103/102，约 19/18.4min）；`out/roundtrip-057-baseline.json` 合并结果 **total=109, pass=109, fail=0, skip=0**。`scripts/roundtrip-pass.txt` 仍为 109 条（4 个重型样本原本已在清单中）。`scripts/roundtrip-gate.mjs` 样本级超时放宽到 60min（0.57.1 Node 路径下 050 约 33.5min，30min 会误杀）；CI parity job 总超时 240min。
  - **全量 fresh census 503 件**：`out/census-057-baseline.json/.md`，**total=503 / analyzed=503 / failed=0**（`sourceCounts.freshConvert=503`）。`092/093` 因默认 300s 单样本超时后用 `--timeout 1800` 补跑成功（均 `CONVERTED`，`importBrep=62`，已覆盖合并）；W1 202 行 imports 与 fresh census 逐件 **diffCount=0**（`out/verify-census-w1.mjs`）。聚合摘要：含 import 产品 343（68.19%）、零 import 160、纯 L1 148、纯 L2 9、`import_brep` 调用 3,303、`.brp` 资产 4,344、`sketchOnPlane` 4,153、`createSketch` 1,774（§4.1 已更新为 0.57.1 数字并保留 0.55 对比）。
  - **v2 parity**：W0 要求的 3 个重写 fixture + 5 件 dressup 定向集已 MATCH；全量 503 件 v2 parity 本轮资源不足未重跑（按 §7.6 W0 第 2 步“资源允许时”条款记录为遗留项）。

**W1 — 全量源 dressup 扩批与基线刷新（W0 已 commit 后纯跑数据，不改翻译逻辑）**

1. **按源档对象类型生成清单**：扫描 `out/p3-1-closure/parity/input-list.txt`（503 件，每行相对 `fixtures/`）对应的 FCStd `Document.xml`，凡 `<Object type>` 含 `PartDesign::Fillet`、`PartDesign::Chamfer`、`Part::Fillet`、`Part::Chamfer` 任一者即入选，写入 `out/dressup-batch-list.txt`（排序去重，每行相对 `fixtures/`，形如 `library/053.FCStd`）。`09316dbf` 语料实测为 **202 件**（其中 200 件在 `09316dbf` 含 import；0.57.1 基线重测后按 `out/dressup-head-baseline-057.json` 重新标注其中含 import 的子集，以源档重扫实时清单为全集，**绝不能用 `opHistogram` 的 34 件筛选**）。
2. **分批运行 W0 改造后的批处理工具**：每批 20–30 件，用 `--out out/dressup-batch-<i>.jsonl` 逐批覆盖写各自文件，不跨批混写同一 JSONL。可开 `$env:FAIJS_GATE_TRACE='1'` 把 stderr trace 收集到单独日志文件供 W2 归类（不要混进 JSONL stdout）。
3. **汇总与硬护栏**：
   - 合并 JSONL 后校验：**总行数 == 清单产品数，去重后 `rel` 集合与 `dressup-batch-list.txt` 完全相等**；
   - 任一行 `error` 非空、`imports == null` 或 `ok !== true` 时，单列失败并阻断本批验收（不得视为“import 未升”）；
   - 任何产品 `imports > prevImport`（W0 同代码 0.57.1 基线值）立即停下修回归；并用 W1 后的全量 fresh census 核对 503 件每一件相对 W0 0.57.1 基线 census 的 `importBrepCalls` 不升；
   - 报告写入 `docs/analysis/2026-12-31-p2-dressup-batch-057.md`：含每件 `prevImport → imports`、`edgeChains` 数、账本 L3′ 变化、anchored vs retargetable 选择链占比（能取则取）、回退/异常列表与归一 reason Top。
4. **定向 roundtrip 与 FreeCAD v2 parity（注意三份清单路径基准不同）**：
   - 先补跑 `library2/073.FCStd` 在 **0.57.1** 下的 roundtrip（W0 第 3 步若未做则此处必做）；再对 W1 中所有 dressup 选边有变化或 import 下降的样本跑 roundtrip 与 v2 parity。
   - **路径基准换算**：`dressup-batch-list.txt` 每行相对 `fixtures/`（如 `library/053.FCStd`）；`roundtrip-gate.mjs --only` 默认 `--corpus fixtures/library`（`library` 桶写裸名 `053.FCStd`，跨桶写 `../library2/056.FCStd`、`../qq/65-38.FCStd`）。可用一行 node 转换：相对 `fixtures/` 的 `rel`，roundtrip 项写 `rel.startsWith('library/') ? rel.slice('library/'.length) : '../' + rel`。报告写新文件名（不要覆盖用旧文件冒充新证据）。
   - roundtrip 命令：`node scripts/roundtrip-gate.mjs --only out/dressup-roundtrip-list.txt --report out/dressup-roundtrip-report-w1.json`。判据：退出码 0 **且**报告 `fail===0`、`pass` 等于目标样本数、`skip===0`（`skip` 不影响退出码，必须查报告）。
   - v2 parity 清单 `out/dressup-parity-list.txt` 每行相对 `--corpus`（默认 `fixtures`）：
     `node scripts/fcstd-parity-gate.mjs --list out/dressup-parity-list.txt --out out/fcstd-parity-dressup-batch-<批次id> --freecad C:/Users/YYY/AppData/Local/FreeCAD/bin/freecadcmd.exe --jobs 1 --timeout 300`
     该脚本内置 `--contract 2`、启动 `rmSync(out)` 清空 `--out` 目录、**任一行非 MATCH（或合约检查失败）整体 exit 1**。已核实 0.55 的 NEAR 4 件（`072/057/102/105`）与无 truth 的 `089` 源 `Document.xml` 都不含 Fillet/Chamfer，纯 dressup 批次不会直接撞上它们；后续若扩大混合清单，把基线非 MATCH 项单列核验不劣化。重样本 `--timeout` 可提至 600。
5. **维护 `scripts/roundtrip-pass.txt`**：
   - 每完成一个 fcstd 转换并通过 roundtrip PASS，立即按编号顺序插入对应桶位置（如 `../library2/073.FCStd` 在 0.57.1 补验 PASS 后插在 `069` 后，形成 `014, 017, 056, 063, 069, 073`）。仅 v2 MATCH 而未过 roundtrip 的不得写入。
   - 核对 `fixtures/library/MATCH/` 编号桶与清单对齐，确认 CI 默认 `--corpus fixtures/library` 下可解析。
   - `roundtrip-pass.txt` 是 CI 门禁配置，必须与使样本通过的代码改动同 commit（或紧随 commit）**推 `gitcode` 与 `origin` 双远端**（push 前先 pull）。
6. **W1 收尾与完成标准**：`npm run typecheck && npm run build` + 受影响单测通过；跑全量 fresh census 落盘刷新基线。**完成标准**：批处理行集与源 dressup 清单 100% 对齐；相对同代码 HEAD 基线无任何产品 import 上升；每个新增/改动选边或 import 下降样本 roundtrip PASS（报告无 skip/fail）+ v2 MATCH（或隔离核验的基线非 MATCH 不劣化）；`roundtrip-pass.txt` 有序更新并推送；批报告含选择链占比与回退原因汇总。**不以 `edgeChains` 条数本身当作去冻结完成度。**

**W2 — 回退 reason 归类（全部映射到 0.57.1 源码真实字符串）**

1. **先拿真实输出串建映射（以下均已对照 `src/dressup-edge-verdict.ts` 与 `src/static-subelement-resolver.ts`、`src/subshape-witness.ts` 原文核实，已删除的 `topo-key-witness` 串不再使用）**：
   - **C1 策略门与数据类（`adjudicateDressupEdges` `fallback(reason, style)`）**：
     - `<kind>-missing-base`（`<kind>` 为 `fillet` 或 `chamfer`）；
     - `<kind>-transformed-base:<baseType>`（如 `fillet-transformed-base:PartDesign::PolarPattern`）；
     - `chained-dressup`（`style:'chained-dressup'`，`bakedReason` 为 `fillet-chained-dressup-no-shape-asset:<baseName>` 或 `chamfer-...`）；
     - `chamfer-on-subtractive-base:<baseName>`；
     - `<kind>-non-partdesign-base:<baseType>`（如 `fillet-non-partdesign-base:Part::Fillet`）；
     - `<kind>-on-thicken-nameless`（Part `fillet`/`chamfer` on `Part::Offset`）；
     - `<kind>-all-edges-unsupported`（`useAllEdges`）；
     - `<kind>-edges-data-missing`（非 PD `entriesMissing`）；
     - `<kind>-no-edges`（无子或 `hasBaseSubs` 为 false 或空 ordinals）；
     - `<kind>-non-edge-sub`（`style:'non-edge-sub'`，含 `unexpandableSubReason` 时直接用自定义 reason 文本）；
     - `<kind>-edge-lineage-unresolvable: <remap.reason>`（**注意冒号后有一个空格**，匹配用 `startsWith('<kind>-edge-lineage-unresolvable:')`）；
     - `<kind>-face-expand-ordinal-unproven:<baseName>`；
     - `input.validate()` 返回的自定义字符串（查各调用点 `validate` 分支具体文案）。
   - **证明器/子元素解析层（解释为何 C2 `witnessProven=false` 或 Binder/Filling 未证）**：
     - `adjudicateDressupEdges` 内部 `proofs()` 只返回布尔（失败不直接吐 reason 串），因此 W2 归因 C2 失败原因时要从 `input.resolve`（`static-subelement-resolver.ts` / `subshape-witness.ts`）的 `reason` 或转换期诊断记录取，实际字符串包括：
       - `parametric-ordinal-witness-failed:<inner>`，其中 `<inner>` 为 `subshape-witness.ts` 的真实文本：`source signature error: ...`、`candidate signature error: ...`、`subshape cap exceeded: <total> > <MAX>`、`edge count <a> != <b>`（及 `face`/`vertex` 同理）、`edge<i> geometry <g1> != <g2>`、`edge<i> measure <m1> != <m2>`、`edge<i> point count differs`、`edge<i> point[<k>][<c>] ... != ...`；
       - `parametric-ordinal-out-of-range:<targetName>:edge<N>><count>`；
       - `target-ordinal-unproven:<targetName>`；
       - `invalid-edge-ordinal:<n>` 等 `static-subelement-resolver.ts` 前缀。
   - **Binder / 非 dressup 子引用相关（若混入同产品 L3′ 归因）**：`binder-subshape-unproven:<inner>`、`binder-subshape-unproven:target-ordinal-unproven:<name>`、`subshapebinder-makeface-edge-unsupported`、`binder-empty-support`（`feature-translate.ts:4090–4220`）。
   - 若转换器诊断中仍出现 `fallback-l3` 未细分原因或泛化 `shape-asset`，单列 `unclassified-shape-asset` 桶并补临时 trace，不用臆造前缀去 grep。
2. **分层归因（裁决结果 vs 底层证明失败）**：一个 dressup 回 `chained-dressup` 的 `fallback-l3`，可能既触发 C1 门又缺 C2 证明。W2 按“最终裁决命中的首个 `fallback-l3` reason”定**直接裁决桶**，同时用底层 proof `reason` 记录“为何未满足 C2 `release`”，两层分开列表，不混成一个互斥分母。
3. **计数口径（对象级主原因互斥、产品级标签可重叠）**：
   - **对象级主原因互斥**：每个未释放 dressup 对象按固定优先级选 1 个主原因（建议：源数据缺失 `no-edges`/`edges-data-missing`/`all-edges-unsupported` → 非边子元素 `non-edge-sub`/`face-expand-ordinal-unproven` → 基座变换 `transformed-base` → 链式/不稳基座 `chained-dressup` → 减材/非 PartDesign/Offset 基座 `on-subtractive-base`/`non-partdesign-base`/`on-thicken-nameless` → remap 漂移 `edge-lineage-unresolvable` → C2 证明失败细分（count/geometry/measure/point/cap/unproven/out-of-range）→ 边已参数化但产品 import 未降 `root-gate-or-other-frozen`）。各桶对象数之和 = 待释放 dressup 对象总数。
   - **产品级辅助标签（非互斥）**：产品标签允许重叠但注明“不可相加”；另给 exclusive 产品数与去重产品数。
   - `root-gate-or-other-frozen`（选边已全部参数化但 import 未降）单独进 W4，不与“dressup 选边未释放”混在同一失败分母。
4. **W2 完成标准**：待释放 dressup 对象 100% 落入唯一主原因桶（桶和 = 总数），给出产品去重覆盖数与 Top 10 原因，每个原因注明后续动作（W3 转换器证明增强 / W3 上游 evolution 或算子补齐 / W4 根链拆解 / 保留 L3′ 合法终点）。

**W3 — 按 W2 Top 原因逐项提升证明与能力（每项独立提交）**

- **若 Top 原因是 C2 签名不匹配（`count`/`geometry`/`measure`/`point` 差异）或 `target-ordinal-unproven`**：
  - 先确认候选基座 Shape 与源 `.brp` 是否本就不是同一几何阶段（例如链头已 union 了后续特征、或 FreeCAD 基座含 refine/Placement 差异）——若是基座变量选错，修正 `baseVar` 锚点到正确的直接保存态/基座变量，而不是放宽 `1e-8` 容差。
  - 对跨一层几何变化但边对应关系明确的基座，优先在转换器侧改进 `edge-remap` 的严格几何匹配（曲线类型、圆心/轴、端点、弧长测度联合），或接入**路线 C**：先逐跳 `hasEvolutionSupport(op, engineId, 'edge')` 过滤，再在转换期调 `resolveEntity` 并捕获异常 fail-closed，映射成功后发射 `topoRef` 锚定最终 Shape。为 `topoRef` 输出补单测断言最终字符串为 `cad.edges(base).nth(k, { kernel: 'occt' })`（且不含旧 `cad.edgeN`；生成代码除 §7.1.2 几何 Shape 例外外不出现 `faceN/edgeN/vertexN`）。
- **若 Top 原因是 C1 策略门（`chained-dressup`/`transformed-base`/`on-subtractive-base`/`non-partdesign-base`）未放行**：
  - 检查是否仅因 `releasePolicyGatesWithC2` 证书未接通或 `proofs` 部分边失败而未满足 `release`：优先补齐所有待选边的独立 C2/静态证明以合法触发 `release`；**不得**无证明直接关掉策略门，也**不得**为了凑证明把一条 dressup 拆成两次 `fillet`/`chamfer` 调用（拆调用会改变 OCCT 求值语义与圆角交集，除非有专门等价证明）。
- **若 Top 原因是改参稳健性或几何 selector 可表达的选边（路线 B 试点）**：
  - 按 §7.1.3 路线 B 实现转换期双条件证明（用公开 `cad.edges(candidateShape, sel, { kernel: 'occt' }).items({ kernel: 'occt' })` 求值 ordinal 集与目标集精确相等 + 源侧语义一致）。
  - 同步处理两个前置：① G3-1 重定向规则（selector 字符串锚定域必须与 `inputs[0]` 一致，必要时阻止改指链头或增加转换期链头集合相等校验）；② `src/to-fcstd/plan.ts`/`convert.ts` 对 selector 字符串/显式 Selection 的支持（0.57.1 已支持 `cad.edges(base, sel, { kernel: 'occt' })` 查询行与 Selection 变量经 `facts.edgeSelections/faceSelections` 回放；若直接发射裸 selector 字符串槽位仍需扩展或用已证 ordinal 集展开为 `EdgeN` 并补 `topology-plan.test.ts` 用例）。不解决这两点不默认大批量发射字符串 selector。
- **若原因是上游演化缺口（路线 C 遇到 `hasEvolutionSupport=false`）或上游算子本身 L3′**：
  - 登记并修改 `C:\my\faijs`：在 `packages/core/src/topology/evolution/capability.ts` 的 `EVOLUTION_CAPABILITY` 与对应 OCCT 算子的 lineage 捕获（`capture.ts`/算子实现）补齐所需 op 的 edge/face evolution；vertex 缺口同理。补上游 `resolveEntity` 单测。
  - **上游改动生效前置条件（必做）**：本仓 `node_modules/@faicad/faijs` 是 npm 安装的 `0.57.1` **实体目录（非软链）**，`package.json` 直接依赖 `@faicad/faijs-all: ^0.57.1`，`@faicad/faijs` 由依赖提升安装（已核实 `@faicad/faijs-all` 对 core 是外部 re-export，运行时单实例）。在上游 `C:\my\faijs` 改源码并构建后，必须把重建包通过 `npm pack` 安装或 `file:`/`link:` 同步到 `faijs-freecad/node_modules/@faicad/faijs`，并执行：
    `node --input-type=module -e "console.log(import.meta.resolve('@faicad/faijs/topology/evolution'), import.meta.resolve('@faicad/faijs/topology/entity'))"`
    确认指向已更新的 `dist` 且对应 `.js` mtime 已刷新、转换器重跑结果真的变化。注意 `npm install` 可能按 lockfile 覆盖本地 link；长期正式接入走上游发新版 + 本仓升级 `@faicad/faijs-all` 依赖。
- **W3 完成标准**：每次只处理一个 Top 原因，新增/修改样本在 **0.57.1** 下 roundtrip PASS（报告无 fail/skip）+ v2 MATCH（或说明后的基线 NEAR 不劣化证据），相对同代码 HEAD 基线 import 不上升，受影响单测补齐并通过 `npm run typecheck && npm run build`，记录对应 reason 前后数量；代码+单测+分析文档+新增 `roundtrip-pass.txt` 条目同一次（或紧随）commit 推双远端，**push 前先 pull**。

**W3-1 执行记录（2027-01-01，本仓落地；详见 `docs/analysis/2027-01-01-w3-1-unstable-chain-prefix.md`）**

- **前提**：本仓 `main` 先同步 `gitcode/main` 的 `5b4421df`（`@faicad/faijs-all` 0.58.0，`npm install` 后 0.58.0 生效）；0.58.0 下既有基线 `typecheck`/`lint`/`build`/全量单测 920 通过。以下 roundtrip/parity/单测均在最终代码 + 0.58.0 下重跑。
- **目标原因（W2 Top-1）**：`fillet/chamfer-edge-lineage-unresolvable: unstable-chain` **140 对象 / 52 产品**；源档静态分解为 prefix-unstable 73、suffix-only-unstable 38、non-PD-base（loose）25、base-unstable 4。
- **代码**：
  - `src/edge-remap.ts`：新增 `UNSTABLE_REPLAY_FEATURE_TYPES` 与 `unstableReplayChainReason`（只检查重放覆盖的链前缀 `[0..Base]`）；`src/convert.ts` 接入并把非 PartDesign 基座交给既有 loose-tree replay（删除一刀切拒绝）；`src/edge-remap.test.ts` +3 测试。
  - 附带修复 `src/gate-failure-order.ts`（`collectVariableDeps`/`partitionGateFailures`）+ `src/gate-failure-order.test.ts`（5 测试）+ `src/convert.ts` 接入：同一等价门 pass 的多失败根只冻结最上游一层，依赖失败根的下游根推迟下一 pass 重裁（消除 `library/006` 4→5 连带回归，并回收既有连带冻结的下游根）。`remap ok:false 不被 C2 绕过`、C1 策略门、ledger 不变量均未改。
- **结果**：52 件复测全部 `ok:true`，**13 件 import 下降、0 件上升、0 件失败**，imports 合计 **340→319（−21）**（`library/031` 14→11、`library/038` 7→6、`library/078` 6→5、`library2/020` 6→5、`library2/021` 12→11、`library2/030` 31→28、`library2/085` 9→4、`library2/097` 4→3、`qq/65-34 (1)` 1→0、`qq/65-36 (1)` 2→1、`qq/65-36` 2→1、`qq/fiml lader` 3→2、`qq/瓶子概念` 5→4）；`unstable-chain` 原因对象 **140→77**。
- **验收**：13 件变化样本 roundtrip **13/13 PASS**（fail=0/skip=0：`out/tmp-roundtrip-w3b.json` 11/11、`out/tmp-roundtrip-w3-added.json` 2/2）+ v2 parity **13/13 MATCH**（`out/tmp-parity-w3/` 11/11、`out/tmp-parity-w3-added/` 2/2，gateSummary/archive contract 全部通过）；`scripts/roundtrip-pass.txt` 按序新增 11 条（109→120）；`npm run test:unit` 77 文件 928 测试全绿，`typecheck`/`lint`/`build` 通过。

**W3-2 执行记录（2027-01-01，本仓落地；详见 `docs/analysis/2027-01-01-w3-2-replay-domain-gbox-sync.md`）**

- **前提**：HEAD `21ec9a43`（W3-1 已双远端推送）；`@faicad/faijs-all` 0.58.0。
- **目标原因（W2 Top-2）**：`fillet/chamfer-edge-lineage-unresolvable: replay domain drift` **98 对象 / 43 产品**（fillet 88、chamfer 10）。43 件轨迹普查：B4 count-diff 85 行、B5 equal-count-geom-diff 15 行；引用边为闭合边（顶点数 1）的 59/98 对象仍受 F-2 守卫约束。
- **代码**：
  - `src/feature-translate.ts`：新增导出双向棱柱口径 `bidirectionalReach(pair)`（仅无 expr 数值且静态异号返回 `{forward,backward}`，哨兵钳 1e4；带表达式返回 undefined），`bidirectionalPairExtrude` 复用；新增导出 `pocketCutDirSignOf`（含 `Direction` 与 `Reversed`）替换 Pocket 内联 `cutDirSign`；导出 `propScalar` 供重放同口径判定。
  - `src/edge-remap.ts`：新增 `replayBidirectionalExtrude`（镜像 `extrudeRangeKernel`：`translate(-n*backward)` + 单次 `extrude(n*(forward+backward))`），替换 `ThroughAll` 非单侧与通用 `SideType !== 'one'` 的旧双棱柱 fuse；路径选择改用 `sideReachPairSym(propScalar(...))` 符号对（表达式绑定长度在运行期走双棱柱，重放保持双棱柱，修复首轮 `library2/029` 1→5 回归与 `library/082` 假性 native）；Pocket `d` 改用 `pocketCutDirSignOf`。
  - 单测：`src/edge-remap.test.ts`（Midplane 回放更新为 translate+单次 extrude；新增表达式绑定回落双棱柱用例）+ `src/feature-translate.test.ts`（`bidirectionalReach` 与 `pocketCutDirSignOf` 共 2 用例）；临时 trace 埋点已移除。
- **结果**：drift 43 产品最终原因普查（`out/w3-2-reasons-final/`、`out/w3-2-reason-stats.json`）43/43 `ok:true`，**drift 对象 98→94、涉及产品 43→42**；释放 3 对象：`qq/山峰吊坠` Fillet（产品 imports **1→0**、fillet 1→2）+ `library2/063` Fillet001/Fillet002（imports 5→5、l3 9→7）；其余域对齐但未释放对象诚实保持 L3′（081/087/015/016/017/064/qiuwang 的 reason 重分类见分析文档）。指标池 `out/w3-2-pool-fixed/`（42 件）相对 W2 基线 imports 仅 `qq/山峰吊坠` 下降，0 上升；W3-1 52 件回归池 `out/w3-1-pool-check/` 52/52 `ok:true`、0 失败、imports 0 上升（仅 `library2/063` l3 9→7）。
- **验收**：`082.FCStd`、`../qq/山峰吊坠.FCStd` roundtrip **2/2 PASS**（fail=0/skip=0，`out/tmp-roundtrip-w3-2.json`；两件原已在 `scripts/roundtrip-pass.txt`，清单维持 120 条）+ v2 parity **2/2 MATCH**（`out/tmp-parity-w3-2/`：gateSummaryChecked=2、archiveContractChecked=2）；`npm run test:unit` 77 文件 931 测试全绿；`typecheck`/`lint`/`build` 通过。

**W3-3 执行记录（2027-01-01，本仓落地；详见 `docs/analysis/2027-01-01-w3-3-referenced-edge-degenerate.md`）**

- **前提**：HEAD `fb50f63c`（W3-2 已双远端推送）；`@faicad/faijs-all` 0.58.0。
- **目标原因（W2 Top-3）**：`fillet-edge-lineage-unresolvable: referenced edge degenerate` 61 对象 + 直接 `frozen edge N degenerate` 7 对象 = **68 对象 / 21 产品**（`out/w3-3-degen-objs.json`）；根因是闭合圆引用边 `fp.length<2` 被 `replayFilletLikeOp`/F-2 守卫一刀切拒绝、重放链无法用 seam 无关身份匹配闭合圆、周期面 seam 边位置/方向漂移导致 `replayDomainMatches` 域漂移，以及释放上游后下游 native 的 C2 序号见证把 seam 线位置差异误判为漂移。
- **代码**：
  - `src/edge-remap.ts`：新增 `ClosedCircleKey`/`closedCircleKey`/`sameClosedCircleKey`；`replayFilletLikeOp`/`replayChain` 支持闭合圆引用（非圆闭合边仍判 degenerate）；`replayDomainMatches` 周期面 seam 容忍（逐面统计 `faceCount`，仅双侧单面 seam 边按类型/长度+直线方向平行补配，非 seam 边仍逐条精确指纹对应）；`computeEdgeOrdinalRemap` 新增 `matchClosedCircleOrdinals`（开放边原指纹唯一匹配、闭合圆要求冻结/重放两侧 `faceCount===2` 且圆几何唯一匹配）。
  - `src/subshape-witness.ts`：闭合曲线采样 3 个唯一等分点 + 圆不变量比对；新增 `extractOrdinalSeamInfo`/`compareWithSeamInfo`，仅双侧同序号单面 seam 边忽略位置（仍校类型/测度）、双侧 seam 顶点忽略位置，分类不可用时退回严格比对。
  - 单测：`src/edge-remap.test.ts` +6、`src/s1b-parametric-ordinal-witness.test.ts` +3；临时 debug 埋点已清除。
- **结果**：21 产品最终原因普查 21/21 `ok:true`（`out/w3-3-census-final.jsonl`），imports 合计 **78→75（−3）**、0 产品上升，released 对象 50→57；释放/恢复 9 对象：`library/098` Fillet001（imports 2→1）、`qq/香氛喷雾` Fillet/Fillet002/Fillet003/Fillet005/Chamfer/Chamfer002（imports 7→5、fillet 0→6，Fillet001/004 经 seam 容忍见证保持 native）、`qq/录音笔` Fillet001、`qq/三星g9` Chamfer；如实登记 `qq/香氛喷雾` Chamfer001/003 由 native 回退 L3′（需重放域圆锥 seam 方向匹配，实验性放宽会触发运行期 `nth(10)` 越界，已回退 fail-closed）。目标 68 对象中 3 个 released，其余解除本层阻塞后重分类为后续原因（26 `chain replay matched 0`、26 上游非圆闭合边 Fillet028…050 degenerate、3 fuse 失败等）；含 degenerate reason 对象 73→30。
- **验收**：`098.FCStd`、`../qq/三星g9.FCStd`、`../qq/录音笔.FCStd`、`../qq/香氛喷雾.FCStd` roundtrip **4/4 PASS**（fail=0/skip=0，`out/tmp-roundtrip-w3-3.json`）+ v2 parity **4/4 MATCH**（`out/tmp-parity-w3-3/`：gateSummaryChecked=4、archiveContractChecked=4）；`scripts/roundtrip-pass.txt` 按序追加 3 个新 MATCH 条目（120→123）；`npm run test:unit` 77 文件 940 测试全绿；`typecheck`/`lint`/`build` 通过。

**W3-4 执行记录（2027-01-01，本仓落地；详见 `docs/analysis/2027-01-01-w3-4-closed-curve-and-chain-replay.md`）**

- **前提**：HEAD `46b3ace7`（W3-3 已双远端推送）；`@faicad/faijs-all` 0.58.0。
- **目标原因**：① 上游 Fillet 引用非圆闭合边（Groove/BSpline，26 对象，集中于 `library2/015/016/017`）；② 链重放 `a referenced edge matched 0 chain edges`（26 对象）与 `chain replay fuse failed`（3 对象）。
- **代码**：
  - `src/edge-remap.ts`：多岛轮廓分层与 `kernel.makeCompound`；非圆曲线段复用运行期同源 `toContourBlueprints`/`liftCurve2dToPlane`/`makePlane` 精确抬升；raw `revolve` axis 统一对象签名；减性刀体 plan 逐 op 重放（`planContoursToSketch`/`buildContourFaceOnPlan`/`obliqueShearOfPlan`/`replaySubtractiveToolPlan`，含 `generalTransform`、fuzzy `booleanOp` cut）；`ClosedCurveKey`（32 等分采样）+ `sameClosedCurveEdge` 跨内核 `projectPointOnEdge` 兜底；开放边同端点重复指纹用曲线身份消歧（`edgeCurves`/`sameOpenCurveEdge`/`selectFilletEdgeHits`）；`Revolution`/`Groove` `ReferenceAxis` 不可解析时 reset 为冻结 Shape base；布尔分割粒度不同的 `shapeGeometricallyEquivalent && edgeSetsCoincide` 边界等价兜底（严格体积/面积/质心/bbox + 双向边覆盖，fail-closed）。
  - `src/feature-translate.ts`：导出 `SUBTRACTIVE_TOOL_FUZZY = POCKET_PRISM_FUZZY`（1e-6）。
  - `src/codegen.ts` / `src/convert.ts`：BaseFeature 祖先链 helpers（`featureBaseChain`/`activeChainByBody` 等），重放链使用 `featureBaseChain(...) ?? bodyFeatureNames(...)`；把 `subtractiveToolPlans` 传入 `computeEdgeOrdinalRemap`。
  - `src/dressup-edge-verdict.ts`：`isPd && paramProven` 的 `argStyle` 由 `anchored` 改 `retargetable`，避免参数化序号见证锚定 Pad 导致运行期 `nth(...)` 越界（对应单测同步更新）。
  - 单测：`src/edge-remap.test.ts`、`src/codegen.test.ts`、`src/dressup-edge-verdict.test.ts` 更新/新增；清理全部临时 `FAIJS_DEBUG_*` 埋点。
- **结果**：13 个共同产品 imports **53→50（−3）**、0 产品上升，released 对象 **43→146（+103）**；015/016/017 三件全部 dressup 对象 released（27/27、27/27、16/16，共 70/70）；`matched 0 chain edges` 标签 35→0、`chain replay fuse failed` 标签 11→0；`qq/录音笔` imports 1→0（fillet 0→4）、`qq/FIML STD` imports 5→3（chamfer 0→2）、`qq/曲面头盔建模实例` released 2/16→8/16。如实登记 `qq/播放器` 4 个下游 Fillet 由 native 转 `chained-dressup`（imports 1→1 未回退，总 released 9→12）。015/016 的 Body 根终端 gate 仍整根 `import_brep`（imports 15→15），roundtrip 仍 FAIL `Body028 root not reproduced`，已披露且不纳入 pass 清单，转 W4 根链拆解。
- **验收**：`../qq/FIML STD.FCStd` roundtrip PASS（`out/tmp-rt-fimlstd.json`）+ v2 parity MATCH（`out/tmp-parity-w3-4-fimlstd/`）；regression 6 件（`library2/017.FCStd`、`library/098.FCStd`、`qq/fiml lader.FCStd`、`qq/录音笔.FCStd`、`qq/香氛喷雾.FCStd`、`qq/三星g9.FCStd`）roundtrip **6/6 PASS**（`out/tmp-roundtrip-w3-4.json` 017 + `out/tmp-rt-a.json` + `out/tmp-rt-b.json`）+ v2 parity **6/6 MATCH**（`out/tmp-parity-w3-4/`）；`015/016` roundtrip FAIL 如实披露；`scripts/roundtrip-pass.txt` 追加 `../qq/FIML STD.FCStd`（123→124）；`npm run test:unit` 77 文件 946 测试全绿；`typecheck`/`lint`/`build` 通过。

**W4 — 已发选择链但产品 import 未降的拆解（2027-01-01 已执行，详见 `docs/analysis/2027-01-01-w4-root-witness-and-dressup-successors.md`）**

- 根终端：`crossKernelPolicyForReason` 白名单纳入 `structural`；`pairWitnessFaces` 跨类型配对、`surfaceSampleMaxDist` 裁剪域采样、未裁剪敏感面 bbox 预筛 2e-2；`to-fcstd` 把 `applyMatrix` 纳入 computed 快照；roundtrip 判据改为体积/重心/表面积积分不变量严格比对 + 松 bbox 粗合理性检查。015/016 imports **15→1**（仅 Body020 诚实 L3′），Body028 根复现，roundtrip **15/15 PASS**，回归 014/017/056 3/3 PASS，清单 124→126。
- 后继原因：圆锥接缝母线旋转的 `replay domain drift`（`sameConeSeam`）与 `ChamferType=2`（重放 + 45° 静态等距改写）已落地；`chained-dressup` / `chamfer-on-subtractive-base` 的残余定位为 C2 全序列见证对内部基座边序/圆不变量漂移，保持 fail-closed，归属后续「集合式边身份见证」工作包。
- v2 parity：014 MATCH；015/016 不在 CI 关键回归名单，本地 015 MISMATCH（Body028 `optimalBoundingBox` 控制凸包差 0.0056，`vertexBBox` 见证 3.1e-9）、016/017 NEAR（GProp 积分噪声 1e-5–7.8e-5），如实披露、不伪造见证。

**W5 — 集合式子形状身份见证（2027-01-01 已执行，详见 `docs/analysis/2027-01-01-w5-set-identity-witness.md`）**

- C2 全序列见证增加 `set-identity` 分支：严格全序列失败时，要求 edge/face/vertex 三类签名多重集完全相同并给出双射 `ordinalMap`；`static-subelement-resolver` 与 `dressup-edge-verdict` 发射映射后的候选序号。`GATE_TOLERANCE=1e-8` 与 fail-closed 不变，无运行期试探。
- 实测：`qq/三星galxy t9.FCStd` imports **2→1**、`qq/播放器.FCStd` **5→4**；roundtrip 4/4 PASS（含 015/016），清单 126→128；CI v2 parity 9/9 MATCH；单测 77 文件 955 全绿。
- 残余 `chained-dressup`（`三星g9` `Fillet005`、`iPhone se5` `Chamfer002`/`Chamfer` 等）经 `set-diag` 证实是内部基座真实几何漂移（0.55 mm 顶点位移、倒角整体移位）与 ~1.9e-7 单精度噪声，不是枚举序置换；继续 fail-closed，归属阶段 3 前驱链重放 / 基座重建能力。

1. 找出所有 **dressup 选边已参数化（发 `fillet`/`chamfer` 且 `edges` 为选择链或已证 selector）但产品 `imports === prevImport && prevImport > 0`** 的产品（0.55 典型如 `library2/056` 20 处选边、`library2/073` 8 处选边；0.57.1 名单以 W1/W0 数据为准），列出剩余 L3′ 对象类型、reason 与根终端 gate 结果（从 fresh census + 映射账本 + parity `rows.jsonl` 读取）。
2. 区分两类：A. 剩余冻结对象本身可翻译（进入阶段 2–4 对应工作包）；B. 剩余对象已 native 但根 gate/DCE 裁掉（进入阶段 5 根链认证，不在 dressup 代码里打补丁）。
3. 每个产品输出拆解条目（汇总成 `docs/analysis/...` 表格）：`prevImport → imports`、剩余 L3′ 列表、根 gate 原因、下一步所属阶段。
   **W4 完成标准**：上述每个产品都有“剩余冻结清单 + 归属阶段”，不以“选边已改选择链”视为完成。

**W6 — Python 代理 CompoundFilter 静态翻译（2027-01-01 已执行，详见 `docs/analysis/2027-01-01-w6-compound-filter-static.md`）**

- 阶段 2 首批 `CompoundTools.CompoundFilter._CompoundFilter`（498 对象/25 产品，全部 `specific items`）：`src/compound-filter.ts` 严格代理识别 + FreeCAD flags 语义 + 转换期静态子件计划（`selectBaseSelf`/`preNormalizeSolid` 兼容 faijs `import_brep` 单 solid 解包与原生布尔保留 compound 差异）；`feature-translate`/`codegen` 发射 `cad.childShapes(Base)[idx]` 或 `cad.compound`，计划不成立 fail-closed 走自身 L3′/baked；`to-fcstd` 合成 childShapes computed 快照节点；等价门仅对 `compound-filter-*` 归 `structural-witness`。无运行期试探，容差不变。实测 25 个 CF 产品 imports **1092→812**（19 降 6 平 0 升，失败 0，brp 资产 1263→929）；定向 roundtrip 4/4 PASS，FreeCAD v2 parity 4/4 + CI 9 件 9/9 MATCH；`scripts/roundtrip-pass.txt` 128→130（新增 `../qq/01.FCStd`、`../qq/拆分目标实例.FCStd`）；单测 78 文件 970 全绿。其余 FilterType 分支（bypass / collision-pass / window-*）在语料中为 0，**暂停**（没有真实样本无法验证代码正确性，不写未验证代码）；后续 A/B 类继续按门槛推进（见 W6b 记录）。

- 阶段 2（Python 代理）：按 `docs/analysis/2026-12-30-python-proxy-usage-analysis.md` 的 A 类静态可展开序开工；CompoundFilter 仅对 Base 可转换期静态展开子列表的分支先行，Base 为 L3′ 的分支先核对 0.57.1 脚本面几何子形状提取能力，缺能力则登记 `op-gap`（非 block 终态）；B 类先向上游提 op 需求，不造硬编码特判。

**W6b — 阶段 2 A 类：Draft Clone 新别名（2027-01-01 已执行，详见 `docs/analysis/2027-01-01-w6b-draft-clone-alias.md`）**

- `draftobjects.clone.Clone`（139 对象/10 产品，全 `Fuse=false`、单/空 Objects、无 ForceCompound）：`src/feature-translate.ts` 识别新别名并入既有 P1-2 clone 发射链（`cad.place(base, basePl⁻¹) → cad.scale → cad.clone`），多对象/不可解析基座保持 L3′ fail-closed；新增单测。实测 10 产品 imports **372→356**（4 降 6 平 0 升，失败 0），`cad.clone` 55→77；`qq/TWS.FCStd` roundtrip PASS + FreeCAD v2 MATCH，import 11→10；`scripts/roundtrip-pass.txt` 130→131。语料为 0 的 CompoundFilter 其它 FilterType 分支明确暂停（无真实样本无法验证正确性）。单测 78 文件 971 全绿，CI 9 件 v2 parity 9/9 MATCH。

**W6c — 阶段 2 B 类：BOPTools `FeatureSlice` 静态翻译（2027-01-01 已执行，详见 `docs/analysis/2027-01-01-w6c-boptools-slice.md`）**

- `BOPTools.SplitFeatures.FeatureSlice`（73 对象/30 产品，全部 `Mode=Split`、`Tolerance=0`）：转换期静态发射 `cad.split(Base, [Tools…])`，非零容差/非 Split 模式/输入不可解析保持 L3′；冻结 Shape 为「无 solid 但含 shell」的面壳 Slice 由 `surfaceShellShapeAssets` 静态守卫保持 L3′（避免 `cad.split` 退去 shell 包装导致 v2 shell 计数 1→0 的 NEAR 回归，几何数值不变）。配套修复：`propEnum` 真实 `Integer+CustomEnumList` 枚举解析、冻结覆盖 call 的终端/DCE 依赖跳过原始 inputs、等价门 slice 候选整轮回滚 + 纯静态 import 计数比较（仅回退更少才回滚）。实测 30 产品 imports **830→815**（7 降 23 平 0 升，失败 0；存活 `cad.split` 8 调用/5 产品），受影响 pass-list 8 件 roundtrip 8/8 PASS + v2 parity 9/9 MATCH（含 `01/02` 恢复 MATCH），CI 9 件 v2 parity 9/9 MATCH；`scripts/roundtrip-pass.txt` 按序追加 `../qq/ship.FCStd`、`../qq/testaglin.FCStd`、`../qq/LOCK-TISSO.FCStd`（142→145 行）；单测 78 文件 976 全绿。`FeatureBooleanFragments`（48/15）与 `FeatureConnect`（70/17）仍待上游 `booleanFragments`/`connect` op 能力，按门槛先核实上游语义后再接线。
- **W7（阶段 2 A 类）ArchSectionPlane 辅助平面（2027-01-02 已执行，详见 `docs/analysis/2027-01-02-w7-arch-section-plane.md`）**：复用 Draft 2D 静态 L2 解析轮廓重建（`extractDraftDrawing` → `cad.sketchOnPlane`），`isArchSectionPlaneObject` 仅识别内置 `ArchSectionPlane._SectionPlane`；5 个含 Section 产品 imports **210→184（-26，26 个 Section 对象全部零导入）**；`library2/003`、`005`、`008`、`009` roundtrip 新 PASS 并写入 `scripts/roundtrip-pass.txt`；5 件 v2 parity 5/5 MATCH，CI 9 件 v2 parity 9/9 MATCH；单测 78 文件 977 全绿。`library2/001` roundtrip 仍 SKIP 于既有 `sketchOnPlane` rational/trim 上游缺口。
- **W7b（阶段 2 A 类）BasicShapes TubeFeature + Part::Compound 恒等 App::Link 别名（2027-01-02 已执行，详见 `docs/analysis/2027-01-02-w7b-basic-tube-compound-link.md`）**：`BasicShapes.Shapes.TubeFeature` 静态发射 `cad.cylinder`/`cad.subtract`；`Part::Compound` 解析恒等单 `App::Link` 为 linked object 变量（`SectionCutCompound → Tube_CutLink → Tube`）；2 个 Tube 产品 imports **4→1（-3）**，`qq/圆环` 达 0 import，`qq/圆环 (1)` 剩 1 个既有 ShapeBinder empty-support fallback；2 件 roundtrip PASS 并写入 `scripts/roundtrip-pass.txt`，2 件 v2 parity 2/2 MATCH，CI 9 件 9/9 MATCH，单测 78 文件 980 全绿。
- **W8（阶段 2 A 类）Draft Array / Draft PathArray / ArchBuildingPart.BuildingPart / JoinFeatures._PartJoinFeature（2027-01-02 已执行，详见 `docs/analysis/2027-01-02-w8-python-proxy-a-class-array-patharray-buildingpart-partjoin.md`）**：新增 `src/arch-buildingpart.ts`（递归组展开 + 保存态 BREP 逐 solid 面数静态计划，发射 childShapes 逐面提取）、`src/partjoin.ts`（同 occt 内核静态复刻 cut + shapeOfMaxVol 子件序号）、`src/patharray.ts`（单 edge line/circle 等弧长副本变换计划）；`feature-translate.ts` 重写 Draft Array（删除 `W8_UNFREEZE`，ortho `rect_placements` 顺序/零计数轴与 polar `IntervalAxis`/count≤1 语义，失败按 shape carrier 回 L3′ 或 baked）；`codegen.ts` 增加 `keepInMain` 路由标记修复 PathArray 副本被误路由进 Body 模块（`qq/41` native gate PASS）；`convert.ts` 预计算并透传三计划。45 个目标产品 177 个目标对象 native **8→163**（Array 129 native、PathArray 33 native、BuildingPart 1 native；10 Array + 2 PathArray + 1 PartJoin 门禁冻结 L3′、1 BuildingPart 保持 datum）；45 产品 imports **916→775（-141）**，26 降 19 平 **0 升**，转换 45/45 ok；`library/095` PartJoin 因内核布尔容差 ~1e-7 门禁失败冻结 L3′（imports 不变），`qq/钻石面案例` PathArray 因既有根链 DCE 未发射（imports 1→1，roundtrip root 重现失败归阶段 5，样本不在 pass-list）；roundtrip 定向 8/8 PASS（样本均已在 `scripts/roundtrip-pass.txt`），FreeCAD v2 parity 5/5 MATCH，单测 79 文件 993 全绿。
- **W9（阶段 2 A 类）ArchComponent.Component 纯 Base 拷贝/refine（2027-01-02 已执行，详见 `docs/analysis/2027-01-02-w9-arch-component.md`）**：新增 `src/arch-component.ts`（静态检查 CloneOf/Additions/Subtractions/Axis/Host 反引用，用同一 occt 内核读 Base 保存态 `.brp` 判定是否含 solid）；`feature-translate.ts` 追加 ArchComponent 分支（剥离 Base 自身 Placement → `baseHasSolids ? cad.unifySameDomain : cad.clone`，对象自身 Placement 由 codegen M8.3 施加）；`codegen.ts`/`convert.ts` 透传预计算计划。`library2/011` 4 个 ArchComponent（Base=Fusion/Box/Box001/Array）全部 native + 等价门禁 PASS，**该产品 imports 4→0（相对 W7b 基线 6→0）**，整件 `l3Prime:0`；roundtrip PASS 并按序写入 `scripts/roundtrip-pass.txt`（`../library2/009.FCStd` 与 `../library2/014.FCStd` 之间），FreeCAD v2 parity 1/1 MATCH，typecheck/lint/build 通过，单测 80 文件 996 全绿。
- **W10（阶段 2 A 类）ArchPanel._Panel 单面挤出/多 sheet/clone 与 ArchStructure._Structure 纯 Base solid refine（2027-01-02 已执行，详见 `docs/analysis/2027-01-02-w10-arch-panel-structure.md`）**：新增 `src/arch-panel.ts`（同 occt 内核读 Base 保存态单面/自动法向，静态校验 Thickness/Sheets/CloneOf 并拒绝 Offset/Wave/Material/Additions/Subtractions/Axis/Host）、`src/arch-structure.ts`（Base 含 solid 的纯拷贝/refine 计划）；`feature-translate.ts` 发射 `cad.extrude` + `cad.unifySameDomain` / `cad.place` + `cad.compound` / `cad.clone`，`LINK_INPUT_PROPS` 增补 `CloneOf` 排序依赖；`codegen.ts`/`convert.ts` 透传两计划。`library2/013` 3 个 ArchPanel 全部 native + 门禁 PASS，**imports 3→0**；`library/040` Structure029 静态计划成立但继承 Base B-spline 面被等价门 `cross-kernel-sensitive:surface:bspline` 冻结 L3′，imports 3→3 不变；roundtrip 2/2 PASS（`../library2/013.FCStd` 按序写入 `scripts/roundtrip-pass.txt`，`040.FCStd` 已有条目），FreeCAD v2 parity 1/1 MATCH，typecheck/lint/build 通过，单测 81 文件 1004 全绿。
- **W11（2027-01-02，阶段 2 A 类残余）Draft BSpline / BezCurve 上游 L1 翻译（已完成，详见 `docs/analysis/2027-01-02-w11-draft-bspline-bezcurve.md`）**：新增 `src/draft-curve.ts`（精确识别 `Part::Part2DObjectPython` + `draftobjects.bspline.BSpline` / `draftobjects.bezcurve.BezCurve`，静态读取 `Points` VectorList/Closed/Parameterization/Degree；Closed、`Parameterization != 1.0`、多段/非法 Degree、Points 缺失或畸形均计划失败并保持 L3′）；`feature-translate.ts` 发射 `cad.interpolateCurve(Points,{periodic:false})`（BSpline）与 `cad.nurbsCurve` + `cad.wireFromEdges([curve])`（单段 open BezCurve）；`codegen.ts` 渲染 `wireFromEdges` 数组实参，`convert.ts` 透传计划，`src/to-fcstd/plan.ts` 补 `nurbsCurve` 白名单。语料 12 产品定向核对：**131 个非平面 BSpline + 1 个 BezCurve = 132 个对象全部 L1 原生**；`import_brep` 调用 **304→177（−127）**、`.brp` 资产 **372→240（−132）**；`qq/百花缭乱` 116→5（−111）、`qq/face` 8→4、`qq/02` 14→10、`qq/艺术瓶子纹理` 26→23、`qq/01` 11→9、`qq/ship` 23→21、`library2/079` 9→8；`qq/benz`/`qq/demo` 维持 68/21（其平面 BSpline 仍由 `draft-draw` L2 处理）；`qq/绿松石吊坠案例` 2→2（资产 13→11，未达 0 import）。验证：roundtrip `library2/079` PASS（roots 3/matched 3，按序写入 `scripts/roundtrip-pass.txt`）、`qq/01`/`qq/face` PASS；FreeCAD v2 parity `library2/079` 1/1 MATCH；单测新增 `src/w11-draft-curve.test.ts` 9 测试，全量单测 82 文件 1013 全绿；typecheck/lint/build 通过。
- **W10 后全量 census 刷新 + Draft BSpline/BezCurve 路线评估（2027-01-02）**：
  - 全量 fresh census 已落盘 `out/census-058-w10.json/.md`（8 分片，`faijs=0.58.0`、`gitHead=cef7374a`、503 输入）：**502 成功分析 + 1 超时**（`qq/飞羽2-4`，0.57.1 旧值为 1 import/3 assets，当前 30min 未完成，已登记异常）；已分析口径下含 import 产品 **330**、零 import **172**、调用 **2,652**、`.brp` 资产 **3,461**、`sketchOnPlane/createSketch/profile` 调用 **4,182/1,966/25**；详见 §4.1 与 §7.5。
  - Draft BSpline/BezCurve 路线评估已写入 `docs/analysis/2027-01-02-draft-bspline-bezcurve-route-eval.md`：语料 12 产品/136 对象（BSpline 135 全部 `Closed=false`/`MakeFace=true`/`Parameterization=1.0`，4 个平面对象已由 `draft-draw` L2 翻译；1 个 BezCurve 在 `library2/079`）；faijs 0.58 **上游 L1 路线已可精确复现 136/136**（`cad.interpolateCurve(Points,{periodic:false})` 对应 135 BSpline，偏置/最大差 ~4.5e-18；`cad.nurbsCurve` + `cad.wireFromEdges` 对应 BezCurve，差 0），无需新上游 API，也不建议以 L2 为主路径；若实施预计 −132 次 `import_brep`（3,303→3,171 基线估算，当前 502 口径下同类受益对象 131 BSpline +1 BezCurve）并使 `qq/绿松石吊坠案例` 2→0 归零。L2 仅保留为未来非 `Parameterization=1.0`/Closed 等 exotic 配置退路；等待确认后可作为下一 W11 实现。
- **P0 修复（2027-01-02）`qq/飞羽2-4.FCStd` 在 faijs 0.58 下转换超时**：根因是 0.58 的 `cad.compound` 运行期对成员计算 `computeCompoundMetrics` → `kernel.getVolume`，该样本的单 Body 终端 (`Boolean.Shape` / `Body.Shape` 等 L3′ 导入资产) 上 `getVolume` 无限耗时；原 `codegen.ts` 对 `singleBody && finalMain.length===0` 仍用 `cad.compound({ members:[assembly] })` 包裹，且同核等价门把继承终端变量 `assembly` 的 `Body` 根当作参数化候选再次测量 `Body.Shape`。静态修复：`codegen.ts` 新增 `collectStaticImportOnlyVariables`（沿纯恒等别名链解析到 `cad.import_brep` 的变量集合），此类单 Body 根部改为直接 `let product = assembly;` 不再 compound 包裹；`convert.ts` 在 gateSources 构建时跳过终端已是纯 L3′ import 别名的根/对象（与既有 `genObj.calls` 含 `import_brep` 跳过同口径，不引入运行期试探/兜底或超时阈值）。实测 `src/cli.ts` 4.3s、`dist/cli.js` 3.1s 均 `ok:true, gaps:[]`（`translated:8, l3Prime:2, modelKind:solid`）；新增 `src/static-import-only.test.ts`；typecheck/lint/build/全量单测 83 文件 1015 全绿。全量 503 census 待后续刷新。
- **W12（2027-01-02，阶段 2 A 类残余）Draft Wire / Draft._Wire 3D 折线静态翻译（已完成，详见 `docs/analysis/2027-01-02-w12-draft-wire.md`）**：新增 `src/draft-wire.ts`（按 FreeCAD `wire.py::execute` 纯 Points 分支：首尾相等归一化闭合、`Closed && len>2` 走 `cad.wire(...,{closed:true})` + 可选 `cad.faceFromWire`、否则开放 `cad.wire(...,{closed:false})`；Base/Tool/Subdivisions/FilletRadius/ChamferSize 非零或非平面 MakeFace 保持 L3′）；`convert.ts`/`codegen.ts`/`feature-translate.ts` 接线并新增 `src/w12-draft-wire.test.ts`（8 用例，全量 84 文件 1023 全绿；typecheck/lint/build 通过）。20 个含 Wire 代理产品全部重转 `ok=true,gaps=0`，15 个非平面 3D Wire native（`library2/025` 4、`qq/devsurface` 4、`qq/honeyhole` 3、`qq/壹式吊坠` 2、`qq/启明星` 1、`library2/079` 1），相对 pre-W12 减少 15 次 `import_brep`；受影响且列入 `roundtrip-pass.txt` 的产品 roundtrip 3/3 PASS（079/启明星/壹式吊坠），`library2/079` FreeCAD v2 parity MATCH（worst=0）。
- **P0b 修复（2027-01-02，W13 全量 census 暴露）门账本 `unproven-emission:Body` 回归**：W12 HEAD `0c72acda` 全量 fresh census 有 3 件失败（`library2/093.FCStd`、`qq/电磁线圈.FCStd`、`qq/饮水机托盘.FCStd`，`conversion produced no zip`、`gaps=equivalence-gate:unproven-emission:*`）。根因：gate pass 0 中早先对象已登记 `gateAttempted`，后续对象（如 `Pocket001` 源 `.brp` 超 1.5MB `GATE_SOLID_SOURCE_BUDGET_CHARS`）触发 `preFrozen` 冻结重生成；重生成前已尝试的 `Body` 在新一轮成为静态 import-only 别名被提前跳过，未归入 `internal`，被误算为未证明。静态修复：`src/convert.ts` 新增 `retireDroppedGateTarget(name)`，在跳过静态 import 别名 / 无生成体 / 静态 `cad.import_brep` 候选时将前序已尝试但未认证未冻结的目标归入 `gateInternalNames` 并清 `rootGateFailures`；无运行期试探、容差不变。3 件重转均 `ok=true,gaps=[]`；`src/coil-array-e2e.test.ts` 更新 P0 后终端别名预期（`Body001_out = AdditivePipe`）并通过。
- **W13（2027-01-02，阶段 3 原始 BREP T-O 单边解析重建，已完成，详见 `docs/analysis/2027-01-02-w13-raw-edge.md`）**：新增 `src/rebuild/edge-rebuild.ts`（仅 top=edge 且恰 1 条边、曲线 line/circle；line 取参数两端端点；circle 取三采样点求三维外接圆并按 faijs `circleFrame(normal)` 计算起止角，闭合取 2π；其余曲线/退化/非有限返回 gap）；`brep-analytic.ts` 导出 `EdgeRebuild` 并在 `analyzeNoSolidShape` 的 `top==="edge"` 分支优先调用；`feature-translate.ts` 对 `tier==="edge"` 发射 `cad.edge([p0],[p1])` / `cad.circleArc([center],[normal],radius,start,end)`（reason `brep-rebuilt:edge`）；`emit-rehearsal.ts` 新增 `rehearseEdge` 走 surface 通道同核证书，`convert.ts` 接 rehearsal 与 surface channel。新增 `src/w13-raw-edge.test.ts` 6 用例。4 个目标产品重转全部 `ok=true,gaps=0`，`import_brep` 调用合计 **−18**（`qq/benz` 68→67、`qq/buick022` 69→68、`qq/keys` 152→140（6 line + 6 arc）、`qq/testaglin` 38→34（4 arc））；`qq/testaglin.FCStd` roundtrip PASS（roots 5/matched 5）且 FreeCAD v2 parity 1/1 MATCH；`qq/keys`、`qq/benz` 不在 pass-list，整件 roundtrip 仍分别卡在既有无关的 `Connect017`/`Connect004` `cad.faceFromWire`。全量 census 刷新为 `out/census-058-w13.json/.md`（503 analyzed、0 failed、331 含 import、172 零 import、2495 调用、3291 `.brp`）。typecheck/lint/build 通过，全量单测 **85 文件 1029 用例全绿**。
- **W14（2027-01-02，阶段 3 raw BREP T-N 单边 B-spline，已完成，详见 `docs/analysis/2027-01-02-w14-raw-bspline-edge.md`）**：扩展 `src/rebuild/edge-rebuild.ts` 对单条 `bspline` 边读取 `getNurbsCurveData`（degree/knots/multiplicities/poles）并静态校验（仅完整参数域、非有理、非周期、控制数据合法；trimmed/rational/periodic/malformed/缺失数据均 fail-closed 返回机读 gap），发射 `cad.nurbsCurve({ degree, poles, knots, multiplicities })`（逐极点/节点精确重建），`emit-rehearsal.ts` 的 `renderEdgeSource`/`rehearseEdge` 走 surface 通道同核证书。语料 90 个单边 bspline 中 87 个重建成功，8 个产品 `import_brep` **411→324（−87，8/8 ok/gaps=0）**：`qq/benz` 67→57、`qq/buick022` 68→54、`qq/demo` 21→13、`qq/doorsurface` 28→26、`qq/keys` 140→104（39 个中 36 个，3 个 trimmed 保持 L3′）、`qq/NewMI` 32→22、`qq/ship` 21→20、`qq/testaglin` 34→28。验证：新增 `src/w14-raw-bspline-edge.test.ts` 5 用例 + W13 用例更新；`../qq/ship.FCStd`、`../qq/testaglin.FCStd` roundtrip 2/2 PASS、FreeCAD v2 parity 2/2 MATCH；census 刷新为 `out/census-058-w14.json/.md`（503 analyzed/0 failed、331 含 import、172 零 import、2408 调用、3204 `.brp`、nurbsCurve 88）；typecheck/lint/build 通过，全量单测 **86 文件 1034 用例全绿**。裁剪 bspline（`cad.segmentCurve` 链路）暂不写零语料/未验证分支，保持 L3′。
- **W15（2027-01-02，阶段 3 raw BREP T-K 曲线边界平面面，已完成，详见 `docs/analysis/2027-01-02-w15-curved-planar-face.md`）**：扩展 `tryFaceTier` 对单面单 wire 平面面支持 `line / circle / bezier / bspline` 边（复用 `readDraftEdge` 精确曲线身份 + `chainDraftEdges` 闭合；多面/多 wire 曲线及未支持曲线仍 fail-closed `no-solid:face-edge-curve-unsupported:<kind>`）；构造性验证新增整圆 `makeCircleEdge`、圆弧三点 `makeArcEdge`、bezier/bspline `makeBSplineEdge` + 与 faijs `trimEdge` 相同的 `curveSplit` 裁剪，面积+质心 1e-6 校验通过才返回 `FaceRebuild`，发射既有 `cad.sketchOnPlane`。3 个产品 fresh 转换 3/3 `ok=true,gaps=[]`，`import_brep` 净 **−14**（2408→2394）：`library2/068` 48→39（Face/Face001–Face007/Face009 共 9 面；Face008 342 边仍 `too-complex`）、`qq/benz` 57→53（Cut005–Cut008 4 面；Cut003 双圆多 wire 保持 L3′）、`qq/keys` 104→103（Face 1 面）。新增 `src/w15-curved-planar-face.test.ts` 2 用例（真实 `library2/068` 成员 14 bezier 边与 76 边混合 bezier/bspline 面）；原 circle 面拒绝用例更新为 W15 arc 轮廓断言。三件均不在 `scripts/roundtrip-pass.txt`，无新增 MATCH 条目；census 叠加 `out/census-058-w15.json/.md`（503 analyzed/0 failed、331 含 import、172 零 import、2394 调用、3190 `.brp`、4196 `sketchOnPlane`）；typecheck/lint/build 通过，全量单测 **87 文件 1036 用例全绿**。
- **W16（2027-01-02，阶段 3 raw BREP T-K 收尾：多 wire 曲线孔 + 孤立平面面预算，已完成，详见 `docs/analysis/2027-01-02-w16-multiwire-hole-and-face-budget.md`）**：`tryFaceTier` 的孔包含探针/包含判定替换为 faijs 曲线路径（按发射边界构造 `Blueprint`，探针取首曲线参数域中点，`Blueprint.isInside` 与运行期 `organiseBlueprints` 同源；非法发射轮廓转换期拒绝为 `no-solid:face-contour-invalid`），放宽单面多 wire 的曲线布局（多面曲线复合体仍 refuse）；提升包络内零 solid 且 `top==='face'`、单面、plane 的孤立平面面越过 legacy 400 TShapes 仍进入 `analyzeNoSolidShape`（其它超预算零 solid 与单实体 solid 判定不变）。3 件 fresh 转换 3/3 `ok=true,gaps=[]`、`import_brep` 净 **−2**（`qq/benz` 53→52 Cut003 双圆多 wire 面、`library2/068` 39→38 Face008 342 边、`qq/keys` 103→103 不变）；census 叠加 `out/census-058-w16.json/.md`（503 analyzed/0 failed、331 含 import、172 零 import、2392 调用、3188 `.brp`、4198 `sketchOnPlane`）；新增 `src/w16-multiwire-face-budget.test.ts` 3 用例；typecheck/lint/build 通过，全量单测 **88 文件 1039 用例全绿**；三件仍无新增 roundtrip/MATCH 条目。
- **W17（2027-01-02，依赖升级：faijs 0.60.0 / occt-wasm 5.33.1 与方法适用性评估，已完成，详见 `docs/analysis/2027-01-02-faijs-060-occt-533-upgrade.md`）**：`@faicad/faijs-all` 升级到 `^0.60.0`（实际 `@faicad/faijs` 0.60.0、传递依赖新增 `opentype.js`/`@salusoft89/planegcs` 等），`occt-wasm` 实际 5.33.1（peer `^5.33.0`）；`src/archive-contract.ts` 常量同步 0.60.0 / 5.33.0。occt-wasm 公开 `OcctKernel` 相对 5.29.0 新增 6 个方法：`closestPoints`、`curveOnSurfaceData`、`interpolateUVCurveOnSurface`、`isDegenerate`、`shapeTolerance`、`wireEdgesOnFace`（用户口径“5 个”，按 `index.d.ts` 实际 diff 记录 6 个）；本轮将 `isDegenerate` 接入等价门 `degenerateEdgeCountOf`（保守并集，缺失回退），其余 5 个在 `src/w17-faijs060-occt-methods.test.ts` 实机探针锁定并结论为后续 T-M/pcurve 或诊断候选，未改生产转换 tier。验证：typecheck/lint/build 通过（build 新落盘 `planegcs.wasm` 508,141 字节）；全量单测 **89 文件 1041 用例全绿**（新增探针 1 用例 + witness `isDegenerate` 1 用例）；fresh 冒烟 `qq/benz` 52、`library2/068` 38、`qq/keys` 103 与 W16 一致，`library/015`/`library/074` CONVERTED，`library2/015`（4.2MB）300s 冒烟超时（历史全量 1800s 口径），完整 503 全量 census 未重跑。faijs 0.60 新增 `sectionProfile`/`subShapeExtents`/`subShapeVertices`/`topologyGraph` 等 10 个导出与 contour-bridge/section-profile/topology-graph 模块，但 `booleanFragments`/`connect`/`imprint`/`shapeString` 仍缺，BOPTools 与 ShapeString 路径保持 L3′。
- 阶段 3（raw BREP）：按 P3 spike tier 顺序推进；每个 tier 过 `certifyEmission` 同核证书 + 真实样本 parity，不放宽容差。W13 已落地 T-O 单边 line/circle（18 对象/4 产品）；W14 已落地 T-N 单边 untrimmed bspline（87 对象/8 产品），剩余 3 个 trimmed bspline 边（`qq/keys`）待 `cad.segmentCurve` + `to-fcstd` 支持评估；W15 已落地 T-K 单面单 wire 曲线边界平面面（14 对象/3 产品）；W16 已落地多 wire 曲线孔（benz Cut003）与孤立平面面预算放行（068 Face008 342 边），自由曲面 T-M、Trimmed bspline 等待后续。BOPTools `FeatureBooleanFragments`/`FeatureConnect` 仍待上游 `booleanFragments`/`connect` op（见 `docs/plans/2027-01-02-boptools-boolean-fragments-connect-upstream-plan.md`）；Draft ShapeString 仍缺字体/字形轮廓上游能力，继续 L3′ 合法终点。
- 阶段 4–6：仅在 W1–W4 出现对应 Top reason 后再启动，避免并发铺开无验收基线的队列。

**通用“完成定义”（每个代码改动都必须同时满足，缺一不算完成）**

- 转换期静态判定：发射到 `.faijs` 的代码不引入运行期试探、try/catch 兜底或静默换边，`GATE_TOLERANCE`（1e-8）与策略门不放宽；转换期调用内核建模、`cad.edges(shape, sel, { kernel: 'occt' }).items({ kernel: 'occt' })`、`lineageOfShape` 或 `resolveEntity` 收集证据属于允许的静态判定（`cad.topo`/`journal` 在 0.57.1 已删除，不再使用）。产物中拓扑实体槽只出现 `cad.faces/edges/vertices(...).nth(..., { kernel: 'occt' })`、合法 `EntityRef` 表达式、经证明的非空 selector 字符串或显式 OCCT `Selection`，绝不出现 `cad.topo`、`cad.edgeRef`、旧 `cad.edgeN`，也不把 `occt.faceN/edgeN/vertexN` 几何子 Shape 塞进 `fillet`/`chamfer`/`shell` 实体槽；除 §7.1.2 几何 Shape 形参有限例外外，生成代码不出现 `faceN/edgeN/vertexN`。
- 真实样本验收：定向 roundtrip PASS（查报告 `fail=0`、`skip=0`、样本数齐）+ FreeCAD v2 MATCH（若目标基线本身为 NEAR，单独说明并用基线 worst 对比证明不劣化）；新 roundtrip PASS 立即按序写入 `scripts/roundtrip-pass.txt`，且该产品 `import_brep` 次数相对**同代码 HEAD 基线**不上升。
- 回归测试：受影响单测更新/新增（`topology-ref.ts`、`dressup-edge-verdict.ts`、`codegen.ts`、槽位守卫、`to-fcstd` 回放等改动必须有对应测试）；运行 `npx vitest run <相关测试文件>` 与 `npm run typecheck && npm run build` 通过；阶段性跑 `npm run test:unit` 确认无跨模块破坏。
- 记录：批报告/分析文档写清样本、commit、faijs 实际安装版本与解析路径（0.57.1）、数据文件路径、anchored/retargetable 选择链构成、reason Top 与前后对比。
- 提交与推送：代码+单测+对应文档+应更新的 `scripts/roundtrip-pass.txt` 同一次 commit（或紧随的配套 commit）推 `gitcode` 与 `origin` 双远端，**push 之前先 pull**。纯文档改动按阶段约定可留工作区，但代码、单测、`roundtrip-pass.txt`（CI 门禁清单）不属于可长期滞留工作区的“纯文档”。

---

## 8. 数据文件与复现入口

- **常用验证命令（repo 根目录 `C:\my\faijs-freecad`）**：
  - 构建/类型：`npm run typecheck && npm run build`
  - 定向单测（0.57.1 迁移 `c2e5b063` 全量实测 72 文件 900 用例全绿、定向 309 通过）：
    `npx vitest run src/topology-ref.test.ts src/dressup-edge-verdict.test.ts src/feature-translate.test.ts src/codegen.test.ts src/filling-fillSurface.test.ts src/s2-binder-subelement.test.ts src/s1b-parametric-ordinal-witness.test.ts src/fillet-edgeN.test.ts src/dressup-face-expand.test.ts src/to-fcstd/topology-plan.test.ts src/to-fcstd/to-fcstd.test.ts`
    阶段性全量单测：`npm run test:unit`（全量含编码检查 `npm test`）。
  - 检查当前安装 faijs 版本与拓扑公开子路径解析路径：
    `node --input-type=module -e "import {createRequire} from 'node:module'; const r=createRequire(process.cwd()+'/'); console.log(r.resolve('@faicad/faijs/package.json')); console.log(import.meta.resolve('@faicad/faijs/topology/entity')); console.log(import.meta.resolve('@faicad/faijs/topology/evolution'));"`
    预期版本 `0.57.1`，子路径指向 `node_modules/@faicad/faijs/dist/topology/entity/...` 与 `.../evolution/...`。**不要**尝试 `import.meta.resolve('@faicad/faijs/topology/journal')` 或 `@faicad/faijs/topology/selection`——前者已删除，后者未在 `exports` 导出。
  - 定向 dressup 批处理：**W0 改造后**用 `--list` + `--baseline-json` + `--out` 参数调用；W0 前的旧脚本 `out/batch-dressup-check.ts` 内建 `opHistogram` 过滤且 `topo` 字段恒 0，只能作单件烟测参考，不能直接用于全量扩批验收。
  - roundtrip 子集：`node scripts/roundtrip-gate.mjs --only <list.txt> --report <out.json>`（`--only` 清单每行相对 `--corpus`，默认 `fixtures/library`；`library` 桶写裸名 `053.FCStd`，跨桶写 `../library2/056.FCStd`；退出码只看 `fail===0`，须另查报告 `skip===0` 与样本数）。全量清单命令参数以 `scripts/roundtrip-gate.mjs` 实际源码核对为准。
  - FreeCAD v2 parity 子集：`node scripts/fcstd-parity-gate.mjs --list <list.txt> --out <newOutDir> --freecad C:/Users/YYY/AppData/Local/FreeCAD/bin/freecadcmd.exe --jobs 1 --timeout 300`（`--list` 每行相对 `--corpus`，默认 `fixtures`；脚本内置 `--contract 2`、启动清空 `--out`、任一行非 MATCH 即整体 exit 1）。本机 FreeCAD 路径必须显式传 `C:/Users/YYY/...`（脚本默认 `C:/Program Files/FreeCAD 1.1/...` 不适用）。
- 全量 fresh census：0.55 基线文件 `out/p3-1-closure/script-census.json`；重跑（0.57.1 新基线请写新路径，如 `out/census-057-baseline.json`）：`node node_modules/tsx/dist/cli.mjs scripts/faijs-script-census.mjs --fresh --only out/p3-1-closure/parity/input-list.txt --out <out.json> --md <out.md>`（脚本默认 `--corpus fixtures`，`input-list.txt` 每行相对 `fixtures/`）。`npm run census:faijs -- --fresh ...` 亦可。
- 全量 parity ledger（0.55）：`out/p3-1-closure/parity/run/rows.jsonl`（`ledger` 字段为 `{total,l3Prime,certified,native,rebuilt}` 计数）。
- 源档 dressup 类型计数脚本（只读源事实，不受 0.57.1 影响）：`out/review-count-dressup.mjs`（`node out/review-count-dressup.mjs`；输出 202/200/34/168 四个关键数）。
- **0.57/0.57.1 拓扑实证探针脚本（gitignored `out/`）**：`out/verify-057-lineage.mts`（`node --import tsx out/verify-057-lineage.mts`）实测 `import_brep` lineage、`topology:'off'` 下 lineage 捕获、`resolveEntity` 跨快照成功/失败码、`hasEvolutionSupport` edge 表、槽位传 `occt.edgeN` 抛 `E_SELECTION_BAD_INPUT`；0.57.1 另以 tsx 探针端到端验证 `cad.edges(b, '>Z and %LINE', { kernel: 'occt' })` 传入 chamfer 成功（Edge2/Edge6/Edge10/Edge12），并核对 `cad.edgeN` 在 0.57.1 抛 `E_UNKNOWN_MEMBER`。
- P2 首批（0.55 `6134d171`）历史验证产物：`out/fcstd-parity-dressup/parity.jsonl`（5 件 MATCH）与 `out/fcstd-parity-dressup-073/parity.jsonl`（`073` MATCH，`worst:0`，2026-12-30 20:08）；roundtrip PASS 记录见 `docs/analysis/2026-12-30-p2-gate-acceptance-matrix.md` §6.2（5 件，不含 `073`）；磁盘 `out/dressup-roundtrip-report.json`（2026-12-30 19:58）只剩单件 `../library2/056.FCStd`（total=1, pass=1）——以上全部是 0.55 证据。`scripts/roundtrip-pass.txt` 现为 109 个非注释条目（文件 119 行），`../library2/056.FCStd` 已按 `014,017,056,063,069` 排序，`../library2/073.FCStd` 已于 0.57.1（native rehearsal `f5ea31df`）roundtrip PASS 并插在 `069` 之后（`out/roundtrip-073-0571.json`：`total=1, pass=1, fail=0, skip=0`）。
- 0.57/0.57.1 迁移参照文档：`docs/plans/2026-12-31-faijs-topology-api-refactor-plan.md`（迁移专项方案）；提交 `cdab5626`（0.57 迁移，`git show --stat cdab5626` 共 28 个变更文件）与 `c2e5b063`（0.57.1 迁移，occt 子形状命名空间 + kernel 门控）。
- 对象级扫描与审计（12-28）：`out/fcstd-parity-v2-full2/object-scan.json`、`import-brep-audit.json` / `.md`（`scenarios` 字段含 `projectedZeroImport` 209/235/258/262/335 等，基数 `total:468`）。
- Python 代理扫描（12-30）：`out/status-1230-python-proxy-scan.json`（59 类，合计 1,843 = 内置 1,542 + 插件 301）。
- 原始形状分类 spike（P3，12-29）：`docs/analysis/2026-12-29-p3-raw-shape-classification-spike.md`
- 相关方案与记录：
  - `docs/plans/2026-12-28-import-brep-reduction-plan.md`
  - `docs/plans/2026-12-29-static-subelement-edge-lineage-plan.md`
  - `docs/plans/2026-12-29-p1-8-pocket-hole-parametric-rebuild-plan.md`
  - `docs/plans/2026-12-29-p1-5-surface-filling-blockers.md`
  - `docs/analysis/2026-12-29-p3-1-closure.md`
  - `docs/analysis/2026-12-29-p3-2-ta-compound-lift.md`
  - `docs/analysis/2026-12-30-p2-gate-acceptance-matrix.md`
  - `docs/analysis/2026-12-30-s2-binder-subelement.md`
  - `docs/analysis/2026-12-30-s3-dressup-edge-verdict.md`
  - `docs/analysis/2026-12-30-python-proxy-usage-analysis.md`（注意其 §2.1 CompoundFilter 在 Base 非 L1/L2 时依赖子形状批量提取能力）
- **拓扑引用依据（faijs 0.57.1，已全部核对存在与公开导出）**：
  - 官方模型文档：**`C:\my\faijs\docs\topology.zh.md`**（当前态选择器 + 快照 `EntityRef` + 演化 lineage 三层模型）
  - 上游源码与安装版核对（`C:\my\faijs\packages\core\src\`，对照 `node_modules/@faicad/faijs@0.57.1` dist）：
    - `topology/entity/types.ts`（`EntityRef { shape, kind, ordinal }`，0 基 ordinal）、`topology/entity/ref.ts`（`entityRefOf`）、`topology/entity/index.ts`（公开导出 `entityRefOf`/`resolveEntity` 等）、`topology/entity/errors.ts`
    - `topology/evolution/capability.ts`（`EVOLUTION_CAPABILITY` / `hasEvolutionSupport`）、`topology/evolution/lineage.ts`（`lineageOfShape`）、`topology/evolution/resolve.ts`（`resolveEntity`、`evolutionOf`）、`topology/evolution/capture.ts`、`topology/evolution/index.ts`
    - `api/selection.ts`（`Selection` 类：`.shape`/`.kind`/`.count`/`.items({ kernel: 'occt' })`/`.first({ kernel: 'occt' })`/`.unique()`/`.nth(index, { kernel: 'occt' })`；位置访问必须显式 `{ kernel: 'occt' }`）
    - `api/selection-shape.ts`（脚本面 `cad.edges/faces/vertices(target, selector?, { kernel: 'occt' })` 返回 `Selection`）
    - `topology/selection/selector-kernel.ts`（10 个 OCCT-only `%TYPE` 原子要求显式 `{ kernel: 'occt' }`，未声明抛 `E_SELECTOR_KERNEL_REQUIRED`；`%CIRCLE` 等见 `selectorNeedsOcctKernel`）
    - `topology/selection/index.ts`（内部 `evaluateSelectorOrdinals`——**注意 `@faicad/faijs/topology/selection` 未在 `package.json` `exports` 导出**，外部请用 `cad.edges(shape, sel, { kernel: 'occt' }).items({ kernel: 'occt' })` 或 `@faicad/faijs/api` 导出的 `parseSelector`/`resolveSelection`）
    - `api/subshape.ts`（0.57.1 中几何子 Shape 构造器位于 `occt.edgeN/faceN/vertexN`；只接收几何 Shape 的槽位/形参契约与拓扑槽禁用说明；`cad.edgeN/faceN/vertexN` 已移除）
    - `api/surface-face/index.ts`（`fillSurface` 的 `boundary`/`edge`/`supportFace` 强制 `isShape` 几何形参，传 `EntityRef` 抛 `E_FILLSURFACE_BAD_BOUNDARY`）
  - 本仓 0.57.1 侧核对文件：`src/topology-ref.ts`（`OCCT_KERNEL_OPTION`、`renderTopoRef`/`renderTopoSelection`、`selectorNeedsOcctKernel`、legacy/几何子 Shape 判别）、`src/dressup-edge-verdict.ts`、`src/feature-translate.ts`（dressup 拓扑槽、Binder、`fillSurface`、stacked-chamfer 显式 Selection）、`src/codegen.ts`（G3-1 守卫含 `containsBareJsExpr`、`hoistCallTopoRefs`）、`src/rebuild/emit-rehearsal.ts`、`src/static-subelement-resolver.ts`（几何 Shape 形参有限例外）、`src/to-fcstd/plan.ts` 与 `src/to-fcstd/convert.ts`（`nth` kernel 强制、`occt` 命名空间校验、`collectEdgeSelectorJobs`、`facts.edgeSelections/faceSelections` 回放）、`src/topology-ref.test.ts`/`src/to-fcstd/topology-plan.test.ts`/`src/feature-translate.test.ts`；3 个更新 fixture（`fixtures/gears/MATCH/timing_gear_example/model/Body.faijs`、`fixtures/library2/MATCH/056/model/main.faijs`、`fixtures/library2/MATCH/099/model/Body.faijs`）。
