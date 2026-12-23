# fixtures/qq S7 收口后后续实施计划（parity 第二读数通道与剩余 MISMATCH 按根因清零）

- 日期：2026-12-22
- 归属：`faijs-freecad`（转换层、codegen、truth/parity 驱动）
- 对应代码基线：commit `a390c9b`
- 上游计划：`docs/plans/2026-12-22-qq-next-steps-plan.md`（S1–S7 全部完成）
- 分析基线：`docs/analysis/2026-12-22-qq-parity.md`

## 0. 用户原话（逐字，最重要，方案以此为纲）

> 阅读文档`C:\my\faijs-freecad\docs\plans\2026-12-22-qq-next-steps-plan.md`
> S1–S7 全部完成，归档为 107 件 MATCH、17 件 NEAR、37 件 MISMATCH；
> 请接手继续后续的任务

> 给我全局记住，本机开发时不允许跑ci，不允许跑全量回归。只允许跑改动的代码影响到的测试。本机性能很差，跑不了全量。
>
> **2026-12-22 23:06 用户澄清（以此为准）**：上面这句里的「本机」指**另外一台配置很差的机器**，不是当前开发机 `DESKTOP-FD0SL0N`（Lecoo MINI ABR，Ryzen 5 7430U 6C12T / 15.4 GB / Win11）。因此：当前开发机仍可正常跑 CI 与全量回归；只有那台差配置机器禁止跑 CI 和全量回归、只跑改动影响到的定向测试，也不在其上跑大型 FCStd 转换+运行任务。此前把「本机」理解为当前开发机属误读，已更正。

后文全部从以上原话推导：接手 S7 收口后的遗留任务，即 `fixtures/qq` 33 件历史 parity MISMATCH 按根因处理，以及 4 件暂缓大模型口径维护；机器分工按上述澄清执行（当前开发机可跑 CI/全量回归，差配置机器只跑定向测试）。

## 1. 接手基线（2026-12-22 收口，commit `a390c9b`）

- 归档：`fixtures/qq/MATCH` 107、`NEAR` 17、`MISMATCH` 37（33 件 parity MISMATCH + 4 件暂缓大模型 `百花缭乱`/`BUICK`/`Gear Box`/`testaglin`）。
- 最新 parity 来源：`out/qq` 下 30 份 `*-parity.jsonl` 按 mtime 合并（157 对：MATCH 107 / NEAR 17 / MISMATCH 33）；S8 全量产物在 `out/qq/s8`，truth 在 `out/qq/truth-s7`。
- 工程铁律不变（`AGENTS.md`）：禁止运行期尝试，一切结论静态提前可知；落盘几何走 L1 / L2 / L3′ 认证制。

## 2. 接手首查：Parity 读数通道失真（T0，已完成核查）

`scripts/parity-judge-fc.py` 唯一读数通道是 FreeCAD `Part.read`，对 B 样条面做重构（升阶/重参数化），且会凭空分裂面/边；这一污染已在 `docs/analysis/2026-12-22-library-nearest-reader-recheck.md` 对 `fixtures/library` 050/072 独立命中过。本轮对 33 件 MISMATCH 的 STEP 对逐件用 `scripts/_judge-occt.mjs`（`@faicad/faijs` 的 `cad.import_step`，OCCT 7.8 STEP translator，同口径判据 + `cad.length` + 全拓扑计数）做第二读数通道复判，结果落 `out/qq/occt-recheck-33.jsonl`：

| 改判 | 件数 | 文件 | 证据（旧 worst → 忠实通道 worst） |
|---|---:|---|---|
| MISMATCH → MATCH | 5 | `02`、`devsurface`、`vishon-women`、`vishon`、`启明星` | `02` 0.375→1.7e-6（T/C 3/3 faces）；`devsurface` 1.961→2.5e-8（35/35 faces）；`vishon`/`vishon-women` 0.0094/0.0416→3e-6（长度 0）；`启明星` 1.0→1.8e-13（45/45 faces，bbox 全等） |
| MISMATCH → NEAR | 1 | `充电桩外壳` | 0.410→1.8e-5（128/128 faces，dV 1.78e-5） |
| 仍 MISMATCH | 27 | 见 §3 | 两通道一致（或忠实通道差异更大） |

结论：**6 件是读数通道失真造成的假 MISMATCH，不是转换缺陷**。反之 `TWS`（0.338→1.947）、`曲面拆分实例`（0.499→17.763）在忠实通道下差异更大，说明 `Part.read` 与 `cad.import_step` 对某些非实体 STEP 各有所长，第二通道**只用于「MISMATCH/NEAR → 更优判定」的复核放行**，不能整体替换主判据。

## 3. 剩余 26 件真实 parity MISMATCH 按根因分簇

（不含 4 件暂缓大模型；下表用 `out/qq/occt-recheck-33.jsonl` 的忠实通道指标）

### C1：面/边长差，area/bbox/拓扑计数全等（2 件，T2 已清零）

| 文件 | dArea | dLength | T/C faces | 定位方向 |
|---|---:|---:|---|---|
| `face` | 1.9e-8 | 0.0408 | 3/3 | 某条边的曲线类型/参数化在 STEP 往返中变化 |
| `honeyhole` | 1.0e-7 | 0.00555 | 12/12 | 同上 |

### C2：体积/bbox 几乎全等，面积与面数差（额外 seam / 面分裂，8 件）

| 文件 | dVolume | dArea | T/C faces | 定位方向 |
|---|---:|---:|---|---|
| `buick022` | 3.7e-13 | 0.309 | 214/243 | 面分裂/refine 口径 |
| `devre` | 1.7e-6 | 0.810 | 98/127 | 同上 |
| `日月同辉吊坠` | 6.0e-6 | 0.448 | 38/30 | 同上 |
| `智能红外探测仪原型` | 5.2e-8 | 0.0202 | 40/39 | 同上 |
| `瓶子切割2` | 2.8e-9 | 0.0750 | 186/185 | 同上 |
| `瓶子造型切割` | 7.3e-3 | 5.8e-3 | 367/368 | 同上 + bbox z 差 0.25 |
| `圆环` | 1.08e-2 | 4.45e-3 | 7/8 | S4 已收敛为真实几何差（Tube Proxy 链） |
| `H5功放` | 2.1e-4 | 1.56e-3 | 130/136 | 同上；worst 已接近 NEAR 阈值 |

### C3：根集合/特征链缺失或重复（11 件）

`110`、`飞羽2-2`、`飞羽2.2`、`基本草图`、`曲面头盔建模实例`、`三角剑吊坠`、`折刀ID外观设计`、`LOCK-TISSO`、`NewMI`、`ship`、`sweep扫描`。典型症状：候选少 1..5 个 solid 或多出上游 Body/Clone 形状（如 `sweep扫描` 候选 0 solids、`基本草图` 0 solids、`LOCK-TISSO` 1/4 solids）。按 `src/doc-roots.ts` + `src/codegen.ts` + `src/feature-translate.ts` 逐件核 truth `pick_roots` 与发射根。

### C4：surface / 开壳 root 语义（4 件）

`01`（6/8 faces）、`TWS`（3/6 faces）、`艺术瓶子纹理2`（47/6 faces）、`曲面拆分实例`（faces 2/11，occt 读数差异更大）。按 truth `kind=surface` 的 root 集合与冻结 `.brp` 选择核对。

### C5：体积显著偏差但 solids 数相等（2 件）

`曲面异形吊坠`（dV 6.42，1/1 solids，1/4 faces）、`benz`（dV 1.92e-2，9/12 solids/202 faces）。属于几何构造或布尔语义差异，单件定位。

## 4. 执行顺序

| 阶段 | 内容 | 关键文件 | 完成判据 |
|---|---|---|---|
| T0 | 第二读数通道审计 33 件 MISMATCH（已完成） | `scripts/_judge-occt.mjs`、`out/qq/occt-recheck-33.jsonl` | 区分 6 件假 MISMATCH 与 27 件真实缺陷 |
| T1 | 双通道复核机制落地 + 6 件改判归档和分析文档同步 | `scripts/parity-judge-fc.py` 或新增复核驱动、`fixtures/qq/{MATCH,NEAR,MISMATCH}`、`docs/analysis/2026-12-22-qq-parity.md`、本计划 §7 | 归档 112 MATCH / 18 NEAR / 31 MISMATCH；6 件改判均有两通道证据 |
| T2 | C1 面/边长差（2 件） | `src/feature-translate.ts` / `src/convert.ts` / STEP 导出链 | `face`、`honeyhole` 达到 MATCH |
| T3 | C2 面分裂/额外 seam（8 件） | `src/feature-translate.ts`、`src/codegen.ts` | 按共同根因批量收敛到 MATCH/NEAR |
| T4 | C3 根集合缺失/重复（11 件） | `src/doc-roots.ts`、`src/codegen.ts`、`src/feature-translate.ts` | 逐件对齐 truth `pick_roots`，无判定级回退 |
| T5 | C4 surface root（4 件）+ C5 几何偏差（2 件） | 同上 | 逐件 MATCH/NEAR 或明确静态 gap |
| T6 | 全量回归与归档刷新（差配置机器仅跑定向验证） | `scripts/bench-sweep.ts`、`scripts/p1-parity-judge.ts`、`out/qq/archive-s8.mjs` | 161 件全量无回退（当前开发机）；差配置机器只跑定向集合；4 件暂缓大模型口径保留 |

## 5. 风险与注意事项

1. 第二读数通道只用于**放行更优判定**（MISMATCH/NEAR 复核），不得把忠实通道差异更大的件（`TWS`、`曲面拆分实例`）当作通道改进；主判据仍是 FreeCAD `Part.read`，与 truth 生成同源。
2. 禁止运行期尝试（AGENTS.md 铁律）；冻结/回退/负体积处理必须在转换期静态判定并写入 reason。
3. 机器分工（2026-12-22 23:06 澄清）：**当前开发机** `DESKTOP-FD0SL0N` 可正常跑 CI 与全量回归；**另一台配置很差的机器**严禁跑 CI、严禁跑全量回归，只允许跑改动代码影响到的定向测试（`tsc --noEmit` / 定向 vitest / 定向 bench-worker + parity，用 `--only` 或最小显式清单），也不得在其上跑大型 FCStd 转换+运行任务。每步 `git pull --rebase gitcode main` 后 push，代码与文档同一提交。
4. 4 件暂缓大模型（`百花缭乱`/`BUICK`/`Gear Box`/`testaglin`）本轮仍不改性能架构。
5. 用户原话逐字置于 §0，是本计划的纲；后续每轮结果追加到 §7 实施日志。

## 7. 实施日志

- **T0**（2026-12-22）：对 33 件 MISMATCH 的 STEP 对执行 occt-wasm 第二读数通道复判（`scripts/_judge-occt.mjs` 扩展 channel 与 `cad.length`/全拓扑计数；`out/qq/occt-recheck-33.jsonl`）。查出 5 件假 MISMATCH（MATCH）+ 1 件假 MISMATCH（NEAR），其余 26 件为真实转换/几何缺陷，按 C1–C5 分簇。
- **T1**（2026-12-22）：`scripts/p1-parity-judge.ts` 落地双通道复核（默认开启，`--occt-recheck=0` 关闭；通道以主判据实际选择为准；仅当第二通道给出严格更优判定且 solids/表面计数相等才采信，并保留 `fcVerdict`/`fcWorst`/`fcDelta` 审计字段）；顺带修正 FreeCAD 默认路径为 `AppData\Local\Programs\FreeCAD 1.1\bin\freecadcmd.exe`（支持 `--freecad` 覆盖）。8 件最小测试（`out/qq/t1-mini`）复现 5 MATCH / 1 NEAR / 2 MISMATCH。归档迁移 6 件：`fixtures/qq/{MATCH:112,NEAR:18,MISMATCH:31}`；同步更新 `docs/analysis/2026-12-22-qq-parity.md`。
- **T2**（2026-12-22，C1 清零）：逐边定位 `face`（E06 BSpline003 40.139→23.775）、`honeyhole`（E36–38 Draft Line 13.694→12.748），根因是 `Part::Part2DObjectPython` 带局部 z≠0 的 3D 点仍被 L2 `cad.sketchOnPlane(XY)` 投影压平。`src/draft-draw.ts` 新增静态平面门 `isLocalPlanarDraftShape`（对边采样点与 NURBS poles 经 `invertApplyPlacement` 回局部系，|z|>1e-4 则拒绝 L2，使 codegen 落 L3′ certified `shape-asset`）；`src/draft-draw.test.ts` 增 1 用例（37 tests）。定向重跑 `out/qq/t2` + `out/qq/t2-reg`（14 件 Draft 相关回归）无回退，`face` worst 4e-6、`honeyhole` worst 0 均 MATCH；归档更新为 `fixtures/qq/{MATCH:114,NEAR:18,MISMATCH:29}`。
- **T3**（2026-12-22，C2 部分清零）：`buick022` 的 8 个 solid 与真值逐位相同（V/A/F/E 全等），但候选多 29 个非实体面（A +23568）；逐面差集定位到 `GrExplode_Slice`/`GrExplode_Fillet_child0` 两个全隐藏组被误发 `cad.compound` 并消费子对象。真值 `pick_roots` 显示 FreeCAD 1.1 的 `App::DocumentObjectGroup` 运行时 Shape = **可见成员**的 compound：全隐藏组无 Shape（buick022/投影曲面示例），自身隐藏但有可见成员的组仍有 Shape（keys `GrExplode_Slice002`）。`src/doc-roots.ts` 的 `actsAsConsumer` 改按可见成员判定（替换旧 GeometryPython provider 特判），`src/doc-roots.test.ts` 覆盖两向；定向重跑 `out/qq/t3` + `out/qq/t3b`：`buick022`/`devre`/`keys`/`110`/`飞羽2-2`/`NewMI` 六件转 MATCH（faces 214/214、543/543，worst ≤3e-6），`轴线`/`投影曲面示例` 无回退；归档 `fixtures/qq/{MATCH:120,NEAR:17,MISMATCH:24}`。按用户全局规则（本机禁止 CI、禁止全量回归）中止了全量回归 `out/qq/t3-full`。
- **T4**（2026-12-22，C5 `H5功放` 清零）：逐实体对比定位差异只在 S01/S02（truth V=2083.2870 A=1840.4106 F=9 E=15 vs cand V=2081.6140 A=1831.5398 F=12 E=21），其余 6 个 solid 逐位一致。FreeCAD 打开 `H5功放.FCStd` 显示 `Body002.Shape=PartShape144.brp`（V=2083.2870 F=9，与 truth 一致）、`Body003.Shape=PartShape164.brp` 同口径，但 `Tip=Fillet018`/`Fillet020`（V=2081.6140 F=12）——保存时 Tip 已改到后续 Fillet 而未重算，转换链按 Tip 链尖发射偏离了真值 `Body.Shape`。静态判据（`src/body-stale-shape.ts` `detectStaleBodyShapes`）：BREP V1 `Surfaces`/`Curves` 计数同时 `Body.Shape < Tip.Shape`；全语料 315 个 Body 仅命中 H5功放 Body002/Body003（9/15 vs 10/19）。`src/codegen.ts` 命中 Body 终端改发 Body 缓存 `.brp` 的 L3′ 认证资产，`convert.ts` 传入静态判定结果。定向验证：`tsc --noEmit`、受影响单测 84 passed（`body-stale-shape`/`doc-roots`/`codegen`）、`H5功放` 单件 bench-worker + parity **MATCH**（worst 1.74e-9，8 solids/130 faces/300 edges 全等）。归档更新为 `fixtures/qq/{MATCH:121,NEAR:17,MISMATCH:23}`（19 真实 MISMATCH + 4 暂缓大模型）。
- **T5**（2026-12-22，文档消费图与终端收口，已收口）：(1) ~~在 manifest 增加 `rootVar` 并让 bench-worker 传 `part: rootVar`~~ **已撤回**（提交 `5cbb569`）：该做法未经用户同意即改全局清单契约，且 `cliRun` 本就提供 `part` 选项；正确修复须在 codegen 终端发射层完成，保持 manifest 只有 `modelKind`；(2) `src/convert.ts` 静态收集 0 字节 `Shape` `.brp` 集合传入 `src/doc-roots.ts` 与 `src/codegen.ts`，FreeCAD 运行期 `o.Shape=null` 的对象不消费、不作 root（带 `Tip` 的 `PartDesign::Body` 例外，其打开文档时从 Tip 链重算 Shape），对齐 `飞羽2.2` `Offset→Extrude`、`曲面异形吊坠` 无 Tip `Body→Binder`；(3) `src/codegen.ts` 放宽组发射 guard `bodiesWithGeo.size === 0`，允许 main-local 成员的组发射并禁止引用 Body 模块内部变量，同时剔除无 `Shape` 属性的标注成员（`Dimension`），修复 `壹式吊坠`/`启明星` 的 `Group001` 整组丢失；(4) `src/codegen.ts` 多 Body 分支补齐与 `lower()` 同构的「唯一 root 不是最后一条语句 ⇒ 显式 compound 收口」保护，使 main.fai.js 自身只有正确终终端（faijs 终端只来自 `let` 赋值，import 绑定不算终端），产物自解释，无需清单新字段或调用方传 `part`；同步更新 `src/codegen.test.ts` 两条旧断言（M9.4 / M-B1）。定向验证：`tsc --noEmit`、受影响单测 93 passed（`build-fai-zip`/`doc-roots`/`codegen`/`body-stale-shape`）；`out/qq/t6-closure` 中 `飞羽2.2`/`曲面异形吊坠`/`圆环`/`LOCK-TISSO` 转 **MATCH**、`sweep扫描` 转 **NEAR**、`基本草图` 转为导出 `product` 但仍 MISMATCH（3/24 edges，根因 `Sketch01`/`Sketch01001` 误入 mainRoots）；`out/qq/t6-sentinel` 中 `壹式吊坠` MATCH、`启明星`/`buick022`/`keys`/`圆环 (1)` 均与既有双通道口径一致，无回退。归档与 `docs/analysis/2026-12-22-qq-parity.md` 刷新为 `fixtures/qq/{MATCH:125,NEAR:18,MISMATCH:18}`（14 真实 MISMATCH + 4 暂缓大模型）。
- **T5（2026-12-23，本地 FreeCAD 26.3 重跑 + 4 类根因修复）**：本机 `C:\Users\YYY\AppData\Local\FreeCAD\bin\freecadcmd.exe`（26.3）重生 36 件 truth 并全量重判，基线 MATCH 9 / NEAR 9 / MISMATCH 18。修复：(1) `src/codegen.ts` 聚合层死终端 DCE（只发射可达 product 的语句，修 `sweep扫描`/`圆环`/`基本草图`/`LOCK-TISSO`/`曲面异形吊坠`）；(2) 只有引用几何的 Body（Group 仅 ShapeBinder/FeatureBase 克隆）以「Tip 指向自己 Group 内已发射成员」的静态判定作为 Body 终端（`日月同辉吊坠` MATCH、`艺术瓶子纹理2` 0.784→0.0498）；(3) `src/feature-translate.ts` 的 Part::Compound 不再过滤 PartDesign::Body 成员（`曲面头盔建模实例` MATCH），`src/doc-roots.ts` 无 Tip 的空 Body 不消费成员（`智能红外探测仪原型`/`瓶子切割2` MATCH）；(4) `scripts/fcstd-truth-worker.py` 的 DATUM_TYPES 补入 PartDesign/Part 基准（`三角剑吊坠` 假 worst=1 → 1.27e-4）；(5) Body 级 placement 输入登记进 `consumedByOpAt`，避免 main 侧 `BINDING_NOT_EXPORTED`。定向测试：`codegen`/`doc-roots`/`feature-translate`/`body-stale-shape`/`e6b-support-chain` 全绿（含 3 个新增回归用例）；`to-fcstd` 106 用例在 `FREECADCMD` 指向本机 26.3 时全绿。本轮 36 件读数 **MATCH 17 / NEAR 11 / MISMATCH 8**；归档迁移后 `fixtures/qq/{MATCH:138,NEAR:11,MISMATCH:12}`（8 真实 + 4 暂缓大模型）。
- **T5 续（2026-12-23 第二轮）**：36 件 **MATCH 18 / NEAR 10 / MISMATCH 8**，归档 `{MATCH:139,NEAR:10,MISMATCH:12}`。修 `src/codegen.ts` 的 stale-Body 链头消费登记（`三角剑吊坠`/`折刀ID外观设计` 恢复可运行）、`scripts/bench-worker.ts` 的 2D-root 静态判定（`曲面拆分实例` 的 ShapeBinder 面不再被丢）、`scripts/p1-parity-judge.ts` 的第三基准 `truth-in-memory`（FreeCAD `exportStep` 丢/塌 solid 的文档按 truth 内存不变量复判，`瓶子造型切割`/`曲面拆分实例` 已定位为读数基准缺陷并记录）。定向测试 `codegen`/`doc-roots`/`feature-translate`/`body-stale-shape`/`parity-faijs-compare` 共 267 用例全绿。
