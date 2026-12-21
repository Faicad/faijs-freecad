# faijs → FCStd 进度总结与下一阶段任务

日期：2026-12-21 ｜ 计划基线：`48da2bd`（`main`）｜ 本轮收尾基线：`f6ba0fb` + 本轮修复提交

相关方案：[2026-12-20-faijs-to-fcstd-native-occt-plan.md](./2026-12-20-faijs-to-fcstd-native-occt-plan.md)（v6 / S-A 定稿）

---

## 1. 总体结论

- **方案与必做阶段已收口**：Phase 0 / 1 / 2 / 4 完成；Phase 3 完成 `import_step`，其余可选项按现有策略处理。
- **运行时零 FreeCAD 依赖已满足**：转换器纯 TS/JS，不启动 `freecadcmd`、不调用 FreeCAD Python API、不要求安装 add-on/Mod、不生成或执行 FCStd 内嵌 Python、不做未映射 op 的 BREP 冻结兜底。
- **S-A 处置词表固定**：`native` / `composed` / `rebuilt` / `computed` / `imported` / `gap`（外加 `datum` / `non-modeling`）；`scripted` / `frozen` / `baked` 及 `--allow-frozen` 均已废除。
- **P0 全量语料验收完成**：`fixtures/library` 93 个 FCStd 全部有明确状态，无无报告中断。结果：consistent 29 / gap 4 / fcstd-convert-failed 40 / to-fcstd-failed 4 / verify-failed 8 / run-timeout 8。
- **P1 前 16 个语料结论已收口**：前 16 个最终 8/16 consistent（001–004、007–010）；009 已修复；011/013/015 及 014/016 按铁律保留显式 gap 并记录永久/上游原因。原文档“前 16 个 10/16 consistent”不再准确，已按本轮最终报告更正。
- **测试与验证**：`to-fcstd.test.ts` 共 106 项；整跑 **106/106 通过**（188.85s，无超时）。feature-translate/codegen/sketch-contour 共 228/228 通过；eslint、编码检查、`tsc --noEmit`、build 通过。

---

## 2. 当前代码现状

### 2.1 转换管线

| 模块/文件 | 现状 |
| --- | --- |
| `src/to-fcstd/frontend.ts` | Node 端 TS 转译 `@faicad/faijs` DTS + JS emit；常量求值已支持 `DEGREE` / `DEGREE(x)` 与 `RADIAN` / `RADIAN(x)` |
| `src/to-fcstd/modules.ts` | **新增**：静态打包本地相对 import（解析命名 import、按依赖顺序内联、同名相同声明去重、冲突/缺失显式 `E_IMPORT`）；供 FCStd→faijs 拆出的 `main.fai.js` + `Body.fai.js` 多模块容器使用 |
| `src/to-fcstd/rehearse.ts` | faijs 内核执行脚本，产出形状 BREP/精确体积/OCCT 包围盒/合法性等事实；`ShapeFacts.invalid` 标记含 solid 的无效形状 |
| `src/to-fcstd/plan.ts` | 静态映射表 → FcModel（nodes + ledger + gap）；支持 `createSketch({as:'face'\|'wire'})`、arc `direction` 与有符号 `sweepAngle`、`import_step`、`REGISTERED_COMPUTED_CALLEES`；基本体 `box/cylinder/cone/sphere` 支持对象形、位置形与 named 形式，对象形 `pnt` 锚点写入 `Placement`（0.52 已移除旧 `at`/`center` 对象键）；`wedge` 按 faijs 0.52 双输入解析 `angleRad`（弧度）/`angleDeg`（度，互斥），旧 `angle` 字段显式拒绝 |
| `src/to-fcstd/convert.ts` | zip 打包、确定性 UUID/时间戳、Shape 缓存、`App::VarSet` 表达式提升、`Part::PropertyFilletEdges` 二进制成员、静态门禁；支持 `modules` 选项并在入口 `bundleLocalModules`；`place` 原生父形状恢复 Shape 缓存，局部化 BREP 含非零内部 Locations 时降级为不写 Shape 缓存并记 note `shape-cache-omitted:localized-brep-has-locations`；`projectionUnsafe` 草图保留求解轮廓、不写 `sketchInputs`，走 A5 死轮廓 `cad.profile` 回退 |
| `src/to-fcstd/verify.ts` | 仅 dev：`freecadcmd` 打开/touch/recompute 逐对象比对 volume/bbox；bbox 使用 `optimalBoundingBox(False)` 与纯几何口径一致 |
| `src/to-fcstd/schema.ts` | 模板 schema 校验 + FreeCAD 1.1.4 枚举白名单（`templates/enums.generated.ts`） |
| `src/to-fcstd/selfcheck.ts` | 纯 TS 静态自检，不依赖 `child_process`；`verify.ts` 仅保留 dev FreeCAD 部分 |
| `src/to-fcstd/coverage.ts` | 唯一覆盖率公式：按 `statementId` 去重，`datum`/`non-modeling` 不计入，`native+composed` 计原生 |
| `src/to-fcstd/cli.ts` | 单文件/批量、`--params`、`--report`、`--assets`（支持 `.step/.stp`）、`--out-dir`、`--lift-body`、`--verify-freecad`；已删除 `--allow-frozen`；报告含每 op 覆盖率与重算一致率 |
| `src/to-fcstd/lift.ts` / `xml.ts` | `PartDesign::Body` 提升、`Document.xml` / `GuiDocument.xml` 发射；确定性时间戳 |
| `scripts/to-fcstd-roundtrip.mjs` | 从 zip `model/*.fai.js`（除 main）收集本地模块并以 `modules` 传入 `convertFaijsToFcstd`；支持 `--offset`/`--limit` 分片写 report |

### 2.2 源转换侧（FCStd → faijs）

| 文件 | 现状 |
| --- | --- |
| `src/codegen.ts` | 角度默认按弧度；支持 `openSketchNames` 与 `Part::Extrusion` 开放 profile 回退 `shape-asset`；G1-open 分支补齐 `openSketchNames.add(name)`（此前遗漏使开放草图被 Extrusion 当闭合面消费） |
| `src/feature-translate.ts` | `translateObject` 接收 `openSketchNames`；`Part::Extrusion` 在 Base 缺失或可证开放且有冻结 Shape 时输出 `shape-asset`，否则显式 gap（`extrusion-open-profile` / `extrusion-missing-base`） |
| `src/convert.ts` | `projectionUnsafe` 分支不再把 verdict 降 L2 并删除 contours，改为保留求解轮廓、不写 `sketchInputs`，走 A5 死轮廓回退；其余 sketch 判定按原静态规则 |

### 2.3 近期已落地的关键修复

- 016 相关：`contoursToCanonicalGeoms` 正确应用 `centerStartEndArc.direction` 与有符号扫角；`shapeMetrics` 优先使用 OCCT 精确体积与 `BRepBndLib` 包围盒；新增 CW 圆孔草图 FreeCAD 重算测试。
- 无效形状门禁：`rehearse` 标记含 solid 的 `BRepCheck` 无效结果，`convert.ts` 转为显式 `invalid-shape:<var>` gap，杜绝 occt-wasm 退化布尔结果被写成 Shape 缓存发货。
- 010 相关：开放草图 `Sketcher::SketchObject` 支持 `as:'wire'`；带冻结 Shape 的开放 `Part::Extrusion` 不再强行走 `cad.extrude`，改为 `shape-asset`，010 roundtrip 恢复 consistent。
- 001/002/007/012 多模块容器：`src/to-fcstd/modules.ts` 静态展开本地相对 import；原本 `E_IMPORT: module import is not a registered library: ./Body.fai.js` 的容器恢复可转换（001 恢复 consistent；012 源转换后可转换但 FreeCAD 校验因源 Sketch004/Pocket002 无效仍 verify-failed）。
- 026 对象形基本体：`cad.box({...})` / `cad.cylinder({...})` 此前在 to-fcstd 只支持位置参数导致 `expected-number:radius`；现同时支持对象形/位置形/named，并把 `at`/`pnt`/`center` 映射到 `Placement`，026 恢复 consistent；新增测试覆盖。
- 009：根因定位在 `src/codegen.ts` G1-open 分支漏 `openSketchNames.add(name)`；已补，009 单独验证恢复 consistent。
- 005/006 `place` 缓存：移除 Shape 缓存会使 `Part__Mirroring*__place` 在 FreeCAD 重算时无 shape；恢复原生父形状的 place 缓存，并对带非零 Locations 的局部化 BREP 降级不写缓存（记显式 note），避免 to-fcstd 崩溃。005/006 最终仍 verify-failed：源 Sketch 在 FreeCAD touch+recompute 本身 invalid（原有缓存掩盖），已如实记残差。
- 014 投影草图分支：保留求解轮廓走 A5 回退，不静默删格；按 roundtrip 口径仍保留显式 gap 原因。
- 角度契约对齐（faijs 0.52 升级）：`@faicad/faijs` peer/dev 升至 `^0.52.0`，默认弧度 + `DEGREE(x)`/`RADIAN(x)` 调用形式；`codegen.ts`、`emit-rehearsal.ts`、p2r4a/c 脚本不再发射已退役的 `n * RADIAN`，改为 `RADIAN(n)`；`feature-translate.ts` / `codegen.ts` 基本体参数由旧 `at` 迁移为 `pnt`；`to-fcstd.test.ts` 的 `wedge` 改 `angleRad`/`angleDeg` 双输入并覆盖位置形，装配关节改 `minRad`/`maxRad`/`valueRad` + `drive: DEGREE(90)`；`plan.ts` 解析 `angleRad`/`angleDeg` 互斥并显式拒绝旧 `angle`；补充旧字段负向测试。

### 2.4 已登记的显式 gap（尚未补齐）

| op | 原因/现状 |
| --- | --- |
| `setFaceColor` / `setFaceMaterial` | `appearance-face-color-unsupported`：需要 FreeCAD `App::PropertyMaterialList` + 独立二进制附件，尚未实现；对象级 `setColor`/`setOpacity`/`setAppearance`/`setMaterial` 已实现 |
| `text` | 参考对拍未过：字形离散口径不同（体积 23.9885 vs FreeCAD ShapeString 挤出 23.9637），按规则保持显式 gap，不运行时调用 `ShapeString` |
| `fromMesh` | 需要 `@faicad/faijs-mesh` 的 `cad_mesh` 命名空间，当前运行时无该能力 → `fromMesh-requires-cad-mesh` |
| `halfSpace` | 虚拟操作数路径尚未实现；作为布尔工具需按对侧 bbox 生成有限 `Part::Box` 并记 `approximation: halfSpace-bbox-bounded`，独立输出保持 gap |
| `approximatePoints` / `interpolateWithTangents` | 参考对拍未过（逼近/切向参数化口径不一致），已移出 computed 登记 |
| `removeHolesFromFace` | 参考对拍未过：faijs 内核面积 300 vs FreeCAD `removeInternalWires` 400，已移出 computed 登记 |
| `fai_split` / `splitByPlane` | 双输出与当前单输出 computed 载体不匹配，已移出登记并显式 gap |

### 2.5 已评估保留现状的项

- `fromMesh`、`text`、`screw` 螺纹/头型（光杆已升级 native `Part::Cylinder`）、`svgExtrude`/`dxfExtrude`（保留已对拍 computed）、`PartDesign::Hole` 全规格（现有 `Part::Cylinder` + `Part::Cut` composed 与 computed 兜底等价性足够）。
- `compile` 等 computed op 的载体现状：`Part::Feature` + Shape 缓存 + notes（`op-level-computed:<op>`、`op-algorithm:faijs-kernel`、`snapshot-no-link`、`source-statement:<id>`）；全部 `REGISTERED_COMPUTED_CALLEES` 已通过 dev 参考宏对拍。

---

## 3. 语料 roundtrip 现状（全量 93/93）

脚本：`scripts/to-fcstd-roundtrip.mjs`（默认语料 `fixtures/library`，93 个 FCStd；必须基于已 build 的 `dist` 运行）。报告在 `out/roundtrip-final/`（由 5 个批次报告覆盖前 40 个 + 53 个单文件报告覆盖 047–101 中其余文件；8 个单文件超过 150s 预算记为 `run-timeout`，其余阶段崩溃/错误均有显式状态）。

| 状态 | 数量 | 文件 |
| --- | --- | --- |
| `consistent` | 29 | 001–004、007–010、017、026–029、040、042–044、046、049、052、059、060、072、074、075、077、085、095、096 |
| 显式 `gap`（faijs→FCStd 阶段） | 4 | 016（`subtract invalid-shape`）、039/098（`compound unresolved-ref:Body_out[0].members`）、065（`subtract unresolved-ref:assembly/Cut`） |
| `fcstd-convert-failed`（FCStd→faijs 源转换拒绝） | 40 | 见下方原因分布 |
| `to-fcstd-failed`（faijs 预演阶段失败） | 4 | 033、053、054、057（均 `E_FILLET_RADIUS_TOO_LARGE`） |
| `verify-failed`（FreeCAD 重算不一致/无有效 shape） | 8 | 005、006、012、035、048、051、056、066 |
| `run-timeout`（单文件 150s 预算未完成） | 8 | 050、063、064、083、092、093、097、099 |

`fcstd-convert-failed` 40 个原因分布：

| 原因 | 数量 |
| --- | --- |
| `fillet-edge-lineage-unresolvable` | 14 |
| `chamfer-edge-lineage-unresolvable` | 13 |
| `chamfer-on-subtractive-base` | 4 |
| `sketch-projected-no-closed-loop` | 4（014、020、032、086） |
| `sketch-open-chain-broken` | 2（047、101） |
| `chamfer-missing-base` | 1 |
| `multifuse-missing-dependency` | 1 |
| `pad-support-base-untranslated` | 1 |

前 16 个语料最终结果（修正旧记录）：

| 范围 | 结果 |
| --- | --- |
| 001–008 | 6/8 consistent（001–004、007、008）；005/006 verify-failed |
| 009–016 | 2/8 consistent（009、010）；012 verify-failed；011/013/014/015 源转换拒绝；016 显式 gap |
| 汇总 | **8/16 consistent** |

前 16 个未通过残差定位：

| 语料 | 阶段/状态 | 原因与结论 |
| --- | --- | --- |
| 005 | `verify-failed` | `Part__Mirroring010__place` 无有效 shape；源 Sketch158 在 FreeCAD touch+recompute 本身 invalid，原有缓存曾掩盖；保留显式 verify-failed 残差 |
| 006 | `verify-failed` | `Part__Mirroring__place` 无有效 shape；同上 |
| 011 | `fcstd-convert-failed` | Body-less PartDesign 累积链，frozen shape 带 92 条单步重放无法生成的边；永久 gap |
| 012 | `verify-failed` | Sketch004 / Pocket002 invalid；源冻结依赖在 FreeCAD 重算无效；保留残差 |
| 013 | `fcstd-convert-failed` | loose-chain `Part::Fillet` 是 cumulative intermediate node，G3-2e 不可重放；永久 gap |
| 014 | `fcstd-convert-failed` | `sketch-projected-no-closed-loop`；保留显式 gap |
| 015 | `fcstd-convert-failed` | frozen edge 1 degenerate（vertex count 1）；永久 gap |
| 016 | 显式 `gap` | `invalid-shape:Part__Feature009__pcut_1`；上游 faijs occt-wasm 共面布尔退化，按静态门禁不发货，继续跟踪上游 |

已知遗留（不在本轮 P1 范围，后续按需）：8 个 `run-timeout` 需定位性能热点（050 2.05MB/27 objects 等，单文件 150s 未完成，旧批次也卡在 050）；source `gap` 中 039/098 `Body_out[0].members` 引用与 065 assembly/Cut 引用可进一步评估静态映射；4 个 `to-fcstd-failed` 均为 fillet 半径过大导致 OCCT 失败。

---

## 4. 验证与工作区状态

- 计划基线：`48da2bd`；本轮收尾在 `f6ba0fb` 基础上提交（含本文档与代码同提交），推送到 `gitcode`。
- 工作区历史排查脚本 `scripts/p2r4d-recon.ts`、`scripts/p2r4d-recon2.ts`、`scripts/p2r4d-recon3.ts` 仍保持未跟踪、不提交。
- 本轮验证：
  - `eslint src`、`node scripts/check-file-encoding.mjs`、`node node_modules/typescript/bin/tsc --noEmit` 通过；
  - `to-fcstd.test.ts` 全量 **106/106 pass**（188.85s，无超时；含新增 6 项对象形基本体/本地模块打包/place 缓存/wedge 双输入/旧关节字段拒绝测试）；
  - `feature-translate.test.ts` + `codegen.test.ts` + `sketch-contour.test.ts` 共 228/228 pass；
  - `sketch-open-wire.test.ts` + `sketch-loop-topology.test.ts` 16/16 通过；
  - 全量语料 roundtrip 93/93 有明确状态（报告见 `out/roundtrip-final/`：`all-results.json`、`all-residuals.json`、各 `batch-*.json` / `single-*.json`）；faijs 0.52 升级后抽样复核 001/009/026 均 consistent。
- 未运行整条 CI（遵循单步跑规则）。

---

## 5. 接下来的工作任务

### P0：全量语料验收（已完成）

1. **分批跑完 93 个 `fixtures/library` 语料 roundtrip** — 完成：前 40 个按 8 个/批，其余逐文件 150s 预算落盘；93/93 有状态，汇总见 §3。
2. **修复 `to-fcstd.test.ts` 整跑超时问题** — 完成：整跑 106/106 通过（188.85s），无超时。

### P1：清理前 16 个语料的高价值残差（已完成结论）

3. **009/011/013/014/015 定位与处理**
   - 009 `sketch-open-chain-broken`：修复 `src/codegen.ts` G1-open 分支遗漏 `openSketchNames.add(name)`；009 恢复 consistent。
   - 011 `chamfer-edge-lineage-unresolvable`（Body-less PartDesign 累积链）：属于静态无法重建的单步边 lineage 边界，永久显式 gap，不冻结 BREP。
   - 013 `fillet-edge-lineage-unresolvable`（loose-chain cumulative intermediate node）：G3-2e 不可重放，永久显式 gap。
   - 014 `sketch-projected-no-closed-loop`：projectionUnsafe 分支保留求解轮廓走 A5 回退，但本轮 roundtrip 仍按源转换拒绝记显式 gap，不静默降级；保留原因 `sketch-projected-no-closed-loop: projected solve produced no closed contour (runtime E_SKETCHC_NO_CONTOUR)`。
   - 015 `fillet-edge-lineage-unresolvable`（frozen edge degenerate，vertex count 1）：退化边无法生成合法参数化边 lineage，永久显式 gap。
4. **016 occt-wasm 布尔退化** — 跟踪中：转换器继续用 `invalid-shape` 静态门禁拦截，不绕过、不运行时调用 FreeCAD、不冻结 BREP。

### P2：按需补齐剩余显式 gap

5. `setFaceColor` / `setFaceMaterial`（面级外观二进制附件）——若需要面级着色则实现。
6. `halfSpace` 虚拟有限操作数（`Part::Box` 近似 + 账本标注 `halfSpace-bbox-bounded`）。
7. `fromMesh`（接入 `@faicad/faijs-mesh` 的 `cad_mesh` 能力后转为 JS 侧 computed）。
8. `text`、`approximatePoints`、`interpolateWithTangents`、`removeHolesFromFace`——先判断是否需要调整 faijs 内核口径以通过参考对拍；不通过则继续显式 gap。
9. `fai_split` / `splitByPlane`——如需支持双输出，需要扩展单输出 computed 载体模型。

### P3：可选优化与收尾

10. `svgExtrude`/`dxfExtrude` 升级原生 Sketch + Extrusion；`screw` 螺纹 Helix+Sweep；`PartDesign::Hole` 全规格（均评估为风险大于收益，非必需）。
11. 统一角度输出写法（`n * RADIAN` → `RADIAN(x)` 或裸弧度）——非必需，会影响生成脚本字节和 golden hash，需单独评审。
12. 处理 8 个 `run-timeout` 单文件性能热点与 039/098/065 的 unresolved-ref，定位是否可静态修补；每完成一项，同步更新本进度文档与方案文档，并与对应代码放在同一提交；push 前 `git pull --rebase gitcode main`。

---

## 6. 不可违反的边界

- 运行时禁止依赖 FreeCAD、禁止调用 `freecadcmd`/FreeCAD Python API、禁止要求安装 add-on/Mod、禁止 FCStd 内嵌 Python、禁止未映射 op 的 BREP 冻结。
- 每个结果必须在发射代码运行前由静态判定决定；判不了就显式 `gap`，不做运行期尝试/修补。
- computed 仅允许 `REGISTERED_COMPUTED_CALLEES` 登记 op 且必须有 Shape 缓存与完整 notes；未登记 op 一律 gap。
- 开发期 `freecadcmd` 只用于模板/参考宏/验证；不得成为转换运行时的一部分。