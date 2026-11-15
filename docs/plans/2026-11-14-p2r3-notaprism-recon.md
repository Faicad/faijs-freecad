# P2-R3 — not-a-prism 248 桶侦察与攻坚方案

- 日期：2026-11-14
- 状态：R3a 已落地；Tier E 探针 0/18 不落地（§3.2）、Tier G 探针 0/22 不落地（§3.4）——「倒角」多实为模塑拔模（§5.13），tapered-loft 族假设整体证伪；R3c（Tier F fillet 48，双 op 链、机制复用 Tier E）进行中；R3e 待重定界
- 前置：P2-F1 prism 层、P2-R1 revolute 层、P2-R2 no-solid face 层 + gap 细化（9befb56 + e43631c）已落地并验收
- 归属：faijs-freecad（`src/rebuild/brep-analytic.ts` + `src/feature-translate.ts`），涉及 fcstd-port（parity 验收）

## 0. 需求来源

> P2-R2 方案（`2026-11-14-p2r2-nosolid-face-shell-wire.md`）：「no-solid 之后的下一大桶是 not-a-prism 248，不在本方案范围（下轮 P2-R3）。」

> 用户：「按照你的计划推进」（P2-R3 侦察：not-a-prism 248 文件级 census → 桶分析 → 本方案）。

## 1. 目标与 KPI

not-a-prism 248 桶（单实体 Part::Feature 冻结形状，prism 与 revolute 两条构造性走查都拒绝）：

1. **可解析重建的族**以新构造层落地（L2 `rebuilt` + `parametricLevel: 'rebuilt'`），parity pass 计数提升且零回归；
2. **不可重建的族**细化为机器可读显式 gap reason（泛化 `not-a-prism` 对可判定子类消失）；
3. 全部判定转换期静态完成，构造性验证 1e-6 相对容差，误判形状永远不得发货。

## 2. 侦察方法与数据（2026-11-14 实测）

三层探针，全部入库（`scripts/p2r3-*.ts`），数据落 `out/p2r3-*.tsv`（gitignore，脚本可复现）：

| 探针 | 内容 | 产出 |
|---|---|---|
| `p2f1-partfeature-tier-census.ts`（全量复跑） | 新引擎下的全语料 tier 分布 | 802 形状；not-a-prism 248 确认为下一大桶 |
| `p2r3-notaprism-census.ts` | 248 形状的曲面/曲线构成直方图 | 27 个构成桶 TSV（`plane` 45、`cylinder+plane` 53、`bspline` 33 为前三） |
| `p2r3-notaprism-probe.ts` | 构造性候选探针：cap 对（最大平行平面 pair）、逐面方位（墙/斜面）、圆柱/圆锥轴向（法向导出）、cap 轮廓曲线、轴共线判定 → 8 个候选族 | 248 行 family TSV |
| `p2r3-recon-spotcheck.ts` | 定点验证：Foot STL solid 全三角签名；RB57 revolution 面的边曲线身份 | 见 §2.2 |

### 2.1 八个候选族（248 全覆盖）

| 族 | 数量 | 构成签名（实测样本） | 构造性候选 | 运行期 op（faijs 已有） |
|---|---|---|---|---|
| spline-surface | 85 | ≥1 个 bspline/bezier 面（MK8 Sweep、电源 bspline 块、水龙头） | **不可**（Tier D：无解析参数） | —（待 faijs bspline/sweep 模型） |
| edge-blend-fillet | 48 | cap 对 + 圆柱轴向 ⟂ cap 法向（SFR25 弯丝、SK13 散热器、电源 010/011 前段） | prism + fillet（切向圆柱族）/ 部分为 sweep | `cad.fillet` / `cad.sweep` |
| chamfered-prism | 45 | 全平面 + 斜面；**其中 36 = Foot STL 导入 solid**（`*_solid` 18 全三角 / `_solid001` 18 四边合并，见 §2.2），真倒角多面体仅 9 | `*_solid` 18 → solid-tessellation-import；`_solid001` 18 无安全静态判据（留 blanket）；9 → pad + chamfer | `cad.chamfer` |
| chamfered+blended | 26 | 斜面 + ⟂ 圆柱（蘑菇头按钮 plane+cyl+torus+cone+sphere、电源 011） | pad + chamfer + fillet 组合或部分回转 | 组合 |
| revolve-variant | 19 | 全部圆柱/圆锥轴平行（HJC_040 阶梯孔壳体、Piher 电位器、LMK10luu） | 阶梯孔 ⇒ prism + punch-hole 序列；部分回转 ⇒ `cad.revolve` | `cad.punchHole` / `cad.revolve` |
| tapered-loft | 15 | 平行 cap 对面积不等（欧标托盘块、柜体、电池盖） | `cad.loft` 两截面 | `cad.loft` |
| prism-lookalike | 9 | prism + 圆锥环（countersink/螺纹孔：Nut002001 cone×16、Respirador 013-018） | pad + 孔边 chamfer / punch | `cad.chamfer` / `cad.punchHole` |
| general-polyhedron | 1 | RB57 Revolve001：revolution 面×24，边 = circle×48 + **bspline×24** | **不可**（spline 级回转体） | — |

### 2.2 定点验证结论

- **Foot STL solid**（`Foot_P____100001_solid` 实测）：556 面 = 556 平面 = **556 全三角**——与 P2-R2 的三角壳（no-solid 分支 `tessellation-import` 判据）同一签名，solid 形态。全平面全三角 solid ⇒ `solid-tessellation-import`，规则零新造。
- **Foot `_solid001` 双生（R3a 实施期新发现）**：同为 STL 导入 solid，但平面片被**合并**——`Foot_P____32001_solid001` 实测 136 面全平面，其中 128 个四边面 + 58/62/74/78 边大多边形面，仅 2 个三角。**全三角签名不命中**，且不存在能安全区分「合并 STL 导入」与「手工建模多面体」的静态判据 ⇒ 正确留在 blanket `not-a-prism`（诚实 gap，不做启发式猜测）。全语料 census 实证：`*_solid` 18 命中细分，`_solid001` 18 留 blanket（Foot 两目录各半）。
- **RB57 Revolve001**：24 个 revolution 曲面 + bspline 边——bspline 母线回转体，spline 级，Tier D（revolute 层拒绝正确：无平面法向 ⇒ 无轴候选，且母线非解析）。
- **圆锥轴向探针坑（本轮新坑）**：cone 法向含轴向常量分量（`dot(n, axis) = sinα`），「全法向 ⟂ 轴」校验只对 cylinder 成立；正确导出 = `cross(n_θ1, n_θ2) ∥ axis` + **常量校验**（不是零校验）。且 cylinder/cone 法向不随母线参数 v 变化（v-不变性），基于法向差分的推导全部退化为零向量——只能用叉积式。已修正在 probe 脚本。

### 2.3 口径说明

- 248 是**真实管线的构造性拒绝集**（`analyzePartFeatureBrp` 产物），不是近似抽样。
- 八族是**侦察启发式标签**，不是管线 verdict；每族的具体成员构成异质（如 edge-blend-fillet 里混有 sweep 弯丝与真 fillet），实施时以逐形状构造性验证为准，验证不过 ⇒ 显式 gap。
- 多实体连带收益：`solid-count:N` gap（2..89 共 66 形状）中有成员是 not-a-prism 族；族落地后 compound 走查自动受益（`analyzePartFeatureBrp` 对 compound 逐 solid 验证），不计入 248。
- faijs 运行期 op 齐备性已核实：`cad.chamfer`（equal 距离）、`cad.fillet`（radius）、`cad.loft`（ruled）、`cad.punchHole`、`cad.sweep`、`cad.revolve` 均在 api 命名空间；转换期构造性验证所需内核原语 `kernel.chamfer(solid, edges, distance)` / `kernel.fillet(solid, edges, radius)` 已在 faijs brep 引擎接口（primitives.d.ts:122/129），occt-kernel wasm 侧暴露待实施期核实。

## 3. 分层设计（全部静态判定：转换期内核走查 → 分桶 → 逐桶发射或显式 gap）

### 3.1 R3a — gap reason 细化（零构造，纯分类，~122 形状重分类）

`analyzeSolidHandle` 的 prism+revolute 双拒绝分支，按构成静态细化（P2-R2 同款纪律）：

1. 任一面 `bspline/bezier` ⇒ `not-a-prism:spline-surface`（实测 85）。
2. 全平面且每面恰好 3 边（全三角 solid）⇒ `not-a-prism:solid-tessellation-import`（实测 18 = Foot `*_solid`；`_solid001` 四边合并双生不命中，留 blanket，见 §2.2）。
3. `revolution` 曲面类型且边含 bspline ⇒ `not-a-prism:revolution-surface`（实测 1 RB57）。
4. 其余（实测 144 = 预估 126 + `_solid001` 18）保留 `not-a-prism`（构造层候选，见 3.2-3.5；逐族落地时再细化）。

census 稳定性：`p2f1-partfeature-tier-census.ts` 桶键改前缀匹配（`not-a-prism*`），总桶数不变。

### 3.2 R3b — Tier E：chamfered prism（pad + chamfer，真倒角多面体 9 + prism-lookalike 9）

**探针结论（2026-11-15 实测）：0/18，不落地。** 机制正确（自测 fixture：顶边 d=2 倒角盒 4/4 边命中，体积+质心 1e-6），但语料 18 个侦察成员**没有一个**是单 pad + 远端面边等距倒角。逐类失配（`scripts/p2r3-tiere-probe.ts`，数据 `out/p2r3-tiere-probe.tsv`）：

| 失配类 | 成员 | 实测几何 |
|---|---|---|
| 模塑拔模体 | TO220_Std Chamfer001、TO220_curved Cut002002、DIP14/16 Pocket001、Display×2（待核） | 斜面是**拔模角**（TO220 侧面 79°/DIP x 侧 12°、y 侧 6° 模塑拔模），非 45° 等距倒角；多带阶梯顶面（DIP z=3.5/3.8） |
| 阶梯板 | interruptor Chamfer001 | 双 z 层（3.5/7.1）+ 真 45° 顶边倒角 ×4——倒角是真的，但基体是双层 pad（单 pad+chamfer 不够，需 pad+pad+chamfer） |
| 铅脚成型体 | TO92/TO92_3.81 Cut001 | plane×5+cone×2+sphere+cylinder——非倒角族 |
| 螺纹拟态 | Nut002001/Nut003001/Nut001 | cone×16 螺纹环，非倒角 |
| 六角+轴向锥 | Respirador Part__Feature013-018 | 六角棱柱（侧法向 60° 间隔）+ 轴向 cylinder+cone 特征，多 op 组合 |
| 无 cap 对 | R_Adj_H_PIHER Pocket001001 | cylinder+plane×19，阶梯孔壳体（R3e 类） |

判据（v1 探针实现，留作未来参考）：cap 对 → extrude → 远端面边（线/圆）匹配最近平行斜面交线（等距双平面交叉校验）或同心锥孔圆 → 按宽分组顺序 `kernel.chamfer`（每步几何再推导边柄）→ volume+COM 1e-6。边柄跨查询不稳定、`kernel.chamfer` 失败**抛 OcctError 而非返回空**（须 try/catch）。

**后续方向（重定界，待下轮裁决）**：拔模体 = 双截面 ruled loft（与 R3d tapered-loft 15 同族，drafted pad 本质是 cap 轮廓的缩放/偏移 loft）；阶梯板 = 多 pad 栈 + 每层倒角。两者都超出 Tier E 单 op 范围。

### 3.3 R3c — Tier F：prism + fillet（edge-blend 族中切向圆柱子集）—— 探针完成，**0/48 不落地**

设计（v2 机制）：cap 对（反平行 plane，允许 cap 轮廓自带圆角）→ `kernel.extrude` → far 横棱类切向圆柱（轴向 ∥ 边、距远端面 = 距邻侧面 = r、edgeDist = r√2）与 vert 纵棱类（轴向 ∥ 边、切两邻侧面 r+r、edgeDist = r√2）匹配 → 半径分组（≤3 组全排列、>3 组降序）→ 逐组 `kernel.fillet` → vol/COM 1e-6 裁决。cap 边 fillet 显式出界（cap 面已收缩，无法重建 fillet 前轮廓）；纵棱圆角若在 cap 轮廓上则被 prism extrude 自动吸收（contour-riding），无需显式 op；torus/sphere 顶点补角由 fillet 传播覆盖。

**探针结论（2026-11-15，`scripts/p2r3-tierf-probe.ts`，`out/p2r3-tierf-probe.tsv`）**：语料 0/48。机制经双已知答案自测验证正确（`solid-fillet-top-box.brp` 4 顶边 r=2：HIT vol 968.73；`solid-fillet-mixed-box.brp` 单 call 顶+纵 8 边 r=1.5：HIT，纵棱骑轮廓 + 球角传播精确）——miss 全部诚实归因：

| miss 桶（计数） | 成员 | 定性 |
| --- | --- | --- |
| no-cap-pair 9 | SFR25×6/RB57/DO35/DO41 弯丝 sweeps | 圆导线弯折体（cyl3+torus2+plane2），无 cap 对 |
| no-fillet-match 37 | MIT e Vent 042-092×11（定点抽查 Feature042：壁厚 4.8 风管法兰薄壁件，r=3.57 圆柱是圆角矩形截面拐角非 fillet）；MKT_3steps（定点抽查：r=0.32 多轴向圆柱 = 弯折引脚，非切平面圆角）；corner-blocks×2（ISO 铸件：cyl18+sphere6+torus2）；interruptor×3、T-slot×3、SK09/SK13/TO220（含 extrusion×26 曲面 = swept profile，非 fillet）、Waterproof_case×2、Switching PS（198 面）、Respirador Feature009（torus27+cyl52 轮毂）、SK8、CO21×2（径向卷边 torus+cone）、BridgeRectifier（45° 折弯插脚）等 | 圆角来自 sketch 轮廓/风管截面/卷边/铸件/弯丝，非 prism+fillet op 复合体 |
| vol-mismatch 2 | Frax3D×2（r=0.5×2 部分匹配但 6/8 specs 未匹配，vol 差 1.8%~4×） | 叶轮/壳体，切向匹配为巧合，vol 门正确拒绝 |

**教训**：族标签第三次证伪（Tier E 0/18、Tier G 0/22 之后）。「切向圆柱」启发式与 Part::Fillet op 无因果——sketch 层圆角轮廓（cap 仍全等 → 本就走 prism 层）、风管截面圆角、径向卷边、铸件铸造圆角都产生切向圆柱；语料中零成员是 prism+fillet 双 op 复合体。P2-R3 单 op 层挖掘至此三条路全部证伪，blanket 剩余可达路径只有多 op 链重建（G3 emit-chain recon 级工程），超出本轮范围。

### 3.4 R3d — Tier G：loft（tapered-loft 15）—— 探针完成，**0/22 不落地**

两平行 cap 面积不等 + 侧面全 plane/ruled：双 `cad.sketchOnPlane` 截面 + `cad.loft`。构造性验证：`kernel.loft` volume/COM 1e-6。

**探针结论（2026-11-15，`scripts/p2r3-tierg-probe.ts`，`out/p2r3-tierg-probe.tsv`）**：主目标 tapered-loft 15 全失 + 附测拔模体 7 全失（合计 0/22）。机制经已知答案自测验证正确（`solid-spline-surface.brp` 双矩形截面 ruled loft：HIT，d=5，vol+COM 1e-6）——miss 全部是诚实否定：

| 成员 | miss 原因 | 定性 |
| --- | --- | --- |
| euro-palette Component033/079/081_solid（planex66~138） | vol-mismatch（1240 vs 45627 等，差 4~37×） | 带凹槽/钉孔的复杂托盘支架，非双截面体 |
| Generic___Cabinet（planex11） | vol-mismatch（1470422177 vs 1523931404，差 3.5%） | 柜体带台阶/切角特征，非纯 loft |
| MK8 Chamfer001（planex34+cylinderx20） | cap-wires A=6/B=1 | 散热器块体，cap 被圆柱孔碎裂 |
| R6_bat Cut004001 / Respirador Feature006-008（含 torus） | cap-wires A=2/B=2 | cap 带孔（双 wire），v1 显式出界 |
| DO35 Common001/Cut001（revolutionx1） | vol-mismatch | cylinder+revolution 二极管体，非 loft |
| SK431_2 Pocket001 / SK8 Pocket001 / male-pin Pocket002 | vol-mismatch（差 1.3~3×） | 型材散热片/切槽体，多 op |
| LED_holder Common（conex8） | cap-fragmented | cap 融合不回单面 |
| 拔模体 7（TO220×2/DIP×2/Display×2/interruptor） | vol-mismatch（阶梯顶/斜顶，d=4.1~8.7） | 与 §3.2 同因：多 pad 链，单 op 覆盖不了 |

**教训**：侦察族「tapered-loft」标签的假设（平行 cap 对面积不等 ⇒ 可双截面 loft 重建）被整体证伪——cap 不等只是「非 prism」的判据，不构成「可 loft」的证据；族内成员（托盘支架、散热器、二极管体）实为多 op 复杂体。P2-R3 单 op 层挖掘至此两条路证伪（Tier E 0/18、Tier G 0/22）。


### 3.5 R3e — Tier H：prism + pocket cut（revolve-variant 19）—— 探针完成，**6/19，落地完成**

HJC_040 类阶梯孔壳体：prism 层 cap extrude 因阶梯孔失败 ⇒ 识别阶梯圆柱族（轴 ∥、半径分段）⇒ prism + `cad.punchHole` 序列。构造性验证逐 op。部分回转（cap 对缺失但轴对称）⇒ 截面 + `cad.revolve`（角度 < 2π）。命中不了的成员留在 `not-a-prism`。

**探针结论（2026-11-15，`scripts/p2r3-tierh-probe.ts` + `scripts/p2r3-tierh-recon.ts`，`out/p2r3-tierh-probe.tsv`）**：**6/19 命中** —— P2-R3 四个探针里第一个正命中 tier（E 0/18、G 0/22、F 0/48 之后）。机制（双 op 纪律内：extrude + cut，运行期 `cad.cut`/`cad.subtract` 实测存在）：cap 对 → 底轮廓 prism extrude（vol ≥ target 预滤，pocket 只删料）→ 内部 ∥ cap 的 shelf 面（0 < s < d 严格居间）即 pocket 底面，其轮廓就是槽轮廓 → tool = shelf 面沿开口方向 extrude（depth = d−s 或 s）→ 逐 `kernel.cut` → vol/COM 1e-6。自测 `solid-pocket-box.brp`（10×10×4 盒顶切 r=1.5 圆角槽深 1.5，vol 380.3971）HIT。

| 结果（计数） | 成员 | 定性 |
| --- | --- | --- |
| **HIT 6** | HJC_040 Assembly Common001/002/003 + Insert_GND/Insert_phase_neutral Common001（各 cuts=1，双 op）+ Switching power supply Part__Feature009（cuts=3） | HJC_040 插片/端子板族：成形轮廓 prism + 单圆角槽 pocket；插片族 recon 定点手验：111.18×2 − 19.14×1 = 203.22 ≈ 203.228（shelf 面积精确 = cap 面积差） |
| MISS no-cap-pair 7 | DaggerPod、PT-10 Cut001×2、TO18 Pad003、interruptor Offset001、Respirador×2 | 无反平行 cap 对（外壳/罐体/薄壁 Offset 体/电位器壳） |
| MISS vol-mismatch 6 | PT-10 Fillet001001×2（7 pockets，filleted pocket 槽口收缩 shelf 面更大 → 过切）、TO39（revolution 面）、LMK10luu（圆柱外壁主导）、HJC Assembly Common + Body Common001001（3 pockets，含 boss 上升料 → 过切） | 诚实失配：pocket 边圆角 / boss 上升 / 圆柱外壁超出双 op 范围 |

**落地裁决**：命中率 6/19 且 5 成员为纯双 op —— 落地（`PocketPrismRebuild` 分析层 + `feature-translate` 发射 sketchOnPlane+extrude+cut 链 + pocket-box 单测 + census/parity 门）。产品级翻转受「产品完整才发货」规则约束：HJC_040 Assembly/Common 兄弟成员仍 gap 的文件不翻转，Insert_GND 等单成员文件视其余对象健康度而定。

**落地实施记录（2026-11-15）**：

- **分析层** `src/rebuild/brep-analytic.ts`：`PocketCutSpec`/`PocketPrismRebuild` 接口；`analyzeSolidHandle` 链接线（prism→revolute→pocket→refineNotAPrism，miss 不贡献新 verdict、census 稳定）；`analyzePocketPrismSolidHandle`（探针语义逐字复刻：反平行组对 → 底轮廓候选面按面积降序逐一 extrude（vol≥target 预滤）→ 内部 shelf 面（∥ cap、0<s<d 严格居间）→ 逐 `kernel.cut` → vol/COM 1e-6；handle 生命周期 releaseCur/finally 纪律）。
- **发射层** `src/feature-translate.ts`：`plans` 三元条件加 `'pocket-prism'`；per-plan 分支发射 cap sketch+extrude（`__pbase`）+ 逐 pocket sketch+extrude+`cad.subtract` 链（仅最后 cut 出 solidVar，修变量冲突）；reason `brep-rebuilt:pocket-prism`。
- **落地期两 bug（§5.17/§5.18）**：capContours 首边整圆建帧退化（009 vol/COM 已匹配仍 contourGap）——修复为两阶段候选 run 建帧；布尔链无界（010 40s / 012 209s）——修复为确定性预算（faces≤96 / groups≤24 / shelf≤8 / ops≤512）。修复后 6 命中全部复验（009 2855ms / HJC Assembly Common001-003 / Insert_GND / Insert_phase_neutral）。
- **测试**：`brep-analytic.test.ts` Tier H 块 3 测试（pocket-box 正例 + fillet-top/chamfer 负例），26/26；`feature-translate.test.ts` pocket-prism 发射测试（5 calls：sketch/extrude/sketch/extrude/subtract + 变量命名 + RADIAN），136/136；全量 487 passed/22 skipped 零回归。

**验收记录（2026-11-15）**：

- **census 门**（`scripts/p2f1-partfeature-tier-census.ts --dump out/p2f1-census-tierh.tsv`，802 形状；逐行 diff 工具 `scripts/p2r3-diff-census.ts` vs 基线 `out/p2r3-tier-census.tsv`）：**793 same + 9 flips，802=802 零漂移**——9 flips 全部 `gap:not-a-prism → pocket-prism`（探针 6 命中 + census 全量发现 3 个新命中：`parametric_male-pin-right-angle` Pocket002 / `SK431_2` Pocket001 / `Generic kitchenette cabinet`）；blanket 144→135，其余桶零变动。
- **parity 三锚点零回归**（Tier H tgz）：flips4 44/0/6、p0-4 23/9、people 13/13（`--include-2d`）。
- **定向 Tier H parity 首轮**（4 文件）：4/4 not-shipped——阻塞不在 Tier H 本身，全部是既有 L3 shape-asset（见 MultiCommon 延伸）。

**MultiCommon 延伸（2026-11-15，验收期发现）**：Insert_GND/Insert_phase_neutral 定向 parity 的**唯一** gap 是 `cad.import_brep (asset PartShape6)` = `Part::MultiCommon Common`——布尔 common 的冻结结果，类型非 `Part::Feature` 不入 rebuild map → shape-asset L3 → 纯度门拒整产品。内核构造性验证其冻结形状本身是 pocket-prism（256ms）→ 接线扩展：`convert.ts` p2f1Targets 与 `feature-translate.ts` 发射分支的类型条件加 `Part::MultiCommon`（同一 map、同一分支、同一 L2 `rebuilt` 记账，单测镜像覆盖）。语料扫描（`scripts/p2r3h-family-scan.ts`，2706 文件）：MultiCommon 17 文件；flips4/p0-4/people 三锚点**零交集**（flips4 仅 1 文件含 `Part::Cut`，不受本改动影响）→ 锚点零回归结论无需重跑。预期 2 文件产品级 ship（Insert_GND、Insert_phase_neutral）；Assembly 仍被 Compound001（solid-count:4）+ PartShape/PartShape5 资产阻塞、Switching power supply 仍被 loft 截面资产阻塞（spline 族，Tier D 维持）。

**MultiCommon 终局（2026-11-15，tierh4 验收 PASS）**：rebuild 接线后产品侧暴露两层新问题，最终以**语义布尔优先**收束：

- **tierh2（rebuild-only）**：s002/s003 首次 ship 并 run，但 parity FAIL `solids(2vs3)` volume/area——truth root 规则是文档引用图（Common 的 Shapes `<Link>` 引用 Pad/Pocket → 两者被 truth 排除，roots=[Common, Common001]），product 的平铺根扫描是代码引用图（自包含 rebuild 不消费任何 var → Pocket 被 sweep 成 assembly 成员，多一份 prong，vol 609.684 vs truth 406.456，恰差一份 Pocket 203.228）。修复一：`CadCall.docConsumes`（bookkeeping-only，不渲染）——rebuild 分支收集对象全部 Link 值附到结果 call，`codegen.ts` 平铺扫描并入 consumed 集。
- **tierh3（docConsumes）**：members 修正为 [Common, Common001] ✓，但 faijs 运行期导出约定是「一切未消费顶层 var 各导出为独立终端 step」——被 docConsumes 排除出 members 的 Pocket 反而泄漏为独立终端 `out.step_0_Pocket.step`，parity 仍 FAIL。object 级 DCE 方案被否：people 锚点 `--include-2d` 依赖「未消费 profile 泄漏为 2D 终端」这一现状，DCE 回归面大。
- **tierh4（cad.intersect，终局）**：查证 faijs 运行期 `cad.intersect` 存在（`api/boolean.js` union/subtract/intersect 三薄函数，`api-namespace.js` 同表导出，多输入）→ MultiCommon 翻译改为**语义优先**：`Shapes` 成员全部可解析时发射 `cad.intersect(members…)`（L1 参数化布尔，成员被代码消费——无泄漏、无 DCE 需求），rebuild 降为成员不可解析时的 fallback；docConsumes 保留作 sweep 防线（防御 rebuild fallback 路径的部分解析泄漏面）。**验收：`out/parity-p2r3h-tierh4` pass 2 / fail 0**——Insert_GND vol 406.45598607 vs truth 406.45598618（相对差 ~2.6e-10）、Insert_phase_neutral vol 368.85628646 vs 368.85628436（~5.7e-9），solids 2=2，单终端 `out.step`（泄漏消失），远优于 1e-5 容差；s000/s001 维持既有 L3 阻塞（loft 截面 / Compound001+PartShape 资产，与本轮无关）。

### 3.6 Tier D 维持：spline-surface 85 + revolution-surface 1

显式 KNOWN-GAP（R3a 细化 reason），待 faijs bspline/sweep 段模型立项后重判。与 P2-R2 Tier D 同一语义：网格/扫掠转换产物无解析参数，绝不近似。

### 3.7 Tier I — prism + draft（模塑拔模，Tier E 18 复攻）—— 探针完成，**0/18 不落地**

Tier E 证伪 chamfer 时实测同一批 18 成员携带模塑拔模角（DIP x 侧 12°/y 侧 6°、TO220 侧面 10-15°、阶梯顶 z=3.5/3.8）。Tier I 探针验证「prism + draft（+ shelf cut）」读法：反平行 cap 对 → 底轮廓 prism extrude（vol ≥ target·(1−1e-6) 预滤）→ 逐平面侧面 `kernel.draft` 拔到冻结目标平面组 → 内部 shelf 面 cut（Tier H 机制，draft 后切保证槽壁竖直）→ vol/COM 1e-6。

**机制关键决策**：

- **per-face 有符号拔模角（无枚举）**：目标面须落在冻结平面组 g 上，n(φ)=np·cosφ+u·sinφ=g.n ⇒ **φ = atan2(dot(g.n,u), dot(g.n,np))**。raw 内核 +φ 把面法向朝 pull u 倾斜（fixture 四面 +3° 实证钉死）。全局 sign ±1 枚举被废：TO220_curved 目标 vol 367.75 恰在 sign=+1 的 304.1 与 sign=−1 的 383.3 之间——模塑件混合内外拔模，全局符号不存在。|φ|<0.05° 竖直跳过；**|φ|>30° 跳过**（45°/32° 是倒角/loft 误读，v1 范围 = 模塑拔模）。
- **neutral edge 中点匹配**：prism 侧面与 base 平面交线（neutral edge）**中点** m → 目标系 mt=m+k0·u → 匹配含 mt 的冻结平面组（排除 base/far 及任何 cap 平行组 |dot(g.n,u)|>1−1e-9，容差 1e-6，最大面积组优先）。中点在拔模面上唯一（hinge），相邻 hinge 只在角上相遇。
- **平移技巧**：prism 平移 −k0·u 使 base 平面过原点（raw hinge = face ∩ 过原点 ⟂ pull 平面）→ 逐面 draft（handle 按平面方程几何重 derive）→ 平移回。侧面 ⟂ cap ⇒ 平移不改侧面平面方程。
- **预算**：faces ≤ 96、groups ≤ 24、draft cands ≤ 8、shelf levels ≤ 2。

**自测双 fixture HIT**（`scripts/p2r3-generate-fixtures.ts` 构造）：`solid-drafted-box.brp`（四面 +3°，vol 898.84654 = 解析式 1000−2000t+(4000/3)t²，t=tan3°）cands=4；`solid-drafted-pocket-box.brp`（四面 +3° + 顶面圆角槽 pocket，槽面积 6+2.25π，vol 800.83217）cands=4/cuts=1——机制正确。

**探针结论（2026-11-15，`scripts/p2r3-tieri-probe.ts`，`out/p2r3-tieri-probe.tsv`）：0/18**。miss 全部是诚实否定：

| miss 分型 | 计数 | 成员（best pVol/target 或 vol 对比） | 定性 |
| --- | --- | --- | --- |
| prism-too-small | 13 | SK88 Nut002001/Nut003001、SK09 Nut001（0.790）、DIP14/16 Pocket001（0.933）、R_Adj_H_PIHER Pocket001001（0.408）、TO92×2（0.927）、Respirador Feature013/015-018（~0.818） | 最宽截面非 cap 面：六角倒角锥/球顶/沉头锥——最大截面是 mid-body 虚截面，无 cap 面覆盖；DIP 引脚法兰（~7% vol）在体底棱柱外，需 fuse |
| vol-mismatch | 4 | TO220_Std Chamfer001（342.95 vs 366.86）、TO220_curved Cut002002（362.78 vs 367.75）、Display Cut001001（1733.91 vs 1729.90）、interruptor Chamfer001（11.9 vs 11.666） | 多特征复合：角倒角+台阶+tab、12 边特征（4.0 vol，0.23%）、真 45° 倒角（0.234 vol）——draft 之外还需 chamfer/step op |
| too-many-faces | 1 | Display Cut001003_solid（127 faces） | 预算拒绝 |

**教训**：18 成员全部是模塑多特征体（draft+chamfer+step+引脚法兰复合），extrude+draft+cut 三 op 内零命中；最接近的 TO220_curved 侧面路径差 1.4%（缺角倒角），draft+chamfer 复合发射链理论上可达但无成员可单靠 draft 达标——复合链属「已知明确缺失的多 op 发射链重判」范畴，与本层证伪不矛盾。tierg SECONDARY 7（拔模体附测）为同一 18 的子集，Tier G/Tier I 双重证伪。P2-R3 探针总格局：**E 0/18、F 0/48、G 0/22、I 0/18 证伪，H 6/19 落地**；blanket 桶维持。

## 4. 实施顺序（建议，待 O1 裁决）

1. **R3a** reason 细化 + census 脚本前缀匹配 + 单测（正反例：Foot solid / spline solid / RB57 / 保留桶）——量小、零构造风险。
2. **R3b** Tier E 倒角层：先写命中率探针（9+9 成员构造性验证通过率），通过率高则全量落地。
3. parity 验收：新层定向复测（DIP14/16、TO220、Respirador、Nut 文件）+ flips4 44/0/6、P0-4 23/9、People 13/13 三锚点零回归。
4. R3c/R3d/R3e 视 R3b 验收结果排期（每层独立验收，不做大爆炸合并）。
5. 侦察脚本 `scripts/p2r3-notaprism-census.ts` / `p2r3-notaprism-probe.ts` / `p2r3-recon-spotcheck.ts` 随 R3a 提交入库。

## 5. 坑与纪律（全部仍生效，新增两条）

P2-R2 §5 全部教训继承（运行期尝试禁令、L3 非法、overlay 降级、冻结路径顺序、census 口径坑等）。本轮新增：

11. **圆锥轴向探针**：cone 法向含轴向常量分量 + cylinder/cone 法向 v-不变——轴向导出只能叉积式 + 常量校验（§2.2）。
12. **族标签 ≠ verdict**：侦察族是启发式（edge-blend-fillet 混 sweep 弯丝与真 fillet）；实施层只认逐形状构造性验证，命中率探针先行。
13. **「倒角」标签大半是模塑拔模（Tier E 探针实证）**：TO220/DIP/Display 等电子件模塑体的斜面是 6-12° 拔模角（模塑脱模斜度），不是 45° 等距倒角；真 45° 倒角只出现在阶梯板（interruptor）上。族启发式只看「有斜面」不够——必须看斜面与 cap/侧面的等距关系（探针的双平面交叉校验正是为此）。
14. **occt-wasm 内核行为**：`kernel.chamfer` 失败抛 `OcctError`（CONSTRUCTION_FAILED）而非返回空值，转换期构造性尝试必须 try/catch；边柄跨 `getSubShapes` 查询不稳定（重申），每次 chamfer 后须几何再推导。
15. **相邻等径 fillet 交线是椭圆弧非圆**（Tier F 探针实证）：边层圆识别拿不到柱面参数，柱面轴/半径必须从曲面参数解——同 v 不同 u 采样 `r = |p1−p2|/|n1−n2|`、轴点 `A = p1 − r·n1`（`pointOnSurface(face,u,v)` 契约）。
16. **「切向圆柱」启发式与 fillet op 无因果**（Tier F 探针实证）：sketch 圆角轮廓（cap 全等 → prism 层已覆盖）、风管截面圆角、卷边、铸件圆角、弯丝都产生切向圆柱；语料 0/48 是 prism+fillet op 复合体。附：探针脚本内层 `const groups` 遮蔽外层平面组触发 TDZ `ReferenceError`——嵌套作用域同名遮蔽是探针脚本高频坑。
17. **capContours 首边建帧退化**（Tier H 落地实证，`Switching power supply` `Part__Feature009`）：轮廓投影帧不能取自首边 start→end——整圆首边（圆孔槽底）p0===p1 逐比特相等（OCCT 参数求值），run 长度恰为 0 → `cap-frame-undetermined`，vol/COM 已匹配的 orientation 仍被拒。**探针只做构造验证、不提发射轮廓——探针 HIT ≠ 发射链可行**，落地必须复验 6 命中。修复：两阶段提取（先收集边数据，再按序尝试候选 run：线/弧 p1−p0、整圆四分之一点 run，第一个可归一化者建帧）。
18. **构造性验证链无界**（Tier H 落地实证）：pair×orientation×candidate×shelf 布尔链在语料病理形状上无界——实测 `Part__Feature010` 198 faces / 52 plane groups / 612 反平行对 / sumPockets 7586 → 单形状 40s+，`Part__Feature012` 209s；探针 19 形状全小（≤28 faces），**探针通过 ≠ 全语料成本可接受**。修复：确定性预算（faces ≤ 96、groups ≤ 24、per-orientation shelf ≤ 8、全局 extrude+cut 预算 512）——同形状永远同判定同成本，铁律兼容（转换期静态决策，非运行期自适应）。
19. **`npm pack` 无 prepack + 同名 tgz 重装的 lock integrity 缓存**（Tier H 验收双重踩坑）：`npm pack` 不触发 build（本仓无 prepack 脚本）——pack 出的 tgz 可能是**旧 dist**；同名 tgz 重装时 `npm install <path>` 因 lock integrity 缓存**静默不刷新** node_modules。纪律：pack 前必须 `npm run build`；重装必须先 `Remove-Item node_modules/<pkg>` 再 install；装后必须抽查新代码标记 + faijs overlay 完好（0.46.3 + dropSubsumed 在）。
20. **类型外形状载体是隐形 ship 阻塞**（Tier H 验收实证）：文件级 parity not-shipped 的归因必须到**对象+资产**粒度——Insert 两文件 Tier H 命中后首轮定向 parity 仍 4/4 not-shipped，真阻塞是 `Part::MultiCommon`（类型在 rebuild wiring 之外，冻结布尔结果走 shape-asset L3）。语料类型扫描（family-scan）应作为新 tier 接线的标准前置侦察。
21. **同名 tgz 内容变更后 npm 从 cache 按 lock integrity 回退旧包**（MultiCommon 终局实证，坑 19 的强化）：`Remove-Item node_modules/<pkg>` + `npm install` 在「同名 tgz 重 pack 且内容已变」时**不够**——lock 里的 integrity 指向旧 tarball，npm 从本地 cache 恢复旧内容（文件时间戳是新的，内容是旧的，极易误判已刷新）。纪律：重装必须显式 `npm install <tgz 路径>` 刷新 lock integrity；装后必须抽查**新代码标记**（本轮 `cad.intersect` 字面量在 dist 里搜得到才算数），时间戳不算证据。
22. **运行期导出约定：一切未消费顶层 var 各导出为独立终端 step**（tierh3 实证）：bookkeeping-only 的排除（docConsumes 把上游挡出 assembly members）不等于消费——被排除的 var 会**泄漏为独立终端**（`out.step_0_Pocket.step`），parity 仍 fail。治理顺序：①语义消费（成员可解析 → `cad.intersect`，L1）永远优先；②bookkeeping 排除只作辅助防线；③object 级 DCE 慎用——people `--include-2d` 锚点依赖「未消费 profile 泄漏为 2D 终端」的现状，DCE 会破坏既有 parity 输入面。
23. **raw 内核 ≠ faijs L1 适配器**（Tier I 探针实证）：探针/fixture 脚本的 `initOcctWasm()`（`@faicad/faijs/occt-kernel/occtKernel`）返回 **raw OcctKernel wrapper**（occt-wasm dist/index.js），契约是 `draft(shape, face, angleRad, pull)` 单面+弧度+方向对象、hinge = face ∩ 过原点 ⟂ pull 平面、`translate(shape,dx,dy,dz)`/`cut(a,b)`/`extrude(h,dx,dy,dz)` 同 raw；faijs L1 适配器（occt-primitives.js，`draft(412)`/`translate(231)`）是另一层，多面 fold 传 stale handles 不可信。用 L1 签名调 raw 对象 → neutral 落进 pull 槽 → `OcctError: draft: gp_Dir() - input vector has zero norm`。纪律：探针脚本一律 raw 契约 + per-face 调用 + 每次操作后几何重 derive。
24. **全局拔模符号不存在**（Tier I 探针实证）：模塑件常混合内外拔模——TO220_curved 目标 vol 367.75 恰在全局 sign=+1 的 304.1 与 sign=−1 的 383.3 之间，枚举全局 sign 是错误模型。正确推导是 per-face 有符号角 **φ = atan2(dot(g.n,u), dot(g.n,np))**（目标面法向与竖直 np、pull u 的几何关系唯一确定 φ，无枚举）。附：|φ|>30° 是倒角/loft 误读（TO220 侧面 45°/32° 为角倒角平面），v1 范围 = 模塑拔模 0.05°~30°；预滤 `prismVol ≥ target` 仅在 base cap 是最宽截面时有效——本族目标的最宽截面多为 mid-body 虚截面（锥/球/沉头），prism-too-small 是该前提的诚实拒绝。

## 6. 开放问题（需用户裁决）

- **O1（范围）**：R3 本轮做到哪层？
  - (a) 仅 R3a reason 细化（122 形状重分类，零构造）；
  - (b) R3a + R3b Tier E 倒角层（**推荐**：分类先行 + 一个新构造层验证方法论，18 个直接候选 + compound 连带）；
  - (c) R3a + R3b + R3c fillet 层（48 族攻坚，切向识别风险高）。
- **O2**：Foot 36 个全三角 solid 归 `not-a-prism:solid-tessellation-import`（推荐，签名实测 556/556）还是保留待 sew 重建评估？（P2-R2 O1 对三角壳默认不重建，solid 形态同理。）
- **O3**：126 个保留桶是否加构成后缀（`not-a-prism:cylinder+plane` 式）？推荐**暂不加**——R3b-R3e 落地时逐层细化，避免 reason 频变破坏 census 可比性。

## 7. 验收清单

R3a 验收记录（2026-11-14 实施完成）：

- [x] R3a：spline-surface **85** / solid-tessellation-import **18**（预估 36 高估：`_solid001` 四边合并双生无安全判据，见 §2.2）/ revolution-surface **1** 重分类；census 脚本前缀匹配（`gap:not-a-prism*` umbrella 248 与基线逐桶一致，零回归）+ 表尾 sub-reason 直方图；dump TSV 保留全 reason
- [x] R3a 单测：`src/brep-analytic.test.ts` P2-R3 块 5 测试（spline-surface / solid-tessellation-import / revolution-surface / 全平面倒角盒保留 blanket / compound 成员细化被 solid-count:2 吞掉），23/23 通过；fixtures 由 `scripts/p2r3-generate-fixtures.ts` 构造性生成（loft 双 rect wire / sewAndSolidify 三角壳 / revolve bspline profile / chamfer 顶边 / compound）
- [x] Tier E 命中率探针入库（`scripts/p2r3-tiere-probe.ts` + `--selftest` 已知答案自测 HIT + 数据 `out/p2r3-tiere-probe.tsv`）：**0/18，机制正确但语料无单 pad+chamfer 成员，Tier E 不落地**（§3.2 失配分类表）；无发射 ⇒ 无新构造性验证单测需求
- [x] Tier G 命中率探针入库（`scripts/p2r3-tierg-probe.ts` + `--selftest` ruled-loft fixture HIT + 数据 `out/p2r3-tierg-probe.tsv`）：**0/22（tapered-loft 15 + 拔模体附测 7），族假设整体证伪，Tier G 不落地**（§3.4 失配分类表）；无发射 ⇒ 无新构造性验证单测需求
- [x] Tier F 命中率探针入库（`scripts/p2r3-tierf-probe.ts` + `--selftest` 双 fixture HIT（`solid-fillet-top-box.brp` 4 顶边 r=2 / `solid-fillet-mixed-box.brp` 单 call 顶+纵 8 边 r=1.5 骑轮廓）+ 数据 `out/p2r3-tierf-probe.tsv`）：**0/48（no-cap-pair 9 / no-fillet-match 37 / vol-mismatch 2），族假设第三次证伪，Tier F 不落地**（§3.3 失配分类表）；fixtures `solid-fillet-{top,mixed}-box.brp` 随 `scripts/p2r3-generate-fixtures.ts` 入库；无发射 ⇒ 无新构造性验证单测需求
- [x] parity 三锚点零回归：flips4 44/0/6、P0-4 23/9（基线既有 fails：drain/sprocket 实体失配）、People 13/13（`--include-2d`）——R3a 实施后逐 slug verdict 比对复测通过（out/parity-p2r3-{flips4,p0-4,people}）
- [x] 新层定向 parity：N/A——Tier E 未发射，无命中文件（census 248/802 零变动）
- [x] 账本 `parametricLevel: 'rebuilt'` 标注正确，不计入 L1 覆盖率：N/A——本轮仅 gap reason 细化与探针，无新产品路径

Tier H 验收记录（2026-11-15 落地完成）：

- [x] Tier H 命中率探针入库（`scripts/p2r3-tierh-probe.ts` + pocket-box fixture 自测 HIT + 数据 `out/p2r3-tierh-probe.tsv`）：**6/19，落地**（§3.5）
- [x] Tier H 分析层 + 发射层：`analyzePocketPrismSolidHandle`（探针语义逐字复刻 + 确定性预算闸 faces≤96/groups≤24/shelf≤8/ops≤512）+ `feature-translate` pocket-prism 5-op 发射链（reason `brep-rebuilt:pocket-prism`，`parametricLevel:'rebuilt'` 记账）；落地期两 bug 修复（坑 17 整圆建帧 / 坑 18 无界预算），6 命中全部复验
- [x] Tier H 单测：`brep-analytic.test.ts` Tier H 块 3 测试（26/26）+ `feature-translate.test.ts` pocket-prism 发射 + MultiCommon 接线测试；全量 **488 passed/22 skipped** 零回归
- [x] census 门：`out/p2f1-census-tierh.tsv` vs 基线 `p2r3-tier-census.tsv` 逐行 diff——**793 same + 9 flips**（全部 not-a-prism→pocket-prism：探针 6 + 新 3），802=802 零漂移，blanket 144→135
- [x] parity 三锚点零回归（Tier H tgz）：flips4 44/0/6、p0-4 23/9、people 13/13
- [x] MultiCommon 接线（验收期发现，坑 20）：`Part::MultiCommon` 冻结布尔结果接入同一 rebuild wiring；语料 17 文件、三锚点零交集
- [x] MultiCommon 终局（tierh4）：语义优先 `cad.intersect(Shapes 成员)`（L1）+ rebuild fallback + docConsumes sweep 防线（坑 21/22）；定向 4 文件 **pass 2 / fail 0 / not-shipped 2**（既有 L3 阻塞），Insert_GND 406.456 / Insert_phase_neutral 368.856 vol 相对差 ≤6e-9，solids 2=2，单终端无泄漏；全量单测 **490 passed/22 skipped** 零回归（+1 intersect 优先路径测试）

Tier I 验收记录（2026-11-15 探针完成，不落地）：

- [x] Tier I 命中率探针入库（`scripts/p2r3-tieri-probe.ts` + `--selftest` 双 fixture HIT（`solid-drafted-box.brp` 四面 +3° vol 898.84654 / `solid-drafted-pocket-box.brp` +3°+圆角槽 pocket vol 800.83217）+ 数据 `out/p2r3-tieri-probe.tsv`）：**0/18（prism-too-small 13 / vol-mismatch 4 / too-many-faces 1），Tier I 不落地**（§3.7 失配分类表）；fixtures `solid-drafted-{box,pocket-box}.brp` 随 `scripts/p2r3-generate-fixtures.ts` 入库；无发射 ⇒ 无新构造性验证单测需求
- [x] tierg SECONDARY 7（拔模体附测名单）经查为 Tier E 18 的子集，无增量目标；P2-R3 探针总格局 E 0/18 / F 0/48 / G 0/22 / I 0/18 证伪 + H 6/19 落地，blanket 桶维持；坑 23/24 入册（raw 内核 vs L1 适配器契约 / 全局拔模符号不存在）
