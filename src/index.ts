/**
 * FCStd read layer (public surface, `@faicad/faijs/fcstd`).
 *
 * Unpacks an .FCStd container and parses `Document.xml` into the object graph,
 * plus the sketch/constraint/expression parse helpers built on top of it. This
 * is the reading half of FCStd support: consumers that inspect documents
 * (profiling, coverage reports, migration tooling) use this entry instead of
 * re-implementing the XML layout.
 *
 * The conversion pipeline (`./convert.js` → `.fai`) is deliberately NOT
 * re-exported here: it pulls the planegcs solver and the occt kernel, which are
 * development/peer dependencies, so importing it would drag a solver into every
 * consumer of the read layer. Conversion is exposed separately.
 */
export { unpackFcstd, memberText } from './unpack.js';
export type { FcstdArchive, FcstdMember, UnpackError, UnpackLimits } from './unpack.js';
export { FCSTD_UNPACK_LIMITS, readZipTotals } from './unpack.js';
export { parseDocumentXml } from './document.js';
export type { FcstdDocument, FcstdObject, FcstdProperty, ParseError } from './document.js';
export { parseSketchObject, parseGeometryList, parseConstraintList, CONSTRAINT_NAMES } from './sketch-parse.js';
export type { ConstraintType, GeoId, GeoRef, PointPos, SketchCon, SketchGeom, ParsedSketch, SketchGeomMeta, ParsedSketchGeom, ParsedSketchWithMeta } from './sketch-parse.js';
export { parseExpressionEngine } from './expressions.js';
export type { ExpressionBinding } from './expressions.js';
export {
  parseStringHasherTable,
  parseShapeMap,
  parseShadowEvidence,
  readFcstdElementMap,
  collectElementMapRows,
  classifyMappedName,
  resolveStringId,
} from './fcstd-element-map.js';
export type {
  ElementMapParseResult,
  StringHasherTable,
  StringHasherEntry,
  ShapeMapFile,
  ShapeMap,
  ElementMapName,
  ElementMapWitness,
  ElementMapRow,
  ShadowEvidence,
} from './fcstd-element-map.js';
// The `.fai` container layer is NOT re-exported here: it is faijs' own
// container format, owned by core (`@faicad/faijs/io/fai-zip`). This package
// only reads FCStd and converts it, so it depends on the container layer
// instead of hosting it.