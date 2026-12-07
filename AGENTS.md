# faijs-freecad — Agent Rules

> 本仓已于 2026-10-05 从 faijs monorepo 拆出为独立 git 仓（`D:\Faicad\faijs-freecad`）。
> 语料与转换工程是**仓外兄弟目录**（见 README「外部依赖」）；开发计划写在 `docs/plans/`。

## ⚠️ 最高级铁律：禁止运行期尝试，一切结论静态提前可知

**本项目（fcstd 移植管线）绝对不允许任何运行期尝试与运行期修补**（try/catch 兜底、「先发射跑了再看炸不炸」）。每个转换结果必须在**转换期**由静态判定决定；发射出去的代码若在运行期失败，而转换期静态检查判定它能过，即为**严重 bug**——说明静态检查错了或不完整。

对 sketch 处理的具体含义：

- **约束必须全量投影。** `fromFreeCadConstraints` 投影存在 unmapped（映射不了的约束：轴引用、外部几何引用等）时，**禁止静默丢弃后继续发射**。正确做法：该 sketch 立即判显式 gap（reason 写明 `constraint-projection-incomplete` 之类原因），终止参数化路径——不发射 `cad.createSketch`、不运行期重解、不产生运行期失败。
- **落盘几何的出路分两级（2026-11-12 修订，依据 `docs/plans/2026-11-11-forced-parametric-fcstd-plan.md` §1.2，用户已裁决 D4）。**
  - **L2 解析重建：合法但必须显式标记。** 从落盘几何读出解析曲线/曲面参数、重新发射 faijs 解析构造语句（`cad.sketchOnPlane`、`cad.profile`、`assets/*.contour.json` 等）是转换期的静态决策，不是运行期尝试；但账本必须显式标注 `parametricLevel: 'rebuilt'`，**不计入 L1（结构参数化）覆盖率**。
  - **L3 冻结加载：非法。** 发射 `cad.import_brep` 指向 FCStd 预打包 `.brp`（或任何「直接加载冻结形状充当结果」的等价形态）一律被纯度门禁（`src/parametric-purity.ts`）拒绝——含 L3 依赖的产品不得发货，必须转为显式 KNOWN-GAP。
  - **判不了 ⇒ 显式 KNOWN-GAP 不发货。** 「判不了就加载 BREP」不再是合法出路；静态判定不了的对象只能显式记 gap，不得静默降级。
- **换来的教训（2026-10-04）**：曾为「带伤发射」（丢弃部分约束仍参数化发射）叠加零环 bake 门禁、拓扑判别器、closureUnobservable 标记等三轮运行期补丁，全部定性为方向错误并拆除。完整复盘见 faijs monorepo 的 `docs`-同级目录 `.agents/notes/implemented/process/2026-10-04-no-runtime-attempts-static-verdicts-only.md`（中文版同名 `.zh.md`）——该目录未随本仓迁移，仍在 `D:\Faicad\faijs\.agents\` 下。

评审任何移植特性时先问一个问题：**「每个结果是否都在发射代码运行之前由静态判定决定？」** 答不出就不是可提交的设计。
