# library 剩余 MISMATCH 的 BREP 真值复验（050 / 072 / 026 / 051 / 078 / 079）

日期：2026-12-23　范围：`fixtures/library` 桶内全部非 MATCH 件 + 两个原 NEAR 迁入件
工具：`scripts/fcstd-truth-worker.py`（新增 `FAIJS_TRUTH_BRP_OUT`）、`scripts/parity-judge-fc.py`（新增 `FAIJS_TRUTH_BRP` 优先）

## 1. 为什么换 BREP 真值通道

`exportStep` 对含 B-spline / 挤出面的实体**不是恒等变换**：055 `Body005` 内存体积 6457.696589，导出 STEP 后回读 6460.944943（rel 5.0e-4），而 faces/edges/verts 计数不变；同一形 `exportBrep` 回读逐位一致。也就是说「真值 STEP」本身会把正确的转换器判成 NEAR/MISMATCH。本次给 truth-worker 增加可选 BREP 输出（记录 `brp.path`），judge 增加 `FAIJS_TRUTH_BRP`（存在时优先于 `FAIJS_TRUTH_STEP`）。

新真值与旧真值在六件上**逐位一致**（同一次 FreeCAD 打开、同一对象口径，只是序列化通道不同）：

| stem | truth.jsonl volume | BREP 真值 volume | roots |
|---|---|---|---|
| 050 | 475519369.776731 | 475519369.776731 | 1 |
| 072 | 165.585175 | 165.585175 | 1 |
| 026 | 23525.878123 | 23525.878123 | 4 |
| 051 | 104303089.366302 | 104303089.366302 | 1 |
| 078 | 4068.610850 | 4068.610850 | 7 |
| 079 | 5497.590262 | 5497.590262 | 7 |

## 2. 复验判定

候选 STEP 统一用 `_rejudge-all.py` 的 `out/_rejudge-<stem>.step`（归档自包含复跑产物）。

| stem | 原桶 / mapping | STEP 真值（FreeCAD-only） | **BREP 真值（FreeCAD）** | occt 第二通道 | 处置 |
|---|---|---|---|---|---|
| 050 | MATCH | NEAR 2.179e-5 | **MATCH 2.862e-6**（11/11 solids） | MATCH 1.10e-9（11/11） | 维持 MATCH |
| 072 | MATCH | NEAR 5.885e-5 | NEAR 5.009e-5（1/1） | MATCH 8.58e-9（1/1） | 维持 MATCH（dual-channel） |
| 026 | MISMATCH | MISMATCH | **MISMATCH 0.5467**（242 vs 248 solids） | — | 维持 MISMATCH（真值陈旧保存态） |
| 051 | MISMATCH | MISMATCH 4.28e-3 | **NEAR 1.322e-4**（13/13 solids） | NEAR 2.966e-5（13/13，bbox 全同） | **迁 NEAR** |
| 078 | MISMATCH | MISMATCH 0.265 | **MISMATCH 0.2650**（35 vs 22 solids） | — | 维持 MISMATCH（真值陈旧态） |
| 079 | MISMATCH | MISMATCH 0.943 | **MISMATCH 0.9429**（35 vs 22 solids） | — | 维持 MISMATCH（真值陈旧态） |

要点：050/072 的原 MATCH 不是假象——BREP/occt 通道分别给出 2.9e-6 / 1.1e-9 与 5.0e-5 / 8.6e-9，说明此前 FreeCAD-only 的 NEAR 全来自 STEP 读取/写出失真。026/078/079 在更干净的真值通道下判定与旧结论逐位一致，确认真值侧归因。051 两个通道一致给 NEAR（FreeCAD-BREP 1.32e-4、occt 2.97e-5），都不足 MATCH 的 1e-5，且两通道的 truth/candidate 读数各自相差 4e-5~6e-5（reader 差异），说明残差是真实但很小的 B 样条壳体近似，而非单侧读取失真。

## 3. 051 残余差异定位（Square_round_transition_duct）

BREP 真值下 13/13 solids 全等、整体 bbox 一致（dSize≤1.1e-8），差异集中在 6 个 solid（每 3 个一组克隆）：

| solid 组 | truth vol | candidate vol | dv | rel |
|---|---|---|---|---|
| 大过渡壳 ×3（idx 6/8/9） | 11213745.6708 | 11209034.7318 | −4710.94 | −4.20e-4 |
| 另一组壳 ×3（idx 3/7/10） | 696729.4998 | 696844.8373 | +115.34 | +1.66e-4 |
| 其余 7 个 solid | 逐位一致 | 逐位一致 | 0 | 0 |

合计 −13786.8 mm³，即整体 worst=1.322e-4。三条独立路径证明这是**STEP 序列化近似**而非转换器几何错误（沿用 `2026-12-22-library-051-step-reader-bspline.md` §2）：

| 路径 | volume |
|---|---|
| FCStd 内嵌源 `.brp` 直读（FreeCAD） | 11213745.6708 |
| FreeCAD `exportStep` → 回读 | 11209087.826 |
| faijs `import_brep` → cliRun 导 STEP → FreeCAD 回读 | 11209034.732 |

源 `.brp` 与文档对象 Shape 一致；任何 STEP 往返都会损失约 4.7e3 mm³（B 样条面近似），faijs 的候选与 FreeCAD 自身往返值仅差 53 mm³（4.7e-6）。因此候选几何忠实，NEAR 残差由「候选必须经 STEP 表达」造成，判 **NEAR**（≤1e-3）而非 MATCH；不谎报达标。若后续需要进一步压缩，方向是 faijs STEP 写出的 B 样条域/阶数保持，而不是改转换器几何。

## 4. 处置

- `fixtures/library/MISMATCH/051` → `NEAR/051`（`git mv`）；`mapping.csv` 第 6 列 `MISMATCH` → `NEAR`。
- 026 / 078 / 079 维持 MISMATCH，归因见 `2026-12-22-library-026-stale-saved-shape.md`、`2026-12-22-library-reversed-fix.md` §3；036 维持 MISMATCH（装配根建模缺口，见 `2026-12-22-library-036-revolve-axis-frame.md` §6）；020 待 A/B 类修复（见 `2026-12-22-library-020-compound-no-structure.md`）。
- 桶现状：MATCH 78 / NEAR 1 / MISMATCH 5。

## 5. 复现命令

```powershell
$env:FAIJS_TRUTH_SRC='C:\my\Faicad\faijs-freecad\fixtures\library\051.FCStd'
$env:FAIJS_TRUTH_OUT='C:\my\Faicad\faijs-freecad\out\brp-truth\051.step'
$env:FAIJS_TRUTH_BRP_OUT='C:\my\Faicad\faijs-freecad\out\brp-truth\051.brp'
& 'C:\Program Files\FreeCAD 1.1\bin\freecadcmd.exe' scripts\fcstd-truth-worker.py
$env:FAIJS_TRUTH_BRP='C:\my\Faicad\faijs-freecad\out\brp-truth\051.brp'
$env:FAIJS_CAND_STEP='C:\my\Faicad\faijs-freecad\out\_rejudge-051.step'
& 'C:\Program Files\FreeCAD 1.1\bin\freecadcmd.exe' scripts\parity-judge-fc.py
& 'C:\Program Files\FreeCAD 1.1\bin\freecadcmd.exe' scripts\_h051sol.py   # 逐 solid 对照
```
