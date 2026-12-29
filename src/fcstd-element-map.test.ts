import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { zipSync } from 'fflate';
import type { FcstdObject, FcstdProperty } from './document.js';
import {
  classifyMappedName,
  collectElementMapRows,
  parseShadowEvidence,
  parseShapeMap,
  parseStringHasherTable,
  readFcstdElementMap,
  resolveStringId,
} from './fcstd-element-map.js';
import { propLinkSubEntries } from './feature-translate.js';

function propNode(
  tagName: string,
  attributes: Record<string, string>,
  children: FcstdProperty[] = [],
): FcstdProperty {
  return {
    name: '',
    type: '',
    tagName,
    children,
    attributes,
  };
}

function objWithProperty(name: string, propertyName: string, child: FcstdProperty): FcstdObject {
  return {
    name,
    type: 'Test::Object',
    properties: new Map([
      [propertyName, { ...propNode(propertyName, {}, [child]), name: propertyName }],
    ]),
  };
}

describe('fcstd-element-map S0 (StringHasher.Table.txt)', () => {
  it('decodes absolute, relative, postfixed and indexed string ids', () => {
    const text = [
      'StringTableStart v1 4',
      '1.0 0:;SKT',
      '2.18.1 ;SKT',
      '-1.8 g1 ;SKT',
      '-1.0 0:;:G;XTR;:H805:7,E',
      '',
    ].join('\n');
    const parsed = parseStringHasherTable(text);
    expect(parsed.status).toBe('ok');
    if (parsed.status !== 'ok') return;
    expect(parsed.value.entries.get(1)).toMatchObject({ data: ';SKT', postfix: '', resolved: true });
    // flags 0x12 = Postfixed(8) | Indexed(0x10): data comes from sid 1, postfix from the line.
    expect(parsed.value.entries.get(2)).toMatchObject({ data: ';SKT', postfix: ';SKT', resolved: true });
    expect(parsed.value.entries.get(3)).toMatchObject({ data: 'g1', postfix: ';SKT', resolved: true });
    expect(parsed.value.entries.get(4)).toMatchObject({ data: ';:G;XTR;:H805:7,E', resolved: true });
    expect(resolveStringId(parsed.value, '#3')).toBe('g1;SKT');
  });

  it('fails closed on non-v1, malformed and missing references', () => {
    expect(parseStringHasherTable('StringTableStart v2 0')).toEqual({
      status: 'unavailable',
      reason: 'unsupported-version',
    });
    expect(parseStringHasherTable('not a string table')).toEqual({
      status: 'unavailable',
      reason: 'malformed',
    });
    expect(parseStringHasherTable('StringTableStart v1 1\n1.8 g1\n')).toEqual({
      status: 'unavailable',
      reason: 'malformed',
    });
    expect(parseStringHasherTable('StringTableStart v1 1\n1.0 0:;SKT\n')).toMatchObject({
      status: 'ok',
    });
    expect(parseStringHasherTable('StringTableStart v1 1\n1.0\n')).toEqual({
      status: 'unavailable',
      reason: 'malformed',
    });
    // sid reference that was never defined
    expect(parseStringHasherTable('StringTableStart v1 1\n1.2.2 0:txt\n')).toEqual({
      status: 'unavailable',
      reason: 'missing-string-id',
    });
  });
});

describe('fcstd-element-map S0 (Shape.Map.txt)', () => {
  const sample = [
    'BeginElementMap v1',
    '1 PostfixCount 4',
    'Edge',
    'Face',
    'Vertex',
    ';SKT',
    'MapCount 1',
    'ElementMap 1 1 3',
    'Edge',
    'ChildCount 0',
    'NameCount 3',
    '0',
    ';g1.4 0',
    ';g2.4 0',
    'Face',
    'ChildCount 0',
    'NameCount 2',
    '0',
    ';FAC.0 0',
    'Vertex',
    'ChildCount 0',
    'NameCount 2',
    '0',
    ';g1v1.4 0',
    'EndMap',
    '',
  ].join('\n');

  it('parses v1 names and extracts whitelisted sketch/PAC witnesses', () => {
    const parsed = parseShapeMap(sample);
    expect(parsed.status).toBe('ok');
    if (parsed.status !== 'ok') return;
    expect(parsed.value.postfixes).toEqual(['Edge', 'Face', 'Vertex', ';SKT']);
    const edgeTable = parsed.value.maps[0]?.types.Edge;
    expect(edgeTable?.names[0]).toEqual([]);
    expect(edgeTable?.names[1]?.[0]).toMatchObject({
      mappedName: 'g1;SKT',
      rawName: 'g1',
      marker: ';',
      postfix: ';SKT',
      witness: { kind: 'sketch-geometry', geometry: 1, elementType: 'Edge' },
    });
    const rows = collectElementMapRows(parsed.value);
    expect(rows.map((r) => `${r.elementType}${r.ordinal}`)).toEqual([
      'Edge1',
      'Edge2',
      'Face1',
      'Vertex1',
    ]);
    expect(rows[2]?.entry.witness).toEqual({ kind: 'opcode', opcode: 'FAC' });
    expect(rows[3]?.entry.witness).toEqual({
      kind: 'sketch-geometry',
      geometry: 1,
      vertex: 1,
      elementType: 'Vertex',
    });
  });

  it('parses $ prefix ids and resolves them through the hasher', () => {
    const hasher = parseStringHasherTable(
      ['StringTableStart v1 1', '1.0 0:;:G;XTR;:H805:7,E', ''].join('\n'),
    );
    expect(hasher.status).toBe('ok');
    if (hasher.status !== 'ok') return;
    const mapText = [
      'BeginElementMap v1',
      '1 PostfixCount 1',
      ';:G;XTR;:H805:7,E',
      'MapCount 1',
      'ElementMap 1 1 1',
      'Edge',
      'ChildCount 0',
      'NameCount 2',
      '0',
      '$#1:1.1 0',
      'EndMap',
      '',
    ].join('\n');
    const parsed = parseShapeMap(mapText);
    expect(parsed.status).toBe('ok');
    if (parsed.status !== 'ok') return;
    const entry = parsed.value.maps[0]?.types.Edge?.names[1]?.[0];
    expect(entry?.marker).toBe('$');
    expect(entry?.prefixId).toBe(1);
    expect(entry?.mappedName).toBe('#1:1;:G;XTR;:H805:7,E');
    const rows = collectElementMapRows(parsed.value, hasher.value);
    expect(rows[0]?.resolvedPrefix).toBe(';:G;XTR;:H805:7,E1');
  });

  it('parses child-map metadata and fails closed on bad versions/data', () => {
    const mapText = [
      'BeginElementMap v1',
      '1 PostfixCount 3',
      'Edge',
      'Face',
      ';:H805:7,E',
      'MapCount 2',
      'ElementMap 1 2 1',
      'Edge',
      'ChildCount 0',
      'NameCount 0',
      'EndMap',
      'ElementMap 2 1 1',
      'Edge',
      'ChildCount 1',
      '1 0 4 0 1 ;:H805:7,E .3.4',
      'NameCount 0',
      'EndMap',
      '',
    ].join('\n');
    const parsed = parseShapeMap(mapText);
    expect(parsed.status).toBe('ok');
    if (parsed.status !== 'ok') return;
    expect(parsed.value.maps).toHaveLength(2);
    expect(parsed.value.maps[1]?.types.Edge?.children[0]).toMatchObject({
      cIndex: 1,
      offset: 0,
      count: 4,
      mapIndex: 1,
      sids: [3, 4],
    });
    expect(parseShapeMap('BeginElementMap v2\n0 PostfixCount 0\n')).toEqual({
      status: 'unavailable',
      reason: 'unsupported-version',
    });
    expect(parseShapeMap('BeginElementMap v1\n0 PostfixCount 1\nEdge\nMapCount 0\nEndMap')).toEqual({
      status: 'unavailable',
      reason: 'malformed',
    });
    expect(parseShapeMap('garbage')).toEqual({ status: 'unavailable', reason: 'malformed' });
  });

  it('classifies unknown tokens without guessing', () => {
    expect(classifyMappedName('unknown_thing', '', 'Edge')).toEqual({
      kind: 'unknown',
      tokens: ['unknown_thing'],
    });
    expect(classifyMappedName('g1', ';FLT', 'Face')).toEqual({ kind: 'opcode', opcode: 'FLT' });
  });
});

describe('fcstd-element-map S0 (shadow and zip reader)', () => {
  it('parses shadow trailing indexed name and XTR opcode', () => {
    const ev = parseShadowEvidence(';#d:1;:G;XTR;:H805:7,F.Face1');
    expect(ev.sub).toBe('Face1');
    expect(ev.mappedPart).toBe(';#d:1;:G;XTR;:H805:7,F');
    expect(ev.witness).toEqual({ kind: 'opcode', opcode: 'XTR' });
    expect(parseShadowEvidence(';g1;SKT.Edge2')).toMatchObject({
      sub: 'Edge2',
      witness: { kind: 'sketch-geometry', geometry: 1, elementType: 'Edge' },
    });
  });

  it('reads zip members and returns unavailable without throwing', () => {
    const zip = zipSync({
      'StringHasher.Table.txt': new TextEncoder().encode('StringTableStart v1 0\n'),
      'Sketch.Shape.Map.txt': new TextEncoder().encode(
        ['BeginElementMap v1', '0 PostfixCount 0', 'MapCount 1', 'ElementMap 1 1 0', 'EndMap', ''].join('\n'),
      ),
    });
    const found = readFcstdElementMap(zip, 'Sketch');
    expect(found.hasher.status).toBe('ok');
    expect(found.shapeMap.status).toBe('ok');

    const missingMap = readFcstdElementMap(zip, 'Body');
    expect(missingMap.hasher.status).toBe('ok');
    expect(missingMap.shapeMap).toEqual({ status: 'unavailable', reason: 'missing' });

    const corrupt = readFcstdElementMap(new Uint8Array([1, 2, 3]), 'Sketch');
    expect(corrupt.hasher).toEqual({ status: 'unavailable', reason: 'malformed' });
    expect(corrupt.shapeMap).toEqual({ status: 'unavailable', reason: 'malformed' });
  });

  it('decodes the real FreeCAD 26.3.0 fixture when present', () => {
    const fixture = 'fixtures/bench/freecad-0280cda4fc_reference_base.FCStd';
    if (!existsSync(fixture)) return;
    const bytes = new Uint8Array(readFileSync(fixture));
    const sketch = readFcstdElementMap(bytes, 'Sketch');
    expect(sketch.hasher.status).toBe('ok');
    expect(sketch.shapeMap.status).toBe('ok');
    if (sketch.hasher.status !== 'ok' || sketch.shapeMap.status !== 'ok') return;
    const rows = collectElementMapRows(sketch.shapeMap.value, sketch.hasher.value);
    expect(rows[0]).toMatchObject({
      elementType: 'Edge',
      ordinal: 1,
      entry: {
        mappedName: 'g1;SKT',
        witness: { kind: 'sketch-geometry', geometry: 1, elementType: 'Edge' },
      },
    });
    expect(rows.find((r) => r.elementType === 'Vertex')?.entry.witness).toMatchObject({
      kind: 'sketch-geometry',
      vertex: 1,
    });
    const body = readFcstdElementMap(bytes, 'Body');
    expect(body.shapeMap.status).toBe('ok');
    if (body.shapeMap.status === 'ok') {
      expect(body.shapeMap.value.maps).toHaveLength(2);
      expect(body.shapeMap.value.maps[1]?.types.Edge?.children.length).toBeGreaterThan(0);
    }
  });
});

describe('propLinkSubEntries keeps shadow and full link list', () => {
  it('reads LinkSub Sub shadows', () => {
    const obj = objWithProperty(
      'Fillet',
      'Base',
      propNode('LinkSub', { value: 'Pad001', count: '2' }, [
        propNode('Sub', {
          value: 'Edge17',
          shadow: ';#1;:G;XTR;:H805:7,E.Edge17',
        }),
        propNode('Sub', { value: 'Edge18', shadow: ';#2;:G;XTR;:H805:7,E.Edge18' }),
      ]),
    );
    const entries = propLinkSubEntries(obj, 'Base');
    expect(entries).toEqual([
      {
        obj: 'Pad001',
        sub: 'Edge17',
        shadow: ';#1;:G;XTR;:H805:7,E.Edge17',
        container: 'LinkSub',
      },
      {
        obj: 'Pad001',
        sub: 'Edge18',
        shadow: ';#2;:G;XTR;:H805:7,E.Edge18',
        container: 'LinkSub',
      },
    ]);
  });

  it('reads every LinkSubList Link and preserves absent shadows', () => {
    const obj = objWithProperty(
      'Binder',
      'Support',
      propNode('LinkSubList', { count: '3' }, [
        propNode('Link', {
          obj: 'Pad',
          sub: 'Face3',
          shadow: ';#d:1;:G;XTR;:H805:7,F.Face3',
        }),
        propNode('Link', { obj: 'Pocket', sub: 'Edge2' }),
        propNode('Link', { obj: 'Sketch', sub: 'Edge1', shadow: ';g1;SKT.Edge1' }),
      ]),
    );
    const entries = propLinkSubEntries(obj, 'Support');
    expect(entries).toHaveLength(3);
    expect(entries?.[0]).toMatchObject({ obj: 'Pad', sub: 'Face3', container: 'LinkSubList' });
    expect(entries?.[0]?.shadow).toBe(';#d:1;:G;XTR;:H805:7,F.Face3');
    expect(entries?.[1]).toEqual({ obj: 'Pocket', sub: 'Edge2', container: 'LinkSubList' });
    expect(entries?.[2]?.shadow).toBe(';g1;SKT.Edge1');
    expect(propLinkSubEntries(obj, 'Missing')).toBeUndefined();
  });

  it('keeps single App::PropertyLink / empty LinkSub targets', () => {
    const link = objWithProperty('Sweep', 'Spine', propNode('Link', { value: 'Line' }));
    expect(propLinkSubEntries(link, 'Spine')).toEqual([{ obj: 'Line', container: 'LinkSub' }]);
    const emptySub = objWithProperty('Chamfer', 'Base', propNode('LinkSub', { value: 'Pad001', count: '0' }));
    expect(propLinkSubEntries(emptySub, 'Base')).toEqual([{ obj: 'Pad001', container: 'LinkSub' }]);
  });
});