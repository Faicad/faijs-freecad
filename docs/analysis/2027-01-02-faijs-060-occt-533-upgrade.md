# W17 — faijs 0.60.0 / occt-wasm 5.33.1 依赖升级与新内核方法适用性评估

- 日期：2027-01-02
- 基线：HEAD `e3221d89`（W16）
- 升级结果：`@faicad/faijs-all` `^0.60.0`（实际 `@faicad/faijs` **0.60.0**）、`occt-wasm` **5.33.1**（peerDependency 需求 `^5.33.0`）
- 版本契约：`src/archive-contract.ts` 同步 `FAIJS_PACKAGE_VERSION = '0.60.0'`、`OCCT_WASM_PACKAGE_VERSION = '5.33.0'`

## 1. 依赖升级内容

- `package.json`：`dependencies['@faicad/faijs-all'] = '^0.60.0'`，`devDependencies['@faicad/faijs-all'] = '^0.60.0'`、`devDependencies['occt-wasm'] = '^5.33.1'`、`peerDependencies = { '@faicad/faijs-all': '^0.60.0', 'occt-wasm': '^5.33.0' }`；`package-lock.json` 由 `npm install` 同步。
- 0.60.0 新增传递依赖：`opentype.js`、`@salusoft89/planegcs`（faijs-all 另含 `clipper-lib`、`manifold-3d`）。`npm run build` 的 `build-native-bundle.mjs` 新增落盘 `dist/to-fcstd/native-assets/planegcs.wasm`（508,141 字节），说明本仓原生草图求解侧开始携带 planegcs wasm。
- 版本常量：`archive-contract.test.ts` 按 `min(package.json peer/dependencies)` 校验版本号，升级后同步到 0.60.0 / 5.33.0。

## 2. occt-wasm 5.29.0 → 5.33.1 新增公开方法

对比 `raw-types.d.ts` 新增 9 个 raw 方法（`approximatePointsWithOptions`、`classifyPointOnFaceWithTolerance`、`closestPoints`、`curveOnSurfaceData`、`interpolateUVCurveOnSurface`、`isDegenerate`、`makeCircleEdgeOriented`、`shapeTolerance`、`wireEdgesOnFace`）；公开 `OcctKernel`（`node_modules/occt-wasm/dist/index.d.ts`）相对 5.29.0 **新增 6 个公开方法**，另有 3 个既有方法的可选参数扩展：

> 注：用户口径为“5 个新方法”；按 `index.d.ts` 实际公开 API diff 为 6 个（可能是将 `isDegenerate` 视为既有 `Brep_Tool` 访问器的补充，或只统计了 `OcctKernel` 上带几何语义的 5 个）。本文件按实际 diff 记录 6 个，均以实机探针为准。

| 方法 | 签名/返回 | 语义 | 本项目适用性结论 |
|---|---|---|---|
| `isDegenerate(edge)` | `boolean` | 读 `BRep_Tool::Degenerated` 精确标记（球/锥极点退化边）。 | **已接入**：`equivalence-gate.ts` 的 `degenerateEdgeCountOf` 原先只用 `getLength(e) < 1e-7` 近似；5.33 下改为“`isDegenerate` 标记 ∪ 长度启发式”的保守并集，fake/旧 kernel 无该方法时回退原逻辑，不放松见证。单测 `equivalence-gate-witness.test.ts` 新增用例锁定。 |
| `shapeTolerance(shape)` | `number`（mm，≥1e-7） | 读 vertex / edge / face 存储容差；传 solid/shell/wire 会抛 `shapeTolerance: expected vertex, edge or face`。 | **可作诊断/门禁记录**：可在后续证书/诊断中记录源与候选面/边容差，辅助定位 FreeCAD 与 occt-wasm 容差差异；本轮不改证书 schema。 |
| `wireEdgesOnFace(wire, face)` | `ShapeHandle[]` | 按该面边界遍历顺序返回 wire 的边使用（合成方向、排除 internal/external 边），返回新句柄由调用方释放。 | **后续 T-M 可用**：当前 `tryFaceTier` 与 `extractDraftDrawing` 走 `getSubShapes(wire,'edge')` + 自有方向/链式拼接，W15/W16 平面面行为稳定；替换需处理返回句柄释放、seam 边重复与方向合成，留待自由曲面/pcurve 重建（T-M）一并评估。 |
| `curveOnSurfaceData(edge, face)` | `CurveData`（2D `z=0` 编码的 pcurve） | 读边在面上的 pcurve（多数平面面/变换面可由 3D 曲线计算），与 `curveData` 同一 union。 | **后续 T-M/trim 可用**：当前平面面 tier 用 3D 边投影到平面生成轮廓，不依赖 pcurve；对 T-M 自由曲面面，pcurve 是精确边界重建的关键。 |
| `interpolateUVCurveOnSurface(face, points2d, options?)` | `ShapeHandle` | 在面上按 UV 点插值出带 pcurve 的边（支持 `params/periodic/tolerance`），faijs 0.60 的 `cad.edgeOn/wireOn/faceOn` 内部即用此方法。 | **后续 on-surface 重建可用**：本仓当前没有发射 on-surface 曲线/边，T-M 或草图贴面重建时可作为候选构造原语；需转换期构造性验证后再落地。 |
| `closestPoints(a, b)` | `{ distance, pointOnA, pointOnB }` | 两形状最近点与最小距离。 | **诊断/见证辅助可用**：不能直接替代 `equivalence-gate.ts` 的 `surfaceSampleMaxDist`（后者要求 8×8 双向采样 + `projectPointOnFace` 求**最大**偏差，`closestPoints` 只给最小距离）；可用于快速剪枝/最近点诊断。 |

既有方法可选参数扩展：`makeCircleEdge(center, normal, radius, xDir?)`（增加方向参数）、`classifyPointOnFace(face, u, v, tolerance?)`、`approximatePoints(points, options?)`（degree 范围/平滑权重）。

## 3. faijs 0.60.0 API diff

- `@faicad/faijs/api` 导出相对 0.58.0 新增 10 个：`blueprintToProfileLoop`、`contourLoopToProfileLoop`、`curve2dToProfileSegs`、`curvesToProfileLoop`、`nativeToBspline`、`sectionProfile`、`subShapeExtents`、`subShapeVertices`、`topologyGraph`、`topologyGraphFromHandle`；无删除。
- 新模块：`api/contour-bridge.*`、`api/section-profile.*`、`api/subshape-extents.*`、`api/vector-extrude.*`、`api/nurbs/unperiodize.*`、`api/topology-graph/*`；`api/api-namespace.js` 已挂 `subShapeExtents/subShapeVertices/topologyGraph/sectionProfile` 等。
- faijs 0.60 内部使用新 occt 方法：`api/wire-on.js` 用 `isDegenerate` + `interpolateUVCurveOnSurface`（`cad.edgeOn/wireOn/faceOn`）；`api/section-profile.js` 用 `shapeTolerance`/`isDegenerate`；`api/subshape-extents.js` 用 `isDegenerate`。
- 仍缺失：`booleanFragments` / `connect` / `imprint` / `shapeString` 仍未提供，BOPTools 阶段 2B 方案（`docs/plans/2027-01-02-boptools-boolean-fragments-connect-upstream-plan.md`）继续保持等待上游，不改写入路径。

## 4. 代码改动

1. `src/archive-contract.ts`：`FAIJS_PACKAGE_VERSION` 0.58.0 → 0.60.0；`OCCT_WASM_PACKAGE_VERSION` 5.29.0 → 5.33.0。
2. `src/equivalence-gate.ts`：
   - `WitnessKernel` 增加可选 `isDegenerate?: (edge: BrepHandle) => boolean`（实机 `OcctKernel` 通过 cast 提供；fake kernel 自动回退）；
   - `degenerateEdgeCountOf` 在保留 `getLength(e) < 1e-7` 启发式的同时读取 `isDegenerate(e)` 标记，两者取并集计数；`isDegenerate` 调用异常按未标记处理并继续原逻辑。
3. `src/equivalence-gate-witness.test.ts`：新增“structural-witness uses occt-wasm 5.33 isDegenerate flag for degenerate edges”用例，验证有标记但长度非零的边计入退化边数并使见证以 `degenerate-seam-edge-count-mismatch` fail-closed。
4. `src/w17-faijs060-occt-methods.test.ts`：新增 1 个实机探针用例，在真实 5.33.1 内核上覆盖 6 个新公开方法：
   - 盒面 `wireEdgesOnFace` 返回 4 条边界边且 `isDegenerate=false`；
   - `shapeTolerance(face/edge/vertex)` 返回正的有限 mm 值（实测 1e-7）；
   - `curveOnSurfaceData(边界边, 平面面)` 返回 `kind='line'` 的 2D（`z=0`）pcurve；
   - 间距 50 的两个 10 宽盒体 `closestPoints` 距离 40，最近点 x=10/50；
   - 平面面 UV 对角线 `interpolateUVCurveOnSurface` 返回非空 `bspline` 边且长度 > 0；
   - `makeSphere(5)` 的 3 条边中 2 条退化边、`makeCone(5,0,10)` 的 3 条边中 1 条退化边被 `isDegenerate` 精确标记。

## 5. 验证

- `npm run typecheck`、`npm run lint`、`npm run build` 全部通过；build 重新生成 `dist/to-fcstd/native-assets/planegcs.wasm`（508,141 字节）。
- `npm run test:unit` 全量：**89 文件 1041 用例全绿**（原 88 文件 1039 + 新增 W17 探针 1 + witness 用例 1；W15/W16/archive-contract/brep-analytic 等全部保持通过）。
- fresh 转换冒烟（`out/w17-smoke-products.txt` → `out/w17-smoke.json/.md`，`--fresh --timeout 300`）：
  - `qq/benz.FCStd` CONVERTED（`import_brep` 52，与 W16 一致）；
  - `library2/068.FCStd` CONVERTED（`import_brep` 38，与 W16 一致）；
  - `qq/keys.FCStd` CONVERTED（`import_brep` 103，与 W16 一致）；
  - `library/015.FCStd`、`library/074.FCStd` CONVERTED（`library/074` 继续走 dressup 选择链路径）；
  - `library2/015.FCStd`（4.2 MB 大型模型）在本次 300s 冒烟超时上限内未完成（历史全量 census 的 fresh 超时上限为 1800s，该件既有记录为 CONVERTED / 1 import）；本轮未据此宣称回归或通过，完整 503 全量 census 未重跑。
- 未新增 roundtrip/v2 parity 条目：本轮为依赖升级与内核方法探针，未改变几何重建层级或产品结论（3 件 W16 样本 import 数逐项不变）。

## 6. 结论与后续

- 升级在单测、构建与代表产品 fresh 转换上兼容，没有改变已有转换结论；`isDegenerate` 已实际用于等价门退化边见证的精确化。
- 其余 5 个新方法（`shapeTolerance`、`wireEdgesOnFace`、`curveOnSurfaceData`、`interpolateUVCurveOnSurface`、`closestPoints`）当前不属于 W15/W16 平面面静态重建链路的必要输入，已在探针测试中锁定可用性；其中 pcurve/on-surface 三件套（`wireEdgesOnFace` / `curveOnSurfaceData` / `interpolateUVCurveOnSurface`）是后续 T-M 自由曲面面与 trimmed 边界重建的直接候选能力，`shapeTolerance`/`closestPoints` 作为诊断与门禁辅助。
- BOPTools 上游能力（`booleanFragments`/`connect`）与 Draft ShapeString 仍未在 0.60.0 提供，相关路径保持原 L3′ 合法终点。
