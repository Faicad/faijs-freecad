import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  ARCHIVE_CONTRACT_VERSION,
  CONVERTER_VERSION,
  FAIJS_PACKAGE_VERSION,
  JUDGE_VERSION,
  OCCT_WASM_PACKAGE_VERSION,
  buildArchiveContract,
  validateArchiveContract,
} from './archive-contract.js';

const SHA = 'a'.repeat(64);

describe('archive contract (P5-1/N7)', () => {
  it('builds a valid contract carrying source hash + version tuple', () => {
    const contract = buildArchiveContract(SHA);
    expect(contract.contractVersion).toBe(ARCHIVE_CONTRACT_VERSION);
    expect(contract.source.sha256).toBe(SHA);
    expect(contract.converterVersion).toBe(CONVERTER_VERSION);
    expect(contract.faijsVersion).toBe(FAIJS_PACKAGE_VERSION);
    expect(contract.occtWasmVersion).toBe(OCCT_WASM_PACKAGE_VERSION);
    expect(contract.judgeVersion).toBe(JUDGE_VERSION);
    expect(validateArchiveContract({ archive: contract })).toEqual([]);
  });

  it('reports missing / malformed fields', () => {
    expect(validateArchiveContract({})).toEqual(['archive: missing']);
    const base = buildArchiveContract(SHA);
    expect(validateArchiveContract({
      archive: { ...base, contractVersion: 1 },
    }).some((e) => e.startsWith('archive.contractVersion'))).toBe(true);
    expect(validateArchiveContract({
      archive: { ...base, source: { sha256: 'not-a-sha' } },
    }).some((e) => e.startsWith('archive.source.sha256'))).toBe(true);
    const noVersions = { ...base } as Record<string, unknown>;
    delete noVersions.converterVersion;
    delete noVersions.faijsVersion;
    delete noVersions.occtWasmVersion;
    delete noVersions.judgeVersion;
    const errs = validateArchiveContract({ archive: noVersions });
    for (const key of ['converterVersion', 'faijsVersion', 'occtWasmVersion', 'judgeVersion']) {
      expect(errs.some((e) => e.includes(`archive.${key}`))).toBe(true);
    }
    expect(validateArchiveContract({
      archive: { ...base, truthDigest: '' },
    }).some((e) => e.startsWith('archive.truthDigest'))).toBe(true);
    expect(validateArchiveContract({
      archive: { ...base, truthRoots: ['', 42] },
    }).some((e) => e.startsWith('archive.truthRoots'))).toBe(true);
  });

  it('version constants stay in sync with package.json', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
      version: string;
      dependencies: Record<string, string>;
      peerDependencies?: Record<string, string>;
    };
    const min = (range: string) => range.replace(/^[~^]/, '').trim();
    expect(pkg.version).toBe(CONVERTER_VERSION);
    expect(min(pkg.dependencies['@faicad/faijs-all'] ?? '')).toBe(FAIJS_PACKAGE_VERSION);
    expect(min(pkg.peerDependencies?.['occt-wasm'] ?? pkg.dependencies['occt-wasm'] ?? '')).toBe(OCCT_WASM_PACKAGE_VERSION);
  });
});