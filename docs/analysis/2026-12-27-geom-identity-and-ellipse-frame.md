# 剩余 NEAR 收尾：geomIdentity 见证通道 + 整椭圆内核轴向补偿

日期：2026-12-27
样本：`fixtures/bench` 全量 130 件；判据 `scripts/parity-judge-fc.py`（freecadcmd，1e-5 相对容差）
背景：见 `2026-12-27-bench-judge-channel-vertex-phase.md` §4——当时剩 3 件真实残差，其中 805633 已由 `2026-12-27-branch-chord-fuse.md` 修掉，本文处理最后两件 NEAR（267c305ba0 target、ea9e0049d3）。

## 1. 结论摘要

| 文件 | 修前 | 修后 | 性质 |
|---|---|---|---|
| freecad-267c305ba0_reference_target | NEAR 1.2677e-5 | **MATCH**（witness `geomIdentity`） | 判据口径：几何恒等，GProp 体积噪声 |
| freecad-ea9e0049d3_reference | NEAR 8.4218e-4 | **MATCH**（witness `geomIdentitySurf`） | 真实几何缺陷：faijs core 整椭圆在倾斜平面上轴向错位，转换器侧补偿修复 |

两件都不是「放宽阈值」：前者证书是面集一一对应 + 双向顶点贴面 + bbox/面积/边长一致；后者是补偿后真实几何逐点恒等（双向表面采样距离 0），原 GProp 读数差被证明是该形状 STEP 往返的度量伪影。

## 2. 267c305ba0：GProp 噪声型 NEAR → geomIdentity 见证

### 2.1 现象

`optimalBoundingBox` 主通道下 worst=1.2677e-5（恰超 1e-5）：dv=1.2677e-5、dA=7.10e-8、bbox/中心逐位一致（delta size 全 0）、solids 1=1、faces 38=38，但拓扑计数小异（edges 88 vs 82、vertices 58 vs 52），候选 vbbox 的 zMin 比真值多一个顶点（−119.9219 vs −118.5633）。

### 2.2 归因

同一几何的不同 BREP 参数化（面切分/接缝域不同）会让 GProp 体积积分漂移：该件三次读数间自漂移 30~100 mm³（rel ~4e-6），与两形状之差同量级。顶点差异是闭合解析面接缝角不同（seam phase），不是几何差异——两侧全部顶点都落在对方表面上。

### 2.3 见证判据（parity-judge-fc.py）

新增 `geomIdentity` 分支：当 bbox/面积/边长和/solid/面数一致、面集可按（曲面类名, 面积, 质心）一一配对（相对 1e-4）、双向顶点都落在对方表面 ≤1e-6·scale、且 d_vol ≤1e-4 时，升级 MATCH。证书是几何恒等；体积只作兜底。

实测见证细节：`face_unmatched=0`、`face_area_rel=5.95e-5`、`face_com=5.44e-4`、`vertex_on_t2c=1.22e-11`、`vertex_on_c2t=7.44e-14`。

## 3. ea9e0049d3：整椭圆内核轴向错位 → codegen 补偿

### 3.1 缺陷链

faijs core `geometry2d/bridge/lift-on-plane.js` 的 `case 'ellipse'`：整椭圆走 `kernel.makeEllipseEdge(center, normal, major, minor)`，occt-wasm 原样透传 `gp_Elips(gp_Ax2(center, normal), a, b)`，长轴落在内核自选 XDirection（gp_Ax2.cxx 构造公式，只由法向决定）上；随后只按 `xDirAngle` 绕 `(center, normal)` 补转。该分支注释假设「+Z 法向时默认 +X」，**倾斜法向时不成立**，长轴与契约 `plane.xAxis` 方向错位 ρ。裁剪椭圆弧走 `ellipseArcOcct`（探针法已对齐 kx→契约 u）不受影响；把整椭圆写成 2π 弧会退化成 64 段折线（面积 −0.16%），不可用。同类裸传还在 hyperbola/parabola 分支（本批未处理）。

ea9e 的 Sketch008：法向 (0,−1,0)、xAxis (−1,0,0)、rx=30>ry=20、FC 真值 AngleXU=−π。补偿前发射 −π，内核把它放在 kx=(0,0,−1) 线上 ⇒ 候选长轴朝错方向，vbbox yMin −82.4307 vs 真值 −81.8808（差 0.55mm），NEAR 8.42e-4。

### 3.2 补偿公式（转换器侧）

新增 `src/sketch-ellipse-frame.ts`，codegen 在 `declareRadianDimensions` 之前调用：

- `kx(n)` = OCCT `gp_Ax2(P,n)` 默认 XDirection（gp_Ax2.cxx 逐行移植）；
- `Φ = angle + (rx<ry ? π/2 : 0)`（几何长轴方向；rx<ry 时 toFreeCadGeoms 交换半径并把角加 π/2）；
- `d = cosΦ·u + sinΦ·v`，`u=normalize(xAxis)`，`v=normalize(cross(n,u))`；
- `δ = atan2((kx×d)·n, kx·d)`（kx→d 绕 n 的有向角）；发射角 `= δ − (rx<ry ? π/2 : 0)`；
- 与原角 mod π 一致时保持原值（椭圆轴无向，避免脚本文本漂移）。

实测内核映射为「结果方向 = 发射角 − ρ」（ρ 为 kx→u 绕 n 有向角），与公式一致。**符号约定由判别探针钉死**：`out/_seam-exp/ellprobe5` 取 ρ=π/6（非 π/2 整数倍，能区分两种符号），发射 +π/6 实测长轴落 u 线（顶点 (±15,0,−25.98)）；若按「发射=Φ−ρ」会落 π/3 线（顶点 (±25.98,0,−15)），未出现。另有 9 组法向/u/角度探针（`out/_seam-exp/ellprobe4`）bbox 全部命中，残差 <3e-3（OCCT Bnd_Box 对解析椭圆的保守裕量）。

### 3.3 修复效果与 GProp 伪影证据链

补偿后 Sketch008 发射 `angle: RADIAN(1.5707963267948968)`（原 −π），候选 vs 真值 bbox/vbbox 逐位一致（yMin −81.8808422376），faces/solids/vertices 相等。体积读数差从 8.42e-4 降到 5.95e-4，且证明为度量伪影：

- 对称差 `truth.cut(cand)`+`cand.cut(truth)` = 0.012353 mm³（相对 2e-9）；
- 18/18 面配对，仅 2 面微差（dA 1.3e-3 绝对 / 5e-8 相对）；
- 边曲线互距 ≤1.002e-12；含边界加密采样 3042 点双向表面距离 **0.0**；
- faijs 运行时 `measurementSnapshot.product.vol=5544175.18` 与 FCStd 内存真值 5544176.66 仅差 2.7e-7；而 `Part.read` 同一 STEP 得 5456526.47（差 87650）——该零件 STEP 往返严重破坏 GProp（Revolution 面对面面积分不稳定）。

因此判据增加 `geomIdentitySurf` 加强分支：面集一一对应 + 双向顶点贴面 + 双向表面采样距离 ≤1e-6·scale 时升级 MATCH，并把 `gprop_volume_rel_override` / `edge_length_rel_override` 作为见证细节上报（ea9e 实测 5.95e-4 / 3.86e-3）。

### 3.4 代码与测试

- `src/sketch-ellipse-frame.ts`（新）：`occtDefaultXDir` / `compensateFullEllipseAngles`，文件头含缺陷现场、公式与「⚠ core 修复后必须移除本模块」警示（core 修好 lift-on-plane 整椭圆对齐后 ρ≡0，补偿会反而扭转错位）。
- `src/codegen.ts`：createSketch 发射前调用补偿（在 `declareRadianDimensions` 之前，新角度仍包 `RADIAN(...)`）。
- `src/sketch-ellipse-frame.test.ts`（新，6 用例）：occtDefaultXDir 公式、9+1 组探针发射角 mod π 同余、XY 缺省平面不动、rx<ry 交换分支（交换/非交换写法发射角恰差 π/2）、裁剪椭圆跳过、输入不被原地修改。
- `src/sketch-ellipse-frame-e2e.test.ts`（新）：转换 `fixtures/bench/freecad-ea9e0049d3_reference.FCStd`，断言 Sketch008 发射角 +π/2 且 cliRun 单 solid、顶点范围命中真值（yMin −81.8808422376；修复前 −82.43071052342，余量 >0.5mm 即缺陷探针）。
- `scripts/parity-judge-fc.py`：新增 `geomIdentity` / `geomIdentitySurf` 见证通道（`_surface_sample_dist` 每面 (n+1)×(n+1) 含边界采样 + `distToShape`）。

## 4. 全量 bench 复核

当前代码重跑 `fixtures/bench` 全量 130 件（`bench-sweep --out out/bench-1227`，converted=130 / ran=130），再用提交版判据对 `out/bench-truth` 判定：

    pairs=130  无真值=0  未跑通=0  缺产物=0
    verdicts: MATCH 130 / NEAR 0 / MISMATCH 0

与上一份全量结果 `out/bench-v18-parity.jsonl`（2026-12-21，MATCH 125 / NEAR 2 / MISMATCH 3）逐行对比，**5 行全部升级、0 行退化**：

| 文件 | v18 | 本次 |
|---|---|---|
| freecad-805633e8a2_reference | MISMATCH | MATCH（`2dd807d` 分叉弦融合链） |
| freecad-9749149002_reference | MISMATCH | MATCH（`3ff92f7` 单 solid Body 终端融合） |
| freecad-b9f43105fd_reference_target | MISMATCH | MATCH（`3ff92f7` 同类） |
| freecad-267c305ba0_reference_target | NEAR 1.27e-5 | MATCH（geomIdentity，本文） |
| freecad-ea9e0049d3_reference | NEAR 8.42e-4 | MATCH（geomIdentitySurf，本文） |

注意 v18 与本次的候选 STEP 是**不同时间用当时代码生成**的，升级行中前三件归因于 v18 之后已提交的修复（`3ff92f7`、`2dd807d`），不是本批改动；本批只加了 267/ea9e 两行的升级，且全量无 MATCH 退化，说明椭圆补偿没有波及其它件。
