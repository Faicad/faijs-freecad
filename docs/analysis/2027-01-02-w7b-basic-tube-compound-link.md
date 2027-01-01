# W7b：阶段 2 A 类 — `BasicShapes.TubeFeature` 静态翻译 + `Part::Compound` 恒等 `App::Link` 别名

- 日期：2027-01-02
- 开工基线：`25422602`（W7 已双远端推送），`@faicad/faijs@0.58.0`（`node_modules/@faicad/faijs/dist/index.js`）
- 范围：`src/feature-translate.ts` + `src/feature-translate.test.ts` + `scripts/roundtrip-pass.txt` + 本报告 + 计划文档

## 1. 结论

- **`BasicShapes.Shapes.TubeFeature` 静态翻译为 `cad.cylinder` / `cad.subtract`**：FreeCAD `makeTube(outer, inner, height)` 的语义是外圆柱减内圆柱（`0 < inner < outer`），参数全部来自 XML 属性 `OuterRadius` / `InnerRadius` / `Height`，转换期静态判定；非法参数/缺属性保持既有 shape-asset（有冻结 Shape 时）或 baked，不做运行期试探。
- **`Part::Compound` 解析恒等单 `App::Link` 别名**：当 `Links` 里的成员是 `App::Link` 且为本地同文档、`Placement`/`LinkPlacement` 均恒等、`Scale=1`、`ScaleVector=(1,1,1)`、`ElementCount=0` 的单对象链接时，直接用其 `LinkedObject` 的几何变量参与 `cad.compound`；非恒等/多元素链接继续走既有 missing-members shape-asset fallback。`qq/圆环.FCStd` 的 `SectionCutCompound → Tube_CutLink → Tube` 因此闭环。
- **实测收益（2 个 TubeFeature 产品，基线 `25422602` vs 本批）：**

| 产品 | 基线 imports | 本批 imports | Δ | 说明 |
|---|---:|---:|---:|---|
| qq/圆环.FCStd | 1 | 0 | -1 | Tube 转 native；SectionCutCompound 经 Link 别名转为 compound；`CopySectionCutY` 未进入根发射 |
| qq/圆环 (1).FCStd | 3 | 1 | -2 | Tube 转 native（-1）；SectionCutCompound 转 compound（-1）；剩余 1 为既有 `ShapeBinder` empty-support fallback |
| **合计** | **4** | **1** | **-3** | |

## 2. 实现

- `src/feature-translate.ts`：
  - 新增 `BasicShapes.Shapes.TubeFeature` 分支：校验 `OuterRadius > 0`、`Height > 0`、`0 <= InnerRadius < OuterRadius`；发射 `cad.cylinder`（外）→ `cad.cylinder`（内，若 `inner > 0`）→ `cad.subtract`；无内孔时单外圆柱直接作为对象输出；非法参数有冻结 Shape 时返回 `shape-asset: tube-invalid-params`。
  - `Part::Compound` 成员变量解析新增简单 `App::Link` 别名：读取 `LinkedObject` 的 `XLink @name`（兼容 `@value`），要求 `Placement` 恒等、`LinkPlacement` 恒等、`Scale === 1`、`ScaleVector` 各分量为 1、`ElementCount === 0`；成员过滤保留 `App::Link` 供该解析，不满足条件仍返回 `undefined` 走原 fallback。
- `src/feature-translate.test.ts`：新增 W7b 三条测试（Tube 正例、非法参数 fallback、Part::Compound 恒等 Link 别名解析）。

## 3. 验收

- 单测：`npm run test:unit -- --reporter=dot`：**78 文件 980 测试全绿**；`npm run typecheck && npm run lint && npm run build` 通过（build 仅既有 `import.meta` iife warning）。
- roundtrip（`out/w7-probe/tube-rt2.json`）：`qq/圆环.FCStd`、`qq/圆环 (1).FCStd` **2/2 PASS**（fail=0, skip=0）；已按序追加到 `scripts/roundtrip-pass.txt`。
- FreeCAD v2 parity（`out/w7-parity-tube2/parity.jsonl`）：**2/2 MATCH**；CI 关键 9 件（`out/w7-parity-ci9b/parity.jsonl`）：**9/9 MATCH**。
- 已知剩余：`qq/圆环 (1).FCStd` 仍有 1 个 `CopySectionCutY`（`PartDesign::ShapeBinder`，Support 为空）的 frozen shape fallback；属于既有 empty-support 语义，不在本批处理。

## 4. 后续

- 继续清理阶段 2 A 类剩余的真实 import 对象：`PathArray`（35 对象 / 5 产品，当前仍需从路径草图/边静态采样位置，复杂度较高）、`ArchBuildingPart`（2/2，compound of Group）、`JoinFeatures._PartJoinFeature`（1/1，Connect 需 `shapeOfMaxVol` 语义）。
- 阶段 2 B 类 `FeatureBooleanFragments` / `FeatureConnect` 仍待上游 `booleanFragments` / `connect` op；阶段 3 raw BREP L2 与阶段 4–6 按计划继续。
