# P0-3 全量 v2 基线（2026-12-27）

> **已被 2026-12-28 全量重生成取代（现行口径）**：用户批准一次全量重生成，新基线见 `docs/analysis/2026-12-28-parity-v2-full-rerun.md` 与 `out/fcstd-parity-v2-full/`：493 件 converted 470、ran 447、judged 446 = MATCH 373 / NEAR 25 / MISMATCH 48（G 83.6% / 75.7%），gateSummary 470/470 合法、archive 契约 470/470 通过。本文件仅保留为 P0-3 历史基线记录。
>
> **基线采集说明（2026-12-28）**：本报告为 P0-3 全量 v2 基线的初始采集记录，采集于 HEAD `7add82f`（2026-12-28 凌晨，早于 P3-1 `d7742a6` 与清退 `6095862`）。**禁止批量重跑 P0-3**；后续单件/小批修正复跑允许，账本（本报告数字与 `out/p0-3/`）随修复随时更新并注明采集版本。
>
> **已知账本差异**：① ~~`out/p0-3/truth/summary.json` 记 ok=489，与 `truth.jsonl` 的 491 不一致~~ → **已修（N1，2026-12-28）**：根因是 `p1-truth-pipeline.ts` 只在本次进程内累加计数且把 `rec.ok && rec.step?.ok` 混作 ok（2 件 `ok:true` 但无 STEP 导出的 diagnostic 行 `library2/107.FCStd`、`library2/108.FCStd` 被算作 fail，resume 跳过的行也不计数）。现增 `--recount-only` 从 `truth.jsonl` 重算 summary，并给失败行补 `contractVersion:2`；不重跑 FreeCAD，重算结果 ok=491 / fail=2 / stepOk=489 / stepMissing=2 / rows=493，与 `truth.jsonl` 一致；② `library/101.FCStd`（targets 16 / fallback 16 / internal 11）与 `library2/048.FCStd`（8 / 8 / 6）的 gateSummary 桶和 ≠ targets，违反 `checkGateLedgerInvariants` 声明的不变量（转 N5 修复）；③ 采集期间工作树含另一开发者未提交改动，`library2/` 已在 `7add82f` 干净 worktree 重跑并入，其余桶在改动前完成。

口径：TruthContract v2（`--contract v2` 归一化修复后重跑，逐根 `.brp` + `shapeSha256` 齐备）；候选为 HEAD 工作树（含 P3 fail-closed 证书门与 P2-3 纯 L3′ 直通）；v2 judge 无 witness 升级。

## 分桶总表

| 桶 | 样本 | truth ok | 转换成功 | 运行出根 | MATCH | NEAR | MISMATCH | SOURCE-GAP | NOT-CONVERTED | NO-TRUTH | NOT-RUN | NO-CAND-ROOTS |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| bench | 130 | 130 (100.0%) | 126 (96.9%) | 126 (96.9%) | 27 | 89 | 10 | 0 | 4 | 0 | 0 | 0 |
| library | 93 | 93 (100.0%) | 74 (79.6%) | 69 (74.2%) | 10 | 13 | 46 | 0 | 19 | 0 | 5 | 0 |
| library2 | 109 | 108 (99.1%) | 96 (88.1%) | 84 (77.1%) | 6 | 20 | 57 | 0 | 13 | 1 | 12 | 0 |
| qq | 161 | 160 (99.4%) | 105 (65.2%) | 105 (65.2%) | 33 | 24 | 48 | 0 | 56 | 0 | 0 | 0 |
| **合计** | 493 | 491 (99.6%) | 401 (81.3%) | 384 (77.9%) | 76 | 146 | 161 | 0 | 92 | 1 | 17 | 0 |

## P3 证书门覆盖（仅转换成功产物，来自 rows.jsonl 的 gateSummary）

| 桶 | 有 gateSummary 的产物 | targets | certified | fallback | internal | unproven | L3′ 对象 | 持证参数化对象 | native | rebuilt |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| bench | 126 | 804 | 117 | 9 | 678 | 0 | 52 | 117 | 1357 | 6 |
| library | 74 | 655 | 163 | 361 | 142 | 0 | 717 | 163 | 638 | 24 |
| library2 | 96 | 928 | 308 | 484 | 142 | 0 | 1141 | 308 | 1018 | 121 |
| qq | 105 | 477 | 54 | 58 | 365 | 0 | 1636 | 53 | 981 | 100 |
| **合计** | 401 | 2864 | 642 | 912 | 1327 | 0 | 3546 | 641 | 3994 | 251 |

## 非 MATCH 归因

### bench

- v2 判定：NEAR 89，MATCH 27，MISMATCH 10，NOT-CONVERTED 4
- 逐根非 MATCH 原因 Top：`solid` ×99
- 转换失败原因 Top：`TIMEOUT after 300s` ×4

### library

- v2 判定：NEAR 13，MISMATCH 46，MATCH 10，NOT-CONVERTED 19，NOT-RUN 5
- 逐根非 MATCH 原因 Top：`extra-candidate-root` ×644；`solid` ×40；`missing-candidate-root` ×27
- 转换失败原因 Top：`TIMEOUT after 300s` ×19
- 运行失败原因 Top：`(no step / timeout)` ×5

### library2

- v2 判定：MISMATCH 57，NEAR 20，NOT-CONVERTED 13，MATCH 6，NOT-RUN 12，NO-TRUTH 1
- 逐根非 MATCH 原因 Top：`extra-candidate-root` ×1220；`missing-candidate-root` ×74；`solid` ×46；`surface` ×13；`annotation` ×5
- 转换失败原因 Top：`TIMEOUT after 300s` ×13
- 运行失败原因 Top：`(no step / timeout)` ×10；`runtime executed but exported no root BREP` ×2
- truth 失败原因：`timeout after 240s (freecadcmd killed)` ×1

### qq

- v2 判定：MATCH 33，MISMATCH 48，NEAR 24，NOT-CONVERTED 56
- 逐根非 MATCH 原因 Top：`extra-candidate-root` ×783；`solid` ×47；`surface` ×34；`missing-candidate-root` ×6；`annotation` ×4；`sketch2d` ×3
- 转换失败原因 Top：`TIMEOUT after 300s` ×55；`codegen failed` ×1
- truth 失败原因：`timeout after 240s (freecadcmd killed)` ×1

## NEAR / MISMATCH 明细（按 worst 降序，前 40）

| 样本 | 判定 | worst | 原因 |
|---|---|---:|---|
| qq/侧面花纹尝试.FCStd | MISMATCH | 1.5814142019764403 | Compound:surface; Compound001:surface; Compound002:annotation; Path:extra-candidate-root; Path001:extra-candidate-root; Path002:extra-candidate-root |
| library2/030.FCStd | MISMATCH | 1.1161734872674454 | Array:extra-candidate-root; Array001:extra-candidate-root; Array002:extra-candidate-root; Array003:extra-candidate-root; Array004:extra-candidate-root; Box:extr |
| library/003.FCStd | MISMATCH | 1 | Sketch130:extra-candidate-root; Sketch131:extra-candidate-root; Sketch132:extra-candidate-root; Window093:extra-candidate-root |
| library/004.FCStd | MISMATCH | 1 | Extrude_Sketch001:extra-candidate-root; Sketch001:extra-candidate-root; Sketch208:extra-candidate-root; Window124:extra-candidate-root |
| library/005.FCStd | MISMATCH | 1 | Array018:extra-candidate-root; Array019:extra-candidate-root; Array020:extra-candidate-root; Array021:extra-candidate-root; Extrude_Sketch158:extra-candidate-ro |
| library/006.FCStd | MISMATCH | 1 | Array:extra-candidate-root; Array001:extra-candidate-root; Extrude_Sketch001:extra-candidate-root; Extrude_Sketch002:extra-candidate-root; Extrude_Sketch003:ext |
| library/008.FCStd | MISMATCH | 1 | Sketch:extra-candidate-root |
| library/009.FCStd | MISMATCH | 1 | Array:extra-candidate-root; Extrude_Sketch094:extra-candidate-root; Sketch094:extra-candidate-root; Sketch095:extra-candidate-root; Window073:extra-candidate-ro |
| library/010.FCStd | MISMATCH | 1 | Array001:extra-candidate-root; Extrude_Sketch095:extra-candidate-root; Sketch096:extra-candidate-root; Sketch097:extra-candidate-root; Sketch186:extra-candidate |
| library/011.FCStd | MISMATCH | 1 | Pad:missing-candidate-root; Pad001:extra-candidate-root; Pocket002:extra-candidate-root; Sketch:extra-candidate-root; Sketch001:extra-candidate-root; Sketch002: |
| library/013.FCStd | MISMATCH | 1 | Array:extra-candidate-root; Cut:extra-candidate-root; Cut001:extra-candidate-root; Cut002:extra-candidate-root; Cut003:extra-candidate-root; Extrude002:extra-ca |
| library/017.FCStd | MISMATCH | 1 | Sketch:extra-candidate-root; Sketch001:extra-candidate-root |
| library/018.FCStd | MISMATCH | 1 | Chamfer:extra-candidate-root; Chamfer001:extra-candidate-root; Compound:missing-candidate-root; Cylinder:extra-candidate-root; Fillet:extra-candidate-root; Fill |
| library/030.FCStd | MISMATCH | 1 | Pad:missing-candidate-root; Pad001:extra-candidate-root; Pad002:extra-candidate-root; Pocket:extra-candidate-root; Sketch:extra-candidate-root; Sketch001:extra- |
| library/031.FCStd | MISMATCH | 1 | Array:extra-candidate-root; Box:extra-candidate-root; Box001:extra-candidate-root; Box003:extra-candidate-root; Box004:extra-candidate-root; Box005:extra-candid |
| library/032.FCStd | MISMATCH | 1 | Body:solid; Body001:solid; Body002:solid; Body003:solid; Body004:solid; Body005:solid |
| library/033.FCStd | MISMATCH | 1 | Array:extra-candidate-root; Array001:extra-candidate-root; Clone:extra-candidate-root; Clone001:extra-candidate-root; Clone002:extra-candidate-root; Clone003:ex |
| library/034.FCStd | MISMATCH | 1 | Array:extra-candidate-root; Array001:extra-candidate-root; Chamfer:extra-candidate-root; Clone:extra-candidate-root; Clone001:extra-candidate-root; Extrude:extr |
| library/035.FCStd | MISMATCH | 1 | Extrude:extra-candidate-root; Extrude001:extra-candidate-root; Fusion:extra-candidate-root; Group:missing-candidate-root; Pad:extra-candidate-root; Pad001:extra |
| library/038.FCStd | MISMATCH | 1 | Array:extra-candidate-root; Box:extra-candidate-root; Box001:extra-candidate-root; Box003:extra-candidate-root; Box004:extra-candidate-root; Box005:extra-candid |
| library/040.FCStd | MISMATCH | 1 | Extrude_Sketch072:extra-candidate-root; Fusion055:extra-candidate-root; Loft015:extra-candidate-root; Sketch072:extra-candidate-root; Sketch073:extra-candidate- |
| library/041.FCStd | MISMATCH | 1 | Box:extra-candidate-root; Clone:extra-candidate-root; Clone001:extra-candidate-root; Clone002:extra-candidate-root; Clone003:extra-candidate-root; Clone004:extr |
| library/044.FCStd | MISMATCH | 1 | Sketch:extra-candidate-root |
| library/046.FCStd | MISMATCH | 1 | Grupo:missing-candidate-root; Revolution:extra-candidate-root; Revolution001:extra-candidate-root; Sketch:extra-candidate-root; Sketch001:extra-candidate-root |
| library/047.FCStd | MISMATCH | 1 | Clone:extra-candidate-root; Clone001:extra-candidate-root; Fillet:extra-candidate-root; Fusion:missing-candidate-root; Group:missing-candidate-root; Group001:mi |
| library/048.FCStd | MISMATCH | 1 | Array008:extra-candidate-root; Array009:extra-candidate-root; Array010:extra-candidate-root; Array011:extra-candidate-root; Clone009:extra-candidate-root; Clone |
| library/049.FCStd | MISMATCH | 1 | Clone017:extra-candidate-root; Clone018:extra-candidate-root; Clone019:extra-candidate-root; Clone020:extra-candidate-root; Compound006:extra-candidate-root; Ex |
| library/053.FCStd | MISMATCH | 1 | Body007:extra-candidate-root; Body008:extra-candidate-root; Fusion003:solid |
| library/056.FCStd | MISMATCH | 1 | Bend:extra-candidate-root; Bend001:extra-candidate-root; Cut:extra-candidate-root; Extrude001:extra-candidate-root; Pad:extra-candidate-root; ShapeString:extra- |
| library/058.FCStd | MISMATCH | 1 | Box:extra-candidate-root; Box001:extra-candidate-root; Box003:extra-candidate-root; Box004:extra-candidate-root; Box005:extra-candidate-root; Box006:extra-candi |
| library/061.FCStd | MISMATCH | 1 | Pad:extra-candidate-root; Pad002:missing-candidate-root; Sketch:extra-candidate-root; Sketch001:extra-candidate-root; Sketch002:extra-candidate-root |
| library/065.FCStd | MISMATCH | 1 | Array:extra-candidate-root; Array001:extra-candidate-root; Body:extra-candidate-root; Cut:extra-candidate-root |
| library/066.FCStd | MISMATCH | 1 | Revolve:missing-candidate-root; Sketch:extra-candidate-root; Sketch001:extra-candidate-root |
| library/067.FCStd | MISMATCH | 1 | Body:extra-candidate-root; Body001:extra-candidate-root; Body002:extra-candidate-root; Cut:extra-candidate-root |
| library/068.FCStd | MISMATCH | 1 | Pocket:extra-candidate-root; Revolution:missing-candidate-root; Sketch:extra-candidate-root; Sketch001:extra-candidate-root |
| library/070.FCStd | MISMATCH | 1 | Pocket001:extra-candidate-root; Revolution:missing-candidate-root; Sketch:extra-candidate-root; Sketch001:extra-candidate-root; Sketch002:extra-candidate-root |
| library/071.FCStd | MISMATCH | 1 | Box:extra-candidate-root; Box001:extra-candidate-root; Box002:extra-candidate-root; Chamfer:extra-candidate-root; Cut:extra-candidate-root; Cut001:extra-candida |
| library/072.FCStd | MISMATCH | 1 | Cut:extra-candidate-root; Cut001:extra-candidate-root; Cut002:extra-candidate-root; Cylinder:extra-candidate-root; Cylinder001:extra-candidate-root; Cylinder002 |
| library/073.FCStd | MISMATCH | 1 | Chamfer:extra-candidate-root; Pocket:extra-candidate-root; Sketch:extra-candidate-root; Sketch001:extra-candidate-root; Sketch002:extra-candidate-root |
| library/074.FCStd | MISMATCH | 1 | Fillet:solid; Sketch:extra-candidate-root |

## 产物

- 列表：out/p0-3-all.txt
- truth：`out/p0-3/truth`；候选：`out/p0-3/cand`；v2 判定：`out/p0-3/parity.jsonl`
- JSON 摘要：`out/p0-3/baseline-summary.json`

## N3 定向复跑记录（2026-12-28，非基线重采）

> P0-3 基线数字保持上文（采集自 `7add82f`）；下列为 N3 根清单修复后的**小批定向复跑**，不替代全量基线。

- 范围：22 件唯一 `rootSetEqual=false` 样本（含 library2/085、library/074、library/085 与 4 件 sketch2d fallback；extra/missing/both 三类均有）；`FAIJS_PARITY_SKIP_STEP=1`，`p1-parity-run.ts --corpus fixtures --jobs 2 --timeout 120/180` + `p1-parity-judge.ts --contract 2`。
- 结果：**`rootSetEqual=false` 清零（0/22）**；6 MATCH（library/008、library/017、library/044、library2/010、library2/044、qq/main）/ 9 NEAR / 7 MISMATCH；另 qq/录音笔 120s 超时未判定；library2/059 未复跑。
- 产物：`out/n3-small/parity.jsonl`、`out/n3-sk2d/parity.jsonl`、`out/n3-more/parity.jsonl`（out 不入库）。
- 已知残余：library2/085 `Grupo001` solids 5 vs 4（候选导出含 `Pad003` 0 体积退化 sliver，gate 首执行未检出 → N5 `gate_false_pass` 审计项）；`Grupo`/`Grupo002` 为 NEAR 2.79e-5 / 2.45e-5（N4 bbox 漂移专题）。
