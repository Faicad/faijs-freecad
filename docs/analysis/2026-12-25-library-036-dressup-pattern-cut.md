# library 036：dressup 原件按 AddSubShape 切除 + 阵列减性布尔共盖搭边

日期：2026-12-25（2026-12-27 复判更新）
样本：`fixtures/library/036.FCStd`（电机/减速器装配，56 solids）
真值：`out/library-truth/steps/0030-4ac8245d.step`
候选：`out/_reconv-036d/steps/036.step`（当前代码全链转换 + cliRun）

## 1. 结论摘要

036 的转换器侧缺陷有两条，均已修复：

1. **dressup 原件少切**（提交 de8b187）：`PolarPattern` 的 `Originals` 混入
   Chamfer/Fillet 时，转换器按「自发原件」误判，只补 occ−1 份。修复后三个
   `+2.258mm³` 的系统偏差全部消除。
2. **阵列减性布尔共盖搭边**（本次）：极/环阵列的减性折叠布尔没带 fuzzyValue，
   刀体远端盖与基体面精确共面时留下**零体积搭边**——单个 solid 面积
   `+74.2827mm²`（1044.1008 → 1118.3835）、faces +1，而体积几乎不变。补
   `fuzzyValue: 1e-6` 后逐位消除。

复判：**verdict 由 MISMATCH（worst 1.3088e-3）提升到 NEAR（worst 2.2891e-5）**，
solids 56 = 56，`sum|dArea|` 由 74.568 降到 0.2853（相对 5.0e-6）。

**MATCH 未达成，且 Converter 侧不可达**：唯一实质残差是 Body023（Fillet001 冻结件）
的 `+1.17676mm³`，占总量残差 1.1905 的 98.8%。该偏差是**跨内核 / 跨序列化 GProp**
噪声（详见 §5），不是转换语义缺陷；量级超过 1e-5 容差（需 |dv| ≤ 0.52mm³）。

## 2. 判定口径

`scripts/parity-judge-fc.py`（FreeCAD 1.1.4 执行，`FAIJS_VBBOX=1`）在 solid 通道比较
的是**总量**不变量：`worst = max(|dV|/V, |dA|/A, |dSize_i|/scale, |dCenter_i|/scale)`，
MATCH 要求 `worst ≤ 1e-5` 且 solids 数相等。所以「单个 solid 面积差 74mm² 但总量占比
1.3e-3」足以把整件压成 MISMATCH——必须逐 solid 配对看，不能只看总量。

## 3. 缺陷一：dressup 原件被当自发原件（已修，de8b187）

`PolarPattern007`（Body012）/`PolarPattern009`（Body018）的 `Originals` 列表为
`[Pad015, Chamfer004]` / `[Pad021, Chamfer006]`——混入 dressup（PartDesign::Chamfer）。
FC 重建对这类条目取 dressup 的 `AddSubShape`（被倒角移除的材料片）随阵列变换后
**从累积体切除**；而 `emitPolarPatternCalls` 的恒等副本排除判据
`o.name === baseName` 在 dressup 名字恰好等于 BaseFeature（dressup 就是链尖）时
把它误判成自发原件，只补 occ−1 份 ⇒ 每处少切一份 AddSubShape。

实测（FreeCAD）：`base = Chamfer004.Shape = 785.251494`，每份
`Chamfer004.AddSubShape = 0.376337`，`base ∪ 6×Pad015 − 6×AddSubShape =
971.86537`，与 FC 保存态 `971.865371` 逐位吻合。

修法：`planPatternOriginals` 对 dressup 条目读 `AddSubShape` 序列化文件并发射
`cad.import_brep` 预置刀体（缺失则显式 gap）；三处 pattern 发射的 `self` 判据统一
加 `!o.dressup`。回归见 `src/feature-translate.test.ts` describe
「library 036: dressup entries in pattern Originals cut their AddSubShape」。

## 4. 缺陷二：阵列减性布尔共盖零体积搭边（已修）

逐 solid 配对（按体积+bbox 贪心匹配，56/56 全配上）显示：修复前
`sum|dA| = 74.568mm²`，其中 **truth#44 → cand#49 一处就占 +74.2827mm²**
（面积 1044.1008 → 1118.3835，+7.1%），而该 solid 体积只差 `+0.00002mm³`——
典型的「多一张零体积面」，不是切少了。

定位到 `Body010` 的 `PolarPattern006`（`Revolution004 − Pocket011 → 11 份阵列切`）：

- 刀体是 `Sketch031` 的定长拉伸（`length: 2, normal: [0,-4e-16,-1]`），占
  z ∈ [47.7, 49.7]；
- `Revolution004` 在 z = 47.7 处有一条水平面（Sketch030 的 `y=47.7` 线段旋转而成）；
- 即**刀体远端盖与基体面精确共面**，而该条减性布尔只发了 `{ clearance: 0 }`，
  没有 fuzzyValue。

扫描 fuzzy（其余不变，`measure:true` 读 `PolarPattern006`）：

| fuzzyValue | 面积 | faces | 体积 |
|---|---|---|---|
| 0 / 1e-7 | 1118.383475 | 104 | 593.487070 |
| **1e-6** | **1044.100766** | **103** | 593.487023 |
| 1e-5 / 1e-4 / 1e-3 | 1044.100766 | 103 | 593.487023 |

阈值恰在 1e-6，与既有 `POCKET_PRISM_FUZZY` 的可行区间一致（该常量就是为 pocket
棱柱「刀体与基体共面/近共面」确立的）。因此**复用同一取值**，不另立阈值：

```ts
const PATTERN_CUT_FUZZY = POCKET_PRISM_FUZZY; // = 1e-6
// emitPatternCalls / emitPolarPatternCalls / emitCircularPatternChunked
params: o.additive ? {} : pdCutParams({ fuzzyValue: PATTERN_CUT_FUZZY }),
```

三处覆盖 LinearPattern（走 `emitPatternCalls`）、PolarPattern（自发原件分支与
分块环形分支）。加性原件仍是 `{}`（union 不受影响）。

## 5. 残余 #54（Body023）：跨内核 / 跨序列化 GProp，Converter 侧不可修

Body023 链头折叠为 `cad.import_brep(PartShape250)`（Fillet001 的结果，56 面含圆角
曲面），其后若干 Pocket 后单 solid 输出。逐 solid 配对中它是唯一的大项：

| 量 | 值 |
|---|---|
| truth#45 体积 → cand#50 体积 | 5252.1949 → 5253.3716（**+1.17676**） |
| 其余 55 个 solid 合计 dV | ≈ +0.0138 |
| 总量残差 | +1.1905（相对 2.289e-5，NEAR 但 > 1e-5） |

同一条 `PartShape250.brp`（FC 序列化的 Fillet001.Shape）交给两个内核：

| 读取方 | 体积 (mm³) | 面积 (mm²) |
|---|---|---|
| FreeCAD `Part.read(brp)` | **6122.582649** | 6641.687796 |
| occt-wasm `import_brep(text)` | **6116.404161** | 6640.736061 |

**同一份字节、同一拓扑（1 solid / 56 faces），解析体积差 6.178mm³（1.0e-3 相对）**
——这不是序列化损失，是两个 OCCT 实现对同一几何的解析积分差异。

更能说明问题的是 FreeCAD **自身**的 STEP 写出偏置：

| 路径 | Fillet001 体积 |
|---|---|
| FC 内存形状 | 6122.582649 |
| FC `exportStep` → 再 `Part.read` | **6112.317493**（−10.265） |

即真值生成路径（`fcstd-truth-worker` 用 FC `exportStep`）自己就对该 fillet 件带入
cm³ 级偏移。Body023 同样：FC 内存 saved 5262.543893 / recompute 5262.577199，
而真值 STEP 回读只有 **5252.194887**（−10.349）。occt-wasm 侧写出偏置不同
（其内存链 5256.648 → 候选 STEP 回读 5253.3716，偏置 −3.28）。三者叠加，最终
残差收敛到 +1.1768。

旁证：`MeshPart.meshFromShape`（LinearDeflection=0.02）对 FC 读到的 brp 与
FC 写出的 STEP **都**给出 ≈6114.41——三角化后两内核一致，唯有解析 GProp 积分
不一致，属病态积分核噪声。

结论：即使布尔语义完全正确，`worst` 也被这一项锁死在 ≥ 2.26e-5，**MATCH 不可达**。
要么 faijs 内核（occt-wasm）GProp/读写与 FC OCCT 对齐，要么真值改用 BREP 口径
（本件 `out/library-truth` 下只有 STEP，无 BRP 可比）。

## 6. 被否决 / 未被采用的方案

- **cap-shift（δ=0.5，刀体远端盖外移、长度 +δ）**：能把面积残差降到 5.0e-6
  （实测同 `out/_tmp-036-mkcap.mjs`），但刀体切深被加大 δ——当草图平面之外仍有材料
  时会**过切**，语义有风险；且对 MATCH 无贡献（#54 仍超限）。仅记录，不落地。
- **`glue: 1`**：反而更糟（该 solid 体积 593.487 → 479.696、面积 1118.383 →
  1855.743），弃用。
- **`unify` / unifySameDomain**：对搭边无效（`out/_tmp-036-mkunify*.mjs`）。
- **顺序切割（逐实例）与 occ=12（含恒等份）**：与基线逐位相同（worst
  0.0013088083477、faces 3385），排除「批量/恒等份」假设。
- **BREP 口径复判**：语料缺 truth BRP，无法执行；且估算表明即便换成 BREP 也
  消不掉这 6.18mm³ 的内核差。

## 7. 交付状态

- 代码：`src/feature-translate.ts`（dressup 判据 + `PATTERN_CUT_FUZZY` + 三处发射）、
  `src/feature-translate.test.ts`（dressup 回归 + pattern cut params 断言）。
- 036 复判：NEAR，worst 2.2891e-5，solids 56=56，`sum|dA|` 0.2853（相对 5.0e-6）。
- 遗留：仅 Body023 跨内核 GProp 一项，转换器侧无可修项，已定性归档。
