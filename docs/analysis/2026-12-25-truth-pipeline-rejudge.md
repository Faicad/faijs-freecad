# §2-1 truth 口径修正：双口径复判与归档（2026-12-25）

执行 `docs/analysis/2026-12-25-current-status-and-next-steps.md` §2 工作项 1。
范围：真值流水线口径（保存态 vs recompute）、A 档两件内存基准、026/078/079 陈旧态复判。
**未改动转换器**（符合该项「属真值流水线修正」的边界）。

## 1. 结论

1. **真值工具已具备 recompute 开关，无需新增代码**：`scripts/fcstd-truth-worker.py`
   既有 `FAIJS_TRUTH_RECOMPUTE=1`（opt-in）；默认仍读打开文档后的 `o.Shape`
   （保存态即显示口径），与历史 truth 产物逐位兼容。本项不改变默认行为。
2. **A 档两件已经由第三基准 `truth-in-memory` 转 MATCH**：`scripts/p1-parity-judge.ts`
   在两条 STEP 通道都判 MISMATCH/NEAR 时，用候选 STEP 不变量对 truth.jsonl 的
   内存不变量（truth worker 的 `shape_invariants(o.Shape)`）复判，严格更优才采信并保留
   `stepVerdict`/`stepWorst` 审计字段。`瓶子造型切割`（exportStep 把 Body004 写成零高度
   实体，z 到 200 vs 内存 250）与 `曲面拆分实例`（Body004 solid 丢失，truth STEP 0 solids
   vs 内存 1）据此转 MATCH（既有记录见 `docs/analysis/2026-12-22-qq-parity.md` §2026-12-23
   第二轮；本轮 W1b 再以 vbbox 通道复核仍 MATCH）。
3. **026/078/079 在两个真值口径下均仍 MISMATCH，本项不足以使其转 MATCH**：
   候选并非"贴近保存态"或"贴近重算态"之一即可了事——026 与重算口径 bbox/vbbox 逐位
   一致但体积仍差 2.52e-3（刚超 NEAR 1e-3）；078/079 连几何量的最近口径也分别是
   3.0e-2 / 2.4e-2。三件的 FCStd 自身保存态与重算态互相矛盾（见 §3），属**上游数据
   质量**，转换器没有单一口径能同时满足；按文档「其余逐件归档」处理。

## 2. 双口径复判矩阵

判定命令：`parity-judge-fc.py`，`FAIJS_VBBOX=1`（顶点范围通道）；worst=max(d_vol,
d_area,d_size,d_center)，MATCH≤1e-5、NEAR≤1e-3。

| 件 | 真值口径 | truth 体积/solids | 候选体积/solids | worst | 主要差 |
|---|---|---|---|---|---|
| 026 | 保存态 STEP | 23525.8781 / 242 | 23436.9725 / 248 | **0.5467** (d_size) | bbox x 68.88 vs 109.00 |
| 026 | recompute STEP | 23496.2429 / 244 | 同上 | **0.0025225** (d_vol) | bbox/vbbox 逐位一致；solids 244 vs 248 |
| 078 | 保存态 STEP | 4068.6110 / 35 | 4079.5246 / 29 | **0.03006** (d_area) | bbox/vbbox 一致；面积 +3.0%，solids −6 |
| 078 | recompute STEP | 4305.2867 / 23 | 同上 | **0.052438** (d_vol) | 体积 −5.2% |
| 079 | 保存态 STEP | 5497.5904 / 35 | 5508.3092 / 29 | **0.024194** (d_area) | bbox/vbbox 一致；面积 +2.4%，solids −6 |
| 079 | recompute STEP | 5733.7891 / 23 | 同上 | **0.039325** (d_vol) | 体积 −3.9% |

候选路径：026 `out/_v026/026.step`；078 `out/_reconv-078/078.step`；079
`out/_regen079/079-assembly.step`（均为当前 HEAD 转换 + cliRun 产物）。
079 注意：`out/_p079f/out.step` 只是单 Body 探针（体积 12.57），不是整组件候选，
复判必须用 `079-assembly.step`。

## 3. 机制证据（为什么是真值侧）

### 026：保存态是被"冻住"的旧布局

`docs/analysis/2026-12-22-library-026-stale-saved-shape.md` 实测：Compound007/008/009
与 Clone009 的保存态在 x≈[43.7, 59.0] 互相重叠堆叠，`doc.recompute()` 后移到
x≈[90, 109] 并铺开（Placement 全为空，差异来自对象内容/链接目标在重算后的变化）。
候选的两个极值点与**重算后**的 Compound009 完全重合（x=109.000、y=62.780、zMin=-2.300），
本次 judge 的 bbox/vbbox 逐位一致亦确认这一点。也就是说候选遵循参数化布局，
而库内 truth STEP 是旧快照——两者不可能同时贴住。

### 078：保存态与重算态各自成立又互相矛盾

- 保存态：7 个 Group 求和 = 4068.6109 / 35 solids（`library-truth` 记录逐组吻合），
  候选 4079.5246 / 29，体积只差 0.268% 但面积 +3.0%、少 6 个 solid。
- 重算态：4305.2867 / 23；且重算链自相矛盾——Body009 的 Pocket 特征重算后体积反而
  增大（85.39→95.58，见本轮 `_tmp-fcprops.py`/`_tmp-totalstate.py` 探针），说明该
  FCStd 的特征状态本身不一致，recompute 不是可靠裁决口径。
- Body009 单体的几何是正确的：Sketch025 面积 4.329808 与 FC 一致，Revolution007
  = 13.473881 与 Pappus 手算 13.474 精确吻合（`_tmp-revvar.py`）。

### 079：同族装配文档，保存/重算两份不一致

保存态 5497.5904 / 35 vs 重算态 5733.7891 / 23；候选 5508.3092 / 29 夹在两口径之间
（距保存态 0.19% 体积、距重算态 3.9%），但 solids 与面积仍差。与 026/078 同属
「保存 Shape 与参数状态脱节」一类。

### 极阵列语义（W1a/W1c 复核，防止误回退）

本轮用干净合成文档（`scripts/_tmp-patsynth.py`：Body + AdditiveBox，Z_Axis，
Angle=360°，Occurrences=N）实测 N=2..8 全部得 **N solids、体积 N 倍、faces 6N**，
即 FreeCAD `Occurrences=N` 是**总份数（含恒等 k=0..N−1）**，Angle=360 时步距
360/N。这与 078 损坏文档重算值（85.391）巧合推出的「无相位 k=0..N−2」相反——
后者只是坏文档重算的偶然结果，不能作为语义依据。

`feature-translate.ts` 的 W1a 实现（自发原件先 `cad.place(+step)` 预置，再
`circularPattern count=occ−1`）在基体已携带原件时与该语义**并集等价**，非自发原件
保持 occ 份不变；三个自发 PolarPattern 的 AddSubShape 成员都是恰 occ−1=6 个 solid
（k=1..6）亦印证。故 W1a 正确，**不回退**；078 残差来自上述保存态/重算态矛盾，
不是极阵列回归。

## 4. 处置与后续

- `src/feature-translate.ts`、`src/codegen.ts` 不改；W1a 极阵列修复保留。
- 026/078/079 归档为**真值存疑（上游数据质量）**，`mapping.csv` 与桶归属不动；
  已在 `docs/analysis/2026-12-25-current-status-and-next-steps.md` §1.3 标注复判结果。
- 若日后拿回库内源 STEP（本机 corpus 已不在），以源 STEP 为单一裁决口径重跑；
  在拿到之前不为凑 MATCH 修改候选去迁就任一矛盾口径（红线 §4）。
- 复现命令（示例）：

```powershell
$fc='C:\Program Files\FreeCAD 1.1\bin\freecadcmd.exe'
$env:FAIJS_VBBOX='1'
$env:FAIJS_TRUTH_STEP='<saved|recomp>.step'; $env:FAIJS_CAND_STEP='<candidate>.step'
& $fc scripts\parity-judge-fc.py   # 末行 __PARITY__{...}
```
