# 静态子元素 / edge lineage 实施方案（2026-12-29）

> 定位：`docs/plans/2026-12-28-import-brep-reduction-plan.md` P2（dressup / 拓扑链）与 P1-6 Binder 的前置能力方案。
> 上游依据：
> - `docs/plans/2026-12-26-edge-lineage-and-faijs-topology-refactor-plan.md`（C1 离线 ElementMap / C2 来源角色与曲线感知 remap / C3 确定性几何谓词）；
> - `docs/plans/2026-12-29-p1-5-surface-filling-blockers.md` §2（已落地的 `cad.edgeN/faceN/vertexN` 与直接导入目标编号证明规则）。
>
> 原则：**先把“子元素引用如何在转换期被静态证明”做成独立能力，再铺开 P2 的 dressup/拓扑大改**；本方案不修改 faijs 核心拓扑 API，faijs 侧的 `TopoRef` / 角色规范仍由 faijs 独立方案交付，转换器只在交付后消费。

## 1. 当前事实与缺口（2026-12-29 核查）

### 1.1 现有 L3′ 压力

严格归档基线 `out/fcstd-parity-v2-full2/object-scan.json`（468 件产品）中，以下对象仍为 L3′，且都依赖“某个对象 + `EdgeN/FaceN/VertexN` 子元素引用”的静态解析：

| 类型 | L3′ 对象数 | 涉及产品数 | 当前卡点 |
|---|---:|---:|---|
| `PartDesign::SubShapeBinder` | 53 | 23 | `Support` 的 `FaceN/EdgeN` 等子元素无法静态解析，整体克隆曾导致 import 上升已回退 |
| `PartDesign::ShapeBinder` | 28 | 12 | 同上 |
| `Surface::Filling` | 86 | 20 | 已支持直接导入目标的 `cad.edgeN/faceN`；带 `cad.place` 目标或参数化目标尚未证明，回退 L3′ |
| `PartDesign::Fillet` / `Chamfer`、`Part::Fillet` / `Chamfer` | 552 / 118 / 111 / 24（按 468 行口径统计） | 多产品重叠 | 闭合圆边指纹退化、置入变换目标不可用、重放链与面选面未统一裁决 |

### 1.2 代码级现状核查

- **已落地（P1-5 P0/P1/P2/P3，提交 `a57bf270`、`607775c0`、`e55568db`）**：
  - faijs 脚本面有 `cad.edgeN(shape, n)` / `cad.faceN(shape, n)` / `cad.vertexN(shape, n)`（1 基，返回可建模子 Shape）；`cad.fillet/chamfer` 的 `resolveEdgeInputsToHandles` 接受 Edge Shape，不要求 `topoJournal`。
  - `src/feature-translate.ts` 已对 `Surface::Filling`、直接导入基座上的 Fillet/Chamfer 发射 `cad.edgeN/faceN/vertexN`；`src/codegen.ts` 的 G3-1 链头重定向跳过含 `cad.edgeN(` 的调用。
  - 当前直接导入判定为 `codegen.ts` 的 `isDirectImportVar(v)`：只接受未被 `cad.place(...)` 包装的单条 `import_brep` 结果变量或 `frozenCallOverrides`；`cad.place(import_brep(...))` 目标直接落 `*-target-ordinal-unproven`。
- **尚不存在 / 未接入**：
  - `src/fcstd-element-map.ts`（离线解析 `StringHasher.Table.txt` / `<Obj>.Shape.Map.txt` / `<Sub shadow>`）不存在；
  - `src/feature-translate.ts` 的 `propLinkSub` 只读 `value ?? sub`，丢弃 `shadow`，无 `propLinkSubEntries`；
  - `src/edge-remap.ts` 的 `edgeFingerprint` 仅用两端顶点坐标量化，闭合圆等 `<2` 顶点边直接判退化；重放 op 集有限；
  - 参数化目标（L1/L2）的“候选子形状序号与源 `.brp` 子形状序号一致”证明尚未实现；
  - 无统一的 `dressup-edge-verdict.ts`，Fillet/Chamfer 的 `chained-dressup`、`transformed-base`、`non-edge-sub`、`non-partdesign-base` 等策略短路仍在；
  - `Binder/SubShapeBinder` 的 `Support` 子元素读取与静态表达式发射未实现。

### 1.3 与既有方案的关系

- 本方案**不重复** P1-5 §2 的 P0 API 契约；只在已有 `cad.edgeN/faceN/vertexN` 上扩展“哪些目标、哪些子元素能被静态证明可发射”。
- 本方案承接 2026-12-26 方案的 C1/C2/C3 通道，但把任务拆成可独立提交的 4 步（S0–S3），先做只读离线证据与签名证明，再做 Binder/Filling/dressup 接入，最后才放开 P2 策略门。
- 若 faijs 拓扑重构尚未交付持久 `(origin, role)` 角色表，则 C1 通道实现为**离线证据提取与白名单判定**，发射端先走 C2 序号证明 / C3 几何谓词；不得为了提前接 C1 自造角色前缀。

## 2. 统一抽象：静态子元素引用（Static Subelement Reference）

新增纯函数裁决层，输入是“源 FCStd 对象名 + 子元素类型 + 1 基序号 + 目标对象的转换期发射计划”，输出仅为以下确定结果之一：

```ts
export type StaticSubelementVerdict =
  | {
      kind: 'shape-expression';
      expr: string;                 // 如 cad.faceN(Base001, 6) / cad.edgeN(cad.place(Base001), 3)
      evidence: 'direct-import-ordinal' | 'placed-import-witness' | 'parametric-ordinal-witness' | 'topo-lineage' | 'geom-selector';
    }
  | { kind: 'fallback-l3'; reason: string }; // 精确 reason，走 frozenShapeFallback
```

**硬性约束**：

1. 裁决是纯转换期静态判定；禁止在生成脚本里出现 `try/catch`、运行期索引探测、`hint` 打分或多候选回退。
2. 返回 `shape-expression` 前必须同时满足：目标变量已生成且在其之前；子元素序号/选择表达式在排练门（同核 `evaluateHandlePair`）与 FreeCAD v2 parity 均验证通过；失败立即回退 L3′ 并写确定 reason。
3. 任何无法解析的 `LinkSub`/`LinkSubList`/`PropertyStringList` 形态（空、复合 `Edge1|Edge2`、非数字、缺目标）**不得静默丢弃**，必须整对象回退 L3′。
4. 一个对象有多个子元素引用时，逐项裁决；任一项失败则整个对象回退 L3′（不做部分发射造成引用集不完整）。
5. 发射表达式不得重复调用 `import_brep`：若目标位于 `cad.place(import_brep(...))`，必须复用已绑定的变量；若现有代码只有内联表达式，先在 codegen 中把目标绑定为变量，且保证该变量只被求值一次，import 调用计数不增加。

## 3. 证据通道与优先级

固定按以下短路顺序裁决（先精确、后几何，任何一步失败继续下一步；全部失败回退 L3′）：

### C1：离线 ElementMap 持久来源证据（无序号依赖，最高优先）

- 新建 `src/fcstd-element-map.ts`，纯 TypeScript 只读解析 FCStd zip 内：
  - `StringHasher.Table.txt`（`#<id>` → 可读历史 token）；
  - `<Obj>.Shape.Map.txt`（`BeginElementMap v1`，`MappedName ↔ IndexedName(EdgeN/FaceN/VertexN)`）；
  - `<Sub shadow="...">`（新增 `propLinkSubEntries` 读取，保留现有 `propLinkSub` 接口兼容）。
- token 映射采用白名单：只有经 FreeCAD 源码核对 + 本机 FreeCAD 26.3.0 夹具实测确认的 `g<k>` 草图几何、`SKT`、`XTR`、`FLT`、`FAC` 等 opcode 才转成结构化 witness；未登记 token → `unknown`，不编造。
- 若 faijs 已交付持久 `(origin, role)` 与角色支持表：要求该 `EdgeN` 映射到唯一 `(origin, role)`、几何身份与冻结 `.brp` 目标边逐项一致、role 在支持表内、不存在 split 多义 → 发射 `{ kind:'edge', origin, role }` 形态。
- 若 faijs 持久角色表未交付：C1 输出仅作为**离线证据**（用于提升 C2/C3 的确定性），不直接发射，转下一步。

### C2：子形状序号静态见证（ordinal witness，当前可先落地）

目标分为三类：

1. **直接导入变量（已落地，保留）**：`isDirectImportVar(v)` 为真 → `cad.edgeN(v, N)` / `cad.faceN(v, N)` / `cad.vertexN(v, N)`；目标必须由同一 `.brp` 资产直接导入且无变换包装。
2. **带 `cad.place` 的导入变量（本方案新增）**：
   - 新增 `src/subshape-witness.ts`：把转换期排练/求值得到的候选 Shape 的 `getSubShapes('edge'|'face'|'vertex')` 逐序号与源 `.brp` 对应子形状做签名比对：数量一致；每条曲线/曲面类型 + 端点/圆心/轴/半径/包围盒/面积/长度/orientation 在现有 `GATE_TOLERANCE` 内一致；带 Placement 时比较对象是“源子形状经同一 Placement 变换后的签名”，或比较局部签名并要求发射端 `cad.faceN(placedVar, N)` 的子形状与源保存态序号一致。
   - 只有签名序列全等才允许 `cad.edgeN(placedVar, N)`；否则回退 `static-subelement:placed-signature-mismatch:<kind><N>`。
3. **参数化 L1/L2 目标（新增）**：
   - 在转换期用与发射完全相同的 op 链重放/排练得到候选目标 Shape；逐序号比较其子形状签名序列与源对象 `.brp` 子形状序列；数量与逐项几何签名一致才允许 `cad.faceN(vTarget, N)`/`cad.edgeN(vTarget, N)`/`cad.vertexN(vTarget, N)`。
   - 若序号不一致但 C1 给出了 `(origin, role)` 且 faijs 支持 → 用 C1；否则转 C3；都失败回退 `static-subelement:ordinal-unproven`。
   - 不得用 `edgeN` 绕过 `edge-remap` 的漂移检测：已有重放链 `ok:false` 的样本仍按原规则回退，只有上述签名序列全等证明成立的才走 C2 序号发射。

### C3：确定性几何谓词 / 曲线类型感知身份键（补充覆盖）

1. **升级 `src/edge-remap.ts` 的边身份键**：
   - 直线：两端点规范化（字典序 + 容差吸附）+ 长度；
   - 圆弧 / 整圆：圆心 + 规范化轴方向（反轴取字典序小者）+ 半径 + 起止角区间；整圆标 `closed:true`，**删除 `vertexCount < 2` 判退化的规则**；
   - bspline / bezier / 椭圆等：按弧长参数均采 N 点（含端点；N 由曲线阶次/长度确定）并做正向/反向规范化；
   - 用曲线类型分量的距离矩阵做二分图唯一匹配（匈牙利/最小费用匹配），引用边必须一对一且无歧义；取消 `length + |midpoint|` 单阈值打分。
2. **确定性几何选择器**：对于整圆边、唯一半径/轴/圆心组合、明确位置的平面侧边等，可在转换期枚举候选 Shape 子元素，断言唯一命中且与源目标边集一一对应；发射 faijs 已支持的确定性选择表达式；若 faijs 需要新增选择器接口，先走 faijs 独立方案评审，不在转换器里自造选择器语法。
3. **Face 选面展开（`non-edge-sub`）**：先按 FreeCAD 语义把 `FaceN` 展开为目标边集/面子形状集；要求一次性传入单个 `cad.fillet/chamfer` 调用（禁止拆多次调用），或在 Binder 中作为静态 face 表达式集合发射。

## 4. 接入点与分阶段实施（S0–S3）

### S0：离线 ElementMap 证据解析（只读，不改转换行为）

- 新建 `src/fcstd-element-map.ts`；`src/feature-translate.ts` 增加 `propLinkSubEntries`（`propLinkSub` 委托保持原签名）；保留 `shadow`。
- 提供只读统计脚本/测试：对 468 件归档扫描有多少子元素引用带 `shadow`、可解出 `Shape.Map.txt`、可提取白名单 witness；缺失/损坏/版本不符返回 `{ status:'unavailable' }`，不抛异常。
- 单测：自造/真实 FCStd zip 夹具覆盖 `StringHasher.Table.txt` 读取、`Shape.Map.txt` v1、`shadow` 解析、缺失成员、未知 token。
- 验收：现有全部测试不回归；S0 不发射任何新表达式，不改变 L3′/L1 计数。

### S1：子形状签名见证与 placed import 扩展

- 新建 `src/subshape-witness.ts`（签名提取 + 序列比对 + 变换后比对）；扩展 `resolve` 层（建议新建 `src/static-subelement-resolver.ts`）统一输出第 2 节的 `StaticSubelementVerdict`。
- **S1a**：`Surface::Filling` 与直接导入基底 Fillet/Chamfer 扩展接受 `cad.place(import_brep(...))` 变量：签名全等则发 `cad.*N(placedVar, N)`，并确保 import 调用不被复制。
- **S1b**：参数化 L1/L2 目标接入 C2 签名序号见证（只接受全序列全等；失败回退），不修改既有重放 `edge-remap` 的序列号判断。
- 单测：直接导入全等、placed import 恒等/非恒等 Placement、签名顺序不一致、签名缺失、import 调用计数不增加、目标尚未生成/循环依赖回退。
- 验收：至少 1 个真实带 Placement 的 Filling/Fillet/Chamfer 样本 `import_brep` 不升、roundtrip PASS、FreeCAD v2 MATCH；否则该样本不纳入提交门槛，只保留 fail-closed 单测。

### S2：曲线感知 edge identity 与 Binder 子元素解析

- 升级 `src/edge-remap.ts`（整圆/圆弧/bspline 规范化身份键、二分图唯一匹配）；既有 `edgeFingerprint` 调用点迁移或兼容包装；全量单测覆盖闭合圆、同长对称边歧义、反向参数曲线。
- **Binder / SubShapeBinder**：解析 `Support` 等链接子元素（按真实 XML 形态：`LinkSubList`/`LinkSub`），只接受单个明确 `FaceN/EdgeN/VertexN` 或可静态展开的集合；通过 `StaticSubelementVerdict` 得到子形状表达式后，复用现有 Binder 克隆发射路径；整对象支持、缺少显式 sub、多对象混合引用、无法证明的子选择一律回退 L3′ 并写具体 reason。
- 不凭空新增 faijs binder API：若现有 faijs 算子无法表达子元素克隆结果，保持 L3′，等 faijs API 到位后再接。
- 验收：至少 1 个 `PartDesign::SubShapeBinder`/`ShapeBinder` 样本转出，import 数下降、同核 roundtrip PASS、FreeCAD v2 MATCH。

### S3：统一 dressup 裁决器与 P2 解锁

- 新建 `src/dressup-edge-verdict.ts`，按 C1 → C2 → C3 → `fallback-l3` 返回确定裁决；接入 `PartDesign::Fillet/Chamfer` 与 `Part::Fillet/Chamfer` 翻译器，逐类解除策略短路：
  - `chained-dressup`、`transformed-base`、`non-partdesign-base`、`on-subtractive-base` 仅在裁决器返回 `shape-expression` 且排练门通过时放行；否则维持原回退 reason 或更精确 reason；
  - `non-edge-sub` 按 C3 Face 展开一次性发射，不拆调用。
- 将 `Surface::Filling` 的目标证明统一收口到裁决器（与 P1 直接导入路径行为兼容）。
- 接入 codegen 时检查 G3-1 Body 链头重定向：任何以 `cad.edgeN/faceN/vertexN/edgeN(placedVar)` 锚定基座的调用都不得改指链头；表达式内不得新增重复 `import_brep`。
- 账本：消耗已有 TopoRef/序号的 L1 记 `native`；解析重建（如 Filling）记 `rebuilt` 及既有 `filling-fillSurface`；失败的 L3′ 记 `shape-asset` + `static-subelement:*` 精确 reason；不得出现 `blocked/blocker`。

### 4.1 P2 放行门槛（S3 完成后，2026-12-30 用户决定修订）

2026-12-30 用户明确放行 P2，批量释放 dressup。修订后的口径：

1. S0–S3 均已有提交与单测；`fcstd-element-map`、`subshape-witness`、`static-subelement-resolver`、`dressup-edge-verdict` 均有明确失败 reason 覆盖；
2. 真实产品验收类：闭合圆/圆弧 dressup、Binder/SubShapeBinder、参数化目标签名序号证明均已通过；**placed import 子元素类**全量扫描 527 件真实 FCStd 为 0 命中，S1a 投机实现及合成单测已删除，登记为**不可达/不适用**，不再作为 P2 阻塞门槛（未来真实语料若出现再按实际样本重新实现并取证）；
3. 所有改动产品 `import_brep` 不升，目标样本 roundtrip PASS、FreeCAD v2 parity MATCH，新增 MATCH 已写入 `scripts/roundtrip-pass.txt`；
4. **P2 已放行**：批量释放 dressup 以 **TopoKey/TopoJournal 持久拓扑身份**优先（转换期读取候选 Shape 的 live journal 角色并发射 `cad.topo`），C2 全序列序号见证 / `edge-remap` 仅作兜底；所有发射仍须通过同核等价门，失败 fail-closed 回退既有路径。P3-1 平面 wire/edge 重建继续独立并行。

## 5. 红线与已证伪做法（不得重犯）

- **零运行期尝试**：生成的 faijs 脚本不得包含 `try/catch`、运行期 `edgeRef` 序号探测、失败后换选择器、几何 `hint` 打分回退。裁决全部在转换期完成。
- **不得绕过 `edge-remap`**：`edgeN` 只用于“固定 BRep 或签名序列已证明全等”的目标；参数化链仍须通过既有 `edgeRemap` 或持久 `TopoRef`。
- **不得静默降级/丢弃子元素**：`propLinkSub` 不得继续丢弃 `shadow`；`Support`/`BoundaryEdges` 中不支持的 sub 必须整对象回退并记录 reason，不部分发射。
- **不得猜 ElementMap token**：白名单之外的 opcode/token 只记 `unknown`；`Shape.Map.txt` 缺失或非 v1 返回 `unavailable`，不抛异常中断转换。
- **不得先改 P2 再补证明**：旧版 12-20 错边 RUN-FAIL 与 F-2 闭合圆 8 件 RUN-FAIL 已证明“转换期选对边 ≠ 运行期引用可靠”；先有静态证明和排练门证书，再接翻译器。2026-12-30 P2 放行后按 TopoKey/TopoJournal 持久拓扑身份 + 同核等价门批量释放 dressup，仍不得跳过转换期静态判定或等价门。
- **不提交纯文档**：每步 S0–S3 的代码、测试、文档同一次 commit，推送 `gitcode` 与 `origin` 双远端（push 前先 rebase）。

## 6. 验收矩阵与目标文件

| 阶段 | 新增/修改文件（预计） | 核心单测/夹具 | 真实样本验收 |
|---|---|---|---|
| S0 | `src/fcstd-element-map.ts`、`src/feature-translate.ts`（`propLinkSubEntries`）、测试 | zip 解析、shadow、Map v1、缺失/损坏 | 只读覆盖率报告，无行为变化 |
| S1 | `src/subshape-witness.ts`、`src/static-subelement-resolver.ts`、`src/feature-translate.ts`、`src/codegen.ts` | 签名序列全等/不等、placed transform、import 计数 | 带 Placement 的 Filling/Fillet/Chamfer 各 1 例 |
| S2 | `src/edge-remap.ts`、Binder 翻译器、测试 | 闭合圆/圆弧/bspline 身份键、二分图唯一性、Binder sub 解析失败理由 | SubShapeBinder/ShapeBinder 至少 1 例 |
| S3 | `src/dressup-edge-verdict.ts`、dressup 翻译器、`feature-translate.ts`、codegen 检查、测试 | 四类策略门裁决、Face 展开单次调用、no-try/catch 静态扫描 | 闭合圆/链式 dressup 至少各 1 例；P2 放行评审 |

**每步统一门禁**：`npm run build`；相关 vitest；修改样本的 `roundtrip-gate` + FreeCAD 26.3.0 v2 parity；对比修改前后 `import_brepCalls` 不升；每个新 MATCH 立即按编号写入 `scripts/roundtrip-pass.txt`；全量 493 集在阶段收口时补跑。失败一律保持 L3′，并写精确 reason，不以“blocked”拒发。