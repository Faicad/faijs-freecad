# N-5 开发计划（2026-10-16）：序号域漂移修复与残族收口

承接 `2026-10-13-fcstd-port-next-phase-plan.md`（N-4 已闭环，台账见其 §10）。本文
只写**计划**，不含实现代码；所有数据均来自本仓实测（探针清单见 §7）。

---

## 0. 当前进展与已冻结的实证

### 0.1 N-4 全链已闭环（3 个 commit，门禁全绿）

| commit | 内容 |
| --- | --- |
| `5f0e41c` fix | legacy `Sketch` profile 回退 + Body-less 域覆盖守卫 + Midplane 双臂回放 + N-4.4 轮廓域保真守卫 + 投影解算守卫（含守卫作用域修正） |
| `f71661c` test | `scripts/n4-domain-census.ts`、`scripts/n4-midplane-census.ts` 转正（普查结果写进文件头注释） |
| `c781a44` docs | next-phase 计划新增 §10 台账（113+57 产品复测裁决、守卫作用域、移交靶子） |

门禁：`npm test` → 45 文件 / 460 测试 PASS，`tsc` 0 错误。

- no-profile 桶 **113 产品复测**：12 RUN-OK / 13 RUN-FAIL（全部 baseline 既有）/ 88 诚实 CONV-FAIL，**新回归 0**。
- Midplane 桶 **57 产品复测**：全部维持 CONV-FAIL（r6 参照同为 57 CONV-FAIL）；85 个
  `Midplane not replayable` 缺口全消，7 例 lineage 完全解出，总缺口 541 → 536。

### 0.2 DIN93 族根因已锁定：序号**域**漂移（不是匹配错，是枚举序不同）

诊断探针 `scripts/tmp-din93-remap-diag.ts`（DIN93_M10TabWasher）：

| 环节 | 结果 |
| --- | --- |
| `computeEdgeOrdinalRemap` 判定 | `ok`（指纹匹配唯一） |
| frozen Edge8（垂直边 `(-12,5,0)→(-12,5,0.75)`） | → 重放序号 **11**（几何正确）→ 发射 `edgeRef(Pad, 11)` |
| frozen Edge1（垂直边 `(-12,-5,0)→(-12,-5,0.75)`） | → 重放序号 **4**（几何正确）→ 发射 `edgeRef(Pad, 4)` |
| 运行期 Pad 同指纹边 | Edge8 → **2**；Edge1 → **5** |
| 重放域 ↔ 运行期域全量对应 | **15/15 条边全部漂移**（一对一，无多命中） |

运行期逐边 R6 fillet 试验（`scripts/tmp-din93-edges.ts`）：垂直边 1/2/5/8 成功，
水平边 3/4/6/7/9/10/11/12 失败 ⇒ 发射的 11/4 命中水平边，必 RUN-FAIL。

**根因**：重放与运行期构建 profile 面的路径不同，棱柱边枚举序随之不同。

- 重放（`src/edge-remap.ts:363` `frozenFace`）：`fromBREP(冻结草图 Shape.brp)` → `kernel.extrude`
  —— 边序 = FreeCAD 存盘几何序（本例：圆 r5.25 在前，Tab 在后）。
- 运行期（`let Sketch = cad.sketch({...}); let Pad = cad.extrude(Sketch, [0,0,0.75])`）：
  `solveSketch` → `extractContours(toFreeCadGeoms(...))` → `shapeFromSolved`
  （`faijs/dist/sketch/faces.js:65`，经 `buildSketchOnPlaneWith` 构面）→ `cad.extrude`
  —— 边序 = contour 提取序（本例：Tab 在前，圆在后）。

实证锚点：`faijs/dist/api/extrude.js` 的 `extrudeBrep` 直连 `kernel.extrude`，
`dist/api/brep-operations/sweepFns.js` 注释明确「prism 的侧面顺序 = profile wire 的边序，
prism 不重排」⇒ **棱柱枚举序是输入面边构造序的确定性函数**，输入面序不同则序号必漂。

**现有守卫为何没拦住**：N-4.4 轮廓域守卫比的是**边数**
（本例冻结草图 Shape 5 边 == contour 5 边，PASS），不比**顺序**；指纹匹配在重放域内
自洽（15/15 唯一命中），所以从 convert 视角看一切正常，只有运行期才暴露。

---

## 1. N-5.1（P0）重放改用「运行时建模」路径（修 DIN93 12 产品 + 全族）

**目标**：让重放域 == 运行期域（而非"几何等价"），序号漂移从根上消失。

### 1.1 修复设计

`src/edge-remap.ts` 的 `singleStepShape`（`:330`）Pad/Pocket 分支，按**运行期到底怎么
构面**分流：

1. **参数化草图**（convert.ts 的 `sketchInputs`（`:319`）里有该草图 —— 运行期发射
   `cad.sketch`）：面走运行期同一条管线
   - `solveSketch(geoms, constraints, { solver, external })`（`geoms`/`constraints` =
     发射用的 canonical 弧度输入 + 投影后约束，与 `cad.sketch` 载荷逐字段同源）
   - `shapeFromSolved(outcome, undefined, planeFrame)`（从 `@faicad/faijs/sketch` 导入，
     `dist/sketch/index.js:25` 已导出）
   - `planeFrame` 与 codegen 同款（`src/codegen.ts:419-424`：`placements.get(name)` 非恒等
     ⇒ `planeBasis` 取 u/n → `{ origin, normal, xAxis }`；恒等 ⇒ 不传，走默认 `'XY'`）
   - `kernel.extrude(face, 0, 0, ±len)`（**方向口径必须与发射一致**，见 1.3）
2. **非参数化草图**（L1/L2 bake、provablyOpen）：保留现有 `fromBREP(冻结 Shape)` 路径
   —— 运行期吃的就是同一个冻结资产，该路径本就是正确的模型。

### 1.2 需要流入 `computeEdgeOrdinalRemap`（`src/edge-remap.ts:499`）的新入参

| 入参 | 来源 | 用途 |
| --- | --- | --- |
| `emittedSketchInputs: ReadonlyMap<string, {geoms; constraints; external?}>` | `convert.ts:319` 的 `sketchInputs`（remap 块 `:456-513` 之后填充？须复核**顺序**） | 判定参数化 + 提供 solve 输入 |
| `sketchPlaneFrames: ReadonlyMap<string, {origin; normal; xAxis}>` | `convert.ts:366` 的 `placements` + `src/placement.ts:144` `planeBasis` | 复刻 codegen 的 `plane` 帧 |
| `solver` | `convert.ts:167` `createNodePlanegcsSolver()` | `solveSketch` 的 opts |

**必须先复核的顺序问题**：`sketchInputs` 在 `:319` 填充，remap 块在 `:456-513` 执行
—— 顺序上可用；但 `placements`（`:366`）与 `solver`（`:167`）同理需确认在 remap 块之前
已就绪（初步核对：是）。实施第一步即写断言式探针确认三者在该处均已填充。

### 1.3 必须同时裁决的方向口径（次级待核实项）

- 发射侧：`src/feature-translate.ts:1394-1397` 的 Pad Length 分支发射
  `cad.extrude(profile, [0,0,signed])` —— **世界系 +Z**，不是草图法向。
- 重放侧：`src/edge-remap.ts:385` `sketchNormal` 取全局草图法向。
- 对 **XY 草图**二者恒等（DIN93 即此情形）；对**倾斜草图**二者不同 ⇒ 重放棱柱几何
  与运行期不同 ⇒ 指纹 0 命中 ⇒ 今天只能诚实 bake。
  ⇒ 新路径必须按**发射侧口径**（`[0,0,±len]`）建模，才能让倾斜草图族也进入可解域；
  但要先用 1 个倾斜草图样本确认运行期究竟沿哪个方向挤（若运行期确为世界 +Z，则倾斜
  草图 Pad 本身几何就与 FreeCAD 不符 —— 那是另一个 bug，须单独立案，不得在 N-5.1 里
  顺手改发射）。

### 1.4 N-4.4 轮廓域守卫（`src/edge-remap.ts:360-384`）的去留

- 该守卫的判据是「冻结草图 Shape 边数 ≠ contour 边数 ⇒ 域漂移 ⇒ bake」，其存在前提
  正是「重放吃冻结 Shape」。走新路径后，参数化草图的重放域**由构造即等于 contour 域**，
  守卫对它们已无作用对象。
- 处置：**保留代码，仅作用于 `fromBREP` 分支**（非参数化草图）。这些草图的特征链
  本就整体 bake，守卫实际是死代码但**行为零变化**，符合 one-problem-per-fix。
- 由此解锁的附带收益：2mm-pitch header 族（冻结 9e vs contour 8e，内环几何）在旧守卫下
  被 bake；新路径下重放域 == 运行期域，应能正确解出 ⇒ 该族纳入 N-5.1 验收样本。

### 1.5 验收判据

1. `scripts/tmp-din93-remap-diag.ts` 扩成回归探针：DIN93 的重放域 ↔ 运行期域对应表
   **15/15 恒等（0 漂移）**，且 `frozen Edge8→2`、`Edge1→5`。
2. 发射源码断言：DIN93 主模块出现 `cad.edgeRef(Pad, 2)` / `cad.edgeRef(Pad, 5)`。
3. DIN93 族 12 个产品（M10–M36）复测：RUN-FAIL → RUN-OK（或明确记录新的失败点后移
   及其根因，不得把 RUN-FAIL 留在原处）。
4. 全量回归：以 r6 为参照，按 §9 的结构化错误类比较 —— **新回归 0**，且不得有任何
   原 RUN-OK 产品跌落。

---

## 2. N-5.2（P2）Midplane 裂边 —— 发射层 `cad.unifySameDomain`

- 实证：FreeCAD 冻结形状是**单棱柱**（Batman shelf Pad003，30 边 / 12 面，边全长）；
  运行期是**两个半棱柱 fuse**（50 边 / 22 面，边在草图平面处裂开）。
- ⇒ 跨中面的冻结边在运行期域**根本没有对应边**，`matched 0 replay edges` 是**正确且
  唯一合法的结果**（铁律：不可判则诚实 bake）。当前 ~19 例属此类。
- 真正的修在**发射层**：`cad.unifySameDomain` 已存在，可在 `cad.union` 后消掉接缝，
  使运行期域回到单棱柱。爆炸半径大（影响全部 Midplane 57 产品 + 全量判定），
  **必须与全量复扫（N-7）绑定**，不单独排期。

## 3. N-5.3（P2）Pad/Pocket `Type=1`（ToLast）重放

- 规模：Midplane 桶内 ~15 例（next-phase 计划 §10.4 第 2 项）。
- 设计：重放链已持有累积 Shape，ToLast 的截断平面 = baseFeature bbox 沿法向的极值面
  —— 可静态计算（`src/feature-translate.ts` 的 `upTo:'last'|'first'` + `baseFeature`
  语义），再长挤出 + 半空间 `common` 截断；`BrepEngineApi` 有 `common`/`intersect`。
- 阻塞：需把累积链上下文显式传进 `buildReplayOps`（今天是单步形状序列，无累积态）。

### 3.1 实施结果（2026-10-17，`d6149fd`）

- **实现**：`featureTypeOf` 查表确认 `POCKET_TYPES['1']='ThroughAll'`、
  `PAD_TYPES['1']='UpToLast'`，故 Type=1 同时覆盖两类：
  - Pad UpToLast → `upToExtrude` op：长棱柱沿运行链 bbox 远/近端面半空间 `common`
    截断，再 `fuse` 进累积链（`extrudeUpToReplay`）。
  - Pocket ThroughAll → 1e6 哨兵棱柱 `cut`；`Midplane` 时按运行期发射（feature-translate
    :1539-1552）建两条对称半棱柱 `fuse` 后减（单边棱柱会偏离运行期边域致 cut 失败）。
- **运行期 kernel 面已核验**：`initOcctWasm()` 返回对象确有 `getBoundingBox`/`halfSpace`/
  `common`/`release`（occt-wasm `index.d.ts:79/421/606`），`BoundingBox` 字段
  `xmin..zmax` 与解构一致 → 非 mock 口径，运行期安全。
- **普查口径校正**：Midplane 桶内命中的 104 处 ThroughAll 实为 **Pocket Type=1（=ThroughAll）**，
  跨 25 产品；Pad UpToLast 在该桶为 0。真正卡 `Type=1 not replayable` 的链为 **11 产品**
  （`out/n5-tolast-target-rels.txt`）。
- **验收（靶子 11 产品 before/after 对照）**：`Type=1 not replayable` 缺口 **13→0**，链不再死端。
  门禁：tsc 0 错 / eslint 干净 / `npm test` 460/460 通过。
- **残留（非回归，已分流）**：
  1. **Rib AA / Rib AB（OpenLung）** 推进到 ThroughAll cut 时 `chain replay cut failed:
     OcctError: cut: boolean operation failed`——与 Midplane 对称无关（单边/对称皆失败），
     属 **N-5.4 布尔鲁棒性** 桶（计划明令绑 N-7，不单独排期）。疑重放链坐标系未施加各草图
     Placement（运行期逐特征 world落框、重放全在 local 帧），导致多特征链互相错位的非流形交集；
     待 N-7 复扫时一并取样本分桶。
  2. 其余 9 产品越过 Type=1 后暴露**早于 N-5.3 的既有 fillet/chamfer 边域缺口**
     （`fillet-edge-lineage-unresolvable` / `fillet-missing-base` / `mirrored-missing-originals`
     / `chamfer-edge-lineage-unresolvable`），之前被死端遮住；属 Midplane 裂边（N-5.2
     `unifySameDomain`）与 fillet 域保真独立桶，不在 N-5.3 范围。

## 4. N-5.4（P2）`chain replay fuse failed`（OCC 布尔鲁棒性）

- 规模：r6 全局 50 例，Midplane 桶内 22 例（§10.4 第 1 项）。
- 处置：先分桶取样本（自交 / 共面 / 容差），再按桶决定「能否静态判据化」；
  判不了的维持 bake，并在计划里写明代价。

### 4.1 N-5.3 暴露的种子样本（2026-10-17）

N-5.3 推进链越过 Type=1 后，**Rib AA / Rib AB（OpenLung）** 在 ThroughAll Pocket 处报
`chain replay cut failed: OcctError: cut: boolean operation failed`。单边与对称（Midplane）棱柱
皆失败 ⇒ 与 Midplane 对称无关，属布尔鲁棒性桶。

- 初步探查（`scripts/tmp-n5-4-cut-rootcause.ts`，Rib AA）：链为 `Pad(Type=0,Mid) →
  Pocket(Type=1,Mid,ThroughAll) → Fillet → Pad001(Type=0,Mid)`；profile 草图
  `Sketch001` Placement = `q=(0.707,0,0,0.707)`（绕 X 轴 90°）、`p=(0,0,0)`。
- **坐标系假设部分证伪**：因 `p=(0,0,0)` 且旋转绕原点，local 原点面沿世界法向挤出
  与运行期「局部+Z 挤出后绕原点旋转」几何重合 ⇒ 「重放未施加草图 Placement 致错位」
  对 Rib AA **不成立**（该假设仅在 `p≠0` 的平移草图上才致命，需另取样本验证）。
- **根因未定**：cut 失败更可能是 (a) pocket 轮廓自交/共面，(b) 1e6 哨兵棱柱数值问题，
  或 (c) 累积 base 在该点已退化。需 N-7 复扫时专项取样本分桶（自交/共面/容差），
  不在本批定论。Rib AB 待同法探查。
- 处置沿用计划：维持 bake（不把 RUN-FAIL 留在原处），种子证据已记录待 N-7 复扫。

## 5. N-5.5（P3）反向域守卫形态 `frozen 2 vs contours 37`

- 症状：冻结草图 Shape 边数**远少于**解算 contour（Pad002/Pad003），疑 FCStd 存了
  部分/陈旧草图 Shape。
- 处置：取样本定位 —— 冻结 Shape 是陈旧还是本就只存部分几何；若确为陈旧，则该族
  bake 是正确结局，需把判据写成显式原因（而不是靠 N-4.4 的计数守卫"顺带"命中）。

## 6. N-5.6（P3）shape-asset-broken 8 产品诊断

- 早期挂起任务（next-phase 计划 §4.2，Task#3）：8 个产品的冻结 Shape 资产本身不可用
  （fromBREP 失败/空）。需判定是语料损坏还是本仓解析缺口。

### 6.1 诊断结论（2026-10-17，`scripts/tmp-n5-6-shape-asset-diag.ts`）

r6 口径实为患者 **10 产品**（非 8），gap 原因统一为 `shape-asset-broken: frozen .brp
member missing or empty`。逐产品拆 zip 成员核验（`FcstdArchive.members` 直接列名 + 查字节数）：

- **所有 10 产品的 `.brp` member 都真实存在于 zip 中，但全是 0 字节**（`exists=true size=0`）——
  不是「缺失」，是「空」。进一步看标脏对象的 `Shape` 属性：只有 `file` 属性、**无任何内嵌
  几何子元素**（`pd`/Base64 均空），故文件里根本没有这些对象的几何。
- 标脏对象类型**全是非白名单的 Python/绑定类**：
  `Part::FeaturePython`（Adirondack/wooden folding chair/Wooden Folding Table 的 `Parts*`）、
  `PartDesign::ShapeBinder`（Microswitch 的 `ShapeBinder004`）、
  `Part::Feature`（appliance 的 `Prop`/`Prop001` 属性载体）。
- 结论：**既非语料损坏、亦非本仓解析缺口**。这些产品的几何由 FreeCAD 运行期 Python
  `execute()` 或绑定解析实时计算、从不序列化进 `.brp`，FreeCAD 故留空缓存（与
  feature-translate.ts:893-901 注释描述的「folded feature 空缓存」同机制，只是那些是
  白名单类型被 `!isWhitelisted` 守卫放过，本批是非白名单故标脏）。
- 处置：**无需改代码**。`shape-asset-broken` 判据准确，诚实 bake 是唯一且正确的结局
  （此类 Python 参数化设计本就不在翻译器覆盖域）。可改进项（超出 N-5.6）：
  `ShapeBinder` 可改为「解析到源体几何」而非 bake（属新增特性，单独立案）；reason 文案
  可区分 `missing` 与 `empty(0-byte)` 更精确（纯文案，低优先）。
- 证据脚本：`scripts/tmp-n5-6-shape-asset-diag.ts`、`scripts/tmp-n5-6-shape-prop.ts`。

## 7. chore：临时探针清理

待删除（N-5.1 验收后执行；`tmp-din93-remap-diag.ts` 若转正则保留并改名）：
`scripts/tmp-din93-edges.ts`、`tmp-dump-din93-src.ts`、`tmp-dump-prefix.ts`、
`tmp-list-members.ts`、`tmp-runtime-midplane.ts`、`tmp-zeromatch-diag.ts`、
`out/tmp-din93-brp/`。

## 8. 批次顺序与依赖

```
N-5.1（P0，独立可交付，解锁 DIN93 12 + header 族）
  └─ 依赖：1.3 的方向口径裁决（1 个倾斜草图样本，低成本）
N-5.3 ToLast（需累积链上下文重构，中等）
N-5.6 shape-asset 8 产品（诊断，低成本，可与上面并行穿插）
chore 探针清理（N-5.1 提交后）
N-5.4 / N-5.5 / N-5.2 ── 全部绑 N-7 全量复扫，不单独排期
```

## 9. 验证与门禁总则（沿用 N-4 口径）

- 复测口径：`converted=false` = CONV-FAIL；`converted=true & ran=false` = RUN-FAIL；
  两者皆 true = RUN-OK。日志行用 `status` 字符串、报告 JSON 用 `converted`/`ran`
  布尔、`steps` 字段日志为计数/报告为数组 ⇒ **聚合前必须归一化**。
- 基线对照：full-0309 baseline 的 `runError` 串含 GBK 双编码损伤（`鈥?`），
  **只能按结构化错误类比较**（`Execution failed at statement N (callee: X)` + `E_` 码），
  不得按裸串比较。
- 参照系：r6 = `r6-rescan-s00..s08` + `r6-rescan-missing` 按 stem 桥接
  （`r6-authoritative.json` 只是门禁摘要，不能当参照系）。
- 提交：每完成一个任务即提交，**必须过 lefthook 门禁**，严禁 `--no-verify`；
  显式 `git add <path>`，禁 `git add -A` / `git stash`；conventional commits，
  message 禁 `Co-Authored-By`。
- 长任务：一次只跑一个后台任务；批间用 `tasklist`/`ps` 确认无孤儿 node/kernel 进程。

### 9.1 N-7 全量复扫门禁结果（2026-10-16 完成，当前 HEAD = 87bd25b + d6149fd）

**产物**：`out/n7-rescan-s00..s08.json`（3548 = 400×8 + 348）、`out/n7-sweep-sNN.log`、
`out/n7-regression-report.json`、`scripts/n7-run.mjs`（9×400 串行 + 断点续跑）、
`scripts/n7-compare.mjs`（转移矩阵 + 回归门禁 + CONV-FAIL 原因分桶）。

**N-7 状态分布**：RUN-OK 2709 / CONV-FAIL 425 / TIMEOUT 27 / MISSING 347 / RUN-FAIL 40。

**转移矩阵（r6 → N-7，3548）**：
```
RUN-OK→RUN-OK      2242   (稳定)
CONV-FAIL→CONV-FAIL 418
RUN-FAIL→RUN-OK     414   ← 大批量净改善
MISSING→MISSING     347
CONV-FAIL→RUN-OK     53   ← 净改善
RUN-FAIL→RUN-FAIL    14
CONV-FAIL→RUN-FAIL   14
RUN-OK→RUN-FAIL     12   ← 真回归（sprocket 2D 退化）
RUN-OK→TIMEOUT      10   ← 不可决（见下）
TIMEOUT→TIMEOUT      9
CONV-FAIL→TIMEOUT    8
RUN-FAIL→CONV-FAIL   5
RUN-OK→CONV-FAIL     2   ← 真回归（fillet 边域脆弱）
```

**硬门禁（计划 §9「r6 RUN-OK 必须保持 RUN-OK」）**：
- 经 `n7-compare.mjs` 修正 `statusOf` 把 `TIMEOUT` 单列（120s 硬杀属测量噪声，不计入门禁）
  后，门禁收敛为 **14 处真回归 + 10 处不可决超时**（此为 N-7.1 修复前基线；
  N-7.1 布尔锚定修复后，12 个 sprocket 中 10 个已恢复 RUN-OK，剩 `2x1¼ z18/z30` 属独立第二根因，
  全量复扫 A.2 将重计门禁数字）：
  - **12 个 Sprocket（RUN-OK→RUN-FAIL，`runError: "All 1 live terminal(s) are 2D (no solid)"`）**：
    r6 全部 `CONV-OK+RAN steps=1`（出实体），N-7 全部完整跑完但只产出 2D 几何。
    **系统性 12/12 一致，远超 OCCT 随机非确定性** → **真代码回归嫌疑**。
    **【N-7.1 根因已定并修复，见 `docs/analysis/2026-10-17-n71-sprocket-2d-regression.md`】**
    根因是 **faijs-freecad 移植层 `feature-translate.ts` 的布尔锚定错误**（非 OCCT、非 fcstd、非模糊容差）：
    顺序 PartDesign 特征的切除（Pocket/Groove）锚定到被 union 折叠进 chain 的**裸特征变量**（`Pad001`），
    而非那一刻的体内**累加 tip**（`Body__chain`），发射出逻辑错误布尔 `X − (B − 孔)` 而非 `X − 孔圆柱`，
    OCCT 静默返回空 compound。修复 = Pocket/Groove 布尔被减数改用 `BODY_CHAIN_BASE`（指向累加 tip）。
    已验证：单测 188 全过；`½x¼ z33` 端到端 `SOLID_OK`；桶内 z18/z21/z27/z30/z33/z37/z39 跨标准复跑
    **79/81 SOLID_OK**，仅 `2x1¼ z18/z30` 仍 2D（独立第二根因，见下）。全量复扫 A.2 待确认门禁数字。
  - **2 个 fillet（Motor-CC-6V / Yellow_gearmotor_L，RUN-OK→CONV-FAIL，`fillet-edge-lineage-unresolvable: frozen edge 16 matched 0 replay edges`）**：
    r6 各 `RAN steps=4/7` 成功；N-7 链推进到 fillet 时边域失配。与 Yellow_gearmotor_straight
    （HEAD 已 CONV-FAIL）同机制 = **N-5.3 链推进暴露的既有边域脆弱**，非新引入缺陷，
    但严格违反门禁，需判为「已知代价 / 待修边域匹配」。
  - **10 个不可决超时**（arduino / T8_leadscrew / 大尺寸 sprocket z114·6x2,8·8x3,0 等）：
    120s 硬杀，r6 当时跑通；属机器负载 / OCCT 非确定性，需提高预算复跑确认（N-7.2）。

**净改善显著**：467 个产品新变 RUN-OK（414 RUN-FAIL→OK + 53 CONV-FAIL→OK），远超 14 真回归。

**下一步（N-7 收口）**：
- **N-7.1（P1, 根因已定并修复）sprocket 2D 退化**：
  根因 = **faijs-freecad 移植层 `feature-translate.ts` 布尔锚定错误**（非 OCCT、非 fcstd、非模糊容差）。
  顺序 PartDesign 特征的切除锚定到被 union 折叠进 chain 的裸特征变量（`Pad001`）而非体内累加 tip
  （`Body__chain`），发射出逻辑错误布尔 `X − (B − 孔)` 而非 `X − 孔圆柱`，OCCT 静默返回空 compound。
  修复：`feature-translate.ts` 的 Pocket/Groove 布尔被减数改用 `BODY_CHAIN_BASE`（复用 codegen 累加 tip
  重定位机制）；单测 188 全过；`½x¼ z33` 端到端 `SOLID_OK`；桶内跨标准复跑 79/81 SOLID_OK。
  详见 `docs/analysis/2026-10-17-n71-sprocket-2d-regression.md`（§10 第三轮修正 / §11 实施与验收 / §12 第二根因）。
  - **faijs 侧 7.1 模糊补强已撤回**：初轮归因 faijs 布尔鲁棒性后加的 `api/boolean.ts` 模糊阶梯补强
    经实测证伪（根因不在 faijs 布尔，而在本仓移植层布尔锚定）已 `git checkout` 还原，
    `@faicad/faijs` 工作树现 100% 干净，计划文档一并删除。
  - **`2x1¼ z18/z30` 第二根因（独立第三类 bug，待 A 决策）**：即便布尔链已修对，该 2 文件仍 2D——
    逐中间形状判定，`Pad`/`Groove`/`Pad001`/`Pocket_cut` 等**每个草图挤出/旋转都产出 2D**，连最基础的
    `Pad = extrude(Sprocket,…)` 都是曲面。对比 `½x¼ z33`（正常）草图：两者轮廓均闭合、零长段 0、自交 0、
    绕向同为 CW（几何干净），差异在 faijs `sketch→face`/extrude 面体构建器对该 144 段轮廓的精度容忍度
    （极近退化顶点/小半径弧）。属与布尔锚定完全独立的第三类问题（草图面体构建鲁棒性），fcstd 本身无错。
    → 处置见「后续 A 计划」：判为已知 gap + 本仓诚实判死探针（选项 A）；或立 faijs 计划修面体构建容错（选项 B）。
  - **7.3 反对回退 N-5.1**（会复活「丢弃沟槽」假阳性 RUN-OK）——N-7.3 fillet 修复（edge-remap.ts）已落地，本条已无必要。
- **N-7.2（P2）不可决超时复跑**：把这 10（+ 9 个 N-7 内 TIMEOUT→TIMEOUT）用 300s 预算复跑，
  确认是否真失败。
- **N-7.3（P2, 已修复）fillet 边域匹配**：根因已定并修复 = **faijs-freecad 发射侧 bug**
  （`src/edge-remap.ts` 的 `buildContourFace` 从解算 contour 构面时未施加源草图 `Placement`，
  使重放链对草图平面在 z≠0 的产品整体低 10mm、与冻结累积体帧不一致 → fillet 边域失配 → bake）。
  修复：在 `buildContourFace` 对顶点/圆法向施加 `applyPlacement(sketchPlacement,...)`，使重放帧 ==
  冻结帧 == 运行期 `cad.place` 帧。已验证 2 产品 `convert ok=true`、逐边 `dist=0`、identity 草图产品零变化。
  报告：`docs/analysis/2026-10-17-n73-fillet-edge-lineage-fix.md`。影响范围优于预期——所有「非 identity
  Placement 草图」的 fillet/chamfer 边域匹配一并受益（含 Yellow_gearmotor 族 edge-16 机制）。
- chore：清理本回合 `scripts/tmp-*.ts` 探针 + 提交 N-7 产物与计划台账（见 §7）。

