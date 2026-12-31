// native bundle entry：常驻 worker，按 stdin JSON 行接收 rehearsal 请求，
// 复用 src/to-fcstd/rehearse-core.ts 的 TS 实现（经 esbuild 打包 + shims 绑定 FaijsHost）。
import {
  rehearse,
  exportLocalizedBreps,
  exportBuilderSketchBreps,
} from '../src/to-fcstd/rehearse-core.ts';

// native host 启动时默认以 16 MiB 注入堆安装原生 OCCT（occt-native-host 的
// DEFAULT_HEAP_BYTES）；大样本的三角化/布尔结果会直接触发 “injected HEAP exhausted”。
// 这里在运行任何 rehearsal 之前把默认内核替换为更大的注入堆（静态配置，不是失败重试）。
function configureNativeOcctHeap(): void {
  const g = globalThis as unknown as Record<string, any>;
  const host = g.FaijsHost;
  const native = g.FaicadOcctNative;
  if (!host || !native || typeof native.installFromGlobal !== 'function') return;
  const requested = g.__headlessGlobals?.nativeOcctHeapBytes;
  const heapBytes = typeof requested === 'number' && Number.isFinite(requested) && requested > 0
    ? Math.floor(requested)
    : 512 * 1024 * 1024;
  try {
    host.disposeOcct?.();
  } catch { /* 初始内核尚未创建或已释放 */ }
  const ok = native.installFromGlobal(host, { heapBytes });
  if (ok !== true) {
    throw new Error('[faijs-freecad-native] installFromGlobal with custom heap failed');
  }
}
configureNativeOcctHeap();

function fsRead(path) {
  const fs = globalThis.__headlessFs;
  if (!fs) throw new Error('[faijs-freecad-native] __headlessFs is unavailable');
  return fs.readBytes(path);
}

function assetsFromFiles(files) {
  const out = {};
  if (!files) return out;
  for (const [key, file] of Object.entries(files)) out[key] = fsRead(file);
  return out;
}

function jsonSafe(value, seen = new Set(), depth = 0) {
  if (value === null) return null;
  const t = typeof value;
  if (t === 'number') return Number.isFinite(value) ? value : null;
  if (t === 'string' || t === 'boolean') return value;
  if (t === 'bigint') return Number(value);
  if (t === 'undefined' || t === 'function' || t === 'symbol') return undefined;
  if (depth > 8) return undefined;
  if (seen.has(value)) return undefined;
  seen.add(value);
  try {
    if (Array.isArray(value)) return value.map((v) => jsonSafe(v, seen, depth + 1));
    if (ArrayBuffer.isView(value)) return Array.from(value);
    if (value instanceof ArrayBuffer) return Array.from(new Uint8Array(value));
    if (value instanceof Map) return [...value.entries()].map(([k, v]) => [jsonSafe(k, seen, depth + 1), jsonSafe(v, seen, depth + 1)]);
    if (value instanceof Set) return [...value].map((v) => jsonSafe(v, seen, depth + 1));
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      const s = jsonSafe(v, seen, depth + 1);
      if (s !== undefined) out[k] = s;
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

function encodeFacts(f) {
  return {
    shapes: [...f.shapes.entries()],
    statementShapes: [...f.statementShapes.entries()].map(([k, map]) => [k, [...map.entries()]]),
    outputs: f.outputs,
    failedAt: f.failedAt,
    scalars: [...f.scalars.entries()].map(([k, v]) => [k, jsonSafe(v)]).filter(([, v]) => v !== undefined),
    edgeSelections: [...f.edgeSelections.entries()],
    faceSelections: [...f.faceSelections.entries()],
    assemblySolves: [...f.assemblySolves.entries()].map(([k, v]) => [k, jsonSafe(v)]),
  };
}

let sketchSolverPromise;
function ensureSketchSolver() {
  if (!sketchSolverPromise) {
    sketchSolverPromise = (async () => {
      const g = globalThis.__headlessGlobals || {};
      const wasmPath = g.planegcsWasmPath;
      if (!wasmPath) throw new Error('[faijs-freecad-native] planegcsWasmPath global is missing');
      const sketchNs = globalThis.FaijsHost?.subpaths?.['@faicad/faijs/sketch'];
      if (!sketchNs || typeof sketchNs.setSketchSolverInitFn !== 'function' || typeof sketchNs.createPlanegcsSolver !== 'function') {
        throw new Error('[faijs-freecad-native] sketch solver API is unavailable in FaijsHost');
      }
      const bytes = globalThis.__headlessFs.readBytes(String(wasmPath));
      sketchNs.setSketchSolverInitFn(async () => sketchNs.createPlanegcsSolver({ wasmBytes: bytes }));
    })();
  }
  return sketchSolverPromise;
}

async function handleRequest(msg) {
  const method = msg.method;
  const p = msg.params || {};
  await ensureSketchSolver();
  if (method === 'rehearse') {
    const assets = assetsFromFiles(p.assets);
    const statementOutputs = p.statementOutputs ? new Map(p.statementOutputs) : undefined;
    const facts = await rehearse(
      String(p.code || ''),
      p.params,
      p.selectorJobs,
      Object.keys(assets).length > 0 ? assets : undefined,
      p.assemblySolveJobs,
      statementOutputs,
      undefined,
    );
    return encodeFacts(facts);
  }
  if (method === 'exportLocalizedBreps') {
    const assets = assetsFromFiles(p.assets);
    const out = await exportLocalizedBreps(
      String(p.code || ''),
      p.params,
      p.specs || [],
      Object.keys(assets).length > 0 ? assets : undefined,
      undefined,
    );
    return [...out.entries()];
  }
  if (method === 'exportBuilderSketchBreps') {
    const assets = assetsFromFiles(p.assets);
    const out = await exportBuilderSketchBreps(
      String(p.code || ''),
      p.params,
      p.specs || [],
      Object.keys(assets).length > 0 ? assets : undefined,
      undefined,
    );
    return out.map((v) => (v === undefined ? null : v));
  }
  throw new Error(`unknown native rehearsal method: ${String(method)}`);
}

export async function runWorker() {
  const io = globalThis.__headlessIo;
  if (!io) throw new Error('[faijs-freecad-native] __headlessIo is unavailable');
  io.writeLine(JSON.stringify({ type: 'ready' }));
  while (true) {
    const line = io.readLine();
    if (line === null) break;
    if (!line.trim()) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch (e) {
      io.writeLine(JSON.stringify({ type: 'error', error: { message: `bad JSON request: ${String(e && e.message ? e.message : e)}` } }));
      continue;
    }
    const id = msg && msg.id !== undefined ? msg.id : null;
    if (msg && msg.method === 'shutdown') {
      io.writeLine(JSON.stringify({ id, ok: true, result: { ok: true } }));
      break;
    }
    try {
      const result = await handleRequest(msg);
      io.writeLine(JSON.stringify({ id, ok: true, result }));
    } catch (e) {
      const message = String(e && (e.stack || e.message) ? (e.stack || e.message) : e);
      io.writeLine(JSON.stringify({ id, ok: false, error: { message: message.slice(0, 8000) } }));
    }
  }
  return { ok: true };
}

export default { runWorker };
