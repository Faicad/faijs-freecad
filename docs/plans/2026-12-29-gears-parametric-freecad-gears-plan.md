# faijs-gears 以 freecad.gears 为主 API 的参数化齿轮转换方案

> 方案出处：Kimi-K3.2-Flash + WorkBuddy

- 日期：2026-12-29
- 仓库：`faijs`（`packages/faijs-gears` 库、`packages/faijs-all` 打包入口） + `faijs-freecad`（转换器）
- 范围：`fixtures/gears` 10 件语料及通用 `freecad.gears` 生成的齿轮对象
- 上游语义基线：`freecad.gears` 源码 commit `16858bea808fac49fdfd600788043a9e87f3d92d`（`C:\git\F-cad\freecad.gears`）
- 语义参考数据：`docs/analysis/2026-12-29-gears-parity.md`（仅作转换/parity 现状背景；公式与属性映射以上述 commit 源码与实测 `Document.xml` 为准）
- 政策基准：`faijs-freecad/AGENTS.md`（静态择一、L1→L2→L3′、无 `blocked` 终态、MATCH 对拍清单口径）

## 1. 背景与目标

### 1.1 现状

`fixtures/gears` 10 件已全部转换并通过 v2 parity（10/10 MATCH）归档到
`fixtures/gears/MATCH/`。但最终 faijs 脚本中齿轮几何仍高度依赖 L3′ 导入：

- 10 件共 85 个 `cad` 调用，其中 `cad.import_brep` 34 个（40%）。
- 13 个齿轮特征本体全部是 `import_brep`：`BevelGear`×4、`InvoluteGear`×6、
  `InvoluteRack`×1（FreeCAD 对象类名 `InvoluteGearRack`）、`InternalInvoluteGear`×1、
  `LaternGear`（上游现类名 `LanternGear`）×1。`timing_gear_example` 的 `TimingGear`
  自身有保存态 `.brp`，但最终脚本中的实体经 Body 链末端（`Chamfer`/`Fillet`）冻结导入，
  未形成独立的齿轮 `import_brep`。
- 9 个齿轮派生布尔/倒角链（`bevel_gear_animation` Common×2；
  `bevel_gear_example` Fusion+Common；`bevelgear` Common/Cut/Chamfer；
  `gear-shaft` Cut/Cut001）因基座是 L3′ 而连带冻结。
- 其余 12 个 `import_brep` 与齿轮库无关（TechDraw/Shape2DView、BooleanFragments、
  Sketch 回退、独立 Chamfer/Revolve 等）。
- 34 个 `import_brep` 的算术分解为：`13（齿轮本体）+ 9（派生链）+ 12（非齿轮库对象）= 34`。
  若 13 个本体全部消除而 9 个派生链全部保留 L3′，`import_brep` 数为 `34 - 13 = 21`；
  只有派生链也全部消除时才可能降到 `12`。

已确认现有 `@faicad/faijs-gears`（当前 `version = 0.55.2`，`faijs` peer 为 `^0.55.0`，
cq_gears 移植）与 freecad.gears **同名参数语义不同、算法配方不同**：`clearance`/`backlash`/`shift`/`height`
语义、齿根过渡、二维圆角、`numpoints`、螺旋扫掠、伞齿/内齿算法均不能原样对齐，
无法在不改库的前提下复刻 `fixtures/gears` 的存盘几何。

当前保存态 XML 还有一个决定提取器形态的事实：**多数语料 `Document.xml` 中齿轮属性停留在旧版
schema**——6 类对象里大量存在 `teeth` 而非 `num_teeth`、旧 BevelGear 用 `m` 而非 `module`、
旧 Involute 系用 `beta`/`dw`/`da`/`df` 而非 `helix_angle`/`pitch_diameter`/`addendum_diameter`/`root_diameter`
（如 `bevel_gear_animation`、`bevel_gear_example`、`bicycle_chainring`、`gear-shaft`、
`gear_from_picture`、`timing_gear_example` 均为 `teeth` 或 `m`+`teeth`），且 `Proxy` 的 `module`
大量是向后兼容模块 `freecad.gears.features`，`class` 拼写为 `LaternGear` 等历史形式。
而 `Shape` 对应的 `.brp` 是历史版本落盘的几何（`open-no-recompute` 真值直接读取保存态 `Shape`），
其头部 `Locations` 矩阵等于对象的 `Placement`（实测 `bevel_gear_animation` 非恒等旋转 Placement
与 `.brp` 内嵌旋转矩阵一致）。

### 1.2 本方案目标

1. 在 `@faicad/faijs-gears` 中新增 **freecad.gears 兼容层**：以 commit `16858bea` 源码语义为规范
   （具体的许可证路径见 §7.1，未拍板前不进入公式实现），不使用现有 cq 算法。
2. 原有按 cq_gears 移植的 API **原样保留**：不改变其参数语义与行为，不迁移既有调用方；
   根入口 `@faicad/faijs-gears` 的导出集合不变（避免 `bevelGear` 等同名冲突）。
3. 通过 **`@faicad/faijs-all`** 对外提供兼容层子路径与命名空间（原因见 §2：该库当前不单独发布 npm）；
   转换器在转换期从已解析的 `FcstdDocument` 静态提取并迁移齿轮参数，发射 freecad 兼容层库调用，
   并**接入现有转换期同核等价门循环**；门 PASS 才保留参数化，FAIL / 提取不完整 / 库返回 `err`
   均由转换器静态冻结为 L3′。
4. 预期目标（非反物理硬门）：消除齿轮本体与可达派生链的 `import_brep`，保持 10/10 MATCH、
   `gateSummary.unproven === 0`、既有非 gears 语料定向回归不退化；实际 `import_brep` 与等级计数
   以最终发射脚本实测为准。

### 1.3 非目标

- 不做 freecad.gears 与 cq_gears 之间的参数自动换算（两者不是同一语义）。
- 不修改现有 cq 兼容 API；不删除旧实现。
- 不放松 v2 parity judge 判据；不放松转换期等价门默认 `GATE_TOLERANCE = 1e-8`（`src/equivalence-gate.ts:25`）。
- 不修改既有非 gears 语料的 golden 与归档；`fixtures/gears/MATCH/` 仅在本方案验收通过后按新参数化结果更新。
- 不追求“外观等价的工程齿轮”；目标是复刻 `freecad.gears` 存盘 BRep。
- 不在最终脚本中引入运行期探测、try/catch 降级或回退重试；参数化与否在转换期一次裁决。
  上游 `generate_gear_shape` **算法内部**的确定性条件分支（如 root fillet 失败的特定回退插边算法，
  见 §3.2）属于要复刻的几何算法本身，不属于管线运行期降级。

## 2. 总体架构与分发链路

```
FCStd (Document.xml + 保存态 .brp)
        │
        │  document.ts 已解析为 FcstdDocument（FcstdObject.type + properties Map）
        ▼
[静态] gear 对象识别（Proxy module/class） + schema 迁移投影 + 属性提取
        │                                   └──► GearSpec（kind + params + provenance）
        │                                           │
        │                                           ▼
        │                          feature-translate.ts 返回 translated verdict（CadCall: gearsFreecad.*）
        │                                           │
        │                                           ▼
        │                          codegen.ts 渲染库调用 + 单次 Placement（M8.3 路径）+ 顶部 import
        │                                           │
        ▼                          ▼
[转换期] convert.ts 现有等价门循环（certifyGeneratedProduct + evaluateHandlePair）
        │       齿轮 reason 映射 crossKernelPolicy = 'structural-witness'
        ├─ PASS（或 internal 被消费根覆盖） ──► 保留库调用，parametricLevel = 'L1-lib'
        └─ FAIL / runtimeError / 未认证 ──────► 现有 freezeRoot 静态改写 L3′，重生成并复证
        ▼
最终 faijs 脚本（model/*.faijs） + mapping.json（证书 / gateCoverage / provenance / L1-lib 标注）
```

### 2.1 包分发与 `@faicad/faijs-all` 接线（关键约束）

- `@faicad/faijs-gears` 在 `faijs/scripts/lockstep-lib.mjs` 的 `NEVER_PUBLISHED` 集合中，
  **不会单独发布到 npm**；它的 `dist` 由 `packages/faijs-all/build.mjs` 复制进
  `faijs-all/dist-bundled/faijs-gears/`（`fs.cpSync` 复制整个 `faijs-gears/dist`，因此
  `src/freecad/*.ts` 编译产物会自动落在 `dist-bundled/faijs-gears/freecad/`）。
- 当前版本事实：`faijs` 家族版本为 `0.55.2`（`config.faijsVersion`），`faijs-gears@0.55.2` 的
  peer 为 `@faicad/faijs ^0.55.0` 与 `occt-wasm ^5.29.0`；`faijs-freecad/package.json` 声明的
  `@faicad/faijs-all` 是 `^0.54.1`（semver `0.x` 规则下**不包含** `0.55.x`）。本地开发时
  `faijs-freecad/node_modules/@faicad/faijs-all` 是指向本地工作区的链接，但 `faijs-freecad`
  GitHub CI 执行 `npm ci` 从 registry 安装——**凡本地链接而不写入 `package.json` + `package-lock.json`
  的升级，CI 不可复现**。
- 因此分发与导入分两层：
  1. **monorepo 内部子路径**：`packages/faijs-gears/package.json` `exports` 增加
     `"./freecad": { "types": "./dist/freecad/index.d.ts", "default": "./dist/freecad/index.js" }`
     （`tsconfig.build.json` `rootDir: src` 自动产出 `dist/freecad/`）。修改 `exports` 后检查
     `node scripts/gen-type-tests.mjs --check`（若覆盖该包则先 `--write` 重新生成）。
  2. **对外发布与脚本导入子路径**：`packages/faijs-all/package.json` `exports` 增加：
     `"./gears-freecad": { "types": "./dist-bundled/faijs-gears/freecad/index.d.ts", "default": "./dist-bundled/faijs-gears/freecad/index.js" }`
     并在 `faijs-all` 根导出中增加命名空间 `gearsFreecad`（由 `build.mjs` 生成）。
     `build.mjs` 调整方式：给模块描述符增加独立的 `bundleEntry`（如 `faijs-gears/freecad/index.js`），
     使入口生成与 namespace 生成（`export * as gearsFreecad from './dist-bundled/faijs-gears/freecad/index.js'`）
     引用 `bundleEntry`，而**目录复制仍只由 `SUB_PACKAGES` 中 `faijs-gears` 一项负责**，避免重复复制、
     `index.js` 路径假设（`./dist-bundled/${m.short}/index.js`）和 `build` 顺序数组把不存在的包名送进 `runWorkspaceBuild`。
- **最终脚本使用的导入语句固定为命名空间导入**：

  ```faijs
  import * as gearsFreecad from '@faicad/faijs-all/gears-freecad'
  ```

  理由：① 运行时 `loadLibBindings`（`runtime.ts:2978` 附近）只自动装载 `kind === 'namespace'` 的 import；
  ② `@faicad/faijs-all/gears-freecad` 在 npm 安装 `faijs-all` 时可经 `exports` 解析；
  ③ 该字符串不包含 `'freecad/'` 子串，不触发 `parametric-purity.ts:122` 的 `model source references freecad/ shadow` 门禁；
  ④ 与 `faijs-gears-flow.test.ts:31` 的 `import * as gears` 模式一致。
- **转换器内部各执行环境必须显式可用该命名空间**（因为导入自动装载依赖 `ports.libLoader`，
  而下面几处目前都缺）：
  - `src/equivalence-gate.ts` `certifyEmission`（`createRuntime(ports).execute(...)`）与
    `executeGeneratedProduct`（`createNodePorts()` + `createRuntime(ports, {}, ...)`，`equivalence-gate.ts:488-516`）；
  - `scripts/candidate-root-brep.ts:294-301`（`createRuntime(ports, {}, ...)`）。
  统一在这些位置导入 `@faicad/faijs-all/gears-freecad`（namespace）并调用
  `runtime.registerLib('gearsFreecad', gearsFreecad, { autoLift: true, packageName: '@faicad/faijs-all', lib: { role: 'library', conformsTo: 'freecad.gears', platform: ['occt'] }, peers: { 'occt-wasm': '^5.29.0' } })`。
  预注册后即使脚本含同名 import，运行时也会在 `this.libs[imp.localName]` 命中而跳过 `libLoader`
  （`runtime.ts:2984`）；在 `ports.libLoader` 装配了 `cliPortsLibLoader` 的宿主里，未预注册时
  `libLoader.loadLib` 走 `import('@faicad/faijs-all/gears-freecad')` 也能成功。注意 `platform: ['occt']`
  若同时传 `peers` 则 `peers` 必须含 `occt-wasm`（`lib-decl.ts` 单向 peer 约束）。
- **版本对齐步骤**：在 `faijs` 仓实现并测试通过后，若需向 npm 发布含 `./gears-freecad` 的新版
  `@faicad/faijs-all`（及其依赖的 `@faicad/faijs` 家族线），版本号一律走 `npm run set-version -- <ver>` +
  `node scripts/check-lockstep.mjs` 并按发布流程发布（禁止手改版本号）。`faijs-freecad` 的
  `dependencies` / `peerDependencies` / `devDependencies` 中 `@faicad/faijs-all` 改为带补丁号下限的
  范围（如发布 `0.55.3` 则用 `^0.55.3`，确保 `npm ci` 不会解析到不含新子路径的早期 `0.55.0`），
  同步刷新 `package-lock.json`，并用真实 `npm ci`（而非本地手工链接）验证安装解析。

## 3. 库侧设计（`packages/faijs-gears`）

### 3.1 模块布局与公共 API

新增目录 `src/freecad/`（TS 内部文件全小写连字符；相对导入不带 `.ts` 后缀由构建后处理补 `.js`，
与同包现有源码风格一致）：

| 文件 | 对应上游源码（commit `16858bea`） | 内容 |
|---|---|---|
| `math.ts` | `pygears/_functions.py` | `linspace`、`rotation`/`reflection`、`trimfunc`、`nearestpts`、`diff_norm`、`rotation3D`/`reflection3D`、`intersection_line_circle` |
| `involute-tooth.ts` | `pygears/involute_tooth.py` | `InvoluteTooth`（第 43–213 行）与 `InvoluteRack`（第 217–307 行）全公式 |
| `bevel-tooth.ts` | `pygears/bevel_tooth.py` | `BevelTooth` 全公式（`z`、`module`、`pressure_angle`、`pitch_angle`、`clearance`、`backlash`、`points`、`_update`） |
| `basegear.ts` | `freecad/gears/basegear.py`（176–332 行） | `fcvec` 语义（Vec3 构造）、`part_arc_from_points_and_center`、`helical_extrusion`、`make_bspline_wire`、`points_to_wire`、`rotate_tooth`、`fillet_between_edges`、`insert_fillet` |
| `involute-gear.ts` | `freecad/gears/involutegear.py`（377–465 行） | `InvoluteGear` 的 `generate_gear_shape` 全分支（不含 Placement 与 `BaseFeature`） |
| `internal-involute-gear.ts` | `freecad/gears/internalinvolutegear.py`（325–407 行） | `InternalInvoluteGear` 的 `generate_gear_shape` 全分支 |
| `involute-rack.ts` | `freecad/gears/involutegearrack.py`（199–307 行）+ `pygears` `InvoluteRack` | `InvoluteGearRack` 的齿条轮廓构造与挤出/放样分支（调用 `InvoluteRack` 做参数计算与 `transverse_pitch`） |
| `bevel-gear.ts` | `freecad/gears/bevelgear.py`（155–259 行） | `BevelGear` 的 `generate_gear_shape` + `spherical_rot` |
| `lantern-gear.ts` | `freecad/gears/lanterngear.py`（85–150 行） | `LanternGear` 的 `generate_gear_shape`（无 loft） |
| `timing-gear.ts` | `freecad/gears/timinggear.py`（60–104、185–325 行） | `TimingGear` 的 `data` 常量表与 `generate_gear_shape`（纯圆弧齿廓，无 loft/B-spline；不含 `timinggear_t.py` 的 `TimingGearT`） |
| `index.ts` | — | 导出下述 6 个工厂函数、参数 TS 类型、`contractVersion`（= `CONTRACT_VERSION`，`registerLib` 强制要求）、`libManifest`/`checkLibManifest`（本命名空间独立一份）与 `freecadSource` 元数据 |

子路径 API（参数名逐字沿用 FreeCAD 属性名；角度参数在库内统一为 **rad**，长度统一为 **mm**）：

```ts
// @faicad/faijs-gears/freecad（monorepo）/ @faicad/faijs-all/gears-freecad（npm）
export function involuteGear(p: FreecadInvoluteGearParams): Promise<Result<BrepHandle, string>>
export function internalInvoluteGear(p: FreecadInternalInvoluteGearParams): Promise<Result<BrepHandle, string>>
export function involuteRack(p: FreecadInvoluteGearRackParams): Promise<Result<BrepHandle, string>>
export function bevelGear(p: FreecadBevelGearParams): Promise<Result<BrepHandle, string>>
export function lanternGear(p: FreecadLanternGearParams): Promise<Result<BrepHandle, string>>
export function timingGear(p: FreecadTimingGearParams): Promise<Result<BrepHandle, string>>
```

约定：

- 参数类型命名注意：FreeCAD 类是 `InvoluteGearRack`，故参数接口名用 `FreecadInvoluteGearRackParams`
  （库函数名 `involuteRack` 与转换器 `GearSpec.kind = 'InvoluteGearRack'` 的对应关系在适配表中固定，
  不使用同名歧义字符串）。
- 返回 `Promise<Result<BrepHandle, string>>`：每个导出函数复用/抽取与 `src/index.ts` `run` 相同的包装
  （`try { ok(build(...)) } catch (e) { err(message) }`），公式定义域错误或内核失败统一落 `err(reason)`。
- `BrepHandle` 代表上游 `TopoShape` 结果，**不强行保证单一 solid**：上游 `height == 0` 时多个类返回
  开放 Wire（`InvoluteGear`/`InvoluteGearRack`/`LanternGear`/`TimingGear`）或两个 Wire 的 Compound
  （`InternalInvoluteGear` 第 393–394 行），必须按上游返回对应形状而非造伪实体。转换器只对 solid
  通道候选进入参数化裁决。
- 库函数只构建 **generate_gear_shape 的局部坐标几何**：
  - `obj.Placement` 不放进库，由转换器施加一次 `cad.place`；
  - **`BevelGear` 的 `reset_origin` 例外——它在 `generate_gear_shape` 内**（`bevelgear.py:213-217`），
    必须烘焙进库内局部输出（见 §3.2），默认 `reset_origin = true`；
  - `BaseFeature` 融合不属于 `generate_gear_shape`（在 `basegear.py:143-152` `execute` 中），
    库不做 `BaseFeature` 融合，由转换器显式处理（见 §4.2）。
- 每个函数附 `freecadSource: { repo: 'freecad.gears', commit: '16858bea808fac49fdfd600788043a9e87f3d92d', files: [...] }`
  元数据（普通只读常量，不作为函数上的 `fn.kernel` / `fn.outputs` 注解，避免被 `admitCompatLib` 当作
  单函数内核/多输出声明处理）。单函数**不设置 `fn.kernel`**，引擎约束走命名空间/库级
  `lib: { role: 'library', platform: ['occt'] }`（`gearKernel()` 内部仍保持既有 occt-only 断言）。
- `libManifest` 结构沿用 `src/index.ts:377`：`packageName` 填 `'@faicad/faijs-all'`（或注明子路径来源），
  `lib: { role: 'library', conformsTo: 'freecad.gears', platform: ['occt'] }`（`conformsTo` 为非空字符串即可，
  见 `lib-decl.ts:110`），`functions` 登记上述 6 个函数名；本目录自己的 `checkLibManifest` 校验本命名空间导出。

### 3.2 各对象必须复刻的语义（按源码逐行核对后的精确口径）

| 对象 | 属性与库参数语义 | 必须逐式复刻的关键算法点（含易错点） |
|---|---|---|
| `InvoluteGear` | `num_teeth`、`module`（mm）、`pressure_angle`（rad，XML 度值转 rad）、`shift`、`height`（mm）、`clearance`（无量纲，默认 0.25）、`head`（默认 0）、`backlash`（mm，XML `<Float>`）、`reversed_backlash`、`undercut`、`numpoints`（默认 20，语料多处为 6）、`head_fillet`/`root_fillet`（无量纲系数，默认 0）、`axle_hole`/`axle_holesize`、`offset_hole`/`offset_holesize`/`offset_holeoffset`、`helix_angle`（rad）、`double_helix`、`properties_from_tool`、`simple` | `InvoluteTooth`：`_calc_gear_factors`（`properties_from_tool` 真时 `pressure_angle_t=atan(tan(pa)/cos(beta))`、`m=m_n/cos(beta)`，否则 `pressure_angle_t=pa`、`m=m_n`；`c=clearance*m_n`、`da`/`df` 中混用 `m_n` 与 `m` 的原样公式 92–93 行；`dg<=df` 才置 `involute_start` 128–129 行；`angular_backlash=backlash/(d/2)`）；`points(num)` 154–180 行（`undercut=false` 且 **`dg > df`** 时 `u1` 为沿径向落到 `df` 的 **2 点数组** `[ [p0*df/(diff_norm*2)], [p0] ]`）；`InvoluteGear` 拼接（`rot=rotation(phipart)`、`pts.append([pts[-1][-1], rotated_pts[0][0]])`、`pts += rotated_pts`）；`points_to_wire` **以 `len(i) === 2` 判直线段、否则 `BSplineCurve.interpolate`**（`basegear.py:274`；若 `numpoints=2` 同样落直线分支，保持上游判据）。圆角段（393–436 行）：`r_head = head_fillet*module`、`r_root = root_fillet*module`；`undercut && r_root !== 0` 时 **`r_root` 置 0 并告警（继续，不返回 `err`）**；`edges.length === 11` 时 `pos_head=[1,3,9]`、`pos_root=[6,8]`、`edge_range=[2,12]`，否则 `pos_head=[0,2,6]`、`pos_root=[4,6]`、`edge_range=[1,9]`（原索引有重叠，逐字保留）；`insert_fillet` 每次净增 1 个元素（`radius<=0` 时插入 `[e1, null, e2]`，最后统一滤掉空项）。**root_fillet 的 `try/except RuntimeError` 回退分支必须复刻**：捕获后 `edges.pop(8)`、`edges.pop(6)`、`edge_range=[2,10]`、`pos_root=[5,7]` 重插后 `break`；head_fillet 失败不在 try 内，直接上抛转 `err`。`rotate_tooth`（`basegear.py:284-290`）：`flat_shape.push(flat_shape[last].transformGeometry(rot))` **链式对上一个结果再变换**，不是对原齿统一旋转 `t` 次。`height==0` 返回 profile Wire；`beta==0` 沿 +Z `extrude`；`beta!=0` 用 `helical_extrusion(base, height, height*tan(beta)*2/d, double_helix)`。`simple=true` 返回 `makeCylinder(dw/2, height)`。孔布尔（454–462 行）：仅 `axle_hole && axle_holesize > 0` / `offset_hole && offset_holesize > 0` 时 `cut` 圆柱（高 `2*height`、底 `-height/2`），**offset_hole 圆心 X = `-offset_holeoffset`**（负号易漏）。`gear.backlash` 在 `InvoluteTooth` 中为 `backlash.Value * (-reversed_backlash + 0.5) * 2`（带符号，与 `angular_backlash` 非同一量） |
| `InternalInvoluteGear` | `num_teeth`、`module`、`pressure_angle`、`shift`、`height`、`thickness`（mm，默认 5）、`clearance`（默认 0.25）、`head`（默认 **-0.4**）、`backlash`、`reversed_backlash`、`numpoints`、`head_fillet`、`root_fillet`、`helix_angle`、`double_helix`、`properties_from_tool`、`simple`；**无 `undercut` 属性输入、无轴孔/偏置孔属性与孔布尔** | `generate_gear_shape`（325–407 行）：`gear.double_helix` 先赋值；`gear.undercut = false`（329 行硬编码）；**`gear.clearance = fp.head`、`gear.head = fp.clearance`（互换，333/337 行）**；`gear.backlash = backlash * (reversed_backlash - 0.5) * 2`（系数符号与外齿相反，335 行）；`outside_diameter = pitch_diameter + 2*thickness`；`addendum_diameter`/`root_diameter` 取 `gear.df`/`gear.da` 互换；外轮廓圆 `outer_circle` 半径 `outside_diameter/2` 且 `.reverse()`（353 行）；`r_head = root_fillet * module`、`r_root = head_fillet * module`（362–363 行半径对调，后续 `pos_head`/`pos_root` 变量名与上表相同但喂的是这两个半径）；`part.Face([outer_circle, profile])` 成内外环面；`beta==0` extrude，`beta!=0` `helical_extrusion`；`height==0` 返回 `part.makeCompound([outer_circle, profile])`；`simple=true` 用 `outer_circle` + 半径 `pitch_diameter/2` 反向圆 `inner_circle` 组成 `Face` 后直接沿 +Z extrude（`simple` 分支不做螺旋扭转，404–407 行） |
| `InvoluteGearRack` | `num_teeth`、`module`（mm）、`height`（mm）、`thickness`（mm，默认 5）、`pressure_angle`（rad）、`head`（默认 0）、`clearance`（默认 0.25）、`add_endings`（默认 true）、`simplified`（默认 false）、`head_fillet`/`root_fillet`（默认 0）、`helix_angle`（rad）、`double_helix`、`properties_from_tool` | 参数写入 `obj.rack`（`z = num_teeth`、`m = module.Value`、其余按 200–215 行，注意 `rack.z` 而不是 `rack.num_teeth` 被写入）；`m_n, pitch, pressure_angle_t = rack.compute_properties()`。齿形坐标（224–241 行）**直接以 `[y_i, x_i]` 顺序构造点 `p1..p6`**（即交换 x/y 分量），随后 5 条线段经 `insert_fillet` 在边位 `0`（`m*root_fillet`）、`2`（`m*head_fillet`）、`4`（`m*head_fillet`）、`6`（`m*root_fillet`）插圆角；`p_end`/`p_start` 取 `tooth_edges[-2]`/`[1]` 的顶点并给 `p_start` 加 `[0, pi*m]`；齿之间沿 Y 平移 `pi*m`；`add_endings` 前后补端边；底边 `p_start_1 = p_start - [thickness, 0]`（沿 -X 后退 `thickness`，278–279 行）后封成闭合 `pol`。**坐标朝向已由 `[y_i, x_i]` 写死在点列里，输出不再叠加任何额外“旋转 -90°”或平移**（`obj.Placement` 仍由外部施加）。高度分支（289–307 行）：`height==0` 返回 `pol` Wire；`rack.beta==0` 沿 +Z `extrude`；`double_helix` 用 **`part.makeLoft([pol, pol2, pol3], true, true)`（ruled=true）**，其中 `pol2` 平移 `[0, tan(beta)*height/2, height/2]`、`pol3` 平移 `[0, 0, height]`；其余螺旋齿条用 **`part.makeLoft([pol, pol2], true)`（2 参形式，ruled 取上游默认值）**、`pol2` 平移 `[0, tan(beta)*height, height]`（不走 `helical_extrusion`） |
| `BevelGear` | `num_teeth`、`module`（mm）、`pressure_angle`（rad）、`pitch_angle`（rad）、`height`（mm）、`clearance`（无量纲因子，默认 **0.1**，非 mm 弧长）、`backlash`（mm）、`beta`（rad，螺旋角，默认 0）、`numpoints`（默认 20）、`reset_origin`（默认 true）、`has_version`（布尔，表示对象 `PropertiesList` 是否含 `version` 属性，见下） | `generate_gear_shape`（155–218 行）：`gear.pressure_angle = (90 - deg(pressure_angle)) * pi/180`（注意上游 `(90 - fp.pressure_angle.Value)` 先把度换成 90-度再转 rad）；`gear.pitch_angle = pitch_angle`、`gear.z = num_teeth`、`gear.module = module`；`max_height = module*num_teeth/2/tan(pitch_angle)`，`height >= max_height` 只告警不阻断；`gear.backlash = backlash`；`scale = module*num_teeth/2/tan(pitch_angle)`；`gear.clearance = clearance / scale`（故 `gear.clearance` 与 `fp.clearance` 不同值）；`pts` 的齿间桥接循环用 `rot = rotation3D(-2*pi/num_teeth)` 且 `rotated_pts = list(map(rot, rotated_pts))` **链式旋转累积**（180–183 行），末尾再闭合一格。`scale_0/scale_1` 分支判据是 **`version` 属性是否存在**（186 行 `if not "version" in fp.PropertiesList`），**不是字符串版本号比较**：无 `version` → `scale_0 = scale - height/2`、`scale_1 = scale + height/2`；有 `version` → `scale_0 = scale - height`、`scale_1 = scale`（`scale_1` 即齿顶锥距）。`beta==0`：两层截面各由 `make_bspline_wire([scale_i * p for p in pts])` 构成（注意 `make_bspline_wire` 对 `pts` 的每个分段各插一条 B-spline 再 `part.Wire`，与 `points_to_wire` 不同）；`beta!=0`：在 `linspace(scale_0, scale_1, 20)` 的 20 个尺度层上，先算常量 `angle = beta * sin(pi/4) / sin(pitch_angle)`，再对每个缩放后点执行 `spherical_rot(p, angle)`（`spherical_rot` 内 `new_phi = sqrt(norm(point)) * phi`、`rotation3D(-new_phi)(point)`，`sqrt(norm)` 按源码原式保留，257–259 行）生成 `points` 后走 `make_bspline_wire`。整体 `part.makeLoft(wires, true)`。`reset_origin=true` 时构造矩阵 `mat.A33 = -1`、`mat.move([0,0,scale_1])` 并调用 **`shape.transformGeometry(mat)`**（GTransform，不是 Placement/rotate）得到最终局部 solid。库参数中传 `has_version: boolean`（或 `versionPresent: boolean`）驱动该分支 |
| `LanternGear` | `num_teeth`、`module`、`bolt_radius`（mm，默认 1）、`height`（mm）、`num_profiles`（整数，默认 **10**，语义是**单条齿廓渐开线的采样点数**，不是 loft 层数）、`head`（默认取对象值，一般为 0） | `generate_gear_shape`（85–150 行）：`r_0 = m*teeth/2`、`r_r = bolt_radius`、`r_max = r_0 + r_r + head*m`；`phi_max = (r_r + sqrt(r_max^2 - r_0^2)) / r_0`；`find_phi_min`（94–102 行单变量方程）以初值 `phi_0 = (phi_max + r_r/r_0*4)/5` 调 `scipy.optimize.root` 求根得 `phi_min`（数值求解器细节见 §3.3）；`phi = linspace(phi_min, phi_max, num_profiles)`；`x = r_0*(cos(phi)+phi*sin(phi)) - r_r*sin(phi)`、`y = r_0*(sin(phi)-phi*cos(phi)) + r_r*cos(phi)`；`xy2 = xy1 * [1, -1]`；`bsp_1`/`bsp_2` 分别用 `BSplineCurve.interpolate` 拟合 `xy1`/`xy2`（点数 = `num_profiles`）；`arc = part.Arc(p_1, [r_0-r_r, 0], p_2)`；`p_3 = rotation(2*pi/teeth)(p_2_end)`；齿间弧 `l = part_arc_from_points_and_center(p_1_end, p_3, [0,0])`；单齿闭合线 `w = part.Wire([w_2, arc, w_1, l])`（注意线内边顺序）；再令 `rot` 矩阵初始单位、每次循环 `rot.rotateZ(2*pi/teeth)` 后 `wires.append(w.transformGeometry(rot))`（`w` 恒为原始齿，`rot` 矩阵累积），`part.Wire(wires)` 合并全部齿边为一条闭合大线 `wi`；`height==0` 返回 `wi` Wire，否则 **`part.Face(wi).extrude([0,0,height])`——全过程采用 `extrude` 成形，无 `makeLoft`**。参数域失败（如 `num_profiles < 2` 导致插值点数不足、`r_max < r_0` 致 `sqrt` 非实数）上抛由外层转 `err` |
| `TimingGear` | `num_teeth`、`type`（枚举字符串，上游可选全集 `['gt2','gt3','gt5','gt8','htd3','htd5','htd8']`）、`height`（mm） | `data` 常量表键为 `pitch, h, u, r0, r1, rs, offset`（**是 `u` 不是 `H`**；`u` 为节圆到齿顶径向差）。`generate_gear_shape`（185–325 行）：`offset == 0` 时按 202–227 行构造 **4 段圆弧**（`part_arc_from_points_and_center` 与三点 `part.Arc`，含 `reflection(-phi5 - pi/2)` 与 `[-1,1]` 镜像）；`offset != 0` 时按 230–311 行闭式公式算 `phi_12`/`phi4`（原根式与 `2*arctan` 表达式逐字保留）并构造 **6 段圆弧**。所有段 `part.Wire(arcs)` 成一个齿 `wire`；随后循环中 **`wire = wire.transformGeometry(rot)` 原地累加变换**（`rot` 为固定旋转矩阵 `rotateZ(2*pi/num_teeth)`，315–319 行——与 LanternGear 的“固定 `w` + 累加矩阵”写法不同，按各自源码逐行复刻）push 进 `wires`；`part.Wire(wires)` 合并后 `height==0` 返回 Wire，否则 `part.Face(wi).extrude([0,0,height])`。**无 B-spline 齿廓、无 loft**（B-spline/loft 属于另一个类 `TimingGearT`） |

`InvoluteTooth._update` 兼容语义（`involute_tooth.py:210-213`）：当 `properties_from_tool` 属性不存在于
反序列化对象上时补 `true`（不是默认 `false`）。库内按显式传入参数构建 tooth 对象时直接显式传
`properties_from_tool`（提取器侧已按 §4.1 从 XML/JSON 解析出该布尔值），避免隐式默认值歧义。

### 3.3 内核接口与能力缺口

- 复用 `src/kernel/` 的 `gearKernel(): { l1, occt }` 取用方式（每次调用重取，不缓存句柄；`faijs-gears` 为
  occt-only 平台库）。新代码只经 `gearKernel()` / 平台内核出口访问内核，**不直接 `import 'occt-wasm'`**。
- 现有 `GearOcct` 仅 4 个方法（`loft`、`healWire`、`split`、`projectPointOnFace`，`src/kernel/gears.ts:55-75`），
  远不足以覆盖 freecad 兼容层。S0/S1 前必须逐项核对 `getOcctKernel()`（`OcctBrepEngineApi` / `occt-wasm`）
  是否已有以下原生能力；有则加入齿轮平台内核接口，没有则在 core 平台面补齐或登记上游待补能力清单
  （库对应路径返回 `err`，转换器回 L3′，不用 JS 伪几何替代）：

  1. **二维圆角 `ChFi2d.FilletAPI`（最高风险缺口）**：上游 `fillet_between_edges` 使用
     `part.ChFi2d.FilletAPI()`（OCCT `BRepFilletAPI_MakeFillet2d`），`init(edge1, edge2, pln)` →
     `perform(radius) > 0` → `result(p0)`（`basegear.py:293-311`），其中平面法向由两端点切向量叉积及
     `reversed` 符号决定。L1 `BrepEngineApi` 的 `fillet` 是三维实体边圆角，**不能替代**。
     若 occt-wasm 未暴露 2D fillet API，须作为内核前置任务先补；不同 OCCT 版本 `ChFi2d` 的成败/圆弧结果
     也会影响 `edges.length` 与 `pos_*` 索引分支。
  2. **曲线插值与直线/线框/面构造**：`BSplineCurve.interpolate(points)`（三次无切向插值；L1
     `interpolatePoints(points, 3)` 仅支持 degree 3，`occt-primitives.ts:784`——需核对与 FreeCAD
     `interpolate` 的参数化方式（弦长/向心）及节点向量是否一致，否则相同插值点也会生成不同曲线）、
     直线段 `LineSegment`、无序/带方向边组 `Wire`（含 `outer_circle.reverse()` 及多 Wire 列表拼成的闭合大 Wire）、
     `Face(wire)` / `Face(wires)`（外环+内环）、`makeHelix`、封盖与 `sew`/`makeShell`/`makeSolid`/`makeCompound`。
  3. **螺旋扫掠精确选项**：`BRepOffsetAPI.MakePipeShell(path)` 配 `setFrenetMode(true)` 与
     `add(profile, false, false)`（`withContact=false, withCorrection=false`），spine 为
     `part.makeHelix(pitch, height, 10.0, cone_angle=0, lefthand=(angle<0))`；`double_helix` 先平移 face 与 spine 各
     `height/2`、扫半高壳、关于 `z=height/2` 镜像壳面（上游 mirror 后需经中间 `makeCompound` 再取 `.Faces` 的
     hack 才会非空，241–242 行），再加底面 `makeShell`/`makeSolid`。若 L1 `sweep`/`pipeShell` 未暴露
     Frenet 与 `withContact/withCorrection` 标志，须在平台层补齐。spine 起点相位须与 `part.makeHelix` 对齐。
  4. **`transformGeometry`（`BRepBuilderAPI_GTransform`）**：`rotate_tooth`（链式）、`BevelGear.reset_origin`
     （含 Z 镜像缩放矩阵）、`LanternGear`/`TimingGear` 齿间旋转都调用 `shape.transformGeometry(mat)`。
     GTransform 会把圆弧/直线等曲线几何转换为 B-spline 表示，直接影响后续 `Face`/`extrude`/`loft` 的面类型与
     `FaceSignature`；**不能用普通刚体 `rotate` 或 `transformShape` 顶替**。须核实 occt-wasm 是否暴露
     GTransform 接口，未暴露则列为 S1 前置内核缺口。
  5. **定长 loft**：`BevelGear` `part.makeLoft(wires, true)`（`isSolid=true`，ruled 默认 false）、`InvoluteRack`
     的 `makeLoft([...], true[, true])`——核实现有 `GearOcct.loft(wires, isSolid, ruled)` 封装是否逐参透传
     `isSolid` 与 `ruled`（`src/kernel/gears.ts:65` 声明为 `loft(wires, isSolid, ruled)`，直接调用并核对实现透传）。
- `numpy` 向量运算用纯 TS 数组实现并保持上游运算顺序与 `Math.PI` 常量；`linspace` 与 numpy 一样包含端点。
- `LanternGear` 的 `scipy.optimize.root(find_phi_min, x0)`（默认 method `'hybr'`）是单变量标量求根：
  用确定性 1D 混合牛顿/割线法（固定初值 `x0 = (phi_max + r_r/r_0*4)/5`，固定最大迭代上限，失败抛错转 `err`，
  不使用 `Math.random` 扰动）。由于 `scipy.optimize.root` 默认 `xtol` 在 `~1.49e-8` 量级而非机器精度，
  下游测试对根值与曲线点分开设容差（见 §3.4），不用 1e-12 硬卡默认容差根算出的点集。

### 3.4 库侧验证

1. **逐点/中间几何 golden**（JSON 存 `packages/faijs-gears/test/fixtures/freecad/`，测试内用 `import.meta.url`
   相对路径经 `fs` 读取，不把 fixture 打进发布 `dist`）：
   - 用 FreeCAD 1.1.4 自带 Python 环境运行 `scripts/freecad-gears-golden.py`（`freecad.gears` 固定 checkout
     commit `16858bea`；脚本放在 `faijs` 仓开发脚本目录，由 FreeCAD Python 执行以具备 `FreeCAD`/`Part`/`numpy`/`scipy`），
     生成两类夹具：
     a) 纯公式层：`InvoluteTooth` 的 `involute_points`/`undercut_points`/`points`、`BevelTooth.points`、
        `InvoluteRack.compute_properties`，以及 `LanternGear` 的 `phi_max`/`phi_min` 与各 `xy1/xy2` 点列；
     b) **齿廓线框与圆角层**：把 FreeCAD 内部 `points_to_wire`/`insert_fillet`/`rotate_tooth` 或各对象
        `generate_gear_shape` 得到的线框顶点、各边离散点（如每边 32 点）与单实体 solid 的局部 bbox 写入夹具——
        覆盖 `insert_fillet` 索引切片、`rotate_tooth` 累积 GTransform 等点集 golden 覆盖不到的环节。
   - 纯公式层（不含 `phi_min` 求解链）TS 逐点相对误差 ≤1e-12；
   - `LanternGear`：`phi_min` 本身校验方程残差接近 0 且与 Python 值差 ≤1e-7（实测后收紧并固化阈值），
     曲线点公式测试通过内部接口注入 golden 的同一 `phi_min` 后比对 ≤1e-12；插值所得 B-spline 曲线另做
     参数中点采样距离比对（容差按拟合差异实测校准，并在测试中写明数值依据）。
2. **B-spline 插值一致性专项测试**：同一组 golden 点分别经 FreeCAD `BSplineCurve.interpolate`（取 `.getPoles()`）
   与 occt-wasm 插值出口构造曲线比对 poles 或等参点最大偏差，确认参数化口径一致后再进入齿廓拼接。
3. **BRep 量测**：对 10 件语料中每个齿轮对象（含非恒等 Placement 与旧 schema 参数投影），库生成的**局部 solid**
   经转换器 `cad.place` 后，与源 `.brp` 在 occt-wasm 同核比对：通过标准即转换器正式等价门（§4.3），
   库单测中的冒烟量测可同时记录 volume/area/bbox/COM 实测 delta（验收目标 ≤1e-8，失败原因可追溯）。
4. **负向测试**：非法参数（如 `undercut`/`dg` 相关开方定义域外、`num_profiles < 2`、`LanternGear` 的 `r_max < r_0`、
   圆角导致 `ChFi2d` 返回 ≤0 且触发 head_fillet 非捕获分支）返回 `err`；静态扫描确认 `src/freecad/` 不 import
   现有 cq 齿轮构建模块（`spur_gear.ts`/`bevel_gear.ts` 等）且不直接 import `occt-wasm`。
5. **API 稳定与覆盖**：现有 `spurGear`/`bevelGear`/`rackGear`/`ringGear` 等测试原样通过；根入口导出集合不变；
   新导出 6 个函数纳入测试并通过 `@faicad/faijs-gears` 的 `check:api-coverage` 脚本；
   若公开类型测试需要覆盖新子路径，同步补齐相应 type-test 与生成清单检查。

## 4. 转换器侧设计（`faijs-freecad`）

### 4.1 静态参数提取（`src/gear-spec.ts`）

输入直接复用已解析的 `FcstdDocument`（`src/document.ts`：`FcstdObject.type`、`FcstdObject.properties` Map、
`FcstdObject.state`），在 `feature-translate.ts` 内 `isPythonOpaque(obj)`（第 3555 行）之前接入（见 §4.2），
**不另写一套 `Document.xml` 解析器**。

1. **对象识别**：
   - `obj.type === 'Part::FeaturePython'`；
   - `Proxy` 属性直接从 XML 节点属性读取（不调用现有 `readProxyState`）：`prop.children[0]?.attributes`
     上的 `module`、`class`。`readProxyState`（`src/proxy-replay/index.ts:40-63`）要求 base64 `value`
     解码为非数组 JSON 对象，而本语料多数齿轮 `Proxy` 的 `value` 解码后是 JSON `null`（`bnVsbA==`）
     或空字符串，会被 `readProxyState` 误判 `proxy-state-not-object`。
     本方案只取 `<Python ... module="..." class="...">` 的 `module` 与 `class` 属性，
     `value` 允许为空/`null`/`{}`，不参与齿轮几何参数判定。
   - `module` 判据：`module === 'freecad.gears' || module.startsWith('freecad.gears.')`（覆盖
     `freecad.gears.features`、`freecad.gears.involutegear` 等模块路径）。
   - `class` 到规范 `GearSpec.kind` 映射（`kind` 全集仅此 6 个字符串）：

     | `Proxy` `class` | `GearSpec.kind` | 库函数 op |
     |---|---|---|
     | `InvoluteGear` | `'InvoluteGear'` | `gearsFreecad.involuteGear` |
     | `InternalInvoluteGear` | `'InternalInvoluteGear'` | `gearsFreecad.internalInvoluteGear` |
     | `InvoluteGearRack` | `'InvoluteGearRack'` | `gearsFreecad.involuteRack` |
     | `BevelGear` | `'BevelGear'` | `gearsFreecad.bevelGear` |
     | `LanternGear` 或 `LaternGear`（旧拼写） | `'LanternGear'` | `gearsFreecad.lanternGear` |
     | `TimingGear`（不含 `TimingGearT`） | `'TimingGear'` | `gearsFreecad.timingGear` |

   - 不命中以上任一条（含其它 `freecad.gears` 类型如 Cycloid/Worm/Crown 等）→ 返回“非本方案候选”，
     继续走既有 `isPythonOpaque` → `python-opaque` → L3′ 路径，不改变其分类。

2. **属性值与表达式绑定读取**：
   - 子元素形态：`PropertyLength`/`PropertyAngle`/`PropertyFloat`/`PropertyFloatConstraint` 均为
     `<Float value="..."/>`（XML 里**没有单位文本**；`PropertyAngle` 的 `<Float>` 数值单位是**度**，
     转库参数 rad 时乘 `Math.PI / 180`；`PropertyLength` 数值已是 mm；`clearance` 等 `PropertyFloat`
     是无量纲因子）；`PropertyInteger`/`PropertyIntegerConstraint` 为 `<Integer value="..."/>`；
     `PropertyBool` 为 `<Bool value="true|false"/>`；`PropertyString` 为 `<String value="..."/>`；
     `Placement` 的 `PropertyPlacement A="..."` 是**弧度**轴角（交给现有 `placementOf` 处理，不自写四元数换算）。
   - **表达式绑定优先**：若属性出现在 `ExpressionEngine` 中（如 `bevel_gear_animation` 的
     `pitch_angle = atan(0.5)`、`90° - atan(0.5)`，以及 `angular_backlash`/`dw` 派生表达式），复用现有
     静态表达式求值口径（`expressionBindingOf` / `propNum` 的 M11.1 规则，`feature-translate.ts:896-907`）
     取绑定求值结果；非静态可求值/无法映射的表达式 → 拒绝参数化，reason 记 `gear-expression-unresolved`，
     不盲读 XML `<Float>`。
   - `PropertyEnumeration`（如 `TimingGear.type`）：实测 XML 为
     `<Integer value="0" CustomEnum="true"/> <CustomEnumList count="3"><Enum value="gt2"/>...</CustomEnumList>`。
     提取规则：取 `<EnumList>`（若有）否则 `<CustomEnumList>` 下按顺序排列的 `<Enum value="...">` 列表，
     用 `<Integer value="N">` 作索引取第 N 项；N 非整数或越界 → 拒绝候选（`gear-enum-out-of-range`），
     不按 `CustomEnumList` 越界猜上游全集顺序。
   - 原始属性文本记入 `provenance.rawProperties` 供审计。

3. **schema 迁移投影（模拟 FreeCAD 打开文件后的字段映射，按顺序执行）**：
   `generate_gear_shape` 读的是 FreeCAD **内存对象属性名**，而旧档 XML 里是保存时旧名；提取器在构造
   传给库的 `params` 前依次做静态投影（记录到 `provenance.migrations`）：
   1) `onDocumentRestored` 重命名（仅当源属性存在且目标属性尚不存在时重命名；目标已存在时不做破坏性覆盖）：
      - `InvoluteGear` / `InternalInvoluteGear`：`dw`→`pitch_diameter`、`da`→`addendum_diameter`、
        `df`→`root_diameter`、`beta`→`helix_angle`（这里的 `beta` 是旧螺旋角名，勿与 BevelGear 螺旋角混用）；
      - `InvoluteGearRack`：`beta`→`helix_angle`；
      - `BevelGear` / `LanternGear` / `TimingGear`：无上述 `beta`→`helix_angle` 重命名。
   2) `BaseGear.execute` 的 `teeth`→`num_teeth`（`basegear.py:127-140`）：`num_teeth` 缺失且 `teeth` 存在时
      `num_teeth = teeth`（语料中 7 个齿轮对象只有 `teeth`；不同步做这一步会全部因缺 `num_teeth` 被拒）。
      同理由旧 BevelGear XML 只有 `m` 无 `module`：`module` 缺失且 `m`（`PropertyLength`）存在时
      `module = m`（映射来源记入 `migrations`）。
   3) 缺失属性的默认填充：只对**上游 `__init__` 中确定且不会因为旧档漏存而改语义**的属性应用上游默认值
      （如 `numpoints=20`、`pressure_angle=20°`、`head=0` 或内齿 `-0.4`、`clearance` 按类默认、
      `head_fillet=root_fillet=0`、`simple=false`、`undercut=false`、孔开关默认 false 及尺寸默认 10mm、
      `double_helix=false`、`reversed_backlash=false`、`properties_from_tool=false`、`backlash=0`、
      BevelGear `reset_origin=true` / `beta=0`、`TimingGear` `height=5`/`num_teeth` 由 `teeth` 投影等）；
      核心几何标识参数（`num_teeth`/`teeth`、`module`/`m`）投影后仍缺失 → 拒绝候选。
   4) `BevelGear` 的 `has_version`：按**原始 XML `properties.has('version')`** 取值（上游 `__init__` 加的
      `version` 是 `App::PropertyString` 字符串如 `"1.3.0"`，但 `bevelgear.py:186` 只判 `'version' in PropertiesList`，
      `onDocumentRestored` 与 `execute` 均不补建 `version`，故 `properties.has('version')` 精确等于
      FreeCAD 恢复后 `PropertiesList` 是否含 `version`）。原始 `version` 字符串只进 provenance。
   5) `properties_from_tool` 若经旧档投影与显式属性合并后仍缺失（且非显式默认关闭语义场景），结合
      `gear` JSON 中同名键确认；任何无法唯一确定的参数来源一律拒绝参数化。

4. **内嵌 `gear` / `rack` 对象（`App::PropertyPythonObject`）解码与交叉校验**：
   - 实测存储格式为 `<Python value="<base64>" encoded="yes" module="pygears.involute_tooth" class="InvoluteTooth|InvoluteRack"/>`
     或 `module="pygears.bevel_tooth" class="BevelTooth"`，base64 解码后是 **UTF-8 JSON 文本**。
     纯 TS 做 `Buffer.from(value, 'base64').toString('utf8')` + `JSON.parse` + 字段白名单校验即可解析，
     整条解码链路为纯 JSON 解析，不依赖 Python 对象反序列化机制。
   - `<Python>` 标签上 `class` 白名单须与 `kind` 对应：`BevelGear` → `BevelTooth`；`InvoluteGear` /
     `InternalInvoluteGear` → `InvoluteTooth`；`InvoluteGearRack` → `InvoluteRack`；`LanternGear` / `TimingGear`
     无此 `gear`/`rack` Python 序列化属性，不做该项解码。
   - JSON key 白名单按上游三类对象实测字段全集登记（含派生缓存字段：`d/dw/da/df/dg/midpoint/phipart/...`
     以及 `BevelTooth` 的 `r_f/z_f/add_foot/involute_start_radius` 等；对旧版本少数字段缺失按可选处理，
     不因白名单外的类型错误值放行——非预期类型值拒绝）。JSON key 集合按类列出在 `src/gear-spec.ts`
     常量表中并由测试钉住。
   - **交叉校验必须按类做语义映射后比对（同名字段裸相等会误杀）**，对双方均存在的重叠量做容差
     `1e-12`（相对）一致性核对：
     - `BevelGear`：齿数对应键是 **`gear.z`**（`BevelTooth` JSON 无 `num_teeth`）↔ 投影后 `num_teeth`；
       `gear.module` ↔ `module`；`gear.pitch_angle` ↔ `pitch_angle`（rad）；`gear.pressure_angle` 对应
       `(90 - deg(pressure_angle)) * pi/180`（如 XML 20° 对应 JSON 1.22173 rad，不是 0.349 rad）；
       `gear.clearance` 对应 **`params.clearance / scale`**（实测 `0.1` 对应 JSON `0.006667`）；
       `gear.backlash` ↔ `backlash`（mm）。`gear` JSON 不含 `beta`（螺旋角在 loft 阶段才用），不校验 `beta`。
     - `InvoluteGear` / `InternalInvoluteGear`：齿数用 `gear.z` 核对 `num_teeth`（旧版 JSON 只有 `z` 无
       `num_teeth`，新版可有 `num_teeth`，若两者都在则都应等于 `num_teeth`）；`gear.m_n` ↔ `module`；
       `gear.beta` ↔ `helix_angle`（rad）；`gear.shift` ↔ `shift`；`gear.undercut`：外齿 ↔ `undercut`，
       内齿恒应为 `false`。
       - `InternalInvoluteGear` 的特殊映射：`gear.clearance` 对应 **`obj.head`**、`gear.head` 对应 **`obj.clearance`**；
         `gear.backlash` 对应 `backlash * (reversed_backlash ? 0.5 : -0.5)`（按上游 `(reversed_backlash - 0.5)*2` 计算）。
       - `InvoluteGear` 的 `gear.backlash` 对应 `backlash * (reversed_backlash ? -0.5 : 0.5)`。
     - `InvoluteGearRack`：齿数核对 **`rack.z`** ↔ `num_teeth`（实测 `gear_rack.FCStd` XML `num_teeth=3` 而
       `rack.num_teeth=15` 是 Python 对象未同步的默认值——**不得校验 `rack.num_teeth`**）；
       `rack.m` ↔ `module`；`rack.thickness` ↔ `thickness`；`rack.beta` ↔ `helix_angle`；
       `rack.clearance`/`rack.head`/`rack.add_endings`/`rack.simplified`/`rack.properties_from_tool`
       仅在与 XML 显式属性一致时核对通过。
   - 裁决：JSON 解析失败、字段类型/类名不符、或上述映射校验冲突 → 不进入参数化候选，reason 分别记
     `gear-python-state-unreadable` 或 `gear-state-mismatch`，对象保持原 L3′ 路径。

5. **派生只读属性与 `GearSpec` 输出**：
   - `pitch_diameter`/`dw`、`addendum_diameter`/`da`、`root_diameter`/`df`、`traverse_module`、
     `angular_backlash`、`transverse_pitch`、`outside_diameter`（内齿）以及 `TimingGear` 的
     `pitch/h/u/r0/r1/rs/offset` 均由库按公式重算，不作为独立输入参数传给库函数；若这些属性带非派生类
     自定义表达式绑定（非上游默认 `angular_backlash`/`dw` 公式），按输入语义不明拒绝参数化。
   - 输出接口（`params` 只放纯 JSON 标量，供 `CadCall.params` 渲染）：

     ```ts
     interface GearSpec {
       kind: 'InvoluteGear' | 'InternalInvoluteGear' | 'InvoluteGearRack'
            | 'BevelGear' | 'LanternGear' | 'TimingGear'
       params: Record<string, number | boolean | string>
       placement: { p: [number, number, number]; q: [number, number, number, number] } // 仅记录，几何放置走 placementOf
       source: { objectName: string; proxyClass: string; proxyModule: string;
                 rawPropsSha256: string; freecadGearsCommit: string }
       migrations: string[]
       warnings: string[]
     }
     ```

     `rawPropsSha256` 定义为该对象参与参数提取的属性规范化键值序列的 sha256（含 `migrations` 前后来源记录）；
     `GearSpec` 摘要写入 `mapping.objects[].gearSpec`（对象条目类型相应增加可选字段），用于审计与回归比对。

### 4.2 发射、Placement、等级口径与接入点

- **接入点在 `feature-translate.ts`，不是 `codegen.ts` 的 `Part::FeaturePython` 分支**（后者不存在该分类分支）：
  在 `feature-translate.ts` 落到 `if (isPythonOpaque(obj)) return { kind: 'baked', reason: 'python-opaque' }`
  （约 3555 行）之前调用 `extractGearSpec(obj)` 与发射适配（新增 `src/freecad-gears.ts`）：
  - 提取失败 / 不适用：返回 `undefined` 继续走原有路径（保持 `python-opaque` 与 L3′ 认证逻辑不变）。
  - 提取成功：返回 `TranslateVerdict = { kind: 'translated', reason: 'freecad-gears-lib:<Kind>', calls: [...] }`，
    其中本体调用为一条 `CadCall`：
    `op` 为上表 `gearsFreecad.<fn>`、`inputs: []`、`noPositionalArgs: true`、`params: spec.params`、`out`
    使用调用方分配的局部变量名。`codegen.ts` 的 `renderCadCall`（`codegen.ts:3992`）按 `${c.op}(${renderArgs(c)})`
    通用渲染，无需为库函数在 `renderCadCall` 写特判。
- **脚本语句形态**：由 codegen 统一输出 `let <var> = gearsFreecad.involuteGear({ ... });`——
  faijs 脚本内**不写 `await`、不用 `const` 声明库零件**；库返回的 `Promise<Result<BrepHandle, string>>`
  由 `registerLib` / `admitCompatLib` 的提升门面在语句边界自动解包成 BREP Shape
  （参考 `faijs-gears-flow.test.ts:32` 与 `create-runtime-host-lib-lift.test.ts`）。
- **import 注入**：凡发射了 `gearsFreecad.` op 的 `.faijs` 文件（包括 `model/main.faijs` 以及 `gen.files`
  中重发/归属到各 Body 子模块的文件），都在文件头部注入
  `import * as gearsFreecad from '@faicad/faijs-all/gears-freecad'`（无 freecad gears 调用的文件不加）。
  在 `codegen.ts` 生成各模块头部 `crossImports` 的位置按该文件 `calls` 是否含对应 `c.op` 前缀统一插入。
- **Placement 与 `.brp` 内嵌帧（防双施放 / 防漏施放）**：
  - 源 `.brp`（`obj.Shape`）头部 `Locations` 已含 `obj.Placement`；库输出是**未放置的局部 solid**。
  - 齿轮库调用走与草图重建特征相同的非 `import_brep` M8.3 放置路径：当 `!isIdentityPlacement(placementOf(o))`
    时生成一次放置调用并把下游变量引用 remap 到已放置变量（`variables` Map）。
  - 因 `codegen.ts:2083` 根 revival 的 `place` 判断里存在独立的 `!prePlacedAssets.has(o.name)` 短路，而
    `prePlacedAssets` 是按 `.brp` 头部非恒等内嵌 Location 计算的：**`convert.ts` 计算/传入
    `prePlacedAssets` 时必须把发射 freecad gears 库调用的对象排除**（或在库调用路径标记局部帧变量，
    不被 `prePlacedAssets` 视为“发射几何即 `.brp`”）。实现后用 `bevel_gear_animation`（两个非恒等旋转
    Placement 的 `BevelGear`）写防双施放/防漏施放回归测试。
- **`BaseFeature` 处理**：若齿轮对象 `obj.properties.get('BaseFeature')` 存在非空 Link（`basegear.py:143-152`
  的 `hasattr(obj, 'BaseFeature') and obj.BaseFeature != None` 分支），则源 `obj.Shape` 是
  `BaseFeature.Shape` 与齿轮体融合的结果，不是纯齿轮体。通用处理：在 `params` 提取阶段若检测到非空
  `BaseFeature` 链接，**本期静态拒绝独立本体库调用**（reason `gear-base-feature-link`，保持 L3′），
  或后续扩展在 `__place` 前按上游 `basegear.py:145-151` 补 `fuse` 与逆 `Placement` 变换后再入门；
  10 件语料中候选齿轮本体的 `BaseFeature` 非空情况若有命中，在 S1 前实测登记并走该保守分支。
  `TimingGear` 自身 XML 无 `BaseFeature` 属性（它是 Body 链上游），按普通局部本体提取。

- **等级口径（`parametricLevel: 'L1-lib'`）**：
  - `src/container.ts:41` `ParametricLevel` 联合类型增加 `'L1-lib'`。
  - `src/parametric-purity.ts` `parametricLevelOf` 在 L3′/gap 判定之后、`REBUILT_OPS` 与 `'native'` 判定之前插入：
    当 `gen.disposition === 'translated'` 且 `gen.reason` 以 `'freecad-gears-lib:'` 开头（或 `gen.calls` 含
    freecad gears 库 op）且无 `cad.import_brep` 时，返回 `'L1-lib'`。**必须显式加这条规则**——否则按现有
    `parametricLevelOf` 末尾 `gen.disposition === 'translated'` 规则会被自动标成 `'native'`，错误计入
    AGENTS.md 定义的 L1 结构参数化覆盖率。L1 覆盖率报表继续只统计 `'native'`；另列 `L1-lib` 计数与占比。
  - `src/gate-coverage.ts:39` `isParametric` 增加 `entry.parametricLevel === 'L1-lib'`——否则 L1-lib 对象会
    逃逸 `collectUnprovenParamEmissions`（未认证参数化发射检查）。
  - 同步核对所有按 `parametricLevel` 分支/穷举的脚本与校验：`scripts/faijs-script-census.mjs`、
    `scripts/purity-census.mjs`、`src/l3-prime.ts`、`src/archive-contract.ts`（若有枚举校验）、`convert.ts` 的
    `gateSummary` 桶汇总（`convert.ts` 现有循环已按 `gateAttempted`/`rootGateCerts`/`gateFrozenNames`/
    `gateInternalNames` 统计四桶，与 `parametricLevel` 标签解耦，保持其单一事实源即可）。
  - L3′ 对象清理由 `isL3PrimeCertified(entry)` 与 `freezeRoot` 保证：凡被门冻结为 L3′ 的对象最终
    `gen.objects` 的 `disposition` 为 `'baked'` 且 calls 含 `cad.import_brep`，`parametricLevelOf` 优先判 L3′，不会残留 `L1-lib`。

### 4.3 转换期等价门：复用现有门循环 + `structural-witness`

本方案直接复用 `convert.ts` 现有等价门循环与 `evaluateHandlePair` 基础设施，不新增独立门函数、
不放宽转换门容差、不新增证书自定义字段：

1. **不新增独立并行门循环**：`convert.ts` 已有对象级多 pass 门（`convert.ts:1150-1362`）：对每个有保存态
   `.brp` 的候选对象执行 `certifyGeneratedProduct` → `evaluateHandlePair`，FAIL 时 `freezeRoot`
   写 `rootOverrides` 静态改 L3′、重跑 codegen（`runGenerate()`）并清空旧证书重新认证最终产品，直至收敛
   或 `GATE_MAX_PASSES`。freecad gears 候选直接进入该循环，继承 `freezeRoot`、四桶不变量、
   `attachGateCertificate`（`convert.ts:1523-1534`）与 `gateCoverage` 标注，保证最终发布脚本和账本严格一致。
2. **跨内核敏感策略走 `crossKernelPolicyForReason` 白名单**：
   - `src/equivalence-gate.ts` 已有 `CrossKernelPolicy = 'reject' | 'structural-witness'`（`:51`）和
     `crossKernelPolicyForReason(reason)`（`:58`），且 `convert.ts:1250` 已经调用
     `crossKernelPolicy: crossKernelPolicyForReason(genObj.reason)` 逐目标传入。
   - 只需扩展 `crossKernelPolicyForReason`：当 `reason` 以 `'freecad-gears-lib'` 开头时返回 `'structural-witness'`
     （与现有 `filling-fillSurface` 同一注册机制；若后续个别 reason 需关闭可在此收窄，不按样本文件名特判）。
   - `evaluateHandlePair`（`equivalence-gate.ts:1084`）在 `policy === 'structural-witness'` 且检测到
     B-spline/NURBS 等敏感面时自动走 `evaluateStructuralWitnessOf`（面一对一配对、顶点贴面、双向 UV 表面采样
     `GATE_WITNESS_SAMPLE_REL_TOL = 1e-6`、BREP 写出可逆性、bbox 门），且不允许 `exactFastPath` 绕过见证；
     非敏感面时走标准判据。这样既放开了齿廓天然含 B-spline 导致的 `cross-kernel-sensitive` 一刀切拒绝，
     又保留了严格的结构几何证据链，比“只比体积/面积/bbox”更可靠。
3. **容差与判据口径**：
   - 不放宽转换门容差：`convert.ts:1278` 保持传 `tolerance: undefined`，使用默认 `GATE_TOLERANCE = 1e-8`。
     判据完全复用 `evaluateHandlePair` 既有公式：
     - 非见证 solid 分支：solids 数相等 + `volume`/`area` 相对差、`size`/`center`/`com`（均除以 `scale = max(tsize)`）
       ≤ `1e-8` + `faceSignature.kindSetsEqual === true`（未截断时）；拓扑计数（faces/edges/vertices）只记入证书
       `topologyEqual` 诊断不作硬门；
     - 见证分支：`crossKernelWitness.ok`。
   - 指标公式与证书 schema 严格沿用 `evaluateHandlePair` 与现有门契约（size/center/com 以 `max(tsize)` 归一化；
     证书保持 `GATE_VERSION = 'equivalence-gate/2'`、`GATE_SCHEMA_VERSION = 1`，不新增自定义字段；
     齿轮库 provenance 放 `GearSpec.source` 与
     `entry.reason`）。若实测证明个别纯同核库调用在 `1e-8` 下因浮点噪声无法 PASS，必须凭实测 delta 分布
     提出显式容差申请，不在本方案预置放宽值。
4. **内部对象与 `no-output` 记账语义**：
   - `certifyGeneratedProduct` 对未出现在 `exec.outputs` 的目标返回 `no-output:<var>`，`convert.ts:1293-1302`
     将其归入 `gateInternalNames`（注释视为内部被消费对象，由消费根证书覆盖），在最终账本（`convert.ts:1532-1534`）
     写 `gateCoverage = 'consumer-root'` 而不写 `entry.equivalence`。
   - 同时 `pruneSourceToVars`（`equivalence-gate.ts:580`）会按目标变量裁剪依赖闭包；如果齿轮库变量是纯函数式
     顶层声明，裁剪后若仍不被门目标下游引用，其句柄不会进入 `exec.outputs`。因此：
     - 拥有 `entry.equivalence.ok === true` 的对象是 `certified` 子集；
     - `parametricLevel === 'L1-lib'` 的对象集合（由 `annotateParametricLevels` 对最终 `gen.objects` 标注）
       可能大于 `certified` 子集（含 `gateCoverage === 'consumer-root'` 的内部件）；
     - 两者在报表中分别统计，证书覆盖合法性完全由现有 `checkGateLedgerInvariants` 把关。
5. **静态性核对**：最终 `.faijs` 脚本中只有 `import` + 库调用（及普通 `cad.place` / 布尔特征调用），
   没有 try/catch、环境探测或条件导入降级；等价门只在转换期运行 faijs/occt-wasm（不调 FreeCAD），
   通过 `scripts/check-release-boundary.mjs`。

### 4.4 派生特征链、库输出拓扑命名与语料边界

- **裸函数提升后的拓扑命名事实**：`faijs-gears` 函数经 `admitCompatLib` 作为裸函数提升时，产物 provenance
  固定为 `BARE_LIFT_DEFAULT_NAMING`（`unmodeled`，`admit-compat-lib.ts:25,49-52`）——面/边没有稳定的 op 级命名，
  子元素引用退化为几何匹配。因此派生链分两类预期：
  - 整体布尔（`Part::Cut` / `Part::Fusion` / `Part::MultiCommon` 等）：只消费实体 Shape 句柄，不依赖 `EdgeN`
    子元素名。只要下游翻译器能把齿轮变量作为 `inputs` 接入（且未被根级策略整体冻结），就可在 `convert.ts`
    同一门循环中被裁决，PASS 即保留参数化，FAIL 自动 `freezeRoot`。
  - 依赖边名的倒角/圆角（`Part::Chamfer` / `Part::Fillet`）：上游 `Base` `LinkSub` 保存的是 FreeCAD 边序号
    （如 `timing_gear_example` `Chamfer` 的 `Edge126`、`Fillet` 的 `Edge3`）。在 `unmodeled` 命名下能否经现有
    `edge-remap.ts` / `fillet-edges.ts` 几何锚定命中同一条边，须逐例由转换门验证，不预设必过。
- **本体与派生链非独立可加**：`codegen.ts` 对 `frozenCallOverrides` 有 `deadBehindFrozen` 传递清理
  （`codegen.ts:2326-2356`）：当上游调用只被冻结覆盖调用消费时会被裁掉（无人消费的则按 root-like 保留）。
  因此若齿轮本体库调用 PASS 而下游根仍冻结 L3′，齿轮库调用可能不再出现在下游根求值链中或改变输出根集合。
  结论：**本体参数化与派生链参数化在同一转换门循环里整体裁决**，验收时以最终 `model/*.faijs` 中真实存在的
  库调用与最终 `mapping.json` 统计为准，不做“先锁死 13 个 L1-lib 再看派生链”的两段式硬指标。
- **语料特殊样本的精确口径**：
  - `bevel_gear_animation`（两个旧 `BevelGear`）：XML 属性为 `m=1`、`teeth=15/30`、`beta=±20°`、`height=10`、
    `reset_origin=true`、**无 `version` 属性**，`pitch_angle` 分别由表达式 `atan(0.5)`（26.565°）与
    `90° - atan(0.5)`（63.435°）绑定。`max_height` 分别为 `15` 与 `30`，**并非 7.5，`height=10` 未超 `max_height`**；
    与当前默认版行为差异主要来自 `version` 属性缺失（`scale_0/scale_1 = scale ∓ height/2`）及历史保存版本算法、
    非零 `beta` 球面旋转与 `Placement`。按迁移投影 + `has_version=false` 生成并由等价门裁决；FAIL 则保持 L3′。
  - `bevelgear.FCStd`（`beta=0`、`version="1.3.0"` 存在）、`bevel_gear_example`（`m=5`、`teeth=20`、`height=80`、
    `pitch_angle=18.43°`、`beta=0`、无 `version`）：同样按各自 `has_version` 与迁移参数生成、过门裁决。
  - `InternalInvoluteGear`（`gear-shaft`）：`version="0.0.4"`、`teeth=15`、`beta=20°`（经 `onDocumentRestored`
    投影为 `helix_angle=20°`）、`thickness` 等；按内齿 swap 语义生成，`Cut`/`Cut001` 走派生链裁决。
  - `gear_from_picture`（`InvoluteGear001`）：只有 `teeth=56`（无 `num_teeth`）、`beta=0`（投影为 `helix_angle`）、
    无 `version`，含 `properties_from_tool` 等属性——验证旧 XML 属性投影而非 JSON 默认值路径。
  - `TimingGear`（`timing_gear_example`）：真实 Body 依赖链为
    `TimingGear` → `Body.BaseFeature`（PartDesign `BaseFeature`）→ `Pad(Sketch)` → `LinearPattern` →
    `Pad001(Sketch001)` → `Pocket(Sketch002)` → `Chamfer(Edge126)` → `Fillet(Edge3)`。
    `TimingGear` XML 为 `teeth=20`、`type` 枚举索引 0（`CustomEnumList` 首项 `gt2`）、无 `version`。
    由于 `TimingGear` 当前未在最终脚本形成独立齿轮 `import_brep`（冻结的是下游链的 `.brp`），仅参数化
    `TimingGear` 本体本身**不会直接减少 `import_brep` 数**；只有当 `BaseFeature`/`Pad`/… 下游链通过现有
    翻译与等价门时，整条 Body 才能摆脱冻结导入。冻结 L3′ 资产是整 `.brp` 直通，不存在部分替换资产的形态；
    若链条未过门，`TimingGear` 本体参数化
    如实记录为 `internal`/未进入最终产品，不声称消除导入。

## 5. 分阶段实施与验收

| 阶段 | 内容 | 产出 | 验收 |
|---|---|---|---|
| S0-a | 许可证前置决策（§7.1，用户拍板后才动 S1–S3 公式实现）；不搬运上游公式的准备项：`faijs` 侧 `src/freecad/` 空骨架（仅类型与返回 `err('not-implemented')` 占位）或纯目录规划、`faijs-all` `exports` 与 `build.mjs` `bundleEntry`/`gearsFreecad` namespace 接线方案、`scripts/freecad-gears-golden.py` 采集脚本 | 子路径打包接线 + golden 采集脚本 + golden 数值 JSON | `faijs-all` 构建自校（`verifyGeneratedIndex`）通过；`import('@faicad/faijs-all/gears-freecad')` 在构建产物上可解析；golden 脚本在 FreeCAD 1.1.4 Python 下可重现生成 |
| S0-b | 内核能力核查：确认 `ChFi2d`、GTransform、`MakePipeShell` 选项、`interpolatePoints` 参数化、`makeLoft` 参数透传在 `getOcctKernel()`/平台面的可用性 | 内核接口补齐 PR/提交（若缺失则先在 core 平台面补）+ 接口冒烟测试 | 所需内核调用均有编译期类型入口与最小冒烟用例；缺失未补的能力明确列为对应 S 阶段阻塞项（不进入该阶段实现） |
| S1 | `InvoluteTooth` + `InvoluteGear` + `InternalInvoluteGear`（含 `schema` 无关的库内全参数：`shift`/`undercut`/`dg<df`/backlash 方向/`insert_fillet` 含 root fillet 回退分支/`helical`/`double_helix`/`simple`/正负孔位置） | `src/freecad/{math,involute-tooth,basegear,involute-gear,internal-involute-gear}.ts` + 单测 | 纯公式点集 ≤1e-12；线框/圆角中间 golden 比对达标；S1 覆盖语料对象的局部本体+放置 BRep 门量测通过；负向与 `check:api-coverage` 通过 |
| S2 | `InvoluteGearRack`（`pygears.InvoluteRack` + `involutegearrack.py` 轮廓与 2/3 截面 loft）+ `BevelGear`（`BevelTooth`、`has_version` 分支、`beta` 球面旋转、`reset_origin` GTransform） | `involute-rack.ts`、`bevel-gear.ts` + 单测 | `gear_rack`、`bevelgear` 及 `bevel_gear_animation`、`bevel_gear_example` 中门 PASS 的对象 BRep 门判据通过；旧保存态若 FAIL 记录证书 reason 并保持 L3′（不要求伪 PASS） |
| S3 | `LanternGear`（采样点数语义、`phi_min` 求根、累积 `rot` GTransform 与 extrude，无 loft）+ `TimingGear`（`u` 键、4/6 段圆弧、累积 `wire` GTransform、extrude） | `lantern-gear.ts`、`timing-gear.ts` + 单测 | `phi_min` 与点集分容差验收；`bicycle_chainring`、`timing_gear_example` 对应库本体几何量测达标；参数域负向测试通过 |
| S4 | 转换器接入：`src/gear-spec.ts`（Proxy 属性读取、`PropertyEnumeration`/表达式/`onDocumentRestored`/`teeth`/`m` 迁移投影、base64 JSON 白名单解码与按类交叉校验）、`src/freecad-gears.ts` 发射 `CadCall`、`feature-translate.ts` 在 `isPythonOpaque` 前接线、`codegen.ts` 各含库调用模块注入 import、Placement 单次施加（`prePlacedAssets` 排除）、`ParametricLevel` 增 `'L1-lib'` 与 `parametricLevelOf`/`gate-coverage.isParametric`/census/purity 对齐 | 转换器改动 + 单测/Document.xml 夹具 | 10 件静态转换跑通；非候选 `FeaturePython` 分类与结果不变；含非恒等 Placement 的齿轮无双施放/漏施放；`L1-lib` 不被计入 `'native'` L1 覆盖率 |
| S5 | 等价门接入：扩展 `crossKernelPolicyForReason` 对 `'freecad-gears-lib'` 前缀返回 `'structural-witness'`；补齐 `equivalence-gate.ts` 两处与 `scripts/candidate-root-brep.ts` 的 `gearsFreecad` 预注册；验证 `convert.ts` 现有循环的 PASS / FAIL 冻结 / `internal` 桶 / `gateSummary` 不变量 | `equivalence-gate.ts` 与运行环境注册扩展 + 单测 | PASS 写证书、FAIL 经 `freezeRoot` 转 L3′ 并复证、`internal` 写 `gateCoverage`；敏感 B-spline 面走 witness 判据；证书 schema 与 `GATE_VERSION` 不变；发布源码无运行期降级分支且 `check-release-boundary.mjs` 通过 |
| S6 | 语料逐件闭环：对 `fixtures/gears` 10 件**逐件/小批定向**重跑转换与 v2 parity（v2 judge 判据不动）；`roundtrip-pass.txt` / `fcstd-parity-v2-gate.txt` 机制核对；满足 10/10 MATCH、门覆盖与归档契约后更新 `fixtures/gears/MATCH/` 五件套归档；对非 gears 语料按受影响面做定向回归（关联 493 清单里的相关根类/布尔类样本，不批量全量重跑 P0-3 基线） | `out/gears-*` 新账本、`fixtures/gears/MATCH/` 更新（仅限通过件）、实测 census 与分析记录 | **硬验收**：10/10 MATCH；`gateSummary.unproven === 0`；`checkGateLedgerInvariants` 与归档契约 10/10 通过；纯度门禁通过（`import_brep` 全已登记）；既有测试全绿。**实测记录项**（不设自相矛盾硬阈值）：最终脚本 `import_brep` 数（基线 34，冲刺目标 ≤12 且仅在派生链全消除时可达）、`L1-lib` 总数与其中持证/`consumer-root` 分项、9 个派生 `import_brep` 实际消除数。若某件未达 10/10 MATCH 或门覆盖不过，**不覆盖该件既有 `MATCH/` 归档**，保持其现有 L3′ 归档直到原因闭合 |
| S7 | 文档、CI 与双仓提交：同步两仓 `AGENTS.md` 中涉及 `parametricLevel` 口径的说明（批准口径后改）、把 gears 回归样本接入 `scripts/fcstd-parity-v2-gate.txt` 或对应 CI 门禁（遵循 AGENTS 对 MATCH 清单与 CI 门禁的对齐规则）、发布/打包与依赖 lock 收口 | 文档 + CI 清单 + 两仓各自提交 | 本地定向测试与 lint/typecheck 全过后再跑 CI（不在 CI 里找 bug）；`faijs` 仓过 `node scripts/ci.mjs --profile=static`（及改动相关测试）；`faijs-freecad` CI 在干净 `npm ci` 下绿。提交与推送按 §5.1 执行 |

阶段顺序说明：S0-a 的 golden 采集与 S0-b 内核核查可并行；S1–S3 按 §7.1 许可证门槛与 §3.3 内核前置项
解除后推进；S4 的静态提取/迁移/发射单测不依赖 S2–S3 全部完成即可先行，端到端联调按类分批接入
（先 InvoluteGear/Internal/Rack，再 Bevel，再 Lantern/Timing）；S6 只做逐件或小批定向回归与对应 MATCH 归档更新。

### 5.1 双仓版本、发布与提交推送顺序

本方案改动横跨两个独立 git 仓，提交推送分仓进行：

1. **`faijs` 仓**（`packages/faijs-gears`、`packages/faijs-all`、可能的 core 内核接口与版本文件）：
   - 先跑本包测试与受影响包测试、`npm run lint`、`npm run typecheck`，再跑 `node scripts/ci.mjs --profile=static`。
   - 若需要向 npm 发布含 `./gears-freecad` 的版本供 `faijs-freecad` CI 消费：版本号只经
     `npm run set-version -- <ver>` 写入并跑 `node scripts/check-lockstep.mjs`；按 `faijs` 发布流程发布
     `@faicad/faijs` 与 `@faicad/faijs-all`（`@faicad/faijs-gears` 本身不发布）。
   - 按 `faijs` 仓自己的提交与推送规则先 pull（有冲突先解决并复跑相关测试）再 push 到其既定远端。
2. **`faijs-freecad` 仓**：
   - 依赖更新为已发布的 `@faicad/faijs-all` 版本范围（带补丁号下限）并刷新 `package-lock.json`；
     在干净环境 `npm ci` 后验证能解析 `@faicad/faijs-all/gears-freecad`（不依赖本机 `node_modules` 手工链接）。
   - 本地先跑自己新增测试与相关回归（`parametric-purity`、`gate-coverage`、`archive-contract`、`codegen`、
     `equivalence-gate` 等），全部通过后再按 CI 流程验证。
   - 每次提交按本仓 `AGENTS.md`：push 前先 pull、冲突解决后再推，并**同时推送到 `gitcode` 与 `origin` 两个远端**。

## 6. 测试与回归清单

- **库单测**：每类覆盖默认参数、显式非默认 `shift`、`undercut=true`、`dg<df`（如 z=15）与 `dg>=df` 两分支、
  `head_fillet`/`root_fillet` 非零（含 root fillet 触发回退分支的构造用例）、`backlash` 正反向
  （`reversed_backlash` true/false 与内齿符号差异）、`numpoints=6/20`（以及边界说明用例）、`helix_angle` 正负非零、
  `double_helix`、`axle_hole/offset_hole`（验证 `-offset_holeoffset` 负 X 方向与零尺寸不挖孔）、`height=0` 非实体返回类型、
  `simple=true`（内齿验证不螺旋扭转）、BevelGear `has_version=true/false` 两分支与 `beta≠0`、`reset_origin=true/false`、
  Rack `add_endings=false` 与 `beta≠0`（2 截面与 3 截面 loft）、`LanternGear` 不同 `num_profiles`（采样点数语义验证）、
  `TimingGear` 各 `type` 及 `offset=0`/`offset≠0` 两类齿形分支（若表中各 type 的 `offset` 非 0 需选实际覆盖值）。
- **转换器单测**：`FcstdObject` 夹具覆盖 6 类规范 `kind` + `LaternGear` 旧拼写 + `module="freecad.gears.features"` +
  `Proxy` `value` 为 `null`/`""`；旧属性 schema（`teeth`、`m`、旧 `beta`/`dw`/`da`/`df`、无 `version` 属性）迁移投影；
  `PropertyAngle` 度→rad 与 `Placement.A` 弧度的区分；`ExpressionEngine` 绑定的 `pitch_angle` 优先求值；
  `PropertyEnumeration` `<Integer>`+`CustomEnumList` 映射与越界拒绝；`gear`/`rack` JSON 解码：
  `rack.num_teeth=15` 但 `rack.z=3` 不触发误拒（钉住 `gear_rack` 实测值），Bevel `gear.clearance=0.00667`
  与 `pressure_angle=1.2217` 映射核对通过，人为篡改 `rack.z` 或破坏 base64/类型 → 拒绝并保持 L3′；
  损坏或白名单外类型拒绝；非 freecad.gears 的 `Part::FeaturePython` 分类不变。
- **等价门与账本单测**：`crossKernelPolicyForReason('freecad-gears-lib:InvoluteGear') === 'structural-witness'`；
  门 PASS 对象 `parametricLevel === 'L1-lib'` 且不计入 `'native'`；`gate-coverage.ts` 对无证书无 `gateCoverage`
  的 `L1-lib` 对象判 `uncertified-parametric-emission`（防 `L1-lib` 逃逸）；门 FAIL 触发 `freezeRoot` 改写 L3′ 后
  最终 `parametricLevel` 为 `'L3-prime'` 且无残留库调用（或按内部依赖状态符合 `deadBehindFrozen` 规则）；
  非恒等 Placement 且 `.brp` 带内嵌 Location 时库输出只被 place 一次；`gateSummary` 四桶自洽且 `unproven=0`。
- **语料回归与归档**：`fixtures/gears` 10 件逐件/小批跑 v2 parity；只有达到 MATCH 且账本/归档契约通过的件才更新
  `fixtures/gears/MATCH/`；`scripts/fcstd-parity-v2-gate.txt` 或相应 CI 门禁加入代表样本（覆盖直齿、螺旋、内齿、
  伞齿、齿条、链轮各至少 1 件已达标样本），CI 门禁样本清单与 AGENTS 对拍规则一致；非 gears 定向回归覆盖
  受 `parametricLevel` / `crossKernelPolicyForReason` / `build.mjs` 改动影响的通用用例。
- **禁回归**：现有 `faijs-gears` 全部测试原样通过；`faijs-freecad` 既有测试全绿；
  `scripts/check-release-boundary.mjs` 与无 FreeCAD 冒烟通过（发布转换器运行时不调用 FreeCAD）。

## 7. 风险与前置决策

1. **许可证合规（S1 公式实现前的硬前置，需用户拍板）**：`freecad.gears` 源文件头为 GPL-3.0，
   `faijs-gears` 当前为 `LicenseRef-MITNC-1.1`。按源码逐式移植会构成衍生作品，与 `LicenseRef-MITNC-1.1`
   直接冲突；“独立重实现（仅参考数值行为与公式定义域）”与“逐式移植源码”是**互斥的两条路线**，不能混用。
   可选路径（须用户拍板其一）：
   - A. 用户确认接受 GPL-3.0 衍生许可边界（例如独立分包/隔离目录分发并调整对应许可证标识），然后按本方案逐式移植；
   - B. 用户指定其它已获许可的语义来源或自有公式，仅把 `freecad.gears` 输出作为黑盒数值验收 oracle（此时实现为
     独立编写，§3.2 的公式描述仅作为验收对照规范）；
   - C. 放弃库级复刻，终止本方案。
   S0-a 的打包骨架（不含上游公式代码）与 golden 数据采集可先做；S1–S3 的任何公式代码编写必须等该决策落定。
2. **上游 OCCT 行为与平台能力差异**：`ChFi2d` 二维圆角、`MakePipeShell` Frenet 选项、`BSplineCurve.interpolate`
   参数化、GTransform（`transformGeometry`）是否完整暴露于 occt-wasm 是首要不确定性。S0-b 未核实前不承诺
   S1 时间表；缺口补齐后仍须用中间线框 golden 与 `structural-witness` 门验证（尤其 `ChFi2d` 结果影响边数
   索引分支）。
3. **旧保存态与当前 commit 公式不一致**：本语料多件齿轮 `Document.xml` 是旧 schema（`teeth`/`m`/旧 `beta`），
   `.brp` 为历史版本落盘结果而非当前 `16858bea` 代码重算结果。经迁移投影与 `has_version` 分支后仍可能与源
   `.brp` 不同；门判 FAIL 属正常静态裁决（回 L3′），账本如实记录证书 `reason`，不为凑 `import_brep` 数字
   放宽门或修改历史存盘语义。
4. **`PropertyPythonObject` JSON schema 随版本漂移**：实测为 base64 UTF-8 JSON 但 key 集合有版本差异（如
   `InvoluteTooth` 旧档只有 `z` 无 `num_teeth`，`rack.num_teeth` 可能是未同步旧值）。白名单按类收全已知
   字段名、交叉校验只做 §4.1.4 明确列出的同义量映射；遇到未识别字段类型或非有限数值（`NaN`/`Infinity`
   字符串）拒绝参数化。
5. **`scipy.optimize.root` 数值容差差异**：默认 `'hybr'` 容差非机器精度，直接对比求根后的密插值曲线可能
   放大差异；按 §3.4 分离根值容差、曲线公式容差与插值曲线几何偏差三层验证。
6. **等级口径变更影响面**：`L1-lib` 进入 `ParametricLevel`、`parametric-purity`、`gate-coverage`、census 与
   可能的归档校验后，必须保证①不计入 AGENTS 定义的 L1 结构参数化覆盖率（`'native'`）；②不逃逸
   `collectUnprovenParamEmissions`（`isParametric` 必须含 `'L1-lib'`）；③`AGENTS.md` 中的等级说明同步更新。
7. **版本升级与 `faijs-all` 打包波及面**：`faijs-freecad` 从 `@faicad/faijs-all ^0.54.1` 升到含本特性的
   `0.55.x`/`0.56.x` 线会带来核心 `cad` 行为变化；S0 结束后先在当前依赖版本（或最小可解析版本）跑
   `faijs-freecad` 既有单测与 `scripts/fcstd-parity-v2-gate.txt` 快速门禁，把“版本升级本身引起的回归”与
   “齿轮参数化改动引起的回归”分开归因。`faijs-all/build.mjs` 改动须跑完整 `pack-smoke`（验证双发布包
   tgz 结构与隔离安装）以防子路径或 namespace 在打包后断链。
8. **派生链收益与最终脚本 DCE 的不确定性**：9 个派生 `import_brep` 中布尔链与倒角链命运不同；裸库调用
   `unmodeled` 命名使依赖 FreeCAD 边序号的 `Chamfer`/`Fillet` 锚定不保证成功；且 `deadBehindFrozen` 与
   门多 pass 冻结会改变上游库调用是否留在最终脚本。因此不对 `import_brep ≤ 12` 或“最终脚本必有 13 个
   L1-lib 本体”做硬承诺，按 S6 的硬验收（10/10 MATCH、门覆盖、归档契约、纯度、非 gears 定向回归）+
   实测计数报告交付。
