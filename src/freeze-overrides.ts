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
