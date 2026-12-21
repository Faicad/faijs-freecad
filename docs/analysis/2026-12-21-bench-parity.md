# fixtures/bench 130 件全量转换与 parity 基线（2026-12-21）

## 1. 口径变更

用户裁决（2026-12-21）：**本项目不再参考 `../fcstd-port`**。所有测试案例来自本仓
`fixtures/`，进度度量只看 `fixtures/`。因此本报告的语料＝`fixtures/bench` 下全部
130 个 `.FCStd`（16.6 MB，已入工作区），不再是仓外 FreeCAD-library 的分层样本。

驱动与判据脚本都在本仓内、自洽闭环：

| 阶段 | 命令 |
|---|---|
| 转换 | `node node_modules/tsx/dist/cli.mjs scripts/bench-sweep.ts --dir fixtures/bench --out out/bench-v17 [--jobs 6]` |
| truth | `scripts/fcstd-truth-worker.py`（freecadcmd，逐件产 STEP） |
| 判定 | `node node_modules/tsx/dist/cli.mjs scripts/p1-parity-judge.ts --truth <truthDir> --run <runDir> --out out/bench-v17-parity.jsonl` |

判据沿用 `scripts/parity-judge-fc.py`：FreeCAD 侧算聚合不变量
（volume / area / bbox / com / solids），`worst = max(d_vol, d_area, d_size, d_center)`；
`worst ≤ 1e-5` 且 solids 相等 ⇒ MATCH，`≤ 1e-3` ⇒ NEAR，否则 MISMATCH。
注意 **delta 各分量都是相对量**（除以真值自身或尺度），不是绝对 mm 值——早期曾把
267c 的 `dvol=1.2677e-5` 误读成「绝对差 1.2677e-5」，实际是相对差（真值
2,558,561.01 mm³，候选 2,558,593.45 mm³，绝对差 32.44 mm³）。

## 2. 结果总览

`out/bench-v17/summary.json`：files=130 selected=130 converted=130 ran=130（无
skip、无 resume 跳过），6 jobs 用时 271 s。

`out/bench-v17-parity.jsonl`：pairs=130，noTruth=0 noRun=0 noCandidateStep=0。

| verdict | 数量 |
|---|---|
| MATCH | 118 |
| NEAR | 3 |
| MISMATCH | 9 |

130 件全部跑通、全部有可比对的 STEP 对，**零未决**。这是 fixtures/bench 口径下的
第一个完整基线。

### 版本演化（同一语料、同一判据，逐行 diff）

| 版本 | ok 件数 | MATCH | NEAR | MISMATCH | 备注 |
|---|---|---|---|---|---|
| v13 | 126 | 112 | 3 | 11 | 4 件尚未跑通 |
| v14 | 126 | 114 | 3 | 9 | — |
| v16 | 130 | 106 | 3 | 21 | 4 件跑通了，但引入 12 件 MATCH→MISMATCH 回归 |
| v17 | 130 | 118 | 3 | 9 | 回归清零，且较 v14 只多 4 件新增判定、零退化 |

v16 的回归与修复见 §4。v17 对 v14 的逐行 diff：仅 4 行 `None(None) → MATCH(...)`，
即此前未跑通、现在可判定的 4 件，无任何一行变差：

| rel | worst |
|---|---|
| freecad-2002df3ce7_reference | 5.617e-13 |
| freecad-20ed84daa5_reference | 7.924e-08 |
| freecad-4f4363246f_reference | 9.782e-12 |
| freecad-686f17ce17_reference | 4.828e-14 |

其中 2002df3ce7 是 planegcs OOM（§3.1），4f4363246f / 686f17ce17 是开口导线顺序
（§3.2）。20ed84daa5 也一并转 MATCH。

## 3. 本批新修的两个转换缺陷

### 3.1 planegcs OOM 的定性回退（2002df3ce7）

现象：该件草图图元数超过 WASM 固定 16 MiB 堆阈值（约 195 图元）时 planegcs 抛
`Aborted(OOM)`，整件转换失败 ⇒ 无候选、无法判定。

修法：`convert.ts` 在 solver 异常里识别 `/Aborted\(OOM\)|RuntimeError: abort/i`，
把该草图降级为 `level:'L1'`、`reason:'solver-oom-stored-profile(N loops)'`，并登记
`sketchContours`——用 FCStd 里保存的轮廓继续走后续特征链，而不是整件放弃。
该件由此可判定且 worst 5.6e-13（MATCH）。这是**显式 gap**：草图解算在本机不可
复现，几何取自存储态。

### 3.2 开口导线重排（4f4363246f / 686f17ce17）

现象：两件草图的 authored 几何顺序不是链序（共享端点被打乱），旧路径直接判为
不可开放线而放弃。

修法：新增 `src/sketch-open-wire.ts`，按共享端点把开口导线重排成链序后再走 Draft
分支；只处理确实开口（非闭合）的导线，不改变闭合轮廓行为。两件均转 MATCH
（9.8e-12 / 4.8e-14）。

## 4. PartDesign 特征自身 Placement 被 FreeCAD 忽略（v16 回归根因）

v16 把 `isPrePlaced` 从「root-only」收窄成通用抑制条件后，出现 12 件
MATCH→MISMATCH。定位链：12 件的 `Body.fai.js` 全部多出 `cad.place(Mirror4/Mirror6,
Rx90)` → 读模型发现 Body 的 Placement 恒等、而 Mirror 特征的 Placement 是 Rx90 →
实验证实**改特征 Placement 不影响几何**。

实验（`exp-pd-placement.py`，文档 6b54209a13）：把 `Mirror4.Placement` 从 Rx90 改成
Rx30 再 `doc.recompute()`，`Body.Shape` 的体积（156631.9194）、solids（1）、
optimalBoundingBox（[-43,-14,-70.5]..[43,26,70.5]）**逐位不变**。

结论：FreeCAD 只在 **Body 层**应用 Placement；PartDesign 特征的帧由它的草图
carrier 承载（Pad/Pocket 用 Sketch 的 Placement 变换轮廓）。因此 M8.3 对
`PartDesign::*`（除 Body）不能回落到 `placements.get(name)`，否则给累计链中间特征
多叠一帧。该件表现：候选 bbox y/z 各偏 0.70/0.72，而真值与 v15（不 place）逐位相同。

修法（`src/codegen.ts`）：

```ts
const ownPlacementIgnored =
  obj.type.startsWith('PartDesign::') && obj.type !== 'PartDesign::Body';
const pl =
  (sketchIsSketchObj ? placements?.get(sketchLink) : undefined) ??
  (ownPlacementIgnored ? undefined : placements?.get(name));
```

即：草图链接的特征取**草图**的帧；Mirrored/PolarPattern 等无草图链接者**沿用其输入
已有的帧**，不发 place。v17 复跑后 12 件全部回到 MATCH。

### 4.1 `prePlacedAssets` 的语义边界

同批收紧的另一条：`prePlacedAssets` 的成立条件是「我们发射的几何**就是**那份
`.brp`，其头部已含该帧」——只有 `cad.import_brep` 路径成立。草图重建的 PartDesign
特征（`cad.extrude`/`cad.revolve`/…）根本不读自己的 Shape `.brp`，若让它们命中
skip，重建体就滞留在草图局部系。2002df3ce7 实测：Pad 的 .brp 内嵌 Rx90 与其自身
Placement 全等 ⇒ skip 命中 ⇒ 候选 bbox z[0,8]、真值 y[0,8]，体积/面积/实体数却逐位
相同。故 `isPrePlaced` 增加 `verdict.calls.at(-1)?.op === 'cad.import_brep'` 条件。

## 5. 三件特殊件的裁决口径

### c85f6c45b8 —— 非问题

v17 直接 MATCH（worst 9.28e-7）。此前把它列为观察对象是基于更早版本的中间数据，
无需处理。

### 267c305ba0 —— NEAR（真实微差，留观察桶）

NEAR，worst 1.268e-5（刚过 1e-5 门）。特征：d_vol=1.268e-5、d_area=7.1e-8、
bbox/com 逐位一致（~1e-17），solids 1=1。属**真实的微小体积差**（不是判据噪声）：
真值 2,558,561.01 vs 候选 2,558,593.45 mm³。按现行硬门它落 NEAR；不建议为迁就它
放宽门（会把 5d04/65b5 之类 1.7e-3/2.2e-2 的真差异一起放进来）。

### 805633e8a2 —— 面贴齐多 solid 未融合（KNOWN-GAP）

MISMATCH，worst 2.448e-2，但性质与其余不同：

- d_vol = **1.045e-8**（体积和与真值实质一致），d_size/d_center ~1e-16；
- solids **t=1, c=6**（候选 6 个 solid 拼成 87×87 板，bbox 与真值一致）；
- d_area = 2.448e-2（候选多出的贴合面计入面积）。

即：候选把 6 块完型拼合保持为 6 个独立 solid，真值把它们融合成 1 个。根因是
**共面贴齐 fuse 的容差语义差异**——草图坐标含 `-37.50000004733561` 这类 1e-7 扰动，
两侧内核对「贴齐面是否合并」的判定不同。按 AGENTS.md 口径记为显式 KNOWN-GAP，不
发货承诺。

## 6. 剩余清单（9 MISMATCH + 3 NEAR）

| rel | verdict | worst | solids t/c | d_vol | d_area | 形态 |
|---|---|---|---|---|---|---|
| freecad-066c381c7c | MISMATCH | 6.46e-3 | 1/1 | 3.16e-3 | 6.46e-3 | 同实体，体积+面积同向偏大 |
| freecad-5d04abdda7 | MISMATCH | 1.76e-3 | 1/1 | 8.69e-5 | 1.76e-3 | 面积差主导 |
| freecad-65b5cf6dcd | MISMATCH | 2.20e-2 | 1/1 | 9.33e-3 | 2.20e-2 | 体积+面积同向偏大，z 尺寸 3.9e-3 |
| freecad-9749149002 | MISMATCH | 1.11e-1 | **1/2** | 4.56e-2 | 1.11e-1 | 多一个 solid |
| freecad-b9f43105fd | MISMATCH | 2.10e-2 | **1/2** | 2.10e-2 | ~1.8e-15 | 多一个 solid（体积差即来自它） |
| freecad-bcbf814b12 | MISMATCH | 7.31e-2 | 1/1 | 7.31e-2 | 6.82e-2 | 完整体积差，bbox 一致 |
| freecad-ba7b2958b8 | MISMATCH | 1.13e-1 | 1/1 | 1.13e-1 | 7.14e-4 | 体积 +11%，bbox 一致 |
| freecad-ea59801f26 | MISMATCH | 2.71e-2 | 1/1 | 2.71e-2 | 1.47e-2 | 体积+面积同向 |
| freecad-805633e8a2 | MISMATCH | 2.45e-2 | **1/6** | 1.05e-8 | 2.45e-2 | 面贴齐未融合（§5） |
| freecad-267c305ba0 | NEAR | 1.27e-5 | 1/1 | 1.27e-5 | 7.10e-8 | 微差（§5） |
| freecad-d35fc31114 | NEAR | 8.97e-4 | 1/1 | 8.52e-4 | 8.97e-4 | bbox 一致 |
| freecad-ea9e0049d3 | NEAR | 8.42e-4 | 1/1 | 8.42e-4 | 5.82e-4 | y 尺寸 6.9e-4、com y 偏 3.4e-4 |

除 8056 已定性为 KNOWN-GAP、267c 定性为真实微差外，其余 7 件 MISMATCH 与 2 件
NEAR 均为**同实体/少实体之外的实体级或体积级差异**，本批只做清单化留痕，未逐一
深挖；它们不阻塞「130 件全部可转换、可判定」这一目标，也不改变 v17 的验收结论。

### 6.1 逐件取证（FreeCAD 1.1.4 逐 solid 实测，2026-12-21）

9 件全部 `ok=true / ran=true`，所有草图 `l0=total`、无 baked/l1/checkErrors——
不是转换失败，而是几何语义差异。按形态分两类。

**A. solids 数不等 3 件**（判据硬条件，必然 MISMATCH）

| rel | t/c | 逐 solid 实测 |
|---|---|---|
| 805633e8a2 | 1/6 | 6 块体积和 3803.788 = 真值 3803.7873（d_vol 1e-8），面积和 5285.11 vs 5158.85（未融合贴合面）。§5 已定性 |
| 9749149002 | 1/2 | 分裂面 x≈−9.745：solid0 x[−9.740,28] vol 506.1001/area 727.77，solid1 x[−28,−9.750] vol 349.0247/area 429.22；**体积和 855.12 比真值 895.96 少 40.84（−4.56%），面积和 1156.99 比真值 1301.22 少 144.2（−11.1%）**——不只分裂，还缺料。件内含 Mirror6/Mirror8/Mirror10 与 `Revolve9`（axis [0,−1,0]，angle 2π） |
| b9f43105fd…_target | 1/2 | 主 solid vol **827.0139**/area 1390.826 + 独立小块 vol **8.5968**/area 30.302；真值 818.4171/1421.129。**827.0139 − 818.4171 = 8.5968，恰等于那块小 solid 的体积**；两块面积和 1421.128 与真值 1421.129 逐位相同。即候选把同一边界拆成「过盈的主件 + 独立小片」，净效果是重复计入 8.5968 mm³（d_vol 2.10%）。该件的 `_base` 变体 MATCH |

**B. solids 相同、bbox 基本一致、内部几何差 6 件**

| rel | d_vol | d_area | 形态与候选特征 |
|---|---|---|---|
| 066c381c7c | +0.32% | −0.65% | 4 条 `cad.import_brep`（Loft3/Sweep4/Loft5/Sweep6 冻结资产）——冻结曲面回读后与真值有细微轮廓差 |
| 5d04abdda7 | +0.009% | +0.176% | 纯 extrude/union/subtract ×18；面积差主导、体积几乎对 |
| 65b5cf6dcd | +0.93% | −2.20% | 7 处 `cad.mirror`；z 向 58.396→58.0 差 0.396（bbox 唯一不等者） |
| bcbf814b12…_target | +7.31% | −6.82% | 含 revolve；`_base` MATCH。target 相比 base 多出 `Extrude5_cut`（`upTo:"next"` + `baseFeature: Revolve3`）减性与 Extrude6/Extrude7 链——**UpToNext 口袋深度未复现** |
| ba7b2958b8 | +11.29% | +0.07% | 17 草图 / 18 拉伸 / 12 减 / 5 加，其中 **5 处 `upTo:"next"` 口袋**；体积显著偏大 ⇒ 部分口袋切少了料，bbox 与 com 几乎不变 |
| ea59801f26 | +2.71% | +1.47% | 8 拉伸，含 1 处 `upTo:"next"`（`Extrude1_cut`）；体积+面积同向偏大 |

归纳：B 类 6 件中 **4 件的候选里出现 `upTo:"next"` 口袋**（bcbf / ba7b×5 / ea59 / 65b5×2），
且全部表现为「候选体积偏大」——与「UpToNext 终止面解算比 FreeCAD 浅」方向一致，是
下一轮最值得优先复现的单一构造。其次 066c 属冻结 Loft/Sweep 资产的轮廓精度、65b5 的
镜像+尺寸组合各占一件。A 类的 9749 是「分裂 + 缺料」，b9f4 是「过盈 + 独立小片」，
两者都指向布尔在近贴齐/近切触条件下的行为差异（与 8056 同源，但表现更重）。

这两类都不改变 v17 的验收结论（130 件全部可转换、可判定，零未决）；它们是
**下一轮修复的目标清单**，不是当前基线的阻塞项。

## 7. 交付物与可复现性

- 转换产物：`out/bench-v17/`（rows.jsonl + summary.json）
- 判定结果：`out/bench-v17-parity.jsonl`
- 代码改动：`src/codegen.ts`（PartDesign Placement 规则、isPrePlaced 边界）、
  `src/convert.ts`（planegcs OOM 回退）、`src/feature-translate.ts` +
  `src/feature-translate.test.ts`（开口导线）、`src/sketch-open-wire.ts`（新增）、
  `scripts/parity-judge-fc.py`、`src/corpus-root.ts` / `README.md`（语料口径表述）
- 全量临时探针已清理（scripts 104 个 `_probe/_cmp/_diag` 文件、out/_tmp 594 文件）

回归锚：`npx vitest run` 中本批相关用例通过；唯一 suite 失败为既有环境问题
`Cannot find package '@faicad/faijs-mesh/node' imported from src/to-fcstd/rehearse.ts`
（该文件非本批改动，未安装缺失包）。
