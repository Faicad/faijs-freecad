# faijs 升级后的拓扑相关代码重构方案（faijs-freecad）

> 用户需求原文：
>
> 好的。现在根据这份新的拓补设计和api，请查看../faijs-freecad项目，要修改的地方有哪些，写一份faijs升级后的拓扑相关代码重构方案。

本文只写方案，不改代码。基线是 faijs 侧已经落地的新拓扑设计（`docs/topology.md`：当前态语义选择 + 快照绑定 `EntityRef` + lineage 演化）以及随之移除的旧拓扑 API（`cad.edgeRef` / `cad.faceRef` / `cad.topo` / `cad.faceBySelector` / `cad.exportTopoKey` / `cad.importTopoKey` / `cad.history` 别名）。faijs-freecad 当前依赖 `@faicad/faijs-all ^0.55.2`（`package.json`），升级后需要一次性对齐到新 API 面。

## 1. 结论摘要

faijs-freecad 的实现重度依赖的旧拓扑 API 只有两类，而且都集中在**发射侧**与**反向解析侧**：

1. **拓扑槽位的旧的引用表达式全部要换语法**：`cad.fillet` / `cad.chamfer` 的 `edges`、`cad.shell` 的 `openFaces`、`cad.extrude(upTo: ...)` 的 `faceRef` 表达式，从旧的 `cad.edgeRef(base, N)` / `cad.faceRef(base, N)` / `cad.edgeN(base, N)` 改成新 faijs 的当前态实体引用 `cad.edges(base).nth(N - 1)` / `cad.faces(base).nth(N - 1)`。`FreeCAD EdgeN/FaceN 是 1 基，faijs EntityRef ordinal 是 0 基，发射时必须 `N - 1`。
2. **同一段语法在 `to-fcstd` 反向解析器里要能重新识别**：`to-fcstd` 的 `frontend.ts` / `plan.ts` 目前只认识旧的 `edgeRef` / `faceRef` / `edgeN` / `faceN` / `vertexN` 调用和标记，必须增加新选择链的静态识别、0 基→1 基回算，并去掉对旧 API 的依赖。

其余模块中，**`cad.fillSurface` 的 `boundary`/`supportFace` 与 ShapeBinder 的 `cad.faceN/edgeN/vertexN` 属于几何子形状（faijs 新 API 仍保留 `cad.faceN/edgeN/vertexN` 作为几何子形状入口），不需要改为新拓扑引用**；但需要增加一条静态守卫：任何建模 op 的拓扑槽位都不允许出现 `cad.edgeN/faceN/vertexN` 或独立 Shape 表达式，否则该对象在转换期直接走 L3′ 冻结（不得发出运行期必炸的代码）。

改造面总览：

| 文件 | 现状角色 | 是否必须改 | 改动性质 |
|---|---|---|---|
| `src/feature-translate.ts` | 拓扑引用的主要发射点 | **必须** | 替换 3 个 helper 与全部调用点；新增静态槽位守卫 |
| `src/codegen.ts` | 链头重定向（retarget）与 JsExpr 扫描 | **必须** | 旧正则改为结构化拓扑引用 + 显式 retarget 标志 |
| `src/to-fcstd/frontend.ts` / `plan.ts` | `.faijs` → FCStd 反向解析 | **必须** | 识别新选择链，更新白名单/标记/序号解析，显式拒绝旧语法 |
| `src/static-subelement-resolver.ts` | 静态子元素判定/表达式生成 | **必须（拆分口径）** | 保留几何 `edgeN/faceN/vertexN` 表达式；新增拓扑引用表达式或由发射侧指定形式 |
| `src/edge-remap.ts` | 1 基 EdgeN 指纹重映射 | 不改逻辑 | 仅更新注释；内部仍用 1 基，发射边界 `-1` |
| `src/convert.ts` | 流程编排/门控制 | 仅注释与静态检查接线 | 见证升级后的重生成路径无需改判定逻辑 |
| `src/rebuild/*`、`src/external-geo.ts`、`src/sketch-parse.ts` | — | 基本不改 | 仅 `Surface::Filling` 等几何子形状路径保持原样；注释过期处顺带更新 |
| `package.json` + lockfile | 依赖锁定 | **必须** | `@faicad/faijs-all` 升到包含新拓扑实现的发布版本 |
| 测试（11 个文件）+ fixtures | 断言旧发射字符串 | **必须** | 更新断言、补回归；3 个 checked-in `.faijs` fixture 重新生成 |
| `scripts/faijs-script-census.mjs` | 统计脚本 | 建议改 | `UTILITY_OPS` 里的 `edgeRef` 换成新查询 API 口径 |
| `docs/*`（历史 analysis/plans） | 历史记录 | 不改 | 方案文档不复写历史分析 |

## 2. faijs 新拓扑基线（照抄自 faijs `docs/topology.md` 的可依赖事实）

| 主题 | 新契约 | 对 faijs-freecad 的直接含义 |
|---|---|---|
| 选择结果 | `cad.faces/edges/vertices(shape)` 返回 `Selection`；`.nth(k)` 返回 `EntityRef { shape, kind, ordinal }`，k 为 **0 基**整数；`.first()` / `.unique()` 为便捷入口 | 旧的 `base, N` 1 基引用改为 `cad.edges(base).nth(N - 1)` |
| `EntityRef` 快照绑定 | `EntityRef` 绑定的 `shape` 是发射时传入的变量；它不能跨快照任意复用，跨 Shape 复用要经 lineage 演化 | 发射表达式里的 base 变量就是重定向锚点，必须和 op 的基体在同一链头域 |
| 建模 op 槽位输入 | `EntityInput = EntityRef \| Selection \| string \| EntityInput[]`；number、独立 Edge/Face Shape、旧 key 对象一律 `E_SELECTION_BAD_INPUT` | `edges` / `openFaces` 不能再发 `cad.edgeN(...)`；必须是 `EntityRef`/`Selection`/选择器字符串/数组 |
| 几何子形状入口保留 | `cad.edgeN(shape, n)` / `cad.faceN` / `cad.vertexN` 仍返回 1 基几何子 `Shape`，供接受几何 `Shape` 的形参使用（示意：`fillSurface` 的 `supportFace`） | `Surface::Filling` 的 `cad.edgeN/faceN` 与 ShapeBinder 的 `cad.faceN/edgeN/vertexN` 保持不变；但它们不得再出现在建模 op 的拓扑槽位里 |
| 选择器字符串 | CadQuery 表达式语法保留；faijs 命名方向词按 Z-up 世界坐标（`top=+Z` 等） | faijs-freecad 当前发射的是 `|X`/`>Z` 之类方向/极值表达式，已 grep 全仓无 named view 字符串，不受影响；仍要补一条回归确认 |
| 新增能力 | `cad.sharedEdge/sharedEdges`、`cad.created`、`cad.evolution`、`cad.explainSelector/explainSelection`、`cad.select`、`cad.face/edge/vertex` | 本次重构**不引入**新能力来改转换策略，只做旧 API 替换与解析对齐 |
| 旧 API 移除 | `edgeRef` / `faceRef` / `faceBySelector` / `topo` / `exportTopoKey` / `importTopoKey` / `history` 别名不再在新拓扑里 | 旧字符串和 `to-fcstd` 里的旧分支按 §5.4 处理 |

## 3. faijs-freecad 现状盘点（需要修改的地方）

### 3.1 `src/feature-translate.ts`（核心发射点）

旧拓扑引用的实际代码路径（行号为当前 HEAD）：

| 行 | 位置/符号 | 现状 | 迁移目标 |
|---|---|---|---|
| 1708 | `faceRefArgs(baseVar, ordinals)` | 生成 `cad.faceRef(base, n)` | 改为拓扑面引用生成器，输出 `cad.faces(base).nth(n - 1)`；推荐新名 `faceEntityArgs` |
| 1725 | `edgeRefArgs(baseVar, ordinals)` | 生成 `cad.edgeRef(base, n)` | 改为 `cad.edges(base).nth(n - 1)`；推荐新名 `edgeEntityArgs` |
| 1736 | `edgeNArgs(baseVar, ordinals)` | 生成 `cad.edgeN(base, n)` | 拓扑槽位内**废弃**：与 `edgeRefArgs` 合并为同一拓扑引用生成器（结果语法相同，差异只在 retarget 标志，见 §5.3） |
| 3767、3792 | `Part::Thickness` / `Part::Thickness`（`cad.shell`）的 `openFaces` | 调 `faceRefArgs(baseVar, faces)` | 改调新 `faceEntityArgs`，输出 `cad.faces(base).nth(n - 1)` |
| 4496 | `Pad/Pocket upToFace` 的 `upTo: cad.faceRef(targetVar, faceN)` | `cad.faceRef(targetVar, N)` | 改为 `cad.faces(targetVar).nth(faceN - 1)`（`upTo` 的面槽位接受 `EntityRef`） |
| 5954 | `PartDesign::Fillet` 的 `edges` | `fUseEdgeN ? edgeNArgs(...) : edgeRefArgs(...)` | 两者统一输出新的 `EntityRef` 表达式；保留 `fUseEdgeN` 的**静态证明与锚定语义**，把“是否允许 retarget”传给 IR（§5.3） |
| 6048 | `PartDesign::Chamfer` 的 `edges` | `chUseEdgeN ? edgeNArgs(...) : edgeRefArgs(...)` | 同上 |
| 6138-6139 | `Part::Chamfer` 的 `edges` | `edgeNArgs` / `edgeRefArgs` | 同上 |
| 6209-6210 | `Part::Fillet` 的 `edges` | `edgeNArgs` / `edgeRefArgs` | 同上 |
| 3146 | `stacked-chamfer` 分析的 `grp.selector` | 发射选择器字符串（`cad.chamfer(... edges: '...')`） | 语法未变，保留；只需回归确认字符串是方向/极值表达式而非 named view |
| 3982 | ShapeBinder / SubShapeBinder 输出 | 发射 `cad.faceN` / `cad.edgeN` / `cad.vertexN` 作为几何子形状 | 保留（faijs 仍提供几何子形状入口）；需加静态守卫防止它进入拓扑槽位 |
| 6700-6736 | `Surface::Filling` 的 `boundary` 边/`supportFace` 面 | 直接/经 `resolveSubelement` 发射 `cad.edgeN` / `cad.faceN` | 保留（`fillSurface` 的边界/支撑面是几何 Shape 形参，不是拓扑槽位） |

另外要一起清理的过期注释和文案：1672 行（"cannot be expressed as faijs EdgeTopoRef"）、5858-5859 行（"运行期 cad.edgeRef(shape, N) ..."）、4391/4396 行（"No faceRef needed"）、2117 行附近 "edgeRef 序号" 等。注释本身不影响行为，但不能把它们留给下一轮排障。

需要在 `feature-translate.ts` 增加的**转换期静态判定**（不引入运行期尝试）：

- 拓扑槽位表达式白名单：`edges` / `openFaces` / `upTo` 面槽位中，只允许出现“新拓扑引用表达式”、“选择器字符串”、“选择器字符串数组”三类；若出现 `cad.edgeN(...)` / `cad.faceN(...)` / `cad.vertexN(...)` 或独立 Shape 变量作为槽位值，转换期直接走 `frozenShapeFallback`（L3′），reason 形如 `topology-slot-geometric-shape:<slot>`，绝不把注定 `E_SELECTION_BAD_INPUT` 的代码发出去。

### 3.2 `src/codegen.ts`（retarget 与 JsExpr 依赖扫描）

现状（关键行为）：

- 1580-1596 行：对 `cad.fillet` / `cad.chamfer`，当发射不是 `cad.edgeN(` 锚定时，把 `c.inputs[0]` 和 `edges` 里每个 JsExpr 的 `cad.edgeRef(base,` 用正则改成 `cad.edgeRef(prev,`（重定向到 Body 链头 `prev`）。
- 1601-1610 行：对 `cad.shell`，把 `c.inputs[0]` 与 `openFaces` 里的 `cad.faceRef(...)` 重定向到 `prev`。
- 1587-1589 行：`edgesAnchoredByEdgeN` 靠 `e.__jsExpr.includes('cad.edgeN(')` 判断“直接导入/见证锚定，不重定向”。
- 2261 行起：`jsExprRefs(c)` 用正则扫描 JsExpr 文本里的变量名，保证跨 Body/多模块 import 不丢依赖（D4a-3 GOTCHA）。

新设计下的关键矛盾：迁移后 `cad.edges(base).nth(k)` 的文本对“直接导入锚定（不该重定向）”和“旧 edgeRef 路径（该重定向到链头）”**完全一样**；如果只换字符串，1587 行的判别会失效，并且正则改写会丢失“哪部分是 base”的语义。因此不能只做文本替换，见 §5.3 的结构化方案。

### 3.3 `src/edge-remap.ts`（1 基序号重映射）

- 模块核心（`computeEdgeOrdinalRemap` 等）只处理 FreeCAD 1 基 `EdgeN` 与重放链 1 基序号的指纹对应，**逻辑不需要改**。
- 与 API 的关系只在注释（2-28 行、844 行、941/1309/1315 行提到 `edgeRef` / `edgeN`）；替换注释，不要顺手改 1 基内部口径。
- 发射边界约定：`feature-translate.ts` 的拓扑引用 helper 接受 **1 基**序号（与 `remap.map`、`parseEdgeSubs`、`entries[].edge` 一致），在 helper 内统一 `- 1` 生成 `.nth()`；`edge-remap` 与 `edge-remap.test.ts` 的 1 基数字断言不变。

### 3.4 `src/static-subelement-resolver.ts`

- `resolveStaticSubelement` 的证据判定（`direct-import-ordinal` / `placed-import-witness` / `parametric-ordinal-witness`）与计数校验不变。
- `constructorFor()` 返回的 `cad.edgeN` / `cad.faceN` / `cad.vertexN` 现在只应代表**几何子形状**（`Surface::Filling` 等几何形参路径用，仍有效）。不要让 Fillet/Chamfer 再通过它生成拓扑槽位表达式；拓扑槽位表达式由新的拓扑引用 helper 生成，引用该 helper 传入的 1 基序号。
- 建议把 `resolveStaticSubelement` 的 `expr` 字段保留为几何表达式（`cad.edgeN(targetVar, n)`），新增独立函数（或新模块，见 §5.1）`entitySelectionExpr(kind, baseVar, ordinal1Based)` 供发射侧使用；两者各自单测，避免一个字段承担两种 API 语义。

### 3.5 `src/to-fcstd/`（反向解析：必须同步升级）

现状：

- `frontend.ts` 用 `hoistNestedCadChains` 把嵌套在实参里的 `cad.*` 链提升为 `__inline_chain_N` 临时变量，再交给 faijs L0 `expandChains` 展开成逐条 `FrontendLine`；`argSources` 带每个实参的源码文本。
- `plan.ts`：
  - `NON_MODELING_CALLEES`（80-110 行）仍是旧名单：包含 `history`、`faceBySelector`，不包含 `faces` / `edges` / `vertices` / `select` / `sharedEdge` / `created` 等新查询入口。
  - 标记类型：`EdgeRefMarker`（142 行）、`FaceRefMarker`（149 行）、`EdgeNMarker`（159 行）、`FaceNMarker`（165 行）、`VertexNMarker`（171 行）；变量表 `edgeRefVars` / `faceRefVars` / `edgeNVars` / `faceNVars` / `vertexNVars`（998-1004 行）。
  - `resolveOne` 的 `call-ref` 分支（1108-1151 行）只认 `edgeRef` / `faceRef` / `edgeN` / `faceN` / `vertexN`，且要求 `n >= 1`。
  - `resolveEdgeNumbers`（1208-1235 行）与 `resolveFaceNumbers`（1237-1270 行）消费这些标记：`edgeRef`/`edgeN` 的 n 直接当 1 基；字符串选择器走 `facts.edgeSelections` / `facts.faceSelections`。
  - 生成循环（3840-3881 行）把 `edgeRef`/`faceRef`/`edgeN`/`faceN`/`vertexN` 语句登记进变量表；`switch (callee)` 目前遇到未知 callee（如 `nth`、`faces`）会 `unknown-op:<callee>`。

新 faijs 下必须改：

1. **识别新选择链**：转换器新发射的两类形态是 `cad.edges(Box).nth(16)` / `cad.faces(Box).nth(4)`；需要成为 `topoRef` 标记 `{ base, kind, ordinal0 }`，最终解析为 FreeCAD 1 基 `N = ordinal0 + 1`。
2. **去掉/拒绝旧 API 标记**：`edgeRef` / `faceRef` 已不存在；`edgeN` / `faceN` / `vertexN` 是几何子形状，不能再被 `resolveEdgeNumbers` / `resolveFaceNumbers` 当成拓扑槽位引用接受（新 faijs 会拒绝）。旧 `to-fcstd` 用例需要换语法；如果仍想给老脚本一个诊断，应显式 fail 为 `legacy-topology-api:<callee>`（静态失败，不猜测）。
3. **变量赋值与内联实参两条路径都要通**：
   - 内联实参：`cad.fillet(Box, { edges: [cad.edges(Box).nth(16)] })`；
   - 顶层变量：`let e = cad.edges(Box).nth(16);` 然后 `cad.fillet(Pad, { edges: [e] })`；
   - 数组/对象里嵌选择器字符串与 `.nth` 的混合数组。
4. **白名单与 query 归类**：`NON_MODELING_CALLEES` 增 `faces` / `edges` / `vertices` / `select` / `sharedEdge` / `sharedEdges` / `created` / `explainSelector` / `explainSelection`（以及 `edge`/`face`/`vertex` 的新实体重载口径需单独判断，见风险）；移除 `faceBySelector`、`history`（`evolution` 已在）。
5. **rehearsal 与 plan 的无节点语义**：新选择链在 rehearsal 里由新 faijs 正常执行；plan 侧不要把 `cad.edges(...)` / `.nth(...)` 误当成建模 op 建 FC 节点，应记为 `non-modeling`，仅产出标记。

### 3.6 确认“不需要改”的部分（防扩大战线）

- `Surface::Filling`（`feature-translate.ts` 6700-6736）的边界边/支撑面继续发 `cad.edgeN` / `cad.faceN`：新 faijs 的 `cad.edgeN/faceN` 是几何子形状入口，正对几何形参 `supportFace`。
- `ShapeBinder` / `SubShapeBinder` 的 `cad.faceN/edgeN/vertexN` 输出保留；只加 §3.1 的“不得进拓扑槽位”守卫。
- `rebuild/` 下 `stacked-chamfer` 等生成的字符串选择器保留；新语法就是 CadQuery 表达式语法，且全仓无 named view 字符串。
- `external-geo.ts`、`sketch-parse.ts`、`rebuild/*` 中的 `surfaceNormal` 等是几何内核查询，不是 faijs 脚本面拓扑 API，不动。
- `convert.ts` 的 equivalence gate / 参数化纯度 / ledger 判定逻辑不动；§6 会说明升级后重新生成与重跑门的顺序。
- 历史 `docs/analysis/*`、`docs/plans/*` 里的旧 API 描述是历史记录，不回写。

### 3.7 测试、fixtures、脚本与文档

- 直接断言旧语法的测试（共 11 个文件，命中数按 `edgeRef|faceRef|edgeN(|faceN(|vertexN(|faceBySelector|topo)` 统计）：
  - `src/feature-translate.test.ts`（25 处）
  - `src/codegen.test.ts`（10 处）
  - `src/fillet-edgeN.test.ts`（9 处）
  - `src/s1b-parametric-ordinal-witness.test.ts`（9 处）
  - `src/filling-fillSurface.test.ts`（10 处，多为几何 `edgeN/faceN`：确认保留并按新/旧分开断言）
  - `src/edge-remap.test.ts`（8 处，建议只改注释/若有输出断言则改）
  - `src/s1-placed-import.test.ts`（2 处）
  - `src/draft-parametric-e2e.test.ts`（2 处）、`src/construction-geometry-gotcha.test.ts`（2 处）、`src/subshape-witness.test.ts`（2 处）
  - `src/to-fcstd/to-fcstd.test.ts`（12 处）
- checked-in fixture 脚本（`fixtures/` 下 314 个 `.faijs` 中 3 个含旧 API）：`fixtures/gears/MATCH/timing_gear_example/model/Body.faijs`（`cad.edgeN` in fillet）、`fixtures/library2/MATCH/056/model/main.faijs`（`cad.edgeRef`）、`fixtures/library2/MATCH/099/model/Body.faijs`（`cad.edgeRef`）——升级后用新转换器重新生成（不要手改）。`fixtures/qq/MATCH/铝合金散热件/mapping.json` 里的字符串 `"reason": "uptoface-via-faceRef"` 是 ledger 原因标签，**不改**，避免冲击对照账本。
- `scripts/faijs-script-census.mjs` 第 124 行 `UTILITY_OPS` 含 `'edgeRef'`，需按新查询 API 口径更新并重生成统计报告（若有基线）。
- `scripts/n4-diskdrive-diag.ts`、`scripts/n4-extrude-normal-probe.ts`、`scripts/probe-d2-faces.ts`、`scripts/rc1-g3-remap-probe.ts` 属一次性探针，不纳入 CI，可留待需要时迁移，不阻塞本次。

## 4. 目标 API 映射与示例

### 4.1 发射侧语法映射

设 FreeCAD 子元素序号为 1 基 `N`（`Edge17` / `Face5`），faijs `EntityRef` 的 0 基 ordinal 为 `N - 1`：

| 旧发射（faijs-freecad 现状） | 新发射（faijs 新拓扑 API） | 说明 |
|---|---|---|
| `cad.edgeRef(base, N)`（fillet/chamfer edges） | `cad.edges(base).nth(N - 1)` | 拓扑槽位；`EntityRef` |
| `cad.edgeN(base, N)`（fillet/chamfer edges，direct-import/见证路径） | `cad.edges(base).nth(N - 1)` | 同上；但 base 的 retarget 语义要单独保留（§5.3） |
| `cad.faceRef(base, N)`（shell `openFaces`） | `cad.faces(base).nth(N - 1)` | 拓扑槽位；`EntityRef` |
| `cad.faceRef(targetVar, N)`（extrude/pocket `upTo`） | `cad.faces(targetVar).nth(N - 1)` | `upTo` 面槽位接受 `EntityRef` |
| `cad.faceN/edgeN/vertexN(base, N)` 作为槽位值 | 不允许；拓扑槽位用对应 `.nth(N - 1)` | 新 faijs 抛 `E_SELECTION_BAD_INPUT` |
| `cad.faceN/edgeN/vertexN(base, N)` 作为几何 `Shape`（fillSurface boundary/supportFace、binder 输出） | **保留** | faijs 仍提供几何子形状入口，1 基语义不变 |
| 选择器字符串 `'\|X'` 等 | **保留** | 语法未变（CadQuery 表达式语法，Z-up 命名视图无发射） |
| `cad.history`（仅 `to-fcstd` 白名单） | `cad.evolution` | 新 faijs 无 `history` 别名 |
| `cad.faceBySelector`（仅 `to-fcstd` 白名单） | `cad.select(shape, { kind, selector })` 或 `cad.face(shape, selector)` | 本次发射侧不主动使用 |

发射前后示例（概念）：

```js
// 旧：faijs-freecad 当前发射
let Fillet003 = cad.fillet(Pad002, { edges: [cad.edgeRef(Pad002, 5), cad.edgeRef(Pad002, 6)], radius: 0.15 });
let Shell = cad.shell(Part, { openFaces: [cad.faceRef(Part, 2)], thickness: 2 });
let Pad = cad.extrude(Profile, { upTo: cad.faceRef(Base, 3) });

// 新：升级后发射
let Fillet003 = cad.fillet(Pad002, { edges: [cad.edges(Pad002).nth(4), cad.edges(Pad002).nth(5)], radius: 0.15 });
let Shell = cad.shell(Part, { openFaces: [cad.faces(Part).nth(1)], thickness: 2 });
let Pad = cad.extrude(Profile, { upTo: cad.faces(Base).nth(2) });

// 保持不变的几何子形状用法（fillSurface supportFace / binder）
let Face = cad.fillSurface([{ edge: cad.edgeN(Base, 1), supportFace: cad.faceN(Base, 2), continuity: 'G1' }], {});
```

### 4.2 0 基 / 1 基强约束

- `feature-translate.ts`、`edge-remap.ts`、`static-subelement-resolver.ts`、`feature-translate.test.ts`、`to-fcstd.test.ts` 内部一律保持 FreeCAD 1 基 `ordinal`，只在**发射成 `.nth()` 文本**和**从 `.nth()` 文本解析回标记**这两个边界做 `- 1` / `+ 1`。
- 新增独立模块 `src/topology-ref.ts`（见 §5.1）集中放置 `-1` 渲染与 `+1` 解析，禁止在多个调用点各自散写 `n - 1`，防止后续又出现 0/1 基混用。

## 5. 目标模块设计

### 5.1 新增 `src/topology-ref.ts`（单一语法事实源）

职责：

1. 定义拓扑引用表达式语法与结构化载体：
   - `type TopoEntityKind = 'face' | 'edge' | 'vertex'`
   - `interface TopoRefExpr { readonly baseVar: string; readonly kind: TopoEntityKind; readonly ordinal: number /* 1-based */; readonly retargetable: boolean }`
   - `renderTopoRefExpr(ref)` → `` `cad.${ref.kind === 'edge' ? 'edges' : ref.kind === 'face' ? 'faces' : 'vertices'}(${ref.baseVar}).nth(${ref.ordinal - 1})` ``（即 `cad.edges(base).nth(n - 1)` / `cad.faces(base).nth(n - 1)` / `cad.vertices(base).nth(n - 1)`）
   - `topoRefText(kind, baseVar, ordinal1Based)` 纯文本便捷函数（给不经过 IR 的既有调用点过渡，可让 feature-translate 全部走结构化后删掉）
   - `parseTopoRefText(text)`/AST 解析留给 `to-fcstd/frontend.ts` 复用常量与语法约定（如 `SELECTION_METHOD_BY_KIND = { edge: 'edges', face: 'faces', vertex: 'vertices' }`、`SELECTION_NTH = 'nth'`）。
2. 放置转换期静态守卫的判定函数：`assertTopoSlotReady(...)` / `isGeometricSubshapeExpr(...)`（识别 `cad.edgeN|faceN|vertexN` 文本，用于 §3.1 的 fail-closed）。

注意 `feature-translate.ts` 目前 `JsExpr` 是文本类型；本方案建议在 IR 中**保留 `JsExpr` 作为渲染结果**，同时引入可选的 `TopoRefExpr` 结构化字段（或给 `JsExpr` 增加 `__topoRef` 附属）供 codegen 重定向，避免修改所有既有 `JsExpr` 测试访问器。推荐落地为：

- `feature-translate.ts` 的拓扑槽位参数产出 `TopoRefExpr` 对象（不是字符串），codegen 在渲染期转成 `cad.edges(base).nth(k)`；
- `codegen.ts` 已有 `renderCadCall` 遍历 params 渲染 JsExpr；扩展它识别 `TopoRefExpr` 并渲染；
- `jsExprRefs` 的依赖扫描扩展为同时读 `TopoRefExpr.baseVar`；
- 不经过 IR 的文本表达式（如 `upTo` 里嵌的 `{ upTo: topoRef }` 对象）同样支持 `TopoRefExpr` 嵌套渲染和扫描。

### 5.2 `feature-translate.ts` 改动

1. 用 `topology-ref.ts` 的 helper 替换 `faceRefArgs` / `edgeRefArgs` / `edgeNArgs`（或由新 helper 包装，返回 `TopoRefExpr[]`）：
   - 所有 5 处 shell/fillet/chamfer 调用点改为新 helper；upTo 4996 行改为 `{ upTo: topoRef('face', targetVar, faceN) }`（或 `TopoRefExpr` 直接作为 `upTo` 值，由 codegen 渲染）。
   - 对 `fUseEdgeN` / `chUseEdgeN` / `fP1` / `chP1` 等“直接导入或见证”路径，保留证明判断，只把结果编码为 `retargetable: false`；原 `edgeRefArgs` 路径编码为 `retargetable: true`。这样 codegen 不再依赖表达式文本区分。
2. 新增拓扑槽位静态白名单检查：
   - 写一个集中校验：`edges`/`openFaces`/`upTo` 生成后逐个值检查是 `TopoRefExpr`、selector 字符串或其它合法字面量；若发现 `cad.edgeN/faceN/vertexN` 文本或独立 Shape 变量（binder 输出）→ 返回 `frozenShapeFallback(obj, shapeCarriers, 'topology-slot-non-entity:<slot>')`，不发射。该检查在 `case 'PartDesign::Fillet'` / Chamfer / `Part::Chamfer` / `Part::Fillet` / `Part::Thickness` / `PartDesign::Thickness` / `upToFace` 分支内调用即可，不需要全局扫描。
3. 注释与 reason：如有测试依赖 `uptoface-via-faceRef` ledger reason，保持不改；只改代码注释里的 `cad.edgeRef` / `cad.faceRef` 字样，避免 code review 误读。

### 5.3 `codegen.ts` 改动（结构化 retarget 替代正则）

1. `CadCall` 的参数渲染：`renderCadCall` 支持 `TopoRefExpr`（含嵌套在数组/对象/params 中），输出 `cad.edges(base).nth(k)` 文本。
2. 替换 1580-1610 行逻辑：
   - 去掉 `edgesAnchoredByEdgeN` 的 `e.__jsExpr.includes('cad.edgeN(')` 文本判断；
   - `cad.fillet` / `cad.chamfer`：若 `c.inputs[0]` 存在且该 op 的拓扑引用 `retargetable !== false`，则将 `c.inputs[0] = prev` 并把该 op 的 `edges` 内所有 `TopoRefExpr.baseVar` 改为 `prev`；若某条引用 `retargetable === false`（直接导入/见证锚定），`inputs[0]` 与引用都保持原 base（与原 `edgesAnchoredByEdgeN` 分支一致）。同一调用中若混有 `retargetable: false` 与 `true` 视为转换期不应出现（fail-closed：不改写并记录 instrumentation），因为语义上锚定域必须统一。
   - `cad.shell`：`c.inputs[0] = prev`，`openFaces` 内所有 `TopoRefExpr.baseVar` 改为 `prev`（与原行为一致；`retargetable: false` 不适用于 shell 当前发射，但统一尊重标志）。
   - `upTo` 面引用：保持现行为——不重定向（原来 codegen 也未改 `upTo` 内 `faceRef`；原表达式 base 是 `targetVar`，属于目标特征链；仍然经 `TopoRefExpr` 渲染与依赖扫描）。
3. `jsExprRefs`（2261 行起）/自由标识符扫描：识别 `TopoRefExpr.baseVar`，确保 D4a-3 多模块依赖仍成立；在 `codegen.test.ts` 增加一个“`upTo: cad.faces(Target).nth(k)` 引用的 Target 必须被 import/重发”的回归。
4. 其它渲染/校验函数（如参数合法性检查、字符串化 snapshot）遍历 params 时遇到 `TopoRefExpr` 要按标量表达式处理，不能当普通对象 `[object Object]` 渲染或漏掉依赖；用类型守卫 `isTopoRefExpr` 统一处理。

### 5.4 `to-fcstd` 改动细节

**A. `frontend.ts`：新增拓扑选择静态收集**

在 `hoistNestedCadChains` 之前或并列加一个只读 AST 扫描 `collectEntitySelections(code)`：

- 匹配形态（仅本次重构需要的最小集合）：
  - `cad.(edges|faces|vertices)(<varName>).nth(<int k>)`，`k` 为整数字面量且 `k >= 0`（非整数/负数不匹配，交给后续报错）；
  - 可选支持 `cad.(face|edge|vertex)(<varName>, <string selector>)` 暂不强制（转换器不发，但新 API 常用；若实现可复用 facts 选择器求值，见下）。
- 产出两张表：
  - `entitySelectionArgs: Map<stmtId, Map<argPath, { kind, base, ordinal0 }>>`：按语句与实参路径（复用 `argSources` 的 path 机制）供给 `plan.resolveOne` 在解析实参时直接返回标记，不依赖 `hoistNestedCadChains` 生成的 `__inline_chain_N` 命名；
  - `entitySelectionVars: Map<varName, { kind, base, ordinal0 }>`：顶层 `let e = cad.edges(Box).nth(16)` 这类语句直接登记，供后续引用变量解析。
- 保留 `hoistNestedCadChains` 以让 rehearsal 可执行新语法；但 plan 侧优先用 `entitySelectionArgs`/`entitySelectionVars` 的解释结果，**不得**依赖 `__inline_chain_N` 临时名。

**B. `plan.ts`：统一标记与解析**

1. 标记类型收敛为 `TopoRefMarker { $topo: { base: string; kind: 'face'|'edge'|'vertex'; ordinal0: number } }`（名字可定，关键字段齐全），取代 `EdgeRefMarker` / `FaceRefMarker` / `EdgeNMarker` / `FaceNMarker` / `VertexNMarker` 五套；变量表收敛为一张 `topoRefVars: Map<string, TopoRefMarker>`。
2. `resolveOne` 的 `call-ref` 分支：删除 `edgeRef`/`faceRef` 分支；`edgeN`/`faceN`/`vertexN` 若还留（仅当它们作为几何子形状出现在非槽位参数时），不再产出 `$topo` 标记；新增从 `entitySelectionArgs` / `entitySelectionVars` 查表返回 `$topo`。
3. `resolveEdgeNumbers(line, baseVar, edgesRaw)` / `resolveFaceNumbers(...)`：
   - 接受 `TopoRefMarker`（`kind` 必须与槽位 kind 一致，`base === baseVar`，否则 `...-base-mismatch` / `...-kind-mismatch` 同类 fail），推送 `ordinal0 + 1` 作为 FreeCAD 1 基序号；
   - 接受选择器字符串（现有 `facts.edgeSelections` / `facts.faceSelections` 逻辑不变）；
   - 不再接受 `$edgeN` / `$faceN` 作为槽位引用；遇到时 `fail('topology-slot-non-entity')`（对应新 faijs 也会拒绝）；
   - 接受嵌套/数组形式（现状已支持数组）。
4. 变量语句 switch：新增对 `cad.edges` / `cad.faces` / `cad.vertices` / `nth`（以及可能的 `first/unique` 若实现）的分支：
   - 若行由 `expandChains` 展开为 `Selection` 查询链（callee 为 `edges`/`faces`/`vertices` 或 `nth` 等），按 `non-modeling` 记账，不建节点；若是被 `const e = ...` 赋值的链，写入 `topoRefVars`。
   - 若出现未知/不支持的链形态，保持现有 `unknown-op` / 新 `topology-selection-unsupported:<callee>` 的显式失败，不猜测节点。
5. 白名单：`NON_MODELING_CALLEES` 增 `faces` / `edges` / `vertices` / `select` / `sharedEdge` / `sharedEdges` / `created` / `explainSelector` / `explainSelection`；删 `faceBySelector` / `history`（`evolution` 已有）。若 `cad.edge` / `cad.face` / `cad.vertex` 作为新实体查询 callee 出现（与前缀曲线/面构造同名风险），在 plan 中按实参数量/形态区分并显式处理，无法静态区分的直接 fail，不默认归类。
6. 测试覆盖（`to-fcstd.test.ts`）：
   - 替换 12 处旧语法为 `cad.edges(b).nth(0)` / `cad.faces(b).nth(0)` 等；
   - 新增断言：`cad.edges(b).nth(16)` ↔ FreeCAD `Edge17`（重点防 off-by-one）；`cad.faces(b).nth(0)` ↔ `Face1`；内联实参与变量别名两条路径；混用选择器字符串与 `.nth` 数组；旧 `edgeRef`/`faceRef`/`edgeN` 槽位输入均显式 fail（`legacy-topology-api` / `topology-slot-non-entity`）；`NON_MODELING_CALLEES` 新条目 dispositions 为 `non-modeling`。

### 5.5 `static-subelement-resolver.ts`

- 不改证据/上限校验；不改几何 `constructorFor()`。
- 增加单元测试明确区分：`resolveStaticSubelement(...).expr` 仍是 `cad.edgeN/faceN(...)`（几何）；`topology-ref.ts` 的 `topoRefText('edge', 'Base', 17)` 输出 `cad.edges(Base).nth(16)`（拓扑槽位）。防止后续有人把两者再合并。

### 5.6 `edge-remap.ts`

- 不改变 `EdgeFp`、`CurveEdgeIdentity`、`computeEdgeOrdinalRemap` 的 1 基输入输出；不改变失败判据。
- 只更新文件头/注释里的旧 API 名称，并检查 `edge-remap.test.ts` 是否有断言旧发射字符串（如有改成新语法）。

## 6. 实施顺序（phase 化，每步可单独验证）

### Phase 0：升级依赖 + 静态基线

1. `package.json` / lockfile 将 `@faicad/faijs-all` 从 `^0.55.2` 升到含新拓扑 API 的版本（faijs 侧当前工作区 0.56.1；以实际发布版本为准）。
2. 跑 `npm run typecheck` / `npm run test:unit`，把“旧 API 不存在”导致的编译/测试失败记为 Phase 1/2 的输入清单（不做运行期兜底）。
3. 不修改 `edge-remap`、`convert` 判定、账本阈值。

### Phase 1：发射侧（`feature-translate.ts` + `codegen.ts` + `topology-ref.ts`）

1. 新建 `topology-ref.ts` 与单测（含 1-based→nth(k) 渲染、文本/结构化等价、静态守卫）。
2. 替换 `feature-translate.ts` 三个 helper 与 5 处调用点、upTo 1 处；加入拓扑槽位静态白名单守卫。
3. `codegen.ts` 支持 `TopoRefExpr` 渲染/依赖扫描；用结构化 `retargetable` 取代 1587 的字符串判别与 1596/1607 的正则。
4. 更新并发：`feature-translate.test.ts`（25 处）、`codegen.test.ts`（10 处）、`fillet-edgeN.test.ts`、`s1-placed-import.test.ts`、`s1b-parametric-ordinal-witness.test.ts`、`edge-remap.test.ts`、`subshape-witness.test.ts`、`construction-geometry-gotcha.test.ts`、`draft-parametric-e2e.test.ts`。
5. 退出条件：`npm run build` + `npm run typecheck` + `npm run test:unit` 全绿；新发射代码中 `grep -E "cad\\.(edgeRef|faceRef)"` 为 0（除历史注释/计划外），拓扑槽位无 `cad.edgeN/faceN/vertexN`。

### Phase 2：反向解析（`to-fcstd`）

1. `frontend.ts` 新增选择表达式 AST 收集（`entitySelectionArgs` / `entitySelectionVars`）。
2. `plan.ts` 收敛 `TopoRefMarker`/`topoRefVars`，重写 `resolveEdgeNumbers`/`resolveFaceNumbers`，更新 `NON_MODELING_CALLEES` 和变量/内联分支，旧 API 显式 fail。
3. 更新 `to-fcstd.test.ts`（12 处旧用例 + 新语法/off-by-one/别名/拒绝旧语法用例），必要时更新 `to-fcstd` selfcheck/coverage 测试。
4. 退出条件：`npm run test:unit -- to-fcstd` 及 `to-fcstd` 集成/e2e 全绿；`to-fcstd` 对转换器新产物往返 `to-fcstd(convert(sample))` 与旧产物的 FCStd 结构等价（以现有 to-fcstd 测试的 FreeCAD 重算体积/结构断言为准）。

### Phase 3：fixtures、统计脚本与全量门禁

1. 重新生成 3 个含旧 API 的 checked-in `.faijs` fixture（`fixtures/gears/MATCH/timing_gear_example/model/Body.faijs`、`fixtures/library2/MATCH/056/model/main.faijs`、`fixtures/library2/MATCH/099/model/Body.faijs`）；不要手改。
2. 更新 `scripts/faijs-script-census.mjs` 的 `UTILITY_OPS`（`edgeRef` 口径）并重跑 census（若仓内保存基线则一并更新）。
3. 按 faijs-freecad AGENTS 的 CI 口径执行：`npm run test:unit` → `npm run test:integration` → 相关 e2e / `scripts/ci.ps1`；全量 MATCH 样本走 `scripts/roundtrip-pass.txt` 的 parity job（按仓库规定，不通过跑 CI 找 bug；先跑单测/集成，再按清单验证）。
4. 核对关键指标不回退：参数化纯度（`parametric-purity`）、L1 覆盖率、`roundtrip-pass.txt` MATCH 集与 `roundtrip-xfail.json` 不因语法迁移产生新失败；若某个样本因新 API 行为变化失败，按静态判定规则冻结 L3′ 并更新账本，不掩盖。
5. 确认 `fixtures/qq/MATCH/铝合金散热件/mapping.json` 等 ledger reason 标签未被误改。

### Phase 4：清理

1. 清理 `feature-translate.ts` / `codegen.ts` / `static-subelement-resolver.ts` / `convert.ts` / `edge-remap.ts` 中的旧 API 注释与过期 GOTCHA 说明（历史分析文档除外）。
2. 删除临时兼容代码（如为过渡保留的旧 helper 别名），`npm run lint`、`npm run typecheck` 收尾。
3. 更新 faijs-freecad 的 README/AGENTS 若提到旧 API（当前 grep 未在 README/AGENTS 命中；只需保持无新增）。

## 7. 验收矩阵

| 验收项 | 判定方式 | 通过标准 |
|---|---|---|
| 发射语法 | grep 生成产物 + `feature-translate.test.ts` / `codegen.test.ts` | 拓扑槽位只出现 `cad.edges/faces/vertices(...).nth(k)` 或选择器字符串；无 `cad.edgeRef` / `cad.faceRef` |
| 0/1 基 | 新单测 + 真实样本 `Edge17` 发射为 `.nth(16)`、`Face5` → `.nth(4)` | 1 基→0 基恰一次 `-1`；反向解析 `+1` 精确回原 `EdgeN` |
| retarget | `codegen.test.ts` 新增双回归：旧 edgeRef 路径 → 重定向到链头；direct-import/见证路径 → 保持 base 不重定向 | 多 Body/多模块下与旧行为逐样本一致 |
| 几何子形状保留 | `filling-fillSurface.test.ts` 继续断言 `cad.edgeN/faceN`；binder 输出测试通过 | fillSurface/binder 未被误改；拓扑槽位静态守卫拦住几何 Shape |
| 反向解析 | `to-fcstd.test.ts` 新语法 + 往返测试 + FreeCAD 重算体积断言 | `to-fcstd(convert(sample))` 结构/几何与升级前一致；旧语法明确 fail |
| 转换质量 | `test:unit`、`test:integration`、parity 清单 | 全绿，无新增 gap；MATCH 集不缩小 |
| 代码卫生 | `npm run lint`、`npm run typecheck`、`scripts/check-file-encoding.mjs` | 全绿 |

## 8. 风险与对策

| 风险 | 触发点 | 对策 |
|---|---|---|
| 0/1 基错位 | `feature-translate.ts` 各发射点直接写 `.nth(n - 1)`，或 `to-fcstd` 解析时忘记 `+1` | 集中在 `topology-ref.ts` 两个函数；双向单测 + 真实样本抽查 `Edge17→nth(16)`、`Face5→nth(4)` |
| retarget 语义丢失 | 旧 `edgeN` 与 `edgeRef` 新语法相同，codegen 无法用文本区分是否重定向 Body 链头 | 结构化 `TopoRefExpr` + `retargetable` 标志；两个方向的回归测试（直接导入不重定向；edgeRef 路径重定向） |
| 把几何子形状发进拓扑槽位 | 复用 `resolveSubelement` 的 `cad.edgeN` 表达式；binder 输出传给 fillet/chamfer | 新增转换期静态白名单守卫，命中即 L3′ 冻结并记录 reason；不依赖运行期 gate 试错 |
| 反向解析被 chain 展开干扰 | `hoistNestedCadChains` 生成 `__inline_chain_N`，plan 无法从临时名恢复语义 | frontend 在 AST 层直接收集选择表达式到 `entitySelectionArgs` / `entitySelectionVars`，plan 查表；不依赖临时名 |
| 选择器语义变化 | named view 语义 Z-up；若历史发射包含 `top/front` 等字符串会变更匹配 | 已 grep 全仓无 named view 字符串；重构后加一条断言限制发射字符串只含方向/极值表达式 |
| fixture / 账本漂移 | 3 个 checked-in `.faijs` 旧语法失效；ledger reason 被误改名 | fixture 用新转换器重新生成；reason 标签不动；Phase 3 核对 `roundtrip-pass.txt` / `roundtrip-xfail.json` |
| 旧 `to-fcstd` 兼容脚本失效 | 仓外脚本仍用 `cad.edgeRef` | 新 faijs 已不接受旧语法；to-fcstd 对旧语法显式 fail `legacy-topology-api`，错误消息给出新写法，不做隐式转换 |
| 扩大改动面 | 顺手把 `cad.faceBySelector/created/sharedEdge` 引入转换策略或改 `edge-remap` | 本方案明确非目标（§9），新能力只在 `to-fcstd` 白名单/解析层按需留口，不改发射策略 |

## 9. 非目标（本次不做）

- 不修改 faijs 本体；不要求 faijs 为 faijs-freecad 保留旧 API 兼容层。
- 不改变 `edge-remap.ts` 的指纹算法、1 基内部口径与失败判据。
- 不改变 `Surface::Filling`、ShapeBinder 的几何子形状表达方式。
- 不引入 `cad.sharedEdge` / `cad.created` / `cad.evolution` 来替代现有发射策略或做新的参数化升级。
- 不修改 ledger 原因标签、匹配阈值、`roundtrip-pass.txt` 清单规则。
- 不回写历史 `docs/analysis/*` 与旧 `docs/plans/*`。

## 10. 修改文件清单（checklist）

- [ ] `package.json` / `package-lock.json`：升级 `@faicad/faijs-all` 到含新拓扑实现的版本
- [ ] 新增 `src/topology-ref.ts`：拓扑引用结构化类型、渲染（`nth(N-1)`）、解析常量、槽位静态守卫
- [ ] `src/feature-translate.ts`：`1708/1725/1736` 三个 helper + `3767/3792/4496/5954/6048/6138-6139/6209-6210` 调用点；拓扑槽位静态守卫；过期注释
- [ ] `src/codegen.ts`：`renderCadCall` 支持 `TopoRefExpr`；`1545-1630` retarget 结构化；`2261+` 依赖扫描支持 `TopoRefExpr`；更新相关注释
- [ ] `src/static-subelement-resolver.ts`：保持几何 `cad.edgeN/faceN/vertexN`，不再承担拓扑槽位引用
- [ ] `src/edge-remap.ts`：仅注释/名称更新（逻辑与 1 基口径不变）
- [ ] `src/to-fcstd/frontend.ts`：新增选择链 AST 收集（`entitySelectionArgs` / `entitySelectionVars`）
- [ ] `src/to-fcstd/plan.ts`：统一 `TopoRefMarker`、`topoRefVars`；`resolveEdgeNumbers` / `resolveFaceNumbers` 改 `ordinal0 + 1`；`NON_MODELING_CALLEES` 更新；旧 API 显式 fail；变量/内联 switch 更新
- [ ] 测试：`feature-translate.test.ts`、`codegen.test.ts`、`fillet-edgeN.test.ts`、`s1-placed-import.test.ts`、`s1b-parametric-ordinal-witness.test.ts`、`edge-remap.test.ts`、`subshape-witness.test.ts`、`construction-geometry-gotcha.test.ts`、`draft-parametric-e2e.test.ts`、`filling-fillSurface.test.ts`、`to-fcstd.test.ts`；新增 `topology-ref.test.ts`、to-fcstd 新语法/off-by-one/拒绝旧语法用例
- [ ] fixtures：重生成 `fixtures/gears/MATCH/timing_gear_example/model/Body.faijs`、`fixtures/library2/MATCH/056/model/main.faijs`、`fixtures/library2/MATCH/099/model/Body.faijs`
- [ ] `scripts/faijs-script-census.mjs`：`UTILITY_OPS` 中 `edgeRef` 口径更新
- [ ] 最终验证：`npm run typecheck`、`npm run lint`、`npm run test:unit`、`npm run test:integration`、parity 清单与转换质量账本核对（按 AGENTS 流程）
