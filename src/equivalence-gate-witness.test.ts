import { describe, it, expect } from 'vitest';
import { createRuntime } from '@faicad/faijs/cad-runtime/runtime';
import type { HostPorts } from '@faicad/faijs/cad-runtime/ports';
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';
import { asPartName } from '@faicad/faijs/identity';
import {
  evaluateHandlePair,
  crossKernelPolicyForReason,
  GATE_VERSION,
  GATE_TOLERANCE,
  GATE_WITNESS_REL_TOL,
  GATE_WITNESS_SAMPLE_REL_TOL,
} from './equivalence-gate';
import type { BrepEngineApi, BrepHandle } from '@faicad/faijs/brep/engine/primitives';

/** 3x3 二次 B-spline 曲面（完整参数域、未裁剪）的构造源码。 */
function nurbsSrc(centerZ: number, centerX = 0): string {
  return `let part0 = cad.nurbsSurface({
    degreeU: 2, degreeV: 2,
    poles: [
      [[-5, -5, 0], [0, -5, 0], [5, -5, 0]],
      [[-5, 0, 0], [${centerX}, 0, ${centerZ}], [5, 0, 0]],
      [[-5, 5, 0], [0, 5, 0], [5, 5, 0]],
    ],
    knotsU: [0, 1], knotsV: [0, 1],
    multiplicitiesU: [3, 3], multiplicitiesV: [3, 3],
  });`;
}

interface HandleInfo {
  kernel: BrepEngineApi;
  handle: BrepHandle;
  text: string;
}

async function handleOf(source: string, varName = 'part0'): Promise<HandleInfo> {
  await initOcctWasm();
  const rt = createRuntime({ events: { emit: () => {} } } as HostPorts);
  const res = await rt.execute(source);
  expect(res.failedAt).toBeUndefined();
  const entry = res.brepSolids?.get(asPartName(varName));
  expect(entry).toBeTruthy();
  const toBrep = entry!.kernel.toBREP;
  expect(toBrep).toBeTruthy();
  return {
    kernel: entry!.kernel as unknown as BrepEngineApi,
    handle: entry!.solid as unknown as BrepHandle,
    text: toBrep!(entry!.solid)!,
  };
}

/** 以 Proxy 包装真实内核，只覆写指定方法（其余绑定到原内核）。 */
function wrapKernel(kernel: BrepEngineApi, overrides: Record<string, unknown>): BrepEngineApi {
  return new Proxy(kernel, {
    get(target, prop, receiver) {
      if (typeof prop === 'string' && prop in overrides) return overrides[prop];
      const v = Reflect.get(target, prop, receiver);
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  }) as unknown as BrepEngineApi;
}

function runPair(
  src: HandleInfo,
  cand: HandleInfo,
  kernel: BrepEngineApi = src.kernel,
  extra: { crossKernelPolicy?: 'reject' | 'structural-witness' } = {},
) {
  return evaluateHandlePair({
    kernel,
    srcHandle: src.handle,
    candHandle: cand.handle,
    sourceBrepSha256: 'x',
    tolerance: GATE_TOLERANCE,
    channel: 'surface',
    ...extra,
  });
}

describe('P3 structural-witness gate', () => {
  const WITNESS = { crossKernelPolicy: 'structural-witness' as const };

  it('gate version bumped to /2 and witness policy allowlist is by translator reason only', () => {
    expect(GATE_VERSION).toBe('equivalence-gate/2');
    expect(GATE_WITNESS_REL_TOL).toBe(1e-12);
    expect(GATE_WITNESS_SAMPLE_REL_TOL).toBe(1e-6);
    expect(crossKernelPolicyForReason('filling-fillSurface')).toBe('structural-witness');
    expect(crossKernelPolicyForReason('filling-fillSurface (sheet)')).toBe('structural-witness');
    // P1-6（2026-12-30）：Binder 子形状/整对象同核几何证明在册；参数化
    // ShapeBinder/SubShapeBinder 的 bspline 面也走结构化见证，仍由几何判据裁决。
    expect(crossKernelPolicyForReason('shapebinder-subshape-direct-import-ordinal')).toBe('structural-witness');
    expect(crossKernelPolicyForReason('subshapebinder-multi-compound:4')).toBe('structural-witness');
    expect(crossKernelPolicyForReason('shape-asset: fallback')).toBe('reject');
    expect(crossKernelPolicyForReason(undefined)).toBe('reject');
    expect(crossKernelPolicyForReason('rebuilt: filling-fillSurface')).toBe('reject');
    // W4：PartDesign::Body 等结构对象的根终端（codegen reason='structural'）纳入；
    // 必须是精确 reason 匹配，不做前缀匹配。
    expect(crossKernelPolicyForReason('structural')).toBe('structural-witness');
    expect(crossKernelPolicyForReason('structural-body')).toBe('reject');
  });

  it('structural-witness pairs an analytic plane face with a geometry-identical bspline face', async () => {
    // W4（library2/015 Body019）：源保存态是 plane 面，候选参数化链是面积/质心
    // 逐位一致的 bspline 面。跨类型配对后仍由双向表面采样与写出可逆性裁决。
    const box = await handleOf('let part0 = cad.box(10, 10, 2);');
    const nsSrc = `let part0 = cad.nurbsSurface({
      degreeU: 1, degreeV: 1,
      poles: [
        [[0, 0, 0], [0, 10, 0]],
        [[10, 0, 0], [10, 10, 0]],
      ],
      knotsU: [0, 1], knotsV: [0, 1],
      multiplicitiesU: [2, 2], multiplicitiesV: [2, 2],
    });`;
    const ns = await handleOf(nsSrc);
    const faces = box.kernel.getSubShapes(box.handle, 'face');
    const boxFace = faces.find((f) => {
      const b = box.kernel.getBoundingBox(f, false);
      return Math.abs(b.zmin) < 1e-5 && Math.abs(b.zmax) < 1e-5;
    });
    expect(boxFace).toBeTruthy();
    expect(String(box.kernel.surfaceType(boxFace!))).toBe('plane');
    expect(String(ns.kernel.surfaceType(ns.handle))).toBe('bspline');
    const cert = evaluateHandlePair({
      kernel: box.kernel,
      srcHandle: boxFace!,
      candHandle: ns.handle,
      sourceBrepSha256: 'x',
      tolerance: GATE_TOLERANCE,
      channel: 'surface',
      crossKernelPolicy: 'structural-witness',
    });
    expect(cert.ok).toBe(true);
    expect(cert.crossKernelWitness?.faces.unmatched).toBe(0);
    expect(cert.crossKernelWitness?.faces.maxAreaRel).toBeLessThanOrEqual(1e-12);
    // 异几何不得因跨类型配对放行：翘曲的双线性/二次 bspline 面面积与质心均不同。
    const warped = await handleOf(`let part0 = cad.nurbsSurface({
      degreeU: 2, degreeV: 2,
      poles: [
        [[0, 0, 0], [0, 5, 0], [0, 10, 0]],
        [[5, 0, 0], [5, 5, 5], [5, 10, 0]],
        [[10, 0, 0], [10, 5, 0], [10, 10, 0]],
      ],
      knotsU: [0, 1], knotsV: [0, 1],
      multiplicitiesU: [3, 3], multiplicitiesV: [3, 3],
    });`);
    const bad = evaluateHandlePair({
      kernel: box.kernel,
      srcHandle: boxFace!,
      candHandle: warped.handle,
      sourceBrepSha256: 'x',
      tolerance: GATE_TOLERANCE,
      channel: 'surface',
      crossKernelPolicy: 'structural-witness',
    });
    expect(bad.ok).toBe(false);
    expect(bad.reason).toMatch(/^cross-kernel-witness:/);
  });

  it('default reject policy is unchanged: identical bspline surfaces fail before measuring', async () => {
    const a = await handleOf(nurbsSrc(0));
    const cert = runPair(a, a);
    expect(cert.ok).toBe(false);
    expect(cert.verdict).toBe('FAIL');
    expect(cert.reason).toMatch(/^cross-kernel-sensitive:.*bspline/);
    expect(cert.crossKernelPolicy).toBe('reject');
    expect(cert.truth).toBeNull();
    expect(cert.crossKernelWitness).toBeUndefined();
  });

  it('structural-witness: identical bspline surfaces PASS with geometric identity witness', async () => {
    const a = await handleOf(nurbsSrc(0));
    const b = await handleOf(nurbsSrc(0));
    const cert = runPair(a, b, a.kernel, WITNESS);
    expect(cert.ok).toBe(true);
    expect(cert.verdict).toBe('PASS');
    expect(cert.crossKernelPolicy).toBe('structural-witness');
    expect(cert.sensitive.crossKernelSensitive).toBe(true);
    const w = cert.crossKernelWitness!;
    expect(w.ok).toBe(true);
    expect(w.reason).toBe('');
    expect(w.faces.truth).toBe(1);
    expect(w.faces.unmatched).toBe(0);
    expect(w.surfaceSample.maxTruthToCandidate).toBeLessThanOrEqual(GATE_WITNESS_SAMPLE_REL_TOL * w.scale);
    expect(w.surfaceSample.maxCandidateToTruth).toBeLessThanOrEqual(GATE_WITNESS_SAMPLE_REL_TOL * w.scale);
    expect(w.vertices.maxTruthToCandidate).toBeLessThanOrEqual(GATE_WITNESS_SAMPLE_REL_TOL * w.scale);
    expect(w.writerRoundtrip).toEqual({ source: true, candidate: true });
    expect(w.nurbsDataEqual).toBe(true);
  });

  it('structural-witness pairs faces when the kernel exposes only raw getSurfaceCenterOfMass', async () => {
    // 2026-12-30（瓶子切割2 / 曲面拆分实例）：convert.ts 直连的 occt-wasm L1
    // kernel 只有 getSurfaceCenterOfMass，没有 BrepEngineApi 适配名
    // surfaceCenterOfMass；配对必须双名兼容，否则单面 Binder 永远 faces-unpaired。
    const a = await handleOf(nurbsSrc(0));
    const b = await handleOf(nurbsSrc(0));
    const rawKernel = wrapKernel(a.kernel, {
      surfaceCenterOfMass: undefined,
      getSurfaceCenterOfMass: (f: BrepHandle) => a.kernel.surfaceCenterOfMass(f),
    });
    const cert = runPair(a, b, rawKernel, WITNESS);
    expect(cert.ok).toBe(true);
    expect(cert.crossKernelWitness?.faces.unmatched).toBe(0);
    expect(cert.crossKernelWitness?.faces.maxComDist).toBe(0);
  });

  it('structural-witness FAILs a perturbed control point (geometry differs)', async () => {
    const a = await handleOf(nurbsSrc(0));
    const b = await handleOf(nurbsSrc(1));
    const cert = runPair(a, b, a.kernel, WITNESS);
    expect(cert.ok).toBe(false);
    expect(cert.reason).toMatch(/^cross-kernel-witness:/);
    expect(cert.crossKernelWitness!.ok).toBe(false);
    // 完整参数域（未裁剪）敏感面的 bbox 差单独归因
    expect(cert.reason).toBe('cross-kernel-witness:untrimmed-face-bbox-risk');
    expect(cert.crossKernelWitness!.nurbsDataEqual).toBeNull();

    // 仅内极点横移：平面方片几何点集不变、仅参数化不同（§1.3 同几何不同参数化）
    // → 结构化见证 PASS，同时记录 nurbsDataEqual=false（载荷比较不是必要判据）。
    const c = await handleOf(nurbsSrc(0, 1));
    const cert2 = runPair(a, c, a.kernel, WITNESS);
    expect(cert2.ok).toBe(true);
    expect(cert2.crossKernelWitness!.ok).toBe(true);
    expect(cert2.crossKernelWitness!.nurbsDataEqual).toBe(false);
  });

  it('structural-witness FAILs when candidate merges periodic B-spline boundary edges', async () => {
    // W4（library2/060 Body002）：候选将周期 B-spline 面多段边界合并为单长边
    // （最大单边 55.26→110.52），occt-wasm 体积/面积逐位一致，但 FreeCAD GProp
    // 积分漂移 0.3%/0.9% 使 parity v2 MISMATCH。见证须在拓扑保真判据上 fail-closed。
    const a = await handleOf(nurbsSrc(0));
    const b = await handleOf(nurbsSrc(0));
    const stub = { __mergedLongEdgeStub: true };
    const k = wrapKernel(a.kernel, {
      getSubShapes: (h: unknown, t: string) => {
        const res = a.kernel.getSubShapes(h as never, t as never);
        return h === b.handle && t === 'edge' ? [...res, stub] : res;
      },
      getLength: (e: unknown) => (e as { __mergedLongEdgeStub?: boolean }).__mergedLongEdgeStub
        ? 1000
        : a.kernel.getLength(e as never),
    });
    const cert = runPair(a, b, k, WITNESS);
    expect(cert.ok).toBe(false);
    expect(cert.reason).toBe('cross-kernel-witness:edge-split-topology-mismatch');
  });

  it('structural-witness uses occt-wasm 5.33 isDegenerate flag for degenerate edges', async () => {
    // 5.33 新增 BRep_Tool::Degenerated 读取：即使退化边被给成非零长度
    // （或新内核长度启发式不同），也必须计入退化边数并触发拓扑见证失配。
    const a = await handleOf(nurbsSrc(0));
    const b = await handleOf(nurbsSrc(0));
    let candEdges: BrepHandle[] = [];
    const k = wrapKernel(a.kernel, {
      getSubShapes: (h: unknown, t: string) => {
        const res = a.kernel.getSubShapes(h as never, t as never);
        if (h === b.handle && t === 'edge') candEdges = res;
        return res;
      },
      isDegenerate: (e: unknown) => candEdges.includes(e as BrepHandle),
    });
    const cert = runPair(a, b, k, WITNESS);
    expect(cert.ok).toBe(false);
    expect(cert.crossKernelWitness?.reason).toBe('degenerate-seam-edge-count-mismatch');
    expect(cert.reason).toBe('cross-kernel-witness:degenerate-seam-edge-count-mismatch');
  });

  it('structural-witness FAILs topology mismatch (face count differs)', async () => {
    const a = await handleOf(nurbsSrc(0));
    const b = await handleOf(`let s = cad.nurbsSurface({
      degreeU: 2, degreeV: 2,
      poles: [
        [[-5, -5, 0], [0, -5, 0], [5, -5, 0]],
        [[-5, 0, 0], [0, 0, 0], [5, 0, 0]],
        [[-5, 5, 0], [0, 5, 0], [5, 5, 0]],
      ],
      knotsU: [0, 1], knotsV: [0, 1],
      multiplicitiesU: [3, 3], multiplicitiesV: [3, 3],
    }); let part0 = cad.compound([s, s]);`);
    const cert = runPair(a, b, a.kernel, WITNESS);
    expect(cert.ok).toBe(false);
    expect(cert.crossKernelWitness!.faces.candidate).toBe(2);
    expect(cert.reason).toBe('cross-kernel-witness:face-count-mismatch');
  });

  it('exactFastPath cannot bypass: isSame=true + identical BREP text still judged by witness', async () => {
    const a = await handleOf(nurbsSrc(0));
    const b = await handleOf(nurbsSrc(1));
    // 覆写 isSame 恒真；toBREP 返回同一文本使 exactFastPath 也为真
    const k = wrapKernel(a.kernel, {
      isSame: () => true,
      toBREP: () => a.text,
    });
    const cert = runPair(a, b, k, WITNESS);
    expect(cert.exactFastPath).toBe(true);
    expect(cert.ok).toBe(false);
    expect(cert.reason).toMatch(/^cross-kernel-witness:/);
  });

  it('writer roundtrip witness FAILs when toBREP/fromBREP is not reversible', async () => {
    const a = await handleOf(nurbsSrc(0));
    const box = await handleOf('let part0 = cad.box(2, 2, 2);');
    const k = wrapKernel(a.kernel, { toBREP: () => box.text });
    const cert = runPair(a, a, k, WITNESS);
    expect(cert.ok).toBe(false);
    expect(cert.reason).toBe('cross-kernel-witness:writer-roundtrip-broken');
    expect(cert.crossKernelWitness!.writerRoundtrip).toEqual({ source: false, candidate: false });
  });
});