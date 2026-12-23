# 055（Digital_caliper）：App::Link 元件 placement 语义 + 纯容器成员消费口径

## 结论

`fixtures/library/055.FCStd`（Digital_caliper，6,858,905 B，360 对象）此前判 MISMATCH。两处转换器缺陷叠加：

1. **App::Link 元件 placement 语义错误**。FreeCAD 的 `App::Link` 元件（`ElementList` 里的 element）自带 `Placement`/`LinkPlacement`，它定义在**被链对象的局部坐标系**里：元件世界位姿 = `P_target ∘ P_el`。转换器拿到的目标资产已是「含 `P_target` 的全局几何」（资产按全局口径发射），旧实现却直接对全局资产再施 `P_el`，漏掉 `P_target` 的旋转部分。被链对象自身带旋转时整圈元件错位。
2. **纯容器成员被误当消费**。`cad.compound({members})` 的成员天然出现在 `inputsOf()` 里，main 的 root 过滤把 `inputsOf` 全部当消费；但真值 `pick_roots` 的 `PURE_CONTAINER_TYPES`（`App::Part`/`App::PartGroup`/`App::LinkGroup`）**不消费**子对象——容器成员的 Body 终端仍是独立 root。055 的 `Part001` 含 `Body010..013`，按消费处理会把这四个 Body 从 `activeBodyTerms` 删掉（真值 10 roots 变 6，少 2070.4 mm³）。

修复后重判：MATCH（worst=4.38e-6，BREP 真值通道）。

## 证据

### 1. 元件共轭变换（055 实测校准）

`Screw002` 的 Placement = 平移 `(7.9, 1.5, -10.6)` + 绕 X 轴 `-90°`；其 Link002 的一个元件 `LinkPlacement` = `(-2.6, 0, 21.3)`（含 180° 翻转）。

正确世界位姿 = `P_target ∘ P_el`；对已含 `P_target` 的全局资产需施加**共轭**变换

```
T = P_target ∘ P_el ∘ P_target⁻¹
```

数值结果：`T` = 平移 `(-2.6, 21.3, 0)`、旋转恒等。旧实现对全局资产直接施 `P_el`，得到平移 `(-2.6, 0, 21.3)`，与正确值差 `(0, +21.3, -21.3)` —— 与实测 delta 完全一致。`Link003` 同理（`el1`: `(12.5, 0, -21.4)` → `(12.5, -21.4, 0)`）。

代码：`src/placement.ts` 新增 `quatMul` / `composePlacement` / `invertPlacement`；`src/codegen.ts` 的 `resolveLinkVar` 元件分支改用共轭（目标无 Placement 时退化为恒等 `P_target`）。回归锚在 `src/placement.test.ts`（含 055 数值用例，11/11 绿）。

### 2. 纯容器消费口径

`src/feature-translate.ts` 的 `CadCall` 增 `memberConsumes?: boolean`（缺省 undefined/true = 既有语义）；仅 `App::DocumentObjectGroup`（truth InList 会消费成员）保持 true，纯容器置 false，`src/codegen.ts:2521` 的 `mainConsumed` 跳过该类 call 的 members。

### 3. 残余 NEAR 归因：真值 STEP 导出非恒等（不是转换器缺陷）

修完 1+2 后用原真值 STEP 复判只得 NEAR（worst=6.745e-5），体积差 3.2207 mm³。逐 solid 定位到 `Body005`：

| 口径 | Body005 体积 (mm³) |
|---|---|
| FreeCAD 内存 `o.Shape`（保存态 = 显示口径） | 6457.696589 |
| 同形 `exportBrep` → `Part.read` 回读 | 6457.696589（逐位一致） |
| 同形 `exportStep` → `Part.read` 回读 | **6460.944943**（+3.248，相对 5.0e-4） |

STEP 回读后 `faces/edges/verts` = 212/562/361 与内存完全相同，但 12 个面的面积发生 ~1e-5 相对变化（B-spline / SurfaceOfExtrusion 面被重参数化）。也就是说 **FreeCAD 的 `Shape.exportStep` 对这类实体不是恒等变换**，「真值 STEP」自身引入了转换期不存在的偏差，会把正确的转换器判负。

处置：真值侧增 BREP 通道——`scripts/fcstd-truth-worker.py` 支持 `FAIJS_TRUTH_BRP_OUT` 另存 `comp.exportBrep(...)`；`scripts/parity-judge-fc.py` 支持 `FAIJS_TRUTH_BRP`（优先于 `FAIJS_TRUTH_STEP`）。默认行为不变。

### 4. 判定（真值 BREP）

| 量 | truth | 候选 |
|---|---|---|
| volume (mm³) | 47747.39413102596 | 47747.42173334612（Δrel 5.78e-7） |
| area (mm²) | 80995.77251456346 | 80996.12754793112（Δrel 4.38e-6） |
| solids | 37 | 37 |
| bbox | [-84.2,-29.6,-48.5]–[220.8,22.8,29.0] | 同上（Δ≤4e-14） |

verdict=MATCH，worst=4.383356768282228e-6（面积通道）。归档自包含复跑（`fixtures/library/MATCH/055` → cliRun → judge）同为 MATCH。

> 注：候选 STEP 回读的拓扑计数（faces 2853 / edges 7627 / verts 4877）多于真值（2687 / 7299 / 4713），但测量通道（体积/面积/bbox/中心）全在 1e-5 内；solid 通道不比 counts，故判 MATCH。若后续要更严，可另立拓扑通道。

## 处置

- 转换器：`src/placement.ts`、`src/codegen.ts`、`src/feature-translate.ts`。
- 测试：`src/placement.test.ts`（compose/invert + 055 回归锚）。
- 工具：`scripts/fcstd-truth-worker.py`（可选 BREP 真值）、`scripts/parity-judge-fc.py`（可选 BREP 基准）。
- 归档迁移：`fixtures/library/MISMATCH/055` → `MATCH/055`，`mapping.csv` 的 `055.FCStd` 改判 MATCH。
- 附带：`MATCH/029` 归档用当前 codegen 重生成（`model/main.fai.js`、`product.fai.zip`、`manifest.json` 的 `modelKind`），复判 MATCH worst=3.55e-12。

## 复现命令

```powershell
npx tsx scripts/_archive-one.ts C:\my\Faicad\faijs-freecad\fixtures\library\055.FCStd out\_v055b
$env:FAIJS_TRUTH_SRC='C:\my\Faicad\faijs-freecad\fixtures\library\055.FCStd'
$env:FAIJS_TRUTH_OUT='out\_v055b\truth.step'
$env:FAIJS_TRUTH_BRP_OUT='out\_v055b\truth.brp'
& 'C:\Program Files\FreeCAD 1.1\bin\freecadcmd.exe' scripts/fcstd-truth-worker.py
npx tsx scripts/_run-archive.ts out/_v055b out/_v055b/cand.step
$env:FAIJS_TRUTH_BRP='out\_v055b\truth.brp'; $env:FAIJS_CAND_STEP='out\_v055b\cand.step'
& 'C:\Program Files\FreeCAD 1.1\bin\freecadcmd.exe' scripts/parity-judge-fc.py
python out/_h77.py    # Body005 mem/BREP/STEP 三口径体积 + 逐面面积差
```
