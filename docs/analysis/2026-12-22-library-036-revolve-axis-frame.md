# library 036：A5 `cad.profile` 局部剖面 + 世界系旋转轴 → `cad.revolve` 零厚度

日期：2026-12-22　样本：`fixtures/library/036.FCStd`（电机/减速器装配）
真值：`out/library-truth/steps/0030-4ac8245d.step`

## 1. 现象

036 长期 RUN-FAIL（转换器产物 `cliRun` 直接抛错），归档桶里是唯一跑不起来的样本。

错误（`out/_reg036pre.log`）：

```
line 4 (statement 0, callee: revolve): dependency module failed at line 4:
[api/revolve] revolve produced a zero-thickness result
(volume=9.31077414192309e-13, bbox size=[114.535,114.535,0.000])
```

注意 CLI 的 `dependency module failed at line 4 / main.fai.js` 帧**不可信**：它把失败
指到聚合入口第 4 行（`Body` 模块）。逐模块隔离（`scripts/_sweep036.ts`：把每个
`Body*.fai.js` 复制成临时 main 单独 `cliRun`）定位到真凶是 **`Body010`**。

## 2. 根因（转换器侧）

`Body010` 的 `Revolution004` 是 **A5 bake 路径**：草图以 `cad.profile({contours})`
重建（无 `plane:`，轮廓在草图局部 XY 系），而 `resolveAxisRef` 返回的
`{axis, at}` 是**世界系**（V_Axis/H_Axis 按草图 Placement 旋转后的结果）。

修复前产物：

```js
let Sketch030 = cad.profile({ contours: [...] });               // 局部系，法向 = 局部 Z
let Revolution004 = cad.revolve(Sketch030, {
  axis: [0,-2.220446049250313e-16,1], axisPoint: [0,0,0], angle: 2π });
```

草图平面法向经 `Revolution004__place`（Rx90）后才与世界 Z 对齐；也就是说
**剖面在局部系里是 XY 平面，而轴是世界 Z**——轴垂直于剖面且过剖面内一点，
扫掠出零厚度退化体。这也解释了为什么 `_dbg036.mjs` 的最小复现矩阵里只有
「轴=剖面法向」才复现：那正是这组的几何关系。

## 3. 修法

`src/feature-translate.ts` 新增模块级 helper `localFrameRevolveAxis`：当剖面是
`Sketcher::SketchObject` 且**不是** frame carrier（即 A5 bake，A3 已由 `plane:`
显式携带世界帧）时，用草图 Placement 的 `quatToMatrix` 做 `Rᵀ·v`（与 M4.6
extrusion `effDir` 同一行主序口径）把世界系 `{axis, at}` 反变换回草图局部系：

- `Revolution` / `Groove` 分支改用局部轴 `reversedAxis(localAxes.axis, obj)`、
  `axisPoint: localAxes.at`；
- 保留 M8.3 的单次 post-place（不改成 Part::Revolution 式 pre-place，避免双帧）。

修复后 `Body010.fai.js`：

```js
let Revolution004 = cad.revolve(Sketch030, { axis: [0,1,0], axisPoint: [0,0,0], angle: 2π });
```

轴由世界 Z 正确变为局部 Y；`Revolution004__place`（Rx90）仍在，局部 Y 经该帧
正好回到世界 Z，几何口径不变。

## 4. 验收

重转归档 → cliRun（`out/_reg036post.step`）→ parity（solid 通道）：

```
RUN ok=true（此前 RUN-FAIL）
MISMATCH worst=0.1473  solids 56/26  dv=0.08099
truth volume=52008.195  candidate=47796.065   bbox 完全一致（size delta ≤2.6e-9）
```

其中 `Body010` 单件体积 593.487 = 真值 593.487（逐位一致），证明旋转轴反变换正确。

## 5. 给 faijs core 的上报

- `[api/revolve]` 的零厚度守卫**行为正确**（抛错而非静默出壳），此处应表扬；
  但它只报 `bbox size z=0`，不提示「轴与剖面法向平行/剖面在局部系」这一几何成因，
  对排查不友好。建议诊断信息附带剖面平面法向与轴的点积/夹角。
- 独立于本次转换器修复，仍值得复核：`revolve` 对「轴穿过剖面轮廓」与「轴垂直于
  剖面」两类退化是否有区分告警。

## 6. 遗留（036 仍未 MATCH，非本次修复范围）

剩余差异是**装配语义缺口**，不是旋转 bug：真值把 `App::DocumentObjectGroup`
当作有 Shape 的 root（其 Shape 是成员的 compound，且成员里含 `App::Link`
产生的重复实例，如 `Body018` 与 `Link002→Body018` 各计一次）。真值 roots 为
`Group`/`Group001..005` + `Part__Feature*`；转换器把 `App::Link`、
`App::DocumentObjectGroup` 归类为非建模（preserved-only），既不发射 Link 的
实例几何、也不发射 Group 的 compound 口径，于是 `Body013/014/018/021` 等被
docGraph 判为「已消费」后彻底丢失（~4.2e3 mm³）。手工把这 5 个 Body 加回
compound 后体积反而 58332 > 真值 52008，说明必须按 Group/Link 的成员口径
（含重复实例）重建，不能简单追加。此项作为独立的装配根建模缺口记录。
