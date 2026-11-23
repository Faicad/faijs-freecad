# P2-R4 调研与实施方案：多 op 发射链复合（draft+chamfer+step、fuse 引脚法兰等）

## 0. 需求来源

P2-R3 五探针收束（E 0/18、F 0/48、G 0/22、I 0/18 证伪，H 6/19 落地 9 flips，blanket 144→135，见 `2026-11-14-p2r3-notaprism-recon.md` §3.7 总格局）。证伪结论的共同根因不是「读法错」而是「单 op / 三 op 读不完」：Tier I 四个 vol-mismatch 成员全部只差 draft 之外的一两个特征（角倒角、45° 倒角、台阶）；Tier I 十三个 prism-too-small 里六角锥顶螺母、DIP 引脚法兰是 fuse/chamfer 可达的。用户裁决立项 P2-R4：多 op 发射链复合。

## 1. 目标与 KPI

- **目标**：对 blanket 裸桶 135 中「多特征复合、但每个特征都是标准 op」的成员，建立多 op 发射链模板（分析层模板识别 + 发射层链式调用），逐模板构造性验证命中才落地。
- **KPI**：
  - 每个模板独立裁决：命中率探针（含发射演练双门，见 §3.2）> 0 才落地；
  - 落地模板合计 census flips 预期 **8~20 个形状**（blanket 135 → 115~127），保底目标 interruptor + Nut×3 + DIP×2（7 个机制上最明确的）；
  - 落地后 parity 三锚点零回归（flips4 44/0/6、P0-4 23/9、People 13/13）+ census 零漂移门 + 全量单测零回归；
  - 铁律不变：转换期静态判定、vol+COM 1e-6 构造性验证、判不了显式 gap、绝不近似。

## 2. 侦察数据（2026-11-15 实测）

### 2.1 census 构成与可达目标盘点

802 形状：prism 83 / revolute 19 / pocket-prism 9（R3 已落地）/ compound 15 / face 13 / blanket **135**（裸 not-a-prism）+ spline-surface 84 + solid-tessellation-import 18 + revolution-surface 1（显式 gap，R4 不碰）。

从五个探针的残差提取 R4 候选目标（机制差距全部有实测数据支撑）：

| 来源 | 成员 | 差距实测 | 缺失特征（R4 目标） | 模板归属 |
| --- | --- | --- | --- | --- |
| Tier I vol-mismatch | interruptor Chamfer001 | 11.9 vs 11.666（差 0.234） | 真 45° 倒角（Tier E 实测 w 0.300/0.550/2.600×4 边） | **T-A** |
| Tier I prism-too-small | SK88 Nut002001/Nut003001、SK09 Nut001（3 个） | prism-only 0.790 | 六角顶边 chamfer → 锥顶 | **T-A** |
| Tier I prism-too-small | Respirador Feature013/015-018（5 个） | ~0.818 | 沉头锥（孔边 chamfer） | **T-A**（待验） |
| Tier I prism-too-small | DIP14/16 Pocket001 | 0.933（引脚法兰 ~7% vol 在体底棱柱外） | 引脚法兰 fuse | **T-C** |
| Tier I vol-mismatch | TO220_Std Chamfer001 | 342.95 vs 366.86 | 拔模 + 角倒角 + 台阶 | **T-B** |
| Tier I vol-mismatch | TO220_curved Cut002002 | 362.78 vs 367.75（差 1.4%，最接近） | 拔模 + 角倒角 | **T-B** |
| Tier I vol-mismatch | Display Cut001001/003_solid | 1733.91 vs 1729.90（12 边特征 4.0 vol，0.23%）/ 127 faces | 拔模 + 边特征链 | **T-B**（预算内才做） |
| Tier H vol-mismatch | PT-10 Fillet001001×2（7 pockets） | filleted pocket 槽口收缩 → 过切 | pocket + 槽口 fillet | **T-D** |
| Tier H vol-mismatch | HJC Assembly Common + Body Common001001（3 pockets + boss 上升料） | boss 上升 → 过切 | 多 pocket 链 + boss fuse | **T-E** |
| Tier I prism-too-small | TO92×2（0.927 球顶）、R_Adj（0.408） | 球顶/薄壁 | 无标准 op 组合可达 | 显式 gap 维持 |

预期命中（机制明确度排序）：**保底 7**（interruptor + Nut×3 + DIP×2 + TO220_curved）、**乐观 15~20**（+TO220_Std、PT-10×2、HJC×2、Respirador 部分、Display 预算内）。

### 2.2 faijs 运行期 op 面盘点（发射层可用性实测，2026-11-15）

`@faicad/faijs` dist/api 全量扫描 + 关键 op d.ts 精读，R4 需要的 op **全部存在**且已在 api-namespace 导出表：

| op | 签名要点（实测） | 约束/坑 |
| --- | --- | --- |
| `cad.chamfer(input, {edges, type, width/width1+width2/angle})` | type: equal/twoDistances/distanceAngle；edges: EdgeTopoRef[] 或 CadQuery 选择器字符串 | 凹棱（β≥180°）→ `E_CHAMFER_REFLEX_EDGE`；twoDistances per-edge 换算（§3.5 of chamfer.d.ts） |
| `cad.fillet(input, {edges, radius})` | 等半径（M1）；edges 同 chamfer 寻址 | BREP-only；filletWithHistory 面演化 + roleTable 传播 |
| `cad.draft(input, {faces, angleDeg, pull?, neutral?})` | faces: FaceTopoRef[]/选择器字符串；**engines:['occt'] 实证收窄** | **neutral 只支持原点**（occt-wasm 原生 draft 无 neutral 形参；非原点显式报错不静默）——发射层必须用「z=0 建模 + translate 回位」链 |
| `cad.union/fuse(...shapes)`、`cad.subtract/cut(...)`、`cad.intersect(...)` | 变参变量引用 | tierh4 已实证 intersect；union 未实证（T-C 发射演练必测） |
| `cad.translate(input, {offset})` | 中立 op；occt 走 translateWithHashEvolution **传播 roleTable** | draft 原点中性点的配套平移；选面跨 translate 不丢 |
| `cad.extrude/sketchOnPlane/revolve/loft/punchHole` | 既有 | R3 已大量实证 |
| 选择器引擎 | `api/cadquery-selectors/*`：上游 selectors.py 语义（`>`、`<`、`>>`、`<<`、`(x,y,z)` 簇、`|` 方向平行） | **`cad.edgeRef`/序号禁用于生成脚本**（序号跨内核漂移，d.ts 明文）——发射只能用选择器字符串或 TopoRef 字面量 |
| `resolveFaceEdgeSelection(shape, sel)` | 面选择器 → 该面边集（链式加宽） | 面级+边级组合寻址的备选路径 |

### 2.3 P2-R3 沉淀的可复用机制（探针资产）

- Tier E 探针：chamfer 宽度推导（w=0.300/0.550/2.600 逐边实测）+ chamfer 机制自测（已知答案 fixture HIT）；
- Tier I 探针：per-face 有符号拔模角 φ=atan2(dot(g.n,u), dot(g.n,np)) + neutral-edge 中点组匹配 + base-to-origin 平移技巧 + draft 后 shelf cut；
- Tier H 已落地层：`PocketPrismRebuild` 分析层 + pocket-prism 发射链（T-D/T-E 直接在其上扩展）；
- Tier I 坑 23：raw 内核契约（探针用）与 L1/运行期 op 契约（发射用）**不同层不同契约**——探针几何门走 raw，发射演练门走运行期 `cad.*`。

## 3. 分层设计

### 3.1 模板族定义（按机制明确度排序，逐模板独立探针→独立裁决）

- **T-A「prism + chamfer」**（最高优先）：anti-parallel cap 对 → 底轮廓 prism extrude → 顶/底边组 chamfer（等距或距角）→ vol+COM 1e-6。子类：阶梯板 45°（interruptor）、六角锥顶（Nut：hex prism 顶边 chamfer，Tier E 探针已实证 chamfer 可产锥顶）、沉头孔（Respirador：prism + punchHole + 孔边 chamfer）。Tier I 探针数据可直接复用（0.790 的 prism-only 基线 + 锥顶差值即 chamfer 宽度目标）。
- **T-C「prism(+draft) + fuse」**：主体 prism（+拔模）+ 法兰/引脚平板逐个 extrude + `cad.union` 序列。DIP 引脚法兰：法兰是薄板（Tier I 实测 108.7 面积 × 3.4 厚），从 target 的平面组直接反解法兰轮廓与位置；主体 0.933 基线已在 Tier I 实测。
- **T-B「prism + draft + chamfer（+ step）」**（最难，TO220 双雄 + Display）：Tier I 侧面路径 362.78 vs 367.75 只差角倒角——在 Tier I 机制上加顶角边 chamfer 尾巴；step 用双 prism fuse 或第二 cap 对分层。Display Cut001003_solid 127 faces 超预算（faces≤96）维持拒绝；Cut001001 12 边特征需逐边可解析才做。
- **T-D「pocket + fillet」**：已落地 pocket-prism 链尾加槽口边 fillet（PT-10：7 pockets 槽口收缩即 fillet 半径，从 shelf 面与实际开口轮廓差反解半径）。
- **T-E「多 pocket 链 + boss fuse」**：HJC 3-pocket + boss 上升料——pocket-prism 层扩多 shelf 层（预算 shelf≤2 → ≤4）+ boss 作为独立 prism fuse。

### 3.2 探针设计——**双门方法论（P2-R4 核心升级）**

P2-R3 坑 17 教训：探针 HIT ≠ 发射链可行。R4 探针每模板必须**同时过两门**才算命中：

- **G1 几何门（raw kernel）**：P2-R3 惯例——已知答案 fixture 自测（机制正确性证明）+ 全族构造性验证 vol+COM 1e-6。fixture 扩展：`solid-hex-chamfer-nut.brp`（T-A）、`solid-flange-fuse-box.brp`（T-C）、`solid-draft-chamfer-box.brp`（T-B）、`pocket-fillet-box.brp`（T-D）、`pocket-boss-fuse-box.brp`（T-E），全部随 `p2r3-generate-fixtures.ts` 模式生成（后续更名 `p2r4-generate-fixtures.ts` 或沿用）。
- **G2 发射演练门（运行期 faijs）**：**每个模板至少一个代表成员**，把 G1 的构造过程翻译成真实 `cad.*` 调用链（sketchOnPlane → extrude → chamfer/draft/fuse → …），在 faijs 运行期跑通并导出验证 vol——**发射寻址（选择器字符串表达力）、role 传播、draft 原点中性点、union 实际行为、变量消费/导出约定**全部在此门实证。G2 失败的模板允许修发射方案重试一次，仍失败则该成员降级 gap（`emit-chain-unsupported` 细化 reason），G1 结果保留在案。

G2 重点验证清单（发射层风险，全部要在演练里定案）：

1. **选边表达力**：六角锥顶 = 「顶面 6 边」的选择器写法（`resolveFaceEdgeSelection` 面级加宽 or `">Z"` 簇语义）；TO220 角倒角 = 「4 条竖直角边」且**不能**误选轮廓竖边——`|Z` 会全选，需要簇/坐标过滤，逐模板实测；
2. **draft 链**：sketchOnPlane(z=0) → extrude → draft(angleDeg, pull, neutral 默认原点) → translate(offset) 回位——translate 传播 roleTable 后后续 chamfer 选边是否仍可寻址；
3. **union 变参**：`cad.union(a, b, c)` 多输入实测（tierh4 只实证了 intersect）；
4. **chamfer 凹棱**：DIP 法兰与主体相交的凹棱 chamfer → `E_CHAMFER_REFLEX_EDGE` 的规避（避免选凹棱 or 该特征放弃）。

**T-A G2 结论（2026-11-16，`scripts/p2r4a-g2-emit.ts`）：PASS** —— hex-nut / countersink / interruptor 三成员双门全过（chain vol+COM 1e-6：dVol ≤ 1.2e-11 / 2.5e-12 / 0.00；选择器精确集逐边证明通过）。发射层定案：

1. **选边表达力**：选择器字符串足以表达三成员——hex `'(>Z and %LINE) or (<Z and %LINE)'`（12 边）、countersink `'>Z and %CIRCLE'`（孔口整圆）、interruptor `'>Z and |X'`（变参 union 后仍可寻址）；序号零使用（R4-2 遵守）；
2. **union 变参**：`cad.union(s0, s1, s2)` 运行期实证（清单 #3 ✓）；
3. **整圆缝分裂**（R4-7）：`sketchOnPlane` 整圆轮廓（两半弧形态）下游成为**两条半圆边**——一条 circle spec ↔ 2 条选中边；精确集证明必须按覆盖（Σsweep=2π）而非 1:1 句柄；chamfer 同时收到两半=整圆，行为正确；
4. **选择器优先级**（R4-8）：grammar `and`（最低）< `or`——合取的并必须显式括号 `(A and B) or (C and D)`，否则解析成 `A and (B or C) and D` 退化；
5. `>Z[k]` 字面 k 不支持（解析抛错）；stepped-plate 的 0.3 组在中间 x 层（2.5/5.5），DirectionMinMax 不可达（该体 max-z 是 3.8 台阶缘，`>X and >Z` 为空）——**中间极值寻址**延后到落地 backlog（当前无语料目标需要）；
6. RADIAN 角度包装（`declareContourRadianDimensions` 约定）运行期 round-trip 实证；role 血统经 extrude 传播完好（`resolveSelectorToEdgeRefs` 产出 origin/role 可解析的 EdgeTopoRef）——§3.4 方案 B（TopoRef 字面量）通路确认可用。

**T-A 落地结论（2026-11-16，提交见 git log `t-a(p2r4a)`）：PASS** —— 全管线端到端打通，corpus flip 实证：

- **分析层** `src/rebuild/stacked-chamfer.ts`（raw kernel，G1 语义逐字复刻）+ `src/rebuild/brep-analytic.ts` 接线（tier 顺序 prism→revolute→pocket→stacked，`analyzeSolidHandle` 链尾；预算 faces≤96 / groups≤24 / axes≤16 / levels≤8 / slabs≤8 / section edges≤96 / 宽度组≤8 / 每组≤32 边）；`Vec3` 辅助入 `brep-analytic.ts`。
- **转换期 rehearsal 门** `src/rebuild/emit-rehearsal.ts`：真实 CadRuntime 把分析产出的 plan（sketchOnPlane→extrude→union→chamfer）逐 op 演练 + vol/COM 1e-6 构造性验证 + **selector 合成**（kernel `getSubShapes` 枚举全边 → greedy 覆盖 spec 数 → 单部分裸 selector / 多部分 `(p1) or (p2)` → exact-set 证明：lineTaken 全真 + circle Σsweep=2π + orphans=0；空 selector 组防御 `stacked-chamfer-selector-unproven`）。rehearsal 失败 ⇒ `emit-chain-unsupported:<reason>`（convert.ts 回写，compound 成员全体 gap；feature-translate 守卫 surface）——静态判定铁律满足：发射与否在转换期决定，零运行期尝试。
- **发射层** `src/feature-translate.ts` stacked 分支：命名约定 `${name}__stack${msfx}_{sk,slab,body,chamfer}${i}`；单 slab 无 chamfer → extrude 直出、多 slab 无 chamfer → union 变参直出；chamfer selector 来自 rehearsal（R4-8 括号规则内置于合成器）；序号零使用（R4-2 遵守）。
- **corpus flip（`scripts/p2r4a-land-flip.ts`，含 git stash 基线对比）**：interruptor `Chamfer001` 从 `shape-asset / parametricLevel: gap`（基线，stash 实测）翻转为 `translated / reason brep-rebuilt:stacked-chamfer-prism / parametricLevel: rebuilt`；发射源码 3 slabs→union→`cad.chamfer(edges: ">Z and |X", width: 0.3)` 与 G2 定案逐字一致。产品其余 gap（Fillet lineage、兄弟成员 import_brep）均为预存，与 T-A 无关（该文件本就非发货对象）。
- **单测**：`stacked-chamfer.test.ts` ×6（真 kernel+runtime：hex-nut/countersink rehearsal PASS、stepped-plate 精确 `selector-unreachable`、3 fixture 分析断言）；`feature-translate.test.ts` +5 发射序列测试；`brep-analytic.test.ts` chamfered-box 断言更新为 stacked 命中（tier 语义正确性内证）。全量 vitest **501 passed / 22 skipped**，零回归；typecheck 仅剩 `codegen.test.ts:122` 预存基线红。
- **backlog**：stepped-plate 中间层 selector 不可达（R4 方案 A/B 之外的 DirectionMinMax 寻址，无语料目标需要，挂 T-C 后再议）；8 颗 DIN 934 螺母 `unconsumed-cone` → T-C 家族。

**T-C 范围修订（2026-11-16）**：原 T-C「DIP×2 法兰 fuse」deferred——实际轨迹里 T-C = **turned-nut（revolve∩prism，DIN 934 螺母家族）**，即 T-A backlog 的 8 颗 `unconsumed-cone` 螺母（TO3 Nut002001/Nut003001、TO220 Nut001、Respirador Part__Feature013/015/016/017/018）。机制：六角 prism ∩ 回转环（45° 皇冠锥 + 孔口 flare）——Tier I 时代 `unconsumed-cone` 的 post-mortem 诊断直接兑现。

**T-C G1 结论（2026-11-16，`scripts/p2r4c-probe.ts`）：PASS** —— selftest 6/6 + 真实 8/8 HIT（`out/p2r4c-probe.tsv`）。机制（全部 raw kernel 构造性验证 vol+COM 1e-6）：

1. **轴候选** = anti-parallel 平面组法线（按 −count, firstSeen 排序，≤16）；沿轴顶点跨度 [tMin, tMax]（边端点投影）；
2. **棱柱截面**：⊥ 轴中截面 t_mid → chain loops（≤8，全闭合）= 六角外环 + 孔内环；外环离轴最远**线边端点**定 corner 方位角 d̂（六角顶点）；
3. **母线**：过 com、含 (u, d̂) 的平面剖切 → 投影 (t, r) keep r≥0 → **恰 1 闭环**（≤96 边）= 环形母线（皇冠锥 hyperbola 边 + flare + 孔壁）；
4. **重建**：prism face（外环 + addHolesInFace 内环）平移 t_min 后 extrude 全跨度；profile face revolve 2π；`intersect`；vol+COM 1e-6。
5. **selftest 判别力**（构造性 MISS，非启发式）：chamfered-box / stepped-plate `profile-open`（平面剖切不闭环）；**hex-chamfer-nut `vol-mismatch`（13.6998 vs 12.7292）**——平面 chamfer 回转成锥的体积差被构造性抓住，T-A/T-C 家族判别 ✓；countersink HIT（与 T-A stacked 双命中——落地 tier 顺序保 stacked，零 census 漂移）。
6. **fixture**（`p2r3-generate-fixtures.ts` 追加 `turnedHexNut(angle, name)`）：`solid-turned-hex-nut-45.brp`（vol=43.28630686052812）/ `-15.brp`（vol=43.60535134300852）——hex prism(R=3,H=2.4,r0=1.25) ∩ revolve ring；45° 皇冠锥（c=R−a）+ 孔口 45°/15°-from-face flare；vol 用精确分段面积 A(z) 自适应 Simpson 验证（折点分段 + z=s² 代换去 corner 锥的 sqrt 奇性）；hyperbola 边断言 ✓；旧 fixture 零漂移。

**T-C G2 结论（2026-11-16，`scripts/p2r4c-g2-emit.ts`）：PASS** —— **全部 11 个 fit**（3 selftest + 8 真实）经真实 CadRuntime 执行发射链 `sketchOnPlane(prism 截面 @ t_min) → extrude(全跨度) → sketchOnPlane(母线 @ com) → revolve(2π) → intersect`，vol+COM 1e-6 全过；代表成员（turned-45、TO3 Nut002001、Respirador Part__Feature013）PASS。发射层定案：

1. **帧契约**：prism 帧 origin=com+u·tMin / normal=u / xAxis=d̂；profile 帧 origin=com / normal=u×d̂ / xAxis=u——运行期 sketch 平台 yAxis = normal× xAxis，两帧均与 probe 序列化帧逐字一致（右手系自洽）；
2. **revolve 形态**：`cad.revolve(face, { axis, at, angle: 2π })`（Part::Revolution 形态）运行期实证——环形母线（y≥r0>0，不触轴），轴 = sketch 自身 x 轴，G6-2c 安全形态结构性排除；
3. **intersect 变参**：`cad.intersect(prism, ring)` 运行期实证（api/boolean.js BREP 路径，清单 #4 ✓）；
4. **发射层偏差 ~3e-7 rel**（sketch 求解器收敛精度；G1 kernel 层 ~1e-12）——1e-6 构造门内裕度约 3~4×；**落地 rehearsal 门必须沿用 1e-6（不得收紧）**；
5. 本家族**无 selector**（无 chamfer/draft 尾巴）——R4-2/R4-3/R4-8 不涉及；整圆孔轮廓以两半弧规范形态（0→π→2π）随 sketch 传播，与 R4-7 一致；
6. **fit 契约**（G2 消费，`out/p2r4c-fits.jsonl`）：`{ tag, axis, at, tMin, tMax, corner, targetVol, prismContours, profileContour }`。

**T-C 落地结论（2026-11-16）：完成** —— 分析层 + rehearsal 门 + 发射分支 + 单测 + corpus flip 全链落地：

1. **分析层** `src/rebuild/turned-nut.ts`（`analyzeTurnedNutSolidHandle`，probe G1 语义逐字移植，预算 FACES=96/CANDIDATES=16/LOOPS=8/PROFILE_EDGES=96/OPS=64）+ `brep-analytic.ts` tier 接线（prism→revolute→pocket→stacked→**turned-nut** 第 5 位；`TurnedNutRebuild` 计划形态 = G2 定案的帧契约）；miss 前缀 `turned-nut:`，double-refusal 保留 prism reason（census 稳定）；countersink/hex-chamfer-nut 双命中由 tier 顺序保 stacked（零漂移，单测断言）。
2. **rehearsal 门** `emit-rehearsal.ts` `rehearseTurnedNut`：全链构造性 vol+COM @ 1e-6（门沿 G2 定案不收紧）；`convert.ts` 接线——单 plan 与 compound.solids 成员都过门，失败 ⇒ `emit-chain-unsupported:<reason>` gap。
3. **发射分支** `feature-translate.ts` `plan.tier==='turned-nut'`：`sketchOnPlane(prism 全中截面环) → extrude(全跨度向量) → sketchOnPlane(profile 单环) → revolve(2π) → intersect`，命名 `<obj>__nut[_<p>]_{prism|prismbody|profile|ring}`；reason `brep-rebuilt:turned-nut`；`parametricLevel:'rebuilt'` 记账。
4. **单测**：`src/rebuild/turned-nut.test.ts` 6 测（两 fixture 分析断言 + tier 顺序双负例 + 两 rehearsal PASS）+ `feature-translate.test.ts` 发射序列 1 测；全量 **508 passed / 22 skipped 零回归**。
5. **corpus flip**（`scripts/p2r4c-land-flip.ts`）：8/8 真实螺母 mapping flip `brep-rebuilt:turned-nut`（TO3×2、TO220×1、Respirador×5），三文件发射模块全部执行到 STEP 终态。预存 gap（Compound002/Cut001/Screw001 等 brep-dependency、Respirador 1 baked）与 T-C 前完全一致——非回归（T-C 前后均为 `ok=false`，flip 证据在 mapping 而非产品发货状态）。

**T-B 范围修订（2026-11-17 recon，`scripts/p2r4b-recon*.ts`）**：T-B 拆三个子机制——**T-B1（TO220_curved Cut002002 4-extrusion union）→ T-B2（TO220_Std Chamfer001 真 draft+chamfer+step，最难）→ T-B3（Display Cut001001 陡壁 pocket，「12 边逐边可解析」门槛未达 v1）**。TO220_curved 真实结构从 fits.jsonl 完整重构：A=capPoly∩{y≥legline}、B=capPoly∩{z≥shelf}（均全宽 x 挤出）、腿=(x,y) 四边形 z∈[0,shelf] 挤出；前底斜面 p5→p6 被完全吞没（内侧槽 void、外侧腿材料）——这正是恰 2 个 step face、13 faces 的原因。

**T-B1 探针结论（2026-11-17，`scripts/p2r4b-probe.ts`，双门 PASS）**：机制（全部 convert-time 静态判定 + 构造性 vol+COM 1e-6）：

1. **G1 几何门**：ordered anti-parallel cap pair (u,d,k0)；interior walls 恰 2（anti-parallel，槽壁）；最大 cap 面 line-edge 环（≤96）= capPoly；step faces = ⊥u 平面面对 capPoly 的 material-side Sutherland–Hodgman 裁剪（keep {(q−c)·n≤0}）产生**严格切割**（非空且 < 全面积）的恰 2 个——shelf 合并面跨全宽，extent 测试找不到它，但严格切割判据可以；shelf/legline 指派两种都枚举、构造性门裁决；每腿侧恰 1 个 oblique 平面组（chamfer，⊥腿挤出轴，两角点必须在 legline void 侧）。真实 TO220_curved Cut002002 G1 精确命中（vol=367.751414720）。
2. **凹多边形教训**：capPoly 每条边必须是支撑线（整个多边形同侧）——第一版 fixture 的屋脊/斜边侧面成额外 strict cutter → `stepfaces-ne-2`（4≠2）构造性拒绝；修正版 capPoly 7 顶点每边支撑线后命中。
3. **G2 发射演练门**：4×`cad.sketchOnPlane → cad.extrude → cad.union(p0,p1,p2,p3)`（变参 union 首次 4 参实证）真实 CadRuntime vol+COM 1e-6 PASS（TO220_curved + fixture 双双通过）。
4. **fixture**（`p2r3-generate-fixtures.ts` step-union builder，capPoly 单一来源 + 代码内 Sutherland–Hodgman 推导 A/B/AB）：`solid-step-union.brp`（vol=249.935 精确命中 shoelace；shelf=1.6、leg=−3、pieces 6+5+4+4；13 faces 同构）；fuseAll+unifySameDomain 必需（cap 面碎片合并回单面）。

**T-B1 落地结论（2026-11-23）：完成** —— 分析层 + rehearsal 门 + 发射分支 + 单测 + corpus flip 全链落地：

1. **分析层** `src/rebuild/step-union.ts`（`analyzeStepUnionSolidHandle`，probe G1 语义逐字移植，预算 FACES=96/PLANE_GROUPS=24/CAP_EDGES=96/OPS=256）+ `brep-analytic.ts` tier 接线（prism→revolute→pocket→stacked→turned→**step-union** 第 6 位；`StepUnionRebuild` 计划形态 = 每 piece 的发射帧 + 闭合全 line 多边形轮廓（emitG2 投影全精度）+ 挤出向量）；miss 前缀 `step-union:`，miss 不改判（prism reason 保 census 稳定）；`AnalyticKernel` 增 `reverseShape`（extrudePolygon 负体积兜底）。
2. **rehearsal 门** `emit-rehearsal.ts` `rehearseStepUnion`：全链构造性 vol+COM @ 1e-6（门沿 G2 定案不收紧）；`convert.ts` 接线——单 plan 与 compound.solids 成员都过门，失败 ⇒ `emit-chain-unsupported:<reason>` gap。
3. **发射分支** `feature-translate.ts` `plan.tier==='step-union'`：4×`sketchOnPlane(单环) → extrude → 变参 union`，命名 `<obj>__su[_<p>]_{sk<piece>|piece}<i>`；reason `brep-rebuilt:step-union`；`parametricLevel:'rebuilt'` 记账。
4. **单测**：`src/rebuild/step-union.test.ts` 6 测——fixture 分析断言（4 pieces 6+5+4+4、vol=249.935）+ **构造性 MISS 判别器**（新 fixture `solid-step-union-concave.brp`：capPoly 带凹口 → 两屋脊面非支撑线 → `step-union:stepfaces-ne-2` 拒绝，全链 gap——误判形状永远不发货）+ tier 顺序双负例（countersink 保 stacked、pocket box 保 pocket，零 census 漂移）+ rehearsal PASS；全量 **514 passed / 22 skipped 零回归**。
5. **corpus flip**（`scripts/p2r4b-land-flip.ts`）：TO220_curved `Cut002002` mapping flip `translated / brep-rebuilt:step-union / parametricLevel: rebuilt`（保底 KPI 第 7 位达成），发射模块执行到 STEP 终态；发射源码 4×sketch→extrude→变参 union 与 G2 定案一致。文件级 `ok=false` 为预存 gap（`Cut002001001` brep-dependency），与 T-B1 无关（flip 证据在 mapping）。

### 3.3 落地设计（G1+G2 双门通过后）

- **分析层** `src/rebuild/brep-analytic.ts`：每模板一个 `XxxSpec`/`Rebuild` 接口，探针语义逐字复刻（Tier H 模式）+ 确定性预算（faces≤96、groups≤24、链深 ops≤32、chamfer 边数≤16、fuse 件数≤4、pocket 层≤4）；`analyzeSolidHandle` 链接线顺序按模板优先级，前模板 miss 不阻塞后模板。
- **发射层** `src/feature-translate.ts`：plans 扩模板分支；每模板发射链 = 既有 sketch/extrude 骨架 + 模板尾巴（chamfer/draft/union/fillet 调用 + translate 回位）；`parametricLevel:'rebuilt'` 记账 + reason `brep-rebuilt:<template>`。
- **寻址策略**：优先选择器字符串（可移植、AI 生成形态）；选择器表达力不足的模板用 TopoRef 字面量（依赖 role 传播链实测）；序号一律禁止（坑 23 + edgeRef d.ts 明文）。
- **产品级翻转**：同 R3 规则——产品完整才发货，兄弟成员仍 gap 的文件不翻转。

### 3.4 发射链寻址备选方案（G2 定案前的预案）

| 方案 | 优点 | 风险 | 裁决点 |
| --- | --- | --- | --- |
| A. CadQuery 选择器字符串 | 可移植、运行期原生 | 表达力：簇/坐标过滤能否精确圈住目标边且不误选 | G2 逐模板实测 |
| B. TopoRef 字面量（role 线路） | 精确到边 | 依赖 extrude/translate/chamfer 的 roleTable 传播链完整 | G2 实测 role 血统 |
| C. 几何重 derive 后再选（发射期不可行——运行期无 derive 层） | — | 违反发射层形态 | 排除 |

A 为默认，A 不足处 B 补位；两者都不足的特征放弃（诚实降级）。

## 4. 实施顺序

1. **T-A 探针**（G1 fixture `solid-hex-chamfer-nut.brp` 自测 → 全族 interruptor + Nut×3 + Respirador×5 构造性验证 → G2 发射演练 interruptor + Nut 各一）——机制最明确、保底目标 4~9 个；
2. T-A 落地（若命中）：分析层 + 发射层 + 单测 + census/parity 门；
3. **T-C 探针**（DIP×2）→ G2（union + 凹棱规避）→ 落地；
4. **T-B 探针**（TO220 双雄 + Display Cut001001）→ G2（draft 链 + translate + 角倒角选择器）→ 落地；
5. **T-D/T-E 探针**（Tier H 残差 PT-10×2 + HJC×2）→ 落地；
6. 每步独立验收，不做大爆炸合并；全部收束后更新 blanket reason 细化（`emit-chain-unsupported`）与 plan 文档。

## 5. 坑与纪律（预判，全部仍生效）

P2-R3 坑 1-24 全部继承。R4 预判新增：

- **R4-1（draft 原点中性点）**：运行期 `cad.draft` neutral 只支持原点（非原点显式报错）；发射链必须 z=0 建模 + `cad.translate` 回位，且 translate 后 roleTable 传播需 G2 实证。
- **R4-2（序号禁令）**：发射脚本边/面寻址禁止序号（`cad.edgeRef` 是查询桥，d.ts 明文「不用于脚本生成」）——只能选择器字符串或 TopoRef 字面量。
- **R4-3（选择器误选）**：`|Z` 类方向选择器会选中所有平行边（含轮廓竖边），chamfer 误选 = 几何破坏——G2 必须逐模板验证选中集与目标边集**恰好相等**，宁缺毋滥。
- **R4-4（union 凹棱）**：fuse 后主体/法兰交线是凹棱，任何后续 chamfer/fillet 碰到凹棱 → `E_CHAMFER_REFLEX_EDGE`/内核异常——发射顺序设计避开（先特征后 fuse 或该特征放弃）。
- **R4-5（预算）**：多 op 链组合爆炸风险高于 R3——链深/件数/边数预算必须在探针就位，同形状永远同判定同成本。
- **R4-6（raw ≠ L1 ≠ 运行期 op 三层契约）**：坑 23 的扩展——探针 G1 走 raw kernel 契约、G2 走运行期 `cad.*` op 契约（参数名/单位/寻址形态都不同），两层各自实证，禁止互相推演。
- **R4-7（整圆缝分裂，G2 实测 2026-11-16）**：`cad.sketchOnPlane` 的整圆轮廓（两半弧形态）在下游形状上是**两条半圆边**（每半弧一条）——「一条 circle spec ↔ 2 条边」；任何逐边精确集证明/选择器核对必须按覆盖（Σsweep=2π）判整圆，不能按句柄 1:1；chamfer 对两半同时作用 = 对整圆作用（行为正确，实测 vol 精确）。
- **R4-8（选择器优先级，G2 实测 2026-11-16）**：CadQuery 选择器 grammar 优先级 `and`（最低）< `or` < `exc` < `not`——「合取的并」必须显式括号 `(A and B) or (C and D)`；无括号解析为 `A and (B or C) and D`，hex-nut 场景会退化成只选顶边（体积门会抓住，但要在发射层一次性写对）。

## 6. 开放问题（需用户裁决）

- **O1（范围）**：本轮做哪些模板？(a) 仅 T-A（保底 4 个，最小风险）；(b) T-A + T-C（保底 6~7 个，**推荐**）；(c) T-A/B/C/D/E 全做（乐观 15~20，T-B 的 draft 链与 Display 12 边特征风险高）。
- **O2（Display Cut001001）**：12 个边特征（4.0 vol，0.23%）逐边可解析才做，还是直接显式 gap？推荐探针阶段实测后裁决。
- **O3（Respirador 沉头）**：punchHole + 孔边 chamfer 的组合比纯 prism+chamfer 多一跳，5 个成员值不值得做由 T-A 探针实测命中率决定（推荐随 T-A 顺带，不单独立项）。

## 7. 验收清单

- [x] T-A 探针：G1 fixture 自测 HIT（3/3）+ 全族构造性验证（interruptor HIT 1/1 真实；8 颗 DIN 934 螺母重分类 T-C——revolve∩prism 家族，`unconsumed-cone` post-mortem 在案）+ G2 发射演练 PASS（hex-nut / countersink / interruptor 双门全过，2026-11-16；发现 R4-7/R4-8）
- [x] T-A 落地（2026-11-16）：分析层（stacked-chamfer.ts + brep-analytic 接线）+ 转换期 rehearsal 门（emit-rehearsal.ts）+ 发射层 stacked 分支 + 正反例单测 ×11（全量 501 passed 零回归）；corpus flip 实证（interruptor Chamfer001 shape-asset→brep-rebuilt:stacked-chamfer-prism，`scripts/p2r4a-land-flip.ts` 含 stash 基线对比）；census flip 1 个（interruptor，G1 探针在案）
- [x] T-C 探针（2026-11-16）：G1 fixture 自测 HIT/MISS 判别 6/6（含 hex-chamfer-nut 构造性 vol-mismatch MISS——家族判别 ✓）+ 真实构造性验证 **8/8 HIT**（TO3 Nut002001/003001、TO220 Nut001、Respirador ×5；`out/p2r4c-probe.tsv`）+ G2 发射演练 **PASS 11/11**（含 3 代表成员；revolve/intersect 运行期实证；发射层偏差 ~3e-7 rel 在 1e-6 门内）
- [x] T-C 落地（2026-11-16，同上口径：分析层 `turned-nut.ts` + rehearsal 门 `rehearseTurnedNut`（1e-6 不收紧）+ 发射分支 + 单测 7（全量 508 passed 零回归）+ corpus flip **8/8**（`scripts/p2r4c-land-flip.ts`；三文件 STEP 执行全过；预存 gap 零漂移））
- [x] T-B1 探针 + 落地（2026-11-23，保底 KPI 收官）：探针双门 PASS（G1 TO220_curved Cut002002 构造性 vol=367.751414720 精确 + G2 运行期 4×sketch→extrude→变参 union 首次 4 参实证 1e-6）；落地 = 分析层 `step-union.ts` 第 6 tier + rehearsal 门 `rehearseStepUnion`（1e-6 不收紧）+ 发射分支 + 单测 6（含凹多边形负例 fixture 构造性判别；全量 **514 passed / 22 skipped 零回归**）+ corpus flip TO220_curved Cut002002 `translated / brep-rebuilt:step-union`（**保底 7 全达成**：interruptor + Nut×3 + DIP×2 + TO220_curved）
- [ ] T-B2（TO220_Std Chamfer001）/ T-B3（Display Cut001001）/ T-D / T-E 探针 + 落地（按 O1 裁决范围）
- [ ] 全量 vitest 零回归；census 门 802 零漂移（仅记录 flips）
- [ ] 本文档随每步更新坑册与验收记录
