import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { unzipSync } from 'fflate';
import { convertFcstdFile } from './convert.js';
import { checkGateLedgerInvariants, collectUnprovenParamEmissions, SKETCH_LIKE_TYPE } from './gate-coverage.js';
import type { FaiMapping, ObjectMappingEntry } from './container.js';

/**
 * P3-1 static coverage check: a parametric emission without an equivalence
 * certificate and without an explicit `gateCoverage` annotation must be
 * detectable **statically** from the shipped ledger — no kernel, no converter.
 */
const CERT_OK = { ok: true } as unknown as ObjectMappingEntry['equivalence'];

function mappingOf(objects: Partial<ObjectMappingEntry>[], gateSummary?: FaiMapping['gateSummary']): FaiMapping {
  return {
    objects: objects.map((o, i) => ({
      name: o.name ?? `Obj${i}`,
      type: o.type ?? 'Part::Feature',
      disposition: o.disposition ?? 'translated',
      artifacts: [],
      ...o,
    })) as ObjectMappingEntry[],
    ...(gateSummary ? { gateSummary } : {}),
  };
}

const GATE_SUMMARY = { targets: 1, certified: 1, fallback: 0, internal: 0, unproven: 0 };

describe('P3-1 uncertified-emission static check', () => {
  it('legacy ledger without gateSummary is left alone (no retroactive verdict)', () => {
    const m = mappingOf([{ name: 'Body', parametricLevel: 'native' }]);
    expect(collectUnprovenParamEmissions(m)).toEqual([]);
    expect(checkGateLedgerInvariants(m)).toEqual([]);
  });

  it('certified parametric objects and consumer-root/internal annotations pass', () => {
    const m = mappingOf([
      { name: 'Body', parametricLevel: 'native', equivalence: CERT_OK },
      { name: 'Pad', parametricLevel: 'native', gateCoverage: 'consumer-root' },
      { name: 'Surface', parametricLevel: 'rebuilt', gateCoverage: 'not-gate-target' },
      { name: 'Sketch', type: 'Sketcher::SketchObject', parametricLevel: 'native' },
    ], GATE_SUMMARY);
    expect(checkGateLedgerInvariants(m)).toEqual([]);
  });

  it('catches a native object that ships code with neither certificate nor annotation', () => {
    const m = mappingOf([
      { name: 'Body', parametricLevel: 'native', equivalence: CERT_OK },
      { name: 'Sneaky', type: 'PartDesign::Pad', parametricLevel: 'native' },
    ], GATE_SUMMARY);
    const findings = collectUnprovenParamEmissions(m);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ name: 'Sneaky', reason: 'uncertified-parametric-emission' });
  });

  it('checks the ledger invariants themselves (unproven != 0, bucket mismatch)', () => {
    const m = mappingOf([], { targets: 1, certified: 1, fallback: 0, internal: 0, unproven: 1 });
    const findings = checkGateLedgerInvariants(m);
    expect(findings.map((f) => f.reason)).toEqual(['ledger-invariant-violated']);
    expect(findings[0]!.detail).toContain('unproven=1');

    const m2 = mappingOf([], { targets: 2, certified: 1, fallback: 1, internal: 1, unproven: 0 });
    const findings2 = checkGateLedgerInvariants(m2);
    expect(findings2.map((f) => f.reason)).toEqual(['ledger-invariant-violated']);
    expect(findings2[0]!.detail).toContain('!= targets');
  });

  it('fresh conversion annotates every parametric emission; stripping the annotation is caught', async () => {
    const summary = await convertFcstdFile(join(process.cwd(), 'fixtures/library2/085.FCStd'));
    expect(summary.ok).toBe(true);
    if (!summary.ok) return;
    const zip = summary.zip instanceof Uint8Array
      ? summary.zip
      : new Uint8Array(summary.zip as unknown as ArrayBuffer);
    const files = unzipSync(zip);
    const mapping = JSON.parse(new TextDecoder().decode(files['mapping.json']!)) as FaiMapping;
    expect(mapping.gateSummary?.unproven).toBe(0);
    expect(checkGateLedgerInvariants(mapping)).toEqual([]);

    // negative control: drop one annotation (and its certificate) — the static
    // check must name exactly that object.
    const target = mapping.objects.find(
      (o) => (o.parametricLevel === 'native' || o.parametricLevel === 'rebuilt')
        && !SKETCH_LIKE_TYPE.test(o.type),
    )!;
    expect(target).toBeDefined();
    expect(target.gateCoverage ?? target.equivalence?.ok).toBeTruthy();
    const stripped: FaiMapping = {
      ...mapping,
      objects: mapping.objects.map((o) => {
        if (o.name !== target.name) return o;
        const copy = { ...o };
        delete copy.equivalence;
        delete copy.gateCoverage;
        return copy;
      }),
    };
    const findings = collectUnprovenParamEmissions(stripped);
    expect(findings).toHaveLength(1);
    expect(findings[0]!.name).toBe(target.name);
  });
});
