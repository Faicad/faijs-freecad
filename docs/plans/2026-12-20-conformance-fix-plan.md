# conformance 基线问题整改计划（2026-12-20）

来源：提交 `c365e41`（conformance runner + 进度表 + 前端命名空间修复）基线
（289 例：ops 204 / syntax 85；总通过 108、失败 16、gap 165），
以及后续同步 faijs 远端 conformance 套件（`packages/tests/conformance`，0de98e9d）后的复核。

口径不变：gap 只是待办，不是合法终态；每个结果由静态判定决定，不做运行期试错。

## 复核修正

- 16 个失败 syntax 中有 **15 个是 faijs core 自身同样失败的契约/实现不一致**
  （`reports/core.json`：274/289，15 syntax failed），不是 faijs-freecad 独有的问题；
  不在 freecad 侧重写校验器去掩盖，按上游修复后自然通过。
- freecad 独有的失败只有 `syntax/pos-let-reassign-op`：`Cannot read properties of undefined (reading 'replace')`，
  已定位为 `plan.ts` 的 ShapeRef 语义混淆——`resolveLine` 已经把变量名解析为 **节点名**，
  各 handler 又拿它 `varToNode.get(...)` 二次查表；变量被重赋值改名（`b` → `b_2`）后查不到，
  `Base`/`Link` 属性写入 `undefined`，拖到 XML 序列化才崩。

## 执行记录（2026-12-20）

- **P0 已完成**：`ShapeRef` 拆为 `$shape`（节点名）/`$var`（源变量名）；删除 handler 对已解析
  节点名的二次查表；`rehearse` 增加 `statementOutputs` → `statementShapes` 逐语句快照，
  选择器解析改为语句执行前读取 live Shape；`cacheBrep` / 输入 bbox / `expected` 按语句快照取值；
  仅对重赋值变量启用逐语句快照（不扰动既有 golden）。
  回归：`syntax/pos-let-reassign-op` 通过（重赋值链 Base=b_2、EdgeLinks 4 边、分段 BREP/期望独立、FreeCAD 重算一致）。
- **P1 已完成**：`run.ts` 去掉报错文案正则分类；`cad_mesh` 在 `convert` 前端口做静态命名空间门禁
  （`namespace-not-wired:cad_mesh` 显式 `FcGapError`）；报告改相对路径 + 记录 faijs commit SHA。
  `import_step` 资产解析已按当前实现通过。
- 复测：total 289，通过 109，失败 16，gap 164，degradedOps 16。
  失败 16 = 上游 15 个 syntax + `ops/wedge` 1 例（faijs 0.51.2 已装 dist 与 0de98e9d 套件的
  `angleRad: DEGREE(45)` 契约不一致，属依赖版本漂移，待同步 @faicad/faijs 构建产物后复核）。

## 阶段

### P0 重赋值 / 链式引用正确性（本轮实施）

1. **ShapeRef 分离「节点名 / 源变量名」**
   - `resolveLine` 产出 `{ $shape: <节点名>, $var: <源变量名> }`；
   - `shapeRef()` 取节点名（link 用），新增 `shapeVar()` 取源变量名（facts / 选择器 base 比对用）；
   - 删除 handler 里对已解析节点名的 `varToNode.get(...)` 二次查表（约 20 处）；
   - 对所有 `facts.shapes.get(var)` 输入侧查询改用源变量名。
2. **转换期事实按语句快照**
   - `rehearse` 增加 `statementOutputs`（stmtId → 输出变量）与 `statementShapes`（逐语句快照：metrics + brep）；
   - 选择器任务（fillet/chamfer/shell）的基体改为语句执行前读取 live Shape，不再对同名变量取最终值；
   - `cacheBrep` / 输入 bbox 查询按语句上下文取快照，避免给中间节点塞最终 BREP；
   - `convert` 的 `expected` 按节点 statementId 取对应快照。
3. **回归测试**
   - `let` 重赋值 + fillet 不再崩溃，`Part::Fillet.Base` 指向上一节点（`b_2`）；
   - 重赋值链的 Shape 缓存按语句独立、EdgeLinks 边数与基体一致；
   - 既有非重赋值转换测试不回归。

### P1 runner 卫生（紧随 P0）

- `tools/conformance/run.ts` 去掉对报错英文文案的正则分类（`unknown identifier "cad_mesh"`、
  `asset file resolution unsupported...`），改为基于结构化错误（`FcGapError` / callee / error code）；
- `cad_mesh` 在 rehearsal 运行时宿主正确接线（或由 `convert` 在 `fromMesh` 处按 callee 显式 gap）；
- report 记录 conformance 用例集对应 faijs commit SHA、相对路径（去掉 `C:\my\Faicad\...` 绝对路径与机器相关 cwd）；
- 通过判据补充产物校验（至少 FCStd 自检 + 可选 parity），避免「转换没抛错 = 通过」。

### P2 上游 syntax 契约收敛（faijs core，不在本仓重写）

- 6 个「该拒未拒」：`new` 表达式、未注册 import、未知参数键（box/pattern）、函数体内调本地函数、重复函数名；
- 8 个诊断码不一致：break/continue → `E_CONTROL_FLOW`、eval/new Function → `E_SYNTAX`、
  动态/函数内 import → `E_IMPORT`、未知本地函数 → `E_REFERENCE`、pattern 别名冲突 → `E_ARGS_CONFLICT`；
- `pos-spread-array-literal-args` 解析器不支持 spread。
- freecad 侧只同步 `@faicad/faijs` 版本并重跑 runner 验证，不复制校验逻辑。

### P3 plan 覆盖率（消除 141 个 ops gap）

按 `unknown-op` 频次从高到低登记：
- 高频查询/度量：`length`、`iterShapes`、`bounds3D`、`subShapeCount`、`shapeInfo`；
- 导出类：`exportStl/Brep/Step/3mf`、`toSVG/toPNG`（或声明为 non-modeling / 显式 gap 策略）；
- PMI 组（`addDatum`/`addGeneralNote`/`pmi*`）、`sketchOnPlane` 的 `loop[0].contours` 引用解析；
- 每批补完从 PROGRESS.md 对照用例数下降。

### P4 降级与 parity

- 16 个 `computed` 降级 op 逐个升级原生/组合对象；
- 对通过用例做 FreeCAD 重算对拍（volume/bbox），报告区分「转换成功」与「几何一致」。