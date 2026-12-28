# 任意 FCStd → faijs 几何保真转换：现状诊断与实施方案

- 日期：2026-12-27
- 范围：`fixtures/{bench,qq,library,library2}`、转换器 `src/`、真值与判定链路 `scripts/`、CI 与归档口径
- 文档性质：**实施方案**（含现状诊断）。本文细化“任意一个完整 FCStd 转换为 faijs 后几何必定 MATCH”的工程路线；不改变 2026-12-24 政策（全量转换、参数化优先、L3′ 为合法终点、转换期静态判定、无 `blocked` 终态）
- 方法论基线：**FreeCAD 源码（开发期 `../freecad` 兄弟仓）是语义规范来源；实际数据/FreeCAD oracle 是 conformance 验证与回归，不作为规则逆向的主来源**（见 §3.3）
- 政策与前提引用：`AGENTS.md`、`docs/plans/2026-12-18-full-fcstd-conversion-plan.md` §11、`docs/plans/2026-12-24-full-parametric-investigation-plan.md` 文首政策基准
- **原始约束（最高优先级）**：最终交付的 FCStd ↔ faijs 双向转换程序必须能**脱离 FreeCAD 独立运行**；开发/CI 阶段可以调用 FreeCAD 及其源码作为 oracle、探针和 golden 生成器，但发布物（`dist/`、CLI、运行期依赖）不得调用、安装或读取 FreeCAD。本文所有涉及 FreeCAD 的验收/真值步骤均属于开发/CI 辅助，不属于发布运行期。

### 当前状态与后续任务计划（2026-12-28 对齐）

> 本节是进度与口径的现行状态；下方“实施记录（滚动）”是按时间追加的历史日志，若与本表冲突以本表为准。

**口径锚点**

- 语料清单固定为 **493 件**（`fixtures/bench` 130 + `fixtures/qq` 161 + `fixtures/library` 93 + `fixtures/library2` 109）；文中旧版 516 件、library 116 件为 2026-12-27 之前的旧口径。
- **P0-3 全量 v2 基线已产出**（HEAD `7add82f`，2026-12-28 凌晨；报告 `docs/analysis/2026-12-27-parity-v2-baseline.md`；数据 `out/p0-3/`）。**禁止批量重跑 P0-3（四桶全量）**，但允许单件/小批样本修正复跑并**随时更新账本**（报告与 `out/p0-3/` 账本随修复同步更新，注明采集版本）。基线数字：493 件，truth ok 491，converted 401（81.3%），ran 384，judged 383 = **MATCH 76 / NEAR 146 / MISMATCH 161**；NOT-CONVERTED 92（TIMEOUT 300s ×91、codegen failed ×1）、NOT-RUN 17、NO-TRUTH 1、SOURCE-GAP 0；**G 当前 19.8%（76/383 已判定）或 15.4%（76/493），远未达标**。
- 基线已知账本差异：~~`out/p0-3/truth/summary.json` 记 ok=489 与 `truth.jsonl` 的 491 不一致~~ → **N1 已修（2026-12-28，补账不重跑）**：`p1-truth-pipeline.ts` 增 `--recount-only`，summary 从 `truth.jsonl` 重算（ok=491 / fail=2 / stepOk=489 / stepMissing=2 / rows=493），并修正 `ok && step.ok` 混算与 resume 跳过不计数的统计 bug；`library/101.FCStd`、`library2/048.FCStd` 的 `gateSummary` 桶和（27/14）≠ targets（16/8），违反 `checkGateLedgerInvariants` 声明的不变量，已在 N5 修复（单件复跑桶和自洽）。
- **2026-12-28 全量重生成已执行（用户批准一次）**：独立输出 `out/fcstd-parity-v2-full/`（不覆盖 P0-3 历史账本），报告 `docs/analysis/2026-12-28-parity-v2-full-rerun.md`。现行口径：493 件，truth ok 490 / fail 3（300s 超时），converted **470**（95.3%），ran **447**，judged **446** = **MATCH 373 / NEAR 25 / MISMATCH 48**；NOT-CONVERTED **23**（全部 TIMEOUT 300s）、NOT-RUN **23**、NO-TRUTH 3；**G = 83.6%（373/446）或 75.7%（373/493）**；gateSummary 470/470 合法（targets 3971 = certified 380 + fallback 3076 + internal 515，unproven 0），归档契约 470/470 通过（四桶归档契约已回填到 rows.archive）；`gate_false_pass` 产品级候选 **29**（16 MISMATCH + 13 NEAR），全部落在根级复合根/根集合残余，无持证参数化根被误放证据，但产品级阻断指标仍非 0。残余 73 非 MATCH：MISMATCH 48 = 根集合不等 16 + 复合 Group/2D-view 几何差 16 + 其他 16；NEAR 25 中 21 为复合 Group 根 bbox 漂移（含 `library2/085`），另 4 件中 `qq/vishon*` 存在真实体积/面积漂移。N4 复合根残余决策：不改 v2 judge 判据，登记为上游内核 BREP/`optimalBoundingBox` 保真待办，保持 NEAR 残余。

**阶段状态（以实际代码/数据为准）**

| 阶段 | 状态 | 已有证据 | 未满足的阶段门 |
|---|---|---|---|
| P0 | 工具链完成，**数据面已刷新到当前 HEAD** | truth/judge v2、逐根 BREP；2026-12-28 全量重生成 `out/fcstd-parity-v2-full/`：493 件 truth ok 490/3、converted 470、ran 447、judged 446 | 23 件 TIMEOUT 沿用脚本硬超时、23 件 NOT-RUN 已归因；truth summary 与 truth.jsonl 一致；残余 73 非 MATCH 已分类（根集合 16 / 复合根几何 16 / 其他 16 / NEAR 25） |
| P1 | **部分**：P1-0/P1-3 已落；P1-1/P1-2/P1-4 未做 | `docs/spec/freecad-semantics/`（README、property-matrix、source-baseline）、`src/freecad-semantics.ts` | 无统一 `DocSemanticsResolver`；Group/Compound/Link 容器根语义仍在零散规则里；语料+合成 root manifest 未 100% 对齐 |
| P2 | **部分**：P2-3 已落；P2-1/P2-2/P2-4 未做 | 纯 L3′ 直通（`candidate-root-brep.ts`/`rebased-convert-one.ts`）：103、059 根字节直通；P0-3 的 161 件 MISMATCH 中 **136 件根集合不等**（缺 Group 复合根 + 大量 extra 对象根），另有 24 solid + 1 surface 实差 | 复合根/根清单对齐、`source-gap:*` 原因码体系、v2 可恢复文件 MATCH |
| P3 | 代码模块/接入/清退完成，**阶段门未过** | `f86dc87`/`d7742a6`/`6095862`；`freeze-overrides` 已删；3a/3b 证明 OFF 与 ON 产出逐字节一致（7+1 件）；2026-12-28 全量重生成：470 converted 全部 `gateSummary` 合法（targets 3971 = cert 380 + fallback 3076 + internal 515，unproven 0），归档契约 470/470 通过 | ①全语料静态 census 已跑（`out/fcstd-parity-v2-full/p3-census.json`）；②`gate_false_pass=0` 未达：产品级候选 29（16 MISMATCH + 13 NEAR，全为根级复合根/根集合残余；无持证参数化根被误放证据，但阻断指标仍 >0）；③门成本仅有单件基线（0.9~9.5s），无历史同口径 ≤2× 对照；④桶和不变量违规 0；残余 73 非 MATCH 转 N4/N8 |
| P4 | 未开始 | — | — |
| P5 | **部分**：归档契约、purity census gate 账本、无 FreeCAD 发布边界门、`fcstd-parity-v2` PR 门禁、夜间/手动全量 runner 与四桶归档契约回填已落（2026-12-28 全量重生成一次，470/470 converted 归档契约通过；`--summarize-only` 支持重聚合） | `src/archive-contract.ts`；`purity-census.mjs`；`check-release-boundary.mjs` + `smoke-no-freecad.mjs` + CI `release-boundary` job；`scripts/fcstd-parity-gate.mjs` + 9 件回归清单 + CI job；`scripts/fcstd-parity-full.mjs` + `parity-v2-nightly.yml`（修复未转换行误报 archive violation / 非 ran 行 parity 遗漏误报；新增 `--summarize-only`）；`out/fcstd-parity-v2-full/` 新基线（MATCH 373 / NEAR 25 / MISMATCH 48） | 持续收紧非 MATCH 残余（73 件）直至夜间全量门禁转绿 |

**下一步任务计划（按执行顺序；不做批量全量重跑）**

> 约束：**禁止批量重跑 P0-3 四桶全量基线**；单个/小批样本修正复跑允许，账本（报告数字与 `out/p0-3/`）随每次修复随时更新并注明采集版本；涉及判据变更时另行立项并附审计报告。每次修复使 fcstd 新达到 MATCH，立即把样本追加进 `scripts/roundtrip-pass.txt`（AGENTS.md 铁律）。

| 序号 | 任务 | 范围与产出 | 验收 | 依赖 |
|---|---|---|---|---|
| N1 | **文档与基线账本收口**（已完成，2026-12-28） | 更新本方案状态表与旧口径数字（516→493、附录 A 旧 40 件索引）；修正报告文件名引用并补充基线采集说明、truth summary 不一致、2 件账本不变量违规说明；修 truth summary 统计 bug（补账，不批量重跑） | 文档与数据一致；不再出现旧 516/40 件口径误用 | — |
| N2 | **P1-2 resolver 先行：Group/Compound/Link/容器根语义**（已完成，2026-12-28；根几何发射在 N3） | 源码基线重钉 oracle commit `4fd3bf320` 并新增 10 条根/复合体锚点；落 `src/doc-semantics.ts` `resolveDocSemantics`（`o.Shape` 回退 Part.getShape、普通 group=可见成员 compound、App::Part 不消费、Body Tip、Part::Compound Links、App::Link 目标派生、0 字节 brp=null、Proxy 经验规则）；补 11 条合成 golden；`scripts/doc-semantics-conformance.ts` 全量静态对照 truth roots | 全量 491 件静态 conformance：476 相等 / 0 不等；15 件 truth 运行期后处理跳过（4 sketch2d fallback + 11 遗留 PartDesign 累计链 drop） | 无（纯静态） |
| N3 | **P2-1 组合根/根清单对齐（G 最大杠杆）**（根清单对齐已完成 2026-12-28；根集合不等 16→0，几何残余转 N4/N5） | 候选根清单改用 N2 resolver：`src/candidate-doc-roots.ts`（含 sketch2d 草图根 fallback、用冻结保存态 Shape 的 occt-wasm 体积/bbox 静态复现 truth `drop_cumulative_part_design`）+ `rebased-convert-one.ts` 从源 FCStd 计算 `docRoots` 传入 `candidate-root-brep.ts`（按根名单导出、复合根变量注入 `.keep()`、零拓扑保存态空根用源成员占位 `emptyShape`、manifest 记 `rootPolicy`/`missingRoots`）；修 frozen L3′ 导入被 M8.3 `__place` 二次施放（`src/codegen.ts`，085 Fusion001/Cylinder001/Fusion002 bbox 旋转平移复位） | 22 件定向复跑（含 085/074、rootSetEqual=false 多类样本 + 4 件 sketch2d fallback）全部 `rootSetEqual=true`，6 件新 MATCH / 9 NEAR / 7 MISMATCH；**根集合不等 16 件定向修复（`docs/analysis/2026-12-28-n3-rootset-fix.md`）：rootSetEqual 16/16 true、15 新 MATCH、1 转复合根几何 MISMATCH（`qq/侧面花纹尝试`）；全语料静态根名单核对 483/483 与 truth 一致**；全量 136 定向回归未跑、059 重型件未复跑（留后续抽样）；085 残余 `Grupo001` 4 vs 5 solids 为 gate 首执行/后续复算草图求解器状态差致退化 sliver（gate_false_pass 族，转 N5） | N2 |
| N4 | **NEAR 146 专题：bbox 漂移与跨内核敏感判定**（根级/复合成员 L3′ 策略已落地；2026-12-28 全量重生成后 NEAR 25，其中 21 为复合 Group 根 bbox 漂移（含 085）；决策：不改 v2 judge，登记上游内核保真待办，保持 NEAR 残余） | 新增 `scripts/n4-near-sample.ts` 纯静态分析现有 P0-3 账本并抽 10 件；根因确认：146 件 NEAR 的 164 个 NEAR 根全部 `bbox_source=optimalBoundingBox`（138 根带 `vertexBBox` 诊断，vertex 漂移 ~1e-15），volume/area/COM 差在 1e-14 量级，漂移全部落在 occt-wasm 参数化重建/`toBREP` 重序列化后的 optimalBoundingBox（相对真值 FreeCAD 保存态 1.1e-5–8.7e-4）。落地（`src/convert.ts`）：文档层 root（`resolveDocSemantics.roots`）及其复合根可见成员（`composites.visibleMemberNames`）的参数化发射在转换期静态降为源 `.brp` L3′ 直通（reason `equivalence-gate:root-l3-prime` / `composite-member-l3-prime`），内部特征仍走证书门保持参数化；新增 `src/n4-root-policy.test.ts` 回归 | 定向验证：`library/001`、`library/074`、`library2/101`、`library2/029`、`bench/freecad-2002df3ce7_reference`、`qq/65-35`、`bench/freecad-7f1816e911_reference`、`library/039`、`library2/093` 由 NEAR/MISMATCH 转 **MATCH**（worst 0~5e-15）；既有 MATCH 不退化：`library/008`、`library/060`、`library2/060`（NEAR→MATCH）、`library2/103`；复合根 `library2/085` 由 MISMATCH(solids 5 vs 4) 收敛为 NEAR(worst 4.86e-5，3 个 Group 根均 bbox 跨内核漂移）；`library2/074` 定向 180s TIMEOUT 未判定；未批量重跑全量 | 与 N3 可并行 |
| N5 | **P3 验收补齐与账本修复**（部分完成 2026-12-28：census/桶修复/成本实测/新基线 census 已落；`gate_false_pass` 产品级候选 262→0（2026-12-28 复合根修复后全量重判）） | ①新增 `scripts/p3-ledger-census.ts` 纯静态读 `out/p0-3/`（不重跑、不调 FreeCAD）：493 行状态分桶 + 401 已转换 `gateSummary` 逐件不变量检查 + 383 件 verdict/证书 join 量化 `gate_false_pass` 候选（262 件非 MATCH：146 NEAR + 116 MISMATCH）；`src/gate-coverage.ts` 抽出 `checkGateSummaryInvariants` 复用口径；②`src/convert.ts` 修桶和不变量根因（`gateInternalNames`/`gateFrozenNames` 跨 pass 重叠：internal 后冻结未从 internal 移除，certified 后也未移除），复跑 library/101 与 library2/048 桶和自洽（16=16+0+0 / 8=8+0+0，unproven=0）；③门成本实测：单件 library/085 0.90s、library2/085 4.73s、qq/鞋模 9.47s（含 gate） | 桶和不变量违规归零（2/2 修复）；全量 401 行级 census 可复现；`gate_false_pass=0` 未达（新基线产品级候选 29：16 MISMATCH + 13 NEAR，全为根级复合根/根集合残余，无持证根误放证据）；归档无 mapping.json 全文导致对象级 census 留 N7 归档契约 | N4 |
| N6 | **超时/未运行专题归因**（全量静态归因完成 2026-12-28；小样本复现完成；策略沿用脚本硬超时） | 92 NOT-CONVERTED 归因：91 TIMEOUT + 1 `codegen failed: gateFrozen is not defined`（`qq/鞋模.FCStd`，现行代码复跑已 converted+ran，targets=0）；17 NOT-RUN 归因：13 extrude `Solids are not Processed` + 1 revolve 同类 + 1 `curveType: No geometry`（library2/048）+ 2 `exported no root BREP`（library2/107/108，与 truth stepMissing 同源）；3 件最小体积 timeout 单并发 60s 复现仍超时（qq/xx、qq/山峰吊坠、qq/子弹挂件）→ 非并发争用；超时策略：`p1-parity-run.ts --timeout` 子进程 SIGKILL 硬超时 + 行内显式 TIMEOUT，不做节点级运行期 try/catch | 92+17 每件有归因桶；未落地单对象超时→L3′（同步 wasm 阻塞不可中断，保持静态判据+脚本硬超时）；定向复现 3 件均 TIMEOUT | 可与 N5 并行 |
| N7 | **P5 并行护栏**（部分完成 2026-12-28：归档契约 / purity census 接入 / 无 FreeCAD 发布边界门 / `fcstd-parity-v2` PR 门禁 / 夜间全量 runner 已落；2026-12-28 已批准全量重生成一次，四桶归档契约回填完成） | ①`src/archive-contract.ts`：`mapping.json` 写入 `archive.contractVersion/source.sha256/converterVersion/faijsVersion/occtWasmVersion/judgeVersion`，`validateArchiveContract` 校验并在 purity census 逐件检查；②`scripts/purity-census.mjs` 接入 `checkGateLedgerInvariants` 与 archive 契约检查、汇总/`--strict-gate-ledger`；③无 FreeCAD 发布边界：FreeCAD 校验实现从 `src/to-fcstd/verify.ts` 移到开发侧 `scripts/freecad-verify.ts`，删除 CLI `--verify-freecad`，新增 `scripts/check-release-boundary.mjs`（package files + dist 静态扫描）与 `scripts/smoke-no-freecad.mjs`（PATH 去 FreeCAD + FREECADCMD 不存在：convert→archive 校验→to-fcstd→回读），CI 新增无 FreeCAD `release-boundary` job；④`scripts/fcstd-parity-gate.mjs` + `scripts/fcstd-parity-v2-gate.txt`（9 件关键回归）：truth oracle → convert+candidate BREP → v2 judge，断言全 MATCH + gateSummary 桶自洽 + archive 契约齐全；`rebased-convert-one.ts` 行内写入 `archive`；CI 新增 `fcstd-parity-v2` job（conda FreeCAD 1.1.3 仅作真值 oracle）；⑤`scripts/fcstd-parity-full.mjs` + `.github/workflows/parity-v2-nightly.yml`：夜间/手动全量 493 件（独立 `out/fcstd-parity-v2-full/`，不覆盖 P0-3），产出 `parity-v2.jsonl`/`summary.json`/`report.md`，非 MATCH 非 SOURCE-GAP、gate_false_pass、账本/契约违规均阻断 | 发布边界静态/冒烟门通过；本地实测边界扫描 55 个 dist JS 文件 PASS、无 FreeCAD 双向冒烟 PASS；本地 full-list gate 9/9 MATCH（gateSummary/archive 各 9 件校验通过）；full runner 默认清单生成 493 件、2 件冒烟 PASS；2026-12-28 本地全量 493 件已执行（`out/fcstd-parity-v2-full/`：converted 470/470 `gateSummary` 合法、archive 契约 470/470 通过，MATCH 373 / NEAR 25 / MISMATCH 48；修 runner 未转换行误报 archive violation 并增 `--summarize-only`） | 可与 N2 并行启动 |
| N8 | **P4 参数化提升（G 达标后）**（依赖未满足，暂缓：当前 G=83.6%/75.7%，残余 73 非 MATCH 未清零） | 按 §4.6 梯队（T1 Fillet/Chamfer…）逐族推进；上游能力清单排期 | 每族 gate pass + 定向 v2 零退化 + Q 指标记录 | N3/N4 完成 且 G 达标（当前未达） |

**P0-3 执行约束**：禁止批量重跑 P0-3（四桶全量）；N3/N4/N5/N6 验证修复效果时对单个/小批点名样本复跑（沿用 3a/3b 的方式），并**随时更新账本**（`out/p0-3/` 行数据与基线报告数字同步更新、注明采集版本/时间）；若确需刷新四桶全量基线，由用户单独批准并另立任务，不纳入本轮计划。（2026-12-28 已获批执行一次全量重生成，现行基线与账本见 `out/fcstd-parity-v2-full/` 与 `docs/analysis/2026-12-28-parity-v2-full-rerun.md`；后续全量重跑仍需单独批准。）

### 实施记录（滚动）

- **P0 工具链已完成（阶段门未过，现行状态见文首「当前状态与后续任务计划」；2026-12-27）**：`scripts/fcstd-truth-worker.py` / `p1-truth-pipeline.ts` 输出 TruthContract v2（`contractVersion=2`、固定 `freecadVersion`、`rootPolicy=open-no-recompute`、`sourceSha256`、逐根 `sourceShapeMember/shapeSha256/placement/composite/brp`）；`scripts/candidate-root-brep.ts` 在发布同一 faijs/occt-wasm 运行时导出候选逐根 BREP；`scripts/parity-judge-fc.py` 增加 v2 同核逐根判据（无 witness 升级、`measurementAnomaly` 仅诊断、根集合/类型/字节恒等）；`scripts/p1-parity-judge.ts` 默认 `--contract v2`，`--contract v1` 仅历史复现。样本 `bench/freecad-0280cda4fc_reference_target.FCStd` 端到端 `MATCH`（逐根 `Body`）。
- **P1-0/P1-3 基线已落（2026-12-27）**：`scripts/extract-freecad-semantics.mjs` 从固定 FreeCAD commit `b4b2966d4e253cecccc043e09d382908648ae472` 正向抽取 14 条语义锚点与 `App/PartDesign/Part/Sketcher` 属性/枚举矩阵到 `docs/spec/freecad-semantics/`；`src/freecad-semantics.ts` 登记 sourceRef；`src/freecad-semantics.test.ts` 在无 FreeCAD 环境校验基线与 MapMode 枚举顺序。P1-2 resolver 逐条重写与 P1-4 迁移仍待推进。
- **P3-1 通用证书门模块已落（2026-12-27，部分完成）**：新增 `src/equivalence-gate.ts`（发布转换器运行时，faijs/occt-wasm 同内核现场比较，不调用 FreeCAD）：导入源对象保存态 `.brp` 文本 + 执行候选源码，输出 `EquivalenceCertificate`（含 `sourceBrepSha256`、真值/候选测量、delta、拓扑计数、跨内核敏感面检测、exact 快路径与 `ok/reason`）；失败返回静态 FAIL 证书供转换期降级 L3′，不抛运行期异常。默认 `GATE_TOLERANCE=1e-8`，B-spline/NURBS 等敏感面默认拒绝参数化。`src/equivalence-gate.test.ts` 覆盖同盒 PASS、尺寸差 FAIL、候选执行失败、源 BREP 不可读、解析圆柱 PASS；`src/container.ts` 扩展 `mapping.objects[].equivalence` 与 L3′ provenance 的 `sourceShapeMember/gateOutcome/gateMetrics` 可选字段（旧 mapping 兼容）。**待推进**：P3-4 指标/静态断言（P3-2 接入与 P3-3 清退已由后续记录完成）。
- **P3-2（部分，L2 重建链）已落（2026-12-27）**：`src/rebuild/emit-rehearsal.ts` 的 `rehearseStackedChamferPrism` / `rehearseTurnedNut` / `rehearseStepUnion` 增加可选 `sourceBrepText`，在原有 vol/COM 预演后追加 `certifyEmission` 同核 1e-8 证书门并返回 `certificate`；`src/convert.ts` 对非 compound 的 `partFeatureRebuilds` 传入源 `.brp` 文本，门失败沿用 `emit-chain-unsupported` 静态回退 L3′，通过/失败证书分别写入 `mapping.objects[].equivalence` 或 L3′ provenance 的 `gateOutcome/gateMetrics`。校准证据：`solid-turned-hex-nut-45.brp` 链在草图求解收敛误差下体积相对差 `2.65e-7`、面积差 `1.60e-7`，严格 1e-8 门判 FAIL 并回退 L3′（未放宽门限）。`turned-nut`/`step-union`/`stacked-chamfer` 19 项测试通过；bench 样本转换冒烟 `ok:true`。**待推进**：L1 通用 codegen 发射点与根级 gate 接入、compound 多成员证书、P3-3/P3-4。
- **P3-2 根级 gate + 自动 L3′ 回退已落（2026-12-27）**：`src/equivalence-gate.ts` 扩展 `executeGeneratedProduct`（内存虚拟项目 loader + 内存资产 resolver，发布同款 faijs/occt-wasm 运行时执行完整生成产物）与 `certifyGeneratedProduct`（逐根与源 `.brp` 同核 1e-8 比较）；`src/convert.ts` 在首次 `generateModel` 后对每个「有保存态 Shape .brp 的 solid 根」执行根级 gate，通过的写 `mapping.objects[].equivalence`，失败的按静态 override 机制把根变量替换为 `cad.import_brep`（`override.reason=equivalence-gate:*`）重生成，最多 4 轮，并把失败证书摘要写入 L3′ provenance `gateOutcome/gateMetrics`；已有 `freeze-overrides` 的样本保持既有 L3′ 路径不重复 gate。冒烟：bench 0280/06d3 通过根级 gate 且 mapping 带 `equivalence`（0280 0→1 roots cert，l3Prime=0）；library 060 保持既有 `Body002_out` L3′；targeted 测试 23 项通过。
- **P3-3 迁移验证与对象级 gate 已落（2026-12-27，`62d1085` / `53ee8fa`，文档补记）**：`src/convert.ts` 增加 `FAIJS_DISABLE_FREEZE_OVERRIDES=1` 迁移开关（仅用于在真实记录样本上停用旧 `freeze-overrides` 验证 gate）。真实样本 `fixtures/library2/103.FCStd` 停用旧覆盖后转换 `ok:true`、`l3Prime=1`，mapping 出现 `gateOutcome=gate-fail`、`dVol=0.06139131089628412`（与历史记录 6.5e-2 一致），证明“gate FAIL → 自动冻结 L3′ → 重生成成功”闭环。`fixtures/library2/085.FCStd` 是 Group/多对象文档，`resolveDocumentRoots` 只返回无 Shape `.brp` 的 Group 容器导致根级 gate 漏检；已将 gate 扫描扩展为所有带保存态 solid `.brp` 且有生成变量的对象（对象级 gate，优先 `rootVariableMap`，否则 `gen.objects[].variable`）。停用旧覆盖后 085 转换 `ok:true`、`l3Prime 9→13`，真实出现 `Pad001/Fusion001/Cylinder001/Fusion002` 的 `gateOutcome=gate-fail` 自动回退（dVol 分别约 4.56e-12 / 1.42e-13 / 6.03e-16 / 1.31e-16）。注意：`fixtures/library/085.FCStd` 只是小样本 `Sketch+Extrude`，真实 Rustic hinge 在 `fixtures/library2/085.FCStd`。**待推进**：核对 085/103 自动回退后的最终 parity，清退旧 `freeze-overrides` 条目，093 单独限时验证。
- **P3-1 门判据与 fail-closed 加固（2026-12-27，本轮）**：`src/equivalence-gate.ts` 的 solid 通道改为要求**真实质心**（`getCenterOfMass`，`delta.com`）一致，修正原先把 bbox 中点当质心的偏差；拓扑计数（`topologyEqual`、faces/edges/vertices 明细）保留为证书与 `gateMetrics` 诊断字段而不作为 solid 通过条件——实测 0280 `Body` 的 FreeCAD 保存态 BRep（61 面/184 边）与 occt-wasm 参数化结果（107 面/270 边）体积/面积/COM 相对差 1e-16，强制拓扑计数相等会把几何等价的参数化链全部误冻（与 v2 judge solid 通道口径也不一致）。`src/convert.ts` 的根级 gate 改为 fail-closed：gate 抛错/runtimeError 时冻结全部待检对象为 L3′（`equivalence-gate:runtime-error:*`），缺失输出的内部特征（`no-output:*`）不计为 gate 目标（由其消费根证书覆盖），每轮冻结后重新生成的旧证书一律失效重证，轮次上限 16 超限时整体冻结（`pass-limit`）；已静态 L3′（`cad.import_brep`）的对象不再作为 gate 目标。`mapping.json` 新增顶层 `gateSummary { targets, certified, fallback, internal, unproven }`，`unproven` 必为 0。冒烟：0280 targets 11=1 cert+10 internal；085（停用旧覆盖）targets 12=8 cert+4 fallback、unproven 0；103 仍以 dVol 6.14e-2 判 FAIL 回退 L3′。**待推进**：P3-3 的 v2 复核与清退 `freeze-overrides`、P0-3 全量 v2 基线。
- **P3-3 v2 复核与 P2-3 纯 L3′ 直通（2026-12-27，本轮）**：
  - 修 `scripts/p1-truth-pipeline.ts`：`--contract v2` 未归一化为 `'2'`，导致 `FAIJS_TRUTH_ROOT_DIR` 从未传给 worker，v2 真值逐根 `brp/shapeSha256` 全空 → v2 判定一律 `source-shape-member-missing`（SOURCE-GAP）。现有 `out/truth-v2/`（300 行）其实是旧 schema（无 `contractVersion`、root 只有 `name/type/inv`），不能当 v2 基线。修后真值逐根 `.brp` 与 `shapeSha256` 正常落盘。
  - `scripts/candidate-root-brep.ts` + `scripts/rebased-convert-one.ts`：纯 L3′ 直通（plan P2-3）——mapping 里 `parametricLevel = L3-prime` 且生成语句是裸 `let v = cad.import_brep({ asset })`（无变换）的根，候选 artifact 直接复制源成员字节并标 `byteExact/sourceShapeMember`，不再经 occt-wasm `toBREP` 重序列化（重序列化会让 `optimalBoundingBox` 漂移 ~2.5e-4，把字节同源的 103 判成 NEAR）。v2 judge 读原始成员字节按几何比对：103 得到 `worst 2.8e-16` MATCH。
  - 复核结论（`FAIJS_DISABLE_FREEZE_OVERRIDES=1` + 新 v2 真值）：**103 = MATCH（2.8e-16）**，gate 自动以 dVol 6.14e-2 判 FAIL 冻结 `Body` 为 L3′，旧覆盖条目已从 `freeze-overrides.ts` 移除（回归测试同步）；**085 = MISMATCH**：候选 27 个对象根 vs 真值 3 个 `Group` 组合根（`extra-candidate-root` ×24 / `missing-candidate-root` ×3），这是 plan P2 的组合根语义/根清单对齐缺口，与旧覆盖无关（开不开覆盖 v2 都 MISMATCH）；060/093/074/059 未做 v2 复核，覆盖暂留。**（此句已被 2026-12-28 的 3a/3b 记录取代：060/085/093/103/074/059 已完成 v2 复核，旧覆盖已清退，见 `docs/analysis/2026-12-28-p3-3-059-on-off-verification.md`。）**
  - 新增 `src/gate-ledger-e2e.test.ts`：小样本 `fixtures/library/085.FCStd` 固化 `gateSummary.unproven = 0` 与 `certified = targets` 不变量。
- **P3-1 门判据收口：面签名 + 未认证发射静态检查（2026-12-28，本轮）**：
  - `src/equivalence-gate.ts` 新增 `FaceSignature`（`surfaceType` 聚合 `{areaByKind, facesByKind, truncated}`，扫描上限 `GATE_FACE_SCAN_CAP=512`）与 `compareFaceSignatures`；solid 通道在既有体积/面积/bbox/COM/质心判据之上增加**曲面类型集合相等**作为附加 fail-closed 条件（未截断时 `kindSetsEqual === true`），`facesByKind`/`maxAreaRel` 继续作为诊断字段写入证书。**判据依据**：布尔面切分不改变按类型的面积和——实证 0280 `Body` 真值 36 面 vs 候选 58 面，plane/cylinder 面积和相对差 ~1e-16；50 张 PASS 证书全部 `kindSetsEqual=true`、`maxAreaRel ≤ 2.0e-10`。故该升级只收紧不放宽，最坏只增加 L3′ 回退（G 不降）。复测 0280/qq-007/library2-001 结果与升门前一致（0280 targets 6 / cert 1 / fallback 0；library2-001 73=37+36；qq-007 4=1+3）。
  - `src/convert.ts` 补齐**覆盖标注**：对 `native`/`rebuilt` 且无 `equivalence.ok` 的条目，按是否被冻结根消费标 `gateCoverage='consumer-root' | 'not-gate-target'`；证书 `gateMetrics` 增 `faceSignatureKindSetsEqual/MaxAreaRel/Truncated`；并把 `unproven` 的结构性兜底显式化——若循环后仍有待检对象未落证书，写 `gateUnprovenGap = equivalence-gate:unproven-emission:*` 到 gaps，不再静默留空。
  - 新增 `src/gate-coverage.ts` 离线静态检查器：`collectUnprovenParamEmissions`（仅查有 `gateSummary` 的 mapping，跳过 `Sketcher::*` 草图类，`equivalence.ok===true` 或有 `gateCoverage` 即放行）+ `checkGateLedgerInvariants`（追加 `unproven!==0` 与桶和不等两条 finding）；`src/gate-coverage.test.ts` 5 用例全绿，含真实转换 `fixtures/library/085.FCStd` 负向控制（剥离某 native 条目的 `equivalence`/`gateCoverage` 后恰好点名该对象）。
  - `unproven_param_emissions = 0` 已接进既有纯度门禁：`src/parametric-purity.ts` 的 `checkParametricPurity` 追加调用 `checkGateLedgerInvariants(mapping)`，未认证发射与账本桶不自洽一律记 `gate-coverage:*` gap（CLI exit 2、不写 zip），与转换期 fail-closed 分支互为表里；`src/parametric-purity.test.ts` 追加 4 条断言（无账本旧档放行 / 裸 native 被抓 / 全覆盖放行 / `unproven≠0` 被抓）。
  - 相关测试：`src/equivalence-gate.test.ts` 追加 kind-mismatch 负向用例（候选全部 cylinder vs truth 全 plane，聚合不变量相同仍判 FAIL）；gate + purity 相关 29/29 通过，typecheck 绿。**待推进**：P3-3 的 v2 复核与清退 `freeze-overrides`、`unproven_param_emissions=0` 全语料 census、gate 时间预算实测。

- **P0-3 全量 v2 基线（2026-12-28，本轮）**：样本清单 493 件（`fixtures/{bench,qq,library,library2}/*.FCStd`，plan 中 516 为旧口径）；报告 `docs/analysis/2026-12-27-parity-v2-baseline.md`。真值 TruthContract v2：493 行，ok 491（`qq/Gear Box.FCStd`、`library2/089.FCStd` 240s 超时；`out/p0-3/truth/summary.json` 原记 ok=489 的统计 bug 已由 N1 补账修复，见实施记录 N1）。候选（HEAD `7add82f` 代码，P3 fail-closed 门 + P2-3 纯 L3′ 直通）：转换成功 401（81.3%）、运行出根 384（77.9%）；v2 judge 383 对 = MATCH 76 / NEAR 146 / MISMATCH 161，另有 NOT-CONVERTED 92（TIMEOUT 300s ×91、codegen failed ×1）、NOT-RUN 17、NO-TRUTH 1。分桶 MATCH：bench 27/130、library 10/93、library2 6/109、qq 33/161。证书门覆盖 401 件：targets 2864 / certified 642 / fallback 912 / internal 1327 / **unproven 0**。
  - **NEAR 146 件全部以 bbox 尺寸绝对漂移为主**（worst 1.1e-5–8.7e-4；体积/面积/COM 相对差多在 1e-9 量级），是候选端 optimalBoundingBox/BREP 重序列化测量差，不是几何错误——P2-3 纯 L3′ 直通只覆盖裸 import_brep 根，参数化根仍经 occt-wasm 重建；后续作为 judge 测量口径或候选 BREP 保真专题处理。
  - **MISMATCH 161 件以根集合不对齐为主**（`rootSetEqual=false` 136 件：`extra-candidate-root`/`missing-candidate-root`；真正几何实差 24 件 solid + 1 件 surface），即 P2 组合根/根清单语义是下一阶段最大 G 杠杆。
  - **采集口径说明**：超时件在 10 路并发 + timeout=300s 下采集，且采集期间工作树有另一开发者的未提交改动，因此 `library2/` 109 件已在 HEAD `7add82f` 干净 worktree 重跑并入（其余桶在修改前已完成）；建议对 92 件超时与 17 件 converted-but-not-ran 低并发限时复跑一次，区分真实慢/并发争用与运行期失败原因。
- **P3-3 清退验证：3a 七件 ON/OFF 对照 + 3b 059 真 ON 臂（2026-12-28，本轮）**：
  - 3a：对 060/085（library 与 library2）、093/103/074 七件做「旧清单 ON（`d7742a6`，`freeze-overrides` 生效）」与「OFF（主工作树清退旧清单后的代码，后来提交于 `6095862`，只由转换期证书门自动判定）」对照。`out/p3-3/run`（OFF，985s）与 `out/p3-3/run-on`（ON，953s）各 7/7 converted+ran；`parity.jsonl` 与 `parity-on.jsonl` 逐件 verdict/worst 完全相同（library/060 MATCH 8.29e-16、library2/103 MATCH 2.78e-16、library2/060 NEAR 3.01e-4、library2/093 MISMATCH 1.65e-3、library2/074、library/085、library2/085 为 MISMATCH worst=1 且根集合不等）。差异只在 `gateSummary`：ON 臂静态冻结的对象不进 targets（library2/085 ON 9=6+3 vs OFF 12=8+4；library2/074 ON 8=4+4 vs OFF 9=4+5；library2/060 ON 5=1+1+3 vs OFF 6=1+2+3；library2/093 ON 8=2+0+6 vs OFF 9=2+1+6；library/060 与 library/085、library2/103 两臂一致），全臂 `unproven=0`。
  - 3b：059 在 3a 两批中均为 `TIMEOUT after 900s`，单独长超时对照。ON 臂用 `tmp-baseline/` 快照（七个关键源文件 hash 逐一校验与 `d7742a6` 一致，仅 `p1-parity-run.ts` 增 `TSX_CLI` 回退），产物 `tmp-baseline/out/p3-3/run-059on-base`（elapsed 1061s）；OFF 臂 `out/p3-3/run-059off`（elapsed 1684s）。两臂均 converted=1 / ran=1、120 个根，ledger 139（l3Prime 91 / native 19 / rebuilt 13 / certified 7）相同；**120/120 根 sha256 与 `__aggregate__.brp` sha256（`2cb870a6…`）逐字节相同**；v2 判定同为 MISMATCH worst=1、`rootSetEqual=false`（缺 `FcString001/Grupo/Grupo002` 3 个 Group 组合根，118 个对象根 extra，`candidateDigest` 同为 `29554508a688a67f…`）。差异只在门账本：ON `targets 13 = 7 cert + 6 fallback`（`Cut004`/`Cut009` 旧清单静态冻结，不进 targets），OFF `targets 15 = 7 + 8`（门现场判定两件失败并回退 L3′，根即源档保存态 `PartShape70.brp` sha `87fb5177…` / `PartShape141.brp` sha `041b7fe9…`），两臂 `unproven=0`。结论：门的自动回退在 059 上与旧 `freeze-overrides` ON 臂产出逐字节一致；059 剩余 MISMATCH 仅为 P2 组合根/根清单对齐缺口。报告：`docs/analysis/2026-12-28-p3-3-059-on-off-verification.md`。注意 `out/p3-3/run-059on/`（06:34–07:02）是主工作树在清退旧清单后的代码上跑出的 OFF 重复件（与 run-059off 逐字节相同、gate targets 15），不是真 ON 臂。
- **N2 P1-2 resolver：容器根语义（2026-12-28）**：
  - 源码基线重钉：`docs/spec/freecad-semantics/` 从 `b4b2966`（2026-07-01）重钉到 truth oracle 实际使用的 FreeCAD 1.1.4.20260928（commit `4fd3bf320d9566a27e60069fc8387448aaa3a094`）。原因：`o.Shape` 对非 `Part::Feature` 回退到 `Part.getShape(o)`（`PropertyContainerPyImp.cpp:652`）在 b4b2966 尚不存在，旧基线无法解释 Group/Part 的运行时 Shape。新增 10 条锚点（`doc.shape-attr-fallback` / `doc.getshape-entry` / `doc.group-subobjects` / `doc.nongeo-group` / `doc.group-runtime-shape` / `doc.group-visible-member` / `doc.inlist-consumers` / `doc.link-element-count` / `doc.link-visibility` / `doc.compound-execute`），属性矩阵更新为 PartDesign 229 属性 / 64 枚举 / 39 文件（App 114、Part 179、Sketcher 12）。
  - `src/doc-semantics.ts`：`resolveDocSemantics(doc, nullShapeFiles)` 返回逐对象形状来源/消费/roots/复合成员（含 `visibleMemberNames` 区分 group 实际几何成员与 truth composite 名单）。静态形状来源顺序：保存态 `.brp`（0 字节=null）→ 纯容器 compound → Body Tip → 普通 group 可见成员 compound（递归）→ App::Link 目标（含 Link→App::Part）→ Part::Compound Links → 经验规则 `Part::FeaturePython` Proxy 从输入链接派生（显式标 `empirical`）。消费边只来自有 Shape 且非容器/datum/sketch/结构类型的对象。
  - 合成 golden `src/doc-semantics.test.ts` 11 条：普通 group 可见成员作根/隐藏成员被消费但不进 group 几何；全隐藏 group 无 Shape 使隐藏成员自成为根；嵌套全隐藏不上推；App::Part 不消费、Body Tip 消费 group 成员；无 Tip Body 不消费；Compound 消耗 Links/空 Links 无根；Link 消耗目标、ElementCount 不改变复合成员计数；Link→全隐藏 group 无 Shape；datum/sketch 排除；0 字节 brp 不消费。
  - `scripts/doc-semantics-conformance.ts`（纯静态，不跑 FreeCAD）对照 `out/p0-3/truth/truth.jsonl` 全量 491 件 ok 行：**476 相等 / 0 不等 / 15 件 truth 后处理跳过**（4 件 sketch2d fallback；11 件无容器遗留 PartDesign 累计链 `drop_cumulative_part_design`，需运行期体积+bbox）。这两类及 476/491 使 N2 的根源码规则与 oracle 完全对齐。

- **N1 文档与基线账本收口（2026-12-28）**：
  - 方案文档：旧口径 516/旧残余 40 件统一标注为历史口径并指向 493 件 v2 基线（§0.3、§2.1、§2.2、§4.2 P0-3、§4.3/§4.4/§4.7/§6.1/§6.2/§6.4/§8/附录 A）；报告文件名统一为 `docs/analysis/2026-12-27-parity-v2-baseline.md`；§2 阶段状态表、§4.5 P3 当前验收状态、§6.1/§8 加注当前门状态；文首增「当前状态与后续任务计划（2026-12-28 对齐）」与 N1–N8 排期。
  - 账本补账：修 `scripts/p1-truth-pipeline.ts` 统计 bug（summary 原只累加本进程处理的行且把 `rec.ok && rec.step?.ok` 混作 ok，resume 行不计；2 件 diagnostic 无 STEP 行被计入 fail）。现从 `truth.jsonl` 重算 summary 并增 `--recount-only`（不跑 FreeCAD）；失败行补 `contractVersion:2`。重算：total 493 / ok 491 / fail 2 / stepOk 489 / stepMissing 2（`library2/107.FCStd`、`library2/108.FCStd`）/ rows 493，与 `truth.jsonl` 一致。基线报告同步更新「已知账本差异」①。
  - 未闭合：2 件 `gateSummary` 桶和违规留 N5；92 NOT-CONVERTED + 17 NOT-RUN 归因留 N6。

- **N3 P2-1 组合根/根清单对齐（2026-12-28，根清单完成；几何残余转 N4/N5）**：
  - 候选根清单不再用「所有存活终端」启发式：新增 `src/candidate-doc-roots.ts` `resolveCandidateDocRoots(doc, files)`（纯静态）：`resolveDocSemantics` 的文档 roots；无实体根时按 truth `pick_sketch_roots` 取保存态 `.brp` 有边/顶点的草图（sketch2d fallback，4 件）；无容器且多 PartDesign root 返回 `undefined` 保留旧启发式（11 件 runtime drop）。`scripts/rebased-convert-one.ts` 从源 FCStd 计算 `docRoots` 传给 `scripts/candidate-root-brep.ts`（有 `docRoots` 时按名单只导出这些变量，对被 compound 消费的根注入 `<var>.keep()`，manifest 记 `rootPolicy: 'doc-semantics' | 'terminal-heuristic'` 与 `missingRoots`）。
  - `src/codegen.ts` 修 frozen L3′ 双 placements：转换期 gate 冻结的静态 override 会把 call 改成 `cad.import_brep`（保存态 `.brp`，其头部内嵌 Location 已等于 Document Placement 时在 `prePlacedAssets`），旧判据只认原 verdict op 为 `import_brep`，导致冻结后的 `Fusion001/Cylinder001/Fusion002` 仍带 M8.3 `__place` 拷贝再施放一次（085 组根 bbox y[-146,55] vs 真值 [-91,120.75]）。现 `isPrePlaced` 把 `frozenCallOverrides.has(name)` 视为发射即 `.brp` 并抑制 `__place`。新增 `src/n3-frozen-place.test.ts` + `src/candidate-doc-roots.test.ts`（4 条）回归。
  - 定向复跑（`FAIJS_PARITY_SKIP_STEP=1`，结果在 `out/n3-small/`、`out/n3-sk2d/`、`out/n3-more/`，均为现行工作树）：22 件唯一 rootSetEqual=false 样本（含 library2/085、library/074、library/085，及 extra/missing/both 三类）全部 `rootSetEqual=true`：**6 MATCH**（library/008、library/017、library/044、library2/010、library2/044、qq/main；后 5 件由 MISMATCH 转 MATCH）/ 9 NEAR / 7 MISMATCH；另 qq/录音笔 120s 超时未判定；library2/059 重型件（历史约 1600s）本轮未复跑，留待后续抽样。
  - 残余几何差（不在 N3 根清单口径内）：library2/085 的 `Grupo` NEAR 2.79e-5、`Grupo002` NEAR 2.45e-5、`Grupo001` MISMATCH worst=4.86e-5（体积/面积/bbox/COM 全对，仅 solids 5 vs 4：`Pad003` 的 extrude 多出一个 0 体积 4 面退化 sliver，源于 gate 首次执行时草图求解器状态与导出时再次执行不同 → gate 首见 1 个 solid 判 PASS、导出 BRP 含 2 个 solid；属 gate_false_pass，转 N5 审计）。其余 7 MISMATCH/9 NEAR 为几何/bbox 漂移，转 N4 分层抽样。

- **N5 静态 census + 桶和不变量修复 + 门成本实测（2026-12-28，部分完成）**：
  - 新增 `scripts/p3-ledger-census.ts --run out/p0-3/cand --parity out/p0-3/parity.jsonl --out out/p0-3/p3-census.json`：纯静态读现有账本，不重转换、不调 FreeCAD。结果：493 行 = converted 401 / ran 384 / NOT-CONVERTED 92（91 TIMEOUT + 1 codegen failed）/ NOT-RUN 17；401 已转换全部有 `gateSummary`，聚合 targets 2864 / certified 642 / fallback 912 / internal 1327 / unproven 0；基线不变量违规 2 件（`library/101.FCStd` 16/0/16/11、`library2/048.FCStd` 8/0/8/6）；383 件 parity join：`certified>0` 产品共 285 件 = 23 MATCH / 146 NEAR / 116 MISMATCH → `gate_false_pass` 候选 262 件（`out/p0-3/p3-census.json` 列出 rel/verdict/worst/rootMismatches）。对象级 census 需要完整 mapping.json 全文，P0-3 候选归档只保留 rows+roots/*.brp，留 N7 归档契约保留后接入。
  - 桶和违规根因与修复（`src/convert.ts`）：`gateInternalNames` 与 `gateFrozenNames`/`rootGateCerts` 跨 pass 未互斥——某对象先判 `no-output`（internal）后在后续 pass runtimeError/冻结，仍留在 internal；或先 internal 后认证通过仍留 internal，导致 `certified+fallback+internal>targets`。现 `freezeRoot` 与认证成功分支分别 `gateInternalNames.delete(name)`（并删除 rootGateCerts 已在冻结分支），保证四桶互斥。单件复跑：`library/101.FCStd` targets16 = cert0+fallback16+internal0 `unproven=0`；`library2/048.FCStd` 8 = 0+8+0 `unproven=0`，违规清零。`src/gate-coverage.ts` 抽出 `checkGateSummaryInvariants` 供转换器离线 census 复用。
  - 门成本实测（现行工作树单件 convertFcstdFile 含 gate，`out/n5-time.ts`）：library/085 904ms（targets1 cert1）、library2/085 4730ms（targets12 cert7 fallback5）、qq/鞋模 9473ms（targets0）。历史无同口径单件基线，以上作为后续 ≤2× 基线。无 FreeCAD 边界已满足（gate 全在 faijs/occt-wasm 现场运行）。

- **N4 NEAR 分层抽样分析（2026-12-28，只做静态分析，未改判据/未重跑）**：
  - 新增 `scripts/n4-near-sample.ts`（读 `out/p0-3/parity.jsonl` + `out/p0-3/cand/rows.jsonl`，写 `out/p0-3/n4-near-sample.json`）：146 件 NEAR 共 188 个 root verdict，其中 `solid:NEAR 161 / solid:MATCH 23 / surface:MATCH 1 / annotation:NEAR 3`；全部 root `bbox_source=optimalBoundingBox`（NEAR 164 / MATCH 24）；138 根带 `vertexBBox` 诊断且 vertex worst ~1e-15~1e-16。
  - 抽样 10 件（最小 worst 5 件 bench/freecad-2002df3ce7、library2/101、bench/freecad-171bcc8811、bench/freecad-5c0089bdae、library/001 + 中位 5 件 bench/freecad-8a33b3d369、qq/65-38、bench/freecad-ae76a5b13e、library2/029、qq/41）：delta.volume/area 多在 1e-14~1e-16，delta.size 为唯一超阈项（1.1e-5 起）；`library/074.FCStd`（gateSummary targets2/certified2，Fillet root 已认证）delta volume 7.97e-14、area 7.25e-14 但 size y 7.65e-4 / z 1.02e-3 → MISMATCH，证明是 certified 参数根在 occt-wasm 重建/`toBREP` 重序列化后的 optimalBoundingBox 与 FreeCAD 保存态口径差，而非几何实体差。
  - 处置建议（待 N5 `gate_false_pass` 审计后实施，避免掩盖 116 件 certified-but-MISMATCH 真差）：两个候选路径——①候选根导出对 certified 参数根直通源 `.brp` 字节（与 P2-3 纯 L3′ 直通同口径，但需用审计证明 certificate 可靠）；②gate 对跨内核 bbox 敏感类直接判 FAIL → L3′（G 优先，Q 后续 P4 再提）。二者都不改 v2 judge 门限；本轮未落地代码改动。

- **N6 归因：92 NOT-CONVERTED + 17 NOT-RUN（2026-12-28，全量静态归因 + 小样本复现）**：
  - 92 NOT-CONVERTED：91 件 `TIMEOUT`（300s，10 并发采集）；1 件 `codegen failed: gateFrozen is not defined`（`qq/鞋模.FCStd`）——现行代码单件复跑 converted=true、ran=true、`gateSummary targets=0`，说明该报错是基线采集时旧代码异常（已随 N3/门重构消失），实际归因桶为已可转换。
  - 17 NOT-RUN（已 converted 未 ran）全部来自 `rootBrepError`：13 件 `extrude ... Solids are not Processed`（library/016、026、020、069、101 + library2/020、021、023、025、033、041、053、054）；1 件 `revolve ... Solids are not Processed`（library2/018）；1 件 `topology: curveType: BRepAdaptor_Curve::No geometry`（library2/048）；2 件 `runtime executed but exported no root BREP`（library2/107、108，与 truth 同两件 stepMissing 同源）。
  - 超时复现（只做代表性小样本，低并发限时）：取体积最小的 3 件 timeout（qq/xx 52KB、qq/山峰吊坠 70KB、qq/子弹挂件 114KB）单并发 60s 复跑，3/3 仍 TIMEOUT → 最小样本也不是并发争用，属转换期固有重型/求解循环；其余 88 件按现有 `p1-parity-run.ts --timeout` 子进程 SIGKILL 硬超时 + 显式 TIMEOUT 行处置，不设对象级运行期 try/catch（遵守静态提前判定红线）。策略实现保持脚本硬超时（`--timeout` 每件独立子进程）并记录归因桶于 census。

- **N4 根级策略落地：参数根默认 L3′ 直通（2026-12-28）**：
  - 实施：`src/convert.ts` gate 扫描中，`resolveDocSemantics(doc, nullShapeFiles).roots` 的 solid root 及复合根可见成员（`composites.visibleMemberNames`）在认证前静态冻结为源 `.brp` L3′（reason `equivalence-gate:root-l3-prime` / `equivalence-gate:composite-member-l3-prime`），单轮重新生成后继续认证非根内部特征；已在静态 L3′ import 的对象不重复进 targets。实现遵守转换期静态判定红线（不动运行期、不改 v2 judge 门限）。
  - 定向验证（`FAIJS_PARITY_SKIP_STEP=1`、单并发、`--timeout 180`，产物 `out/n4-rootpolicy/`）：`library/001`（worst 1.0e-15）、`library/074`（0）、`library2/101`（5.2e-15）、`library2/029`（1.05e-15）、`bench/freecad-2002df3ce7_reference`（1.21e-15）、`qq/65-35`（1.19e-15）、`bench/freecad-7f1816e911_reference`（1.22e-15）、`library/039`（1.58e-15）、`library2/093`（9.43e-16）均由 NEAR/MISMATCH 转 MATCH；`library/008`、`library/060`、`library2/103` 保持 MATCH（worst 1e-15 量级），`library2/060` NEAR→MATCH（2.24e-15）；复合根 `library2/085` 在追加复合成员冻结后由 MISMATCH（Grupo001 solids 5 vs 4）收敛为 NEAR（3 个 Group 根均 bbox 漂移 worst 4.86e-5，实际几何/计数一致）；`library2/074` 在 180s 限时内 TIMEOUT 未判定。tests：`src/n4-root-policy.test.ts` + `gate-ledger-e2e.test.ts`（085 根冻结/内部目标）+ `gate-coverage.test.ts`（改 library2/085 保留 native 负向控制）全绿。
  - 残余：复合根由成员合成后 `toBREP` 重序列化的 optimalBoundingBox 漂移（085 类 NEAR 4.86e-5，需要候选导出/判据层进一步处理）；全量基线禁止批量重跑，未更新 `out/p0-3/` 历史账本。

- **N7 部分落地：归档契约 + 无 FreeCAD 发布边界门（2026-12-28）**：
  - 归档契约：新增 `src/archive-contract.ts`，`convert.ts` 写 `mapping.json` 前附加 `archive`（源 FCStd sha256、contractVersion=2、converter/faijs/occt-wasm 版本、judgeVersion=2）；`validateArchiveContract` 供 purity census/冒烟/后续 CI 静态检查复用；`src/archive-contract.test.ts` 锁定字段与 package.json 版本同步。
  - purity census 集成：worker 对每个产物 mapping.json 运行 `checkGateLedgerInvariants`（含 `checkGateSummaryInvariants`）和 archive 契约校验，汇总 `gateLedger` / `archiveContract` 计数；`--strict-gate-ledger` 任一违规退出非零。
  - 发布边界：FreeCAD 校验从 `src/to-fcstd/verify.ts` 移到 `scripts/freecad-verify.ts`（开发/测试侧），to-fcstd CLI 删除 `--verify-freecad` 及 verify 依赖，发布 `dist/` 不再包含 `freecadcmd`/`child_process`；新增 `scripts/check-release-boundary.mjs`（package.json#files/bin + dist JS 禁止模式/越界 import 扫描）与 `scripts/smoke-no-freecad.mjs`（PATH 去 FreeCAD、`FREECADCMD` 指向不存在文件：convert library/008 → 校验 archive 契约 → to-fcstd → 回读），CI 新增无 FreeCAD `release-boundary` job。待做：夜间全量 v2 job（依赖真值 oracle 与确定性归档流程）与归档四桶重生成/契约回填。
  - **`fcstd-parity-v2` PR 门禁（2026-12-28）**：新增 `scripts/fcstd-parity-gate.mjs`，在提交清单 `scripts/fcstd-parity-v2-gate.txt`（9 件：`library/001,008,060,074`、`library2/029,060,103`、`bench/freecad-0280cda4fc_reference_target`、`bench/freecad-2002df3ce7_reference`）上依次运行 `p1-truth-pipeline.ts --contract 2`（FreeCAD 仅本门禁作真值 oracle）→ `p1-parity-run.ts`（`FAIJS_PARITY_SKIP_STEP=1`）→ `p1-parity-judge.ts --contract 2`，随后静态断言：每行 `converted/ran`、`gateSummary.unproven=0` 且 certified+fallback+internal=targets、`validateArchiveContract(row.archive)` 无错、全部 `verdict=MATCH`；`rebased-convert-one.ts` 行记录 `archive` 供校验。CI 新增 `fcstd-parity-v2` job（ubuntu-24.04 / node 24 / conda-forge FreeCAD 1.1.3 仅作 oracle / build / gate / 上传 gate-summary artifact）。本地实测：2 件冒烟 PASS；9 件全清单 `9/9 MATCH`、`gateSummaryChecked=9`、`archiveContractChecked=9`、`gateExit=0`（`out/fcstd-gate-full/gate-summary.json`）。
  - **夜间/手动全量 runner（2026-12-28）**：新增 `scripts/fcstd-parity-full.mjs` 与 `.github/workflows/parity-v2-nightly.yml`（cron 03:00 Asia/Shanghai + workflow_dispatch）。默认清单扫描 `fixtures/{bench,qq,library,library2}` 顶层 `*.FCStd`（实测生成 493 件，与 P0-3 基线口径一致），输出独立目录 `out/fcstd-parity-v2-full/`（不覆盖 `out/p0-3/`）的 `parity-v2.jsonl`、`parity-v2-summary.json`、`parity-v2-report.md`；阻断条件：任一非 MATCH 非 `SOURCE-GAP`、`gate_false_pass`（`gateSummary.certified>0` 且非 MATCH）、gateSummary 账本违规、archive 契约违规、缺失 parity 行。本地验证：`--generate-list-only` 生成 493 件；2 件小清单端到端 PASS（MATCH 2/2，gateSummary/archive 各 2 件校验）。全量 493 件未在本机执行（遵守禁止批量重跑全量基线约束），由 CI 夜间/手动触发。

- **2026-12-28 全量重生成（用户批准一次）+ N4 复合根残余决策**：
  - 执行 `node scripts/fcstd-parity-full.mjs --corpus fixtures --out out/fcstd-parity-v2-full --freecad "C:/Program Files/FreeCAD 1.1/bin/freecadcmd.exe" --jobs 8 --timeout 300`（HEAD `c3c1591`，先 `npm run build`）；产物 `out/fcstd-parity-v2-full/`（truth 490 ok / 3 超时），不改动 `out/p0-3/` 历史账本。详细报告 `docs/analysis/2026-12-28-parity-v2-full-rerun.md`。
  - 结果：converted **470** / ran **447** / judged **446** = **MATCH 373 / NEAR 25 / MISMATCH 48**，NOT-CONVERTED 23（全部 TIMEOUT 300s）、NOT-RUN 23（extrude 16 / revolve 1 / curveType 1 / no-root-BREP 2 / union 非正或零体积 3）、NO-TRUTH 3；**G 83.6%（373/446）/ 75.7%（373/493）**。分桶 MATCH：bench 129/129、library 55/76、library2 58/89、qq 131/152。
  - 门账本：470 converted 全部 `gateSummary` 合法，桶和违规 0，targets 3971 = certified 380 + fallback 3076 + internal 515，unproven 0；归档契约 470/470 通过（四桶回填完成）。静态 census 更新到 `out/fcstd-parity-v2-full/p3-census.json`（`scripts/p3-ledger-census.ts`）。
  - 修复全量 runner 聚合：未转换（TIMEOUT）行不再被误判 `archive: missing`；仅 `converted && ran` 且无 parity 行才报 row 遗漏；新增 `--summarize-only` 只重聚合已有产物不重跑。修复后 `archiveViolations=0`、`ledgerViolations=0`。
  - `gate_false_pass` 产品级候选 **29**（基线 262；16 MISMATCH + 13 NEAR）：13 NEAR 全在复合根 bbox 漂移类；16 MISMATCH 为 12 件复合 Group/2D-view 根几何差 + 4 件根集合多余根（`library/061`、`library2/046/058/097`）；N4 后文档根及复合可见成员在认证前已冻结 L3′，`certified` 380 个对象均为内部特征，29 件失配根均为根级复合根/根集合问题，无持证根被误放证据；正式 `gate_false_pass=0` 仍待这些残余收敛。
  - N4 复合根残余（`library2/085` 同类 21 件 Group 复合根）：`measurementAnomaly.vertexBBox` 顶点差 ~1e-15~1e-16、volume/area 差 ~0~1e-14，唯 `optimalBoundingBox` 超 1e-5；v2 judge 明确无 witness 升级，且 NEAR 25 中 `qq/vishon`、`qq/vishon-women` 有真实体积/面积漂移（≤7.3e-4）、另有 16 件复合根几何 MISMATCH，故**不改 v2 judge 判据**，登记为上游内核 BREP 导出/读入保真（`optimalBoundingBox` 跨构建一致，§4.6 上游清单第 5 条）待办，保持 NEAR 残余；若上游保真后仍不达标再另立判据变更审计。

- **N9 超时性能闭环（2026-12-28）**：修复 6 处性能/静态判定缺陷：① 单 solid Body 终端融合静态判定（`convert.ts` 单 solid `.brp` asset 集 `singleSolidSourceAssets` + `codegen.ts` `staticallySingleSolid` 沿 place/clone 回溯跳过 `union(x,x)` 融合链）；② 冻结 L3′ override 切断上游 DCE（`isFrozenOverrideCall`/`renderedRefsOf` 空引用/main `markReachable` 停止/module `externalRefs` 遍历全候选 + `deadBehindFrozen` 不动点/`extraImports` 跳过）；③ gate 与候选根导出改 `tessellationTiming:'defer'` + `topology:'off'`（电磁线圈 gate execute 108s→11.4s）；④ `stripBrepTriangulations` 逐行 push 避免大 BREP 展开实参栈溢出（library/036）；⑤ `doc-roots.ts` 的 `groupShape` 支持可见 `App::Link` 成员（按 LinkedObject 递归、无 Tip Body 仍判无 Shape；library2/017 Group001/Group003）；⑥ `convert.ts` gate 中前序 pass 已登记目标在根冻结重新生成后失去发射变量（只被冻结根消费的死上游）⇒ 归 `internal` 桶，不再留 unproven 触发 fail-closed（qq/群文件齿轮 Body003）。定向复跑（含 FreeCAD truth/既有全量 truth 判定）：`qq/电磁线圈` MATCH worst 2.03e-16 / `library/036` MATCH worst 1.30e-15 / `library2/017` MATCH worst 2.62e-15 / `qq/三角剑吊坠` MATCH worst 3.28e-8 / `qq/群文件齿轮` MATCH worst 1.32e-15，5 件均 rootSetEqual=true、gateSummary/归档契约/ledger 校验通过；全量基线未重跑，按 `out/fcstd-parity-v2-full2/` 口径 TIMEOUT 21→16（余 16 件见报告），NEAR 3 / NOT-RUN 6 / NO-TRUTH 3 未动。报告 `docs/analysis/2026-12-28-n9-timeout-perf.md`。测试：`doc-roots`、`codegen`、`equivalence-gate`、`coil-array-e2e`、`d4a-no-free-ident-e2e`、`n4-root-policy`、`gate-ledger-e2e`、`candidate-root-brep` 全绿 + `npm run typecheck` 通过。

- **N4 复合 Group / 2D-view 根几何残余 32 件修复（2026-12-28）**：`src/convert.ts`/`src/codegen.ts`/`scripts/candidate-root-brep.ts` 修四类缺陷：① root variable map 改为后出现覆盖（Pocket 刀体等中间量不再被冻结/导出）；② 混合 Group 保留可见草图成员并发射 `__edges` 线框变量参与 compound（保留 edges/verts/bbox，不泄漏草画面面积）；③ 非 solid 文档根/复合成员/嵌套 Group 可见草图成员纳入 L3′ 直通，文档层根复用 `resolveCandidateDocRoots` 的 sketch2d fallback；④ 候选根 BREP 将 `Polygon3D`/`PolygonOnTriangulations`/`Triangulations` 三段置零（TShapes 原样保留）消除 FreeCAD `optimalBoundingBox` 0.1 折线漂移。定向复跑 32/32 MATCH；全量候选重跑（独立目录 `out/fcstd-parity-v2-full2/`，复用既有 truth）：converted 472 / ran 466 / judged 465 = **MATCH 462 / NEAR 3 / MISMATCH 0**，G 99.35%（judged）/93.7%（493），gateSummary 472/472 合法（targets 4070 = certified 726 + fallback 2817 + internal 527，unproven 0），archive 472/472，**`gate_false_pass` 0**；残余 3 NEAR（`qq/vishon*` 2 + `qq/建模010 带二维图`）、21 TIMEOUT、6 NOT-RUN、3 NO-TRUTH。报告 `docs/analysis/2026-12-28-n4-compound-2d-residual.md`。

- **N9 超时性能闭环追加（2026-12-28）**：在 N4 全量基线（`out/fcstd-parity-v2-full2/`：MATCH 462 / NEAR 3 / MISMATCH 0 / TIMEOUT 21 / NOT-RUN 6 / NO-TRUTH 3）基础上，定向闭环 5 件 TIMEOUT 为 MATCH（`qq/电磁线圈`、`library/036`、`library2/017`、`qq/三角剑吊坠`、`qq/群文件齿轮`），按基线口径预期 MATCH 467、TIMEOUT 16；未批量重跑全量。详细根因、验证数据与残余清单见 `docs/analysis/2026-12-28-n9-timeout-perf.md`。

- **N10 超时性能闭环 2（2026-12-28）**：① `src/rebuild/brep-analytic.ts` `analyzeSolidHandle` 入口扫描 face `surfaceType`，含 `bspline`/`bezier` 直接返回 `not-a-prism:spline-surface`，不再跑完六套构造性 tier（`library/092/093` Part__Feature080 单件 >150s）；② `src/convert.ts` 负体积探针仅对 `Part::MultiFuse` 的 `Shapes` 操作数集合执行（`negativeSolidAssets` 唯一消费者是 MultiFuse 过滤；避免 068 Common003 ~13s 与百花缭乱 19MB BREP 空转）；③ `scripts/candidate-root-brep.ts` 全 L3′ 直通文档（所有 doc root 为裸 `import_brep` 且 asset 存在/空根）走静态源字节直出，跳过运行时与 `materializeDeferredTessellations`（092/093 102 根 >200s）；④ 混合根走 `pruneSourceToVars` 依赖闭包裁剪主脚本（只留运行时根传递依赖，跳过显示三角化物化，不产聚合终端），068 283s→192s；新增裁剪单测。定向复跑 `library/092`、`library/093`、`library2/068`、`qq/百花缭乱` 均 MATCH（worst 0 / 0 / 0 / 1.63e-13，rootSetEqual 全 true；roots 102/102/9/116）；按 N4/N9 基线口径 TIMEOUT 16→12（余 `library/014,029,050,051,076,099`、`library2/059,073,074`、`qq/Gear Box,keys,testaglin`），NEAR 3 / NOT-RUN 6 / NO-TRUTH 3 未动。测试 `brep-analytic`、`candidate-root-brep`、`stacked-chamfer`、`step-union`、`turned-nut` 全绿 + `npm run typecheck` 通过。报告 `docs/analysis/2026-12-28-n10-timeout-perf2.md`。
- **N10 追加闭环（2026-12-28）**：`src/equivalence-gate.ts` 跳过显示三角化 + `certifyGeneratedProduct` 目标依赖闭包裁剪（`src/source-prune.ts`，含丢弃 stray `.keep()`）；`scripts/candidate-root-brep.ts` 纯 import/compound 图静态求值导出（跳过 `computeCompoundMetrics`）；`src/feature-translate.ts` `Part::Cut` over `Part::Thickness` 静态冻结保存态 Shape（`cut-over-frozen-thickness`）。追加 10 件定向 MATCH（`library/014,029,050,051,076`、`library2/059,073,074`、`qq/keys,testaglin`；其中 076/014/029 在第一批提交后先闭环，051/050/059/073/074/keys/testaglin 随后；`library2/059` 实为 N12 后补跑真实样本，N10 当时误跑 `library/059`）；按基线口径预期 MATCH 481 / NEAR 3 / NOT-RUN 6 / NO-TRUTH 3，所有有 truth 的 TIMEOUT 清零，余 12 件非 MATCH。测试 `candidate-root-brep`、`equivalence-gate`、`feature-translate` 共 202 tests 全绿 + `npm run typecheck` 通过；详见 `docs/analysis/2026-12-28-n10-timeout-perf2.md` 追加节。
- **N11 残余闭环（2026-12-28）**：16 件 TIMEOUT 全部 MATCH（N10 已闭环 14 件；本轮 `library/099` 候选 75.08s、`qq/Gear Box` 90.02s，并用 900s 超时重采 truth 后均 MATCH）；6 件 NOT-RUN 全部 MATCH（`bench/freecad-ea9e0049d3_reference`、`library2/015/016/048` 现行代码复测通过；`library2/107/108` 为 annotation-only，`scripts/rebased-convert-one.ts` 标 `annotationOnly` 使空根产品计为 ran）；另 `library2/089` 900s 重采 truth 后 MATCH。全量 truth 合并重算 493/493 ok、stepMissing=2；剩余仅既有 3 件 NEAR（未动）。验证 `npm run typecheck` + `candidate-root-brep/candidate-doc-roots` 9 tests 全绿。报告 `docs/analysis/2026-12-28-n11-residual-closure.md`。
- **N12 最后 3 件 NEAR 闭环（2026-12-28）**：`qq/vishon`、`qq/vishon-women`、`qq/建模010 带二维图` 的候选根均为源 `.brp` 成员逐字节直通（`byteExact=true`），但 `scripts/p1-parity-judge.ts` 构造 v2 payload 时漏传 `byteExact/sourceShapeMember`，被迫走 BREP 几何重载比较；其中 `vishon*` 的 truth 根 BRP 经 FreeCAD `exportBrep` 重导出存在体积漂移（源成员 73.175087003419→重导出 73.12182461883），建模010 Point 根则是零尺寸 bbox 的 `scale=1e-9` 放大 1 ulp 误差。现透传两字段并让 `parity-judge-fc.py` 在 `byteExact` 时校验 `sourceShapeMember` 一致，3 件定向复判全部 MATCH（worst 0，basis=byte-identical）；不改转换器/truth/阈值，不重跑全量 493。报告 `docs/analysis/2026-12-28-n12-near-closure.md`。

- **N3 根集合不等 16 件定向修复（2026-12-28）**：`src/candidate-doc-roots.ts` 增 `SavedShapeMetrics` 入参静态复现 truth `drop_cumulative_part_design`（无容器多根文档）；`scripts/rebased-convert-one.ts` 用 occt-wasm 读冻结保存态 `.brp` 得到体积/bbox 并收集零拓扑空根源成员；`scripts/candidate-root-brep.ts` 对无变量空根原样写源成员占位（`emptyShape=true`）。全语料静态根名单核对 483/483 与 truth 一致；定向复跑 16 件 `rootSetEqual=true` 16/16、15 新 MATCH、1 转复合根几何 MISMATCH（`qq/侧面花纹尝试`），根集合不等 16→0。报告 `docs/analysis/2026-12-28-n3-rootset-fix.md`。

---

## 0. 摘要

### 0.1 目标拆成两个独立指标

| 指标 | 定义 | 目标 |
|---|---|---|
| **G：几何保真（正确性）** | 对任意结构完整的 FCStd，转换产物在真值契约下与 FCStd 保存态几何逐根对象等价（MATCH） | **100% 可恢复文件 MATCH**；不可恢复文件只能作为显式 `source-gap`，不得谎报 MATCH |
| **Q：真参数化率（质量/编辑性）** | 对象与产品中有多少是经转换期证明等价的原生 L1/L2 参数化链，而非 `import_brep` 冻结 | 持续提升；不把 Q 作为 G 的成立前提 |

核心结论：**G 必须建立在“FCStd 保存态 BRep 保真 + 文档语义对齐 + 同内核 BRep 判定”上，参数化重建只能在转换期拿到等价证书后替换 G 的默认路径。** 当前“先信任参数化发射、再由语料 parity 事后发现错误”的流程无法保证任意 FCStd。

### 0.2 目标架构的六条决策

| ID | 决策 | 一句话说明 |
|---|---|---|
| D1 | **真值契约 v2（保存态；开发/CI oracle）** | 固定 FreeCAD 版本与打开策略（默认不 recompute），真值 = 根清单 + 每个根的保存态 BRep；STEP 退出裁决链。**仅用于开发/CI 校验，不进入发布转换器** |
| D2 | **几何正确性锚定保存态 BRep** | 每个根默认可由源档 `.brp` 精确发射（L3′ 是合法终点）；参数化链仅作为经证明的替换 |
| D3 | **同内核、逐根对象的 BRep 判定（开发/CI oracle）** | 真值与候选根 BRep 在同一 FreeCAD/OCCT 内核进程内比较，消除跨内核/STEP 伪差；**仅用于 CI 验收，不进入发布运行时** |
| D4 | **转换期等价证书门（发布转换器运行时）** | 所有 L1/L2 发射先在**发布转换器运行时**执行的 faijs/occt-wasm 同一内核内与源对象 `.brp` 比较，通过才发射；失败在**转换期静态**降为该对象 L3′ 并记录原因；**不调用 FreeCAD**；无运行期兜底、无按样本名硬编码覆盖 |
| D5 | **文档语义一致性套件（Source-first + golden）** | 以 FreeCAD 源码为规范来源正向抽取根/消费/可见性/Placement/Attachment/Group/Container/Link 语义（规则带 `sourceRef`），开发/CI 阶段用 FreeCAD 实测 golden（语料 + 源码推导的合成矩阵）做 conformance 验证；golden 结论固化为转换器内纯 TS 静态规则与测试数据，不随发布物调用 FreeCAD |
| D6 | **归档与 CI 可复核** | 每个归档绑定源文件 hash、真值 manifest/版本、转换器提交、faijs/occt-wasm 版本、判据契约版本；PR/夜间全量门禁可复跑；发布物另设“无 FreeCAD 环境”冒烟门 |

### 0.3 预期结果

- **G 目标**：当前 493 个样本中（旧口径 516 已废止，见文首状态表），凡结构完整、保存态 Shape 可读的文件全部 MATCH；不再出现 051/036 这类测量假阴性、026/078/079 这类口径矛盾归因错误、`library2` 靠按样本名冻结凑 MATCH、`bench` 修复后遗症回归。
- **Q 目标**：参数化率从当前“已归档 499 件中 170 件无 `import_brep`（34.1%）”按特性族逐步提升；每提升一档必须满足“证书门通过 + 全语料 G 零退化”。
- **工程闭环**：任何新的转换器特性，先由门证明再发货；任何新的不匹配先按 v2 分类为 `converter-defect / kernel-drift / truth-contract / source-defect`，不再在错误口径上追修。

### 0.4 部署边界：FreeCAD 只在开发/CI，发布运行期零 FreeCAD（双向转换）

| 时点 | 谁在执行 | 是否允许 FreeCAD | 内容 |
|---|---|---|---|
| **开发期** | 开发者/脚本/探针 | **允许** | 读 FreeCAD 源码/头文件、用 `freecadcmd` 跑探针生成 golden、写 FreeCAD 侧 truth worker；结论固化成 TS 规则、测试数据与文档 |
| **CI/验收期** | CI job / 本地验收脚本（`scripts/`，不随包发布） | **允许（仅作 oracle）** | TruthContract v2、RootManifest golden、v2 同内核 BREP 判定、全量语料 parity 报告、合成文档 golden 生成 |
| **发布运行期：FCStd → faijs** | 用户机器上的 `faijs-freecad-convert` / 库 API | **禁止** | 只依赖 Node + 本包 `dependencies`（`@faicad/faijs-all`、`occt-wasm`、`@xmldom/xmldom`、`fflate` 等）；读 ZIP/XML/`.brp`、静态 DocSemanticsResolver、EquivalenceGate（faijs/occt-wasm 同内核）、组装 `.fai.zip` |
| **发布运行期：faijs → FCStd** | 用户机器上的 `faijs-freecad-to-fcstd` | **禁止** | 只用本包/faijs 写 FCStd，不调用 FreeCAD；反向的产品生成逻辑属于本约束范围 |
| **faijs 产物执行期** | faijs 运行时（用户环境） | **禁止** | 只执行生成的 faijs 代码；不含 truth、gate 回退或任何 FreeCAD 调用 |

**对应到发布物**：`package.json` 的 `files` 只包含 `dist`（以及 `NOTICE`/`LICENSE`）；`scripts/` 下的 FreeCAD truth/judge/golden 脚本是仓库开发与 CI 工具，不进入发布包。`src/` 中不得出现 `freecadcmd` / `spawn FreeCAD` / 对 FreeCAD 安装目录的读取；允许在注释和测试描述中引用 FreeCAD 语义名称。P5 必须加入两条自动门：
1. 发布包静态边界检查：`dist/` 无 FreeCAD 可执行调用/子进程调用（仅限定于 FreeCAD 相关命名与路径模式）；
2. **无 FreeCAD 冒烟测试**：从 PATH 移除 FreeCAD / 设置不存在的 `FREECADCMD`，运行 `faijs-freecad-convert` 与 `faijs-freecad-to-fcstd` 各至少 1 个代表样本成功。

> 总结：**P0/P1/P5 中所有 “FreeCAD 输出/比对/生成 golden” 都是开发/CI 的验证手段，不是转换器运行时行为；P3 的 EquivalenceGate 是发布转换器运行时的本地计算，但只用 faijs/occt-wasm，不依赖 FreeCAD。** 回答“equivalenceCertificate 是运行时还是开发时”：**它是转换器运行时（处理任意输入 FCStd 时）在本地 faijs/occt-wasm 内核中现场计算并写进 `mapping.json` 的；不是开发期预计算、不是按语料下发、也不调用 FreeCAD。**

---

## 1. 正确性契约与保证命题

### 1.1 术语

| 术语 | 定义 |
|---|---|
| FCStd | ZIP 容器，含 `Document.xml`、对象属性、以及每个有保存几何的对象对应的 `PartShape*.brp`（OCCT CASCADE Topology 文本） |
| 保存态（saved state） | 按固定版本 FreeCAD 打开文档、默认不调用 `recompute()` 时对象的 `Shape` 与根清单口径（`scripts/fcstd-truth-worker.py` 现行默认行为） |
| 根对象（root） | 在保存态下代表产品最终几何的顶层对象；排除纯容器、草图、基准无限几何等（以 TruthContract v2 根清单为准） |
| 根清单（RootManifest） | 每个文档的唯一裁决输入：根对象列表、类型、源 `.brp` 成员名、放置矩阵、组合成员、形状 hash 与不变量 |
| L1 | 结构参数化发射（`cad.createSketch` / 白名单结构 op，无 BREP/重建依赖） |
| L2 | 解析重建（`cad.profile` / `cad.sketchOnPlane` / contour 资产 / 解析重建链） |
| L3′ | 认证冻结导入：`cad.import_brep` + 源档真实 `.brp` 资产 + provenance 四元组 |
| 等价证书（EquivalenceCertificate） | 转换期在 faijs/occt-wasm 同一运行时内对候选链输出与源对象 `.brp` 比较得到的静态证明记录 |
| `source-gap` | 源档自身缺陷导致几何不可恢复（缺失/空/非法 `.brp`、外链缺失、无保存 Shape 的纯运行期 proxy 等），是唯一允许的非 MATCH 类别 |

### 1.2 TruthContract v2（真值契约；开发/CI 验收 oracle，不进入发布运行期）

> **部署边界**：本节全部流程运行在开发机/CI 的 `scripts/` 工具链里，由 FreeCAD 作为 oracle 生成验收真值；**发布转换器 `dist/` / CLI 不执行本节代码、不依赖 FreeCAD**。发布转换器只需按同一契约的静态规则输出根清单与几何；它产出的 `mapping.json` 中根信息用于 CI 与 v2 judge 对齐。

**输入**：一个 `.FCStd` 文件，固定版本的 FreeCAD（裁决环境钉死为 CI 使用的稳定版本，例如 conda-forge 的 1.1.x；版本写入每份 manifest；升级版本必须全量重基线）。

**流程**：

1. `openDocument(file)`，**不调用 `doc.recompute()`**（`FAIJS_TRUTH_RECOMPUTE=0` 为唯一默认契约；`=1` 仅作诊断，不参与验收）。
2. 按 FreeCAD 自身的对象图语义产出 `RootManifest`：
   - 根对象集合（与 `pick_roots` 对齐，但扩展为完整规范，见 §3.3）；
   - 每个根：`name`、`type`、`displayPlacement`（若适用）、`sourceShapeMember`（从 `Document.xml` 的 `Shape file=` 读取）、`shapeSha256`（对根形状 `exportBrep` 字节计算）、`inv`（体积/面积/bbox/质心/solids/shells/faces/wires/edges/vertices/length）、组合成员及重复度（若根是容器/组合）；
   - 文档级：`sourceSha256`、`kind`（solid/surface/sketch2d/annotation/empty）、`freecadVersion`、`contractVersion: 2`。
3. 每个根另存一份 BREP（`exportBrep`，逐位与 FreeCAD 内存形状一致；对同一形状 `exportBrep` 往返是恒等的，2026-12-23 055 实测）；STEP 仅作为可选导出，不进入裁决。

**判定规则（v2）**：

- 先比根清单：根名集合、类型、数量、成员重复度必须一致，缺根/多根直接判 `MISMATCH`（不得只看总量，防止两处误差相抵）。
- 再逐根比较 BREP，且**真值与候选 BREP 在同一个 FreeCAD 进程内读取/计算**：
  - 纯 L3′ 根（候选原样引用源 `.brp` 字节、无额外变换）：候选 artifact 的 `sourceShapeMember` 与 `sha256` 必须与 truth 根一致，判定为字节级恒等 → MATCH；不要求经 occt-wasm 再导出一遍 BREP。
  - 有变换/组合/参数化输出的根：候选导出 BRep（`cad.exportBrep` 或运行时 `exportBrepCache()`），FreeCAD 在同一进程内读入 truth 根 BRep 与候选根 BRep，按下表比较。
- 容差与指标保持现有数学定义（相对误差；MATCH ≤ 1e-5，NEAR ≤ 1e-3），但去掉 STEP 往返；`vertexBBox` / `geomIdentity` 见证通道降级为诊断标注（触发时记录 `measurement-anomaly` 供审计），不再作为把 MISMATCH 升级为 MATCH 的主要手段。
- 通道判定仍按 `kind` 选择 solid/surface/sketch2d/annotation/empty；surface/sketch 通道不比较有符号体积，只比较面积/长度/bbox/中心/拓扑计数或几何支撑采样。

### 1.3 保证命题

> **命题（G 保证）**：在 TruthContract v2 下，对任意结构完整、根几何可由保存态 BRep 或其精确组合恢复的 FCStd `d`：
> 1) 转换器静态解析出的 `R_c(d)` 与 FreeCAD 生成的 `R_t(d)` 完全一致；
> 2) 对每个根 `r ∈ R(d)`，发射产物 `P_r` 满足以下之一：
>    - `P_r` 是源根 `.brp` 的字节精确导入（含按 FreeCAD 语义精确计算的世界放置/组合）；或
>    - `P_r` 是带有效等价证书的参数化/重建链，且证书的源形状正是 `r` 的保存态形状；
> 3) 产物终端集合与根集合一一对应，不导出隐藏中间特征、不多计重复引用；
> 则 `d` 的产物与保存态几何逐根 BRep 等价，v2 判定为 **MATCH**。

**推论**：只要不把“所有对象必须参数化”写进正确性契约，几何保证可以覆盖任意完整 FCStd——未知特征类型、Python proxy、复杂 fillet/chamfer 只要有保存 `.brp`，走 L3′ 即精确保真。参数化是 Q 指标，不是 G 的前提。

**发布运行期如何不依赖 FreeCAD 仍满足命题**：
- 根解析器（DocSemanticsResolver）是纯 TS 静态实现，规则由开发/CI 的 FreeCAD golden 验证后固化，运行时不调用 FreeCAD；
- 单一根/成员根的“字节精确导入”不需要外部 oracle：转换器直接把源档 `.brp` 字节复制到 `assets/` 并以 `sha256` 绑定，faijs 代码只做 `cad.import_brep`；
- 组合根的世界放置/成员重复度来自静态规则（同一套经 golden 验证的规则）；
- 参数化根由发布转换器运行时的 EquivalenceGate 在 faijs/occt-wasm 同内核内对照源对象 `.brp` 现场证明（不调用 FreeCAD）。

**明确不保证 / 只能报 `source-gap` 的情况**：

| 情形 | 原因 | 处置 |
|---|---|---|
| ZIP 损坏 / `Document.xml` 不可解析 / 根无任何可读几何 | 源文件本身损坏或为空 | 记录 `source-gap:unreadable-source`，不产出错误几何 |
| `Shape` 指向的 `.brp` 成员缺失 / 0 字节 / 非法 CASCADE | 源档缺资产 | `source-gap:missing-shape-asset` / `source-gap:invalid-shape-asset` |
| 外链 `Link` 目标文件缺失、对象依赖外部文档 | 几何不在文件内 | `source-gap:missing-external-link` |
| 纯运行期 Python proxy 且无保存 Shape、无可静态重放的实现 | 无几何可保 | `source-gap:proxy-without-saved-shape`；后续可由 Python-proxy L2 重放升级 |
| 保存态与 recompute 态矛盾（如 026/078/079 一类） | 一份源档两份互斥几何 | **按保存态契约输出**；只要源 `.brp` 完整，候选根冻结即可与保存态 MATCH。若仍不等价，先检查转换器/合成语义，不能把 recompute 口径当验收 |
| 用户要求与 recompute 后几何一致 | 契约冲突 | 只能作为独立 `contract=recompute` 诊断模式，不计入 G 保证；不得同时声称两种口径都 MATCH |

**“任意 FCStd”的准确边界**：本文语境下的“任意”指上述**结构完整、保存态几何可恢复**的 FCStd。数学上无法对损坏文件或未落盘几何做几何等价保证；诚实的做法是把它们列为唯一合法非 MATCH 类别 `source-gap`，而不是把它们混进 MISMATCH。

---

## 2. 现状与问题诊断（2026-12-27 基线）

### 2.1 两个数字：名义 MATCH 率 vs 真参数化率

按 2026-12-27 归档统计（历史口径：当时记 `fixtures/library` 116 个归档目录，与当前 fixture 的 93 件不同源；**现行语料清单为 493 件 = 130+161+93+109**，v2 基线见文首状态表与 `docs/analysis/2026-12-27-parity-v2-baseline.md`）：

| 桶 | MATCH | NEAR | MISMATCH | 已归档目录数（含 `import_brep` / 纯参数化） |
|---|---:|---:|---:|---|
| bench | 130 | 0 | 0 | 130（12 / 118，纯 90.8%） |
| library | 111 | 1 | 4 | 116（95 / 21，纯 18.1%） |
| qq | 143 | 10 | 8 | 161（149 / 12，纯 7.5%） |
| library2 | 92 | 10 | 7 | 92（73 / 19，纯 20.7%） |
| **合计** | **476** | **21** | **19** | 499（329 含 import_brep / 170 纯参数化，34.1%） |

> 注：`library2` 的 17 件非 MATCH 来自上一轮 `mapping2.csv`（7 MISMATCH + 10 NEAR），尚未按 v2 重判；其状态可能随当前 HEAD 变化，不应当作最终结论。

对象级账本（499 个已归档目录，来自 `product.fai.zip` 的 `mapping.json`）：

- 登记对象 26,346 个，其中 `parametricLevel === 'L3-prime'` 7,776 个（29.5%）；
- L3′ 原因：`shape-asset` 5,855（75.3%）、`draft-array-frozen` 462、`chained-dressup fallback` 283、fillet lineage 不可解 230（109+68+53）、`extrusion-non-sketch-base` 81、`compound-missing-members` 74、`sweep-nonreplay-input` 70、`mirrored-frozen` 53 等；
- L3′ 类型：`Part::Feature` 4,119、`Part::FeaturePython` 1,477、`PartDesign::Fillet` 570、`Part::Extrusion` 186、`Part::Chamfer` 128、`Part::Fillet` 120、`PartDesign::FeatureBase` 118、`Surface::Filling` 97、`Part::Sweep` 90、`Sketcher::SketchObject` 81、`Part::Compound` 74、`PartDesign::SubShapeBinder/ShapeBinder` 111、`PartDesign::Mirrored` 53、`PartDesign::AdditivePipe` 36。

结论：**名义 92.2% 的 MATCH 里有三分之二靠冻结导入；真参数化产品约三分之一。** 用户感受到的“大量不匹配”必须同时看这两个口径，否则会误判问题只在旧口径残余 40 件（P0-3 v2 基线下为 383 件已判定中非 MATCH 307 件：NEAR 146 + MISMATCH 161，另有 92 NOT-CONVERTED / 17 NOT-RUN / 1 NO-TRUTH）。

### 2.2 四层根因（按实际贡献排序）

#### 第 1 层：FCStd 文档语义未完全吃透（最主要，既影响残余也影响参数化覆盖）

不是 ZIP/XML/`.brp` 文本解析问题（当前没有残余案例最终归因于解析失败）；是 FreeCAD 对象模型/求值语义：

- 保存态 `Shape` 快照 vs Body Tip / 重算；Body 内特征 Placement 在 FreeCAD 中常被忽略而层级 Placement 生效；
- 根对象与消费关系：`PartDesign::Body`、`App::Part/PartGroup`、`App::DocumentObjectGroup`、`Part::Compound`、`App::Link/LinkGroup`、Clone/Array 的成员与重复度；“纯容器是否作为根”仍有历史口径分歧；
- 可见性/隐藏对象/组可见成员的复合体；
- 放置与附着：特征 Placement、Body Placement、Attachment `MapMode`、`Support`、`superPlacement`、`AttachmentOffset`、`App::Link(LinkTransform=false)`、Link 共轭矩阵、无 Body 的松散 PartDesign 链以 `BaseFeature/Support` 还是文档顺序链头为基；
- 陈旧 `Body.Shape` 缓存、0 字节/空 Shape 资产、失效依赖下旧 Shape、无 Shape 的 Python proxy。

历史证据（代表提交与案例）：
- `24c88c5`：PartDesign 特征 Placement 被 FreeCAD 忽略，一次修复 **12 个 bench 回归**；
- `5fa4071`：035 无 Body 的 Pocket 基面应跟显式 `Support`（`Sketch002.Support=Pad[Face10]`），而非文档顺序链头 `Pad001`；
- `2ebf507`：漏乘 `superPlacement`（006 DatumPlane Pz=-1030 整体错位）；`Part::Plane` 作为 `DocumentObjectGroup` 可见成员时组 Shape 应包含其矩形面（051）；`App::Link` 指向 VarSet 等纯元数据对象时组类型应为 no-shape（005）；
- `2945b10`/`5c07799`：`App::Link(LinkTransform=false)` 变换语义、TwoLengths 双棱柱、Revolution Solid 门闸；
- `e2b3c4f`、`adc5adf`、`d4ad1f8`、`41ba154`、`354819d`：纯容器根口径、陈旧 Body Shape 检测、stale-body 链消费、Link 共轭 Placement、失效依赖旧 Shape 跳过；
- 036 的 A5 局部剖面系旋转轴应为世界轴反变换（`eea3ea3`）；020 最初归因 `cad.compound` 导出退化，后被 `2026-12-23-library-020-*` 推翻为 Support 融合判据 + Pocket 共面 sliver。

这一层的本质问题：**规则靠案例逐个反推，缺少一份与 FreeCAD 对齐的“文档求值规范”及 golden 校验**。

#### 第 2 层：特征翻译语义错误（局部但频繁）

- `PolarPattern/LinearPattern` 的 `Occurrences` 含恒等份、自排除原件仅限减性、dressup 原件按 `AddSubShape` 切除（`3a4f10b`、`3ff92f7`、`de8b187`）；
- Pocket `Direction` 与草图法向平行时以存储方向为准、`Reversed` 翻转（`2ebf507`）；负 `Length2` 单棱柱偏移；共面切刀 fuzzy 1e-6；ThroughAll 双向哨兵；
- Mirror/Mirrored 平面法向与 H/V 轴交换（`f8f6a32`）；`Part::Mirroring` 自身 Placement 的作用域；
- 分叉弦的轮廓拓扑判定（`2dd807d`，805633 MISMATCH→MATCH）；
- 整椭圆倾斜平面轴向补偿、轮廓负参数区间（`f5161a4`、092/093 的 `snapContourSegmentZeros`）；
- 弧方向、开放轮廓拉伸、弧度/角度约定、参考轴反转、Hole 工具“基体减孔体”、Draft Array 未融合副本等。

**共性**：语义可以静态确定，但当前没有转换期证明，错误要等整批语料对拍才暴露；修一个规则可能回归邻件。

#### 第 3 层：faijs API 与内核能力边界（决定参数化上限，并制造跨内核漂移）

- `feature-translate.ts` 的 `WHITELIST` 只有 27 个类型，而语料对象类型远多于此（既有普查 91 种）。缺口集中在：Fillet/Chamfer 边血统/TopoRef、Thickness/offset、Surface 重建、Sweep/Loft 选项与多段脊线、Sketch 约束求解兼容、多 solid/Compound 布尔语义（如 `MultiCommon` 对 Compound 操作数需静态分配成 pairwise intersect + union，`2ebf507` 已临时处理）。
- 跨内核差异实测：
  - 同一份 `PartShape250.brp`，FreeCAD 读体积 6122.582649、occt-wasm 读 6116.404161，同拓扑相对差 1.0e-3（036 Body023 的 GProp 噪声）；
  - `exportStep` 对含 B-spline/挤出面的实体不是恒等变换（055：6457.696589 → 6460.944943，rel 5e-4；同形 `exportBrep` 往返逐位一致）；
  - 布尔/挤出会产生 sliver、共面分裂、拓扑分裂（060/085/093/103；`d5fd63c` 用静态终端冻结绕开）。

所以第 3 层很少直接造成“文档语义级 MISMATCH”（因为会降级 L3′），但它导致 65.9% 的归档依赖 `import_brep`，并使“任意特征参数化且跨内核 1e-5 一致”不可实现。

#### 第 4 层：真值、判定与归档流水线（残余 MISMATCH/NEAR 的最大实际来源）

当前真值链路 `openDocument → o.Shape → exportStep → Part.read` 本身不保真：

- 051：FreeCAD 写 STEP 再自己读，B-spline 面 bbox 被撑大 2.586 mm；候选 BREP 与 FC 源对象逐位一致，判决链路给 MISMATCH，后来加顶点范围见证通道才升 MATCH；
- 瓶子造型切割 / 曲面拆分实例：`exportStep` 把 Body004 写成零高度或丢 solid，改用 `truth-in-memory` 复判后 MATCH；
- 050/072：STEP 读回失真导致 NEAR，BRP/双通道是 1e-9 级 MATCH；
- 026/078/079：保存态与 recompute 态互相矛盾（026 保存态为重叠旧布局，重算后铺开；078 重算后 Pocket 体积增大），任何候选无法同时满足两份口径；
- BUICK：真值三种口径互相矛盾（内存 BREP / 新 STEP / 旧 STEP 体积差巨大），候选与内存 BREP 逐 solid 吻合；
- 01 / TWS / 折刀ID外观设计：Python proxy 落盘快照与 execute 差异、零面积构造曲线计数、零实体壳 + Compound 轮廓差；
- 归档卫生：035/034 旧归档未随修复重生成（`cb80df4`）；bench 5 件修复后未同步直到 `ec4d042`；强制 vbbox 通道把圆缝相位误判（`f837c42`）。

**2026-12-27 旧口径 40 件非 MATCH 的分组（历史索引，详见附录 A；P0-3 v2 基线下已判定 383 件中非 MATCH 307 件 + 92 NOT-CONVERTED + 17 NOT-RUN + 1 NO-TRUTH，见文首状态表）**：

- qq 8 MISMATCH：01、百花缭乱、瓶子造型切割、曲面拆分实例、艺术瓶子纹理2、折刀ID外观设计、BUICK、TWS；
- qq 10 NEAR：侧面花纹尝试、尝试6（切除后上、后下、全下、前下）、尝试9、尝试9 (1)、充电桩外壳、三角剑吊坠、鞋模、艺术瓶子纹理、silce aprt、surface；
- library 4 MISMATCH + 1 NEAR：014、026、078、079；036；
- library2 17 件（7 MISMATCH + 10 NEAR）：007、011、059、067、073、074、089；001、008、012、035、048、057、065、081、102、105（上一轮 `mapping2.csv` 状态，待 v2 复判）。

其中按旧候选路径归为 A（真值导出失真，可修 truth）、B（Python proxy/表示差异，需 L2 重放）、C（源档真实几何差异）的分档，**在 v2 契约下必须重新验证**：只要源档保存态根 `.brp` 完整且候选按根精确冻结，C 档也可能转为 MATCH；只有“根保存态形状本身不可读/缺失”或“候选已精确引用同字节仍不等价”的才归为真正的 `source-gap / converter-defect`。

### 2.3 当前流程为什么不能保证“任意 FCStd 必 MATCH”

| 缺口 | 现象 | 后果 |
|---|---|---|
| G1 无统一真值契约 | 同一文档保存态 vs recompute 态两套几何；truth 还经过 STEP 往返 | 026/078/079、BUICK、051/036 类争议；修转换器也无法同时满足两份真值 |
| G2 根语义靠用例补丁 | `doc-roots.ts`、`attachment.ts`、codegen 里大量特例规则 | 新组合/新对象类型仍会漂移；`PartDesign feature Placement` 曾一次回归 12 件 |
| G3 参数化发射无逐对象证明 | L1/L2 默认信任手写规则，靠语料事后发现错误 | 语义错/内核漂移直接进入产物；修复以“单件补丁 + 全量复跑”为主，周期长 |
| G4 判定跨内核+跨 STEP | 真值 FreeCAD、候选 occt-wasm，且常经 STEP 序列化；`vertexBBox/geomIdentity` 见证补洞 | 真 MATCH 被判 NEAR/MISMATCH；同一 BRep 两内核 GProp 差 1e-3；阈值与见证规则本身需要审计 |
| G5 按样本硬编码覆盖 | `src/freeze-overrides.ts` 按基名 060/085/093/103 冻结 | 不能泛化到任意 FCStd，且掩盖“哪些对象经证书证明”的账本 |
| G6 归档与口径易漂移 | 归档旧产物、桶未同步、通道开关不一致 | 统计数字不可信，误导根因判断 |
| G7 文档语义无 golden 套件 | 只有零散 e2e 与特定样本测试，没有 FreeCAD root manifest 全语料对照 | 语义修复无法证明“覆盖任意组合”，只能证明单件 |

---

## 3. 目标架构

### 3.1 总体流水线

```
【开发/CI 侧（可用 FreeCAD，仅 oracle/验收，不发布）】
FCStd
  ├─► TruthContract v2 Oracle（FreeCAD，离线/CI/语料基线）
  │     openDocument(default no recompute) → RootManifest(v2) + 每根 BREP + metrics
  └─► v2 Judge（FreeCAD 同内核单进程，逐根 BRep）
        truth RootManifest/根 BRep  vs  candidate RootManifest/根 BRep
        → MATCH / NEAR / MISMATCH（只把 source-gap 排除在 MATCH 分母外）

【发布转换器运行期（用户机器，无 FreeCAD；只用本包 + faijs/occt-wasm）】
FCStd
  │
  └─► Converter（本仓，转换期静态）
        1. unpack + parse Document.xml + .brp 可读性审计（source-gap 前置）
        2. DocSemanticsResolver（纯 TS 静态规则）：推导 RootManifest 等价信息（根/消费/放置/组合）
        3. 逐对象发射候选 L1/L2 链（现有 feature-translate / codegen）
        4. EquivalenceGate（转换期，统一 faijs/occt-wasm 运行时，不依赖 FreeCAD）：
             - 对每个候选链与源对象 .brp（同 occt-wasm 内核）现场比较生成证书
             - pass → 保留参数化；fail/无证书 → 该对象静态降为 L3′ 冻结
             - 根自有 .brp 时做对象级证书；组合根靠“成员 L3′ 字节精确 + 静态语义规则”
        5. 生成 .fai.zip：model + assets + mapping（含证书/provenance/根信息）

【产物执行期（faijs 运行时，无 FreeCAD）】
.fai.zip → faijs runtime 执行 → 几何 / STEP 导出
```

### 3.2 Truth & Judge v2（仅开发/CI 验收 oracle）

1. **真值口径固定**：见 §1.2。禁止在验收链路使用 `recompute=1`；禁止用 STEP 写/读结果作为裁决几何；`exportBrep` 是唯一真值序列化。本节所有脚本（`scripts/fcstd-truth-worker.py`、`scripts/parity-judge-fc.py` 等）属于开发/CI 工具，不进入 `dist/`、不随发布包安装、不在转换器运行时被调用。
2. **逐根 BRep 产物**：`scripts/fcstd-truth-worker.py` 为每个根导出独立 `.brp` 并记录 `RootManifest`；聚合量由根的不变量按成员乘法/体积求和计算，但判定先按根配对，聚合只作辅助。
3. **判定同内核**：`scripts/parity-judge-fc.py` 在同一 `freecadcmd` 进程中读入 truth 根 `.brp` 与候选根 `.brp`，计算两侧不变量、面签名、采样距离；禁止跨进程/跨内核比较后再用见证规则升级。
4. **候选侧 BRep**：`p1-parity-run.ts`/`bench-sweep.ts`/`rebased-convert-one.ts` 除现有 STEP 外，输出每个根的候选 BRep（来自运行时 `cad.exportBrep` / `exportBrepCache()`），并记录 `rootName → artifact` 映射。纯 L3′ 根若为无变换直通，候选 artifact 可直接指向源档 `.brp` 成员并提供 `sha256`（不需要重序列化）。
5. **见证规则降级**：`geomIdentity`/`vertexBBox` 不再作为“升级 MATCH”的主要通道；若触发，记录为 `measurementAnomaly` 并进入 P0 审计清单，直到从根上消除差异来源。

### 3.3 文档语义对齐：源驱动正向设计（Source-first）+ golden conformance

**方法论修正（关键）**：此前项目主要用“样本观察 → 归纳规则 → 全量对拍”的逆向流程；这种方式作为验证有效，但作为规范来源有结构性缺陷：有限样本欠定、覆盖有偏、易过拟合（020 误归因后被推翻、PartDesign feature Placement 修 12 个 bench 回归都是例子）。**正向设计以 FreeCAD 源码为规范来源，数据/golden 只做 conformance 验证与跨版本/跨内核漂移检测。** 源码是开发期资料，不进入发布运行期（见 §0.4）。

**FreeCAD 源码规范锚点（开发期阅读；路径相对 FreeCAD 源码仓 `src/...`）**：

| 语义域 | FreeCAD 源码规范位置（示例） | 转换器对应实现 |
|---|---|---|
| 文档/属性/Shape 持久化 | `App/Document.cpp`、`App/PropertyFile.cpp`、`Mod/Part/App/PropertyTopoShape.cpp`（`Save/Restore`、`.brp`/`.Map`/Hasher）、`Mod/Part/App/TopoShape.cpp` | `src/fcstd.ts`、资产审计、L3′ provenance、element-map/edge-lineage |
| 全局 Placement | `App/GeoFeature.cpp`（`getGlobalPlacement` = group global × local Placement）、`App/GeoFeatureGroupExtension.cpp`（`globalGroupPlacement/recursiveGroupPlacement`） | `src/placement.ts`、`src/doc-roots.ts` |
| Attachment/MapMode | `Mod/Part/App/Attacher.cpp`（`eMapModeStrings`、`calculateAttachedPlacement`、`superPlacement`/offset 合成）、`Mod/Part/App/AttachExtension.cpp` | `src/attachment.ts` |
| PartDesign 特征放置/Tip/Body | `Mod/PartDesign/App/Feature.cpp`（`Placement` 标 Hidden、Shape 内重置）、`Body.cpp`（Tip/Group/Feature 顺序） | `src/doc-roots.ts`、`src/placement.ts`、`src/feature-translate.ts` |
| Link / Group / 容器 | `App/Link.cpp`（`getTransform`、`linkTransform`、element transform）、`App/GroupExtension.cpp`、`App/DocumentObjectGroup.cpp`、`App/Part.cpp` | `src/doc-roots.ts`、`src/feature-translate.ts`、`src/codegen.ts` |
| 特征算法语义 | `Mod/PartDesign/App/FeatureSketchBased.cpp`（`getProfileShape/getVerifiedFace/support placement`）、`FeatureExtrude.cpp`、`FeaturePad/Pocket.cpp`、`FeatureTransformed.cpp`（`Originals/TransformMode/getSortedOriginals`）、`FeatureMirrored.cpp`、`FeatureDressUp.cpp`（`AddSubShape`）、`FeatureFillet/Chamfer.cpp`、`FeatureLoft/Pipe/Helix/Thickness/Hole.cpp` | `src/feature-translate.ts` 对应规则；无等价 faijs API 时保持 L3′ |
| Sketch 几何/约束 | `Mod/Sketcher/...`（几何图元、约束属性、求解语义） | `src/sketch-parse.ts` / sketch 求解发射；跨内核差异由 gate 兜底 |

**正向设计流程（每个语义域复用同一流程）**：

1. **固定源码基线**：为本次设计固定 FreeCAD 源码 commit/tag（记录 `freecadSourceRef`），并与 CI 真值 FreeCAD 版本对照；版本不一致时对相关文件做语义 diff，必要时按版本分支建模。源码引用的结论写入 `docs/spec/freecad-semantics/`（每条规则带 `源文件:函数:行为摘要 @ commit`）。
2. **从源码抽取规范，而不是从语料归纳**：
   - 枚举/默认值/属性声明直接从源码取（如 `Attacher.cpp: eMapModeStrings`、`FeatureTransformed.cpp: transformModeEnums`、`ADD_PROPERTY` 声明）；
   - 对象图/求值顺序照源码算法逐步翻译为 TS 纯函数（例如 `getGlobalPlacement` 的 group×local 组合、`getSortedOriginals` 的 Body Group 顺序、`Feature.cpp` 的 Placement Hidden 语义）；
   - 算法层几何操作不照搬 C++/OCCT 实现，只提取参数语义与调用序列；能否跨内核等价由 EquivalenceGate 判定，缺 faijs API 的直接声明 L3′。
3. **源码驱动的覆盖矩阵**：用开发期脚本从源码 `ADD_PROPERTY`/enum 声明生成属性-枚举组合矩阵与合成 FCStd/fixture，覆盖“源码允许但语料未出现”的组合；避免只按 fixture 逆向补丁。
4. **Golden conformance 验证（开发/CI 期）**：FreeCAD 为每个语料与合成文档输出同 schema 的 root manifest（不含机器路径），测试逐字段比对；golden 的结论只固化为 `src/` 的纯 TS 规则和测试 fixtures，发布转换器运行时**不调用 FreeCAD**、不读取 FreeCAD 安装目录。合成文档由脚本生成，至少覆盖：
   - 每种 Attachment MapMode + 有无 `support`/`superPlacement`/`AttachmentOffset`；
   - Link 的 `LinkTransform`、scale、rotation、element count；
   - Body 内 feature Placement 非恒等 vs Body Placement；
   - DocumentObjectGroup 含 visible/hidden/Part::Plane/Link/VarSet/嵌套 Group；
   - Compound/Clone/Array 重复引用与 MultiFuse/MultiCommon 单操作数；
   - 空 Shape / 0 字节 Shape / 外链缺失（source-gap 路径）。
5. **偏差归因**：源码模型与 golden 不一致时，按 `source-version / FreeCAD bug / saved-vs-recompute / OCCT-or-kernel / 我们的解析 bug` 归类；更新规范与回归 fixture，不直接凭结果补丁。
6. **规则可追溯**：`src/doc-semantics/` 每条规则带 `sourceRef`（文件/函数/@源码 commit/版本适用范围），无来源的临时规则必须标 `empirical` 并在 P1 清零或转正。

在现有 `src/doc-roots.ts`、`src/placement.ts`、`src/attachment.ts`、`src/codegen.ts` 基础上沉淀可验证的 **DocSemanticsResolver**：

- 输入：`FcstdDocument`（对象、类型、属性、Placement、Support、Attachment、Group/OutList/InList 结构）。
- 输出：静态 `RootResolution`：`roots[]`（每个根的来源对象、组合方式、成员列表及重复度、世界放置、是否可由单一 `.brp` 直接承载）。
- 规范条目至少覆盖：
  - 根对象判定：Body（Tip 结果 + 消费 Body 内特征）、松散 PartDesign 链（显式 BaseFeature/Support 优先，文档顺序仅兜底）、`Part::Cut/Fusion/MultiFuse/Common`、`Part::Feature`、`FeaturePython/Part2DObjectPython`、Group/Container/Link/Clone/Array、Compound/ShapeBinder；
  - placement 合成：对象自身 Placement、Body placement、特征 Placement 是否生效、Attachment MapMode/Support/superPlacement/AttachmentOffset、Link `LinkTransform` true/false/共轭、brp 内嵌 Location 与文档 Placement 的去重；
  - 可见性与隐藏；同一对象被多处引用时的重复度；
  - 草图/基准/无限几何/结构对象的排除与 0-solid 根（surface/sketch2d）通道。
- 任何未覆盖的 `TypeId`/属性组合在静态解析器中必须输出 `unresolved-root:<type>` 而不是猜一个根；由 P2 的保守策略（根级 L3′ 或 `source-gap`）兜底，并在 census 中暴露缺口。

### 3.4 根级几何保真（G 的默认路径）

**发射规则**：

| 根类别 | 默认做法 | 说明 |
|---|---|---|
| 单一对象根、有自身 `.brp` | L3′：`cad.import_brep({asset})` + 精确世界放置/model 位置 | 资产字节 = 源成员字节（sha256 绑定）；无变换直通时作为精确字节级保真 |
| 根是 Body/Tip 等累积结果 | L3′ 使用该根对象保存的 `.brp`（FCStd 对 Body/Tip 有保存 Shape） | 不导出链内中间特征；中间对象账本标 `consumed-by-frozen-root`，不再单独发射/不进入终端 |
| 根是 Group/Container/Compound/Link 组合，无自有 `.brp` | 按 DocSemanticsResolver 的成员列表、重复度、Placement 用子对象 L3′ 资产精确组合 | 成员重复必须按 FreeCAD 口径（如 Link 产生重复实例）；组合语义的正确性在开发/CI 由 FreeCAD golden 验证，运行时靠“成员 `.brp` 字节精确 + 静态组合规则”保证；不要求根有单一 `.brp` |
| 根是 2D/草图/曲面（0 solid） | 仍需按 `kind` 输出对应 L3′ 资产/轮廓，并走 surface/sketch2d v2 通道 | 不把 0 solid 当空文档 |
| 根是纯 source-gap（无任何可读 Shape） | 不输出伪造几何；mapping 记 `source-gap:<code>` 与原因 | 唯一允许非 MATCH 类别；统计单列，不算 converter failure |

**关键点**：在参数化证书门通过之前，根级 L3′ 是“默认安全输出”。这意味着新出现任何未知特征类型都不会产生 MISMATCH，只会降低 Q；G 不再依赖特性白名单与内核正确性。

### 3.5 转换期等价证书门（EquivalenceGate）

**定位**：把当前仅用于 `src/rebuild/` 少数 L2 tier 的 rehearsal 机制（`src/rebuild/emit-rehearsal.ts`，体积+质心 1e-6 门）推广成所有 L1/L2 发射的统一硬门。

**执行时机与依赖（明确回答“运行时还是开发时”）**：在 `convertFcstdFile` 的 codegen 之后、容器组装之前，即**发布转换器处理任意输入 FCStd 时的转换期本地计算**；全部在一个独立 faijs/occt-wasm 运行时内完成，**不调用 FreeCAD、不依赖任何预计算语料证书**。产物代码中不出现运行期 try/catch 或条件回退。开发/CI 阶段仅用 FreeCAD oracle 验证“gate 判 pass 的对象在 v2 judge 中确实 MATCH”（`gate_false_pass = 0`），验证结果用于校准 `GATE_TOL` 与敏感类名单，而不是在发布时查表。

**对象级流程**：

1. 对每个有候选发射链（`GenObjectResult.calls`）的对象 `o`：
2. 将其候选链连同依赖（已判定 pass 的依赖用其参数化结果；fail 的依赖已替换为 L3′ 导入）在**隔离的 faijs 运行时**执行，得到一个候选形状句柄；
3. 在**同一个 faijs/occt-wasm 运行时**加载 `o` 的源档保存 `.brp`（`cad.import_brep` 或 runtime asset loader），读取为参考形状；
4. 按对象 kind 比较：
   - **solid**：`solids` 数量相等 + `dVol/dArea/dBBox/dCOM` 相对误差 ≤ `GATE_TOL`（建议初值 1e-8；以 P3 校准，只能收紧，不能为凑通过而放宽），并可叠加面签名配对/表面采样距离；
   - **surface/sketch2d/annotation**：按长度/面积/bbox/顶点范围/拓扑计数/采样距离与参考比较；
   - **exact 快速路径**：候选链仅为单个 `cad.import_brep` 且资产 sha256 与源对象 `.brp` 相同、无额外变换 → 直接 pass（`exact-brep`）。
5. 通过：写入 `EquivalenceCertificate`，对象保留 `native`/`rebuilt`；
   失败：在转换期**静态替换**该对象的发射为 `shapeAssetCall(o, sourceBrp)`（L3′，登记四元组 + `gateFallback` 原因）；若该对象没有保存 `.brp`（如纯中间特征），则它只作为冻结根的中间产物被 `consumed-by-frozen-root` 消化；若它是根且无 `.brp`，归 `source-gap:no-saved-shape`。
6. 失败原因写回 `mapping.json`（结构化 metrics + reason token），用于 Q 改进队列，不产生 `blocked`。

**根级门**（发布转换器运行时，同 occt-wasm 内核，不依赖 FreeCAD）：
- 根为单一 L3′/参数化对象：对象级证书即根证书；
- 根为组合且自身没有保存 `.brp`：运行时不做“与 FreeCAD truth 根形状对比”，而是保证每个成员按 L3′ 字节精确导入（带 sha256 绑定）并严格套用 DocSemanticsResolver 的成员/重复度/Placement 组合规则；组合语义的正确性由开发/CI 的 RootManifest golden 与 v2 judge 全量回归负责验证。若某成员缺 `.brp` 且无法静态生成等价几何，则该根记 `source-gap:root-without-shape-source`；
- 根自身有保存 `.brp` 但被拆成参数化/组合链：对象级 gate 必须按源根 `.brp` 对照通过，且不是跨内核敏感类；否则冻结该根。

**跨内核敏感几何策略**：
- 证书门证明的是 faijs/occt-wasm 内核内“候选输出 ≈ 源 `.brp` 的 occt-wasm 读取”。
- 若对象几何属于已知跨内核 GProp 敏感类（静态扫描 `.brp` 面类型：含 B-spline/自由曲面、fillet/chamfer 的非解析曲面；或先前 corpus 实验显示 GProp 差异 >1e-5 相对），即使门内通过，也默认 **不** 以参数化形式发货，必须走 L3′ 根冻结（除非离线跨内核证书证明该类几何在 FreeCAD 与 occt-wasm 读同一 BRep 的差异在判据内）。
- 这样保证 v2 judge 不会因跨内核噪声把已认证参数化对象判成 NEAR/MISMATCH；Q 指标承认这类对象不适合参数化，不计入“可修复失败”。

**性能与缓存（发布运行时本地）**：
- 每个对象级 gate 需一次 faijs 执行；可在**用户本机**按 `(sourceBrpSha256, candidateSourceHash, faijsVersion, occtWasmVersion, gateVersion)` 做可选磁盘缓存；缓存不是随包分发的语料证书表，不作为正确性依据（缓存命中时仍校验版本三元组；对任意新输入文件默认现场计算）。
- 单文件 gate 成本目标：不超过当前转换时间 2×（现有 300 样本 3–4 min 量级）；超时对象直接视为 fail 走 L3′（静态确定性，不是运行期重试）。

### 3.6 参数化质量层与 L3′ 认证

- `src/l3-prime.ts` 的四元组认证保留并扩展：
  - 原四元组 `{asset, sha256, l1Attempt, l2Attempt, apiChecked}` 是“准入”事实，不声明几何正确性；
  - 新增可选 `sourceShapeMember`（源档成员名）、`gateOutcome`（`exact` / `gate-fail` / `cross-kernel-sensitive` / `no-candidate`）、`gateMetrics`；与 `EquivalenceCertificate` 互相对应。
- `src/freeze-overrides.ts` 按样本名硬编码冻结在 P3 完成后删除或只保留为迁移期兼容开关（默认关闭）；其功能由自动 gate 取代。
- `parametricLevel` 定义保持：只有门通过的 `translated` 对象标 `native`/`rebuilt`；否则标 `L3-prime`（或 `datum`/`preserved-only`/`python-baked` 等既有类别）。
- 参数化率报告拆成：
  - `certified-native`（L1 且 gate pass）、`certified-rebuilt`（L2 且 gate pass）、`L3-prime`（含 gate fallback 原因）、`source-gap`；
  - 产品级同时报告“纯参数化产品”（无任何 L3′/gap）与“含冻结产品”，避免混合产品被一个标签吞掉。

### 3.7 数据模型与产物

在保持 faijs 容器既有格式兼容（未定义字段 reader 忽略）的前提下，扩展 `mapping.json`（发布转换器运行时生成）与 truth 产物（开发/CI oracle 生成，不发布）：
- 下方第一个 JSON 是**发布运行时**产出的 `mapping.json` 片段：`equivalence` 证书与 `provenance` 是转换器现场算出来落盘的；
- 第二个 JSON 是**开发/CI oracle** 产出的 truth manifest，仅用于验收与归档复核，不进入 `dist/`、不被转换器运行时读取。

```jsonc
// mapping.json（片段，示意）
{
  "contractVersion": 2,
  "source": { "fileName": "035.FCStd", "sha256": "..." },
  "roots": [
    { "name": "Group", "type": "App::DocumentObjectGroup", "role": "composite",
      "members": [{ "name": "Pocket", "count": 1 }], "emission": "L3-prime" }
  ],
  "objects": [
    {
      "name": "Pocket",
      "type": "PartDesign::Pocket",
      "disposition": "translated",
      "parametricLevel": "L3-prime",
      "reason": "shape-asset: pocket Direction gate-fail",
      "artifacts": ["assets/PartShape42.brp"],
      "provenance": { "asset": "assets/PartShape42.brp", "sha256": "...",
        "l1Attempt": "...", "l2Attempt": "...", "apiChecked": "...",
        "gateOutcome": "gate-fail", "gateMetrics": { "dVol": 1.2e-4, "reason": "vol>tol" } },
      "equivalence": null
    },
    {
      "name": "Pad001",
      "type": "PartDesign::Pad",
      "disposition": "translated",
      "parametricLevel": "native",
      "artifacts": [],
      "equivalence": {
        "verdict": "pass", "gateVersion": "1", "sourceBrpSha256": "...",
        "faijsVersion": "0.54.1", "occtWasmVersion": "5.29.0",
        "metrics": { "dVol": 3.1e-12, "dArea": 1.1e-12, "dBBox": 0, "dCOM": 0,
                     "solidsEqual": true, "facesEqual": true },
        "crossKernelSensitive": false
      }
    }
  ]
}
```

**Truth manifest（开发/CI oracle 产物，每文件一行 JSONL + 每根 `.brp` 文件；不随发布物运行）**：

```jsonc
{
  "file": "035.FCStd", "contractVersion": 2, "freecadVersion": "1.1.x",
  "rootPolicy": "open-no-recompute", "kind": "solid",
  "sourceSha256": "...",
  "roots": [
    { "name": "Pocket", "type": "PartDesign::Pocket",
      "sourceShapeMember": "PartShape42.brp", "shapeSha256": "...",
      "inv": { "volume": 122.8385596, "area": 251.55, "bbox": [/*...*/],
               "com": [/*...*/], "solids": 17, "faces": 0, "edges": 0 },
      "brp": "roots/035/0.brp" }
  ],
  "aggregate": { "volume": 122.8385596, "solids": 17, "...": "..." }
}
```

> 字段名最终以实现为准；关键约束是：truth 与 candidate 都按 `roots[]` 对齐，且每根有可独立读取的 BRep 与 hash。

### 3.8 指标定义

| 指标 | 定义 | 初始值（2026-12-27） | 目标 |
|---|---|---:|---|
| `guaranteed_match_rate` | 在源档可恢复集合（排除 `source-gap`）中 v2 判定 MATCH 的比例 | 按 v2 重算 | 100% |
| `parametric_file_rate` | 归档中无任何 `cad.import_brep` 的产品比例 | 170/499 = 34.1% | 按 P4 逐族提升 |
| `parametric_object_rate` | `native`（及 `rebuilt`）对象数 / 已登记几何对象数 | 需按 P3 重算（原 L3′ 29.5%） | 逐族提升 |
| `gate_coverage_rate` | 所有 `translated` 对象中带有效证书的比例 | 未统计（仅 L2 tier 有） | 100%（硬门） |
| `gate_false_pass` | 证书 pass 但 v2 judge 非 MATCH（排除测量异常） | 0 | 0（阻断发布） |
| `source_gap_rate` | 显式 `source-gap` 文件 / 语料 | 待统计 | 单列，不混入失败 |
| `unproven_param_emissions` | 产物中无证书的 L1/L2 调用点 | 待由静态检查统计 | 0 |

---

## 4. 实施工作包（P0–P5）

### 4.1 总览与顺序

| 阶段 | 名称 | 核心产出 | 依赖 | 粗估（人日） |
|---|---|---|---|---:|
| **P0** | 真值与判定 v2（开发/CI oracle） | TruthContract v2、逐根 BREP、同内核判定、全量 v2 基线分类 | 无 | 3–5 |
| **P1** | 文档语义对齐（golden → TS 静态规则） | RootManifest schema、DocSemanticsResolver、golden 语料/合成套件 | P0 | 5–8 |
| **P2** | 根级几何保真（发布运行时） | 默认根级 L3′ 发射与组合规则、source-gap 分类、v2 全量 MATCH（可恢复文件） | P1 | 5–8 |
| **P3** | 转换期等价证书门（发布运行时，faijs/occt-wasm） | `EquivalenceGate`、全 L1/L2 接入、删除按样本覆盖、mapping/CI 集成 | P2 | 6–10 |
| **P4** | 参数化覆盖与上游能力 | 逐特性族升级 + 上游 API 请求落地 | P3 | 持续（每族 2–5） |
| **P5** | CI、归档、度量治理 + 无 FreeCAD 发布边界 | 全量门禁、归档契约、指标体系、无 FreeCAD 冒烟与静态边界门 | P0 起可并行，P3 收口 | 3–5 |

> 顺序原则：**先修裁判和真值（P0，仅开发/CI），再修文档语义（P1，FreeCAD golden 固化 TS 规则），再以根级保真直接拿到 G 保证（P2，纯发布运行时），最后用转换期证书门把参数化变成“可证明的优化”（P3，发布运行时内 faijs/occt-wasm，不调 FreeCAD）并开始提升 Q（P4）。** 不允许在 P0–P2 完成前继续用旧 STEP/见证口径追单个样本的 MATCH；不允许 P3 前继续扩充按样本 `freeze-overrides`。**P0/P1 的任何 FreeCAD 产物都不得成为发布转换器的运行时依赖。**
>
> **执行顺序说明（2026-12-28）**：实际落地已把 P0 工具链/P0-3 全量基线、P2-3 纯 L3′ 直通、P3 证书门模块/接入/清退 `freeze-overrides` 提前完成（3a/3b 定向验证通过），P1-2/P2-1、P1-1/P1-4、P3 验收证据与 P5 尚未完成。剩余工作的现行排期以文首「当前状态与后续任务计划」N1–N8 为准。

### 4.2 P0 — 真值与判定契约 v2（开发/CI oracle）

**目标**：让“MATCH/MISMATCH”的定义唯一、几何保真、可复核；消灭判决链路假阴性。**本阶段全部工作属于开发/CI 验收工具（`scripts/`，不进入发布包），发布转换器不调用 FreeCAD。**

**工作项**：

- **P0-1 Truth worker v2**（`scripts/fcstd-truth-worker.py`、`scripts/p1-truth-pipeline.ts`）
  - 默认对每个根输出独立 `.brp` + `RootManifest`（含 `sourceShapeMember`、`shapeSha256`、`inv`、`placement`、成员/重复度）；
  - 继续保留可选的 aggregate `exportBrep`/`exportStep` 供历史对比，但真理源以逐根 `.brp` 为准；
  - 记录 `freecadVersion`、`contractVersion`、`rootPolicy`（`open-no-recompute`）、`sourceSha256`；`FAIJS_TRUTH_RECOMPUTE=1` 仅写 `diagnostic:true`，禁止进入验收；
  - 处理 0 字节/缺失 `.brp`、空文档、annotation-only、surface/sketch2d 等 kind 的 RootManifest。
- **P0-2 Judge v2**（`scripts/parity-judge-fc.py`、`scripts/p1-parity-judge.ts`、新增 `scripts/parity-v2.mjs` 或扩展驱动）
  - 候选侧在 runtime 导出每根 BRep（`cad.exportBrep`/`exportBrepCache()`）；驱动传 `TRUTH_ROOT_BRP` 与 `CAND_ROOT_BRP` 列表；
  - 单进程同内核比较：先根清单，后逐根几何；输出 `roots[]` 明细、`measurementAnomaly` 诊断；
  - STEP 通道标 `legacy/export-only`，默认不参与 verdict；`geomIdentity/vertexBBox` 只记录不升级；
  - 输出 schema 增加 `contractVersion:2`、`truthDigest`、`candidateDigest`、`judgeVersion`。
- **P0-3 全量 v2 基线（已完成，2026-12-28；禁止批量重跑，允许单件修正与账本更新）**
  - 实际语料清单 493 件（`out/p0-3-all.txt`）；报告 `docs/analysis/2026-12-27-parity-v2-baseline.md`（与代码同提交）；结果：truth ok 491、converted 401、ran 384、judged 383 = MATCH 76 / NEAR 146 / MISMATCH 161，另有 NOT-CONVERTED 92（TIMEOUT 300s ×91 + codegen failed ×1）、NOT-RUN 17、NO-TRUTH 1、SOURCE-GAP 0。
  - 基线采集于 HEAD `7add82f`（早于 P3-1 `d7742a6` 与清退 `6095862`）；**禁止批量重跑 P0-3**，单件/小批修正复跑允许并同步更新账本；已知遗留：`truth/summary.json` 计数不一致已由 N1 补账修复（ok=491/fail=2/stepOk=489）；`library/101.FCStd`、`library2/048.FCStd` 的 gateSummary 桶和违背 `certified+fallback+internal===targets` 不变量，转 N5。旧“复核非 MATCH 40 件”的表述已由本基线取代。
  - 后续归因/修复计划见文首「当前状态与后续任务计划」N1–N8。

**验收**：

- 051/036 类由 STEP 读写/跨内核 GProp 造成的非 MATCH 不再出现在 v2 verdict 中（除非是真实几何/真实 source-defect）；
- 026/078/079 在保存态契约下可判定；若候选逐根引用保存态 `.brp` 仍不等价，必须给出逐根差异证据并归因；
- 每个 verdict 自带足量审计信息，可由任意机器用相对路径复现；
- 所有旧脚本（`p1-parity-judge.ts` 等）默认走 v2；显式 `--contract v1` 仅用于历史复现。

### 4.3 P1 — 文档语义对齐（FreeCAD 源码正向规范 + golden conformance；发布侧为纯 TS resolver）

**目标**：以 FreeCAD 源码为规范来源正向设计 DocSemanticsResolver（而非从样本逆向归纳），再用开发/CI 的 FreeCAD golden 在“根/消费/放置/组合”上 100% 验证；FreeCAD 仅用于生成/更新 golden 与验证，发布转换器 `src/` 中只保留纯 TS 静态规则，不调用 FreeCAD、不读取 FreeCAD 安装目录、不把 golden 当运行时查表。

**工作项**：

- **P1-0 源码规范基线与可追溯映射**
  - 固定 `freecadSourceRef`（源码仓 commit/tag）并与 CI oracle FreeCAD 版本核对；把 §3.3 表中的语义域逐一写成 `docs/spec/freecad-semantics/*.md`（规则 + 源文件/函数/行为摘要 + 版本适用范围）；
  - 在 TS resolver 规则上增加 `sourceRef` 元数据；任何临时/经验规则标 `empirical`，纳入清零清单。
- **P1-1 统一 schema 与 FreeCAD manifest 导出（golden，仅开发/CI）**
  - 在 `scripts/fcstd-truth-worker.py` 增加 `--dump-manifest` 能力（或 worker 内固定输出）：
    - 根列表、类型、源 `Shape file` 成员名（由驱动读 `Document.xml` 补充）、shape hash、Placement/世界变换、组合成员及重复度；
    - 可选文档图摘要：对有 Shape 的对象输出 `{name,type,hasShape,shapeMember,inListTypes,visible}`，用于对齐消费关系（不含无关大字段）。
  - 定义 TypeScript 侧 `RootManifestV2`/`DocSemanticsModel` 类型（`src/doc-semantics.ts` 或扩展现有 `src/doc-roots.ts`）。
- **P1-2 DocSemanticsResolver 按源码抽取与规范化**
  - 把 `doc-roots.ts`、`placement.ts`、`attachment.ts`、`codegen.ts` 中散落的根/消费/放置/组规则收拢为可单测的 resolver，并逐条对照 §3.3 的源码规范重写（源码为规范，现有实现/测试为待验证对象）：
    1. 特征 Placement 与 Body Placement：Body 内特征 Placement 不参与世界变换（源码 `PartDesign/App/Feature.cpp` 将 Placement 标 Hidden + Shape 内重置）；Body-less 松散链放置来源（`FeatureSketchBased.cpp` 的 support placement 规则）；
    2. Attachment：`MapMode` 旋转 + `Support` 放置 + `superPlacement` + `AttachmentOffset` 的合成顺序（`Mod/Part/App/Attacher.cpp`）；
    3. `App::Link`：`LinkTransform=true/false`、scale/rotation/element count、共轭矩阵、指向纯元数据（VarSet 等）时的 no-shape 判定（`App/Link.cpp`）；
    4. 容器/组：`DocumentObjectGroup` 的运行时 Shape=可见成员复合体（含可见 `Part::Plane` 矩形面；纯草图/隐藏成员排除）；`App::Part/PartGroup/LinkGroup` 纯容器口径与 truth 侧一致；嵌套组与重复实例（`App/Part.cpp`、`GroupExtension.cpp`、`DocumentObjectGroup.cpp`）；
    5. 根选择：Body Tip、被 Link/Binder/Boolean 消费的根边界、无 Shape 对象不消费、Datum/无限几何排除（`Body.cpp` 等）；
    6. Compound/MultiFuse/MultiCommon 的单操作数、多 solid、重复成员语义。
  - 任何无法静态判定的组合输出 `unresolved:<feature>` 并保留原始证据，不用猜的默认规则。
- **P1-3 源码驱动覆盖矩阵 + Golden conformance 套件**
  - 开发期脚本从源码 `ADD_PROPERTY`/enum/默认值声明生成属性-枚举组合矩阵（如 `PartDesign/App` 下数百个属性声明、`eMapModeStrings`、`transformModeEnums`），覆盖“源码允许但语料未出现”的组合；
  - `src/doc-semantics.test.ts`（或分文件）读取语料 manifest 与合成 manifest，逐项断言；
  - 合成文档生成脚本（放 `scripts/` 或 `src/__fixtures__/`，不依赖 FreeCAD 即可构造 Document.xml/brp，或由仓库现有 fixture 工具生成）覆盖 §3.3 列出的组合矩阵；每个合成文档入 `fixtures/`（体积可控）；
  - FreeCAD 侧 golden 由离线/CI 生成并作为快照；升级 FreeCAD 版本触发全量重生成与差异审阅。
- **P1-4 现有特例规则迁移/清理**
  - 将 `2ebf507` 等已落地特例改写成 resolver 中带 `sourceRef` 的命名规则并补测试；
  - 删除不再需要的重复逻辑，避免 `codegen.ts` 与 resolver 判断不一致。

**验收**：

- 每条 resolver 规则有 `sourceRef` 或明确 `empirical` 标记；`empirical` 规则清零（或逐条有 golden 证据并转入源码规范）；
- 语料 493 件 + 合成套件的 `R_c(d)` 与 `R_t(d)` 根清单**逐字段一致**（`freecadVersion` / `freecadSourceRef` 写入报告；`R_t` 由开发/CI 的 FreeCAD golden 生成）；
- 现有 e2e/vitest 全绿，零回归；
- 报告列出所有 `unresolved` 组合（应为 0，或给出对应 `source-gap`/保守策略）；
- **发布边界**：`src/` 与 `dist/` 不引入 FreeCAD 调用；在没有任何 FreeCAD 的环境运行 `doc-semantics` 测试与转换 CLI 冒烟通过（golden 仅作为静态 fixture 读取）。

### 4.4 P2 — 根级几何保真（G 的保证路径）

**目标**：在任何特性族翻译/参数化覆盖之前，先把“根级 L3′ 精确发射 + 根集合对齐”做对，使所有可恢复文件达到 MATCH。

**工作项**：

- **P2-1 根发射器**
  - 在 `codegen.ts`/`feature-translate.ts` 引入根导向的发射：
    - 对每个根 `r`，优先使用源 `.brp` 的 L3′ 绑定（`shapeAssetCall`），保留 `sourceShapeMember`；
    - 若根由多个成员组合（Group/Compound/Link/Clone 等），按 P1 resolver 输出的成员/重复度/Placement 递归发射成员 L3′ 并组合；
    - 中间对象的处理：若其最终只服务于一个冻结根，则标记 `consumed-by-frozen-root`（不生成终端，不报 gap）；若其自身是 root 或独立终端，按自身规则处理。
  - 根级 `rootVars` 写入 mapping/产物运行时（供 judge 按根配对）。
- **P2-2 L3′ 认证与资产扩展**
  - `src/l3-prime.ts`：provenance 增加 `sourceShapeMember`、`rootRole`、`gateOutcome`（先为 `no-candidate`/`exact` 占位）；保持旧四元组校验不放松；
  - `src/build-fai-zip.ts`/`convert.ts`：资产复制只复制真实引用到的根/成员 `.brp`（去重），sha256 对真实字节计算；
  - 处理纯容器/Group 根的复合输出：若某些成员没有 `.brp`（如草图/可见 Part::Plane），按 P1 语义生成等价面/线框发射或 `source-gap` 记录。
- **P2-3 候选 BRep 导出**
  - 扩展 `scripts/rebased-convert-one.ts`/`bench-sweep.ts`/`p1-parity-run.ts`：记录并导出每根候选 BRep（或 L3′ 直通时的源成员引用），与 truth manifest 根名配对；
  - 对大文件/多根文件设置每根产物大小与超时保护；失败落成显式行，不静默丢。
- **P2-4 Source-gap 审计**
  - 在转换最前置增加 `.brp` 可读性静态审计（已有 `brepAssetLooksLoadable`/`countBrepTopology` 类函数可复用/扩展）：缺失、0 字节、非法 CASCADE、空拓扑、外链缺失；
  - 写 `source-gap:<code>` 到 mapping，不生成伪造几何；报告与统计单列。

**验收**：

- v2 语料判定：所有无 `source-gap` 的样本 MATCH（包括 library2 17 件重新验证；若存在非 MATCH，必须有逐根差异证据并归入 `converter-defect` 或 `kernel-drift` 修复清单）；
- 现有 130 bench、93 library、161 qq、109 library2（合计 493）全部生成 v2 归档并校验 provenance/shape hash；
- 删除或关闭依赖样本名的终端冻结后，060/085/093/103 由 P2 根级 L3′ 自然 MATCH（不是靠 override）。

### 4.5 P3 — 转换期等价证书门（EquivalenceGate；发布转换器运行时，不依赖 FreeCAD）

**目标**：让所有 L1/L2 发射可证明；失败时自动静态降级，从此不再需要按案例手工冻结或事后补丁。**gate 在发布转换器处理任意输入 FCStd 时现场运行于 faijs/occt-wasm 同内核；不调用 FreeCAD、不查预置/语料预计算证书表；FreeCAD 只在开发/CI 用于校准阈值与验证 `gate_false_pass = 0`。**

**工作项**：

- **P3-1 通用 gate 模块**（新 `src/equivalence-gate.ts`，从 `src/rebuild/emit-rehearsal.ts` 抽取可复用运行时执行/比较基础设施）
  - API 草案：
    ```ts
    export interface GateInput {
      objectName: string;
      type: string;
      calls: CadCall[];
      sourceBrpBytes?: Uint8Array;   // 对象保存态 Shape .brp（若有）
      sourceShapeRef?: string;       // L3′ 源成员名
      kind: 'solid' | 'surface' | 'sketch2d' | 'annotation';
      dependencyBindings: Map<string, GateBinding>;
    }
    export type GateBinding =
      | { kind: 'param'; shape: RuntimeShapeHandle; certificate: EquivalenceCertificate }
      | { kind: 'frozen'; shape: RuntimeShapeHandle; asset: string };
    export interface GateResult {
      verdict: 'pass' | 'fail' | 'no-candidate';
      reason?: string;
      certificate?: EquivalenceCertificate;
      metrics?: GateMetrics;
    }
    export async function gateObjectChain(input: GateInput): Promise<GateResult>;
    ```
  - 运行时隔离：每个 gate 使用独立 runtime（或可重用但隔离的 OCCT 堆），超时硬杀；输入/输出 shape 句柄不跨 runtime；
  - 比较实现：
    - 在 faijs runtime 内加载源 `.brp` 为参考形状；
    - solid：`getVolume/getSurfaceArea/getBoundingBox/getCenterOfMass/getSubShapes('SOLID')` 等；拓扑/面签名/采样按需；
    - surface/sketch2d：长度、面积、bbox、中心、边/面计数、顶点采样；
    - exact 快速路径：单个无变换 `import_brep` 且 sha256 等于源成员 → 默认 pass(exact)，无需执行比较；
  - 校验 `GATE_TOL`：先以 1e-8 相对误差 + solids 相等立项，P3 校准期在 bench 130 上验证 coverage 与零 false-pass；只允许收紧，不允许放宽到“能过就行”。
- **P3-2 接入转换流水线**
  - `convert.ts` 在 codegen 之后按拓扑序对所有 `GenObjectResult` 执行 gate（含根级 gate）；
  - gate fail/no-candidate：
    - 对象自身有保存 `.brp` → 替换为 `shapeAssetCall` + L3′ provenance（`gateOutcome: 'gate-fail'|'no-candidate'`），记录 metrics；
    - 无保存 `.brp` 且被冻结根消费 → `consumed-by-frozen-root`；否则 `source-gap:no-saved-shape`；
  - 保持转换期确定性：同一输入与版本输出一致（缓存只作为加速，不改变判定）。
- **P3-3 清退按样本覆盖**
  - 移除 `src/freeze-overrides.ts`（或保留读取旧 mapping 的兼容开关默认关）；迁移测试与归档；
  - 重新生成 060/085/093/103：预期 gate 对跨内核敏感对象/失败链自动给出同等的 L3′ 冻结，得到同样 MATCH；
  - 新增静态断言（`npm test` 与 purity gate）：产物中每个 `translated` 对象必须有 `equivalence.verdict === 'pass'`；否则测试失败。
- **P3-4 指标与账本**
  - `src/parametric-purity.ts`/census 脚本接入新口径：按 `native`（gate pass）、`rebuilt`（gate pass）、`L3-prime`（`gateOutcome` 细分）、`source-gap` 统计；
  - 报告对象级 gate 失败原因 Top-N（供 P4 排序）。

**验收**：

- `unproven_param_emissions = 0`（全语料静态检查通过）；
- `gate_false_pass = 0`：所有证书 pass 的对象在 v2 judge 中无几何级 MISMATCH（若出现跨内核测量噪声，归入敏感类策略并改为 L3′，不得放宽 judge）；
- 删除 `freeze-overrides` 后库语料仍全部 MATCH；现有单测/e2e 全绿；
- gate 成本达标（单文件转换时间不超过基线 2×，单对象超时可配置并统一走 L3′）；
- **发布边界**：gate 全程在 `dist/`/用户机 faijs+occt-wasm 中运行，不调用 FreeCAD、不读取 `scripts/`；在无 FreeCAD 环境对含 L1/L2 发射的样本执行转换，证书正常写入 `mapping.json`。

> **当前验收状态（2026-12-28）**：P3 代码已完成，但上述验收尚未闭合：`unproven=0` 仅覆盖 401 件已转换产物；`gate_false_pass` 未见按证书对象的审计结论（285 件含证书产物仅 23 MATCH / 146 NEAR / 116 MISMATCH）；门成本未实测；删除 `freeze-overrides` 后的库语料全部 MATCH 尚未达到（仅 3a/3b 8 件定向验证通过）；另有 2 件产物 gateSummary 桶和违背不变量。详见文首状态表与 N4/N5。

### 4.6 P4 — 参数化覆盖与上游能力

**目标**：在 G 已达 100% 后，用 gate 作为安全网逐族提升 Q；升级失败自动回退 L3′，不再造成 G 回归。

**排序依据**：当前 L3′ 对象/原因分布（§2.1）与覆盖件数，按“影响面 × 语义可确定性 × faijs 能力就绪度”排：

| 梯队 | 对象族 | 现状（对象数/原因） | 主要工作 | 验收 |
|---|---|---|---|---|
| T1 | Fillet/Chamfer（`PartDesign` + `Part`） | 约 818；边血统不可解析 | 边血统/TopoRef 选择器：静态映射至 faijs 边选择器/稳定 ID；分阶段接 gate | 每批升级对象 gate pass 且 v2 judge MATCH 零退化；参数化率按对象/件双口径记录 |
| T2 | Sweep/Loft/Extrusion/Helix | 约 379（Part::Extrusion 186、Sweep 90、Loft 家族等） | 截面/脊线/选项映射、非草图基材、`Part::FeaturePython/Part2DObjectPython` 截面；补齐 `Part::Extrusion` 多段/方向语义 | 同上 |
| T3 | Pattern/Mirrored/MultiTransform/Draft Array | 约 462+57+53 等 | 阵列语义（份数/相位/自排除/dressup AddSubShape）、Link/Body 重复实例 | 同上 |
| T4 | Bindings/Compound/Container/FeatureBase | 约 300+ | ShapeBinder/SubShapeBinder/Compound 成员语义、FeatureBase 累积链 | 同上 |
| T5 | Surface/Thickness/Filling | 约 170 | 曲面重建、offset/thickness 上游 capability | 同上 |
| T6 | FeaturePython / 纯 Shape 载体 | 约 5,400（Part::Feature 4,119 + FeaturePython 1,477） | 抽样 L1 可行性；几何规整者 L2 解析重建（prism/revolute/pocket/stacked/turned-nut/step-union 等现有 tier 已具备 gate 先例）；其余保持 L3′ | 预期命中率低，按族评估，不设硬指标 |

**上游（faijs / occt-wasm）能力请求清单**（只影响 Q，不阻塞 G）：
1. 边/面稳定选择器与 lineage API（Fillet/Chamfer/TopoRef）；
2. Thickness/offset/加厚语义；
3. Sweep/Loft 选项面（多段脊线、transition、引导线、固/壳模式）；
4. 布尔确定性选项（fuzzy/glue/split 策略、共面/退化片处理）与可复现拓扑；
5. BREP 导出/读入保真与 GProp 跨构建一致性（含 `optimalBoundingBox` 与 B-spline 参数域）；
6. Sketch 约束求解器与 faijs/FreeCAD 约束语义对齐（planegcs 回归修复不应以 shim 长期存在）；
7. Python-proxy 常用几何算法（BooleanFragments、Slice、CompoundFilter、Connect 等）的静态 L2 重放原语（对应 `docs/plans/2026-12-23-python-proxy-l2-replay-plan.md`）。

**验收**：每个特性族提交包含：从 FreeCAD 源码提取的参数/语义规范（带 `sourceRef`）→ 映射/解析规则 + gate 覆盖 + 新归档样本 + 全语料 v2 零退化报告 + Q 指标变化表。无源码依据、仅从单个样本逆向出来的特判规则不得合入（临时 `empirical` 规则需显式登记并在后续转正或清零）。

### 4.7 P5 — CI、归档、度量治理与无 FreeCAD 发布边界

**目标**：把 G 保证变成持续可验证的门禁，并保证发布双向转换器不依赖 FreeCAD，而非一次性整理。

**工作项**：

- **P5-1 归档契约**
  - 每个归档 `mapping.json` 写入 `contractVersion`、`source.sha256`、`truthDigest/roots`、`converterVersion/commit`、`faijsVersion`、`occtWasmVersion`、`judgeVersion`；
  - 只有 v2 判为 MATCH 的样本才能进入 `MATCH` 桶；`source-gap` 单独桶/清单，不混入 NEAR/MISMATCH；
  - 禁止手工改名迁移；由脚本重新生成 → 复判 → 原子迁移并更新 `mapping*.csv`。
- **P5-2 本地/CI 门禁**
  - 单测：`doc-semantics` golden、gate 单元与隔离运行时测试、mapping schema 校验；
  - PR 门禁（成本可控）：`bench` 130 件 v2 全量 + 关键回归样本（P0-3 v2 非 MATCH 代表样本 + 每次修复新增的代表样本）+ 静态 `unproven_param_emissions === 0`；
  - 夜间/手动全量：四桶 493 件 v2 全量（分片并行；作为独立 CI 门禁运行，不复用/不覆盖 P0-3 既有账本），产出 `parity-v2.jsonl` + 差异归因报告；任一非 `source-gap` 非 MATCH 或 `gate_false_pass` 阻断；
  - CI 中固定安装与 truth manifest 一致的 FreeCAD 版本（沿用现有 conda-forge 稳定版流程）；`judgeVersion` 不一致时拒绝采信历史结果；**CI 的 FreeCAD 仅属于测试基础设施，不进入发布包**；
  - 现有 `scripts/roundtrip-pass.txt` 的 faijs→fcstd roundtrip 门禁保持独立，不混用；新门禁单独命名（如 `scripts/fcstd-parity-gate.mjs` / CI job `fcstd-parity-v2`）。
- **P5-3 指标看板（文本报告即可）**
  - 每次全量输出：`guaranteed_match_rate`、`parametric_file_rate`、`parametric_object_rate`、`gate_coverage_rate`、`gate_false_pass`、`unproven_param_emissions`、`source_gap_rate`、L3′ 原因 Top-10；
  - 报告随归档归档/提交，便于回溯。
- **P5-4 发布边界门（无 FreeCAD）**
  - 静态边界检查：扫描 `src/` 的构建产物与 `package.json#files`，禁止发布代码出现 FreeCAD 可执行路径/进程调用/`freecadcmd` 安装目录探测；`scripts/` 明确排除在发布包外；
  - 无 FreeCAD 冒烟：在 PATH 移除 FreeCAD 且 `FREECADCMD=/nonexistent` 的环境中，分别运行 `faijs-freecad-convert`（至少一个含 L3′ 与一个含 gate pass 参数化样本）和 `faijs-freecad-to-fcstd`（一个已有 `.fai.zip` 样本）并校验产物；
  - 双向检查：反向 `to-fcstd` 同样不得调用 FreeCAD；其产物用 faijs/occt-wasm 回读自检；
  - 若历史仓库中 `scripts/` 的 FreeCAD 依赖被 `dist` 间接 import，CI 必须失败。

**验收**：

- 任一新提交若造成 v2 非 `source-gap` 非 MATCH、gate 未覆盖发射、或归档契约字段缺失，CI 失败；
- 发布边界门通过：静态无 FreeCAD 调用；无 FreeCAD 环境下双向 CLI 冒烟成功；
- 任意历史提交可用相同契约版本复现相同 verdict（确定性）。

---

## 5. 关键接口、算法与判定表

### 5.1 RootManifest / Truth schema（v2）

```jsonc
{
  "contractVersion": 2,
  "freecadVersion": "1.1.3",
  "rootPolicy": "open-no-recompute",
  "file": "相对语料根的路径",
  "sourceSha256": "64-hex",
  "kind": "solid | surface | sketch2d | annotation | empty",
  "roots": [
    {
      "name": "RootObjectName",
      "type": "PartDesign::Body | ...",
      "sourceShapeMember": "PartShape12.brp | null",
      "shapeSha256": "对根 exportBrep 文本/字节的 sha256",
      "placement": [/* 可选 16 元素行主序矩阵或 p+q */],
      "composite": {
        "memberNames": ["A", "B"],
        "multiplicity": { "A": 1, "B": 2 },
        "memberTransforms": { "B": [/*...*/] }
      },
      "inv": {
        "volume": 0.0, "area": 0.0, "length": 0.0,
        "bbox": [0, 0, 0, 0, 0, 0], "com": [0, 0, 0],
        "solids": 0, "shells": 0, "faces": 0, "wires": 0, "edges": 0, "vertices": 0
      },
      "brp": "相对 truth 目录的根 BREP 路径"
    }
  ],
  "aggregate": { /* 可选：由 roots 汇总的兼容字段 */ },
  "diagnostic": false
}
```

**硬约束**：
- `sourceShapeMember` 为空的根（容器/组/组合）必须带 `composite`；否则判 `source-gap:root-without-shape-source`。
- 根集合按名称排序后比较，防止顺序造成假差异；同一根内成员 multiplicity 必须精确匹配。

### 5.2 候选产物与根映射

- 运行时导出：`ExecutionResult` 的 `outputs/terminals` 与 `rootVars` 对齐；每个根变量导出候选 BRep（或 L3′ 源字节引用）；一个根一个 artifact。
- mapping 新增顶层 `roots[]`：
  ```jsonc
  {
    "name": "Group",
    "type": "App::DocumentObjectGroup",
    "emission": "l3-prime | parametric | composite",
    "variable": "Group",
    "members": [{ "name": "Pocket", "count": 1 }],
    "artifact": "roots/Group.cand.brp",
    "sourceRoot": { "name": "Group", "shapeSha256": "..." }
  }
  ```
- judge 配对规则：优先按 root `name`；名缺失时按 `(type, order)` 但在报告中标 `unmatched-root-name`。禁止只比总和。

### 5.3 EquivalenceCertificate 与 mapping 扩展

**生成时点与依赖**：证书由**发布转换器在转换期现场生成**并写入 `mapping.json`；运行在转换器自己的 faijs/occt-wasm 运行时内，不调用 FreeCAD、不依赖 `scripts/`、不读取按语料预置的证书表。可选的本机缓存仅按内容+版本 hash 复用，可随时删除。开发/CI 的 FreeCAD v2 judge **不写证书**，只用来验证证书正确性（`gate_false_pass=0`）。

```jsonc
{
  "verdict": "pass | fail",
  "gateVersion": "1",
  "kind": "solid | surface | sketch2d | annotation",
  "sourceShapeMember": "PartShape12.brp",
  "sourceBrpSha256": "64-hex",
  "faijsVersion": "0.54.1",
  "occtWasmVersion": "5.29.0",
  "metrics": {
    "dVol": 1e-12, "dArea": 2e-13, "dBBox": 0, "dCOM": 1e-14,
    "solidsSource": 1, "solidsCandidate": 1,
    "facesSource": 10, "facesCandidate": 10,
    "surfaceSampleMaxDist": 0
  },
  "crossKernelSensitive": false,
  "reason": "pass-exact | pass-metrics | vol>tol | runtime-error | no-source-brp"
}
```

- 对象级 `equivalence` 字段非空当且仅当 `parametricLevel ∈ {native, rebuilt}` 且 `disposition === 'translated'`；
- L3′ provenance 保留四元组并追加 `gateOutcome`、`gateMetricsSummary`、`sourceShapeMember`；旧校验函数 `isL3PrimeCertified` 仅扩展不放松；
- 读取旧 mapping 的消费者忽略新增字段；`mapping.json` 的 schema 版本字段写入 `contractVersion:2`，旧归档在迁移时按 v2 重新生成。

### 5.4 Gate 算法（伪代码）

```ts
async function gateObjectChain(input: GateInput): Promise<GateResult> {
  if (!input.calls.length) return { verdict: 'no-candidate' };
  // exact 快速路径：无变换直通导入
  if (isSingleDirectImport(input.calls) && input.sourceBrpBytes &&
      assetSha256(input.calls[0]) === sha256(input.sourceBrpBytes) &&
      !needsPlacementOverride(input)) {
    return { verdict: 'pass', certificate: exactCert(input) };
  }
  if (!input.sourceBrpBytes) {
    return { verdict: 'fail', reason: 'no-source-brp' };
  }
  const rt = await createIsolatedRuntime(); // 与运行时相同 faijs/occt-wasm 版本
  try {
    const ref = await rt.importBrepBytes(input.sourceBrpBytes); // 同内核读源 .brp
    const out = await rt.executeCalls(input.calls, input.dependencyBindings);
    if (out.failed) return { verdict: 'fail', reason: `runtime:${out.error}` };
    const cand = out.shape;
    const m = compareShapes(cand, ref, input.kind); // 体积/面积/bbox/com/solids/采样
    const crossKernelSensitive = scanBrepSurfaceSensitivity(input.sourceBrpBytes);
    if (!m.withinGateTol) {
      return { verdict: 'fail', reason: `metrics:${m.firstExceeded}`, metrics: m, certificate: failCert(m, crossKernelSensitive) };
    }
    return { verdict: crossKernelSensitive ? 'fail' : 'pass',
             reason: crossKernelSensitive ? 'cross-kernel-sensitive' : 'pass-metrics',
             certificate: makeCert(m, crossKernelSensitive) };
  } finally {
    await rt.dispose();
  }
}
```

**gate 的数值口径（初始，P3 校准）**：
- solid：`|ΔV|/max(|V|,1e-12) ≤ 1e-8`、`|ΔA|/A ≤ 1e-8`、bbox 各分量 `≤ 1e-8*scale`、COM `≤1e-8*scale`、`solids` 相等；可附加面签名配对与表面采样距离（`≤1e-6*scale`）；
- surface/sketch2d：`|ΔA|/A`、`|ΔL|/L`、bbox/中心、拓扑计数或点采样达标；无体积项；
- 任意一项超限 → fail → L3′；**不允许 gate 通过后由 judge 发现 MISMATCH**（`gate_false_pass` 是发布阻断级缺陷）。

### 5.5 根发射决策表

| 条件 | 发射/处置 | mapping/ledger |
|---|---|---|
| 根有可读保存 `.brp`，未被参数化证书替换 | 根级 L3′（`cad.import_brep` + 世界放置/组合） | `disposition: translated`, `parametricLevel: L3-prime`, `gateOutcome: no-candidate/exact` |
| 根无自有 `.brp`，resolver 给出完整 composite（成员均有可读 `.brp`/可生成面线） | 按成员递归 L3′ + 精确组合 | 根 `emission: composite`；成员各自记账 |
| 根无自有 `.brp`，composite 中成员也无可读 Shape | `source-gap:root-without-shape-source` | 单列，不伪造几何 |
| 候选链 gate pass 且非跨内核敏感 | 保留 L1/L2 参数化发射 | `equivalence.verdict: pass` |
| 候选链 gate fail/跨内核敏感 | 转换期静态降为 L3′（若有源 `.brp`），否则上游被冻结根消化或 source-gap | `gateOutcome: gate-fail/cross-kernel-sensitive` + metrics |
| 对象是被冻结根消费的中间特征 | 不单独发射终端；只保留账本备注（保留其 JSON mapping 记录） | `reason: consumed-by-frozen-root`（`preserved-only` 或等价非 gap 类） |
| 结构/基准/草图/注释等非建模对象 | 维持既有 preservation 口径 | 不计入 G 的根 |

### 5.6 `source-gap` 原因码表

| code | 触发条件 |
|---|---|
| `unreadable-source` | ZIP 无法解包、缺/坏 `Document.xml` |
| `missing-shape-asset` | `Shape file=` 指向成员不在 ZIP |
| `empty-shape-asset` | `.brp` 为 0 字节 |
| `invalid-shape-asset` | `.brp` 无 CASCADE 头/无拓扑记录/无法读取 |
| `missing-external-link` | Link 目标为外部文件且文件不在容器 |
| `proxy-without-saved-shape` | Python proxy 无保存 Shape 且无可静态重放的定义 |
| `root-without-shape-source` | 根无自身 `.brp`，且 resolver 无法从成员得到等价组合 |
| `no-geometry` | 对象确无任何几何（annotation-only/空文档按既有口径处理，不算 gap 除非应输出几何却无） |

---

## 6. 验收矩阵与验证方式

### 6.1 阶段门

| 阶段 | 必须通过的验收 | 阻断条件 |
|---|---|---|
| P0 | v2 truth/judge 在全部 493 件跑通；同一 truth/candidate 可复现；STEP 不参与 verdict；契约/版本写入产物；P0 工具全部在 `scripts/`，不进 `dist/` | 仍存在依赖 STEP 或见证规则才能判 MATCH 的正式验收；或发布代码引用 FreeCAD |
| P1 | RootManifest 静态解析与 FreeCAD golden 在语料 + 合成套件 100% 一致；未决组合为 0 或有明确保守处置；golden 仅作为静态 fixture 读取，发布运行时零 FreeCAD | 任一已知组合不一致；或 `src/` 调用 FreeCAD / 运行时查 FreeCAD golden 表 |
| P2 | 所有无 `source-gap` 文件 v2 MATCH；`source-gap` 清单有证据；旧归档全部按 v2 重生成 | 任一可恢复文件非 MATCH；按样本名冻结仍生效 |
| P3 | 全部 `translated` 对象有证书（转换期现场计算）；`unproven_param_emissions=0`；`freeze-overrides` 已删除/禁用；`gate_false_pass=0`；全语料零回归；无 FreeCAD 环境可运行 gate | 出现未证明的 L1/L2 发射或 gate false pass；或 gate 依赖 FreeCAD/预置语料证书 |
| P4 | 每族升级 gate 覆盖与 v2 零退化；Q 指标按对象/件双口径上升 | 为了参数化率放宽门/判据 |
| P5 | 本地/CI 门禁与归档契约生效；夜间全量报告可复现；发布边界门（静态扫描 + 无 FreeCAD 双向冒烟）通过 | 归档字段缺失、桶手工迁移、版本不一致；或发布包依赖 FreeCAD |

**当前各阶段门状态（2026-12-28，证据见文首状态表）**：P0 未过（92 超时/1 codegen 未分类、17 NOT-RUN 未归因、truth summary 计数不一致、基线采集于 `7add82f`）；P1/P2/P4/P5 未过或未开始；P3 代码已完成但阶段门未过（全语料 census、`gate_false_pass` 审计、门成本 ≤2×、2 件账本不变量违规均未闭合）。

### 6.2 最终 Definition of Done（G 目标）

1. **功能**：对任意结构完整、保存态可恢复的 FCStd，转换产物在 TruthContract v2 下判定 MATCH；无 `converter-defect`/`kernel-drift`/`truth-contract` 类未决项；`source-gap` 是唯一非 MATCH 类别，且每个 gap 有可复现证据（缺失/坏资产/外链等）。
2. **可证明性**：产物中所有非 L3′ 几何发射都带有效 `EquivalenceCertificate`；静态检查保证不存在无证书 L1/L2；无按样本名硬编码冻结（`freeze-overrides.ts` 清退）。
3. **数据面**：四桶 493 件全量 v2 报告：`guaranteed_match_rate = 100%`（以可恢复文件为分母），`source_gap_rate` 单列，`gate_false_pass = 0`，`unproven_param_emissions = 0`；指标与归档在仓库中可复核。
4. **回归面**：单测/e2e/vitest、lint、typecheck、build、pack 全绿；faijs→fcstd roundtrip 门禁不退化（与 fcstd→faijs 门禁分开）。
5. **发布边界（原始需求）**：`npm pack` 产物不含 `scripts/` 与任何 FreeCAD 依赖；在无 FreeCAD 环境中 `faijs-freecad-convert` 与 `faijs-freecad-to-fcstd` 均能运行并完成转换；`dist/` 静态扫描无 FreeCAD 调用；P0/P1/P5 的 FreeCAD oracle 仅存在于开发/CI 侧。
6. **Q 指标**：至少给出当前严格参数化基线，并完成首批梯队（建议 P4-T1/T2 中先做一项）的可验证提升记录。

### 6.3 验证命令示例（仓库相对路径，环境变量占位）

**A. 开发/CI 验收（可用 FreeCAD 作为 oracle；不属于发布运行时）**

```powershell
# 1) 生成 v2 truth（按语料清单；scripts/fcstd-truth-worker.py 需要 FreeCAD）
node node_modules/tsx/dist/cli.mjs scripts/p1-truth-pipeline.ts `
  --only <语料清单.txt> --corpus <语料根> --out out/truth-v2 `
  --contract v2

# 2) 生成候选与根 BRep（发布转换器路径，本身不调用 FreeCAD）
node node_modules/tsx/dist/cli.mjs scripts/p1-parity-run.ts `
  --only <语料清单.txt> --corpus <语料根> --out out/cand-v2

# 3) v2 逐根同内核判定（仅在开发/CI 用 FreeCAD oracle）
node node_modules/tsx/dist/cli.mjs scripts/p1-parity-judge.ts `
  --truth out/truth-v2 --run out/cand-v2 --out out/parity-v2.jsonl `
  --contract v2

# 4) 单件回归（示例；发布转换器路径）
node node_modules/tsx/dist/cli.mjs scripts/rebased-convert-one.ts <file.FCStd> <stem> out/one
```

**B. 发布边界冒烟（强制无 FreeCAD 环境）**

```powershell
# 模拟无 FreeCAD：清空 PATH 中的 FreeCAD 项并置无效 FREECADCMD
$env:FREECADCMD = '<nonexistent>'
$env:PATH = '<仅保留 node/npm 所需路径>'
node dist/cli.js <file.FCStd> out/smoke-fcstd
node dist/to-fcstd/cli.js <sample.fai.zip> out/smoke-fcstd-roundtrip
# 校验：命令成功、产物存在、mapping.json 含 equivalence/provenance、
# 且 stdout/stderr 无 FreeCAD 调用错误（静态扫描另行在 CI 执行）
```

（具体参数名随 P0 实现定稿；A 的 v2 验收只认契约与逐根 BRep 结果；B 是原始部署约束的强制门。）

### 6.4 测试套件分层

| 层级 | 内容 | 运行时 |
|---|---|---|
| L0 单元 | `doc-semantics` 规则单测；gate `compareShapes`/证书 schema；mapping 校验；source-gap 分类 | vitest，无 FreeCAD 依赖或仅读 golden |
| L1 合成 conformance | 合成 FCStd + FreeCAD golden RootManifest（golden 离线生成后作为 fixture）；Attachment/Link/Group/Body/占位矩阵 | CI build-and-test（FreeCAD 仅生成/更新 golden 时使用；测试只读 fixture） |
| L2 单件 e2e | 既有关键样本每修一件加回归；新增 026/051/096/060/085/093/103 等回归锚 | vitest + FreeCAD（可用 skip 保护；CI 验收用） |
| L3 语料门禁 | PR：bench 130 + 回归样本；夜间/手动：四桶 493 全量 v2（独立 CI 门禁，不复用/覆盖 P0-3 既有账本） | CI parity job（分片；FreeCAD 仅 oracle） |
| **L4 发布边界（无 FreeCAD）** | 发布包静态扫描（`dist/` 无 FreeCAD 调用/进程 spawn）；无 FreeCAD 环境 `faijs-freecad-convert` 与 `faijs-freecad-to-fcstd` 冒烟；`npm pack` 内容审计（无 `scripts/`） | CI 普通 node 容器（不安装 FreeCAD） |

---

## 7. 风险、红线与回滚

### 7.1 不可违反的红线（与 AGENTS/政策对齐）

- **禁止运行期尝试/兜底**：gate 在转换期完成；产物里不得出现条件回退、try/catch 探测、运行期再试。
- **发布运行期零 FreeCAD（原始需求）**：发布物 `dist/`、CLI 与 faijs 产物执行链路不得调用/安装/探测 FreeCAD；`scripts/` 的 FreeCAD truth/judge/golden 仅为开发/CI oracle。P0/P1 的 FreeCAD 结论只能固化为 TS 规则/静态 fixture，不得成为运行时查询或依赖。
- **L3′ 是合法终点，不是 `blocked`**：不得把“缺少参数化能力”写成拒发状态；`source-gap` 只在几何资产缺失/不可读时使用。
- **不为凑 MATCH 修改候选或放宽判据**：评审必须区分 `converter-defect`、`kernel-drift`、`truth-contract`、`source-defect`；判据变更必须全量重基线并附审计报告。
- **L3′ 认证不放松**：四元组 + 资产 sha256 绑定保持；新增证书字段不得绕过旧校验。
- **归档迁移必须重生成 + 复判**：禁止手工改桶/只改 mapping。
- **文档与代码同一次提交**：每个阶段的实现与对应 `docs/analysis` 报告合并提交，遵循仓库提交/双远端推送规则。

### 7.2 风险清单

| 风险 | 影响 | 缓解 |
|---|---|---|
| FreeCAD 版本漂移 | truth manifest / root 口径变化 | manifest 写入 `freecadVersion`；CI 固定版本；升级触发全量重生成与 diff 审阅 |
| 跨内核 GProp/布尔差异 | 证书 pass 但 v2 judge 非 MATCH（`gate_false_pass`） | 证书在 occt-wasm 内核内做；跨内核敏感几何类默认 L3′；judge 同内核；`gate_false_pass` 阻断发布 |
| gate 计算成本/内存 | 转换时间变长，8GB 机器并发 OOM | 独立 runtime 串行/限量并发；对象级缓存（版本三元组绑定）；超时对象确定性走 L3′；Census 只在必要对象跑 |
| 文档语义 resolver 未覆盖组合 | 新文件根错/丢件 | 合成矩阵 + `unresolved` 显式输出 + 根级保守 L3′/source-gap；禁止默认猜测 |
| 归档/判据迁移撕裂 | 新旧数字不可比 | 旧归档全部 v2 重生成；保留 v1 仅作历史复现；报告标明 `contractVersion` |
| 参数化率被冻结掩盖或虚高 | 质量指标失真 | 双口径（件/对象）+ 原因分布；`native/rebuilt` 必须有证书；报告 L3′ 原因 Top-N |
| 上游 faijs API 变更 | 证书/内核行为漂移 | 证书记录 `faijsVersion/occtWasmVersion`；升级依赖时全量重跑 gate 与 v2 judge；版本不一致的缓存失效 |
| **开发期/运行期边界泄漏** | 转换器无意依赖 FreeCAD 或 `scripts/` 产物，用户无 FreeCAD 环境失败 | 构建后静态扫描 `dist/` 与依赖图；`package.json#files` 排除 `scripts/`；无 FreeCAD 环境双向冒烟为发布阻断门；代码评审禁止 `src/` 引用 `scripts/` |
| 无法保证的源档 | 用户期待“全部文件 100% MATCH” | 文档明确 `source-gap` 边界与证据；UI/报告中如实呈现，不伪报 |

### 7.3 回滚策略

- P0/P1/P2/P3 各阶段独立提交，旧行为通过 `--contract v1` / 特性开关保留一个版本周期（仅调试用途，不作为验收口径）；
- gate 若出现系统性 false-pass：立即关闭参数化替换，全量退回根级 L3′（G 仍保持 100%），再修 gate；这保证回滚不牺牲几何正确性；
- 判据/归档迁移失败：以归档 contractVersion 回退到上一份全量 v2 报告并重建，不手工改桶。

---

## 8. 里程碑与工作分解（汇总）

| 里程碑 | 交付物 | 完成判定 |
|---|---|---|
| M0（P0 完成） | TruthContract v2、逐根 truth/judge（开发/CI oracle）、全量 v2 基线报告 | v2 全量可跑、STEP 退出验收、旧口径残余 40 件完成重新归因（P0-3 v2 已判定 383 件：MATCH 76 / NEAR 146 / MISMATCH 161，另有 92 NOT-CONVERTED、17 NOT-RUN、1 NO-TRUTH 待分类）；FreeCAD 工具仅在 `scripts/`。**当前未过**（见文首状态表） |
| M1（P1 完成） | RootManifest schema、纯 TS DocSemanticsResolver、合成 golden 套件（FreeCAD 仅生成 golden） | 根清单语料+合成 100% 一致；未决=0；无 FreeCAD 环境单测/CLI 通过 |
| M2（P2 完成） | 根级 L3′ 发射/组合、source-gap 分类、v2 归档（发布转换器路径） | 可恢复文件 100% MATCH；`freeze-overrides` 不再必需 |
| M3（P3 完成） | EquivalenceGate（发布运行时，faijs/occt-wasm）全量接入、证书账本、静态断言、清退按样本覆盖 | `gate_coverage=100%`、`unproven=0`、`gate_false_pass=0`；无 FreeCAD 环境证书记录正常 |
| M4（P4 起步） | T1/T2 首个特性族升级 + 上游 capability 清单落地排期 | Q 指标上升且 G 零退化 |
| M5（P5 收口） | CI/夜间全量门禁、归档契约、指标报告、发布边界门（静态 + 无 FreeCAD 双向冒烟） | 新提交持续满足 Guaranteed-Match DoD；`npm pack` 产物无 FreeCAD 依赖 |

**粗估**：P0–P3 合计约 19–31 人日（不含大规模参数化提升）；P4 按特性族滚动；P5 3–5 人日可并行介入。

**当前里程碑完成情况（2026-12-28）**：M0 未过（工具与基线已完成，92 超时/17 NOT-RUN 未归因、truth summary 计数不一致）；M1 未开始（P1 仅 P1-0/P1-3）；M2 未完成（仅 P2-3 直通，根集合不等 136 件）；M3 未过（P3 代码完成、验收证据缺）；M4/M5 未开始。后续任务排期见文首「当前状态与后续任务计划」N1–N8。

---

## 附录 A：2026-12-27 旧口径 40 件非 MATCH 的 v2 前归因索引（历史，已由 P0-3 v2 基线取代）

> 下列为 2026-12-27 归档/历史调查的既有归因，保留作历史参照；现行 v2 基线为 493 件：truth ok 491、converted 401、ran 384、judged 383 = MATCH 76 / NEAR 146 / MISMATCH 161，另有 NOT-CONVERTED 92（TIMEOUT 300s ×91 + codegen failed ×1）、NOT-RUN 17、NO-TRUTH 1、SOURCE-GAP 0（见 `docs/analysis/2026-12-27-parity-v2-baseline.md` 与文首状态表）。不得直接把旧 A/B/C 标签当最终结论。

| 桶 | 件 | 旧判定 | 旧归因类别 | v2 处理方向 |
|---|---|---|---|---|
| qq | 01 | MISMATCH | Python proxy 快照/重算差（BooleanFragments） | 保存态根冻结验证；B 类待 proxy L2 重放 |
| qq | 百花缭乱 | MISMATCH | 源档保存态/参数态几何差异 | 保存态根冻结应与 truth 保存态一致；若不等价查根语义/资产 |
| qq | 瓶子造型切割 | MISMATCH | truth exportStep 写零高度；内存口径 MATCH | P0 改逐根 BREP 后应转 MATCH |
| qq | 曲面拆分实例 | MISMATCH | truth exportStep 丢 solid + ShapeBinder 快照差 | P0/P2 保存态根冻结验证 |
| qq | 艺术瓶子纹理2 | MISMATCH | 面集差（旧称源档差异） | 保存态根冻结验证；确认是否 `source-gap` 或根语义 |
| qq | 折刀ID外观设计 | MISMATCH | 零实体壳 + Compound 轮廓差（表示/拓扑） | 表面/草图通道 + 根组合语义；非 solid 计数口径复核 |
| qq | BUICK | MISMATCH | truth 三口径互相矛盾 + 根聚合重叠双计 | P0 逐根 BREP 后重判；候选无缺陷 |
| qq | TWS | MISMATCH | 零面积构造曲线拓扑计数（BREP 几何 2.8e-14） | P0 surface 通道/零面积曲线口径复核 |
| qq | NEAR 10 件 | NEAR | 阈值边缘/收敛/测量差 | P0 同内核 BRep 后重判；保留为 kernel-drift 清单 |
| library | 014 | MISMATCH | truth 含 DocumentObjectGroup 根；候选 STEP 丢 6 solid | P0/P1 容器根语义 + v2 BREP 通道 |
| library | 026 / 078 / 079 | MISMATCH | 保存态 vs recompute 自相矛盾 | 保存态契约 + 根级冻结重判 |
| library | 036 | NEAR | 跨内核 fillet GProp 噪声（2.29e-5） | 归为 kernel-sensitive，根级 L3′ MVP 后按 v2 处理 |
| library2 | 007/011/059/067/073/074/089 | MISMATCH | 上一轮未归档，待 v2 重判 | P0/P2 重跑；060/085/093/103 已验证静态终端冻结可 MATCH |
| library2 | 001/008/012/035/048/057/065/081/102/105 | NEAR | 上一轮未归档，待 v2 重判 | 同上 |

## 附录 B：历史不匹配→MATCH 修复手段归类（用于评审参照）

| 类别 | 代表提交/文档 | 修复机制 | 可扩展性 |
|---|---|---|---|
| 真值/判决口径 | `d4ad1f8`、`3ff92f7`、`f5161a4`、`f837c42`；051/050/072/瓶子切割/曲面拆分等文档 | truth-in-memory、BREP 真值、顶点范围/geomIdentity 见证、双通道 | 中→高；本方案将其正规化为 v2 契约（见证降级为诊断） |
| 文档语义 | `24c88c5`、`5fa4071`、`2ebf507`、`2945b10`、`5c07799`、`e2b3c4f`、`adc5adf`、`d4ad1f8`、`41ba154`、`354819d` | PartDesign feature Placement、Support 基面、superPlacement、Link 变换、容器根/消费、stale Body | 只有沉淀到 P1 resolver + golden 才可扩展 |
| 特征语义 | `de8b187`、`3a4f10b`、`3ff92f7`、`2dd807d`、`2ebf507`、`f5161a4`、`6ff5e8a`、`c130468`、`f8f6a32`、`3a723ae`、`8f4236e` | dressup Originals AddSubShape、pattern 份数/自排除、Pocket Direction、branch chord、椭圆轴向、负 Length2、Mirror 法向、Hole 工具等 | 中；P3 后由 gate 保证不错误发货 |
| API/内核适配 | `8788491`、`db194e9`、`c25a7dd`、`3a4f10b`、092/093 修复、`d5fd63c` | planegcs shim、pocket-prism 稳定、极阵列、轮廓负区间、静态终端冻结 | 低（按样本/版本补丁）→ 由 P3 统一门替代 |
| 归档治理 | `ec4d042`、`cb80df4`、`06fff23`、`f837c42` | 重新归档、桶同步、同判据复判 | 高；纳入 P5 归档契约 |

## 附录 C：上游能力请求（供 `../faijs`/occt-wasm 排期）

1. `fillet/chamfer` 稳定边/面选择器与 lineage API（静态选择器证明）；
2. `thickness/offset` 实体与壳语义；
3. `sweep/loft` 选项补充（多段脊线、transition、引导线、solid/surface 模式）；
4. 布尔运算确定性选项（fuzzy/glue/split 与共面/退化片策略）及跨版本可复现性；
5. `exportBrep/importBrep` 保真与跨构建 GProp 一致性（含未裁剪 B-spline 面 boundingBox）；
6. Sketch/planegcs 约束语义与 FreeCAD 对齐，逐步移除兼容 shim；
7. Python-proxy 静态重放原语（`BooleanFragments`/`Slice`/`CompoundFilter`/`Connect` 等，见 `docs/plans/2026-12-23-python-proxy-l2-replay-plan.md`）。

---

## 附录 D：与既有文档的关系

| 文档 | 本文关系 |
|---|---|
| `docs/plans/2026-12-18-full-fcstd-conversion-plan.md` | 继承 §11 的 L1/L2/L3′ 政策与最终目标；本文新增 TruthContract v2、RootManifest、EquivalenceGate 与 CI 口径 |
| `docs/plans/2026-12-24-full-parametric-investigation-plan.md` | 继承其“参数化率与覆盖分开度量”的结论；本文把参数化从“手写规则信任”升级为“转换期证书门” |
| `docs/plans/2026-12-23-python-proxy-l2-replay-plan.md` | 作为 P4-T6/上游能力清单的输入；不再阻塞 G 保证 |
| `docs/analysis/2026-12-25-current-status-and-next-steps.md` | 本文修正其“407 件全部 MATCH 不可达”为“旧候选/旧真值口径下的可达性判断”；v2 下以 `source-gap` 为唯一合法非 MATCH，其余重新验证 |
| `docs/analysis/2026-12-27-*` | 作为 P0 现状诊断的证据来源；v2 基线报告将逐条复核其结论 |
- **账本原地更新（2026-12-28）**：不再保留“全量旧快照”口径；N9–N12 各定向闭环结果已直接合并回 `out/fcstd-parity-v2-full2/run/rows.jsonl` / `parity-v2.jsonl` 并重算 summary（493/493 converted+ran+MATCH）；`library2/059` 已用现行代码补跑真实样本 MATCH（worst=0，5 roots，ledger 139=l3Prime107+native16）。
