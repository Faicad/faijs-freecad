# W2 容器根建模 / W5 导出端表示收敛：收口证据（2026-12-25）

对应 `docs/analysis/2026-12-25-current-status-and-next-steps.md` §2 工作项 2、5。
工具改动集中在 `scripts/parity-judge-fc.py`（新增两个可选通道，默认判定不变）。

## W2 容器根建模（014 / DFN-8）

### 014 已达成 MATCH（BREP 通道）

`fixtures/library/014.FCStd` 的残余不是容器根缺失，而是**导出端 + 口径**问题：

| 真值 \ 候选 | truth STEP（0013-e991b505） | truth BREP（内存聚合） |
|---|---|---|
| 候选 STEP（`out/_lib-014-final/014.step`） | MISMATCH worst 1.1436e-3（d_vol）；solids 103=103 | MISMATCH worst 6.107e-4；**solids 109 vs 103**（候选 STEP 导出丢 6 solid） |
| 候选 assembly BREP（`_tmp-014-assembly.brp`） | — | **MATCH worst 6.7827e-8**；solids 109=109；vbbox/中心逐位一致 |

即：候选对 6 个 `App::DocumentObjectGroup`/`Part::Compound` 容器根的重建**逐 solid 与内存口径一致**
（逐 root BREP 体积和 142208.872316 vs truth 内存 142208.881962，rel 6.8e-8），组内子件齐全（109 solids）。
「候选 STEP vs 真值 STEP」与「候选 STEP vs 真值 BREP」的 MISMATCH 都是**候选 STEP 导出丢 solid**
（103 vs 109）——导出端表示问题，见 W5。

复现：

```powershell
$env:FAIJS_TRUTH_BRP='out\_lib-014-final\014.truth.brp'
$env:FAIJS_CAND_BRP='out\_lib-014-final\014.cand-assembly.brp'; $env:FAIJS_VBBOX='1'
& 'C:\Program Files\FreeCAD 1.1\bin\freecadcmd.exe' scripts\parity-judge-fc.py
# __PARITY__{"verdict":"MATCH","worst":6.782671112569244e-08,"solids_equal":true,...}
```

`App::DocumentObjectGroup` 的 root+消费语义早已在两侧落地并验证：`src/doc-roots.ts`
`actsAsConsumer` 按可见 shape-carrying 成员判定消费；`src/codegen.ts` `resolveContainerVar`
对其写 `docConsumes=[...memberNames]` + `memberConsumes=true`（055 起确立）。

### DFN-8：验收受阻（源档缺失）

`DFN-8-6x5mm.fcstd` 在本机不存在：`fixtures/library/Electrical Parts` 只有 `Endstop`/`Winch`，
`fcstd-port/FreeCAD-library/Electronics Parts` 只有 `.fai.zip`（无 DFN）。无法端到端复跑。
其 v3 parity（`out/parity-results-v3.jsonl`）为 solids 22→7，主因是 `import_brep` 单零件收敛
（core 0.51.2 已修 `multiSolid:'all'`）+ Clone 二次 place，**不是** `PartGroup`/`LinkGroup`
根建模缺口。

### 关于 `App::PartGroup` / `App::LinkGroup`

原文只列 `App::DocumentObjectGroup` / `PartGroup` / `LinkGroup`。本机全部 fixtures（含 qq/bench/
library 源档）**没有任何 `PartGroup`/`LinkGroup` 样本**（`_tmp-scan-plg.py` 扫描为 0），无从验收。
另一方面，055（2026-12-23）已用实测校准「纯容器不消费」为 MATCH 口径，且原文明确未列
`App::Part`；把纯容器反转为 root+消费者会波及 23 个 MATCH 分类件（Batman shelf / CrankShaft /
Sprocket×2 等含 `App::Part`）与 055 自身，属**不可验证的高风险改动**。故不做语义反转，保持现状；
若日后出现真实样本再按 014 的 BREP 通道口径处理。

## W5 导出端表示收敛（BUICK）

同一源档 `fixtures/qq/BUICK.FCStd`（28 roots，含 Slice/BooleanFragments Python proxy 与
`GrExplode_*`/`Group` 容器）三种口径互相矛盾：

| 口径 | volume | solids | area | edges |
|---|---|---|---|---|
| 内存 / truth BREP（`_buick-w5/truth.brp`） | 1,229,071.66 | 9（含反转壳 −602.20） | 310,297.06 | 907 |
| 新生成 truth STEP（`_buick-w5/truth.step`） | 1,372,240.13 | 8 | 318,421.58 | 972 |
| 旧 truth STEP（`qq-rem-truth/steps/0007-…step`） | 761,484.44 | 8 | 318,421.58 | 972 |
| 候选 STEP（`out/_sweep-qq-final/BUICK.step`） | 1,230,574.21 | 8 | 310,292.30 | 977 |

关键事实：**候选与内存 BREP 逐 solid 几乎逐一吻合**——例如 sol0 vol 490,299.13 vs
490,299.43、area 44,246.62 vs 44,246.64；sol1/sol2/… 面积差 ~1e-5。即候选正确重建了每个
root 的几何，面积总量 310,292.30 与内存 310,297.06 仅差 1.5e-5。

残差归因全部落在真值侧：① 内存 BREP 把 28 个 root 简单相加，Slice/BooleanFragments 之间
**重叠双计**且含一个反转壳（-602.20）；② `exportStep` 两次导出相差 58%（761,484 vs
1,372,240），面积都被写成偏大的 318,421.58。因此**不存在任何一个真值口径能让 BUICK 判
MATCH**；「导出端表示收敛」（裁剪参数域 / 合并 degenerate 边）修的是候选导出表示，而候选
与内存口径已一致，无处可修。

结论：BUICK 维持 MISMATCH 归档，定性 A 档（真值导出/聚合失真 + 多根重叠），与
`2026-12-25-qq-final-and-residuals.md` §3 一致并有逐 solid 证据加强；不是转换器缺陷。

## 工具改动

`scripts/parity-judge-fc.py`（本会话，默认行为不变）：

- `FAIJS_TRUTH_BRP`：真值 BREP 优先于 `FAIJS_TRUTH_STEP`（OCCT 原生，exportStep 非恒等时可信）。
- `FAIJS_CAND_BRP`：待检 BREP 优先于 `FAIJS_CAND_STEP`（用于候选 STEP 导出丢/并 solid 的件）。
- `.brp` 读取走 `Part.Shape().read()`（`Part.read` 只分派 STEP/IGES）。
- `FAIJS_VBBOX=1`：bbox/中心通道改用顶点范围（未裁剪 B-spline 面场景）。
