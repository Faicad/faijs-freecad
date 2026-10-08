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
import { matchEdgeOrdinals, computeEdgeOrdinalRemap } from './edge-remap.js'
import { translateObject } from './feature-translate.js'
import type { EdgeRemapKernel } from './edge-remap.js'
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
    fuse: () => ({ id: 'fused' }),
    cut: () => ({ id: 'cut' }),
    fillet: () => ({ id: 'filleted' }),
    release: () => {},
    ...over,
  }
}

describe('computeEdgeOrdinalRemap × G3-5 恒等回退证伪（R-1）', () => {
  const archiveOf = (...files: string[]) => ({
    members: new Map(files.map((f) => [f, new TextEncoder().encode('fake brp')])),
    zipComment: '',
  })

  it('重放链构造失败（Midplane）→ ok:false 诚实 bake，不再是恒等回退', async () => {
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
      kernel: fakeKernel(),
      doc: doc as never,
      archive: archiveOf('Sketch001.Shape.brp', 'Pad001.Shape.brp') as never,
      chainFeatureNames: ['Pad001'],
      baseFeatureName: 'Pad001',
      baseBrpFile: 'Pad001.Shape.brp',
      only: [1],
    })
    // 变异守卫：旧代码在这里返回 {ok:true, map:空}，把冻结序号原样发射
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toContain('Midplane not replayable')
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

  it('ok:true 的 remap → edgeRef 序号替换（16→13, 4→4）', () => {
    const remaps = new Map([['Fillet', { ok: true as const, map: new Map<number, number>([[16, 13], [4, 4]]) }]])
    const v = translate(remaps)
    expect(v.kind).toBe('translated')
    if (v.kind === 'translated') {
      expect(v.calls[0]?.op).toBe('cad.fillet')
      const params = JSON.stringify(v.calls[0]?.params)
      // ordinals remapped 16->13 (Edge4 unchanged); base is the inputVar ('sk')
      expect(params).toContain('cad.edgeRef(sk, 13)')
      expect(params).toContain('cad.edgeRef(sk, 4)')
      expect(params).not.toContain('cad.edgeRef(sk, 16)')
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
