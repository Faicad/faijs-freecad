# W6c：阶段 2 B 类 — BOPTools `FeatureSlice` 静态翻译（`cad.split`）

- 日期：2027-01-01
- 依据：`docs/plans/2026-12-30-import-brep-status-and-elimination-plan.md` §7.6 W6（阶段 2 B 类）；`docs/analysis/2026-12-30-python-proxy-usage-analysis.md`
- 开工基线：`469209db`（W6b Draft Clone 新别名已双远端推送），`@faicad/faijs` 0.58.0（`node_modules/@faicad/faijs/dist/index.js`）
- 范围：`src/proxy-replay/index.ts` + `src/feature-translate.ts` + `src/codegen.ts` + `src/convert.ts` + 对应单测 + `scripts/roundtrip-pass.txt` + 本报告 + 计划文档

## 1. 结论

- **BOPTools `FeatureSlice` 进入静态翻译**：语料扫描全量 **73 对象 / 30 产品**，全部 `Mode=Split`、`Tolerance=0`、`Base` 与 `Tools` 输入可静态解析，满足 `cad.split(Base, [Tools…])` 的静态前提；非零 `Tolerance`、`Standard`/`CompSolid` 模式或输入不完整继续 fail-closed 走对象自身 L3′ shape-asset，不做运行期试探。
- **面壳（surface-shell）Slice 守卫**：冻结 Shape 为「无 solid 但含 shell」的 Slice 不翻译（保持 L3′ shape-asset）。`cad.split` 在面壳复合体输入上会退去 shell 包装层，导致既有 `qq/01.FCStd`、`qq/02.FCStd` 的 FreeCAD v2 parity 从 MATCH 退化为 NEAR（`shells: 1→0`，虽然几何数值差仅 1e-15 级）；该判定在转换期读冻结 `.brp` 拓扑（`solids===0 && shells>0`）静态完成，不改容差、不改 v2 判定。纯面（0 solid/0 shell）与 solid Slice 仍可翻译（`qq/ship.FCStd` 纯面 2 面即走 `cad.split` 且 v2 MATCH）。
- **通用修复**：
  1. `src/proxy-replay/index.ts` 的 `propEnum` 支持真实 FreeCAD XML 枚举序列化（`Integer` 索引 + `CustomEnumList/Enum`），修复旧实现取最后子节点 `value` 为 `undefined` 的问题；
  2. `src/codegen.ts` 对冻结覆盖 call（`cad.import_brep` + `noPositionalArgs`）的依赖扫描/DCE 跳过其原始 inputs，避免被冻结对象的原始上游被重新拖入产物；
  3. `src/convert.ts` 在等价门内对 `boptools-slice-*` 候选提供整轮回滚到 L3′ shape-asset（含运行时错误先批量回滚重试），并在 gate 退出前做纯静态 `cad.import_brep` 计数比较，只有回退更少时才真正回滚，保证 import 不升。

**实测收益（同代码 HEAD `469209db` + faijs 0.58.0，fresh census，30 个含 FeatureSlice 的产品）：**

| 指标 | HEAD 基线 | 本批 | 变化 |
|---|---:|---:|---:|
| `cad.import_brep` 调用总数 | 830 | 815 | **-15** |
| 逐产品 import 下降 / 持平 / 上升 | — | 7 / 23 / 0 | 无回退 |
| 转换失败产品 | 0 | 0 | — |
| 存活 `cad.split` 调用 / 产品 | 0 | 8 / 5 | 新增 |

- 基线数据：`out/w6-probe/head-wt-slice/out/w6-probe/slice-base.json` / `.md`（独立 `git worktree` HEAD `469209db` + 共享 `node_modules` 0.58.0）
- 本批数据：`out/w6-probe/slice-new6.json` / `.md`（fresh census：30 产品、0 失败、`totalImportBrepCalls=815`）
- 语料清单：`out/w6-probe/slice-products.txt`（相对 `fixtures`）；roundtrip 版本 `out/w6-probe/slice-products-rt.txt`（相对 `fixtures/library`）

### 逐产品对比（`cad.import_brep` 调用数）

| 产品 | HEAD | 本批 | Δ | 备注 |
|---|---:|---:|---:|---|
| qq/LOCK-TISSO.FCStd | 6 | 1 | -5 | Slice solid；gate 回滚后由冻结覆盖 DCE 修复剪掉 5 个上游 import（不发射 `cad.split`） |
| qq/折刀ID外观设计.FCStd | 9 | 5 | -4 | Slice solid；3 个 `cad.split` 存活 |
| qq/buick022.FCStd | 71 | 69 | -2 | Slice/001/003 solid（另 2 个 surface）；2 个 `cad.split` 存活 |
| qq/doorsurface.FCStd | 29 | 28 | -1 | 1 个 `cad.split` 存活 |
| qq/ship.FCStd | 24 | 23 | -1 | Slice 纯面（0 solid / 0 shell / 2 face），`cad.split` 存活，v2 MATCH |
| qq/testaglin.FCStd | 39 | 38 | -1 | Slice/001 solid；1 个 `cad.split` 存活 |
| qq/智能红外探测仪原型.FCStd | 9 | 8 | -1 | solid Slice；gate 回滚后 DCE 修复降 1（不发射 `cad.split`） |
| qq/01.FCStd、qq/02.FCStd、qq/devre.FCStd、qq/TWS.FCStd 等 23 个 | 持平 | 持平 | 0 | 面壳 Slice 由 `surfaceShellShapeAssets` 静态守卫保持基线 L3′ |

## 2. 实现

- `src/proxy-replay/index.ts`：`propEnum` 识别 `Integer`（`CustomEnum` 索引）与 `CustomEnumList/Enum` 子节点，按索引还原真实枚举值；保留旧扁平 `Enum` 形态兼容。
- `src/feature-translate.ts`：新增 `BOPTools.SplitFeatures.FeatureSlice` 分支（位于 Draft Array 分支前）：代理模块/类匹配、`Mode==='Split'`、`|Tolerance|<=1e-12`、`Base` 链接与全部 `Tools` 输入变量可解析、且对象不在 `surfaceShellShapeAssets` 时，转换期静态发射 `cad.split(base, [tools…])`（reason `boptools-slice-split`）；否则继续走既有 shape-asset L3′。无运行期尝试。
- `src/codegen.ts`：
  - `renderCadCall` 增加 `cad.split` 渲染（`let Slice = cad.split(Base, [Tool]);`）；
  - `terminalImportRefs`、Body DCE（`externalRefs`/`reemit`/`ensureReemits`/`bodyImports`）遍历跳过冻结覆盖 call 的原始 inputs，避免冻结对象把未消费上游重新拉入产物；
  - `generateModel`/`translateObject` 透传 `surfaceShellShapeAssets`。
- `src/convert.ts`：
  - 预计算 `surfaceShellShapeAssets`（冻结 `.brp` 拓扑：`solids===0 && shells>0` 的 shape carrier），传给 `generateModel`；
  - 等价门内新增 slice 候选识别（`boptools-slice-*` 且当前 call 为 `cad.split`）与 `sliceAncestorsOf` 依赖图；任一依赖 slice 的下游 gate 失败时回滚本轮 active slice 候选到 L3′ shape-asset，并在 stable-exit 前临时冻结全部 slice 候选比较两种发射的 `cad.import_brep` 数量，仅当回退更少时才真正回滚；runtimeError 若存在 slice 候选先批量回滚再重试。目标 `拆分目标实例` 等因 split 省 1 但暴露额外上游 import 的样本保持基线（0 上升）。
- 单测：`src/feature-translate.test.ts` 新增 FeatureSlice Split 正例、非零 Tolerance/Standard 回退、面壳守卫回退；`src/proxy-replay/index.test.ts` 新增真实 `Integer+CustomEnumList` 解析；`src/codegen.test.ts` 新增 split 渲染；`src/compound-filter.test.ts` 适配新增可选参数位置。

## 3. 验收

- 单测：`npm run test:unit -- --reporter=dot`：**78 文件 976 测试全绿**；`npm run typecheck && npm run lint && npm run build` 通过（build 仅既有 `import.meta` iife warning）。
- roundtrip（当前代码，8 个受影响 pass-list 样本：`01`、`TWS`、`ship`、`testaglin`、`LOCK-TISSO`、`折刀ID外观设计`、`智能红外探测仪原型`、`拆分目标实例`）：**8/8 PASS**（`out/w6-probe/w6c-rt8.json`，`fail=0, skip=0, xfail=0`）。
- FreeCAD v2 parity（当前代码，9 个样本：上述 8 个 + `qq/02.FCStd`）：**9/9 MATCH**（`out/w6-parity-w6c-final/parity.jsonl`；修复了初版因面壳 Slice 引发的 `01/02` NEAR 回归）。
- CI 关键回归 v2 parity（`scripts/fcstd-parity-v2-gate.txt` 9 件）：**9/9 MATCH**（`out/w6-parity-ci9-w6c/`）。
- `scripts/roundtrip-pass.txt`：按序追加 `../qq/ship.FCStd`、`../qq/testaglin.FCStd`、`../qq/LOCK-TISSO.FCStd`（均为当前代码 roundtrip PASS + v2 MATCH + import 不升：ship 24→23、testaglin 39→38、LOCK-TISSO 6→1；文件 142→145 行，共 145 行）。
- 未采用/不新增 PASS：`qq/devre.FCStd` roundtrip 仍 FAIL 于 `to-fcstd` 的 `E_UNKNOWN_MEMBER: occt has no edgeN`（fillSurface 既有路径问题，与 slice 无关）且 import 36 持平，不写入 pass 清单；面壳 Slice 翻译导致的 `01/02` 退化已通过静态守卫恢复基线 MATCH 并保持 import 不降。

## 4. 后续

- 阶段 2 B 类继续项（按计划门槛先核实上游能力/语义）：`BOPTools` `FeatureBooleanFragments`（约 48 对象 / 15 产品）与 `FeatureConnect`（约 70 对象 / 17 产品）需要上游 `booleanFragments` / `connect` 等 op 支持，faijs 0.58.0 当前无对应公开 op，`proxy-replay` 能力表仍为 false；待上游 op 可用后再接线。
- 阶段 2 A 类剩余：Draft Array 保存态资产保持真值导入、Draft Wire/Circle/Point/Rectangle 重建缺口、`BasicShapes.Shapes.TubeFeature`、Arch 辅助面/元数据。
- 阶段 3（raw BREP）与阶段 4–6 继续按计划前置条件推进，不并发铺开无验收基线的队列。
