/**
 * faijs 0.54.0 planegcs 回归垫片：Distance 约束的「点引用」被误判为边距离。
 *
 * 根因（实测 SAE380_80_2 Sketch003/Sketch003001，2026-12-26）：0.54.0 的
 * `planegcs-backend.ts` 在 `case ConstraintType.Distance` 新增了**按几何种类**
 * 分派的三条分支——circle↔line→`c2ldistance`、circle↔circle→`c2cdistance`、
 * point↔circle→`p2cdistance`。这三条分支只看几何 kind，不看引用的 PointPos：
 *   - `pos === 0`（PointPos.none）才是「边本身」；
 *   - `pos === 1/2`（线端点）、`pos === 3`（圆心）都是**点**引用。
 * 于是「圆心↔线端点」这种普通点间距被错降成 c2l 边到边方程，与草图里其它
 * 约束产生假冲突：SAE380 的两个草图在转换期被判 conflicting → L1 死轮廓 →
 * 转换器只能回退 `cad.profile` + `cad.place`，p0-4 断言（不得出现 place）失败。
 *
 * 0.54.0 之前该 case 只有通用尾部逻辑（p2l_distance / p2p_distance），对上述
 * 点引用是正确的。本垫片把语义还原到旧行为：**只要任一 ref 不是边引用
 * （pos !== PointPos.none），就把传入 lowering 的 geoms 副本里的 circle 掩码成
 * point**，使三条按种类分派的分支都不触发，回落到通用尾部。掩码只影响本次
 * lowering 调用内部的 `initial` 查表（仅 Distance case 使用），不触碰真实 geoms、
 * 也不影响 ctx（ctx 在 solve() 时已用真实几何构建）。
 *
 * 为什么是原型补丁：转换期和运行期都用 `@faicad/faijs/sketch/node` 的
 * `createNodePlanegcsSolver` 造 solver（本仓 30+ 处导入），运行期实例由宿主
 * `setSketchSolverInitFn` 注入。补丁挂在 `PlanegcsSolver.prototype` 上，一次安装
 * 对该进程内所有现存/后续实例生效，无需逐处改导入。convert.ts 在创建转换期
 * solver 前调用 install；凡是先 convert 再 cliRun 的路径（全部 e2e）运行期实例
 * 都已继承补丁。
 *
 * 上游修复方向：给三条分支加 `pos === PointPos.none` 门控（c2l/c2c 要求两个
 * ref 都是边引用，p2c 要求 circle ref 是边引用）。上游合入并发布后删除本文件
 * 与 convert.ts 里的 install 调用即可。
 */
import { createNodePlanegcsSolver } from '@faicad/faijs/sketch/node';

/** ConstraintType.Distance（dist/sketch/fcstd-types.js）。 */
const CONSTRAINT_TYPE_DISTANCE = 6;
/** PointPos.none —— 引用的是边本身，而不是边上的点。 */
const POINT_POS_NONE = 0;

const PATCH_FLAG = '__faijsDistancePointRefCompatV1__';

interface CompatGeoRef {
  geoId: number;
  pos: number;
}

interface CompatConstraint {
  type: number;
  refs?: CompatGeoRef[];
}

type PrimitivesFn = (this: unknown, c: unknown, ctx: unknown, geoms: unknown[]) => unknown[];

let installPromise: Promise<void> | undefined;

/** 幂等安装；并发调用共享同一个 promise。 */
export function installPlanegcsDistanceRefCompat(): Promise<void> {
  if (!installPromise) installPromise = doInstall();
  return installPromise;
}

async function doInstall(): Promise<void> {
  // 需要拿到一个实例才能触达 prototype（node 入口只导出工厂，未导出类）。
  const probe = await createNodePlanegcsSolver();
  const proto = Object.getPrototypeOf(probe) as Record<string, unknown>;
  if (proto[PATCH_FLAG] === true) return;
  const original = proto.constraintToPrimitives;
  if (typeof original !== 'function') {
    throw new Error(
      'planegcs-distance-ref-compat: PlanegcsSolver#constraintToPrimitives not found on prototype; ' +
        'faijs layout changed — review src/planegcs-distance-ref-compat.ts',
    );
  }
  const originalFn = original as PrimitivesFn;
  proto.constraintToPrimitives = function (this: unknown, c: unknown, ctx: unknown, geoms: unknown[]): unknown[] {
    if (!needsCircleMask(c)) return originalFn.call(this, c, ctx, geoms);
    const masked = geoms.map((g) => {
      if (g && typeof g === 'object' && (g as { kind?: unknown }).kind === 'circle') {
        return { ...(g as Record<string, unknown>), kind: 'point' };
      }
      return g;
    });
    return originalFn.call(this, c, ctx, masked);
  };
  proto[PATCH_FLAG] = true;
}

/**
 * 还原旧语义的判据：Distance 约束里只要有一个 ref 不是边引用（pos !== none），
 * 就禁用按几何种类分派的 c2l/c2c/p2c 分支。
 */
function needsCircleMask(c: unknown): boolean {
  const con = c as CompatConstraint | null | undefined;
  if (!con || con.type !== CONSTRAINT_TYPE_DISTANCE) return false;
  const refs = con.refs;
  if (!Array.isArray(refs)) return false;
  return refs.some((r) => r != null && r.pos !== POINT_POS_NONE);
}
