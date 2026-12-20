/**
 * D/§7 过渡移除后的「冻结多 solid」回归锚（2026-12-20）。
 *
 * 背景：core < 0.51.1 的 `cad.import_brep` 对多 solid BREP **静默只取
 * solids[0]**，转换器曾按 per-solid 拆资产绕过（`<key>@s<i>.brp` + N 条
 * import + `cad.compound`，登记在 `entry.splitAssets`）。core 0.51.2 起原生
 * `multiSolid:'all'` 把整块多 solid 导成 compound，该过渡已从转换器移除
 * （codegen/convert/container/l3-prime；`brep-solids.ts`、`brep-split.test.ts`
 * 删除；报告 docs/analysis/2026-12-20-d7-transition-removal.md）。
 *
 * 本测试用合成 FCStd 钉死移除后的契约，不依赖外部语料与 FreeCAD 二进制：
 * `Part::Feature` 冻结一个 2-solid compound（5³ 方块 + 全棱圆角 10³ 方块，
 * 夹具 `test/fixtures/p2f1/multisolid-frozen.brp`）。含圆柱面 ⇒ convert 期
 * analytic 重建判 gap ⇒ 必走 `cad.import_brep` 冻结路径。断言：
 *   1) 转换 gap-free 且 counts.l3Prime=1；
 *   2) 模型**恰一条** `cad.import_brep`，asset key 无 `@s` 拆分后缀；
 *   3) mapping.json 单资产登记（provenance.asset=assets/Shape.Shape.brp、
 *      parametricLevel=L3-prime），且**没有** splitAssets 字段；
 *   4) cliRun 产物 STEP 回读 = 2 solids，体积与夹具真值一致（相对 1e-6）——
 *      旧 core 在此会静默丢一个 solid（体积减半），此断言即缺陷探针。
 */
import { describe, it, expect, afterAll } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readZipEntries, writeZipEntries } from '@faicad/faijs/io/zip';
import { cliRun } from '@faicad/faijs/node';
import { importStepToMesh, initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel';
import { convertFcstdFile } from './convert.js';

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(here, '..', 'test', 'fixtures', 'p2f1', 'multisolid-frozen.brp');
const ASSET_MEMBER = 'assets/Shape.Shape.brp';

const tmpRoot = mkdtempSync(join(tmpdir(), 'faijs-freecad-multisolid-'));
afterAll(() => {
  rmSync(tmpRoot, { recursive: true, force: true });
});

/** 最小真 .fcstd：单 `Part::Feature`，Shape 属性指向内嵌 `.brp`。 */
function buildFcstd(brp: Uint8Array): string {
  const doc = '<?xml version="1.0" encoding="utf-8"?>\n'
    + '<Document SchemaVersion="4" ProgramVersion="1.0">\n'
    + '  <Properties Count="0"/>\n'
    + '  <Objects Count="1">\n'
    + '    <Object type="Part::Feature" name="Shape" id="1"/>\n'
    + '  </Objects>\n'
    + '  <ObjectData Count="1">\n'
    + '    <Object name="Shape" id="1">\n'
    + '      <Properties Count="1">\n'
    + '        <Property name="Shape" type="Part::PropertyPartShape">\n'
    + '          <Part file="Shape.Shape.brp"/>\n'
    + '        </Property>\n'
    + '      </Properties>\n'
    + '    </Object>\n'
    + '  </ObjectData>\n'
    + '</Document>\n';
  const path = join(tmpRoot, 'multisolid.fcstd');
  writeFileSync(path, writeZipEntries({
    'Document.xml': new TextEncoder().encode(doc),
    'Shape.Shape.brp': brp,
  }));
  return path;
}

describe('冻结多 solid（D/§7 过渡移除后）', () => {
  it('一条 import_brep 导入整块 compound：单资产登记、纯度通过、执行得 2 solids', async () => {
    const brpBytes = readFileSync(FIXTURE);
    const summary = await convertFcstdFile(buildFcstd(brpBytes));
    expect(summary.error).toBeUndefined();
    expect(summary.gaps, `gaps: ${JSON.stringify(summary.gaps)}`).toEqual([]);
    expect(summary.ok).toBe(true);
    expect((summary.counts as Record<string, number>).l3Prime).toBe(1);

    const zip = summary.zip;
    expect(zip, 'gap-free conversion must emit a container').toBeDefined();
    const members = readZipEntries(zip!);
    const names = [...members.keys()];
    // 单资产：只有夹具那一份 .brp，没有任何 @s 拆分成员。
    const assetMembers = names.filter((n) => n.startsWith('assets/'));
    expect(assetMembers).toEqual([ASSET_MEMBER]);
    expect(names.some((n) => /@s\d+/.test(n))).toBe(false);

    const code = new TextDecoder().decode(members.get('model/main.fai.js')!);
    const importCalls = [...code.matchAll(/cad\.import_brep\s*\(\s*\{([^}]*)\}/g)].map((m) => m[1]!);
    expect(importCalls).toHaveLength(1);
    expect(importCalls[0]).toMatch(/asset:\s*['"]Shape\.Shape['"]/);
    expect(code).not.toMatch(/@s\d+/);

    const mapping = JSON.parse(new TextDecoder().decode(members.get('mapping.json')!)) as {
      objects: {
        name: string;
        disposition: string;
        parametricLevel?: string;
        provenance?: { asset?: string };
        splitAssets?: unknown;
      }[];
    };
    const entry = mapping.objects.find((o) => o.name === 'Shape');
    expect(entry, 'mapping.json entry for Shape').toBeDefined();
    expect(entry!.disposition).toBe('translated');
    expect(entry!.parametricLevel).toBe('L3-prime');
    expect(entry!.provenance?.asset).toBe(ASSET_MEMBER);
    expect(entry!, 'splitAssets 必须随过渡一起消失').not.toHaveProperty('splitAssets');

    // 执行：解出 model + assets，cliRun 出 STEP，回读裁决 solid 数与体积。
    const scratch = join(tmpRoot, 'run');
    mkdirSync(join(scratch, 'assets'), { recursive: true });
    writeFileSync(join(scratch, 'main.fai.js'), code);
    writeFileSync(join(scratch, ASSET_MEMBER), Buffer.from(members.get(ASSET_MEMBER)!));
    const outStep = join(scratch, 'out.step');
    const run = await cliRun(join(scratch, 'main.fai.js'), outStep, { assetsDir: join(scratch, 'assets') });
    expect(run.ok, `cliRun failed: ${String((run as { error?: unknown }).error ?? '')}`).toBe(true);

    const kernel = await initOcctWasm();
    const fixtureHandle = kernel.fromBREP(readFileSync(FIXTURE, 'utf8'));
    const truthSolids = kernel.getSubShapes(fixtureHandle, 'solid').length;
    const truthVol = kernel.getVolume(fixtureHandle);
    expect(truthSolids).toBe(2);

    const step = readFileSync(outStep);
    const executed = await importStepToMesh(step);
    expect(kernel.getSubShapes(executed.shapeHandle, 'solid')).toHaveLength(2);
    const vol = kernel.getVolume(executed.shapeHandle);
    expect(Math.abs(vol - truthVol)).toBeLessThan(1e-6 * Math.max(1, truthVol));
  }, 300_000);
});
