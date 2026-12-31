# faijs-native rehearsal 后端（faijs-freecad）

`src/to-fcstd/rehearse.ts` 默认把转换期求值（rehearsal / BREP 导出）委托给 Windows x64 的
faijs-native headless 进程（原生 OCCT + V8），不再在 Node 里运行 occt-wasm 的 eager 三角化。

## 文件

- `rehearse-entry.ts`：native bundle 入口（`globalThis.FaijsFcstdNativeBundle.runWorker()`），
  用 `__headlessIo.readLine/writeLine` 提供常驻单行 JSON RPC。
- `shims/`：esbuild 把 `@faicad/faijs/*`、`node:*` 映射到这些薄封装，统一走 `FaijsHost` 和
  `__headlessGlobals/__headlessFs`。`faijs-runtime.mjs` 强制 `tessellationTiming:'defer'` 并禁用
  deferred 物化（native rehearsal 只要 BREP 句柄，不做三角化）。
- `assets/planegcs.wasm`：草图求解器资产，必须与 `@faicad/faijs` 内嵌的 planegcs glue 版本一致
  （1.2.0；1.3.0 会 LinkError）。来源与校验值见 `assets/README.md`。

## 原生 OCCT 注入堆

headless 宿主启动时默认按 16 MiB 注入堆安装原生 OCCT，大样本的三角化/布尔结果会触发
`injected HEAP exhausted`。`rehearse-entry.ts` 在运行任何 rehearsal 之前调用
`FaicadOcctNative.installFromGlobal(FaijsHost, { heapBytes })` 重新安装内核，默认 512 MiB；
可用环境变量 `FAIJS_NATIVE_OCCT_HEAP_BYTES` 调整（由 `native-executor.ts` 通过请求 globals 传入）。

## 大负载静态回退 Node

ClearScript V8 宿主堆容量小于 Node 进程，而 rehearsal 事实表会同时持有全部输出 BREP 文本
并经 JSON-RPC 回传。执行前按输入静态判定：源码超过 192 KiB、资产字节合计超过 20 MiB，或
生成脚本中 `cad.compound({ members: [cad.clone(...)] })` 的克隆嵌套深度超过 2 时，
`rehearse.ts` 固定走 Node occt-wasm 路径（例如 `library/015.FCStd`：92 KiB 源码 + 25 MiB
资产、125 个输出；`050/051.FCStd` 多层 compound clone 深度 3；`014.FCStd` 120 KiB 源码
+ 9 MiB 资产、clone 深度 2 仍走 native）。这是输入/DAG 判定而非运行期失败重试；命中后
native 路径不再参与。

## 构建

`npm run build` 末尾执行 `scripts/build-native-bundle.mjs`，产出：

- `dist/to-fcstd/native-bundle.js`（IIFE，`globalThis.FaijsFcstdNativeBundle`）
- `dist/to-fcstd/native-assets/planegcs.wasm`（从 `native/assets/` 复制并做 SHA-256 校验）

## Runner 定位（`src/to-fcstd/native-executor.ts`）

按顺序查找 `Faicad.NativeHost.Headless.exe`：

1. 环境变量 `FAIJS_NATIVE_HEADLESS_EXE`
2. 从模块目录 / cwd 向上找 `node_modules/@faicad/faijs-native-headless-win32-x64/bin/...`
3. 兄弟仓库 `../faijs-native/packages/native-runner-win32-x64`（`bin/` 不入库时，按该包
   `dist/dist.lock.json` 调用其 `scripts/pack-dist.mjs unpack --out bin` 校验解包）

## 回退到 Node occt-wasm（确定性判定，不是失败重试）

以下任一条件在发射代码之前成立时走原 Node 路径：

- 非 win32/x64，或找不到可用 runner exe / bundle / planegcs wasm
- 环境变量 `FAIJS_FCSTD_EXECUTOR=node` 或 `FAIJS_FCSTD_LEGACY_NODE=1`
- 调用方传入进程内自定义库 `libs`
- 脚本静态包含 `cad_mesh`（native bundle 未装配网格端口）或面级外观
  `setFaceColor` / `setFaceMaterial`（依赖三角化后才有 `Shape.faceRanges`）

一旦选中 native，执行错误原样抛出，不静默回到 Node。
