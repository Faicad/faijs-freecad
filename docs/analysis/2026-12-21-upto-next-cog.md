# upTo:"next" 判据对齐 CadQuery / FreeCAD（轮廓 COG 单线行进）

## 1. 问题

`fixtures/bench` v17 基线 9 件 MISMATCH 中有 4 件（bcbf_target +7.31%、ba7b +11.29%、
ea59 +2.71%、65b5 +0.93%）都含 `upTo:"next"` 口袋，且全部表现为**候选体积偏大**——
即终止面解算得比 FreeCAD 浅，口袋切少了料（见 `docs/analysis/2026-12-21-bench-parity.md` §6）。

## 2. 业界口径取证

两条独立实现链，语义一致：**用穿过草图截面形心的一条无限直线与支撑体求交，
取沿方向首个/末个被切割的平面。**

- CadQuery：`cq.py:3030 extrude(until)` → `_extrude.getFacesList` =
  `findSolid().facesIntersectedByLine(face.Center(), eDir, direction=...)`；
  `shapes.py:1467 facesIntersectedByLine` = `gce_MakeLin` + `BRepIntCurveSurface_Inter`
  + 方向过滤 + 按距离排序。
- FreeCAD：`Part::Feature::findAllFacesCutBy`（PartFeature.cpp:2144-2191）对
  **整个草图轮廓**做 `BRepGProp::SurfaceProperties` 取 COG，`gce_MakeLin(cog, dir)`，
  再用 `BRepIntCurveSurface_Inter` 收集**全部**交面并按到 COG 的距离平方排序；
  `ProfileBased::getUpToFace`（FeatureSketchBased.cpp）取 `it_near`（UpToFirst）。

关键：**种子是「轮廓的面积加权 COG」，不是逐面心、也不是逐边采样**。

## 3. 为什么这条规则恰好修掉 ba7b

ba7b 的 `Extrude6_cut` 截面 Sketch006 在 x=124 平面内有**两条不相交闭合 wire**
（上钳口 z∈[24,75]、下钳口 z∈[-55,-4]，y∈[18,140]），两钳口面积近似相等 ⇒
COG 落在 z≈10、y≈79 的**空隙**里。该点沿 -x 方向材料贯穿整段
（truth 移除料两件各 vol 175890.6954、bbox 均 x∈[-124,124]），所以真值工具必须
贯通到 x=-124（长 248）。

旧实现按「面心投影 min-t」选面：候选里有近端入口倒角（t≈3.6）等 cap-like 面，
min-t 直接选中它 ⇒ 工具只到 x≈105.17，切少 320341 mm³。逐面心/逐边射线同样会
撞上近端特征。只有 COG 单线穿过两件之间的空隙，直达远端盖（t=248）。

## 4. 实现（faijs core）

- L1 引擎契约新增可选能力 `castRays(shape, rays, tolerance?)`（occt 原生
  `castRays` 透传，`direction` 长度即射线长度）；`surfaceCenterOfMass` /
  `getSurfaceArea` 已在契约面内。brepkit/smlib 不实现 ⇒ 调用方 feature-detect。
- `api/up-to.ts`：
  - `profileSeed()`：轮廓各面按**面积加权**求表面 COG；
  - `walkRayCrossings()`：从种子出发沿方向**行进枚举**所有交面（`castRays` 只报
    首穿，故每穿过一面就把起点前移一个 `advanceEps` 重启射线，等价于
    `BRepIntCurveSurface_Inter` 的全交面枚举）；
  - `resolveNextFacePlane()`：候选仍为 cap-like 面（|cos|≥0.5）且沿方向在前方；
    取**行进中第一个命中的候选面**；跳过距离≈0 的入口面。无 castRays /
    无命中时回退到既有 min-t 规则（行为不劣化）。
- `clipByUpToPlane` 把 `source`（拉伸用截面）作为 `ctx.profile` 传入，
  因此 `cad.extrude(..., { upTo: "next" })` 自动走 COG 口径。

回归锚：`packages/core/test/api/up-to.test.ts` 新增用例——双叶截面（COG 在 x=0）
+ 侧台阶（更近的 cap 面在 x=-15，COG 线永不经过）：期望 next 走到主体远端
z=0；对照组（`profile: undefined`）仍取更近的 z=190，证明该用例确实咬住旧的
min-t 失效模式。

## 5. 验证（全量 bench 复跑）

`scripts/bench-sweep.ts --dir fixtures/bench --out out/bench-v18 --jobs 6`：
converted=130 ran=130；judge（同 v17 判据 / truth=`out/bench-truth`）：

| | v17 | v18 |
|---|---|---|
| MATCH | 118 | **125** |
| NEAR | 3 | 2 |
| MISMATCH | 9 | **3** |

逐行 diff：**零退化**（没有任何一行 verdict 变差）。升级 7 件：

| rel | v17 → v18 | worst |
|---|---|---|
| ba7b2958b8 | MISMATCH → MATCH | 5.25e-13（dvol 1.3e-13） |
| bcbf814b12…_target | MISMATCH → MATCH | 1.30e-6 |
| ea59801f26 | MISMATCH → MATCH | 4.64e-9 |
| 65b5cf6dcd | MISMATCH → MATCH | 8.40e-9 |
| 066c381c7c | MISMATCH → MATCH | 1.80e-8 |
| 5d04abdda7 | MISMATCH → MATCH | 6.73e-8 |
| d35fc31114 | NEAR → MATCH | 3.60e-15 |

其中 066c/5d04/d35fc 此前未归入 upTo 问题桶，本次一并转 MATCH。

剩余 5 件非 MATCH 与 v17 相同、性质不变：267c（NEAR，真实微差）、ea9e（NEAR）、
9749（分裂+缺料）、b9f4（过盈+独立小片）、8056（共面贴齐未融合，KNOWN-GAP）。

ba7b 单件实测（variant-run + freecadcmd 回读）：候选 `Extrude6` 体积
1687960.906055 vs truth 1687960.906055（dv −4.9e-8），solids 1=1。

## 6. 归档

按「已判定产物必须入库」铁律，v18 判定后已把上述 7 件从旧档位迁入
`fixtures/bench/MATCH/`（ Move-Item 整目录、内容逐字节不变），三档计数由
118/3/9 变为 **125/2/3**。faijs core 侧提交：`bc2d27ae fix(core): upTo next
改为轮廓 COG 单线行进判据（对齐 CadQuery/FreeCAD）`。全量 core vitest：
6167 passed，唯一失败 `svg-to-solid.test.ts` logo111 pinned-volume 为例行
300 s 超时（单独重跑 91.6 s 通过），与本改动无关。
