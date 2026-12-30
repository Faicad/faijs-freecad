# S3：统一 dressup 边裁决器（首段落地）

日期：2026-12-30
方案：`docs/plans/2026-12-29-static-subelement-edge-lineage-plan.md` §4 S3

## 1. 本次落地

- 新增 `src/dressup-edge-verdict.ts`：`adjudicateDressupEdges` 统一裁决
  `PartDesign::Fillet/Chamfer` 与 `Part::Fillet/Chamfer` 四类分支，固定短路顺序
  **C1 策略门 → C2 TopoKey/TopoJournal 持久角色（`topo-lineage`）优先 / 全序列签名序号见证 → C3 edge-remap/恒等 → fallback-l3**，
  返回 `shape-expression`（`argStyle: edgeN | edgeRef | topoRef` + `ordinals`/`edgeExprs` + `evidence` +
  `releasedPolicies`）或带精确 reason 的 `fallback-l3`。旧分支里分散的
  `fDirectRaw/fPlacedProven/fParamOrdinalWitness/fUseEdgeN` 与策略冻结短路全部收口到该模块。
- 四类策略门（`chained-dressup`、`transformed-base`、`non-partdesign-base`、
  `on-subtractive-base`）默认 fail-closed；只有同时满足：
  1. 裁决器入参 `releasePolicyGatesWithC2: true`（转换期接入），且
  2. 所有待选边都通过持久拓扑角色 `topo-lineage`（转换期读取候选 Shape 的 live TopoJournal，按 overlay+tombstone 合并定位源 EdgeN，发射 `cad.topo('edge', base, role)`）或 S1b `parametric-ordinal-witness`（候选目标与源 `.brp` 全序列子形状签名逐序号全等，由转换期等价门证书产出）
  才放行，并在 `releasedPolicies` 记录门名；否则保持原 legacy reason
  （如 `chamfer-on-subtractive-base:<base>`、`shape-asset: chained-dressup fallback`）。
  部分边有 topo 证明、部分无证明时不拼单次调用，fail-closed 回退既有 edgeRef/edgeN 路径。
- `direct-import-ordinal` 仍优先于 topo-lineage；`edge-remap ok:false` 的漂移检测仍 fail-closed，topo/C2 见证不得绕过。
- `PartDesign/Part` 的 `UseAllEdges`、无子元素/非边子元素（`FaceN` 暂维持
  shape-asset/baked 回退）、半径/尺寸/ChamferType 校验、`Part::Offset` 厚壳基门
  均保持原语义与 reason；`non-edge-sub` 的 shape-asset 理由拼装集中在
  `dressupFallbackResult`。
- `Surface::Filling` 边界目标证明统一收口到同一模块的
  `adjudicateSubelementReference`（与既有直接导入/placed/parametric 见证路径兼容，
  保留 `target-ordinal-unproven:<name>` 与 `parametric-ordinal-witness-failed:*` 口径）。
- `codegen.ts` G3-1 Body 链头重定向守卫覆盖 `cad.edgeN/faceN/vertexN/topo(`：任何以静态序号或持久 TopoKey 锚定基座的 dressup 调用都不会被改指 Body 链头；不新增任何运行期尝试或重复 `import_brep` 表达式。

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

## 2b. 续：P2 放行与 TopoKey 批量释放（2026-12-30）

- 新增 `src/topo-key-witness.ts`：转换期读取候选 Shape 的 `journalOfShape`，按 overlay+tombstone 合并后把源 1 起 EdgeN 映射到候选 live edge 角色并渲染为 JS 表达式（支持 `named/indexed/instance/adjacent/xsect/incident/fillet-face/fillet-rim`；嵌套 origin 必须能解析为合法脚本变量名，否则 fail-closed）。有全序列 C2 见证且同序号签名一致时直接用同序号；否则按严格签名（`GATE_TOLERANCE=1e-8`）唯一匹配；0/多命中、无 journal/noTracking、split、角色缺失或不可渲染一律不发射。
- `static-subelement-resolver` 新增 `topoRoleExpr`，优先发射 `cad.topo('edge', targetVar, roleExpr)`，evidence 为 `topo-lineage`；非 edge 类型 fail-closed。`feature-translate.dressupEdgeArgs` 支持 `argStyle:'topoRef'` + `edgeExprs`。
- `equivalence-gate` 新增 `topoRequestedOrdinals` 输入与 `edgeTopoRoles` 输出；证书 PASS 后提取源 EdgeN→role 表达式。`convert` 收集各 dressup 的 `subshapeTargetOrdinals`，维护 `parametricTopoRoleExprs` 并在角色新增/变化后触发重生成重门；`freezeRoot` 清理对应 map。
- `src/to-fcstd` 补齐 `cad.topo`：`rehearse` 在 live 基体 journal 上解析 TopoKey 的 1 起枚举序号（overlay+tombstone 合并、`sameRole` 匹配，失败精确 reason），`plan` 用 `TopoMarker` 在 Fillet/Chamfer/Face 引用中消费，roundtrip 不再报 `topo:unknown-op`。
- 验证：
  - 定向 dressup 批处理 19 件无 `import_brep` 上升；`cad.topo` 发射产品包括 `library/053`（2）、`library/074`（2）、`qq/65-38`（2）、`library2/056`（20）、`library2/073`（8）。
  - roundtrip PASS：`library/074`、`library/053`、`library/054`、`qq/65-38`、`library2/056`；FreeCAD 26.3.0 parity v2 **5/5 MATCH**（worst≤1.99e-13）。
  - 新增 MATCH 写入 `scripts/roundtrip-pass.txt`：`../library2/056.FCStd`、`../qq/65-38.FCStd`。
  - 单测：`dressup-edge-verdict` 11 例、`s1b-parametric-ordinal-witness` 14 例、`to-fcstd` 新增 `cad.topo` 集成用例；`npm run typecheck` / `npm run build` 通过。
- P2 门槛修订：placed-import 子元素类全量 527 件真实扫描 0 命中，登记不可达/不适用；用户 2026-12-30 放行 P2，批量释放 dressup（详见 `docs/analysis/2026-12-30-p2-gate-acceptance-matrix.md` §1/§6 与方案 §4.1）。

## 3. 尚未完成的 S3 项

- 参数化内部基座（不是门根、拿不到 S1b 序号见证）的 FaceN 选择：
  - 已实现转换期 gate witness probe（强制保留内部链 + 累积链头 identity alias + 同核全序列签名比对；仅转换期，失败保持 `face-expand-ordinal-unproven`）。`library/053` `L3 4→3 / import 2→1` 且 roundtrip PASS / v2 MATCH；`library2/088` 签名不一致保持显式回退。详见 `docs/analysis/2026-12-30-p2-gate-acceptance-matrix.md` §4。
- 全量 503/992 基线复跑：P2 已放行，待后续在批量释放阶段继续统计全量 dressup 产品收益并清理残余回退；placed-import 子元素类按不可达/不适用登记，未来真实语料若出现再取证。