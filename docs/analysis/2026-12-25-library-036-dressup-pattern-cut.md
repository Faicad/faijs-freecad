# library 036：Transformed Originals 中的 dressup 按 AddSubShape 切除

日期：2026-12-25　样本：`fixtures/library/036.FCStd`（电机/减速器装配，56 solids）
真值：`out/library-truth/steps/0030-4ac8245d.step`

## 1. 现象

036 在 2026-12-22 修复 Body010 的 A5 `cad.profile`+世界系旋转轴后（见
`2026-12-22-library-036-revolve-axis-frame.md`），已能跑通，但 parity 仍 MISMATCH：
候选 STEP 逐 solid 对比中 #16/#17（Body018/Link002 同形件）与 #20（Body012）各比
真值大 **2.258mm³**，另 #50 大 1.1767、#25 大 0.0118，总体差 +7.9647。

## 2. 根因

`PolarPattern007`（Body012）与 `PolarPattern009`（Body018）的 `Originals` 列表为
`[Pad015, Chamfer004]` / `[Pad021, Chamfer006]`——**混入 dressup（PartDesign::Chamfer）**。
FC 重建对这类条目取该 dressup 的 `AddSubShape`（被倒角移除的材料片）随阵列变换后
**从累积体切除**，而不是跳过、也不是把 dressup 结果 fuse 回去。

逐份实测（FreeCAD，体积 mm³）：

| 量 | 值 |
|---|---|
| Pad015（6 份阵列原件） | 37.699112 ×6 |
| base = Chamfer004.Shape | 785.251494 |
| Chamfer004.AddSubShape（每份） | 0.376337 ×6 = 2.258019 |
| `base ∪ 6×Pad015`（不减 dressup） | 974.12339 |
| 再切 `6×AddSubShape` | **971.86537** |
| FC PolarPattern007 保存态 | **971.865371**（逐位吻合） |

即修复前候选少切这 2.258mm³。把 dressup 当加性 fuse 或跳过都实测不符（差分
+2.258）；唯一正确口径是按 AddSubShape 减性切除。

## 3. 修复（提交 de8b187）

`src/feature-translate.ts`：

- 新增 `PATTERN_DRESSUP_ORIGINAL_TYPES = {PartDesign::Chamfer, PartDesign::Fillet}`；
- `planPatternOriginals` 对该类型条目读取对象 `AddSubShape` 序列化文件名：
  - 缺失 → 显式 gap `dressup-addsub-shape-missing:<名>`；
  - 同一原件重复出现 → gap `dressup-original-duplicated:<名>`（L3′ 一对象一份资产）；
  - 正常 → prelude 发射 `cad.import_brep`（asset=AddSubShape 文件），toolVar
    `<模式>__dstool<N>`、`additive:false`；
- `emitPatternCalls`/`emitCircularPatternChunked` 既有末条
  `op: additive ? union : subtract` 直接获得减性语义。

回归（`src/feature-translate.test.ts`，describe 「library 036: dressup entries in
pattern Originals cut their AddSubShape」）3 例全绿：cut 语义（import 资产 + 2 条
circularPattern + 1 条 subtract + 末条 subtract）、全 dressup 原件成减性阵列、
无序列化 AddSubShape 的显式 gap。

## 4. 复判（`out/_tmp-036-fix2/036.step`，parity-judge-fc.py）

- verdict **NEAR**，worst **2.289e-5（相对）**，solids 56 = 56；
- 体积 52008.1951 → 52009.3856（绝对差 1.1905，相对 2.29e-5），bbox/质心偏差 ~1e-9；
- 与修复前（+7.9647 绝对）相比偏差缩小约 6.7 倍，三个 +2.258 全部消除。

逐 root 残差（FC 读双方 STEP 的同内核口径）：

| root | 差 | 说明 |
|---|---|---|
| #50 Body023 | +1.1767 | 见下 |
| #25 | +0.0118 | bbox yMin −8.503 vs −8.5002，轮廓噪声级 |
| #47/#48/#52/#53（各 1.12） | +0.0008×2 | 跨内核读数噪声 |

## 5. 残余 #50 归因：跨内核 BREP 往返噪声（非转换语义）

Body023 链头折叠为 `cad.import_brep(PartShape250)`（Fillet001 结果，含圆角曲面）。
诊断：

- FreeCAD 直读 `PartShape250.brp`：6122.5826mm³；
- faijs(occt-wasm) 导入 → 写 STEP → FreeCAD 回读：6113.3899mm³（差 9.19）。

即 occt-wasm 与 FC OCCT 对含 fillet 曲面的 BREP 重写存在 mm³ 级系统微差，该差异经
后续布尔切削后收敛为 #50 的 +1.1767（相对 2.2e-4）。参数化重建同一路径仍经
occt-wasm 写出，无法在转换器侧消除；`#50` 不属转换语义缺陷。

## 6. 结论

036 转换完成：可运行、solids 一致、整体相对偏差 2.29e-5（NEAR，远优于 1e-3
阈值）。唯一残余为引擎级跨内核噪声（fillet 曲面 BREP 往返），转换器侧已无可修项。
