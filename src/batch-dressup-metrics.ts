/**
 * Pure helpers for the W0 dressup batch tool.
 *
 * The batch runner converts FCStd fixtures and counts what the emitted faijs
 * scripts actually contain. Keeping the text/arg parsing pure makes the
 * 0.57.1 metrics reviewable and testable without running conversions.
 */

export interface DressupScriptMetrics {
  imports: number;
  /** `cad.edges/faces/vertices(...).nth(i, { kernel: 'occt' })` chains + OCCT selector queries. */
  edgeChains: number;
  /** Selector query lines (`cad.edges(base, sel, { kernel: 'occt' })`) included in edgeChains. */
  selectorSelections: number;
  /** `occt.edgeN` / `occt.faceN` / `occt.vertexN` geometric sub-shape calls (bounded exception). */
  geomEdgeCalls: number;
  /** Old `cad.edgeN/faceN/vertexN` calls; must stay 0 on faijs 0.57.1. */
  legacyCadGeomCalls: number;
  /** `.nth(i)` calls missing the mandatory OCCT kernel option; must stay 0. */
  nthMissingKernel: number;
  fillet: number;
  chamfer: number;
}

const NTH_CHAIN_OCCT_RE =
  /cad\.(?:edges|faces|vertices)\([^()\n]*\)\.nth\(\s*\d+\s*,\s*\{\s*kernel\s*:\s*['"]occt['"]\s*\}\s*\)/g;
const SELECTOR_QUERY_OCCT_RE =
  /cad\.(?:edges|faces|vertices)\([^()\n]*,[^()\n]*,\s*\{\s*kernel\s*:\s*['"]occt['"]\s*\}\s*\)/g;
const NTH_MISSING_KERNEL_RE = /\.nth\(\s*\d+\s*\)/g;
const OCCT_GEOM_RE = /\bocct\.(?:edgeN|faceN|vertexN)\s*\(/g;
const LEGACY_CAD_GEOM_RE = /\bcad\.(?:edgeN|faceN|vertexN)\s*\(/g;

export function computeDressupScriptMetrics(text: string): DressupScriptMetrics {
  const nthChains = (text.match(NTH_CHAIN_OCCT_RE) ?? []).length;
  const selectorSelections = (text.match(SELECTOR_QUERY_OCCT_RE) ?? []).length;
  return {
    imports: (text.match(/cad\.import_brep\(/g) ?? []).length,
    edgeChains: nthChains + selectorSelections,
    selectorSelections,
    geomEdgeCalls: (text.match(OCCT_GEOM_RE) ?? []).length,
    legacyCadGeomCalls: (text.match(LEGACY_CAD_GEOM_RE) ?? []).length,
    nthMissingKernel: (text.match(NTH_MISSING_KERNEL_RE) ?? []).length,
    fillet: (text.match(/cad\.fillet\(/g) ?? []).length,
    chamfer: (text.match(/cad\.chamfer\(/g) ?? []).length,
  };
}

export interface BatchCheckArgs {
  listPath?: string;
  baselinePath?: string;
  outPath?: string;
  wanted: string[];
}

function splitOption(arg: string): { name: string; value?: string } {
  const eq = arg.indexOf('=');
  return eq >= 0 ? { name: arg.slice(0, eq), value: arg.slice(eq + 1) } : { name: arg };
}

/** Parse CLI args for scripts/batch-dressup-check.ts. Unknown flags fail closed. */
export function parseBatchCheckArgs(argv: readonly string[]): BatchCheckArgs {
  const out: BatchCheckArgs = { wanted: [] };
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i]!;
    if (!raw.startsWith('--')) {
      out.wanted.push(raw.replaceAll('\\', '/'));
      continue;
    }
    const { name, value } = splitOption(raw);
    let v = value;
    if (v === undefined) {
      if (i + 1 >= argv.length || argv[i + 1]!.startsWith('--')) throw new Error(`missing value for ${name}`);
      v = argv[++i]!;
    }
    if (!v) throw new Error(`empty value for ${name}`);
    if (name === '--list') out.listPath = v;
    else if (name === '--baseline-json') out.baselinePath = v;
    else if (name === '--out') out.outPath = v;
    else throw new Error(`unknown option: ${name}`);
  }
  return out;
}

export interface CensusRowRef {
  rel: string;
  importBrepCalls: number | null;
}

export interface BatchTarget {
  rel: string;
  censusImport: number | null;
}

function cleanListLines(lines: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of lines) {
    const line = raw.trim().replaceAll('\\', '/').replace(/^\.\//, '');
    if (!line || line.startsWith('#') || seen.has(line)) continue;
    seen.add(line);
    out.push(line);
  }
  return out;
}

/**
 * Resolve batch targets from an explicit list file (preferred) or positional
 * wanted rels; with neither, fall back to every census row. There is NO
 * opHistogram fillet/chamfer filter here — a supplied list must never drop rows.
 */
export function resolveBatchTargets(
  censusRows: readonly CensusRowRef[],
  listLines: readonly string[],
  wanted: readonly string[],
): BatchTarget[] {
  const byRel = new Map(censusRows.map((r) => [r.rel, r.importBrepCalls]));
  const wantedSet = new Set(wanted.map((w) => w.replaceAll('\\', '/').replace(/^\.\//, '')));
  let rels: string[];
  if (listLines.length > 0) {
    rels = cleanListLines(listLines);
    if (wantedSet.size > 0) rels = rels.filter((rel) => wantedSet.has(rel));
  } else if (wantedSet.size > 0) {
    rels = [...wantedSet];
  } else {
    rels = censusRows.map((r) => r.rel);
  }
  return rels.map((rel) => ({ rel, censusImport: byRel.get(rel) ?? null }));
}

/** Map a census/list rel (relative to `fixtures/`) or roundtrip rel to a filesystem path. */
export function resolveFixtureInputPath(rel: string): string {
  const norm = rel.trim().replaceAll('\\', '/').replace(/^\.\//, '');
  if (norm.startsWith('../')) return `fixtures/${norm.slice(3)}`;
  if (/^(library|library2|qq|bench|gears)\//.test(norm)) return `fixtures/${norm}`;
  return `fixtures/library/${norm}`;
}

/** Baseline JSON accepts either `{ [rel]: number }` or `{ [rel]: { importBrepCalls } }`. */
export function resolveBaselineImports(
  baseline: unknown,
  rel: string,
): number | null {
  if (!baseline || typeof baseline !== 'object') return null;
  const v = (baseline as Record<string, unknown>)[rel];
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (v && typeof v === 'object') {
    const n = (v as { importBrepCalls?: unknown }).importBrepCalls;
    if (typeof n === 'number' && Number.isFinite(n)) return n;
  }
  return null;
}
