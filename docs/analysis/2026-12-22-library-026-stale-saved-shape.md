# 026（freaduino-uno）：真值侧陈旧保存态，候选跟随参数化布局

## 结论

`fixtures/library/026.FCStd` **文件自身不一致**：保存的 `Shape`（打开文档时 FreeCAD 显示、也是本仓 truth 口径）与对象自身的参数化定义 / 链接关系推算出的布局**不是同一套几何**。候选（faijs 转换结果）与**重算后**的状态一致，truth 与**保存态**一致，于是判 MISMATCH。这不是转换器缺陷，也说明该件的 MISMATCH 不能靠改转换器消除——除非把口径改成「以保存态为准」，那会与文件自身的设计意图相悖。

## 证据

`scripts/_recomp026.py`（freecadcmd 实测，2026-12-22）：对 `Compound007/008/009` 与 `Clone009` 先读保存态，再 `doc.recompute()` 复读。

| 对象 | 态 | 体积 mm³ | solids | bbox（XMin,YMin,ZMin → XMax,YMax,ZMax） |
|---|---|---|---|---|
| Compound007 | saved | 100.0069 | 12 | [43.730, 5.230, -1.300] → [58.970, 7.770, 9.900] |
| Compound008 | saved | 100.0069 | 12 | [43.730, 7.770, -1.300] → [58.970, 10.310, 9.900] |
| Compound009 | saved | 100.0069 | 12 | [43.730, 10.310, -1.300] → [58.970, 12.850, 9.900] |
| Clone009 | saved | 100.0069 | 12 | 同 Compound009 |
| Compound007 | recomputed | 70.3717 | 14 | [89.980, 8.600, -2.300] → [109.000, 57.700, 8.700] |
| Compound008 | recomputed | 70.3717 | 14 | [89.980, 11.140, -2.300] → [109.000, 60.240, 8.700] |
| Compound009 | recomputed | 70.3717 | 14 | [89.980, 13.680, -2.300] → [109.000, 62.780, 8.700] |
| Clone009 | recomputed | 70.3717 | 14 | 同 Compound009 |

保存态下三个 Compound 在 x≈[43.7, 59.0] 一带互相重叠堆叠；重算后被移到 x≈[90, 109] 并各自铺开。四个对象的 `PropertyPlacement` 全为空（默认单位放置），差异不来自 Placement，而来自对象内容 / 链接目标在重算后的变化 ⇒ 文件保存的是**未重算的旧 Shape**。

整体判定（`out/_v026/results.jsonl`）：

| | 体积 mm³ | solids | bbox max (x, y) |
|---|---|---|---|
| truth（保存态） | 23525.8781 | 242 | (68.88, 53.30) |
| 候选（导出 STEP） | 23436.9725 | 248 | **(109.00, 62.78)** |

候选的两个极值点与**重算后**的 Compound009 完全重合（x=109.000、y=62.780、zMin=-2.300 亦一致），即候选 = 参数化（重算）布局。

## 处置

- 不改转换器：它遵循文件内的参数化定义，且与重算结果自洽；真值侧才是「旧快照」。
- 归档保留在 `MISMATCH/`，`mapping.csv` 不动；本条视为**真值存疑（上游数据质量）**，与 051 / 078 / 079 同类（真值侧口径问题，非转换器回归）。
- 若后续能拿回库内源 STEP（`Electronics Parts/Boards/Arduino/freaduino-uno.step`，本机已不在），应以其为准复核：若 STEP 与保存态一致，则说明该 FCStd 的参数化定义本身写错了，届时再决定是否需要在转换器加「保存态优先」的取舍门。

## 复现命令

```powershell
& 'C:\Program Files\FreeCAD 1.1\bin\freecadcmd.exe' scripts/_recomp026.py   # saved vs recomputed
node -e "const j=require('./out/_v026/results.jsonl'); console.log(j.truth, j.candidate)"
```

本次为定性新增（尚未清理）：`scripts/_recomp026.py`、`scripts/_xmlprops.py`（改为环境变量注入参数）、`scripts/_step026.py`、`out/_recomp026.txt`、`out/_xml026.txt`、`out/_step026.txt`。只读实验，不影响构建，样本批次收尾时统一清理。
