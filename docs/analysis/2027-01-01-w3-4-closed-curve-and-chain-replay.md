# W3-4：非圆闭合边引用与链重放修复 — 多岛轮廓、精确曲线抬升、刀体 plan 重放、边界等价兜底

- 日期：2027-01-01
- 依据：`docs/plans/2026-12-30-import-brep-status-and-elimination-plan.md` §7.6 W3（按 W2 Top 原因逐项提升证明与能力）
- 代码基线：`main` HEAD `46b3ace7`（W3-3 已完成并双远端推送）；`@faicad/faijs-all` **0.58.0**（已安装 `node_modules/@faicad/faijs` 0.58.0）

## 1. 起点：W3-3 剩余两类阻塞

W3-3 收口 `referenced edge degenerate` 后，目标 68 个对象解除本层阻塞，剩余主要归为：

1. **上游 Fillet 引用非圆闭合边**（Groove/BSpline 等，26 对象）：旧 `closedCircleKey` 只识别解析圆，非圆闭合 BSpline 仍被 `fp.length<2` 判 `referenced edge is degenerate`；即使放开身份匹配，冻结 FreeCAD 参数化与 occt-wasm 重放参数化存在漂移，等分采样坐标差可达 0.01 mm，`1e-4` 容差会误拒。
2. **链重放无法对齐上游刀体/拓扑**：
   - `chain replay failed: fillet replay: a referenced edge matched 0 chain edges`（26 对象）；
   - `chain replay failed: fillet replay: fuse failed`（3 对象）。
   典型原因包括自定义方向 Pocket009 的刀体沿草图法向重放与冻结几何分叉、布尔分割粒度不同（冻结 10 边 vs 重放 8 边但几何相同）、开放边共享端点指纹多命中但曲线不同、Groove/Revolution `ReferenceAxis` 不可解析时仍尝试重放。

目标样本为 `library2/015/016/017.FCStd`（三件共 70 个 dressup 对象）与 `qq` 批次 11 件产品（含 iPhone se5、三星 galxy t9、播放器、三星 g9、录音笔、FIML STD、fiml lader、曲面头盔建模实例等）。

## 2. 改动

### 2.1 多岛轮廓、精确非圆曲线抬升与 revolve axis 对象签名（`src/edge-remap.ts`）

- `buildContourFace` 多岛轮廓按包含深度分层：偶数深度独立岛、直接子环为孔，多岛返回 `kernel.makeCompound(faces)`；`EdgeRemapKernel` 增加可选 `makeCompound`。`qq/录音笔.FCStd` 由此达到 imports 0 / released 4/4。
- 非圆曲线段复用 faijs 运行期同源导出 `toContourBlueprints`（`@faicad/faijs/api/profile`）+ `liftCurve2dToPlane`（`@faicad/faijs/geometry2d/bridge/lift-on-plane`）+ `makePlane`（`@faicad/faijs/geometry2d/bridge/plane`）逐段抬升真实曲线边，替代旧端点弦退化。
- raw `kernel.revolve(shape, axis, angle)` 的 axis 统一为 `{ point:{x,y,z}, direction:{x,y,z} }` 对象形态（传数组会 NaN 卡死），接口、调用与 fake 测试同步。

### 2.2 减性刀体 plan 逐 op 重放与布尔容差（`src/edge-remap.ts`、`src/feature-translate.ts`、`src/convert.ts`）

- `src/edge-remap.ts` 新增：
  - `planContoursToSketch`：对 `SubtractiveToolPlan.contours` 先调用 `prepareContoursForEmission`（与运行期发射逐字形同源），再把 `centerStartEndArc` 还原为 `centerAngleArc`。
  - `buildContourFaceOnPlan` / `buildContourFaceFrame`：用 `plan.plane` 的 origin/normal/xAxis 构面，yAxis=normal×xAxis，与 `cad.sketchOnPlane` 同帧。
  - `obliqueShearOfPlan`：复刻 `feature-translate` 斜棱柱剪切矩阵（4×4 行主序）。
  - `replaySubtractiveToolPlan`：prism 垂直方向走 `kernel.extrude(face, dir)`；斜棱柱走 `kernel.extrude(face, extrudeVec)` 再 `kernel.generalTransform(ext, m12)`；revolute 走 `kernel.revolve(..., {point, direction}, 2π)`；compound 成员 `kernel.fuse(..., [], 1e-7)`。
  - `EdgeRemapKernel` 增加可选 `generalTransform(shape, m12)`。
- `src/feature-translate.ts` 导出 `SUBTRACTIVE_TOOL_FUZZY = POCKET_PRISM_FUZZY`（`1e-6`）；`ReplayOp` 的 cut 新增可选 `fuzzyValue`，`buildReplayOps`/loose 对 plan Pocket 标注后，`replayChain` 在 `fuzzyValue !== undefined` 时调用 raw `kernel.booleanOp(1, [chain], [tool], { fuzzyValue })` 并取 `.result`，对齐运行期 `cad.subtract` 经 `booleanBrep` → `kernel.booleanOp` 的路径。
- `src/convert.ts` 把 `subtractiveToolPlans: subtractiveToolRebuilds` 传入 `computeEdgeOrdinalRemap`，贯穿 `buildReplayOps`/`buildLooseReplayOps`/`singleStepShape`；`singleStepShape` 对 `PartDesign::Pocket`/`Hole` 若有 plan 直接返回 `replaySubtractiveToolPlan` 刀体形状。

### 2.3 非圆闭合边身份与跨内核投影兜底（`src/edge-remap.ts`）

- `ClosedCurveKey = ClosedCircleKey | { kind: 'curve'; geometry; length; samples }`，`samples` 为 32 个参数等分点；`closedCurveKey` 要求长度 `> 1e-7`（排除极点退化边），`sameClosedCurveKey` 支持循环移位/反向比较。
- 针对冻结 FreeCAD BSpline 与 occt-wasm 重放参数化漂移（弧长可一致到 1e-8，但采样坐标差 0.001~0.011 mm），新增 `sameClosedCurveEdge(kernel, key, edge, edgeKey?, frozenEdge?, tol=1e-4)`：快判失败后，同类型且弧长在 `max(1e-3, 1e-5*maxLen)` 内时，用 raw `projectPointOnEdge` 把采样点投影到对侧真实边，要求最大距离 ≤ `1e-4`（双向可用时双投影）；缺 projection 能力 fail-closed。
- `replayChain` 的 fillet/chamfer 闭合边匹配、`replayDomainMatches` 兼容、`matchClosedCircleOrdinals` 闭合分支均改用 `sameClosedCurveEdge`。
- 开放边共享端点重复指纹消歧：`ReplayOp` 的 fillet/chamfer 新增 `edgeCurves?: (CurveEdgeIdentity | undefined)[]`，`replayFilletLikeOp` 对开放边保存 `curveEdgeIdentity(kernel, edge)`；新增 `sameOpenCurveEdge`（同类型、长度相对 1e-5 / 最小 1e-3、采样或投影 ≤ 1e-4）与 `selectFilletEdgeHits`（指纹多命中时用曲线身份消歧，0/多命中仍 fail-closed）；`matchClosedCircleOrdinals` 开放边分支同样使用。
- `buildReplayOps` 对 `PartDesign::Revolution`/`Groove` 且 `!resolveAxisRef(obj, 'ReferenceAxis')` 的步骤，按运行期 `feature-translate` 返回 `*-edge-axis-unsupported` → frozen Shape 资产导入的语义，读取该对象冻结 `Shape.brp`、`kernel.fromBREP`，push `{ op: 'base', shape }` 覆盖链（015 Groove029 `ReferenceAxis=Sketch069 Edge1` 即此路径）。

### 2.4 布尔分割粒度不同的边界等价兜底（`src/edge-remap.ts`）

- 新增 `edgeSetsCoincide(kernel, aEdges, bEdges, tol=1e-4)`：退化边按顶点位置多重集对应，非退化边各取 9 点（含端点、8 等分）用 `projectPointOnEdge` 到对侧全部边求最小距离，要求双向覆盖。
- 新增 `shapeGeometricallyEquivalent(kernel, a, b, tol=1e-4)`：要求 `getVolume`/`getSurfaceArea`/`getCenterOfMass`/`getBoundingBox` 可用，体积/面积相对差 ≤1e-6（至少 1e-6）、质心距离/bbox 各轴 ≤1e-4。
- `computeEdgeOrdinalRemap`：`replayDomainMatches` 失败时，只有 `shapeGeometricallyEquivalent && edgeSetsCoincide` 才走边界等价兜底；兜底仅对 wanted 引用边严格唯一映射：含闭合 wanted 走 `matchClosedCircleOrdinals`（开放边+曲线消歧），否则 `matchEdgeOrdinals` 失败后增加 `matchCurveEdgeOrdinals` 二次尝试；任一边找不到完整同几何重放边仍失败（094 反例体积差 1.7e-4 被拒）。

### 2.5 祖先链与选择链风格修正（`src/codegen.ts`、`src/convert.ts`、`src/dressup-edge-verdict.ts`）

- `src/codegen.ts` 新增 `firstLinkValue`/`featureBaseChain`/`bodyActiveChainNames`/`activeChainByBody` 等辅助，`bodyFeatureNames` 参数改 readonly；`src/convert.ts` 重放链改用 `featureBaseChain(...) ?? bodyFeatureNames(...)`，修正 BaseFeature 祖先链隐藏分支。
- `src/dressup-edge-verdict.ts`：`isPd && paramProven` 的 `argStyle` 从 `anchored` 改为 `retargetable`，修复参数化序号见证锚定 Pad 导致运行期 `nth(30)` 越界的问题；对应单测 `src/dressup-edge-verdict.test.ts` 断言同步更新。

### 2.6 单测

- `src/edge-remap.test.ts` 新增 W3-4 用例（`closedCurveKey` 循环移位/反向/长度/类型拒绝；ReferenceAxis 不可解析时 reset 为冻结 Shape base 且不调用 revolve；revolve axis 对象断言等），现 43 用例。
- `src/codegen.test.ts` 新增 3 个 BaseFeature 祖先链用例，现 83 用例。
- 清理全部临时 `FAIJS_DEBUG_*` 调试埋点；源码中已无 `FAIJS_DEBUG_` 环境变量读取。

## 3. 真实产品复测（最终代码，`@faicad/faijs-all` 0.58.0）

### 3.1 13 个共同产品前后对比（W3-3 基线 `out/w3-3-census-final.jsonl` → W3-4 最终普查）

数据文件：`out/tmp-015-c20.jsonl`（015）、`out/tmp-016-17-c1.jsonl`（016）、`out/tmp-017-c2.jsonl`（017 最终）、`out/tmp-w3-4-qq-c1.jsonl`（qq 11 件）。

| 产品 | imports 前→后 | released 前→后 |
| --- | --- | --- |
| `library2/015.FCStd` | 15 → 15 | 0/27 → 27/27 |
| `library2/016.FCStd` | 15 → 15 | 0/27 → 27/27 |
| `library2/017.FCStd` | 9 → 9 | 0/16 → 16/16 |
| `qq/FIML STD.FCStd` | 5 → 3 | 4/11 → 8/11 |
| `qq/iPhone se5.FCStd` | 1 → 1 | 2/10 → 7/10 |
| `qq/iPhone se5 (1).FCStd` | 1 → 1 | 2/10 → 7/10 |
| `qq/三星g9.FCStd` | 1 → 1 | 5/9 → 6/9 |
| `qq/三星galxy t9.FCStd` | 1 → 1 | 4/11 → 6/11 |
| `qq/三星galxy t9 (1).FCStd` | 1 → 1 | 4/11 → 6/11 |
| `qq/录音笔.FCStd` | 1 → 0 | 2/4 → 4/4（fillet 0→4） |
| `qq/播放器.FCStd` | 1 → 1 | 9/17 → 12/17 |
| `qq/播放器 (1).FCStd` | 1 → 1 | 9/17 → 12/17 |
| `qq/曲面头盔建模实例.FCStd` | 1 → 1 | 2/16 → 8/16 |
| **合计** | **53 → 50（−3）** | **43 → 146（+103）** |

- 13 个产品中 **0 个 imports 上升**；`matched 0 chain edges` 标签对象 **35 → 0**、`chain replay fuse failed` 标签对象 **11 → 0**；015/016/017 三件全部 dressup 对象 released（70/70）。
- 释放/改善典型：
  - `qq/FIML STD.FCStd`：`Fillet002/003` 等恢复 native，chamfer 0→2，imports 5→3；
  - `qq/录音笔.FCStd`：`Fillet001/002/003` 全部 native，imports 1→0、fillet 0→4；
  - `qq/曲面头盔建模实例.FCStd`：released 2/16→8/16，原 `Fillet010-015 chain replay fuse failed` 不再出现；
  - `qq/iPhone se5`/`三星galxy t9`/`播放器`/`三星 g9`：多个 `matched 0 chain edges` 对象转为 native 或下一层原因。
- **回退如实登记**：`qq/播放器.FCStd` 的 `Fillet005/010/013/015` 由基线 native 变为 `chained-dressup`（上游 `Fillet004/006/007/009/011/012/014` 释放为 native 后，下游需重放域序号证明而当前未通过；imports 维持 1→1，未发生产品级转换回退；总 released 9→12）。
- **未消除的根 gate**：`library2/015/016` imports 维持 15→15、`017` 维持 9→9，原因是 Body 根终端 gate 仍将整根 Body 冻结为 `cad.import_brep({ asset: "PartShapeN" })`（导出脚本各 Body 模块仅 ~182 字节），对象级 remap 不进入最终脚本；属于计划 §304 所述「根冻结吃掉对象级收益」问题，转 W4 根链认证/DCE 拆解，不在本项 dressup 代码里打补丁。
- **015/016 roundtrip 诚实披露**：`015.FCStd`、`016.FCStd` 在 roundtrip 仍 `FAIL(geometry): root not reproduced: Body028(PartDesign::Body) vol=3872611.8443 ...`（`out/tmp-roundtrip-w3-4.log`）。由于本轮对象级修复未改变这两个 Body 的整根 `PartShape10.brp` import 输出，该失败表现为既有 root 冻结链路问题；两件**不**纳入 `scripts/roundtrip-pass.txt`。`017.FCStd` roundtrip PASS（已在清单）。

### 3.2 qq 批次剩余原因

`matched 0` 与 `fuse failed` 标签消除后，剩余未释放对象转为后续层次原因：

- `chained-dressup` 16 个；
- `replay domain drift`：三星galxy t9 frozen 306 vs replay 306（4 个）与 315 vs 315（2 个）、三星g9 137/137、216/216、244/244（各 1 个）、fiml lader 28/26（1 个）；
- `unstable-chain` 4 个；`chamfer type 2` 2 个；`chamfer-on-subtractive-base` 4 个；`fillet-transformed-base:Mirrored` 1 个；
- `曲面头盔建模实例` 另有 4 个已 native 但被 `root-gate-or-other-frozen` bucket 归为未释放。

## 4. 验收

- **roundtrip（occt-wasm `.faijs` → FCStd）**：
  - 新增 MATCH 候选 `../qq/FIML STD.FCStd` **PASS**（`out/tmp-rt-fimlstd.json`：total=1, pass=1, fail=0, skip=0）；
  - 回归/已在清单样本 `../library2/017.FCStd`、`../qq/fiml lader.FCStd`、`../qq/录音笔.FCStd`、`../qq/香氛喷雾.FCStd`、`../qq/三星g9.FCStd`、`098.FCStd` **PASS**（`out/tmp-roundtrip-w3-4.json` 017 pass；`out/tmp-rt-a.json` 2/2；`out/tmp-rt-b.json` 3/3）；
  - 目标 7 件 **7/7 PASS**；`015/016` 2 件 FAIL 如上披露，不列入验收通过与 pass 清单。
- **FreeCAD v2 parity**：
  - `qq/FIML STD.FCStd` **MATCH**（`out/tmp-parity-w3-4-fimlstd/`：samples=1, verdicts MATCH=1, gateSummaryChecked=1, archiveContractChecked=1）；
  - 回归 6 件（`library2/017.FCStd`、`library/098.FCStd`、`qq/fiml lader.FCStd`、`qq/录音笔.FCStd`、`qq/香氛喷雾.FCStd`、`qq/三星g9.FCStd`）**6/6 MATCH**（`out/tmp-parity-w3-4/`：samples=6, verdicts MATCH=6, gateSummaryChecked=6, archiveContractChecked=6, noTruth=0, noRun=0, noCandidateRoots=0）。
- **`scripts/roundtrip-pass.txt`**：按序插入 `../qq/FIML STD.FCStd`（位于 `../qq/fiml lader.FCStd` 之前），非注释条目 **123 → 124**；未加入 `library2/015/016`。
- **单测/构建**：`npm run test:unit` **77 文件 946 测试全绿**；`npx tsc --noEmit -p tsconfig.json`、`npm run lint`、`npm run build` 通过。
- **边界约束**：未放宽 `GATE_TOLERANCE=1e-8`；未引入运行期尝试/修补，所有释放/回退在转换期静态判定。

## 5. 后续

- 转入 **W4**：拆解 `library2/015/016`（以及 `017` 等）已发选择链但产品 imports 未降的 Body 根终端 gate / DCE 问题，定位 Body028 `root not reproduced` 的真实根因并修根链认证，而不是在 dressup 层补丁。
- 继续消化本轮新暴露的下一层原因：`chained-dressup`（下游 native 上游后的 C2 见证）、`replay domain drift`（三星galxy t9 306/306、315/315，三星g9 137/137、216/216、244/244，fiml lader 28/26）、`chamfer type 2`、`chamfer-on-subtractive-base` 与 `fillet-transformed-base:Mirrored`。
