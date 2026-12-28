/**
 * 文档级根集合与消费图（plan §3.1 / S4，2026-12-22）。
 *
 * 根聚合 bug（A 类 42 件 MISMATCH）的根因：codegen 只在「已发射变量名」层面
 * 判断消费，而 FreeCAD 真值（`scripts/fcstd-truth-worker.py` 的 `pick_roots`）
 * 的消费判据是**文档对象层**的——「任何带 Shape 的 InList 成员引用了我」。
 * 两个层面的名字对不上：
 *   - `PartDesign::Body` 在 main 里是模块导入别名 `assembly`/`<Body>_out`，
 *     文档里的 `Fusion.Base=Body`、`Compound.Links=[Body]` 落到 `docConsumes`
 *     仍是原始对象名 `Body`，`mainConsumed` 里没有 `assembly` ⇒ 体积精确 2×
 *     （`150.FCStd`、`录音笔.FCStd`）；
 *   - 跨 Body 的 Clone/BaseFeature 链（`6060侧滤鱼缸`）里，消费发生在 Body
 *     模块内部，main 的 `mainConsumed` 完全看不见 ⇒ 上游 Body 也进 compound；
 *   - Python Proxy 对象（`圆环` 的 `Tube`/`SectionCutY`）与中间表面/草图
 *     （`ClassA+Surface`/`doorsurface`/`RE-TOP`）的属性链接同样没有进入 main
 *     的消费集合。
 *
 * 本模块把真值口径**静态化**为普通图论：遍历所有对象的全部属性节点（`Link`
 * 的 `value`/`obj`、`LinkSub`、`XLink`/`XLinkSub` 的 `name`、列表包装子节点…，
 * 复用 `collectLinkValues`），得到 `outgoing`（谁引用了谁）与 `consumed`
 * （被「有几何语义的消费者」引用过的对象名）。消费边是否存在、要不要从
 * product 里摘掉某个 root，全部在转换期由这张图决定——不跑内核、不试运行。
 *
 * 与 truth `pick_roots` 的逐条对照：
 *   - truth：`r.TypeId` ∉ 纯容器/基准/草图，且 `r.Shape` 非空 ⇒ 消费；
 *   - 这里：消费者类型 ∈ {@link NON_CONSUMING_TYPES} / Drawing / FEM 不消费，
 *     其余对象通过属性链接引用到 o ⇒ 计入 `consumed`。
 *   （Shape 非空是运行期事实，静态侧以类型判定近似——判不了的方向是「多消费」
 *   而不是「少消费」：非消费集只列容器/基准/草图/标注/表格/图纸这些确定无
 *   Shape 语义的类型，避免把真实 root 误删。）
 */
import type { FcstdDocument } from './document.js';
import { collectLinkValues } from './feature-translate.js';
import { FREECAD_SEMANTIC_RULES } from './freecad-semantics.js';
import { isDrawingStructural, isFemStructural } from './structural-types.js';

/** 文档根/消费图规则的 FreeCAD 源码锚点（P1-0 Source-first 登记）。 */
export const DOC_ROOT_SOURCE_REFS = [
  FREECAD_SEMANTIC_RULES['doc.global-placement'].sourceRef,
  FREECAD_SEMANTIC_RULES['pd.body-execute'].sourceRef,
] as const;

/**
 * 不构成消费边的对象类型（与 truth `pick_roots` 的 PURE_CONTAINER_TYPES /
 * DATUM_TYPES / SKETCH_TYPES 对齐，另加确定的 annotation/metadata/表格类型）。
 */
export const NON_CONSUMING_TYPES: ReadonlySet<string> = new Set([
  // 纯容器（truth PURE_CONTAINER_TYPES）：Shape 是子形状复合体，不消费子对象
  'App::Part', 'App::PartGroup', 'App::LinkGroup',
  // 基准（truth DATUM_TYPES + PartDesign/Part 工作台基准）
  'App::Origin', 'App::Line', 'App::Plane', 'App::Point',
  'PartDesign::Plane', 'PartDesign::Line', 'PartDesign::Point', 'PartDesign::CoordinateSystem',
  'Part::DatumPoint', 'Part::DatumPlane', 'Part::DatumLine', 'Part::Line', 'Part::Plane',
  // 草图（truth SKETCH_TYPES）：Sketch.Shape 是线框，不消费外部形状
  'Sketcher::SketchObject',
  // annotation / metadata / 表格 / 网格：无 Shape 语义
  'App::Annotation', 'App::TextDocument', 'App::MeasureDistance', 'Measure::MeasureLength',
  'Image::ImagePlane', 'Mesh::Feature', 'Spreadsheet::Sheet', 'App::VarSet',
  // 注意：App::DocumentObjectGroup 的运行时 Shape = 可见成员的 compound
  // （FreeCAD 1.1；2026-12-22 起按可见成员判定，见 resolveDocumentRoots
  // 的 actsAsConsumer），不放进静态集合。全成员隐藏的组无 Shape、不消费成员
  // （如 投影曲面示例 的 GrExplode_*）；有可见成员的组消费其成员并自身可作根。
]);

/** 文档对象属性链接图。 */
export interface DocRootGraph {
  /** 对象名 → 它的属性直接引用的对象名（去掉自引用与未知名字） */
  outgoing: Map<string, Set<string>>;
  /** 被「有几何语义的消费者」引用过的对象名（truth InList 消费的静态投影） */
  consumed: Set<string>;
  /** 文档层 root：有几何语义、且未被任何消费者引用过的对象名 */
  roots: Set<string>;
}

function isNonConsuming(type: string): boolean {
  return NON_CONSUMING_TYPES.has(type) || isDrawingStructural(type) || isFemStructural(type);
}

/**
 * 从 FCStd 文档构造对象级消费图与 root 集合。
 *
 * @param doc - 已解析的 FCStd 文档。
 * @returns `outgoing` / `consumed` / `roots`（均为原始文档对象名）；空文档返回空图。
 */
export function resolveDocumentRoots(
  doc: FcstdDocument,
  /** 0 字节的 `Shape` `.brp` 文件名集合（静态从 FCStd ZIP 成员长度得出）。
   * FreeCAD 打开这类文档时 `Part.read` 报 `shape is invalid`，`o.Shape` 为 null，
   * 因此该对象既不是 root，也不消费它引用的其他对象（飞羽2.2 的 `Offset` →
   * `Extrude`、曲面异形吊坠的无 Tip `Body` → `Binder`）。 */
  nullShapeFiles?: ReadonlySet<string>,
): DocRootGraph {
  const known = new Set(doc.objects.map((o) => o.name));
  const outgoing = new Map<string, Set<string>>();
  for (const obj of doc.objects) {
    const refs = new Set<string>();
    for (const [propName, prop] of obj.properties) {
      // 隐藏属性（`_Body`、`_ElementMapVersion` 等）不进入运行期 InList：
      // 扇叶 Binder 的 `_Body=Body` 曾被当成真实消费边，把 Body 误杀成非根。
      if (propName.startsWith('_') || propName === 'Context') continue;
      const tmp: string[] = [];
      collectLinkValues(prop, tmp);
      for (const r of tmp) {
        if (r !== obj.name && known.has(r)) refs.add(r);
      }
    }
    outgoing.set(obj.name, refs);
  }
  const actsAsConsumer = (obj: (typeof doc.objects)[number]): boolean => {
    if (isNonConsuming(obj.type)) return false;
    // Shape 缓存为 0 字节的 .brp 在 FreeCAD 读取时抛 `shape is invalid`，
    // 运行期 `o.Shape` 为 null ⇒ 不是 root，也不构成消费边。
    // 例外：带 Tip 的 PartDesign::Body 会在打开文档时从 Tip 链重算 Shape
    // （圆环 (1) 的 Body.Tip=Hole），其 0 字节缓存不代表运行期 Shape 为 null。
    const shapeFile = obj.properties.get('Shape')?.children[0]?.attributes['file'];
    if (shapeFile !== undefined && nullShapeFiles?.has(shapeFile)) {
      if (obj.type !== 'PartDesign::Body') return false;
    }
    if (obj.type === 'PartDesign::Body') {
      // FreeCAD 1.1：Body 的运行时 Shape = Tip.Shape；**没有 Tip 的空 Body**
      // Shape 为 null，因此它的 InList 引用不构成消费（智能红外探测仪原型
      // 的 Body003/Body006 只装 Binder：[Binder]=Body002 仍被 truth 当 root，
      // Body003 自身不是）。有 Tip 的 Body 消费其 Group 全部特征（链尖口径）。
      const tip = obj.properties.get('Tip')?.children[0]?.attributes['value'];
      if (!tip) return false;
    }
    if (obj.type === 'App::DocumentObjectGroup') {
      // Kitchen_cabinet_base 实测（FreeCAD 1.1）：组自身隐藏（Group002
      // Visibility=false，尽管有可见成员 Section001）时 hasattr(o,'Shape')
      // 为 False ⇒ 无运行时 Shape，既不消费成员也不作 root。
      const groupShape = (g: (typeof doc.objects)[number], stack: Set<string>): boolean => {
        if (stack.has(g.name)) return false;
        stack.add(g.name);
        const ok = [...(outgoing.get(g.name) ?? [])].some((r) => {
          const t = doc.objects.find((o) => o.name === r);
          if (!t) return false;
          const tv = t.properties.get('Visibility')?.children[0]?.attributes['value'];
          if (tv === 'false') return false;
          return memberHasShape(t, stack);
        });
        stack.delete(g.name);
        return ok;
      };
      /** 成员运行期带非空 Shape 判定；App::Link 按 LinkedObject 目标递归
       *  （目标自身 Visibility 不影响 Link.Shape；library2/017 Group001 的
       *  Link003/004/005 链接带 Tip 的 Body）。 */
      const memberHasShape = (t: (typeof doc.objects)[number], stack: Set<string>): boolean => {
        if (t.type === 'App::DocumentObjectGroup') return groupShape(t, stack);
        if (t.type === 'App::Link') {
          if (stack.has(t.name)) return false;
          stack.add(t.name);
          const linked: string[] = [];
          const lo = t.properties.get('LinkedObject');
          if (lo) collectLinkValues(lo, linked);
          const target = linked[0] !== undefined ? doc.objects.find((o) => o.name === linked[0]) : undefined;
          const ok = target !== undefined && memberHasShape(target, stack);
          stack.delete(t.name);
          return ok;
        }
        if (t.type === 'App::FeaturePython') return false;
        if (t.type === 'PartDesign::Body') {
          const tip = t.properties.get('Tip')?.children[0]?.attributes['value'];
          if (!tip) return false;
        }
        if (!(t.type.startsWith('Part::') || t.type.startsWith('PartDesign::') || t.type.startsWith('Sketcher::'))) return false;
        const sf = t.properties.get('Shape')?.children[0]?.attributes['file'];
        if (sf !== undefined && nullShapeFiles?.has(sf)) return false;
        return true;
      };
      if (!groupShape(obj, new Set())) return false;
      // FreeCAD 1.1：组的运行时 Shape = 可见成员的 compound；**组自身**的
      // Visibility 不参与（keys 的 GrExplode_Slice002 自身隐藏但有 1 个可见成员，
      // truth 仍把它当 root；buick022 的 GrExplode_Slice/Fillet_child0 与
      // 投影曲面示例的 GrExplode_* 全部成员隐藏 ⇒ 无 Shape，既不消费成员也不作
      // root，隐藏成员反而自己成为 roots）。这与 codegen.ts 的可见成员过滤同源。
          }
    return true;
  };
  const consumed = new Set<string>();
  for (const obj of doc.objects) {
    if (!actsAsConsumer(obj)) continue;
    for (const r of outgoing.get(obj.name) ?? []) consumed.add(r);
  }
  const roots = new Set<string>();
  for (const obj of doc.objects) {
    if (actsAsConsumer(obj) && !consumed.has(obj.name)) roots.add(obj.name);
  }
  return { outgoing, consumed, roots };
}