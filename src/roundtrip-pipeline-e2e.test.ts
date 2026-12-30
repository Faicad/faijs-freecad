/**
 * Integration: full FCStd -> .fai -> faijs -> FCStd -> FCStd readback pipeline
 * on the in-repo fixture `fixtures/library/008.FCStd` (no FreeCAD required),
 * plus the to-fcstd fillet binary encoder / convert reader round-trip.
 */
import { afterEach, describe, it, expect } from 'vitest';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { convertFcstdFile } from './convert.js';
import { validateArchiveContract } from './archive-contract.js';
import { parseFilletEdges } from './fillet-edges.js';
import { convertFaijsToFcstd } from './to-fcstd/convert.js';
import type { AssetBytesMap } from './to-fcstd/rehearse.js';
import { readZipEntries } from '@faicad/faijs/io/zip';

const here = dirname(fileURLToPath(import.meta.url));
const SAMPLE = join(here, '..', 'fixtures', 'library', '008.FCStd');
const sampleAvailable = existsSync(SAMPLE);

type EntryMap = Map<string, Uint8Array>;

function archiveEntries(zip: Uint8Array): EntryMap {
  const entries = readZipEntries(zip);
  return entries instanceof Map ? entries : new Map(Object.entries(entries));
}

function assetsFrom(map: EntryMap): AssetBytesMap {
  const assets: AssetBytesMap = {};
  for (const [path, bytes] of map) {
    if (/^assets\/.*\.brp$/i.test(path)) assets[path.split('/').pop()!] = bytes;
  }
  return assets;
}

const tempDirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'faijs-roundtrip-'));
  tempDirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe.skipIf(!sampleAvailable)('roundtrip pipeline integration (FCStd -> fai -> faijs -> FCStd)', () => {
  it('converts the fixture into a contract-valid archive with a runnable faijs model', async () => {
    const summary = await convertFcstdFile(SAMPLE);
    expect(summary.ok).toBe(true);
    expect(summary.gaps).toEqual([]);
    expect(summary.error).toBeUndefined();
    expect(summary.zip).toBeInstanceOf(Uint8Array);
    expect(summary.counts.translated).toBeGreaterThan(0);

    const map = archiveEntries(summary.zip!);
    expect(map.has('model/main.faijs')).toBe(true);
    expect(map.has('mapping.json')).toBe(true);
    const mapping = JSON.parse(new TextDecoder().decode(map.get('mapping.json')));
    expect(validateArchiveContract(mapping)).toEqual([]);
  });

  it('rebuilds the archive through to-fcstd and reads the result back (no FreeCAD)', async () => {
    const summary = await convertFcstdFile(SAMPLE);
    expect(summary.ok).toBe(true);
    const map = archiveEntries(summary.zip!);
    const model = new TextDecoder().decode(map.get('model/main.faijs'));

    const rebuilt = await convertFaijsToFcstd(model, { label: '008_roundtrip', assets: assetsFrom(map) });
    expect(rebuilt.ledger.gaps).toEqual([]);
    expect(rebuilt.entries['Document.xml']).toBeInstanceOf(Uint8Array);

    const file = join(tempDir(), 'roundtrip.FCStd');
    writeFileSync(file, rebuilt.bytes);
    const readback = await convertFcstdFile(file);
    expect(readback.ok, readback.error).toBe(true);
    expect(readback.gaps).toEqual([]);
    expect(readback.zip).toBeInstanceOf(Uint8Array);
    const readbackMap = archiveEntries(readback.zip!);
    const readbackMapping = JSON.parse(new TextDecoder().decode(readbackMap.get('mapping.json')));
    expect(validateArchiveContract(readbackMapping)).toEqual([]);
  });

  it('to-fcstd fillet Edges member uses the packed 20-byte layout readable by convert', async () => {
    const code = `const b = cad.box(10, 10, 10)
const f = cad.fillet(b, { edges: '|Z', radius: 2 })
`;
    const res = await convertFaijsToFcstd(code, { label: 'fillet' });
    expect(res.ledger.gaps).toEqual([]);
    const edges = res.entries['Edges'];
    expect(edges).toBeInstanceOf(Uint8Array);
    expect(edges!.length).toBe(4 + 4 * 20);
    const parsed = parseFilletEdges(edges);
    expect(parsed).toHaveLength(4);
    for (const e of parsed!) {
      expect(e.edge).toBeGreaterThanOrEqual(1);
      expect(e.size1).toBe(2);
      expect(e.size2).toBe(2);
    }

    // The produced FCStd must also be readable back by the FCStd converter.
    const file = join(tempDir(), 'fillet.FCStd');
    writeFileSync(file, res.bytes);
    const readback = await convertFcstdFile(file);
    expect(readback.ok, readback.error).toBe(true);
    expect(readback.gaps).toEqual([]);
    const map = archiveEntries(readback.zip!);
    const model = new TextDecoder().decode(map.get('model/main.faijs'));
    expect(model).toContain('cad.box');
    expect(model).toContain('f');
  }, 180000);
});