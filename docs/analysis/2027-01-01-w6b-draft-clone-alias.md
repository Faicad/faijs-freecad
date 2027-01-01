# W6b：阶段 2 A 类 — Draft Clone 新别名 `draftobjects.clone.Clone`

- 日期：2027-01-01
- 依据：`docs/plans/2026-12-30-import-brep-status-and-elimination-plan.md` §7.6 W6（阶段 2 A 类）；`docs/analysis/2026-12-30-python-proxy-usage-analysis.md` §4 A 类
- 开工基线：`b5f49554`（W6 CompoundFilter 已双远端推送），`@faicad/faijs` 0.58.0（`node_modules/@faicad/faijs/dist/index.js`）
- 范围：`src/feature-translate.ts` + `src/feature-translate.test.ts` + `scripts/roundtrip-pass.txt` + 本报告 + 计划/上批报告文档

## 1. 结论与暂停项

- **CompoundFilter 语料为 0 的其它 FilterType 分支（`bypass` / `collision-pass` / `window-*`）暂停**：没有真实样本就无法验证实现正确性，不写未验证代码；已同步写入 W6 报告与计划文档。
- **阶段 2 A 类继续**：本批补齐 Draft Clone 新旧别名中的新别名 `draftobjects.clone.Clone`（`Part::FeaturePython`，FreeCAD `draftobjects/clone.py` 的 `Clone`；源码末尾 `_Clone = Clone` 表明新旧别名同一实现）。旧别名 `Draft._Clone` 已有 P1-2 翻译，新别名此前落入 python-opaque。

**实测收益（同代码 HEAD `b5f49554` + faijs 0.58.0，fresh census，10 个含 `draftobjects.clone.Clone` 的产品）：**

| 指标 | HEAD 基线 | 本批 | 变化 |
|---|---:|---:|---:|
| `cad.import_brep` 调用总数 | 372 | 356 | **-16** |
| `cad.clone` 调用总数 | 55 | 77 | +22 |
| 逐产品 import 下降 / 持平 / 上升 | — | 4 / 6 / 0 | 无回退 |
| 转换失败产品 | 0 | 0 | — |

- 基线数据：`out/w6-probe/clone-base.json` / `.md`（独立 `git worktree` HEAD `b5f49554` + 共享 `node_modules` 0.58.0）
- 本批数据：`out/w6-probe/clone-new.json` / `.md`
- 语料扫描（`out/tmp-proxy-probe.mjs --all`）：`draftobjects.clone.Clone` 共 **139 对象 / 10 产品**；保存态 Shape `.brp` 均存在；`Fuse=false` 139/139；`ForceCompound` 未设置 139/139；`Objects` 单对象 138、空对象 1；旧别名 `Draft._Clone` 共 130 对象 / 26 产品。

### 逐产品对比（`cad.import_brep` 调用数）

| 产品 | HEAD | 本批 | Δ | 备注 |
|---|---:|---:|---:|---|
| library2/001.FCStd | 49 | 47 | -2 | `cad.clone` 17→19 |
| library2/005.FCStd | 123 | 114 | -9 | `cad.clone` 20→33 |
| library2/008.FCStd | 28 | 24 | -4 | `cad.clone` 15→19 |
| qq/TWS.FCStd | 11 | 10 | -1 | `cad.clone` 3→4 |
| qq/bwbpt10-b.FCStd | 2 | 2 | 0 | 克隆为 2D 路径，由 Draft 2D 重建处理 |
| qq/demo.FCStd | 21 | 21 | 0 | 1 个 Clone 进入参数化，未改变 import 总数 |
| qq/百花缭乱.FCStd | 116 | 116 | 0 | 克隆基座/依赖未解析，保持诚实 L3′ |
| qq/群文件齿轮.FCStd | 4 | 4 | 0 | Clone 的 Objects 为空，保持诚实 L3′ |
| qq/鞋模.FCStd | 2 | 2 | 0 | 1 个 Clone 进入参数化，未改变 import 总数 |
| qq/齿轮.FCStd | 16 | 16 | 0 | Clone 的 BaseFeature 变量不可解析，保持诚实 L3′ |

## 2. 实现

- `src/feature-translate.ts`：Draft Clone 分支的代理识别从仅旧别名 `class='_Clone'`（`module` 缺省或 `'Draft'`）扩展为同时识别新别名 `module='draftobjects.clone'` + `class='Clone'`；两者共用既有静态发射 `cad.place(base, basePl⁻¹)` → `cad.scale(..., Scale)` → `cad.clone(...)`，克隆自身 Placement 由 codegen M8.3 施加，转换期等价门认证失败仍回退自身 L3′ shape-asset。仍不支持多对象合并（`Fuse=true`/`ForceCompound`）与多对象分派，保持 fail-closed 走既有 shape-asset 路线，不做运行期试探或静默丢对象。
- `src/feature-translate.test.ts`：新增 `draftobjects.clone.Clone` 新别名单测（与旧别名一致发射单条 `cad.clone`）。

## 3. 验收

- 单测：`npx vitest run src/feature-translate.test.ts -t "P1-2"`：**5/5 通过**（含新增新别名用例）；`npm run test:unit`：**78 文件 971 测试全绿**（970+1）；`npm run typecheck`、`npm run lint`、`npm run build` 通过。
- CI 关键回归 v2 parity（`scripts/fcstd-parity-v2-gate.txt` 9 件）：**9/9 MATCH**（`out/w6-parity-ci9b`）。
- 真实样本（新 MATCH）：`qq/TWS.FCStd`
  - roundtrip：`out/w6-probe/tws-rt.json`，`total=1, pass=1, fail=0, skip=0, xfail=0`
  - FreeCAD v2 parity：`out/w6-parity-tws`，**1/1 MATCH**
  - 同代码 HEAD 基线 import：**11→10**（不升，下降）
- `scripts/roundtrip-pass.txt`：按序追加 `../qq/TWS.FCStd`（130→131）。
- 其余 9 个含新别名产品：逐产品 fresh census 0 失败、0 import 上升；其中 `qq/demo`、`qq/鞋模` 有 1 个 Clone 已参数化，`qq/齿轮` 等因基座变量/空对象未解析保持 L3′（非 block 终态）。

## 4. 后续

- 阶段 2 A 类继续项：Draft Array 语料剩余缺口（保存态资产的阵列按既有策略保持真值导入，无保存态阵列走参数化）、Draft Wire/Circle/Point/Rectangle 剩余重建缺口、`BasicShapes.Shapes.TubeFeature`、Arch 元数据/辅助面（`ArchMaterial` 无 Shape 已不消耗导入；`ArchSectionPlane` 的辅助面需先厘清根集合语义）。
- 阶段 2 B 类（上游 op）：faijs 0.58.0 已有 `cad.split` / `cad.interpolateCurve` / `cad.nurbsCurve` 等表面，但 BOPTools `FeatureSlice` 的 split+退化碎片保序、`booleanFragments`、`FeatureConnect` 仍需按原门槛核实语义/输出子件序后再接线；未核实前不硬编码特判。
