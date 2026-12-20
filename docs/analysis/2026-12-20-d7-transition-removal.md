# D/§7 per-solid 拆分过渡移除（faijs 0.51.2 原生多 solid）

日期：2026-12-20。前置报告：`2026-12-20-d7-per-solid-split.md`（过渡引入）、`2026-12-20-p1-fixes-lineage-ab.md`（P1 修复验收）。

## 背景

faijs < 0.51.1 的 `cad.import_brep` 走 `loadBrep(..., {allowNonSolid:true})`，对多 solid BREP **静默只取 solids[0]**（`multiSolidCount` 被丢弃，无任何告警）。D/§7 过渡（core 本地 0.51.1 已修、npm 未发布期间）在转换器侧把一个多 solid 资产拆成 `<key>@s<i>.brp` 逐份 import，再 `cad.compound` 聚合，登记于 `entry.splitAssets`，纯度门禁按「一对象多资产」放行。

core **0.51.2** 已发布原生多 solid：`loadBrep(kernel, buffer, {allowNonSolid:true, multiSolid:'all'})` 把整块多 solid 导成 compound，并在多 solid 时发 `W_IMPORT_MULTI_SOLID` notice。过渡因此失去存在意义，且继续保留会掩盖 core 行为、放大账本复杂度，故移除。

## 移除内容

`src/brep-solids.ts` 与 `src/brep-split.test.ts` 删除；`codegen.ts` 去掉 `generateModel` 的 `splitBrepAssets` 参数与末段展开（N 条 import + `cad.compound`）；`convert.ts` 恢复单次生成、删除两遍翻译与 `@s` 落盘，仅保留一个本地 `brepAssetKey`（去目录去 `.brp`）；`container.ts` 删除 `ObjectMappingEntry.splitAssets`；`l3-prime.ts` 的 `certifiedAssetFor` 回到单资产判据，删除拆分成员死登记检查。`rg` 全仓无 `splitAssets/collectMultiSolidSplits/brep-solids/splitBrepAssets/@s\d` 残留（仅 convert.ts 一处说明性注释）。

## 验证

原始 300 件语料（含 Simple door / Raspberry Pi 4B / SFR25_1K 等代表件）与原始 `.brp` 已不在本机（`fcstd-port/FreeCAD-library` 只剩 `.fai.zip`，全盘无对应 `.FCStd`），300 件 parity 无法原样复跑。替代验证为一条**永久性回归锚**（不依赖外部语料与 FreeCAD 二进制）：

新增夹具 `test/fixtures/p2f1/multisolid-frozen.brp`（5³ 方块 + 全棱圆角 10³ 方块的 2-solid compound，由 FreeCAD 1.1.4 生成，50,709 字节；含圆柱面 ⇒ convert 期 analytic 重建判 gap ⇒ 必走 `cad.import_brep` 冻结路径）。新增 `src/frozen-multisolid-e2e.test.ts`：合成最小 FCStd（Document.xml + `Shape.Shape.brp`）→ `convertFcstdFile` → 解容器 `cliRun` → STEP 回读。实测（本机，faijs 0.51.2）：转换 gap-free、`counts.l3Prime=1`；模型**恰一条** `cad.import_brep`，asset key `Shape.Shape`（无 `@s`）；容器 `assets/` 只有 `assets/Shape.Shape.brp` 一份；mapping.json 该对象 `disposition=translated`、`parametricLevel=L3-prime`、`provenance.asset=assets/Shape.Shape.brp`、无 `splitAssets`；执行产物 STEP 回读 **2 solids**，体积 1100.5870138909384 与夹具真值 1100.5870138909413 相对误差 ~3e-12（旧 core 在此会静默丢一个 solid、体积减半——这正是本测试的缺陷探针）。

typecheck 绿；全量 vitest 通过（详见提交说明）。代表件的 parity 升级结论仍以 D/§7 报告（MATCH 218→223、升级 4 件）为准——本批只做「移除不改变行为」的等价性验证，未重跑 300 件。

## 遗留

若后续拿回原始语料与 `out/truth-v3`，应按 D/§7 报告 §后续 用同一 300 件样本复跑一次确认 MATCH 不回退（预期与移除前一致：core 原生 multiSolid 与转换器拆分在几何上等价，差别只在 emitted calls 与账本形态）。
