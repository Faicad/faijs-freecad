# P2 放行门槛验收矩阵与内部基座 FaceN 见证（2026-12-30）

关联方案：`docs/plans/2026-12-29-static-subelement-edge-lineage-plan.md` §4.1 / §6。

## 1. 结论摘要

- **P2 放行门槛按 §4.1 逐条评审：条件 1、3 满足；条件 2 中 placed-import 子元素类原来无真实产品证据，本轮按 effectivePlacement 全量复核后确认自然语料仍为空缺，并构造了可复现的 FCStd 验收样本补齐代码路径证据（见 §3 与 §6）。是否接受构造样本作为 §4.1 条件 2 的「真实产品」证据需评审确认；在确认前 P2 大改仍按条件 4 保持不启动。**
- 本轮补齐了 S3 残留的“参数化内部基座 FaceN 全序列签名见证”转换期 probe：
  - `library/053.FCStd` 由 `L3=4 / importCalls=2` 收敛到 `L3=3 / importCalls=1`，`filletEdgeN` 3 条（`Fillet008(Fillet003)` 链全部走 C2 参数化见证），`roundtrip PASS`，FreeCAD 26.3.0 parity v2 **MATCH**（worst=0）。
  - `library2/088.FCStd` 的 `Pad004` 见证失败（`edge12 point[0][1] 750 != 150`）后保持显式回退 `fillet-face-expand-ordinal-unproven:Pad004`，证明失败仍 fail-closed。
- 本轮新增：`scripts/placed-subelement-scan.ts`（按 effectivePlacement 扫描全部 FCStd）、`scripts/make-placed-import-fixture.py` 与 `fixtures/placed-import/001.FCStd`（构造的 placed-import 子元素验收样本，S1a placed-import-witness 路径真实走通），详见 §6。
- 未新增自然语料 MATCH（`library/053.FCStd` 已在 `scripts/roundtrip-pass.txt`）；构造样本 `../placed-import/001.FCStd` 已按规则追加进 `scripts/roundtrip-pass.txt`。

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
| placed import 子元素 | **自然语料仍空缺；构造样本已通过**：`scripts/placed-subelement-scan.ts` 按 effectivePlacement（含 Support/AttachmentOffset 合成）递归扫描 `fixtures/` 现有 527 件 FCStd（含子目录），子元素目标中「shape carrier + 非 PartDesign + .brp 未内嵌同一 Placement（wouldEmitPlace）」命中 **0** 件（125 条非恒等 carrier 子元素引用全部 pre-placed/direct 或原生/草图目标）；上一轮唯一候选 `Screw tornillo...M3x12 .FCStd` 的 `Chamfer001 -> Pocket004002` 确认为 native Pocket。新增构造样本 `fixtures/placed-import/001.FCStd`（由 `scripts/make-placed-import-fixture.py` 用 FreeCAD 26.3.0 生成：`Part::Feature Imported` 为非棱柱实体 + 非恒等 Placement，`.brp` 顶层 Location 归零模拟非 pre-placed 资产；根 `PartDesign::Fillet` 选 `Imported.Edge1`）：转换发射 `Imported=import_brep; Imported__place=cad.place(Imported, P); Fillet=cad.fillet(Imported__place,{edges:[cad.edgeN(Imported__place,1)],radius:0.5})`，全模型 `importCalls=1`，账本 `L3=1 / native=1 / certified=1 / fallback=0`，无 `edgeRef` 回退 | PASS（roundtrip-gate） | MATCH（worst=5.71e-16，root=`Fillet`） | **代码路径证据通过（构造样本，非自然语料产品）**；§4.1 条件 2 的「真实产品」表述需评审确认 |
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

- 条件 3：本轮唯一行为变化产品 `library/053` import_brep `2→1`（不升）、roundtrip PASS、v2 MATCH；`library/054` 与两件 Binder 样本 import 不升、roundtrip PASS、v2 MATCH；`library2/088` 等失败样本保持原回退。构造样本 `../placed-import/001.FCStd` 已按规则追加进 `scripts/roundtrip-pass.txt`（`library/053.FCStd` 已在清单内）。
- 条件 4：P2 大改继续保持不启动，待评审确认构造样本是否满足 §4.1 条件 2 的「真实产品」口径后再决定是否启动 P2。
- **P2 放行剩余门槛**：placed-import 子元素的**自然语料**产品仍为空缺（527 件现有 FCStd 按 effectivePlacement 递归扫描命中 0）；构造样本已补齐该代码路径的 roundtrip PASS + FreeCAD v2 MATCH 证据。

## 6. placed-import 子元素：effectivePlacement 复核与构造样本（本轮新增）

- 扫描脚本：`scripts/placed-subelement-scan.ts`，用法 `node node_modules/tsx/dist/cli.mjs scripts/placed-subelement-scan.ts fixtures`。扫描对象为 Fillet/Chamfer `Base`、`Surface::Filling.BoundaryEdges`、`ShapeBinder/SubShapeBinder.Support` 的显式 `EdgeN/FaceN/VertexN`；对目标计算 `effectivePlacement`（含 Support/AttachmentOffset 合成）并用 `brpEmbeddedLocation` 与 `quatToMatrix` 比对 `.brp` 内嵌帧，仅统计「shape carrier + 非 `PartDesign::*` + 非 pre-placed」即真实会走 `cad.place(cad.import_brep(...))` 的目标。
- 扫描结果（含新增构造样本共 528 件；现有语料 527 件）：解析 528/528；`nonIdentityCarrierSubRefs=125`（其中 3 件为 primitive/草图/直接导入目标：`library/090`、`library2/046`、`library2/085` 的 `Part::Cylinder`/`Part::Wedge` 以及 Draft `Part::Part2DObjectPython`，均为 native 或 pre-placed/direct 导入），`wouldEmitPlace=1` 且唯一命中即 `fixtures/placed-import/001.FCStd`。现有 527 件自然语料该类别为 **0**。
- 构造样本：`fixtures/placed-import/001.FCStd`，由 `scripts/make-placed-import-fixture.py` 通过 FreeCAD 26.3.0 生成并可重复重建：
  - `Imported`（`Part::Feature`）为 10³ 方盒在两条相互垂直棱上倒圆角 1.0 得到的非棱柱实体，Placement=`P=(20,5,3), q=(0,0,0.2588190451025207,0.9659258262890683)`；保存后将该对象 `.brp` 顶层 Location 的三行归零为单位阵，使资产存局部帧而 `Document.xml` 保留 `P`（对应代码 `prePlacedAssets` 注释中的「资产未内嵌 Placement」变体）；
  - `Fillet`（`PartDesign::Fillet`）为根对象，`Base=(Imported, [Edge1])`、`Radius=0.5`，Shape 为对已放置实体取 Edge1 倒圆角的结果。
  - 两道垂直圆角用于打断棱柱重建路径（方盒/单棱圆角会被 `brep-rebuilt:prism` 以草图带帧重建并抑制 M8.3 `cad.place`；仅当 `Imported` 保持 L3′ shape-asset 才能命中 S1a placed-import 目标类）。
  - 转换输出（`fixtures/placed-import/001.FCStd`）：`let Imported = cad.import_brep({ asset: "Imported.Shape" }); let Imported__place = cad.place(Imported, { rotation: [0,0,0.2588190451025207,0.9659258262890683], position: [20,5,3] }); let Fillet = cad.fillet(Imported__place, { edges: [cad.edgeN(Imported__place, 1)], radius: 0.5 });`；`importCalls=1`、`gateSummary={targets:1,certified:1,fallback:0,internal:0,unproven:0}`、账本 `l3Prime=1,native=1,rebuilt=0`、无 `edgeRef/faceRef` 回退。
  - 验收：`roundtrip-gate --corpus fixtures/placed-import --all` → `PASS`；`fcstd-parity-full --list placed-import/001.FCStd`（FreeCAD 26.3.0）→ `MATCH`，root=`Fillet`，worst=`5.71426599168764e-16`（truth/candidate vol=`994.763263444444`/`994.763263444443`，faces=11，edges=24），`gateSummaryChecked=1`、`archiveContractChecked=1`、`ledger={total:2,l3Prime:1,certified:1,native:1,rebuilt:0}`。
  - 回归：新增 `src/placed-import-subelement-e2e.test.ts`（转换输出断言 + import 计数 + 账本级别）；与 `src/s1-placed-import.test.ts` 共 2 文件 3 例通过。
- 验证边界：该样本为构造验收夹具，不是自然语料中的产品；它证明 S1a `placed-import-witness` 转换期路径在真实 FreeCAD 保存的 FCStd 上工作并给出可复现的 PASS/MATCH，但若严格按 §4.1 条件 2「真实产品」字面口径，自然语料仍缺该类样本。