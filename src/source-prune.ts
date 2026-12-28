/**
 * N10 performance: keep only top-level single-line `let/const` declarations
 * transitively referenced by `needed` (plus all non-declaration lines such as
 * imports/comments). Returns null when any declaration is multi-line
 * (conservative bail-out).
 *
 * Used by candidate-root export for mixed pass-through/runtime roots and by
 * the conversion-time gate to execute only the dependency closure of the
 * objects actually being certified (avoids loading/cutting unrelated frozen
 * BREP assets). Stray `<var>.keep();` lines for pruned declarations are
 * dropped so the parser never sees an unknown identifier.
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
    const km = /^\s*(\w+)\.keep\(\);\s*(?:\/\/.*)?$/.exec(line);
    if (km && !keep.has(km[1]!)) continue;
    out.push(line);
  }
  return out.join('\n');
}

/** True when every name has a top-level single-line declaration in `source`. */
export function hasTopLevelDeclarations(source: string, names: Iterable<string>): boolean {
  const declared = new Set<string>();
  for (const line of source.split('\n')) {
    const m = /^(?:let|const)\s+(\w+)\s*=/.exec(line);
    if (m) declared.add(m[1]!);
  }
  for (const n of names) if (!declared.has(n)) return false;
  return true;
}