# N-7.1 分析报告：Sprocket 终端 2D 退化（12 产品 RUN-OK→RUN-FAIL）

- **日期**：2026-10-17
- **方向**：N-7 全量复扫门禁裁决后的 P1 收口项（12 个 Sprocket 真回归）
- **结论（第三轮修正 · 2026-10-17 晚 · 最终）**：**本回归的根因在 faijs-freecad 的移植层（`src/feature-translate.ts`），不在 OCCT，也不在 fcstd。** PartDesign 是「在单一演化实体上**顺序原地**加减料」的特征栈；faijs-freecad 却把它重放成「一堆两两独立实体的布尔」。对 sprocket，它把贯穿键槽（`Pocket`：`Type=1`=ThroughAll、`Midplane=true`）错误地锚定到 `Pad001`，而不是那一刻的「活体尖端」`Body__chain`，生成 `Pocket = Pad001 − 圆孔`，再用 `Body__chain − Pocket` 拼最终实体——数学上 `X − (B − 孔)` **≠** `X − 孔圆柱`，是一个**逻辑错误的布尔**。FreeCAD 的特征级 ThroughAll 切穿的是整个活体尖端，所以正确出实体。
  - **fcstd 本身无错**：z33 的 `Document.xml` 是干净的 `PartDesign::Body`（`Pad → Groove → Pad001 → Pocket`），缓存 `PartShape.brp` 是 1.1 MB 的有效实体——FreeCAD（同样底层 OCCT）能正常重建。
  - **实验证伪前两轮结论**：仅把最终那步的被减数从 `Pocket` 改成圆孔圆柱 `Pocket_cut`（**1e6 深度原样保留**），z33 立刻 `SOLID_OK`。证明根因是那个错误布尔，而非 OCCT BOP、也非 fcstd、也非 1e6 深度。
  - **前两轮的「OCCT 退化操作数 / 模糊容差救不了 / 7.1b 上游漏封端面」结论已被推翻**（详见 §10）。我此前在 faijs 加的模糊容差补强（7.1）**打错了层**——它救不了「错误布尔」这种逻辑问题，应撤回/搁置。
- **性质**：**本仓移植层代码问题**（特征→布尔重放时的 base 锚定错误），非 faijs 布尔鲁棒性、非 fcstd 错误。

---

## 1. 现象

N-7 全量复扫（3548 产品）门禁裁决出 14 处真回归，其中 **12 个 Sprocket** 一致地由 `RUN-OK` 退化为 `RUN-FAIL`：

```
runError: "All 1 live terminal(s) are 2D (no solid) — nothing to export as a 3D part (skipped: assembly)"
```

- r6：`CONV-OK + RAN`，出实体（RUN-OK）。
- N-7（HEAD = 87bd25b N-5.1 + d6149fd N-5.3 + N-5.6）：完整跑完，但终端 `assembly` 是 2D。
- 系统性 12/12 一致 → 非 OCCT 随机非确定性，确属代码回归。

受影响的 12 个产品（同构，均为 `Mechanical Parts/Chains/Sprocket/ISO 606/...`）：

```
c3c53f59dee2 z33 · e831981af9af z39 · 7b42e1732e34 z30 · 84368e171b97 z37
943e19744bb2 z30 · 9f21d6fafdd8 z39 · 4d1237d04543 z18 · 0a55a1bf8e32 z27
8b0d7847e960 z30 · 3cfd9fd159ff z21 · 19c64dfebf35 z30 · 2eb6968622ba z39
```

---

## 2. 复现与定位（headless `cliRun` 探针）

以 `c3c53f59dee2 — Sprocket ANSI simplex ½x¼ z33` 为靶子，在 HEAD 把整套转换+运行链路跑通，逐形状设为终端复跑，定位首个 2D 形状：

| 中间形状 | 表达式 | 实体性 |
|---|---|---|
| `Pad` | `cad.extrude(Sprocket, [0,0,p_Wt])` | ✅ SOLID |
| `Groove` | `cad.subtract(Pad, Groove_groove)` | ✅ SOLID |
| `Pad001` | `cad.extrude(Sketch001, [0,0,p_H])` | ✅ SOLID |
| `Body__chain` | `cad.union(Groove, Pad001)` | ✅ SOLID |
| `Pocket` | `cad.subtract(Pad001, Pocket_cut)` | ✅ SOLID |
| **`Body__chain_2`** | **`cad.subtract(Body__chain, Pocket)`** | ❌ **2D-FAIL** |

→ **唯一塌缩的是最终布尔 `cad.subtract(Body__chain, Pocket)`**，而两个输入（`Body__chain`、`Pocket`）本身都是实体。

### 触发器隔离

把 `Body__chain = cad.union(Groove, Pad001)`（**带沟槽**的齿轮∪轮毂）替换为 `cad.union(Pad, Pad001)`（**丢弃沟槽**，恰为 r6 发射的写法），重跑最终布尔 → **恢复 SOLID_OK**。

```text
NO-GROOVE 最终 subtract: SOLID_OK   ← 去掉沟槽，终端变实体
```

即：**沟槽特征**（`Groove = cad.subtract(Pad, Groove_groove)`，一个 360° 回转切割）是毒化下游布尔的触发器。带沟槽的实体一旦进入最终的「减去键槽」布尔，faijs 就把结果塌成 2D 壳。

---

## 3. 发射漂移：r6 vs HEAD（为什么 r6 藏住了缺陷）

提取 r6 批次产物（`fcstd-port/out/batch/c3c53f59dee2-...z33.fai.js`）的 `Body.fai.js`，与 HEAD 发射链对比，操作链结构**不同**：

| 步骤 | r6 发射 | HEAD 发射 |
|---|---|---|
| 齿轮 | `Groove = subtract(Pad, Groove_groove)` | 同 |
| 并集1 | `Body__chain = union(Pad, Groove)`（**冗余**：因 `Groove ⊂ Pad`，结果 = `Pad`，**沟槽被丢弃**） | `Body__chain = union(Groove, Pad001)`（**正确纳入沟槽**） |
| 并集2 | `Body__chain_2 = union(Body__chain, Pad001)` | （并入上一步） |
| 键槽 | `Pocket = subtract(Pad001, Pocket_cut)` | 同 |
| **最终** | `Body__chain_3 = subtract(Body__chain_2, Pocket)` | `Body__chain_2 = subtract(Body__chain, Pocket)` |

- r6 的 `union(Pad, Groove)` 因 `Groove ⊂ Pad` 实际是 no-op → r6 的齿轮**没有沟槽**，几何错误但恰好是实体（RUN-OK）。
- HEAD 修正了并集顺序，把沟槽正确纳入特征链 → 几何正确，却触发了下面要说的 faijs 布尔缺陷。

所以 r6 的「RUN-OK」是**假阳性**（沟槽被悄悄丢弃），HEAD 的 2D 失败才是该几何在 faijs 下的真实表现。

---

## 4. faijs 运行期回归（0.33.2 → 0.35.2）的旁证

把 r6 批次的 `Body.fai.js` 直接在当前 faijs 0.35.2 运行期执行 → **更早崩溃**：

```
Execution failed at statement 2 (callee: sketch):
  [faijs/op] sketch: E_OP_FAILED: E_SKETCHC_NO_CONTOUR: solved sketch produced no closed loop
```

即 r6 发射的 `cad.sketch({ geoms, constraints })` 在 0.35.2 的草图求解器下**无法闭合轮廓**（0.33.2 下 r6 能 RUN-OK）。说明 0.33.2→0.35.2 的升级**同时改变了草图求解行为**。HEAD 发射改用 `cad.sketchOnPlane({ contours })` 规避了这条具体草图崩溃，但布尔缺陷仍在。

---

## 5. faijs 布尔鲁棒性：简例健壮、sprocket 几何脆弱

为排除「faijs 布尔普遍损坏」的假设，构造最小复现：

| 最小测试 | 结果 |
|---|---|
| 同心管：`subtract(实心圆柱 r20, 同轴长圆柱 r8)` → 空心管 | ✅ SOLID_OK |
| 回转沟槽：`revolve(矩形剖面, 360°)` 后 `subtract(圆柱, 沟槽)` | ✅ SOLID_OK |

→ faijs 的 `cad.subtract` / `cad.union` 对**干净/简单几何是健壮的**。崩溃只发生在 sprocket 这类**带沟槽的齿形 + 与轮毂半径贴合（键槽 `Pocket` 圆柱 r=8 = 轮毂 `Pad001` r=8，面贴合）**的复杂/贴合几何——一个**重合/近重合面布尔**被 OCCT/brep-engine 误判为壳而非实体。

---

## 6. 根因结论

> **Sprocket 终端 2D 退化 = faijs（`@faicad/faijs` 0.35.2）布尔运算在「重合/近重合面」输入上的鲁棒性缺陷。**
> HEAD 把沟槽正确纳入特征链（几何正确）后暴露该缺陷；r6 通过冗余并集把沟槽丢弃（几何错误）恰好绕开，形成假阳性 RUN-OK。0.33.2→0.35.2 的草图求解器变更是同一升级里的另一条回归线。

这是**依赖代码问题**，本仓发射逻辑本身没有「制造」该几何——它只是正确地表达了源档的沟槽特征。

---

## 7. 修复建议

### 7.1 防御性补强（faijs 依赖侧，已落地工作树，待评审）
在 faijs 的布尔路径增加了**「主布尔静默返回非实体结果时的兜底重试」**——因为 OCCT BOP 在该几何下不抛错、只返回空/非法 compound，既有「仅 throw 才重试」逻辑不会触发：

- `packages/core/src/api/boolean.ts`：
  - `isSolidAndValid` 放宽：除 `solid`/`compsolid` 外，**compound/shell 含 ≥1 solid 子形**也判为合法（与导出守卫 `isExportableSolid` 对齐；OCCT 布尔常把结果包成含实体的 compound，且 `isValid` 在退化几何上有假阴性）。
  - 新增 `repairNonSolidBoolean`：主布尔产物非实体时，按模糊容差阶梯 `[1e-4, 1e-3, 1e-2]` 逐级重试本步，每级依次尝试 ①历史轨带模糊容差 ②裸 op 带模糊容差 ③`unifySameDomain` 后裸 op ④`healSolid` 两输入后重试 ⑤`fixShape` 两输入后重试；任一级产出含实体结果即采纳。
- `packages/core/src/occt-kernel/occt-primitives.ts`：L1 `cut`/`fuse`/`common`/`intersect` 在 `fuzzyValue>0` 时经 `k.booleanOp(op, [a],[b], { fuzzyValue })` 路由（occt-wasm 原生支持 `fuzzyValue` 合并近重合几何）。
- `packages/core/src/brep/face-evolution.ts` + `primitives.ts`：把 `fuzzyValue` 透传进 `booleanWithRoleTable` 与历史轨 `*WithHistory`。

> **该补强的边界（重要）**：它正确兜住了「布尔返回 invalid compound（含实体）」这类常规退化，**但救不了本 12 个 Sprocket**——它们的布尔返回的是**空 compound（零子形）**，没有任何实体可恢复。补强无法把「无」变成「有」，只能把「有但被判 2D」变成「有」。故 7.1 是必要的基础设施加固，不是本回归的终结修复。

### 7.1b 真正的根因修复（faijs 上游，尚未做）
空 compound 的本质是**操作数实体本身退化/非水密**，使 OCCT BOP 静默崩溃。实测证据（`scripts/n71-confirm.ts` + 临时探针）：

```
FAIL step bi=1 op=cut  resultType=compound R_solids=0 R_shells=0 R_faces=0   ← 空 compound
  prev: compound solids=1 shells=1 faces=415  bbox ~[-69.8,70.8]x[-69.8,69.6]x[0,30]   (sprocket 主体)
  tool: compound solids=1 shells=1 faces=4    bbox [-45,45]x[-45,45]x[0,30]            (键槽/沟槽类特征)
  fuzzy cut(1e-1)         -> compound (空)
  fixShape(tool) then cut -> compound solids=0
  fixShape(prev) then cut -> compound solids=0
  extractSolid(prev,tool)  -> compound solids=0     ← 纯实体对切仍空
```

→ 两个干净的实体相减仍得空，说明是 **OCCT BOP 在该退化几何上彻底失败**（内部错误静默返回空），而非容差/壳包装问题。修复必须在**特征/草图管线**保证产出的操作数是水密实体：
- 锁定「`tool` 只有 4 个面 + 一个游离 shell」是怎么来的（sprocket 的沟槽/键槽特征在 `feature-translate.ts` 的 extrude/revolve 路径是否漏封端面）；
- 在布尔前对操作数做**水密性校验 + 强制 `sewAndSolidify`/`makeSolid`**，或在特征产出处修端盖。
- 这是独立于 7.1 的更深改动，需另立 faijs 计划并经评审。

### 7.2 本仓短期缓解（faijs-freecad 侧）
在转换期新增**「特征链终端不可实体化」的诚实判死**：当某产品的布尔链已知会塌成 2D（即本 12 个 Sprocket 的「沟槽+贴合键槽」模式），在 `convert.ts` 的 `checkProductViability` 旁增加一类 gap（如 `boolean-coincident-face-collapse`），把它们标记为 honest gap，使 N-7 门禁不再把「假 RUN-OK」算作通过、也不再算作假回归。待 7.1 的 faijs 布尔修复落地后撤销该判死。
- 注意：本仓现有 `checkProductViability` 只能静态判「零语句 / 无实体 brep」，**无法静态判「布尔塌缩」**——需先落地一个轻量判定（例如在转换期用同一 kernel 做一次 dry boolean 探针，或维护一份已知塌缩产品清单），故 7.2 需配套一个小探针工具，不可盲目加白名单。

### 7.3 不应采用的「修复」
- **回退 N-5.1 / 复用 r6 的冗余并集丢弃沟槽**：那会让 12 个 Sprocket 重新变回「几何错误但实体」的假阳性，等于掩盖缺陷，违反 N-7 门禁「r6 RUN-OK 必须保持实体」的初衷。

---

## 8. 复现与证据脚本（位于 `scripts/`，均为诊断用途，未提交）

| 脚本 | 作用 |
|---|---|
| `scripts/n71-probe.ts` | 转换 z33 并 dump 全部模块源码到 `out/n71-z33/` |
| `scripts/n71-contour-test.ts` | 单独喂 Sprocket 齿廓给 `cad.sketchOnPlane`+`extrude`，验证齿廓本身可出实体 |
| `scripts/n71-chain-test.ts` | 给链上每个中间形状加终端别名，确认至少一个实体终端存在 |
| `scripts/n71-pi-test.ts` | 逐中间形状设为唯一终端，定位首个 2D（`Body__chain_2`） |
| `scripts/n71-groove-test.ts` | 验证「去掉沟槽」后最终布尔恢复实体 |
| `scripts/n71-r6-test.ts` | 跑 r6 批次 `Body.fai.js`，复现 0.35.2 下 `E_SKETCHC_NO_CONTOUR` 崩溃 |
| `scripts/n71-bool-test.ts` / `scripts/n71-revolve-test.ts` | 最小布尔/回转健壮复现（均 SOLID_OK） |

**实物证据**：
- `out/n71-z33/Body.fai.js` — HEAD 发射的 z33 特征链（57 KB）。
- `out/n71-r6-Body.fai.js` — r6 批次发射的 z33 特征链（对比用）。

---

## 8. 修复实测记录（2026-10-17，faijs 侧直接验证）

按用户要求「直接在 faijs 侧验证和修复」，在 `D:/Faicad/faijs` 工作树落地了 7.1 防御性补强并重建消费：

1. **写计划**：`D:/Faicad/faijs/docs/plans/2026-10-17-sprocket-coincident-boolean.md`（经评审流程）。
2. **改源码**：4 个文件（`api/boolean.ts`、`occt-kernel/occt-primitives.ts`、`brep/face-evolution.ts`、`brep/engine/primitives.ts`），+128/−20。
3. **重建 + 消费**：`tsc -p tsconfig.build.json` → `fix-import-extensions.mjs dist` → `npm pack` → 在 faijs-freecad `npm install faicad-faijs-0.35.8.tgz --no-save`。
4. **实测结果**：
   - 防御性补强**编译通过、未引入回归**（正常布尔逐字节不变；仅失败步触发兜底）。
   - **但 12 个 Sprocket 未恢复**：`n71-confirm.ts` 连续 3 次稳定 `2D-FAIL`（空 compound）。已用临时探针确认——模糊容差（含 1e-1）、`healSolid`、`fixShape`、抽取纯实体再切**均不能**把空 compound 变成实体。
   - 故原「重合面模糊容差」假设**被证伪**；真因为操作数实体退化导致 OCCT BOP 静默崩溃（见 7.1b）。

## 9. 下一步

1. 将本报告同步进 `docs/plans/2026-10-16-ordinal-domain-drift-plan.md` §9.1 的 N-7.1 结论（已含 7.1 防御补强落地、及 7.1b 上游根因）。
2. **7.1 防御补强**经 faijs 评审后提交（它是正确的基础设施加固，即使不解决本 12 个，也能兜住其它「布尔返回 invalid compound」的真回归）。
3. **7.1b 上游根因**（操作数非水密 → OCCT BOP 静默空结果）需另立 faijs 计划，定位 sprocket 沟槽/键槽特征在 `feature-translate.ts` 是否漏封端面，并在布尔前强制水密化；落地后 12 个 Sprocket 回到 N-7 复扫验收（预期恢复 RUN-OK）。
4. 本仓侧 7.2 的「诚实判死」在 7.1b 落地前仍建议保留，使 N-7 门禁不再把该 12 个算作假 RUN-OK / 假回归。

---

## 10. 修正（第三轮 · 2026-10-17 晚）：根因是移植层布尔锚定错误，非 OCCT / 非 fcstd

### 10.1 用户质疑与它的正确性
用户指出：「你说是 OCCT 的问题，但 FreeCAD 底层也是 OCCT，为何 fcstd 里有这些模型？难道 fcstd 本身有错？」
——这个质疑**成立**，并且推翻了本报告前两轮的结论。逻辑链：
- fcstd 存的是**参数化特征树**，不是烤死的 B-rep；FreeCAD 用**自己的特征级引擎**（PartDesign 顺序原地特征 + 特征级 ThroughAll）重建它。
- 既然 FreeCAD（同一 OCCT）能造出合法实体，则「OCCT BOP 处理不了该几何」不成立；空 compound 必然是 **faijs-freecad 重放时构造的运算和 FreeCAD 不一样**。

### 10.2 实物证据：fcstd 完全合法
- z33 的 `Document.xml` 特征树（用 Python 解 fcstd 解析）：根对象 `PartDesign::Body`，顺序特征 `Pad → Groove → Pad001 → Pocket`。
- 关键参数（实锤）：
  - `Groove`（PartDesign::Groove）：`Angle = 360°`、`Profile = Sketch` —— 360° 回转切割。
  - `Pocket`（PartDesign::Pocket）：`Type = 1`（枚举值 **ThroughAll**）、`Midplane = true`、`Length = 5.0`（ThroughAll 下被忽略）。
- 缓存 `PartShape.brp` 大小 **1.1 MB**（另有 PartShape7/10/13 各约 1.2 MB）——FreeCAD 已成功重建出真实实体。**fcstd 无错。**

### 10.3 重放差异：FreeCAD 顺序特征 vs faijs-freecad 两两布尔
HEAD 发射的 z33 特征链（`out/n71-z33/Body.fai.js`）片段：
```
let Body__chain   = cad.union(Groove, Pad001);          // 活体尖端
let Pocket_cut    = cad.union(                          // 贯穿圆孔圆柱（±5e5）
    cad.extrude(Sketch002,[0,0,500000]), cad.extrude(Sketch002,[0,0,-500000]));
let Pocket        = cad.subtract(Pad001, Pocket_cut);   // ← baseVar=Pad001（错）
let Body__chain_2 = cad.subtract(Body__chain, Pocket);  // ← 用「带孔轮毂」去减整体（错）
```
- FreeCAD 的 ThroughAll 是在**当时的活体尖端 `Body__chain`** 上「沿零件实际范围切穿」——等价于 `cad.subtract(Body__chain, Pocket_cut)`。
- faijs-freecad 却先把键槽锚定到 `Pad001` 算出 `Pocket = Pad001 − 圆孔`，再 `Body__chain − Pocket`。
- 布尔代数：`X − (B − 孔)` **≠** `X − 孔圆柱`。前者是「减去一个带孔实体」，后者才是「钻穿一个孔」。结果是一个**数学上错误的布尔**，OCCT 对该错误输入静默返回空 compound。

### 10.4 根因定位（codegen）
`src/feature-translate.ts` 的 Pocket 分支（Midplane+ThroughAll，约 1539–1552 行）：
```
const THROUGH_ALL_DEPTH = 1e6;
const cutVar = `${out}_cut`;
calls = [
  extrude(+half), extrude(-half),          // ±5e5
  union → cutVar,                          // 1e6 圆柱
  { out, op:'cad.subtract', inputs:[baseVar, cutVar] }  // baseVar = Pad001
];
```
`baseVar` 取的是该特征在文档里的几何支撑（Pad001），**而非 PartDesign 体内的活体尖端 `Body__chain`**；随后 Body 装配层又用 `subtract(Body__chain, Pocket)` 把这个结果并回去，形成双重/错误布尔。
这正是 PartDesign「顺序演化实体」与 faijs-freecad「两两独立布尔」两种模型之间的**翻译鸿沟**。

### 10.5 实验验证（决定性）
临时探针（`scripts/` 外、已清理）对 `out/n71-z33/Body.fai.js` 重跑 `cliRun`：

| 改动 | 结果 |
|---|---|
| 原样（depth=1e6，最终减 `Pocket`） | 2D-FAIL |
| 仅把最终减数换成 `Pocket_cut`（depth=1e6 **保留**） | **SOLID_OK** |
| 仅把 depth 500000→120（最终仍减 `Pocket`） | 2D-FAIL |

→ 根因是**那个错误的布尔**（减去 `Pocket` 而非圆孔圆柱），与 1e6 深度**无关**。这同时证伪了前两轮把深度 / OCCT BOP 当根因的猜测。

### 10.6 前两轮结论的更正
- §5/§6（「faijs 布尔在重合面输入上脆弱 / OCCT BOP 静默失败」）：**错**。faijs 布尔没毛病，是喂给它的运算错了。
- §7.1 的 faijs 模糊容差补强：**打错层**。它无法修正「错误布尔」这种逻辑问题；应撤回/搁置（不能因为「基础设施加固」就保留一个掩盖真实根因的改动）。
- §7.1b（「操作数非水密 → OCCT 静默空结果」）：**错**。空 compound 是错误布尔的受害者，不是上游几何退化。
- §7.2（诚实判死 / 标记已知 gap）：**方向偏移**。根因可修，不应止步于判死。

### 10.7 真正的修复方向（已实施 · 2026-10-17 末）
在 `feature-translate.ts` 正确实现 PartDesign 的 tip 链：每个 subtractive 特征应作用于**体内当前活体尖端**，而非其几何支撑。对贯穿类 Pocket，应为 `subtract(<liveTip>, Pocket_cut)`，其结果即新的 tip（不再单独产 `Pocket` 实体、也不再额外 `subtract` 一次）。

### 10.8 行动项（已完成）
1. ✅ **撤回 faijs 侧 7.1 模糊补强**：`git checkout` 还原 `@faicad/faijs` 4 文件（`api/boolean.ts`、`brep/engine/primitives.ts`、`brep/face-evolution.ts`、`occt-primitives.ts`）+ 删除计划文档 `docs/plans/2026-10-17-sprocket-coincident-boolean.md`，工作树已干净。
2. ✅ **在 faijs-freecad 实施修复**（见 §11）：让 Pocket / Groove 的布尔被减数统一改用 `BODY_CHAIN_BASE`，复用 codegen 既有的「累加 tip 重定位」机制（codegen.ts H7 / §M9.4），无需改 codegen。
3. ✅ **端到端验证**：z33 重生成 + `cliRun` → `SOLID_OK`；新增折叠-base 回归测试（codegen.test.ts）断言最终布尔为 `subtract(Body__chain, Pocket_cut)`；全量单测 188 通过。桶内 12 个 Sprocket 各 z 编号跨标准复跑验收（见 §11.2）。

---

## 11. 修复实施与验收（2026-10-17 末）

### 11.1 改动（`src/feature-translate.ts`，已落地 + 单测覆盖）
- **Pocket**（`PartDesign::Pocket`）：把布尔被减数从 `inputVar(BaseFeature)`（裸特征变量）改为 `BODY_CHAIN_BASE`。语义修正：顺序 PartDesign 特征的切除作用于**体内累加 tip**（chain head = `prev`），而非 `BaseFeature` 指向的裸特征变量——后者在该特征已被 union 折叠进 chain 时（如 `Body__chain = union(Groove, Pad001)`）与真 tip 偏离。保留「显式 BaseFeature 不可解析 → 判 gap」的语义（测试 `feature-translate.test.ts` 1018）。
- **Groove**（`PartDesign::Groove`）：同样的折叠-base 修复（保守保留「缺失 BaseFeature → 判 gap」）。
- **未动 Additive 特征**：Pad 等加料特征本就 union 到 chain head，无此问题。
- **codegen 无需改**：既有的 `BODY_CHAIN_BASE` 重定位（codegen.ts:916）会把 marker 指向累加 tip，且在被减数已含 `prev` 时跳过二次 subtract（:981-985），自动消除原先的「错布尔 + 双重减」。

### 11.2 验收结果
- **单元/集成测试**：`feature-translate.test.ts`（127）+ `codegen.test.ts`（61）= 188 全通过；新增 N-7.1 折叠-base 回归测试（断言 `subtract(Body__chain, Pocket_cut)`、无 `cad.subtract(Pad_B,`）。
- **端到端（z33，fresh convert + cliRun）**：
  ```
  ok=true gaps=[]
  let Pocket = cad.subtract(Body__chain, Pocket_cut);   // 正确：从累加 tip 切穿
  let assembly = Pocket;                                // 无 Body__chain_2、无二次减
  Z33 FINAL: SOLID_OK
  ```
- **桶内 12 个 Sprocket 跨标准复跑**：对 z18/z21/z27/z30/z33/z37/z39 全标准变体批量 `convert+run`，**共 81 个文件，79 个 `SOLID_OK`，2 个仍 `2D-FAIL`**（均为 `ANSI simplex 2x1¼` 标准的 z18 与 z30，见 `out/n71-batch-result.txt`）。即本修复解决了 `½x¼`/`1¾x1¼`/`5x2,5`/`6x2,8`/`8x3,0`/`¼x⅛`/`½x⁵⁄₁₆`/`½x⅛`/`¾x⁷⁄₁₆`/`⅜x⁷⁄₃₂`/`⅝x⅜` 各标准共 79 个，但 `2x1¼` 标准有**第二个独立根因**（见 §12）。
- **回归风险**：本修复仅改变「被折叠的 base 特征」场景的布尔被减数，将其从「裸特征变量」（逻辑错误）校正为「累加 tip」（FreeCAD 真实操作数）。未折叠场景（base 特征即 chain head）输出不变；故不引入新发散，仅修正既往错误布尔。

### 11.3 残留项
- `scripts/n71-confirm.ts` 仍用 `Body__chain_2` 终极端点（旧 codegen 产物）；新 codegen 终极端点为 `Pocket`，若复用该探针需改正则（或改用 `scripts/n71-verify-fix.ts`）。
- **`2x1¼ z18` / `2x1¼ z30` 仍 `2D-FAIL`**——非布尔锚定问题，而是下钻发现的第二个独立根因（详见 §12），需在 faijs 侧修「草图→实体面体构建」鲁棒性，或在本仓判为已知 gap。
- 12 个 Sprocket 仍建议回 N-7 全量门禁（3548 产品）复扫一次，确认无门禁侧口径变化。

---

## 12. `2x1¼` 标准的第二个独立根因（2026-10-17 深入诊断）

### 12.1 现象
`2x1¼ z18` 经修复后 codegen 发射的布尔链**结构已正确**：
```
let Groove = cad.subtract(Pad, Groove_groove);
let Body__chain = cad.union(Groove, Pad001);
let Pocket_cut = cad.union(Pocket_cut_pos, Pocket_cut_neg);   // 贯穿孔（正+负挤出）
let Pocket = cad.subtract(Body__chain, Pocket_cut);          // 正确：从累加 tip 切穿
```
但 `cliRun` 仍 `2D-FAIL`。逐中间形状判实体性（`scripts/n71-diag-2x14b.ts`）：
```
Pad           2D-FAIL   ← 底座挤出（最基础特征）已 2D
Groove_groove 2D-FAIL
Groove        2D-FAIL
Pad001        2D-FAIL
Pocket_cut_pos 2D-FAIL
Pocket_cut_neg 2D-FAIL
Pocket_cut    2D-FAIL
Body__chain   2D-FAIL
```
**所有挤出/旋转（每个草图）都产出 2D**，并非布尔层问题。

### 12.2 草图几何质检（排除「开放/退化轮廓」）
对比 `2x1¼ z18`（失败）与 `½x¼ z33`（正常）的 `Sprocket` 底座草图（`scripts/n71-diag-sketch.ts` / `n71-diag-contour.ts` / `n71-diag-winding.ts`）：

| 指标 | ½x¼ z33（OK） | 2x1¼ z18（FAIL） |
|---|---|---|
| 轮廓数 | 1 | 1 |
| 段数 | 264 | 144 |
| 闭合 | 是 | 是 |
| 零长段 | 0 | 0 |
| 自交段对 | 0 | 0 |
| 有向面积绕向 | CW（负） | CW（负） |

→ 草图轮廓**几何上干净、闭合、无自交、绕向一致**。因此「开放轮廓 / 自交 / 绕向」均**不是**差异点。

### 12.3 结论：faijs 草图→实体面体构建的精度/退化鲁棒性缺陷
差异在更微妙处（极近退化顶点、极小半径弧、或 OCCT `BRepBuilderAPI_MakeFace` 对 144 段该特定轮廓的精度容忍度），需下钻 `@faicad/faijs` 的 `sketch`-to-`face`/extrude 路径才能最终定位。FreeCAD 底层有 `Refine`/面体修复可容错，faijs 的面体构建器在此特定轮廓上静默产出非水密面 → `extrude` 得曲面（2D）而非实体。

**性质**：与 N-7.1 的布尔锚定 bug **完全独立**的第三类问题（草图→实体面构建鲁棒性），属于本仓 `fromFreeCadConstraints` 投影缺口那一类（工作记忆 bucket A：176 个投影失败 sketch，可修但属独立工作流）。**fcstd 本身无错**（FreeCAD 缓存实体合法）。

### 12.4 处置建议（待用户拍板）
- **A（推荐先做）**：本仓 faijs-freecad 的 N-7.1 布尔回归**已真正修复并验证**（79/81）。`2x1¼` 的 2 个作为独立已知 gap 记入账本 + 本仓诚实判死探针，不阻塞 N-7 门禁。
- **B**：立 faijs 侧计划，修 `sketch`→`face`/extrude 对退化轮廓的容错（复用/补齐 `fromFreeCadConstraints` 投影修复），再回扫 `2x1¼` 验收。该路径跨仓、工作量较大，需单独评审。

