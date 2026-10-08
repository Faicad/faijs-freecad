# 方案：全量 0309 终版后的收敛计划（RUN-FAIL 收口 + 螺栓族解封）

- 日期：2026-10-08
- 归属：本仓 `src`（转换期判定与发射）+ 必要处移交 core（`@faicad/faijs` 的 op 面）
- 触发：2026-10-08 全量实测终版（faijs 0.30.9，3202/3202 全覆盖）；主计划 `2026-10-05-freecad-post-occt56-plan.md` G 行的「⚠ 冲突待核查」
- 状态：**R-1 已实施并收口（2026-10-08，见 §9）**；R-1b / R-2 及以后未实施
- 数据来源：`D:\Faicad\fcstd-port\out\full-0309-final.json`（由本仓 `scripts/export-fcstd-full0309-final.py` 从四批 sweep 日志合并生成）
- 铁律（AGENTS.md）：每个结果必须在**转换期**由静态判定决定。RUN-FAIL（转换期放行、运行期失败）一律视为**严重 bug 信号**，只有两种合法归宿：**修根因使其必然成功**，或**转换期判显式 gap（honest bake）**；不许「先发射跑了看炸不炸」。

---

## 1. 问题一句话

全量终版 RUN-OK 2299/3202（71.8%）为历史最佳，但 **RUN-FAIL 569（17.8%）整体违反铁律**——转换期静态判定放行、运行期却失败。其中 **415 条同一根因**（`revolve: CONSTRUCTION_FAILED`），**411 条集中在 `Mechanical Parts/Fasteners/Bolts & Screws` 整族**（该族 435 样本 0 RUN-OK）；另有 **30 条推翻 G3 家族「0 运行期失败」的既有结论**。本计划目标：把 RUN-FAIL 逐条裁决归零（修或 honest bake），并顺手解封螺栓族。

## 2. 实测现场（2026-10-08 终版，3202）

| 桶 | 条数 | 占比 |
|---|---|---|
| RUN-OK | **2299** | 71.8% |
| CONV-FAIL(gap) | 324 | 10.1% |
| **RUN-FAIL** | **569** | 17.8% |
| TIMEOUT | 9 | 0.3% |
| MISSING | 1 | 0.03% |

**RUN-FAIL 569 分桶**（按 `runError` 签名，脚本 `scripts/export-fcstd-full0309-final.py` 的 `runFailBuckets`）：

| # | 签名（归一化） | 数量 | 归属 |
|---|---|---|---|
| 1 | `revolve: CONSTRUCTION_FAILED` | **415** | 螺栓族 411 + Futaba3003×2 + DC motor×2 |
| 2 | `fillet: dependency module failed …E_OP` | 56 | 长尾 |
| 3 | `fillet: E_FILLET_RADIUS_TOO_LARGE` | 13 | 内核 fillet（旧 F 组残留） |
| 4 | `All N live terminal(s) are 2D (no solid)` | 19 | 终端无实体 |
| 5 | `No statements to export` | 8 | 空产物 |
| 6 | `chamfer/fillet: edgeRef …`（no role lineage / out of range / dependency） | ~40 | 含 G3 家族 30 条 |
| 其余 | 长尾（sketch/extrude/union/import_brep/parser 等） | ~18 | 分散 |

## 3. 根因分析（带代码坐标）

### 3.1 螺栓族 revolve（411）——最大单点可解族

- 该族走 **`Part::Revolution`** 分支：`src/feature-translate.ts:1620-1659`，发射 `cad.revolve(Source,{axis,at,angle})`。
- **关键不对称**：`PartDesign::Revolution`（`1660-1690`）与 `Groove`（`1691-1725`）都调用了贴轴静态检查 `profileTouchesRevolveAxis`（`src/feature-translate.ts:636-718`），**而 `Part::Revolution` 分支没有**。
- 样本结构（读自 `Document.xml`）：仅 4 对象 `Sketch / Part::Revolution / Sketch001 / PartDesign::Pocket`，无 Body / Groove / Helix；轮廓线段**端点触轴**（端点放行，不触发 G6-2c 的"内部穿越轴"判据）。
- 错误链：本仓发射 `cad.revolve` → core `node_modules/@faicad/faijs/dist/api/revolve.js:136` 调 `kernel.revolveVec` → occt-wasm 抛 `construction failed`（`occt-wasm/dist/types.js:139-172`，`CONSTRUCTION_FAILED`）。撇号显示 `<anon>` 因 core 该 op 声明缺 `name`。
- **待验证根因**（需转换期静态画像 411 条，不得臆断）：(a) 轴/基座全局 `at/axis` 与草图局部轴组合；(b) 轮廓闭合成面退化；(c) core revolve 建面口径与 FreeCAD 不一致。

### 3.2 G3 家族 30 条 RUN-FAIL——铁律冲突（P0）

- 机制吻合 **G3-5 恒等回退**：`src/edge-remap.ts:461-471`（重放链根构造失败且非语义失败 ⇒ 返回 `{ok:true, map:new Map()}`）与 `482-486`（执行器失败 ⇒ Body 链返回恒等空表）。即**预测器基建失败仍照常发射**，序号恒等；若运行期重建域与预演域不一致，运行期必报 `edge ordinal N out of range`。
- 三类 edgeRef 错误的抛出点全在 **core**：`node_modules/@faicad/faijs/dist/api/edge-ref.js:62`（out of range）、`:80`（no role table）、`:94`（no role lineage）。
- 静态可判定性：`out of range` 可由指纹预演**逼近**（`edge-remap.ts:429-492`）但不保证；`no role lineage` / `no role table` 依赖运行期 roleTable，**转换期当前不可判**（core `topo-resolve.js:82` 有补救但未暴露给本仓）。
- 验证：30 条已核验为真——stem 匹配正确、错误同型、非假阳性（详情见 `out/full-0309-final.json` 的 `g3family`，101 条 = 1 RUN-OK / 70 gap / 30 RUN-FAIL）。

### 3.3 长尾（#2–#6）

与旧 F 组（fillet-kernel）、G6（sketch）、kernel-boolean 部分重叠，需逐桶画像后按 (a)/(b)/(c) 裁决（见 §4）。

## 4. 收口策略（统一裁决框架）

对每条 RUN-FAIL，转换期必须落到三类之一：

| 类 | 含义 | 归宿 |
|---|---|---|
| **(a) 可修** | 补静态门禁/预演后能**静态保证**运行期成功 | 修发射路径，附**静态判据**与单测 |
| **(b) 可判失败** | 转换期能静态判定该 op 必失败 | 收紧为显式 gap（honest bake），不发射 |
| **(c) 判不了** | 需 core 暴露运行期信息（如 roleTable 血统） | 移交 core；本仓在此之前**一律 honest bake**，不赌 |

**核心禁令**：不得以「先发射，看运行期炸不炸」来分类；每条的归属必须在发射前确定。

## 5. 修复路线

### 路线 1（P0）：G3 家族 30 条专项复查

目标：查清这 30 条为何未在转换期判 gap，逐样本定位是 G3-5 恒等回退所致还是 core 域漂移。做法：对 `full-0309-final.json` 的 `g3family` 30 条，回放 `edge-remap` 预演，记录每条走的回退分支（`ok:true` 空表 vs `ok:false`）。静态判据：**能判「序号域必然一致」才发射，否则 gap**；确属 core 域不可判的，登记移交并先 bake。

### 路线 2（P1）：螺栓族 revolve 解封

1. 对 411 条做**转换期静态画像**（提取轮廓/轴/BRep 面数/闭包性），判定是"补 `Part::Revolution` 静态门禁（与 `PartDesign::Revolution` 对齐）"还是"core revolve 建面口径修"。
2. 若补门禁后可静态保证成功 ⇒ 修（取 1–3 条取点验证）；
3. 若判定轮廓退化/不可静态保证 ⇒ 该族**诚实判 gap**（几何已在 FCStd 冻结，bake 无损），先止住 411 条运行期失败。

### 路线 3（P2）：长尾 RUN-FAIL 逐桶定性

对 §2 #2–#6 每桶取 3–5 样本，判定 (a)/(b)/(c)，产出"桶 → 归宿 → 覆盖数"表；能立即判 gap 的先落地，止住运行期失败。

### 路线 4（P3）：gap / TIMEOUT / MISSING 画像（次要）

CONV-FAIL(gap) 324 按 reason 分桶；TIMEOUT 9（xtal/thread/MIT e Vent 等）确认是否可静态预判为 gap；MISSING 1 补语料或登记。

### 路线 5（工程）：把"RUN-FAIL 归零"设为全量复测门禁

`sweep` 报告增加"RUN-FAIL 必须逐条裁决"的清单约束；`scripts/export-fcstd-full0309-final.py` 作为终版合并的唯一入口（已落地），避免再出现中期手工中间态。

## 6. 开发批次

| 批 | 内容 | 静态判据 / 验收 |
|---|---|---|
| **R-0** | 终版报告与分桶固化 | ✅ **已完成（2026-10-08）**：`scripts/export-fcstd-full0309-final.py` → `out/full-0309-final.json`（3202 全覆盖） |
| **R-1** | G3 家族 30 条专项复查（P0，铁律合规） | ✅ **已完成（2026-10-08，见 §9）**：30/30 转显式 gap、`g3family` RUN-FAIL 归零；根因 = G3-5 恒等回退，已证伪并拆除；主计划 G 行冲突收口 |
| **R-1b** | 夺回 R-1 的 32 条诚实代价（补全重放器） | 21/32 为旧档 `Sketch` 拼写（`singleStepShape` 只读 `Profile`/`Sections`）；每条只有在重放补全后**指纹匹配成功**才恢复，匹配失败仍 bake——禁止以「放宽」换数字 |
| **R-2** | 螺栓族 411 条静态画像 + 取点 | 产出根因定性（门禁缺陷 vs core 口径）；1 条取点给出可判据 |
| **R-3** | 螺栓族门禁/根因修复 + 批量复测 | 该族 435 样本：RUN-OK 提升至 N，或全部 honest bake；`Part::Revolution` 门禁带单测 |
| **R-4** | 长尾 #2–#6 逐桶定性 | 每桶 (a)/(b)/(c) 归属表；可判 gap 项落地 |
| **R-5** | gap 324 / TIMEOUT 9 / MISSING 1 画像 | 分桶与可转化项清单 |
| **R-6** | 全量复测（回归门禁） | RUN-FAIL 逐条有裁决；PASS 集合零回归；主计划更新终版 |

## 7. 风险与负结果登记

- ~~**R-1 是合规底线**~~ ✅ **已解除（2026-10-08）**：30 条已裁决并归零（§9），主计划 G 行的「0 运行期失败」表述已按实测更正为「确已被推翻并就此收口」。
- **R-1 的诚实代价是 32 条 RUN-OK → gap**（§9.4）——其中含旧恒等回退的命名保护对象（Fridge / DIN463 垫圈族 / `Yellow_gearmotor_straight`）。**不为保数字回退修复**；夺回它们的唯一合法路径是 R-1b（补全重放器后**指纹匹配成功**才恢复，匹配失败仍 bake）。
- **路线 2 存在负结果可能**：若画像证明螺栓轮廓属转换期不可静态保证，则正解是 honest bake（RUN-OK 不增，但 RUN-FAIL 归零）——这也是合格交付，不得为追求 RUN-OK 数字而带伤发射。
- **core 依赖**：`no role lineage` / `no role table` 类（含 G3 家族一部分）需 core 暴露演化/血统信息才能判；本仓在此之前不发射。
- 所有被证伪的探索（如"某门禁放宽后不炸"）按既有惯例入册为负结果，不留悬案。

## 8. 建议立即取点

1. ~~**R-1**（取 `0b18d640c2e1-pushbutton-right-angle` 等 1 条 G3 家族）~~ ✅ 已执行，结论见 §9。
2. **R-2**（取 1 条 `Screw M1,6x6 ISO4762 8,8 A2K.FCStd`）——转换期静态画像，判定 `Part::Revolution` 缺门禁是否是根因。**下一个动作**。

---

## 9. R-1 执行结果（2026-10-08）

### 9.1 直接来源：G3-5 恒等回退，30/30 命中

用 `scripts/rc1-g3-remap-probe.ts`（不发射代码，只回放转换期判定）对 30 条重放 `computeEdgeOrdinalRemap`：

| 分支 | 条数 | 含义 |
|---|---|---|
| `ok-identity`（恒等回退） | **30/30 条产品**均至少命中一个（其中 5 条另有 `ok-map` 目标、LaundryMachine 另有 1 条 `fail`） | 重放器基础设施失败 ⇒ 冻结 EdgeN 原样发射 |
| `ok-map`（纯） | 0 | 无一条产品是「全部目标都证得出来」的发射 |

被吞掉的原因（`scripts/rc1-g3-remap-probe.ts --only …` 的 `swallowed` 字段）分布：

| 原因 | 涉及文件 |
|---|---|
| `build: <Pad/Pocket>: no Profile link` | 13 |
| `exec: chain replay fuse failed: OcctError: fuse: boolean operation failed` | 8 |
| `build: <Pad>: Midplane not replayable` | 7 |
| `build: Revolution/Groove replay not supported in v1` | 4 |
| `build: Mirrored: frozen member <brp> missing` | 1 |

### 9.2 恒等回退的证伪（全量画像，433 个含 fillet/chamfer 的产品）

`scripts/rc1-filter-g3-candidates.py` → `scripts/rc1-g3-remap-probe.ts` 三分片 → `scripts/rc1-cross-identity-cost.py`：

| 最坏分支 × 终版状态 | 条数 |
|---|---|
| `fail` + CONV-FAIL | 148 |
| **`ok-identity` + RUN-FAIL** | **114** |
| `ok-identity` + CONV-FAIL | 64 |
| `ok-map` + RUN-OK | 42 |
| **`ok-identity` + RUN-OK** | **35** |
| `ok-map` + CONV-FAIL | 14 |
| `fail` + RUN-OK | 7 |
| `ok-map` + RUN-FAIL | 6 |
| `fail` + RUN-FAIL / `ok-identity` + TIMEOUT | 2 / 1 |

**原因级交叉（`rc1-cross-identity-reason.py`）**：四类主因（Revolution/Groove 301、Midplane 187、no-Profile-link 168、replay-fuse-failed 100）**全为混合桶**（各自都有 RUN-OK 命中）；仅 4 个 ≤36 条的小桶是「全致命」，不足以构成判据 ⇒ **没有任何静态判据可以把 114 与 35 分开**。按 §4 框架，恒等回退属「赌」，既非 (a) 也非 (b)，**唯一合法归宿是 (b) 诚实 bake**。

### 9.3 修复：基础设施失败一律 `ok:false`

`src/edge-remap.ts`：`!replay.ok` 与 `!exec.ok`（含 Body 链）两条恒等回退分支全部改为返回 `ok:false`（reason 保留，进入 gap 账）。`src/edge-remap.test.ts` 新增 2 条变异守卫单测（Midplane 构造失败 / fuse 抛错 ⇒ `ok:false`）。

### 9.4 定向复测（153 个受影响产品，`rc1-verify-149.txt` + `rc1-verify-risky.txt`）

| before → after | 条数 |
|---|---|
| RUN-FAIL → CONV-FAIL(gap) | **115** |
| RUN-OK → CONV-FAIL(gap) | **32**（诚实代价） |
| RUN-OK → RUN-OK | 5 |
| RUN-FAIL → RUN-FAIL | 1（`Baterry 9 volts`，`faceRef: face ordinal 43 out of range [1, 9]`——非 edgeRef 类，登记 R-4） |

**G3 家族 30 条：29 条在 149 集、LaundryMachine 在 4 条补跑集，30/30 全部 CONV-FAIL(gap)，RUN-FAIL 归零。** 全量投影：RUN-OK 2299→**2267**、RUN-FAIL 569→**454**、显式 gap 324→**471**。

### 9.5 诚实代价的构成（R-1b 的立项依据）

32 条回归按所依赖的恒等原因分桶：**`no Profile link` 21 / `Revolution` 3 / `Midplane` 3 / `fuse failed` 3 / `Type=3` 1**。其中 21 条是同一个可修点——重放器的 `singleStepShape` 只读 `Profile`/`Sections`，而发射端 `feature-translate.ts:613` 的 `profileLink()` 早已双拼写（`Profile ?? Sketch`），旧档 Pad/Pocket 用 `Sketch` 属性存轮廓 ⇒ 预测器不认识、发射器认识。旧回退当初的命名保护对象（`Fridge_600x600x2000mm`、`DIN463_M3/M3.5TabWasher`、`Yellow_gearmotor_straight`）均在此代价内——**旧回退当初就是为它们加的，证伪后它们回到显式 gap，如实登记，不为保数字回退**。

### 9.6 附带发现（已修）

重放过程中撞出 `OcctError: extrude: Solids are not Processed` 的**未捕获抛出**（`singleStepShape` 的 `kernel.extrude` 无 try/catch）⇒ 该文件整份转换以裸 OcctError 中止，既不是翻译也不是显式 gap。**预测器必须是全函数**：已在抛点补 try/catch 转 `ok:false`。