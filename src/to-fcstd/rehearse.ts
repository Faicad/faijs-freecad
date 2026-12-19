/**
 * 转换期求值（rehearsal）：在 faijs 运行时（BREP/OCCT）里执行一次脚本，
 * 收集转换所需的「事实」——每个变量的 Shape 包围盒/网格体积、以及 BREP 文本。
 *
 * 铁律说明：执行发生在转换期，只用于给已由静态映射表判定的节点填值/写 Shape 缓存/
 * 做几何校验，不作为「发射后再看对不对」的试错；执行失败直接如实报错。
 */
import { createRuntime } from '@faicad/faijs/cad-runtime/runtime';
import type { HostPorts } from '@faicad/faijs/cad-runtime/ports';
import { asPartName } from '@faicad/faijs/identity';
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';
import type { Shape } from '@faicad/faijs/mesh/types';

export interface ShapeFacts {
  /** 网格三角化后的体积（mm³，绝对值）。 */
  volume: number;
  /** 包围盒 [xmin,ymin,zmin,xmax,ymax,zmax]。 */
  bbox: [number, number, number, number, number, number];
  /** cad.exportBrep 文本（OCCT BREP，FCStd 的 .brp 成员同格式）。 */
  brep?: string;
}

export interface RehearsalFacts {
  /** 变量名 → 形状事实（仅 Shape 输出）。 */
  shapes: Map<string, ShapeFacts>;
  /** 输出变量名集合。 */
  outputs: string[];
  /** 执行失败信息（如有）。 */
  failedAt?: { index: number; callee: string; message: string; lineNo?: number };
  /** 非 Shape 的活跃值（如查询结果）。 */
  scalars: Map<string, unknown>;
}

let occtReady: Promise<unknown> | null = null;
function ensureOcct(): Promise<unknown> {
  if (!occtReady) occtReady = initOcctWasm();
  return occtReady;
}

function ports(): HostPorts {
  return { events: { emit: () => {} }, hostEnv: 'node' } as HostPorts;
}

/** 三角网格体积（绝对值）与包围盒。 */
function shapeMetrics(s: Shape): { volume: number; bbox: [number, number, number, number, number, number] } {
  const { positions, indices } = s;
  let v6 = 0;
  let xmin = Infinity, ymin = Infinity, zmin = Infinity;
  let xmax = -Infinity, ymax = -Infinity, zmax = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i]!, y = positions[i + 1]!, z = positions[i + 2]!;
    if (x < xmin) xmin = x;
    if (x > xmax) xmax = x;
    if (y < ymin) ymin = y;
    if (y > ymax) ymax = y;
    if (z < zmin) zmin = z;
    if (z > zmax) zmax = z;
  }
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i]! * 3;
    const b = indices[i + 1]! * 3;
    const c = indices[i + 2]! * 3;
    const ux = positions[b]! - positions[a]!;
    const uy = positions[b + 1]! - positions[a + 1]!;
    const uz = positions[b + 2]! - positions[a + 2]!;
    const vx = positions[c]! - positions[a]!;
    const vy = positions[c + 1]! - positions[a + 1]!;
    const vz = positions[c + 2]! - positions[a + 2]!;
    v6 +=
      positions[a]! * (uy * vz - uz * vy) +
      positions[a + 1]! * (uz * vx - ux * vz) +
      positions[a + 2]! * (ux * vy - uy * vx);
  }
  const empty = !Number.isFinite(xmin);
  return {
    volume: Math.abs(v6) / 6,
    bbox: empty ? [0, 0, 0, 0, 0, 0] : [xmin, ymin, zmin, xmax, ymax, zmax],
  };
}

/**
 * 执行 faijs 源码，采集全部变量的形状事实与 BREP 文本。
 *
 * @param code faijs 源码
 * @param params 参数覆盖（参数特化）
 */
export async function rehearse(code: string, params?: Record<string, unknown>): Promise<RehearsalFacts> {
  await ensureOcct();
  const out: RehearsalFacts = { shapes: new Map(), outputs: [], scalars: new Map() };

  // 第 1 趟：原样执行，得知哪些输出变量是 Shape（outputs）。
  const rt1 = createRuntime(ports(), 'brep');
  const res1 = await rt1.execute(code, params ? { params } : undefined);
  if (res1.failedAt) {
    out.failedAt = res1.failedAt;
    return out;
  }
  const shapeNames: string[] = [];
  for (const key of res1.outputs.keys()) {
    const name = String(key);
    const shape = res1.outputs.get(asPartName(name)) as Shape;
    const m = shapeMetrics(shape);
    out.shapes.set(name, { volume: m.volume, bbox: m.bbox });
    out.outputs.push(name);
    shapeNames.push(name);
  }
  if (res1.activeValues) {
    for (const [k, v] of res1.activeValues as Map<string, unknown>) {
      if (!(v && typeof v === 'object' && 'positions' in (v as object))) out.scalars.set(String(k), v);
    }
  }

  // 第 2 趟：给每个 Shape 输出追加 exportBrep，拿 BREP 文本（FCStd Shape 缓存）。
  if (shapeNames.length > 0) {
    const exports = shapeNames
      .map((n, i) => `const __fc_brep_${i} = cad.exportBrep(${n})`)
      .join('\n');
    const rt2 = createRuntime(ports(), 'brep');
    const res2 = await rt2.execute(`${code}\n${exports}\n`, params ? { params } : undefined);
    if (res2.failedAt) {
      out.failedAt = res2.failedAt;
      return out;
    }
    const active = res2.activeValues as Map<string, unknown> | undefined;
    if (active) {
      shapeNames.forEach((n, i) => {
        const brep = active.get(`__fc_brep_${i}` as never);
        if (typeof brep === 'string' && brep.length > 0) {
          const f = out.shapes.get(n);
          if (f) f.brep = brep;
        }
      });
    }
  }
  return out;
}