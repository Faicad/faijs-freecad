# faijs 拓扑体系重构与 faijs-freecad 边血统支持开发计划

- **状态**：方案（未实施）——**须经用户评审通过后方可进入 T0/T1 编码**。
- **日期**：2026-12-26
- **文档性质**：跨仓唯一计划事实源（single source of truth）。涵盖 `faijs`（monorepo 核心包）拓扑体系重构与 `faijs-freecad` 转换器边血统支持。两仓后续实施 PR 均引用本文档的仓内相对路径与 commit hash，不另建平行副本造成漂移；若 `faijs` 仓评审要求本地计划入口，可在 `faijs/docs/plans/` 放一份仅含本文档链接与 commit 的索引指针。
- **仓库与分支**：
  - `C:\my\Faicad\faijs`（分支 `main`，双远端 `gitcode` / `origin`）
  - `C:\my\Faicad\faijs-freecad`（分支 `main`，双远端 `gitcode` / `origin`）
- **最高约束（两仓共同适用）**：
  1. **禁止运行期尝试**：一切 L1/L2/L3′ 选择在**转换期静态裁决**。运行期持久身份解析只做确定性精确查表，禁止“role 查不到就用几何 hint 打分兜底”“选错再换一条”或任何 `try/catch` 重选边。若运行期在 L1 路径失败，说明转换期静态裁决错了（严重 bug），回转换期收紧准入，**禁止**在生成脚本里加运行期兜底掩盖。
  2. **无 block 终态、效果不回退**：修不了的对象按 L1 → L2 → L3′ 择一落地（L3′ `cad.import_brep` 是合法终点），不新增拒发状态；任何改动不得让已 MATCH / 已在 `scripts/roundtrip-pass.txt` 的样本回退，不得放宽容差或改期望事实。
  3. **单一事实源**：拓扑身份、演化账本、角色规范各自只有一个权威定义与写入方；兼容旧接口走显式只读投影/适配器，不双写两套真值。
  4. **内核封装边界**：`occt-wasm` 只封装 OCCT 已有原语，不实现 role/journal/业务判定；内核确需新增纯 OCCT 原语或可选参数时，一次只改一个功能/API、单独提交并配行为差异测试，`faijs` CI 不依赖未发版上游 API（先用 `faijs` 内 L1 已有历史映射接口完成）。`faijs-freecad` 对 faijs 只依赖 `@faicad/faijs-all` umbrella 包，不恢复子包 override、不用 `--legacy-peer-deps` 硬装嵌套副本。
  5. **提交与文档纪律**：改代码前 `git pull --rebase`；每次提交同时推送 `gitcode` 与 `origin`（推送前同步两远端，冲突自行解决，不用 force-push 丢历史）；文档文件名一律 ASCII 小写+连字符；文档与对应代码同一次提交；`faijs` 仓 commit 用英文。`scripts/roundtrip-pass.txt` 铁律：每完成一个 fcstd 样本转 L1 并通过 MATCH，立即按编号顺序插入该文件，并核对 `fixtures/library/MATCH/` 编号桶与清单对齐；`roundtrip-xfail.json` 只收已定位的上游内核缺陷，`xpass` 必须移除。

---

## 0. 原始需求（用户原话）

> @docs/analysis/2026-12-25-current-status-and-next-steps.md  阅读这份文档，分析其中提到的’如何提高参数化比例 第一梯队——边血统‘，其方案是否合理。还有，为何faijs不能兼容freecad的拓扑系统呢？faijs的拓扑其实并没有经过设计，是各种时期、各种需求和模式的杂凑，能否优化faijs的拓扑设计。然后写一份开发计划方案，包括可能的faijs拓扑体系重构，以及在faijs-freecad里支持所谓的边血统。

---

## 1. 结论与三项核心决策

1. **“第一梯队——边血统”的原论证不合理，不能按“首选突破口、把 149/376 拉到 278/376”的预期立项；但“边血统”本身值得做，定位应改为“拓扑正确性底座 + 解开 dressup 策略短路门的配套能力”。**
   - 实测当前归档：MATCH 内 227 件 L3′ 产品中，标为 `edge-lineage-unresolvable` 的对象共 200 个（占 MATCH L3 dressup 624 个的 32.1%；占全口径 678 个的 29.5%）。即使把这一标签**100% 完美解决**，能让整件产品消除 `import_brep`（纯参数化口径）的产品也只有 **5 / 227**（`149 → 154`，39.6% → 41.0%）。
   - 其余 67.9% 的 MATCH L3 dressup（424/624）根本没走到边指纹重映射就被**策略门短路**（`chained-dressup` 239、`non-partdesign-base` 82、`transformed-base` 38、`on-subtractive-base` 35、`non-edge-sub` 30）。所以把瓶颈笼统归为“缺 core API 第 4 条按 lineage/TopoRef 选边”不成立。
   - 就算把**全部** L3 dressup（不论原因）都转成 L1，纯参数化产品的硬上限也只有 **+32 件**（`149 → 181`，48.1%），因为其余 195 件 L3′ 产品还同时携带非 dressup 的 L3 对象。
2. **faijs 不原生兼容（不直接解析/执行）FreeCAD 的 mapped element name / `ElementMap` 格式；但转换期应离线读取 FCStd 自带的 `StringHasher.Table.txt` 与 `*.Shape.Map.txt` 作为来源证据。**
   - FreeCAD mapped name 是 FreeCAD `DocumentObject.Tag` + 私有操作码路径 + `StringHasher` 符号表的联合编码，依赖 FreeCAD 自己的 recompute/`TopoShapeMapper` 历史中间节点；faijs 运行自己生成的 JS 链、支持多内核（occt/brepkit/smlib），中间拓扑路径不存在，硬兼容等于在 faijs 内嵌一套 FreeCAD TNP 引擎并放弃多内核抽象。
   - 但 FreeCAD 1.1 保存的 FCStd zip 内**已经离线携带**符号表和元素映射文件。当前 `faijs-freecad/src` 完全没有读它们，且 `propLinkSub` 丢弃了 `<Sub>` 的 `shadow` 属性。把这部分离线证据转成 faijs 自己的 `TopoKey`（`origin + role`），是转换期静态化解 `EdgeN` 的高价值通道，**不需要**让 faijs 运行时认识任何 FreeCAD 字符串。
3. **faijs 拓扑体系可以也应该优化，但不能推倒重写或再叠加第七套引用类型。** 采用“一个扁平持久身份 `TopoKey`（原生边/点角色，不再用两面 role 对冒充边身份）+ 一个随 `Shape` 函数式传递的不可变账本 `TopoJournal`（替代 4 处旁挂与 `LineageGraph` 的 PartName 反查）+ 一个零模糊兜底的解析入口 + 显式视图 ID 桥”，先影子对拍、再切换内部实现、最后清理旧账本。

---

## 2. 现状核查与评估依据（静态核查与归档复算结果，非实施进度）

> 数据来源：`C:\my\Faicad\faijs`（`70b2fac9`）与 `C:\my\Faicad\faijs-freecad` 当前源码，FreeCAD 1.1.4（本机 `C:\Program Files\FreeCAD 1.1`）实测，以及 `fixtures/{bench,qq,library}` 下 407 个 `product.fai.zip` + `mapping.json` 归档的离线复算。复算口径与文档 §1.2 一致（解压 zip 内 `model/*.fai.js` 查 `cad.import_brep`）。

### 2.1 “第一梯队”收益上限与归因核查

#### 2.1.1 指标口径先厘清

| 口径 | 样本数 | 纯参数化（无 `import_brep`） | L3′（含 `import_brep`） | 说明 |
|---|---:|---:|---:|---|
| MATCH 内 | 376 | **149**（bench 116 / qq 12 / lib 21） | **227**（bench 9 / qq 131 / lib 87） | 文档 §1.2 表的口径 |
| NEAR + MISMATCH 内 | 31 | 4 | 27 | 非 MATCH 桶 |
| 全部归档 | 407 | **153**（bench 119 / qq 12 / lib 22） | **254**（bench 11 / qq 149 / lib 94） | 文档 §3 的“227 / 9 / 131 / 87”实际是 **MATCH 子集**，原文未注明子集口径 |

对象级参数化分布（全部 407 件归档的 `mapping.json`）：

- `parametricLevel` 总计：`datum` 7,915、`native` 6,348、`rebuilt` 604（L2）、`L3-prime` **7,203**、无等级 `null` 383。
- L3′ 对象类型头部：`Part::Feature` **4,039**、`Part::FeaturePython` **1,327**、dressup 四类合计 **678**（`PartDesign::Fillet` 459、`PartDesign::Chamfer` 113、`Part::Fillet` 82、`Part::Chamfer` 24）、`Part::Extrusion` 145、`PartDesign::FeatureBase` 106、`Surface::Filling` 97、`Part::Sweep` 59 等。
- dressup 四类整体 L1 比例：四类总对象 720 个，其中 `native` 仅 **42 个（5.8%）**，`L3-prime` 678 个（94.2%）。问题确实存在且严重，但“占 L3′ 约 9%”说明的是对象数占比，不等于“修它就能让 9% 的产品变纯”。

#### 2.1.2 678 个（MATCH 内 624 个）dressup L3′ 的真实冻结原因

对 MATCH L3′ 中的 **624** 个 dressup 对象按 `reason` 精确归类（各类互斥、合计 624）：

| 大类 | 数量 | 占比 | 是否属于“边身份映射失败” | 代码/原因说明 |
|---|---:|---:|---|---|
| `chained-dressup fallback` | **239** | 38.3% | 否（策略短路） | `feature-translate.ts:4960-4967`（Fillet）、`5047-5055`（Chamfer）：Base 是 Fillet/Chamfer、共享 Base 的 dressup 等直接返回 `shape-asset` 冻结，**根本没进 `edgeRemap` 映射**。 |
| `non-partdesign-base:*` | **82** | 13.1% | 否（策略短路） | `feature-translate.ts:5139`、`:5190` 等：Part 系 dressup 遇到非 PartDesign 基座直接冻结。基座类型分布：`Part::Cut` 18、`Part::Fillet` 14、`Part::Feature` 11、`Part::Extrusion` 9、`Part::MultiFuse` 8、`Part::FeaturePython` 6、`Part::Cylinder` 4、`Part::Box` 4、其余 8。 |
| `edge-lineage-unresolvable:*` | **200** | 32.1% | 部分（且内部分化大） | 见下表细分。 |
| `transformed-base:*` | **38** | 6.1% | 否（策略短路） | `PartDesign::PolarPattern`（24 合计 Fillet/Chamfer 侧）、`Mirrored`、`LinearPattern`、`MultiTransform` 等变换基座一刀切冻结（`feature-translate.ts:4939`、`:5027`）。 |
| `on-subtractive-base:*` | **35** | 5.6% | 否（D2 参数缺陷规避） | `feature-translate.ts:4971`、`:5060`：Pocket/`Part::Cut` 基座因 `LinearSlide` 等 Pocket 参数映射导致的倒角半径报错而规避（注释自认 N-1b 未修）。根因是 **Pocket 参数/方向翻译**，不是边命名。 |
| `non-edge-sub fallback` | **30** | 4.8% | 选择对象不同（Face 选面） | `Base` 含 `FaceN` 引用，`parseEdgeSubs` 返回 `null`（`feature-translate.ts:4990-4998`、`:5067`）。注释担忧“post-fillet 边序漂移”而不敢拆多次调用——这属于**选择展开语义 + 边序漂移**，不是抽象 lineage API 本身。 |
| **合计** | **624** | **100%** | — | — |

200 个 `edge-lineage-unresolvable` 内部再细分：

| 子原因 | 数量 | 实质根因 |
|---|---:|---|
| `unstable-chain` | **70** | `convert.ts:903-926`：链中出现 Pattern/Mirror/Loft/Thickness 或 Base 非 PartDesign 类型时**主动跳过重放**，写入 `ok:false, reason:'unstable-chain'`。也是“根本没尝试找边”的策略跳过。 |
| `degenerate (vertex count 1 / < 2)` | **50** | 转换期 `edge-remap.ts` 指纹器要求边有 ≥2 端点；闭合整圆只有 1 个顶点被当“退化边”拒绝（F-2 实验即改这道门）。不是“边血统解析器”缺引用类型，而是**几何指纹定义错误**。 |
| `chain replay failed`（含 fuse failed / fillet replay failed） | **32** | 转换期重放链本身布尔 fuse 失败或回放 fillet 失败。属于**转换期重放器与运行期算子保真度不一致**，`TopoRef` 救不了重放崩溃。 |
| `fingerprint matched 0 / N (need 1)` | **16** | 真正因几何指纹不唯一或找不到（长度+中点指纹太弱/域漂移）而未匹配上。只占 624 的 **2.6%**。 |
| `Body-less PartDesign base` | **11** | 无 Body 的 PartDesign 特征走单步重放，重放域不含隐式累计链。属于转换期重放模型缺口。 |
| `replay op not supported` | **10** | 如 `Pad/Pocket Type=UpToFirst not replayable`、`chamfer type 2 (distanceAngle / per-edge refs) not replayable`。属于算子/参数重放覆盖不足。 |
| 其余（replay 域漂移、重放 kernel 异常、`Base selection is not an EdgeN set` 等） | **11** | 域漂移或输入引用格式异常。 |
| **合计** | **200** | — |

#### 2.1.3 产品级反事实硬上限（当前 MATCH 376 件、纯参数化 149 件为基数）

“纯参数化产品”判定要求该产品发射脚本中 **`cad.import_brep` 数量为 0**。以下是反事实模拟（假设所列对象被转成 L1 且无任何新失败）：

| 假设修复范围 | 能因此消除全部 `import_brep` 的 L3′ 产品数 | 纯参数化产品变化 | 比例变化 |
|---|---:|---:|---|
| **只把当前标 `edge-lineage-unresolvable` 的对象 100% 修好**（强 oracle） | **5 / 227** | `149 → 154` | 39.6% → **41.0%** |
| 把 `edge-lineage-unresolvable` + `chained-dressup` 全部修好 | 12 / 227 | `149 → 161` | 39.6% → 42.8% |
| 把全部 4 类 dressup 的 L3′（624 个，含 `non-partdesign-base`、`on-subtractive-base`、`non-edge-sub`、`transformed-base`）全部修好 | **32 / 227**（硬天花板） | `149 → 181` | 39.6% → **48.1%** |
| 对照：单独把某单一类型 L3′ 全部修好（100% oracle） | `PartDesign::Fillet` +11；`Part::FeaturePython` +11；`PartDesign::Chamfer` +10；`Part::Feature` +6；`Hole` +4 | 单类型收益都极小 | — |

那 **5 件** oracle 产品明细（目录均在 `fixtures/library/MATCH/`）：

| 样本目录 | 内含 L3′ 对象数 | 阻塞原因 |
|---|---:|---|
| `011` | 1 | `Body-less PartDesign base` |
| `061` | 1 | `Body-less PartDesign base` |
| `067` | 2 | 闭合边 `degenerate (vertex count 1)` |
| `080` | 1 | 闭合边 `degenerate (vertex count 1)` |
| `087` | 1 | 指纹 `matched 0 replay edges (need 1)` |

结构性原因：227 件 MATCH L3′ 产品中，141 件含至少一个 L3′ dressup；**仅 32 件的全部 L3′ 对象都是 dressup**。其余 195 件中，含 1 个非 dressup L3 的 39 件、2 个的 32 件、3–5 个的 49 件、**6 个及以上的高达 102 件**。在 L3′ 上调用 `cad.fillet` 即使能把该 fillet 对象标为 L1，也**不能让整件产品变成零 `import_brep`**——对象 L1 数和产品纯参数化数是两个必须分开报告的指标。

#### 2.1.4 “边血统”原方案本身的五个技术缺陷

1. **预设的 core API 第 4 条“按 lineage/TopoRef 选边”并不是现成或近似现成能力。**
   - 现有 `EdgeTopoRef`（`faijs/packages/core/src/topology/naming/types.ts:48-58`）结构是 `{ kind:'edge', faces: [RoleQualifier, RoleQualifier], hint }`——**只有两条邻接面的 role，没有边自己的 `origin` 和 `role`**。
   - `roleTable` / `LineageGraph` 只传播面（`types.ts:69` 的 `faceEvolution` 全是 face hash/序号）。12-23 计划新加的 `cad.evolution(shape).edges` 是**单 op 快照**（0 基边序号），代码中没有跨 op 的边演化组合（无 `composeEdge…`），也不写回 `roleTable` 或任何持久 `TopoRef`。
   - 后果：chained-dressup 里最常见的“在上一次圆角新生成的边/圆角面上再做倒角”，其相邻新面或新棱根本没有稳定的 `origin + role`，现有 `EdgeTopoRef` **结构上表达不了**。
2. **`cad.edgeRef(shape, N)` 并不是真正的跨特征边血统。**
   - `edge-ref.ts:25-56` 是在**运行期当场**取输入 shape 的第 N 条边、找到它两侧相邻面的 `RoleQualifier`、临时拼一个 `EdgeTopoRef` 返回；随后在 `fillet` 内又把这个 ref 还原成同一 shape 上的边 handle。
   - 它没有给边赋予新的持久身份，只是把“静态查一次序号 N'”变成“运行期再做一次 `ordinal → 两面 role → roleTable 查 hash → 邻接边求交 → 长度/中点 hint 决胜`”。链路更长、失败点更多（无 `roleTable` 直接抛 `E_TOPO_NO_ROLE_TABLE`、邻面无 role 抛错），而**序号 N' 本身的正确性仍完全依赖转换期 remap**。
3. **已有负结果实验直接反驳“换个选边包装就能落地”的乐观假设。**
   - `docs/analysis/2026-12-20-p1-fixes-lineage-ab.md`：固定输入形状与 N'，只换定位方式，6 件中 **3 件 RUN-FAIL、其余 3 件面线错位**；放开几何 hint 或只换引用写法并未修复，反而暴露定位规则本身的误杀。
   - G3 实验：关掉几何 hint 只走 role 对后 14 个 remap 全过，带几何 hint 的 32 个全灭——**role 匹配与几何 hint 打分互相冲突**，说明运行期混合解析不可信。
   - F-2 实验：去掉 `vertexCount < 2` 门禁，63/63 闭合圆边在转换期匹配成功，运行期却 **8 件 RUN-FAIL**（7 件邻面无 role lineage、1 件 EdgeN 裸索引错）。证明**转换期选对边 ≠ 运行期引用能选中**。
4. **与仓规“禁止运行期尝试”冲突。**
   - 现有 `resolveEdgeTopo`（`resolve-edge.ts:108-141`）在 `facesA × facesB` 多候选时用 `bestEdgeByHint`（`length + |midpoint diff|`，阈值 `HINT_MARGIN = 1e-6`）打分决胜；`resolveFaceTopo`（`resolve-face.ts:216-233`）有 `geometric-fallback` 全形状几何打分兜底。
   - 若把核心 API 第 4 条建立在 `EdgeTopoRef` + hint 上，等于让运行期根据参数变化后的几何距离“猜”该选哪条边——这正是项目 AGENTS.md 明令禁止的运行期尝试，也是 12-20 错边 RUN-FAIL 的来源。
5. **收益排序方法忽略了“级联与组合瓶颈”。**
   - L3′ 不是按特征类型独立分布，而是**在同一产品里成簇出现**。单类型全修（100% oracle）的产品级增益普遍只有 0–11 件。
   - 很多末端 fillet 之所以选不了边，是因为它的上游基座或上游 Sketch/Loft/Sweep 已先 L3′ 化（`import_brep` 无 role/journal），或者上游链触发了 `unstable-chain`。**只修末端选边而不修上游断点，产品级零 `import_brep` 仍然不动。**

### 2.2 为什么 faijs 不能原生兼容 FreeCAD 的拓扑系统

本机 FreeCAD 1.1.4 实测：创建一个矩形草图 + `Pad` + `Fillet` 后，`Fillet` 的 `Base` 属性在内存里表现为 `(Pad, ['Edge2', 'Edge5'])`，落盘到 FCStd 的 `Document.xml` 为：

```xml
<LinkSub value="Pad" count="2">
    <Sub value="Edge2" shadow=";#10:2;:G;XTR;:H1074:7,E.Edge2"/>
    <Sub value="Edge5" shadow=";#11:2;:G;XTR;:H1074:7,E.Edge5"/>
</LinkSub>
```

FreeCAD 1.0+ 拓扑命名（TNP）机制由四层组成（源码见 `FreeCAD/src/App/ElementMap.cpp`、`ComplexGeoData.cpp`）：

- **显示/兼容序号 `value="Edge2"`**：当前 Shape 的 1 基索引名（`IndexedName`）。
- **映射名（`MappedName`）与 `shadow` 后缀**：形如 `#10:2;:G;XTR;:H1074:7,E.Edge2`。由 `ElementMap::encodeElementName`（`ElementMap.cpp:620-694`）生成：
  - `#10` 等 `#<id>` 是 `StringHasher` 分配的字符串符号 ID（`hashElementName` 把长历史路径哈希成短引用）；
  - `H1074` 是 **16 进制 Tag**：`0x1074 = 十进制 4212`，实测同一条边 `getElementHistory` 返回 `(4212, 'g1v11;SKT', ...)`——即 FreeCAD `DocumentObject` / 中间 Shape 的历史 `Tag`；
  - `;G;XTR;`、`:M;FLT;`、`:FAC;` 等是 FreeCAD `TopoShape` 各 Feature 执行时写入 `TopoShapeMapper` 的操作码/模式路径（拉伸、修改、布尔、圆角等）与 `:7` 子元素下标后缀。
- **符号反哈希表**：`StringHasher` 的字符串表落盘在 FCStd 根目录的 **`StringHasher.Table.txt`**（`Document.xml` 内 `<StringHasher2 file="StringHasher.Table.txt"/>` 指向它；`Document.cpp:1216` 恢复）。没有这张表，`#10` 无法还原为 `'g1v11;SKT'` 等可读历史。
- **元素映射表与属性引用**：每个 Shape 成员旁边的 **`<Obj>.Shape.Map.txt`** 保存 `BeginElementMap v1` 格式的 `ElementMap`（`ComplexGeoData.cpp:633-657` 写入），含 postfix 字典（实测如 `;:G;XTR;:H1074:7,E`）、`MappedName ↔ IndexedName(EdgeN)` 映射及父子层级关系。运行时 FreeCAD 用 `getElement(name)`、`getElementIndexedName(mapped)`、`mapSubElement` 沿这条 mapper 链把名字解析到当前子形状。

**faijs 运行期不能原生消费这套命名的四个结构性原因：**

1. **历史图节点根本不存在。** FreeCAD mapped name 的每一段路径指向 FreeCAD `recompute` 过程中 `TopoShapeMapper` 记录的中间 `TopoShape` 及其 `Tag`（如草图内部 tag、各次 `makeElement*` 的中间对象）。faijs 执行的是自己生成的 JS 语句（`cad.createSketch` / `cad.profile` / `cad.extrude` / `cad.fillet`），产生的中间 Solid 是由 faijs 算子直接构造的，**没有 FreeCAD 的 `Tag` 和 opcode 节点**。编码路径指向的祖先在 faijs 图里不存在，自然无法“沿路径走回去”。
2. **`StringHasher` 与 `Tag` 是 FreeCAD 文档私有命名空间。** `#10` 只对同一个 FCStd 文档的那张 `StringHasher.Table.txt` 有意义，不是边的几何哈希，跨文档不通用；`Tag` 4212 也是 FreeCAD 内部对象标识，与 faijs 的 `StmtId` / 句柄 hash 毫无映射关系。把 `shadow` 字符串直接塞进 faijs `TopoKey` 或让 faijs 运行期解它，必须把整套 `StringHasher` 存储与 `ElementMap` 反哈希运行时搬入 faijs。
3. **几何与拓扑枚举域不可对齐。** 即便只看 `EdgeN` 序号：FreeCAD 的 `TopTools_IndexedMapOfShape` 枚举序、refine/`removeSplitter` 合并规则、布尔输入 fuse 顺序、OCCT 版本都与 faijs 运行链不同。仓内 `feature-translate.ts:4926-4929` 注释与 G3-2f 已实测：静态重放结果与运行期在体数、面数、边数完全相同，冻结几何也相同，**运行期边枚举序依然不同**。这是“跨执行器/跨封装不能共享裸序号”的硬证据。
4. **违背 faijs 多内核定位与职责分层。** faijs 面身份明确设计了跨内核通道（`resolve-face.ts:180-189`：先 hash，miss 再 `geomKey`，服务于 occt / brepkit / smlib）。FreeCAD `MappedName` 是 OCCT + FreeCAD 建模器的私有格式。让 faijs 内核层原生兼容它，既破坏多内核中立，又把 FreeCAD 的演进债务永久绑进 faijs 核心。

**结论（什么能兼容、什么不能）：**

- **运行期层：不兼容 FreeCAD 字符串格式。** faijs 内核与 `cad` API 不认识 `shadow`、不解析 `XTR`/`H…` 编码、不读 FreeCAD `Tag`/`StringHasher`。
- **转换期层：充分吸收 FreeCAD 的拓扑命名成果作为静态证据。** FCStd 内自带的 `StringHasher.Table.txt` 和 `<Obj>.Shape.Map.txt` **支持纯离线解析，无需启动 FreeCAD、无需运行期依赖**。转换期把它们与 `<Sub shadow>` 或二进制 `PropertyFilletEdges` 里的边序号结合起来，解出 `EdgeN` 的来源（源自哪段草图几何/哪个特征的哪类派生边），再映射成 **faijs 自己的 `TopoKey`**。这才是正确意义的“兼容 FreeCAD 拓扑信息”。

### 2.3 faijs 拓扑“杂凑”的代码级证据（为什么值得重构）

用户的判断与源码现状一致：faijs 拓扑在 2026 年 9–12 月经历至少四轮独立需求（语义面 role 命名 → CadQuery 选择器 → `TopoRef` 四类型 → lineage DAG / 12-23 evolution 快照 / GUI 拓扑树 ID），每次都是加一套并行结构并叠补丁，未统一底座。具体清单：

| # | 杂凑表现 | 源码位置与事实 |
|---|---|---|
| 1 | **边的输入/引用形态 ≥7 种，互不通约** | `cad.fillet`/`chamfer` 的 `edges` 同时接受：① `TopoRef`（内部又被 `EdgeTopoRef.faces` 两面 role 对绑架，`fillet.ts:101-104` 硬校验 `faces.length === 2`）；② selector 字符串（`">Z"` 等，`resolveEdgeSelection`）；③ `Selection` 对象（`selection.ts`，持当前 owner handle，注释明说“不能持久化”）；④ Edge `Shape`（`isSame` 校验属于 target）；⑤ `'all'`；⑥ `allowOrdinals` 开关下的 `number`（`chamfer.ts:78`）；⑦ GUI 场景选择键（`identity.ts` 的 `ReferenceId = topology\|face\|o1.f1`、`EdgeId = o1.e1`）。GUI 点选与建模 API 之间没有持久身份桥。 |
| 2 | **序号 0 基 / 1 基混用且注释自相矛盾** | `edge-ref.ts:24` 用 1 基（`ord < 1` 抛错、`edgeOrdinals` 存 1 基）；`lineage-resolve.ts:105` 也按 1 基取 `ctx.edges[ordinal - 1]`；但 `evolution-types.ts:31` 的 `EdgeSubShapeEvolution` 明写 **0 基**边序号；`identity.ts:26-28` 里 `ShapeId` 示例 `o1.f0`（0 基）而 `FaceId` 示例 `o1.f1`（1 基）。`fillet.ts:99` 报错提示写“检查边 ordinal 是否从 1 开始”，但 `fillet` 精度链主路径根本不吃裸 number，而是把 number 落进 `else` 强转 `EdgeTopoRef` 导致解析失败。 |
| 3 | **`origin`（`StmtId`）绑定源码行号** | `direct-executor.ts:1162` 生成 `id: s${unit.lineNo}`，`metadata-extractor.ts:2220` 也是 `asStmtId('s' + spec.line)`。在脚本前面插一行、格式化换行、或特征树按用户既定需求把一行链式调用“显示展开、单行写回”为多行，**所有下游 `FaceTopoRef.origin` 与 `roleTable` 的 key 全部改变**。行号是排版属性，不是特征身份。 |
| 4 | **同一血缘/演化事实有 ≥5 处并行载体，且类型/解释不一致** | ① `ShapeSlot`/`shape.ts:241-244` 的 `roleTable`；② 同处的 `faceEvolution`；③ 同处的 `evolutionSource`；④ 同处的 `evolution`（最近 op 快照）与 `Shape` 上的 `evolution`；⑤ `topology/naming/lineage.ts` 里另建的 `LineageGraph`（`nodes` + `byPart` + `byStmt` + 按 Shape 弱引用索引四张表）。`LineageValue` 类型是 `string \| string[] \| { geomKey, ... }` 混型，消费端靠 `typeof v === 'object' && 'geomKey' in v` 窄化（`lineage-resolve.ts:65-70` 注释自认 TS `never` 强转遗留）。`faceEvolution` 在 `lineage.ts:101-114` 按 Map 当“序号→序号数组”解释，而 `lineage-resolve.ts:93` 遇到非 Map（HashEvolution 对象）直接置 `undefined` 走 `no-evolution` 失败。 |
| 5 | **同名 API/概念一名多义** | `api-namespace.ts:218-220` 把 `evolution`、`history`、`lineage` 三个名字指向**同一个函数** `evolution`（返回单 op 快照）；而 `topology/naming/lineage.ts` 的 `LineageGraph` 又是“跨语句谱系 DAG”，同名不同物。`LineageEdgeOrdinal`（1 基）与 `EdgeSubShapeEvolution`（0 基）都自称 lineage/edge ordinal。 |
| 6 | **`LineageGraph` 反查路径靠猜** | `lineage.ts:475-482` `nodeConsuming(part)` 遍历 nodes 返回**第一个** `inputs` 含该 `PartName` 的节点：若同一变量被分支复用（如一个 Sketch/Pad 结果同时喂两条特征支路，或 `Part::Cut` 两侧复用）或变量重赋值 `p = f(p)`，谱系会走到错误的消费者节点。`lineage-resolve.ts:96` 对多输出只取 `consumer.outputs[0]`；`:133` `node.evolution.get(o) ?? [o]` 把**演化表里查不到的序号默认当成“原样保留”**——已删除或未追踪的实体被伪造为存活。 |
| 7 | **解析器含运行期模糊兜底与分发漏洞** | `resolve-edge.ts:55-58` `facesForQualifier` 给 `resolveFaceTopo` 传空 hint `{kind:'face'}` 走 `resolve-face.ts:217` 的全形状打分兜底；`resolve-edge.ts:108-123` 用两侧多面笛卡尔积 + `length/distance` `1e-6` 边际决胜（单位相关、对称边不可分、面 1→N 分裂后产生组合噪声）。`resolver.ts:36-44` 用 `if face / else if edge / else if vertex / else` 分发——**任何未知 `kind` 都会被静默送进 `resolveDerivedFaceTopo`**。 |

**判断**：这些问题不是“缺一个按 lineage 选边的 API”造成的局部不便，而是**身份（identity）、引用（reference）、查询选择器（selector）、瞬态句柄（handle）、视图行 ID（view id）五个概念没有分离**的系统性后果。继续在当前结构上叠 `edge-lineage-unresolvable` 补丁，只会增加新的混合解析路径与新的静默错边风险。

---

## 3. 目标架构：faijs 拓扑体系重构方案

### 3.1 设计原则与概念分层

把五个被混用的概念显式分层，各自只允许一种权威表示：

| 层 | 概念 | 生命周期与作用域 | 权威类型 | 明确禁止 |
|---|---|---|---|---|
| L0 | 内核子形状句柄 `BrepHandle` | 单次运行、单个 Shape 实例 | `BrepHandle`（或内核 handle id） | 写进脚本源码当跨会话身份；跨 op 不验证直接用 |
| L1 | 持久拓扑身份 `TopoKey`（用户侧引用 `TopoRef`） | 跨特征、跨参数重算、可序列化进脚本 | 扁平 `{ kind, origin, role }`（见 §3.2） | 包含运行期 handle/hash；包含模糊打分 hint 决策 |
| L2 | 确定性查询选择器 `Selection` / selector string | 当前 Shape 快照上的一次显式查询 | 现有 `Selection` / selector 语法 | 作为“持久身份失败后的运行期兜底”偷偷换用 |
| L3 | 演化/追踪账本 `TopoJournal` | 随 `Shape` 值传递，记录 L1 `TopoKey` → 当前子形状集合 | 不可变结构（见 §3.4） | 按 `PartName` 反查消费者；未映射默认透传 |
| L4 | 视图/场景行 ID（`ReferenceId`/`FaceId`/`EdgeId`） | GUI 拓扑树、当前场景 occurrence 快照 | `identity.ts` 现有品牌类型（不改格式） | 与 `TopoKey` 混用；直接被 `fillet` 当持久身份吃入 |

配套确定性规则：

- **内部统一 0 基 `ordinal`**（内核 `getSubShapes` 数组下标）。仅在对外兼容旧 1 基接口（如旧 `edgeRef` 参数）的边界函数做一次显式转换，变量名带 `1Based` 后缀；新增代码禁止裸 `ord` 不注明基准。
- **精确优先、零静默兜底**：持久 `TopoRef` 的解析在运行期只做 `TopoJournal` 精确查表与 target 子形状归属过滤（`isSame`），O(匹配数) 完成，**没有任何几何打分函数参与选边**。解析不到就是明确报错，由转换期准入保证 L1 脚本不会发生这种解析不到。
- **显式查询不是兜底**：手写脚本用 `shape.edges('>Z')` 或 `cad.edges(shape, sel)` 属于用户明确请求的几何查询，继续完整支持（reloft/revolve 无 role 链也能用），但它与“持久 `TopoRef` 失败后的 fallback”严格区分。

### 3.2 统一身份 `FeatureOrigin` 与扁平 `TopoKey` / `TopoRef`

新增品牌类型与扁平引用结构（落在 `packages/core/src/topology/identity/` 新目录，旧 `topology/naming/types.ts` 类型逐步收敛到此处）：

```ts
// 稳定的出生锚点：不再默认等于行号 StmtId
export type FeatureOrigin = string & { readonly [__featureOrigin]: unique symbol }

// 三种子形状共用一个扁平身份结构
export type TopoKeyKind = 'face' | 'edge' | 'vertex'
export interface TopoKey {
  readonly kind: TopoKeyKind
  readonly origin: FeatureOrigin
  /** 出生角色或确定性派生角色，例如 "wall:0"、"prof-top:2"、"fillet-face:<code>" */
  readonly role: string
}

// 持久 TopoRef 与 TopoKey 同构（为兼容现有 API 类型名保留 TopoRef 名称）
export type TopoRef = TopoKey & { readonly kind: TopoKeyKind }
```

**`FeatureOrigin` 生成规则（消除行号脆弱性）：**

1. 提供显式锚点入口：语句元数据支持可选 `originKey`（或由 `cad.withOrigin('...')` / 脚本首部注解声明）。faijs-freecad 生成代码时为每个参数化特征静态指定 `originKey = "fcstd:" + encode(FcstdObjectName)`（使用 FCStd 内部 `Name` 而非可改 Label，转义非字母数字字符；同一对象恒定）。
2. 未显式指定 `originKey` 的手写脚本：由语句编译/执行单元按**AST 逻辑语句序号与绑定路径**生成稳定 id（例如 `stmt:<语句序号>:<绑定序号>` 或已存在的变量名 `var:<左值名>`），**不再使用物理行号 `s<line>`**。保证：插入空行/注释/无关缩进、把一行 `cad.pad(cad.sketchOnPlane(...))` 展开成两行并写回，`origin` 不变。
   - 边界：若在同一语句块内**新增/删除一条前置语句**，AST 语句序号仍会变。为解决这一常见编辑操作，优先规则改为：**有左值赋值 `const pad = ...` 时默认 origin = `var:<变量名>`**（变量改名才变，插行/换行/链式展开均不变）；只有无左值或匿名内联调用才回退到 AST 语句路径。转换器生成的 `let pad_3 = ...` 天然有稳定左值，且我们显式注入 `originKey` 更稳。
3. `StmtId`（`s<line>`）保留给 `ExecutionAnchor`、断点 hook、`beforeStatement`/`afterStatement`（`direct-executor.ts:1213/1333` 外部消费者不破坏），内部维护只读映射 `StmtId ↔ FeatureOrigin`，`roleTable` 兼容投影可接受以 `StmtId` 查询，但内部存储与 `TopoKey.origin` 一律用 `FeatureOrigin`。

**旧四类 `TopoRef` 的归并方式：**

- `{kind:'face', origin, role, hint}` → 直接成为新 `TopoRef`（`origin` 升级为 `FeatureOrigin`，`hint` 标记 `@deprecated 仅诊断展示用，运行期解析忽略`）。
- `{kind:'edge', faces:[...]}`（旧两面 role 对）→ 不再出现在新脚本；内部保留 `legacyEdgeRefAdapter` 仅用于运行存量手写测试/用户脚本一个版本周期，适配规则改为**确定性邻面精确交集**（见 §3.5），禁止 hint 打分。faijs-freecad 从本项目起不再发射旧 `{faces:[...]}` 结构。
- `{kind:'vertex', faces, hint}` → 同样新增**原生顶点 `(origin, role)`**（由棱端点/草图点角点角色派生），旧 `faces` 对走 legacy adapter。
- `DerivedFaceTopoRef`（`kind:'derived-face'`）→ **从 `TopoRef` 联合类型移出**，改为普通显式查询构造函数 `cad.betweenFaces(target, faceA, faceB): Selection`（内部按法向/位置确定性查询并返回 `Selection`）。修复 `resolver.ts:42` 把未知 kind 丢给 derived 的分支缺陷：新解析器用穷尽 `switch` + `default` 抛 `E_TOPO_UNKNOWN_KIND`。

### 3.3 原生边/顶点角色体系（让边有自己的身份）

重构的**核心新增能力**不是再写一层 ref 包装，而是给边和顶点建立**确定性的角色命名与传播规范**。角色字符串规范集中定义在 `packages/core/src/topology/journal/role-spec.ts`（唯一事实源，文档、测试、算子实现共用）。

约定角色字符串里的局部索引 `i` **一律 0 基**（对齐现有 `wall:0` 语义），与 FreeCAD 的 1 基转换只在转换器侧做一次。

| 来源算子 | 面角色（沿用并补齐语义） | 边角色（新增原生定义） | 顶点角色（新增） |
|---|---|---|---|
| `extrude` / `pad` / `pocket`（直拉伸） | 底面 `cap:bottom`、顶面 `cap:top`、第 i 段轮廓侧壁 `wall:i` | 底轮廓第 i 段边 `prof-bottom:i`；顶轮廓第 i 段边 `prof-top:i`；第 i 个轮廓顶点拉出的侧棱 `side-edge:i` | 底轮廓第 i 顶点 `corner-bottom:i`、顶轮廓 `corner-top:i` |
| `revolve` | 旋转壁 `rev-wall:i`、端盖等 | 母线第 i 段对应圆边/轮廓边 `rev-rim:i` 或确定性派生角色 | 同理确定性命名；无法唯一命名的内部交点不强行赋 role |
| 布尔 `fuse` / `cut` / `common` | 继承输入面 role（经内核 modified/unchanged 映射） | **保留边**：继承原 `(origin, role)`；**布尔新生交线边**：`origin` = 本次布尔语句 `FeatureOrigin`，`role` = `xsect:<originRoleCodeA>~<originRoleCodeB>`（由产生该交线的两个面来源角色编码确定性拼成） | 继承或按两/三面角色交点确定性命名 |
| `pattern` / `mirror`（阵列/镜像） | 第 k 实例面角色派生 `<原role>@inst:<instCode>`（`instCode` 为该实例相对基准变换矩阵的定精度规范化编码，随变换本身而非枚举数组下标确定，增删其它实例不漂移） | 同步派生 `<原edgeRole>@inst:<instCode>` | 同理 |
| `fillet` / `chamfer`（dressup） | 未改面继承原 role；**新圆角面** role = `fillet-face:<parentEdgeCode>`（parentEdgeCode 为被加工原边 `TopoKey` 的规范化编码摘要） | **未改且存活的原边**：继承原 `(origin, role)`；**被圆角消耗的原边**：标记 `consumed`（新 shape 不持有该 role）；**圆角新边界边**：`origin` = 本次 dressup 的 `FeatureOrigin`，`role` = `fillet-rim:<parentEdgeCode>:a` / `:b`（若内核拓扑能确定性区分两侧邻面则命名 a/b，否则合并为 `fillet-rim:<parentEdgeCode>` 且仅在集合语义下消费） | 圆角新生顶点按所属 `fillet-face:<code>` 角点确定性派生，不确定则不赋单一 role |

关键规则与禁区：

1. **禁止 `gen:fillet:<生成枚举下标>` 作为持久角色**：`role-name.ts` 现有的 `generated: (feature) => gen:${feature}:${index}`（`role-name.ts:63`）用的是当轮生成面枚举下标，参数变化后第 0 个生成面不一定是原来的圆角面。新角色码必须由**父元素身份**派生（如父边规范字符串的短哈希 `sha1(text).slice(0,12)` 或转义可读串，冲突时附加由父角色决定的确定性后缀，绝不用生成数组下标）。
2. **内核历史映射从哪来**：通过 faijs 已有的 `getBrepApi()` L1 接口读取 OCCT `BRepAlgoAPI` / `BRepFilletAPI_MakeFillet` 历史（`Modified`/`Generated`/`IsDeleted`）的索引化原语（仓内 12-23 计划已接 `edgeModifiedIndexed` / `edgeGeneratedIndexed` / `faceModifiedIndexed` 等，见 `evolution-query.ts`）。内核只提供“第 i 个输入子形状对应哪些输出子形状”的**原语关系**，role 派生与 journal 写入全在 `faijs` TS 层完成。
3. **1→N 分裂与“未找到绝不默认透传”**：账本每个 `(origin, role)` 对应状态为 `alive(handles)`（恰好 1 个）/ `split(handles)`（≥2 个子实体）/ `consumed`（或从活映射移除并记入 consumed 集合）。任何旧代码逻辑里类似 `?? [o]` 的“查不到当不变”写法一律删除。`split` 状态下，普通单值消费返回 `E_TOPO_AMBIGUOUS`；只有当调用方显式声明“整条原棱语义”并传 `expandSplit: true` 时才返回全部子边——faijs-freecad 仅在转换期验证 FreeCAD 引用确为整条棱集合时才允许置该标记。
4. **多内核诚实降级**：若 `brepkit` / `smlib` 某算子不能提供可靠的边级历史映射原语，该算子在该内核上**不给新生边/分裂边绑定伪造 role**（原有可精确继承的 role 照传），持久边 `TopoRef` 在无角色时返回明确 `not-found`。宁可该内核上静态少转 L1，也不跨内核伪造身份。

### 3.4 唯一权威账本 `TopoJournal`（替代五处并行载体）

每个 `Shape` 只新增**一个**内部账本引用（挂在 `ShapeSlot` 的 `topoJournal` 上，与 `Shape` 实例绑定，不再是模块级散表）：

```ts
// 类型统一为结构化条目，删掉 string | string[] | {geomKey} 混型 LineageValue
export interface TrackedEntity {
  /** 当前 Shape 内该角色对应的子形状句柄集合（同 role 可 0/1/N 条） */
  readonly handles: readonly BrepHandle[]
  /** 状态：alive(=1), split(>=2), consumed 仅记入历史墓碑供 deleted 诊断 */
  readonly state: 'alive' | 'split' | 'consumed'
}

export interface TopoJournal {
  readonly faces: ReadonlyMap<string /* `${origin}\0${role}` */, TrackedEntity>
  readonly edges: ReadonlyMap<string, TrackedEntity>
  readonly vertices: ReadonlyMap<string, TrackedEntity>
  /** 最近一次 op 的单步演化快照（仅一份，供 cad.evolution 查询；不另存 evolution 字段） */
  readonly lastOp?: ShapeEvolution
  /** 不可变共享父引用：长链只复制变化项（overlay/persistent 结构），避免 O(depth × roles) 全表拷贝 */
}
```

**传播方式：按 Shape 值函数式直传，彻底废弃 `LineageGraph` 的 `PartName` 反查。**

- 新流程：`propagateJournal(inputs: readonly Shape[], opAnchor: FeatureOrigin, opKind: string, kernelHistory: OpHistoryMaps, explicitRoles?: RoleAssignments): TopoJournal`
  - `cad.fillet(base, ...)` 直接从 `base` 的 slot 拿 `input.topoJournal` 作为输入账本——**不再去全局 DAG 里找“哪个节点消费了 `base` 对应的变量名”**。
  - 多输入算子（`fuse(a, b)` / `cut(a, b)`）：`inputs` 显式传 `[a, b]`，合并两者的 `TopoJournal`（因 `origin` 命名空间不同，跨来源 role 天然不冲突；同 `origin` 的同名 role 出现在两个输入中说明重复引用了同一来源，合并句柄并按 `alive/split` 规则计算）。
  - 边、面、顶点三张 Map 各自用同构的组合函数（`composeTracking(prev, currentOpMaps)`）计算：对上游每个 `(origin, role)`，把其句柄集合映射到本 op 输出句柄集合（经本 op 的 modified/unchanged 映射求像，去掉 deleted），再为 `generated` 的新句柄按 §3.3 规则分配新 role。已 `consumed` 或被删除的原边从活 Map 移除、记入墓碑（仅用于诊断信息），绝不默认映射回自身序号。
- **L2/L3 入口账本行为**：`cad.import_brep`、`cad.profile`（轮廓 bake）等产生的 Shape 携带空追踪 `TopoJournal`（三张表为空、无伪造 origin），因此它们上面的持久 `TopoRef` 精确查表返回空（`not-found` / `no-tracking`），不会误配；它们的几何选择器（`Selection`）照常可用。
- **内存/性能约束（用户本机 8GB、长链 9/14 级 dressup）**：`TopoJournal` 的 Map 使用“父 Map + 本 op 增量 patch（added/updated/deleted 小 Map）”的 overlay 结构，读取时按小表优先再查父链，避免每个 fillet 都深拷贝上万个角色键。句柄数组共享只读引用。提供 `compactJournal(j)` 在需要时扁平化（测试/导出诊断用）。设置性能门禁：20 级 dressup 链的 journal 总增量开销与解析耗时有微基准测试，不允许随链深出现平方级退化。

**旧字段/接口的兼容策略（一个版本周期内完成切换后删除）：**

- `slot.roleTable`：改为**由 `topoJournal.faces` 惰性投影生成的只读 Map**（值格式适配旧 `RoleValue`），仅供尚未迁移的旧消费者读取；代码内部不再以它为写入源。
- `slot.faceEvolution` / `evolutionSource` / `slot.evolution`：停止作为真值双写；如需兼容外部测试读取，以 getter 从 `topoJournal.lastOp` 投影，并在 T3 收尾时连旧 getter 一并清理（先全仓 grep 确认无消费者）。
- `cad.evolution` 保留为规范 API 名；`cad.history`、`cad.lineage` 标 `@deprecated` 并继续委托同一函数（外部脚本不炸，文档只推荐 `cad.evolution`）。`topology/naming/lineage.ts` 的 `LineageGraph` 在 `TopoJournal` 上线后仅作旧 `lineage` DAG 调试适配保留，T3 删除其参与选边/选面的路径。

### 3.5 统一解析入口与 API 收敛

1. **唯一解析函数** `resolveTopoRef(ref: TopoRef, ctx: { shape: Shape, journal: TopoJournal, kernel: BrepApi, expandSplit?: boolean })`：
   - 先校验 `ref` 结构与 `kind`（`'face' | 'edge' | 'vertex'`，其它一律 `E_TOPO_UNKNOWN_KIND`，修掉 `resolver.ts:43` else 漏洞）。
   - 从 `journal` 查 `(origin, role)` 精确取 `TrackedEntity`：`consumed`/不存在 → 抛 `E_TOPO_DELETED`（或 `E_TOPO_NOT_FOUND`）；`state==='alive'` 检查该 handle 属于当前 `shape` 对应子形状类型集合（防跨 shape 串用）后返回；`state==='split'` 默认抛 `E_TOPO_AMBIGUOUS`，显式 `expandSplit: true` 才返回全部。
   - **删除 `geometric-fallback`、`bestEdgeByHint`、`scoreCandidates` 在持久 `TopoRef` 解析路径中的调用**（`resolve-face.ts`、`resolve-edge.ts`、`resolve-derived.ts` 的打分工具只保留给显式几何选择器模块使用）。
2. **`fillet` / `chamfer` 边参数统一归一化**：
   - `edges` 接受：`TopoRef`（新扁平结构）及其数组、旧 `EdgeTopoRef` adapter、selector 字符串（或字符串数组）、`Selection`、Edge `Shape`、`'all'`；内部统一调用一个 `resolveEdgeInputsToHandles(input, edges, ...)` 输出**去重后、已验证属于 `input` 的 `BrepHandle[]`**。
   - 清理错误提示文案：删除误导性的“检查边 ordinal 是否从 1 开始”混用提示；裸 `number` 仅在显式 `allowOrdinals` 兼容路径接受并文档写死基准，不在 BREP 持久引用路径暗转 `EdgeTopoRef`（修掉 `fillet.ts:196-198` 的隐患）。
3. **`cad.edgeRef(shape, ordinal1Based)` 重新定位**：标为 `@deprecated 序号桥`。内部若 shape 有 journal，则直接取第 `ordinal1Based - 1` 条边对应的**原生边 `TopoKey`**（反查 journal 中哪条 `(origin, role)` 指向该边 handle）返回新扁平 `TopoRef`；只有反查不到时才退回 legacy 两面 role 对 adapter（并打 deprecation 警告一次）。新代码不依赖它做跨特征持久身份。
4. **GUI 拾取与 `TopoKey` 双向桥**（打通交互到建模）：
   - 不改 `identity.ts` 现有 `ReferenceId`/`FaceId`/`EdgeId` 字符串格式（避免破坏 3d 场景树），但在 `packages/core/src/topology/journal/view-bridge.ts` 提供：
     - `topoKeyToReferenceId(shape, occurrenceId, key): ReferenceId | undefined`（按 journal 找到该元素在当前 shape 的 0 基 `ordinal`，生成视图行 ID）；
     - `referenceIdToTopoKey(shape, refId): TopoKey | undefined`（从视图行 ID 解析当前快照 `ordinal`，反查 `topoJournal` 里持有该 handle 的 `(origin, role)`，返回持久 `TopoKey`；反查不到返回 `undefined`，GUI 侧可退回即时 `Selection` 查询并明确提示“该边仅本快照可选”）。
   - 这样 GUI 点选一条边做圆角时，能持久引用的一律生成 `{kind:'edge', origin, role}`，实现真正的交互式参数化边选择。

---

## 4. faijs-freecad 侧“边血统”支持设计（转换期静态裁决）

### 4.1 总体原则

转换器不再把“找到运行期第几条边（ordinal remap）”当作唯一手段，而是把每个 Fillet/Chamfer 的边引用交给一个**纯函数静态裁决器 `decideDressupEdges`**，按下列优先级短路求值，输出**可确定执行的表达式 AST 参数**：

```ts
// 裁决器只返回三种确定终态之一（纯函数、同步，无任何运行期回退开关）
export type DressupEdgeVerdict =
  | { kind: 'topo-refs'; refs: Array<{ kind: 'edge'; origin: string; role: string; expandSplit?: boolean }>; evidence: 'c1-element-map' | 'c2-origin-role' }
  | { kind: 'query-selectors'; selectors: string[]; evidence: 'c3-geom-predicate' | 'c3-face-edges' }
  | { kind: 'fallback-l3'; reason: string } // 携带精确细分 reason，走 frozenShapeFallback（L3′ 合法终点，无 block）
```

**硬规则：**

- 发射 `'topo-refs'` 或 `'query-selectors'` 的前提是**转换期已静态证明**：
  1. 该 dressup 的基座及所依赖的运行期 L1 链都会按参数化（非 `import_brep`）路径发射，且与静态裁决时使用的重放/推演模型一致（查转换账本已登记的 `parametricLevel`/发射计划，不信“希望它会成 L1”）；
  2. 引用集合与 FreeCAD 冻结结果中的目标边集在几何与拓扑上**一一对应**（数量一致 + 逐边几何重合容差核验通过）；
  3. 若用 `query-selectors`，选择器谓词在**与运行期同域的几何基准**上求值唯一且确定，且运行期解析该选择器不需要 roleTable（`resolveEdgeSelection` 走几何句柄，符合 `fillet.ts:125-127` 特性）；
  4. 若用 `topo-refs`，目标 `(origin, role)` 在运行期对应 L1 算子的 `TopoJournal` 传播规范中已被明确覆盖（查角色支持白名单），且不会在运行期落入 `split` 多义（除非 FreeCAD 语义确为整条分裂链且已静态验证全部子边都属于引用集）。
- 裁决结果若不满足以上全部条件 → 返回 `fallback-l3`（导入该特征自身冻结 `.Shape.brp`，保持与真值几何一致，下游链路不断），**绝不“先发射出去跑一下看炸不炸”**。
- 生成代码层面：L1 dressup 调用形如
  ```js
  let Fillet001 = cad.fillet(Pad001, { radius: 2, edges: [
    { kind: "edge", origin: "fcstd:Pad001", role: "side-edge:0" },
    { kind: "edge", origin: "fcstd:Pad001", role: "prof-top:2" }
  ] });
  ```
  或选择器形式 `edges: [">Z and ..."]`（具体字符串由 `Selection` 现有解析器支持清单内选取）。生成代码中**不出现** `try { cad.edgeRef(...) } catch ...`、不出现运行期 hint 打分配置、不出现双路重试。

### 4.2 通道 C1：离线 FCStd ElementMap 证据 → 原生 `(origin, role)`（首选、无序号依赖）

这是本次调研新发现、且**完全不依赖运行时 FreeCAD** 的通道。

#### 4.2.1 离线数据源（FCStd zip 内已有，当前仓未读）

1. `<Sub>` 的 **`shadow` 属性**：当前 `feature-translate.ts:1471-1490` 的 `propLinkSub` 只读 `value ?? sub`，丢弃 `shadow`。新增并行函数 `propLinkSubEntries(obj, name)` 返回 `{ obj, entries: Array<{ name: string, shadow?: string }> }`，`propLinkSub` 内部委托它保持原签名不变，避免改动其他调用点。
2. **`StringHasher.Table.txt`**：文档级字符串符号表，能把 `#10` 反哈希为可读历史段（实测表内含 `g2v2`、`g3v1`、`g4v2` 等草图子元素 token）。
3. **`<Obj>.Shape.Map.txt`**：对应 `<Obj>.Shape.brp` 的 `ElementMap`（`BeginElementMap v1` 格式），含 `MappedName ↔ IndexedName(EdgeN)` 与父子/层级关系及 postfix 字典。**它的额外价值**：即使 dressup 的 `Base` 属性本身没有 `shadow`（例如 `Part::Fillet`/`Part::Chamfer` 的 `Base` 是普通 `PropertyLink` + 二进制 `PropertyFilletEdges` 边序号，见 `feature-translate.ts:5181`、`:5145`），只要被引用的 `EdgeN` 属于 `<BaseObj>.Shape.brp`，就能直接到 `<BaseObj>.Shape.Map.txt` 里按 `EdgeN` 反查它的 `MappedName`！若一个 `EdgeN` 对应多个 `MappedName` 别名，仅在它们反哈希后来源证据一致（或存在唯一无歧义规范项）时采纳，否则降级 C2/C3。

#### 4.2.2 离线解析器规范（`src/fcstd-element-map.ts` 新建）

- 严格依据 FreeCAD 源码写最小只读 parser（不引第三方私有库，不启动 FreeCAD 进程）：
  - `ElementMap` 读写格式：`FreeCAD/src/App/ElementMap.cpp`（`save` / `restore` / `hashElementName` / `dehashElementName` / `encodeElementName`）与 `FreeCAD/src/App/ComplexGeoData.cpp:633-657`（`BeginElementMap v1` 头）。
  - `StringHasher.Table.txt` 读取格式：`FreeCAD/src/App/Document.cpp`（`StringHasher` restore 入口附近）及 `Base::Reader` 对应实现，核对字符串 ID 分配顺序、`relatedIDs` 关联表结构。
  - 目标输出只暴露转换期需要的精简只读结构，不把 FreeCAD 内部类名带进 faijs API：
    ```ts
    export interface FcstdElementEvidence {
      /** 指定对象 Shape 域里的 1 基 EdgeN */
      readonly indexedName: string
      readonly mappedName?: string
      /** dehash 后的完整可读历史串（用于提取来源 token） */
      readonly fullHistory?: string
      /** 从 history / postfix 提取的结构化来源线索（解析规则由源码核对后白名单登记） */
      readonly witness?: ElementWitness
    }
    export type ElementWitness =
      | { kind: 'sketch-geometry'; featureName: string; geoToken: string; relation: 'edge' | 'vertex' }
      | { kind: 'feature-op'; featureName: string; opcode: string; childPath: string }
      | { kind: 'unknown'; raw: string }
    ```
- 容错契约：成员缺失、非 `v1` 版本、token 不完整、字符串表校验失败时返回 `{ status: 'unavailable' }`，**不抛异常中断转换、不编造 witness**，由上层裁决器转入 C2/C3。

#### 4.2.3 `witness` 到 faijs `(origin, role)` 的映射规则（白名单制，严禁猜编码）

先把 FreeCAD 源码中确认过的 token 语义固化成映射表（未登记的 opcode/token 一律不进 C1 白名单）：

1. **草图几何来源 token（`g<k>` / `g<k>v...`，如 `g2`、`g3v1`）**：
   - 先确认两个基准再写映射：① FreeCAD ElementMap 里 `g<k>` 的 `k` 是 1 基几何序号还是其他编号（用不对称 L 形草图 4 条不同长度边 + 1 个圆做 FreeCAD 真值测试，逐条断言 `getElementMappedName`/`getElementHistory` 与 `Geometry` 索引的对应关系，**不许靠肉眼从 `'g1v11'` 猜是 1 基就写代码**）；② `g<k>` 后面跟随的 letter/上下文（如 `SKT`、`XTR`）区分“由该草图线段扫出的竖直侧棱”还是“草图轮廓在顶/底盖上的边”。
   - 映射到侧棱/顶底边：若对应 `faijs` 侧目标草图特征 `Sketch` 被发射为 `cad.createSketch`（L1 原生草图，段序与 FreeCAD `Geometry` 索引已静态对齐并核验）且后续 Pad/Pocket 为直拉伸 L1，则映射到 `origin = "fcstd:<PadName>"`，`role = side-edge:<segmentIndex0>` 或 `prof-top:<segmentIndex0>` / `prof-bottom:<segmentIndex0>`。
   - 若草图运行期发射为 L0 contour fallback（`cad.profile`）而非 L1 `createSketch`，需核对 L0 路径是否产生相同 `(origin, role)`（初版收紧：**C1 只对运行期发射 `createSketch` 的 L1 草图链开放**，L2 草图链走 C2/C3），防止账本有 role 但运行期草图算子角色不同。
2. **特征 op 派生 token（如 `FLT` 圆角新生边、`FAC` 面关联边、`U`/`G`/`G0` 等拉伸模式前缀）**：
   - 只有在源码确认含义且有 faijs 对应确定性角色命名规则时才映射（例如前序 fillet 新生边若对应 §3.3 的 `fillet-rim:<parentEdgeCode>`，且 FreeCAD 的父边可同法溯源到 `parentEdge` 的 `TopoKey`，则可链式推出前序圆角边的 role，从而**直接支撑 `chained-dressup` 的解封**）。
   - 这是解开 `chained-dressup`（239 个）的关键路径：**链上第 2 个 fillet 选中的边若是第 1 个 fillet 生成的圆角棱或其未动原棱，C1 可通过多级映射源追溯到源草图边/面，再经过 journal 的 `fillet` 传播规则算出第 1 个 fillet 之后的目标 `(origin, role)`**——不需要预测运行期 `Edge` 枚举序号。

#### 4.2.4 C1 转换期静态核验门禁

每个经 C1 映射出的 `TopoRef`，发射前必须过三重离线核验：

1. **来源唯一性**：该 `EdgeN` 映射出的 `(origin, role)` 唯一；若同一 `(origin, role)` 同时被 FreeCAD 选中的两条不同 `EdgeN` 引用（意味着 faijs 端该 role 会匹配多条边），必须已确认这两条 `EdgeN` 在该 role 下属于同一 `split` 展开集合且全集相等，否则判 C1 失败转 C2/C3。
2. **冻结几何等价核验**：在 `<BaseObj>.Shape.brp`（转换期读入的内核句柄）上，用几何身份键检查该 `(origin, role)` 预期对应的边与 FreeCAD `EdgeN` 实际边的曲线类型、长度（闭合圆用周长+圆心+半径）、端点/圆心/轴方向在容差内一致（容差沿用仓内几何判等常量，不新增放宽）。
3. **运行期算子角色覆盖核验**：该 `role` 前缀在该 `origin` 对应算子的角色规范支持表中已登记（查静态角色支持表，不查运行期 `try`）。

### 4.3 通道 C2：去策略短路 + 来源角色继承映射（覆盖未带 shadow/Map 证据或中间映射的引用）

C1 不能覆盖（无 `.Map.txt`、老档、哈希证据不完整、witness 未入白名单）时进入 C2。C2 解决的是**“跨运行期序域不可靠、但来源 `(origin, role)` 可静态继承”**的场景，同时改造现有重放式 `edge-remap`：

1. **拆掉三处无条件策略短路，改为静态可证性判断**（改 `feature-translate.ts` 与 `convert.ts`）：
   - `chained-dressup`（`feature-translate.ts:4960`、`:5047`）：不再因“Base 是 Fillet/Chamfer 或共享 Base”直接冻结，交给 `decideDressupEdges` 统一走 C1/C2/C3。若该 dressup 的 Base 本身最终判为 L3′ `import_brep`（无追踪 journal），则持久 `TopoRef` 在其上不可用——此时只有在 C3 选择器于冻结基座上静态验证通过、或整链都能 L1 时才发 L1，否则维持 L3′ 自身冻结 Shape（见下方基座规则）。
   - `non-partdesign-base`（`feature-translate.ts:5139`、`:5190`）：Part 系 `Part::Cut`（18 个）、`Part::MultiFuse`（8 个）、`Part::Extrusion`（9 个）等基座若本身在账本中已判为 L1/L2 非 `import_brep`，纳入 C1/C2/C3 裁决；若基座是 `Part::Feature`（11 个）/`FeaturePython`（6 个）等 L3′ 源，默认继续 L3′，除非显式开启对象级 L1 实验开关且 C3 静态几何核验全过（默认关，不刷虚高对象数）。
   - `unstable-chain`（`convert.ts:903-926`）：取消整个类型集合的一刀切跳过。若引用边通过 C1 能追溯到链首稳定源角色，则直接用 `(origin, role)`（若边经过 Pattern 实例复制则带 `@inst:<instCode>` 确定性实例角色，`instCode` 由实例相对基准变换矩阵的定精度规范化编码静态算出）；只有确实依赖重放序号 remap 的才需要重放一致性检查。
2. **升级转换期几何指纹（`src/edge-remap.ts`）为曲线类型感知身份键**：
   - 直线：两端点规范化（字典序排序，容差吸附）+ 长度；
   - 圆弧/整圆：圆心 + 规范化法向轴（与反轴等价取字典序小者）+ 半径 + 起止角参数区间（整圆标记 `closed: true`），**废除 `vertexCount < 2` 直接判 degenerate 的错误规则**；
   - 其它曲线：按弧长参数均采 N 点的坐标序列（正向/反向参数取字典序较小序列规范化）；
   - 淘汰单一 `score = length + distance(midpoint)` 绝对分比 `1e-6` 的做法，改为按曲线类型算分量距离并做匈牙利/二分图最大匹配唯一性检查（被引用的边之间一对一匹配，且未引用候选不得落入歧义区间）。
3. **C2 的两种安全落地形态（按静态序域可证性二选一，不混用）：**
   - 若能静态证明运行期发射链与重放链**边枚举序一致**（例如已验证无 refine/顺序翻转的简单链，且重放产物边数与冻结 `.brp` 一致、几何逐边同位）→ 可经新 `TopoRef`（由该边 `(origin, role)` 反查得到）发射，**不再发裸 `cad.edgeRef` 序号桥**。
   - 若枚举序不可静态保证 → **只发 `(origin, role)` 持久身份或 C3 显式几何谓词**，绝不发 `cad.edgeRef(base, N')` 赌运行期第 N' 条边。

### 4.4 通道 C3：确定性几何谓词选择器与 Face 选面展开（补充覆盖几何定义明确的边）

C3 适合：闭合圆边（圆心/轴/半径明确）、原生角色难覆盖的布尔新交线、以及 `non-edge-sub`（30 个 `FaceN` 选面倒角）。

- **几何谓词选择器**：
  - 用 `Selection` / CadQuery 选择器体系内已有的确定性谓词（如按圆半径、圆心坐标、方向轴等可组合的表达式；若现有字符串选择器表达力不够，允许在 faijs `Selection` 层新增显式结构化谓词接口，但**内部仍是确定性几何过滤，失败直接返回空并由 `fillet` 抛 `E_SELECTOR_EMPTY`，不二次换条件**）。
  - 转换期在重放/冻结对应 Solid 上实际执行该谓词求值，断言：① 返回边数与 FreeCAD 引用边数严格相等；② 逐条与 FreeCAD 目标边几何重合（`isSame` 或距离/长度/圆心容差判据）；③ 候选集在该 Solid 内不随微小参数扰动（±1e-3 相对扰动测试）发生误选邻近平行边——**参数微扰静态测试**作为准入条件，能防住“基准点 1mm 处选了邻边”的假阳性。
- **Face 选面展开（`non-edge-sub`）**：
  - 先查 FreeCAD `PartDesign::Fillet`/`Chamfer` 源码确认 `Base = (obj, ['FaceN'])` 的真实语义（是该 Face 的全部边，还是仅特定边；用 FreeCAD 1.1 实测构造多边界平面、内孔面、圆柱侧面三类夹具对拍 FreeCAD 结果边集）。
  - 确认语义后，优先发射原生 `Selection` 链式表达（如 `cad.faces(base, faceSelector).edges(...)`，若 `edges` 选择器链支持父面边界收集则最简洁）；否则在转换期把该面所有目标边各自转成一个已验证的几何谓词/持久 `TopoRef` 集合一次传入单次 `cad.fillet`/`cad.chamfer` 调用。**严禁**对同一面不同边拆多次 fillet 调用（边序漂移正是 `feature-translate.ts:4985` 注释已经踩过的坑）。
- **参数能力边界（不借拓扑之名硬扩）**：
  - `chamfer` `type 2`（distanceAngle）若 faijs `cad.chamfer` 已支持 `type:'distanceAngle', width, angle`（`feature-translate.ts:5110` 已在发射），未走通的根源若在回放限制（`chamfer-edge-lineage-unresolvable: ... not replayable`），可在 C1/C3 选中边后**直接绕过 `edge-remap` 的重放限制门**发射 L1（因为选择器/TopoRef 不依赖 edge-remap 的映射结果）——这是立即可得的低垂果实。
  - 非等距多尺寸 chamfer / 变半径 fillet：只有 faijs 内核单 op 原生支持对应多尺寸接口时才单 op 发射；否则继续 L3′，不用拆多次调用凑数。

### 4.5 非边血统范畴的独立修复项（与拓扑解耦，独立提交验收）

下列问题不要混进“拓扑重构”一个 PR 里，避免收益/回归归因不清，各立独立小任务：

1. **`on-subtractive-base`（35 个）——Pocket 参数/方向翻译缺陷**：按 `feature-translate.ts:4964-4971` 注释线索定位 `LinearSlide` / Pocket 参数与 FreeCAD 语义的差异，修复 Pad/Pocket 翻译本身，修后这批 chamfer/fillet 自然有 L1 基座，再经 `decideDressupEdges` 落地。
2. **转换期重放 `fuse failed`（32 个 chain replay failed 中的大头）**：核对转换期重放器做 fuse 的方式（两两串行 fuse vs 多工具一次 `multiFuse`、fuzzy 容差、refine/`simplify` 调用与否）是否与 faijs 运行期发射的布尔 op 完全一致。**重放器必须直接调用与发射脚本相同的 faijs op 序列（同源重放）**，而不是另写一套 OCCT 拼接重放——从源头消除“重放 fuse 挂了但运行期能过”或“重放几何域 ≠ 运行期域”的结构性偏差。若重放改同源后某些输入仍 fuse 失败，登记具体 OCCT 异常，不静默放过。

---

## 5. 分阶段实施计划（全部为待办项）

> 里程碑依赖关系：**T0 度量门禁与关键路径归因**（先行，可与 T1 设计评审并行，但编码排期在评审通过后）→ **T1 faijs 核心重构（影子模式）** → **T2 faijs-freecad 离线证据 + 静态裁决接入** → **T3 旧账本清理、视图桥、发版联动**。
> 每阶段内部按小步独立 PR 提交推送（每仓双远端），禁止攒超大 PR 一次切换；每完成一个 fcstd 的 MATCH 立即更新 `scripts/roundtrip-pass.txt`。

### 5.1 T0：收益度量基线、产品关键路径归因与文档勘误（faijs-freecad）

目标：把“按对象类型拍脑袋选第一梯队”改成“按产品级最小阻断集合与联合收益选目标”，为 T2 提供客观目标池。

- [ ] **T0.1 归档反事实统计入口（复用现有脚本，不另起平行工具）**
  - 扩展 `scripts/purity-census.mjs`（或新增其复用子模块供 `scripts/` 与 vitest 共用，保持单一实现）：增加 `--analyze-archives <fixturesDir>` 只读模式（不跑 OCCT 转换，直接读 `product.fai.zip` 与 `mapping.json`），输出 JSON：
    - 分桶（MATCH 子集 376、NEAR/MISMATCH、全量 407 三个口径分别列出）的纯参数化产品数与 L3′ 产品数；
    - dressup 及其他 L3′ 对象按 `type × reason` 规范桶分布（固化 §2.1.2 的六桶分类函数，reason 字符串匹配规则单测覆盖）；
    - 单类型 100% oracle 反事实、组合反事实、以及**产品级最小上游阻断集（minimal L3 hitting sets）**分布：找出每个 L3′ 产品“最小需要同时转 L1 的 L3 对象子集”，统计跨产品反复出现的高频阻断簇（例如某 Sketch/FeaturePython 根因簇 + dressup 簇同时出现的频次），作为后续真正的“第一梯队”排序依据。
  - 测试：对当前归档离线断言复现 §2.1 的数字（若 fixtures 后续官方更新导致基线变化，测试校验统计恒等式 `纯参数化 + L3′ == 样本总数`、各 reason 桶之和等于对应对象总数、oracle 集合是逐案例包含关系的超集等结构不变量，以及 fixture 快照数字的显式更新评审机制）。
- [ ] **T0.2 修正 `docs/analysis/2026-12-25-current-status-and-next-steps.md` 的 §3 归因与排序表述**（与 T0.1 代码同一次提交）：
  - 注明“227（9/131/87）是 MATCH 子集口径，全 407 口径当前为 254（11/149/94）”；
  - 修正“678 个全部因边映射不到而冻结”的不准确表述（其中 67.9% 在 MATCH 内是策略短路或 Face 选面等非 remap 原因；`edge-lineage-unresolvable` 内又有 70 个 `unstable-chain` 策略跳过、50 个闭合圆顶点误杀）；
  - 把“第一梯队直接拉到 278/376”的暗示修正为：dressup 全修的产品级硬上限 +32 件，并引用本计划 T0 产出的关键路径簇排序决定后续梯队。

### 5.2 T1：faijs 拓扑核心重构（先影子模式，不直接改默认行为）

在 `faijs` 仓实施。每个 PR 英文 commit、同时推 `gitcode` 与 `origin`（push 前先 `pull --rebase` 两远端）。`faijs` 改动遵守仓内 `AGENTS.md` / `CLAUDE.md` 与 `docs/api-contract.md`。

- [ ] **T1.1 新包骨架与纯函数规范（无行为侵入）**
  - 新建目录 `packages/core/src/topology/journal/`：`types.ts`（`FeatureOrigin`、`TopoKey`、`TrackedEntity`、`TopoJournal` overlay 不可变结构）、`role-spec.ts`（§3.3 全部角色命名与反解析纯函数 + `parentEdgeCode` 稳定编码函数，统一哈希/转义实现）、`origin.ts`（显式 `originKey` 优先、左值 `var:<name>` 优先、AST 语句路径兜底的 origin 生成与 `StmtId ↔ FeatureOrigin` 映射表）。
  - 为 `role-spec.ts` 与 `origin.ts` 写完整 vitest 单测：同一输入恒定、不同父边编码不碰撞、role 字符串与旧 `wall:i` 索引基准一致、插行/缩进/链式展开后生成的 origin 不变。
- [ ] **T1.2 `TopoJournal` 传播器与边历史组合**
  - 实现 `propagateJournal(inputs, opAnchor, opKind, historyMaps, roles)` 与面/边/顶点统一的 `composeTracking`（1→0 移除记墓碑、1→1 `alive`、1→N `split`，绝不默认恒等透传；`consumed` 墓碑可查询）。
  - 接入 `getBrepApi()` 已有的 L1 历史映射原语（`edgeModifiedIndexed`/`edgeGeneratedIndexed`/对应 face 接口；核对现有封装签名，缺纯原语时按 §3.3 与全局约束评估是否向 occt-wasm 单独提单 API PR，未发版前不依赖）。
  - 在核心算子接入 journal（每个算子一个小 commit）：`sketchOnPlane`/`createSketch`/`profile`（L2 空追踪）→ `extrude`/`pad`/`pocket` → `revolve` → `fuse`/`cut`/`common`（多输入合并）→ `pattern`/`mirror`（实例 `@inst:<instCode>` 变换规范化编码后缀）→ `fillet`/`chamfer`（`fillet-face:<code>` / `fillet-rim` / 保留原边 / 消耗原边墓碑）→ `loft`/`sweep`（覆盖到的精确角色赋 role，覆盖不到不伪造）。
  - `import_brep` 等 L3 入口挂空追踪 journal。
  - 单测：专门构造并锁定下列历史缺陷回归用例：
    - 边自身无邻面 role 依赖（例如相邻新生面没有原 role 时，通过边自己的 `origin+role` 依然能找到）；
    - 闭合整圆边作为 fillet 对象且 fillet 后相邻棱追踪正确；
    - 1→N 面/边分裂：原 role 进入 `split`，单值解析报 `E_TOPO_AMBIGUOUS`，`expandSplit:true` 返回全部子实体；
    - 1→0 删除：被消耗/删除的原边 `TopoRef` 报 `E_TOPO_DELETED`，绝不映射到新产生的同序号边；
    - fillet 新生圆角棱有由父边派生的稳定 role，可喂给**第 2 个 fillet/chamfer** 并在第 1 个 fillet 参数（radius）改变后仍选中同一拓扑意义的边（参数化重算测试）。
- [ ] **T1.3 解析器与 API 兼容接入（影子模式起步）**
  - 实现 `resolveTopoRef`（扁平 `TopoKey` 版）：精确查表 + `switch` 穷尽 `kind` + target 归属检查，零几何打分、零 hint fallback；新增错误码 `E_TOPO_NO_TRACKING`（或复用 `E_TOPO_NOT_FOUND` 但 message 区分 `no-tracking`）与墓碑 `consumed` 对应的 `E_TOPO_DELETED`。
  - 实现 legacy adapter（旧 `{faces:[...]}` EdgeTopoRef / 旧 `LineageValue` 混型 → 内部规范化 `TrackedEntity`），仅在适配器内保留确定性交集逻辑。
  - 加 `faijs` 内部环境/调试开关（测试配置项，非脚本运行期分支）开启**影子对拍模式**：同时用旧 `roleTable` 解析与新 `journal` 解析求 handle，断言两者指向同一个 `isSame` 子形状；把该开关跑在现有全部 topology/naming/dressup 测试套件上（`face-evolution-chain.test.ts`、`edge-topo-ref.test.ts`、`s2-role-coexist.test.ts`、`role-coverage.test.ts`、`fillet.test.ts`、`chamfer.test.ts` 等）。
  - `fillet`/`chamfer` 的 `edges` 增加对扁平 `TopoRef` 的原生支持并统一收敛到 `resolveEdgeInputsToHandles`；修复 `resolver.ts` 未知 kind 落入 derived 的分支、修正误导性的序号基准报错文案。`cad.history`/`cad.lineage` 标 deprecated 委托 `cad.evolution`。
  - `slot.roleTable` 切换为由 journal 惰性只读投影（影子对拍通过后切，未通过前保留旧写入并在 PR 中说明）。
- [ ] **T1.4 跨内核与多分支正确性测试矩阵**
  - 在 `occt` 与 `brepkit` 两个内核上跑同一组 `TopoKey` 传播测试（对 `brepkit` 缺失原语的项验证“不伪造 role、显式报 not-found”的诚实降级，不放宽断言要求选错边）。
  - 增加多分支共享同一中间变量、同一 `PartName` 被两个后续特征消费、`let p` 重赋值后再分支引用旧值（通过保留引用 `const p0 = p`）的测试，证明按 Shape 直传的 `TopoJournal` 不存在 `LineageGraph.nodeConsuming` 的串链问题。
  - 性能微基准：1→20 级 dressup 长链的 journal 更新与单 `TopoRef` 解析耗时近似线性增长，内存开销受控（无全表深拷贝平方膨胀）。
- [ ] **T1.5 文档同步（与 T1 各 PR 代码同次提交）**
  - 更新 `faijs/docs/api-contract.md` 及相关拓扑文档：明确五层概念分离、`TopoKey` 为唯一持久身份、`Selection`/selector string 为即时查询、`edgeRef`/`history`/`lineage` deprecated 说明、0/1 基约定表。

### 5.3 T2：faijs-freecad 离线证据提取与 dressup 静态裁决落地

前置：T1 在 faijs 仓合并并通过其 CI；T2 本地联调阶段可将 `faijs-freecad/node_modules` 中的 faijs 解析临时指向本地构建产物做联调（不进 git），**提交与跑 CI 前必须升级并锁定正式的 `@faicad/faijs-all` 发布版本**（只改 `package.json` 中 dependencies / peerDependencies / devDependencies 三处的 `@faicad/faijs-all` 版本声明，不改其他子包依赖、不加 override、不用 `--legacy-peer-deps`）。

- [ ] **T2.1 离线 FCStd ElementMap 证据提取器（不依赖 faijs 改动，可先并行开发）**
  - 新建 `src/fcstd-element-map.ts`：纯离线解析 `StringHasher.Table.txt`、`<Obj>.Shape.Map.txt`（`BeginElementMap v1`）、`Document.xml` `<StringHasher2 file="...">` 引用与 `<Sub shadow>`。只读最小实现，严格按 FreeCAD `ElementMap.cpp` / `ComplexGeoData.cpp` / `Document.cpp` 源码格式写注释引用。
  - 修改 `feature-translate.ts:1471` 附近：新增 `propLinkSubEntries` 保留 `shadow`，原 `propLinkSub` 委托它实现（既有调用零行为变化）。
  - 顺带核查 `PropertyFilletEdges` 二进制解析器（`filletEdgesData`）：确认其中除 `edge`（EdgeN 序号）外是否存有元素名/标签字段；若有 mapped name 则接入 C1，若无则明确记录“Part 系 dressup 走 `.Map.txt` 按 `EdgeN` 反查 + C2/C3”，不预留假字段。
  - 测试夹具（测试本身**不需要**在 CI 运行 FreeCAD）：
    - 用本机 FreeCAD 1.1 生成一批代表性 FCStd（不对称草图 4 线 + 圆 Pad、链式两次 Fillet、Fillet 选 Face 与混合 Edge+Face、Part::Fillet/Cut/Extrusion 基座、Part::Fillet 二进制 Edges、旧版无 shadow 文档），把其 zip 内 `StringHasher.Table.txt`、`.Map.txt`、`<Sub>` XML 片段固化为测试文本快照；
    - 生成时同步用 FreeCAD Python 记录真值 `Shape.getElementIndexedName(mappedName)` 及 `getElementHistory(mappedName)` 导出为 JSON 快照；
    - vitest 断言：离线 parser 解出的 `EdgeN ↔ MappedName ↔ fullHistory` 与 FreeCAD 真值**100% 一致**；`g<k>` 与 `Geometry` 索引基准由不对称夹具断言钉死；损坏/缺 `StringHasher.Table.txt` / 缺 `.Map.txt` 输入返回 `unavailable` 不抛错。
- [ ] **T2.2 升级 `src/edge-remap.ts` 几何身份键与同源重放核对**
  - 实现曲线类型感知身份键（直线规范化端点；圆弧/整圆用圆心+规范化轴+半径+参数区间，取消闭合圆 `vertexCount<2` 拒绝；其它曲线规范采样序列），加二分图唯一匹配与未引用候选歧义保护。
  - 核对重放 fuse 顺序与运行期发射布尔序列是否一致（结合 §4.5 第 2 项独立修复，若独立 PR 先行则此处直接复用其结果）。
  - 单测覆盖闭合圆（F-2 的 63 条闭合圆场景回归）、平行对称短边不互配、参数变化后长度相近边不误配。
- [ ] **T2.3 统一静态裁决器 `decideDressupEdges` 与四分支接入**
  - 新建纯函数模块 `src/dressup-edge-verdict.ts`：实现 §4.1 的 `DressupEdgeVerdict` 三态返回与 C1 → C2 → C3 → `fallback-l3` 短路优先级。所有输入（对象图、草图轮廓映射、各对象 L1/L2/L3 发射账本、几何索引表、ElementMap 证据、角色支持白名单）显式入参，函数内部无 I/O、无全局可变缓存副作用，便于单测复现。
  - 在 `convert.ts:846-943` 与各 dressup 翻译处改造顺序：**先确定所有非 dressup 特征的 L1/L2/L3 计划账本，再跑 dressup 裁决**（这样裁决器能准确知道基座是否 L3 `import_brep`、基座是否 Pattern 不稳定链）；需要后序知道的链式 dressup 基座状态用不动点或按依赖拓扑序一次传播（同一 dressup 一旦判 `fallback-l3`，其下游引用它的 dressup 按新输入账本重判，确定性收敛）。
  - 替换 `feature-translate.ts` 四处短路为调用裁决结果：
    - `'topo-refs'` → `params.edges` 发射扁平 `TopoRef` 字面量（显式含 `expandSplit: true` 仅当 C1/C2 已静态验证整条分裂集）；
    - `'query-selectors'` → `params.edges` 发射确定性选择器字符串数组（或经白名单构造的 `Selection` 表达式，按 codegen 现有 call 参数序列化能力选择最易静态审查的字面量形式）；
    - `'fallback-l3'` → 现有 `frozenShapeFallback`（保留 `shape-asset` 与自身 `.brp` 导入），reason 记为细分原因（例如 `dressup-ref-unresolved:split-role`、`dressup-ref-unresolved:base-is-l3`、`dressup-ref-unresolved:witness-unverified` 等），不再统一淹没成含糊 reason。
  - 补齐 **Part::Fillet / Part::Chamfer 变半径/多尺寸跳过**的既有边界：保持不支持的单 op 参数继续 `fallback-l3`，不拆多次调用。
- [ ] **T2.4 `non-edge-sub`（Face 选面）与 `on-subtractive-base` 独立处理**
  - `on-subtractive-base`（Pocket 参数/方向缺陷）按 §4.5 第 1 项**独立 PR**修复与验收（先补 Pocket 本身的几何 parity 测试，确认修 Pocket 后下游 chamfer 体积/半径错误消失）。
  - `non-edge-sub`（Face 选面）在 FreeCAD 语义夹具验证后接入 C3 的单次调用 `Selection` 链/选择器集合（与 T2.3 同框架、单独 commit）。
- [ ] **T2.5 运行期契约与“零运行期尝试”静态审查测试**
  - 新增 vitest 静态门禁：扫描转换产出的 `.fai.js`，凡账本标记为 L1 的 dressup，断言其 `edges` 参数不含 `cad.edgeRef(` 序号桥（除非白名单过渡项且已静态验证序域，过渡期上限逐项递减）、不含 `try`/`catch` 包裹的选边表达式、不含模糊 hint 打分字段。
  - 反向断言：裁决失败的样本发射的是自身冻结 `.Shape` 导入（无 block、无缺失几何），下游引用变量名仍有效。
  - 运行期单测中故意构造被错误赋予不存在 `TopoKey` 的 fillet，断言 faijs 抛出明确 `E_TOPO_NOT_FOUND`/`E_TOPO_DELETED`（证明运行期不会偷偷改选别的边）。

### 5.4 T3：旧账本退役、视图桥、发版与全量门禁收口

- [ ] **T3.1 `faijs` 旧账本清理与单源收口**
  - 全仓 grep 确认无消费者后，删除 `ShapeSlot` 上冗余的 `faceEvolution`/`evolutionSource`/`evolution` 双写与 `roleTable` 真值存储（只保留按需只读投影或直接完成迁移后移除）；下线 `LineageGraph` 参与实体解析的路径及 `nodeConsuming`/`?? [o]` 代码；将 `LineageValue` 混型从内部类型移除。
  - 将 `DerivedFaceTopoRef` 调用方迁移至显式 `Selection` 查询接口（或保留 adapter 但移出核心 `TopoRef` 联合类型）。
  - 在 `view-bridge.ts` 实现并测试 `topoKeyToReferenceId` / `referenceIdToTopoKey`（GUI 拾取到持久引用的桥），与 3d 侧现有 `ReferenceId` 格式兼容。
  - 文档与代码同次提交：更新 API 契约文档与 `AGENTS.md`/开发文档中过时的拓扑描述，保证无遗留“主路径用 `faces` 对/靠 hint 兜底”的过时说明。
- [ ] **T3.2 发版与 `faijs-freecad` 依赖升级**
  - `faijs` 按仓内 release 流程发版 `@faicad/faijs-all`（不恢复其他子包独立发布），确认 GitHub / gitcode CI 全绿。
  - `faijs-freecad` 升级 `package.json` 三处 `@faicad/faijs-all` 版本声明（当前 `^0.53.2` → 新发布版本），正常 `npm install` 更新 `package-lock.json`；检查 `npm ls @faicad/faijs-all` 无多版本嵌套冲突（若 peer 范围导致嵌套，修声明范围而不是 `--legacy-peer-deps`）。
  - 干净安装后重跑转换与 roundtrip 全量门禁，证明不依赖本地 link 也全绿。
- [ ] **T3.3 全量语料回归、`roundtrip-pass.txt` 入库与双远端推送**
  - 跑全量 `scripts/roundtrip-pass.txt`（等价于 CI `parity` job 的 4 片全集，本地可分片跑或触发 GitHub CI 实跑核对），确认 **0 个既有 MATCH 回退**。
  - 对所有本次新转 L1 且 parity 判 MATCH 的样本，按编号顺序立即插入 `scripts/roundtrip-pass.txt`，并核对 `fixtures/library/MATCH/` 编号桶与清单一致；不得把只过 `scripts/ci.ps1`（默认只跑 2 项）当作全量通过。
  - 若个别新样本触发了已定位上游内核缺陷导致失败，按 `scripts/roundtrip-xfail.json` 规则登记并注明上游 issue/PR 链接（后续修复发版后样本转 pass 时 `xpass` 会强制要求移除条目）。
  - 两仓各自 `git pull --rebase` 同步 `gitcode` 与 `origin`（若两远端历史如本次核查前存在分叉，用普通 merge 合并使两边都包含全部提交，**不用 force-push**），把 `gitcode/main` 与 `origin/main` 推到**同一 HEAD commit**，并用 `git ls-remote` 核对两远端哈希一致。

---

## 6. 测试矩阵、验收门禁与止损线

### 6.1 分层验证矩阵

| 层级 | 验证内容 | 通过判据 |
|---|---|---|
| 纯函数单测（faijs） | 角色编码/解码、`FeatureOrigin` 稳定性（插行/展开/缩进）、overlay `TopoJournal` 组合 | 精确相等；零碰撞误配；无 `PartName` 反查依赖 |
| 算子传播单测（faijs，occt + brepkit） | extrude/pad/pocket/revolve/boolean/pattern/fillet/chamfer 的边 role 追踪、1→N 分裂、1→0 删除、闭合圆、链式 dressup 新生棱二次引用、参数扰动后重解 | **静默错边数 = 0**（宁可显式抛 not-found/ambiguous，不允许 handle 指向错边）；brepkit 不支持处诚实降级 |
| 跨内核一致性与回归（faijs） | 现有 naming/topology/dressup 测试全量 + 影子对拍 | 旧测试零非预期失败；影子期新路径不引入运行期失败 |
| 离线 ElementMap 解析（faijs-freecad） | 固化 FreeCAD 1.1 快照 vs FreeCAD `getElementIndexedName` 真值 | `EdgeN ↔ mapped ↔ dehashed history` 100% 一致；异常文件安全降级 |
| 转换器静态裁决（faijs-freecad） | 每个 dressup 裁决分支单测、L3 基座阻断、链式 dressup 拓扑序不动点收敛 | 裁决纯函数确定性可复现；L3 基座上不乱发伪 `TopoRef`；无 block 终态 |
| 端到端转换 + 运行期 parity | 候选目标子集（首轮 ≥30 个 dressup 目标样本）及全量 `roundtrip-pass.txt` | 单案候选 **0 RUN-FAIL、0 静默几何错配**；全量既有 MATCH 0 回退；`parity` 判据与仓内门禁完全一致（体积/面积/面数/边数/几何距离容差不改） |
| 产品级纯度度量 | T0 归档脚本复算 | 同时报告：MATCH 子集（376）与全量（407）两个口径的纯参数化件数变化 + 对象级 L1 增量 + 各 reason 桶迁移矩阵 |

### 6.2 性能与环境纪律（用户本机约束）

- 本机 8GB 内存：vitest 重型内核测试文件限制 worker 并发（单重型文件串行跑，参考 `vitest.config` 池配置与 `--maxWorkers=1`/`--pool=forks` 单并发选项），语料 sweep 走 `purity-census` 式逐产品子进程隔离与串行调度，不并发跑多个重型 OCCT wasm 实例。
- Python 辅助脚本（如需要分析 `.brp` 或 FreeCAD 真值核对）使用用户全局 Python（`C:\Users\yuan_\AppData\Local\Microsoft\WindowsApps\PythonSoftwareFoundation.Python.3.13_qbz5n2kfra8p0\python.exe -E`），运行前清理 `PYTHONNOUSERSITE`/`PYTHONPATH`，不用沙箱解释器；但 `fcstd-element-map.ts` 主转换链路本身必须是纯 TS/JS 离线解析，不把 Python/FreeCAD 调用变成每次转换必跑步骤。

### 6.3 止损线（明确何时收窄或回退子通道，绝不靠运行期补丁硬撑）

1. **静默错边即停**：C1/C2/C3 任一子通道在首轮 30 案或后续批量门禁中出现 ≥1 例“运行期选了非目标边导致几何偏差/曲面错位”，**立即收窄该子通道准入条件或默认关闭该子通道**（受影响样本回到 L3′ 自身冻结 Shape，保证发货几何正确）。查明静态证据规则漏洞前不得重开，禁止加运行期 `try/catch` 或二次匹配掩盖。
2. **MATCH 回退即停**：全量 `roundtrip-pass.txt` 或 CI `parity` job 出现任何已有样本从 MATCH 变为 NEAR/MISMATCH/FAIL：阻断合入/推送，回滚对应转换 PR 重查，不允许通过放宽容差、改判据或 xfail 掩盖（xfail 仅允许已证实的上游内核缺陷）。
3. **效果不回退底线**：若拓扑重构导致原本已 L1 转换成功的 dressup 或 PMI/倒角特征在 faijs 内部测试或转换语料中变成 L3′，视为回归，必须修复后才可推进 T3 删旧账本。
4. **目标承诺纪律**：本计划**不预设**“纯参数化从 149 提到 278”或任何其他未由数据支撑的目标数。验收看三件事：① 机制正确性（选中边身份在参数变化下稳定、零运行期尝试）；② 目标 dressup 对象 L1 转化的真实增量与覆盖原因迁移矩阵；③ 产品级纯参数化件数的真实增量（按 T0 最小阻断簇模型解释偏差原因）。

---

## 7. 风险与开放问题（评审时需用户确认的决策点）

1. **推荐评审结论**：是否同意把“第一梯队——边血统”重新定位为“拓扑底座重构 + dressup 静态证据裁决”的并行双仓工程，而放弃“单靠 core API 第 4 条快速冲高纯参数化产品数”的预期？若用户当前首要 KPI 是**短期内纯参数化产品数**而非**拓扑底座正确性**，建议先跑 T0.1 的高频最小阻断簇统计，按 T0 数据另排一个纯化冲榜专项（重点看 `Part::FeaturePython`/`Part::Feature` 模板化或高频 Sketch/Binder 组合簇），拓扑重构按基建节奏推进不被冲榜 KPI 催赶。
2. **无左值表达式的 origin 稳定性边界**：手写脚本中匿名链式调用（无 `const` 变量名、未显式传 `originKey`）在**插入前置语句**时 AST 语句序号仍可能变化。我们提供显式 `originKey` 作为彻底解，faijs-freecad 生成代码全部显式注入 `originKey` 不受影响；是否接受手写未命名链在“插入前置语句”时不保证 `origin` 不变（但插空行、格式化、同行展开成多行保证不变）？推荐接受并写进契约。
3. **多实例 `@inst:<instCode>` 实例后缀的稳定性与可读性**：Pattern 实例后缀**不使用**排序后的 `0,1,2` 数组下标（否则删掉第 0 个实例后其余实例的下标会整体前移），而采用**实例相对基准变换矩阵的规范化数值编码**（例如将平移量与旋转矩阵元素按固定精度量化后紧凑编码 `<instCode>`，并对实例变换值本身排序以保证同角色多实例集合规范有序）。这样增删其它实例或内核返回顺序变化都不会让保留实例的角色漂移。评审时请确认该编码格式（可用定精度紧凑字符串平衡长度与可读性）。
4. **`chained-dressup` 在 L3 基座上的处理**：若某产品上游基座仍是 L3′（`import_brep`），即使能在该 `.brp` 上用几何谓词选准边，发 `cad.fillet(importBrepBase, ...)` 只能提升“对象 L1 数”，不能让产品摆脱 `import_brep`。本计划默认对“基座含 L3 且不能使整链纯化”的情况保守维持 L3′（除非显式开关开启且静态几何验证通过）。是否同意该保守默认？推荐同意，避免指标虚高。
5. **存量手写 `EdgeTopoRef.faces` 与 `LineageGraph` 的外部消费者**：`faijs` 除本仓测试与 `faijs-freecad` 外，还可能有其他下游（如 `3d_editor` / `prelude` / MCP 后端）引用 `roleTable` 或 `TopoRef` 形状。T1.3/T3.1 实施前需先在 `faijs` 仓与关联下游 grep 消费面并列入 PR 描述，确保适配器覆盖所有仍在使用的外部调用，不在 T3.1 提前删除仍有外部引用的导出。
