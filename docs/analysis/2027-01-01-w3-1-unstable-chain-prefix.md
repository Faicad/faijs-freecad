# W3-1：unstable-chain 门收窄到重放链前缀（含 loose-tree 基座解禁）+ 等价门失败分层冻结

- 日期：2027-01-01
- 依据：`docs/plans/2026-12-30-import-brep-status-and-elimination-plan.md` §7.6 W3（按 W2 Top 原因逐项提升证明与能力）
- 代码基线：`main` 同步 `gitcode/main` 的 `5b4421df`（`@faicad/faijs-all` 0.58.0，`npm install` 后 `node_modules/@faicad/faijs` 实测 0.58.0）；0.58.0 下既有基线 `typecheck` / `lint` / `build` / 全量单测 920 通过后再做本项。

## 1. 起点：W2 Top-1 原因

W2 全量原因统计（`out/dressup-reasons-057.jsonl`，202 件含 dressup 产品）中，待释放 dressup 对象的 Top-1 原因是：

- `fillet-edge-lineage-unresolvable: unstable-chain`：111 对象
- `chamfer-edge-lineage-unresolvable: unstable-chain`：29 对象
- 合计 **140 对象 / 52 产品**，占待释放队列最大单一桶。

用源 FCStd 逐对象静态分解这 140 个对象（`out/tmp-analyze-unstable.ts` → `out/tmp-unstable-rows.txt`）：

| 静态类别 | 对象数 | 说明 |
|---|---:|---|
| prefix-unstable | 73 | Base 之前的链前缀确实含 Pattern/Mirrored/Loft/Thickness，重放确实覆盖不到 |
| suffix-only-unstable | 38 | 不可重放特征只在 Base **之后**；`buildReplayOps` 在 `uptoFeatureName`（Base）处停止，永不会重放它们 |
| non-PD-base（loose） | 25 | Base 是 Part-workbench 图元/布尔树（Box/Cylinder/Cut/Extrusion/Revolution），被 `!baseObj.type.startsWith('PartDesign::')` 一刀切拒绝 |
| base-unstable | 4 | Base 自身就是不可重放类型 |

即 140 个中有 **63 个**是被保守门误杀，重放链本身并未覆盖那些不可重放特征；且 G3-2d 早已为 Body-less Part-workbench 基座提供 `buildLooseReplayOps`，但旧门让它们从未被尝试。

## 2. 改动

### 2.1 `unstable-chain` 只看重放实际覆盖的链前缀

- `src/edge-remap.ts`：新增 `UNSTABLE_REPLAY_FEATURE_TYPES` 与纯函数
  `unstableReplayChainReason(baseFeatureName, chainFeatureNames, typeOf)`：
  仅检查 `chainFeatureNames.slice(0, indexOf(baseFeatureName)+1)`，前缀内命中不可重放
  类型（或 Base 自身命中）才返回原因；Base 之后的特征不阻断 remap。
- `src/convert.ts`：G3-2 的 `unstableChain` 改用上述函数；同时删除
  `!baseObj.type.startsWith('PartDesign::')` 的一刀切拒绝，把非 PartDesign 基座交给
  `computeEdgeOrdinalRemap` 既有的 loose-tree replay（`buildLooseReplayOps`）。
  - 不可重放（loose 链中间 Fillet/Chamfer、缺失 profile 等）时 replay 会给出具体
    `reason`，仍登记 `edgeRemaps ok:false` → 翻译器走既有 fallback（不赌原始 EdgeN）。
  - C1 策略门（`non-partdesign-base`/`transformed-base`/`chained-dressup`/`on-thicken-nameless`）
    与 `remap ok:false 不被 C2 绕过` 规则保持原样。
- 单测：`src/edge-remap.test.ts` 新增 3 测试（Base 前/含 Base 命中、suffix-only 不阻断、
  non-PD 图元/布尔基座不因基类被拒）。

### 2.2 附带修复：等价门同 pass 多失败根分层冻结（防连带回归）

首轮复测 52 件时出现唯一回归 `library/006.FCStd`（imports 4→5）：

- 该件 `Fillet`（base=`Part::Extrusion`）被新的 loose replay 释放到 `cad.fillet` 候选，
  与源 `.brp` 仅差 `dVol=4.35e-8`（> 门 1e-8 绝对容差）→ 门正确拒绝并冻结 `Fillet`。
- 但其下游 `Part__Mirroring` 镜像的正是 Fillet 的**试验候选**，同 pass 连带失败被冻结成
  L3′ import（基线它凭 Fillet 的 L3′ 导入是 certified 的）→ 多 1 个 import。

修复：新增 `src/gate-failure-order.ts`（`collectVariableDeps` + `partitionGateFailures`），
`src/convert.ts` 在同一 pass 的 gate 失败集合中只冻结「不被其它失败根传递依赖」的最上游根，
依赖失败根的下游根推迟到下一 pass 重新裁决（仍 fail-closed：下一 pass 若再失败即冻结；
依赖环/重名则全部冻结保证收敛；pass 上限与 ledger 不变量不变）。
单测：`src/gate-failure-order.test.ts` 5 测试。

该修复不仅消除 `library/006` 回归（4→4），还让既有「上游失败连带冻结」的下游根
（`library/078` 6→5、`library2/085` 9→4、`library2/030` 31→30→28）在重生成后重新拿到证书。

## 3. 真实产品复测（最终代码，相对 W0 同代码基线）

52 件涉及 `unstable-chain` 的产品全部 `ok:true`（`out/w3-pool-final/`，汇总 52/52），
**13 件 import 下降、0 件上升、0 件失败**，imports 合计 **340 → 319（−21）**：

| 产品 | 基线 imports | 现在 imports | 变化 |
|---|---:|---:|---:|
| library/031.FCStd | 14 | 11 | −3 |
| library/038.FCStd | 7 | 6 | −1 |
| library/078.FCStd | 6 | 5 | −1 |
| library2/020.FCStd | 6 | 5 | −1 |
| library2/021.FCStd | 12 | 11 | −1 |
| library2/030.FCStd | 31 | 28 | −3 |
| library2/085.FCStd | 9 | 4 | −5 |
| library2/097.FCStd | 4 | 3 | −1 |
| qq/65-34 (1).FCStd | 1 | 0 | −1 |
| qq/65-36 (1).FCStd | 2 | 1 | −1 |
| qq/65-36.FCStd | 2 | 1 | −1 |
| qq/fiml lader.FCStd | 3 | 2 | −1 |
| qq/瓶子概念.FCStd | 5 | 4 | −1 |

其余 39 件 imports 不变（含 `library/006.FCStd` 4→4、`library2/063.FCStd` 5→5）。

### 原因前后数量

- `unstable-chain` 原因对象：**140 → 77**（仍命中的只剩 prefix-unstable 73 + base-unstable 4；
  其余 63 个被误杀对象不再被判 `unstable-chain`：能通过 remap + 等价门的直接释放，
  不能通过的改记 replay 的真实失败原因（domain drift/degenerate/loose 链中间 dressup 等））。

## 4. 验证

- 13 件 import 下降样本全部在最终代码下验证：
  - **roundtrip（occt-wasm `.faijs`→FCStd）**：11/11 PASS（`out/tmp-roundtrip-w3.json` /
    `out/tmp-roundtrip-w3b.json`：total=11, pass=11, fail=0, skip=0）+ 2/2 PASS
    （`out/tmp-roundtrip-w3-added.json`：total=2, pass=2, fail=0, skip=0）。
  - **v2 parity（FreeCAD truth oracle）**：11/11 MATCH（`out/tmp-parity-w3/`，
    `gateSummaryChecked=11, archiveContractChecked=11`）+ 2/2 MATCH
    （`out/tmp-parity-w3-added/`）。
- `scripts/roundtrip-pass.txt` 按编号顺序新增 11 条（原 109 条 → 120 条）：
  `../library2/020.FCStd`、`../library2/021.FCStd`、`../library2/030.FCStd`、
  `../library2/085.FCStd`、`../library2/097.FCStd`、`../qq/65-34 (1).FCStd`、
  `../qq/65-36 (1).FCStd`、`../qq/65-36.FCStd`、`../qq/fiml lader.FCStd`、
  `../qq/瓶子概念.FCStd`、`078.FCStd`（`031.FCStd`、`038.FCStd` 原本已在清单）。
- 单测：`npm run test:unit` **77 文件 928 测试全绿**；`npm run typecheck` / `npm run lint`
  / `npm run build` 通过。

## 5. 后续（W3 下一项）

按 W2 原因 Top 列表继续逐项处理（每项独立提交）：
1. `replay domain drift`：重放链构造与运行期发射的几何域漂移（曲线/圆角顺序差异）→ 补
   `edge-remap` 的曲线感知匹配或 C2 锚定证明覆盖率；
2. `referenced edge degenerate`：引用边在冻结基座 `.brp` 上退化为单顶点（vertex count 1）
   的边——评估几何/曲线类型感知身份键；
3. `chained-dressup`：基座本身是 dressup/变换/减材/非 PartDesign 时补齐 C2 全序列签名见证
   以合法触发 `releasePolicyGatesWithC2`；
4. 之后转入 W4（已发选择链但 import 未降的根链拆解）。
