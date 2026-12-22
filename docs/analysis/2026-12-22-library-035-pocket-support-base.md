# library 035：Body-less Pocket 的基面应是**显式链接**，不是文档顺序链头（修复）

日期：2026-12-22　范围：`fixtures/library` 93 件；本件 `035.FCStd`（Electronics Parts / Inductors / SMD / L_4040）MISMATCH→MATCH。

## 1. 现象与根因

035 是无 `PartDesign::Body` 的松散 PartDesign 文档。归档代码把 `Pocket` 发成

```js
let Pocket = cad.subtract(Pad001, Pocket_cut);   // 旧：文档顺序最后一个松散特征
```

而 FC 真值是 `Pad − cut`。原因是 Body-less 场景下 `BODY_CHAIN_BASE` 只是「文档顺序链头」启发式（P1.3）：codegen 用 `looseChainHead`（`verdict.calls.at(-1).out`，即 035 里的 `Pad001`）重定向标记。035 的轮廓草图 `Sketch002` 实际附着在 `Pad` 上，于是整块材料被静默丢掉：候选体积 82.29（少 1 solid / 16 solids），真值 122.84（17 solids）。

035 的 `Pocket` **没有** `BaseFeature` 属性（FC 0.16 文档），所以第二权威源才是决定性的：轮廓草图的 `Support` 链接。

## 2. FreeCAD 侧证据（freecadcmd 1.1 探针）

| 对象 | volume | solids | world bbox z |
|---|---|---|---|
| `Pad` | 40.55997 | — | [0.1, 2.3] |
| `Pad001` | 0.5712（2 solids 合计） | 2 | [0, 0.1] |
| `Pocket.Shape` | 40.54765 | 1 | [0.1, 2.3] |
| `Group` compound | 81.69926 | 9 | — |

`Pocket.Shape` 与 `Pad` 的 z 区间完全一致，且 `Sketch002.Support = <LinkSub value="Pad"><Sub value="Face10"/>`（`Pad` 顶面）——即 Pocket 从 `Pad` 起算，与文档顺序前驱 `Pad001` 无关。真值行 035：volume 122.83855963384285、area 251.5504771276987、17 solids，roots = Group(81.69926, 9) / Clone(0.5712, 2) / Clone001(40.54765, 1) / Clone002(0.02044, 5)。

## 3. 修复（转换器，静态判定）

`src/feature-translate.ts`（`case 'PartDesign::Pocket'`）：

- 新增随行字段 `CadCall.chainBaseRef?: string`（仅记账，从不渲染）：Body-less 松散的减性特征把它在 FCStd 中解析到的**显式基面变量**带下去。
- 解析优先级：`BaseFeature` 显式链接 → 轮廓草图 `Support`/`AttachmentSupport` 指向的、且类型为先前 PartDesign 实体特征（`startsWith('PartDesign::') && !== 'Body' && !isNonModelingType`）的对象（与既有 `padSupportFusion` 同口径，只收承载材料的实体特征，基准面/草图不算）。
- 抽出 `pocketCut(cut)` 统一 7 处 `cad.subtract` 发射点，携带 `chainBaseRef`。

`src/codegen.ts`（loose 重定向）：优先使用 `c.chainBaseRef`（解析到变量则替换），否则保持原 `looseChainHead` 启发式。Body 内不受影响——折叠已先按 N-7.1 把 `BODY_CHAIN_BASE` 重定向到累积链头。

## 4. 回归面（全语料静态扫描）

对全部 93 件做静态扫描（松散 Pocket/Groove 的轮廓 `Support` vs 文档顺序前驱），新规则只改变三件的发射：`035`（预期修复）、`019`（未归档，mapping 记 `exact`）、`047`（已 MATCH）。

047 复核：重生成后与归档逐行归一化比对（去 `.keep()` 与 `// sN` 注释）**无差异**——047 的 `Pocket`/`Pocket004` 走 `import_brep` 冻结路径，不产生 `subtract`，新规则无作用点。故 047 无需重判、归档不动。

## 5. 验收

- 单测：`src/codegen.test.ts` +2 用例（显式 BaseFeature 优先；仅 Support 时也优先），`tsc --noEmit` 干净，`vitest run src/codegen.test.ts src/feature-translate.test.ts` 252 passed。
- 端到端：重生成归档 → `cliRun` ok → `p1-parity-judge --truth out/library-truth`：**MATCH**，worst 1.7842744742027518e-9，solids_equal=true（17=17），counts_equal=true，truthVol 122.838559633832 vs candVol 122.838559640764。
- 归档迁移：`fixtures/library/{MISMATCH→MATCH}/035/`，`mapping.csv` 行改 MATCH。

## 6. 补记（2026-12-22）：提交版归档曾是陈旧产物

`5fa4071` 里 035 的迁移是**纯改名**（`{MISMATCH => MATCH}/035/*` 全部 0 diff），落库的
`model/main.fai.js` 仍是修复前生成的旧产物：直接复跑判定为 MISMATCH（worst
0.330088972717279，candVol 82.29090567423 = 旧口径少一块材料），也就是说当时只验了
`out/_regen035c` 而没把重生成结果落库。本次已用 `out/_regen035c`（与工作区逐字节一致）
覆盖 `fixtures/library/MATCH/035/` 并复判 MATCH（worst 1.78427447420275e-9）。详见
`docs/analysis/2026-12-22-library-034-stale-archive-rearchive.md` §4。
