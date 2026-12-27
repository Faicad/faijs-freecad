# library 092 / 093 终态复核与闭环（2026-12-25 → 2026-12-26）

范围：`fixtures/library/092.FCStd`、`093.FCStd`（原 MISMATCH 桶遗留，MIT E Vent
两件同构/镜像件）。真值 `out/library-truth/steps/0083-ff2dd0bc.step`（092）、
`0084-c24e977a.step`（093）。默认 judge 超时 180 s 对 52 MB 级 STEP 不够
（返回 NO-JUDGE），放长后成功。

## 1. 修复前判定

| stem | verdict | worst | solids t/c | d_vol | d_area |
|---|---|---|---|---|---|
| 092 | MISMATCH | 1.258e-4 | 138/139 | 3.50e-5 | 1.26e-4 |
| 093 | MISMATCH | 1.258e-4 | 138/139 | 3.50e-5 | 1.26e-4 |

worst 落在 NEAR 阈值（1e-3）内，但 `solids_equal=false` 是硬条件 ⇒ MISMATCH。
逐 solid 取证：truth 138 solids 总体积 5,708,043.8607；候选 139 solids 总
5,708,243.3639，恰多 1 个 **99.751850** 的新成员（bbox 中心 (-4.2,33.9,314.8)），
同时第二块 105.728 薄壁未以独立 solid 出现；主体三件大 solid 逐位同体积/bbox。
净体积差 +199.50 mm³。

## 2. 根因：faijs nesting bbox 漏检负参数区间的轴极值

残余**不是**「近贴齐/薄壁布尔的实体拆分语义差异」，而是转换链上游的一个确定性
几何缺陷（2026-12-26 定位）：

1. faijs 0.54 `geometry2d/curve2d.ts::addCurveToBBox` 对圆弧只检查**非负**
   轴极值角 `k·π/2`（k=0…3），必要时 `+2π` 包装一次（curve2d.ts:941-957）。
2. 转换器统一把整圆降成两条半圆弧（`centerStartEndArc`），参数区间由端点
   `atan2` 决定。FC 双精度下 `sin(π)≈1.2e-16` 经半径放大即 ~1e-15 残渣，
   足以让区间落到负半轴（如 `[-π, 0]`）——此时 **`-π/2`（底部极值）不在
   检查集内**，外轮廓 bbox 的 `yMin` 从 `-r` 缩到 ≈0。
3. 随后的嵌套判定 `organiseBlueprints` / `Blueprint.isInside`（先做
   `containsBoxPoint`）把内孔轮廓判到外轮廓之外，孔环被当作独立材料岛挤出。

实证锚点：092 的 `Part__Feature082`——同心双圆 r8/r4.2 拉伸 1.8，内孔变成
独立圆柱（体积 π·4.2²·1.8=99.75），即多出的那个 solid。触发与残渣幅度无关
（1e-16…1e-3 全部复现），本质是**离散符号判定**，故属 faijs 侧 bug，不是
源档陈旧态或内核随机性。

## 3. 修复：转换器侧坐标近零吸附

`src/feature-translate.ts::prepareContoursForEmission` 在既有
`lowerContourArc → normalizeArcEndpoints` 之后追加
`snapContourSegmentZeros`：对每个发射段的 `x1/y1/x2/y2/cx/cy` 分量做
`|v| ≤ 1e-9 → +0` 吸附。这样端点精确为零，`atan2` 给出的半圆区间规整为
`[0,π]/[π,2π]`，`addCurveToBBox` 的非负极值检查必然命中。

阈值 1e-9 的理由：只需覆盖转换链上的双精度残渣（实测触发量级 ≤1e-3），比任何
真实几何特征小 6 个数量级以上；只改发射数字，不动源档。单元测试见
`src/feature-translate.test.ts`（187 tests 全绿）。

## 4. 修复后判定（新转换器重转 → cliRun → judge）

| stem | verdict | worst | solids t/c | d_vol | d_area | witness |
|---|---|---|---|---|---|---|
| 092 | MATCH | 1.23942831175819E-10 | 138/138 | 9.54283405605224E-11 | 1.2394e-10 | — |
| 093 | MATCH | 1.23942831175819E-10 | 138/138 | 9.54283405605224E-11 | 1.2394e-10 | — |

`out/_reconv-092/product`、`out/_reconv-093/product` 重生成后落入 fixtures，
归档产物（`product.fai.zip` + `model/main.faijs`）再跑 cliRun 复判同值 MATCH，
确认归档替换与线上路径等价。

## 5. 处置

- `fixtures/library/MISMATCH/{092,093}` → **`fixtures/library/MATCH/{092,093}`**
  （assets 逐字节一致；删除旧 `model/main.fai.js`，入口改 `model/main.faijs`；
  `manifest.json`/`mapping.json`/`product.fai.zip` 用新生成覆盖）。
- `fixtures/library/mapping.csv` 第 6 列 `approximate` → **`MATCH`**（BOM/CRLF
  保持）。
- 092/093 从残余清单移除；根因与缓解口径记入
  `feature-translate.ts` 的 `snapContourSegmentZeros` 文档注释。
