# faijs-freecad — Agent Rules

> 本仓已于 2026-10-05 从 faijs monorepo 拆出为独立 git 仓（`D:\Faicad\faijs-freecad`）。
> 语料与转换工程是**仓外兄弟目录**（见 README「外部依赖」）；开发计划写在 `docs/plans/`。

## 提交口径：两个远端都要推

- 本仓有两个远端：`gitcode`（gitcode.com/Faicad/faijs-freecad）与 `origin`（github.com/Faicad/faijs-freecad，即 GitHub）。
- **每次提交都必须同时推送到 `gitcode` 和 `origin` 两个远端**；只推其中一个视为未完成。push 之前先 pull，冲突解决后再推。

## CI 对拍清单（唯一事实来源：`scripts/roundtrip-pass.txt`）

- **`scripts/roundtrip-pass.txt` = GitHub CI 的全量 MATCH 清单。** `.github/workflows/ci.yml` 的 `parity` job 分 4 片跑这份清单的**全部条目**（每行一个相对 `fixtures/library` 的样本文件名）。它就是「所有 MATCH 文件」的裁决清单——MATCH 集有多大，CI 就跑多大。
- **`scripts/ci.ps1` 是独立的本地脚本，不是全量门禁。** 它复用同一个门禁脚本、同一个 corpus、同一套容差，但只跑清单**前几项**（`FAIJS_ROUNDTRIP_LIMIT`，默认 2），定位是盯重复出错的、少数典型样本的快速回归；跑绿本地脚本**不代表**全量 MATCH 通过。
- **铁律：每完成一个 fcstd 的转换并通过 MATCH，必须立即把该样本追加进 `scripts/roundtrip-pass.txt`**（按编号顺序插入，勿破坏既有顺序）。只留本地、只写文档、口头汇报都不算数——清单里没有 = CI 没覆盖到。新增 MATCH 桶后，先核对 `fixtures/library/MATCH/` 的编号桶与清单逐项对齐，再提交。
- **已知上游失败用 xfail 登记（`scripts/roundtrip-xfail.json`），不是拒发开关。** 仅收「已定位到上游内核缺陷、修复未发版」的样本：命中条目时 fail 记 `xfail`（不计失败），但样本一旦 pass/skip 立即判 `xpass=fail`，强制移除过期条目；不得用于掩盖本仓转换回归（详见该文件注释）。

## ⚠️ 最高级铁律：禁止运行期尝试，一切结论静态提前可知

**本项目（fcstd 移植管线）绝对不允许任何运行期尝试与运行期修补**（try/catch 兜底、「先发射跑了再看炸不炸」）。每个转换结果必须在**转换期**由静态判定决定；发射出去的代码若在运行期失败，而转换期静态检查判定它能过，即为**严重 bug**——说明静态检查错了或不完整。

对 sketch 处理的具体含义：

- **约束必须全量投影。** `fromFreeCadConstraints` 投影存在 unmapped（映射不了的约束：轴引用、外部几何引用等）时，**禁止静默丢弃后继续发射**。正确做法：该 sketch 立即终止参数化路径（reason 写明 `constraint-projection-incomplete` 之类原因），不发射 `cad.createSketch`、不运行期重解、不产生运行期失败，转 L2/L3 兜底。
- **出路与优先级（2026-12-24 修订：全量转换、参数化优先、无 block 终态）。** 本项目的目标是**把每一个 fcstd 都转成可运行的 faijs**，并尽量参数化。每个对象在转换期静态择一落地，优先级由高到低：
  - **L1 结构参数化（首选，唯一计入 L1 覆盖率）**：直接发射 faijs 结构构造语句（`cad.createSketch` / 白名单特征 op），零 BREP 依赖。
  - **L2 解析重建（次之，必须显式标记）**：从落盘几何读出解析曲线/曲面参数、重新发射 faijs 解析构造语句（`cad.sketchOnPlane`、`cad.profile`、`assets/*.contour.json` 等）——这是转换期的静态决策，不是运行期尝试；账本必须标 `parametricLevel: 'rebuilt'`，**不计入 L1 覆盖率**。
  - **L3 导入（兜底）**：发射 `cad.import_brep` 指向 FCStd 预打包 `.brp`，把几何原样带过去；账本标 `parametricLevel: 'L3-prime'`，单独统计、不计入 L1。**这是合法终点，不是失败。**
- **不允许 block 终态。** 内核暂时缺某个算子、某条链参数化不了，都只是**上游待补能力清单（信息项）**，不是转换结论：对象照常按 L1→L2→L3 落地，产品照常转换发货。转换产物与账本里不得出现 `blocked` / `blocker` 这类拒发状态。
- **唯一的真 gap**：连导入资产都不存在或不可读（源档自身缺陷：`.brp` 成员缺失、空文件、非 CASCADE 文本）。此时记 gap 并如实上报，绝不静默降级、也不假装参数化。
- **认证是「导入准入」核验，不是拒发开关**（`src/l3-prime.ts`）：发射 `cad.import_brep` 的前提是转换期登记齐全——L1/L2 两条静态尝试各有明确 reason、已核对 faijs API 面、资产字节写进 `assets/` 且 provenance 的 sha256 与真实字节相符。登记只声明这些事实，**不为几何正确性背书**；对错由 parity / e2e 裁决（方案 §8）。
- **效果不能回退**：任何以提高参数化率为名的改动，都不得把已经能转换、能发货的样本变成不转换；纯度门禁与账本是质量度量，不是拒发依据。
- **换来的教训（2026-10-04）**：曾为「带伤发射」（丢弃部分约束仍参数化发射）叠加零环 bake 门禁、拓扑判别器、closureUnobservable 标记等三轮运行期补丁，全部定性为方向错误并拆除。完整复盘见 faijs monorepo 的 `docs`-同级目录 `.agents/notes/implemented/process/2026-10-04-no-runtime-attempts-static-verdicts-only.md`（中文版同名 `.zh.md`）——该目录未随本仓迁移，仍在 `D:\Faicad\faijs\.agents\` 下。

评审任何移植特性时先问一个问题：**「每个结果是否都在发射代码运行之前由静态判定决定？」** 答不出就不是可提交的设计。
