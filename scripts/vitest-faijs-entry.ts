/**
 * vitest 全局 setup：先按安全顺序初始化 @faicad/faijs 模块图。
 *
 * 背景（2026-12-20，faijs@0.51.2 发布包）：`api-namespace.js` 静态导入
 * `face-by-selector.js` → `cadquery-selectors/face.js`，而后者在**模块顶层**
 * 调用 `createApiNamespace()`。若测试文件直接从 `@faicad/faijs/sketch` 等子路径
 * 进入（经 `sketch/faces.js` → `api/sketch-on-plane.js` 先到 api-namespace），
 * api-namespace 尚在初始化中，`sketchOnPlane` 处于 TDZ，抛
 * `ReferenceError: Cannot access 'sketchOnPlane' before initialization`，
 * 整个测试文件收集失败（实测 25 个文件）。
 *
 * 先导入根入口：根入口的依赖顺序会让 face 选择器在 api-namespace 完成前不被
 * 触发（Node ESM 下实测根入口可正常加载，随后任意子路径均可用）。
 * 这是上游打包缺陷的工作区侧缓解，修复发布后可直接删除本文件与 vitest 配置。
 */
import '@faicad/faijs';
