# W11：Draft BSpline / BezCurve 上游 L1 翻译实现

- 日期：2027-01-02
- 基线：`cef7374a`（W10 已双远端推送），`@faicad/faijs@0.58.0`
- 范围：阶段 2 A 类残余 `draftobjects.bspline.BSpline` 与 `draftobjects.bezcurve.BezCurve` 的 L1 参数化翻译；按 `docs/analysis/2027-01-02-draft-bspline-bezcurve-route-eval.md` 推荐路线实施。

## 1. 结论

- 新增 `src/draft-curve.ts`：纯静态读取 `Points`（PropertyVectorList 二进制：int32 小端计数 + count × 3 float64）、`Closed`、`Parameterization`、`Degree`，为每个精确匹配的 `Part::Part2DObjectPython` + `draftobjects.bspline.BSpline` / `draftobjects.bezcurve.BezCurve` 代理对象生成独立计划；不满足静态边界即计划失败，保持既有 L3′ `shape-asset`，不做运行期尝试。
- `src/feature-translate.ts` 增加 W11 分支：
  - BSpline（`Closed=false`、`Parameterization=1.0`，`len(Points) >= 2`）：发射 `cad.interpolateCurve(Points, {"periodic":false})`。
  - BezCurve（`Closed=false`、单段开放 `len(Points)-1 === Degree`）：先发射 `cad.nurbsCurve({ degree, poles: Points, knots:[0,1], multiplicities:[degree+1,degree+1] })` 到辅助变量 `<Name>__curve`，再 `cad.wireFromEdges([<Name>__curve])`，保持源对象 wire 拓扑。
- `src/codegen.ts` 渲染 `cad.wireFromEdges` 时把 inputs 渲染为数组实参；`src/convert.ts` 预计算并透传 `draftCurvePlans`。
- `src/to-fcstd/plan.ts` 把 `nurbsCurve` 补进 `MODELING_CALLEES` 与 `REGISTERED_COMPUTED_CALLEES`，使 BezCurve 生成的 faijs 可由 to-fcstd 回放。
- 语料 12 个产品、136 个对象中的 **131 个非平面 BSpline + 1 个 BezCurve = 132 个对象**全部转为 L1 原生；既有 4 个平面 BSpline 仍由 `draft-draw` L2 处理，结果未回退。

## 2. 12 产品实测（0.58.0 W10 基线 → W11）

数据来源：`out/w11-summary.json`（逐件重新转换并统计最终模型脚本中的 `cad.import_brep(` 调用与 `assets/*.brp` 文件数）。

| 产品 | W10 import 调用 | W11 import 调用 | 变化 | W10 `.brp` 资产 | W11 `.brp` 资产 | 变化 | W11 native |
|---|---:|---:|---:|---:|---:|---:|---|
| `library2/079.FCStd` | 9 | 8 | −1 | 9 | 8 | −1 | 1 BezCurve |
| `qq/01.FCStd` | 11 | 9 | −2 | 11 | 9 | −2 | 2 BSpline |
| `qq/02.FCStd` | 14 | 10 | −4 | 14 | 10 | −4 | 4 BSpline |
| `qq/benz.FCStd` | 68 | 68 | 0 | 68 | 68 | 0 | 0（2 个仍走 draft-draw L2） |
| `qq/demo.FCStd` | 21 | 21 | 0 | 21 | 21 | 0 | 0（2 个仍走 draft-draw L2） |
| `qq/face.FCStd` | 8 | 4 | −4 | 8 | 4 | −4 | 4 BSpline |
| `qq/ship.FCStd` | 23 | 21 | −2 | 23 | 21 | −2 | 2 BSpline |
| `qq/投影曲面示例.FCStd` | 4 | 4 | 0 | 9 | 8 | −1 | 1 BSpline |
| `qq/百花缭乱.FCStd` | 116 | 5 | −111 | 141 | 30 | −111 | 111 BSpline |
| `qq/绿松石吊坠案例.FCStd` | 2 | 2 | 0 | 13 | 11 | −2 | 2 BSpline |
| `qq/艺术瓶子纹理.FCStd` | 26 | 23 | −3 | 42 | 38 | −4 | 4 BSpline |
| `qq/艺术瓶子纹理2.FCStd` | 2 | 2 | 0 | 13 | 12 | −1 | 1 BSpline |
| **合计** | **304** | **177** | **−127** | **372** | **240** | **−132** | **131 BSpline + 1 BezCurve** |

说明：评估报告按每对象各减 1 次 import 预估 132 次；实测 `.brp` 资产正好减少 132 个，但最终可执行脚本中 `cad.import_brep` 调用减少 **127 次**，差 5 次来自部分对象原本不在最终脚本可达调用中（如 `qq/绿松石吊坠案例` 的 2 个 BSpline、`qq/投影曲面示例` 1 个、`qq/艺术瓶子纹理2` 1 个、`qq/艺术瓶子纹理` 1 个）；`qq/绿松石吊坠案例` 仍为 2 次 import（Body 与 Connect 的残余），未达到 0 import，需由后续阶段继续消除。评估文档已同步实测数据。

## 3. 静态边界与拒绝矩阵

| 输入条件 | 静态结论 |
|---|---|
| 非精确 proxy（module/class 不匹配、旧别名 `Draft._BSpline`） | 不进入 W11 分支，保持原路径 |
| `Closed=true` | 计划失败 `closed-unsupported` → L3′ `shape-asset: draft-curve-closed-unsupported` |
| BSpline `Parameterization` 缺失 | `parameterization-missing` → L3′ |
| BSpline `Parameterization != 1.0` | `parameterization-unsupported:<v>` → L3′ |
| Points 成员缺失/文件缺失/计数或字节长度不符/非有限数 | `points-member-missing` / `points-malformed` 等 → L3′ |
| `len(Points) < 2` | `points-too-few:<n>` → L3′ |
| BezCurve `Degree` 非正整数 | `degree-invalid:<v>` → L3′ |
| BezCurve 多段（`len(Points)-1 !== Degree`） | `multisegment-unsupported:points=,degree=` → L3′ |

`Closed=true`、多段 BezCurve 与 `Parameterization != 1.0` 的 L1 支持留待语料出现时另开静态方案；当前语料 136/136 均在已支持范围内。

## 4. 验证

- 单测：新增 `src/w11-draft-curve.test.ts`（9 测试）覆盖 proxy 识别、VectorList 二进制精确解码/畸形拒绝、BSpline 计划与拒绝矩阵、BezCurve 单段/多段/Closed/Degree、翻译分支、L3′ 回退与 codegen 渲染（含 `cad.wireFromEdges([BezCurve__curve])`）；同步修正 W8/W9/W10/CompoundFilter/feature-translate/codegen 中按 `translateObject`/`generateModel` arity 注入末尾计划参数的测试索引偏移。
- 全量单测：**82 文件 1013 测试全绿**（`out/w11-unit.log`）。
- `npm run typecheck`、`npm run lint`、`npm run build` 通过。
- Roundtrip gate：`../library2/079.FCStd` PASS（roots 3 / regenerated 13 / matched 3，`out/w11-roundtrip-079.json`），已按顺序插入 `scripts/roundtrip-pass.txt`；`../qq/01.FCStd` PASS（已有条目）；`../qq/face.FCStd` PASS（无 root，未新增清单条目）。
- FreeCAD v2 parity：`library2/079.FCStd` **1/1 MATCH**（`out/w11-parity/parity.jsonl`，`fcstd-parity-v2 gate PASS`）；该产品包含 BezCurve 经 `cad.nurbsCurve` + `cad.wireFromEdges` 重建并被扫掠消费的根几何。
- Gate 认证：`qq/01` mapping gate `targets=2, certified=2, fallback=0`；`qq/百花缭乱` `targets=126, certified=111, fallback=5`（111 个 BSpline 目标全部 certified，5 个既有 fallback 为其他对象）；`library2/079` `targets=1, certified=1`。
- 几何等价依据沿用评估阶段 `out/bspline-eval/compare.json`：136/136 精确（BSpline 最大差 `4.466e-18`，BezCurve 差 0）。

## 5. 产物

- 代码：`src/draft-curve.ts`（新增）、`src/feature-translate.ts`、`src/codegen.ts`、`src/convert.ts`、`src/to-fcstd/plan.ts`、`src/w11-draft-curve.test.ts`（新增）
- 测试同步：`src/w8-proxies.test.ts`、`src/w9-arch-component.test.ts`、`src/w10-arch-panel-structure.test.ts`、`src/compound-filter.test.ts`、`src/feature-translate.test.ts`、`src/codegen.test.ts`
- 证据：`out/w11-summary.json`、`out/w11-roundtrip-079.json`、`out/w11-roundtrip-01.json`、`out/w11-roundtrip-face.json`、`out/w11-parity/parity.jsonl`、`out/w11-unit.log`、`out/w11-typecheck.log`、`out/w11-lint.log`、`out/w11-build.log`
- 清单：`scripts/roundtrip-pass.txt` 新增 `../library2/079.FCStd`（位于 `073` 与 `085` 之间）
