/**
 * D/§7 tests — 多 solid 冻结资产的 per-solid 拆分（2026-12-20）。
 *
 * 覆盖三段：occt-wasm 拆 solid 的纯函数（假内核）、codegen 把一条
 * `cad.import_brep` 展开成 N 条 import + 一条 `cad.compound`（保持 out 变量与
 * 下游引用）、L3′ 门禁对「一对象多资产」的放行与防回潮。
 */
import { describe, it, expect } from 'vitest';
import { splitBrepIntoSolids, collectMultiSolidSplits, brepAssetKey, type SolidSplitKernel } from './brep-solids.js';
import { generateModel } from './codegen.js';
import { collectL3PrimeViolations, makeProvenance, sha256Hex } from './l3-prime.js';
import { checkParametricPurity } from './parametric-purity.js';
import type { CadCall } from './feature-translate.js';
import type { FcstdDocument, FcstdObject } from './document.js';
import type { FaiMapping, ObjectMappingEntry } from './container.js';

/** 最小 FCStd 对象构造（与 codegen.test.ts 同形）。 */
function simpleObj(type: string, name: string, props: Record<string, Record<string, string>> = {}): FcstdObject {
  const properties = new Map(
    Object.entries(props).map(([k, attrs]) => [
      k,
      {
        name: k,
        type: '',
        tagName: 'Property',
        children: [{ name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: attrs }],
        valueXml: '',
        valueText: '',
        attributes: {},
      } as never,
    ]),
  );
  return { type, name, properties };
}

function docOf(objects: FcstdObject[]): FcstdDocument {
  return { objects, typeIndex: new Map(), meta: new Map() };
}

describe('splitBrepIntoSolids (occt-wasm 拆分纯函数)', () => {
  function fakeKernel(solidCount: number, opts: { fromThrows?: boolean; toThrows?: boolean } = {}) {
    const released: number[] = [];
    const kernel: SolidSplitKernel & { released: number[] } = {
      released,
      fromBREP: () => {
        if (opts.fromThrows) throw new Error('load failed');
        return 1;
      },
      getSubShapes: () => Array.from({ length: solidCount }, (_, i) => 100 + i),
      toBREP: (h: number) => {
        if (opts.toThrows) throw new Error('write failed');
        return `CASCADE Topology V1\nSo\nsolid-${h}\n`;
      },
      release: (h: number) => { released.push(h); },
    };
    return kernel;
  }

  it('returns one BREP text per solid and releases every handle', () => {
    const k = fakeKernel(3);
    const texts = splitBrepIntoSolids(k, 'ignored');
    expect(texts).toHaveLength(3);
    expect(texts[0]).toContain('solid-100');
    // 3 个 sub-shape + 父 shape 全部释放。
    expect(k.released.sort((a, b) => a - b)).toEqual([1, 100, 101, 102]);
  });

  it('bails out (empty) on load or serialize failure — 宁可不改善，不丢几何', () => {
    expect(splitBrepIntoSolids(fakeKernel(2, { fromThrows: true }), 'x')).toEqual([]);
    expect(splitBrepIntoSolids(fakeKernel(2, { toThrows: true }), 'x')).toEqual([]);
  });

  it('collectMultiSolidSplits only reports assets that exist and have >1 solid', async () => {
    const members = new Map<string, Uint8Array>([['multi.Shape.brp', new TextEncoder().encode('x')]]);
    let inited = 0;
    const out = await collectMultiSolidSplits(
      ['multi.Shape', 'absent.Shape', 'single.Shape'],
      (key) => members.get(`${key}.brp`),
      async () => {
        inited++;
        return fakeKernel(2);
      },
    );
    expect([...out.keys()]).toEqual(['multi.Shape']);
    expect(inited).toBe(1); // 内核只初始化一次
  });

  it('collectMultiSolidSplits skips kernels entirely when nothing is present', async () => {
    let inited = 0;
    const out = await collectMultiSolidSplits(
      ['absent.Shape'],
      () => undefined,
      async () => { inited++; return fakeKernel(2); },
    );
    expect(out.size).toBe(0);
    expect(inited).toBe(0);
  });

  it('brepAssetKey strips directories and the .brp suffix', () => {
    expect(brepAssetKey('dir/sub/PartShape.brp')).toBe('PartShape');
    expect(brepAssetKey('PartShape.BRP')).toBe('PartShape');
  });
});

describe('generateModel per-solid split emission (D/§7)', () => {
  const NO_CONTOURS = new Map();

  function shapeDoc(): FcstdDocument {
    return docOf([
      simpleObj('Part::Part2DObjectPython', 'Block', { Shape: { file: 'Block.Shape.brp' } }),
      simpleObj('Part::Compound', 'Cmp', {}),
    ]);
  }

  /** 无拆分时该文档的 import 变量（作为「下游引用不变」的对照）。 */
  function unsplitVar(): string {
    const r = generateModel(shapeDoc(), new Map(), NO_CONTOURS, 't', undefined, new Set(['Block']));
    return r.calls.find((c) => c.op === 'cad.import_brep')!.out;
  }

  it('expands one import into N imports + one compound, keeping the out var', () => {
    const unsplit = unsplitVar();
    const r = generateModel(
      shapeDoc(), new Map(), NO_CONTOURS, 't', undefined, new Set(['Block']),
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      new Map([['Block.Shape', ['s0', 's1', 's2']]]),
    );
    const imports = r.calls.filter((c) => c.op === 'cad.import_brep');
    expect(imports).toHaveLength(3);
    expect(imports.map((c) => String(c.params['asset']))).toEqual(['Block.Shape@s0', 'Block.Shape@s1', 'Block.Shape@s2']);
    const agg = r.calls.find((c) => c.source === 'Block' && c.op === 'cad.compound');
    expect(agg).toBeDefined();
    expect(agg!.out).toBe(unsplit); // 原 out 变量不变
    expect(agg!.noPositionalArgs).toBe(true);
    expect(agg!.inputs).toEqual(imports.map((c) => c.out));
    // 成员必须先声明：聚合在成员之后。
    expect(r.calls.indexOf(agg!)).toBeGreaterThan(r.calls.indexOf(imports[2]!));
    expect(r.code).toContain('cad.compound({ members: [');
    // 账本仍把该对象记为 translated，variable 指向聚合变量。
    const entry = r.objects.find((o) => o.name === 'Block')!;
    expect(entry.disposition).toBe('translated');
    expect(entry.variable).toBe(unsplit);
    expect(entry.calls).toHaveLength(4); // 3 import + 1 compound
  });

  it('leaves single-solid / unknown-key assets untouched', () => {
    for (const split of [new Map([['Block.Shape', ['only']]]), new Map([['Other.Shape', ['a', 'b']]]), new Map()]) {
      const r = generateModel(
        shapeDoc(), new Map(), NO_CONTOURS, 't', undefined, new Set(['Block']),
        undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, split,
      );
      expect(r.calls.filter((c) => c.op === 'cad.import_brep')).toHaveLength(1);
      expect(r.calls.some((c) => c.source === 'Block' && c.op === 'cad.compound')).toBe(false);
    }
  });

  it('keeps downstream consumers pointed at the aggregate var', () => {
    const doc = docOf([
      simpleObj('Part::Part2DObjectPython', 'Block', { Shape: { file: 'Block.Shape.brp' } }),
      simpleObj('Part::Compound', 'Cmp', {}),
    ]);
    // Cmp links Block —— 用 Links 属性驱动 compound 发射。
    (doc.objects[1] as FcstdObject).properties.set('Links', {
      name: 'Links', type: 'App::PropertyLinkList', tagName: 'Property',
      children: [{
        name: 'Links', type: '', tagName: 'LinkList',
        children: [{ name: 'Link', type: '', tagName: 'Link', children: [], valueXml: '', valueText: '', attributes: { value: 'Block' } }],
        valueXml: '', valueText: '', attributes: { count: '1' },
      }],
      valueXml: '', valueText: '', attributes: {},
    } as never);
    const unsplit = unsplitVar();
    const r = generateModel(
      doc, new Map(), NO_CONTOURS, 't', undefined, new Set(['Block']),
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      new Map([['Block.Shape', ['s0', 's1']]]),
    );
    const cmp = r.calls.find((c) => c.source === 'Cmp' && c.op === 'cad.compound');
    expect(cmp).toBeDefined();
    expect(cmp!.inputs).toEqual([unsplit]); // 仍引用块变量，不指向某个分体
  });
});

describe('L3-prime multi-asset registration (D/§7)', () => {
  const PRIMARY = 'assets/Block.Shape.brp';
  const S0 = 'assets/Block.Shape@s0.brp';
  const S1 = 'assets/Block.Shape@s1.brp';
  const primaryBytes = new TextEncoder().encode('CASCADE Topology V1\nSo\nprimary\n');
  const s0Bytes = new TextEncoder().encode('CASCADE Topology V1\nSo\ns0\n');
  const s1Bytes = new TextEncoder().encode('CASCADE Topology V1\nSo\ns1\n');

  function entryWithSplits(): ObjectMappingEntry {
    return {
      name: 'Block', type: 'Part::Feature', disposition: 'translated', artifacts: [PRIMARY, S0, S1],
      parametricLevel: 'L3-prime',
      provenance: makeProvenance(PRIMARY, primaryBytes, 'shape-asset', 'Part::Feature'),
      splitAssets: [
        { asset: S0, sha256: sha256Hex(s0Bytes) },
        { asset: S1, sha256: sha256Hex(s1Bytes) },
      ],
    };
  }

  function importCall(source: string, asset: string): CadCall {
    return { out: source, op: 'cad.import_brep', source, inputs: [], params: { asset } };
  }

  it('passes when every split member is registered and hashes match', () => {
    const v = collectL3PrimeViolations({
      calls: [importCall('Block', 'Block.Shape@s0'), importCall('Block', 'Block.Shape@s1')],
      memberNames: ['model/main.fai.js', PRIMARY, S0, S1],
      mapping: { objects: [entryWithSplits()] },
      memberBytes: (m) => (m === S0 ? s0Bytes : m === S1 ? s1Bytes : PRIMARY === m ? primaryBytes : undefined),
    });
    expect(v).toEqual([]);
  });

  it('rejects a split member whose shipped bytes differ from registration', () => {
    const v = collectL3PrimeViolations({
      calls: [importCall('Block', 'Block.Shape@s0')],
      memberNames: ['model/main.fai.js', PRIMARY, S0, S1],
      mapping: { objects: [entryWithSplits()] },
      // S0 的发货字节被换掉；S1 没有任何 import 调用（死登记）。
      memberBytes: (m) => (m === S0 ? new TextEncoder().encode('tampered') : m === S1 ? s1Bytes : m === PRIMARY ? primaryBytes : undefined),
    });
    // S1 是死登记；S0 因 memberBytes 永远返回 s0 而.sha256 不符 —— 两条都拒。
    expect(v.some((x) => x.name === 'Block' && x.reason.includes('sha256 mismatch'))).toBe(true);
    expect(v.some((x) => x.reason.includes('split asset') && x.reason.includes('without a matching cad.import_brep call'))).toBe(true);
  });

  it('rejects an unregistered split member (registration regression guard)', () => {
    const entry = entryWithSplits();
    entry.splitAssets = [entry.splitAssets![0]!]; // S1 不再有背书
    const v = collectL3PrimeViolations({
      calls: [importCall('Block', 'Block.Shape@s0'), importCall('Block', 'Block.Shape@s1')],
      memberNames: ['model/main.fai.js', PRIMARY, S0, S1],
      mapping: { objects: [entry] },
      memberBytes: (m) => (m === S0 ? s0Bytes : m === S1 ? s1Bytes : m === PRIMARY ? primaryBytes : undefined),
    });
    // 发射点：S1 不被登记覆盖；容器侧：未登记复制回潮 —— 两侧各一条。
    expect(v.some((x) => x.reason.includes('not covered by the L3-prime registration'))).toBe(true);
    expect(v.some((x) => x.name === S1 && x.reason.includes('without L3-prime registration'))).toBe(true);
  });

  it('checkParametricPurity end-to-end on the expanded plan', () => {
    const v = checkParametricPurity({
      calls: [importCall('Block', 'Block.Shape@s0'), importCall('Block', 'Block.Shape@s1')],
      memberNames: ['model/main.fai.js', PRIMARY, S0, S1],
      modelTexts: ['let a = cad.import_brep({ asset: "Block.Shape@s0" }); let b = cad.import_brep({ asset: "Block.Shape@s1" });'],
      mapping: { objects: [entryWithSplits()] } satisfies FaiMapping,
      memberBytes: (m) => (m === S0 ? s0Bytes : m === S1 ? s1Bytes : m === PRIMARY ? primaryBytes : undefined),
    });
    expect(v).toEqual([]);
  });
});
