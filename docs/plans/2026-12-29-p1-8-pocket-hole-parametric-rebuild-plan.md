# P1-8 剩余项实施方案：Pocket 选面 / Hole 的参数化刀体重建（零 `import_brep`）

- 日期：2026-12-29
- 状态：部分实施（Pocket/Hole 参数化刀体重建已落地并通过目标样本验证；量化 import 降幅未达 ≥35，剩余原因见 §8）
- 关联计划：`docs/plans/2026-12-28-import-brep-reduction-plan.md` §P1-8
- 基线扫描：`out/fcstd-parity-v2-full2/object-scan.json`（2026-12-28，468 归档 + 现场转换）

## 1. 问题定义与目标

P1-8 中 Pocket / Hole 的现状（object-scan 基线）：

| 对象/原因 | 对象数 | 产品数 | 现状 |
|---|---:|---:|---|
| `PartDesign::Pocket` · `pocket-face-profile-addsubshape` | 19 | 9 | 导入保存态 `AddSubShape` 刀体（1 次 `import_brep`/对象） |
| `PartDesign::Hole` · `shape-asset` | 26 | 14 | 无 translator，按冻结结果 `Shape` 走 `import_brep` L3′（1 次/对象） |
| `PartDesign::Pocket` · 其它 L3′（direction-off-profile-normal 5、missing-dependency 5、uptoface-solid-face 2） | 12 | 10 | 冻结结果 `Shape` 走 `import_brep` L3′ |

### 1.1 目标

- 把上述 Pocket / Hole 中**能够静态证明刀体几何**的对象改为参数化重建：转换期从落盘 `.brp` 静态求出刀体并做构造性等价验证，再发射纯 faijs 解析构造调用（`cad.sketchOnPlane` + `cad.extrude`/`cad.revolve` + `cad.subtract`，斜棱柱用 `cad.applyMatrix` 或 `cad.sweep` 组合），**不发射 `cad.import_brep`**。
- 不新增任何 `import_brep` 调用；不增加任何产品级 `import_brepCalls`；全量归档仍 493/493 MATCH。
- 每个结论都在**发射代码运行之前**由静态判定给出（构造性验证 + 排练门）；验证不过立即回退现有 L3′ 路径，绝不运行期尝试。

### 1.2 非目标

- 不修改 faijs 上游（调研结论见 §2：现有 API 足够，缺口全在 faijs-freecad 转换器侧）。
- 不实现 Hole 的 L1 标准属性翻译器（Diameter/Depth/HoleCutType → 参数化孔形），本轮用 L2 刀体重建即可覆盖 25/26；L1 仅作后续可选项（§7）。
- 不处理：ShapeString 文本 Pocket（`library/099` 6 对象，`too-complex`/`solid-count:7`）、ModelThread 真实螺旋 Hole（`library/082`，135 面 bspline×237 的实体螺纹刀体）、扭曲放样类刀体（`qq/钻石面戒指` 4 对象、`qq/Klle造型原型设计`、`qq/LOCK-TISSO`）、被圆柱体裁切后无平面端帽的刀体（`qq/vishon` / `qq/vishon-women`、`qq/山峰吊坠`）。

## 2. faijs API 调研结论

调研对象：faijs 源码 `C:\my\faijs`（0.54.7，`docs/ops-api-inventory.zh.md` 全量脚本 op 清单）与项目安装的 `@faicad/faijs@0.54.0` 构建产物逐项核对。

### 2.1 前次结论的修正

前次反馈中「faijs 脚本面没有 face→轮廓的提取能力」**不准确**，且本方案也**不需要**运行期的 face→轮廓能力：

1. faijs 脚本面已有面/线提取与精确轮廓重建能力（见 §2.2）。
2. 本项目 L2 重建是**转换期静态读落盘几何 → 发射解析构造调用**（AGENTS.md：L2 = 从落盘几何读出解析曲线/曲面参数、重新发射 faijs 解析构造语句），轮廓来自转换期 `brep-analytic` 读 `.brp`，不是脚本运行期从实体反推。
3. 真正的缺口只有三处，均在 faijs-freecad 转换器：
   - `src/rebuild/brep-analytic.ts#capContours` 只接受 `line`/`circle` 边，拒绝 `bspline`；
   - `AnalyticKernel` 接口未暴露 occt-wasm 已有的 `getNurbsCurveData(edge)`；
   - 棱柱 tier 只有沿端帽法向的正交拉伸，不支持斜平移向量；Pocket 选面分支和 Hole 完全没有「刀体解析重建」入口。

### 2.2 faijs 现有能力核对（0.54.0 已安装产物验证存在）

| 能力 | op / API | 关键事实 |
|---|---|---|
| 精确轮廓发射 | `cad.profile` / `cad.sketchOnPlane({ contours })` | `ProfileLoop.segments` 支持 `line`、8 种 arc、**`spline`（NURBS 控制数据：degree/poles/knots/multiplicities/periodic/weights + `first`/`last` 基曲线参数裁剪）**、`ellipse`/`hyperbola`/`parabola`；0.54.0 `dist/api/profile.js` 已实现 spline 段 |
| 精确 NURBS 构造 | `cad.nurbsCurve`、`cad.curveSplit` | 入参与 `edgeDetails().curve.bspline` 同构（degree/poles/weights/knots/multiplicities/periodic），支持裁剪 |
| 转换期内核读取 | occt-wasm `OcctKernel.getNurbsCurveData(edge)`、`curveParameters`、`curvePointAtParam`、`toBREP` | `NurbsCurveData { degree, rational, periodic, knots, multiplicities, poles(flat xyz), weights }`；`brep-analytic` 的 `AnalyticKernel` 目前未收录 `getNurbsCurveData` |
| 面/线提取（脚本面） | `cad.outerWire(face)`、`cad.faceFromWire`、`cad.wireFromEdges`、`cad.faceDetails`、`cad.edgeDetails`、`cad.iterShapes`、`cad.sections`、`cad.bandProfiles`、`cad.profileFromRings` | 运行期可用；本轮不作为发射路径（静态重建不需要） |
| 拉伸 | `cad.extrude` | **向量形态 `cad.extrude(face, [dx,dy,dz])` 会被归一化为 `normal + length`（`api/extrude.ts#normalizeExtrudeOptions`），只能正交棱柱**；斜棱柱需组合 op |
| 斜平移扫掠 | `cad.sweep(section, spine)` | 等截面沿任意 3D 线扫掠；直线脊柱即精确平移棱柱 |
| 任意仿射 | `cad.applyMatrix(shape, matrix)` | 行主序 4×4 或 `{ linear: 9, translation }`，文档明确「任意仿射变换就是这样做的」，非退化线性部分走通用变换 |
| 旋转 / 布尔 | `cad.revolve`（弧度、缺省 2π）、`cad.subtract`、`cad.union`、`cad.compound` | 现有 `pdCutParams({ fuzzyValue, clearance: 0 })` 口径直接复用 |
| 孔类 op | `cad.drill`、`cad.punchHole`、`cad.fai_drill`（已废弃） | 存在但不依赖：本轮统一发射 `sketchOnPlane`+`revolve`/`extrude`+`subtract`，避免受 drill 参数面 / PMI 语义干扰 |

**结论：faijs 上游零改动。** 方案只需要在 faijs-freecad 转换器补齐静态分析、轮廓提取、斜棱柱发射与 Pocket/Hole 两个发射分支。

## 3. 语料实测（2026-12-29 扫描）

探针脚本：`out/probe/scan-p18-detail.mjs`、`scan-p18-plans.mjs`、`scan-p18-small-gaps.mjs`、`scan-p18-oblique.mjs`（`out/` 为本地 scratch）。验证口径：`cut(baseShape, toolShape)` 与特征结果 `Shape` 的体积相对误差 ≤1e-5 且质心一致。

### 3.1 Pocket 选面 profile（19 对象 / 9 产品）

| 产品 | 对象 | Profile 目标 | AddSubShape 几何 | `analyzePartFeatureBrp` | 备注 |
|---|---|---|---|---|---|
| `library/057` | Pocket001–003 | `Fillet006/7/8` | 1 solid：plane×2 + cylinder×1，line×1 + circle×2 | `prism` ×3 | 圆柱形刀体，现有分析器已可直接重建 |
| `qq/65-34` | Pocket001 | `Pad001` | 同上（circle 轮廓棱柱） | `prism` | |
| `qq/65-36` | Pocket | `Pad002` | 同上 | `prism` | |
| `qq/65-36 (1)` | Pocket | `Pad002` | 同上 | `prism` | |
| `library/055` | Pocket032 | `ShapeBinder002` | plane×6 + extrusion×1，line×13 + **bspline×2** | `gap:cap-edge-curve-unsupported:bspline` | AddSubShape 与切除量差 4.7e-3（不复用）；派生刀体 `cut(base,Shape)` 也是 bspline 端帽 → 扩 spline 后分析 |
| `library/099` | Pocket016/018/020/021 | `ShapeString*`（Draft 文本） | 1–31 solids，extrusion+plane，bspline 大量 | `gap:too-complex` ×4 | 文本字形，非本轮范围 |
| `library/099` | Pocket017/022 | `ShapeString*` | 7 solids | `gap:solid-count:7` ×2 | 同上 |
| `qq/钻石面戒指` | Pocket/Pocket001–003 | 草图/面 | plane×3 + bspline×2，边全 line（四边帽但非平移棱柱） | `gap:not-a-prism:spline-surface` ×4 | 扭曲面，非 prism/revolute |
| `qq/Klle造型原型设计` | Pocket | `Clone002` | plane×2 + cylinder×2 + extrusion×2，line×8 + bspline×4 | `gap:not-a-prism` | 四边帽平移验证不过 |
| `qq/LOCK-TISSO` | Pocket | `BaseFeature` | plane×1 + cylinder×1 + extrusion×4 + revolution×2，bspline×8 | `gap:not-a-prism:revolution-surface` | 复合曲面刀体 |

### 3.2 Pocket 其它 L3′（12 对象）：斜棱柱实证

- `library2/015`、`library2/016`、`library2/017` 的 `Pocket009`（`pocket-direction-off-profile-normal`）：`AddSubShape` 为 7 个平面、15 条直线边（五边形截面的**斜棱柱**），与切除量等价（相对差 5e-15）。实测平移向量 `t=(0, 300, 15)`，`kernel.extrude(cap, t)` 与真值体积相对误差 0、质心误差 3.2e-15 → **加斜棱柱 tier 即可覆盖 3 产品**。
- 其余（`library/047`、`library2/030/077` 缺依赖、`qq/vishon*` 柱面裁切、`qq/山峰吊坠` 斜圆柱面）实测派生刀体无平面端帽或非平移，维持 L3′。

### 3.3 Hole（26 对象 / 14 产品）

| 指标 | 结果 |
|---|---|
| AddSubShape 可解析 | 25/26（仅 `library/082` 因 `too-complex` 失败） |
| AddSubShape 与切除量一致（`cut(base, addSub) ≈ hole.Shape`） | 15/26 |
| AddSubShape **不一致**（错位/局部坐标导致 `cut` 删除体积为 0 或偏差 0.03%–2.2%） | 11：`library/055` ×2、`library/082`、`library2/019` ×2、`library2/022`、`qq/007`、`qq/H5功放` ×2、`qq/red singer` ×2 |
| 派生刀体 `cut(base.Shape, hole.Shape)` 可解析 | 24/26（失败 2：`library/082` `not-a-prism:spline-surface`；`bench/freecad-9a876c182b` Hole4 `not-a-prism`，但它 AddSubShape 一致且为 `revolute`） |
| **合并覆盖（先验证 AddSubShape，否则派生刀体）** | **25/26**；仅 `library/082`（`ModelThread=true` 实体螺纹）保持 L3′ |

派生刀体主要 tier：`prism`（多圆孔柱塞）/`revolute`（含 118° 钻尖圆锥、沉头等回转刀体）/`compound(prism|revolute × k)`（多孔草图一次成形多把刀）。

**产品级归零收益**：`bench/freecad-9a876c182b_reference`（1/1）、`bench/freecad-cd1cb2e693_reference`（2/2）、`qq/10mm.FCStd(1)`（3/3）、`qq/65-38`（1/1）4 个产品直接归零；其余产品按 Hole 数减少调用。

## 4. 方案设计

### 4.1 转换期统一刀体求解 `resolveSubtractiveToolPlan`

新增于 `src/feature-translate.ts`（或独立 `src/rebuild/subtractive-tool.ts`），Pocket 与 Hole 共用：

1. **前置**：BaseFeature（或链头前驱）与结果对象都存在可读的 `.brp`（`BaseFeature.Shape` + 对象 `Shape`）；否则返回 `undefined`，调用方走现有兜底。
2. **候选 A（AddSubShape）**：`AddSubShape.brp` 存在且 `fromBREP` 成功 → 构造性核对切除量：
   - `diff = kernel.cut(baseShape, addShapeHandle)`；要求 `|vol(diff) − vol(resultShape)| / max(1, |vol|) ≤ 1e-6` 且质心距离 ≤1e-4·特征尺度；
   - 通过 → `planA = analyzePartFeatureBrp(kernel, addSubText)`。
3. **候选 B（派生刀体）**：`tool = kernel.cut(baseShape, resultShape)`（构造期内核句柄，验证后释放）；要求 `vol(tool) > 0` 且 `cut(baseShape, tool) ≈ resultShape`；通过 → `planB = analyzePartFeatureBrp(kernel, kernel.toBREP(tool))`（或新增 `analyzePartFeatureHandle` 免序列化往返）。
4. **选定**：优先候选 A（`planA.tier !== 'gap'`）；否则候选 B；再否则 `undefined`。tier 只接受 `prism` / `revolute` / `compound(prism|revolute …)`（斜棱柱作为 `prism` 的 oblique 扩展，见 §4.2）。
5. **Fail-closed**：无计划或任一 solid 验证失败 → 不改任何现有 fallback；Pocket 保持 `pocket-face-profile-addsubshape` 导入 / `shape-asset:*` 冻结，Hole 保持 `shape-asset` L3′。全流程静态，无运行期尝试。

> 依据：Hole 的 AddSubShape 在新版 FCStd 中有 11 例错位（`cut(base, addSub)` 切除量为 0），不能直接信任；而「AddSubShape 一致则用 A，否则用 `base−result` 派生刀体」在语料上覆盖 25/26。

### 4.2 `brep-analytic.ts` 扩展

1. **`AnalyticKernel` 增加 `getNurbsCurveData(edge)`**（occt-wasm 已有；`initOcctWasm()` 返回的内核对象直接具备，仅补类型声明）。
2. **`capContours` 支持 `bspline` 边**：
   - 读 `getNurbsCurveData(edge)` 与 `curveParameters(edge)`；按端帽平面框架把 3D 极点投影到 2D（`[(P−origin)·xAxis, (P−origin)·yAxis]`）；
   - 边相对基曲线反向时用现有 `reverseSplineSegment()`（`draft-draw.ts`）精确反向；`first/last` 裁剪参数原样写入 `DraftSplineSegment`（与 `ProfileSplineSeg` 结构兼容，`prepareContoursForEmission` 已能处理）；
   - 端点用 `curvePointAtParam(first/last)` 投影写入 `x1,y1,x2,y2`，沿用 `chainDraftEdges` 的 `draftTolerance` 闭环判据；
   - `periodic` 整周期闭曲线若裁剪跨周期/无法用单段 `first/last` 表示 → 显式 gap `cap-edge-spline-periodic-trim`；rational（`weights` 非全 1）允许（`profile` spline 支持 weights）；`ellipse`/`hyperbola`/`parabola` 暂不扩，保持 `cap-edge-curve-unsupported:<kind>`；
   - 极点总数预算（如单个端帽总极点 ≤ 2048）超限 → 显式 gap `cap-edge-spline-too-many-poles`，防止发射脚本膨胀。
3. **斜棱柱 tier**（`analyzePrismSolidHandle` 内，正交验证失败后追加）：
   - 对每组反向平行平面端帽对，取平移候选 `t = centroid(otherCap) − centroid(cap)`（两符号都试）；
   - `kernel.extrude(capFace, t)` 构造后同样以体积 + 质心 1e-6 构造性核对（实测 `library2/015` relV=0、dCom=3e-15）；
   - 通过 → `PrismRebuild` 增加 `oblique: { t: Vec3; normal: Vec3; height: number; shear: number[] }`（或新 tier `oblique-prism`），`dir` 改为平移向量。
   - **移除/收窄 `analyzeSolidHandle` 开头的 `bspline/bezier surface` 一刀切早退**：改为仅当实体无平面面（或平面面族不足 2 组）时保留早退，避免 STEP 网格导入体（N10 记录）重走六套搜索；带平面端帽 + bspline 侧面的刀体照常尝试 prism/revolute。
4. **共享发射 helper**：把 `feature-translate.ts` 现有 `brep-rebuilt` 发射块（2718–3050：prism/revolute/compound 的 `sketchOnPlane`/`extrude`/`revolve`/`compound` 变量构造）抽成纯函数（输入 plan、变量前缀、source 名 → `{ calls, terminalVars }`），现有 rebuild 路径与新的刀体路径共用，现有 reason 字符串与变量命名保持不变。

### 4.3 斜棱柱的 faijs 发射（零上游改动）

- 方案主路径：`sketchOnPlane(contours)` → `extrude(profile, n·h)`（正交棱柱，h = dot(t, n)）→ `cad.applyMatrix(prism, shearMatrix)`。
  - 剪切矩阵（4×4 行主序，det=1）：线性部分 `L = I + (t_perp ⊗ nᵀ)/h`（`t_perp = t − h·n`），平移列 `−L·origin + origin` 的等价修正式（按端帽平面原点归一，保证端帽平面上的点不动）。
  - 构造期用真实 `CadRuntime` 排练这条链（P0 排练门风格），与源 `.brp` 对比体积/质心（1e-6）；排练不过则回退备选 `cad.sweep(sketchFace, 直线脊柱 wire)`（`cad.edge`/`cad.wireFromEdges` 生成从 cap 点 `p` 到 `p+t` 的直线脊柱）；两者都不过 → 该对象返回 gap，走原 L3′。
- 验收以 `library2/015/016/017` 的 Pocket009 为真实样本。

### 4.4 Pocket 分支改写

- **G1-pocket-face-profile**（`feature-translate.ts` ~4347–4372）：非草图 profile 分支先调 `resolveSubtractiveToolPlan`：
  - 有 plan → 发 `emitVerifiedSolidPlan(plan, `${out}__tool`)` 得到刀体变量，再发 `pocketCut(tool)`；reason `pocket-face-profile-rebuilt:<prism|revolute|compound>`；
  - 无 plan → 保持现有 `AddSubShape` 导入分支（L3′）。
- **shape-asset 冻结前统一尝试**：在 Pocket 因 `pocket-direction-off-profile-normal`、`pocket-missing-dependency`、`pocket-uptoface-solid-face` 即将回退 `shape-asset` 冻结的分支前，先尝试 `resolveSubtractiveToolPlan`：
  - 成功 → 发射刀体 plan + `pocketCut(tool)`，reason `pocket-tool-rebuilt:<tier>`（覆盖 `library2/015/016/017` 的 3 个 `Pocket009`）；
  - 失败 → 原冻结路径不变。
- 原有草图 profile 的原生 Pocket 翻译路径不动。
- 下游变量解析：`SUBTRACTIVE_TOOL_VAR_SUFFIX` / 阵列原件 `lookupVar`（~2174–2182、~2194–2213）已支持 `${name}__tool` 变量名；确保新分支发射的刀体变量名与现有 `lookupVar` 约定一致。

### 4.5 Hole translator（新增 `case 'PartDesign::Hole'`）

- 现状：switch 中无 Hole 分支，落入默认 `shape-asset` L3′；阵列原件路径（~2194）用 `import_brep(base.Shape) − import_brep(hole.Shape)` 求刀体（额外 2 次导入）。
- 新增 case：
  1. 解析 `baseVar` 与 Pocket 同口径（显式 `BaseFeature` → `BODY_CHAIN_BASE`（有 `inputVar` 时）否则显式变量；无 `BaseFeature` 用链头）；`Profile` 不参与几何（刀体由 .brp 派生），无需投影草图。
  2. 调 `resolveSubtractiveToolPlan(obj)`；有 plan：
     - 发射刀体 plan（compound 多 solid 时逐 solid 发 `sketchOnPlane`+`extrude`/`revolve`，按顺序逐个 `cad.subtract` 从链头扣除：`cur0=baseVar; cur_i = subtract(cur_{i-1}, tool_i)`，末个结果用 `out` 名；参数沿用 `pdCutParams({ fuzzyValue: POCKET_PRISM_FUZZY })` 与 `chainBaseRef` 口径）；
     - reason `hole-rebuilt:<prism|revolute|compound>`。
  3. 无 plan → 原样走 `shape-asset` L3′（`library/082`）。
- **阵列原件路径**：若原件的 Hole 已发射参数化刀体变量（`lookupVar(name+'_cut')` 或 `__tool`），阵列原件查找直接复用该变量，不再触发 `import_brep(base.Shape)`/`import_brep(hole.Shape)` 的 prelude；只有无参数化刀体的 Hole 才走旧路径。
- **账本**：新 reason 归入 `parametricLevel: 'rebuilt'`（不产生 `cad.import_brep` 调用、不计 L1）；若映射汇总按 `brep-rebuilt:` 前缀判 rebuilt，则统一把新 reason 命名为 `brep-rebuilt:...` 或同步扩展映射逻辑（实施时二选一，优先复用既有前缀以免改账本口径：Pocket 用 `brep-rebuilt:pocket-face-profile-<tier>` 不可行——需保持原因可区分；在 mapping 汇总处显式识别 `pocket-face-profile-rebuilt:` / `pocket-tool-rebuilt:` / `hole-rebuilt:`）。

### 4.6 闸门

- 每个候选先经 §4.1 构造性验证（体积 + 质心，1e-6/1e-4）与 §4.2 端帽闭环验证；
- 发射链经转换期排练门（`src/rebuild/emit-rehearsal.ts` 同款：真实 `CadRuntime` 执行 `calls`，与源 `.brp` 同核 `certifyEmission`/vol+COM 1e-6 对比），排练失败回退 L3′；
- 不通过不发射。

## 5. 实施步骤与验收

| 步骤 | 内容 | 验收 |
|---|---|---|
| 0 | 固化扫描基线：`out/probe/scan-p18-*.mjs` 保留结果，列出目标对象清单 | 基线表与本方案 §3 一致 |
| 1 | `AnalyticKernel.getNurbsCurveData` + `capContours` spline 边（§4.2.1–2）+ `brep-analytic.test.ts` 单测（合成 bspline 端帽棱柱；`library/055 Pocket032` 真实闸门） | 单测通过；`Pocket032` 的 AddSub/派生刀体分析出 `prism` |
| 2 | 斜棱柱 tier + `applyMatrix`/`sweep` 发射与排练（§4.2.3、§4.3）+ 单测；`library2/015 Pocket009` 实样 | 排练 vol/COM 1e-6；`Pocket009` 变参数化、import 归零 |
| 3 | 抽共享发射 helper + `resolveSubtractiveToolPlan` + Pocket 两处分支（§4.4）；实样 `library/057`（3）、`qq/65-34`、`qq/65-36`、`qq/65-36 (1)`、`library/055 Pocket032`、`library2/015/016/017` | 上述对象不再发射 `cad.import_brep`；roundtrip gate + FreeCAD v2 parity PASS；无其它 Pocket 回归 |
| 4 | Hole translator + 阵列原件变量复用（§4.5）；实样：15 例 AddSub 一致（`library/032` 5、`library/037`、`qq/10mm` 3、`qq/65-38`、`qq/建模010` 2、`bench/freecad-9a` 1、`bench/freecad-cd1cb2` 2）+ 10 例派生刀体（`library/055` 2、`library2/019` 2、`library2/022`、`qq/007`、`qq/H5功放` 2、`qq/red singer` 2） | 25/26 Hole 不再发射 `cad.import_brep`；`library/082` 仍为 `shape-asset` L3′；4 产品归零；parity PASS |
| 5 | 全量收口：`npm run build`、`npm test`；全量 roundtrip gate + FreeCAD v2 parity；`npm run census:faijs`、`npm run audit:import-brep` 对比基线；重样本（092/093、library/099 等）性能无 300s 超时回归 | 见 §6 |

## 6. 验收标准（量化）

- `pocket-face-profile-addsubshape` L3′：19 → **12**（保留 099 文本 6 + 钻石面戒指 4 + KLLE 1 + LOCK-TISSO 1），减少 ≥7 次导入。
- Pocket 其它 L3′：额外减少 **3**（`library2/015/016/017 Pocket009`）。
- Hole `shape-asset` L3′：26 → **1**（仅 `library/082`），减少 25 次导入。
- 产品级：至少新增 4 个「零 `import_brep`」产品（`bench/freecad-9a876c182b_reference`、`bench/freecad-cd1cb2e693_reference`、`qq/10mm.FCStd(1)`、`qq/65-38`）；零 import 产品总数 164 → ≥168。
- 总 `import_brep` 调用数下降 ≥35；**无任何产品调用数上升**；全量 493/493 MATCH 保持；无超时回归；新增单测全绿。

## 7. 风险、边界与回退

1. **NURBS 精确性**：`getNurbsCurveData` 极点/权重/节点需与 `cad.profile` 的 spline 段构造严格同口径；`first/last` 裁剪与周期曲线边界、反向边、带权（rational）曲线须逐案单测；投影后闭环容差沿用 `draftTolerance`（1e-5·m）。
2. **斜棱柱发射精度**：`applyMatrix` 的通用仿射路径对圆柱面可能产出 bspline 曲面；以排练门 vol/COM 1e-6 + FreeCAD v2 parity 裁决，不通过改走 `cad.sweep` 直线脊柱，再不过即回退 L3′。
3. **性能**：放开 bspline 侧面早退后，必须确认 N10 记录的 STEP 网格导入重样本（`library/092/093`）不超时；保留「无平面面 + bspline 面」早退，并设极点预算。
4. **Hole AddSubShape 可信度**：只在构造性核对通过时使用候选 A（13/26 不一致会自然落到派生刀体 B）。
5. **变量与链**：Hole 连续链（`Hole004 ↔ Hole003`、`Hole2 ↔ Hole1`）与后续阵列原件依赖工具变量名约定，必须与 `BODY_CHAIN_BASE`/`lookupVar`/`SUBTRACTIVE_TOOL_VAR_SUFFIX` 对齐，并补回归测试。
6. **回退**：任一静态验证/排练/解析失败 → 不改变现有 L3′ 行为，绝不以运行期尝试补洞。
7. **后续可选（不在本轮）**：Hole 标准参数 L1 翻译器（Diameter/Depth/DepthType/HoleCutType/DrillPointAngle → 直接发射参数化孔，覆盖 `library/082` 的普通孔语义与未来样本）；ShapeString 文本 Pocket 的 bspline 字形轮廓重建（需放宽 too-complex/solid 数上限并评估脚本体积）。

## 8. 实施与实测收口（2026-12-29）

### 8.1 已落地实现

- 新增 `src/rebuild/subtractive-tool.ts`：`computeSubtractiveToolPlans` 在转换期读落盘 `.brp`，优先验证 `AddSubShape` 的切除量（`cut(base, addSub) ≈ result`），不一致则用派生刀体 `cut(base, result)`；只接受 `prism` / `revolute` / `compound(prism|revolute)` 计划，其余返回空并保持原 L3′ 路径。
- `src/rebuild/brep-analytic.ts`：端帽轮廓支持 `bspline` 边（`getNurbsCurveData` 读极点/节点/权值并投影到端帽平面）；支持斜棱柱（`oblique` 平移向量）与 `emitQuantum` 参数贯穿（刀体使用 `TOOL_EMIT_QUANTUM = 1e-12`）。
- `src/feature-translate.ts`：新增 `emitSubtractiveToolCalls` 共享发射 helper（单 solid prism/revolute，多 solid compound 逐把刀体）；斜棱柱先 `cad.extrude` 沿法向再做 `cad.applyMatrix` 剪切（`det=1`）；`extrude` 直接发 `{ length, normal }` 对象参数，避免被 codegen 的草图框架方向重写（`qq/10mm` Hole002 实证修复）；新增 `PartDesign::Hole` translator（参数化刀体 + `cad.subtract`，reason `hole-rebuilt:*`）；Pocket 选面 profile 与 `pocket-direction-off-profile-normal` / `missing-dependency` / `uptoface-solid-face` 回退前统一尝试 `pocket-tool-rebuilt:*` / `pocket-face-profile-rebuilt:*`；阵列原件复用 Hole 参数化刀体变量。
- `src/draft-draw.ts`：`snapContour` / `chainDraftEdges` / `quantizeAndSnap` 增加可选 `quantum` 参数（默认仍 1e-6 保持原行为）。
- 测试：`feature-translate.test.ts` 与 `hole-pattern-e2e.test.ts` 增补回归；目标单测 276 通过。

### 8.2 目标样本实测（补丁相对 HEAD `e55568db` 现场转换，import 调用数）

- A 批 17 个产品：基线 69 → 57（**-12**，无任何产品上升）。逐项：`library/057` 2→1、`qq/65-36` 3→2、`qq/65-36 (1)` 3→2、`qq/65-38` 1→0、`library/032` 9→8、`qq/10mm(1)` 1→0、`bench/freecad-9a876c182b_reference` 1→0、`bench/freecad-cd1cb2e693_reference` 1→0、`library2/019` 4→1、`library2/022` 2→1；其余 `library/037`、`qq/建模010`、`qq/H5功放`、`qq/red singer`、`qq/007`、`library2/015/016/017`、`library/055`、`library/082` 持平。
- B 批 4 个产品（`library2/015/016/017`、`library/055`）：`15/15/9/15` 持平。
- 4 个产品归零：`bench/freecad-9a876c182b_reference`、`bench/freecad-cd1cb2e693_reference`、`qq/10mm.FCStd(1)`、`qq/65-38`；零 import 产品基线 164 → 168。
- 映射层：目标 Pocket `pocket-face-profile-addsubshape` 19→12、Pocket 其它减少 3 件、Hole `shape-asset` 26→1（`qq/H5功放` Hole001 已由 §8.4 收口，仅剩 `library/082` 实体螺纹）。
- `qq/建模010` 中 `Chamfer` 出现 `native:feature-translation-pending` → `L3-prime | shape-asset: chamfer-edge-lineage-unresolvable: unstable-chain fallback`（产品 import 数持平，系该产品 Hole 释放后链上 Chamfer 的回退路径显式化，待后续 Chamfer/P1 项收口）。

### 8.3 未达量化目标的原因与后续

- **核心原因：产品级 `import_brep` 计数由 Body 根终端的等价门裁决，而不是由对象级 translator 数直接相加。** 若 Body 根已因其它特征链/数值差超过 `GATE_TOLERANCE=1e-8` 被冻结回 L3′，其内部已译出的 Hole/Pocket 刀体会被模块 DCE 裁掉，产物 import 数不下降。例如 `library/032` Body001/2、`qq/65-34` Body（`solid-delta 9.3e-7`）、`library2/015/016/017`、`library/055` 根链均被冻结。
- 因此 §6 的「总 import 调用下降 ≥35」是把 26 个 Hole + 19 个 Pocket 对象数直接当作可减少调用数；实际同一 Body 链上多个 Hole/Pocket 折叠为根终端最多省 1 次 import，且只有 Body 根能通过等价门的样本才兑现。本轮实际可兑现降幅为 12（另有 4 产品归零、映射层目标已大部分达成）。
- 未闭环项：全量 493/493 roundtrip gate、FreeCAD v2 parity 全量、`census:faijs` / `audit:import-brep` 全量对比未在本轮跑完；`qq/H5功放` Hole001 的静态刀体解析缺失、Body 根门失败样本的根因收敛属于后续 P1-8 续作。
- 目标样本 roundtrip gate（21 个产品）：18 PASS，3 FAIL（`library2/019`、`library2/015`、`library2/016`，均为 `root not reproduced`）；已用 HEAD `e55568db` 基线构建逐样本复跑，3 个失败与基线同位置/同 detail 一致（019：Body003/006/008；015/016：Body028），属基线既有下游缺陷，与 P1-8 无关。
- 受影响样本 FreeCAD v2 parity（12 个产品：10 个 import 下降产品 + `library/055` + `library2/017`）：11 MATCH，1 MISMATCH（`library2/017` Group003 bbox size x 相对差 0.0026213，体/面/边完全一致）；已用 HEAD 基线复跑 017 得到完全相同的 MISMATCH（同一根、同一 worst），属基线既有问题。

### 8.4 续作（2026-12-30）：`qq/H5功放` Hole001 收口

- 原因：`computeSubtractiveToolPlans` 的 BRP 预算 `MAX_TOOL_BRP_TSHAPES = 1200` 过严。H5 累积 Body 的 `Shape`（约 1.08 MB / `TShapes 2571`）被 `tooComplex` 直接跳过；但派生刀体 `cut(base, result)` 为 `revolute`（体积 7230.857，与 AddSubShape 同量级），静态分析只需数秒，不存在卡死风险。
- 修复：`MAX_TOOL_BRP_TSHAPES` 1200 → 4000（文本长度上限仍为 1.5 MB；`library/099` 8–11 MB 文本仍被长度门拦住），新增 `src/rebuild/subtractive-tool.test.ts` 锁定 ≤4000 尝试、>4000 跳过的预算语义。
- 实测：`qq/H5功放` Hole001 映射由 `shape-asset` L3′ 变为 `hole-rebuilt:revolute`（`parametricLevel: rebuilt`）；该产品 import 数 9 不变（根终端仍由既有门冻结/其它既有 L3′ 决定）。Hole 对象 `shape-asset` 由 26→2 收口为 **26→1**，仅剩 `library/082` 实体螺纹刀体按计划保留 L3′；转换耗时约 17 s，无回归。
- 未闭环项仍是全量 493/493 roundtrip、FreeCAD v2 parity 与 census/audit 全量对比（本项只改预算与单测，不涉及发射语法）。

### 8.5 续作（2026-12-30）：Pocket 剩余队列清理（ThroughAll 斜向）

- **新落地**：`Pocket.Type=ThroughAll` 且 `Direction` 偏离草图法向（典型
  `qq/山峰吊坠`，`Direction=(-1,0,0)`）不再直接 L3′。ThroughAll 双向贯穿语义等价于
  沿 authored `Direction` 的**对称长棱柱**（`length`/`backwardLength=1e4` 哨兵钳制）
  整体 `cad.boolean(cut)`；静态按轮廓所在帧定向（frame carrier 直接用世界系方向；
  局部草图系用 placement 旋转矩阵转置 Rᵀ·Direction），reason
  `pocket-ThroughAll-oblique-symmetric`。非 ThroughAll 的斜向 Pocket 仍不猜方向，
  继续 L3′ 回退。
- **实测**：`qq/山峰吊坠 Pocket` 由 L3′ `shape-asset: pocket-direction-off-profile-normal`
  转为 `native: pocket-ThroughAll-oblique-symmetric`；该产品 import 仍为 1（仅 Fillet
  L3′）；roundtrip gate PASS；单测 `src/shanfeng-pocket-e2e.test.ts` 更新为断言参数化
  发射（`cad.extrude` 带 `normal:[-1,0,0]` + `cad.boolean(cut)`）。
- **本轮复核后仍保留的 Pocket 剩余队列**（均因静态不可证/非 prism/revolute 或依赖缺失）：
  - `qq/vishon`、`qq/vishon-women`：`pocket-uptoface-solid-face`，AddSubShape 与切除量
    一致但派生刀体含斜圆柱/曲面端帽，`not-a-prism`；直接 `base ∩ full prism` 会得到
    2× 体积的两侧实体，不能静态当作 UpToFace 单侧刀体。
  - `library2/030`：Pocket 无 BaseFeature/Profile，`pocket-missing-dependency`；静态
    无依赖链可重放。
  - `library2/058`：无 BaseFeature 且 Direction=(1,1,1)，`pocket-direction-off-profile-normal`
    L3′（缺 base/result/add 依赖）。
  - `qq/Klle造型原型设计`、`qq/LOCK-TISSO`、`qq/钻石面戒指`、`library/099` 文本类：
    `pocket-face-profile-addsubshape`，刀体为 revolution/spline-surface 或 solid-count、
    文本 brp 超预算，现有 `prism/revolute/compound` 分析 tier 不覆盖。
  - 其余 `library/047/055/057`、`library2/015/016/017`、`qq/65-34`、`qq/65-36` 等
    Pocket 已是 native / rebuilt，剩余 L3′ 主要来自 Fillet/ShapeString/其它特征。