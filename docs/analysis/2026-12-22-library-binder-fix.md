# library parity：Body 内 ShapeBinder 引用几何被误并入累积链（032）

日期：2026-12-22　范围：`fixtures/library`（93 件语料，001–101）

## 现象

032（Wide-170-Angle-Raspi-Camera）此前 MISMATCH，worst=0.0177531。逐 solid 对照真值（`out/library-truth/steps/032-*.step`）发现：真值的 Body001/002/003/004 是四块 0.01 mm 薄板（体积 5.706050 / 5.706050 / 5.341878 / 5.341878），候选却在 z[0,0.02] 与 z[-1.02,-1.0] 各多出一块 11.047928 的融合体，总体积 +11.41 mm³（+0.57%），四块薄板被两两并成两块 0.02 厚。

## 根因

`PartDesign::ShapeBinder` 是「引用几何」：它的实体 `.Shape` 可以是被引用件 cumulative 形状的整块拷贝（032 中 ShapeBinder002 vol=5.706050 = 上一 Body Hole 的体积）。但 FreeCAD 的 `Body.Shape` / `Body.Tip` **从不包含 binder**——实测 032 Body003.Tip=Pad003、体积 5.341878 恰为 Pad003 单件。

转换器 `src/codegen.ts` 的链折叠此前只排除「非实体的 import_brep 冻结形状」（`solidlessShapeAssets` + 唯一发射为 `cad.import_brep`），抓不到**实体** binder，于是把 ShapeBinder 当链基再 `cad.union` 进链，等于把被引用件的材料又计入一次。

## 修复

在链折叠处按类型排除：`obj.type === 'PartDesign::ShapeBinder' || obj.type === 'Part::SubShapeBinder'` 的成员不参与链累积（`referenceMember`），与既有的 `solidlessReference` 合并为 `!solidlessReference` 守卫。binder 仍可被后续特征的 Support/Profile 正常引用，只是不再被 union 进 Body。

回归测试：`src/codegen.test.ts` 新增「does not fold a Body ShapeBinder into the accumulation chain (032)」，断言 binder 不产生任何链级布尔、Body 终端就是 Pad。

## 验收

032 归档重生成后 cliRun ok，复判 **MATCH**：worst=3.814357331806152e-12、solids 12/12、counts_equal=true（真值体积 1994.4964229816385）。修复前 worst=0.0177531、含两块多余融合体。

`npx tsc --noEmit` 0 error；全量 `npx vitest run` 710 passed / 26 skipped（较修复前 +1 条新测试）。

## 全库影响面排查

对 `fixtures/library/*.FCStd` 做 Document.xml 正则普查（`scripts/_bindercensus.ts`）：仅 032（5×ShapeBinder）、036（7×）、055（3×）、078（Part::SubShapeBinder）、079（2×）含 binder；099 超出 zip 读取上限（属 OOM 搁置组）。

- **055**：重生成后 `__RUN__{"ok":true}`，`model/` 与 HEAD 无差异（binder 本就未被链消费）。用权威真值（truth.jsonl `step=0048-5a595396.step`）复判仍为 MISMATCH，worst=0.3631、solids 37 vs 17，与修复前一致；重新打包产生的 zip 二进制噪声已还原，不入库。
- **078 / 079**：已定为 truth 侧陈旧态工件（见 `docs/analysis/2026-12-22-library-reversed-fix.md`），守卫变化预期不改变其判定。
- **036**：重生成后 `__RUN__{"ok":false,...}`，报 `revolve produced a zero-thickness result`。A/B 实测（临时移除 `referenceMember` 守卫后重转）报**同一错误**，确认是**预存缺陷、非本次回归**；036 不在本轮修复清单内，留待后续单独归因（详见下节缺陷记录）。该样本在 git 中本无归档（本地未跟踪产物），本次不提交。

## 真值配对口径提醒

`out/library-truth/truth.jsonl` 的 `step` 字段文件名与样本编号**不对应**（如 032 → `0026-4c146c28.step`、055 → `0048-5a595396.step`），且 `steps/` 目录里另有按样本编号命名的历史文件（如 `0032-120dbbf9.step`、`0055-54f5becd.step`）**不是**该 record 的裁决真值。复判必须按 truth.jsonl 的 `step` 字段取文件；用错文件会得到假 MISMATCH（032 会被误判 worst=4.41/solids 6 vs 12，055 误判 worst=6.19）。

## 缺陷记录：036 Revolution 零厚度（待归因）

036 Body001 的 `Revolution001 = cad.revolve(Sketch001, { axis:[0,-2.2e-16,1], axisPoint:[0,0,0], angle:2π })` 执行失败：

```
[api/revolve] revolve produced a zero-thickness result (volume=9.31e-13,
bbox size=[114.535,114.535,0.000]). The section plane does not contain the
rotation axis ...
```

Sketch001 由 `cad.createSketch({... plane:{origin:[0,0,0], normal:[0,-1,0], xAxis:[1,0,0]}})` 建立：法向 -Y、局部 Y=+Z，即剖面位于全局 XZ 平面，轴 [0,0,1] 在剖面内，本应扫出体积。报错 bbox z 尺寸为 0，说明 kernel 侧看到的剖面落在 XY 平面。疑似 `createSketch` 的平面信息在 `revolve` 路径上未被正确携带/解释，或轴被按局部系解释。该缺陷在 binder 修复前后完全一致，需后续用最小合成用例定位（faijs core 或转换器二者之一）。

## 结论

032 升级 MATCH 并已移入 `fixtures/library/MATCH/032/`，`mapping.csv` 第 6 列同步改为 MATCH。全库 binder 影响面已排查完毕，无 MATCH 退化。
