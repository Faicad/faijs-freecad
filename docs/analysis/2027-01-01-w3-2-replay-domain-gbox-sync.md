# W3-2：replay domain drift — 重放与运行期双向棱柱口径同步（G-BOX）+ Pocket 方向/表达式路径对齐

- 日期：2027-01-01
- 依据：`docs/plans/2026-12-30-import-brep-status-and-elimination-plan.md` §7.6 W3（按 W2 Top 原因逐项提升证明与能力）
- 代码基线：`main` HEAD `21ec9a43`（W3-1 已完成并双远端推送）；`@faicad/faijs-all` **0.58.0**（`node_modules/@faicad/faijs` 解析到已安装 0.58.0）

## 1. 起点：W2 Top-2 原因

W2 全量原因统计（`out/dressup-reasons-057.jsonl`，202 件含 dressup 产品）中，待释放 dressup 对象的 Top-2 原因是：

- `fillet-edge-lineage-unresolvable: replay domain drift`：88 对象
- `chamfer-edge-lineage-unresolvable: replay domain drift`：10 对象
- 合计 **98 对象 / 43 产品**（`out/w2-reason-stats.json`）。

对 43 个 drift 产品做全量边指纹轨迹普查（`out/remap-traces/`、`out/drift-trace-class.json`、`out/drift-annotated.json`）：

- 102 条失败 trace 行中：重放边数不等（B4 count-diff）85 条、等量但几何指纹不符（B5 equal-count-geom-diff）15 条、冻结边域是重放真子集 2 条。
- 被引用边 98 个对象中，59 个引用的是闭合边（顶点数 1：34 个 `BSplineCurve:v1`、25 个 `Circle:v1`），即使修好域也会被 F-2 闭合边守卫判 `degenerate`；仅 32 对象引用边全为开放边。
- 本轮先处理**域本身由重放构造与运行期发射分叉**造成的那一类：运行期对 `SideType=Symmetric / Two sides`（以及旧 `Midplane`）且两端点**静态异号、无表达式绑定**的 Pad/Pocket 发射**单条双向棱柱**（`cad.extrude({length, backwardLength})` → faijs `extrudeRangeKernel`：先沿 `-normal*backward` 平移输入面，再沿 `normal*(forward+backward)` 单次拉伸，无草图面相触缝）；而 `edge-remap` 旧重放仍把两端拆成两条棱柱再 `fuse`，在草图面留下整圈相触缝，重放域比冻结域多出整圈边（例：`library/081` 85 vs 51、`library/087` 69 vs 54、`qq/山峰吊坠` 25 vs 15）。

## 2. 改动

### 2.1 运行期与重放共享同一套双向棱柱口径（`bidirectionalReach`）

- `src/feature-translate.ts`：
  - 新增导出 `bidirectionalReach(pair)`：仅当两端点都是**无 `expr` 的数值**且静态异号时返回 `{forward > 0, backward > 0}`，哨兵量级（`|v| >= SENTINEL_MAGNITUDE`）钳到 `BIDIRECTIONAL_SENTINEL_CLAMP`；同号/含零/带表达式绑定返回 `undefined`。
  - `bidirectionalPairExtrude` 改为调用 `bidirectionalReach`，行为与改动前逐位一致（`feature-translate.test.ts` 既有 G-BOX 用例全绿）。
- `src/edge-remap.ts`：
  - 新增 `replayBidirectionalExtrude`：与 faijs `extrudeRangeKernel` 逐字镜像（`kernel.translate(face, -n*backward)` + 单次 `kernel.extrude(moved, n*(forward+backward))`，随后释放中间 shape）。
  - Pad/Pocket 的 `ThroughAll` 非单侧分支与通用 `SideType !== 'one'` 分支在运行期会走 `bidirectionalPairExtrude` 时改走该单棱柱重放。

### 2.2 重放必须镜像运行期的表达式绑定路径（关键回归修复）

首轮把重放无条件改成单棱柱后，实机复测暴露 `library2/029.FCStd`（imports 1→5，`Fillet` 运行期 `E_FILLET_RADIUS_TOO_LARGE`）与 `library/082.FCStd`（`l3 3→2` 的假性改善）两处分叉：

- 029 的 Pad `Length = (p_LiPoHeight)/2`、082 的 Pad `Length = (p_Ldim)/2` 都带**参数表达式绑定**；运行期 `bidirectionalPairExtrude` 对带 `expr` 的 `SymScalar` 返回 `undefined` → 实际发射的是**双棱柱 `extrude` ×2 + `union`**（运行期域有相触缝 / 40 边），而首轮重放拿已求值数值碰巧走了单棱柱（24 边），与运行期拓扑枚举序分叉，`edgeRemap` 映射到错误序号。
- 修复：`src/feature-translate.ts` 导出 `propScalar`；`src/edge-remap.ts` 路径选择改用 `sideReachPairSym(propScalar(Length), propScalar(Length2), side, d)` 的**符号对**判定 `sameSideSpan` / `bidirectionalReach`（带 `expr` 的两者都返回 `undefined`，回落旧双棱柱 `extrude+fuse`），数值 pair 仅用于旧双棱柱分支的数值发射。这样重放与运行期的「单棱柱 vs 双棱柱」判定输入完全相同。
- 修复后 029 回到基线 imports 1（`Fillet` L3-prime drift fallback，不再门失败），082 回到基线 `l3 3`（`Chamfer` 诚实 L3-prime drift fallback）；确认首轮 082 的 `Chamfer native` 是建立在错误重放域上的假阳性，不保留。

### 2.3 Pocket 方向符号共享（`pocketCutDirSignOf`）

- `src/feature-translate.ts`：把 Pocket 分支里内联的 `cutDirSign` 计算抽为导出 `pocketCutDirSignOf(obj, sketch, sketchPlacement?)`：默认沿 `-normal`、`Reversed` 翻转；当文件存有与草图法向平行的 `Direction` 时以 `Direction` 为准（`dot > 0 ? +1 : -1` 再乘 `Reversed`）。
- `src/edge-remap.ts`：Pad/Pocket 非单侧分支的 `d` 对 Pocket 改用同一 helper（旧重放固定 `reversed ? 1 : -1`，忽略 `Direction`；单棱柱口径下 `forward/backward` 会对调，重放域与运行期域错位）。

### 2.4 单测

- `src/edge-remap.test.ts`：
  - Midplane 回放用例更新为 `translate:0,0,-2.5` + `extrude:0,0,5`（钉死 `extrudeRangeKernel` 单棱柱镜像，替换旧双棱柱+fuse 期望）。
  - 新增 `Symmetric Pad Length 带表达式绑定 → 回放保持 extrude ×2 + fuse` 用例（直接钉死 029/082 修复）。
- `src/feature-translate.test.ts`：新增 2 用例——`bidirectionalReach` 数值异号/带 expr 回落/哨兵钳制；`pocketCutDirSignOf` 的 `Direction=±normal` 与 `Reversed` 组合。
- 临时 `FAIJS_REMAP_TRACE*` / `FAIJS_GATE_DUMP` 埋点已在提交前全部移除，未引入运行期试探、未放宽 `GATE_TOLERANCE` 与策略门。

## 3. 真实产品复测（最终代码，`@faicad/faijs-all` 0.58.0）

### 3.1 drift 43 产品原因普查（`out/w3-2-reasons-final/`，`out/w3-2-reason-stats.json`）

43/43 全部 `ok:true`；**drift 待释放对象 98 → 94，涉及产品 43 → 42**；相对 W2 0.57.1 基线，imports 下降 3 件（`library/078`、`library/079` 属 W3-1 既有收益，`qq/山峰吊坠` 为本项收益）、**imports 上升 0 件**。

- **新增释放 3 个 dressup 对象 / 1 个产品 import 归零**：
  - `qq/山峰吊坠.FCStd`：`Fillet` drift → native released（`Fillet001` 原已 released），产品 imports **1 → 0**（`fillet` 1→2，`l3` 0）。
  - `library2/063.FCStd`：`Fillet001` / `Fillet002` drift → native released（drift 4→3 相对 057；相对 W3-1 基线是 5→3）；产品 imports 5→5、`l3` 9→7。
- **域对齐但仍因其它几何差异未释放（reason 重分类，均诚实保持 L3′）**：
  - `library/081.FCStd`：`Chamfer001` 重放边 85 → 51（=frozen 51），仍因周期面 seam 相位等指纹不匹配 drift；
  - `library/087.FCStd`：重放边 69 → 52（frozen 54），仍有 ellipse 段差异 drift；
  - `library2/015/016.FCStd`：`Fillet046/052` 由 `replay domain drift: frozen 6 vs replay 6` → `frozen edge 4 matched 2 replay edges`（drift 15→13）；`Fillet047/053` 由 `matched 0` → `matched 2`；
  - `library2/017.FCStd`：`Fillet052` drift → `matched 2`（drift 9→8）；
  - `library2/064.FCStd`：`Fillet` 域 179→114（仍 drift），`Fillet002` 由 chain replay `matched 0` 重分类为 drift（drift 1→2，pending 总数不变）；
  - `qq/qiuwang.FCStd`：`Fillet` 域 97→51、`Fillet002` 107→101（仍 drift），`Chamfer` 由 chain replay `matched 0` 重分类为 drift（drift 2→3，pending 总数不变）。
- **W3-1 交互说明**：`library2/007.FCStd` 的 `Fillet001/Fillet003` 原为 `unstable-chain`，W3-1 收窄后进入实际重放评估（`Fillet001` 记 drift、`Fillet003` 记 degenerate）；`library2/063` 的 `Fillet` 同理由 `unstable-chain` 改记 drift。这些是 W3-1 口径变化的既有重分类，非 W3-2 回归。

### 3.2 指标池与同代码基线对比

- `out/w3-2-pool-fixed/`（drift 清单 42 件，排除超慢单跑件 `qq/飞羽2-4.FCStd`；其由 3.1 原因普查覆盖 `ok:true`、imports 1→1）：
  - 与 0.57.1 基线对比唯一 import 变化为 `qq/山峰吊坠` 1→0；`library/078`、`library/079` 6→5 为 W3-1 已确认收益；
  - `library2/029` 恢复 imports 1（首轮实验回归 1→5 已消除）；`library/082` 恢复基线 `l3 3`（不用假性改善）。
- `out/w3-1-pool-check/`（W3-1 的 52 件基线全量复测）：52/52 `ok:true`、0 失败，**imports 0 上升**；仅 `library2/063` `l3 9→7`（释放上述 2 个 Fillet），其余指标与 `out/w3-pool-final/` 一致。

## 4. 验收

- roundtrip（occt-wasm `.faijs` → FCStd）：`082.FCStd`、`../qq/山峰吊坠.FCStd` **2/2 PASS**（`out/tmp-roundtrip-w3-2.json`：total=2, pass=2, fail=0, skip=0）；两件原本已在 `scripts/roundtrip-pass.txt`（清单维持 120 条，无新增条目）。
- FreeCAD v2 parity：同 2 件 **2/2 MATCH**（`out/tmp-parity-w3-2/`；`gateSummaryChecked=2, archiveContractChecked=2`）。
- 单测：`npm run test:unit` **77 文件 931 测试全绿**（W3-1 基线 928 + 本项新增 3）；`npm run typecheck` / `npm run lint` / `npm run build` 通过。

## 5. 后续

- `replay domain drift` 仍有 94 对象：其中 59 个引用闭合边（F-2 闭合边守卫 + 周期面 seam 相位差），其余为 ellipse/spline 轮廓近似、周期面 seam 相位与指纹贪心歧义；后续若继续该原因，按「曲线类型/圆心轴/弧长联合的 seam-invariant 身份」与 `buildContourFace` 的 ellipse/spline 真实曲线构造单独立项，不宜再以放宽守卫换取计数。
- 下一项按 W2 Top 列表转入 `referenced edge degenerate`（61 对象）或先推进 W4 拆解（按计划逐项独立提交）。
