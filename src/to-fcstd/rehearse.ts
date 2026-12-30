/**
 * 转换期求值（rehearsal）：在 faijs 运行时（BREP/OCCT）里执行一次脚本，
 * 收集转换所需的「事实」——每个变量的 Shape 包围盒/网格体积、以及 BREP 文本。
 *
 * 铁律说明：执行发生在转换期，只用于给已由静态映射表判定的节点填值/写 Shape 缓存/
 * 做几何校验，不作为「发射后再看对不对」的试错；执行失败直接如实报错。
 */
import { createRuntime } from '@faicad/faijs/cad-runtime/runtime';
import type { HostPorts } from '@faicad/faijs/cad-runtime/ports';
import type { LibNamespace } from '@faicad/faijs/runtime-state';
// `@faicad/faijs-mesh` 已并入 `@faicad/faijs-all`（不再单独发布），网格端口从聚合包的 bundled 子路径导入。
import { createNodeMeshPorts } from '@faicad/faijs-all/dist-bundled/faijs-mesh/node.js';
import { asPartName } from '@faicad/faijs/identity';
import { initOcctWasm, getOcctKernel } from '@faicad/faijs/occt-kernel/occtKernel';
import type { Shape } from '@faicad/faijs/shape/types';
import { brepOf, getSlot } from '@faicad/faijs/shape';
import { getBrepApi } from '@faicad/faijs/brep/handle-bridge';
import { resolveEdgeSelection, subShapeHandles, resolveStepHandles } from '@faicad/faijs/api/cadquery-selectors';
import { journalOfShape, sameRole } from '@faicad/faijs/topology/journal';
import { NodeFontProvider } from '@faicad/faijs/node';
import { setFontLoader } from '@faicad/faijs/brep/text/fontRegistry';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

function resolveDefaultFontPath(): string | undefined {
  const candidates = [
    process.env.FAIJS_DEFAULT_FONT,
    fileURLToPath(new URL('../../node_modules/@faicad/faijs/dist/assets/fonts/OpenSans-Regular.ttf', import.meta.url)),
    fileURLToPath(new URL('../../node_modules/@faicad/faijs/assets/fonts/OpenSans-Regular.ttf', import.meta.url)),
    resolve(process.cwd(), '../faijs/packages/core/src/assets/fonts/OpenSans-Regular.ttf'),
    'C:\\Windows\\Fonts\\arial.ttf',
    'C:\\Windows\\Fonts\\segoeui.ttf',
    '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
    '/System/Library/Fonts/Supplemental/Arial.ttf',
  ];
  return candidates.find((p) => typeof p === 'string' && p.length > 0 && existsSync(p));
}

export interface ShapeFacts {
  /** 网格三角化后的体积（mm³，绝对值）。 */
  volume: number;
  /** 包围盒 [xmin,ymin,zmin,xmax,ymax,zmax]。 */
  bbox: [number, number, number, number, number, number];
  /** cad.exportBrep 文本（OCCT BREP，FCStd 的 .brp 成员同格式）。 */
  brep?: string;
  /** OCCT BRepCheck 判定无效（典型：布尔近平行/共面在 occt-wasm 返回退化结果）→ 不得写缓存发货。 */
  invalid?: boolean;
}

export interface RehearsalFacts {
  /** 变量名 → 形状事实（最终输出，仅 Shape 输出）。 */
  shapes: Map<string, ShapeFacts>;
  /**
   * 逐语句输出快照：stmtId → (变量名 → 形状事实)。
   * 变量被重赋值时同一变量名会对应多个节点，必须按产生该值的语句取事实与 BREP，
   * 不能拿最终输出顶替中间版本。
   */
  statementShapes: Map<string, Map<string, ShapeFacts>>;
  /** 输出变量名集合。 */
  outputs: string[];
  /** 执行失败信息（如有）。 */
  failedAt?: { index: number; callee: string; message: string; lineNo?: number };
  /** 非 Shape 的活跃值（如查询结果）。 */
  scalars: Map<string, unknown>;
  /** 选择器字符串 → 基体子形状枚举 1 起序号（按 job.selectors 顺序）。 */
  edgeSelections: Map<string, EdgeSelectionFact>;
  faceSelections: Map<string, EdgeSelectionFact>;
  /** cad.topo 语句输出变量 → 转换期在 live 基体 journal 上解析出的 1 起子元素序号。 */
  topoSelections?: Map<string, TopoSelectionFact>;
  /** 装配 `solve()/do_assemble()` 语句（stmtId）→ 求解前的成员刚体位姿（转换期从 live assembly 捕获）。 */
  assemblySolves: Map<string, AssemblySolveFact>;
}

export interface TopoSelectionFact {
  kind: 'face' | 'edge' | 'vertex';
  ordinal: number;
  error?: string;
}

export interface AssemblyTransformFact {
  index: number;
  /** [x,y,z,w] */
  quaternion: [number, number, number, number];
  pivot: [number, number, number];
  translation: [number, number, number];
  /** 3x3 row-major. */
  rotationMatrix: number[];
}

export interface AssemblySolveFact {
  assemblyVar: string;
  memberNames: string[];
  transforms: AssemblyTransformFact[];
  kinematics?: unknown;
  error?: string;
}

export interface AssemblySolveJob {
  stmtId: string;
  receiver: string;
}

export interface EdgeSelectorJob {
  stmtId: string;
  baseVar: string;
  kind?: 'edge' | 'face';
  selectors: string[];
}

export interface EdgeSelectionFact {
  selections: number[][];
  error?: string;
}

let occtReady: Promise<unknown> | null = null;
function ensureOcct(): Promise<unknown> {
  if (!occtReady) occtReady = initOcctWasm();
  return occtReady;
}

/** 转换期资产表：key（Faijs AssetResolver 的 asset 名，如 `PartShape1`）→ BREP 字节。 */
export type AssetBytesMap = Record<string, Uint8Array>;

function assetLookupKeys(key: string): string[] {
  const normalized = key.replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/^assets\//, '');
  const base = normalized.split('/').pop() ?? normalized;
  const strip = (s: string) => s.replace(/\.(?:brp|brep|step|stp)$/i, '');
  return [...new Set([normalized, base, strip(normalized), strip(base)])];
}


function buildAssetResolver(assets: AssetBytesMap) {
  const normalized = new Map<string, Uint8Array>();
  for (const [k, v] of Object.entries(assets)) {
    for (const alias of assetLookupKeys(k)) normalized.set(alias, v);
  }
  const lookup = (key: string): Uint8Array | undefined => {
    for (const alias of assetLookupKeys(key)) {
      const hit = normalized.get(alias);
      if (hit) return hit;
    }
    return undefined;
  };
  const toArrayBuffer = (u8: Uint8Array): ArrayBuffer => {
    const copy = new Uint8Array(u8.byteLength);
    copy.set(u8);
    return copy.buffer;
  };
  return {
    async resolveByKey(key: string): Promise<{ bytes: ArrayBuffer; format?: string }> {
      const u8 = lookup(key);
      if (!u8) throw new Error(`asset not found: ${key}`);
      return { bytes: toArrayBuffer(u8), format: 'brep' };
    },
    async resolveFile(path: string): Promise<ArrayBuffer> {
      const u8 = lookup(path);
      if (!u8) throw new Error(`asset not found: ${path}`);
      return toArrayBuffer(u8);
    },
    async resolveUrl(url: string): Promise<ArrayBuffer> {
      throw new Error(`asset url resolution unsupported in converter: ${url}`);
    },
  };
}

function ports(assets?: AssetBytesMap): HostPorts {
  if (!fontProvider) {
    const defaultFontPath = resolveDefaultFontPath();
    fontProvider = new NodeFontProvider(defaultFontPath ? { defaultFontPath } : undefined);
    setFontLoader(fontProvider);
  }
  if (!meshPorts) meshPorts = createNodeMeshPorts();
  const base = {
    events: { emit: () => {} }, fonts: fontProvider, hostEnv: 'node',
    ...meshPorts,
  } as HostPorts & { assets?: unknown };
  if (assets) base.assets = buildAssetResolver(assets);
  return base;
}

let fontProvider: NodeFontProvider | null = null;
let meshPorts: ReturnType<typeof createNodeMeshPorts> | null = null;

/** 宿主注入口的自定义库表（faijs 第三方库注册通道；`mylib` 等由转换调用方提供）。 */
export type HostLibs = Record<string, LibNamespace>;

/**
 * 干净 BREP 导出：先经 occt-wasm `copy()` 复制出**不带 triangulation** 的几何再 `toBREP`。
 *
 * 为什么不能直接用 `cad.exportBrep`/`exportBrep`：faijs eager 三角化会把三角网挂到
 * TShape 上，而 OCCT `toBREP` 连同 triangulation 一起序列化——大网格资产（076：
 * positions≈13.6M）会让文本超过 V8 单字符串上限 0x1fffffe8，抛
 * `RangeError: Cannot create a string longer than 0x1fffffe8 characters`。
 * `copy()`（BRepBuilderAPI_Copy 默认不复制 triangulation）产出 hasTriangulation=false
 * 的副本（076 实测 toBREP 长度 3,680,408，与源文件一致），用完立即 release。
 */
function exportCleanBrep(shape: Shape): string {
  const handle = brepOf(shape) as never;
  if (handle === undefined || handle === null) {
    throw new Error('E_EXPORT_BREP_NO_BREP: shape has no BREP handle');
  }
  const kernel = getOcctKernel();
  const clean = kernel.copy(handle);
  try {
    const text = kernel.toBREP(clean);
    if (typeof text !== 'string' || text.length === 0) {
      throw new Error('E_EXPORT_BREP_EMPTY: occt toBREP produced no text');
    }
    return text;
  } finally {
    try { kernel.release(clean); } catch { /* 句柄已释放/失效，忽略 */ }
  }
}

/** 读运行期持久 ctx 变量（DirectExecutor.getCtxVar 的安全包装；无执行器时 undefined）。 */
function liveVar(rt: unknown, name: string): unknown {
  const de = (rt as { directExecutor?: { getCtxVar?: (n: string) => unknown } }).directExecutor;
  return typeof de?.getCtxVar === 'function' ? de.getCtxVar(name) : undefined;
}

/** 三角网格体积（绝对值）与包围盒。 */
function shapeMetrics(s: Shape): { volume: number; bbox: [number, number, number, number, number, number] } {
  // BREP 链上的形状优先走 OCCT 精确度量（体积与包围盒同 FreeCAD 同源）；
  // 网格三角化的有符号四面体体积对非封闭壳（如 imported 开壳）不成立，bbox 也有网格弦差。
  const handle = brepOf(s) as never;
  if (handle !== undefined && handle !== null) {
    const kernel = getBrepApi();
    let exactVolume: number | undefined;
    let exactBbox: [number, number, number, number, number, number] | undefined;
    try {
      const v = Number(kernel.getVolume(handle));
      if (Number.isFinite(v)) exactVolume = Math.abs(v);
    } catch { /* fall through to mesh */ }
    try {
      const b = kernel.getBoundingBox(handle);
      if ([b.xmin, b.ymin, b.zmin, b.xmax, b.ymax, b.zmax].every((x) => Number.isFinite(x))) {
        exactBbox = [b.xmin, b.ymin, b.zmin, b.xmax, b.ymax, b.zmax];
      }
    } catch { /* fall through to mesh */ }
    if (exactVolume !== undefined && exactBbox !== undefined) {
      return { volume: exactVolume, bbox: exactBbox };
    }
  }
  const { positions, indices } = s;
  if (!positions || !indices) {
    const kids = (s as unknown as { children?: Shape[] }).children;
    if (Array.isArray(kids) && kids.length > 0) {
      let volume = 0;
      let xmin = Infinity, ymin = Infinity, zmin = Infinity;
      let xmax = -Infinity, ymax = -Infinity, zmax = -Infinity;
      for (const kid of kids) {
        const m = shapeMetrics(kid);
        volume += m.volume;
        xmin = Math.min(xmin, m.bbox[0]); ymin = Math.min(ymin, m.bbox[1]); zmin = Math.min(zmin, m.bbox[2]);
        xmax = Math.max(xmax, m.bbox[3]); ymax = Math.max(ymax, m.bbox[4]); zmax = Math.max(zmax, m.bbox[5]);
      }
      return { volume, bbox: [xmin, ymin, zmin, xmax, ymax, zmax] };
    }
    return { volume: 0, bbox: [0, 0, 0, 0, 0, 0] };
  }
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

/** 形状事实构造：精确度量 + BREP 文本 + BRepCheck 拦截（open wire 不判 invalid）。 */
function shapeFactsOf(shape: Shape, label: string): ShapeFacts {
  const m = shapeMetrics(shape);
  const fact: ShapeFacts = { volume: m.volume, bbox: m.bbox };
  const handle = brepOf(shape) as never;
  if (handle !== undefined && handle !== null) {
    try {
      const kernel = getBrepApi();
      // 只对含 solid 的 3D 结果做 BRepCheck 拦截；开放线框/草图 wire 的
      // isValid=false 是正常拓扑状态（例：sketchOnPlane as:'wire' 样条裁剪）。
      if (kernel.getSubShapes(handle, 'solid').length > 0 && !kernel.isValid(handle)) fact.invalid = true;
    } catch { /* 无法判定不算无效，保留既有路径 */ }
  }
  // 纯结构 compound（group/assembly）没有自己的 BREP 句柄，跳过 exportBrep；
  // 中间快照也可能是 mesh-only 视图（builder 中间态），同样不强行 exportBrep。
  if (shape.positions && shape.indices && handle !== undefined && handle !== null) {
    const brep = exportCleanBrep(shape);
    if (typeof brep !== 'string' || brep.length === 0) {
      throw new Error(`exportBrep returned no BREP text for shape '${label}'`);
    }
    fact.brep = brep;
  }
  return fact;
}

function isShapeLike(v: unknown): v is Shape {
  return !!v && typeof v === 'object' && (
    typeof (v as { positions?: unknown }).positions !== 'undefined'
    || Array.isArray((v as { children?: unknown }).children)
  );
}

interface LiveTopoKeyLike {
  kind: 'face' | 'edge' | 'vertex';
  origin: unknown;
  role: unknown;
}

function isLiveTopoKey(v: unknown): v is LiveTopoKeyLike {
  if (!v || typeof v !== 'object') return false;
  const rec = v as Record<string, unknown>;
  return (rec.kind === 'face' || rec.kind === 'edge' || rec.kind === 'vertex')
    && isShapeLike(rec.origin)
    && rec.role !== null && typeof rec.role === 'object';
}

/**
 * Resolve the live ordinal of a runtime TopoKey returned by cad.topo.
 *
 * cad.topo already verified the role exists uniquely on the origin Shape's
 * journal; we re-read the effective overlay view (top→parent, first-seen role
 * wins, kind-qualified tombstones block parents) to obtain its 0-based ordinal.
 * Fail closed on split/ambiguous/missing roles.
 */
function resolveLiveTopoKeyOrdinal(key: LiveTopoKeyLike): TopoSelectionFact {
  try {
    const journal = journalOfShape(key.origin as never) as unknown as {
      faceDeltas?: ReadonlyMap<unknown, ReadonlyMap<string, { role?: unknown; ordinals?: readonly number[]; state?: string }>>;
      edgeDeltas?: ReadonlyMap<unknown, ReadonlyMap<string, { role?: unknown; ordinals?: readonly number[]; state?: string }>>;
      vertexDeltas?: ReadonlyMap<unknown, ReadonlyMap<string, { role?: unknown; ordinals?: readonly number[]; state?: string }>>;
      removed?: ReadonlyMap<unknown, ReadonlySet<string>>;
      noTracking?: boolean;
      parent?: unknown;
    } | undefined;
    if (!journal) return { kind: key.kind, ordinal: 0, error: 'no-journal' };
    if (journal.noTracking === true) return { kind: key.kind, ordinal: 0, error: 'no-tracking-journal' };
    const deltaOf = (layer: typeof journal) =>
      key.kind === 'face' ? layer.faceDeltas : key.kind === 'edge' ? layer.edgeDeltas : layer.vertexDeltas;
    const prefix = `${key.kind}\0`;
    const seen = new Map<unknown, Map<string, { role?: unknown; ordinals?: readonly number[]; state?: string }>>();
    const blocked = new Map<unknown, Set<string>>();
    for (let layer: typeof journal = journal; layer; layer = layer.parent as typeof journal) {
      for (const [origin, tombs] of layer.removed ?? []) {
        for (const tomb of tombs) {
          if (!tomb.startsWith(prefix)) continue;
          const roleKey = tomb.slice(prefix.length);
          if (seen.get(origin)?.has(roleKey) === true) continue;
          let set = blocked.get(origin);
          if (!set) {
            set = new Set();
            blocked.set(origin, set);
          }
          set.add(roleKey);
        }
      }
      for (const [origin, roles] of deltaOf(layer) ?? []) {
        let seenForOrigin = seen.get(origin);
        const blockedForOrigin = blocked.get(origin);
        for (const [roleKey, entity] of roles) {
          if (seenForOrigin?.has(roleKey) === true || blockedForOrigin?.has(roleKey) === true) continue;
          if (!seenForOrigin) {
            seenForOrigin = new Map();
            seen.set(origin, seenForOrigin);
          }
          seenForOrigin.set(roleKey, entity);
        }
      }
    }
    const matches: { role?: unknown; ordinals?: readonly number[]; state?: string }[] = [];
    for (const roles of seen.values()) {
      for (const entity of roles.values()) {
        if (entity.role !== undefined) {
          try {
            if (sameRole(entity.role as never, key.role as never)) matches.push(entity);
          } catch { /* uncomparable role */ }
        }
      }
    }
    if (matches.length !== 1) return { kind: key.kind, ordinal: 0, error: `role-matches:${matches.length}` };
    const entity = matches[0]!;
    if (entity.state !== 'alive' || !Array.isArray(entity.ordinals) || entity.ordinals.length !== 1) {
      return { kind: key.kind, ordinal: 0, error: 'role-ambiguous-or-split' };
    }
    const ordinal0 = entity.ordinals[0]!;
    if (!Number.isInteger(ordinal0) || ordinal0 < 0) {
      return { kind: key.kind, ordinal: 0, error: `bad-ordinal:${String(ordinal0)}` };
    }
    return { kind: key.kind, ordinal: ordinal0 + 1 };
  } catch (e) {
    return { kind: key.kind, ordinal: 0, error: e instanceof Error ? e.message : String(e) };
  }
}

/** 递归判断值是否包含形状对象（用于避免把运行时 Shape 当成标量进 scalars）。 */
function containsShapeLike(v: unknown, depth = 0, seen = new Set<object>()): boolean {
  if (isShapeLike(v)) return true;
  if (!v || typeof v !== 'object' || depth > 4) return false;
  if (seen.has(v)) return false;
  seen.add(v);
  if (Array.isArray(v)) return v.some((x) => containsShapeLike(x, depth + 1, seen));
  try {
    for (const val of Object.values(v as object)) {
      if (containsShapeLike(val, depth + 1, seen)) return true;
    }
  } catch { /* 不可枚举对象按无形状处理 */ }
  return false;
}

/**
 * 执行 faijs 源码，采集全部变量的形状事实与 BREP 文本。
 *
 * @param code faijs 源码
 * @param params 参数覆盖（参数特化）
 * @param statementOutputs 语句 id → 输出变量名（用于逐语句快照与执行前选择器解析；重赋值场景必需）
 */
export async function rehearse(
  code: string,
  params?: Record<string, unknown>,
  selectorJobs?: EdgeSelectorJob[],
  assets?: AssetBytesMap,
  assemblySolveJobs?: AssemblySolveJob[],
  statementOutputs?: Map<string, string[]>,
  libs?: HostLibs,
  topoVarNames?: ReadonlySet<string>,
): Promise<RehearsalFacts> {
  await ensureOcct();
  const out: RehearsalFacts = {
    shapes: new Map(), statementShapes: new Map(), outputs: [], scalars: new Map(),
    edgeSelections: new Map(), faceSelections: new Map(), topoSelections: new Map(),
    assemblySolves: new Map(),
  };
  type LiveReader = {
    directExecutor?: {
      getCtxVar?: (name: string) => unknown;
      ctx?: Record<string, unknown>;
    };
  };
  const readerOf = (rt: unknown): ((name: string) => unknown) | undefined =>
    (rt as LiveReader).directExecutor?.getCtxVar?.bind((rt as LiveReader).directExecutor);

  // 选择器字符串解析（fillet/chamfer/shell 拓扑对齐）：基体子形状枚举序 = faijs/FreeCAD 的 TopExp 序，
  // 解析出实际选中 edge 句柄后回查 `getSubShapes(edge)` 序号（1 起）。
  const settleSelectorJob = (job: EdgeSelectorJob, shape: Shape): void => {
    const fact: EdgeSelectionFact = { selections: [] };
    const kind = job.kind ?? 'edge';
    try {
      const kernel = getBrepApi();
      const owner = brepOf(shape) as never;
      const allSub = subShapeHandles(owner, kind);
      for (const sel of job.selectors) {
        const chosen = (kind === 'face'
          ? resolveStepHandles(owner, 'face', sel)
          : resolveEdgeSelection(shape, sel)) as unknown[];
        const indices: number[] = [];
        for (const h of chosen) {
          const idx = allSub.findIndex((e) => kernel.isSame(e, h as never));
          if (idx >= 0 && !indices.includes(idx + 1)) indices.push(idx + 1);
        }
        fact.selections.push(indices);
      }
    } catch (e) {
      fact.error = e instanceof Error ? e.message : String(e);
    }
    (kind === 'face' ? out.faceSelections : out.edgeSelections).set(job.stmtId, fact);
  };

  // 第 1 趟：原样执行，得知哪些输出变量是 Shape（outputs）。
  const rt1 = createRuntime(ports(assets), libs ? { ...libs } : undefined);
  const readLive = readerOf(rt1);
  const solveJobs = new Map((assemblySolveJobs ?? []).map((j) => [j.stmtId, j]));
  const selectorJobsByStmt = new Map<string, EdgeSelectorJob[]>();
  for (const job of selectorJobs ?? []) {
    const list = selectorJobsByStmt.get(job.stmtId) ?? [];
    list.push(job);
    selectorJobsByStmt.set(job.stmtId, list);
  }
  let snapshotError: unknown;
  const needBefore = solveJobs.size > 0 || selectorJobsByStmt.size > 0;
  const beforeStatement = needBefore
    ? (stmtId: string) => {
      const job = solveJobs.get(stmtId);
      if (job) {
        const fact: AssemblySolveFact = { assemblyVar: job.receiver, memberNames: [], transforms: [] };
        try {
          const live = readLive?.(job.receiver);
          const slot = live ? getSlot(live as never) : undefined;
          const behavior = (slot as unknown as { behavior?: {
            memberNames?: string[];
            solveDetailed?: () => { transforms?: AssemblyTransformFact[]; kinematics?: unknown };
          } } | undefined)?.behavior;
          if (!behavior || typeof behavior.solveDetailed !== 'function') {
            fact.error = 'assembly-behavior-missing';
          } else {
            const solved = behavior.solveDetailed();
            fact.memberNames = [...(behavior.memberNames ?? [])];
            fact.transforms = solved.transforms ?? [];
            fact.kinematics = solved.kinematics;
          }
        } catch (e) {
          fact.error = e instanceof Error ? e.message : String(e);
        }
        out.assemblySolves.set(stmtId, fact);
      }
      const selectorList = selectorJobsByStmt.get(stmtId);
      if (selectorList) {
        for (const sj of selectorList) {
          const live = readLive?.(sj.baseVar);
          // 关键：取语句执行前的 live 值（重赋值时同名变量此前是上一版本），不再对最终输出取值。
          if (isShapeLike(live)) settleSelectorJob(sj, live);
        }
      }
    }
    : undefined;
  const afterStatement = statementOutputs || topoVarNames
    ? (stmtId: string) => {
      if (snapshotError !== undefined) return;
      const vars = statementOutputs?.get(stmtId) ?? [];
      if (vars.length > 0) {
        const snap = new Map<string, ShapeFacts>();
        for (const v of vars) {
          const live = readLive?.(v);
          if (!isShapeLike(live)) continue;
          try {
            snap.set(v, shapeFactsOf(live, `${v}@${stmtId}`));
          } catch (e) {
            snapshotError = e;
            return;
          }
        }
        if (snap.size > 0) out.statementShapes.set(stmtId, snap);
      }
      if (topoVarNames) {
        for (const v of topoVarNames) {
          const live = readLive?.(v);
          if (!isLiveTopoKey(live)) continue;
          out.topoSelections?.set(v, resolveLiveTopoKeyOrdinal(live));
        }
      }
    }
    : undefined;
  const execOpts: Record<string, unknown> = {};
  if (params) execOpts.params = params;
  if (beforeStatement) execOpts.beforeStatement = beforeStatement;
  if (afterStatement) execOpts.afterStatement = afterStatement;
  const res1 = await rt1.execute(code, (Object.keys(execOpts).length > 0 ? execOpts : undefined) as Parameters<typeof rt1.execute>[1]);
  if (res1.failedAt) {
    out.failedAt = res1.failedAt;
    return out;
  }
  if (snapshotError !== undefined) throw snapshotError;
  const shapeNames: string[] = [];
  for (const key of res1.outputs.keys()) {
    const name = String(key);
    const shape = res1.outputs.get(asPartName(name)) as Shape;
    out.shapes.set(name, shapeFactsOf(shape, name));
    out.outputs.push(name);
    shapeNames.push(name);
  }
  if (res1.activeValues) {
    for (const [k, v] of res1.activeValues as Map<string, unknown>) {
      if (!(v && typeof v === 'object' && 'positions' in (v as object))) out.scalars.set(String(k), v);
    }
  }
  // 运行上下文保留全部顶层变量（含纯 JS 常量 / 派生数组对象）；这些值是转换期
  // 已确定的标量，后续计划期解析参数时可直接使用。形状对象与含形状容器不进 scalars。
  const liveCtx = (rt1 as unknown as LiveReader).directExecutor?.ctx;
  if (liveCtx && typeof liveCtx === 'object') {
    for (const [k, v] of Object.entries(liveCtx)) {
      if (v === undefined || typeof v === 'function') continue;
      if (containsShapeLike(v)) {
        // autoHeal 等返回 { shape, report } 包装对象：把内层 shape 事实登记为 `<var>.shape`。
        if (v && typeof v === 'object' && !Array.isArray(v)) {
          const rec = v as Record<string, unknown>;
          if (isShapeLike(rec.shape)) {
            try {
              out.shapes.set(`${k}.shape`, shapeFactsOf(rec.shape, `${k}.shape`));
            } catch { /* 无法导出时交由计划期显式 gap */ }
          }
        }
        continue;
      }
      out.scalars.set(String(k), v);
    }
  }

  // 兜底：未提供 statementOutputs（或 hook 未触发）时，仍按最终输出解析选择器。
  if (selectorJobs && selectorJobs.length > 0) {
    for (const job of selectorJobs) {
      const kind = job.kind ?? 'edge';
      const settled = (kind === 'face' ? out.faceSelections : out.edgeSelections).has(job.stmtId);
      if (settled) continue;
      const shape = res1.outputs.get(asPartName(job.baseVar)) as Shape | undefined;
      if (!shape) continue;
      settleSelectorJob(job, shape);
    }
  }

  return out;
}

/**
 * 覆盖 Placement 节点的局部 BREP 导出：把世界系 Shape 用逆 Placement 还原到局部系后 exportBrep。
 *
 * 为什么需要（2 实测）：FreeCAD `Part::Feature` 系对象读盘时用 Shape 缓存里的
 * TopLoc_Location 覆盖 `Placement` 属性；缓存若是世界系烘焙（Location 0），
 * 带 pnt 的图元重算后 Placement 会丢。所以缓存必须写成「局部分 + Location=Placement」，
 * 这里先拿局部几何（Location 0），再由 {@link applyBrepLocation} 注入 Location。
 */
export async function exportLocalizedBreps(
  code: string,
  params: Record<string, unknown> | undefined,
  specs: { varName: string; placement: { px: number; py: number; pz: number; q0: number; q1: number; q2: number; q3: number } }[],
  assets?: AssetBytesMap,
  libs?: HostLibs,
): Promise<Map<string, string>> {
  await ensureOcct();
  const out = new Map<string, string>();
  if (specs.length === 0) return out;
  const lines: string[] = [];
  specs.forEach((s, i) => {
    const inv = inversePlacement(s.placement);
    lines.push(
      `const __fc_loc_${i} = cad.place(${s.varName}, { rotation: [${inv.rotation.join(', ')}], position: [${inv.position.join(', ')}] })`,
    );
  });
  const rt = createRuntime(ports(assets), libs ? { ...libs } : undefined);
  const res = await rt.execute(`${code}\n${lines.join('\n')}\n`, params ? { params } : undefined);
  if (res.failedAt) {
    throw new Error(`faijs localization pass failed at ${res.failedAt.callee}: ${res.failedAt.message}`);
  }
  // BREP 文本导出放到执行之后、在 TS 侧 clean-copy：DSL 里 eager 三角化过的 Shape
  // 直接 exportBrep 会把 triangulation 一起序列化（见 exportCleanBrep 注释）。
  specs.forEach((s, i) => {
    const live = liveVar(rt, `__fc_loc_${i}`);
    if (!isShapeLike(live)) return;
    out.set(s.varName, exportCleanBrep(live as Shape));
  });
  return out;
}

/**
 * 隐式草图（beginSketch 终端，无 JS 变量）的局部 BREP 导出：
 * builder 的 `build()` 幂等，可在原脚本末尾追加 `<builderVar>.build()` 取面形状，
 * 再按 Placement 逆变换导出局部 BREP（Location 0；随后由 applyBrepLocation 注入 Placement）。
 */
export async function exportBuilderSketchBreps(
  code: string,
  params: Record<string, unknown> | undefined,
  specs: { builderVar: string; placement: { px: number; py: number; pz: number; q0: number; q1: number; q2: number; q3: number } }[],
  assets?: AssetBytesMap,
  libs?: HostLibs,
): Promise<(string | undefined)[]> {
  await ensureOcct();
  if (specs.length === 0) return [];
  const lines: string[] = [];
  specs.forEach((s, i) => {
    const inv = inversePlacement(s.placement);
    lines.push(`const __fc_bsk_${i} = ${s.builderVar}.build()`);
    lines.push(
      `const __fc_bloc_${i} = cad.place(__fc_bsk_${i}, { rotation: [${inv.rotation.join(', ')}], position: [${inv.position.join(', ')}] })`,
    );
  });
  const rt = createRuntime(ports(assets), libs ? { ...libs } : undefined);
  const res = await rt.execute(`${code}\n${lines.join('\n')}\n`, params ? { params } : undefined);
  if (res.failedAt) {
    throw new Error(`faijs implicit-sketch pass failed at ${res.failedAt.callee}: ${res.failedAt.message}`);
  }
  // 同 exportLocalizedBreps：BREP 导出放到执行之后、TS 侧 clean-copy，避开 triangulation 膨胀。
  return specs.map((_, i) => {
    const live = liveVar(rt, `__fc_bloc_${i}`);
    if (!isShapeLike(live)) return undefined;
    const brep = exportCleanBrep(live as Shape);
    return brep.length > 0 ? brep : undefined;
  });
}

/** 四元数 (x,y,z,w) → 旋转矩阵行主序 3x3。 */
function rotMatrix(q0: number, q1: number, q2: number, q3: number): number[] {
  const x = q0, y = q1, z = q2, w = q3;
  return [
    1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w),
    2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
    2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y),
  ];
}

/** Placement 逆变换（旋转取共轭，平移取 R⁻¹·(-p)）。 */
function inversePlacement(p: { px: number; py: number; pz: number; q0: number; q1: number; q2: number; q3: number }): {
  rotation: [number, number, number, number];
  position: [number, number, number];
} {
  const rotation: [number, number, number, number] = [-p.q0, -p.q1, -p.q2, p.q3];
  const r = rotMatrix(rotation[0], rotation[1], rotation[2], rotation[3]);
  const x = -p.px, y = -p.py, z = -p.pz;
  return {
    rotation,
    position: [r[0]! * x + r[1]! * y + r[2]! * z, r[3]! * x + r[4]! * y + r[5]! * z, r[6]! * x + r[7]! * y + r[8]! * z],
  };
}

/**
 * 给 OCCT V3 BREP 文本注入顶层 TopLoc_Location = Placement。
 *
 * V3 头部的 `Locations 0` 扩成 1 条刚体矩阵，并把末尾顶层引用 `+1 0` 的
 * location 索引改成 1（实测 FreeCAD 读回后 Shape.Location 即该 Placement）。
 */
export function applyBrepLocation(
  brep: string,
  p: { px: number; py: number; pz: number; q0: number; q1: number; q2: number; q3: number },
): string {
  if (!brep.includes('Locations 0\n')) throw new Error('applyBrepLocation: expected V3 BREP with Locations 0');
  const r = rotMatrix(p.q0, p.q1, p.q2, p.q3);
  const f = (v: number) => v.toFixed(15);
  const matrix =
    `Locations 1\n1\n` +
    `${f(r[0]!)} ${f(r[1]!)} ${f(r[2]!)} ${f(p.px)}\n` +
    `${f(r[3]!)} ${f(r[4]!)} ${f(r[5]!)} ${f(p.py)}\n` +
    `${f(r[6]!)} ${f(r[7]!)} ${f(r[8]!)} ${f(p.pz)}\n`;
  let out = brep.replace('Locations 0\n', matrix);
  if (!/(\+1\s+)0(\s*)$/.test(out)) throw new Error('applyBrepLocation: root shape reference not found at end of BREP');
  out = out.replace(/(\+1\s+)0(\s*)$/, (_m, a: string, b: string) => `${a}1${b}`);
  return out;
}
