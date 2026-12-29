# P1-5 拓扑选边能力与 `Surface::Filling` 参数化：四级实施规格

> 日期：2026-12-29（按「拓扑选择为主链路」重排）
> 范围：`faijs-freecad` 的 LinkSub 拓扑选边阻塞，以及 P1-5 `Surface::Filling` 参数化替换 `cad.import_brep` 的后续工作。
>
> **核心判断**：要解决的问题首先是**按 FreeCAD `EdgeN` / `FaceN` / `VertexN` 稳定选出一条或几条子形状**，把选出的边交给**已经存在的算子**（`cad.fillet` / `cad.chamfer` / `cad.fillSurface`）。算子本身已实现，不需要重建内核能力；真正缺的只是脚本面的静态子形状入口，以及「编号与 FreeCAD 一致」的转换期证明。
>
> 本文是可直接交给开发执行的规格文档，不包含代码改动；实现完成后按仓库规范与代码同提交。

---

## 0. 四级优先级总览

| 级别 | 目标 | 交付物 | 前置 |
|---|---|---|---|
| **P0** | 脚本面子形状入口 | faijs 新增 `cad.edgeN/faceN/vertexN` + 测试 + 发版；转换器静态编号可证明性规则 | 无，**独立可交付** |
| **P1** | 选边接入倒角/圆角 | 对编号可静态证明的 L3′ 目标，发射 `cad.fillet/cad.chamfer(..., { edges: [cad.edgeN(...)] })`；排练门 + 回退 | P0 |
| **P2** | `Surface::Filling` 参数化 | FreeCAD 属性全量映射到 `cad.fillSurface`；排练门 + FreeCAD v2 复核 | P0（不依赖 P1）；**能过门依赖 P3 判据升级**（§4.1 修订） |
| **P3** | 跨内核差异归因与几何恒等判据（独立工程线） | 对齐调用方式与序列化参数；以结构化几何恒等证据替代 GProp 标量门槛；归因成立后再开 `crossKernelPolicy` | 与 P0/P1 **并行可启动**，不阻塞 P2 首发 |

**关键次序理由**：P0/P1 解决的是通用选边问题，同时惠及 P1-5 与约 678 个因边血统不可静态解析而冻结的 `Fillet/Chamfer`；P2 是 `Surface::Filling` 的求解翻译；P3 是对跨内核数值差异的**主动归因与判据升级**——不是「差异不可解所以冻结」，也不是 P2 的前置。旧版规格把 P3 写成 P2 的前置、并把「抄保存态 B-spline 面」写成首选路径，属于主次倒置且实测不可行（见 §6.2）。

**统一命名与红线**：

- API 名称对齐 FreeCAD：`edgeN(shape, n): CurveShape`、`faceN(shape, n): SolidShape`、`vertexN(shape, n): Shape`，`n` 一律 **1 起始**、仅 `number` 参数、无字符串重载；含义严格是 FreeCAD 同名拓扑编号。
- **静态判定**：每个结果都在发射代码运行之前由转换期静态判定决定。禁止运行期 `try/catch`、重算、探测后再选路径。
- **不放宽、也不认命**：`GATE_TOLERANCE = 1e-8`、FreeCAD v2 judge（1e-5、`counts_equal`）均保持不变；同时**不得把未归因的跨内核差异当作「无法解决、永久冻结」的理由**——归因前保持 fail-closed 是发货保底，不是技术结论（见 §5）。
- **不回退**：任何以提高参数化率为名的改动，不得让已经能转换、能发货的样本变成不转换；任一对象静态择一落地 L1→L2→L3′，无 block 终态。
- **不新增 `cad.import_brep` 调用数**：P0–P3 的目标是减少冻结资产，任何样本的转换后 import 数必须 ≤ 转换前。
- **约束全量投影**：约束映射存在未实现项时，整对象回退 L3′ 并写明确 reason，不得静默丢弃后继续参数化。

---

## 1. 现状事实与数据（已核实）

### 1.1 `Surface::Filling` 语料结构

全量扫描 `fixtures/`（排除 `bench`）：**25 个 FCStd、97 个 `Surface::Filling` 对象**。此前严格归档/对象扫描覆盖 20 个产品、86 个对象，因此旧报告中出现 86；两处口径不同，不矛盾（保存态曲面类型实测 **97/97 = `Geom_BSplineSurface`**，旧 86/86 是同一批扫描）。

| 项目 | 数量 | 事实 |
|---|---:|---|
| `BoundaryEdges` 引用总数 | 376 | 全部为 `<LinkSubList count="N"><Link obj="..." sub="EdgeN"/></LinkSubList>`，无整对象/整 wire 引用 |
| `BoundaryFaces` 非空对象 | 21 | `App::PropertyStringList`，提供支撑面 `FaceN`，与 `BoundaryEdges` 平行 |
| `BoundaryOrder` 非零对象 | 14 | 观察值 `0`×333、`1`×4、`3`×39（无 `2`）；语义见 §4.2 |
| `UnboundEdges` 引用 / 含该属性对象 | 20 / 13 | 全部为 `EdgeN` |
| `UnboundFaces` 非空对象 | 2 | 支撑面约束 |
| `Points` 引用 / 含该属性对象 | 3 / 1（`qq/02`） | 全部为 `VertexN` |
| `InitialFace` 非空对象 | 6 | `App::PropertyLinkSub`，初值面字段 |
| 边界引用多目标对象 | 68 | 不假设所有边来自同一上游 shape；口径 = `BoundaryEdges` 与 `UnboundEdges` 的目标对象并集 > 1（仅 `BoundaryEdges` 口径为 62） |
| 保存态拓扑 | 97/97 | 单 face、单外环 wire、无内环；`surfaceData.kind === 'bspline'`；**均为裁剪面**（`uvBounds` 严格落在 knots 首尾内） |

上游引用目标覆盖草图对象、`Part::FeaturePython`、`Sweep`、`Compound`、`Surface::Filling`、`PartDesign::SubShapeBinder`、`Part::Extrusion` 等。所有 `Surface::Filling` 目前都以冻结 `.Shape.brp` 走 `shape-asset`（L3′）。

### 1.2 faijs 侧已有能力（已核实，不是推测）

- `packages/core/src/api/brep-topology.ts` 已实现并导出 `getEdges(shape): CurveShape[]`、`getFaces(shape): SolidShape[]`、`getSolids(shape): SolidShape[]`，内部调用 `getBrepApi().getSubShapes(handle, 'edge' | 'face' | 'solid')`，再用 `fromBrepCurve` / `fromBrep` 包装为空 mesh 的 Shape。
- `packages/core/src/api/index.ts` 有 `export * from './brep-topology'`，但 `packages/core/src/api/api-namespace.ts` 未挂载它们；脚本执行 `cad.getEdges(b)` 报 `E_UNKNOWN_MEMBER`。
- 脚本面已有 `cad.edges(shape)` / `cad.faces(shape)`，返回 `Selection`（查询/选择器临时值，不是 `Shape`），语义保持不变。
- `cad.edgeRef(shape, n)` / `cad.faceRef(shape, n)` 已存在，1 起始并注释对齐 `EdgeN/FaceN`；但返回持久拓扑引用 `TopoKey`，要求 Shape 有 `topoJournal`，**不是可建模的 `Shape`**。
- **`cad.fillet` / `cad.chamfer` 已支持直接接收 Edge Shape**。`packages/core/src/api/internal/resolve-edge-inputs.ts` 的 `resolveEdgeInputsToHandles` 对 `isShape(item)` 分支只校验 `kernel.shapeType(eh) === 'edge'` 且该句柄属于目标实体 `getSubShapes(targetHandle, 'edge')`，**不要求 `topoJournal`**。因此 `cad.edgeN` 一旦可用，选边喂给倒角/圆角即天然成立。
- `cad.fillSurface(boundary, options?)` 已存在：`boundary` 接受 `Shape | Array<Shape | { edge: Shape, supportFace?: Shape, continuity?: 'G0'|'G1'|'G2' }>`；`options` 支持 `degree/pointsOnCurve/iterations/tolerance2d/tolerance3d/toleranceAngular/toleranceCurvature/maxDegree/maxSegments/anisotropy/points`（`surface-face/index.ts:278`）。
- `cad.nurbsSurface(options)` 与 `cad.faceOnSurface(hostFace, wire)` 已存在，但**不能**用于还原 Filling 的保存态裁剪面（见 §6.2）。

### 1.3 当前 equivalence gate 与转换器侧事实

`src/equivalence-gate.ts`（`GATE_VERSION = 'equivalence-gate/1'`、`GATE_SCHEMA_VERSION = 1`）：

- `sensitivityOf()` 扫描源/候选所有面，出现 `bspline / nurbs / bezier / interpolation / offset` 即 `crossKernelSensitive: true`；
- 默认 `rejectCrossKernelSensitive !== false` 时在测量前直接 `FAIL` + `reason: cross-kernel-sensitive:surface:bspline`；
- `exactFastPath`（`kernel.isSame` 或 `toBREP` 文本相等）也必须 `!mergedSensitive.crossKernelSensitive` 才可把 `pass` 置真（`equivalence-gate.ts:756`）；
- 同核 gate 的 solid 通道比较体积/面积/尺寸/中心/质心（1e-8），surface 通道还要求 `topologyEqual`；面类型集合不一致也 fail；
- 最终接受由 `scripts/parity-judge-fc.py` v2 在 FreeCAD 1.1.4 裁决，阈值 1e-5、surface 通道 `counts_equal`；v2 已内置 `geomIdentity` / `geomIdentitySurf` 几何恒等见证通道（2026-12-27 引入，`scripts/parity-judge-fc.py:759-857`），用面集一一对应 + 双向表面采样距离 0 证明 GProp 体积差是参数化/序列化伪影，**不是放宽阈值**。

**跨内核差异的已有归因（说明黑名单只是 fail-closed 临时门槛，不是「不可解」结论）**：

- **调用方式/参数差异（已实锤）**：`2026-12-28-n4-compound-2d-residual.md:17-18` —— occt-wasm `toBREP` 用新版 `BRepTools::Write` 默认带三角化，faijs 运行期还写 `Polygon3D`；FreeCAD `optimalBoundingBox()` 默认 `useTriangulation=True`，同一几何纯读口径出现 0.1 级 bbox 漂移，而顶点/体积/面积/拓扑全等。
- **GProp 解析积分噪声**：`2026-12-25-library-036-dressup-pattern-cut.md:89-125` —— 同一份 `PartShape250.brp` 字节，FreeCAD `Part.read` 体积 6122.582649 vs occt-wasm `import_brep` 6116.404161（差 6.178 mm³），但两边三角化后均 ≈ 6114.41；`2026-12-27-geom-identity-and-ellipse-frame.md:24` 进一步实证同一几何不同 BREP 参数化（接缝相位）自身即可让 GProp 漂移 30~100 mm³。
- **真值通道自身偏置**：上述 036 案例中 FreeCAD 内存 6122.582649 → `exportStep` 再读 6112.317493（−10.265 mm³），说明差异不全在候选内核一侧。
- **结论**：两边同属 OCCT，差异来自编译参数、调用方式、序列化与积分容差，**原理上可定位、可对齐、可解决**。当前 `sensitivityOf()` 用 1e-8 的聚合标量（体积/面积/包围盒）做判据，无法区分「几何恒等 + 积分噪声」与「几何真不同」，因此 fail-closed 走 L3′；这是**判据选错了量**，见 §5 的升级路线。

转换器侧：

- `src/feature-translate.ts` 的 `PartDesign::Fillet` / `PartDesign::Chamfer` 分支当前发射 `edgeRefArgs(baseVar, mapped)`，受 `src/edge-remap.ts` 的静态边血统重映射约束，映射失败则 `frozenShapeFallback` 写 `*-edge-lineage-unresolvable`。
- `src/rebuild/rehearse-calls.ts` 的 `RehearseCallsInput` 没有 `crossKernelPolicy` 字段，排练门默认 `'reject'`。
- `src/to-fcstd/plan.ts` 的 `MODELING_CALLEES` / `REGISTERED_COMPUTED_CALLEES` 均无 `edgeN/faceN/vertexN/nurbsSurface/fillSurface`（有 `faceOnSurface`）。
- `src/archive-contract.ts`：`CONVERTER_VERSION = '0.36.0'`、`FAIJS_PACKAGE_VERSION = '0.54.1'`，被 `src/archive-contract.test.ts` 的同步断言校验。

---

## 2. P0：脚本面拓扑子形状入口（独立可交付）

### 2.1 faijs API 契约（`C:\my\Faicad\faijs`，faijs monorepo 兄弟目录）

新建 `packages/core/src/api/subshape.ts`：

```ts
/** 返回 shape 的第 n 条边（1 起始；n 与 FreeCAD 的 EdgeN 同序号）。 */
export function edgeN(shape: Shape, n: number): CurveShape
/** 返回 shape 的第 n 张面（1 起始；n 与 FreeCAD 的 FaceN 同序号）。 */
export function faceN(shape: Shape, n: number): SolidShape
/** 返回 shape 的第 n 个顶点（1 起始；n 与 FreeCAD 的 VertexN 同序号）。 */
export function vertexN(shape: Shape, n: number): Shape
```

行为定义（无歧义版本）：

1. `n` 必须是有限整数且 `>= 1`；否则抛 `E_SUBSHAPE_BAD_ORDINAL`。`n > count` 抛 `E_SUBSHAPE_OUT_OF_RANGE`，message 必须含 kind、请求 n、有效范围 `[1, count]`。
2. `shape` 必须携带 BREP 句柄（`brepOf(shape)` 有值）；否则抛 `E_SUBSHAPE_NO_BREP`。mesh-only Shape 明确拒绝，不退回 mesh 顶点表。
3. 实现：`const list = getBrepApi().getSubShapes(handle, kind); const sub = list[n - 1]`；`edge` 用 `fromBrepCurve(EMPTY_MESH, { solid: sub })` 包装，`face` 与 `vertex` 用 `fromBrep(EMPTY_MESH, { solid: sub })` 包装（`shape.ts:193-199` 的 `kindOfHandle` 会保留 `vertex` kind，无需另写 wrapper）。
4. 不复制几何、不改变 `orientation`、不释放子句柄；父 Shape 变量在脚本生命周期内保持存活。
5. 错误统一用 `faijsError(code, message, { hint })` 风格抛出（`FaijsError.code` 为开放字符串，无需新增封闭枚举）。
6. 不得改变现有 `cad.edges/cad.faces` 的 `Selection` 语义；`getEdges/getFaces/getSolids` 保持从 `@faicad/faijs/api` 导入的现状，不挂到 `cad`。

**必改文件**：新建 `packages/core/src/api/subshape.ts`；`packages/core/src/api/index.ts` 加具名导出 `export { edgeN, faceN, vertexN } from './subshape'`（与 `edgeRef/faceRef` 的具名导出行并列）；`packages/core/src/api/api-namespace.ts` 导入并挂载到 `cad`（与 `edgeRef/faceRef` 并列）；符号表/API 文档按仓库现有生成流程同步；新建 `packages/core/test/api/subshape.test.ts`。

### 2.2 P0 验收测试（faijs 侧）

- `cad.edgeN(box, 1)` 返回可用 Edge Shape，可传给 `cad.wireFromEdges([e])` 与 `cad.fillet(box, { edges: [e], radius })`；`cad.faceN(box, 1)` 可传给 `cad.fillSurface` 的 `supportFace`；`cad.vertexN(box, 1)` 的 `shape.kind === 'vertex'`。（实施说明：`wireFromEdges`/`fillet`/`vertex` kind 与错误码已在 `packages/core/test/api/subshape.test.ts` 实测；`fillSurface` 的 `supportFace` 传参未单测，留待 P2 同批覆盖。）
- `cad.edgeN(box, 0)` / `cad.edgeN(box, 1.5)` → `E_SUBSHAPE_BAD_ORDINAL`；`cad.edgeN(box, 999)` → `E_SUBSHAPE_OUT_OF_RANGE`；mesh-only Shape → `E_SUBSHAPE_NO_BREP`。
- 真实 FreeCAD `.brp` 测试：逐项比较 `edgeN(shape, i)` 与 FreeCAD `shape.Edges[i-1]` 的曲线类型、首末端点、长度（容差与仓库现有 parity 一致）；至少覆盖 1 号、中间号、末号及跨 wire 的边。（实施说明：现有 `.brp` 夹具 `boss-solid.brp` 为规则长方体，无跨 wire 特例；实测覆盖 1 号/中间号/末号 + 全量计数 faces 6 / edges 12 / vertices 8，与 FreeCAD 1.1.4 `Part.read` 真值逐项一致。跨 wire 特例待新增夹具后补测。）
- `cad.edgeN/faceN/vertexN` 均出现在脚本符号表；`cad.edges` 仍返回 Selection，原有负向测试保留。

### 2.3 转换器静态使用规格（P0 的转换器半边，P1/P2 共用）

新增任何 `edgeN/faceN/vertexN` 发射路径时，按以下确定性规则执行：

1. **Link 解析（按 XML 形态区分，不得统一按 `obj+sub` 解析）**：
   - `App::PropertyLinkSubList`（`BoundaryEdges`、`UnboundEdges`）：`<LinkSubList count="N"><Link obj="..." sub="EdgeN"/></LinkSubList>`，只接受 `obj + sub` 且 `sub` 匹配 `^(Edge|Face|Vertex)[1-9][0-9]*$`。
   - `App::PropertyLinkSub`（`InitialFace`）：`<LinkSub value="Sweep" count="1"><Sub value="Face6"/></LinkSub>`，对象名在 `value`、子名在 `<Sub value=...>`。
   - `App::PropertyStringList`（`BoundaryFaces`、`UnboundFaces`）：仅子名列表，支撑对象取自同序号 `BoundaryEdges[i].obj`（与 FreeCAD `src/Mod/Surface/App/FeatureFilling.cpp:addConstraints` 一致）。
   - 任何其他形态（空、复合 sub、非数字）→ 回退 L3′，reason `<feature>-unsupported-link-sub`。
2. **目标可引用性**：目标对象必须已在本对象之前生成为 faijs 变量（变量名走现有 `codegen` 命名）；缺失/循环引用 → 回退 `<feature>-missing-target`。
3. **编号可证明性（硬前置，静态判定）**：
   - **允许**：目标对象的发射结果是 `cad.import_brep` 直接导入**与该目标保存态完全相同的 `.brp` 资产字节**（L3′），且 Placement 处理不改变子形状枚举序。注意带非恒等 Placement 的目标，codegen 会发 `cad.place(import_brep(...))`，而 `cad.place` 走 `kernel.transform`（`BRepBuilderAPI_Transform`）；**不得默认信任「Placement 不改变枚举顺序」**，须做下一条的统一几何签名比对。
     - **实施口径（2026-12-29，P1 已落地）**：当前只接受**未被 `cad.place` 包装**的直接导入变量——即 `codegen.ts` 的 `isDirectImportVar(v)` 为真：`v` 是某对象 `cad.import_brep` 单语句结果变量（`results` 中该变量的最后一条 `disposition==='translated'` 且仅一条 `cad.import_brep` call），或属 `frozenCallOverrides`；`cad.place(import_brep(...))` 的结果变量不被视为直接导入，落回 `<feature>-target-ordinal-unproven`。带非恒等 Placement 目标的「几何签名序列比对」尚未实现，留待扩展。
   - **需证明后允许**：目标走 L1/L2 参数化。转换期比较「候选目标 `getSubShapes` 子形状几何签名序列」与「源目标 `.brp` 子形状几何签名序列」：数量一致、逐序号（曲线/曲面类型 + 端点/中心 + 长度/面积 + orientation）在 `GATE_TOLERANCE` 内一致才允许引用。
   - **禁止**：其他参数化布尔/特征链或未生成变量 → 回退 `<feature>-target-ordinal-unproven`。
4. **生成表达式**：`cad.edgeN(vTarget, N)` / `cad.faceN(vTarget, N)` / `cad.vertexN(vTarget, N)`；不在生成脚本里做 `try/catch`、运行期查表或 Selection 转换。
5. **排练门**：候选源码必须进入 `rehearseCalls`/`certifyEmission` 并与源对象 `.brp` 做 `evaluateHandlePair`；同核几何不一致（包括取错边序号）→ FAIL → 转换期静态回退并写 `gate-fail:<reason>`，不得进入产物。
6. **账本**：P0 本身不改变账本桶；使用 `edgeN` 的 P1/P2 路径按各自级别记账，回退记 `shape-asset` 及上述具体 reason。

---

## 3. P1：选边接入 `cad.fillet` / `cad.chamfer`

> 这一级直接对应「选一个或几个边倒角」：倒角/圆角算子已存在，只把选边入口从 `edgeRef` 扩展到 `edgeN`。

### 3.1 与现有 `edgeRef + edge-remap` 的分工（关键，不得混淆）

| 目标形态 | 选边方式 | 理由 |
|---|---|---|
| L3′ 冻结导入，或经 §2.3.3 几何签名序列证明一致的目标 | `cad.edgeN(vTarget, N)` | 固定 BRep 的 `getSubShapes` 枚举序与 FreeCAD `EdgeN` 可静态证明一致；`edgeN` 返回 Edge Shape，`resolveEdgeInputsToHandles` 直接接受，**无需 `topoJournal`** |
| 参数化重放链（Pad/Pocket/布尔等） | 保持现有 `edgeRef` + `src/edge-remap.ts` | `TopExp::MapShapes` 枚举序随构建史漂移，禁止直接 `edgeN(replayedPad, 16)` |
| 上述任一证明失败 | L3′ `frozenShapeFallback` | fail-closed，不静默猜测序号 |

**红线**：P1 **不是**用 `edgeN` 替换 `edgeRef` 来绕过 `edge-remap` 的漂移检测。不得放宽现有 `edge-remap` 的一一对应判据，也不得让原本 `ok:false` 的样本因为改用 `edgeN` 而变成未经验证的参数化发射。

### 3.2 发射形态与静态准入

对 `PartDesign::Fillet`（等半径、显式 `EdgeN` 列表、`Base` 目标满足 §2.3.3）：

```js
let Fillet = cad.fillet(vBase, { edges: [cad.edgeN(vBase, 17), cad.edgeN(vBase, 4)], radius: 5 });
```

对 `PartDesign::Chamfer`（`ChamferType = 0` Equal distance，同样前提）：

```js
let Chamfer = cad.chamfer(vBase, { edges: [cad.edgeN(vBase, 3)], type: 'equal', width: 2 });
```

静态准入清单（全部在转换期完成）：

1. `Base` 为 `App::PropertyLinkSub`，`sub` 全为 `EdgeN`；`FaceN` 选面、`UseAllEdges` 等既有不支持条件维持原回退 reason。
2. 目标 `vBase` 满足 §2.3.3 编号可证明性；否则保持既有 `fillet-edge-lineage-unresolvable` / `chamfer-edge-lineage-unresolvable` 回退，不 emit `edgeN`。
3. 与 `edge-remap` 的关系：若 `edgeRemaps.get(obj.name)` 存在且 `ok:false`，**仍然直接回退**；只有重放链证明成功或目标本身是编号可证的固定 BRep 时，才允许 `edgeN` 分支。（实施口径：`isDirectImportVar(baseVar)` 为真时直接走 `edgeN` 分支并**跳过** `edgeRemaps` 检查——`edgeRemaps` 只刻画「保存态对参数化重放链」的序号漂移，对直接导入的固定 BRep 目标不适用；`isDirectImportVar` 为假时原 `edgeRemaps`/`ok:false` 回退逻辑一律不变。`transformed-base`、`chained-dressup`、`chamfer-on-subtractive-base` 冻结门同样仅在 `!directImport` 时生效。）
4. 其他参数门禁（Chamfer `twoDistances`/`distanceAngle` 的单位与范围、Fillet 半径 >0、Body 链累积体替换链头语义等）完全沿用 `feature-translate.ts` 现有规则，不在 P1 变更。（实施补充：`codegen.ts` 的 G3-1 Body 累计链重定向必须跳过 `params.edges` 内含 `cad.edgeN(` 的 fillet/chamfer call——`edgeN` 选边锚定在 `Base` 变量自身的保存态 BREP 上，不得把 `inputs[0]` 与边基准改指 Body chain 头，否则序号失锚。）
5. 候选进入 `rehearseCalls`（同核 `GATE_TOLERANCE=1e-8` + FreeCAD v2 parity）；FAIL → 静态回退 L3′ 并写 `gate-fail:<reason>`。

### 3.3 P1 验收与覆盖预期

- 单测：`edgeN` 生成的 `cad.fillet/cad.chamfer` 语句在 `resolveEdgeInputsToHandles` 下通过；目标编号不可证明 → 回退；`edgeRemap.ok === false` → 仍回退；排练门取错边 → `gate-fail`。
- 真实样本：选 2–3 个含 `Base` 为 L3′ 导入的 `Fillet/Chamfer` 样本，确认 `cad.import_brep` 数不升、同核 roundtrip PASS、FreeCAD v2 MATCH。
- **覆盖预期要诚实**：语料中约 678 个冻结 Fillet/Chamfer 的多数 Base 是参数化链而非 L3′ 导入，P1 只收「目标编号可静态证明」的子集；不承诺一次解决全部 678 个。其余仍由 `edge-remap` 或上游 TopoRef 能力（P2 后续）覆盖。

---

## 4. P2：`Surface::Filling` → `cad.fillSurface` 全量属性映射

### 4.1 前提与总体规则

- 依赖 P0（`edgeN/faceN/vertexN` + §2.3）；不依赖 P1。**按现行 gate 策略，P2 现在无法产出任何转换样本**：`equivalence-gate.ts` 的 `rejectCrossKernelSensitive` 默认 `true`，源 Filling 保存态面 97/97 是 `bspline` → `sensitivityOf()` 在测量前即 FAIL（`cross-kernel-sensitive:surface:bspline`），P2 发射会被转换期等价门 100% 打回 L3′。故 P2 的「可过门」前置实为 §5.3 的 `structural-witness` 判据 + 按 reason `filling-fillSurface` 启用；**已随 P3 判据升级同批落地（见 §8.3/§8.4）**。
- `cad.fillSurface` 是**重新求解**的自由曲面，结果不与保存态逐位相同；因此每个候选必须经 §2.3.5 排练门 + FreeCAD v2 复核。同核 gate 与 v2 任一 FAIL 即静态回退 L3′，不得降低门槛。
- 账本：`parametricLevel: 'rebuilt'`、reason `filling-fillSurface`（**不计入 L1 覆盖率**）；回退记 `shape-asset` 及具体 reason。

### 4.2 FreeCAD 属性映射表（含明确不支持条件）

| FreeCAD 属性 | XML 形态 | 映射 / 判定 |
|---|---|---|
| `BoundaryEdges` | `PropertyLinkSubList`，`<Link obj sub="EdgeN"/>` | `boundary[i]` = `{ edge: cad.edgeN(vObj, N), ... }`，按 XML 顺序 |
| `BoundaryFaces` | `PropertyStringList`，平行 `FaceN` | 同序号 `supportFace = cad.faceN(vBoundaryEdges[i].obj, N)`；长度与 `BoundaryEdges` 不等 → `filling-unsupported-property:BoundaryFaces` |
| `BoundaryOrder` | `PropertyIntegerList`，与边界平行 | FreeCAD `FeatureFilling.cpp` 直接 `static_cast<GeomAbs_Shape>`：**`0→G0`、`1→G1`、`2→G2`、`3=C1` → 不支持**；出现 `3` 或任何其他值 → `filling-unsupported-boundary-order:<v>`，禁止按 G2 静默发射 |
| `UnboundEdges` / `UnboundFaces` | 同上 | 须作为内部/自由边约束完整映射；未实现 → `filling-unsupported-property:UnboundEdges` / `UnboundFaces` |
| `Points` | `VertexN` 引用 | 映射到 `options.points`（须从 `cad.vertexN(...)` 取坐标）；未实现 → `filling-unsupported-property:Points` |
| `InitialFace` | `PropertyLinkSub`，`<LinkSub value><Sub value/></LinkSub>` | 影响求解初值；无法映射 → `filling-unsupported-property:InitialFace`（语料 6 例） |
| `FreeFaces` / `FreeOrder` | 同 `Boundary*` 形态 | 语料为 0，但仍须显式检查非空即回退 `filling-unsupported-property:<name>` |
| 数值属性 | `Degree=3`、`PointsOnCurve=15`、`Iterations=2`、`Tolerance2d=1e-5`、`Tolerance3d=1e-4`、`TolAngular=0.01`、`TolCurvature=0.1`、`MaximumDegree=8`、`MaximumSegments=9`、`Anisotropy=false` | 语料全部为默认且与 `cad.fillSurface(options)` 默认一致；`TolAngular=0.01` **已是弧度**，无需度数换算。非默认值须逐项核对单位后映射，否则回退 `filling-unsupported-property:<name>` |

连续性校验须与 `fillSurface` 契约一致：`supportFace` 与 `continuity:'G0'` 互斥，`continuity:'G1'/'G2'` 必须有 `supportFace`。**实施口径（2026-12-29）**：`BoundaryFaces[i]` 非空而 `BoundaryOrder[i]=0`（语料 4 边）→ 回退 reason `filling-unsupported-boundary-order:0-with-support-face`；`BoundaryFaces[i]` 为空而 order≠0 → 回退 `filling-unsupported-boundary-order:<v>`。数值属性实现为**全部 10 项显式写入 options**（非法/非正/非整数回退 `filling-unsupported-property:<Name>`），不依赖缺省值。另有三项实施必备（文档原稿未列）：(a) `WHITELIST` 须加入 `Surface::Filling`，否则 `!isWhitelisted()` 的 `shape-asset` 分支先于 switch 拦截；(b) `LINK_LIST_INPUT_PROPS` 须加入 `BoundaryEdges/UnboundEdges/Points`，否则 Kahn 依赖序可能把 Filling 排在目标对象之前；(c) codegen `renderCadCall` 须对 `cad.fillSurface` 按原生 `(boundary, options?)` 位置渲染（调用 `params` 为 `{ boundary, options }`，`inputs` 只承载消费关系并设 `noPositionalArgs: true`）。

**生成形态**：

```js
const f = cad.fillSurface(
  [
    cad.edgeN(vA, 17),
    { edge: cad.edgeN(vB, 3), supportFace: cad.faceN(vB, 6), continuity: 'G1' },
    // ... 按 BoundaryEdges 顺序逐条列出，所有约束全量投影
  ],
  { degree: 3, pointsOnCurve: 15, iterations: 2 /* 仅已核对的非默认项 */ },
)
```

### 4.3 P2 验收

- 单测：LinkSubList / LinkSub / StringList 三种解析；`BoundaryOrder=3` 回退；`Unbound*`/`Points`/`InitialFace` 非空回退；多目标 `edgeN` 生成；目标编号不可证明回退；排练门 FAIL 回退；不新增 import 断言。
- 真实样本：按编号顺序挑代表性样本跑 `scripts/roundtrip-gate.mjs` 与 `scripts/fcstd-parity-full.mjs`（FreeCAD 1.1.4），要求 `gate_false_pass = 0`、v2 MATCH；新增 MATCH 样本按编号顺序追加 `scripts/roundtrip-pass.txt`。
- 若某样本因 `MakeFilling` 跨内核读数差异 FAIL，保持 L3′ 并记录 reason；**不得**为此放宽 judge 或 gate，而应把该样本交给 P3 做差异归因（调用方式 / 序列化 / 积分核 / 真值通道），定位后按 §5 修复并回灌。

---

## 5. P3：跨内核差异归因与几何恒等判据（独立工程线）

### 5.1 立场：差异要归因解决，不是当作冻结理由

两边同属 OCCT，只是编译参数、调用方式、序列化与积分容差不同（证据见 §1.3）。历史观察到的 `1e-5 ~ 1e-4` 级读数差异**不是两种内核几何表达能力的根本鸿沟**，更不是「必须冻结」的依据：

- 已实锤的 `BRepTools::Write` 三角化 / `optimalBoundingBox(useTriangulation=True)` 差异，属于**调用参数可直接对齐**的问题；
- GProp 体积/面积差异在三角化后消失，属于**解析积分核对数敏感**的度量噪声，不是形状不同；
- v2 judge 已有的 `geomIdentity` / `geomIdentitySurf` 通道证明「几何恒等 + GProp 噪声」可以被结构化证据正确识别，且**没有放宽 1e-5 阈值**。

因此 `sensitivityOf()` 的一刀切拒绝，定位为**归因完成前的 fail-closed 保底门槛**：它保证未证实的参数化候选不污染发货，但**不能**被当成技术结论，也不得因为「现在过不了」而停止归因。P3 与 P0/P1 并行启动，不等 P2 失败后才被动立项。

### 5.2 归因与对齐清单（按序执行，先归因再动门槛）

1. **建立同字节双内核读数基线**：选 `qq/02`、`library/036` Body023 等代表样本，把**同一份 `.brp` 字节**分别交给 FreeCAD `Part.read` 与 occt-wasm `import_brep`，逐项记录体积、面积、`BoundBox`、`optimalBoundingBox`、逐面曲面类型/UV 区间、拓扑计数。隔离「同一输入、两个读数」的纯内核差异，避免与候选构造差异混在一起。
2. **对齐调用方式与序列化参数**（优先消除可消项）：
   - `toBREP` 写出是否携带三角化 / `Polygon3D`，与 FreeCAD 保存态 `.brp`（`Polygon3D 0` / `Triangulations 0`）对齐；
   - `optimalBoundingBox()` 的 `useTriangulation` 调用参数；
   - `BRepGProp` 解析积分的 eps / 积分策略，以及 BREP 容差字段、接缝相位（seam phase）对积分的影响；
   - 记录每项对齐前后的读数对照，能靠参数对齐消掉的差异直接消掉，不进入判据层。
3. **判据升级：从聚合标量改为几何恒等的结构化证据**（处理剩余积分噪声）：
   - 拓扑计数/邻接/配对唯一一一对应（允许面/边切分数差异时按匹配面集比较，与 v2 `geomIdentity` 同口径）；
   - 几何载荷逐项比较（`BrepEngineApi.surfaceData(face)` 读 `degreeU/V`、`poles`、`weights`、`knotsU/V`、`multiplicitiesU/V`、`periodicU/V`；`curveData(edge)` / `getNurbsCurveData(edge)` 读曲线参数），归一化容差 `GATE_WITNESS_REL_TOL = 1e-12`；
   - **双向表面采样距离 + 顶点贴面**（v2 `geomIdentitySurf` 的已验证口径），判定几何是否逐点恒等；GProp 体积/面积仅作辅助诊断，不再作为唯一否决量；
   - `toBREP → fromBREP` 写出可逆性；自然参数域由 `knotsU/V` 首尾（非周期）或 `periodicU/V` 推导，未裁剪敏感面的 bbox 风险单独拦截。
4. **真值通道协同**：对 FreeCAD 自身 `exportStep` 即带 `~10 mm³` 偏置的样本（036 同类），单改 occt-wasm 不足以过 v2；须明确 v2 采用的通道口径（BREP vs STEP 往返）与偏置来源，再决定是统一读写参数还是在 v2 几何恒等见证下裁决，**不改 judge 阈值**。
5. **工具缺口按需补**：语料 97/97 Filling 保存态面都是裁剪面，UV 裁剪信息只在 pcurve 上，而当前 `BrepEngineApi` / occt-wasm 无 pcurve 读取接口。补齐该接口后可把裁剪边界做逐项精确比对；**在补齐前，用第 3 条的双向表面采样距离 + 顶点贴面作为几何恒等证据**（v2 已有先例），不因缺一项读取接口就把整条路线判死。

### 5.3 门槛接口（归因证据成立后再启用）

- `src/equivalence-gate.ts` 增加 `export type CrossKernelPolicy = 'reject' | 'structural-witness'`，在 `CertifyEmissionInput` / `HandlePairGateInput` / `GeneratedProductGateSource` 加可选 `crossKernelPolicy?: CrossKernelPolicy`（默认 `'reject'`）；`src/rebuild/rehearse-calls.ts` 的 `RehearseCallsInput` 同步增加并透传。归因成立前默认 `'reject'` 完全不变。
- 证书 `EquivalenceCertificate` 增加可选 `crossKernelPolicy` 与 `crossKernelWitness` 字段，`GATE_SCHEMA_VERSION` 保持 `1`，`GATE_VERSION` 升为 `'equivalence-gate/2'`（测试同步断言）。
- `exactFastPath` 口径：敏感对象**不得**用 `exactFastPath` 绕过量测；必须走完整判据（几何恒等证据 + channel 判据）才可 PASS。
- **读取入口（纠正旧版错误）**：B-spline/NURBS 参数读取用 `BrepEngineApi.surfaceData(face)` 与 `curveData(edge)` / `getNurbsCurveData(edge)`；`packages/core/src/occt-kernel/topologyExt.ts` 的 `getSurfaceParams` 只处理解析面（对 bspline 返回 `null`）、`getCurveParams` 对 bspline 不读 knots/poles，**不可作为本判据入口**。
- 启用白名单按 translator reason（如 `filling-fillSurface`），**禁止按样本文件名或单个样本白名单**；拓扑计数全等的适用域与 solid 通道「允许面/边切分数不同」（`equivalence-gate.ts:718`）的差异须在注释中标明；writer witness 只验写出可逆性，是必要非充分条件，跨内核等价最终仍由 FreeCAD v2 裁决（含其 `geomIdentity/geomIdentitySurf` 见证）。
- **实施口径（2026-12-29，已落地）**：`GATE_VERSION = 'equivalence-gate/2'`；白名单入口为 `crossKernelPolicyForReason(reason)`（仅 `filling-fillSurface*` → `'structural-witness'`，其余 `'reject'`），`convert.ts` 逐目标按 `genObj.reason` 取策略传入 `generateProductGateSources().crossKernelPolicy`。**修正 §5.2 第 3 条**：NURBS 载荷逐项比较（`GATE_WITNESS_REL_TOL=1e-12`）记录为见证诊断字段 `nurbsDataEqual`，**不是必要否决量**——同一几何可有不同参数化/节点切分（单测：平面 B-spline 方片内极点横移仅重参数化 → `nurbsDataEqual=false` 但采样恒等 → PASS）；硬判据为：bbox 门（未裁剪敏感面 bbox 差单独归因 `untrimmed-face-bbox-risk`）、面数相等 + 一对一配对（类型+GProp 面积 1e-3+质心 1e-4·scale）、顶点贴面（1e-6·scale，顶点数 >400 回退 `vertex-cap-exceeded`）、成对双向表面采样 8×8 含边界（1e-6·scale）、`toBREP→fromBREP` 写出可逆性；`exactFastPath` 在敏感对象上不参与通过判定。sensitivity 判定沿用 `sensitivityOf` 扫描面类型（含 `bspline|nurbs|bezier|interpolation|offset`）。**未做**：§5.2 第 1/2/4/5 条的同字节双内核读数基线与调用参数对齐对照表；pcurve 读取接口未补。

### 5.4 P3 验收

- 归因对照表：同字节 `.brp` 双内核读数基线 + 每项调用参数对齐前后数据，可对齐项造成的读数差必须归零或有明确原因。
- 单测：默认 reject 不回归；几何恒等 B-spline PASS；控制点/权值/节点扰动、拓扑失配、writer roundtrip 破坏、未裁剪 bbox 风险各 FAIL；`exactFastPath` 在敏感对象上也不得绕过。
- 真实样本：启用 `structural-witness` 后跑 `scripts/roundtrip-gate.mjs` 与 `scripts/fcstd-parity-full.mjs`，要求 `gate_false_pass = 0`、v2 MATCH 且 `cad.import_brep` 数不升；既有 `src/equivalence-gate*.test.ts`、`feature-translate.test.ts`、`gate-coverage.test.ts` 全绿。

---

## 6. 明确的「不要做」与已证伪方向

### 6.1 红线

- 不得用 `cad.edges(...)` / `Selection` 代替 `edgeN/faceN` 并声称已解决输入问题；
- 不得用 `edgeN` 绕过 `edge-remap` 的漂移检测或放宽既有 fail-closed 口径；
- 不得对未知 `BoundaryOrder`、`Unbound*`、`Points`、`InitialFace` 静默丢弃约束；
- 不得放宽 `GATE_TOLERANCE` / FreeCAD v2 judge，不得把几何恒等证据简化成 `isSame`；
- 不得以「跨内核差异无法解决」为由把敏感曲面永久冻结在 L3′：归因完成前保持 fail-closed 是发货保底，不是技术结论（§5）；
- 不得按样本文件名做运行时 allowlist 或按样本特判；
- 不得在转换产物里用运行期 try/catch、重算、探测后再决定参数化路径；
- 不得出现 `blocked` / `blocker` 拒发状态（能力缺失只是上游待补清单，对象照常 L1→L2→L3′ 落地）。

### 6.2 已实测证伪：旧版 §4.1「`nurbsSurface` + `faceOnSurface` 首选路径」

旧版试图绕开 `fillSurface` 求解、直接从保存态 `.brp` 抄 B-spline 参数重建裁剪面。实测结论：

- 97/97 Filling 保存态面的 `uvBounds` 严格落在曲面自然参数域内部（`untrimmed = 0`），裁剪信息只存在于 pcurve；
- `cad.edgeN` 从上游目标取出的边，其 pcurve 属于上游 Shape 的曲面，不属于新建的 `nurbsSurface`；当前内核无写入 pcurve 的 API；
- 以 `fixtures/qq/02.FCStd` 的 `Surface` 实测：重建 `nurbsSurface` 后调用 `makeFaceOnSurface` 得 `area = 0`、`isValid = false`、`toBREP = ""`；甚至用**源面自身的 outerWire + 源面作 host** 调 `makeFaceOnSurface` 同样得到空面。

因此该路径删除，不作为阶段 1 或未来自选路径重新引入，除非先补齐「在新 B-spline 曲面上构造带 pcurve 的裁剪环」的内核能力。

---

## 7. 配套登记与交付验收

### 7.1 跨仓同步改动清单（每级提交时一并完成）

1. **faijs 发版**：`edgeN/faceN/vertexN` 落地后发 minor 版；`faijs-freecad` 升级依赖，并同步 `src/archive-contract.ts` 的 `FAIJS_PACKAGE_VERSION` 与 `CONVERTER_VERSION`（与 `package.json` 一致，否则 `src/archive-contract.test.ts` 同步断言失败）。
2. **编辑器/静态 API 边界**：`src/editor-op-boundary.test.ts` 与 `src/api-gotchas.test.ts` 的允许/禁止 op 列表，按实际新增的 `edgeN/faceN/vertexN`、`fillSurface`（P2）同步。
3. **to-fcstd 侧（P1/P2 提交时必做，2026-12-29 修订）**：`edgeN/faceN/vertexN` **不是**建模 op，不得登记进 `MODELING_CALLEES` / `REGISTERED_COMPUTED_CALLEES`（那会把选边引用变成 computed 的 Part::Feature 形状快照节点）。正确做法是沿用 `edgeRef/faceRef` 先例：在 `src/to-fcstd/plan.ts` 增加 `edgeNVars/faceNVars/vertexNVars` 引用标记表（`$edgeN/$faceN/$vertexN`）+ `resolveOne` 的 call-ref 分支 + 语句 `case 'edgeN'/'faceN'/'vertexN'`（disposition `non-modeling`）+ `resolveEdgeNumbers` 接受 `isEdgeNMarker`（并校验 `base === baseVar`）/ `resolveFaceNumbers` 接受 `isFaceNMarker`。（P1 实施前若漏做，`roundtrip-gate` worker 会报 `edgeN:unknown-op:edgeN` 并 skip 样本——library/020 已实证。）`fillSurface`（P2）是真正的建模 op，届时再按节点类型登记 `REGISTERED_COMPUTED_CALLEES` 并补单测。
4. **排练门（§5.3 启用时）**：`src/rebuild/rehearse-calls.ts` 的 `RehearseCallsInput` 透传 `crossKernelPolicy`。

### 7.2 按级验收顺序

1. **P0**：faijs `npm test` + `tsc` 通过；脚本执行 `cad.edgeN/faceN/vertexN` 不再 `E_UNKNOWN_MEMBER`；转换器 §2.3 单测全绿。
2. **P1**：Fillet/Chamfer 选边单测 + 2–3 个真实样本 roundtrip PASS、FreeCAD v2 MATCH；`cad.import_brep` 数不升；不破坏既有 `edge-remap` 测试。
3. **P2**：§4.3 单测与真实样本验收；新增 MATCH 按编号顺序追加 `scripts/roundtrip-pass.txt`；`gate_false_pass = 0`；账本桶平衡 `fallback + internal + proven + unproven == targets`。
4. **P3（与 P0/P1 并行启动）**：先出 §5.2 的同字节双内核读数基线与调用方式对齐对照表，再按 §5.4 做 gate 单测（默认 reject 不回归、几何恒等 PASS、控制点/权值/节点扰动 FAIL、拓扑失配 FAIL、writer roundtrip 破坏 FAIL、未裁剪 bbox 风险 FAIL）；`exactFastPath` 在敏感对象上也不得绕过；真实样本经 v2 复判 `gate_false_pass = 0`；既有 `src/equivalence-gate*.test.ts`、`feature-translate.test.ts`、`gate-coverage.test.ts` 全绿。
5. **文档与提交**：更新 `docs/analysis/2026-12-28-import-brep-reduction-p0-p1-1.md` 记录各级实现数据、失败 reason 分布、支持/回退样本；文档与对应代码同一 commit，推送到 `gitcode` 和 `origin` 两个远端；纯文档不单独提交。

---

## 8. 实施记录（2026-12-29）

### 8.1 已提交

- **P0（faijs，仓库 `C:\my\Faicad\faijs`，提交 `a57bf270` 已推 `gitcode` + `origin`）**：
  - 新增 `packages/core/src/api/subshape.ts`：`edgeN/faceN/vertexN`（1 起始，`getSubShapes(handle, kind)[n-1]`），错误码 `E_SUBSHAPE_BAD_ORDINAL` / `E_SUBSHAPE_OUT_OF_RANGE`（message 含 kind、请求 n、`[1, count]`）/ `E_SUBSHAPE_NO_BREP`；
  - `api/index.ts` 具名导出、`api-namespace.ts` 与 `edgeRef/faceRef` 并列挂载；重新生成符号表、`api-surface-snapshot`、`ops-api-inventory`、type-tests；
  - 新增 `packages/core/test/api/subshape.test.ts`：脚本面 `cad.edgeN/faceN/vertexN` 存在性、`edgeN → wireFromEdges / fillet`、1 起句柄等价、错误码（0/-1/1.5/NaN/∞、999、mesh-only）、结构化错误码上抛、FreeCAD 1.1.4 `.brp` 真值对拍（`boss-solid.brp`：1/中间/末号，曲线类型 Line、首末端点允许首尾互换 ≤1e-5、长度 6 位小数、计数 6/12/8）；
  - 结果：该文件 6/6 通过；faijs core `tsc --noEmit` 通过；`api-surface-snapshot --check` / `check-ops-api-inventory` / `verify-export-jsdoc` / `verify-md-wrap` 通过；`check-api-test-coverage --package=core` 通过。
  - **未完成**：npm 发版。本机执行环境是沙箱 npm 用户配置（`npm whoami` → `ENEEDAUTH`），无法 publish；faijs 仓库 `package.json` 版本仍为 `0.54.8`，本仓 `package.json` 依赖范围仍为 `^0.54.1`、`archive-contract.ts` 常量未动（本地验证用 `node_modules/@faicad/faijs` junction 指向本地 `packages/core`，未进 git）。发版须在用户真实终端或 CI 完成后，再升级依赖并同步 `FAIJS_PACKAGE_VERSION` / `CONVERTER_VERSION`。
- **P1（faijs-freecad）**：
  - `src/feature-translate.ts`：`translateObject` 新增末尾可选参数 `isDirectImportVar`；Fillet/Chamfer 分支在 `isDirectImportVar(baseVar) === true` 时（跳过 `transformed-base`/`chained-dressup`/`chamfer-on-subtractive-base` 冻结门与 `edgeRemaps` 检查）发射 `cad.edgeN(baseVar, N)`；否则原逻辑逐字不变。
  - `src/codegen.ts`：以实时 `results` 构造 `isDirectImportVar`（direct import 单语句变量或 `frozenCallOverrides` 的 `call.out`）；G3-1 Body 累计链重定向跳过 `edges` 含 `cad.edgeN(` 的 fillet/chamfer call。
  - `src/to-fcstd/plan.ts`：按 `edgeRef/faceRef` 先例登记 `edgeN/faceN/vertexN` 引用标记（`edgeNVars/faceNVars/vertexNVars`、`resolveOne` call-ref、语句 case `non-modeling`、`resolveEdgeNumbers`/`resolveFaceNumbers` 接受 `$edgeN/$faceN` 并校验 base 一致）。
  - `src/fillet-edgeN.test.ts`：4 项单测（Fillet 证明→edgeN；无证明→保持 `chained-dressup fallback` 的 `import_brep`；链式 Fillet 内层直接导入→outer 用 `edgeN(FrozenInner, 4/5)` 且 input 不是链头；Chamfer→edgeN + width）。
  - 验证：`feature-translate.test.ts` 208/208、`codegen.test.ts` 78/78、`fillet-edgeN.test.ts` 4/4、`to-fcstd.test.ts` 109/109 通过；`tsc --noEmit` 通过；`npm run build` 通过。
  - 真实样本（`scripts/roundtrip-gate-worker.mjs`，dist 构建 + 本地 faijs junction）：
    - `fixtures/library/020.FCStd`：`Fillet003005005 = cad.fillet(Pad002001003003, { edges: [cad.edgeN(..., 31), (38), (25), (32)], radius: 2 })`，worker `status: pass`（roots 24 / matched 24）；
    - `fixtures/library/053.FCStd`：`Fillet003` 为 L3′ 导入、`Fillet004 = cad.fillet(Fillet003, { edges: [cad.edgeN(Fillet003, 3)], radius: 75 })`，worker `status: pass`（roots 1 / matched 1）；
    - 两个样本均 `ok true gaps 0`，`cad.import_brep` 数未升（转换期等价门把 Fillet 认证为参数化，未被冻结 override 改写）。
  - 未做全量 387 样本重跑（耗时），故 P1 带来的净 import 下降总数尚未统计；需在发版后跑全量 `scripts/roundtrip-gate.mjs` + `scripts/fcstd-parity-full.mjs`（FreeCAD 1.1.4）补数据并追加 `scripts/roundtrip-pass.txt`。
- **P2（`Surface::Filling` → `cad.fillSurface`）已实施**（未提交，见 §8.3）。
- **P3（`structural-witness` 门禁判据）已实施**（未提交，见 §8.4）；§5.2 的同字节双内核读数基线与调用参数对齐对照表未做。

### 8.2 本轮发现并已回写的文档事实修正

1. faijs 工作副本路径是 `C:\my\Faicad\faijs`（不是 `C:\my\faijs`）。
2. FreeCAD 实际安装版本 **1.1.4**（`FreeCAD.Version()` = `['1','1','4','20260928 ...']`），不是 `26.3.0`。
3. §1.1「边界引用多目标对象 68」口径 = `BoundaryEdges` ∪ `UnboundEdges` 目标并集 > 1；仅 `BoundaryEdges` 为 **62**。其余 §1.1 数字经 `parseDocumentXml` 重扫复现：25 文件 / 97 对象 / 376 引用 / `BoundaryFaces` 非空 21 / `BoundaryOrder` 非零对象 14（`0`×333、`1`×4、`3`×39）/ `UnboundEdges` 20/13 / `UnboundFaces` 非空 2 / `Points` 3/1 / `InitialFace` 非空 6 / 多目标 68（上述口径）。（首轮自写扫描因 `BoundaryOrder` 子节点标签是 `<I v=...>` 而非 `<Integer value=...>` 曾误读为 0，已改用仓库 `parseDocumentXml` 复核修正。）
4. §2.3.3 的「允许直接导入目标」需收紧为「直接导入且未被 `cad.place` 包装」（实现见 §2.3.3 实施口径段落）。
5. §3.2 需补充：`edgeN` 分支跳过 `edgeRemaps` 检查的适用条件；codegen G3-1 Body 链重定向对 `edgeN` call 的跳过规则。
6. §4.1「P2 不依赖 P3」不成立：P2 可过门前置是 P3 的 `structural-witness` 判据启用。
7. §7.1.3「把 `edgeN/faceN/vertexN` 登记进 `MODELING_CALLEES`/`REGISTERED_COMPUTED_CALLEES`」错误：它们是非建模引用标记，应按 `edgeRef/faceRef` 先例登记（否则 `roundtrip-gate` worker 报 `edgeN:unknown-op:edgeN` 并 skip，library/020 实证）。
8. §2.2 验收项实施覆盖差异：`fillSurface` `supportFace` 传参未单测；`boss-solid.brp` 无跨 wire 边特例。

### 8.3 P2 实施记录（`Surface::Filling` → `cad.fillSurface`，未提交）

- `src/feature-translate.ts`：`WHITELIST` 加 `Surface::Filling`；`LINK_LIST_INPUT_PROPS` 加 `BoundaryEdges/UnboundEdges/Points`；新增 `surface::Filling` 分支 + `propLinkSubListEntries/propStringListEntries/propIntegerListEntries` 读取器。映射：`BoundaryEdges[i]` + `BoundaryFaces[i]` + `BoundaryOrder[i]`（0→无支撑裸 edge，1→G1+supportFace，2→G2+supportFace；`supportFace = cad.faceN(同目标变量, FaceN)`）；数值 10 项显式写入 options；`inputs` 为去重后的目标变量、`noPositionalArgs: true`、`params: { boundary, options }`、`reason: 'filling-fillSurface'`。静态回退（全部落 `frozenShapeFallback`，reason 前缀 `shape-asset: filling-... fallback`）：`unsupported-link-sub`、`unsupported-property:<Name>`（UnboundEdges/UnboundFaces/Points/FreeFaces/FreeOrder/UnboundOrder/InitialFace/BoundaryFaces 长度不符）、`unsupported-boundary-order:<v>`（含 `0-with-support-face`）、`missing-target:<obj>`、`target-ordinal-unproven:<obj>`（`isDirectImportVar(var) !== true`）。
- `src/codegen.ts`：`renderCadCall` 对 `cad.fillSurface` 特判渲染 `cad.fillSurface(<boundary>, <options>)`（原生位置签名，避免默认 `params` 对象被打包成第一个实参）。
- `src/to-fcstd/plan.ts`：`fillSurface` 加入 `MODELING_CALLEES` 与 `REGISTERED_COMPUTED_CALLEES`（按 op 级 computed `Part::Feature` 快照落盘）。
- `src/parametric-purity.ts`：`REBUILT_OPS` 加 `cad.fillSurface` → 账本 `parametricLevel: 'rebuilt'`（不计入 L1）。
- `src/filling-fillSurface.test.ts`：5 项单测（属性映射 + 多目标 + G1 supportFace；5 类回退 reason；目标非直接导入回退；codegen 渲染 `cad.fillSurface([...], {...})` 且证明冻结目标；参数化目标保持 fail-closed 冻结）。
- 语料普查（`parseDocumentXml`，25 文件 / 97 对象）：结构上可映射 70/97；回退 19（`Unbound*/Points/InitialFace` 等属性非空，其中 6 InitialFace、13 UnboundEdges 有重叠）、4 `support-face + order 0`、4 `order 3 (C1)`。
- 真实样本（`scripts/roundtrip-gate-worker.mjs`，本地 faijs junction + dist）：`qq/devsurface`、`qq/devre`、`qq/doorsurface`、`qq/NewMI`、`qq/ship`、`qq/启明星`、`qq/01`、`qq/02` 全 `status: pass`；`devsurface` 终产物 7 个 `cad.fillSurface(` + 1 个冻结 import（InitialFace 回退），`devre` 6 个 fillSurface + 2 个冻结 import。`fixtures/library` 与 `fixtures/library2` 均无 `Surface::Filling` 对象 → CI 清单 `scripts/roundtrip-pass.txt` 无新增项；全部 Filling 样本在 `fixtures/qq`。
- **未做**：§4.3 的 `scripts/fcstd-parity-full.mjs` FreeCAD 1.1.4 v2 复核与 `gate_false_pass` 统计；未跑全量 387 样本。

### 8.4 P3 实施记录（`structural-witness` 门禁判据，未提交）

- `src/equivalence-gate.ts`：`GATE_VERSION='equivalence-gate/2'`；新增 `CrossKernelPolicy`、`crossKernelPolicyForReason`、`CrossKernelWitness` 与常量 `GATE_WITNESS_REL_TOL=1e-12`、`GATE_WITNESS_SAMPLE_REL_TOL=1e-6`、`GATE_WITNESS_PAIR_AREA_REL_TOL=1e-3`、`GATE_WITNESS_PAIR_COM_REL_TOL=1e-4`、`GATE_WITNESS_BBOX_REL_TOL=1e-5`、`GATE_WITNESS_SAMPLE_GRID=8`、`GATE_WITNESS_VERTEX_CAP=400`；`CertifyEmissionInput/HandlePairGateInput/GeneratedProductGateSource/CertifyGeneratedProductInput` 增加可选 `crossKernelPolicy`，证书增加 `crossKernelPolicy`/`crossKernelWitness`。默认 `'reject'` 路径逐字不变；仅 `policy==='structural-witness' && crossKernelSensitive` 时走 `evaluateStructuralWitnessOf`，`exactFastPath` 不参与该模式的通过判定。判据见 §5.3 实施口径。
- `src/rebuild/rehearse-calls.ts`：`RehearseCallsInput` 增加并透传 `crossKernelPolicy`。
- `src/convert.ts`：`gateSources` 逐目标记录 `crossKernelPolicyForReason(genObj.reason)`；通过 `generateProductGateSources({ crossKernelPolicy })` 透传。
- `src/equivalence-gate-witness.test.ts`：7 项单测（version/白名单；默认 reject 不回归；一致 B-spline 表面 PASS 且见证各项通过/`nurbsDataEqual=true`；控制点 z 扰动 FAIL 且未裁剪 bbox 差归因 `untrimmed-face-bbox-risk`；仅内极点横移（同几何不同参数化）PASS 且 `nurbsDataEqual=false`；面数失配 `face-count-mismatch` FAIL；`isSame=true` + 同一 BREP 文本（`exactFastPath=true`）仍按见证 FAIL；`toBREP` 不可逆 → `writer-roundtrip-broken` FAIL）。
- 既有测试回归：`feature-translate.test.ts` 208、`codegen.test.ts` 78、`to-fcstd.test.ts` 109、`equivalence-gate.test.ts`、`parametric-purity.test.ts`、`gate-coverage.test.ts` 全绿；`tsc --noEmit` / `npm run build` 通过。
- **未做**：§5.2 第 1/2/4/5 条（双内核同字节读数基线、`toBREP` 三角化/`optimalBoundingBox`/GProp 参数对齐对照表、STEP 真值通道归因、pcurve 接口）。

### 8.5 追加文档事实修正（§8.3/§8.4 实施中）

9. §4.1 更新为「P2 已随 P3 判据同批落地」；§4.2 补记 `support-face+G0` 专用 reason、数值全量显式写入 options、以及三项实施必备（`WHITELIST`、`LINK_LIST_INPUT_PROPS`、`renderCadCall` 位置渲染）。
10. §4.3「P2 不改写 import 数」观测口径：`tests` 未跑 `fcstd-parity-full.mjs`，`roundtrip-pass.txt` 无新增（library/library2 无 Filling 样本）。
11. §5.2 第 3 条「几何载荷逐项比较（1e-12）」由必要判据降为诊断/快证据（`nurbsDataEqual`），原因见 §5.3 实施口径。
12. §7.1.3 补记 `fillSurface` 实为登记进 `MODELING_CALLEES` + `REGISTERED_COMPUTED_CALLEES`（op 级 computed `Part::Feature`），与 `edgeN/faceN/vertexN` 的非建模引用标记分开。