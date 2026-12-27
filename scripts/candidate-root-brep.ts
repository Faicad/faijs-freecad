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
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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
    if (available.has(variable) && !out.has(source)) out.set(source, variable);
  }
  return out;
}

/** 在发布同一 faijs/occt-wasm 运行时内执行产物，并导出逐根与聚合 BREP。 */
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
  },
): Promise<CandidateBreps> {
  await registerOcctBrepEngine();
  const ports = {
    ...createNodePorts({ assetsDir: join(projectRoot, 'assets') }),
    projectLoader: createFsProjectLoader(projectRoot),
  };
  const runtime = createRuntime(ports as never);
  const source = readFileSync(entryAbs, 'utf8');
  const res = await runtime.execute(source, { entryKey });
  if (res.failedAt) {
    throw new Error(`${res.failedAt.callee}: ${res.failedAt.message}`);
  }
  const solids = res.brepSolids ?? new Map();
  const available = new Set<string>([
    ...solids.keys(),
    ...(res.outputs?.keys() ?? []),
  ]);
  const rootDir = join(outDir, 'roots', stem);
  mkdirSync(rootDir, { recursive: true });
  const sources = opts?.moduleSources ?? [source];
  const isBareImport = (variable: string, asset: string): boolean => {
    const re = new RegExp(
      `^\\s*let\\s+${variable}\\s*=\\s*cad\\.import_brep\\(\\{\\s*asset:\\s*"${asset}"\\s*\\}\\);?(\\s*//.*)?$`,
      'm',
    );
    return sources.some((s) => re.test(s));
  };
  const writeVar = (
    variable: string,
    fileBase: string,
  ): { file: string; sha256: string } | null => {
    const solidEntry = solids.get(variable);
    if (!solidEntry) return null;
    const kernel = solidEntry.kernel as unknown as { toBREP?: (h: unknown) => string };
    if (typeof kernel.toBREP !== 'function') return null;
    const text = kernel.toBREP(solidEntry.solid);
    if (!text) return null;
    const bytes = Buffer.from(text, 'utf8');
    const file = `roots/${stem}/${fileBase}.brp`;
    writeFileSync(join(outDir, file), bytes);
    return { file, sha256: createHash('sha256').update(bytes).digest('hex') };
  };
  const roots: RootBrepRow[] = [];
  const map = rootVariableMap(source, available);
  for (const [name, variable] of map) {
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
        roots.push({
          name, variable, file,
          sha256: createHash('sha256').update(raw).digest('hex'),
          byteExact: true,
          sourceShapeMember: pt.sourceMember,
        });
        continue;
      }
    }
    const w = writeVar(variable, `root-${name.replace(/[^A-Za-z0-9_.-]/g, '_')}`);
    if (w) roots.push({ name, variable, ...w });
  }
  // 聚合终端（仅作单根 fallback/审计；v2 verdict 仍以逐根为准，并显式标记）。
  let aggregate: AggregateBrepRow | null = null;
  const terminals = (res.terminals ?? []).filter((t) => t.hidden !== true);
  const aggVar = [...terminals]
    .reverse()
    .map((t) => String(t.id))
    .find((id) => solids.has(id));
  if (aggVar) {
    const w = writeVar(aggVar, '__aggregate__');
    if (w) aggregate = { variable: aggVar, ...w };
  }
  writeFileSync(join(rootDir, 'root-manifest.json'), `${JSON.stringify({
    contractVersion: 2,
    stem,
    roots,
    aggregate,
  }, null, 2)}\n`);
  return { roots, aggregate };
}