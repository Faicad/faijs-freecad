/**
 * faijs → FCStd 转换管线测试（F0–F2 纵向切片）：
 * 图元/布尔/草图/拉伸 → FCStd → 本仓读层自读回 → 真实 FreeCAD headless 重算比对。
 */
import { describe, it, expect } from 'vitest';
import { parseDocumentXml } from '../document.js';
import { convertFaijsToFcstd } from './convert.js';
import { FcGapError } from './ir.js';
import { verifyWithFreeCad } from '../../scripts/freecad-verify.js';
import { validateModelSchema, OBJECT_SCHEMA } from './schema.js';
import { ledgerCoverage, formatCoverage } from './coverage.js';
import { FC_ENUMS } from './templates/enums.generated.js';
import { rehearse, activeRehearsalBackend } from './rehearse.js';
import { serializeProperty, fprops } from './xml.js';

// --- FreeCAD 可用性（Linux CI 无 freecadcmd）---
// 本文件的几何复核断言需要真实 freecadcmd 重算；缺失时用 vitest 的 ctx.skip()
// 把该用例标记为 skipped，而不是失败。Windows 开发机仍全量复核，行为不变。
type VitestTestContext = { skip: (note?: string) => never };
let __currentCtx: VitestTestContext | undefined;
function itf(name: string, fn: (...args: any[]) => any, timeout?: number): any {
  const wrapped = async (ctx: VitestTestContext) => {
    __currentCtx = ctx;
    await fn(ctx);
  };
  return timeout === undefined ? it(name, wrapped) : it(name, wrapped, timeout);
}
/** 断言本地 freecadcmd 可用；不可用时跳过当前用例（见上方说明）。 */
function requireRan(v: { ran: boolean }, note?: string): void {
  if (v.ran) return;
  if (!__currentCtx) throw new Error('requireRan: no vitest test context');
  __currentCtx.skip(note ?? 'no freecadcmd available (non-Windows CI)');
}

/** 用 freecadcmd 跑 faijs-op-ref.py 作业对拍单个 computed op；无 FreeCAD 返回 null。 */
async function runOpRefParity(op: string, code: string, inputVars: string[], outVar: string, args?: unknown) {
  const { existsSync } = await import('node:fs');
  const { mkdtemp, writeFile, rm } = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const url = await import('node:url');
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const root = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..', '..');
  const candidates = [
    process.env.FREECADCMD,
    'C:\\Users\\zhang\\AppData\\Local\\Programs\\FreeCAD 1.1\\bin\\freecadcmd.exe',
  ].filter((x): x is string => !!x && existsSync(x));
  if (candidates.length === 0) return null;
  const facts = await rehearse(code);
  const dir = await mkdtemp(path.join(os.tmpdir(), 'faijs-op-ref-'));
  try {
    const inPaths: string[] = [];
    for (const iv of inputVars) {
      const inBrep = facts.shapes.get(iv)?.brep;
      expect(inBrep, `missing input brep ${iv}`).toBeTruthy();
      const p = path.join(dir, `${iv}.brep`);
      await writeFile(p, inBrep!, 'utf8');
      inPaths.push(p);
    }
    const outBrep = facts.shapes.get(outVar)?.brep;
    expect(outBrep, `missing output brep ${outVar}`).toBeTruthy();
    const outPath = path.join(dir, `${outVar}.brep`);
    await writeFile(outPath, outBrep!, 'utf8');
    const job: Record<string, unknown>[] = [
      {
        op,
        ...(inPaths.length === 1 ? { input: inPaths[0] } : inPaths.length > 1 ? { inputs: inPaths } : {}),
        ...(args === undefined ? {} : { args }),
      },
      { op: '__measure', input: outPath },
    ];
    const jobPath = path.join(dir, 'job.json');
    await writeFile(jobPath, JSON.stringify(job), 'utf8');
    const out = await promisify(execFile)(
      candidates[0]!,
      [path.join(root, 'scripts', 'dev', 'faijs-op-ref.py')],
      { timeout: 60000, env: { ...process.env, FAIJS_OP_REF_JOB: jobPath } },
    );
    const line = out.stdout.split(/\r?\n/).find((l) => l.startsWith('REF_JOB_JSON:'));
    expect(line, `REF_JOB_JSON missing; stdout=${out.stdout}; stderr=${out.stderr}`).toBeTruthy();
    const metrics = JSON.parse(line!.slice('REF_JOB_JSON:'.length)) as {
      op: string; volume: number; area: number; length: number; bbox: number[];
    }[];
    expect(metrics).toHaveLength(2);
    const [ref, got] = metrics as [typeof metrics[0], typeof metrics[0]];
    expect(got.volume).toBeCloseTo(ref.volume, 2);
    expect(got.area).toBeCloseTo(ref.area, 2);
    // 长度：曲线构造允许相对 0.5%（faijs occt-wasm 椭圆边为近似边，偏差 ~0.13%）
    expect(Math.abs(got.length - ref.length)).toBeLessThan(Math.max(0.05, ref.length * 0.005));
    for (let k = 0; k < 3; k++) {
      expect(Math.abs(got.bbox[k]! - ref.bbox[k]!)).toBeLessThan(0.01);
      expect(Math.abs(got.bbox[k + 3]! - ref.bbox[k + 3]!)).toBeLessThan(0.01);
    }
    return { ref, got };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const CUBE_FACES_CODE = `const w0 = cad.faceFromWire(cad.wire([[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0]], { closed: true }))
const w1 = cad.faceFromWire(cad.wire([[0, 0, 10], [10, 0, 10], [10, 10, 10], [0, 10, 10]], { closed: true }))
const w2 = cad.faceFromWire(cad.wire([[0, 0, 0], [0, 10, 0], [0, 10, 10], [0, 0, 10]], { closed: true }))
const w3 = cad.faceFromWire(cad.wire([[10, 0, 0], [10, 10, 0], [10, 10, 10], [10, 0, 10]], { closed: true }))
const w4 = cad.faceFromWire(cad.wire([[0, 0, 0], [10, 0, 0], [10, 0, 10], [0, 0, 10]], { closed: true }))
const w5 = cad.faceFromWire(cad.wire([[0, 10, 0], [10, 10, 0], [10, 10, 10], [0, 10, 10]], { closed: true }))
const faces = [w0, w1, w2, w3, w4, w5]
`;

const BOX_CUT = `const w = 40
const box = cad.box(w, 20, 10)
const hole = cad.cylinder(5, 30, { pnt: [10, 10, -5] })
const cut = cad.subtract(box, hole)
`;

const SKETCH_EXTRUDE = `const f = cad.createSketch({
  geoms: [
    { tag: 'l1', kind: 'line', x1: 0, y1: 0, x2: 20, y2: 0 },
    { tag: 'l2', kind: 'line', x1: 20, y1: 0, x2: 20, y2: 10 },
    { tag: 'l3', kind: 'line', x1: 20, y1: 10, x2: 0, y2: 10 },
    { tag: 'l4', kind: 'line', x1: 0, y1: 10, x2: 0, y2: 0 },
  ],
  constraints: [
    { kind: 'coincident', a: { tag: 'l1', at: 'end' }, b: { tag: 'l2', at: 'start' } },
    { kind: 'coincident', a: { tag: 'l2', at: 'end' }, b: { tag: 'l3', at: 'start' } },
    { kind: 'coincident', a: { tag: 'l3', at: 'end' }, b: { tag: 'l4', at: 'start' } },
    { kind: 'coincident', a: { tag: 'l4', at: 'end' }, b: { tag: 'l1', at: 'start' } },
    { kind: 'horizontal', of: { tag: 'l1' } },
  ],
})
const e = cad.extrude(f, { length: 5 })
`;

describe('faijs → FCStd', () => {
  itf('图元 + 布尔：box - cylinder → Part::Box/Cylinder/Cut，自读回与 FreeCAD 重算一致', async () => {
    const res = await convertFaijsToFcstd(BOX_CUT, { label: 'boxcut' });
    expect(res.ledger.gaps).toEqual([]);
    expect(res.ledger.entries.map((e) => e.disposition)).toEqual(['datum', 'native', 'native', 'native']);
    expect(res.ledger.entries[0]!.callee).toBe('VarSet');
    expect(res.ledger.entries[1]!.callee).toBe('box');

    const parsed = await parseDocumentXml(res.documentXml);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.objects.map((o) => [o.name, o.type])).toEqual([
      ['Params', 'App::VarSet'],
      ['box', 'Part::Box'],
      ['hole', 'Part::Cylinder'],
      ['cut', 'Part::Cut'],
    ]);
    // 标量参数 w 提升为 App::VarSet 属性并绑定 box.Length = Params.w
    const boxProps = parsed.value.objects[1]!.properties;
    expect(boxProps.get('ExpressionEngine')?.valueXml).toContain('path="Length"');
    expect(boxProps.get('ExpressionEngine')?.valueXml).toContain('expression="Params.w"');
    expect(res.documentXml).toContain('<Property name="w" type="App::PropertyFloat"');
    const cutProps = parsed.value.objects[3]!.properties;
    expect(cutProps.get('Base')?.valueXml).toContain('Link value="box"');
    expect(cutProps.get('Tool')?.valueXml).toContain('Link value="hole"');
    // shape cache 成员存在（VarSet 无 Shape 缓存）
    expect(Object.keys(res.entries).sort()).toEqual([
      'Document.xml', 'box.Shape.brp', 'cut.Shape.brp', 'hole.Shape.brp',
    ]);

    const v = await verifyWithFreeCad(res.bytes, res.expected);
    requireRan(v);
    expect(v.problems).toEqual([]);
    expect(v.ok).toBe(true);
  }, 180000);

  itf('草图 + 拉伸：createSketch(geoms+constraints) → SketchObject + Part::Extrusion，FreeCAD 重算体积 1000', async () => {
    const res = await convertFaijsToFcstd(SKETCH_EXTRUDE, { label: 'sketchpad' });
    expect(res.ledger.entries.map((e) => [e.callee, e.disposition])).toEqual([
      ['createSketch', 'native'],
      ['extrude', 'native'],
    ]);
    const parsed = await parseDocumentXml(res.documentXml);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.objects.map((o) => [o.name, o.type])).toEqual([
      ['f', 'Sketcher::SketchObject'],
      ['e', 'Part::Extrusion'],
    ]);
    const sketch = parsed.value.objects[0]!;
    expect(sketch.properties.get('Geometry')?.valueXml).toContain('Part::GeomLineSegment');
    expect(sketch.properties.get('Constraints')?.valueXml).toContain('Type="1"');
    const extProps = parsed.value.objects[1]!.properties;
    expect(extProps.get('Base')?.valueXml).toContain('Link value="f"');
    expect(extProps.get('LengthFwd')?.valueXml).toContain('5');

    const v = await verifyWithFreeCad(res.bytes, res.expected);
    requireRan(v);
    expect(v.problems).toEqual([]);
    const ext = v.report?.['e'];
    expect(ext?.volume).toBeCloseTo(1000, 1);
  }, 180000);

  itf('VarSet 表达式提升：派生标量参数（w/d/h/k）写入 App::VarSet，属性表达式经 FreeCAD 重算得到正确体积', async () => {
    const code = `const w = 20
const k = 0.5
const d = w * k + 5
const h = 15
const b = cad.box(w * 2, d, h)
const hole = cad.cylinder(w / 4, h * 2, { pnt: [w / 2, d / 2, -h] })
const cut = cad.subtract(b, hole)
`;
    const res = await convertFaijsToFcstd(code, { label: 'varset' });
    expect(res.ledger.gaps).toEqual([]);
    const parsed = await parseDocumentXml(res.documentXml);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.objects.map((o) => [o.name, o.type])).toEqual([
      ['Params', 'App::VarSet'],
      ['b', 'Part::Box'],
      ['hole', 'Part::Cylinder'],
      ['cut', 'Part::Cut'],
    ]);
    const vars = parsed.value.objects[0]!.properties;
    for (const name of ['w', 'k', 'd', 'h']) expect(vars.has(name)).toBe(true);
    const boxXml = parsed.value.objects[1]!.properties.get('ExpressionEngine')?.valueXml ?? '';
    expect(boxXml).toContain('path="Length"');
    expect(boxXml).toContain(`expression="(Params.w * 2)"`);
    expect(boxXml).toContain('path="Width"');
    expect(boxXml).toContain('expression="Params.d"');
    const cylXml = parsed.value.objects[2]!.properties.get('ExpressionEngine')?.valueXml ?? '';
    expect(cylXml).toContain('expression="(Params.w / 4)"');
    expect(cylXml).toContain('expression="(Params.h * 2)"');

    const v = await verifyWithFreeCad(res.bytes, res.expected);
    requireRan(v);
    expect(v.problems).toEqual([]);
    expect(v.report?.['cut']?.volume).toBeCloseTo(40 * 15 * 15 - Math.PI * 25 * 15, 0);
  }, 180000);

  itf('extrude LengthFwd 表达式绑定：参数 len 经 VarSet 驱动 Part::Extrusion', async () => {
    const code = `const len = 5
const s = cad.createSketch({
  geoms: [
    { tag: 'l1', kind: 'line', x1: 0, y1: 0, x2: 20, y2: 0 },
    { tag: 'l2', kind: 'line', x1: 20, y1: 0, x2: 20, y2: 10 },
    { tag: 'l3', kind: 'line', x1: 20, y1: 10, x2: 0, y2: 10 },
    { tag: 'l4', kind: 'line', x1: 0, y1: 10, x2: 0, y2: 0 },
  ],
})
const e = cad.extrude(s, len)
`;
    const res = await convertFaijsToFcstd(code, { label: 'extbind' });
    expect(res.ledger.gaps).toEqual([]);
    const parsed = await parseDocumentXml(res.documentXml);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const ext = parsed.value.objects.find((o) => o.name === 'e')!;
    expect(ext.properties.get('ExpressionEngine')?.valueXml).toContain('path="LengthFwd"');
    expect(ext.properties.get('ExpressionEngine')?.valueXml).toContain('expression="Params.len"');
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    requireRan(v);
    expect(v.problems).toEqual([]);
    expect(v.report?.['e']?.volume).toBeCloseTo(1000, 1);
  }, 180000);

  itf('草图圆弧角度按 faijs 0.51.2 弧度语义处理，faijs 内部 ArcAngle(100) 被过滤并记账', async () => {
    const code = `const s = cad.createSketch({
  geoms: [
    { tag: 'a0', kind: 'arc', cx: 0, cy: 0, r: 5, a0: 0, a1: DEGREE(90) },
    { tag: 'l1', kind: 'line', x1: 0, y1: 5, x2: 5, y2: 0 },
  ],
  constraints: [
    { kind: 'coincident', a: { tag: 'a0', at: 'end' }, b: { tag: 'l1', at: 'start' } },
    { kind: 'coincident', a: { tag: 'l1', at: 'end' }, b: { tag: 'a0', at: 'start' } },
    { kind: 'arcAngle', of: { tag: 'a0' }, value: DEGREE(90) },
  ],
})
`;
    const res = await convertFaijsToFcstd(code);
    const entry = res.ledger.entries[0]!;
    expect(entry.disposition).toBe('rebuilt');
    expect(entry.droppedConstraints?.some((d) => d.type === 100)).toBe(true);
    expect(res.documentXml).not.toContain('Type="100"');
    // 弧角度已换算成弧度（90° → π/2）写入
    expect(res.documentXml).toMatch(/StartAngle="0\.0000000000000000" EndAngle="1\.5707963267948966"/);
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    requireRan(v);
    expect(v.problems).toEqual([]);
  }, 180000);

  itf('S-A 登记 computed：unifySameDomain（无原生对象类型）→ Part::Feature 载体 + Shape 缓存 + op 语义 notes，FreeCAD 可重算', async () => {
    const code = `const b = cad.box(10, 10, 10)
const u = cad.unifySameDomain(b)
`;
    const res = await convertFaijsToFcstd(code);
    expect(res.ledger.gaps).toEqual([]);
    const entry = res.ledger.entries.find((e) => e.callee === 'unifySameDomain')!;
    expect(entry.disposition).toBe('computed');
    expect(entry.reason).toBe('computed-op:unifySameDomain');
    const unode = res.model.nodes.find((n) => n.name === 'u')!;
    expect(unode.type).toBe('Part::Feature');
    expect(unode.fidelity).toBe('computed');
    expect(unode.notes).toContain('op-level-computed:unifySameDomain');
    // 独立快照：不链接源对象（无 Link/LinkList 指向 b）
    expect([...unode.props.values()].some((p) => p.tag === 'link' || p.tag === 'linkList')).toBe(false);
    // 覆盖率口径：box=native，unifySameDomain=computed，不计入原生覆盖
    const cov = ledgerCoverage(res.ledger);
    expect(cov.modelingStatements).toBe(2);
    expect(cov.nativeParametric).toBe(1);
    expect(cov.coverage).toBe(0.5);
    expect(cov.byCallee['box']?.coverage).toBe(1);
    expect(cov.byCallee['unifySameDomain']?.coverage).toBe(0);
    expect(formatCoverage(cov)).toContain('computed=1');
    expect(formatCoverage(cov)).toContain('coverage=50.0%');
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    requireRan(v);
    expect(v.problems).toEqual([]);
    expect(v.report?.['u']?.volume).toBeCloseTo(1000, 3);
  }, 180000);

  itf('filletVariable（单边线性 r1→r2）→ 原生 Part::Fillet.Edges，FreeCAD 重算体积一致', async () => {
    const code = `const b = cad.box(10, 10, 10)
const f = cad.filletVariable(b, cad.edges(b).nth(0, { kernel: 'occt' }), 1, 3)
`;
    const res = await convertFaijsToFcstd(code, { label: 'filletVariable' });
    expect(res.ledger.gaps).toEqual([]);
    expect(res.ledger.entries.map((e) => [e.callee, e.disposition])).toEqual([
      ['box', 'native'], ['edges', 'non-modeling'], ['nth', 'non-modeling'], ['filletVariable', 'native'],
    ]);
    const fnode = res.model.nodes.find((n) => n.type === 'Part::Fillet')!;
    expect(fnode.fidelity).toBe('native');
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    requireRan(v);
    expect(v.problems).toEqual([]);
    expect(Object.values(v.report ?? {})[0]?.volume ?? 0).toBeGreaterThan(900);
  }, 180000);

  itf('clone → 原生 App::Link（composed 结构引用），FreeCAD 重算几何一致', async () => {
    const code = `const b = cad.box(10, 10, 10)
const t = cad.translate(b, [5, 0, 0])
const c = cad.clone(t)
`;
    const res = await convertFaijsToFcstd(code, { label: 'clone' });
    expect(res.ledger.gaps).toEqual([]);
    const entry = res.ledger.entries.find((e) => e.callee === 'clone')!;
    expect(entry.disposition).toBe('composed');
    const cnode = res.model.nodes.find((n) => n.outputVar === 'c')!;
    expect(cnode.type).toBe('App::Link');
    expect(cnode.props.get('LinkedObject')).toMatchObject({ tag: 'xlink', value: 't' });
    expect([...cnode.props.values()].some((p) => p.tag === 'partShape' || p.tag === 'link')).toBe(false);
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    requireRan(v);
    expect(v.problems).toEqual([]);
    expect(v.report?.[cnode.name]?.volume ?? 0).toBeCloseTo(1000, 3);
  }, 180000);

  itf('offset2d（单闭合轮廓草图）→ 原生 Part::Offset2D（Pipe），FreeCAD 重算包围盒一致', async () => {
    const cases: [number, number[]][] = [
      [2, [-2, -2, 0, 12, 12, 0]],
      [-2, [2, 2, 0, 8, 8, 0]],
    ];
    for (const [delta, bbox] of cases) {
      const code = `const w = cad.wire([[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0]], { closed: true })
const o = cad.offset2d(w, ${delta})
`;
      const res = await convertFaijsToFcstd(code, { label: `offset2d_${delta}` });
      expect(res.ledger.gaps).toEqual([]);
      const entry = res.ledger.entries.find((e) => e.callee === 'offset2d')!;
      expect(entry.disposition).toBe('native');
      const onode = res.model.nodes.find((n) => n.outputVar === 'o')!;
      expect(onode.type).toBe('Part::Offset2D');
      expect(onode.fidelity).toBe('native');
      expect(onode.props.get('Mode')).toMatchObject({ tag: 'int', value: 1 });
      const v = await verifyWithFreeCad(res.bytes, res.expected);
      requireRan(v);
      expect(v.problems).toEqual([]);
      const got = v.report?.[onode.name]?.bbox ?? [];
      for (let i = 0; i < 6; i++) expect(got[i]).toBeCloseTo(bbox[i]!, 3);
    }
  }, 180000);

  itf('thicken（平面 profile 面，正/负厚度）→ 原生 Part::Extrusion，FreeCAD 重算体积与包围盒一致', async () => {
    const face = `const face = cad.profile({ contours: [{ segments: [
  { kind: 'line', x1: -10, y1: -10, x2: 10, y2: -10 },
  { kind: 'line', x1: 10, y1: -10, x2: 10, y2: 10 },
  { kind: 'line', x1: 10, y1: 10, x2: -10, y2: 10 },
  { kind: 'line', x1: -10, y1: 10, x2: -10, y2: -10 },
] }] })
`;
    for (const thickness of [2, -2]) {
      const res = await convertFaijsToFcstd(`${face}const s = cad.thicken(face, ${thickness})\n`, { label: `thicken${thickness}` });
      expect(res.ledger.gaps).toEqual([]);
      const entry = res.ledger.entries.find((e) => e.callee === 'thicken')!;
      expect(entry.disposition).toBe('native');
      const snode = res.model.nodes.find((n) => n.outputVar === 's')!;
      expect(snode.type).toBe('Part::Extrusion');
      expect(snode.fidelity).toBe('native');
      const v = await verifyWithFreeCad(res.bytes, res.expected);
      requireRan(v);
      expect(v.problems).toEqual([]);
      expect(v.report?.[snode.name]?.volume ?? 0).toBeCloseTo(800, 3);
    }
  }, 180000);

  itf('S-A 无通用冻结兜底：旧 allowFrozen 选项被忽略，显式 gap 仍拒绝', async () => {
    const code = `const b = cad.box(10, 10, 10)
b.setFaceColor([0], '#00ff00')
`;
    await expect(
      convertFaijsToFcstd(code, { allowFrozen: true } as unknown as Parameters<typeof convertFaijsToFcstd>[1]),
    ).rejects.toBeInstanceOf(FcGapError);
  }, 180000);

  itf('copy → computed Part::Feature 独立快照（不链接源对象），FreeCAD 重算体积一致', async () => {
    const res = await convertFaijsToFcstd(`const b = cad.box(10, 20, 30)
const c = cad.copy(b)
`, { label: 'copy' });
    expect(res.ledger.gaps).toEqual([]);
    const copyEntry = res.ledger.entries.find((e) => e.callee === 'copy')!;
    expect(copyEntry.disposition).toBe('computed');
    const copied = res.model.nodes.find((n) => n.outputVar === 'c' && n.name !== 'b') ?? res.model.nodes[res.model.nodes.length - 1]!;
    expect(copied.type).toBe('Part::Feature');
    expect(copied.fidelity).toBe('computed');
    expect(copied.notes).toContain('snapshot-no-link');
    expect([...copied.props.values()].some((p) => p.tag === 'link' || p.tag === 'linkList')).toBe(false);
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    requireRan(v);
    expect(v.problems).toEqual([]);
  }, 180000);

  itf('torus / wedge / helix 原生映射，FreeCAD 重算一致', async () => {
    const torus = await convertFaijsToFcstd(`const t = cad.torus(10, 2)\n`, { label: 'torus' });
    expect(torus.model.nodes[0]?.type).toBe('Part::Torus');
    const tv = await verifyWithFreeCad(torus.bytes, torus.expected);
    requireRan(tv);
    expect(tv.problems).toEqual([]);

    const wedge = await convertFaijsToFcstd(
      `const w = cad.wedge({ width: 30, height: 20, angleRad: DEGREE(60), length: 10 })\n`, { label: 'wedge' });
    expect(wedge.model.nodes.map((n) => n.type)).toEqual(['Sketcher::SketchObject', 'Part::Extrusion', 'Part::Compound']);
    const wv = await verifyWithFreeCad(wedge.bytes, wedge.expected);
    requireRan(wv);
    expect(wv.problems).toEqual([]);
    expect(wv.report?.['w']?.volume).toBeCloseTo(3690.6, 0);

    const helix = await convertFaijsToFcstd(
      `const h = cad.helix({ radius: 5, pitch: 2, turns: 3 })\n`, { label: 'helix' });
    expect(helix.model.nodes[0]?.type).toBe('Part::Helix');
    const hv = await verifyWithFreeCad(helix.bytes, helix.expected);
    requireRan(hv);
    expect(hv.problems).toEqual([]);
  }, 240000);

itf('alignTo / applyMatrix（刚体）→ Part::Compound Placement，FreeCAD 重算一致', async () => {
    const align = `const b = cad.box(10, 20, 30)
const a = cad.alignTo(b, { x: ['center', 50], y: ['max', 0], z: ['min', 10] })
`;
    const r1 = await convertFaijsToFcstd(align, { label: 'align' });
    expect(r1.ledger.gaps).toEqual([]);
    const v1 = await verifyWithFreeCad(r1.bytes, r1.expected);
    requireRan(v1);
    expect(v1.problems).toEqual([]);
    expect(v1.report?.['a']?.volume).toBeCloseTo(6000, 1);

    const matrix = `const b = cad.box(10, 20, 30)
const m = cad.applyMatrix(b, [[0, -1, 0, 5], [1, 0, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]])
`;
    const r2 = await convertFaijsToFcstd(matrix, { label: 'matrix' });
    expect(r2.ledger.gaps).toEqual([]);
    const v2 = await verifyWithFreeCad(r2.bytes, r2.expected);
    requireRan(v2);
    expect(v2.problems).toEqual([]);
    expect(v2.report?.['m']?.volume).toBeCloseTo(6000, 1);
  }, 240000);

it('W4 applyMatrix 非刚性（斜切）→ computed 快照，不再是 faijs-to-fcstd gap', async () => {
  const code = `const b = cad.box(10, 20, 30)
const m = cad.applyMatrix(b, [[1, 0.2, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]])
`;
  const res = await convertFaijsToFcstd(code, { label: 'shear' });
  expect(res.ledger.gaps).toEqual([]);
  expect(res.ledger.entries.map((e) => [e.callee, e.disposition])).toEqual([
    ['box', 'native'], ['applyMatrix', 'computed'],
  ]);
  const node = res.model.nodes.find((n) => n.outputVar === 'm')!;
  expect(node.type).toBe('Part::Feature');
  expect(node.fidelity).toBe('computed');
  expect(node.notes).toContain('op-level-computed:applyMatrix');
});

itf('shell（">Z" 选择器）→ Part::Thickness，FreeCAD 重算体积一致', async () => {
    const code = `const b = cad.box(20, 20, 10, { pnt: [0, 0, 0] })
const s = cad.shell(b, { openFaces: '>Z', thickness: 2 })
`;
    const res = await convertFaijsToFcstd(code, { label: 'shell' });
    expect(res.ledger.gaps).toEqual([]);
    expect(res.model.nodes.map((n) => [n.name, n.type])).toEqual([
      ['b', 'Part::Box'],
      ['s', 'Part::Thickness'],
    ]);
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    requireRan(v);
    expect(v.problems).toEqual([]);
    expect(v.report?.['s']?.volume).toBeCloseTo(1952, 1);
  }, 180000);

itf('通用 boolean(subtract) 与 mirrorJoin / linearPattern / circularPattern 原生映射', async () => {
    const bool = `const b = cad.box(20, 20, 10)
const t = cad.cylinder(3, 20, { pnt: [10, 10, -5] })
const r = cad.boolean([b], [t], 'subtract')
`;
    const rb = await convertFaijsToFcstd(bool, { label: 'bool' });
    expect(rb.ledger.gaps).toEqual([]);
    expect(rb.model.nodes.at(-1)?.type).toBe('Part::Cut');
    const vb = await verifyWithFreeCad(rb.bytes, rb.expected);
    requireRan(vb);
    expect(vb.problems).toEqual([]);
    expect(vb.report?.['r']?.volume).toBeCloseTo(4000 - Math.PI * 9 * 10, 1);

    const mj = `const b = cad.box(10, 10, 10)
const m = cad.mirrorJoin(b, { normal: [1, 0, 0], at: [0, 0, 0] })
`;
    const rm = await convertFaijsToFcstd(mj, { label: 'mirrorjoin' });
    expect(rm.ledger.gaps).toEqual([]);
    const vm = await verifyWithFreeCad(rm.bytes, rm.expected);
    requireRan(vm);
    expect(vm.problems).toEqual([]);
    expect(vm.report?.['m']?.volume).toBeCloseTo(2000, 1);

    const lp = `const b = cad.box(10, 10, 10)
const p = cad.linearPattern(b, [1, 0, 0], 3, 15)
`;
    const rl = await convertFaijsToFcstd(lp, { label: 'linearpattern' });
    expect(rl.ledger.gaps).toEqual([]);
    const vl = await verifyWithFreeCad(rl.bytes, rl.expected);
    requireRan(vl);
    expect(vl.problems).toEqual([]);
    expect(vl.report?.['p']?.volume).toBeCloseTo(3000, 1);

    const cp = `const b = cad.box(5, 2, 10)
const c = cad.circularPattern(b, [0, 0, 1], 4, DEGREE(90))
`;
    const rc = await convertFaijsToFcstd(cp, { label: 'circularpattern' });
    expect(rc.ledger.gaps).toEqual([]);
    const vc = await verifyWithFreeCad(rc.bytes, rc.expected);
    requireRan(vc);
    expect(vc.problems).toEqual([]);
    expect(vc.report?.['c']?.volume).toBeCloseTo(400, 1);
  }, 300000);

itf('统一 pattern 入口：grid / linear 原生映射，as:shapes 显式 gap', async () => {
    const grid = `const b = cad.box(5, 2, 2)
const g = cad.pattern(b, { mode: 'grid', x: { count: 2, spacing: 10 }, y: { count: 2, spacing: 5 } })
`;
    const rg = await convertFaijsToFcstd(grid, { label: 'grid' });
    expect(rg.ledger.gaps).toEqual([]);
    const vg = await verifyWithFreeCad(rg.bytes, rg.expected);
    requireRan(vg);
    expect(vg.problems).toEqual([]);
    expect(vg.report?.['g']?.volume).toBeCloseTo(80, 1);

    const lin = `const b = cad.box(2, 2, 2)
const l = cad.pattern(b, { mode: 'linear', dir: [1, 0, 0], count: 3, spacing: 10 })
`;
    const rl = await convertFaijsToFcstd(lin, { label: 'plinear' });
    expect(rl.ledger.gaps).toEqual([]);
    const vl = await verifyWithFreeCad(rl.bytes, rl.expected);
    requireRan(vl);
    expect(vl.problems).toEqual([]);
    expect(vl.report?.['l']?.volume).toBeCloseTo(24, 1);

    const shapes = `const b = cad.box(2, 2, 2)
const arr = cad.pattern(b, { mode: 'linear', count: 2, spacing: 5 }, { as: 'shapes' })
`;
    await expect(convertFaijsToFcstd(shapes)).rejects.toBeInstanceOf(FcGapError);
  }, 240000);

itf('translate（对象 options 与裸 vec3 两种形态）→ Part::Compound Placement，FreeCAD 重算包围盒一致', async () => {
    const code = `const b = cad.box(10, 20, 30)
const t = cad.translate(b, { offset: [5, 10, 15] })
`;
    const res = await convertFaijsToFcstd(code, { label: 'translate' });
    expect(res.ledger.gaps).toEqual([]);
    expect(res.model.nodes.map((n) => [n.name, n.type])).toEqual([
      ['b', 'Part::Box'],
      ['t', 'Part::Compound'],
    ]);
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    requireRan(v);
    expect(v.problems).toEqual([]);
    expect(v.report?.['t']?.volume).toBeCloseTo(6000, 1);
  }, 180000);

  itf('rotate（轴角弧度 + at）→ Part::Compound Placement，FreeCAD 重算体积与包围盒一致', async () => {
    const code = `const b = cad.box(10, 20, 30)
const r = cad.rotate(b, DEGREE(90), { axis: [0, 0, 1], at: [5, 0, 0] })
`;
    const res = await convertFaijsToFcstd(code, { label: 'rotate' });
    expect(res.ledger.gaps).toEqual([]);
    expect(res.model.nodes.map((n) => [n.name, n.type])).toEqual([
      ['b', 'Part::Box'],
      ['r', 'Part::Compound'],
    ]);
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    requireRan(v);
    expect(v.problems).toEqual([]);
    expect(v.report?.['r']?.volume).toBeCloseTo(6000, 1);
  }, 180000);

itf('drill（通孔 + 深度/轴）→ Part::Cylinder + Part::Cut，FreeCAD 重算体积一致', async () => {
    const through = `const b = cad.box(20, 20, 10)
const d = cad.drill(b, { at: [10, 10], radius: 3 })
`;
    const r1 = await convertFaijsToFcstd(through, { label: 'drillthrough' });
    expect(r1.ledger.gaps).toEqual([]);
    expect(r1.model.nodes.map((n) => [n.name, n.type])).toEqual([
      ['b', 'Part::Box'],
      ['d_tool', 'Part::Cylinder'],
      ['d', 'Part::Cut'],
    ]);
    const v1 = await verifyWithFreeCad(r1.bytes, r1.expected);
    requireRan(v1);
    expect(v1.problems).toEqual([]);
    expect(v1.report?.['d']?.volume).toBeCloseTo(4000 - Math.PI * 9 * 10, 1);

    const depth = `const b = cad.box(20, 20, 10)
const d = cad.drill(b, { at: [10, 10, 0], radius: 3, depth: 5 })
`;
    const r2 = await convertFaijsToFcstd(depth, { label: 'drilldepth' });
    expect(r2.ledger.gaps).toEqual([]);
    const v2 = await verifyWithFreeCad(r2.bytes, r2.expected);
    requireRan(v2);
    expect(v2.problems).toEqual([]);
    expect(v2.report?.['d']?.volume).toBeCloseTo(4000 - Math.PI * 9 * 5, 1);

    // faijs 0.51.2 已修复非 +Z 轴向：+X 盲孔与 -Z 通孔均按静态圆柱工具 + Cut 映射。
    const angled = `const b = cad.box(20, 20, 10)
const d = cad.drill(b, { at: [0, 10, 5], radius: 3, axis: [1, 0, 0], depth: 10 })
`;
    const r3 = await convertFaijsToFcstd(angled, { label: 'drillx' });
    expect(r3.ledger.gaps).toEqual([]);
    const v3 = await verifyWithFreeCad(r3.bytes, r3.expected);
    requireRan(v3);
    expect(v3.problems).toEqual([]);
    expect(v3.report?.['d']?.volume).toBeCloseTo(4000 - Math.PI * 9 * 10, 1);

    const down = `const b = cad.box(20, 20, 10)
const d = cad.drill(b, { at: [10, 10, 10], radius: 3, axis: [0, 0, -1] })
`;
    const r4 = await convertFaijsToFcstd(down, { label: 'drilldown' });
    expect(r4.ledger.gaps).toEqual([]);
    const v4 = await verifyWithFreeCad(r4.bytes, r4.expected);
    requireRan(v4);
    expect(v4.problems).toEqual([]);
    expect(v4.report?.['d']?.volume).toBeCloseTo(4000 - Math.PI * 9 * 10, 1);
  }, 300000);

itf('mirror（normal/at）→ Part::Mirroring，FreeCAD 重算体积与包围盒一致', async () => {
    const code = `const b = cad.box(10, 10, 10)
const m = cad.mirror(b, { normal: [1, 0, 0], at: [15, 0, 0] })
`;
    const res = await convertFaijsToFcstd(code, { label: 'mirror' });
    expect(res.ledger.gaps).toEqual([]);
    expect(res.model.nodes.map((n) => [n.name, n.type])).toEqual([
      ['b', 'Part::Box'],
      ['m', 'Part::Mirroring'],
    ]);
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    requireRan(v);
    expect(v.problems).toEqual([]);
    expect(v.report?.['m']?.volume).toBeCloseTo(1000, 1);
  }, 180000);

itf('fillet（选择器字符串 |Z）→ Part::Fillet + EdgeLinks + Edges 二进制成员，FreeCAD 重算体积正确', async () => {
    const code = `const b = cad.box(10, 10, 10)
const f = cad.fillet(b, { edges: '|Z', radius: 2 })
`;
    const res = await convertFaijsToFcstd(code, { label: 'fillet' });
    expect(res.ledger.gaps).toEqual([]);
    expect(res.model.nodes.map((n) => [n.name, n.type])).toEqual([
      ['b', 'Part::Box'],
      ['f', 'Part::Fillet'],
    ]);
    const parsed = await parseDocumentXml(res.documentXml);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const props = parsed.value.objects[1]!.properties;
    expect(props.get('EdgeLinks')?.valueXml).toContain('count="4"');
    expect(props.get('Edges')?.valueXml).toContain('<FilletEdges file="Edges"/>');
    expect(res.entries['Edges']).toBeInstanceOf(Uint8Array);
    expect(res.entries['Edges']!.length).toBe(4 + 4 * 20);
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    requireRan(v);
    expect(v.problems).toEqual([]);
    expect(v.report?.['f']?.volume).toBeCloseTo((100 - 4 * (4 - Math.PI)) * 10, 1);
  }, 180000);

  itf('fillet（cad.edges(b).nth(0, { kernel: \'occt\' })）→ 单边圆角 Part::Fillet，FreeCAD 重算体积正确', async () => {
    const code = `const b = cad.box(10, 10, 10)
const f = cad.fillet(b, { edges: [cad.edges(b).nth(0, { kernel: 'occt' })], radius: 2 })
`;
    const res = await convertFaijsToFcstd(code, { label: 'filletref' });
    expect(res.ledger.gaps).toEqual([]);
    const parsed = await parseDocumentXml(res.documentXml);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const props = parsed.value.objects[1]!.properties;
    expect(props.get('EdgeLinks')?.valueXml).toContain('count="1"');
    expect(props.get('EdgeLinks')?.valueXml).toContain('Edge1');
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    requireRan(v);
    expect(v.problems).toEqual([]);
    expect(v.report?.['f']?.volume).toBeCloseTo(1000 - (4 - Math.PI) * 10, 1);
  }, 180000);

  itf('fillet（cad.edges(b) 查询 + nth 选择链）→ 解析为 Part::Fillet Edge1，FreeCAD 重算体积正确', async () => {
    const code = `const b = cad.box(10, 10, 10)
const e = cad.edges(b).nth(0, { kernel: 'occt' })
const f = cad.fillet(b, { edges: [e], radius: 2 })
`;
    const res = await convertFaijsToFcstd(code, { label: 'fillet-chain' });
    expect(res.ledger.gaps).toEqual([]);
    expect(res.model.nodes.map((n) => [n.name, n.type])).toEqual([
      ['b', 'Part::Box'],
      ['f', 'Part::Fillet'],
    ]);
    const parsed = await parseDocumentXml(res.documentXml);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const props = parsed.value.objects[1]!.properties;
    expect(props.get('EdgeLinks')?.valueXml).toContain('count="1"');
    expect(props.get('EdgeLinks')?.valueXml).toContain('Edge1');
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    requireRan(v);
    expect(v.problems).toEqual([]);
    expect(v.report?.['f']?.volume).toBeCloseTo(1000 - (4 - Math.PI) * 10, 1);
  }, 180000);

  itf('chamfer equal / twoDistances / distanceAngle（选择器与 edgeRef）→ Part::Chamfer，FreeCAD 重算体积正确', async () => {
    const code = `const b = cad.box(10, 10, 10)
const c = cad.chamfer(b, { edges: '|Z', type: 'equal', width: 2 })
`;
    const res = await convertFaijsToFcstd(code, { label: 'chamfer' });
    expect(res.ledger.gaps).toEqual([]);
    expect(res.model.nodes.map((n) => [n.name, n.type])).toEqual([
      ['b', 'Part::Box'],
      ['c', 'Part::Chamfer'],
    ]);
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    requireRan(v);
    expect(v.problems).toEqual([]);
    expect(v.report?.['c']?.volume).toBeCloseTo(920, 1);

    const two = `const b = cad.box(10, 10, 10)
const c = cad.chamfer(b, { edges: [cad.edges(b).nth(0, { kernel: 'occt' })], type: 'twoDistances', width1: 1, width2: 3 })
`;
    const r2 = await convertFaijsToFcstd(two, { label: 'chamfer2' });
    expect(r2.ledger.gaps).toEqual([]);
    const v2 = await verifyWithFreeCad(r2.bytes, r2.expected);
    requireRan(v2);
    expect(v2.problems).toEqual([]);
    expect(v2.report?.['c']?.volume).toBeCloseTo(985, 1);

    const da = `const b = cad.box(10, 10, 10)
const c = cad.chamfer(b, { edges: [cad.edges(b).nth(0, { kernel: 'occt' })], type: 'distanceAngle', width: 2, angle: DEGREE(60) })
`;
    const r3 = await convertFaijsToFcstd(da, { label: 'chamfer3' });
    expect(r3.ledger.gaps).toEqual([]);
    const v3 = await verifyWithFreeCad(r3.bytes, r3.expected);
    requireRan(v3);
    expect(v3.problems).toEqual([]);
    expect(v3.report?.['c']?.volume).toBeCloseTo(965.359, 1);
  }, 180000);

  itf('extrude 高级参数（upTo last/plane/offset/both/combine cut/through）→ 原生节点，FreeCAD 重算正确', async () => {
    const code = `const b = cad.box(10, 10, 10)
const s = cad.profile({ contours: [{ closed: true, segments: [
  { kind: 'line', x1: 0, y1: 0, x2: 4, y2: 0 },
  { kind: 'line', x1: 4, y1: 0, x2: 4, y2: 4 },
  { kind: 'line', x1: 4, y1: 4, x2: 0, y2: 4 },
  { kind: 'line', x1: 0, y1: 4, x2: 0, y2: 0 },
] }] })
const eUp = cad.extrude(s, { upTo: 'last', baseFeature: b })
const eOff = cad.extrude(s, { upTo: 'last', baseFeature: b, offset: 2 })
const eCut = cad.extrude(s, { length: 10, combine: 'cut', baseFeature: b })
const eBoth = cad.extrude(s, { length: 10, both: true })
const eThrough = cad.extrude(s, { through: true, combine: 'cut', baseFeature: b })
const ePlane = cad.extrude(s, { upTo: { plane: { point: [0, 0, 6], normal: [0, 0, 1] } }, baseFeature: b })
const eBack = cad.extrude(s, { length: 4, backwardUpTo: { plane: { point: [0, 0, -6], normal: [0, 0, -1] } }, baseFeature: b })
`;
    const res = await convertFaijsToFcstd(code, { label: 'extrude-advanced' });
    expect(res.ledger.gaps).toEqual([]);
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    requireRan(v);
    expect(v.problems).toEqual([]);
    expect(v.report?.['eUp']?.volume).toBeCloseTo(160, 1);
    expect(v.report?.['eOff']?.volume).toBeCloseTo(192, 1);
    expect(v.report?.['eCut']?.volume).toBeCloseTo(840, 1);
    expect(v.report?.['eBoth']?.volume).toBeCloseTo(160, 1);
    expect(v.report?.['eThrough']?.volume).toBeCloseTo(840, 1);
    expect(v.report?.['ePlane']?.volume).toBeCloseTo(96, 1);
    expect(v.report?.['eBack']?.volume).toBeCloseTo(160, 1);
  }, 180000);

  itf('extrude upTo next 与超长哨兵挤出静态夹紧 → 原生节点，FreeCAD 重算正确', async () => {
    const code = `const b = cad.box(10, 10, 10)
const s = cad.profile({ contours: [{ closed: true, segments: [
  { kind: 'line', x1: 0, y1: 0, x2: 4, y2: 0 },
  { kind: 'line', x1: 4, y1: 0, x2: 4, y2: 4 },
  { kind: 'line', x1: 4, y1: 4, x2: 0, y2: 4 },
  { kind: 'line', x1: 0, y1: 4, x2: 0, y2: 0 },
] }] })
const eNext = cad.extrude(s, { upTo: 'next', baseFeature: b })
const eCut = cad.extrude(s, { length: 1000000, normal: [0, 0, 1], combine: 'cut', baseFeature: b })
`;
    const res = await convertFaijsToFcstd(code, { label: 'extrude-upTo-next-clamp' });
    expect(res.ledger.gaps).toEqual([]);
    const clamped = res.model.nodes.filter((n) => n.notes?.includes('extrude-length-clamped'));
    expect(clamped.length).toBe(1);
    const lenProp = clamped[0]!.props.get('LengthFwd') as { value?: number } | undefined;
    expect(lenProp?.value).toBeLessThan(1e5);
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    requireRan(v);
    expect(v.problems).toEqual([]);
    expect(v.report?.['eNext']?.volume).toBeCloseTo(160, 1);
    expect(v.report?.['eCut']?.volume).toBeCloseTo(840, 1);
  }, 180000);

  itf('punchHole 通孔 / 盲孔（box >Z 面）→ 原生 Sketch/Extrusion/Cut，FreeCAD 重算正确', async () => {
    const sq = JSON.stringify([{ segments: [
      { kind: 'line', x1: 8, y1: 8, x2: 12, y2: 8 },
      { kind: 'line', x1: 12, y1: 8, x2: 12, y2: 12 },
      { kind: 'line', x1: 12, y1: 12, x2: 8, y2: 12 },
      { kind: 'line', x1: 8, y1: 12, x2: 8, y2: 8 },
    ] }]);
    const code = `const b = cad.box(20, 20, 10)
const through = cad.punchHole({ contours: ${sq}, on: b, face: '>Z' })
const blind = cad.punchHole({ contours: ${sq}, on: b, face: '>Z', height: 4 })
`;
    const res = await convertFaijsToFcstd(code, { label: 'punch' });
    expect(res.ledger.gaps).toEqual([]);
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    requireRan(v);
    expect(v.problems).toEqual([]);
    expect(v.report?.['through']?.volume).toBeCloseTo(3840, 1);
    expect(v.report?.['blind']?.volume).toBeCloseTo(3936, 1);
  }, 180000);

  itf('pocket（wire profile + box 顶面）→ 原生 Sketch/Extrusion/Cut，FreeCAD 重算正确', async () => {
    const code = `const b = cad.box(20, 20, 10, { pnt: [-10, -10, -5] })
const w = cad.wire([[-2,-2,0],[2,-2,0],[2,2,0],[-2,2,0]], { closed: true })
const q = cad.pocket(b, { profile: w, depth: 3 })
`;
    const res = await convertFaijsToFcstd(code, { label: 'pocket' });
    expect(res.ledger.gaps).toEqual([]);
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    requireRan(v);
    expect(v.problems).toEqual([]);
    expect(v.report?.['q']?.volume).toBeCloseTo(3952, 1);
  }, 180000);

  itf('scale（单轴/三轴与 center、已平移基体）→ Part::Scale，FreeCAD 重算体积与包围盒正确', async () => {
    const code = `const b = cad.box(10, 10, 10)
const s1 = cad.scale(b, 2)
const s3 = cad.scale(b, [2, 3, 4])
const t = cad.translate(b, [5, 0, 0])
const st = cad.scale(t, 2)
const sc = cad.scale(b, [2, 1, 1], { center: [10, 0, 0] })
`;
    const res = await convertFaijsToFcstd(code, { label: 'scale' });
    expect(res.ledger.gaps).toEqual([]);
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    requireRan(v);
    expect(v.problems).toEqual([]);
    expect(v.report?.['s1']?.volume).toBeCloseTo(8000, 1);
    expect(v.report?.['s3']?.volume).toBeCloseTo(24000, 1);
    expect(v.report?.['st']?.volume).toBeCloseTo(8000, 1);
    expect(v.report?.['sc']?.volume).toBeCloseTo(2000, 1);
  }, 180000);

  itf('sketchOnPlane(contours) → SketchObject + Part::Extrusion，FreeCAD 重算体积 1000', async () => {
    const code = `const prof = cad.sketchOnPlane({
  contours: [{ closed: true, segments: [
    { kind: 'line', x1: 0, y1: 0, x2: 20, y2: 0 },
    { kind: 'line', x1: 20, y1: 0, x2: 20, y2: 10 },
    { kind: 'line', x1: 20, y1: 10, x2: 0, y2: 10 },
    { kind: 'line', x1: 0, y1: 10, x2: 0, y2: 0 },
  ] }],
  plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
})
const solid = cad.extrude(prof, [0, 0, 5])
`;
    const res = await convertFaijsToFcstd(code, { label: 'skplane' });
    expect(res.ledger.gaps).toEqual([]);
    expect(res.model.nodes.map((n) => [n.name, n.type])).toEqual([
      ['prof', 'Sketcher::SketchObject'],
      ['solid', 'Part::Extrusion'],
    ]);
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    requireRan(v);
    expect(v.problems).toEqual([]);
    expect(v.report?.['solid']?.volume).toBeCloseTo(1000, 1);
  }, 180000);

  itf('sketchOnPlane(contours) 圆孔 arc 尊重 direction=cw/ccw，FreeCAD 重算面积正确', async () => {
    const code = `const prof = cad.sketchOnPlane({
  contours: [
    { closed: true, segments: [
      { kind: 'line', x1: 0, y1: 0, x2: 20, y2: 0 },
      { kind: 'line', x1: 20, y1: 0, x2: 20, y2: 20 },
      { kind: 'line', x1: 20, y1: 20, x2: 0, y2: 20 },
      { kind: 'line', x1: 0, y1: 20, x2: 0, y2: 0 },
    ] },
    { closed: true, segments: [
      { kind: 'centerStartEndArc', cx: 10, cy: 10, x1: 5, y1: 10, x2: 15, y2: 10, direction: 'cw' },
      { kind: 'centerStartEndArc', cx: 10, cy: 10, x1: 15, y1: 10, x2: 5, y2: 10, direction: 'cw' },
    ] },
  ],
  plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
})
const solid = cad.extrude(prof, [0, 0, 5])
`;
    const res = await convertFaijsToFcstd(code, { label: 'skplane-arc' });
    expect(res.ledger.gaps).toEqual([]);
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    requireRan(v);
    expect(v.problems).toEqual([]);
    expect(v.report?.['solid']?.volume).toBeCloseTo(2000 - 125 * Math.PI, 0);
  }, 180000);

  itf('createSketch({as:"wire"}) 开放折线 → 原生 SketchObject，FreeCAD 重算保留边', async () => {
    const code = `const s = cad.createSketch({
  as: 'wire',
  geoms: [
    { kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },
    { kind: 'line', x1: 10, y1: 0, x2: 10, y2: 5 },
    { kind: 'line', x1: 10, y1: 5, x2: 0, y2: 5 },
  ],
})
`;
    const res = await convertFaijsToFcstd(code, { label: 'sketch-wire' });
    expect(res.ledger.gaps).toEqual([]);
    expect(res.ledger.entries.map((e) => [e.callee, e.disposition])).toEqual([['createSketch', 'native']]);
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    requireRan(v);
    expect(v.problems).toEqual([]);
  }, 180000);

  itf('profile(contours) + revolve(axisPoint, angle=DEGREE(360)) → Part::Revolution，FreeCAD 重算体积 1500π', async () => {
    const code = `const prof = cad.profile({
  contours: [{ closed: true, segments: [
    { kind: 'line', x1: 10, y1: 0, x2: 20, y2: 0 },
    { kind: 'line', x1: 20, y1: 0, x2: 20, y2: 5 },
    { kind: 'line', x1: 20, y1: 5, x2: 10, y2: 5 },
    { kind: 'line', x1: 10, y1: 5, x2: 10, y2: 0 },
  ] }],
})
const ring = cad.revolve(prof, { axis: [0, 1, 0], axisPoint: [0, 0, 0], angle: DEGREE(360) })
`;
    const res = await convertFaijsToFcstd(code, { label: 'rev' });
    expect(res.ledger.gaps).toEqual([]);
    expect(res.model.nodes.map((n) => n.type)).toEqual(['Sketcher::SketchObject', 'Part::Revolution']);
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    requireRan(v);
    expect(v.problems).toEqual([]);
    expect(v.report?.['ring']?.volume).toBeCloseTo(1500 * Math.PI, 0);
  }, 180000);

  itf('profile 整椭圆段 → Part::GeomEllipse，FreeCAD 重算体积与包围盒一致', async () => {
    const tau = 2 * Math.PI;
    const code = `const prof = cad.profile({
  contours: [{ closed: true, segments: [
    { kind: 'ellipse', cx: 0, cy: 0, majorRadius: 10, minorRadius: 5, angleXU: 0, startAngle: 0, endAngle: ${tau} },
  ] }],
})
const body = cad.extrude(prof, 4)
`;
    const res = await convertFaijsToFcstd(code, { label: 'profile-ellipse' });
    expect(res.ledger.gaps).toEqual([]);
    expect(res.documentXml).toContain('Part::GeomEllipse');
    expect(res.documentXml).not.toContain('Part::GeomArcOfEllipse');
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    requireRan(v);
    expect(v.problems).toEqual([]);
    expect(v.report?.['body']?.volume).toBeCloseTo(200 * Math.PI, 1);
  }, 180000);

  itf('sketchOnPlane 椭圆弧段（旋转 + 部分扫角）→ Part::GeomArcOfEllipse，FreeCAD 重算通过', async () => {
    const code = `const w = cad.sketchOnPlane({
  contours: [{ closed: false, segments: [
    { kind: 'ellipse', cx: 2, cy: -1, majorRadius: 10, minorRadius: 4, angleXU: ${Math.PI / 6}, startAngle: 0, endAngle: ${Math.PI / 2} },
  ] }],
  plane: { name: 'XY' },
  as: 'wire',
})`;
    const res = await convertFaijsToFcstd(code, { label: 'wire-ellipse-arc' });
    expect(res.ledger.gaps).toEqual([]);
    expect(res.documentXml).toContain('Part::GeomArcOfEllipse');
    expect(res.documentXml).not.toContain('Part::GeomEllipse');
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    requireRan(v);
    expect(v.problems).toEqual([]);
  }, 180000);

  itf('revolve(angle=参数弧度) → Part::Revolution.Angle 绑定表达式按度折算，FreeCAD 重算体积 375π', async () => {
    // faijs 0.51.2 脚本面 angle 为弧度；PropertyAngle 以求值「度」为准，
    // 提升表达式时必须整体乘 180/π，否则角度缩小 180/π 倍。
    const code = `const a = Math.PI / 2
const prof = cad.profile({
  contours: [{ closed: true, segments: [
    { kind: 'line', x1: 10, y1: 0, x2: 20, y2: 0 },
    { kind: 'line', x1: 20, y1: 0, x2: 20, y2: 5 },
    { kind: 'line', x1: 20, y1: 5, x2: 10, y2: 5 },
    { kind: 'line', x1: 10, y1: 5, x2: 10, y2: 0 },
  ] }],
})
const ring = cad.revolve(prof, { axis: [0, 1, 0], axisPoint: [0, 0, 0], angle: a })
`;
    const res = await convertFaijsToFcstd(code, { label: 'rev-param' });
    expect(res.ledger.gaps).toEqual([]);
    expect(res.model.nodes.map((n) => n.type)).toEqual(['App::VarSet', 'Sketcher::SketchObject', 'Part::Revolution']);
    expect(res.documentXml).toContain('path="Angle"');
    expect(res.documentXml).toContain('expression="(Params.a) * 180 / pi"');
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    requireRan(v);
    expect(v.problems).toEqual([]);
    expect(v.report?.['ring']?.volume).toBeCloseTo(375 * Math.PI, 0);
  }, 180000);

  itf('place(rotation/position) → Part::Compound(Placement)，带 pnt 图元缓存保留 Location', async () => {
    const code = `const b = cad.box(10, 10, 10)
const p = cad.place(b, { rotation: [0, 0, 0, 1], position: [5, 0, 0] })
const hole = cad.cylinder(2, 20, { pnt: [10, 5, -5] })
const r = cad.subtract(p, hole)
`;
    const res = await convertFaijsToFcstd(code, { label: 'placed' });
    expect(res.ledger.gaps).toEqual([]);
    expect(res.model.nodes.map((n) => n.type)).toEqual(['Part::Box', 'Part::Compound', 'Part::Cylinder', 'Part::Cut']);
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    requireRan(v);
    expect(v.problems).toEqual([]);
    expect(v.report?.['r']?.volume).toBeCloseTo(1000 - Math.PI * 4 * 10, 1);
  }, 180000);

  itf('createSketch({shapes}) 语义图元（rect + hole circle）→ SketchObject + Extrusion，FreeCAD 重算带孔体积', async () => {
    const code = `const s = cad.createSketch({
  shapes: [
    { kind: 'rect', w: 20, d: 10 },
    { kind: 'circle', r: 2, at: [5, 2], hole: true },
  ],
})
const e = cad.extrude(s, 5)
`;
    const res = await convertFaijsToFcstd(code, { label: 'shapes' });
    expect(res.ledger.gaps).toEqual([]);
    expect(res.model.nodes.map((n) => n.type)).toEqual(['Sketcher::SketchObject', 'Part::Extrusion']);
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    requireRan(v);
    expect(v.problems).toEqual([]);
    expect(v.report?.['e']?.volume).toBeCloseTo(20 * 10 * 5 - Math.PI * 4 * 5, 0);
  }, 180000);

  itf('beginSketch(...).rect().circle().build() + extrude → builder 链展开为草图 + 拉伸', async () => {
    const code = `const s = cad.beginSketch('XY').rect(20, 10).circle(2, { at: [5, 2], hole: true }).build()
const e = cad.extrude(s, 5)
`;
    const res = await convertFaijsToFcstd(code, { label: 'builder' });
    expect(res.ledger.gaps).toEqual([]);
    expect(res.ledger.entries.map((e) => [e.callee, e.disposition])).toEqual([
      ['beginSketch', 'datum'],
      ['rect', 'datum'],
      ['circle', 'datum'],
      ['build', 'native'],
      ['extrude', 'native'],
    ]);
    expect(res.model.nodes.map((n) => [n.name, n.type])).toEqual([
      ['s', 'Sketcher::SketchObject'],
      ['e', 'Part::Extrusion'],
    ]);
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    requireRan(v);
    expect(v.problems).toEqual([]);
    expect(v.report?.['e']?.volume).toBeCloseTo(20 * 10 * 5 - Math.PI * 4 * 5, 0);
  }, 180000);

  itf('beginSketch 终端 .extrude()：隐式草图 + Part::Extrusion，无约束丢失且 FreeCAD 重算体积正确', async () => {
    const code = `const f = cad.beginSketch('YZ', { offset: 3 }).rect(20, 10).extrude(5)
`;
    const res = await convertFaijsToFcstd(code, { label: 'terminal' });
    expect(res.ledger.gaps).toEqual([]);
    expect(res.model.nodes.map((n) => [n.name, n.type])).toEqual([
      ['f_sketch', 'Sketcher::SketchObject'],
      ['f', 'Part::Extrusion'],
    ]);
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    requireRan(v);
    expect(v.problems).toEqual([]);
    expect(v.report?.['f']?.volume).toBeCloseTo(20 * 10 * 5, 0);
  }, 180000);

  itf('F4 liftBody：顶层实体提升为 PartDesign::Body(BaseFeature)，FreeCAD 重算体积一致', async () => {
    const code = `const b = cad.box(10, 10, 10)
const c = cad.cylinder(3, 20, { pnt: [5, 5, -5] })
const r = cad.subtract(b, c)
`;
    const res = await convertFaijsToFcstd(code, { label: 'lift', liftBody: true });
    expect(res.ledger.gaps).toEqual([]);
    const types = res.model.nodes.map((n) => n.type);
    expect(types).toContain('PartDesign::Body');
    expect(types).toContain('PartDesign::FeatureBase');
    expect(types).toContain('App::Origin');
    expect(res.ledger.visible.some((n) => n.endsWith('_Body'))).toBe(true);
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    requireRan(v);
    expect(v.problems).toEqual([]);
    const bodyName = res.model.nodes.find((n) => n.type === 'PartDesign::Body')!.name;
    expect(v.report?.[bodyName]?.volume).toBeCloseTo(1000 - Math.PI * 9 * 10, 0);
  }, 180000);

  itf('loft（profile + translate 两截面）→ Part::Loft，FreeCAD 重算体积 1000', async () => {
    const code = `const s0 = cad.profile({ contours: [{ closed: true, segments: [
  { kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },
  { kind: 'line', x1: 10, y1: 0, x2: 10, y2: 10 },
  { kind: 'line', x1: 10, y1: 10, x2: 0, y2: 10 },
  { kind: 'line', x1: 0, y1: 10, x2: 0, y2: 0 },
] }] })
const s1 = cad.translate(s0, [0, 0, 10])
const l = cad.loft([s0, s1], { ruled: true })
`;
    const res = await convertFaijsToFcstd(code, { label: 'loft' });
    expect(res.ledger.gaps).toEqual([]);
    expect(res.model.nodes.map((n) => n.type)).toEqual(['Sketcher::SketchObject', 'Part::Compound', 'Part::Loft']);
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    requireRan(v);
    expect(v.problems).toEqual([]);
    expect(v.report?.['l']?.volume).toBeCloseTo(1000, 0);
  }, 180000);

  itf('sweep（profile 截面 + helix 脊柱）→ Part::Sweep，FreeCAD 重算通过', async () => {
    const code = `const sec = cad.profile({ contours: [{ closed: true, segments: [
  { kind: 'line', x1: -1, y1: -1, x2: 1, y2: -1 },
  { kind: 'line', x1: 1, y1: -1, x2: 1, y2: 1 },
  { kind: 'line', x1: 1, y1: 1, x2: -1, y2: 1 },
  { kind: 'line', x1: -1, y1: 1, x2: -1, y2: -1 },
] }] })
const sp = cad.helix({ radius: 5, pitch: 2, turns: 1 })
const sw = cad.sweep(sec, sp)
`;
    const res = await convertFaijsToFcstd(code, { label: 'sweep' });
    expect(res.ledger.gaps).toEqual([]);
    expect(res.model.nodes.map((n) => n.type)).toEqual(['Sketcher::SketchObject', 'Part::Helix', 'Part::Compound', 'Part::Sweep']);
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    requireRan(v);
    expect(v.problems).toEqual([]);
  }, 180000);

  itf('import_brep + assets → imported Part::Feature，FreeCAD 重算体积一致', async () => {
    const facts = await rehearse('const b = cad.box(10, 20, 30)');
    const brep = facts.shapes.get('b')?.brep;
    expect(brep).toBeTruthy();
    const code = 'let S = cad.import_brep({ asset: "BoxSample" })';
    const res = await convertFaijsToFcstd(code, { assets: { BoxSample: new TextEncoder().encode(brep!) } });
    expect(res.ledger.gaps).toEqual([]);
    expect(res.model.nodes.map((n) => n.type)).toEqual(['Part::Feature']);
    expect(res.model.nodes[0]!.fidelity).toBe('imported');
    expect(res.ledger.entries[0]!.disposition).toBe('imported');
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    requireRan(v);
    expect(v.problems).toEqual([]);
    expect(v.report?.['S']?.volume).toBeCloseTo(6000, 0);
  }, 180000);

  itf('rehearsal BREP 缓存不带 triangulation（clean-copy，防超大文本）', async () => {
    const facts = await rehearse('const b = cad.box(10, 20, 30)');
    const brep = facts.shapes.get('b')?.brep;
    expect(brep).toBeTruthy();
    // faijs eager 三角化把三角网挂到 TShape 后，直接 toBREP 会连同
    // PolygonOnTriangulations 一起序列化（076 大网格因此超 V8 单字符串上限
    // 0x1fffffe8，抛 RangeError）。rehearsal 的 clean-copy 导出只写几何。
    expect(brep!).not.toMatch(/PolygonOnTriangulations\s+[1-9]\d*/);
  }, 120000);

  itf('import_brep 缺 assets → 显式 gap（import_brep-asset-missing）', async () => {
    const code = 'let S = cad.import_brep({ asset: "Missing" })';
    let err: unknown;
    try { await convertFaijsToFcstd(code); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(FcGapError);
    expect((err as FcGapError).gaps[0]?.reason).toBe('import_brep-asset-missing');
  }, 180000);

  itf('import_step + assets → imported Part::Feature，FreeCAD 重算体积一致', async () => {
    const { readFileSync } = await import('node:fs');
    const path = await import('node:path');
    const url = await import('node:url');
    const root = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..', '..');
    const step = new Uint8Array(readFileSync(path.join(root, 'test', 'fixtures', 'import-step-box.step')));
    const code = "const s = cad.import_step({ path: 'C:/models/import-step-box.step' })\n";
    const res = await convertFaijsToFcstd(code, { label: 'importStep', assets: { 'import-step-box.step': step } });
    expect(res.ledger.gaps).toEqual([]);
    expect(res.ledger.entries.map((e) => [e.callee, e.disposition])).toEqual([['import_step', 'imported']]);
    const node = res.model.nodes.find((n) => n.outputVar === 's')!;
    expect(node.type).toBe('Part::Feature');
    expect(node.fidelity).toBe('imported');
    expect(node.notes).toContain('imported:import_step');
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    requireRan(v);
    expect(v.problems).toEqual([]);
    expect(v.report?.['s']?.volume).toBeCloseTo(6000, 0);
  }, 180000);

  itf('import_step 缺 assets → 显式 gap（import_step-asset-missing）', async () => {
    const code = "const s = cad.import_step({ path: 'missing.step' })\n";
    let err: unknown;
    try { await convertFaijsToFcstd(code); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(FcGapError);
    expect((err as FcGapError).gaps[0]?.callee).toBe('import_step');
    expect((err as FcGapError).gaps[0]?.reason).toBe('import_step-asset-missing');
  }, 180000);

  itf('cad_mesh.load + cad.fromMesh（已注入网格运行时）→ computed Part::Feature 快照', async () => {
    const f = (pts: number[][]) => `facet normal 0 0 0\nouter loop\n${pts.map((p) => `vertex ${p[0]} ${p[1]} ${p[2]}`).join('\n')}\nendloop\nendfacet`;
    const tri = [
      [[0,0,0],[0,5,0],[10,5,0]], [[0,0,0],[10,5,0],[10,0,0]],
      [[0,0,5],[10,0,5],[10,5,5]], [[0,0,5],[10,5,5],[0,5,5]],
      [[0,0,0],[10,0,0],[10,0,5]], [[0,0,0],[10,0,5],[0,0,5]],
      [[0,5,0],[0,5,5],[10,5,5]], [[0,5,0],[10,5,5],[10,5,0]],
      [[0,0,0],[0,0,5],[0,5,5]], [[0,0,0],[0,5,5],[0,5,0]],
      [[10,0,0],[10,5,0],[10,5,5]], [[10,0,0],[10,5,5],[10,0,5]],
    ];
    const stl = `solid cube\n${tri.map(f).join('\n')}\nendsolid cube\n`;
    const code = "const m = cad_mesh.load('cube.stl', { unit: 'mm' })\nconst s = cad.fromMesh(m, { tol: 1e-4 })\n";
    const res = await convertFaijsToFcstd(code, { label: 'fromMesh', assets: { 'cube.stl': new TextEncoder().encode(stl) } });
    expect(res.ledger.gaps).toEqual([]);
    expect(res.ledger.entries.map((e) => [e.callee, e.disposition])).toEqual([
      ['load', 'non-modeling'],
      ['fromMesh', 'computed'],
    ]);
    const node = res.model.nodes.find((n) => n.outputVar === 's')!;
    expect(node.type).toBe('Part::Feature');
    expect(node.fidelity).toBe('computed');
    expect(node.notes).toContain('op-level-computed:fromMesh');
  }, 180000);

  itf('sketchOnPlane as:wire + 一次样条（裁剪）→ SketchObject，FreeCAD 重算通过', async () => {
    const code = `const w = cad.sketchOnPlane({
  contours: [{ closed: false, segments: [
    { kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },
    { kind: 'spline', degree: 1, poles: [10, 0, 20, 10], knots: [0, 1], multiplicities: [2, 2], periodic: false, first: 0.5, last: 1, x1: 15, y1: 5, x2: 20, y2: 10 },
  ] }],
  plane: { name: 'XY' },
  as: 'wire',
})`;
    const res = await convertFaijsToFcstd(code, { label: 'wire-spline' });
    expect(res.ledger.gaps).toEqual([]);
    expect(res.model.nodes.map((n) => n.type)).toEqual(['Sketcher::SketchObject']);
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    requireRan(v);
    expect(v.problems).toEqual([]);
  }, 180000);

  itf('sketchOnPlane as:wire 多 line 开放轮廓（2 条分离线 / 3 段）→ 全部几何写入 SketchObject，FreeCAD 重算通过', async () => {
    const code = `const w = cad.sketchOnPlane({
  contours: [
    { closed: false, segments: [{ kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 }] },
    { closed: false, segments: [
      { kind: 'line', x1: 50, y1: 50, x2: 60, y2: 50 },
      { kind: 'line', x1: 60, y1: 50, x2: 60, y2: 60 },
    ] },
  ],
  plane: { name: 'XY' },
  as: 'wire',
})`;
    const res = await convertFaijsToFcstd(code, { label: 'wire-multi-line' });
    expect(res.ledger.gaps).toEqual([]);
    expect(res.model.nodes.map((n) => n.type)).toEqual(['Sketcher::SketchObject']);
    // 两个 contour 的全部 3 条线都写进草图（不得只取第一条）
    expect(res.documentXml.match(/Part::GeomLineSegment/g) ?? []).toHaveLength(3);
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    requireRan(v);
    expect(v.problems).toEqual([]);
  }, 180000);

  itf('sketchOnPlane as:wire 多 bspline 开放轮廓（2 条分离三次样条）→ 2× Part::GeomBSplineCurve，FreeCAD 重算通过', async () => {
    const code = `const w = cad.sketchOnPlane({
  contours: [
    { closed: false, segments: [
      { kind: 'spline', degree: 2, poles: [0, 0, 5, 10, 10, 0], knots: [0, 1], multiplicities: [3, 3], periodic: false, first: 0, last: 1, x1: 0, y1: 0, x2: 10, y2: 0 },
    ] },
    { closed: false, segments: [
      { kind: 'spline', degree: 2, poles: [50, 50, 55, 60, 60, 50], knots: [0, 1], multiplicities: [3, 3], periodic: false, first: 0, last: 1, x1: 50, y1: 50, x2: 60, y2: 50 },
    ] },
  ],
  plane: { name: 'XY' },
  as: 'wire',
})`;
    const res = await convertFaijsToFcstd(code, { label: 'wire-multi-bspline' });
    expect(res.ledger.gaps).toEqual([]);
    expect(res.model.nodes.map((n) => n.type)).toEqual(['Sketcher::SketchObject']);
    expect(res.documentXml.match(/Part::GeomBSplineCurve/g) ?? []).toHaveLength(2);
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    requireRan(v);
    expect(v.problems).toEqual([]);
  }, 180000);

  itf('contour spline 非全 1 rational / 裁剪超域 → 静态 gap（不静默降级）', async () => {
    const rational = `const w = cad.sketchOnPlane({
  contours: [{ closed: false, segments: [
    { kind: 'spline', degree: 2, poles: [0, 0, 5, 10, 10, 0], knots: [0, 1], multiplicities: [3, 3], periodic: false, weights: [1, 0.8, 1], first: 0, last: 1, x1: 0, y1: 0, x2: 10, y2: 0 },
  ] }],
  plane: { name: 'XY' },
  as: 'wire',
})`;
    let err: unknown;
    try { await convertFaijsToFcstd(rational); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(FcGapError);
    expect((err as FcGapError).gaps[0]?.reason).toBe('contour-spline-rational-unsupported');
    const trimmed = rational.replace(', weights: [1, 0.8, 1]', '').replace('first: 0, last: 1', 'first: 0, last: 0.5');
    let err2: unknown;
    try { await convertFaijsToFcstd(trimmed); } catch (e) { err2 = e; }
    expect(err2).toBeInstanceOf(FcGapError);
    expect((err2 as FcGapError).gaps[0]?.reason).toBe('contour-spline-trim-unsupported');
  }, 180000);

  itf('外观 setColor/setOpacity/setAppearance → GuiDocument.xml（ShapeColor/Transparency），FreeCAD 重算仍通过', async () => {
    const code = `const b = cad.box(20, 20, 10)
const c = b.setColor('#ff0000')
c.setOpacity(0.5)
`;
    const res = await convertFaijsToFcstd(code, { label: 'appearance' });
    expect(res.ledger.gaps).toEqual([]);
    expect(res.ledger.entries.map((e) => [e.callee, e.disposition])).toEqual([
      ['box', 'native'], ['setColor', 'non-modeling'], ['setOpacity', 'non-modeling'],
    ]);
    expect(Object.keys(res.entries)).toContain('GuiDocument.xml');
    const gui = new TextDecoder().decode(res.entries['GuiDocument.xml']);
    // 0xFF0000 打包为 0xRRGGBB00 = 4278190080；opacity 0.5 → Transparency 50
    expect(gui).toContain('name="b"');
    expect(gui).toContain('<PropertyColor value="4278190080"/>');
    expect(gui).toContain('<Integer value="50"/>');
    expect(gui).toContain('<Bool value="true"/>');
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    requireRan(v);
    expect(v.problems).toEqual([]);
  }, 180000);

  itf('setAppearance({color:[r,g,b,a], opacity}) → GuiDocument.xml', async () => {
    const code = `const b = cad.box(10, 10, 10)
b.setAppearance({ color: [0, 128, 255, 153], opacity: 0.8 })
`;
    const res = await convertFaijsToFcstd(code);
    expect(res.ledger.gaps).toEqual([]);
    const gui = new TextDecoder().decode(res.entries['GuiDocument.xml']);
    // 0x0080FF00 = 8453888；(1-0.8)*100 = 20
    expect(gui).toContain('<PropertyColor value="8453888"/>');
    expect(gui).toContain('<Integer value="20"/>');
  }, 180000);

  itf('setFaceColor 显式 gap（面级外观暂不支持）', async () => {
    const code = `const b = cad.box(10, 10, 10)
b.setFaceColor([0], '#00ff00')
`;
    let err: unknown;
    try { await convertFaijsToFcstd(code); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(FcGapError);
    expect((err as FcGapError).gaps[0]?.reason).toBe('appearance-face-color-unsupported');
  }, 180000);

  itf('group / assembly（无约束）→ Part::Compound，do_assemble 记 non-modeling', async () => {
    const code = `const a = cad.box(10, 10, 10)
const b = cad.box(10, 10, 10, { pnt: [20, 0, 0] })
const g = cad.group({ name: 'G', members: [a, b] })
const asm = cad.assembly({ name: 'A', members: [a, b] })
asm.do_assemble()
`;
    const res = await convertFaijsToFcstd(code, { label: 'asm' });
    expect(res.ledger.gaps).toEqual([]);
    expect(res.model.nodes.map((n) => n.type)).toEqual([
      'Part::Box', 'Part::Box', 'Part::Compound', 'Part::Compound',
    ]);
    expect(res.ledger.entries.map((e) => [e.callee, e.disposition])).toEqual([
      ['box', 'native'], ['box', 'native'], ['group', 'composed'], ['assembly', 'composed'], ['do_assemble', 'non-modeling'],
    ]);
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    requireRan(v);
    expect(v.problems).toEqual([]);
  }, 180000);

  itf('assembly 带 mate 约束 + do_assemble() → 求解位姿烘焙进成员 Placement，FreeCAD 重算一致', async () => {
    const code = `const part0 = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })
const part1 = cad.box(20, 20, 20, { pnt: [30, -10, -10] })
const asm0 = cad.assembly({ name: 'B', members: [part0, part1], constraints: [
  { type: 'fixed', part: 'part0' },
  { type: 'mate',
    a: { part: 'part0', face: { center: [0, 0, 10], normal: [0, 0, 1] } },
    b: { part: 'part1', face: { center: [40, 0, -10], normal: [0, 0, -1] } } },
] })
asm0.do_assemble()
`;
    const res = await convertFaijsToFcstd(code, { label: 'asm-mate' });
    expect(res.ledger.gaps).toEqual([]);
    expect(res.ledger.entries.map((e) => [e.callee, e.disposition])).toEqual([
      ['box', 'native'], ['box', 'native'], ['assembly', 'composed'], ['do_assemble', 'rebuilt'],
    ]);
    expect(res.ledger.entries[3]?.reason).toBe('assembly-solve-baked');
    const part1 = res.model.nodes.find((n) => n.name === 'part1')!;
    const pl = part1.props.get('Placement');
    expect(pl?.tag).toBe('placement');
    if (pl?.tag === 'placement') {
      expect(pl.value.px).toBeCloseTo(-10, 6);
      expect(pl.value.py).toBeCloseTo(-10, 6);
      expect(pl.value.pz).toBeCloseTo(10, 6);
    }
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    requireRan(v);
    expect(v.problems).toEqual([]);
  }, 180000);

itf('wedge 角度双输入（angleRad / angleDeg）与位置参数形态一致，旧 angle 字段显式拒绝', async () => {
    const variants = [
      `const w = cad.wedge({ width: 30, height: 20, angleRad: DEGREE(60), length: 10 })\n`,
      `const w = cad.wedge({ width: 30, height: 20, angleDeg: 60, length: 10 })\n`,
      `const w = cad.wedge(30, 20, DEGREE(60), 10)\n`,
    ];
    for (const code of variants) {
      const res = await convertFaijsToFcstd(code, { label: 'wedge-angle-dual' });
      expect(res.ledger.gaps).toEqual([]);
      expect(res.model.nodes.map((n) => n.type)).toEqual(['Sketcher::SketchObject', 'Part::Extrusion', 'Part::Compound']);
    }
    await expect(convertFaijsToFcstd(
      `const w = cad.wedge({ width: 30, height: 20, angle: DEGREE(60), length: 10 })\n`,
    )).rejects.toThrow(/E_ANGLE_LEGACY_FIELD/);
  }, 60000);

  itf('对齐 faijs 0.52 弧度契约：旧关节字段 min/max/value 被显式拒绝', async () => {
    const code = `let part0 = cad.box(10, 10, 10)
let part1 = cad.box(10, 10, 10, { pnt: [10, 0, 0] })
let asm = cad.assembly({
  name: 'legacy-joint',
  members: [part0, part1],
  joints: [{ type: 'revolute', parent: 'part0', child: 'part1',
    axis: { origin: [0, 0, 0], direction: [0, 0, 1] }, min: -180, max: 180, value: 90 }],
  drive: { part1: 90 },
})
asm.solve()
`;
    await expect(convertFaijsToFcstd(code, { label: 'legacy-joint' }))
      .rejects.toThrow(/field "min" was removed/);
  }, 30000);

itf('assembly revolute joint + drive + solve() → 旋转位姿烘焙进 Placement，FreeCAD 重算一致', async () => {
    const code = `let part0 = cad.box(60, 40, 10, { pnt: [-30, -20, -5] })
let part1 = cad.box(30, 30, 20, { pnt: [-15, -15, -10] })
let asm1 = cad.assembly({
  name: 'revolute-demo',
  members: [part0, part1],
  constraints: [{ type: 'fixed', part: 'part0' }],
  joints: [
    { type: 'revolute', parent: 'part0', child: 'part1',
      axis: { origin: [0, 0, 0], direction: [0, 0, 1] },
      minRad: DEGREE(-180), maxRad: DEGREE(180), valueRad: DEGREE(90) },
  ],
  drive: { part1: DEGREE(90) },
})
asm1.solve()
`;
    const res = await convertFaijsToFcstd(code, { label: 'asm-joint' });
    expect(res.ledger.gaps).toEqual([]);
    expect(res.ledger.entries.map((e) => [e.callee, e.disposition])).toEqual([
      ['box', 'native'], ['box', 'native'], ['assembly', 'composed'], ['solve', 'rebuilt'],
    ]);
    const part1 = res.model.nodes.find((n) => n.name === 'part1')!;
    const pl = part1.props.get('Placement');
    expect(pl?.tag).toBe('placement');
    if (pl?.tag === 'placement') {
      // 绕 Z 轴 90°：四元数 (x,y,z,w) ≈ (0,0,sin45°,cos45°)
      expect(Math.abs(pl.value.q2)).toBeCloseTo(Math.SQRT1_2, 6);
      expect(Math.abs(pl.value.q3)).toBeCloseTo(Math.SQRT1_2, 6);
    }
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    requireRan(v);
    expect(v.problems).toEqual([]);
  }, 180000);

itf('assembly 带 constraints 但未 solve → 显式 gap（不静默丢弃约束）', async () => {
    const code = `const a = cad.box(10, 10, 10)
const b = cad.box(10, 10, 10)
const asm = cad.assembly({ members: [a, b], constraints: [{ type: 'fixed', part: 'a' }] })
`;
    let err: unknown;
    try { await convertFaijsToFcstd(code); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(FcGapError);
    expect((err as FcGapError).gaps[0]?.reason).toBe('assembly-constraints-unsolved');
  }, 180000);

  itf('screw / svgExtrude → 登记 op 级 computed Part::Feature（notes 标明 op 算法），FreeCAD 可加载', async () => {
    for (const [label, code, volCheck] of [
      ['screw', `const s = cad.screw({ spec: 'M6', length: 20, thread: 'none', head: 'hex' })`, 500],
      ['svgExtrude', `const g = cad.svgExtrude({ svg: '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"><rect x="0" y="0" width="20" height="10"/></svg>', depth: 3, targetLongSide: 20 })`, 500],
    ] as const) {
      const res = await convertFaijsToFcstd(code, { label });
      expect(res.ledger.gaps, label).toEqual([]);
      expect(res.ledger.entries.map((e) => e.disposition), label).toEqual(['computed']);
      expect(res.model.nodes[0]!.type, label).toBe('Part::Feature');
      expect(res.model.nodes[0]!.fidelity, label).toBe('computed');
      expect(res.model.nodes[0]!.notes, label).toContain(`op-level-computed:${label}`);
      const v = await verifyWithFreeCad(res.bytes, res.expected);
      requireRan(v);
      expect(v.problems, label).toEqual([]);
      const vol = Object.values(v.report ?? {})[0]?.volume ?? 0;
      expect(vol, label).toBeGreaterThan(volCheck);
    }
  }, 360000);

  itf('模板 schema 门禁：未登记类型/属性直接拒绝（编程错误，非 gap）', () => {
    const model = {
      nodes: [{
        name: 'x', type: 'Part::Nope', statementId: 's1', fidelity: 'native' as const,
        props: new Map([['Label', { tag: 'string' as const, type: 'App::PropertyString' as const, value: 'x' }]]),
      }],
      ledger: { entries: [], gaps: [], visible: [], params: {} },
    };
    expect(validateModelSchema(model)).toContain("x: unregistered FreeCAD type 'Part::Nope'");
    const badProp = {
      nodes: [{
        name: 'b', type: 'Part::Box', statementId: 's1', fidelity: 'native' as const,
        props: new Map<string, import('./ir.js').FcProp>([
          ['Label', { tag: 'string', type: 'App::PropertyString', value: 'b' }],
          ['Bogus', { tag: 'bool', type: 'App::PropertyBool', value: true }],
          ['Length', { tag: 'string', type: 'App::PropertyString', value: 'nope' }],
        ]),
      }],
      ledger: { entries: [], gaps: [], visible: [], params: {} },
    };
    const problems = validateModelSchema(badProp);
    expect(problems).toContain('b.Bogus: prop not registered for Part::Box');
    expect(problems.some((p) => p.startsWith('b.Length:'))).toBe(true);
    expect(Object.keys(OBJECT_SCHEMA)).toContain('Part::Fillet');
  });

  itf('Phase 1 夹具/schema：LinkSubList 序列化、Part::DatumPlane/DatumLine 登记', () => {
    expect(Object.keys(OBJECT_SCHEMA)).toEqual(expect.arrayContaining(['Part::DatumPlane', 'Part::DatumLine']));
    const prop = fprops.linkSubList([{ base: 'b', subs: ['Face1', 'Face2'] }]);
    const xmlText = serializeProperty('AttachmentSupport', prop);
    expect(xmlText).toContain('type="App::PropertyLinkSubList"');
    expect(xmlText).toContain('<LinkSubList count="1">');
    expect(xmlText).toContain('<LinkSub value="b" count="2"><Sub value="Face1"/><Sub value="Face2"/></LinkSub>');
    const model = {
      nodes: [{
        name: 'd', type: 'Part::DatumPlane', statementId: 's1', fidelity: 'datum' as const,
        props: new Map<string, import('./ir.js').FcProp>([
          ['Label', fprops.string('d')],
          ['AttachmentSupport', prop],
          ['MapMode', fprops.enum(4)],
          ['MapReversed', fprops.bool(false)],
          ['AttachmentOffset', fprops.placement({ px: 0, py: 0, pz: 0, q0: 0, q1: 0, q2: 0, q3: 1 })],
        ]),
      }],
      ledger: { entries: [], gaps: [], visible: [], params: {} },
    };
    expect(validateModelSchema(model)).toEqual([]);
    expect(validateModelSchema(model).some((p) => p.startsWith('d.'))).toBe(false);
  });

  itf('运行时独立性：convert.ts 依赖闭包不引用 child_process / freecadcmd / fs，也不含内嵌 Python 生成', async () => {
    const { readFileSync } = await import('node:fs');
    const url = await import('node:url');
    const path = await import('node:path');
    const dir = path.dirname(url.fileURLToPath(import.meta.url));
    const forbidden = ['node:child_process', 'child_process', 'freecadcmd', 'FreeCADCmd', 'verifyWithFreeCad', 'findFreeCadCmd', 'faijs_embedded_ops', 'PropertyPythonObject', 'App::PropertyPythonObject'];
    for (const file of ['convert.ts', 'plan.ts', 'xml.ts', 'ir.ts', 'frontend.ts', 'rehearse.ts', 'lift.ts', 'schema.ts', 'selfcheck.ts', 'coverage.ts']) {
      const text = readFileSync(path.join(dir, file), 'utf8');
      for (const token of forbidden) expect(text.includes(token), `${file} must not contain ${token}`).toBe(false);
    }
    // convert.ts 不得 import verify.ts（开发期 FreeCAD 校验）
    const convertText = readFileSync(path.join(dir, 'convert.ts'), 'utf8');
    expect(convertText).not.toContain("./verify.js");
    expect(convertText).not.toContain('node:fs');
  });

  itf('schema 枚举白名单：来自 FreeCAD 夹具的枚举索引越界即拒绝', () => {
    const mk = (dirMode: number) => ({
      nodes: [{
        name: 'e', type: 'Part::Extrusion', statementId: 's1', fidelity: 'native' as const,
        props: new Map<string, import('./ir.js').FcProp>([
          ['Label', { tag: 'string', type: 'App::PropertyString', value: 'e' }],
          ['DirMode', { tag: 'int', type: 'App::PropertyEnumeration', value: dirMode }],
        ]),
      }],
      ledger: { entries: [], gaps: [], visible: [], params: {} },
    });
    expect(FC_ENUMS['Part::Extrusion']?.['DirMode']).toEqual(['Custom', 'Edge', 'Normal']);
    expect(validateModelSchema(mk(0))).toEqual([]);
    const bad = validateModelSchema(mk(3));
    expect(bad.some((p) => p.includes('enum index 3 out of range [0, 2]'))).toBe(true);
  });

  itf('FREECADCMD 屏蔽 + 确定性：同输入两次转换字节完全一致且无 FreeCAD 调用', async () => {
    const oldCmd = process.env.FREECADCMD;
    const oldPath = process.env.PATH;
    process.env.FREECADCMD = 'Z:\\definitely-missing\\freecadcmd.exe';
    process.env.PATH = '';
    try {
      const code = `const b = cad.box(10, 10, 10)
const u = cad.unifySameDomain(b)
`;
      const r1 = await convertFaijsToFcstd(code, { label: 'det' });
      const r2 = await convertFaijsToFcstd(code, { label: 'det' });
      expect(Array.from(r1.bytes)).toEqual(Array.from(r2.bytes));
      expect(r1.ledger.gaps).toEqual([]);
    } finally {
      if (oldCmd === undefined) delete process.env.FREECADCMD; else process.env.FREECADCMD = oldCmd;
      if (oldPath === undefined) delete process.env.PATH; else process.env.PATH = oldPath;
    }
  });

  itf('R1 运行时零 FreeCAD 依赖：屏蔽 freecadcmd 跑代表用例并校验 golden SHA-256', async () => {
    // 金标口径：BREP 缓存经 rehearsal 的 clean-copy 导出（copy() 不带 triangulation），
    // 不含 PolygonOnTriangulations；换导出实现时这些哈希会整体变化，需同步重基。
    // 两套导出实现并存：faijs-native（原生 OCCT，Windows x64 默认）与 Node occt-wasm
    // （Linux CI / 无 runner / FAIJS_FCSTD_EXECUTOR=node）。两者 BREP 文本的浮点
    // 序列化/结构顺序不同 → 字节哈希不同，但几何等价（roundtrip gate 验证）。
    const { createHash } = await import('node:crypto');
    const backend = await activeRehearsalBackend();
    const oldCmd = process.env.FREECADCMD;
    const oldPath = process.env.PATH;
    process.env.FREECADCMD = 'Z:\\definitely-missing\\freecadcmd.exe';
    process.env.PATH = '';
    // [name, code, nativeGolden, nodeGolden]
    const cases: [string, string, string, string][] = [
      ['box_unify', `const b = cad.box(10, 10, 10)
const u = cad.unifySameDomain(b)
`, '5ef6acd1a274ae5413eddbb96bbad0dbf637a27da95e749c334928ab45df2917', '5ef6acd1a274ae5413eddbb96bbad0dbf637a27da95e749c334928ab45df2917'],
      ['draft', `const p0 = cad.box(20, 20, 10, { pnt: [0, 0, 0] })
const p1 = cad.draft(p0, { faces: [cad.faces(p0).nth(0, { kernel: 'occt' })], angleRad: DEGREE(3), neutral: { point: [0, 0, 0], normal: [0, 0, 1] } })
`, '58be21e2cc17d202518ec1ad2fb0bcc58bdd22336ee3c4399056aa34d24c433f', '340fa74cbe884ada0094de543da52f3dc0512acd467e00cda767daf1b07db75a'],
      ['drill', `const part0 = cad.box(40, 40, 20, { pnt: [-20, -20, -10] })
const part1 = cad.fai_drill(part0, { diameter: 2.5, depth: 0, position: [0, 0, 10], direction: 'z' })
`, 'f9b7cf0897eead6f9ffafb95fac7fd052c60f715eba705b187af877aea4a4d73', '721eb0356ce3482c7fd3ba6ee6509aa863562a51f4185c3b7c8956add246060b'],
      ['split', `const b = cad.box(10, 10, 10)
const t = cad.box(10, 10, 10, { pnt: [5, 0, 0] })
const s = cad.split(b, [t])
`, '1ed307a0cdc4d1ccaffcf62f73ad3c76d0c39a00b9e4f8722a9c50c55b13dce5', '6768d32b1538a4d101c9c673e96be5c46ab29daf996620dbc3642652f260f73d'],
      ['screw_rod', `const s = cad.screw({ spec: 'M6', length: 20, thread: 'none', head: 'none' })
`, '7354bdd53ff28554677efc9b292ac710056abcbc652e2105117bf0962784e620', '37e9eb5467bd62c2cb79c8ca37c73c9b6fa9185b3a6527b7ea6a06220c597823'],
      ['svg', `const g = cad.svgExtrude({ svg: '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"><rect x="0" y="0" width="20" height="10"/></svg>', depth: 3, targetLongSide: 20 })
`, '53989fbfd81fc9ea0146829a3b89e6d56a5829d87d908c5a45833263d2811a29', '53989fbfd81fc9ea0146829a3b89e6d56a5829d87d908c5a45833263d2811a29'],
    ];
    try {
      for (const [name, code, nativeGolden, nodeGolden] of cases) {
        const res = await convertFaijsToFcstd(code, { label: name });
        expect(res.ledger.gaps, name).toEqual([]);
        const hash = createHash('sha256').update(res.bytes).digest('hex');
        expect(hash, `${name} (${backend})`).toBe(backend === 'native' ? nativeGolden : nodeGolden);
      }
    } finally {
      if (oldCmd === undefined) delete process.env.FREECADCMD; else process.env.FREECADCMD = oldCmd;
      if (oldPath === undefined) delete process.env.PATH; else process.env.PATH = oldPath;
    }
  }, 180000);

  itf('Phase 4 CLI：单文件 --params/--report、--assets、批量 --out-dir 与 gap 拒绝', async () => {
    const { mkdtemp, mkdir, writeFile, readFile, rm } = await import('node:fs/promises');
    const { existsSync, readFileSync } = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const url = await import('node:url');
    const { execFile } = await import('node:child_process');
    const { promisify } = await import('node:util');
    const root = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..', '..');
    const tsxCli = path.join(root, 'node_modules', 'tsx', 'dist', 'cli.mjs');
    const cli = path.join(root, 'src', 'to-fcstd', 'cli.ts');
    const runCli = async (args: string[], envOverride: Record<string, string> = {}) => {
      try {
        const out = await promisify(execFile)(process.execPath, [tsxCli, cli, ...args], {
          cwd: root, timeout: 90000,
          env: { ...process.env, FREECADCMD: 'Z:\\definitely-missing\\freecadcmd.exe', ...envOverride },
        });
        return { code: 0, stdout: out.stdout, stderr: out.stderr };
      } catch (e) {
        const err = e as { code?: number; stdout?: string; stderr?: string };
        return { code: typeof err.code === 'number' ? err.code : 1, stdout: err.stdout ?? '', stderr: err.stderr ?? '' };
      }
    };
    const dir = await mkdtemp(path.join(os.tmpdir(), 'faijs-cli-'));
    try {
      const paramInput = path.join(dir, 'param.faijs');
      await writeFile(paramInput, 'const W = 10\nconst b = cad.box(W, 10, 10)\n', 'utf8');
      const singleOut = path.join(dir, 'param.FCStd');
      const singleReport = path.join(dir, 'single-report.json');
      const r1 = await runCli([paramInput, '-o', singleOut, '--params', 'W=20', '--report', singleReport]);
      expect(r1.code, r1.stderr).toBe(0);
      expect(existsSync(singleOut)).toBe(true);
      const rep1 = JSON.parse(await readFile(singleReport, 'utf8')) as {
        entries: { callee: string; disposition: string }[];
        params: Record<string, unknown>;
        coverage: { coverage: number; byCallee: Record<string, { coverage: number | null; nativeParametric: number }> };
      };
      expect(rep1.entries.filter((e) => e.callee !== 'VarSet').map((e) => [e.callee, e.disposition])).toEqual([['box', 'native']]);
      expect(rep1.params['W']).toBe(20);
      expect(rep1.coverage.coverage).toBe(1);
      expect(rep1.coverage.byCallee['box']?.coverage).toBe(1);

      const facts = await rehearse('const b = cad.box(10, 20, 30)');
      const brep = facts.shapes.get('b')?.brep;
      expect(brep).toBeTruthy();
      const assetsDir = path.join(dir, 'assets');
      await mkdir(assetsDir);
      await writeFile(path.join(assetsDir, 'BoxSample.brp'), brep!, 'utf8');
      await writeFile(path.join(assetsDir, 'import-step-box.step'), readFileSync(path.join(root, 'test', 'fixtures', 'import-step-box.step')));
      const assetInput = path.join(dir, 'asset.faijs');
      await writeFile(assetInput, 'let S = cad.import_brep({ asset: "BoxSample" })\n', 'utf8');
      const assetOut = path.join(dir, 'asset.FCStd');
      const r2 = await runCli([assetInput, '--assets', assetsDir, '-o', assetOut]);
      expect(r2.code, r2.stderr).toBe(0);
      expect(existsSync(assetOut)).toBe(true);
      const stepInput = path.join(dir, 'step.faijs');
      await writeFile(stepInput, "const s = cad.import_step({ path: 'C:/models/import-step-box.step' })\n", 'utf8');
      const stepOut = path.join(dir, 'step.FCStd');
      const r2b = await runCli([stepInput, '--assets', assetsDir, '-o', stepOut]);
      expect(r2b.code, r2b.stderr).toBe(0);
      expect(existsSync(stepOut)).toBe(true);

      const goodInput = path.join(dir, 'good.faijs');
      await writeFile(goodInput, 'const b = cad.box(10, 10, 10)\n', 'utf8');
      const gapInput = path.join(dir, 'gap.faijs');
      await writeFile(gapInput, "const s = cad.import_step({ path: 'missing.step' })\n", 'utf8');
      const outDir = path.join(dir, 'out');
      const batchReport = path.join(dir, 'batch-report.json');
      const r3 = await runCli([goodInput, gapInput, '--out-dir', outDir, '--report', batchReport]);
      expect(r3.code).toBe(1);
      expect(existsSync(path.join(outDir, 'good.FCStd'))).toBe(true);
      expect(existsSync(path.join(outDir, 'gap.FCStd'))).toBe(false);
      const rep3 = JSON.parse(await readFile(batchReport, 'utf8')) as {
        total: number; succeeded: number; failed: number;
        results: { ok: boolean; gaps?: { callee: string }[]; error?: string }[];
      };
      expect(rep3.total).toBe(2);
      expect(rep3.succeeded).toBe(1);
      expect(rep3.failed).toBe(1);
      expect(rep3.results[1]?.ok).toBe(false);
      expect(rep3.results[1]?.error).toBe('gap');
      expect(rep3.results[1]?.gaps?.[0]?.callee).toBe('import_step');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 180000);

  itf('schema 与 FreeCAD 1.1.4 夹具一致：OBJECT_SCHEMA 每个属性名/形态都能在 property-schema.json 找到', async () => {
    const { readFileSync } = await import('node:fs');
    const path = await import('node:path');
    const url = await import('node:url');
    const root = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..', '..');
    const fixture = JSON.parse(readFileSync(path.join(root, 'test', 'fixtures', 'fcstd', 'property-schema.json'), 'utf8')) as Record<string, { addObject?: boolean; props?: Record<string, { type?: string }> }>;
    const TAG_TYPE: Record<string, string> = {
      string: 'App::PropertyString',
      bool: 'App::PropertyBool',
      vector: 'App::PropertyVector',
      link: 'App::PropertyLink',
      xlink: 'App::PropertyXLink',
      hiddenLink: 'App::PropertyLinkHidden',
      linkList: 'App::PropertyLinkList',
      linkSub: 'App::PropertyLinkSub',
      linkSubList: 'App::PropertyLinkSubList',
      placement: 'App::PropertyPlacement',
      partShape: 'Part::PropertyPartShape',
      expressionEngine: 'App::PropertyExpressionEngine',
      geometryList: 'Part::PropertyGeometryList',
      constraintList: 'App::PropertyConstraintList',
      filletEdges: 'Part::PropertyFilletEdges',
    };
    const problems: string[] = [];
    for (const [type, rec] of Object.entries(fixture)) {
      if (!OBJECT_SCHEMA[type] || rec.addObject !== true) continue;
      for (const [prop, rule] of Object.entries((OBJECT_SCHEMA[type] as unknown as { props: Record<string, { tags: string[]; propTypes?: string[] }> }).props)) {
        const actual = rec.props?.[prop]?.type;
        if (!actual) { problems.push(`${type}.${prop}: not in FreeCAD fixture`); continue; }
        if (rule.propTypes) {
          if (!rule.propTypes.includes(actual)) problems.push(`${type}.${prop}: fixture type ${actual} not in [${rule.propTypes.join(', ')}]`);
        } else if (rule.tags.length === 1 && TAG_TYPE[rule.tags[0]!]) {
          const want = TAG_TYPE[rule.tags[0]!]!;
          if (actual !== want) problems.push(`${type}.${prop}: fixture type ${actual} != ${want}`);
        }
      }
      // 反向：schema 里登记为 enum 的属性必须在夹具枚举白名单里
      for (const [prop, rule] of Object.entries((OBJECT_SCHEMA[type] as unknown as { props: Record<string, { propTypes?: string[] }> }).props)) {
        if (rule.propTypes?.includes('App::PropertyEnumeration') && !FC_ENUMS[type]?.[prop]?.length) {
          problems.push(`${type}.${prop}: enum whitelist missing`);
        }
      }
    }
    expect(problems).toEqual([]);
  });

  itf('Phase 2 参考宏几何对拍：copy / reverseShape / unifySameDomain / wireFromEdges / faceFromWire 的 faijs 结果与 FreeCAD 参考实现不变量一致', async () => {
    const { existsSync } = await import('node:fs');
    const { mkdtemp, writeFile, rm } = await import('node:fs/promises');
    const os = await import('node:os');
    const path = await import('node:path');
    const url = await import('node:url');
    const { execFile } = await import('node:child_process');
    const { promisify } = await import('node:util');
    const root = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..', '..');
    const candidates = [
      process.env.FREECADCMD,
      'C:\\Users\\zhang\\AppData\\Local\\Programs\\FreeCAD 1.1\\bin\\freecadcmd.exe',
    ].filter((x): x is string => !!x && existsSync(x));
    if (candidates.length === 0) return;

    const code = `const b = cad.box(10, 10, 10)
const b2 = cad.box(10, 10, 10, { pnt: [10, 0, 0] })
const f = cad.union(b, b2)
const c = cad.copy(b)
const r = cad.reverseShape(b)
const u = cad.unifySameDomain(f)
const e1 = cad.edge([0, 0, 0], [10, 0, 0])
const e2 = cad.edge([10, 0, 0], [10, 10, 0])
const w = cad.wireFromEdges([e1, e2])
const w0 = cad.wire([[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0]], { closed: true })
const face = cad.faceFromWire(w0)
`;
    const facts = await rehearse(code);
    const cases: { op: string; inputVars: string[]; outVar: string }[] = [
      { op: 'copy', inputVars: ['b'], outVar: 'c' },
      { op: 'reverseShape', inputVars: ['b'], outVar: 'r' },
      { op: 'unifySameDomain', inputVars: ['f'], outVar: 'u' },
      { op: 'wireFromEdges', inputVars: ['e1', 'e2'], outVar: 'w' },
      { op: 'faceFromWire', inputVars: ['w0'], outVar: 'face' },
    ];
    const dir = await mkdtemp(path.join(os.tmpdir(), 'faijs-op-ref-'));
    try {
      const job: { op: string; input?: string; inputs?: string[] }[] = [];
      for (const c of cases) {
        const inPaths: string[] = [];
        for (const iv of c.inputVars) {
          const inBrep = facts.shapes.get(iv)?.brep;
          expect(inBrep, `missing input brep ${iv}`).toBeTruthy();
          const inPath = path.join(dir, `${iv}.brep`);
          await writeFile(inPath, inBrep!, 'utf8');
          inPaths.push(inPath);
        }
        const outBrep = facts.shapes.get(c.outVar)?.brep;
        expect(outBrep, `missing output brep ${c.outVar}`).toBeTruthy();
        const outPath = path.join(dir, `${c.outVar}.brep`);
        await writeFile(outPath, outBrep!, 'utf8');
        job.push(
          inPaths.length === 1 ? { op: c.op, input: inPaths[0] } : { op: c.op, inputs: inPaths },
          { op: '__measure', input: outPath },
        );
      }
      const jobPath = path.join(dir, 'job.json');
      await writeFile(jobPath, JSON.stringify(job), 'utf8');
      const out = await promisify(execFile)(
        candidates[0]!,
        [path.join(root, 'scripts', 'dev', 'faijs-op-ref.py')],
        { timeout: 60000, env: { ...process.env, FAIJS_OP_REF_JOB: jobPath } },
      );
      const line = out.stdout.split(/\r?\n/).find((l) => l.startsWith('REF_JOB_JSON:'));
      expect(line, 'REF_JOB_JSON missing').toBeTruthy();
      const metrics = JSON.parse(line!.slice('REF_JOB_JSON:'.length)) as {
        op: string; volume: number; area: number; bbox: number[];
      }[];
      expect(metrics).toHaveLength(job.length);
      for (let i = 0; i < metrics.length; i += 2) {
        const ref = metrics[i]!;
        const got = metrics[i + 1]!;
        expect(ref.volume).toBeGreaterThanOrEqual(0);
        expect(got.volume).toBeCloseTo(ref.volume, 3);
        expect(got.area).toBeCloseTo(ref.area, 2);
        for (let k = 0; k < 3; k++) {
          expect(got.bbox[k]!).toBeCloseTo(ref.bbox[k]!, 3);
          expect(got.bbox[k + 3]!).toBeCloseTo(ref.bbox[k + 3]!, 3);
        }
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 180000);

  itf('Phase 2 参考宏对拍：solidFromFaces（6 面一次成型为实体）', async () => {
    const res = await runOpRefParity('solidFromFaces', `${CUBE_FACES_CODE}const s = cad.solidFromFaces(faces)\n`, ['w0', 'w1', 'w2', 'w3', 'w4', 'w5'], 's');
    if (!res) return;
    expect(res.got.volume).toBeCloseTo(1000, 3);
    expect(res.ref.volume).toBeCloseTo(1000, 3);
  }, 180000);

  itf('Phase 2 参考宏对拍：sew（6 面缝合为壳）', async () => {
    const res = await runOpRefParity('sew', `${CUBE_FACES_CODE}const shell = cad.sew(faces)\n`, ['w0', 'w1', 'w2', 'w3', 'w4', 'w5'], 'shell');
    if (!res) return;
    expect(res.got.area).toBeCloseTo(600, 2);
    // 注：FreeCAD 对闭合壳也报 Volume=1000（有向体积），与参考壳一致即可（helper 已比对）
  }, 180000);

  itf('Phase 2 参考宏对拍：sewAndSolidify（6 面缝合固化）', async () => {
    const res = await runOpRefParity('sewAndSolidify', `${CUBE_FACES_CODE}const s = cad.sewAndSolidify(faces)\n`, ['w0', 'w1', 'w2', 'w3', 'w4', 'w5'], 's');
    if (!res) return;
    expect(res.got.volume).toBeCloseTo(1000, 3);
  }, 180000);

  itf('removeHolesFromFace 对拍存在内核差异 → 以 computed 快照登记（不再 gap）', async () => {
    // 对拍事实（dev FreeCAD 1.1.4）：faijs 内核输出去孔后面积仍为 300（孔未移除），
    // 参考实现（Face.removeInternalWires）为 400；gap 归零口径下保留 op 级 computed 快照登记。
    const code = `const f = cad.profile({ contours: [
  { segments: [
    { kind: 'line', x1: 0, y1: 0, x2: 20, y2: 0 },
    { kind: 'line', x1: 20, y1: 0, x2: 20, y2: 20 },
    { kind: 'line', x1: 20, y1: 20, x2: 0, y2: 20 },
    { kind: 'line', x1: 0, y1: 20, x2: 0, y2: 0 },
  ] },
  { segments: [
    { kind: 'line', x1: 5, y1: 5, x2: 15, y2: 5 },
    { kind: 'line', x1: 15, y1: 5, x2: 15, y2: 15 },
    { kind: 'line', x1: 15, y1: 15, x2: 5, y2: 15 },
    { kind: 'line', x1: 5, y1: 15, x2: 5, y2: 5 },
  ] },
] })
const p = cad.removeHolesFromFace(f)
`;
    const res = await convertFaijsToFcstd(code, { label: 'removeHolesComputed' });
    expect(res.ledger.gaps).toEqual([]);
    expect(res.ledger.entries.find((e) => e.callee === 'removeHolesFromFace')?.disposition).toBe('computed');
    const node = res.model.nodes.find((n) => n.outputVar === 'p')!;
    expect(node.type).toBe('Part::Feature');
    expect(node.notes).toContain('op-level-computed:removeHolesFromFace');
  }, 180000);

  itf('Phase 2 参考宏对拍：edge（两点连线）', async () => {
    const res = await runOpRefParity('edge', 'const e = cad.edge([0, 0, 0], [10, 0, 0])\n', [], 'e', { v1: [0, 0, 0], v2: [10, 0, 0] });
    if (!res) return;
    expect(res.got.length).toBeCloseTo(10, 3);
  }, 180000);

  itf('Phase 2 参考宏对拍：circleArc（圆心+法向+半径+起止角）', async () => {
    const args = { center: [0, 0, 0], normal: [0, 0, 1], radius: 5, start: 0, end: Math.PI / 2 };
    const res = await runOpRefParity('circleArc', 'const a = cad.circleArc([0, 0, 0], [0, 0, 1], 5, 0, DEGREE(90))\n', [], 'a', args);
    if (!res) return;
    expect(res.got.length).toBeCloseTo(5 * Math.PI / 2, 3);
  }, 180000);

  itf('Phase 2 参考宏对拍：ellipseEdge（整椭圆边）', async () => {
    const args = { center: [0, 0, 0], normal: [0, 0, 1], major: 10, minor: 5 };
    const res = await runOpRefParity('ellipseEdge', 'const e = cad.ellipseEdge([0, 0, 0], [0, 0, 1], 10, 5)\n', [], 'e', args);
    if (!res) return;
    const bbox = [-10, -5, 0, 10, 5, 0];
    for (let k = 0; k < 6; k++) expect(Math.abs(res.got.bbox[k]! - bbox[k]!)).toBeLessThan(0.01);
    expect(res.got.length).toBeGreaterThan(48);
    expect(res.got.length).toBeLessThan(49);
  }, 180000);

  itf('Phase 2 参考宏对拍：ellipseArc（椭圆弧）', async () => {
    const args = { center: [0, 0, 0], normal: [0, 0, 1], major: 10, minor: 5, start: 0, end: Math.PI / 2 };
    const res = await runOpRefParity('ellipseArc', 'const a = cad.ellipseArc([0, 0, 0], [0, 0, 1], 10, 5, 0, DEGREE(90))\n', [], 'a', args);
    if (!res) return;
    const bbox = [0, 0, 0, 10, 5, 0];
    for (let k = 0; k < 6; k++) expect(Math.abs(res.got.bbox[k]! - bbox[k]!)).toBeLessThan(0.01);
  }, 180000);

  itf('Phase 2 参考宏对拍：tangentArc（起点+切向+终点圆弧）', async () => {
    const args = { start: [0, 0, 0], tangent: [0, 1, 0], end: [10, 10, 0] };
    const res = await runOpRefParity('tangentArc', 'const a = cad.tangentArc([0, 0, 0], [0, 1, 0], [10, 10, 0])\n', [], 'a', args);
    if (!res) return;
    // 端点必在曲线上：bbox 至少覆盖起点 (0,0) 与终点 (10,10)
    expect(res.got.bbox[0]).toBeLessThanOrEqual(1e-6);
    expect(res.got.bbox[1]).toBeLessThanOrEqual(1e-6);
    expect(res.got.bbox[3]).toBeGreaterThanOrEqual(10 - 0.01);
    expect(res.got.bbox[4]).toBeGreaterThanOrEqual(10 - 0.01);
  }, 180000);

  itf('approximateCurve 对拍存在参数化差异 → 以 computed 快照登记（不再 gap）', async () => {
    // 对拍事实：4 点 S 形点集，faijs 结果 bbox y=[-5,5.13]，FreeCAD approximate 默认 ymax=7.81（过冲）；
    // gap 归零口径下保留 op 级 computed 快照登记。
    const code = 'const c = cad.approximateCurve([[0, 0, 0], [5, 5, 0], [10, 0, 0], [15, -5, 0]])\n';
    const res = await convertFaijsToFcstd(code, { label: 'approxComputed' });
    expect(res.ledger.gaps).toEqual([]);
    expect(res.ledger.entries.find((e) => e.callee === 'approximateCurve')?.disposition).toBe('computed');
    const node = res.model.nodes.find((n) => n.outputVar === 'c')!;
    expect(node.type).toBe('Part::Feature');
    expect(node.notes).toContain('op-level-computed:approximateCurve');
  }, 180000);

  itf('interpolateCurve（带端点切向）对拍存在参数化差异 → 以 computed 快照登记（不再 gap）', async () => {
    // 对拍事实：三点 + 单位端切向，faijs 曲线 ymax=4.99995，FreeCAD BSplineCurve.interpolate ymax=5.2617；
    // gap 归零口径下保留 op 级 computed 快照登记。
    const code = 'const c = cad.interpolateCurve([[0, 0, 0], [5, 5, 0], [10, 0, 0]], { startTangent: [0.7071067811865476, 0.7071067811865476, 0], endTangent: [0.7071067811865476, -0.7071067811865476, 0] })\n';
    const res = await convertFaijsToFcstd(code, { label: 'interpComputed' });
    expect(res.ledger.gaps).toEqual([]);
    expect(res.ledger.entries.find((e) => e.callee === 'interpolateCurve')?.disposition).toBe('computed');
    const node = res.model.nodes.find((n) => n.outputVar === 'c')!;
    expect(node.type).toBe('Part::Feature');
    expect(node.notes).toContain('op-level-computed:interpolateCurve');
  }, 180000);

  itf('Phase 2 参考宏对拍：sectionByPlane（无限平面求交线）', async () => {
    const code = 'const b = cad.box(10, 10, 10)\nconst sec = cad.sectionByPlane(b, { point: [0, 0, 5], normal: [0, 0, 1] })\n';
    const res = await runOpRefParity('sectionByPlane', code, ['b'], 'sec', { point: [0, 0, 5], normal: [0, 0, 1] });
    if (!res) return;
    expect(res.got.length).toBeCloseTo(40, 2);
    expect(res.got.bbox[2]).toBeCloseTo(5, 2);
    expect(res.got.bbox[5]).toBeCloseTo(5, 2);
  }, 180000);

  itf('Phase 2 参考宏对拍：split（工具形体切分实体）', async () => {
    const code = `const b = cad.box(10, 10, 10)
const t = cad.box(10, 10, 10, { pnt: [5, 0, 0] })
const s = cad.split(b, [t])
`;
    const res = await runOpRefParity('split', code, ['b', 't'], 's');
    if (!res) return;
    expect(res.got.volume).toBeCloseTo(1000, 2);
  }, 180000);

  itf('Phase 2 computed 载体：split 写 Shape 缓存与完整 notes，FreeCAD 可读', async () => {
    const code = `const b = cad.box(10, 10, 10)
const t = cad.box(10, 10, 10, { pnt: [5, 0, 0] })
const s = cad.split(b, [t])
`;
    const res = await convertFaijsToFcstd(code, { label: 'splitComputed' });
    expect(res.ledger.gaps).toEqual([]);
    expect(res.ledger.entries.map((e) => [e.callee, e.disposition])).toEqual([
      ['box', 'native'], ['box', 'native'], ['split', 'computed'],
    ]);
    const node = res.model.nodes.find((n) => n.type === 'Part::Feature')!;
    expect(node.fidelity).toBe('computed');
    expect(node.notes).toEqual(expect.arrayContaining([
      'op-level-computed:split', 'op-algorithm:faijs-kernel', 'snapshot-no-link',
      `source-statement:${res.ledger.entries[2]!.statementId}`,
    ]));
    expect(node.props.get('Shape')?.tag).toBe('partShape');
    expect(Object.keys(res.entries)).toContain(`${node.name}.Shape.brp`);
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    requireRan(v);
    expect(v.problems).toEqual([]);
    expect(v.report?.['s']?.volume).toBeCloseTo(1000, 2);
  }, 180000);

  itf('Phase 2 多输出 op（splitByPlane / fai_split）→ 各输出一个 computed Part::Feature', async () => {
    const scripts: [string, string, string[]][] = [
      ['splitByPlane', `const b = cad.box(10, 10, 10)
const { positive, negative } = cad.splitByPlane(b, { point: [0, 0, 5], normal: [0, 0, 1] })
`, ['positive', 'negative']],
      ['fai_split', `const b = cad.box(10, 10, 10)
const { front, back } = cad.fai_split(b, { normal: [0, 0, 1], offset: 0, cutMode: 'plane' })
`, ['front', 'back']],
    ];
    for (const [callee, code, outputs] of scripts) {
      const res = await convertFaijsToFcstd(code, { label: callee });
      expect(res.ledger.gaps, callee).toEqual([]);
      const entry = res.ledger.entries.find((e) => e.callee === callee);
      expect(entry?.disposition, callee).toBe('computed');
      expect(entry?.objects.length, callee).toBe(2);
      for (const out of outputs) {
        const node = res.model.nodes.find((n) => n.outputVar === out)!;
        expect(node.type, `${callee}:${out}`).toBe('Part::Feature');
        expect(node.fidelity, `${callee}:${out}`).toBe('computed');
        expect(node.notes).toContain(`op-level-computed:${callee}`);
      }
    }
  }, 180000);

  itf('Phase 2 参考宏对拍：interpolateSurface（控制点阵 B 样条面）', async () => {
    const code = `const s = cad.interpolateSurface({ points: [[-5, -5, 0], [5, -5, 0], [-5, 5, 0], [5, 5, 0]], rows: 2, cols: 2 })
`;
    const res = await runOpRefParity('interpolateSurface', code, [], 's', {
      points: [[-5, -5, 0], [5, -5, 0], [-5, 5, 0], [5, 5, 0]],
      rows: 2,
      cols: 2,
    });
    if (!res) return;
    expect(res.got.area).toBeCloseTo(100, 2);
  }, 180000);

  itf('Phase 2 参考宏对拍：defeature（移除特征面并填补）', async () => {
    const code = `const b = cad.box(10, 10, 10)
const d = cad.defeature(b, [cad.faces(b).nth(0, { kernel: 'occt' })])
`;
    const res = await runOpRefParity('defeature', code, ['b'], 'd', { face: 1 });
    if (!res) return;
    expect(res.got.volume).toBeCloseTo(1000, 2);
  }, 180000);

  itf('Phase 2 参考宏对拍：draft（单面拔模 3°）', async () => {
    const code = `const p0 = cad.box(20, 20, 10, { pnt: [0, 0, 0] })
const p1 = cad.draft(p0, { faces: [cad.faces(p0).nth(0, { kernel: 'occt' })], angleRad: DEGREE(3), neutral: { point: [0, 0, 0], normal: [0, 0, 1] } })
`;
    const res = await runOpRefParity('draft', code, ['p0'], 'p1', {
      face: 1,
      angleRad: (3 * Math.PI) / 180,
      neutralPoint: [0, 0, 0],
      neutralNormal: [0, 0, 1],
    });
    if (!res) return;
    expect(res.got.volume).toBeCloseTo(3947.5922, 2);
  }, 180000);

  itf('Phase 1 原生组合：draft 单面拔模 → PartDesign::Body + FeatureBase + Plane + Draft，FreeCAD 重算一致', async () => {
    const code = `const p0 = cad.box(20, 20, 10, { pnt: [0, 0, 0] })
const p1 = cad.draft(p0, { faces: [cad.faces(p0).nth(0, { kernel: 'occt' })], angleRad: DEGREE(3), neutral: { point: [0, 0, 0], normal: [0, 0, 1] } })
`;
    const res = await convertFaijsToFcstd(code, { label: 'draftNative' });
    expect(res.ledger.gaps).toEqual([]);
    expect(res.ledger.entries.map((e) => [e.callee, e.disposition])).toEqual([
      ['box', 'native'],
      ['faces', 'non-modeling'],
      ['nth', 'non-modeling'],
      ['draft', 'composed'],
    ]);
    const parsed = await parseDocumentXml(res.documentXml);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.objects.map((o) => [o.name, o.type])).toEqual([
      ['p0', 'Part::Box'],
      ['p1_neutral', 'Part::Plane'],
      ['p1_base', 'PartDesign::FeatureBase'],
      ['p1', 'PartDesign::Draft'],
      ['p1_body', 'PartDesign::Body'],
    ]);
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    requireRan(v);
    expect(v.problems).toEqual([]);
    expect(v.report?.['p1']?.volume).toBeCloseTo(3947.5922, 2);
  }, 180000);

  itf('Phase 2 参考宏对拍：draftPrism（方形基底拔模挤出 5°）', async () => {
    const code = `const part0 = cad.profile({ contours: [{"segments": [
  {"kind": "line", "x1": 0, "y1": 0, "x2": 10, "y2": 0},
  {"kind": "line", "x1": 10, "y1": 0, "x2": 10, "y2": 10},
  {"kind": "line", "x1": 10, "y1": 10, "x2": 0, "y2": 10},
  {"kind": "line", "x1": 0, "y1": 10, "x2": 0, "y2": 0}
], "closed": true}] })
const part1 = cad.draftPrism(part0, [0, 0, 10], DEGREE(5))
`;
    const res = await runOpRefParity('draftPrism', code, ['part0'], 'part1', {
      direction: [0, 0, 10],
      angleRad: (5 * Math.PI) / 180,
    });
    if (!res) return;
    expect(res.got.volume).toBeGreaterThan(0);
  }, 180000);

  itf('Phase 2 参考宏对拍：loftAdvanced（两方截面直线放样）', async () => {
    const code = `const bottom = cad.profile({ contours: [{ segments: [
  { kind: 'line', x1: -5, y1: -5, x2: 5, y2: -5 },
  { kind: 'line', x1: 5, y1: -5, x2: 5, y2: 5 },
  { kind: 'line', x1: 5, y1: 5, x2: -5, y2: 5 },
  { kind: 'line', x1: -5, y1: 5, x2: -5, y2: -5 },
] }] })
const top0 = cad.profile({ contours: [{ segments: [
  { kind: 'line', x1: -3, y1: -3, x2: 3, y2: -3 },
  { kind: 'line', x1: 3, y1: -3, x2: 3, y2: 3 },
  { kind: 'line', x1: 3, y1: 3, x2: -3, y2: 3 },
  { kind: 'line', x1: -3, y1: 3, x2: -3, y2: -3 },
] }] })
const topSec = cad.translate(top0, [0, 0, 20])
const body = cad.loftAdvanced([bottom, topSec], { ruled: true })
`;
    const res = await runOpRefParity('loftAdvanced', code, ['bottom', 'topSec'], 'body', { ruled: true });
    if (!res) return;
    expect(res.got.volume).toBeGreaterThan(0);
  }, 180000);

  itf('Phase 2 参考宏对拍：sweepRaw（方截面沿直线脊柱扫掠）', async () => {
    const code = `const part0 = cad.profile({ contours: [{ segments: [
  { kind: 'line', x1: -4, y1: -4, x2: 4, y2: -4 },
  { kind: 'line', x1: 4, y1: -4, x2: 4, y2: 4 },
  { kind: 'line', x1: 4, y1: 4, x2: -4, y2: 4 },
  { kind: 'line', x1: -4, y1: 4, x2: -4, y2: -4 },
] }] })
const part1 = cad.wire([[0, 0, 0], [0, 0, 50]])
const part2 = cad.sweepRaw(part0, part1)
`;
    const res = await runOpRefParity('sweepRaw', code, ['part0', 'part1'], 'part2');
    if (!res) return;
    expect(res.got.volume).toBeCloseTo(3200, 2);
  }, 180000);

  itf('Phase 2 参考宏对拍：fai_drill（直径 2.5 通孔）', async () => {
    const code = `const part0 = cad.box(40, 40, 20, { pnt: [-20, -20, -10] })
const part1 = cad.fai_drill(part0, { diameter: 2.5, depth: 0, position: [0, 0, 10], direction: 'z' })
`;
    const res = await runOpRefParity('fai_drill', code, ['part0'], 'part1', {
      diameter: 2.5,
      depth: 20,
      position: [0, 0, 10],
      direction: [0, 0, -1],
    });
    if (!res) return;
    expect(res.got.volume).toBeCloseTo(32000 - Math.PI * 1.25 * 1.25 * 20, 2);
  }, 180000);

  itf('Phase 1 原生组合：fai_drill 简单通孔 → Part::Cylinder + Part::Cut，FreeCAD 重算一致', async () => {
    const code = `const part0 = cad.box(40, 40, 20, { pnt: [-20, -20, -10] })
const part1 = cad.fai_drill(part0, { diameter: 2.5, depth: 0, position: [0, 0, 10], direction: 'z' })
`;
    const res = await convertFaijsToFcstd(code, { label: 'faiDrill' });
    expect(res.ledger.gaps).toEqual([]);
    expect(res.ledger.entries.map((e) => [e.callee, e.disposition])).toEqual([
      ['box', 'native'],
      ['fai_drill', 'composed'],
    ]);
    const parsed = await parseDocumentXml(res.documentXml);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.objects.map((o) => [o.name, o.type])).toEqual([
      ['part0', 'Part::Box'],
      ['part1_tool', 'Part::Cylinder'],
      ['part1', 'Part::Cut'],
    ]);
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    requireRan(v);
    expect(v.problems).toEqual([]);
    expect(v.report?.['part1']?.volume).toBeCloseTo(32000 - Math.PI * 1.25 * 1.25 * 20, 2);
  }, 180000);

  itf('Phase 1 原生组合：fai_drill 简单盲孔 → Part::Cylinder + Part::Cut，FreeCAD 重算一致', async () => {
    const code = `const part0 = cad.box(40, 40, 20, { pnt: [-20, -20, -10] })
const part1 = cad.fai_drill(part0, { diameter: 2.5, depth: 5, position: [0, 0, 10], direction: 'z' })
`;
    const res = await convertFaijsToFcstd(code, { label: 'faiDrillBlind' });
    expect(res.ledger.gaps).toEqual([]);
    expect(res.ledger.entries.map((e) => [e.callee, e.disposition])).toEqual([
      ['box', 'native'],
      ['fai_drill', 'composed'],
    ]);
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    requireRan(v);
    expect(v.problems).toEqual([]);
    expect(v.report?.['part1']?.volume).toBeCloseTo(32000 - Math.PI * 1.25 * 1.25 * 5, 2);
  }, 180000);

  itf('Phase 1 原生组合：fai_drill_tapper 攻丝通孔只切底孔 → Part::Cylinder + Part::Cut，FreeCAD 重算一致', async () => {
    const code = `const part0 = cad.box(40, 40, 20, { pnt: [-20, -20, -10] })
const tapped = cad.fai_drill_tapper(part0, { drill: 'Ø2.5 完全贯穿', tap: 'M3-6H 完全贯穿', position: [0, 0, 10], direction: 'z' })
`;
    const res = await convertFaijsToFcstd(code, { label: 'tapperThru' });
    expect(res.ledger.gaps).toEqual([]);
    expect(res.ledger.entries.map((e) => [e.callee, e.disposition])).toEqual([
      ['box', 'native'],
      ['fai_drill_tapper', 'composed'],
    ]);
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    requireRan(v);
    expect(v.problems).toEqual([]);
    expect(v.report?.['tapped']?.volume).toBeCloseTo(32000 - Math.PI * 1.25 * 1.25 * 20, 2);
  }, 180000);

  itf('Phase 1 原生组合：fai_drill_tapper 攻丝盲孔（Ø2.5 深5）→ Part::Cylinder + Part::Cut，FreeCAD 重算一致', async () => {
    const code = `const part0 = cad.box(40, 40, 20, { pnt: [-20, -20, -10] })
const tapped = cad.fai_drill_tapper(part0, { drill: 'Ø2.5 深5', tap: 'M3-6H ↧5', position: [0, 0, 10], direction: 'z' })
`;
    const res = await convertFaijsToFcstd(code, { label: 'tapperBlind' });
    expect(res.ledger.gaps).toEqual([]);
    expect(res.ledger.entries.map((e) => [e.callee, e.disposition])).toEqual([
      ['box', 'native'],
      ['fai_drill_tapper', 'composed'],
    ]);
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    requireRan(v);
    expect(v.problems).toEqual([]);
    expect(v.report?.['tapped']?.volume).toBeCloseTo(32000 - Math.PI * 1.25 * 1.25 * 5, 2);
  }, 180000);

  itf('Phase 2 参考宏对拍：fai_drill_tapper（Ø2.5 通孔 + M3-6H 攻丝）', async () => {
    const code = `const part0 = cad.box(40, 40, 20, { pnt: [-20, -20, -10] })
const tapped = cad.fai_drill_tapper(part0, { drill: 'Ø2.5 完全贯穿', tap: 'M3-6H 完全贯穿', position: [0, 0, 10], direction: 'z' })
`;
    const res = await runOpRefParity('fai_drill_tapper', code, ['part0'], 'tapped', {
      diameter: 2.5,
      depth: 20,
      position: [0, 0, 10],
      direction: [0, 0, -1],
    });
    if (!res) return;
    expect(res.got.volume).toBeCloseTo(32000 - Math.PI * 1.25 * 1.25 * 20, 2);
  }, 180000);

  itf('text 对拍存在字形口径差异 → 以 computed 快照登记（不再 gap）', async () => {
    // 对拍事实：默认字体 OpenSans X size=10 depth=2，faijs 体积 23.9885 vs
    // FreeCAD Draft.make_shapestring（Size 按 capHeight 0.713867 折算）+ 挤出 23.9637；
    // gap 归零口径下保留 op 级 computed 快照登记。
    const code = `const t = cad.text({ text: 'X', size: 10, depth: 2 })
`;
    const res = await convertFaijsToFcstd(code, { label: 'textComputed' });
    expect(res.ledger.gaps).toEqual([]);
    expect(res.ledger.entries.find((e) => e.callee === 'text')?.disposition).toBe('computed');
    const node = res.model.nodes.find((n) => n.outputVar === 't')!;
    expect(node.type).toBe('Part::Feature');
    expect(node.notes).toContain('op-level-computed:text');
  }, 180000);

  itf('Phase 2 参考宏对拍：svgExtrude（20×10 矩形 SVG 挤出 3）', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"><rect x="0" y="0" width="20" height="10"/></svg>';
    const code = `const g = cad.svgExtrude({ svg: ${JSON.stringify(svg)}, depth: 3, targetLongSide: 20 })
`;
    const res = await runOpRefParity('svgExtrude', code, [], 'g', { svg, depth: 3, targetLongSide: 20 });
    if (!res) return;
    expect(res.got.volume).toBeCloseTo(600, 2);
  }, 180000);

  itf('Phase 2 参考宏对拍：dxfExtrude（10×10 闭合 LWPOLYLINE 归一 20 挤出 5）', async () => {
    const dxf = [
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'LWPOLYLINE', '8', 'P', '90', '4', '70', '1',
      '10', '0', '20', '0',
      '10', '10', '20', '0',
      '10', '10', '20', '10',
      '10', '0', '20', '10',
      '0', 'ENDSEC', '0', 'EOF',
    ].join('\n');
    const code = `const g = cad.dxfExtrude({ dxf: ${JSON.stringify(dxf)}, depth: 5, targetLongSide: 20 })
`;
    const res = await runOpRefParity('dxfExtrude', code, [], 'g', { dxf, depth: 5, targetLongSide: 20 });
    if (!res) return;
    expect(res.got.volume).toBeCloseTo(2000, 2);
  }, 180000);

  itf('Phase 1 原生映射：screw 无螺纹光杆 → 居中 Part::Cylinder，FreeCAD 重算一致', async () => {
    const code = `const s = cad.screw({ spec: 'M6', length: 20, thread: 'none', head: 'none' })
`;
    const res = await convertFaijsToFcstd(code, { label: 'screwRod' });
    expect(res.ledger.gaps).toEqual([]);
    expect(res.ledger.entries.map((e) => [e.callee, e.disposition])).toEqual([['screw', 'native']]);
    const parsed = await parseDocumentXml(res.documentXml);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.objects.map((o) => [o.name, o.type])).toEqual([['s', 'Part::Cylinder']]);
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    requireRan(v);
    expect(v.problems).toEqual([]);
    expect(v.report?.['s']?.volume).toBeCloseTo(Math.PI * 9 * 20, 2);
  }, 180000);

  itf('Phase 2 参考宏对拍：screw（M6 无螺纹光杆圆柱）', async () => {
    const code = `const s = cad.screw({ spec: 'M6', length: 20, thread: 'none' })
`;
    const res = await runOpRefParity('screw', code, [], 's', { spec: 'M6', length: 20, diameter: 6 });
    if (!res) return;
    expect(res.got.volume).toBeCloseTo(Math.PI * 9 * 20, 2);
  }, 180000);

  itf('Phase 2 参考宏对拍：thicken（非草图平面 face 走 computed 兜底，厚 2）', async () => {
    const code = `const w = cad.wire([[0, 0, 0], [20, 0, 0], [20, 20, 0], [0, 20, 0]], { closed: true })
const f = cad.faceFromWire(w)
const s = cad.thicken(f, 2)
`;
    const res = await runOpRefParity('thicken', code, ['f'], 's', { thickness: 2 });
    if (!res) return;
    expect(res.got.volume).toBeCloseTo(800, 2);
  }, 180000);

  itf('Phase 0 夹具：property-schema.json 存在且 dev 参考宏自检通过', async () => {
    const { readFileSync, existsSync } = await import('node:fs');
    const path = await import('node:path');
    const url = await import('node:url');
    const { execFile } = await import('node:child_process');
    const { promisify } = await import('node:util');
    const root = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..', '..');
    const fixture = JSON.parse(readFileSync(path.join(root, 'test', 'fixtures', 'fcstd', 'property-schema.json'), 'utf8'));
    expect(Object.keys(fixture).length).toBeGreaterThanOrEqual(30);
    expect(fixture['Part::Fillet']?.addObject).toBe(true);
    expect(fixture['Part::Extrusion']?.props?.DirMode?.enums).toEqual(['Custom', 'Edge', 'Normal']);
    const candidates = [
      process.env.FREECADCMD,
      'C:\\Users\\zhang\\AppData\\Local\\Programs\\FreeCAD 1.1\\bin\\freecadcmd.exe',
    ].filter((x): x is string => !!x && existsSync(x));
    if (candidates.length === 0) return; // 无本机 FreeCAD 时跳过 dev 自检
    let out: { stdout: string; stderr: string };
    try {
      out = await promisify(execFile)(candidates[0]!, [path.join(root, 'scripts', 'dev', 'faijs-op-ref.py')], { timeout: 60000 });
    } catch (e) {
      const err = e as { message?: string; stdout?: string; stderr?: string };
      throw new Error(`freecadcmd ref self-check failed: ${err.message}\nSTDOUT:\n${err.stdout ?? ''}\nSTDERR:\n${err.stderr ?? ''}`, { cause: e });
    }
    expect(out.stdout).toContain('REF_CHECK_OK');
    expect(out.stdout).toContain('REF_CHECK_OK 32 ops');
    expect(out.stdout).toContain('REF_OK:unifySameDomain');
  }, 90000);
});
describe('let 重赋值链（ShapeRef 节点名/变量名分离 + 逐语句快照）', () => {
  itf('let b 重赋值 translate → fillet：Base 指向上一节点，逐语句 BREP/期望独立，FreeCAD 重算一致', async () => {
    const code = `let b = cad.box(10, 10, 10)
b = cad.translate(b, { offset: [5, 0, 0] })
b = cad.fillet(b, { edges: '|Z', radius: 1 })
const v = cad.volume(b)
`;
    const res = await convertFaijsToFcstd(code, { label: 'reassign-chain', created: '2026-12-20T00:00:00.000Z' });
    expect(res.ledger.gaps).toEqual([]);
    expect(res.model.nodes.map((n) => [n.name, n.type])).toEqual([
      ['b', 'Part::Box'],
      ['b_2', 'Part::Compound'],
      ['b_3', 'Part::Fillet'],
    ]);
    const fillet = res.model.nodes[2]!;
    expect(fillet.props.get('Base')).toMatchObject({ tag: 'link', value: 'b_2' });
    expect(fillet.props.get('EdgeLinks')).toMatchObject({ tag: 'linkSub', base: 'b_2' });
    // 中间节点不能拿最终输出（fillet 后）的 BREP 顶替：三段缓存互不相同。
    expect(res.model.nodes[0]!.brep).toBeTruthy();
    expect(res.model.nodes[2]!.brep).toBeTruthy();
    expect(res.model.nodes[0]!.brep).not.toBe(res.model.nodes[2]!.brep);
    // 重赋值的中间 Compound 带非单位 Placement：不写 Shape 缓存，交 FreeCAD 重算。
    expect(res.model.nodes[1]!.brep).toBeUndefined();
    expect(res.expected['b']?.volume).toBeCloseTo(1000, 1);
    expect(res.expected['b_2']?.volume).toBeCloseTo(1000, 1);
    expect(res.expected['b_3']?.volume).toBeCloseTo(1000 - 4 * (1 - Math.PI / 4) * 10, 1);
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    requireRan(v);
    expect(v.problems).toEqual([]);
  }, 180000);
});

describe('对象形基本体 / 本地模块打包 / place 缓存', () => {
  itf('box/cylinder 对象形 + pnt 锚点 → Placement 生效，FreeCAD 重算一致', async () => {
    const code = `const b = cad.box({ width: 10, depth: 20, height: 30, pnt: [5, 6, 7] })
const c = cad.cylinder({ radius: 4, height: 12, pnt: [15, 16, 7] })
`;
    const res = await convertFaijsToFcstd(code, { label: 'obj-prim' });
    expect(res.ledger.gaps).toEqual([]);
    const box = res.model.nodes.find((n) => n.name === 'b')!;
    expect(box.props.get('Placement')).toMatchObject({ tag: 'placement', value: { px: 5, py: 6, pz: 7 } });
    expect(box.props.get('Length')).toMatchObject({ tag: 'float', value: 10 });
    expect(box.props.get('Width')).toMatchObject({ tag: 'float', value: 20 });
    expect(box.props.get('Height')).toMatchObject({ tag: 'float', value: 30 });
    const cyl = res.model.nodes.find((n) => n.name === 'c')!;
    expect(cyl.props.get('Placement')).toMatchObject({ tag: 'placement', value: { px: 15, py: 16, pz: 7 } });
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    requireRan(v);
    expect(v.problems).toEqual([]);
  }, 180000);

  itf('本地 .faijs 模块 import 静态展开 → Body 变量可转换并 FreeCAD 重算一致', async () => {
    const main = `import { assembly } from './Body.faijs'
`;
    const modules = {
      './Body.faijs': `const assembly = cad.box(10, 20, 30)
`,
    };
    const res = await convertFaijsToFcstd(main, { label: 'multi-module', modules });
    expect(res.ledger.gaps).toEqual([]);
    expect(res.model.nodes.map((n) => n.type)).toEqual(['Part::Box']);
    const v = await verifyWithFreeCad(res.bytes, res.expected);
    requireRan(v);
    expect(v.problems).toEqual([]);
  }, 180000);

  itf('本地模块缺失 → 显式 E_IMPORT 报错', async () => {
    await expect(convertFaijsToFcstd(`import { x } from './Missing.faijs'\n`, { modules: {} }))
      .rejects.toThrow(/E_IMPORT/);
  }, 30000);

  itf('place 原生父形状保留 Shape 缓存；import_brep 冻结体不写缓存', async () => {
    const native = `const b = cad.box(10, 10, 10)
const m = cad.mirror(b, { normal: [0, 1, 0], at: [0, 5, 0] })
const p = cad.place(m, { rotation: [0, 0, 0, 1], position: [0, 10, 0] })
`;
    const res = await convertFaijsToFcstd(native, { label: 'place-cache' });
    const p = res.model.nodes.find((n) => n.name === 'p')!;
    expect(p.type).toBe('Part::Compound');
    expect(p.brep).toBeTruthy();
    expect(p.props.get('Shape')).toBeTruthy();
  }, 30000);
});

describe('childShapes 计算快照（CompoundFilter 静态翻译回放）', () => {
  itf('cad.childShapes(comp)[idx] 逐子件取件 → computed 快照节点，不留 gap', async () => {
    const code = `let a = cad.box(10, 10, 10)
let b = cad.box(5, 5, 5, { pnt: [20, 0, 0] })
let comp = cad.compound({ members: [a, b] })
let c0 = cad.childShapes(comp)[0]
let c1 = cad.childShapes(comp)[1]
c0.keep()
c1.keep()
`;
    const res = await convertFaijsToFcstd(code, { label: 'childShapesPick' });
    expect(res.ledger.gaps).toEqual([]);
    const entries = res.ledger.entries.filter((e) => e.callee === 'childShapes');
    expect(entries.map((e) => [e.statementId, e.disposition, e.outputs])).toEqual([
      ['s4p0', 'computed', ['c0']],
      ['s6p0', 'computed', ['c1']],
    ]);
    for (const [varName, vol] of [['c0', 1000], ['c1', 125]] as [string, number][]) {
      const node = res.model.nodes.find((n) => n.outputVar === varName)!;
      expect(node.type).toBe('Part::Feature');
      expect(node.fidelity).toBe('computed');
      expect(node.brep).toBeTruthy();
      expect(node.props.get('Shape')).toBeTruthy();
      expect(res.expected[varName]?.volume).toBeCloseTo(vol, 1);
    }
    const parsed = await parseDocumentXml(res.documentXml);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.objects.filter((o) => o.name === 'c0' || o.name === 'c1').map((o) => o.type))
      .toEqual(['Part::Feature', 'Part::Feature']);
  }, 30000);
});
