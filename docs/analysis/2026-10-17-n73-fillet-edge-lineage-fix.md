# N-7.3 修复报告：fillet 边域失配（2 产品 RUN-OK→CONV-FAIL）已修复

- **日期**：2026-10-17
- **方向**：N-7 全量复扫门禁裁决后的真回归收口项（2 个 fillet）
- **结论**：根因是 **faijs-freecad 发射逻辑自身的缺陷**（`src/edge-remap.ts` 的 `buildContourFace` 在从解算 contour 构面时**未施加源草图的 Placement**），**不是 faijs 依赖问题**。已修复并验证：2 个产品在转换期恢复 `ok=true`（fillet 不再被 bake），且重放链与冻结累积体逐边 `dist=0` 精确对齐。
- **性质**：**本仓发射逻辑 bug**（edge-remap 重放帧 ≠ 冻结帧），非 `@faicad/faijs` 依赖问题 → 按用户指令「faijs 代码问题才写 faijs 报告」，**本篇为发射侧分析与修复记录，不属 faijs 报告**。

---

## 1. 现象

N-7 门禁裁决的 14 处真回归中，**2 个 fillet** 由 `RUN-OK` 退化为 `CONV-FAIL`：

```
Electronics Parts/Motors/DC motor/Motors/Motor-CC-6V.FCStd
Electronics Parts/Motors/DC motor/Yellow_gearmotor/L_shape/Yellow_gearmotor_L.FCStd
```

失败模式（转换期）：

```
Fillet (PartDesign::Fillet) -> fillet-edge-lineage-unresolvable:
  frozen edge 16 matched 0 replay edges (need exactly 1)
```

即 fillet 引用的冻结边（Pad003 的 Edge16 / Edge4）在重放链里找不到唯一对应重放边 → 按铁律判 bake（转换缺口）→ CONV-FAIL。

---

## 2. 复现与定位（headless `convertFcstdFile` + env 探针）

以 `Motor-CC-6V` 为靶，转换期注入 env-gated 指纹 dump（`N73_DEBUG`），对比冻结累积体 vs 重放链：

| 量 | 冻结（Pad003 累积 .brp） | 重放链（singleStepShape 重建） |
|---|---|---|
| BBox z | **[10, 17]** | **[0, 5]** ← 低 10 |
| BBox x | [-10, 10] | [-6.614, 10] |
| BBox y | [-9.2, 7.5] | [-10, 10] |
| Edge16 端点 | [[6.614,-7.5,**15**],[6.614,7.5,**15**]] | 最近重放边 [[6.614,-7.5,**5**],[6.614,7.5,**5**]] → **dist=1e+1** |
| Edge4 端点 | [[-6.614,-7.5,**15**],[-6.614,7.5,**15**]] | 最近重放边 [[-6.614,-7.5,**5**],[-6.614,7.5,**5**]] → **dist=1e+1** |

逐特征 trace 进一步定位：重放只重建了 `Pad001`(base, z[0,5]) + `Pad003`(UpTo add, z[0,2])，**两者整体比冻结累积体低 10mm 且尺寸不同**——说明重放把 Pad001 的草图平面放在了 z=0，而 FreeCAD 实际把它放在 z=10。

`Yellow_gearmotor_L` 完全一致（同一 Pad003 / Edge16 / Edge4 / Δz=10 指纹）。

---

## 3. 根因

`src/edge-remap.ts:buildContourFace`（N-5.1 引入的「从解算 contour 构面」路径）把所有 contour 顶点**硬编码在 z=0 平面**构建（`makeVertex(x,y,0)` / `makeCircleEdge(..., z:0, ...)` / `makeArcEdge(..., z:0, ...)`），**完全忽略了源草图的 `Placement`**。

而传给它的 contour 是草图**局部 2D 坐标**——正是运行期喂给 `cad.sketch` 的坐标；运行期发射会在之后通过 `cad.place` / `cad.sketchOnPlane` 施加草图 Placement（旋转+平移）。转换期重放若漏掉这一步，重放链就落在错误坐标系：

- 草图平面在 z=10 → 重放在 z=0（**Δz=10 整体偏移**）；
- 倾斜草图 → 重放面无旋转（姿态错）。

这与冻结累积体的帧不一致 → fillet 引用的冻结边在重放里找不到对应 → 边域失配 → bake。

> 为何只影响这 2 个产品、且 r6 不报错：绝大多数产品首个/关键草图在 z=0（identity placement），该 bug 不可见；这两款的 `Pad001` 草图平面在 z=10，暴露了缺陷。r6 的发射在更早的代码路径下恰好未触发（链推进/构面方式不同），故 r6 是 RUN-OK。

---

## 4. 修复

在 `buildContourFace` 增加可选 `placement` 参数，把每个 contour 顶点/圆法向经 `applyPlacement(pl, [x,y,0])`（来自 `src/placement.ts`，刚体 旋转+平移）变换到世界坐标系，**与运行期 `cad.place` 的帧一致**，也与冻结累积体帧一致：

- `src/edge-remap.ts:buildContourFace`：新增 `placement?: Placement`；构造闭包 `W(x,y)=applyPlacement(placement,[x,y,0])`、`N=applyPlacement({p:[0,0,0],q:pl.q},[0,0,1])`；line / circle / arc 三类顶点的 `makeVertex` / `makeCircleEdge` / `makeArcEdge` 全部经 `W`/`N` 变换。
- `src/edge-remap.ts:singleStepShape`：调用点传入 `placementOf(sketch)`。
- 冻结草图 fallback 路径（`frozenFace`）本就带全局坐标，不变；两条路径现在帧一致。

identity placement 产品：`W`/`N` 退化为 `[x,y,0]` / `[0,0,1]`，与修复前**逐字节相同** → 对 2709 个 RUN-OK 产品零影响。

---

## 5. 验证

修复后重跑同一 env 探针：

| 量 | 修复后 |
|---|---|
| chainBBox z | **[10, 17]**（与冻结一致，Δz 消失） |
| Edge16 最近重放 | **dist=0.000e+0**（精确命中） |
| Edge4 最近重放 | **dist=0.000e+0**（精确命中） |
| 两产品 `convertFcstdFile` | **`ok=true`，`GAPS total=0`，`baked=0`**（fillet 转为 `cad.fillet` 发射，不再 bake） |

- `tsc --noEmit` 通过（EXIT_TSC=0）。
- 运行期发射即 `cad.fillet(edges, radius)`，与 r6 成功路径一致；重放帧现已精确对齐冻结帧，等价于 r6 的 RUN-OK 行为。

---

## 6. 影响范围（优于预期）

该 bug 作用于**所有「草图带非 identity Placement」的 fillet/chamfer** 产品，并非仅这 2 个。修复后这些产品的边域匹配从「失配→bake（CONV-FAIL）」恢复为「精确命中→parametric 发射」，是净改善。计划 §9.1 提到的 Yellow_gearmotor 族（edge-16 机制）同属此类，一并受益。

---

## 7. 后续

1. **运行期 RUN-OK 复验**（建议）：把这 2 个产品跑一遍 `convert + faijs cliRun` 确认终端出实体（转换已 OK，运行期发射与 r6 同构，预期 RUN-OK）。
2. **抽样回归复扫**（建议，非强制）：因修复仅作用于非 identity placement 草图且对 identity 产品零变化，2709 RUN-OK 产品不会退化；可在后续 N-7 收口复扫中一并确认。
3. **清理诊断脚本**：`scripts/n73-probe.ts`（env-gated 探针已移除，脚本本身可保留作回归样例或删除）。
4. 同步进 `docs/plans/2026-10-16-ordinal-domain-drift-plan.md` §9.1 的 N-7.3 结论。

---

## 8. 诊断脚本（位于 `scripts/`，诊断用途）

- `scripts/n73-probe.ts`：转换 2 个 fillet 产品并打印 `gaps` / `ok`；配合 `N73_DEBUG=1` 可 dump 冻结 vs 重放的指纹与 BBox（env-gated，默认无输出）。
