/**
 * R-4 几何奇偶校验：**跑通 ≠ 正确**。
 *
 * R-3 把 411 条螺栓从 RUN-FAIL 变成 RUN-OK，但 RUN-OK 只证明「内核没抛错」，
 * 不证明「导出的几何和 FCStd 里冻结的几何是同一个东西」。螺栓族的修法是
 * 「按草图自身 Placement 先 `cad.place` 轮廓再回转」——如果坐标系推导反了，
 * 完全可能得到一个跑得通、甚至形状像、但朝向/位置错误的实体。
 *
 * 本脚本因此把运行产物与冻结真值做**几何**比对：
 *   真值 = FCStd 内终端特征的冻结 `*.Shape.brp`（FreeCAD 自己算好的结果）
 *   产物 = sweep 导出的 `.step`（本仓发射 + 运行）
 * 两边都用内核 `getBoundingBox` 取包围盒，再比较尺寸与中心。
 *
 * 用法：
 *   node node_modules/tsx/dist/cli.mjs scripts/r4-geom-parity.ts \
 *     --list <relList.txt> --steps <dirWith .step> [--limit N]
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { unpackFcstd, memberText } from '../src/unpack.js';
import { parseDocumentXml } from '../src/document.js';
import { shapeBrpFile } from '../src/external-geo.js';
import { corpusRoot } from '../src/corpus-root.js';
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';

interface ParityKernel {
  fromBREP(brp: string): unknown;
  importStep(data: string): unknown;
  getBoundingBox(shape: unknown, options?: { precise?: boolean }): {
    xmin: number; ymin: number; zmin: number; xmax: number; ymax: number; zmax: number;
  };
  getSubShapes(shape: unknown, type: 'face' | 'solid' | 'edge' | 'vertex'): unknown[];
  release(shape: unknown): void;
}

const argv = process.argv.slice(2);
const get = (k: string) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const LIST = get('list') ?? '';
const STEPS = get('steps') ?? '';
const LIMIT = Number(get('limit') ?? '0');
const LIB = corpusRoot();
const MANIFEST = 'D:/Faicad/fcstd-port/state/manifest.jsonl';

if (!LIST || !STEPS) {
  console.error('usage: r4-geom-parity.ts --list <relList> --steps <dir> [--limit N]');
  process.exit(2);
}

// rel -> stem（manifest 的 product 去掉 .fai）
const stemOf = new Map<string, string>();
for (const line of readFileSync(MANIFEST, 'utf8').split('\n')) {
  const t = line.trim();
  if (!t) continue;
  const r = JSON.parse(t) as { rel?: string; product?: string };
  if (r.rel && r.product) stemOf.set(r.rel.replace(/\\/g, '/'), r.product.replace(/\.fai$/, '').replace(/\.fai\.zip$/, ''));
}
const stepIndex = new Map<string, string>();
for (const f of readdirSync(STEPS)) {
  if (!f.endsWith('.step')) continue;
  const stem = f.slice(0, -'.step'.length);
  stepIndex.set(stem, join(STEPS, f));
}

const kernel = (await initOcctWasm()) as unknown as ParityKernel;

function bbox(shape: unknown) {
  // GOTCHA: `getBoundingBox` 返回的是 {xmin,ymin,zmin,xmax,ymax,zmax} 扁平六元组，
  // 不是 {min:[..], max:[..]}；默认值 precise=true 会做精确极值搜索（慢但准）。
  const b = kernel.getBoundingBox(shape as never, { precise: true });
  const min = [b.xmin, b.ymin, b.zmin];
  const max = [b.xmax, b.ymax, b.zmax];
  return {
    size: [0, 1, 2].map((i) => max[i] - min[i]),
    center: [0, 1, 2].map((i) => (max[i] + min[i]) / 2),
    min, max,
  };
}

const rels = readFileSync(LIST, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean);
const picked = LIMIT > 0 ? rels.slice(0, LIMIT) : rels;
let ok = 0, bad = 0, skip = 0;

for (const rel of picked) {
  const stem = stemOf.get(rel.replace(/\\/g, '/'));
  const stepPath = stem ? stepIndex.get(stem) : undefined;
  if (!stepPath) { console.log(`SKIP(no step)  ${rel}`); skip++; continue; }
  const abs = join(LIB, rel.replace(/\\/g, '/'));
  const unpacked = unpackFcstd(readFileSync(abs));
  if (!unpacked.ok) { console.log(`SKIP(unpack)   ${rel}`); skip++; continue; }
  const parsed = await parseDocumentXml(memberText(unpacked.value, 'Document.xml') ?? '');
  if (!parsed.ok) { console.log(`SKIP(parse)    ${rel}`); skip++; continue; }
  // 终端真值：最后一个带冻结 Shape 且能取到实体的对象
  let brpFile: string | undefined;
  for (let i = parsed.value.objects.length - 1; i >= 0; i--) {
    const f = shapeBrpFile(parsed.value.objects[i]);
    if (!f) continue;
    const raw = unpacked.value.members.get(f);
    if (!raw) continue;
    brpFile = f;
    break;
  }
  if (!brpFile) { console.log(`SKIP(no brp)   ${rel}`); skip++; continue; }
  const raw = unpacked.value.members.get(brpFile)!;

  const truth = kernel.fromBREP(memberText(unpacked.value, brpFile) ?? new TextDecoder().decode(raw));
  const tb = bbox(truth);
  const tf = kernel.getSubShapes(truth, 'face').length;
  const ts = kernel.getSubShapes(truth, 'solid').length;
  kernel.release(truth);

  const actual = kernel.importStep(readFileSync(stepPath, 'utf8'));
  const ab = bbox(actual);
  const af = kernel.getSubShapes(actual, 'face').length;
  const as = kernel.getSubShapes(actual, 'solid').length;
  kernel.release(actual);

  const scale = Math.max(...tb.size, 1e-9);
  const dSize = [0, 1, 2].map((i) => Math.abs(tb.size[i] - ab.size[i]) / scale);
  const dCenter = [0, 1, 2].map((i) => Math.abs(tb.center[i] - ab.center[i]) / scale);
  const worst = Math.max(...dSize, ...dCenter);
  const verdict = worst <= 0.02 ? 'MATCH' : worst <= 0.15 ? 'NEAR' : 'MISMATCH';
  if (verdict === 'MATCH') ok++; else bad++;
  console.log(
    `${verdict.padEnd(9)} worst=${worst.toFixed(4)} | truth ${brpFile} size=[${tb.size.map((v) => v.toFixed(2))}] solid=${ts} face=${tf}` +
    ` | step size=[${ab.size.map((v) => v.toFixed(2))}] solid=${as} face=${af} | ${rel}`,
  );
}
console.log(`\nMATCH=${ok} MISMATCH/NEAR=${bad} SKIP=${skip} / ${picked.length}`);
