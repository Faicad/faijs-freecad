# library 034：归档产物早于两个已落地修复 ⇒ 重生成即 MATCH（无源码改动）

日期：2026-12-22　范围：`fixtures/library` 93 件；本件 `034.FCStd`（Electronics Parts / IC / SMD / TQFP-144-IPC-MD）MISMATCH→MATCH。

## 1. 结论先行

034 的 **转换器源码无需再改**：`fixtures/library/MISMATCH/034/` 里那份归档是 2026-12-22 的
`0ae42e0`（「归档 v11 转换产物」）留下的，而同一天更早/更晚落地的两个修复
`e82d662`（S4 文档对象级根消费图）与 `d222b15`（S5 Draft 平面局部坐标）**都不是
`0ae42e0` 的祖先**（`git merge-base --is-ancestor` 两者皆 false）。用当前转换器重生成
（`scripts/_archive-one.ts fixtures/library/034.FCStd out/_regen034`）后直接 MATCH。

## 2. 归档原样复现的数字

| | verdict | worst | solids | candidate volume |
|---|---|---|---|---|
| 归档原样（`out/_v034arch`） | MISMATCH | 0.49385306880215507 | 353 | 1207.45043026315 |
| 重生成（迁移后路径复跑） | **MATCH** | 1.729952311184873e-9 | 352 | 808.2792448145552 |
| 真值（`out/library-truth`） | — | — | 352 | 808.279244779639 |

归档原样那一行与 `out/mismatch9/results.jsonl` 里 034 的记录**逐字节一致**，且
`git show 0ae42e0:.../034/model/main.fai.js` 与迁移前 `HEAD:` 版本字符数相同（73252），
即从归档 v11 起从未随源码更新过。

## 3. 两个独立缺陷（逐 solid 多重集对照）

用 `scripts/_rdsolids.py`（freecadcmd 逐 solid 打印 `(volume, xmin…zmax)`）对真值 STEP 与
两份候选 STEP 做多重集差：

```
extra rows 31  vol 399.33961     miss rows 30  vol 0.16843
```

**缺陷 A：`Clone` 被当成产品 root 重复计入。**
多余的最大一块是 `1 × 399.171185`，bbox x[-10,10] y[-10,10] z[0.1,1.1]——正是 `Clone`
（`Part::FeaturePython`，`assets/PartShape8.brp`，freecadcmd 探针体积 399.17119 / 1 solid）。
归档的 main 结尾是

```js
let assembly = cad.compound({ members: [Clone, Clone002, Clone003, Group] });  // 旧
```

而真值 roots 只有 `Group, Clone002, Clone003`：`ShapeString.Support = <LinkSub value="Clone">`
引用了 `Clone`，truth `pick_roots` 的 InList 消费把它隐藏。当前 `src/doc-roots.ts`
（e82d662）把这条 LinkSub 边计入 `consumed`，`isMainRoot` 因此排除 `Clone`：

```js
let assembly = cad.compound({ members: [Clone002, Clone003, Group] });  // 新
```

**缺陷 B：Draft `ShapeString` 轮廓被当成平面局部坐标，原点被叠加两次。**
另外 30 块是 ShapeString 挤出的薄实心（z∈[1.1,1.12]）。真值位置 vs 归档位置逐对差**恒等于
平面原点**：

```
truth (-3.14852, 2.56196, 1.10) → arch (-7.31174, 5.12393, 1.10)
Δ = (-4.16322, +2.56197)  ==  plane origin [-4.163220123403, 2.561963764149, 1.1]
```

即归档把**世界坐标**轮廓交给 `cad.sketchOnPlane`，而契约是轮廓为平面**局部** 2D 坐标
（`world = origin + x*xAxis + y*yAxis`）。d222b15 之后 codegen 先发 `cad.place` 到平面、
再发局部坐标，`Extrude__place`/`Extrude001__place` 的平移量相应改变，双重偏移消失。

重生成后与真值的残余仅 1 行 1e-6 体积舍入对（bbox 全同）：

```
EXTRA (0.002919, 1.01172, 0.8683, 1.1, 1.64564, 1.64851, 1.12)
MISS  (0.002918, 1.01172, 0.8683, 1.1, 1.64564, 1.64851, 1.12)
```

## 4. 附带发现：035 的归档也陈旧（同批）

同一批次检查发现 `fixtures/library/MATCH/035/` 在 `5fa4071` 里只是把 MISMATCH 目录**改名**
（`{MISMATCH => MATCH}/035/...` 全部 0 diff），内容仍是修复前的产物：

| 035 | verdict | worst | candVol |
|---|---|---|---|
| `HEAD`（提交版归档） | MISMATCH | 0.330088972717279 | 82.29090567423 |
| 工作区重生成（`out/_regen035c`，已逐字节校验） | **MATCH** | 1.78427447420275e-9 | 122.838559640764 |

即 `5fa4071` 的 `mapping.csv` 翻 MATCH 是对的，但归档内容没跟上，属上一轮验收遗漏；本次一并
把 035 归档刷新并重判 MATCH。

## 5. 验收与处置

- 迁移：`git mv fixtures/library/MISMATCH/034 fixtures/library/MATCH/034`，用 `out/_regen034`
  覆盖五件套；`python scripts/_setmap.py 034.FCStd=MATCH`。
- 迁移后复跑：`_run-archive.ts fixtures/library/MATCH/034 …` ok → judge `--truth out/library-truth`
  → MATCH（worst 1.73e-9，solids_equal=true 352=352，counts_equal=true）。
- 全语料 `mapping.csv`：MATCH 74→76，MISMATCH 余 020 / 026 / 029 / 051 / 055 / 078 / 079。

## 6. 后续

`fixtures/library` 的归档是**某个时点的快照**，不随源码演进。剩余 7 件 MISMATCH 应逐一
「重生成 → cliRun → judge」复验：凡是差异只来自这类已落地修复的，重生成即可结案；仍不匹配的
再逐件定位。注意 `exact`（7 件）与 `approximate`（3 件）是另一种判定通道，不在本轮范围。
