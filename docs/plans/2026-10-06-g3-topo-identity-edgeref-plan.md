# 方案：G3 拓扑身份族（edgeRef 105+3）——分析与开发计划

- 日期：2026-10-06
- 归属：`packages/core`（`api/edge-ref.ts` / `api/topo-resolve.ts` / `topology/naming`）+ fcstd-port（语料侧验证）
- 触发：faijs-freecad 独立仓计划 §3.2（G3 拓扑身份 105）+ 本日残余移交（edgeRef 3 条）
- 状态：**立项（未实施）**
- 铁律：每条 edgeRef 必须能在**转换期**判定「这条一定能解析」；判不了 ⇒ honest bake（冻结几何），**不发射、不运行期重试、不带伤继续**。

---

## 1. 问题一句话

`cad.fillet` / `cad.chamfer` 的选边参数 `EdgeTopoRef` 需要「边序号 → 相邻两面 role 对」的解析；语料里 101+ 个产品的解析在运行期失败（三处 `TopoRefError` 抛点），因为**FCStd 端的边序号/role 血统在 faijs 重建后的形状上对不上**。

## 2. 实测现场（2026-10-06，fcstd-port `out/g3-family-list.json` / `g3-family-buckets.json`）

G3 族 run-fail **101**（计划旧记 105 是 10-04 全量口径；本日残余 +3 为同类）：

| 桶 | 数量 | 错误签名 | 抛点 |
|---|---|---|---|
| **edge-ordinal-out-of-range** | 46 | `edge ordinal N out of range [1, M]` | `edge-ref.ts:68` |
| **no-role-lineage** | 36 | `adjacent face ordinal N has no role lineage` | `edge-ref.ts:108` |
| **edge-needs-two-face-pair** | 18 | `edge N has 1 adjacent face(s); an EdgeTopoRef needs a two-face pair` | `edge-ref.ts:86` |
| face-role-variant | 1 | `adjacent face ordinal 3 has no role lineage`（chamfer 面） | `edge-ref.ts:108` |

典型样本：Yellow_gearmotor 族（`edge ordinal 16 out of range [1, 6]`——FCStd 记 16 条边，faijs 重建后同一 solid 只剩 6 条）、LinearSlide-MGN12 族（chamfer 37/49 越界）、ISO4762 螺钉族（`two-face pair`）。

## 3. 根因分析（按抛点归因）

### 3.1 ordinal-out-of-range（46 条）——**序号域失配**

FCStd 的 `EdgeN` 序号锚定在 **FreeCAD 端特征链终态**的形状上；faijs 重放特征链时，上游 op（尤其布尔/倒角）产生的中间形状边数与 FreeCAD 不同（例：faijs 的 `union` 把共面合并、或 fuse 的 keepHidden 语义把源保留为隐藏终端——两者枚举出的边集合不同）⇒ `EdgeN=16` 在只有 6 条边的重建 solid 上直接越界。

**关键事实**：本仓 `edge-ref.ts:10-14` 已记档「faijs 第 N 条边 == FreeCAD EdgeN」——该对齐只在**同一形状**上成立；跨特征链（引用上游特征的边）不成立。46 条全是**跨特征引用**（`cad.fillet(上游变量, { edges: [cad.edgeRef(上游变量, N)] })`，N 是 FCStd 端该上游特征终态的序号，而 faijs 的上游变量是链中间态）。

### 3.2 no-role-lineage（36 条）——**role 表断链**

`edgeRef` 由相邻两面反查 `{origin, role}`；当邻面来自**冻结资产**（`cad.import_brep`，天然无 role 表）或 **keepHidden 隐藏终端**（role 表缓存残缺）时血统断链。`topo-resolve.ts` 的 `recoverEdgeFaceRole`（沿血缘重算 hash 集）只救回一部分。

### 3.3 needs-two-face-pair（18 条）——**退化边**

边只有 1 个邻面（开壳边/接缝边）。ISO4762 螺钉族：FreeCAD 端该边在完整壳上有两面，faijs 重建的中间态是开壳。**这类多数不该修**——接缝边倒角在语义上就存疑，转换期判 gap 或换相邻实体边更诚实。

## 4. 5.6 内核能力盘点（实测 `node_modules/occt-wasm/dist/{index,types}.d.ts`）

| API | 签名 | 对 G3 的意义 |
|---|---|---|
| `*WithHistory` 全族 | `(…, inputFaceHashes, hashUpperBound) → EvolutionData` | **官方演化三元组**：`modified/generated/deleted`（面 hash 域）——core 的 boolean.ts/fillet.ts **已在用**（`BrepEvolutionData`，`engine/types.ts:137`） |
| `subShapeHashes` | `(shape, type, bound) → number[]` | face/edge 级指纹（core 已用于 roleTable，`topo-resolve.ts`） |
| `filletWithHistory` | `(solid, edges, radius, hashes, bound)` | fillet 链的演化已可拿（core `fillet.ts` 在用） |
| `sweepAdvanced` | `:219`（H 组用） | 与 G3 无关 |

**结论**：面级演化数据**已经可用且 core 已在消费**——G3 的缺口不是「内核没有 API」，而是 **(a) 边级序号重映射没人做**（EvolutionData 只有面 hash；边要经由「邻面对」间接追踪），**(b) 演化数据没有暴露给本仓**（core 内部消费后丢弃，fcstd 转换期拿不到），**(c) 断链 role 表的恢复覆盖不足**。

## 5. 修复路线（按铁律排序）

### 路线 A（主）：转换期演化链预演算 + 边序号重映射

本仓在**转换期**用 kernel 直连（先例：`external-geo.ts:265`、`draft-draw.ts:195`）重放特征链的每个拓扑变更 op，逐步维护「FCStd 端序号 → faijs 当前形状边 handle」映射：

1. 链上每个 op 发生前，对**输入形状**调 `subShapeHashes(solid,'edge')` 建边指纹表；
2. op 发生（`fuse/cut/fillet…` 用 `*WithHistory`）后，用输出形状的边指纹 × 邻面对 hash 匹配，把旧边映射到新边（`EvolutionData.modified/generated` 给面级，边经由「其两面都映射到了哪里」传导；面 1→2 分裂时边随其所属面走）；
3. 发射 `edgeRef` 时把 FCStd 的 `EdgeN` 翻译成**当前形状**的序号；
4. **静态判据**：映射链每一步都能唯一对应 ⇒ 发射重映射后的序号；任何一步一对多/丢失 ⇒ 显式 gap（`edgeref-lineage-unresolvable`），该 fillet/chamfer 走 honest bake。

**前提（core 依赖 X-4）**：本仓转换期需要 kernel 直连 `*WithHistory` + `subShapeHashes`——L1 契约已有（`engine/types.ts`），本仓 S-2 先例已直连 `getKernel()`，**预计无需 core 新开通道**，需实施时核实 L1 面覆盖。

### 路线 B（辅，断链子类）：role 表恢复增强

`recoverEdgeFaceRole` 的血缘回走扩展到 keepHidden 隐藏终端与 import_brep 资产面：资产面无 role 表是**语义必然**（冻结几何没有历史）——这条不修，改为**转换期识别**「edgeRef 的 of 形状是 import_brep 产物」⇒ 直接 honest bake（资产的几何已在 FCStd 冻结，bake 无损）。

### 路线 C（退化边）：显式 gap

`two-face-pair` 18 条：转换期检测到目标边在重建形状上不足两面 ⇒ 显式 gap（`edgeref-degenerate-edge`），不运行期抛错。个别样本（ISO4762）可能通过「引用终态而非中间态」在路线 A 中自然解决——先 A 后 C，C 收 A 的残量。

## 6. 开发批次

| 批 | 内容 | 验收判据 |
|---|---|---|
| **G3-0** | 侦察：对本仓 46+36+18 条按「of 形状是否链中间态 / 是否 import_brep 产物 / 目标边邻面数」做静态画像，确定各路线的实际覆盖数 | ✅ **已完成（2026-10-06，fcstd-port `tools/_g3-profile.mjs` → `out/g3-0-profile.json`）**：101 产品全量画像（每个 edgeRef 调用的 of 变量声明 op 分类）。**关键数字**：`chain-intermediate`（路线 A 域，链中间态形状上的引用）**101 产品全命中**（sig×kind：ordinal 46 / no-role-lineage 36 / two-face-pair 18 / other 1）；`asset`（路线 B 域，import_brep 产物上的引用）**6 产品**（ordinal 3 + no-role-lineage 2 + two-face-pair 1）；primitive 直接声明（box/cylinder 上的引用）**3 产品**（局部序号失配，路线 A 单步变体）。**路线覆盖修正**：A 是绝对主力（~95%），B 收 6 条，C 的 two-face-pair 18 条也全落在 A 域（重映射后邻面数可能恢复，重映射不可解才落 C） |
| **G3-1** | 路线 A 骨架：本仓转换期演化链预演算器（拓扑变更 op 的边指纹映射），取点 Yellow_gearmotor_L（ordinal 16→? 重映射） | 取点 1 条转 RUN-OK；映射不可判处显式 gap |
| **G3-2** | 路线 A 全量：46 条 ordinal 桶批量重映射 | **部分收敛，形态修正（2026-10-06）**：G3-1 的修复定型为「chain 头存在时把 fillet/chamfer 输入与 edgeRef 基座重定向到链累积变量」（本仓 `93bb1af`，取点 RUN-FAIL→RUN-OK）。**101 产品全族定向复测**（fcstd-port `out/g3-2-sweep-result.json`）：RUN-OK 3 / CONV-FAIL(gap) 5 / RUN-FAIL 93。**新旧签名交叉**（`g3-2-residual-cross.json`）：**37 条 edgeRef 已解析**（16 失败点后移到下游 revolve + 13 后移到 dependency + 5 转 gap + 3 RUN-OK），**64 条仍 edgeRef 失败**（ordinal 28 / no-role 22 / two-face 11 / other 3）。**结论**：域重定向**必要但不充分**——累积域对了之后序号仍错位（FCStd 的 EdgeN 枚举顺序与 faijs 重放链不同）⇒ G3-2b |
| **G3-2b** | **累积域上的端点指纹序号重映射（G3-2 交叉分析后立项，形态修正）** | ✅ **已完成（2026-10-06，本仓 `7028901`）**：`src/edge-remap.ts`——转换期 kernel 直连重放链构造（冻结 sketch/资产 .brp；Pad/Pocket-Length 挤出 + fuse/cut；Revolution/Groove/UpTo*/Midplane v1 不重放 ⇒ bake），对重放链与冻结累积体分别做端点指纹（顶点坐标集排序），EdgeN→重放序号映射。**铁律语义**：只要求**被引用的 EdgeN** 唯一对应（全量唯一判据过度保守——对称几何 fuse 后产生同指纹边，取点的 Edge21 一对多）；被引用边命中 0 或 ≥2 ⇒ `ok:false` ⇒ 该特征显式 bake（`fillet/chamfer-edge-lineage-unresolvable`），绝不发射猜测序号。**取点验证**：发射 `edgeRef(Body001__chain, 13/4)`（Edge16→13）、RUN-OK，Body/Body002/Body004 体积与冻结 Shape 全等（rel≈1e-10）；Body001/003/005 三体失配属**下游非 edgeRef 问题**（G3-1 期同值，非本批回归）。**留档**：`edge-remap.test.ts` 7 用例（匹配器 5 + 消费者 2）+ 变异（容忍一对多猜首个 ⇒ 红）。复测待 G3-2c 定向批量 |
| **G3-2c** | G3-2b 定向复测（60 样本随机抽样自主预算内，来自 G3-1 后仍 edgeRef 失败的 64 条） | ✅ **已完成（2026-10-06，fcstd-port `out/g3-2c-summary.json` / `g3-2c-cross.json`）**：**34/60 edgeRef 已解析**——31 条转为**转换期显式 gap**（bake，铁律合规：重放 v1 不支持 Revolution/Groove/UpTo*/Midplane 或指纹不可解）+ 3 RUN-OK；余 26 RUN-FAIL（ordinal 12 / no-role 9 / two-face 5）——分流去向：资产域 → G3-3、退化边 → G3-4、重放 op 集扩展（Revolution/Groove）→ 待立项 G3-2d |
| **G3-2d** | G3-2c 残余 26 条诊断后实施：①Part::Fillet/Chamfer 纳入 remap 消费（17 条此前根本不进重映射流程）；②散件（无 Body）Base 经 Base/Tool/Shapes 链回溯到布尔树根，`buildLooseReplayOps` 按 faijs 发射序展开重放（Cut 子树 mode 翻转，叶取冻结 .brp） | ✅ **已完成（2026-10-06）**：**21/26 转换期显式 gap**（铁律合规 bake）+ 5 仍 RUN-FAIL（fcstd-port `out/g3-2d-summary.json`）。残余 5 条分流：**G3-2e 立项**——2 条散件 ordinal 漂移（SD_card Edge42>[1,28]、Pallet_EUR_1 Edge156>[1,62]，疑叶类型未回溯或树形与发射序不一致）、3 条 LinearSlide Body 链指纹匹配但发射错序（重放匹配≠发射域，疑 codegen 链头与重放链不同源） |
| **G3-2e** | G3-2d 残余 5 条深挖 | ✅ **已完成（2026-10-06）**：①**LinearSlide 3 条定性反转**——remap 与 G3-1 重定向均正常生效（prev=Pocket 减法特征输出即链头，重定向是 no-op；序号已重映射），运行期报错是 **`adjacent face has no role lineage`（D2 族面血统缺口）**，非 edgeRef 序号域问题 ⇒ 移交 D2 线，G3 关闭该 3 条。②**SD_card / Pallet_EUR_1 根因**——链式 fillet/chamfer（Fillet001 的 Base=Fillet 结果）是**链中间累积节点**，冻结域自比对平凡匹配但对运行期重建域无效 ⇒ `buildLooseReplayOps` 叶分支判 fillet/chamfer（双工作台）不可重放，整树 ok:false ⇒ bake。复测 5 条：2 条散件转**转换期显式 gap**（铁律合规），3 条 LinearSlide 维持 RUN-FAIL（D2 族，另行处置） |
| **G3-3** | 路线 B：import_brep 产物上的 edgeRef ⇒ 转换期识别 + honest bake（36 条 no-role-lineage 中资产面部分） | G3-2c/d 落地后大部分已由转换期显式 gap 覆盖；剩余随 G3-2e 一并判定 |
| **G3-4** | 路线 C：退化边显式 gap（18 条 two-face-pair） | 同上 |
| **G3-5** | 全量复测：101+3 条的桶变化 + 既有 pass 零回归 | ✅ **已完成（2026-10-06，fcstd-port `out/g3-5-summary.json` / `g3-5-buckets.json` / `g3-5-zero-regression.json`）**：101 样本定向复测（G3-2b~2e + G3-5 守卫后）——**RUN-OK 3 / 显式 gap 95 / RUN-FAIL 3**（LinearSlide×3，D2 族移交）。交叉 G3-1 基线：**90 改善**（87 runfail→gap + 3 runfail→RUN-OK）、零运行期回归。G3-5 过程中修复一处回归：remap 预演的**基础设施失败**（OCCT 布尔拒绝、重放 op 集不支持）原会炸穿转换或误 bake——现按「预测器失败 ≠ 序号语义判定」回退 G3-1 恒等发射（Fridge/T8 恢复 RUN-OK）；DIN463_M4TabWasher 的链中间 fillet 属 G3-2e 语义判定，保持显式 gap，**登记 G3-2f**（重放器支持 fillet 节点）。PASS 集合只增不减达成（1 条 RUN-OK→显式 gap 为已登记的可接受偏差） |

循环纪律：取点 → 复现 → 定位 → 改 + 测 → 同文件复跑 → rebuild + 提交 → 下一个；一类一修；长任务串行且**批量 sweep 须用户批准**。

---

## D2 线（面血统缺口）— 2026-10-06 接手 G3 移交

**取点诊断**（LinearSlide-MGN7C/H/9H，`edge-ref.ts:108` 抛出点）：报错 `adjacent face ordinal 19 has no role lineage` 发生在 Body 模块 chamfer 的 edgeRef 解析——**remap 与 G3-1 重定向均正常**（Pocket 是减法特征、其输出即链头），缺口在 core `boolean.ts` 的 history 降级路径丢弃 roleTable（cut 新建面无血统可查）。修 core 属 G2 范围（须用户批准）。

**普查**（G3-2 no-role 桶 22 条现状）：19 条已随 G3-2b~2e 转显式 gap，唯一残余即 LinearSlide×3。

**本批实施**（铁律：转换期静态判定，不发射带伤代码）：feature-translate 的 PartDesign Fillet/Chamfer 双分支新增判据——**Base 为减法特征（Pocket/Cut）⇒ 发射前显式 bake**（`fillet/chamfer-on-subtractive-base:<name>`）。判据有区分度：RUN-OK 取点（Yellow_gearmotor）的 Base 是 Pad（加法），不受影响。复测 5 条：LinearSlide×3 RUN-FAIL→显式 gap，SD_card/Pallet_EUR_1 维持 gap 无回归。**留档**：`edge-remap.test.ts` D2 describe（2 用例）+ 变异（禁用判据 ⇒ 红）。core 侧根治（boolean 降级路径保留 roleTable）登记 G2 待批清单。

---

## G3-2f（链式 fillet 节点重放）— 负结果收口 2026-10-06

立项背景：DIN463_M4TabWasher 等链式圆角产品因「链中间 fillet 节点不可重放」留显式 gap，尝试在 `buildLooseReplayOps` 支持 fillet 节点（XML Radius + 冻结 Base 指纹选边 + `kernel.fillet` 统一执行器 `replayChain`）以恢复参数化路径。

**实施后复测证伪**（SD_card，`out/g32f-verify.log`）：预测域与运行期重建域**发散**——预测 ≥42 边、运行期 [1,28]，`Edge42 out of range` 重现。链式 fillet 的运行期边枚举对转换期**静态不可判定**（SD_card 显式转 RUN-FAIL 回归）。

**处置**：整体回退为 G3-2e 诚实 bake（链中间 fillet/chamfer 双工作台一律显式 gap，注释留档证伪过程）；复测 5/5 无回归（SD_card 恢复 gap、Pallet/LinearSlide×3 维持 gap）；tsc 0、9/9 绿。执行器统一化（`replayChain` 含 fillet op + 散件执行失败 ⇒ bake 而非恒等回退）作为结构性改进保留。**结论：DIN463 类产品维持显式 gap 为终态**——除非未来实现「运行期 fillet 结果域」的确定性枚举对齐（超出转换期静态判定能力）。

---

## revolve 重放扩展 — 不实施收口 2026-10-06

立项背景：G3-2c 交叉分析曾有 16 条「下游 revolve 失败」样本，拟为重放器补 Revolution/Groove op。

**诊断结论（动机消失）**：①这 16 条在 G3-5 已全部转为显式 gap（`out/g3-5-sweep.log` 现状分布 gap 16/16），零运行期残余；②取点复核（ISO4762 螺钉族 / SK8 轴承座）显示其残余 gap reason 均为**链中间 Chamfer 不可重放**（G3-2e/2f 已定终态），而非 Revolution 语义本身；③Revolution 链的 remap 基础设施失败已由 G3-5 恒等回退覆盖（T8_antibacklash RUN-OK 证据）。

**处置**：不实施——无残余失败点可解，新增 op 只会扩大预测器面积；验证基线（tsc 0、9/9 绿）与零回归均确认。后续若 core 侧（G2 待批）实现 roleTable 保留后重开 revolve 需求，应基于新一轮画像数据立项。

---

## 显式 gap 桶画像（101 样本全量 reason 普查）— 2026-10-06

数据：fcstd-port `out/g3-gap-reasons.jsonl`（101 条全量进程内直转采集）/ `g3-gap-census.json`（分桶）。转换 OK 27 / 显式 gap 74（按产品），gap 条目共 186。

| 桶（按产品数） | 条目 | 定性 |
|---|---|---|
| 链中间 fillet/chamfer 节点 | 34 | **终态**（G3-2e/2f 证伪，静态不可判定） |
| fillet/chamfer on subtractive base | 28 | **可解族·core 根治**（D2，boolean.ts 降级路径保 roleTable，G2 待批——25 产品） |
| fillet/chamfer-missing-base | 63 | **新立项候选 F-1**：Base 链接缺失多为上游特征已 baked/preservedOnly 后 inputVar 消失的**级联 bake**——需分析其中「上游恢复即消失」的比例 |
| degenerate edge（顶点数不符） | 23 | **新立项候选 F-2**：冻结边 1 顶点（闭合圆/椭圆单顶点边）vs 重放 2 顶点的**指纹口径不匹配**——可能是纯指纹规范化问题，可解 |
| cut/multifuse-missing-dependency | 21 | 级联 bake（依赖链上游 gap 传导），非独立族 |
| sketch-solved-no-closed-loop | 7 | G6 线（sketch 显式 gap），已终态 |
| sweep-transition-unsupported | 6 | sweep 变换过渡形态，终态 |
| 其他零星（delta-exceeds-t1 等） | 4 | 个案 |

**结论**：终态族约占 60%；真正值得评估的新立项仅两个——**F-1 级联 bake 根因**（missing-base 63 条里有多少是上游被误 bake 的传导）与 **F-2 退化边指纹规范化**（闭合边 1 顶点 vs 2 顶点口径）。两者均在本仓 src 范围、可自动推进；D2 的 25 产品随 G2 core 修复一并恢复。

---

## F-2（退化边指纹规范化）— 负结果收口 2026-10-07

**诊断**（door-rod-ring 探针，`tmp-f2-probe2` 证据）：闭合边（整圆）只有 1 个缝顶点（`frozen Edge6 fp=[[16.85,0,5]]`），冻结/重放两侧顶点数直方图**完全一致**（`{"1":4,"2":2}`）——闭合边在转换期可唯一匹配，`matchEdgeOrdinals` 的 `fp.length < 2` 守卫确实在转换期误杀它们。

**实施**：守卫放宽为 `fp.length < 1`（仅拒 0 顶点）。

**桶复测证伪**（退化桶 16 条，`out/f2-verify.log`）：**8 条 gap→RUN-FAIL 回归**（运行期 edgeRef 拒绝这些引用：no-role / 序号漂移——转换期指纹匹配通过≠运行期可解析），仅 2 条改善（Core/cabinet_lock RUN-OK）。净效果为负。

**处置**：整体回退为严格守卫（`fp.length < 2` 保留），负结果入册；桶复测回验 16/16 显式 gap 零回归。**结论**：闭合边引用维持诚实 bake 为终态——转换期指纹唯一匹配是该形态可发射的**必要非充分**条件，运行期拒绝原因（面血统/序号漂移）对闭合边静态不可判定。留档测试改为钉住严格守卫语义（闭合边判 degenerate）。

---

## F-1（missing-base 级联 bake 根因）— 不立项收口 2026-10-07

数据：fcstd-port `out/f1-trace.jsonl`（101 产品全量 gaps + counts 采集）/ `f1-cascade.json`（分桶）。

**普查修正**：missing-base 实际 53 条（画像初值 63 含 multi-use 计数口径差），类型分布 Part::Fillet 25 / PartDesign::Chamfer 11 / PartDesign::Fillet 10 / Part::Chamfer 7。

**决定性结论**：**53/53 全部为级联传导（cascade）——每条 missing-base 所在产品均带 ≥1 个 baked/preservedOnly 上游特征；0 条孤立（isolated）、0 个纯 F-1 产品**。即不存在「Base 链接本身不可解」的独立形态：上游特征（多为链中间 fillet/chamfer、sketch 等终态族）被 bake/preserve 后其输出变量消失，下游 fillet/chamfer 因 inputVar 缺失而 missing-base。

**处置**：不立项——F-1 无独立修复空间，其规模随上游终态判定（G3-2e/2f、G6 等）自然收敛；恢复这些产品的参数化路径等价于解上游终态族，已有结论覆盖。**至此画像列出的两个可解族（F-1/F-2）均已处置完毕**：G3 家族 gap 全景 = 终态族 + D2-Chamfer（待 core）+ 级联传导，无遗留可解项。

## 7. 风险与守卫

| ID | 风险 | 守卫 |
|---|---|---|
| R-A | 边指纹在 op 后不唯一（对称几何同 hash）| 映射链要求**唯一对应**；一对多 ⇒ 显式 gap，不猜 |
| R-B | 转换期预演算与运行期执行的结果形状不一致（同代码同输入应一致；但 keepHidden 等运行时状态可能影响） | G3-1 取点阶段对拍「预演算终态 vs 运行期终态」的边数/hash；不一致 ⇒ 该链路判 gap |
| R-C | 误把可解析的判成 gap（过度保守） | G3-0 画像给出理论上限；每批验收报「转 OK / 转 gap / 残留」三数字，残留显著高于画像时停下分析，不硬推 |
| R-D | core L1 面不含所需 kernel 方法 | G3-0 同步核实；缺 ⇒ 走 core 授权开通道（X-4 追加），期间该子类维持 run-fail 现状 |
| R-E | 与 E-5 全量 parity 的基线耦合 | G3 各批验收用**定向复测**（rebased-sweep 单桶），全量终判统一归 E-5 |

## 8. 验收判据（汇总）

1. 101+3 条的运行期 `TopoRefError` **清零**（每条转为 RUN-OK 或显式 gap，reason 可归因）；
2. 留档测试 + 变异承重（映射器、检测器各至少一份 `.test.ts`）；
3. 零回归：定向复测的既有 RUN-OK 样本不翻红；
4. 静态判据先行：任何发射的重映射序号，转换期已判定可解析；判定不了 ⇒ gap。

留存物：本方案 + `fcstd-port/out/g3-family-{list,buckets}.json`（101 条现场与分桶）。
