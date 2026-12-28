# N12 最后 3 件 NEAR 闭环（2026-12-28）

输入：全量 v2 基线经 N9/N10/N11 定向复测后仅剩 3 件 NEAR：`qq/vishon.FCStd`、`qq/vishon-women.FCStd`、`qq/建模010 带二维图.FCStd`。本轮不重跑 493 全量，只对这 3 件重新判定。

## 根因

1. **候选根本身与 FCStd 保存态逐字节相同**。这 3 件的所有候选根都是裸 `cad.import_brep` 的 L3′ 直通，`rows.jsonl` 中 `rootBrps[].byteExact=true` 且带 `sourceShapeMember`：
   - `qq/vishon`：`root-Body.brp` = 源 `PartShape.brp`（sha `28a3aa9e...`）；
   - `qq/vishon-women`：`root-Body.brp` = 源 `PartShape.brp`（sha `41703bbb...`）；
   - `qq/建模010 带二维图`：`Body/Line/Point/Point001/Point002` 均等于对应 `.Shape.brp` 源成员。
2. **v2 judge 已实现 `byte-identical` 快判，但 TS 驱动没把字段传过去**。`scripts/parity-judge-fc.py` 的 `_run_v2` 支持候选 `byteExact`，但 `scripts/p1-parity-judge.ts` 构造 `candidateRoots` payload 时只传 `name/brp/sha256/variable`，漏传 `byteExact`/`sourceShapeMember`，导致这 3 件落入 BREP 几何重载比较。
3. **truth 根 BREP 是 FreeCAD 重导出文件，`exportBrep` 对这些形状有保真漂移**。实测 `qq/vishon` 打开文档后 `o.Shape.Volume=73.175087003419`，经 `Shape.exportBrep` 写盘再 `Part.Shape.read` 读回为 `73.12182461883`（bbox 随 `optimalBoundingBox` 一致、面/边计数一致）；源 `PartShape.brp` 直接读回为 `73.175087003419`，与真值 `truth.jsonl` 的内存 `inv` 一致。`vishon-women` 同理（truth 重导出 `96.909617...` vs 内存 `96.932980...`）。因此 judge 用 truth 重导出 BREP 比几何必然得到 NEAR；候选本身与 truth 内存保存态完全相同。`qq/建模010 带二维图` 的 3 个 Point 根则是 judge 对零尺寸 bbox 使用 `scale=max(max(tsize),1e-9)`，把 1 ulp 浮点差放大到 `1e-5` 量级（delta.center 约 `3.2e-5~4.3e-5`）而判 NEAR；候选根同样与源成员逐字节相同。

## 修复

- `scripts/p1-parity-judge.ts`：`RunRootBrep` 增加 `byteExact/sourceShapeMember`；两处 `candidateRoots.push` 透传 `byteExact: cb.byteExact === true` 与 `sourceShapeMember: cb.sourceShapeMember ?? null`，让纯 L3′ 字节直通根命中 `parity-judge-fc.py` 既有的 `byte-identical` 快判，不再受 truth 根 BREP 重导出漂移影响。
- `scripts/parity-judge-fc.py`：`byte_exact` 分支增加 `member_ok` 校验——当两侧都提供 `sourceShapeMember` 时必须一致，避免候选误报 `byteExact` 绕过 source 成员核对。
- 不改转换器产物、不改 truth 真值、不放宽 v2 几何阈值。

## 定向验证

使用既有 `out/fcstd-parity-v2-full2/run/roots/p1-{24b6a666,1ab63a50,0f67cba6}` 与 `out/fcstd-parity-v2-full/truth`，只将 3 件 rows 放入临时 run 目录执行 `p1-parity-judge.ts --contract 2 --jobs 1`：

| 样本 | 修复前 | 修复后 verdict | 根 verdict | basis |
|---|---|---|---|---:|
| `qq/vishon.FCStd` | NEAR（delta.volume 7.284e-4） | MATCH | Body MATCH worst=0 | byte-identical |
| `qq/vishon-women.FCStd` | NEAR（delta.volume 2.411e-4） | MATCH | Body MATCH worst=0 | byte-identical |
| `qq/建模010 带二维图.FCStd` | NEAR（Point×3 center ~3.2e-5~4.3e-5） | MATCH | Body/Line/Point/Point001/Point002 全 MATCH worst=0 | byte-identical |

`npm run typecheck` 通过；全量 493 未重跑；按现行全量 + 定向账本，非 MATCH 残余归零。

## 账本补正（2026-12-28）

- 统计内部构成时发现：N10 追加闭环表中 `library2/059` 的产物实际误指向了已 MATCH 的 `library/059`（`run-059` / `run-059-judge.jsonl`）。`library2/059.FCStd` 在完整账本里仍是基线 TIMEOUT。
- 已用现行代码补跑 `library2/059.FCStd`：converted+ran，5 roots，judge MATCH worst=0、rootSetEqual=true；ledger total139 = l3Prime107 + native16，gate targets29 = cert5 + fallback24。
- 已将 `out/fcstd-parity-v2-full2/run/rows.jsonl`、`parity-v2.jsonl` 原地更新为 493/493 converted+ran+MATCH，并重算 `parity-v2-summary.json` / `parity-v2-report.md`；不再保留旧快照口径。
- N10/N11 报告中的该行已同步订正。
