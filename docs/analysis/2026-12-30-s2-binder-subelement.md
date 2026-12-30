# S2：ShapeBinder / SubShapeBinder 整对象与单一显式子元素翻译（2026-12-30）

对应方案：`docs/plans/2026-12-29-static-subelement-edge-lineage-plan.md` §4 S2。
承接 S1b（参数化 L1/L2 目标的 C2 全序列签名序号见证，commit `96fe1203`）。

## 实现了什么

1. **Binder 进入 WHITELIST**：`PartDesign::ShapeBinder`、`PartDesign::SubShapeBinder`
   进入 `TRANSLATE_WHITELIST`，新建独立翻译分支（`feature-translate.ts`）。
2. **Support 解析补齐 XLink**：
   - `linkSubEntriesOf` / `propLinkSubEntries` 同时支持
     `LinkSubList <Link obj sub>`、`XLinkSubList <XLink name sub>` 与
     `<XLink><Sub value=.../></XLink>` 多子元素形态；
   - `codegen.depsOf` 的 Link 取值补齐 `obj`/`name` 属性，并为 Binder 的 Support
     列表子节点、`Body.Pad.EdgeN` 路径首段（模型要求它是 `Body.Tip`）补依赖边，
     保证 Kahn 先翻译目标并登记 `chainVar`，不再因顺序丢目标变量。
3. **翻译语义（全部转换期静态判定）**：
   - 单目标整对象引用（无 sub，或 Body 路径的 `Tip.`）⇒ `cad.clone(targetVar)`；
     `Sketcher::SketchObject` 整对象引用因草图变量口径（face/profile）与
     `Sketch.Shape`（wire）未必一致，显式回退。
   - 单目标单一 `FaceN/EdgeN/VertexN` ⇒ 以 `StaticSubelementVerdict`
     （`direct-import` 或 S1b `parametric-ordinal-witness`）证明序号后发射
     `cad.faceN/edgeN/vertexN(targetVar, N)`；无见证/见证失败直接回退。
   - `Body.Owner.Sub` 路径仅当 `Owner === Body.Tip` 时映射到 `Body` 链头变量；
     非 Tip、多个点段、多目标、多子元素( `/` 或 Support 多条) 一律回退。
   - `PartDesign::SubShapeBinder`：`BindMode` 仅接受 0（未写按 0），`Fuse=true`
     回退；`MakeFace=true` 下整对象 Support 与 Edge 选择回退（成面/保持 wire
     需要运行期几何判据，静态不可判定）；Face/Vertex 选择可经 resolver 发射。
   - 一切回退走 `frozenShapeFallback` 保留冻结 Shape 资产 L3′，reason 写明：
     `binder-empty-support`、`binder-multi-support-unsupported:N`、
     `binder-multi-subselection-unsupported:...`、`binder-sketch-whole-unsupported:...`、
     `binder-target-untranslated:...`、`binder-subpath-not-body-tip:...`、
     `binder-sub-unparsed:...`、`binder-subshape-unproven:<resolver reason>`、
     `subshapebinder-makeface-edge-unsupported`、`subshapebinder-makeface-whole-unsupported`、
     `subshapebinder-bindmode-unsupported:N`、`subshapebinder-fuse-unsupported`。
4. **见证接线**：`convert.ts` 把 ShapeBinder/SubShapeBinder 的单一显式子元素目标
   加入 `subshapeTargetNames`，与 Fillet/Chamfer/Filling 共用 S1a/S1b 见证与重生成
   回路；`codegen` 的 Body 链 `referenceMember` 补齐 `PartDesign::SubShapeBinder`，
   避免 Binder 被误折叠进 Body 布尔链。
5. **单测**：新增 `src/s2-binder-subelement.test.ts`（11 例）覆盖 XLink/LinkSub 解析、
   整对象 clone、Sketch 整对象回退、单一子元素 direct-import 证据发射、
   无见证回退、空/多目标/多子元素 reason、Body Tip 路径与非 Tip 回退、
   SubShapeBinder MakeFace/BindMode/Fuse 门与 Face 选择发射。

## 真实样本验证

- `fixtures/qq/曲面拆分实例.FCStd`：3 个可见 `PartDesign::ShapeBinder`
  （`Clone.Face6/Face4/Face2`）经 resolver 获得 `shapebinder-subshape-direct-import-ordinal`；
  `ShapeBinder001/003` 为 native 非 gate 目标；根成员 `ShapeBinder` 的 face 是
  bspline 曲面，等价门按既有口径 `cross-kernel-sensitive:surface:bspline` 拒绝并
  冻结为 L3′，import 数 7 不变（无回归）。
- `fixtures/qq/瓶子切割2.FCStd`：`BaseFeature.Face4/Face3/Face2` 单面 Binder 同理
  native 翻译；根 Binder 因 bspline 面被门冻结，import 数 7 不变。
- `fixtures/qq/日月同辉吊坠.FCStd`：4 面多选 ShapeBinder 走
  `binder-multi-support-unsupported:4` 回退 L3′，import 数 12 与基线一致。
  （尝试过同目标多面 compound 展开：会把未发射的 `Part::Cut` 两次带入模块，
  import 12→14 且 Binder 非 gate 目标，故不采用，保留显式回退。）
- `fixtures/library/032.FCStd`、`library2/019,029,031`、`library/055.FCStd` 转换均
  ok，import 数与 S2 前一致（这些库里 Binder 为隐藏/辅助引用，未进入产物）。
- 注意：当前 503 件语料里**没有**因 S2 而减少 import 的样本——可见根 Binder 仅
  `日月`（多面）与 bspline 面（门保守拒绝）；其余 Binder 是隐藏辅助引用或
  multi-support。S2 的真实价值是把这些 Binder 的翻译 verdict 从旧 shape-asset
  变为可证的原生 clone / 子形状表达式，并为后续下游特征引用 Binder 铺路；
  若未来语料出现平面/整对象根 Binder，门通过后才会直接反映为 import 下降。

## 后续

- S2 曲线感知 edge identity 第一步的 Binder 子元素接线已覆盖单一 `EdgeN/FaceN/VertexN`；
  曲线拓扑等价的 edge-remap 仍主要服务 dressup，后续如需 Binder 边链需扩展 resolver。
- 下一步候选：`Surface::Filling` P1-5 剩余 blocker、P1-8 Compound/Pocket/Hole 收口、
  S3 统一 dressup 裁决器。