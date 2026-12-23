# [faijs] 需要 compound 子件选取与 split 完整性（FCStd proxy 重放阻塞）

- 状态：提案（待 faijs core 评审）
- 提出方：`faijs-freecad`（FCStd → faijs 转换器）
- 提出日期：2026-12-23
- 关联计划：`docs/plans/2026-12-23-python-proxy-l2-replay-plan.md` §7.1
- 期望版本：`@faicad/faijs` 0.52 之后；`occt-wasm` 5.24.1
- 标签：`api`, `boolean`, `topology`, `converter-blocker`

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
2. 从 split 结果的 compound 里**按序号取子件** —— **当前 API 没有**。

另外实测发现 `cad.split` 会丢退化单元，导致序号错位（§3.2）。

## 2. 请求（4 项）

### R1（阻塞项）`child(shape, index): Shape`

```text
child(shape: Shape, index: number): Shape
```

- `index` 从 **0** 起；
- 取 compound 的**顶层子件**，顺序 = `TopoDS_Iterator` 序（与 FreeCAD
  `Shape.childShapes()` 相同，也是 `CompoundFilter.items` 的口径）；
- 越界 / 非 compound ⇒ 明确错误码，不做兜底。

### R2 `split` 的完整性开关（阻塞项）

`split` 必须能返回**全部** `BOPAlgo_Splitter` 单元，包括零面积/退化单元（§3.2 证据）。若
内核默认过滤退化件，请加显式开关：

```text
split(shape: Shape, tools: Shape[], options?: { fuzzy?: number; keepDegenerate?: boolean }): Shape
```

- `keepDegenerate: true` ⇒ compound 的 children 数量/顺序与 FreeCAD 一致；
- `fuzzy` 对应 FCStd 的 `Tolerance`（`FeatureSlice`/`FeatureBooleanFragments`/`FeatureConnect`
  都有该属性，默认 0）。

### R3 `FeatureBooleanFragments` 等价式确认（一句话即可）

请确认是否成立（成立则转换器直接发它，不新增 op）：

```text
fragments(objects) ≡ split(fuseAll(objects), objects)
```

不成立的话，建议新增 `booleanFragments(objects: Shape[]): Shape`。

### R4 `FeatureConnect` 语义确认（一句话即可）

`BOPTools.JoinFeatures.FeatureConnect`（`Mode=Standard`）与 Slice 的差异是"连接相邻单元"。
请给出等价构造（`split` + merge？或专门的 `connect`），否则转换器对该类保持显式 gap。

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
[0] area 620.00  L 97.54
[1] area 9393.24 L 393.69
[2] area 0.00    L 416.03   ← 退化件，但 CompoundFilter 仍按它计数（Slice_child2.items="2"）
```

本仓 `cad.split(BooleanFragments001, [Extrude])` 导出后：

```
[0] area 620.07  L 97.54
[1] area 9393.55 L 393.69
（缺第 3 件）
```

⇒ 即使有了 `child`，没有 `keepDegenerate` 也会取错件。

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
// 期望（R1 落地后）：let p0 = cad.child(pieces, 0);
writeFileSync(join(tmp, 'model', 'main.fai.js'), lines.join('\n'));

const out = join(tmp, 'out.step');
const r = await cliRun(join(tmp, 'model', 'main.fai.js'), out, {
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

1. `cad.child(pieces, i)` 对 §3.1 的两件逐一返回与 FreeCAD 一致的几何
   （面积/边长/bbox 在 1e-9 内）。
2. `split(..., { keepDegenerate: true })` 在 §3.2 返回 **3** 个 child，且
   `child(pieces, 2)` 的 `length ≈ 416.03`。
3. `child` 越界报明确错误（不得返回空 shape 或静默取末件）。

## 6. 转换器侧现状（不阻塞本提案评审）

- `src/proxy-replay/index.ts` 已实现静态派发/契约校验（11 个单测），`ready` 判定就绪；
- 几何接线保持关闭：被 `_CompoundFilter` 引用的对象一律返回
  `proxy-replay-needs-child-extraction`，继续走 L3′ 认证冻结（现状，不猜着发）；
- 解锁后 P0 目标：`01`、`benz`、`ship`、`TWS`、`折刀ID外观设计` 五件从
  MISMATCH/NEAR 收敛（当前归档 MATCH 139 / NEAR 10 / MISMATCH 12）。

## 7. 不做什么

- 不要求 faijs 提供通用 compound 遍历/数组索引语法（`child` 单点足够，转换器侧
  序号是编译期常量）；
- 不要求 faijs 执行 Python 或读 `.brp`；
- 不改变 `split` 的既有默认行为（`keepDegenerate` 缺省保持现状，避免影响现有用例）。

---

## 8. 进展（2026-12-23，faijs 工作树已实现 R1）

`cad.child(shape, index)` 已在 faijs 仓库**工作树**落地（未提交/未发布）：

| 文件 | 内容 |
|---|---|
| `packages/core/src/api/brep-operations/childFns.ts` | `childBrep`：0 起；按形状类型取**直接子件**（`solid→shell`、`shell→face`、`face→wire`、`wire→edge`、`edge→vertex`、`compsolid→solid`，`compound` 按维度优先级）；越界/负/非整数/vertex 无子件 ⇒ 明确错误码 |
| `packages/core/src/api/surface/arg-spec.ts` | 新条目 `name: 'child'`，`kind: 'brep-op'`、`scriptFace: true`、`naming: identity` |
| `packages/core/src/api/generated/*` | `gen:surface` 重新生成（`topology.ts` / `script-face.ts` / manifest） |
| `packages/core/src/lang/symbol-table.generated.ts` | `gen-symbol-table` 重新生成（227 entries） |
| `scripts/gen-ops-api-inventory.ts` | `DERIVED_GROUP` 增加 `child: '结构'`；手册重新生成并 `--check` 通过 |
| `packages/core/test/api/child.test.ts` | 4 用例：声明序取件（体积/尺寸锁定）、`solid→shell` 直接子件、越界失败、负/非整数失败 |

faijs 侧验证：`test/api/child.test.ts`（4 passed）、`test/boolean`（42 passed / 2 expected-fail）、
`test/api/{brep-topology,compound-geom,split-by-plane,split-by-plane-naming,surface,surface-mechanism}`
（41 passed）、`npm run typecheck`、`npm run lint`、`check-ops-api-inventory` 全绿。

本仓（faijs-freecad）用 faijs 工作树构建包（`npm pack` → 临时安装）在真实语料上验证：

```text
01.FCStd：cad.split(Sweep, [Extrude]) → cad.child(pieces, 0/1)
  child 0 = 1 face / 4 edges / size [62.72, 102.15, 26.01]
  child 1 = 1 face / 4 edges / size [45.82, 28.54, 11.47]
FreeCAD childShapes()：area 6165.27 / L 315.94 与 897.51 / L 141.70 —— 一致
```

**仍待办**：R2（`split` 的 `fuzzy`；`ship` 的退化子件）、R3（fragments 等价式）、R4（connect 语义）。
R1 需要发布（示例版本 `0.52.2`）后，本仓才能把 `proxy-replay` 的几何接线打开。
> 注（2026-12-23）：R2 的 `fuzzy`/退化子件属于**内核层**（`occt-wasm` 的
> `BOPAlgo_Splitter` 封装，faijs 的 `split` 只是转发），因此 R2 需提给 occt-wasm；
> faijs 侧在有内核参数后会加 `split(..., { fuzzy })` 透传。
