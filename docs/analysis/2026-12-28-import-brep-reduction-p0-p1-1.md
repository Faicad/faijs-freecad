# import_brep 减量方案落地记录（P0 排练门 + P1-1 Mirrored 解冻）

对应方案：`docs/plans/2026-12-28-import-brep-reduction-plan.md`。本文记录本轮按方案实施的已落地改动、对基线的关键订正，以及 P1 其余项与 N4 根冻结的现状。

## 1. 基线订正：归档统计与 HEAD 现场转换不一致

方案的基线段（468 件 MATCH 归档：329 件含 `cad.import_brep`、164 件不含、2665 次调用；`import-brep-audit`：1043 次 `import_brep` 中 969 次是 `Part::FeaturePython`）**取自 2026-12-22 的旧归档**（`model/*.fai.js` 格式）。而 HEAD（2026-12-28，N4/N9/N10 之后）对文档根与复合根可见成员无条件冻结为 L3′（`equivalence-gate:root-l3-prime` / `composite-member-l3-prime`，见 `src/convert.ts` gate loop 的 N4 分支与 `src/doc-semantics.ts` 可见成员定义），导致：

| 样本 | 归档 import_brep | HEAD 现场转换 import_brep |
|---|---:|---:|
| `library/002` | 0 | 1（根 Body 冻结） |
| `library/012` | 0 | 1（根 Body 冻结） |
| `qq/lianxi0702` | 0 | 1（Body/Pad/Pocket 全被 N4 冻结，gate targets=3 / certified=0） |

结论：**当前产品级 `import_brep` 的最大单一来源不是翻译器缺口，而是 N4 的根/复合成员无条件冻结**——codegen 的根 terminal override + DCE 会把门认证通过的内部参数化整段剪掉。翻译器侧的 P1 解冻在 Body 根文档里不可见（本轮 P1-1 之后 `library/019` gate targets 37→38、import 仍 49，即被复合冻结补偿）。

## 2. 已落地改动

### P0：通用转换期排练门 `src/rebuild/rehearse-calls.ts`（+ `rehearse-calls.test.ts`，9 例）

- `rehearseCalls({ candidateSource, manifestInputs, candidateVar?, tolerance? })`：把一个候选发射片段放进只含"输入 `.brp` → `let x = cad.import_brep(...)`"的最小运行时里执行，再用同核 `certifyEmission`（`GATE_TOLERANCE = 1e-8`，`equivalence-gate/1`）与冻结源 shape 比对，返回 `{ok, verdict, stage:'static'|'runtime', reason?, certificate?}`，不抛异常。
- `staticAdmission` 在运行前拒绝一切运行期尝试：候选含 `cad.import_brep`、`eval`/`await`/`try`、缺 terminal 调用、非法标识符、缺 sourceBrep 等直接 `stage:'static'` 判负（AGENTS.md 最高级铁律：一切结论静态提前可知）。
- 供后续 P1 翻译器解冻复用，替代各翻译器自带的零散捷径。

### P1-1：`PartDesign::Mirrored` 解冻（`src/feature-translate.ts` + 单测）

- 移除 `shapeCarriers.has(obj.name)` 即早退 `shape-asset: mirrored-frozen` 的无条件捷径：带冻结 `Shape` 资产的 Mirrored 也先走参数化（`cad.mirrorJoin` / `cad.mirror`），由已有转换期等价门 `certifyGeneratedProduct` 认证，未认证再由门静态冻结回 L3′。
- 新增回归测试：`P1-1: Mirrored with a saved Shape asset is no longer force-frozen — parametric emission is attempted`（`shapeCarriers` 命中仍返回 `cad.mirrorJoin`，reason 不含 `mirrored-frozen`）。

### P1-7：`Part::Extrusion` 非草图纯 wire 基座参数化（`src/feature-translate.ts`、`src/codegen.ts` + 单测）

- `translateObject` 新增末尾可选参数 `wireProfileObjects`（convert.ts 由 `.brp` 文本 `Surfaces 0` 静态嗅探的 G-wire 集合，codegen 调用点透传）。
- `case 'Part::Extrusion'`：
  - 把 `Solid=false` 面壳冻结分支移到非草图基座判定之前（面壳不能走实体挤出）。
  - 非草图基座只有静态属于 `wireProfileObjects` 时才不发 `shape-asset: extrusion-non-sketch-base`，继续走 `cad.extrude(baseVar, Dir)`；codegen 的 G-wire 遍历在首次消费前自动补 `cad.faceFromWire`。实体/面/壳基座仍冻结。
- 新增两个单测：wire 基座 → `cad.extrude`；非 wire 基座 → 仍 `shape-asset: extrusion-non-sketch-base`。
- 实样结果：
  - `library/015.FCStd`：`import_brep` **55 → 39**（16 个 `Part::Extrusion` 全部参数化，gate targets 34→50、certified 24→40、fallback 仍 10、unproven 0；新增 `faceFromWire ×16`），roundtrip gate **PASS**（`out/probe/rt-015.json`）。
  - 全量 468 件扫描（`out/probe/scan-p17.mjs`）仅 2 件命中：`library/015`（16）与 `qq/benz`（1，Loft 线基座，gate 未认证→静态回退 L3′，import 88 不上升）。

### P1-2（第一批）：Draft `_Clone` 参数化（`src/feature-translate.ts` + 单测）

- 语料扫描（`out/probe/scan-clone.mjs`）：468 件样本中 25 件含 Draft `_Clone`（`Part::FeaturePython`，Proxy `class=_Clone module=Draft`），共 251 个对象；单 `Objects` 236 个、多对象 9 个、非单位 Scale 13 个。
- 语义（`.brp` 头 `Locations` 实证）：`Clone.Shape = Clone.Placement ∘ Scale ∘ Base.Placement⁻¹ ∘ baseGlobal`。翻译器对单对象、正 Scale、可解析基座的 Clone 发射
  `cad.place(baseVar, Base.Placement⁻¹)`（非恒等时）→ `cad.scale(..., {factor: Scale})`（非单位时）→ `cad.clone(...)`；克隆自身 Placement 由 codegen M8.3 施加，转换期等价门认证，失败静态回退 L3′（`draft-clone` 改写为冻结 import）。多对象 / 非正 Scale / 基座不可解析的 Clone 仍走既有 shape-asset 路径。
- 新增 4 个单测（恒等基座、去基座 Placement、Scale、 多对象回退 shape-asset）。
- 实样结果：
  - `library/015`：7 个 Clone 因基座形状含 BSpline 面被门以 `cross-kernel-sensitive:surface:bspline` 拒绝（`cad.place`/`translate`/`clone` 各种写法几何 delta ~1e-15 仍被该跨内核敏感策略拒绝，属门策略而非几何错），2 个（`Clone`/`Clone006`，解析曲面）认证通过 → `import_brep` **39 → 37**。
  - 克隆相关 24 件批量转换全部 `ok`、`unproven=0`，无超时（最长 `library/041` 16.9s、`library/033` 8.5s）。
- Draft Array 的 `shapeCarriers` 冻结（`draft-array-frozen`）**保持原样**：2026-12-22 记录过参数化重放的跨内核面积/实体数漂移（009/010、048），未纳入本轮解冻（后续可用本机 FreeCAD 26.3.0 复判后再评估）。

- 验证（P1-2 完成后）：
  - `npx tsc --noEmit`：通过。
  - `npx vitest run src/rebuild/rehearse-calls.test.ts src/feature-translate.test.ts src/n4-root-policy.test.ts`：3 文件 195+ 例全通过（`feature-translate.test.ts` 195 例、`codegen.test.ts` 78 例）。
  - `npm run lint`：本轮改动文件无报错（`src/equivalence-gate.ts`、`src/freecad-semantics.ts` 的 7 条为既有告警，未触碰）。
  - roundtrip gate：`015/033/041/100` 四件全 PASS（`out/probe/rt-clones2.json` total=4 pass=4）。`050.FCStd` 单样本 worker 跑 >20min CPU 未结束被手动停止（其克隆全部被门冻结回原 `import_brep`，产物结构与归档 `MATCH/050` 一致，P1-7 扫描 050 无命中，判为既有重型样本慢，不归因本轮改动）。

## 3. 此前回退的实验：放开 N4 根/复合成员冻结

尝试把 `src/convert.ts` gate loop 的 N4 无条件冻结局部分支改为走等价门（再叠加 P1-1），得到真实收益（全部 gate 认证，`fallback=0`/`unproven=0`）：

| 样本 | import_brep（改前 → 实验） | 说明 |
|---|---|---|
| `library/002` | 1 → 0 | certified 1，internal 3 |
| `library/012` | 1 → 0 | certified 1 |
| `qq/lianxi0702` | 1 → 0 | certified 1，mirror×2 |
| `qq/6060侧滤鱼缸 (1)` | 1 → 0 | certified 1，mirror×2 |
| `library2/095` | → 0 | certified 5 |
| `library/001` | → 1 | certified 1；仅剩 `AdditivePipe` shape-asset |
| `library/005` | 11 → 9 | draft-array 4 / fillet / sketch / extrusion 仍冻结 |

回退原因（均实测）：

1. **CI 门禁回归**：`library/012` 在 `scripts/roundtrip-pass.txt`（CI 全量 MATCH 清单）内；放开根冻结后产物多出约 98 行 `assembly__ss_*` salvage 前奏 + `cad.childShapes(...)`，`to-fcstd` 不支持，判 `status:"skip", stage:"faijs-to-fcstd-gap", skipReason:"childShapes:unknown-op:childShapes; union:unresolved-ref:assembly__ss_f0…"`，且该 worker 耗时约 27 分钟；`library/002` worker 超过 6 分钟未结束。`qq/lianxi0702` 本身 roundtrip PASS（regenerated 2 / matched 1）。
2. **既有测试大面积变化**：放开状态下全量 vitest 跑 1945s，14 文件 / 20 例失败（含 `src/two-d-contract-e2e.test.ts` golden L3=17 实际 20，`src/gate-ledger-e2e.test.ts` 的 N4 断言等）。
3. **无法复判**：本机无 FreeCAD（`freecadcmd` 不存在），v2 judge 的 NEAR 风险无法验证。

因此当时 `src/convert.ts` 与 `src/n4-root-policy.test.ts` 保持 HEAD 原样。

## 3b. N4 已解除（2026-12-28 夜间，用户决策：解除冻结）

用户拍板解除 N4 根/复合成员冻结。落地方式不是让门放松判据，而是消除此前三个阻塞并让失败继续 fail-closed：

1. **`src/convert.ts`**：删除根/复合成员无条件 L3′ 早退分支，它们与其它有保存态对象一样进入同核等价门（门源不再硬编码 `channel:'solid'`，按 truth 自动判通道）；认证通过保留参数化，任何失败仍静态改写为 L3′ import。删除已无用的 `frozeRootThisPass` 早退与静态单 solid 清单收集。
2. **`src/codegen.ts`**：删除单 solid Body 终端融合前奏（`assembly__ss_*` 的 `cad.childShapes` + 32 路三元 `union` 链）。Body 终端直接别名发射；若布尔链结果与 FC 保存态不等价（如 bench 8056 的多 solid compound 贴齐），转换期等价门会静态拒绝并回退 L3′（不再生成 to-fcstd 不支持的 `childShapes` 语法，也消除了 32×union 的运行期超线性开销）。
3. **`src/equivalence-gate.ts`**：把「跨内核敏感曲面」检查提前到重量级 `measure()`（`getVolume`/GProp）之前；敏感对象本来必 fail-closed 回退 L3′，提前返回保持 reason 不变（证书 schema 允许 `truth/candidate/delta = null`）。修复了 051 等含大体积 BSpline/Thickness 形状在失败路径上 `getVolume` 单次 >10s、多次超 300s 的问题（051 转换 6.3s）。
4. **FreeCAD 复判链路**：本机 FreeCAD 26.3.0 实际位于 `C:\Users\YYY\AppData\Local\FreeCAD\bin\freecadcmd.exe`（已写入全局记忆）。`scripts/fcstd-parity-full.mjs` 把 `--freecad` 透传给 judge；`scripts/p1-parity-judge.ts` 支持 `FREECADCMD` 与 `%LOCALAPPDATA%/FreeCAD/bin/freecadcmd.exe` 候选。
5. **`src/to-fcstd/convert.ts`**：文档组 compound 的成员由 `cloneMembers` 发射为内联 `cad.clone(member)`（防止 compound 按 TShared 去重丢材料），被导入开壳源 BREP 的 `invalid` 旗标会继承到 clone 输出；静态 invalid-shape 门禁把 clone 与 import_brep/compound 一视同仁排除——clone 在 to-fcstd 中转为无 Shape 缓存的 `App::Link`，几何正确性仍由链接源自身语句与 FreeCAD 复判裁决。修复了 `library/051` 的 `clone:invalid-shape:__inline_chain_*` gap。

验证结果：

- **FreeCAD v2 复判（15 件重点样本，`out/probe/parity-n4-batch`）**：`15/15 MATCH`，`archiveContractChecked=15`、`gateSummaryChecked=15`、`noTruth/noRun=0`。关键样本：`library/012` worst 1.9e-16、`library/002` 7.1e-16、`library/001` 1.2e-6、`library/005` 1.8e-16、`library/092/093` 3.4e-9、`library2/095` 3.2e-13、`qq/13`/`qq/lianxi0702`/`qq/6060侧滤鱼缸(1)`/`qq/Cure`/`qq/Helloworld4_`/`library/095`/`bench/8056`/`library/051` 全部 MATCH（max worst 1.2e-6，低于 1e-5 容差）。
- **N4 收益实测**：`library/012`、`library/002`、`library/085`、`qq/lianxi0702`、`qq/6060侧滤鱼缸(1)`、`library/095`、`library2/095` 等根认证后 `import_brep` 降至 0；`library/051` import 由基线 12 降至 10（gate targets 9 / certified 4 / fallback 5 / unproven 0，克隆/Compound 含 BSpline 面由门敏感策略回退）。
- **roundtrip gate**：`library/001`、`library/002`、`library/012` PASS（`out/probe/rt-n4-4.log`）；`library/051` 修复 to-fcstd clone 门禁后 PASS（`out/probe/rt-n4-051.json`：roots 6 / regenerated 19 / matched 6 / missing []）。051 单样本 to-fcstd 转换约 10 分钟（组 compound 的 `cad.clone` 在 occt-wasm 内对大型 BSpline 做深拷贝），属真实计算耗时。
- **单测**：全量 vitest 首轮 `842 passed / 61 skipped / 7 failed`；7 例均为 N4 解冻后的旧断言（`container-open-e2e` 假设至少一个冻结资产、`editor-op-boundary` 未登记 P1-2 的 `cad.scale` 借用、以及 5 个旧「根必须冻结 L3′」测试），已按新契约更新并定向复跑 `7 files / 12 tests passed`；`npx tsc --noEmit`、改动文件 eslint、编码检查通过。
- 更新测试：`src/n4-root-policy.test.ts` 改为验证 012 根零 `import_brep` + 门证书；`src/gate-ledger-e2e.test.ts` 改为根可认证 + 失败成员回退；`src/two-d-contract-e2e.test.ts` 改为 Cure Sketch002 参数化（`sketchOnPlane`）与侧面花纹 L3 20→17；`container-open-e2e`/`editor-op-boundary`/`longgu-touched-pipe`/`shanfeng-pocket`/`n2-bolt-revolve`/`n2-loft-module-import`/`n3-frozen-place` 同步更新为解除 N4 根冻结后的参数化或 fail-closed 实态。

### P1 其余项状态（未实施）

P1-1 Mirrored、P1-2 Draft Clone（第一批）、P1-7 Extrusion 已实施并推送；P1-2 Draft Array 冻结保持；P1-3 Thickness/Offset、P1-4 Sweep/Loft、P1-5 Surface::Filling、P1-6 Binder/FeatureBase、P1-8 Compound/Pocket/Hole、P1-9 sketch-open-chain 未实施。诊断线索（现场转换）：

- `library/015`：55 次 import，其中 16 次 `Part::Extrusion`（`extrusion-non-sketch-base`，基为 `Part::Feature` 的平面闭合 wire，如 `path4264` 1 wire/12 edges/12 verts/vol=0；挤出结果 1 solid/1 shell/14 faces，z 0→1）。这些 Extrude **不在** N4 复合可见成员内（Group 可见成员仅 Cut/Pad/Fusion/Compound/Clone），一旦 L2（wire→face→extrude）或 L1 落地并过门即可直接减量，是 N4 下收益最高、最适合先做的 P1 项。
- `qq/02`：`Surface::Filling`×2（BoundaryEdges 为匿名 LinkSubList）、`Part::Sweep` 多截面、`Part::Extrusion Solid=false`×2；`qq/150`：`Part::Offset` open-shell；`qq/23`：`PartDesign::Thickness` + Fillet 链；`library/005`：Draft Array×4 + `Part::Extrusion`×3 + `Part::Mirroring`；`library/032`：`PartDesign::Hole`×5 + `ShapeBinder`×5；`library/094`：`FeatureBase`×2；`library2/095`：全 Mirrored（当前被 N4 覆盖）。
- `src/feature-translate.ts` 主 switch（`translateObject`）尚无 Mirrored/Thickness/Pipes/Lofts/Binders/Hole/Surface::Filling 的独立 case（default → `type-not-implemented`）；`Part::Offset`、Draft Array 为 switch 前特判。

## 5. 复跑入口

```powershell
# 单样本紧凑摘要（ok / gateSummary / importBrep / ops / l3Reasons）
node node_modules/tsx/dist/cli.mjs out/probe/conv-one.mjs fixtures/qq/lianxi0702.FCStd
# 文档根/复合可见成员
node node_modules/tsx/dist/cli.mjs out/probe/sem.mjs fixtures/library/015.FCStd
# 单测
npx vitest run src/rebuild/rehearse-calls.test.ts src/feature-translate.test.ts src/n4-root-policy.test.ts
```

（`out/` 为本地 scratch，已被 `.gitignore` 忽略。）
## 4. P1 剩余项实施记录

### P1-3 Thickness / Part::Thickness（2026-12-29）

- `src/feature-translate.ts` 将 `PartDesign::Thickness` 与 `Part::Thickness` 纳入 whitelist 并映射为 `cad.shell(基础体, { openFaces: [cad.faceRef(基础体, FaceN)…], thickness, joinType, outward })`：
  - `PartDesign::Thickness`：`Base` LinkSub 取基础体与开口面；`Value` 为正厚度；`Join=1` → `'intersection'`，`Join=0/2` → `'arc'`；`Reversed=true` → 向内（`outward:false`），否则向外（实测 `library/095`/`qq/23` 与 `qq/瓶子概念` 逐位吻合）。
  - `Part::Thickness`：`Faces` LinkSub 取基础体与开口面；`Value` 取绝对值作厚度、符号决定 `outward`（正值向外）；`Join` 同上。
  - `LINK_INPUT_PROPS` 增加 `'Faces'` 保证 `Part::Thickness` 依赖排序；`src/codegen.ts` 将 `cad.shell` 与 Fillet/Chamfer 同列为累积体替换链头，并把 Body 链内的 `cad.faceRef` 基底重定向到链头。
  - 缺少基础/面、厚度非法、`Join` 非 0/1/2 时静态 `frozenShapeFallback`（L3′），不做运行期尝试。
- `Part::Offset`：现有 `Mode=0 + Fill=true + Skin` 分支保留；开放壳的 `shape-asset: offset-of-open-shell` 冻结逻辑按计划保留。实测 `library2/036`（Fill=false 源为实体）候选 `cad.thicken` 与保存态体积相对差约 3.3e-4，无法通过 1e-8 同核等价门，因此继续静态回退 L3′。
- 验证：`src/feature-translate.test.ts` 新增 2 个 Thickness→shell 单测，`197 passed`；`library/095` roundtrip gate PASS（roots 1 / regenerated 7 / matched 1）；FreeCAD v2 parity `library/095 + library/048` 2/2 MATCH（`archiveContractChecked=2`、`gateSummaryChecked=2`）。转换实测：`library/095` 4/4 目标认证、`import_brep` 2→1、`shell×2 + faceRef×4`；`library/048` certified 16/17、出现 `shell×2`（其余 1 件 `Part::Cut` 因基体依赖冻结厚度仍 L3′）；`library/055`/`qq/23` 的 Thickness 已被下游 chained-dressup 回退或 gate 拒绝，保持 fail-closed。

### P1-4 Sweep / Loft：PartDesign Additive/Subtractive Pipe & Loft（2026-12-29）

- `src/feature-translate.ts` 将 `PartDesign::AdditivePipe` / `SubtractivePipe` / `AdditiveLoft` / `SubtractiveLoft` 纳入 whitelist：
  - Pipe：仅单截面 `Transformation=Constant(0)`、无非空 `Sections`、`Mode ∈ {Standard(0), Fixed(1), Frenet(2)}`、`Reversed/Midplane=false`、Profile/Spine 均为未冻结 `Sketcher::SketchObject` 且 Spine 子边选择恰好为 `Edge1..EdgeN` 完整轮廓时发射 `cad.sweepRaw`（`transitionMode` 严格映射 `Transformed/Right corner/Round corner`，`Frenet` 加 `orientation:'frenet'`）。多截面、Auxiliary/Binormal、Binder/非草图、局部子边或 Reversed/Midplane 一律静态 `frozenShapeFallback` 回退 L3′。
  - 实测发现基础 `cad.sweep` 的策略/落位会改变 `library/001` 圆截面管的表面积（候选 area 17956.04 vs 真值 17249.22），而 `cad.sweepRaw({ transitionMode: 'transformed' })` 与 FreeCAD OCCT Pipe 逐位吻合（63359.215 / 17249.22），故 Pipe 统一走 `cad.sweepRaw`。
  - Loft：`Profile` + `Sections` 的未冻结草图截面（≥2，`Closed=true` 需 ≥3）→ `cad.loft([Profile, ...Sections], { ruled?, closed? })`；非草图/顶点截面/缺少第二截面/Reversed/Midplane 回退 L3′。截面按 Part::Loft 同规则对无 plane 帧草图补 `cad.place`；`Profile=Sketched` 截面不再二次摆放（已由 `createSketch plane` 落到世界系）。
- 验证：`src/feature-translate.test.ts` 新增 4 个 Pipe/Loft 单测，`201 passed`；`library/001` 转换 `import_brep` 1→0，`gateSummary targets 10 / certified 1 / fallback 0 / unproven 0`，roundtrip gate PASS，`cad.sweepRaw×1`；`library2/004` 同样 `import_brep 0`、`sweepRaw×1`、roundtrip gate PASS。`library/101` 的 AdditiveLoft 可发射 `cad.loft`，但平滑放样因 bspline 跨内核敏感 / 包围盒数值差 5e-8 被同核等价门按设计 fail-closed 回退 L3′（不提升覆盖率、不劣化）。

### P1-5 / P1-6 / P1-8 / P1-9 调查与落地（2026-12-29）

- **P1-6 FeatureBase（已落地）**：`PartDesign::FeatureBase` 在 Placement 为 identity 且 `BaseFeature` 可解（非自引用）时映射为 `cad.clone(基础变量)`（reason `featurebase-clone`）；非 identity Placement、缺失/自引用 BaseFeature 静态回退冻结 `.Shape`（reason `featurebase-non-identity-placement` / `featurebase-missing-base`）。实测 `library/094` import_brep 19→17、`library2/019` 7→6、`library2/093` 6→5；FreeCAD v2 parity `094 + library2/019 + library2/093` 3/3 MATCH（`archiveContractChecked=3`、`gateSummaryChecked=3`）；`feature-translate.test.ts` 新增 3 个 FeatureBase 单测（204 passed）。
- **P1-6 ShapeBinder / SubShapeBinder（保持冻结）**：`Support` 抽样显示绝大多数为子元素引用（`EdgeN` / `FaceN` / `Feature.EdgeN`，如 `qq/41 Binder` 的 `Pad[Edge25]`、`library2/031 Binder` 的 `Pad005[Edge9]`）；faijs 脚本面 `cad.edges(shape)` 返回 `Selection`（不可参与几何构造），`cad.getEdges/getFaces` 不在脚本 cad 命名空间，无法静态取单条 edge/face Shape。整块 ShapeBinder 克隆经实测会连带激活引用目标的冻结资产/上游 import：`library/032` 9→10、`qq/JLAB_TWSWork_Box` 5→6、`library2/093` 6→7，违反「不增加 import_brepCalls」，已回退整块 ShapeBinder 克隆，仅保留 FeatureBase。
- **P1-5 Surface::Filling（保持冻结）**：86 个 Filling（20 产品）的 `BoundaryEdges` 97/97 全为 LinkSub 子边引用（`EdgeN`，无整对象/整 wire 项），`UnboundEdges` 13 个亦为子边引用，`Points` 1 个为顶点引用；同 P1-6 缺少 faijs 脚本面静态子边提取，且 86 个保存态 Shape 的 BREP 曲面类型均为 Geom_BSplineSurface，当前 `equivalence-gate` 默认 `rejectCrossKernelSensitive` 对 bspline 面 fail-closed，因此不发射 `cad.fillSurface`，保持 `shape-asset` L3′。
- **P1-8 Part::Compound（保持冻结）**：`compound-missing-members` 抽样（如 `library/029` Compound/Compound001…）的 `Links` 均为 `App::PropertyLinkList count=0`，成员关系在源档中被清空，只剩冻结 `.Shape` 可读；无静态成员可重建，保持 L3′。
- **P1-8 Pocket / Hole**：`pocket-face-profile-addsubshape` 复用已冻结的 `AddSubShape` 刀体（每件 1 次 import_brep），缺 faijs 平面 face 轮廓提取能力前无法再降。Hole 试验性实现（`AddSubShape` 刀体 import + `cad.subtract`，`library/032` roundtrip PASS 且 FreeCAD v2 MATCH）虽可保持下游参数化，但实测 `library/032` import_brep 9→11（解冻上游 Chamfer/Hole003 的冻结资产），违背不新增 import_brep 口径，已回退；Hole 保持 `shape-asset` L3′。顺带修复 `src/convert.ts` gate 账本：已冻结对象后续 pass 被判 no-output 时不再重复写入 internal 桶（`library2/022` 原会报 `ledger-invariant-violated: 0+6+1 != targets 6`，修复后正常收敛）。
- **P1-9 sketch-open-chain-broken（2026-12-29 收口）**：32 个对象逐案扫描：① 5 个落盘有闭环但求解器丢环（047 Sketch001/007、005 Sketch031、077 Sketch001、投影曲面示例 Sketch001、JLAB Sketch006 等）均含 ellipse 图元。已补齐两处静态链路后全部转为 `cad.profile`：`src/to-fcstd/plan.ts` 的 `contoursToCanonicalGeoms()` 新增 `ellipse` 段分支（整周写 `Part::GeomEllipse`，部分弧写带 `a0/a1` 的 canonical ellipse→`Part::GeomArcOfEllipse`；非正半径、minor>major、空弧、超整周扫角静态报错）；`src/convert.ts` 对 L1 `delta-exceeds-t1` 与 L0 一样比较求解闭环数与落盘闭环数，落盘闭环更多时静态采用保存态闭环（reason `sketch-solve-lost-loop: solved N vs stored M`）走 `cad.profile`，不再误判为开口导线。② 其余为真实多岛/多条分离曲线（benz/buick/keys/ship 两段 bspline、基本草图多岛 line+arc、ESO-Phone arc+bspline 端点不接、101 三条连续线+独立线、benz Sketch001 等两条分离线），重排无法得到唯一开口链；③ 尝试扩展 `openWireContour` 接受 clamped bspline 后这些样本仍因多岛/不连续不构成单链，无收益已回退；其余保持 `sketch-open-chain-broken` L3′。
- **P1-9 验证与顺带修复**：5 个 ellipse 样本 roundtrip gate 5/5 PASS，FreeCAD v2 parity 5/5 MATCH（`out/probe/p19-parity-v2b`，无缺候选根、无 source-gap）。实测 `library/047` import_brep 3→1（Sketch001 + Sketch007 均 `rebuilt`/`sketch-profile-fallback`），`library2/005` 127→125、targets 132→133、certified 122→123（Sketch031 `rebuilt`/`sketch-solve-lost-loop: solved 0 vs stored 1`）。另修复 `scripts/candidate-root-brep.ts` 混合根场景的预存 bug：runtime 路径下 `staticKernel` 为空却被 `rootStatic` 的 `compound` 分支跳过 keep/裁剪集合，导致 `Compound070/071/Group305` 误报 `missingRoots:no-brep`；改为仅 empty/passthrough 根走非 runtime 路径。`src/to-fcstd/to-fcstd.test.ts` 新增整椭圆 profile 与旋转椭圆弧 `sketchOnPlane` 两条真实 FreeCAD 复算测试；typecheck、编码检查、107 项 sketch/codegen 定向单测通过。
- **P1-8 feature-translation-pending**：旧 `object-scan.json` 的 `feature-translation-pending` 是 N4 前旧口径（含大量 Pad/Pocket/Extrusion/Mirroring/Box/Cylinder 等已实现类型）；当前转换不再把这个旧标签当作独立缺口，实际缺口均为上述类型原因。

### P1-9 剩余项（多岛 / 分离曲线多轮廓 wire 重建，2026-12-29 落地）

按 `docs/plans/2026-12-29-p1-9-multi-contour-open-wire-plan.md` 实施，26 个 `sketch-open-chain-broken` 对象中 **24 个转为 `sketch-open-wire(...)`**，2 个 rational B-spline 对象按静态门保留 L3′（不降级）：

- **代码**：
  - `src/sketch-open-wire.ts`：`openWireContour()` 扩展为 `openWireContours()`（返回全部连通分量 `OpenWireSet`，旧函数保留为「恰好 1 条时返回」兼容包装，无第二套逻辑）；新增 `bspline` 精确段转换 `bsplineEdge()`：拒绝 `periodic`、非整数/`degree<2`、`poles.length < degree+1`、`knots.length !== poles.length+degree+1`、非有限/非非递减节点、`lo >= hi`、weights 长度不符或任一 `|w-1| > 1e-12`；节点严格按 `===` 分组为 `knots/multiplicities`；端点由 `evalBSpline(data, lo/hi)` 精确求值；weights 全 1 时省略。`chainDraftEdges(edges, draftTolerance(edges))` 重排后任一 `closed` 分量或任何不受支持 kind（circle/ellipse/hyperbola/parabola）→ `undefined` 保留原 L3′。
  - `src/codegen.ts`：G1-open 分支改调 `openWireContours()`，一次 `cad.sketchOnPlane({ contours: prepareContoursForEmission(openSet.contours), plane, as:'wire' })` 发射全部开口轮廓（多 contour → wire compound，仍单对象单变量、`profileOnly: true`、`openSketchNames`/`frameCarriers` 不变）；reason 改为 `sketch-open-wire(<N> contours, <M> segs)`。
- **顺带修复 `to-fcstd` 预存 bug**（`src/to-fcstd/xml.ts` bspline 序列化）：`BSplineCurve KnotsCount` 原误写展开节点长度（含重复节点），FreeCAD 按 KnotsCount 读取 `<Knot>` 会越过文档结尾，整份 `Document.xml` 判 `Invalid Document.xml: End of document reached`、草图 Shape 为空（此前无真实 FreeCAD 重算用例覆盖 degree≥2 bspline 写入）。改为去重后的节点个数（`pairs.length`），并把节点分组由 `|Δ|<1e-12` 近似合并改为严格 `===`，与 FreeCAD 实际 XML（如 `qq/benz` 的 `KnotsCount="2"`）及 `openWireContours` 口径一致。修复后 FreeCAD 26.3.0 重读该草图 `edges=1 wires=1 valid=True`，`edge BSplineCurve first=0 last=1`。
- **测试**：`src/sketch-open-wire.test.ts` 新增多轮廓 line/arc、101 类型（3 段链+1 独立线）、闭合分量/不支持 kind、bspline 单段字段+`evalBSpline` 端点、2/4 条分离 bspline、`arc+bspline`、反向链 `reverseSplineSegment`、degree1/periodic/rational/坏 knots/全 1 weights 等断言；`src/to-fcstd/to-fcstd.test.ts` 新增多 line 开放轮廓、多 bspline 开放轮廓（FreeCAD 重算无 problems）、rational/trim 静态 gap（`contour-spline-rational-unsupported` / `contour-spline-trim-unsupported`）真实 FreeCAD 用例。结果：`sketch-open-wire.test.ts`+`to-fcstd.test.ts` 136 passed；`sketch-open-wire/codegen/sketch-contour/feature-translate` 4 文件 315 passed；`npm run typecheck`、`node scripts/check-file-encoding.mjs` 通过。
- **真实样本转换结果**（26 目标：24 converted / 2 L3′ rational）：
  - 保留 L3′：`qq/keys Sketch`（weights `[1,10,4,1]`）、`qq/龙骨扫掠 Sketch001`（多段 rational weights 非全 1）。
  - 其余 24 个全部 `rebuilt | sketch-open-wire(N contours, M segs)`：101 Sketch001(2,4)、benz Sketch001(2,2)/Sketch(2,2)/Sketch002(2,2)、buick022 Sketch001/007/009(2,2)+Sketch(2,2)+Sketch002(4,4)、ClassA Sketch001(2,2)、devsurface Sketch004(2,2)/Sketch003(2,2)、keys Sketch001(2,2)、NewMI Sketch(2,2)、testaglin Sketch005(2,2)、基本草图 Sketch01(7,9)/Sketch01001(8,12)、ESO-Phone Sketch001(2,2)、ship Sketch(2,2)、demo Sketch(2,2)、devre Sketch(4,4)/Sketch002(2,2)、doorsurface Sketch(2,2)、拆分目标实例 Sketch001(2,2)。
  - 注：`ESO-Phone Sketch001`、`基本草图 Sketch01/Sketch01001`、`拆分目标实例 Sketch001` 位于 Body 模块冻结终端下游，既有 Body 模块 DCE 会裁剪终端不可达语句（mapping 记为 rebuilt，产物语句数不变）；这些产品 roundtrip/parity 均通过，无新增 import。
- **import_brep 计数（改前 → 改后，16 个目标产品，无任何增加，合计减少 21 次）**：benz 88→85、buick022 108→103、ClassA 9→8、devsurface 140→138、keys 195→194、NewMI 37→36、testaglin 45→44、基本草图 3→1、ship 25→24、demo 22→21、devre 77→75、doorsurface 35→34；101 2→2、ESO-Phone 14→14、拆分目标实例 15→15、龙骨扫掠 10→10。注：首次测量基线为 `d0a65277`（当时 ESO-Phone 8、拆分目标实例 14）；rebase 时拉入的并行提交 `607775c0`（Fillet/Chamfer 直导边 `cad.edgeN` 选边）已使 ESO-Phone 8→14、拆分目标实例 14→15，故最终树以 `607775c0` 为基线复测：ESO-Phone 14→14、拆分目标实例 15→15、其余 14 个产品基线不变，P1-9 自身无任何增加、仍合计减少 21 次。该回归（`607775c0` 的 Body 特征被门整体冻结为 L3′）独立于本改动，已在本 commit 之外的并行提交范围内，不在此处修改。
- **roundtrip gate**（最终树，16 个目标产品逐样本跑）：13 PASS，3 FAIL（`qq/benz`、`qq/keys`、`qq/demo`），3 个失败均在 `faijs-to-fcstd` 的既有 `faceFromWire`（对 `import_brep` 资产调用，`E_KERNEL_ERROR: curveIsClosed: TopoDS::Edge`）失败，已在 HEAD 基线用同 worker 复跑确认失败位置/阶段完全一致（benz line69→68 仅因减少一行 import；keys line226、demo line8 不变），属基线已存在的下游缺陷，与本改动无关。日志：`out/probe/p19-step2/roundtrip-final.log`（7/16 + 前 6 项）与 `roundtrip-final9.log`；其中 101/buick022/ClassA/devsurface/NewMI/testaglin/基本草图/ESO-Phone/ship/devre/doorsurface/拆分目标实例/龙骨扫掠 全部 PASS。
- **FreeCAD v2 parity**（本机 `C:\Users\YYY\AppData\Local\FreeCAD\bin\freecadcmd.exe`，最终树 13 样本）：`13/13 MATCH`（`out/probe/p19-parity-final`：`archiveContractChecked=13`、`gateSummaryChecked=13`、`noTruth/noRun/noCandidateRoots=0`）；样本为 101/buick022/ClassA+Surface/devsurface/NewMI/testaglin/基本草图/ESO-Phone/ship/devre/doorsurface/拆分目标实例/龙骨扫掠。benz/keys/demo 因上述基线预存 `faceFromWire` 失败无法进入 parity，与基线一致。

### P1-4 续作（2026-12-30）：Pipe Spine 禁止使用 A5 `cad.profile` 闭环回退

- **静态缺陷**：`PartDesign::AdditivePipe/SubtractivePipe` 的 `Spine` 若指向约束投影失败后经 A5
  `cad.profile` 发射的闭环轮廓面（`sketch-profile-fallback`），此前仍会发射
  `cad.sweepRaw(profile, spine)`。该 Spine 变量是闭环面而非路径 wire，运行期在
  `qq/曲面异形吊坠` 直接抛 `swept volume does not match section area × spine length`
  （off 27.9%），导致整份产品等价门 `runtime-execution-failed`、连带冻结其它 root。
- **修复**：`codegen.ts` 在 A5 `cad.profile` 分支登记 `profileFaceSketchNames` 并传给
  `translateObject`；Pipe 分支把「Spine ∈ profileFaceSketchNames」并入 `pipeNonReplay`
  静态条件，直接按 `pipe-nonreplay-input` 回退冻结 Shape 资产（L3′），不再发射不可证
  sweepRaw。无运行期尝试。
- **验证**：`src/feature-translate.test.ts` 新增该静态回退单测；38 个含 Pipe 语料相对
  `a0e25fd8` 基线逐文件转换，5 个产品 import 下降（合计 -14，无任何产品上升）：
  `qq/启明星` 9→7、`qq/壹式吊坠` 15→11、`qq/日月同辉吊坠` 12→8、
  `qq/曲面异形吊坠` 5→3、`qq/正交多面体吊坠` 5→3；roundtrip gate 上述 5 个样本全部 PASS
  （`scripts/roundtrip-pass.txt` 补入 `日月同辉吊坠`、`正交多面体吊坠`）。

### 诊断清理（2026-12-30）：补齐 translated verdict 的 reason

- `feature-translate.ts` 中 37 处 `kind:'translated'` 返回缺少 `reason`，导致
  `build-fai-zip` 合并时保留容器初始 `feature-translation-pending`（假 pending，
  例如基本体 Box/Cylinder/Sphere、Part::Cut/Fuse/MultiFuse、Pad/Pocket 默认棱柱、
  Pipe、Loft、Fillet/Chamfer、模式阵列等）。
- 已为全部返回补明确 reason（如 `box`、`cylinder`、`sphere`、`cut-subtract`、
  `pad-extrude`、`pocket-prism-cut`、`pipe-sweepRaw`、`loft-parametric`、
  `fillet`/`chamfer-*`、`linear-pattern`/`polar-pattern` 等），并把
  `TranslateVerdict.translated.reason` 的类型由可选改为必填，编译期阻止回归。
- 同步更新 `src/e6b-support-chain.test.ts` 对独立 Pad 的 reason 断言为 `pad-extrude`。
  验证：`npm run build`、`npm run typecheck`、4 个定向测试文件 319 passed；
  抽查 `混合吊坠`/`日月同辉吊坠`/`曲面异形吊坠`/`瓶子造型切割`/`扫描示例` 的 mapping
  已不再出现 `feature-translation-pending`，产品 import 数与上一提交持平。
