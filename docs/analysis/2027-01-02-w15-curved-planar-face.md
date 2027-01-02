# W15：曲线边界平面面（circle / bezier / bspline）解析重建 + census 增量刷新

- 日期：2027-01-02
- 仓库：`C:\my\faijs-freecad`（HEAD 基线 `9237e251`，W14 已推送）
- faijs：`node_modules/@faicad/faijs` = `0.58.0`
- 范围：Stage 3 raw BREP T-K `planar face / compound of planar faces` 中带解析曲线边界的平面面（`library2/068`、`qq/benz`、`qq/keys`）

## 1. 结论

- 扩展现有 `face` tier（`tryFaceTier`）：此前只接受全部边为 `line` 的平面面；W15 起，**单面且单 wire** 的平面面可接受 `line / circle / bezier / bspline` 边：
  - 复用 `readDraftEdge` 精确读取每条边（圆整圆/圆弧→`arc`，bezier/bspline→带 `degree/poles/knots/multiplicities/first/last` 的 `spline`，不采样、不细分）；
  - 与 wire tier 一样用 `chainDraftEdges` 闭合、按 `sketchOnPlane` 同一平面框架投影；
  - 构造期验证在 kernel 中精确重建同一轮廓并比较面积 + 质心（1e-6 相对）：整圆 `makeCircleEdge`、圆弧三点 `makeArcEdge`、bezier/bspline `makeBSplineEdge` + 与 faijs `trimEdge` 相同的 `curveSplit` 裁剪；失败即 `no-solid:face-verify-mismatch` 拒绝，不发射。
- 多面/多 wire 的曲线边界（如带曲线孔的平面面）仍保持 fail-closed：返回 `no-solid:face-edge-curve-unsupported:<kind>`，因为现有孔包含判定仍是直线多边形探针；椭圆等未支持曲线同样保持该 gap。
- 3 个当前工作树重转产品全部 `ok=true, gaps=[]`，`import_brep` 调用合计 **−14**（2408→2394）：

| 产品 | W14 imports | W15 imports | 变化 | 新增 `sketchOnPlane` |
|---|---:|---:|---:|---:|
| `library2/068.FCStd` | 48 | 39 | −9 | 12→21 |
| `qq/benz.FCStd` | 57 | 53 | −4 | 6→10 |
| `qq/keys.FCStd` | 104 | 103 | −1 | 3→4 |

- 明细：
  - `library2/068`：`Face`、`Face001`–`Face007`、`Face009` 共 9 个平面面转为精确样条轮廓 `sketchOnPlane`；`Face008`（`PartShape23.brp`，342 条边）仍为 `too-complex`（TShapes 超预算）保持 L3′。
  - `qq/benz`：T-K 的 5 个对象中 `Cut005`、`Cut006`、`Cut007`、`Cut008` 4 个曲线边界平面面转为 `sketchOnPlane`；`Cut003` 为 2 个圆边界的多 wire 面，按新口径 fail-closed 保持 L3′。
  - `qq/keys`：`Face`（4 line + 4 bspline）转为 `sketchOnPlane`；其余两个曲线面为多 wire/未支持布局保持 import。
- 全量 census 叠加刷新为 `out/census-058-w15.json/.md`：**503/503 成功分析、0 失败；含 import 331 件、零 import 172 件；`import_brep` 调用 2394 次（较 W14 −14）、`.brp` 资产 3190 个（−14）、`sketchOnPlane` 4196 次（+14）**；`cad.nurbsCurve` 维持 88 次。

## 2. 静态判定口径（转换期，无运行期试探）

`tryFaceTier`（`src/rebuild/brep-analytic.ts`）：

1. 曲线边只允许 `line / circle / bezier / bspline`；其它 `curveType` 立即 `no-solid:face-edge-curve-unsupported:<kind>`。
2. 出现非 `line` 边时，只允许 `faces.length === 1 && wires.length === 1`；否则保持同一 gap 原因（传统直线多面/孔面不受影响）。
3. 平面框架 `xAxis` 取首条边弦向量在平面内投影；弦退化（如闭合单曲线）时取参数 1/3 处点相对首点向量；仍退化时用与法向正交的确定参考向量。全直线面与旧实现同帧。
4. 非直线边走 `readDraftEdge(draftKernel, edge, mapPoint)`；读取失败返回 `no-solid:face-edge-unreadable:<kind>`；`chainDraftEdges` 仍要求一个闭合 contour。
5. 构造性验证 `wireOf`：
   - `line`：`makeLineEdge`；
   - `arc`：端点重合（整圆）→ `makeCircleEdge(center, normal, radius)`；否则按 `ccw` 扫角取中点 → `makeArcEdge(start, mid, end)`；
   - `spline`：用 2D 控制点经 `p3` 提升为 3D `poles`，`makeBSplineEdge(poles, weights||[], knots, multiplicities, degree, periodic)`，然后按 basis domain 与 `first/last`：先切 `last` 取左段、再切 `first` 取右段（与 faijs `lift-on-plane.trimEdge` 一致；边界等于域端时不切）。
   - 面积与质心必须与源面 1e-6 相对一致；任何 kernel 构造异常在 `try` 中转为 `no-solid:face-verify-mismatch`，不发射。
6. 发射仍为既有 `cad.sketchOnPlane({ contours, plane })`；转换期同核等价门（1e-8 surface 通道，`certifyGeneratedProduct`）成功才保留，否则冻结回 L3′。

## 3. 改动文件

- 修改：`src/rebuild/brep-analytic.ts`（`tryFaceTier` 曲线边支持 + `firstAxisFrom` + `makeCircleEdge/makeBSplineEdge/curveSplit` kernel 接口 + 构造性验证）
- 修改：`src/brep-analytic.test.ts`（原「circle-bounded planar face refuses curve identity」断言更新为 W15 face tier arc 轮廓，保留并强化单位/半径断言）
- 新增：`src/w15-curved-planar-face.test.ts`（真实 `library2/068` 成员 `PartShape15.brp` 14 bezier 边、`PartShape21.brp` 76 边混合 bezier/bspline 平面面的解析重建单测）
- 文档：`docs/analysis/2027-01-02-w15-curved-planar-face.md`；计划文档同步 W15 快照与记录

## 4. 验证与数据

- 定向单测：`npx vitest run src/brep-analytic.test.ts src/w15-curved-planar-face.test.ts`（30/30，其中 W15 新文件 2 用例）。
- 3 件 fresh 转换（`out/w15-convert.json`、`out/w15-keys-convert.json`）：3/3 `CONVERTED`，`failed=0`，`ok=true,gaps=[]`；产物确认 `library2/068` 有 9 个 `Face*` 为 `cad.sketchOnPlane`、`qq/benz` 4 个 Cut 为 `cad.sketchOnPlane`、`qq/keys` `Face` 为 `cad.sketchOnPlane`；14 个新对象均通过转换期同核等价门（未通过会回退 import）。
- 三件均不在 `scripts/roundtrip-pass.txt`（整件 roundtrip 仍受既有无关联失败影响，本轮不新增 MATCH 条目，`scripts/roundtrip-pass.txt` 未改）。
- census 叠加：`out/census-058-w15.json/.md`（W14 全量 503 行 + 本次 3 件 W15 重跑叠加）——**503/503 成功分析、0 失败；含 import 331、零 import 172；`import_brep` 调用 2394、`.brp` 资产 3190、`.contour` 120；`sketchOnPlane` 4196、`createSketch` 1966、`profile` 25**。相对 W14（2408 调用 / 3204 `.brp` / 4182 sketchOnPlane）净 −14 / −14 / +14。

## 5. 最终验收

- `npm run typecheck`、`npm run lint`、`npm run build` 通过。
- `npm run test:unit` 全量：**87 文件 1036 用例全绿**（含新增 `src/w15-curved-planar-face.test.ts` 2 用例与更新后的 `src/brep-analytic.test.ts` 28 用例）。

## 6. 后续

- 多 wire 曲线孔平面面（如 `Cut003`）需把孔包含探针升级为曲线点包含判定（或改为复用含曲线轮廓的 `organiseBlueprints` 等价检查）后再开放。
- `library2/068` `Face008` / `path3051002`（342 边）受 `too-complex` TShapes 预算限制，保持 L3′；如需重建需评估解析路径的复杂度预算或简化。
- 其他 raw 层：T-M 自由曲面面、T-A 多实体分解、T-N 多边 wire/compound 与 trimmed bspline（`qq/keys` 3 边）仍按各自 tier 评估；BOPTools `FeatureBooleanFragments`/`FeatureConnect` 与 Draft ShapeString 仍等待上游能力。
