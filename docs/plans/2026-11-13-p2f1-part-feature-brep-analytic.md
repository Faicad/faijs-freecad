# P2-F1 — Part::Feature 族 L2 解析重建（brep-analytic 底座）

日期：2026-11-13 ｜ 前置：`2026-11-11-forced-parametric-fcstd-plan.md` P2、
`2026-11-12-e6b-support-chain-root-mirroring.md`（E6b 已落地）
状态：方案（未实施）

## 1. 问题

P1 之后 `Part::Feature`（全库 1359 对象，91 类画像中的第三大族）仍走
`shape-asset`：`translateObject` 返回 `translated` + 零调用（`shapeCarriers` 命中），
几何靠 `assets/*.brp` 发货——正是 G1 纯度门禁要消灭的 L3 冻结加载
（`brep-dependency` gap）。铁律裁决（D4）给出的合法出路是 **L2 解析重建**：
从落盘几何读出解析参数、重新发射 faijs 解析构造语句，账本显式标
`parametricLevel: 'rebuilt'`。

## 2. 证据（2026-11-13 kernel census，`fcstd-port/out/p2-partfeature-census/`）

用 occt wasm 在**转换期**加载前 40 个 Part::Feature 形状（128 文件扫描）：

```
shape kinds: shell 14 | other 13 | solid 6 | solid-x2/3/4 6 | wire-x1 1
face surface types: plane 647 | cylinder 253 | torus 145 | bspline 129
                   | cone 92 | sphere 6
```

关键事实：
- **不需要写 BREP 文本解析器。** `.brp` 是 CASCADE Topology V1 数字编码
  （类型码+纯数字），但 `initOcctWasm` 的 `fromBREP` 已能加载它，
  `draft-draw.ts` / `resolveMirrorPlaneFace` 就是既定的转换期内核读取先例
  （静态判定，非运行期尝试）。
- 内核查询面已齐全：`getSubShapes(shape,'solid'|'shell'|'face'|'wire'|'edge')`、
  `surfaceType`、`pointOnSurface`、`uvBounds`、`getFaceCylinderData`、
  `surfaceNormal`、`shapeOrientation`、`curve*` 全套、`getNurbsCurveData`；
  内核仓 `topologyExt.ts` 的 `getSurfaceParams`/`getCurveParams` 是参数
  提取的直接先例（plane/cylinder/cone/sphere/torus）。
- 面分布：~90% 解析面（plane/cylinder/torus/cone/sphere），~10% bspline。
  fillet 圆角（torus 145）占相当比例——**圆角是解析面**，属可重建类。

## 3. 设计（全部静态判定：转换期内核走查 → 分桶 → 逐桶发射或显式 gap）

新模块 `src/rebuild/brep-analytic.ts`：

### 3.1 转换期走查（读，不发射）

`analyzeShapeBrp(brpText)` →
`{ kind, solids, shells, faces: [{ surfaceType, params }], wires, edges }`。
参数提取复用 topologyExt 的采样法（plane: pointOnSurface(0,0)+法向；
cylinder: getFaceCylinderData + V 向差分轴；……），全部转换期完成。

### 3.2 分桶（每桶一个静态判据，判不了 ⇒ 显式 KNOWN-GAP）

| 桶 | 静态判据 | 发射（L2 rebuilt） |
|---|---|---|
| P 棱柱 | 恰两平行平面（top/bottom）+ 侧面全部 ⟂ 底面（plane/cyl 轴⟂） | 底面 wire → `cad.sketchOnPlane` 面 + `cad.extrude` 高度 |
| R 旋转体 | 全部面为共轴旋转面（cyl/cone/sphere/torus）或过轴/⟂轴平面 | 轴平面轮廓 → `cad.revolve` 360° |
| X 其余 | 不满足 P/R（含 bspline 面、非共轴、开放 shell 多面体等） | 显式 gap `brep-unreconstructable:<detail>`，不发货 |

- wire 边发射：line/circle 直接解析参数；ellipse 补 `DraftArc` 族；
  bspline 边 → 桶 X（保持曲线身份——精度不可为可运行性让步，**禁止**以
  折线逼近冒充）。
- 既有 `DraftSegment`/`chainDraftEdges`/`snapContour`（draft-draw.ts）复用为
  底座的 2D 链化层；3D 侧（面参数、轴、桶判定）是新代码。
- Placement：重建结果在对象自身坐标系，feature Placement 沿用 E6b-2 的
  `cad.place` 包裹规则（复活/终端边界非恒等才发射）。

### 3.3 接入点

`feature-translate.ts` `case 'Part::Feature'`（现 :1062）：`shapeCarriers`
命中后先问 `rebuildPartFeature(...)`（async，与 mirrorPlanes 同款模式——
转换主流程已支持 await）；命中 P/R → 返回解析构造 calls（reason
`brep-rebuilt:<tier>`，账本 `parametricLevel: 'rebuilt'`）；桶 X → 维持现状
（shape-asset gap），绝不静默降级。

### 3.4 明确不做

- 不新增 faijs 内核 op（P4 清单里的「任意 BREP→Shape 构造 op」是桶 X 的
  远期出路，需跨仓方案，本轮不碰）。
- 不写文本 .brp 解析器（内核加载即可）。
- 不动 Part::FeaturePython / Part2DObjectPython / ShapeBinder 族（P2 后续族）。

## 4. 验收

1. `brep-analytic.test.ts`：合成 .brp fixture（内核构造 box/cyl/fuse 后
   `toBREP` 导出）分桶单测 + 桶 X gap 断言；
2. e2e：census 命中的单 solid 样本（如 `Faucete_bancada` 的 Solid）转换 +
   parity（1e-5，truth 同引擎）通过；
3. 定向回归：P0-4 32 样本 + E6b 50 翻转清单复测零回归；
4. 全库 census：`brep-dependency` 族计数下降，L3/KNOWN-GAP 不回升；
5. faijs-freecad tsc+eslint+vitest 全绿。

## 5. 关键文件

- 新 `src/rebuild/brep-analytic.ts`（走查+分桶）+ `src/rebuild/`（新目录）
- 改 `src/feature-translate.ts`（Part::Feature 分支接入）
- 改 `src/convert.ts`（账本 `parametricLevel: 'rebuilt'` 标注路径核查）
- 参照 `src/draft-draw.ts`（转换期内核读取先例）、内核
  `topologyExt.ts getSurfaceParams`（参数提取先例）
- census 工具：`fcstd-port/out/p2-partfeature-census/`（本方案证据，已落盘）
