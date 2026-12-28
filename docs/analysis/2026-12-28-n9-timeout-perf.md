# N9 超时性能闭环（2026-12-28）

输入：N4 全量基线 `out/fcstd-parity-v2-full2/`（MATCH 462 / NEAR 3 / MISMATCH 0；NOT-CONVERTED 21 全部 300s TIMEOUT；NOT-RUN 6；NO-TRUTH 3）。

本轮定位并修复 6 处性能/静态判定缺陷，定向闭环 5 件 TIMEOUT（`qq/电磁线圈`、`library/036`、`library2/017`、`qq/三角剑吊坠`、`qq/群文件齿轮`）全部转 **MATCH**；全量 493 未重跑，按基线口径剩余 TIMEOUT 16。

## 根因与修复

1. **单 solid Body 终端融合链超线性膨胀（`src/convert.ts` / `src/codegen.ts`）**
   - 单 solid Body 终端在 `singleSolidTerminal` 路径会发射多步 `union(acc, ori)` 融合；当终端输入静态必为单实体（冻结 `import_brep` 单 solid 及其 `place/clone` 变换链）时，整条链退化为 `union(x, x)` 自融合，8 面体样本实测 25 步 ≈9s、31 步 >40s。
   - `convert.ts` 静态嗅探源 FCStd 中恰 1 solid 的 `.brp` asset 集合 `singleSolidSourceAssets` 传入 `generateModel`；`codegen.ts` 新增 `staticallySingleSolid()` 沿 `place/clone` 回溯到 `cad.import_brep` 的 asset，在集合内则终端直接别名发射。
2. **冻结 L3′ override 未切断上游 DCE 依赖（`src/codegen.ts`）**
   - 根对象被 P3 gate 同核比较后静态冻结为纯 `cad.import_brep({ asset })`，但 call 仍保留原 `inputs` / `docConsumes`，main DCE 可达性与 Body 模块 `externalRefs` 仍沿冻结输入把整条死链带上（`qq/电磁线圈`：冻结根 `Compound` 仍带 50 成员 `Array` compound 与 Body001 的 49 个 `cad.place` 副本，gate 执行 108s）。
   - 新增 `isFrozenOverrideCall()`（`op==='cad.import_brep'` 且无位置参数、params 仅含 `asset`）：`renderedRefsOf` 返回 `[]`；main `markReachable` 不遍历其 inputs；`rootRefVars` 只遍历 `emittedMain`；`extraImports` 跳过冻结 override；module DCE 的 `externalRefs` 改遍历全部发射候选并跳过 `deadBehindFrozen`（仅被冻结 override 传递消费的 call 不动点标记为死）。冻结 override 的消费关系仍保留在 `docConsumes` / `memberConsumes` 里供 root 判定，不改变真值根口径。
   - `qq/电磁线圈`：main 剪到 3 条语句（仅 `import Body001_out`、`Compound=import_brep(PartShape14)`、`assembly=compound([Body001_out, Compound])`），Body001 模块剪到仅 1 条冻结 `import_brep`，与改前 root BREP 字节哈希逐位一致。
3. **gate / 候选根导出急切三角化（`src/equivalence-gate.ts` / `scripts/candidate-root-brep.ts`）**
   - 二者只做 BREP / 拓扑比较与 `toBREP` 导出，eager 模式会为每个中间 `cad.place` 副本重做 `meshShape`（电磁线圈 49 个 bspline pipe 副本 ≈1.0–1.5s/个）。
   - 改 `createRuntime(ports, {}, { tessellationTiming: 'defer' })` 与 `runtime.execute(..., { entryKey, topology: 'off' })`；电磁线圈 gate execute 108s→11.4s，转换总耗时约 12.8s，全流程（含判定）28.1s。
4. **大 BREP 三角化剥离栈溢出（`scripts/candidate-root-brep.ts`）**
   - `stripBrepTriangulations` 用 `out.push(...lines.slice(...))` 展开全部行作为实参；`library/036` 聚合根 BREP 行数超过 V8 实参栈上限，抛 `Maximum call stack size exceeded`（该件 converted/roots 已导出 10 根，仅聚合导出失败导致整件 ran=false）。
   - 改为逐行 `for` push，并新增 `candidate-root-brep.test.ts` 15 万行 TShapes 的回归用例。
5. **DocumentObjectGroup 的可见 App::Link 成员被忽略（`src/doc-roots.ts`）**
   - `actsAsConsumer` 的 `groupShape` 只接受 `Part::` / `PartDesign::` / `Sketcher::` 成员，`library2/017` 的 `Group001`/`Group003`（可见成员为 `App::Link` Link003/4/5、Link/1/2，目标是带 Tip 的 Body）被判无运行时 Shape ⇒ 不进 roots/不消费 Link，导致候选缺 `Group001`/`Group003` 两根。
   - 新增 `memberHasShape()` 递归处理 `App::Link`（按 `LinkedObject` 目标判定；目标自身 Visibility 不影响 Link.Shape；目标为无 Tip 的 `PartDesign::Body` 仍判无 Shape），组内可见 Link 成员据此恢复消费与根资格。
6. **根冻结重新生成后死上游门目标落 unproven（`src/convert.ts`）**
   - `qq/群文件齿轮` 修复性能后进入 gate：前序 pass 已登记为门目标（`gateAttempted`）的非根对象 `Body003`，在根冻结 L3′ 并重新生成后被 DCE 剪掉（不再出现在 `gen.objects`/`rootVarMap`），后续 pass 命中 `if (!variable) continue` 跳过，最终留在 unproven 桶，触发 `equivalence-gate:unproven-emission:Body003` 与账本桶和违规（1+2+0 != 4），转换 fail-closed 退出。
   - 静态判定：前序 pass 已登记的目标若在重新生成后不再有任何发射输出，且未被认证/冻结，说明它只被冻结根消费（几何由冻结根的保存态 BREP 覆盖）⇒ 归 `internal` 桶并移除失败记录，不再留在 unproven。

## 定向验证

全量 runner（`scripts/fcstd-parity-full.mjs --corpus fixtures --list <2 件清单> --out scratch/full-2b --jobs 1 --timeout 300`）连同真值 oracle 重跑；其余 3 件用 `p1-parity-run.ts`（`FAIJS_PARITY_SKIP_STEP=1`，timeout 180/120）+ 既有全量 truth `out/fcstd-parity-v2-full/truth` 的 `p1-parity-judge.ts --contract 2` 判定：

| 样本 | 改前 | 改后 verdict | worst | rootSetEqual | roots | gateSummary |
|---|---|---|---|---|---|---|
| `qq/电磁线圈.FCStd` | TIMEOUT 300s | MATCH | 2.03e-16 | true | 2 | targets 3 = cert 0 + fallback 2 + internal 1 |
| `library/036.FCStd` | TIMEOUT 300s | MATCH | 1.30e-15 | true | 10 | targets 94 = cert 0 + fallback 24 + internal 70 |
| `library2/017.FCStd` | TIMEOUT 300s（首轮提速诊断暴露缺 Group001/Group003） | MATCH | 2.62e-15 | true | 6 | targets 48 = cert 0 + fallback 11 + internal 37 |
| `qq/三角剑吊坠.FCStd` | TIMEOUT 300s | MATCH | 3.28e-8 | true | 8 | targets 16 = cert 1 + fallback 7 + internal 8 |
| `qq/群文件齿轮.FCStd` | TIMEOUT 300s（提速后先暴露 unproven Body003，补 internal 归类后通过） | MATCH | 1.32e-15 | true | 2 | targets 4 = cert 1 + fallback 2 + internal 1 |

- 5 件均 `converted=true`、`ran=true`、`gateSummary` 桶和自洽、`unproven=0`、归档契约与 `ledgerViolations=[]`、`archiveViolations=[]`、`gateFalsePass=[]`；电磁线圈单独全量 runner 产物 `scratch/full-dcq/`，036+017 产物 `scratch/full-2b/`，三角剑吊坠产物 `scratch/screen4/`，群文件齿轮产物 `scratch/run-q2/`。
- 单测（`vitest`）：`src/doc-roots.test.ts`、`src/codegen.test.ts`、`src/equivalence-gate.test.ts`、`src/coil-array-e2e.test.ts`、`src/d4a-no-free-ident-e2e.test.ts`、`src/n4-root-policy.test.ts`、`src/gate-ledger-e2e.test.ts`、`src/candidate-root-brep.test.ts` 全部通过；`npm run typecheck` 通过。
- `src/coil-array-e2e.test.ts` 按 N9 冻结/prune 语义更新断言（main 仅保留冻结根与聚合，Body001 仅冻结 import，死 Array 副本链不再发射）；Draft Array 极阵列调用生成仍由 `feature-translate.test.ts` 覆盖。

## 残余

- 全量基线（`out/fcstd-parity-v2-full2/`，未重跑）：MATCH 462 / NEAR 3 / MISMATCH 0 / TIMEOUT 21 / NOT-RUN 6 / NO-TRUTH 3；本轮定向闭环 5 件 TIMEOUT 后，TIMEOUT 残余 16：`library/014,029,050,051,076,092,093,099`、`library2/059,068,073,074`、`qq/Gear Box,keys,testaglin,百花缭乱`。其中 `library2/073`/`074` 在新代码 180s 筛查仍 TIMEOUT（未确认 300s 内是否可完成）；`qq/Gear Box`、`qq/keys`、`qq/testaglin` 未复测。
- 未处理：3 NEAR（`qq/vishon`、`qq/vishon-women`、`qq/建模010 带二维图`）、NOT-RUN 6（union 退化 3、curveType 1、no-root-BREP 2）、NO-TRUTH 3；`library/099` 22.89MB 仍待单独评估。