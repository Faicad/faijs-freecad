# S1b：参数化 L1/L2 目标的全序列签名序号见证（2026-12-30）

> 关联计划：`docs/plans/2026-12-29-static-subelement-edge-lineage-plan.md` §4 S1b。
>
> 注（2026-12-30 清理）：S1a placed-import 子元素路径因全量自然语料 0 命中、无真实应用，其专门实现与合成单测已删除；本文涉及 S1a/placed 的段落仅作历史实现记录，当前 `subshape-witness` 只服务 S1b 参数化目标序号见证。

## 改动

- `src/subshape-witness.ts`
  - 新增 `buildOrdinalSequenceWitnessFromHandles(kernel, sourceHandle, candidateHandle, tolerance)`：
    对源 `.brp` 与参数化候选形状各提取 `{edge,face,vertex}` 按 TopExp 序的签名序列，逐序号全等才 ok；
    数量/类型/长度/采样点/质心任一偏差、内核报错、或子形状总数超过 `MAX_ORDINAL_WITNESS_SUBSHAPES=4000`
    一律 `{ ok:false, reason }`（fail-closed）。
  - 修正真实内核兼容：occt-wasm L1 kernel 的**面质心方法名是 `getSurfaceCenterOfMass`**，而 BrepEngineApi
    适配层叫 `surfaceCenterOfMass`。此前 `extractSubshapeSignatures` 只认后者，直连 `initOcctWasm()`
    时当面提取必抛（导致 S1a placed witness 在真实转换里恒失败）。现两者兼容，均缺才报错。
    该修正同时让 S1a 的 placed-import 见证在真实内核上生效（仍逐序号全等才放行）。
- `src/static-subelement-resolver.ts`：`StaticSubelementRequest` 增加 `parametricOrdinalWitness`；
  优先级 direct-import → placed-import → parametric-ordinal；见证 ok 且序号在计数内返回
  `{ kind:'shape-expression', expr:'cad.edgeN(target, N)', evidence:'parametric-ordinal-witness' }`；
  失败 reason 前缀 `parametric-ordinal-witness-failed:`，越界 `parametric-ordinal-out-of-range:`。
- `src/equivalence-gate.ts`：`GeneratedProductGateSource.ordinalWitness`（仅锚点目标）；证书 PASS 后
  在同核句柄上追加全序列比对并挂到 `GeneratedProductGateResult.ordinalWitness`，容差沿用 `GATE_TOLERANCE`（1e-8）。
- `src/codegen.ts`：`generateModel` 末尾新增 `parametricOrdinalWitnesses` 参数；`resolveSubelement`
  仅在 direct/placed 均不适用时按 `targetName` 消费参数化序号见证。
- `src/convert.ts`：Fillet/Chamfer（PartDesign/Part）Base 与 Surface::Filling BoundaryEdges 引用的
  对象名集合同时驱动 S1a 与 S1b；门源带 `ordinalWitness` 旗标，新见证 ok ⇒ 登记并触发一次重生成 +
  重跑等价门（`cad.edgeRef` 升级为 `cad.edgeN`）；目标被冻结 L3′ 时删除其陈旧见证。
- `src/feature-translate.ts`
  - PartDesign Fillet/Chamfer、Part::Fillet/Chamfer：仅当全部序号都拿到 `parametric-ordinal-witness`
    证据时把选边表达从 `cad.edgeRef` 升级为 `cad.edgeN`（Part:: 用 FilletEdges 原始序号）。
  - **不绕过既有冻结门**：`fPlacedProven`/`chPlacedProven` 改为只认 `placed-import-witness` 证据，
    参数化见证不会置 `fDirectImport/chDirectImport`，链式 dressup、变换基、减性基等门维持原判；
    `edgeRemap.ok===false` 仍先回退。
  - Surface::Filling 的失败 reason 透传 `parametric-ordinal-witness-failed:...`（其余保持原口径）。
- 测试：`src/s1b-parametric-ordinal-witness.test.ts`（12 例：序列全等/换序/内核异常、resolver 优先级与
  越界、Fillet/Chamfer/Filling 发射与失败 reason、dressup 冻结门不被绕过、generateModel 透传、
  真实 occt-wasm 等价门附带 ordinalWitness）。

## 真实样本验证

- `library/020`：`Pad002001003003` 证书 PASS 且全序列见证 ok；`Fillet003005005` 由 `cad.edgeRef`
  升级为 `cad.edgeN`（同对象数、`import_brep` 计数 38 不变）；roundtrip 可运行，FreeCAD v2 parity **MATCH**。
- `library/074`（CI 清单样本）：`Pad` 证书 PASS 但见证失败
  （`edge1 point[0][0] -34.369... != -60`）⇒ 保持原 `cad.edgeRef`，v2 parity **MATCH**。
- `library/011`（`Pad001` 见证失败：`edge count 110 != 106`）、`library/054`、`library/053`：
  行为不变，v2 parity 5/5 **MATCH**；`roundtrip-gate`（occt-wasm `.faijs`→FCStd）5/5 **pass**。
- 完整 `vitest run`：92 个测试文件通过 / 1 skipped，940 passed / 65 skipped，exit 0。
- 候选目标普查（Document.xml 扫描）：141 个样本含参数化/半参数化 Fillet/Chamfer/Filling 目标；
  多数被既有 dressup 冻结门或见证严格性挡在原路径（如 011 的 110 vs 106 边），符合「只放行全序列全等」口径。

## 后续

- S2 剩余：SubShapeBinder/ShapeBinder 子元素解析接入 `StaticSubelementVerdict` 与现有 witness/edge-remap。
- S3：统一 dressup 裁决器（本轮**未**放开任何 dressup 冻结门）。