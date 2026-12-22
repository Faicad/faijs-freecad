# 超时案例逐件实测与 Gear Box 空 main 回归修复（2026-12-22）

- 代码基线：修复前 `2ee2bcc`；修复后工作树（`src/codegen.ts`、`src/doc-roots.ts`、`src/codegen.test.ts`）。
- 语料：`fixtures/qq`（161 件 FCStd）。
- 口径：逐件**串行**独立子进程，`convert → 产物落地 → cliCheck → cliRun` 分阶段同步追加日志，外部硬超时 300s SIGKILL（与 S7/S8 全量口径一致）；**不跑并发**，避免机器负载污染计时。
- 环境限制：本机未安装 FreeCAD，故只做「FCStd → faijs 转换 + cliRun 出 STEP」，未做 truth/parity 判定。

## 1. 本机配置（实测采集）

| 项 | 值 |
|---|---|
| 主机名 | `DESKTOP-FD0SL0N` |
| 厂商 / 机型 | Lecoo `MINI ABR`（迷你主机） |
| CPU | AMD Ryzen 5 7430U with Radeon Graphics |
| 核心 / 线程 | 6 核 / 12 线程，最高标称 2301 MHz |
| 内存 | 15.4 GB（Windows 报告可用物理内存） |
| 显卡 | AMD Radeon (TM) Graphics（核显） |
| 系统 | Microsoft Windows 11 家庭中文版 10.0.26200 Build 26200 |
| 系统盘 | C: 475.5 GB 总容量 / 402.7 GB 可用 |
| Node.js | v26.15.1 |
| FreeCAD / `freecadcmd` | 未安装（依赖它的 dev 重算用例无法在本机运行） |

**任务调度建议**：据反馈，历史上产生超时的机器性能明显低于本机。本次在本机单件串行下 5 件全部未触发 300s 硬杀，说明此类任务的耗时对 CPU/内存与并发负载高度敏感（同步 OCCT wasm 阻塞事件循环，无法靠进程内计时器中断）。后续同类大型 FCStd 的转换+运行任务：
- 只在**不低于本机配置**（≥6 核 12 线程 / ≥16 GB 内存 / SSD）的机器上执行，且**不要**在性能更差或高负载的机器上跑；用户明确说明那台差配置机器「本机性能很差，跑不了全量」，故**该差配置机器禁止跑 CI 和全量回归，只跑改动影响到的定向测试**；当前开发机 `DESKTOP-FD0SL0N` 不受此限，可正常跑 CI 与全量回归；
- 保持单件串行或 `jobs ≤ 2`，单件预算 ≥300s；避免 120s/150s 旧阈值与 `jobs ≥ 3` 并发；
- `百花缭乱` 单次运行 235.7s，距 300s 仅余约 37s，是最接近阈值的案例，任何降配或并发都可能复现超时。

## 2. 修复前实测数据（HEAD `2ee2bcc`，300s 预算，0 件超时）

诊断脚本与日志：`out/timeout-probe/`（`probe-one.ts`、`run-all.mjs`、各 `<stem>.log`、`summary.jsonl`）。

| 文件 | 源文件大小 / BREP 规模 | 转换 | cliRun | 总计 | STEP | 结论 |
|---|---|---:|---:|---:|---:|---|
| `3D02-05.FCStd` | 1.2 MB / 55 brp (6.9 MB) | 1.5s | 5.0s | 6.7s | 490 KB | 已修复，`75a7d4e` 后正常 |
| `testaglin.FCStd` | 6.4 MB / 54 brp (16.8 MB) | 6.7s | 41.8s | 49.1s | 7.0 MB | 真慢但非死锁，59 条 main / 41 个 L3′ 冻结资产 |
| `Gear Box.FCStd` | 17.4 MB / 610 brp (151.8 MB) | 11.6s | 0.02s | 13.1s | — | **非超时：空 main，`No statements to export`** |
| `BUICK.FCStd` | 19.7 MB / 201 brp (52.0 MB) | 12.2s | 46.7s | 60.9s | 20 MB | 真慢但非死锁，207 条 main / 183 个 L3′ 资产 |
| `百花缭乱.FCStd` | 30.3 MB / 185 brp (107.8 MB) | 23.9s | 235.7s | 262.6s | 96 MB | 真慢但非死锁，141 条 main / 143 个 L3′ 资产 |

五件 `cliCheck` 均为 0 errors，转换阶段全部在 24s 内完成，耗时几乎全部集中在 `cliRun` 执行 L3′ 冻结 BREP 装配。因此历史文档里的「大模型超时」本质是**真慢 + 较严阈值/并发负载**，而非死锁；`Gear Box` 属于被误归类的产物回归。

## 3. `Gear Box` 空 main 回归：根因与修复

### 3.1 根因
- `Gear Box.FCStd` 有 945 个对象、60 个 `PartDesign::Body` 和 3 个 `App::DocumentObjectGroup`；其中 `Parts` 组 `Visibility=true`，`Group` 恰好引用全部 60 个 Body。
- 最新提交 `2ee2bcc`（`fix(doc-roots): group runtime shape follows visible members`）把组的消费判据从「被 `App::GeometryPython` 引用」改为「存在可见成员」，以对齐 FreeCAD 1.1「组运行时 Shape = 可见成员 compound」的 truth 语义。于是 `Parts` 成为消费体，**60 个 Body 全部进入 `docGraph.consumed`**，不再作为 main root。
- 但 `src/codegen.ts` 中 G-group 的 `cad.compound` 发射只存在于单文件分支（`bodiesWithGeo.size === 0`，约 1469 行）；多 Body 路径没有对应输出。新 roots（60 个 `App::Link` + `Parts` + `Variables`）在 main 阶段没有产出任何语句 ⇒ `main.fai.js` 只剩两行注释 ⇒ 运行期 `No statements to export`。
- 按 `AGENTS.md` 铁律，「发射零语句 main 等运行期报错」属于静态判定不完整，必须在转换期判死或修正。

### 3.2 修复内容
1. `src/codegen.ts` 多 Body 路径：在 `finalMain` 构造后，静态扫描「自身是 root + 有可见成员 + 可见成员可映射到 Body 终端或 main 本地变量」的 `App::DocumentObjectGroup`，为其发射 `cad.compound({ members: [...] })`，并把 `Group` 全部成员写入 `docConsumes`；与单文件 G-group 口径一致。判不了的组不发射。
2. `src/codegen.ts` 增加静态守卫：多 Body 路径若 `productMembers.length === 0 && finalMain.length === 0`，直接抛 `no-product-roots`（由 `convert.ts` 转为显式 gap），禁止静默发射零语句 main。
3. `src/doc-roots.ts` 同步过时的 `NON_CONSUMING_TYPES` 注释（仍描述旧的 `GeometryPython` provider 判据）。
4. `src/codegen.test.ts` 新增用例 `multi-Body main emits a compound for a visible DocumentObjectGroup of Bodies`。

### 3.3 修复后实测
| 文件 | 转换 | cliRun | 总计 | STEP | 产物 |
|---|---:|---:|---:|---:|---|
| `Gear Box.FCStd` | 12.2s | 103.6s | 117.4s | 39 MB | 60 个 Body 模块 import + `let Parts = cad.compound({ members: [Body_out, ...] })` |

`docGraph` 给出的 `Parts` 为 root、60 个 Body 为 consumed，与 truth `pick_roots`（组有 Shape 且 InList 消费成员）一致。

## 4. 回归验证（2ee2bcc 修复的 6 件）

| 文件 | 转换 + 运行 | 与 `fixtures/qq/MATCH/` 归档 `main.fai.js` 对比 |
|---|---:|---|
| `110.FCStd` | 1.0s | 0 行差异 |
| `飞羽2-2.FCStd` | 2.6s | 0 行差异 |
| `NewMI.FCStd` | 22.7s | 0 行差异 |
| `buick022.FCStd` | 17.5s | 0 行差异 |
| `devre.FCStd` | 23.7s | 0 行差异 |
| `keys.FCStd` | 53.0s | 0 行差异 |

静态扫描确认这 6 件均无「多 Body + 可见 Body 成员组」组合，修复不触及既有 MATCH 路径；实测 6/6 converted+ran，产物 main 与 MATCH 归档逐字节一致（忽略行尾 CR），零判定级回退。

## 5. CI 脚本与验证

仓库已有 `scripts/ci.ps1`（与 `.github/workflows/ci.yml` 保持 5 步对齐：`lint → typecheck → build → test(硬看门狗 + stderr 零容忍) → pack`），本次未重复新建，而是修到可用：

- **编码修复**：原脚本含中文字符串且无 UTF-8 BOM，Windows PowerShell 5.1 按 ANSI/GBK 解码后第 159 行报 `字符串缺少终止符`，根本无法启动。现改为纯 ASCII（498 个非 ASCII 字节 → 0），任何系统区域设置均可解析。
- **顺带清除 HEAD 既有 lint 错误**：`src/draft-draw.ts:928` 的 `wireOnly` 冗余初始值改为 `let wireOnly: boolean;`；`src/two-d-contract-e2e.test.ts:12` 删除未使用的 `readFileSync` import。
- **实测结果**（`powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/ci.ps1`）：
  - `1/5 lint`、`2/5 typecheck`、`3/5 build` 全通过（累计 18.5s）；
  - `4/5 test`：48 个测试文件通过、678 passed / 30 skipped；唯一失败文件 `src/to-fcstd/to-fcstd.test.ts`（58 failed），失败断言均为 `expected local freecadcmd (D2)` —— 本机未安装 FreeCAD，属环境缺失而非代码回归（其余 48 个文件含本次新增用例全绿）；
  - 因第 4 步失败，未进入 `5/5 npm pack`。

## 6. 复现命令

```bash
# 依赖：npm ci（本机 Node v26.15.1）
node node_modules/tsx/dist/cli.mjs out/timeout-probe/run-all.mjs 300 \
  3D02-05.FCStd testaglin.FCStd "Gear Box.FCStd" BUICK.FCStd 百花缭乱.FCStd
# 全量 CI（Windows，仓库根目录；可用 FAIJS_TEST_BUDGET_MS 覆盖 5 分钟硬看门狗）：
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/ci.ps1
# 无 FreeCAD 时排除依赖 freecadcmd 的 dev 重算用例：
npx vitest run --exclude src/to-fcstd/to-fcstd.test.ts
```
