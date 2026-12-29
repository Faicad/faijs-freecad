# S2（第一步）：曲线感知 edge identity 与歧义消解（2026-12-30）

## 改动

- `src/edge-remap.ts`：
  - 新增 `curveEdgeIdentity`：从 kernel 提取 `curveType + curveLength + first/mid/last 参数采样点 + 顶点`；
    kernel 不提供曲线方法时返回 `undefined`，不抛异常。
  - 新增 `sameCurveEdgeIdentity`：曲线类型精确相等，弧长与采样点在 `1e-6` 内相等；允许采样序列反向（同一几何边反向参数化）。
  - 新增 `matchCurveEdgeOrdinals`：`only` 指定冻结边必须在重放域唯一命中且映射一对一，否则 fail-closed。
  - `computeEdgeOrdinalRemap`：原有端点指纹匹配（含 N-6 域多重集守卫）保持第一优先，成功即返回；仅在旧匹配失败且被引用边均非退化（顶点数 ≥ 2）时，尝试曲线感知身份作为补充消歧；闭合/退化边仍保持 F-2 严格守卫。
- `src/edge-remap.test.ts`：新增 3 个测试（同端点 line/arc 消歧与反向、闭合圆缝相位与重复命中拒绝、kernel 能力缺失回退）。
- 附带修复：`src/feature-translate.ts` 的 `linkSubEntriesOf` 在 `App::PropertyLink` 单 `<Link value="X">` 或空 `<LinkSub value="X">` 形态下返回空数组，导致 `propLinkSub` 丢失整对象目标（7 个 `feature-translate.test.ts` 用例回归，如 Sweep 缺 Spine）。现在无 `<Sub>` 子项时保留单目标的整对象引用。

## 验证与边界

- `npx vitest run src/edge-remap.test.ts`：30 passed；`typecheck` / `lint` 通过。
- 未改变已有成功路径的映射结果；未放宽 `equivalence-gate` / FreeCAD v2 judge 容差。
- 仍待完成：S2 的 Binder 子元素解析（需与 `StaticSubelementVerdict` 接线），以及 S3 统一 dressup 裁决器与 P2 放行门槛。