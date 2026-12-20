# parity 第二判据通道：faijs compareStepBuffers（2026-12-20）

## 1. 背景与定位

parity 主判据是 `scripts/p1-parity-judge.ts` + `scripts/parity-judge-fc.py`：在
FreeCAD 侧对同一对 truth / 候选 STEP 算聚合不变量（volume / area / bbox / com /
solids），按 1e-5 相对容差定 MATCH / NEAR / MISMATCH。

聚合口径有一个盲区：**两件可以总量全对、却在 solid 级错位**；即便 solids 数不等，
主判据也只说「不一样」，说不出是哪一件错、错多少。faijs 0.51.x 的 compare API
（WP-01 多实体逐实体配对布尔、WP-10 单实体明细、WP-07 结构化诊断）正好补这一层。

本批把该能力接成**并行审计通道**：`scripts/p1-parity-compare.ts`。

**定位红线**：它不改写主判据的 verdict 语义，只额外产出一份独立证据
（jsonl + summary）。是否放宽主判据硬门是另一回事，需单独决策。

## 2. 交付物

| 文件 | 作用 |
|---|---|
| `scripts/p1-parity-compare.ts` | 配对（与 p1-parity-judge.ts 完全同源）→ `compareStepBuffers` → 审计 jsonl + summary |
| `src/parity-faijs-compare.test.ts` | 回归锚：合成 STEP（相同盒 / 平移盒 / 多实体重排 / 丢一件），不依赖外部语料 |

脚本参数：`--truth`（默认 `out/truth-v3`）、`--run`（默认 `out/parity-steps-p1fix`）、
`--out`、`--jobs`（默认 1）、`--limit`、`--only <rels.txt>`、`--boolean-mode
paired\|whole\|auto`、`--strict-topology`、`--linear-tolerance`、
`--volume-relative-tolerance`、`--judge <主判据 jsonl>`（做一致性交叉表）。

每行审计字段：`equivalent`、`grade`（OK/DIVERGENT/SLIVER_SUSPECT/
DEGENERATE_SUSPECT/UNAVAILABLE/TIMEOUT）、`booleanStatus`（`unavailable` 即布尔
证据不可信，调用方必须跳过布尔门）、`method`/`degenerateReason`、`auditChannels`、
体积/bbox/com 差、faces/edges/vertices/solids 两侧计数、`solidPairs` 逐实体明细
（aIndex/bIndex/matched/volumeA/volumeB/centerDistance）。

### 2.1 两个实测坑（已写进脚本/测试注释）

- **`--jobs` 必须为 1**：OCCT-wasm 计算同步阻塞主线程，多 worker 不并行，只会让
  N 个内核调用交错排队。实测 4 worker 跑 8 对 5 分钟零产出；同样样本串行秒级完成。
  脚本默认 1，`--jobs` 仅留作试验。
- **`cad.compound` 的成员是对象形参** `{ members: [...] }`（codegen.ts 的发射口径）。
  写成位置数组 `cad.compound([a, b])` 不报错，但导出的是空 COMPOUND（STEP 只剩一个
  没有 representation item 的壳，回读 solids=0）。测试建模时用对象形参。

## 3. 抽样验证（2026-12-20 实测）

样本：8 对，来自 `out/truth-v3` + `out/parity-steps-p1fix`，交叉比对主判据
`out/parity-results-p1fix.jsonl`。

| rel | 主判据 | compare | grade | volDiffPct | bboxMaxDiff | solids |
|---|---|---|---|---|---|---|
| Doors/Generic/Simple door | MISMATCH | DIFF | DIVERGENT | 71.81 | 2 | 4 / 1 |
| Beams/Profile HEA | MATCH | EQUIV | OK | 2.3e-12 | 5.8e-14 | 1 / 1 |
| Batteries/R6_bat | MATCH | EQUIV | OK | 3.2e-12 | 4.2e-07 | 2 / 2 |
| Boards/Raspberry Pi 4B | MISMATCH | DIFF | UNAVAILABLE | 58.86 | 16.24 | 89 / 1 |
| Foundation/Block_and_3_pile | MISMATCH | DIFF | DIVERGENT | 0.313 | 50 | 1 / 1 |
| Bearings/parametric_axial_bearing | MISMATCH | DIFF | UNAVAILABLE | 8.27 | 0 | 17 / 3 |
| ISO606 sprocket 5x2,5 z11 | **MISMATCH** | **EQUIV** | OK | 7.7e-08 | 9.9e-11 | 1 / 1 |
| ISO606 sprocket 6x2,8 z08 | **MISMATCH** | **EQUIV** | OK | 7.2e-08 | 8.4e-11 | 1 / 1 |

交叉表：`MATCH → EQUIV 2`；`MISMATCH → DIFF 4 / EQUIV 2`。

## 4. 结论与价值

1. **ISO606 两件的翻案证据**：主判据判 MISMATCH（worst 0.13 / 0.26），但 compare
   给出 grade=OK、volDiffPct≈7e-8、bboxMaxDiff≈1e-10——**几何确实等价**。这与
   `2026-12-19-p1-stratified-baseline.md` §8.7-A 的归因一致（候选 STEP 的 Toroid 面被
   FreeCAD 导入器按未裁剪参数域算成保守 BoundBox）。compare 通道可作为该类
   「假 MISMATCH」的裁决工具；若要让主判据自动采纳，需要单独决策（加顶点范围/
   最优 bbox 通道，或推 faijs 导出端写裁剪参数域），本批不做。
2. **DIFF 样本给出定位信息**：如 RPi4B 的 `solids 89/1`、parametric_axial_bearing 的
   `17/3`、Block_and_3_pile 的 `bboxMaxDiff=50`（正是 Sketch304 附着偏移丢 50mm），
   与既有归因逐条吻合。
3. **UNAVAILABLE 透明留痕**：RPi4B 与 axial_bearing 的布尔证据不可信（status=
   unavailable，grade=UNAVAILABLE），脚本把它作为显式字段输出，避免「跳过门却看起来
   全绿」。

## 5. 未完成 / 后续

- 全量 247 对未跑：单对耗时从秒级（HEA 5s）到十分钟级（ISO606 链轮，含 Toroid 面
  布尔）不等，全量估计数小时。`--only` 抽样是实用口径。
- 语料 `.FCStd` 与 `.brp` 仍不在本机（`fcstd-port/FreeCAD-library` 只剩 `.fai.zip`），
  P1 + D/§7 后的 300 件原样复跑仍待语料到位。
- 测试现状：`src/parity-faijs-compare.test.ts` 4/4 通过；全仓 typecheck 绿、
  编码检查绿。
