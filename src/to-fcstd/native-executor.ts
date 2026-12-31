/**
 * faijs-native headless worker 客户端（Node-only）。
 *
 * 通过常驻子进程执行转换期 rehearsal：子进程加载 dist/to-fcstd/native-bundle.js，
 * 使用原生 OCCT（FaijsHost + FaicadOcctNative）执行 faijs 脚本，避开 occt-wasm 的
 * eager 三角化与大网格内存膨胀。协议为 stdin/stdout 单行 JSON（请求/响应同 id）。
 *
 * 本文件不静态 import 任何 node:* 模块（用 process.getBuiltinModule 取），
 * 避免被浏览器/小程序打包器拉入 Node 内建模块；发布边界检查对
 * dist/to-fcstd/native-executor.js 单独放行 child_process（仅用于拉起本仓库自带的
 * faijs-native headless exe，不涉及 FreeCAD）。
 */
import type {
  AssetBytesMap,
  AssemblySolveJob,
  EdgeSelectorJob,
  HostLibs,
  RehearsalFacts,
} from './rehearse-core.js';

type Placement = { px: number; py: number; pz: number; q0: number; q1: number; q2: number; q3: number };

export interface NativeRehearseArgs {
  code: string;
  params?: Record<string, unknown>;
  selectorJobs?: EdgeSelectorJob[];
  assets?: AssetBytesMap;
  assemblySolveJobs?: AssemblySolveJob[];
  statementOutputs?: Map<string, string[]>;
}

export interface NativeLocalizedArgs {
  code: string;
  params?: Record<string, unknown>;
  specs: { varName: string; placement: Placement }[];
  assets?: AssetBytesMap;
}

export interface NativeBuilderSketchArgs {
  code: string;
  params?: Record<string, unknown>;
  specs: { builderVar: string; placement: Placement }[];
  assets?: AssetBytesMap;
}

export interface NativeExecutor {
  rehearse(args: NativeRehearseArgs): Promise<RehearsalFacts>;
  exportLocalizedBreps(args: NativeLocalizedArgs): Promise<Map<string, string>>;
  exportBuilderSketchBreps(args: NativeBuilderSketchArgs): Promise<(string | undefined)[]>;
  shutdown(): void;
}

// 运行期取 Node 内建模块：不写静态 import，浏览器打包不会因 node:* 解析失败。
const proc = process as unknown as {
  platform: string;
  arch: string;
  env: Record<string, string | undefined>;
  cwd(): string;
  execPath: string;
  getBuiltinModule(id: string): any;
  on?(event: string, cb: (...a: unknown[]) => void): void;
  once?(event: string, cb: (...a: unknown[]) => void): void;
};

const fs = proc.getBuiltinModule('node:fs');
const path = proc.getBuiltinModule('node:path');
const os = proc.getBuiltinModule('node:os');
const cp = proc.getBuiltinModule('node:child_process');
const urlMod = proc.getBuiltinModule('node:url');

const RUNNER_PKG = '@faicad/faijs-native-headless-win32-x64';
const RUNNER_REL = path.join('bin', 'faijs-native-headless', 'Faicad.NativeHost.Headless.exe');

function findRunnerExe(): string | null {
  const envExe = proc.env.FAIJS_NATIVE_HEADLESS_EXE;
  if (envExe && fs.existsSync(envExe)) return envExe;
  const starts: string[] = [];
  try { starts.push(path.dirname(urlMod.fileURLToPath(import.meta.url))); } catch { /* ignore */ }
  starts.push(proc.cwd());
  const pkgDirs: string[] = [];
  const pushDir = (d: string): void => { if (!pkgDirs.includes(d)) pkgDirs.push(d); };
  for (const start of starts) {
    let dir = path.resolve(start);
    for (let i = 0; i < 10; i++) {
      const nmPkg = path.join(dir, 'node_modules', RUNNER_PKG);
      if (fs.existsSync(path.join(nmPkg, RUNNER_REL))) return path.join(nmPkg, RUNNER_REL);
      if (fs.existsSync(nmPkg)) pushDir(nmPkg);
      // 本机开发布局：与 faijs-step 一致，runner 包在兄弟仓库 faijs-native 里。
      const siblingPkg = path.join(dir, '..', 'faijs-native', 'packages', 'native-runner-win32-x64');
      if (fs.existsSync(path.join(siblingPkg, RUNNER_REL))) return path.join(siblingPkg, RUNNER_REL);
      if (fs.existsSync(siblingPkg)) pushDir(siblingPkg);
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  // bin/ 不入库：按 dist/dist.lock.json 校验解包预编译包（消费机无需 dotnet/VC 工具链）。
  for (const pkgDir of pkgDirs) {
    const packDist = path.join(pkgDir, 'scripts', 'pack-dist.mjs');
    const distLock = path.join(pkgDir, 'dist', 'dist.lock.json');
    if (!fs.existsSync(packDist) || !fs.existsSync(distLock)) continue;
    const outDir = path.join(pkgDir, 'bin');
    const r = cp.spawnSync(proc.execPath, [packDist, 'unpack', '--out', outDir], { encoding: 'utf8' });
    const exe = path.join(pkgDir, RUNNER_REL);
    if (r.status === 0 && fs.existsSync(exe)) return exe;
    throw new Error(`faijs-native runner unpack failed (exit ${r.status}): ${String(r.stderr ?? '').slice(-2000)}`);
  }
  return null;
}

function findNativeBundle(): string | null {
  let here: string;
  try { here = path.dirname(urlMod.fileURLToPath(import.meta.url)); } catch { return null; }
  const candidates: string[] = [path.join(here, 'native-bundle.js')];
  let dir = here;
  for (let i = 0; i < 6; i++) {
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
    candidates.push(path.join(dir, 'dist', 'to-fcstd', 'native-bundle.js'));
  }
  return candidates.find((p) => fs.existsSync(p)) ?? null;
}

function findPlanegcsWasm(bundle: string): string | null {
  const envPath = proc.env.FAIJS_NATIVE_PLANEGCS_WASM;
  if (envPath && fs.existsSync(envPath)) return envPath;
  const candidates: string[] = [
    path.join(path.dirname(bundle), 'native-assets', 'planegcs.wasm'),
    path.resolve(proc.cwd(), 'dist', 'to-fcstd', 'native-assets', 'planegcs.wasm'),
    path.resolve(proc.cwd(), 'native', 'assets', 'planegcs.wasm'),
  ];
  try {
    let dir = path.dirname(urlMod.fileURLToPath(import.meta.url));
    for (let i = 0; i < 8; i++) {
      candidates.push(path.join(dir, 'dist', 'to-fcstd', 'native-assets', 'planegcs.wasm'));
      candidates.push(path.join(dir, 'native', 'assets', 'planegcs.wasm'));
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  } catch { /* ignore */ }
  return candidates.find((p) => fs.existsSync(p)) ?? null;
}

function resolveDefaultFontPath(): string | undefined {
  const candidates: (string | undefined)[] = [proc.env.FAIJS_DEFAULT_FONT];
  try {
    let dir = path.dirname(urlMod.fileURLToPath(import.meta.url));
    for (let i = 0; i < 10; i++) {
      candidates.push(path.join(dir, 'node_modules', '@faicad', 'faijs', 'dist', 'assets', 'fonts', 'OpenSans-Regular.ttf'));
      candidates.push(path.join(dir, 'node_modules', '@faicad', 'faijs', 'assets', 'fonts', 'OpenSans-Regular.ttf'));
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  } catch { /* ignore */ }
  candidates.push(path.resolve(proc.cwd(), '../faijs/packages/core/src/assets/fonts/OpenSans-Regular.ttf'));
  candidates.push('C:\\Windows\\Fonts\\arial.ttf');
  candidates.push('C:\\Windows\\Fonts\\segoeui.ttf');
  candidates.push('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf');
  candidates.push('/System/Library/Fonts/Supplemental/Arial.ttf');
  return candidates.find((p) => typeof p === 'string' && p.length > 0 && fs.existsSync(p));
}

type Pending = {
  resolve: (value: any) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout> | null;
};

class Worker {
  readonly exe: string;
  readonly bundle: string;
  readonly fontPath: string | undefined;
  readonly planegcsPath: string;
  readonly tmpDir: string;
  readonly child: any;
  readonly pending = new Map<number, Pending>();
  private nextId = 1;
  private assetSeq = 0;
  private stdoutPending: Buffer[] = [];
  private stderrTail = '';
  private exited = false;
  private closed = false;

  constructor(exe: string, bundle: string, fontPath: string | undefined, planegcsPath: string) {
    this.exe = exe;
    this.bundle = bundle;
    this.fontPath = fontPath;
    this.planegcsPath = planegcsPath;
    this.tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'faijs-freecad-native-'));
    const requestPath = path.join(this.tmpDir, 'worker-request.json');
    const script = [
      'const bundle = globalThis.FaijsFcstdNativeBundle;',
      "if (!bundle || typeof bundle.runWorker !== 'function') throw new Error('native bundle missing runWorker');",
      'return await bundle.runWorker();',
    ].join('\n');
    const heapEnv = Number(proc.env.FAIJS_NATIVE_OCCT_HEAP_BYTES);
    const nativeOcctHeapBytes = Number.isFinite(heapEnv) && heapEnv > 0 ? Math.floor(heapEnv) : 512 * 1024 * 1024;
    const request = {
      bundlePath: bundle,
      script,
      timeoutMs: 2147483647,
      suppressFinalOutput: true,
      globals: {
        cwd: proc.cwd(),
        env: this.fontPath ? { FAIJS_DEFAULT_FONT: this.fontPath } : {},
        planegcsWasmPath: planegcsPath,
        nativeOcctHeapBytes,
      },
    };
    fs.writeFileSync(requestPath, JSON.stringify(request), 'utf8');
    this.child = cp.spawn(exe, ['--request', requestPath], {
      cwd: proc.cwd(),
      env: { ...proc.env, ...(this.fontPath ? { FAIJS_DEFAULT_FONT: this.fontPath } : {}) },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.child.stdout.on('data', (chunk: Buffer) => this.onStdout(chunk));
    this.child.stderr.on('data', (chunk: Buffer) => {
      this.stderrTail = (this.stderrTail + chunk.toString('utf8')).slice(-16384);
    });
    this.child.on('error', (e: Error) => this.failAll(new Error(`faijs-native worker spawn failed: ${e.message}`)));
    this.child.on('exit', (code: number | null, signal: string | null) => {
      this.exited = true;
      const detail = this.stderrTail.trim();
      this.failAll(new Error(`faijs-native worker exited (code=${code} signal=${signal})${detail ? `: ${detail}` : ''}`));
    });
    this.setRef(false);
  }

  /** 空闲时不阻止 Node 进程退出；有在途请求时拉回事件循环引用。 */
  private setRef(on: boolean): void {
    const handles = [this.child, this.child.stdin, this.child.stdout, this.child.stderr];
    for (const h of handles) {
      if (!h) continue;
      try {
        if (on) h.ref?.();
        else h.unref?.();
      } catch { /* 已关闭的流忽略 */ }
    }
  }

  private onStdout(chunk: Buffer): void {
    let start = 0;
    while (true) {
      const nl = chunk.indexOf(0x0a, start);
      if (nl === -1) break;
      this.stdoutPending.push(chunk.subarray(start, nl));
      const line = Buffer.concat(this.stdoutPending).toString('utf8').trim();
      this.stdoutPending = [];
      start = nl + 1;
      if (line) this.onLine(line);
    }
    if (start < chunk.length) this.stdoutPending.push(chunk.subarray(start));
  }

  private onLine(line: string): void {
    let msg: any;
    try { msg = JSON.parse(line); } catch {
      this.stderrTail = (this.stderrTail + `\n[unparsable worker output] ${line.slice(0, 500)}`).slice(-16384);
      return;
    }
    const id = msg && typeof msg === 'object' && typeof msg.id === 'number' ? msg.id : undefined;
    if (id === undefined) {
      if (msg && msg.type === 'ready') return;
      if (msg && msg.type === 'error') {
        this.stderrTail = (this.stderrTail + `\n${msg.error?.message ?? JSON.stringify(msg)}`).slice(-16384);
      }
      return;
    }
    const p = this.pending.get(id);
    if (!p) return;
    this.pending.delete(id);
    if (p.timer) clearTimeout(p.timer);
    if (msg.ok) p.resolve(msg.result);
    else p.reject(new Error(msg.error?.message ?? `faijs-native worker error ${JSON.stringify(msg.error ?? msg)}`));
    if (this.pending.size === 0) this.setRef(false);
  }

  private failAll(err: Error): void {
    for (const [, p] of this.pending) {
      if (p.timer) clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
    this.setRef(false);
  }

  request<T>(method: string, params: Record<string, unknown>): Promise<T> {
    if (this.exited || this.closed) {
      return Promise.reject(new Error(`faijs-native worker is not running${this.stderrTail.trim() ? `: ${this.stderrTail.trim()}` : ''}`));
    }
    const id = this.nextId++;
    const timeoutMs = Number(proc.env.FAIJS_NATIVE_TIMEOUT_MS) > 0 ? Number(proc.env.FAIJS_NATIVE_TIMEOUT_MS) : 600000;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`faijs-native worker request '${method}' timed out after ${timeoutMs}ms${this.stderrTail.trim() ? `: ${this.stderrTail.trim()}` : ''}`));
      }, timeoutMs);
      try { timer.unref?.(); } catch { /* ignore */ }
      this.pending.set(id, { resolve, reject, timer });
      this.setRef(true);
      // C# 控制台 stdin 在 Windows 上不是 UTF-8（Console.In 按 OEM 代码页解码）：请求行只发
      // ASCII（非 ASCII 字符用 JSON \\uXXXX 转义），V8 内 JSON.parse 后还原原文。
      const line = JSON.stringify({ id, method, params }).replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`) + '\n';
      try {
        this.child.stdin.write(line, 'utf8');
      } catch (e) {
        this.pending.delete(id);
        clearTimeout(timer);
        this.setRef(this.pending.size > 0);
        reject(new Error(`faijs-native worker write failed: ${e instanceof Error ? e.message : String(e)}`));
      }
    });
  }

  /** 把请求里的资产字节落到 worker 临时目录，返回 key → 路径映射。 */
  stageAssets(assets: AssetBytesMap | undefined): { files: Record<string, string>; dir?: string } {
    if (!assets) return { files: {} };
    const keys = Object.keys(assets);
    if (keys.length === 0) return { files: {} };
    const dir = path.join(this.tmpDir, `assets-${this.assetSeq++}`);
    fs.mkdirSync(dir, { recursive: true });
    const files: Record<string, string> = {};
    keys.forEach((key, i) => {
      const bytes = assets[key]!;
      const file = path.join(dir, `${i}.bin`);
      fs.writeFileSync(file, bytes);
      files[key] = file;
    });
    return { files, dir };
  }

  cleanupAssets(staged: { dir?: string }): void {
    if (!staged.dir) return;
    try { fs.rmSync(staged.dir, { recursive: true, force: true }); } catch { /* 临时文件清理失败不影响结果 */ }
  }

  shutdown(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      if (!this.exited) {
        try { this.child.stdin.write(JSON.stringify({ id: 0, method: 'shutdown', params: {} }) + '\n'); } catch { /* ignore */ }
        try { this.child.stdin.end(); } catch { /* ignore */ }
        try { this.child.kill(); } catch { /* ignore */ }
      }
    } finally {
      this.failAll(new Error('faijs-native worker shut down'));
      try { fs.rmSync(this.tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }
}

let sharedExecutor: NativeExecutorImpl | null = null;

class NativeExecutorImpl implements NativeExecutor {
  private worker: Worker | null = null;
  private readonly exe: string;
  private readonly fontPath: string | undefined;
  private readonly planegcsPath: string;

  constructor(exe: string, fontPath: string | undefined, planegcsPath: string) {
    this.exe = exe;
    this.fontPath = fontPath;
    this.planegcsPath = planegcsPath;
  }

  private ensureWorker(): Worker {
    if (!this.worker) {
      const bundle = findNativeBundle();
      if (!bundle) throw new Error('faijs-native bundle not found (dist/to-fcstd/native-bundle.js); run npm run build');
      this.worker = new Worker(this.exe, bundle, this.fontPath, this.planegcsPath);
    }
    return this.worker;
  }

  async rehearse(args: NativeRehearseArgs): Promise<RehearsalFacts> {
    const worker = this.ensureWorker();
    const staged = worker.stageAssets(args.assets);
    try {
      const result = await worker.request<any>('rehearse', {
        code: args.code,
        params: args.params,
        selectorJobs: args.selectorJobs,
        assemblySolveJobs: args.assemblySolveJobs,
        statementOutputs: args.statementOutputs ? [...args.statementOutputs] : undefined,
        assets: staged.files,
      });
      return {
        shapes: new Map(result.shapes),
        statementShapes: new Map((result.statementShapes as [string, [string, import('./rehearse-core.js').ShapeFacts][]][]).map(([k, entries]) => [k, new Map(entries)])),
        outputs: result.outputs ?? [],
        failedAt: result.failedAt,
        scalars: new Map(result.scalars ?? []),
        edgeSelections: new Map(result.edgeSelections ?? []),
        faceSelections: new Map(result.faceSelections ?? []),
        assemblySolves: new Map(result.assemblySolves ?? []),
      };
    } finally {
      worker.cleanupAssets(staged);
    }
  }

  async exportLocalizedBreps(args: NativeLocalizedArgs): Promise<Map<string, string>> {
    const worker = this.ensureWorker();
    const staged = worker.stageAssets(args.assets);
    try {
      const pairs = await worker.request<[string, string][]>('exportLocalizedBreps', {
        code: args.code,
        params: args.params,
        specs: args.specs,
        assets: staged.files,
      });
      return new Map(pairs);
    } finally {
      worker.cleanupAssets(staged);
    }
  }

  async exportBuilderSketchBreps(args: NativeBuilderSketchArgs): Promise<(string | undefined)[]> {
    const worker = this.ensureWorker();
    const staged = worker.stageAssets(args.assets);
    try {
      const list = await worker.request<(string | null)[]>('exportBuilderSketchBreps', {
        code: args.code,
        params: args.params,
        specs: args.specs,
        assets: staged.files,
      });
      return list.map((v) => (v === null || v === undefined ? undefined : v));
    } finally {
      worker.cleanupAssets(staged);
    }
  }

  shutdown(): void {
    if (this.worker) {
      this.worker.shutdown();
      this.worker = null;
    }
  }
}

/**
 * 当前环境可用的 native 执行器；平台不支持或 runner/bundle 缺失时返回 null（由调用方按静态环境走 Node 路径）。
 */
export function getNativeExecutor(): NativeExecutor | null {
  if (proc.platform !== 'win32' || proc.arch !== 'x64') return null;
  const exe = findRunnerExe();
  if (!exe) return null;
  const bundle = findNativeBundle();
  if (!bundle) return null;
  const planegcsPath = findPlanegcsWasm(bundle);
  if (!planegcsPath) {
    throw new Error('faijs-native planegcs solver wasm not found (dist/to-fcstd/native-assets/planegcs.wasm); run npm run build');
  }
  if (!sharedExecutor) {
    sharedExecutor = new NativeExecutorImpl(exe, resolveDefaultFontPath(), planegcsPath);
    const cleanup = () => sharedExecutor?.shutdown();
    proc.once?.('exit', cleanup);
  }
  return sharedExecutor;
}

// HostLibs 仅类型占位，避免未使用导入告警（facade 负责 libs 回退判定）。
export type { HostLibs };
