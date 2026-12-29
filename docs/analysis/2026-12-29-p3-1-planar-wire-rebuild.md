# P3-1 平面 wire 解析重建落地记录（2026-12-29）

> 对应优先级：`docs/analysis/2026-12-29-p3-raw-shape-classification-spike.md` §4 P3-1。
> 上游方案：`docs/plans/2026-12-28-import-brep-reduction-plan.md`（import 减量、L1→L2→L3′、无运行期尝试）。
> 范围：只处理 **top `wire`** 以及 **仅由 wire 构成且无 loose edge 的 `compound`**；裸 `edge` / edge-only compound 不纳入（`sketchOnPlane(as:'wire')` 会把单边变成 1 条 wire，拓扑不等价，且 `to-fcstd` 尚无独立 edge/circleArc/nurbsCurve 根分支）。后者的静态子边/edge lineage 仍按 `docs/plans/2026-12-29-static-subelement-edge-lineage-plan.md` 另立能力推进。

## 1. 实现

### 1.1 静态分析 `src/rebuild/wire-rebuild.ts`

- 入口 `analyzePlanarWireShape(kernel, handle)`：转换期静态读取无实体冻结 Shape，不修改文件、不运行生成脚本。
- 拓扑门：
  - `top === 'wire'` 或 `top === 'compound'`；
  - 必须存在 TopAbs wire，且每条 wire 至少 1 条边；
  - 纯 wire 要求 wire 覆盖边数等于全形状边数；compound 要求所有 wire 边覆盖全部边（`wire-compound-loose-edges` 直接 gap）；
  - 不满足即返回明确 `no-solid:*` gap，保持旧口径。
- 曲线门：只接受 `line` / `circle` / `bezier` / `bspline`；其他曲线类型直接 gap，不做 tessellation 近似。
- 平面门：
  - 每条边采样参数区间 5 点；`bezier` / `bspline` 额外读取 NURBS 控制点（利用凸包约束整条曲线）；
  - `planarTol = 1e-4 + 1e-5 * extent`；
  - 用最远点 + 最大垂距构造确定性平面框架 `{ origin, normal, xAxis }`；共线单线/共线链退化为含该直线的确定性平面（避免非唯一平面帧）。
- 轮廓重建：把三维曲线投影到平面帧后复用 `draft-draw.ts` 的 `readDraftEdge` + `chainDraftEdges`，保留 `line` / `arc` / `spline`（spline 带 degree、poles、knots、multiplicities、periodic、weights、first/last、trim）；每条源 wire 生成一条 contour，chain 数 ≠1 判 `no-solid:wire-split-contours`。

### 1.2 发射 `src/feature-translate.ts`

- `WireRebuild` tier 接在 `face` tier 之后：每个对象发射**一条** `cad.sketchOnPlane`，`out: obj.name`，`params.as: 'wire'`，`params.plane` 使用静态平面框架；contours 经 `prepareContoursForEmission` 处理；`attachDocConsumes` 保持文档消费关系；reason `brep-rebuilt:wire`。

### 1.3 转换期排练 + 同核门 `src/rebuild/emit-rehearsal.ts` / `src/convert.ts`

- `renderWireSource` 与 `rehearseWire(plan, opts)`：用与正式发射一致的 `prepareContoursForEmission` / segment 序列化渲染 `sketchOnPlane(as:'wire')`，缺源 `.brp` 返回 `missing-source-brep`，由 `certifyEmission({ channel:'surface', tolerance:GATE_TOLERANCE })` 同核出证；失败在 convert 中记录 `emit-chain-unsupported:*` 并回退 L3′。
- 根/复合成员 gate 的 `gateSources` 对 wire tier 显式使用 **surface 通道**（无实体形状默认 solid 通道会因缺体积冻结已排练 wire）。
- 根级 product gate 遇到多模块运行期错误时，已通过单链排练（`gateCertificates.ok`）的对象不连坐冻结，先冻结其余目标重生成；若只剩这些对象仍失败，`!changed` 的 pending 分支会将其整体冻结回 L3′（保持 fail-closed）。该处理使 `library2/014` 在修复自身 wire 通道后可保留 `path5700_8` 参数化，同时其余对象按既有门结果冻结。

### 1.4 下游消费 `src/codegen.ts`（G-wire）

- `cad.extrude` 的 wire 基座现在识别三类来源并插入一次 `cad.faceFromWire`：原有 `cad.import_brep`、`cad.place` 包装，以及 `cad.sketchOnPlane(..., as:'wire')`。
- 这对 `library2/069` 的 `Scale__place` 路径也解除原先「placed wire 未识别导致 extrude 门失败→整产品冻结」的问题，使下游参数化对象能在同核 gate 中获证。

### 1.5 配套测试

- `src/brep-analytic.test.ts`：`wire-bspline.brp` 从旧 gap 期望更新为 `tier:'wire'`（1 contour、open、degree 2 spline、6 poles、±z plane）。
- `src/feature-translate.test.ts`：新增 `P3-1 Part::Feature planar wire rebuild` 发射单测，断言单条 `cad.sketchOnPlane`、`as:'wire'`、plane 参数与 line+spline 段保持。

## 2. 真实样本验证（当前构建 + FreeCAD 1.1.3 v2 parity）

| 样本 | 基线（`630c927a` 的 dist） | 本轮结果 | 验证 |
|---|---|---|---|
| `library/015` | imports 28，l3Prime 28，wire rebuilt 0 | imports **12**，l3Prime **12**，16 个 `path*` 为 `brep-rebuilt:wire`；`sketchOnPlane` 16，`gateSummary targets=59 certified=51 fallback=8` | roundtrip PASS、FreeCAD v2 parity MATCH（本文件提交前按最新构建复跑） |
| `library2/014` | imports 4，l3Prime 11 | imports **3**，l3Prime **10**；`path5700_8` (191 edges) `brep-rebuilt:wire`，surface 证书 PASS，`gateSummary targets=13 certified=1 fallback=10 internal=2` | roundtrip PASS、FreeCAD v2 parity MATCH（`014-roundtrip2.json` / `014-parity2`） |
| `library2/069` | imports 8，l3Prime 8 | imports **2**，l3Prime **2**；`path3087` (24 edges) `brep-rebuilt:wire`，`gateSummary targets=7 certified=5 fallback=2`；另 G-wire 对 `cad.place` 支持使下游参数化对象获证 | roundtrip PASS、FreeCAD v2 parity MATCH（`069-roundtrip2.json` / `069-parity2`） |
| `qq/keys` | imports 194，wire rebuilt 0（旧测试） | imports **194**，wire rebuilt **0**；`Slice002_child*` 等 edge-only 对象保持 `shape-asset`/L3′ gap，不再误发 wire；`gateSummary targets=12 certified=0 fallback=12` | 转换 ok，无回归降级；未新增 MATCH |
| `library2/068` | 基线转换超过 72s（观察中停止，未完成） | 当前转换超过 60s 仍未完成；`analyzePartFeatureBrp` 中 30 个 Part::Feature/MultiCommon 仅 ~2.6s，`path3051002` (342 edges) 在 wire 分析阶段即快速判 gap，耗时发生在根 gate 执行 33 个目标的产品；不能当作已通过样本 | 未完成验证，不计入覆盖率 |

说明：
- `library/015` 已在 `scripts/roundtrip-pass.txt`（第 25 行 `015.FCStd`）；本轮把 `../library2/014.FCStd`、`../library2/069.FCStd` 追加到清单末尾（相对 `fixtures/library` corpus 可解析到 `fixtures/library2/*`），使新 MATCH 样本进入 CI 全量清单。
- `library2/068` 的慢点位于基线同样存在的根 gate/product 执行规模（基线 dist 也超过 72s），不是本次 342-edge wire 分析耗时；后续需单独优化 gate 执行/目标选择，不在 P3-1 冒充通过。

## 3. 残留与边界

- 裸 edge / edge-only compound（T-O 全部对象）未落地，保留旧 gap/L3′；若后续要做需先解决 faijs 回环对独立 edge 根的支持，或归入静态子边能力。
- 非平面 wire（含 3D bspline wire）、超出容差平面判据的 wire 保持 gap/L3′。
- 超大/多目标产品在根 gate 执行阶段仍可能慢（如 `library2/068`），与 wire 重建本身无关；不能以超时样本作为成功依据。
