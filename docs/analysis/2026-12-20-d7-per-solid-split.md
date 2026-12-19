# D/§7 多 solid 冻结资产的 per-solid 拆资产过渡

- 日期：2026-12-20
- 归属：`C:\my\Faicad\faijs-freecad`；对应方案 `docs/plans/2026-12-18-full-fcstd-conversion-plan.md` §7 / §8.6 D 项
- 前序：`docs/analysis/2026-12-20-p1-fixes-lineage-ab.md`（A/C/B/E 修复 + §6.2）
- 语料：`C:\git\F-CAD\FreeCAD-library`，300 件分层样本 `out/p1-stratified-sample.txt`

---

## 1. 缺陷

faijs@0.50.2 的 `cad.import_brep` 走 `loadBrep(kernel, buffer, { allowNonSolid: true })`，对 multi-solid BREP **静默只取 `solids[0]`**，不抛错、不记账。含多 solid `.brp` 的文档因此整块丢 solid，parity 判 MISMATCH。

本地 core 0.51.1 已修（`multiSolid:'all'` + `W_IMPORT_MULTI_SOLID`），但 npm 最新 0.51.0 不含该修复（已 pack 验证）。在 core 修复发布前，采取**转换器侧过渡**：发射前把每个 solid 拆成独立资产，聚合成一条 `cad.compound`，保持原 out 变量与下游引用不变。

分层样本实测（`out/_ms-probe.ts`）：57/300 件含多 solid 资产，共 372 个，`maxSolids=144`；剩余 MISMATCH 中 25/28 涉及多 solid 资产（Simple door 4→1、Raspberry Pi 4B 89→1、Simple window 2→1、Faucet cv=2×5453.09、SFR25 10→6 等）。

---

## 2. 实现（四段链路）

| 段 | 文件 | 内容 |
|---|---|---|
| D1 | `src/brep-solids.ts`（新增） | occt-wasm L1 拆 solid 的纯函数：`splitBrepIntoSolids` / `collectMultiSolidSplits` / `brepAssetKey`。**只做拆**：不判断要不要拆、不写容器、不登记。任何一步失败返回空数组 ⇒ 调用方回退整块 import（宁可不改善，不丢几何）。内核按需初始化，无候选时不付成本。 |
| D2 | `src/codegen.ts` | `generateModel` 末位新增 `splitBrepAssets`。在全部 `verdict.calls`-relative 处理（M8.3 place、Body chain fold、BODY_CHAIN_BASE 重定向、H7 guard）之后、`results.push` 之前，把命中的 `cad.import_brep` 展开为 N 条 import + 一条 `cad.compound`（`inputs` = 成员 vars、`noPositionalArgs:true`、`params.members` 以词法变量名传递）。原 out 变量不变，故下游引用、放置与链头语义等价。同步 `verdict.calls` 保证 callBody 路由与账本完整。 |
| D3 | `src/convert.ts` | 两遍翻译：先 `emit()` 收集真正会被 import 的 asset key，只对这些 key 拆（避免无谓的内核初始化与容器膨胀）；`emit(found)` 重跑。容器写母资产 `<key>.brp`（provenance 锚点，字节与原 `.brp` 一致）+ 逐 solid 的 `<key>@s<i>.brp`（latin1 往返保持字节不变），后者记入 `entry.splitAssets`。 |
| D4 | `src/container.ts` / `src/l3-prime.ts` | `ObjectMappingEntry.splitAssets?: {asset, sha256}[]`。L3′ 从「一对象一资产」扩到「一对象多资产」：新增 `certifiedAssetFor`（母资产或 `@s<i>` 拆分资产任一命中即可）、覆盖检查（未覆盖 ⇒ `not covered by the L3-prime registration`）、以及拆分资产的死登记检查（防复制回潮）。 |

拆分资产命名 `<母key>@s<i>`；母资产仍是 `provenance.asset` 登记锚点。纯度政策不回潮：未登记仍拒、死登记仍拒。

---

## 3. 验证

单测 `src/brep-split.test.ts` 12/12 通过，覆盖三段：假内核下拆 solid 与句柄释放、加载/序列化失败回退、批量只报存在且 >1 solid 的 key 且内核只初始化一次；codegen 展开后 out 变量不变 / 聚合在成员之后 / `params.members` 词法传递 / 单 solid 与未知 key 不展开；L3′ 放行全登记、拒篡改哈希、拒死登记、拒未登记成员。

`npm run typecheck` 无错误；`npx vitest run` 全量 **604 passed / 26 skipped / 42 files**，无回归。

代表件 convert→run→parity（`out/d6-steps`）：4 件全部 `converted=true ran=true checkErrors=[]`。容器实测 Simple door `PartShape1` + `@s0..@s3`，RPi4B `PartShape` + `@s0..@s88`。

---

## 4. 300 件 parity 验收

复现：`scripts/p1-parity-run.ts --only out/p1-stratified-sample.txt --out out/d-full-steps` → `scripts/p1-parity-judge.ts --truth out/truth-v3 --run out/d-full-steps`。

**真值口径说明**：判定必须用 `out/truth-v3`（与 v3 基线、p1fix 同一代真值）。`out/truth` 是更早的退化代——例如 ISO4762 螺钉被 truth worker 误取减性特征 `Pocket` 的工具形状为 root（M3x8 体积 14.53 / solids 1，而真实为 239.0 / solids 2），用它裁决会把 42 件螺钉误判为 MATCH→MISMATCH。本报告所有数字均基于 truth-v3。

| 世代 | converted | ran | pairs | MATCH | MISMATCH | 无真值 | 未跑通 |
|---|---:|---:|---:|---:|---:|---:|---:|
| p1fix | 254 | 243 | 246 | 218 | 28 | 2 | 52 |
| D/§7 | 262 | 249 | 248 | 223 | 25 | 2 | 50 |

逐行对比（`out/_cmp-d7.cjs`）：`stillMatch=218`、升级 4、新增可跑且 MATCH 1、**MATCH 退化 0**、两代皆 MISMATCH 24、新增可跑 MISMATCH 1。

升级 4 件全部是「solids 数恢复 + 体积差 ~1e-14」的直接后果：

| 文件 | p1fix cand/truth solids | D cand/truth solids | p1fix dVol | D dVol |
|---|---|---|---|---|
| Simple door | 1 / 4 | 4 / 4 | 7.18e-1 | 0 |
| Simple window fixed | 1 / 2 | 2 / 2 | 3.55e-1 | 5.0e-15 |
| Faucet_Lorenzetti_Banheiro | 1 / 3 | 3 / 3 | 9.66e-1 | 5.4e-14 |
| SFR25_1K | 6 / 10 | 10 / 10 | 4.96e-1 | 6.9e-14 |

Raspberry Pi 4B 仍是 MISMATCH，但缺陷本身已消除：solids 1→89、dVol 5.69e-1→2.11e-9、worst 0.674→0.130。残余差异只在面积（30614 vs 26638）与 bbox y 向（16.34 vs 15.607），属既有「轮廓差异型」（候选 STEP 曲面参数域/保守 BoundBox，见 MEMORY 中 ISO606 链轮条目同类），不是 D 项。

**结论：MISMATCH 28 → 25，净降 3；无 MATCH 退化；converted/ran 各 +8/+6（拆分让原先因纯度或运行问题未发货的件得以发货）。达成「MISMATCH 下降」验收。**

---

## 5. 残留与后续

pololu-A500 与 1x4-male-pin-header 未见改善：pololu 候选 44 solids / bbox x 至 27.94（真值 12），是 Clone/placement 二次施加类；pin-header 18/23 solids、z 下限 −3.0 vs −5.6，属 `dropSubsumed` 体积判据与附着偏移类。两者都不是 import_brep 多 solid 语义，未纳入本批。

core 0.51.1 的 `multiSolid:'all'` 发布后，应移除转换器侧过渡（`splitBrepAssets` 传空即可自动退回整块 import），并用同一 300 件样本复跑确认 parity 不回退；同时复核「compound 聚合 vs 原生 multi-solid 返回」在下游 boolean 上的行为差异。

---

## 6. 证据文件

`out/` 下（本机证据，非交付物）：`_ms-probe.ts` / `_ms-probe.json`（多 solid 普查）、`d6-steps/`（代表件 rows + STEP）、`d-full-steps/`（300 件 rows + STEP）、`d-full-results-v3truth.jsonl`（判定）、`_cmp-d7.cjs`（逐行对比）、`d-full-judge-v3.log`（判定汇总）。真值：`out/truth-v3/truth.jsonl` + `steps/`。
