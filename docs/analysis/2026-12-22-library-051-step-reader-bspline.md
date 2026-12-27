# library 051：Square_round_transition_duct —— parity 失配来自 FreeCAD STEP 读取器对 B 样条的重构偏差（truth 侧工件）

日期：2026-12-22　样本：`fixtures/library/051.FCStd`（`HVAC\Ducts\Rectangular_circular\Square_round_transition_duct`）
真值：`out/library-truth/steps/0044-d597177f.step`（truth.jsonl 里 `step` 字段才是裁决文件名）
现状：mapping.csv 第 6 列 = **MISMATCH**（保持不动）

## 1. 现象

parity（solid 通道）：`worst=0.00427793`、`solids_equal=true`（13/13）、`delta.volume=4.8e-06`、`delta.area=1.65e-06`，唯一越界项是 `size=[0.00428, 0, 0]`（即整体 bbox 的 X 跨度）。逐 solid 对照（`_solids-cmp.py`）：

```
t_i=6  c_i=6  t_vol=11209038.2106  c_vol=11209034.7318  rel_dvol=-3.1e-07  d_bbox=[-0,0,0,-2.585898,0,0]
t_i=8  c_i=8  同上（第三个克隆同数）
t_i=3  c_i=3  t_vol=697008.111     c_vol=696844.8373    rel_dvol=-2.34e-04
```

体积几乎重合（1e-7 / 1e-4 量级），失配集中在那个 16 面大壳体（方→圆过渡 duct 壁）的 bbox X 最大值：truth 比 candidate 大 **2.585898 mm**。

## 2. 证据链（决定性实验）

该壳体的源几何是 FCStd 内嵌资产 `PartShape10.brp`（挂在 `Thickness007`/`Clone013`/`Clone016` 上）。三条独立路径实测：

| 路径 | volume | bbox.x |
|---|---|---|
| 源 `.brp` 直读（FreeCAD） | 11213745.6708 | `[-6.896622, 300.000639]` |
| FreeCAD `exportStep` → `Part.read` 回读 | 11209087.826 | `[-6.896623, 302.586537]` |
| faijs `import_brep` → cliRun 导 STEP → FreeCAD `Part.read` | 11209034.732 | `[-6.896623, 300.000639]` |
| occt-wasm（faijs `import_step`）读上一行 FreeCAD 写出的 STEP | 11212270.543 | `max.x = 300.0006408691406` |

结论：

1. 候选链路的 bbox（300.000639）与 **FCStd 文档对象自身几何完全一致**；FreeCAD 写出同一 brp 再自己读回来，bbox.x 反而多出 +2.5859。
2. 让 occt-wasm 去读 **FreeCAD 写出的那份 STEP**，得到的 max.x 又是 300.00064 —— 说明该 STEP 文件内容本身编码的是 300.0006，**是 FreeCAD 1.1 的 `Part.read` 在 RATIONAL_B_SPLINE / 大参数域面上重构时把 XMax 撑大了 2.586**。
3. 于是 truth STEP（FreeCAD 自写）被 FreeCAD 自读后带上 +2.586 的假外廓；candidate STEP（faijs XCAF 写出）恰好不触发该失真。judge 用 `Part.read` 同时读两边，就把这个单侧偏差记成了 051 的 MISMATCH。

补充：`_bb051.py` 显示 truth/candidate 的整体 `BoundBox` 在 6 位小数下相同（336.414），失配只在**逐 solid 的 `optimalBoundingBox()`** 上暴露；体积差 rel 3.1e-07 远小于阈值。

## 3. 排除项

为消除该读取失真，试过 FreeCAD 写/读侧全部可用旋钮，均无效（`scripts/_stepcfg051*.py`）：

- 写侧偏好 `WriteSurfaceCurveMode` / `write.surfacecurve.mode`（group `Export`、`Import`、`STEP`，0..3）；
- 读侧 `ReadSurfaceCurveMode`、`read.surfacecurve.mode`、`stdsameparameter.mode`、`fixSameParameter` / `FixSameParameterMode`（多 group × 0..3）；
- 改走 `Import.insert`/`Import.export`（应用偏好的导入路径）与 `Part.Shape.exportStep` 两条出口对比。

baseline 恒为 A=302.586537、F=300.000639，无任何组合改变结果。Python 层也未暴露 `Interface_Static` / `Part.setWriteSurfaceCurveMode`（仅 C++ 符号）。

## 4. 定责与处置

- **非转换器缺陷**：faijs 侧对 `PartShape10` 的复刻忠实（bbox 与源逐位一致，体积在 FreeCAD 自身往返误差 4.2e-04 同量级内，且与 FreeCAD 往返值 11209087.826 相差仅 3.1e-07）。
- **非可简单修复项**：差异产生在 truth 生成（`comp.exportStep`）之后的 FreeCAD `Part.read` 环节，属内核级 B 样条重建偏差，转换器无法也不应为此改动几何。
- **保持 MISMATCH**，不谎报达标；`main.fai.js` 不改。
- **待决策（上报）**：parity 判定链路对这类「B 样条大参数域薄壳」样本存在系统性单侧偏差风险。可选口径：① judge 增加「源几何见证」通道（直接读 FCStd 对象 Shape 的不变量，与 STEP 读数并列）；② 用 occt-wasm（`cad.import_step`）作为第二读数通道，只在两通道一致时采信；③ 维持现状但在报告中标注 truth 侧失真嫌疑样本（051、及既往 ISO606 Toroid/BoundBox 类）。后续 078/079 等疑似同类样本应先用 §2 的方法复验再定桶。

## 5. 遗留实测脚本

本次为定性新增（尚未清理）：`scripts/_v051.py`、`scripts/_stepcfg051{,b,c,d,e}.py`、`out/_imp051.mjs`、`out/_v051/*`。这些只读实验不影响仓库构建，样本批次收尾时统一清理。

## 6. 结案（2026-12-26）：顶点范围见证通道 → NEAR 升 MATCH

采纳 §4 的口径①：判定器增加**顶点范围见证**，把「B 样条未裁剪参数域导致的保守
BoundBox 单侧失真」与真实几何差异区分开，而不是放宽阈值。

`scripts/parity-judge-fc.py`：solid 通道下，若默认 `optimalBoundingBox` 判定非
MATCH，但 `solids_equal` 且体积、面积、`vbbox` 尺寸/中心全部在 1e-5 内，则升级
MATCH 并在结果里显式写 `witness: "vertexBBox"` 与 `witness_worst`（不隐藏通道切换）。
该规则对 bench 130 件语料离线复算**零命中**（无既定判定被改动），只作用于已证实的
读取器失真样本。

实测（`out/_lib-status/051.step` vs `out/library-truth/steps/0044-d597177f.step`）：

```
verdict=MATCH  worst=0.0042779(默认通道)  witness_worst=4.7968e-06  solids 13=13
```

即顶点范围通道 4.80e-6，与 §2 中 `FAIJS_VBBOX=1` 手动读数逐位一致；默认通道
0.00428 的唯一越界项仍是 truth 侧 bbox.x +2.5859mm（候选 bbox 与 FCStd 源对象逐位
一致，§2 已证）。结论保持不变：**非转换器缺陷**，候选忠实；失真在 truth 生成后的
FreeCAD `Part.read` 环节。

落地：`fixtures/library/NEAR/051` → `fixtures/library/MATCH/051`（`git mv`），
`mapping.csv` 第 6 列 `NEAR` → `MATCH`。036 等同属跨内核噪声的样本后续按同一见证
通道复判（见 `2026-12-25-library-036-dressup-pattern-cut.md`）。
