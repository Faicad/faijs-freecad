/**
 * G3-2b 留档（2026-10-06，Yellow_gearmotor_L 取点 + 101 产品全族复测）：
 *
 * G3-1 把 edgeRef 基座重定向到链累积体（域对了），但**枚举序号仍漂移**——
 * FCStd 的 EdgeN 锚定在冻结累积 Shape 上，其 TopExp 枚举顺序与 faijs 重放链
 * 不同（取点产品：Edge16 应映射到重放链的 13；G3-1 期 RUN-OK 但 volume 偏
 * 12.7%，圆角落在了错误的边上）。
 *
 * `edge-remap.ts` 在转换期重放链构造（冻结 sketch/资产 .brp 直连 kernel），
 * 按端点指纹（顶点坐标集）把 EdgeN→重放序号一一对应。两个铁律级行为钉在
 * 这里：
 *  1. **only 集合**：只要求**被引用的 EdgeN** 唯一对应（R-C 防过度保守——
 *     对称几何在 fuse 后产生同指纹边，全量唯一判据会把可救的 Edge16 误杀）；
 *  2. **不可解 ⇒ bake**：`ok:false` 的 remap 让 fillet/chamfer 显式 bake
 *     （reason 归因），绝不带猜测的序号发射。
 */
import { describe, it, expect } from 'vitest'
import { matchEdgeOrdinals, computeEdgeOrdinalRemap, unstableReplayChainReason, closedCircleKey, sameClosedCircleKey, closedCurveKey, sameClosedCurveKey, replayChain } from './edge-remap.js'
import { translateObject } from './feature-translate.js'
import { renderTopoRef } from './topology-ref.js'
import type { EdgeRemapKernel, ReplayOp } from './edge-remap.js'
import type { FcstdObject } from './document.js'

/** 两个端点的边指纹 */
const seg = (a: [number, number, number], b: [number, number, number]): [number, number, number][] =>
  [a, b].sort((p, q) => p[0] - q[0] || p[1] - q[1] || p[2] - q[2])

describe('matchEdgeOrdinals（G3-2b）', () => {
  it('唯一指纹一一对应 → map 全覆盖', () => {
    const frozen = [seg([0, 0, 0], [1, 0, 0]), seg([1, 0, 0], [1, 1, 0]), seg([1, 1, 0], [0, 0, 0])]
    const replay = [seg([1, 1, 0], [0, 0, 0]), seg([0, 0, 0], [1, 0, 0]), seg([1, 0, 0], [1, 1, 0])]
    const r = matchEdgeOrdinals(frozen, replay)
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.map.get(1)).toBe(2)
      expect(r.map.get(2)).toBe(3)
      expect(r.map.get(3)).toBe(1)
    }
  })

  it('only 集合：被引用边唯一即过；未引用边重复不阻断（R-C 防过度保守）', () => {
    // frozen #3 有两条同指纹的 replay 边（对称几何 fuse 后的重复边），
    // 但 only=[1] 只要求 Edge1 唯一 → 应通过
    const frozen = [seg([0, 0, 0], [1, 0, 0]), seg([1, 0, 0], [2, 0, 0]), seg([5, 5, 5], [6, 6, 6])]
    const replay = [seg([0, 0, 0], [1, 0, 0]), seg([5, 5, 5], [6, 6, 6]), seg([5, 5, 5], [6, 6, 6])]
    const r = matchEdgeOrdinals(frozen, replay, [1])
    expect(r.ok).toBe(true)
  })

  it('被引用边 0 命中 → 失败（bake）', () => {
    const frozen = [seg([0, 0, 0], [1, 0, 0])]
    const replay = [seg([9, 9, 9], [8, 8, 8])]
    const r = matchEdgeOrdinals(frozen, replay, [1])
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toContain('matched 0')
  })

  it('被引用边 2 命中（一对多）→ 失败（bake，不猜）', () => {
    const frozen = [seg([0, 0, 0], [1, 0, 0])]
    const replay = [seg([0, 0, 0], [1, 0, 0]), seg([1, 0, 0], [0, 0, 0])]
    const r = matchEdgeOrdinals(frozen, replay, [1])
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toContain('matched 2')
  })

  // F-2 负结果（2026-10-07，door-rod-ring 探针 + 退化桶复测）：闭合边只有
  // 1 个缝顶点，转换期指纹确能唯一匹配，但桶复测证伪放宽——16 条中 8 条
  // gap→RUN-FAIL 回归（运行期 edgeRef 拒绝：no-role / 序号漂移，静态不可
  // 见），仅 2 条改善。铁律裁定：严格守卫保留，闭合边引用维持诚实 bake。
  it('闭合边 1 顶点指纹 → 严格守卫判 degenerate（F-2 负结果，诚实 bake）', () => {
    const closed = [[16.85, 0, 5]] as unknown as ReturnType<typeof seg>
    const r = matchEdgeOrdinals([closed], [closed], [1])
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toContain('degenerate')
  })

  it('0 顶点指纹 → 真退化，失败（bake）', () => {
    const empty = [] as unknown as ReturnType<typeof seg>
    const r = matchEdgeOrdinals([empty], [seg([0, 0, 0], [1, 0, 0])], [1])
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toContain('degenerate')
  })

  it('重放边顶点数不同（退化边）→ 该边失败', () => {
    const frozen = [seg([0, 0, 0], [1, 0, 0])]
    const replay = [[0, 0, 0]] as unknown as ReturnType<typeof seg>[]
    const r = matchEdgeOrdinals(frozen, replay, [1])
    expect(r.ok).toBe(false)
    // a 1-vertex replay "edge" can never equal the 2-vertex frozen edge ->
    // 0 hits (the matcher treats it as not-a-match, not as degenerate input)
    if (!r.ok) expect(r.reason).toContain('matched 0')
  })
})

// ---- translateObject 的 remap 消费行为 ----

function simpleObj(type: string, name: string, props: Record<string, Record<string, string>> = {}): FcstdObject {
  const properties = new Map(
    Object.entries(props).map(([k, attrs]) => [
      k,
      {
        name: k, type: '', tagName: 'Property',
        children: [{ name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: attrs }],
        valueXml: '', valueText: '', attributes: {},
      },
    ]),
  )
  return { name, type, properties } as never
}

function withLinkSub(obj: FcstdObject, prop: string, target: string, subs: string[]): FcstdObject {
  obj.properties.set(prop, {
    name: prop, type: '', tagName: 'Property', valueXml: '', valueText: '', attributes: {},
    children: [{
      name: 'LinkSub', type: '', tagName: 'LinkSub', valueXml: '', valueText: '',
      attributes: { value: target, count: String(subs.length) },
      children: subs.map((s) => ({ name: 'Sub', type: '', tagName: 'Sub', children: [], valueXml: '', valueText: '', attributes: { value: s } })),
    }],
  })
  return obj
}

// ---- computeEdgeOrdinalRemap：G3-5 恒等回退的证伪（R-1, 2026-10-08） ----
//
// 旧行为：重放器的**基础设施失败**（重放链构造不出 / 重放执行失败）不算
// 「序号判定」，于是返回 `{ok:true, map:空}` —— 冻结 EdgeN 原样发射，赌运行期
// 与冻结域同序。2026-10-08 全量画像证伪（fcstd-port
// `out/rc1-identity-cost.json`）：433 个含 fillet/chamfer 的产品里恒等回退命
// 中 **114 RUN-FAIL vs 35 RUN-OK**；原因级交叉
// （`scripts/rc1-cross-identity-reason.py`）显示 Revolution / Midplane /
// no-Profile-link / replay-fuse-failed 四类主因**均为混合桶**，没有任何一条可
// 以静态区分 ⇒ 恒等回退是抛硬币，不是安全默认。铁律（AGENTS.md）只允许「证得
// 出来」或「诚实 bake」，赌不允许 ⇒ 基础设施失败一律 ok:false。
//
// 代价如实登记：最多 35 个产品从 RUN-OK 降为显式 gap。

function fakeKernel(over: Partial<EdgeRemapKernel> = {}): EdgeRemapKernel {
  return {
    fromBREP: () => ({ id: 'shape' }),
    getSubShapes: () => [],
    vertexPosition: () => ({ x: 0, y: 0, z: 0 }),
    extrude: () => ({ id: 'extruded' }),
    translate: (s: unknown) => s,
    revolve: () => ({ id: 'revolved' }),
    fuse: () => ({ id: 'fused' }),
    cut: () => ({ id: 'cut' }),
    fillet: () => ({ id: 'filleted' }),
    chamfer: () => ({ id: 'chamfered' }),
    release: () => {},
    makeVertex: () => ({ id: 'v' }),
    makeEdge: () => ({ id: 'e' }),
    makeArcEdge: () => ({ id: 'ae' }),
    makeCircleEdge: () => ({ id: 'ce' }),
    makeWire: () => ({ id: 'w' }),
    makeFace: () => ({ id: 'f' }),
    addHolesInFace: (face: unknown) => face,
    getBoundingBox: () => ({ xmin: -1, ymin: -1, zmin: -1, xmax: 1, ymax: 1, zmax: 1 }),
    halfSpace: () => ({ id: 'half' }),
    common: () => ({ id: 'common' }),
    ...over,
  }
}

describe('computeEdgeOrdinalRemap × G3-5 恒等回退证伪（R-1）', () => {
  const archiveOf = (...files: string[]) => ({
    members: new Map(files.map((f) => [f, new TextEncoder().encode('fake brp')])),
    zipComment: '',
  })

  it('Midplane pad → 单条双向棱柱回放（W3-2 同步运行期 G-BOX，镜像 extrudeRangeKernel）', async () => {
    const doc = {
      objects: [
        simpleObj('Sketcher::SketchObject', 'Sketch001', { Shape: { file: 'Sketch001.Shape.brp' } }),
        simpleObj('PartDesign::Pad', 'Pad001', {
          Profile: { value: 'Sketch001' }, Length: { value: '5' },
          Midplane: { value: 'true' }, Shape: { file: 'Pad001.Shape.brp' },
        }),
      ],
      typeIndex: new Map(), meta: new Map(),
    } as never
    const r = await computeEdgeOrdinalRemap({
      kernel: fakeKernel({
        getSubShapes: (shape: unknown, type: string) =>
          type === 'edge' ? [{ id: 'e' }] : type === 'vertex' ? [{ id: 'v1' }, { id: 'v2' }] : [],
        vertexPosition: (v: unknown) => (v as { id: string }).id === 'v1' ? { x: 0, y: 0, z: 0 } : { x: 1, y: 0, z: 0 },
      }),
      doc: doc as never,
      archive: archiveOf('Sketch001.Shape.brp', 'Pad001.Shape.brp') as never,
      chainFeatureNames: ['Pad001'],
      baseFeatureName: 'Pad001',
      baseBrpFile: 'Pad001.Shape.brp',
      only: [1],
    })
    // 变异守卫：2026-10-15 前这里返回 {ok:false, 'Midplane not replayable'}
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.map.get(1)).toBe(1)
  })

  it('Midplane 回放构造 = translate + 单次 extrude（W3-2 G-BOX 同步，无草图面相触缝）', async () => {
    const calls: string[] = []
    const doc = {
      objects: [
        simpleObj('Sketcher::SketchObject', 'Sketch001', { Shape: { file: 'Sketch001.Shape.brp' } }),
        simpleObj('PartDesign::Pad', 'Pad001', {
          Profile: { value: 'Sketch001' }, Length: { value: '5' },
          Midplane: { value: 'true' }, Shape: { file: 'Pad001.Shape.brp' },
        }),
      ],
      typeIndex: new Map(), meta: new Map(),
    } as never
    await computeEdgeOrdinalRemap({
      kernel: fakeKernel({
        translate: (_s: unknown, dx: number, dy: number, dz: number) => {
          calls.push(`translate:${dx},${dy},${dz}`); return { id: 'moved' }
        },
        extrude: (_s: unknown, dx: number, dy: number, dz: number) => {
          calls.push(`extrude:${dx},${dy},${dz}`)
          return { id: 'prism' }
        },
        fuse: () => { calls.push('fuse'); return { id: 'fused' } },
      }),
      doc: doc as never,
      archive: archiveOf('Sketch001.Shape.brp', 'Pad001.Shape.brp') as never,
      chainFeatureNames: ['Pad001'],
      baseFeatureName: 'Pad001',
      baseBrpFile: 'Pad001.Shape.brp',
      only: [1],
    })
    // extrudeRangeKernel：先沿 -n*backward(=2.5) 平移，再沿 n 拉伸 backward+forward=5。
    expect(calls).toEqual(['translate:0,0,-2.5', 'extrude:0,0,5'])
  })

  it('Symmetric Pad 的 Length 带表达式绑定 → 回放保持双棱柱 extrude+fuse（运行期未走单棱柱）', async () => {
    const calls: string[] = []
    const pad = simpleObj('PartDesign::Pad', 'Pad001', {
      Profile: { value: 'Sketch001' }, SideType: { value: '2' }, Length: { value: '10' },
      Shape: { file: 'Pad001.Shape.brp' },
    })
    pad.properties.set('ExpressionEngine', {
      name: 'ExpressionEngine', type: 'App::PropertyExpressionEngine', tagName: 'Property',
      children: [{
        name: 'ExpressionEngine', type: '', tagName: 'ExpressionEngine',
        children: [{
          name: 'Expression', type: '', tagName: 'Expression', children: [],
          valueXml: '', valueText: '', attributes: { path: 'Length', expression: '<<Spreadsheet>>.L_dim' },
        }],
        valueXml: '', valueText: '', attributes: { count: '1' },
      }],
      valueXml: '', valueText: '', attributes: {},
    } as never)
    const doc = {
      objects: [simpleObj('Sketcher::SketchObject', 'Sketch001', { Shape: { file: 'Sketch001.Shape.brp' } }), pad],
      typeIndex: new Map(), meta: new Map(),
    } as never
    await computeEdgeOrdinalRemap({
      kernel: fakeKernel({
        extrude: (_s: unknown, dx: number, dy: number, dz: number) => {
          calls.push(`extrude:${dx},${dy},${dz}`); return { id: 'prism' }
        },
        fuse: () => { calls.push('fuse'); return { id: 'fused' } },
      }),
      doc: doc as never,
      archive: archiveOf('Sketch001.Shape.brp', 'Pad001.Shape.brp') as never,
      chainFeatureNames: ['Pad001'],
      baseFeatureName: 'Pad001',
      baseBrpFile: 'Pad001.Shape.brp',
      only: [1],
    })
    expect(calls).toEqual(['extrude:0,0,5', 'extrude:0,0,-5', 'fuse'])
  })

  it('重放执行失败（fuse 抛错）→ ok:false 诚实 bake，Body 链也不再豁免', async () => {
    const pad = (name: string) => simpleObj('PartDesign::Pad', name, {
      Profile: { value: 'Sketch001' }, Length: { value: '5' }, Shape: { file: `${name}.Shape.brp` },
    })
    const doc = {
      objects: [
        simpleObj('Sketcher::SketchObject', 'Sketch001', { Shape: { file: 'Sketch001.Shape.brp' } }),
        pad('Pad001'),
        pad('Pad002'),
      ],
      typeIndex: new Map(), meta: new Map(),
    } as never
    const r = await computeEdgeOrdinalRemap({
      kernel: fakeKernel({ fuse: () => { throw new Error('fuse: boolean operation failed') } }),
      doc: doc as never,
      archive: archiveOf('Sketch001.Shape.brp', 'Pad001.Shape.brp', 'Pad002.Shape.brp') as never,
      chainFeatureNames: ['Pad001', 'Pad002'],
      baseFeatureName: 'Pad002',
      baseBrpFile: 'Pad002.Shape.brp',
      only: [1],
    })
    // 变异守卫：旧代码对 Body 链（looseTreeRoot 未设）返回恒等空表
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toContain('chain replay failed')
  })
})

// ---- §6.2（2026-12-20）：Revolution/Groove 旋转重放 ----
//
// 基线 300 件里 `Revolution/Groove replay not supported in v1` 是边血统桶
// 最大单一缺口（45/88）。重放口径逐项镜像运行期发射
// （feature-translate.ts:2718-2790）：Profile 面 + ReferenceAxis +
// 角度（度 → L1 弧度）；Reversed/Midplane/UpToFace 运行期忽略，重放也忽略。
describe('computeEdgeOrdinalRemap × Revolution/Groove 旋转重放（§6.2）', () => {
  const archiveOf = (...files: string[]) => ({
    members: new Map(files.map((f) => [f, new TextEncoder().encode('fake brp')])),
    zipComment: '',
  })
  const twoVertexKernel = (): EdgeRemapKernel => fakeKernel({
    getSubShapes: (shape: unknown, type: string) =>
      type === 'edge' ? [{ id: 'e' }] : type === 'vertex' ? [{ id: 'v1' }, { id: 'v2' }] : [],
    vertexPosition: (v: unknown) => (v as { id: string }).id === 'v1' ? { x: 0, y: 0, z: 0 } : { x: 1, y: 0, z: 0 },
  })

  it('Revolution：轴/角度镜像运行期（V_Axis、90° → π/2 弧度），map 通过', async () => {
    const rev = simpleObj('PartDesign::Revolution', 'Revolution001', {
      Angle: { value: '90' }, Shape: { file: 'Revolution001.Shape.brp' },
    })
    withLinkSub(rev, 'Profile', 'Sketch001', [])
    withLinkSub(rev, 'ReferenceAxis', 'Sketch001', ['V_Axis'])
    const doc = {
      objects: [
        simpleObj('Sketcher::SketchObject', 'Sketch001', { Shape: { file: 'Sketch001.Shape.brp' } }),
        rev,
      ],
      typeIndex: new Map(), meta: new Map(),
    } as never
    let captured: { point: { x: number; y: number; z: number }; direction: { x: number; y: number; z: number } } | undefined
    let capturedRad: number | undefined
    const r = await computeEdgeOrdinalRemap({
      kernel: fakeKernel({
        ...twoVertexKernel(),
        revolve: (_s: unknown, axis: { point: { x: number; y: number; z: number }; direction: { x: number; y: number; z: number } }, angleRad: number) => {
          captured = axis
          capturedRad = angleRad
          return { id: 'revolved' }
        },
      }),
      doc: doc as never,
      archive: archiveOf('Sketch001.Shape.brp', 'Revolution001.Shape.brp') as never,
      chainFeatureNames: ['Revolution001'],
      baseFeatureName: 'Revolution001',
      baseBrpFile: 'Revolution001.Shape.brp',
      only: [1],
    })
    expect(r.ok).toBe(true)
    // V_Axis = sketch-local +Y；测试无 docContext ⇒ 世界向量即局部向量（与运行期同函数）
    expect(captured).toEqual({ point: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 1, z: 0 } })
    expect(capturedRad).toBeCloseTo(Math.PI / 2, 12)
  })

  it('Groove 作为减法 op 进入链（Pocket/Cut 同分类）', async () => {
    const pad = simpleObj('PartDesign::Pad', 'Pad001', {
      Profile: { value: 'Sketch001' }, Length: { value: '5' }, Shape: { file: 'Pad001.Shape.brp' },
    })
    const groove = simpleObj('PartDesign::Groove', 'Groove001', {
      Angle: { value: '360' }, Shape: { file: 'Groove001.Shape.brp' },
    })
    withLinkSub(groove, 'Profile', 'Sketch001', [])
    withLinkSub(groove, 'ReferenceAxis', 'Sketch001', ['V_Axis'])
    const doc = {
      objects: [
        simpleObj('Sketcher::SketchObject', 'Sketch001', { Shape: { file: 'Sketch001.Shape.brp' } }),
        pad,
        groove,
      ],
      typeIndex: new Map(), meta: new Map(),
    } as never
    const calls: string[] = []
    const r = await computeEdgeOrdinalRemap({
      kernel: fakeKernel({
        ...twoVertexKernel(),
        extrude: () => { calls.push('extrude'); return { id: 'prism' } },
        revolve: () => { calls.push('revolve'); return { id: 'groove-solid' } },
        fuse: () => { calls.push('fuse'); return { id: 'fused' } },
        cut: () => { calls.push('cut'); return { id: 'cut' } },
      }),
      doc: doc as never,
      archive: archiveOf('Sketch001.Shape.brp', 'Pad001.Shape.brp', 'Groove001.Shape.brp') as never,
      chainFeatureNames: ['Pad001', 'Groove001'],
      baseFeatureName: 'Groove001',
      baseBrpFile: 'Groove001.Shape.brp',
      only: [1],
    })
    expect(r.ok).toBe(true)
    expect(calls).toEqual(['extrude', 'revolve', 'cut'])
  })

  it('ReferenceAxis 不可解析 → 运行期 baked 形状资产导入，重放 reset 到同一冻结 Shape（W3-4c）', async () => {
    const rev = simpleObj('PartDesign::Revolution', 'Revolution001', {
      Angle: { value: '90' }, Shape: { file: 'Revolution001.Shape.brp' },
    })
    withLinkSub(rev, 'Profile', 'Sketch001', [])
    withLinkSub(rev, 'ReferenceAxis', 'Sketch001', ['Edge7'])
    const doc = {
      objects: [
        simpleObj('Sketcher::SketchObject', 'Sketch001', { Shape: { file: 'Sketch001.Shape.brp' } }),
        rev,
      ],
      typeIndex: new Map(), meta: new Map(),
    } as never
    const calls: string[] = []
    const r = await computeEdgeOrdinalRemap({
      kernel: fakeKernel({
        getSubShapes: (shape: unknown, type: string) =>
          type === 'edge' ? [{ id: 'e' }] : type === 'vertex' ? [{ id: 'v1' }, { id: 'v2' }] : [],
        vertexPosition: (v: unknown) => (v as { id: string }).id === 'v1' ? { x: 0, y: 0, z: 0 } : { x: 1, y: 0, z: 0 },
        revolve: () => { calls.push('revolve'); return { id: 'revolved' } },
      }),
      doc: doc as never,
      archive: archiveOf('Sketch001.Shape.brp', 'Revolution001.Shape.brp') as never,
      chainFeatureNames: ['Revolution001'],
      baseFeatureName: 'Revolution001',
      baseBrpFile: 'Revolution001.Shape.brp',
      only: [1],
    })
    // 轴不可解析时运行期翻译器同样返回 baked（*-edge-axis-unsupported），
    // codegen 导入该特征的冻结 Shape 资产 ⇒ 链状态被冻结结果整体替换；
    // 重放不得猜轴 revolve，而应 reset 到冻结 Shape 后按同一序号域映射。
    expect(r.ok).toBe(true)
    expect(calls).not.toContain('revolve')
    if (r.ok) expect(r.map.get(1)).toBe(1)
  })
})

// ---- N-4.3 (2026-10-15)：legacy `Sketch` profile property ----
//
// 普查（scripts/n4-convfail-buckets.mjs，r6 全量 + N-3 叠加）：113 个产品因
// `no Profile link`  bake——旧版 FreeCAD 把 Pad/Pocket 的轮廓链接存在
// `Sketch` 属性名下（无 `Profile`）。运行期翻译的 profileLink
// （feature-translate.ts:671-672）一直有该回退，回放引擎没有 ⇒ 同一文件两套
// 口径。修复：singleStepShape 补 `Sketch` 回退（与运行期镜像）。
describe('computeEdgeOrdinalRemap × legacy Sketch profile property (N-4.3)', () => {
  const archiveOf = (...files: string[]) => ({
    members: new Map(files.map((f) => [f, new TextEncoder().encode('fake brp')])),
    zipComment: '',
  })
  // one 2-vertex edge per shape, identical on both sides ⇒ unique fingerprint match
  const twoVertexKernel = (): EdgeRemapKernel => fakeKernel({
    getSubShapes: (shape: unknown, type: string) =>
      type === 'edge' ? [{ id: 'e' }] : type === 'vertex' ? [{ id: 'v1' }, { id: 'v2' }] : [],
    vertexPosition: (v: unknown) => (v as { id: string }).id === 'v1' ? { x: 0, y: 0, z: 0 } : { x: 1, y: 0, z: 0 },
  })

  const legacyDoc = (padProps: Record<string, Record<string, string>>) => ({
    objects: [
      simpleObj('Sketcher::SketchObject', 'Sketch001', { Shape: { file: 'Sketch001.Shape.brp' } }),
      simpleObj('PartDesign::Pad', 'Pad001', {
        Sketch: { value: 'Sketch001' }, Length: { value: '5' }, Shape: { file: 'Pad001.Shape.brp' },
        ...padProps,
      }),
    ],
    typeIndex: new Map(), meta: new Map(),
  } as never)

  it('legacy Sketch 属性（无 Profile）→ 轮廓解析成功，重放与指纹匹配通过', async () => {
    const r = await computeEdgeOrdinalRemap({
      kernel: twoVertexKernel(),
      doc: legacyDoc({}),
      archive: archiveOf('Sketch001.Shape.brp', 'Pad001.Shape.brp') as never,
      chainFeatureNames: ['Pad001'],
      baseFeatureName: 'Pad001',
      baseBrpFile: 'Pad001.Shape.brp',
      only: [1],
    })
    // 变异守卫：修复前这里返回 {ok:false, reason:'Pad001: no Profile link'}
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.map.get(1)).toBe(1)
  })

  it('Profile 与 Sketch 双缺 → 仍诚实 bake（no Profile link）', async () => {
    const doc = {
      objects: [
        simpleObj('Sketcher::SketchObject', 'Sketch001', { Shape: { file: 'Sketch001.Shape.brp' } }),
        simpleObj('PartDesign::Pad', 'Pad001', { Length: { value: '5' }, Shape: { file: 'Pad001.Shape.brp' } }),
      ],
      typeIndex: new Map(), meta: new Map(),
    } as never
    const r = await computeEdgeOrdinalRemap({
      kernel: twoVertexKernel(),
      doc,
      archive: archiveOf('Sketch001.Shape.brp', 'Pad001.Shape.brp') as never,
      chainFeatureNames: ['Pad001'],
      baseFeatureName: 'Pad001',
      baseBrpFile: 'Pad001.Shape.brp',
      only: [1],
    })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toContain('no Profile link')
  })
})

// ---- N-4.3 domain-coverage guard (2026-10-15, Disk-Drive) ----
//
// A Body-less PartDesign base is emitted as a SINGLE-STEP variable (no Body ⇒
// no chain head), but old corpus files accumulate an implicit document-order
// chain into one feature's frozen Shape. The replay can only rebuild the
// feature's own prism, so referenced frozen edges find "unique" twins inside
// that subset by coincidence → the remap looks sound → runtime edgeRef fails
// on adjacent-face role lineage (RUN-FAIL). Guard: the replay must explain
// the whole frozen edge population, else honest bake.
describe('computeEdgeOrdinalRemap × Body-less PartDesign domain-coverage guard (N-4.3)', () => {
  const archiveOf = (...files: string[]) => ({
    members: new Map(files.map((f) => [f, new TextEncoder().encode(`brp:${f}`)])),
    zipComment: '',
  })
  /** frozen base brp carries 3 edges (2 of them absent from the replay side). */
  const subsetKernel = (): EdgeRemapKernel => fakeKernel({
    fromBREP: (s: string) => ({ id: s }),
    getSubShapes: (shape: unknown, type: string) => {
      if (type === 'edge') {
        return (shape as { id: string }).id === 'brp:Pad001.Shape.brp'
          ? [{ id: 'f1' }, { id: 'f2' }, { id: 'f3' }]
          : [{ id: 'r1' }]
      }
      if (type !== 'vertex') return []
      // f2/f3 carry no vertices ⇒ empty fingerprints the replay cannot produce
      return (shape as { id: string }).id === 'f1' || (shape as { id: string }).id === 'r1'
        ? [{ id: 'v1' }, { id: 'v2' }]
        : []
    },
    vertexPosition: (v: unknown) => (v as { id: string }).id === 'v1' ? { x: 0, y: 0, z: 0 } : { x: 1, y: 0, z: 0 },
  })

  const doc = {
    objects: [
      simpleObj('Sketcher::SketchObject', 'Sketch001', { Shape: { file: 'Sketch001.Shape.brp' } }),
      simpleObj('PartDesign::Pad', 'Pad001', {
        Sketch: { value: 'Sketch001' }, Length: { value: '5' }, Shape: { file: 'Pad001.Shape.brp' },
      }),
    ],
    typeIndex: new Map(), meta: new Map(),
  } as never

  it('冻结累积边多于单步回放（无 Body PartDesign 链）→ 诚实 bake，不发巧合映射', async () => {
    const r = await computeEdgeOrdinalRemap({
      kernel: subsetKernel(),
      doc,
      archive: archiveOf('Sketch001.Shape.brp', 'Pad001.Shape.brp') as never,
      chainFeatureNames: ['Pad001'],
      baseFeatureName: 'Pad001',
      baseBrpFile: 'Pad001.Shape.brp',
      looseTreeRoot: 'Pad001',
      only: [1],
    })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toContain('Body-less PartDesign base')
  })

  it('正向对照：单步回放覆盖冻结边 → 守卫放行（继续走指纹匹配）', async () => {
    const coveredKernel = (): EdgeRemapKernel => fakeKernel({
      fromBREP: (s: string) => ({ id: s }),
      getSubShapes: (shape: unknown, type: string) => {
        if (type === 'edge') return [{ id: (shape as { id: string }).id }]
        if (type !== 'vertex') return []
        return [{ id: 'v1' }, { id: 'v2' }]
      },
      vertexPosition: (v: unknown) => (v as { id: string }).id === 'v1' ? { x: 0, y: 0, z: 0 } : { x: 1, y: 0, z: 0 },
    })
    const r = await computeEdgeOrdinalRemap({
      kernel: coveredKernel(),
      doc,
      archive: archiveOf('Sketch001.Shape.brp', 'Pad001.Shape.brp') as never,
      chainFeatureNames: ['Pad001'],
      baseFeatureName: 'Pad001',
      baseBrpFile: 'Pad001.Shape.brp',
      looseTreeRoot: 'Pad001',
      only: [1],
    })
    // guard passes (the single frozen edge is covered by the single replay
    // edge) and the unique fingerprint match completes the remap
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.map.get(1)).toBe(1)
  })
})

// ---- N-4.4 轮廓域保真守卫（2026-10-16, 2mm-pitch headers） ----
//
// The replay extrudes the FROZEN sketch Shape (a wire of ALL geometry edges);
// the runtime emits cad.createSketch (solve -> contour faces) whose prism edge
// population = the CONTOUR edges. A sketch carrying geometry on no contour
// (an interior edge — the header diagonal splitting the pin square) makes the
// frozen wire strictly larger: the two ordinal domains diverge, fingerprints
// still "uniquely" match inside the wrong domain, and the runtime edgeRef
// fails (3/3 observed header products CONV-FAIL→RUN-FAIL). Guard: the caller
// passes each contour-emitted sketch's solved contour edge count; a count
// mismatch against the frozen Shape is a certain domain divergence ⇒ bake.
describe('computeEdgeOrdinalRemap × N-4.4 轮廓域保真守卫（frozen wire vs solved contours）', () => {
  const archiveOf = (...files: string[]) => ({
    members: new Map(files.map((f) => [f, new TextEncoder().encode(`brp:${f}`)])),
    zipComment: '',
  })
  /** frozen sketch Shape carries `sketchEdges` edges; every other shape 1 edge. */
  const kernelWith = (sketchEdges: number): EdgeRemapKernel => fakeKernel({
    fromBREP: (s: string) => ({ id: s }),
    getSubShapes: (shape: unknown, type: string) => {
      if (type === 'edge') {
        return (shape as { id: string }).id === 'brp:Sketch001.Shape.brp'
          ? Array.from({ length: sketchEdges }, (_, i) => ({ id: `se${i}` }))
          : [{ id: 'e' }]
      }
      if (type !== 'vertex') return []
      return [{ id: 'v1' }, { id: 'v2' }]
    },
    vertexPosition: (v: unknown) => (v as { id: string }).id === 'v1' ? { x: 0, y: 0, z: 0 } : { x: 1, y: 0, z: 0 },
  })
  const doc = {
    objects: [
      simpleObj('Sketcher::SketchObject', 'Sketch001', { Shape: { file: 'Sketch001.Shape.brp' } }),
      simpleObj('PartDesign::Pad', 'Pad001', {
        Sketch: { value: 'Sketch001' }, Length: { value: '5' }, Shape: { file: 'Pad001.Shape.brp' },
      }),
    ],
    typeIndex: new Map(), meta: new Map(),
  } as never
  const run = (sketchEdges: number, contourEdges: number | undefined) => computeEdgeOrdinalRemap({
    kernel: kernelWith(sketchEdges),
    doc,
    archive: archiveOf('Sketch001.Shape.brp', 'Pad001.Shape.brp') as never,
    chainFeatureNames: ['Pad001'],
    baseFeatureName: 'Pad001',
    baseBrpFile: 'Pad001.Shape.brp',
    only: [1],
    profileContourEdgeCounts: contourEdges === undefined ? undefined : new Map([['Sketch001', contourEdges]]),
  })

  it('冻结草图边数 ≠ 解算 contour 边数（内环几何）→ 诚实 bake，不进指纹匹配', async () => {
    // 2mm-pitch header实证: frozen wire 9 edges (8 boundary + 1 diagonal) vs
    // solved contours 8 edges
    const r = await run(9, 8)
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.reason).toContain('Sketch001')
      expect(r.reason).toContain('diverges')
    }
  })

  it('计数相符 → 守卫放行，继续走指纹匹配（正向对照）', async () => {
    const r = await run(8, 8)
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.map.get(1)).toBe(1)
  })

  it('草图不在轮廓表内（L1/L2，运行期整体 bake）→ 不触发本核对（维持现状）', async () => {
    const r = await run(9, undefined)
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.map.get(1)).toBe(1)
  })
})

// ---- N-6 重放域一致性守卫（2026-12-22，fixtures/library 094 Fillet001）----
//
// matchEdgeOrdinals 的 R-C 判据只要求**被引用边**在重放域唯一命中。094 实证：
// Body 链上 Fillet001.Base=Pocket，冻结 Pocket 51 边、重放链只有 33 边
// （delta=-18），三个被引用棱在小子集里按指纹唯一命中后被映射成运行期序
// 8/5/2，而 FreeCAD 锚定的 Edge42/40/8 对应 42/40/8——候选 fillet 体积
// 123100.6909 vs 文档真值 123079.2307（差 21.46 mm³）。守卫：重放必须先
// **完美解释整个冻结边域**（条数相等 + 贪心一一对应），否则诚实 bake。
describe('computeEdgeOrdinalRemap × N-6 重放域一致性守卫（094）', () => {
  const archiveOf = (...files: string[]) => ({
    members: new Map(files.map((f) => [f, new TextEncoder().encode(`brp:${f}`)])),
    zipComment: '',
  })
  const VERTS: Record<string, [number, number, number]> = {
    v1: [0, 0, 0], v2: [1, 0, 0], v3: [2, 0, 0], v4: [3, 0, 0], v5: [4, 0, 0], v6: [5, 0, 0],
    w1: [0, 0, 0], w2: [1, 0, 0], w3: [2, 0, 0], w4: [3, 0, 0], w5: [4, 0, 0], w6: [5, 0, 0],
  }
  const EDGE_VERTS: Record<string, string[]> = {
    f1: ['v1', 'v2'], f2: ['v3', 'v4'], f3: ['v5', 'v6'],
    r1: ['w1', 'w2'], r2: ['w3', 'w4'], r3: ['w5', 'w6'],
  }
  /** 冻结 Base 恒为 3 边；重放链边数由 `replayEdges` 控制（1 = 域漂移）。 */
  const kernelWith = (replayEdges: 1 | 3): EdgeRemapKernel => fakeKernel({
    fromBREP: (s: string) => ({ id: s }),
    getSubShapes: (shape: unknown, type: string) => {
      const id = (shape as { id: string }).id
      if (type === 'edge') {
        if (id === 'brp:Pad001.Shape.brp') return [{ id: 'f1' }, { id: 'f2' }, { id: 'f3' }]
        if (id === 'extruded') return replayEdges === 3 ? [{ id: 'r1' }, { id: 'r2' }, { id: 'r3' }] : [{ id: 'r1' }]
        return []
      }
      if (type === 'vertex') return (EDGE_VERTS[id] ?? []).map((v) => ({ id: v }))
      return []
    },
    vertexPosition: (v: unknown) => {
      const p = VERTS[(v as { id: string }).id]!
      return { x: p[0], y: p[1], z: p[2] }
    },
  })
  const doc = {
    objects: [
      simpleObj('Sketcher::SketchObject', 'Sketch001', { Shape: { file: 'Sketch001.Shape.brp' } }),
      simpleObj('PartDesign::Pad', 'Pad001', {
        Sketch: { value: 'Sketch001' }, Length: { value: '5' }, Shape: { file: 'Pad001.Shape.brp' },
      }),
    ],
    typeIndex: new Map(), meta: new Map(),
  } as never
  const run = (replayEdges: 1 | 3) => computeEdgeOrdinalRemap({
    kernel: kernelWith(replayEdges),
    doc,
    archive: archiveOf('Sketch001.Shape.brp', 'Pad001.Shape.brp') as never,
    chainFeatureNames: ['Pad001'],
    baseFeatureName: 'Pad001',
    baseBrpFile: 'Pad001.Shape.brp',
    only: [1],
  })

  it('重放边域是冻结边域的真子集（被引用边仍唯一命中）→ 诚实 bake', async () => {
    // 变异守卫：加守卫前这里返回 {ok:true, map:{1→1}}，运行期落在错边上
    const r = await run(1)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toContain('replay domain drift')
  })

  it('重放边域与冻结边域完美对应 → 守卫放行并完成映射（正向对照）', async () => {
    const r = await run(3)
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.map.get(1)).toBe(1)
  })
})

describe('translateObject × edgeRemaps（G3-2b）', () => {
  const docObjects: FcstdObject[] = [
    simpleObj('Sketcher::SketchObject', 'Sketch001'),
    simpleObj('PartDesign::Pad', 'Pad001', { Profile: { value: 'Sketch001' }, Length: { value: '5' } }),
    withLinkSub(simpleObj('PartDesign::Fillet', 'Fillet', { Radius: { value: '1.5' } }), 'Base', 'Pad001', ['Edge16', 'Edge4']),
  ]
  const fillet = docObjects[2]!
  // 8 positional slots: obj, inputVar, docObjects, shapeCarriers, brokenShapeAssets,
  // filletEdgesData, mirrorPlanes, edgeRemaps
  const translate = (remaps: Map<string, { ok: true; map: Map<number, number> }> | Map<string, { ok: false; reason: string }>) =>
    translateObject(fillet, () => 'sk', docObjects, undefined, undefined, undefined, undefined, remaps as never)

  it('ok:true 的 remap → EntityRef 序号替换（16→13, 4→4）', () => {
    const remaps = new Map([['Fillet', { ok: true as const, map: new Map<number, number>([[16, 13], [4, 4]]) }]])
    const v = translate(remaps)
    expect(v.kind).toBe('translated')
    if (v.kind === 'translated') {
      expect(v.calls[0]?.op).toBe('cad.fillet')
      const edges = (v.calls[0]!.params as { edges?: Parameters<typeof renderTopoRef>[0][] }).edges ?? []
      const rendered = edges.map((e) => renderTopoRef(e))
      // ordinals remapped 16->13 (Edge4 unchanged); base is the inputVar ('sk')
      expect(rendered).toEqual(['cad.edges(sk).nth(12, { kernel: \'occt\' })', 'cad.edges(sk).nth(3, { kernel: \'occt\' })'])
    }
  })

  it('ok:false 的 remap → 显式 bake（fillet-edge-lineage-unresolvable）', () => {
    const remaps = new Map([['Fillet', { ok: false as const, reason: 'frozen edge 16 matched 2 replay edges (need exactly 1)' }]])
    const v = translate(remaps)
    expect(v.kind).toBe('baked')
    if (v.kind === 'baked') expect(v.reason).toContain('fillet-edge-lineage-unresolvable')
  })

  // D2（2026-10-06，LinearSlide-MGN7C/H/9H）：Base 是减法特征（Pocket/Cut）的
  // fillet/chamfer，运行期必报 "adjacent face ordinal N has no role lineage"
  // （core boolean.ts history 降级路径丢 roleTable）。转换期无映射可求 ⇒
  // 发射前判 bake（铁律：honest gap 优先于运行期失败）。
  describe('D2: fillet/chamfer on subtractive base → 转换期显式 bake', () => {
    const d2Objects: FcstdObject[] = [
      simpleObj('Sketcher::SketchObject', 'Sketch001'),
      simpleObj('PartDesign::Pad', 'Pad001', { Profile: { value: 'Sketch001' }, Length: { value: '5' } }),
      simpleObj('PartDesign::Pocket', 'Pocket001', { Profile: { value: 'Sketch001' }, Length: { value: '2' } }),
      withLinkSub(simpleObj('PartDesign::Chamfer', 'Chamfer', { Size: { value: '1' } }), 'Base', 'Pocket001', ['Edge14', 'Edge22']),
      withLinkSub(simpleObj('PartDesign::Fillet', 'Fillet', { Radius: { value: '1' } }), 'Base', 'Pad001', ['Edge3']),
    ]
    const translateD2 = (o: FcstdObject) =>
      translateObject(o, () => 'sk', d2Objects, undefined, undefined, undefined, undefined, undefined as never)

    it('Chamfer Base=Pocket001 → bake（chamfer-on-subtractive-base）', () => {
      const v = translateD2(d2Objects[3]!)
      expect(v.kind).toBe('baked')
      if (v.kind === 'baked') expect(v.reason).toBe('chamfer-on-subtractive-base:Pocket001')
    })

    it('Fillet Base=Pad001（加法）→ 不受判据影响（正常发射路径）', () => {
      const v = translateD2(d2Objects[4]!)
      // no remap supplied: falls through the subtractive gate to normal
      // emission (remap undefined ⇒ identity ordinals)
      expect(v.kind).toBe('translated')
    })

    // 0.30.9 升级批（2026-10-07，Batman shelf e2e 证据）：core 已修复 Fillet
    // 形态的面血统（减法基座后 fillet 正常解析），判据收窄为仅 Chamfer——
    // Fillet-on-Pocket 恢复参数化发射；Chamfer-on-Pocket 仍诚实 bake
    // （LinearSlide×3 复测维持 gap）。
    it('Fillet Base=Pocket001 → 0.30.9 起不再 bake（判据收窄为仅 Chamfer）', () => {
      const filletOnPocket = withLinkSub(
        simpleObj('PartDesign::Fillet', 'Fillet002', { Radius: { value: '1' } }),
        'Base', 'Pocket001', ['Edge3'],
      )
      const v = translateD2(filletOnPocket)
      expect(v.kind).toBe('translated')
    })
  })
})

describe('S2 curve-aware edge identity', () => {
  const line = (a:[number,number,number], b:[number,number,number], mid?:[number,number,number]) => ({
    geometry: 'line', length: Math.hypot(b[0]-a[0], b[1]-a[1], b[2]-a[2]),
    samples: [a, mid ?? [(a[0]+b[0])/2, (a[1]+b[1])/2, (a[2]+b[2])/2], b] as [number,number,number][],
    vertices: [a, b] as [number,number,number][],
  })
  const arc = (a:[number,number,number], m:[number,number,number], b:[number,number,number]) => ({
    geometry: 'circle', length: 2, samples: [a, m, b] as [number,number,number][], vertices: [a, b] as [number,number,number][],
  })
  it('disambiguates same-endpoint line vs arc by curve identity and reverse direction', async () => {
    const { matchCurveEdgeOrdinals } = await import('./edge-remap.js')
    const frozen = [line([0,0,0],[2,0,0]), arc([0,0,0],[1,1,0],[2,0,0])]
    const replay = [arc([2,0,0],[1,1,0],[0,0,0]), line([2,0,0],[0,0,0])]
    const r = matchCurveEdgeOrdinals(frozen, replay)
    expect(r.ok).toBe(true)
    if (r.ok) { expect(r.map.get(1)).toBe(2); expect(r.map.get(2)).toBe(1) }
  })
  it('keeps closed circle seam phase distinguishable and rejects ambiguity', async () => {
    const { matchCurveEdgeOrdinals } = await import('./edge-remap.js')
    const circle = (samples: [number,number,number][]) => ({
      geometry: 'circle', length: 2*Math.PI*2,
      samples, vertices: [samples[0]!] as [number,number,number][],
    })
    const a = circle([[2,0,0], [0,2,0], [2,0,0]])
    const rotatedSeam = circle([[0,2,0], [-2,0,0], [0,2,0]])
    expect(matchCurveEdgeOrdinals([a], [a]).ok).toBe(true)
    expect(matchCurveEdgeOrdinals([a], [rotatedSeam]).ok).toBe(false)
    expect(matchCurveEdgeOrdinals([a], [a, a]).ok).toBe(false)
  })
  it('extracts curve identity only when kernel exposes curve methods', async () => {
    const { curveEdgeIdentity } = await import('./edge-remap.js')
    const baseKernel = {
      fromBREP: () => ({}), getSubShapes: (_s:unknown, t:string) => t === 'vertex' ? [{x:0,y:0,z:0},{x:1,y:0,z:0}] : [],
      vertexPosition: (v:any) => v, extrude: () => ({}), translate: () => ({}), revolve: () => ({}),
      fuse: () => ({}), cut: () => ({}), fillet: () => ({}), chamfer: () => ({}), release: () => {},
      makeVertex: () => ({}), makeEdge: () => ({}), makeArcEdge: () => ({}), makeCircleEdge: () => ({}),
      makeWire: () => ({}), makeFace: () => ({}), addHolesInFace: () => ({}), getBoundingBox: () => ({xmin:0,ymin:0,zmin:0,xmax:1,ymax:1,zmax:1}),
      halfSpace: () => ({}), common: () => ({}),
    } as any
    expect(curveEdgeIdentity(baseKernel, {})).toBeUndefined()
    const kernel = { ...baseKernel, curveType: () => 'line', curveParameters: () => ({first:0,last:1}),
      curvePointAtParam: (_e:any,p:number) => ({x:p,y:0,z:0}), curveLength: () => 1 }
    const id = curveEdgeIdentity(kernel, {})
    expect(id?.geometry).toBe('line')
    expect(id?.samples[0]).toEqual([0,0,0])
    expect(id?.samples[2]).toEqual([1,0,0])
  })
})

describe('unstableReplayChainReason（W3-1：只看重放链前缀）', () => {
  const types: Record<string, string> = {
    Sketch: 'Sketcher::SketchObject',
    Pad: 'PartDesign::Pad',
    Pocket: 'PartDesign::Pocket',
    Mirrored: 'PartDesign::Mirrored',
    Polar: 'PartDesign::PolarPattern',
    Thickness: 'PartDesign::Thickness',
    Box: 'Part::Box',
    Cut: 'Part::Cut',
  }
  const typeOf = (n: string) => types[n]

  it('Base 之前/含 Base 的不可重放特征 → 命中并返回类型', () => {
    expect(unstableReplayChainReason('Pocket', ['Sketch', 'Pad', 'Mirrored', 'Pocket'], typeOf)).toBe('PartDesign::Mirrored')
    expect(unstableReplayChainReason('Polar', ['Pad', 'Polar'], typeOf)).toBe('PartDesign::PolarPattern')
    expect(unstableReplayChainReason('Thickness', ['Pad', 'Thickness'], typeOf)).toBe('PartDesign::Thickness')
  })

  it('不可重放特征只在 Base 之后（重放不覆盖）→ 不阻断', () => {
    expect(unstableReplayChainReason('Pad', ['Sketch', 'Pad', 'Mirrored', 'Pocket', 'Polar'], typeOf)).toBeUndefined()
  })

  it('非 PartDesign 图元/布尔基座（loose tree replay 覆盖）→ 不因基类被拒', () => {
    expect(unstableReplayChainReason('Box', ['Box'], typeOf)).toBeUndefined()
    expect(unstableReplayChainReason('Cut', ['Cut'], typeOf)).toBeUndefined()
  })
})

// ---- W3-3：闭合圆边 seam 无关身份 + 周期面 seam 域容忍 ----
describe('W3-3 closed-circle edge identity and seam-tolerant remap', () => {
  type TestEdge = {
    id: string
    type: 'line' | 'circle' | 'bspline'
    a?: [number, number, number]
    b?: [number, number, number]
    center?: [number, number, number]
    radius?: number
    phase?: number
    closed?: boolean
  }
  type ShapeDef = { edges: TestEdge[]; faces: string[][] }

  const dist = (a: readonly number[], b: readonly number[]): number =>
    Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!)

  const pointOn = (e: TestEdge, p: number): { x: number; y: number; z: number } => {
    if (e.type === 'line') {
      const a = e.a!, b = e.b!
      return { x: a[0] + (b[0] - a[0]) * p, y: a[1] + (b[1] - a[1]) * p, z: a[2] + (b[2] - a[2]) * p }
    }
    const c = e.center!, r = e.radius!, phase = e.phase ?? 0
    return { x: c[0] + r * Math.cos(phase + p), y: c[1] + r * Math.sin(phase + p), z: c[2] }
  }

  const makeKernel = (shapes: Record<string, ShapeDef>) => {
    const hashOf = new Map<string, number>()
    let nextHash = 1
    const hashFor = (id: string): number => {
      let h = hashOf.get(id)
      if (h === undefined) { h = nextHash++; hashOf.set(id, h) }
      return h
    }
    const edgeVertices = (e: TestEdge): unknown[] => {
      if (e.type === 'circle' && e.closed) return [{ pos: pointOn(e, 0) }]
      const p0 = e.a ?? pointOn(e, 0)
      const p1 = e.b ?? pointOn(e, 2 * Math.PI)
      return [{ pos: p0 }, { pos: p1 }]
    }
    const kernel = fakeKernel({
      fromBREP: (s: string) => ({ __key: s }),
      extrude: () => ({ __key: 'extruded' }),
      translate: (s: unknown) => s,
      getSubShapes: (handle: any, type: string) => {
        if (handle?.__faceEdgeIds) {
          if (type !== 'edge') return []
          // face handle resolves edge ids against its shape definition
          return handle.__faceEdgeIds.map((id: string) => handle.__shape.edges.find((e: TestEdge) => e.id === id))
        }
        const def = shapes[handle?.__key] as ShapeDef | undefined
        if (!def) return []
        if (type === 'edge') return def.edges
        if (type === 'face') {
          return def.faces.map((ids) => ({ __faceEdgeIds: ids, __shape: def }))
        }
        return []
      },
      hashCode: (h: any) => hashFor(String(h?.__id ?? h?.id ?? '')) as number,
      vertexPosition: (v: any) => Array.isArray(v.pos)
        ? { x: v.pos[0], y: v.pos[1], z: v.pos[2] }
        : v.pos,
      curveType: (e: any) => e.type,
      curveParameters: (e: TestEdge) => ({
        first: 0,
        last: e.type === 'line' ? 1 : e.type === 'circle' && e.closed ? 2 * Math.PI : Math.PI / 2,
      }),
      curvePointAtParam: (e: TestEdge, p: number) => pointOn(e, p),
      curveLength: (e: TestEdge) => {
        if (e.type === 'line') return dist(e.a!, e.b!)
        if (e.type === 'circle') return (e.closed ? 2 * Math.PI : Math.PI / 2) * (e.radius ?? 0)
        return 1
      },
    } as never) as any
    // edge handles are the edge objects themselves, with stable __id used by hashCode
    for (const def of Object.values(shapes)) for (const e of def.edges) (e as any).__id = e.id
    // getSubShapes(edge,'vertex') path
    const origGet = kernel.getSubShapes
    kernel.getSubShapes = (h: any, type: string) => {
      if (type === 'vertex' && h && typeof h.id === 'string' && ('type' in h)) return edgeVertices(h)
      if (h?.__faceEdgeIds && type === 'edge') {
        return h.__faceEdgeIds.map((id: string) => h.__shape.edges.find((e: TestEdge) => e.id === id))
      }
      return origGet(h, type)
    }
    kernel.__hashFor = hashFor
    return kernel
  }

  const line = (id: string, a: [number, number, number], b: [number, number, number]): TestEdge => ({ id, type: 'line', a, b })
  const circle = (id: string, phase: number, radius = 2, closed = true): TestEdge => ({
    id, type: 'circle', center: [0, 0, 0], radius, phase, closed,
  })
  const archiveOf = (...files: string[]) => ({
    members: new Map(files.map((f) => [f, new TextEncoder().encode(`brp:${f}`)])),
    zipComment: '',
  })
  const doc = {
    objects: [
      simpleObj('Sketcher::SketchObject', 'Sketch001', { Shape: { file: 'Sketch001.Shape.brp' } }),
      simpleObj('PartDesign::Pad', 'Pad001', {
        Profile: { value: 'Sketch001' }, Length: { value: '5' }, Shape: { file: 'Pad001.Shape.brp' },
      }),
    ],
    typeIndex: new Map(), meta: new Map(),
  } as never

  it('closedCircleKey：seam 相位无关、半径敏感、非圆闭合/开放弧拒绝', () => {
    const shapes = {
      s: {
        edges: [circle('c0', 0), circle('c1', Math.PI), circle('c2', 0, 3), circle('arc', 0, 2, false)],
        faces: [],
      },
    }
    const kernel = makeKernel(shapes)
    const [c0, c1, c2, arc] = shapes.s.edges
    const k0 = closedCircleKey(kernel, c0)
    const k1 = closedCircleKey(kernel, c1)
    expect(k0).toBeDefined()
    expect(k1).toBeDefined()
    if (k0 && k1) expect(sameClosedCircleKey(k0, k1)).toBe(true)
    const k2 = closedCircleKey(kernel, c2)
    if (k0 && k2) expect(sameClosedCircleKey(k0, k2)).toBe(false)
    expect(closedCircleKey(kernel, arc)).toBeUndefined()
    expect(closedCircleKey(kernel, { id: 'bs', type: 'bspline' } as never)).toBeUndefined()
  })

  const runRemap = (frozen: ShapeDef, replay: ShapeDef, only = [1]) => {
    const kernel = makeKernel({ 'brp:Pad001.Shape.brp': frozen, extruded: replay })
    return computeEdgeOrdinalRemap({
      kernel: kernel as never,
      doc,
      archive: archiveOf('Sketch001.Shape.brp', 'Pad001.Shape.brp') as never,
      chainFeatureNames: ['Pad001'],
      baseFeatureName: 'Pad001',
      baseBrpFile: 'Pad001.Shape.brp',
      only,
    })
  }

  it('非接缝闭合圆（faceCount=2）按圆几何唯一映射，不依赖 seam 顶点相位', async () => {
    const lineF = line('lf', [0, 0, 0], [4, 0, 0])
    const lineR = line('lr', [0, 0, 0], [4, 0, 0])
    const cf = circle('cf', 0)
    const cr = circle('cr', Math.PI)
    const r = await runRemap(
      { edges: [lineF, cf], faces: [['lf', 'cf'], ['lf', 'cf']] },
      { edges: [cr, lineR], faces: [['cr', 'lr'], ['cr', 'lr']] },
      [2],
    )
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.map.get(2)).toBe(1)
  })

  it('闭合圆是接缝边（faceCount=1）→ 运行时会被 rejectSeamOrDegenerate 过滤，静态拒绝', async () => {
    const lineF = line('lf', [0, 0, 0], [4, 0, 0])
    const lineR = line('lr', [0, 0, 0], [4, 0, 0])
    const cf = circle('cf', 0)
    const cr = circle('cr', Math.PI)
    const r = await runRemap(
      { edges: [lineF, cf], faces: [['lf', 'cf']] },
      { edges: [cr, lineR], faces: [['cr', 'lr']] },
      [2],
    )
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toContain('degenerate')
  })

  it('周期面 seam 线位置漂移（同一长度/方向）→ 域容忍并继续精确映射开放边', async () => {
    const openF = line('lf', [0, 0, 0], [4, 0, 0])
    const openR = line('lr', [0, 0, 0], [4, 0, 0])
    const seamF = line('sf', [1, 0, 0], [1, 0, 1])
    const seamR = line('sr', [-1, 0, 0], [-1, 0, 1])
    const r = await runRemap(
      { edges: [openF, seamF], faces: [['lf', 'sf'], ['lf']] },
      { edges: [seamR, openR], faces: [['sr', 'lr'], ['lr']] },
      [1],
    )
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.map.get(1)).toBe(2)
  })

  it('非接缝边缺失时 seam 容忍不掩盖真实域漂移（开放边多出/少了都失败）', async () => {
    const openF = line('lf', [0, 0, 0], [4, 0, 0])
    const seamF = line('sf', [1, 0, 0], [1, 0, 1])
    const seamR = line('sr', [-1, 0, 0], [-1, 0, 1])
    const otherR = line('or', [0, 0, 0], [5, 0, 0]) // 不同长度开放边
    const r = await runRemap(
      { edges: [openF, seamF], faces: [['lf', 'sf'], ['lf']] },
      { edges: [seamR, otherR], faces: [['sr', 'or'], ['or']] },
      [1],
    )
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toContain('replay domain drift')
  })

  it('seam 线方向不平行（圆锥母线绕轴旋转）当前仍 fail-closed', async () => {
    const openF = line('lf', [0, 0, 0], [4, 0, 0])
    const openR = line('lr', [0, 0, 0], [4, 0, 0])
    const seamF = line('sf', [1, 0, 0], [1, 0, 1])
    const seamR = line('sr', [-1, 0, 0], [-0.5, 0, Math.sqrt(0.75)])
    const r = await runRemap(
      { edges: [openF, seamF], faces: [['lf', 'sf'], ['lf']] },
      { edges: [seamR, openR], faces: [['sr', 'lr'], ['lr']] },
      [1],
    )
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toContain('replay domain drift')
  })

  it('W4 圆锥接缝母线旋转（同圆锥不同参考方位角）→ 同圆锥见证通过', async () => {
    const openF = line('lf', [0, 0, 0], [4, 0, 0])
    const openR = line('lr', [0, 0, 0], [4, 0, 0])
    const seamF = line('sf', [1, 0, 0], [1, 0, 1])
    const seamR = line('sr', [-1, 0, 0], [-0.5, 0, Math.sqrt(0.75)])
    const frozen: ShapeDef = { edges: [openF, seamF], faces: [['lf', 'sf'], ['lf']] }
    const replay: ShapeDef = { edges: [seamR, openR], faces: [['sr', 'lr'], ['lr']] }
    const kernel = makeKernel({ 'brp:Pad001.Shape.brp': frozen, extruded: replay })
    const cone = (semiAngle: number) => ({
      kind: 'cone',
      axis: { x: 0, y: 0, z: 1 },
      location: { x: 0, y: 0, z: 0 },
      semiAngle,
      refRadius: 1,
    })
    kernel.surfaceData = (f: any) => (f?.__faceEdgeIds?.includes('sf') || f?.__faceEdgeIds?.includes('sr'))
      ? cone(0.5) : undefined
    const r = await computeEdgeOrdinalRemap({
      kernel: kernel as never,
      doc,
      archive: archiveOf('Sketch001.Shape.brp', 'Pad001.Shape.brp') as never,
      chainFeatureNames: ['Pad001'],
      baseFeatureName: 'Pad001',
      baseBrpFile: 'Pad001.Shape.brp',
      only: [1],
    })
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.map.get(1)).toBe(2)

    // 不同圆锥半角 ⇒ 不是同一几何圆锥，仍须 fail-closed
    kernel.surfaceData = (f: any) => cone(f?.__faceEdgeIds?.includes('sr') ? 0.6 : 0.5)
    const r2 = await computeEdgeOrdinalRemap({
      kernel: kernel as never,
      doc,
      archive: archiveOf('Sketch001.Shape.brp', 'Pad001.Shape.brp') as never,
      chainFeatureNames: ['Pad001'],
      baseFeatureName: 'Pad001',
      baseBrpFile: 'Pad001.Shape.brp',
      only: [1],
    })
    expect(r2.ok).toBe(false)
  })
})

describe('W3-4 closedCurveKey (non-circle closed curves)', () => {
  const curveKernel = (type: string, length: number, fn: (t: number) => [number, number, number], first = 0, last = 1) => ({
    curveType: () => type,
    curveParameters: () => ({ first, last }),
    curvePointAtParam: (_e: unknown, p: number) => {
      const [x, y, z] = fn(p);
      return { x, y, z };
    },
    curveLength: () => length,
    getSubShapes: () => [],
    vertexPosition: () => ({ x: 0, y: 0, z: 0 }),
  }) as never;

  const shape = (t: number): [number, number, number] => {
    const a = 2 * Math.PI * t;
    return [Math.cos(a) + 0.25 * Math.cos(3 * a), Math.sin(a) + 0.15 * Math.sin(2 * a), 0.5 * Math.sin(a)];
  };

  it('matches a closed BSpline under seam cyclic shift and reversed traversal', () => {
    const k0 = closedCurveKey(curveKernel('bspline', 10, shape), {});
    const shifted = closedCurveKey(curveKernel('bspline', 10, (t) => shape((t + 0.25) % 1)), {});
    const reversed = closedCurveKey(curveKernel('bspline', 10, (t) => shape((1 - t) % 1)), {});
    expect(k0?.kind).toBe('curve');
    expect(shifted && sameClosedCurveKey(k0!, shifted)).toBe(true);
    expect(reversed && sameClosedCurveKey(k0!, reversed)).toBe(true);
  });

  it('rejects open curves, length changes, different curve types and shape changes', () => {
    expect(closedCurveKey(curveKernel('bspline', 10, (t) => [t, 0, 0]), {})).toBeUndefined();
    const k0 = closedCurveKey(curveKernel('bspline', 10, shape), {});
    const longer = closedCurveKey(curveKernel('bspline', 11, shape), {});
    const ellipse = closedCurveKey(curveKernel('ellipse', 10, shape), {});
    const other = closedCurveKey(curveKernel('bspline', 10, (t) => [shape(t)[0] * 1.2, shape(t)[1], shape(t)[2]]), {});
    expect(k0).toBeDefined();
    expect(longer && sameClosedCurveKey(k0!, longer)).toBe(false);
    expect(ellipse && sameClosedCurveKey(k0!, ellipse)).toBe(false);
    expect(other && sameClosedCurveKey(k0!, other)).toBe(false);
  });

  it('leaves closed circles on the analytic circle key path', () => {
    const k = curveKernel('circle', 2 * Math.PI * 2, (t) => [2 * Math.cos(t), 2 * Math.sin(t), 0], 0, 2 * Math.PI);
    const key = closedCurveKey(k, {});
    expect(key?.kind).toBe('circle');
  });
});

describe('W4 chamfer distance+angle replay (PartDesign ChamferType=2)', () => {
  const solidKernel = (over: Partial<EdgeRemapKernel> = {}): EdgeRemapKernel =>
    fakeKernel({
      getSubShapes: (_shape: unknown, type: string) => (type === 'solid' ? [{ id: 'solid' }] : []),
      ...over,
    });

  it('replays through kernel.chamferDistAngle with the FreeCAD degree angle', () => {
    const calls: { solid: unknown; edges: unknown[]; distance: number; angleDeg: number }[] = [];
    const kernel = solidKernel({
      chamfer: () => { throw new Error('equal-distance chamfer must not be used for type 2'); },
      chamferDistAngle: (solid, edges, distance, angleDeg) => {
        calls.push({ solid, edges, distance, angleDeg });
        return { id: 'chamfered-angle' };
      },
    });
    const ops: ReplayOp[] = [
      { op: 'base', shape: { id: 'base' } },
      { op: 'chamfer', distance: 1.5, angleDeg: 30, edgeFps: [] },
    ];
    const r = replayChain(ops, kernel);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.chain).toEqual({ id: 'chamfered-angle' });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ distance: 1.5, angleDeg: 30 });
  });

  it('fails closed when the kernel lacks chamferDistAngle', () => {
    const ops: ReplayOp[] = [
      { op: 'base', shape: { id: 'base' } },
      { op: 'chamfer', distance: 1.5, angleDeg: 30, edgeFps: [] },
    ];
    const r = replayChain(ops, solidKernel({ chamferDistAngle: undefined }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain('chamferDistAngle');
  });
});
