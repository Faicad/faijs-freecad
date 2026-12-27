/**
 * FreeCAD 源码语义规范的编译期元数据（P1-0 Source-first）。
 *
 * 规范正文与覆盖矩阵由 `scripts/extract-freecad-semantics.mjs` 从固定 commit 的
 * FreeCAD 源码抽取，落在 `docs/spec/freecad-semantics/{source-baseline,property-matrix}.json`。
 * 转换期规则必须在源码里有 sourceRef；golden/语料数据只用于 conformance，
 * 不得成为新规则的唯一依据。发布运行时只读本模块常量，不读 FreeCAD 文件。
 */
export const FREECAD_SEMANTICS_BASELINE = {
  repository: 'FreeCAD/FreeCAD',
  commit: 'b4b2966d4e253cecccc043e09d382908648ae472',
  describe: 'weekly-2026.07.01-24-gb4b2966d4e',
} as const;

export type FreecadSemanticRuleId =
  | 'doc.global-placement'
  | 'doc.group-placement'
  | 'doc.group-global-entry'
  | 'pd.feature-hidden-placement'
  | 'pd.feature-suppressed-shape'
  | 'pd.profile-shape'
  | 'part.attach-calculate'
  | 'part.attach-map-modes'
  | 'toposhape.property-save'
  | 'toposhape.property-restore'
  | 'app.link-transform'
  | 'pd.transformed-originals'
  | 'pd.dressup-addsubshape'
  | 'pd.body-execute';

export interface FreecadSemanticRuleRef {
  readonly file: string;
  readonly line: number;
  readonly symbol: string;
  /** `file:line`（相对 FreeCAD 源码根；禁止写本机绝对路径） */
  readonly sourceRef: string;
  readonly rule: string;
}

export const FREECAD_SEMANTIC_RULES: Readonly<Record<FreecadSemanticRuleId, FreecadSemanticRuleRef>> = {
  'doc.global-placement': {
    file: 'src/App/GeoFeature.cpp',
    line: 343,
    symbol: 'GeoFeature::getGlobalPlacement',
    sourceRef: 'src/App/GeoFeature.cpp:343',
    rule: '对象显示态全局 Placement = 所属 group 的 globalGroupPlacement() * 对象本地 Placement',
  },
  'doc.group-placement': {
    file: 'src/App/GeoFeatureGroupExtension.cpp',
    line: 125,
    symbol: 'GeoFeatureGroupExtension::recursiveGroupPlacement',
    sourceRef: 'src/App/GeoFeatureGroupExtension.cpp:125',
    rule: '嵌套 group 的全局 Placement 沿父链递归相乘（父 group 全局 * 当前 group 本地）',
  },
  'doc.group-global-entry': {
    file: 'src/App/GeoFeatureGroupExtension.cpp',
    line: 113,
    symbol: 'GeoFeatureGroupExtension::globalGroupPlacement',
    sourceRef: 'src/App/GeoFeatureGroupExtension.cpp:113',
    rule: 'group 自身全局 Placement 的唯一入口，recompute 期间可能抛异常',
  },
  'pd.feature-hidden-placement': {
    file: 'src/Mod/PartDesign/App/Feature.cpp',
    line: 85,
    symbol: 'Feature::Feature',
    sourceRef: 'src/Mod/PartDesign/App/Feature.cpp:85',
    rule: 'PartDesign Feature 的 Placement 属性隐藏；几何 placement 由支持链/Body 决定',
  },
  'pd.feature-suppressed-shape': {
    file: 'src/Mod/PartDesign/App/Feature.cpp',
    line: 125,
    symbol: 'Feature::updateSuppressedShape',
    sourceRef: 'src/Mod/PartDesign/App/Feature.cpp:125',
    rule: 'Suppressed feature 的 Shape 被替换为无 placement 的空形状',
  },
  'pd.profile-shape': {
    file: 'src/Mod/PartDesign/App/FeatureSketchBased.cpp',
    line: 462,
    symbol: 'ProfileBased::getProfileShape',
    sourceRef: 'src/Mod/PartDesign/App/FeatureSketchBased.cpp:462',
    rule: 'SketchBased feature 的 profile 由 Support/Attachment/Placement 链解析到全局坐标系',
  },
  'part.attach-calculate': {
    file: 'src/Mod/Part/App/Attacher.cpp',
    line: 1135,
    symbol: 'AttachEngine::calculateAttachedPlacement',
    sourceRef: 'src/Mod/Part/App/Attacher.cpp:1135',
    rule: 'Attachment 解析入口：Support subshape 取全局 Placement 后按 MapMode/AttachmentOffset 计算',
  },
  'part.attach-map-modes': {
    file: 'src/Mod/Part/App/Attacher.cpp',
    line: 81,
    symbol: 'AttachEngine::eMapModeStrings',
    sourceRef: 'src/Mod/Part/App/Attacher.cpp:81',
    rule: 'MapMode 枚举名/下标顺序的权威来源',
  },
  'toposhape.property-save': {
    file: 'src/Mod/Part/App/PropertyTopoShape.cpp',
    line: 365,
    symbol: 'PropertyPartShape::Save',
    sourceRef: 'src/Mod/Part/App/PropertyTopoShape.cpp:365',
    rule: 'FCStd Document.xml 中 Shape 属性写出形式（含 Part file= 成员引用）',
  },
  'toposhape.property-restore': {
    file: 'src/Mod/Part/App/PropertyTopoShape.cpp',
    line: 435,
    symbol: 'PropertyPartShape::Restore',
    sourceRef: 'src/Mod/Part/App/PropertyTopoShape.cpp:435',
    rule: 'FCStd 打开时 Shape 属性恢复：优先读 .brp 资产与元素 Map/Table',
  },
  'app.link-transform': {
    file: 'src/App/Link.cpp',
    line: 1380,
    symbol: 'LinkBaseExtension::getTransform',
    sourceRef: 'src/App/Link.cpp:1380',
    rule: 'App::Link 的显示几何变换（linkTransform / 缩放）权威计算',
  },
  'pd.transformed-originals': {
    file: 'src/Mod/PartDesign/App/FeatureTransformed.cpp',
    line: 126,
    symbol: 'Transformed::getSortedOriginals',
    sourceRef: 'src/Mod/PartDesign/App/FeatureTransformed.cpp:126',
    rule: 'Pattern/Mirrored 的 Originals 按 Body Group 历史排序并过滤 suppressed',
  },
  'pd.dressup-addsubshape': {
    file: 'src/Mod/PartDesign/App/FeatureDressUp.cpp',
    line: 67,
    symbol: 'DressUp::AddSubShape',
    sourceRef: 'src/Mod/PartDesign/App/FeatureDressUp.cpp:67',
    rule: 'Fillet/Chamfer/Draft 等 DressUp 以 AddSubShape 作为几何缓存/输出',
  },
  'pd.body-execute': {
    file: 'src/Mod/PartDesign/App/Body.cpp',
    line: 381,
    symbol: 'Body::execute',
    sourceRef: 'src/Mod/PartDesign/App/Body.cpp:381',
    rule: 'PartDesign::Body 的 Tip/Group 组合语义入口',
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
} as const satisfies Record<string, readonly FreecadSemanticRuleId[]>;