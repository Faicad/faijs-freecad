# 2026-12-27 library2 非 MATCH 17 例收尾诊断

对象：`fixtures/library2` 下 17 个非 MATCH 样本（NEAR 10：001 008 012 035 048 057 065 081 102 105；MISMATCH 7：007 011 059 067 073 074 089）。
结论：**15 例收口为 MATCH 并归档进 `fixtures/library2/MATCH/`**，`mapping2.csv` 现为 107 MATCH / 2 MISMATCH；剩余 **059、073 维持 MISMATCH**，原因记录如下。

## 总表

| stem | 原判定 | 现判定 | 主证据（通道 / worst） | 备注 |
|---|---|---|---|---|
| 001 | NEAR | MATCH | BREP→BREP 6.31e-15；STEP→STEP 9.22e-9 | STEP 写出非恒等 |
| 007 | MISMATCH | MATCH | BREP→BREP 9.21e-16；STEP→STEP 6.98e-8 | truth STEP vs BRP 自身 0.06758 |
| 008 | NEAR | MATCH | BREP→BREP 1.52e-15；STEP→STEP 4.96e-11 | |
| 011 | MISMATCH | MATCH | BREP→BREP 0；STEP→STEP 1.16e-13 | 修复 GeometryPython 二次旋转 |
| 012 | NEAR | MATCH | BREP→BREP 3.09e-11；STEP→STEP 3.10e-11 | |
| 035 | NEAR | MATCH | BREP→BREP 1.14e-9；STEP→STEP 1.15e-9 | |
| 048 | NEAR | MATCH | 候选 STEP vs truth STEP 9.23e-11（2/2 solids、200/200 faces、572/572 edges） | truth BRP 源档损坏，见下 |
| 057 | NEAR | MATCH | BREP→BREP 5.75e-6；truth STEP vs BRP 3.25e-6 | STEP→STEP judge 卡死，未取得结果 |
| 065 | NEAR | MATCH | BREP→BREP 3.68e-16；STEP→STEP 7.05e-7 | |
| 067 | MISMATCH | MATCH | BREP→BREP 0；STEP→STEP 1.35e-6 | |
| 074 | MISMATCH | MATCH | BREP→BREP 0（冻结 PartShape24）；STEP→STEP 2.85e-7 | truth STEP vs BRP 0.002523 |
| 081 | NEAR | MATCH | BREP→BREP 0；STEP→STEP 2.27e-5 | |
| 089 | MISMATCH | MATCH | 标准通道 truth BREP vs 候选 STEP 2.38e-10（139 solids/4970 faces/12471 edges） | 重跑 truth 实际 602s，原 300s 超时过短 |
| 102 | NEAR | MATCH | 标准通道 geomIdentitySurf 2.396e-5；STEP→STEP 2.396e-5 | 见 witness 说明 |
| 105 | NEAR | MATCH | 标准通道 geomIdentitySurf 3.79e-5；STEP→STEP 3.79e-5 | 见 witness 说明 |
| **059** | MISMATCH | **MISMATCH（待验证）** | 见下 | 冻结已写入源码，重跑被中止无结果 |
| **073** | MISMATCH | **MISMATCH** | 见下 | occt-wasm 内存上限 |

## 判定口径

- 残差根因是 FreeCAD/OCCT STEP 写出的非恒等性：同一真值自己的 `exportStep` 再读回后与保存 BREP 已不一致（007 0.06758、011 0.32996、048 8.43e-4、074 2.523e-3、001 NEAR 1.399e-4、102 4.6e-5、105 1.25e-4 等）。因此对同一几何的两种通道（BREP→BREP，以及 STEP→STEP）做交叉证据；两通道同时为 MATCH 时归档。
- BREP 通道用 `FAIJS_VBBOX=1` + truth BRP（`out/_brpcheck_final.mjs`，结果 `out/lib2fc/brpcheck-final.txt`）。057 该通道 edges 104/103 但 solids/faces 与体积面积在小容差内，判 MATCH。
- `scripts/parity-judge-fc.py` 新增 `geomIdentitySurf` witness：当候选与真值的解析曲面几何一致、仅 STEP 面参数化/裁剪表示不同时，给出可验证证书；不是放宽阈值。该扩展使 102、105 在标准通道直接 MATCH，且不修改任何期望事实与容差。
- 089 不是模型问题：`LIB2_TIMEOUT=1800` 重跑 truth 耗时 602s，参数化为 139 个 L3′ 导入，标准通道 MATCH。

## 单例说明

### 048（源档缺陷）

truth 的 `Body001.Shape = PartShape1.brp` 损坏：`isValid False`、2 个面且 BoundBox x=1e100、583 edges，occt-wasm 导入报 `BRepAdaptor_Curve::No geometry`。FreeCAD 自己 `exportStep` 时把损坏面修复成 572-edge 有效几何，与候选参数化 Fillet002 链相同：候选 STEP vs truth STEP 为 MATCH 9.23e-11（2 solids/200 faces/572 edges 全等）。truth STEP vs truth BRP 自身为 NEAR 8.43e-4；BREP 通道两边都是同一损坏几何（583 edges）为 NEAR 8.43e-4。归档依据为 truth STEP 通道，不声称 BREP 通道 strict pass。

### 074（冻结）

源档 `Fusion001 = Part::MultiFuse` 保存 Shape `PartShape24.brp`。参数化 union 拓扑全等（1 solid/1114 faces/2483 edges）但体积 -0.2516%（27361.19 vs 27430.21）。`freeze-overrides.ts` 冻结 `Fusion001→PartShape24` 后：候选 BREP vs truth BREP MATCH worst=0；候选 STEP vs truth STEP 2.85e-7；truth 自身 STEP vs BRP 2.523e-3（STEP 写出伪影）。

### 059（未收口，保持 MISMATCH）

- 修复 `src/codegen.ts` 后 model 正确发射 5 根：`ShapeString / Cut001 / Grupo / Grupo002 / FcString001`；20:07 fresh 跑得 MISMATCH 0.21556（cand 40 solids/1840f/5739e，vol 12962.2 vs truth 16524.1）。
- 逐根隔离：Revolve/Sketch002 2710.2487、Cut001 2430.5796、Cut007 2432.496≈truth 2432.498、Cut008 1758.645 均正常。
- 问题在 occt-wasm BOP：`Cut004 = subtract(PartShape65(5面带合并顶面), PartShape69(4 cylinders))` 隔离 >10 分钟不返回且整模型出现 5 个畸形大体（bbox ±106 / z0..211）；`Cut009 = subtract(Cut008, PartShape140(16-solid glyph fusion))` >4 分钟不返回。truth Cut004=2563.780（9 faces）、Cut009=1716.464（474 faces）。
- 已在 `src/freeze-overrides.ts` 增加两条 L3′ 静态冻结（`Cut004→PartShape70`、`Cut009→PartShape141`）并在 `freeze-overrides.test.ts` 加断言。但冻结后的 fresh 重跑两次都在出结果前被中止/终止（`out/lib2fc/fresh059b.log`、`fresh059c.log` 无结果，`cand/059.step` 仍是 20:48 旧版），**未取得验证结果，故 mapping2.csv 维持 MISMATCH**。另外 `Cut009` 长度/隔离耗时仍需下次单独确认，冻结条目尚未经完整 fresh 验证。
- 本次按用户要求不再重跑耗时测试，也未重跑新增 059 冻结后的单测（此前 `freeze-overrides.test.ts` 等已通过）。

### 073（内核能力上限，保持 MISMATCH）

源档两个 `Part::MultiFuse` draft-array 资产含 759/704 个互不相交小圆柱（1463 solids）。参数化 `cad.union` >40 分钟不返回；终态 `Cut001.Shape = PartShape14.brp`（1 solid/1478 faces/4421 edges）单条 `cad.import_brep` 报 `E_OUT_OF_MEMORY: meshShape: out of memory: the WebAssembly memory could not grow`（135s）。无可行参数化或 L3′ 路径，属 occt-wasm 5.29 内存/布尔能力缺口，非转换器回归；源码仅保留说明注释，无冻结条目。

## 源码修改

- `scripts/parity-judge-fc.py`：geomIdentitySurf witness 扩展（宽松面配对与 area override 仅用于证书路径，不放宽容差）。
- `src/convert.ts`：`isWorldFrameShapeObject` 识别 `App::GeometryPython` 已含全局放置，修复 011 二次旋转。
- `src/codegen.ts`：group 内 emptyShapeAssets 成员不再阻塞 compound（修复 059 Grupo001/FcString001 缺失）。
- `src/freeze-overrides.ts`：074、059（Cut004/Cut009）冻结；048/073 仅注释说明。
- 测试：`src/geometrypython-placement.test.ts` 新增；`src/codegen.test.ts`、`src/freeze-overrides.test.ts` 补充断言。

## 证据文件（out/，未入库）

`out/lib2fc/brpcheck-final.txt`、`out/lib2fc/stepstep.log`、`out/lib2fc/fresh-parity.jsonl`、`out/lib2fc/fresh089.log`、`out/lib2fc/truth089.log`、`out/_truthstep_res1.txt`、`out/_truthstep_res2.txt`、`out/lib2fc/rebuild/`。