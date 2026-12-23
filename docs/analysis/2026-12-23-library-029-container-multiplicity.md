# 029（Group001 容器）：compound 按 TShape 去重导致成员材料静默丢失

## 结论

`fixtures/library/029.FCStd` 的顶层根是 `App::DocumentObjectGroup`（`Group001`）与 `Part::Compound`（`Compound050`）。真值口径把**每个可见成员形状按出现次数累加**进容器的 Shape；而 faijs 的 `cad.compound` 走 occt-wasm 的 `TopExp::MapShapes` 语义——**按 TShape 去重**。faijs 的 boolean / clone 会复用输入 TShape，于是 Group001 里共享 TShape 的成员被静默合并：613 solids 变 310、少 1950.22 mm³。判 MISMATCH。

根因不在转换器，而在 **faijs / occt-wasm 的 compound 名册口径**（已按用户指令在 faijs 仓写可复现回归测试并提交，`packages/core/test/api/compound-shared-tshape.test.ts`，commit 6699ebb8，用 `it.fails` 挂住已知缺陷保持 CI 绿）。转换器侧的定向补偿（本条）是让**文档容器发射**把成员各自 `cad.clone(...)`，clone 经 `kernel.copy` 产出独立 TShape，使容器恢复「出现次数」口径。

## 证据

### 1. 最小复现（faijs 侧）

```js
let a = cad.box({ width: 10, height: 10, depth: 10 });
let dup = cad.compound({ members: [a, a] });
```

`validateSolid(dup)` = `{volume_mm3: 1000, solid_count: 1, face_count: 6}`，而测量名册按出现次数给 `volume 2000 / faces 6`——**同一 compound 两套口径**（`getSubShapes`/`subShapeCount` 按 TShape 去重，`getVolume` 按出现次数求和）。

对照：`cad.compound({ members: [a, cad.clone(a)] })` = `{volume_mm3: 2000, solid_count: 2, face_count: 12}`，名册一致。

### 2. 029 修复前后（真值来自 `out/library-truth/truth.jsonl`）

| 量 | truth | 修复前候选 | 修复后候选 |
|---|---|---|---|
| Group001 volume (mm³) | 92850.27234126336 | — | 92850.27234126335 |
| Group001 solids | 613 | 310 | 613 |
| assembly volume (mm³) | 119603.90859074221 | — | 119603.9085907422 |
| assembly area (mm²) | 159958.0757348873 | — | 159958.0757348837 |
| assembly solids | 1172 | — | 1172 |

修复后 parity 判定 **MATCH**（`out/_rj029.jsonl`，FreeCAD 通道 + occt-wasm 复核）。导出 STEP `SOLIDS 1172`（`scripts/_rdsolids.py`）。

## 处置

- 转换器改动：`CadCall.cloneMembers`（`src/feature-translate.ts`）+ `renderArgs` 在 `members` 分支把成员渲染成 `cad.clone(<var>)`；置位处为两处**文档容器**发射（`src/codegen.ts` 的 G-group 块 ~1564 与 finalMain 组发射 ~2227）。普通几何 compound（draft 多轮廓、sketch2d 边 wire、assembly/product 收口）**不开**：它们没有「成员重复计数」的真值语义，且无谓深拷贝大 BREP。
- 回归更新：`src/codegen.test.ts`、`src/e6b-support-chain.test.ts` 两条期望源码串改为含 `cad.clone(...)`。全量 vitest 748 passed / 0 failed；typecheck、eslint 绿。
- 归档迁移：`fixtures/library/MISMATCH/029` → `MATCH/029`（`git mv`，仅 `model/main.fai.js`、`product.fai.zip`、`manifest.json` 变化），`mapping.csv` 的 `029.FCStd` 改判 MATCH。
- 平台侧修复仍是根本解：若 faijs `cad.compound` 改为对成员深拷贝（或用 `subShapeHashes` 判重叠只拷必要成员），转换器侧此补偿可撤下。届时把 `compound-shared-tshape.test.ts` 里的 `it.fails` 去掉、断言改成统一口径的期望值即可。

## 复现命令

```powershell
npx tsx scripts/_archive-one.ts C:\my\Faicad\faijs-freecad\fixtures\library\029.FCStd out\_v029n
npx tsx scripts/_probe-archive.ts out/_v029n          # Group001 volume=92850.27…、assembly=119603.90…
npx tsx scripts/_run-archive.ts out/_v029n out\_rj029.step
$env:FAIJS_STEP='C:\my\Faicad\faijs-freecad\out\_rj029.step'; & 'C:\Program Files\FreeCAD 1.1\bin\freecadcmd.exe' scripts\_rdsolids.py
npx tsx scripts/p1-parity-judge.ts --truth out/library-truth --run out/_rj029 --out out/_rj029.jsonl
```
