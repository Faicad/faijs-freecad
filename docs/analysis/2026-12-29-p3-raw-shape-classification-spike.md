# P3 raw `Part::Feature` 只读分类 spike 结果（2026-12-29）

> 范围：严格归档基线 `out/fcstd-parity-v2-full2/object-scan.json`（468 件产品）中，`type === 'Part::Feature'` 且 `level === 'L3-prime'`、`reason` 以 `shape-asset` 开头的对象。
> 复现：`npx tsx scripts/p3-raw-shape-classification-spike.ts --out out/p3-raw-spike`。
> 产物（本地 scratch，不入库）：`out/p3-raw-spike/p3-raw-spike.json`、`out/p3-raw-spike/p3-raw-spike.rows.tsv`。
> 说明：本 spike 只做只读分类，不修改任何翻译器、不改变转换结果；默认走纯 BREP 拓扑/曲面/曲线/包围盒快速路径，不调用重量级 `analyzePartFeatureBrp`（`--analyze` 为可选且默认限制 `brpBytes <= 300000`）。

## 1. 总量与口径

- 扫描对象：**511 / 511 ok**，覆盖 **74 件产品**；无失败、无未分类对象。
- 尺度：511 个对象 `scaleClass` 全部为 `mm`。
- “容差感知平面性”判据：`minDim <= 1e-4 + 1e-5 * extentMax`（用于识别厚度在 FreeCAD/BREP 容差量级的退化薄片/平面线框，原始 `minDim/extentMax` 保留在 rows 中可供复核）。
- 候选桶（`candidate`）按设计优先级给出，不是最终翻译器等级；同一产品可能有多个候选桶，因此各桶产品数相加大于 74。

### 1.1 拓扑类型（按对象 / 产品）

| 顶层类型 | 对象数 | 产品数 |
|---|---:|---:|
| `solid` | 138 | 46 |
| `compound` | 171 | 42 |
| `face` | 59 | 16 |
| `edge` | 108 | 8 |
| `wire` | 28 | 5 |
| `shell` | 7 | 3 |

### 1.2 曲面解析性（按对象 / 产品）

| 曲面构成 | 对象数 | 产品数 | 含义 |
|---|---:|---:|---|
| `all-analytic` | 127 | 32 | 全部面为 plane / cylinder / cone / sphere / torus 等解析曲面 |
| `mixed` | 131 | 29 | 解析面 + bspline / 自由曲面混合 |
| `no-analytic` | 88 | 25 | 无解析面（以 bspline / revolution / extrusion 等为主） |
| `faces:none` | 165 | 23 | 无面对象（wire / edge） |

### 1.3 拓扑复杂度（TShapes 数，按对象 / 产品）

| TShapes | 对象数 | 产品数 |
|---|---:|---:|
| `<= 20` | 192 | 30 |
| `21–100` | 83 | 37 |
| `101–400` | 85 | 33 |
| `> 400` | 151 | 26 |

## 2. 候选 tier 清单（按单 tier 可覆盖产品数降序）

“关联产品 import 总调用”是把该 tier 覆盖产品与 `out/fcstd-parity-v2-full2/script-census-archives.json` join 后得到的当前产品级 `importBrepCalls` 总和，属于**上界参考**（同一产品的其他对象也有 import 调用），用于判断优先级，不等价于该 tier 单独可消减的调用数。

| 候选 tier | 判据摘要 | 对象数 | 产品数 | 关联产品 import 总调用（上界） |
|---|---|---:|---:|---:|
| **T-E** solid mostly spline/freeform | 实体面以 bspline 为主 | 41 | 26 | 909 |
| **T-N** wire with spline edges | 无面，边曲线含 bspline/bezier；其中容差感知平面 **101 / 12 产品**，非平面 46 / 15 产品 | 147 | 23 | 760 |
| **T-C** single-solid fully analytic | 单实体，全部面为 plane+quadrics，含 cylinder/torus/cone/sphere | 87 | 23 | 336 |
| **T-D** solid mostly analytic + spline faces | 实体，解析面占多但有 bspline 面 | 42 | 17 | 451 |
| **T-M** freeform face / compound of faces | 无 solid 的面/复合面；其中平面 **18 / 9 产品**，非平面 39 / 10 产品 | 57 | 16 | 792 |
| **T-A** multi-solid decomposition/boolean assembly | 一个对象内含多个 solid；按子体统计全部为 plane / 全解析 / 解析+非解析混合 / 纯非解析 | 90 | 13 | 281 |
| **T-O** wire/edge-only | 仅圆/直线边或线框；平面 16 / 4 产品，非平面 2 / 1 产品 | 18 | 4 | 408 |
| **T-B** all-plane solid (>8 faces) | 全平面且面数 > 8 的多面体 | 6 | 4 | 24 |
| **T-K** planar face / compound planar faces | 平面面/复合平面面；平面判据 15 / 3 产品 | 16 | 3 | 315 |
| **T-I** bspline/freeform shell | 自由曲面壳 | 5 | 2 | 16 |
| **T-H** analytic shell (planes+quadrics) | 解析壳 | 1 | 1 | 13 |
| **R** retain-L3 tessellated/mesh-like | 三角面为主 | 1 | 1 | 7 |

> 注：`T-A` 的“关联产品 import 总调用”里 `library/092`、`library/093` 各 58，`library2/068` 51；`T-N` 覆盖 `qq/keys` 183、`qq/buick022` 104、`qq/benz` 81、`library2/068` 51、`library/015` 45 等高调用产品；`T-C` 覆盖 `library/029` 67 等。各 tier 产品集合有重叠，不能直接相加。

### 2.1 高权重产品（P3 口径内对象数 × 当前 import 调用）

| 产品 | import 调用 | P3 对象数 | 主要候选桶 |
|---|---:|---:|---|
| `qq/keys` | 183 | 57 | T-N（28 平面）、T-M、T-K、T-O |
| `qq/devsurface` | 135 | 3 | T-E / T-M（其中 T-M 有平面面） |
| `qq/buick022` | 104 | 21 | T-N（12 平面）、T-M、T-O |
| `qq/benz` | 81 | 20 | T-N（10 平面）、T-M、T-K、T-O |
| `qq/devre` | 77 | 5 | T-E / T-M |
| `library/029` | 67 | 3 | T-C（3 个全解析单实体） |
| `library/092` | 58 | 58 | T-A（多实体，36 个多实体对象；子体以解析/平面为主） |
| `library/093` | 58 | 58 | T-A（同上） |
| `library2/068` | 51 | 23 | T-A + T-N 平面线框 |
| `library/015` | 45 | 16 | T-N（16 个平面 bspline wire） |
| `qq/testaglin` | 40 | 19 | T-O / T-N / T-M |
| `qq/doorsurface` | 35 | 7 | T-N / T-M / T-E |
| `qq/NewMI` | 34 | 11 | T-N（5 平面） |
| `qq/智能红外探测仪原型` | 34 | 10 | T-N/T-M |
| `qq/Klle造型原型设计` | 31 | 7 | T-A（含纯非解析子体）+ T-N |

## 3. 分桶解读与可行性判断

### 3.1 T-N / T-O：平面曲线与线框（最高性价比，建议第一落地）

- T-N 147 对象中，**101 个（12 产品）满足容差感知平面判据**；代表性产品 `library/015`（16 个 `path4264/path4266/...` 类 bspline 平面 wire）、`qq/keys`（28 个平面 wire）、`qq/buick022`（12）、`qq/benz`（10）、`library2/068`（9）、`qq/龙骨扫掠`/`龙骨扫掠2版（非svg）`（各 7）。
- T-O 的 16 个平面对象覆盖 4 个产品（`qq/benz`、`qq/buick022`、`qq/keys`、`qq/testaglin`），都是 circle/line 边或线框。
- 与 T-O 平面合并后：**117 个对象 / 13 件产品 / 关联产品 import 上界 624**（产品：`library/015`、`library2/014`、`library2/068`、`library2/069`、`qq/NewMI`、`qq/benz`、`qq/buick022`、`qq/doorsurface`、`qq/keys`、`qq/ship`、`qq/testaglin`、`qq/龙骨扫掠`、`qq/龙骨扫掠2版（非svg）`）。
- 曲线类型以 bspline/bezier/circle/line 为主；可走 **L2 解析重建**：静态读出平面线框的曲线参数/控制点，发射 `cad.sketchOnPlane` 开放轮廓/线框（或按 faijs 现有 line/circle/bspline/bezier 构造 API 发射 wire），替换 raw `Part::Feature` wire 的 `import_brep`。P1-7 已经能以 wire 基座构造 `faceFromWire` + Extrusion，因此先把 wire 参数化可直接消掉这批 `import_brep`，并保持下游 Extrusion 参数化。
- 风险点：需静态判定草图/线框的闭合、共面性、轮廓顺序与方向，并与保存态 `.brp` 逐边几何签名对齐；非平面 46/15 产品中的 3D bspline wire 不在首批，保持 L3′。
- **实施修订（2026-12-29，P3-1 落地后）**：实际落地的 `wire` tier 只接受 `top === 'wire'` 或「仅由 wire 构成且无 loose edge 的 compound」；裸 `edge` / edge-only compound（T-O 全部 18 个对象，`top === 'edge'`）不进入该 tier。原因：faijs `sketchOnPlane(..., as:'wire')` 对单条边只能返回 `wires=1` 的 wire，无法保持源 edge-only 拓扑（同核 gate `topologyEqual=false`），且 `to-fcstd` 尚无独立 edge/circleArc/nurbsCurve 根发射分支。§3.1 中“117 对象/13 产品”的合并上界按 wire/compound-of-wires 实际可覆盖子集计，edge-only 先行保留旧 gap/L3′（可作后续独立 edge tier）；`qq/keys` 的 `Slice002_child*`/`Connect*` 已确认回退 gap，不再误发 wire。

### 3.2 T-A：多实体 / 布尔组合件（第二落地）

- 90 对象 / 13 产品，子体构成（按对象内 solid 子体计数归类）：

| 子体构成类别 | 对象数 | 产品数 | 典型产品 |
|---|---:|---:|---|
| 全部子体为平面或解析曲面（无混合/无自由曲面） | 16 个对象（9 产品）；全 T-A 均干净的产品 5 件 | 5 完全干净 + 4 局部干净 | 子体总计：`allPlane` 52、`allAnalytic` 160；`library/019`、`library/028`、`library2/018`、`library2/044`、`library2/053` 为全解析产品；`library/092`/`093` 各 4 个对象、`library/030`、`library2/030` 各 1 个对象为干净对象 |
| 解析 + 非解析混合子体 | 64 个对象含 `mixed=1` 子体 | 2（`library/092`/`093`） | 可先重建解析子体，非解析子体维持 L3′ 局部导入（需验证 compound 混合发射） |
| 纯非解析子体 | 2 个对象 | 2（`qq/Klle造型原型设计`、`qq/瓶子切割2`） | 暂不碰 |

- `library/092`、`library/093` 各有 58 次 import 调用，但对象是重复模式的 Part__Feature 阵列结果，适合作为多实体分解模板验证样本；`library2/068`（51 次 import）包含 `Common001001..Common004` 多实体混合，可作为混合子体验证样本。
- 预期路径：按 solid 子体拆分 → 每个子体匹配已有 L1/L2 tier（如全解析子体识别 primitives/boolean 组合、全平面子体按平面重建）→ `cad.union`/`cad.subtract`/`cad.compound` 重放 → `certifyEmission` 同核证书 + FreeCAD v2 parity。全解析 5 件可先做样板；`library/092/093` 可从“全部子体为解析或平面”的 8 个对象切入。

### 3.3 T-C：单实体全解析（产品数高，但算法难度高，排后续）

- 87 对象 / 23 产品，面类型总量：plane 3077、cylinder 2090、torus 159、cone 155、sphere 28；边曲线：line 9668、circle 4952、bspline 188、hyperbola 188、ellipse 30。代表产品 `library/029`（3 对象 / 67 imports）、`library/016`（13）、`library/092/093`、`library/019` 等。
- 虽然没有自由曲面，但它们是任意布尔/特征历史的最终单实体，缺少特征历史；需要从解析面集反推 primitive/CSG 树或做解析面焊合。属于“价值高但算法重”的 tier，建议在平面线框与多实体分解之后单独立项，不要作为首批。

### 3.4 T-D / T-E / T-M：含 bspline/自由曲面的实体与面（高难度，保持后置）

- T-E（41/26）与 T-D（42/17）覆盖最多产品，但面以 bspline/revolution/extrusion 为主，同核等价门目前对跨内核敏感曲面（bspline）要求 `structural-witness` 级别证据；需要上游曲面构造能力（loft/sweep/fillSurface/nurbs）与逐面几何恒等证明，不是 raw 重建的首批目标。
- T-M（57/16）有 18 个对象（9 产品）在容差平面判据下是平面的，可作为后续 `fillSurface`/平面曲线重建候选；其余 39 个自由曲面对象覆盖 `qq/benz/buick022/devsurface/doorsurface/keys/...`，难度高。
- T-I/T-H/R（共 7 对象 / 4 产品）量小且有自由曲面/网格退化，建议明确保留 L3′，不投入分类器预算。

## 4. 优先级建议（按“单 tier 覆盖产品数 + import 权重 + 静态可实现性”）

1. **P3-1：平面 wire L2 重建（T-N/T-O 中的 top wire 与 compound-of-wires）**
   - 已落地范围：仅 `wire` / compound-of-wires；T-O 的 edge-only 对象因 faijs/回环拓扑不可等价暂不纳入（§3.1 实施修订）。
   - 静态语义清晰、复用 P1-7 wire-extrusion 与 `cad.sketchOnPlane(as:'wire')`；已验证 `library/015`、`library2/014`、`library2/069` 样板（详见 `docs/analysis/2026-12-29-p3-1-planar-wire-rebuild.md`）；`qq/keys` 的 edge-only 对象回退 gap。
   - 验收：每个样本 import 调用下降或不变、产品不升高；roundtrip PASS；FreeCAD v2 parity MATCH；新 MATCH 立即写入 `scripts/roundtrip-pass.txt`。
2. **P3-2：T-A 多实体分解（先全解析 5 件，再 `library/092/093`、`library2/068` 混合子体）**
   - 90 对象 / 13 产品 / 关联 import 上界 281；与 P3-1 共享平面/解析子体重建器，能作为后续 P2 布尔链和 P3 T-C 的前置技术块。
3. **P3-3：T-C 单实体全解析 CSG/解析焊合（单独立项，规模大）**
   - 87 对象 / 23 产品 / 关联 import 上界 336；需要新的解析面组合搜索与唯一性证明，短期不承诺覆盖率。
4. **P3-4：T-E/T-D/T-M 自由曲面与 T-B/T-K/T-I/T-H/R 长尾**
   - 依赖 faijs 曲面构造 + 跨内核 `structural-witness` 能力；T-M 的平面子集（9 产品）可在 P3-1 平面曲线能力稳定后顺带评估。
5. **保留**：`R`（`qq/RE-TOP::Ryzen_ITX_Top_005`）与纯非解析多实体明确记 L3′ 内在保留，不设新 tier。

> 上述优先级只决定 P3 raw tier 的实现顺序；**P2 的 dressup/拓扑大改仍按用户要求等待静态子边 / edge lineage 能力落地后再铺开**，不与 P3-1 抢跑。