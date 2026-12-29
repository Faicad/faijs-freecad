# P1-9 剩余项实施方案：多岛 / 分离曲线的多轮廓 wire 重建

- 日期：2026-12-29
- 状态：已实施（2026-12-29，Step 1 / Step 2 均已落地并完成样本验收）
- 关联计划：`docs/plans/2026-12-28-import-brep-reduction-plan.md` §P1-9
- 前置已完成：
  - `ba39a2d7`：`to-fcstd` 支持 `ellipse` 轮廓段（整椭圆 / 椭圆弧）
  - `d0a65277`：转换器对落盘闭环 + 求解丢环的 ellipse 草图静态走 `cad.profile`

## 1. 问题定义

P1-9 的原始 `sketch-open-chain-broken` 扫描共 32 个对象。前置两个提交已把其中 **6 个对象（5 个产品）**的「落盘有闭环、求解器丢环、含 ellipse」案例转为 `cad.profile`（下文称「闭环簇」）。

本方案只解决剩余 **26 个对象 / 16 个产品**：它们**没有闭环**，是真实的多岛或多条分离曲线，当前代码因为 G1-open 分支硬性要求「恰好一条开口轮廓」而全部回退到 `import_brep` L3′。

### 1.1 目标

把这 26 个对象中能够精确表达的多岛 / 分离曲线，改为参数化几何重建（`cad.sketchOnPlane({ contours, as: 'wire' })`），同时：

- 不新增任何 `import_brep` 调用；
- 不改变约束投影、不运行期尝试、不静默丢段、不补连接边、不把曲线降级成折线采样；
- 输出语义、拓扑和几何与 FreeCAD 真值一致，经 roundtrip gate 与 FreeCAD v2 parity 验收。

### 1.2 非目标

- 不处理 rational B-spline（`weights` 非全 1）；
- 不处理 periodic B-spline、degree 1 展开成折线的 spline、带裁剪区间（trim）的 spline；
- 不处理 hyperbola / parabola（当前 `DraftSegment` 与 `to-fcstd` 无精确段映射）；
- 不处理 mixed closed + open 的 G1-open 分支（全闭轮廓仍走已有 `cad.profile` 路径）；
- 不改变 `equivalence-gate`、断链结果仍保留 `sketch-open-chain-broken` L3′ 回退。

## 2. 现状分析

### 2.1 为什么现在必须「唯一开口链」

`src/sketch-open-wire.ts` 的 `openWireContour()` 是 G1-open 回退的唯一入口，其契约是：

- 输入 canonical `SketchGeom[]`，只取非构造图元；
- 只支持 `line` / `arc`，其余 kind 返回 `undefined`；
- 用 `chainDraftEdges()` 按共享端点重排；
- 强制 `contours.length === 1` 且 `!contours[0].closed`，否则返回 `undefined`；
- 输出单条 `cad.sketchOnPlane({ contours: [{ segments, closed: false }], as: 'wire' })`。

这个限制来自历史实现：G1-open 最初只用于修复「FreeCAD 真值是 1 条开口导线、但 FCStd 图元书写顺序不是链序」的一批 bench 样本；单条 wire 要作为 sweep/loft 的单一 spine。它不是 faijs 的几何能力限制，也不是 FreeCAD 的表达限制。

### 2.2 faijs 侧已具备多链能力

`C:\my\faijs\packages\core\src\api\sketch-on-plane.ts` 已明确：

- `as: 'wire'`：每个输入 contour 组装为一条 wire，按输入顺序输出；
- 单个 contour → 一条 wire；多个 contour → wire compound；
- 开放链路可以被 `assembleWire` 接受并形成 open wire（不是错误输入）。

因此本方案不需要修改 faijs 上游，只需要转换器**不要再把多连通分量误判为不可表达**，而是发成多 contour 的 `sketchOnPlane(as:'wire')`。

### 2.3 现有代码可复用的基础设施

1. **`src/draft-draw.ts`**
   - `DraftContour { segments, closed }` 与 `DraftEdge { a, b, segments }` 已存在；
   - `chainDraftEdges(edges, tol)` 已按共享端点把边划分为**多组连通分量**，且注释明确「匹配失败就重新起链，而不是丢边」；
   - `DraftSplineSegment` 已存在，字段与 `ProfileSplineSeg` 兼容：`degree / poles / knots / multiplicities / periodic / weights / first / last / x1,y1,x2,y2`；
   - `reverseSplineSegment()` 已实现精确反向（控制点逆序、节点反射、重数/权值逆序、trim 范围反射），所以 `chainDraftEdges` 可以安全反向 spline 边；
   - `snapContour()` 对所有含 spline 的轮廓不做量化，保留核端原始精度，避免缝接误差。
2. **faijs `@faicad/faijs/sketch`**
   - 导出 `evalBSpline`，可用于按 `knots[degree]` / `knots[len-degree-1]` 精确求 spline 两端点；
   - canonical bspline 字段：`poles: {x,y}[]`, `knots: number[]`（展开的节点向量）, `degree`, `periodic?`, `weights?`。
3. **`src/to-fcstd/plan.ts`**
   - `contoursToCanonicalGeoms()` 已支持 `spline` 段（展开 `multiplicities`；非有理且 degree>1 且未裁剪时生成 canonical bspline）；
   - `contoursToCanonicalGeoms()` 的 `ellipse` 段已由 `ba39a2d7` 补齐；
   - `xml.ts` / `toFreeCadGeoms()` 已能把 canonical bspline、ellipse 写回 FreeCAD 草图；
   - 现有 `spline` 分支对 rational weights 非全 1、trim 超范围等已有静态 fail 入口。
4. **`src/codegen.ts`**
   - G1-open 分支目前只调用 `openWireContour()` 并把结果包成单 contour；
   - `prepareContoursForEmission()` 可直接接受多个 `ProfileLoop`（已有 Draft A1 多轮廓用法）；
   - `openSketchNames` / `profileOnly` / `frameCarriers` 机制已存在，下游闭合轮廓消费方据此回退。

### 2.4 剩余 26 个样本清单与分类（2026-12-29 扫描）

扫描命令：`node node_modules/tsx/dist/cli.mjs out/probe/scan-open.spec.mjs`（`out/` 为本地 scratch）。

#### A. 纯 `line` 多分量：10 个对象

| 产品 | 对象 | 图元 |
|---|---|---|
| `library/101` | `Sketch001` | `line:4`（三条连续 + 一条独立） |
| `qq/benz` | `Sketch001` | `line:2` |
| `qq/buick022` | `Sketch001` / `Sketch007` / `Sketch009` | 各 `line:2` |
| `qq/ClassA+Surface` | `Sketch001` | `line:2` |
| `qq/devsurface` | `Sketch004` | `line:2` |
| `qq/keys` | `Sketch001` | `line:2` |
| `qq/NewMI` | `Sketch` | `line:2` |
| `qq/testaglin` | `Sketch005` | `line:2` |

这批不需要新增图元类型；把 `openWireContour` 扩展成返回全部连通分量即可直接落地。

#### B. 含 `bspline`：15 个对象

| 产品 | 对象 | 图元 |
|---|---|---|
| `qq/benz` | `Sketch` / `Sketch002` | 各 `bspline:2` |
| `qq/buick022` | `Sketch` / `Sketch002` | `bspline:2` / `bspline:4` |
| `qq/demo` | `Sketch` | `bspline:2` |
| `qq/devre` | `Sketch` / `Sketch002` | `bspline:4` / `bspline:2` |
| `qq/devsurface` | `Sketch003` | `bspline:2` |
| `qq/doorsurface` | `Sketch` | `bspline:2` |
| `qq/ESO-Phone` | `Sketch001` | `arc:1, bspline:1`（端点不接） |
| `qq/keys` | `Sketch` | `bspline:2` |
| `qq/ship` | `Sketch` | `bspline:2` |
| `qq/基本草图` | `Sketch01001` | `line:6, arc:3, bspline:3` |
| `qq/拆分目标实例` | `Sketch001` | `bspline:2` |
| `qq/龙骨扫掠` | `Sketch001` | `bspline:14` |

这批需要补齐 canonical `bspline` → `ProfileSplineSeg` 的精确映射；其他图元 `line/arc` 已存在。

#### C. `line + arc` 多岛：1 个对象

| 产品 | 对象 | 图元 |
|---|---|---|
| `qq/基本草图` | `Sketch01` | `line:5, arc:4` |

只需多轮廓发射即可覆盖，不需要新增图元类型。

> 注：若后续扫描显示对象/图元数量变化，以实施前重新运行 `scan-open.spec.mjs` 为准；分类和实现边界不变。

## 3. 总体设计

核心改动只有三处：

1. **`src/sketch-open-wire.ts`**：把单链 `openWireContour()` 扩展为多轮廓 `openWireContours()`，并补 `bspline` 精确转换；
2. **`src/codegen.ts`**：G1-open 分支把 `openWireContours()` 返回的全部 contours 一次传给 `cad.sketchOnPlane(..., as:'wire')`；
3. **测试与验收**：新增单测、to-fcstd 多轮廓测试、真实样本 roundtrip / FreeCAD v2 parity 回归。

不采用「每个分量各发一个 `cad.sketchOnPlane` 再加 `cad.compound`」的方案：一个 FreeCAD Sketch 对象应映射成一个 faijs 变量，拆成多变量会破坏对象级映射、下游引用与 `profileOnly` 语义，且 faijs 单次 `sketchOnPlane(as:'wire')` 已经原生返回 wire compound。

## 4. 详细技术方案

### 4.1 `src/sketch-open-wire.ts`：新增 `openWireContours()`

#### 4.1.1 类型与返回契约

```ts
export interface OpenWireSet {
  /** 全部连通分量；每项 closed 必须为 false（G1-open 只处理 provablyOpen 草图） */
  contours: DraftContour[];
}

/**
 * 把 provablyOpen 的 canonical sketch geoms 按共享端点重排为全部开口轮廓。
 * - 支持 line / arc / 非有理、非周期、degree >= 2、无裁剪的 bspline；
 * - 任一分量无法精确表达或重排后闭合 → 返回 undefined；
 * - 不丢边、不补边、不采样折线。
 */
export function openWireContours(geoms: readonly SketchGeom[]): OpenWireSet | undefined;
```

保留旧 `openWireContour()` 仅作为兼容包装（当且仅当 `openWireContours()` 恰好返回 1 条时返回该条，否则 undefined），或同步删除并更新唯一调用方 `codegen.ts` 与测试；**不允许**两套实现逻辑分叉。

#### 4.1.2 图元转换规则

逐 `SketchGeom` 遍历，跳过 `g.construction === true` 与 `g.kind === 'point'`：

- **`line`**：与现实现完全一致：
  - `a=[x1,y1], b=[x2,y2]`；
  - segment `{ kind:'line', x1,y1,x2,y2 }`。
- **`arc`**：与现实现完全一致：
  - 端点用 `cx + r*cos(a0/a1), cy + r*sin(a0/a1)`；
  - segment `{ kind:'arc', cx, cy, radius:r, startAngle:a0, endAngle:a1, ccw: g.ccw ?? true, x1,y1,x2,y2 }`。
- **`bspline`**：精确映射到 `DraftSplineSegment`，步骤如下：
  1. 读取 `degree`、`poles`、`knots`、`periodic`、`weights`；
  2. 静态拒绝以下情况（返回 `undefined`，不降级）：
     - `degree` 非 >= 2 的整数（degree 1 在 `to-fcstd` 会被展开成多条 line，改变边拓扑）；
     - `periodic === true`（当前 `to-fcstd` 不保留 periodic 语义）；
     - `weights !== undefined` 且存在 `|w-1| > 1e-12`（rational B-spline，当前 `to-fcstd` 拒绝）；
     - `poles.length < degree + 1`；
     - `knots.length !== poles.length + degree + 1`（非合法 clamped 展开节点向量）；
     - 节点序列非非递减，或重复节点不能按位相等（`===`）分组（不近似合并节点值）；
  3. 将展开 `knots` 分组为 `distinctKnots + multiplicities`：
     - 连续相同值（严格 `===`）合并为一个节点值并计数重数；
     - 重数必须为正整数；
     - 该结果与 `ProfileSplineSeg` 的 `knots/multiplicities` 口径一致；
  4. 求参数域：`lo = knots[degree]`，`hi = knots[knots.length - degree - 1]`；要求有限且 `hi > lo`；
  5. 用 `@faicad/faijs/sketch` 导出的 `evalBSpline` 计算精确端点：
     - `data = { poles, knots, degree, periodic: false, ...(weights if all 1 omit) }`；
     - `start = evalBSpline(data, lo)`，`end = evalBSpline(data, hi)`；
     - 构造 `DraftSplineSegment`：
       ```ts
       {
         kind: 'spline',
         degree,
         poles: poles.flatMap(p => [p.x, p.y]),
         knots: distinctKnots,
         multiplicities,
         periodic: false,
         first: lo,
         last: hi,
         x1: start.x, y1: start.y,
         x2: end.x, y2: end.y,
       }
       ```
     - `weights` 全为 1 时省略（不传无意义数组）。
  6. 推入 `{ a: [start.x,start.y], b: [end.x,end.y], segments: [splineSeg] }`。
- **其他 kind（`circle` / `ellipse` / `hyperbola` / `parabola`）**：本阶段直接返回 `undefined`（保留 L3′）。其中 `circle` 不是开弧；`ellipse`/`hyperbola`/`parabola` 当前 `DraftSegment` 未定义精确段类型，禁止用采样折线替代。

#### 4.1.3 连通分量划分与输出约束

1. 按 `geoms` 原始顺序生成 `edges`（排除构造图元与 point）；
2. 若 `edges.length === 0` → `undefined`；
3. 调用 `chainDraftEdges(edges, draftTolerance(edges))`；
4. 若 `contours.length === 0` → `undefined`；
5. 若任一 `contours[i].closed === true` → `undefined`：本分支入口已由 `provablyOpen` 判定无闭环，若重排后闭合说明判定口径冲突，按既有规则 fail-closed，不改走闭合轮廓；
6. 返回 `{ contours }`。

**顺序与确定性：**

- 不新增排序或重排；`chainDraftEdges` 本身按 `edges` 的 seed 下标扫描，连通分量顺序由「最小原始图元下标」决定，稳定确定；
- 分量内部的链路方向由 seed 原始方向决定；`chainDraftEdges` 对反向边使用精确 `reverseSegment`（含 `reverseSplineSegment`）；
- 每个 contour 的 `segments` 不截断、不丢段、不合并节点。

### 4.2 `src/codegen.ts`：G1-open 多轮廓发射

现有分支条件保持不变：

```ts
if (inputs && provablyOpen && !closedProfileRefs.has(name) &&
    !openChainIsContinuous(inputs.geoms)) {
  const openSet = openWireContours(inputs.geoms);
  if (openSet) {
    ...
  }
}
```

在成功分支中做以下修改：

1. 调用 `openWireContours(inputs.geoms)` 替代 `openWireContour(...)`；
2. 发射一次 `cad.sketchOnPlane`，`contours` 为全部连通分量：

   ```ts
   params: {
     contours: prepareContoursForEmission(openSet.contours),
     plane,
     as: 'wire',
   }
   ```

   - `openSet.contours` 的每一项都已是 `DraftContour`（`{ segments, closed: false }`）；
   - 保持 `profileOnly: true`；
   - 保持 `plane` 的现有构造逻辑（identity → `{ name:'XY' }`，非 identity → `{ origin, normal, xAxis }`）；
3. 保持 `openSketchNames.add(name)` 与 `if (plane) frameCarriers.add(name)`；
4. reason 更新为多轮廓感知形式，保留旧前缀以降低测试波及：

   ```ts
   reason: `sketch-open-wire(${openSet.contours.length} contours, ${
     openSet.contours.reduce((n, c) => n + c.segments.length, 0)
   } segs)`
   ```

   单轮廓时语义不变；若现有测试断言旧文案差异，随实现同步更新测试；
5. 若 `openWireContours` 返回 `undefined`，无条件落入原 fallback（`shape-asset: sketch-fallback(sketch-open-chain-broken)` L3′），不改变现有 reason，不尝试其他启发式。

### 4.3 `to-fcstd` 写入侧核对与必要修复

现有 `contoursToCanonicalGeoms()` 的 `spline` 分支已实现：

- 读取 `poles`、`degree`、`knots`、`multiplicities`、`first/last`；
- 展开 multiplicity 得到完整 knot 向量；
- `degree === 1` 转 line；`degree >= 2` 且非裁剪时生成 canonical `bspline`；
- 非全 1 weights → `contour-spline-rational-unsupported`；
- trim 非完整域 → `contour-spline-trim-unsupported`。

本方案需要在实施时逐项验证：

1. 多 contour 的 `sketchOnPlane(as:'wire')` → `emitContourSketch` 写回 FCStd 是否正常生成多个草图几何（不因 `contoursToCanonicalGeoms` 循环/去重丢轮廓）；
2. `prepareContoursForEmission()` 对多轮廓、多 spline 的 `unifyContourJunctions` 是否保持每个 spline 的 `poles/knots/multiplicities/first/last` 不变；
3. 若发现 `to-fcstd` 侧缺口（例如 `periodic` 被静默丢弃、多轮廓只取第一条等），**必须修复 `to-fcstd` 并补单测**，不得在转换器侧绕过；若属于本方案非目标（如 rational、trim、periodic），必须显式拒绝并保留 L3′。

### 4.4 下游消费与语义边界

- `sketchOnPlane(as:'wire')` 返回：
  - 单轮廓：单 wire（与现有 G1-open 行为一致）；
  - 多轮廓：wire compound。
- 只要存在开口分量，`openSketchNames.add(name)` 必须保留：下游 `cad.extrude` 等需要闭合 profile 的消费者遇到该草图仍走已有冻结 shape-asset 回退，不能误当 face 使用；
- `sweep/loft` 等导线消费者若支持 compound 则正常消费；若某具体样本因下游语义不匹配被门禁/裁判拒绝，属于该下游能力边界，不修改本分支判定；
- `profileOnly: true` 保持不变：多岛草图不作为产品 root 导出，仍通过其引用方/下游参与形状真值。

### 4.5 约束与铁律对照

| 铁律 | 本方案落实 |
|---|---|
| 禁止运行期尝试/修补 | 全部 `openWireContours` 判定在转换期静态完成；不发射 `createSketch` 约束重解，不依赖运行期 catch |
| 约束必须全量投影，不静默丢弃 | 不修改 `fromFreeCadConstraints` / `verdict`；只对 `provablyOpen` 且已具备 canonical inputs 的草图处理，图元解析失败即返回 undefined |
| 不丢几何、不补连接边 | `chainDraftEdges` 对每个连通分量独立输出；禁止只取第一条、禁止拼接不同岛、禁止采样折线 |
| L1 → L2 → L3′ 优先级 | 本方案是 `cad.sketchOnPlane` 的 L2 重建路径（与现有 G1-open 同级，mapping 按现有 rebuilt 口径记录），失败保留 L3′；不冒充 L1 `createSketch` |
| 效果不能回退、不增加 import_brep | 仅将原 `shape-asset: sketch-open-chain-broken` 对象转成多轮廓 wire，不新增任何冻结资产；失败对象原样保留 |
| 确定性 | 输入顺序、seed 扫描、分量顺序、链内方向全部确定；不引入运行期随机/遍历顺序依赖 |

## 5. 分步实施与提交拆分

建议分两个可独立验收的功能提交（每次提交必须同时含代码与对应测试，并同步更新分析文档；文档不得单独提交）：

### Step 1：多轮廓 line/arc 重建

- 修改 `src/sketch-open-wire.ts`：引入 `openWireContours()`，先支持 `line/arc`，放开为返回全部非闭合连通轮廓；
- 修改 `src/codegen.ts`：G1-open 使用多轮廓发射；
- 更新/新增 `src/sketch-open-wire.test.ts`：
  - 两条不连通 line → 2 条开放轮廓；
  - 三条连续线 + 一条独立线（101 类型）→ 2 条开放轮廓；
  - 多条 arc/line 分离轮廓；
  - 重排后闭合 → undefined；
  - 存在不受支持 kind → undefined；
  - 单链行为与旧实现一致。
- 现实验收：`library/101`、`qq/benz Sketch001`、`qq/buick022` 对应 line 对象等；
- 通过后提交并推送双远端。

### Step 2：`bspline` 精确段支持与全量样本验收

- 在 `src/sketch-open-wire.ts` 增加 §4.1.2 的 bspline 分支；
- 补 `src/sketch-open-wire.test.ts`：
  - canonical 非有理 clamped bspline → 精确 `DraftSplineSegment`（字段与 `evalBSpline` 端点逐项断言）；
  - 多段分离 bspline（2 条 / 4 条）→ 多条开放轮廓；
  - `arc + bspline` 不接 → 2 条开放轮廓；
  - degree 1 / periodic / rational / trim 不可表达 / knot 数不匹配 / 节点近似不等 → undefined；
  - bspline 反向链时由 `reverseSplineSegment` 精确反向（节点反射、pole 反序、端点互换）。
- 若发现 `to-fcstd` 多轮廓或 spline 写回缺陷，在 `src/to-fcstd/plan.ts` / 测试中修复：
  - 新增 `sketchOnPlane(as:'wire')` 多 line 轮廓测试；
  - 新增多 bspline 轮廓测试；
  - 验证 FreeCAD 重算无 problems、体积/包围盒/拓扑一致。
- 更新 `docs/analysis/2026-12-28-import-brep-reduction-p0-p1-1.md` 的 P1-9 记录；
- 提交并推送 `gitcode` 与 `origin`（若 GitHub 连接失败如实汇报）。

## 6. 测试与验收标准

### 6.1 单元测试

命令：

```powershell
cd C:\my\faijs-freecad
npm run build
npm run typecheck
npx vitest run src/sketch-open-wire.test.ts src/to-fcstd/to-fcstd.test.ts
```

必须覆盖以下断言：

| 场景 | 期望 |
|---|---|
| 两条分离 line | `openWireContours` 返回 2 条 `closed:false` 轮廓，段数与输入一致 |
| 三条连续 line + 一条独立 line | 2 条轮廓（3 段链 + 1 段链），不丢独立线 |
| 两条分离 bspline | 2 条轮廓；每条 `poles/knots/multiplicities/degree/first/last` 与 canonical 完全一致 |
| `arc + bspline` 端点不接 | 2 条轮廓，不强行连接 |
| 部分分量为闭合 | 返回 `undefined`（provablyOpen 口径冲突） |
| rational bspline（weights 非全 1） | 返回 `undefined` |
| periodic bspline / degree 1 / 坏 knots / 超域 trim | 返回 `undefined` |
| hyperbola/parabola/circle/ellipse 出现在输入 | 本阶段返回 `undefined`，保留 L3′ |
| 多轮廓发射 | `codegen.ts` 生成单个 `cad.sketchOnPlane({ contours:[...2+...], as:'wire' })`，且 reason 含轮廓数/总段数 |
| to-fcstd 多轮廓 | 生成的 FCStd 中对应草图包含全部轮廓/图元；FreeCAD 重算成功 |

### 6.2 真实样本验收

先检查当前基线映射/导入数，再对以下样本执行三项门禁：

1. **roundtrip gate**（`scripts/roundtrip-gate.mjs`）：
   - 每个样本 PASS；
   - 记录 `roots / regenerated / matched`，无 missing。
2. **FreeCAD v2 parity gate**（`scripts/fcstd-parity-gate.mjs`）：
   - 每个样本 `verdict: MATCH`；
   - `gateSummary.unproven === 0`；
   - `gateSummary.certified + fallback + internal === targets`；
   - `archiveContractChecked === samples`；
   - 无 `missingRoots` / `source-gap`（或与基线一致，不得因本改动新增）。
3. **import_brep 不增加**：
   - 对每个样本比较改动前后转换的 `cad.import_brep(` 计数，必须 `after <= before`；
   - 目标对象由 `shape-asset: sketch-fallback(sketch-open-chain-broken)` 变为 `sketch-open-wire(...)`，对应 `.brp` 资产不再被引用。

优先样本顺序（由易到难）：

- 第一组（纯 line，验证多轮廓基础）：`library/101`、`qq/benz Sketch001`、`qq/buick022 Sketch001/007/009`、`qq/ClassA+Surface Sketch001`、`qq/devsurface Sketch004`、`qq/keys Sketch001`、`qq/NewMI Sketch`、`qq/testaglin Sketch005`；
- 第二组（line+arc 多岛）：`qq/基本草图 Sketch01`；
- 第三组（bspline）：`qq/ESO-Phone`、`qq/benz Sketch`/`Sketch002`、`qq/buick022 Sketch`/`Sketch002`、`qq/keys Sketch`、`qq/ship`、`qq/demo`、`qq/devre`、`qq/devsurface Sketch003`、`qq/doorsurface`、`qq/拆分目标实例`、`qq/基本草图 Sketch01001`、`qq/龙骨扫掠`。

全部通过标准：

- 26/26 目标对象（或按实际扫描确认后的剩余集合）中可表达者全部转成 `sketch-open-wire`，且 roundtrip + FreeCAD v2 MATCH；
- 任何失败对象必须保留 `sketch-open-chain-broken` L3′ 并在最终汇报中说明具体不可表达原因（如 rational/periodic/trim），不允许静默降级或假成功。

### 6.3 全量回归

- `npm run build`、`npm run typecheck`、`node scripts/check-file-encoding.mjs`；
- 至少跑 `src/sketch-open-wire.test.ts`、`src/codegen.test.ts`、`src/to-fcstd/to-fcstd.test.ts`；
- 如改动涉及共享 `prepareContoursForEmission` 或多轮廓发射，追加 `src/feature-translate.test.ts` / `src/sketch-contour.test.ts`；
- 不需要因为本方案更新 `scripts/roundtrip-pass.txt`（不新增 MATCH 样本桶）；若改变了既有归档产品的参数化覆盖率，按项目规则更新对应分析文档并随代码同一 commit 提交。

## 7. 风险与应对

| 风险 | 影响 | 应对 |
|---|---|---|
| FreeCAD `Sketch.Shape` 对多岛草图的 wire/compound 拓扑与 faijs `sketchOnPlane` 不完全一致 | v2 judge 拓扑/边计数不匹配 | 先用 `library/101` 单样本打通；若拓扑不一致，保持该样本 L3′，不得改判据或伪造几何；记录具体差异 |
| canonical bspline knots 分组或 endpoints 计算误差 | 端点对不上导致断链或 roundtrip 偏差 | 节点按位相等分组，端点用 `evalBSpline` 原值；禁止量化含 spline 的轮廓（复用 `snapContour` 已实现规则） |
| rational / periodic / trim spline 被误当普通 spline | 几何静默失真 | 严格前置校验，不支持则返回 undefined 保留 L3′ |
| `to-fcstd` 多轮廓只写第一条或丢轮廓 | roundtrip 失败/几何缺失 | 补多轮廓 to-fcstd 单测；失败即修复 to-fcstd 或回退，不绕过 |
| 多轮廓输出被下游闭合 profile 误用 | 运行期失败 | `openSketchNames` 保持登记；所有分量必须走 `as:'wire'` |
| 输入顺序/seed 造成轮廓顺序不稳定 | 输出不可复现 | 沿用 `chainDraftEdges` 的 seed 顺序，不额外排序或并行化；单测断言顺序 |
| 改动波及既有单链 G1-open 样本 | 回归 | 保留 `openWireContour` 行为兼容/同源测试；单链样本与新多链样本分别跑 roundtrip/v2 |

## 8. 回滚方案

- 任一真实样本导致整体回归时，优先在该样本路径上保持 `openWireContours` 返回 `undefined`（精确拒绝条件）而不是全局关闭；
- 如出现系统性问题，整提交 revert 本方案两个 commit 即可恢复到「单开口链 G1-open + 原 L3′ 回退」状态；不修改既有 ellipse/闭环簇提交。

## 9. 自查清单（开发完成后逐项确认）

- [ ] `openWireContours` 对 line/arc/bspline 的转换与拒绝条件均有单测；
- [ ] 多轮廓发射只调用一次 `cad.sketchOnPlane`，`contours` 顺序稳定且 `as:'wire'`；
- [ ] `sketch-open-chain-broken` 顶层 fallback reason 未改变；
- [ ] 26 个目标对象中可表达样本全部 roundtrip PASS + FreeCAD v2 MATCH；
- [ ] 所有样本 `import_brep` 计数不增加；
- [ ] `gateSummary.unproven === 0`，archive contract 通过；
- [ ] 不支持图元/参数（rational/periodic/degree1/trim/hyperbola/parabola）仍明确 L3′，无静默降级；
- [ ] 文档更新与代码在同一 commit，已推送 `gitcode` 与 `origin`（失败如实说明）。