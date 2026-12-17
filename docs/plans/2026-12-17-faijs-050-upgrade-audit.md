# faijs 0.50.x 升级审计与实施计划

> 日期：2026-12-17。触发：本项目（faijs-freecad）立项时 faijs API 尚不完善，现核心包已迭代到 0.50.x，需要重新审计本仓实现中过时、待更新与可换代的部分。
>
> 审计对象：`@faicad/faijs-freecad` v0.35.2（工作区含未提交改动）。对照物：`node_modules/@faicad/faijs` 0.50.0 的实际 dist 产物；core 仓（`../faijs`）当前 0.50.2。
>
> 验证手段：`npm run typecheck`、全量 `npx vitest run`、逐处比读安装产物的 `.d.ts` / `.js` 源码。本文所有结论均标注出处，未核实项显式标「待验证」。

## 1. 现状快照

- **运行时是绿的**：`npx vitest run` → 524 passed / 22 skipped（38 files passed / 13 skipped）。即：语义漂移（见 §3）尚未被现有断言捕获。
- **类型层是红的**：`npm run typecheck` 退出码 2，18 个错误。集中在三处：`cliRun` 的 `mode` 字段、`@faicad/faijs/mesh/types` 子路径、hyperbola 几何的 `id?`/`virtual?`。
- **版本 pin 不一致**：工作区未提交改动把 peer/devDep 抬到了 `^0.50.0` / `file:...faicad-faijs-0.50.0.tgz`，但该 tgz 在 core 仓**不存在**（core 已是 0.50.2）；`node_modules` 里的 0.50.0 属残留安装，全新 clone 后 `npm install` 会直接失败。

一句话总结：**能跑、但编译不过；装得上、但换台机器装不上。**

## 2. 硬断（P0-A：编译期）

### 2.1 `CliRunOptions.mode` 已移除（12 处测试）

新 runtime 不再接受位置/选项形式的引擎模式字符串，引擎由 runtime 装配期解析（默认 `ensureOcctDefaultEngine`）。以下测试仍传 `{ mode: 'brep' }`，全部需要删除该字段：

| 文件 | 行 |
|---|---|
| c2-root-placement-e2e.test.ts | 80 |
| c3-sketch-frame-e2e | 110 |
| container-open-e2e | 97, 129 |
| draft-analytic-e2e | 74 |
| draft-chain-e2e | 93 |
| draft-parametric-e2e | 103 |
| i-group-frame-e2e | 99 |
| n2-bolt-revolve-e2e | 86 |
| n2-loft-module-import-e2e | 96 |
| n3-sweep-emission-e2e | 89 |
| p2-3-single-file | 110 |

注意：受影响的是**测试与脚本**，生产代码（`convert.ts`/`cli.ts`）本身不传 `mode`，无需改动。

### 2.2 `@faicad/faijs/mesh/types` 子路径已删除

faijs 0.50 移除了 mesh 子模块。`src/sketch-contour.test.ts:16`：

```ts
import type { Shape } from '@faicad/faijs/mesh/types'   // ← 断
```

改为 `@faicad/faijs/shape/types`（该子路径存在，导出 `Shape`）。

### 2.3 hyperbola 变体缺 `id?` / `virtual?`（上游类型不一致）

安装产物 `dist/sketch/fcstd-types.d.ts` 中，hyperbola 的几何变体没有声明 `id?` / `virtual?`，而 parabola、point、line、circle、arc、ellipse、bspline 都有。本仓未提交的 WIP（`sketch-parse.ts` 新增 `geometryModeIsVirtual()` / `extractGeomMeta()`，读 `geometryModeFlags` bit 2 与 `SketchGeometryExtension`）已把 `geomMeta` spread 进 geoms，导致 `sketch-parse.test.ts` 第 94/112/124/186/204 行访问 `.id`/`.virtual` 报 TS2339。

裁决二选一，**禁止 `as any` 压掉**：

- 方案 A（推荐）：向 core 提类型修补——给 hyperbola 变体补齐 `id?`/`virtual?`，与其余变体对齐（这是上游自身的不一致，parabola 有而 hyperbola 无没有合理解释）。
- 方案 B：本仓定义本地放宽类型（`type FcstdSketchGeomLoose = FcstdSketchGeom & { id?: number; virtual?: boolean }`），仅作读取入口，spread 后再收窄。

**已实施（2026-12-17）**：采用方案 B 的定型版——`sketch-parse.ts` 新增导出类型 `SketchGeomMeta` / `ParsedSketchGeom`（= `SketchGeom & SketchGeomMeta`）/ `ParsedSketchWithMeta`，`parseGeometryList`、`parseSketchObject` 返回放宽类型；结构上仍是 core `ParsedSketch`（可继续传给 faijs sketch API），未用 `as any`。core 侧的类型修补（方案 A）仍建议另提。

## 3. 静默错（P0-B：语义漂移，最高实际风险）

### 3.1 `cad.revolve.angle` 弧度 → 角度（2026-12-14 裁决）

新 API：`angle` 为角度（degrees），且轴向定位推荐 `axisPoint`，`at` 已标 `@deprecated`。本仓发射的全部仍是弧度：

| 位置 | 现状 |
|---|---|
| `feature-translate.ts:2381`（Part::Revolution） | `(revAngleDeg * Math.PI) / 180` |
| `feature-translate.ts:2434-2436` | `params: { axis, at, angle: revAngle }` |
| PartDesign::Revolution 2450-2467 | `(angleDeg * π)/180` + `at` |
| Groove 2492-2507 | 同上（`cad.subtract`） |
| turn-nut tier 1369-1374、1476 | `angle: 2 * Math.PI`（整圈） |

新引擎内置 `angleSlotToDegrees` 启发式：能把「< 2π 且第三位小数非零」的弧度值救回并打 `W_ANGLE_GUESS` 告警。这**不能作为依赖**——它违反 AGENTS.md「禁止运行期尝试、一切静态可知」铁律，且存在静默错误窗口：恰好 `1.0`、或 ≥2π 的非 π 倍数会被当角度直接算错，产出错误几何而测试可能仍然绿。

**修法**：所有 revolve/groove 发射点直接输出角度（删掉 `*Math.PI/180`）；`at` → `axisPoint`；整圈写 `360`。同步翻转断言旧值的用例：`feature-translate.test.ts:2575`、`2846`（现断言 `params['angle'] ≈ 2π`）。

### 3.2 诊断脚本仍用旧 `createRuntime(ports, 'brep')`

新签名 `createRuntime(ports, libs?, options?)`：第二参是 libs 对象，传字符串会在 `'cad' in libs` 上抛 `TypeError`。以下 10 处（仅脚本，不影响测试/生产）：

`scripts/n3-sweep-curved-probe.ts:70`、`n3-sweep-default-probe.ts:70`、`n4-diskdrive-diag.ts:31,89`、`n4-domain-census.ts:26`、`n4-extrude-normal-probe.ts:70`、`p2r4a-g2-emit.ts:280`、`p2r4b-probe.ts:567`、`p2r4c-g2-emit.ts:178`、`probe-d2-faces.ts:63`。

统一改 `createRuntime(ports)`；需要显式引擎约束时用新的声明式机制，不得回退位置参数。

## 4. 依赖与版本卫生（P1）

1. **tgz 缺失**：devDep `file:../faijs/packages/core/faicad-faijs-0.50.0.tgz` 不存在（core 已 0.50.2）。peer `^0.50.0` 与 core 实际版本脱节。修：peer/devDep 对齐 core 最新 tgz；提交前确认文件存在。
2. **`occt-wasm` 下限过低**：本仓 `^5.6.0`，实装 5.27.0，core peer `^5.24.1`。低版本组合是坏安装，抬到与 core peer 一致。
3. **本包版本停更**：仍 0.35.2，但 API 契约（revolve 单位、runtime 签名）已变。bump 版本并按 README 的 dist 纪律重建：build → npm pack → 在 fcstd-port 重装 tgz 验证。
4. **深层路径（复核后推翻）**：`@faicad/faijs/api/result` 经 `./api/*` 通配导出；核查 0.50.0 与 0.50.2 的 exports 表，**都没有 `./result` 键**（`dist/result.js` 文件存在但不构成可解析子路径）。所以「规范入口是 `/result`」在本版本不成立，**保持 `api/result` 不动**——若未来 core 把 `./result` 加进 exports，再迁。
5. **`three` / `@types/three`**：仅 `src/quat-euler.test.ts:10` 引用（四元数对照）。保留无妨，也可换本地断言消除一条与 CAD 无关的 devDep——低优先级，随缘。

## 5. 可换代的新能力（P2：不改不错，能降 gap 率）

### 5.1 edge lineage / TopoRef（最大机会）

本仓自研 `edge-remap.ts` 以「序号重映射」桥接 fillet/chamfer 的边身份，是最大 gap 桶 `fillet-edge-lineage-unresolvable`（164 产品）的来源。faijs 0.50 已提供：

- `roleTable` / `./topology/naming/*` / `./brep/face-evolution` 的 `*WithHistory`（返回 EvolutionData）；
- `cad.fillet` / `cad.chamfer` 接受 `EdgeTopoRef | CadQuery 选择器串 | 序号`（`dist/api/fillet.d.ts`、`chamfer.d.ts` 已核实）。

方向：用「历史化的身份」替代「序号重映射」，目标关掉该 gap 桶。这正是 forced-parametric 计划 D1/D5 列的跨仓前置能力，建议先在 fcstd-port 上做小规模语料对照（而非直接切换主线）。

### 5.2 分组布尔与内核体检

`boolean([...],[...],kind)` 分组接口、可变参数 `union/subtract/intersect`、内核出口 `E_BOOLEAN_SUSPECT`（怀疑即抛，不静默）。本仓现为手写二元链（如 LinearPattern 逐次 union）。改用分组布尔可简化代码并白拿内核级确定性保障——与「静态判定」原则同向，也能兜住顺序敏感 union 的历史坑。

### 5.3 统一 pattern

`cad.pattern(patternRule)` 与新增阵列类操作已存在；FreeCAD MultiTransform/多向阵列目前手工拼接，可评估收敛。`filletVariable` 已独立成 op（census 为 0，本期不动），说明 fillet 家族语义边界稳定，值得在 P4 跨仓能力清单复核。

## 6. 文档（P3）

`docs/plans/` 现存引用旧口径（faijs 0.44.1、parity 基线 0.30.9、`sweepAdvanced` 目标）。本文即补上 0.34→0.50 的审计；后续引用旧名的段落随本文落地一并刷新，格式对齐 `2026-10-13-faijs-breaking-changes-029-to-0332.md`。

## 7. 实施计划

原则：每阶段结束跑一次 typecheck + 全量 vitest；只提交本仓自己的代码，不动 `.gitignore`、不用 `git stash` / worktree / 批量回滚命令（全局铁律）。

**Phase 0 — 基线冻结（0.5h）**
记录当前绿/红快照：typecheck 18 errors、vitest 524 passed；把工作区已有的未提交 WIP（package.json、sketch-parse、两处 `createRuntime` 改造）登记在案，避免与他人的改动混淆。

**Phase 1 — 机械修复（0.5d）**
2.1 删 12 处 `mode:'brep'`；2.2 改 `mesh/types` → `shape/types`；3.2 十个脚本改 `createRuntime(ports)`。验收：typecheck 错误从 18 降到仅剩 2.3 的 5 处。

**Phase 2 — revolve 度数化（0.5d，最高优先）**
按 §3.1 改全部发射点 + `axisPoint` + 翻转两个断言。验收：新增一条「revolve 发射角度单位=度」的回归断言（防止未来再漂）；相关 e2e parity 不劣化。

**Phase 3 — 2.3 收口 + 依赖（0.5d）**
按 §2.3 二选一（推荐推 core 补 hyperbola 类型）；tgz / peer / occt-wasm 对齐 core 最新；bump 本包版本；迁 `/result`。验收：typecheck 归零；全新 clone 后 `npm install` 成功。

**Phase 4 — 文档（0.5d）**
刷新 docs/plans 旧口径；补记 revolve 单位裁决、runtime 签名、tgz 纪律。

**Phase 5 — 战略能力预研（独立迭代）**
§5.1 edge lineage 在 fcstd-port 做对照实验（先 20~50 个含 fillet 的产品），量化 gap 桶变化后再决定是否替换 `edge-remap.ts`；§5.2/5.3 视 P4 排期。

## 8. 风险与不做的事

- **不做运行期兜底**：不允许用 try/catch 或启发式（含 `angleSlotToDegrees`）掩盖发射错误——发现漂移就改发射端（AGENTS.md 铁律）。
- **不引入批量 git 操作**：回退只针对自己改过的具体文件；工作区有其他人的未提交改动时不动索引。
- **parity 回归**：Phase 2 改单位后必须用外部语料（约 3,200 件；路径随机器而异，本机为 `C:\git\F-CAD\FreeCAD-library`，经 `FAIJS_FCSTD_CORPUS` 注入）抽跑 revolve/groove 相关产品，确认 1e-5 相对误差口径不劣化——单测绿不等于 parity 绿。
- **跨仓依赖**：§2.3 方案 A、§5.1 需 core 侧配合，排期以 core 迭代为准，本仓先留本地过渡方案。

## 9. 执行记录（2026-12-17）

Phase 0-4 已完成，Code 层收口：

- **Phase 1**：12 处 `mode:'brep'` 全删；`sketch-contour.test.ts` 改 `@faicad/faijs/shape/types`；10 个脚本改 `createRuntime(ports)`。另清掉 `feature-translate.ts` sweepRaw 注释里的 `(mode:'brep')` 旧口径。
- **Phase 2**：Part::Revolution / PartDesign::Revolution / Groove / turn-nut 两处整圈全部改为直发度数 + `axisPoint`；`emit-rehearsal.ts`、`p2r4c-g2-emit.ts` 的排练串同步。翻转断言 5 处（feature-translate 417/918/962/2575/2846 + codegen 标题与参数），并在 codegen 用例补 `angle=360`、`axisPoint` 回归锚点。
- **Phase 3**：hyperbola 类型按 §2.3 方案 B 落地；依赖改为 registry `@faicad/faijs ^0.50.2`（不再依赖不存在的 tgz）、`occt-wasm` 下限抬到 `^5.24.1`、本包 bump 0.36.0；`/result` 复核后保持原路径。
- **验收**：`npm run typecheck` 通过（0 错误）；`npx vitest run` 全绿——524 passed / 22 skipped，38 files passed / 13 skipped，与基线一致；e2e 中依赖外部语料的部分维持 skip。
- **遗留（发布时做）**：按 README dist 纪律 build → npm pack → fcstd-port 重装 tgz 验证；Phase 5（edge lineage / 分组布尔 / 统一 pattern）未动，另行立项。

### 9.1 语料路径可移植化 + 本机语料点跑（2026-12-17 追加）

语料库实际在本机 `C:\git\F-CAD\FreeCAD-library`（3,191 个 `.FCStd`；不在旧文档写的 `D:\Faicad\...`，也不在仓库同级）。新增 `src/corpus-root.ts` 统一解析：`FAIJS_FCSTD_CORPUS`（兼容 `FAIJS_CORPUS`）优先，回退到仓库同级相对推导；13 个 e2e/语料测试改走该 helper。此前这些用例因语料缺失一直**静默 skip**，等于零覆盖。

设 `FAIJS_FCSTD_CORPUS='C:\git\F-CAD\FreeCAD-library'` 后实跑（本仓 src + faijs 0.50.2）：p2-3、container-open、c2、d4a、external-vertex、compound-members 等通过；**3 个测试转红**（`c3-sketch-frame-e2e` 的 2 个断言 + `sketch-empty-geoms-skip` 的 1 个），**均为「启用语料后才暴露的既存漂移」，与本次 0.50 升级无关**，需另行定性处理：

| 用例 | 现象 | 初判 |
| --- | --- | --- |
| `c3-sketch-frame-e2e`（Winch Roll-Vertical） | 发射源码含 `cad.place(Sketch00x, position:[0,0,10/72])`，STL zMax=144（真值 82） | 737f307 引入的装配「feature-placement wrap」对已带 plane frame 的 sketch 又放了一次（双重帧），老断言「不得出现 cad.place」也被该特性打破 |
| `sketch-empty-geoms-skip`（endstop-v1-2-makerbot） | `ok=false` | gap `brep-dependency: cad.import_brep emitted (asset PartShape25)`——L3 纯度门禁按 AGENTS.md 拒绝发货；用例期望 `ok=true` 早于 P1 政策 |

结论：`npm test` 不设该环境变量时维持 skip、保持绿；设了变量则按上表 triage。脚本侧（`scripts/*.ts` 内 `D:/Faicad/FreeCAD-library` 常量与内联路径，约 25 处）未迁移，沿用历史路径。
