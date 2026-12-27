# Python-proxy 家族 L2 重放提案（fixtures/qq 剩余 MISMATCH/NEAR 的静态出路）

- 日期：2026-12-23
- 归属：`faijs-freecad`（转换层 `feature-translate` / `codegen` / 账本）
- 代码基线：commit `bcc210c`（`fix(qq): 2D-root export; truth-in-memory parity basis` 之后）
- 上游分析：`docs/analysis/2026-12-22-qq-parity.md` §5「剩余 18 件根因定位」
- 依据铁律：`AGENTS.md`「禁止运行期尝试，一切结论静态提前可知」；出路与优先级（2026-12-24 修订）：全量转换、参数化优先，L1 结构参数化 → L2 profile/解析重建 → L3 导入兜底，无 block 终态
- 任务来源：用户 2026-12-23「解释：对 Python-proxy 家族写 L2 重放提案」→「好的，请把这份方案先写出来。」
- 状态（2026-12-24）：P0 骨架 + 内核能力清点已落地。**缺的是上游待补能力清单（信息项）**，
  不是转换 blocker：重放不可用的对象照常走 L1→L2→L3 落地（当前为认证后的 L3′ 导入），
  转换产物不受影响。§4.4 / §4.5 / §7.1 已按 0.53.2 实测复核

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
3. **判不了 ⇒ 不启用重放**，返回 reason 形如 `proxy-replay-unavailable:<class>:…`；
   对象照常按 L1→L2→L3 路线落地（当前为 L3′ 导入），**禁止**假装重放成功，也禁止运行期修补。
   （AGENTS.md 2026-12-24：无 block 终态——重放不可用只是路线信息。）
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
| `items` | PropertyString | **0 起**的逗号分隔索引串（实测 `Slice_child0.items="0"`、`Slice_child1.items="1"`） |
| `WindowFrom`/`WindowTo` | PropertyFloat | 体积窗口百分比（默认 80/100） |
| `OverrideMaxVal` | PropertyFloat | 体积阈值覆盖（0 = 不用） |

几何语义：按 `Base` 的 children 序，用 `FilterType` 选/弃，`Invert` 反转，
`items` 直接指定序号（`bypass` 下 `items` 单值即取该 child），输出所选碎片的 compound。

faijs 映射（有 pieces 时）：

```js
// Base = Slice（我们重放出的 pieces = [p0, p1, p2, p3]），items="1" → 取 p1（0 起）
let Slice_child1 = cad.compound({ members: [p1] });   // 或直接 alias p1（单件）
```

不可判定子集：
- `FilterType=collision` / `window plane` 等需要几何判定的分支（P0 先 gap，P1 再评估）；
- `Base` 无 pieces（上游是冻结件）⇒ `proxy-replay-unsupported:CompoundFilter:base-not-symbolic`。

验收：`01` 的 3 个 root（`Slice_child1` / `Slice001_child0` / `BooleanFragments002`）长度
141.70 / 263.10 / 711.70 复现；`benz` 9 solids。

#### (b) `BOPTools.SplitFeatures.FeatureSlice`（P0，73 对象 / 30 文档）

属性契约：`Base`(Link)、`Tools`(LinkList)、`Mode`(Enum，实测 **`Split`**，五个 P0 夹具均为 `Split`）、
`Tolerance`(Length，实测 0)。
几何语义（FreeCAD `SplitAPI.slice`）：`generalFuse(base, [compound(tool)…])` +
`GeneralFuseResult.piecesFromSource(shapes[0])`；多碎片时 `makeCompound(result)`。
faijs 映射：`cad.split(base, tools)` —— 前两个夹具（`01`）实测碎片**序与几何**与
FreeCAD 一致（§7.1 P0-1 证据），但缺退化件（`ship` 少第 3 件）且多碎片时不包
compound（层级差一层，见 §4.5 与 issue §3.3）⇒ 需要 `split(..., { keepDegenerate })`
与 `childShapes` 的混杂 compound 保序语义，否则不得接线。

产出 `pieces`（**顺序是规格的一部分**，必须与 FreeCAD 的 children 序一致，用夹具锁定）。

#### (c) `BOPTools.SplitFeatures.FeatureBooleanFragments`（P0，47 对象 / 14 文档）

属性：`Objects`(LinkList，≥2)、`Mode`(Enum，实测 `Standard`)、`Tolerance`(Length)。
语义（FreeCAD `SplitAPI.booleanFragments(Standard)`）：`objects[0].generalFuse(objects[1:], tolerance)`
输出**全部分胞**（含只来自工具侧与退化件）。
映射：`cad.booleanFragments(objects: Shape[], options?: { fuzzy?: number }): Shape`
（§7.1 P0-3 已判定「`split(fuseAll(objects), objects)` 等价」**不成立**，必须新增 op），
输出 `pieces`。

#### (d) `BOPTools.JoinFeatures.FeatureConnect`（P0，70 对象 / 17 文档）

属性（`JoinFeatures.py` 实测，与 Slice **不同**）：`Objects`(LinkList)、`Refine`(Bool)、
`Tolerance`(Length)。**没有** `Mode`/`Base`/`Tools`。
语义（`JoinAPI.connect` 启发式）：

1. `compoundLeaves` 展开所有 compound；
2. `generalFuse` + `GeneralFuseResult.splitAggregates()`；
3. 对每个 source 取「只属于该 source 的悬垂分胞」，按 `shapeOfMaxSize` 取**最大一件**留下；
4. 再把与该件相触的相交分胞逐层并入（dual/triple 交…）。

第 3、4 步依赖尺寸比较与相触判定 ⇒ 即使有 `booleanFragments` 也不能静态复现。
映射：`cad.connect(objects: Shape[], options?: { fuzzy?: number; refine?: boolean }): Shape`
（§7.1 P0-4），否则该类保持显式 gap。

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

| 需求 | 现状（0.53.2 实测） | 提案 |
|---|---|---|
| 按序号取 compound 顶层子件 | `cad.childShapes(shape): Shape[]` 已发布，但 `compound` 档是「六档 `getSubShapes` 拼接」（`ship` 实测 8 项 vs FreeCAD 3 项）；越界返回 `undefined` | 方案 A `cad.child(shape, index)`（越界明确报错），或方案 B 修正 `childShapes` 对 compound 的语义为 TopoDS_Iterator 保序 |
| 保留两侧的切割（Slice/Fragments） | `cad.split(shape, tools)` 已存在，碎片序与几何与 FreeCAD 一致 | 需补 `split(..., { keepDegenerate })`（退化件保留）与 `fuzzy`（容差透传）；封装层级需裁定（多碎片包不包 compound） |
| BooleanFragments 全分胞 | 无；且「`split(fuseAll(objects), objects)`」等价式**已判定不成立**（`ship` 反例：纯边 + 退化 compound 无法由融合体切出） | `cad.booleanFragments(objects: Shape[], options?: { fuzzy?: number }): Shape` |
| Connect 连接相邻单元 | 无 | `cad.connect(objects: Shape[], options?: { fuzzy?: number; refine?: boolean }): Shape` |
| Gordon / BlendSurface | 无 | 单列提案（P2 评估后再定） |

后四项里 `keepDegenerate` / `fuzzy` 属 **occt-wasm 内核层**（`BOPAlgo_Splitter`
封装），其余属 faijs core 层。完整签名与验收见
`docs/issues/2026-12-23-faijs-proxy-replay-api.md` §9。

**这些 op 一旦缺失，相关类只能 gap**；禁止用「再发一份 `.brp`」冒充完成度。

### 4.6 认证与账本

- `mapping.json`：`parametricLevel: 'rebuilt'`，`reason: 'proxy-replay:<class>'`；
  `artifacts` 含 `model/main.faijs`（或对应 Body 模块）。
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
5. **不做**：把 `rebuilt` 计入 L1；把「重放不可用」记成拒发状态（它是路线信息，不是 gap）。

## 7. 实施日志

- **2026-12-23**：`src/proxy-replay/index.ts` P0 骨架（Proxy base64 JSON 解码、属性契约、
  `Mode` 白名单、`Tolerance` 拦截、`_CompoundFilter` Base 收集、`items` 解析）+ 11 单测。
- **2026-12-24**：按 0.53.2 复核并修正——`FeatureSlice.Mode` 实测为 `Split`（非 Standard）、
  `FeatureConnect` 属性为 `Objects`/`Refine`/`Tolerance`；新增 `PROXY_REPLAY_CAPS`
  能力清点（FeatureSlice = split 完整性 + childShapes 直接子件；Fragments = booleanFragments；
  Connect = connect），reason 精确到能力键（`proxy-replay-unavailable:…`，信息项）；共 16 单测全绿；依赖升到
  `@faicad/faijs-all@^0.53.2`（`@faicad/faijs-mesh` 已删除，网格端口改从聚合包 bundled 子路径导入）。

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

## 7.1 faijs 内核 API 提案（上游待补能力清单，实证已备）

> 状态：**R1 部分交付、语义不完整；R2/R3/R4 结论已定，仍待上游补齐**。
> `src/proxy-replay/` 的静态判定、属性契约与**能力清点**已落地（16 个单测全绿）。
> 几何接线必须等下列 API 补齐，否则就是"猜着发"（违反 AGENTS.md 铁律）；在补齐前
> 这些对象走既有 L3′ 导入路径，**没有任何转换被卡住**（无 block 终态）。
> 逐条实证与最小复现见 `docs/issues/2026-12-23-faijs-proxy-replay-api.md`。

### P0-1 按序号取 compound 顶层子件（**部分交付**）

原提案签名 `child(shape, index)`；faijs 工作树先落地 `cad.child`（提交 `e1860f68`），
随后改名改签名为列表形态（提交 `095281fe`），已随 **`@faicad/faijs` 0.53.2** 发布：

```text
childShapes(shape: Shape, cumOri?: boolean, cumLoc?: boolean): Shape[]
```

- `solid/shell/face/wire/edge/compsolid` 档语义**正确**（维度映射直接子件）；
- `compound` 档是**六档 `getSubShapes` 拼接**，不是 TopoDS_Iterator 保序 ——
  混杂场景（面 + 线框混装）不可用：`ship` 实测 **8 项**（2 face + 6 edge），
  FreeCAD 为 **3 项**；越界索引返回 `undefined`（运行期才炸）。

⇒ R1 仍需二选一（issue §9-A）：

```text
方案 A：child(shape: Shape, index: number): Shape   // 单点取件 + 明确越界错误
方案 B：修正 childShapes 对 compound 的语义为 TopoDS_Iterator 直接子件序（保序、混杂也保序）
```

**证据（2026-12-23，`fixtures/qq/01.FCStd`）**：

| 侧 | 顺序与不变量 |
|---|---|
| FreeCAD `Slice.Shape.childShapes()` | `[0] area 6165.27 / L 315.94`，`[1] area 897.51 / L 141.70` |
| 本仓 `cad.split(Sweep, [Extrude])` 导出后 `Part.read` | `[0] area 6165.27 / L 315.94`，`[1] area 897.51 / L 141.70` |

两侧顺序一致；`CompoundFilter.items` 实测同为 **0 起**（`Slice_child0.items="0"`
对应 `[0]`，`Slice_child1.items="1"` 对应 `[1]`）。因此「split + 按序号取件」
（方案 A 或修好的方案 B）可静态复现整套 `FeatureSlice` → `CompoundFilter` 链。

### P0-2 `split` 的完整性 / 容差 / 封装层级（需要）

`FeatureSlice` / `FeatureBooleanFragments` / `FeatureConnect` 都带 `Tolerance`
（fuzzy）。当前 `cad.split(shape, tools)` 无容差入参，`Tolerance ≠ 0` 的文档只能
返回 `proxy-replay-unavailable:…:tolerance=…`（重放不启用，对象仍按 L3′ 导入出货）。
提案（同时补退化件保留与封装层级裁定）：

```text
split(shape: Shape, tools: Shape[], options?: {
  fuzzy?: number;             // = BRepAlgoAPI 的 fuzzy value
  keepDegenerate?: boolean;   // 保留零面积/退化单元（内核层开关）
  wrap?: 'compound';         // 多碎片时是否包 compound（对齐 makeCompound(result)）
}): Shape
```

缺省行为必须保持现状（不影响现有用例）；`keepDegenerate`/`fuzzy` 的内核实现在
occt-wasm，faijs 侧只做透传。

### P0-3 BooleanFragments 语义确认 —— **已判定：等价式不成立**

FreeCAD `SplitAPI.booleanFragments(Standard)` 的实际语义：

```python
pieces, map = list_of_shapes[0].generalFuse(list_of_shapes[1:], tolerance)
return pieces   # generalFuse 的**全部分胞**
```

即「对 `Objects` 全体做一次 multi-arg general fuse，输出全部分胞（含只来自工具侧的
碎片与退化件）」。而 `split(fuseAll(objects), objects)` 得到的是「融合体被 objects
切开后属于融合体的分胞」，既不含工具侧独有碎片，也不保留 generalFuse 的源标注。

实测反例（`ship`）：`BooleanFragments` 的 children 含一条纯边（`L 45.556`，来自
`Sketch`/`BlendCurve` 线框）与一个退化 compound；`fuseAll` 会把这些线框并掉，
切不出同样的分胞集合。⇒ **必须新增 op**：

```text
booleanFragments(objects: Shape[], options?: { fuzzy?: number }): Shape
```

### P0-4 FeatureConnect 语义确认 —— 已定契约，需专门 op

`FeatureConnect` 的属性契约（`JoinFeatures.py`，与 Slice 不同）：`Objects`(LinkList)、
`Refine`(Bool)、`Tolerance`(Length)；**无** `Mode`/`Base`/`Tools`。
几何语义（`JoinAPI.connect`）是启发式：`compoundLeaves` 展开 → `generalFuse` +
`splitAggregates` → 对每个 source 取最大悬垂分胞（`shapeOfMaxSize`）→ 再逐层并入
相触的相交分胞。第 3/4 步依赖尺寸比较与相触判定 ⇒ 不能由 `split`/
`booleanFragments` 静态复现。提案：

```text
connect(objects: Shape[], options?: { fuzzy?: number; refine?: boolean }): Shape
```

### 上游能力复核（2026-12-26，`@faicad/faijs-all@0.54.0`）

逐项复扫 `node_modules/@faicad/faijs/dist` 与 `@faicad/faijs-all` 的
`dist-bundled`/`dist-cli`（178 个 js/mjs）：

| 提案能力 | 0.54.0 实测 |
|---|---|
| `split(..., { fuzzy / keepDegenerate / wrap })` | ❌ 仍只有 `split(input, tools \| { tools })`（`api/split.d.ts`），无 options |
| `booleanFragments(objects, { fuzzy })` | ❌ 全仓零命中 |
| `connect(objects, { fuzzy, refine })` | ❌ 全仓零命中（`connect` 仅出现在内核错误文案里，非 op） |
| `childShapes(shape)` 直接子件 | ⚠️ 已发布（列表形态），但 typing 明示两条限制：混杂 compound 顺序不保证；内核未返回的退化子件无法凭空造出 ⇒ `ship` 这类仍须转换器判 gap |

结论：**0.54.0 未交付 R2/R3/R4**，P0 几何接线继续等待上游；proxy 对象维持既有
L1→L2→L3′ 路线（当前 L3′ 导入），无转换 blocker。B 档三件（qq 01 / TWS /
折刀ID外观设计）的排期随该清单，不提前动工。

### 落地状态（2026-12-24）

| 项 | 状态 |
|---|---|
| 派发层 + Proxy 状态解码（base64 JSON） | ✅ `src/proxy-replay/index.ts` |
| 属性契约校验（缺字段/未知 Mode/非零 Tolerance → 明确 reason） | ✅ 同上（FeatureConnect 已修正为 `Objects`/`Refine`/`Tolerance`） |
| `_CompoundFilter` Base 收集 + `items` 0 起解析 | ✅ 同上（`compoundFilterBases` / `parseFilterItems`） |
| **faijs 内核能力清点**（`PROXY_REPLAY_CAPS` + `pendingCaps`） | ✅ 同上；reason 形如 `proxy-replay-unavailable:<class>:pending-upstream-caps=…`（信息项） |
| FeatureSlice/Fragments/Connect 几何接线 | ⏳ 待上游补齐 P0-1/P0-2/P0-3/P0-4；期间对象走 L3′ 导入 |
| CompoundFilter 按序号选件 | ⏳ 同上 |

五个 P0 夹具（`01`/`benz`/`ship`/`TWS`/`折刀ID外观设计`）的待补能力：
`01`/`TWS` = `cad.split(degenerate-preserving)` + `cad.childShapes(direct-children)`；
`ship` = `cad.booleanFragments`；`benz`/`折刀ID外观设计` = `cad.connect`
+ `cad.booleanFragments`。详见 issue §6。

- **P0 骨架（2026-12-23）**：新增 `src/proxy-replay/index.ts`（Proxy base64 JSON 解码 → `{module,class,data}`、按类属性契约校验、`Mode` 白名单、`Tolerance` 非零拦截、`_CompoundFilter.Base` 收集、`items` 0 起解析）与 11 个单测。
- **P0 骨架补强（2026-12-24）**：修正 `FeatureSlice.Mode` 实测值为 `Split`、`FeatureConnect` 属性契约；新增能力清点表（`PROXY_REPLAY_CAPS`）与 5 个新用例（共 16 个，全绿，含「无 block 措辞」守卫）；依赖升到 `@faicad/faijs-all@^0.53.2`。几何接线前**不改变任何现有发射**，避免"猜着发"。

### P0-1 追加证据（2026-12-23，`ship.FCStd`）—— `split` 必须保留退化碎片

| 侧 | children |
|---|---|
| FreeCAD `Slice.Shape.childShapes()` | `[0] A 620.0037 / L 97.5376`，`[1] A 9393.2398 / L 393.6889`，`[2] **A 0.0 / L 416.0327**`（零面积退化件） |
| 本仓 `cad.split(BooleanFragments001, [Extrude])` | `[0] A 620.0032 / L 97.5376`，`[1] A 9393.0347 / L 393.6889` —— **缺第 3 件** |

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
