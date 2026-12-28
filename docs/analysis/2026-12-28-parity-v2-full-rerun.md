# fcstd-parity-v2 全量重生成（2026-12-28，用户批准一次）

- 代码版本：`c3c1591`（N7 全量 runner 已落；dist 由当前 HEAD `npm run build` 生成）
- 产物目录：`out/fcstd-parity-v2-full/`（独立目录，不覆盖历史 P0-3 账本 `out/p0-3/`）
- 采集命令：`node scripts/fcstd-parity-full.mjs --corpus fixtures --out out/fcstd-parity-v2-full --freecad "C:/Program Files/FreeCAD 1.1/bin/freecadcmd.exe" --jobs 8 --timeout 300`
- 环境：本机 Windows，16 逻辑核 / 32GB 内存，8 并发；真值 oracle 为 FreeCAD 1.1 `freecadcmd`（开发/CI 侧，仅作真值）
- 目的：获批刷新四桶基线、按归档契约回填归档元数据、重测 G，并对 `gate_false_pass` 候选做归因

## 总结对比

| 指标 | P0-3 基线（`7add82f`） | 本次全量（`c3c1591`） |
|---|---|---|
| 样本 | 493 | 493 |
| truth ok / fail | 491 / 2 | 490 / 3（`library/099`、`library2/089`、`qq/Gear Box` 均 300s 超时） |
| converted | 401（81.3%） | **470（95.3%）** |
| ran | 384 | **447** |
| 已判定（judged） | 383 | **446** |
| MATCH / NEAR / MISMATCH | 76 / 146 / 161 | **373 / 25 / 48** |
| G（MATCH / judged） | 19.8% | **83.6%** |
| G（MATCH / 493） | 15.4% | **75.7%** |
| NOT-CONVERTED | 92（91 TIMEOUT + 1 codegen） | **23（全部 TIMEOUT 300s）** |
| NOT-RUN | 17 | 23 |
| NO-TRUTH（truth 失败/未判定） | 1 | 3 |

## 分桶

| 桶 | 样本 | truth ok | converted | ran | MATCH | NEAR | MISMATCH | NOT-CONVERTED | NOT-RUN | NO-TRUTH |
|---|---|---|---|---|---|---|---|---|---|---|
| bench | 130 | 130 | 130 | 129 | 129 | 0 | 0 | 0 | 1 | 0 |
| library | 93 | 92 | 83 | 76 | 55 | 8 | 13 | 10 | 7 | 0 |
| library2 | 109 | 108 | 105 | 90 | 58 | 11 | 20 | 4 | 15 | 1 |
| qq | 161 | 160 | 152 | 152 | 131 | 6 | 15 | 9 | 0 | 1 |
| 合计 | 493 | 490 | 470 | 447 | 373 | 25 | 48 | 23 | 23 | 3 |

## 门账本与归档契约

- 470 件 converted 全部带 `gateSummary`；桶和不变量违规 **0**（`checkGateSummaryInvariants`），`unproven=0`。
- 门四桶聚合：targets **3971** = certified **380** + fallback **3076** + internal **515**。
- 对象账本聚合：L3′ 10062 / certified 380 / native 3985 / rebuilt 305。
- 归档契约（`archive.contractVersion/source.sha256/converterVersion/faijsVersion/occtWasmVersion/judgeVersion`）：converted 470/470 校验通过，违规 0。
  - 首次运行暴露 `scripts/fcstd-parity-full.mjs` 聚合缺陷：对未转换（TIMEOUT）行也调用 `validateArchiveContract`，误报 23 条 `archive: missing`；同时把 converted-not-ran 行误计入 `converted/ran but no parity row`。已修脚本（仅对 converted 行校验归档契约；仅 `converted && ran` 且无 parity 行才报遗漏），并新增 `--summarize-only` 重新聚合已跑产物，无需重跑转换。修复后 `archiveViolations=[]`。
- 新账本静态 census：`out/fcstd-parity-v2-full/p3-census.json`（`scripts/p3-ledger-census.ts`）：493 行分桶与上表一致；parity join 的 `certified>0` 产品按 verdict：MATCH 34 / NEAR 13 / MISMATCH 16。

## `gate_false_pass` 候选（产品级口径：certified>0 且非 MATCH）

数量 **29**（基线 262）：16 MISMATCH + 13 NEAR。

- 13 NEAR 全部落在复合根 `optimalBoundingBox` 漂移类（见下节），根级 `solids_equal=true`、体积/面积差 ~0~1e-14；
- 16 MISMATCH：12 件为 Group/2D-view 复合根几何计数差（`library/038,018,033,055`、`library2/001,003,008,009,005,030,035,042`），4 件为根集合不等（多余 Pad/Sketch 等根：`library/061`、`library2/046,058,097`）；
- N4 起文档根及其复合可见成员在认证前静态冻结为源 `.brp` L3′，`certified` 对象是内部特征（不是被 judge 配对的根）；上列 29 件的失配根均为根级复合根/根集合问题，没有任何候选显示“持证参数化根通过证书门后被 judge 判非 MATCH”。但按发布阻断代理口径（产品级）该数字仍为 29 > 0，正式 `gate_false_pass=0` 尚未闭合，待复合根几何/根集合残余收敛后再归零。

## 残余归因（非 MATCH 73 件）

- MISMATCH 48 = 根集合不等 16 + 复合 Group/2D-view 根几何差 16 + 其他 16（含 Sketcher::SketchObject 3、Part::Part2DObjectPython/Mirroring/Compound/SubtractivePipe/Body 等）。
  - 根集合不等 16：`library/011,061,068,073,070,096`、`library2/024,046,052,058,084,090,097,076`、`qq/侧面花纹尝试`（缺 `Projection_Object_cs`）、`qq/轴线`（缺 `BuildingPart`），全部为候选侧多出/少于真值根清单。
- NEAR 25 = 复合 Group 根 21（`library/046,048,041,049,034,078,015,079`、`library2/036,057,051,056,078,080,071,085,109,079`、`qq/silce aprt,壹式吊坠,香氛喷雾`，含 `library2/085`）+ App::Link 4 根（`library2/095`）+ PartDesign::Body 2（`qq/vishon-women`、`qq/vishon`）+ Part::FeaturePython Point 3 根（`qq/建模010 带二维图`）。
  - 复合 Group 类：`measurementAnomaly=vertexBBox` 记录顶点差 ~1e-15~1e-16，`delta.volume/area` ~0~1e-14，唯一越界项是 `optimalBoundingBox` 尺寸（1e-5~1e-3 区间），与 N4 已知的跨内核 bbox 漂移一致；
  - 例外：`qq/vishon`、`qq/vishon-women` 的 Body 根有非零体积/面积差（≤7.3e-4 / 4e-5 量级），属真实 GProp 漂移，不是纯 bbox 读数差。

## N4 复合根残余决策（`library2/085` 及其同类）

- 选择：**不改 v2 judge 判据**（v2 明确无 witness 升级，`measurementAnomaly` 仅诊断），把复合根/BRep 重序列化的 `optimalBoundingBox` 跨内核保真登记为**上游内核能力待办**（计划 §4.6 上游清单第 5 条），`library2/085` 及同类 21 件保持 NEAR 作为已登记残余。
- 理由：25 件 NEAR 并非全部“仅 bbox 漂移”（`qq/vishon*` 存在真实体积/面积漂移），且另有 16 件复合根几何 MISMATCH；直接给复合根加 witness 升级会掩盖真实几何差。后续若推动内核保真仍不达标，再另立判据变更审计（附证据），不在 N4 内顺手放宽。

## 已知采集口径与备注

- `truth` 的 3 件失败均为 300s 超时；`library/099` 在 P0-3 基线 truth 为 ok，本次 8 并发下超时，属 oracle 采集波动，不改变转换侧统计（该件转换也 TIMEOUT）。
- 23 件转换 TIMEOUT 沿用 300s 硬超时（同步 wasm 阻塞不可中断，遵守静态判定红线，不做运行期 try/catch）。
- 23 件 NOT-RUN 归因：extrude `Solids are not Processed` 16、revolve 同类 1、`curveType: No geometry` 1、`exported no root BREP` 2（`library2/107/108`）、union 非正体积 1（`bench/freecad-ea9e0049d3_reference`）、union 零体积 2（`library2/015/016`）。
- `legacy STEP export` 以 `FAIJS_PARITY_SKIP_STEP=1` 跳过，判据为逐根 BREP 的 v2 judge。