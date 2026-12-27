# bench 归档桶同步（130/0/0）与 qq A 档两件复核

日期：2026-12-27
范围：`fixtures/bench` 5 件遗留非 MATCH 的桶迁移；`fixtures/qq` A 档两件
（瓶子造型切割、曲面拆分实例）能否一并迁移的复核。
判据：`scripts/parity-judge-fc.py`（freecadcmd 1.1，solid 通道 1e-5；含
`geomIdentity` / `geomIdentitySurf` 见证），真值 `out/bench-truth`、
`out/qq-rem-truth`。

## 1. bench 5 件：复判 MATCH，桶已迁移

`2dd807d`（分叉弦融合链）、`3ff92f7`（单 solid Body 终端融合）、`f5161a4`
（整椭圆轴向补偿 + geomIdentitySurf 见证）之后，12-27 全量重跑
（`out/bench-1227-parity.jsonl`）已是 130/130 MATCH；但两个修复提交都只改
`src/` 与文档，`git show --name-status` 确认未触及 `fixtures/`，桶仍是
`2efd5fe` 的 v18 归档（125/2/3，桶内产物时间戳 12-21）。CI 唯一 MATCH 清单
`scripts/roundtrip-pass.txt` 只覆盖 `fixtures/library`，bench/qq 不在门禁内，
所以没有任何机制强制同步——这就是「判定 0 件、桶里 5 件」的差额来源。

处理：逐件用当前 HEAD（`d5fd63c`）走 `scripts/_archive-one.ts` 重新生成五件套
（model 入口已由 `.fai.js` 变为 `.faijs`），`cliRun` 出 STEP，对
`out/bench-truth/steps` 复判；写入 `fixtures/bench/MATCH/<stem>/` 后删除旧
MISMATCH/NEAR 目录，再从**桶内产物**复跑一次 cliRun + judge 确认归档替换与
线上路径等价。

| stem | verdict | worst | 见证 |
|---|---|---|---|
| freecad-805633e8a2_reference | MATCH | 2.0904e-7 | — |
| freecad-9749149002_reference | MATCH | 1.2145e-7 | — |
| freecad-b9f43105fd_reference_target | MATCH | 8.7792e-14 | — |
| freecad-267c305ba0_reference_target | MATCH | 1.2677e-5 | geomIdentity（面集一一对应 + 双向顶点贴面，体积为 GProp 噪声） |
| freecad-ea9e0049d3_reference | MATCH | 5.9546e-4 | geomIdentitySurf（双向表面采样距离 0，GProp 读数为 STEP 往返伪影） |

数值与 `out/bench-1227-parity.jsonl` 逐位一致（同一确定性管线）。桶现状：

```
fixtures/bench/MATCH = 130   MISMATCH = 0   NEAR = 0
```

## 2. qq A 档两件：**不能迁**，此前「已转 MATCH」的记录不成立

用当前 HEAD 重新转换这两件并走同一判据：

| 文件 | STEP 通道 | 第三基准 truth-in-memory | 结论 |
|---|---|---|---|
| 瓶子造型切割 | MISMATCH 0.25 | 未升级（仍 MISMATCH） | 留 MISMATCH 桶 |
| 曲面拆分实例 | MISMATCH 0.2667 | 未升级（仍 MISMATCH） | 留 MISMATCH 桶 |

不升级的实测原因：残差不是「truth STEP 丢/塌 solid」这一种失真，候选与 truth
**内存**不变量本身就对不上——`曲面拆分实例` 候选 bbox x[−44.70, 44.79] /
y[−27.49, 27.49]，truth 内存 bbox x[−74.19, 50.00] / y[±43.58]（ShapeBinder
落盘 .brp 快照与运行期形状不一致，见 `2026-12-22-qq-parity.md` §2026-12-23）；
`瓶子造型切割` 候选 bbox x[−55.25, 50.00]，truth 内存 x[−90, 90]。体积与面积
两者都吻合到 1e-9 ~ 1e-15，差异集中在 bbox，因此 in-memory 判据也算 MISMATCH。

记录核对（说明这条结论不是本次复现偏差）：

- `out/qq-rem-parity.jsonl`（2026-12-25 01:21）里这两行的 verdict 就是
  MISMATCH，worst 与本次**逐位相同**（0.25000000037499964 / 75398223686159.97）；
- 全仓 `out/**/*.jsonl` 没有任何一行出现 `"basis":"truth-in-memory"`——
  第三基准代码存在，但从未对任何件实际触发过；
- `2026-12-25-current-status-and-next-steps.md` §1.3 A 档本身也把两件列为
  worst 0.25 / 0.2667，机制写明「truth 内存与候选一致」但结论是
  「修 truth 口径后**可达** MATCH」，即当时也未曾 MATCH。

因此 `fixtures/qq/MISMATCH/{瓶子造型切割, 曲面拆分实例}` 保持不动。若日后
truth 生成改为内存口径 / 保形导出（A 档既定方向），再以同判据复判，严格更优
才迁移。此前口头汇报中「qq 这两件在 judge 层已 MATCH、只差把桶挪过去」的
说法作废，以本文为准。
