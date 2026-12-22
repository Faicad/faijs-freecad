# fixtures/qq 转换后续实施计划（2D 支持与缺陷修复优先）

- 日期：2026-12-22
- 归属：`faijs-freecad`（转换层、codegen、truth/parity 驱动）；涉及 `../faijs` 内核时单独标注
- 对应代码基线：commit `02c46f1`
- 文档性质：**后续实施计划**（本文不替代 `docs/analysis/2026-12-22-qq-parity.md` 的观测记录）

## 0. 本轮范围与优先级（用户裁决）

1. **P0 优先**：解决 2D 文档（含空文档、纯面/线框、轴线辅助文档）在 faijs 中的合法转换与判定。
2. **P0 优先**：修复已定位的转换器/codegen/内核 bug，包括 42 件根对象重复 MISMATCH、10 件特征语义 MISMATCH、非超时运行期失败以及小模型运行期挂死。
3. **暂不处理**：超大模型运行期超时：`百花缭乱.FCStd`（29.6MB）、`BUICK.FCStd`（19.2MB）、`Gear Box.FCStd`（17.0MB）、`testaglin.FCStd`（6.3MB）。本轮不为它们改性能架构，仅保留归档状态和复现记录。
4. **总目标**：所有 FreeCAD 文档都有合法产物类型与明确判定；转换结果不再因为“没有 solid”或“ZIP 成员过多”而被拒绝；MISMATCH 按根因逐类清零。

## 1. 开工基线（2026-12-22 开始时）

| 状态 | 数量 |
|---|---:|
| 已转换并归档 | 153 / 161 |
| ├ MATCH | 69 |
| ├ NEAR | 14 |
| └ MISMATCH | 70（59 parity MISMATCH + 11 运行期失败/超时） |
| 未转换 | 8（7 个 2D/空/无实体 + `鞋模` ZIP 超限） |

关键缺陷清单：

- **2D/全文档缺口**：7 件被 `product-viability` 的 `no-solid-geometry` / `no-statements` 拒绝；`鞋模` 因 `maxEntries` 限制失败。
- **根聚合 bug（42 件 MISMATCH）**：`main` 根集合按“已发射变量”计算，未按原始文档对象名计算。最直接的证据：
  - `150.FCStd`：`Fusion` 的 `Base=Body`，但 Body 在 main 里是模块导入别名 `assembly`，
    消费关系没有落到 `assembly`，product 变成 `[assembly, Fusion]`，体积精确 2×；
  - `录音笔.FCStd`：`Compound.Links=[Body]` 同理，体积精确 2×；
  - `6060侧滤鱼缸.FCStd`：`Body001.Group=[Clone]`，跨 Body 的 Clone/BaseFeature 链未消费 `Body`；
  - `圆环.FCStd` / `圆环 (1).FCStd`：`Tube`（Python Proxy）+ `SectionCutY` 的来源与 Body 未建立消费边；
  - `ClassA+Surface`、`doorsurface`、`RE-TOP`：中间表面/草图作为额外 root 进入 product，体积不变但 area 偏高。
- **特征语义 bug（10 件 MISMATCH）**：完整椭圆轮廓、`upTo/baseFeature` 拉伸、PolarPattern/Hole 减法、frozen shape 的 Placement、Fillet 容差、AdditiveLoft/Pipe、SubtractivePipe、Array 实例丢失。
- **小模型运行期挂死/失败（应视为 bug，非“大模型超时”）**：
  - `飞羽2-4`（154KB）：`kernel.getVolume` 挂死；
  - `镂空方体吊坠`、`三角剑吊坠`、`启明星`：冻结 `AdditivePipe` 时 eager `meshShape` 挂死；
  - `keys`：负体积 union；`激光探测仪`/`激光探测器二型`：Fillet/Chamfer seam edge。

## 2. P0-1：2D 文档与全 FreeCAD 文档支持

### 2.1 产物契约与可行性判定

目标：把“是否有实体”从唯一放行条件改为显式产物类型。

1. 在 `src/product-viability.ts` 定义并返回：
   ```ts
   type ModelKind = 'solid' | 'surface' | 'sketch2d' | 'annotation' | 'empty';
   type ProductViability = { ok: true; kind: ModelKind } | { ok: false; reason: 'no-statements' | 'no-geometry' };
   ```
   - 纯 2D op（`cad.createSketch`、`cad.profile`、`cad.sketchOnPlane`、`cad.faceFromWire`）放行，`kind='sketch2d'`；
   - 无 solid 但存在 face/shell/wire 的冻结 `cad.import_brep` 放行，`kind='surface'`；
   - 仅 metadata/参考线/轴放行，`kind='annotation'`；
   - 文档无任何对象：`kind='empty'`，不报 `no-statements`。
2. 更新 `src/convert.ts`：不再在 `no-solid-geometry` 直接 return gap；把文档根类型和 `ModelKind` 传给 `generateModel` / `buildFaiZip`，写入 `manifest.json` 的 `modelKind`。
3. 同步修改 `src/product-viability.test.ts`、`src/convert.test.ts` 中断言“2D ⇒ no-solid-geometry”的旧用例，改为断言 2D 放行和 `kind`。

**验收**：`13`、`Cure`、`Helloworld4_`、`main`、`26`、`侧面花纹尝试`、`轴线` 不再在转换入口被拒绝。

### 2.2 Sketch-only 文档（`13`、`Cure`、`Helloworld4_`、`main`）

1. 在 `src/convert.ts` 收集独立草图根：Body 内没有 3D 特征（Pad/Pocket/…) 的 Sketch，不再因为没有消费者而从 `sketchInputs/sketchContours` 丢弃。
2. 在 `src/codegen.ts` 为这些草图生成 `cad.createSketch`；闭合轮廓优先 `cad.profile` / `cad.sketchOnPlane({ as: 'face' })`，开放轮廓保持 `as: 'wire'`；保留约束投影和外部几何引用。
3. 处理 `Image::ImagePlane`（`13`）为 reference metadata，不进入几何 parity。
4. 运行 `cliCheck` / `cliRun` 验证：产物可加载、可执行，2D 形状可作为无 solid 的 terminal 导出。

**回归夹具**：4 个 Sketch-only 文档逐个跑 `bench-worker`，断言 `ok=true`、`ran=true`、manifest `modelKind='sketch2d'`。

### 2.3 纯面/线框与复合体（`侧面花纹尝试`）

1. 复用 `src/rebuild/brep-analytic.ts` 的 no-solid face/shell/wire 分桶：可解析平面面走 L2 `cad.sketchOnPlane`/`cad.faceFromWire`；不可解析但已认证的冻结 `.brp` 走 L3′ `cad.import_brep`。
2. 检查 `Part::Compound` 成员全部为 face/wire 时不要求 solid，product 用无 solid compound 表示。
3. 为 `侧面花纹尝试` 建立目标：18 个 Part::Feature + 3 个 Compound 全部进入 faithful 2D 产物，area/bbox/face-edge 数量与 truth 对齐。

### 2.4 轴线/测量辅助文档（`轴线`）

1. 解析 `App::GeometryPython`、3 个 `Part::FeaturePython` 的实际 Shape；若为 line/wire/point，映射为 faijs 参考线/曲线或冻结 2D 资产。
2. `Measure::MeasureLength`、DocumentObjectGroup 仅写 metadata，不参与几何 parity；若最终只有 metadata，`modelKind='annotation'`。
3. 补一个单测验证 `轴线` 输出包含参考几何且不因无 solid 报错。

### 2.5 空文档（`26`）

1. `modelKind='empty'`：生成合法 `product.fai.zip`，main 不发射几何 op（或按 faijs 契约导出空 assembly），manifest 标记 `empty: true`。
2. truth 侧对空文档写出结构标记（0 objects / 0 solids / 空几何）；parity 对双方空文档判定 MATCH。

### 2.6 truth / parity 的 2D 与 surface 通道

1. `scripts/fcstd-truth-worker.py`：
   - 收集 Sketch.Shape、Part face/shell/wire、App::GeometryPython 的边/线几何；
   - 导出与 3D 同等可判定的文件（STEP/IGES 支持 shell/wire，必要时保存 BREP 文本副本）；
   - `truth.jsonl` 增加 `kind`、`faces`、`wires`、`edges`、`area`、`length`、`bbox`、`center`；`solids=0` 时 volume 记为 `null`/不可用而不是错误值。
2. `scripts/parity-judge-fc.py` 与 `scripts/p1-parity-judge.ts`：
   - 按 `modelKind` 选择通道：`solid` 保留 volume/area/bbox/center；`surface`/`sketch2d`/`annotation` 比较 area/length、bbox、center、面/边数量；`empty` 比较是否双方为空；
   - 0-solid 文档不再用有符号体积判错（覆盖 `01`、`honeyhole`、`TWS`、`vishon`、`vishon-women` 等 7 件 surface MISMATCH）。
3. `scripts/bench-worker.ts` / cliRun：2D 产物走无 solid STEP/几何导出，不调用 `solidVolumeOf`；超时逻辑只对真实模型执行。

### 2.7 ZIP 成员上限（`鞋模`）

1. 定位 `src/unpack.ts` / `build-fai-zip.ts` 的 `maxEntries`（当前超 9999 报 `not-zip`），改为流式 ZIP 读取：
   - 只强制解析 `Document.xml` 和根形状引用的 `.brp`；
   - 对 13986 个成员使用流式/按需解压，避免一次性全部载入内存；
   - 保留合法坏 ZIP 的 `not-zip` 错误判定。
2. `鞋模` 有 3496 个对象（3494 个 `Part::Feature` + Compound + FeaturePython）：优先按根 Compound 冻结/分块转换；设置内存上限和超时后落 `MISMATCH` 或成功进入 parity，不允许因 ZIP 限制直接未转换。
3. 补单测：>=10000 成员的小 ZIP 能读取，非 ZIP 仍拒绝。

## 3. P0-2：bug 修复

### 3.1 根聚合 bug（42 件 MISMATCH，最高优先级 bug）

根因：`src/codegen.ts` 当前在“发射后的变量名”层面判断消费，Body 输出的变量名在 main 中是 `assembly`/`<Body>_out`，文档里的 `Body`/`Base`/`Links` 无法对应；同时 Body.Group、跨 Body BaseFeature、Python Proxy 来源仍可能漏边。

实施步骤：

1. 在 `src/codegen.ts`（或新 `src/doc-roots.ts`）实现纯函数 `resolveDocumentRoots(doc)`：
   - 从原始对象名构造完整消费图：遍历所有属性节点，覆盖 `Link` 的 `value` 与 `obj`、`LinkSub`、`XLink`/`XLinkSub` 的 `name`、`LinkList`/`XLinkSubList`、`Objects`、`Links`、`Base`、`Tool`、`BaseFeature`、`Group`、`Support`、`BoundaryEdges`；
   - 将 `PartDesign::Body` 作为其 Group/BaseFeature 成员的消费者，并记录 Body.Tip 到模块导出别名（`assembly` / `<Body>_out`）的映射；
   - `Part::FeaturePython`/`App::FeaturePython` 的动态来源（如 Proxy 生成的 Base/Links）按静态可得属性入图；判不了时显式 gap，不猜边。
2. 修改 main root 生成：**先按文档对象名得到 root 集合，再映射到发射变量/模块导出**；一个 Body 导出被任意 root 对象消费（如 `Fusion.Base=Body`、`Compound.Links=[Body]`、Clone/BaseFeature）时，不得直接加入 product。
3. 处理根输出去重：同一文档 root 对应多个同名/派生 Shape 时只保留 truth 语义的根（如 `圆环` 的 `Body` vs `Tube`/`SectionCutY`），并补 `App::Link`、`Clone`、`Slice`、`BooleanFragments` 的 provenance 边。
4. 回归顺序：先覆盖已验证代表件，再批量扫清单：
   - `150`（Fusion.Base=Body）
   - `录音笔`（Compound.Links=[Body]）
   - `6060侧滤鱼缸`（Body001.Group Clone）
   - `圆环` / `圆环 (1)`（Tube/SectionCutY）
   - `VELUES吸顶音箱`、`110`、`ClassA+Surface`、`doorsurface`、`RE-TOP`
   - 通过后用同一逻辑重跑 §5 中 A 类 42 件，目标是 solids/体积不再出现整数倍重复。

### 3.2 特征语义 bug（10 件 MISMATCH）

| 优先级 | 文件 | 根因 | 实施动作 | 验证目标 |
|---|---|---|---|---|
| P0 | `5.5椭圆` | 完整椭圆 `a0/a1` 生成 `undefined`，旋转 −90° 的长轴丢失；bbox y ±27.5→±17.5 | 修 `src/convert.ts`/`feature-translate.ts` 完整椭圆轮廓：保留 `angle` 或用两段闭合弧表示，禁止 undefined 角度槽 | volume 200560±1e-5，bbox y=±27.5 |
| P0 | `65-34` | `Pad001` 使用 `upTo:'last'`+`baseFeature`，方向/范围错误，zmin 变成 −51.6 且 volume +39.7% | 审 Pad 分支：`baseFeature` 只作参考面/链，不重复并入已 union 的 Pocket；限制 upTo 结果范围 | volume 150108，zmin≈0 |
| P0 | `007` | PolarPattern 复用 `Hole.AddSubShape`，`subtract(Hole, pattern)` 基体归属/首孔重复 | 核对 AddSubShape 是否含首实例，按 FreeCAD Occ/角度语义修订 pattern 工具与减法基体 | volume 142840，bbox 不变 |
| P0 | `猫爪按摩仪` | 冻结 Shape 的 Placement 未应用/重复应用，bbox 与 center 偏 31% | 统一 frozen asset 的 frame 处理（`prePlacedAssets` 只施加一次 Document Placement），核对 body 链坐标 | volume 74252，bbox/center 一致 |
| P1 | `山峰吊坠` | Fillet/圆孔布尔曲线容差或 Refine 与 FreeCAD 有差异，volume +0.075% / area +0.73% | 对齐 kernel tolerance/Refine，必要时对该 frozen dressup 使用精确 Shape 回退 | worst ≤1e-3（NEAR 或 MATCH） |
| P1 | `bwbpt10-b` | AdditiveLoft/Clone2D 截面放大，bbox x/y +2.8% | 检查 Loft sections 与 Clone2D 变换，必要时冻结终端 Body | volume/bbox 对齐 |
| P1 | `bwbpt19 - 副本` | 冻结管体链多带上游 Revolution 形状，xmax 61.5→64.0 | 核对 root 消费和 Body terminal，确保只输出 Body 终端 Shape | volume 201796 |
| P1 | `扇叶` | AdditivePipe + PolarPattern 叠加，volume +14% | 校对 pattern 轴/角度与 pipe 冻结体 AddSubShape，必要时冻结终端 | volume 43602 |
| P1 | `龙骨扫掠2版（非svg）` | SubtractivePipe 几何把几乎全部材料切掉（volume 1.63e6→0.046） | 检查扫掠轮廓/自交与切减方向；无法静态保证时使用经认证的冻结终端 Shape | volume/bbox 对齐 |
| P1 | `电磁线圈` | Array/PolarPattern 51 solids 只剩 2，疑似 DCE 误剪或 pattern 终端未展开 | 检查 DCE 对 pattern/tool 的可达性，保留全部实例；核对 `Body_out` | truth 51 solids |

### 3.3 小模型运行期 bug（不算大模型超时，需修）

1. **`keys` 负体积 union**：
   - 在 `feature-translate.ts`/`product-viability` 静态检测 `Part::Fuse` 输入的 signed volume < 0 或开放壳；
   - 对 `Fusion` 使用负向 shell 规范化或冻结终端 Shape（静态判定，不走运行期 try/catch）；
   - 回归：`keys` 运行成功，parity 至少不出现负体积异常。
2. **`激光探测仪` / `激光探测器二型` seam edge**：
   - 在 PartDesign Fillet/Chamfer 发射前，从 base Shape 拓扑静态识别 seam/degenerate edge（仅 1 个邻接面）；
   - 命中时走冻结 Shape 回退，或按邻接边重映射并记录 reason；
   - 回归：两件 `cliRun` 成功，不再报 `seam edge`。
3. **`飞羽2-4` getVolume 挂死（跨 `../faijs` 内核）**：
   - 最小复现 Boolean.Shape（1 solid / 39 faces / 94 edges，FreeCAD volume 12539.8985）；
   - 分析 `kernel.getVolume` 对复杂 fuse 的积分路径，改用/修复 OCCT GProp 体积计算并加计算超时保护；
   - 转换侧 measure 不对已冻结/已测体积的 Shape 重复调用。
4. **AdditivePipe冻结核 eager mesh 挂死（`镂空方体吊坠`、`三角剑吊坠`、`启明星`）**：
   - `../faijs` 的 `import_brep/solidToShape` 不因导入触发 `meshShape`；网格只在显示或显式请求时 tessellate；
   - 冻结体直接复用 BREP，STEP 导出与 measure 不依赖 mesh；
   - 回归：4 个 Body 导入 < 2s，cliRun 不超时。

### 3.4 `鞋模` ZIP 上限 bug

已列在 §2.7（属于全文档支持 + 解析 bug，优先于大模型性能）。

## 4. 明确暂缓：大模型超时

以下 4 件本轮**不处理**，只保留当前 `MISMATCH` 归档与转换/运行日志；待 2D、根聚合、特征 bug 和小模型内核 bug 清零后再单独立项：

| 文件 | 大小 | 现状 |
|---|---:|---|
| `百花缭乱.FCStd` | 29.6MB | 转换 ~13s 成功，cliRun/FreeCAD 超时 |
| `BUICK.FCStd` | 19.2MB | 转换有复杂度守卫，cliRun 超时 |
| `Gear Box.FCStd` | 17.0MB | 大型装配超时 |
| `testaglin.FCStd` | 6.3MB | main 61 条语句运行超时，待 DCE/性能专项 |

## 5. 执行顺序与提交拆分

每步只跑对应单步验证（`tsc --noEmit` / 定向 vitest / 定向 bench-worker+parity），不跑整条 CI；每步 `git pull --rebase gitcode main` 后 push，代码与文档同一提交。

| 阶段 | 内容 | 关键文件 | 完成判据 |
|---|---|---|---|
| S1 | 2D 产物契约 + viability 放行 | `src/product-viability.ts`、`src/convert.ts`、`src/codegen.ts`、相关测试 | 2D 单元测试绿；`13/Cure/Helloworld4_/main/26/侧面花纹尝试/轴线` 转换 ok |
| S2 | truth/parity 2D/surface 通道 | `scripts/fcstd-truth-worker.py`、`scripts/parity-judge-fc.py`、`scripts/p1-parity-judge.ts`、`scripts/bench-worker.ts` | 7 件 2D/空文档有 truth 并完成归档，0-solid surface 不再按体积误判 |
| S3 | ZIP 流式/上限 + `鞋模` 尝试 | `src/unpack.ts`、`src/build-fai-zip.ts`、测试 | 超 9999 成员可解析；`鞋模` 有合法产物或明确几何 gap |
| S4 | 根聚合 bug 修复（A 类 42 件） | `src/codegen.ts`（或新 `src/doc-roots.ts`）、`src/feature-translate.ts` | 9 个代表件 MATCH/NEAR；A 类重复根清零或收敛到真实几何差异 |
| S5 | C 类特征 bug（10 件） | `src/feature-translate.ts`、`src/convert.ts`、`src/codegen.ts` | 各件 parity 达到 MATCH/NEAR，回归样本不回退 |
| S6 | 小模型运行期 bug（`keys`、seam、`飞羽2-4`、AdditivePipe mesh） | `src/feature-translate.ts`、`src/codegen.ts`、`../faijs` 内核 | 6 件 cliRun 成功、无 stdout 挂死 |
| S7 | 重跑 qq 全量（跳过 4 件大模型）并更新归档/文档 | `fixtures/qq/{MATCH,NEAR,MISMATCH}`、`docs/analysis/2026-12-22-qq-parity.md` | MATCH/NEAR 提升，MISMATCH 清单按新根因更新 |

## 6. 风险与注意事项

1. **禁止运行期尝试**：所有回退/冻结/负体积处理必须在转换期静态判定并写入 reason，不在运行期 try/catch 兜底。
2. **truth root 语义单一来源**：不要另起一套近似规则；`resolveDocumentRoots` 应和 `scripts/fcstd-truth-worker.py` 的 root 规则逐条对照，并用 150/录音笔/6060/圆环等做双栏断言。
3. **2D 契约先核实 faijs API**：若 `cad.compound` 不接受 Sketch 输出，统一用 `cad.profile`/`cad.sketchOnPlane(as:'wire'|'face')` 产物和显式 `sketches` 导出，不能把 Sketch 当 solid 强塞。
4. **跨仓改动单列**：`getVolume`、eager mesh 属于 `../faijs` 内核，提交时在 faijs-freecad 侧同步升级依赖并记录对应提交号。
5. **超时测试隔离**：只对目标文件 `--only` 单跑，避免再次启动全量 sweep 长时间占用；大模型超时不在本轮重复跑。
## 7. 实施日志

- **S1**（`fe287bc`）：ModelKind 契约（solid/surface/sketch2d/annotation/empty），7 件 2D/空/面文档全部 converted+ran。
- **S2**（`c0fe03a`）：truth 增 kind/shape_invariants/pick_sketch_roots/empty_record；parity 改 `Part.read` 读 STEP 并按 `FAIJS_CHANNEL` 分流（surface/annotation 比 area/length/bbox/center+计数；sketch2d 比 length/bbox/center；empty 双方空即 MATCH）。
- **S3**（`4cd59da`）：`FCSTD_UNPACK_LIMITS`（100k 成员 / 1GiB）+ `readZipTotals` 中央目录预检 + `too-large`；鞋模 13,986 entries 转换运行成功（kind=surface，31.9s）。
- **S4**：新增 `src/doc-roots.ts`（`resolveDocumentRoots`：文档对象级消费图，`NON_CONSUMING_TYPES` 对齐 truth pick_roots）+ `src/doc-roots.test.ts`（5 tests）；`codegen.ts` 接入：main 根集合在 mainPending→mainCalls 时按 `headToTerminal` 映射文档消费名，`isMainRoot`/`activeBodyTerms` 排除 `docGraph.consumed`；E6b revive 循环跳过 `Sketcher::SketchObject`（RE-TOP 的 Sketch/Sketch002 不再进 compound）。代表件 re-bench + parity：150 / 录音笔 / 6060侧滤鱼缸 / ClassA+Surface / VELUES吸顶音箱 / 109 / RE-TOP = MATCH，doorsurface = NEAR；圆环 worst 1.78→0.0108（Body 几何体积 3533.4 vs truth 3495.6，属真实几何差异）、圆环 (1) 与 110 仍 MISMATCH（单文件 revive 的 App::Link/ShapeBinder 链与跨 Body Boolean 属特征语义，转入后续）；`src/codegen.test.ts` 67 tests、`src/doc-roots.test.ts` 5 tests 通过。

- **S5**：`5.5椭圆`、`猫爪按摩仪`、`激光探测器二型` 经 S1–S4 后已 MATCH；其余 8 件（`65-34`/`007`/`bwbpt10-b`/`bwbpt19 - 副本`/`山峰吊坠`/`扇叶`/`龙骨扫掠2版（非svg）`/`电磁线圈`）仍为特征语义 MISMATCH，本轮未修，保留在 §3.2 表。
- **S6**：降并发重跑后 `激光探测仪`、`激光探测器二型`、`飞羽2-4`、`镂空方体吊坠`、`三角剑吊坠`、`启明星` 全部 converted+ran（2–28s），其中 4 件 MATCH；`keys` 仍运行期失败（`union` 负体积 −615353）未修；`3D02-05` 300s 超时。
- **S7**：156 件重跑（跳过 4 件大模型；首轮 jobs=6 的 40 件超时用 jobs=2/timeout=300 重试合并），154 对 parity：MATCH 84 / NEAR 15 / MISMATCH 55；合并 truth 于 `out/qq/truth-s7`（11 件非 solid 用新 worker fresh truth）；归档重建 `fixtures/qq/{MATCH:84,NEAR:15,MISMATCH:56}`；同步更新 `docs/analysis/2026-12-22-qq-parity.md`。

- **S5 续查（2026-12-22 第二轮）**：`13`/`Cure`/`Helloworld4_` sketch2d MISMATCH 已定位到静态根因：`cad.createSketch`（face/wire 两种形态都）只导出 `extractContours` 找到的闭合环；真值 `Sketch.Shape` 是草图全部非构造边（如 `Helloworld4_`：13 边 / 3 wire，包含 11 边的开放链；候选仅剩 2 个圆 r15/r10，L=157.08 vs 700.42）。修法方向：sketch2d 独立草图按 canonical geoms 逐段（line/arc/circle）用 `cad.sketchOnPlane(..., as:'wire')` 导出全部边并 compound，而不是依赖 createSketch 的闭合环。`轴线`：真值仅 `Line`（1 边 L=3000），候选 `Group(Axis002,Axis001)` 仍作 root 并多出 2 条长线（L=306000）；truth `roots` 为空（surface 分支），需核对 `App::DocumentObjectGroup`/`Measure::MeasureLength` 在 truth pick_roots 的消费口径。

- **S5 续查（2026-12-22 第三轮，代码 `src/codegen.ts` + `src/convert.ts`）**：sketch-only 文档提前告知 codegen `modelKind='sketch2d'`；独立草图在 `cad.createSketch` 之外逐段发射 `cad.sketchOnPlane(..., as:'wire')` 边 wire（line/arc/circle 各自 contour），并 compound 为 `assembly`（docConsumes 消费边 wire 使 assembly 成为唯一 root）。验证（`out/qq/sk2` + parity）：`13` MATCH（L 1018.02）、`Helloworld4_` MATCH（L 700.42）、`main` 保持 MATCH；`Cure` 仍 MISMATCH（候选 232.1 vs 真值 304.5）：Sketch002 含 1 条非构造 bspline 边（L=72.4）尚未支持（未知图元目前让整条草图跳过边发射，3 个圆为 construction 且点忽略）。`two-d-contract-e2e.test.ts` 增断言（8 tests 绿），归档目录 13/Helloworld4_/main→MATCH、Cure→MISMATCH 已刷新。

- **S5 续查（2026-12-22 第四轮）**：`sketch2dEdgeContours` 增 bspline 支持（canonical poles/knots/degree/periodic/weights → DraftSplineSegment：展开 knot 转 distinct+multiplicities，first/last 取首末 knot，端点优先 x1..y2 否则首末 pole），走 `cad.sketchOnPlane(as:'wire')`。`Cure` 转 **MATCH**（L 304.5、E 13）；sketch2d 四件 `13`/`Cure`/`Helloworld4_`/`main` 全 MATCH（out/qq/sk2-parity.jsonl）；归档 Cure 移入 `MATCH/`。

- **S5 续查（2026-12-22 第五轮，`轴线.FCStd`）**：根因两条——(1) `App::DocumentObjectGroup` 在 FreeCAD 1.1 有运行时 Shape（成员 compound，轴线.Group E=2 L=303000），它消费 Group 成员，自身又被 `App::GeometryPython`（BuildingPart）消费，truth 的 pick_roots 因此只剩 `Line`；(2) 单文件无 Body 路径走 `lower()`，`isRootOut` 只查代码层 inputs/docConsumes，未接入 S4 的 `docGraph.consumed`。修法：`NON_CONSUMING_TYPES` 移除 `App::DocumentObjectGroup`；`lower()` 增加 `docConsumed` 参数并在 `isRootOut` 里排除被文档对象消费的 `c.source`；唯一 root 不是最后语句时显式 `let assembly = cad.compound({ members: [root] })` 收口（否则 cliRun 导出末尾的已消费 Group）。`doc-roots.test.ts` 增 轴线 场景用例（6 tests）；验证 `轴线` MATCH（T/C 均 L=3000 E=1，worst 0）；回归 33 件（S4 代表 + sk2 + s5 + 轴线）：17 MATCH / 1 NEAR / 10 MISMATCH（与修复前一致，无回退），`飞羽2-4`/`三角剑吊坠`/`启明星` 本轮单跑超时、`keys` 仍运行期失败。

- **S5 续查（2026-12-22 第六轮，`bwbpt10-b.FCStd` + 分组口径修正）**：`bwbpt10-b` 根因是 Draft 对象 `Clone2D005` 的 `.brp` 带顶层 `Locations`（与对象 Placement 同一矩阵），kernel 取点返回世界坐标而被当成局部 `(x,y)` 读（YZ 平面椭圆变成常数 x、错位 y），`sketchOnPlane` 平面再套一次 Placement 导致 bbox y −65.5..61.5（真值 −61.5..61.5）且多一块平面面积（多出 face 294，area 123648 vs 123354）。修法：`draft-draw.ts` 新增 `draftPointMapper(placement)`（世界点经 `invertApplyPlacement` 回到草图 2D 帧，对 line/arc/circle/bspline/兜底 wireframe 全部取点生效），`convert.ts` 先算 placements 再抽取 DraftDrawing 并传入；`extractDraftDrawing` 记录 `wireOnly`（源 Shape 无 FACE），`codegen.ts` 对「独立未被消费 + wireOnly」的 closed contour 改发 `as:'wire'`（真值也是 Wire）。验证 `bwbpt10-b` MATCH（worst 7.5e-8，bbox 精确一致，area 123354.787 vs 123354.796）。
本轮回归还暴露第一轮 `DocumentObjectGroup` 全局可消费的副作用：`投影曲面示例` 的 `GrExplode_*` 组无运行时 Shape（InList 空），却把 `Slice_child0`/`Body001_child0_child0` 误判被消费，MATCH→MISMATCH(0.825)。修正为 `doc-roots.ts` 的 provider 特判：仅被 `App::GeometryPython` 引用的 DocumentObjectGroup 才消费/可作根（轴线 Group 仍成立，GrExplode 恢复不消费）。重跑 24 件 Draft 相关回归：`bwbpt10-b` 转 MATCH，`投影曲面示例` 恢复 MATCH(3.3e-6)，`honeyhole` 0.173→0.0055、`瓶子切割2` 0.1747→0.0746、`壹式吊坠` 0.283→0.204 改善；无判定级回退；`docs/analysis/2026-12-22-qq-parity.md` 待 S7 全量重跑后统一刷新。

- **S5 续查（2026-12-22 第七轮，`65-34.FCStd`）**：真值 Body 150107，候选 209710（bbox z 候选多出 −51.6）。根因 `Pad001`（Type=UpToLast，Reversed，草图法向斜向 (0.5,0,−0.866)）走 `upTo:'last'`，内核 `'last'` 用 base bbox 远端投影面裁切（越出支撑体到 z=−51.6），FreeCAD 实际止于支撑体最后面（z=0）；FCStd 1.1 的 PartDesign 特征已存 `Shape`（Pad001.Shape.brp V=139893.65 bbox z −15.2..60 与真值一致）。修法：`feature-translate.ts` UpToLast 分支在法向斜向（≥2 非零分量）且存在冻结 `Shape` 时静态按 L3′ 导入该特征 Shape（reason `shape-asset: pad-uptolast-oblique-bbox-overshoot`），`l3-prime.ts` 增对应 l1/l2 声明；轴对齐 UpToLast 仍走内核参数路径。验证 `65-34` MATCH（worst 2.0e-6）；`feature-translate.test.ts` + `l3-prime.test.ts` 173 tests 绿；全 qq 语料仅 `65-34` 使用 `upTo:'last'`（grep 旧 s7 产物）。

- **S5 续查（2026-12-22 第八轮，`扇叶.FCStd` 根判定）**：`doc-roots.ts` 跳过隐藏属性（`_Body`）与 `Context`（App::PropertyXLink，FreeCAD 不进入 InList）；Binder 的两个 XLink 不再把 Body 误判为 consumed，`resolveDocumentRoots` 恢复 `roots=['Body','PolarPattern']`（与 truth 一致），`doc-roots.test.ts` 7 tests 绿。几何侧尚未解决：truth PolarPattern 体积 37519.894 = **5 份**旋转副本的 fuse（FreeCAD 极阵列省略恒等副本，且本文件 `BaseFeature=Pad` 不含原件 AdditivePipe 的叶片），当前发射 `base(AdditivePipe) ∪ circularPattern(AdditivePipe,6)` 为 6 份（43726.047）；后续需让极阵列按 FreeCAD 语义发「基体 ∪ k=1..occ−1 副本」且正确解析 BaseFeature。本轮先提交根判定修复。

- **S5 续查（2026-12-22 第九轮，`bwbpt19 - 副本.FCStd` + `圆环 (1).FCStd`）**：Document.xml 的 `<Objects>` 索引记录保存态重算标志（`Touched`/`Invalid`/`Error`），此前解析只取 type 索引而丢弃。`bwbpt19` 的 `Sketch002` 为 `Invalid="1"`（redundant constraints），`AdditivePipe` 为 `Touched="1"` 且 Tip=AdditivePipe；真值 pipeline recompute 后 AdditivePipe 失败、Body 停留在前一有效特征 `Revolution`（V=201796.427）。修法：`document.ts` 解析对象 `state`；`feature-translate.ts` 对「`state.touched` 且链接上游含 `state.invalid`」的特征返回 `preserved-only`（reason `feature-recompute-failed:invalid-dependency:<name>`），不导入 stale `.brp`，Body 链头保持前一有效特征。验证 `bwbpt19` **MATCH**（worst 4.7e-14，V/A/bbox 精确一致）；顺带 `圆环 (1).FCStd` 由 MISMATCH(1.76) → **MATCH**（worst 1.5e-13，Hole Invalid 同机制）；回归其余 4 件 Invalid 相关（`H5功放`/`飞羽2.2`/`尝试6`/`龙骨扫掠2版`）判定与数值均不变。`feature-translate.test.ts` 162 tests + `tsc` 绿。

- **S6 续查（2026-12-22 第十轮，`keys.FCStd` 负体积 union）**：`Connect003_solid`（Part::Feature）冻结 `PartShape23.brp` 是反向后壳实体（FreeCAD 探针 V=−481554.53，solids=1 但 invalid），`Fusion`（Part::MultiFuse）以它为操作数，运行期 `cad.union` 负体积不变量拒绝。修法（静态判定，无运行期尝试）：`convert.ts` 对 `Part::Feature` 的 gap 型冻结 Shape 在转换期用 OCCT 内核读 `.brp` 体积，体积 <0 记入 `negativeSolidAssets`；`feature-translate.ts` 的 `Part::MultiFuse` 分支静态过滤负体积操作数，余 1 个发 compound-of-one、余 ≥2 个发 union，全负则 preserved-only（reason `multifuse-filter-negative-solid`）。验证 `keys.FCStd` bench converted+ran 成功（**ok=True ran=True**，运行期无异常，114s）；`tsc --noEmit` 绿。

- **S7/S8 全量重跑与归档刷新（2026-12-22 第十一轮）**：跳过 4 件大模型（`百花缭乱`/`BUICK`/`Gear Box`/`testaglin`），其余 157 件用 `scripts/bench-sweep.ts --out out/qq/s8 --jobs 3 --timeout 300` 全量转换+运行，156 件 converted+ran（`3D02-05` 仍 300s 超时；`keys` 单独 600s 重试 ok/ran 121.6s）。`p1-parity-judge.ts --truth out/qq/truth-s7 --run out/qq/s8` 得 **MATCH 101 / NEAR 16 / MISMATCH 39**（S7 基线 84/15/55；+17 MATCH、+1 NEAR、−16 MISMATCH，无判定级回退）。`out/qq/archive-s8.mjs` 重建归档：`fixtures/qq/{MATCH:101,NEAR:16,MISMATCH:44}`（MISMATCH 含 `3D02-05` timeout 与 4 件暂缓旧归档）；同步重写 `docs/analysis/2026-12-22-qq-parity.md`（S8 口径、NEAR/MISMATCH/非 solid 清单、S5/S6 修复摘要与剩余待办）。

- **S5 续查（2026-12-22 第十二轮，`电磁线圈.FCStd`）**：Draft Array 极阵列 `Fuse=false` 不再发 `cad.circularPattern`，改为逐副本 `cad.place` + `cad.compound`（reason `draft-array-polar-unfused`）；`codegen.ts` 保留 Body 内松散根 helper、不把内部 head 误 remap 到 Body 终端、对复用 fanout 变量自动 `.keep()`，并为与 main 共享 BREP handle 的活动 Body 终端插入 rootcopy 防止 OCCT compound 去重。验证 `电磁线圈` **MATCH**（worst 7.44e-14，solids 51 相等）。回归：`feature-translate.test.ts` + `src/coil-array-e2e.test.ts`。
- **S5 续查（2026-12-22 第十三轮，`扇叶.FCStd`）**：松散 `PolarPattern`（不在 Body.Group且原件共享 BaseFeature、均 additive）按 FreeCAD 语义只生成 k=1..occ-1 旋转副本并顺序 union（reason `polar-pattern-loose-exclude-identity`），不含恒等原件；Body 内极阵列保持 `cad.circularPattern`。验证 `扇叶` **MATCH**（worst 4.59e-9，2 solids 对齐）。回归：`feature-translate.test.ts` + `src/shanye-polar-e2e.test.ts`。
- **S5 续查（2026-12-22 第十四轮，`007.FCStd`）**：`PartDesign::Hole` 的保存态 `AddSubShape` 几何错位（bbox 与真实钻孔不符），PolarPattern 拿到错误刀体。`planPatternOriginals` 对 Hole 静态用 `subtract(BaseFeature.Shape, Hole.Shape)` 还原被挖掉的刀体（冻结导入 `Fillet.Shape`，Hole 自动 `.keep()`），再交给 `cad.circularPattern`。验证 `007` **MATCH**（worst 3.06e-7，V 142840.434 vs 142840.390）。回归：`src/hole-pattern-e2e.test.ts`；定向 tsc + 248 tests 绿。

- **S5 续查（2026-12-22 第十五轮，`山峰吊坠.FCStd`）**：`PartDesign::Pocket` 的 `Direction=(-1,0,0)` 与草图法向 `(-0.9397,0,0.342)` 不平行；保存态 `Pocket.Shape`（PartShape15）是沿 Direction 拉伸圆轮廓得到的斜拉伸面（SurfaceOfExtrusion），而 `cad.extrude` 只能沿草图法向，旧候选切出错误方向刀体（差集互差约 4 mm³）。修法：Pocket 分支静态检测 `Direction` 与草图法向不平行且保存态 Shape 可用时走 L3′ 冻结 `shape-asset: pocket-direction-off-profile-normal fallback`。验证 `山峰吊坠` **MATCH**（worst 6.00e-9，V 314.86134246 vs 314.86134212，33 faces/73 edges 相等）。回归：`src/shanfeng-pocket-e2e.test.ts`；定向 tsc + 246 tests 绿。

- **S5 续查（2026-12-22 第十六轮，`龙骨扫掠2版（非svg）.FCStd`）**：`SubtractivePipe` 标记 `Touched="1"`（无 Invalid 链接）但保存态 Shape 是未完成计算的残片（V≈0.046 mm³，3 faces），BodyBottom 保存态 Shape 等于前一有效特征 Pad（V=1632761.95，3 faces/3 edges，几何差集为 0）；旧实现按通用 shape-asset 导入残片，候选体积 0.046 vs 真值 1.633e6。修法：`feature-translate.ts` 对 `state.touched` 的 `PartDesign::SubtractivePipe` 静态返回 preserved-only（reason `feature-recompute-pending:subtractive-pipe`），Body 链头停在 Pad。验证 `龙骨扫掠2版（非svg）` **MATCH**（worst 1.26e-13，V/A 完全相等）。回归：`src/longgu-touched-pipe-e2e.test.ts`；定向 tsc + 246 tests 绿。

- **S6 续查（2026-12-22 第十七轮，`keys.FCStd`）**：根因是 `App::DocumentObjectGroup` 的可见性语义与 InList 消费规则。FreeCAD 1.1 组只在存在可见成员时有运行时 Shape（Shape = 可见成员 compound）；全隐藏组既不做 truth root 也不消费成员。旧实现把所有非空组都发 `cad.compound` 并消费全部成员，导致多出全隐藏组几何、且提前消费子对象；另外 `collectShapeObjectLinkRefs` 只认带 `<Part file>` 的消费者，漏掉 `Array` 这类运行时 Shape 载体（其 `Base=Fillet007` 应消费 Fillet007），多带出一个 Fillet007 root。修法：`codegen.ts` 组按 `Visibility` 过滤成员（全隐藏跳过、只 compound 可见成员但仍 `docConsumes` 全部 Group 成员）、`collectShapeObjectLinkRefs` 仅对存在可见形状成员的组收集组链接，并把 translated 动态 Shape 对象纳入消费者。验证 `keys` 从 MISMATCH(worst 0.865，area 2×) 改善为 **NEAR**（worst 1.57e-5；solids 8/faces 543/shells 46/edges 1496/vertices 1009 全部相等，bbox 完全一致，V 7889.7553 vs 7889.8792、A 328502.16 vs 328497.19）。回归：`codegen.test.ts` 新增 G-group Visibility 用例；定向 tsc + 246 tests 绿。

- **S6 续查（2026-12-22 第十八轮，`3D02-05.FCStd` 超时）**：定位到 codegen 的 main 无条件 `import` 了所有 `bodiesWithGeo` 的 Body 模块——ESM import 急切求值，truth 仅 `Body009` 一个 root（上游 Body 已被 Clone/Boolean BaseFeature 消费进链），候选却把 10 个 Body（含多处 30s+ 的 Pocket 布尔）全跑一遍并超时。修法：`main` 只 import 真正出现在聚合成员或 main 语句引用集合里的 Body 终端（被消费的上游 Body 不再 eager 执行）。验证 `3D02-05` converted+ran 17.6s（原 300s 超时），parity **MATCH**（worst 2.10e-8，V 18317.443 vs 18317.443、110 faces/270 edges/162 vertices 全等）。回归：`codegen.test.ts` 新增“multi-Body main imports only referenced terminals”用例；定向 tsc + 247 tests 绿。

## 8. 当前进度快照（2026-12-22 收口）

- **S1–S7 全部完成**；S5 的 10 件 C 类特征 bug 全部达到 MATCH/NEAR；S6 小模型运行期问题清零（`keys` NEAR、`3D02-05` MATCH）。
- **最新归档**：`fixtures/qq/MATCH` 107 件、`fixtures/qq/NEAR` 17 件、`fixtures/qq/MISMATCH` 37 件（其中 33 件为 parity MISMATCH，4 件为暂缓大模型 `百花缭乱`/`BUICK`/`Gear Box`/`testaglin`）。
- **关键收口修复**：`.keys`（组可见性 + 动态 Shape 消费者，NEAR worst 1.57e-5，计数/bbox 全等）；`3D02-05`（aggregate main 只 import 被引用 Body 模块，17.6s，MATCH worst 2.10e-8）；`007`/`山峰吊坠`/`龙骨扫掠2版（非svg）`/`电磁线圈`/`扇叶` 均 MATCH。
- **回归状态**：`regress18` 11 件（150/录音笔/6060×2/电磁线圈/扇叶/007/山峰/龙骨/3D02-05/keys）10 MATCH + 1 NEAR，无判定级回退；定向 `tsc --noEmit` 与 `codegen.test.ts` + `feature-translate.test.ts`（247 tests）通过。
- **后续待办**：33 件历史 MISMATCH 按根因另立项；4 件暂缓大模型不改性能架构。详细 parity 统计与清单见 `docs/analysis/2026-12-22-qq-parity.md`。
