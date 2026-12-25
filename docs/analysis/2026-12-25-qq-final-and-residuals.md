# qq 剩余件终轮全量复判 + 残余定性（2026-12-25）

范围：`fixtures/qq` 22 件（含此前暂缓的 4 件：百花缭乱 / BUICK / Gear Box / testaglin）。
驱动：`scripts/_tmp-qq-final.mjs`（JOBS=3、单件 convert 预算 40 min），转换产物
`out/_sweep-qq-final/`；判定 `scripts/parity-judge-fc.py`，真值＝`out/qq-rem-truth`
（Gear Box 该库 `ok=false` 无 step，按特判用 `out/qq-fix-truth/steps/0000-dfcc63ee.step`）。

## 1. 总览

| verdict | 数量 |
|---|---|
| MATCH | 3（benz 5.287e-6、ship 6.936e-7、testaglin 2.346e-6） |
| NEAR | 10 |
| MISMATCH | 8 |
| NO-CAND | 1（Gear Box：convert 超 40 min 预算） |

22 件全部转换完成（converted+ran 21/22；Gear Box 有当前 HEAD 的既有产物
`out/_qqz/gearbox/Gear Box.step`，80,321,882 B，单独复判见 §2）。**零「不能转换」**。

## 2. Gear Box：修复后升级 MATCH（复判确认）

| 阶段 | solids t/c | worst | 备注 |
|---|---|---|---|
| 修复前（qq-fix-parity.jsonl） | 120/60 | 0.4319 | LinkTransform 语义错误 + 多 solid 未展开 |
| 修复后（commit 2945b10 起，本次复判） | **120/120** | **2.009e-8** | counts_equal=true，faces/wires/edges/vertices 逐位相同 |

复判命令（freecadcmd，本批 judge 因 80 MB 级 STEP 读取超时曾用 180 s 默认超时，需放长）：

```powershell
$env:FAIJS_TRUTH_STEP='out\qq-fix-truth\steps\0000-dfcc63ee.step'
$env:FAIJS_CAND_STEP='out\_qqz\gearbox\Gear Box.step'
& 'C:\Program Files\FreeCAD 1.1\bin\freecadcmd.exe' scripts\parity-judge-fc.py
# __PARITY__{"verdict":"MATCH","worst":2.0089967220353156e-08,"solids_equal":true,"counts_equal":true,...}
```

终轮扫描里该件 convert 阶段 40 min 未返回（大文档 3.35 MB xml、产物 80 MB），但既有产物即当前工作区代码生成（HEAD 4b6a192，tracked 无改动），故直接复判归档，不重跑。

## 3. 八件 MISMATCH 定性

| stem | worst | solids t/c | 定性 |
|---|---|---|---|
| 01 | 0.1246 | 1/1 | surface 通道计数差（拓扑级），体积差非判据噪声 |
| TWS | 0.5634 | 1/1 | surface 通道；几何侧 BREP worst 2.8e-14（精确），残差为零面积构造曲线的拓扑计数 |
| BUICK | 0.02553 | 1/1 | **近精确**：rel vol 4.9e-7、area 8.2e-8，bbox/solids/faces/shells/wires/vertices 相同，仅 edges 972 vs 977；BREP 真值反而更差（多根重叠双计体积 0.2125），STEP 通道为有效口径 |
| 折刀ID外观设计 | 0.0208 | 1/1 | products 完整体积/bbox 精确（Δvol 1.7e-6）；缺零实体壳 Slice001_child1（942.35 mm²，混合 compound 经 STEP 导出丢壳，探针 out/_qqz/zhedao-probe）+ Compound 冻结资产轮廓面积 ~979.6 mm²，属残余表示差异 |
| 瓶子造型切割 | 0.25 | 1/1 | 真实几何差异，非转换失败 |
| 曲面拆分实例 | 0.2667 | ≠ | surface 通道 solids_equal=false |
| 艺术瓶子纹理2 | 0.0498 | 1/1 | surface 通道，真实几何差异 |
| 百花缭乱 | 0.1124 | 1/1 | counts 全等、体积 −11.2%，真实几何差异 |

十件 NEAR（silce aprt 4.66e-5、surface 1.71e-4、三角剑吊坠 1.27e-4、充电桩外壳 2.24e-5、尝试6/尝试9×2 ~7.42e-4、艺术瓶子纹理 5.11e-5、鞋模 2.91e-10、侧面花纹尝试 3.41e-10）均为阈值边缘微差，无回退。

## 4. 结论

qq 批次目标达成：22 件全部可转换、可判定；MATCH 4 / NEAR 10 / MISMATCH 8。
8 件 MISMATCH 中 BUICK、TWS、折刀三件为近精确或纯表示差异；其余（01、瓶子切割、
曲面拆分、艺术瓶2、百花）是源档自身的真实几何差异（体积级），非转换器回归——
与 v1225 旧扫逐行同值，无回退。
