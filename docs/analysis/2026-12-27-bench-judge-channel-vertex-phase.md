# bench 判据通道复盘：强制 vbbox 把「圆接缝相位」误判成 MISMATCH

日期：2026-12-27
样本：全量 bench 130 件（`out/_bench-rebased`，当前 HEAD `71422be` 转换产物）
判据：`scripts/parity-judge-fc.py`（提交版默认口径）vs 临时运行器 `out/_judge-run.mjs`

## 1. 结论摘要

本批 bench 的两个 parity 数字口径不同：

- 旧口径（`out/_judge-run.mjs` 强制 `FAIJS_VBBOX=1`）：MATCH 113 / MISMATCH 16 / NEAR 1；
- 提交版口径（`scripts/p1-parity-judge.ts`：不传 `FAIJS_VBBOX`，主通道
  `optimalBoundingBox`，越界时由 judge 内置 vertexBBox 见证升级）：
  **MATCH 127 / MISMATCH 1 / NEAR 2**。

差异的 16 行里，14 行 MISMATCH→MATCH、2 行 MISMATCH→NEAR。14 个升级件全部
经**对称差独立复核**：`truth.cut(cand)` 与 `cand.cut(truth)` 体积恒为 **0.0**
（FreeCAD 布尔，非不变量近似），即两侧是逐位相同的实体。它们根本不是几何差异，
而是**顶点集表示差异**——闭合解析圆柱的接缝（seam）角不同，而临时运行器把
「顶点范围（vbbox）」当成了 bbox/中心的主判据。

**这不是放宽容差，而是修正判据口径**：提交版 `parity-judge-fc.py` 的文档明确
`FAIJS_VBBOX` 默认关（B-spline 未裁剪参数域场景才手动开），见证通道存在的
目的正是「主通道 bbox 保守外扩时用顶点范围升级」，而不是把顶点相位升格成主判据。
临时运行器 `out/_judge-run.mjs` 的 `FAIJS_VBBOX: '1'` 属本地漂移（提交脚本
从不设置它）。已把该运行器改回提交版口径并在文件头注明原因。

## 2. 机制：闭合圆的接缝位置是内核约定，不是几何

faijs 侧整圆走 `makeCircleEdge(center, normal, radius)`（occt-wasm），没有
xDirection 入参；OCCT 按 `gp_Ax2(P, N)` 的内置规则取 XDirection，于是接缝落在
**只由法向决定**的世界方向上。实测（`out/_seam-exp/kernel-probe.mjs`）：

| 法向 | makeCircleEdge 接缝 | makeCircleArc(a0..a0+2π) 接缝 |
|---|---|---|
| +Y | +Z | a0=0→+Z，a0=π/2→+X，a0=−π/2→−X |
| +Z | +X | 同上（内部帧 XDir=+Z，θ 从 +Z 起算） |
| +X | +Z | 同上 |

同时实测：`plane.xAxis`（`[1,0,0]`/`[0,0,1]`/`[0,0,-1]`/`[0,1,0]`）对整圆接缝
**毫无影响**——`lift-on-plane.js` 的整圆分支只传 center/normal/radius。因此
FC 草图圆（`AngleXU=0`，接缝在放置后的局部 +X）与 faijs 重建圆（接缝在
canonical 方向）之间可以差任意角度；只要截面是整圆，实体点集完全一致。

典型件 `freecad-f462945aec_reference_base`（同心双圆环拉伸）：真值接缝沿世界
+X、候选沿 +Z；体积/面积相对差 ~2e-14，但强制 vbbox 下
`size=[1, 0, 1]`、`center=[0.794, 0, 0.794]` ⇒ worst=1.0。切回 optimalBoundingBox
后 worst=2.21e-14（MATCH）；对称差 0.0。

## 3. 证据

### 3.1 逐件对照（旧强制 vbbox → 新提交版口径）

| 文件 | 旧 | 新 | 对称差 t−c / c−t |
|---|---|---|---|
| freecad-f462945aec_reference_base | MISMATCH 1.00e+0 | MATCH 2.21e-14 | 0 / 0 |
| freecad-e5f71d8ec5_reference | MISMATCH 9.70e-2 | MATCH 2.99e-10 | 0 / 0 |
| freecad-7cdcffd677_reference | MISMATCH 5.98e-2 | MATCH 2.05e-7 | 0 / 0 |
| freecad-fa0a1abef3_reference | MISMATCH 5.18e-2 | MATCH 3.28e-10 | 0 / 0 |
| freecad-72ede22ab3_reference | MISMATCH 4.92e-2 | MATCH 7.15e-14 | 0 / 0 |
| freecad-d3e6e6c29f_reference | MISMATCH 4.65e-2 | MATCH 4.83e-6 | 0 / 0 |
| freecad-8c88cd424a_reference_target | MISMATCH 3.60e-2 | MATCH 7.11e-14 | 0 / 0 |
| freecad-4f4363246f_reference | MISMATCH 3.26e-2 | MATCH 9.78e-12 | 0 / 0 |
| freecad-28017b195b_reference | MISMATCH 3.10e-2 | MATCH 3.12e-8 | 0 / 0 |
| freecad-1414518935_reference | MISMATCH 2.78e-2 | MATCH 1.59e-14 | 0 / 0 |
| freecad-f6acaf4a8e_reference_target | MISMATCH 2.51e-2 | MATCH 8.80e-14 | 0 / 0 |
| freecad-8a33b3d369_reference | MISMATCH 2.06e-2 | MATCH 3.40e-15 | 0 / 0 |
| freecad-03561c2ec4_reference | MISMATCH 1.28e-2 | MATCH 1.00e-9 | 0 / 0 |
| freecad-e6ffa6880d_reference | NEAR 6.99e-4 | MATCH 2.76e-7 | 0 / 0 |
| freecad-267c305ba0_reference_target | MISMATCH 2.56e-3 | NEAR 1.27e-5 | 未测（见 §4） |
| freecad-ea9e0049d3_reference | MISMATCH 1.20e-3 | NEAR 8.42e-4 | 未测（见 §4） |

对称差复核脚本：`out/_seam-exp/sdiff-run.mjs`（`Part.read` + `cut`/`common`）。
对照组 `freecad-805633e8a2_reference`：`t−c=1315.446`、`c−t=0`（候选是真值的真子集），
证明该复核手段能识别真实缺失，不是永远报 0。

### 3.2 无任何 MATCH 退化

旧口径 113 个 MATCH 在新口径下全部仍 MATCH（127 = 113 + 14 升级）；
新口径下也没有任何 witness 升级记录（`witness` 字段 0 次），即 130 件里
optimalBoundingBox 全部直接可用，见证通道没有被触发也无需触发。

## 4. 剩余真实残差（3 件）

- `freecad-805633e8a2_reference`：MISMATCH，体积 3803.79 vs 2488.34（−34.6%），
  真值 1 solid / 候选 8 solids，对称差 1315.45（候选缺料）。属布尔分裂/碎屑类，
  需单独定位（此前记录其数值受远端 construction 标志改动影响：0.01456→0.34583）。
- `freecad-ea9e0049d3_reference`：NEAR，体积相对差 8.42e-4、面积 5.82e-4，单 solid
  两侧，vbbox y 向略有出入（−81.88..60 vs −82.43..60）。
- `freecad-267c305ba0_reference_target`：NEAR，体积相对差 1.27e-5（恰超 1e-5），
  拓扑计数小异（edges 88 vs 82、vertices 58 vs 52）。

## 5. 处置与后续

- `out/_judge-run.mjs` 去掉 `FAIJS_VBBOX: '1'`，与提交版
  `scripts/p1-parity-judge.ts` 同口径；后续基线一律用提交版口径。
- 是否需要让转换器把整圆接缝对齐 FC 的 `AngleXU`（消除 vbbox 层面的相位差），
  属**表示层**优化，不影响几何交付；整圆接缝由 occt-wasm `makeCircleEdge` 的
  法向约定决定，若要控制需核心支持（如允许 `makeCircleArc(a0,a0+2π)` 或
  `rotate` 接缝）。当前不作为 parity 阻塞项。
