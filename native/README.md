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
