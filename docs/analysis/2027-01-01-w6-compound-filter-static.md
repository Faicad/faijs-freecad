# W6：Python 代理 CompoundFilter 静态翻译（阶段 2 首批）

- 日期：2027-01-01
- 依据：`docs/plans/2026-12-30-import-brep-status-and-elimination-plan.md` §7.6 W6；`docs/analysis/2026-12-30-python-proxy-usage-analysis.md`
- 开工基线：HEAD `7cb59db4`（W5 已双远端推送），实际安装 `@faicad/faijs` **0.58.0**（解析入口 `node_modules/@faicad/faijs/dist/index.js`）
- 改动范围：代码 + 单测 + `scripts/roundtrip-pass.txt` + 本报告 + 计划文档 W6 执行记录，同一次提交双远端推送

## 1. 目标与结论

阶段 2 内置 Python 代理首批选取语料量最大的 `CompoundTools.CompoundFilter._CompoundFilter`（`Part::FeaturePython`）。对 503 件语料扫描（`out/cf-scan.json`）确认：**498 个对象 / 25 个产品**，全部 `FilterType='specific items'`、`Invert=false`、`items` 为单个十进制整数；Base 类型分布为另一个 CF 259、BOPTools Slice 228、Part::BooleanFragments 2、Part::Cut 3、Part::Fillet 1、PartDesign::Body 1、missing 4；Base 中大量对象本身处于 L3′，因此不能假设 Base 一定是 L1/L2。

本次落地 **转换期静态判定** 的 CompoundFilter 翻译：读取 Base 保存态子件表与 items/flags 语义生成静态计划，再发射 faijs 0.58.0 已提供的 `cad.childShapes(Base)[idx]`（单项）或 `cad.compound(...)`（多项）；不引入运行期试探、try/catch 兜底或静默换边，`GATE_TOLERANCE=1e-8` 与等价门 fail-closed 策略不变。

**实测收益（同代码 HEAD `7cb59db4` + faijs 0.58.0，fresh census，25 个 CF 产品）：**

| 指标 | HEAD 基线 | 本批 | 变化 |
|---|---:|---:|---:|
| `cad.import_brep` 调用总数 | 1092 | 812 | **-280（-25.6%）** |
| `assets/*.brp` 资产总数 | 1263 | 929 | -334 |
| 逐产品 import 下降 / 持平 / 上升 | — | 19 / 6 / 0 | 无回退 |
| 转换失败产品 | 0 | 0 | — |
| 含 `cad.createSketch` 产品 | 17 | 19 | +2 |
| `cad.childShapes` 调用 | — | 329 | 新增 |
| `cad.compound` 调用 | — | 58 | 新增/替换 |

- 基线数据：`out/w6-probe/base-census.json` / `.md`（在独立 `git worktree` 检出 HEAD `7cb59db4` + 共享 `node_modules` 0.58.0 跑出，避免工作区改动污染基线）
- 本批数据：`out/w6-probe/w6b-census.json` / `.md`；修复前的早期普查 `out/w6-probe/w6-census.json`（850 imports）已过时，不作验收依据

### 逐产品前后对比（`cad.import_brep` 调用数）

| 产品 | HEAD | 本批 | Δ |
|---|---:|---:|---:|
| qq/01.FCStd | 15 | 11 | -4 |
| qq/02.FCStd | 18 | 14 | -4 |
| qq/BUICK.FCStd | 183 | 111 | -72 |
| qq/ESO-Phone.FCStd | 4 | 4 | 0 |
| qq/Klle造型原型设计.FCStd | 8 | 8 | 0 |
| qq/NewMI.FCStd | 33 | 32 | -1 |
| qq/TWS.FCStd | 16 | 11 | -5 |
| qq/benz.FCStd | 84 | 68 | -16 |
| qq/buick022.FCStd | 103 | 71 | -32 |
| qq/demo.FCStd | 21 | 21 | 0 |
| qq/devre.FCStd | 69 | 36 | -33 |
| qq/devsurface.FCStd | 130 | 114 | -16 |
| qq/doorsurface.FCStd | 32 | 29 | -3 |
| qq/keys.FCStd | 194 | 152 | -42 |
| qq/qiuwang.FCStd | 5 | 4 | -1 |
| qq/ship.FCStd | 24 | 24 | 0 |
| qq/silce aprt.FCStd | 6 | 6 | 0 |
| qq/testaglin.FCStd | 44 | 39 | -5 |
| qq/充电桩外壳.FCStd | 6 | 4 | -2 |
| qq/投影曲面示例.FCStd | 4 | 4 | 0 |
| qq/折刀ID外观设计.FCStd | 10 | 9 | -1 |
| qq/拆分目标实例.FCStd | 14 | 3 | -11 |
| qq/智能红外探测仪原型.FCStd | 31 | 9 | -22 |
| qq/艺术瓶子纹理.FCStd | 30 | 26 | -4 |
| qq/艺术瓶子纹理2.FCStd | 8 | 2 | -6 |

## 2. 实现

- `src/compound-filter.ts`（新增）：
  - 严格识别 `Part::FeaturePython` + `Proxy` 子节点 `module='CompoundTools.CompoundFilter'` / `class='_CompoundFilter'`；
  - 读取 `FilterType` 两种序列化形态与 `Base`/`items`/`Invert`；
  - 复刻 FreeCAD flags 解析语义：单个/多个十进制整数、负索引、Python `slice(start,stop,step)` 归一化、去重、`Invert`、空选与越界拒绝；
  - `computeCompoundFilterPlans(doc, members, kernel)` 用转换期 OCCT 内核（`iterShapes` 直接子件，区别于 faijs `getSubShapes` 的递归语义）构建静态子件表与选择计划。
  - 关键静态规范化：faijs 0.58.0 `cad.import_brep` 对「仅含 1 个 solid 的 compound」会解包成 solid，而原生布尔运行期可能仍返回单 solid compound；据保存态顶层类型分派 `selectBaseSelf`（单 solid compound 选中自身 solid 子件）与 `preNormalizeSolid`（solid 先包 compound 取 solid 再选子件），保证两种运行期形态下 `cad.childShapes` 层级一致。子件表与 faijs 选取档不一致、混合直接子件、嵌套 compound、越界、缺 Base/资产等一律 fail-closed 并给出 `compound-filter-*` reason。
- `src/feature-translate.ts`：新增 CompoundFilter 分支；单选中项发射 `cad.childShapes(Base)[idx]`（reason `compound-filter-specific-item`），多选中项逐项取子件后 `cad.compound`（reason `compound-filter-specific-items`）；`selectBaseSelf`/`preNormalizeSolid` 发射 compound 包裹 + childShapes 取 solid 的规范化语句；计划失败且命中自身 shape carrier 时保持诚实 L3′ `shape-asset: <why>`，否则 baked。`translateObject` 增加 `compoundFilterPlans` 尾参数。
- `src/codegen.ts`：`generateModel` 末尾参数透传 `compoundFilterPlans`；`renderCadCall` 将 `cad.childShapes(base,{index:i})` 渲染为 `cad.childShapes(base)[i]` 取件语法。
- `src/convert.ts`：转换期预计算 25 件产品对应的 CompoundFilter 静态计划（`initOcctWasm` + 文档/解包成员子件表）；内核不可用等异常逐对象记 `compound-filter-plan-kernel-unavailable:<msg>`，不抛运行期兜底。
- `src/to-fcstd/frontend.ts` / `src/to-fcstd/plan.ts`：新增 `rewriteChildShapesPickLines` 将 hoist 后的 `const T = cad.childShapes(base); let V = T[i]` 合成可分析语句；`plan` 新增 `childShapes` 分支发射 `Part::Feature` computed 快照节点（写 `Shape` BREP 属性，notes `op-level-computed:childShapes` / `op-algorithm:faijs-kernel`），回放不留 gap。
- `src/equivalence-gate.ts`：`crossKernelPolicyForReason` 仅将 `compound-filter-*` 纳入 `structural-witness` 同组白名单（CF 只选已有子件不造新几何，子件可能含 B-spline 面导致标量跨核敏感）；未知 reason 仍 `reject`。
- 测试：新增 `src/compound-filter.test.ts`（15 用例：代理识别、两种 FilterType 解析、flags/slice/负索引/Invert/越界、静态计划规范化与混合/失配拒绝、四类发射路径、等价门白名单）；`src/to-fcstd/to-fcstd.test.ts` 新增 childShapes 合成行 + computed 快照节点回放用例（`ledger.gaps=[]`）。

### faijs 0.58.0 依赖事实（实测/源码核对）

- `cad.import_brep`：0 solid + allowNonSolid 返回 raw top；恰好 1 个 solid 会释放 top 并返回该 solid；>1 solid 且 multiSolid='all' 保留 compound。
- `cad.childShapes`：非 compound 按 `solid→shell→face→wire→edge→vertex` 直接映射取子件；compound/未知按固定档位取首个非空 `getSubShapes`；仅支持默认 cumOri/cumLoc=true（显式 false 报 `CHILD_UNSUPPORTED_FLAG`）。
- `iterShapes` 是 TopoDS_Iterator 直接子件序；`getSubShapes` 是递归 MapShapes，不能混用。

## 3. 验收

- **单测/静态检查**：`npm run typecheck`、`npm run lint`、`npm run build` 通过；`npm run test:unit` **78 文件 970 测试全绿**（原 77 文件 955 + 15 CompoundFilter + 1 childShapes 回放；含新增测试）。
- **定向 roundtrip**（`out/w6-probe/rt2.json`，4/4 PASS，`fail=0, skip=0, xfail=0`）：
  - `../qq/01.FCStd`
  - `../qq/智能红外探测仪原型.FCStd`
  - `../qq/拆分目标实例.FCStd`
  - `../qq/折刀ID外观设计.FCStd`
- **FreeCAD v2 parity**：
  - 4 件定向样本（`out/w6-parity-rt2`）：**4/4 MATCH**（`qq/01.FCStd`、`qq/智能红外探测仪原型.FCStd`、`qq/拆分目标实例.FCStd`、`qq/折刀ID外观设计.FCStd`）；
  - CI 关键回归 `scripts/fcstd-parity-v2-gate.txt` 9 件（`out/w6-parity-ci9`）：**9/9 MATCH**；
  - `qq/01.FCStd` 早前单独复验 `out/w6-parity-01` 亦为 MATCH（`worst=0`）。
- **roundtrip 清单**：`scripts/roundtrip-pass.txt` 按序追加 `../qq/01.FCStd`、`../qq/拆分目标实例.FCStd`（128→130 条）；`智能红外`/`折刀` 原已在清单中。未新增 `fixtures/library/MATCH/` 分桶（qq 桶既有条目无独立编号桶）。
- **同代码 HEAD 基线 import 不升**：25 件逐产品对比见 §1，19 降 / 6 平 / **0 升**，总计 1092→812。

## 4. 残余与后续

- 语料中实际存在的 CompoundFilter 全为 `specific items` + 单整数 + 非 Invert，本次已覆盖。源码其余 `bypass` / `collision-pass` / `window-*` 分支在语料中为 0：**暂停实现与验证**——没有真实样本就无法验证这些分支的代码是否正确，按用户口径不写未经验证的代码，留待出现真实样本后再按源码补齐。
- Base 为 L3′ 的分支已按 0.58.0 `cad.childShapes` 脚本面能力直接静态翻译（静态子件表来自保存态 `.brp` 解包成员，非运行期试探）；缺资产/混合结构/子件档不一致对象继续走各自诚实 L3′ 或 baked，非 `blocked` 终态。
- 阶段 2 后续 A 类（Draft Clone/Array、Wire/Circle/Point/Rectangle、Arch 元数据）与 B 类上游 `split`/`booleanFragments`/`connect`/`bspline` 等仍按 `docs/plans/2026-12-30-import-brep-status-and-elimination-plan.md` §7.6 原门槛逐项推进。
