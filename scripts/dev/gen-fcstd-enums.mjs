#!/usr/bin/env node
/**
 * 从 FreeCAD 1.1.4 夹具 test/fixtures/fcstd/property-schema.json 生成
 * src/to-fcstd/templates/enums.generated.ts（枚举值白名单，锁定模板）。
 *
 * 用法：node scripts/dev/gen-fcstd-enums.mjs
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..', '..');
const schemaPath = join(root, 'test', 'fixtures', 'fcstd', 'property-schema.json');
const outPath = join(root, 'src', 'to-fcstd', 'templates', 'enums.generated.ts');

const schema = JSON.parse(readFileSync(schemaPath, 'utf8'));
const enums = {};
for (const [type, rec] of Object.entries(schema)) {
  if (!rec || rec.addObject !== true || !rec.props) continue;
  const perType = {};
  for (const [prop, info] of Object.entries(rec.props)) {
    if (info.type === 'App::PropertyEnumeration' && Array.isArray(info.enums) && info.enums.length > 0) {
      perType[prop] = info.enums;
    }
  }
  if (Object.keys(perType).length > 0) enums[type] = perType;
}
const lines = [];
lines.push('/**');
lines.push(' * 自动生成，请勿手改。');
lines.push(' * 来源：test/fixtures/fcstd/property-schema.json（FreeCAD 1.1.4 夹具）');
lines.push(' * 生成器：scripts/dev/gen-fcstd-enums.mjs');
lines.push(' * FreeCAD PropertyEnumeration 在 Document.xml 中以整数索引序列化；本表锁定每个 (type, prop) 的合法索引范围。');
lines.push(' */');
lines.push('export const FC_ENUMS: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>> = ' + JSON.stringify(enums, null, 2) + ';');
lines.push('');
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, lines.join('\n'), 'utf8');
console.log(`ENUMS_OK ${Object.keys(enums).length} types, ${Object.values(enums).reduce((n, m) => n + Object.keys(m).length, 0)} enum props -> ${outPath}`);