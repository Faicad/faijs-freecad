# faijs → FCStd 映射方案（v6 / S-A 定稿：运行时零 FreeCAD 依赖；原生对象优先 + 登记 computed；禁止 BREP 冻结）

日期：2026-12-20 ｜ 方向：`.fai.js`（faijs 模型脚本）→ `.FCStd`（FreeCAD 文档）

状态：方案 v6（2026-12-20 需求方拍板 S-A 并定稿：无 scripted、无 FCStd 内嵌 Python 执行、无 frozen 通用兜底；Phase 0 主体已实施）｜ 替代：本文件 v2–v5 稿与 `2026-12-19-faijs-to-fcstd-plan.md` 的兜底口径

依赖：`@faicad/faijs` 0.52.0（转换运行时，默认弧度 + `DEGREE(x)` / `RADIAN(x)` 调用形式）；FreeCAD 1.1.4 `freecadcmd.exe`（**仅开发期验证、模板生成与参考计算**，直接执行宏，不需安装任何 Mod/add-on）

---

## 0. 最高需求（需求定义 · 用户原话）

> 为什么需要这个add-on Mod，我很不喜欢它。
>
> 本项目需要能够在手机端/web端运行，只是开发的时候连接freecad做验证。
>
> 这和把faijs转换为fusion360格式完全不同。fusion360是闭源软件，只能在安装了该软件的电脑上运行转换程序。所以你需要实现的是运行时不依赖freecad的方案。

补充口径（2026-12-20 第二轮，用户原话）：

> 你可以用freecad的python宏，但不能是一个需要安装的mod。且禁止用所谓的brep冻结。
>
> 这是之前的要求：
> 要尽量用freecad自己的api呀，而不是导出brep，那样不算解决呀。你什么都不做，也可以导出brep的呀。，你去参考装配的do_assemble，freecad如果不支持本项目的装配/拓扑或者其他特性，就把结果算出来给它。这才是合理的做法，不是给brep。 双方底层都是OCCT，所以op层面的问题，绝对都可以解决。

更正（2026-12-20 第三轮，用户原话）：

> 你理解不正确。fcstd本身可以嵌入python。你生成py代码是可以的。但是不能运行时依赖freecad。

本节是**最高要求**，与本文其它任何原则或历史方案冲突时以本节为准。形式化为六条硬约束：

- **R1 运行时零 FreeCAD 依赖**：转换器（`.fai.js` → `.FCStd` 字节）必须与 faijs 同环境运行——Node、浏览器/Web、手机端 JS 运行时（occt-wasm 等 JS 内核）。不得启动 `freecadcmd`/`FreeCADCmd` 进程，不得 `import FreeCAD`/`OCC`，不得读取本机 FreeCAD 安装，不得因「本机有 FreeCAD」改变输出。
- **R2 FreeCAD 仅限开发期**：`freecadcmd` 只出现在开发/CI 的验证脚本、模板/夹具生成脚本与参考计算宏里。转换结果由转换期静态映射表与 JS 内核 OCCT 计算唯一决定。
- **R3 产物是原生 FCStd**：输出能被 FreeCAD 直接打开；由 FreeCAD 自带对象组成，文件自包含（S-A 定稿：不生成 FCStd 内嵌 Python，见 §0.1）。
- **R4 不装 Mod、不依赖外部预装模块**：**禁止**要求用户安装 `faijs_ops` 之类 add-on/Mod，禁止代码或依赖放在 FCStd 之外靠用户机器预装模块才能运行。S-A 定稿：本方案不生成/内嵌可执行 Python（FreeCAD 1.1.4 实测 FCStd 内 `.py` 不会被加载，见 §0.1）；若未来重启内嵌路线，必须先满足 §0.1 记录的可执行性证据。
- **R5 禁止「BREP 冻结」**：不得把 faijs `exportBrep` 导出的 BREP 文本塞进通用 `Part::Feature` 当作未支持 op 的解决方案；旧的通用 `--allow-frozen` 降级与 v3 的 `baked` 处置废除。
- **R6 op 层全量解决**：参考 `do_assemble`——faijs 求解出成员刚体变换，转换器把它写进**成员原生的 `Placement`**，成员对象类型与链接不变。FreeCAD 有原生对象的用 FreeCAD 原生对象表达；FreeCAD 没有原生对象或原生参数覆盖不了的，按该 op 的 OCCT 语义算出结果交给它：或写回对应原生对象的属性（`computed`），写回对应原生对象属性（`computed`）；无对应原生对象类型时，由转换期 faijs JS 内核按该 op 的 OCCT 语义算出结果写入已登记的 `Part::Feature` 载体（仍是 op 级 `computed`，不是未映射 op 的 BREP 兜底）。双方底层都是 OCCT，op 层面的问题都在 op 层解决。

**历史方案处置：**

| 设计 | 处置 | 原因 |
| --- | --- | --- |
| `scripts/fcstd-builder.py` / `freecadcmd` 作为**运行时**发射路径 | **否决** | R1：运行时不得依赖 FreeCAD 进程 |
| FreeCAD Python 宏（`freecadcmd` 直接执行 `.py`） | **允许，仅开发期** | R2/R4：模板生成、参考实现、校验 |
| `faijs_ops` add-on（需安装进 FreeCAD 的 Mod） | **否决** | R4：不得是需要安装的 Mod |
| `scripted`（内嵌 Python 的脚本化特征） | **废除（S-A 拍板）**：FreeCAD 1.1.4 实测 FCStd 内 `.py` 不会被加载执行 | §0.1；改用登记的 `computed` 载体或 gap |
| `computed`（do_assemble 模式：结果写回原生对象属性） | **保留**：运行时 JS 内核计算；dev 期 FreeCAD Python 宏参考对拍 | R1、R6 |
| `baked`（v3：faijs BREP 写 `Part::Feature` 兜底） | **废除** | R5：brep 冻结 |

v2 中仍然有效的部分（原生对象优先、文档结构不塌缩、静态映射表、几何签名选择器、账本诚实、dev 重算校验）全部继承。

### 0.1 S-A 决策记录（2026-12-20 拍板）

交接审查实测（FreeCAD 1.1.4，隔离用户配置、无任何用户宏/Mod）：把 `faijs_embedded_ops.py` 写进 FCStd zip 根、`Part::FeaturePython` 的 Proxy 指向它，打开即报 `ImportError: module not permitted: faijs_embedded_ops`；FreeCAD 官方文档也说明 FCStd 不保存可执行代码、`App::PropertyFileIncluded` 只还原文件不执行、`PropertyPythonObject::Restore` 只导入 `sys.modules` / FreeCAD `Mod` / `Macro` 目录里的模块。

需求方在 2026-12-20 拍板 **S-A**：

- **不装 Mod、不生成 FCStd 内嵌 Python、不启用 `scripted`**（S-B/S-C 落选；`Part::FeaturePython` 代理方案作废）。
- op 的处置只允许：`native` / `composed` / `rebuilt` / `computed` / `imported` / `gap`（外加 `datum` / `non-modeling`）。
- `computed` = 转换期由 faijs JS 内核按 op 语义算出结果：有对应 FreeCAD 原生对象/属性的写回其属性（`Placement` / `Shape` / 原生参数，如 `do_assemble`）；无对应对象类型的已登记 op 写入 `Part::Feature` 载体（带 Shape 缓存），账本 notes 记 `op-level-computed:<op>`、`op-algorithm:faijs-kernel`、`source-statement:<id>`。一次性静态快照，不声称可参数重算，**不属于** R5 禁止的「未映射 op 把 faijs 整段 `exportBrep` 塞进通用 `Part::Feature` 兜底」。
- 代价：原计划走 `scripted` 的 op 不能在 FreeCAD 里改参数重算；能原生表达的仍走原生，其余由 faijs 内核算出结果交给 FreeCAD。
- `frozen` / `--allow-frozen` / `baked` 全部废除；旧账本里的 `frozen` 仅读兼容（映射 `legacy-raw-frozen`，不进 `computed` 统计）。

---

## 1. 合法路径的界限

### 1.1 三类合法表达（S-A）

| 处置 | 何时用 | 几何从哪来 | FreeCAD 里是什么 | 改参数能否重算 | 计入原生覆盖 |
| --- | --- | --- | --- | --- | --- |
| `native` | FreeCAD 有等价原生对象且参数完整可表达 | 转换期只写参数，FreeCAD 重算 | 原生对象本身（`Part::Box`/`Part::Extrusion`/`Part::Fillet`/`Sketcher::SketchObject` …） | 是 | 是 |
| `composed` | 需要多个原生对象 + 链接才能表达（Body 岛、草图+拉伸、组合特征、容器语句） | 同上；或多对象拆分 | 多个原生对象 + 链接 | 是 | 是 |
| `rebuilt` | 原生对象能装下但只能重建语义（如 Sketch 丢约束、装配求解位姿写回 `Placement`） | 转换期写出重建结果/位姿 | 原生对象 | 部分/否 | 否 |
| `computed` | 原生对象参数表达不了，或该 op 已在 §4 登记为 op 级 computed（无对应对象类型、由 faijs 内核按 op 语义算出结果） | 转换期 OCCT：运行时 `@faicad/faijs` JS 内核（occt-wasm）；dev 参考 FreeCAD Python 宏对拍 | 对应原生对象属性，或无对应类型时的 `Part::Feature` 载体（带 Shape 缓存 + op 语义 notes） | 否（一次性快照） | 否 |
| `imported` | 外部资产原样读入（`import_brep`） | 资产字节 + JS 读入 | `Part::Feature` + Shape | 否 | 否 |
| `gap` | 无法静态判定、未登记或表达不了 | — | 不发射；转换失败、不写 .FCStd | — | — |
| **禁止：BREP 冻结** | 任意未映射 op 的通用兜底（旧 `frozen`） | faijs `exportBrep` 文本 | 通用 `Part::Feature`，丢失 op 语义 | 否 | —（已废除） |

**处置判定顺序（唯一，§4 每行必须能由它推出单一结果）：**

1. 外部资产原样读入 → `imported`；查询/外观方法 → `non-modeling`；`VarSet`/基准 → `datum`。
2. FreeCAD 有等价原生对象或原生对象组合，且参数完整可表达 → `native`（单对象）/ `composed`（多对象 + 链接）。
3. 原生对象存在但参数表达不了（结果由转换期 OCCT 按 op 语义算出写入该对象属性），或该 op 已在 §4 登记为 `computed`（如 `do_assemble` 的 `Placement`、`copy` 的独立快照、无对应对象类型的已登记 op 用 `Part::Feature` 载体）→ `computed`。
4. 都不行 → `gap`（写明 reason code）。
5. 容器语句 `group` / `assembly` 一律 `composed`。

§4 表中同一行若列了两个处置，必须是「前面优先、只有『说明』列写明的静态条件成立才落到后面」；不满足该格式的行视为未登记。通用约定：`native / composed` = 单对象 `native`、多对象 + 链接 `composed`；`X / computed` = X 属性可完整表达则 X，否则登记 op 级 computed（依赖 faijs 内核事实 `brep`，缺失则 gap）。

边界说明：`Part::Feature` 作为载体只用于已登记的、FreeCAD 确实没有参数化对象类型（或参数表达不了）的 op；承载的是 faijs 内核按 op 语义算出的结果 + Shape 缓存 + op 语义 notes，不保留输入链接（静态快照）——不是拿 faijs 导出 BREP 当答案的通用兜底。`import_brep` 的 `imported` 是外部资产本身没有参数化表达，不属 R5 禁止的冻结兜底。

### 1.2 两类产物性质

| 产物 | 谁生成 | 用途 |
| --- | --- | --- |
| `.FCStd` 字节 + 账本 + report | `convertFaijsToFcstd`（运行时：浏览器/Web/手机/Node，零 FreeCAD） | 交付物 |
| 模板样板、参考几何、重算报告 | `scripts/dev/fcstd-fixtures.py`、`scripts/dev/faijs-op-ref.py`、`verifyWithFreeCad`（dev，调用本机 `freecadcmd`） | 开发期验证与模板锁定 |

### 1.3 为什么不做内嵌 Python 特征（S-A 定稿）

- 需求方不接受需安装的 Mod/add-on。
- FreeCAD 1.1.4 实测及官方文档表明：FCStd 不保存可执行代码，Proxy 只按 `module`/`class` 名从允许目录（`sys.modules` / `Mod` / `Macro`）导入；把 `.py` 塞进 FCStd zip 不会自动加载（§0.1）。
- 因此 S-A 下所有 op 必须在转换期静态决定为 `native`/`composed`/`computed`/`imported`/`gap`，转换器只产出 XML + Shape 缓存 + 二进制成员，产物中不含可执行代码。

---

## 2. 现状与实测事实

### 2.1 现有能力（v1 F0–F4 已实现，42→46 项测试全过）

- `frontend.ts`（Node 端 TS 转译 `@faicad/faijs` DTS + JS emit）；`rehearse.ts`（faijs 内核跑脚本 → facts：形状 BREP/bbox/volume、变量名）；`plan.ts`（静态映射表 → FcModel：nodes + ledger + gap 收集）；`xml.ts`（`Document.xml`/`GuiDocument.xml` 属性模板）；`lift.ts`（F4 `PartDesign::Body` 提升）；`convert.ts`（zip 打包、确定性 UUID/时间戳、Shape 缓存局部化、`App::VarSet` 表达式提升、`Part::PropertyFilletEdges` 二进制成员、静态门禁）；`verify.ts`（dev：`freecadcmd` 打开/touch/recompute 逐对象比对 volume/bbox）；`cli.ts`（单文件/批量/params/liftBody/verify-freecad/report/assets）。

### 2.2 本机 FreeCAD 1.1.4 实测事实（`C:\Users\zhang\AppData\Local\Programs\FreeCAD 1.1\bin\freecadcmd.exe`）

- 可直接 `addObject`：`Part::Box/Cylinder/Cone/Sphere/Torus/Wedge/Helix`、`Part::Extrusion/Revolution/Loft/Sweep`、`Part::Fillet/Chamfer/Thickness/Mirroring/Scale/Offset/Offset2D/Section`、`Part::Fuse/Cut/Common/MultiFuse/MultiCommon`、`Part::Compound`、`Part::Face/Plane`、`Part::DatumPlane/DatumLine`、`Part::Feature`、`Sketcher::SketchObject`、`PartDesign::Body/Pad/Pocket/Revolution/Groove/Loft/AdditiveLoft/SubtractiveLoft/AdditivePipe/SubtractivePipe/Fillet/Chamfer/Draft/Thickness/Hole/Mirrored/LinearPattern/PolarPattern/MultiTransform/Boolean/FeatureBase/SubShapeBinder`、`App::Part/App::Link/App::VariableSet/App::DocumentObjectGroup`、`Assembly::AssemblyObject`、`Surface::Filling/Sections/Extend`、`Mesh::Feature`、`Part::FeaturePython/CustomFeature/...`。
- 不存在/不能直接 `addObject`：`Part::DraftAngle`、`Part::Draft`、`Part::Slice`、`Part::Split`、`Part::Shell`、`Part::Solid`、`Part::Wire`、`Part::ShapeFromMesh`、`PartDesign::Defeaturing`、`PartDesign::Scale`；`Draft::ShapeString` 需 Draft 模块 API 创建（dev 用；运行时按样板 XML 直接写）。
- `Part::Fillet.Edges=(edge,r1,r2)` 与 `BRepFilletAPI_MakeFillet.Add(r1,r2,edge)` 本机实测 volume 990.5237（10×10×10 box）一致 → `filletVariable` 具备 native 资格（待 Phase 1 登记）。
- `Part::Offset`/`Offset2D`/`Thickness` 默认 `Mode='Skin'`（Offset2D 默认 `'Pipe'`）、`Join='Arc'`、`Fill=False`、`Intersection=False`、`SelfIntersection=False`；`Part::Revolution.Angle` 实为 `App::PropertyFloatConstraint`。
- `PartDesign::Draft` 需 `Base=(prevFeature,['FaceN'])`，`NeutralPlane`/`PullDirection` 为文档对象 LinkSub；`PartDesign::Hole` 含 `DepthType/DrillPoint/Tapered/Threaded/ThreadType/ThreadSize`。
- FCStd 是 zip 容器：除 `Document.xml`/`GuiDocument.xml`/`*.brp` 外可带其它成员，但 `.py` 成员不会被执行（§0.1）；`Part::CustomFeature` 无 Proxy 属性；`Part::FeaturePython` 的 `PropertyPythonObject` 只存 `module`/`class` 名与状态。

### 2.3 产物构成规则（S-A）

- **原生节点**：不写几何属性；Shape 缓存规则「凡该节点有对应 faijs 输出形状，一律写局部化后的 `.brp` 缓存（现有 `cacheBrep` 行为）；结构/参数节点（Sketch、VarSet、datum、Body/Origin）不写缓存」；缓存存在性由 dev 重算校验保证。
- **`computed` 节点**：转换期由 faijs 内核按 op 语义算出结果；无对应原生对象类型时写 `Part::Feature` 载体 + `Shape` 缓存 + `notes`（`op-level-computed:<op>`、`op-algorithm:faijs-kernel`、`source-statement:<id>`），不建链接指向源对象（`copy` 另记 `snapshot-no-link`）。
- **`imported` 节点**：资产字节读入写 `Part::Feature.Shape`，notes 记资产名。
- **不生成可执行代码**：FCStd 内不含 `.py` 或 Python 代理对象。

---

## 3. 架构

### 3.1 运行时管线（纯 TS，零 FreeCAD）

```
.fai.js
  → frontend.ts（TS DTS + emit；注释剥离）
  → rehearse.ts（faijs 内核执行：facts.shapes：布雷普/bbox/体积；参数特化）
  → plan.ts（静态映射表 → FcModel：nodes + ledger；判定 native/composed/rebuilt/computed/imported/gap）
  → schema.ts（模板 schema 校验：节点 type / 属性名 / 属性形态 / 扩展类型）
  → xml.ts + lift.ts（按锁定模板写 Document.xml / GuiDocument.xml）
  → convert.ts（zip 打包 + Shape 缓存 + FilletEdges 成员；确定性 UUID/时间戳）
  → selfcheck.ts（纯静态：XML↔模型一致、链接目标存在、Shape 缓存/二进制成员齐全）
  → .FCStd 字节 + 账本 + report
```

运行时模块（`convert.ts` 依赖闭包）不得 import `node:child_process`/`node:fs`、不得出现 `freecadcmd`、不得引用 `verify.ts`（由测试扫描源码强制）。

### 3.2 开发期宏（`freecadcmd` 直接跑 `.py`，不需安装 Mod）

`scripts/dev/fcstd-fixtures.py`（已建：38 种模板类型的属性/枚举事实 → `test/fixtures/fcstd/property-schema.json` + `templates.FCStd`；`scripts/dev/gen-fcstd-enums.mjs` 生成 `src/to-fcstd/templates/enums.generated.ts`）、`scripts/dev/faijs-op-ref.py`（已建框架：7 个参考宏自检 `REF_CHECK_OK`）、`verifyWithFreeCad`（全量转换用例在真实 FreeCAD 中打开重算校验）。`verifyWithFreeCad` 与 `selfcheck.ts` 已拆分。

### 3.3 IR 与账本

- `FcModel = nodes + ledger`（`ir.ts`）；`FcNode = name/type/statementId/fidelity/props/brep?/outputVar?/notes?`；`FcLedgerEntry = statementId/callee/outputs/disposition/objects/reason?`。
- `Fidelity = 'native' | 'composed' | 'rebuilt' | 'computed' | 'imported' | 'datum'`；`Disposition = Fidelity | 'gap' | 'non-modeling'`（已实施；无 `frozen`/`scripted`）。
- `composed` 判定：语句内产生的节点数 > 1（或 `group`/`assembly` 容器语句）且基础保真度为 `native`；对应测试断言已更新（wedge/drill/pocket/punchHole/mirrorJoin/group/assembly 等）。
- `FcNode.notes`：computed 的 `op-level-computed:<op>`、`op-algorithm`、`source-statement`、`snapshot-no-link`；近似语义（如 `halfSpace-bbox-bounded`）；dev 校验依据。
- 覆盖率统计由 `coverage.ts`（`ledgerCoverage` / `formatCoverage`）唯一实现，CLI 与测试共用。
- `FcProp` 新增属性形态须同步登记到 `schema.ts`（当前 schema 已覆盖测试与 38 种夹具模板用到的全部类型/属性/扩展；枚举值白名单已由夹具 `templates/enums.generated.ts` 生成并锁定 FreeCAD 1.1.4）。

### 3.4 `scripted`（已废除，仅存档）

S-A 拍板后不实施、不生成内嵌 Python、不写 `Part::FeaturePython`。若未来重启，必须先有真实 FreeCAD 版本上「干净用户配置打开样板 → Proxy 非空 → recompute 正确 → 改参数重算变化 → 文件外无写入」四项证据，本方案不预留假设路径。

---

## 4. 全量 op 静态映射表（S-A）

处置取值：`native`（单原生对象）、`composed`（多个原生对象+链接）、`rebuilt`（原生对象但语义重建、失去部分参数性）、`computed`（faijs 内核按 op 语义算出结果：写回原生对象属性，或无对应对象类型时写已登记的 `Part::Feature` 载体，见 §1.1）、`imported`（外部资产形状写入载体）、`gap`（显式拒绝）。所有目标类型必须在 `schema.ts` 内。多处置单元格按 §1.1 通用约定读懂。标注「已实现」的为当前代码状态；其余为待实施登记项（未登记前代码按 gap 处理）。

### 4.1 基础几何、草图与轮廓

| op | 目标对象 | 处置 | 说明 / 状态 |
| --- | --- | --- | --- |
| `box` / `cylinder` / `cone` / `sphere` | `Part::Box` / `Part::Cylinder` / `Part::Cone` / `Part::Sphere` | native | 已实现；`at`/`axis` 进 `Placement` |
| `torus` | `Part::Torus` | native | 已实现 |
| `helix` | `Part::Helix` | native | 已实现；`LocalCoord` 0/1；默认半径 1；`axis` 进 `Placement` |
| `wedge` | Sketch + Extrusion + Compound | composed | 已实现；3 节点组合记 composed |
| `createSketch` / `beginSketch` 链（`rect`/`circle`/`line`/`arc`/`polyline`/`constraint`/`build`） | `Sketcher::SketchObject` | native / rebuilt | 已实现；约束投影丢约束 → rebuilt；无约束按投影规则；builder 终端展开草图 + 拉伸 → composed |
| `cad.profile` / `sketchOnPlane` / `wire` / `wireFromEdges` / `faceFromWire` | `Sketcher::SketchObject`（平面）或 `Part::Feature`（3D wire/face） | native / rebuilt / composed / computed | 平面 2D 轮廓：Sketch 有约束 `native`、无约束 `rebuilt`，带 Extrusion `composed`；非平面/自由曲线 `computed`（`Part::Feature` 载体） |
| `cad.edge` / `circleArc` / `ellipseEdge` / `ellipseArc` / `tangentArc` / 曲线构造族 | `Part::Feature`（或 Sketch 几何） | computed | FreeCAD 无对应参数化曲线对象；faijs 内核算出曲线 BREP → 载体（已登记 computed 集合）。例外：`approximateCurve`、`interpolateCurve`（带端点切向）对拍参数化口径不一致 → 以 op 级 computed 快照登记（faijs 2026-12-26 已删除旧名 `approximatePoints`/`interpolateWithTangents`） |
| `cad.interpolateSurface`（控制点阵；旧名 `surface` 已删除） | `Surface::Filling`（参数可一一对应）；否则 `Part::Feature` | native / computed | 参数能一一对应 → `native`；否则 op 级 computed（`Part::Feature` 载体） |
| `extrude`（basic + `combine:'cut'`） | `Part::Extrusion` +（cut 时）`Part::Cut` | native / composed | 已实现 |
| `extrude` 高级（`upTo` last/first/plane、`offset`、`both`、`through`、`combine`、`baseFeature`） | `Part::Extrusion` + `Part::Cut` | composed | 已实现；目标面/平面不可唯一解析 → gap；只支持轴对齐盒 `last/first` |
| `revolve`（`axisPoint`、`axis`） | `Part::Revolution` | native | 已实现；弧度→度；`Solid`/`Symmetric` |
| `sweep` / `sweepRaw` | `Part::Sweep`（`Sections`/`Spine`/`Frenet`/`Transition`）；属性覆盖不了的选项 → `Part::Feature` | native / computed | 属性全覆盖 → `native`；否则 op 级 computed；截面/脊线保留对象链接 |
| `loft` / `loftAdvanced` | `Part::Loft`（`Sections`/`Solid`/`Ruled`/`Closed`/`Linearize`/`MaxDegree`）；属性覆盖不了的选项 → `Part::Feature` | native / computed | 属性全覆盖 → `native`；否则 op 级 computed；禁止丢参数 |

### 4.2 布尔与切削

| op | 目标对象 | 处置 | 说明 / 状态 |
| --- | --- | --- | --- |
| `union` / `subtract` / `intersect` | `Part::MultiFuse` / `Part::Cut` / `Part::MultiCommon`（2 元可 `Part::Fuse`/`Part::Common`） | native | 已实现；`unify` → `Refine=True` |
| `boolean` | `Part::Fuse`/`Part::Cut`/`Part::Common` + 多输入展开 | native / composed | 已实现；`kind` 归一；多输出不产出 |
| `hole` | `Part::Cylinder` + `Part::Cut` | composed | 已实现；tapped 走 PMI |
| `pocket` | Sketch + Extrusion + Cut | composed | 已实现（`face` 选择器，`profile`）；`upTo`/`offset≠0`/`baseFeature` 未登记 → gap |
| `drill` | `Part::Cylinder` + `Part::Cut` | composed | 已实现；`through` 用对侧 bbox 外扩 1 mm |
| `punchHole` | Sketch + Extrusion + Cut | composed | 已实现 |
| `fai_drill` / `fai_drill_tapper` | `PartDesign::Hole`（待样板）或 `Part::Cylinder` + `Part::Cut`；覆盖不了 → `Part::Feature` | composed / computed | 规格 `PartDesign::Hole` 全覆盖 → `composed`；仅几何（圆柱+Cut）→ `composed`；螺纹/非圆两都覆盖不了 → op 级 `computed`（已登记集合）；螺纹解析复用 faijs。已实施：`fai_drill` 简单光孔（`simple`，无 `face`/`upTo`/`thread`/`tolerance`）与 `fai_drill_tapper`（可解析 `drill` 标注串，几何只切底孔）→ `Part::Cylinder` + `Part::Cut` composed（通孔/盲孔 FreeCAD 重算通过）；其余孔型保持 computed 兜底 |
| `split` | `Part::Common`+`Part::Cut` 分片；刀体不可表达 → `Part::Feature` | composed / computed | 刀体原生可表达 → `composed`；否则 op 级 `computed`（已登记，参考对拍通过）。`fai_split` 为双输出（`front`/`back`）已废弃编辑器兼容 op，op 级 computed 载体只支持单输出 → 已移出登记，输出 gap |
| `splitByPlane` | `Part::Common` / `Part::Cut` + 有限工具面 | composed / computed | 双输出（`positive`/`negative`）与单输出 computed 载体不匹配 → 已移出登记，输出 gap |

### 4.3 变换、阵列与装配

| op | 目标对象 | 处置 | 说明 / 状态 |
| --- | --- | --- | --- |
| `translate` / `rotate` / `rotate_euler` / `place` / `applyMatrix` / `alignTo` | `Part::Compound`（`Links` + 局部化 `Placement`） | native / composed | 已实现；保留子形状 `Location`（pnt 图元）；`alignTo` 需 faijs bbox |
| `scale` / `scale3d` | `Part::Scale` | native | 已实现；`center` 进 `Placement` |
| `mirror` | `Part::Mirroring` | native | 已实现 |
| `mirrorJoin` | `Part::Mirroring` + `Part::MultiFuse` | composed | 已实现（叠加源 + 镜像） |
| `linearPattern` / `circularPattern` / `pattern` | `Part::Compound` / `Part::MultiFuse`（`Transform` 节点经评估不采用；`grid` 展开 Placement） | native / composed | 已实现；`as:'shapes'` 显式 gap；`unify` → `Refine=True`。op 级形状数组语义用显式 Placement + 原生布尔已参数化，不引入 Body 岛 `PartDesign::Transform` |
| `copy` | `Part::Feature`（独立快照，不建链接指向源对象） | computed | **语义是独立快照，不得用 `App::Link`**（否则上游改动会联动篡改副本）；转换期把 faijs 复制出的形状写入 `Shape`，notes 记源语句 id 与 `snapshot-no-link`；已实现 |
| `clone` | `App::Link`（`LinkedObject` 为 `App::PropertyXLink`、`LinkTransform=True` 跟随源 Placement） | composed | 已实现；不写 Shape 缓存；`xlink` 序列化为 `<XLink file="" stamp="" name="…"/>`；测试含已平移源的 clone FreeCAD 重算体积/包围盒一致 |
| `group` / `assembly` | `Part::Compound`（成员对象独立保留） | composed | 已实现；容器语句记 composed；保持 D1：不声称装配约束可编辑。`App::Part` 经评估不采用：它无 `Shape` 属性、不能作为下游几何载体，`Part::Compound` 保持几何与参数化（`App::Part` 类型已在夹具/schema 登记） |
| `do_assemble` / `solve` | 求解结果写成员 `Placement`；成员对象保持原类型 | rebuilt | 已实现（reason `assembly-solve-baked`）；`computed` 范式（把算出的位姿交给原生 `Placement`）；多次 solve 需捕获各次位姿，最终位姿写回或显式 gap |
| 装配约束/关节/驱动 | 不生成 FreeCAD 约束实体；位姿写进 `Placement` | gap / 随 solve 计入 rebuilt | 有 `solve` 消费 → 效果记入对应 `do_assemble`/`solve` 的 `rebuilt` 条目，本条目不单列；无 `solve` → `gap`（`assembly-constraint-only`） |

### 4.4 过渡、偏置与阵列

| op | 目标对象 | 处置 | 说明 / 状态 |
| --- | --- | --- | --- |
| `fillet` | `Part::Fillet`（`Base` + `EdgeLinks` + `Edges` 二进制） | native | 已实现；选择器字符串/`edgeRef`/面签名；单边线性 |
| `filletVariable` | **`Part::Fillet`**（`Edges` 每边 `(edge, r1, r2)`） | **native** | 已实现；faijs 仅单边线性 r1→r2（`Edges` 每条 `(edge, r1, r2)`），本机实测原生等价（§2.2）；多边场景由多条语句/多个 `Part::Fillet` 串联；测试 `filletVariable` FreeCAD 重算一致 |
| `chamfer`（equal / twoDistances / distanceAngle） | `Part::Chamfer` | native | 已实现 |
| `shell` | `Part::Thickness` 或 `PartDesign::Thickness` | native / composed | 已实现（单对象 `Part::Thickness`，厚值取负）；Body 岛由 `--lift-body`/`liftToBodies` 提升为 composed |
| `draft`（faces + angleRad + pull + neutral） | `PartDesign::Draft`（Template 锁定）；表达不了 → `Part::Feature` | composed / computed | 单 NeutralPlane/PullDirection 可表达 → `composed`（datum 保留参数化）；否则 op 级 `computed`（已登记集合）。**已实施**：单面 + `angleRad` 单值 + `neutral` 与 `pull` 平行/同向 → `Part::Plane`（中性面）+ `PartDesign::Body` + `PartDesign::FeatureBase` + `PartDesign::Draft`（`Base=(featureBase,['FaceN'])`、`Angle` 度制），FreeCAD 重算体积与 faijs 一致；多面/角度数组/非平行走 computed 兜底 |
| `draftPrism` | `PartDesign::Pad` 的 `TaperAngle` 或 `PartDesign::AdditiveLoft` 两截面；否则 `Part::Feature` | composed / computed | 两截面同轴可表达 → `composed`；表达不了 → op 级 `computed`；弧度→度制换算 |
| `thicken` | 平面草图面 → `Part::Extrusion`；其余 → `Part::Offset` / `Part::Thickness`；不一致 → `Part::Feature` | native / computed | **已实现**：`profile`/`sketchOnPlane` 产出的平面草图面沿法向加厚 = 原生 `Part::Extrusion`（`LengthFwd=|t|`，负厚度 `Reversed=True`，`Solid=True`；正/负厚度 FreeCAD 重算体积 800、bbox 一致）；非草图面源（computed 载体等）回退 op 级 `computed`。dev 另实测：`Part::Feature` 纯面源 + `Part::Offset(Fill=True, Value=±t, Mode=0, Join=0)` → 20×20 面厚 2 得体积 800、bbox z 0..2，但 `Sketcher::SketchObject` 源 Shape 为 Wire 时 `BRepOffsetAPI_MakeOffsetShape not done` |
| `offset2d` | `Part::Offset2D` | native | **已实现**：单闭合轮廓草图（`wire({closed:true})`、单 contour `profile`/`sketchOnPlane`）→ `Part::Offset2D`（`Mode=1 'Pipe'` 得闭合偏移 Wire，`Join` 0/1/2 = Arc/Tangent/Intersection，`Fill/Intersection/SelfIntersection=False`）；实测 `Mode=0 'Skin'` 只出半环（4 边 26.2832），`Mode=1` 出完整闭合环（8 边 52.5664）；±2 偏移 FreeCAD 重算 bbox 与 faijs 一致；多环/其它源回退 op 级 `computed` |
| `removeHolesFromFace` | 无（对拍未过） | gap | **对拍未过（已从 computed 登记移除）**：20×20 带 10×10 方孔面，faijs 内核结果面积 300（孔未移除），FreeCAD 参考 `Face.removeInternalWires` 为 400 → 转换输出显式 gap（`unmapped-op:removeHolesFromFace`） |

### 4.5 拓扑与曲面

| op | 目标对象 | 处置 | 说明 / 状态 |
| --- | --- | --- | --- |
| `unifySameDomain` | 若只是布尔后的清理：布尔对象 `Refine=True`；否则 `Part::Feature` 载体 + Shape 缓存 | native（Refine）/ computed | 已实现为登记 computed（`computed-op:unifySameDomain`）；不丢参数 |
| `defeature` | `Part::Feature` 载体 + Shape 缓存 | computed | op 级 computed（已登记集合）；面按 §6 解析；失败显式 gap |
| `reverseShape` | `Part::Feature` 载体 + Shape 缓存 | computed | op 级 computed（已登记集合） |
| `sew` / `sewAndSolidify` / `solidFromFaces` | `Part::Feature` 载体 + Shape 缓存 | computed | op 级 computed（已登记集合）；tolerance 参数语义由 faijs 内核 |
| `sectionByPlane` | `Part::Section` + 有限工具面；`as:'faces'` → 载体 | composed / computed | 非 `as:'faces'` → `composed`；`as:'faces'` → op 级 `computed` |
| `halfSpace` | 虚拟操作数：作为布尔/切分工具时按对侧 bbox 生成有限 `Part::Box`（Placement 对齐 origin/normal）并链接；作为终端独立输出 → gap | composed / gap | 有限盒外扩量沿用 `drill` 通孔投影约定：各轴方向 bbox 外扩 1 mm；**账本注明 `approximation: halfSpace-bbox-bounded`**——只对当次 bbox 内消费精确，不是等价无限半空间。**当前实现状态**：虚拟操作数路径尚未实现，已从 `REGISTERED_COMPUTED_CALLEES` 移除，输出显式 gap |
| `interpolateSurface` | `Part::Feature` 载体 + Shape 缓存 | computed | 曲面/面集生成；已登记 computed |

### 4.6 字体、导入与外部资产

| op | 目标对象 | 处置 | 说明 / 状态 |
| --- | --- | --- | --- |
| `text` | `Part::Feature` 载体（当前）；Phase 3 可升级 `Draft::ShapeString` + `Part::Extrusion` | gap | 参考对拍未过：默认字体 OpenSans `X` size=10 depth=2，faijs 体积 23.9885 vs FreeCAD `Draft.make_shapestring` + 挤出 23.9637（字形样条离散口径不同）→ 已从 computed 登记移除，回退显式 gap；运行时**不得调用** FreeCAD `Draft.make_shapestring` |
| `svgExtrude` / `dxfExtrude` | `Part::Feature` 载体（当前）；Phase 3 可升级 Sketch + Extrusion | computed | 已实现 computed（`op-level-computed:svgExtrude`/`dxfExtrude`）；轮廓解析用 faijs JS；保留 placement/scale；解析不了 → gap；FreeCAD 参考对拍通过（`importSVG` / `importDXF` 读入 → 归一长边 → 挤出 → 居中） |
| `screw` | 无螺纹无头光杆 `Part::Cylinder`（原生）；螺纹/头型 `Part::Feature` 载体 | native / computed | 已实施：`thread:'none'` + `head:'none'` + 可解析 `M<d>` 规格 → 居中 `Part::Cylinder`（FreeCAD 重算体积与 bbox 一致）；螺纹/头型（Helix+Sweep 与 faijs 扫掠牙型不等价）保留已登记 computed（参考对拍通过：M6 无螺纹光杆体积 565.487、bbox 一致） |
| `import_brep` | 资产字节由 JS 读入 → `Part::Feature` + Shape | imported | 已实现（`imported`）；缺 asset 显式 gap；节点名/依赖/下游链接保留 |
| `import_step` | **JS 侧 STEP 解析器** → `Part::Feature`；JS 侧无解析能力 → gap | imported / gap | 已实施（Phase 3）：转换期由 faijs JS 侧 `cad.import_step`（occt-wasm STEP 解析）读入 `assets` 中的 `.step/.stp` 字节 → `Part::Feature` + Shape 缓存，notes 标 `imported:import_step` / `asset:<path>`；资产解析按完整路径、basename、去扩展名匹配；缺资产 → `import_step-asset-missing` 显式 gap；运行时**不调用** FreeCAD `Import.insert` |
| `fromMesh` | JS 侧网格→BRep（faijs 内核能力）→ `Part::Feature`；无能力 → gap | gap | 已评估（Phase 3）：faijs 核心 `cad.fromMesh` 只接受独立网格包 `@faicad/faijs-mesh` 产出的 `MeshShape`（`cad_mesh` 命名空间）；当前运行时未提供该命名空间，JS 侧无 MeshShape 来源 → 转换期回退显式 gap `fromMesh-requires-cad-mesh`；**不调用** FreeCAD `MeshPart` |

### 4.7 结构、参数与外观

| op | 目标对象 | 处置 | 说明 / 状态 |
| --- | --- | --- | --- |
| `param` / `VarSet` | `App::VarSet` 浮点属性 + `ExpressionEngine` 提升 | datum | 已实现 |
| 基准（datum 引用） | `App::Line` / `App::Plane` / `App::Point`（Role 值） | datum | 已实现；表达式用 builtin `Placement`/`face` 作用域 |
| `bboxMin` / `bboxMax` 等查询 | 无文档对象 | non-modeling | 转换期求值 |
| `memberColors` | 每个成员对象的 ViewProvider（`GuiDocument.xml`） | non-modeling | 需要完整成员对象，不能塌缩成 Compound |
| `setColor` / `setOpacity` / `setAppearance` / `setMaterial` | `GuiDocument.xml` `ShapeColor`/`Transparency`/`ShapeAppearance`；对象级 `ShapeMaterial` 属性按 Phase 0 样板 | non-modeling | 已实现；账本记 `non-modeling`；headless 无法写的属性走 GuiDocument.xml |
| `setFaceColor` / `setFaceMaterial` | 面签名 → FreeCAD face 索引 → `ShapeAppearance`/GuiDocument | gap | 当前显式 gap `appearance-face-color-unsupported`：FreeCAD `ShapeAppearance` 为 `App::PropertyMaterialList` + 独立二进制附件（非简单 GuiDocument XML）；对象级 `setColor`/`setOpacity`/`setMaterial` 已实现 |
| `setName` / `setLabel` / `setVisible` | 节点名 / `Label` / `Visibility` | non-modeling | 已实现；改名同步更新引用 |

---

## 5. 处置分类、覆盖率与门禁

### 5.1 处置分类

| disposition | 含义 | 计入原生覆盖 |
| --- | --- | --- |
| `native` | 单 FreeCAD 原生对象直接表达；可参数重算 | 是 |
| `composed` | 多个原生对象 + 链接表达（含容器 `group`/`assembly`）；可参数重算 | 是 |
| `rebuilt` | 原生对象能装下但语义重建（Sketch 无/丢约束、装配 `Placement` 烘焙） | 否（单列统计） |
| `computed` | 转换期 faijs 内核按 op 语义算出结果：写回原生对象属性（`do_assemble`）或无对应对象类型时写已登记 `Part::Feature` 载体（op 级结果 + Shape 缓存 + notes）；不声称可参数重算 | 否（单列统计） |
| `imported` | 外部 BREP/STEP/网格由 JS 侧读入写入自带对象 | 否（单列统计） |
| `datum` | `App::VarSet`、基准等结构/参数载体 | 否（结构对象） |
| `gap` | 无法静态判定或无正确表达，**拒绝发货**（CLI 非 0、不写 .FCStd） | — |
| `non-modeling` | 查询、外观方法等不产生几何对象的语句 | — |

- **建模语句数**（覆盖率分母）唯一定义：账本 `entries` 中 `disposition ∈ {native, composed, rebuilt, computed, imported, gap}` 的条目数，按 `statementId` 去重（多输出 op 计 1 条）；`datum` 与 `non-modeling` 不计入。已实现于 `coverage.ts`。
- 覆盖率只有一个公式：**原生参数化覆盖率 = (`native` + `composed` 语句数) / 建模语句数**；`rebuilt` / `computed` / `imported` 各自单列。任何报告、测试、门禁都引用这一张表，不得另立口径。
- 旧 `frozen` 字段读入兼容时映射为 `computed` 并在 notes 标 `legacy-raw-frozen`；带该 notes 的条目**不并入** `computed` 计数（报告单列 `legacy-frozen`），只用于读旧账本；新转换不得再产生 `raw-brep-freeze` 这一 reason。
- 旧 `--allow-frozen`（任意未映射 op 通用降级）：**已删除**。正式路径中「哪些 op 允许 `computed`」由 `plan.ts` 的 `REGISTERED_COMPUTED_CALLEES` + §4 逐 op 登记，未登记 op 显式 gap——不存在通用冻结兜底开关。

### 5.2 运行时门禁（转换器内置，每次转换都跑）

1. **模板 schema 校验**（已实现 `schema.ts` + `convert.ts` + `enums.generated.ts`）：发射的每个 `type`、属性名、属性形态（tag/type）、扩展类型必须在 `OBJECT_SCHEMA` 中；`App::PropertyEnumeration` 索引必须落在 FreeCAD 1.1.4 夹具枚举表 `FC_ENUMS` 的合法范围内；未登记/越界即抛错（编程错误，不是 gap）。
2. **确定性**（已实现）：同输入 → 字节级相同输出（UUID 固定、`CreationDate`/`LastModifiedDate` 默认固定常量 `xml.ts DEFAULT_CREATED`、zip 顺序固定）；测试断言两次转换字节一致（FREECADCMD 屏蔽下）。
3. **静态自检**（已实现 `selfcheck.ts`，纯 TS）：`Document.xml` 可解析、对象数/类型一致、所有链接目标存在、Sketch 几何/约束数与模型一致、Shape 缓存 `.brp` 与 `FilletEdges` 成员存在且非空/长度正确。
4. **运行时独立性回归**：测试扫描运行时模块源码，禁止 `child_process`/`freecadcmd`/`verifyWithFreeCad`/内嵌 Python 生成，`convert.ts` 不得 import `verify.ts` 或 `node:fs`（已实现）；`FREECADCMD`/`PATH` 屏蔽环境跑代表用例转换全过 + golden SHA-256 门禁（已实现并通过）。
5. **`computed` 结果一致性**：`computed` 节点写入属性/Shape 的结果即 faijs 内核事实（同 op 同输入，转换期自检）；`Part::Feature` 载体必须带 Shape 缓存与 op 语义 notes（已实现）。

### 5.3 开发期门禁（`freecadcmd`，仅 dev；不绿不进提交）

6. **模板/夹具一致性**：每个模板必须与 `scripts/dev/fcstd-fixtures.py` 让 FreeCAD 生成的真实对象语义一致（对象类型、属性名/类型、枚举拼写、二进制成员格式）；新增模板必须附夹具测试。
7. **全量重算校验（真实 FreeCAD 1.1.4）**：`verifyWithFreeCad` 对现有用例在 FreeCAD 打开→`recompute()`→逐对象比对参数与几何：
   - `native` / `composed` / `rebuilt`：打开 → `touch()` → `recompute()`，逐对象与 faijs 期望几何按**等价判据**比较：体积、表面积、bbox、质心、惯性矩在容差内一致；不得只用体积+bbox 作唯一判据。
   - `computed` / `imported` 载体：`recompute()` 后 Shape 与 faijs 期望一致（缓存即结果，Part::Feature 无参数可改）；参数与 notes 齐备。
8. **op 级参考宏对拍**：每个 `computed` op 在 `scripts/dev/faijs-op-ref.py` 有 FreeCAD Python API（`Part.*` / `OCC.Core.*`）参考实现，dev 测试断言 faijs 内核结果与参考结果按几何不变量一致；参考宏不存在或不一致 → 该 op 不得登记。**当前进度**：框架已建；已加 `FAIJS_OP_REF_JOB` JSON 作业模式（支持多输入 `inputs`、`__measure` 读 faijs 导出 BREP 量不变量）与 dev 对拍测试：`copy`、`reverseShape`、`unifySameDomain`、`wireFromEdges`、`faceFromWire`、`solidFromFaces`、`sew`、`sewAndSolidify`、`edge`、`circleArc`、`ellipseEdge`、`ellipseArc`、`tangentArc`、`sectionByPlane`、`split`、`interpolateSurface`、`defeature`、`draft`、`draftPrism`、`loftAdvanced`、`sweepRaw`、`fai_drill`、`fai_drill_tapper`、`svgExtrude`、`dxfExtrude`、`screw`、`thicken`（非草图面源）的 faijs 结果与 FreeCAD 参考实现体积/表面积/长度/bbox 一致（bbox 容差 0.01mm、长度相对 0.5%；faijs occt-wasm 椭圆边为近似边：bbox 偏差 ~5e-4、周长偏差 0.13%）（`Part.Shape().importBrep` 读 faijs BREP；FreeCAD `CenterOfMass` 对导入 BREP 不可靠，故未纳入判据）；`REGISTERED_COMPUTED_CALLEES` 全部成员均已对拍通过；对拍未过或载体不匹配已移出登记并回退显式 gap：`removeHolesFromFace`（面积 300 vs 400）、`approximatePoints`（ymax 5.13 vs 7.81）、`interpolateWithTangents`（ymax 5.00 vs 5.26）、`text`（体积 23.9885 vs 23.9637）、`halfSpace`（无界实体无有限不变量，独立使用保留显式 gap；作为布尔工具需虚拟操作数展开，不在 Phase 1/2 登记范围）、`fai_split` 与 `splitByPlane`（双输出与单输出 computed 载体不匹配）。
9. **（S-A 废除）内嵌 Python 可执行性门禁**：不再适用；改由 7、8 覆盖。
10. **CLI 端到端**：单文件/批量/`--params`/`--lift-body`/`--assets`/`--report`/gap 拒绝；产物无临时文件泄漏。
11. **版本基线**：模板与校验锁定 FreeCAD 1.1.4；对其它 FreeCAD 版本不承诺一致性。

---

## 6. 选择器与元素名稳定性

1. 选择器在**转换期**解析：freecadcmd 打开产物 → `Shape` 上按 faijs 事实记录的几何签名（面法向/面积/质心/边缘/尺寸）匹配，得到稳定的 `FaceN`/`EdgeN`；同签名多解/零解显式 gap。
2. 写入属性：`FaceNumber`/`EdgeNumber` 等原生属性，或 `Part::PropertyFilletEdges` 二进制成员 `(edge, r1, r2)`。
3. 已实测：原生 `Part::Box` 边枚举顺序与 FreeCAD 1.1.4 一致。
4. 未来面/边签名匹配由 faijs facts 给出，不能依赖字母序；序号与 FreeCAD 侧一致性的保证来自开发期重算校验与夹具。
5. 草图内约束引用：`Constraints` 内几何索引按 §3.1 映射；`ArcAngle` 过滤记账。
6. 对 `PartDesign::Body` 岛内特征，子元素名取岛内前序特征的元素名（`Base=(prevFeature,['FaceN'])`）；Phase 1 用 dev 样板重算验证引用有效。

---

## 7. 实施阶段（S-A）

> 当前进度：**Phase 0 / Phase 1 / Phase 2 / Phase 4 均已完成；Phase 3 已完成 `import_step`（其余为可选项）**。Phase 0：v6 文档、IR 词表、`composed` 分类、`computed`/`imported`、删除 `--allow-frozen`、`schema.ts` + 枚举白名单、`selfcheck.ts` 脱离 `child_process`、`coverage.ts` 唯一定义、夹具/生成脚本、FREECADCMD 屏蔽确定性测试。Phase 1：`filletVariable`/`clone`/`thicken`/`offset2d`/`draft`/`fai_drill`/`fai_drill_tapper`/`screw`（光杆）等原生或原生组合映射，夹具扩展至 38 种模板类型并登记 `LinkSubList` 与 `Part::DatumPlane/DatumLine`；评估保留项（`App::Part`、Transform 节点、`PartDesign::Hole` 全规格、`text`/`svgExtrude`/`dxfExtrude` 升级）均在 §4 与 Phase 1 说明中给出最终结论（保留现有原生/组合/显式 gap 策略）。Phase 2：全部 `REGISTERED_COMPUTED_CALLEES` 参考宏对拍通过、未过/载体不匹配项回退显式 gap、所有 computed 载体含 Shape 缓存与完整 notes、多输出静态判定 gap 测试补齐。Phase 3：`import_step` 由 faijs JS 侧解析 STEP → `imported` `Part::Feature`（资产表支持 `.step/.stp`，缺资产显式 gap）；`fromMesh` 因缺少 `@faicad/faijs-mesh` 的 `cad_mesh` 运行时显式 gap；其余可选项评估后保留已对拍 computed / 现有 composed / 显式 gap。

### Phase 0：模板 schema / 静态自检 / 覆盖率 / 运行时独立性（已完成）

- 已实施：`schema.ts`（类型/属性/属性形态/扩展/enum 索引校验，全量测试通过）；`templates/enums.generated.ts`（FreeCAD 1.1.4 夹具枚举表）；`test/fixtures/fcstd/property-schema.json` + `templates.FCStd`（38 种模板类型事实）；`scripts/dev/fcstd-fixtures.py`；`scripts/dev/gen-fcstd-enums.mjs`；`scripts/dev/faijs-op-ref.py`（32 个参考宏自检）；`selfcheck.ts`（纯 TS 静态自检，`verify.ts` 仅保留 dev FreeCAD 部分并 re-export）；`coverage.ts`（唯一覆盖率公式与计数）；`plan.ts`（`composed`、`computed`、`imported`、`REGISTERED_COMPUTED_CALLEES`、删除 `allowFrozen` 与 catch 中的 frozen 降级）；`xml.ts` 默认创建/修改时间固定常量（确定性修复）；`cli.ts`（删除 `--allow-frozen`，输出覆盖率）；测试更新与新增（computed 载体、copy 独立快照、schema 门禁与枚举越界、FREECADCMD 屏蔽 + 字节级确定性、夹具与参考宏自检）。
- 已删除：`--allow-frozen` 通用冻结兜底。
- 已完成：参考宏几何对拍测试覆盖全部登记 computed op；Phase 1 新类型的 FreeCAD 样板与 schema 登记（`LinkSubList`、`Part::DatumPlane/DatumLine`、`Part::Plane`、`PartDesign::Draft`、`Part::Offset2D` 枚举、外观属性经 GuiDocument 发射）。

### Phase 1：补齐原生对象映射（扩覆盖率）

- 已完成：`filletVariable` → `Part::Fillet`（native，单边线性 `r1→r2`，`Edges` 二进制 `(edge, r1, r2)`；FreeCAD 重算测试通过）。
- 已完成：`clone` → `App::Link`（composed，`App::PropertyXLink` + `LinkExtension`，`LinkTransform=True`；FreeCAD 重算测试通过）。
- 已完成：schema 与 FreeCAD 1.1.4 夹具一致性测试（属性名/属性类型/枚举白名单与 `test/fixtures/fcstd/property-schema.json` 对齐）。
- 已完成：`thicken`（平面草图面）→ `Part::Extrusion`（native，正/负厚度；测试通过）。
- 已完成：`offset2d`（单闭合轮廓草图）→ `Part::Offset2D`（native，`Mode=1 'Pipe'`，`Join` 三值；测试通过）。
- 已完成：`fai_drill` 简单光孔（`simple`，无 `face`/`upTo`/`thread`/`tolerance`）与 `fai_drill_tapper`（可解析 `drill` 标注串，通孔/盲孔）→ `Part::Cylinder` + `Part::Cut`（composed，FreeCAD 重算通过）；复杂孔型保留 computed 兜底。
- 已完成：`draft` 单面拔模 → `Part::Plane` + `PartDesign::Body` + `PartDesign::FeatureBase` + `PartDesign::Draft`（composed，FreeCAD 重算通过）；多面/角度数组等保持 computed 兜底。
- 已完成：`PartDesign::Body` 岛原生特征由 `draft` → `Part::Plane` + `PartDesign::Body` + `PartDesign::FeatureBase` + `PartDesign::Draft` 落地；其余建模特征（`extrude`/`pocket`/`fillet`/`chamfer`/`shell`/布尔等）保持同语义原生 `Part::*` 对象，不强行包 Body 岛。
- 已完成：`fai_drill` / `fai_drill_tapper` 以 `Part::Cylinder` + `Part::Cut` composed 覆盖可解析规格（简单光孔、通孔/盲孔、方向、攻丝底孔），其余孔型 computed 兜底；`PartDesign::Hole` 全规格原生模板经评估不需要（需 Sketch profile 且与现有组合等价），留作 Phase 3 可选升级。
- 已完成：`App::Part` 经评估不采用（无 `Shape` 属性，不能承载下游几何），`group`/`assembly` 保持 `Part::Compound`；夹具/schema 已登记 `App::Part` 类型备查。
- 已完成：`mirrorJoin` / pattern 保持 `Part::Mirroring` / `Part::MultiFuse` / `Part::Compound` + 显式 Placement，`Transform` 节点经评估不引入；`PartDesign::Mirrored/LinearPattern/PolarPattern/MultiTransform` 经评估不适用 op 级形状数组语义（需 Body 岛特征树），不采用。
- 已完成：`text` 经参考对拍不一致按规则保留显式 gap（不运行时调用 FreeCAD `ShapeString`）；`svgExtrude`/`dxfExtrude` 保留已对拍 computed 载体（避免重复解析 SVG/DXF/font 带来静态不可保证的等价性）；`screw` 无螺纹无头光杆升级为原生 `Part::Cylinder`，螺纹/头型保留 computed（Helix+Sweep 与 faijs 扫掠牙型不等价）。
- 已完成：扩展夹具与 schema（`LinkSub`/`LinkSubList`、枚举值、`Part::DatumPlane`/`Part::DatumLine`、外观属性 GuiDocument 发射）；夹具 38 种模板类型。
- 验收（已完成）：这些 op 在 dev FreeCAD 重算校验通过；新增测试；覆盖率按 `coverage.ts` 报告更新。

### Phase 2：`computed` 登记 op 的 dev 参考对拍与载体固化

- 已完成：`scripts/dev/faijs-op-ref.py` 支持 `FAIJS_OP_REF_JOB` JSON 作业（输入 BREP → 参考宏或 `__measure` → 输出体积/表面积/bbox；支持 `inputs` 多输入）；新增对拍测试覆盖 `copy`、`reverseShape`、`unifySameDomain`、`wireFromEdges`、`faceFromWire`、`solidFromFaces`、`sew`、`sewAndSolidify`、`edge`、`circleArc`、`ellipseEdge`、`ellipseArc`、`tangentArc`、`sectionByPlane`、`split`、`surface`、`defeature`、`draft`、`draftPrism`、`loftAdvanced`、`sweepRaw`、`fai_drill`、`fai_drill_tapper`、`svgExtrude`、`dxfExtrude`、`screw`、`thicken`（faijs 导出 BREP 与 FreeCAD 参考实现体积/表面积/长度/bbox 一致）。
- 已完成：`REGISTERED_COMPUTED_CALLEES` 全部成员的参考宏与对拍（faijs 导出 BREP 与 FreeCAD 参考实现体积/表面积/长度/bbox 一致）；未过对拍或载体不匹配的 op 已移出登记回退 gap：`removeHolesFromFace`、`text`、`halfSpace`、`fai_split`、`splitByPlane`。
- 已完成：每个 computed op 的 Shape 缓存与 notes 固化（`op-level-computed:<op>`、`op-algorithm:faijs-kernel`、`snapshot-no-link`、`source-statement:<id>`）；新增 `split` computed 载体校验测试与 `splitByPlane`/`fai_split` 多输出静态判定 gap 测试。
- 已完成：`computed` 节点不进入「改参数重算」断言，只验载体可读、`recompute()` 后几何与 faijs 期望一致（`split` 等对拍/载体测试均按此验证）。

### Phase 3：前端与载体的剩余 op

- 已完成：`import_step`（Phase 3）——扩展资产解析器支持 `resolveFile`（按路径/basename/去扩展名匹配），CLI `--assets` 支持 `.step/.stp`；`plan.ts` 将 `import_step` 输出为 `imported` 的 `Part::Feature` + Shape 缓存并固化 notes；缺资产回退显式 gap `import_step-asset-missing`；新增静态 STEP 夹具与单测/CLI 测试，FreeCAD 重算体积一致（6000）。
- 已评估（保留现状）：`fromMesh` 依赖 `@faicad/faijs-mesh` 的 `MeshShape`，当前运行时无 `cad_mesh` 命名空间 → 显式 gap `fromMesh-requires-cad-mesh`（新增测试）；`svgExtrude`/`dxfExtrude` 保留已对拍 computed（升级原生 Sketch+Extrusion 需重复实现 SVG/DXF 解析、缩放/居中/孔洞与 placement，风险大于收益）；`fai_drill` 全规格保留现有 `Part::Cylinder`+`Part::Cut` composed 与 computed 兜底（`PartDesign::Hole` 需 Sketch profile 且与现有组合等价）；`text` 保留显式 gap（字形离散口径差异 + ShapeString 外部字体依赖）；`screw` 保留光杆 native / 螺纹头型 computed（Helix+Sweep 与 faijs 扫掠牙型不等价）。
- 无法接入 JS 侧能力的 op 保持显式 gap，不调用 FreeCAD，不 freeze BREP。

### Phase 4：全量收口

- 全量 `to-fcstd.test.ts`、CLI 批量、语料 roundtrip、残差定位；报告输出每 op 覆盖率、`native/composed/rebuilt/computed/imported/gap` 分布、FreeCAD 重算一致率（dev 指标）。
- 已完成（Phase 4 收口）：R1 屏蔽 `FREECADCMD`/`PATH` 的 6 用例 golden SHA-256 门禁；ZIP 固定 mtime 确定性修复；CLI 单文件 `--params`/`--report`/`--assets`、批量 `--out-dir` 与 gap 拒绝测试；CLI 报告增强（`coverage.byCallee` 每 op 覆盖率、`verify` 结果与 `freecadConsistencyRate` 重算一致率、批量汇总一致率）；`--params` 参数特化贯通前端参数环境、rehearsal 几何与导出（修复参数覆盖后几何仍按默认值求值的问题）；`scripts/to-fcstd-roundtrip.mjs` 切到 S-A 口径（默认 `fixtures/library`、无 `--allow-frozen`/frozen 统计，输出处置分布、每 op 覆盖率与 `residuals` 残差定位），前 8 个语料冒烟 8/8 consistent（修正 `verifyWithFreeCad` bbox 容差 0.05mm 以覆盖三角化网格与 FreeCAD optimalBoundingBox 在圆角曲面上的 ~0.033mm 口径差，体积仍按相对容差校验）。
- 保留说明：全量 93 个 `fixtures/library` 语料 roundtrip 不纳入单测门禁（需 build + 真实 FreeCAD，作为 dev 回归脚本按需运行）；脚本支持 `--offset`/`--limit` 分片，避免单次超时。
- 语料残差定位与处理（前 16 个分两片）：1–8 全部 8/8 consistent；9–16 中 010、012 consistent（2/8），016 转为显式 gap，5 个仍为源 FCStd→faijs 拒绝（`009 sketch-open-chain-broken`、`011 chamfer-edge-lineage-unresolvable`、`013 fillet-edge-lineage-unresolvable`、`014 sketch-projected-no-closed-loop`、`015 fillet-edge-lineage-unresolvable`）。本轮修复的转换器缺陷：
  - `contoursToCanonicalGeoms` 之前忽略 `centerStartEndArc.direction`（`cw`/`ccw`/`short`/`long`）并把 `centerSweepArc.sweepAngle` 按无符号处理，导致 016 圆孔/拱形草图在 FreeCAD 重算后无面；现按 direction 与有符号扫角正确映射，新增 CW 圆孔 FreeCAD 重算测试；
  - `shapeMetrics` 对带 BREP 句柄的形状改用 OCCT 精确体积与 `BRepBndLib` 包围盒（同 FreeCAD 同源的精确度量）；`verifyWithFreeCad` 的 bbox 使用 `optimalBoundingBox(False)` 与纯几何口径一致，避免默认三角化外扩；
  - `rehearse` 记录 `BRepCheck` 无效形状，`convert.ts` 对非 import/compound 的无效 op 结果显式 gap（`invalid-shape:<var>`），杜绝把 occt-wasm 退化布尔结果写成 Shape 缓存发货；016 的 `pcut_1` 即被该门禁拦为 `invalid-shape:Part__Feature009__pcut_1`（根因是 occt-wasm 布尔在共面工具端退化，FreeCAD 原生 Part::Cut 重算结果正确，但按静态门禁不发货）；
  - 010 的退化 `Part::Extrusion`（Base 草图可证开放、带冻结 Shape）改走 `shape-asset` 不走 `cad.extrude`；`createSketch({as:'wire'})` 支持发射原生 `Sketcher::SketchObject`，`Part::Extrusion.Base` 纳入闭合 profile 引用判定（带冻结 Shape 的开放草图不再强制烘焙），010 恢复 consistent。
  - 016 原 imported BREP 开壳体积口径问题随精确度量修复；当前 016 剩余问题为上游 faijs（occt-wasm）布尔退化，已按铁律显式 gap 不发货。
- 2026-12-21 P0/P1 收口（与 [2026-12-21 进度文档](./2026-12-21-faijs-to-fcstd-progress.md) 同步）：
  - 全量 `fixtures/library` 93 个 FCStd roundtrip 已完成，93/93 有明确状态：consistent 29、显式 gap 4、fcstd-convert-failed 40、to-fcstd-failed 4、verify-failed 8、run-timeout 8（单文件 150s 预算；050/063/064/083/092/093/097/099 待后续性能定位）。前 16 个最终 8/16 consistent（001–004、007–010），旧记录 10/16 已按最终报告更正。
  - `to-fcstd.test.ts` 整跑 106/106 通过（188.85s，无超时）；feature-translate/codegen/sketch-contour 共 228/228 通过。
  - 本轮修复：`src/to-fcstd/modules.ts` 静态打包本地相对 import（多模块 `.fai.js` 容器 001/002/007 等恢复可转换，001 恢复 consistent）；`plan.ts` 支持对象形基本体（0.52 `pnt` → `Placement`，026 恢复 consistent）；`codegen.ts` G1-open 分支补 `openSketchNames.add(name)`（009 恢复 consistent）；`convert.ts` 对带非零内部 Locations 的局部化 BREP 显式不写 Shape 缓存（记 note），`projectionUnsafe` 保留求解轮廓走 A5 `cad.profile` 回退、不写 `sketchInputs`。
  - faijs 0.52 弧度契约升级：`@faicad/faijs` 升至 `^0.52.0`；`codegen.ts`/`emit-rehearsal.ts`/p2r4a/c 不再发射 `n * RADIAN`，改 `RADIAN(n)`；`feature-translate.ts` 基本体 `at` → `pnt`；`wedge` 采用 `angleRad`/`angleDeg` 双输入互斥；装配关节采用 `minRad`/`maxRad`/`valueRad` + `drive: DEGREE(90)`；补充双输入与旧字段显式拒绝测试。
  - 前 16 个永久 gap 决议：011（Body-less PartDesign 累积链单步边 lineage 不可静态重建）、013（loose-chain cumulative intermediate node，G3-2e 不可重放）、015（frozen edge degenerate，vertex count 1）按铁律保留显式 gap、不冻结 BREP；014 `sketch-projected-no-closed-loop` 保留显式 gap；016 继续跟踪上游 occt-wasm 布尔退化（`invalid-shape` 静态门禁拦截）。005/006/012 为 FreeCAD 重算阶段源 sketch/frozen 依赖 invalid 的显式 verify-failed 残差。

### 不做的事

- 不写 FreeCAD Python builder 作为运行时发射路径；不要求安装 `faijs_ops` add-on 或任何需预装的外部模块；不往用户 Macro 目录或 Mod 目录写文件；不生成或执行 FCStd 内嵌 Python；不在运行时调用 `freecadcmd`/FreeCAD Python API；不做任意未映射 op → `Part::Feature` + 导出 BREP 的通用冻结兜底。

---

## 8. 风险与处置

1. **双内核几何一致性**：faijs（occt-wasm）与 FreeCAD 自带 OCCT 可能合法不同。处理：每个 computed op 有 dev 参考宏对拍（§5.3-8 已完成）；几何只比不变量、超差显式失败并修映射，运行时静默切换禁止。
2. **S-A 下 `computed` 无参数重算**：原 `scripted` op 改为一次性快照；上游改参数不会自动更新该节点。处理：账本明确 `computed`、单列统计不冒充原生覆盖；用户可改原生对象参数的仍走 native/composed；Phase 1/3 尽量把 op 升级为原生或组合。
3. **`Part::Feature` 载体边界被滥用**：只允许 `REGISTERED_COMPUTED_CALLEES` 登记的 op + faijs 事实存在单输出 BREP 时启用；其余默认 gap；review 时逐条对照 §4。`copy` 不得改回 `App::Link`。
4. **模板工程量**：每个新复杂对象类型都要 dev 样板 + 夹具测试；Phase 0 把「生成样板→提取模板→差异比对」脚本化，降低边际成本。
5. **选择器歧义 / 元素名漂移**：转换期解析 + 显式 gap；dev 重算校验兜底（§6）。
6. **JS 内核能力是硬边界**：`computed` 的 op 级结果依赖 faijs JS 内核能算出；算不了的 op 显式 gap，不得借道运行时 FreeCAD、不得退回 brep 冻结。

---

## 9. 验收标准（对应 R1–R6）

| 需求 | 验收 | 现状 |
| --- | --- | --- |
| R1 运行时零 FreeCAD 依赖 | 测试屏蔽 `freecadcmd` 跑转换全过 + golden hash；源码扫描无 `child_process`/`freecadcmd`/`verify.ts` 引用 | 源码扫描 + 屏蔽 `FREECADCMD`/`PATH` 的 6 用例 golden SHA-256 已实现并通过 |
| R2 FreeCAD 仅 dev | `freecadcmd` 仅出现在 `scripts/dev/*`、`verify.ts` 与 dev 测试 | 已满足 |
| R3 原生 FCStd | FreeCAD 1.1.4 打开→重算→几何与 faijs 期望一致；`Document.xml` 校验通过 | 106 项测试（含 arc direction / wire sketch / import_step / fromMesh gap / CLI 报告 / 参数特化 / 对象形基本体 / 本地模块打包 / place 缓存 / wedge 双输入 / 旧关节字段拒绝）；全量 93 语料 roundtrip：29 consistent、4 显式 gap、40 源转换失败、4 to-fcstd 预演失败、8 verify-failed、8 run-timeout（详见 2026-12-21 进度文档） |
| R4 不装 Mod、不依赖内嵌执行 | 产物无 `.py`/代理对象、不写用户目录；不安装 Mod | 已满足（S-A） |
| R5 禁 BREP 冻结 | 未登记 op 必 gap；`Part::Feature` 只出现在登记 computed/imported 且带 op 语义 notes；`--allow-frozen` 已删除 | 已满足 |
| R6 op 层全量解决 | 每个 op 在 §4 有静态处置且符合判定顺序；computed 有渲染对拍 | §4 已定稿；Phase 2 dev 对拍已完成（未过登记项已回退 gap） |