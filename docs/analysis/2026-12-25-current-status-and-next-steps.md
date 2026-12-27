# FCStd → faijs 全量转换：现状总结与下一步路线（2026-12-25）

范围：`fixtures/{bench, qq, library}` 三个语料桶全部归档件。判定口径：
parity-judge-fc.py（freecadcmd，真值＝各库 truth 导出），solid 通道相对
worst = max(d_vol, d_area, d_size, d_center)，MATCH ≤ 1e-5、NEAR ≤ 1e-3。
统计方法：递归定位每件 `product.fai.zip`，解压 `model/*.fai.js` 检测
`cad.import_brep` 调用（L3′ 冻结）；provenance 取 `mapping.json` 对象级登记。

---

## 1. 现状总览

### 1.1 三桶判定结果（407 件）

| 语料桶 | MATCH | NEAR | MISMATCH | 小计 |
|---|---|---|---|---|
| bench | 130 | 0 | 0 | 130 |
| qq | 143 | 10 | 8 | 161 |
| library | 111 | 1 | 4 | 116 |
| **合计** | **384** | **11** | **12** | **407** |

构成：bench 130 与真值语料一一对应；qq 161 ＝ 历史批次 139 ＋ 本会话批次 22
（benz / ship / testaglin / Gear Box 4 件升级进 MATCH）；library 116 ＝ 编号语料
93 ＋ FreeCAD-library 分类样本 23（全部 MATCH）。

> **2026-12-27 订正**：上表为归档桶现状。bench 5 件遗留非 MATCH 已由
> `2dd807d` / `3ff92f7` / `f5161a4` 修复，12-27 全量复判 130/130 MATCH，本次
> 已用当前 HEAD 重新归档并迁移（桶 125/2/3 → 130/0/0）；library 侧 `3ff92f7`
> 已把 051 迁入 MATCH、092/093 迁入 MATCH，`06fff23` 把 036 迁入 NEAR。
> 明细与 qq A 档两件的复核见 `2026-12-27-bench-bucket-sync-and-qq-audit.md`。

### 1.2 MATCH 的技术构成：真正参数化只有 149 件（39.6%）

| 语料桶 | 纯参数化（无 import_brep） | L3′ 认证冻结导入（import_brep，全部带 provenance） |
|---|---|---|
| bench | 116 / 125（92.8%） | 9 |
| qq | 12 / 143（8.4%） | 131 |
| library | 21 / 108（19.4%） | 87 |
| **合计** | **149（39.6%）** | **227（60.4%）** |

L3′ 登记对象规模：三桶合计约 7,200 个对象、255 件含登记。类型分布（前几大）：

| 类型 | 登记对象数（qq+library+bench） | 性质 |
|---|---|---|
| `Part::Feature` | ≈4,065 | 冻结 loose 实体，多无特征历史 |
| `Part::FeaturePython` / `App::FeaturePython` | ≈1,346 | 上游脚本特征，通常不可反推 |
| `PartDesign::Fillet` / `Chamfer`（含 Part 系） | ≈678 | 边血统不可静态解析（shape-asset） |
| `Part::Extrusion` | 145 | 拉伸实体冻结 |
| `Surface::Filling` 等 `Surface::*` | ≈120 | 曲面重建候选 |
| `Part::Sweep` | 72 | 扫掠 |
| Loft 家族（Part/Additive/Subtractive） | 62 | 放样 |
| `Thickness` | 46 | 壁厚 |
| Mirrored / MultiTransform / Pattern 残 | ≈57 | 阵列变换 |

原因码几乎全部为 `shape-asset:*`（边血统、累积链结果不可解析重建），少量
`feature-translation-pending` 与 `pocket-face-profile-addsubshape`。

### 1.3 残余归因（17 MISMATCH ＋ 14 NEAR）

**可收敛类（转换器/真值侧可修）**

| 件 | 现状 | 定性 |
|---|---|---|
| ~~bench 8056 / 9749 / b9f4_target / 267c / ea9e~~ | 已 MATCH | 2026-12-27 用当前 HEAD 重转 + 同判据复判后迁入 MATCH 桶（bench 130/0/0），见 `2026-12-27-bench-bucket-sync-and-qq-audit.md` |
| library 014 | MISMATCH 1.1436e-3 | truth 侧根含 `App::DocumentObjectGroup` 容器（建模缺口，同族 DFN-8） |
| ~~library 092 / 093~~ | 已 MATCH | 根因是 faijs `addCurveToBBox` 漏检负参数区间轴极值，转换器侧 `snapContourSegmentZeros` 修复后 worst 1.2394e-10（12-26 迁 MATCH 桶） |
| library 026 / 078 / 079 | MISMATCH | truth 保存态与重算态自相矛盾（上游数据质量）；双口径复判仍 MISMATCH（详见 `2026-12-25-truth-pipeline-rejudge.md`），归档不改转换器 |
| qq BUICK | MISMATCH 0.0255 | 近精确：体积/bbox/拓扑几乎全同，仅 edges 972 vs 977 |
| qq TWS | MISMATCH 0.5634 | 几何精确（BREP worst 2.8e-14）；零面积构造曲线的拓扑计数差（B 档） |
| qq 折刀ID外观设计 | MISMATCH 0.0208 | products 完整体积/bbox 精确；缺零实体壳 + Compound 轮廓差（B 档） |
| qq NEAR 10（含 036、051） | NEAR | 阈值边缘微差（036 为跨内核 fillet BREP 噪声 2.29e-5；051 为 B样条 STEP 近似） |

**剩余差异按「谁的数据有问题」分三档**（判据：FreeCAD 自身对同一文档存在两份
不一致几何——落盘 `.brp` 快照 vs 打开时 `execute()` 重算；`exportStep` 导出
塌陷/丢 solid；保存参数与 Shape 脱节。转换器只能贴其中一口径；若为迁就某份
真值去改候选，等于把几何改错）：

| 档 | 件 | worst | 机制（实测证据） |
|---|---|---|---|
| A. 真值导出失真（候选与 FC 内存口径一致，修 truth 可达 MATCH） | 瓶子造型切割 | 0.25 | exportStep 把 Body004 写成 z=200 零高度实体（内存口径 250） |
| | 曲面拆分实例 | 0.2667 | exportStep 丢 solid（truth STEP 0 vs 内存 1）+ ShapeBinder 落盘快照 x −74..50 vs 运行期 −44.7..44.8 |
| B. Python proxy 快照/重算差（有 L2 重放路线，未实施） | 01 | 0.1246 | BooleanFragments002 落盘 L=896.67/12 edges vs truth 内存 711.70/10 edges（execute() 重算差） |
| | TWS | 0.5634 | 主体几何精确（BREP 2.8e-14），残差为零面积构造曲线的拓扑计数 |
| | 折刀ID外观设计 | 0.0208 | 完整体积/bbox 精确；缺零实体壳 + Compound 冻结轮廓差 ~979.6 mm² |
| C. 源档真实几何差异（MATCH 不可达，唯一真 gap） | 百花缭乱 | 0.1124 | counts 全等、体积 −11.2%（保存 Shape 与参数状态脱节一类，无转换器可修证据） |
| | 艺术瓶子纹理2 | 0.0498 | 面集差（Body001 修复后 0.784→0.0498，仍缺/多面） |

**严格结论**：「407 件全部 MATCH」不可达——C 档两件（百花缭乱、艺术瓶子纹理2）
只能停在 MISMATCH；A 档两件在 truth 生成改为内存口径/保形导出后**可达 MATCH**；
B 档三件需完成 Python-proxy L2 重放（`docs/plans/2026-12-23-python-proxy-l2-replay-plan.md`，
P0 已落地、待上游能力清单）。可达目标：**可修差异清零（MISMATCH 17 → ≤2，NEAR
14 → ≤2），其余逐件归档**。

---

## 2. 下一步：实现全部可达 MATCH 的工作项

按「先易后难、先口径后几何」排序；每项验收判据均为同判据复判、桶迁移、既有
行零退化。

1. **truth 口径修正（026/078/079 陈旧态；瓶子造型切割/曲面拆分导出失真·A 档）**：
   真值生成改为 recompute 后导出或直接读保存态 Shape，并对 exportStep 塌陷/丢
   solid 的件改采内存不变量基准（truth-in-memory）；重判后 A 档两件转 MATCH。
   属真值流水线修正，不动转换器。
   **状态（2026-12-25）：已完成**——`FAIJS_TRUTH_RECOMPUTE=1` 既有 opt-in；A 档两件
   经 truth-in-memory 转 MATCH；026/078/079 双口径复判仍 MISMATCH（真值侧矛盾），
   归档。证据见 `docs/analysis/2026-12-25-truth-pipeline-rejudge.md`。
2. **容器根建模（014、DFN-8 同族）**：pick_roots 把 `App::DocumentObjectGroup`
   / `PartGroup` / `LinkGroup` 容器作为根并消费其全部组成员（与 lib 内 23 个
   分类件的既有口径一致）；验收：014 复判 worst 进入 NEAR/MATCH 且组内子件齐全。
   **状态（2026-12-25）：已完成**——014 的 truth BREP vs 候选 assembly BREP 判
   **MATCH**（worst 6.78e-8、solids 109=109、组内 6 个 DocumentObjectGroup/
   Compound 根齐全）；候选 STEP 通道 residual 是 STEP 导出丢 6 solid（转 §5）。
   DFN-8 源档缺失（Electrical Parts 仅 Endstop/Winch）无法端到端复判；本机无任何
   `PartGroup`/`LinkGroup` 样本，且 055 已确立纯容器不消费口径，故不做语义反转。
   证据见 `docs/analysis/2026-12-25-w2-w5-container-and-export.md`。
3. **薄壁近贴齐布尔（092/093）**：对 ±1 solid 的近贴齐薄壁做可判定性处理
   （顶点见证 / 厚度补偿或显式 gap 登记），消除 138 vs 139 的系统差。
4. **布尔分裂与碎屑（bench 9749、b9f4、8056）**：扩展 boolean-guard / 确定性
   恢复阶梯到分裂 solid 的合并与独立小片取舍；8056 先复核是否属既有
   coincident-cut 设计边界，若否则显式 KNOWN-GAP 归档。
5. **导出端表示收敛（BUICK）**：STEP/BREP 导出写裁剪参数域、合并 degenerate
   边，使表面通道计数与真值一致；BUICK 争取升 MATCH（其几何侧已近精确，残差
   全在边计数 972 vs 977）。
   **状态（2026-12-25）：已完成调查，结论为不可达**——候选 STEP 与内存 BREP **逐
   solid 吻合**（sol0 vol 490,299.13 vs 490,299.43、面积差 ~1e-5），候选侧无缺陷；
   真值三口径互相矛盾（内存 BREP 1,229,072 / 新 STEP 1,372,240 / 旧 STEP
   761,484），残差源于 truth 聚合多根重叠双计 + exportStep 失真（面积均偏大
   318,421.58），不存在能让 BUICK 判 MATCH 的真值口径。归档 A 档，不做导出端改动。
   证据见 `docs/analysis/2026-12-25-w2-w5-container-and-export.md`。
6. **跨内核噪声（036、051）**：occt-wasm BREP 往返保真（fillet 曲面重写、
   裁剪参数域）或导出端补差；目标 NEAR → MATCH。
7. **Python proxy L2 重放（B 档：01 / TWS / 折刀ID外观设计）**：按
   `docs/plans/2026-12-23-python-proxy-l2-replay-plan.md` 在转换期静态重放
   FeatureBooleanFragments / FeatureSlice 等几何算法为 faijs 解析构造（不运行
   期尝试）；上游能力清单落地后批量回灌，验收同判据复判零退化。
8. **源档差异件（C 档：百花缭乱、艺术瓶子纹理2）**：逐件补充「候选 vs 源档」
   对照证据链（已有 2026-12-25-qq-final-and-residuals.md 表），维持 MISMATCH
   桶，不再投入转换器侧修改。

执行顺序建议：1、2、5 先做（改动小、结论明确），再 3、4（需要内核行为验证），
6 视引擎迭代，7 随上游能力清单排期，8 只归档。

---

## 3. 如何提高参数化比例

现状：149/376 ＝ 39.6%（bench 92.8%、qq 8.4%、library 19.4%）。提升对象是
227 件 L3′（bench 9 / qq 131 / library 87），按类型分梯队推进。每一级都要求
「升级后在同判据下 parity 零退化」，升级即把该件从 L3′ 桶移入参数化桶。

**第一梯队——边血统（≈678 个登记对象，最大单块）**
`PartDesign::Fillet/Chamfer`（含 Part 系）目前全部因「引用的边/面集无法静态
解析」（shape-asset）走冻结。手段：§6.2 边血统——按 lineage/TopoRef 选边
（上游 core API 提案第 4 条「fillet/chamfer 的边引用稳定性」），先在
bench/036 类混合件上验证，再批量回灌。这是把 qq/library 大量件转参数化的
主通道。

**第二梯队——结构参数化（≈280 个登记对象）**
`Part::Sweep`（72）、Loft 家族（62）、`Part::Extrusion`（145）：faijs 已有
loft/sweep/拉伸能力，缺口在截面定位、transition、多段脊线（上游提案第 2 条）
与 option 面。按 S3 逐件裁决后逐个补 translator 映射，优先 library 分类样本
（Sprocket、HBS、Chair 等已接触过者）。

**第三梯队——阵列与变换（≈57 个对象）**
Mirrored（36）、MultiTransform（8）、PolarPattern/LinearPattern 残量：转换器
已具备 circularPattern/polarPattern + dressup 减性切除（提交 de8b187），把
pending 的 pattern 翻译补齐即可回收这批。

**第四梯队——脚本特征与冻结 loose 实体（≈5,400 个对象）**
`Part::Feature`（4,065）与 `*FeaturePython`（1,346）：抽样做 L1 可行性审计
（方案 S3）——存在可读建模定义/表达式的那部分转 L1；几何规整、可分解为
解析 op 的转 L2；其余维持 L3′ 认证。此梯队量最大但命中率最低，预期只转化
其中一小部分，用于防止比例被「死死冻结」拖住。

**第五梯队——曲面与壁厚（≈170 个对象）**
`Surface::Filling` 等（≈120）走 L2 解析重建（保持曲线身份前提）；
`Thickness`（46）需 core 补 offset/加厚语义（上游提案第 5 条附近）。

量化预期（上限口径，非承诺）：若第一梯队边血统全部可修，涉及对象约占
L3′ 总量的 9%（678/7,200），但件维度覆盖面广（多数件含 fillet/chamfer）；
二、三梯队合计再覆盖约 5% 对象。参数化率每提升一档都应按「件数 + 对象数」
双口径记录，避免用大对象数小件数刷比例。

---

## 4. 风险与红线

- 维持政策：不做运行期兜底；不放松 L3′ 认证（四元组 + sha256 相符）；
  不静默丢约束；不用启发式掩盖漂移。
- 「全部 MATCH」不可达的诚实边界：C 档源档差异件必须留在 MISMATCH 并有对照
  证据，不允许为凑数修改候选去迁就源档；A/B 档按 §2 工作项冲 MATCH。
- 跨仓依赖（§7 core API 清单）：边引用稳定性、polyline 脊线扫掠、
  thickness 语义、布尔恢复阶梯——以 faijs 迭代为准，本仓先留本地过渡，
  不阻塞转换器侧可修项。
- 所有改动遵守全局铁律：只用具体路径 add/commit、push 前先 pull；不 stash、
  不 worktree、不 junction、不改 .gitignore。

---

## 附：证据索引

| 主题 | 文件 |
|---|---|
| 总量/参数化统计（本文数字） | 由 `product.fai.zip` × `mapping.json` 直读，2026-12-25 |
| bench v18 全量复跑与剩余 5 件定性 | `docs/analysis/2026-12-21-upto-next-cog.md` |
| qq 22 件终轮与 8 件 MISMATCH 定性 | `docs/analysis/2026-12-25-qq-final-and-residuals.md` |
| library 036 dressup 切除修复 | `docs/analysis/2026-12-25-library-036-dressup-pattern-cut.md` |
| library 014 / 092/093 终态 | `docs/analysis/2026-12-25-library-{014,092-093}-final-status.md` |
| 政策基准与出路与优先级 | `docs/plans/2026-12-24-full-parametric-investigation-plan.md`、`docs/plans/2026-12-18-full-fcstd-conversion-plan.md` §11 |
| L3′ 认证 schema | `src/l3-prime.ts` |
