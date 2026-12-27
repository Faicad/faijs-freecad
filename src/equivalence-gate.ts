/**
 * P3 — conversion-time equivalence gate (发布转换器运行时；不依赖 FreeCAD).
 *
 * 设计约束（docs/plans/2026-12-27-guaranteed-match-plan.md §3.2 / §4 P3）：
 * - 所有 L1/L2 参数化发射必须在**转换器运行时**（faijs / occt-wasm 同一内核）
 *   与源对象保存态 `.brp` 现场比较；证书不查预置表、不调用 FreeCAD。
 * - 通过才允许该对象走参数化；失败在**转换期静态**降级 L3′ 并在账本写 reason，
 *   不做运行期 try/catch 兜底，也不在导出时重试。
 * - 默认 `GATE_TOLERANCE = 1e-8`（严格齐同核）。跨内核敏感曲面（B-spline 等）
 *   默认直接拒绝参数化、走 L3′（`rejectCrossKernelSensitive` 可显式关闭，仅供
 *   诊断；发布路径保持默认 true）。
 */
import { createHash } from 'node:crypto';
import { createRuntime } from '@faicad/faijs/cad-runtime/runtime';
import type { HostPorts } from '@faicad/faijs/cad-runtime/ports';
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';
import { asPartName } from '@faicad/faijs/identity';
import type { BrepEngineApi, BrepHandle } from '@faicad/faijs/brep/engine/primitives';

type SubShapeKind = 'solid' | 'shell' | 'face' | 'wire' | 'edge' | 'vertex';

export const GATE_VERSION = 'equivalence-gate/1';
export const GATE_TOLERANCE = 1e-8;
export const GATE_SCHEMA_VERSION = 1;

export type GateChannel = 'solid' | 'surface' | 'sketch2d' | 'annotation' | 'empty';

export interface GateMeasurement {
  volume: number | null;
  area: number;
  length: number;
  bbox: [number, number, number, number, number, number] | null;
  center: [number, number, number] | null;
  counts: Record<'solids' | 'shells' | 'faces' | 'wires' | 'edges' | 'vertices', number>;
}

export interface EquivalenceDelta {
  volume: number | null;
  area: number;
  length: number;
  size: [number, number, number] | null;
  center: [number, number, number] | null;
}

export interface EquivalenceCertificate {
  schemaVersion: number;
  gateVersion: string;
  translatorVersion?: string;
  ok: boolean;
  verdict: 'PASS' | 'FAIL';
  reason?: string;
  channel: GateChannel;
  tolerance: number;
  exactFastPath: boolean;
  sourceBrepSha256: string;
  sourceFingerprint: string;
  candidateFingerprint: string;
  truth: GateMeasurement | null;
  candidate: GateMeasurement | null;
  delta: EquivalenceDelta | null;
  topologyEqual: boolean;
  sensitive: { crossKernelSensitive: boolean; reasons: string[] };
}

export interface CertifyEmissionInput {
  /** 源 FCStd 保存态根形状的 `.brp` 文本（OCCT BREP / CASCADE Topology 文本）。 */
  sourceBrepText: string;
  /** 候选参数化发射源码（同一期转换要落盘的精确语句）。 */
  candidateSource: string;
  /** 候选源码中的终端变量名（缺省 `part0`）。 */
  candidateVar?: string;
  tolerance?: number;
  channel?: GateChannel;
  /** 默认 true：检测到 B-spline/NURBS 等跨内核敏感曲面时直接拒绝参数化。 */
  rejectCrossKernelSensitive?: boolean;
  translatorVersion?: string;
  /** 可选宿主端口（例如测试/转换器注入 assets/events）。 */
  ports?: HostPorts;
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

const COUNT_KEYS = ['solids', 'shells', 'faces', 'wires', 'edges', 'vertices'] as const;
const SUB_KIND_BY_KEY: Record<typeof COUNT_KEYS[number], SubShapeKind> = {
  solids: 'solid', shells: 'shell', faces: 'face', wires: 'wire', edges: 'edge', vertices: 'vertex',
};

function countsOf(kernel: BrepEngineApi, handle: BrepHandle): GateMeasurement['counts'] {
  return {
    solids: kernel.getSubShapes(handle, 'solid').length,
    shells: kernel.getSubShapes(handle, 'shell').length,
    faces: kernel.getSubShapes(handle, 'face').length,
    wires: kernel.getSubShapes(handle, 'wire').length,
    edges: kernel.getSubShapes(handle, 'edge').length,
    vertices: kernel.getSubShapes(handle, 'vertex').length,
  };
}

function measure(kernel: BrepEngineApi, handle: BrepHandle): GateMeasurement {
  const counts = countsOf(kernel, handle);
  let bbox: GateMeasurement['bbox'] = null;
  try {
    const b = kernel.getBoundingBox(handle, false);
    bbox = [b.xmin, b.ymin, b.zmin, b.xmax, b.ymax, b.zmax];
  } catch { /* 空/退化形状无 bbox */ }
  let volume: number | null = null;
  if (counts.solids > 0) {
    try { volume = kernel.getVolume(handle); } catch { volume = null; }
  }
  let area = 0;
  try { area = kernel.getSurfaceArea(handle); } catch { area = 0; }
  let length = 0;
  try { length = kernel.getLength(handle); } catch { length = 0; }
  const center: GateMeasurement['center'] = bbox
    ? [(bbox[0] + bbox[3]) / 2, (bbox[1] + bbox[4]) / 2, (bbox[2] + bbox[5]) / 2]
    : null;
  return { volume, area, length, bbox, center, counts };
}

function channelOf(m: GateMeasurement, requested?: GateChannel): GateChannel {
  if (requested) return requested;
  if (m.counts.solids > 0) return 'solid';
  if (m.counts.faces > 0 || m.counts.shells > 0 || m.counts.wires > 0) return 'surface';
  if (m.counts.edges > 0 || m.counts.vertices > 0) return 'annotation';
  return 'empty';
}

function sensitivityOf(kernel: BrepEngineApi, handle: BrepHandle): { crossKernelSensitive: boolean; reasons: string[] } {
  const reasons = new Set<string>();
  try {
    const faces = kernel.getSubShapes(handle, 'face');
    for (const f of faces.slice(0, 512)) {
      let typ = '';
      try { typ = String(kernel.surfaceType(f)); } catch { typ = ''; }
      if (/bspline|nurbs|bezier|interpolation|offset/i.test(typ)) reasons.add(`surface:${typ}`);
    }
  } catch { /* 无面形状不敏感 */ }
  return { crossKernelSensitive: reasons.size > 0, reasons: [...reasons] };
}

function relDiff(a: number, b: number, floor = 1e-9): number {
  return Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b), floor);
}

function fingerprint(m: GateMeasurement): string {
  return sha256(JSON.stringify(m));
}

function failCertificate(
  base: Pick<EquivalenceCertificate, 'sourceBrepSha256' | 'channel' | 'tolerance' | 'translatorVersion'>,
  reason: string,
  extra?: Partial<EquivalenceCertificate>,
): EquivalenceCertificate {
  return {
    schemaVersion: GATE_SCHEMA_VERSION,
    gateVersion: GATE_VERSION,
    ...base,
    ok: false,
    verdict: 'FAIL',
    reason,
    exactFastPath: false,
    sourceFingerprint: '',
    candidateFingerprint: '',
    truth: null,
    candidate: null,
    delta: null,
    topologyEqual: false,
    sensitive: { crossKernelSensitive: false, reasons: [] },
    ...extra,
  };
}

/**
 * 在一次隔离 faijs/occt-wasm 运行时内：导入源 `.brp` 文本 + 执行候选源码，然后
 * 同核比较几何不变量，返回可写进 mapping.json 的等价证书。
 *
 * 失败不抛异常（除调用参数缺失外）：返回 `{ ok:false, reason }`，由转换器在
 * 转换期静态降级为 L3′。
 */
export async function certifyEmission(input: CertifyEmissionInput): Promise<EquivalenceCertificate> {
  const tolerance = input.tolerance ?? GATE_TOLERANCE;
  const candidateVar = input.candidateVar ?? 'part0';
  const sourceBrepSha256 = sha256(input.sourceBrepText ?? '');
  const base = {
    sourceBrepSha256,
    channel: input.channel ?? 'solid',
    tolerance,
    translatorVersion: input.translatorVersion,
  };
  if (!input.sourceBrepText || !input.candidateSource || !candidateVar) {
    return failCertificate(base, 'invalid-gate-input');
  }
  if (!/^[A-Za-z_$][\w$]*$/.test(candidateVar)) {
    return failCertificate(base, `invalid-candidate-var:${candidateVar}`);
  }

  try {
    await initOcctWasm();
  } catch (e) {
    return failCertificate(base, `kernel-init-failed:${String((e as Error)?.message ?? e)}`);
  }

  const ports = (input.ports ?? { events: { emit: () => {} } }) as HostPorts;
  const sourceStmt = `let __gate_source = cad.import_brep({ text: ${JSON.stringify(input.sourceBrepText)} });`;
  const sourceRes = await createRuntime(ports).execute(sourceStmt).catch((e: unknown) => ({
    failedAt: { callee: 'cad.import_brep', message: String((e as Error)?.message ?? e) },
  } as never));
  if (sourceRes.failedAt) {
    return failCertificate(base, `source-import-failed:${sourceRes.failedAt.callee}: ${sourceRes.failedAt.message}`);
  }
  const srcEntry = sourceRes.brepSolids?.get(asPartName('__gate_source'));
  if (!srcEntry) {
    return failCertificate(base, 'source-import-failed:no-brep-handle');
  }

  const script = `${input.candidateSource}\nlet __gate_candidate = ${candidateVar};`;
  const candRes = await createRuntime(ports).execute(script).catch((e: unknown) => ({
    failedAt: { callee: 'runtime.execute', message: String((e as Error)?.message ?? e) },
  } as never));
  if (candRes.failedAt) {
    return failCertificate(
      base,
      `candidate-execution-failed:${candRes.failedAt.callee}: ${candRes.failedAt.message}`,
      { truth: null },
    );
  }
  const candEntry = candRes.brepSolids?.get(asPartName('__gate_candidate'));
  if (!candEntry) {
    return failCertificate(base, 'candidate-no-brep-handle');
  }
  const kernel = candEntry.kernel as unknown as BrepEngineApi;
  const srcHandle = srcEntry.solid as unknown as BrepHandle;
  const candHandle = candEntry.solid as unknown as BrepHandle;

  let truth: GateMeasurement;
  let candidate: GateMeasurement;
  try {
    truth = measure(kernel, srcHandle);
    candidate = measure(kernel, candHandle);
  } catch (e) {
    return failCertificate(base, `measurement-failed:${String((e as Error)?.message ?? e)}`);
  }
  const channel = channelOf(truth, input.channel);
  const sensitive = sensitivityOf(kernel, candHandle);
  const sensitiveSrc = sensitivityOf(kernel, srcHandle);
  const mergedSensitive = {
    crossKernelSensitive: sensitive.crossKernelSensitive || sensitiveSrc.crossKernelSensitive,
    reasons: [...new Set([...sensitive.reasons, ...sensitiveSrc.reasons])].sort(),
  };
  const topologyEqual = COUNT_KEYS.every((k) => truth.counts[k] === candidate.counts[k]);

  let exactFastPath = false;
  try {
    exactFastPath = kernel.isSame(srcHandle, candHandle);
  } catch { exactFastPath = false; }
  if (!exactFastPath) {
    // 同一内核文本 BREP 恒等也可作为 exact 快路径（避免浮点测量噪声）。
    try {
      const a = kernel.toBREP?.(srcHandle);
      const b = kernel.toBREP?.(candHandle);
      if (a && b && a === b) exactFastPath = true;
    } catch { /* 非 occt 或导出失败走数值比较 */ }
  }

  let delta: EquivalenceDelta = {
    volume: null, area: 0, length: 0, size: null, center: null,
  };
  if (truth.bbox && candidate.bbox) {
    const tsize = [
      truth.bbox[3] - truth.bbox[0],
      truth.bbox[4] - truth.bbox[1],
      truth.bbox[5] - truth.bbox[2],
    ];
    const csize = [
      candidate.bbox[3] - candidate.bbox[0],
      candidate.bbox[4] - candidate.bbox[1],
      candidate.bbox[5] - candidate.bbox[2],
    ];
    const scale = Math.max(...tsize, 1e-9);
    const dSize: [number, number, number] = [
      Math.abs(tsize[0] - csize[0]) / scale,
      Math.abs(tsize[1] - csize[1]) / scale,
      Math.abs(tsize[2] - csize[2]) / scale,
    ];
    const dCenter: [number, number, number] = [
      Math.abs((truth.center?.[0] ?? 0) - (candidate.center?.[0] ?? 0)) / scale,
      Math.abs((truth.center?.[1] ?? 0) - (candidate.center?.[1] ?? 0)) / scale,
      Math.abs((truth.center?.[2] ?? 0) - (candidate.center?.[2] ?? 0)) / scale,
    ];
    const dVol = truth.volume !== null && candidate.volume !== null
      ? relDiff(truth.volume, candidate.volume)
      : null;
    delta = {
      volume: dVol,
      area: relDiff(truth.area, candidate.area),
      length: relDiff(truth.length, candidate.length),
      size: dSize,
      center: dCenter,
    };
  } else if (truth.bbox || candidate.bbox) {
    delta = { volume: null, area: 1, length: 1, size: null, center: null };
  }

  const baseOut = {
    ...base,
    channel,
    truth,
    candidate,
    delta,
    topologyEqual,
    sensitive: mergedSensitive,
    exactFastPath,
    sourceFingerprint: fingerprint(truth),
    candidateFingerprint: fingerprint(candidate),
  };

  if (input.rejectCrossKernelSensitive !== false && mergedSensitive.crossKernelSensitive) {
    return {
      schemaVersion: GATE_SCHEMA_VERSION,
      gateVersion: GATE_VERSION,
      ...baseOut,
      ok: false,
      verdict: 'FAIL',
      reason: `cross-kernel-sensitive:${mergedSensitive.reasons.join(',')}`,
    };
  }

  let pass = false;
  let reason = '';
  if (channel === 'empty') {
    const bothEmpty = COUNT_KEYS.every((k) => truth.counts[k] === 0 && candidate.counts[k] === 0);
    pass = bothEmpty;
    reason = bothEmpty ? '' : 'empty-channel-count-mismatch';
  } else if (channel === 'solid') {
    pass = truth.counts.solids === candidate.counts.solids
      && delta.volume !== null && delta.volume <= tolerance
      && delta.area <= tolerance
      && delta.size !== null && Math.max(...delta.size) <= tolerance
      && delta.center !== null && Math.max(...delta.center) <= tolerance;
    if (!pass) reason = `solid-delta-exceeds-tolerance:${JSON.stringify({ tolerance, ...delta })}`;
  } else if (channel === 'sketch2d') {
    pass = truth.counts.solids === 0 && candidate.counts.solids === 0
      && delta.length <= tolerance
      && delta.size !== null && Math.max(...delta.size) <= tolerance
      && delta.center !== null && Math.max(...delta.center) <= tolerance;
    if (!pass) reason = `sketch2d-delta-exceeds-tolerance:${JSON.stringify({ tolerance, ...delta })}`;
  } else {
    // surface / annotation：面积、长度、bbox/中心与拓扑计数都必须同核一致。
    pass = truth.counts.solids === candidate.counts.solids
      && topologyEqual
      && delta.area <= tolerance
      && delta.length <= tolerance
      && delta.size !== null && Math.max(...delta.size) <= tolerance
      && delta.center !== null && Math.max(...delta.center) <= tolerance;
    if (!pass) reason = `${channel}-delta-exceeds-tolerance:${JSON.stringify({ tolerance, topologyEqual, ...delta })}`;
  }
  if (exactFastPath && !mergedSensitive.crossKernelSensitive) {
    pass = true;
    reason = '';
  }
  return {
    schemaVersion: GATE_SCHEMA_VERSION,
    gateVersion: GATE_VERSION,
    ...baseOut,
    ok: pass,
    verdict: pass ? 'PASS' : 'FAIL',
    ...(pass ? {} : { reason }),
  };
}