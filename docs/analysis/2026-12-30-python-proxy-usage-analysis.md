# fcstd → faijs：当前实际使用的 Python 代理全量分析（内置 vs 插件，2026-12-30）

> 扫描对象：`out/p3-1-closure/parity/input-list.txt` 全量 503 件 FCStd 的 `Document.xml`。
> FreeCAD 源码对照：`../FreeCAD`（27.1.0-dev，commit `929a297`，2026-12-30）。
> 扫描脚本与结果：`out/status-1230-python-proxy-scan.mjs` / `out/status-1230-python-proxy-scan.json`；属性分布 `out/status-1230-proxy-props.mjs`。
> 结论口径：本表按“实际保存的 `Proxy` 属性（`module.class`）”统计；同一代理类的旧别名（`Draft._Clone` 与 `draftobjects.clone.Clone` 等）是同一实现的新旧命名，表中分别列出。

## 1. 总览

| 指标 | 数值 |
|---|---:|
| 扫描 FCStd | 503 |
| 含任意 Python 代理的产品 | 142（28.2%） |
| 其中同时含 `import_brep` 的产品 | 140 / 142 |
| Python 代理对象总数 | 1,843 |
| **FreeCAD 内置代理对象** | **1,542（83.7%），涉及 124 件产品** |
| 外部插件/非内置代理对象 | 301（16.3%），涉及 32 件产品（部分产品同时含内置与插件代理） |

要点：

- **Python 代理不是长尾小项**：涉及 142 件产品，且 140 件都还带 `import_brep`。其中 83.7% 的对象属于 FreeCAD 自带模块（`Part`、`Draft`、`BIM(Arch)`、`PartDesign`），必须按用户要求**读源码做对等翻译**，不能当成“外部插件不可控”跳过。
- 最大的内置代理不是几何生成，而是**组合/过滤与复制类**：`CompoundFilter`（498 对象/25 产品，全部 `FilterType='specific items'`）、Draft `Clone` 新旧别名合计 269 对象、Draft `Array` 合计 139 对象（实际 108 ortho + 31 polar，无 circular，Fuse=true 仅 17）。
- 真正需要新内核/新脚本能力的内置大项是：`BOPTools Split/Connect`（3 类合计 191 对象：Slice 73 全部 `Mode='Split'`、BooleanFragments 48 全部 `Mode='Standard'`、Connect 70 全部 `Refine=true`）、Draft `BSpline`（135 对象，全部 `Closed=false`/`MakeFace=true`）、Draft `ShapeString`（新旧合计 41 对象）、`Wires`/`PathArray`/`Shape2DView` 等。
- 外部插件（A2plus、Fasteners（含 PEMInserts）、FCGear、Curves、SheetMetal）共 301 对象/32 产品，不在“FreeCAD 内置对等翻译”范围；可按需单列插件适配或保留 L3′。`BasicShapes` 与 `Sprocket` 源码位于 `../FreeCAD` 核心树，属于内置（已计入上述 1,542 对象）。

---

## 2. FreeCAD 内置 Python 代理（必须对等翻译）

源码均在 `../FreeCAD/src/Mod/` 下；`__init__` 定义属性、`execute(obj)` 定义几何生成逻辑（见各行“源码行为”）。

### 2.1 Part / BOPTools / BasicShapes（692 对象）

| Proxy（module.class） | 对象 / 产品 | 源码文件 | `execute` 实质 | 对等翻译方案 |
|---|---:|---|---|---|
| `CompoundTools.CompoundFilter._CompoundFilter` | 498 / 25 | `Part/CompoundTools/CompoundFilter.py:50` | `shps = obj.Base.Shape.childShapes()`；按 `FilterType` 过滤：`bypass` / `specific items`（解析 `items` 的 `1;3;5`、`1:4:2` 范围，可 `Invert`）/ `collision-pass`（`distToShape(Stencil)`）/ `window-*`（体积/面积/长度/距离百分比阈值）；输出 `Part.makeCompound(rst)` | **本批全量实际值 `FilterType='specific items'`**，可用静态子形状过滤对等：`cad.compound(selectChildShapes(base, items))`。依赖 faijs 暴露 `childShapes` 选择/`compound` op（当前 faijs 无 `childShapes` 脚本面）；Base 已有 L1/L2 时按子体语法展开，Base 为 L3′ 时先随重组资产一并升 L2。其余 6 种 FilterType 需按源码补齐 |
| `BOPTools.SplitFeatures.FeatureSlice` | 73 / 30 | `Part/BOPTools/SplitFeatures.py:269` | `SplitAPI.slice(Base.Shape, Tools[].Shape, Mode, Tolerance)`；本批全量 `Mode=1` → `Split`（wires/shells/compsolids 也切分） | 需 faijs 对等 `split`（基体被工具面/体切分成 compound）；不要用简单 `cut` 近似。上游 op 落地后按属性直译 |
| `BOPTools.SplitFeatures.FeatureBooleanFragments` | 48 / 15 | `Part/BOPTools/SplitFeatures.py:70` | `SplitAPI.booleanFragments(shapes, Mode, Tolerance)`；单个 Compound 会展开 `childShapes()`；`Mode='Standard'/'Split'/'CompSolid'`；本批全量 `Mode=0` → `Standard` | 需 faijs 对等 `booleanFragments`（所有输入互相相交切分，保留各体片段）；与 Slice 共用切分内核原语 |
| `BOPTools.JoinFeatures.FeatureConnect` | 70 / 17 | `Part/BOPTools/JoinFeatures.py:132` | `JoinAPI.connect(shapes, Tolerance)` 后 `Refine=true` 调 `removeSplitter()`；把接触的形体连接成一体 | 需 faijs `connect`（+refine/removeSplitter 等价）；不能简单 `fuse` 代替（connect 会拼接共面/共边顶点与拓扑） |
| `JoinFeatures._PartJoinFeature`（旧版遗留） | 1 / 1 | `Part/JoinFeatures.py:59` | 旧 Part Join：`bypass` → `makeCompound(Base,Tool)`；否则 `cut(Base,Tool)` 取最大体，`Connect`=maxVol(cut1) + maxVol(cut2) + common 的 multiFuse，`Embed`=cut1.fuse(Tool)，`Cutout`=cut1；`Refine` 时 removeSplitter | 只 1 个对象，低优先级；可用现有 `subtract/fuse/intersect` + `compound` 直接对译（保留 `shapeOfMaxVol` 语义） |
| `BasicShapes.Shapes.TubeFeature` | 2 / 2 | `Part/BasicShapes/Shapes.py:44` | 由 `OuterRadius`/`InnerRadius`/`Height` 生成空心圆柱：`Part.makeCylinder(outer).cut(Part.makeCylinder(inner))` | FreeCAD 自带 Part 原始体，非插件；直接对应 faijs 圆柱+布尔差（或 tube 原语），低难度 |

### 2.2 Draft（738 对象；含新旧别名）

Draft 2D/复制类代理是内置对象数最大的一块；`Draft.py` 中 `_Clone` / `_Array` / `_Circle` / `_Rectangle` / `_Wire` / `_ShapeString` 是 `draftobjects/*.py` 的兼容别名。

| Proxy（module.class） | 对象 / 产品 | 源码文件 | `execute` 实质 | 对等翻译方案 |
|---|---:|---|---|---|
| `draftobjects.clone.Clone` | 139 / 10 | `Draft/draftobjects/clone.py:42`（`_Clone = Clone` at :169） | 聚合并列对象 `Part.getShape(o)`；`join()`：`Fuse=true` 时 `multiFuse+removeSplitter`，否则 `Part.makeCompound`；应用 `Scale` 向量（先清 Placement 缩放再恢复）和 Placement | 已有 P1-2 主路径：`cad.clone` / `cad.place` / `cad.scale`，`Fuse=true` 用 boolean fuse；本批 `Fuse` 全部 false/缺省 → compound 路径；其余属性（`Objects` 列表、`Scale`、`Placement`）按源码静态展开 |
| `Draft._Clone` | 130 / 26 | 同上（旧保存名） | 同上 | 同上（与 `Clone` 合并统计 269 对象，产品集合可能有重叠；同实现） |
| `draftobjects.array.Array` | 72 / 13 | `Draft/draftobjects/array.py:50`（`_Array = Array` at :465） | 计算 placements：`ortho`→`rect_placements(Base.Placement, IntervalX/Y/Z, NumberX/Y/Z)`；`polar`→`polar_placements(Base.Placement, Center, Angle, NumberPolar, Axis, IntervalAxis)`；`circular`→`circ_placements`；`buildShape` 生成链接或 shape（`Fuse`/`use_link`） | 本批实际 `ArrayType` 仅 ortho 108 / polar 31（无 circular），`Fuse=true` 17、false 95/缺省 27。ortho → faijs `linearPattern`（三轴组合）或静态展开 `cad.place` + `compound`；polar → `circularPattern`；`Fuse=true` 的 17 个需 `fuse` 组合（注意多为单对象副本拼合，参数化需保持数量/间距表达式） |
| `Draft._Array` | 67 / 26 | 同上（旧保存名） | 同上 | 同上（与 `Array` 合并 139 对象，产品集合可能有重叠；同实现） |
| `draftobjects.bspline.BSpline`（`_BSpline`） | 135 / 11 | `Draft/draftobjects/bspline.py:41` | 由 `Points` + `Parameterization`（均匀/弦长/中心）算 knot 序列；`Part.BSplineCurve().interpolate(Points, PeriodicFlag=Closed, Parameters=knotSeq)`；闭合时转 Wire/Face（`MakeFace`），否则 `spline.toShape()`；保存 `Placement` | 本批全部 `Closed=false`、`MakeFace=true`。需 faijs 提供 **bspline 插值曲线构造 API**（插值点、参数化方式、周期标志）；faijs 现有 `cad.profile` 仅支持线段/圆弧/bspline 节点序列的静态轮廓（P1-9），不是插值构造。上游补齐前可 L2 解析重建曲线（已有 contour/bspline 节点序列化能力） |
| `draftobjects.wire.Wire` + `Draft._Wire` | 72+7 / 17+3 | `Draft/draftobjects/wire.py:41`（`_Wire = Wire` at :282） | `Base` 是 Sketch 时复制 Shape，闭合且 `MakeFace` 则 `Part.Face`；`Base`+`Tool` 时 `fuse` 后共面 `concatenate`；`Points` 分支按点连折线/`Subdivisions` 细分、`FilletRadius`/`ChamferSize` 圆角、闭合 `MakeFace` | 多数情况可直接落 L2：`cad.profile`/`sketch`（线段折线/闭合轮廓/面），`Base+Tool` 对应布尔/拼接；`FilletRadius`/`ChamferSize` 用草图圆角或 `cad.fillet`；若 Points 是 bspline 混入需上游曲线 op。P1-9 已覆盖多轮廓开放 wire 的一部分 |
| `draftobjects.patharray.PathArray` | 35 / 5 | `Draft/draftobjects/patharray.py:88` | 沿 `Path`（wire/edge）按 `Count`/`Align`/`Base` 等生成副本的 Placement 列表并 `buildShape`（同 Array 的 `Fuse`/Link 逻辑） | 需 faijs “沿路径布置”能力：若 Path 是静态曲线且 Count 参数固定，可在转换期按源码算法静态展开 `cad.place` + `compound`/`fuse`（纯 JS 复算 placements）；若要保持 Count 参数联动则需上游 path pattern op |
| `draftobjects.shapestring.ShapeString` + `Draft._ShapeString` | 18+23 / 9+5 | `Draft/draftobjects/shapestring.py:46` | `Part.makeWireString(String, FontFile, Size, Tracking)`（FreeType 取字形轮廓），按 `Justification`/`JustificationReference`/`KeepLeftMargin`/`ScaleToSize`/`ObliqueAngle` 调整，`Fuse` 合并重叠面，最终 `Part.Compound`（或 `Face`） | 需要 faijs **文字/字体轮廓 API**（等价 FreeType `makeWireString`）；上游未提供前只能 L2：从源 `Shape` 提取字形轮廓为 `contour.json`/sketch 轮廓（非参数化 String 文本）；本批 `MakeFace=true` 12、缺省 29，`Fuse` 全缺省 |
| `draftobjects.shape2dview.Shape2DView` | 6 / 5 | `Draft/draftobjects/shape2dview.py:45` | 对 `Base` 形状（Solid/Cutlines/Cutfaces/Projection 等）做剖切/可见线投影（`Drawing.project`/HLR 算法），输出 2D 投影 compound | 属 2D 出图派生；需 faijs 投影/HLR API，或 L2 从源 Shape 静态重建 2D 边；对象少，排低优先级 |
| `draftobjects.dimension.LinearDimension` | 10 / 3 | `Draft/draftobjects/dimension.py:197` | Draft 标注：依据两点/边生成尺寸线、箭头、文字（内部含 `makeWireString`/轮廓） | 标注类，不参与实体建模；可作为注释元数据剥离或 L2 静态线稿；不优先做参数化对等 |
| `draftobjects.circle.Circle` + `Draft._Circle` | 4+11 / 1+1 | `Draft/draftobjects/circle.py:41` | `Part.makeCircle(Radius, Center, Normal)`（+ Placement） | 直接翻译为草图圆/轮廓圆（`cad.profile` 圆或 circle sketch），低难度 |
| `draftobjects.point.Point` | 4 / 2 | `Draft/draftobjects/point.py:41` | `Part.Vertex(Vector(0,0,0))` + Placement | 直接翻译为点/基准点（`cad.point` 或 datum），无实体 |
| `draftobjects.rectangle.Rectangle` + `Draft._Rectangle` | 3+1 / 2+1 | `Draft/draftobjects/rectangle.py:42` | 由两点/长宽/圆角生成闭合多段线/面（`makePolygon`、`Part.Face`） | 翻译为草图矩形/`cad.profile` 闭合轮廓，低难度 |
| `draftobjects.bezcurve.BezCurve` | 1 / 1 | `Draft/draftobjects/bezcurve.py:41` | 由 `Points`/`Degree`/`Continuity`/`Closed` 构造 Bezier 曲线（`Part.BSplineCurve`/`BezierCurve` 极点构建） | 需 faijs Bezier/bspline 构造 API；仅 1 对象，可与 BSpline 上游能力打包 |

### 2.3 BIM / Arch（90 对象；`Arch` 已并入 `BIM` 模块）

| Proxy（module.class） | 对象 / 产品 | 源码文件 | `execute` 实质 | 对等翻译方案 |
|---|---:|---|---|---|
| `ArchMaterial._ArchMaterial` | 37 / 8 | `BIM/ArchMaterial.py:177` | 无几何计算：只读 `obj.Material` 的颜色/透明度并同步到引用对象的 ViewObject 显示属性 | **元数据/外观对象，不产生 Shape**：不对等重建几何，不需要 `import_brep`；有 faijs appearance 支持时映射材质元数据，否则保留注释 |
| `ArchMaterial._ArchMaterialContainer` | 8 / 8 | `BIM/ArchMaterial.py:55` | 材质容器（纯数据分组） | 纯元数据，忽略或映射材质列表 |
| `ArchSectionPlane._SectionPlane` | 26 / 5 | `BIM/ArchSectionPlane.py:1056` | 用 `Part.makePlane(l,h,...)` 生成一个带 Placement 的剖切平面对象（供 TechDraw/Shape2DView 引用） | 基准/辅助平面：`cad.plane`/datum 或静态平面（无实体）；无需实体重建 |
| `ArchWindow._Window` | 7 / 7 | `BIM/ArchWindow.py:102` | 按 `Preset`/`WindowParts`/`FrameWidth`/`Sill`/`Hosts` 等从草图/基体构造窗框、窗扇、玻璃面并做 `cut`/`extrude`/`Face` 组合；最后写入 `obj.Shape` | 复杂参数化组合：读源码拆为 profile→extrude→boolean 的确定子集；本批 7 件样本可先做 L2 解析重建（BSpline/矩形框轮廓）；若需 L1 则按 `WindowParts` 分支拆解 |
| `ArchComponent.Component` | 4 / 1 | `BIM/ArchComponent.py:382` | 通用 Arch 组件包装：取 `Base.Shape` 复制，叠加 `Additions`/`Subtractions`、`CloneOf`、`Placement` 与宿主裁切，输出 `spread(...)` 后 Shape | 结构上等价于 `clone/place` + 布尔加减；按属性展开即可，适配 `ArchComponent` 基类会同时受益于 Window/Panel/Structure |
| `ArchPanel._Panel` | 3 / 1 | `BIM/ArchPanel.py:62` | 面板：取 `Base` 闭合轮廓/面，`extrude(Thickness)`（或沿法向），加框/开槽；输出 `obj.Shape = base` | 典型 `profile → extrude`，可直接翻译为草图+拉伸；细节框槽按源码补齐 |
| `ArchBuildingPart.BuildingPart` | 2 / 2 | `BIM/ArchBuildingPart.py:207` | 楼层/建筑容器：`Part.makeCompound(Group 内可见 Shape)`；元数据为主 | 翻译为 `cad.compound(子对象 Shape)` 或注释分组；不产生独立几何 |
| `ArchAxis._Axis` | 2 / 1 | `BIM/ArchAxis.py:237` | 生成轴网线、轴号圆圈/文字等 2D 标注几何 | 标注类，低优先级；可 L2 静态线稿或作为注释 |
| `ArchStructure._Structure` | 1 / 1 | `BIM/ArchStructure.py:819` | 柱/梁/板等：由截面轮廓 `extrude`（或 `makePipe` 沿 `Tool`），加 ArchComponent 的加减/裁切 | 可按 `profile→extrude`（型材梁/板）或沿路径 `pipe` 翻译；只 1 件，排低优先级 |

### 2.4 PartDesign（2 个类，22 对象）

| Proxy（module.class） | 对象 / 产品 | 源码文件 | `execute` 实质 | 对等翻译方案 |
|---|---:|---|---|---|
| `InvoluteGearFeature._InvoluteGear` | 21 / 1 | `PartDesign/InvoluteGearFeature.py:82` | 用内置 C++ `fcgear.FCWireBuilder` + `involute.CreateExternalGear/CreateInternalGear` 按 `Modules`/`NumberOfTeeth`/`PressureAngle`/`HighPrecision`/各系数生成齿廓，`Part.Wire([...toShape()])` 输出 wire（后续一般被 Pad/Extrude 使用） | 需把渐开线齿轮公式（`src/Mod/PartDesign/fcgear/involute.cpp`）移植为 JS/faijs 轮廓生成，或由源 wire 做 L2 轮廓重建（齿廓含大量圆弧/样条，需 bspline/profile 支持）；对象集中在 1 件产品，中等优先级 |
| `SprocketFeature.Sprocket` | 1 / 1 | `PartDesign/SprocketFeature.py:86` | 用内置 C++ `fcsprocket.fcsprocket.makeSprocket(SprocketReference, NumberOfTeeth)` 生成链轮轮廓 wire（`Sprocket` 类输出 `Wire`，可被 Pad 拉伸） | 属 FreeCAD 自带 PartDesign；移植链轮轮廓公式或 L2 轮廓重建；仅 1 对象，低优先级（源码在 `../FreeCAD`，非插件） |

---

## 3. 外部插件 / 非 FreeCAD 内置代理（301 对象，32 产品；修正后）

> 归类修正：`BasicShapes.Shapes.TubeFeature` 源码位于 `../FreeCAD/src/Mod/Part/BasicShapes/Shapes.py`，`SprocketFeature.Sprocket` 位于 `../FreeCAD/src/Mod/PartDesign/SprocketFeature.py`，二者均为 FreeCAD 自带功能（已移入第 2 节）；`PEMInserts` 是 Fasteners 插件仓库内的模块 `Fasteners/PEMInserts.py`，不是独立仓库。因此内置代理合计 1,542 对象（83.7%）/124 产品，外部插件 301 对象（16.3%）/32 产品。

以下 `module` 均未出现在 `../FreeCAD/src/Mod` 内置模块中，属于第三方插件/附加工作台；按用户口径不属于“FreeCAD 自身功能对等翻译”的必做范围。若要支持这些产品，需要单独评估插件源码（或保留 L3′/标注能力边界）。

| Proxy（module.class） | 对象 / 产品 | 归属判断 | 说明 / 处理 |
|---|---:|---|---|
| `a2p_importedPart_class.Proxy_importPart` | 174 / 4 | A2plus 装配插件（`a2p_*`，非内置） | 导入外部零件并加装配约束；无内置源码，按源 Shape 归入 raw/import 处理 |
| `a2p_viewProviderProxies.ConstraintObjectProxy` + `ConstraintMirrorObjectProxy` | 21+21 / 3 | A2plus 插件 | 约束显示/对象代理，非几何 |
| `FastenersCmd.FSScrewObject` + `FSThreadedRodObject` | 33+1 / 9 | Fasteners 插件 | 参数化螺钉/螺杆；插件逻辑，如需支持可单独按插件仓库实现 |
| `PEMInserts.FSHeatSetObject` | 2 / 1 | Fasteners 插件内模块（`Fasteners/PEMInserts.py`） | 热熔螺母等；随 Fasteners 仓库一起处理 |
| `SheetMetalCmd.SMBendWall` + `SheetMetalUnfolder.SMUnfoldObject` | 2+1 / 1+1 | SheetMetal 工作台插件 | 钣金折弯/展开，插件 |
| `freecad.gears.*`（`involutegear.InvoluteGear`、`features.InvoluteGear/BevelGear/LaternGear/InternalInvoluteGear/TimingGear`、`bevelgear.BevelGear`、`involutegearrack.InvoluteGearRack`） | 19 / 7 | FCGear 插件 | 与内置 `InvoluteGearFeature` 不同的外部齿轮库；按插件处理 |
| `freecad.Curves.*`（`ParametricBlendCurve.BlendCurveFP`、`splitCurves_2.split`、`gordon_profile_FP.GordonProfileFP`、`ParametricComb.Comb`、`lineFP.line`、`gordonFP.gordonFP`、`blendSurfaceFP_new.BlendSurfaceFP2`、`curveExtendFP.extend`） | 28 / 9 | Curves 工作台插件 | 混接曲线/曲面、Gordon 曲面等高级曲线曲面插件 |

---

## 4. 按翻译路线归类与优先级

### A. 可直接静态展开为 faijs 表达式（低风险，先做）

- **CompoundFilter specific items**（498 对象/25 产品，全部 actual 模式）：读 Base 子形状 + items 范围 → `compound` 选中子体；需要 faijs 的 `childShapes`/compound 选择能力（与前面报告“上游 `childShapes`”同一项）。
- **Draft Clone 新旧别名**（269 对象/36 产品）：P1-2 已覆盖主干，按 `Fuse/Scale/Placement` 全量补齐并纳入 role/普通 clone 翻译。
- **Draft Array 新旧别名**（139 对象/33 产品）：ortho/polar 的 placements 公式纯 JS，static 值可展开为 `linearPattern`/`circularPattern` 或 `place+compound`；`Fuse=true` 17 个走布尔 fuse。
- **Draft Circle/Point/Rectangle/Wire**（合计约 100 对象）：圆/点/矩形/折线轮廓 → `profile`/草图/点；Wire 的 Base+Tool/共面拼接按源码分支。
- **ArchMaterial / ArchMaterialContainer / ArchBuildingPart / ArchSectionPlane**：元数据/容器/辅助面，不做几何重建，不应再消耗 `import_brep`。
- **ArchComponent/ArchPanel/ArchStructure 的简单 extrude 分支**：profile→extrude / 平面加减。

### B. 需要 faijs 上游新增对等算子（按性价比排序）

1. **split / booleanFragments / connect**（BOPTools 3 类合计 191 对象，涉及约 40+ 产品）：统一对应 `SplitAPI.slice/booleanFragments` 与 `JoinAPI.connect(+removeSplitter)`；是内置代理中最大且不能靠现有 boolean 近似的一块。
2. **Draft BSpline / BezCurve 插值构造**（136 对象/12 产品）：需要曲线构造 API（`interpolate(points, parameterization, periodic)`、`buildFromPoles`）；否则只能 L2 贝塞尔/bspline 节点轮廓。
3. **Draft ShapeString 字体轮廓**（41 对象/14 产品）：需要字体/文本转 wire/face 的 API（FreeType 等价）或 L2 字形轮廓。
4. **Draft PathArray / Shape2DView**（41 对象/10 产品）：路径布置与 HLR 投影；可先静态 placements 展开 PathArray，Shape2DView 排后。
5. **InvoluteGearFeature**（21 对象/1 产品）：渐开线齿轮生成器公式移植或 L2 轮廓。

### C. 标注/注释/显示类（不产生实体建模价值）

- `LinearDimension`、`ArchAxis`、`SectionPlane`、view provider 类代理：按注释/元数据剥离或 L2 线稿处理，不进入 L1 目标。

### D. 插件代理（非内置，单独立项）

- A2plus、Fasteners、FCGear、Curves、SheetMetal、PEMInserts、Sprocket、BasicShapes：共 301 对象/32 产品；按用户口径不属于 FreeCAD 自带功能对等翻译范围，默认保留 L3′ 或由插件适配专题另行处理。

---

## 5. 对主方案（`plans/2026-12-30-import-brep-status-and-elimination-plan.md`）的补充

1. §7.3 阶段 2 “Python 代理重放”拆分口径必须区分**内置代理（必须读源码对等翻译，1,542 对象/124 产品）**与**插件代理（非核心，301 对象/32 产品，按需/保留 L3′）**；内置部分优先处理上表 A 类（CompoundFilter/Clone/Array/Wire/Circle/Point/Rectangle + Arch 元数据），再用 faijs 上游 op 打通 B 类（BOPTools split/booleanFragments/connect、BSpline、ShapeString、PathArray 等）。
2. **内置代理不是“插件可忽略”**：1542 个对象（83.7%）来自 FreeCAD 自身 `Part`/`Draft`/`BIM`/`PartDesign`，按源码对等翻译是既定要求；插件 301 个对象（16.3%）仅作为非核心尾部。
3. 实际属性分布可减少歧义：CompoundFilter 全部 specific items；Slice 全部 Split；BooleanFragments 全部 Standard；Connect 全部 Refine=true；Array 只有 ortho/polar 且 Fuse 仅 17 例；Clone Fuse 全部 false；ShapeString 新旧别名要按同一实现合并；`Draft._*` 与 `draftobjects.*` 是同一类的别名，不应重复建翻译器。



