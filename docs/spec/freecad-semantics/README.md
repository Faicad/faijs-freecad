# FreeCAD source semantics (Source-first baseline)

本目录是 FCStd → faijs 转换器的**语义规范来源**，不是语料统计的副产物。

- 固定基线：`FreeCAD/FreeCAD` commit `b4b2966d4e253cecccc043e09d382908648ae472`（`weekly-2026.07.01-24-gb4b2966d4e`）。
- `source-baseline.json`：14 条文档/PartDesign/Part/TopoShape 语义锚点，每条带 `file:line` 的 `sourceRef` 与源码文件 sha256。
- `property-matrix.json`：`App` / `PartDesign` / `Part` / `Sketcher` 的 `ADD_PROPERTY`、`ADD_PROPERTY_TYPE` 与 `PropertyEnumeration.setEnums` 覆盖矩阵（PartDesign 206 条属性、62 条枚举）。
- 代码侧常量：`src/freecad-semantics.ts`（`FREECAD_SEMANTIC_RULES` / `RESOLVER_SOURCE_REFS`），发布运行期只读这些纯 TS 常量，不读 FreeCAD。

## 规则

1. **源码先于语料**：新增或改写文档语义规则（root 判定、Placement、Attachment、Body/Tip、Link、Pattern、DressUp 等）必须先有 `sourceRef`，再用语料/golden 做 conformance。
2. **golden 只做验证**：FreeCAD oracle 输出的 RootManifest / BREP 是开发与 CI 的对照数据，不进入发布运行时，也不作为规则唯一依据。
3. **数据覆盖盲区**：语料没覆盖到的分支按源码实现；临时兼容规则必须显式标 `empirical`，不能冒充源码规则。
4. **不写本机路径/凭据**：本目录只含仓库相对路径与固定 commit。

## 锚点与现行实现对照

| sourceRef | 语义 | 现行实现 | 状态 |
| --- | --- | --- | --- |
| `src/App/GeoFeature.cpp:343` | 全局 Placement = group 全局 × 本地 Placement | `src/placement.ts` `composePlacement` | 已对齐；嵌套 group 由 codegen/P1-2 收敛 |
| `src/App/GeoFeatureGroupExtension.cpp:113,125` | 嵌套 group 递归相乘 | `src/placement.ts` / `src/doc-roots.ts` | P1-2 按源码重写 |
| `src/Mod/PartDesign/App/Feature.cpp:85,125` | Feature Placement 隐藏 / Suppressed 形状 | `src/codegen.ts`、`src/feature-translate.ts` | P1-2 收敛 |
| `src/Mod/PartDesign/App/FeatureSketchBased.cpp:462` | profile 经 Support/Attachment 解析 | `src/attachment.ts`、`src/codegen.ts` | 部分规则；P1-2 补全 |
| `src/Mod/Part/App/Attacher.cpp:81,1135` | MapMode + AttachmentOffset 合成 | `src/attachment.ts` | 平面支撑子集已对齐；子形状走存储 Placement |
| `src/Mod/Part/App/PropertyTopoShape.cpp:365,435` | Shape 成员保存/恢复 | `src/unpack.ts`、`scripts/fcstd-truth-worker.py` | 已输出 `sourceShapeMember` |
| `src/App/Link.cpp:1380` | Link 变换/缩放 | `src/codegen.ts`、`src/feature-translate.ts` | P1-2 接源码 |
| `src/Mod/PartDesign/App/FeatureTransformed.cpp:126` | Pattern/Mirrored Originals 排序/过滤 | `src/feature-translate.ts`、`src/codegen.ts` | 待按源码统一 |
| `src/Mod/PartDesign/App/FeatureDressUp.cpp:67` | DressUp AddSubShape | `src/codegen.ts`、`src/rebuild` | 待按源码统一 |
| `src/Mod/PartDesign/App/Body.cpp:381` | Body Tip/Group 组合 | `src/codegen.ts`、`src/doc-roots.ts` | P1-2 收敛 |

## 重新生成 / 校验

有 FreeCAD 源码时（开发机/CI）：

```bash
node scripts/extract-freecad-semantics.mjs --freecad-src ../freecad
node scripts/extract-freecad-semantics.mjs --freecad-src ../freecad --check
```

`src/freecad-semantics.test.ts` 在没有 FreeCAD 源码的环境也会校验已提交的 JSON、TS 常量与锚点一致性（发布边界要求）。