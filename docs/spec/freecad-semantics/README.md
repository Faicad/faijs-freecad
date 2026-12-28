# FreeCAD source semantics (Source-first baseline)

本目录是 FCStd → faijs 转换器的**语义规范来源**，不是语料统计的副产物。

- 固定基线：`FreeCAD/FreeCAD` commit `4fd3bf320d9566a27e60069fc8387448aaa3a094`（= truth oracle 所用 FreeCAD 1.1.4.20260928）。2026-12-28（N2）从 `b4b2966d4e…`（weekly-2026.07.01）重钉到此 commit：`o.Shape` 对非 `Part::Feature` 对象的回退（`PropertyContainerPyImp.cpp:652`）在 b4b2966 中尚不存在，而 oracle 已依赖它。
- `source-baseline.json`：24 条语义锚点（原 14 条 + N2 新增 10 条容器根/Group/Compound/Link 规则），每条带 `file:line` 的 `sourceRef` 与源码文件 sha256。
- `property-matrix.json`：`App` / `PartDesign` / `Part` / `Sketcher` 的 `ADD_PROPERTY`、`ADD_PROPERTY_TYPE` 与 `PropertyEnumeration.setEnums` 覆盖矩阵（PartDesign 229 条属性、64 条枚举）。
- 代码侧常量：`src/freecad-semantics.ts`（`FREECAD_SEMANTIC_RULES` / `RESOLVER_SOURCE_REFS`）与 `src/doc-semantics.ts`（`DocSemanticsResolver` / `DOC_SEMANTICS_SOURCE_REFS`），发布运行期只读这些纯 TS 常量，不读 FreeCAD。

## 规则

1. **源码先于语料**：新增或改写文档语义规则（root 判定、Placement、Attachment、Body/Tip、Link、Pattern、DressUp 等）必须先有 `sourceRef`，再用语料/golden 做 conformance。
2. **golden 只做验证**：FreeCAD oracle 输出的 RootManifest / BREP 是开发与 CI 的对照数据，不进入发布运行时，也不作为规则唯一依据。
3. **数据覆盖盲区**：语料没覆盖到的分支按源码实现；临时兼容规则必须显式标 `empirical`，不能冒充源码规则。
4. **不写本机路径/凭据**：本目录只含仓库相对路径与固定 commit。

## 锚点与现行实现对照

| sourceRef | 语义 | 现行实现 | 状态 |
| --- | --- | --- | --- |
| `src/App/GeoFeature.cpp:341` | 全局 Placement = group 全局 × 本地 Placement | `src/placement.ts` `composePlacement` | 已对齐；嵌套 group 由 codegen/P1-2 收敛 |
| `src/App/GeoFeatureGroupExtension.cpp:111,123` | 嵌套 group 递归相乘 | `src/placement.ts` / `src/doc-roots.ts` | P1-2 按源码重写 |
| `src/Mod/PartDesign/App/Feature.cpp:83,144` | Feature Placement 隐藏 / Suppressed 形状 | `src/codegen.ts`、`src/feature-translate.ts` | P1-2 收敛 |
| `src/Mod/PartDesign/App/FeatureSketchBased.cpp:461` | profile 经 Support/Attachment 解析 | `src/attachment.ts`、`src/codegen.ts` | 部分规则；P1-2 补全 |
| `src/Mod/Part/App/Attacher.cpp:81,1129` | MapMode + AttachmentOffset 合成 | `src/attachment.ts` | 平面支撑子集已对齐；子形状走存储 Placement |
| `src/Mod/Part/App/PropertyTopoShape.cpp:364,434` | Shape 成员保存/恢复 | `src/unpack.ts`、`scripts/fcstd-truth-worker.py` | 已输出 `sourceShapeMember` |
| `src/App/Link.cpp:1397` | Link 变换/缩放 | `src/codegen.ts`、`src/feature-translate.ts` | P1-2 接源码 |
| `src/Mod/PartDesign/App/FeatureTransformed.cpp:116` | Pattern/Mirrored Originals 排序/过滤 | `src/feature-translate.ts`、`src/codegen.ts` | 待按源码统一 |
| `src/Mod/PartDesign/App/FeatureDressUp.cpp:65` | DressUp AddSubShape | `src/codegen.ts`、`src/rebuild` | 待按源码统一 |
| `src/Mod/PartDesign/App/Body.cpp:378` | Body Tip/Group 组合 | `src/codegen.ts`、`src/doc-roots.ts` | P1-2 收敛 |
| `src/App/PropertyContainerPyImp.cpp:652` | `o.Shape` 无属性时回退 `Part.getShape(o)`；空形状则属性缺失 | `src/doc-semantics.ts` `resolveShape` | N2 已落 |
| `src/Mod/Part/App/AppPartPy.cpp:2652` | `Part.getShape` → `Feature::getTopoShape`（默认不带 ResolveLink） | `src/doc-semantics.ts` | N2 已落 |
| `src/App/GroupExtension.cpp:449` | Group 的 subObjects = Group 列表全部成员 `<name>.` | `src/doc-semantics.ts` `isPlainGroupType` 分支 | N2 已落 |
| `src/App/GeoFeatureGroupExtension.h:99` | `isNonGeoGroup`：DocumentObjectGroup 非几何 group，Part/Body 为几何 group | `src/doc-semantics.ts` `PURE_CONTAINER_TYPES` / `isPlainGroupType` | N2 已落 |
| `src/Mod/Part/App/PartFeature.cpp:1265` | 普通 group 运行时 Shape = 可见成员 makeElementCompound | `src/doc-semantics.ts`（group-compound） | N2 已落；N3 发射复合根 |
| `src/Mod/Part/App/PartFeature.cpp:1241` | group 成员 `Visibility=false` 时跳过，不计入 compound | `src/doc-semantics.ts`（visibleMemberNames） | N2 已落 |
| `src/App/DocumentObject.cpp:489` | `getInList()` = 引用本对象的消费者集合 | `src/doc-semantics.ts` / `src/doc-roots.ts` 消费图 | N2 已落 |
| `src/App/Link.cpp:1084` | Link `ElementCount`（链接普通 group 时不生效） | `src/doc-semantics.ts`（link-target） | N2 已落；N3 发射重复度 |
| `src/App/Link.cpp:1145` | Link 子元素可见性（VisibilityList 优先，否则透传目标） | `src/doc-semantics.ts` | N2 已落 |
| `src/Mod/Part/App/FeatureCompound.cpp:55` | Part::Compound = Links 去重后 makeElementCompound | `src/doc-semantics.ts`（compound-links） | N2 已落 |

### N2 conformance（`scripts/doc-semantics-conformance.ts`，纯静态，无 FreeCAD）

以 `out/p0-3/truth/truth.jsonl`（493 行，ok=491）为对照，对比 `resolveDocSemantics(...).roots`
与 truth RootManifest roots 名字集合（`--corpus fixtures --truth out/p0-3/truth/truth.jsonl`）：

- **476 相等 / 0 不等**；15 行为 truth 运行期后处理、不属静态形状语义：
  - `fallback:sketch2d` 4 件（无实体根时 truth 退到 Sketch 线框根）；
  - `truth-drop-cumulative-partdesign` 11 件（无容器的遗留 PartDesign 累计链，truth 用
    `drop_cumulative_part_design` 按体积+bbox 去重，需运行期几何）。
- `proxy-derived`（Draft `Part::FeaturePython` 未保存 Shape、由 Proxy 从输入链接派生）
  为显式 `empirical` 规则，不冒充源码锚点。

## 重新生成 / 校验

有 FreeCAD 源码时（开发机/CI）：

```bash
node scripts/extract-freecad-semantics.mjs --freecad-src ../freecad
node scripts/extract-freecad-semantics.mjs --freecad-src ../freecad --check
```

`src/freecad-semantics.test.ts` 在没有 FreeCAD 源码的环境也会校验已提交的 JSON、TS 常量与锚点一致性（发布边界要求）。