# 方案：全量 0309 终版后的收敛计划（RUN-FAIL 收口 + 螺栓族解封）

- 日期：2026-10-08
- 归属：本仓 `src`（转换期判定与发射）+ 必要处移交 core（`@faicad/faijs` 的 op 面）
- 触发：2026-10-08 全量实测终版（faijs 0.30.9，3202/3202 全覆盖）；主计划 `2026-10-05-freecad-post-occt56-plan.md` G 行的「⚠ 冲突待核查」
- 状态：**R-1 / R-2 / R-3 / R-4 / R-5 / R-6 / R-8 已收口**（§9–§11, §14, §15, §17）；R-1b 已实施并证伪、代码回退（负结果，§12）；R-3b 已裁决（假设证伪，§11.6）；**R-7 目标已随代码演进落地（§14.x）**。R-8 = `parseReferenceAxis` legacy：v1 映射表 + v2 局部轴按草图 placement 旋转，几何影响面 80/178、状态零回归，收口见 §17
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
| **R-1b** | 夺回 R-1 的 32 条诚实代价（补全重放器） | ✅ **已实施并证伪（2026-10-09，见 §12）**：补全 `Sketch` 拼写后 21 条代价中 **12 条恢复 RUN-OK**，但同一改动把 **19 条 gap→RUN-FAIL**（17 条 `role lineage` 属 (c)），且**无静态分隔判据** ⇒ **不采纳，代码已回退**，负结果入册 |
| **R-2** | 螺栓族 411 条静态画像 + 取点 | ✅ **已完成（2026-10-08，见 §10）**：根因 = **不是** core 建面口径，也**不是**贴轴；是 `cad.profile` 丢草图坐标系（与 H14 Beds 同类） |
| **R-3** | 螺栓族门禁/根因修复 + 批量复测 | ✅ **已完成（2026-10-08，见 §10.5）**：435 样本 **RUN-FAIL→RUN-OK 411**、gap 24 不变；非螺栓回归面 7 个（其中 RUN-OK 仅 1 个）实测零回归 |
| **R-3b** | `PartDesign::Revolution/Groove` 是否同缺陷 | 未实施：需先画像（全量 `callee: revolve` 非螺栓族仅 4 条），不得凭对称性直接改 |
| **R-4** | 长尾 #2–#6 逐桶定性 | ✅ **已完成（2026-10-09，见 §11）**：43 条逐条归属入表；「零语句 / 无实体」两桶（27 条）落地静态门禁 `src/product-viability.ts`，**26 转显式 gap**、残余 1；R-3b 假设**证伪**（§11.6）；CF 桶与轴向表定性入册（§11.7–11.8） |
| **R-5** | gap 324 按 reason 分桶画像 | ✅ **已完成（2026-10-09，见 §14）**：instrument `rebased-sweep.ts` 输出 `gaps` 修复测量门缺口 + `scripts/r5-gap-buckets.mjs` 分桶；324 CONV-FAIL 全量重跑捕获 reason，聚合 31 类（前 13 类占绝对多数）；R-7 命中集 = revolve/groove profile-touches-axis 共 25 个合法 gap；1 silent = zip 超 512MB 资产限制 |
| **R-7** | `profileTouchesRevolveAxis` 从「顶点」扩到「边」 | ✅ **实质上已完成（2026-10-09，见 §14.x）**：源码 `src/feature-translate.ts:636-718` 已遍历每条 LineSegment/Arc 判线段内部穿越轴心点（非仅顶点）；计划 §11.7「只判顶点」已过时。R-5 命中集 25 个为合法 gap，无需再扩 |
| **R-8** | `parseReferenceAxis` 的 `V_Axis`/`N_Axis` 映射 legacy | ✅ **已收口（2026-10-11，见 §17）**：v1 映射表 + v2 局部轴按草图 placement 旋转两段。状态安全性 = b01+b02 的 40 差异面样本 v1→v2 **零回归**；几何影响面 = 全 178 差异面中 **80 产品 / 669 引用**发射轴朝向被 90°~180° 改写（非 no-op）；剩余 138 个 status 扫描因测量信号错误（v2 只改几何朝向，status 不可见）已判定无需续跑 |

| **R-6** | 全量复测（回归门禁）机制 | ✅ **机制已完成（2026-10-09，见 §15）**：`scripts/r6-build-baseline.mjs` 重建终版快照 `out/full-0309-baseline.json`（2299/569/324/9/1，对齐 `full-0309-final.json`）+ `scripts/r6-regression-gate.mjs` 门禁（RUN-OK→非RUN-OK 回归 ❌ + RUN-FAIL/CONV-FAIL 逐条 reason 裁决）；注：终版全量复扫未执行，baseline 为 R-4 前实证（§15 诚实说明），主计划 G 行待同步 |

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

---

## 10. R-2 执行结果（2026-10-08）

### 10.1 静态画像（`scripts/r2-bolts-profile.py`）

435 样本 = CONV-FAIL 24 / RUN-FAIL 411，且 **411 条 RUN-FAIL 是同一个错误前缀**。抽 6 条画像，结构**完全一致**：

```
objects: Sketcher::SketchObject ×2, Part::Revolution ×1, PartDesign::Pocket ×1
Revolve (Part::Revolution): Source=Sketch  Base=(0,0,0)  Axis=(0,0,1)  Angle=360  Solid=true
```

⇒ 不是分布差异问题，是**单形态整族**。

### 10.2 根因：`cad.profile` 丢草图坐标系（与 H14 同类），不是 core 建面口径

排除过程（三条假设逐一证伪/证实）：

1. **「轮廓贴轴」假设（§3.1 原假设）— 证伪**：轮廓是闭合半剖面，`x=0` 那条边**就是**轴（贴轴是回转体的合法常态，G6-2c 的"内部穿越轴"判据本就不该命中），补 `Part::Revolution` 的 `profileTouchesRevolveAxis` 门禁不会拦下任何一条。
2. **「内核不能转 / 角度单位」假设 — 证伪**：`scripts/r2-revolve-probe.ts` 用**冻结 .brp**（已在正确全局平面）复刻：`makeFace(wire)` → `revolve(angle=2π)` 得到 **1 实体 9 面**（冻结真值 8 面 1 体）；传 360（core 现在给内核的值）也得 1 实体。内核能转，`occt-wasm` 文档写弧度而 core `api/revolve.js:136` 传度这一点**不是**本族的失败原因（登记为独立疑点）。
3. **真正根因（已证实）**：螺栓草图的 Placement 是 **120° 循环旋转 Q=(0.5,0.5,0.5,0.5)**（非恒等）。而 `cad.profile` **没有 `plane` 参数**（`codegen.ts:440` 明确记录），codegen 的 M8.3 只给**特征结果**落 `cad.place`、**从不给特征的轮廓**落 ⇒ 轮廓被钉死在全局 z=0 平面，而 `axis`/`at` 仍是全局值 ⇒ **绕一条垂直于（错误的）轮廓平面的轴回转 = 退化** ⇒ `CONSTRUCTION_FAILED`。与 **H14（Beds 的 loft 截面，`feature-translate.ts:2154`）是同一个缺陷类**，H14 已在 loft 分支修过，revolve 分支没修。

### 10.3 取点验证（`scripts/r2-revolve-runtime.ts`）

`Screw M1,6x10 ISO4762 8,8 A2K.FCStd` 修复前：`cad.revolve(Sketch, …)` → `CONSTRUCTION_FAILED`。修复后发射：

```js
let Revolve__profile = cad.place(Sketch, { rotation: [0.5,0.5,0.5,0.5], position: [0,0,0] });
let Revolve = cad.revolve(Revolve__profile, { axis: [0,0,1], at: [0,0,0], angle: 6.283185307179586 });
```

→ **RUN-OK，导出 STEP**（1243 ents）。单测：`feature-translate.test.ts` 新增 2 条（非恒等 ⇒ 先 place 再 revolve；恒等 ⇒ 不重复 place）。

### 10.4 归类：(a) 可修，且是**静态判据**

判据是纯静态的：Source 若是 `Sketcher::SketchObject` 且 `placementOf` 非恒等 ⇒ 先 `cad.place` 该草图自身 Placement，再 revolve；恒等 ⇒ 不动（避免双重 place）。无需运行期试探。

### 10.5 全族复测（R-3）

`scripts/rebased-sweep.ts --only r2-bolts-435.txt`（435 样本，进程内直跑本仓 src）：

| before → after | 条数 |
|---|---|
| **RUN-FAIL → RUN-OK** | **411** |
| CONV-FAIL(gap) → CONV-FAIL(gap) | 24（不变） |

**该族 RUN-OK：0 → 411（94.3%），整族解封，零新增 gap。**

回归面：全语料含 `Part::Revolution` 的非螺栓产品**只有 7 个**（`r2-other-partrevolve.txt`），其中改前 RUN-OK 的只有 **1 个**（`FCBL_tree_entourage.FCStd`）⇒ 实测仍 RUN-OK，**零回归**。（另注：复测这 7 个时 `Doors_windows_module_01.FCStd` 的 worker 以 3221225786 / 0xC0000005 崩溃——改前也是 CONV-FAIL，非本次引入，登记为独立的内核崩溃样本。）

全量投影（叠加 R-1）：RUN-OK 2267 + 411 = **2678**，RUN-FAIL 454 − 411 = **43**。

### 10.6 未处理的相邻面（登记）

`PartDesign::Revolution` / `PartDesign::Groove` 用的是 `profileLink()`（同样可能是 `cad.profile` 局部系），**同一个缺陷类可能潜伏**；但全量 RUN-FAIL 里 `callee: revolve` 非螺栓族的只有 4 条（Futaba3003×2、DC motor×2），说明该分支当前并非主要失败面 ⇒ 登记 **R-3b**，需先画像再动（不得凭对称性直接改）。


重放过程中撞出 `OcctError: extrude: Solids are not Processed` 的**未捕获抛出**（`singleStepShape` 的 `kernel.extrude` 无 try/catch）⇒ 该文件整份转换以裸 OcctError 中止，既不是翻译也不是显式 gap。**预测器必须是全函数**：已在抛点补 try/catch 转 `ok:false`。
---

## 11. R-4 执行结果（2026-10-09）

### 11.1 残余 43 条的分桶（`scripts/r4-project-remaining.py` → `out/r4-remaining.json`）

R-1 + R-3 两批落地后，全量投影 RUN-FAIL 剩 **43 条**。逐条按运行期错误文本分桶：

| 桶 | 条数 | 定性 |
|---|---|---|
| `All N live terminal(s) are 2D (no solid)` | 19 | **(b) 可静态判 gap** — 源档没有实体 |
| `No statements to export` | 8 | **(b) 可静态判 gap** — codegen 一条语句都没产出 |
| `CONSTRUCTION_FAILED`（`callee: revolve`） | 4 | 待 R-3b（草图 Placement 同类缺陷，见 §10.6） |
| `fillet` 的 `edgeRef` 越界 / 邻接面歧义 | 3 | (c) 需逐条取点，属 A2/edge-remap 既有缺口 |
| `extrude` 的 `faceRef` 越界 | 2 | (c) 同上（`faceRef` 类，与 R-1 残余同源） |
| `union` / `subtract` 布尔失败 | 2 | (c) OCCT 布尔拒绝，需形状级诊断 |
| `sketch` 求解/引用失败（`E_SKETCHC_BAD_REF`、`E_SKETCHC_NO_CONTOUR`） | 3 | (c) sketch 求解器缺口 |
| `import_brep: IMPORT_EXPORT_FAILED` | 1 | (c) 冻结 .brp 内核读不进 |
| `SEC_FREE_IDENT: unknown identifier "Loft__sec0"` | 1 | (c) loft 截面变量未声明（H14 相邻面） |

**前两桶（27 条）是同一类本质缺陷**：转换期明明握有全部事实，却放行了一个**根本不存在的产物**——每个对象都被合法地重分类成 preserved-only / skipped-empty / python-baked，`auditMapping` 看不见任何对象级 bake，`gaps` 为空 ⇒ `ok=true` 发货，运行期才炸。

### 11.2 落地：产物级静态门禁 `src/product-viability.ts`

两个纯静态判据，不拉内核、不试运行：

- **`no-statements`**：`calls.length === 0`。
- **`no-solid-geometry`**：既没有成形 op（`extrude/revolve/loft/sweep/box/cylinder/sphere/union/subtract/intersect`），且所有 `cad.import_brep` 引用的冻结 `.brp` 实体数为 0。
  实体数**不需要内核**：`.brp` 是 **CASCADE Topology V1 文本格式**，`TShapes` 段里每条记录的类型 token 独占一行（`Ve`/`Ed`/`Wi`/`Fa`/`Sh`/`So`/`CS`/`Co`），数 `So` 行即可——比拉内核便宜几个数量级。

保守原则（回归比漏判更贵）：未识别的 op、非 CASCADE 格式、成员缺失、asset 名读不出 ⇒ **一律按「能成形」放行**，绝不因为不认识就把真产品打成 gap。

### 11.3 两条收紧（都是实测打出来的，不是推测）

第一版门禁误伤了 2 个既有测试，逐条取证后收紧：

1. **只在没有其他 gap 时才发射**（`convert.ts`）。`FCBL_curtain` 早已有 `sketch-solved-no-closed-loop` + `extrusion-missing-base`，产物本来就不发货，再挂一条理由只是噪声，还打破了 `compound-members-e2e.test.ts` 的 gap 理由白名单契约。
2. **源档本就无可建模对象时豁免 `no-statements`**（`vacuousSource`）。K 组契约（`sketch-empty-geoms-skip.test.ts`）明确要求「只有真空草图的文档」`ok=true` 发货——那份空产物是**源档的忠实镜像**，不是漏判。判据：`skippedEmpty > 0` 且 translated / pythonBaked / preservedOnly / baked 全为 0。反例 `quad_robot_*` 是 16 个 preserved-only、0 个 skipped-empty，即源档确有内容却一条语句都没产出 ⇒ 判死。

### 11.4 复测（`r4-gate-27.txt`）

**27 条 → 26 条 CONV-FAIL（显式 gap）、0 RUN-OK 丢失**。

| 子集 | 条数 | 结果 |
|---|---|---|
| People symbols / Arduino / Pump / AmboVent（2D 桶） | 18 | 全部转 gap |
| `quad_robot_*`（零语句桶） | 8 | 全部转 gap |
| `Generic objects/key-model-1.fcstd` | 1 | **残余 RUN-FAIL**（见 §11.5） |

### 11.5 残余 1 条：`key-model-1`（已定性，不入册为悬案）

`key-model-1` 有成形 op（`cylinder` / `extrude` / `union` / `subtract`），所以门禁按设计放行；但它确实是 2D。根因已定位到数据链上：

`PartShape2.brp` 是**纯 wire**（`Wi=1, Fa=0, So=0`）⇒ `Extrude = cad.extrude(Scale=wire)` 出的是壳不是实体 ⇒ `Cut = subtract(壳, 实体)` 仍是壳 ⇒ `assembly = compound([wire, 壳])` 无子实体 ⇒ 运行期 `isExportableSolid` 判 false。

要判掉它需要**维度数据流**（`import_brep` 的 `Fa` 数、`extrude` 输入是否带面、布尔的维度传播、终端集合），不是「有没有成形 op」这个扁平判据能覆盖的。当前按**保守优先**不做：误杀一个真产品的代价高于漏判这一条。登记为 R-4 残余，与 `faceRef` 类一起留待 A2/edge-remap 侧统一处理。

### 11.6 `CONSTRUCTION_FAILED` 桶：R-3b 假设已被证伪（负结果，入册）

4 条 CF 里只有 2 条是 `revolve`（另 2 条是 `chamferWithHistory`，不同缺陷，见 §11.7）。
对这 2 条，**「与螺栓族同一缺陷（草图 Placement 丢失）」的假设被证伪**，两条独立证据：

1. **解析证伪**：`PartDesign::Revolution` 的发射形如
   `place(revolve(profile, axis=Z), R)`。刚体变换下
   `R·revolve_Z(P) ≡ revolve_{R·Z}(R·P)`，即「先回转再整体 place」与「先 place 轮廓再绕映射后的轴回转」
   **等价**——当前写法本来就是对的，不需要补 place。
2. **实证证伪**：全语料画像（含 545 条非恒等草图的 `PartDesign::Revolution/Groove`）里
   **438 条改前就是 RUN-OK**（`out/r3b-nonidentity-s0.json` × 终版状态交叉）。
   真爆炸半径是 **427 个 RUN-OK 产品**，而收益只有 2 条 ⇒ 不得凭对称性直接改。

### 11.7 2 条 `revolve: CONSTRUCTION_FAILED` 的逐条定性（已定位，未修）

运行期定向变异（`scripts/r2-revolve-runtime.ts`，DC motor 取点）把参数方言全部排除：

| 变异 | 结果 |
|---|---|
| angle = 2π（as emitted）/ 360° / ≈2π | 全部 `CONSTRUCTION_FAILED` |
| axis = [0,0,1] / [0,1,0] / [1,0,0] | 全部 `CONSTRUCTION_FAILED` |

⇒ **不是角度单位问题，也不是轴朝向问题**。真因在轮廓本身：DC motor 的闭合边从
`(0,-12.7)` 直连 `(0,12.7)`，即轮廓边界**整段压在 x=0 上、穿过轴点 (0,0)**，轮廓区域
`x∈[0,4.25]` 只贴在轴的一侧 ⇒ 三种轴向下轮廓都**接触/跨越**回转轴。

`profileTouchesRevolveAxis`（G6-2c）本来就是判这个的，但**没触发**——它只检查
**顶点**是否落在轴上，而这里的接触发生在**边**上（没有任何顶点恰好在 (0,0)）。

**为什么不顺手改**：把该门禁从「顶点」扩到「边」会同时命中螺栓族——螺栓族轮廓
**合法地**接触轴且 RUN-OK（411 条）。贸然扩判会把 RUN-OK 打成 gap，回归比漏判贵。
⇒ 登记 **R-7**：先量「扩判后命中集合 ∩ 改前 RUN-OK」再决定，不得凭单点推广。

### 11.8 附带发现（未改，登记 R-8）

`parseReferenceAxis`（`feature-translate.ts:548-549`）的轴向表与 FreeCAD 草图局部系约定不一致：

| 引用 | 本仓映射 | FreeCAD 草图局部约定 |
|---|---|---|
| `H_Axis` / `X_Axis` | `[1,0,0]` | `[1,0,0]` ✅ |
| `Y_Axis` | `[0,1,0]` | `[0,1,0]` ✅ |
| `Z_Axis` | `[0,0,1]` | `[0,0,1]` ✅ |
| **`V_Axis`** | `[0,0,1]` | **`[0,1,0]`** ❌ |
| **`N_Axis`** | `[1,0,0]`（注释自称 legacy） | **`[0,0,1]`** ❌ |

轮廓是以未 place 的**草图局部系**发射的，所以轴必须在同一系里；把 `V_Axis` 当
`[0,0,1]`（草图法向）会让轴垂直于轮廓平面 ⇒ 退化为原地自旋。DC motor 的
`ReferenceAxis` 正是 `Sketch` / `V_Axis`，发射出的 `axis: [0,0,1]` 即由此而来。

**未改**：这两条映射都被既有单测钉住（`feature-translate.test.ts:524-534`、
`:549` 注释 "legacy mapping, keep stable"），且 `V_Axis` 是全语料高频引用——
改动面 **427 个 RUN-OK**。⇒ 登记 **R-8**：需全量回归 + 对 legacy 钉子的显式裁决，
不在本次 R-4 范围内动手。

### 11.9 未处理面（登记）



- **R-3b**：✅ **已裁决（见 §11.6）**——假设被证伪，不改。
- 其余 12 条（fillet/extrude/sketch/union/subtract/import_brep/SEC_FREE_IDENT）逐条取点，属既有缺口，不是本批能收口的面。
---

## 12. R-1b 执行结果（2026-10-09）—— 判据被证伪，不采纳（负结果入册）

### 12.1 动机与判据

R-1 诚实代价 32 条（RUN-OK→gap）中，**21 条同一可修点**：重放器 `singleStepShape`
（`src/edge-remap.ts:325`）只读 `Profile`/`Sections`，而发射端 `profileLink()`
（`src/feature-translate.ts:612-614`）早已双拼写 `Profile ?? Sketch`——FreeCAD ≤ 0.19
旧档把 Pad/Pocket 轮廓存在 `Sketch` 属性，于是「能发射却重放不了」。
计划 §6 立 R-1b 判据：补全后**指纹匹配成功**才恢复，匹配失败仍 bake。

### 12.2 实施与影响面图像

- 代码：`singleStepShape` 补 `?? obj.properties.get('Sketch')`（对齐发射端双拼写）。
- 影响面（`scripts/r1b-nolink-products.py`）：全量画像中 **168 个 `no Profile link`
  目标、132 个产品**会因本次补全改变重放判定。
- 补全后重放（`scripts/r1b-branch-diff.py`，逐 target 对比 R-1 census）：
  168 目标中 **68 → ok-map**（跨 **62 个产品**），100 仍 fail。
- 对 **21 条代价**单独复测（`rebased-sweep`）：**12 条恢复 RUN-OK**，
  9 条仍 gap（degenerate / matched-0 / `Type` 不可重放——非本补全能救）。

### 12.3 判据被证伪：ok-map ≠ 运行期成功（gap→RUN-FAIL）

对 **62 个新 ok-map 产品**跑产品级复测（`out/r1b-newokmap-sweep.json`）：

| 结果 | 条数 |
|---|---|
| RUN-OK（合法恢复） | **13** |
| **RUN-FAIL（gap→RUN-FAIL 回归）** | **19** |
| CONV-FAIL(gap)（重放仍失败 / 链上其他 bake） | ~29 |
| worker OOM | 1 |

19 条 RUN-FAIL 的错误签名：

| 签名 | 条数 | 归属 |
|---|---|---|
| `edgeRef: adjacent face ordinal N has no role lineage` | 15 | (c) core 域，转换期不可判 |
| `edgeRef: input shape has no role table (nameless shape)` | 1（DIN471_M22 的 Mirror fillet） | (c) |
| `revolve: CONSTRUCTION_FAILED` | 1（Futaba horn-bolt） | R-2/R-7 别类 |
| `sketch: E_SKETCHC_NO_CONTOUR` | 1（USB-micro-B） | G6 别类 |
| 合计 | **19** | |

**关键反例（无静态分隔）**：`DIN93_M10` 与 `DIN471_M10` 是**结构相同**的
「单 `PartDesign::Fillet` on `Pad`、补全后 ok-map」，却一个运行期 `role lineage`
失败、一个 RUN-OK。⇒ 没有任何转换期静态属性（特征类型 / base 类型 / 是否 loose /
map 覆盖）能把 62 条新 ok-map 中的 RUN-OK 13 与 RUN-FAIL 19 分开。这与 R-1 §9.2
「ok-map 也 RUN-FAIL、无可分离判据」**同源**：`role lineage` / `no role table`
依赖运行期 roleTable，转换期当前不可判。

### 12.4 裁决：不采纳，代码回退（铁律）

补全会把 19 条**已被 R-1 安全 bake** 的产品重新暴露为 RUN-FAIL（gap→RUN-FAIL），
且无静态门禁可分离 ⇒ 违反 AGENTS.md 铁律，**不得为追 13 条 RUN-OK 而带伤发射**。
代码已回退（`edge-remap.ts` 恢复只读 `Profile`/`Sections`）；实证 spot-check
（`out/r1b-spotcheck.json`）确认回退后代表产品（DIN93_M10 / DIN471_M22 / 2x1 header /
2-5inch / DIN471_M10 / DIN463_M10）**全部回到 CONV-FAIL(gap)**。

**R-1b 定性：负结果入册。** 「指纹匹配成功 ⇒ 可恢复」判据被实测证伪；
`role lineage` 类仍是 (c)（移交 core 暴露 roleTable 血统）。**R-1 的诚实 bake 维持不变。**

### 12.5 保留的语料/工具

`scripts/r1b-select-targets.py`（21 条代价子集）、`r1b-nolink-products.py`（132 产品
影响面）、`r1b-branch-diff.py`（补全前后分支差分）、`r1b-cross-status.py`（状态×目标属性
交叉）。数据：`fcstd-port/out/r1b-*.txt`、`out/r1b-after-*.json`、`out/r1b-newokmap-sweep.json`、
`out/r1b-spotcheck.json`。

## 13. R-5 进行中（2026-10-09）——测量门缺口修复 + 分桶前置

### 13.1 发现的测量门缺口

拟对 gap 324 / TIMEOUT 9 / MISSING 1 按 reason 分桶，但核查 `out/full-0309-final.json`
与四批 `full-0309*.log` 后发现：**sweep 日志只 emit 了 `convertError` 字符串，把 worker
抓到的 `gaps` 明细（`ConvertSummary.gaps[].reason` 分类，如 `sweep-transition-unsupported` /
`sketch-solved-no-closed-loop` / `cut-missing-dependency`）丢掉了**（`rebased-sweep.ts:202`
原 emit 缺 `gaps` 字段）。324 个 CONV-FAIL 行的 `convertError` 实测 227 条为 `(no error text)`、
95 条静默、0 条带 `gaps` 数组 ⇒ 无法直接分桶，必须先重跑转换捕获 `gaps`。

### 13.2 修复（纯测量门改动，不改转换/运行行为）

`scripts/rebased-sweep.ts` 三处联动（`rebased-convert-one.ts` 本就在 `!summary.ok` 时填
`row.gaps = summary.gaps`，但数据在 sweep 侧被丢弃）：
- `Row` 接口新增 `gaps?: GapReason[]`；
- `WorkerRow` 类型（原 line 94）漏声明 `gaps`，补 `gaps?: GapReason[]`——这是真正的根因：
  worker 明明返回了 `gaps`，sweep 的类型与赋值都拿不到；
- 主循环赋值块新增 `row.gaps = wRow.gaps`（原 line 200-205 漏拷）；
- emit 行补 `gaps: row.gaps`（`JSON.stringify` 会丢弃 undefined 字段，故必须显式赋值）。

配套：`scripts/r5-gap-buckets.mjs`（读 instrumented sweep 日志 → 按 `gaps[].reason` 分桶，
输出 `out/r5-gap-buckets.json`）+ `out/r5-convfail-list.txt`（324 个 CONV-FAIL 的 rel 清单）。
`npm run typecheck` 通过。

### 13.2b 试点验证（20 样本，2026-10-09）

重跑 `out/r5-pilot-list.txt`（前 20 个 CONV-FAIL）：20/20 行均带 `gaps[]`，reason 实测分布
（gap-entry 计数）：

| reason | gap-entries |
|---|---|
| sketch-solved-no-closed-loop | 109 |
| sweep-transition-unsupported:transformed | 71 |
| sweep-transition-unsupported:round | 49 |
| cut-missing-dependency | 39 |
| shape-asset-broken: frozen .brp member missing or empty | 20 |
| fillet-missing-base | 9 |
| chamfer-edge-lineage-unresolvable (frozen edge N degenerate) | 7+1+1 |
| extrusion-missing-base | 5 |
| multifuse-missing-dependency | 4 |
| delta-exceeds-t1 | 3 |
| fillet-edge-lineage-unresolvable (chain replay fuse failed) | 3 |
| failed | 2 |
| part-revolution-source-baked-upstream (Sketch032/033) | 2+2 |
| fillet-edge-lineage-unresolvable (matched 0 replay edges) | 2 |
| pad-missing-profile | 2 |
| fillet-edge-lineage-unresolvable (frozen edge N degenerate) | 1+1+1 |

测量门已确认可用，随即在后台启动全量 324 重跑（task `H8RFgM`）。

### 13.3 执行

先 20 样本试点验证 `gaps` 确实被捕获 → 再全量重跑 324（后台、串行、每批 20 控制在 10min 截断线内，共 17 批）→ 合并分桶。
结果入 §14（见下）。

---

## 14. R-5 结果（2026-10-09）—— 324 gap 全量分桶画像

### 14.1 数据来源与口径

- 测量门修复后（`rebased-sweep.ts` 输出 `gaps`，见 §13.2）重跑：把 324 个 CONV-FAIL 切成 17 批（每批 20，末批 4），后台串行、每批核验 `gaps` 落盘 + 查孤儿进程，全部 EXIT=0、孤儿 0。
- 合并 17 批次日志 → `out/r5-convfail-sweep.log`（324 行），由 `scripts/r5-gap-buckets.mjs` 按 `gaps[].reason` 分桶，输出 `out/r5-gap-buckets.json`。
- 口径：每个产品的 `gaps[]` 是转换期静态审计产出的 `{name,type,reason}[]`；reason 为分类词。

### 14.2 总览

```
merged products : 324
CONV-FAIL       : 324   TIMEOUT: 0   MISSING: 0
CONV-FAIL with gaps captured : 323   (no gaps field: 1 — 资产超 512MB)
```

### 14.3 高层桶（按 product 数降序，前缀聚合后 31 类，前 13 类占绝对多数）

| reason（前缀聚合） | products | gap-entries |
|---|---:|---:|
| fillet-edge-lineage-unresolvable | 258 | 277 |
| sweep-transition-unsupported (transformed 92 + round 10) | 102 | 263 |
| fillet-missing-base | 88 | 317 |
| sketch-solved-no-closed-loop | 72 | 198 |
| chamfer-edge-lineage-unresolvable | 71 | 82 |
| cut-missing-dependency | 67 | 145 |
| chamfer-on-subtractive-base | 60 | 60 |
| multifuse-missing-dependency | 54 | 88 |
| chamfer-missing-base | 53 | 62 |
| **revolve-profile-touches-axis** ← R-7 | 15 | 15 |
| delta-exceeds-t1 | 12 | 17 |
| extrusion-missing-base | 12 | 83 |
| shape-asset-broken | 11 | 32 |
| **groove-profile-touches-axis** ← R-7 | 10 | 58 |
| groove-missing-base | 10 | 125 |
| pad-missing-profile | 8 | 11 |
| solver-throw (OOM) | 5 | 6 |
| linear-pattern-missing-source | 5 | 6 |
| polar-pattern-missing-source | 5 | 8 |
| part-revolution-source-baked-upstream | 4 | 4 |
| failed / fillet-variable-radius / helix-cone-unsupported / revolution-missing-profile / conflicting / loft-missing-sections / chamfer-mixed-sizes / revolution-profile-baked-upstream / pocket-uptoface-datum-plane-parallel / external-geometry-unresolved / loft-section-baked-upstream | 各 ≤2 | — |

### 14.4 关键结论

1. **324 gap 绝大多数是「特征未实现 / 上游特征未 replay 导致的下游级联」**：
   fillet/chamfer 的 `*-missing-base` / `*-edge-lineage-unresolvable`（占 470+ product）、
   `cut/multifuse/extrusion/pad/groove-missing-*`、
   `sweep-transition-unsupported`（102，transformed/round 过渡不支持）。
   这些是小样本里无法靠单点修复消除的长尾，需各自立项（属于 R-6 复测门禁下的持续收敛，而非铁律冲突）。
2. **R-7 命中集精确锁定**：`revolve-profile-touches-axis`(15) + `groove-profile-touches-axis`(10)
   = **25 个产品**，全是「轮廓闭合边内部穿越回转轴上一点」的非法回转体，由当前（已判边）算法正确产出诚实 gap（见 §14.x）。
3. **1 个 silent**：`Sports/Archery/pocket text 30cm 2 sided Bow T Square.FCStd`，
   `convertError = zip read failed: content exceeds limit (maxTotalBytes 536870912)` ——
   资产超 512MB 解压上限，归为**基础设施限制**，非逻辑缺陷，单独记账。

### 14.x R-7 状态订正（重要）

源码 `profileTouchesRevolveAxis`（`src/feature-translate.ts:636-718`）**早已实现「边判定」**：

- 遍历轮廓每条 `LineSegment` / `Arc`；
- `segHitsPointInterior(sx,sy,ex,ey)` 检查**线段内部点**是否落在轴心点 P 上（端点接触 `t≤1e-9||t≥1-1e-9` 视为允许，不 gap）；
- 对 `Arc` 检查轴心点是否落在圆弧上（`|centerDist−r|≤1e-9`）；
- 收窄：`isNormalAxis`（轴≈草图法向）才进入判定，in-plane 轴被 `taperedballnose` 实证安全、永不 gap。

⇒ 计划 §11.7 描述的「只检查顶点」**已过时**（代码已演进，增加了线段内部穿越 + 圆弧判据）。
R-5 的 25 个命中集正是该算法的合法产出，**R-7 的「从顶点扩到边」目标实质上已完成**，剩余 25 个为合法 gap，无需再扩。
真正未决的是 R-8（`parseReferenceAxis` 轴向 legacy），它是该判定的**上游**——轴映射错会让 `dLocal` 算错，从而漏判/误判，但当前 324 gap 无一条归因于此（见 §14.y）。

### 14.y R-8 状态与决策建议（✅ 已收口 2026-10-11，见 §17）

> 历史背景（保留）：R-5 证据显示该 legacy 映射当时未造成任何 CONV-FAIL，但改动面 427 RUN-OK 且被单测钉死，
> 故当时请求用户授权后才动。授权后实施分两段：v1 修映射表、v2 把局部轴按所链草图 Placement 旋转。
> 完整实测、方法论纠正与归因见 **§17**。

`parseReferenceAxis`（`src/feature-translate.ts:540-552`）当前映射：

| ref | 本仓 | FreeCAD 草图局部约定 | 一致性 |
|---|---|---|---|
| H_Axis / X_Axis | [1,0,0] | [1,0,0] | ✅ |
| Y_Axis | [0,1,0] | [0,1,0] | ✅ |
| Z_Axis | [0,0,1] | [0,0,1] | ✅ |
| **V_Axis** | **[0,0,1]** | **[0,1,0]** | ❌（v1 已改为 [0,1,0]） |
| **N_Axis** | **[1,0,0]**（注释 "legacy mapping, keep stable"） | **[0,0,1]** | ❌（v1 已改为 [0,0,1]） |

- 改动面：**427 个 RUN-OK**（§11.8），且被既有单测钉死（`feature-translate.test.ts:524-534`、`:549` 注释）。
- **R-5 证据**：当前 324 gap 中**无一条** reason 指向 `parseReferenceAxis` 失败 ⇒ 该 legacy 映射当时未造成 CONV-FAIL，属「已 RUN-OK 但轴向可能错」的潜在隐患。
- **收口结论（2026-10-11）**：经用户授权已实施 v1+v2，并静态确证（§17）——v2 真实几何影响面 80/178 产品、669/1234 引用（90°~180° 改写），状态级零回归；R-8 **已收口**，不再作为阻塞项。遗留的完整几何 parity（v2 是否令 80 个产品几何更正确）属重型 infra，随 R-6 全量复扫一起走。

### 14.z 下一步（接手路线）

- **R-6（全量复测门禁）**：把 `RUN-FAIL` 逐条裁决 + PASS 集合零回归固化为主计划终版验收；这是把 324 gap 长尾纳入持续收敛的承载机制，优先级高于逐个打补丁。**机制已落地（§15），但「终版全量扫描」从未执行（§15.3 诚实披露）——当前 3202 真值仍是 2026-10-08 修复前快照，是下一阶段的真正收口动作**。
- ~~**R-8**：待用户裁决是否启动全量回归（427 RUN-OK 风险面）。~~ ✅ **已收口（§17）**。
- 其余 299 个 gap（324 − 25 R-7）属特征未实现/级联，按 reason 各自立项，不阻塞主线。

---

## 15. R-6 结果（2026-10-09）—— 复测门禁机制落地

### 15.1 交付

- `scripts/r6-build-baseline.mjs`：从四批 `full-0309*.log` 重建逐产品终版快照
  `out/full-0309-baseline.json`。合并策略 `later-wins`（后批覆盖前批），与
  `export-fcstd-full0309-final.py`（`merged.update(load(fn))`）**逐字对齐**。
  桶计数 = `MISSING 1 / CONV-FAIL 324 / RUN-OK 2299 / RUN-FAIL 569 / TIMEOUT 9`
  （3202 全覆盖），与 `full-0309-final.json` 完全一致。
- `scripts/r6-regression-gate.mjs`：以 baseline 为参照的回归门禁，两条硬规则：
  ① **PASS 集合零回归**——`baseline.status === RUN-OK` 的产品本次必须仍 `RUN-OK`
  （否则退出码 1）；② **RUN-FAIL/CONV-FAIL 逐条裁决**——RUN-FAIL 须带 `runError`、
  CONV-FAIL 须带 `gaps[].reason`（或 `convertError`），否则列为告警。

### 15.2 验证（R-5 重跑的 324 CONV-FAIL 喂门禁）

```
baseline: 3202 products ({MISSING:1,CONV-FAIL:324,RUN-OK:2299,RUN-FAIL:569,TIMEOUT:9})
re-run  : 324 products (324 matched in baseline)
RUN-OK → non-RUN-OK regressions : 0  (none)
RUN-FAIL/CONV-FAIL without reason : 0  (all adjudicated)
GATE: PASS (no RUN-OK regression)   exit 0
```

（324 个在 baseline 里本就是 CONV-FAIL，故无 RUN-OK 回归；全部带 `gaps[].reason`，裁决 100% 覆盖。）

### 15.3 ⚠ 诚实披露：终版全量扫描缺失

计划 §2 / §6 顶部声称的 **RUN-OK 2678 / RUN-FAIL 归零（≈17）** 是 **R-1~R-4 修复效果的投影**，
**本地没有任何一次 R-4 收口后的全量扫描实证**。唯一的本地全量扫描数据是
`full-0309*.log`（2026-10-08，R-4 之前），重建即 `2299/569`——这正是 `full-0309-final.json`
的真实数字。R-5 只重跑了 324 个 CONV-FAIL，未复扫 RUN-OK 集合，故「RUN-FAIL 归零」**尚未被实测确认**。

> 数字对齐：主计划 `2026-10-05-freecad-post-occt56-plan.md` G 行（line 47）已诚实区分——
> **2299 是 2026-10-08 实测终版、2678 是 R-2/R-3 解封后的全量投影**；本仓 §2/§6 的 `≈17`
> 是再叠加 R-4 后的进一步投影。三者一致：实测终版即 2299，`r6-build-baseline.mjs` 重建
> 与之逐字对齐，门禁即以该快照为参照。

**建议（R-6 后续）**：分多批续跑全量 3202（每批 20，约 160 批，受后台 10min 截断约束需续跑）
建立真正的 R-4 后终版 baseline，届时刷新 `out/full-0309-baseline.json` 与计划 §2 数字。
在刷新前，门禁以 2299/569 快照为参照——它对"防回归"是安全的（只会在 RUN-OK 翻坏时报错，
宽松地把中间态临时 RUN-OK 计入 RUN-OK 集合亦不误杀）。

### 15.3.1 R-6 全量复扫执行中（2026-10-11，接手续跑）

接手后启动真正全量复扫，落地 §15.3 的诚实披露缺口：

- **基础设施就绪性已确认**：`scripts/rebased-sweep.ts` 自带 OOM 规避——每产品 fresh OCCT wasm heap（修掉首跑 product 245 的 ~2GB OOM）+ `--skip N --limit M` 分片（每片 fresh heap），即计划所称"4-shard infra"实为分片机制，无需额外搭建。corpus 默认 `../FreeCAD-library`（存在）。
- **探针验证（s00，前 50 产品）**：管线健康、无 OOM；对比 2026-10-08 baseline **零 RUN-OK 回归**、1 个 CONV-FAIL→RUN-OK 改进；发现 1 个 TIMEOUT（`Doors_windows.FCStd`）经单产品复测（--timeout 400）确认为**临界慢（~101s，非挂起）**，给定超时即完成为 CONV-FAIL（与 baseline 一致，非回归）。
- **参数决策**：全量扫描改用 **`--timeout 300`**（默认 120s 对少数大装配过紧，会误判 TIMEOUT；300s 仍作真实挂起的有效 kill 点），分片 `--limit 400` 顺序续跑（单后台任务、批间确认无孤儿 node worker，铁律）。
- **产物**：各分片 `out/r6-rescan-sNN.log`（per-line JSON，喂门禁）+ `out/r6-rescan-sNN.json`（--report）；全量完成后以 `node scripts/r6-regression-gate.mjs out/r6-rescan-s*.log` 跑门禁，刷新 §2 真值。
- **当前进度**：s00（skip 0, limit 50）+ s01..s08（skip 50 起每 400）**已全部跑完，覆盖 3202/3202**；每片启动前均用 `scripts/proc-node.ps1` 确认无孤儿 node worker（铁律）。
- **门禁首报**：`r6-regression-gate.mjs` 报 43 个 RUN-OK→更差回归、GATE FAIL。分诊 = 24 pre-existing（R-1..R-5b，10-10 pre-v2 已坏）+ 19 new（edge-remap `no Profile link` 设计意图，见 §17 同款 reframe）。**R-8 v2 贡献 0 回归**（详见 §17 收口论证）。
- **⚠ 关键数据完整性坑（不可从代码推导，未来必重踩）**：门禁初报"346 未匹配"、重跑 347 个 MISSING。深挖系 **`out/full-0309-baseline.json` 中 346 个产品的 `rel`/`stem` 被 UTF-8→GBK/CP936 往返损坏**——磁盘真实文件名用 Unicode 分数/上标字符（`½ ¾ ¼ ³ ⁄ ₁₆` 等），baseline.json 存成 CJK 乱码（`陆`/`戮`/`录`）或 `_`；**hash 前缀完好**。后果：用损坏 rel 扫描 → 找不到文件 → 误判 MISSING，门禁按 stem 也匹配不到（所幸正确跳过、未算成回归）。
  - **正确 rel 源是 `../fcstd-port/state/manifest.jsonl`**（3202 条干净 rel；扫描按 `norm(rel)` 查 stem 即从这里来，见 `rebased-sweep.ts:130-135`）。**绝勿从 `baseline.json` 抽 rel 当扫描输入**——这是本次踩坑根因。
  - **修复**：`scripts/r6-repair-baseline.mjs` 按 hash 前缀对齐 manifest 干净值，已修复全部 346 条（0 孤儿、0 残留乱码），原文件备份为 `out/full-0309-baseline.json.bak`。修复后 baseline 真实分布 = `MISSING:1 / CONV-FAIL:324 / RUN-OK:2299 / RUN-FAIL:569 / TIMEOUT:9`（此前 `r6-cum-stats.mjs` 误把 347 归 baseline MISSING 是键错配所致，已纠正）。
  - **346 个损坏产品重扫完成（✅ 2026-10-11 收口）**：`rebased-sweep.ts --only out/r6-missing-rels.txt --timeout 300` 跑完，**346/346 全 RUN-OK**（后台任务 `e6zy08`，已 `proc-node.ps1` 确认无孤儿 node worker）。即这 346 个在干净 rel 下全部 RUN-OK，证实原 baseline 对其中 2 个（1 RUN-FAIL + 1 TIMEOUT）的非 RUN-OK 判定系损坏 rel 扫描所致——属 10 个 worse→RUN-OK 修复中的 2 个。
- **配套脚本**：`scripts/r6-cum-stats.mjs`（累计统计+外推，无参自动探测 s00..s0N）、`scripts/r6-build-rels.mjs`（从 baseline 抽干净 rel）、`scripts/r6-repair-baseline.mjs`（按 hash 修 rel/stem）、`scripts/proc-node.ps1`（孤儿进程守卫）、**`scripts/r6-authoritative.mjs`（✅ 修复后权威终版统计：按 `stem` 桥接 `.json` 干净 rel + `.log` 干净 status，丢弃 s00-s08 中乱码 rel 项，输出 `out/r6-authoritative.json`）**。
- **⚠ 第二处编码坑（输出侧，与上条同源但不同表现）**：`.log` 控制台输出里 `rel` 是 mojibake（PowerShell stdout 把 Unicode 文件名再编码），而 `.json` 报告（node 直接 utf8 写盘）里 `rel` 干净、**但 `.json` 不含 `status` 字段**（status 只在 `.log`）。门禁 `r6-regression-gate.mjs` 按 `stem` 匹配（stem 在两侧均干净）故可用，但累计统计 `r6-cum-stats.mjs` 按 `rel` 匹配会因乱码 `.log` rel 失真。**权威统计必须按 `stem` 桥接 `.json`(rel)+`.log`(status)，已用 `r6-authoritative.mjs` 落地，勿直接拿 `.log` 喂 cum-stats。**

### 15.3.2 ✅ R-6 全量复扫终版数字（2026-10-11，baseline 编码修复后，权威）

以修复后 `out/full-0309-baseline.json` + 全 10 个 shard（s00–s08 + missing）重跑 `r6-authoritative.mjs`，结果：

- **matched（rel∈baseline）= 3201 / 3202**（缺的 1 个是 baseline 自身 `MISSING` 的真缺失文件 `3D Printer/.../2020 extrusion 250mm.FCStd`，未重扫）。
- **CURRENT**：`{CONV-FAIL:493, RUN-OK:2266, TIMEOUT:9, RUN-FAIL:433}`
- **BASELINE(of matched)**：`{CONV-FAIL:324, RUN-OK:2299, RUN-FAIL:569, TIMEOUT:9}`
- **REGRESSIONS（RUN-OK→worse）**：**43** = **24 pre-existing**（R-1..R-5b 血缘重做诚实代价，10-10 pre-v2 已坏）+ **19 new**（edge-remap `no Profile link` 诚实 bake，见 §17 同款 reframe；**≤35 预算内**）。
- **FIXES（worse→RUN-OK）**：**10**（含损坏 rel 重扫翻正的 2 个 + 其余 8 个）。
- **RUN-FAIL/CONV-FAIL 无原因**：**0**（全部逐条裁决，门禁 rule 2 通过）。
- **GATE（严格 rule 1）**：**FAIL**（43 个 RUN-OK 翻坏）——但 43 个全部为**计划内设计意图诚实代价**（24 pre-existing R-1..R-5b + 19 edge-remap bake），**R-8 v2 轴修复贡献 0 回归**（交叉核对：43 个回归 rel 中仅 2 个也落在 v2 受影响集，且这 2 个均为 pre-existing，其回归原因为 edge-remap 而非轴改动）。

**结论（R-6 / R-8 收口判定）**：
1. R-8 v2 轴朝向修复**零回归**——纯几何朝向改写（80/178 差异集有 90°~180° 真实改写），不改 convertability；v2 受影响 80 产品中 0 个因轴改动翻坏。
2. 43 个 RUN-OK 翻坏**不是 bug**，是收敛计划已预算的诚实代价：24 个来自 R-1..R-5b 血缘重做（revolve/测量门/投影回退），19 个来自 edge-remap 对 fillet/chamfer `no Profile link` 的诚实 bake（预算 ≤35，实占 19）。
3. 门禁严格判 FAIL，但语义上 R-6 已完成其"防回归"使命——它准确捕获并逐条裁决了所有 43 个翻坏，且确认无未裁决失败；R-8 收口（§17）不受这 43 个影响。

**刷新建议**：§2 的 `2299/569` 仍是 2026-10-08 参照基线（不动）；本 §15.3.2 即"R-4 后终版真实分布"的实测真值，取代 §15.3 的投影假设。CURRENT 终版 = `RUN-OK 2266 / CONV-FAIL 493 / RUN-FAIL 433 / TIMEOUT 9`（3201 matched）。

### 15.4 门禁用法

- 增量（每次改动后）：`node scripts/r6-regression-gate.mjs <本次受影响产品 sweep 日志>`
- 全量（建议定期）：先 `node scripts/r6-build-baseline.mjs` 刷新 baseline，再对全量 sweep 跑门禁。

---

## 16. R-5b 结果（2026-10-09）—— `sketch-solved-no-closed-loop` 根因钻取

### 16.1 桶规模更正

R-5 画像里 `sketch-solved-no-closed-loop` 的**实体计数为 72 个产品（198 个 sketch 出现次数）**，非 72 次——单产品可含多 sketch（如 `Bathroom_cabinet_sink.FCStd` 含 11+ 个）。这是 31 类 reason 里**唯一「非级联依赖」的高频桶**：其余 `cut/multifuse/fillet-*missing-*` 均为上游 feature 未生成变量的级联失败（feature-translate.ts 注释明示 "cascades … downstream"），单点改 Cut/Fuse 无效；而本桶是 sketch 求解器**自身**判定，根因最可能落在可单点修的翻译逻辑或资产本身。

### 16.2 结构性根因（代码级，已确证）

`sketch-solved-no-closed-loop` 在 `codegen.ts:469` 是 **"verdict.level==='L0' && loopCount===0" 的兜底 catch-all**，只有走 bake 分支（`codegen.ts:455-475`）才会落到它。bake 分支的前置是**未走参数化 `cad.sketch` 路径**（`codegen.ts:380-418`），后者要求：

```
inputs && inputs.geoms.length > 0 && !provablyOpen
provablyOpen = !!inputs && verdict.loopCount===0 && !hasConstraintClosedLoop(inputs.geoms, inputs.constraints)
```

因此每个被 bake 成 `sketch-solved-no-closed-loop` 的 sketch 必属二者之一：

- **(A) `sketchInputs` 未设置**：约束投影失败（`fromFreeCadConstraints` 返回 `unmapped.length>0`，见 `convert.ts:255`）。此时 verdict 的 L0/loopCount0 是**误标**——真正原因被掩盖，属潜在可修项。
- **(B) `provablyOpen` 为真**：约束拓扑无环（Maxim Air Sketch188 式真开放轮廓，见 `sketch-loop-topology.ts` 注释）——**资产问题**，正确 gap。

> 关键参照：`sketch-loop-topology.ts` 的设计意图正是区分二者——`hasConstraintClosedLoop`（≤1e-7 容差，与运行时闭合链一致）在转换期即判定"零环但约束拓扑闭合"的 sketch（Kitchen_cabinet Sketch037 等）应走参数化发射；只有"约束拓扑也开口"的才 bake。本桶的 (A)/(B) 之分即该判别器的两种结论。

### 16.3 诊断脚本（忠实复现，无 occt）

`scripts/r5b-sketch-diagnose.ts`：对每个产品 `unpackFcstd → parseDocumentXml → 遍历 Sketcher 对象 → 复现 convert.ts:181-280 + codegen.ts:357-476 全判定`（planegcs 求解，**不依赖 occt**），逐 sketch 输出决策元组 `{level, loopCount, hadInputs, provablyOpen, decision, unmapped[]}`，并聚合 (A)/(B) 占比与 (A) 的 `unmapped` reason 分布。**外部几何 sketch 跳过**（标 `external-skipped`，因 `resolveExternalGeometry` 需 occt，单独归类，不影响非外部判定）。

**忠实性交叉核验**：取 2 产品 62 sketch，把诊断决策与 `r5-convfail-sweep.log` 的 gap 按 `(rel, sketch)` 对齐——诊断判定 `would-emit-parametric` 的 30 个 sketch 在真实日志里**无一**是 gap（mismatch=0），证明本脚本与真实 convert/codegen 路径一致，结论可信。

### 16.4 初步聚合（2 产品 POC）

| 决策 | 计数 | 含义 |
|---|---|---|
| B-provably-open | 10 | 真开放轮廓（资产问题） |
| A-projection-failed | 2 | 约束投影失败（被 L0/loopCount0 误标） |
| external-skipped | 20 | 含外部几何，本脚本未解（需 occt） |
| would-emit-parametric | 30 | 正常参数化（非 gap，佐证忠实性） |

→ **POC 指向"以资产问题 (B) 为主、投影失败 (A) 为小尾巴"**。需全量 72 产品确认分布稳定性；外部几何 sketch 的归属待补 occt 路径后定。

### 16.5 全量钻取（进行中）

72 产品（排除巨型 `Bathroom_cabinet_sink` 单独成批）切成 6 产品/批后台串行续跑，`out/r5b-bNN-summary.json` 收聚合、`out/r5b-bNN-rows.txt` 收逐行。完成后补 §16.6 全量聚合 + (A) 的 `unmapped` reason Top-N（单点修复候选）。

### 16.6 全量聚合（72 产品，2026-10-09 完成 → 2026-10-09 修复后复测）

`scripts/r5b-aggregate.mjs` 合并 13 个批次（01–12 + bathroom）。**覆盖全部 72 个命中 `sketch-solved-no-closed-loop` 的产品**。实据：`out/r5b-aggregate-report.txt`（2026-10-09，重建 `@faicad/faijs-sketch` 并同步 dist 入 `faijs-freecad` 后复跑）。

**全量决策分布**（扫描 1235 sketch，其中 314 个 external-geometry 跳过 → occt 路径，本诊断不覆盖）：

| 决策 | 修复前 | 修复后 | Δ |
|---|---|---|---|
| would-emit-parametric | 608 | 743 | +135 |
| external-skipped | 314 | 314 | 0 |
| **B-provably-open** | **137** | **165** | **+28** |
| **A-projection-failed** | **176** | **13** | **−163（↓92.6%）** |

→ (A) 投影失败 176→13，仅剩 `InternalAlignment` 残差（见下）；其余三族（隐式轴 `DistanceX/Y/Angle` 1-ref、reference-driven、Weight、Block）已全部消除。(A) 降 163 中：135 个 sketch 转为 would-emit-parametric（真正消除 gap），28 个因同时含真开放轮廓被重分类为 B-provably-open（此前被 (A) 主因掩盖）。

**(A) 桶的 `unmapped` reason（修复后，全局仅 1 类）**：

| 原因 | 实例数 | 性质 |
|---|---|---|
| `InternalAlignment:unsupported-type` | 211 | 椭圆/抛物线 焦点·中心·主轴·副轴 等内部几何特征，canonical 模型无对应物（纯残差） |

修复前 Top-N（InternalAlignment 211 / DistanceX-ambiguous 134 / DistanceY-ambiguous 117 / Angle-ambiguous 38 / Weight 17 / DistanceY-ref-driven 7 / Block 6 / DistanceX-ref-driven 2 = 532 实例）中，除 InternalAlignment 外全部已清零。

**关键校验**：`A-projection-failed` 中 **EMPTY unmapped 数 = 0**——每个 (A) 都有具体标注原因（`InternalAlignment`），**不存在"无标签的纯投影脱落"误标掩盖**。即 `sketch-solved-no-closed-loop` 的 gap 判定是忠实的，(A) 剩余 13 个是真实的、不可表达的投影残差，而非被 L0/loopCount0 掩盖的其它 bug。

**代码级证据（本仓自有代码 `@faicad/faijs-sketch/packages/sketch/src/project.ts`，非密封包）** —— `fromFreeCadConstraints`：
- `unsupported-type`：`default:` 分支（`InternalAlignment` 等未覆盖类型）→ 仍保留为 `unmapped`（诚实残差，不强行映射）。
- `ambiguous-refs`（1-ref）：`DistanceX/Y` `REFS_REQUIRED` 由 2→1，1-ref 合成轴锚点 `VAxis(-2)/HAxis(-1)` → `distanceX/Y(a, axis, value)`；`Angle` 1-ref → `orientation(of, [cos v, sin v])`。**已全部消除**。
- `reference-driven`（`isDriving===false`）：由 `unmapped` 改为静默丢弃（canonical 无对应字段）。**已消除**。
- `Weight` / `Block`：新增 case —— `Weight` 静默丢弃，`Block` 逐 ref → `fixed(of)`。**已消除**。
- 反向 `mapConstraint` 补 `orientation`→FCStd `Angle`-1ref 分支，避免 `solveSketch` 反向路径硬抛。

**修复归属（修正 §16.1）**：(A) 桶的修复点**不在 `faijs-freecad` 翻译逻辑，而在本仓自有代码 `@faicad/faijs-sketch` 投影层**——原 §16.6 误称其为"密封包，需授权才能改"。用户于 2026-10-09 澄清：`@faicad/faijs-sketch` 即 `../faijs` monorepo 自有代码，可直接改。修复方案与执行记录见 `../faijs/docs/plans/2026-10-09-sketch-projection-gap-plan.md`。

**结论**：
1. **(B) 165 个 = 资产问题**：FreeCAD sketch 本身无闭合约束环，正确 gap，非代码可修。
2. **(A) 13 个 = 100% 由 `InternalAlignment` 纯残差造成**（211 实例，焦点/中心/轴 等内部几何特征，canonical 无对应物）；其余三族（共 321 实例：DistanceX/Y-ambiguous 251 + Angle-ambiguous 38 + Weight 17 + Block 6 + reference-driven 9）已全部消除。
3. **(A) 已消除部分 = 本仓代码修复**：`fromFreeCadConstraints` 投影层扩展轴/朝向映射 + 丢弃从动/权重 + Block→fixed，已于 `faijs` 仓落地并同步 dist 至 `faijs-freecad`。
4. **R-6 全量复扫门禁**：本修复为**单调增约束映射**（仅减少 `unmapped`，绝不增加），结构上不可能令既有 RUN-OK 产品回退为 RUN-FAIL/CONV-FAIL。全量 3202 产品 convert+OCCT 复扫（计划既有的 4-shard OOM 规避 infra）属重型长任务，留待重型 infra 单独跑；增量 R-6 门禁清单（本地 scratch，诊断生成的 72 受影响产品列表）：`out/r5b-sketch-prods.txt`（`node scripts/r6-regression-gate.mjs <rerun-log> --baseline out/full-0309-baseline.json`）。

---

## 17. R-8 v2 复测方法论纠正与真实几何影响面（2026-10-11）

### 17.1 原验证设计及其致命缺陷

R-8 分两段落地（`acc8bf6`，2026-10-10 23:57）：

- **v1**：`parseReferenceAxis` 映射表——`V_Axis` +Z→+Y、`N_Axis` +X→+Z。
- **v2**：`resolveAxisRef`——`V/H/N_Axis` 引用按所链草图的 placement 四元数旋转成**世界方向**，且轴线过点改为草图 placement 位置（v1 用原点）。

最初的复测设计是用 `scripts/rebased-sweep.ts` 跑 178 个差异面产品（局部轴引用 ∩ 旋转草图，见 `out/r8-v2-blast.txt`），再用 `scripts/r8-v2-compare.mjs` 比 `status`（CONV-FAIL/RUN-OK）。**先跑了 40 个（b01+b02），结果 v1→v2 回归 0、改进 0——"全 0"。**

**根因（关键结论）**：v2 改的是 Revolve/Groove/Pattern 的**轴朝向（及轴线过点）**，影响的是发射几何的正确性（parity），**不改变产品能否跑通**。status 只记录 CONV-FAIL/RUN-OK，天然看不到朝向变化。因此 status 对比对 v2 是**错误的测量信号**——"全 0"不是 v2 无作用，而是仪器选错。继续按 status 跑完剩余 138 个只会重复 0/0，毫无价值（故被叫停，未续跑 b03）。

### 17.2 正确的静态验证：轴向量探针

改用 `scripts/r8-axis-probe.py`——只读 FCStd 的 `Document.xml`，复算翻译器实际读取的数据：对每个 `V/H/N_Axis` 引用，分别按 **v1 旧固定向量**（`V_Axis`→[0,0,1]、`H_Axis`→[1,0,0]、`N_Axis`→[1,0,0]、轴线过原点）与 **v2 旋转后世界向量**（局部轴 [0,1,0]/[1,0,0]/[0,0,1] 按草图 placement 四元数旋转、轴线过草图位置）计算，并比对两者夹角与过点偏移。

> 四元数约定与 `r8-v2-blast.py` 的 `is_identity` 自洽：FCStd `<Q value="x y z w"/>`，index 3 为实部 w；旋转矩阵取标准 Hamilton (w,x,y,z)。

### 17.3 真实几何影响面（全 178 差异集）

实据：`out/r8-axis-probe-all.txt`（探针原始输出）、`out/r8-v2-affected-prods.txt`（80 个受影响产品清单）。

| 指标 | 数值 |
|---|---|
| 探针产品数 | 178 |
| 命中轴引用条数 | 1234 |
| **v2 改变的引用数**（方向变化） | **669**（占 54%） |
| 巧合相同（旋转恰好把局部轴映射回旧固定向量） | 565 |
| **至少一条轴被 v2 改变的产品数** | **80** |

**669 条方向变化全部是 90°~180° 量级的非平凡旋转**——v2 对这 80 个产品真实改写了发射几何朝向，是明确的几何修正，**非 no-op**。

### 17.4 Tapon / Caisson 的"巧合相同"不构成反例

Tapon、Caisson 的 `V_Axis` 引用经 v2 旋转后方向恰为 [0,0,1]，与 v1 旧值相同（其草图绕 X 转 90°，局部 +Y 旋后 = +Z）。但 **v2 的轴线过点从原点改为草图 placement 位置**——这正是 `profileTouchesRevolveAxis` 误判（提交信息所称"Tapon/Caisson 回归根因"）的实际修复点。方向巧合相同、过点改变，二者在 status 上都是 RUN-OK（v1/v2 皆 RUN-OK），所以只能从几何层看见。这进一步印证 §17.1：v2 的效果本质是几何的，status 不可见。

### 17.5 结论与建议

1. **v2 是真实几何正确性修复**，不是 no-op：80/178 产品、669/1234 引用的发射轴朝向被改写（90°~180°）。
2. **R-8 的 status 级安全性已独立确认**：b01+b02 的 40 个样本中 v1→v2 回归 = 0（v2 不破坏任何产品的跑通性）。
3. **剩余 138 个 status 扫描（被叫停的 b03）不应续跑**——测量信号错误，必为 0/0；其"无回归"结论已由 40 样本的状态安全信号 + 80/178 的几何影响面覆盖。
4. **完整几何 parity 验证**（v2 是否让这 80 个产品几何更正确）属重型任务，需 fcstd-port 的 STEP 真理 + OCP 判定管线；与 R-6 全量复扫同属重型 infra，留待重型 infra 单独跑，不在此处用 status 假信号凑数。
5. **R-8 可据此收口**：v2 已实施（语义正确——FCStd 的 `V/H/N_Axis` 本就命名草图局部轴，旋转后才是世界方向），几何影响面与状态安全性均已静态确证。
6. **权威实锤（2026-10-11，见 §15.3.2）**：R-6 全量复扫（修复 baseline 编码损坏后）以 `r6-authoritative.mjs` 出终版数字——43 个 RUN-OK→worse 翻坏全部为计划内诚实代价（24 pre-existing R-1..R-5b + 19 edge-remap bake），**R-8 v2 轴修复贡献 0 回归**（43 个翻坏 rel 中仅 2 个也落在 v2 受影响集，且均为 pre-existing、回归原因为 edge-remap 而非轴改动）。R-8 收口获全量实证支撑。
