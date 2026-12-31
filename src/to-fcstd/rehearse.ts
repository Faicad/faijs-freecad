/**
 * 转换期求值（rehearsal）入口：默认走 faijs-native headless 进程（原生 OCCT，免 wasm 三角化与大网格内存膨胀），
 * 环境不支持 / 显式关闭 / 调用方传入进程内自定义库（`libs`）时回退 Node occt-wasm 路径。
 *
 * 路径选择是确定性的环境判定（平台/runner 是否存在/环境变量/libs），不是运行期失败重试：
 * 一旦选中 native，执行失败按真实错误上报，绝不静默回到 Node。
 */
import {
  rehearse as rehearseNode,
  exportLocalizedBreps as exportLocalizedBrepsNode,
  exportBuilderSketchBreps as exportBuilderSketchBrepsNode,
  type AssetBytesMap,
  type EdgeSelectorJob,
  type AssemblySolveJob,
  type HostLibs,
  type RehearsalFacts,
} from './rehearse-core.js';

export type {
  ShapeFacts,
  RehearsalFacts,
  AssemblyTransformFact,
  AssemblySolveFact,
  AssemblySolveJob,
  EdgeSelectorJob,
  EdgeSelectionFact,
  AssetBytesMap,
  HostLibs,
} from './rehearse-core.js';
export { applyBrepLocation } from './rehearse-core.js';

type Placement = { px: number; py: number; pz: number; q0: number; q1: number; q2: number; q3: number };

type NativeExecutorModule = typeof import('./native-executor.js');

async function nativeExecutorFor(code: string, libs?: HostLibs): Promise<import('./native-executor.js').NativeExecutor | null> {
  // 进程内自定义库对象无法跨进程序列化：这类调用固定走 Node 路径。
  if (libs && Object.keys(libs).length > 0) return null;
  if (typeof process === 'undefined' || !(process as { versions?: { node?: string } }).versions?.node) return null;
  const env = process.env as Record<string, string | undefined>;
  if (env.FAIJS_FCSTD_EXECUTOR === 'node' || env.FAIJS_FCSTD_LEGACY_NODE === '1') return null;
  // 静态能力判定（在发射/执行前确定）：
  // - cad_mesh 需要 Node 侧网格端口（inline CSG/SDF/manifold wasm），native bundle 未装配；
  // - 面级外观（setFaceColor/setFaceMaterial）读 Shape.faceRanges，该字段依赖三角化物化，
  //   而 native rehearsal 刻意跳过三角化（defer 不物化）→ 回退 Node 路径保持原语义。
  if (/\bcad_mesh\b/.test(code)) return null;
  if (/\b(?:setFaceColor|setFaceMaterial)\b/.test(code)) return null;
  const mod: NativeExecutorModule = await import('./native-executor.js');
  return mod.getNativeExecutor();
}

/** 当前进程默认选择的 rehearsal 后端（确定性环境判定；诊断/金标测试用）。 */
export async function activeRehearsalBackend(): Promise<'native' | 'node'> {
  return (await nativeExecutorFor('')) ? 'native' : 'node';
}

export async function rehearse(
  code: string,
  params?: Record<string, unknown>,
  selectorJobs?: EdgeSelectorJob[],
  assets?: AssetBytesMap,
  assemblySolveJobs?: AssemblySolveJob[],
  statementOutputs?: Map<string, string[]>,
  libs?: HostLibs,
): Promise<RehearsalFacts> {
  const native = await nativeExecutorFor(code, libs);
  if (native) {
    return native.rehearse({ code, params, selectorJobs, assets, assemblySolveJobs, statementOutputs });
  }
  return rehearseNode(code, params, selectorJobs, assets, assemblySolveJobs, statementOutputs, libs);
}

export async function exportLocalizedBreps(
  code: string,
  params: Record<string, unknown> | undefined,
  specs: { varName: string; placement: Placement }[],
  assets?: AssetBytesMap,
  libs?: HostLibs,
): Promise<Map<string, string>> {
  const native = await nativeExecutorFor(code, libs);
  if (native) {
    return native.exportLocalizedBreps({ code, params, specs, assets });
  }
  return exportLocalizedBrepsNode(code, params, specs, assets, libs);
}

export async function exportBuilderSketchBreps(
  code: string,
  params: Record<string, unknown> | undefined,
  specs: { builderVar: string; placement: Placement }[],
  assets?: AssetBytesMap,
  libs?: HostLibs,
): Promise<(string | undefined)[]> {
  const native = await nativeExecutorFor(code, libs);
  if (native) {
    return native.exportBuilderSketchBreps({ code, params, specs, assets });
  }
  return exportBuilderSketchBrepsNode(code, params, specs, assets, libs);
}
