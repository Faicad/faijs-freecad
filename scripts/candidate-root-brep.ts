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
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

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

/**
 * N10 performance: keep only top-level single-line `let/const` declarations
 * transitively referenced by `needed` (plus all non-declaration lines such as
 * imports/comments). Used for candidate-root export when some doc roots are
 * pure pass-through raw copies and only the remaining roots need the runtime;
 * avoids loading dozens of unused BREP assets (library2/068: 71 imports, ~106s
 * execute). Returns null when any declaration is multi-line (conservative).
 */
export function pruneSourceToVars(source: string, needed: ReadonlySet<string>): string | null {
  const lines = source.split('\n');
  const decls = new Map<string, { deps: string[] }>();
  const declared = new Set<string>();
  for (const line of lines) {
    const m = /^(?:let|const)\s+(\w+)\s*=/.exec(line);
    if (!m) continue;
    if (!/;\s*(?:\/\/.*)?$/.test(line.trimEnd())) return null;
    declared.add(m[1]!);
  }
  for (const line of lines) {
    const m = /^(?:let|const)\s+(\w+)\s*=/.exec(line);
    if (!m) continue;
    const rhs = line
      .slice(line.indexOf('=') + 1)
      .replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '""');
    const deps: string[] = [];
    for (const mm of rhs.matchAll(/\b[A-Za-z_$][\w$]*\b/g)) {
      const id = mm[0]!;
      if (declared.has(id) && id !== m[1]) deps.push(id);
    }
    decls.set(m[1]!, { deps });
  }
  const keep = new Set<string>();
  const stack = [...needed].filter((v) => decls.has(v));
  while (stack.length > 0) {
    const v = stack.pop()!;
    if (keep.has(v)) continue;
    keep.add(v);
    for (const d of decls.get(v)!.deps) if (!keep.has(d)) stack.push(d);
  }
  const out: string[] = [];
  for (const line of lines) {
    const m = /^(?:let|const)\s+(\w+)\s*=/.exec(line);
    if (m && !keep.has(m[1]!)) continue;
    out.push(line);
  }
  return out.join('\n');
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
  // N10 performance: when every doc root is a pure L3′ pass-through (bare
  // `cad.import_brep` whose source asset exists) or an empty-shape placeholder,
  // every exported root is a raw source-byte copy — executing the runtime can
  // add nothing and only forces visible-terminal tessellation (library/092: 102
  // roots, >200s in materializeDeferredTessellations). Static shortcut keeps
  // byte-exact P2-3 semantics and writes the identical manifest.
  const staticPassThrough =
    opts?.docRoots !== undefined &&
    opts.docRoots.length > 0 &&
    opts.docRoots.every((name) => {
      if (opts.emptyRoots?.has(name)) return true;
      const pt = opts.passThrough?.get(name);
      if (!pt) return false;
      const variable = preMap.get(name);
      if (!variable || !isBareImport(variable, pt.asset)) return false;
      return existsSync(join(projectRoot, 'assets', `${pt.asset}.brp`));
    });
  let solids: Map<string, { kernel: unknown; solid: unknown }> = new Map();
  let terminals: readonly { id: string; hidden?: boolean }[] = [];
  let partialPruned = false;
  if (!staticPassThrough) {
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
        if (opts.emptyRoots?.has(name)) { hasPassRoot = true; continue; }
        const v = preMap.get(name);
        if (!v) { allResolved = false; continue; }
        const pt = opts.passThrough?.get(name);
        if (
          pt &&
          isBareImport(v, pt.asset) &&
          existsSync(join(projectRoot, 'assets', `${pt.asset}.brp`))
        ) {
          hasPassRoot = true;
          continue;
        }
        runtimeVars.add(v);
      }
      if (hasPassRoot && runtimeVars.size > 0 && allResolved) {
        const pruned = pruneSourceToVars(source, runtimeVars);
        if (pruned !== null) { execSource = pruned; partialPruned = true; }
      }
      if (!partialPruned) {
        const keepVars = new Set<string>();
        for (const name of opts.docRoots) {
          const v = preMap.get(name);
          if (!v) continue;
          if (new RegExp(`^(?:let|const)\\s+${v}\\s*=`, 'm').test(source)) keepVars.add(v);
        }
        if (keepVars.size > 0) {
          const patched: string[] = [];
          for (const line of source.split('\n')) {
            patched.push(line);
            const m = /^(?:let|const)\s+(\w+)\s*=/.exec(line);
            if (m && keepVars.has(m[1]!)) patched.push(`${m[1]}.keep();`);
          }
          execSource = patched.join('\n');
        }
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