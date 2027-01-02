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
import { hasTopLevelDeclarations, pruneSourceToVars } from './source-prune.js';
import { createRuntime } from '@faicad/faijs/cad-runtime/runtime';
import type { HostPorts } from '@faicad/faijs/cad-runtime/ports';
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';
import { asPartName } from '@faicad/faijs/identity';
import { createNodePorts } from '@faicad/faijs/node';
import { brepOf } from '@faicad/faijs/shape';
import type { BrepEngineApi, BrepHandle } from '@faicad/faijs/brep/engine/primitives';
import type { BrepNurbsSurfaceData, BrepVec3 } from '@faicad/faijs/brep/engine/types';
import {
  buildOrdinalSequenceWitnessFromHandles,
  type OrdinalSequenceWitnessResult,
  type SubshapeWitnessKernel,
} from './subshape-witness.js';

export const GATE_VERSION = 'equivalence-gate/2';
export const GATE_TOLERANCE = 1e-8;
export const GATE_SCHEMA_VERSION = 1;
/**
 * P3（plans/2026-12-29-p1-5-surface-filling-blockers.md §5.3）:
 * 跨内核敏感曲面的结构化几何恒等见证（structural-witness）参数。
 * - NURBS 控制点/权值/节点载荷比较的归一化容差（诊断 + 快路径证据）；
 * - 双向表面采样 / 顶点贴面的相对容差（与 FreeCAD v2 `geomIdentitySurf` 的
 *   `1e-6 * scale` 同口径，不是放宽 judge，而是 freecad-free 的同核结构证据）；
 * - 面配对（曲面类型 + GProp 面积 + 质心）的容差（与 v2 `_pair_faces` 同口径）；
 * - bbox size/center 的相对容差（与 v2 geo_gates 的 1e-5 同口径）。
 */
export const GATE_WITNESS_REL_TOL = 1e-12;
export const GATE_WITNESS_SAMPLE_REL_TOL = 1e-6;
export const GATE_WITNESS_PAIR_AREA_REL_TOL = 1e-3;
export const GATE_WITNESS_PAIR_COM_REL_TOL = 1e-4;
export const GATE_WITNESS_BBOX_REL_TOL = 1e-5;
/**
 * W4：含未裁剪敏感面（B-spline 控制凸包）时，松 bbox 仅是控制点外扩而非几何紧界。
 * 旋转坐标系下 V1 读入 vs V3 读回的控制凸包/容差外扩可差 ~5.6e-3 相对量
 * （016 Body028：dVol=1.5e-9、dCOM=1.5e-10、面签名面积差 3.5e-8，而
 * dBBox=5.6e-3），真实几何由后续面配对 + 双向表面采样 + 写出可逆性裁决。
 * 因此此档仅作宏观合理性检查，不放宽 GATE_TOLERANCE，也不替代结构化见证。
 */
export const GATE_WITNESS_BBOX_REL_TOL_UNTRIMMED = 2e-2;
export const GATE_WITNESS_SAMPLE_GRID = 8;
export const GATE_WITNESS_VERTEX_CAP = 400;

/**
 * 跨内核敏感对象的判定策略：
 * - `reject`（默认，归因前 fail-closed 保底）：测量前直接 FAIL 回退 L3′；
 * - `structural-witness`：只对按 translator reason 白名单（见
 *   {@link crossKernelPolicyForReason}）启用的对象生效，用结构化几何恒等证据
 *   （一对一配对 + 顶点贴面 + 双向表面采样 + 写出可逆性 + bbox 门）替代聚合标量。
 */
export type CrossKernelPolicy = 'reject' | 'structural-witness';

/**
 * 启用 `structural-witness` 的唯一入口：按 translator reason 白名单，
 * **禁止**按样本文件名或单样本特判。目前在册：
 * - `filling-fillSurface`（P2 `Surface::Filling`）；
 * - `shapebinder-*` / `subshapebinder-*`（P1-6 Binder 子形状/多成员/整对象 clone）；
 * - `structural`（W4：`PartDesign::Body` 等结构对象的根终端——其发射体是成员
 *   特征链的聚合，跨内核敏感曲面（B-spline 等）使 Solid 聚合标量门在测量前
 *   直接拒；改为由结构化几何恒等见证裁决，见 `evaluateStructuralWitnessOf`）；
 * - `compound-filter-*`（W6：CompoundFilter 只做 Base 子件选择，不造新几何；
 *   子件自身可能含 B-spline 面，标量门无法证其恒等，改由结构化几何恒等见证裁决）。
 * 归因成立前默认 `'reject'` 不变。
 */
export function crossKernelPolicyForReason(reason: string | undefined): CrossKernelPolicy {
  if (
    typeof reason === 'string'
    && (
      reason === 'structural'
      || reason.startsWith('filling-fillSurface')
      || reason.startsWith('shapebinder-')
      || reason.startsWith('subshapebinder-')
      || reason.startsWith('compound-filter-')
    )
  ) return 'structural-witness';
  return 'reject';
}

/** structural-witness 判据的结构化见证（写入证书 `crossKernelWitness`）。 */
export interface CrossKernelWitness {
  policy: 'structural-witness';
  ok: boolean;
  /** 失败时的具体子判据（`witness` 前缀由 reason 统一加）。 */
  reason: string;
  /** 配对尺度 = 源 bbox 最大边长（与 v2 `scale` 同义）。 */
  scale: number;
  faces: {
    truth: number;
    candidate: number;
    unmatched: number;
    maxAreaRel: number;
    maxComDist: number;
  };
  vertices: {
    truth: number;
    candidate: number;
    maxTruthToCandidate: number;
    maxCandidateToTruth: number;
  };
  surfaceSample: {
    grid: number;
    maxTruthToCandidate: number;
    maxCandidateToTruth: number;
  };
  bbox: {
    maxSizeRel: number;
    maxCenterRel: number;
    untrimmedSensitiveFaces: number;
  };
  writerRoundtrip: {
    source: boolean;
    candidate: boolean;
  };
  /**
   * 成对敏感面的 NURBS 载荷（degree/poles/weights/knots/multiplicities）是否
   * 逐项在 {@link GATE_WITNESS_REL_TOL} 内相等。`null` 表示数据不可读/非
   * NURBS 面；`false` 本身不作为否决量（同一几何可有不同参数化/节点切分，
   * 见 §1.3 接缝相位实证），否决由采样距离等几何证据裁决。
   */
  nurbsDataEqual: boolean | null;
}
/**
 * Face-signature scan cap (P3-1). `surfaceType`/`getSurfaceArea` per face is
 * more expensive than the aggregate invariants, so very large faces sets are
 * sampled; a truncated signature is marked and cannot be used as a pass guard
 * (it stays diagnostic evidence).
 */
export const GATE_FACE_SCAN_CAP = 512;

export type GateChannel = 'solid' | 'surface' | 'sketch2d' | 'annotation' | 'empty';

/**
 * 面签名（P3-1）：按曲面类型聚合的面证据。**按类型的面积和**在布尔导致的面
 * 切分下是不变量（实证：0280 truth 61 面 / 候选 107 面，plane 面积和逐位相同），
 * 而精确面数/面列表不是；因此 `facesByKind` 只作诊断，`areaByKind` 才是可比的
 * 证据通道。`truncated` 表示扫描触到 {@link GATE_FACE_SCAN_CAP}、类型集合可能不完整。
 */
export interface FaceSignature {
  /** surface kind → summed face area. */
  areaByKind: Record<string, number>;
  /** surface kind → face count (diagnostic only; splits change it). */
  facesByKind: Record<string, number>;
  truncated: boolean;
}

/** 两侧面签名的比较结论（写入证书 delta，供审计与后续是否升为判据校准）。 */
export interface FaceSignatureDelta {
  /** 曲面类型集合是否完全一致（任一侧 truncated 时为 null）。 */
  kindSetsEqual: boolean | null;
  /** 同类型面积和的最大相对差（类型集合不同或 truncated 时为 null）。 */
  maxAreaRel: number | null;
  /** 因 truncated 而未参与比较。 */
  skipped: boolean;
}

export interface GateMeasurement {
  volume: number | null;
  area: number;
  length: number;
  bbox: [number, number, number, number, number, number] | null;
  /** bbox midpoint (cheap positional anchor, not the mass center). */
  center: [number, number, number] | null;
  /** true center of mass (GProp); null when the shape has no volume mass (0 solids). */
  com: [number, number, number] | null;
  counts: Record<'solids' | 'shells' | 'faces' | 'wires' | 'edges' | 'vertices', number>;
  /** 面签名（按曲面类型聚合）；空形状为零映射。 */
  faceSignature: FaceSignature;
}

export interface EquivalenceDelta {
  volume: number | null;
  area: number;
  length: number;
  size: [number, number, number] | null;
  /** bbox-center offset / scale. */
  center: [number, number, number] | null;
  /** center-of-mass offset / scale (only for volume-bearing shapes). */
  com: [number, number, number] | null;
  /**
   * 面签名比较（P3-1）：solid 通道用**曲面类型集合**作附加判据（不一致 → FAIL
   * 回退 L3′）；`maxAreaRel`/`facesByKind` 为诊断记录，不单独设容差门。
   */
  faceSignature?: FaceSignatureDelta;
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
  /** P3：本次判定采用的跨内核策略（缺省 reject）。 */
  crossKernelPolicy?: CrossKernelPolicy;
  /** P3：`structural-witness` 策略下的结构化几何恒等见证。 */
  crossKernelWitness?: CrossKernelWitness;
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
  /** P3：跨内核策略（默认 `'reject'`；按 translator reason 白名单启用见 {@link crossKernelPolicyForReason}）。 */
  crossKernelPolicy?: CrossKernelPolicy;
  translatorVersion?: string;
  /** 可选宿主端口（例如测试/转换器注入 assets/events）。 */
  ports?: HostPorts;
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

const COUNT_KEYS = ['solids', 'shells', 'faces', 'wires', 'edges', 'vertices'] as const;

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

/**
 * 面签名扫描：遍历面（上限 {@link GATE_FACE_SCAN_CAP}），按 `surfaceType` 聚合
 * 面积与计数。单面失败只跳过该面（不抛），整体无面时为空签名。
 */
export function faceSignatureOf(kernel: BrepEngineApi, handle: BrepHandle): FaceSignature {
  const areaByKind: Record<string, number> = {};
  const facesByKind: Record<string, number> = {};
  let truncated = false;
  try {
    const faces = kernel.getSubShapes(handle, 'face');
    truncated = faces.length > GATE_FACE_SCAN_CAP;
    for (const f of faces.slice(0, GATE_FACE_SCAN_CAP)) {
      let kind = '';
      try { kind = String(kernel.surfaceType(f)); } catch { continue; }
      if (!kind) continue;
      let area = 0;
      try { area = kernel.getSurfaceArea(f); } catch { area = 0; }
      areaByKind[kind] = (areaByKind[kind] ?? 0) + area;
      facesByKind[kind] = (facesByKind[kind] ?? 0) + 1;
    }
  } catch { /* 无面形状 */ }
  return { areaByKind, facesByKind, truncated };
}

/** 比较两侧面签名：类型集合相等 + 同类型面积和相对差。 */
export function compareFaceSignatures(truth: FaceSignature, candidate: FaceSignature): FaceSignatureDelta {
  if (truth.truncated || candidate.truncated) {
    return { kindSetsEqual: null, maxAreaRel: null, skipped: true };
  }
  const tKinds = Object.keys(truth.areaByKind).sort();
  const cKinds = Object.keys(candidate.areaByKind).sort();
  const sameKinds =
    tKinds.length === cKinds.length && tKinds.every((k, i) => k === cKinds[i]);
  if (!sameKinds) return { kindSetsEqual: false, maxAreaRel: null, skipped: false };
  let maxAreaRel = 0;
  for (const k of tKinds) {
    maxAreaRel = Math.max(maxAreaRel, relDiff(truth.areaByKind[k]!, candidate.areaByKind[k]!));
  }
  return { kindSetsEqual: true, maxAreaRel, skipped: false };
}

function measure(kernel: BrepEngineApi, handle: BrepHandle): GateMeasurement {
  const tr = !!process.env.FAIJS_GATE_TRACE;
  const tm = Date.now();
  const counts = countsOf(kernel, handle);
  let bbox: GateMeasurement['bbox'] = null;
  try {
    const b = kernel.getBoundingBox(handle, false);
    bbox = [b.xmin, b.ymin, b.zmin, b.xmax, b.ymax, b.zmax];
  } catch { /* 空/退化形状无 bbox */ }
  let volume: number | null = null;
  let com: GateMeasurement['com'] = null;
  if (counts.solids > 0) {
    try { volume = kernel.getVolume(handle); } catch { volume = null; }
    try {
      const c = kernel.getCenterOfMass(handle);
      com = [c.x, c.y, c.z];
    } catch { com = null; }
  }
  const tVol = Date.now();
  let area: number;
  try { area = kernel.getSurfaceArea(handle); } catch { area = 0; }
  const tArea = Date.now();
  let length: number;
  try { length = kernel.getLength(handle); } catch { length = 0; }
  const tLen = Date.now();
  const center: GateMeasurement['center'] = bbox
    ? [(bbox[0] + bbox[3]) / 2, (bbox[1] + bbox[4]) / 2, (bbox[2] + bbox[5]) / 2]
    : null;
  const faceSignature = faceSignatureOf(kernel, handle);
  const tSig = Date.now();
  if (tr) console.error(`[gate-trace] measure faces=${counts.faces} solids=${counts.solids} volCom=${tVol - tm} area=${tArea - tVol} len=${tLen - tArea} sig=${tSig - tLen} total=${tSig - tm}`);
  return { volume, area, length, bbox, center, com, counts, faceSignature };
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
  return evaluateHandlePair({
    kernel,
    srcHandle,
    candHandle,
    sourceBrepSha256,
    tolerance,
    channel: input.channel,
    rejectCrossKernelSensitive: input.rejectCrossKernelSensitive,
    crossKernelPolicy: input.crossKernelPolicy,
    translatorVersion: input.translatorVersion,
  });
}

export type VirtualAssets =
  | ReadonlyMap<string, Uint8Array>
  | Readonly<Record<string, Uint8Array>>;

export interface ExecuteGeneratedProductInput {
  mainSource: string;
  /** Extra modules keyed by POSIX project-relative path (e.g. `model/Body.faijs`). */
  modules: readonly { path: string; code: string }[];
  assets?: VirtualAssets;
  entryKey?: string;
}

export interface GeneratedProductExecution {
  failed?: string;
  outputs?: Map<string, unknown>;
}

function assetBytes(assets: VirtualAssets | undefined, key: string): Uint8Array | undefined {
  if (!assets) return undefined;
  const get = (k: string): Uint8Array | undefined =>
    assets instanceof Map ? assets.get(k) : (assets as Readonly<Record<string, Uint8Array>>)[k];
  const candidates = [
    key,
    `assets/${key}`,
    `${key}.brp`,
    `assets/${key}.brp`,
    key.replace(/^assets\//, ''),
    key.split('/').pop() ?? key,
  ];
  for (const k of candidates) {
    const v = get(k);
    if (v !== undefined) return v;
  }
  // match an entry whose basename equals the requested key
  const wanted = new Set(candidates);
  const entries: [string, Uint8Array][] = assets instanceof Map
    ? [...assets.entries()]
    : Object.entries(assets as Record<string, Uint8Array>);
  for (const [k, v] of entries) {
    if (wanted.has(k) || wanted.has(k.split('/').pop() ?? k)) return v;
  }
  return undefined;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

/**
 * Execute a generated faijs product (main + modules + in-memory assets) on the
 * published faijs/occt-wasm runtime. Used by the conversion-time root gate.
 */
export async function executeGeneratedProduct(
  input: ExecuteGeneratedProductInput,
): Promise<GeneratedProductExecution> {
  try {
    await initOcctWasm();
  } catch (e) {
    return { failed: `kernel-init-failed:${String((e as Error)?.message ?? e)}` };
  }
  const entryKey = input.entryKey ?? 'model/main.faijs';
  const files = new Map<string, string>();
  files.set(entryKey, input.mainSource);
  for (const m of input.modules) files.set(m.path.replace(/^\.\//, ''), m.code);
  const basePorts = createNodePorts();
  const ports = {
    ...basePorts,
    assets: {
      resolveByKey: async (key: string) => {
        const bytes = assetBytes(input.assets, key);
        if (bytes === undefined) throw new Error(`gate virtual asset not found: ${key}`);
        return { bytes: toArrayBuffer(bytes) };
      },
      resolveFile: async () => { throw new Error('gate virtual asset resolver: resolveFile unavailable'); },
      resolveUrl: async () => { throw new Error('gate virtual asset resolver: resolveUrl unavailable'); },
    },
    projectLoader: {
      listModules: () => [...files.keys()],
      readSource: async (key: string) => {
        const code = files.get(key);
        if (code === undefined) throw new Error(`gate virtual module not found: ${key}`);
        return code;
      },
    },
  } as unknown as HostPorts;
  try {
    // N9 performance: the equivalence gate only compares BREP geometry, never
    // display meshes. Eager tessellation re-meshes every intermediate BREP op
    // output (empirical: qq/电磁线圈 Body001 has 49 PolarPattern `cad.place`
    // copies of a bspline pipe; eager meshes each copy ≈1.05s → gate execute
    // alone >100s). Deferring tessellation keeps identical BREP handles and
    // lets the runtime materialize only visible terminals.
    const runtime = createRuntime(ports, {}, { tessellationTiming: 'defer' });
    // N10 performance: the gate consumes only BREP handles (`res.outputs` /
    // `brepOf` / `evaluateHandlePair`), never display meshes. Skipping the
    // final deferred display-tessellation pass is deterministic and removes
    // pure display work from every conversion-time gate (slow certify roots).
    (runtime as unknown as { materializeDeferredTessellations: () => void })
      .materializeDeferredTessellations = () => {};
    const res = await runtime.execute(
      input.mainSource,
      { entryKey, topology: 'off' } as never,
    );
    if (res.failedAt) {
      return { failed: `runtime-execution-failed:${res.failedAt.callee}: ${res.failedAt.message}` };
    }
    return { outputs: res.outputs as Map<string, unknown> };
  } catch (e) {
    return { failed: `runtime-execution-failed:${String((e as Error)?.message ?? e)}` };
  }
}

export interface GeneratedProductGateSource {
  /** Source object name (diagnostic only). */
  name: string;
  /** Runtime output variable name in the generated product. */
  variable: string;
  sourceBrepText: string;
  channel?: GateChannel;
  /** P3：该目标的跨内核策略（缺省继承输入级策略，再缺省 `'reject'`）。 */
  crossKernelPolicy?: CrossKernelPolicy;
  /** S1b: 该目标是 Fillet/Chamfer/Surface::Filling 的参数化子元素锚点 ⇒
   *  证书 PASS 后追加「候选 vs 源 .brp 全序列子形状签名」序号见证。 */
  ordinalWitness?: boolean;
}

export interface GeneratedProductGateResult {
  name: string;
  variable: string;
  certificate?: EquivalenceCertificate;
  error?: string;
  /** S1b: only present when the source requested `ordinalWitness` and cert passed. */
  ordinalWitness?: OrdinalSequenceWitnessResult;
}

export interface CertifyGeneratedProductInput extends ExecuteGeneratedProductInput {
  sources: readonly GeneratedProductGateSource[];
  tolerance?: number;
  rejectCrossKernelSensitive?: boolean;
  /** P3：输入级跨内核策略（逐目标 `crossKernelPolicy` 优先）。 */
  crossKernelPolicy?: CrossKernelPolicy;
  translatorVersion?: string;
}

/**
 * Execute the generated product once and produce one equivalence certificate per
 * requested root output against its source `.brp` text, all on the same
 * occt-wasm kernel.
 */
export async function certifyGeneratedProduct(
  input: CertifyGeneratedProductInput,
): Promise<{ runtimeError?: string; results: GeneratedProductGateResult[] }> {
  // N10 performance: certification only reads each target's BREP handle, so
  // execute the static dependency closure of the requested target variables
  // rather than unrelated frozen L3′ imports / group compounds. The target
  // handles are identical; huge unrelated assets (library/050/051: 7×620KB
  // Thickness/Clone BREPs) are no longer parsed on every gate pass. Only prune
  // when every target is a top-level single-line declaration in main; module-
  // hosted targets keep the original full execution.
  let gateMainSource = input.mainSource;
  const targetVars = input.sources.map((s) => s.variable);
  if (targetVars.length > 0 && hasTopLevelDeclarations(gateMainSource, targetVars)) {
    const pruned = pruneSourceToVars(gateMainSource, new Set(targetVars));
    if (pruned !== null) gateMainSource = pruned;
  }
  const gateTrace = !!process.env.FAIJS_GATE_TRACE;
  const tExec0 = Date.now();
  const exec = await executeGeneratedProduct({ ...input, mainSource: gateMainSource });
  if (gateTrace) {
    console.error(`[gate-trace] exec pruned=${gateMainSource !== input.mainSource} mainLen=${gateMainSource.length}/${input.mainSource.length} modules=${input.modules.length} targets=${input.sources.length} ms=${Date.now() - tExec0} failed=${exec.failed ?? ''}`);
  }
  if (exec.failed || !exec.outputs) {
    const runtimeError = exec.failed ?? 'runtime-no-outputs';
    return {
      runtimeError,
      results: input.sources.map((s) => ({ name: s.name, variable: s.variable, error: runtimeError })),
    };
  }
  const tolerance = input.tolerance ?? GATE_TOLERANCE;
  let kernel: BrepEngineApi;
  try {
    kernel = (await initOcctWasm()) as unknown as BrepEngineApi;
  } catch (e) {
    const runtimeError = `kernel-init-failed:${String((e as Error)?.message ?? e)}`;
    return {
      runtimeError,
      results: input.sources.map((s) => ({ name: s.name, variable: s.variable, error: runtimeError })),
    };
  }
  const results: GeneratedProductGateResult[] = [];
  for (const s of input.sources) {
    const sourceBrepSha256 = sha256(s.sourceBrepText ?? '');
    const base = {
      sourceBrepSha256,
      channel: s.channel ?? 'solid',
      tolerance,
      translatorVersion: input.translatorVersion,
    };
    const shape = exec.outputs.get(asPartName(s.variable));
    if (!shape) {
      results.push({
        name: s.name,
        variable: s.variable,
        certificate: failCertificate(base, `no-output:${s.variable}`),
        error: `no-output:${s.variable}`,
      });
      continue;
    }
    const candHandle = brepOf(shape as never) as unknown as BrepHandle | undefined;
    if (!candHandle) {
      results.push({
        name: s.name,
        variable: s.variable,
        certificate: failCertificate(base, `candidate-no-brep-handle:${s.variable}`),
        error: `candidate-no-brep-handle:${s.variable}`,
      });
      continue;
    }
    let srcHandle: BrepHandle;
    try {
      const fromBrep = (kernel as unknown as { fromBREP(data: string): BrepHandle }).fromBREP;
      if (typeof fromBrep !== 'function') throw new Error('kernel.fromBREP unavailable');
      srcHandle = fromBrep.call(kernel, s.sourceBrepText);
    } catch (e) {
      results.push({
        name: s.name,
        variable: s.variable,
        certificate: failCertificate(base, `source-import-failed:${String((e as Error)?.message ?? e)}`),
        error: 'source-import-failed',
      });
      continue;
    }
    try {
      const tPair0 = Date.now();
      const certificate = evaluateHandlePair({
        kernel,
        srcHandle,
        candHandle,
        sourceBrepSha256,
        tolerance,
        channel: s.channel,
        rejectCrossKernelSensitive: input.rejectCrossKernelSensitive,
        crossKernelPolicy: s.crossKernelPolicy ?? input.crossKernelPolicy,
        translatorVersion: input.translatorVersion,
      });
      if (gateTrace) {
        console.error(`[gate-trace] cert ${s.name} ok=${certificate.ok} reason=${String(certificate.reason ?? '').slice(0, 1200)} ms=${Date.now() - tPair0} srcLen=${s.sourceBrepText.length}`);
      }
      // S1b: 仅在证书 PASS 后提取全序列子形状签名见证（失败对象会被冻结 L3′，
      // 见证无意义）。容差沿用 GATE_TOLERANCE（同核严格齐）。源/候选句柄都是本函数
      // 已持有的，不重新解析也不额外释放。
      let ordinalWitness: OrdinalSequenceWitnessResult | undefined;
      if (s.ordinalWitness && certificate.ok) {
        ordinalWitness = buildOrdinalSequenceWitnessFromHandles(
          kernel as unknown as SubshapeWitnessKernel,
          srcHandle,
          candHandle,
          GATE_TOLERANCE,
        );
        if (gateTrace) {
          console.error(`[gate-trace] ordinalWitness ${s.name} ok=${ordinalWitness.ok} reason=${ordinalWitness.ok ? '' : ordinalWitness.reason}`);
        }
      }
      results.push({
        name: s.name,
        variable: s.variable,
        certificate,
        ...(ordinalWitness ? { ordinalWitness } : {}),
      });
    } finally {
      try { kernel.release(srcHandle); } catch { /* 源句柄释放失败不影响证书 */ }
    }
  }
  return { results };
}

interface HandlePairGateInput {
  kernel: BrepEngineApi;
  srcHandle: BrepHandle;
  candHandle: BrepHandle;
  sourceBrepSha256: string;
  tolerance: number;
  channel?: GateChannel;
  rejectCrossKernelSensitive?: boolean;
  crossKernelPolicy?: CrossKernelPolicy;
  translatorVersion?: string;
}

type WitnessKernel = BrepEngineApi & {
  projectPointOnFace?: (face: BrepHandle, point: BrepVec3) => BrepVec3;
  fromBREP?: (data: string) => BrepHandle;
  classifyPointOnFace?: (face: BrepHandle, u: number, v: number) => string;
  /** occt-wasm 5.33+：BRep_Tool::Degenerated 精确标记（球/锥极点退化边）。 */
  isDegenerate?: (edge: BrepHandle) => boolean;
};

function isSensitiveSurfaceType(typ: string): boolean {
  return /bspline|nurbs|bezier|interpolation|offset/i.test(typ);
}

function vecDist(a: BrepVec3, b: BrepVec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function safeSubShapes(kernel: BrepEngineApi, handle: BrepHandle, kind: 'face' | 'vertex'): BrepHandle[] {
  try {
    return kernel.getSubShapes(handle, kind);
  } catch {
    return [];
  }
}

function pointToFaceDist(kernel: WitnessKernel, face: BrepHandle, p: BrepVec3): number | null {
  const proj = kernel.projectPointOnFace;
  if (typeof proj !== 'function') return null;
  try {
    const q = proj.call(kernel, face, p);
    if (!q || !Number.isFinite(q.x) || !Number.isFinite(q.y) || !Number.isFinite(q.z)) return null;
    return vecDist(p, q);
  } catch {
    return null;
  }
}

/**
 * P3-1 性能（library2/068 根 gate 超时）：点→面集最近距离的精确剪枝。
 *
 * 顶点贴面循环是 O(V×F) 次 `projectPointOnFace`；多实体 compound（33 目标里
 * 的根 Compound：数千面 × 数千顶点）会把单次证书拖到分钟级。面的 AABB 是面
 * 的保守外包（face ⊆ box），点到 AABB 的距离是点到该面的真实距离下界：若下界
 * 已 ≥ 当前最优 best，该面不可能改进 best，跳过不改变最小值。数值结果与逐面
 * 穷举完全一致（best ≤ 1e-15 早停也保留）。
 */
interface FaceAabb {
  xmin: number; ymin: number; zmin: number; xmax: number; ymax: number; zmax: number;
}

function faceAabbsOf(kernel: BrepEngineApi, faces: readonly BrepHandle[]): (FaceAabb | null)[] {
  return faces.map((f) => {
    try {
      const b = kernel.getBoundingBox(f, false);
      const v = [b.xmin, b.ymin, b.zmin, b.xmax, b.ymax, b.zmax];
      if (!v.every((x) => Number.isFinite(x))) return null;
      return { xmin: b.xmin, ymin: b.ymin, zmin: b.zmin, xmax: b.xmax, ymax: b.ymax, zmax: b.zmax };
    } catch {
      return null;
    }
  });
}

function aabbLowerBoundDist(b: FaceAabb | null, p: BrepVec3): number {
  if (!b) return 0; // 无 AABB 时退化为不剪枝
  const dx = p.x < b.xmin ? b.xmin - p.x : p.x > b.xmax ? p.x - b.xmax : 0;
  const dy = p.y < b.ymin ? b.ymin - p.y : p.y > b.ymax ? p.y - b.ymax : 0;
  const dz = p.z < b.zmin ? b.zmin - p.z : p.z > b.zmax ? p.z - b.zmax : 0;
  return Math.hypot(dx, dy, dz);
}

function pointToFacesDistPruned(
  kernel: WitnessKernel,
  faces: readonly BrepHandle[],
  boxes: readonly (FaceAabb | null)[],
  p: BrepVec3,
): number | null {
  let best: number | null = null;
  for (let i = 0; i < faces.length; i++) {
    if (best !== null && aabbLowerBoundDist(boxes[i] ?? null, p) >= best) continue;
    const d = pointToFaceDist(kernel, faces[i]!, p);
    if (d === null) continue;
    if (best === null || d < best) best = d;
    if (best <= 1e-15) break;
  }
  return best;
}

/**
 * `fromFace` 的参数域 (grid+1)^2 均匀采样（含边界），每点到 `toFace` 表面的距离取最坏值。
 * 与 FreeCAD v2 `_surface_sample_dist` 同口径（独立于 GProp 积分的表面恒等证据）。
 *
 * W4（library2/015 Body019）：跨类型配对（平面 vs 几何等价的 bspline 面）时，
 * bspline 面的 `uvBounds` 是底层曲面片参数域，可能大于裁剪后的面区域；把裁剪域
 * 外的 UV 采样点也投影到对侧**裁剪面**会得到无意义的大距离而误拒同一几何面。
 * 内核提供 `classifyPointOnFace` 时只采样落在本面裁剪域内（`in`/`on`）的网格点
 * （面内点集恒等才是判据）；缺该能力时退回全参数域采样（保守，只多不会少）。
 */
function surfaceSampleMaxDist(
  kernel: BrepEngineApi,
  fromFace: BrepHandle,
  toFace: BrepHandle,
  grid: number,
): number | null {
  const wk = kernel as WitnessKernel;
  let b: { uMin: number; uMax: number; vMin: number; vMax: number };
  try {
    b = kernel.uvBounds(fromFace);
  } catch {
    return null;
  }
  const classify = typeof wk.classifyPointOnFace === 'function'
    ? (u: number, v: number): boolean => {
        try {
          const c = wk.classifyPointOnFace!(fromFace, u, v);
          return c === 'in' || c === 'on';
        } catch {
          return true;
        }
      }
    : () => true;
  let worst = 0;
  let sampled = 0;
  for (let i = 0; i <= grid; i++) {
    for (let j = 0; j <= grid; j++) {
      const u = b.uMin + ((b.uMax - b.uMin) * i) / grid;
      const v = b.vMin + ((b.vMax - b.vMin) * j) / grid;
      if (!classify(u, v)) continue;
      let p: BrepVec3;
      try {
        p = kernel.pointOnSurface(fromFace, u, v);
      } catch {
        continue;
      }
      const d = pointToFaceDist(wk, toFace, p);
      if (d === null) return null;
      sampled++;
      if (d > worst) worst = d;
    }
  }
  return sampled > 0 ? worst : null;
}

interface WitnessFacePair {
  truth: BrepHandle;
  candidate: BrepHandle;
  areaRel: number;
  comDist: number;
}

/**
 * 一对一贪心面配对：同曲面类型 + GProp 面积相对差 ≤ tol + 质心距离 ≤ tol*scale。
 *
 * W4（library2/015 Body019）：同一张平面在源保存态是解析 `plane`，候选参数化
 * 链（Groove/Revolution 布尔后的面）是几何等价的 `bspline` 面——面积与质心
 * 逐位一致，只有类型标签不同。先按同类型配一轮，剩余面再允许跨类型按面积/
 * 质心配一轮；跨类型配对只是候选，随后 `evaluateStructuralWitnessOf` 的双向
 * 表面采样（1e-6*scale）与写出可逆性判据仍逐对验证两面是同一几何面，超差即
 * FAIL（fail-closed），不会因类型放宽而放行异几何面。
 */
function pairWitnessFaces(
  kernel: BrepEngineApi,
  truthFaces: readonly BrepHandle[],
  candFaces: readonly BrepHandle[],
  scale: number,
): { pairs: WitnessFacePair[]; unmatched: number; maxAreaRel: number; maxComDist: number } {
  const describe = (f: BrepHandle) => {
    let type: string;
    let area: number;
    let com: BrepVec3 | null = null;
    try { type = String(kernel.surfaceType(f)); } catch { type = ''; }
    try { area = kernel.getSurfaceArea(f); } catch { area = Number.NaN; }
    try {
      // BrepEngineApi 适配层用 surfaceCenterOfMass；convert.ts 直连的
      // occt-wasm L1 kernel 方法名是 getSurfaceCenterOfMass（与
      // subshape-witness.ts 的双名兼容一致）。缺任一名时保守视为不可用。
      const k = kernel as BrepEngineApi & { getSurfaceCenterOfMass?: (face: BrepHandle) => BrepVec3 };
      const comOf = typeof k.surfaceCenterOfMass === 'function'
        ? k.surfaceCenterOfMass.bind(k)
        : typeof k.getSurfaceCenterOfMass === 'function'
          ? k.getSurfaceCenterOfMass.bind(k)
          : undefined;
      const c = comOf?.(f);
      if (c && Number.isFinite(c.x) && Number.isFinite(c.y) && Number.isFinite(c.z)) com = c;
    } catch { com = null; }
    return { f, type, area, com, used: false };
  };
  const truth = truthFaces.map(describe);
  const cand = candFaces.map(describe);
  const pairs: WitnessFacePair[] = [];
  let maxAreaRel = 0;
  let maxComDist = 0;
  const pairPass = (crossType: boolean): void => {
    for (const t of truth) {
      if (t.used) continue;
      let best = -1;
      let bestScore = Number.POSITIVE_INFINITY;
      let bestAr = 0;
      let bestCd = 0;
      if (t.type && t.com && Number.isFinite(t.area)) {
        for (let i = 0; i < cand.length; i++) {
          const c = cand[i]!;
          if (c.used || !c.com || !Number.isFinite(c.area)) continue;
          if (crossType ? c.type === t.type : c.type !== t.type) continue;
          const ar = Math.abs(c.area - t.area) / Math.max(Math.abs(t.area), 1e-12);
          const cd = vecDist(c.com, t.com);
          if (ar <= GATE_WITNESS_PAIR_AREA_REL_TOL && cd <= GATE_WITNESS_PAIR_COM_REL_TOL * scale) {
            const score = ar + cd / scale;
            if (score < bestScore) {
              bestScore = score;
              best = i;
              bestAr = ar;
              bestCd = cd;
            }
          }
        }
      }
      if (best < 0) continue;
      t.used = true;
      cand[best]!.used = true;
      pairs.push({ truth: t.f, candidate: cand[best]!.f, areaRel: bestAr, comDist: bestCd });
      maxAreaRel = Math.max(maxAreaRel, bestAr);
      maxComDist = Math.max(maxComDist, bestCd);
    }
  };
  pairPass(false);
  pairPass(true);
  return { pairs, unmatched: truth.length - pairs.length, maxAreaRel, maxComDist };
}

function nurbsPayloadOf(kernel: BrepEngineApi, face: BrepHandle): BrepNurbsSurfaceData | null {
  if (typeof kernel.surfaceData !== 'function') return null;
  let sd: unknown;
  try {
    sd = kernel.surfaceData(face);
  } catch {
    return null;
  }
  const bs = (sd as { bspline?: BrepNurbsSurfaceData } | undefined)?.bspline;
  if (!bs || !Number.isFinite(bs.degreeU) || !Number.isFinite(bs.degreeV)) return null;
  if (!Array.isArray(bs.knotsU) || !Array.isArray(bs.knotsV) || !Array.isArray(bs.poles)) return null;
  return bs;
}

function arrEqualRel(a: readonly number[], b: readonly number[], scale: number): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!;
    const y = b[i]!;
    if (Math.abs(x - y) > GATE_WITNESS_REL_TOL * Math.max(Math.abs(x), Math.abs(y), scale)) return false;
  }
  return true;
}

function nurbsPayloadEqual(a: BrepNurbsSurfaceData, b: BrepNurbsSurfaceData, scale: number): boolean {
  if (a.degreeU !== b.degreeU || a.degreeV !== b.degreeV) return false;
  if (a.periodicU !== b.periodicU || a.periodicV !== b.periodicV) return false;
  if (!arrEqualRel(a.knotsU, b.knotsU, 1) || !arrEqualRel(a.knotsV, b.knotsV, 1)) return false;
  if (!arrEqualRel(a.multiplicitiesU, b.multiplicitiesU, 1)) return false;
  if (!arrEqualRel(a.multiplicitiesV, b.multiplicitiesV, 1)) return false;
  if (a.poles.length !== b.poles.length) return false;
  for (let i = 0; i < a.poles.length; i++) {
    const pa = a.poles[i]!;
    const pb = b.poles[i]!;
    if (!Array.isArray(pa) || !Array.isArray(pb) || pa.length !== pb.length) return false;
    for (let j = 0; j < pa.length; j++) {
      const x = pa[j]!;
      const y = pb[j]!;
      if (Math.abs(x.x - y.x) > GATE_WITNESS_REL_TOL * Math.max(Math.abs(x.x), Math.abs(y.x), scale)) return false;
      if (Math.abs(x.y - y.y) > GATE_WITNESS_REL_TOL * Math.max(Math.abs(x.y), Math.abs(y.y), scale)) return false;
      if (Math.abs(x.z - y.z) > GATE_WITNESS_REL_TOL * Math.max(Math.abs(x.z), Math.abs(y.z), scale)) return false;
    }
  }
  const wa = a.weights;
  const wb = b.weights;
  if ((wa === undefined) !== (wb === undefined)) return false;
  if (wa && wb) {
    if (wa.length !== wb.length) return false;
    for (let i = 0; i < wa.length; i++) {
      const ra = wa[i]!;
      const rb = wb[i]!;
      if (!Array.isArray(ra) || !Array.isArray(rb) || ra.length !== rb.length) return false;
      for (let j = 0; j < ra.length; j++) {
        const x = ra[j]!;
        const y = rb[j]!;
        if (Math.abs(x - y) > GATE_WITNESS_REL_TOL * Math.max(Math.abs(x), Math.abs(y), 1)) return false;
      }
    }
  }
  return true;
}

/**
 * W4：周期 seam 退化边（长度 < 1e-7）计数。候选若把周期 B-spline 面的多段
 * 边界合并成单边、丢掉退化 seam 边，occt-wasm 读回体积/面积仍可逐位一致，
 * 但 FreeCAD GProp 对该面的数值积分会显著漂移（library2/060 Body002：
 * occt-wasm 差 3.9e-9/1e-9，parity v2 差 3e-3/9e-3 ⇒ MISMATCH）。
 * 因此结构化见证要求退化 seam 边分解保持，不靠放宽 parity 判据掩盖。
 */
function degenerateEdgeCountOf(kernel: BrepEngineApi, handle: BrepHandle): number | null {
  try {
    const edges = kernel.getSubShapes(handle, 'edge');
    const wk = kernel as WitnessKernel;
    const hasFlag = typeof wk.isDegenerate === 'function';
    let n = 0;
    for (const e of edges) {
      let len: number;
      try { len = kernel.getLength(e); } catch { return null; }
      // 5.33 起优先读 BRep_Tool::Degenerated 精确标记；同时保留原长度启发式，
      // 避免把未打标但几何塌缩的边漏计（保守并集，不放松见证）。
      let flagged = false;
      if (hasFlag) {
        try { flagged = wk.isDegenerate!(e) === true; } catch { flagged = false; }
      }
      if (flagged || !Number.isFinite(len) || len < 1e-7) n++;
    }
    return n;
  } catch { return null; }
}

/** 最长单边长度：捕获周期 B-spline 边界分段被合并成单长边（060 Body002：55.26→110.52）。 */
function maxEdgeLengthOf(kernel: BrepEngineApi, handle: BrepHandle): number | null {
  try {
    let max = 0;
    for (const e of kernel.getSubShapes(handle, 'edge')) {
      let len: number;
      try { len = kernel.getLength(e); } catch { return null; }
      if (Number.isFinite(len) && len > max) max = len;
    }
    return max;
  } catch { return null; }
}

/**
 * 未裁剪敏感面：uvBounds 覆盖 knots 首尾自然参数域（pcurve 裁剪信息不存在/等同整面）。
 * 这类面的 bbox 可能由控制多边形给出（保守外扩），bbox 门不过时必须单独归因。
 */
function isUntrimmedSensitiveFace(kernel: BrepEngineApi, face: BrepHandle): boolean {
  let typ: string;
  try { typ = String(kernel.surfaceType(face)); } catch { return false; }
  if (!isSensitiveSurfaceType(typ)) return false;
  const bs = nurbsPayloadOf(kernel, face);
  if (!bs || bs.knotsU.length === 0 || bs.knotsV.length === 0) return false;
  let uv: { uMin: number; uMax: number; vMin: number; vMax: number };
  try { uv = kernel.uvBounds(face); } catch { return false; }
  const u0 = bs.knotsU[0]!;
  const u1 = bs.knotsU[bs.knotsU.length - 1]!;
  const v0 = bs.knotsV[0]!;
  const v1 = bs.knotsV[bs.knotsV.length - 1]!;
  const uTol = 1e-9 * Math.max(1, Math.abs(u1 - u0));
  const vTol = 1e-9 * Math.max(1, Math.abs(v1 - v0));
  const uFull = uv.uMin <= u0 + uTol && uv.uMax >= u1 - uTol;
  const vFull = uv.vMin <= v0 + vTol && uv.vMax >= v1 - vTol;
  return uFull && vFull;
}

/** 写出可逆性（writer witness）：toBREP→fromBREP 后拓扑计数/面类型/表面采样仍一致。 */
function writerRoundtripCheck(kernel: WitnessKernel, handle: BrepHandle, scale: number): boolean {
  if (typeof kernel.toBREP !== 'function' || typeof kernel.fromBREP !== 'function') return false;
  let text: string | undefined;
  try { text = kernel.toBREP(handle); } catch { return false; }
  if (typeof text !== 'string' || text.length === 0) return false;
  let re: BrepHandle | undefined;
  try { re = kernel.fromBREP(text); } catch { return false; }
  if (re === undefined) return false;
  try {
    const ca = countsOf(kernel, handle);
    const cb = countsOf(kernel, re);
    if (!COUNT_KEYS.every((k) => ca[k] === cb[k])) return false;
    const fa = safeSubShapes(kernel, handle, 'face');
    const fb = safeSubShapes(kernel, re, 'face');
    if (fa.length === 0 || fa.length !== fb.length) return false;
    const pairing = pairWitnessFaces(kernel, fa, fb, scale);
    if (pairing.unmatched > 0 || pairing.pairs.length !== fa.length) return false;
    const tol = GATE_WITNESS_SAMPLE_REL_TOL * scale;
    for (const pair of pairing.pairs) {
      const d1 = surfaceSampleMaxDist(kernel, pair.truth, pair.candidate, 4);
      const d2 = surfaceSampleMaxDist(kernel, pair.candidate, pair.truth, 4);
      if (d1 === null || d2 === null || d1 > tol || d2 > tol) return false;
    }
    return true;
  } finally {
    try { kernel.release(re); } catch { /* 忽略释放失败 */ }
  }
}

/**
 * P3 结构化几何恒等见证：取代「GProp 聚合标量 1e-8 + 一刀切拒绝敏感曲面」。
 * 判据顺序：bbox 门（未裁剪敏感面单独归因）→ 面计数/一对一配对 → 顶点贴面 →
 * 成对双向表面采样 → 写出可逆性。全部通过才 `ok:true`；NURBS 载荷比较只作
 * 诊断/快证据记录（同一几何可有不同参数化，见 §1.3 接缝相位实证）。
 */
function evaluateStructuralWitnessOf(
  kernel: BrepEngineApi,
  srcHandle: BrepHandle,
  candHandle: BrepHandle,
  truth: GateMeasurement,
  candidate: GateMeasurement,
  delta: EquivalenceDelta,
): CrossKernelWitness {
  const tSize = truth.bbox
    ? [truth.bbox[3] - truth.bbox[0], truth.bbox[4] - truth.bbox[1], truth.bbox[5] - truth.bbox[2]]
    : null;
  const scale = tSize ? Math.max(tSize[0]!, tSize[1]!, tSize[2]!, 1e-9) : 1;
  const w: CrossKernelWitness = {
    policy: 'structural-witness',
    ok: false,
    reason: '',
    scale,
    faces: { truth: 0, candidate: 0, unmatched: 0, maxAreaRel: 0, maxComDist: 0 },
    vertices: { truth: 0, candidate: 0, maxTruthToCandidate: 0, maxCandidateToTruth: 0 },
    surfaceSample: { grid: GATE_WITNESS_SAMPLE_GRID, maxTruthToCandidate: 0, maxCandidateToTruth: 0 },
    bbox: {
      maxSizeRel: delta.size ? Math.max(...delta.size) : Number.POSITIVE_INFINITY,
      maxCenterRel: delta.center ? Math.max(...delta.center) : Number.POSITIVE_INFINITY,
      untrimmedSensitiveFaces: 0,
    },
    writerRoundtrip: { source: false, candidate: false },
    nurbsDataEqual: null,
  };
  const wk = kernel as WitnessKernel;
  const wTrace = !!process.env.FAIJS_GATE_TRACE;
  const wT0 = Date.now();
  const truthFaces = safeSubShapes(kernel, srcHandle, 'face');
  const candFaces = safeSubShapes(kernel, candHandle, 'face');
  if (wTrace) console.error(`[gate-trace] witness faces=${truthFaces.length}/${candFaces.length} t=${Date.now() - wT0}`);
  w.faces.truth = truthFaces.length;
  w.faces.candidate = candFaces.length;
  let untrimmed = 0;
  for (const f of [...truthFaces, ...candFaces]) {
    if (isUntrimmedSensitiveFace(kernel, f)) untrimmed++;
  }
  w.bbox.untrimmedSensitiveFaces = untrimmed;
  if (!truth.bbox || !candidate.bbox || !delta.size || !delta.center) {
    w.reason = 'bbox-unavailable';
    return w;
  }
  const bboxTol = untrimmed > 0 ? GATE_WITNESS_BBOX_REL_TOL_UNTRIMMED : GATE_WITNESS_BBOX_REL_TOL;
  if (
    w.bbox.maxSizeRel > bboxTol
    || w.bbox.maxCenterRel > bboxTol
  ) {
    w.reason = untrimmed > 0 ? 'untrimmed-face-bbox-risk' : 'bbox-delta-exceeds-tolerance';
    return w;
  }
  if (truth.counts.solids !== candidate.counts.solids) {
    w.reason = 'solid-count-mismatch';
    return w;
  }
  if (truthFaces.length === 0) {
    w.reason = 'no-faces';
    return w;
  }
  if (truthFaces.length !== candFaces.length) {
    w.reason = 'face-count-mismatch';
    return w;
  }
  const pairing = pairWitnessFaces(kernel, truthFaces, candFaces, scale);
  if (wTrace) console.error(`[gate-trace] witness pairing ms=${Date.now() - wT0} pairs=${pairing.pairs.length} unmatched=${pairing.unmatched}`);
  w.faces.unmatched = pairing.unmatched;
  w.faces.maxAreaRel = pairing.maxAreaRel;
  w.faces.maxComDist = pairing.maxComDist;
  if (pairing.unmatched > 0 || pairing.pairs.length !== truthFaces.length) {
    w.reason = 'faces-unpaired';
    return w;
  }
  const tv = safeSubShapes(kernel, srcHandle, 'vertex');
  const cv = safeSubShapes(kernel, candHandle, 'vertex');
  if (wTrace) console.error(`[gate-trace] witness vertices tv=${tv.length} cv=${cv.length} t=${Date.now() - wT0}`);
  w.vertices.truth = tv.length;
  w.vertices.candidate = cv.length;
  if (tv.length > GATE_WITNESS_VERTEX_CAP || cv.length > GATE_WITNESS_VERTEX_CAP) {
    w.reason = 'vertex-cap-exceeded';
    return w;
  }
  const geomTol = GATE_WITNESS_SAMPLE_REL_TOL * scale;
  // 顶点贴面：面 AABB 下界剪枝（结果与穷举逐面投影等价，见 pointToFacesDistPruned）。
  const tBox0 = Date.now();
  const truthBoxes = faceAabbsOf(kernel, truthFaces);
  const candBoxes = faceAabbsOf(kernel, candFaces);
  if (wTrace) console.error(`[gate-trace] witness aabb ms=${Date.now() - tBox0} truth=${truthBoxes.length} cand=${candBoxes.length}`);
  for (const v of tv) {
    let p: BrepVec3;
    try { p = kernel.vertexPosition(v); } catch { w.reason = 'vertex-position-unavailable'; return w; }
    const d = pointToFacesDistPruned(wk, candFaces, candBoxes, p);
    if (d === null) { w.reason = 'point-projection-unavailable'; return w; }
    if (d > w.vertices.maxTruthToCandidate) w.vertices.maxTruthToCandidate = d;
  }
  for (const v of cv) {
    let p: BrepVec3;
    try { p = kernel.vertexPosition(v); } catch { w.reason = 'vertex-position-unavailable'; return w; }
    const d = pointToFacesDistPruned(wk, truthFaces, truthBoxes, p);
    if (d === null) { w.reason = 'point-projection-unavailable'; return w; }
    if (d > w.vertices.maxCandidateToTruth) w.vertices.maxCandidateToTruth = d;
  }
  if (
    w.vertices.maxTruthToCandidate > geomTol
    || w.vertices.maxCandidateToTruth > geomTol
  ) {
    w.reason = 'vertices-off-surface';
    return w;
  }
  if (wTrace) console.error(`[gate-trace] witness vertex-surface ms=${Date.now() - wT0} tv=${w.vertices.maxTruthToCandidate} cv=${w.vertices.maxCandidateToTruth}`);
  for (const pair of pairing.pairs) {
    const st = surfaceSampleMaxDist(kernel, pair.truth, pair.candidate, GATE_WITNESS_SAMPLE_GRID);
    if (st === null) { w.reason = 'surface-sample-unavailable'; return w; }
    if (st > w.surfaceSample.maxTruthToCandidate) w.surfaceSample.maxTruthToCandidate = st;
    const sc = surfaceSampleMaxDist(kernel, pair.candidate, pair.truth, GATE_WITNESS_SAMPLE_GRID);
    if (sc === null) { w.reason = 'surface-sample-unavailable'; return w; }
    if (sc > w.surfaceSample.maxCandidateToTruth) w.surfaceSample.maxCandidateToTruth = sc;
  }
  if (
    w.surfaceSample.maxTruthToCandidate > geomTol
    || w.surfaceSample.maxCandidateToTruth > geomTol
  ) {
    w.reason = 'surface-sample-distance-exceeds-tolerance';
    return w;
  }
  if (wTrace) console.error(`[gate-trace] witness surface-sample ms=${Date.now() - wT0}`);
  let sawNurbs = false;
  let allNurbsEqual = true;
  for (const pair of pairing.pairs) {
    const a = nurbsPayloadOf(kernel, pair.truth);
    const b = nurbsPayloadOf(kernel, pair.candidate);
    if (!a || !b) continue;
    sawNurbs = true;
    if (!nurbsPayloadEqual(a, b, scale)) allNurbsEqual = false;
  }
  w.nurbsDataEqual = sawNurbs ? allNurbsEqual : null;
  if (wTrace) console.error(`[gate-trace] witness nurbs ms=${Date.now() - wT0} sawNurbs=${sawNurbs}`);
  const tDeg = degenerateEdgeCountOf(kernel, srcHandle);
  const cDeg = degenerateEdgeCountOf(kernel, candHandle);
  if (tDeg === null || cDeg === null) {
    w.reason = 'degenerate-edge-count-unavailable';
    return w;
  }
  if (tDeg !== cDeg) {
    w.reason = 'degenerate-seam-edge-count-mismatch';
    return w;
  }
  const tMax = maxEdgeLengthOf(kernel, srcHandle);
  const cMax = maxEdgeLengthOf(kernel, candHandle);
  if (tMax === null || cMax === null) {
    w.reason = 'max-edge-length-unavailable';
    return w;
  }
  if (Math.abs(tMax - cMax) > 1e-6 * Math.max(tMax, 1)) {
    w.reason = 'edge-split-topology-mismatch';
    return w;
  }
  w.writerRoundtrip.source = writerRoundtripCheck(wk, srcHandle, scale);
  if (wTrace) console.error(`[gate-trace] witness writer-source ms=${Date.now() - wT0} ok=${w.writerRoundtrip.source}`);
  w.writerRoundtrip.candidate = writerRoundtripCheck(wk, candHandle, scale);
  if (wTrace) console.error(`[gate-trace] witness writer-candidate ms=${Date.now() - wT0} ok=${w.writerRoundtrip.candidate}`);
  if (!w.writerRoundtrip.source || !w.writerRoundtrip.candidate) {
    w.reason = 'writer-roundtrip-broken';
    return w;
  }
  w.ok = true;
  w.reason = '';
  return w;
}

/** Core same-kernel comparison of two BREP handles (source vs candidate). */
export function evaluateHandlePair(input: HandlePairGateInput): EquivalenceCertificate {
  const { kernel, srcHandle, candHandle, tolerance } = input;
  const policy: CrossKernelPolicy = input.crossKernelPolicy ?? 'reject';
  const base = {
    sourceBrepSha256: input.sourceBrepSha256,
    channel: input.channel ?? 'solid' as GateChannel,
    tolerance,
    translatorVersion: input.translatorVersion,
  };
  // 先做廉价的面类型敏感扫描：跨内核敏感对象无论如何都会 fail-closed 回退
  // L3′，无需在失败路径上对大型 BSpline/Offset 形状做 getVolume/GProp
  // （051 的 620KB Thickness 克隆单次 getVolume >10s×多次）。证书字段 schema
  // 允许 truth/candidate/delta 为 null；reason 与此前完全一致。
  const sensitive = sensitivityOf(kernel, candHandle);
  const sensitiveSrc = sensitivityOf(kernel, srcHandle);
  const mergedSensitive = {
    crossKernelSensitive: sensitive.crossKernelSensitive || sensitiveSrc.crossKernelSensitive,
    reasons: [...new Set([...sensitive.reasons, ...sensitiveSrc.reasons])].sort(),
  };
  if (
    policy !== 'structural-witness'
    && input.rejectCrossKernelSensitive !== false
    && mergedSensitive.crossKernelSensitive
  ) {
    return {
      schemaVersion: GATE_SCHEMA_VERSION,
      gateVersion: GATE_VERSION,
      ...base,
      ok: false,
      verdict: 'FAIL',
      reason: `cross-kernel-sensitive:${mergedSensitive.reasons.join(',')}`,
      exactFastPath: false,
      sourceFingerprint: '',
      candidateFingerprint: '',
      truth: null,
      candidate: null,
      delta: null,
      topologyEqual: false,
      sensitive: mergedSensitive,
      crossKernelPolicy: policy,
    };
  }
  const trM = !!process.env.FAIJS_GATE_TRACE;
  let truth: GateMeasurement;
  let candidate: GateMeasurement;
  try {
    truth = measure(kernel, srcHandle);
    candidate = measure(kernel, candHandle);
  } catch (e) {
    return failCertificate(base, `measurement-failed:${String((e as Error)?.message ?? e)}`);
  }
  const tMeas = Date.now();
  const channel = channelOf(truth, input.channel);
  const topologyEqual = COUNT_KEYS.every((k) => truth.counts[k] === candidate.counts[k]);

  let exactFastPath: boolean;
  try {
    exactFastPath = kernel.isSame(srcHandle, candHandle);
  } catch { exactFastPath = false; }
  if (trM) console.error(`[gate-trace] eval measure+isSame done ms=${Date.now() - tMeas} exactFast=${exactFastPath}`);
  if (!exactFastPath) {
    // 同一内核文本 BREP 恒等也可作为 exact 快路径（避免浮点测量噪声）。
    try {
      const a = kernel.toBREP?.(srcHandle);
      const b = kernel.toBREP?.(candHandle);
      if (a && b && a === b) exactFastPath = true;
    } catch { /* 非 occt 或导出失败走数值比较 */ }
    if (trM) console.error(`[gate-trace] eval toBREP compare done ms=${Date.now() - tMeas} exactFast=${exactFastPath}`);
  }

  let delta: EquivalenceDelta = {
    volume: null, area: 0, length: 0, size: null, center: null, com: null,
    faceSignature: compareFaceSignatures(truth.faceSignature, candidate.faceSignature),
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
    const dCom: [number, number, number] | null = truth.com && candidate.com
      ? [
          Math.abs(truth.com[0] - candidate.com[0]) / scale,
          Math.abs(truth.com[1] - candidate.com[1]) / scale,
          Math.abs(truth.com[2] - candidate.com[2]) / scale,
        ]
      : null;
    const dVol = truth.volume !== null && candidate.volume !== null
      ? relDiff(truth.volume, candidate.volume)
      : null;
    delta = {
      volume: dVol,
      area: relDiff(truth.area, candidate.area),
      length: relDiff(truth.length, candidate.length),
      size: dSize,
      center: dCenter,
      com: dCom,
      faceSignature: compareFaceSignatures(truth.faceSignature, candidate.faceSignature),
    };
  } else if (truth.bbox || candidate.bbox) {
    delta = {
      volume: null, area: 1, length: 1, size: null, center: null, com: null,
      faceSignature: compareFaceSignatures(truth.faceSignature, candidate.faceSignature),
    };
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
    crossKernelPolicy: policy,
  };

  let pass: boolean;
  let reason = '';
  let witness: CrossKernelWitness | undefined;
  const witnessMode = policy === 'structural-witness' && mergedSensitive.crossKernelSensitive;
  if (witnessMode) {
    // P3：跨内核敏感对象走结构化几何恒等见证；exactFastPath 不得绕过
    // （判据只看见证结果，不看 isSame / BREP 文本相等）。
    witness = evaluateStructuralWitnessOf(kernel, srcHandle, candHandle, truth, candidate, delta);
    pass = witness.ok;
    if (!pass) reason = `cross-kernel-witness:${witness.reason}`;
  } else if (channel === 'empty') {
    const bothEmpty = COUNT_KEYS.every((k) => truth.counts[k] === 0 && candidate.counts[k] === 0);
    pass = bothEmpty;
    reason = bothEmpty ? '' : 'empty-channel-count-mismatch';
  } else if (channel === 'solid') {
    // Mirrors the v2 judge solid channel (solids equal + volume/area/bbox/
    // center/COM within tolerance), plus the P3-1 face-signature guard below.
    // Topology counts stay diagnostic only: FreeCAD saved BReps and occt-wasm
    // booleans legitimately differ in face and edge splitting for identical
    // geometry (0280: 36 vs 58 faces with volume/area/COM equal to 1e-16), so
    // requiring exact counts would reject provably identical solids.
    // `topologyEqual` is still recorded on the certificate for audit, and
    // per-kind summed areas agree to float noise under such splits, which is
    // why the SIGNATURE guard compares the surface-kind SET rather than counts
    // or areas: a different kind set means the candidate built different surface
    // types (a genuine representation difference), so it fails closed to L3′.
    // The guard is skipped when either scan was truncated (`skipped`).
    const sig = delta.faceSignature;
    const sigGuard = sig !== undefined && !sig.skipped;
    pass = truth.counts.solids === candidate.counts.solids
      && delta.volume !== null && delta.volume <= tolerance
      && delta.area <= tolerance
      && delta.size !== null && Math.max(...delta.size) <= tolerance
      && delta.center !== null && Math.max(...delta.center) <= tolerance
      && delta.com !== null && Math.max(...delta.com) <= tolerance
      && (!sigGuard || sig!.kindSetsEqual === true);
    if (!pass) reason = `solid-delta-exceeds-tolerance:${JSON.stringify({ tolerance, topologyEqual, faceSignature: sig ?? null, ...delta })}`;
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
  if (!witnessMode && exactFastPath && !mergedSensitive.crossKernelSensitive) {
    pass = true;
    reason = '';
  }
  return {
    schemaVersion: GATE_SCHEMA_VERSION,
    gateVersion: GATE_VERSION,
    ...baseOut,
    ok: pass,
    verdict: pass ? 'PASS' : 'FAIL',
    ...(witness ? { crossKernelWitness: witness } : {}),
    ...(pass ? {} : { reason }),
  };
}