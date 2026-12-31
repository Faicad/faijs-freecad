# native/assets 第三方资产

- `planegcs.wasm`：`@salusoft89/planegcs@1.2.0` 的 `dist/planegcs_dist/planegcs.wasm`（faijs 0.57.1 内嵌 wasm 胶水匹配的求解器版本）。
  - 来源：`C:\my\faijs\node_modules\@salusoft89\planegcs\dist\planegcs_dist\planegcs.wasm`（随 faijs 0.57.1 依赖安装）
  - SHA-256：`039601DF53B11CD06D0F8626CD2E9422B07ACA31B18DB9BA437B7D26CF5594C5`
  - 用途：`npm run build` 拷贝到 `dist/to-fcstd/native-assets/planegcs.wasm`，由 faijs-native headless 进程通过 `setSketchSolverInitFn` 注册草图求解器（native bundle 内无 Node 自动加载）。
  - 注意：必须与 `@faicad/faijs` 内嵌 glue 的 planegcs 版本一致（1.2.0）；1.3.0 的 wasm 导入表不同，会 LinkError。
