/**
 * 候选侧逐根 BRep 导出（TruthContract v2；开发/CI 判定只用）。
 *
 * 发布运行时只用 faijs/occt-wasm 现场执行生成产物并导出每个根的 BREP；
 * 不调用 FreeCAD、不查预置表。导出结果连同 rootName → 变量名映射写入
 * `roots/<stem>/root-manifest.json`，供 `p1-parity-judge.ts --contract v2`
 * 和 `parity-judge-fc.py` 逐根同核判定。
 */
import '@faicad/faijs';
import { createNodePorts, createFsProjectLoader } from '@faicad/faijs/node';
import { createRuntime } from '@faicad/faijs/cad-runtime/runtime';
import { registerOcctBrepEngine } from '@faicad/faijs/brep/engine/adapters/occt';
import { createOcctPrimitives } from '@faicad/faijs/occt-kernel/occt-primitives';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hasTopLevelDeclarations, pruneSourceToVars } from '../src/source-prune.js';
export { pruneSourceToVars } from '../src/source-prune.js';

export interface RootBrepRow {
  name: string;
  variable: string;
  file: string;
  sha256: string;
  /**
   * Pure L3′ pass-through (plan P2-3): the root is a bare
   * `cad.import_brep({ asset })` with no transform, so the candidate artifact
   * is the raw source `.brp` member copied byte-for-byte instead of an
   * occt-wasm re-serialization (which drifts optimalBoundingBox by ~2.5e-4
   * and turns provably identical shapes into NEAR).
   */
  byteExact?: boolean;
  sourceShapeMember?: string;
  /**
   * 源档保存态 Shape 为零拓扑空 compound（转换侧 preserved-only
   * `empty-shape-asset`，无变量）：候选根清单仍需保留同名根条目（manifest 与
   * truth 根集合对齐，judge 对该根记 SOURCE-GAP 不可读而非 missing-root），
   * 这里原样写出源成员字节作为空根占位。
   */
  emptyShape?: boolean;
}

export interface PassThroughInfo {
  /** asset key without `assets/` prefix and `.brp` suffix (as in `cad.import_brep({ asset })`) */
  asset: string;
  /** source member name in the FCStd (e.g. `PartShape.brp`) */
  sourceMember: string;
}

export interface AggregateBrepRow {
  variable: string;
  file: string;
  sha256: string;
}

export interface CandidateBreps {
  roots: RootBrepRow[];
  aggregate: AggregateBrepRow | null;
  /** docRoots 指定时映射不到候选变量或未能导出 BREP 的根（审计） */
  missingRoots?: string[];
}

/** 从入口源码文本收集所有声明过的变量名（let/const 与 import 绑定）。 */
function declaredVariableNames(source: string): Set<string> {
  const names = new Set<string>();
  for (const m of source.matchAll(/^(?:let|const)\s+(\w+)\s*=/gm)) names.add(m[1]!);
  for (const m of source.matchAll(/^import\s*\{([^}]+)\}\s*from\s*['"][^'"]+['"]/gm)) {
    for (const s of m[1]!.split(',')) {
      const v = s.trim().split(/\s+as\s+/).pop()?.trim();
      if (v) names.add(v);
    }
  }
  return names;
}

/** 从生成的入口源码恢复 rootName → 候选运行时变量名。 */
export function rootVariableMap(
  mainSource: string,
  available: ReadonlySet<string>,
): Map<string, string> {
  const out = new Map<string, string>();
  // Body 模块：import { Body_out } from './Body.faijs'
  // single-body：import { assembly } from './Body.faijs'
  const impRe = /^import\s*\{([^}]+)\}\s*from\s*['"]\.\/([^'"]+)\.faijs['"]/gm;
  for (let m = impRe.exec(mainSource); m; m = impRe.exec(mainSource)) {
    const moduleName = m[2]!.replace(/^.*\//, '');
    const symbols = m[1]!.split(',').map((s) => s.trim()).filter(Boolean);
    const picked = symbols
      .map((s) => s.split(/\s+as\s+/).pop()!.trim())
      .find((s) => available.has(s));
    if (picked && !out.has(moduleName)) out.set(moduleName, picked);
  }
  // 松散主根：codegen 在每个调用行尾写 `// sN SourceObjectName`。
  const lineRe = /^let\s+(\w+)\s*=.*?;\s*\/\/\s*s\d+\s+(.+)$/gm;
  for (let m = lineRe.exec(mainSource); m; m = lineRe.exec(mainSource)) {
    const variable = m[1]!;
    const source = m[2]!.trim().split(/\s+/)[0]!;
    if (available.has(variable)) out.set(source, variable);
  }
  return out;
}

/** 在发布同一 faijs/occt-wasm 运行时内执行产物，并导出逐根与聚合 BREP。 */
/**
 * N4（2026-12-28，复合 Group/2D-view 残余）：移除 occt-wasm `toBREP` 写出的
 * 三角化/显示网格数据，让候选根 BREP 与 FreeCAD 保存态 `.brp`（`Triangulations 0`
 * / `Polygon3D 0`）同口径。faijs 运行期 `solidToShape` 会为显示三角化句柄，
 * OCCT 新版 `BRepTools::Write` 默认带三角化写出；此外复合体/线框的边会带
 * `Polygon3D` 显示折线。FreeCAD 的 `optimalBoundingBox()` 会读这些网格/折线
 * （library/038 Grupo002 的草图 wire 被 0.1 折线偏差撑大 bbox），产生纯读
 * 口径 NEAR/MISMATCH。这里静态把 `Polygon3D` / `PolygonOnTriangulations` /
 * `Triangulations` 三个段头置 0 并丢弃段体，保留精确 BRep 几何；TShapes 原样
 * 保留（读取端对越界索引都有 extent 守卫，引用自然失效）。
 */
export function stripBrepTriangulations(text: string): string {
  const lines = text.split('\n');
  const sectionStart = (name: string): number =>
    lines.findIndex((line) => new RegExp(`^${name} \\d+\\s*$`).test(line));
  const poly3dStart = sectionStart('Polygon3D');
  const polyStart = sectionStart('PolygonOnTriangulations');
  const surfStart = sectionStart('Surfaces');
  const triStart = sectionStart('Triangulations');
  const tshapesStart = sectionStart('TShapes');
  if (poly3dStart < 0 || polyStart < 0 || surfStart < 0 || triStart < 0 || tshapesStart < 0) {
    return text;
  }
  // Zero the three display-data sections; keep TShapes untouched. BRepTools
  // readers guard every polygon/triangulation lookup with the section extent
  // (`idx > 0 && idx <= Extent`), so references in TShapes become inert. Do
  // NOT line-edit TShapes blindly: `5 x y` can be a Vertex coordinate line,
  // deleting it desynchronizes the token stream (library2/021 FindKey crash).
  // 不用 `push(...slice)`：大型复合根（library/036 聚合 assembly ~100k+ 行）
  // 展开参数会超过 V8 调用栈上限，抛 "Maximum call stack size exceeded"。
  const out: string[] = [];
  for (let i = 0; i < poly3dStart; i++) out.push(lines[i]!);
  out.push('Polygon3D 0');
  out.push('PolygonOnTriangulations 0');
  for (let i = surfStart; i < triStart; i++) out.push(lines[i]!);
  out.push('Triangulations 0');
  for (let i = tshapesStart; i < lines.length; i++) out.push(lines[i]!);
  return out.join('\n');
}

interface StaticCompoundRef { var: string; clone: boolean }
type StaticDecl =
  | { kind: 'import'; asset: string }
  | { kind: 'compound'; members: StaticCompoundRef[] };

interface StaticKernel {
  fromBREP(text: string): unknown;
  copyShape(h: unknown): unknown;
  isSame(a: unknown, b: unknown): boolean;
  transform(h: unknown, m: number[]): unknown;
  makeCompound(handles: unknown[]): unknown;
  toBREP(h: unknown): string;
}

/**
 * N10 performance: static declaration parser for pure import/compound graphs.
 * The runtime `cad.compound` always computes occurrence metrics
 * (`computeCompoundMetrics` → `kernel.getVolume` per member; a 620KB
 * Part::Thickness shape takes ~26s in occt-wasm), while candidate root BREP
 * export only needs `kernel.makeCompound` + `toBREP`. Evaluating a graph whose
 * leaves are all bare `cad.import_brep` assets mirrors the runtime's BREP path
 * exactly (load, `copyShape` for `cad.clone`, identity-copy duplicate handles,
 * `makeCompound`) without the display/metrics work.
 */
function parseStaticDecls(source: string): Map<string, StaticDecl> {
  const decls = new Map<string, StaticDecl>();
  for (const line of source.split('\n')) {
    const lm = /^(?:let|const)\s+(\w+)\s*=\s*(.+)$/.exec(line);
    if (!lm) continue;
    const name = lm[1]!;
    const rhs = lm[2]!.trim();
    const im = /^cad\.import_brep\(\{\s*asset:\s*"([^"]+)"\s*\}\);\s*(?:\/\/.*)?$/.exec(rhs);
    if (im) { decls.set(name, { kind: 'import', asset: im[1]! }); continue; }
    const cm = /^cad\.compound\(\{\s*members:\s*\[([^\]]*)\]\s*\}\);\s*(?:\/\/.*)?$/.exec(rhs);
    if (!cm) continue;
    const members: StaticCompoundRef[] = [];
    let ok = true;
    for (const raw of cm[1]!.split(',')) {
      const item = raw.trim();
      if (!item) continue;
      const ref = /^(?:cad\.clone\(\s*([A-Za-z_$][\w$]*)\s*\)|([A-Za-z_$][\w$]*))$/.exec(item);
      if (!ref) { ok = false; break; }
      members.push({ var: (ref[1] ?? ref[2])!, clone: ref[1] !== undefined });
    }
    if (ok && members.length > 0) decls.set(name, { kind: 'compound', members });
  }
  return decls;
}

function isStaticGraphVar(
  variable: string,
  decls: ReadonlyMap<string, StaticDecl>,
  assetsDir: string,
  visiting: Set<string> = new Set(),
): boolean {
  const node = decls.get(variable);
  if (!node || visiting.has(variable)) return false;
  if (node.kind === 'import') return existsSync(join(assetsDir, `${node.asset}.brp`));
  visiting.add(variable);
  const ok = node.members.every((m) => isStaticGraphVar(m.var, decls, assetsDir, visiting));
  visiting.delete(variable);
  return ok;
}

function staticRootKind(
  variable: string,
  decls: ReadonlyMap<string, StaticDecl>,
  assetsDir: string,
): 'import' | 'compound' | null {
  const node = decls.get(variable);
  if (!node) return null;
  if (node.kind === 'import') return existsSync(join(assetsDir, `${node.asset}.brp`)) ? 'import' : null;
  return isStaticGraphVar(variable, decls, assetsDir) ? 'compound' : null;
}

export function moduleImportVarsByName(sources: readonly string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const s of sources) {
    for (const mm of s.matchAll(/^let\s+(\w+)\s*=\s*cad\.import_brep\(\{\s*asset:\s*"([^"]+)"\s*\}\);\s*\/\/\s*s\d+\s+([^\s]+)/gm)) {
      if (!out.has(mm[3]!)) out.set(mm[3]!, mm[1]!);
    }
  }
  return out;
}

/** Insert `<var>.keep();` right after each top-level declaration of `vars`. */
export function injectRootKeeps(source: string, vars: ReadonlySet<string>): string {
  const patched: string[] = [];
  for (const line of source.split('\n')) {
    patched.push(line);
    const m = /^(?:let|const)\s+(\w+)\s*=/.exec(line);
    if (m && vars.has(m[1]!)) patched.push(`${m[1]}.keep();`);
  }
  return patched.join('\n');
}

export async function exportCandidateRootBreps(
  projectRoot: string,
  entryAbs: string,
  entryKey: string,
  outDir: string,
  stem: string,
  opts?: {
    passThrough?: ReadonlyMap<string, PassThroughInfo>;
    /** all generated sources (entry + modules) for the bare-import check */
    moduleSources?: readonly string[];
    /**
     * N3（P2-1）：文档层 root 清单（DocSemanticsResolver 的 roots，文档顺序）。
     * 给出时候选 RootManifest 只导出这些根（root name = 源文档对象名），并按需在
     * 入口源码里为「主流程内声明但会被聚合 compound 消费掉的根变量」注入
     * `<var>.keep();`（faijs 终端保活指令，与 codegen 既有 fanout keep 同源），
     * 使 Group/Compound/Link 复合根拥有可导出的逐根 BREP。
     */
    docRoots?: readonly string[];
    /** 文档层根中保存态 Shape 为零拓扑空 compound 的源成员字节（见 RootBrepRow.emptyShape） */
    emptyRoots?: ReadonlyMap<string, { bytes: Uint8Array; sourceMember: string }>;
  },
): Promise<CandidateBreps> {
  const source = readFileSync(entryAbs, 'utf8');
  const declared = declaredVariableNames(source);
  const preMap = rootVariableMap(source, declared);
  const sources = opts?.moduleSources ?? [source];
  const isBareImport = (variable: string, asset: string): boolean => {
    const re = new RegExp(
      `^\\s*let\\s+${variable}\\s*=\\s*cad\\.import_brep\\(\\{\\s*asset:\\s*"${asset}"\\s*\\}\\);?(\\s*//.*)?$`,
      'm',
    );
    return sources.some((s) => re.test(s));
  };
  const assetsDir = join(projectRoot, 'assets');
  // P3-1: doc roots that live inside a Body module (e.g. a frozen subtractive
  // tool referenced as root by doc-semantics, qq/尝试9 (1) SubtractivePipe003).
  // Module-local `let v = cad.import_brep(...)` lines keep their `// sN Name`
  // source-object comment, so a pass-through root can still be exported as the
  // raw source member without being declared in the entry file.
  const moduleVarBySource = moduleImportVarsByName(sources);
  const staticDecls = opts?.docRoots && opts.docRoots.length > 0
    ? parseStaticDecls(source)
    : new Map<string, StaticDecl>();
  const rootStatic = new Map<string, 'empty' | 'passthrough' | 'compound'>();
  if (opts?.docRoots) {
    for (const name of opts.docRoots) {
      if (opts.emptyRoots?.has(name)) { rootStatic.set(name, 'empty'); continue; }
      const variable = preMap.get(name);
      if (!variable) continue;
      const pt = opts.passThrough?.get(name);
      if (
        pt &&
        isBareImport(variable, pt.asset) &&
        existsSync(join(assetsDir, `${pt.asset}.brp`))
      ) {
        rootStatic.set(name, 'passthrough');
        continue;
      }
      if (staticRootKind(variable, staticDecls, assetsDir) === 'compound') {
        rootStatic.set(name, 'compound');
      }
    }
  }
  // N10 performance: when every doc root is statically evaluable (pure L3′
  // pass-through raw bytes, empty placeholder, or a pure import/compound graph
  // handled without runtime metrics), executing the runtime can add nothing.
  const staticAll =
    opts?.docRoots !== undefined &&
    opts.docRoots.length > 0 &&
    opts.docRoots.every((name) => rootStatic.has(name));
  let solids: Map<string, { kernel: unknown; solid: unknown }> = new Map();
  let terminals: readonly { id: string; hidden?: boolean }[] = [];
  let partialPruned = false;
  let staticKernel: StaticKernel | null = null;
  if (staticAll) {
    const needsKernel = [...rootStatic.values()].includes('compound');
    if (needsKernel) {
      staticKernel = (await createOcctPrimitives()) as unknown as StaticKernel;
    }
  } else {
    await registerOcctBrepEngine();
    const ports = {
      ...createNodePorts({ assetsDir: join(projectRoot, 'assets') }),
      projectLoader: createFsProjectLoader(projectRoot),
    };
    // N9 performance: root BREP export reads only BREP handles and strips all
    // display data (`stripBrepTriangulations`), so eager per-op tessellation is
    // pure waste (qq/电磁线圈: 49 intermediate place meshes ≈1.5s each).
    const runtime = createRuntime(ports as never, {}, { tessellationTiming: 'defer' });
    // N10 performance: execute()'s final `materializeDeferredTessellations`
    // meshes every visible terminal for display; root BREP export reads only
    // BREP handles (`res.brepSolids`) and strips all triangulation, so this
    // display-only step is pure waste (library2/068: ~100s across 9 roots,
    // qq/百花缭乱: 19MB BREPs). Skip it deterministically; no geometry op or
    // BREP handle depends on the deferred display mesh.
    (runtime as unknown as { materializeDeferredTessellations: () => void })
      .materializeDeferredTessellations = () => {};
    let execSource = source;
    if (opts?.docRoots && opts.docRoots.length > 0) {
      // Mixed roots: pass-through roots export raw source bytes; only the
      // remaining runtime roots need execution. Prune unreachable declarations
      // so unused BREP assets are never loaded (library2/068).
      const runtimeVars = new Set<string>();
      let allResolved = true;
      let hasPassRoot = false;
      for (const name of opts.docRoots) {
        // In the runtime path staticKernel is null, so 'compound' roots
        // cannot use the static evaluator; they must be kept in the runtime
        // root set (otherwise pruneSourceToVars drops them and they surface
        // as missingRoots:no-brep). Only empty/passthrough roots are non-runtime.
        if (rootStatic.has(name) && rootStatic.get(name) !== 'compound') { hasPassRoot = true; continue; }
        const v = preMap.get(name);
        if (!v) { allResolved = false; continue; }
        runtimeVars.add(v);
      }
      if (hasPassRoot && runtimeVars.size > 0 && allResolved && hasTopLevelDeclarations(source, runtimeVars)) {
        // P3-1: runtime roots that are intermediates (e.g. a Pad/Pocket later
        // consumed by a boolean / aggregate compound that pruning drops) are
        // auto-disposed by the runtime once their last consumer is gone, so
        // they would surface as missingRoots:no-brep. Pin every runtime root
        // with `.keep()` before pruning (the non-pruned branch below does the
        // same for all doc roots).
        const pinned = injectRootKeeps(source, runtimeVars);
        const pruned = pruneSourceToVars(pinned, runtimeVars);
        if (pruned !== null) { execSource = pruned; partialPruned = true; }
      }
      if (!partialPruned) {
        const keepVars = new Set<string>();
        for (const name of opts.docRoots) {
          const v = preMap.get(name);
          if (!v) continue;
          if (new RegExp(`^(?:let|const)\\s+${v}\\s*=`, 'm').test(source)) keepVars.add(v);
        }
        if (keepVars.size > 0) execSource = injectRootKeeps(source, keepVars);
      }
    }
    const res = await runtime.execute(execSource, { entryKey, topology: 'off' } as never);
    if (res.failedAt) {
      throw new Error(`${res.failedAt.callee}: ${res.failedAt.message}`);
    }
    solids = (res.brepSolids ?? new Map()) as Map<string, { kernel: unknown; solid: unknown }>;
    terminals = (res.terminals ?? []) as readonly { id: string; hidden?: boolean }[];
  }
  const available = new Set<string>([...solids.keys()]);
  const rootDir = join(outDir, 'roots', stem);
  if (existsSync(rootDir)) rmSync(rootDir, { recursive: true, force: true });
  mkdirSync(rootDir, { recursive: true });
  const writeVar = (
    variable: string,
    fileBase: string,
  ): { file: string; sha256: string } | null => {
    const solidEntry = solids.get(variable);
    if (!solidEntry) return null;
    const kernel = solidEntry.kernel as unknown as { toBREP?: (h: unknown) => string };
    if (typeof kernel.toBREP !== 'function') return null;
    const rawText = kernel.toBREP(solidEntry.solid);
    if (!rawText) return null;
    const text = stripBrepTriangulations(rawText);
    const bytes = Buffer.from(text, 'utf8');
    const file = `roots/${stem}/${fileBase}.brp`;
    writeFileSync(join(outDir, file), bytes);
    return { file, sha256: createHash('sha256').update(bytes).digest('hex') };
  };
  const roots: RootBrepRow[] = [];
  const missingRoots: string[] = [];
  const map = rootVariableMap(source, available);
  const staticHandleCache = new Map<string, unknown>();
  const evalStaticVar = (variable: string): unknown => {
    if (!staticKernel) throw new Error('static kernel unavailable');
    if (staticHandleCache.has(variable)) return staticHandleCache.get(variable);
    const node = staticDecls.get(variable);
    if (!node) throw new Error(`static declaration missing: ${variable}`);
    let handle: unknown;
    if (node.kind === 'import') {
      const text = readFileSync(join(assetsDir, `${node.asset}.brp`), 'utf8');
      handle = staticKernel.fromBREP(text);
    } else {
      const handles: unknown[] = [];
      for (const m of node.members) {
        let h = evalStaticVar(m.var);
        if (m.clone) {
          h = staticKernel.copyShape(h);
        } else if (handles.some((c) => staticKernel!.isSame(h, c))) {
          // Mirrors cad.compound's duplicate top-level handle materialization.
          h = staticKernel.transform(h, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]);
        }
        handles.push(h);
      }
      handle = staticKernel.makeCompound(handles);
    }
    staticHandleCache.set(variable, handle);
    return handle;
  };
  const exportOne = (name: string, variable: string): RootBrepRow | null => {
    // P2-3: pure L3′ bogus-free pass-through — write the raw source member
    // bytes when the generated statement is a bare import_brep of that asset.
    const pt = opts?.passThrough?.get(name);
    if (pt && isBareImport(variable, pt.asset)) {
      const assetPath = join(projectRoot, 'assets', `${pt.asset}.brp`);
      if (existsSync(assetPath)) {
        const raw = readFileSync(assetPath);
        const fileBase = `root-${name.replace(/[^A-Za-z0-9_.-]/g, '_')}`;
        const file = `roots/${stem}/${fileBase}.brp`;
        writeFileSync(join(outDir, file), raw);
        return {
          name, variable, file,
          sha256: createHash('sha256').update(raw).digest('hex'),
          byteExact: true,
          sourceShapeMember: pt.sourceMember,
        };
      }
    }
    if (rootStatic.get(name) === 'compound' && staticKernel) {
      const handle = evalStaticVar(variable);
      const rawText = staticKernel.toBREP(handle);
      if (!rawText) return null;
      const text = stripBrepTriangulations(rawText);
      const bytes = Buffer.from(text, 'utf8');
      const fileBase = `root-${name.replace(/[^A-Za-z0-9_.-]/g, '_')}`;
      const file = `roots/${stem}/${fileBase}.brp`;
      writeFileSync(join(outDir, file), bytes);
      return { name, variable, file, sha256: createHash('sha256').update(bytes).digest('hex') };
    }
    const w = writeVar(variable, `root-${name.replace(/[^A-Za-z0-9_.-]/g, '_')}`);
    return w ? { name, variable, ...w } : null;
  };
  if (opts?.docRoots) {
    // N3：候选清单 = 文档层 root（resolver 口径），不再导出所有存活终端。
    for (const name of opts.docRoots) {
      const variable = map.get(name) ?? preMap.get(name);
      if (!variable) {
        const empty = opts.emptyRoots?.get(name);
        if (empty) {
          const fileBase = `root-${name.replace(/[^A-Za-z0-9_.-]/g, '_')}`;
          const file = `roots/${stem}/${fileBase}.brp`;
          writeFileSync(join(outDir, file), Buffer.from(empty.bytes));
          roots.push({
            name, variable: name, file,
            sha256: createHash('sha256').update(empty.bytes).digest('hex'),
            sourceShapeMember: empty.sourceMember,
            emptyShape: true,
          });
          continue;
        }
        const mv = moduleVarBySource.get(name);
        const mpt = mv ? opts?.passThrough?.get(name) : undefined;
        if (mv && mpt && isBareImport(mv, mpt.asset)) {
          const assetPath = join(assetsDir, `${mpt.asset}.brp`);
          if (existsSync(assetPath)) {
            const raw = readFileSync(assetPath);
            const fileBase = `root-${name.replace(/[^A-Za-z0-9_.-]/g, '_')}`;
            const file = `roots/${stem}/${fileBase}.brp`;
            writeFileSync(join(outDir, file), raw);
            roots.push({
              name, variable: mv, file,
              sha256: createHash('sha256').update(raw).digest('hex'),
              byteExact: true,
              sourceShapeMember: mpt.sourceMember,
            });
            continue;
          }
        }
        missingRoots.push(`${name}:no-variable`); continue;
      }
      const row = exportOne(name, variable);
      if (row) roots.push(row);
      else missingRoots.push(`${name}:${variable}:no-brep`);
    }
  } else {
    for (const [name, variable] of map) {
      const row = exportOne(name, variable);
      if (row) roots.push(row);
    }
  }
  // 聚合终端（仅作单根 fallback/审计；v2 verdict 仍以逐根为准，并显式标记）。
  // partialPruned 只执行 runtime roots 的闭包，终端已非完整产品，故不产聚合。
  let aggregate: AggregateBrepRow | null = null;
  if (!partialPruned) {
    const aggVar = [...terminals]
      .filter((t) => t.hidden !== true)
      .reverse()
      .map((t) => String(t.id))
      .find((id) => solids.has(id));
    if (aggVar) {
      const w = writeVar(aggVar, '__aggregate__');
      if (w) aggregate = { variable: aggVar, ...w };
    }
  }
  writeFileSync(join(rootDir, 'root-manifest.json'), `${JSON.stringify({
    contractVersion: 2,
    stem,
    rootPolicy: opts?.docRoots ? 'doc-semantics' : 'terminal-heuristic',
    roots,
    aggregate,
    ...(opts?.docRoots ? { missingRoots } : {}),
  }, null, 2)}\n`);
  return { roots, aggregate, ...(opts?.docRoots ? { missingRoots } : {}) };
}