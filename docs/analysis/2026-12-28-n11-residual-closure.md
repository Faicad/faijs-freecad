# N11 残余闭环：16 件 TIMEOUT + 6 件 NOT-RUN（2026-12-28）

输入：N10 后残余 16 件 300s TIMEOUT（4 件 gate 前卡死、6 件 pass1 certify、5 件待复测、`library/099`）与 6 件 NOT-RUN（union 退化 3、curveType 1、no-root-BREP 2）。本轮只做定向单件复测/判定，不重跑 493 全量；`library/099`、`library2/089`、`qq/Gear Box` 三件 NO-TRUTH 用 900s 超时单独重采 truth 并合并进 `out/fcstd-parity-v2-full/truth`（重算 `summary.json`：493/493 ok，stepMissing=2）。

## 结果

### 1. 16 件 TIMEOUT 全部闭环（MATCH）

| 样本 | 组别 | verdict | worst | roots | 备注 |
|---|---|---|---:|---:|---|
| `library/092.FCStd` | gate 前卡死 | MATCH | 0 | 102 | N10 已闭环（见 `2026-12-28-n10-timeout-perf2.md`） |
| `library/093.FCStd` | gate 前卡死 | MATCH | 0 | 102 | N10 已闭环 |
| `library2/068.FCStd` | gate 前卡死 | MATCH | 0 | 9 | N10 已闭环 |
| `qq/百花缭乱.FCStd` | gate 前卡死 | MATCH | 1.63e-13 | 116 | N10 已闭环 |
| `library/076.FCStd` | pass1 certify | MATCH | 0 | 2 | N10 追加闭环；run 50.28s |
| `library/014.FCStd` | pass1 certify | MATCH | 1.333e-16 | 6 | N10 追加闭环；run 77.19s |
| `library/029.FCStd` | pass1 certify | MATCH | 0 | 2 | N10 追加闭环 |
| `library/050.FCStd` | pass1 certify | MATCH | 0 | 1 | N10 追加闭环；`cut-over-frozen-thickness`；run 9.95s |
| `library/051.FCStd` | pass1 certify | MATCH | 0 | 1 | N10 追加闭环；gate 闭包裁剪 + 静态 compound 导出；run 10.57s |
| `library2/059.FCStd` | pass1 certify | MATCH | 0 | 5 | N12 后补跑真实样本修正（此前误跑 `library/059`）；ledger 139 = l3Prime 107 + native 16 |
| `library2/073.FCStd` | 待复测 | MATCH | 0 | 1 | N10 追加闭环；run 16.92s |
| `library2/074.FCStd` | 待复测 | MATCH | 0 | 1 | N10 追加闭环；run 89.53s |
| `qq/keys.FCStd` | 待复测 | MATCH | 3.659e-13 | 33 | N10 追加闭环；run 32.09s |
| `qq/testaglin.FCStd` | 待复测 | MATCH | 2.043e-9 | 6 | N10 追加闭环；run 40.76s |
| `library/099.FCStd` | 24MB/NO-TRUTH | MATCH | 2.640e-15 | 4 | 本轮：候选 run 75.08s（targets30=cert0+fallback30）；900s 重采 truth 成功（4 roots，约 3.6 分钟） |
| `qq/Gear Box.FCStd` | 待复测/NO-TRUTH | MATCH | 2.498e-15 | 61 | 本轮：候选 run 90.02s（targets223=cert0+fallback60+internal163）；900s 重采 truth 成功（61 roots，接近 900s 上限） |

### 2. 6 件 NOT-RUN 全部闭环（MATCH）

| 样本 | 原 NOT-RUN 原因 | verdict | worst | roots | 备注 |
|---|---|---|---:|---:|---|
| `bench/freecad-ea9e0049d3_reference.FCStd` | union 退化（输入含负体积） | MATCH | 1.127e-15 | 1 | 现行代码复测 converted+ran（N9/N10 改进后） |
| `library2/015.FCStd` | union 退化（结果体积 0） | MATCH | 1.324e-7 | 15 | 现行代码复测 converted+ran |
| `library2/016.FCStd` | union 退化（结果体积 0） | MATCH | 1.324e-7 | 15 | 现行代码复测 converted+ran |
| `library2/048.FCStd` | `curveType: BRepAdaptor_Curve::No geometry` | MATCH | 5.043e-16 | 2 | 现行代码复测 converted+ran |
| `library2/107.FCStd` | runtime executed but exported no root BREP | MATCH | 0 | 0 | annotation-only 文档（truth kind=annotation、roots=[]）；`scripts/rebased-convert-one.ts` 标记 `annotationOnly` 使空根产品计为 ran |
| `library2/108.FCStd` | 同上 | MATCH | 0 | 0 | 同上 |

### 3. 额外 NO-TRUTH 收口

- `library2/089.FCStd`：truth 300s 超时，900s 重采成功（139 roots，约 9 分钟）；候选 run 16.45s、roots 139；judge MATCH worst 2.387e-10、rootSetEqual=true。
- 合并后真理账本（`out/fcstd-parity-v2-full/truth`）：493 行全部 ok（fail=0），stepMissing=2（即 annotation-only 的 `library2/107/108`）。

## 残余

按 N4/N9/N10 基线口径 + 本轮定向结果，仅剩既有 3 件 NEAR（不在本任务范围）：
`qq/vishon`、`qq/vishon-women`、`qq/建模010 带二维图`。本轮未修改 v2 judge 判据，未重跑全量 493 候选。

## 代码与验证

- `scripts/rebased-convert-one.ts`：`RootPlan` 增 `annotationOnly`（`resolveDocSemantics` 无语义根且 `resolveCandidateDocRoots` 无草图 fallback 根）；empty/annotation 文档无 BREP 根时按 truth 口径记 `ran=true`、`kind='annotation'`，不再报 `runtime executed but exported no root BREP`。
- 验证：`npm run typecheck` 通过；`src/candidate-root-brep.test.ts`（6）+ `src/candidate-doc-roots.test.ts`（3）共 9 tests 通过；6 件 NOT-RUN 定向复测均 converted+ran 且 judge MATCH；3 件 NO-TRUTH 新 truth 定向 judge MATCH。
- 定向运行产物（agent workspace `scratch/`）：`run-notrun6`、`run-107-108`、`run-099`、`run-089`、`run-gearbox`、`truth-notruth` 及对应 `*-judge.jsonl`。