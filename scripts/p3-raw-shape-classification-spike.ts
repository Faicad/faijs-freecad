/**
 * P3 read-only spike: classify the 511 strict-archive L3′ `Part::Feature`
 * shapes (74 products, 2026-12-28 object-scan baseline) by raw BREP topology,
 * surface/curve analyticity, bounding-box scale, and complexity. No conversion /
 * no FreeCAD / no codegen — this script only reads FCStd zips and frozen `.brp`
 * members and prints a priority table for new P3 raw L2 tiers.
 *
 * Optional `--analyze` also runs `analyzePartFeatureBrp` for current tier/gap
 * reasons, bounded by BREP complexity (`--max-analyze-bytes`, default 300000);
 * it is off by default because constructive tiers can be very slow on complex
 * frozen shapes. The raw topology classification is cheap and always runs.
 *
 * Usage:
 *   node node_modules/tsx/dist/cli.mjs scripts/p3-raw-shape-classification-spike.ts \
 *     [--scan out/fcstd-parity-v2-full2/object-scan.json] [--corpus fixtures] \
 *     [--out out/p3-raw-spike] [--limit N] [--analyze]
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { unzipSync, strFromU8 } from 'fflate';
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';
import { isOk } from '@faicad/faijs/api/result';
import { parseDocumentXml } from '../src/document.js';
import { analyzePartFeatureBrp, type PartFeatureRebuild } from '../src/rebuild/brep-analytic.js';

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}
const scanPath = resolve(arg('--scan', 'out/fcstd-parity-v2-full2/object-scan.json'));
const corpus = resolve(arg('--corpus', 'fixtures'));
const outDir = resolve(arg('--out', 'out/p3-raw-spike'));
const limit = Number(arg('--limit', '0')) || 0;
const doAnalyze = process.argv.includes('--analyze');
const maxAnalyzeBytes = Number(arg('--max-analyze-bytes', '300000')) || 300000;

interface ScanObj { name: string; type: string; reason?: string; level?: string; disposition?: string }
interface ScanRow { rel: string; stem: string; bucket: string; objects: ScanObj[] }
interface ClassRow {
  rel: string;
  object: string;
  shapeFile: string | null;
  status: 'ok' | 'missing-shape' | 'missing-file' | 'load-failed' | 'classify-failed';
  top?: string;
  topology?: { solids: number; shells: number; faces: number; wires: number; edges: number; vertices: number };
  faceTypes?: Record<string, number>;
  curveTypes?: Record<string, number>;
  analyticFaceRatio?: number;
  analyticEdgeRatio?: number;
  planeFaceRatio?: number;
  triangleFaceRatio?: number;
  bbox?: { min: [number, number, number]; max: [number, number, number]; extent: [number, number, number] };
  extentMax?: number;
  minDim?: number;
  scaleClass?: string;
    multiSolid?: { count: number; allPlane: number; allAnalytic: number; mixed: number; freeform: number };
  planarWithinTol?: boolean;
  brpBytes?: number;
  tshapes?: number | null;
  currentTier?: string;
  currentReason?: string;
  candidate?: string;
}

const ANALYTIC_SURFACES = new Set(['plane', 'cylinder', 'cone', 'sphere', 'torus']);
const ANALYTIC_CURVES = new Set(['line', 'circle', 'ellipse', 'hyperbola', 'parabola']);
const SHAPE_TYPES = ['solid', 'shell', 'face', 'wire', 'edge', 'vertex'] as const;

function inc(map: Record<string, number>, key: string): void {
  map[key] = (map[key] ?? 0) + 1;
}
function ratio(num: number, den: number): number {
  return den > 0 ? Number((num / den).toFixed(6)) : 0;
}
function candidateBucket(row: Omit<ClassRow, 'candidate'>): string {
  const t = row.topology;
  if (!t) return 'status:load-or-missing';
  const ft = row.faceTypes ?? {};
  const ct = row.curveTypes ?? {};
  const totalFaces = t.faces;
  const splineFaces = (ft.bspline ?? 0) + (ft.bezier ?? 0) + (ft.offset ?? 0) + (ft.revolution ?? 0) + (ft.extrusion ?? 0);
  const isTessellated = totalFaces > 0 && (row.triangleFaceRatio ?? 0) >= 0.999 && (ft.bspline ?? 0) + (ft.bezier ?? 0) === 0;
  if (isTessellated) return 'R retain-L3: tessellated/mesh-like (mostly triangles)';
  if (t.solids >= 2) return 'T-A multi-solid decomposition/boolean assembly';
  if (t.solids === 1) {
    if (totalFaces === 0) return 'R degenerate-solid-no-face';
    if (row.planeFaceRatio === 1) {
      if (totalFaces <= 8) return 'T-B all-plane polyhedron/prism (<=8 faces)';
      return 'T-B all-plane solid (>8 faces)';
    }
    if (row.analyticFaceRatio === 1) return 'T-C single-solid fully analytic (planes+quadrics)';
    if (splineFaces > 0) {
      if ((row.analyticFaceRatio ?? 0) >= 0.5) return 'T-D solid mostly analytic + spline faces';
      return 'T-E solid mostly spline/freeform';
    }
    return 'T-F single-solid others (revolve surfaces/offset/other)';
  }
  // zero solids
  if (t.shells > 0) {
    if (totalFaces > 0 && row.planeFaceRatio === 1) return 'T-G plane-only shell';
    if (row.analyticFaceRatio === 1) return 'T-H analytic shell (planes+quadrics)';
    if (splineFaces > 0) return 'T-I bspline/freeform shell';
    return 'T-J other no-solid shell';
  }
  if (totalFaces > 0) {
    if (row.planeFaceRatio === 1) return 'T-K planar face / compound of planar faces';
    if (row.analyticFaceRatio === 1) return 'T-L analytic curved face / compound of faces';
    return 'T-M freeform face / compound of faces';
  }
  if (t.wires > 0 || t.edges > 0) {
    const splineEdges = (ct.bspline ?? 0) + (ct.bezier ?? 0);
    if (splineEdges > 0) return 'T-N wire with spline edges';
    return 'T-O wire/edge-only';
  }
  return `R top=${row.top ?? '?'} zero-face`;
}

const rows = JSON.parse(readFileSync(scanPath, 'utf8')) as ScanRow[];
const targets: { rel: string; object: string; scanReason?: string }[] = [];
for (const row of rows) {
  for (const o of row.objects ?? []) {
    if (o.type !== 'Part::Feature' || o.level !== 'L3-prime') continue;
    if (!String(o.reason ?? '').startsWith('shape-asset')) continue;
    targets.push({ rel: row.rel, object: o.name, scanReason: o.reason });
  }
}
const limited = limit > 0 ? targets.slice(0, limit) : targets;

const kernel = (await initOcctWasm()) as any;
const out: ClassRow[] = [];
const cache = new Map<string, { doc?: any; zip?: Record<string, Uint8Array> }>();
let processed = 0;
for (const t of limited) {
  processed++;
  if (processed % 50 === 0) console.error(`[p3-spike] ${processed}/${limited.length}`);
  let entry = cache.get(t.rel);
  if (!entry) {
    entry = {};
    let fcstdPath = join(corpus, `${t.rel}.FCStd`);
    if (!existsSync(fcstdPath)) fcstdPath = join(corpus, `${t.rel}.fcstd`);
    try {
      entry.zip = unzipSync(new Uint8Array(readFileSync(fcstdPath)));
      const docXml = entry.zip['Document.xml'] ? strFromU8(entry.zip['Document.xml']) : '';
      const parsed = await parseDocumentXml(docXml);
      if (isOk(parsed)) entry.doc = parsed.value;
    } catch { /* missing product */ }
    cache.set(t.rel, entry);
  }
  const zip = entry.zip;
  const doc = entry.doc;
  if (!zip || !doc) {
    out.push({ rel: t.rel, object: t.object, shapeFile: null, status: 'missing-file' });
    continue;
  }
  const obj = doc.objects.find((o: any) => o.name === t.object);
  const shapeFile = obj?.properties?.get?.('Shape')?.children?.[0]?.attributes?.['file'] as string | undefined;
  if (!shapeFile) {
    out.push({ rel: t.rel, object: t.object, shapeFile: null, status: 'missing-shape' });
    continue;
  }
  const bytes = zip[shapeFile];
  if (!bytes) {
    out.push({ rel: t.rel, object: t.object, shapeFile, status: 'missing-file' });
    continue;
  }
  const text = strFromU8(bytes);
  const tshapeMatch = /(^|\n)TShapes\s+(\d+)/.exec(text);
  const tshapes = tshapeMatch ? Number(tshapeMatch[2]) : null;
  let handle: number | undefined;
  let row: ClassRow = { rel: t.rel, object: t.object, shapeFile, status: 'ok', brpBytes: text.length, tshapes };
  try {
    handle = kernel.fromBREP(text);
    if (!handle) throw new Error('zero handle');
    const top = String(kernel.getShapeType(handle));
    const topology: NonNullable<ClassRow['topology']> = { solids: 0, shells: 0, faces: 0, wires: 0, edges: 0, vertices: 0 };
    for (const st of SHAPE_TYPES) {
      try {
        const subs = kernel.getSubShapes(handle, st);
        topology[st === 'solid' ? 'solids' : st === 'shell' ? 'shells' : st === 'face' ? 'faces' : st === 'wire' ? 'wires' : st === 'edge' ? 'edges' : 'vertices'] = subs.length;
      } catch { /* optional subshape type */ }
    }
    const faces: number[] = topology.faces > 0 ? kernel.getSubShapes(handle, 'face') : [];
    const edges: number[] = topology.edges > 0 ? kernel.getSubShapes(handle, 'edge') : [];
    const faceTypes: Record<string, number> = {};
    let triangleFaces = 0;
    for (const f of faces) {
      try { inc(faceTypes, String(kernel.surfaceType(f)).toLowerCase()); } catch { inc(faceTypes, 'unknown'); }
      try { if (kernel.getSubShapes(f, 'edge').length === 3) triangleFaces++; } catch { /* skip */ }
    }
    const curveTypes: Record<string, number> = {};
    for (const e of edges) {
      try { inc(curveTypes, String(kernel.curveType(e)).toLowerCase()); } catch { inc(curveTypes, 'unknown'); }
    }
    const analyticFaces = Object.entries(faceTypes).reduce((a, [k, v]) => a + (ANALYTIC_SURFACES.has(k) ? v : 0), 0);
    const analyticEdges = Object.entries(curveTypes).reduce((a, [k, v]) => a + (ANALYTIC_CURVES.has(k) ? v : 0), 0);
    let bbox: ClassRow['bbox'];
    try {
      const b = kernel.getBoundingBox(handle, { precise: false });
      bbox = { min: [b.xmin, b.ymin, b.zmin], max: [b.xmax, b.ymax, b.zmax], extent: [b.xmax - b.xmin, b.ymax - b.ymin, b.zmax - b.zmin] };
    } catch { /* empty/degenerate bbox */ }
    const extentMax = bbox ? Math.max(...bbox.extent) : undefined;
    const minDim = bbox ? Math.min(...bbox.extent) : undefined;
    const scaleClass = extentMax === undefined ? 'unknown' : extentMax < 1e-3 ? 'micro' : extentMax > 1e3 ? 'large' : 'mm';
    let multiSolid: ClassRow['multiSolid'];
    if (topology.solids >= 2) {
      multiSolid = { count: topology.solids, allPlane: 0, allAnalytic: 0, mixed: 0, freeform: 0 };
      let solidHandles: number[] = [];
      try { solidHandles = kernel.getSubShapes(handle, 'solid'); } catch { solidHandles = []; }
      for (const s of solidHandles) {
        let fs: number[] = [];
        try { fs = kernel.getSubShapes(s, 'face'); } catch { /* skip */ }
        if (!fs.length) continue;
        const stCounts: Record<string, number> = {};
        for (const f of fs) {
          try { inc(stCounts, String(kernel.surfaceType(f)).toLowerCase()); } catch { inc(stCounts, 'unknown'); }
        }
        const keys = Object.keys(stCounts);
        if (keys.every((k) => k === 'plane')) multiSolid.allPlane++;
        else if (keys.every((k) => ANALYTIC_SURFACES.has(k))) multiSolid.allAnalytic++;
        else if (keys.every((k) => !ANALYTIC_SURFACES.has(k))) multiSolid.freeform++;
        else multiSolid.mixed++;
      }
    }
    row = {
      ...row, top, topology, faceTypes, curveTypes,
      analyticFaceRatio: ratio(analyticFaces, faces.length),
      analyticEdgeRatio: ratio(analyticEdges, edges.length),
      planeFaceRatio: ratio(faceTypes.plane ?? 0, faces.length),
      triangleFaceRatio: ratio(triangleFaces, faces.length),
      bbox, extentMax, minDim, scaleClass,
      planarWithinTol: extentMax !== undefined && minDim !== undefined ? minDim <= 1e-4 + 1e-5 * extentMax : false,
      multiSolid,
    };
  } catch (e) {
    row.status = 'classify-failed';
  } finally {
    if (handle) { try { (kernel as any).release?.(handle); } catch { /* best effort */ } }
  }
  if (doAnalyze && text.length <= maxAnalyzeBytes) {
    try {
      const verdict: PartFeatureRebuild = analyzePartFeatureBrp(kernel as never, text);
      row.currentTier = verdict.tier;
      row.currentReason = verdict.tier === 'gap' ? verdict.reason : (verdict as any).reason;
    } catch (e) {
      row.currentTier = 'analyzer-threw';
      row.currentReason = (e as Error).message;
    }
  } else if (doAnalyze) {
    row.currentTier = 'skipped-complex';
  }
  row.candidate = candidateBucket(row);
  out.push(row);
}

function summarizeBy(field: (r: ClassRow) => string): { key: string; objects: number; products: number }[] {
  const m = new Map<string, { objects: number; products: Set<string> }>();
  for (const r of out) {
    const k = field(r);
    let e = m.get(k);
    if (!e) { e = { objects: 0, products: new Set() }; m.set(k, e); }
    e.objects++;
    e.products.add(r.rel);
  }
  return [...m.entries()].map(([key, v]) => ({ key, objects: v.objects, products: v.products.size }))
    .sort((a, b) => b.products - a.products || b.objects - a.objects);
}

const topBuckets = summarizeBy((r) => r.top ?? `status:${r.status}`);
const statusBuckets = summarizeBy((r) => r.status);
const candidateBuckets = summarizeBy((r) => r.candidate ?? `status:${r.status}`);
const tierBuckets = summarizeBy((r) => `${r.currentTier ?? 'not-run'}${r.currentTier === 'gap' ? ':' + String(r.currentReason ?? '').split(':')[0] : ''}`);
const exactGapBuckets = summarizeBy((r) => `${r.currentTier ?? 'not-run'}${r.currentTier === 'gap' ? ':' + String(r.currentReason ?? '') : ''}`);
const surfaceBuckets = summarizeBy((r) => {
  const e = Object.entries(r.faceTypes ?? {}).sort((a, b) => b[1] - a[1]);
  if (!e.length) return 'faces:none';
  const analytic = e.filter(([k]) => ANALYTIC_SURFACES.has(k)).reduce((a, [, v]) => a + v, 0);
  const total = e.reduce((a, [, v]) => a + v, 0);
  return analytic === total ? 'all-analytic' : analytic === 0 ? 'no-analytic' : 'mixed';
});
const scaleBuckets = summarizeBy((r) => r.scaleClass ?? 'unknown');
const planarBuckets = summarizeBy((r) => `${r.candidate ?? 'unclassified'} | ${r.planarWithinTol ? 'planar' : 'nonplanar'}`);
const multiSolidBuckets = summarizeBy((r) => {
  const m = r.multiSolid;
  if (!m) return 'single-solid';
  const parts: string[] = [];
  if (m.allPlane) parts.push(`allPlane=${m.allPlane}`);
  if (m.allAnalytic) parts.push(`allAnalytic=${m.allAnalytic}`);
  if (m.mixed) parts.push(`mixed=${m.mixed}`);
  if (m.freeform) parts.push(`freeform=${m.freeform}`);
  return `${r.candidate ?? 'unclassified'} ${parts.join(',')}`;
});
const complexityBuckets = summarizeBy((r) => r.tshapes == null ? 'tshapes:unknown' : r.tshapes > 400 ? 'tshapes>400' : r.tshapes > 100 ? 'tshapes 101-400' : r.tshapes > 20 ? 'tshapes 21-100' : 'tshapes<=20');
const summary = {
  generatedAt: new Date().toISOString(),
  scope: { targetObjects: targets.length, scannedObjects: out.length, products: new Set(out.map((r) => r.rel)).size, limit: limit || null, analyzed: doAnalyze && limit === 0 ? out.filter((r) => r.currentTier).length : out.filter((r) => r.currentTier).length },
  statusBuckets,
  topBuckets,
  surfaceBuckets,
  scaleBuckets,
  planarBuckets,
  multiSolidBuckets,
  complexityBuckets,
  tierBuckets,
  exactGapBuckets: exactGapBuckets.slice(0, 80),
  candidateBuckets,
  rows: out,
};
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'p3-raw-spike.json'), JSON.stringify(summary, null, 2), 'utf8');
writeFileSync(join(outDir, 'p3-raw-spike.rows.tsv'), [
  'rel\tobject\tshapeFile\tstatus\ttop\tsolids\tshells\tfaces\twires\tedges\tvertices\tanalyticFaceRatio\tanalyticEdgeRatio\tplaneFaceRatio\ttriangleFaceRatio\textentMax\tminDim\tscaleClass\ttshapes\tbrpBytes\tcurrentTier\tcurrentReason\tcandidate',
  ...out.map((r) => [
    r.rel, r.object, r.shapeFile ?? '', r.status, r.top ?? '',
    r.topology?.solids ?? '', r.topology?.shells ?? '', r.topology?.faces ?? '', r.topology?.wires ?? '', r.topology?.edges ?? '', r.topology?.vertices ?? '',
    r.analyticFaceRatio ?? '', r.analyticEdgeRatio ?? '', r.planeFaceRatio ?? '', r.triangleFaceRatio ?? '',
    r.extentMax ?? '', r.minDim ?? '', r.scaleClass ?? '', r.tshapes ?? '', r.brpBytes ?? '',
    r.currentTier ?? '', r.currentReason ?? '', r.candidate ?? '',
  ].join('\t')),
].join('\n'), 'utf8');

console.log(`scope: ${summary.scope.scannedObjects}/${summary.scope.targetObjects} objects, ${summary.scope.products} products`);
console.log('\nSTATUS'); for (const b of statusBuckets) console.log(`${b.key}: objs=${b.objects} products=${b.products}`);
console.log('\nTOP'); for (const b of topBuckets) console.log(`${b.key}: objs=${b.objects} products=${b.products}`);
console.log('\nSURFACE_MIX'); for (const b of surfaceBuckets) console.log(`${b.key}: objs=${b.objects} products=${b.products}`);
console.log('\nSCALE'); for (const b of scaleBuckets) console.log(`${b.key}: objs=${b.objects} products=${b.products}`);
console.log('\nCOMPLEXITY'); for (const b of complexityBuckets) console.log(`${b.key}: objs=${b.objects} products=${b.products}`);
if (doAnalyze) {
  console.log('\nCURRENT_TIER'); for (const b of tierBuckets) console.log(`${b.key}: objs=${b.objects} products=${b.products}`);
  console.log('\nTOP_GAPS'); for (const b of exactGapBuckets.slice(0, 30)) console.log(`${b.key}: objs=${b.objects} products=${b.products}`);
}
console.log('\nCANDIDATE_TIER'); for (const b of candidateBuckets) console.log(`${b.key}: objs=${b.objects} products=${b.products}`);
console.log(`\nwrote ${join(outDir, 'p3-raw-spike.json')}`);