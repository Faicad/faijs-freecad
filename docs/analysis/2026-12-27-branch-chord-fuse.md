# 分叉弦误标 construction 导致挤出缺料（bench 805633）——判定安全门 + 挤出融合链

日期：2026-12-27
范围：`src/codegen.ts`（markBranchChordsConstruction / lower / lowerBody）、`src/feature-translate.ts`（CadCall.fuseChildren）
回归锚：`src/branch-chord.test.ts`、`src/branch-chord-extrude-e2e.test.ts`

## 1. 现象

`freecad-805633e8a2_reference` 是 130 件 bench 中唯一真实 MISMATCH：

| 侧 | volume (mm³) | solids |
|---|---|---|
| truth（out/bench-truth，step 0053-322393ec） | 3803.787324662456 | 1 |
| 旧候选（_novb 基线） | 2488.341126000799 | 8 |

对称差 `t−c = 1315.446`、`c−t = 0`：候选是 truth 的严格子集，纯缺料。

## 2. 根因链（实测）

1. `Sketch` 的 22 条非构造边中，两条 40mm 长弦（geoms[0] `(20,20)-(20,-20)`、
   geoms[3] `(-20,20)-(20,20)`，即外框的右/上边）两端度数均为 3，命中
   `markBranchChordsConstruction` 的纯拓扑启发式「两端 nearCount≥2」，被误标
   `construction:true`。
2. 剔除后轮廓断裂：`cad.extrude(Sketch,{length:2.5})` 只剩 4433.839 mm³
   （FC 真值 Pad = 9911.785785，少 5477.95），且碎成多 solid。
3. 把这两条弦恢复（sk-fix 实验）后体积精确命中 9911.785785，但 faijs 仍把
   共面贴合的 4 个区域出成 4 个相贴 solid（FC Body AllowMultiSolid=false
   会融合为 1）；后续圆形阵列切割把碎片切散 ⇒ 终态 8 solids。
4. 运行时逐片 `cad.union`（扁平累加链）可精确融合回 1 solid（9911.785784768108，
   STEP 经 FreeCAD 复核 1 solid / 24 faces / 60 edges）。

## 3. 判定安全门（修复一）

旧启发式只问「两端是否分叉」，无法区分「内部分叉弦」（040 正方形对角线、
042 Sketch002 共享边——FC 外边界优先，应剔除）与「外框桥弦」（805633 两条
长边——剔除会拆断外边界）。新判据对**整组候选**做拓扑安全性验证：

```
safe = (移除候选后的连通分量数 == 移除前) && (移除后奇数度顶点数 == 0)
```

不 safe 则整组保留（`kept`），几何不变。实测三件：

| 草图 | 候选 | before (comps,odd) | after (comps,odd) | safe | 行为 |
|---|---|---|---|---|---|
| library2/040 Sketch | 1（对角线） | (1,0)* | (1,0) | true | drop（维持修复） |
| library2/042 Sketch002 | 1（共享边） | (1,0)* | (1,0) | true | drop（维持修复） |
| bench 805633 Sketch | 2（外框长弦） | (1,0) | (2,0) | false | keep（挽救） |

\* TS 与 FreeCAD 原始几何在奇数度计数上有微小差异（canonical 求解后坐标），
不影响 safe 判定；040/042 另由 e2e 实测（worst 1.1e-17 / 6.6e-10）钉死。

实现要点（踩坑记录）：点等价（容差量化为整数 id）与「保留边连通分量」必须
用**两个独立并查集**；共用一个会把整张图缩成一个点（comps 恒 1）。另外
stats 内并查集的规模必须在端点预热之后初始化，否则 find 越界同样退化成
「全图一点」。

## 4. 挤出融合链（修复二）

kept 草图的 `cad.extrude` 产物是共面贴合的多 solid compound。codegen 在该
call 上打 `fuseChildren`，`lower`/`lowerBody` 渲染时把产物写进 `<out>__raw`，
再追加一条 K=32 平坦子-solid union 链（`cad.isCompound` / `cad.isSolid` 守卫、
非 solid 成员丢弃），最终 `<out>` 绑定融合结果；单 solid 时每行退化为恒等别名
（零副作用）。融合必须趁早（挤出后立即做）：拖到 Body 终端再融合时，后续
布尔已把相贴碎片切散，材料永久丢失。

## 5. 验证

- 单件判据：805633 `MATCH`，worst = 2.09e-7，solids_equal = true（1 vs 1）。
- 不回退：040 `MATCH` worst 1.1e-17（solids 5=5）；042 `MATCH` worst 6.6e-10
  （solids 9=9）。
- 单测：`branch-chord.test.ts`（drop/keep/无候选三形态）+ e2e（转换产物含
  融合链、cliRun 单 solid 且体积命中真值 3803.7873）。
- 全量 vitest：829 passed / 3 skipped / 0 failed。
- 130 件 bench 重判（out/_bench-fix-chord-parity.jsonl）：MATCH 128 / NEAR 2 /
  MISMATCH 0；与旧基线（_novb：127/2/1）**逐行对比唯一差异**即 805633
  MISMATCH→MATCH（worst 0.3458→2.09e-7），无任何退化。NEAR 两件保持
  （ea9e0049d3 dv=8.42e-4；267c305ba0_target dv=1.27e-5）。

## 6. 遗留

- NEAR 两件未动：`ea9e0049d3`（dv=8.42e-4）、`267c305ba0_target`
  （dv=1.27e-5 恰超阈，edges 88 vs 82）。
- bench 语料真值口径仍以 `out/bench-truth` 为准。
