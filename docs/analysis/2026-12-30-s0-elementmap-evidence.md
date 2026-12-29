# S0：离线 ElementMap 证据解析（2026-12-30）

> 对应方案：`docs/plans/2026-12-29-static-subelement-edge-lineage-plan.md` §4 S0。
> 定位：只读证据层，不接入转换发射，不改变 L1/L3′ 计数，也不放宽任何 gate。

## 实现

- 新增 `src/fcstd-element-map.ts`（纯 TypeScript + `fflate`）：
  - `parseStringHasherTable` 解码 `StringHasher.Table.txt` 的 `StringTableStart v1`：十六进制 StringID、相对行增量、`StringID::Flag`（Binary/Hashed/PostfixEncoded/Postfixed/Indexed/PrefixID/PrefixIDIndex）、`0:<text>` TextInputStream 行编码；缺失 sid / 非 v1 / 损坏均返回 `{ status:'unavailable', reason }`，不抛异常。
  - `parseShapeMap` 解码 `<Obj>.Shape.Map.txt` 的 `BeginElementMap v1`：根 id、postfix 列表、子 map（`ChildCount` 元数据，含十进制 sid 兼容）、`NameCount` 槽位（0 为占位，`Edge1` 对应 `names[1]`）、`:`/`$`/`;` 三类 MappedName 标记与 postfix 展开。
  - `classifyMappedName` / `parseShadowEvidence`：仅对经 FreeCAD 源码与 26.3.0 夹具核对的 `g<k>[v<m>]`（要求含 `SKT`）、`SKT`、`XTR`、`FLT`、`FAC` 给出结构化 witness；其余 token 记 `unknown`，不猜语义。
  - `resolveStringId` / `collectElementMapRows` / `readFcstdElementMap`：把 `#id[:index]` 解析回可读前缀，并按 1 基序号展开证据行。
- `src/feature-translate.ts` 新增 `propLinkSubEntries`：保留 `LinkSub` 每个 `<Sub>` 的 `shadow` 以及 `LinkSubList` 的完整多 `<Link>` 结构；`propLinkSub` 改为委托该函数并保持原签名与既有首项语义。
- `scripts/element-map-evidence-scan.mjs`：只读扫描脚本，输出 JSON 统计（不写 fixtures/产物）。
- `src/fcstd-element-map.test.ts`：合成 zip/hasher/map 单测、失败关闭用例、真实 FreeCAD 26.3.0 夹具（`freecad-0280cda4fc_reference_base.FCStd`）解码，以及 `propLinkSubEntries` 的 shadow/多 Link 用例。

## 全量只读覆盖（`fixtures/`，527 件 `.FCStd`）

| 指标 | 数值 |
|---|---:|
| 含 `StringHasher.Table.txt` / 解析成功 | 165 / 165 |
| 含 `*.Shape.Map.txt` 的档案 / map 成功 | 176 / 176（2874 / 2877 个对象 map） |
| Document.xml 解析成功 | 527 |
| 含 `shadow=` 的档案 | 129 |
| `LinkSub`/`LinkSubList` 项 / 带 sub / 带 shadow | 38270 / 13000 / 1022 |
| shadow witness：XTR / FAC / FLT / sketch-geometry / unknown | 190 / 63 / 4 / 301 / 464 |
| shadow 目标对象 map：ok / missing / unavailable | 919 / 99 / 4 |
| Shape.Map 行 witness：sketch-geometry / vertex / SKT / XTR / FAC / FLT / unknown | 11444 / 16293 / 1164 / 12915 / 322 / 548 / 250895 |

说明：

- `unknown` 占 Shape.Map 行绝大多数（例如 `#18c:1;:H80c,E`、`#14b:8;:M;CUT;:H-80e:7,E`），这是 S0 的刻意口径：未登记 opcode 不编造角色；已登记的 `g<k>` 草图几何 + `XTR/FLT/FAC/SKT` 足以作为离线交叉证据。
- 99 条 shadow 的目标对象没有独立 `Shape.Map.txt`（多数为目标为 Body/Sketch 链或旧档未写出子 map），4 条 map 内容不可解析；均只记统计，不影响转换。
- S0 不改任何发射路径；下一步 S1 才会把 `cad.place(import_brep(...))` 与参数化基座接入 `StaticSubelementVerdict` 签名见证。

## 门禁

- `npx vitest run src/fcstd-element-map.test.ts`：11/11 通过。
- `npm run typecheck`、`npm run lint`、`npm run build` 通过。