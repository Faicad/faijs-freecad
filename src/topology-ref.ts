/**
 * Topological reference expressions (faijs 0.57.1+ entity API).
 *
 * Emitted code references topological sub-elements by *current-state selection*:
 * `cad.edges(base).nth(idx0, { kernel: 'occt' })` (0-based) on a shape snapshot.
 * faijs 0.57.1 requires the explicit OCCT kernel option for positional access
 * (`.nth()/.first()/.items()`).  The converter keeps the structured reference in
 * IR so codegen can retarget bases to the accumulated chain head and dependency
 * scanning can see the base variable, while rendering always produces the new
 * chain syntax.  Legacy `cad.edgeRef/faceRef/edgeN/...` constructors and
 * `cad.topo` are removed in faijs 0.57 and must never be emitted; geometric
 * sub-Shape constructors moved to `occt.edgeN/faceN/vertexN` in 0.57.1.
 */

export type TopoEntityKind = 'face' | 'edge' | 'vertex';

export interface TopoRefExpr {
  readonly __topoRef: true;
  readonly kind: TopoEntityKind;
  /** Base shape variable the selection is evaluated on. */
  readonly baseVar: string;
  /** 1-based topological ordinal (FreeCAD `EdgeN`/`FaceN`/`VertexN` numbering). */
  readonly ordinal: number;
  /**
   * Whether codegen may retarget this reference (together with the consumer's
   * shape input) to the accumulated Body chain head. Proven direct-import /
   * parametric-witness ordinals are anchored to the saved base shape and stay
   * `false`; fallback edge-remap selections are `true`.
   */
  readonly retargetable: boolean;
}

const SELECTION_METHOD: Record<TopoEntityKind, 'faces' | 'edges' | 'vertices'> = {
  face: 'faces',
  edge: 'edges',
  vertex: 'vertices',
};

const QUERY_TO_KIND: Record<string, TopoEntityKind> = {
  faces: 'face',
  edges: 'edge',
  vertices: 'vertex',
};

export function isTopoEntityKind(v: unknown): v is TopoEntityKind {
  return v === 'face' || v === 'edge' || v === 'vertex';
}

export function selectionQueryKind(name: string): TopoEntityKind | undefined {
  return QUERY_TO_KIND[name];
}

export function topoRef(
  kind: TopoEntityKind,
  baseVar: string,
  ordinal: number,
  retargetable: boolean,
): TopoRefExpr {
  return { __topoRef: true, kind, baseVar, ordinal, retargetable };
}

export function isTopoRefExpr(v: unknown): v is TopoRefExpr {
  if (!v || typeof v !== 'object') return false;
  const r = v as Partial<TopoRefExpr>;
  return r.__topoRef === true
    && isTopoEntityKind(r.kind)
    && typeof r.baseVar === 'string' && r.baseVar.length > 0
    && typeof r.ordinal === 'number' && Number.isInteger(r.ordinal) && r.ordinal >= 1
    && typeof r.retargetable === 'boolean';
}

/** faijs 0.57.1：`.nth()/.first()/.items()` 必须显式声明内核（OCCT）。 */
export const OCCT_KERNEL_OPTION = "{ kernel: 'occt' }";

/** Render a topological reference as the faijs 0.57.1 selection-chain expression. */
export function renderTopoRef(ref: TopoRefExpr): string {
  return `cad.${SELECTION_METHOD[ref.kind]}(${ref.baseVar}).nth(${ref.ordinal - 1}, ${OCCT_KERNEL_OPTION})`;
}

/** Render `cad.<query>(<base>).nth(<ordinal0>, { kernel: 'occt' })` from raw parts (0-based index). */
export function renderTopoSelection(kind: TopoEntityKind, baseVar: string, ordinal0: number): string {
  return `cad.${SELECTION_METHOD[kind]}(${baseVar}).nth(${ordinal0}, ${OCCT_KERNEL_OPTION})`;
}

export interface ParsedTopoRefText {
  kind: TopoEntityKind;
  baseVar: string;
  /** 1-based ordinal converted from `.nth(idx0)`. */
  ordinal: number;
}

const TOPO_REF_TEXT_RE =
  /^cad\.(faces|edges|vertices)\(\s*([A-Za-z_$][\w$]*)\s*\)\.nth\(\s*(\d+)\s*,\s*\{\s*kernel\s*:\s*['"]occt['"]\s*\}\s*\)$/;

/**
 * Parse the subset of faijs 0.57.1 topology syntax emitted by this converter:
 * `cad.edges(<base>).nth(<idx0>, { kernel: 'occt' })` (also faces/vertices).
 * Returns undefined for any other expression (including old no-option nth
 * chains and legacy `cad.edgeRef`/`cad.edgeN` calls).
 */
export function parseTopoRefText(text: string): ParsedTopoRefText | undefined {
  const m = TOPO_REF_TEXT_RE.exec(text.trim());
  if (!m) return undefined;
  const kind = QUERY_TO_KIND[m[1]!]!;
  const ordinal0 = Number(m[3]);
  if (!Number.isInteger(ordinal0) || ordinal0 < 0) return undefined;
  return { kind, baseVar: m[2]!, ordinal: ordinal0 + 1 };
}

/** Legacy topology constructors removed in faijs 0.57. */
export const LEGACY_TOPOLOGY_CALLEES = new Set(['edgeRef', 'faceRef', 'topo']);

/**
 * Geometry sub-shape constructors. faijs 0.57.1 moved them from `cad.*` to
 * `occt.*`; they are geometric Shapes and remain invalid in topology slots.
 */
export const GEOMETRIC_SUBSHAPE_CALLEES = new Set(['edgeN', 'faceN', 'vertexN']);

const LEGACY_OR_GEOM_SUBSHAPE_TEXT_RE = /\bcad\.(edgeRef|faceRef|topo|edgeN|faceN|vertexN)\s*\(/;
const GEOMETRIC_SUBSHAPE_TEXT_RE = /\bocct\.(edgeN|faceN|vertexN)\s*\(/;
const OCCT_ONLY_SELECTOR_TYPE_RE = /%(?:BEZIER|BSPLINE|REVOLUTION|EXTRUSION|OFFSET|OTHER|CIRCLE|ELLIPSE|HYPERBOLA|PARABOLA)\b/i;

/** True when a selector string uses OCCT-only surface/curve type atoms. */
export function selectorNeedsOcctKernel(selector: string): boolean {
  return OCCT_ONLY_SELECTOR_TYPE_RE.test(selector);
}

/** True for a string expression calling a removed legacy topology API. */
export function hasForbiddenTopologySlotCallText(text: string): boolean {
  return LEGACY_OR_GEOM_SUBSHAPE_TEXT_RE.test(text);
}

/**
 * Validate a topology slot value (edges / openFaces / upTo / boundary).
 * Allowed: TopoRefExpr, non-empty selector string, or arrays thereof.
 * Anything else — especially geometry sub-shape expressions
 * (`cad.edgeN/faceN/vertexN(...)`) or a bare shape — is rejected with a
 * fail-closed reason. The new faijs runtime rejects those values too, so they
 * must never reach emitted code.
 */
export function topologySlotError(
  value: unknown,
  allowed: TopoEntityKind | readonly TopoEntityKind[],
  slot: string,
): string | undefined {
  const allowedKinds = typeof allowed === 'string' ? [allowed] : allowed;
  const check = (v: unknown): string | undefined => {
    if (v === undefined || v === null) return `topology-slot-empty:${slot}`;
    if (Array.isArray(v)) {
      if (v.length === 0) return `topology-slot-empty:${slot}`;
      for (const item of v) {
        const err = check(item);
        if (err) return err;
      }
      return undefined;
    }
    if (typeof v === 'string') {
      if (v.trim().length === 0) return `topology-slot-empty:${slot}`;
      if (GEOMETRIC_SUBSHAPE_TEXT_RE.test(v)) return `topology-slot-geometric-shape:${slot}`;
      if (hasForbiddenTopologySlotCallText(v)) return `topology-slot-legacy-api:${slot}`;
      return undefined;
    }
    if (isTopoRefExpr(v)) {
      if (!allowedKinds.includes(v.kind)) return `topology-slot-kind-mismatch:${slot}:${v.kind}`;
      return undefined;
    }
    if (v && typeof v === 'object' && typeof (v as { __jsExpr?: unknown }).__jsExpr === 'string') {
      const text = (v as { __jsExpr: string }).__jsExpr;
      if (GEOMETRIC_SUBSHAPE_TEXT_RE.test(text)) return `topology-slot-geometric-shape:${slot}`;
      if (hasForbiddenTopologySlotCallText(text)) return `topology-slot-legacy-api:${slot}`;
      return `topology-slot-non-entity:${slot}`;
    }
    return `topology-slot-non-entity:${slot}`;
  };
  return check(value);
}

/** Collect every TopoRefExpr reachable under a value (does not descend into strings). */
export function collectTopoRefs(value: unknown, out: TopoRefExpr[] = []): TopoRefExpr[] {
  if (isTopoRefExpr(value)) {
    out.push(value);
    return out;
  }
  if (Array.isArray(value)) {
    for (const v of value) collectTopoRefs(v, out);
    return out;
  }
  if (value && typeof value === 'object') {
    for (const v of Object.values(value as Record<string, unknown>)) collectTopoRefs(v, out);
  }
  return out;
}

/** Return a copy of `value` with every nested TopoRefExpr base rewritten to `newBase`. */
export function rewriteTopoRefBases<T>(value: T, newBase: string): T {
  return mapTopoRefBases(value, () => newBase);
}

/** Return a copy of `value` with every nested TopoRefExpr base mapped through `mapper`. */
export function mapTopoRefBases<T>(value: T, mapper: (baseVar: string) => string): T {
  if (isTopoRefExpr(value)) {
    const mapped = mapper(value.baseVar);
    return (mapped === value.baseVar ? value : { ...value, baseVar: mapped }) as unknown as T;
  }
  if (Array.isArray(value)) return value.map((v) => mapTopoRefBases(v, mapper)) as unknown as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = mapTopoRefBases(v, mapper);
    }
    return out as T;
  }
  return value;
}
