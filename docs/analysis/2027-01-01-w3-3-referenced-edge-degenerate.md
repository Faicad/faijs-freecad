# W3-3：referenced edge degenerate — 闭合圆 seam 无关身份、周期面 seam 域容忍与 seam 容忍序号见证

- 日期：2027-01-01
- 依据：`docs/plans/2026-12-30-import-brep-status-and-elimination-plan.md` §7.6 W3（按 W2 Top 原因逐项提升证明与能力）
- 代码基线：`main` HEAD `fb50f63c`（W3-2 已完成并双远端推送）；`@faicad/faijs-all` **0.58.0**（`node_modules/@faicad/faijs` 为已安装 0.58.0）

## 1. 起点：W2 Top-3 原因 `referenced edge degenerate`

W2 全量原因统计（`out/dressup-reasons-057.jsonl`，202 件含 dressup 产品；`out/w2-reason-stats.json`）：

- `fillet-edge-lineage-unresolvable: referenced edge degenerate`（上游 Fillet/Chamfer 引用边退化传导）：**61 对象**
- 直接 `frozen edge N degenerate (vertex count 1)`：**7 对象**
- 合计 **68 对象 / 21 产品**（`out/w3-3-degen-objs.json`、`out/w3-3-upstreams.txt`）。

静态分解（`out/w3-3-inspect.json`）：59 个上游为 Fillet，其中自身引用边含闭合圆边 38 个、全开放边 21 个；上游 Fillet/Chamfer 的 Base 冻结 `.brp` 中被引用边指纹 `fp.length < 2`（闭合圆只有一个 seam 顶点）被 `replayFilletLikeOp` 直接判 `degenerate (vertex count < 2)`；即使能取到，`matchEdgeOrdinals` 的 F-2 守卫也一律拒绝闭合边引用。

根因链有三层：

1. **闭合圆引用被一刀切拒绝**：旧 F-2 注释来自 0.57 以前（运行期 `edgeRef` 无 role lineage / 序号漂移）。0.58.0 运行期 `fillet`/`chamfer` 经 `resolveEntityInput` 的 `seamOrDegenerateOrdinals` 过滤判据是**面邻接数 `< 2`**（周期面 seam 边只挂一个面，闭合圆边若被两面共享则合法）。转换期 `edgeFaceCountsByScan` 可按面枚举边 + `hashCode` 去重统计 `faceCount`，`faceCount === 2` 的闭合圆边在运行期不会被 `rejectSeamOrDegenerate` 剔除；`faceCount === 1` 仍必须静态拒绝。
2. **重放链上无法匹配闭合圆引用**：`replayChain` 用 `sameFp` 匹配边指纹，闭合圆只有一个 seam 顶点，且顶点位置随参数起点（seam 相位）变化；需用与 seam 无关的圆几何身份（圆心/轴/半径/整周长）匹配，并且 0 命中或多命中都 fail-closed。
3. **周期面 seam 边导致重放域指纹漂移**：`replayDomainMatches` 要求冻结域与重放域边指纹多重集完全一致；但 OCCT 布尔重建的圆柱/圆锥等周期面 seam 边位置随构造参数起点改变（如 `qq/香氛喷雾` Pocket002 冻结 seam 线 x=+12.5、重放 x=-12.5；圆锥 seam 母线还会绕轴旋转），12 条边中其余 11 条几何完全一致却整体判 `replay domain drift`。seam 边在闭合壳体里是**单面边**（`faceCount === 1`），普通共享边为两面边；只有未命中精确指纹的边全部是双侧 seam 边时，才能按 seam 自身类型/长度补配（直线还要求方向平行），非接缝边仍必须逐条精确指纹对应。
4. **释放上游后下游 native 直接导入基座回退**：`qq/香氛喷雾` 的 Fillet/Chamfer 由 L3 变 native 后，下游原本靠 `direct-import-ordinal` 维持 native 的 `Fillet001/004`、`Chamfer001/003` 需要重新走 `parametric-ordinal-witness`。但整 shapes 的 C2 序号见证逐边比对采样点，把周期面 seam 线位置差异（`ordinal-probe Fillet ok=false reason=edge1 point[0][0] 12.5 != -12.5`）误判为枚举漂移，导致下游回退 `chained-dressup`。

## 2. 改动

### 2.1 闭合圆 seam 无关身份与引用匹配（`src/edge-remap.ts`）

- 新增导出 `ClosedCircleKey` / `closedCircleKey` / `sameClosedCircleKey`：提取闭合圆边的圆心、规范化轴向、半径、整周长；优先读 `curveData` 精确参数，内核返回 null 字段时用整周 1/3 间隔三点定圆回退；校验起终点重合、弧长 == 2πr，非圆曲线/开放弧/退化采样返回 `undefined`。
- `ReplayOp` 的 `fillet`/`chamfer` 新增可选 `edgeKeys`：`replayFilletLikeOp` 对 `fp.length < 2` 的引用边记录闭合圆 key；**非圆闭合边（如闭合 BSpline/Groove）仍返回 `a referenced edge is degenerate (vertex count < 2)`**（保持诚实 fail-closed）。
- `replayChain` 对闭合圆引用改用 `sameClosedCircleKey` 在链边中唯一匹配（0 或多命中失败）；开放边沿用原指纹匹配。
- `replayDomainMatches` 新增周期面 seam 容忍：通过逐面枚举边 + 边哈希统计 `faceCount`，要求两侧完整分类为 1（seam）/2（共享）且非全单面边；精确指纹未命中的边必须双侧都是 seam 边，且只按曲线类型/长度（直线再要求平行）一一补配；任何非 seam 边未匹配或 seam 形状不可分类都保持原 `replay domain drift` 失败。
- `computeEdgeOrdinalRemap`：domain 通过后先走既有 `matchEdgeOrdinals`；当 `wanted` 含 `fp.length < 2` 且 legacy 失败时，新增 `matchClosedCircleOrdinals`：
  - 开放引用边仍按原指纹唯一匹配（含一对一占用去重）；
  - 闭合引用边必须是可重建闭合圆，且**冻结域与重放域两侧 `faceCount` 都恰好为 2**（等价静态核对运行期 `rejectSeamOrDegenerate`），再按圆几何 key 唯一匹配；否则失败回 legacy `frozen edge N degenerate`。

### 2.2 seam 容忍的 C2 序号见证（`src/subshape-witness.ts`）

- 闭合曲线采样改为 3 个唯一等分点（避开首=尾只给两唯一点）；圆边比对用三点重建圆不变量（圆心/轴/半径）与参数起点无关。
- 新增 `extractOrdinalSeamInfo`：仅在能可靠枚举「面→边」并建立边身份映射（`hashCode` 或 `isSame`）时识别单面 seam 边与 seam 端点顶点；分类不可用/边未归属任何面/全单面开放壳返回 `undefined`，退回严格全序列比对（fail-closed）。
- `compareWithSeamInfo`：仅当**双方**同序号都是单面 seam 边时忽略采样点位置（仍严格比对曲线类型与测度）；双方同序号都是 seam 顶点时忽略顶点位置；其余面、边、顶点签名保持原严格逐项容差比较，seam 边长度变化、拓扑分类变化、顺序漂移仍失败。
- 该改动是 W3-3 的必要配套：不引入任何运行期尝试，不放宽 `GATE_TOLERANCE`，只是把周期面 seam 参数化造成的伪几何差异从「序号见证」判据中排除。

### 2.3 单测

- `src/edge-remap.test.ts` 新增 6 用例：`closedCircleKey` seam 相位无关/半径敏感/非圆开放弧拒绝；非接缝闭合圆（faceCount=2）按圆几何唯一映射；接缝闭合圆（faceCount=1）静态拒绝；周期面 seam 线位置漂移域容忍并继续映射开放边；非 seam 边真实缺失不掩盖；seam 线方向不平行（圆锥母线绕轴旋转）当前仍 fail-closed。
- `src/s1b-parametric-ordinal-witness.test.ts` 新增 3 用例：seam 边平移且 seam 顶点位置随动 → 见证通过；seam 边长度变化 → 失败；候选把 seam 边并到两面（拓扑分类变化）→ 不享受容忍、严格失败。
- 调试用 `FAIJS_DEBUG_CHAIN` / `FAIJS_DEBUG_DOMAIN` 埋点已在提交前全部移除；未引入运行期试探。

## 3. 真实产品复测（最终代码，`@faicad/faijs-all` 0.58.0）

### 3.1 21 产品最终原因普查（`out/w3-3-census-final.jsonl`）

21/21 `ok:true`；相对 W2 基线（`out/dressup-reasons-057.jsonl`）：

- 21 产品 imports 合计 **78 → 75（−3）**，**0 产品 imports 上升**；待释放 dressup 对象中 released **50 → 57（净 +7）**。
- **新增释放/恢复 native 的 9 个对象**：
  - `library/098.FCStd`：`Fillet001` 由 `frozen edge 14 degenerate (vertex count 1)` → native（imports **2 → 1**）。
  - `qq/香氛喷雾.FCStd`：`Fillet`（drift 12 vs 12 → native）、`Fillet002`（上游 Fillet degenerate → native）、`Fillet003`（drift 12 vs 12 → native）、`Fillet005`（上游 Fillet003 degenerate → native）、`Chamfer`（drift 15 vs 15 → native）、`Chamfer002`（drift 15 vs 15 → native）；imports **7 → 5**、`fillet` 0→6；`Fillet001/004` 在 seam 容忍见证下保持 native（不再回退 `chained-dressup`）。
  - `qq/录音笔.FCStd`：`Fillet001` 由 `replay domain drift: frozen 31 edges vs 31` → native（imports 1→1）。
  - `qq/三星g9.FCStd`：`Chamfer` 由 `chamfer-on-subtractive-base:Pocket001` → native（imports 1→1）；下游 `Fillet004/Chamfer001/Fillet006` 由上游 Chamfer degenerate 重分类到后续 drift/chain replay 原因，仍诚实 L3′。
- **回退（如实登记）**：`qq/香氛喷雾` 的 `Chamfer001/003` 由基线 native 变 L3′（`chamfer-edge-lineage-unresolvable: replay domain drift: frozen 17 edges vs replay 17`）。原因是上游 `Chamfer/Chamfer002` 由 direct import 变 native 后，二者的旧 `direct-import-ordinal` 路径失效，需要重放域证明；其冻结/重放 17 边中圆锥 seam 母线方向不平行，当前 seam 补配按方向平行 fail-closed（实验性放宽会让运行期 `nth(10)` 越界，已回退，不保留假性释放）。该产品净收益仍为 imports 7→5、净新增 native 4 个。
- **目标 68 个 degenerate 对象去向**：3 个 released native；其余多为解除上游 degenerate 阻塞后暴露下一层原因——26 个 `chain replay failed: fillet replay: a referenced edge matched 0 chain edges`、26 个仍 `Fillet028/032/034/037/039/042/044/048/050: referenced edge degenerate`（上游引用 Groove 闭合 BSpline 等非圆闭合边，`closedCircleKey` 不支持）、3 个 chain replay fuse 失败、3 个直接 `frozen edge N degenerate (vertex count 1)`、2 个 domain drift、2 个 chamfer type 2（distanceAngle/per-edge refs 不可重放）、2 个 face-expand，其余为不稳定链/其它既有原因。按 21 产品全部对象统计，含 `degenerate` 的 reason 对象数 **73 → 30**。

### 3.2 说明：为何没有把非圆闭合边与圆锥 seam 一起放开

- 非圆闭合 BSpline（Groove 等）没有欧氏圆心/半径不变量，无法用 seam 无关参数唯一重建；强行按顶点数 1 放行会落入旧 F-2 的「运行期拒绝/序号漂移」风险，保持诚实 L3′ 并作为后续 W3 子项单独处理。
- 圆锥 seam 母线方向随绕轴旋转而变化，当前域补配只允许平行方向；实验性去掉方向约束虽能让 `香氛喷雾 Chamfer001/003` 通过域并释放，但实测触发运行期 `nth(10): index out of range for selection of size 5` 并连带冻结上游，故已回退并保留 fail-closed。后续若继续，应按父周期面归属/轴向联合匹配，而不是放宽到仅长度。

## 4. 验收

- roundtrip（occt-wasm `.faijs` → FCStd）：改动样本 `098.FCStd`、`../qq/三星g9.FCStd`、`../qq/录音笔.FCStd`、`../qq/香氛喷雾.FCStd` **4/4 PASS**（`out/tmp-roundtrip-w3-3.json`：total=4, pass=4, fail=0, skip=0）。
- FreeCAD v2 parity：同 4 件 **4/4 MATCH**（`out/tmp-parity-w3-3/`；`gateSummaryChecked=4, archiveContractChecked=4`，`noTruth=0, noRun=0, noCandidateRoots=0`）。
- `scripts/roundtrip-pass.txt` 按序追加 3 个新 MATCH 样本：`../qq/三星g9.FCStd`、`../qq/录音笔.FCStd`、`../qq/香氛喷雾.FCStd`（120 → 123 条；`098.FCStd` 原已在清单）。
- 单测：`npm run test:unit` **77 文件 940 测试全绿**（W3-2 基线 931 + 本项新增 9）；`npm run typecheck` / `npm run lint` / `npm run build` 通过。

## 5. 后续

- 剩余 degenerate 主因已转为两类后继阻塞：① 上游 Fillet 引用**非圆闭合边**（Groove/BSpline，`Fillet028/032/034/037/039/042/044/048/050` 共 26 对象）；② 闭合圆引用解除后链重放先卡在 `a referenced edge matched 0 chain edges`（26 对象，典型为 iPhone se5 链 141 vs 77 极小 Pocket 切除导致几何漂移）与 `chain replay fuse failed`（3 对象）。
- `qq/香氛喷雾` 的圆锥 seam 域匹配（Chamfer001/003 恢复）可在后续以父周期面归属/轴向联合匹配单独立项，并必须补 roundtrip/parity 实测，不得仅放宽方向判据。
- 下一项按 W2 Top 列表继续逐项独立提交（按计划转入 W4 或下一个 W3 原因）。
