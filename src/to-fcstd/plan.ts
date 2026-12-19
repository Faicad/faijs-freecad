/**
 * 规划器：静态映射表。把 faijs 语句 + 转换期事实 → FCStd 节点（IR）。
 *
 * 铁律：每条语句的发射类型由 callee 与实参形态**静态**决定；未登记 op / 不可表达
 * 的形态 → 显式 gap（默认拒绝发货），--allow-frozen 时降级为 Part::Feature + BREP 缓存。
 */
import {
  toFreeCadConstraints,
  toFreeCadGeoms,
  type FcstdSketchCon,
  type FcstdSketchGeom,
  type ProjectedConstraints,
  type SketchConstraint,
  type SketchGeom,
} from '@faicad/faijs/sketch';
import { contourAnglesToRadians } from '@faicad/faijs/api/profile';
import { angleSlotToDegrees } from '@faicad/faijs/units';
import {
  FcGapError,
  IDENTITY_PLACEMENT,
  type FcGap,
  type FcLedger,
  type FcLedgerEntry,
  type FcModel,
  type FcNode,
  type FcPlacement,
  type FcProp,
  type Vec3,
} from './ir.js';
import type { FrontendLine, FrontendResult } from './frontend.js';
import { isHostRef } from './frontend.js';
import type { RehearsalFacts } from './rehearse.js';
import { fprops, isFreeCadConstraintType } from './xml.js';

export interface PlanOptions {
  /** 未映射/不可表达 op 是否允许降级为 frozen Part::Feature（D1：默认严格 false）。 */
  allowFrozen?: boolean;
}

/** 建模语句的已知 op（用于账本/非建模分类，未列出的 callee 一律 gap）。 */
const MODELING_CALLEES = new Set([
  'box', 'cylinder', 'cone', 'sphere', 'wedge', 'torus',
  'union', 'subtract', 'intersect', 'boolean',
  'compound', 'createSketch', 'sketch', 'sketchOnPlane', 'profile',
  'extrude', 'revolve', 'sweep', 'loft',
  'fillet', 'chamfer', 'shell', 'hole', 'pocket', 'drill', 'punchHole',
  'translate', 'rotate', 'rotate_euler', 'place', 'scale', 'scale3d', 'mirror', 'alignTo', 'applyMatrix', 'pattern',
  'beginSketch', 'rect', 'circle', 'build', 'line', 'polyline', 'arc', 'close', 'moveTo', 'lineTo', 'roundedRect', 'polygon', 'slot', 'trapezoid', 'ellipse', 'bspline', 'point',
  'group', 'assembly', 'do_assemble', 'text', 'svgExtrude', 'screw',
]);

/** 查询/非建模 op：不产生 FC 对象，也不进 gap（结果只能被转换期求值使用）。 */
const NON_MODELING_CALLEES = new Set([
  'bboxMin', 'bboxMax', 'bboxCenter', 'bboxSize', 'boundingBox', 'bbox',
  'volume', 'area', 'centerOfMass', 'faceNormal', 'faceNormalAt', 'faceAt', 'edgeAt',
  'section', 'sections', 'compareSections', 'isSolid', 'isValid', 'count', 'findFaces', 'findEdges',
  'getAppearance', 'toMesh', 'triangles',
]);

const RECEIVER_QUERY_METHODS = new Set([
  'bboxMin', 'bboxMax', 'bboxCenter', 'bboxSize', 'boundingBox', 'bbox',
  'volume', 'area', 'centerOfMass', 'faceNormal', 'faceNormalAt', 'faceAt', 'edgeAt',
  'section', 'sections', 'compareSections', 'isSolid', 'isValid', 'getAppearance',
]);

interface ShapeRef { $shape: string }
function isShapeRef(v: unknown): v is ShapeRef {
  return !!v && typeof v === 'object' && '$shape' in (v as object) && typeof (v as ShapeRef).$shape === 'string';
}

type ResolveResult = { ok: true; value: unknown } | { ok: false; reason: string };

class LineFail extends Error {
  constructor(public readonly reason: string) {
    super(reason);
  }
}

function fail(reason: string): never {
  throw new LineFail(reason);
}

function resolveRaw(raw: unknown, params: Record<string, unknown>): ResolveResult {
  if (isHostRef(raw)) {
    const name = raw.name ?? '';
    if (raw.kind === 'var-ref' || raw.kind === 'param-ref') {
      if (name in params) return { ok: true, value: params[name] };
      return { ok: false, reason: `unresolved-ref:${name}` };
    }
    return { ok: false, reason: `unsupported-arg-ref:${raw.kind}` };
  }
  if (Array.isArray(raw)) {
    const out: unknown[] = [];
    for (let i = 0; i < raw.length; i++) {
      const r = resolveRaw(raw[i], params);
      if (!r.ok) return { ok: false, reason: `${r.reason}[${i}]` };
      out.push(r.value);
    }
    return { ok: true, value: out };
  }
  if (raw && typeof raw === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      const r = resolveRaw(v, params);
      if (!r.ok) return { ok: false, reason: `${r.reason}.${k}` };
      out[k] = r.value;
    }
    return { ok: true, value: out };
  }
  return { ok: true, value: raw };
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v) && !isShapeRef(v);
}

function isVec3(v: unknown): v is Vec3 {
  return Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n));
}

function num(v: unknown, what: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) fail(`expected-number:${what}`);
  return v;
}

function vec3(v: unknown, what: string): Vec3 {
  if (!isVec3(v)) fail(`expected-vec3:${what}`);
  return [v[0], v[1], v[2]];
}

function shapeRef(v: unknown, what: string): string {
  if (!isShapeRef(v)) fail(`expected-shape-ref:${what}`);
  return v.$shape;
}

function norm(v: Vec3): Vec3 {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (len < 1e-15) fail('zero-vector');
  return [v[0] / len, v[1] / len, v[2] / len];
}
function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

/** 旋转矩阵（列向量为局部 x/y/z 在世界系的方向）→ 四元数。 */
function quatFromBasis(x: Vec3, y: Vec3, z: Vec3): { q0: number; q1: number; q2: number; q3: number } {
  const m00 = x[0], m10 = x[1], m20 = x[2];
  const m01 = y[0], m11 = y[1], m21 = y[2];
  const m02 = z[0], m12 = z[1], m22 = z[2];
  const tr = m00 + m11 + m22;
  let q0: number, q1: number, q2: number, q3: number;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1) * 2;
    q3 = 0.25 * s;
    q0 = (m21 - m12) / s;
    q1 = (m02 - m20) / s;
    q2 = (m10 - m01) / s;
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
    q3 = (m21 - m12) / s;
    q0 = 0.25 * s;
    q1 = (m01 + m10) / s;
    q2 = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
    q3 = (m02 - m20) / s;
    q0 = (m01 + m10) / s;
    q1 = 0.25 * s;
    q2 = (m12 + m21) / s;
  } else {
    const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
    q3 = (m10 - m01) / s;
    q0 = (m02 + m20) / s;
    q1 = (m12 + m21) / s;
    q2 = 0.25 * s;
  }
  return { q0, q1, q2, q3 };
}

/** 与 faijs `geometry2d/bridge/plane.ts` 的 NAMED_PLANES 同口径（xDir=xAxis, zDir=normal）。 */
const NAMED_PLANES: Record<string, { xAxis: Vec3; normal: Vec3 }> = {
  XY: { xAxis: [1, 0, 0], normal: [0, 0, 1] },
  YZ: { xAxis: [0, 1, 0], normal: [1, 0, 0] },
  ZX: { xAxis: [0, 0, 1], normal: [0, 1, 0] },
  XZ: { xAxis: [1, 0, 0], normal: [0, -1, 0] },
  YX: { xAxis: [0, 1, 0], normal: [0, 0, -1] },
  ZY: { xAxis: [0, 0, 1], normal: [-1, 0, 0] },
  front: { xAxis: [1, 0, 0], normal: [0, 0, 1] },
  back: { xAxis: [-1, 0, 0], normal: [0, 0, -1] },
  left: { xAxis: [0, 0, 1], normal: [-1, 0, 0] },
  right: { xAxis: [0, 0, -1], normal: [1, 0, 0] },
  top: { xAxis: [1, 0, 0], normal: [0, 1, 0] },
  bottom: { xAxis: [1, 0, 0], normal: [0, -1, 0] },
};

function frameToPlacement(origin: Vec3, normalRaw: Vec3, xAxisRaw: Vec3): FcPlacement {
  const n = norm(normalRaw);
  const x0 = norm(xAxisRaw);
  const dot = n[0] * x0[0] + n[1] * x0[1] + n[2] * x0[2];
  if (Math.abs(dot) > 1e-6) fail('plane-normal-parallel-xAxis');
  const y = norm(cross(n, x0));
  const x = norm(cross(y, n));
  const q = quatFromBasis(x, y, n);
  return { px: origin[0], py: origin[1], pz: origin[2], ...q };
}

/** PlaneSpec（裸名字符串 / {name|plane, origin?, offset?} / {origin, normal, xAxis}）→ Placement。 */
function placementFromFrames(plane: unknown): FcPlacement {
  if (plane === undefined || plane === null || plane === 'XY') return IDENTITY_PLACEMENT;
  if (typeof plane === 'string') {
    const named = NAMED_PLANES[plane];
    if (!named) fail(`unsupported-plane-name:${plane}`);
    return frameToPlacement([0, 0, 0], named.normal, named.xAxis);
  }
  if (!isPlainObject(plane)) fail('invalid-plane');
  const nameRaw = plane.name ?? plane.plane;
  if (nameRaw !== undefined) {
    if (typeof nameRaw !== 'string') fail('invalid-plane-name');
    const named = NAMED_PLANES[nameRaw];
    if (!named) fail(`unsupported-plane-name:${nameRaw}`);
    if (plane.normal !== undefined) fail('plane-spec-conflict-name-and-normal');
    const base = plane.origin === undefined ? ([0, 0, 0] as Vec3) : vec3(plane.origin, 'plane.origin');
    const offset = plane.offset === undefined ? 0 : num(plane.offset, 'plane.offset');
    const n = norm(named.normal);
    const origin: Vec3 = [base[0] + offset * n[0], base[1] + offset * n[1], base[2] + offset * n[2]];
    return frameToPlacement(origin, named.normal, named.xAxis);
  }
  const origin = plane.origin === undefined ? ([0, 0, 0] as Vec3) : vec3(plane.origin, 'plane.origin');
  if (plane.normal === undefined) fail('plane-missing-normal');
  const normal = vec3(plane.normal, 'plane.normal');
  const xAxisRaw = plane.xAxis;
  if (xAxisRaw === undefined) fail('plane-missing-xAxis');
  const xAxis = vec3(xAxisRaw, 'plane.xAxis');
  return frameToPlacement(origin, normal, xAxis);
}

/** 2D 轮廓段（faijs ProfileLoop segments）→ canonical sketch geoms（弧度）。 */
function contoursToCanonicalGeoms(contoursRaw: unknown): SketchGeom[] {
  if (!Array.isArray(contoursRaw)) fail('contours-missing-array');
  // 一层嵌套数组压平（与 faijs flattenContours 一致）
  const loops: unknown[] = [];
  for (const c of contoursRaw) {
    if (Array.isArray(c)) loops.push(...c);
    else loops.push(c);
  }
  let cloned: unknown;
  try {
    cloned = JSON.parse(JSON.stringify(loops));
  } catch {
    fail('contours-not-serializable');
  }
  try {
    contourAnglesToRadians(cloned);
  } catch (e) {
    fail(`contours-angle-normalize-failed:${e instanceof Error ? e.message : String(e)}`);
  }
  const geoms: SketchGeom[] = [];
  const TAU = 2 * Math.PI;
  const pushArcOrCircle = (cx: number, cy: number, radius: number, aStart: number, aEnd: number, ccw: boolean) => {
    if (!(radius > 0)) fail('contour-arc-nonpositive-radius');
    // FreeCAD arc 从 a0 逆时针到 a1；CW 弧交换端点。
    const a0raw = ccw ? aStart : aEnd;
    const a1raw = ccw ? aEnd : aStart;
    const a0 = a0raw;
    let a1 = a1raw;
    while (a1 <= a0 + 1e-12) a1 += TAU;
    const sweep = a1 - a0;
    if (sweep >= TAU - 1e-9) {
      geoms.push({ kind: 'circle', cx, cy, r: radius });
    } else {
      geoms.push({ kind: 'arc', cx, cy, r: radius, a0, a1 });
    }
  };
  for (let li = 0; li < loops.length; li++) {
    const loop = loops[li];
    if (!isPlainObject(loop) || !Array.isArray(loop.segments)) fail(`contours-loop-${li}-missing-segments`);
    for (const segRaw of loop.segments as unknown[]) {
      if (!isPlainObject(segRaw)) fail(`contours-loop-${li}-invalid-segment`);
      const seg = segRaw as Record<string, unknown>;
      const kind = seg.kind;
      if (kind === 'line') {
        geoms.push({
          kind: 'line',
          x1: num(seg.x1, 'line.x1'), y1: num(seg.y1, 'line.y1'),
          x2: num(seg.x2, 'line.x2'), y2: num(seg.y2, 'line.y2'),
        });
      } else if (kind === 'centerAngleArc') {
        const cx = num(seg.cx, 'arc.cx'), cy = num(seg.cy, 'arc.cy');
        const radius = num(seg.radius, 'arc.radius');
        const a0 = num(seg.startAngle, 'arc.startAngle'), a1 = num(seg.endAngle, 'arc.endAngle');
        pushArcOrCircle(cx, cy, radius, a0, a1, seg.ccw !== false);
      } else if (kind === 'centerStartEndArc') {
        const cx = num(seg.cx, 'arc.cx'), cy = num(seg.cy, 'arc.cy');
        const x1 = num(seg.x1, 'arc.x1'), y1 = num(seg.y1, 'arc.y1');
        const x2 = num(seg.x2, 'arc.x2'), y2 = num(seg.y2, 'arc.y2');
        const radius = Math.hypot(x1 - cx, y1 - cy);
        if (!(radius > 0)) fail('contour-arc-zero-radius');
        const aStart = Math.atan2(y1 - cy, x1 - cx);
        const aEnd = Math.atan2(y2 - cy, x2 - cx);
        const samePoint = Math.hypot(x2 - x1, y2 - y1) <= 1e-9 * Math.max(1, radius);
        if (samePoint) {
          geoms.push({ kind: 'circle', cx, cy, r: radius });
        } else {
          pushArcOrCircle(cx, cy, radius, aStart, aEnd, seg.ccw !== false);
        }
      } else if (kind === 'centerSweepArc') {
        const cx = num(seg.cx, 'arc.cx'), cy = num(seg.cy, 'arc.cy');
        const radius = num(seg.radius, 'arc.radius');
        const a0 = num(seg.startAngle, 'arc.startAngle');
        const sweep = num(seg.sweepAngle, 'arc.sweepAngle');
        const ccw = seg.ccw !== false;
        pushArcOrCircle(cx, cy, radius, a0, ccw ? a0 + sweep : a0 - sweep, ccw);
      } else if (kind === 'circle') {
        geoms.push({
          kind: 'circle',
          cx: num(seg.cx, 'circle.cx'), cy: num(seg.cy, 'circle.cy'),
          r: num(seg.radius ?? seg.r, 'circle.radius'),
        });
      } else {
        fail(`contour-seg-unsupported:${String(kind)}`);
      }
    }
  }
  if (geoms.length === 0) fail('contours-empty');
  return geoms;
}

function placementFromPnt(pnt: unknown): FcPlacement {
  if (pnt === undefined) return IDENTITY_PLACEMENT;
  const p = vec3(pnt, 'pnt');
  return { ...IDENTITY_PLACEMENT, px: p[0], py: p[1], pz: p[2] };
}

/** 脚本面角度（度）→ canonical 弧度（与 faijs createSketch 入口的 anglesToRadians 对齐）。 */
function degToRad(when: boolean, v: unknown): unknown {
  return when && typeof v === 'number' ? (v * Math.PI) / 180 : v;
}

function scriptFaceSketchToCanonical(geomsRaw: unknown, constraintsRaw: unknown): { geoms: SketchGeom[]; constraints: SketchConstraint[] } {
  if (!Array.isArray(geomsRaw)) fail('createSketch-missing-geoms');
  const geoms = geomsRaw.map((g) => {
    if (!isPlainObject(g)) fail('createSketch-invalid-geom');
    const kind = g.kind;
    const out: Record<string, unknown> = { ...g };
    if (kind === 'arc') {
      out.a0 = degToRad(true, g.a0);
      out.a1 = degToRad(true, g.a1);
    } else if (kind === 'ellipse') {
      out.angle = degToRad(true, g.angle);
      out.a0 = degToRad(true, g.a0);
      out.a1 = degToRad(true, g.a1);
    }
    return out;
  });
  if (constraintsRaw !== undefined && !Array.isArray(constraintsRaw)) fail('createSketch-invalid-constraints');
  const constraints = ((constraintsRaw ?? []) as unknown[]).map((c) => {
    if (!isPlainObject(c)) fail('createSketch-invalid-constraint');
    const out: Record<string, unknown> = { ...c };
    if (c.kind === 'angle' || c.kind === 'arcAngle') out.value = degToRad(true, c.value);
    return out;
  });
  return { geoms: geoms as unknown as SketchGeom[], constraints: constraints as unknown as SketchConstraint[] };
}

export interface PlanContext {
  frontend: FrontendResult;
  facts: RehearsalFacts;
  options: PlanOptions;
}

/** 执行映射，返回 FcModel；存在未消解 gap 时抛出 FcGapError（带账本）。 */
export function planFcstd(ctx: PlanContext): FcModel {
  const { frontend, facts, options } = ctx;
  const nodes: FcNode[] = [];
  const usedNames = new Set<string>();
  const varToNode = new Map<string, string>();
  const entries: FcLedgerEntry[] = [];
  const gaps: FcGap[] = [];
  const keepSet = new Set(frontend.keep);
  const allowFrozen = options.allowFrozen === true;

  const allocName = (want: string): string => {
    let base = want.replace(/[^A-Za-z0-9_]/g, '_');
    if (!base || /^[0-9]/.test(base)) base = `Obj_${base}`;
    let name = base;
    let i = 2;
    while (usedNames.has(name)) name = `${base}_${i++}`;
    usedNames.add(name);
    return name;
  };

  const cacheBrep = (varName: string): string | undefined => facts.shapes.get(varName)?.brep;

  const resolveLine = (line: FrontendLine): { positional: unknown[]; named: Record<string, unknown> } => {
    // 形状变量在 resolver 里通过 name 判定
    const resolveOne = (raw: unknown): ResolveResult => {
      if (isHostRef(raw)) {
        const name = raw.name ?? '';
        if ((raw.kind === 'var-ref' || raw.kind === 'param-ref') && varToNode.has(name)) {
          return { ok: true, value: { $shape: varToNode.get(name)! } };
        }
      }
      if (Array.isArray(raw)) {
        const out: unknown[] = [];
        for (let i = 0; i < raw.length; i++) {
          const r = resolveOne(raw[i]);
          if (!r.ok) return { ok: false, reason: `${r.reason}[${i}]` };
          out.push(r.value);
        }
        return { ok: true, value: out };
      }
      if (raw && typeof raw === 'object' && !isShapeRef(raw) && !isHostRef(raw)) {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
          const r = resolveOne(v);
          if (!r.ok) return { ok: false, reason: `${r.reason}.${k}` };
          out[k] = r.value;
        }
        return { ok: true, value: out };
      }
      return resolveRaw(raw, frontend.paramValues);
    };
    const positional: unknown[] = [];
    for (let i = 0; i < line.positional.length; i++) {
      const r = resolveOne(line.positional[i]);
      if (!r.ok) fail(r.reason);
      positional.push(r.value);
    }
    const named: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(line.args)) {
      const r = resolveOne(v);
      if (!r.ok) fail(`${r.reason}.${k}`);
      named[k] = r.value;
    }
    return { positional, named };
  };

  const optionsFrom = (positional: unknown[], start: number, named: Record<string, unknown>): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (let i = start; i < positional.length; i++) {
      if (isPlainObject(positional[i])) Object.assign(out, positional[i] as Record<string, unknown>);
    }
    Object.assign(out, named);
    return out;
  };

  const pushNode = (node: FcNode) => {
    nodes.push(node);
    if (node.outputVar) varToNode.set(node.outputVar, node.name);
  };

  const singleOut = (line: FrontendLine): string => {
    if (line.outputs.length !== 1) fail(`expected-single-output:${line.outputs.length}`);
    return line.outputs[0]!;
  };

  const baseProps = (name: string, placement: FcPlacement = IDENTITY_PLACEMENT): Map<string, FcProp> => {
    const p = new Map<string, FcProp>();
    p.set('Label', fprops.string(name));
    p.set('Placement', fprops.placement(placement));
    return p;
  };

  const attachShapeCache = (props: Map<string, FcProp>, varName: string, nodeName: string) => {
    const brep = cacheBrep(varName);
    if (brep) props.set('Shape', fprops.partShape(`${nodeName}.Shape.brp`));
  };

  const emitPrimitive = (line: FrontendLine, type: string, varName: string, dims: [string, number][], opts: Record<string, unknown>) => {
    const name = allocName(varName);
    const props = baseProps(name, placementFromPnt(opts.pnt));
    for (const [k, v] of dims) props.set(k, fprops.length(v));
    attachShapeCache(props, varName, name);
    pushNode({ name, type, statementId: line.id, fidelity: 'native', props, outputVar: varName, brep: cacheBrep(varName) });
  };

  const emitBinaryChain = (line: FrontendLine, varName: string, args: unknown[], type: 'Part::Fuse' | 'Part::Cut' | 'Part::Common') => {
    const refs = args.map((a) => shapeRef(a, 'operand'));
    if (refs.length < 2) fail('boolean-needs-two-operands');
    if (type === 'Part::Cut' && refs.length > 2) fail('variadic-subtract-unsupported');
    const name = allocName(varName);
    const props = baseProps(name);
    if (refs.length === 2) {
      props.set('Base', fprops.link(refs[0]!));
      props.set('Tool', fprops.link(refs[1]!));
    } else {
      // 多操作数 union/intersect：单节点 MultiFuse/MultiCommon（避免无 Shape 缓存的中间节点）
      props.delete('Base');
      props.delete('Tool');
      props.set('Shapes', fprops.linkList(refs));
    }
    props.set('Refine', fprops.bool(true));
    attachShapeCache(props, varName, name);
    const fcType = type === 'Part::Fuse' && refs.length > 2
      ? 'Part::MultiFuse'
      : type === 'Part::Common' && refs.length > 2
        ? 'Part::MultiCommon'
        : type;
    pushNode({ name, type: fcType, statementId: line.id, fidelity: 'native', props, outputVar: varName, brep: cacheBrep(varName) });
  };

  /** 轮廓草图（sketchOnPlane / profile）→ Sketcher::SketchObject（无约束，几何端点闭合）。 */
  const emitContourSketch = (line: FrontendLine, varName: string, cfg: Record<string, unknown>, placement: FcPlacement) => {
    const contours = cfg.contours ?? cfg.contour;
    if (contours === undefined) fail('contours-missing');
    const canonGeoms = contoursToCanonicalGeoms(contours);
    let fcGeoms: FcstdSketchGeom[];
    try {
      fcGeoms = toFreeCadGeoms(canonGeoms);
    } catch (e) {
      fail(`sketch-projection-failed:${e instanceof Error ? e.message : String(e)}`);
    }
    for (const g of fcGeoms) {
      if (!['point', 'line', 'circle', 'arc', 'ellipse', 'bspline'].includes(g.kind)) fail(`unsupported-sketch-geom:${g.kind}`);
    }
    const name = allocName(varName);
    const props = baseProps(name, placement);
    props.set('Geometry', fprops.geometryList(fcGeoms));
    props.set('Constraints', fprops.constraintList([]));
    attachShapeCache(props, varName, name);
    pushNode({ name, type: 'Sketcher::SketchObject', statementId: line.id, fidelity: 'native', props, outputVar: varName, brep: cacheBrep(varName) });
  };

  for (const line of frontend.lines) {
    const outVar = line.outputs.length === 1 ? line.outputs[0]! : undefined;
    const callee = line.callee;
    try {
      // 链式接收者（expandChains 展开出的 `__cN.method(...)`）
      if (line.receiver) {
        if (RECEIVER_QUERY_METHODS.has(callee)) {
          entries.push({ statementId: line.id, callee, outputs: line.outputs, disposition: 'non-modeling', objects: [] });
          continue;
        }
        fail(`receiver-method-unmapped:${callee}`);
      }
      if (NON_MODELING_CALLEES.has(callee)) {
        entries.push({ statementId: line.id, callee, outputs: line.outputs, disposition: 'non-modeling', objects: [] });
        continue;
      }

      const { positional, named } = resolveLine(line);

      switch (callee) {
        case 'box': {
          const w = num(positional[0], 'width');
          const d = num(positional[1], 'depth');
          const h = num(positional[2], 'height');
          const opts = optionsFrom(positional, 3, named);
          const v = singleOut(line);
          emitPrimitive(line, 'Part::Box', v, [['Length', w], ['Width', d], ['Height', h]], opts);
          break;
        }
        case 'cylinder': {
          const r = num(positional[0], 'radius');
          const h = num(positional[1], 'height');
          const opts = optionsFrom(positional, 2, named);
          const v = singleOut(line);
          emitPrimitive(line, 'Part::Cylinder', v, [['Radius', r], ['Height', h]], opts);
          break;
        }
        case 'cone': {
          const r1 = num(positional[0], 'radius1');
          const r2 = num(positional[1], 'radius2');
          const h = num(positional[2], 'height');
          const opts = optionsFrom(positional, 3, named);
          const v = singleOut(line);
          emitPrimitive(line, 'Part::Cone', v, [['Radius1', r1], ['Radius2', r2], ['Height', h]], opts);
          break;
        }
        case 'sphere': {
          const r = num(positional[0], 'radius');
          const opts = optionsFrom(positional, 1, named);
          const v = singleOut(line);
          emitPrimitive(line, 'Part::Sphere', v, [['Radius', r]], opts);
          break;
        }
        case 'union':
        case 'subtract':
        case 'intersect': {
          let args = positional;
          if (args.length === 1 && Array.isArray(args[0])) args = args[0] as unknown[];
          const v = singleOut(line);
          const type = callee === 'union' ? 'Part::Fuse' : callee === 'subtract' ? 'Part::Cut' : 'Part::Common';
          emitBinaryChain(line, v, args, type);
          break;
        }
        case 'compound': {
          const opts = optionsFrom(positional, 0, named);
          let members: unknown = opts.members ?? opts.shapes ?? opts.children;
          if (members === undefined && positional.length > 0) members = positional[0];
          if (!Array.isArray(members) || members.length === 0) fail('compound-missing-members');
          const refs = (members as unknown[]).map((m) => shapeRef(m, 'compound-member'));
          const v = singleOut(line);
          const name = allocName(v);
          const props = baseProps(name);
          props.set('Links', fprops.linkList(refs));
          attachShapeCache(props, v, name);
          pushNode({ name, type: 'Part::Compound', statementId: line.id, fidelity: 'native', props, outputVar: v, brep: cacheBrep(v) });
          break;
        }
        case 'createSketch': {
          const cfgRaw = positional[0] ?? named;
          if (!isPlainObject(cfgRaw)) fail('createSketch-missing-args');
          const cfg = cfgRaw as Record<string, unknown>;
          if (cfg.shapes !== undefined) fail('createSketch-shapes-not-supported');
          const placement = placementFromFrames(cfg.plane);
          const { geoms: canonGeoms, constraints: canonCons } = scriptFaceSketchToCanonical(cfg.geoms, cfg.constraints);
          let fcGeoms: FcstdSketchGeom[];
          let projected: ProjectedConstraints;
          try {
            fcGeoms = toFreeCadGeoms(canonGeoms);
            projected = toFreeCadConstraints(canonCons, canonGeoms);
          } catch (e) {
            fail(`sketch-projection-failed:${e instanceof Error ? e.message : String(e)}`);
          }
          for (const g of fcGeoms) {
            if (!['point', 'line', 'circle', 'arc', 'ellipse', 'bspline'].includes(g.kind)) fail(`unsupported-sketch-geom:${g.kind}`);
          }
          const kept: FcstdSketchCon[] = [];
          const dropped: { type: number; reason: string }[] = [];
          for (const c of projected.constraints) {
            if (isFreeCadConstraintType(c.type)) kept.push({ ...c, index: kept.length });
            else dropped.push({ type: c.type, reason: c.type === 100 ? 'faijs-internal-ArcAngle' : 'outside-FreeCAD-enum' });
          }
          for (const idx of projected.noops) {
            dropped.push({ type: canonCons[idx] ? -1 : -1, reason: `noop:canonical-constraint#${idx}` });
          }
          const v = singleOut(line);
          const name = allocName(v);
          const props = baseProps(name, placement);
          props.set('Geometry', fprops.geometryList(fcGeoms));
          props.set('Constraints', fprops.constraintList(kept));
          attachShapeCache(props, v, name);
          pushNode({
            name, type: 'Sketcher::SketchObject', statementId: line.id,
            fidelity: dropped.length > 0 ? 'rebuilt' : 'native', props, outputVar: v, brep: cacheBrep(v),
            notes: dropped.length > 0 ? [`dropped constraints: ${dropped.map((d) => d.reason).join(', ')}`] : undefined,
          });
          entries.push({
            statementId: line.id, callee, outputs: line.outputs, disposition: dropped.length > 0 ? 'rebuilt' : 'native',
            objects: [name], droppedConstraints: dropped.length > 0 ? dropped : undefined,
          });
          continue;
        }
        case 'sketchOnPlane': {
          const cfg = optionsFrom(positional, 0, named);
          if (cfg.as !== undefined && cfg.as !== 'face') fail(`sketchOnPlane-as-unsupported:${String(cfg.as)}`);
          const placement = placementFromFrames(cfg.plane);
          emitContourSketch(line, singleOut(line), cfg, placement);
          break;
        }
        case 'profile': {
          const cfg = optionsFrom(positional, 0, named);
          emitContourSketch(line, singleOut(line), cfg, IDENTITY_PLACEMENT);
          break;
        }
        case 'place': {
          const ref = shapeRef(positional[0], 'place-input');
          const opts = optionsFrom(positional, 1, named);
          const rotRaw = opts.rotation ?? ([0, 0, 0, 1] as const);
          const posRaw = opts.position ?? ([0, 0, 0] as const);
          if (!Array.isArray(rotRaw) || rotRaw.length !== 4) fail('place-invalid-rotation');
          if (!Array.isArray(posRaw) || posRaw.length !== 3) fail('place-invalid-position');
          const q = rotRaw.map((x, i) => num(x, `place.rotation[${i}]`));
          const pos = posRaw.map((x, i) => num(x, `place.position[${i}]`));
          const qlen = Math.hypot(q[0]!, q[1]!, q[2]!, q[3]!);
          if (qlen < 1e-12) fail('place-zero-quaternion');
          const placement: FcPlacement = {
            px: pos[0]!, py: pos[1]!, pz: pos[2]!,
            q0: q[0]! / qlen, q1: q[1]! / qlen, q2: q[2]! / qlen, q3: q[3]! / qlen,
          };
          const v = singleOut(line);
          const name = allocName(v);
          const props = baseProps(name, placement);
          props.set('Links', fprops.linkList([ref]));
          attachShapeCache(props, v, name);
          pushNode({ name, type: 'Part::Compound', statementId: line.id, fidelity: 'native', props, outputVar: v, brep: cacheBrep(v) });
          break;
        }
        case 'extrude': {
          const baseVar = shapeRef(positional[0], 'extrude-base');
          const baseName = varToNode.get(baseVar)!;
          const second = positional[1];
          let length = 10;
          let dir: Vec3 = [0, 0, 1];
          let reversed = false;
          let lengthRev = 0;
          if (typeof second === 'number') {
            length = num(second, 'length');
          } else if (isVec3(second)) {
            const v = vec3(second, 'dir');
            const len = Math.hypot(v[0], v[1], v[2]);
            if (len < 1e-15) fail('extrude-zero-vector');
            length = len;
            dir = [v[0] / len, v[1] / len, v[2] / len];
          } else {
            const opts = optionsFrom(positional, 1, named);
            if (opts.upTo !== undefined || opts.backwardUpTo !== undefined) fail('extrude-upTo-unsupported');
            if (opts.offset !== undefined && opts.offset !== 0) fail('extrude-offset-unsupported');
            if (opts.combine !== undefined && opts.combine !== 'union') fail('extrude-combine-cut-unsupported');
            if (opts.baseFeature !== undefined) fail('extrude-baseFeature-unsupported');
            if (opts.normal !== undefined) dir = norm(vec3(opts.normal, 'normal'));
            if (opts.mode === 'backward') reversed = true;
            else if (opts.mode !== undefined && opts.mode !== 'forward') fail(`extrude-mode:${String(opts.mode)}`);
            if (opts.backwardLength !== undefined) {
              lengthRev = num(opts.backwardLength, 'backwardLength');
              if (lengthRev < 0) fail('extrude-negative-backwardLength');
              if (lengthRev > 0 && reversed) fail('extrude-backwardLength-with-mode-backward');
            }
            if (opts.length !== undefined) length = num(opts.length, 'length');
          }
          const v = singleOut(line);
          const name = allocName(v);
          const props = baseProps(name);
          props.set('Base', fprops.link(baseName));
          props.set('Dir', fprops.vector(dir));
          props.set('DirMode', fprops.enum(0));
          props.set('LengthFwd', fprops.distance(length));
          props.set('LengthRev', fprops.distance(lengthRev));
          props.set('Reversed', fprops.bool(reversed));
          props.set('Solid', fprops.bool(true));
          props.set('Symmetric', fprops.bool(false));
          props.set('TaperAngle', fprops.angle(0));
          props.set('TaperAngleRev', fprops.angle(0));
          props.set('FaceMakerClass', fprops.string('Part::FaceMakerBullseye'));
          attachShapeCache(props, v, name);
          pushNode({ name, type: 'Part::Extrusion', statementId: line.id, fidelity: 'native', props, outputVar: v, brep: cacheBrep(v) });
          break;
        }
        case 'revolve': {
          const baseVar = shapeRef(positional[0], 'revolve-base');
          const baseName = varToNode.get(baseVar)!;
          const opts = optionsFrom(positional, 1, named);
          const axis = norm(vec3(opts.axis ?? ([0, 0, 1] as Vec3), 'axis'));
          // faijs 0.50 脚本面：`axisPoint` 优先（`at` 为旧名），`angle` 基单位是度（含裸弧度启发式折算）
          const atRaw = opts.axisPoint ?? opts.at;
          const at = atRaw === undefined ? ([0, 0, 0] as Vec3) : vec3(atRaw, 'axisPoint');
          const angleRaw = opts.angle === undefined ? 360 : num(opts.angle, 'angle');
          const angleDeg = angleSlotToDegrees(angleRaw);
          const v = singleOut(line);
          const name = allocName(v);
          const props = baseProps(name);
          props.set('Source', fprops.link(baseName));
          props.set('Axis', fprops.vector(axis));
          props.set('Base', fprops.vector(at));
          props.set('Angle', fprops.float(angleDeg, 'App::PropertyFloatConstraint'));
          props.set('Solid', fprops.bool(true));
          props.set('Symmetric', fprops.bool(false));
          props.set('FaceMakerClass', fprops.string('Part::FaceMakerBullseye'));
          attachShapeCache(props, v, name);
          pushNode({ name, type: 'Part::Revolution', statementId: line.id, fidelity: 'native', props, outputVar: v, brep: cacheBrep(v) });
          break;
        }
        case 'boolean': {
          // 通用 boolean(...) 形态多样：未登记具体实参形态前按显式 gap 处理
          fail('boolean-op-unsupported-use-union-subtract-intersect');
          break;
        }
        default:
          fail(MODELING_CALLEES.has(callee) ? `unmapped-op:${callee}` : `unknown-op:${callee}`);
          break;
      }
      const node = nodes[nodes.length - 1]!;
      entries.push({ statementId: line.id, callee, outputs: line.outputs, disposition: node.fidelity, objects: [node.name] });
    } catch (e) {
      if (!(e instanceof LineFail)) throw e;
      // 不可表达/未映射：--allow-frozen 且有单输出 BREP → Part::Feature；否则显式 gap
      const brep = outVar ? cacheBrep(outVar) : undefined;
      if (allowFrozen && outVar && brep) {
        const name = allocName(outVar);
        const props = baseProps(name);
        props.set('Shape', fprops.partShape(`${name}.Shape.brp`));
        pushNode({ name, type: 'Part::Feature', statementId: line.id, fidelity: 'frozen', props, outputVar: outVar, brep });
        entries.push({ statementId: line.id, callee, outputs: line.outputs, disposition: 'frozen', objects: [name], reason: e.reason });
      } else {
        gaps.push({ statementId: line.id, callee, reason: e.reason });
        entries.push({ statementId: line.id, callee, outputs: line.outputs, disposition: 'gap', objects: [], reason: e.reason });
      }
    }
  }

  // 可见性：未被下游消费的节点（或显式 keep 的输出）可见。
  const consumed = new Set<string>();
  for (const n of nodes) {
    for (const p of n.props.values()) {
      if (p.tag === 'link' && p.value) consumed.add(p.value);
      if (p.tag === 'linkList') for (const v of p.value) if (v) consumed.add(v);
    }
  }
  for (const n of nodes) {
    const visible = !consumed.has(n.name) || (n.outputVar !== undefined && keepSet.has(n.outputVar));
    n.props.set('Visibility', fprops.bool(visible));
  }

  const ledger: FcLedger = {
    entries,
    gaps,
    visible: nodes.filter((n) => (n.props.get('Visibility') as { value?: boolean } | undefined)?.value === true).map((n) => n.name),
    params: { ...frontend.paramValues },
  };
  const model: FcModel = { nodes, ledger };
  if (gaps.length > 0) {
    const err = new FcGapError(gaps);
    (err as FcGapError & { model?: FcModel }).model = model;
    throw err;
  }
  return model;
}