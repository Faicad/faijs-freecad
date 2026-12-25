# library 092 / 093 终态复核（2026-12-25）

范围：`fixtures/library/092.FCStd`、`093.FCStd`（MISMATCH 桶遗留）。
驱动：`scripts/_tmp-lib-status.mjs 092 093`（单件预算 600 s）出候选
`out/_lib-status/092.step`、`093.step`（各 52,620,723 B，converted=true / ran=true）；
判定 `scripts/parity-judge-fc.py` 对照 `out/library-truth/steps/0083-ff2dd0bc.step`（092）、
`0084-c24e977a.step`（093）。默认 judge 超时 180 s 对 52 MB 级 STEP 不够（返回
NO-JUDGE），放长后成功。

## 1. 判定

| stem | verdict | worst | solids t/c | d_vol | d_area | bbox/center |
|---|---|---|---|---|---|---|
| 092 | MISMATCH | 1.258e-4 | 138/139 | 3.50e-5 | 1.26e-4 | ~1e-10 一致 |
| 093 | MISMATCH | 1.258e-4 | 138/139 | 3.50e-5 | 1.26e-4 | ~1e-10 一致 |

worst 落在 NEAR 阈值（1e-3）内，但 `solids_equal=false` 是硬条件 ⇒ MISMATCH。
两件真值全同（volume 5,708,043.8607、138 solids），候选判定逐位同值——同构/镜像对。

## 2. 逐 solid 取证（`scripts/_tmp-solids-list.py`）

| 侧 | solids | 总体积 | 最小成员 |
|---|---|---|---|
| truth | 138 | 5,708,043.8607 | 4 × 31.966424（bbox ~10×10×0.77 薄板）+ 2 × 105.728057（(172.786,…)、(90.88,…)） |
| 候选 | 139 | 5,708,243.3639 | 4 × 31.966424（逐位同）+ 105.728057（仅 1 块）+ **99.751850**（(-4.2,33.9,314.8) 多出的新成员） |

候选比真值**恰多 1 个 solid**（139 vs 138），净体积 +199.50 mm³（rel 3.5e-5）；
第二块 105.728 薄壁（truth 在 (90.88,32.5,192.8)）在候选中未以独立 solid 出现，
取而代之的是 99.752 的新小块。主体三件大 solid（1,175,565.842 ×2 + 1,697,635.499）
逐位同体积/bbox。

即残余是**近贴齐/薄壁小件的布尔-实体级差异**（±1 个 <0.02% 体积的 solid，加面积
1.26e-4 的贴合面计数），与 bench 8056（共面贴齐未融合）/ b9f4（过盈+独立小片）
同类，不是转换失败：几何主体、bbox、中心、体积（3.5e-5）全部近精确。

## 3. 处置

维持 `fixtures/library/MISMATCH/{092,093}` 不动；mapping.csv 第 6 列不变。
残余归因：布尔在近贴齐薄壁上的实体拆分语义差异（faijs/OCCT 与 FreeCAD 对
「是否合并为同一 solid」判定不同），非转换器回归，亦非源档陈旧态。
