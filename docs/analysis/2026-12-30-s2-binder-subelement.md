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

## P1-6 续作（2026-12-30）：多 Support / 多子元素静态展开

按「转换期静态判定 + 不新增 `import_brep`」口径，把 ShapeBinder / SubShapeBinder
的 multi-support / multi-subselection 从整对象回退改为可证明的成员 compound：

1. **多成员展开规则**（`feature-translate.ts` Binder 分支）：
   - Support 条目拆成 `Link` / `LinkSub` / `XLinkSub` 叶子（含 `/` 分隔多子元素）；
   - 整对象成员发 `cad.clone(targetVar)`；`FaceN/EdgeN/VertexN` 成员必须经
     `resolveSubelement` 证明（direct-import 同核序号或 S1b 参数化全序列签名见证），
     每项先建中间变量 `<out>__mN`，最后 `cad.compound({ members })` 发射；
   - 仍显式回退的形态：空 Support、Sketch 整对象、非 Body.Tip 子路径、
     SubShapeBinder BindMode≠0/Fuse=true、SubShapeBinder MakeFace=true 整对象、
     未证明序号、以及会拉高 import 的依赖目标（见第 3 条）。
2. **MakeFace=true 边选择静态证明**（`convert.ts` `binderEdgeOnlyNames`）：
   转换期读 SubShapeBinder 自己保存态 Shape `.brp`，只有 **零 solid/shell/face 且至少
   一条边** 的纯边复合体，才证明 MakeFace 未把所选边面化，允许按边发射；否则仍回退
   `subshapebinder-makeface-edge-unsupported`。覆盖了 `qq/41 Binder001`、`qq/三角剑
   吊坠 Binder/Binder002`、`qq/启明星` 3 个 Binder、`qq/壹式吊坠` 2 个 Binder、
   `qq/镂空方体吊坠 Binder001/002`、`qq/混合吊坠 Binder002`、`qq/曲面异形吊坠
   Binder001`、`qq/TWS Binder`、`qq/折刀ID外观设计 Binder`、`qq/瓶子造型切割
   Binder` 等。
3. **不新增 import_brep 的静态保护**：
   - 拒绝展开目标属于 `Part::Cut/Common/Fuse/MultiFuse/MultiCommon/Extrusion/
     Compound` 等中间布尔/拉伸依赖（`qq/日月同辉吊坠` 的 4 面 ShapeBinder 会把
     `Cut`+`Extrude` 各带入一次，总 import 12→14，故保留 L3′ reason
     `binder-target-boolean-dependency-unsupported:Cut`）；
   - 拒绝某个 Body 的非 Tip 中间特征目标（`binder-target-body-intermediate`）；
   - `convert.ts` 对含 Binder 的文档额外做「P1-6 展开候选 vs 关闭 P1-6 旧口径」
     两次纯静态生成，计数 `cad.import_brep`，候选更多则整体回退旧口径重生成，
     从机制上保证产物 import 数不升。
4. **验证**：
   - 16 个含 multi-Binder 语料逐文件相对 HEAD 基线比较 import 数：全部持平，
     `qq/TWS` 17→16（唯一下降）；`qq/日月同辉吊坠` 保持 12；
   - roundtrip gate：`41`、`三角剑吊坠`、`启明星`、`壹式吊坠`、`混合吊坠`、
     `曲面异形吊坠`、`镂空方体吊坠`、`折刀ID外观设计`、`瓶子造型切割`、`山峰吊坠`
     全部 PASS；`qq/TWS` 仍为基线既有 `faijs-to-fcstd-gap` skip（compound-member），
     与本次无关；
   - 单测 `src/s2-binder-subelement.test.ts` 扩到 12 例（多 Support / 多子元素
     compound、MakeFace 纯边证明与未证明回退）。

## P1-6 续作二（2026-12-30）：MakeFace=true 整对象 Support 同核证明

`SubShapeBinder MakeFace=true` 的整对象 Support 不再无条件回退，由转换期静态同核
证明决定是否允许发射 clone / compound：

- `convert.ts` 新增 `binderWholeCloneProofNames`：仅对「Support 全为空子元素、目标
  非 Sketch、目标有冻结 `.brp`」的 Binder，以 `kernel.makeCompound(targetHandles)`
  与 Binder 自身 `.brp` 比较边/面/顶点签名多重集及体积（若有），完全一致才登记证明；
- 证明集合贯穿 `convert.ts -> generateModel -> translateObject`，单/多整对象 MakeFace
  分支仅在命中证明时放行（reason `subshapebinder-whole-object-clone` /
  `subshapebinder-multi-compound:N`）；`binderStaticDisabled=true` 时忽略证明，保持旧回落；
- 探针结果：`qq/日月同辉吊坠 Binder`、`qq/曲面异形吊坠 Binder`、`qq/百花缭乱
  Binder/Binder003`、`qq/瓶子造型切割 Binder001` 通过证明；`qq/扫描示例 Binder`
  （vertex 18≠22）、`qq/混合吊坠 Binder001`（签名 diff）、`qq/百花缭乱 Binder001`
  （签名 diff）、`Binder002`（Group001 无 `.brp`）不通过，继续 L3′回落；
- 验证：`npm run build` 通过；`s2-binder-subelement.test.ts` 13 例通过；roundtrip gate
  对 `日月同辉吊坠`、`曲面异形吊坠`、`混合吊坠`、`瓶子造型切割`、`扫描示例` 全部 PASS。
  当前产品级 `cad.import_brep` 计数与改动前持平（部分证明通过的 Binder 仍被同核
  gate 冻结或 DCE 隐藏），本次仅解除翻译器无条件回退，不触碰 import 基线。

## P1-6 续作三（2026-12-30）：Binder 产品级降调用（gate 见证 + 不可达模块剪枝）

继续按「转换期静态判定 + 不新增 `import_brep`」清理 5 个仍残留 Binder 相关
`import_brep` 的产品，落地两处通用修复：

1. **structural-witness 面配对兼容原始 kernel 方法名**（`equivalence-gate.ts`）：
   - `convert.ts` 直连的 occt-wasm L1 kernel 暴露的是 `getSurfaceCenterOfMass`，
     而 witness 配对只调 `surfaceCenterOfMass`（BrepEngineApi 适配名），抛错后
     COM 置 null，导致单面 ShapeBinder 永远 `cross-kernel-witness:faces-unpaired`；
   - `describe` 现双名兼容（同 `subshape-witness.ts` 口径），并把 `shapebinder-*`
     / `subshapebinder-*` reason 纳入 `crossKernelPolicyForReason` 的
     structural-witness 白名单——仍完全由几何见证判定，不等于放行；
   - 结果：`qq/瓶子切割2` 的 4 个 ShapeBinder 全部 native、`qq/曲面拆分实例`
     ShapeBinder/001/003 native（002/004 仍回退）、`qq/曲面异形吊坠 Binder`
     的 bspline 单面通过 witness。
2. **静态模块导入图剪掉不可达 Body 模块**（`codegen.ts`）：
   - 冻结 root 后，部分 Body 模块不再被 main/其它模块导入，却仍随
     `bodiesWithGeo` 生成 `model/<Body>.faijs`，其内部 L3′ `cad.import_brep`
     白白计入产品产物；现从 main 的 `from './X.faijs'` 起点沿各模块导入做闭包，
     仅保留可达 Body 模块（gate `witnessAliases` 所在模块保留供转换期探针用）；
   - 这是生成期纯静态可达性剪枝，被剪模块本来不在 main 执行闭包内。
3. **产品级 import 计数结果**（对比上一提交，5 个残留 Binder 样本）：
   - `qq/瓶子切割2` 7→4（`binderImports` 1→0，ShapeBinder×4 全 native）；
   - `qq/曲面拆分实例` 7→3（`binderImports` 3→2，Binder 相关 ShapeBinder/001/003 native）；
   - `qq/日月同辉吊坠` 8→6（死模块 Body/Body006 被剪，ShapeBinder 仍受
     Part::Cut 布尔目标回退）；
   - `qq/曲面异形吊坠` 3→2（死模块 Body001 的 Binder_solid 被剪，Binder native）；
   - `qq/智能红外探测仪原型` 35→32（死模块剪枝）；
   - 其余 22 个 Binder 样本本就无 Binder 名 `import_brep`，未受影响。
4. **验证**：
   - `npm run typecheck`、`npm run build` 通过；`npm run test:unit` 全量
     70 文件 / 884 例通过（新增 witness 原始 kernel 名兼容、policy 白名单、
     不可达 Body 模块剪枝 3 处回归断言）；
   - roundtrip gate 5 个样本：`日月同辉吊坠`、`曲面异形吊坠`、`智能红外探测仪原型`
     PASS，`瓶子切割2`/`曲面拆分实例` 仍为基线已有的
     `faijs-to-fcstd-gap: compound:expected-shape-ref:compound-member` skip（与本次无关）；
   - `scripts/roundtrip-pass.txt` 追加新 MATCH 样本 `../qq/智能红外探测仪原型.FCStd`。