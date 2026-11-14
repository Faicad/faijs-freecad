# P2-R2 — no-solid 冻结形状落地（face / shell / wire 层）

- 日期：2026-11-14
- 状态：已落地并验收（commit 9befb56 + fcstd-port 61025fe；Tier A face 层 + Tier D gap 细化、8 fixtures/单测全绿、People symbols 13/13 parity pass、flips4 44/0/6 与 P0-4 23/9 逐 slug 零回归）
- 前置：P2-F1 prism 层（`2026-11-13-p2f1-part-feature-brep-analytic.md`）、P2-R1 revolute 层（6ae3224）已落地；faijs v0.46.3 形状 API 扩展（E1 多链 wire / E2 `wireFromEdges` / E2b `faceFromWire` / E3 sew 语义澄清）已发版并刷新 fcstd-port overlay
- 归属：faijs-freecad（转换层 `src/rebuild/brep-analytic.ts` + `src/feature-translate.ts` + `src/codegen.ts`），涉及 fcstd-port（parity 验收）

## 0. 用户原话（需求来源）

> 「很好，现在回到最初的freecad fcstd的任务上。告诉我这个任务的进度和下一步的任务。」

> 「好的，先写一份开发方案，写明目前的进度、下一步的详细开发计划、之前踩过的坑等。」

## 1. 目标与 KPI

本阶段的唯一验收指标是 **parity pass 计数提升且零回归**：no-solid 桶（370 个 Part::Feature 冻结形状、24 个语料文件）中所有可解析重建的形状以 L2 `rebuilt` 发射并通过 parity 判定；不可重建的细化为机器可读的显式 gap reason。账本照 D4 裁决标注 `parametricLevel: 'rebuilt'`，不计入 L1 覆盖率。

## 2. 当前进度（截至 2026-11-14）

| 阶段 | 内容 | 状态 |
|---|---|---|
| P0 | 语料普查、purity 基线（`fcstd-port/out/purity-baseline.json`） | 已落地 |
| P1 | 强制参数化、零 BREP 纯度门禁、E6b 支撑链根镜像 | 已落地 |
| P2-F1 | Part::Feature prism 层（brep-analytic 底座、compound 多实体） | 已落地 |
| P2-R1 | revolute 层（轴垂直定理、截面半轮廓重建、混合 compound 发射） | 已落地（6ae3224） |
| P2-R2 侦察 | no-solid 370 桶细分 census + People symbols 边探针 | 已完成（本文档 §3） |
| P2-R2 实施 | Tier A face 层（`analyzeNoSolidShape`/`tryFaceTier` + 发射）、Tier D gap 细化、8 个 fixtures + 单测、`p2r2-people-tier-check` 验收 | 已落地（待 parity 复测） |
| faijs 能力补齐 | v0.46.3 发版，fcstd-port overlay 已刷新并抽查 | 已完成 |

当前 parity 基线：flips4 = 44 pass / 0 fail / 6 not-shipped；P0-4 抽样 = 23 pass / 9 fail（基线既有）。两份 parity.json 已作为逐字节零回归比对锚点（SHA 已记录）。

census 总盘（P2-R1 dump，804 个 Part::Feature 形状）：no-solid 370、not-a-prism 248、prism 83、revolute 21、compound 15（prism/revolute 层已覆盖其可覆盖部分）。no-solid 之后的下一大桶是 not-a-prism 248，不在本方案范围（下轮 P2-R3）。

## 3. P2-R2 侦察结论（370 桶文件级明细）

数据源：`scripts/p2r2-nosolid-census.ts` 产出（TSV 明细 370 行），文件级汇总如下：

| 子桶 | 形状数 | 文件 | 曲面/边构成 | 可落地性 |
|---|---|---|---|---|
| face:plane | 11 | People symbols 11 文件（Group01-03、Man01-03/06/07、Woman01/03/04） | 单平面面，边**纯 line**（探针实测：87/96/77/83 条） | **Tier A，零扩展** |
| compound[f1]:plane | 2 | Man04、Woman02（People symbols） | 单面 compound，1 面 2-3 wire（外环+孔），边纯 line（80/93 条） | **Tier A，零扩展** |
| shell:cylinder+plane | 2-3 | Switching power supply（5 形状中 shell[5]:cylinder+plane 部分） | 5 面解析壳（圆柱+平面） | Tier B，sew 链重建 |
| shell[1]:bspline | 1-2 | Switching power supply | 单面 bspline 壳 | Tier D，显式 gap |
| shell:N:plane ×18 | 18 | Guss&Roch\Foot all stl import（STL 导入件） | 540-596 个平面三角面的壳 | Tier D（开放问题 O1） |
| face:bspline | 6 | Recycling Codes\PLA.FCStd | 非平面 bspline 面 | Tier D，显式 gap |
| wire:bspline | 2 | soporte webcam（wire[191]）、Batman shelf（wire[18]） | bspline 开链 | Tier C，显式 gap |
| compound:bspline+revolution | 328 | Arduino UNO ×3（236）、AmboVent（76）、vertical Pump（13）、PLA（1）、Man04/Woman02 之外的 compound | bspline+revolution 曲面复合体——**STL/网格导入转换产物，无解析参数** | Tier D，显式 gap |

**口径修正**：侦察早期「face / compound-of-faces 共 345 个零扩展可落地」的判断不成立——345 中的 328 是 bspline tessellation 导入 compound，不是平面面复合体。文件级 census（TSV）是本方案的分层依据；零扩展可落地的只有 People symbols 13 文件（11 单面 + 2 单面含孔 compound）。

People symbols 边探针结论（`scripts/p2r2-nosolid-edgeprobe.ts`，2026-11-14 实测）：6 个代表形状全部 `top=face/compound`、`faces=1`、边 100% line——无弧、无 bspline，曲线身份零损失，`cad.sketchOnPlane` 的 line 段蓝图可完整表达。

## 4. 分层设计（全部静态判定：转换期内核走查 → 分桶 → 逐桶发射或显式 gap）

### 4.1 Tier A：planar face 层（13 文件，首个落地批次，零 faijs 扩展）

判据（每条在转换期判定，判不了 ⇒ 显式 gap，与 prism/revolute 层同一纪律）：

1. `analyzePartFeatureBrp` 的 `solids.length === 0` 分支不再立即 `gap:no-solid`，改走 face 走查：顶层 face，或 compound 的全部成员为 face。
2. 全部面 `surfaceType === 'plane'`。
3. 全部边 `curveType === 'line'`（曲线边拒绝该层、绝不细分——prism 层「bspline 边保持身份拒绝」同一规则）。
4. 每面 wires 全部闭合（`cap-open-contour` 同类判据）。
5. **构造性验证**（防误分类出厂）：转换期在内核用同一蓝图重建 face（makeFace + addHolesInFace），面积与质心匹配 1e-6 相对容差；验证不过 ⇒ gap。

发射（`feature-translate.ts` Part::Feature 分支扩展，对照 prism 发射的 Placement 契约）：

- `cad.sketchOnPlane`：contours = 外环 + 孔环的 line 段（弧度声明走 `declareContourRadianDimensions`），plane 帧 origin/normal/xAxis 取 .brp 自身帧（`truth = Placement ∘ brep_local`，M8.3/H13 只施加一次 Document Placement）；默认 `as:'face'`，faijs `organiseBlueprints` 自动组织嵌套（外环+孔 → addHolesInFace 单面含孔；Man04/Woman02 的单面 compound 同一调用覆盖）。
- reason `brep-rebuilt:face`，账本 `parametricLevel: 'rebuilt'`。
- **顺序**：face 判定必须在 shape-asset（冻结路径）之前（P2-E6 教训：冻结路径不得抢占已验证的参数化路径）。

验收：13 文件逐个转换断言 + 定向 parity 复测全 pass + flips4/P0-4 逐字节零回归。

### 4.2 Tier B：解析 shell 层（Switching power supply，cylinder+plane 壳）

发射链：每面按曲面类型解析重建（平面面 → Tier A 同款 sketchOnPlane；圆柱面 → 解析段 + `faceFromWire`/`faceOnSurface`）→ `cad.sew` 缝合成壳（E3 澄清：壳构造走 sew，`cad.shell` 是抽壳不得误用）。构造性验证：转换期内核 sew 复现，面积匹配。量小（1 文件），排在 Tier A 验收之后。

### 4.3 Tier C：bspline wire（2 文件）

faijs 脚本面无 bspline 段模型，`interpolatePoints` 近似违反「绝不近似」纪律 ⇒ 显式 KNOWN-GAP，reason `no-solid:bspline-wire`。待 faijs bspline 段模型立项后重判。

### 4.4 Tier D：tessellation 导入件（328 compound + 18 三角壳 + 6 bspline face + bspline 壳）

STL/网格导入经 FreeCAD 转成 bspline 曲面复合体，**不存在解析参数**，L2 解析重建在定义上不可能。全部细化为显式 KNOWN-GAP，reason `no-solid:tessellation-import`（替代笼统的 `no-solid`，供后续统计与重判）。Foot 的 18 个平面三角壳理论上可 sew 重建但体积巨大（~550 三角面/壳），见开放问题 O1。

### 4.5 实施顺序

1. Tier A：brep-analytic face 走查 + 构造性验证 + codegen 发射 + 账本标注 + 正反例单测（主体工作量）。
2. Tier A parity 验收（13 文件定向复测 + flips4/P0-4 零回归锚点比对）。
3. Tier D gap reason 细化（把 `no-solid` 拆成机器可读子 reason，量小）。
4. Tier B 解析 shell（视 Tier A 结果决定本轮或下轮）。
5. 每步发 faijs-freecad patch → fcstd-port 引擎刷新（file: pin 同步 + overlay 抽查）→ parity 回归。
6. 侦察脚本 `scripts/p2r2-nosolid-census.ts` / `p2r2-nosolid-edgeprobe.ts` 随实施提交入库。

## 5. 之前踩过的坑（历史教训，全部仍生效）

1. **运行期尝试 = 方向错误（2026-10-04 复盘）**：零环 bake 门禁、约束拓扑判别器、closureUnobservable 等运行期补丁全部定性错误并拆除。本方案所有判据转换期完成，构造性验证防误分类。
2. **L3 冻结加载非法**：`cad.import_brep` 指向预打包 .brp 一律被纯度门禁拒绝；「判不了就加载 BREP」不是出路，判不了 ⇒ 显式 gap。
3. **带伤继续 = 病征**：约束投影 unmapped、数据有损必须立即 gap；run-fail 桶是静态判定不完整的信号，不是常态。
4. **overlay 降级事故（2026-11-13）**：`npm install` 按 lock 把 @faicad/faijs 静默降级到 registry 旧版，flips4 44→12 pass 而 main.fai.js 逐字节相同——纯运行时差异极难排查。引擎刷新后必须抽查 overlay 版本与关键特性。
5. **P2-E6 顺序坑**：冻结路径（shape-asset）必须在已验证参数化路径之前判定，否则已验证 rebuild 沦为必然 brep-dependency gap。
6. **E4 抢占坑（2026-09-26）**：零字节 shape 缓存证据不得抢占可翻译类型（RND_455 教训）。
7. **state/ 空跑覆盖事故**：写入 state 的工具必须先验证非空/合法再落盘。
8. **sweep 长任务超时误标**：长任务后台+轮询或分片；误标后用 `--only failed` 重判恢复。
9. **faijs 侧本轮钉死的新坑**（v0.46.3 实施过程）：
   - `cad.shell` 是抽壳（产薄壁实体）不是壳构造——壳构造唯一正门是 `cad.sew`；Tier B 发射链必须走 sew。
   - `sketchOnPlane as:'wire'` 多链曾静默只回第一条（E1 已改为逐链 compound）；faijs-freecad 侧消费是单链契约，不受影响，但新发射代码不得依赖旧丢弃语义。
   - occt 非平面 wire 在 makeFace 内核即 `CONSTRUCTION_FAILED`（探针钉死）；`E_FACE_FROM_WIRE_NOT_PLANAR` 只覆盖方言路径——两条路都 fail-fast，Tier A 的「全平面」判据必须先行。
   - faijs 第一方 op 注册三件套 = api-namespace + symbol-table + inventory；`arg-spec.ts` 是第三方库投影规格，不是注册表。
   - faijs 新增 op 后必须重跑 `gen-api-dts.ts`（`mesh/api.d.ts` 是生成文件），否则 api-dts-sync 测试红。
10. **census 口径坑（本方案修正）**：桶级统计会掩盖构成（「face-compound 328」实为 bspline tessellation 导入件）；分层决策必须落到文件级明细 + 边/曲面探针实测。

## 6. 开放问题（需用户裁决）

- **O1**：Foot all stl import 的 18 个平面三角壳（shell[540..596]:plane）是否做 sew 重建？三角壳 sew 可行但产物为 faceted BREP 且巨大（~10k 面/文件），收益仅 1 文件 parity。默认**不做**，归入 Tier D 显式 gap。
- **O2**：Tier B（解析壳）本轮做还是推迟到 P2-R3？默认 Tier A 验收后视结果定。
- **O3**：bspline 面/wire（PLA 6 面 + 2 wire）依赖 faijs bspline 段模型（另行立项）；本方案先显式 gap，不阻塞。

## 7. 验收清单（2026-11-14 全部达成）

- [x] Tier A：People symbols 13 文件 parity 全 pass（定向复测，`fcstd-port out/parity-p2r2-people` 13/13，含 `--include-2d`）
- [x] flips4 parity 零回归（44/0/6 锚点，`out/parity-p2r2-flips4-rt` 逐 slug verdict 与基线零差异）
- [x] P0-4 parity 零回归（23/9 锚点，`out/parity-p2r2-p0-4-rt` 逐 slug verdict 与基线零差异）
- [x] 账本 `parametricLevel: 'rebuilt'` 标注正确（`cad.sketchOnPlane` 不在 SOLID_OPS，sketchOnPlane 自动标注 'rebuilt'，不计入 L1）
- [x] 静态判定单测：正例（face-only/face-square-hole/compound-face-hole/face-compound）+ 反例（face-arc-edge / face-cylindrical / shell-triangles / shell-analytic / wire-bspline → 各自 gap reason），全量 vitest 478 pass / 0 fail
- [x] Tier D gap reason 细化后 no-solid 笼统 reason 消失（reason 全部机器可读子类；泛化 `no-solid` 不再产生）

验收过程新增的 parity 工具修正（fcstd-port 61025fe）：`p1-parity-sample --include-2d`（2D 终端 STEP 导出）；`freecad-parity.py` 2D 不变量修复（compound 无 `CenterOfMass` → 面积加权面质心回退；无 solid ⇒ volume 精确 0——两侧同分支对称，锚点 verdict 不受影响）。
