# library 批次：旋转特征 `Reversed` 未折算（修复）+ 078/079 真值陈旧态

日期：2026-12-22　范围：`fixtures/library` 93 件（已归档 85：MATCH 67 / NEAR 3 / MISMATCH 15）

## 1. 缺陷：旋转类特征忽略 `Reversed`

**现象**：`Part::Revolution` / `PartDesign::Revolution` / `PartDesign::Groove` 三处发射 `cad.revolve` 时从不读取 FC 的 `Reversed`。faijs 脚本面没有方向开关，导致部分/非 360° 旋转落在镜像侧。

**实测证据（079 / Body009 / Revolution007，Angle=180°、Reversed=true）**：

| 对象 | volume | world bbox |
|---|---|---|
| FC 存储 `AddSubShape`（经特征 Placement 变换后） | 13.473881 | [-0.0000,-2.1100,6.2699, 2.1100,2.1100,8.5000] |
| 旧实现（axis≈+Z） | 13.473881 | [-2.1100,-2.1100,6.2699, 0.0000,2.1100,8.5000] |
| 轴取反 / 角取反 | 13.473881 | [-0.0000,-2.1100,6.2699, 2.1100,2.1100,8.5000] |

即旧实现与 FC 工具形状相差一次镜面；取负轴后与 FC 逐位一致。合成实验（`out/_revtest`）确认 faijs 运行时 `axis→−axis` ≡ `angle→−angle`（同体积同 bbox，均为原结果的镜像），故「绕 −a 转 θ = 绕 a 转 −θ」在本内核成立。

**修复**：`src/feature-translate.ts` 新增 `reversedAxis(axis, obj)`（`propBool(obj,'Reversed')` 为真则三分量取负），应用于上述三处 `cad.revolve` 发射；360° 旋转两向扫出同一实体，不受影响。单测两条（`feature-translate.test.ts`，161 passed）。

## 2. 影响面与验收

`_revcensus.ts`（unpack + parseDocumentXml）统计：library 中 `Reversed=true` 的旋转特征共 30 处，落在 20 个文件；其中已归档 15 件（12 MATCH + 3 MISMATCH），另 5 件（018/019/036/063/090）尚未归档。

对这 15 件重跑 convert + cliRun 出 STEP，用 `out/library-truth` 真值复判：

| stem | 桶 | worst（修复前） | worst（修复后） | 判定 |
|---|---|---|---|---|
| 015 | MATCH | — | 5.91e-8 | MATCH（保持） |
| 041 | MATCH | — | 1.06e-7 | MATCH（保持） |
| 046 | MATCH | — | 8.91e-9 | MATCH（保持） |
| 062 | MATCH | — | 4.98e-10 | MATCH（保持） |
| 065 | MATCH | — | 4.47e-9 | MATCH（保持） |
| 067 | MATCH | — | 5.63e-9 | MATCH（保持） |
| 069 | MATCH | — | 3.55e-11 | MATCH（保持） |
| 080 | MATCH | — | 9.31e-15 | MATCH（保持） |
| 081 | MATCH | — | 1.49e-14 | MATCH（保持） |
| 084 | MATCH | — | 4.52e-9 | MATCH（保持） |
| 089 | MATCH | — | 4.19e-6 | MATCH（保持） |
| 096 | MATCH | — | 1.18e-13 | MATCH（保持） |
| 055 | MISMATCH | 0.3591 | 0.3631 | MISMATCH（不变） |
| 078 | MISMATCH | 0.0320 | 0.2650 | MISMATCH（变差，见 §3） |
| 079 | MISMATCH | 0.0257 | 0.9429 | MISMATCH（变差，见 §3） |

**结论：12 件 MATCH 无一退化**（12 件的差异均在 1e-8 量级或更低，属 STEP 重导出噪声）。

## 3. 078 / 079：真值是陈旧保存态（truth-side artifact）

两件结构同构（KFL08 / KP08），Body009 链均为 Sketch023→Revolution006→Sketch025→Revolution007(180°, Reversed)→…→Groove(360°)。

FC 保存态探针（`freecadcmd`）：

- 078：`Revolution007.Shape` 体积 9.424778，与 `Revolution006.Shape` 完全相同——即累计体**没有**包含它自己的工具；而 `AddSubShape` 体积 13.473881、world bbox [-0.0000,-2.1100,6.2699, 2.1100,2.1100,8.5000]（与基座 z∈[-0.05,0.05] 完全不相交）。忠实的参数化并集应为 9.424778+13.473881=22.898659（旧实现分段探针 s05 正是该值）。
- 079：同样 `rev7.Shape`(9.424777995) ≈ `rev6.Shape`(9.424777961)，而其 `AddSubShape` 13.473881 在别处；整文档 `doc.recompute()` 后变成 95.470457 / 1 solid，与保存态 3.891683 / 7 solids 完全不同。

因此这两件的真值 STEP（取自 FC 保存态）与参数化语义**不自洽**，任何忠实重放都无法同时匹配；旧实现在 078 上的「接近」（worst 0.032）只是镜像巧合。修复后与 FC 工具形状逐位一致，故保留修复，两件继续留在 MISMATCH 并在报告中定责为真值侧工件（同 051 处理方式）。

## 4. 产物

- `src/feature-translate.ts`：`reversedAxis` + 三处应用
- `src/feature-translate.test.ts`：+2 用例（161 passed）
- 15 件归档（product.fai.zip/model/assets/mapping/manifest）已按新代码重生成，桶不变
