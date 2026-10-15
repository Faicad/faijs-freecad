# 计划：FCStd 移植下一阶段（2026-10-13 起）

> 上游依赖审计见同目录 `2026-10-13-faijs-breaking-changes-029-to-0332.md`（下称《审计》）。
> 本计划是全新一批次（N 系列），不修改 `2026-10-08-full0309-convergence-plan.md` 的历史记录；
> 其 R-1..R-8 结论仍有效，但 §10.5「螺栓族 411 解封」的口径已被当日实证推翻（见 §0.2）。

## 0. 当前真值基线

### 0.1 全量状态（R-6 权威复扫，2026-10-11，`out/r6-authoritative.json`）

| 桶 | BASELINE（10-08，修复前参照） | CURRENT（10-11 实测） |
|---|---|---|
| RUN-OK | 2299 | **2266** |
| CONV-FAIL(gap) | 324 | **493** |
| RUN-FAIL | 569 | **433** |
| TIMEOUT | 9 | 9 |
| MISSING | 1 | （matched 3201/3202） |

回归 43 个已逐条裁决为计划内诚实代价（24 pre-existing + 19 edge-remap bake）；修复 10 个。
门禁脚本：`scripts/r6-regression-gate.mjs`；rel 干净源：`../fcstd-port/state/manifest.jsonl`
（**绝勿**从 `baseline.json` 抽 rel——346 条 UTF-8→GBK 损坏坑，见收敛计划 §15.3.1）。

### 0.2 当日新实证（2026-10-13）：433 个 RUN-FAIL 中 411 个是螺栓族双重落框

> **闭环（2026-10-14）**：411 螺栓族已全部修复并复测通过（411/411 RUN-OK，
> 门禁 PASS，证据见 §2.2 第 3 条 / §2.3 / §2.4）；RUN-FAIL 总量 433 → ~22
> （残族清单见 §5，含 N-2 审计移交的 2 个 Motor 样本）。

- 签名：`Execution failed at statement 2 (callee: revolve): CONSTRUCTION_FAILED`；
  清单已固化：`out/n2-bolts-rels.txt`（411 条）。
- 根因（实验矩阵实锤，复现配方见 §2.2）：参数化 `cad.sketch` 已按 `plane` 帧落框
  （faijs-sketch 0.30.10 投影修复 `5d261e34` 启用），`Part::Revolution` 分支
  （`src/feature-translate.ts:1704-1717`）又对同一草图发 `cad.place(profile, Q)`——
  同一 Placement 应用两次，轮廓脱离回转轴。
  单产品实验：`revolve(plane-sketch, axis Z)` **OK**；`revolve(place(plane-sketch, Q), axis Z)` **FAIL**。
- CONV-FAIL 493 的产品级 reason 分布（当日聚合，一个产品可含多 reason）：

| reason | 产品数 | 性质 |
|---|---|---|
| fillet-edge-lineage-unresolvable | 246 | 最大桶；edge-remap 诚实 bake 家族 |
| fillet-missing-base | 136 | **级联**（上游 bake 的下游） |
| sweep-transition-unsupported | 92 | **可解封**（sweepAdvanced 已有 transition，N-3） |
| chamfer-edge-lineage-unresolvable | 90 | 同 fillet 家族 |
| sketch-solved-no-closed-loop | 71 | 资产问题（B）+ InternalAlignment 残差（A） |
| cut-missing-dependency / multifuse-missing-dependency | 68 / 63 | 级联 |
| chamfer-missing-base / chamfer-on-subtractive-base | 62 / 53 | 级联 / 静态判据 |
| no-solid-geometry / no-statements | 18 / 8 | R-4 门禁的显式 gap |
| groove-missing-base / extrusion-missing-base | 13 / 8 | 级联 |
| shape-asset-broken | 10 | 冻结 .brp 读不进，待画像 |
| pattern-missing-source（linear/polar） | 10 | 小桶 |
| solver-throw / pad-missing-profile / fuse-missing-dep / mirrored-missing-originals | 5/4/3/3 | 长尾 |

## 1. N-1（P0）仓库完整性门禁：编码 + 语法防线

**动机**：`fd7ea2e` 把 29 个文件的多字节 UTF-8 尾字节改写为 `?`，本仓无任何 pre-commit
门禁（package.json scripts 仅 build/typecheck/test/lint），损坏直接入库，`tsc` 全红才发现。

**交付**：
1. `scripts/check-file-encoding.mjs`：递归扫 `src/`、`scripts/`、`docs/` 下全部文本文件，
   校验 UTF-8 合法性 + 无 U+FFFD；输出首个损坏文件的路径与字节偏移。
2. `package.json` 的 `test` 脚本前置该检查（`node scripts/check-file-encoding.mjs && vitest run`），
   使 `npm test` 成为编码门禁。
3. 本计划文档的「机械重写纪律」一节：任何跨文件机械改写（rename、sed、codegen 脚本）
   完成后必须先跑该检查再提交。

**验收**：① 干净树 `npm test` 行为不变（435/435 仍绿）；② 人为把一个文件的某个
多字节字符尾字节改成 `?` → 门禁 FAIL 且报出该文件；③ 修复后恢复绿。
**不做**：不引入 lefthook（本仓当前无 hook 框架，`npm test` 链路已是真实门禁）。

## 2. N-2（P0）螺栓族双重落框修复（411 产品，全仓最大单点）

### 2.1 修复设计（静态判据，无运行期试探）

铁律口径：发射前静态决定「轮廓是否已被 plane 帧落框」。

- 判据源：codegen 已在 `src/codegen.ts:405-439` 计算并记录—— sketch 走参数化
  `cad.sketch` 且 Placement 非恒等时发 `plane` 帧并记入 `frameCarriers`。
  `Part::Revolution` 的 `cad.place`（`feature-translate.ts:1704-1717`）必须在该
  sketch **已带 plane 帧**时抑制；仅当草图走了 bake 路径（`cad.profile`，无 plane，
  `codegen.ts:466-470` 注释记录的口径）时保留 place。
- 实现取舍（实施时定稿，二选一）：
  (a) codegen 侧后处理——place 调用的输入 var 的定义调用是带非恒等 plane 的
      `cad.sketch`（`frameCarriers`）⇒ 删除该 place 并改写下游引用；
  (b) feature-translate 侧前置——把 convert 期的 sketch 预检结论（是否参数化）
      透传到翻译上下文，place 条件加「且未参数化落框」。
  (a) 的判据离事实最近（codegen 是最终发射者），优先；(b) 作为交叉验证。
- 同类审计（同一提交或紧随的小提交，逐项给结论，不得凭对称性直接改）：
  1. `PartDesign::Revolution` / `Groove`（1729-1759 / 1760+）：无 place，但其
     `resolveAxisRef` 产出的是**世界轴**（R-8 语义），隐含前提是轮廓已世界落框。
     若其 profile 草图走了 bake（局部系），世界轴 + 局部轮廓 = 错配。
     需普查：baked-profile 的 PartDesign::Revolution/Groove 产品集，
     对每个跑运行期探针（不得整族臆断）；§11.6 的解析等价证明基于「轮廓在局部系」
     前提，plane 落框后前提已变，需重证。
  2. Loft 截面 place（`feature-translate.ts:2238-2249`，H14）：截面草图若参数化
     带 plane，同样的双重落框。普查 loft 语料（`draft-parametric-e2e` 等）确认。
  3. Linear/Polar/Matterned pattern 的轴/原点引用（resolveAxisRef 用户）同类核查。

### 2.2 复现与验证配方（当日已跑通，固化为验收步骤）

1. 单产品复现：`node node_modules/tsx/dist/cli.mjs scripts/r2-revolve-runtime.ts <bolt.fcstd>`
   （打印发射源码 + 变异矩阵）。
2. 诊断矩阵（临时探针，已删；验收时按同模式重建）：对 `out/n2-bolts-rels.txt`
   抽 3-5 条跑 `extrude(plane-sketch)` / `revolve(plane-sketch, Z)` /
   `revolve(place(plane-sketch, Q), Z)` 三变体，期望修复后「如发射」列 OK。
3. 全族复测：`scripts/rebased-sweep.ts --only out/n2-bolts-rels.txt --timeout 300`，
   期望 **411 RUN-FAIL → RUN-OK，零新增 gap**；喂 `r6-regression-gate.mjs`（rule 1 对 bolt 集合）。
   **已完成（2026-10-14）**：受后台 10 分钟上限约束分 7 批续跑（skip/limit 75、16，
   批间 PowerShell `Get-CimInstance` 孤儿进程检查，铁律合规），
   `out/n2-bolts-retest-b0{1..7}.log` → 合并 `out/n2-bolts-retest.log`：
   **411/411 RUN-OK**（411 行、零重复、零遗漏、零 gap）；门禁
   `r6-regression-gate.mjs out/n2-bolts-retest.log`：**regressions 0 / fixed 411 /
   无原因失败 0，GATE: PASS**。
4. 单测：静态单测钉死「plane 落框时不发射 profile place；bake 时发射」；
   e2e 用 1 个螺栓样本端到端 + STEP 导出（对齐 `c3-sketch-frame-e2e` 模式）。

### 2.3 验收判据

- ~~`npm test` 全绿（含新增静态/e2e 单测）。~~ **✅ 448/448**（44 文件；N-1 编码门禁 +
  9 静态 + 4 e2e）。
- ~~411/411 RUN-OK；门禁 rule 1 在该集合零回归。~~ **✅ 411/411 RUN-OK，门禁 PASS**
  （regressions 0 / fixed 411 / 无原因失败 0；见 §2.4 与 §2.2 第 3 条）。
- ~~同类审计三项各有书面结论（修 / 不修 + 证据），不结案的挂 N-5。~~ **✅ 三项结论见 §2.4**；
  2 个非螺栓 revolve RUN-FAIL 挂 N-5（§5 移交登记）。

### 2.4 同类审计结论（2026-10-14 落地，三项均有书面结论）

**审计项 1 — PartDesign::Revolution / Groove 族（baked-profile 普查）：不修。**

- 代码实证：`PartDesign::Revolution`（`feature-translate.ts:1758-1788`）与
  `PartDesign::Groove`（1789 起）直接以 `inputVar(profile)` 消费轮廓变量，
  **从不发射 `cad.place`**——`feature-translate.ts` 中 profile/section 级
  place 发射仅两处（Part::Revolution 1737-1745、Part::Loft），均已被 N-2
  判据覆盖；codegen 的 M8.3 特征结果 place 由既有的 `sketchCarriesFrame`
  另行守护。「同一 Placement 应用两次」的缺陷类在 PartDesign 族没有发射点，
  `frameCarrierSketchNames` 判据无需扩展到该族。
- 实证：R-3b 非恒等普查 485 产品中 conv-ok 的 PartDesign Revolution/Groove
  特征 444 个（38 Revolution + 406 Groove），承载产品 **424 RUN-OK** /
  4 RUN-FAIL / 6 TIMEOUT——424 个 RUN-OK 证明「plane 落框草图 + 无 place」
  路径在该族正确（与 N-2 修复后的 Part::Revolution 同构）。
- 普查脚本缺陷留档：首轮 `n2-partdesign-revolve-census.ts` 的分类正则只匹配
  `s\d+`，而 codegen Body 侧 statement id 会下溢为负数（`// s-4 Sketch`
  实证），507/545 行误分类为 unknown，该轮分类数据作废；正则已修为
  `s-?\d+`。鉴于代码实证已排除该族 place 发射，转换级重跑边际价值低，
  以代码实证 + 交叉比对结案，N-7 复扫时附带复核。
- 4 个 RUN-FAIL 承载产品逐条裁决：Baterry 9 volts（extrude face ordinal
  越界，G3 拓扑族）与 Sprocket simplex ½x¼ z09（subtract 内核失败）同
  revolve 无关；Motor-CC-3.3V-WlToy911 与 Pololu-298_1-6V 为
  `CONSTRUCTION_FAILED: revolve`——与螺栓族同签名但**根因不同**：发射 dump
  实证 PartDesign 分支无 place、轮廓已世界落框；两样本轮廓均为贴轴矩形
  （局部 x=0 边贴在 revolve 轴上）且 360° 全周旋转，疑似 OCC 贴轴全周构面
  退化（G6-2c 现只门禁「轴≈草图法向」的内点穿越，in-plane 贴轴按
  taperedballnose 实证判安全，未覆盖此形态）⇒ 基线既有失败、N-2 不触及，
  **挂 N-5** 深入（候选：360° + in-plane 贴轴的静态门禁或诚实 bake）。

**审计项 2 — Part::Loft 截面同类（Hirth-joint 实证）：已修（commit `fb5558c`）。**

- 顶点截面：`Loft.Sections = [Sketch003, PartDesign::Point]` 被
  `toProfileWireView` 原样透传，OCCT ThruSections 拒绝
  （`E_LOFT_FAILED: loft: TopoDS::Wire`）⇒ 静态门禁 section 类型
  （PartDesign::Point / Draft::Point）：优先冻结 Shape .brp 资产回退，
  无资产则诚实 bake（datum line 同机制但语料零实例，故意不门禁）。
- 主侧 import 收集：`cad.loft` 截面走 JsExpr 数组字面量（`inputs: []`），
  旧 inputs-only 扫描漏引 ⇒ SEC_FREE_IDENT ⇒ 主侧改 `inputsOf`
  （inputs + JsExpr refs + members）并镜像 A-9 live-shapes 重发射规则；
  import 收集改遍历 `finalMain`（修掉 Body 侧只扫 `withTerminal` 的潜在遗漏）。
- 端到端：Hirth-joint-generator 双清（SEC_FREE_IDENT + E_LOFT_FAILED），
  loft 收敛为 `cad.import_brep` 资产导入，run OK。
- Loft 截面 place 抑制（与 N-2 核心同型）经 XML 级爆破面普查
  （`n2-part-revolve-census.ts`，3131 产品）验证：**语料中零个 Loft 有
  非恒等截面草图** ⇒ 该修复在语料上零影响，由静态单测覆盖（潜在正确性修复）。

**审计项 3 — Pattern 轴引用（Linear / Polar / Mirrored）：不修。**

- 读码结论：`PartDesign::LinearPattern`（1840）/`PolarPattern`（1970）发射
  `cad.linearPattern` / `cad.circularPattern`，`inputs` 为**源特征结果变量**
  （世界坐标系），pattern 只做实例变换复合，**不重新应用轮廓 Placement**
  （frame-agnostic）；`PartDesign::Mirrored` 在语料中为零字节缓存、不可翻译
  （既有 bake 路径）⇒ 不存在「frame 应用两次」的发射点，无需动作。
- 文档笔误留档：计划初稿中「Matterned」系笔误，实际族为
  Linear/Polar/Mirrored，代码中不存在 `MultiPattern`/`Matterned` 类型名。

## 3. N-3（P1）Part::Sweep 0.33.2 选项面回归 + transition 解封

**事实**（《审计》§2.5）：0.33.2 `cad.sweep(profile, spine)` 零选项；本仓仍发
`{ frenet, transitionMode }`（`feature-translate.ts:2192-2199`），被 op 层静默忽略
（`define-op.js` `runImpl(...args)` 实锤）。`cad.sweepAdvanced`（仅 occt）承接
`frenet` / `transitionMode: 'right'|'transformed'|'rightCorner'|'roundCorner'` / `orientation` 等。

**批次步骤**：
1. 静态普查：语料中 `Part::Sweep` 产品的 Mode/Transition 分布（期望 Frenet+默认
   transition 为绝对多数）；`sweep-transition-unsupported` 92 个产品的 transition 标签分布。
2. 实证探针：非平面脊柱样本上，0.33.2 基础 sweep 默认行为 vs FreeCAD Frenet 默认
   （用 `draft-chain-e2e` 语料里带 sweep 的文档；结论决定「默认路径是否直接丢选项」）。
3. 发射分流（静态）：
   - Mode=Auxiliary ⇒ 维持 bake（`sweep-auxiliary-unsupported`）；
   - transition ∈ {transformed, round} ⇒ 改发 `cad.sweepAdvanced`（映射
     transformed/rightCorner/roundCorner），**文档注明 occt-only**（本管线消费面为
     occt-wasm，mode:'brep'）；解封 92 个产品中的可转部分；
   - 其余（默认 Frenet + 默认 transition）⇒ 发零选项基础 `cad.sweep`，
     注释记录「选项曾存在、0.31.2 起上移 sweepAdvanced，内核默认即 FreeCAD 默认」。
4. 验证：`feature-translate.test.ts` 更新断言 + 语料 sweep 产品运行期复测
   （`rebased-sweep.ts --only <sweep 产品清单>`），门禁 rule 1。
5. `Part::Loft` 侧：`ruled:false` 仍受支持（无需动作）；`Closed` 维持 bake
   （loftAdvanced 无 closed 选项，当日已核）。

**验收（2026-10-15 闭环）**

- **普查（268 sweep 特征 / 94 产品）**：
  - `Mode` 属性**全缺失**（268/268）→ 取向落在 `Frenet` 布尔：true 164 / false 104；
    `propBool(obj,'Frenet')` 缺失返 false 即 FreeCAD Frenet 默认语义。
  - `Transition` 为整数索引 0/1/2 = 5 / 210 / 53；FreeCAD 权威顺序
    `Transformed(0) / Right corner(1) / Round corner(2)`（语料整数分布印证）。
- **默认行为探针（判决性）**：非平面脊柱样本上，基础 `cad.sweep(profile, spine)` 零选项
  ≡ `orientation:'fixed'` 包围盒，**≠** `orientation:'frenet'`；旧代码发
  `{frenet,transitionMode}` 被 op 层 `runImpl(...args)` 静默吞掉 → 内核跑默认值
  （frenet=false），与文档要求 Frenet=true 相悖。**这是 N-3 的真正根因，非枚举命名**。
- **修复落点（`src/feature-translate.ts`）**：
  - `normalizeSweepTransition` 按权威顺序 0/1/2 → `transformed`/`right`/`round`，
    缺失返 `undefined`（旧映射 `'1'→transformed` 把 Right corner 错标为 Transformed 已修正）。
  - Part::Sweep 分支：`frenet = propBool(obj,'Frenet')`；发射改为基于 (Frenet, Transition)
    的静态分流：
    | Frenet | Transition | 发射 |
    |---|---|---|
    | false | Transformed(0) | 零选项 `cad.sweep` |
    | true  | Transformed(0) | `cad.sweepAdvanced({frenet:true})` |
    | * | Right corner(1)  | `cad.sweepAdvanced({[orientation:'frenet',] transitionMode:'rightCorner'})` |
    | * | Round corner(2)  | `cad.sweepAdvanced({[orientation:'frenet',] transitionMode:'roundCorner'})` |
    - 删除 `Mode==='Auxiliary'||'2'` 的 bake（语料零 Auxiliary 实例，仅留 legacy 防御）；
      unmapped 诚实 bake 标签 `sweep-transition-unmapped`。
  - **顺带封堵 `toSweepFullOptions` 陷阱**：该函数只映射 `orientation`，**不映射 frenet**
    → Frenet 必须以 `orientation:'frenet'` 传递，否则静默丢失；已补单测钉死。
- **复测（94 产品 / 3 批，批间孤儿进程检查）**：
  - 状态：RUN-OK **34** / CONV-FAIL **53** / TIMEOUT **5** / RUN-FAIL **2**。
  - **`sweep-transition-unsupported` gap 归零**（原 92+）→ N-3 解封确认。
  - 残 53 CONV-FAIL **全部为上游级联** `sweep-spine-baked-upstream:SketchXXX`
    （草图未闭合 / 上游 bake），非 N-3 职责，移交 N-4/N-7 复核收缩。
  - 2 RUN-FAIL：`HVAC/Ducts/Flex/Duct_flex_complete`（frenet=false+Round corner，
    BezCurve sweepFull 运行期失败）、`HVAC/Ducts/Oval/Duct_curved_oval_complete`
    （frenet=true+Right corner，网格内存越界）→ 解封后**新暴露运行期面，非回归**，移交 N-5。
  - 5 TIMEOUT 维持 300s 阈值（临界慢 ~101s 级），不入册。
  - 净变化：1 已 RUN-OK 保留 + **33 CONV-FAIL→RUN-OK** + 2 CONV-FAIL→RUN-FAIL（新暴露）
    + 5 CONV-FAIL→TIMEOUT = CONV-FAIL 93→53（-40），**0 回归**。
- **门禁**：全量 **45 文件 / 452 测试 PASS**；0 回归 / 33 修复 / 0 无原因失败。
  提交：`fix(freecad): emit sweeps via sweepAdvanced; correct the Transition enum mapping`
  （980262c）、`test(freecad): add N-3 sweep census and default-behavior probes`（defaf07）。

## 4. N-4（P1）CONV-FAIL 493 分桶复核与点修复

1. 用当日聚合口径把 §0.2 表固化为 `scripts/n4-convfail-buckets.mjs`（product-level，
   按 rel 去重），作为后续批次的选点依据。
2. 点修复候选（按 (a)/(b)/(c) 裁决，铁律）：
   - (a) `sweep-transition-unsupported` 92 ⇒ N-3 解封；
   - (a) `shape-asset-broken` 10 ⇒ 取 1-2 个样本定位冻结 .brp 读取失败原因
     （格式/尺寸/内核拒绝），能修则修，不能则明确登记；
   - (b) `pattern-missing-source` 10 / `pad-missing-profile` 4 / `solver-throw` 5
     ⇒ 逐桶画像，补静态门禁或明确资产问题；
   - (c) `fillet/chamfer-edge-lineage-unresolvable` 336 实例 ⇒ 属 edge-remap 既有
     设计（19 个已裁决为诚实 bake）；**先测量**：其中多少可由转换期指纹预演静态预测
     （edge-remap.ts 既有近似），多少真需 core roleTable 血统（未暴露 ⇒ 一律诚实 bake，
     不赌）。测量结论决定是否向 faijs 提 issue（跨仓流程：先写 `../faijs/docs/plans/`）。
   - `sketch-solved-no-closed-loop` 71 ⇒ 收敛计划 §16.6 已定性（B 资产 + A 残差 13）；
     A 残差（InternalAlignment，椭圆焦点/中心/主轴）需 faijs canonical 扩展，
     跨仓立项，不在本批。
3. 级联桶（fillet-missing-base 136 等）不单独动——其根因在上游 bake 集合，
   N-2/N-3/点修复落地后自然收缩；N-7 复扫时复核收缩量。

## 5. N-5（P2）RUN-FAIL 残族收口（N-2 后预计 433 → ~22）

预计残族（当日聚合）：`fillet: E_FILLET_RADIUS_TOO_LARGE` ~8、`fillet: E_OP_FAILED` 长尾 2、
`sketch: E_SKETCHC_BAD_REF/NO_CONTOUR` 4、`chamfer: CONSTRUCTION_FAILED` 2、
`union` 布尔失败 1、`import_brep: IMPORT_EXPORT_FAILED` 1、statement -1 依赖模块失败若干。
逐条按 (a)/(b)/(c) 裁决，方法同收敛计划 §4；每条附静态判据或显式 gap reason。
TIMEOUT 9 个（临界慢，~101s 级）维持 300s 超时口径，不入册。

**N-2 审计移交（2026-10-14）**：2 个非螺栓 `PartDesign::Revolution` RUN-FAIL——
`Electronics Parts/Motors/DC motor/Motors/Motor-CC-3.3V-WlToy911.fcstd` 与
`Electronics Parts/Motors/DC motor/Pololu-Micro/Pololu-298_1-6V.fcstd`
（`CONSTRUCTION_FAILED: revolve`，证据见 §2.4 审计项 1）。发射实证无 place、
轮廓已世界落框 ⇒ 与双重落框无关；疑似 360° + in-plane 贴轴轮廓的 OCC 构面退化。
候选处置：扩展 `profileTouchesRevolveAxis` 到「in-plane 贴轴 + 360°」形态
（静态门禁或诚实 bake），须先取点复现确认根因再动手（one-problem-per-fix）。

## 6. N-6（P2）faijs 合并线迁移预备（阻塞条件：npm 发布 0.33.4+）

用户已确认最新 faijs 未发布 npm ⇒ 本批只做**预备与清单**，不提前改代码：
1. 迁移清单（发布日执行，一个独立 commit，N-1 门禁护航）：
   - 导入 `@faicad/faijs-sketch` → `@faicad/faijs/sketch`（`/sketch/node` 同理）；
     覆盖 src/ + scripts/ 全部导入点（fd7ea2e 的改名范围可参考，但其损坏实现作废）；
   - `installSketchSolver` → `setSketchSolverInitFn` + `initSketchSolver` 三阶段；
   - 去掉 `mergeSketchNamespace(createApiNamespace())` 宿主装配，改
     `createRuntime(ports)` 单点装配；`libs.cad` / `registerLib('cad')` 将抛
     `E_CAD_RESERVED`，宿主不得再传 cad；
   - `packages/draw` 已删（本仓无直接依赖，核验一遍即可）。
2. 迁移验证：发布版一到手，先跑深子路径 import 冒烟（0.32.3 dist 缺件事件的教训），
   再 `npm install` + `tsc` + 全量测试，最后语料抽样复跑。
3. 可选项（与迁移解耦，需要时单独做）：D-unit 全量化表——0.33.2 实测裸数字可过
   （435/435），非硬门槛；若为对齐 faijs 方向（自有测试已量化）重做，
   必须干净实现 + 单测，不得复刻 fd7ea2e 的机械改写。

## 7. N-7（P3）全量复扫与 baseline 刷新（重型，单独排期）

N-2/N-3/N-4 落地后：
1. `scripts/rebased-sweep.ts` 分片（`--limit 400` 顺序续跑，`--timeout 300`），
   **单后台任务串行**，批间用 `scripts/proc-node.ps1` 确认无孤儿 node worker（铁律）。
2. 完成后 `r6-authoritative.mjs` 出终版数字，刷新 `out/full-0309-baseline.json`，
   更新收敛计划 §2 口径与本计划 §0.1。
3. 门禁：`r6-regression-gate.mjs out/r6-rescan-s*.log`，逐条裁决新回归。

## 8. 验证与门禁总则

- 每批次交付物：`tsc --noEmit` 零错误 + `npm test` 全绿 + 受影响产品集合喂
  `r6-regression-gate.mjs`（rule 1 零回归，rule 2 全部带原因）。
- 铁律（AGENTS.md）：每个结果发射前静态判定；不可判的显式 gap（honest bake），
  禁止「先发射看运行期炸不炸」；禁止以精度换可运行性。
- one-problem-per-fix：N-2 的「落框条件」与「同类审计」可同批但分 commit；
  N-3 的 sweep 分流一个 commit；不夹带无关重构。
- 提交纪律：conventional commits（英文）、显式 `git add <path>`、过 `npm test` 门禁、
  禁 `--no-verify`、禁 git stash、message 禁 `Co-Authored-By`。
- 机械改写纪律（N-1 之后）：任何跨文件 rename/sed 完成后必跑编码检查。

## 9. 批次顺序与依赖

```
N-1（门禁，无依赖）
 └─> N-2（411 螺栓族，P0） ──> N-7（全量复扫，P3）
      N-3（sweep，P1）      ──┘
      N-4（CONV-FAIL 点修复，P1）─┘
N-6（faijs 迁移预备，P2，阻塞于 npm 发布，可随时先写清单）
N-5（RUN-FAIL 残族，P2，依赖 N-2 完成后的新分布）
```

建议执行顺序：N-1 → N-2 → N-3 → N-4 → N-5 → N-7；N-6 清单先行、执行等发布。

## 10. N-4 进度台账（2026-10-16）

### 10.1 N-4.3 no-profile 桶点修复（113 产品复测，零回归）

`out/n4-noprofile-rels.txt`（r6 CONV-FAIL 中无 Profile link 的 113 产品）：

- **legacy Sketch 回退**（edge-remap.ts `singleStepShape`）：老 FreeCAD 把
  Pad/Pocket 轮廓链接存在 `Sketch` 属性而非 `Profile`——运行期翻译器
  （feature-translate.ts profileLink）一直有该回退，重放引擎没有，导致整桶
  因 `no Profile link`  bake。补上后重放链与运行期同构。
- **Body-less 域覆盖守卫**：Body-less PartDesign 基座的冻结 Shape 携带隐式
  累积链的全部边（实测 178/88/36 边），单步重放不可能复现 ⇒ 诚实 bake。
- **Midplane 双臂回放**：复刻运行期发射（feature-translate.ts:1381-1391）：
  两个半棱柱 fuse。消除全部 `Midplane not replayable` 缺口（57 产品普查，
  见 §10.3）。
- **N-4.4 轮廓域保真守卫**：重放 extrude 冻结草图 Shape，运行期发射的是
  解算 contour 面；草图含不在任何 contour 上的几何（内环线，如切方框的
  对角线）时两序号域漂移，指纹匹配在错的域里"唯一命中" ⇒ 运行期 edgeRef
  解析错边。守卫按轮廓边数静态核对（113 产品普查：仅 5 例计数不符，
  3 例即 2mm-pitch header 回归，另 2 例本就诚实 bake）。
- **N-4.4 投影解算验证守卫**：复刻运行期 `solveSketch +
  extractContours(toFreeCadGeoms(...))`（faces.js shapeFromSolved 的
  NO_CONTOUR 条件）判定投影输入；弧/bspline/椭圆端点在
  `toFreeCadGeoms` 被 center+radius+angle 重算，冗余约束下漂移
  ~1.0048e-7 > JOIN_TOL 1e-7 ⇒ 运行期 E_SKETCHC_NO_CONTOUR
  （USB-micro-B Sketch009 实证）。

**复测裁决（4 批，113 产品，守卫代码）**：12 RUN-OK / 13 RUN-FAIL /
88 诚实 CONV-FAIL，**新回归 0**。13 个 RUN-FAIL 全部对照 full-0309
baseline 同状态同错误类（statement/callee/E_ 码）：DIN471 M22 ×1
（fillet role-table）+ DIN93 TabWasher 族 M10–M36 ×12
（E_FILLET_RADIUS_TOO_LARGE）——N-5 残族。b02 曾暴露 4 个分类回退
（3 header + USB-micro-B），均由 N-4.4 守卫逐个验证回到诚实 CONV-FAIL。
证据：`out/n4-guard-verify/EVIDENCE.md`。

### 10.2 守卫作用域修正（npm test 门禁暴露，非回归误伤）

- door-keeper Sketch001：convert 期 0 loop + 开放拓扑 ⇒ codegen 已按
  `sketch-solved-no-closed-loop` bake（不发射 cad.sketch），投影守卫
  又降级 L2 只搅动 verdict 不改发射程序 ⇒ 守卫增设 `provablyOpen`
  跳过条件（复刻 codegen 判别式）。
- Batman shelf Fillet001：Midplane 回放生效后失败点后移为
  `frozen edge 11 matched 0 replay edges (need exactly 1)`，测试期望
  随原因字符串更新。
- 逐产品复验：USB-micro-B / DA-XX-XXX-TCA 守卫照旧触发；door-keeper /
  slide-sw 改由 codegen bake（等价原因），产品分类零变化。
- 全门禁绿：tsc 0 错误；45 文件 / 460 测试 PASS。

### 10.3 Midplane 57 产品复测（零回归）

`out/n4-midplane-rels.txt`：57 产品全部维持 CONV-FAIL（r6 参照同为 57
CONV-FAIL）。`Midplane not replayable` 缺口 85 例全部消除（r6 541 gap
→ 现 536）；7 例 fillet/chamfer lineage 完全解出，其余迁移到
`chain replay fuse failed` / 其他特征不可重放等既有下游缺口
（Pad/Pocket Type=1「ToLast」~15 例、`frozen edge N matched 0 replay
edges` ~19 例、链级 fuse 失败 22 例）。**无产品升级至 RUN-OK，亦无回归。**

### 10.4 移交 N-5 的下一批靶子（按实例数）

1. `chain replay fuse failed: OcctError: fuse: boolean operation failed`
   （r6 全局 50 例，Midplane 桶内 22 例）——OCC 布尔鲁棒性。
2. `Pad/Pocket Type=1 not replayable`（ToLast，Midplane 桶内 ~15 例）——
   重放链已持有累积 Shape，"挤到最后一个面"可静态计算。
3. `frozen edge N matched 0 replay edges`（Midplane 桶内 ~19 例）——
   重放 Shape 边集与冻结 Shape 的系统性差异（seam/union 接缝）。
4. N-4.4 域守卫的反向形态 `frozen 2 vs contours 37`（Pad002/Pad003）——
   冻结草图 Shape 边数少于解算 contour，疑 FCStd 存了部分/陈旧 Shape，
   需取样本定位。
