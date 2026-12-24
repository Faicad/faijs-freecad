/** 临时：convertFcstdFile → 落盘归档五件套（product.fai.zip/model/assets/mapping/manifest）。 */
import '@faicad/faijs';
import { convertFcstdFile } from '../src/convert.js';
import { corpusPath } from '../src/corpus-root.js';
import { FCSTD_UNPACK_LIMITS } from '../src/unpack.js';
import { openContainer } from '@faicad/faijs/io/fai-zip';
import { readZipEntries } from '@faicad/faijs/io/zip';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const [, , arg, dest] = process.argv;
if (!arg || !dest) throw new Error('usage: _archive-one.ts <fcstd> <destDir>');
const abs = /^[A-Za-z]:[\\/]/.test(arg) ? arg : corpusPath(arg);

const summary = await convertFcstdFile(abs);
if (!summary.ok) {
  console.log('__ARCHIVE__' + JSON.stringify({ ok: false, error: String(summary.error ?? '') }));
  process.exit(1);
}
const zipBytes = summary.zip instanceof Uint8Array
  ? summary.zip
  : new Uint8Array(summary.zip as unknown as ArrayBuffer);
mkdirSync(dest, { recursive: true });
writeFileSync(join(dest, 'product.fai.zip'), Buffer.from(zipBytes));

const zipCaps = {
  maxEntries: FCSTD_UNPACK_LIMITS.maxEntries,
  maxTotalBytes: FCSTD_UNPACK_LIMITS.maxUncompressedBytes,
};
const { loader, assets, activeModel, manifest: ctrManifest } = openContainer(zipBytes, { caps: zipCaps });
const rawMembers = new Map(readZipEntries(zipBytes, zipCaps));
for (const key of loader.listModules()) {
  const p = join(dest, 'model', key);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, await loader.readSource(key));
}
const assetsDir = join(dest, 'assets');
mkdirSync(assetsDir, { recursive: true });
for (const [name, bytes] of Object.entries(assets)) {
  writeFileSync(join(assetsDir, `${name}.brp`), Buffer.from(bytes));
}
const mappingBytes = rawMembers.get('mapping.json');
if (mappingBytes) writeFileSync(join(dest, 'mapping.json'), Buffer.from(mappingBytes));
const rawManifestBytes = rawMembers.get('manifest.json');
writeFileSync(join(dest, 'manifest.json'), rawManifestBytes
  ? Buffer.from(rawManifestBytes)
  : JSON.stringify(ctrManifest, null, 2));
console.log('__ARCHIVE__' + JSON.stringify({
  ok: true,
  model: activeModel?.entry ?? ctrManifest.models[0]?.entry,
  assets: Object.keys(assets),
}));
