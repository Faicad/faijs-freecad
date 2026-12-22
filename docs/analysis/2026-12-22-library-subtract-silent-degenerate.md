# library 016：faijs `cad.subtract` 静默退化（实体 − 完全内部刀体）与转换器缓解

日期：2026-12-22　样本：`fixtures/library/016.FCStd`（Switching power supply）
真值：`out/library-truth/steps/0015-4e5341ce.step`（truth.jsonl 里 `step` 字段才是裁决文件名，编号错位）

## 1. 现象

候选 STEP 缺且仅缺 `Part__Feature009` 的 solid：

```
vol=17738.81  truth=1  cand=0     ΔV 归一化 0.052936
```

`main.fai.js` 的 Feature009 是 pocket-prism 重建链（P2-R3 Tier H）：

```js
let Part__Feature009__pcut_0 = cad.subtract(Part__Feature009__pbase, Part__Feature009__ptool_0);
let Part__Feature009__pcut_1 = cad.subtract(Part__Feature009__pcut_0, Part__Feature009__ptool_1);
let Part__Feature009        = cad.subtract(Part__Feature009__pcut_1, Part__Feature009__ptool_2);
```

measure 快照（`executeScript(code,{measure:true})`，`out/_dbg016/model/main.fai.js` 抽取该链）：

- 默认 `cad.subtract`：`pcut_1` 得到**零体积壳**（volume 0、area 19230.6、faces 65），最终 solid 为空。
- 同一算式**独立**执行（脱离全链上下文）却给出 23679.85（期望 23348.44）——结果依赖上下文、不可复现。
- 加 `{ fuzzyValue: 1e-6 }` 后：`f2 = 23348.44323078876`（精确）；全链最终
  `Part__Feature009` volume = 17738.8153927244（真值 17738.815），area 13052.875、faces 43。

关键：全程**无异常、无 `W_BOOLEAN_AUTO_RECOVERED` 告警**。即 faijs core 的布尔出口体检
放过了「有面无体」的退化结果——这是静默错误，比抛错更危险（会一路进 STEP）。

## 2. 定性

- 触发条件（实测）：合法实体减去**完全位于其内部**的刀体（本例刀体是 shelf 轮廓浅坑）。
- 违反直觉处：内置恢复阶梯（explode-solids → unify-inputs → grouped-boolean → fuzzy-*）本应在
  出口体检失败时启动；这里出口体检判定通过，恢复阶梯根本不触发。
- 影响面：所有走 `cad.subtract` 的发射路径都可能中招，不限于 pocket-prism；但只有「内部刀体 +
  出口体检漏检」组合会静默出错。016 是本批唯一已确认样本。

## 3. 转换器缓解（已落地）

`src/feature-translate.ts` pocket-prism 链的 `cad.subtract` 显式携带
`{ fuzzyValue: 1e-6 }`（常量 `POCKET_PRISM_FUZZY`，注释含本缺陷档案），走 BOP Fuzzy，
把静默错误变成精确几何。回归断言在 `feature-translate.test.ts`（pocket-prism 用例断言
`cut.params['fuzzyValue'] === 1e-6`）。

未对其他减法发射点做全局加 fuzzy：那会改变大量既有输出的几何/拓扑，有 MATCH 回退风险，
需逐件验证；若后续样本复现同类静默退化再扩大范围。

## 4. 验收

016 归档重生成 → cliRun → parity（solid 通道）：

```
MATCH  worst=5.0913366484809616e-08  solids 9/9  counts_equal=false（solid 通道不参与判定）
```

已移桶 MATCH，mapping.csv 第 6 列改 MATCH。tsc exit 0，`feature-translate.test.ts` 161 passed。

## 5. 给 faijs core 的上报（待上游修）

最小复现思路：`cad.subtract(合法实体, 完全包含于其内部的刀体)` → 期望正确差集；实测返回零体积
壳（area>0、solids=0）且无告警。同一算式换上下文体积不同。建议：出口体检增加「结果 solids=0 而
输入 base 为 solid 且 tool 完全在 base 内」判据，强制走恢复阶梯或抛 `E_BOOLEAN_SUSPECT`。
