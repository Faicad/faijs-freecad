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
4. 单测：静态单测钉死「plane 落框时不发射 profile place；bake 时发射」；
   e2e 用 1 个螺栓样本端到端 + STEP 导出（对齐 `c3-sketch-frame-e2e` 模式）。

### 2.3 验收判据

- `npm test` 全绿（含新增静态/e2e 单测）。
- 411/411 RUN-OK；门禁 rule 1 在该集合零回归。
- 同类审计三项各有书面结论（修 / 不修 + 证据），不结案的挂 N-5。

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
