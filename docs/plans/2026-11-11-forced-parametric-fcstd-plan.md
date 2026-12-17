# 强制参数化：FCStd → faijs 转换的现状分析与开发计划

- 日期：2026-11-11
- 归属：本仓（读层 + 转换层；撰写时机器为 `D:/Faicad/faijs-freecad`），涉及 `../fcstd-port`（语料、批量驱动、parity 判据）与 `../faijs`（op 能力）
- 文档性质：**分析 + 计划（plan-only）**。本轮不修改任何源码、不修改 AGENTS.md、不重跑语料、不写 faijs 仓文件
- 触发需求（用户原话口径）：「不准在 faijs 不支持、或没搞懂 FCStd 格式时，直接用 FCStd 内部预打包的 BREP 让 faijs 加载；必须强制转换为等价的参数化 faijs 格式」

---

## 0. 结论摘要

1. **现状不是"参数化转换器 + 少量兜底"，而是"参数化主干 + 一条被制度化的 BREP 旁路"。** 旁路不是异常分支，而是写进管线契约的合法出路：`build-fai-zip.ts` 无条件把 FCStd 的 `.brp` 复制进 `assets/`，`feature-translate.ts` 对非白名单类型 / `SubShape` 载体 / `Part::Feature` 直接发射 `cad.import_brep`，`container.ts` 的默认 disposition 就是 `baked`，两个仓的 `AGENTS.md` 都明文写「bake 落盘几何是合法出路」。
2. **保真账本测不出这件事。** 本次静态扫描 2324 个已产出 `.fai.zip`：**776 个（33.4%）发射了 `cad.import_brep`，共 2855 次；2324/2324 都携带 `assets/*.brp`（合计 9804 个）**；但 `mapping.json` 里 2317/2324 个产品的所有对象都是 `translated` / `preserved-only`——因为 `shape-asset` 分支返回的是 `kind: 'translated'`。「无静默烘焙」这条验收口径对 BREP 加载完全免疫。
3. **"能跑出 STEP" 与 "几何一致" 差得很远。** N-7 全量复扫（2026-10-18，当前 src）RUN-OK 2722/3201；而 fcstd-port 唯一 KPI（1e-5 相对容差 parity，2026-10-11，faijs 0.30.9）只有 **707/3202 = 22.1%** 几何一致，1135 个出了几何但不相等，923 个根本没有 faijs 几何。**删掉 BREP 会改变几何，必须以 parity 而不是 RUN-OK 验收。**
4. **直接删 `import_brep` 会让大批产品立刻失去几何**，因为现在有 776 个产物靠它撑着，且第一大缺口桶 `fillet-edge-lineage-unresolvable`（N-7 为 164 产品）本质上是「faijs 没把运行期血统信息暴露给转换期」。所以正确顺序是：**先立纯度门禁与度量 → 堵死所有出口 → 按对象类型逐族把 BREP 依赖替换成参数化或解析重建 → 跨仓补 faijs 能力 → 用 parity + 可驱动性验收**，而不是一次性把回退分支注释掉。
5. **有一类硬边界必须用户裁决**：FCStd 里 `Part::FeaturePython`(2101) / `App::FeaturePython`(1459) / `Part::Feature`(1359) / `Part::Part2DObjectPython`(766) 等对象，源档本身就只存最终 Shape 与不可执行的 Python proxy，**没有任何参数化定义在文件里**。这类对象不可能"凭空还原"出 FreeCAD 的建模意图。合法出路只有三条（见 §1.3、§10）：解析重建（记为 L2，不算完全参数化）、按 FreeCAD 语义反向推导参数、或显式 KNOWN-GAP 不发货。**不得用 BREP 加载假装完成。**

---

## 1. 目标定义：什么叫「等价的参数化 faijs 格式」

### 1.1 形式化判据

对一个 FCStd 文档 `D`，转换产物 `P`（`.fai.zip`）必须同时满足：

| # | 判据 | 含义 | 检查方式（转换期，静态） |
|---|---|---|---|
| G1 | **零 BREP 依赖** | `model/**/*.fai.js` 中不得出现 `cad.import_brep` / `cad.load` 指向冻结形状；`assets/` 不得含 `.brp`；产物不得依赖 `freecad/` shadow 提供几何 | 扫描 `gen.calls` 的 op 集合 + 容器成员清单 |
| G2 | **结构等价** | FCStd 每个建模对象在 faijs 侧有对应的 op 调用（特征树、布尔链、草图、Placement、参数），而不是一个装好的 Shape | 逐对象 `mapping.json` disposition + source 溯源 |
| G3 | **几何等价** | `parity-judge.py` 1e-5 相对容差：volume / area / bbox / com / solids 全过 | fcstd-port truth vs STEP invariants |
| G4 | **可驱动** | 至少 FCStd 中存在的尺寸约束、表达式绑定、Spreadsheet 别名在 faijs 产物里是 `const p_*` / 约束 `value` 引用；改一个参数，几何按预期变化 | 参数扰动测试（同一产物两次运行，比较不变量变化量） |
| G5 | **静态可判定** | 每个产品的结局（交付 / 显式 KNOWN-GAP）在发射前确定；发射出去的代码若运行期失败即为严重 bug | 沿用两仓 AGENTS.md 铁律，且**不再允许"判不了就加载 BREP"** |

### 1.2 保真阶梯（必须先统一口径）

| 级别 | 形态 | 是否有建模意图 | 是否加载 BREP | 处置 |
|---|---|---|---|---|
| **L1 结构参数化（目标）** | `cad.sketch(geoms, constraints)` + `cad.extrude/pocket/revolve/...` + `const p_*` + 表达式绑定 + 拓扑引用 | 有 | 否 | 唯一算「完成」 |
| **L2 解析重建（过渡）** | 从落盘几何读出**解析曲线/曲面参数**，重新发射 `cad.sketchOnPlane` / 线圆弧 / 解析面等 faijs 构造 op | 无（几何等价，但无驱动参数） | 否 | 允许，但必须显式标记 `parametricLevel: 'rebuilt'`，**不计入 L1 覆盖率** |
| **L3 冻结加载（禁止）** | `cad.import_brep({ asset })`，`assets/*.brp` 直接来自 FCStd ZIP | 无 | 是 | **硬门禁拒绝，产品不得发货** |

> 现有的 `cad.profile`（死轮廓、`codegen.ts:467-495`）与 `draft-draw.ts` + `cad.sketchOnPlane`（从 `.brp` 读解析边再重建）属于 **L2**：它们没有加载 BREP，但也没有约束与驱动参数。它们是正确的过渡形态，不是终点。
> `convert.ts:620-637` 为 L1/L2 草图落盘的 `assets/*.contour.json` 也是 L2 的「几何固化」，需要在 ledger 里显式标注，不能算 L1。

### 1.3 信息论边界（不可回避）

FreeCAD 的 `Part::Feature`（纯 Shape 载体）、`*Python` 对象（Draft/Arch 的 Proxy）、`PartDesign::ShapeBinder` / `SubShapeBinder`、`App::Link` 等，在 FCStd 里保存的是**结果几何 + 可选 Python 序列化状态**，没有「这个形状是通过什么参数、什么特征序列造出来的」的可执行定义。
因此「等价参数化」对这些对象只有三种合法解释，需要用户择一（见 §10 决策点 D1）：

- **(a) 解析重建 L2**：把结果几何还原为 faijs 解析构造语句并标记，承认它不是完整参数化；
- **(b) 语义反推 L1**：为常见的 Python 对象族（Draft Wire/Circle/Rectangle/Array、Arch Wall/Structure 等）实现 FreeCAD 属性 → faijs op 的语义映射，成本按族计；
- **(c) 显式 KNOWN-GAP**：无法重建即不发货，产品计入「未覆盖」，绝不静默降级。

---

## 2. 两个仓目前的状态

### 2.1 分工与依赖

| 仓 | 角色 | 关键事实 |
|---|---|---|
| `faijs-freecad` | FCStd 读层 + 唯一转换实现 + CLI + `.fai.zip` 产出 | 版本 0.35.2；peer/dev `@faicad/faijs ^0.44.1`、`occt-wasm ^5.6.0`；`src` 66 个 `.ts`（含 30 个测试）；无 pre-commit hook，`npm test` 是唯一门禁（编码检查 + vitest） |
| `fcstd-port` | 语料画像、批量驱动、STEP sweep、truth/parity 判据、产物库 | 私有工程，依赖本地 tgz `file:../faijs-freecad/faicad-faijs-freecad-0.35.2.tgz`（2026-12-17 已升 0.36.0）；`AGENTS.md` 规定唯一 KPI = parity pass 计数；约 3,200 个 FCStd 语料在仓外 `<CORPUS_ROOT>`（撰写时机器为 `D:/Faicad/FreeCAD-library`，本机现为 `C:\git\F-CAD\FreeCAD-library`，经 `FAIJS_FCSTD_CORPUS` 注入） |
| `faijs` | 内核与 `cad` op 面 | 当前发布 0.44.1；`@faicad/faijs/sketch` 提供 `fromFreeCadGeoms/Constraints`、`solveSketch`、`extractContours`；`cad` 命名空间由内核内建 |

**dist 纪律**（README）：fcstd-port 消费本仓 `dist`，改 `src` 后必须 `npm run build` → `npm pack` → 在 fcstd-port 重装 tgz；只改 `src` 不 rebuild 的直转验证不算数。

### 2.2 转换管线（带代码坐标）

```
FCStd ZIP
  └ unpackFcstd / memberText                       src/unpack.ts
  └ parseDocumentXml → FcstdDocument               src/document.ts
  └ parseSketchObject → geoms + constraints        src/sketch-parse.ts
  └ solver.solve + classifySketch (L0/L1/L2)      src/convert.ts:166-343
      ├ fromFreeCadGeoms / fromFreeCadConstraints  @faicad/faijs/sketch
      ├ proj.unmapped.length === 0 → cad.sketch    src/convert.ts:246-320（铁律：全量投影）
      └ 投影解算预演守卫（N-4.4）                 src/convert.ts:288-318
  └ 外部几何 / attachment / mirror face / edge-remap 预演   src/convert.ts:198-227, 366-516
  └ generateModel（Kahn 排序 → translateObject → CadCall → 渲染）
                                                  src/codegen.ts / src/feature-translate.ts
  └ buildFaiZip（shadow + assets + manifest + mapping）      src/build-fai-zip.ts
  └ auditMapping + checkProductViability → exit 0/1/2        src/convert.ts:645-701 / src/cli.ts
```

**已经做对的部分**（不能推翻，是新目标的底座）：
- 草图约束全量投影：`proj.unmapped` 非空即不进参数化路径（`convert.ts:246-256`），符合静态铁律；
- 参数提升：`collectLeafParams` → `const p_*` → 约束 `value` 改写为 JsExpr 引用（`convert.ts:518-540`），Spreadsheet / `<<Label>>.Alias` 三跳求值在 `expressions.ts`；
- `cad.sketch` 带 `plane` 帧（`codegen.ts:407-458`），角度按 `RADIAN` 量纲发射（0.44.1 兼容，`codegen.ts:1560-1630`）；
- Draft 二维对象从 `.brp` **解析重建**为 line/arc/bspline `ProfileLoop` 再发 `cad.sketchOnPlane`（`draft-draw.ts` + `codegen.ts:521-617`）——这是消灭 BREP 加载的现成技术底座（L2）；
- `edge-remap.ts` 在转换期用 kernel 预演特征链、把 FCStd 的 `EdgeN` 序号映射到运行期序号，解决 fillet/chamfer 拓扑引用；
- 静态门禁 `product-viability.ts`（零语句 / 无实体）与 `r6-regression-gate.mjs`（零回归）。

**能力边界**：`feature-translate.ts:116-166` 的 `WHITELIST` 只有 **26 类**（Box/Cylinder/Cut/MultiFuse/Extrusion/Pad/Pocket/Revolution/Groove/Pattern/Fillet/Chamfer/Mirrored/Compound/Sphere/Fuse/Sweep/Loft/Helix…），而全库画像（`fcstd-port/reports/library-profile.json`）有 **91 类对象**。差额 65 类里包含 `Part::FeaturePython` 2101、`App::FeaturePython` 1459、`Part::Feature` 1359、`Part::Part2DObjectPython` 766、`App::Part` 682、`Spreadsheet::Sheet` 576、`PartDesign::ShapeBinder` 71、`Part::MultiCommon` 50、`PartDesign::MultiTransform` 42、`Part::Thickness` 34、`PartDesign::Hole` 33、`PartDesign::AdditivePipe` 22 等。

### 2.3 测量现状（多口径，互不等价）

| 口径 | 日期 / 引擎 | 分母 | 结果 | 说明 |
|---|---|---|---|---|
| N-7 全量复扫 `out/n7-regression-report.json` | 2026-10-18 / 当前 src | 3548 清单（实跑 3201，MISSING 347） | RUN-OK **2722**、CONV-FAIL 415、RUN-FAIL 33、TIMEOUT 28、KNOWN-GAP 3 | 只证明「能跑出 STEP」；476 项改进、3 个真回归待查 |
| parity `out/parity-20261011-summary.json` | 2026-10-11 / faijs **0.30.9** | 3202 | 几何一致 **707（22.1%）**；出几何但不一致 1135；无几何 923；truth 不可得 437 | 唯一 KPI，但引擎已过期两个大版本，且 truth 覆盖率仅 84.5% |
| 批量转换 `reports/batch-report.md` | 2026-10-05 / 0.29.2 | 3201 | ok 3049 / gap 151 / failed 1 | 转换覆盖率，非几何 |
| 运行 sweep `reports/run-sweep.md` | 2026-10-05 / 0.29.2 | 3136 | ok 2774 / timeout 47 / run-fail 315 | 同上 |
| **本次产物纯度静态扫描** | 2026-11-11 / 历史产物 | 2324 个 `.fai.zip`（`FreeCAD-library` 1006 + `-staging` 1318） | 含 `import_brep` **776（33.4%）**、调用 **2855** 次；含 `assets/*.brp` **2324/2324**（9804 个）；`mapping.json` 中 2317 个产品全 `translated`/`preserved-only` | 历史引擎产物，**不是当前 src 的发射结果**；P0 必须用当前引擎重测 |

**关键判断：目前没有任何一份"最新引擎 + parity + 纯度"三合一的权威基线。** 这是 P0 第一件事。

### 2.4 fcstd-port 状态

- 全库画像已定版（3201 文件、91 类对象、160331 条约束 / 18 档枚举、17166 条表达式绑定其中 16277 非常量、8370 草图、1262 Body、4514 Python 对象 / 647 文件；跨文档 XLink 为 0）。
- parity 工具链齐备：`tools/export-fcstd-truth.py` / `step-invariants.py` / `parity-judge.py`（1e-5 相对容差，volume/area/bbox/com/solids 全过）/ `stage3-parity.mjs`（四层漏斗，禁止拿新 STEP 对旧 truth）。
- 唯一 KPI 写在 `AGENTS.md`，但实际报表长期以转换覆盖率 / RUN-OK 为主，parity 基线停在 2026-10-11、faijs 0.30.9。
- 141 个 `format: 1` 旧产物在新读取方下打不开（README 标注待整轮重生成）；2324 个 `.fai.zip` 产物与当前 `src`（0.44.1）不同步。
- `state/` 是增量真相源（曾发生空跑清空 progress.json 的事故），任何写 state 的工具必须先验证非空。

---

## 3. 「BREP 逃避」完整路径盘点

### 3.1 入口清单（全部仍在源码中）

| # | 位置 | 行为 | 为什么现在"合法" |
|---|---|---|---|
| E1 | `src/build-fai-zip.ts:68-74` | `freecad/` shadow：FCStd **所有成员**逐字节复制（含全部 `.brp`） | V1 保真影子契约 |
| E2 | `src/build-fai-zip.ts:76-110` | `assets/*.brp` 无条件复制，挂到 `mapping.json` 的 artifacts | M2.3「Baked geometry comes from the ZIP's .brp members」 |
| E3 | `src/container.ts:61-69` | `initialDisposition`：草图默认 `baked`；「M2 stage: everything non-datum is baked from the ZIP's .brp members」 | 初始账本，后被 translate 覆盖 |
| E4 | `src/convert.ts:381-397` | 收集 `shapeCarriers`（有 `Shape`/`SubShape` `.brp` 成员的对象），交给翻译器 | H7：把纯 Shape 载体当作"已有几何事实" |
| E5 | `src/feature-translate.ts:823-829` | `shapeAssetCall()` → `{ op:'cad.import_brep', params:{ asset } }` | 平台 op 契约 `api/import-brep.ts`，非实体一等公民 |
| E6 | `src/feature-translate.ts:923-935` | 有 `SubShape` 的 shapeCarrier → 直接 `import_brep` | Body-less 文件的结果缓存被视为「已交付事实」 |
| E7 | `src/feature-translate.ts:936-962` | **非白名单类型**只要有 `.brp` 就 `import_brep`；`Part::Feature` 甚至返回 `translated` 且零调用 | 注释原文：「Geometry is an existing fact — import it」 |
| E8 | `src/codegen.ts:983, 993-999` | `chainBaseAsset`：Body 链头就是 `import_brep` 资产时，整个布尔链围绕它构造 | F 组：ShapeBinder / 冻结面作为 Pad 的 profile |
| E9 | `src/product-viability.ts:34-49, 96-103` | 把 `cad.import_brep` 列为「可能的实体来源」，读 `.brp` 里 `So` 记录数判断有无实体 | R-4 静态门禁 |
| E10 | `src/convert.ts:620-637` | L1/L2 草图落盘 `assets/<name>.contour.json`（几何固化，非 BREP） | G9 保真资产 |
| E11 | `src/codegen.ts:467-495` | `cad.profile` 死轮廓回退（L2） | A5 fallback |
| E12 | 两仓 `AGENTS.md` | 明文「**bake 落盘几何是合法出路**」 | 2026-10-04 事故后确立的静态铁律配套 |
| E13 | `src/cli.ts:5-9` + `convert.ts:645-701` | exit 0 只要求「无对象级 baked gap」；`shape-asset` 记 `translated`，因此含 BREP 的产品照样 exit 0 | C4 契约的判定面太窄 |

**正面例子（应推广）**：`src/draft-draw.ts` 从 `.brp` 中读出解析边（实测 `PartShape1.brp` = 1 wire / 168 edges = 126 circle + 42 line），重建为解析 `ProfileLoop`，发射 `cad.sketchOnPlane`；曾明确拒绝「rebuild to nothing and fall back to a dead shape-asset import」。这证明 **L2 解析重建路线在本仓已跑通，只是覆盖面仅 `Part::Part2DObjectPython` 一类**。

### 3.2 本次静态扫描细节（只读，未改任何文件）

对 `fcstd-port/FreeCAD-library` 与 `FreeCAD-library-staging` 下 2324 个 `.fai.zip`：

| 指标 | 值 |
|---|---|
| 含 `assets/*.brp` 的产物 | **2324 / 2324（100%）** |
| `assets/*.brp` 总数 | 9804 |
| 发射 `cad.import_brep` 的产物 | **776 / 2324（33.4%）** |
| `cad.import_brep` 调用总数 | 2855 |
| `mapping.json` disposition 分布（对象级） | `translated` 9041 / `preserved-only` 2031 / `python-baked` 349 / `baked` 0 |
| 所有对象均为 `translated`/`preserved-only` 的产物 | **2317 / 2324** |

样例（含 BREP）：`Generic objects/key-ring-18_9-mm`、`Mechanical Parts/Enclosures/HJC_040/Assembly`、 `Mechanical Parts/Bearings/linear_bearings/LM8uu`、 `Logistics/Shipping Containers/.../corner-block_*`。
样例（无 `import_brep`，仍带 `.brp` 资产）：`Profiles EN/.../Angle Bar L100x100x10 EN10056 S235JR`。

> **口径警告**：这 2324 个包由 2026-09/10 的旧引擎产出，只能证明「逃避做法确实大规模发生且被账本放行」，不能当作当前 `src` 的权威数字。当前 `src` 的 `shapeAssetCall` 等分支仍在（见 E5–E7），但精确产品数必须由 P0 用当前引擎重测。

### 3.3 与现有铁律的冲突（必须先解决）

两仓 `AGENTS.md` 规定：「禁止运行期尝试，一切结论静态提前可知」，并把「**bake 落盘几何是合法出路**」列为配套结论。用户本次要求禁止的正是这条出路的极端形式（直接加载 FCStd 预打包 BREP）。

- **不冲突的部分**：静态判定铁律继续有效，且更严格——删掉 BREP 后，「判不了」的产品只能显式 KNOWN-GAP 不发货，不能靠加载结果几何蒙混。
- **冲突的部分**：`bake` / `shape-asset` 作为「合法出路」的定性，以及 `convert.ts` 里 L1/L2 草图 `cad.profile` / `contour.json` 这类「几何固化」的验收地位。
- **处置**：本计划建议保持「禁止运行期尝试」，把「bake 合法」细化为「**L2 解析重建合法但必须标记、L3 冻结加载非法**」，并同步修订两仓 `AGENTS.md`。**修订 AGENTS.md 属于改动仓库文件，需用户单独授权后执行，本轮只提出，不动手。**

---

## 4. 差距根因分类（不是「删一行 import_brep」能解决的）

| 类 | 根因 | 影响面 / 证据 | 归属 |
|---|---|---|---|
| **A. FCStd 语义没搞懂** | `SubShape` 实为 `AddSubShape`（工具而非结果），已被 `feature-translate.ts:910-922` 部分纠正；Python proxy 属性形态、`App::Link*`、attachment 链、`UpToFace`/`Midplane`/`ToLast`、`ShapeBinder` 语义 | 历史事故：1028 个 Pocket 的 `SubShape` 与 `Shape` 全不等，误读导致体积 1423.277 vs 1198.832；收敛计划 §10、N-4/N-5 多轮返工 | faijs-freecad |
| **B. faijs 能力缺口** | 白名单 26 / 91 类；约束 canonical 关键字中未见 `InternalAlignment` / `Block` / `Weight` 的对应（需以 `fromFreeCadConstraints` 的 unmapped 实测为准）；`roleTable` / edge 血统未暴露给转换期；解析 BRep → faijs 解析面/壳/实体构造 op 缺失 | N-7 第一大缺口 `fillet-edge-lineage-unresolvable` 164 产品、`chamfer-*` 83；收敛计划 §16.6 的 InternalAlignment 残差 | **faijs（跨仓）** + faijs-freecad |
| **C. 静态可判定性缺口** | 拓扑序号域漂移（重放域 ≠ 运行期域）、`edge ordinal out of range`、`no role lineage`、360° 贴轴回转退化 | N-7 仍有 RUN-FAIL 33、KNOWN-GAP 3；N-5.1 / N-7.1 / N-7.3 多轮修复 | faijs-freecad + faijs |
| **D. 度量与门禁缺口** | 没有「参数化纯度」指标；ledger 把 `shape-asset` 记 `translated`；parity 基线过期；KPI 口径（RUN-OK vs parity）不统一 | §2.3、§3.2 | 两仓 |
| **E. 产物与源码不同步** | 2324 个 `.fai.zip` 由旧引擎产出；本仓 dist/tgz 与 fcstd-port 安装版本需同步 rebuild | README「dist 纪律」、fcstd-port `package.json` 的 `file:` tgz | 两仓 |

---

## 5. 目标架构

### 5.1 分层（新增部分一律落到 ≤1500 行的新模块）

```
FCStd ZIP
 ├ [读层] unpack / parseDocumentXml                         （既有）
 ├ [新增] FcstdSpec IR：对象语义规格化                     src/fcstd-spec/*.ts
 │    - 每类对象的「参数化来源」声明：native-props / python-proxy /
 │      frozen-shape / datum / container
 │    - Placement / attachment / 表达式 / link 语义归一
 ├ [新增] 参数化规划器 planner                             src/parametric-plan/*.ts
 │    - 对每个对象静态决定 L1 路径 / L2 重建路径 / KNOWN-GAP(reason)
 │    - 决定拓扑引用（EdgeN/FaceN）的静态可解性
 ├ [既有 + 拆分] translateObject → CadCall                 feature-translate.ts（2444 行，禁止再加）
 ├ [既有 + 拆分] generateModel → .fai.js                   codegen.ts（1706 行，禁止再加）
 ├ [新增] 纯度门禁 parametricPurity(calls, members, ledger) src/parametric-purity.ts
 │    - G1 检查：op 黑名单、assets/*.brp、ledger 标记、source 溯源
 │    - 失败 ⇒ 显式 gap reason `brep-dependency` / `parametric-gap:*`，不发货
 └ [既有] buildFaiZip / auditMapping / CLI exit 契约
```

**强制规则**：`feature-translate.ts`(2444 行)、`codegen.ts`(1706 行)、`codegen.test.ts`(2180 行)、`feature-translate.test.ts`(2316 行) 已超 1500 行上限。按用户铁律，**任何新增逻辑不得写入这些文件**；新增类型族翻译器按族拆成 `src/translators/<family>.ts`，共用工具下沉到 `src/parametric-plan/` 与 `src/fcstd-spec/`，显式 import，禁止循环依赖。

### 5.2 产物契约（建议）

- `mapping.json` 每个对象新增：`parametricLevel: 'native' | 'rebuilt' | 'datum' | 'gap'`、`source: 'fcstd-props' | 'analytic-brep' | ...`、`gapReason?: string`；
- 容器新增 `purity.json`（或写进 manifest.meta）：`brepFree: boolean`、`assetBrpCount: 0`、`l1Objects / l2Objects / gapObjects`；
- **纯参数化产物不得携带 `assets/*.brp`**；`freecad/` shadow 是否保留需用户裁决（D3）——建议保留作审计证据，但加门禁确认 `model/**` 与 `assets/**` 都不引用它；
- CLI 契约扩展：存在任何 L3 依赖或 L1 不可达且未标 KNOWN-GAP 的产品 ⇒ exit 2，不写 zip（沿用 `cli.ts` 0/1/2）。

---

## 6. 分阶段开发计划

> 总则：每阶段独立提交、独立验收；one-problem-per-fix；**同一时刻只跑一个后台任务**，分片复扫时批间确认无孤儿 node worker；所有文本读写显式 UTF-8；禁止 git stash / `--no-verify` / Co-Authored-By；未经授权不回滚任何改动。

### P0 — 基线与度量（无源码行为改动，最高优先）

**目标**：拿到「当前引擎 + parity + 纯度」三合一权威基线，把「逃避做法」变成可数、可追的数字。

交付：
1. `scripts/purity-census.mjs`（新文件，≤1500 行）：对当前 `src` 直接转换（进程内，不走 tgz）或从 sweep 产物读取发射源码，输出每产品 `import_brep` 次数、`assets/*.brp` 数、L1/L2/L3 对象数、ledger disposition、gap reason；生成 `out/purity-baseline.json` 与分桶清单。
2. 刷新 parity 基线：`fcstd-port/tools/export-fcstd-truth.py` → `step-invariants.py` → `parity-judge.py` → `stage3-parity.mjs`，引擎标注为当前 0.44.1，记录 truth 覆盖率与四层漏斗。禁止拿新 STEP 对旧 truth。
3. 产物分桶表：把 776 个 BREP 依赖产品按「根对象类型 → 触发入口 E1–E9」归类，形成 `out/brep-dependency-buckets.md`，作为 P2 的选点依据。

验收：三份报告数字自洽；`out/purity-baseline.json` 中每个产品可追溯到具体 `.FCStd` rel（用 `fcstd-port/state/manifest.jsonl`，**绝不要**从 baseline.json 抽 rel——UTF-8→GBK 损坏坑）；不写任何 `state/`。

### P1 — 门禁先行（把「不准」变成机器契约）

**目标**：在任何替换工作之前，先让 BREP 依赖不可能被静默发货。

交付：
1. `src/parametric-purity.ts`：静态检查 `gen.calls` 的 op 集合、`members` 中的 `.brp`、`mapping.json` 标记；发现 L3 即 `gaps.push({ reason: 'brep-dependency' })`。
2. `convert.ts` 的 `auditMapping` 后追加该检查（新逻辑放新模块，`convert.ts` 只加一次调用）；`cli.ts` 保持 0/1/2 契约，新增 reason 走既有 gap 路径。
3. `build-fai-zip.ts`：停止把 `.brp` 复制进 `assets/`（保留 `freecad/` shadow 与否按 D3）；`initialDisposition` 的 `baked` 默认改为显式 `unclassified`，避免账本先入为主。
4. `package.json` 的 `test` 前置链新增纯度单测（沿用编码门禁模式）；新增静态单测：含 `import_brep` 的 calls 必 FAIL、空 assets 必 PASS、L2 重建必带标记。
5. 两仓 `AGENTS.md` 修订提案（**需用户授权后实施**）：把「bake 合法」细化为 L2/L3 口径，写明「判不了 ⇒ KNOWN-GAP 不发货」。

验收：`npm test` 全绿（含新单测）；一个已知含 BREP 的样本转换必须 exit 2 且 gap reason 明确；一个纯参数化样本仍 exit 0。
**预期代价**：P1 落地瞬间会有一批产品从 RUN-OK 变 CONV-FAIL。这是**诚实代价**，不得为保数字回退门禁（沿用 R-1 的处置先例）。

### P2 — 消灭「纯 Shape 载体」族（按 P0 分桶从大到小）

逐族实现，每族一个 commit + 一个静态判据 + 一个 e2e 样本：

| 族 | 全库对象数 | 建议路线 | 落地模块 |
|---|---:|---|---|
| `Part::Feature` / 纯 Shape 载体 | 1359 | BRep 解析重建为 faijs 解析构造（L2）；若其上游存在可反推的建模链则改 L1 | `src/rebuild/` |
| `Part::FeaturePython` / `App::FeaturePython` | 2101 / 1459 | 按 Proxy 类型分组，做 FreeCAD 属性 → faijs op 的语义反推（L1）；不可反推者 L2 或 KNOWN-GAP | `src/translators/python-proxy/` |
| `Part::Part2DObjectPython` | 766 | 复用 `draft-draw.ts` 的解析重建（已有），扩展曲线种类与 3D Placement | `src/draft-draw.ts` 只修 bug，新逻辑进 `src/rebuild/` |
| `ShapeBinder` / `SubShapeBinder` / `App::Link*` | 71+9+126+… | 改为引用上游参数化变量（link 语义），而非导入形状 | `src/fcstd-spec/links.ts` |
| `Part::Box/Cylinder/Sphere` 等原语 | 780+301+23 | 已有 L1 路径，核查是否被 E7 抢先降级 | 现有 WHITELIST |

**通用技术底座**：`src/rebuild/brep-analytic.ts` —— 把 CASCADE Topology V1 文本中的解析曲线（Line/Circle/Ellipse/BSpline）、曲面（Plane/Cylinder/Cone/Sphere/Torus/BSplineSurface）与拓扑装配关系读成参数，发射 faijs 的解析构造调用；保持曲线身份（用户既有要求：精度不可为可运行性让步）。`draft-draw.ts` 已有的边解析与 `ProfileLoop` 构造是起点。

**每族验收**：转换期静态判据（哪类对象走哪条路径、为什么必然成功） + 单产品 parity 通过 + 该族全量复测零回归。

### P3 — 补齐 FCStd 语义与拓扑可判定性

1. **白名单扩展**：按 91 类画像逐类裁决「可 L1 / 可 L2 / 明确 KNOWN-GAP」，重点 `Part::MultiCommon`(50)、`PartDesign::MultiTransform`(42)、`Part::Thickness`(34)、`PartDesign::Hole`(33)、`PartDesign::AdditivePipe`(22)、`Part::Offset`(3)、`PartDesign::Draft`(14)、`Part::Torus/Cone/Wedge`、`Spreadsheet::Sheet`(576) / `App::VarSet`(39) 数据载体。
2. **约束全投影**：实测 `fromFreeCadConstraints` 对 18 档枚举的 unmapped 分布，优先补 `InternalAlignment`(2067 条)、`Block`(355)、`Weight`(177)；投影不完整的草图按铁律判显式 gap，禁止丢弃约束。
3. **表达式与参数**：延续 `expressions.ts` / `params.ts`，把 16277 条非常量绑定尽量保留为 `const p_*` 引用（G4 可驱动性），不得发射前求值成常数。
4. **拓扑引用**：把 N-7 残族（`fillet-edge-lineage-unresolvable` 164、`chamfer-*` 83、`sketch-solved-no-closed-loop` 53、`RUN-FAIL` 33、`KNOWN-GAP` 3）逐桶按 (a) 可修 / (b) 可判失败 / (c) 判不了 裁决；(c) 一律 KNOWN-GAP，不再有 BREP 兜底。

### P4 — faijs 侧能力补齐（跨仓，流程先行）

按用户铁律：**任何改 `D:/Faicad/faijs` 源码的计划，必须先在 `D:/Faicad/faijs/docs/plans/` 写 `YYYY-MM-DD-topic.md` 并经审核通过**，本轮不写、不动。

待立项的能力清单（供跨仓计划使用）：
- 草图 canonical 约束种类补齐（InternalAlignment / Block / Weight 等）与 `fromFreeCadConstraints` 全投影；
- 运行期 roleTable / edge 血统信息向转换期暴露（消除 `no role lineage` 类不可判）；
- 解析曲线/曲面 → Shape 的构造 op（L2 重建需要），以及对应的拓扑身份保持；
- 各 FreeCAD 特征对应 op 的选项面（sweep transition、loft closed、helix cone、hole、thickness、pipe、boolean common 等）；
- 参数化草图重放与运行期构面路径的统一（消除序号域漂移，N-5 已有实证）。

### P5 — 全量回归与验收

1. `scripts/rebased-sweep.ts` 分片（`-limit 400 --timeout 300`），**单后台任务串行**，批间用 `scripts/proc-node.ps1` / `Get-CimInstance Win32_Process` 确认无孤儿 worker；
2. `r6-regression-gate.mjs`：RUN-OK→非 RUN-OK 零回归，每个 CONV-FAIL 必须有 reason；
3. parity 全量重判（1e-5），报告「L1 覆盖率 × parity pass」二维矩阵，取代单一 RUN-OK 数字；
4. 可驱动性测试：对抽样的 `p_*` 参数做 ±δ 扰动，验证 STEP 不变量按预期变化且其余参数不受影响；
5. `tsc --noEmit` 0 错误、`npm test` 全绿、编码门禁通过。

### P6 — 旧产物迁移

2324 个 `.fai.zip`（含 141 个 `format: 1` 旧容器）用新引擎整轮重生成；`state/` 写入前验证非空；`fcstd-port` 重装本仓 tgz（遵守「共享环境操作先问用户」）；产物库与 staging 的纯度复扫归零。

---

## 7. 验收标准（每阶段通用）

| 门禁 | 判据 | 失败处置 |
|---|---|---|
| G1 静态纯度 | 发射 calls 无 `cad.import_brep` / `cad.load(冻结形状)`；`assets/` 无 `.brp`；ledger 无 `shape-asset` 记为 translated | 产品不发货，gap reason `brep-dependency` |
| G2 结构等价 | 每个建模对象有 `source` + `parametricLevel`；L2 必须显式标记 | 不发货或降级登记 |
| G3 几何 parity | `parity-judge.py` 1e-5 全量通过；truth 与 STEP 同引擎代次 | 记为不一致，不得用 RUN-OK 顶替 |
| G4 可驱动 | 抽样参数扰动产生预期几何变化 | 记为 L2（不计入 L1 覆盖） |
| G5 静态判定 | 发射后运行期不得失败；RUN-FAIL 一律视为严重 bug | 修根因或转 KNOWN-GAP |
| 回归 | `r6-regression-gate.mjs` 零回归；全量测试绿 | 停止批次，逐条裁决 |
| 工程 | UTF-8 合法（fatal decode）、单文件 ≤1500 行、`npm test` + `tsc` 通过 | 中止提交 |

---

## 8. 工程纪律（必须写进每批次的执行清单）

- 本轮为 plan-only：只产出本文档，不实施、不运行 sweep、不修改 AGENTS.md、不写 faijs 仓；
- 永远不准同时跑多个后台任务；长任务分批复跑必须先等上一批主进程退出**并确认无孤儿进程**；
- 所有文本读写显式 UTF-8（Node `readFileSync(p,'utf8')` / `writeFileSync(p,t,'utf8')`；禁止 PS 5.1 裸 `Get-Content`/`Set-Content`/`>`）；机械跨文件改写后立即做 `TextDecoder('utf-8',{fatal:true})` 自检；
- 单文件 ≤1500 行；已超限的 4 个文件不再新增内容，新逻辑落新模块；
- 未经授权不回滚任何改动（包括 `git checkout --` / `git restore` / 手工改回 / 删新文件）；越界时停下如实汇报；
- 禁 git stash、禁 `--no-verify`、禁提交信息带 `Co-Authored-By`；显式 `git add <path>`；
- 只认真实门禁（`package.json` scripts、lefthook/CI 配置）；不为过门禁改预算阈值或 JSDoc prose；
- 禁止写任何日记 / memory 文件；
- 完成用户点名的那一件事后立即停下汇报，不擅自追加相邻任务。

---

## 9. 风险与负结果登记（预先写清，避免中途改口径）

| 风险 | 说明 | 预案 |
|---|---|---|
| **RUN-OK 大幅下降** | P1 门禁一落地，776 个 BREP 依赖产品（历史口径）立即不能发货 | 视为诚实代价，按 R-1 先例入册；KPI 改为「L1 覆盖 × parity pass」二维 |
| **parity 下降** | 删掉冻结几何后，重建几何可能与 truth 有微小差异 | 以 1e-5 为准；精度问题不得以"能跑"让步，宁可 KNOWN-GAP |
| **Python 对象不可逆** | 源档没有建模意图，L1 物理上不可达 | 按 D1 裁决；不得偷偷回到 BREP |
| **解析重建能力不足** | BRep 里的曲面/裁剪/缝合可能没有对应 faijs 构造 op | P4 跨仓立项；在此之前该族显式 KNOWN-GAP |
| **时间成本** | 全量 sweep 单轮约 10 小时（N-7 9 分片、约 10/16 14:44 → 10/18 00:34） | 分批复跑、单后台串行；抽样验证先行 |
| **测量假象** | TIMEOUT 受 120s/300s 阈值影响；compare 工具曾误吞 `*.pre-fix.json` 伪造回归 | 固定阈值、预扫描排除控制基线、逐条裁决 |
| **truth 侧缺陷** | `parity-20261011-summary` 中 437 个 truth 不可得（418 个「no readable root shapes」+ 19 gp_Quat 版本问题） | 先修 truth 覆盖率，否则 parity 分母不可信 |

---

## 10. 需要用户裁决的决策点

| # | 决策 | 选项 | 建议 |
|---|---|---|---|
| **D1** | 源档本身没有参数化定义的对象（Python proxy / 纯 Shape 载体）算什么 | (a) L2 解析重建并标记；(b) 逐族反推 L1；(c) 显式 KNOWN-GAP 不发货 | **(a)+(b) 组合**：常见族反推 L1，长尾 L2 标记，均不得 L3；若要求"零 L2"，则全部走 (c) |
| **D2** | 交付节奏 | (A) 一次性强制 L1（大量产品立即不发货）；(B) 先禁 L3、允许 L2 过渡、逐族升 L1 | **B**，因为 parity 基线只有 22.1%，一次性切断会让可验收面归零 |
| **D3** | `freecad/` shadow 是否保留 | 保留作审计证据 / 纯参数化产物中删除 | **保留**（审计价值高），但门禁确认 `model/**` 与 `assets/**` 不引用它 |
| **D4** | 两仓 `AGENTS.md`「bake 合法」条款 | 修订为 L2/L3 分层 / 保持不变（则与本需求冲突） | **修订**，需用户单独授权 |
| **D5** | 跨仓 faijs 改动 | 现在就在 `faijs/docs/plans/` 立子计划 / 等 P0 度量结果再立 | **等 P0**，用 unmapped 实测数据决定补哪些 op，避免凭印象立项 |

---

## 11. 本轮明确不做的事

- 不改 `src/**` 任何一行，不动 `build-fai-zip.ts` / `feature-translate.ts` / `codegen.ts`；
- 不删除或回滚任何现有 BREP 资产、产物、`state/` 数据；
- 不重跑全量 sweep / parity（重型任务，属 P0/P5，需单独排期与后台串行纪律）；
- 不在 `D:/Faicad/faijs/docs/plans/` 写跨仓计划（属 P4，需用户授权后另起）；
- 不修改两仓 `AGENTS.md`（属 D4）；
- 不写任何 memory / 日记文件。

---

## 附录 A：证据索引

| 主题 | 文件 / 位置 |
|---|---|
| 转换主管线 | `src/convert.ts`（unpack→solve→codegen→audit，144-701） |
| 草图全投影铁律 | `src/convert.ts:246-320`（`proj.unmapped.length === 0`） |
| 参数提升 | `src/convert.ts:518-540`、`src/params.ts`、`src/expressions.ts` |
| 参数化草图发射 | `src/codegen.ts:383-458`（`cad.sketch` + `plane` + `RADIAN`） |
| 死轮廓 / Draft 重建发射 | `src/codegen.ts:467-495`、`:521-617` |
| BREP 容器复制 | `src/build-fai-zip.ts:68-110` |
| 默认 baked 账本 | `src/container.ts:56-70` |
| shapeCarriers 收集 | `src/convert.ts:370-397` |
| `import_brep` 发射点 | `src/feature-translate.ts:796-829`（`shapeAssetCall`）、`:923-962`（降级分支） |
| 白名单 26 类 | `src/feature-translate.ts:115-166` |
| 链头资产 | `src/codegen.ts:979-999` |
| 实体门禁 | `src/product-viability.ts:33-105` |
| CLI 契约 | `src/cli.ts:1-39` |
| N-7 复扫结论 | `out/n7-regression-report.json`（3548 清单 / RUN-OK 2722 / 3 回归） |
| N-5 序号域漂移 | `docs/plans/2026-10-16-ordinal-domain-drift-plan.md` |
| N-7.3 帧失配根因 | `docs/analysis/2026-10-17-n73-fillet-edge-lineage-fix.md` |
| 历史阶段计划 | `docs/plans/2026-10-08-full0309-convergence-plan.md`、`docs/plans/2026-10-13-fcstd-port-next-phase-plan.md` |
| 全库画像 | `../fcstd-port/reports/library-profile.json` / `.md`（91 类 / 160331 约束 / 17166 表达式） |
| parity 唯一 KPI | `../fcstd-port/AGENTS.md`、`tools/parity-judge.py`、`out/parity-20261011-summary.json` |
| parity 工具链 | `../fcstd-port/tools/stage3-parity.mjs`、`step-invariants.py`、`export-fcstd-truth.py` |
| 批量转换报表 | `../fcstd-port/reports/batch-report.md`、`run-sweep.md`、`reason-cascade.md` |
| 产物纯度扫描 | 本次会话只读扫描 2324 个 `.fai.zip`（数据见 §3.2；未落盘、未改文件） |

## 附录 B：术语

- **bake / shape-asset**：把 FCStd 冻结几何当作已交付事实；本仓当前实现 = `cad.import_brep` 加载 `.brp`（L3），另有 `cad.profile` / `contour.json` 的几何固化（L2）。
- **honest gap / KNOWN-GAP**：转换期静态判定「无法保证运行期成功」→ 显式记录 reason、不发货。
- **RUN-OK / CONV-FAIL / RUN-FAIL / TIMEOUT**：`scripts/rebased-sweep.ts` 的产品状态；只反映「跑没跑出 STEP」。
- **parity pass**：`parity-judge.py` 的 1e-5 相对容差几何一致性判定；fcstd-port 唯一 KPI。
- **L0/L1/L2（草图）**：`classifySketch` 的求解保真级别（与本文 L1/L2/L3 参数化阶梯是**不同**的口径，勿混淆）。
- **edge-remap**：转换期预演特征链、把 FCStd `EdgeN` 映射到运行期序号的机制。
