# W5：集合式子形状身份见证（C2 序数置换）与 `chained-dressup` 残余归因

- 日期：2027-01-01
- 依据：`docs/analysis/2027-01-01-w4-root-witness-and-dressup-successors.md` §4（集合式边身份见证工作包）；`docs/plans/2026-12-30-import-brep-status-and-elimination-plan.md` §7.6 W4 / §7.1.2 C2
- 代码基线：`41f61cbc`（W4 已收口并双远端推送）

## 1. 问题与结论

W4 把 `chained-dressup` / `chamfer-on-subtractive-base` 的残余归因于 C2 全序列序号见证失败。对 `qq/三星g9.FCStd`、`qq/iPhone se5.FCStd` 的转换期探针显示失败分两类：

1. **纯枚举序置换**（可静态证明身份）：`Pad002 edge66 point[0][2] 4.25 != -8.75`、`Pad004 edge5 measure 8 != 0.3`、`Chamfer001 edge44 point[0][0] -18.375 != -6.375` 等——源与候选的子形状集合相同，只是 TopExp 枚举序不同。
2. **真实几何漂移 / 单精度噪声**（不可证明）：`set-diag` 显示 g9 `Pad002` 有顶点 `(16.55,-3.75,-47.5)` vs `(16,-4.3,-47.5)`（0.55 mm 位移）及 ~1.9e-7 坐标噪声；`Chamfer001` 顶点 `(-16.635,0.5,40)` vs `(-18.375,0.5,41.74)`。这些是上游基座重建差异，不是序号问题。

据此新增**集合式子形状身份见证**（`mode: 'set-identity'`），在严格全序列见证失败时，要求 edge / face / vertex 三类签名各自构成完全相同的多重集并给出一一双射 `ordinalMap`（源 1-based → 候选 1-based）；任何计数、签名、双射或内核失败仍 fail-closed，`GATE_TOLERANCE = 1e-8` 未放宽，产物中执行任何运行期试探。

**实测收益**：`qq/三星galxy t9.FCStd` imports **2→1**（`Pad003`/`Fillet005` 经 set-identity 认证）、`qq/播放器.FCStd` imports **5→4**（`Pad003`/`Fillet012`/`Fillet014` 经 set-identity 认证）。`三星g9`、`iPhone se5` 与 015/016 无变化——其残余确属真实几何漂移，保持 fail-closed。

## 2. 改动

- `src/subshape-witness.ts`：
  - `OrdinalSequenceWitness` 增 `mode?: 'ordinal-sequence' | 'set-identity'` 与 `ordinalMap?: Partial<Record<SubshapeType, number[]>>`。
  - `signatureEqual` 与参数起点 / 采样方向无关：圆用圆心/轴/半径不变量，其余用排序后的采样点集合（允许边方向反转），**不跳过 seam 边几何核对**（严于 W3-3 的 `compareWithSeamInfo`）。
  - `buildSetIdentityWitness` 以「约束最紧优先」求严格双射；同签名子形状可互换；任一源签名无匹配或双射冲突即 fail-closed。
  - `buildOrdinalSequenceWitnessFromHandles` 首选全序列逐位相等，失败才尝试集合式双射；失败 reason 保持原序列诊断串（`dressup-reason-classify` 口径不变）。
- `src/static-subelement-resolver.ts`：消费 `ordinalMap` 发射候选序号 `${ctor}(targetVar, mapped)`，并在 `shape-expression` 裁决中回传 `ordinal: mapped`；越界/非整数仍 fail-closed。
- `src/dressup-edge-verdict.ts`：C2 证明携带 `ordinal` 时，`isPd` / Part 路径均返回映射后的候选序号供 `cad.edges(base).nth(ordinal-1, { kernel: 'occt' })` 发射；未映射时退化为原 ordinals（全序列见证行为不变）。
- `src/convert.ts`：`FAIJS_GATE_TRACE` 的 `ordinal-probe` 行补 `mode=` 审计字段。
- `src/s1b-parametric-ordinal-witness.test.ts` / `src/dressup-edge-verdict.test.ts`：置换认证与 ordinalMap、几何漂移拒收、映射序号发射、dressup 映射发射用例。

## 3. 验收

- `npm run test:unit`：77 文件 **955 测试**全绿（+3）；`npx tsc --noEmit`、`npx eslint src`、`npm run build` 通过。
- roundtrip（`../qq/三星galxy t9.FCStd`、`../qq/播放器.FCStd`、`../library2/015.FCStd`、`../library2/016.FCStd`）：**4/4 PASS**（`fail=0, skip=0`）；两个新 PASS 按序追加至 `scripts/roundtrip-pass.txt`（126→128）。
- CI 关键回归 v2 parity（`scripts/fcstd-parity-v2-gate.txt` 9 件）：**9/9 MATCH**（含 060）。
- 与 W4 基线 `41f61cbc` 在独立 worktree 对照：g9 1→1、iPhone se5 2→2、015 1→1、016 1→1，无 import 回退。

## 4. 残余 `chained-dressup` 归属

`三星g9`（`Fillet005`）、`iPhone se5`（`Chamfer002` / `Chamfer`）等仍未释放，经 W5 探针证实原因是**内部基座重建几何不一致**（0.55 mm 级顶点位移、倒角位置整体偏移），而非子形状枚举序或圆相位。集合式见证不能也不应放行此类样本；正确方向是阶段 3 前驱链重放 / 基座重建能力（`chained-dressup` 上游特征保真），继续 fail-closed，不放宽容差、不引入运行期换边。
