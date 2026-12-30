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

## 1b. 续：FaceN 展开（S3 C3）

- 新增 `src/dressup-face-expand.ts`：`expandDressupFaceSelection` 在转换期读取
  基座冻结 `.brp`，用同核 `getSubShapes(face, 'edge')` 取每个选中 Face 的全部
  边界边，再用 S2 曲线感知身份（`curveEdgeIdentity` / `sameCurveEdgeIdentity`）
  唯一匹配回基座边序号；支持 `FaceN` 与 `EdgeN` 混合选择并去重。无 `.brp`、
  面号越界、面无常边、曲线身份不可用、边界边 0/多命中均返回精确 reason。
- `convert.ts` 对含 `FaceN` 选择的 `PartDesign::Fillet/Chamfer` 预计算展开表并
  透传给 `generateModel` → `translateObject`；`ordinals` 为空时由展开表提供
  `edgeOrdinals`。
- 安全口径：展开后的边集仅在基座具备静态序号证明（直接导入 / placed witness /
  S1b `parametric-ordinal-witness`）时发单个 `cad.fillet/chamfer` 调用（`edgeN`）。
  无证明时显式回退 `fillet/chamfer-face-expand-ordinal-unproven:<base>`；展开失败
  回退 `static-subelement:<kind>-face-expand-failed:<reason>`。绝不把展开边集降级成
  运行期 `cad.edgeRef`（实测 `library2/088` 会触发 `E_TOPO_AMBIGUOUS` 并连累整链
  冻结），也不拆多次调用。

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
- 续：新增 `src/dressup-face-expand.test.ts`（6 例）覆盖 Face→边曲线身份唯一匹配、
  Edge+Face 混合去重、歧义/越界/缺 brp/不支持 sub 失败 reason，以及翻译器单次
  `cad.fillet` 调用（直接导入与 C2 见证）和失败/无证明回退。
- 续：真实 Face 选择样本对比基线（commit `22d60285` worktree）：`library/007`、
  `032`、`052`、`053`、`065`、`library2/088` 的 `importCalls`/L3 数量不升；
  `library/057` L3 7→6、`library2/063` L3 11→9（`importCalls` 不变）。两者
  roundtrip PASS；`library2/063` FreeCAD 26.3.0 parity v2 **MATCH**，已按编号
  追加进 `scripts/roundtrip-pass.txt`。

## 3. 尚未完成的 S3 项

- 参数化内部基座（不是门根、拿不到 S1b 序号见证）的 FaceN 选择：
  - 已实现转换期 gate witness probe（强制保留内部链 + 累积链头 identity alias + 同核全序列签名比对；仅转换期，失败保持 `face-expand-ordinal-unproven`）。`library/053` `L3 4→3 / import 2→1` 且 roundtrip PASS / v2 MATCH；`library2/088` 签名不一致保持显式回退。详见 `docs/analysis/2026-12-30-p2-gate-acceptance-matrix.md` §4。
- 全量 503/992 基线复跑与全量 P2 放行评审：矩阵已完成，placed-import 子元素类无真实产品样本，该投机路径实现已删除，P2 放行门槛保持未全满足（详见同一文档 §3/§5）。