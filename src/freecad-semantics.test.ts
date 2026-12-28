import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  FREECAD_SEMANTIC_RULES,
  FREECAD_SEMANTICS_BASELINE,
  RESOLVER_SOURCE_REFS,
  type FreecadSemanticRuleId,
} from './freecad-semantics.js';
import { PLACEMENT_SOURCE_REFS, applyPlacement, composePlacement } from './placement.js';
import { ATTACH_MAP_MODE, ATTACHMENT_SOURCE_REFS } from './attachment.js';
import { DOC_ROOT_SOURCE_REFS } from './doc-roots.js';
import { DOC_SEMANTICS_RULE_IDS, DOC_SEMANTICS_SOURCE_REFS } from './doc-semantics.js';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const REPO = resolve(HERE, '..');
const SPEC_DIR = join(REPO, 'docs', 'spec', 'freecad-semantics');

interface Baseline {
  schemaVersion: number;
  freecad: { repository: string; commit: string; describe: string };
  anchors: {
    id: string; rule: string; file?: string; symbol: string;
    line?: number; sourceRef?: string; missing?: boolean;
  }[];
  fileSha256: Record<string, string>;
  enums?: { mapMode: string[]; mapModeCount: number };
}
interface PropertyMatrix {
  schemaVersion: number;
  freecad: { commit: string };
  modules: { module: string; files: number; propertyCount: number; enumCount: number }[];
}

function readJson<T>(name: string): T {
  return JSON.parse(readFileSync(join(SPEC_DIR, name), 'utf8')) as T;
}

describe('FreeCAD source-first semantics baseline (P1-0/P1-3)', () => {
  const baseline = readJson<Baseline>('source-baseline.json');
  const matrix = readJson<PropertyMatrix>('property-matrix.json');

  it('pins the FreeCAD revision and has no missing anchors', () => {
    expect(existsSync(join(SPEC_DIR, 'README.md'))).toBe(true);
    expect(baseline.schemaVersion).toBe(1);
    expect(baseline.freecad.commit).toBe(FREECAD_SEMANTICS_BASELINE.commit);
    expect(baseline.freecad.describe).toBe(FREECAD_SEMANTICS_BASELINE.describe);
    expect(matrix.freecad.commit).toBe(FREECAD_SEMANTICS_BASELINE.commit);
    expect(baseline.anchors.length).toBe(Object.keys(FREECAD_SEMANTIC_RULES).length);
    expect(baseline.anchors.every((a) => !a.missing)).toBe(true);
    for (const a of baseline.anchors) {
      expect(a.file).toBeTruthy();
      expect(a.line).toBeGreaterThan(0);
      expect(a.sourceRef).toBe(`${a.file}:${a.line}`);
      const ref = FREECAD_SEMANTIC_RULES[a.id as FreecadSemanticRuleId];
      expect(ref).toBeDefined();
      expect(ref.sourceRef).toBe(a.sourceRef);
      expect(ref.symbol).toBe(a.symbol);
      expect(baseline.fileSha256[a.file!]).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it('pins PartDesign ADD_PROPERTY / enum coverage matrix', () => {
    const byModule = new Map(matrix.modules.map((m) => [m.module, m]));
    expect(byModule.get('PartDesign')?.propertyCount).toBe(229);
    expect(byModule.get('PartDesign')?.enumCount).toBe(64);
    expect(byModule.get('PartDesign')?.files).toBe(39);
    expect(byModule.get('App')?.propertyCount).toBe(114);
    expect(byModule.get('Part')?.propertyCount).toBe(179);
    expect(byModule.get('Sketcher')?.propertyCount).toBe(12);
    for (const m of matrix.modules) expect(m.propertyCount).toBeGreaterThan(0);
  });

  it('keeps resolver sourceRef registrations aligned with the baseline', () => {
    const known = new Set(Object.keys(FREECAD_SEMANTIC_RULES));
    const registered = [
      ...RESOLVER_SOURCE_REFS.placement,
      ...RESOLVER_SOURCE_REFS.attachment,
      ...RESOLVER_SOURCE_REFS.topology,
      ...RESOLVER_SOURCE_REFS.partDesign,
      ...RESOLVER_SOURCE_REFS.link,
      ...RESOLVER_SOURCE_REFS.docSemantics,
    ];
    for (const id of registered) expect(known.has(id)).toBe(true);
    expect(new Set(registered).size).toBe(known.size);
    expect(DOC_SEMANTICS_SOURCE_REFS).toEqual(DOC_SEMANTICS_RULE_IDS.map(
      (id) => FREECAD_SEMANTIC_RULES[id].sourceRef,
    ));
    expect([...RESOLVER_SOURCE_REFS.docSemantics]).toEqual([...DOC_SEMANTICS_RULE_IDS]);
    expect(PLACEMENT_SOURCE_REFS).toEqual(RESOLVER_SOURCE_REFS.placement.map(
      (id) => FREECAD_SEMANTIC_RULES[id as FreecadSemanticRuleId].sourceRef,
    ));
    expect(ATTACHMENT_SOURCE_REFS).toEqual(RESOLVER_SOURCE_REFS.attachment.map(
      (id) => FREECAD_SEMANTIC_RULES[id as FreecadSemanticRuleId].sourceRef,
    ));
    expect(DOC_ROOT_SOURCE_REFS).toEqual([
      FREECAD_SEMANTIC_RULES['doc.global-placement'].sourceRef,
      FREECAD_SEMANTIC_RULES['pd.body-execute'].sourceRef,
    ]);
  });

  it('maps attachment MapMode integers to FreeCAD eMapModeStrings order', () => {
    expect(baseline.enums?.mapMode.slice(0, 7)).toEqual([
      'Deactivated', 'Translate', 'ObjectXY', 'ObjectXZ', 'ObjectYZ', 'FlatFace', 'TangentPlane',
    ]);
    expect(baseline.enums?.mapModeCount).toBeGreaterThan(7);
    expect(ATTACH_MAP_MODE.DEACTIVATED).toBe(0);
    expect(ATTACH_MAP_MODE.TRANSLATE).toBe(1);
    expect(ATTACH_MAP_MODE.OBJECT_XY).toBe(2);
    expect(ATTACH_MAP_MODE.OBJECT_XZ).toBe(3);
    expect(ATTACH_MAP_MODE.OBJECT_YZ).toBe(4);
    expect(ATTACH_MAP_MODE.FLAT_FACE).toBe(5);
    expect(ATTACH_MAP_MODE.TANGENT_PLANE).toBe(6);
  });

  it('contains no machine-local absolute paths in committed spec files', () => {
    for (const name of ['source-baseline.json', 'property-matrix.json', 'README.md']) {
      const text = readFileSync(join(SPEC_DIR, name), 'utf8');
      expect(text).not.toMatch(/[A-Za-z]:\\(?:Users|Documents and Settings)\\/i);
      expect(text).not.toMatch(/\/(?:Users|home|root)\//);
      expect(text).not.toMatch(/yuan_/);
    }
  });

  it('composePlacement matches FreeCAD outer(group) * inner(local) order', () => {
    const outer = { p: [10, 0, 0] as [number, number, number], q: [0, 0, Math.SQRT1_2, Math.SQRT1_2] as [number, number, number, number] };
    const inner = { p: [2, 3, 0] as [number, number, number], q: [0, 0, 0, 1] as [number, number, number, number] };
    const composed = composePlacement(outer, inner);
    const p = applyPlacement(composed, [0, 0, 0]);
    expect(p[0]).toBeCloseTo(7, 12); // outer rotation (90° Z) applied to inner translation (2,3) -> (-3,2), +10
    expect(p[1]).toBeCloseTo(2, 12);
    expect(p[2]).toBeCloseTo(0, 12);
  });
});