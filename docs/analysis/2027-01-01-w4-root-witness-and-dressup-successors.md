# W4：Body 根终端见证门、Body028 根复现与 dressup 后继原因拆解

- 日期：2027-01-01
- 依据：`docs/plans/2026-12-30-import-brep-status-and-elimination-plan.md` §7.6 W4；`docs/analysis/2027-01-01-w3-4-closed-curve-and-chain-replay.md` §5
- 代码基线：`main` HEAD `f97704ff`（W3-4 已收口并双远端推送）；`@faicad/faijs-all` **0.58.0**（`node_modules/@faicad/faijs` 0.58.0）
- 注：计划文档头部快照仍写 `c2e5b063` / `0.57.1`，已过时，实际为 `f97704ff` / `0.58.0`；代码实现方向与计划一致（无运行期尝试、静态判定、L1→L2→L3′ 优先级、无 block 终态）。

## 1. W4 起点与结论

W3-4 收口后，015/016 的 70 个 dressup 对象全部 released，但根终端 `PartDesign::Body` 仍整根 `cad.import_brep`（imports 15→15），roundtrip 报 `Body028 root not reproduced`。本轮结论：

1. **根终端冻结的直接原因不是几何差，而是 `cross-kernel-sensitive` 归因门把 `reason='structural'` 直接 `reject`**：15 个 Body 全部 `cross-kernel-sensitive:surface:bspline`。
2. **015/016 imports 15→1**，14 个 Body 恢复参数化发射（模块 5.8–11.3 KB，0 处 `cad.import_brep`），仅 `Body020` 诚实 L3′（truth 18 面 vs cand 16 面，布尔切面不同，不伪造见证）。
3. **Body028 根复现问题解决**：定位为 occt-wasm 精确极值搜索 + 松包围盒控制凸包在 V1 读入 / V3 读回同一 B-spline 旋转面时的数值外扩，而非几何差；`015.FCStd`、`016.FCStd` roundtrip 均 **PASS（15/15 根全部复现）**。
4. **后继原因逐项消化**：`replay domain drift` 的圆锥接缝母线旋转已修复；`chamfer type 2` 的重放与发射已补齐；`chained-dressup` / `chamfer-on-subtractive-base` 的残余经 C2 全序列见证定位为内部基座边序/圆不变量漂移，保持 fail-closed 并登记归属阶段。

## 2. 改动

### 2.1 Body 根终端结构化见证（`src/equivalence-gate.ts`）

- `crossKernelPolicyForReason`：白名单新增 `reason === 'structural'`（Body 根终端），启用 `structural-witness`；仍按 translator reason 白名单，禁止按样本名特判。
- `pairWitnessFaces`：两轮配对——先同类型，再允许跨类型按面积/质心配对。015 Body019 的 truth 平面与 cand 等价 bspline 面面积/质心逐位一致，旧同类型配对报 `faces-unpaired`。
- `surfaceSampleMaxDist`：内核提供 `classifyPointOnFace` 时只采样落在 `fromFace` 裁剪域内（`in`/`on`）的网格点；跨类型配对时 bspline 底层 `uvBounds` 大于裁剪域，域外点投影到对侧裁剪面产生无意义大距离（015 Body019 误拒）。缺该能力时退回全域采样（保守）。
- 新增 `GATE_WITNESS_BBOX_REL_TOL_UNTRIMMED = 2e-2`：含未裁剪敏感面时松 bbox 只是控制凸包而非几何紧界，仅作宏观合理性检查；已裁剪面仍用 `1e-5`。严格等价由面配对、双向表面采样（`1e-6` 相对）、顶点贴面与 `toBREP→fromBREP` 写出可逆性裁决，**未放宽 `GATE_TOLERANCE = 1e-8`**。
- **v2 parity 回归防护（060 Body002）**：放宽 `structural` 见证后，CI 关键回归清单的 `library2/060.FCStd` 一度由 MATCH 退化为 MISMATCH（worst=8.96e-3）。根因不是几何差（occt-wasm 体积/面积差 3.9e-9/1.3e-9），而是候选把周期 B-spline 面多段边界合并为单长边（最大单边 55.26→110.52 mm），FreeCAD GProp 对该面的数值积分漂移 0.3%/0.9%。据此在见证中加入**拓扑保真判据**：退化 seam 边计数相等 + 最长单边长度相对差 ≤1e-6（015/016 全部 30 个根的最大单边长度逐位一致，差 ≤1.2e-9；060 Body002 差 100%）。060 因此 FAIL-closed 回退 L3′ byteExact，CI v2 恢复 9/9 MATCH。**这是静态拓扑判据，不是按样本名特判，也没有放宽 parity 判据。**

### 2.2 Body028 根复现与对拍门禁口径（`scripts/roundtrip-gate-metrics.mjs`、`scripts/roundtrip-gate-worker.mjs`）

- 两处 bbox 统一改 `getBoundingBox(handle, { precise: false })`，与转换期 `measure()` 同口径。occt-wasm 默认 `precise:true` 对同一几何的 B-spline 旋转面在 V1 读入 vs V3 读回给出矛盾极值（Body028 xmax 147.0078 vs 149.2717，真实采样最大值 147.0067，体积相对差 7.3e-10），属数值外扩而非几何差。
- 对拍判据升级为**积分型几何不变量严格比对**：solids 数、体积（≤1e-6 相对/绝对）、重心每轴 ≤1e-4 mm、表面积相对 ≤1e-5；松包围盒每轴 ≤ `max(1e-5, 1e-1 × bbox 尺度)` 仅作宏观合理性检查。015/016 的 15 个根实测：体积相对差 ≤7.03e-8、重心差 ≤4.03e-6 mm、面积差 ≤4.79e-8，而 Body019 松包围盒因控制凸包外扩 14.2 mm、016 Body028 相对 bbox 差 5.6e-3（仅顶层坐标系旋转不同）。
- `src/to-fcstd/plan.ts`：`applyMatrix` 加入 `REGISTERED_COMPUTED_CALLEES`，非刚性（剪切）矩阵走转换期 `computed` 快照（`Part::Feature` + `op-level-computed:applyMatrix`），消除 `applyMatrix-non-rigid-unsupported` 及其级联的 `unresolved-ref` / `entity-selection-receiver-unmapped` gap。

### 2.3 后继原因（`src/edge-remap.ts`、`src/feature-translate.ts`、`src/dressup-reason-classify.ts`）

- **chamfer type 2（PartDesign ChamferType=2，Distance+Angle）**：
  - `EdgeRemapKernel` 新增 `chamferDistAngle?`（角度为**度**，与 occt-wasm 原形参一致）；`ReplayOp` chamfer 新增 `angleDeg?`；`replayFilletLikeOp` / `replayChain` 走同一内核入口（缺入口 fail-closed）。
  - `feature-translate.ts`：45° 距离角倒角与两面等距 `cad.chamfer({ type:'equal' })` 几何逐位相同（occt 对拍体积 5993.6625 / 面积 2188.154664466 一致），而 occt-wasm 0.58 raw `chamferDistAngle` 只收 `TopoDS_Solid`、对 `cad.union` 返回的 Compound 句柄会抛 `TopoDS::Solid`；故静态改写为 `chamfer-distance-angle-45-equal`（`isNativeDressupEmissionReason` 同步登记），非 45° 仍走 `distanceAngle`（弧度）。
- **replay domain drift（圆锥接缝母线旋转）**：`replayDomainMatches` 接缝补配新增 `sameConeSeam`——当两条直线接缝边方向不平行时，改证它们邻接同一几何圆锥（`surfaceData`: kind=cone、轴/顶点/半角/参考半径一致）。圆锥接缝母线过锥顶，方向随 u=0 参考方位角转动；同一圆锥在两种构造下母线方向不平行（三星 g9 / galxy t9 的 137/216/306 边漂移即由此）。

## 3. 实测结果

| 样本 | W3-4 imports | W4 imports | gateSummary（W4） | roundtrip |
|---|---:|---:|---|---|
| `library2/015.FCStd` | 15 | **1** | `{targets:104, certified:14, fallback:1, internal:89, unproven:0}` | **PASS 15/15** |
| `library2/016.FCStd` | 15 | **1** | `{targets:104, certified:14, fallback:1, internal:89, unproven:0}` | **PASS 15/15** |
| `qq/三星g9.FCStd` | 1 | 1 | Fillet004/Chamfer001/Fillet006 由 drift L3′ 转 native；Fillet005 转 `chained-dressup` | — |
| `qq/iPhone se5.FCStd` | 1 | 1 | Chamfer001 由 `chamfer type 2` 转 native `chamfer-distance-angle-45-equal`；Body 仍被 Chamfer002 / Chamfer 冻结 | — |

`Body020` 的诚实 L3′：truth 18 面 vs cand 16 面，cand 的 sphere 38543.8 / revolution 147992.65 对 truth 39442.27 / 146939.14，布尔切面不同；结构化见证判 FAIL 后按静态规则冻结，未放宽判据。

## 4. W4 完成标准：剩余冻结清单与归属阶段

W3-4 基线中「dressup 选边已参数化但产品 `imports === prevImport && prevImport > 0`」的产品，按剩余 L3′ 对象、根 gate 原因与下一步归属拆解：

| 产品（W3-4 imports） | W4 剩余 L3′ / 根原因 | 归属阶段 |
|---|---|---|
| `library2/015`、`library2/016`（15→1） | `Body020`（`cross-kernel-witness:faces-unpaired`，truth 18 vs cand 16 面） | 阶段 5 根链认证 / 阶段 3 布尔切面等价能力 |
| `qq/iPhone se5`、`qq/iPhone se5 (1)`（1） | `Chamfer002`（`chamfer-on-subtractive-base:Pocket006`）、`Chamfer`（`chained-dressup`）；内部基座 C2 全序列见证失败（`Pocket002 edge22 point[0][0] -4 != 4`、`Pad001 edge1 circle invariant drift` 等） | 阶段 6：以集合/几何边身份替换「全序列序号相等」的 C2 证明 |
| `qq/三星g9`（1） | `Fillet005`（`chained-dressup`，基座 `Chamfer001` 序见证 `edge44 point[0][0] -18.375 != -6.375`） | 同上 |
| `qq/三星galxy t9` 系列、`qq/播放器` 系列、`qq/FIML STD`、`qq/fiml lader`、`qq/曲面头盔建模实例` | `chained-dressup`、`unstable-chain`、`chamfer-on-subtractive-base`、`fillet-transformed-base:PartDesign::Mirrored` | 同上；`unstable-chain`（PolarPattern/LinearPattern/Mirrored/Loft/Thickness 前缀）另需阶段 3 链重放能力 |

**关键发现**：这些 policy gate 的 `release` 条件是 `releasePolicyGatesWithC2 && paramProven`，而 `paramProven` 要求 `buildOrdinalSequenceWitnessFromHandles` 全序列签名（边/面/顶点顺序 + 采样点）逐位相等。实际几何等价的对称/多 seam 实体常出现边序轮换或圆 seam 相位漂移（如 `edge22 point[0][0] -4 != 4`、`edge1 circle invariant drift`），使 C2 无法签发。开放式放行会违反「禁止运行期尝试」铁律；正确方向是**转换期集合式边身份见证**（按几何不变量一一配对，而非序列下标相等），作为独立工作包推进。

## 5. 验收

- `npm run test:unit`：77 文件 **952 测试**全绿（新增 6 用例：`structural` 白名单、平面↔等价 bspline 跨类型配对、周期 B-spline 边界合并的拓扑保真拒收、圆锥接缝母线旋转见证、ChamferType=2 重放、非刚性 `applyMatrix` computed 快照）。
- `npx tsc --noEmit`、`npx eslint src`、`npm run build` 通过。
- `scripts/roundtrip-pass.txt` 按序插入 `../library2/015.FCStd`、`../library2/016.FCStd`（124→126），并更新收录口径注释（CI `parity` job 跑的就是本清单的全量 roundtrip 门禁）。
- roundtrip：015/016 **PASS（15/15 根）**；回归 014/017/056 **3/3 PASS**。
- **CI 关键回归 v2 parity**（`scripts/fcstd-parity-v2-gate.txt` 9 件）：**9/9 MATCH**（含 060；一度因周期边合并退化，已由 §2.1 拓扑保真判据修复，并复跑确认）。
- 本地额外 v2 parity（014–017，015/016 不在 CI 关键回归名单中）：014 MATCH；015 MISMATCH `worst=0.005604`（Body028 的 `optimalBoundingBox` 控制凸包差；同根 `measurementAnomaly.vertexBBox` worst=3.1e-9、体积/面积差 3.1e-9/2.15e-9，证明几何恒等）；016 NEAR `worst=7.83e-5`、017 NEAR `worst=1.60e-5`（FreeCAD GProp 对 B-spline 体积/面积积分的 1e-5–7.8e-5 数值噪声，bbox/中心逐轴 ≤1e-9；`parity-judge-fc.py` v2 明确不因 `geomIdentityCandidate` 升级）。按「不伪造见证」原则不修改 v2 判据去强行升 MATCH，如实披露。
- 清理：`out/w4-*` 诊断产物均为 gitignore 文件，不入库。
