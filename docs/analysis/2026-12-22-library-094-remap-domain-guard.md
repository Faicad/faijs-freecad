# library 094 改判 MATCH：edge-remap 跨域错配守卫（N-6）与多出 solid 的根口径

日期：2026-12-22
范围：`fixtures/library/094.FCStd`（MISMATCH → MATCH），以及 N-6 守卫对全批次的影响面复验。
结论：**094 改判 MATCH**（occt-wasm 第二通道 worst=1.53e-9，solids 29/29）；N-6 守卫在 14 件
受影响样本上**无 MATCH 退化**，2 件 MISMATCH 改善、其余维持。

## 1. 判定对照

| 通道 / 时点 | verdict | worst | solids (truth/cand) | dv（相对） | dA（相对） | faces |
|---|---|---|---|---|---|---|
| occt 通道，修复前产物 | MISMATCH | 0.0944 | 29 / 30 | 0.0200 | 0.0944 | 780 / 853 |
| occt 通道，修复后产物 | **MATCH** | 1.53e-9 | 29 / 29 | 1.08e-9 | 1.53e-9 | 780 / 832 |

修复后候选与真值 STEP 的体积 6153172.031015726 ↔ 6153172.024385497（差 6.6e-3 mm³）、
bbox 与中心完全一致。拓扑计数仍有差异（候选 faces 832 / edges 2068 vs 真值 780 / 2022），
属 STEP 写出的曲面分割口径差异，不影响 invariant 判据（`_judge-occt.mjs` 只裁决体积/面积/
bbox/质心/solids）。

## 2. 两层根因

### 2.1 多出的一个 solid（主因，已由既往根口径修复解决）

旧归档候选的 `main.fai.js` 组装里含 `Body001_out`（30 solids），修复后重转的组装不再含它
（29 solids）。文档证据（`Document.xml`）：

```
Body002.links = ['Clone', 'Origin011', 'Clone']      Clone.Base = Body001
Body004.links = ['Clone002', 'Origin013', 'Clone002'] Clone002.Base = Body001
```

即 `Body002`/`Body004` 是 `Body001` 的克隆体（各自再 `cad.place` 平移 ±9mm），`Body001`
在文档中被 Link 消费，不是独立根。转换器现行根口径（提交 `bf4235d` skip hidden and Context
XLink in doc-roots consumption、`e2b3c4f` 纯容器 truth root revive 门对齐 pick_roots）与
truth worker 的 `pick_roots` 一致，都不导出它；旧归档产生于该修复之前，故多导一个
约 123079 mm³ 的实体（相对 2%，正对应 dv=0.0200）。

**归因更正**：此前推断「truth `pick_roots` 误删了可见的 Body001，造成假 MISMATCH」不成立。
`Body001` 确实被 `Clone`/`Clone002` 引用（InList 非空），truth 的 29 solids 是对的；
假 MISMATCH 的来源是旧候选的多导出，而非 truth 口径。

### 2.2 Fillet001 的 edgeRef 跨域错配（N-6 守卫所修）

旧产物：

```js
let Fillet001 = cad.fillet(Pocket, { edges: [cad.edgeRef(Pocket, 8), cad.edgeRef(Pocket, 5), cad.edgeRef(Pocket, 2)], radius: 5 });
```

被引用棱应为文档锚定的 `Edge42/40/8`，运行期映射却发射 `8/5/2`。证据链：

1. `PartShape41.brp`（Pocket 冻结 Shape，51 边）的 0-based 序号 41/39/7 指纹逐一等于文档内存
   `Edge42/40/8`（`.brp` 枚举序 == FreeCAD EdgeN 域，前提成立）：
   `233.395946,-4,57|233.395946,0,57` / `233.395946,-4,-96|…,-96` / `-74.604054,-4,-96|…`；
2. `{40,8,2}` + r5 复算得 vol=123079.2307090825、area=66664.45072895245，与文档保存态逐位一致；
   已发的 `{8,5,2}` 得 123100.69089274279 / 66683.76489424669（偏 +21.4602 mm³）；
3. 重放域只有 33 边 ≠ 冻结/运行期域的 51 边：R-C 宽松判据（只要求被引用边唯一命中）让三条棱
   在小子集里按指纹巧合唯一命中，映射成错误的 8/5/2。

N-6 守卫（`src/edge-remap.ts`）在 `matchEdgeOrdinals` 之前先证「重放域 == 冻结域」：条数相等 +
每坐标 <1e-6 的贪心完美匹配（`fpNear`/`replayDomainMatches`）。51≠33 ⇒ `ok:false`，Fillet001
走 `frozenShapeFallback`，产物变为 `cad.import_brep({ asset: "PartShape42" })`，即 FCStd 保存态
（真值口径）。单测 `src/edge-remap.test.ts` 追加 driftKernel 两例（重放 1 边 → ok:false；
重放 3 边 → ok:true map 1→1），27 tests 全绿。

## 3. 影响面复验（14 件，`out/_rv.json`）

对全部 delta≠0 特征所在件加重转 + cliRun + occt 第二通道判定，与原判定对照：

| stem | 原桶 | 新判定 | worst | 原 worst | 结论 |
|---|---|---|---|---|---|
| 037 | MATCH | MATCH | 4.57e-8 | — | 保持 |
| 053 | MATCH | MATCH | 2.25e-11 | — | 保持 |
| 057 | MATCH | MATCH | 4.03e-13 | — | 保持 |
| 067 | MATCH | MATCH | 3.39e-10 | — | 保持 |
| 080 | MATCH | MATCH | 2.95e-14 | — | 保持 |
| 081 | MATCH | MATCH | 2.53e-14 | — | 保持 |
| 082 | MATCH | MATCH | 8.42e-10 | — | 保持 |
| 087 | MATCH | MATCH | 1.27e-9 | — | 保持 |
| 028 | MATCH | MATCH | 2.11e-14 | — | 保持（delta=0 抽样） |
| 078 | MISMATCH | MISMATCH | 0.249 | 0.265 | 维持（略改善） |
| 079 | MISMATCH | MISMATCH | 0.366 | 0.943 | 维持（大幅改善） |
| 036 | MISMATCH | MISMATCH | 0.147 | — | 维持（候选 26 vs 真值 56 solids） |
| 055 | MISMATCH | MISMATCH | 0.363 | 0.363 | 维持 |

注：`045` 无对应 `.FCStd`（library 编号缺号），非转换失败。

## 4. 遗留

- 078/079 仍 MISMATCH（克隆阵列实体的 solids 缺口），036 缺 ~30 solids，均与 N-6 无关，另行归因。
- truth 直读（`truth.jsonl` volume=6152952.527010368）与真值 STEP 回读（6153172.031015726）
  相差 219.5 mm³（相对 3.6e-5）：FCStd 直读口径与 STEP 导出/回读口径的差异，符合 §8 报告
  结论（库内附带 STEP 才是裁决参照）。
- 上报：`edge-remap` 在重放域与冻结域边数不一致时按「被引用边唯一命中」放行（本仓库 N-6
  已修）；harness 侧 FreeCAD `Part.read` 的 B 样条重构失真（050/051/072 实证）仍待处置。
