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

/**
 * native headless 宿主运行在 ClearScript V8 中，堆上限远小于 Node 进程；rehearsal 会把
 * 每个输出的 BREP 文本同时持在事实表中并经 JSON-RPC 返回。资产体积超过下述静态阈值时
 * （如 015：92 KiB 源码 + 25 MiB 资产、125 个输出），该事实表会逼近宿主堆上限；源码
 * 阈值只兜底极端单文件（014：120 KiB 源码 + 9 MiB 资产可在 native 240s 内完成，必须保留
 * native 路径）。这是执行前的确定性输入判定，不是运行期失败重试：超限负载固定走 Node
 * occt-wasm 路径。
 */
export const NATIVE_REHEARSAL_MAX_CODE_CHARS = 192 * 1024;
export const NATIVE_REHEARSAL_MAX_ASSET_BYTES = 20 * 1024 * 1024;
/**
 * native host 在多层 `cad.compound({ members: [cad.clone(...)] })` 嵌套克隆重资产形状时
 * 会耗尽 ClearScript V8 堆并卡死在 `rehearse` 请求里（050/051：深度 3，13/10 个 0.6 MB
 * BREP 经多级 clone 复制后事实表膨胀；014 深度 2、9 MB 资产可在 native 240s 内完成）。
 * 这是对生成脚本 DAG 的静态判定：克隆嵌套深度 > 2 固定走 Node。
 */
export const NATIVE_REHEARSAL_MAX_COMPOUND_CLONE_DEPTH = 2;

/** 静态估算生成脚本里 `cad.compound` 成员的 `cad.clone` 嵌套深度（无法解析的成员按 0 处理）。 */
export function estimateCompoundCloneDepth(code: string): number {
  const depth = new Map<string, number>();
  let max = 0;
  for (const raw of code.split(/\r?\n/)) {
    const m = /^\s*(?:let|const|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(.+?);\s*(?:\/\/.*)?$/.exec(raw.trim());
    if (!m) continue;
    const [, name, expr] = m;
    let d = 0;
    const cloneTop = /^cad\.clone\s*\(\s*([A-Za-z_$][\w$]*)\s*\)/.exec(expr);
    if (cloneTop) {
      d = (depth.get(cloneTop[1]) ?? 0) + 1;
    } else if (/^cad\.compound\s*\(/.test(expr)) {
      const open = expr.indexOf('[');
      const close = expr.lastIndexOf(']');
      if (open >= 0 && close > open) {
        for (const part of expr.slice(open + 1, close).split(',')) {
          const token = part.trim();
          const c = /^cad\.clone\s*\(\s*([A-Za-z_$][\w$]*)\s*\)$/.exec(token);
          const ref = c ? c[1] : token;
          if (!/^[A-Za-z_$][\w$]*$/.test(ref)) continue;
          d = Math.max(d, (depth.get(ref) ?? 0) + (c ? 1 : 0));
        }
      }
    }
    depth.set(name, d);
    if (d > max) max = d;
  }
  return max;
}

export function isNativeRehearsalPayloadWithinLimits(code: string, assets?: AssetBytesMap): boolean {
  if (code.length > NATIVE_REHEARSAL_MAX_CODE_CHARS) return false;
  if (estimateCompoundCloneDepth(code) > NATIVE_REHEARSAL_MAX_COMPOUND_CLONE_DEPTH) return false;
  if (!assets) return true;
  let total = 0;
  for (const bytes of Object.values(assets)) total += bytes.byteLength;
  return total <= NATIVE_REHEARSAL_MAX_ASSET_BYTES;
}

type NativeExecutorModule = typeof import('./native-executor.js');

async function nativeExecutorFor(code: string, libs?: HostLibs, assets?: AssetBytesMap): Promise<import('./native-executor.js').NativeExecutor | null> {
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
  if (!isNativeRehearsalPayloadWithinLimits(code, assets)) return null;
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
  const native = await nativeExecutorFor(code, libs, assets);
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
  const native = await nativeExecutorFor(code, libs, assets);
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
  const native = await nativeExecutorFor(code, libs, assets);
  if (native) {
    return native.exportBuilderSketchBreps({ code, params, specs, assets });
  }
  return exportBuilderSketchBrepsNode(code, params, specs, assets, libs);
}
