# W7：阶段 2 A 类 — `ArchSectionPlane._SectionPlane` 静态重建（复用 Draft 2D 解析轮廓）

- 日期：2027-01-02
- 开工基线：`0dab09bc`（W6c 已双远端推送），`@faicad/faijs@0.58.0`（`node_modules/@faicad/faijs/dist/index.js`）
- 范围：`src/draft-draw.ts` + `src/convert.ts` + `src/codegen.ts` + `src/draft-draw.test.ts` + `scripts/roundtrip-pass.txt` + 本报告 + 计划文档

## 1. 结论

- **ArchSectionPlane 辅助平面不再依赖 `cad.import_brep`**：`ArchSectionPlane._SectionPlane` 的冻结 Shape 是一个平面矩形面（`Part.makePlane` + Placement），没有实体建模语义。转换期复用 Draft 2D 的静态 L2 解析重建路径（`extractDraftDrawing`：从冻结 `.brp` 读取解析线框 → `cad.sketchOnPlane`），把 26 个 Section 对象全部从 L3′ shape-asset 转为 L2 rebuilt（零 BREP 依赖、无运行期试探）。
- **静态识别**：`src/draft-draw.ts` 新增 `isArchSectionPlaneObject(obj)`，仅识别 `App::FeaturePython` 且 `Proxy.class === '_SectionPlane'`、模块属于 `ArchSectionPlane` / `BIM.ArchSectionPlane` / `BIM` / `Arch` 的内置代理；其他 `App::FeaturePython` 保持原处置。`src/convert.ts` 在既有 Draft 2D 提取循环中纳入该对象；`src/codegen.ts` 仅在 `draftDrawings` 命中时走同一 `cad.sketchOnPlane` 发射分支（对象自身 Placement 仍作为 lift frame）。
- **实测收益（5 个含 ArchSectionPlane 的产品，HEAD `0dab09bc` 基线 vs 本批）：**

| 产品 | 基线 imports | 本批 imports | Δ | Section 对象 |
|---|---:|---:|---:|---:|
| library2/001.FCStd | 47 | 41 | -6 | 6 |
| library2/003.FCStd | 13 | 8 | -5 | 5 |
| library2/005.FCStd | 114 | 110 | -4 | 4 |
| library2/008.FCStd | 24 | 18 | -6 | 6 |
| library2/009.FCStd | 12 | 7 | -5 | 5 |
| **合计** | **210** | **184** | **-26** | **26** |

基线数据由独立 `git worktree`（HEAD `0dab09bc` + 共享 0.58.0 `node_modules`）同脚本测得；本批由相同计数口径实测。

## 2. 实现

- `src/draft-draw.ts`：新增并导出 `isArchSectionPlaneObject`，识别 FreeCAD 内置 `ArchSectionPlane._SectionPlane`（`App::FeaturePython`）；保留 `isDraft2DObject` 原语义。
- `src/convert.ts`：Draft 2D 提取循环条件扩为 `isDraft2DObject(obj) || isArchSectionPlaneObject(obj)`；复用 `extractDraftDrawing(obj, archive, placements.get(name))`，无新增运行期分支/兜底。
- `src/codegen.ts`：draft-draw 发射分支允许 `Part::Part2DObjectPython` 或 `App::FeaturePython`（后者仅当 `draftDrawings` 中有静态提取结果时命中）。Section 输出的闭合矩形轮廓走 `cad.sketchOnPlane`（默认 `as:'face'`），无 `cad.import_brep`。
- `src/draft-draw.test.ts`：新增 `isArchSectionPlaneObject` 正/负例（模块、类名、对象类型）。

## 3. 验收

- 单测：`npm run test:unit -- --reporter=dot`：**78 文件 977 测试全绿**；`npm run typecheck && npm run lint && npm run build` 通过（build 仅既有 `import.meta` iife warning）。
- roundtrip（当前代码，`scripts/roundtrip-gate.mjs --only out/w7-probe/section-rt5.txt --report out/w7-probe/section-rt5.json`）：**4 PASS / 0 FAIL / 1 SKIP**。`library2/003`、`005`、`008`、`009` 均 PASS；`library2/001` SKIP 于既有上游能力缺口 `sketchOnPlane:contour-spline-rational-unsupported; contour-spline-trim-unsupported`（与 SectionPlane 无关，未写入 pass 清单）。
- `scripts/roundtrip-pass.txt`：按编号顺序在 `../library2/014.FCStd` 前插入 `../library2/003.FCStd`、`../library2/005.FCStd`、`../library2/008.FCStd`、`../library2/009.FCStd`（4 个新 PASS，均为当前代码 roundtrip PASS 且 import 下降）。
- FreeCAD v2 parity（`out/w7-parity-section5/parity.jsonl`，5 个样本）：**5/5 MATCH**。
- CI 关键回归 v2 parity（`scripts/fcstd-parity-v2-gate.txt` 9 件，`out/w7-parity-ci9/parity.jsonl`）：**9/9 MATCH**。
- 基线 worktree：`out/w7-probe/head-wt`（detached HEAD `0dab09bc`，共享 `node_modules` junction；清理时先删 junction 再 `git worktree remove --force out/w7-probe/head-wt`）。

## 4. 后续

- 阶段 2 A 类剩余候选需要先按当前代码刷新对象级 disposition（旧计划中的 Draft Circle/Rectangle/Wire 多数已由 `draft-draw` L2 覆盖）：Arch 容器/元数据（`ArchBuildingPart` 等）、PathArray 静态展开、`JoinFeatures._PartJoinFeature`、`BasicShapes.Shapes.TubeFeature` 等；其中 PathArray 与 Arch 容器的收益需按真实产品 import 与 root gate 判断。
- 阶段 2 B 类 `FeatureBooleanFragments` / `FeatureConnect` 仍等待上游 `booleanFragments` / `connect` op 能力。
- 阶段 3 raw BREP L2 与阶段 4–6 按计划继续。
