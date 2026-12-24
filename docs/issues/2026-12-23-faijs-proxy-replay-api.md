# [faijs] 需要 compound 子件选取与 split 完整性（FCStd proxy 重放的待补内核能力）

- 状态：提案（R1 部分交付，语义不完整；R2/R3/R4 未实现 —— 详见 §8）。
  **这些缺口是上游待补能力清单（信息项），不是转换 blocker**：重放不可用的对象
  照常按 L1→L2→L3 落地（当前为认证后的 L3′ 导入），转换产物不受影响。
- 提出方：`faijs-freecad`（FCStd → faijs 转换器）
- 提出日期：2026-12-23；复核更新：2026-12-24
- 关联计划：`docs/plans/2026-12-23-python-proxy-l2-replay-plan.md` §7.1
- 已核对版本：`@faicad/faijs` **0.53.2**（`@faicad/faijs-all` 0.53.2）；`occt-wasm` 5.27.0
- 标签：`api`, `boolean`, `topology`, `upstream-pending`

## 1. 背景（为什么转换器需要它）

FCStd 里的很多对象是 Python proxy（`Part::FeaturePython` + `Proxy` 模块/类），几何由
FreeCAD 打开文档时执行 `execute()` 重算，落盘 `Shape` 只是上次保存的快照。转换器目前
只能发快照（L3′ 冻结 `.brp`），于是与真实几何系统性偏离。

典型链路（`fixtures/qq/01.FCStd`）：

```
Sweep ──slice(Extrude)──> Slice            (BOPTools.SplitFeatures.FeatureSlice)
                              │
                              └─childShapes()[0..1]
                                   ├─ Slice_child0 (CompoundTools.CompoundFilter, items="0")
                                   └─ Slice_child1 (…, items="1")
```

转换器要静态复现它，需要两件事：

1. `cad.split(base, tools)` —— **已存在**，实测碎片几何与顺序都对（见 §3.1）；
2. 从 split 结果的 compound 里**按序号取顶层子件** —— 0.53.2 已有 `childShapes(shape): Shape[]`
   （§R1），但对 `compound` 是「各档拼接」而非 TopoDS_Iterator 序，混杂场景不可用（§3.4）；

另外实测发现 `cad.split` 会丢退化单元，导致序号错位（§3.2/§3.4）。

## 2. 请求（4 项）

### R1（部分交付）按序号取顶层子件 —— 0.53.2 的形态是 `childShapes(shape): Shape[]`

原提案签名 `child(shape, index)`。faijs 工作树先落地 `cad.child(shape,index)`，随后
（提交 `095281fe`）改名并改签名为**列表**形态，已随 **`@faicad/faijs` 0.53.2** 发布：

```text
childShapes(shape: Shape, cumOri?: boolean, cumLoc?: boolean): Shape[]
```

`cumOri`/`cumLoc` 缺省 true（与 FreeCAD 一致），但显式传 `false` 会报
`CHILD_UNSUPPORTED_FLAG`。

**语义偏差（2026-12-24 实测，未满足原 R1 的「顶层子件、TopoDS_Iterator 序」）**：

- 对 `solid/shell/face/wire/edge/compsolid`：按维度映射取直接子件（`solid→shell`、
  `shell→face`…），**正确**；
- 对 `compound`：把 `solid/shell/face/wire/edge/vertex` 六档的 `getSubShapes` 结果
  **依次拼接**返回。混杂子件（如 `ship` 的 `[Face, Face, Compound]`）既不是
  `Shape.childShapes()` 的列表，也不是 split 碎片列表 —— 实测 `ship` 返回 **8 项**
  （2 face + 6 edge），FreeCAD 为 **3 项**。上游已在注释里写明该限制（「混杂子件无法
  静态判定，转换器侧只用它处理同质场景」），所以这不是实现疏忽，而是**语义缺口**。

因此 R1 仍需二选一补齐（见 §9）：

```text
方案 A：child(shape: Shape, index: number): Shape        // 单点取件 + 明确越界错误
方案 B：修正 childShapes 对 compound 的语义为 TopoDS_Iterator 直接子件序（保序、混杂也保序）
```

> 实测补充：0.53.2 里 `childShapes(p)[9]`（越界）返回 `undefined`，错误延后到下一个
> 消费语句才以 `E_MEASUREMENT_NO_HANDLE` 形式在**运行期**炸出 —— 不满足「越界明确报错」，
> 也不符合本项目「结论必须静态提前可知」的铁律。

### R2 `split` 的完整性开关（阻塞项）

`split` 必须能返回**全部** `BOPAlgo_Splitter` 单元，包括零面积/退化单元（§3.2 证据）。若
内核默认过滤退化件，请加显式开关：

```text
split(shape: Shape, tools: Shape[], options?: { fuzzy?: number; keepDegenerate?: boolean }): Shape
```

- `keepDegenerate: true` ⇒ compound 的 children 数量/顺序与 FreeCAD 一致；
- `fuzzy` 对应 FCStd 的 `Tolerance`（`FeatureSlice`/`FeatureBooleanFragments`/`FeatureConnect`
  都有该属性，默认 0；`FeatureConnect` 的 `Tolerance` 由 `JoinAPI.connect` 使用）。

**另一处结构差异（2026-12-24 实测，需一并裁定）**：FreeCAD `SplitAPI.slice` 的返回口径是

```python
result = gr.piecesFromSource(shapes[0])
return result[0] if len(result) == 1 else Part.makeCompound(result)
```

即**多碎片时包一层 compound**；而 faijs `cad.split`（`BOPAlgo_Splitter`）在 `01` 上直接
返回 `shell`（2 个面），不是 `compound(shell, shell)`。几何内容等价、序号也一致（§3.1），
但**封装层级不同**，会让下游 `childShapes` 少一层、也会让 `ShapeType` 层面的断言失败。
若 R1 采用方案 B（真实顶层子件序），这一层差异会直接影响 `CompoundFilter.items` 的索引
口径，故请一并给出裁定：`split` 是否也应统一返回 `compound`（或提供 `wrap?: 'compound'`）。

### R3 `FeatureBooleanFragments` 等价式 —— **不成立**（结论已定，需新增 op）

`SplitAPI.booleanFragments` 的实际语义是：

```python
pieces, map = list_of_shapes[0].generalFuse(list_of_shapes[1:], tolerance)
if mode == "Standard":
    return pieces            # generalFuse 的全部分胞，含来自各 source 的碎片
```

即「对 `Objects` 全体做一次 multi-arg general fuse，输出**全部分胞**」。
`split(fuseAll(objects), objects)` 得到的是「融合体被 objects 切开后**属于融合体**的分胞」，
既不含只来自工具侧的分胞，也不保留 generalFuse 的源标注（`map`）。实测反例（`ship`）：
`BooleanFragments` 的 children 含一条纯边（`L 45.556`，来自 `Sketch/BlendCurve` 线框）与一个
退化 compound；`fuseAll` 会把这些线框并掉，切不出同样的分胞集合。

⇒ 提案新增：

```text
booleanFragments(objects: Shape[], options?: { fuzzy?: number }): Shape
```

语义 = `objects[0].generalFuse(objects[1:], fuzzy)` 的分胞集合（与 FreeCAD `Standard` 模式同口径）。

### R4 `FeatureConnect` 语义 —— 不能由 split 组合表达，需专门的 `connect`

属性契约（`JoinFeatures.py` 的 `FeatureConnect.__init__`/`execute`，与 Slice **不同**）：

| 属性 | 类型 | 说明 |
|---|---|---|
| `Objects` | PropertyLinkList | 待连接对象（≥2；compound 会被 `compoundLeaves` 展开） |
| `Refine` | PropertyBool | true = 结果再 `removeSplitter()` |
| `Tolerance` | PropertyLength | fuzzy 容差 |

**没有** `Mode` / `Base` / `Tools`。几何语义（`JoinAPI.connect`）是启发式：

1. `compoundLeaves` 展开所有 compound；
2. `generalFuse` + `GeneralFuseResult.splitAggregates()`；
3. 对每个 source 取「只属于该 source 的悬垂分胞」，按 `shapeOfMaxSize` 取**最大的一件**留下；
4. 再把与该件相触的相交分胞逐层并入（dual/triple 交…）。

第 3、4 步依赖**尺寸比较与相触判定**，不是纯拓扑映射 ⇒ 即便有 `booleanFragments` 也不能
静态复现。故提案新增：

```text
connect(objects: Shape[], options?: { fuzzy?: number; refine?: boolean }): Shape
```

否则转换器对 `FeatureConnect` 保持显式 gap（计划 §7.1 P0-4 同此结论）。

## 3. 实证

复现素材：`fixtures/qq/01.FCStd`、`fixtures/qq/ship.FCStd`（`faijs-freecad` 仓内，
容器里 `assets/PartShape*.brp` 已解出）。

### 3.1 `01`：`split` 的碎片序与 FreeCAD 一致

FreeCAD 侧：

```python
# freecadcmd
import FreeCAD as App
doc = App.openDocument("01.FCStd")
for k in doc.getObject("Slice").Shape.childShapes():
    print(k.Area, sum(e.Length for e in k.Edges))
```

```
6165.27 315.94
897.51  141.70
```

本仓侧（`Probe` 见 §4）：

```js
let base = cad.import_brep({ asset: "PartShape4" }); // Sweep
let tool = cad.import_brep({ asset: "PartShape6" }); // Extrude
let pieces = cad.split(base, [tool]);
```

导出 STEP 后用 `Part.read` 读回：

```
6165.27 315.94
897.51  141.70
```

顺序、面积、边长全部一致 ⇒ **只差按序号取件**。

`CompoundFilter.items` 同为 0 起：`Slice_child0.items="0"` → 第 1 件，
`Slice_child1.items="1"` → 第 2 件（FreeCAD 属性实测）。

### 3.2 `ship`：`split` 丢了零面积退化件（会错位）

FreeCAD `Slice.Shape.childShapes()`：

```
[0] area 620.0037 L 97.5376
[1] area 9393.2398 L 393.6889
[2] area 0.0        L 416.0327  ← 退化件，但 CompoundFilter 仍按它计数（Slice_child2.items="2"）
```

本仓 `cad.split(BooleanFragments001, [Extrude])`（内核级测量，同 §3.4）：

```
[0] area 620.0032 L 97.5376
[1] area 9393.0347 L 393.6889
（缺第 3 件）
```

⇒ 即使有了 `child`/`childShapes`，没有 `keepDegenerate` 也会取错件。

### 3.3 `01`：碎片序一致，但**封装层级**差一层（2026-12-24 复核）

FreeCAD `Slice.Shape` = `Compound`，children 是 2 个 **Shell**；本仓 `cad.split` 的结果
`getShapeType()` = **`shell`**（直接含 2 个面）。逐件面积/边长一致（§3.1），但：

| 侧 | 类型 | children |
|---|---|---|
| FreeCAD `Slice` | `Compound` | `[Shell 6165.271/L315.945, Shell 897.513/L141.700]` |
| faijs `split(Sweep,[Extrude])` | `shell` | `childShapes(...)` → `[Face 6165.27, Face 897.51]` |

⇒ `childShapes` 在 shell 上语义正确（返回面），序号也一致；差的只是 FreeCAD 多包一层的
`makeCompound`（见 R2 的「另一处结构差异」）。

### 3.4 `ship` 精确复核（2026-12-24，内核级测量）

`cad.split(BooleanFragments001=PartShape7, [Extrude=PartShape9])`：

| 项 | faijs 结果 | FreeCAD `Slice` |
|---|---|---|
| 结果类型 | `compound` | `Compound` |
| face 分胞 | `620.0032 / L97.5376`、`9393.0347 / L393.6889` | `620.0037 / L97.5376`、`9393.2398 / L393.6889` |
| edge 分胞 | 7 条（含面内共享边重复计数） | 第 3 件为退化 `Compound`（`A 0 / L416.0327`，6 edges） |
| `childShapes(结果)` 项数 | **8**（2 face + 6 edge，各档拼接） | **3**（`items="2"` 指向退化件） |

注：面积有 ~2e-4 mm² 级差异（BOPAlgo_Splitter 与 generalFuse 的容差口径不同），
`ship` 的第 3 件则**完全缺失**。

## 4. 最小复现脚本（可直接跑）

```js
// repro.mjs — node repro.mjs <convertedDir> <baseAsset> <toolAsset...>
import '@faicad/faijs';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cliRun } from '@faicad/faijs/node';
import { setSketchSolverInitFn } from '@faicad/faijs/sketch';
import { createNodePlanegcsSolver } from '@faicad/faijs/sketch/node';
setSketchSolverInitFn(createNodePlanegcsSolver);

const [prodDir, base, ...tools] = process.argv.slice(2);
const tmp = mkdtempSync(join(tmpdir(), 'repro-'));
mkdirSync(join(tmp, 'model'), { recursive: true });
const lines = [`let base = cad.import_brep({ asset: "${base}" });`];
tools.forEach((t, i) => lines.push(`let t${i} = cad.import_brep({ asset: "${t}" });`));
lines.push(`let pieces = cad.split(base, [${tools.map((_, i) => `t${i}`).join(', ')}]);`);
// 0.53.2 现状：let p0 = cad.childShapes(pieces)[0];   （compound 场景语义不完整，见 §3.4）
// 期望（R1 方案 A）：let p0 = cad.child(pieces, 0);
writeFileSync(join(tmp, 'model', 'main.faijs'), lines.join('\n'));

const out = join(tmp, 'out.step');
const r = await cliRun(join(tmp, 'model', 'main.faijs'), out, {
  assetsDir: join(prodDir, 'assets'), projectRoot: tmp, include2D: true,
});
console.log(r.ok ? out : `FAILED: ${r.error}`);
```

```bash
# 01: base=Sweep=PartShape4, tool=Extrude=PartShape6
node repro.mjs <faijs-freecad>/fixtures/qq/MISMATCH/01 PartShape4 PartShape6
# ship: base=BooleanFragments001=PartShape7, tool=Extrude=PartShape9
node repro.mjs <faijs-freecad>/fixtures/qq/MISMATCH/ship PartShape7 PartShape9

# 读回每个碎片（freecadcmd）
python: sh = Part.read(path); [ (k.Area, sum(e.Length for e in k.Edges)) for k in sh.childShapes() ]
```

## 5. 验收标准

### 5.1 已满足（0.53.2）

1. `cad.childShapes(shell)` 对 §3.3 的两件返回与 FreeCAD 一致的几何与顺序
   （面积/边长在 1e-3 内；`01` 的 `childShapes(p)[0..1]` 实测不越界、项数 = 2）。

### 5.2 待满足

2. **`compound` 顶层子件**：`ship` 场景下 `childShapes(pieces)`（或 `child(pieces, i)`）
   必须给出 **3** 项且序为 `[Face, Face, Compound]`，与 `CompoundFilter.items="2"` 对齐；
3. `split(..., { keepDegenerate: true })` 在 §3.4 返回 **3** 个 child，且第 3 件
   `length ≈ 416.0327`；缺省行为不得改变（不影响现有用例）；
4. `fuzzy` 透传后，`Tolerance ≠ 0` 的文档不再需要转换器判 unsupported；
5. `booleanFragments(objects, { fuzzy })` / `connect(objects, { fuzzy, refine })`
   在 `ship` / `benz` / `折刀ID外观设计` 上复现 FreeCAD children 集合；
6. 越界 / 非 compound 报**明确错误码**，不得返回 `undefined` 延后到运行期炸。

### 5.3 结构口径裁定（R2 附带）

7. `split` 多碎片时的封装层级（`shell` vs `compound`）需与 FreeCAD
   `SplitAPI.slice` 的 `makeCompound(result)` 口径一致，或提供显式开关。

## 6. 转换器侧现状（2026-12-24）

- `src/proxy-replay/index.ts` 做**静态判定**：Proxy 状态解码 → 属性契约 → `Mode` 白名单
  → `Tolerance` → **faijs 内核能力清点**（`PROXY_REPLAY_CAPS`）→ `_CompoundFilter` 引用检查；
  每类的能力需求集中在一张表里，上游补齐一项就置一项 `true`。
- 当前 16 个单测全绿；几何接线**保持关闭**——所有 P0 类都命中能力清点，返回的
  reason 形如 `proxy-replay-unavailable:FeatureSlice:pending-upstream-caps=…`。
  这是**路线信息**（该走哪条路），不是拒发结论：重放不可用 ⇒ 对象照既有
  L1→L2→L3 路线落地（当前为认证后的 L3′ 导入），**产品照常转换发货**。
  逐类待补能力（信息项）：

  | 夹具 | 代理链 | 待补能力（reason 片段） |
  |---|---|---|
  | `01` | `Slice`(Split) → `Slice_child0/1` → `Slice001` → `BooleanFragments` → … | `cad.split(degenerate-preserving)` / `cad.childShapes(direct-children)`（`Slice`）；链尾 `BooleanFragments` 另缺 `cad.booleanFragments` |
  | `ship` | `BooleanFragments` → `BooleanFragments001` → `Slice`(Split) → `Slice_child0..2` → `BooleanFragments002` | `cad.booleanFragments`（第 1 环） |
  | `benz` | `Slice`(Split) + `Connect`(×5) + `BooleanFragments`(×多) | `cad.connect` 与 `cad.booleanFragments` |
  | `TWS` | `Slice`(Split) → `Slice_child0..5` | 同 `01`（`cad.split`/`childShapes` 语义） |
  | `折刀ID外观设计` | `Slice`×3 + `Connect`×2 + `BooleanFragments`×2 | `cad.connect` 与 `cad.booleanFragments` |

  ⇒ 拿到上述 op 前重放不启用，但**没有任何转换被卡住**：五个 P0 夹具仍按
  L3′ 认证路径产出可运行的 faijs。
- 解锁后 P0 目标不变：五件从 MISMATCH/NEAR 收敛（当前归档 MATCH 139 / NEAR 10 / MISMATCH 12）。

## 7. 不做什么

- 不要求 faijs 提供通用 compound 遍历/数组索引语法（方案 A 的单点 `child` 或
  方案 B 的保序 `childShapes` 二者择一即可；转换器侧序号是编译期常量）；
- 不要求 faijs 执行 Python 或读 `.brp`；
- 不改变 `split` 的既有默认行为（`keepDegenerate` 缺省保持现状，避免影响现有用例）。

---

## 8. 进展（2026-12-24 复核）

### 8.1 R1 的交付形态变了：`cad.child` → `cad.childShapes`

faijs 工作树先落地 `cad.child(shape,index)`（提交 `e1860f68`），随后改名并改签名为列表
形态（提交 `095281fe`「rename cad.child to cad.childShapes aligned with FreeCAD signature」），
已随 **`@faicad/faijs` 0.53.2** 发布：

| 文件 | 内容 |
|---|---|
| `packages/core/src/api/brep-operations/childFns.ts` | `childShapesBrep`：签名对齐 FreeCAD `Part.Shape.childShapes(cumOri=true, cumLoc=true)`；`cumOri=false`/`cumLoc=false` 报 `CHILD_UNSUPPORTED_FLAG`；按形状类型取直接子件档（`solid→shell`、`shell→face`…），`compound` 走六档拼接 |
| `packages/core/src/api/surface/arg-spec.ts` | 条目 `name: 'childShapes'`，`kind:'brep-op'`、`engines:['occt']`、`scriptFace:true`、`returnsResult:true` |
| `packages/core/src/lang/symbol-table.generated.ts` | 重新生成（224 entries） |

faijs 侧注释已自述限制：「`compound` 是唯一有歧义的一档（occt-wasm 没有顶层 children
迭代）：同质复合体按类型优先级取第一非空档即可；混杂子件（面 + 线框混装）无法静态判定，
本文档按"各档拼接"取，转换器侧只用它处理同质场景」。

⇒ 交付的是**同质场景可用**的 `childShapes`；R1 要求的「混杂 compound 顶层子件保序」
仍未交付（§3.4 实测 8 项 vs 3 项）。

### 8.2 本仓这边的动作

- 依赖升级到 `@faicad/faijs-all@^0.53.2`（`@faicad/faijs-mesh` 已删除，网格端口改从
  聚合包的 bundled 子路径导入）；
- `src/proxy-replay/index.ts` 加入内核能力清点（见 §6），reason 精确到能力键（信息项）；
- `src/l3-prime.ts` 的 `API_CHECKED_VERSION` 跟进到 `@faicad/faijs@0.53.2`。

## 9. 仍需上游提供的 API（汇总）

| # | 归属 | 签名 | 现状 |
|---|---|---|---|
| A | faijs core | `child(shape, index): Shape`（0 起、TopoDS_Iterator 序、越界明确报错）**或**修正 `childShapes` 对 compound 的语义 | 0.53.2 只有「各档拼接」版 |
| B | occt-wasm | `split` 的 `keepDegenerate`（保留零面积/退化单元） | 缺省丢弃；faijs `split` 只是转发 |
| C | occt-wasm | `split` 的 `fuzzy`（=BRepAlgoAPI 的 fuzzy value） | 无入参 |
| D | faijs core | `split(..., options?: { fuzzy?; keepDegenerate?; wrap?: 'compound' })` 透传 | `SPLIT_PARAMS` 只有 `shape`/`tools` |
| E | faijs core | `booleanFragments(objects, options?: { fuzzy? }): Shape` | 无 |
| F | faijs core | `connect(objects, options?: { fuzzy?; refine? }): Shape` | 无 |

其中 **B/C 是内核层**（`occt-wasm` 的 `BOPAlgo_Splitter` 封装），A/D/E/F 是 faijs 层。
D 的 `wrap` 用于对齐 §3.3 的封装层级差异（不设时保持现状，避免影响现有用例）。
