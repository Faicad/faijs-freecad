# P1 分层抽样基线报告

- 日期：2026-12-19
- 归属：`C:\my\Faicad\faijs-freecad`；对应方案 `docs/plans/2026-12-18-full-fcstd-conversion-plan.md` §9 P1 验收项「全库分层基线报告」
- 引擎：`@faicad/faijs-freecad` 0.36.0 / `@faicad/faijs` 0.50.2 / git `dfa802b`（P0.5 提交后）
- 语料：`C:\git\F-CAD\FreeCAD-library`，实测 **3,191** 个 `.FCStd`（另有 102 个 `.FCStd1` 备份，按 README 首任务口径排除）
- 产物：`out/p1-baseline.json`（逐产品行 + 汇总）、`out/p1-baseline-buckets.md`、`out/p1-sampling-frame.json`、`out/p1-stratified-sample.txt`、`out/p1-baseline-run2.log`（`out/` 已在 .gitignore 中，属本机证据非交付物）

---

## 1. 抽样框与复现

### 1.1 分层设计

第一维是**顶层目录**（18 个），第二维是**结构密度档**。密度代理取 zip 中央目录里 `.brp` 条目总数（不解压，全库秒级）；语料混用旧版 `PartShape*.brp` 与新版 `<Name>.Shape.brp` 两种约定，故按扩展名合计。三分位阈值实测 **t1=2、t2=8**，即 T1 ≤2 份落盘形状、T2 3–8、T3 >8。代理的局限（含草图等所有持久化形状，不等于语义特征数）已在帧声明中写明，仅用于分层，不进入结论。

层规模实测：T1 1,372 / T2 781 / T3 1,038，合计 3,191；共 33 个非空层。

配额按层大小比例分配，每层保底 1，余数用最大小数余数法确定性补齐；层内排序后等步长取点。**同一命令重跑逐行一致**（已核：300/300 rel 完全相同），样本可复现。

| 顶层目录 | 语料数 | 配额 | 实取 |
|---|---:|---:|---:|
| Mechanical Parts | 2,498 | 233 | 233 |
| Electronics Parts | 241 | 22 | 22 |
| Architectural Parts | 118 | 9 | 9 |
| Generic objects | 72 | 5 | 5 |
| Electrical Parts | 70 | 6 | 6 |
| Logistics | 50 | 4 | 4 |
| Industrial Design | 46 | 4 | 4 |
| HVAC | 23 | 2 | 2 |
| Medical Parts | 20 | 2 | 2 |
| DummiesAndSculptures | 10 | 3 | 3 |
| Electro-pneumatic | 13 | 1 | 1 |
| Robots | 9 | 2 | 2 |
| Pipes and tubes | 8 | 2 | 2 |
| Computing | 7 | 1 | 1 |
| Sports | 3 | 1 | 1 |
| Hydraulics | 1 | 1 | 1 |
| Symbols | 1 | 1 | 1 |
| Topography | 1 | 1 | 1 |
| **合计** | **3,191** | **300** | **300** |

### 1.2 复现命令

```bash
node node_modules/tsx/dist/cli.mjs scripts/p1-stratified-sample.ts \
  --corpus 'C:\git\F-CAD\FreeCAD-library' --n 300
node node_modules/tsx/dist/cli.mjs scripts/purity-census.mjs \
  --only out/p1-stratified-sample.txt --corpus 'C:\git\F-CAD\FreeCAD-library' \
  --out out/p1-baseline.json --buckets out/p1-baseline-buckets.md
```

### 1.3 与方案所述语料量的差异（未消解，如实记录）

方案 §0/§2/§3.4 多处写「实测 2,706 个 `.FCStd`」。本次在同一语料根实测为 **3,191**（`.FCStd1` 另计 102）。两者相差 485，原因未查明（可能是当时普查口径/语料快照不同）。本报告一切数字以 3,191 为准，不对 2,706 做追溯性修正。

---

## 2. 头部结论

### 2.1 可转换率

| 判定 | 样本数 | 样本率 | 全库外推（Horvitz–Thompson，N=3,191） |
|---|---:|---:|---:|
| CONVERTED（转换成功、无残留 gap） | 258 | 86.0% | ≈2,771（86.8%） |
| GAPPED（显式 KNOWN-GAP，不发货） | 41 | 13.7% | ≈410（12.8%） |
| TIMEOUT（120s SIGKILL） | 1 | 0.3% | ≈11（0.3%） |

唯一 TIMEOUT 是 `Mechanical Parts/Enclosures/PF15/PF15_assembly.FCStd`。外推权重来自帧内 `stratumSize/quota`（小目录保底 1 会高估其权重，必须加权而不能直接报样本率）；估计量合计 3,191.0，与总体自洽。

注意「CONVERTED」只表示**转换期静态判定通过并落盘**，不等于运行期 CLI Run / STEP 导出成功——本基线的普查器不做 cliRun（见 §6.3）。

### 2.2 参数化阶梯（方案 §9 KPI：三列分账，不合并成一个成功率）

样本内按「最差链路」定级：

| 阶梯 | 样本产品数 | 样本率 | 全库外推 |
|---|---:|---:|---:|
| L1 结构参数化（含 `cad.createSketch` 发射） | 163 | 54.3% | ≈1,766（55.3%） |
| L2 解析重建（profile / sketchOnPlane / contour 资产） | 38 | 12.7% | ≈409（12.8%） |
| L3′ 认证冻结加载（provenance 四元组齐全） | 55 | 18.3% | ≈548（17.2%） |
| L0（无草图族调用，纯图元/退化件） | 43 | 14.3% | ≈458（14.3%） |
| 未能外推（TIMEOUT） | 1 | 0.3% | ≈11 |

L3′ 的认定完全由 `src/l3-prime.ts` 的四元组判定驱动：样本内 **55 个产品、1,039 个对象**完成认证登记，`import_brep` 调用数与 `assets/*.brp` 成员数均为 1,039，**未认证残留 0**。这直接验证了 P0.5 的政策落地：登记制生效，没有「未登记先发货」。

草图保真度（faijs `classifySketch` 口径）：样本共 1,144 张草图，L0（收敛且漂移 ≤ T1）1,133、L1（收敛但漂移超 T1 / 求解失败）6、L2（预阻断 / 投影不安全，落盘烘焙）5。草图面整体健康，问题不在「解不出来」，而在闭环与约束投影（见 §4）。

### 2.3 发射面速览

样本内 op 计数前列：`extrude` 1,125、`createSketch` 1,092、`import_brep` 1,039、`subtract` 504、`union` 395、`place` 360、`revolve` 230、`sketchOnPlane` 205、`compound` 161。对象 disposition 合计：translated 3,936、preserved-only 2,715、python-baked 716、baked 400、skipped-empty 2。

---

## 3. 构成效应：86% 由谁贡献

这是本报告最重要的读法警告。

**顶层目录层面**：Mechanical Parts 占样本 233/300，其转换率 97%（外推），把总率抬到 86.8%。而它内部又高度集中在三个「容易」子类——Fasteners 41.4%、Profiles EN 36.4%、Chains 18.5%（合计 96.3%）；样本构成与之成比例（100/79/46，即 43%/34%/20%）。也就是说，**全库总率本质上是在描述这批标准件/型材/链条 bulk，而不是在描述整个模型库的能力**。

**小目录样本极弱**：多数非 Mechanical 目录只抽到 1–9 件，其百分比只能当线索，不能当结论。

| 顶层目录 | 外推规模 | 外推 CONVERTED | 外推 GAPPED | 外推转换率 | 含 L3′ 产品（外推） |
|---|---:|---:|---:|---:|---:|
| Mechanical Parts | 2,498 | 2,434 | 54 | 97% | 54 |
| Electronics Parts | 241 | 132 | 109 | 55% | 207 |
| Architectural Parts | 118 | 80 | 38 | 68% | 90 |
| Generic objects | 72 | 45 | 27 | 62% | 29 |
| Electrical Parts | 70 | 32 | 38 | 45% | 45 |
| Logistics | 50 | 18 | 33 | 35% | 18 |
| Industrial Design | 46 | 21 | 25 | 45% | 33 |
| HVAC | 23 | 0 | 23 | 0% | 23 |
| Medical Parts | 20 | 0 | 20 | 0% | 16 |
| Electro-pneumatic | 13 | 0 | 13 | 0% | 13 |
| DummiesAndSculptures | 10 | 0 | 10 | 0% | 10 |
| Robots | 9 | 0 | 9 | 0% | 1 |
| Computing | 7 | 0 | 7 | 0% | 0 |
| Pipes and tubes | 8 | 8 | 0 | 100% | 3 |
| Sports | 3 | 3 | 0 | 100% | 3 |
| Hydraulics / Symbols / Topography | 各 1 | 0 | 各 1 | 0% | 各 1 |

**密度档层面**（P2 选点依据，信号强且单调）：

| 密度档 | 规模 | 外推转换率 | 样本内 L3′ 产品 |
|---|---:|---:|---:|
| T1（≤2 brp） | 1,372 | 99.4% | 7 |
| T2（3–8） | 781 | 94.2% | 8 |
| T3（>8） | 1,038 | 64.7% | 40 |

难度几乎全部集中在 T3：**每 3 件高密度件就有 1 件转换失败**，且 L3′ 冻结件 40/55 出自 T3。P2 的能力建设（§6.2 边血统、§6.3 依赖链）应优先在 T3 池里对照试验。

---

## 4. 缺口桶分布（41 个 GAPPED 产品，403 条 gap）

样本 403 条 gap 按 reason family 归一后分组如下（全库外推 ≈3,819 条，权重法同上）：

| 组 | family（样本次数） | 小计 |
|---|---|---:|
| 边血统与基面 | fillet-edge-lineage-unresolvable 74、fillet-missing-base 67、chamfer-edge-lineage-unresolvable 14、chamfer-missing-base 9、chamfer-on-subtractive-base 6 | **170** |
| 特征依赖链 | extrusion-missing-base 71、groove-missing-base 39、cut-missing-dependency 15、multifuse-missing-dependency 13、pad-missing-profile 2 | **140** |
| 草图闭环 | sketch-solved-no-closed-loop 44、sketch-projected-no-closed-loop 5 | **49** |
| 上游烘焙 | sweep-spine-baked-upstream 18、part-revolution-source-baked-upstream 2、loft-section-baked-upstream 1 | **21** |
| 其他 | shape-asset-broken 19、no-solid-geometry 2、delta-exceeds-t1 1、no-statements 1 | **23** |

三点读法：

1. **口径与方案 §3.2 不可直接比较**。§3.2 是「前 200 件头部切片、按文件互斥分类」（171 个失败文件）；本报告是**对象级 gap 计数 + 分层抽样**。前者答「多少文件失败」，后者答「卡在哪类语义」。
2. 最大两组（边血统 170、依赖链 140）合计 310/403 = 77%，与方案 §6.2/§6.3 的判断一致，量级也一致（方案 head-slice 的 45+24+6 与 17 是同族的较小分母版本）。
3. 单产品 gap 数极差大：最多 `Button_Proudly_made_by_a_Maker.fcstd` 85 条，其次两件 Mannequin_mp 假人各 40 条。**不存在「CONVERTED 但带残留 gap」的产品**（已核：CONVERTED 行的 gaps 均为 0）——转换器的二值定性很干净：要么全过，要么显式记 gap。

另需记录一个工具观测：本基线所有 shape-asset 回退对象的 `viaSubShape` 均为 0，即既有 E6（SubShape 结果缓存）入口在当前转换器里实际未被走到，现有回退全部落在 E5/E7；这会作为 §6.5 的输入。

---

## 5. L3′ 认证候选清单

样本内 55 个产品携带认证冻结件，共 1,039 个对象，全部四元组合规。按对象类型：

| 对象类型 | 对象数 | 产品数 |
|---|---:|---:|
| Part::FeaturePython | 797 | 25 |
| Part::Feature | 131 | 22 |
| PartDesign::Pocket | 20 | 6 |
| App::FeaturePython | 16 | 3 |
| Part::Extrusion | 14 | 2 |
| Part::Compound | 11 | 4 |
| PartDesign::ShapeBinder | 7 | 3 |
| Part::Thickness | 7 | 4 |
| Part::SubShapeBinder | 6 | 1 |
| Part::Mirroring | 5 | 1 |
| PartDesign::AdditiveBox | 5 | 1 |
| PartDesign::Fillet | 4 | 3 |
| Part::Sphere | 4 | 1 |
| Part::Part2DObjectPython | 3 | 2 |
| PartDesign::AdditivePipe | 2 | 2 |
| PartDesign::Hole | 2 | 1 |
| PartDesign::Thickness / AdditiveCylinder / Part::Cylinder / MultiTransform / Part::MultiCommon | 各 1 | 各 1 |

冷冻件最多的产品（≥8）：`Doors_windows.FCStd` 375、`Adirondack Chair.FCStd` 216、`20ft-container.FCStd` 139、`AmboVent Ventilator.FCStd` 76、`Bathroom_cabinet_sink.FCStd` 33、`Digital_caliper.FCStd` 29、`Kitchen_cabinet_base.FCStd` 28、`vertical Pump.FCStd` 13、`Circular_duct_reduction.FCStd` 12、`PLA.FCStd` 8。

**这份名单只是「政策准入」清单，不是「几何正确」证明**（方案 §5.2 第 3 条、AGENTS.md「认证不是免检」）。Draft/Arch 系（Part::FeaturePython、App::FeaturePython、Part2DObjectPython 合计 816 件）是 L3′ 最大来源，与方案 §6.5 的判断吻合。

---

## 6. 口径、工具缺陷与局限（诚实声明）

### 6.1 普查器缺陷：L1 曾被静默计零（已修）

`scripts/purity-census.mjs` 旧代码只把 `cad.sketch(` 计入 L1 草图族，而实际发射名是 **`cad.createSketch(`**。后果：首轮基线（run1）把 163 个纯参数化产品误标成 L0，L1 显示为 0。本轮已修为同时识别 `sketch`/`createSketch` 并重跑（run2）。

两次运行的差异经逐字段核对**仅有** `purity.sketchCalls` 与其派生的 `purity.level`（外加 `elapsedMs` 计时噪声）：run1→run2 状态、gap、L3′、opHistogram 等全部逐行一致。这说明转换结果本身确定性可复现，也说明该缺陷只影响分级标签、不影响转换判定。修正后阶梯为 L1 163 / L2 38 / L3′ 55 / L0 43。

### 6.2 其他口径限制

- **L0 语义粗糙**：指「无任何草图族调用」，混合了纯图元件（如 Box/Cylinder 直接构造）与退化件，不等于低质量；方案四级里没有 L0，本报告保留它是为了不把 43 件藏进 L1。
- **密度代理**只用于分层，未参与任何结论；T 档与难度的相关性虽强，仍可能部分反映「装配件多 ⇒ 落盘形状多」而非纯复杂度。
- **运行期验证已补**：L3′ 四样本的 bbox/volume parity 已于 2026-12-19 补跑（§8.9）。结果为 converted 4/4、ran 3/4；3 个可判定对**全部 MISMATCH**，而 gaps / checkErrors 全为 0——再次印证「RUN-OK≠交付」。三件分别归入 §8.5 重复/翻倍型（Cloud_shelf）、§8.6-A `import_brep` 多 solid 塌缩（Hirth-joint-generator）、§8.7 放置差异型（Chair）；Kitchen_cabinet_base 为既有 `sweepRaw SWEEP_FAILED`（noRun）。基线对照（`git archive 23b90c2`）显示 Cloud_shelf / Chair / Hirth 三份生成模型与当前版本逐字节一致，故这三件缺陷先于 §6.1 草图闭环存在。
- **`summary.counts` 已增 `l3Prime` 列**：加性对象级计数，不是第五 disposition，不参与 `ok` / gap 判定。四样本实测 `l3Prime` = 3 / 5 / 5 / 27，与 `mapping.json` 的 provenance 登记数一致；此前从 mapping 推算的口径可以退役。
- **小目录样本 1–9 件**，其率值仅供参考；本报告不做任何小目录的显著性断言。

---

## 7. 后续任务

### 7.1 入口评估修正：freecadcmd 可用（重要）

此前评估认为本机没有 freecadcmd、parity 真值只能走「抽 FCStd 内嵌 `.brp`」路线。本次复查发现 **FreeCAD 1.1 已安装**（`C:\Program Files\FreeCAD 1.1\bin\freecadcmd.exe`，1.1.4 / 20260928），并已实证可打开语料文件、读出每对象 bbox/volume、导出 STEP（试跑 `Flat Bar 20x8`：2 对象，实体 bbox (-10,-4,0)–(10,4,50)、体积 8000；STEP 导出成功）。

因此 §8 parity truth 管线应改走 **freecadcmd 真值路线**：批量 open → 每文档导出真值（逐对象 bbox/体积/质心 + STEP 或 BREP 基准件），与 faijs 侧导出做比对。注意帧口径（长期记忆已存档）：这类文档里 `.brp` 读入即 FreeCAD 显示口径，**Document Placement 不是叠加变换**，裁决参照应取库内导出物而非对 Document.xml 二次施加 placement。

### 7.2 P1 剩余工作

1. ~~**parity truth 管线打通**（§8）~~ **已完成，见 §8**：freecadcmd 批量真值提取驱动 + 帧口径对齐 + 与 faijs 导出的比对脚本；300 件样本已跑完 convert→check→run→parity 全链。
2. **§6.1 草图闭环**：桶 49 条（sketch-solved / projected-no-closed-loop），手段是闭环修复而非重解；验收桶命中降 ≥50%。
3. **§6.7 脚本卫生**：既有 71 处硬编码语料路径、10 处 `mode:'brep'` 待清理；本轮新增的 `p1-stratified-sample.ts` 已遵循 `FAIJS_FCSTD_CORPUS`/`corpus-root` 约定，可作为替换范式。
4. ~~**遗留收尾**：L3′ 四样本 bbox/volume parity 补跑；`summary.counts` 增 L3′ 列。~~ **已完成（2026-12-19）**：parity 结果与逐件归因见 §8.9；`counts.l3Prime` 已落地（加性列，不参与 disposition / gap 判定）。
5. 本基线产物（`out/`，已 gitignore）不入库；报告与脚本入库。

### 7.3 建议的下一步顺序

先做 7.2-1（parity 管线）——它是唯一能给「L1/L2/L3′ 数字」补齐**几何正确性**维度的动作，也是 P2 能力对照实验（§6.2 要求「先在 fcstd-port 做 20–50 件对照」）的前提；随后 §6.1（桶最小、验收明确）与 §6.7（低风险）并行。

---

## 8. parity 管线实测（2026-12-19）

### 8.1 管线构成

方案 §8 的四段链 convert → check → run → parity 已打通，全部脚本入库：

- `scripts/fcstd-truth-worker.py` + `scripts/p1-truth-pipeline.ts`：freecadcmd 批量真值——每文档导出真值 STEP，并记录逐 solid 体积、面积、bbox、质心、solid 数。
- `scripts/p1-parity-run.ts`：候选侧驱动，复用 `rebased-convert-one.ts`（每产品独立子进程 = 新鲜 OCCT wasm 堆 + 硬超时杀点），产物命名 `p1-<sha8>`。
- `scripts/parity-judge-fc.py` + `scripts/p1-parity-judge.ts`：判定在 FreeCAD 内核算两侧 STEP 的不变量，1e-5 相对容差；solids 数必须精确相等，另设 NEAR（≤1e-3）观察档。

freecadcmd 调用契约（实测坑，已固化在脚本注释里）：直接执行脚本时 `__name__` 是文件名主干而非 `__main__`，`if __name__ == "__main__"` 永不触发；命令行多余位置参数会被当作「待打开文件」（报 `Cannot read STEP file`），因此参数一律走环境变量注入；stdout 尾部有固定标记行（`__TRUTH__` / `__PARITY__` / `__WORKER_ROW__`），驱动必须**按行**解析——标记行后面还有 FreeCAD 横幅，直接 slice 到末尾会 JSON 解析失败（实测踩中，4 对全假 NO-RECORD）。

### 8.2 真值口径的三次修正（v1→v3，诚实记录）

| 版本 | 修正内容 | 触发案例 |
|---|---|---|
| v1 | 排除基准元素（App::Line/Plane/Point 的「无限」Shape，bbox/面积 1e79~1e84 污染） | Profile HEA |
| v2 | ①默认**不再 recompute**——重载后草图解算失败会把 Pocket 从保存的 13,302.8 mm³ 缩成 455.1 mm³；②草图不参与根选择——`Sketch001.Support=Revolve` 会让草图把实体根「消费」掉 | Screw ISO4762 |
| v3 | `PartDesign::Body` 作为根并消费其 Group 内的全部特征；纯容器（App::Part/PartGroup/LinkGroup）的 Shape 是子形状复合体，不作为根也不消费子对象 | Sprocket 链轮（v2 把累计链 4 道中间特征全部加总，体积 4.2x 虚增） |

口径修正的案例均以「候选侧 volume ≈ 真值链尖 volume」交叉验证（如链轮 338,224 vs 候选 338,224；螺丝 27,060.7 vs 候选 27,061）。修正效果：真值成功数 294→298；判定 MISMATCH 61→31（翻案主要集中在 ISO4762 螺丝与 ISO606 链轮，属真值口径错误，不是转换器缺陷）。

### 8.3 全量结果（300 件分层样本）

- **真值**：298/300 成功；2 件失败——`20ft-container.FCStd`（recompute/导出超 120s 被杀）、`quad_robot_body_top.FCStd`（无根形状）。
- **候选**：converted 254/300；其中 ran 243/300（46 件转换失败，11 件转换成功但运行失败，含 Man04 这类 2D-only 件）。
- **配对判定 243 对**：**MATCH 212（87.2%）、MISMATCH 31（12.8%）、NEAR 0**。MATCH 的 worst 中位数 4.5e-14、最大 3.3e-8，远严于 1e-5 门限，说明通过者不是「侥幸过线」。

### 8.4 MISMATCH 分类（31 件，逐类实证归因见 §8.5–§8.7）

1. **几何缺失型（13 件）**：候选 solid 数少于真值——Simple door 4→1、Faucet 3→2、Double doors 7→4、Simple window fixed 2→1、1x4-pin-header 23→11、pololu-A500 46→13、DFN-8 22→7、SFR25_1K 10→6、3x4-pin-header 55→19、parametric_axial_bearing 17→1、Mabuchi 13→12、pcb-terminal-block 41→28、Raspberry Pi 4B 89→1。**归因见 §8.6**（主根因是 `.brp` 冻结载体被 `import_brep` 单零件收敛截断，其次多 loose 根未聚合导致运行时只导最后一个终端）。
2. **轮廓差异型（12 件）**：solids 数相等且体积/面积几乎一致（链轮 dv≤4.3e-9），但 bbox 尺寸项 worst 0.0399~0.2565——10 件 ISO606 链轮（z08/10/11/18/20/21/28/30/31/38），加 xtal-2016（dv=0，仅 x 向差 0.3）与 T-slot 圆螺母（dv=1.7e-7，y 向差 48%）。**归因见 §8.7**：链轮是环面保守框假象（非几何分歧），xtal/T-slot 是 `Part::Box` Length/Width 互换的真实缺陷。
3. **重复/翻倍型（4 件）**：E_clip 1→2（体积 2×）、Tapa 1→2（2.5×）、DN15 1→5（6.8×）、TV_50inches 1→1（dv=1.0）——**归因见 §8.5**（并非阵列：是累计链中间特征混入候选 terminal 集合 / baked 修饰特征被当累计叠加）。
4. **其它真实体积差（2 件）**：Generic siphoned box（dv=6.5%，bbox 相同）实为**真值陈旧 Shape**；Block_and_3_pile（dv=3.1e-3）是**草图附着偏移丢失 50mm**。两件均在 §8.7 归因。

**关键结论：31 件 MISMATCH 的 gaps 与 checkErrors 全部为 0**——转换器自认为完全成功，但几何不符。这实证了方案 §8 的论点：RUN-OK 不能作为交付判据，几何 parity 必须是硬门。

### 8.5 重复/翻倍型归因（实证，2026-12-19）

方法：Document.xml 属性序列化提取（[IO.Compression] 直读 zip 条目）+ freecadcmd 对象树探针 + 生成代码落盘（临时工具 `out/dump-model.ts`，诊断后删除）。逐件核对候选 STEP 体积构成与生成代码的 terminal compound。

**E_clip_10mm / Tapa / DN15 共同根因：候选 terminal compound 混入累计链的中间特征，真值只取链尖。**

- E_clip 生成代码（节选）：`let Pad = cad.extrude(Sketch,[0,0,1]); let Fillet = cad.fillet(Pad,{...}); let assembly = cad.compound({ members: [Pad, Fillet], dropSubsumed: [0,1] });`。Fillet 翻译本身正确（参数化 `cad.fillet(Pad,…)`），但 `Pad` 被重新并入 terminal——因为 `Fillet.Base` 的序列化是 `App::PropertyLinkSub`（`<LinkSub value="Pad" count="12">`），而 revival 的引用提取 `collectShapeObjectLinkRefs`（`src/codegen.ts:1607`）只收 `<Link value=…>` 与 `<Object … link|element name=…>`，**漏收 LinkSub**；真值 `pick_roots` 用运行时 `InList`（Pad ∈ Fillet.InList）将其消费。候选 2 solids 181.47 = Pad 91.05 + Fillet 90.42；真值 1 solid 90.42。
- Tapa 同构：`Thickness.Faces` = `<LinkSub value="Pad">` → Pad 被 revival 复活。候选 = Common001(19,916.7，链尖，正确) + Pad(29,529.1，误加)。
- DN15 更彻底：`Part::Cylinder / Thickness / Cylinder001 / Thickness001 / Connect` 五个形状对象之间只有 LinkSub/隐式引用，没有任何运行时 op 消费关系，于是**全部成为 live terminal**，`assembly = cad.compound({members:[Cylinder, Thickness, Cylinder001__place, Thickness001, Connect]})`。候选 5 solids 69,319.06 = 30,918 + 8,482.3 + 15,459 + 4,241.15 + 10,218.6（精确加总）；真值按 InList 只留 Connect（10,218.1）。
- `dropSubsumed` 兜底为何没救：其判据是「后序成员体积 ≥ 前序且 bbox 包含前序」，E_clip 的 Fillet(90.42) < Pad(91.05)，不满足体积条件，Pad 保住。

**TV_50inches 是另一机制（有 Body，revival 不触发），两处缺陷叠加：**

1. 帧：Fillet 被 baked 成 `cad.import_brep("PartShape7")` 后又被施加 Document Placement Rx(90°)（`s6 cad.place(Fillet,{rotation:[0.7071,0,0,0.7071],…})`）——违反长期记忆已存档的口径「这类文档 `.brp` 读入即 FreeCAD 显示口径，Document Placement 不是叠加变换」（P0-4 同类）。
2. 折叠语义：Body 链折叠把 baked 的终态修饰特征当累计叠加处理——`s7 cad.union(Pocket, Fillet__place)`。Fillet 的 Shape 本身就是链尖整体，应替换链头而非与 Pocket 求并。旋转移位后两者脱开，体积 47,083,088 = Pocket 2.356e7 + Fillet 2.3523e7，bbox y/z 互换；即使帧正确，union 也会得 2.356e7 ≠ 真值链尖 2.3523e7。

**修复方向（候选，需 parity 复跑验收）：**

- A. revival 的 root 提取对齐真值 `pick_roots` 语义：引用判定要覆盖 `<LinkSub>`/`<LinkSubList>`/隐式 BaseFeature（无 Link 的空 Base 累计链），可按「被任何其它 shape carrier 以任意属性引用」实现；
- B. 无 Body 文档的 terminal 集合不能只看 live vars——DN15 说明「无 op 消费关系的独立形状」也会全量入 compound，需要同一套引用过滤；
- C. TV 类：import_brep 终端不得再叠加 Document Placement；baked 修饰特征（Fillet/Chamfer 等）在 Body 链折叠中改「替换链头」语义。
- 注意 E6b 当年刻意排除 LinkSub 是为了对齐**旧** truth 对 Support 链的口径；本次真值已升级为运行时 InList 口径，Support 链中间件同样应被消费，因此 A 与真值同向，但仍需全量 parity 复跑确认没有翻案。

### 8.6 几何缺失型归因（实证，2026-12-19）

方法：freecadcmd 对象树探针（逐对象 solids 数与体积）+ `.brp` 按内核枚举序打印逐 solid 体积 + 生成代码落盘 + 候选运行 `measure:true` terminals 名册 + 库内附带 STEP 抽验（`Import.insert` 后聚合叶子）。逐件核对候选 STEP 体积构成。

**A 类（主根因）：冻结 `.brp` 载体经 `cad.import_brep` 时被「单零件收敛」静默截断为第一个 solid。**

`loadBrep`（`faijs/packages/core/src/brep/brep-ops.ts:989-1006`）对含 ≥2 个 solid 的 STEP/BREP 执行方案 §5.4「只支持单零件」降级：只返回 `solids[0]`，其余句柄 release；`multiSolidCount` 回传但**调用方 `import_brep`（`api/import-brep.ts:57`）直接丢弃**，无任何警告或 pending。于是凡走 `.brp` 冻结资产的 multi-solid 对象都只剩第一个 solid。实证：

- Simple door：`Window` 单对象 4 solids；从 FCStd 解出的 `PartShape1.brp` 逐 solid 体积 = [25137, 52663.5, 5687, 5687]，候选 STEP 恰为 1 solid 25137 = `solids[0]`；真值/库内 STEP/.brp 三者一致（4 solids 89174.5）。
- Simple window fixed：`Window071` 2 solids，`solids[0]`=7,680,000 = 候选体积。
- Faucet：候选 = Compound(3 solids) + Component(3 solids) 两个 import_brep 终端，体积 10,906.17 = `Compound.solids[0]` 5,453.09 + `Component.solids[0]` 5,453.09（精确）；丢失的是两个载体各自的另两个 solid（其中 151,824.16 的大件）。此件同时叠加 §8.5-A 的 LinkSub 漏收（Base 被复活成额外终端）。
- Raspberry Pi 4B：`Feature` 单对象 89 solids，无容器无 Body；候选 1 solid；库内附带 STEP 实测 89 solids 17288.406，佐证 `.brp` 资产本身完整，截断发生在导入端。
- SFR25_1K：`Scale004001`(5 solids)+5 个单 solid → 预测 6 = 实测 cs。
- pin-header 系：1x4 预测 = Array(4→1)+Array002(4→1)+Array003 原生逐 solid 4+Array002001(4→1)+Fusion/Pocket001003/Pad002/Pocket001002 各 1 = 11 = 实测；3x4 同构 = 19 = 实测。**不对称性**：转换器对可参数化重放的 `Part::Feature`（Array003/Array004）会逐 solid 原生重建（sketchOnPlane+extrude 展开），但对 `Part::FeaturePython` / 无特征历史的对象只能整块冻结 `.brp`，于是同样 12 solids 的 Array003 保住、Array002 丢掉 11 个。

**B 类：多 loose 根的文档没有聚合成单一 terminal，运行时按 P6 默认「只写最后一个终端」，其余零件静默丢弃。**

`cliRun` 的 `exportExecutionResult`（`faijs/packages/core/src/node-host/cli.ts:1232-1236`，多终端默认分支）只导出 `solidExportable` 的最后一项，其余仅在 `exportLines` 里点名。axial-bearing 铁证：模型含子模块 `Body.fai.js`（`assembly = cad.union(Pocket, PolarPattern)`）与 main 里 4 个 loose 变量；`measure` 名册列出 terminals = assembly、Cylinder、Array、Clone__place、Clone001__place；而产出的 `out.step` 只有 1 solid、体积 417.8318 = 最后一个 terminal `Clone001__place`。转换器既没把 Body 与 loose 根聚合成一个根，也没让 loose 件进入同一 terminal。

**C 类（交互放大）：Body 链折叠把终态修饰特征当累计叠加；assembly 的 `dropSubsumed` 判据与真值不齐。**

axial-bearing 的 `Body__chain = cad.union(Pocket, PolarPattern)` 得 417.832（= Pad 体积），真值 Body 链尖 252.832——与 §8.5 TV_50inches 的「baked 修饰特征应替换链头而非 union」同型（polar pattern 亦为修饰特征）。pololu（46→13）、DFN-8（22→7）、Mabuchi（13→12）、terminal-block（41→28）在 A 类之上还差 ±1~2 solids，来自 assembly 成员折叠/`dropSubsumed` 体积-包含判据与真值 InList 口径的分歧（如 pololu 粗算 14 vs 实测 13），不改变主归因。

**库内附带 STEP 不是普遍裁决参照**：pololu-A500 的库内 step 实测只有 37 solids（= 顶层 Compound004 的完整体积 952.225），它本身就是「只导局部对象」的产物，与真值 46 不等；Raspberry Pi 4B / Simple door 的库内 step 则与真值同口径（89 / 4 solids），可用于佐证资产完整。

**修复方向（候选，需 parity 复跑验收）：**

- D. 平台 `import_brep` 保留多 solid：或在 op 层增加多-solid 语义（返回 compound / 支持索引参数），或至少把 `multiSolidCount` 上报为运行警告，消除「静默」。转换器对 multi-solid 载体可按内核枚举序拆成每 solid 一条资产 + 一条 terminal（`cad.compound({members:[...]})`），与既有 `Array003` 的 per-solid 路径统一。
- E. 转换器对「Body + 多个 loose 根」以及「多个互不引用的 loose 根」必须生成顶层 terminal `cad.compound`，对齐真值 `pick_roots` 的多根集合；仅当文档天然单根时才允许单 terminal。
- F. Body 链折叠把 pattern/fillet/chamfer 一类终态修饰特征改为「替换链头」（与 §8.5-C 同一修复），并复核 `dropSubsumed` 的成员折叠判据是否应与真值共用「引用包含」而非体积包含。

### 8.7 轮廓差异型归因（实证，2026-12-19）

方法：逐件把真值 STEP 与候选 STEP 用**同一个** FreeCAD 导入器（`Import.insert` + 与 `parity-judge-fc.py` 相同的容器/基准过滤）量 shape/solid/逐面不变量，交叉核对生成代码落盘（临时工具 `out/dump-model.ts`）、FCStd 属性探针（`Part::Box` 尺寸、对象 InList/OutList、Placement）与 `.brp` 头 `Locations`。12 件轮廓差异型只有两种根因（A 链轮保守框假象 10 件、B `Part::Box` 参数互换 2 件）；另把 3 件在归因中一并定案的相关缺陷（C 真值陈旧 Shape、D 草图附着偏移丢失、E DFN-8 双缺陷）记在同节。

**A. ISO606 链轮 10 件：环面（Toroid）保守 BoundBox 假象——几何其实一致。**

z08/z10/z11/z18/z20/z21/z28/z30/z31/z38 全部 worst 0.0399~0.2565，且全部来自 bbox 尺寸项；dv≤4.3e-9、dA≤4.3e-9，solids 1→1。逐件检查超界面（face.BoundBox 超出该面顶点范围）：**所有超界面都是 Toroid 面，且每个 torus 面都超界**（z08：18/18；z10：22/22；z11：20/24；其余同型）。这些环面来自 Groove 车槽的齿根圆弧（Tr=5 弧绕轴线旋转生成）。真值侧 bbox 是紧的（z11 ±9.9499 = De/2），候选侧放大到 ±11.2912，但候选导入后的**顶点范围与真值一致**（±9.9237 vs ±9.9499；齿顶 9.95 在 Pad-only 测量中同样到达）。结论：同一几何、同一 OCCT 内核，差别只在 STEP 写法——真值 STEP 由 FreeCAD 导出（环面在导入侧得紧框），候选 STEP 由 faijs/OCCT-wasm 导出（环面的未裁剪参数域被导入器算成保守框）。**这是判定口径/导出器问题，不是齿形几何分歧**：该类占 MISMATCH 的 10/31，是最大的单一「假 MISMATCH」来源。建议 judge 增加「顶点范围」或最优 bbox 通道复核，或要求导出端写裁剪参数域；修复前不应把它计入转换缺陷。

**B. xtal-2016 与 T-slot 圆螺母：`Part::Box` Length/Width 互换（真实缺陷）。**

- xtal-2016：FCStd `Box` 为 Length(X)=1.6、Width(Y)=2、Height(Z)=0.9，生成代码却发 `cad.box({ width: 2, depth: 1.6, height: 0.9 })`——width/depth 恰好互换。box 体积与表面积对 L↔W 互换不变，于是 dv=0、dA=2.1e-16，只有外廓换向：候选 bbox xMax=0.8 vs 真值 0.5（x 向差 0.3），质心 x 偏移 0.065（相对 scale）。
- T-slot_2020_round_roll-in_nut_M5：FCStd `Box` Length=13.5、Width=6，生成 `cad.box({ width: 6, depth: 13.5, ... })`，y 向外廓 13.5 vs 真值 7 → dSize y=0.4815；dv=1.7e-7，另有 dA=9.6%（该 Box 参与的融合体表面构成随之改变）。
- 位置：`feature-translate.ts` 的 `Part::Box` 分支把 Length 写进 depth、Width 写进 width（约 1861-1877 行）。修复：`width ← Length`、`depth ← Width`。

**C. Generic siphoned box：真值侧陈旧 Shape（转换器无错）。**

保存态 FCStd 里 `Pad002.Shape` 竟是「Pad001 − spoke2」（差值恰 166,190.251 = π·23²·100）；freecadcmd recompute 后 Pad002=2,768,940.38、PolarPattern=3,070,163.0、Pocket=838,061.39。v3 真值取的是保存态（786,604.43），候选 838,029.105 与 **recompute 后**真值相对差 3.85e-5（NEAR 带内），与保存态差 6.5%。复算口径还证明 FCStd PolarPattern = 基态 ∪ 7 个旋转 tool，候选口径 C（Pad001 ∪ 8 份）与 recompute 后一致。结论：转换器语义正确，属**真值采集需防陈旧 Shape**（建议 truth worker 先 recompute 再取 Shape，或至少在 AddSubShape 为负/异常时告警）。残余 3.85e-5 仍高于 MATCH 门限，来源待查（疑 STEP 写出/布尔噪声），但方向明确。

**D. Block_and_3_pile_assembly：草图附着偏移丢失 50mm（真实缺陷）。**

真值 `Extrude_Sketch`（Part::Extrusion）bbox z=[-5950,+50]——草画面在 z=+50、沿 −z 拉伸 6000。生成代码 `Sketch304` 的 `plane.origin=[0,0,0]`，`cad.extrude(Sketch304,{length:6000,normal:[0,0,-1]})` 从 z=0 起拉 → 候选 z∈[-6000,0]，zMin 比真值低 50，dv=3.13e-3。体积差精确吻合三根 r500 桩各差 50 高：ΔV=117,809,724.5 = 3·π·500²·50（实测 ΔV=37,780,263,564.5−37,662,453,840.0）。根因：转换器合成 A3 平面帧时丢了 Sketch304 的附着偏移（应为 [0,0,50]）。

**E. DFN-8-6x5mm：两处独立缺陷叠加（22→7 solids，dv=4.65%）。**

1. **`cad.import_brep` 单零件收敛**（同 §8.6-A）：`Array=import_brep("PartShape9")`（8 solids/0.702）与 `Clone001=import_brep("PartShape14")`（9 solids/3.57151）被 `loadBrep` 截为各 1 solid，丢 15 个实例；候选因此仅 7 solids / 84.12mm³ vs 真值 22 solids / 88.218mm³。
2. **`cad.place(Clone__place,…)` 二次施加**：`Clone` 是 Draft `_Clone`（`Objects`→`Pocket`），Document Placement=(0.00454014,0.0117579,0.0465888)，而资产 `PartShape15.brp` 头 `Locations` 已内嵌同一平移；真值直接读 `o.Shape`（Placement 已烘焙，bbox z=[0.0466,0.9466]），转换器又发一次 place → 候选 Clone z=[0.0932,0.9932]。**Converter 侧根因**：`codegen.ts` 的 `isPrePlaced = (prePlacedAssets?.has(name) ?? false) && childShapeAssets.has(name)`（约 752-753 行）——`prePlacedAssets` 的 embedded==placement 判定本会命中 Clone，但 `childShapeAssets`（约 250-260 行）只收「被其它 shape carrier 依赖」的对象，而 probe 实测 `Clone.InList=[]`（无任何引用者），于是跳过条件不成立、place 照发。该 `childShapeAssets` 限制是旧真值口径（truth 在原始 `.brp` 上再叠 Document Placement，HBS_assembly Cut002）的遗留；现行 `fcstd-truth-worker.py` 已改为直接读 `o.Shape`（Placement 已烘焙，见该文件 11-13 行注释），因此 **embedded==placement 的跳过应放宽到 root**。HBS_assembly 两件当年按旧口径调的，需在 parity 复跑中翻案验证。

### 8.8 复跑方式

```
node scripts/p1-truth-pipeline.ts --only out/p1-stratified-sample.txt --out out/truth --jobs 6
node scripts/p1-parity-run.ts --jobs 4
node scripts/p1-parity-judge.ts --truth out/truth --run out/parity-steps --out out/parity-results.jsonl --jobs 4
```

（本次实测因口径修正迭代了 truth-v2/v3；最终数字取自 v3，`out/` 下旧版目录保留作对照。）

### 8.9 L3′ 四样本 bbox/volume parity 补跑（2026-12-19）

口径同 §8.1–§8.3：freecadcmd 真值 v3、候选 `cliRun` 导出 STEP、judge 1e-5 相对容差。四件即 P0.5 的实证样本。**先做基线对照**：用 `git archive 23b90c2`（§6.1 之前）重跑同一生成代码 dump，Cloud_shelf / Chair / Hirth-joint-generator 三份模型与当前版本**逐字节一致**（SHA256：Cloud_shelf=`AE11919F…`、Chair=`689CE57C…`、Hirth-joint-generator=`762B387F…`），Kitchen_cabinet_base 在基线树直接转换失败（12 条 gap）。因此下述三件 MISMATCH 都是 §6.1 之前就存在的缺陷，不是本轮草图闭环引入。

| 样本 | converted | ran | solids（truth→候选） | worst | 判定 |
| --- | --- | --- | --- | --- | --- |
| Cloud_shelf | ✓ | ✓ | 6 → 4 | 0.7663 | MISMATCH（体积 +76.6%） |
| Hirth-joint-generator | ✓ | ✓ | 1 → 1 | 0.0361 | MISMATCH（zMax +0.464） |
| Chair | ✓ | ✓ | 10 → 10 | 0.4659 | MISMATCH（面积 +13.55%） |
| Kitchen_cabinet_base | ✓ | ✗（sweepRaw SWEEP_FAILED） | — | — | noRun |

**Cloud_shelf——重复/翻倍型（§8.5 同族）＋多 solid 修饰丢失。** 真值 roots 只有 Fillet（5 solids，342,528.8705）+ Unfold（340,207.4579），合计 682,736.3284、6 solids；候选 `compound([Pad, Bend, Fillet, Unfold])` = 4 solids / 1,205,896.8329，把累计链中间件 Pad(217,105.6975)、Bend(303,184.4052) 又并进了 terminal。机制与 E_clip/Tapa/DN15 相同：`collectShapeObjectLinkRefs` 漏收 `<LinkSub>`，被下游消费的 Pad/Bend 没有按真值 InList 口径被消费。另一处独立差异是 Cut/Fillet 本身：FCStd `Part::Cut` = 5 solids / 342,614.7112，`Part::Fillet` = 5 solids / 342,528.8705；候选 `subtract(Bend001, Extrude001)` 中 Extrude001 为 6 solids，却只切掉 85.84（345,485.113→345,399.272），且 `cad.fillet` 对多 solid 结果收敛成 1 solid。这不是 §8.6-A 的 `import_brep` 截断，而是参数化路径上的多 solid 布尔/修饰未保全，修复方向与 D（多 solid 语义）同族。bbox 完全一致、solids 数不等。

**Hirth-joint-generator——几何缺失型，§8.6-A 的精确复现。** 真值 Cut001 单实体 784.3322、zMax 4.22535；候选 790.1519、zMax 4.68953。FCStd 对象树探针：Revolution 1129.3781；Array(PartShape12) 1 solid / 1120.0844；Array001(PartShape13) **16 solids**；Cut 790.5399；Cut001 784.3322。`PartShape13.brp` 逐 solid 计数 = 16，经 `cad.import_brep` 只剩 `solids[0]`，第二次 subtract 只切掉 1 个齿：候选减量 0.388 = 单齿有效交叠，真值减量 6.2077 = 16 × 0.388（精确到四位小数）。这是主根因 A 在 L3′ 样本上的直证，也说明「每 solid 拆资产」的修复能同时救到齿数类零件。

**Chair——轮廓/放置差异型（§8.7 同族）。** solids 均 10、体积 Δ2.47e-11，但面积 +13.55%、worst 0.4659 全部来自 z 尺寸项。真值 roots 含零体积 Section/Shape2DView 面片（bbox ±1100、z[-150,1350]）；候选把这些 Section 又经 `cad.place([0,600,1000]/[0,600,0])` 二次搬移，bbox 撑到 y≤1700、z≤2350——违反长期记忆已存档的「`.brp` 读入即 FreeCAD 显示口径，Document Placement 不是叠加变换」，与 §8.7-E 的 Clone 二次 place 同型。实体本身也有放置差（座盘缺 +450 z、靠背轻微平移），故 COM 偏移、面积增大。

**Kitchen_cabinet_base——noRun。** 真值 45 solids；候选 converted=true 但运行失败于 line 66 `cad.sweepRaw(Sketch029, Sketch022, …)`（`SWEEP_FAILED: BRep_API: command not done`），属既有 sweep 缺陷，不进入 parity 判定。它的价值是反证基线：§6.1 之前连容器都不产出，当前至少 converted。

**小结**：四件再次给出同一结论——转换器自报 gaps=0 时仍可能几何不符。三件的性质各不相同：Cloud_shelf 是累计链中间件重复计入 terminal 叠加多 solid 修饰丢失，Hirth 是 `import_brep` 导入端的静默多 solid 截断，Chair 是 Document Placement 二次施加与实体放置差。L3′ 认证解决的是**准入与可追溯**，不为几何正确性背书（方案 §5.2 第 3 条），本节即为该论断的实证。
