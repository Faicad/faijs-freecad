// occt-wasm 第二读数通道的 parity 判定（临时工具，方案 §8 判据同口径）。
//
// 为什么需要它：parity-judge-fc.py 的唯一读数通道是 FreeCAD `Part.read`，而
// Part.read 会对 STEP 里的 B 样条面做重构（升阶/重参数化），读出的体积、面积、
// bbox 可以偏离真实几何 1e-5 ~ 1e-3 相对量级——实测 072（+0.0094 mm³ / 165.58）
// 与 050 都被这个失真从 MATCH 推到 NEAR/MISMATCH。faijs 的 `cad.import_step`
// （OCCT 7.8 STEP translator）是忠实读数，用作裁决的第二通道。
//
// 用法：node scripts/_judge-occt.mjs <truth.step> <cand.step>
// stdout 末行：__OCCTJ__<json>
// 判据与 parity-judge-fc.py 的 solid 通道一致：
//   worst = max(|dv|/|v|, |dA|/A, |dSize_i|/scale, |dCenter_i|/scale)
//   scale = max(bbox 尺寸, 1e-9)；MATCH worst<=1e-5 且 solids 相等；NEAR <=1e-3。
import '@faicad/faijs';
import { executeScript } from '@faicad/faijs/node';

const [truthPath, candPath] = process.argv.slice(2);
if (!truthPath || !candPath) {
  console.log('__OCCTJ__' + JSON.stringify({ ok: false, error: 'usage: _judge-occt.mjs <truth.step> <cand.step>' }));
  process.exit(2);
}

async function readStep(path) {
  const code = `
const s = cad.import_step({ path: ${JSON.stringify(path)} });
const nSolid = cad.subShapeCount(s, 'solid');
const nFace = cad.subShapeCount(s, 'face');
const nEdge = cad.subShapeCount(s, 'edge');
const nVertex = cad.subShapeCount(s, 'vertex');
`;
  const r = await executeScript(code, { measure: true, includeOutputs: true });
  if (r.failedAt) return { ok: false, error: `${r.failedAt.callee}: ${r.failedAt.message}` };
  const shape = (r.measurements ?? []).find((m) => m.values && typeof m.values === 'object' && 'volume' in m.values);
  if (!shape) return { ok: false, error: 'no shape measurement' };
  const v = shape.values;
  const av = new Map(r.activeValues ?? []);
  const bb = v.bbox ?? {};
  const min = bb.min ?? [0, 0, 0];
  const max = bb.max ?? [0, 0, 0];
  return {
    ok: true,
    invariants: {
      volume: v.volume,
      area: v.area,
      bbox: [...min, ...max],
      center: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2],
      com: v.centerOfMass ?? null,
      solids: Number(av.get('nSolid') ?? 0),
      faces: Number(av.get('nFace') ?? 0),
      edges: Number(av.get('nEdge') ?? 0),
      vertices: Number(av.get('nVertex') ?? 0),
    },
  };
}

const t = await readStep(truthPath);
const c = await readStep(candPath);
if (!t.ok || !c.ok) {
  console.log('__OCCTJ__' + JSON.stringify({ ok: false, error: `truth=${t.error} cand=${c.error}` }));
  process.exit(1);
}

const ti = t.invariants;
const ci = c.invariants;
const tsize = [ti.bbox[3] - ti.bbox[0], ti.bbox[4] - ti.bbox[1], ti.bbox[5] - ti.bbox[2]];
const csize = [ci.bbox[3] - ci.bbox[0], ci.bbox[4] - ci.bbox[1], ci.bbox[5] - ci.bbox[2]];
const scale = Math.max(Math.max(...tsize), 1e-9);
const dVol = Math.abs(ti.volume - ci.volume) / Math.max(Math.abs(ti.volume), 1e-9);
const dArea = Math.abs(ti.area - ci.area) / Math.max(Math.abs(ti.area), 1e-9);
const dSize = tsize.map((s, i) => Math.abs(s - csize[i]) / scale);
const dCenter = ti.center.map((x, i) => Math.abs(x - ci.center[i]) / scale);
const worst = Math.max(dVol, dArea, ...dSize, ...dCenter);
const solidsEqual = ti.solids === ci.solids;
const verdict = worst <= 1e-5 && solidsEqual ? 'MATCH' : worst <= 1e-3 && solidsEqual ? 'NEAR' : 'MISMATCH';

console.log('__OCCTJ__' + JSON.stringify({
  ok: true,
  reader: 'occt-wasm',
  verdict,
  worst,
  solids_equal: solidsEqual,
  truth: ti,
  candidate: ci,
  delta: { volume: dVol, area: dArea, size: dSize, center: dCenter },
}, null, 0));
