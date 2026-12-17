# faijs-freecad 独立后开发计划（occt-wasm 5.6 重估版）

- 日期：2026-10-05
- 状态：**执行中 —— G0 + G1 + G0-C 已完成（2026-10-06）；G0-D 修复已实施，V-2 通过（60 样本差分零差异，2026-10-06），V-3 全量 parity 待跑；G2 起未开工**
- 仓库：本仓（`@faicad/faijs-freecad`，已从 faijs monorepo 拆出为独立 git 仓；撰写时机器位于 `D:\Faicad\faijs-freecad`）
- 语料：`<CORPUS_ROOT>`（撰写时机器为 `D:\Faicad\FreeCAD-library`，约 3,200 个 `.FCStd`；本机现为 `C:\git\F-CAD\FreeCAD-library`，经 `FAIJS_FCSTD_CORPUS` 注入，见 README 与 `2026-12-17-faijs-050-upgrade-audit.md` §9.1）
- 转换工程（工具侧，非本仓）：`../fcstd-port`（`run-sweep` / `step-invariants.py` / `parity-judge.py` / truth；撰写时机器为 `D:\Faicad\fcstd-port`）
- 内核：`occt-wasm@5.6.0`（peer `^5.6.0`）
- 前置文档（在 monorepo）：`docs/plans/2026-10-03-fcstd-post-rebaseline-dev-plan.md`、`2026-10-01-fcstd-port-next-dev-plan.md`、`2026-10-05-occt-wasm-upgrade-3-8-to-5-6-plan.md`

## 0. 用户原话（2026-10-05）

> 由于把faijs-cadquery和faijs-freecad从本项目的子包里独立出去了。你可以查看D:\Faicad\faijs-cadquery，D:\Faicad\faijs-freecad项目。  
> 后续这两个项目的开发，其开发计划文档要写入各自自己的docs/plans目录里。  
> 然后，由于occt-wasm从3.4升级到了5.6，增加了很多新的api，所以cadquery、freecad之前blocked的很多功能，要重新评估。请为这两个项目分别写一份新的开发计划，总结之前的进展以及后续的所有的开发内容和安排。

---

## 1. 之前进展的总结

### 1.1 全量漏斗（0.27.0 引擎基线，2026-10-04 实测）

| 阶段        | 数字le                                             |
| --------- | ------------------------------------------------ |
| stage1 翻译 | ok **3,049** / gap **151** / failed 1（语料 3,201）  |
| stage2 执行 | ok **2,772** / timeout **46** / run-fail **318** |
| parity    | pass **860** / fail **1,559** / no-truth 2       |

**run-fail 318 的桶（2026-10-04 全量重判后）**：

| 桶                        | 数量      | 性质                                        |
| ------------------------ | ------- | ----------------------------------------- |
| sketch                   | **110** | 草图求解/轮廓（本仓 + `@faicad/faijs-sketch`）      |
| edgeRef-lineage（G3 拓扑身份） | **105** | 面/边序号与 lineage 对不上                        |
| fillet-kernel            | **39**  | `E_FILLET_RADIUS_TOO_LARGE` 等内核 fillet 失败 |
| sweep-transition（H 组）    | **26**  | 已前移为 stage1 显式 gap，不再污染 stage2            |
| other                    | 31      | 零散（含 worker 崩溃残留）                         |
| kernel-boolean           | 7       | `union` 降级链全败                             |

**parity fail 分类（2,421 verdicts）**：com 1,250 / bbox 1,122 / volume 1,071 / area 1,026 / solids 708。

### 1.2 各组处置结论（拆分前的收口状态）

| 组      | 主题                           | 结论                                                                                                                                                                                                |                                                                      |
| ------ | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| F      | kernel-boolean 161（旧粗口径）     | **重定性为 faijs 侧缺陷**：`brpEmbeddedLocation`（`src/unpack.ts`）只读平移，纯旋转内嵌被判为 null ⇒ `cad.place` 二次施放 ⇒ 退化薄片 ⇒ fuse 全败。已修，留档 `src/brp-embedded-location.test.ts`（4 用例）。真 `kernel fuse failed` 只剩 **7** 个 |                                                                      |
| G      | edgeRef-lineage 104→105      | 分两子类：① `has no role lineage`（冻结资产面天然无 role 表，语义必然）；② `edge ordinal N out of range`（FCStd 端序号 vs faijs 重建序号不同）。**两者同属 G3 拓扑身份域**，未硬修。**→ 2026-10-06 立项**：本仓 `docs/plans/2026-10-06-g3-topo-identity-edgeref-plan.md`（实测 101+3 条、四桶画像、路线 A/B/C 与批次 G3-0~G3-5）。**✅ 终态（2026-10-07，全套收口见该计划的 G3-2b~G3-5/D2/F-1/F-2 各节）**：G3-1 域重定向 + G3-2b 指纹序号重映射 + G3-2d 散件布尔树重放 + G3-5 基础设施失败恒等回退（零回归）；G3-2f 链式 fillet 重放与 F-2 闭合边指纹放宽两次探索均被桶复测证伪回退（负结果入册）；D2 减法基座判据（0.30.9 升级后收窄为仅 Chamfer）；F-1 证实 missing-base 53/53 全为级联传导、不立项。**最终：G3 家族 101 样本 = 3 RUN-OK / 98 转换期显式 gap / 0 运行期失败**；残留仅 Chamfer-on-subtractive（LinearSlide×3，待 faijs core 后续修复）。**→ 2026-10-08 全量实测终版（faijs 0.30.9，用户批准；四批 merge 3202/3202 全覆盖，fcstd-port `out/full-0309-final.json`，生成脚本 `scripts/export-fcstd-full0309-final.py`）**：sweep 工具硬化（每产品子进程隔离 + convert+run 全流水线 150s 硬超时——治首轮 245 处 2GB OOM 与 xtal 类运行期无限求解）；终版 3202：RUN-OK **2299（71.8%，历史最佳）** / 显式 gap 324 / RUN-FAIL 569 / TIMEOUT 9 / MISSING 1；RUN-FAIL 分桶主导项 `revolve: CONSTRUCTION_FAILED` 415 条，其中 411 条集中于 `Mechanical Parts/Fasteners/Bolts & Screws`（该族 435 样本 **0 RUN-OK**——整族未通，revolve 构造根因待查）。**→ R-2/R-3 已解封（2026-10-08，同计划 §10）**：根因**不是** core 建面口径、也**不是**贴轴，而是 `cad.profile` 无 `plane` 参数 + M8.3 只给特征结果落 `cad.place` ⇒ 非恒等 Placement 的草图（本族为 120° 循环旋转 Q=(.5,.5,.5,.5)）被钉在全局 z=0 平面，绕垂直于该平面的轴回转即退化；与 H14（Beds loft 截面）同缺陷类。已在 `Part::Revolution` 分支按草图自身 Placement 先 place 再 revolve（纯静态判据）。**全族复测：RUN-FAIL→RUN-OK 411、gap 24 不变 ⇒ 该族 0 → 411 RUN-OK（94.3%）**；非螺栓回归面 7 个（改前 RUN-OK 仅 1 个）实测零回归。全量投影：RUN-OK 2299→**2678**、RUN-FAIL 569→**43**。**✅ **冲突已裁决（R-1，2026-10-08；承接 `docs/plans/2026-10-08-full0309-convergence-plan.md` §9）**：30 条 RUN-FAIL 的**直接来源已坐实**——`edge-remap.ts` 的 **G3-5 恒等回退**（重放器基础设施失败 ⇒ 返回 `{ok:true, map:空}` ⇒ 冻结 EdgeN 原样发射）。30/30 每条至少命中一个恒等回退目标（其中 5 条另有 `ok-map` 目标、LaundryMachine 另有 1 条 `fail`）。**全量画像（433 个含 fillet/chamfer 的产品）证伪该回退**：恒等回退命中 **114 RUN-FAIL vs 35 RUN-OK**（特征级 258 vs 42），且**原因级交叉无任何可分离判据**（Revolution/Groove 301、Midplane 187、no-Profile-link 168、replay-fuse-failed 100 四类主因**全为混合桶**）⇒ 恒等回退是抛硬币，违反铁律（AGENTS.md：RUN-FAIL 即转换期 bug）。**已修**：基础设施失败一律 `ok:false` 诚实 bake（`src/edge-remap.ts`，含 2 条变异守卫单测）。**153 个受影响产品定向复测**：RUN-FAIL→显式 gap **115**、RUN-OK→gap **32**（诚实代价，含 Fridge / DIN463 垫圈族 /Yellow_gearmotor_straight 等旧回退的命名保护对象）、RUN-OK 维持 5、残余 RUN-FAIL 1（`Baterry 9 volts`，`faceRef` 类非 edgeRef，登记 R-4）。**G3 家族 30 条 RUN-FAIL 归零**（30/30 转显式 gap）。既有结论「0 运行期失败」**确已被推翻并就此收口**；R-1b（补全重放器以夺回 32 条）登记为后续项，其中 21/32 的成因是重放器只读 `Profile`/`Sections`、未兼容旧档 `Sketch` 拼写（`feature-translate.ts:613` 的 `profileLink` 已双拼写）。专项承接 `docs/plans/2026-10-08-full0309-convergence-plan.md` |                                                                      |
| H      | sweep-transition 26          | **判定不可行并前移为 stage1 显式 gap**：`feature-translate.ts:1950-1954` 记 \`sweep-transition-unsupported:transformed                                                                                         | round`（honest bake）；留档 `feature-translate.test.ts:2028-2039\`（四值全断言） |
| I      | com 大偏移 253                  | 分类器实测：`B==A` 185 / `TRUTH-DOUBLE-APPLY` 33（其中**只有 8 个**满足 `fails ⊆ {bbox, com}` 才是帧候选）/ neither 34 / 分类器缺陷 1。**faijs 侧帧缺陷 0**；8 个帧问题的修法三次被自己的实测否决，未定                                              |                                                                      |
| I-ext  | profile 混入 terminal compound | **已修**（`codegen.ts` 的 `PROFILE_OPS` 过滤）；影响 727/3,131 语料。**残留**：5 个 sketch 独立 live 终端未修                                                                                                            |                                                                      |
| I-ext2 | `cliCheck` 误报运行时合并的 op       | **已修**（`CliCheckOptions.libs`）；每产品误报 1 条 → 0                                                                                                                                                      |                                                                      |
| K      | stage1 gap top3              | `sketch-empty-geoms` 28 / `extrusion-zero-length` 19 / `shape-asset-broken` 27 **三类均已修**；余 `multifuse-missing-dependency` 11 / `fillet-missing-base` 7 等                                          |                                                                      |
| L      | promote / truth 口径           | 需用户批准，未执行                                                                                                                                                                                         |                                                                      |

### 1.3 本仓铁律（写计划前必须重申，它决定了解法形态）

**禁止运行期尝试，一切结论静态提前可知**（`AGENTS.md`）。转换期必须由静态判定决定每个结果；发射出去的代码若在运行期失败而静态检查判定它能过 = 严重 bug。

对 5.6 重估的**直接约束**：新内核能力只有在**能于转换期静态判定「这条一定能成功」**&#x65F6;才允许发射；跑不了就 honest bake（冻结几何），**不许「先发射跑了看炸不炸」**。因此本计划里每条解封都必须带「静态判据」一栏。

### 1.4 独立仓现状（2026-10-05 实测）

| #       | 事实                                                                                                | 影响                                                                                                                               |
| ------- | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| **S-1** | 本仓**只生成代码**，几何能力全部经 core 的 `cad.*` op 面（`feature-translate.ts` 发射 `cad.sweep` / `cad.helix` 等）    | **5.6 的新内核 API 不能由本仓直接接**（与 cadquery 不同：cadquery 有 `src/workplane.ts:570` 直连 `getKernel()`）。⇒ 本仓的解封路径必须经 **core 扩展** 或 **转换期烘焙** |
| **S-2** | 本仓确有内核直连，用于**转换期静态判定**（`src/external-geo.ts:265` 用 kernel 读 `.brp`；`src/draft-draw.ts:195` 声明内核面） | 「转换期调 kernel 做静态决策/烘焙」是**已有先例的合法路径**，符合 §1.3 铁律                                                                                  |
| **S-3** | 语料与转换工程都在（`<CORPUS_ROOT>`、`../fcstd-port`；撰写时机器为 `D:\Faicad\FreeCAD-library`，本机现为 `C:\git\F-CAD\FreeCAD-library`，经 `FAIJS_FCSTD_CORPUS` 注入），`fcstd-port/out` 有产物 | 验证链路可用                                                                                                                           |
| **S-4** | 本仓 `scripts/rebased-sweep.ts` 免 tgz 直跑工作树代码                                                       | 测量门可用                                                                                                                            |
| **S-5** | 依赖靠 registry（`@faicad/faijs` peer ^0.29.0、`@faicad/faijs-sketch` 依赖、`occt-wasm` peer ^5.6.0）      | 拆分后**首次 install/build/test 是否真绿未在本轮验证**（见 G0-1）                                                                                  |

---

## 2. occt-wasm 5.6 新面（实测取证）

取证：`grep -nE "^    [a-zA-Z_][a-zA-Z0-9_]*\(" node_modules/occt-wasm/dist/index.d.ts` ⇒ **212 个方法**（5.6.0）。

### 2.1 对本仓有意义的增量（其余见 cadquery 计划 §2，同一内核面）

| 行                                       | 方法 / 类型                                                                                                                   | 对本仓的意义                                                                                                                           |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `:219`                                  | `sweepAdvanced(profile, spine, options)`                                                                                  | **`transitionMode`（Transformed/RoundCorner/RightCorner，字段 `types.d.ts:285`）⇒ 直接命中 H 组 26 条**                                     |
| `:312`                                  | `SweepFullOptions`：`support`（SpineSupport）/ `law` / `lawLength` / `lawEndFactor`                                          | FreeCAD 沿脊支撑面、变截面扫掠的可能通道                                                                                                         |
| `:304` + `:437`                         | `booleanOp(op, args, tools, options) → EvolutionData{result, modified, generated, deleted}`                               | **拓扑演化的权威数据 ⇒ G3 拓扑身份 105 条的大门**                                                                                                 |
| `:393`                                  | `BooleanOpOptions`：`fuzzyValue` / `glue`(BooleanGlue) / `simplifyAngularTolerance` / `inputFaceHashes` + `hashUpperBound` | 近共面/近重合布尔 ⇒ kernel-boolean 7 条 + 近重合类 parity 失配                                                                                  |
| `:250`                                  | `makeHelixWireHanded(..., leftHanded?)`                                                                                   | `Part::Helix` 的旋向（`feature-translate.ts:2034`）                                                                                   |
| `:157`                                  | `chamferAsymmetric(solid, edge, d1, d2, referenceFace?)`                                                                  | 非对称倒角（FreeCAD 部分倒角形态）                                                                                                            |
| `:36`                                   | `getBoundingBox(shape, { precise, useTriangulation })`                                                                    | ⚠ **度量口径**：`precise:false` 给的是「解析极值 + B 样条控制凸包 + 容差」的**松盒**；`precise:true`（默认）是精确极值。**parity 的 bbox 类 1,122 条可能有口径成分**，见 §3.5 假设 |
| `:80/:82`                               | `wireframe(shape, { source: "curve" \| "triangulation", deflection })`                                                    | `source:"triangulation"` 读已存网格多边形，无 polygon 的边才回退曲线采样 ⇒ **可能绕开 `BRepAdaptor_Curve::No geometry` 崩溃**（Beam-coupling ×2）           |
| `:348/:354`                             | `subShapeHashes(shape, type, upperBound)` / `hashCode`                                                                    | 拓扑身份指纹（G3 的输入侧）                                                                                                                  |
| `:569-585`                              | `*WithHistory` 全族（`translate/fuse/cut/fillet/rotate/mirror/scale/intersect/chamfer/shell/offset/thicken`）                 | 逐步演化的 lineage（core 已在用，见 §3.3）                                                                                                   |
| `xcaf-document.d.ts:93/127/135/141/148` | XCAF `addShape({assembly})` / `getReferredLabel` / `getLocation` / `getSubShapes` / `addSubShape`                         | FCStd 的 App::Part / Link 层级导入导出（本仓**暂不涉及**，fcstd 走 Document.xml 而非 XCAF）                                                         |

### 2.2 仍然缺（实测 grep 0 命中，不许再写「可能有」）

`BRepFeat_MakePrism`、`BRepOffsetAPI_MakeFilling`（N 边域填充）、`BRepTools_ReShape`、多截面 `MakePipeShell::Add` × N、`XCAFDoc_LayerTool`、`BRepProj_Projection`（边→面投影曲线）。

---

## 3. blocked / gap 全量重估

### 3.1 H 组 · sweep-transition 26（**5.6 命中，最大单项解封**）

| 项        | 内容                                                                                                                                                                                 |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 原判定      | `sweepPipeShell(profile, spine, frenet?, smooth?)` 无 transition 参数 ⇒ 实现路线不可行 ⇒ honest bake                                                                                         |
| 5.6 依据   | `sweepAdvanced(profile, spine, { transitionMode })` `:219` + `TransitionMode{Transformed=0, RightCorner=1, RoundCorner=2}`                                                         |
| **归属**   | **在 core**：`packages/core/src/api/brep-mirror/sweepFns.ts:129` 硬拒 `cfg.transitionMode !== 'right'`（抛 `SWEEP_TRANSITION_UNSUPPORTED`），底层 `:141/:179/:244` 全走 `sweepPipeShell`。本仓改不到 |
| 本仓动作     | ① 推动 core 把 `sweepFns.ts` 的 transitionMode 分支改走 `sweepAdvanced`；② core 就位后，把 `feature-translate.ts:1950-1954` 的 bake 分支**恢复为发射**（`:1969` 的 `opts.transitionMode = transition` 已就绪） |
| **静态判据** | `feature-translate.ts:782` 的映射表只能产出三个枚举值之一；转换期即可判定「发射 or bake」，不需要运行期试探                                                                                                            |
| 预期       | 26 个文件从 stage1 gap 回到可翻译；随后进 stage2 复测（**能否 run-ok 是另一回事，需实测**）                                                                                                                    |

### 3.2 G3 · edgeRef-lineage 105（**5.6 打开大门，但是大工程**）

| 项            | 内容                                                                                                                                                                         |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 原判定          | 两子类：① 冻结资产面无 role 表（语义必然）；② FCStd 端 edge 序号 vs faijs 重建序号不同（拓扑身份失配）                                                                                                        |
| 5.6 依据       | `booleanOp(...)` → `EvolutionData{modified, generated, deleted}` `:437`；`inputFaceHashes` + `hashUpperBound` `:393`；`subShapeHashes` `:348`；`*WithHistory` 全族 `:569-585`   |
| 重估           | **此前只能靠 `hashCode` 猜对应关系，现在有 OCCT 官方的 `modified/generated/deleted` 演化三元组** ⇒ ① 可把「资产面」接入 role 图（用 `subShapeHashes` 建指纹，演化后按 `modified` 追踪）；② 边序号问题可用「演化链上的序号重映射」替代「原始形状序号」 |
| **归属**       | 半 core 半本仓：演化数据在 core 的 `packages/core/src/api/edge-ref.ts` / boolean 链路；ordinal 记录语义在本仓翻译侧                                                                                |
| **静态判据（关键）** | 转换期必须能判定「这条 edgeRef 一定能解析」否则 bake。**新增能力不改变这条铁律** ⇒ 落地形态 = **转换期先算演化链（本仓可用 S-2 的 kernel 直连），能算出就发射，算不出就 bake**                                                             |
| 预期           | 105 条分批改；先做「资产面接入 role 图」子类（机械、量大），再做 ordinal 重映射                                                                                                                          |

### 3.3 fillet-kernel 39

| 子类                                | 5.6 依据                                                                                             | 归属           | 判定                                                        |
| --------------------------------- | -------------------------------------------------------------------------------------------------- | ------------ | --------------------------------------------------------- |
| 变半径圆角（若有语料）                       | `filletVariable`（**core 已有**：`packages/core/src/api/fillet-variable.ts`，`api-namespace.ts:89` 已导出） | core 已有，本仓发射 | **候选**：需先扫语料确认 FreeCAD 变半径 fillet 的比例，无语料就不立项             |
| 非对称倒角                             | `chamferAsymmetric` `:157`                                                                         | core 需新增     | 候选，同上                                                     |
| 半径过大（`E_FILLET_RADIUS_TOO_LARGE`） | 5.6 **无**新 fillet 通道                                                                               | —            | **仍 blocked**；出路是转换期静态判定「该半径不可行」⇒ **bake**（符合铁律），而不是运行期重试 |

### 3.4 kernel-boolean 7 + 近重合类 parity 失配

| 项        | 内容                                                                                                              |
| -------- | --------------------------------------------------------------------------------------------------------------- |
| 5.6 依据   | `BooleanOpOptions.fuzzyValue`（近重合几何合并）+ `glue`（BooleanGlue: Shift 部分共面 / Full 整面共面）+ `simplifyAngularTolerance` |
| 原残留      | 7 个 `union` 失败，输入多含 ShapeBinder / import_brep 产物（共面/近共面）                                                        |
| **归属**   | core 需暴露 fuzzy/glue 通道（实测 core 当前 **0 处** `fuzzyValue` / `booleanOp(`）                                          |
| **静态判据** | 转换期用 kernel 直连（S-2）先跑一次 `booleanOp`，成功才发射、失败就 bake ⇒ **这是"转换期内核试算"，不是"运行期尝试"**，符合铁律                             |
| 风险       | `fuzzyValue` 会合并近重合并**可能改变体积** ⇒ parity 判据要同时看 volume 与拓扑，不许只看「不崩了」                                             |

### 3.5 假设：bbox 口径差 —— ✅ **已验证，结论：不成立**（2026-10-05）

原假设：`getBoundingBox` 的 `precise` 开关说明 5.6 存在两种 bbox 口径，parity 的 bbox 类 1,122 条里可能有一部分是**度量口径差而非几何差**。

**第一步就证伪了一半**：parity 两侧根本不经过 occt-wasm —— truth 与 candidate 都是 OCP，且调用**完全相同**：

| 侧 | 位置 | 调用 |
| --- | --- | --- |
| truth | `fcstd-port/tools/export-fcstd-truth.py:100` | `BRepBndLib.Add_s(shape, box, True)` |
| candidate | `fcstd-port/tools/step-invariants.py:33` | `BRepBndLib.Add_s(shape, box, True)` |

**第二步实测**（探针 `fcstd-port/tools/_g1-bbox-caliber.py`，对候选 STEP 同时算 `tri=Add_s(True)` / `anly=Add_s(False)` / `optimal=AddOptimal` 三种口径，用 `parity-judge.py` 自己的 `bbox_rel_err` 打分）：

| 样本集 | 结果 |
| --- | --- |
| bbox-**only** 失败（全部 11 个） | 9 个三种口径**一致地 FAIL**（真几何差）；**2 个**只有 `optimal` 过（4e-2 → 3e-8） |
| 任意含 bbox 失败的前 100 个 | **100 / 100 三口径全 FAIL**，0 个被口径解释 |

⇒ **结论：不成立**。bbox 类 1,122 条按**几何失配**处理，不立项统一口径。

**附带发现（新风险，登记不立项）**：现行 `Add_s(..., True)` 是**松盒**（用已存/现算三角网格），敏感度不足 —— 100 个样本里 **23 个**的 `optimal` 差异 > `tri` 的 **10×**（ISO4762 螺钉族：tri ≈ 1e-5~1e-4，optimal ≈ 3.81e-2）。
⇒ 方向与原假设**相反**：bbox 存在的不是「假 FAIL」风险，而是**「假 PASS」风险**（松盒掩盖真实差异）。
⚠ 改判据/truth 属 L 组（§5 G7-5），**须用户批准**，本批不动。

### 3.6 与 5.6 无关、但仍是主战场的项

| 项               | 数量                                                            | 说明                                                     |
| --------------- | ------------------------------------------------------------- | ------------------------------------------------------ |
| sketch          | 110                                                           | 草图约束投影残量 + bake；与内核无关（`@faicad/faijs-sketch` + 本仓投影逻辑） |
| I 组 com/bbox    | 253（其中 8 个帧候选）                                                | truth 侧与根因分析，与内核无关                                     |
| I-ext 残留        | 5 个 sketch 独立 live 终端                                         | live-shapes 层过滤，需单独立项（会改 profile 语义）                   |
| gap 余量          | `multifuse-missing-dependency` 11 / `fillet-missing-base` 7 等 | 逐类清零（K 组延续）                                            |
| timeout         | 46                                                            | 未分桶（真慢 vs 卡死）                                          |
| **solids 1vsN** | 479（含在 708 内）                                                 | 根因已定：boolean op 内建 `keepHidden` ⇒ 非消费漏判，**升引擎不修**      |

---

## 4. 跨仓协作接口清单（**拆分后的核心新约束**）

本仓只发射 `cad.*` op，几何能力全部来自 core。5.6 的新内核能力要落到 FCStd 语料上，**必须在 core 先开通道**。以下逐项列明（提给 monorepo）：

| #       | 需要的 core 能力                                                      | 内核依据                         | 解锁                          | core 现状                        |
| ------- | ---------------------------------------------------------------- | ---------------------------- | --------------------------- | ------------------------------ |
| **X-1** | `cad.sweep` 支持 `transitionMode: transformed \| round`            | `sweepAdvanced` `:219`       | H 组 **26**                  | `sweepFns.ts:129` 硬拒非 `right`  |
| **X-2** | `cad.sweep` 支持 `support`（SpineSupport）/ `law` 变截面                | `SweepFullOptions` `:312`    | 待语料确认                       | 无                              |
| **X-3** | boolean 的 `fuzzyValue` / `glue` 通道                               | `BooleanOpOptions` `:393`    | kernel-boolean **7** + 近重合类 | core 0 处                       |
| **X-4** | 拓扑演化数据外露（`EvolutionData` 的 modified/generated/deleted + hash 追踪） | `:437` + `:393`              | G3 **105**                  | core 已在用 `*WithHistory`，但本仓拿不到 |
| **X-5** | `cad.helix` 的 `leftHanded`                                       | `makeHelixWireHanded` `:250` | `Part::Helix` 旋向            | 待确认                            |
| **X-6** | `cad.chamfer` 非对称双距离                                             | `chamferAsymmetric` `:157`   | 少量倒角                        | 无                              |
| **X-7** | `wireframe` 可选 `source:"triangulation"`                          | `WireframeOptions` `:82`     | Beam-coupling ×2 崩溃         | 待定位调用点                         |


**本仓的两条落地路径（按 §1.3 铁律排序）**：

1. **路径 A（首选）**：推动 core 开通道 → 本仓发射参数（形态干净、可参数化）。
2. **路径 B（兜底，且是合法形态）**：转换期用 kernel 直连做**静态试算/烘焙**（S-2 先例），能算出就发射、算不出就 honest bake。**它不是运行期尝试**。

> 任一路径都不允许「发射后运行期炸了再说」。

---

## 5. 开发批次（G0 → G7）

循环纪律（不变）：取点 → `rebased-sweep.ts --only <list>` 复现 → 定位源码 → 改代码 + 单测 → 同文件复跑至 pass → rebuild + 提交 → 下一个。**一类一修、一修一测、一次一提交**；stderr 零容忍；长任务串行；验收用 acorn AST 口径（正则口径噪声过大）。

| 批 | 主题 | 规模 | 预期 | 依赖 |
|---|---|---|---|---|
| **G0** | 独立仓自举 + 测量门复验 | 小 | ✅ **已完成**（见 §5.1 结果） | 无 |
| **G1** | bbox 口径假设验证（§3.5） | 小 | ✅ **已完成：不成立**，转出一条「假 PASS」风险 | G0 |
| **G2** | H 组 sweep-transition 26（X-1） | 中 | 26 回到可翻译 | G0 + core + **G0-D 处置**（未解则只能走选项 C：单测自证，不上全量 parity） |
| **G3** | kernel-boolean 7（X-3）+ wireframe 崩溃（X-7） | 中 | 7 + 2 | G0 + core |
| **G4** | G3 拓扑身份 105（X-4），分子批 | 特大 | 分批解锁 | G0 + core |
| **G5** | fillet/chamfer 39（X-5/X-6 + 静态 bake） | 中 | 部分 | G0 |
| **G6** | sketch 110 | 大 | 最大单桶 | G0 |
| **G7** | I 组根因 + I-ext 残留 + gap 清零 + timeout 分桶 | 大 | 数据侧 | G0 |

---

### G0 · 独立仓自举（**最先做**）

| 序 | 项 | 判据 |
|---|---|---|
| **G0-1** | `npm install && npm run build && npm run typecheck && npm test` 在**独立仓**全绿（验证 S-5 的 registry 依赖链真通，含 `@faicad/faijs` 与 `/occt-kernel/occtKernel` 子路径） | ✅ tsc / eslint / build 全绿；测试 **39 文件 / 402 用例 / 0 skipped** |
| **G0-2** | `scripts/rebased-sweep.ts --only <5 个已知样本>` 直跑工作树代码，产物与拆分前一致 | ✅ 5 样本跑完，**2 RUN-OK 产 STEP**（Profile HEA / HEB），3 CONV-FAIL（语料本身有 gap，符合 151 gap 的已知比例）。manifest stem 映射、CLI BREP 执行、STEP 拷贝全通 |
| **G0-3** | 确认 `fcstd-port` 侧消费的是**本仓 `dist`**（旧坑：src 修了不 rebuild dist，直转验证不算数） | ⚠ **未达标，转独立议题**：见 §5.1 |
| **G0-4** | 把「语料 / 转换工程路径 + G0-3 的 dist 纪律」写进本仓 README | ✅ README 新增「外部依赖」「测量门」「dist 纪律」三节 |

#### 5.1 G0 结果（2026-10-05 实测）

| # | 发现 | 处置 |
|---|---|---|
| **G0-A** | **拆分当天就埋了一颗静默雷**：`src/**` 里 14 处语料/fixture 路径仍是 monorepo 的 4 级上跳（`join(here,'..','..','..','..','FreeCAD-library')`）。独立仓 `src` 只需 2 级 ⇒ 实际解析成 `D:\FreeCAD-library`（不存在）⇒ 12 个 e2e suite 全部 `describe.skipIf(!existsSync(...))` **静默跳过**，19 个用例死掉而 `npm test` 仍绿。`scripts/rebased-sweep.ts` / `probe-a2-exec-sweep.ts` 的 `repoRoot` 同样错位（`out/` 报告写到 `D:\out`） | **已修并留档**（commit `e802886`）：独立仓深度 2 级；README 记录「再改包层级必须同步改，否则 e2e 静默 skip 而非 fail」 |
| **G0-B** | `fcstd-port/package.json` 依赖 `file:../faijs/packages/faijs-freecad/faicad-faijs-freecad-0.29.2.tgz`，而该目录**已不在 monorepo 的 git 里**（只剩未跟踪的 `dist/` + `node_modules/` + 旧 tgz） | **未处置，转独立议题**：本仓已改用 `rebased-sweep.ts` 在进程内直跑 `src`，不经 tgz ⇒ **不阻塞后续开发**。真正需要 fcstd-port 侧 `run-sweep` 时再立项（同时要把它的 tgz 指向本仓 `npm pack` 产物） |
| **G0-C** | **内核版本错位**：本仓 `occt-wasm` = **5.6.0**，`fcstd-port` 侧安装的是 **3.8.4** | ✅ **已解（2026-10-06）**：`fcstd-port` 升到 `occt-wasm 5.6.0` + `@faicad/{faijs,faijs-freecad,faijs-sketch} 0.29.5`（本仓 `npm pack` 产物）。实测见 §5.2 |

> G0 的净结论：**本仓内的测量门已恢复可用**（G0-1/G0-2/G0-4 达标）；**跨仓链路已在新内核上打通，但暴露出一个 core 侧回归（G0-D）**，它阻塞所有依赖全量 parity 的批次。

#### 5.2 G0-C 升级与 A/B 复验（2026-10-06 实测）

**升级动作**：主仓 `npm run pack -- --only @faicad/faijs,@faicad/faijs-sketch` 产出 0.29.5 tgz；本仓 `npm pack` 产出 `faicad-faijs-freecad-0.29.5.tgz`；`fcstd-port` 的四个 `file:` 依赖改指 0.29.5，`occt-wasm` 改 `^5.6.0`。

- ⚠ **npm 自身故障**：`npm install` 崩在 arborist `#loadPeerSet`（`Cannot read properties of null (reading 'edgesOut')`，npm 10.9.7，解析 `node_modules/vitest` 时）。与本次依赖改动无关，用 `--legacy-peer-deps` 绕过；原 lock 已备份到 `out/package-lock.backup-20261005.json`。
- ⚠ **顺带发现**：`fcstd-port` 装的是 `three@0.186.1`，不满足 core peer `^0.162.0 \|\| ^0.184.0`（0.29.2 起就违反，之前靠 lock 绕过）。该仓 **0 处 import three**（纯遗留依赖）⇒ 降到 `^0.184.0`，零风险。

**A/B 复验**（`fcstd-port/tools/_g0c-ab-compare.py`，结果 `out/_g0c-ab.txt`）：A = 旧栈（occt 3.8.4 + 0.27.0），B = 新栈（occt 5.6.0 + 0.29.5），同一批 `.fai.zip`（0.27.0 时代的固定转换产物），8 个样本 `--force` 重跑。

| 指标 | 结果 |
|---|---|
| 执行成功率 | **8/8 RUN-OK**，无 run-fail / timeout（排除 449 个 Sprocket） |
| 同名 STEP 几何（8 个） | **solids 数全一致；volume 相对差 0.00e+00；bbox 相对差 0.00e+00** ⇒ **5.6 内核零回归** |
| 终端集合 | ⚠ **变了**（见 G0-D） |

> ⇒ **occt-wasm 3.8.4 → 5.6.0 对既有翻译产物是几何逐位零回归。** 这一条是本轮最有价值的结论：它意味着 §4 里所有「5.6 解封项」可以放心往上叠，不必担心内核升级把已 PASS 的 860 条打回去。

| # | 发现 | 处置 |
|---|---|---|
| **G0-D** | **core 0.27.0 → 0.29.5 的导出终端集合变宽**：同一份 `.fai.zip`（只声明 1 个终端 `assembly`，另有游离的 `let Sketch = cad.sketch(...)`），新栈导出 3 个 STEP（`0_Sketch` / `1_Fillet` / `2_assembly`），旧栈导出 2 个（`0_Fillet` / `1_assembly`）；pin-header 则是 1 → 3。最小复现：`00300e4653b7-Sliding_door` | ⚠ **阻塞所有依赖全量 parity 的批次**。见 §5.3。处置方案（core 侧「导出层三维判据」）已立项：主仓 `docs/plans/2026-10-06-step-export-excludes-2d-terminals-plan.md` |

> ⚠ **数字更正（2026-10-06）**：此前写的「新栈 5 个 / 旧栈 2 个」是错的。`fcstd-port/out/run-sweep-steps` 是**累积目录**，跨批次产物共存 ⇒ 那个 5 混入了 10-03 的旧文件。按 mtime 区分后真值是 **2 → 3**，且**增量只有未消费的 2D 草图**。同理 `_g0c-ab.txt` 里 8 个「同名全等」只有 4 个是真 A/B（TO92 / 两个矩形管 / M1.6），另 4 个从未被覆盖、是旧 vs 旧的自证；结论不变，但已用两对「旧 vs 新真实件」几何全等补足证据（见主仓方案 §2.3）。

#### 5.3 G0-D 根因与影响（**判定属 core 侧，本仓不擅自改**）

**归属判定（有代码证据，非推测）**：
1. `.fai.zip` 是 0.27.0 时代的**固定产物**，A/B 执行的是**同一份** zip ⇒ 与本仓 `codegen` 无关。
2. 本仓 `src/cli.ts` 只是转换入口（`.FCStd → .fai.zip`），**不参与执行导出**。
3. `fcstd-port/tools/run-sweep-worker.ts:31` 调用的是 `cliRun` from **`@faicad/faijs/node`** ⇒ 终端集合完全由 **core** 决定。

**为什么它会破坏 parity**（`tools/parity-judge.py:72 merge_parts`）：多终端按 *volume/area 相加、bbox 求并、solids 求和* 合并成一个 record。实测多出的 `Sliding_door__0_Sketch` 是 2D 面片：

| 文件 | volume | area | solids | faces |
|---|---|---|---|---|
| `Sliding_door__0_Sketch`（多出） | 1.17e-10 | **5.04e+06** | 0 | 3 |
| `Sliding_door__1_assembly`（真实件） | 7.19e+07 | 5.50e+06 | 6 | 50 |

⇒ 合并后 area 由 5.50e+06 变成 ~1.05e+07，**相对误差 ~91%**，远超 1e-5 容差 ⇒ **area 判定必然 FAIL**（bbox 因并集被真实件覆盖，不受影响）。

**处置选项**（须用户定夺，本仓不改 core）：

| 选项 | 说明 |
|---|---|
| **A（推荐）** | 在 **core** 侧修：恢复「游离 profile / 非终端中间特征不进导出面」的过滤（`selectExportableTerminals` 的 roots 过滤 `PROFILE_OPS` 语义）。需 core 授权，属跨仓 |
| B | `fcstd-port` 侧过滤掉 2D/solids==0 的终端 —— **旁路开关，违反「能力缺口正解是补能力不是加旁路」铁律，不推荐** |
| C | 绕开 parity，G2/G3 只用单测（本仓 `src/*.test.ts`）+ 单样本 STEP 不变量自证，**不跑全量 parity** |

> 在 G0-D 解决前，**G2（H 组 26 条）的语料复测只能走 C**；全量 parity 的「零回归」尺子暂不可用。

### G1 · bbox 口径假设（低成本，先做）

| 序 | 项 | 判据 |
|---|---|---|
| **G1-1** | 交叉比对 bbox 的三种 OCP 口径 | ✅ 见 §3.5：两侧调用相同（假设前提即错）；11 个 bbox-only 里 2 个被口径解释，100 个混合样本 **0 个** ⇒ **不成立** |
| **G1-2** | 结论落成可重复执行的验证 | ⚠ **偏离铁律，如实登记**：该验证依赖 OCP（Python），本仓是 TS 仓且 `occt-wasm` 的 `getBoundingBox` 不参与 parity（两侧都是 OCP）⇒ **无法落成 `src/*.test.ts`**。留存物 = `fcstd-port/tools/_g1-bbox-caliber.py`（沿用该仓 `_*.py` 探针约定，未删除），结果冻结在 `fcstd-port/out/_g1-bbox-all100.txt` |
| **G1-3** | 方向相反的新风险 | 松盒掩盖差异（23/100，`optimal` 差 >10×）⇒ **bbox 假 PASS 风险**。登记进 §7 R9，**不动判据**（属 L 组，须批准） |

### G2 · sweep-transition 26

| 序 | 项 | 判据 |
|---|---|---|
| **G2-1** | 提 core 改动：把 `sweepFns.ts` 的 transitionMode 分支改走 `sweepAdvanced`（X-1） | core 侧合入 |
| **G2-2** | 本仓解除 bake：`feature-translate.ts:1950-1954` 改回发射，`:782` 映射表三值全覆盖 | `feature-translate.test.ts:2028-2039` 的旧断言（四值全 baked）需**按新行为改写**，不是删 |
| **G2-3** | 26 个文件重转 + `rebased-sweep` 复测 | 记录「stage1 gap → ok」与「stage2 run-ok」两个数字（**后者不保证**） |
| **G2-4** | 变异测试：把映射表改坏 ⇒ 断言变红 | 承重 |

### G3 · 布尔与 wireframe

| 序 | 项 | 判据 |
|---|---|---|
| **G3-1** | X-3：core 暴露 `fuzzyValue` / `glue`；本仓转换期静态试算（路径 B 兜底） | 7 个样本从 run-fail 转 run-ok **且 volume 不漂移** |
| **G3-2** | X-7：定位 `wireframe: BRepAdaptor_Curve::No geometry` 的调用点，试 `source:"triangulation"` | Beam-coupling ×2 不再崩；若无效则维持 bake |
| **G3-3** | 变异测试 | 承重 |

### G4 · G3 拓扑身份 105（分子批，最大单项）

| 子批 | 项 | 判据 |
|---|---|---|
| **G4-a** | 「资产面接入 role 图」：用 `subShapeHashes` 给冻结资产面建指纹，演化后按 `modified` 追踪 | 取点 ISO4762 M6x40 从 `no role lineage` 转 run-ok |
| **G4-b** | 「ordinal 重映射」：把 FCStd 端 edge 序号换成演化链上的可解析坐标 | 取点 pushbutton-right-angle（edge 15 vs 3 条边）转 run-ok |
| **G4-c** | 全量重判 105 条的桶变化 | 桶下降 + **零回归**（既有 pass 不翻红） |
| 铁律 | 每一条都必须能在**转换期**判定可解析，否则 bake | — |

### G5 · fillet / chamfer 39

| 序 | 项 | 判据 |
|---|---|---|
| **G5-1** | 语料普查：FreeCAD 变半径 fillet / 非对称 chamfer 的实际占比 | ✅ **已完成（2026-10-06，fcstd-port `out/g5-1-census.json`）**：全量 3,136 产品的生成码扫描——fillet 306 处 / chamfer 166 处中，**变半径 fillet 0 处、非对称 chamfer 0 处** ⇒ 按 R5 判据（占比 0 就不立项），**X-5（`filletVariable`）/ X-6（`chamferAsymmetric`）两条 core 解封路线关闭，不立项**。附带（G5-3 范围，`out/g5-3-too-large.json`）：`E_FILLET_RADIUS_TOO_LARGE` run-fail 实测 **43**（fillet 22 + chamfer 18 + revolve 4 等依赖断链另计），维持「转换期静态判定 + bake」路线 |
| **G5-2** | 有语料 ⇒ X-5/X-6 走 core；无 ⇒ 维持 bake | 与 G5-1 结论一致 |
| **G5-3** | `E_FILLET_RADIUS_TOO_LARGE` 转**转换期静态判定 + bake**（不运行期重试） | 从 run-fail 前移为 stage1 gap，与 H 组同形态 |

### G6 · sketch 110

| 序 | 项 | 判据 |
|---|---|---|
| **G6-1** | 按错误再分桶（`E_SKETCHC_NO_CONTOUR` / `CONFLICTING` / 投影残量 / 外部几何） | ✅ **已完成（2026-10-06）**：sketch 相关 run-fail 实测 **112**（旧记 110，按错误文本含 sketch 筛选），分桶（fcstd-port `out/g6-1-sketch-buckets.json`，清单 `g6-1-sketch-stems.txt`）：`E_SKETCHC_NO_CONTOUR` **67** / `E_SKETCHC_NO_GEOMS` **19** / solver-fail **13** / `CONFLICTING` **11** / sketch 依赖断链 **2**。**前两桶（86，占 77%）同为「无可用轮廓/几何」形态**，是 G6-2 首选攻坚点 |
| **G6-2** | 逐桶取点；约束投影不完 ⇒ 按铁律判 gap（**不「带伤发射」**） | 🔄 **首桶取点完成（2026-10-06）**：`E_SKETCHC_NO_CONTOUR`（67 条）取点 HC-SR04，静态根因确凿——**circle 半径字段在投影边界两侧拼写分裂**（FCStd 模型 `radius` vs canonical 模型 `r`），`extractContours` 自闭合分支只认 `g.radius` ⇒ codegen 发射的圆被静默丢弃；转换期环判别器用 `g.r` 却放行（两判据不一致）。**已修**（主仓 `2c518d86`，双拼写兼容 + 留档 5 用例 + 变异验证）。**覆盖率实测**（`out/g6-2-contour-coverage.json`）：67 条中 **24 条**含 r 拼写圆（本修复可解决面），余 **43 条**归「求解漂移」子桶（收敛后端点漂移超 `JOIN_TOL=1e-7`，存盘几何可提环）⇒ 登记 **G6-2b** 独立议题（候选修法：链化容差与求解精度对齐 / solved 端点按约束拓扑 snap，须静态判据）。**→ G6-2b 取点后定性反转并已修（2026-10-06，主仓 `50a6b018`）**：43 条不是求解漂移——Sketch001 线段端点求解前后漂移为 **0**；真因与 circle 同族的 **arc 字段分裂**（canonical `r/a0/a1`+ccw 无端点字段 vs FCStd `radius/startAngle/endAngle` 带端点），`segEnds` 只认 FCStd 拼写 ⇒ codegen 发射的 arc 端点 undefined（NaN 链）⇒ 0 环。已修：`segEnds` 双拼写兼容 + 端点缺失时静态计算；留档 4 用例 + 变异 2 红。**NO_CONTOUR 67 条的两层修复面**：circle 24 + arc 43 = 全桶覆盖。**→ 全桶复测已完成（2026-10-06，fcstd-port `out/g6-2-bucket-result.json`，sketch 0.29.6 tgz 双修复后 rebased-sweep 67 样本定向重转）**：RUN-OK **1** / RUN-FAIL **13** / CONV-FAIL **53**——CONV-FAIL 主体是修复链把「运行期带伤发射」**前移为转换期显式 gap** 的铁律合规形态（单样本诊断：`sketch-solved-no-closed-loop`、`sweep-transition-unsupported` 等，error 字段为空是 rebased-sweep 未透传 gap 明细，已知展示缺陷非数据缺陷）；运行期 sketch 类失败从 67 降为 13（-81%）。**残余 13 条已分桶并移交（`out/g6-2-residual-buckets.json`，均非 sketch 类）**：revolve `CONSTRUCTION_FAILED` **9**（Mannequin 族，归 revolve 构面议题） / edgeRef `out of range` **3**（G3 拓扑身份族） / other **1**（SCXXXUU）——**G6 的 sketch 战场就此清零**，13 条移交对应组别。**→ G6-2c 已收口（2026-10-06）**：revolve 9 条取点定性（轮廓收口线贴旋转轴，FreeCAD/OCC 接缝可旋而 faijs 内核构面失败）⇒ 转换期静态检测 `profileTouchesRevolveAxis`（段从内部穿越轴 ⇒ 显式 gap；端点触轴合法形态不误杀）已实施并留档变异（本仓 `b6da419`）。**定向复测通过**（fcstd-port `out/g6-2c-revolve-result.json`）：9/9 RUN-FAIL → CONV-FAIL(gap)（前移生效，零运行期残留）；余 4 条为 edgeRef 族（G3），与 revolve 无关 |
| **G6-3** | 留档测试 + 变异 | 承重 |

### G7 · 数据侧

| 序 | 项 | 判据 |
|---|---|---|
| **G7-1** | I 组：185 个 `B==A` 与 34 个 neither 的根因分析（8 个帧候选修法未定，见前置文档 §3 I 组的三次否决，**别重试已否决的三条**） | ✅ **根因分类完成（2026-10-06，fcstd-port `out/g7-1-ba-buckets.json` / `g7-1-neither-buckets.json`）**，不强行修。**B==A 185**（帧 no-op，帧不是问题）：solids 1vsN **82**（布尔内建 keepHidden/合并漏判族，升引擎不修的既定项） / NvsM **55**（多实体差异族） / solids 一致纯几何失配 **48**。**neither 34**（truth 来自另一代码路径，triage 本就「report 不分类」）：solids NvsM **27**（Futaba3003/Servo 族等装配类） / 1vsN **5** / solids 一致 **2**；triage 清单的 `.fc` 扩展名是历史别名（manifest 为 `.fcstd`），已归一映射。**结论**：I 组失败主体是 solids 计数族（1vsN 87 + NvsM 82 = 169/219，77%），与帧问题（8 个候选）无关；1vsN 87 条归「布尔 keepHidden 既定不修」，NvsM 82 条待与 solids 维度合并立项 |
| **G7-2** | I-ext 残留：5 个 sketch 独立 live 终端（需单独立项，会改 profile 语义） | ✅ **已解决，登记关闭（2026-10-06）**：原始 5 样本现场重建（旧栈累积目录 10-04 批次含 `Sketch` 独立终端的 stems）+ 新栈 rebased-sweep 复测 6/6（含 10-03 批次两个 Profile Bosh）全部 RUN-OK 且**收敛为单 STEP**——泄漏已被后续三层修复叠加消解（G0-D 导出层「须含 ≥1 solid」判据 + D-1 的 codegen roots 收口 + core keepHidden），**无需单独立项**；live-shapes 层不动 profile 语义 |
| **G7-3** | gap 余量清零：`multifuse-missing-dependency` 11 / `fillet-missing-base` 7 / 其余 | ✅ **现状测量完成（2026-10-06，fcstd-port `out/g7-3-gap-census.json` / `g7-3-gap-drift.json`）**：gap 总数仍 151，但构成已显著漂移——`sweep-transition-unsupported` **93**（旧记 26，H 组 bake 判定在后续批次下扩大） / `cut-missing-dependency` **49**（未记过，实际第二大桶） / `multifuse-missing-dependency` **34**（旧 11） / `extrusion-zero-length` 15（旧 19，已降） / `shape-asset-broken` 11（旧 27，已降） / `fillet-missing-base` 10（旧 7，微升）。**清零优先级建议**：cut/multifuse/pattern 缺依赖三桶（49+34+5+5≈93，过半）是「依赖断链」一族，宜合并立项；sweep-transition 93 条归 G2（X-1 解封后自然消失） |
| **G7-4** | timeout 46 分桶（真慢 vs 卡死） | ✅ **已完成（2026-10-06，fcstd-port `out/g7-4-timeout-buckets.json`）**：timeout 实测 **47**（旧记 46），**47/47 全部贴 120s 硬上限**（durationMs ≥115s，错误文本均一 `timeout after 120000ms`），**早夭/卡死形态 0 个** ⇒ 全桶定性「真慢候选」（Sprocket 族本就在 sweep 之外）；后续若优化应走性能向（网格/采样量），不是死锁排查 |
| **G7-5** | L 组 promote / truth 口径变更 | **须用户批准后才执行** |

---

## 6. 验收判据

| # | 判据 |
|---|---|
| 1 | **零回归**：全量重转后 parity 的 pass 集合**只增不减**（与 G0 建立的基线集合 diff，不是比绝对数字） |
| 2 | **本仓门禁**：`npm run typecheck` / `npm run lint` / `npm test` 全绿，stderr 零容忍 |
| 3 | **一对一取点**：每类修复至少 1 个真实语料文件从失败态转成功态（或转为**显式 gap**），且有留档测试 |
| 4 | **变异测试**：把新实现的关键分支改坏，断言必须变红。**没做过变异的断言不算验证**（本仓已有前科：profile 混入用例的第一版 fixture 压根没触发 bug，变异后仍全绿） |
| 5 | **静态判据先行**：任何新发射的参数，必须在转换期可判定「这条一定能成功」；否则 honest bake。违反即回退 |
| 6 | **dist 同步**：`fcstd-port` 消费的是 `dist`，改 `src` 后必须 rebuild + 同步再验证（G0-3） |
| 7 | **提交**：显式 `git add <path>`（禁 `-A`）、conventional commits（英文）、过门禁（禁 `--no-verify`）、禁 `Co-Authored-By`、禁 git stash |
| 8 | **一次性验证脚本不许直接删**：结论要落成 `*.test.ts`（本项目铁律） |

---

## 7. 风险与守卫

| # | 风险 | 守卫 |
|---|---|---|
| R1 | 把「内核有了」当成「本仓能用了」（**本计划最大风险**） | §4 明确 S-1：本仓只发射 `cad.*`；每项都标 X-# 的 core 依赖；core 未动则本仓只能走路径 B（bake） |
| R2 | G0 跳过 ⇒ 后续所有「零回归」无基线 | G0 硬前置 |
| R3 | `fuzzyValue` 合并近重合 ⇒ 静默改体积（假 pass） | G3-1 判据要求「run-ok **且** volume 不漂移」 |
| R4 | ~~bbox 口径假设被当结论，据此改 truth~~ | ✅ **已消解**：G1 实测「不成立」，§3.5 已改为终态 |
| **R9** | **松盒假 PASS**：`Add_s(...,True)` 敏感度不足，23/100 样本的精确盒差异 >10× ⇒ bbox 可能掩盖真实几何差（与原假设方向相反） | 登记不立项；若要动判据走 L 组（G7-5，**须用户批准**），且判「零回归」时必须意识到 bbox 通过**不等于**几何一致 |
| **R10** | **core 0.29.5 导出终端集合变宽**（G0-D，§5.3；数字已按 2026-10-06 更正为真增量「只多 2D 草图」）：游离 `cad.sketch` 被导出为独立 STEP ⇒ `merge_parts` 的 area 相加被 2D 面片污染（实测 ~91% 误差）⇒ **全量 parity 的 area 判定系统性 FAIL** | 归 core，本仓不改。**推荐方案 A（导出层加「句柄须含 ≥1 solid」判据，终端集合与显示面均不动）已立项**：主仓 `docs/plans/2026-10-06-step-export-excludes-2d-terminals-plan.md`，**E-2/E-3/E-4(V-2) 均通过；V-3 全量 parity 未跑（须用户批准的批量任务，暂搁置）**。**同族新测量（D-2，2026-10-06 v2 更正）**：「被消费的中间特征仍作为终端导出」经静态 census + 旧栈 STEP 文件名交叉验证，确认 **25/3,136（0.8%）**（初版 866/27.6% 因判定规则污染作废：compound 组装被误判为消费、行尾注释被当成引用）；有 truth 的 20 个里 19 个 merged area 超 truth 1.37×–17.3×（双重计数签名）——立项为独立 core 议题（消费判定规则漏判；开发计划：本仓 `docs/plans/2026-10-06-d1-consumed-terminal-leak-plan.md`，含样本解剖与消费判定规则重新编号 R1–R6），见主仓方案 §8-D2。**D-1 修复已实施（2026-10-06，E-1~E-4 完成）**：根因是 op 内建 keep（pattern 族应 keepHidden、mirror/clone 应保留源）——core 侧 pattern 族 8 处改 `keepHidden`（主仓 `c0f596c4`，0.29.6）+ 本仓 codegen 把 mirror/clone-only 消费的源变量并入 assembly members（本仓 `4384624`）；规则编号 C0–C5 已全仓重编为 R1–R6（主仓 `86a068aa`）。单样本验证：pattern 泄漏样本导出面收敛为 assembly 单件、mirror/clone 样本 9/10 收敛。**mirrorJoin 族与 Jante-Arriere 残留亦已收口（同日追加）**：mirrorJoin 语义核实为「原件被 fuse 吸收」（同 pattern 族）⇒ core 侧 2 处 `keep→keepHidden`（主仓 `315d050f`）；rebased-sweep 复测 LED_0603 / Jante-Arriere 均收敛为单 STEP；cad-runtime 348 用例零回归。**在 V-3 复跑之前，任何「parity %」数字都不可信** |
| R5 | 为用新 API 造需求（无语料仍立项） | G5-1 的普查判据：占比 0 就不立项 |
| R6 | 重踩已被实测否决的 I 组修法（剥 location / 按类型跳过 / E==P 跳过） | G7-1 明确列出三条否决项，禁止重试 |
| R7 | 长 sweep 单进程 wasm 堆增长导致静默退出 | 分片 `--skip/--limit` 或子进程隔离 |
| R8 | 跨仓协作阻塞 ⇒ 本仓空等 | 每条 X-# 都有**路径 B 兜底**（转换期试算或 honest bake），保证本仓不阻塞 |

---

## 8. 作业纪律（沿用）

1. **循环**：取点 → 复现 → 定位 → 改 + 测 → 同文件复跑 → rebuild + 提交 → 下一个。一类一修。
2. **测量门**：`scripts/rebased-sweep.ts --only <list>` 免 tgz 直跑工作树代码；验收用 acorn AST 口径。
3. **长任务串行**：一次只跑一个后台任务（sweep / 全量重转），启动下一批前确认上一批子进程已死。
4. **静态判定铁律**：约束投影不完 ⇒ 判 gap 不发射；bake 落盘几何是合法出路。
5. **数字纪律**：引用计数必须来自实测产物（`state/run-sweep.json.jsonl` / `reports/batch-report.json` / `out/stage3-parity/parity.json`），**不引用旧文档里的旧数字**。
