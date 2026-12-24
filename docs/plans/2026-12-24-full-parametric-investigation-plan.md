# 全参数化移植调查方案：fcstd → faijs 的「真参数化 vs 固化」

- 日期：2026-12-24
- 归属：`C:\my\Faicad\faijs-freecad`（转换层与度量）；涉及 `../faijs` 内核的能力项单独标注
- 文档性质：**调查方案**。只做现状度量、口径统一与缺口清点，不含实施；实施计划以 `docs/plans/2026-11-11-forced-parametric-fcstd-plan.md`（P0–P5）为准，本方案细化其 P0 与「全参数化」目标之间的调查动作
- 上游证据：`docs/analysis/2026-12-19-p1-stratified-baseline.md`（300 件分层基线）、`src/parametric-purity.ts`、`src/l3-prime.ts`、`scripts/purity-census.mjs`

> **政策基准（2026-12-24 用户裁决，最高优先，与下文冲突时以此为准）**
>
> 本项目的目标是**把每一个 fcstd 都转成可运行的 faijs**，并**尽量通过参数化建模**完成。
> 出路优先级固定为：**L1 结构参数化 → L2 profile/解析重建 → L3 导入兜底**。
> - 认证后的 L3′ 导入是**合法终点**，不是失败、更不是 block；「不发货」不再作为任何路线的结论。
> - **唯一的真 gap**：连导入资产都不存在或不可核验（源档自身缺陷）。
> - 不存在 `blocked`/`blocker` 这类拒发状态；内核能力缺口一律登记为**上游待补能力清单（信息项）**。
> - 效果不能回退：不得把已经能转换、能发货的样本变成不转换。
>
> 因此下文 §4.1 的「零 L3」目标强度、§7 的 D1/D2/D6 选项中「全部 KNOWN-GAP / 禁 L3′」
> 一支**均已废止**；§6 的「L3′ 出口泛化」不再是风险，而是预期行为。本方案的
> 度量与调查动作仍然有效，只是解读口径按上述政策更新。

---

## 0. 结论摘要（先给数字）

对 3,191 个 `.FCStd` 的分层抽样 300 件，**当前 HEAD 实测**（2026-12-24 复跑，`@faicad/faijs-freecad` 0.36.0 / `@faicad/faijs` **0.52.1** / git `8173db8`），并与 2026-12-19 基线（faijs 0.50.2 / `dfa802b`）对照：

| 口径 | 当前 HEAD | 2026-12-19 基线 |
|---|---:|---:|
| CONVERTED | **300 / 300（100%）** | 258（86.0%）；GAPPED 41；TIMEOUT 1 |
| 产品级 L1（现行报告口径：有 `createSketch` 且无 BREP/重建 op） | 145（48.3%） | 163（54.3%） |
| **「严格全参数化」产品**（≥1 个 `native` 几何对象，且 `rebuilt`/`L3′`/`gap` 对象数均为 0） | **187（62.3%）** | 205（68.3%，全行口径含 GAPPED） |
| 产品级 L2（`profile`/`sketchOnPlane`/contour） | 37（12.3%） | 38（12.7%） |
| 产品级 L3′（认证冻结） | **75（25.0%）** | 55（18.3%） |
| 产品级 L0 | 43（14.3%） | 43（14.3%） |
| 含任一固化对象（`rebuilt` 或 `L3′`）的产品 | 113（37.7%） | 95（31.7%） |
| 无任何 BREP 冻结加载（`importBrepCalls == 0`）的产品 | 225（75.0%） | 244（81.3%） |
| 混合产品（同产品既有 `createSketch` 又有 `import_brep`） | 51 | 40 |
| 对象级 `native` | 2,873 | 2,762 |
| 对象级 `rebuilt` | 145 | 141 |
| 对象级 `L3-prime` | **1,376** | 1,039 |
| 对象级 `datum` | 2,666 | 2,715 |
| `cad.import_brep` 字面调用点（下界） | 1,289 | 1,039 |
| `assets/*.brp` / L3′ 认证资产 | **1,376** | 1,039 |

（比例为样本率，未按分层帧加权；加权外推须沿用基线报告的 Horvitz–Thompson 权重，本方案 S5 处理。对象级账目自洽：HEAD `translated` 4,394 = `native` 2,873 + `rebuilt` 145 + `L3′` 1,376；另有 `python-baked` 716、`preserved-only`/`datum` 2,666、`skipped-empty` 2。冻结侧账目亦闭合：L3′ 对象 1,376 == `.brp` 成员 1,376；`cad.import_brep` 字面调用仅 1,289，是**下界**而非真实加载数，差值 87 的机制见 §5.0 差异 3。）

四条要点：

1. **「真参数化」的答案取决于口径，现行报告口径低估 42 件**。`purity-census.mjs:187-192` 用「有没有 `createSketch` 调用」作 L1 代理判据，于是 42 件纯 primitive 参数化产品（`Mechanical Parts/Fasteners/Bolt Clearance Hole Cylinders/*`，op 仅 `cad.cylinder` + `cad.place`，无草图、无 BREP、无重建）被判 L0。它们完全符合 `parametric-purity.ts` 的 `native` 定义（`translated` 且 calls 无 BREP/重建 op），两个基线期恒定 42 件——是度量口径缺陷，不是引擎漂移。**按对象级严格口径，真参数化产品 187/300 = 62.3%**（旧 205/300 = 68.3%）；现行报告口径 145/300 = 48.3%。
2. **覆盖率与参数化率反向运动——这是当前最重要的趋势**。GAPPED 41 件清零（转换覆盖率 86%→100%），但其中绝大多数转入 L3′ 认证冻结：L1 净减 18 件，L3′ 产品净增 20 件、对象净增 337（+32%）。「能发货」与「真参数化」在当前引擎上首次明显脱钩。
3. **固化增量几乎全部落在白名单修饰/基本特征上，纯 Shape 载体未增反降**。类型维度（旧→新）：`PartDesign::Fillet` 4→136、`Part::Extrusion` 14→112、`Part::Sweep` 0→48、`Part::Cut` 0→22、`Part::Chamfer`+`PartDesign::Chamfer` 0→32、`Part::Fillet` 0→15、`PartDesign::Mirrored` 0→9，甚至出现 `Sketcher::SketchObject` 0→3；而 `Part::FeaturePython` 797→797、`App::FeaturePython` 16→16 不变，`PartDesign::Pocket` 20→4、`Part::Compound` 11→3、`Part::SubShapeBinder` 6→0、`Part::Mirroring` 5→0 下降。reason 维度：最大单项 `draft-array-frozen` 362 是 **reason 细分而非新增冻结**（`Doors_windows.FCStd` 的 339 个 `Part::FeaturePython` 旧引擎就已是裸 `shape-asset`），真正的迁移项为 `fillet-edge-lineage-unresolvable` 族 103、`sweep-nonreplay-input` 46、`extrusion-shell` 36、`chained-dressup` 30、`cut-over-frozen-sweep` 22。相比之下 `cad.profile` 全库仅 1 次发射，L2 形态仍是 `sketchOnPlane`（185）+ contour 资产。
4. **KNOWN-GAP 机制事实上空转**。`gapReasons` 为空，403 条显式 gap 归零，全部被 L3′ 登记吸收。在旧政策下这被视为风险（"不发货"消失）；**按 2026-12-24 政策更新，这是预期结果**——L1/L2 不可行时导入是合法终点（见文首政策基准）。仍需 S1/S3 核验的是「登记四元组是否真实」，而非「用了 L3′」。

> 结论：以当前 HEAD 计，**严格全参数化产品 187/300（62.3%）**，含固化对象的产品 113/300（37.7%），其中冻结加载 75 件（25.0%）为绝对主体。若只看现行报告 L1 口径会低估到 48.3%；若只看 12-19 旧基线（163、205）会得出更乐观的结论——引擎升级把「显式拒绝」换成了「认证冻结 + 全量出货」（政策更新后的预期形态），必须以本复跑为准；剩余提升空间在参数化率（L1/L2），不在「消灭 L3′」。

---

## 1. 口径定义：什么叫「真参数化移植」，什么算「固化」

### 1.1 四级阶梯（与 `src/container.ts:40`、`src/parametric-purity.ts:154-170` 一致）

| 级别 | 判定（转换期静态事实） | 典型 op / 资产 |
|---|---|---|
| `native`（L1） | `gen.disposition === 'translated'` 且 calls 中无 BREP 依赖、无重建 op | `cad.createSketch` + `cad.extrude/subtract/union/revolve/...` + `const p_*` 表达式绑定 |
| `rebuilt`（L2） | calls 含 `cad.profile` / `cad.sketchOnPlane`，或 artifacts 含 `.contour.json` | 从落盘几何读出解析轮廓/曲线后重新发射构造 op |
| `L3-prime`（L3′） | `reason === 'shape-asset'` 且 provenance 四元组合规（asset + sha256 + l1Attempt + l2Attempt + apiChecked） | `cad.import_brep({ asset })` + `assets/<key>.brp` |
| `gap` | 导入资产缺失/不可核验（唯一真 gap 情形；AGENTS.md 2026-12-24） | — |
| `datum` | `disposition === 'preserved-only'` | 结构 / 基准 / 数据载体 / FEM / 图纸页面 |

标注优先级：`L3-prime` > `gap` > `rebuilt` > `native` > `datum` > `undefined`（`python-baked` / `skipped-empty` 刻意不标）。

### 1.2 「固化」的两条精确路径

本仓转换产物中的「固化」只有两种形态，必须分开计量：

1. **硬冻结（L3/L3′）**：`cad.import_brep({ asset })` + 容器 `assets/*.brp`。这是唯一的 `FROZEN_LOAD_OPS`（`parametric-purity.ts:46`）。P1 起不再无条件复制 `.brp`，只有通过 L3′ 认证的资产才写入（`build-fai-zip.ts:9-16`、`convert.ts` 登记循环）。
2. **几何固化（L2）**：`cad.profile`、`cad.sketchOnPlane`、`assets/*.contour.json`（`parametric-purity.ts:49,162-163`）。它们**不加载 BREP**，几何等价但没有驱动参数与约束，属于合法过渡，但**不计入 L1 覆盖率**。

**澄清一个常见口误**：本仓**没有 `import_step` 路径**。全仓转换发射面只有 `cad.import_brep`；STEP 文件只出现在真值采集与 parity 判定通道（`scripts/fcstd-truth-worker.py`、`parity-judge-fc.py`），不是产物形态。因此「固化为 import step」在本项目语境下应理解为「固化为 `import_brep` 冻结加载」。

### 1.3 产品级判定的局限（本方案要补的口径）

现有产品级 level 实际由 **op 计数代理判据**决定（`purity-census.mjs:187-192`）：认证登记对象数 > 0 → L3′；否则 `importBrepCalls > 0` → L3；否则 `profileCalls/sketchOnPlaneCalls/contourAssets > 0` → L2；否则 `sketchCalls > 0` → L1；否则 L0。它与对象级 `levels`（`parametric-purity.ts`）是两套口径，已实测出两处偏差：

- **低估**：L1 要求「有 `createSketch` 调用」，而 `native` 允许无草图参数化 primitive。42 件纯 `cad.cylinder` + `cad.place` 的螺栓孔圆柱产品（两个基线期恒定）被判 L0，实际无任何固化。严格口径下它们是全参数化的。
- **掩盖混合**：51 件产品同时含 `cad.createSketch` 与 `cad.import_brep`，被统一记为 L3′，其参数化比例不可见；含 `rebuilt` 对象的产品 59 件，其中 22 件因同时有 native 而仍报 L1。
- **不可反查**：产品级 level 无法回答「整件所有几何对象是否均为 `native`」。

因此本方案 S1 增加**对象级 × 产品级交叉**统计（见 §5.1），并定义「纯净产品」（本报告称**严格全参数化**）= 至少一个 `native` 几何对象，且 `rebuilt`/`L3-prime`/`gap` 对象数均为 0。注意其数值**高于**现行 L1 产品数（187 vs 145），因为 L1 是代理判据而非对象级事实。

---

## 2. 历史基线数字（2026-12-19，faijs 0.50.2）

> 本节是**对照基线**，用于度量引擎漂移与口径延续性；「当前」结论以 §0 与 §5.0（HEAD 0.52.1 复跑）为准。本节数字沿用基线报告，未重算。

### 2.1 语料、抽样与复现

语料 `C:\git\F-CAD\FreeCAD-library`，实测 3,191 个 `.FCStd`（另有 102 个 `.FCStd1` 备份，排除）。分层：顶层目录 × 密度档（`.brp` 条目数三分位 t1=2、t2=8）。300 件配额按层大小比例分配，层内等步长取点，重跑逐行一致。

```bash
node node_modules/tsx/dist/cli.mjs scripts/p1-stratified-sample.ts \
  --corpus 'C:\git\F-CAD\FreeCAD-library' --n 300
node node_modules/tsx/dist/cli.mjs scripts/purity-census.mjs \
  --only out/p1-stratified-sample.txt --corpus 'C:\git\F-CAD\FreeCAD-library' \
  --out out/p1-baseline.json --buckets out/p1-baseline-buckets.md
```

单轮 300 件实测约 3–4 分钟（均值 0.7 s/件，最慢 24 s；超时阈值 120 s/件）。这一成本意味着本方案的所有普查步骤都可以高频复跑，不需要省着用。

### 2.2 状态与阶梯

| 判定 | 样本 | 外推（N=3,191） |
|---|---:|---:|
| CONVERTED | 258（86.0%） | ≈2,771（86.8%） |
| GAPPED（显式 KNOWN-GAP，不发货） | 41（13.7%） | ≈410（12.8%） |
| TIMEOUT | 1（0.3%） | ≈11 |

阶梯（产品级）：L1 163（54.3%）/ L2 38（12.7%）/ L3′ 55（18.3%）/ L0 43（14.3%）。

发射面速览（样本 op 计数）：`extrude` 1,125、`createSketch` 1,092、`import_brep` 1,039、`subtract` 504、`union` 395、`place` 360、`revolve` 230、`sketchOnPlane` 205、`compound` 161、`sweepRaw` 58、`fillet` 14、`loft` 12、`helix` 4、`chamfer` 3；**`cad.profile` 0**。

### 2.3 对象级构成（300 件样本合计）

| `parametricLevel` | 对象数 | 占比（已标注 6,657） |
|---|---:|---:|
| `native` | 2,762 | 41.5% |
| `rebuilt` | 141 | 2.1% |
| `L3-prime` | 1,039 | 15.6% |
| `datum` | 2,715 | 40.8% |
| `gap` | 0 | 0% |

另有意料之中的未标注量：`python-baked` 716、`baked` 400、`skipped-empty` 2（这些对象不进阶梯）。

### 2.4 L3′ 冻结件的类型构成

| 对象类型 | 对象数 | 产品数 | 性质 |
|---|---:|---:|---|
| `Part::FeaturePython` | 797 | 25 | Draft/Arch proxy，无建模历史 |
| `Part::Feature` | 131 | 22 | 纯 Shape 载体 |
| `PartDesign::Pocket` | 20 | 6 | 白名单类型但基面/轮廓不可解时的 fallback |
| `App::FeaturePython` | 16 | 3 | Arch proxy |
| `Part::Extrusion` | 14 | 2 | 非草图 profile |
| `Part::Compound` | 11 | 4 | 成员不可解 |
| `PartDesign::ShapeBinder` / `Part::SubShapeBinder` | 7 / 6 | 3 / 1 | 引用语义未建模 |
| `Part::Thickness` / `PartDesign::Thickness` | 7 / 1 | 4 / 1 | 无对应 op |
| `Part::Mirroring` / `PartDesign::MultiTransform` / `Part::MultiCommon` | 5 / 1 / 1 | 1 / 1 / 1 | 源缺失 / 未实现 |
| 其余（Fillet/Hole/AdditiveBox/AdditivePipe/Sphere/Cylinder/Part2DObjectPython） | 22 | 9 | 各细分 fallback |

冻结件最多的产品：`Doors_windows.FCStd` 375、`Adirondack Chair.FCStd` 216、`20ft-container.FCStd` 139、`AmboVent Ventilator.FCStd` 76。

### 2.5 未发货缺口（41 个 GAPPED 产品、403 条 gap）

| 组 | family（样本次数） | 小计 |
|---|---|---:|
| 边血统与基面 | fillet-edge-lineage-unresolvable 74、fillet-missing-base 67、chamfer-* 29 | 170 |
| 特征依赖链 | extrusion-missing-base 71、groove-missing-base 39、cut-missing-dependency 15、multifuse-missing-dependency 13、pad-missing-profile 2 | 140 |
| 草图闭环 | sketch-solved-no-closed-loop 44、sketch-projected-no-closed-loop 5 | 49 |
| 上游烘焙 | sweep-spine-baked-upstream 18、part-revolution-source-baked-upstream 2、loft-section-baked-upstream 1 | 21 |
| 其他 | shape-asset-broken 19、no-solid-geometry 2、delta-exceeds-t1 1、no-statements 1 | 23 |

### 2.6 与几何正确性的关系（重要读法）

CONVERTED 只表示转换期静态判定通过。300 件全链 parity（freecadcmd 真值 v3，1e-5）：converted 254、ran 243、配对判定 **MATCH 212 / MISMATCH 31**（P1 修复后 218/28；D/§7 per-solid 拆分后 223/25）。31 件 MISMATCH 的 gaps 与 checkErrors **全为 0** —— 转换器自认为成功但几何不符。因此「参数化比例」必须与「parity pass」二维联报，不能互相顶替。

---

## 3. 固化路径代码坐标（分流点清单）

### 3.1 入口清单现状（对照原计划 §3.1）

| # | 位置 | 现状 |
|---|---|---|
| E1 | `build-fai-zip.ts` 的 `freecad/` shadow | **保留**（审计源档，门禁确认 `model/**`、`assets/**` 不引用它） |
| E2 | `assets/*.brp` 无条件复制 | **已封**（P1 移除；仅 L3′ 登记资产由 `convert.ts` 写入） |
| E3 | `initialDisposition` 默认 baked | **已改**（初始态 `unclassified`/`pending-sketch-channel`） |
| E4 | `convert.ts` 收集 `shapeCarriers` | **仍在**（纯 Shape 载体进入翻译器的入口，合法但决定后续是否冻结） |
| E5 | `shapeAssetCall()` `feature-translate.ts:1792-1809` | **仍在**（约 50 个调用点，全部经 L3′ 认证才放行） |
| E6 | SubShape 载体直发 | **仍在**（`:2891-2902`） |
| E7 | 非白名单 + `.brp` 即 import_brep | **仍在**（`:2910-2932`） |
| E8 | `chainBaseAsset`（Body 链头即冻结资产） | **仍在**（`codegen.ts` F 组） |
| E9 | `product-viability` 认可 import_brep 为实体来源 | 部分弱化（新增 `modelKind`，2D/曲面/标注放行，见 qq 计划） |
| E10 | L1/L2 草图 `assets/*.contour.json` | **仍在**（`convert.ts:1098-1115`，属 L2 资产） |
| E11 | `cad.profile` 死轮廓回退 | **仍在**（`codegen.ts:670-673`，样本 0 触发） |
| E12 | 两仓 `AGENTS.md`「bake 合法」条款 | 待修订（需用户授权） |
| E13 | CLI exit 契约 | 已扩展（P1 后 L3 依赖即 exit 2） |

### 3.2 类型分流主闸门

`WHITELIST`（`feature-translate.ts:631-681`）实测 **24 类**：`Part::Box/Cylinder/Cut/MultiFuse/Extrusion/Fuse/Chamfer/Fillet/Mirroring/Revolution/Sweep/Loft/Helix/Compound/Sphere`、`PartDesign::Pad/Pocket/Revolution/Groove/LinearPattern/PolarPattern/Mirrored/Fillet/Chamfer`。

非白名单对象的处置阶梯（`feature-translate.ts:2891-2932`，严格按序）：

1. 有 `SubShape` 的载体 → `translated` + `import_brep`（reason `shape-asset`）；
2. 有 Shape 资产 → `translated` + `import_brep`（reason `shape-asset`）；
3. `isPythonOpaque`（属性证据：`Python`/`Proxy`/`App::PropertyPythonObject`）→ `python-baked`；
4. `Part::Feature`：有载体 → `translated` 零调用（`shape-asset`）；无载体 → `baked`（`shape-asset-missing`）；
5. 其余 → `baked`（`type-not-whitelisted: <type>`）。

结构性对象根本不过翻译器（`codegen.ts:845` + `src/structural-types.ts`）。前置闸门还有破损资产门（`:2191`）与重算守卫（`:2876-2890`）。

全库画像 **91 类对象**（2026-11 定版），与白名单差额 67 类；未覆盖大族：`Part::FeaturePython` 2101、`App::FeaturePython` 1459、`Part::Feature` 1359、`Part::Part2DObjectPython` 766、`App::Part` 682、`Spreadsheet::Sheet` 576、`App::Link*` ~126、`PartDesign::ShapeBinder` 71、`Part::MultiCommon` 50、`PartDesign::MultiTransform` 42、`Part::Thickness` 34、`PartDesign::Hole` 33、`PartDesign::AdditivePipe` 22、`App::VarSet` 39。

### 3.3 `import_brep` 发射面

两个构造 helper（`shapeAssetCall`、`frozenShapeFallback` `:1792-1834`）+ 两处字面直发（`codegen.ts:705-719` 草图冻结兜底、`codegen.ts:2012-2024` 陈旧 Body 终端）+ 约 50 个族级调用点，均携带 `shape-asset: <family> [<detail>] fallback` 形式 reason，覆盖 Pad/Pocket/Extrusion/Revolution/Groove/Patterns/Mirrored/MultiTransform/Fillet/Chamfer/Sweep/Loft/Helix/Draft Array/offset。全部须经 `convert.ts` 的 L3′ 登记（`l3-prime.ts:183-254` 三条判据：source 已登记、资产在容器内且 sha256 相符、无死登记、无无登记 `.brp`）。

### 3.4 L2 固化面

- `cad.profile`：唯一发射点 `codegen.ts:670-673`，触发条件是「草图无 `sketchInputs`（未进 `createSketch`）但解出的轮廓可用」，reason `sketch-profile-fallback`；无 `l1Attempt/l2Attempt` 记录（provenance 只服务 L3′）。
- `cad.sketchOnPlane`：开线框兜底（`codegen.ts:616-626`）、Draft 图纸重建（`codegen.ts:802-824`，源数据 `draft-draw.ts` 从冻结 `.brp` 抽解析边）、以及 `feature-translate.ts:2241-2647` 的 `Part::Feature`/`MultiCommon` 建设性重建分级（face / pocket-prism / prism / revolute 等）。
- `assets/*.contour.json`：`convert.ts:1098-1115`，对 `verdict.level !== 'L0'` 的草图写轮廓资产。

### 3.5 其他不透明路径

`python-opaque`（`python-baked` 716）、`type-not-whitelisted`（`baked` 400）、`shape-asset-broken`、外部几何解析失败（汇总为 `external-geometry-unresolved`，L2）、陈旧 Body（转 L3′）、结构/容器（`preserved-only`）。

---

## 4. 要做到「全部用 fcstd 参数化语义移植」，需要做什么

### 4.1 目标定义（沿用原计划 §1.2 与决策点 D1/D2）

**（2026-12-24 裁决后重写）**：原三种「零 L3 / 否则 KNOWN-GAP」的强度**已废止**——它会把可转换产品变成不转换，违反「效果不能回退」。现行唯一目标：

- **全量转换 + 参数化率最大化**：每个对象在转换期静态择一落地，优先级 **L1 结构参数化 → L2 profile/解析重建（标 `rebuilt`）→ L3′ 认证导入（合法终点，标 `L3-prime`）**。
- **追求方向**：把尽可能多的 L3′/L2 对象升级为 L1——逐族反推 FreeCAD 属性 → faijs op 的语义映射（即原 (c) 的方法论），但**不以拒绝转换为代价**。
- **仅当**连导入资产都不可核验（缺失 / 空文件 / 非 CASCADE 文本）才记显式 gap。

### 4.2 缺口分类与能力项

原计划 §4 的 A–E 五类仍然成立，本方案把它落到可调查的检查项：

| 类 | 缺口 | 可调查的判据 |
|---|---|---|
| A. FCStd 语义 | attachment/Support 链、UpToFace/Midplane/ToLast、Python proxy 属性、ShapeBinder/Link 语义 | 逐族探针：属性集 → 语义映射是否存在；样本失败原因分布 |
| B. faijs 能力 | 白名单 24/91 类；`Thickness`/`Hole`/`AdditivePipe`/`MultiCommon`/`MultiTransform`/`Offset` 无 op；约束 `InternalAlignment`/`Block`/`Weight` 的 unmapped；解析曲面 → 构造 op 缺失 | 对全库约束枚举做 `fromFreeCadConstraints` unmapped 实测；对 67 个未覆盖类逐类立「有 op / 无 op」表 |
| C. 静态可判定性 | 拓扑序号域漂移、edge 血统、360° 贴轴回转退化 | `fillet/chamfer-edge-lineage-unresolvable` 残族按 (可修/可判失败/判不了) 三分类；需要 faijs 暴露运行期 roleTable/TopoRef |
| D. 度量门禁 | 产品级 level 只数 op；缺「纯净产品」口径 | 本方案 S1 新增对象级交叉与纯净产品计数 |
| E. 产物同步 | dist/tgz 与旧 `.fai.zip` 不同步 | 重生成一轮全库产物并复扫（不在本调查范围，列入依赖） |

### 4.3 逐族路线（对象数取自 2026-11 全库画像）

| 族 | 对象数 | 现状 | 目标路线 | 主要依赖 |
|---|---:|---|---|---|
| `Part::FeaturePython` | 2,101 | L3′ 797 | 按 Proxy 分组语义反推（L1）；长尾 L2 | A + B（跨仓 op 面） |
| `App::FeaturePython` | 1,459 | L3′ 16 | Arch Wall/Structure 等反推 | A + B |
| `Part::Feature` | 1,359 | L3′ 131 | 上游可反推则 L1，否则解析重建 L2 | A + B（解析构造 op） |
| `Part::Part2DObjectPython` | 766 | 部分 L2（draft-draw） | 扩曲线族与 3D Placement，已是 L2 模板 | B |
| `ShapeBinder`/`SubShapeBinder`/`App::Link*` | ~200 | L3′ 13 | 改引用语义：引用上游变量而非导入形状 | A |
| `Spreadsheet::Sheet` / `App::VarSet` | 576 / 39 | 数据载体（datum） | 参数提升与表达式绑定（`expressions.ts`/`params.ts`） | D（可驱动性） |
| `MultiCommon` / `MultiTransform` / `Thickness` / `Hole` / `AdditivePipe` / `Offset` / `Draft` | ~180 | L3′ 或 gap | 新增翻译分支（每族一 commit + 静态判据 + e2e） | B（跨仓 op） |
| 白名单 24 类 | — | 多数 L1 | 核查是否被 E7 抢先降级（box 参数互换等已知缺陷） | 转换器 bug 修复 |

### 4.4 依赖链

转换器侧（本仓）的上限受 faijs 内核能力约束。硬依赖顺序：

1. **faijs 约束投影补齐**（`InternalAlignment` 2067 条、`Block` 355、`Weight` 177 的 unmapped 实测）——决定草图能否进 L1；
2. **解析曲线/曲面 → Shape 的构造 op**——决定 L2 覆盖面；
3. **edge 血统 / roleTable 向转换期暴露**——决定 `fillet/chamfer-*` 残族是「可修」还是「判不了」；
4. **特征 op 选项面**（thickness/hole/pipe/multicommon/transition/closed 等）——决定白名单外类型能否 L1。

按铁律，任何改 `../faijs` 的计划须先在 `faijs/docs/plans/` 立项并经审核。因此本方案只产出**能力需求清单**，不写跨仓实施。

### 4.5 不可能三角（提前说清）

「静态可判定（禁止运行期尝试）」「零 L2（不许几何固化）」「支持全部 3,191 件」三者不可同时成立——Python proxy 类源档本身不含建模意图，强制零 L2 就只能把可转换产品打成不转换（**已废止的做法**）。**现行解**：保住「全量转换 + 静态可判定」，用 L2/L3′ 承接长尾，同时逐族把能反推的对象升上 L1（不牺牲覆盖率）。取舍点见 §7 D2（已按政策更新重写）。

S0 的 42 件迁移正是这个三角的现实投影：当前引擎选择了「支持全部 + 静态可判定」，代价是含固化对象的产品达 113/300（37.7%，其中冻结加载 75 件），且新增冻结几乎全部是白名单修饰/基本特征（Fillet/Chamfer/Sweep/Cut/Extrusion，见 §5.0 差异 1）——**这些恰恰是最接近 L1、最值得救的一部分**。

---

## 5. 调查执行步骤

### 5.0 S0 — 用当前 HEAD 复跑基线（已完成，结果见下）

- **目的**：把 2026-12-19 基线（faijs 0.50.2）更新到当前 HEAD（faijs 0.52.1），取得「目前」的权威数字并识别漂移项。
- **输入**：同一 300 件样本清单 `out/p1-stratified-sample.txt`；语料 `C:\git\F-CAD\FreeCAD-library`。
- **方法**：`purity-census.mjs` 原样复跑，输出 `out/purity-baseline-head.json` + `out/purity-baseline-head.md`（本机证据，不入 git）。
- **判据**：逐行 diff 两份 baseline（status / gaps / purity / mapping / l3Prime），差异项逐条归因到具体提交（0.51.2 角度弧度、multiSolid、布尔守卫、Body 链、容器修复等）。
- **实测耗时**：纯转换累计 6.8 分钟（均值 1.4 s/件、最慢 45.8 s），但每产品一个独立 tsx 子进程的启动开销使 wall-clock 达 **20–30 分钟**。后续复跑建议 `--limit/--skip` 分片，或改成单进程批处理以省启动开销。
- **结果（已完成）**：

| 维度 | 旧基线 0.50.2 | 当前 HEAD 0.52.1 | 变化 |
|---|---:|---:|---|
| CONVERTED / GAPPED / TIMEOUT | 258 / 41 / 1 | **300 / 0 / 0** | 42 件全部转为 CONVERTED |
| 产品级 L1 / L2 / L3′ / L0（op 计数口径） | 163 / 38 / 55 / 43 | **145 / 37 / 75 / 43** | L1 −18，L3′ +20 |
| **严格全参数化产品**（对象级） | **205（68.3%）** | **187（62.3%）** | −18 |
| 含任一固化对象的产品 | 95 | **113** | +18 |
| 无 BREP 冻结加载的产品 | 244 | **225** | −19 |
| 对象级 native / rebuilt / L3′ / datum | 2762 / 141 / 1039 / 2715 | **2873 / 145 / 1376 / 2666** | L3′ +337 |
| `import_brep` 字面调用点 / `.brp`（=L3′ 认证资产） | 1039 / 1039 | **1289 / 1376** | 调用 +250，资产 +337 |
| gap reason 桶 | 403 条（5 组） | **空** | 全部清零 |

（严格全参数化/含固化产品两行按全 300 行统计，旧基线 205 含 41 个 GAPPED 产品；旧基线 CONVERTED 子集为 191。）

三处需要解释的差异（已定位到机制，细节见 §5.1 待查项）：

1. **GAPPED 41 件不是被修好，而是改走认证冻结；且增量集中在白名单特征而非 Shape 载体**。`gapReasons` 从 403 条变空，同期 L3′ 对象 +337。按类型分解（旧→新，只列有增减的）：`PartDesign::Fillet` 4→136（+132）、`Part::Extrusion` 14→112（+98）、`Part::Sweep` 0→48、`Part::Cut` 0→22、`Part::Chamfer` 0→18、`Part::Fillet` 0→15、`PartDesign::Chamfer` 0→14、`PartDesign::Mirrored` 0→9、`Part::MultiFuse` 0→5、`Sketcher::SketchObject` 0→3、`Part::Revolution` 0→2、`PartDesign::Pad` 0→2；而纯 Shape 载体几乎未动（`Part::FeaturePython` 797→797、`Part::Feature` 131→139、`App::FeaturePython` 16→16），部分还下降（`PartDesign::Pocket` 20→4、`Part::Compound` 11→3、`Part::SubShapeBinder` 6→0、`Part::Mirroring` 5→0、`Part::Part2DObjectPython` 3→0）。**含义：这些 Fillet/Extrusion/Sweep/Cut/Chamfer 都是白名单内本应走 L1 的特征，因边血统或上游链不可解而落入 L3′——是最接近 L1、最值得救的一批。**

   reason 维度（HEAD 1,376 条，归一后）：最大单项 `draft-array-frozen` 362，但它是**reason 细分而非新增冻结**——`Doors_windows.FCStd` 的 339 个 `Part::FeaturePython` 在旧引擎就已是裸 `shape-asset`（该件旧基线 L3′ 375、GAPPED，现 L3′ 446、CONVERTED，同批对象的 reason 由裸 `shape-asset` 变为 `draft-array-frozen`）。真正的「拒绝→冻结」迁移在：裸 `shape-asset` 994→688（−306，因为 Draft Array 被细分出去）、`fillet-edge-lineage-unresolvable` 族 103、`sweep-nonreplay-input` 46、`extrusion-shell` 36、`chained-dressup` 30、`cut-over-frozen-sweep` 22、`chamfer-edge-lineage-unresolvable` 6。原 `fillet/chamfer-edge-lineage-unresolvable`（旧 gap 74+29 条）、`sweep-spine-baked-upstream`（18）、`extrusion-missing-base`（71）等 gap family 在产物中消失，被上述冻结 reason 取代。**即：边血统/上游链不可解的对象，由「显式拒绝」改成了「冻结放行」。**
2. **`baked` 账本 400 → 0，但这不是「修好」而是重新分流**。旧基线 400 个 `baked` 对象在当前引擎的 `counts.baked` 里为 0，`translated` 3,936→4,394（+458）：其中 L3′ +337、`native` +111、`rebuilt` +4，余 6 为旧基线「translated 但无 level 标注」的既有账目裂缝（旧 translated 3,936 vs native+rebuilt+L3′ = 3,942）。S1 需核验：这 400 件是否都有一条明确的新 level/op 承接，有无凭空消失（旧基线 `Part::Mirroring` 5、`Part::Compound` 11→3、`Part::SubShapeBinder` 6→0 等下降项尤须逐件交代）。
3. **`cad.import_brep` 字面调用点 1,289 < 认证资产 1,376**，差 87，集中在 15 件产品（最大 `Digital_caliper.FCStd` 23、三件 Mannequin 各 13）。单件实证（解包 `Digital_caliper`：字面调用 15、`assets/*.brp` 38、L3′ 登记 38，provenance↔容器**双向闭合**、`gaps=0`）说明差值**不是**死登记或资产缺失，而是「字面调用点」与「实际加载资产」两套口径：`convert.ts:1142-1156` 按 `gen.calls` 逐条登记，而代码文本中一个加载点可能服务多个逻辑对象，或资产由运行时按账本自动装配。**结论：冻结依赖的真实度量是 1,376 个认证资产（= L3′ 对象数 = `.brp` 成员数，三者账目完全闭合），1,289 只是字面调用下界**；S1 需定论该机制，并警惕任何以「调用次数」论证固化规模的做法。

### 5.1 S1 — 对象级台账交叉统计（新增脚本）

- **目的**：把「多少真参数化」从产品级下钻到对象级，并定义「纯净产品」口径（§1.3）。
- **输入**：S0 的 baseline JSON（含 `rows[].mapping.levels/dispositions`、`rows[].l3Prime`、`rows[].purity.opHistogram`）。
- **方法**：扩展一个只读聚合脚本（建议 `scripts/purity-cross-tab.mjs`），输出：
  1. `parametricLevel × disposition` 交叉表（含 `undefined` 列）；
  2. `parametricLevel × 根对象类型`（对 `L3-prime` 已有，扩展到 `rebuilt`/`native`）；
  3. 每产品 `(native, rebuilt, l3prime, gap)` 四元组 → 直方图 + 「纯净产品」计数（四元组中 native>0 且其余为 0）；
  4. 混合产品清单（同一产品既有 `native` 又有 `rebuilt`/`L3-prime`）及其产品数；
  5. **S0 三项异常的逐条核查**：① `baked` 400→0 的去向（400 件是否都有新 level/op 承接，逐件列出；重点核 `Part::Mirroring` 5→0、`Part::Compound` 11→3、`Part::SubShapeBinder` 6→0 等下降项）；② 字面调用 1,289 vs 认证资产 1,376 的差值 87（已实证集中在 15 件、`Digital_caliper` 单件 15 调用 vs 38 资产且 provenance↔容器双向闭合、`gaps=0`，需定论机制是「一次加载服务多个逻辑对象／运行时按账本装配」还是「calls ledger 与产物代码脱节」，并据此确定冻结规模的官方口径——建议直接用认证资产数）；③ GAPPED 清零清单（42 件 = 41 GAPPED + 1 TIMEOUT）逐件标注原 gap family 与新 L3′ reason 的映射；
  6. 把 `shape-asset: *` 的 reason 归一成 family 直方图（注意 `draft-array-frozen` 362 是 reason 细分而非新增冻结，须与裸 `shape-asset` 合并解读），与旧基线 gap family 桶并排，量化「拒绝 → 冻结」的迁移量；
  7. **修正产品级 level 判据**：现 `purity-census.mjs:187-192` 以「有 `createSketch` 调用」作 L1 代理，漏掉纯 primitive 参数化件（实测 42 件/期恒定）。S1 应改由对象级 `levels` 派生产品级 level（最差链路），同时保留 op 计数口径作对照列，两列并出。
- **产物**：`out/purity-cross-tab.json` + 汇总表（入报告，不入 git）。
- **判据**：交叉表行和 == 对象总数（HEAD 7,778 = translated 4,394 + pythonBaked 716 + preservedOnly/datum 2,666 + skippedEmpty 2）；**「严格全参数化」产品数（187）> 现行 L1 产品数（145）为预期方向**，差值应恰为 42 件纯 primitive 无草图产品（`cad.cylinder`/`box`/`sphere` + `place`，无 `createSketch`），逐件列出核对；反向不得成立（实测 L1 ⊂ 纯净，L1 中不纯净者 0 件）；混合产品 51 件与旧基线 40 件可对照。
- **耗时**：秒级（纯聚合）。

### 5.2 S2 — 分层抽样深查（选点）

- **目的**：为 S3 提供代表性样本，避免在 300 件上全量人工审计。
- **选点规则**（确定性、可复现）：
  1. **大族优先**：每族取对象数前 20% 的产品（`Part::FeaturePython`、`Part::Feature`、`Part::Part2DObjectPython`、`ShapeBinder`、`Spreadsheet`）；
  2. **T3 密度档优先**（>8 份 `.brp`，难度集中；旧基线 L3′ 的 40/55 出自该档）；
  3. **每个 fallback reason family 至少 2 件**（覆盖 §3.3 的族级 reason）；
  4. 总规模建议 **60–100 件**，按层配额分配。
- **方法**：复用 `p1-stratified-sample.ts` 的分层框架生成清单，输出 `out/investigate-sample.txt`。
- **耗时**：秒级。

### 5.3 S3 — L2/L3′ 逐件「L1 可行性」判定（核心调查动作）

- **目的**：回答「这些固化对象到底能不能参数化移植」，而不是停在统计。
- **判据（三问，逐对象裁决）**：
  1. **可反推**：源档存在可执行的建模定义（代理属性、上游特征链、表达式）能映射为 faijs op？→ 路线 L1（标注所需 op 与语义缺口）。
  2. **可解析重建**：结果几何可分解为 faijs 解析构造 op（曲线/曲面/拓扑装配）？→ 路线 L2（标注重建方案与精度风险）。
  3. **L1/L2 都不可得** → **L3′ 认证导入**（合法终点；登记四元组 + 资产可核验）。仅当连导入资产都不可核验时才记显式 gap——不允许的是「假装参数化」与「无登记的静默冻结」，不是导入本身。
- **方法**：对 S2 样本逐件做静态审计：Document.xml 属性序列化 + freecadcmd 对象树探针 + 转换期生成的 calls 落盘；必要时对 `.brp` 做解析（复用 `draft-draw.ts` / `brep-analytic` 思路）验证「可解析重建」是否成立。
- **产物**：`docs/analysis/2026-12-24-l1-feasibility-matrix.md` —— 族 × (对象数, L1 可反推, L2 可重建, L3′ 兜底, 所需能力, 待补能力)。
- **判据**：每个 L2/L3′ 对象都有唯一裁决；裁决可被第二个复核者独立重现。
- **耗时**：S2 样本 60–100 件，人工 + 探针，预计人日级（不在本轮自动执行）。

### 5.4 S4 — 能力缺口实证

- **目的**：把「faijs 能力缺口」从印象变成实测清单，供跨仓立项。
- **三项实测**：
  1. **约束投影**：对全库草图约束枚举跑 `fromFreeCadConstraints`，统计 unmapped 分布（重点 `InternalAlignment`/`Block`/`Weight`）；
  2. **边血统**：对 `fillet/chamfer-edge-lineage-unresolvable` 残族（样本 103 条）按 (可修/可判失败/判不了) 三分类，逐桶给最小复现；
  3. **op 选项面**：把 67 个未覆盖类型映射到 faijs 现有 op，列出「语义等价但选项缺失」的具体参数（如 thickness 的 offset 模式、hole 的螺纹选项、sweep transition）。
- **产物**：上游待补能力清单（信息项；逐项：能力名、影响对象数、关联哪些族、验收判据）。
- **耗时**：1–2 个工作日量级。

### 5.5 S5 — 汇总矩阵与工作量估计

- **目的**：把 S0–S4 合成一张决策表。
- **产物**：`docs/analysis/2026-12-24-full-parametric-survey-report.md`，包含：
  1. 当前数字（S0，当前引擎）与历史基线对照；
  2. 对象级交叉表（S1）；
  3. L1 可行性矩阵（S3）；
  4. 能力需求清单（S4）；
  5. 参数化率提升区间（L3′/L2 → L1 的逐族升级路径）与代价（需要多少上游待补能力项；**不以牺牲转换覆盖率为代价**）。
- **判据**：所有数字可追溯到 rel 与行号；预期覆盖率区间有上下界依据，不断言点值。

### 5.6 交付物清单

| 产物 | 位置 | 入 git |
|---|---|---|
| 本方案 | `docs/plans/2026-12-24-full-parametric-investigation-plan.md` | 是 |
| S0 复跑数据 | `out/purity-baseline-head.*` | 否（本机证据） |
| S1 交叉聚合脚本与结果 | `scripts/purity-cross-tab.mjs` + `out/purity-cross-tab.json` | 脚本是，数据否 |
| S2 抽样清单 | `out/investigate-sample.txt` | 否 |
| S3 可行性矩阵 | `docs/analysis/2026-12-24-l1-feasibility-matrix.md` | 是 |
| S5 调查报告 | `docs/analysis/2026-12-24-full-parametric-survey-report.md` | 是 |

---

## 6. 风险与负结果登记

| 风险 | 说明 | 预案 |
|---|---|---|
| 产品级口径掩盖混合 | HEAD 51 件产品同时含参数化与冻结（旧基线 40），单看 level 会误判 | S1 强制对象级交叉 |
| 引擎漂移 | 0.50.2 基线与 0.52.1 HEAD 之间有多项破坏性变更 | S0 先复跑再下结论；历史数字标注引擎 |
| 构建效应 | 86% 由 Mechanical bulk 贡献；小目录样本 1–9 件 | 报告禁用小目录点值；结论只用外推区间 |
| L1 可行性裁决主观 | 「可反推 vs 不可得」易受判断影响 | 三问判据 + 双人复核 + 每裁决附证据（rel/行号/探针） |
| 全量普查成本 | 3,191 件全量 census 约需分片 | 分层抽样优先；全量仅在结论稳定后跑一轮 |
| 解析重建精度 | L2 重建可能与 truth 有微小差异 | 以保持曲线身份为前提；差异超 1e-5 先换重建方案，仍不可行则保留 L3′ 导入（不牺牲覆盖率） |
| truth 侧缺陷 | 保存态可能是陈旧 Shape；Document Placement 口径 | 沿用 v3 真值口径（直读 `o.Shape`，不 recompute） |
| ~~**L3′ 出口泛化**~~（S0 实证，**政策更新后不是风险**） | GAPPED 41→0、L3′ 对象 +32% 是政策预期：L1/L2 不可行时导入是合法终点。仍需核验的是「登记四元组真实、资产可读」，而非「用了 L3′」 | S1/S3 逐条复核 42 件迁移的登记真实性（sha256、l1Attempt/l2Attempt、资产存在）；不因使用导入而收紧或拒绝 |
| **度量口径缺陷**（S0 实证） | census 产品级 L1 以「有 `createSketch`」为代理，漏掉 42 件纯 primitive 参数化产品（两期恒定） | S1 第 7 项改由对象级 levels 派生产品级 level，双口径并出；对外报告默认用严格口径 |
| 账本裂缝（已初步定位） | `baked` 400→0（重新分流，非修好）；字面调用 1,289 vs 认证资产 1,376 差 87，单件实证排除死登记/缺资产 | S1 定论差值机制（一次加载多对象 / 运行时装配 / ledger 脱节），冻结规模统一改用认证资产口径 |

---

## 7. 需要用户裁决的决策点

| # | 决策 | 选项 | 建议 |
|---|---|---|---|
| ~~D1~~ | ~~「全部参数化」的强度~~ | **已裁决（2026-12-24）**：全量转换 + 参数化率最大化；L1→L2→L3′ 导入为合法终点；零 L3 一支废止 | 按文首政策基准执行 |
| ~~D2~~ | ~~不能参数化的对象如何处置~~ | **已裁决**：L1/L2 不可行 ⇒ L3′ 认证导入；仅资产不可核验才记 gap | 同上 |
| ~~D3~~ | ~~L3′ 认证冻结是否继续存在~~ | **已裁决**：保留，作为正式出口；只拒绝不可核验的登记 | 同上 |
| ~~D6~~ | ~~边血统 / 上游链不可解项的处置~~ | **已裁决**：不记拒发状态；能修则修（升 L1），不能修则 L3′ 导入并把所需能力记入上游待补清单 | 同上；本轮调查重点转为「哪些能升 L1/L2」而非「是否放行」 |
| D4 | 调查范围 | 仅度量 / 度量 + 逐件可行性 / 含跨仓能力清单 | 建议至少做到 S3，否则无法回答「需要做什么」 |
| D5 | 是否授权提交与推送本方案 | 提交 push / 仅本地 | 按全局铁律执行 |

---

## 8. 本轮明确不做的事

不改任何转换器源码；不跑全库 3,191 件；不动 `state/`；不写 faijs 仓；不做实施（P0–P5 之外的新逻辑）；不把 `out/` 产物入库。（`AGENTS.md` 的出路与优先级条款已由 2026-12-24 政策更新单独修订，不在本方案范围内。）

---

## 附录 A：证据索引

| 主题 | 文件 |
|---|---|
| 四级阶梯与门禁实现 | `src/parametric-purity.ts`、`src/container.ts:40` |
| L3′ 认证 | `src/l3-prime.ts:37-47,183-254` |
| 白名单与非白名单阶梯 | `src/feature-translate.ts:631-681,2891-2932` |
| 冻结发射 helper | `src/feature-translate.ts:1792-1834` |
| `cad.profile` 回退 | `src/codegen.ts:645-677` |
| `sketchOnPlane` / contour 资产 | `src/codegen.ts:616-626,802-824`、`src/convert.ts:1098-1115` |
| 普查器 | `scripts/purity-census.mjs`（用法与产物契约见文件头） |
| 基线报告与分桶表 | `docs/analysis/2026-12-19-p1-stratified-baseline.md`、`out/p1-baseline*` |
| 上游计划 | `docs/plans/2026-11-11-forced-parametric-fcstd-plan.md`（§1.2、§3.1、§4、§6） |
