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
- Draft Array 的 `shapeCarriers` 冻结（`draft-array-frozen`）**保持原样**：2026-12-22 记录过参数化重放的跨内核面积/实体数漂移（009/010、048），本机无 FreeCAD v2 复判，不在本轮解冻。

### 验证

- `npx tsc --noEmit`：通过。
- `npx vitest run src/rebuild/rehearse-calls.test.ts src/feature-translate.test.ts src/n4-root-policy.test.ts`：3 文件 199 例全通过。
- `npm run lint`：本轮改动文件无报错（`src/equivalence-gate.ts`、`src/freecad-semantics.ts` 的 7 条为既有告警，未触碰）。

## 3. 已验证但**回退**的实验：放开 N4 根/复合成员冻结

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

因此本轮 `src/convert.ts` 与 `src/n4-root-policy.test.ts` 保持 HEAD 原样。**是否解除 N4 根冻结需要单独决策**，前置条件：`to-fcstd` 支持 `__ss_*`/`childShapes` 前奏（或改判据）、以及有 FreeCAD v2 复判环境。

## 4. P1 其余项状态（未实施）

P1-2 Draft Clone/Array、P1-3 Thickness/Offset、P1-4 Sweep/Loft、P1-5 Surface::Filling、P1-6 Binder/FeatureBase、P1-7 Part::Extrusion 非草图基/壳、P1-8 Compound/Pocket/Hole、P1-9 sketch-open-chain 均未实施。诊断线索（现场转换）：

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