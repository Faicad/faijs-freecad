# 全量 FCStd → faijs 转换：调研结论与开发计划

- 日期：2026-12-18
- 归属：`C:\my\Faicad\faijs-freecad`（读层 + 转换层），协作方 `../faijs`（内核 API）、`../fcstd-port`（语料、批量驱动、parity 判据）
- 文档性质：**调研结论 + 开发计划**。本仓源码在本轮未改动；计划内的政策变更（§1）需按流程评审后实施
- 前置文档：`2026-12-17-faijs-050-upgrade-audit.md`（0.50.x 升级审计，本文承接其 §5「可换代的新能力」与 §9.1 语料点跑）
- 语料：本机 `C:\git\F-CAD\FreeCAD-library`（实测 2,706 个 `.FCStd`），经 `FAIJS_FCSTD_CORPUS` 注入，见 README 与上文 §9.1

---

## 0. 结论摘要

一句话：**主干已经能用，但「自动转换完成度」目前不能再用旧 parity 数字描述；实测显示瓶颈从「转换器写不对」变成了「政策支持面不够 + 少量确定性缺陷」。**

- 典型样本（24 件，刻意选难）端到端 RUN-OK 10 件；语料头部前 200 件 convert OK 29 件、RUN-OK 12 件。两个数字差距主要来自**样本选择偏差**，头部切片集中在复杂装配目录，不代表全库。
- 转换失败的最大单一原因不是 bug，而是 **L3 冻结加载门禁**：前 200 件中 135 件命中 `brep-dependency(L3)`（纯 L3 97、L3+其他 38）。按用户新目标，这一层将从「一律非法」改为「确认无法支持时的最后手段」（§1、§5）。
- 另有 **3 类确定性缺陷**可在小改动内消除（§4）： primitives 的 `centered:false`、PolarPattern 步距语义、profile legacy 圆弧端点契约；以及 1 处仍存在的双重 `cad.place` 帧缺陷。
- 仓库自带测试在注入语料后 **16/562 失败**（§3.3），失败面与上两条互相印证。

---

## 1. 目标与政策变更（用户裁决）

用户原话（2026-12-18）：

> 我的目标是支持所有的 fcstd 到 faijs 的转换。只有确认无法支持的部分，才使用 cad.import_brep。能够让 faijs 加 api 或者其他方式支持的都要支持。

这与现行 `AGENTS.md` §1.2 的「L3 冻结加载：非法」直接冲突。本计划采纳用户裁决，政策改为**四级优先 + 认证退出**：

1. **L1 结构参数化**（首选）：直接发射等价 faijs 构造语句，覆盖率按此计。
2. **L2 解析重建**：从落盘几何读出解析参数重发，标 `parametricLevel:'rebuilt'`，不计 L1 覆盖率（沿用现行定义）。
3. **L3-API 扩展**（新增一级）：现有 faijs 算子表达不了、但**内核可以合理支持**的语义（如某类样条、某类扫掠脊线、某类阵列角度语义），走 **faijs 加 API / 内核改造**解决——不允许因为「现在没有 API」就退回冻结加载。
4. **L3′ 冻结加载**（最后手段）：仅当某对象**确认无法支持**时使用 `cad.import_brep`，且必须满足 §5.2 的认证与登记要求。

不变的红线：`AGENTS.md` 最高铁律「禁止运行期尝试，一切结论静态提前可知」**继续有效**——L3′ 是转换期的静态决策与显式登记，不是运行期 try/catch 兜底。「确认无法支持」必须是静态结论，而不是「先跑炸了再说」。

---

## 2. 调研方法（2026-12-18 实跑）

三组独立实证，均使用**当前 src + `@faicad/faijs` 0.50.2**，未引用任何历史 parity 数字：

- **A. 典型样本 24 件**：逐件 `convertFcstdFile` → 打开 `.fai.zip` → `cliCheck` → `cliRun` 导出 STEP。
- **B. 批量切片 200 件**：按普查顺序取前 200（3 并发、独立子进程），记录 convert/run 判定、缺口原因、发射面统计。
- **C. 仓库测试全量**：设 `FAIJS_FCSTD_CORPUS` 后 `vitest run`，562 用例。

辅助数据：全库对象类型普查（2,706 件，记录每件的类型直方图）；对 38 个成功转换件取出实际发射源码，逐条比对 faijs 0.50.2 参数契约。

---

## 3. 当前真实进度

### 3.1 成功面（已实测可用）

典型样本 RUN-OK 10/24：tire、PF15_dock、SK431_2、Perfil_R_5853、rivet-2、Concrete block、ink、Half concrete block、Assembly、Insert_GND。批量切片 convert OK 29/200、RUN-OK 12/200。

可正确发射并运行的特征面包括：Pad / Pocket / Revolution / Groove / Sweep / Loft / LinearPattern / Mirror / MultiFuse / Compound / expression 引用 / 多模块装配。单元层健康：`feature-translate` 144、`codegen` 62、`brep-analytic` 26 等用例全绿；`parametric-purity` 的拒绝逻辑本身按设计工作（成功件里 `import_brep` 计数为 0）。

### 3.2 失败面：批量切片缺口归因（171 个 convert 失败文件的互斥分类）

| 原因族 | 命中文件数 | 性质 | 处置方向 |
| --- | ---: | --- | --- |
| `brep-dependency(L3)` 纯 | 97 | 政策拦截 | §5 改为认证制 + §6 补能力 |
| `brep-dependency(L3)` + 其他 | 38 | 政策 + 能力叠加 | 同上，硬骨头逐案 |
| edge-lineage-unresolvable | 45 | 能力缺口 | §6.2 |
| sketch-solved-no-closed-loop | 29 | 能力缺口 | §6.1 |
| fillet/chamfer-missing-base | 24 | 能力缺口 | §6.2 |
| 特征 missing-dependency（pad/pocket/cut/multifuse/groove/revolution） | 17 | 能力缺口 | §6.3 |
| sweep/revolution spine·profile baked-upstream | 12 | 能力缺口 | §6.4 |
| chamfer-on-subtractive-base | 6 | 能力缺口 | §6.2 |
| solver-throw / OOM | 5 | 稳定性 | §6.6 |
| delta-exceeds-t1 / 未分类 / emit-chain | 6 | 零散 | 逐案 |

说明：另有多件 convert OK 但运行时报「All terminals are 2D (no solid)」——经核对是 People symbols 一类**纯 2D 符号件**，转换器产出正确、导出层按契约拒绝把 2D 当 3D 零件导出，**不算缺陷**。

### 3.3 测试层失败清单（16 红，与上面互证）

- **双重帧缺陷（4）**：`c3-sketch-frame-e2e` 2 个 + `i-group-frame-e2e` 2 个。Winch Roll-Vertical 发射出多余 `cad.place(Sketch00x, position:[0,0,10/72])`，STL zMax=144（真值 82）。
- **L3 门禁拦下（9）**：`n2-loft-module-import` 2、`draft-chain` 3、`draft-parametric` 4——均为 `brep-dependency: cad.import_brep emitted`。
- **profile 圆弧契约（1）**：`draft-analytic` Sprocket 报 `E_PROFILE_ARC_INCONSISTENT`。
- **sweep 体积守卫（1）**：`n3-sweep-emission` polyline 脊线扫掠被新校验拒绝。
- **草图空几何（1）**：`sketch-empty-geoms-skip` 因 `ok=false` 转红（同样是 L3 拦截）。

### 3.4 全库对象暴露面（普查 2,706 件）

`Sketcher::SketchObject` 2,168 件、`PartDesign::Pocket` 1,054、`PartDesign::Pad` 717、`Part::Cylinder` 442、`Part::Revolution` 417、`PartDesign::Fillet` 155、`PartDesign::PolarPattern` 143、`Part::MultiFuse` 74、`Part::Cut` 79、`PartDesign::Chamfer` 69、`Part::Sweep` 52、`Part::Box` 29、`Part::Loft` 18、`PartDesign::MultiTransform` 10、含 Draft 对象 8。优先级按「暴露面 × 缺口命中率」排序，见 §6。

---

## 4. P0：确定性缺陷（小改动，立即修）

以下三项在 38 个成功件的发射源码中得到直接证据，均属**转换期可静态修正**，不涉及运行期兜底。

### 4.1 primitives 发射已删除参数 `centered:false`

- 位置：`src/feature-translate.ts:1628`（`Part::Box`）、`:1655`（`Part::Cylinder`）
- 证据：faijs 0.50.2 的 `rejectAlignParams` 只接受 `at` 作为 legacyKey，`centered`/`align` 一律抛 `E_ARGS_REMOVED`。实测中招：IKEA_Lack_550_550_450（box×5）、Viewfinder.FCStd（cylinder×2）；其余 36 个成功件无此参数。
- 修法：删除这两个字段（FCStd 的 Box/Cylinder 角点在 Placement，已由 `at` 表达）。
- 回归：以这两件为夹具，断言发射源码不含 `centered`。

### 4.2 PolarPattern 把「总角度」当「步距」

- 位置：`src/feature-translate.ts` PolarPattern 分支，`literals: [axisInfo.axis, occ, angle]`
- 契约：faijs 0.50.x `circularPattern(shape, axis, count, angleStep = 360/count)`，第 4 参是**相邻两份夹角**，且 `count > 1` 时要求 `|angleStep| < 360`
- **精确语义（已核对 FreeCAD main 源码 `Part::PolarPatternExtension::calculateTransformations`）**：FreeCAD `Angle` 是首尾实例张开的**总角**，步距按是否整周分叉：
  - `|Angle − 360| < Precision::Confusion()` ⇒ `step = Angle / Occurrences`（两份 360° 应相隔 180°）；
  - 否则 ⇒ `step = Angle / (Occurrences − 1)`（首末实例各在一端）。
  - 另有 `Mode=Spacing`（枚举 1）口径：步距直接取 `Offset`。
- 证据：语料普查（全库扫描 Document.xml）显示真实件同时含两种形态——360°（DN15 occ4、Sprocket z21 occ21、KFL08 occ7…）与**非整周**（Beam coupling 90°/occ2、Profile 180°/occ3、OpenLung Flapper 24°/occ4）。计划原稿的 `angle/occ` 对非整周是错的（24°/occ4 会得 6°，真值 8°），故实现按源码公式分支。
- 修法：按上式计算 step；`Mode=Spacing` 读 `Offset`（读不到则显式 bake `polar-pattern-spacing-mode-missing-offset`，不猜）。
- 回归：`feature-translate.test.ts` 四个用例（整周 360/4→90、非整周 180/3→90 与 24/4→8、Spacing→Offset、Spacing 缺 Offset→bake）；新增 `polar-pattern-step-e2e.test.ts` 用 DN15 与 Sprocket z21 真实件断言发射语句的 count/step，并对所有 circularPattern 调用加 `|step|<360` 不变量。

### 4.3 profile 圆弧：legacy 角度槽在度读边界被数值启发式误判 + 结点量化缝隙（两层根因）

**第一层 · 角度槽误判（原 `E_PROFILE_ARC_INCONSISTENT`）**

- 契约（**历史记录：faijs 0.50.x 口径，已被 0.51/0.52 默认弧度 + `DEGREE(x)` / `RADIAN(x)` 调用形式取代**）：faijs 0.50.x 的 `angleSlotToRadians(v)` 只用**数值启发式** `isRadianByValue`（`0<|v|<2π` 且第 3 位小数起非零 ⇒ 判定为弧度原样返回，否则按度转弧度）。当时脚本面角度基单位是**度**，转换器以 `n * RADIAN`（RADIAN=180/π）把弧度折成度。折叠出的小度数（如 5.38°）落入「像弧度」区间，被当作 5.38 弧度，推导端点与发射 x2/y2 不一致，触发 `E_PROFILE_ARC_INCONSISTENT`（Sprocket 128 弧中 9 条）。运行期只见 resolved number，`* RADIAN`/`* DEGREE`/`toDegrees(...)` 都无法豁免。
- 修法：在唯一样条边界 `prepareContoursForEmission`（`src/feature-translate.ts`）把弧降为**无角度槽**的 `centerStartEndArc`（`{kind,cx,cy,x1,y1,x2,y2,direction}`）；整圆拆两半、方向同 ccw。该形态经 `profileSegToCurve`/`contourAnglesToRadians` 不做角度换算，从根上避开启发式。

**第二层 · 量化残留导致结点断裂（新暴露 `E_PROFILE_OPEN`）**

- `centerStartEndArcCurve` 用两端点到圆心距离 r1/r2，仅检查 `|r1-r2| ≤ 1e-7·max(1,r1,r2)`，建曲线时只用一个半径，远端点会回吐 `|r1−r2|` 位移；同时 Draft 侧 `q()`（1e-6 量子）令坐标独立舍入。实测 Sprocket 结点缝 1.013e-6 > faijs `CLOSURE_TOL=1e-6`（`dist/api/internal/contour-closure.js`）⇒ `E_PROFILE_OPEN`。
- 修法（均在 `prepareContoursForEmission` 内、纯函数、不 mutate 输入）：
  - `normalizeArcEndpoints`：把弧 END 投影到过 START 的圆上，保证 r1===r2（bit-exact 意图恢复）；
  - `unifyContourJunctions`：相邻段端点距离 ≤ `max(1e-9, 1e-5·mag)` 时把当前段 START 对齐到前一段 END，闭合轮廓再统一首尾；
  - `centerOnChordBisector`：重定心时把圆心投影到弦中垂线，保证两端等距（旧实现移动圆心却不保证等距，反而制造 |r1−r2|≈1e-6）。
  - 超出容差的断裂留给 faijs 诚实报错——只统一「生产者本意连接」的结点，不做「带伤发射」。

**实证**：Sprocket ANSI simplex 1¾x1¼ z21 端到端转换并执行成功（写 STEP，60.4s）；发射源 168 段 = 126 `centerStartEndArc` + 42 `line`，无 polyline/draw；worst|r1−r2|=1.4e-14；worstJunction=0。

- 回归：`draft-analytic-e2e.test.ts`（计数 126 centerStartEndArc + 42 line、端到端 RUN-OK）；`feature-translate.test.ts` 弧发射用例（lowers cap arcs → 无角度槽、r1===r2、端点与直线段 bit-exact 相接）。

### 4.4 双重 `cad.place` 帧（既存缺陷，本轮复现）

- 证据：`c3-sketch-frame-e2e`、`i-group-frame-e2e` 共 4 红；Winch Roll-Vertical 几何上确凿（zMax=144 vs 真值 82）
- 定性：两个独立边界各自把「已经烘焙进发射的帧」又放了一次。一是 M8.3 的特征级 wrap（737f307 引入，`sketchCarriesFrame` 已守）；二是**复活边界**——E6b-2 的 truth-root 回收对「由带 `plane` 的草图链下游得到的变量」再发 `__fp`（SAE380_80_2 实测 8 个 root 全部被多发一次 Rx(90°)）。
- 修法：把 `frameCarriers` 沿发射调用图做**传递闭包**（extrude/revolve/boolean/pattern/fillet 保持主输入帧；`calls` 已拓扑有序，一遍前向即可），复活边界对闭包内变量不再发 `cad.place`。恒等 Placement 与「未带 plane 的草图链」（E6b-2 单元夹具）字节不变、照旧发 `place`。
- 断言：发射源码 `cad.place` 计数 = 0（c3 / i-group / SAE 三个 e2e + codegen 单元「有 frame 不发、无 frame 照发」对照，变异验证）。
- 几何裁决（不能只信 truth 脚本）：库内同目录附带的 FreeCAD 导出 STL 是独立参照。修复后 SAE bbox 与库内 STL 完全一致（min[-86,-84,-77] / max[86,0,75]），修复前是 y/z 互换的旋转框（min[-86,-75,-84] / max[86,77,0]）；Winch zMax 82 vs 修复前 144。**结论：这类 Body-less 文档里 truth 脚本的 `brep_local ∘ Placement` 读法本身就是二次施加**，与 i-group 同源——`import_brep` 原样读入才是 FreeCAD 显示口径。

---

## 5. 分级支持框架（政策落地方案）

### 5.1 四级定义

| 级别 | 手段 | 记账 | 是否计入 L1 覆盖率 |
| --- | --- | --- | --- |
| L1 | 结构参数化直发 | disposition `translated` | 是 |
| L2 | 解析重建（读落盘几何反推解析参数重发） | `parametricLevel:'rebuilt'` | 否（沿用现行） |
| L3-API | 推动 faijs 内核新增/放宽 API 后按 L1/L2 发射 | 需 core 侧版本锚定 | 是（API 落地后） |
| L3′ | 冻结加载 `cad.import_brep`（最后手段） | 必须携带 provenance，见 §5.2 | 否，单独统计 |

### 5.2 「确认无法支持」的认证流程（L3′ 准入）

一个对象要落到 L3′，转换期必须同时满足：

1. **穷举静态判定**：L1 路径不可行（结构不可参数化）且 L2 路径不可行（落盘几何无法可靠反推解析参数），两项均有明确的静态 reason code；
2. **API 尽力**：已核对 faijs 当前 API 面，确认没有可表达该语义的算子；若判断「内核可以支持」，转为 L3-API 提案（§7），**不得**直接落 L3′；
3. **登记**：gap 记录包含 `{name, type, reason, level:'L3-prime', provenance:{asset, sha256, l1Attempt, l2Attempt, apiChecked}}`，写入产品 manifest，运行时纯度门禁只放行**已登记**的 `import_brep`；
4. **几何自检**：至少对冻结件自身做一次解析校验（可 `validateSolid`/bbox/体积有限性），确保「加载它」不会引入坏几何。

门禁改造：`src/parametric-purity.ts` 从「见到 `import_brep` 即拒」改为「见到**未登记**的 `import_brep` 即拒」。这是本次唯一的纯度政策松动点，其余拒绝逻辑不动。

> **已落地（2026-12-18）**：实现在 `src/l3-prime.ts` + `src/convert.ts`。除四元组完整外，另加两条结构性判据：登记资产必须在容器内，且（转换期）其字节 sha256 必须与登记值相符；无登记背书的 `assets/*.brp`、以及有登记无调用的死登记，同样记违规。登记时对 `.brp` 做静态可读性自检（CASCADE Topology V1 文本头，兼容 `DBRep_DrawableShape` 前缀），通不过则不登记。见 §11。

### 5.3 与最高铁律的关系

L3′ 不是运行期兜底：资产是否可用、几何是否有效，都在转换期静态确认并登记。运行期该拒绝的仍然拒绝。

---

## 6. 能力建设路线（P1–P3）

按 §3.2 桶序与全库暴露面排优先级。每项给出目标、手段、验收。

### 6.1 草图闭环（29 件命中；全库 2,168 件含 SketchObject，潜在暴露面大）

- 现象：`sketch-solved-no-closed-loop` / `sketch-projected-no-closed-loop`
- 手段：闭环修复而非重解——构造线识别、外部几何投影、B 样条端点容差闭合、`external-geo`/`attachment` 既有能力复用
- 验收：桶命中率下降 ≥50%；`sketch-loop-topology`/`sketch-contour` 不劣化

### 6.2 边血统（45 + 24 + 6 件命中，最大能力机会）

- 现象：`fillet/chamfer-edge-lineage-unresolvable`、`*-missing-base`、`chamfer-on-subtractive-base`
- 手段：优先采用 faijs 0.50.x 已有的 edge lineage / TopoRef 能力（0.50 审计 §5.1）；缺什么向 core 提 API（§7.2）；`edge-remap.ts` 只作过渡
- 验收：先在 fcstd-port 做 20–50 件含 fillet 产品的对照实验，量化桶变化 ≥30% 再替换

### 6.3 特征依赖链（17 件）

- 现象：`pad/pocket/cut/multifuse/groove/revolution-missing-dependency`
- 手段：补齐 `Base`/`Profile`/`Ref` 链接解析与 PartDesign Body 链的拓扑排序
- 验收：桶清零或降 ≥60%

### 6.4 上游烘焙（12 件）

- 现象：`sweep-spine-baked-upstream`、`revolution-profile-baked-upstream`
- 手段：把「上游对象的落盘几何」按 L2 解析重建，或追到真正的结构父节点
- 验收：桶降 ≥50%

### 6.5 结构参数化扩展（L3′ 最大来源）

- 重点类型（按暴露面）：`Part::Loft`（18 件）、`Part::Thickness`/`Shell`、`PartDesign::MultiTransform`（10 件）、`Part::Link`/App::Link 成员展开、`Part::Compound` 成员解析
- 手段：能结构参数化的走 L1；确实不可的按 §5.2 认证落 L3′
- 验收：L3′ 登记率可统计、可追溯

### 6.6 求解稳定性（5 件 OOM）

- 手段：planegcs 冗余求解的资源上限 / 超时 / 分块策略（子进程隔离已具备，见 `scripts/rebased-convert-one.ts` 的设计）
- 验收：批量长跑不再出现 `Aborted(OOM)`

### 6.7 工具与脚本卫生

- `scripts/*.ts` 仍有 24 个文件、27 处硬编码 `D:/Faicad/FreeCAD-library`，迁到 `corpusPath()`；
- `scripts/rebased-convert-one.ts` 仍传已删除的 `mode:'brep'`（`CliRunOptions.mode` 在 0.50.2 已移除），删除该选项。

---

## 7. faijs 内核 API 需求清单（L3-API 提案）

以下能力「转换器已确认当前 API 表达不了、且内核可合理支持」，建议在 faijs core 单独立项，本仓先留本地过渡：

1. **弧半径/闭合容差对量化输入放宽（已用本地过渡绕过）**：§4.3 的 legacy 角度槽误判已由转换器降为无角度槽 `centerStartEndArc` 绕过；残余的内核口径是 `centerStartEndArcCurve` 只检查 `|r1-r2| ≤ 1e-7·max(1,r1,r2)` 却只用一个半径建曲线，以及 `contour-closure.js` 的 `CLOSURE_TOL=1e-6` 硬阈值。建议内核对「生产端量化残留」给出明确缺省策略（如按输入坐标量级自适应），转换器侧过渡方案已就位、不阻塞（对应 §4.3）。
2. **polyline 脊线扫掠的官方行为**：要么支持并给出正确体积，要么提供显式 `volumeTolerance` 缺省策略（当前守卫直接拒绝多段 polyline 脊线）（对应 §3.3 N-3）。
3. **pattern 的总角度别名（可选）**：`circularPattern(..., {totalAngle})` 形式，减少调用方自算步距的口径漂移（转换器侧 §4.2 可自行修复，此项仅为防回归）。
4. **fillet/chamfer 的边引用稳定性**：按 lineage/TopoRef 选边，支撑 §6.2。
5. **布尔恢复阶梯**（0.50.x 已有出口体检 + 确定性恢复）：扩大覆盖到 loft/sweep 工具，降低 `E_BOOLEAN_SUSPECT` 误伤。

---

## 8. parity 验证体系

- **truth 生成**：用 `freecadcmd`（本机当前没有，需要安装或找一台有 FreeCAD 的机器）批量导出每件语料的真值 STEP + 体积/面积/bbox/质心/实体数；产物入 fcstd-port `state/truth/`。
- **判据**：沿用 fcstd-port 既有口径，1e-5 相对容差；**RUN-OK 不算交付**。
- **抽样**：全库 2,706 件按顶层目录×特征密度分层抽样，避免再用语料头部切片下结论；基线报告须注明抽样框。
- **门**：每轮迭代必跑「convert → check → run → parity」四段；`state/manifest.jsonl` 增量记录。

---

## 9. 阶段计划与验收 KPI

| 阶段 | 内容 | 工时 | 验收 |
| --- | --- | --- | --- |
| P0 | §4 四项确定性缺陷 + 回归夹具 | 1–2 天 | 4 个夹具绿；vitest 红从 16 降到 ≤11（双重帧 4 + profile 弧 1 可直接消除，其余属待建能力与 core API） |
| P0.5 | 政策落地：AGENTS.md §1.2 改写、`parametric-purity.ts` 认证放行、L3′ provenance schema | 1 天 | ✅ 已完成（2026-12-18）：未登记 `import_brep` 仍被拒；原「Footing 样例」本机语料不存在，改用 Cloud_shelf 等四件实证；9 红按预期转「已登记、可发货」，全量语料 11 红 → 1 红（余 1 红为既有 `n3-sweep` 基线） |
| P1 | 分层抽样基线 + parity truth 管线打通 + §6.1/6.7 | 3–5 天 | 产出全库分层基线报告（可转换率/桶分布/L3′ 候选名单） |
| P2 | §6.2/6.3/6.4 + §7 首批 core API 落地 | 2–3 周 | 前 200 切片 convert 率 14.5% → ≥60%；边血统桶降 ≥30% |
| P3 | §6.5 收口 + 全量跑通 | 持续 | 全库 ≥95% 有明确出路；残余 ≤5% 全部为「已认证 L3′」且逐条可追溯 |

KPI 口径：L1 覆盖率、L2(rebuilt) 计数、L3′ 认证计数三列分账，**不合并成一个「成功率」**。目标「支持所有 FCStd」定义为：**每一件都有明确出路（L1/L2/L3-API/L3′-已认证）**，其中 L3′ 占比作为唯一允许的残余并持续压缩。

---

## 10. 风险与红线

- **不做运行期兜底**（AGENTS.md 最高铁律不变）：L3′ 是静态认证，不是「先跑再看」。
- **不放松认证**：L3′ 必须有 provenance 四元组；「暂时不支持」不等于「确认无法支持」，前者必须转 L3-API 提案。
- **不重复旧错**：不带伤发射、不静默丢弃约束、不用启发式掩盖漂移（0.50 审计 §8 的教训继续适用）。
- **全局铁律**：不 `git stash`、不 `git worktree`、不建目录 junction、不改 `.gitignore`、不动批量 git 回滚命令；只提交自己改的文件。
- **跨仓依赖**：§7 的 core API 以 faijs 迭代为准，本仓先留本地过渡方案，不阻塞 P0–P1。

---

## 11. 执行记录（2026-12-18）

- 完成三组实证（§2）与全库普查；确认 §4 四项确定性缺陷，均在当前 src + faijs 0.50.2 下可复现。
- 实测测试基线：注入语料后 `vitest run` = 541 passed / 16 failed / 5 skipped（51 文件，8 失败文件）。不设语料变量时维持 skip、保持绿。（0.50 审计 §9.1 的「3 红」是选跑子集口径，全量口径以本条为准。）
- fcstd-port `state/progress.json` 为 2026-09-30 / faijs 0.19.0 的旧快照，**不能用作当前证据**；本计划以 2026-12-18 实跑为准。
- 临时探针与数据已按纪律清理，仓库工作区干净。
- **P0-3 完成**：`prepareContoursForEmission` 落地 centerStartEndArc 降级 + `normalizeArcEndpoints`/`unifyContourJunctions`/`centerOnChordBisector`；Sprocket 端到端 RUN-OK（60.4s），168 段 = 126 centerStartEndArc + 42 line，worst|r1−r2|=1.4e-14、worstJunction=0；typecheck 绿，feature-translate/draft-draw/codegen/sketch-contour 共 246 测试全绿。
- **P0-1 完成**：删除 Box/Cylinder 发射的 `centered:false`（faijs `rejectAlignParams` 只放行 `at`）；Box/Cylinder 参数断言收紧为精确对象 + 「无 centered」回归，codegen 侧新增「发射源码不含 centered」用例；typecheck 绿。
- **P0-2 完成**：按 FreeCAD `calculateTransformations` 精确公式发射 step（整周 /occ、非整周 /(occ−1)、Spacing 取 Offset）；全库扫描确认真实件两种形态并存（含 24°/occ4、90°/occ2、180°/occ3 等非整周件，证明 `angle/occ` 口径不成立）；新增 `polar-pattern-step-e2e.test.ts`，DN15 occ4→step 90、Sprocket z21 occ21→step 360/21 实测通过。
- **P0-4 完成**：`src/codegen.ts` 在复活边界加 `worldFramedVars` 传递闭包（`frameCarriers` 沿 `calls` 前向传播一遍），已烘焙帧不再二次 `cad.place`；新增 `p0-4-revival-frame-e2e.test.ts`（SAE：零 place + bbox 对齐库内 STL）与 codegen 单元对照（有 frame 不发 / 无 frame 照发，变异验证）。c3/i-group 4 红转绿；全量 vitest 16 → 11 红（KPI ≤11 达成；5 个失败文件与既有基线逐一一致）；typecheck 干净。几何裁决用库内 FreeCAD 导出 STL 独立复核：SAE/Winch 修复后逐位一致、修复前差一个旋转框；分层抽样 22 件中 16 件 bbox 对齐（其余为 OOM / `import_brep` 缺口 / 既有偏差），唯一数值不符件 Air conditionning（y 平移 50）修复前后完全相同 → 非本次回归。
- **P0 收口**：§4 四项全部落地，KPI「红从 16 降到 ≤11」达成。临时探针（`out/p0-4-*.mts`、`out/p04-*.txt`、`out/codegen.ts.p04bak`）已清理，工作区仅含预期改动。
- **P0.5 完成（L3′ 认证制落地）**：新增 `src/l3-prime.ts`（provenance 四元组 schema + sha256 绑定 + 静态几何自检 + 违规收集），`container.ts` 增 `'L3-prime'` 级别与 `provenance` 字段，`parametric-purity.ts` 从「见到 `import_brep` 即拒」改为「见到**未登记**的即拒」（资产缺失 / sha256 不符 / 死登记同样拒），`convert.ts` 在纯度检查前把 `.brp` 真实字节写进 `assets/` 并登记 provenance；`AGENTS.md` §1.2 改写为 L1/L2/L3-API/L3′ 四级。实测：全量语料 vitest **578 passed / 1 failed / 5 skipped**（1 红为既有 `n3-sweep` 基线，与 P0.5 无关；此前 11 红中 10 红转绿）；Cloud_shelf 转换 `ok=true`、容器内含 `assets/PartShape3|4|9.brp` 且 mapping 三对象带完整 provenance（sha256 由真实字节算出），端到端 RUN-OK。typecheck / eslint 干净。
- **P0.5 的两处诚实偏差**：（1）验收口径写的「认证样例 Footing」在本机语料中**不存在**，改用 Cloud_shelf（3 个 L3′ 登记）+ Kitchen_cabinet_base / Chair / Hirth-joint loft 四件实证代替；（2）「L3 拦截类 9 红 → 已登记可发货」是按 §5.2 机制的自然结果，但**登记只声明两条静态尝试的结果与资产身份，不为几何正确性背书**；这四件的 bbox/体积 parity 原计划留到 P1，现已补跑（P1 报告 §8.9：3 件 MISMATCH、Kitchen noRun，逐件归因到 §8.5/§8.6-A/§8.7 同族缺陷；三份生成模型与 §6.1 前基线逐字节一致，非本轮引入）。L3′ 占比的压缩与复核仍属 P1 后续。
- **已补齐（2026-12-19）**：`summary.counts` 增加加性列 `l3Prime`（对象级计数，不是第五 disposition，不参与 `ok`/gap 判定）；四样本实测 3/5/5/27，与 mapping provenance 登记一致。L3′ 统计不再需要从 `mapping.json` 反推。
- **全量收口冲刺（2026-12-25，用户指令「全部完成，包括暂缓的」）**：三个语料全部跑到可判定，零「不能转换」。
  - `fixtures/bench` 130 件：v18 全量复跑 converted=ran=130，MATCH 125 / NEAR 2 / MISMATCH 3，对 v17 逐行零退化；剩余 5 件非 MATCH 性质不变（见 `docs/analysis/2026-12-21-upto-next-cog.md` §5、`2026-12-21-bench-parity.md` §6）。桶 125/2/3 与根 130 对齐。
  - `fixtures/library` 93 件：根件 100% 入桶（MATCH 93 / NEAR 2 / MISMATCH 6）。本批修复：033/063/064 草图闭环、036 dressup 按 AddSubShape 减性切除（提交 de8b187 + 文档 4b6a192，NEAR 2.29e-5）；014 终态 MISMATCH 1.1436e-3（solids 103=103、bbox/质心 ~1e-13；truth 名册含 `App::DocumentObjectGroup` 容器根的口径缺口，与 DFN-8 同族，见 `docs/analysis/2026-12-25-library-014-final-status.md`，五件套已归档入桶）。026/078/079 维持 MISMATCH（真值陈旧保存态，已有归档）；092/093 复核 = MISMATCH 1.258e-4（近精确，±1 个薄壁小 solid，硬条件 solids 不等；见 `docs/analysis/2026-12-25-library-092-093-final-status.md`）；051 维持 NEAR（B 样条 STEP 近似，BREP/occt 双通道证据）。
  - `fixtures/qq` 22 件（含暂缓 4 件）：终轮全量 converted+ran=21，Gear Box convert 超 40 min 预算但当前 HEAD 既有产物复判 **MATCH 2.009e-8**（solids 120=120、counts 全等；LinkTransform=false + per-solid 生效）。总判定 MATCH 4（benz/ship/testaglin/Gear Box）/ NEAR 10 / MISMATCH 8；benz/ship/testaglin 已迁入 MATCH 桶（桶 143/10/8）。残余 8 件定性（BUICK/TWS/折刀近精确或表示差异；其余真实几何差异）见 `docs/analysis/2026-12-25-qq-final-and-residuals.md`。
