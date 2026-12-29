# P3-2 T-A 多实体 / 布尔组合件分解：第一步（超预算 compound 逐子体预算放行）

日期：2026-12-29（基线 HEAD `09316dbf`，P3-1 收口之后）
范围：`docs/plans/2026-12-28-import-brep-reduction-plan.md` §P3 的 P3-2 T-A
（多实体 / 布尔组合件分解）首步；只做转换期静态判定，不做任何运行期尝试或兜底；
不放宽 `equivalence-gate` 容差，不改 judge 真值。

## 1. 结论

- **新增 2 个产品 / 2 个对象的参数化重建并各减少 1 次 `cad.import_brep`**：
  - `library2/044` `Cut002`：`importCalls 3 → 2`，ledger `3/3/0 → 3/2/1`
    （`total/l3Prime/rebuilt`），gate `1/0/1 → 2/1/1`，映射
    `rebuilt|Part::Feature|brep-rebuilt:compound`；4 个 22 面 solid 全部为
    `stacked-chamfer-prism`。
  - `library2/030` `Array002`：`importCalls 32 → 31`，ledger `85/32/0 → 85/31/1`，
    gate `56/45/11 → 57/46/11`；8 个 22 面 solid 全部为 `pocket-prism`。
- 两个对象都由 `analyzePartFeatureBrp` 在转换期静态判定为 `compound`，再经
  `equivalence-gate` 同核证书通过后发射，**不是**只在账本里记成功。
- 定向回归 10 件（覆盖新增 2 件与 T-A 探索对象 `library/019`、`library/028`、
  `library/030`、`library/092`、`library/093`、`library2/018`、`library2/053`、
  `library2/068`）：全部 `converted+ran`，FreeCAD v2 judge **10/10 MATCH**；
  除上述 2 件外 gate/ledger 与 P3-1 基线完全一致。

## 2. 改动

`src/rebuild/brep-analytic.ts`：

1. **硬门 / legacy 门拆分**：保留 2 MB / 8000 TShapes 的硬门；原 1 MB / 400
   TShapes 的 `too-complex` 改为 `legacyTooComplex`。
2. **有界 compound 逐子体预算放行**（静态，确定性）：
   - 只有落在 `COMPOUND_LIFT_MAX_CHARS = 400_000` 且
     `COMPOUND_LIFT_MAX_TSHAPES = 1200` 包络内的 legacy 超预算形状才进入
     `fromBREP` 逐子体检查；包络外直接返回 `too-complex`（不解析 BREP）。
   - 包络内仍要求多 solid（单 solid 保持 `too-complex`），且每个 solid 面数
     ≤ `COMPOUND_SOLID_MAX_FACES = 64`；任一子体超面数即静态返回
     `solid-count:N`（census 稳定），不做任何构造性搜索。
   - 通过后逐子体走既有 `analyzeSolidHandle`（prism → revolute → pocket /
     stacked-chamfer / turned-nut / step-union），全部命中才返回 `compound`；
     任一子体 gap 仍返回 `solid-count:N`。
3. `src/equivalence-gate.ts`：仅把 `FAIJS_GATE_TRACE` 的证书 reason 截断从
   90 字符放宽到 1200，便于诊断；不影响判据与默认容差。

### 为什么需要 400 KB / 1200 TShapes 包络

`library/092` 与 `library/093` 各有 46 个 legacy 超预算 BREP，其中有 32 个
「2 solid、面数 57/11」的 compound。放行后这些对象都会进入逐子体构造性搜索
（每个约数秒），导致 `library/092`、`library/093` 转换从约 9.5 分钟恶化到
>900 s（TIMEOUT）。加包络后二者立即回到 P3-1 基线：
`gate 44/40/4`，转换在 900 s 内完成并 MATCH。包络是静态复杂度上限，不针对
样本名特判；`library2/030`、`library2/044` 的目标 compound 分别为 163 KB/1105
TShapes 与 128 KB/553 TShapes，均在包络内。

## 3. T-A 清理结果与边界

对 spike §3.2 的「表面全解析」产品逐子体探测（`out/p3-2/probe/`，scratch
不入库）：

| 产品 | T-A 对象与子体 | 当前可落地性 |
| --- | --- | --- |
| `library2/044` | `Cut002`：4 solid × 22 面，均 `stacked-chamfer-prism` | **已放行**（compound + gate 通过） |
| `library2/030` | `Array002`：8 solid × 22 面，均 `pocket-prism` | **已放行**（compound + gate 通过） |
| `library/028` | 17 solid；s0 450 面（cyl 221 + plane 229），s6 15 面 `not-a-prism` | 面数预算拒绝，保持 `solid-count:17`；混合子体若用 2 个 import 会抬高 import 次数，不做 |
| `library2/018` | 3 solid；s1 revolute，s0 54 面、s2 46 面（含 24 bspline 边）均 `not-a-prism` | 需布尔/特征分解；整产品 gate 仍 `38/0/38`（底座 `shellWithHistory` 构造失败） |
| `library2/053` | 5 个相同 11 面 solid：L 形截面（R0.3 圆角）沿 Y 拉伸 ∪ 底部沿 X 向 V 形楔块 | 是 **prism ∪ wedge-prism** 布尔并，现有 tier 均 `not-a-prism`；需新增布尔 CSG tier |
| `library/019` | `Fusion007`：2 个圆台（cone + 2 plane）均为 revolute；`Fusion009001`：4 个 19 面 solid `not-a-prism`（筒 + torus 圆角 + 压花底板） | `Fusion007` 已能在转换期生成 compound(revolute×2) 计划，但被同核 gate 的 `solid-delta-exceeds-tolerance` 拒绝：源 BREP 顶点容差 1e-7 使 bbox 外扩 2e-7，compound 跨度 13.7 → 相对 1.46e-8 > 1e-8；体积/面积/质心一致到 1e-15，不是几何不等价。**未放宽 gate 容差**，`Fusion007` 保持 L3′ |
| `library/030` | `Shape002`：5 prism + s0 115 面 + s6 132 面；`Shape003`：4 pocket-prism + 4 个含 bspline 面 solid | s0/s6 超面数预算，其余含 spline 面；保持 gap |
| `library/092` / `library/093` | `Part__Feature052-055`：s0 78 面（torus/cyl/cone/plane 含 63 bspline 边），s1 6 面但仅约 172° 部分环 | s0 超 64 面预算；s1 重建整圈体积 5.43 vs 目标 31.97，非整回转；保持 gap |
| `library2/068` | T-A 对象为 extrusion 曲面 + ellipse 边混合（Common004 等子体均 gap） | 保持 gap；gate/ledger 与基线一致 |

**已回退的实验**：`revolute` 截面 6 方位角重试（用于绕开 `Fusion007` 恰好落在
基准截面里的 bezier seam）。实测 `Fusion007` 仍因上表 bbox 包络 artifact 被
gate 拒绝，无任何对象因此获得证书；同时给 `library/092` 类重样本增加无谓
section 调用，故未纳入提交。

## 4. 验证

- `npm run typecheck`、`npm run lint`、`npm run build`：通过。
- 单测：`npx vitest run src/brep-analytic.test.ts`（28 passed，新增合成 12 个
  box 的 compound：TShapes=409 > 400 且在包络内，逐子体全部判 prism；>400 KB /
  >2 MB 超预算保持 `too-complex`）；`npx vitest run src/equivalence-gate.test.ts`
  （8 passed）。
- 真实样本定向 parity（`FAIJS_PARITY_SKIP_STEP=1`，`p1-parity-run --jobs 1/2
  --timeout 600/900` + `p1-parity-judge --contract 2` + FreeCAD 26.3.0）：
  10/10 `converted+ran`，10/10 MATCH；`library2/044`、`library2/030` 的
  `importCalls` 各 -1。
- 全量 503 回归：沿用 P3-1 已提交的全量基线（`09316dbf`，503/503 MATCH），
  本轮仅定向回归受改动影响的 10 件及 T-A 邻近样本；改动点仅在
  `analyzePartFeatureBrp` 的 legacy 超预算分支，未改普通路径、未改 judge 容差。

## 5. 后续

- P3-2 T-A 下一步需要新 tier 才能继续扩大：先做通用布尔并/差分解
  （如 `library2/053` 的 prism ∪ wedge-prism），再处理 `library/019/018/028`
  的混合解析布尔；混合子体若必须多个 import 会抬高 import 次数，不符合本仓
  「不增 import」口径，暂不做。
- `library/019 Fusion007` 的 gate bbox 包络 artifact（FreeCAD BREP 顶点容差
  1e-7 外扩）仅记录为边界，不在本轮放宽 1e-8 判据；若后续要收口，需要单独的
  测量口径变更评审。
- 按计划顺序，T-A 收口后推进 P2 前置的静态子边 / edge lineage S0 → S1
  （`docs/plans/2026-12-29-static-subelement-edge-lineage-plan.md`），并与 P1 残留
  翻译器 P1-5/6/8/9 穿插。