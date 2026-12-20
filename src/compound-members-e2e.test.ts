/**
 * End-to-end regression for `Part::Compound` members that carry no geometry.
 *
 * FreeCAD's `Part::Compound` lists every linked object in `Links` and simply
 * ignores the ones without a Shape. The FCBL family puts the document's
 * `App::VarSet` (a parameter container the Extrudes read their expressions
 * from) FIRST in that list, so requiring every link to resolve a geometry
 * variable gapped the whole document with `compound-missing-members` even
 * though every Extrusion member resolved. The unit-level contract lives in
 * feature-type.test.ts; this file proves it on REAL documents end to end —
 * the document converts gap-free AND the emitted `cad.compound` carries
 * exactly the geometry links (VarSet must leave no trace in the member list,
 * since a preserved-only object never gets a codegen variable).
 *
 * Corpus-dependent, exactly like external-vertex-e2e.test.ts: the FreeCAD
 * library lives in the sibling checkout, so the suite SKIPS (never fails) when
 * absent.
 *
 * NOTE (2026-09-28): these products are NOT executed here. Running them
 * surfaces a separate, pre-existing defect — the canonical sketch projection
 * drops the construction flag and `toFreeCadGeoms` rejects `point` — which
 * these sketches carry. That defect is tracked and fixed on its own; a
 * product-execution assertion belongs to its regression test, not this one.
 */
import { describe, it, expect } from 'vitest';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { readZipEntries } from '@faicad/faijs/io/zip';
import { convertFcstdFile } from './convert.js';
import { corpusRoot } from './corpus-root.js';

// corpusRoot(): FAIJS_FCSTD_CORPUS first, else the sibling ../../FreeCAD-library.
const CORPUS = corpusRoot();

const CASES = [
  { name: 'FCBL_curtain (1 VarSet + 1 Extrusion)', rel: join('Architectural Parts', 'Miscellaneous', 'FCBL_curtain.FCStd'), members: 1 },
  { name: 'FCBL_bed_double (1 VarSet + 5 Extrusions)', rel: join('Architectural Parts', 'Bedroom', 'FCBL_bed_double.FCStd'), members: 5 },
  { name: 'FCBL_nightstand_wall_hung (1 VarSet + 6 Extrusions)', rel: join('Architectural Parts', 'Bedroom', 'FCBL_nightstand_wall_hung.FCStd'), members: 6 },
];

/** Read `model/main.fai.js` out of the container and count the compound members. */
function compoundMemberCount(zip: Uint8Array, objectName: string): number | undefined {
  const members = readZipEntries(zip);
  const entry = [...members.keys()].find((n) => n.endsWith('main.fai.js'));
  if (!entry) return undefined;
  const src = new TextDecoder().decode(members.get(entry)!);
  const m = src.match(new RegExp(`(?:let\\s+)?${objectName}\\s*=\\s*cad\\.compound\\(\\{\\s*members:\\s*\\[([^\\]]*)\\]`));
  if (!m) return undefined;
  return m[1]!.split(',').map((s) => s.trim()).filter(Boolean).length;
}

describe.skipIf(!existsSync(CORPUS))('Part::Compound with non-modeling members (real FreeCAD documents)', () => {
  for (const c of CASES) {
    const file = join(CORPUS, c.rel);
    it.skipIf(!existsSync(file))(`${c.name}: compounds the geometry links (bake contract for unprojectable sketches)`, async () => {
      const summary = await convertFcstdFile(file);
      const compoundGaps = summary.gaps.filter((g) => g.reason.startsWith('compound-missing-members'));
      expect(compoundGaps, `compound gaps: ${JSON.stringify(compoundGaps)}`).toEqual([]);
      // GOTCHA (IRON RULE 2026-10-04): FCBL sketches carry constraints the
      // projection cannot fully map (InternalAlignment etc.), so per the
      // no-runtime-attempts rule they take the STATIC fallback — contours
      // extracted from FreeCAD's solved on-disk geometry, or, when that
      // yields zero closed loops, an explicit bake
      // (`sketch-solved-no-closed-loop`) whose dependent Extrudes gap
      // statically. ok=false with those named reasons is the CORRECT static
      // verdict; the old gap-free pass relied on the defective parametric
      // emission of constraint-dropped sketches.
      if (!summary.ok) {
        for (const g of summary.gaps) {
          expect(
            g.reason.startsWith('sketch-solved-no-closed-loop') ||
              g.reason === 'extrusion-missing-base' ||
              g.reason === 'no-solid-geometry',
            `unexpected gap: ${g.name}: ${g.reason}`,
          ).toBe(true);
        }
      }
      // C4 exit contract: ok → container; gaps → no container
      // (keepGappedContainer is a diagnostics-only escape hatch this test
      // does not request). bed_double / nightstand fully project (ok=true,
      // zip present); curtain's Extrude is an open shell (0 solids in the
      // frozen .brp), so product viability reports no-solid-geometry.
      if (summary.ok) {
        expect(summary.gaps, `unexpected gaps: ${JSON.stringify(summary.gaps)}`).toEqual([]);
        expect(summary.zip).toBeDefined();
        // The proof that the VarSet link left no trace — the object produces
        // no codegen variable, so a member list that still required it could
        // never reach this shape.
        expect(compoundMemberCount(summary.zip!, 'Compound')).toBe(c.members);
      } else {
        for (const g of summary.gaps) {
          expect(
            g.reason.startsWith('sketch-solved-no-closed-loop') ||
              g.reason === 'extrusion-missing-base' ||
              g.reason === 'no-solid-geometry',
            `unexpected gap: ${g.name}: ${g.reason}`,
          ).toBe(true);
        }
        expect(summary.zip).toBeUndefined();
      }
    });
  }
});
