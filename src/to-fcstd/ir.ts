/**
 * faijs → FCStd：中间表示（IR）与账本类型。
 *
 * 设计依据 docs/plans/2026-12-19-faijs-to-fcstd-plan.md：
 * - 每条 faijs 语句映射为一个 FcNode（或显式 gap/frozen），静态判定，不运行期试错；
 * - FcNode 的属性表直接按 FreeCAD 对象属性模板序列化（emit/document-xml.ts）。
 */
import type { FcstdSketchCon, FcstdSketchGeom } from '@faicad/faijs/sketch';

export type Vec3 = [number, number, number];

/** FreeCAD Placement（四元数 x,y,z,w）。 */
export interface FcPlacement {
  px: number;
  py: number;
  pz: number;
  q0: number;
  q1: number;
  q2: number;
  q3: number;
}

export const IDENTITY_PLACEMENT: FcPlacement = { px: 0, py: 0, pz: 0, q0: 0, q1: 0, q2: 0, q3: 1 };

/** 一个 FreeCAD 属性值：tag 决定 XML 值节点，type 为 FreeCAD 属性类型名。 */
export type FcProp =
  | { tag: 'string'; type: 'App::PropertyString'; value: string }
  | { tag: 'bool'; type: 'App::PropertyBool'; value: boolean }
  | { tag: 'float'; type: string; value: number } // PropertyLength / PropertyDistance / PropertyAngle / ...
  | { tag: 'varFloat'; value: number } // App::VarSet 动态属性 App::PropertyFloat（带动态属性 XML 属性）
  | { tag: 'int'; type: 'App::PropertyEnumeration' | 'App::PropertyInteger' | 'App::PropertyIntegerConstraint'; value: number }
  | { tag: 'placement'; value: FcPlacement }
  | { tag: 'vector'; value: Vec3 }
  | { tag: 'link'; value: string }
  | { tag: 'xlink'; value: string } // App::PropertyXLink（<XLink file="" stamp="" name="..."/>，App::Link.LinkedObject）
  | { tag: 'hiddenLink'; value: string }
  | { tag: 'linkList'; value: string[] }
  | { tag: 'partShape'; file: string | undefined }
  | { tag: 'geometryList'; geoms: FcstdSketchGeom[] }
  | { tag: 'constraintList'; constraints: FcstdSketchCon[] }
  | { tag: 'expressionEngine'; bindings: { path: string; expression: string }[] }
  | { tag: 'linkSub'; base: string; subs: string[] }
  | { tag: 'linkSubList'; entries: { base: string; subs: string[] }[] }
  | { tag: 'filletEdges'; file: string; entries: { edge: number; r1: number; r2: number }[] };

/** 保真度处置（方案 v6 §5.1）：不再有 frozen / scripted。 */
export type Fidelity = 'native' | 'composed' | 'rebuilt' | 'computed' | 'imported' | 'datum';

/** 账本处置全集（§5.1）。 */
export type Disposition = Fidelity | 'gap' | 'non-modeling';

export interface FcNode {
  /** FreeCAD 对象 name（唯一、合法标识符）。 */
  name: string;
  /** FreeCAD TypeId，如 Part::Box / Sketcher::SketchObject。 */
  type: string;
  /** 对应 faijs 语句 id（`sN`）；模型外对象（如中间节点）沿用源语句 id。 */
  statementId: string;
  fidelity: Fidelity;
  /** 有序属性表：属性名 → FcProp。 */
  props: Map<string, FcProp>;
  /** 该节点产出（或对应）的 faijs 变量名，用于下游引用解析。 */
  outputVar?: string;
  /** 转换期 Shape 缓存的 BREP 文本；写入 `<name>.Shape.brp`。 */
  brep?: string;
  /** 隐式草图（beginSketch 终端，无 JS 变量）的 BREP 来源：builder 变量名，转换期追加 `.build()` 导出缓存。 */
  brepFromBuilder?: string;
  /** 备注（rebuilt 失去约束等）。 */
  notes?: string[];
  /** FreeCAD 对象扩展（Extensions 段）。 */
  extensions?: { type: string; name: string }[];
  /** 外观（faijs setColor/setOpacity/setAppearance）：写 GuiDocument.xml 的 ViewProvider。 */
  appearance?: { color?: Vec3; opacity?: number };
}

export interface FcGap {
  statementId: string;
  callee: string;
  reason: string;
}

export interface FcLedgerEntry {
  statementId: string;
  callee: string;
  outputs: string[];
  disposition: Disposition;
  objects: string[];
  reason?: string;
  /** 草图约束账本：被丢弃的 faijs 内部类型（如 ArcAngle=100）/ noop。 */
  droppedConstraints?: { type: number; reason: string }[];
}

export interface FcLedger {
  entries: FcLedgerEntry[];
  gaps: FcGap[];
  /** 顶层可见输出（keep / terminals）。 */
  visible: string[];
  /** 参数特化记录：本次转换固定下来的参数值。 */
  params: Record<string, number | string | boolean>;
}

/** 整个转换中间结果：对象（有序）+ 账本。 */
export interface FcModel {
  nodes: FcNode[];
  ledger: FcLedger;
}

/** 转换失败时的显式 gap 汇总错误。 */
export class FcGapError extends Error {
  readonly gaps: FcGap[];
  constructor(gaps: FcGap[]) {
    super(`faijs → FCStd blocked by ${gaps.length} gap(s): ` + gaps.map((g) => `${g.statementId} ${g.callee}: ${g.reason}`).join('; '));
    this.name = 'FcGapError';
    this.gaps = gaps;
  }
}