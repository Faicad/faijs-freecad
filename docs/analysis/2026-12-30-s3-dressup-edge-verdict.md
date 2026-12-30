# S3：统一 dressup 边裁决器（首段落地）

日期：2026-12-30
方案：`docs/plans/2026-12-29-static-subelement-edge-lineage-plan.md` §4 S3

## 1. 本次落地

- 新增 `src/dressup-edge-verdict.ts`：`adjudicateDressupEdges` 统一裁决
  `PartDesign::Fillet/Chamfer` 与 `Part::Fillet/Chamfer` 四类分支，固定短路顺序
  **C1 策略门 → C2 全序列签名序号见证 → C3 edge-remap/恒等 → fallback-l3**，
  返回 `shape-expression`（`argStyle: edgeN | edgeRef` + `ordinals` + `evidence` +
  `releasedPolicies`）或带精确 reason 的 `fallback-l3`。旧分支里分散的
  `fDirectRaw/fPlacedProven/fParamOrdinalWitness/fUseEdgeN` 与策略冻结短路全部收口到该模块。
- 四类策略门（`chained-dressup`、`transformed-base`、`non-partdesign-base`、
  `on-subtractive-base`）默认 fail-closed；只有同时满足：
  1. 裁决器入参 `releasePolicyGatesWithC2: true`（转换期接入），且
  2. 所有待选边序号都通过 S1b `parametric-ordinal-witness`（候选目标与源 `.brp`
     全序列子形状签名逐序号全等，由转换期等价门证书产出）
  才放行，并在 `releasedPolicies` 记录门名；否则保持原 legacy reason
  （如 `chamfer-on-subtractive-base:<base>`、`shape-asset: chained-dressup fallback`）。
- `edge-remap ok:false` 的漂移检测仍 fail-closed，C2 见证不得绕过。
- `PartDesign/Part` 的 `UseAllEdges`、无子元素/非边子元素（`FaceN` 暂维持
  shape-asset/baked 回退）、半径/尺寸/ChamferType 校验、`Part::Offset` 厚壳基门
  均保持原语义与 reason；`non-edge-sub` 的 shape-asset 理由拼装集中在
  `dressupFallbackResult`。
- `Surface::Filling` 边界目标证明统一收口到同一模块的
  `adjudicateSubelementReference`（与既有直接导入/placed/parametric 见证路径兼容，
  保留 `target-ordinal-unproven:<name>` 与 `parametric-ordinal-witness-failed:*` 口径）。
- `codegen.ts` G3-1 Body 链头重定向守卫从仅匹配 `cad.edgeN(` 扩展到
  `cad.edgeN/faceN/vertexN(`：任何以静态序号锚定基座的 dressup 调用都不会被改指
  Body 链头；不新增任何运行期尝试或重复 `import_brep` 表达式。

## 2. 验证

- `npx tsc --noEmit`：通过。
- `npm run lint`：通过。
- `src/dressup-edge-verdict.test.ts`（9 例）：四类策略门闭合/放行、缺 base、
  non-edge-sub、remap 失败不可绕过、Part mapped 序号见证、Filling 证明收口。
- S3 相关定向单测合计 268 例通过：
  `dressup-edge-verdict` / `fillet-edgeN` / `edge-remap` /
  `s1b-parametric-ordinal-witness` / `feature-translate`。
- 真实样本 roundtrip：`library/033`、`053`、`054`、`057` PASS；
  `library/078` 仍为既有 geometry FAIL（非本次引入）。
- `library/054.FCStd` 链式 Fillet（Base = Fillet）现在以
  `cad.fillet(Fillet208, { edges: [cad.edgeN(Fillet208, 4), ...], radius: 30 })`
  发射，`importCalls=1`；FreeCAD 26.3.0 parity v2 判定 **MATCH**
  （worst = 5.52e-15，根 `Body125` 的体积/面积/bbox/面边顶点计数全等）。

## 3. 尚未完成的 S3 项

- `non-edge-sub` 的 C3 `FaceN` 展开为单次 `cad.fillet/chamfer` 调用的边集：
  需要转换期内核把选中 Face 的边界边映射到 Base 目标边序号（新增预计算输入），
  当前仍按原 shape-asset/baked 回退，未做多调用拆分。
- 全量 503/992 基线复跑与全量 P2 放行评审。