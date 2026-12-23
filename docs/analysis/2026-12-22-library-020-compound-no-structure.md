# library parity：`cad.compound` 无结构语义导致容器导出退化（020）

> **已推翻（2026-12-23）**：本文的根因归因不成立。020 的真实缺口是「附着基面判据漏掉 `Part::Cut` 实体」+「Pocket 共面 sliver」，与容器语义无关；修复后 020 已 MATCH。见 `2026-12-23-library-020-support-fusion-and-pocket-fuzzy.md`。下文保留为过程记录。

日期：2026-12-22　范围：`fixtures/library`（93 件语料，001–101）；样本 `020.FCStd`（舵机金属臂组件，6 个真值 root / 48 solids）

## 结论（一句话）

020 的 MISMATCH 不是单点几何错误，而是**转换器把 FreeCAD 的容器/组/装配一律翻译成平台几何 op `cad.compound`**，而该 op 产出的是「合并后的单一 TopoDS_Compound」，**没有 `children`、没有 `behavior.memberNames`**。cliRun 的装配导出首选路径（按 `memberNames` 逐成员解析）因此完全失效，最终退化为「直接展平 assembly 那个 TopoDS_Compound 的全部叶子」——导出集合由 `makeCompound` 当时的成员句柄决定，既丢结构、又把被重复引用的件导出多份。叠加既有的 Body-less PartDesign 链累积缺失，构成 020 的 +34,049 mm³ / 46 vs 48 solids。

## 数据

真值（`out/library-truth/truth.jsonl`，`file=020.FCStd`，裁决 STEP `steps/0019-e51287e9.step`）：48 solids，体积 513,262.5421。root 明细：

| root | solids | volume |
|---|---|---|
| Group | 21 | 461671.424 |
| Group001 | 2 | 665.262 |
| Group002 | 6 | 15571.737 |
| Group003 | 6 | 461.598 |
| Group004 | 6 | 652.126 |
| Compound001 | 7 | 34240.395 |

候选与消融（同一归档复制后仅改 `main.fai.js` 最后一行 assembly 成员，逐个 cliRun 导出 STEP，freecadcmd 回读）：

| 目录 | assembly 成员 | solids | volume |
|---|---|---|---|
| `MISMATCH/020`（归档原样） | 6 个 root | 46 | 547311.5792 |
| `_a020_noc1` | Group..Group004（去掉 Compound001） | 45 | 513664.3579 |
| `_a020_g12` | Group, Group001 | 21 | 429305.3505 |
| `_a020_g1only` | Group | 19 | — |
| `_a020_onlyc1` | Compound001 | **7** | **34240.3938** |

两点关键读数：

1. `onlyc1` 与真值 Compound001 逐位一致（7 solids / 34240.3938），说明 **Compound001 子树本身的翻译是正确的**——问题不在它内部，而在「谁被放进了装配」。
2. `noc1` 已含两份 Fusion005（33647.08 与 33643.41，后者是变换副本）和两份 103.05（Chamfer001001），而它们既不属于 Group..Group004 的任何成员子树——**这是「全体句柄展平」而非「按成员递归」的指纹**。

## 机制（运行期实证）

在 `scripts/_probe020.mjs` 里精确复刻 cliRun 的执行装配（`registerOcctBrepEngine` + `createNodePorts({assetsDir})` + `withCliLibLoader` + `createFsProjectLoader(projectRoot)` + `createRuntime().execute(code,{entryKey})`），对每个消融目录 dump `execResult`：

```
asm: {"hasChildren":false,"childCount":-1,"behaviorKind":null,"memberNames":null}
outputs: {}   // 没有任何 compound-like 结构值
```

即脚本最后一行的 `cad.compound({members:[...]})` 返回的是平台几何复合体。查 `dist/api/compound-geom.js`：平台 `compound(params)` 走 `kernel.makeCompound(handles)` → `fromBrep(mesh,{solid: compoundHandle})`，JSDoc 明写「成员不 keep：复合体是单一几何输出」「本 op 是 faijs 平台几何 op，可被放置、导出、作为后续 op 输入」——**结构设计就不含成员名**。带 `children`/`behavior.memberNames` 的是 `extra/ops/compound.js` 的 `group`/`assembly`（编辑器面结构壳，无 OCCT 句柄）。

于是 cliRun 的导出链（`dist/node-host/cli.js`）在 020 上实际发生的事：

1. `exportExecutionResult` 判定多终端 → 默认只写最后一个 terminal（`assembly`）→ `writeTerminal` → `writeAssemblyStep`。
2. `writeAssemblyStep` 首选路径 `if (behavior?.memberNames && length>0)` **不成立** → `entries` 为空。
3. 兜底 `if (entries.length === 0 && execResult.brepSolids)` 遍历全体 `brepSolids`，但逐个过 `hiddenTerminals` 与 `isExportableSolid`；020 里除 4–7 个 terminal 外几乎全是 hidden 的 `__cap/__pocket/Sketch` 与 2D 线框，**过滤后 entries 仍为 0**。
4. `writeAssemblyStep` 返回 null → 回落 `writeOutput(assembly)`，用 `brepSolids.get('assembly')` 的 **TopoDS_Compound 句柄**直接展平导出 → 写出来的是 `makeCompound` 时那批成员句柄的全量叶子。

这解释了全部实验现象：导出内容随 assembly 成员变化（g12=21、g1only=19）、`onlyc1` 单成员恰好正确、而 5–6 成员时把 `makeCompound` 收进的**重复引用件**（Fusion005 原始句柄 + 其变换副本、Chamfer001001）一并写出。

## 三个根因的归属

**A. Body-less PartDesign 链累积缺失（既有结论，转换器侧已到极限）。** `Pad002001003003` 在 FCStd 里的 Document Shape=32795.55 是整条链累积（Profile=Sketch012/Length=0.1 只是顶层薄层），转换器只做了薄拉伸（2.827）；同链 `Pocket011/Pocket012/PolarPattern/Chamfer/Chamfer001` 退化，Group004 只导出 4/6。真值里根本不存在这些件的独立实体，所以候选少的主体不会被「多写的中间件」抵平——净效果是 +34,049.04 mm³（+6.64%）。

**B. 容器语义错配 + 导出层展平（本次新定位）。** 转换器用 `cad.compound` 表达 FreeCAD 的 Group/Compound 容器；平台 compound 无结构 → 导出退化为几何展平，既无法表达层级，也会把被多个 root 重复引用的件写出多份（Fusion005 ×2、Chamfer001001 ×2）。

**C. 变换副本/克隆薄板漏导（沿用法）。** Fusion006__place(39.15) 与 z=7.5/z=28.5 的 119.3 薄板只在部分 root 出现；这些属于 A/B 的衍生计数，不再单列修复。

## 影响面

`fixtures/library` 下 50 个归档含 `cad.compound`（MATCH 与 MISMATCH 皆有）。其中多数是**单 root 文档**：assembly 只有一个成员时，「展平 assembly」与「导出该 root」等价，因此 MATCH 不受影响（`onlyc1` 即为佐证）。**风险集中在多 root / 含重复引用的文档**——正是 020（6 roots）、以及剩余待办的 026/029/034/035/036/055/078/079/100 中有多 root 的成员。

faijs 侧另有两点值得记录（尚不认定为 bug，但属高风险设计）：

- `writeAssemblyStep` 的兜底分支把「无 memberNames 的 compound」当作「导出全体 brepSolids」，语义上应改为「导出该 compound 句柄的叶子」或直接报错；当前实现先看 hidden/2D 过滤后是否为 0，两种意图混在一条分支里。
- 平台 `cad.compound` 与 extra `cad.group/assembly` 同名易混淆：前者几何、后者结构。转换器选前者的初衷（可 place、可导出、可作布尔输入）成立，但代价是**任何需要保留成员的导出都拿不到名字**。

## 建议修复方向（未实施）

1. 转换器侧：对「仅用于容器的 Group/Compound」改用 `cad.group`（结构壳 + memberNames），几何型复合体仍用 `cad.compound`；或在生成 `cad.compound` 时补 `dropSubsumed`，并把重复引用收敛为单一变量。改动面覆盖 50 个归档，需先小范围 A/B（020 + 2 个 MATCH 多 root）验证不退化。
2. faijs 侧：`writeAssemblyStep` 兜底分支区分「真装配」与「几何复合体」，后者直接按 `compound` 句柄展平并给出诊断；避免「全量导出」与「隐藏件过滤」耦合。
3. 020 本体在 A（链累积）解决前无法 MATCH；B 修复后可消除重复件，使差异收敛为纯 A。

## 复现

```powershell
node scripts/_run-archive.mjs fixtures\library/MISMATCH/020 out/_r_020.step
$env:FAIJS_STEP='C:\my\Faicad\faijs-freecad\out\_r_020.step'
& 'C:\Program Files\FreeCAD 1.1\bin\freecadcmd.exe' scripts/_rdstep.py   # __RD__{solids:46,vol:547311.5792}
node scripts/_probe020.mjs out/_a020_noc1                                  # asm.behavior=null, outputs={}
```
