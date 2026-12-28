import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { unzipSync } from 'fflate';
import { convertFcstdFile } from './convert.js';
import { checkGateLedgerInvariants } from './gate-coverage.js';
import type { FaiMapping } from './container.js';

/**
 * N4 root L3′ policy regression: certified parametric roots previously showed
 * 1e-5..1e-3 cross-kernel optimalBoundingBox drift (NEAR) even though volume /
 * area deltas were ~1e-14. Document roots now ship as source-BREP L3′ while
 * internal features stay parametric; conversion stays fail-closed.
 */
describe('N4 parametric root defaults to L3′ (G-first)', () => {
  it('library/001 root Body is frozen to L3′ and ledger invariants hold', async () => {
    const summary = await convertFcstdFile(join(process.cwd(), 'fixtures/library/001.FCStd'));
    expect(summary.ok).toBe(true);
    if (!summary.ok) return;
    const zip = summary.zip instanceof Uint8Array
      ? summary.zip
      : new Uint8Array(summary.zip as unknown as ArrayBuffer);
    const files = unzipSync(zip);
    const mapping = JSON.parse(new TextDecoder().decode(files['mapping.json']!)) as FaiMapping;
    const root = mapping.objects.find((o) => o.name === 'Body');
    expect(root).toBeDefined();
    expect(root!.parametricLevel).toBe('L3-prime');
    expect(root!.provenance?.asset).toMatch(/^assets\/.+\.brp$/);
    expect(mapping.gateSummary?.unproven).toBe(0);
    expect(mapping.gateSummary?.fallback ?? 0).toBeGreaterThan(0);
    expect(checkGateLedgerInvariants(mapping)).toEqual([]);
    // Candidate-root export pass-through only triggers for a bare import_brep.
    const modelText = Object.entries(files)
      .filter(([k]) => /^model\/.*\.faijs$/.test(k))
      .map(([, v]) => new TextDecoder().decode(v))
      .join('\n');
    expect(modelText).toMatch(/let\s+\w+\s*=\s*cad\.import_brep\(\{\s*asset:\s*"[^"]+"\s*\}\);/);
  });
});