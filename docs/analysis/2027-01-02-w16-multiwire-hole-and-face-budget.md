# W16 — 多 wire 曲线孔平面面（qq/benz Cut003）与孤立平面面复杂度预算（library2/068 Face008）

- 日期：2027-01-02
- 依赖：`@faicad/faijs` 0.58.0（`node_modules/@faicad/faijs` 实体目录）
- 对应 W15 后续（`docs/analysis/2027-01-02-w15-curved-planar-face.md` §6）：
  1. 多 wire 曲线孔平面面：把孔包含探针升级为曲线点包含判定后开放（qq/benz Cut003）。
  2. `library2/068` Face008 / `path3051002` 342 边受 `too-complex` TShapes 预算限制。

## 1. 实现

### 1.1 曲线点包含判定（`src/rebuild/brep-analytic.ts`）

- `tryFaceTier` 的轮廓分类不再使用直线多边形探针（旧 `probeOfContour` 把首段强转为 `DraftLineSegment` 取弦中点，`pointInLineContour` 只按直线段做交叉数判定）。新增 `faijsBlueprintOfContour` / `emittedContourRecord`：按脚本发射边界（line；arc 下沉为 `centerStartEndArc`，整圆拆两半圆弧并重投影终点；spline 保留精确 NURBS 数据与 `first/last` trim）构造发射段记录，交给 faijs 自己的 `toContourBlueprints`（`@faicad/faijs/api/profile`）生成 `Blueprint`；弧退化/端点不一致等运行期会拒绝的轮廓在转换期由 `profileSegToCurve` 抛出并被捕获为 `no-solid:face-contour-invalid`，保持“运行期失败不可能发生”。
- 探针点 `probeOfBlueprint` 与 faijs `organiseBlueprints` 的 `addContainmentInfo` 完全一致：取轮廓第一条 `curve2d` 的 `curveBounds` 参数域中点再用 `evaluateCurve2d` 求值；包含判定直接调用 `Blueprint.isInside(probe)`（`@faicad/faijs/geometry2d`，边界算外部、曲线相交奇偶），与运行期同一套曲线点包含实现。
- 放开单面多 wire 的曲线布局：W15 的 `kind !== 'line' && (faces.length > 1 || wires.length > 1)` 改为 `kind !== 'line' && faces.length > 1`；多面曲线复合体仍保持原 fail-closed `no-solid:face-edge-curve-unsupported:<kind>`。外轮廓/孔必须每面恰有一个未包含的外轮廓、其余轮廓恰被该外轮廓包含，否则 `no-solid:face-nesting-unsupported` / 构造性验证失败仍拒绝；面积+质心 1e-6 构造性验证与发射同核证书不变。
- 实测 `qq/benz` `PartShape81.brp`（Cut003）：1 个平面面、2 个 wire、每 wire 1 条整圆边（TShapes 7、3.4 KB），W16 后分析为 `face` tier，两条闭合 arc 轮廓（1+1 段），构造性验证通过。

### 1.2 零 solid 孤立平面面的复杂度预算放行（`src/rebuild/brep-analytic.ts`）

- 原逻辑：`legacyTooComplex = brpText.length > 1_000_000 || tShapesCount > 400`；零 solid 形状在越过提升包络硬门（>2MB / >8000 TShapes）与提升包络上限（>400KB / >1200 TShapes）后，只要 `legacyTooComplex` 就在进入 `analyzeNoSolidShape` 前返回 `too-complex`。
- W16：在提升包络内（≤400KB 且 ≤1200 TShapes），仅当 `getShapeType(handle)==='face'`、`faces.length===1` 且 `surfaceType(face)==='plane'` 时放行进入 `analyzeNoSolidShape` → `tryFaceTier`；其它超 400 TShapes 的零 solid 形状（包括多面平面 compound）仍返回 `too-complex`，单实体 solid 的 `too-complex` 判定与硬门不变。
- 实测 `library2/068` `PartShape23.brp`（Face008 / `path3051002`）：164,276 字节、TShapes 686、solid 0 / face 1 / wire 1 / 342 边（330 bezier + 12 bspline），W16 后分析为 `face` tier 单闭合 spline 轮廓 342 段，转换期耗时约 0.3–0.4s。

## 2. 验证

- `npm run typecheck`、`npm run lint`、`npm run build` 通过。
- `npm run test:unit` 全量：**88 文件 1039 用例全绿**（新增 `src/w16-multiwire-face-budget.test.ts` 3 用例：真实 benz `PartShape81.brp` 双圆多 wire 面、真实 068 `PartShape23.brp` 342 边孤立平面面、以及 60 个平移平面面 compound 越过 legacy 400 TShapes 仍 `too-complex` 的范围守卫；既有 `src/brep-analytic.test.ts` 28 用例与 W15 2 用例保持通过）。
- 3 件受影响产品 fresh 转换（`out/w16-products.txt` → `out/w16-convert.json/.md`，`--fresh --timeout 300`）：3/3 `CONVERTED`、`failed=0`；`sketchOnPlane` 37；`import_brep` 合计 **193**（W15 同 3 件 195），净 **−2**：
  - `qq/benz` 53→52（Cut003 双圆多 wire 面转为 `sketchOnPlane`）；
  - `library2/068` 39→38（Face008 342 边面转为 `sketchOnPlane`）；
  - `qq/keys` 103→103（剩余曲线面 `PartShape179` 属 CompoundFilter 代理 Shape 路径，不经 raw face tier，行为不变；单独调用 `analyzePartFeatureBrp` 已可判为 2 轮廓 `face`）。
- census 叠加（`out/census-058-w16.json/.md`：W15 聚合 + 本轮 3 件 fresh 重跑）：**503/503 成功分析、0 失败；含 import 331 件、零 import 172 件、`import_brep` 调用 2392 次、`.brp` 资产 3188 个、`sketchOnPlane` 4198 次**（相对 W15：调用 −2、资产 −2、sketchOnPlane +2）。
- 未新增 roundtrip/v2 parity 条目：`qq/benz`、`library2/068`、`qq/keys` 仍不在 `scripts/roundtrip-pass.txt`（整件 roundtrip 仍受既有无关联失败影响），本轮验收为转换成功、转换期构造性验证、同核等价门与单测证据；按 W15 同样口径不伪报 MATCH。

## 3. 后续

- `qq/keys` 剩余曲线面位于 CompoundFilter 代理路径（`PartShape179.brp`：2 wire、16 边 line+bspline）而非 raw BREP 对象；如需消除对应 import 需在代理路径评估（不属本 tier 静态界面）。
- 其他 raw 层：T-M 自由曲面面、T-A 多实体分解、trimmed bspline（`qq/keys` 3 边）仍按各自 tier 评估；BOPTools `FeatureBooleanFragments`/`FeatureConnect` 与 Draft ShapeString 仍等待上游能力。
