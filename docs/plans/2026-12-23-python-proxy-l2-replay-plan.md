# Python-proxy 家族 L2 重放提案（fixtures/qq 剩余 MISMATCH/NEAR 的静态出路）

- 日期：2026-12-23
- 归属：`faijs-freecad`（转换层 `feature-translate` / `codegen` / 账本）
- 代码基线：commit `bcc210c`（`fix(qq): 2D-root export; truth-in-memory parity basis` 之后）
- 上游分析：`docs/analysis/2026-12-22-qq-parity.md` §5「剩余 18 件根因定位」
- 依据铁律：`AGENTS.md`「禁止运行期尝试，一切结论静态提前可知」；落盘几何四级出路（L1 / L2 / L3-API / L3′ 认证）
- 任务来源：用户 2026-12-23「解释：对 Python-proxy 家族写 L2 重放提案」→「好的，请把这份方案先写出来。」

## 1. 问题（为什么必须动 proxy 家族）

FCStd 里的「Python 对象」在 `Document.xml` 只存**模块名 + 类名 + 序列化状态**，不存类源码：

```xml
<Property name="Proxy" type="App::PropertyPythonObject">
  <Python value="eyJUeXBlIjogIkZlYXR1cmVCb29sZWFuRnJhZ21lbnRzIn0=" encoded="yes"
          module="BOPTools.SplitFeatures" class="FeatureBooleanFragments"/>
</Property>
```

`value` 是 base64 的 JSON（实测多为 `{"Type": "..."}`），**真正的参数在常规属性里**
（`Objects`/`Base`/`Tools`/`Mode`/`FilterType`/`items`/`Tolerance`…），这些我们本来就能解析。

几何来自两处，且两者不等：

| 来源 | 是什么 | 我们现在发的是 |
|---|---|---|
| `Shape` 属性 → `assets/PartShapeN.brp` | 上次保存时的**快照** | ✅ L3′ 冻结加载 |
| FreeCAD 打开文档时执行的 `Proxy.execute()` | truth 口径（`o.Shape`） | ❌ 没有 |

实测证据（`docs/analysis/2026-12-22-qq-parity.md` §5）：

- `01`：truth 内存 `BooleanFragments002` = L 711.70 / 10 edges / 8 verts；容器 `PartShape20.brp` = L 896.67 / 12 edges / 12 verts。
- `benz`：9 solids truth vs 12 solids 候选（Cut001 累计体差 13.8 mm³）。
- `ship` / `TWS` / `折刀ID外观设计`：同类（FeatureSlice / FeatureFragments / Connect 的落盘快照与重算不一致）。

结论：**只要还在发"缓存快照"，这批就永远 MATCH 不了**——差异不在我们的特征链，而在快照本身。

## 2. 口径（L2 重放的边界）

1. **L2 = 解析重建**：转换期把对象语义重新发射成 faijs 解析构造（`cad.compound` /
   `cad.place` / `cad.sketchOnPlane` / `cad.loft` / `cad.sweep` …），账本标
   `parametricLevel: 'rebuilt'`，**不计 L1 覆盖率**（`AGENTS.md` 明确）。
2. **不执行 Python、不跑内核**。proxy 的 `execute()` 语义以 FreeCAD 安装目录里的
   只读源码（`Mod/Draft/draftobjects/*.py`、`Mod/BOPTools/*.py`、`Mod/Curves/*.py`）
   为规格来源，由我们用 TS 规则重实现；判定在发射前完成。
3. **判不了 ⇒ 显式 KNOWN-GAP**，reason 形如
   `proxy-replay-unsupported:<class>:<field>`；**禁止**回落到"再发一份缓存"或运行期修补。
4. **不改变 roots/consumed 语义**：`src/doc-roots.ts` 的文档消费图不变，proxy 对象仍是
   普通带 Shape 的文档对象；变的只是它被**如何发射**（import_brep → 解析构造）。
5. **不回退既有 L1 件**：同类对象若已有 L1 路径（如 `draft-draw.ts` 的
   `Part::Part2DObjectPython` L2、`PartDesign::*` 参数化链），保持现状，proxy 规则只在
   "当前会落 L3′ 冻结"的对象上生效。

## 3. 代理清单（`fixtures/qq` 实测，161 件语料）

| 对象数 | 文档数 | module.class | 语料代表件 | 现有能力 |
|---:|---:|---|---|---|
| 498 | 25 | `CompoundTools.CompoundFilter._CompoundFilter` | `01`、`benz`、`ship`、`TWS`、`折刀ID外观设计` | 无（最深杠杆） |
| 135 | 11 | `draftobjects.bspline.BSpline` | `侧面花纹尝试`、`鞋模` | 部分（`draft-draw.ts` 只覆盖 `Part::Part2DObjectPython`） |
| 73 | 30 | `BOPTools.SplitFeatures.FeatureSlice` | `01`、`瓶子切割2`、`曲面拆分实例` | 无 |
| 70 | 17 | `BOPTools.JoinFeatures.FeatureConnect` | `折刀ID外观设计` | 无 |
| 64 | 13 | `draftobjects.wire.Wire` | `侧面花纹尝试` | 部分（同上） |
| 47 | 14 | `BOPTools.SplitFeatures.FeatureBooleanFragments` | `01`、`benz`、`ship` | 无 |
| 23 | 1 | `a2p_importedPart_class.Proxy_importPart` | — | 无（单件，低优先） |
| 21 | 1 | `InvoluteGearFeature._InvoluteGear` | 暂缓大模型 | 无 |
| 20 | 10 | `draftobjects.array.Array` | `电磁线圈`（已 MATCH） | ✅ 已有等价发射（`cad.place` 副本 + `cad.compound`） |
| 20 | 5 | `FastenersCmd.FSScrewObject` | — | 先列 gap |
| 18 | 7 | `draftobjects.clone.Clone` | — | ✅ 已有 `cad.place` 等价格式 |
| 12 | 8 | `draftobjects.shapestring.ShapeString` | `瓶子造型切割`（已 MATCH） | ✅ 已有 `cad.sketchOnPlane` 发射 |
| 14 | 5 | `freecad.Curves.*`（BlendCurve/Gordon/Comb/…） | `曲面异形吊坠`（已 MATCH） | 面级算法，需单独评估（P2） |

> 清单复现：`node node_modules/tsx/dist/cli.mjs out/qq/probe-proxies.ts`（探针脚本见附录 A）。

## 4. 技术方案

### 4.1 状态解析（先做薄，不做通用 pickle）

- `Proxy.value` = base64 → UTF-8 JSON；当前语料 100% 形如 `{"Type": "<ClassName>"}`。
- 未知/非 JSON/字段缺失 ⇒ 立即 `proxy-replay-unsupported:<class>:proxy-state`（不得忽略）。
- `module`/`class` 是唯一派发键（**不要**用 `obj.type`，那是 `Part::FeaturePython`，无区分力）。
- 属性读取沿用现有 `obj.properties` + `collectLinkValues`；新增每个类一张**属性契约表**，
  缺字段即 gap（见 4.4）。

### 4.2 符号化重放模型（关键设计）

`Proxy.execute()` 的很多算法是"取一批子形状 → 筛选/布尔 → 合成"。**不要在形状上重新取子件**，
而是让重放器产出**符号结构**：

```ts
interface ReplayResult {
  calls: CadCall[];            // 与现有 feature-translate 的输出同形
  var: string;                 // 最终变量
  pieces?: string[];           // 可选：已知的"碎片列表"（faijs 变量名，按 FreeCAD 序）
  gaps?: { reason: string }[]; // 未覆盖分支
}
```

`CompoundFilter.items="3"` 这类**按序号取碎片**，只要有上游 `pieces`，就退化为
`calls[pieces[2]]` 的编译期映射——**不需要内核提供 explode op**。
只有"上游是冻结 `.brp`（无 pieces）"时才需要 API（见 4.5）。

### 4.3 管线接缝

1. `src/feature-translate.ts`：在 `translateObject` 的类型分派**之前**加一层
   `tryProxyReplay(obj, deps, doc, ctx)`；命中（module 在支持表内）则直接返回 `translated`。
2. 新建 `src/proxy-replay/`：`index.ts`（派发 + 契约校验）、每类一个 `*.ts` 规格模块、
   `*.test.ts`（纯文本断言，不跑内核）。
3. `src/codegen.ts`：无需改动。replay 输出走既有 `calls` 通道，roots/consumed 判定照旧；
   若 replay 产出 `pieces`，只在 `CompoundFilter` 内部消费，不进入 product members。
4. `src/convert.ts`：`mapping` 记 `parametricLevel: 'rebuilt'`、`reason: 'proxy-replay:<class>'`；
   provenance 只在**仍有** `import_brep`（上游冻结件）时登记。
5. `src/parametric-purity.ts` / `src/l3-prime.ts`：`rebuilt` 允许存在，但**不得**被计入 L1；
   L3′ 校验要能区分"replay 内部引用的冻结上游"与"proxy 自身落 L3′"。

### 4.4 每类规格模板与首批样例

规格模板（每类一节，实现即填）：

```
class: <module.class>
输入契约: <属性> : <类型> [必需/可选] [缺省]
几何语义: <execute() 步骤>
faijs 映射: <op 列表>
静态前提: <可判定的前置条件>
不可判定子集: <gap reason>
夹具: <fixtures/qq 代表件> + <单测文件>
```

#### (a) `CompoundTools.CompoundFilter._CompoundFilter`（P0，498 对象 / 25 文档）

属性契约（实测 `01`、`benz`）：

| 属性 | 类型 | 说明 |
|---|---|---|
| `Base` | PropertyLink | 待过滤的 compound |
| `Stencil` | PropertyLink | 碰撞/窗过滤的参照物（可空） |
| `FilterType` | PropertyEnumeration | 7 项；实测到 `bypass` |
| `Invert` | PropertyBool | 反选 |
| `items` | PropertyString | **1 起**的索引列表（如 `"1"`、`"3"`） |
| `WindowFrom`/`WindowTo` | PropertyFloat | 体积窗口百分比（默认 80/100） |
| `OverrideMaxVal` | PropertyFloat | 体积阈值覆盖（0 = 不用） |

几何语义：按 `Base` 的 children 序，用 `FilterType` 选/弃，`Invert` 反转，
`items` 直接指定序号（`bypass` 下 `items` 单值即取该 child），输出所选碎片的 compound。

faijs 映射（有 pieces 时）：

```js
// Base = Slice（我们重放出的 pieces = [p0, p1, p2, p3]），items="1" → 取 p1
let Slice_child1 = cad.compound({ members: [p1] });   // 或直接 alias p1（单件）
```

不可判定子集：
- `FilterType=collision` / `window plane` 等需要几何判定的分支（P0 先 gap，P1 再评估）；
- `Base` 无 pieces（上游是冻结件）⇒ `proxy-replay-unsupported:CompoundFilter:base-not-symbolic`。

验收：`01` 的 3 个 root（`Slice_child1` / `Slice001_child0` / `BooleanFragments002`）长度
141.70 / 263.10 / 711.70 复现；`benz` 9 solids。

#### (b) `BOPTools.SplitFeatures.FeatureSlice`（P0，73 对象 / 30 文档）

属性契约：`Base`(Link)、`Tools`(LinkList)、`Mode`(Enum，实测 `Standard`)、`Tolerance`(Length)。
几何语义：用 `Tools` 的每个形状切割 `Base`，碎片按 FreeCAD 序输出为 compound。
faijs 映射：`cad.common`/`cad.subtract` 组合（若内核无"保留两侧"语义，需 op，见 4.5）；
产出 `pieces`（**顺序是规格的一部分**，必须与 FreeCAD 的 children 序一致，用夹具锁定）。

#### (c) `BOPTools.SplitFeatures.FeatureBooleanFragments`（P0，47 对象 / 14 文档）

属性：`Objects`(LinkList，≥2)、`Mode`(Enum，实测 `Standard`)、`Tolerance`(Length)。
语义：对 `Objects` 两两/全体做 BOP 碎片化，输出全部碎片。
映射：`cad.booleanFragments`（若无 → 4.5 op 提案），输出 `pieces`。

#### (d) `BOPTools.JoinFeatures.FeatureConnect`（P0，70 对象 / 17 文档）

属性：`Base`/`Tools`/`Mode`/`Tolerance`（与 Slice 同族）。
语义：Connect（保留两侧并合并相邻碎片）。映射：同 (b)。

#### (e) `draftobjects.bspline.BSpline` / `draftobjects.wire.Wire`（P1，135+64 对象）

这两类已在 `src/draft-draw.ts` 有 L2 管线（但只接 `Part::Part2DObjectPython`）。
本提案把**同一套提取器**接到 `Part::FeaturePython + module=draftobjects.*`：
`Points`/`Closed`/`MakeFace`/`FilletRadius`/`ChamferSize` 等属性 → `cad.sketchOnPlane`
（闭合轮廓成 face、开口成 wire），保留现有 `isLocalPlanarDraftShape` 的静态平面门
（局部 z≠0 仍拒 L2、落 L3′）。

#### (f) 已有等价能力的类（不新增工作量，仅纳入统一派发表）

`draftobjects.array.Array`、`draftobjects.clone.Clone`、`draftobjects.shapestring.ShapeString`：
现有 codegen 已经正确发射（`电磁线圈`/`瓶子造型切割` 已 MATCH），只需在派发时**跳过**
replay、保持现状，避免双重实现。

#### (g) `freecad.Curves.*`（P2，面级算法）

`BlendCurve` / `GordonProfile` / `BlendSurface` / `Comb` 等的 `execute()` 直接构造
B-spline 面。P2 评估：能映射到 `cad.loft`/`cad.sweep`/`cad.surfaceFromCurves` 的做 L2；
其余按 `docs/plans/2026-12-18-full-fcstd-conversion-plan.md §7` 提 API 提案。

### 4.5 API 缺口（必须按 §7 提案，不得冻结加载绕过）

| 需求 | 现状 | 提案 |
|---|---|---|
| 按序号取 compound 子件（上游无符号 pieces） | 无公开 op（`runtime.buildCompoundBrepTopology` 是内部） | `cad.explode(shape)` → 碎片数组 / `cad.child(shape, i)` |
| 保留两侧的切割（Slice/Connect/Fragments） | 只有 `cad.subtract`/`cad.common` | `cad.split`（或 `cad.booleanFragments`，返回 pieces 列表） |
| Gordon / BlendSurface | 无 | 单列提案（P2 评估后再定） |

**这些 op 一旦缺失，相关类只能 gap**；禁止用「再发一份 `.brp`」冒充完成度。

### 4.6 认证与账本

- `mapping.json`：`parametricLevel: 'rebuilt'`，`reason: 'proxy-replay:<class>'`；
  `artifacts` 含 `model/main.fai.js`（或对应 Body 模块）。
- 若 replay 内部仍引用上游冻结件：该上游对象保持既有 L3′ 登记（provenance 不变）；
  **proxy 自身不再产生 `.brp` 资产**（除非 replay 部分失败 → 该对象判 gap，不得半发）。
- 覆盖率统计：`rebuilt` 单独一行，不并入 L1；L3′ 数量应随本提案**下降**（这是收益指标）。

## 5. 分期与验收

| 期 | 内容 | 完成判据 |
|---|---|---|
| **P0** | 派发层 + 属性契约校验 + `CompoundFilter` / `FeatureSlice` / `FeatureBooleanFragments` / `FeatureConnect` | `01`、`benz`、`ship`、`TWS`、`折刀ID外观设计` 全部转 MATCH/NEAR 且无判定级回退；`tsc --noEmit` + 定向 vitest |
| **P1** | Draft `BSpline`/`Wire`（复用 `draft-draw` 提取器） | `侧面花纹尝试`、`鞋模` 由 NEAR→MATCH（seam 边由解析重建决定）；28 件 Draft 相关回归无回退 |
| **P2** | `freecad.Curves.*` 评估 + 必要时 §7 API 提案 | 逐类给结论（L2 或 gap），不留"未定性" |
| **P3** | 全量 161 件重跑与归档刷新 | `bench-sweep` + `p1-parity-judge`（含 `truth-in-memory` 基准）全量、无判定级回退；4 件暂缓大模型口径保留 |

每期验收命令（当前开发机允许全量；差配置机器只跑定向清单）：

```
npx tsc --noEmit
npx vitest run src/proxy-replay src/feature-translate.test.ts src/codegen.test.ts
node node_modules/tsx/dist/cli.mjs scripts/bench-sweep.ts --dir fixtures/qq --only out/qq/remaining.txt --out out/qq/<期号> --jobs 2
node node_modules/tsx/dist/cli.mjs scripts/p1-parity-judge.ts --truth out/qq/truth --run out/qq/<期号> --out out/qq/<期号>-parity.jsonl --freecad <本机 freecadcmd>
```

## 6. 风险与明确不做

1. **proxy 源码版本漂移**：规格必须钉 FreeCAD 版本（当前 26.3，路径
   `C:\Users\YYY\AppData\Local\FreeCAD`）；升级时逐类复核 `execute()` 差异。
2. **自定义宏 proxy**：源码不在安装目录（如用户 `Mod/` 自写类）⇒ 一律 gap，
   理由写 `proxy-replay-unsupported:<class>:source-unavailable`。
3. **拓扑序号依赖**：若 `execute()` 依赖运行时 face/edge 枚举顺序，必须能静态证明等价，
   否则 gap（与 G3-1/edge-remap 的既有纪律一致）。
4. **不做**：通用 Python 解释器、pickle 反序列化（只认 JSON 状态）、
   以 parity 结果反推参数（那是运行期调参）。
5. **不做**：把 `rebuilt` 计入 L1；把 gap 静默降级为 L3′ 冻结加载。

## 7. 实施日志

（待填）

## 附录 A：探针与证据复现

```bash
# 代理清单（对象数/文档数）
node node_modules/tsx/dist/cli.mjs out/qq/probe-proxies.ts
# 单件属性契约
node node_modules/tsx/dist/cli.mjs out/qq/probe-props.ts "fixtures/qq/01.FCStd" "BooleanFragments002"
# 代理状态解码（base64 → JSON）
node node_modules/tsx/dist/cli.mjs out/qq/probe-pyval.ts "fixtures/qq/01.FCStd"
```

探针脚本位于 `out/qq/`（`out/` 已 gitignore，属一次性诊断工具；如需长期保留，
P0 落地时把 `probe-proxies.ts` 收进 `scripts/` 并加进规格文档）。

## 7.1 faijs 内核 API 提案（P0 阻塞点，实证已备）

> 状态：**提案待上游**。`src/proxy-replay/` 的静态判定与属性契约已落地（11 个单测），
> 但几何接线必须等这条 op，否则就是"猜着发"（违反 AGENTS.md 铁律）。

### P0-1 `cad.child(shape, index)`（必需）

```text
签名：child(shape: Shape, index: number): Shape
语义：取 compound 的**顶层子件**；index 从 0 起；顺序 = TopoDS_Iterator 序，
      即 FreeCAD `Shape.childShapes()` 的顺序。
错误：index 越界 / shape 非 compound ⇒ 明确错误码（不给兜底）。
```

**证据（2026-12-23，`fixtures/qq/01.FCStd`）**：

| 侧 | 顺序与不变量 |
|---|---|
| FreeCAD `Slice.Shape.childShapes()` | `[0] area 6165.27 / L 315.94`，`[1] area 897.51 / L 141.70` |
| 本仓 `cad.split(Sweep, [Extrude])` 导出后 `Part.read` | `[0] area 6165.27 / L 315.94`，`[1] area 897.51 / L 141.70` |

两侧顺序一致；`CompoundFilter.items` 实测同为 **0 起**（`Slice_child0.items="0"`
对应 `[0]`，`Slice_child1.items="1"` 对应 `[1]`）。因此"split + child(index)"可以
静态复现整套 `FeatureSlice` → `CompoundFilter` 链。

### P0-2 `split` 的容差参数（需要）

`FeatureSlice` / `FeatureBooleanFragments` / `FeatureConnect` 都带 `Tolerance`
（fuzzy）。当前 `cad.split(shape, tools)` 无容差入参，`Tolerance ≠ 0` 的文档只能
显式 unsupported。提案：

```text
split(shape: Shape, tools: Shape[], options?: { fuzzy?: number }): Shape
```

### P0-3 BooleanFragments 语义确认（需要一句话结论）

FreeCAD `FeatureBooleanFragments` = 对 `Objects` 全体做 BOP 碎片化并保留**所有**单元。
请确认下列等价式是否成立（成立则转换器直接发它，不新增 op）：

```text
fragments(objects) ≡ split(fuseAll(objects), objects)
```

若不成立，提案新增 `cad.booleanFragments(objects: Shape[]): Shape`。

### P0-4 FeatureConnect 语义确认（需要一句话结论）

`FeatureConnect`（`BOPTools.JoinFeatures`）在 `Mode=Standard` 下与 Split 的差异是
"连接相邻单元"。请给出等价构造（例如 `split` 后再按共享面 merge，或专门的
`cad.connect`），否则该类保持 unsupported。

### 落地状态

| 项 | 状态 |
|---|---|
| 派发层 + Proxy 状态解码（base64 JSON） | ✅ `src/proxy-replay/index.ts` |
| 属性契约校验（缺字段/未知 Mode/非零 Tolerance → 明确 reason） | ✅ 同上 |
| `_CompoundFilter` Base 收集 + `items` 0 起解析 | ✅ 同上（`compoundFilterBases` / `parseFilterItems`） |
| FeatureSlice/Fragments/Connect 几何接线 | ⛔ 阻塞在 P0-1（+P0-2/3/4 确认） |
| CompoundFilter 按序号选件 | ⛔ 同上 |

- **P0 骨架（2026-12-23）**：新增 `src/proxy-replay/index.ts`（Proxy base64 JSON 解码 → `{module,class,data}`、按类属性契约校验、`Mode` 白名单、`Tolerance` 非零拦截、`_CompoundFilter.Base` 收集、`items` 0 起解析）与 11 个单测。几何接线按计划 §7.1 等待 faijs 的 `cad.child(shape,index)`（已附 `01` 的 split 顺序 = `Shape.childShapes()` 顺序实证）；接线前**不改变任何现有发射**，避免"猜着发"。

### P0-1 追加证据（2026-12-23，`ship.FCStd`）—— `split` 必须保留退化碎片

| 侧 | children |
|---|---|
| FreeCAD `Slice.Shape.childShapes()` | `[0] A 620.00 / L 97.54`，`[1] A 9393.24 / L 393.69`，`[2] **A 0.00 / L 416.03**`（零面积退化件） |
| 本仓 `cad.split(BooleanFragments001, [Extrude])` | `[0] A 620.07 / L 97.54`，`[1] A 9393.55 / L 393.69` —— **缺第 3 件** |

结论：`cad.split` 的碎片**序与几何**在前两件上与 FreeCAD 一致，但把零面积退化件
丢掉了；而 `CompoundFilter.items` 的序号是按 FreeCAD 的 children 全量计数的
（`ship` 的 `Slice_child2.items="2"` 正指向该退化件）。

因此 `cad.child` 提案必须附带一条 **`split` 完整性要求**：

```text
split 返回的 compound 必须保留所有 BOPAlgo_Splitter 单元（含零面积/退化件），
顺序与 FreeCAD `Shape.childShapes()` 一致；若内核默认丢弃退化件，
需要 split(..., { keepDegenerate: true }) 或等价的 child 计数口径。
```

> 给上游的 issue 草案（含最小复现脚本与验收标准）：
> `docs/issues/2026-12-23-faijs-proxy-replay-api.md`
