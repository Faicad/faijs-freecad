# [faijs] 0.53.2 arrangement 自切线（cusp）回归：`draft-analytic` e2e 待上游修复

- 状态：上游已修（faijs `ab0246c1`），**npm 尚未发版**；这是内核缺陷，不是转换结论
  （AGENTS.md：无 block 终态——受影响对象的出路照常是 L1→L2→L3）；因 CI 会真跑该用例，
  0.53.2 升级提交暂缓推 GitHub
- 提出方：`faijs-freecad`（FCStd → faijs 转换器）
- 日期：2026-12-24
- 已核对版本：`@faicad/faijs-all` / `@faicad/faijs` **0.53.2**（2026-12-24T12:42Z 发布）；修复在 faijs gitcode `main` 上，dist-tag `latest` 与 `next` 均仍为 0.53.2
- 标签：`sketch`, `regression`, `upstream-pending-release`

## 1. 现象

依赖升级到 0.53.2 后，`src/draft-analytic-e2e.test.ts` 的「runs the product end to end」用例失败：

```text
[faijs/op] createSketch: E_SKETCHC_NO_CONTOUR: sketch produced no closed loop
```

样本：`fixtures/library/Mechanical Parts/Chains/Sprocket/ISO 606/Simplex 1¾x1¼/Sprocket ANSI simplex 1¾x1¼ z21.FCStd`（A1 解析重建链，发射 126 段 arc + 42 段 line）。

## 2. 定位：转换侧无错

三条独立证据：

1. 同文件的**发射断言**用例（段数、轮廓内容与源一致）在 0.53.2 下仍然通过；
2. 把 FCStd 原始 Sketch XML 的几何数值与发射产物逐值对照，完全一致（排除读取/投影错误）；
3. 用临时补丁过的 faijs dist（含上游修复）跑同一用例 ⇒ 2 passed；补丁还原后复现失败。

⇒ 失败源在 faijs 内核，不在本仓发射。

## 3. 根因（faijs G1-7 planar arrangement）

0.53.2 起轮廓抽取先尝试新的 DCEL arrangement（`extractArrangementContours`，失败才回退旧路径）。对**自切线**轮廓（月牙两端的 cusp：弧端切线与相邻线段反平行），半边遍历 `nextOf` 的「相对来向顺时针最近」tie-break 在节点处两个候选出射角相同而选错后继，环路被走成**零面积 8 字形** ⇒ `faces = []`；而回退判据是「面数等于基线且无内切」，该形态不满足 ⇒ 不回退 ⇒ `contours = []` ⇒ `E_SKETCHC_NO_CONTOUR`。

## 4. 上游修复

faijs 提交 `ab0246c1`：`packages/core/src/sketch/arrangement.ts` 的 `nextOf` 禁止沿来边反转，并抑制零面情形的回退；配套回归测试 `packages/core/test/sketch/arrangement-cusp.test.ts`（以 Green 定理有向面积为 oracle，几何取自该 FCStd 原坐标）。已推送 gitcode `main`。

## 5. 本仓处置

- 依赖为 `^0.53.2`，下一 patch（≥ 0.53.3）发布会被自动解析，届时本用例应自愈；
- **不做静默跳过**：该 e2e 的职责正是「证明产品能跑」，跳过等于掩盖 0.53.2 下 Sprocket 族不可运行的事实；
- 因此在发版前推送本升级会让 GitHub `main` CI 转红（语料自包含在仓内，CI 会真跑该用例）。升级提交暂缓推送，待发版或另行裁决临时门禁方案。

## 6. 影响面

库内该形态集中于 Sprocket 族的自切线月牙轮廓；其余轮廓不受影响（升级后全量套件除本用例外 749 passed / 61 skipped）。
