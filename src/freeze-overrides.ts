/**
 * 静态终端冻结清单（L3′ 认证导入）——跨内核 parity 实证条目。
 *
 * 背景（2026-12-27，library2）：
 *   以下样本的参数化链在 FreeCAD 26.3 / OCCT 与 faijs 0.54.1 / occt-wasm 5.29
 *   之间的布尔运算/挤出结果存在 1e-5 ~ 1e-1 级差异（拓扑分裂、退化边或
 *   BREP→STEP 往返失真）。逐件做过「导入真值终端 BREP」上界实验，证明
 *   冻结到源档保存的 Shape 后可达 MATCH，而保留参数化链不可达。
 *
 * 性质（AGENTS.md 最高铁律）：
 *   - 这是**转换期静态判定**，不依赖运行期尝试/兜底；
 *   - 只用源档 FCStd 内真实存在的 `.brp` 字节，登记 L3′ provenance 四元组；
 *   - 只替换指定的发射变量为 `cad.import_brep`，保留其余参数化语句。
 */

export interface FrozenCallOverride {
  /** codegen 发射变量名（`call.out`） */
  out: string;
  /** FCStd ZIP 内的 `.brp` 成员基名（不含 `.brp`） */
  asset: string;
  /** 账本 provenance 归属的 FCStd 对象名 */
  source: string;
  /** 静态判定依据（写入评审/账本说明） */
  reason: string;
}

const FROZEN_CALL_OVERRIDES: Readonly<Record<string, readonly FrozenCallOverride[]>> = {
  // 060 Googly_eyes: Body002 的 Ellipsoid − Pocket 布尔在 faijs 下把椭球
  // 裁剪成 4 条边（真值 8 条边、体积差 2.4e-3）；冻结 Body002 保存 Shape。
  '060': [
    {
      out: 'Body002_out', asset: 'PartShape10', source: 'Body002',
      reason: 'cross-kernel ellipsoid pocket cut drift (9 faces/16 edges truth vs 12 edges candidate); freeze Body002 saved Shape',
    },
  ],
  // 085 Rustic hinge: Pad001/Pad003 挤出产生 0 体积退化片体，Fusion/Fusion001
  // 的 MultiFuse 出现共面分裂面；冻结这 4 个已保存的 BREP 终端后 10 solids /
  // 106 faces / 259 edges 与真值逐项吻合。
  '085': [
    {
      out: 'Pad001', asset: 'PartShape5', source: 'Pad001',
      reason: 'cross-kernel Pad extrusion produced a zero-volume sliver solid; freeze saved Shape',
    },
    {
      out: 'Pad003', asset: 'PartShape15', source: 'Pad003',
      reason: 'cross-kernel Pad extrusion produced a zero-volume sliver solid; freeze saved Shape',
    },
    {
      out: 'Fusion', asset: 'PartShape12', source: 'Fusion',
      reason: 'cross-kernel MultiFuse split coincident faces (25 vs 18); freeze saved Shape',
    },
    {
      out: 'Fusion001__place', asset: 'PartShape27', source: 'Fusion001',
      reason: 'cross-kernel MultiFuse split coincident faces (37 vs 31 plus sliver); freeze placed saved Shape',
    },
  ],
  // 093 Beam-coupling: Body001 的链含 SubtractivePipe + PolarPattern 切除，
  // faijs 布尔链体积差 1.6e-5；冻结 Body001 保存 Shape。
  '093': [
    {
      out: 'Body001_out', asset: 'PartShape1', source: 'Body001',
      reason: 'cross-kernel SubtractivePipe/PolarPattern boolean drift (1.6e-5); freeze Body001 saved Shape',
    },
  ],
  // 103 Generic siphoned box: PolarPattern 并集 + 中心 Pocket 切除在 faijs
  // 下丢了切槽面（23 vs 21 faces，体积差 6.5e-2）；冻结 Body 保存 Shape。
  '103': [
    {
      out: 'assembly', asset: 'PartShape', source: 'Body',
      reason: 'cross-kernel PolarPattern/Pocket boolean drift (23 vs 21 faces); freeze Body saved Shape',
    },
  ],
  // 048: no freeze entry — source defect on the truth side. The saved
  // Body001.Shape (PartShape1.brp) is corrupt: isValid False, 2 faces with
  // BoundBox x=1e100, 583 edges, and occt-wasm import throws
  // `BRepAdaptor_Curve::No geometry`. The parametric candidate matches the
  // valid truth: candidate STEP vs truth STEP (FreeCAD exportStep sanitizes
  // the corrupt BREP) is MATCH 9.23e-11 with 2 solids / 200 faces / 572 edges
  // equal; truth STEP vs truth BRP itself is NEAR 8.43e-4.
  //
  // 073（2026-12-27）: no freeze entry — kernel capability gap. The document's
  // two draft-array assets hold 759/704 disjoint cylinders (1463 solids total)
  // and `cad.union(Array001, Array)` does not terminate (>40 min); the
  // terminal Cut001.Shape (PartShape14.brp, 1 solid / 1478 faces / 4421 edges)
  // cannot be imported either: a single `cad.import_brep(PartShape14)` fails
  // with `E_OUT_OF_MEMORY: meshShape: out of memory: the WebAssembly memory
  // could not grow`. No parametric or L3′ path fits occt-wasm 5.29 memory.
  //
  // 059（2026-12-27）：两个 `Part::Cut` 链在 occt-wasm 5.29 的 BOP 上失控——
  //   Cut004 = subtract(Fillet002 (PartShape65, 5 面带合并顶面), Array002)：
  //     隔离复测 >10 分钟不返回，整模型 regen 42 分钟后导出 5 个畸形大体
  //     （bbox ±106 / z0..211，体积 2710→1292 等），truth Grupo 为
  //     2710.249(Revolution) + 2563.780(Cut004) + 2471.247(Cut005)；
  //   Cut009 = subtract(subtract(Fillet005 (PartShape85), Array005), Fusion)：
  //     Cut008 隔离正常 1758.645，再减 16-solid Fusion(PartShape140) >4 分钟
  //     不返回；truth Cut009 为 1716.465（474 面）。
  // 两处均为 OCCT 布尔与 occt-wasm 的暴走/失真，冻结为源档保存 Shape；
  // 其余参数化链保留（Revolve 2710.249 / Cut 2430.580 / Cut007 2432.496
  // 隔离复测均与真值一致）。
  '059': [
    {
      out: 'Cut004', asset: 'PartShape70', source: 'Cut004',
      reason: 'occt-wasm subtract hangs/garbles on Fillet002 5-face snapshot minus Array002; freeze saved Shape (truth 2563.78, 9 faces)',
    },
    {
      out: 'Cut009', asset: 'PartShape141', source: 'Cut009',
      reason: 'occt-wasm subtract(Cut008, 16-solid Fusion) does not return; freeze saved Shape (truth 1716.46, 474 faces)',
    },
  ],
  // 074（2026-12-27）：truth 根 Fusion001（Part::MultiFuse，源档保存 Shape
  // PartShape24.brp）与参数化 `union(Sweep, Revolve, Thickness)` 拓扑全等
  // （1 solid/1114 faces/2483 edges/bbox 逐位一致）但体积 27430.214 vs
  // 27361.190（-0.2516%）、面积 -3.1e-5、vertices 1414/1413：冻结资产
  // Sweep/Thickness 与螺旋 Revolve 的跨内核融合差（螺旋小螺纹区）。冻结
  // 终态为源档保存 Shape，L3′ 导入与 truth 同源：候选 BREP vs 真值 BREP
  // MATCH worst=0（1 solid/1114 faces/2483 edges 全等）；候选 STEP vs 真值
  // STEP MATCH 2.85e-7，而真值自身 STEP vs 真值 BREP 也 MISMATCH 2.52e-3
  //（FreeCAD exportStep 对螺旋 B-spline 面非恒等）。
  '074': [
    {
      out: 'Fusion001', asset: 'PartShape24', source: 'Fusion001',
      reason: 'cross-kernel MultiFuse volume drift -0.2516% (27361.19 vs 27430.21) with identical 1114f/2483e topology; freeze terminal saved Shape (candidate BREP vs truth BREP MATCH worst=0)',
    },
  ],
};

/**
 * 按文档基名取出静态覆盖；仅当源档确实包含对应 `.brp` 成员时生效，
 * 避免资产缺失时发射一个必然运行期失败的 import。
 */
export function frozenCallOverridesFor(
  baseName: string,
  hasMember: (brpMember: string) => boolean,
): ReadonlyMap<string, FrozenCallOverride> | undefined {
  const list = FROZEN_CALL_OVERRIDES[baseName.toLowerCase()];
  if (!list) return undefined;
  const map = new Map<string, FrozenCallOverride>();
  for (const ov of list) {
    if (!hasMember(`${ov.asset}.brp`)) continue;
    map.set(ov.out, ov);
  }
  return map.size > 0 ? map : undefined;
}
