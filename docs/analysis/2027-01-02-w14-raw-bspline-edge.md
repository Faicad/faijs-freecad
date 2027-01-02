# W14：原始单边 B-spline 曲线（未裁剪）精确重建 + census 增量刷新

- 日期：2027-01-02
- 仓库：`C:\my\faijs-freecad`（HEAD 基线 `511cecbe`，W13 已推送）
- faijs：`node_modules/@faicad/faijs` = `0.58.0`
- 范围：Stage 3 raw BREP T-N 中 top 为单独一条 `bspline` 边的 `Part::Feature`（90 个对象 / 8 个产品）

## 1. 结论

- 扩展 `src/rebuild/edge-rebuild.ts`：`analyzeSingleEdgeShape` 对单条 `bspline` 边读取保存态 NURBS 控制数据（`degree` / `knots` / `multiplicities` / `poles`），在转换期静态校验后生成 `EdgeNurbsRebuild`。
- 发射 `cad.nurbsCurve({ degree, poles, knots, multiplicities })`（逐极点/节点精确重建，不是采样逼近），并复用 W13 的同核等价门 `rehearseEdge` surface 通道证书；门禁失败整对象回退 L3′ shape-asset。
- 8 个目标产品全部 `ok=true, gaps=[]`，`import_brep` 调用合计 **−87**（411→324），`.brp` 资产同步 **−87**：

| 产品 | W13 imports | W14 imports | 变化 | 发射 `cad.nurbsCurve` |
|---|---:|---:|---:|---:|
| `qq/benz.FCStd` | 67 | 57 | −10 | 10 |
| `qq/buick022.FCStd` | 68 | 54 | −14 | 14 |
| `qq/demo.FCStd` | 21 | 13 | −8 | 8 |
| `qq/doorsurface.FCStd` | 28 | 26 | −2 | 2 |
| `qq/keys.FCStd` | 140 | 104 | −36 | 36 |
| `qq/NewMI.FCStd` | 32 | 22 | −10 | 10 |
| `qq/ship.FCStd` | 21 | 20 | −1 | 1 |
| `qq/testaglin.FCStd` | 34 | 28 | −6 | 6 |

- 语料扫描（90 个单边 bspline）：87 个为完整参数域、非有理（`rational=false`）、非周期（`periodic=false`）；3 个被裁剪（`qq/keys` 的 `Slice002_child013`、`Slice002_child015`、`Slice007_child004`）拒绝重建并保持 L3′，不发射近似曲线。全量 87 个候选逐个通过同核等价门（样本抽查 degree 8/275 极点闭合曲线 ~66ms 通过）。

## 2. 静态判定口径（转换期，无运行期试探）

`analyzeSingleEdgeShape` 对 `curve === 'bspline'` 调用 `analyzeNurbsEdge`：

1. 必须能从转换期内核读取 `getNurbsCurveData(edge)`；缺失/null/抛错 → `no-solid:edge-nurbs-data-unavailable:bspline` 或 `no-solid:edge-nurbs-data-unreadable:bspline`。
2. 仅接受非有理、非周期曲线：`rational === true` 或非空 `weights` → `no-solid:edge-nurbs-rational-unsupported:bspline`；`periodic === true` → `no-solid:edge-nurbs-periodic-unsupported:bspline`。
3. 控制数据必须完整合法：整数 `degree >= 1`；`poles` 为 3 的倍数且全部有限；`knots` 至少 2 个、严格递增且有限；`multiplicities` 与 knots 等长、每个为正整数且 `<= degree + 1`；`sum(multiplicities) === degree + poles.length / 3 + 1`；否则 `no-solid:edge-nurbs-data-invalid:bspline`。
4. 参数域检查：`curveParameters(edge)` 的 `[first, last]` 必须与 `knots[0] .. knots[knots.length-1]` 在相对 `1e-9` 误差内一致；被裁剪的边返回 `no-solid:edge-nurbs-trimmed:bspline`，保持 L3′（不发射未裁剪的母曲线）。
5. 发射与验收：`feature-translate.ts` 以单条 `cad.nurbsCurve` 发射（reason `brep-rebuilt:edge`）；`emit-rehearsal.ts` 的 `renderEdgeSource` 用同一组数值渲染 `cad.nurbsCurve`，`rehearseEdge` 走 `GATE_TOLERANCE=1e-8` surface 通道证书。`to-fcstd` 的 `nurbsCurve` 白名单在 W11 已存在，本批无需改动。

## 3. 改动文件

- 修改：`src/rebuild/edge-rebuild.ts`（`EdgeNurbsRebuild` + `EdgeNurbsCurveData` + `analyzeNurbsEdge`）、`src/feature-translate.ts`（edge 分支新增 `cad.nurbsCurve` 发射）、`src/rebuild/emit-rehearsal.ts`（`renderEdgeSource` 新增 bspline 分支）
- 新增：`src/w14-raw-bspline-edge.test.ts`（5 用例：完整基曲线重建、多跨高次曲线、trimmed 拒绝、rational/periodic/unavailable/unreadable/malformed 拒绝、`cad.nurbsCurve` 发射）
- 修改：`src/w13-raw-edge.test.ts`（bspline 缺失 NURBS 数据的预期更新为 `no-solid:edge-nurbs-data-unavailable:bspline`）
- 文档：`docs/analysis/2027-01-02-w14-raw-bspline-edge.md`；计划文档同步 W14 快照与记录

## 4. 验证与数据

- 定向单测：`npx vitest run src/w13-raw-edge.test.ts src/w14-raw-bspline-edge.test.ts`（11/11）；最终代码全量验证结果见下方「最终验收」。
- 8 件 fresh 转换（`out/w14-convert.json/.md`）：8/8 `CONVERTED`、`failed=0`；合计 `import_brep` 411→324；`nurbsCurve` 在受影响产品中分别出现 10/14/8/2/36/10/1/6 次。
- roundtrip（`out/w14-roundtrip.json`）：受影响且已在 `scripts/roundtrip-pass.txt` 的 `../qq/ship.FCStd`、`../qq/testaglin.FCStd` **2/2 PASS**（`fail=0, skip=0`）；`scripts/roundtrip-pass.txt` 无需新增条目。
- FreeCAD v2 parity（`out/w14-parity/`）：`qq/ship.FCStd`、`qq/testaglin.FCStd` **2/2 MATCH**（gate PASS）。
- census 叠加：`out/census-058-w14.json/.md`（W13 全量 503 行 + 本次 8 件 W14 重跑叠加）——**503/503 成功分析、0 失败；含 import 331 件、零 import 172 件、`import_brep` 调用 2408、`.brp` 资产 3204、`.contour` 120；`nurbsCurve` 全量 88 次（W14 新增 87 + W11 既有 1）**。相对 W13（2495 调用 / 3291 `.brp`）净 −87 / −87；含 import 产品数与零 import 产品数持平（本轮未使整件归零）。

## 5. 最终验收

- `npm run typecheck`、`npm run lint`、`npm run build` 通过。
- `npm run test:unit` 全量：**86 文件 1034 用例全绿**（含新增 `src/w14-raw-bspline-edge.test.ts` 5 用例与更新后的 `src/w13-raw-edge.test.ts` 6 用例）。

## 6. 后续

- `qq/keys` 剩余 2 个 trimmed bspline 边（另 1 个 degree=1 trimmed 边）若继续消除，需要 `cad.segmentCurve` 裁剪链路并补齐 `to-fcstd` 支持/验证；本批按 fail-closed 保持 L3′。
- 其他 raw 层：T-C（87 行单解析实体）、T-A（90 行多实体分解）、T-M/T-K（自由曲面/平面样条边界）、T-N 的 wire/compound（多边链）仍按各自 tier 评估；BOPTools `FeatureBooleanFragments`/`FeatureConnect` 与 Draft ShapeString 仍等待上游能力。
