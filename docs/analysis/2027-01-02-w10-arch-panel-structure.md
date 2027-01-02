# W10：阶段 2 A 类 Python 代理 — ArchPanel._Panel 与 ArchStructure._Structure

- 日期：2027-01-02
- 开工基线：`e66ae599`（W9 已双远端推送），`@faicad/faijs@0.58.0`
- 范围：新增 `src/arch-panel.ts`、`src/arch-structure.ts`、`src/w10-arch-panel-structure.test.ts`；修改 `src/feature-translate.ts`、`src/codegen.ts`、`src/convert.ts`、`src/w8-proxies.test.ts`、`src/w9-arch-component.test.ts`、`src/compound-filter.test.ts`、`src/feature-translate.test.ts`、`src/codegen.test.ts`、`scripts/roundtrip-pass.txt`、本报告、计划文档

## 1. 结论

### ArchPanel._Panel（`library2/013`）

| 对象 | 源码形态 | 发射 | 结果 |
|---|---|---|---|
| `Panel` | Base=`DWire`（保存态单面），显式 `Normal=(0,0,1)`，`Thickness=18`，`Sheets=2` | `cad.extrude(base, [0,0,18])` → `cad.place(ext0, +Z18)` → `cad.compound([ext0, sheet1])` | native + 等价门禁 PASS（2 solid / 28 face / 72 edge / 48 vertex，vol 895139.47） |
| `Panel001` | Base=`DWire001`（保存态单面），`Normal=(0,0,0)` 自动法向 `(0,0,-1)`，`Sheets=1` | `cad.extrude(base, [0,0,-18])` → `cad.unifySameDomain` | native + PASS（1 solid / 10 face，vol 267569.74） |
| `Panel002` | `CloneOf=Panel001` | 剥离克隆源 Placement 后 `cad.clone(Panel001)`，自身 Placement `Pz=54` 由 codegen M8.3 施加 | native + PASS（bbox z 36..54） |

**`library2/013` imports 3→0**，整件 `translated=5 / pythonBaked=0 / l3Prime=0`。

### ArchStructure._Structure（`library/040`）

唯一语料 `Structure029`：`Base=Fusion055`，保存态 `PartShape5` 为含 solid 的 compound，无 `CloneOf/Additions/Subtractions/Axis/Host`；源码命中 `getExtrusionData` 提前返回 None 的「Base solid 纯拷贝」分支。转换期计划生成 `cad.unifySameDomain(Fusion055)`（源 `applyShape.removeSplitter()`），但 `Fusion055` 保存态含 B-spline 面，等价门判定 `cross-kernel-sensitive:surface:bspline` 后按既有策略冻结回 L3′ `PartShape6.brp`；**`library/040` imports 3→3 不变**（门禁机制与资源冻结结果与 W10 前一致，未引入回归）。该分支已为后续解析实体 Base 的 Structure 样本准备好静态路径。

## 2. 源码与静态判定

### ArchPanel（FreeCAD `src/Mod/BIM/ArchPanel.py`）

- `execute()` 首行 `if self.clone(obj): return`：`CloneOf` 指向同类型 `ArchPanel._Panel` 时拷贝 `CloneOf.Shape`，以自身 Placement 落地，优先于 Base 几何分支。
- 无 CloneOf 时：Base.Shape 无 solid 且含面 → `base.extrude(normal)`；显式 `Normal` 非零时用归一化 `Normal * Thickness`，否则用 `base.Faces[0].normalAt(0,0) * Thickness`。
- `Sheets > 1`：同一 extrude 形状按 `normalize(normal) * i * Thickness` 平移 `i=1..Sheets-1` 后 `Part.makeCompound`；单 solid 最后 `removeSplitter()`。
- 静态拒绝：`Material` 非空分层、`Offset != 0`、`WaveLength/WaveHeight != 0`、`Additions/Subtractions/Axis`、被其它对象 `Host/Hosts` 反引用、Base 含 solid、Base 面数不等于 1、非数字 Thickness/Sheets、错误类型 CloneOf、保存态缺失。

### ArchStructure（FreeCAD `src/Mod/BIM/ArchStructure.py`）

- `getExtrusionData` 在 `Base.Shape.Solids` 非空时返回 None；`execute` 走 `Base.Shape.copy()` → `processSubShapes`（无条件时为恒等）→ `applyShape`（solid 时 `removeSplitter()`）。
- 静态拒绝：`CloneOf`、`Additions/Subtractions/Axis`、`Host/Hosts` 反引用、无 Base / 自身 Base、Base 保存态无 solid、`.brp` 缺失或读取失败；其余长度/宽度/高度挤出、CloneOf 等分支在有真实样本前不猜测实现。

## 3. 实现

- `src/arch-panel.ts`（新增）：`isArchPanelProxy`（精确 `Part::FeaturePython` + `ArchPanel._Panel`）、`analyzeArchPanel`、`computeArchPanelPlans`、`ArchPanelPlanKernel`（`fromBREP/getSubShapes/surfaceNormal/release`）；使用同一 occt 内核在转换期读 Base 保存态单面并调用 `surfaceNormal(face, 0, 0)` 取得自动法向。
- `src/arch-structure.ts`（新增）：`isArchStructureProxy`（精确 `Part::FeaturePython` + `ArchStructure._Structure`）、`analyzeArchStructure`、`computeArchStructurePlans`、`ArchStructurePlanKernel`。
- `src/feature-translate.ts`：
  - 末尾新增 `archPanelPlans`、`archStructurePlans` 参数；
  - ArchPanel 分支：extrude（单 sheet 追加 `cad.unifySameDomain`，多 sheet 追加 `cad.place` + `cad.compound`）与 clone（剥离源 Placement 后 `cad.clone`）；计划失败/变量未解析回退既有 L3′ `shape-asset: arch-panel-<reason>` 或 baked；
  - ArchStructure 分支：剥离 Base Placement 后 `cad.unifySameDomain`，回退 `shape-asset: arch-structure-<reason>`；
  - `LINK_INPUT_PROPS` 加入 `CloneOf`，保证 Panel002→Panel001 翻译顺序依赖。
- `src/codegen.ts` / `src/convert.ts`：透传两计划；convert 在存在对应代理时初始化 occt 内核预计算计划，失败则逐对象写入 `*-plan-kernel-unavailable:*`。
- 测试：新增 `src/w10-arch-panel-structure.test.ts` 8 条（代理识别、ArchPanel 自动/显式法向与 Sheets/clone、静态拒绝矩阵、ArchStructure solid/拒绝矩阵、extrude/sheets/clone/refine 发射与 fallback）；同步更新 W8/W9/W6 与 translate/generateModel arity 偏移测试。

## 4. 验收

- 单件转换：`library2/013.FCStd` `ok=true`，`translated=5 / pythonBaked=0 / l3Prime=0 / imports=0`；`Panel/Panel001/Panel002` 均 `native` 且等价门禁 `PASS`。`library/040.FCStd` `ok=true`，`Structure029` 计划成立但门禁 `cross-kernel-sensitive:surface:bspline` 冻结 L3′，`imports=3`（不变）。
- roundtrip：`../library2/013.FCStd` 与 `../library/040.FCStd` 均 **PASS**（`out/w10-roundtrip.json`：total=2, pass=2, fail=0, skip=0）。`../library2/013.FCStd` 已按编号顺序写入 `scripts/roundtrip-pass.txt`（`../library2/011.FCStd` 与 `../library2/014.FCStd` 之间）；`040.FCStd` 已在本清单既有条目中。
- FreeCAD v2 parity：`library2/013.FCStd` **1/1 MATCH**（rootSetEqual=true，worst 2.9999986e-9，`out/w10-parity/parity.jsonl`），`fcstd-parity-v2 gate PASS`。
- 静态检查：`npm run typecheck`、`npm run lint`、`npm run build` 通过；`npm run test:unit -- --reporter=dot`：**81 文件 1004 测试全绿**。

## 5. 已知剩余与后续

- 阶段 2 A 类剩余：Shape2DView（6/5，HLR 投影）、Draft BSpline/BezCurve（136/12）、Draft ShapeString（41/14，需字体轮廓）、InvoluteGearFeature/SprocketFeature；ArchMaterial/LinearDimension/ArchAxis 无 Shape 或纯标注不消耗 `import_brep`。
- 阶段 2 B 类：BOPTools BooleanFragments/Connect 待上游 occt-wasm `generalFuse`/`connect` 能力（方案见 `docs/plans/2027-01-02-boptools-boolean-fragments-connect-upstream-plan.md`）。
- ArchStructure 语料唯一实例因继承 B-spline 面触发跨内核对拍策略冻结 L3′；若后续放宽需走上游 bspline 结构化等价见证，不在本仓放宽容差。
- 阶段 3/4/5/6（raw BREP L2、剩余翻译器、根链认证与性能、上游能力）按主计划继续。

## 6. 数据与复现

- `out/w8-probe/library2_013/mapping.json`、`out/w8-probe/library_040/mapping.json`
- `out/w10-roundtrip.json`、`out/w10-parity/parity.jsonl`、`out/w10-test.log`
