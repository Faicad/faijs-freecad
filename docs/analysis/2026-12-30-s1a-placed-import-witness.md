# S1a：placed import 子元素签名见证（2026-12-30）

> 关联计划：`docs/plans/2026-12-29-static-subelement-edge-lineage-plan.md` §4 S1。

## 改动

- `src/subshape-witness.ts`：新增子形状签名提取/比较/变换能力与 `buildPlacedImportWitness`。
  - 边：首/中/末参数点、曲线类型、曲线长度；面：曲面类型、面积、质心；顶点：坐标。
  - 见证流程：源 `.brp` → 源签名按目标 Placement 变换 → kernel `transform` 同一步 → 逐类型逐序号全序列比对；任一偏差即失败并释放句柄。
- `src/static-subelement-resolver.ts`：统一 `StaticSubelementVerdict` 裁决输出，仅证据成立时产出 `cad.edgeN/faceN/vertexN` 表达式，否则 `fallback-l3`。
- `src/feature-translate.ts`：`translateObject` 新增可选 `resolveSubelement` 回调；Fillet/Chamfer 与 `Surface::Filling` 通过裁决器决定是否发射 `cad.*N`。
- `src/codegen.ts`：`generateModel` 末尾新增 `placedImportWitnesses` 参数；`placedImportProofFor` 要求目标确实是 `cad.place(cad.import_brep)` 且 place 参数与文档 Placement 一致、见证通过，才接受 placed 变量。
- `src/convert.ts`：转换期仅对 Fillet/Chamfer Base 与 `Surface::Filling` BoundaryEdges 引用的 shape-carrier 目标预计算见证，不改变其它路径。
- 测试：`src/subshape-witness.test.ts`、`src/s1-placed-import.test.ts`、`src/filling-fillSurface.test.ts`。

## 行为边界

- 无见证（失败/缺失/非 shape-carrier/恒等 Placement）时保持原 `edgeRef`/L3′ 回退，不新增运行期探测。
- 不复制 `cad.import_brep` 调用；placed 变量仍复用同一条导入链。
- S1b（参数化 L1/L2 目标签名序号见证）仍待实施。