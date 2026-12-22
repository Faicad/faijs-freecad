# library parity：单操作数 `Part::MultiFuse` 误用 compound-of-one（100）

日期：2026-12-22　范围：`fixtures/library`（93 件语料，001–101）

## 现象

100（PLA 回收符号）此前 MISMATCH：真值 14 solids / 191.5023 mm³，候选 18 solids / 196.2309 mm³（+4.73 mm³）。逐 solid bbox 对照显示 Draft `_Clone`（Scale）的 7 solids 与真值逐位一致，差异全部集中在 `Group` 容器里的 `Fusion`。

## 根因

`100.FCStd` 的文档图：

| 对象 | 类型 | 关键属性 |
| --- | --- | --- |
| `Shell` | `Part::Feature` | Shape = PartShape6.brp（线框，0 solid） |
| `Extrude` | `Part::Extrusion` | Base = Shell，LengthFwd = 1，Shape = **PartShape7.brp**（11 solids / 161.25） |
| `Fusion` | `Part::MultiFuse` | Shapes = [Extrude]（**单操作数**），Refine = true，Shape = **PartShape8.brp**（7 solids / 153.2018） |
| `Scale` | `Part::FeaturePython`（Draft `_Clone`） | Objects = [Fusion]，Scale = (0.5,0.5,1)，Shape = PartShape9.brp（7 solids / 38.3） |
| `Group` | `App::DocumentObjectGroup` | Group = [path853, path853001, path857, path857001, path860, path860001, Fusion] |

转换器 `src/feature-translate.ts` 的 `Part::MultiFuse` 分支对**单操作数**情形发射
`cad.compound({ members: [Extrude] })`，理由是「FreeCAD 的单操作数 MultiFuse 是恒等 no-op」。该假设在本件不成立：

- 真值侧（truth 直读 `o.Shape`）`Group` 的成员 `Fusion` 取 **PartShape8**（7 solids / 153.2018，vols 82.198 / 41.079 / 6.345 / 6.465 / 7.745 / 4.246 / 5.125）；
- 候选侧取的是操作数 `Extrude` 的缓存 Shape **PartShape7**（11 solids / 161.25）。

即文档保存时操作数 `Extrude.Shape` 的缓存相对 `Fusion.Shape` 已经陈旧（同一文档内两个 `.brp` 不一致），而 `Fusion` 自身的 `.Shape` 才是 FreeCAD 计算的结果。归档 `assets/` 里也确实缺 `PartShape8.brp`——转换器从未引用它。

## 修复

`src/feature-translate.ts` 的 `Part::MultiFuse` 单操作数分支改为**优先按 shape-asset 承接自身冻结 `.Shape`**，仅在确实没有 `.brp` 成员时才退回 compound-of-one 恒等发射：

```ts
if (shapes.length === 1 && inputs[0] !== undefined) {
  const singleFrozen = shapeBrpFile(obj);
  if (singleFrozen && shapeCarriers?.has(obj.name)) {
    return { kind: 'translated', reason: 'shape-asset: multifuse-single-operand',
             calls: [shapeAssetCall(obj, singleFrozen)] };
  }
  return { /* 原 compound-of-one 分支 */ };
}
```

`shapeAssetCall` 会把操作数登记进 `docConsumes` 只作簿记（不产生实参），因此上游形状仍算被消费、不会被 lower() 的 root 过滤误判为 truth root。负体积过滤分支（`multifuse-filter-negative-solid`）不受影响——那里刻意剔除的操作数不能借冻结资产绕回。

回归测试：`src/feature-translate.test.ts` 新增两条——有 `.brp` 成员时发 `cad.import_brep`（且 `docConsumes` 保留操作数），无成员时仍退回 compound-of-one。

## 影响面

全语料普查（`scripts/_mf.cjs` 解析每个 FCStd 的 `Document.xml`）：`bench`（130 件）、`qq`（161 件）**没有任何 `Part::MultiFuse`**；`library`（93 件）共 63 个 MultiFuse，其中**只有 100 是单操作数**。已归档样本中另一处单成员 `cad.compound`（MATCH/003 的 `Grupo100`）来自 `App::DocumentObjectGroup` 容器，与本分支无关。故本次改动只影响 100。

## 验收

100 归档重生成后 cliRun ok，复判 **MATCH**：worst = 6.536e-12、solids 14/14、counts_equal（faces/wires/vertices 一致，edges 659 vs 671 属导出端容差，不影响判定）。真值体积 191.50226638461754、候选 191.5022663858693。

`npx tsc --noEmit` 0 error；全量 `npx vitest run` 740 passed / 26 skipped / 0 failed。

100 已从 `fixtures/library/MISMATCH/100/` 移入 `fixtures/library/MATCH/100/`，`mapping.csv` 第 6 列同步改为 MATCH。归档新增 `assets/PartShape8.brp`（原 `PartShape7.brp` 保留，`Extrude` 仍在文档中）。

## 遗留提醒

本机 freecadcmd 的 `Part.read` 对 B 样条面做重构，读同一条真值 STEP 只得 188.181（真值记录 191.5023），本件同样出现（候选导出的 STEP 回读也是 188.181）。判据以同一 reader 的两侧差分为主，故 MATCH 成立；但该 harness 缺陷已独立记录在案。
