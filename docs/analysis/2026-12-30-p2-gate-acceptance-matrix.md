# P2 放行门槛验收矩阵与内部基座 FaceN 见证（2026-12-30）

关联方案：`docs/plans/2026-12-29-static-subelement-edge-lineage-plan.md` §4.1 / §6。

## 1. 结论摘要

- **P2 放行门槛按 §4.1 逐条评审：条件 1、3 满足；条件 2 为 3/4 类真实样本通过，placed-import 子元素类无真实产品证据；因此 P2 大改继续保持不启动（条件 4 fail-closed）。**
- 本轮补齐了 S3 残留的“参数化内部基座 FaceN 全序列签名见证”转换期 probe：
  - `library/053.FCStd` 由 `L3=4 / importCalls=2` 收敛到 `L3=3 / importCalls=1`，`filletEdgeN` 3 条（`Fillet008(Fillet003)` 链全部走 C2 参数化见证），`roundtrip PASS`，FreeCAD 26.3.0 parity v2 **MATCH**（worst=0）。
  - `library2/088.FCStd` 的 `Pad004` 见证失败（`edge12 point[0][1] 750 != 150`）后保持显式回退 `fillet-face-expand-ordinal-unproven:Pad004`，证明失败仍 fail-closed。
- 未新增 MATCH（`library/053.FCStd` 已在 `scripts/roundtrip-pass.txt`）；本轮验证的 Binder/闭合圆样本也已在历史基线 MATCH 与 CI 清单覆盖范围内。

## 2. S0–S3 提交与单测/失败 reason 覆盖（条件 1）

| 阶段 | 提交 | 主要文件 | 定向单测 | 失败 reason 口径 |
|---|---|---|---|---|
| S0 | `df931afc` | `src/fcstd-element-map.ts`、`src/feature-translate.ts`（`propLinkSubEntries`）、`scripts/element-map-evidence-scan.mjs` | `src/fcstd-element-map.test.ts` 12 例 | 缺失 hasher/map、非 v1、损坏均返回 `{ status:'unavailable', reason }`，不抛异常；未知 token 记 `unknown` |
| S1a | `ea97577c` | `src/subshape-witness.ts`、`src/static-subelement-resolver.ts`、`src/s1-placed-import.test.ts` | `src/subshape-witness.test.ts` 4 例、`src/s1-placed-import.test.ts` 2 例 | `placed-import-witness-failed:*`、`placed-import-ordinal-out-of-range:*`、`invalid-<type>-ordinal:*`、`target-ordinal-unproven:*` |
| S1b | `96fe1203` | `src/subshape-witness.ts`、`src/static-subelement-resolver.ts`、`src/equivalence-gate.ts` | `src/s1b-parametric-ordinal-witness.test.ts` 12 例 | `parametric-ordinal-witness-failed:*`、`parametric-ordinal-out-of-range:*`；全序列全等才 ok |
| S2 | `0e87dc90`、`c523acc8` | `src/edge-remap.ts`（`curveEdgeIdentity`/`matchCurveEdgeOrdinals`）、Binder 翻译分支 | `src/edge-remap.test.ts` 30 例、`src/s2-binder-subelement.test.ts` 11 例 | `curve identity` 0/多命中、kernel 能力缺失回退、`binder-*`（多支撑/多子元素/Sketch 整对象/非 Body Tip/`binder-subshape-unproven:*`/`subshapebinder-*`） |
| S3 | `22d60285`、`7fe2c2b8`、本轮提交 | `src/dressup-edge-verdict.ts`、`src/dressup-face-expand.ts`、`src/convert.ts`、`src/codegen.ts` | `src/dressup-edge-verdict.test.ts` 9 例、`src/dressup-face-expand.test.ts` 6 例、`src/codegen.test.ts` 80 例（含本轮内部链头 alias 用例） | `*-missing-base`、`*-transformed-base:*`、`chained-dressup`、`*-on-subtractive-base:*`、`*-non-partdesign-base:*`、`*-face-expand-ordinal-unproven:*`、`static-subelement:*-face-expand-failed:*`、`*-edge-lineage-unresolvable:*` |

本轮定向单测汇总：`fcstd-element-map` / `subshape-witness` / `s1-placed-import` / `s1b-parametric-ordinal-witness` / `edge-remap` / `s2-binder-subelement` / `dressup-edge-verdict` / `dressup-face-expand` / `filling-fillSurface` / `codegen` 共 **10 文件 / 172 例通过**；`tsc --noEmit`、`npm run lint`、`npm run build` 通过。

## 3. 四类真实样本验收（条件 2）

| 验收类 | 真实产品证据 | roundtrip | FreeCAD v2 parity | 结论 |
|---|---|---|---|---|
| placed import 子元素 | **缺口**：扫描 `fixtures/` 全部 503 件后，子元素目标（Fillet/Chamfer Base、Filling BoundaryEdges、Binder Support）中带非恒等 Placement/AttachmentOffset 的对象仅 `library/Mechanical Parts/.../Screw tornillo...M3x12 .FCStd` 的 `Chamfer001 -> Pocket004002`；该目标走参数化 native Pocket，而非 `cad.place(cad.import_brep)`；转换结果无 `filletEdgeN`（chamfer 因 `frozen edge 1 degenerate` 回退 L3′） | — | — | **未通过（无真实产品）**；仅有 `src/s1-placed-import.test.ts` 等合成单测覆盖 |
| 闭合圆/圆弧 dressup | `library/054.FCStd`：`Fillet209` 在 `Fillet208`（L3 import，直导证据）上发 `cad.fillet(Fillet208, { edges: [cad.edgeN(Fillet208, 4), cad.edgeN(Fillet208, 26), cad.edgeN(Fillet208, 6), cad.edgeN(Fillet208, 27)], radius: 30 })`；源 `.brp` 中 `edge26/edge27` 类型为 `circle`、长度 `78.539816`（半径 12.5 整圆）；`l3=1/importCalls=1` | PASS | MATCH（worst=5.52e-15） | **通过** |
| Binder / SubShapeBinder | `qq/曲面拆分实例.FCStd`：`ShapeBinder001/003` 为 native `shapebinder-subshape-direct-import-ordinal`（可见根 `ShapeBinder/002/004` 因 bspline 面按既有门冻结）；`qq/瓶子切割2.FCStd`：`ShapeBinder001/002/003` native 同证据；import 数与 S2 前一致（不升） | 两件均 PASS | 两件均 MATCH（worst=1.80e-16 / 3.47e-9） | **通过**（无 import 下降，符合 S2 文档记录的真实语料现状：可见根 Binder 多为 bspline 或多面） |
| 参数化目标签名序号证明 | `library/020.FCStd`：`Fillet003005005` 在 `Pad002001003003` 上经 C2 `parametric-ordinal-witness` 发 `edgeN`（历史记录 MATCH）；本轮 `library/053.FCStd` 进一步验证：`Fillet008` 在参数化 `Pad009` 上 `edgeN(Pad009,10)`，随后 `Fillet003`/`Fillet004` 链式 C2 见证，`L3 4→3 / import 2→1` | `library/053` PASS | `library/053` MATCH（worst=0） | **通过** |

## 4. 内部参数化基座 FaceN 见证（本轮实现）

### 4.1 机制

`convertFcStdFile` 的转换期等价门只能看到 main 模块输出；Body 内部特征（非门根、无独立 gate 证书）会被判 `no-output/internal`，且在最终产物中会被 DCE 剪掉。为解决这类参数化基座拿不到 S1b/C2 见证的问题，新增仅转换期使用的 witness probe：

1. `generateModel` 新增 `gateWitnessTargets`；对每个目标 Body 模块，除正常终端外额外保留一条 identity alias（`gate_witness_<target>`）并以目标对象**折叠后的累积链头**（`chainHeadAfterObject`，PartDesign 特征语义上的 `对象.Shape` 累计体；而非单步 `Pad004` extrude 局部变量）为输入；DCE 初始 keep/queue 加入 alias，保持整条上游链存活。
2. `convert.ts` 在门 pass 内收集 `subshapeTargetNames` 中 `no-output` 且未冻结/未见证的内部基座候选；每目标只探测一次；重新生成 probe 模块，合成 main 脚本（所有 `import` 连续置顶，再 `let __gate_probe_N = alias;`），用 `executeGeneratedProduct` 取得真实候选 shape 句柄。
3. 读取目标源 `*.Shape.brp`，用 `buildOrdinalSequenceWitnessFromHandles(kernel, sourceHandle, candidateHandle, GATE_TOLERANCE=1e-8)` 做全序列 `{edge,face,vertex}` 签名比对；仅 `ok` 才写入 `parametricOrdinalWitnesses` 并触发一次重生成/重门；失败保持既有回退，不产生任何运行期尝试、不进入发货产物。

### 4.2 真实样本结果

- `library/053.FCStd`：probe 第一次命中 `Fillet005/Pad010/Fillet008/Pad009` 等内部基座；`Fillet003` 第二轮探测 ok 后级联放行 `Fillet008`/`Fillet003`/`Fillet004` 三条 `edgeN`，`l3=3/importCalls=1`（基线 4/2），`roundtrip PASS`，FreeCAD v2 MATCH。`Pad008` 因 `edge12 point[0][0] 800 != 150` 失败保持回退。
- `library2/088.FCStd`：`Pad004` 累积链头 `Body__chain_4` 边数匹配后仍因 `edge12 point[0][1] 750 != 150` 失败 → `Fillet` 保持 `fillet-face-expand-ordinal-unproven:Pad004` L3′（`l3=1` 不变），验证 fail-closed。
- `library/007`（`Pad` ok but 下游因 `frozen edge 27 degenerate` 单独回退）、`library/032`、`library/052`、`library/057`、`library2/063`、`library2/065`、`library2/007` 等样本 probe 成功/失败均保持原有 import 计数不升；多模块 probe 的 `import` 连续性 bug 已修复（`library2/007` 不再出现 parser `import statements must be contiguous`）。
- 单测：`src/codegen.test.ts` 新增 “gateWitnessTargets exposes the cumulative Body chain head, not the feature-local call var”（验证 alias 绑定 `Body__chain` 且保留 union 上游）。

## 5. 条件 3/4 与后续缺口

- 条件 3：本轮唯一行为变化产品 `library/053` import_brep `2→1`（不升）、roundtrip PASS、v2 MATCH；`library/054` 与两件 Binder 样本 import 不升、roundtrip PASS、v2 MATCH；`library2/088` 等失败样本保持原回退。`scripts/roundtrip-pass.txt` 无新增条目（`library/053.FCStd` 已在清单内）。
- 条件 4：P2 大改继续保持不启动。
- **P2 放行唯一剩余门槛**：placed-import 子元素的真实产品样本（当前 503 件语料扫描为空缺）。在这类样本出现并提供 `roundtrip PASS + FreeCAD v2 MATCH` 证据前，§4.1 条件 2 不能宣称满足。