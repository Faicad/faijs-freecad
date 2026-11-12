# E6b — Support 链根镜像终端 + dropSubsumed（E6 翻转集 parity 收口）

日期：2026-11-12 ｜ 前置：`2026-11-11-forced-parametric-fcstd-plan.md` P2-E6
状态：已落地（2026-11-13；验收结果见 §5）

## 1. 问题

E6 重排（feature-translate.ts SubShape 预占加 `!isWhitelisted`）把 50 个产品从 L3 翻转为
L1 参数化发射（`out/purity-e6.json`），但定向 parity（`out/parity-e6-flips/`）结果
**0/44 pass**（44 shipped-fail + 6 convert-gap）：

```
sampled=50 convert-gap=6 run-fail=0 run-ok=44
parity: pass=0 fail=44 failClasses={area:44, solids:44, volume:43, bbox:2, com:43}
```

分类器（`fcstd-port/tools/e6-flip-classify.py`）：**50/50 全部是 support-only 链**
——无容器（App::Part/Body/PartGroup）、无 BaseFeature、链经 `Sketch.Support`
（`<LinkSub value="…">`）编码。

## 2. 根因（探针实证）

样本：`Dir_F.fcstd`（3 特征）、`SAE380_80_2.fcstd`（9 特征），均为 Body-less
Sketch→Pad→Pocket→… 链，Sketch.Support 指向前一特征。

### 2.1 truth 侧（export-fcstd-truth.py 的既定契约）

- refs 提取只认 `<Link value="…">`；**`<LinkSub value="…">`（Support）不可见** →
  链上所有特征对象都是 root（`Sketch` 本身被 `Sketch=<Link value=…>` 引用，非 root）。
- `drop_cumulative_part_design`（无容器时）：只删「被更晚的 PartDesign root 以
  ≥体积 + 包围盒包含所吞并」的中间体。**减材料步骤永不吞并前一特征**
  （体积递减），故 truth 保留整段体积递减后缀：
  - Dir_F truth = 1 solid（终态 Pad001 融合体吞并了 Pad/Pocket）
  - SAE truth = 7 solids（Pad001 + 6 个 Pocket；Pad 被 Pad001 吞并删除）
- 判据格式 `solids(NvsM)` = **truth N vs ours M**。

### 2.2 我们的发射（两个独立缺陷）

1. **Pad 缺链**：Body-less Pad 的 sketch Support 指向前一特征时 FreeCAD 会把挤出
   融合上去（冻结形状实证：Dir_F `common(Pocket,Pad001)=40.3379=Pocket 全体积`；
   SAE Pad001 含 Pad）。我们的 Pad 分支不读 Support → Dir_F 发出独立小圆柱
   `Pad001 = extrude(Sketch002)`，SAE 的 Pad 留成孤立终端。Pocket 无此问题
   （P1.3 looseChainHead 恰好按文档序重定向命中）。
2. **终端集塌缩**：参数化链把中间体当依赖消耗掉，assembly compound 只剩尾端；
   truth 却保留全部未引用特征结果。结构级「未消耗=终端」规则与 truth 的
   「XML 未引用=root」规则在 support 链上分歧。

## 3. 设计（三仓，全部静态判定，无运行期尝试）

### 3.1 内核 faijs（@faicad/faijs）：`cad.compound` 增 `dropSubsumed` 参数

- 形态（落地修正：下标而非成员名——compound 的 `members` 在发射产物里是
  `ctx.<var>` 引用数组，稳定下标由 lower() 静态给出；成员名在 truth/文档侧
  与 faijs 变量名之间还需一层映射，无谓复杂）：
  `cad.compound({ members: […], dropSubsumed: [0, 1, 2, …] })` ——
  `dropSubsumed` 是**参与吞并删除判定的成员下标子集**（doc 序；不在清单内的
  成员既不被删也不参与吞并，精确镜像 truth 的 `is_pd` 门槛）。
- 算法：`drop_cumulative_part_design` 逐条移植（与
  `fcstd-port/tools/freecad-parity.py` / `export-fcstd-truth.py` 完全同规则）：
  - 成员 i 被删 ⟺ 存在更晚成员 j∈dropSubsumed，`vol(j) ≥ vol(i)·(1−1e−6)` 且
    `bbox(i) ⊆ bbox(j)`（容差 `1e−6·max(1, max|bbox(j)|)`）；`vol(i)≤0` 不参与。
  - 体积=逐 solid 求和，与 truth invariants 同口径。
- 内核不感知 FreeCAD 语义（不叫 PartDesign），是通用「吞并成员清理」。

### 3.2 翻译器 faijs-freecad：Support 融合 + truth-root 复活

1. **Pad Support 融合**（feature-translate.ts `case 'PartDesign::Pad'`）：
   Body-less（非容器成员）且 profile sketch 的 `Support`（LinkSub）解析到
   已翻译的几何载体时，发射
   `let <Pad>__ext = cad.extrude(sketch,…)` + `let <Pad> = cad.union(<SupportVar>, <Pad>__ext)`。
   Support 为空/指向 datum → 维持现状（独立挤出）。Pocket 分支不动。
2. **truth-root 复活**（codegen lower() 根集合；E6b-3 扩到全类型）：
   - 静态事实：shape-carrying 对象是否被任何 `<Link value="…">` 引用（truth refs
     同款提取）。
   - 无容器文档中，**任何类型**的已翻译 truth-root（不限于 PD 特征——`Part::Revolution`
     等 support 链与 PD 特征在 truth 的 compound 口径下完全同构）即使被链消耗，
     都加入 assembly compound 成员（doc 序），其下标写入 `dropSubsumed` 清单；
     `is_pd` 门槛按 truth 的 `drop_cumulative_part_design` 同款（仅 PartDesign
     类型成员参与吞并判定）以 per-entry `pd` 标志传给 lower()。
   - 有容器文档不启用（truth 有容器时也不做 drop；当前 300 全库中已知通过集
     零个多特征 support-only 链产品，回归面见 §5）。
3. **E6b-2：复活成员的特征自身 Placement**（SAE380_80_2 实证）：
   - truth 逐 root 读落盘 brep 后施加该特征**自己的** Document Placement
     （`freecad-parity.py` 的 `apply_placement(s, o["placement"])`）——全局形状
     = Placement × brep_local。我们的链内重建只镜像了 brep_local（SAE 实测：
     逐 solid 体积全等、整体差一个共享 Rx(90°)）。
   - 修复：复活边界（且仅在复活边界）对成员包一层 `cad.place` 拷贝（发射侧
     `__fp` 后缀变量）；恒等 Placement（Dir_F 及既有通过集）零发射——字节不变。
     链内数学不按特征自身坐标系重定向（PadTest V6 教训保留：有容器文档不复活，
     V6 校准域不受影响）。
   - 已被 M8.3 用特征 Placement 预放置的变量（非 sketch-profile 回退路径）从
     复活清单排除，避免双重施加（`placedByFeaturePlacement` 集合）。

### 3.3 fcstd-port

parity 基建增强（无转换行为改动）：`tools/p1-parity-sample.ts` 增
`--only <list.txt>`（定向复测清单，E6 翻转集等）、`--out`、`--baseline`；
新增 `tools/e6-flip-classify.py`（翻转失败分类器）与
`tools/e6-blast-radius.py`（全库回归面普查）。

### 3.4 内核 faijs：近退化锥 revolve 修复（ISO4762 30 失败的根因）

E6b-3 全类型复活后定向 parity 仍 14/50：30 个失败全为 ISO4762 螺丝
（签名 volume+area+com）。根因与 support 链无关——**现代 OCCT 的 revolve sweep
会把微小坡度斜线的旋转面规范化坍缩**（Fasteners 宏固有的 0.001 sliver：
`(4.999,0)→(5,-138)`，坡度 7.2e-6 rad；FreeCAD 1.1 原版 OCCT 同样坍缩，
truth .brp 里的精确锥面是 FreeCAD 0.15 旧 OCCT 产物；FreeCAD 1.1 重算该文档
自己都过不了对落盘 truth 的 1e-5 parity）。多探针钉死（faijs
`test/probe-revolve-*.ts`、fcstd-port `out/probe-cone-tol.ts` 等）：
Δr=0.4/138 → CONE 保留；Δr=0.01 → SurfaceOfRevolution；Δr=0.001 → CYL 坍缩。

修复（`faijs/packages/core/src/occt-kernel/revolve-degenerate.ts`，挂
`revolveVec`）：静态门控（全周 ±360、单平面 face、轴在轮廓平面内、
`|Δr|>1e-7`、slope<1e-3、`r_min>1e-3`）全过 → wire 手术把退化斜边替换为
「`r_min−1e-4` 垂直线 + 两端 jog」（margin 是关键：恰好 `r_min` 会造成
锥/柱/平面在 z=0 圆三面相切，fuse 失败）→ 修改轮廓 revolve（良定义）→
与逐边精确 frustum（`makeCone` 旋转平移到位）fuseAll。非退化轮廓走原
sweep 路径，零行为变化。`MIN_DR=1e-7` 同时覆盖 planegcs 求解噪声
（实测相切约束端点 ~3e-11 噪声——s034/s037 回归教训）与 occt-wasm
makeCone 的「two identic radii」拒绝线（实测拒绝 <1e-7、接受 ≥1e-7）。

## 4. 手工推演（两样本全过）

- Dir_F：链 Pad→Pocket(sub)→Pad001(union)。复活成员 [Pad, Pocket, Pad001] →
  drop：Pad(41.9) 被 Pad001(42.69, bbox 含) 删；Pocket(40.34) 被 Pad001 删 →
  [Pad001] 1 solid = truth ✓
- SAE：复活 [Pad, Pad001, Pocket…Pocket005] 9 个 → drop：Pad 被 Pad001 删 →
  7 solids = truth ✓（体积和 483,676 逐项对齐冻结值）
- 单特征 support-only（129 个 ok 产品）：无中间体、复活=原有终端，发射不变。
- Body-full：中间体经 BaseFeature `<Link value=…>` 引用 → 非 truth-root → 不复活，
  发射不变。

## 5. 回归面与验收

- 已知 parity 通过集中**零个**多特征 support-only 产品（`e6-blast-radius.py` 全库
  300 普查：ok∧support-only∧多特征仅 6 个，其中 3 个是本次翻转、3 个 DIN 从未
  测过 parity——全部纳入定向复测）。
- 验收（全部满足才算 E6 收口）：
  1. faijs 内核测试全绿；faijs-freecad tsc+eslint+vitest 全绿；
  2. 定向 parity：44 翻转 + DIN471_M28 + DIN93_M10/M33 全 pass；
  3. P0-4 32 样本复测 ≥23 pass（不低于基线）；
  4. 全库 300 census：L3 ≤56、import_brep ≤374 不回升。
- 已知残留：6 个 convert-gap 翻转（fillet/chamfer lineage 等）不在本方案范围。

### 5.1 验收结果（2026-11-13）

1. faijs core 全量 447 文件 / 4879 测试绿（含新增
   `test/api/revolve-degenerate.test.ts` 5 用例）；faijs-freecad 452 测试绿。
2. 定向 parity（`out/parity-e6b-flips4/`）：**44 pass / 0 fail / 6 not-shipped**，
   对 flips2 基线（14 pass / 30 fail）零回归、30 个 ISO4762 失败全翻转。
   过程回归一次并已修：s034/s037（M5x12/M5x80）因求解噪声圆柱线被误判退化
   sliver 触发 makeCone 拒绝 → `MIN_DR` 1e-12→1e-7（§3.4）。
3. P0-4 32 样本复测（`out/parity-p0-4-regen/`）：23 pass / 9 fail，failClasses
   逐项与基线相同（volume 4 / area 4 / bbox 4 / com 8）——持平基线、零回归。
4. census：内核 revolve 修复是运行期几何修复，不改变转换期 L3 分类
   （L3 ≤56 不受影响；本轮未动转换器结构面）。

## 6. 关键文件

- `faijs/packages/core/src/api/compound-geom.ts` + `test/api/compound-geom.test.ts`
  （dropSubsumed）
- `faijs/packages/core/src/occt-kernel/revolve-degenerate.ts` +
  `occt-primitives.ts`（revolveVec 挂接）+ `test/api/revolve-degenerate.test.ts`
  + `test/probe-revolve-{wasm,repair,s006}.ts` + `test/probe-makecone-threshold.ts`
- `faijs-freecad/src/feature-translate.ts`（Pad 分支 Support 融合 + bodyMemberNames）
- `faijs-freecad/src/codegen.ts`（lower() 根集合 + dropSubsumed 渲染 +
  truthRootRevival 全类型复活 + E6b-2 Placement wrap）
- `faijs-freecad/src/e6b-support-chain.test.ts`（18 用例）
- `fcstd-port/tools/p1-parity-sample.ts`（--only/--out/--baseline）+
  `tools/e6-{flip-classify,blast-radius}.py`
- `fcstd-port/out/{e6-flip-list.txt, parity-e6b-flips4/parity.json,
  parity-p0-4-regen/parity.json}`（探针/验收产物）
