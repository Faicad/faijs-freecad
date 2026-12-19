/**
 * N-2 同类审计 item 1 (2026-10-14): PartDesign::Revolution / Groove emit NO
 * profile `cad.place` — their `resolveAxisRef` axis is a WORLD axis (R-8
 * semantics), which is only correct when the profile sketch is world-framed.
 * The risk population is therefore: features whose profile sketch took the A5
 * BAKE path (`cad.profile` — sketch-LOCAL frame, no `plane` parameter) AND
 * whose Placement is non-identity.
 *
 * Input population: `out/r3b-nonidentity-s0.json` (R-3b census, 2026-10-09) —
 * every PartDesign::Revolution/Groove feature whose profile sketch has a
 * NON-IDENTITY Placement (545 features / 485 products). For each product this
 * script converts once and classifies each feature's profile emission:
 *   parametric — `cad.createSketch({..., plane})` (world-framed; axis semantics OK)
 *   baked      — `cad.profile({...})` (local frame; world axis = MISMATCH)
 * Classification reads the generated source's `// sN <SourceObjectName>`
 * annotations, so it observes exactly what ships.
 *
 * Usage:
 *   node node_modules/tsx/dist/cli.mjs scripts/n2-partdesign-revolve-census.ts
 * Writes out/n2-partdesign-revolve-census.json + console summary.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { convertFcstdFile } from '../src/convert.js';
import { corpusRoot } from '../src/corpus-root.js';
import { openContainer } from '@faicad/faijs/io/fai-zip';

const LIB = corpusRoot();

interface R3bRow { rel: string; feature: string; type: string; profile: string; placement: string }

const rows: R3bRow[] = JSON.parse(readFileSync('out/r3b-nonidentity-s0.json', 'utf8'));
const byRel = new Map<string, R3bRow[]>();
for (const r of rows) {
  if (!byRel.has(r.rel)) byRel.set(r.rel, []);
  byRel.get(r.rel)!.push(r);
}
console.log(`R-3b population: ${rows.length} features across ${byRel.size} products`);

/** source object name → { op, hasPlane } for every emitted statement. */
function scanSources(modules: Record<string, string>): Map<string, { op: string; hasPlane: boolean }> {
  const out = new Map<string, { op: string; hasPlane: boolean }>();
  for (const src of Object.values(modules)) {
    for (const line of src.split('\n')) {
      // GOTCHA (2026-10-14, first run of this census): statement ids are NOT
      // always positive — codegen computes `s${lines.length - idBase - ...}`
      // (codegen.ts:1456/1488), which underflows to NEGATIVE ids on the Body
      // side (`// s-4 Sketch`). The original `s\d+` pattern silently dropped
      // every such statement, misclassifying parametric plane-framed sketches
      // as "unknown" (507/545 on the first run — the true count is far lower).
      // Accept the optional minus sign.
      const m = /^let\s+[\w$]+\s*=\s*(\w+)\.(\w+)\(.*\);\s*\/\/\s*s-?\d+\s+(.+)$/.exec(line.trim());
      if (!m) continue;
      const op = `${m[1]}.${m[2]}`;
      const source = m[3]!.trim();
      if (!out.has(source)) out.set(source, { op, hasPlane: /plane:/.test(line) });
    }
  }
  return out;
}

interface FeatureVerdict {
  rel: string; feature: string; type: string; profile: string; placement: string;
  profileOp: string; profileHasPlane: boolean; classification: 'parametric' | 'baked' | 'unknown';
  featureOp?: string; convertOk: boolean;
}
const verdicts: FeatureVerdict[] = [];
let idx = 0;
for (const [rel, feats] of byRel) {
  idx++;
  if (idx % 50 === 0) console.log(`  ... ${idx}/${byRel.size}`);
  let modules: Record<string, string> = {};
  let convertOk = false;
  try {
    const summary = await convertFcstdFile(join(LIB, rel), { keepGappedContainer: true });
    if (summary.ok && summary.zip) {
      const bytes = summary.zip instanceof Uint8Array ? summary.zip : new Uint8Array(summary.zip as unknown as ArrayBuffer);
      const { loader } = openContainer(bytes);
      for (const key of loader.listModules()) modules[key] = await loader.readSource(key);
      convertOk = true;
    }
  } catch (e) {
    console.log(`  !! ${rel}: ${(e as Error).message.slice(0, 120)}`);
  }
  const sources = scanSources(modules);
  for (const f of feats) {
    const p = sources.get(f.profile);
    const feat = sources.get(f.feature);
    verdicts.push({
      rel, feature: f.feature, type: f.type, profile: f.profile, placement: f.placement,
      profileOp: p?.op ?? '(not emitted)', profileHasPlane: p?.hasPlane ?? false,
      classification: !p ? 'unknown' : p.op.endsWith('cad.createSketch') ? 'parametric' : p.op.endsWith('cad.profile') ? 'baked' : `other:${p.op}` as never,
      featureOp: feat?.op, convertOk,
    });
  }
}

const tally: Record<string, number> = {};
for (const v of verdicts) tally[v.classification] = (tally[v.classification] ?? 0) + 1;
console.log('\n=== profile emission classification (all 545 non-identity features) ===');
for (const [k, v] of Object.entries(tally).sort((a, b) => b[1] - a[1])) console.log(`  ${v}\t${k}`);

const baked = verdicts.filter((v) => v.classification === 'baked');
console.log(`\n=== BAKED-profile features (mismatch risk): ${baked.length} across ${new Set(baked.map((b) => b.rel)).size} products ===`);
for (const b of baked) console.log(`  ${b.type}\t${b.feature} <- ${b.profile}\t${b.placement}\t| ${b.rel}`);

const unknown = verdicts.filter((v) => v.classification === 'unknown');
console.log(`\n=== unknown (profile not emitted — upstream gap): ${unknown.length} ===`);
for (const u of unknown.slice(0, 20)) console.log(`  ${u.type}\t${u.feature} <- ${u.profile}\t| ${u.rel}`);

mkdirSync('out', { recursive: true });
writeFileSync('out/n2-partdesign-revolve-census.json', JSON.stringify(verdicts, null, 2));
console.log('\nwrote out/n2-partdesign-revolve-census.json');
