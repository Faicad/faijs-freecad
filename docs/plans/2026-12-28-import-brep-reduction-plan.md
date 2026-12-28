# import_brep 消除与参数化提升调研及实施方案

> 日期：2026-12-28
> 仓库：`faijs-freecad`（HEAD `9300293`）
> 统计口径：**最终 faijs 脚本级 census**（`scripts/faijs-script-census.mjs`），不使用 `rows.jsonl.ledger` 的 `mapping.json` 等级字段代替脚本口径。
> 配套工具：`scripts/import-brep-audit.mjs`（本次新增，可从 census + 归档 mapping 复现本文数据）。

## 1. 结论摘要

- 当前 493 件全量样本 **493/493 MATCH**。最终脚本中 329 件含 `cad.import_brep`（66.73%），共 6948 次调用；164 件无 `import_brep`（33.27%），其中 161 件含真实参数化建模（149 件纯 L1 + 12 件纯 L2），另 3 件无几何。
- 调用量高度偏斜：`qq/鞋模.FCStd` 单件 3494 次，占全库 50.3%；它由原始 BREP 载体构成（3493 个 `Part::Feature` 冻结件，仅 1907 个唯一 sha256），没有可回放的特征历史。**主目标必须按“产品级零 `import_brep` 数量”考核，调用量只作辅助指标并单独扣除鞋模影响**；否则会被单一原始资产样本绑架。
- 在 304 件当前 MATCH 归档 import 产品中（3393 个 L3′ 对象，覆盖 2665/6948 次调用），对象类型与冻结原因高度集中：
  - 泛化 `shape-asset` 2012 个对象/217 件；
  - `chained-dressup fallback` 275/87；
  - `draft-array-frozen` 106/27；
  - `extrusion-non-sketch-base` 74/18；
  - `fillet-edge-lineage-unresolvable: unstable-chain` 65/28；
  - `compound-missing-members` 60/9；
  - `mirrored-frozen` 49/38；
  - `sweep-nonreplay-input` 33/14。
- 产品级反事实上限（304 件严格样本，假设列出的类别全部转参数化且无新增回归）：
  - 只解决 `dressup`：45 件产品可完全无 import；
  - `dressup + thickness + pattern_mirror`：71 件；
  - 再加 `sweep_loft`：94 件；再加 `draft_array`：98 件；
  - 解决所有非 dressup、非 raw `Part::Feature`/Python 类别：60 件（全库粗估 224/493 无 import）；
  - 解决除 raw `Part::Feature` 与 Python 代理之外的全部类别：**171/304 件（全库粗估 335/493，约 68%）**；剩余约 158 件仍依赖原始 BREP / Python 代理。
  - 上述都是分类上限测算，不是分阶段承诺。
- 建议路线：先把**转换期建设性排练 + 同核等价证书**做成统一的参数化准入基础（复用 `src/rebuild/emit-rehearsal.ts`、`src/equivalence-gate.ts`），再按“低风险冻结门重开 → 缺失特征翻译器 → 拓扑/边血统系统性修复 → Python proxy replay → raw Part::Feature L2 重建”推进。任何候选分支只有在转换期静态验证等价后才发射参数化脚本；未通过就保持 L3′，不引入任何运行期兜底。

## 2. 基线、指标与护栏

### 2.1 当前最终脚本基线（493 件）

| 指标 | 数值 |
|---|---:|
| 全量样本 / MATCH | 493 / 493 |
| 含 `import_brep` 产品 | 329（66.73%） |
| 无 `import_brep` 产品 | 164（33.27%） |
| 其中真实参数化建模（无 import 且有建模 op） | 161（纯 L1 149 + 纯 L2 12） |
| 无几何产品 | 3 |
| `import_brep` 调用总数 | 6948 |
| `.brp` 资产数 | 7945 |
| `createSketch` / `sketchOnPlane` / `profile` 调用 | 1971 / 562 / 35 |
| `.contour.json` 资产 | 137 |

调用集中度：top1 3494 次（50.3%，鞋模）、top5 4137 次（59.5%）、top10 4685 次（67.4%）、top20 5252 次（75.6%）、top50 5923 次（85.2%）。

### 2.2 指标定义（写入后续验收，不混口径）

- **主指标**：最终 faijs 脚本中 `import_brepCalls == 0` 的产品数（`zero-import products`）；另单列“无 import 且存在建模 op”的 `real-parametric products`，当前为 161。
- **辅助指标**：
  - 纯 L1 / 纯 L2 产品数；L3′ 对象数；
  - `import_brep` 调用数（同时报告“剔除鞋模后的调用数”）；
  - `.brp` 资产数与产品 zip 体积。
- **不接受的替代口径**：只看 `mapping.json` 的 `parametricLevel` 汇总、只看 `rows.jsonl.ledger`、把 L2 重建计为 L1、只数对象数不看产品是否仍含 L3′。每次阶段汇报都必须给脚本级 census 的结果。
- **硬护栏**：
  - 全量 493 件保持 MATCH（`worst=0`、根对象集合一致）；任何产品不得出现 `import_brepCalls` 上升；
  - 不放松匹配容差、不改已有 golden；不新增 gap/timeout；
  - 遵守 AGENTS.md：结论在转换期静态判定；禁止运行期 try/catch 试验或“先发射再看”；无 `blocked` 终态；L1→L2→L3 优先级不变；L3′ 认证/provenance 不削弱；
  - 新增 L1 样本若进入转换清单，按铁律同步 `scripts/roundtrip-pass.txt` 与编号桶；
  - 新代码改动前 `git pull --rebase`，提交同时推 `gitcode` 与 `origin`。

## 3. import_brep 案例剖析

### 3.1 数据来源与覆盖限制

- 脚本级 census：`out/fcstd-parity-v2-full2/script-census.json`，493 件全部成功解析（468 件 MATCH 归档 + 25 件现场转换）。
- 对象级 mapping：`fixtures/<bucket>/MATCH/<stem>/product.fai.zip` 内的 `mapping.json` 与源 `Document.xml`。**严格口径只统计当前 MATCH 归档**：304/329 件 import 产品有 mapping，覆盖 3393 个 L3′ 对象；未覆盖 25 件现场转换中 23 件只有旧桶归档、2 件无归档（`library2/059`、`library2/073`），旧归档 mapping 可能过期，不混入主原因占比。
- **调用量覆盖提示**：304 件严格归档只覆盖 2665/6948 次调用；未覆盖的 25 件现场转换含 4283 次（61.6%），其中鞋模占 3494 次。故下文的类型/原因分布描述的是“普通产品的结构性问题”，不是调用量加权结果；鞋模单独取证。
- 复现命令：
  ```bash
  node scripts/import-brep-audit.mjs \
    --census out/fcstd-parity-v2-full2/script-census.json \
    --corpus fixtures --out out/fcstd-parity-v2-full2/import-brep-audit.json \
    --md out/fcstd-parity-v2-full2/import-brep-audit.md
  ```
  加 `--include-fallback-archives` 可得到 327 件诊断口径（含 23 件旧桶 mapping）。

### 3.2 对象类型与冻结原因（304 件严格归档，3393 个 L3′ 对象）

类型 Top（对象数 / 涉及产品数）：

| 类型 | 对象 | 产品 |
|---|---:|---:|
| `Part::FeaturePython` | 1043 | 98 |
| `PartDesign::Fillet` | 552 | 114 |
| `Part::Feature` | 511 | 74 |
| `Part::Extrusion` | 128 | 33 |
| `PartDesign::Chamfer` | 118 | 56 |
| `Part::Fillet` | 111 | 45 |
| `Surface::Filling` | 86 | 20 |
| `PartDesign::FeatureBase` | 72 | 26 |
| `Sketcher::SketchObject` | 64 | 32 |
| `Part::Compound` | 60 | 9 |
| `PartDesign::SubShapeBinder` | 52 | 22 |
| `PartDesign::Mirrored` | 49 | 38 |
| `Part::Sweep` | 49 | 24 |
| `PartDesign::AdditivePipe` | 33 | 30 |
| `PartDesign::Thickness` | 32 | 20 |
| `PartDesign::Pocket` | 31 | 19 |
| `PartDesign::AdditiveLoft` | 28 | 20 |
| `PartDesign::ShapeBinder` | 27 | 11 |
| `PartDesign::Hole` | 26 | 14 |
| `App::FeaturePython` | 26 | 5 |

原因 Top（对象 / 产品）：

| 原因 | 对象 | 产品 |
|---|---:|---:|
| `shape-asset` | 2012 | 217 |
| `shape-asset: chained-dressup fallback` | 275 | 87 |
| `shape-asset: draft-array-frozen` | 106 | 27 |
| `shape-asset: extrusion-non-sketch-base` | 74 | 18 |
| `fillet-edge-lineage-unresolvable: unstable-chain fallback` | 65 | 28 |
| `shape-asset: compound-missing-members fallback` | 60 | 9 |
| `shape-asset: mirrored-frozen` | 49 | 38 |
| `shape-asset: sweep-nonreplay-input` | 33 | 14 |
| `shape-asset: sketch-fallback(sketch-open-chain-broken)` | 32 | 21 |
| `shape-asset: fillet-non-edge-sub fallback` | 29 | 18 |
| `fillet-edge-lineage-unresolvable: chain replay fuse failed` | 29 | 15 |
| `fillet-non-partdesign-base:Part::Fillet fallback` | 28 | 14 |
| `fillet-edge-lineage-unresolvable: replay domain drift` | 25 | 3 |
| `fillet-transformed-base:PartDesign::PolarPattern fallback` | 23 | 15 |
| `fillet-non-partdesign-base:Part::Cut fallback` | 21 | 16 |
| `shape-asset: extrusion-shell` | 20 | 8 |
| `pocket-face-profile-addsubshape` | 19 | 9 |
| `feature-translation-pending` | 17 | 12 |
| `shape-asset: multi-section-sweep` | 16 | 11 |
| `shape-asset: cut-over-frozen-sweep` | 16 | 6 |

Python 代理 Top（对象 / 产品）：

| Proxy | 对象 | 产品 |
|---|---:|---:|
| `CompoundTools.CompoundFilter._CompoundFilter` | 352 | 17 |
| `a2p_importedPart_class.Proxy_importPart` | 174 | 4 |
| `Draft._Clone` | 120 | 25 |
| 未能解析到 Proxy 的 Python 对象 | 91 | 18 |
| `Draft._Array` | 52 | 23 |
| `BOPTools.JoinFeatures.FeatureConnect` | 51 | 13 |
| `draftobjects.array.Array` | 50 | 2 |
| `BOPTools.SplitFeatures.FeatureSlice` | 48 | 20 |
| `draftobjects.patharray.PathArray` | 35 | 5 |
| `FastenersCmd.FSScrewObject` | 30 | 8 |
| `BOPTools.SplitFeatures.FeatureBooleanFragments` | 28 | 8 |
| `freecad.Curves.ParametricBlendCurve.BlendCurveFP` | 10 | 5 |
| `ArchWindow._Window` | 7 | 7 |

### 3.3 产品级类别覆盖与反事实场景（304 件）

| 类别 | 涉及产品 | 仅含该类别的产品（消除即可整件无 import） |
|---|---:|---:|
| `dressup`（Fillet/Chamfer/边链冻结） | 180 | 45 |
| `python_other`（`Part::FeaturePython`/`App::FeaturePython`） | 88 | 16 |
| `sweep_loft` | 85 | 10 |
| `binder_surface_misc` | 78 | 4 |
| `part_feature`（原始 `Part::Feature`） | 74 | 12 |
| `pattern_mirror` | 59 | 8 |
| `other` | 52 | 6 |
| `extrusion` | 33 | 0 |
| `thickness` | 32 | 2 |
| `sketch` | 32 | 0 |
| `draft_array` | 29 | 1 |
| `pocket` | 19 | 1 |
| `offset` | 11 | 0 |
| `compound` | 9 | 0 |

累计反事实上限（304 件严格样本）：

| 假设解决的类别 | 整件归零产品数 | 全库零 import 粗估（164 + 件数） |
|---|---:|---:|
| 仅 `dressup` | 45/304 | 209/493 |
| `dressup + thickness + pattern_mirror` | 71/304 | 235/493 |
| 再加 `sweep_loft` | 94/304 | 258/493 |
| 再加 `draft_array` | 98/304 | 262/493 |
| 再加 `pocket/offset/compound/extrusion/sketch` | 114/304 | 278/493 |
| 再加 `binder_surface_misc + other`（即排除 raw `Part::Feature`/Python 以外的全部） | 171/304 | 335/493 |
| 所有类别（含 raw 与 Python，不现实） | 304/304 | 468/493（另 25 件现场转换另算） |

关键判断：

1. **只修 dressup 不够**：即使全部 fillet/chamfer 都解决，产品级仅多 45 件；必须与 sweep/loft、pattern、thickness、缺失翻译器等叠加。
2. **先做非 dressup 的结构性翻译器，收益确定且实现独立**：排除 raw 与 Python 后的结构性类别理论可再让 60 件产品整件归零（全库约 224）；其中多数来自缺失翻译器、冻结 strategy 重开与复合引用，不依赖边血统大改。
3. **raw `Part::Feature` 与 Python 代理是剩余天花板**：304 件中有 74 件含 raw `Part::Feature`、88 件含 Python 对象；长期需靠 L2 解析重建扩展与 `proxy-replay` 上游能力补齐，不能靠强制参数化。
4. **鞋模不是参数化目标**：源文件无特征历史，3493 个原始冻结 BREP 仅 1907 个唯一 sha256；可做同 sha256 资产去重复用（估 3494→约 1907 次调用，仅降调用/体积，不提升参数化率），放在最后。

### 3.4 现有能力、冻结门与可复用基础设施

- 白名单：`src/feature-translate.ts` 约 749 行，当前支持 `Part::Box/Cylinder/Cut/MultiFuse/Extrusion/Fuse/Chamfer/Fillet/Mirroring/Revolution/Sweep/Loft/Helix/Compound/Sphere`、`PartDesign::Pad/Pocket/Revolution/Groove/LinearPattern/PolarPattern/Mirrored/Fillet/Chamfer` 等。
- 兜底：非白名单与冻结分支统一走 `shape-asset` → `import_brep`（约 3251–3292 行）。
- 关键冻结门：
  - `Part::Offset`（约 3044–3073）：开放壳 `offset-of-open-shell` 冻结；
  - Draft Array（约 3082–3230）：有落盘 Shape 时**故意优先冻结**（`draft-array-frozen`），历史原因为面积/共面漂移及大副本 `cad.circularPattern` WASM fuse 风险；无资产时已有参数化路径；
  - `Part::Extrusion`（约 4370–4543）：非草图 Base 与 `Solid=false` shell 冻结；
  - `PartDesign::Mirrored`（约 4861–4869）：只要带 `shapeCarrier` 就无条件 `mirrored-frozen`，跳过已有 `cad.mirrorJoin` 路径；
  - Fillet/Chamfer（约 5124–5216 / 5218+）：链式 dressup、变换基座、选面、边 remap 不稳定统一冻结；
  - `convert.ts`（约 926–978）：构造 `edgeRemaps`；在 Pattern/Mirror/Loft/Thickness 或非 PartDesign 基座且自带冻结资产时直接 `{ok:false, reason:'unstable-chain'}`，否则调用 `src/edge-remap.ts` 的转换期 OCCT wasm 重放做边指纹匹配；
  - `Part::Sweep`/`Part::Loft`（约 5428+）：多截面、选定子边 Spine、Python profile/spine、非草图截面等冻结；
  - `PartDesign::AdditivePipe`、`AdditiveLoft`、`Thickness`、`FeatureBase`、`SubShapeBinder`、`PartDesign::ShapeBinder`、`Surface::Filling` 当前无专属 translator，直接走通用 `shape-asset`。
- 已有可复用 L2/验证设施：
  - `src/rebuild/emit-rehearsal.ts` 已用 `createRuntime` + `initOcctWasm` 在转换期执行完整发射链，并通过 `src/equivalence-gate.ts` 的 `certifyEmission` 对源 `.brp` 做同核等价证书（`GATE_TOLERANCE`；链内 `REL_TOL=1e-6`）；
  - `src/rebuild/brep-analytic.ts` 已有 `prism`、`revolute`、`compound`、`face`、`pocket-prism`、`stacked-chamfer-prism`、`turned-nut`、`step-union` tiers；
  - `src/edge-remap.ts` 已有转换期重放与边指纹匹配框架；
  - `src/proxy-replay/index.ts` 已有 P0 骨架（见 `docs/plans/2026-12-23-python-proxy-l2-replay-plan.md`）；
  - 拓扑/边血统长期配套见 `docs/plans/2026-12-26-edge-lineage-and-faijs-topology-refactor-plan.md`；
  - 当前依赖 `@faicad/faijs@0.54.0`：`split`、`booleanFragments`、`connect`、混杂 compound 的 `childShapes` 语义等 proxy-replay 依赖仍未齐。

## 4. 核心设计：转换期参数化准入与统一排练门

在修改任何冻结策略前，先建立统一的准入机制，避免历史上“放开后又因漂移/运行期 fuse 失败回退”的反复。

### 4.1 原则

1. **静态判定**：所有候选参数化分支必须在转换期决定是否发射；发射前必须通过某种确定性验证（解析证明或转换期同核排练证书）。
2. **默认保守**：验证不通过 → 原样走现有 L3′ `shape-asset` / `import_brep`，不得发射半成品，也不得在最终脚本里加运行期 try/catch/fallback。
3. **不降低现有 MATCH 判据**：证书容差沿用 `equivalence-gate`，不新设宽松阈值；L2 必须标 `parametricLevel: 'rebuilt'`，不得计入 L1。
4. **可审计**：mapping 记录升级后的等级、替代原因、证书摘要（或失败原因 `rehearsal-failed:<reason>`）；L3′ provenance/sha256 校验不变。

### 4.2 通用排练门（P0 基础件）

- 在 `src/rebuild/` 下新增/扩展通用的 `rehearseCalls`（或复用 `emit-rehearsal.ts` 的 runtime 封装）：
  - 输入：候选 faijs 发射调用片段（真实 codegen 将输出的同一条链）+ 源冻结 `.brp` 文本 + 对象/产品标识；
  - 在转换期用 `createRuntime` + OCCT wasm 执行候选链，调用 `certifyEmission` 比对最终 shape（volume/area/COM/bbox/拓扑等价通道与 `GATE_TOLERANCE`）；
  - 成功返回证书；失败返回明确 reason，由 translator 走既有 L3′ 分支。
- 性能与实现边界：
  - 仅对“本次新放开的候选对象 / 被冻结门拦截但满足静态前置条件的对象”运行排练，不对所有既有参数化对象重复跑；
  - 单次转换复用 OCCT runtime（避免重复初始化）；
  - 设定单对象/单产品排练预算与总耗时观测；对 `library2/059` 这类重样本做耗时回归记录，避免把转换推入 300s 超时；
  - 排练属于转换期静态判定的一部分，不进入最终 faijs 脚本。
- 验收：先用 2–3 个手工样本与已通过 MATCH 的 `.brp` 验证证书通道；增加单测覆盖“等价通过 / 体积漂移拒绝 / 拓扑不一致拒绝 / 运行异常转 L3′”。

## 5. 分轨实施路线

优先级依据“产品级归零贡献 + 实现独立性 + 回归风险”。各阶段完成后均需更新脚本 census 与 `fixtures/<bucket>/MATCH/.../product.fai.zip` 归档，再计算增量。

### P0：基线与测量（已完成/随本方案交付）

- 已具备 `scripts/faijs-script-census.mjs`（最终脚本 op/asset 统计，`npm run census:faijs`）。
- 本次新增 `scripts/import-brep-audit.mjs`：从 census + 归档 mapping 自动审计，输出 JSON/Markdown，支持严格 304 件口径与 `--include-fallback-archives` 诊断口径。
- 后续每次实现迭代固定执行：
  1. 目标样本转换 + parity judge；
  2. 更新对应 MATCH 归档；
  3. 重跑 census（变更样本或全量）与 audit；
  4. 核对：493/493 MATCH、无产品 `import_brepCalls` 上升、报告产品级与调用级双指标。

### P1：低风险策略门重开与缺失特征翻译器

目标：不依赖边血统/拓扑大改，先拿结构性收益；每项都要求 rehearsal 通过才升级，失败保持 L3′。

| ID | 对象/产品规模（304 件口径） | 现状与改动点 | 方案要点 | 验收 |
|---|---:|---|---|---|
| P1-1 | `PartDesign::Mirrored` 49/38（exclusive 8） | `feature-translate.ts` 4861–4869 一刀切 `mirrored-frozen` | 去掉无条件早退；对可静态解析 plane/originals 的 Mirrored 尝试 `cad.mirrorJoin`（或 mirror+union 既有分支），经通用排练门证书后发射；多实体/自交/不可解析仍冻结 | 至少拿下一个现有冻结样本；Mirrored 产品 `import_brepCalls` 下降且 493 全绿 |
| P1-2 | Draft Clone 120/25；Draft Array 106/27（另 `draftobjects.array.Array` 50/2） | Draft Clone 无 translator；Array 有资产时故意冻结（3082–3230） | Draft Clone 映射 `cad.clone` / `cad.place`（含缩放/变换属性先写属性契约）；Draft Array 在排练门验证与落盘 Shape 等价后再选择参数化路径（`cad.place` + `cad.compound` 优先，谨慎使用大副本 `circularPattern`）；不等价保持冻结 | 至少一批 Draft Clone/Array 产品降调用；面积/共面漂移不复发 |
| P1-3 | `PartDesign::Thickness` 32/20 + `Part::Thickness`；`Part::Offset` 开放壳 13/10 | 无专属 translator / 现有 open-shell 冻结 | 映射 `cad.thicken` / `cad.offset`（核对 Mode/Join/Reversed/Intersection/选面语义）；开放壳无有效实体时用排练门判断能否 offset+cap；不可能则保持 L3′ | 独立测试覆盖 solid/open-shell 两类；产品级增益≥分类 exclusive 2 件 |
| P1-4 | `sweep_loft` 85 件（exclusive 10） | `Part::Sweep` 33/14 冻结、多截面 16/11、`AdditivePipe` 33/30、`AdditiveLoft` 28/20、`Part::Loft` 非草图截面等 | 新增 `PartDesign::AdditivePipe/SubtractivePipe/AdditiveLoft/SubtractiveLoft` translator；补齐 `Part::Sweep` 子边 Spine（用 wire/edge 选择替代整 Base）、多截面与 `Part::Loft` 非草图平面截面的 L2 轮廓重建（`sketchOnPlane`/`profile`）；底层用 `cad.sweep`/`cad.sweepRaw`/`cad.loft`/`cad.loftAdvanced`，逐条经排练门 | 每个特征族有单测+真实样本；若 faijs 无对应多截面能力，登记上游 API 缺口但不阻塞其他分支 |
| P1-5 | `Surface::Filling` 86/20（Surface 类共 20 产品） | 无 translator，通用 `shape-asset` | 解析边界边/闭合边界顺序，映射 `cad.fillSurface`；非闭合/缺边/非解析边界保持冻结；用排练门比对冻结曲面 | 至少 3 个样本升级；不匹配的保持 L3′ 且原因明确 |
| P1-6 | `PartDesign::FeatureBase` 72/26、`SubShapeBinder` 52/22、`ShapeBinder` 27/11 | 无 translator，重复导入引用几何 | 实现引用语义：解析 `BaseFeature`/`Support` 目标，静态建立依赖与变换，能复用上游参数化几何时发射 clone/place/compound 或直接绑定；检测循环/缺失引用；不得为省调用而丢弃 placement | 至少一批 binder 产品降调用；引用目标缺失的保持 L3′ |
| P1-7 | `Part::Extrusion` 128/33（non-sketch 74/18、shell 20/8） | 非草图 Base 与 `Solid=false` 冻结 | Base 为平面 face/wire 时做平面性/轮廓静态检查并走 `sketchOnPlane`/`profile`+extrude（L2 标记 rebuilt）；shell 用 `thicken`/`offset` 或经排练门验证后保持冻结；不支持锥度/非平面直接冻结 | 真实样本覆盖 face 基座、shell、锥度拒绝三类 |
| P1-8 | `Part::Compound` 60/9、`Pocket` 31/19、`Hole` 26/14、`feature-translation-pending` 17/12 | compound-missing-members、pocket-face-profile-addsubshape、Hole 无 translator 等 | 先修 `codegen.ts` 依赖排序与 compound 成员解析（9 个产品可重点定位，疑似依赖图/成员缺失）；补 Pocket 选面 profile 展开与 Hole 标准参数翻译器；`feature-translation-pending` 清点具体类型后逐个落 translator | compound 9 件单独出根因清单；Pocket/Hole 每类至少真实样本通过 |
| P1-9 | sketch fallback 32/21（`sketch-open-chain-broken`） | 草图开链/闭环判定失败 | 不硬改约束投影；逐案判断是否为可静态闭合的轮廓（含端点容差/重复点/圆弧拼接），可解析则用既有 sketch 投影修复；不可解析保持 L3′ | 记录每案几何原因，不因追求数量放松约束全量投影铁律 |

### P2：结构性特征扩展与系统性 dressup/拓扑链

P1 完成后，若想全库零 import 超过约 224（仅结构性）并冲击 258–278 区间，必须解决 sweep/loft、pattern 与 dressup 链。此阶段与既有拓扑方案配套，不另起炉灶。

1. **Pattern / MultiTransform**
   - `PartDesign::MultiTransform` 以及 Mirrored/Polar/Linear 变换基座上的 dressup 当前被大量冻结（`transformed-base` 相关 23+ 个对象）。
   - 按 FreeCAD 语义将 MultiTransform 分解为子变换序列（Mirrored/LinearPattern/PolarPattern 组合），在转换期用排练门逐段验证；不支持或基座不稳定则保持 L3′。
2. **Dressup 系统性修复（最大块：180 产品，exclusive 45）**
   - 现状原因分布：`chained-dressup fallback` 275/87、`unstable-chain` 65/28、`chain replay fuse failed` 29/15、`non-edge-sub` 29/18、`non-partdesign-base` 49/30、`domain drift` 25/3。
   - 不再用整类早退；扩展 `src/edge-remap.ts` 与 `convert.ts` 的转换期重放：
     - 支持链式 dressup（Fillet/Chamfer 作为后续基座）的逐步重放与边 remap；
     - 支持 Pattern/Mirror/MultiTransform/Thickness/Loft 基座的边指纹重放；
     - 补齐面选边（FaceN/选面子元素）在冻结 BREP 上的静态展开；
     - 修复闭合边（单顶点）指纹退化问题（不能简单放宽 `UNIQUE_FINGERPRINT`，必须结合稳定面角色/几何指纹，且用排练门证明）；
     - 修复 `on-subtractive-base` 的 Pocket 参数/方向问题后再重开 Chamfer 门。
   - 与 `docs/plans/2026-12-26-edge-lineage-and-faijs-topology-refactor-plan.md` 的 `TopoKey`/`TopoJournal`、FreeCAD 离线 `StringHasher` 证据配套；在 faijs 未提供稳定拓扑身份前，任何依赖运行期 ordinal 的放宽都必须被排练门否决并回退 L3′。
   - 验收：每类原因至少一个真实样本；任何改动不得增加新的 `import_brepCalls`；优先以产品级归零计收益，不以对象级计数替代。
3. **序列化与物化风险**
   - 链式特征升级会改变后续对象的依赖拓扑，需同步检查 `codegen.ts` 依赖排序与 `rootSetEqual`；如果上游对象仍为 L3′，下游参数化可能仍需 import，需在产品级验证中识别“对象升级但产品未归零”的情况并如实统计。

### P3：Python proxy replay 与 raw `Part::Feature` 的 L2 重建

1. **Python proxy replay（沿既有方案推进）**
   - 已有 `docs/plans/2026-12-23-python-proxy-l2-replay-plan.md` 与 `src/proxy-replay/index.ts`；不得在本方案重复设计其协议，只列工程顺序：
     - 先做无上游缺口项：`Draft._Clone`（已列 P1-2）、可静态展开的 `Draft._Array`/`PathArray` 简单情形、`Draft._Wire` 等；
     - 阻塞于 `@faicad/faijs` 能力的：`CompoundFilter` 352/17 依赖 `childShapes` 混杂 compound 语义、`BOPTools` Slice/BooleanFragments/Connect 依赖 `split` 扩展/`booleanFragments`/`connect`、`Draft BSpline` 依赖曲线 API；按既有 issue 跟进上游，不作为其他轨道的 blocker；
     - `a2p_importedPart_class.Proxy_importPart` 174/4 属原始导入件，优先归入 raw L2/L3 判定，不强行 replay；
     - Fasteners/Arch/Curves/SheetMetal 等长尾按“有通用 faijs op 可复用才做”原则排后。
2. **raw `Part::Feature` 与 `Part::FeaturePython` 的 L2 解析重建扩展**
   - 当前 `brep-analytic.ts` 已覆盖解析 tier；待补方向：
     - 多实体/布尔组合件的分解识别：按实体/壳拆分 → 各子体匹配已支持 tier → 构造性重放 `union`/`subtract`/`compound`，用同核证书验收；
     - 薄壁/开放壳/双轮廓棱柱：由边界面/轮廓识别 prism/shell 变体；
     - `Part::Feature` 中实际由上游冻结特征产生的形状：上游翻译器修复后应优先转为特征链，而不是走 raw L2；
     - `Part::FeaturePython`/mesh/tessellation 无解析参数者：明确归类为 L3′ 内在保留，不浪费分类器预算。
   - 先做一次只读分类 spike：对 74 件含 `Part::Feature` 的产品、511 个对象（严格归档）按 solid/face/shell/wire/compound、bounding/tolerance、解析曲面比例分桶，产出可命中新 tier 的清单和预估数量；实施顺序按“单个新 tier 能覆盖的产品数”排序。每新增 tier 必须有 `certifyEmission` 同核证书 + 真实样本 parity 通过。
   - 收益上限：排除 raw/Python 后的可控类别上限约 335/493 零 import；raw + Python 是剩余约 158 件 import 产品的主要来源，任何大幅提升都必须在这里取得突破，而不是修改分母或把 L3′ 重新贴标签。

### P4（可选，最后做）：L3′ 资产同 sha 去重

- 仅针对原始 BREP 载体（鞋模等）：转换期按冻结资产 sha256 分组；相同 sha256 的对象只发射一次 `cad.import_brep`，其余用 `cad.place`/`cad.clone` 复用（若 placement/实例语义可静态证明），并保持产品或资产的根集合一致。
- 预期：鞋模 3494 次调用可降至约 1907 次（若全部同 sha 都可实例复用），但**不改变该产品 `import_brepCalls > 0` 的事实，不计入参数化率指标**；同时需验证下游对 clone/实例的兼容性及 zip 体积收益。

## 6. 阶段目标与验收节奏

| 阶段 | 范围 | 反事实参考上限 | 阶段验收门槛 |
|---|---|---|---:|
| 当前基线 | 493 件 | — | 493/493 MATCH；零 import 164（真实参数化 161）；调用 6948 |
| P0 + P1 首批 | Mirrored、Draft Clone/Array、Thickness/Offset、AdditivePipe/Loft/Sweep、Surface::Filling、Binder、Extrusion/Compound/Pocket | 非 dressup、非 raw 全部类别上限 60 件整件归零 | 每项至少 1 个真实样本降调用；累计争取 +10~20 零 import 产品（目标 174–184/493），全量仍 493 MATCH、无产品调用上升 |
| P1 完整 | 以上全部 + 结构性修复收口 | 全库粗估约 224/493 零 import（结构性上限） | 至少达到 200/493 零 import（真实参数化≥195）；剔除鞋模的调用数较基线明显下降；重样本无 300s 超时回归 |
| P2 | sweep/loft/pattern/dressup 链 + 拓扑配套 | 解决 dressup+thickness+pattern 约 235；含 sweep/loft 258；含全部可控类别 335 | 以真实样本逐类推进；目标 240+/493 零 import（真实参数化≥230）；每批次仍 493/493 MATCH |
| P3 | proxy replay + raw L2 新 tier | 335 以上需 raw/Python 突破 | 先交 raw 分类 spike 清单，再按 tier 上线；每 tier 必须带同核证书与真实样本回归 |

说明：反事实列是“类别全部解决”的理论上限，不是阶段承诺；阶段目标以实际样本回归和 census 为准。任何阶段若某类修复导致等价证书失败或转换超时回归，立即回退该分支，保持 L3′，不牺牲 MATCH 稳定性。

## 7. 风险与对策

| 风险 | 表现 | 对策 |
|---|---|---|
| 重开冻结门引入几何漂移 | 历史上 Draft Array 面积/共面漂移、Mirrored fuse 失败 | 所有新分支先过转换期排练门 + 同核等价证书；不通过保持 L3′；不放松容差 |
| 运行期兜底诱惑 | 想用 try/catch 或先发射再看 | 明令禁止；排练只发生在转换期，失败在发射前落 L3′；评审检查最终脚本无 fallback |
| 边血统不稳导致标签错误 | 仅凭 ordinal/role 匹配，运行期选错边 | 依赖 `edge-remap` 静态证明与拓扑方案 `TopoKey/TopoJournal`；未证明前不允许整类重开 |
| 转换耗时膨胀 | 排练调用 OCCT wasm 使重样本超时 | 只排练候选对象、复用 runtime、设置预算、监控 `library2/059`/073/074 等耗时；必要时把排练结果缓存到转换进程内 |
| 上游能力缺口阻塞 | `split(fuzzy/keepDegenerate/wrap)`、`booleanFragments`、`connect` 缺失 | 按既有 proxy 方案登记 issue；不把上游缺口变成 `blocked` 终态；先做无依赖的 P1 轨道 |
| 统计被单件带偏或口径漂移 | 鞋模占调用 50%；用 ledger/mapping 当参数化率 | 固定脚本级 census；双指标（产品零 import 为主、调用为辅且剔除鞋模）；阶段汇报必须给复现命令与数据路径 |
| 归档/过期 mapping 混淆 | 25 件现场转换无当前 mapping | 严格主报告只用当前 MATCH 归档 304 件；旧桶仅诊断并标注；升级样本后重建 MATCH 归档再统计 |

## 8. 建议首批执行顺序（P1 落地时）

1. 完成通用排练门（P0 基础件）与单测；拿一个 Mirrored 真实样本打通“候选调用 → 转换期 runtime → 证书 → 发射或回退”链路。
2. 按收益/独立性依次落：`PartDesign::Mirrored` → Draft Clone/Array → `PartDesign::Thickness`/`Part::Offset` → `AdditivePipe/AdditiveLoft` 与 `Part::Sweep/Loft` → `Surface::Filling` → `FeatureBase/ShapeBinder/SubShapeBinder` → `Part::Extrusion` 非草图/shell → Compound/Pocket/Hole。
3. 每完成一类立即跑目标样本+小批量回归、更新归档、重跑 census/audit，记录产品级归零清单与调用数变化；不要攒到最后统一验证。
4. P1 达到结构性收益后再启动 P2 拓扑/dressup 大改；P3 的 raw L2 分类 spike 可与 P2 并行做只读分析，不先改代码。

## 9. 附：数据文件与复现入口

- 最终脚本 census：`out/fcstd-parity-v2-full2/script-census.json` / `.md`，生成脚本 `scripts/faijs-script-census.mjs`（`npm run census:faijs`）。
- 本次案例审计：`out/fcstd-parity-v2-full2/import-brep-audit.json` / `.md`，生成脚本 `scripts/import-brep-audit.mjs`。
- 全量输入清单：`out/fcstd-parity-v2-full2/input-list.txt`。
- 归档与 mapping：`fixtures/<bucket>/MATCH/<stem>/product.fai.zip`（内含 `mapping.json`、`model/*.fai.js`、`assets/*.brp`）。
- 相关旧方案：
  - `docs/plans/2026-12-23-python-proxy-l2-replay-plan.md`
  - `docs/plans/2026-12-26-edge-lineage-and-faijs-topology-refactor-plan.md`
  - `docs/plans/2026-12-24-full-parametric-investigation-plan.md`
  - `docs/plans/2026-11-13-p2f1-part-feature-brep-analytic.md` 等 L2 重建系列
- 证据边界：本文对象级原因占比来自 304 件当前 MATCH 归档（3393 个 L3′ 对象）；25 件现场转换未纳入精确占比，仅以脚本 census 计入调用总数与零 import 产品数；鞋模结论来自 census 调用统计与历史归档 mapping 的交叉核对。