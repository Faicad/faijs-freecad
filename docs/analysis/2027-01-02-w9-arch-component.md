# W9：阶段 2 A 类 Python 代理 — ArchComponent.Component 纯 Base 拷贝/refine

- 日期：2027-01-02
- 开工基线：`0d4ad2a0`（W8 已双远端推送），`@faicad/faijs@0.58.0`
- 范围：新增 `src/arch-component.ts`、`src/w9-arch-component.test.ts`；修改 `src/feature-translate.ts`、`src/codegen.ts`、`src/convert.ts`、`src/w8-proxies.test.ts`、`src/compound-filter.test.ts`、`src/feature-translate.test.ts`、`src/codegen.test.ts`、`scripts/roundtrip-pass.txt`、本报告、计划文档

## 1. 结论

`ArchComponent.Component` 的「纯 Base 拷贝」分支静态落地，**`library2/011` 实现零 `import_brep`（4→0）**，该产品由此前 W8 的 4 个 ArchComponent shape-asset 全部转成 native：

| 对象 | Base | 结果 reason | 门禁 |
|---|---|---|---|
| `Component` | `Fusion`（identity Placement） | `arch-component-refine` | solid PASS（vol 7017008.99 / faces 3 / edges 5） |
| `Component001` | `Box`（Placement [-70,-70,1800]） | `arch-component-refine` | solid PASS（vol 31360000 / faces 6 / edges 12） |
| `Component002` | `Box001`（Placement [-70,0,450]） | `arch-component-refine` | solid PASS（vol 5488000 / faces 6 / edges 12） |
| `Component003` | `Array`（identity Placement，W8 Draft Array native） | `arch-component-refine` | solid PASS（vol 56136071.93 / 8 solids / 24 faces / 40 edges） |

`library2/011` 的 `BuildingPart`（W8 native 面复合体）因此引用全部 native 上游，整个产品 mapping `l3Prime:0`、`imports=0`。

## 2. 源码与静态判定

FreeCAD `src/Mod/BIM/ArchComponent.py`：

- `Component.execute`：`clone(obj)` 空；`Base.Shape` 非 null 时 `base_shape = Part.Shape(Base.Shape); base_shape.Placement = Identity`，`processSubShapes`（无 Additions/Subtractions 时为恒等），`applyShape(obj, final_shape, obj.Placement, allownosolid=True)`。
- `applyShape`：`shape.Solids` 时先 `shape.removeSplitter()`，再 `spread`（无 Axis 时为恒等）并写入 `obj.Shape`，随后施加 `obj.Placement`；非 solid 直接写入。
- `clone(obj)`：`CloneOf` 非空时直接拷贝 `CloneOf.Shape`。
- `processSubShapes`：遍历 `Additions`/`Subtractions`，并扫描文档内 `Host`/`Hosts` 反引用收集减法体。

`src/arch-component.ts` 的静态计划（`computeArchComponentPlans`）逐对象检查并读保存态 `.brp`：

- 精确识别 `Part::FeaturePython` + `Proxy = ArchComponent.Component`；
- 拒绝 `CloneOf` / `Additions` / `Subtractions` / `Axis` / 任意文档对象以 `Host`/`Hosts` 指向本体（分别记 `*-unsupported`）；
- `Base` 必须存在、非自身、有保存态 `.brp` 成员；用同一 occt 内核 `getSubShapes(base,'solid').length > 0` 判定 `baseHasSolids`；失败记 `base-shape-*` / `base-brep-load-failed:*` 保持既有 L3′ shape-asset。

## 3. 实现

- `src/arch-component.ts`（新增）：`isArchComponentProxy`、`analyzeArchComponent`、`computeArchComponentPlans`、`ArchComponentPlanKernel`。
- `src/feature-translate.ts`：新增 ArchComponent 分支：
  - 计划缺失/失败/Base 变量未解析 → 有 shapeCarrier 保持 L3′ `shape-asset: arch-component-<reason>`，否则 baked；
  - `basePl = placements?.get(baseName) ?? placementOf(baseObj)`，`invBase = invertPlacement(basePl)`；非 identity 时发 `${obj.name}__unbase = cad.place(baseVar, invBase)`（剥离 Base 自身 Placement，与 Draft Clone 同法）；
  - `baseHasSolids` → `cad.unifySameDomain(cur)` 输出 `obj.name`（reason `arch-component-refine`）；否则 `cad.clone(cur)`（reason `arch-component-copy`）；
  - 对象自身 Placement 由既有 codegen M8.3 统一施加（`Part::FeaturePython` 不在 prePlaced 白名单）。
  - `translateObject` 末尾新增 `archComponentPlans` 参数。
- `src/codegen.ts` / `src/convert.ts`：`generateModel`/`translateObject` 透传 `archComponentPlans`；convert 预计算该计划（仅存在 ArchComponent 对象时初始化/复用 occt 内核）。
- 测试：新增 `src/w9-arch-component.test.ts` 3 条（代理识别、solid/non-solid/拒绝条件、剥离 Placement·unify/clone·fallback）；同步更新 `w8-proxies.test.ts`、`compound-filter.test.ts`、`feature-translate.test.ts`、`codegen.test.ts` 中依赖 `translateObject`/`generateModel` 末尾参数位置（arity 偏移）。

## 4. 验收

- 单件转换/门禁：`library2/011.FCStd` 转换 `ok=true`，`translated=11 / pythonBaked=2 / l3Prime=0`，`imports=0`；4 个 ArchComponent 与 `BuildingPart`、`Array`（Draft Array）全部 `native` + 等价门禁 `PASS`（`out/w8-probe/library2_011/mapping.json`）。
- roundtrip：`../library2/011.FCStd` **PASS**（fail=0、skip=0，`out/w9-roundtrip.json`）；已按编号顺序写入 `scripts/roundtrip-pass.txt`（`../library2/009.FCStd` 与 `../library2/014.FCStd` 之间）。
- FreeCAD v2 parity：`library2/011.FCStd` **1/1 MATCH**，`fcstd-parity-v2 gate PASS`（`out/w9-parity/parity.jsonl`）。
- 静态检查：`npm run typecheck`、`npm run lint`、`npm run build` 通过；`npm run test:unit -- --reporter=dot`：**80 文件 996 测试全绿**。

## 5. 已知剩余与后续

- ArchComponent 仅覆盖无 CloneOf/Additions/Subtractions/Axis/Host 的纯 Base 分支；语料 4/4 命中，其它分支（含 Hosted 减法、CloneOf、Axis spread）在有真实样本前保持静态拒绝，不放宽/不近似。
- 阶段 2 A 类剩余：ArchPanel `_Panel`（3 对象/1 产品）、ArchStructure `_Structure`（1 对象/1 产品）、Shape2DView（6/5，HLR 投影）、Draft BSpline/ShapeString/BezCurve、InvoluteGearFeature；ArchMaterial/LinearDimension/ArchAxis 无 Shape 或纯标注不消耗 `import_brep`。阶段 2 B 类 BOPTools BooleanFragments/Connect 待上游 occt-wasm `generalFuse`/`connect` 能力（方案见 `docs/plans/2027-01-02-boptools-boolean-fragments-connect-upstream-plan.md`）。

## 6. 数据与复现

- `out/w9-proxy-scan.json`：语料剩余 A 类代理扫描（ArchComponent.Component 4 对象均在 `library2/011`）。
- `out/w8-probe/library2_011/mapping.json`、`out/w9-roundtrip.json`、`out/w9-parity/parity.jsonl`。
