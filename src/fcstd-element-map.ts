/**
 * S0 — read-only FCStd ElementMap evidence reader.
 *
 * This module decodes the persistent FreeCAD 1.x naming files stored inside an
 * `.FCStd` archive:
 *
 * - `StringHasher.Table.txt` (`StringTableStart v1 <count>`, StringHasher.cpp)
 * - `<Obj>.Shape.Map.txt` (`BeginElementMap v1`, ElementMap.cpp)
 * - `<Sub shadow="...">` strings parsed by `propLinkSubEntries`
 *
 * It is intentionally side-effect free and fail-closed: absent members,
 * unsupported versions and malformed input return `{ status: 'unavailable' }`
 * instead of throwing. S0 only exposes offline evidence; it never changes the
 * emitted faijs script or the L1/L3' ledger counts.
 */
import { unzipSync } from 'fflate';

export type ElementType = 'Edge' | 'Face' | 'Vertex';

export type UnavailableReason =
  | 'missing'
  | 'unsupported-version'
  | 'malformed'
  | 'missing-string-id';

export type ElementMapParseResult<T> =
  | { status: 'ok'; value: T }
  | { status: 'unavailable'; reason: UnavailableReason };

export interface StringHasherEntry {
  /** Numeric StringID. */
  id: number;
  /** Raw StringID::Flag bitmask. */
  flags: number;
  /** Related StringID ids (hex values decoded to numbers). */
  sids: number[];
  /** Resolved prefix/data bytes as UTF-8 text (empty if unresolved). */
  data: string;
  /** Resolved postfix bytes as UTF-8 text. */
  postfix: string;
  /** True when all referenced StringIDs were present while decoding. */
  resolved: boolean;
}

export interface StringHasherTable {
  version: 'v1';
  entries: Map<number, StringHasherEntry>;
}

export interface ShapeMapChild {
  cIndex: number;
  offset: number;
  count: number;
  tag: number;
  /** 1-based index into the map list, 0 means the child has no own map. */
  mapIndex: number;
  postfix: string;
  sids: number[];
}

export interface ElementMapName {
  /** Expanded MappedName (raw prefix + postfix). */
  mappedName: string;
  /** MappedName before the postfix was appended. */
  rawName: string;
  /** Marker used by ElementMap::save: ':' (indexed), '$' (prefix id), ';' (raw). */
  marker: ':' | '$' | ';';
  /** Resolved postfix appended to `rawName` ('' when absent). */
  postfix: string;
  /** Included prefix StringID (for `$` names), otherwise undefined. */
  prefixId?: number;
  /** All StringID values attached to this mapping. */
  sids: number[];
  /** Offline whitelist classification; 'unknown' when token is not registered. */
  witness: ElementMapWitness;
}

export type ElementMapWitness =
  | {
      kind: 'sketch-geometry';
      geometry: number;
      /** Present for sketch vertex names like `g1v2`; absent for geometry-level names. */
      vertex?: number;
      /** Element-map side that produced the witness. */
      elementType: ElementType;
    }
  | { kind: 'opcode'; opcode: 'SKT' | 'XTR' | 'FLT' | 'FAC' }
  | { kind: 'unknown'; tokens: string[] };

export interface ElementMapTypeTable {
  children: ShapeMapChild[];
  /**
   * IndexedName positions: position 0 is FreeCAD's empty placeholder; Edge1
   * lives at `names[1]`, etc. Each slot may hold a chain of duplicate names.
   */
  names: ElementMapName[][];
}

export interface ShapeMap {
  index: number;
  id: number;
  types: Partial<Record<ElementType, ElementMapTypeTable>>;
}

export interface ShapeMapFile {
  version: 'v1';
  /** Root ElementMap id written before `PostfixCount`. */
  rootId: number;
  postfixes: string[];
  maps: ShapeMap[];
}

const OPCODE_WHITELIST = new Set(['SKT', 'XTR', 'FLT', 'FAC']);

function toText(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

/** Decode a `StringHasher.Table.txt` v1 stream. Pure over text. */
export function parseStringHasherTable(text: string): ElementMapParseResult<StringHasherTable> {
  try {
    const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
    let cursor = 0;
    while (cursor < lines.length && lines[cursor].trim() === '') cursor++;
    const header = lines[cursor++]?.trim().split(/\s+/);
    if (!header || header[0] !== 'StringTableStart') {
      return { status: 'unavailable', reason: 'malformed' };
    }
    if (header[1] !== 'v1') return { status: 'unavailable', reason: 'unsupported-version' };
    const count = Number(header[2]);
    if (!Number.isInteger(count) || count < 0) {
      return { status: 'unavailable', reason: 'malformed' };
    }

    const entries = new Map<number, StringHasherEntry>();
    let last: StringHasherEntry | undefined;
    let lastId = 0;

    const pushEntry = (entry: StringHasherEntry) => {
      entries.set(entry.id, entry);
      last = entry;
      lastId = entry.id;
    };

    // `Base::TextInputStream::operator>>` reads `<lineCount>:<lines>` where the
    // first line starts right after the colon and the final line ends at EOL.
    const decodeTextStream = (rest: string): string | undefined => {
      const colon = rest.indexOf(':');
      if (colon <= 0) return undefined;
      const countText = rest.slice(0, colon);
      if (!/^\d+$/.test(countText)) return undefined;
      const extraLines = Number(countText);
      const parts = [rest.slice(colon + 1)];
      for (let k = 0; k < extraLines; k++) {
        if (cursor >= lines.length) return undefined;
        parts.push(lines[cursor++]!);
      }
      return parts.join('\n');
    };

    for (let i = 0; i < count; i++) {
      while (cursor < lines.length && lines[cursor] === '') cursor++;
      if (cursor >= lines.length) return { status: 'unavailable', reason: 'malformed' };
      const line = lines[cursor++]!;
      const ws = line.search(/\s/);
      const head = ws < 0 ? line : line.slice(0, ws);
      const rest = ws < 0 ? '' : line.slice(ws + 1).trim();
      const tokens = head.split('.');
      if (tokens.length < 2 || !tokens[0] || !tokens[1]) {
        return { status: 'unavailable', reason: 'malformed' };
      }
      const rel = tokens[0]!.startsWith('-');
      const idText = rel ? tokens[0]!.slice(1) : tokens[0]!;
      const idDelta = Number.parseInt(idText, 16);
      const flag = Number.parseInt(tokens[1]!, 16);
      if (!Number.isFinite(idDelta) || !Number.isFinite(flag)) {
        return { status: 'unavailable', reason: 'malformed' };
      }
      const id = rel ? lastId + idDelta : idDelta;
      if (!Number.isInteger(id) || id <= 0) {
        return { status: 'unavailable', reason: 'malformed' };
      }

      const sids: number[] = [];
      let j = 2;
      if (rel && last) {
        for (; j < tokens.length && j - 2 < last.sids.length; j++) {
          const tok = tokens[j]!;
          const neg = tok.startsWith('-');
          const val = Number.parseInt(neg ? tok.slice(1) : tok, 16);
          if (!Number.isFinite(val)) return { status: 'unavailable', reason: 'malformed' };
          sids.push(last.sids[j - 2]! + (neg ? -val : val));
        }
      }
      for (; j < tokens.length; j++) {
        const n = Number.parseInt(tokens[j]!, 16);
        if (!Number.isFinite(n)) return { status: 'unavailable', reason: 'malformed' };
        sids.push(rel ? id - n : n);
      }

      const postfixed = (flag & 8) !== 0;
      const postfixEncoded = (flag & 4) !== 0;
      const indexed = (flag & 16) !== 0;
      const prefixIdFlag = (flag & 32) !== 0;
      const prefixIdIndex = (flag & 64) !== 0;
      const hashed = (flag & 2) !== 0;
      const binary = (flag & 1) !== 0;

      // TextOutputStream writes either plain strings or base64 (hashed/binary)
      // without embedded whitespace; `rest` contains the remainder of the line.
      const restTokens = rest === '' ? [] : rest.split(/\s+/);
      let rp = 0;
      let data = '';
      let postfix = '';
      let resolved = true;
      const referencedData = (sid: number): string | undefined => {
        const target = entries.get(sid);
        if (!target || !target.resolved) {
          resolved = false;
          return undefined;
        }
        return target.data;
      };

      if (!postfixed) {
        const content = decodeTextStream(rest);
        if (content === undefined) return { status: 'unavailable', reason: 'malformed' };
        if (hashed || binary) {
          try {
            data = Buffer.from(content, 'base64').toString('utf8');
          } catch {
            resolved = false;
          }
        } else {
          data = content;
        }
      } else {
        let offset = 0;
        if (postfixEncoded) {
          const ref = sids[0];
          if (ref === undefined) return { status: 'unavailable', reason: 'malformed' };
          postfix = referencedData(ref) ?? '';
          offset = 1;
        }
        if (indexed) {
          const ref = sids[offset];
          if (ref === undefined) return { status: 'unavailable', reason: 'malformed' };
          data = referencedData(ref) ?? '';
        } else if (prefixIdFlag || prefixIdIndex) {
          const ref = sids[offset];
          if (ref === undefined) return { status: 'unavailable', reason: 'malformed' };
          data = '#' + ref.toString(16);
          if (prefixIdIndex) data += ':';
        } else {
          if (rp >= restTokens.length) return { status: 'unavailable', reason: 'malformed' };
          data = restTokens[rp++]!;
        }
        if (!postfixEncoded) {
          if (rp >= restTokens.length) return { status: 'unavailable', reason: 'malformed' };
          postfix = restTokens[rp++]!;
        }
      }

      pushEntry({ id, flags: flag, sids, data, postfix, resolved });
    }

    // Validate every sid reference was defined by the stream.
    for (const entry of entries.values()) {
      for (const sid of entry.sids) {
        if (!entries.has(sid)) {
          return { status: 'unavailable', reason: 'missing-string-id' };
        }
      }
    }
    return { status: 'ok', value: { version: 'v1', entries } };
  } catch {
    return { status: 'unavailable', reason: 'malformed' };
  }
}

/**
 * Resolve a `#<id>[:index]` mapped-name prefix through the string table.
 * Returns undefined when the id is absent or not a valid `#` reference.
 */
export function resolveStringId(
  hasher: StringHasherTable | undefined,
  rawName: string,
): string | undefined {
  if (!hasher) return undefined;
  const m = /^#([0-9a-fA-F]+)(?::([0-9a-fA-F]+))?$/.exec(rawName);
  if (!m) return undefined;
  const id = Number.parseInt(m[1]!, 16);
  const index = m[2] === undefined ? 0 : Number.parseInt(m[2]!, 16);
  const entry = hasher.entries.get(id);
  if (!entry || !entry.resolved) return undefined;
  return entry.data + (index !== 0 ? index.toString() : '') + entry.postfix;
}

/**
 * Classify a MappedName using only registered FreeCAD tokens. Anything outside
 * the whitelist is reported as `unknown` with its raw token list; no guessed
 * semantic role is ever fabricated.
 */
export function classifyMappedName(
  rawName: string,
  postfix: string,
  elementType: ElementType,
): ElementMapWitness {
  const text = `${rawName}${postfix}`.replace(/^;/, '');
  const tokens = text
    .split(';')
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
  const sketchMatch = /^g(\d+)(?:v(\d+))?$/.exec(tokens[0] ?? '');
  if (sketchMatch && tokens.includes('SKT')) {
    const geometry = Number(sketchMatch[1]);
    const vertex = sketchMatch[2] === undefined ? undefined : Number(sketchMatch[2]);
    if (Number.isInteger(geometry) && geometry > 0) {
      return vertex !== undefined && Number.isInteger(vertex) && vertex > 0
        ? { kind: 'sketch-geometry', geometry, vertex, elementType }
        : { kind: 'sketch-geometry', geometry, elementType };
    }
  }
  for (const token of tokens) {
    if (OPCODE_WHITELIST.has(token)) {
      return { kind: 'opcode', opcode: token as 'SKT' | 'XTR' | 'FLT' | 'FAC' };
    }
  }
  return { kind: 'unknown', tokens };
}

/** Decode a `<Obj>.Shape.Map.txt` v1 stream. Pure over text. */
export function parseShapeMap(text: string): ElementMapParseResult<ShapeMapFile> {
  try {
    const tokens = text
      .replace(/^\uFEFF/, '')
      .split(/\s+/)
      .filter((t) => t.length > 0);
    let p = 0;
    const peek = () => tokens[p];
    const next = (): string | undefined => tokens[p++];
    const expect = (value: string): boolean => next() === value;
    const int = (value: string | undefined, base = 10): number | undefined => {
      if (value === undefined) return undefined;
      const n = /^-?[0-9a-fA-F]+$/.test(value) ? Number.parseInt(value, base) : NaN;
      return Number.isFinite(n) ? n : undefined;
    };

    if (peek() !== 'BeginElementMap') return { status: 'unavailable', reason: 'malformed' };
    next();
    const version = next();
    if (version !== 'v1') {
      if (version === undefined) return { status: 'unavailable', reason: 'malformed' };
      return { status: 'unavailable', reason: 'unsupported-version' };
    }
    const rootId = int(next());
    if (rootId === undefined) return { status: 'unavailable', reason: 'malformed' };
    if (!expect('PostfixCount')) return { status: 'unavailable', reason: 'malformed' };
    const postfixCount = int(next());
    if (postfixCount === undefined || postfixCount < 0) {
      return { status: 'unavailable', reason: 'malformed' };
    }
    const postfixes: string[] = [];
    for (let i = 0; i < postfixCount; i++) {
      const v = next();
      if (v === undefined) return { status: 'unavailable', reason: 'malformed' };
      postfixes.push(v);
    }
    if (!expect('MapCount')) return { status: 'unavailable', reason: 'malformed' };
    const mapCount = int(next());
    if (mapCount === undefined || mapCount <= 0) {
      return { status: 'unavailable', reason: 'malformed' };
    }
    const maps: ShapeMap[] = [];
    for (let m = 0; m < mapCount; m++) {
      if (!expect('ElementMap')) return { status: 'unavailable', reason: 'malformed' };
      const index = int(next());
      const mapId = int(next());
      const typeCount = int(next());
      if (index === undefined || mapId === undefined || typeCount === undefined || typeCount < 0) {
        return { status: 'unavailable', reason: 'malformed' };
      }
      const map: ShapeMap = { index, id: mapId, types: {} };
      for (let t = 0; t < typeCount; t++) {
        const typeName = next();
        if (typeName !== 'Edge' && typeName !== 'Face' && typeName !== 'Vertex') {
          return { status: 'unavailable', reason: 'malformed' };
        }
        if (!expect('ChildCount')) return { status: 'unavailable', reason: 'malformed' };
        const childCount = int(next());
        if (childCount === undefined || childCount < 0) {
          return { status: 'unavailable', reason: 'malformed' };
        }
        const children: ShapeMapChild[] = [];
        for (let c = 0; c < childCount; c++) {
          const cIndex = int(next());
          const offset = int(next());
          const count = int(next());
          const tag = int(next());
          const mapIndex = int(next());
          const postfix = next();
          const sidToken = next();
          if (
            cIndex === undefined ||
            offset === undefined ||
            count === undefined ||
            tag === undefined ||
            mapIndex === undefined ||
            postfix === undefined ||
            sidToken === undefined
          ) {
            return { status: 'unavailable', reason: 'malformed' };
          }
          const sids: number[] = [];
          if (sidToken !== '0') {
            const parts = sidToken.split('.');
            for (let k = 1; k < parts.length; k++) {
              const sid = Number.parseInt(parts[k]!, 10);
              if (!Number.isFinite(sid)) return { status: 'unavailable', reason: 'malformed' };
              sids.push(sid);
            }
          }
          children.push({ cIndex, offset, count, tag, mapIndex, postfix, sids });
        }
        if (!expect('NameCount')) return { status: 'unavailable', reason: 'malformed' };
        const nameCount = int(next());
        if (nameCount === undefined || nameCount < 0) {
          return { status: 'unavailable', reason: 'malformed' };
        }
        const names: ElementMapName[][] = [];
        for (let n = 0; n < nameCount; n++) {
          const slot: ElementMapName[] = [];
          while (true) {
            const tok = next();
            if (tok === undefined) return { status: 'unavailable', reason: 'malformed' };
            if (tok === '0') break;
            const parts = tok.split('.');
            if (parts.length < 2 || !parts[0]) {
              return { status: 'unavailable', reason: 'malformed' };
            }
            const marker = parts[0]![0];
            if (marker !== ':' && marker !== '$' && marker !== ';') {
              return { status: 'unavailable', reason: 'malformed' };
            }
            let rawName = '';
            let baseOffset = 1;
            let prefixId: number | undefined;
            if (marker === ':') {
              if (parts.length < 3) return { status: 'unavailable', reason: 'malformed' };
              const typeIdx = Number.parseInt(parts[0]!.slice(1), 16);
              const elemIdx = Number.parseInt(parts[1]!, 16);
              if (
                !Number.isFinite(typeIdx) ||
                typeIdx <= 0 ||
                typeIdx > postfixes.length ||
                !Number.isFinite(elemIdx) ||
                elemIdx < 0
              ) {
                return { status: 'unavailable', reason: 'malformed' };
              }
              rawName = postfixes[typeIdx - 1]! + elemIdx;
              baseOffset = 2;
            } else {
              rawName = parts[0]!.slice(1);
              if (marker === '$') {
                const m = /^#([0-9a-fA-F]+)/.exec(rawName);
                if (m) prefixId = Number.parseInt(m[1]!, 16);
              }
              baseOffset = 1;
            }
            const postfixToken = parts[baseOffset];
            if (postfixToken === undefined) {
              return { status: 'unavailable', reason: 'malformed' };
            }
            let postfix = '';
            if (postfixToken !== '0') {
              const pi = Number.parseInt(postfixToken, 16);
              if (!Number.isFinite(pi) || pi <= 0 || pi > postfixes.length) {
                return { status: 'unavailable', reason: 'malformed' };
              }
              postfix = postfixes[pi - 1]!;
            }
            const sids: number[] = [];
            if (prefixId !== undefined && prefixId !== 0) sids.push(prefixId);
            for (let k = baseOffset + 1; k < parts.length; k++) {
              const sid = Number.parseInt(parts[k]!, 16);
              if (!Number.isFinite(sid)) return { status: 'unavailable', reason: 'malformed' };
              sids.push(sid);
            }
            const witness = classifyMappedName(rawName, postfix, typeName);
            slot.push({
              mappedName: rawName + postfix,
              rawName,
              marker,
              postfix,
              prefixId,
              sids,
              witness,
            });
          }
          names.push(slot);
        }
        map.types[typeName] = { children, names };
      }
      if (!expect('EndMap')) return { status: 'unavailable', reason: 'malformed' };
      maps.push(map);
    }
    // FreeCAD may leave additional bytes after the last end marker; trailing
    // garbage is a corruption signal, so require the stream to be consumed.
    if (p !== tokens.length) return { status: 'unavailable', reason: 'malformed' };
    return { status: 'ok', value: { version: 'v1', rootId, postfixes, maps } };
  } catch {
    return { status: 'unavailable', reason: 'malformed' };
  }
}

export interface ParsedElementMapFiles {
  hasher: ElementMapParseResult<StringHasherTable>;
  shapeMap: ElementMapParseResult<ShapeMapFile>;
}

/** Read both persistent naming members for `objectName` from an `.FCStd` zip. */
export function readFcstdElementMap(
  zipBytes: Uint8Array,
  objectName: string,
): ParsedElementMapFiles {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(zipBytes);
  } catch {
    return {
      hasher: { status: 'unavailable', reason: 'malformed' },
      shapeMap: { status: 'unavailable', reason: 'malformed' },
    };
  }
  const hasherFile = files['StringHasher.Table.txt'];
  const mapFile = files[`${objectName}.Shape.Map.txt`];
  const hasher: ElementMapParseResult<StringHasherTable> = hasherFile
    ? parseStringHasherTable(toText(hasherFile))
    : { status: 'unavailable', reason: 'missing' };
  const shapeMap: ElementMapParseResult<ShapeMapFile> = mapFile
    ? parseShapeMap(toText(mapFile))
    : { status: 'unavailable', reason: 'missing' };
  return { hasher, shapeMap };
}

export interface ShadowEvidence {
  /** IndexedName part found at the end of the shadow (e.g. `Face1`). */
  sub?: string;
  /** Mapped-name part before the trailing `.Face1`/`.Edge1`/`.Vertex1`. */
  mappedPart: string;
  witness: ElementMapWitness | { kind: 'unknown'; tokens: string[] };
}

/**
 * Split a FreeCAD `<Sub shadow="..."/>` value into its trailing indexed name
 * and mapped-name evidence. Shadow strings look like
 * `;#d:1;:G;XTR;:H805:7,F.Face1`.
 */
export function parseShadowEvidence(shadow: string): ShadowEvidence {
  const dot = shadow.lastIndexOf('.');
  const suffix = dot >= 0 ? shadow.slice(dot + 1) : '';
  const subMatch = /^(Edge|Face|Vertex)(\d+)$/i.exec(suffix);
  const mappedPart = subMatch ? shadow.slice(0, dot) : shadow;
  const sub = subMatch ? suffix : undefined;
  const elementType: ElementType = subMatch
    ? ((subMatch[1]![0]!.toUpperCase() + subMatch[1]!.slice(1).toLowerCase()) as ElementType)
    : 'Edge';
  const raw = mappedPart.startsWith(';') ? mappedPart.slice(1) : mappedPart;
  const witness = classifyMappedName(raw, '', elementType);
  return { sub, mappedPart, witness };
}

export interface ElementMapRow {
  elementType: ElementType;
  /** 1-based IndexedName ordinal (Edge1 → 1). */
  ordinal: number;
  entry: ElementMapName;
  /** Resolved historical prefix when the name carries a `#<id>` prefix. */
  resolvedPrefix?: string;
}

/** Flatten indexed names (excluding slot 0) for one shape map. */
export function collectElementMapRows(
  file: ShapeMapFile,
  hasher?: StringHasherTable,
  mapIndex = 0,
): ElementMapRow[] {
  const map = file.maps[mapIndex];
  if (!map) return [];
  const rows: ElementMapRow[] = [];
  for (const elementType of ['Edge', 'Face', 'Vertex'] as const) {
    const table = map.types[elementType];
    if (!table) continue;
    for (let idx = 1; idx < table.names.length; idx++) {
      for (const entry of table.names[idx] ?? []) {
        const resolvedPrefix =
          entry.marker === '$' ? resolveStringId(hasher, entry.rawName) : undefined;
        rows.push({ elementType, ordinal: idx, entry, resolvedPrefix });
      }
    }
  }
  return rows;
}