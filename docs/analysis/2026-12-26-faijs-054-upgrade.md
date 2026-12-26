# faijs 0.54.0 / occt-wasm 5.29.0 升级与 p0-4 回归归档

日期：2026-12-26　仓库：faijs-freecad　升级提交：`c25a7dd`（已推 gitcode/main 与 origin/main）

## 1. 升级内容

`@faicad/faijs` / `@faicad/faijs-all` 升到 `^0.54.0`，`occt-wasm` 升到 `^5.29.0`（package.json + package-lock.json）。typecheck / lint / build 全绿；升级破坏性变更的迁移点：

- **legacy profile 弧段移除**：`ProfileArcSeg` 的 `'arc'` kind 与 `contourAnglesToRadians`、`W_PROFILE_SEG_DEPRECATED_ARC` 一并删除，ContourSeg 统一为 `centerAngleArc`（弧度）。迁移文件：`src/edge-remap.ts`（联合类型、signedArea、buildEdges）、`src/codegen.ts`（sketch2dEdgeContours 发 centerAngleArc）、`src/feature-translate.ts`（lowerContourArc 兼容两种拼写）、`src/to-fcstd/plan.ts`（删 contourAnglesToRadians 调用）、`src/contour.test.ts`、`src/bspline.test.ts`、`src/sketch-contour.test.ts`。
- **transform API 统一**（上游 `1abc9a65` + `d27a9057`）：`translate` / `scale` 成为中立正式 op，`@deprecated` 标记被刻意移除；`rotate_euler` / `scale3d` 别名删除。`src/editor-op-boundary.test.ts` 改为「按发布 JSDoc 声明的 deprecation 状态钉住」，不再强行要求 `@deprecated`。
- **InternalAlignment 语义变化**：0.54.0 起 type 15 参与求解；缺 `internalAlignmentType` 且父几何为线时 lower 出 0 primitives，被新规则记入 `droppedConstraints`（Block/Weight 仍在 lower 前过滤、不记录）。`src/sketch-solver.test.ts` 期望更新为 `[2]` 并补注释。

## 2. p0-4 回归：0.54.0 planegcs 把「点引用」误判成「边距离」

现象：`src/p0-4-revival-frame-e2e.test.ts` 升级后失败——SAE380_80_2 的 `Sketch003` / `Sketch003001` 各 19 条 problem constraints，被判 conflicting，从参数化降级为 L1 死轮廓，转换器只能回退 `cad.profile` + `cad.place`（测试断言禁止出现 `cad.place`）。逐约束二分锁定 4 条 circle↔line Distance（索引 37/42/43/47，如 `refs [[5,2],[10,3]]`：线端点 pos=2 + 圆心 pos=3）。

根因（读 dist 与上游源码一致）：0.54.0 的 `planegcs-backend.ts` 在 `case ConstraintType.Distance` 新增**按几何种类**分派的三条分支——circle↔line→`c2ldistance`、circle↔circle→`c2cdistance`、point↔circle→`p2cdistance`——它们只看几何 kind，不看引用的 PointPos。`pos === 0`（PointPos.none）才是「边本身」，`pos === 1/2`（线端点）、`pos === 3`（圆心）都是**点**引用。于是「圆心↔线端点」的普通点间距被错降成 c2l 边到边方程，产生假冲突。运行期 `cad.createSketch` 重解命中同一 case（canonical `distance` 经 project.ts 回到 `ConstraintType.Distance`），所以转换期和运行期都受影响。

## 3. 修复：仓库内原型补丁垫片

> 并见远端 `db194e9`（另一路修复）：它把 P0-4 静态断言收窄为「根对象不得被 `cad.place` 包裹」，容忍瞬态 `*_cut` 刀具体自带 profile Placement。本垫片和它是**并存**关系：垫片消除 conflicting 降级本身，`db194e9` 的收窄断言在垫片之上自然通过；若日后移除垫片，该收窄断言仍是最小可行口径。

新增 `src/planegcs-distance-ref-compat.ts`：只要 Distance 约束里任一 ref 不是边引用（`pos !== 0`），就把传入 lowering 的 geoms 副本里的 circle 掩码成 point，使三条按种类分派的分支都不触发，回落到旧通用尾部（p2l_distance / p2p_distance）。掩码只作用于本次 lowering 内部的 `initial` 查表，不改真实几何、不动 ctx。补丁挂在 `PlanegcsSolver.prototype.constraintToPrimitives` 上（node 入口只导出工厂，需借一个实例触达 prototype），幂等、一次安装对进程内所有现存/后续实例生效；`src/convert.ts` 在创建转换期 solver 前调用 `installPlanegcsDistanceRefCompat()`，因此所有「先 convert 再 cliRun」的路径（全部 e2e）运行期实例一并继承。

回归锚：`src/planegcs-distance-ref-compat.test.ts`——圆心(pos=3)↔线端点(pos=1) 的 Distance=20，断言收敛、无 droppedConstraints、解后两点间距 = 20（未打补丁时会走 c2l 语义，间距不是 20）。

验证：垫片接入后在**未打补丁的原始 0.54.0 dist** 上复跑 `p0-4`（2 passed）、`planegcs-distance-ref-compat`（1 passed），连同 sketch-solver / editor-op-boundary / contour / bspline / sketch-contour 共 7 文件 38 tests 全绿；typecheck / lint 干净。

## 4. p2-3 Doors_windows 超时定性

`src/p2-3-single-file.test.ts` 的 `Doors_windows: runs end-to-end (cliRun + STEP)` 实测 **631,898ms（约 10.5 分钟）**——convert 阶段仅 23s，耗时全在 cliRun+STEP。这不是挂死、也不是升级引入的功能回归（断言全过），但超过 vitest 默认 `testTimeout`（本仓 300000ms）。处理：给该用例显式 `SLOW_TEST_TIMEOUT_MS = 15min`；并把端到端重负载搬进独立子进程（`scripts/p2-3-e2e-runner.ts`，测试用 `spawn(process.execPath, ['--import','tsx',runner,file])`）——vitest worker 若被长 wasm 负载占住事件循环，birpc 内部 60s 超时会抛未处理错误 `[vitest-worker]: Timeout calling "onTaskUpdate"`，使整套 `npm test` 退出码为 1（即使断言全过）；隔离后 worker 只需 await 子进程退出。

## 5. 后续

上游正确修复是给三条分支加边引用门控（c2l/c2c 要求两个 ref 都 `pos === none`，p2c 要求 circle ref `pos === none`），10 行内可完成。上游合入并发布后，删除 `src/planegcs-distance-ref-compat.ts` 及其测试、去掉 `convert.ts` 的 install 调用即可。
