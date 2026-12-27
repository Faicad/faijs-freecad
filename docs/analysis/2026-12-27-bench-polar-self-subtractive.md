# bench 37e718eb2a：自发原件 self-skip 误用于减性原件

日期：2026-12-27
样本：`fixtures/bench/freecad-37e718eb2a_reference.FCStd`（旋转体，1 solid）
真值：`out/bench-truth/steps/0026-14a30d83.step`
候选：`out/_fix-real-run/steps/freecad-37e718eb2a_reference.step`（当前代码全链转换 + cliRun）

## 1. 结论摘要

该件是 12-25 全量 bench 里**唯一相对 v18 基线变差的行**：v18 纯参数化归档产物在
当前引擎重放为 MATCH（worst 5.3517e-9），而 HEAD 转换器直接产出 MISMATCH
（worst 0.03307670500697117）。逐版本二分把回归定位到提交 **3a4f10b**（「自发原件」
机制），根因是该机制的 self-skip（BaseFeature == 原件时跳过 k=0 恒等副本、只补
occ−1 份）**只对加性原件成立，被错误地施加到了减性原件上**。

修复：`src/feature-translate.ts` 的 `emitPolarPatternCalls` 与
`emitCircularPatternChunked`（调用侧 `chunkSelf`）把 self 判据追加 `&& o.additive`。
修复后该件 worst 3.42e-10（MATCH），全量 bench 130 件 MATCH 112→113、MISMATCH 17→16，
**逐件差异只有这一件，无任何 MATCH 退化**。

## 2. 机制

3a4f10b 之前，PolarPattern 对每个原件都发 `circularPattern(count=occ)`，再把 occ 份
逐次 union/subtract 到累积体。当 `BaseFeature == Originals[i]`（自发原件）时，k=0
那份就是原件本身、已在基体里，再并一次是恒等操作；3a4f10b 改为预置 `cad.place`
到 k=1 相位、只补 occ−1 份，省去一次恒等并。

- **加性原件**：基体的 fuse 结果确实已包含原件 k=0（Pad/AdditivePipe 实体），跳过
  恒等副本安全——这正是 3a4f10b 的设计前提。
- **减性原件**（Pocket/Groove）：基体并不一定已含「该原件 k=0 的切除」。本件实测
  链上随后还有一个**加性**原件，它的 k=0 副本被 fuse 回累积体，恰好把 pocket0
  空腔填平：布尔探针 `cand − truth = 386,520.4926`（solids=1，bbox 与原刀体完全
  一致），`truth − cand = 0`。即偏差**恰为一个刀体体积**，是语义缺失而非数值噪声。

所以正确的 self-skip 口径是「仅限加性原件」：加性的恒等 union 可省，减性的 k=0
必须照切（基体若已切过，重复 cut 是幂等的，无副作用）。

## 3. 证据链

1. HEAD 复现：`out/_bench-regress-036-parity.jsonl` 该件 MISMATCH worst 0.0330767。
2. 内核无辜：v18 归档产物（`fixtures/bench/MATCH/freecad-37e718eb2a_reference/product.fai.zip`，
   纯参数化时代产物）在当前引擎 cliRun 后判据 MATCH 5.3517e-9 ⇒ 锁定转换器回归。
3. 二分：`git archive` 取 3a4f10b^（a9dc5e2）与 3a4f10b 两棵 src 单件重跑，前者
   MATCH、后者 MISMATCH。
4. 最小修法：在 3a4f10b 副本把 `const self = baseName !== undefined && o.name === baseName;`
   改为 `... && o.additive;`，该件恢复 MATCH（`_c3a4-fix-run` FINAL {"MATCH":1}）。
5. 工作树落地同一修法（含 036 已有的 `!o.dressup` 条件），真实源码重跑判据 MATCH
   worst 3.42e-10（`_fix-real-parity.jsonl`）。

## 4. 影响面

self-skip 只存在于 `emitPolarPatternCalls` 与其分块版 `emitCircularPatternChunked`
（后者要求 occ > `CIRCULAR_PATTERN_CHUNK_LIMIT` 且原件数 1）。两者同步加 `additive`
守卫。036 的 dressup 减性原件本就因 `!o.dressup` 不享受 self-skip，行为不变
（对应单测仍断言 `count=occ`、无 place 预置）。

## 5. 验收

- `npx tsc --noEmit` 通过。
- `src/feature-translate.test.ts` 188 passed（新增回归用例
  「subtractive self original is NOT identity-skipped」：断言 count=occ、无
  `cad.place`、末条为 subtract）。
- 全量 vitest：825 passed / 0 failed（3 skipped；较修复前 +1，即新增回归用例）。
- 全量 bench 130：converted=130 ran=130；parity MATCH 113 / MISMATCH 16 / NEAR 1，
  与基线（MATCH 112 / MISMATCH 17 / NEAR 1）逐件 diff 仅
  `freecad-37e718eb2a_reference.FCStd: MISMATCH→MATCH`。
- 提交前 `git pull --rebase` 合入远端 2ebf507/f5ed9c0/2383443（library2 修复、草图 construction 标志、faijs-all ^0.54.1），冲突在 codegen/convert/feature-translate 三处按「两者都保留」解决（remote 的 `multiSolidShapeAssets` 与 `addSubShapePrelude` + 本方的 `singleSolidBodyNames` 与 `dressup` 标记）。变基后重跑：typecheck 通过、feature-translate 188 passed、全量 vitest 825 passed / 0 failed、全量 bench 130 converted=ran=130、parity 分布不变。变基后唯一数值漂移是 `805633e8a2` worst 0.01456→0.34583（仍 MISMATCH）——经远端 f5ed9c0 快照单跑复现同一数值，属远端「construction 标志」改动对 fixtures/bench 的副作用，与本次修法无关（该件在两侧都未 MATCH）。

