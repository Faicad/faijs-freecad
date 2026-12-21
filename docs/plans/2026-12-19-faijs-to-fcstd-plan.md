# faijs → FCStd 自动转换方案（反向转换）

日期：2026-12-19 ｜ 方向：`.fai.js`（faijs 模型脚本）→ `.FCStd`（FreeCAD 文档）

状态：调研 + 方案（未实施）｜ 依赖：`@faicad/faijs` 0.50.2、本仓现有 FCStd 读层

## 1. 背景与目标

本仓此前只做单向转换：**FCStd → faijs**（解包 → 草图求解 → 特征翻译 → 发射 `.fai.js` → 打包 `.fai.zip`）。

现在需要反向：**faijs → FCStd**。即读入一份 `.fai.js` 模型，产出一个能在 FreeCAD 中打开、

**尽量保持参数化可编辑**的 `.FCStd` 文档。

目标：



1. **可打开**：产出通过本仓现有 FCStd 读层（`unpackFcstd` / `parseDocumentXml` / `parseSketchObject`）自检，

   并能在 FreeCAD 0.21+/1.0/1.1 中加载、重算得到一致几何。

2. **可编辑**：尽量发射 FreeCAD 原生特征对象（`Sketcher::SketchObject`、`Part::Box`、`Part::Extrusion`、

   `Part::Cut`、`Part::Fuse` …），而不是一整块冻结形状。

3. **诚实账本**：每条 faijs 语句 / 每个 FCStd 对象有明确处置（native /rebuilt/frozen/datum/gap），

   零静默丢失；判不了的显式 gap，不伪装成参数化。

4. **静态判定优先**：与 FCStd→faijs 同一铁律 ——**每个发射对象的类型与属性在转换期由静态映射表决定**，

   不靠「先写出来再看 FreeCAD 认不认」。转换期执行 faijs 只用于收集**已判定发射所需的事实**

   （参数具体值、几何结果、拓扑签名），不作为判定分支的试错手段。

非目标（本方案范围外）：`cad_mesh` 网格命名空间（FreeCAD `Mesh::Feature` 另开课题）、

STEP/IGES/BREP 的完整往返保真、FreeCAD FEM/TechDraw 对象生成。

## 2. 调研：faijs 侧（0.50.2）

### 2.1 语言模型（L0/L3 面）



| 特性       | 事实（来源）                                                                                                                                                                          | 对转换的含义                                                      |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| 脚本形态     | `.fai.js` 是 JS 子集，先解析后编译；语句 id `sN`（`lang/`）                                                                                                                                    | 可直接复用 faijs L0 解析器，不在本仓重写语法                                 |
| 语句摘要     | `StatementSummary { id, callee, namespace?, receiver?, positional: HostArg[], args, outputs, outputKeys?, refs?, hasAssignment, hasComputedArgs }`（`lang/statement-summary.ts`） | 前端天然得到「语句 → 调用名 → 实参槽 → 产出变量」的 DAG                          |
| 链式语句     | `cad.box(...).fillet(...)`、`cad.beginSketch('XY').rect(...).extrude()` 默认建模惯用法；宿主需 `expandChains(code)` 展开成逐步语句（`sketch-contract` §6）                                           | 转换前先 `expandChains`，一条链 → 多个特征节点（Sketch + Extrude + Fillet） |
| 控制流      | 2026-12-11 收窄：仅有 `if/else`，**已无循环**；`for` 写法消失                                                                                                                                  | 控制流只能在转换期**特化**（给定参数值定分支），不能映射成 FC 拓扑                       |
| 本机函数     | 函数调用是单一执行单元（`local.<callee>#<bodyHash>`），函数体中间变量不进顶层                                                                                                                            | 特征图按调用点内联展开；函数内几何不单独成为顶层输出                                  |
| 参数 / 表达式 | 顶层 `const` 参数、`10 * MM` 单位写法、计算表达式（`hasComputedArgs`）；`ExecuteOptions.params` 可覆盖参数                                                                                             | 可提升为 FreeCAD `App::VarSet` + `ExpressionEngine`；见 §5.2      |
| 命名空间 / 库 | `cad` 内置唯一保留绑定；`gears` / `sheetmetal` / `fasteners` 等为宿主注册库；自定义 `defineOp`                                                                                                      | 映射表按 `namespace.callee` 建键；未知库默认 gap                        |
| 几何查询     | `bboxMin/Max/Center`、`faceNormal`、`volume`、`sections`、`compareSections` 等返回数值 / 报告，非 Shape                                                                                      | 不产生 FC 对象；值是转换期事实（可冻结进属性）                                   |
| 消费 / 终端  | `keep()` 非语句、不改几何；产物有消费语义（R6/R7 隐式隐藏）；`ExecutionResult.terminals` 是 DAG 叶                                                                                                       | 决定 FC 对象的 `Visibility`（顶层可见 / 中间件隐藏）                        |
| 外观       | `attachAppearanceMethods` 挂实例（color/material/opacity 等）                                                                                                                         | 写 `GuiDocument.xml` 的 ViewProvider 颜色 / 透明度                 |
| 装配       | `cad.assembly` / `do_assemble` / `solve` 行为语句                                                                                                                                   | `App::Part` + `App::Link` 放置树；关节约束无 FC 对应 → gap             |
| 执行结果     | `ExecutionResult { outputs: Map<PartName, Shape>, terminals, brepSolids?: Map<PartName,{solid,kernel}>, topology?, compounds?, activeValues?, failedAt? }`（api-contract §7.3）   | 转换期执行一次拿每个变量形状与 `cad.exportBrep` 文本                         |

### 2.2 可复用的现成能力（关键省力点）



* **草图反向投影已存在**：`@faicad/faijs/sketch/project` 导出 `toFreeCadGeoms(geoms)` 与

  `toFreeCadConstraints(constraints, geoms)`（`packages/core/src/sketch/project.ts`），

  后者返回 `{ constraints, noops }`。但注意：


  * 其中 `ConstraintType.ArcAngle = 100` 是 faijs 内部类型，**不在 FreeCAD 1..21 枚举内，绝不能写入 FCStd**；

  * `noops`（只读 / 参考约束、未映射项）要进账本，不得静默当驱动约束写出。

* **BREP 导出已存在**：`cad.exportBrep(shape)`（`api/export-brep.ts`）产 OCCT `BRepTools` 文本，

  与 FCStd 里 `<Part file="X.Shape.brp"/>` 存储体同族，可直接做 Shape 缓存与 frozen 载体。

* **FCStd 读层可当往返校验器**：`src/unpack.ts` / `document.ts` / `sketch-parse.ts` / `feature-translate.ts`

  已是完整「读 Document.xml + 判对象」实现；写完的 `.FCStd` 先用它读回来对照。

### 2.3 版本对齐（实施前置）

本仓 `package.json` 的 devDependency 仍钉 `faicad-faijs-0.48.4.tgz`，而 `C:\my\faijs` 已是 0.50.2。

动手前先升到同一核心版本线（`toFreeCadGeoms` / `expandChains` / `StatementSummary` 形态以 0.50.x 为准）。

## 3. 调研：FCStd 写侧格式事实

对照真实样本（`C:\my\drawing\cad-bench-v3\all\origin\*.fcstd`，FreeCAD 1.1，SchemaVersion=4）：

### 3.1 归档成员



| 成员                                     | 必需    | 说明                                                                        |
| -------------------------------------- | ----- | ------------------------------------------------------------------------- |
| `Document.xml`                         | 是     | 文档对象图 + 全部属性                                                              |
| `GuiDocument.xml`                      | 否     | 样本中可缺省；颜色 / 透明度 / 可见性等视图属性在此                                              |
| `<Obj>.Shape.brp`                      | 否（缓存） | `Part::PropertyPartShape` 用 `<Part file="X.Shape.brp"/>` 引用；FreeCAD 打开可重算 |
| `*.Map.txt` / `StringHasher.Table.txt` | 否     | 1.1 拓扑命名 / 字符串哈希优化；**不自产**，省略后由 FreeCAD 重建（P0 需实测确认）                      |

### 3.2 Document.xml 骨架（样本实测）



```
<Document SchemaVersion="4" ProgramVersion="1.1R20260325 (Git shallow)" FileVersion="1">
  <Properties Count="..."> ... 文档级属性：Label/Uid/UnitSystem/CreationDate/... </Properties>
  <Objects Count="N" Dependencies="1">
    <ObjectDeps Name="Pad" Count="3"><Dep Name="Sketch"/><Dep Name="Prev"/></ObjectDeps>
    <Object type="PartDesign::Pad" name="Pad" id="1234" />
  </Objects>
  <ObjectData Count="N">
    <Object name="Pad">
      <Properties Count="...">
        <Property name="Profile" type="App::PropertyLinkSub">
          <LinkSub value="Sketch" count="0"></LinkSub>
        </Property>
        <Property name="Length" type="App::PropertyLength"><Float value="10.0"/></Property>
        <Property name="Placement" type="App::PropertyPlacement">
          <PropertyPlacement Px="0" Py="0" Pz="0" Q0="0" Q1="0" Q2="0" Q3="1" A="0" Ox="0" Oy="0" Oz="1"/>
        </Property>
        <Property name="Shape" type="Part::PropertyPartShape">
          <Part file="Pad.Shape.brp"/>
          <ElementMap/>
        </Property>
      </Properties>
    </Object>
  </ObjectData>
</Document>
```

样本中 `Sketcher::SketchObject` 带扩展：

`<Extensions><Extension type="Part::AttachExtension" name="AttachExtension"/></Extensions>`，

属性含 `AttachmentSupport`(LinkSubList)、`MapMode`(Enum)、`AttachmentOffset`(Placement)、`Geometry`、

`Constraints`、`ExternalGeometry` 等。样本用 `ObjectDeps` 预声明依赖；省略关系不大但建议写出。

### 3.3 草图几何 XML 模板（样本实测，写侧照此序列化）



* 直线：`<Geometry type="Part::GeomLineSegment" id="1" migrated="1">` +

  `<GeoExtensions count="1"><GeoExtension type="Sketcher::SketchGeometryExtension" id="1" internalGeometryType="0" geometryModeFlags="…0" geometryLayer="0"/></GeoExtensions>` +

  `<LineSegment StartX StartY StartZ EndX EndY EndZ/>` + `<Construction value="0"/>`

* 圆：`type="Part::GeomCircle"`，`<Circle CenterX CenterY CenterZ NormalX NormalY NormalZ AngleXU Radius/>`

* 圆弧：`type="Part::GeomArcOfCircle"`，`<ArcOfCircle … StartAngle EndAngle/>`

* 椭圆：`type="Part::GeomEllipse"`，`<Ellipse … MajorRadius MinorRadius AngleXU/>`

* B 样条：`type="Part::GeomBSplineCurve"`，`<BSplineCurve PolesCount KnotsCount Degree IsPeriodic>` + `<Pole X Y Z Weight/>` + `<Knot …/>`

约束：`<Constrain Type="6" Value="7.5" First="0" FirstPos="0" Second="-2000" SecondPos="0" Third="-2000" ThirdPos="0" ElementIds="…" ElementPositions="…" IsDriving="1" IsVisible="1" IsActive="1" IsInVirtualSpace="0" Name="" LabelDistance="10" LabelPosition="0"/>`（枚举值见 `sketch/fcstd-types.ts`）。

### 3.4 表达式

`App::VarSet`（1.0+，`App::PropertyFloat`/`App::PropertyLength` 等）或 `Spreadsheet::Sheet` 单元格别名；

引用形如 `<<Params>>.width` / `Params.width`。本仓 `src/expressions.ts` 已能解析这两类表达式目标，可用来做写侧回读校验。

## 4. 核心设计

### 4.1 两层语义：拓扑层特化 + 数值层保留

faijs 是**过程式 DAG + JS 表达式 + 控制流 / 函数**；FCStd 是**重算型特征文档 + 标量表达式**。两者能力不对等：



* **Layer A（拓扑，转换期特化）**：以参数绑定（脚本默认值，或 `--params k=v`）执行一次转换期求值，

  把 `if/else` 分支、本机函数、几何查询驱动的参数全部解析成具体值，得到一张确定的 **特征图**。

  拓扑一旦定下，不在文档里再分叉。

* **Layer B（数值，文档内保留参数化）**：凡是只影响标量属性（长度 / 半径 / 厚度 / 角度 / Placement / 草图尺寸）的

  faijs 参数与纯算术派生，提升为 `App::VarSet` 属性 + `ExpressionEngine` 绑定，FreeCAD 改一个数能整体重算。

  无法表达成 FC 表达式的（如依赖 `bboxCenter`/`volume` 的派生）→ 转换期算成常量写入，账本标 `expr: 'frozen'`。

这条划分就是「参数特化（`--params`）+ 可提升表达式」两层的边界，必须在账本里逐条记录。

### 4.2 发射后端：Part 工作台 DAG 为基线

faijs 的每条语句产出变量、可被多处引用，本质是 DAG。FreeCAD **Part 工作台对象天然是 DAG**

（`Base`/`Tool`/`Source`/`Sections` 都是对象链接），可以做到「一条 faijs 语句 ↔ 一个 FC 对象」的同构映射，

且天然支持多终端、共享中间体。因此：



* **基线后端 = Part 工作台对象图**（`Part::Box`、`Part::Cylinder`、`Part::Cut`、`Part::Fuse`、

  `Part::Extrusion`、`Part::Revolution`、`Part::Fillet` … + `Sketcher::SketchObject`）。

* **PartDesign Body 提升**作为 Phase F4 可选优化：当一段语句满足「单一线性链、单 Tip、特征全是

  Pad/Pocket/Revolution/Fillet…」时，把这段链整体包进 `PartDesign::Body`（Group + Tip），得到更符合

  FreeCAD 用户习惯的树；不满足就留 Part 后端。两后端共享同一 IR 与映射表，只换发射器。

### 4.3 保真度与处置（账本）

对每条 faijs 语句（`sN`）和每个产出的 FC 对象记录：



| 处置        | 含义                                         | 示例                                                   |
| --------- | ------------------------------------------ | ---------------------------------------------------- |
| `native`  | 原生 FC 特征，重算可恢复                             | `cad.box` → `Part::Box`；`cad.subtract` → `Part::Cut` |
| `rebuilt` | 几何参数重建但失去部分语义（如草图仅几何无驱动约束）                 | `sketchOnPlane(contours)` → `SketchObject` 无约束       |
| `frozen`  | `Part::Feature` + 转换期 BREP（可显示、不可参数编辑）     | 暂未映射的 op；`--allow-frozen` 才允许                        |
| `datum`   | 结构 / 参数载体                                  | `App::VarSet`、`Body`、`App::Origin`                   |
| `gap`     | 判不了 / 不支持，**默认拒绝发货**（CLI 非 0 退出、不写 .FCStd） | 未知库 op、装配关节、缺外部资产                                    |

门禁规则沿用本仓口径：`gap` 存在即失败；`frozen` 需显式开关且单独统计，不计入 native 覆盖率。

## 5. 架构与模块划分

新增目录 `src/to-fcstd/`（与现有 FCStd→faijs 管线并列，不混用命名）：



```
src/to-fcstd/
  frontend.ts      # 消费 faijs L0：analyzeCode / expandChains / StatementSummary + 表达式 AST
  rehearse.ts      # 转换期求值：CadRuntime.execute(...) → 参数值 + 每变量 Shape/brep 文本（facts）
  ir.ts            # FeatureGraph IR：节点/边/草图/固化/账本类型
  plan.ts          # 静态映射表：语句 → IR 节点（或 rebuilt/frozen/gap 判定）
  topology.ts      # 选择器 → 几何签名 → 目标形状边/面序号对齐（§5.3）
  expressions.ts   # faijs 参数/表达式 → VarSet 属性 + FC 表达式（可提升性判定）
  emit/document-xml.ts   # Document.xml 序列化（对象模板 + 属性类型序列化器）
  emit/sketch-xml.ts     # SketchObject：Geometry/Constraints/Attachment/Placement
  emit/shape-brp.ts      # Part::PropertyPartShape + .brp 缓存成员
  emit/gui-xml.ts        # GuiDocument：颜色/透明度/可见性（外观方法）
  emit/zip.ts            # 归档打包（members: Document.xml [+GuiDocument.xml][+*.brp]）
  ledger.ts        # FcMapping（per-statement + per-object）
  verify.ts        # 静态结构检查 + 自读回校验 + 可选 FreeCADCmd 重算比对
  cli.ts           # faijs-freecad-convert to-fcstd <in.fai.js> -o <out.FCStd> [--params k=v] [--allow-frozen]
```

### 5.1 前端（`frontend.ts` + `rehearse.ts`）



1. 调 faijs 官方 `analyzeCode` 拿语句表；对链式语句调 `expandChains` 展开；

   每条语句得到 `(id, ns.callee, positional, args, outputs, refs, hasComputedArgs)`。

2. `rehearse`：在 Node 宿主 + occt-wasm（与现有 `convert.ts` 同一套 `@faicad/faijs/node` 装配）里执行脚本：

* 用 `ExecuteOptions.beforeStatement` 按语句抓取值；`ExecutionResult.outputs` 取每个变量形状；

* 对需要 BREP 的节点用 `cad.exportBrep` 导出文本；

* 产出 `Facts { values: Map<stmtId, ArgValues>, shapes: Map<PartName, Shape>, breps: Map<PartName,string>, terminals, failedAt? }`。

* 执行失败（`failedAt`）→ 转换失败，原样报 faijs 行号与诊断，不做修补。

1. **事实只供已判定节点填值与校验**：`plan.ts` 先按 callee + 静态参数形态决定节点类型，再向 `Facts` 要具体数值。

### 5.2 参数与表达式提升（`expressions.ts`）



* 收集顶层 `const` 标量声明（字面量或纯算术，含 `MM` 等常量折叠）→ 建 `App::VarSet` 名 `Params`，每个参数一个属性。

* 把命中「可提升」的 FC 属性（`Length`/`Radius`/`Height`/`Angle`/`Placement`/`AttachmentOffset`、草图约束 `Value`…）

  写成 `expression="Params.<name> * 2"` 并填当前求值结果。

* 判定表（静态）：



| faijs 形态                        | 处置                                       |
| ------------------------------- | ---------------------------------------- |
| 字面量 / `params` 注入               | 直接值；若参与了下游表达式，在 VarSet 里可见               |
| 纯算术 / 单位换算（+ - \* / 括号、Math.\*） | 尝试提升为 FC 表达式（FC 支持算术、括号、`Math.` 同名函数大部分） |
| 三元 /if 里的数值                     | 若条件参数在 VarSet 可表达为算子则保留，否则特化冻结           |
| 依赖几何查询（`bboxCenter` 等）          | 转换期求值成常量，账本 `expr: 'frozen-query'`       |
| 控制流决定拓扑                         | Layer A 特化；账本注明哪个分支被固定                   |

### 5.3 拓扑对齐（`topology.ts`，本方案最大技术风险）

`fillet`/`chamfer`/`shell`/`sketchOnFace`/`punchHole` 在 faijs 侧用**选择器字符串**（如 `"|Z"`、`">Z"`）

或拓扑引用定位边 / 面；FreeCAD 原生特征却用**1 起始序号** `EdgeN`/`FaceN`。两边内核都是 OCCT，

但拓扑编号不保证跨构建一致。静态解法：



1. 在转换期 `rehearse` 得到的**基体形状**上解析选择器，得到被选边 / 面的**几何签名**

   （边的端点 / 中点 / 圆心 / 半径 / 长度；面的质心 / 法向 / 面积 / 曲面类型）。

2. 同一条基体 BREP 用 `TopExp::MapShapes` 的确定性枚举顺序（`getSubShapes(shape,'edge'|'face')`）编号，

   用签名匹配得到 `EdgeN`/`FaceN`。

3. 判定规则：签名**唯一匹配**才发射原生 `Part::Fillet`/`Part::Chamfer`/`Part::Thickness`/ 附着面；

   不唯一或重合 → gap（或 `--allow-frozen` 下 frozen），绝不猜序号。

4. 写出前可选 FreeCADCmd 重算比对（§6）验证序号在 FreeCAD 侧成立。

> 说明：基体节点本身是原生特征时，FreeCAD 重算会重新生成基体并重新枚举子形状；本方案要求基体拓扑与
> 转换期内核构造顺序一致（同一 OCCT 操作序列），并通过重算校验兜底。落在对齐规则之外的（如 brepkit 引擎产物）
> 一律按「不唯一 → gap/frozen」处理。

### 5.4 IR 与发射

`ir.ts` 最小节点形态（可 JSON 序列化，便于账本 / 测试）：



```
type FcNode =
  | { kind: 'sketch'; id: string; geometry: FcstdSketchGeom[]; constraints: FcstdSketchCon[];
      placement?: Placement; attachTo?: { object: string; mapMode: string }; note?: string }
  | { kind: 'feature'; id: string; type: string;        // e.g. 'Part::Box'
      refs: Record<string, NodeRef>;                    // 属性名 → 上游节点/值
      props: Record<string, FcPropValue>;               // 数值/枚举/向量/Placement/表达式
      statementId: string; fidelity: 'native'|'rebuilt' }
  | { kind: 'frozen'; id: string; brep: string; placement?: Placement;
      statementId: string; reason: string }
  | { kind: 'datum'; id: string; type: 'App::VarSet'; props: Record<string, number|string> }
  | { kind: 'gap'; id: string; statementId: string; reason: string };
```

发射器为每种 `type` 维护一个**属性模板**（必填属性 + 属性类型 → XML 序列化器），对象的 XML 只按模板输出；

模板由 P0 的 FCStd 样板夹具锁定（见 §7）。

## 6. 静态验证与门禁（`verify.ts`）



1. **发射前结构自检**（纯静态）：节点 id 唯一、引用存在且无环、每个 `type` 有模板、所有数值有限、枚举值合法、

   草图约束只含 FreeCAD 1..21、`noops` 已记账。

2. **自读回校验**（必跑）：用 `src/unpack.ts` + `parseDocumentXml` + `parseSketchObject` + `parseExpressionEngine`

   读回产物：对象数 / 类型 / 链接与 IR 一致；草图几何与约束可解析；表达式可解析。

3. **几何一致性**（必跑）：对每个 terminal/frozen 形状，比较「写入的 `.brp`」与「faijs 转换期形状」的

   volume/bbox/ 面数（容差阈值）；对草图面比较面积 / 轮廓点数。

4. **FreeCAD 重算校验**（可选门禁，检测到 `FreeCADCmd` 或 `freecadcmd` 时启用）：headless 打开 `.FCStd`，

   `doc.recompute()`，逐对象比较 `Shape.Volume`/`BoundBox` 与 faijs 转换期结果；不通过则整份降级 / 报错。

5. **账本门禁**：任何 `gap` 未消解 → 转换失败不落地；`frozen` 比例、native 覆盖率、表达式提升率写入

   `report.json`（与 CLI 输出），作为覆盖率回归指标。

## 7. 映射总表（faijs op → FCStd）

> 属性名以 P0 样板为准；表中「native」= 原生对象直接可重算，「rebuilt」= 几何重建无完整约束 / 语义，
> 「frozen」=
> `Part::Feature`
> \+ BREP，「gap」= 不支持。

### 7.1 创建 / 图元



| faijs                         | FCStd 对象（关键属性）                                                                                    | 保真度    |
| ----------------------------- | ------------------------------------------------------------------------------------------------- | ------ |
| `cad.box(w, d, h, {pnt})`     | `Part::Box`：Length=w, Width=d, Height=h, Placement.Base=pnt（faijs `pnt` 为最小角点，与 FreeCAD 盒子局部原点一致） | native |
| `cad.cylinder(r, h, {pnt})`   | `Part::Cylinder`：Radius, Height, Placement（pnt 基点语义需 P0 夹具核对）                                     | native |
| `cad.cone(r1, r2, h)`         | `Part::Cone`：Radius1, Radius2, Height                                                             | native |
| `cad.sphere(r)`               | `Part::Sphere`：Radius                                                                             | native |
| `cad.wedge(...)`              | `Part::Wedge`（参数面映射）                                                                              | native |
| `cad.torus/screw` 等           | 有 Part 对应则 native；否则 frozen/gap                                                                   | 视 op   |
| `cad.import_step/import_brep` | `Part::Feature` + Shape（外部几何，来源文件缺失即 gap）                                                         | frozen |
| `cad.sdf`                     | 无 FC 对应                                                                                           | gap    |

### 7.2 布尔 / 组合



| faijs                          | FCStd                                           | 说明                                                     |
| ------------------------------ | ----------------------------------------------- | ------------------------------------------------------ |
| `union(a, b, …)` / `.join()`   | `Part::Fuse`（2 元）或 `Part::MultiFuse`（Shapes 链表） | 保 DAG 链接，不烘焙                                           |
| `subtract(a, b, …)` / `.cut()` | 逐工具 `Part::Cut`（Base = 前结果，Tool = 当前）           | n 工具 → n 个 Cut 节点                                      |
| `intersect(a, b)`              | `Part::Common` / `Part::MultiCommon`            |                                                        |
| `boolean([base], tools, mode)` | 按 mode 同上                                       |                                                        |
| `compound({members})`          | `Part::Compound`（Links）                         | native                                                 |
| \`pattern(rule, {as:'fuse'     | 'shapes'})\`                                    | 副本 `App::Link` + Placement（+ fuse 时 `Part::MultiFuse`） |
| `group/assembly/do_assemble`   | `App::Part` 容器 + `App::Link` 放置；关节约束            | `Part::Compound` + solved Placement 烘焙（无约束/native；求解后位置 `rebuilt`）；`App::Part` 树与约束实体未做 |

### 7.3 草图与草图驱动实体



| faijs                                                                 | FCStd                                                                                                                                                                            | 说明                         |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| `beginSketch(plane).…​.build()` / `createSketch(shapes, constraints)` | `Sketcher::SketchObject`：Geometry 用 `toFreeCadGeoms`，Constraints 过滤 `toFreeCadConstraints`（丢 Type=100，记 `noops`）；`AttachmentSupport` 绑 Body/Origin 基准面，`Placement` 按平面（XY/XZ/YZ） | native（有完整约束）/rebuilt（仅坐标） |
| 终端 `.extrude(len, …)` / `cad.extrude(profile, {length})`              | `Part::Extrusion`：Base→Sketch / 面，Dir、DirMode、LengthFwd、Solid、TaperAngle                                                                                                         | native                     |
| `extrude` 的 `upTo`/`baseFeature`/`offset` 模式                          | 无 Part::Extrusion 等价（需 `PartDesign::Pad` Type=UpToFace 或 frozen）                                                                                                                 | frozen/gap，看能否静态定位目标面      |
| `revolve(profile, {axis, angle})`                                     | `Part::Revolution`：Source→Sketch / 面，Axis/Base, Angle, Solid                                                                                                                     | native                     |
| `sweep(section, path)`                                                | `Part::Sweep`：Spine（Sketch as wire）                                                                                                                                              | native                     |
| `loft([sections])`                                                    | `Part::Loft`：Sections 链表                                                                                                                                                         | native                     |
| `sketchOnPlane({contours, plane})`                                    | `Sketcher::SketchObject`（坐标由 `plane` 定 Placement；无约束→rebuilt）                                                                                                                    | rebuilt                    |
| `sketchOnFace/punchHole`                                              | 面序号对齐后建附着 Sketch + `Part::Extrusion`/`Part::Cut`；对不齐→frozen                                                                                                                      | 视对齐                        |
| `profile / wire / svgExtrude / text`                                  | Sketch 几何或 `Draft::ShapeString`；字体资源缺失→gap                                                                                                                                       | rebuilt/frozen             |

### 7.4 修饰 / 变换 / 挖孔



| faijs                                   | FCStd                                                                             | 说明                       |
| --------------------------------------- | --------------------------------------------------------------------------------- | ------------------------ |
| `fillet(shape, {edges, radius})`        | `Part::Fillet`：Base, Edges=\[\[EdgeN, r, r]…]                                     | 须 §5.3 对齐；不唯一→gap/frozen |
| `chamfer(shape, {edges, …})`            | `Part::Chamfer`：Base, Edges=\[\[EdgeN, d1, d2]…]                                  | 同上                       |
| `shell(shape, {openFaces, thickness})`  | `Part::Thickness`（面序号对齐）                                                          | 同上                       |
| `drill/hole({at, radius, axis, depth})` | `Part::Cylinder`（按位姿 / 深度）+ `Part::Cut`                                           | native（纯参数构造，不依赖选择器）     |
| `pocket({profile, depth})`              | Sketch/`Part::Extrusion` + `Part::Cut`                                            | native                   |
| `translate/rotate_euler/place`          | 单一消费者→并入上游特征 `Placement`（`T∘R` 与 faijs `place` 一致）；多消费者→`App::Link` + `Placement` | native                   |
| `mirror`                                | `Part::Mirroring`（Source, Normal, Base）                                           | native                   |
| `scale/scale3d/applyMatrix/alignTo`     | 可并入上游或 `Draft::Scale`/`Draft::Clone`；否则 frozen                                    | 视情况                      |
| 选择器类（\`edges:"                          | Z"`, `face: ">Z"\`）                                                               | 转换期在基体形状上解析为签名（§5.3）     |

### 7.5 非建模语句与视图



* 查询（`bbox*`/`volume`/`faceNormal`/`sections`/`compareSections`）：不产 FC 对象；结果进 `Facts`。

* `keep()`：不产对象；标记输出的 `Visibility=true`，被消费中间体 `Visibility=false`。

* 外观方法（color/opacity/ 材质）：写 `GuiDocument.xml` 对应 ViewProvider 的 `ShapeColor` / `Transparency` /

  `ShapeAppearance`；无 GuiDocument 时仅写账本不落盘（可选）。

* 导出语句（exportBrep/exportStl 等）：忽略（账本注记 `non-modeling`）。

## 8. 分阶段实施



| 阶段                          | 内容                                                                                                                                                                                                            | 验收                                                                                                                                          |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| **F0 样板与写层骨架**              | 收集 / 生成各对象类型的 FCStd 样板（优先用真实 FreeCAD 生成一次参考 .FCStd：`Part::Box`/`Cylinder`/`Cut`/`Fuse`/`Extrusion`/`Revolution`/`Fillet`/`Chamfer`/`SketchObject`/`App::VarSet`）；落 `emit/zip.ts` + `document-xml.ts` 属性序列化器模板 | 手写最小 `Part::Box` 文档 → `unpackFcstd`/`parseDocumentXml` 读回一致；FreeCADCmd（若有）打开无报错                                                             |
| **F1 前端与 IR**               | `frontend.ts` + `rehearse.ts` + `ir.ts` + `ledger.ts`；`expandChains` 展开；`Facts` 采集；账本 schema                                                                                                                  | 对现有 `.fai.js` fixtures 全量产出 IR + 账本，执行失败与 gap 均显式                                                                                           |
| **F2 草图 + 图元 + 布尔 + 拉伸**    | `sketch-xml.ts`（`toFreeCadGeoms`/`toFreeCadConstraints`，过滤 Type 100 与 noops）；`Part::Box/Cylinder/Cone/Sphere`、`Part::Fuse/Cut/Common`、`Part::Extrusion/Revolution`、`Part::Compound`；`VarSet` + 表达式提升（§5.2）    | 典型草图链（`beginSketch('XY').rect(...).circle({hole:true}).extrude(10)`）→ FCStd → 现有 FCStd→faijs 管线读回 → 几何（volume/bbox/ 面数）与源一致；账本 native 覆盖率达标 |
| **F3 变换 / 挖孔 / 修饰 / 拓扑对齐**  | `translate/place` 并入或 Link；`hole`/`pocket`；`topology.ts` + `Part::Fillet/Chamfer/Thickness`；`mirror`；`sweep/loft`                                                                                             | 选择器对齐单测（唯一匹配 / 不唯一→gap）；含圆角 / 挖孔的端到端夹具通过                                                                                                    |
| **F4 Body 提升 + 校验门禁 + CLI** | 线性链提升 `PartDesign::Body`（可选）；`verify.ts` 四级校验；CLI `to-fcstd` + `--params` + `--allow-frozen` + `report.json`；批量模式                                                                                             | 旧语料回归：FCStd→faijs→FCStd 往返几何一致率统计；gap 时 exit≠0 不落盘                                                                                          |
| **F5 外观 / 装配 / 扩展**         | `gui-xml.ts` 颜色透明度；`App::Part`/`App::Link` 放置树；`Draft::ShapeString`/`array` 等补充映射；库（gears/sheetmetal）逐 op 评估                                                                                                  | 外观夹具；装配放置夹具；新 op 默认 gap 直到映射表登记                                                                                                             |

## 9. 风险与决策点



1. **拓扑序号漂移（最高风险）**：`EdgeN`/`FaceN` 跨 OCCT 构建或重算顺序可能不一致。缓解：几何签名唯一匹配 +

   重算门禁 + 不唯一即 gap/frozen；禁止按「猜序号」发射。

2. **Part 特征 XML 属性细节**：各 FreeCAD 版本的属性名 / 枚举值有差异（如 `Part::Revolution`、`Part::Sweep`、

   `Part::Fillet` 的 `Edges` 编码）。缓解：F0 样板夹具锁模板；属性值只写模板允许项；读层回读校验必过。

3. **草图约束保真**：faijs 约束（含 `ArcAngle`、参考约束、InternalAlignment）与 FreeCAD 约束枚举不完全等价。

   `toFreeCadConstraints` 的 `noops` 与 Type 100 必须显式过滤并记账；宁可草图 `rebuilt`（纯坐标）也不写非法约束。

4. **控制流与函数特化**：faijs 脚本对参数敏感时，产出的是「某组参数下的实例」。缓解：`--params` 显式化；

   拓扑相关参数在账本 `specializedParams` 记录；纯数值仍走表达式提升。

5. **几何缓存一致性**：`.brp` 是重算前的缓存，若特征属性有误，FreeCAD 重算会覆盖成不同形状。缓解：默认写 `.brp`

   且 F4 起启用重算校验；重算不可用环境下至少完成自读回 + BREP 体积 / 包围盒比对。

6. **版本依赖**：先升本仓 devDependency 到 faijs 0.50.x 同一版本线，再开工。

## 10. 决策（2026-12-19 已确定）

- **D1 严格**：未映射/不可表达 op 默认显式 gap，拒绝发货（CLI 非 0 退出、不写文件）；`--allow-frozen` 才降级 `Part::Feature` 冻结并记 `frozen`。
- **D2 本机有 FreeCAD**：FreeCADCmd 重算校验作为真实门禁（测试要求 `ran===true` 且通过）。
- **D3 先 Part 后端**：首版 Part 工作台对象图；PartDesign Body 提升 pass 留到 F4。

## 11. 实施状态（2026-12-19）

已完成 F0–F2 纵向切片（`src/to-fcstd/`）：

- `ir.ts`（IR/账本/gap 错误）、`frontend.ts`（expandChains + extractMetadata + 参数算术求值）、
  `rehearse.ts`（转换期执行 + `cad.exportBrep` 缓存采集）、`plan.ts`（静态映射表 + 严格/冻结策略）、
  `xml.ts`（Document.xml 属性模板，锁定自本机 FreeCAD 1.1.4 真实样板）、`verify.ts`（自读回 + FreeCADCmd 重算校验）、
  `convert.ts`（管线）、`cli.ts`（`faijs-freecad-to-fcstd`，已加入 `package.json` bin）。
- 原生映射已覆盖：`box`/`cylinder`/`cone`/`sphere`、`union`/`subtract`/`intersect`（二元；>2 操作数 union/intersect 走 `Part::MultiFuse`/`Part::MultiCommon`，变参 subtract 显式 gap）、
  `compound`、`createSketch`（canonical `geoms`+`constraints`，脚本面角度 deg→rad，过滤 ArcAngle=100 并记账）、`extrude`（长度/向量/normal/mode/backwardLength；upTo 等 gap）、`revolve`。
- 校验：`src/to-fcstd/to-fcstd.test.ts` 4 项全过；每个用例经本机 `freecadcmd` 强制 touch + recompute 比对 volume/bbox。
- 待办（按方案阶段）：F2 余项 `App::VarSet` 表达式提升；F3 变换/挖孔/圆角/倒角与拓扑对齐、`beginSketch` builder 链；F4 PartDesign Body 提升 pass + 批量回归；F5 GuiDocument 外观、装配。

### 11.1 增量（faijs 0.50.2 对齐 + F2/F3 首批）

- **faijs 0.50.2 适配**：`createRuntime(ports)`（不再传 `'brep'` 引擎名）；`Shape` 类型来自 `@faicad/faijs/shape/types`；`revolve` 脚本面 `angle` 单位为度、轴点优先 `axisPoint`（旧名 `at`），用 `@faicad/faijs/units` 的 `angleSlotToDegrees` 对齐运行时启发式，写入 `Part::Revolution.Angle`（度）。
- **Shape 缓存 Location 规则（实测）**：FreeCAD 1.1.4 读盘时用 `.brp` 顶层 `TopLoc_Location` 覆盖对象 `Placement`。带非单位 Placement 的节点必须写「局部几何 + BREP 顶层 Location=Placement」：`exportLocalizedBreps` 在 faijs 运行时用逆 Placement 导出局部 BREP，`applyBrepLocation` 注入 OCCT V3 `Locations 1` 刚体矩阵并改末尾顶层引用 `+1 0 → +1 1`。这样打开即有有效缓存、touch+recompute 后 Placement 仍与 faijs 一致。
- **新增原生映射**：
  - `sketchOnPlane({contours, plane})` / `profile({contours})` → `Sketcher::SketchObject`（无约束，rebuilt 语义）：支持 `line` / `centerStartEndArc` / `centerAngleArc` / `centerSweepArc` / `circle` 轮廓段；轴线角度归一化直接用 faijs `contourAnglesToRadians`；平面支持裸字符串命名平面（XY/YZ/ZX/XZ/…/front/top…）、`{name|plane, origin?, offset?}` 与显式 `{origin, normal, xAxis}` 帧；`as:'wire'` 等未支持形态显式 gap。
  - `place(shape, {rotation:[x,y,z,w], position:[x,y,z]})` → `Part::Compound`（Links=[base] + Placement）。
  - `revolve` 支持真实发射形态 `axisPoint` + 度制 `angle`。
- 校验：`to-fcstd.test.ts` 7 项全过（新增 sketchOnPlane+extrude、profile+revolve、place+placed-primitive 三例），全部经本机 `freecadcmd` touch+recompute 比对。

### 11.2 增量（builder 链 / 语义图元 / App::VarSet 表达式提升）

- **草图空间姿态（实测）**：
  - `Sketcher::SketchObject` 无 Shape 缓存时 FreeCAD 读盘会丢弃 `Placement`（实测 Placement 读回零），因此隐式草图也必须写本地 `.brp` 缓存；`convert.ts` 对 builder 终端隐式草图在转换期追加 `<builderVar>.build()` + 逆 Placement 导出局部 BREP，再 `applyBrepLocation` 注入 Location。
  - `Part::Extrusion.Dir` 是世界系方向：Base 为草图且脚本给标量长度时，默认 `Dir` 取草图平面法向（非恒 `[0,0,1]`），否则 YZ/XZ 等平面拉伸方向错误。
  - FreeCAD `SketchObject.Shape.Volume` 报 0（平面线框/面），校验期望对草图节点只比 bbox。
- **`beginSketch` builder 链与 `createSketch({shapes})`**：
  - builder 逐步静态演进：`beginSketch(plane/opts)` → `rect/roundedRect/circle/ellipse/polygon/slot/trapezoid/line/polyline/arc/...`（`shapeFromBuilderArgs` 位置参数表 + 别名/hole→mode:'s'/at 归一）、`constraint`、`moveTo/lineTo/arcTo/close`（游标累计几何）；`build()` 发射 SketchObject，终端 `.extrude()/.revolve()` 发射隐式草图 + Part::Extrusion/Part::Revolution。
  - `shapesToCanonical` 对齐 faijs sketch/op.ts：`expandShapes` 展开语义图元（rect 生成 4 line、circle、隐含 coincident/horizontal 等约束）+ `resolveSketchConstraintRefs`；角度经 `angleSlotToRadians`（与运行时启发式一致），`ArcAngle=100` 仍过滤记账。
  - 限制（显式 gap）：`as:'wire'`、shape 句柄 ref（`rect.corner(0)` / 约束 `{of: refView}`）等未覆盖形态；`at` 仅支持数值点。
  - 参数嵌套表达式（`pnt: [w/2, d/2, -h]` 等 metadata `expr-ref`）在规划期按 `evalScalarExpr` 求值解析。
- **F2 `App::VarSet` 表达式提升（`Params`）**：
  - 仅提升纯标量算术顶层参数（数字 / `+ - * /` / 括号 / 已提升参数 / `Math.PI` / `MM`）；`RADIAN`、函数调用等参数保留具体值不绑定。
  - `App::VarSet` 动态属性统一用 `App::PropertyFloat`（实测 FreeCAD 对 PropertyLength/PropertyAngle 赋值可隐式按 mm/度接受）；XML 动态属性带 `group/doc/attr/ro/hide/status` 属性，`ExpressionEngine` 带 `status="67108864"`，`ObjectDeps` 同时扫描表达式 `Obj.Prop` 依赖。
  - 绑定范围：`box/cylinder/cone/sphere` 尺寸、`extrude` 的 `LengthFwd/LengthRev`、`revolve` 的 `Angle`（仅当脚本裸值与度制一致时绑定，弧度启发式值不绑定）。实体属性同时写具体数值，表达式经 FreeCAD 重算一致。
  - 建模语句中嵌套 `expr-ref` 统一按参数环境求值。
- 校验：`to-fcstd.test.ts` 12 项全过（新增 VarSet 派生参数、extrude 表达式绑定、createSketch shapes、builder build()、builder 终端隐式草图），全部经本机 `freecadcmd` touch+recompute 比对；lint/typecheck/build/编码检查通过。
- 下一步（F3 余项）：`fillet/chamfer` 选择器→几何签名→`EdgeN` 拓扑对齐；`hole/pocket/drill`；`translate/rotate_euler/scale/mirror` 与 `linearPattern/circularPattern`；`sweep/loft/helix`；`import_brep`；之后 F4 PartDesign Body 提升 pass + 批量语料回归。

### 11.3 增量（F3：fillet / chamfer 原生映射）

- **FreeCAD 原生二进制格式（实测）**：`Part::Fillet` / `Part::Chamfer` 的 `Edges` 属性不内联在 Document.xml，而是
  `<Property name="Edges" type="Part::PropertyFilletEdges"><FilletEdges file="Edges"/></Property>` 指向 FCStd zip 独立成员；
  二进制布局：`uint32 LE count`，随后每项 `int32 LE edge(1 起) + uint32 LE 0 + float64 LE r1 + float64 LE r2`（每项 24 字节）。
  `EdgeLinks` 为 `App::PropertyLinkSub`（`<LinkSub value="base" count="N"><Sub value="EdgeN"/>…</LinkSub>`），`Base` 为 `App::PropertyLink`。
- **选择器拓扑对齐**：
  - 字符串选择器（如 `'|Z'`、`'>X'`）在 `rehearse` 里用 `@faicad/faijs/shape` `brepOf(shape)` + `@faicad/faijs/api/cadquery-selectors` `resolveEdgeSelection(shape, selector)` 解析，再通过 `getSubShapes(edge)` 枚举序与 `kernel.isSame` 回查 1 起边序号；
    实测 faijs occt-wasm 与 FreeCAD 对同一原生 `Part::Box` 的边枚举顺序完全一致（12 条边 center 逐条一致）。
  - `cad.edgeRef(base, n)` 在 metadata 为 `call-ref`（`callee:'edgeRef'`），规划器静态解析为 `{baseVar, 1 起序号}` 并校验 base 与首个实参一致。
  - 选择器解析为空/失败、非字符串非 edgeRef、chamfer 非 `equal`（如 `twoDistances`/`distanceAngle`）均显式 gap，不猜编号；
    发射后由本机 FreeCAD 重算比对体积/包围盒兜底，编号错位即门禁失败。
- **映射**：`fillet(shape,{edges,radius})` → `Part::Fillet`（`EdgeLinks` + `Edges` 二进制，r1=r2=radius）；`chamfer(shape,{edges,type:'equal',width})` → `Part::Chamfer`（r1=r2=width）；输出对象带本地 `.brp` Shape 缓存（由转换期 rehearse 形状局部化导出），体积/bbox 期望取自 faijs 事实。
- **IR/序列化/自检**：`FcProp` 新增 `linkSub`/`filletEdges`；`convert.ts` 按节点 `filletEdges` 生成 `Edges`/`Edges1` 等 zip 成员并分配唯一文件名；`verifyFcstdDocument` 校验 `linkSub.base` 引用存在，`verifyFcstdEntries` 校验 `FilletEdges` 成员存在且字节数 = `4 + count*24`。
- 校验：`to-fcstd.test.ts` 15 项全过（新增 fillet 选择器字符串 `|Z`、fillet `cad.edgeRef(b,1)`、chamfer equal `|Z`，三者均经本机 `freecadcmd` 重算体积校验：圆角四边 `(100-4*(4-π))*10`、单边 `1000-(4-π)*10`、倒角 `920`）；lint/typecheck/build/编码检查通过。

### 11.4 增量（F3：translate / rotate_euler / drill / mirror）

- **`translate` / `rotate_euler`** → `Part::Compound`（`Links=[base]` + Placement，带 Shape 缓存）：
  - 支持 `translate(shape, {offset})`、`translate(shape, vec3)` 与三数字位置实参；
  - `rotate_euler(shape, {angles, pivot?})` 及裸 vec3/三数字位置实参；欧拉角按 faijs 的 XYZ 度制（R = Rx·Ry·Rz）转四元数，pivot 通过 Placement 平移 `pivot − R·pivot` 表达。
- **`mirror`** → `Part::Mirroring`：`Source` link + `Base`(at) / `Normal` 向量属性（normal 归一化、缺省 `[1,0,0]`，at 缺省原点），带 Shape 缓存。
- **`drill`** → `Part::Cylinder`（工具）+ `Part::Cut`（Refine=true）：
  - `depth` 直接取圆柱高度；通孔（无 depth）与 faijs 一致，用转换期基体 bbox 八个角点在轴向投影求 `tMin/tMax`，各外扩 1mm 后得到高度与起点；
  - 仅映射轴向 `+Z`（含缺省轴）：实测 faijs `drill` 在非 +Z 轴（如 `axis:[1,0,0]`）下得到的结果与标准「位于 at 沿轴延伸 depth 的圆柱布尔差」不一致（例如 box 内 depth 切割体积异常甚至不切除），因此非 +Z 轴、`upTo`、`baseFeature`、非零 `offset` 一律显式 gap，不猜几何。
- 校验：`to-fcstd.test.ts` 19 项全过（新增 translate、rotate_euler(pivot)、drill 通孔 + depth、mirror，均经本机 `freecadcmd` 重算体积/包围盒校验；drill 非 +Z 轴走严格 gap 断言）。

### 11.5 增量（F3：torus / wedge / helix / alignTo / applyMatrix / shell / boolean / 阵列与镜像合并）

- **`torus(majorRadius, minorRadius, {at?, axis?})`** → `Part::Torus`：显式写 `Angle1=-180 / Angle2=180 / Angle3=360`（FreeCAD 默认角度不完整导致 bbox/体积异常）；Placement 由 axis 转四元数 + at 平移。
- **`wedge({width,height,angle,length,center?})`** → XY 局部系 `Sketcher::SketchObject` + `Part::Extrusion` + `Part::Compound`（Placement 旋转局部 X→世界 Y、Y→Z、Z→X 并平移到 center）。不直接映射 `Part::Wedge`（其两端矩形沿 Y 拉伸，无法表达 faijs 的 YZ 梯形沿 X 拉伸）；中间草图无 Shape 缓存时 FreeCAD 读盘会丢 Placement，因此末尾 Compound 不带 Shape 缓存、由 FreeCAD 原生重算。
- **`helix({radius,pitch,turns,axis?,origin?,handed?})`** → `Part::Helix`：`Radius/Pitch/Height=|pitch|*turns`，`LocalCoord` 0 右手 / 1 左手，Placement 同 axis+origin。faijs 侧 1D 曲线无三角网格包围盒（全零），校验对退化 bbox 的零体积对象只校验 FreeCAD 重算成功。
- **`alignTo` / `applyMatrix`（刚体）** → `Part::Compound` Placement：alignTo 在转换期用 faijs bbox 计算 min/center/max 平移差；applyMatrix 支持 4×4 嵌套、16 扁平与 `{linear,translation}`，仅接受 det=+1 的正交刚体，非刚体/镜像显式 gap。
- **`shell(shape,{openFaces,thickness})`** → `Part::Thickness`：`Value=-thickness`（faijs 正厚度向内，FreeCAD 正值向外），`Faces` 为 LinkSub(base, FaceN)，Mode=0(Skin)、Join=0(Arc)；openFaces 支持字符串/字符串数组/`cad.faceRef`（rehearse 侧用 face 选择器解析；faceRef 规划期解析为 `$faceRef`），空数组显式 gap。
- **`boolean(args,tools,kind)`** → `Part::MultiFuse`（union/fuse）/ `Part::Cut`（subtract/cut，多工具先建 `${v}_tools` MultiFuse）/ `Part::Common`（intersect/common）；多 args 的 cut/common 显式 gap。
- **`mirrorJoin` / `linearPattern` / `circularPattern`** → `Part::Mirroring` 或副本 `Part::Compound` Placement 后 `Part::MultiFuse` 合并；linear 按 `k*spacing*dir` 平移，circular 每副本绕轴四元数旋转并平移 `center−R·center`。
- **校验策略**：`verify.ts` 改用 `optimalBoundingBox()`（torus 精确 bbox）、异常 Volume 置 0；bbox 容差绝对 0.02（圆角 optimalBoundingBox 的微小数值外扩）；`to-fcstd.test.ts` 23 项全过（新增 torus/wedge/helix、alignTo/applyMatrix、shell、boolean+mirrorJoin+linearPattern+circularPattern），均经本机 `freecadcmd` touch+recompute 校验。

### 11.6 增量（F3 余项：统一 pattern / chamfer twoDistances；未映射项显式 gap）

- **`pattern(shape, rule, options?)`** 原生映射到副本 Placement + `Part::MultiFuse`（委托 `emitReplicasFuse`）：
  - `linear`（dir 缺省 `[1,0,0]`，`k*spacing*dir`）、`polar`（axis 缺省 `[0,0,1]`，step 缺省 360/count，绕 center 旋转）、`grid`（x/y 各含 dir/count/spacing，双轴平移叠加）、`sites`（绝对位置平移，规则含 sites 且无 mode 时自动识别）；`options.as` 仅接受缺省/`fuse`，`as:'shapes'` 显式 gap（数组输出不是单实体）。
  - 单副本退化为 `Part::Compound`；多副本输出 `Part::MultiFuse(Shapes=副本)`。
- **`chamfer type:'twoDistances'`** → `Part::Chamfer`：二进制 `FilletEdges` 每条边写 `r1=width1, r2=width2`（FreeCAD 原生双距倒角；实测 box 单边 `width1=1,width2=3` 重算体积 985 与 faijs 一致）。`distanceAngle` 仍需换算/探测，保持显式 gap；`twoDistances` 对字符串选择器 faijs 侧自身会报 `E_TOPO_NOT_FOUND`，建议用 `cad.edgeRef`。
- **仍为显式 gap（D1 严格，不猜几何）**：`sweep`/`loft`（依赖 wire/face 截面链接语义）、`pocket`/`punchHole`（需目标面与刀体剖面）、`scale`/`scale3d`（Part 无原生缩放；仅 `--allow-frozen` 降级冻结）、`import_brep`（需宿主 assets 后端）、`screw`/`text`/`svgExtrude`、`extrude` 的 `upTo`/非零 `offset`/`combine:cut`/`baseFeature`、`drill` 非 +Z 轴。
- 校验：`to-fcstd.test.ts` 仍 25 项全过（新增统一 pattern grid/linear + as:shapes gap、chamfer twoDistances 用例）。

### 11.7 增量（F4：PartDesign Body 提升 pass / CLI 批量与 report / 语料往返回归）

- **Body 提升 pass（`src/to-fcstd/lift.ts`，`convertFaijsToFcstd(..., { liftBody: true })` / CLI `--lift-body`，默认关闭保持既有 Part 输出契约）**：
  - 对顶层可见且 faijs 体积 > 0 的实体节点，用 FreeCAD 原生 `PartDesign::FeatureBase` 承载：生成 `PartDesign::Body`（Extensions=OriginGroupExtension，BaseFeature/Origin/Group/Tip）、`App::Origin`（GeoFeatureGroupExtension）及 7 个基准子对象（X/Y/Z_Axis、XY/XZ/YZ_Plane、Origin 点，Role 属性与 FreeCAD 样板一致）、`PartDesign::FeatureBase`（BaseFeature=原节点、`_Body` 隐藏链接=Body、Suppressible/Preview 扩展）；原节点隐藏、Body 可见，原实体仍是 Body 的 BaseFeature 输入。
  - IR 扩展：`FcNode.extensions`、`FcProp` 新增 `hiddenLink`（`App::PropertyLinkHidden`，参与自读回引用校验与 ObjectDeps）；`liftToBodies` 更新 ledger.visible。
  - 实测 FreeCAD 1.1.4：`box - cylinder` 提升后 `PartDesign::Body` 重算体积 = `1000 - 90π`，原节点缓存/链接保留。
- **CLI 批量与 report（`src/to-fcstd/cli.ts`）**：
  - 支持多输入（`--out-dir` 或单输入 `-o`；二者互斥，多输入禁 `-o`），`--lift-body`、`--params`、`--allow-frozen`、`--verify-freecad`、`--report` 均可用；
  - 批量逐文件转换，单文件 gap/校验失败不阻断其它文件，严格模式下失败项不写 `.FCStd`，最终任一失败 exit 1；report 单文件仍写 ledger，批量写 `{total,succeeded,failed,results[]}`（含每文件 counts/gaps/error）；`--verify-freecad` 失败不写盘。
- **语料往返回归（`scripts/to-fcstd-roundtrip.mjs`，先 build dist）**：
  - 遍历 `<CORPUS_ROOT>` 前 N 个 `.FCStd`（`--limit` 默认 30、`--allow-frozen`、`--report`、`--out-dir`）：旧管线 `convertFcstdFile` → 解出 `model/main.fai.js` → `convertFaijsToFcstd` → `verifyWithFreeCad`，统计 `fcstdConverted/toFcstdOk/freecadVerified/consistent/consistencyRate/gapReasons` 并逐条写结果。
  - 本机抽样 `--limit 12`（Architectural Parts）：旧管线产出 8 份容器，to-fcstd 成功 5 份且 FreeCAD 重算全部一致（consistencyRate=0.625；3 份因 `import_brep` 需 assets 后端失败，4 份旧管线自身 `sketch-solved-no-closed-loop` 未产出）。
  - 校验：`to-fcstd.test.ts` 25 项（含 liftBody）全过；tsc/lint/编码检查通过；CLI 批量手工实测 1 成功 + 1 gap → exit 1、仅成功文件落盘、report 记录 1/2。

### 11.8 增量（P0：F3 未覆盖几何特征补齐）

- **`loft`** → `Part::Loft`：校验 sections 均为已映射形状节点，写 `Sections`(LinkList)、`Solid=true`、`Closed`、`Ruled`（faijs 默认 `ruled=true`，显式写入覆盖 FreeCAD 默认 false）、`Linearize=false`、`MaxDegree=5`；`endPoint` 等未覆盖形态显式 gap。
- **`sweep`** → `Part::Sweep`：校验 section/spine 节点；支持 `strategy` auto/single/closed、缺省 `autoPlace=true`。autoPlace 时从原生 `Part::Helix` 侧写（`helixMeta`）计算脊柱起点与原切向，生成 `Part::Compound`（Placement 把截面中心搬到起点、+Z 对齐切向）作为 `Sections`；`Spine` 用 LinkSub(spine, []) 整条脊线；写 `Solid=true/Frenet=false/Linearize=false/Transition=1`。非 helix 脊柱的 autoPlace 保持显式 gap。
- **`pocket` / `punchHole`** → `Sketcher::SketchObject` + `Part::Extrusion` + `Part::Cut`：
  - 严格限定当前可静态判定的形态：基体为原生 `Part::Box`、目标面缺省或 `>Z`；`pocket` 复用 wire 轮廓（新增 `wire`→SketchObject 直线闭合映射）并把轮廓放到 box 顶面中心沿 -Z 切除；`punchHole` 要求 `scaleMode:'original'`、世界原点平面（bbox xmin/ymin=0），通孔深度按 faijs `bbox 对角线 + 10`，盲孔按 `height`。`draftAngle`/`upTo`/`offset`/`baseFeature` 等保持显式 gap。
  - 关键实现：工具草图为 identity Placement 局部系，位移写进 `Part::Extrusion.Placement`（避免中间草图无 Shape 缓存时读盘丢 Placement）。
- **`extrude` 高级参数** 统一由 `resolveExtrudeSpec` 静态判定并支持：`upTo`（`last`/`first` 仅 axis-aligned `Part::Box` 基体；`{plane:{point,normal}}` 任意基体；`offset` 沿目标法向计入）、`backwardUpTo`、`both`（length/2 双向）、`combine:'cut'`、`baseFeature`、`through`（faijs 的 bbox 投影 + margin 语义，forward/backward/both）、`offset`（仅 upTo 路径）。长度绑定仅在单侧普通拉伸时写 `LengthFwd/LengthRev`；`combine:'cut'` 生成 `${v}__cutter` 工具 + `Part::Cut`。`next`/FaceTopoRef/选择器字符串目标仍显式 gap。
- **`chamfer distanceAngle`** → `Part::Chamfer`：按 faijs 实测（box 单边 width=2, angle=60° 去料 34.641）换算 `r1=width`、`r2=width·tan(angle)`；`equal` / `twoDistances` 保持原样。
- **`scale` / `scale3d`** → FreeCAD 1.1 原生 `Part::Scale`：`Uniform`/`UniformScale`/`XScale/YScale/ZScale`；通过 `nodePlacements` 记录基体 Placement 并补偿 `Part::Scale` “缩放局部形状后保留 Base Placement”的行为，使 center 与已 translate 基体均与 faijs 世界坐标缩放一致；旋转基体显式 gap。
- **`wire`** → `Sketcher::SketchObject`：平面 XY 折线（`closed` 决定是否闭合），非零 Z 显式 gap。
- **`drill` 非 +Z 轴 / `screw` / `text` / `svgExtrude`**：保持显式 gap（`drill-axis-unsupported`、`screw-native-unsupported`、`text-native-unsupported`、`svgExtrude-native-unsupported`）。其中 drill 非 +Z 是 faijs 内核 `rotationZTo` 仅切约 1/4 体积的上游行为异常，映射成正确 FreeCAD 圆柱会与 faijs facts 不一致，待 faijs 修复后再映射。
- 修复：faijs 对无厚度平面形状三角网格体积误算（如 translate 后的 profile bbox 0..10 体积 333.33）——`convert.ts` 对任意轴厚度 <1e-9 的 expected volume 置 0（bbox 仍比对）。
- 校验：`to-fcstd.test.ts` 增至 31 项（新增 loft、sweep、chamfer distanceAngle、extrude 高级参数含 backwardUpTo、punchHole 通/盲孔、pocket、scale/scale3d），全部经本机 `freecadcmd` 重算体积/bbox 比对；严格 gap 测试改用 drill 非 +Z 验证 `--allow-frozen` 降级链路。

### 11.9 增量（import_brep 资产链、sketchOnPlane wire / 一次样条）

- **`import_brep` 资产链**：
  - `rehearse` / `exportLocalizedBreps` / `exportBuilderSketchBreps` 新增 `assets?: AssetBytesMap`（key 为 asset 名，兼容 `assets/<name>.brp` 路径形式），注入 faijs `HostPorts.assets.resolveByKey`；`ConvertToFcstdOptions.assets` 透传，CLI 新增 `--assets <dir>` 批量加载 `.brp/.brep`。
  - `plan.ts` 将 `import_brep` 静态映射为 `Part::Feature` + Shape 缓存，fidelity=`frozen`（显式 frozen 来源 op，无需 `--allow-frozen`）；输出缺失或缓存缺失显式 gap；rehearse 期 `import_brep` 失败转为显式 gap `import_brep-asset-missing`。
  - `scripts/to-fcstd-roundtrip.mjs` 从旧管线 `.fai.zip` 收集 `assets/*.brp` 并按 asset 名传入转换器。
  - 语料 `--limit 12`：to-fcstd 成功 8/8（原 3 份 import_brep 失败全部修通），Beds 也进入转换；FreeCAD 重算一致 7 份（consistencyRate=0.875）。
- **`sketchOnPlane` `as:'wire'` + contour `spline`**：
  - `sketchOnPlane` 接受 `as:'wire'`（与 face 共用轮廓→SketchObject 发射）；轮廓段新增 `spline`：一次样条按控制点参数线性求值并裁剪到 `[first,last]` 后逐段发 `line`；高次样条（未裁剪）发 `bspline`，裁剪/rational 显式 gap。
- **`place` 的 Part::Compound 不再写 Shape 缓存**：由 `Links + Placement` 重算；子形状自带非零 Location（如 `import_brep` 冻结体再 `place`）时局部几何不是 Location=0，原缓存无法用单一顶层 Location 表达。`verify.ts` 对草图跳过 bbox 比对（FreeCAD Sketch.Shape bbox 含构造几何，faijs 三角化不含，口径不同）；`convert.ts` 对含草图的 Compound 省略 expected bbox，只校验体积。
- **Beds.FCStd 已知残差**：已无 gap 产出，但 FreeCAD 重算校验未过——`Fillet` bbox zmin 差约 0.1（体积一致），`assembly` 体积差约 1.5%（compound 含 import 冻结体/草图/多段 Loft 组合，待进一步定位）。
- 校验：`to-fcstd.test.ts` 增至 34 项（import_brep 成功/缺资产 gap、sketchOnPlane wire + 裁剪一次样条），全过；typecheck / lint / 编码检查 / dist build 通过。

### 11.10 增量（screw/text/svgExtrude 冻结、外观 GuiDocument、group/assembly）

- **`screw` / `text` / `svgExtrude` → 显式 frozen `Part::Feature`**：
  - `plan.ts` 统一按显式冻结来源处理：取单输出变量的变换期 BREP 缓存写入 Shape 缓存，`fidelity:'frozen'`（无需 `--allow-frozen`），notes 记 `frozen-source:<callee>`；缺 BREP 时显式 gap `${callee}-brep-missing`。原先的 `*-native-unsupported` gap 删除。
  - `rehearse.ts` 注入 faijs `NodeFontProvider` 并 `setFontLoader`，默认字体按候选路径回退（`FAIJS_DEFAULT_FONT`、npm 包内 assets、兄弟仓 `../faijs/packages/core/src/assets/fonts/OpenSans-Regular.ttf`、系统 Arial/Segoe UI/DejaVu）。
- **外观（F5）→ `GuiDocument.xml`**：
  - `ir.ts` `FcNode.appearance?: { color?: Vec3; opacity?: number }`；`plan.ts` 解析接收者方法 `setColor` / `setOpacity` / `setAppearance` / `setMaterial`：颜色支持 `#rgb` / `#rrggbb` / `#rrggbbaa` 与 0..255 的 3/4 数组（alpha 归一为 opacity），非法/越界显式 gap；`setFaceColor` / `setFaceMaterial`（面级外观）显式 gap `appearance-face-color-unsupported`；链式 `.setColor()` 别名回写 outputVar。
  - `xml.ts` 新增 `buildGuiDocumentXml`：输出最小 `GuiDocument.xml`（ViewProviderData / 每节点 ViewProvider 的 `ShapeColor`（PropertyColor 打包 `0xRRGGBB00`）、`Transparency`（`(1-opacity)*100`）、`Visibility`）。`convert.ts` 仅在存在颜色/透明度时生成该条目，无外观时保持原 entries 集合不变。
- **`group` / `assembly`（无约束）→ `Part::Compound`**：
  - 支持 `members` 选项对象、位置成员参数与数组成员三种写法，写 `Links`（不写 Shape 缓存，由 FreeCAD 重算）；`do_assemble` / `solve` 接收者方法记 `non-modeling`。
  - `rehearse.ts` 对无自身三角网格的纯结构 compound 跳过 `exportBrep`，其体积/bbox 由子形状聚合。
- **仍为显式 gap / 待做**：`pocket`/`punchHole` 仍限 box 顶面（`punchHole` 的六面选择器、`draftAngle`、`scaleMode` 未做）；`extrude upTo` 的 `next`、FaceTopoRef、选择器字符串目标；`drill` 非 +Z（等 faijs 上游修）；`ShapeAppearance`/材质属性与面级颜色；`Beds.FCStd` 残差定位。
- 校验：`to-fcstd.test.ts` 增至 40 项（新增 screw/text/svgExtrude 冻结、外观 setColor/setOpacity/setAppearance、setFaceColor gap、group/assembly 及约束 gap），全过；typecheck / lint / 编码检查 / dist build 通过。

### 11.11 装配求解结果烘焙（`solve()` / `do_assemble()`）

- **转换期捕获**：`rehearse.ts` 新增 `assemblySolveJobs`（`convert.ts` 从 `frontend.lines` 收集 `receiver.solve()` / `receiver.do_assemble()`）。第 1 趟执行时在 `beforeStatement` 钩子里、求解语句真正修改形状之前，通过 faijs live assembly（`getSlot(compound).behavior.solveDetailed()`）捕获成员刚体变换表（`AssemblyTransform`: index / quaternion `[x,y,z,w]` / pivot / translation / rotationMatrix），存入 `facts.assemblySolves`（stmtId → fact）。
- **Plan 静态烘焙**：`assembly` 带 `constraints` / `joints` / `drive` 时要求存在对应求解事实（否则显式 gap `assembly-constraints-unsolved`；同一 assembly 多次 solve 显式 gap `assembly-multiple-solves-unsupported`）。把每个成员的变换按 `p' = R·(p−pivot)+pivot+translation` 左乘到其 FreeCAD `Placement`（四元数复合 + 平移复合）；成员保持原生参数化节点与既有 BREP 机制，`Part::Compound` 通过 `Links` 重算最终位置。节点记 note `assembly-solve-baked:<asm>`；求解语句账本 disposition 记为 `rebuilt`、reason `assembly-solve-baked`、objects 为成员节点；无变换或未求解（无约束）的 `solve/do_assemble` 仍记 `non-modeling`。
- **覆盖案例/测试**：对应 faijs `assembly-constraints.test.ts` 的 mate/do_assemble 与 `assembly-kinematics.test.ts` 的 revolute joint + drive + solve：检验成员 Placement（平移与 90° 旋转四元数），并通过 FreeCAD 重算校验（体积/包围盒一致）。`memberColors` 仍显式 gap；装配约束本身不写成 FreeCAD 约束实体（最终几何位姿已烘焙）。
- 校验：`to-fcstd.test.ts` 42 项（新增装配求解 mate / revolute 烘焙与未求解 gap），全过；typecheck / lint / 编码检查 / dist build 通过。

### 11.12 增量（升级 faijs 0.51.2：弧度语义、drill 非 +Z、直调 exportBrep）

- **依赖升级**：`@faicad/faijs` peer/dev 升至 `^0.51.2`；补装 `@faicad/smlib-wasm@^0.1.1`（0.51.2 根入口静态加载 smlib 适配器但 npm 包未声明该依赖，导入 `@faicad/faijs` 会报 `ERR_MODULE_NOT_FOUND:@faicad/smlib-wasm`）。`frontend.ts` 改从 `@faicad/faijs/env-agnostic` 导入 `expandChains` / `extractMetadata`，避免牵连 smlib 初始化。
- **不兼容变更（角度统一为弧度，移除 `angleSlotToDegrees`/`angleSlotToRadians`）**：
  - `frontend.ts` 标量求值器 `DEGREE = π/180`、`RADIAN = 1`，并支持 `DEGREE(n)` / `RADIAN(n)` / `toRadians(n)` / `toDegrees(rad)` 可调用形式。
  - `plan.ts` 删除对已移除导出的引用：脚本/草图角度槽已是弧度，不再做度→弧启发式转换；`rotate_euler` 欧拉角按弧度构造四元数；`circularPattern` / `pattern(polar)` 的 `step` 按弧度处理、缺省 `2π/count`；`wedge.angle` 直接按弧度取 `tan`；`chamfer distanceAngle.angle` 按弧度校验并在 `(0, π/2)` 内求 `tan`；`revolve.angle` 按 `rad*180/π` 写入 FreeCAD `PropertyAngle`（缺省 `2π`）；参数化路径不再放弃绑定，而是把提升表达式整体折算为 `(expr) * 180 / pi` 再写入 `ExpressionEngine`（`bindProp` 新增 `toDegrees` 选项，回归用例见 `to-fcstd.test.ts`「revolve(angle=参数弧度)」）。
  - 测试脚本角度字面量改为 `* DEGREE`（arc a0/a1 + arcAngle、wedge、circularPattern、rotate_euler、chamfer distanceAngle、revolve）。【历史说明：faijs 0.52 起 `* DEGREE` / `* RADIAN` 已退役，现统一使用 `DEGREE(x)` / `RADIAN(x)` 调用形式，`wedge` 与关节字段已迁移为 `angleRad`/`angleDeg`、`minRad` 等双输入弧度字段。】
- **复用上游修复：`drill` 非 +Z 轴向**：faijs `aa0cb0ea` 修复 `composeAffine` 顺序与 `-Z` 轴；移除 `drill-axis-unsupported`，任意归一化轴向按「静态圆柱工具 + Part::Cut」发射（`quatFromZTo(dir)` 负责旋转，含 `-Z` 反平行特判）。测试新增 `+X` 盲孔与 `-Z` 通孔的体积校验。
- **复用新 API：消除二次整段执行**：`rehearse.ts` 改为对第 1 趟 `res1.outputs` 的 live Shape 直调 `@faicad/faijs/api/export-brep` 的 `exportBrep` 取 BREP 文本，删除原先“追加 `cad.exportBrep` 语句再执行整段源码”的第二趟执行；导出为空直接抛错（不静默失败）。纯结构 compound 仍跳过。
- **严格模式测试载体更换**：原用 `drill` 非 +Z 触发 gap 的用例改用 `cad.unifySameDomain`（faijs 可执行、转换器未映射的 op），验证严格 gap 与 `--allow-frozen` 冻结降级链路。
- 校验：`to-fcstd.test.ts` 42 项全过（105s）；`tsc --noEmit`、`eslint src/to-fcstd`、`scripts/check-file-encoding.mjs` 通过。