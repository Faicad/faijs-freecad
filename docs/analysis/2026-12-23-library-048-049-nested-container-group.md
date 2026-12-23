# library parity：048/049 真因——嵌套容器组（carrier 判据 + 组结果条目重复）

日期：2026-12-23　范围：`fixtures/library`（93 件语料，001–101）；样本 `048.FCStd` / `049.FCStd`（HVAC Circular duct reduction / Circular bend reduction）

前置：020 报告（`2026-12-23-library-020-support-fusion-and-pocket-fuzzy.md`）修复后，全库 A/B 中 048/049 仍判定 MISMATCH（worst 0.99 / 0.94）。两者归档在 MATCH 桶、`mapping.csv` 亦记 MATCH，但**当前转换器**重跑即翻车——属既存回退，与 020 无关。

## 结论（一句话）

048/049 的 MISMATCH 由 G-group 发射循环里两个独立缺陷叠加：① 载体判据只认 `has('Shape')`，把 XML 里没有 Shape 属性、运行期却是真实几何载体的**容器型成员**（`DocumentObjectGroup` / `App::Part` / `Link` / Body）剔除，混合了 Spreadsheet/标注 的父组因此整条链解析失败；② 组结果条目用 `results.push` 追加，主循环遗留的同名 preserved-only 条目让 `results.find(name)` 恒命中旧值，嵌套子组永久 unresolved。父链静默消失后，`lower()` 的 docConsumed 根过滤再把叶子组全部摘掉，候选只剩末条语句（048 候选 2 solids vs 真值 16）。修复后 **048/049 直接 MATCH**（worst 3.41e-14 / 1.72e-13），全库 A/B 唯一判定变化就是 020/048/049 三件 MISMATCH→MATCH，零退化。

## 缺陷 A：载体判据漏掉容器类型

G-group 发射循环（`src/codegen.ts` ~1537）旧实现：

```ts
const shapedNames = visibleNames.filter((m) => byName.get(m)?.properties.has('Shape'));
```

FreeCAD 1.1 里容器型对象（`App::DocumentObjectGroup` / `App::Part` / `App::PartGroup` / `App::LinkGroup` / `PartDesign::Body` / `App::Link`）在 XML 中**没有 `Shape` 属性**，但其运行期 `Shape` 是可见成员的 compound，是真实几何载体。048 的 `Grupo003 = [Group011, Grupo031]`、049 的 `Grupo006 = [Group014, Grupo039]` 都是这种嵌套组。

判据改为「有 `Shape` 属性 **或** 属容器类型」：

```ts
const carrierTypes = new Set([
  'App::DocumentObjectGroup', 'App::Part', 'App::PartGroup', 'App::LinkGroup',
  'PartDesign::Body', 'App::Link',
]);
const shapedNames = visibleNames.filter(
  (m) => byName.get(m)?.properties.has('Shape') || carrierTypes.has(byName.get(m)!.type),
);
```

注：组内 `solidMembers` 仍会剔除 `Sketcher::SketchObject`（纯草图成员对组 Shape 零贡献，与提交 `3f36a02` 一致），因此修复不会把草图重新塞回 compound。

## 缺陷 B：组结果条目重复追加

同一循环旧实现用 `results.push(...)` 为组追加结果条目。主循环此前已为每个对象建过 preserved-only 条目，于是 `results` 里存在两条同名记录，后续 `results.find(name)` 恒命中**旧的** preserved-only 条目：

- 子组（`Grupo009` 等）永不进入 `calls`，`unresolved` 一直挂着；
- 父组引用子组变量时拿到的是未定义/错误值，整条父链静默消失；
- `lower()` 的 docConsumed 根过滤（提交 `4489a08` 引入、`69c884b` 接入 lower）再把「被消费」的叶子组从 product 摘除 ⇒ 候选只剩最后一条顶层语句。

修法：组条目**就地更新**，同名则替换、否则追加。

```ts
const groupResult: GenObjectResult = {
  name: gname, type: obj.type, variable: gname,
  calls: [call], disposition: 'translated', reason: 'group-container',
};
const existing = results.findIndex((rr) => rr.name === gname);
if (existing >= 0) results[existing] = groupResult;
else results.push(groupResult);
```

## 全库 A/B（对照实验）

同一判据（`parity-judge-fc.py`，truth = `out/library-truth/steps/<truth.jsonl 哈希名>`），93 件全量 convert+cliRun：

| | MATCH | NEAR | MISMATCH | NO-CAND | 合计 |
|---|---|---|---|---|---|
| 对照（`out/_abctlall`，更老基线） | 73 | 2 | 8 | 10 | 93 |
| 处理（`out/_abfix2`，含 020+048/049 修复） | 76 | 2 | 5 | 10 | 93 |

逐件 diff：**仅 3 条判定变化，全部 MISMATCH→MATCH**：

| stem | 对照 worst | 处理 worst |
|---|---|---|
| 020 | 0.0639 | 2.07e-8 |
| 048 | 0.9903 | 3.41e-14 |
| 049 | 0.9419 | 1.72e-13 |

其余 90 件判定完全相同；MATCH↔MATCH 无 worst 放大（阈值 `max(wa*10, 1e-5)`），无 ran 状态差异（除同为 NO-CAND 的组成变化）。

复现：

```powershell
node scripts/_ab-fix2-sweep.mjs   # 处理（当前工作区代码）
node scripts/_ab-ctl-sweep.mjs    # 对照
```

产物：`out/_abfix2/rows.jsonl`、`out/_abctlall/rows.jsonl`。

## 回归测试（变异校验）

`src/codegen.test.ts` 新增用例 `nested container group: emits inner and outer compounds (carrier + in-place result)`：两层 `App::DocumentObjectGroup`（外层含一个 `Spreadsheet::Sheet` 成员），断言内层组发射 `cad.compound([Box, Cyl])`、外层组忽略零贡献的 Sheet 后仍发射 `cad.compound([GrupoA])`。

变异校验：临时回退 codegen.ts 两处修复后该用例在外层组断言处转红；恢复后与备份逐字节一致，`codegen.test.ts` 77/77 绿。

## 归档

048/049 五件套已用修复后转换器重刷入 `fixtures/library/MATCH/{048,049}/`（文件清单与旧归档逐一核对一致：048 13 assets + model/mapping/manifest/product.fai.zip；049 7 assets + 同结构），`mapping.csv` 两行第 6 列本已是 `MATCH`，无需回填。旧归档备份于 `out/_old048`、`out/_old049`。

归档端到端复验：`node scripts/_run-archive.mjs fixtures/library/MATCH/<stem> out/_archverify_<stem>.step` 导出后 judge，两件均 MATCH 且 worst 与 A/B 逐位一致（3.4094307689199125e-14 / 1.721784737588784e-13）。

桶分布不变（048/049 原本就在 MATCH 桶）：MATCH 79 / NEAR 1 / MISMATCH 4（余 026 truth 陈旧保存态、036 转换期显式 KNOWN-GAP `container-unresolved`、078/079 truth 陈旧态）。
