# faijs 0.29.x → 0.33.2 不兼容变更审计（2026-10-13）

> 范围：本仓 `@faicad/faijs-freecad` 的依赖面（`@faicad/faijs` facade + `@faicad/faijs-sketch`），
> 从 0.29.x 线到 registry latest。**registry latest = 0.33.2**（2026-10-12 13:43 CST 发布，
> `npm view @faicad/faijs dist-tags` 实测）；monorepo main 已走到 0.33.4+（sketch 合并进 core），
> **未发布 npm**（用户 2026-10-13 确认），故本审计以 0.33.2 为「最新」，未发布线单列一节。

## 1. 版本线与发布事实

| 版本 | 发布时间（CST） | 备注 |
|---|---|---|
| 0.29.3 / 0.29.5 | 10-04 / 10-05 | 原依赖线（本仓 0.29.5 tgz 时代） |
| 0.30.9 | 10-07 | 本仓 `befc0b1` 升级目标 |
| 0.31.1 | 10-08 | module-registry export 清理 |
| 0.32.2 / 0.32.3 | 10-11 | **0.32.3 registry dist 缺 `solve-tree.js`**（见 §2.9） |
| **0.33.1 / 0.33.2** | **10-12** | **latest；含 D8 与 dim-check error 模式** |

版本跳号说明：0.32.4 只在 monorepo 发版（`be78f753`，10-12 11:11 CST），**registry 无 0.32.4**；
其内容（D8 + dim-check error 化）随 0.33.1/0.33.2 上线（0.33.2 发布于 `be78f753` 之后 2.5 小时）。

## 2. 已发布线（0.29.x → 0.33.2）不兼容/行为变更清单

### 2.1 单位系统落地与脚本面单位字面量（0.29.x 线内，`ad026bd5`/`53425ee9`/`d6d2cf4c`/`c6c616a7`，2026-09-28）

- 脚本面引入单位常量与量纲字面量：`10 * MM`、`45 * DEGREE`、`n * RADIAN`；
  **`8bc8fcc7 refactor(units)!` 把脚本侧单位常量改为大写**（小写拼写不再识别）。
- 量纲检查进入 codegen/IO/导出链。
- **对本仓影响**：发射的 `.fai.js` 必须使用大写单位常量。`87823a8` 已在
  `cad.sketch` 角度场发射 `* RADIAN`；其余数值参数发裸数即可——
  **实测**：恢复态全量 435/435 测试绿（裸数字面量在 0.33.2 运行期被当作基本单位接受，
  并非硬性要求带单位）。`d4a-no-free-ident-e2e.test.ts` 已将 `SCRIPT_UNIT_CONSTANTS`
  （RADIAN 等）列入白名单（`RADIAN` 是真实运行期全局，不是自由标识符）。

### 2.2 D8：`cad.sketch` 脚本面角度按「度」读入，op 入口一次性 deg→rad（破坏性，已实测命中）

- faijs `packages/sketch/src/op.ts`（monorepo 合并后为 `core/src/sketch/op.ts`）第 24-72 行：
  脚本面每个 `dim:'angle'` 字段的基本单位是 DEGREE，运行期交进来的是度；
  `anglesToRadians()` 在 op 入口用 `fromBase(angle,'radian','angle')` 换算回弧度
  （`degToRad`，第 31-33 行），内部（expandShapes/planegcs/Math.cos）只看弧度。
- **本仓 canonical geoms/constraints 的角度是弧度**（`canonical.d.ts` 约定）。
  裸发弧度值 ⇒ 被当作度读入 ⇒ 数值放大约 57× ⇒ 轮廓坍缩 ⇒ `E_SKETCHC_NO_CONTOUR`。
- **修复**（`87823a8`，2026-10-13）：`src/codegen.ts` `declareRadianDimensions()`
  对 `arc.a0/a1`、`ellipse.angle/a0/a1`、`angle/arcAngle` 约束 `value` 发射
  `` `${v} * RADIAN` ``——`n * RADIAN` 求值为 `n·180/π`（度，基本单位），
  op 入口再转回 `n` 弧度，数值精确保持。该修复前确有 `E_SKETCHC_NO_CONTOUR` 回归
  （0.30.9 → 0.33.2 升级引入），修复后全量测试绿。

### 2.3 `cad.sketch` 静态 dim-check（warn → error 模式）

- `4f182821`（warn，D8+）→ `47495394`（error 模式 + faijs 自有测试改用单位字面量），
  二者随 0.33.x 上线。
- 对本仓发射面：**混用/错用量纲才会报错**；纯裸数字仍可通过（435/435 实测佐证）。
  方向上是「全部显式量化」，但当前非硬门槛——fd7ea2e 曾试图全量量化（D-unit 表），
  已随该提交回退（见 §4），不阻塞。

### 2.4 sketch 投影层扩展（0.30.10，`5d261e34`）——行为变更，间接引爆本仓一个回归

- `fromFreeCadConstraints` 闭合 1-ref `DistanceX/Y`、1-ref `Angle`、driven（reference-driven）、
  `Weight`、`Block` 的投影缺口。
- **后果（今日实证，详见 §3）**：螺栓族草图的 1-ref 距离约束从「投影失败→bake」变为
  「可参数化」，草图改走 `cad.sketch` + `plane` 落框路径，与本仓 R-2/R-3 的
  `cad.place(profile, Q)` **双重落框**，411 个产品 RUN-FAIL。
  这是 0.29→0.33 线上对本仓影响最大的单项行为变更（经由依赖升级显现）。

### 2.5 sweep/loft 双内核拆分（0.31.2+，`19299b93`）——发射面选项被撤（待修）

- `cad.sweep` 选项集**清空**：签名 `(profile: Shape, spine: Shape) => Promise<Shape>`；
  `frenet`/`transitionMode`/`auxSpine`/`orientation` 等全部移往 `cad.sweepAdvanced`
  （仅 occt）。`cad.loft` 收窄为 `{ ruled, endPoint }`；`startPoint`/`tolerance` 移往
  `cad.loftAdvanced`（仅 occt）。
- **本仓影响（代码级实锤）**：`src/feature-translate.ts:2192-2199` 仍发射
  `cad.sweep(profile, spine, { frenet, transitionMode })`；0.33.2 的 op 包装
  （`dist/define-op.js` `runImpl(meta, decl.brep, callArgs)` → `impl(...args)`）
  对第三个位置参数**静默忽略**——选项不报错也不生效，运行期行为与发射意图漂移。
  违反本仓「每个结果发射前静态确定」铁律（意图不可见）。列入新计划 N-3。
- `cad.helix`（`{radius,pitch,turns,axis,origin,handed}`）与本仓发射面兼容；
  FreeCAD 锥形螺旋（Angle≠0）本仓已诚实 bake。

### 2.6 兼容性增强（非破坏，列出备查）

| 提交 | 版本线 | 内容 |
|---|---|---|
| `dc17ef86` / `32ac89d8` | 0.30.6+ | `extractContours` 接受两种 circle radius 拼写；`segEnds` 接受 canonical arc 拼写 `r/a0/a1` |
| `ae745b1b` | 0.29.x | 轴锚点 / 外部几何引用的约束投影（参数化恢复） |
| `adb58401` | 0.29.x | `GeomPoint` 子元素坐标 + `ArcOfEllipse` 部分椭圆弧 |
| `7e203933` | 0.30.8 | 新 op：`sweepAdvanced`/`loftAdvanced`、helix 手性、`offset2d`、`solidFromFaces`、`halfSpace`、`exportStl`/`exportBrep` |
| `2c2a1960` | 0.30.1 | STEP/3MF 多零件导入契约 + STL 单位启发式 |
| `631a7bae`/`74e91593` | 0.29.6 | occt-wasm 5.6.0 适配（本仓 peer 已 `^5.6.0`） |

### 2.7 core 内部重构（对本站入面无破坏）

- `4a1620f3`（0.32.3）：core 去除 three 依赖，新增 `math3d`/`meshdata` 内部子路径；
- `cec091d4`（0.31.1）：清理悬空的 module-registry 导出，恢复 `mesh`/`stl-loader` 子路径；
- `1edd4b0e`（10-12，未发布线内）：core/extra 去 three.js 运行期依赖。
- 本站入的子路径（`/io`、`/io/zip`、`/io/fai-zip`、`/api/result`、`/api/xml-dom`、
  `/units`、`/occt-kernel/occtKernel`、`/node`）在 0.33.2 全部可用——
  **恢复态 `tsc --noEmit` 零错误 + 435/435 测试绿即为实证**。

### 2.8 registry 0.32.3 dist 缺件事件（`solve-tree.js` 缺失）

- `@faicad/faijs@0.32.3` 的 registry tarball 缺 `dist/api/assembly/solve-tree.js`
  （faijs 仓 note `2026-10-12-registry-0.32.3-missing-dist-file`）；
  **0.33.2 已验证完整**（同 note 的 consumer 侧验证）。本仓 pin `^0.33.2` 无虞，
  但升级任何 registry 版本后应跑一次深子路径 import 冒烟。

### 2.9 未发布线（monorepo main 0.33.4+，`68b53f00` 合并提交）——不可消费

| 变更 | 内容 | 本站状态 |
|---|---|---|
| 包合并 | `packages/sketch` → `core/src/sketch/`；`faijs-extra` → `core/src/extra/`；`packages/draw` 删除 | **不得提前采用** |
| 导入路径 | `@faicad/faijs-sketch` → `@faicad/faijs/sketch`（及 `/sketch/node`、`/extra/*`） | 0.33.2 无此子路径（实测 exports 无 `/sketch`） |
| solver 注入 | `installSketchSolver` → `setSketchSolverInitFn` + `initSketchSolver` 三阶段 | 0.33.2 仍为前者 |
| cad 装配 | `createRuntime(ports)` 成为唯一 cad 装配点；`registerLib('cad', …)` 抛 `E_CAD_RESERVED`；`mergeSketchNamespace` 宿主装配协议退役 | 0.33.2 仍需宿主装配 |
| 零兼容 | 用户明确选择一次性破坏、不提供转发壳 | 迁移须整批切换 |

## 3. 当日新实证：螺栓族 411 产品 RUN-FAIL 的根因（双重落框）

**现象**：R-6 权威复扫（2026-10-11，`out/r6-authoritative.json`）CURRENT =
`RUN-OK 2266 / CONV-FAIL 493 / RUN-FAIL 433 / TIMEOUT 9`；433 个 RUN-FAIL 中
**411 个是同一签名** `Execution failed at statement 2 (callee: revolve): CONSTRUCTION_FAILED`，
全部落在 `Bolts & Screws` 螺栓族（§10.1 的 411 族）。当日单产品复测确认仍复现
（`rebased-sweep.ts` + `r2-revolve-runtime.ts`，2026-10-13）。

**发射实况**（`Screw M1,6x10 ISO4762 8,8 A2K.FCStd`）：

```js
let Sketch = cad.sketch({ geoms: [...], constraints: [...],
  plane: {"origin":[0,0,0],"normal":[1,0,0],"xAxis":[0,1,0]} });      // 已按 Placement 落框
let Revolve__profile = cad.place(Sketch, { rotation: [0.5,0.5,0.5,0.5], position: [0,0,0] });
let Revolve = cad.revolve(Revolve__profile, { axis: [0,0,1], at: [0,0,0], angle: 6.283185307179586 });
```

草图的 Placement 四元数 Q=(0.5,0.5,0.5,0.5)（绕 [1,1,1] 120°）**同时**被
`plane` 帧（R·Z=[1,0,0]、R·X=[0,1,0]，与 Q 一致）和 `cad.place` 应用了**两次**；
轮廓被钉到错误平面，其 x=0 轴边不再贴合回转轴 [0,0,1] ⇒ OCCT `construction failed`。

**实验矩阵**（当日，`scripts/_probe-bolt-diag.ts` 临时探针，已删；复现配方见新计划 N-2）：

| 变体 | 结果 |
|---|---|
| `extrude(plane-sketch, 1)` | **OK**（轮廓本身可用） |
| `revolve(plane-sketch, axis=[0,0,1], 2π)` | **OK**（只落框一次即正确） |
| `revolve(place(plane-sketch, Q), axis=[0,0,1], 2π)` | **FAIL**（如现场发射） |
| `revolve(plane-sketch, axis=[1,0,0] / [0,1,0])` | FAIL（轴不符，佐证上一行是落框问题而非轴问题） |

**根因链**（两个各自正确的变更叠加）：

1. faijs-sketch 0.30.10（`5d261e34`）闭合 1-ref 距离/角度投影 ⇒ 螺栓草图从
   bake（`cad.profile` 死轮廓，无 plane）转为参数化 `cad.sketch` + `plane` 落框；
2. 本仓 R-2/R-3（`6fd6834`，10-09）「Part::Revolution 轮廓按自身草图 Placement
   先 place 再回转」的静态判据**只看 `placementOf(source)` 非恒等**，不知道
   参数化路径已由 `plane` 落框（codegen `frameCarriers`，`src/codegen.ts:439`）⇒ 双发。

**历史口径校正**：§10.5「411 → RUN-OK 整族解封」是在 registry 0.30.9 上实测的
（螺栓草图当时走 bake，place 是唯一落框手段，结论正确）；10-09 起本仓
 node_modules 已切换为本地重建的含投影修复的 sketch 包（§16.6 记载），
参数化路径启用后该修复被双重落框抵消——**当前真值是 411 个 RUN-FAIL，不是 RUN-OK**。

## 4. `fd7ea2e` 事故复盘（编码损坏 + 未发布子路径）——已完成回退

- **损坏**：该提交的机械重写把 29 个 `src/`/`scripts/` 文件里每个多字节 UTF-8 序列的
  **尾字节替换为 `?`（0x3F）**（em-dash、中文注释、单位符号），文件成为非法 UTF-8，
  `tsc` 报 TS1128/TS1002 解析错误。字节级实锤：`HEAD~1` blob 全部合法，`HEAD` blob 全部非法。
  本仓**无 lefthook/pre-commit 门禁**（package.json scripts 仅 build/typecheck/test/lint），
  损坏提交直接落地。
- **未发布子路径**：同期把依赖改名为 `@faicad/faijs`（subpath `/sketch`），但 0.33.2 的
  exports 无 `/sketch`（实测 100 个 exports 键无 `sketch`/`extra`），所有导入将
  `ERR_PACKAGE_PATH_NOT_EXPORTED`——用户确认最新 faijs 未发布 npm 后该方向不成立。
- **回退**：`368b1d1` 恢复 31 个文件至 `87823a8` 状态（依赖 `@faicad/faijs-sketch ^0.33.2`），
  `npm install` 重装 sketch 0.33.2；**`tsc --noEmit` 零错误，vitest 42 文件 / 435 测试全绿**。
  fd7ea2e 的 D-unit 全量化表随之放弃（§2.3：非硬门槛，需要时干净重做）。
- **遗留防线缺口**：无编码/语法 pre-commit 门禁 ⇒ 新计划 N-1。

## 5. 结论与交接

1. **已发布最新 = 0.33.2**；对其完成一次真实升级（`87823a8` + 回退加固），
   测试面全绿；升级引入的两个真实破坏（D8 角度口径、投影层扩展）一个已修、
   一个转化为新发现的 411 产品回归（根因已实证，修复设计见新计划 N-2）。
2. **未发布的 0.33.4+ 合并线**不得提前消费；迁移清单列新计划 N-6，触发条件 = npm 发布。
3. 残留待办全部汇入新计划：`docs/plans/2026-10-13-fcstd-port-next-phase-plan.md`。
