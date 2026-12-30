# P2 放行门槛验收矩阵与内部基座 FaceN 见证（2026-12-30）

关联方案：`docs/plans/2026-12-29-static-subelement-edge-lineage-plan.md` §4.1 / §6。

## 1. 结论摘要

- **2026-12-30 用户明确放行 P2：解除“P2 大改不启动”的旧结论，批量释放 dressup。**
- **placed-import 子元素类**经全量 527 件真实 FCStd 扫描为 0 命中，且专门实现与合成单测已删除；该项按**不可达/不适用**登记，不再作为 P2 阻塞门槛。若未来真实语料出现该类目标，再按实际需求重新实现并取证。
- **P2 批量释放采用 TopoKey/TopoJournal 持久拓扑身份优先于 C2 序号见证**：转换期读取候选 Shape 的 live TopoJournal 角色并发射 `cad.topo('edge', base, role)`；C2 全序列序号见证 / `edge-remap` 仅作兜底，所有发射仍须通过同核等价门，失败 fail-closed 回退既有路径。
- 以下 §1–§5 保留 2026-12-30 放行决定前的验收记录；其中“P2 不启动”的历史判断已被本节修订。
- 本轮补齐了 S3 残留的“参数化内部基座 FaceN 全序列签名见证”转换期 probe：
  - `library/053.FCStd` 由 `L3=4 / importCalls=2` 收敛到 `L3=3 / importCalls=1`，`filletEdgeN` 3 条（`Fillet008(Fillet003)` 链全部走 C2 参数化见证），`roundtrip PASS`，FreeCAD 26.3.0 parity v2 **MATCH**（worst=0）。
  - `library2/088.FCStd` 的 `Pad004` 见证失败（`edge12 point[0][1] 750 != 150`）后保持显式回退 `fillet-face-expand-ordinal-unproven:Pad004`，证明失败仍 fail-closed。
- 未新增 MATCH（`library/053.FCStd` 已在 `scripts/roundtrip-pass.txt`）；本轮验证的 Binder/闭合圆样本也已在历史基线 MATCH 与 CI 清单覆盖范围内。

## 2. S0–S3 提交与单测/失败 reason 覆盖（条件 1）

| 阶段 | 提交 | 主要文件 | 定向单测 | 失败 reason 口径 |
|---|---|---|---|---|
| S0 | `df931afc` | `src/fcstd-element-map.ts`、`src/feature-translate.ts`（`propLinkSubEntries`）、`scripts/element-map-evidence-scan.mjs` | `src/fcstd-element-map.test.ts` 12 例 | 缺失 hasher/map、非 v1、损坏均返回 `{ status:'unavailable', reason }`，不抛异常；未知 token 记 `unknown` |
| S1a（已删除） | `ea97577c`（后续清理删除） | 原 `src/subshape-witness.ts` placed 见证、`src/static-subelement-resolver.ts` placed 分支、`src/s1-placed-import.test.ts`、`src/subshape-witness.test.ts` 等均已删除 | — | 原 `placed-import-witness-*` 证据与 reason 一并移除 |
| S1b | `96fe1203` | `src/subshape-witness.ts`、`src/static-subelement-resolver.ts`、`src/equivalence-gate.ts` | `src/s1b-parametric-ordinal-witness.test.ts` 12 例 | `parametric-ordinal-witness-failed:*`、`parametric-ordinal-out-of-range:*`；全序列全等才 ok |
| S2 | `0e87dc90`、`c523acc8` | `src/edge-remap.ts`（`curveEdgeIdentity`/`matchCurveEdgeOrdinals`）、Binder 翻译分支 | `src/edge-remap.test.ts` 30 例、`src/s2-binder-subelement.test.ts` 11 例 | `curve identity` 0/多命中、kernel 能力缺失回退、`binder-*`（多支撑/多子元素/Sketch 整对象/非 Body Tip/`binder-subshape-unproven:*`/`subshapebinder-*`） |
| S3 | `22d60285`、`7fe2c2b8`、本轮提交 | `src/dressup-edge-verdict.ts`、`src/dressup-face-expand.ts`、`src/convert.ts`、`src/codegen.ts` | `src/dressup-edge-verdict.test.ts` 9 例、`src/dressup-face-expand.test.ts` 6 例、`src/codegen.test.ts` 80 例（含本轮内部链头 alias 用例） | `*-missing-base`、`*-transformed-base:*`、`chained-dressup`、`*-on-subtractive-base:*`、`*-non-partdesign-base:*`、`*-face-expand-ordinal-unproven:*`、`static-subelement:*-face-expand-failed:*`、`*-edge-lineage-unresolvable:*` |

清理后定向单测：`fcstd-element-map` / `s1b-parametric-ordinal-witness` / `edge-remap` / `s2-binder-subelement` / `dressup-edge-verdict` / `dressup-face-expand` / `filling-fillSurface` / `codegen` 已通过；`tsc --noEmit`、`npm run lint`、`npm run build` 通过。

## 3. 四类真实样本验收（条件 2）

| 验收类 | 真实产品证据 | roundtrip | FreeCAD v2 parity | 结论 |
|---|---|---|---|---|
| placed import 子元素 | **缺口/不可达**：全量扫描 `fixtures/` 现有 527 件 FCStd 后，子元素目标（Fillet/Chamfer Base、Filling BoundaryEdges、Binder Support）中真正会走 `cad.place(cad.import_brep(...))` 的目标为 **0 件**；S1a 合成实现与合成单测已全部删除；2026-12-30 按用户放行决定记为不可达/不适用，不再阻塞 P2 | — | — | **不阻塞 P2**；未来真实语料若出现再重新实现并取证 |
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
- 条件 4（2026-12-30 修订）：**P2 已放行，启动批量释放 dressup**；placed-import 条件按不可达/不适用登记，不再阻塞。
- 旧“P2 放行唯一剩余门槛”记录保留如上，但已由本轮用户放行决定关闭；后续按 TopoKey/TopoJournal 持久身份路径批量释放 dressup，详见 §6 与 `docs/analysis/2026-12-30-s3-dressup-edge-verdict.md`。

## 6. P2 放行与 TopoKey 批量释放（2026-12-30 续）

### 6.1 机制

- 新增 `src/topo-key-witness.ts`：转换期在候选 Shape 的 TopoJournal 上按 overlay+tombstone 合并读取 live 角色，优先以 C2 全序列见证同序号；否则用严格签名（几何/度量/采样点，`GATE_TOLERANCE=1e-8`）唯一匹配源 EdgeN 到候选边；0/多命中、无 journal/noTracking、split、角色缺失或不可渲染均 fail-closed。
- S3 `adjudicateDressupEdges` 新增 `topo-lineage` 证据；所有 selected edge 都有 TopoKey 证明时参与 `paramProven/release`，发射优先 `argStyle:'topoRef'` + `edgeExprs`；部分边有证明、部分无证明时 fail-closed 回退既有 `edgeRef/edgeN`；`edge-remap ok:false` 仍 fail-closed，不被 topo 绕过；direct-import 仍先走既有 `direct-import-ordinal`。
- `static-subelement-resolver`、`feature-translate`、`codegen`、`equivalence-gate`、`convert` 接线：门证书通过后提取源 EdgeN→role 表达式；新增/变化触发重生成重门；G3-1 链头重定向守卫包含 `cad.topo(`。
- `src/to-fcstd` 补齐 `cad.topo` 支持：`rehearse` 在 live 基体 journal 上解析 TopoKey 的 1 起子元素序号，`plan` 携带 `TopoMarker` 供 Fillet/Chamfer/Face 引用消费，避免 roundtrip 对新增 `cad.topo` 产物报 `topo:unknown-op`。

### 6.2 真实样本验证

- 定向 dressup 批处理（19 件）无任何 `import_brep` 上升；出现 `cad.topo` 发射的产品包括 `library/053`（2）、`library/074`（2）、`qq/65-38`（2）、`library2/056`（20）、`library2/073`（8），其余如 `library/054`、`library/097`、`library2/019`、`library2/082`、`library2/093`、`qq/饮水机2.0`、`qq/播放器` 等保持原回退/计数不升。
- roundtrip PASS：`library/074`、`library/053`、`library/054`、`qq/65-38`、`library2/056`；FreeCAD 26.3.0 parity v2 全部 **MATCH**（5/5，worst≤1.99e-13）。
- 新增 MATCH 已按规则写入 `scripts/roundtrip-pass.txt`：`../library2/056.FCStd`、`../qq/65-38.FCStd`（其余三件已在清单内）。
- 单测：`dressup-edge-verdict`、`s1b-parametric-ordinal-witness`、`to-fcstd`（新增 `cad.topo` 集成用例）等定向验证通过；`npm run typecheck` / `npm run build` 通过。