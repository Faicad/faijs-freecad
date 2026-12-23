# library parity：020 真因——附着基面判据漏掉 Part:: 实体 + Pocket 共面 sliver

日期：2026-12-23　范围：`fixtures/library`（93 件语料，001–101）；样本 `020.FCStd`（SM-S4303R 舵机臂，FreeCAD 0.14 Body-less 文档）

前置：`2026-12-22-library-020-compound-no-structure.md` 把 020 归因到「`cad.compound` 无结构语义 + Body-less 链累积缺失」。该归因已被本批实测推翻——`Compound001` 子树与真值逐位一致（见旧文 §数据），真正缺口在**两个具体规则**，且都不涉及容器语义。

## 结论（一句话）

020 的 MISMATCH 由两个独立缺陷叠加：① `padSupportFusion` / Pocket `supportBaseVar` 的基面判据只认 `PartDesign::*`，导致草图 Support 指向 **`Part::Cut` 这类 Part 工作台布尔实体**时被判 standalone，Pad 只发裸拉伸；② Pocket 刀体与基座外壁**共面贴齐**时普通 BOP 留下零厚 sliver 面。两处都是转换器规则缺陷，修复后 **020 直接 MATCH（worst 2.07e-8）**，全库 93 件 A/B 唯一判定变化就是 020 MISMATCH→MATCH，零退化。

## 缺陷 A：附着基面判据漏掉非 PartDesign 实体

`Pad002001003003` 的 profile `Sketch012.Support = ['Cut']`，`Cut` 是 `Part::Cut`。旧判据：

```ts
const isPdSolid =
  target.type.startsWith('PartDesign::') &&
  target.type !== 'PartDesign::Body' &&
  !isNonModelingType(target.type);
```

`Part::Cut` 不在 `STRUCTURAL_TYPES`（它确实承载材料），但也不以 `PartDesign::` 开头 ⇒ 判 standalone ⇒ 只发 `cad.extrude`（体积 2.8274 = π·3²·0.1）。而真值 `Pad.Shape = Cut(32792.7232) ∪ plate(2.8275) = 32795.5507`——FreeCAD 对 Body-less Pad 一律把拉伸融合到 Support 指向的先前实体。

判据应从「目标是 PartDesign 特征」改为「目标**承载实体材料**」，抽出共享函数 `isSolidSupportTarget`（`feature-translate.ts`）：

- `isNonModelingType(target.type)` → false（datum / 容器 / 图纸 / FEM 一律排除，不承载材料）；
- `PartDesign::*` 实体特征（非 Body）→ true；
- 其余类型看保存态 `Shape`/`SubShape` 的 `.brp` 成员（`shapeBrpFile`）——有实体成员即承载材料。

该函数同时用于 `padSupportFusion` 与 Pocket 的 `supportBaseVar`（Pocket 只在**先前的实体特征**上开槽）。

## 缺陷 B：Pocket 共面贴齐 sliver

`Pocket` 刀体边界与基座外壁三向重合（x=-20.55、y=±10.4、z=0）。普通 BOP 留下零厚面。同一 solid 的逐面 dump（`_pocket020b.py`）：

| | 体积 | 面积 | 面数 | Plane/Cylinder |
|---|---|---|---|---|
| 真值 | 33381.118631 | 6498.048378 | 15 | 13 / 2 |
| 候选（plain） | 33381.118635 | 6561.408377 | 19 | 17 / 2 |

多出的 4 个 7.92 mm² 面 + 两个 710.08→725.92（+15.84）与两个 1600.135→1608.055（各 +7.92），合计 +63.36 mm²；体积正确、bbox 相同，纯轮廓差异。给 `pocketCut` 统一加 `{ fuzzyValue: POCKET_PRISM_FUZZY }`（=1e-6，`feature-translate.ts:36` 既有常量，pocket-prism 链 subtract 已用），走 BOP Fuzzy 后与真值逐位一致。全 Pocket 统一加，不按文档硬编码。

## 全库 A/B（对照实验）

同一判据（`parity-judge-fc.py`，truth = `out/library-truth/steps/<stem>.step`），93 件全量 convert+cliRun：

| | MATCH | NEAR | MISMATCH | NO-CAND | 合计 |
|---|---|---|---|---|---|
| 对照（HEAD，未含 A/B） | 73 | 2 | 8 | 10 | 93 |
| 处理（工作区，含 A/B） | 74 | 2 | 7 | 10 | 93 |

逐件 diff：**唯一判定变化 = 020 MISMATCH→MATCH**（worst 0.0639 → 2.07e-8）。其余 92 件判定完全相同（个别 worst 有 1e-11 量级浮点抖动，来自布尔非确定性）。048/049 在对照与处理下**同为 MISMATCH**（worst 0.99/0.94）——它们是 HEAD 相对更早 `library-v11` 的既存回退，与本批无关，另行跟进。

复现：

```powershell
node scripts/_ab-ctl-sweep.mjs   # 对照（git checkout -- src/feature-translate.ts 后）
node scripts/_ab-new-sweep.mjs   # 处理
```

产物：`out/_abctlall/rows.jsonl`、`out/_abnew/rows.jsonl`。

## 归档

020 五件套已迁入 `fixtures/library/MATCH/020/`，`mapping.csv` 该行 `match_type` 改 `MATCH`；MATCH 桶 78→79，MISMATCH 桶 5→4（余 026/036/078/079）。旧归档备份于 `out/_old020`。
