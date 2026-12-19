# P1 缺陷修复验收 + §6.2 边血统对照实验

- 日期：2026-12-20
- 归属：`C:\my\Faicad\faijs-freecad`；对应方案 `docs/plans/2026-12-18-full-fcstd-conversion-plan.md` §6.2 / §9 P1
- 基线：`out/p1-baseline.json`（git `dfa802b`，12-19 分层抽样，见 `docs/analysis/2026-12-19-p1-stratified-baseline.md`）
- 工作树：HEAD `27e99ab` + 本批未提交改动（`src/codegen.ts`、`src/feature-translate.ts`、`src/edge-remap.ts` 及各自测试）
- 语料：`C:\git\F-CAD\FreeCAD-library`

---

## 1. 本批改动

四项目定案缺陷修复（A/C/B/E，详见方案 §8.5/§8.6 归因）：

| 项 | 缺陷 | 修复 |
|---|---|---|
| A | `collectShapeObjectLinkRefs` 只收 `<Link>`/`<Object link\|element>`，漏 `<LinkSub>`/`<LinkSubList>` 与隐式 BaseFeature；revival 把被 LinkSub 引用的累计链中间件误当 truth root 复活 | 补三类引用提取，对齐真值 `pick_roots` 的 InList 消费语义 |
| C | `isPrePlaced = prePlacedAssets.has(name) && childShapeAssets.has(name)` 过窄，无引用者的 Clone/Section 冻结 `.brp` 被二次 `cad.place` | 去掉 `childShapeAssets` 限制，并在 revival 边界检查 `prePlacedAssets` |
| B | `feature-translate.ts` 把 FCStd `Length(X)/Width(Y)` 写成 `box({width:Width, depth:Length})`，外廓方向互换 | 改为 `width ← Length`、`depth ← Width` |
| E | 多 loose 根文档未生成顶层 terminal compound，`cliRun/exportExecutionResult` 默认只写最后一个终端 | 转换器侧生成顶层 terminal compound |

另加 §6.2 treatment：`edge-remap.ts` 增加 Revolution/Groove 旋转重放（`kernel.revolve` 面绕轴转弧度），复用 `buildProfileFace`/`resolveAxisRef`（后者从 `feature-translate.ts` 导出，与运行期同一函数）。

---

## 2. 300 件 parity 验收（四段链）

复现：`scripts/p1-truth-pipeline.ts` → `p1-parity-run.ts` → `parity-judge-fc.py` → `p1-parity-judge.ts`（rows 按 rel resume）。

| 世代 | pairs | MATCH | MISMATCH | 无真值 | 未跑通 | 缺产物 |
|---|---:|---:|---:|---:|---:|---:|
| v3 基线（12-19） | 243 | 212 | 31 | — | — | — |
| p1fix（本批，含 §6.2 treatment） | 246 | 218 | 28 | 2 | 52 | 0 |

逐行对比（`out/_cmp-parity.cjs`）：`stillMatch=212`、升级 5 件、MATCH 退化 **0**、两代皆 MISMATCH 26、新出现 3 行。

升级 5 件：`xtal-2016`、`Waterproof_case/Tapa`、`T-slot_2020_round_roll-in_nut_M5`、`E_clip_10mm`、`DN15_FIG_130`（后三件即报告 §8.5 的重复/翻倍型；`Tapa`/`xtal` 为 §8.7 轮廓型）。

新出现 3 行均为此前未跑通：`Sprocket ANSI simplex ½x⁵⁄₁₆ z76`（MATCH）、`Circular_duct_reduction`（MISMATCH worst 0.587）、`Sprocket ISO606 simplex 8x3,0 z40`（worst 0.036）。后两者是新增可跑件，不是回归。

**结论：MISMATCH 31 → 28，净降 3，无 MATCH 退化，达成「MISMATCH 下降」验收。**

---

## 3. §6.2 边血统对照实验

### 3.1 设计与样本

方案 §6.2 门：fcstd-port 20–50 件含 fillet 产品对照，桶降 ≥30% 再替换。本次以 300 件分层样本中**基线含 `lineage-unresolvable` gap 的 30 件**为样本（`out/_lineage-list.txt`），逐件 `convertFcstdFile`，同文件、同桶口径对比。

为避免「P1 修复」与「§6.2 treatment」混淆，做了**隔离 A/B**：在 `edge-remap.ts` 的 Revolution/Groove 分支插入临时探针（env `__FAIJS_LINEAGE_BASELINE_PROBE__=1` 时复刻 v1「not supported in v1」行为），跑出 `out/_lineage-baseline-iso.jsonl`，随后删除探针并核验（`rg` 无残留）。两侧代码仅差 treatment。

### 3.2 结果

| 指标 | 隔离基线 | treatment | 变化 |
|---|---:|---:|---:|
| raw lineage reason | 88 | 88 | 0% |
| 含 lineage gap 产品 | 30 | 30 | 0% |
| 其中 Revolution/Groove unsupported | 45 | 0 | −45 |
| total gaps（全类别） | 348 | 348 | 0% |

逐行差异 **0 行**——即没有任何一件产品的 gap 集合发生变化，只有 reason 文案改变。

### 3.3 归因：桶没降，是「换名字」

treatment 后 lineage 桶构成（30 件）：

| reason | 基线 | treatment |
|---|---:|---:|
| frozen EdgeN degenerate (vertex count 1) | 18 | 63 |
| frozen EdgeN matched N replay edges (need exactly 1) | 13 | 13 |
| Pad/Pocket Type=UpToFirst not replayable | 5 | 5 |
| Body-less PartDesign base … | 4 | 4 |
| cumulative intermediate node | 2 | 2 |
| Mirrored: frozen member .brp missing | 1 | 1 |
| Revolution/Groove replay not supported in v1 | 45 | 0 |

63 条全部是 `vertex count 1`——即**闭合圆边（整圆只有一个 seam 顶点）**，被 `matchEdgeOrdinals` 的 F-2 守卫拦下。该守卫是 2026-10-07 桶复测后的刻意收紧：静态指纹无法预见运行期 `edgeRef` 的 ordinal drift / no-role-lineage 拒绝，放松会让 8/16 产品由 gap 转 RUN-FAIL。因此 treatment 只是把「旋转不支持」推到了下游的下一道守卫，产品级结果不变。

### 3.4 结论与决定

**§6.2 门（桶降 ≥30%）未达成（实测 0%，且为换桶非降桶）。** 不宣告 §6.2 完成。

保留 Revolution/Groove 重放：它把 45 条显式能力缺口清零、让链得以推进到真正的下一道判据，且 300 件 parity 无退化；它是能力净增，但不是 §6.2 的解。

§6.2 的真正出口是方案 §7 第 4 项「fillet/chamfer 的边引用稳定性（按 lineage/TopoRef 选边）」——需要 faijs core 的运行期 TopoRef 能力，属 P2 立项范围；转换器侧过渡已到极限（F-2 之后无可静态判定项）。

---

## 4. 证据文件

`out/` 下（本机证据，非交付物）：`p1-baseline.json`、`parity-results-v3.jsonl`、`parity-results-p1fix.jsonl`、`parity-steps-p1fix/rows.jsonl`、`_lineage-treatment.jsonl`、`_lineage-baseline-iso.jsonl`、`_lineage-hist.cjs`、`_lineage-cmp.cjs`、`_cmp-parity.cjs`。
