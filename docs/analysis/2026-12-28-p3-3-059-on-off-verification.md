# P3-3 清退验证：3a 七件 ON/OFF 对照与 3b 059 真 ON 臂对照

- 日期：2026-12-28
- 范围：`fixtures/library/060,085`、`fixtures/library2/060,074,085,093,103`（3a）与 `fixtures/library2/059`（3b）
- 口径：TruthContract v2 逐根 BREP，`scripts/p1-parity-judge.ts --contract v2`（输出在 `out/p3-3/parity*.jsonl`）
- 臂定义：
  - **ON 臂**：保留 `src/freeze-overrides.ts` 的旧静态清单（commit `d7742a6` 代码；059 用 `tmp-baseline/` 快照运行，快照对 `convert.ts` / `codegen.ts` / `freeze-overrides.ts` / `equivalence-gate.ts` / `gate-coverage.ts` / `rebased-convert-one.ts` / `candidate-root-brep.ts` 逐一 hash 校验与 `d7742a6` 一致，仅 `p1-parity-run.ts` 增加 `TSX_CLI` 环境变量回退）。
  - **OFF 臂**：工作树干代码，已删除 `freeze-overrides` 读取，只由转换期等价证书门自动判定（fail → 静态 L3′）。

## 3a：七件 ON/OFF 对照（`out/p3-3/{run,run-on}`）

两臂各 7/7 converted + ran（耗时 985s / 953s），v2 判定逐件完全一致：

| 样本 | 判定 | worst | 根集合 | OFF gate targets（cert+fallback+internal） | ON gate targets（cert+fallback+internal） |
|---|---|---:|---|---|---|
| library/060 | MATCH | 8.29e-16 | 相等 | 0 | 0 |
| library/085 | MISMATCH | 1 | 不等 | 1 = 1+0+0 | 1 = 1+0+0 |
| library2/060 | NEAR | 3.01e-4 | 相等 | 6 = 1+2+3 | 5 = 1+1+3 |
| library2/074 | MISMATCH | 1 | 不等 | 9 = 4+5+0 | 8 = 4+4+0 |
| library2/085 | MISMATCH | 1 | 不等 | 12 = 8+4+0 | 9 = 6+3+0 |
| library2/093 | MISMATCH | 1.65e-3 | 相等 | 9 = 2+1+6 | 8 = 2+0+6 |
| library2/103 | MATCH | 2.78e-16 | 相等 | 6 = 0+1+5 | 6 = 0+1+5 |

- OFF 臂 targets 多出的条目就是旧清单里被静态冻结的对象：门独立重判后同样回退 L3′（或给出证书），产物与 ON 臂等价；所有臂 `unproven = 0`。
- library2/059 在两批里都 `TIMEOUT after 900s`（`converted=false`），故单独做 3b。

## 3b：059 真 ON 臂对照 OFF（`tmp-baseline/out/p3-3/run-059on-base` vs `out/p3-3/run-059off`）

| 项 | ON 臂（d7742a6 快照） | OFF 臂（工作树干代码） | 一致 |
|---|---|---|---|
| converted / ran | 1 / 1 | 1 / 1 | 是 |
| elapsedSec | 1061 | 1684 | — |
| 候选根数 | 120 | 120 | 是 |
| 120 根 sha256 逐项 | — | — | **120/120 相同** |
| `__aggregate__.brp` sha256 | `2cb870a6…` | `2cb870a6…` | 是 |
| ledger（total / l3Prime / native / rebuilt / certified） | 139 / 91 / 19 / 13 / 7 | 139 / 91 / 19 / 13 / 7 | 是 |
| gateSummary（targets / cert / fallback / internal / unproven） | **13** / 7 / 6 / 0 / **0** | **15** / 7 / 8 / 0 / **0** | 差 targets/fallback 各 2 |
| v2 判定 | MISMATCH worst=1 rootSetEqual=false | MISMATCH worst=1 rootSetEqual=false | 是 |
| 根差集 | missing `FcString001,Grupo,Grupo002`；extra 118 | 同左 | 是 |
| candidateDigest | `29554508a688a67f…` | 同左 | 是 |

- 两臂 gateSummary 的 2 个 target 差 = 旧清单静态冻结的 `Cut004` / `Cut009`：ON 臂它们不进 targets；OFF 臂由门对 `Cut004`、`Cut009` 现场判定失败并回退 L3′，两件根字节即源档保存态（`Cut004` = `PartShape70.brp` sha `87fb5177…`，`Cut009` = `PartShape141.brp` sha `041b7fe9…`），与 ON 臂逐字节相同。
- 结论：**等价证书门的自动回退在 059 上与旧 `freeze-overrides` ON 臂产出逐字节一致，清退旧清单不改变任何产物**；059 剩余的 MISMATCH 仅为真值 3 个 `Group` 组合根 vs 候选 120 个对象根的 P2 根清单对齐缺口，与冻结机制无关。
- 注意：`out/p3-3/run-059on/`（06:34–07:02）是主工作树干代码跑出的 OFF 重复件（120 根 sha 与 `run-059off` 逐项相同、`gateSummary` 同为 15/7/8），不是真 ON 臂，不纳入对照。