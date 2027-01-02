/**
 * P5-1 (N7) archive contract — self-describing provenance written into every
 * produced `mapping.json`.
 *
 * The parity runner archives a product together with the source FCStd and its
 * verdict. Without the fields below an archive cannot be re-judged later: the
 * source hash pins the input, the converter/faijs/occt-wasm/judge versions pin
 * the code that produced and judged it, and `contractVersion` pins the schema
 * of the ledger itself. `truthDigest` / `truthRoots` are filled by the parity
 * pipeline (truth is an external FreeCAD oracle, absent from the converter).
 *
 * Keep the version constants below in sync with package.json; the contract
 * test fails if a dependency bump forgets to update them.
 */
export const ARCHIVE_CONTRACT_VERSION = 2;
export const JUDGE_VERSION = 2;
export const CONVERTER_VERSION = '0.36.0';
export const FAIJS_PACKAGE_VERSION = '0.60.0';
export const OCCT_WASM_PACKAGE_VERSION = '5.33.0';

export interface FaiArchiveSource {
  sha256: string;
}

export interface FaiArchiveContract {
  /** Schema version of `mapping.json` archive metadata (not the container). */
  contractVersion: number;
  source: FaiArchiveSource;
  converterVersion: string;
  faijsVersion: string;
  occtWasmVersion: string;
  judgeVersion: number;
  /** Filled by the parity/truth stage; converter output leaves these unset. */
  truthDigest?: string;
  truthRoots?: string[];
}

/** Build the converter-side archive contract for a source FCStd byte buffer hash. */
export function buildArchiveContract(sourceSha256: string): FaiArchiveContract {
  return {
    contractVersion: ARCHIVE_CONTRACT_VERSION,
    source: { sha256: sourceSha256 },
    converterVersion: CONVERTER_VERSION,
    faijsVersion: FAIJS_PACKAGE_VERSION,
    occtWasmVersion: OCCT_WASM_PACKAGE_VERSION,
    judgeVersion: JUDGE_VERSION,
  };
}

/** Required non-empty string / positive number field check. */
function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0;
}

/**
 * Validate the archive contract fields on a mapping ledger. Returns a list of
 * human-readable violations (empty = valid). Optional `truthDigest/truthRoots`
 * are type-checked only when present; requiring them is the parity archive's
 * job, not the converter's (the converter never invokes the truth oracle).
 */
export function validateArchiveContract(mapping: { archive?: unknown }): string[] {
  const errors: string[] = [];
  const a = mapping.archive as Partial<FaiArchiveContract> | undefined;
  if (!a || typeof a !== 'object') return ['archive: missing'];
  if (typeof a.contractVersion !== 'number' || a.contractVersion !== ARCHIVE_CONTRACT_VERSION) {
    errors.push(`archive.contractVersion: expected ${ARCHIVE_CONTRACT_VERSION}, got ${JSON.stringify(a.contractVersion)}`);
  }
  const src = a.source as Partial<FaiArchiveSource> | undefined;
  if (!src || typeof src !== 'object' || !isNonEmptyString(src.sha256) || !/^[0-9a-f]{64}$/.test(src.sha256)) {
    errors.push('archive.source.sha256: expected lowercase hex sha256');
  }
  for (const key of ['converterVersion', 'faijsVersion', 'occtWasmVersion'] as const) {
    if (!isNonEmptyString(a[key])) errors.push(`archive.${key}: missing`);
  }
  if (typeof a.judgeVersion !== 'number' || a.judgeVersion <= 0) {
    errors.push('archive.judgeVersion: expected positive number');
  }
  if (a.truthDigest !== undefined && !isNonEmptyString(a.truthDigest)) {
    errors.push('archive.truthDigest: expected non-empty string when present');
  }
  if (a.truthRoots !== undefined && (!Array.isArray(a.truthRoots) || a.truthRoots.some((r) => !isNonEmptyString(r)))) {
    errors.push('archive.truthRoots: expected string array when present');
  }
  return errors;
}
