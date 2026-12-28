/**
 * FreeCAD 源码语义规范的编译期元数据（P1-0 Source-first）。
 *
 * 规范正文与覆盖矩阵由 `scripts/extract-freecad-semantics.mjs` 从固定 commit 的
 * FreeCAD 源码抽取，落在 `docs/spec/freecad-semantics/{source-baseline,property-matrix}.json`。
 * 转换期规则必须在源码里有 sourceRef；golden/语料数据只用于 conformance，
 * 不得成为新规则的唯一依据。发布运行时只读本模块常量，不读 FreeCAD 文件。
 *
 * 固定基线 = truth oracle 所用 FreeCAD 1.1.4.20260928（commit 4fd3bf320）。
 */
export const FREECAD_SEMANTICS_BASELINE = {
  repository: "FreeCAD/FreeCAD",
  commit: "4fd3bf320d9566a27e60069fc8387448aaa3a094",
  describe: "4fd3bf320d",
} as const;

export type FreecadSemanticRuleId =
  | "doc.global-placement"
  | "doc.group-placement"
  | "doc.group-global-entry"
  | "pd.feature-hidden-placement"
  | "pd.feature-suppressed-shape"
  | "pd.profile-shape"
  | "part.attach-calculate"
  | "part.attach-map-modes"
  | "toposhape.property-save"
  | "toposhape.property-restore"
  | "app.link-transform"
  | "pd.transformed-originals"
  | "pd.dressup-addsubshape"
  | "pd.body-execute"
  | "doc.shape-attr-fallback"
  | "doc.getshape-entry"
  | "doc.group-subobjects"
  | "doc.nongeo-group"
  | "doc.group-runtime-shape"
  | "doc.group-visible-member"
  | "doc.inlist-consumers"
  | "doc.link-element-count"
  | "doc.link-visibility"
  | "doc.compound-execute";

export interface FreecadSemanticRuleRef {
  readonly file: string;
  readonly line: number;
  readonly symbol: string;
  /** file:line（相对 FreeCAD 源码根；禁止写本机绝对路径） */
  readonly sourceRef: string;
  readonly rule: string;
}

export const FREECAD_SEMANTIC_RULES: Readonly<Record<FreecadSemanticRuleId, FreecadSemanticRuleRef>> = {
  "doc.global-placement": {
    file: "src/App/GeoFeature.cpp",
    line: 341,
    symbol: "GeoFeature::getGlobalPlacement",
    sourceRef: "src/App/GeoFeature.cpp:341",
    rule: "对象显示态全局 Placement = 所属 group 的 globalGroupPlacement() * 对象本地 Placement",
  },
  "doc.group-placement": {
    file: "src/App/GeoFeatureGroupExtension.cpp",
    line: 123,
    symbol: "GeoFeatureGroupExtension::recursiveGroupPlacement",
    sourceRef: "src/App/GeoFeatureGroupExtension.cpp:123",
    rule: "嵌套 group 的全局 Placement 沿父链递归相乘（父 group 全局 * 当前 group 本地）",
  },
  "doc.group-global-entry": {
    file: "src/App/GeoFeatureGroupExtension.cpp",
    line: 111,
    symbol: "GeoFeatureGroupExtension::globalGroupPlacement",
    sourceRef: "src/App/GeoFeatureGroupExtension.cpp:111",
    rule: "group 自身全局 Placement 的唯一入口，recompute 期间可能抛异常",
  },
  "pd.feature-hidden-placement": {
    file: "src/Mod/PartDesign/App/Feature.cpp",
    line: 83,
    symbol: "Feature::Feature",
    sourceRef: "src/Mod/PartDesign/App/Feature.cpp:83",
    rule: "PartDesign Feature 的 Placement 属性隐藏；几何 placement 由支持链/Body 决定",
  },
  "pd.feature-suppressed-shape": {
    file: "src/Mod/PartDesign/App/Feature.cpp",
    line: 144,
    symbol: "Feature::updateSuppressedShape",
    sourceRef: "src/Mod/PartDesign/App/Feature.cpp:144",
    rule: "Suppressed feature 的 Shape 被替换为无 placement 的空形状",
  },
  "pd.profile-shape": {
    file: "src/Mod/PartDesign/App/FeatureSketchBased.cpp",
    line: 461,
    symbol: "ProfileBased::getProfileShape",
    sourceRef: "src/Mod/PartDesign/App/FeatureSketchBased.cpp:461",
    rule: "SketchBased feature 的 profile 由 Support/Attachment/Placement 链解析到全局坐标系",
  },
  "part.attach-calculate": {
    file: "src/Mod/Part/App/Attacher.cpp",
    line: 1129,
    symbol: "AttachEngine::calculateAttachedPlacement",
    sourceRef: "src/Mod/Part/App/Attacher.cpp:1129",
    rule: "Attachment 解析入口：Support subshape 取全局 Placement 后按 MapMode/AttachmentOffset 计算",
  },
  "part.attach-map-modes": {
    file: "src/Mod/Part/App/Attacher.cpp",
    line: 81,
    symbol: "AttachEngine::eMapModeStrings",
    sourceRef: "src/Mod/Part/App/Attacher.cpp:81",
    rule: "MapMode 枚举名/下标顺序的权威来源",
  },
  "toposhape.property-save": {
    file: "src/Mod/Part/App/PropertyTopoShape.cpp",
    line: 364,
    symbol: "PropertyPartShape::Save",
    sourceRef: "src/Mod/Part/App/PropertyTopoShape.cpp:364",
    rule: "FCStd Document.xml 中 Shape 属性写出形式（含 Part file= 成员引用）",
  },
  "toposhape.property-restore": {
    file: "src/Mod/Part/App/PropertyTopoShape.cpp",
    line: 434,
    symbol: "PropertyPartShape::Restore",
    sourceRef: "src/Mod/Part/App/PropertyTopoShape.cpp:434",
    rule: "FCStd 打开时 Shape 属性恢复：优先读 .brp 资产与元素 Map/Table",
  },
  "app.link-transform": {
    file: "src/App/Link.cpp",
    line: 1397,
    symbol: "LinkBaseExtension::getTransform",
    sourceRef: "src/App/Link.cpp:1397",
    rule: "App::Link 的显示几何变换（linkTransform / 缩放）权威计算",
  },
  "pd.transformed-originals": {
    file: "src/Mod/PartDesign/App/FeatureTransformed.cpp",
    line: 116,
    symbol: "Transformed::getOriginals",
    sourceRef: "src/Mod/PartDesign/App/FeatureTransformed.cpp:116",
    rule: "Pattern/Mirrored 的 Originals 按 Body Group 历史排序并过滤 suppressed",
  },
  "pd.dressup-addsubshape": {
    file: "src/Mod/PartDesign/App/FeatureDressUp.cpp",
    line: 65,
    symbol: "DressUp::AddSubShape",
    sourceRef: "src/Mod/PartDesign/App/FeatureDressUp.cpp:65",
    rule: "Fillet/Chamfer/Draft 等 DressUp 以 AddSubShape 作为几何缓存/输出",
  },
  "pd.body-execute": {
    file: "src/Mod/PartDesign/App/Body.cpp",
    line: 378,
    symbol: "Body::execute",
    sourceRef: "src/Mod/PartDesign/App/Body.cpp:378",
    rule: "PartDesign::Body 的 Tip/Group 组合语义入口",
  },
  "doc.shape-attr-fallback": {
    file: "src/App/PropertyContainerPyImp.cpp",
    line: 652,
    symbol: "PropertyContainerPy::getCustomAttributes",
    sourceRef: "src/App/PropertyContainerPyImp.cpp:652",
    rule: "Python 访问任意 DocumentObject.Shape 时，若无 Shape 属性则回退到 Part.getShape(obj)；返回空形状时属性缺失",
  },
  "doc.getshape-entry": {
    file: "src/Mod/Part/App/AppPartPy.cpp",
    line: 2652,
    symbol: "Part::getShape",
    sourceRef: "src/Mod/Part/App/AppPartPy.cpp:2652",
    rule: "Part.getShape(obj) 调 Feature::getTopoShape(obj, Transform)；默认不带 ResolveLink，非 Part::Feature 对象的显示几何由此派生",
  },
  "doc.group-subobjects": {
    file: "src/App/GroupExtension.cpp",
    line: 449,
    symbol: "GroupExtension::extensionGetSubObjects",
    sourceRef: "src/App/GroupExtension.cpp:449",
    rule: "GroupExtension（App::DocumentObjectGroup / App::Part 等）的 subObjects = Group 列表中所有已挂接成员的 \"<name>.\"",
  },
  "doc.nongeo-group": {
    file: "src/App/GeoFeatureGroupExtension.h",
    line: 99,
    symbol: "GeoFeatureGroupExtension::isNonGeoGroup",
    sourceRef: "src/App/GeoFeatureGroupExtension.h:99",
    rule: "isNonGeoGroup = 带 GroupExtension 但不带 GeoFeatureGroupExtension：App::DocumentObjectGroup 属非几何 group，App::Part / PartDesign::Body 属几何 group",
  },
  "doc.group-runtime-shape": {
    file: "src/Mod/Part/App/PartFeature.cpp",
    line: 1265,
    symbol: "_getTopoShape",
    sourceRef: "src/Mod/Part/App/PartFeature.cpp:1265",
    rule: "无自有 Shape 的普通对象（App::DocumentObjectGroup 等）的运行时 Shape = 可见 subObjects 形状的 compound（makeElementCompound），成员形状经全局 Placement 变换",
  },
  "doc.group-visible-member": {
    file: "src/Mod/Part/App/PartFeature.cpp",
    line: 1241,
    symbol: "_getTopoShape",
    sourceRef: "src/Mod/Part/App/PartFeature.cpp:1241",
    rule: "普通 group 的成员可见性：visible<0（未识别子元素）且成员 Visibility=false 时跳过，不计入 group 的 compound Shape",
  },
  "doc.inlist-consumers": {
    file: "src/App/DocumentObject.cpp",
    line: 489,
    symbol: "DocumentObject::getInList",
    sourceRef: "src/App/DocumentObject.cpp:489",
    rule: "getInList() 返回所有引用该对象的消费者（Link/LinkList 属性）；根判定中若消费者自身有 Shape 且不是纯容器/datum/sketch，则本对象被消费",
  },
  "doc.link-element-count": {
    file: "src/App/Link.cpp",
    line: 1084,
    symbol: "LinkBaseExtension::_getElementCountValue",
    sourceRef: "src/App/Link.cpp:1084",
    rule: "App::Link 的 ElementCount（链接数组重复度）；链接普通 group 时 linkedPlainGroup() 使 ElementCount 属性不生效",
  },
  "doc.link-visibility": {
    file: "src/App/Link.cpp",
    line: 1145,
    symbol: "LinkBaseExtension::extensionIsElementVisible",
    sourceRef: "src/App/Link.cpp:1145",
    rule: "App::Link 子元素可见性：有 VisibilityList 时按元素索引取值，否则透传给链接目标对象的 isElementVisible",
  },
  "doc.compound-execute": {
    file: "src/Mod/Part/App/FeatureCompound.cpp",
    line: 55,
    symbol: "Compound::execute",
    sourceRef: "src/Mod/Part/App/FeatureCompound.cpp:55",
    rule: "Part::Compound 的 Shape = Links 去重后各链接对象（ResolveLink|Transform 取全局形状）的 makeElementCompound；空链接集合得到空 compound",
  },
};

/** 现行 resolver 模块声明的源码锚点（新增/改写规则必须同时登记）。 */
export const RESOLVER_SOURCE_REFS = {
  placement: ['doc.global-placement', 'doc.group-placement', 'doc.group-global-entry'],
  attachment: ['part.attach-calculate', 'part.attach-map-modes'],
  topology: ['toposhape.property-save', 'toposhape.property-restore'],
  partDesign: [
    'pd.feature-hidden-placement',
    'pd.feature-suppressed-shape',
    'pd.profile-shape',
    'pd.transformed-originals',
    'pd.dressup-addsubshape',
    'pd.body-execute',
  ],
  link: ['app.link-transform'],
  docSemantics: [
    'doc.shape-attr-fallback',
    'doc.getshape-entry',
    'doc.group-subobjects',
    'doc.nongeo-group',
    'doc.group-runtime-shape',
    'doc.group-visible-member',
    'doc.inlist-consumers',
    'doc.link-element-count',
    'doc.link-visibility',
    'doc.compound-execute',
  ],
} as const satisfies Record<string, readonly FreecadSemanticRuleId[]>;
