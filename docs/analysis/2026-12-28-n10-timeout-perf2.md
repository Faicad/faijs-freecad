# N10 超时性能闭环 2（2026-12-28）

输入：N9 后残余 16 件 300s TIMEOUT（按 `out/fcstd-parity-v2-full2/` 基线口径，未重跑全量）。本轮针对 4 件「p2f1 解析 / 候选根导出」慢样本完成静态短路与导出裁剪，定向闭环 4 件 TIMEOUT（`library/092`、`library/093`、`library2/068`、`qq/百花缭乱`）全部转 **MATCH**；全量 493 未重跑，按基线口径剩余 TIMEOUT 12。

## 根因与修复

1. **`analyzeSolidHandle` 对含 B-spline/Bézier 实体先跑六套 tier 再判 gap（`src/rebuild/brep-analytic.ts`）**
   - `library/092/093` 的 `Part__Feature080`（`PartShape80.brp` 483KB、332 TShapes、面 `cone9/cylinder27/sphere2/plane12/bspline4`）在 `analyzeSolidHandle` 中单件 >150s：六套解析重建 tier 都永远无法构造性验证带 B-spline/Bézier 曲面的实体，最终 `refineNotAPrism` 必然返回 `not-a-prism:spline-surface`，却先跑完 prism/revolute/pocket/stacked/turned/step-union 搜索。
   - 在 `analyzeSolidHandle` 入口做一次 face `surfaceType` 扫描，遇 `bspline`/`bezier` 直接返回 `{ tier:'gap', reason:'not-a-prism:spline-surface' }`；多实体 compound 的 `solid-count:N` 仍由调用方按既有规则改写，裁定语义不变。
2. **p2f1 负体积探针无条件对每个 gap 实体 `fromBREP+getVolume`（`src/convert.ts`）**
   - `negativeSolidAssets` 仅被 `Part::MultiFuse` 操作数过滤消费（`feature-translate.ts`），此前对每个 gap 实体都跑 `fromBREP+getVolume`：`library2/068` Common003（1.04MB `.brp`）单件 ~13s，`qq/百花缭乱` 19MB 级 `.brp` 耗时更长。
   - 先在文档对象中收集全部 `Part::MultiFuse` 的 `Shapes` LinkList 操作数名集合 `negativeProbeNeeded`，仅对命中该集合的 gap 实体做负体积探针；消费者看到的 `negativeSolidAssets` 结果完全一致。
3. **候选根导出对全 L3′ 直通文档仍执行运行时并物化显示三角化（`scripts/candidate-root-brep.ts`）**
   - `library/092/093` 的 102 个文档根全部是裸 `cad.import_brep({asset})` 的 L3′ 直通，`exportOne` 本就按 P2-3 原样写源成员字节；但 `exportCandidateRootBreps` 仍执行运行时、给全部 doc root 注入 `.keep()` 并触发 `materializeDeferredTessellations`，102 个复杂根三角化 >200s。
   - 增加静态短路 `staticPassThrough`：当所有 doc root 都是可解析的裸 `import_brep` 直通（或空根占位）且 asset 存在时，不初始化 WASM 运行时、不执行主脚本，直接按既有 P2-3 分支写逐根源字节；manifest 结构不变，全部根 `byteExact=true`。
4. **混合直通/参数根仍执行整份主脚本并物化显示网格（`scripts/candidate-root-brep.ts`）**
   - `library2/068` 的 9 个文档根中 5 个直通（Common/Common001/Common002/Common003/Compound）、4 个需运行时（Cylinder002/Cut/Cut001/Grupo）；主脚本有 71 个 `import_brep`，全量 execute 实测 ~106s，且 execute 末尾 `materializeDeferredTessellations` 还要给 9 个可见根做显示三角化（~100s）。
   - 两处修复：① 实例化后静态跳过 `materializeDeferredTessellations`（候选根导出只读 `res.brepSolids` 句柄并剥离全部三角化，不消费显示网格；BREP 句柄不依赖延迟显示网格），非裁剪路径保持原 `.keep()` 逻辑，裁剪路径不产聚合终端（judge v2 以逐根为准，`roots>0` 时不用 aggregate fallback）；② 新增 `pruneSourceToVars`：按依赖闭包裁剪主脚本顶层单行声明，只保留需运行时根的传递依赖（非声明行如 import/注释原样保留；遇多行声明保守返回 `null`），避免加载未使用的数十个 BREP asset；`library2/068` 全流程耗时 283s→192s（转换 121s + 裁剪后运行时导出/校验约 70s），`qq/百花缭乱` 190s 内完成转换+导出。
   - 单测：`candidate-root-brep.test.ts` 新增 `pruneSourceToVars` 传递依赖裁剪/多行保守退出 2 例。

## 定向验证

均用 `p1-parity-run.ts`（`FAIJS_PARITY_SKIP_STEP=1`，`--jobs 1 --timeout 300`）+ 既有全量 truth `out/fcstd-parity-v2-full/truth` 的 `p1-parity-judge.ts --contract 2 --jobs 1` 判定（未重跑 FreeCAD truth；4 件 truth 均已在全量 truth 中 ok）：

| 样本 | 改前 | 改后 verdict | worst | rootSetEqual | roots | 备注 |
|---|---|---|---|---|---|---|
| `library/092.FCStd` | TIMEOUT 300s | MATCH | 0 | true | 102 | 全直通静态短路；run ~43s，judge ~58s |
| `library/093.FCStd` | TIMEOUT 300s | MATCH | 0 | true | 102 | 全直通静态短路；run ~43s |
| `library2/068.FCStd` | TIMEOUT 300s | MATCH | 0 | true | 9 | 混合根裁剪+跳过显示三角化；run ~192s，judge ~13s；`gateSummary targets25 = cert9 + fallback16 + internal0`，`ledger total82 = l3Prime71 + certified9 + native10 + rebuilt1`，`aggregateBrp=null` |
| `qq/百花缭乱.FCStd` | TIMEOUT 300s | MATCH | 1.63e-13 | true | 116 | run ~190s，judge ~97s；`gateSummary targets11 = cert0 + fallback3 + internal8`，`ledger total190 = l3Prime146 + certified0 + native16 + rebuilt1` |

- 4 件运行产物均在 `scratch/run-092b`、`scratch/run-093b`、`scratch/run-068d`、`scratch/run-baihua`（agent workspace），判定文件同名 `*-judge.jsonl`；4 件均 `converted=true`、`ran=true`、`checkErrors=[]`、`missingRoots=[]`、`rootSetEqual=true`。
- 测试：`src/brep-analytic.test.ts`、`src/candidate-root-brep.test.ts`、`src/rebuild/stacked-chamfer.test.ts`、`src/rebuild/step-union.test.ts`、`src/rebuild/turned-nut.test.ts` 共 5 文件 50 tests 全绿；`npm run typecheck` 通过。

## 残余（按 N4/N9 基线口径，未重跑全量）

- 预期 MATCH 471（N4 基线 462 + N9 闭环 5 + 本轮 4），TIMEOUT 21→12：`library/014,029,050,051,076,099`、`library2/059,073,074`、`qq/Gear Box,keys,testaglin`。
  - `library/014,029,050,051,076`、`library2/059`：首轮 gate certify 慢（此前探针 110s 卡在 gate execute；050/051 仅 2–3 目标，076 仅 1 目标 Pad001）。
  - `library2/073/074`：新代码 180s 筛查仍 TIMEOUT，未复测 300s。
  - `qq/Gear Box`、`qq/keys`、`qq/testaglin`：N9 后未复测（Gear Box 同时 truth 超时 NO-TRUTH）。
  - `library/099`：22.89MB，NO-TRUTH（FreeCAD oracle 超时），待单独补 truth 后再判。
- 其他残余：3 NEAR（`qq/vishon`、`qq/vishon-women`、`qq/建模010 带二维图`）、6 NOT-RUN（union 退化 3：`bench/freecad-ea9e0049d3_reference`、`library2/015`、`library2/016`；`library2/048` curveType No geometry；`library2/107`、`library2/108` no-root-BREP）、3 NO-TRUTH（`library/099`、`library2/089`、`qq/Gear Box`）。

## N10 追加闭环（同日，未重跑全量）

在第一批 4 件提交后，继续针对余下的非 NO-TRUTH TIMEOUT 快样本做静态短路与门裁剪，追加闭环 10 件；全量 truth 复用 `out/fcstd-parity-v2-full/truth`，定向运行均为 `p1-parity-run.ts`（`FAIJS_PARITY_SKIP_STEP=1`、`--jobs 1`）+ `p1-parity-judge.ts --contract 2`：

| 样本 | 改前 | 改后 verdict | worst | rootSetEqual | roots | 备注 |
|---|---|---|---|---|---|---|
| `library/076.FCStd` | TIMEOUT 300s | MATCH | 0 | true | 2 | gate 跳过显示三角化；run 50.28s；gate targets2=cert0+fallback2 |
| `library/014.FCStd` | TIMEOUT 300s | MATCH | 1.333e-16 | true | 6 | gate 闭包裁剪 + 丢弃被剪枝变量的 stray `.keep()`；run 77.19s；targets72=cert15+fallback57 |
| `library/029.FCStd` | TIMEOUT 300s | MATCH | 0 | true | 2 | gate 闭包裁剪；converted+ran |
| `library/051.FCStd` | TIMEOUT 300s | MATCH | 0 | true | 1 | gate 闭包裁剪（转换 279s→4.4s）+ 静态 import/compound 图导出（无 compound metrics）；run 10.57s；targets6=cert2+fallback4 |
| `library/050.FCStd` | TIMEOUT 300s | MATCH | 0 | true | 1 | `Part::Cut` over frozen `Part::Thickness` 静态冻结为保存态 Shape；run 9.95s；targets10=cert2+fallback8 |
| `library2/059.FCStd` | TIMEOUT 300s | MATCH | 0 | true | 5 | gate 裁剪后直接通过；N12 后补跑真实样本（此前误跑的是 `library/059`）：ledger 139 = l3Prime 107 + native 16，targets 29 = cert 5 + fallback 24 |
| `library2/073.FCStd` | TIMEOUT 300s | MATCH | 0 | true | 1 | run 16.92s；targets9=cert8+fallback1 |
| `library2/074.FCStd` | TIMEOUT 300s | MATCH | 0 | true | 1 | run 89.53s；targets9=cert6+fallback3 |
| `qq/keys.FCStd` | TIMEOUT 300s | MATCH | 3.659e-13 | true | 33 | run 32.09s；targets11=cert3+fallback8 |
| `qq/testaglin.FCStd` | TIMEOUT 300s | MATCH | 2.043e-9 | true | 6 | run 40.76s；targets8=cert4+fallback4 |

- 实现改动：
  - `src/equivalence-gate.ts`：执行生成产物时同样跳过仅用于显示端点的 `materializeDeferredTessellations`；`certifyGeneratedProduct` 在全部目标变量均为 main 顶层单行声明时，用 `src/source-prune.ts` 的 `pruneSourceToVars` 只执行目标依赖闭包（证书只读取目标 BREP 句柄，无关冻结大资产不再解析）。
  - `src/source-prune.ts`：抽出 `pruneSourceToVars`（并修复裁剪后残留的未保留变量 `.keep();` 行导致解析失败）与 `hasTopLevelDeclarations`。
  - `scripts/candidate-root-brep.ts`：当所有文档根都是可静态判定的直通/空根/纯 `import_brep` + `cad.compound` 图时，直接用 `createOcctPrimitives()` 的 `fromBREP/copyShape/isSame/transform/makeCompound/toBREP` 求值并导出（与 runtime 的 clone/重复句柄物化语义一致，但跳过 `cad.compound` 的 `computeCompoundMetrics` 逐成员 `getVolume`，该调用在 620KB `Part::Thickness` 上单件约 26–32s）。
  - `src/feature-translate.ts`：`Part::Cut` 的 Base/Tool 含不在白名单的 `Part::Thickness`（其本身按冻结资产导入）且 Cut 保存态 Shape 存在时，静态冻结 Cut 保存态为 `shape-asset: cut-over-frozen-thickness`，不再运行期做两冻结大 BREP 的 `cad.subtract`（library/050 `Cut008` 原 >90s）。
- 残余账本更新（按 N4/N9/N10 基线口径，未批量重跑全量）：预期 **MATCH 481 / NEAR 3 / NOT-RUN 6 / NO-TRUTH 3**（其中 `library/099`、`qq/Gear Box` 同时 TIMEOUT；NO-TRUTH 另有 `library2/089`）。所有有 truth 的 300s TIMEOUT 样本已清零；剩余 12 件非 MATCH 为 3 NEAR（`qq/vishon`、`qq/vishon-women`、`qq/建模010 带二维图`）、6 NOT-RUN（union 退化 3、curveType 1、no-root-BREP 2）、2 NO-TRUTH+timeout、1 NO-TRUTH。
- 测试：`src/candidate-root-brep.test.ts`（6）、`src/equivalence-gate.test.ts`（8）、`src/feature-translate.test.ts`（188）共 202 tests 全绿；`npm run typecheck` 通过。