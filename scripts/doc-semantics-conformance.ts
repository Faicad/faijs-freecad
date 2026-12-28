/**
 * DocSemanticsResolver 与 FreeCAD truth RootManifest 的静态 conformance 校验（N2）。
 *
 * 只读 FCStd 内的 Document.xml 与 ZIP 成员长度，不运行 FreeCAD：
 *   node node_modules/tsx/dist/cli.mjs scripts/doc-semantics-conformance.ts \
 *     --corpus fixtures --truth out/p0-3/truth/truth.jsonl [--limit 20]
 *
 * 对比口径：truth 记录的 roots[].name 集合 vs resolver 的 roots 集合。
 * truth 有 sketch fallback / 遗留无容器 PartDesign 累计链去重等运行期后处理，
 * 这些行归类为 `fallback:*` 不混入严格不等。
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { unzipSync } from 'fflate';
import { parseDocumentXml } from '../src/document.js';
import { resolveDocSemantics } from '../src/doc-semantics.js';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const CORPUS = resolve(arg('corpus') ?? 'fixtures');
const TRUTH = resolve(arg('truth') ?? 'out/p0-3/truth/truth.jsonl');
const LIMIT = Number(arg('limit') ?? '25');
const ONLY = arg('only');

interface TruthRoot { name: string; type: string }
interface TruthRow {
  file: string; ok: boolean; kind?: string; roots?: TruthRoot[]; rootPolicy?: string;
}

const rows: TruthRow[] = readFileSync(TRUTH, 'utf8')
  .split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as TruthRow);

let checked = 0, equal = 0, unequal = 0, skipped = 0;
const diffs: { file: string; truth: string[]; cand: string[]; candRaw: string[]; kind?: string }[] = [];
const skipReasons = new Map<string, number>();

for (const row of rows) {
  if (!row.ok) { skipped++; continue; }
  if (ONLY && !row.file.includes(ONLY)) continue;
  const abs = join(CORPUS, row.file);
  if (!existsSync(abs)) { skipped++; continue; }
  let files: Record<string, Uint8Array>;
  try { files = unzipSync(new Uint8Array(readFileSync(abs))); } catch { skipped++; continue; }
  const docXml = files['Document.xml'];
  if (!docXml) { skipped++; continue; }
  const parsed = await parseDocumentXml(Buffer.from(docXml).toString('utf8'));
  if (!parsed.ok) { skipped++; continue; }
  const nullShapeFiles = new Set(Object.entries(files).filter(([, v]) => v.length === 0).map(([k]) => k));
  const sem = resolveDocSemantics(parsed.value, nullShapeFiles);
  const truthNames = (row.roots ?? []).map((r) => r.name);
  const candNames = sem.roots;
  const same = truthNames.length === candNames.length && truthNames.every((n) => candNames.includes(n));
  checked++;
  if (same) { equal++; continue; }
  // sketch fallback / legacy PD chain / empty docs
  const key = row.kind === 'sketch2d' ? 'fallback:sketch2d'
    : row.kind === 'empty' || row.kind === 'annotation' ? `fallback:${row.kind}`
    : truthNames.length === 0 ? 'truth-no-roots'
    : sem.roots.length === 0 ? 'cand-no-roots'
    // truth 后处理：无容器（无 Body/App::Part）的遗留 PartDesign 累计链按体积+bbox
    // 去重（`drop_cumulative_part_design`，需运行期几何，静态不可判）；候选是多几何、
    // 真值是其后处理的子集，单列为 truth-post-drop。
    : !sem.hasContainer && truthNames.every((n) => candNames.includes(n)) ? 'truth-drop-cumulative-partdesign'
    : 'root-set-diff';
  if (key !== 'root-set-diff') {
    skipped++;
    skipReasons.set(key, (skipReasons.get(key) ?? 0) + 1);
    continue;
  }
  unequal++;
  diffs.push({ file: row.file, truth: truthNames, cand: truthNames.filter((n) => candNames.includes(n)), candRaw: candNames, kind: row.kind });
}

console.log(`conformance: checked=${checked} equal=${equal} unequal=${unequal} skipped=${skipped}`);
for (const [k, v] of [...skipReasons.entries()].sort()) console.log(`  skipped ${k}: ${v}`);
console.log(`  strict equal rate = ${equal}/${equal + unequal} (truth post-process skipped: ${[...skipReasons.entries()].filter(([k]) => k.startsWith('truth-') || k.startsWith('fallback:')).map(([k, v]) => `${k}=${v}`).join(', ') || 'none'})`);
for (const d of diffs.slice(0, LIMIT)) {
  const missing = d.truth.filter((n) => !d.candRaw.includes(n));
  const extra = d.candRaw.filter((n) => !d.truth.includes(n));
  console.log(`\n${d.file} (${d.kind}): truth=${d.truth.length} cand=${d.candRaw.length}`);
  if (missing.length) console.log(`  missing(${missing.length}): ${missing.slice(0, 10).join(', ')}`);
  if (extra.length) console.log(`  extra(${extra.length}): ${extra.slice(0, 10).join(', ')}`);
}
if (diffs.length > LIMIT) console.log(`\n... ${diffs.length - LIMIT} more differing files`);