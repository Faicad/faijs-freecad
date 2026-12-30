# library2/017 Group003 bbox 残余：Link LT=false 变换合成（2026-12-30）

## 1. 结论

- P3-1 收口遗留的 5 件数值残余中，`library2/017.FCStd` 由 **MISMATCH → MATCH**
  （FreeCAD v2 worst = 7.74e-16，体/面/边/顶点计数与体积/面积/质心全等）。
  `scripts/roundtrip-pass.txt` 已按编号追加 `../library2/017.FCStd`。
- 根因不在几何差异，而在 `App::Link`（`LinkTransform=false`）旧发射路径对同一
  刚体变换连续施加两次 `cad.place`：先 `inv(target.Placement)`（`__unplaced`），
  再 `Link.Placement`（`__link`）。`library2/017` 的 Group003 三个 Link 渲染到
  `Group003` 复合体后，第二个 solid 的 BSpline 面
  `optimalBoundingBox()` 在真值为 `xmax=149.275923`，两段变换候选为
  `xmax=147.012183`（体积/面积/顶点范围逐位一致，仅控制域包围盒读数差
  2.26 mm）。FreeCAD v2 严格判据不启用 vertexBBox 升级，故记 MISMATCH。
- 修复：在 `src/codegen.ts` 的 `resolveLinkVar` 中把
  `Link.Placement ∘ inv(target.Placement)` 用 `composePlacement` 静态合成为一次
  `cad.place`。数学语义等价（`Link.Shape = Link.Placement ∘ target.Placement⁻¹ ∘ targetGlobal`
  与既有注释一致），同时与真值的单次刚体变换一致，不增加运行期逻辑或任何
  运行期尝试。`LinkTransform=true` 与 ElementList 分支不变。

## 2. 验证

- 新增 `src/codegen.test.ts` 用例：LT=false Link + 非恒等 target Placement 与
  Link Placement 生成**单条** `cad.place(assembly, { rotation: [0,0,0,1], position: [-10,0,5] })`，
  不含 `__unplaced`、不重复施加变换。
- `npx tsc --noEmit` / `npm run lint` / `npm run build` 通过；
  `src/codegen.test.ts` 79/79 通过。
- `library2/017.FCStd`：
  - roundtrip-gate PASS；
  - FreeCAD v2 parity MATCH（`out/fix017-parity.jsonl`）。
- 受影响面仅限 `LinkTransform=false` 且目标带非恒等 Placement 的 `App::Link`；
  归档脚本中含 `__unplaced` 的另一样本为 `qq/Gear Box`（纯平移链），修改后
  变换合为单次平移，语义不变。