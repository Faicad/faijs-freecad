# W8：阶段 2 A 类 Python 代理 — Draft Array / Draft PathArray / ArchBuildingPart.BuildingPart / JoinFeatures._PartJoinFeature

- 日期：2027-01-02
- 开工基线：`ef96d6d8`（W7b 已双远端推送），`@faicad/faijs@0.58.0`（`node_modules/@faicad/faijs/dist/index.js`）
- 范围：新增 `src/arch-buildingpart.ts`、`src/partjoin.ts`、`src/patharray.ts`、`src/w8-proxies.test.ts`；修改 `src/feature-translate.ts`、`src/codegen.ts`、`src/convert.ts`、`src/feature-translate.test.ts`、`src/compound-filter.test.ts`、`src/codegen.test.ts`、本报告、计划文档

## 1. 结论

本批把阶段 2 A 类四个内置 Python 代理接入转换期静态计划 + 参数化发射：

- **Draft Array（`Draft._Array` / `draftobjects.array.Array`）**：删除 `W8_UNFREEZE` 冻结早退，按 FreeCAD `array.py::rect_placements/polar_placements` 与 `draftlink.py::buildShape` 语义静态发射：ortho 副本按 `rect_placements` 生成顺序取 `i·IntervalX + j·IntervalY + k·IntervalZ` 全局平移（允许计数为 0 的轴，对应只产出 base 的块）；polar 按 FreeCAD 总角步长规则（整 360° 为 `Angle/count`，部分角为 `Angle/(count-1)`）生成副本，支持 `IntervalAxis`；`Fuse=false`/`count<=1`/solidless Base 走 `cad.place` + `cad.compound`，实心 Base 且 `Fuse=true` 走 `cad.circularPattern`；失败时按既有 shape carrier 保持 L3′ shape-asset 或 baked。
- **Draft PathArray（`draftobjects.patharray.PathArray`）**：新增 `src/patharray.ts`，转换期用同一 occt 内核读取 PathObject 保存态路径（单 edge 的 line/circle，含圆弧，支持 `PathSubelements` 单个 `EdgeN`），按 `patharray.py::placements_on_path` 的固定数量等弧长规则计算每个副本相对 Base.Placement 的刚体变换（支持 `StartOffset` / `EndOffset` / `ReversePath` / `ExtraTranslation`，闭合路径 `segCount=count`、开放路径 `segCount=count-1`）；`feature-translate` 发射 `cad.place(Base, …)` 副本 + `cad.compound`。
- **ArchBuildingPart.BuildingPart**：新增 `src/arch-buildingpart.ts`，递归展开 Arch 组叶子成员，读取各成员保存态 `.brp` 静态计算顶层类型（solid / compound-of-solids）与逐 solid 面数；`feature-translate` 发射 `cad.childShapes(solid)[0]`→shell、`cad.childShapes(shell)[k]`→face 的逐面提取，再 `cad.compound`，使保存态「0 solid / 36 face」面复合体拓扑与真值一致；`OnlySolids=true`/混合 compound 等静态拒绝。
- **JoinFeatures._PartJoinFeature**：新增 `src/partjoin.ts`，`bypass` 发射 compound；`Connect/Embed/Cutout` 在转换期用同一 occt 内核在 Base/Tool 保存态 `.brp` 上复刻 `cut` 与 `shapeOfMaxVol`（Compound 取体积最大直接子件、并列 1e-8 失败），静态固定 `childShapes(tmp)[index]` 序号，再发射 `subtract` / `intersect` / `union` / 可选 `unifySameDomain`。语料唯一实例 `library/095` Connect 候选与 FreeCAD 保存态布尔容差差 ~1e-7，等价门禁 `1e-8` 不通过，按铁律冻结回 L3′ shape-asset（imports 不变）。

### 1.1 目标代理验收（45 产品 / 177 个目标对象，基线 `ef96d6d8` vs 本批）

| 目标类型 | 基线 native / L3′ / 其它 | 本批 native / L3′ / 其它 | 说明 |
|---|---:|---:|---|
| Draft Array（含 `Draft._Array` 与 `draftobjects.array.Array`） | 8 / 131 / 0 | **129 / 10 / 0** | 121 个新增 native；10 个门禁失败冻结 L3′ |
| Draft PathArray | 0 / 35 / 0 | **33 / 2 / 0** | 33 个 native；`library2/001` 的 `PathArray048/050` 门禁冻结 L3′ |
| ArchBuildingPart.BuildingPart | 0 / 1 / 1 datum | **1 / 0 / 1 datum** | `library2/011` native；`qq/轴线` 保持 preserved-only datum |
| JoinFeatures._PartJoinFeature | 0 / 1 / 0 | 0 / 1 / 0 | 静态计划/翻译落地；`library/095` 门禁失败冻结 L3′ |
| **合计** | **8 / 168 / 1** | **163 / 13 / 1** | native 163/177 |

### 1.2 产品级 `import_brep` 对比（45 个目标产品）

- 合计 **916 → 775（-141）**；26 个产品下降、19 个持平、**0 个上升**；45/45 转换 `ok=true`（0 失败）。

| 产品 | 基线 imports | 本批 imports | Δ |
|---|---:|---:|---:|
| library/005.FCStd | 9 | 5 | -4 |
| library/006.FCStd | 4 | 2 | -2 |
| library/009.FCStd | 3 | 2 | -1 |
| library/010.FCStd | 3 | 2 | -1 |
| library/013.FCStd | 4 | 3 | -1 |
| library/015.FCStd | 12 | 10 | -2 |
| library/026.FCStd | 30 | 22 | -8 |
| library/029.FCStd | 68 | 54 | -14 |
| library/031.FCStd | 11 | 10 | -1 |
| library/033.FCStd | 7 | 5 | -2 |
| library/034.FCStd | 10 | 8 | -2 |
| library/038.FCStd | 5 | 4 | -1 |
| library/048.FCStd | 7 | 3 | -4 |
| library2/001.FCStd | 41 | 21 | -20 |
| library2/005.FCStd | 110 | 63 | -47 |
| library2/008.FCStd | 18 | 8 | -10 |
| library2/011.FCStd | 6 | 4 | -2 |
| library2/030.FCStd | 28 | 26 | -2 |
| library2/036.FCStd | 6 | 5 | -1 |
| library2/046.FCStd | 6 | 4 | -2 |
| library2/051.FCStd | 6 | 5 | -1 |
| library2/059.FCStd | 95 | 90 | -5 |
| library2/072.FCStd | 1 | 0 | -1 |
| library2/073.FCStd | 4 | 2 | -2 |
| library2/074.FCStd | 14 | 13 | -1 |
| library2/080.FCStd | 6 | 2 | -4 |

- `import_brep` 未下降的目标样本：`library/065`（1，两个 polar Fuse=true Array 候选未通过门禁冻结）、`library/095`（1，PartJoin Connect 门禁冻结）、`qq/Klle造型原型设计`（8，PathArray Base 为 2D wire，不在 gate target）、`qq/钻石面案例`（1，PathArray 翻译但根链被冻结 Chamfer 覆盖裁剪，未发射，详见 §5）。

## 2. 实现

- `src/arch-buildingpart.ts`（新增）：`isBuildingPartProxy` 精确匹配 `ArchBuildingPart.BuildingPart`；`expandBuildingPartLeaves` 递归展开 `ArchBuildingPart`/组对象叶子去重保序；`computeBuildingPartPlans` 读取每个成员保存态 `.brp` 的顶层类型与逐 solid 面数（compound-of-solids 校验面数总和等于 compound 总面数，拒绝混合游离面）；`OnlySolids=true` 静态拒绝。
- `src/partjoin.ts`（新增）：`isPartJoinProxy`、`readPartJoinMode`（兼容直接 Enum/String 与 Integer+CustomEnumList）；`computePartJoinPlans` 对 `Connect/Embed/Cutout` 用同一 occt 内核在保存态 BREP 上执行同款 cut 并计算 `shapeOfMaxVol` 的静态子件序号（1e-8 并列失败）。
- `src/patharray.ts`（新增）：`isPathArrayProxy`；`computePathArrayPlans` 校验 `Align=false`、`Fuse=false`、固定数量 spacing、路径单 edge（line/circle），按 `placements_on_path` 语义求 `RefPt`、基座旋转及 `ExtraTranslation`，输出相对 Base.Placement 的刚体副本变换；`Align=true`/`Fuse=true`/多 edge/不支持曲线类型一律静态拒绝。
- `src/feature-translate.ts`：
  - 新增 BuildingPart、PartJoin、PathArray 分支；计划缺失/失败或依赖变量未解析时保持既有 shape-asset（L3′）或 baked。
  - PathArray 副本调用标记 `keepInMain: true`；`src/codegen.ts` 的 loose Body helper 路由排除该标记，避免 `out !== source` 的副本被路由进输入 Body 模块导致引用未导入的 `<Body>_out`（`qq/41` 修复，见 §3）。
  - 重写 Draft Array 分支：删除 `W8_UNFREEZE`；新增 `fallbackAsset`；ortho 按 `rect_placements` 顺序与零计数轴语义；polar 支持 `count=0/1`、`IntervalAxis`，修正 `angle`/`axis`/`center` 解析与总角步长。
  - `translateObject` 增加 `buildingPartPlans`、`partJoinPlans`、`pathArrayPlans` 三个参数；`src/codegen.ts` / `src/convert.ts` 透传并预计算三计划（convert 内使用 `initOcctWasm()`）。
- 测试：新增 `src/w8-proxies.test.ts` 12 条（四类代理识别、组展开、面计数/混合拒绝、PartJoin 静态 maxVol/并列拒绝/bypass/Connect、PathArray 等弧长/偏移/Align 拒绝/发射 keepInMain、Draft Array ortho 顺序与 polar count=0）；`src/codegen.test.ts` 新增 PathArray `keepInMain` 模块路由回归 1 条；同步修正 `compound-filter.test.ts`、`feature-translate.test.ts` 中依赖 `translateObject` arity 末尾参数位置的既有测试偏移。

## 3. 关键修复：qq/41 PathArray 副本路由

- 现象：PathArray 计划算出 9 个纯平移副本、几何与保存态真值一致，但候选生成把 `PathArray__copy*` 发到 `Body001` 模块并在 `Body001_out` 声明前引用它，门禁报 `unknown variable "Body001_out"`，全部 target 冻结回退，`qq/41` imports 1→2。
- 根因：`codegen` 的模块路由把「无自属 Body 且 `out !== source`」的调用当作 Body 链辅助调用，按输入 Body 路由；PathArray 副本正是 `out=PathArray__copyN`、`source=PathArray`。
- 修复：`CadCall` 增加 `keepInMain`，PathArray 副本置位；codegen loose helper 路由排除该标记。修复后 `qq/41` PathArray 转换期等价门禁 PASS（solid 通道 volume delta ~2.1e-15、area/length delta 0、solids 18=18、faces 54=54、edges 90=90、`topologyEqual=true`），imports 保持 1（PathArray 不再走 `.brp`，改为导入 Body001 的 `Sphere001.Shape` 资产，数量持平）。

## 4. 验收

- 单测：`npm run test:unit -- --reporter=dot`：**79 文件 993 测试全绿**。
- 类型/静态检查：`npm run typecheck`、`npm run lint` 通过；`npm run build` 通过（仅既有 iife `import.meta` warning）。
- 转换期等价门禁：45 个目标产品转换 `ok=true`；`library2/011` BuildingPart、`qq/41` PathArray、`library/009/010/048/library2/005` Draft Array 等 native 候选门禁 PASS（详见基线 JSON / 探针 mapping）；`library/095` PartJoin Connect 因内核布尔容差 ~1e-7 > 1e-8 门禁失败冻结 L3′。
- roundtrip（`out/w8-roundtrip-pass.json`）：`library/009`、`library/010`、`library/048`、`library/005`、`library2/005`、`library2/011`、`library/095`、`qq/41` **8/8 PASS**（fail=0, skip=0）；以上样本均已在 `scripts/roundtrip-pass.txt`，无需新增清单条目。
- FreeCAD v2 parity（`out/w8-parity/parity.jsonl`）：5 件（`library/009`、`library/048`、`library/095`、`library2/011`、`qq/41`）**5/5 MATCH**，`fcstd-parity-v2 gate PASS`（GateSummary 5 件、archiveContract 5 件）；其中 `library2/011` surface 通道 BuildingPart area delta 0 / 计数 36/36、`qq/41` PathArray solid 通道 volume delta 1.6e-16 / solids 18=18 / faces 54=54。

## 5. 已知剩余与后续

- 门禁冻结 L3′（10 个 Array + 2 个 PathArray + 1 个 PartJoin）：候选已参数化生成，但等价门禁按铁律回退冻结；后续如内核布尔/曲面精度或拓扑计数差异被上游修复，可自动重新认证，不在转换器里放宽门禁或硬编码序号。
- `qq/钻石面案例`：PathArray 计划翻译为 native，但文档根链中 `Array`/`Fusion` 无保存态 Shape 且 `Chamfer` 为冻结 L3′ 覆盖，聚合层 DCE 只保留 `Chamfer` 导入，PathArray 未在 `model/main.faijs` 发射；imports 1→1 未变化。roundtrip 对 `PathArray` 的 root 重现失败（`root not reproduced: PathArray(Part::FeaturePython) vol=98.0000 bbox=[24.700,-3.500,-31.500,25.700,3.500,30.500]`）是既有根链裁剪问题（该样本不在 `scripts/roundtrip-pass.txt`），归阶段 5 根链认证，不属于本批回归。
- `qq/Klle造型原型设计`：PathArray Base 为 2D wire 形，转换期 `gateCoverage` 为 `not-gate-target`，imports 8→8；参数化发射已覆盖但未计入 gate 认证。
- 继续清理阶段 2 剩余 A/B 类内置代理（如 `CompoundTools` 其它分支、`ShapeString`、`FeatureBooleanFragments` / `FeatureConnect` 待上游 op）与阶段 3 raw BREP。

## 6. 数据与复现

- 目标扫描：`out/w8-target-proxy-scan.json`（45 产品 / 177 目标对象）；属性样本：`out/w8-target-props.json`、`out/w8-patharray-props.jsonl`。
- 基线/本批全量 45 产品：`out/w8-head-baseline.json`、`out/w8-current.json`（字段 `rel, ok, error, imports, elapsedMs, counts, objects`）。
- 探针脚本：`out/w8-probe.ts`（单产品转换与 mapping）、`out/w8-print-plans.ts`（计划打印）、`out/w8-baseline.ts`（批量 imports 对比）。
- roundtrip：`out/w8-roundtrip-pass.json` / `out/w8-roundtrip-pass.log`（8/8 PASS）；含 `qq/钻石面案例` 的 9 件诊断记录见 `out/w8-roundtrip.json`（8 PASS / 1 既有根链失败）。
- parity：`out/w8-parity/parity.jsonl`、`out/w8-parity.log`。
