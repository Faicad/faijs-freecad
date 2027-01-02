# Draft BSpline / BezCurve 路线评估：L2 解析重建 vs 上游 L1 构造

- 日期：2027-01-02
- 基线：`cef7374a`（W10 已双远端推送），`@faicad/faijs@0.58.0`，FreeCAD 源码 `C:\my\FreeCAD`
- 范围：阶段 2 A 类残余 `draftobjects.bspline.BSpline` 与 `draftobjects.bezcurve.BezCurve` 的路线评估；**评估推荐的上游 L1 路线已按 W11 实施**，实现与实测验收见 `docs/analysis/2027-01-02-w11-draft-bspline-bezcurve.md`。

## 1. 结论摘要

1. **语料面：12 个产品、136 个对象。**
   - `draftobjects.bspline.BSpline`：**135 对象 / 11 个产品**；全部 `Closed=false`、`MakeFace=true`、`Parameterization=1.0`；全部保存态为单条 B-spline edge（`wire=0, edge=1, vertex=2`）。
   - `draftobjects.bezcurve.BezCurve`：**1 对象 / 1 个产品**（`library2/079.FCStd` 的 `BezCurve`）；`Degree=3`、`Closed=false`、`MakeFace=true`、4 个控制点；保存态为单边 wire（`wire=1, edge=1, vertex=2`）。
   - 其中 **4 个平面 BSpline 已被既有 `draft-draw` L2 路径翻译**（`qq/benz` 2 个、`qq/demo` 2 个，`parametricLevel=rebuilt`、零 import）；剩余 **131 个非平面 BSpline + 1 个 3D BezCurve = 132 个对象仍为 L3′ `shape-asset`**，即 132 次 `cad.import_brep`。
2. **上游 L1 路线已具备全部所需 API，无需等待上游新版本。**
   - BSpline：`cad.interpolateCurve(points, { periodic: false })`（faijs 0.58 实际走 chord-length 参数化，与 FreeCAD `Parameterization=1.0` 一致）在全部 **135/135** 对象上与保存态 NURBS 逐项一致：degree、pole 数、knots、multiplicities、trim 区间完全一致；pole 最大差 `4.466e-18`、9 点采样最大差 `4.522e-18`。
   - BezCurve：语料单段是标准 cubic Bezier，`Points` 即 4 个控制点；由 `cad.nurbsCurve({ degree: 3, poles: Points, knots: [0,1], multiplicities: [4,4] })` 构造的 NURBS 与保存态 degree/poles/knots/multiplicities 完全一致（差 0），采样差 0。该对象的源拓扑是 wire 而非裸 edge，发射时需 `cad.wireFromEdges([nurbs])` 才能保持 `wire=1, edge=1`。
   - 验证脚本：`out/bspline-eval-scan.ts`、`out/bspline-geom-compare.ts`；结果 `out/bspline-eval/scan.json`、`out/bspline-eval/compare.json`。
3. **推荐路线：直接做上游 L1 参数化翻译器，不做 L2 主路径。**
   - **BSpline（open，`Parameterization=1.0`）**：`cad.interpolateCurve(Points, { periodic: false })` 输出裸曲线边（`wire=0, edge=1, vertex=2`），与源保存态拓扑计数一致；`cad.interpolateCurve` 的 `periodic:true` 选项也已在 faijs 0.58 实测可用（返回 periodic NURBS），后续可扩展到 Closed=true 分支。
   - **BezCurve（单段 open）**：`cad.wireFromEdges([cad.nurbsCurve({ degree, poles: Points, knots: [0,1], multiplicities: [degree+1, degree+1] })])`；多段 open 可按 FreeCAD `_segpoleslst` 的 `Points[1:]` 按 `Degree` 分块，每段用上段末点作为起点拼 `cad.nurbsCurve` 后 `wireFromEdges`。
   - **L2 退路**：仅在遇到当前 `cad.interpolateCurve` 无法表达的配置时才值得补——例如未来语料出现 `Parameterization=0/0.5`（uniform/centripetal）或自定义 `Parameters`；此时可在上游 `interpolateCurve` 增加 `parameterization`/`parameters` 选项，或复用 `draft-draw` 已有的 `getNurbsCurveData` 静态读取保存态 NURBS，经 `cad.nurbsCurve` 发射（3D 曲线 + `wireFromEdges`）。现有语料 135/135 均为 `Parameterization=1.0`，L2 主路径属于额外复杂度且只计 `rebuilt`、不计 L1 覆盖率。
4. **W11 已实施上游 L1 翻译器，实测收益（0.58.0 W10 基线 → W11，12 个产品重新转换，见 `out/w11-summary.json`）：**
   - 131 个非平面 BSpline + 1 个 BezCurve = **132 个 L3′ 对象全部转为 L1 原生**；4 个既有平面 BSpline 仍走 `draft-draw` L2。
   - **`cad.import_brep` 调用实测 304 → 177（−127）**；**`.brp` 资产 372 → 240（−132）**。资产减少数与 132 个对象一一对应；调用少减 5 次是因为部分对象原本未进入最终脚本可达调用（详见实施报告 §2）。
   - `qq/绿松石吊坠案例` 仍为 2 次 import（Geometry 资产 13→11），未达到 0 import；评估阶段的 0 import 预测已按实测修正，残余由后续阶段处理。
5. **仍需遵守的静态边界（不把运行期尝试带进翻译器）：**
   - 只按精确 proxy 类识别；Points 文件缺失/计数与二进制长度不符、`Closed && 首尾点相同`、`Parameterization != 1.0`（当前不支持的配置）、`BezCurve` 多段/Closed 未实现前，均在转换期静态回退 L3′，不运行期试错。
   - `closed` BSpline 的 `MakeFace=true` 在 FreeCAD 里是 `Part.Face(shape)` 失败可忽略的 best-effort 分支；未来实现 Closed 时需单独的静态可面化证明，不能直接假定可建 face。
   - `cad.sweep` 实测要求 spine 为 wire：直接用 `cad.interpolateCurve` 返回的裸曲线边喂 `cad.sweep` 会抛 `E_SWEEP_FAILED: sweepPipeShell: the spine must be a wire`；若后续翻译的 Sweep 消费这类裸边 spine，需要在消费点用 `cad.wireFromEdges([curve])` 包装（或仅在明确需要 wire 的消费上下文包装），不要改变源 BSpline 对象本身的 edge 拓扑计数。
   - BezCurve 源对象是 wire，因此其翻译必须直接发 `wireFromEdges`，否则拓扑计数（wire 1→0）会与源不一致，也会影响后续 spine 消费。

## 2. 语料明细与 W11 实测收益

| 产品 | BSpline 对象 | BezCurve 对象 | 已由 draft-draw 翻译（平面） | 原 L3′ 对象 | W10 import 调用 | W11 import 调用 | 变化 | W10 `.brp` 资产 | W11 `.brp` 资产 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `library2/079.FCStd` | 0 | 1 | 0 | 1 | 9 | 8 | −1 | 9 | 8 |
| `qq/01.FCStd` | 2 | 0 | 0 | 2 | 11 | 9 | −2 | 11 | 9 |
| `qq/02.FCStd` | 4 | 0 | 0 | 4 | 14 | 10 | −4 | 14 | 10 |
| `qq/benz.FCStd` | 2 | 0 | 2 | 0 | 68 | 68 | 0 | 68 | 68 |
| `qq/demo.FCStd` | 2 | 0 | 2 | 0 | 21 | 21 | 0 | 21 | 21 |
| `qq/face.FCStd` | 4 | 0 | 0 | 4 | 8 | 4 | −4 | 8 | 4 |
| `qq/ship.FCStd` | 2 | 0 | 0 | 2 | 23 | 21 | −2 | 23 | 21 |
| `qq/投影曲面示例.FCStd` | 1 | 0 | 0 | 1 | 4 | 4 | 0 | 9 | 8 |
| `qq/百花缭乱.FCStd` | 111 | 0 | 0 | 111 | 116 | 5 | −111 | 141 | 30 |
| `qq/绿松石吊坠案例.FCStd` | 2 | 0 | 0 | 2 | 2 | 2 | 0 | 13 | 11 |
| `qq/艺术瓶子纹理.FCStd` | 4 | 0 | 0 | 4 | 26 | 23 | −3 | 42 | 38 |
| `qq/艺术瓶子纹理2.FCStd` | 1 | 0 | 0 | 1 | 2 | 2 | 0 | 13 | 12 |
| **合计** | **135** | **1** | **4** | **132** | **304** | **177** | **−127** | **372** | **240** |

> 说明：上表为 0.58.0 W10 基线逐件重新转换后的 W11 实测，不等同于全量 503 件 fresh census；W11 后未重跑全量 census。

## 3. 几何等价验证

- 样本：12 个产品中全部 136 个 BSpline/BezCurve 对象。
- 方法：用 occt-wasm 直接读取源保存态 `.brp` 的 edge NURBS 数据（`getNurbsCurveData`），与候选构造的 NURBS 数据比较 degree、pole 数、poles 最大绝对差、knots/multiplicities 最大差、periodic/rational 标志、曲线参数域，并做 9 点曲线采样比较。
- 结果：**136/136 exact**。
  - 135 BSpline：`parameterization=1.0`，`periodic=false`，`rational=false`；degree/poles/knots/multiplicities 全部一致；最大 pole 差 `4.466e-18`，最大采样差 `4.522e-18`（数值舍入量级）。
  - 1 BezCurve：`degree=3`，4 poles，knots `[0,1]`，multiplicities `[4,4]`；pole/knot/multiplicity 差均为 0，采样差 0。
  - 边界：2 点 BSpline（4 个对象）也精确匹配，faijs 自动降到 1 次插值，与 FreeCAD 保存态一致。
- 形状拓扑计数：
  - `cad.interpolateCurve` → `solid=0, shell=0, face=0, wire=0, edge=1, vertex=2`，与源 BSpline 保存态一致；
  - `cad.wireFromEdges([curve])` → `wire=1, edge=1, vertex=2`，与源 BezCurve 保存态一致。

## 4. 路线对比

| 维度 | 上游 L1（推荐） | L2 保存态 NURBS 重建（备选） |
|---|---|---|
| 数据来源 | 源对象属性 `Points`/`Degree`/`Parameterization`/`Closed` | 源 `.brp` 保存态 NURBS（poles/knots/mults/weights/trim） |
| 覆盖 | 135 BSpline + 1 BezCurve 语料 136/136 精确 | 理论覆盖所有保存态曲线，包括任意 Parameterization/trim |
| 参数化等级 | L1（结构参数化，计入 L1 覆盖率） | `rebuilt`（L2，不计 L1） |
| 依赖 | faijs 0.58 已有 `cad.interpolateCurve` / `cad.nurbsCurve` / `cad.wireFromEdges` | 需把现有 draft-draw 的 NURBS 读取扩到 3D + 处理 trim/多段/面化，新增代码更多 |
| 风险 | `Parameterization != 1.0` 当前无参数化选项（语料为 0 个）；Closed/MakeFace 分支需单独证明 | 易把 L2 当主路径，降低 L1 覆盖且需额外等价门工作 |
| 结论 | **W11 主实现路线**；先落地 open BSpline + 单段 open BezCurve 静态分支 | 仅作为未来 exotic 配置的退路，或上游补齐参数化选项前的兼容方案 |

## 5. W11 实现切片（已完成）

1. 新增 `src/draft-bspline.ts`（或并入现有 draft proxy 模块）：识别 `Part::Part2DObjectPython` + `draftobjects.bspline.BSpline` / `draftobjects.bezcurve.BezCurve`；转换期读 `Points` 向量文件、`Closed`、`MakeFace`、`Parameterization`、`Degree`；静态生成计划。
2. `feature-translate.ts` 增加 BSpline/BezCurve 分支：
   - BSpline open 且 `Parameterization=1.0`：`cad.interpolateCurve(points, { periodic: false })`；
   - BezCurve open 单段且 `len(points) >= 2`、`degree=len(points)-1`：`cad.wireFromEdges([cad.nurbsCurve({ degree, poles: points, knots: [0,1], multiplicities: [degree+1, degree+1] })])`；
   - 其他配置暂静态回退既有 L3′（`shape-asset: draft-bspline-...` / `draft-bezcurve-...`），不发射运行期探测。
3. 补单测（代理识别、静态拒绝矩阵、发射代码/拓扑计数、arity 偏移）；转化 12 个产品核对 imports 变化；选择 1–2 个代表样本（`qq/01` 或 `library2/079`）跑 roundtrip + FreeCAD v2 parity，确认曲线 channel PASS / MATCH 后再扩展验收。
4. 若 `qq/绿松石吊坠案例` 达到 0 import，按规则跑 roundtrip PASS（新增则按编号顺序写入 `scripts/roundtrip-pass.txt`）与 v2 parity MATCH；文档与代码同一次 commit 并双远端推送。

## 6. 复现与证据

- 扫描脚本：`out/bspline-eval-scan.ts`、`out/bspline-geom-compare.ts`
- 结果：`out/bspline-eval/scan.json`、`out/bspline-eval/compare.json`
- 基线来源：`out/census-057-baseline.json`（503 件，0.57.1）与本轮 0.58.0 全量 census（见主计划 §4.1 刷新）
