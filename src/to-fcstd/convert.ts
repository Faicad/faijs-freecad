/**
 * faijs → FCStd 转换管线：前端 → 转换期求值 → 规划（静态映射）→ 发射 → 自读回校验 → 打包。
 */
import { zipSync } from 'fflate';
import { analyzeFaijs } from './frontend.js';
import { rehearse, exportLocalizedBreps, exportBuilderSketchBreps, applyBrepLocation, type AssetBytesMap, type EdgeSelectorJob, type HostLibs } from './rehearse.js';
import { IDENTITY_PLACEMENT } from './ir.js';
import { planFcstd } from './plan.js';
import { liftToBodies } from './lift.js';
import { buildDocumentXml, buildGuiDocumentXml, fprops, type FcObjectXml } from './xml.js';
import { validateModelSchema } from './schema.js';
import { verifyFcstdDocument, verifyFcstdEntries } from './selfcheck.js';
import type { FcLedger, FcModel, FcNode } from './ir.js';
import { FcGapError } from './ir.js';
import { bundleLocalModules } from './modules.js';

export interface ConvertToFcstdOptions {
  /** 转换期参数覆盖（参数特化）。 */
  params?: Record<string, unknown>;
  /** 文档 Label（默认 'faijs'）。 */
  label?: string;
  /** 固定 CreationDate/Label 用于确定性测试。 */
  created?: string;
  /** F4：把顶层可见实体 Part 结果提升进 PartDesign::Body（默认关，CLI --lift-body 开启）。 */
  liftBody?: boolean;
  /** 外部资产表（`import_brep` 的 asset 名 → BREP 字节）；缺失时显式 gap。 */
  assets?: AssetBytesMap;
  /** 宿主注册的自定义命名空间库（import 的库 binding，如 `{ mylib: { inc } }`）。 */
  libs?: HostLibs;
  /** 本地 .faijs 模块源码（相对路径 → 文本），用于展开 `import { x } from './Body.faijs'`。 */
  modules?: Record<string, string>;
}

export interface ConvertToFcstdResult {
  bytes: Uint8Array;
  ledger: FcLedger;
  documentXml: string;
  entries: Record<string, Uint8Array>;
  model: FcModel;
  /** 每个有输出变量的节点的期望几何（来自转换期求值，供 FreeCAD 重算校验/报告）。 */
  expected: Record<string, { volume: number; bbox?: [number, number, number, number, number, number] }>;
}

/** 从语句表提取 fillet/chamfer/shell 字符串选择器任务（基体变量直接引用 + 选择器字符串）。 */
function collectEdgeSelectorJobs(frontend: ReturnType<typeof analyzeFaijs>): EdgeSelectorJob[] {
  const jobs: EdgeSelectorJob[] = [];
  for (const line of frontend.lines) {
    // faijs 0.57.1: cad.edges(base, '<selector>', { kernel: 'occt' }) 选择器查询语句
    if ((line.callee === 'edges' || line.callee === 'faces')
      && line.namespace !== 'occt' && line.positional.length === 3
      && typeof line.positional[1] === 'string') {
      const baseRaw = line.positional[0] as { kind?: string; name?: string } | undefined;
      if (baseRaw && baseRaw.kind === 'var-ref' && typeof baseRaw.name === 'string') {
        jobs.push({
          stmtId: line.id,
          baseVar: baseRaw.name,
          kind: line.callee === 'faces' ? 'face' : 'edge',
          selectors: [line.positional[1]],
        });
      }
      continue;
    }
    if (line.callee !== 'fillet' && line.callee !== 'chamfer' && line.callee !== 'shell') continue;
    const baseRaw = line.positional[0] as { kind?: string; name?: string } | undefined;
    let baseVar: string | undefined;
    if (line.receiver) baseVar = line.receiver;
    else if (baseRaw && baseRaw.kind === 'var-ref' && typeof baseRaw.name === 'string') baseVar = baseRaw.name;
    if (!baseVar) continue;
    const optIdx = line.receiver ? 0 : 1;
    const optObj = line.positional[optIdx];
    const field = line.callee === 'shell' ? 'openFaces' : 'edges';
    let selRaw: unknown = line.args[field];
    if (selRaw === undefined && optObj && typeof optObj === 'object' && !Array.isArray(optObj)) {
      selRaw = (optObj as Record<string, unknown>)[field];
    }
    if (selRaw === undefined && line.callee === 'shell') {
      const p1 = line.positional[optIdx];
      if (typeof p1 === 'string' || Array.isArray(p1)) selRaw = p1;
    }
    if (selRaw === undefined) continue;
    const selectors: string[] = [];
    if (typeof selRaw === 'string') selectors.push(selRaw);
    else if (Array.isArray(selRaw)) {
      for (const e of selRaw) if (typeof e === 'string') selectors.push(e);
    }
    if (selectors.length > 0) {
      jobs.push({ stmtId: line.id, baseVar, kind: line.callee === 'shell' ? 'face' : 'edge', selectors });
    }
  }
  return jobs;
}

/** 收集装配求解语句（solve/do_assemble）：rehearsal 在求解前捕获成员刚体变换，供 Plan 烘焙 Placement。 */
function collectAssemblySolveJobs(frontend: ReturnType<typeof analyzeFaijs>): { stmtId: string; receiver: string }[] {
  const jobs: { stmtId: string; receiver: string }[] = [];
  for (const line of frontend.lines) {
    if (line.receiver && (line.callee === 'solve' || line.callee === 'do_assemble')) {
      jobs.push({ stmtId: line.id, receiver: line.receiver });
    }
  }
  return jobs;
}

/**
 * FreeCAD Part::PropertyFilletEdges binary member encoding:
 * count(u32) + N x (edge:i32, r1:f64, r2:f64), packed (20 bytes per entry).
 * FreeCAD writes/reads the packed 20-byte layout (real fixtures: 4 + 20*count);
 * this is the exact inverse of convert.ts `parseFilletEdges`.
 */
function encodeFilletEdges(entries: { edge: number; r1: number; r2: number }[]): Uint8Array {
  const buf = new ArrayBuffer(4 + entries.length * 20);
  const dv = new DataView(buf);
  dv.setUint32(0, entries.length, true);
  entries.forEach((e, i) => {
    const o = 4 + i * 20;
    dv.setInt32(o, e.edge, true);
    dv.setFloat64(o + 4, e.r1, true);
    dv.setFloat64(o + 12, e.r2, true);
  });
  return new Uint8Array(buf);
}

function toObjectXml(n: FcNode): FcObjectXml {
  return {
    type: n.type,
    name: n.name,
    props: n.props,
    extensions: n.extensions ?? (n.type === 'Sketcher::SketchObject'
      ? [{ type: 'Part::AttachExtension', name: 'AttachExtension' }]
      : undefined),
  };
}

/**
 * 把一份 faijs 源码转换为 `.FCStd` 字节。
 *
 * - 静态映射表无法覆盖的语句一律抛 {@link FcGapError}（不产生半成品文件）；
 * - S-A 定稿：已删除 `allowFrozen` 通用冻结兜底；无原生对象的已登记 op 走 `computed`
 *   （Part::Feature 载体 + Shape 缓存 + op 语义 notes），未登记 op 显式 gap。
 */
export async function convertFaijsToFcstd(code: string, opts: ConvertToFcstdOptions = {}): Promise<ConvertToFcstdResult> {
  const entryCode = bundleLocalModules(code, opts.modules);
  const frontend = analyzeFaijs(entryCode, { params: opts.params, libs: opts.libs });
  // 静态命名空间门禁：rehearsal 运行时宿主内置 cad / cad_mesh / occt（以及调用方注册的自定义库）；
  // 其它尚未装配端口的命名空间 → 转换期直接判显式 gap，不把运行期 SEC_FREE_IDENT 当普通失败。
  const wiredNamespaces = new Set(['cad', 'cad_mesh', 'occt', ...Object.keys(opts.libs ?? {})]);
  const foreignNsLine = frontend.lines.find((l) => l.namespace !== undefined && !wiredNamespaces.has(l.namespace));
  if (foreignNsLine) {
    throw new FcGapError([{
      statementId: foreignNsLine.id,
      callee: foreignNsLine.callee,
      reason: `namespace-not-wired:${foreignNsLine.namespace}`,
    }]);
  }
  // 逐语句快照只作用于被重赋值（多次产出）的变量：非重赋值变量的最终输出事实保持原口径，
// 避免中间导出 BREP 与最终导出在字节上存在非实质性差异（如标志位），不扰动既有 golden。
  const outputCounts = new Map<string, number>();
  for (const l of frontend.lines) for (const v of l.outputs) outputCounts.set(v, (outputCounts.get(v) ?? 0) + 1);
  const reassignedVars = new Set([...outputCounts.entries()].filter(([, c]) => c > 1).map(([v]) => v));
  const statementOutputs = new Map<string, string[]>();
  for (const l of frontend.lines) {
    const outs = l.outputs.filter((v) => reassignedVars.has(v));
    if (outs.length > 0) statementOutputs.set(l.id, outs);
  }
  const facts = await rehearse(frontend.specializedCode, opts.params, collectEdgeSelectorJobs(frontend), opts.assets, collectAssemblySolveJobs(frontend), statementOutputs, opts.libs);
  if (facts.failedAt) {
    const f = facts.failedAt;
    if (f.callee === 'import_brep') {
      // 只有「资产解析失败」才是 asset-missing；其它失败（内核坏句柄、wasm OOM）如实上报，
      // 否则同进程前序失败造成的 std::bad_alloc 会被误标成缺资产，掩盖真因。
      const reason = /asset not found|asset file resolution|assets backend|assets not available/i.test(f.message ?? '')
        ? 'import_brep-asset-missing'
        : `import_brep-failed:${f.message}`;
      throw new FcGapError([{ statementId: `line:${f.lineNo ?? f.index}`, callee: 'import_brep', reason }]);
    }
    if (f.callee === 'fromMesh') {
      // faijs 核心 fromMesh 只接受 `@faicad/faijs-all` 的 `cad_mesh` 命名空间产出的
      // MeshShape（原 `@faicad/faijs-mesh` 已并入聚合包）；转换器不构造网格对象，JS 侧
      // 无 MeshShape 来源 → 按 S-A 保持显式 gap，不调 FreeCAD MeshPart。
      throw new FcGapError([{ statementId: `line:${f.lineNo ?? f.index}`, callee: 'fromMesh', reason: 'fromMesh-requires-cad-mesh' }]);
    }
    if (f.callee === 'import_step') {
      const reason = /asset not found|asset file resolution|assets backend.*resolveFile/i.test(f.message ?? '')
        ? 'import_step-asset-missing'
        : 'import_step-failed';
      throw new FcGapError([{ statementId: `line:${f.lineNo ?? f.index}`, callee: 'import_step', reason }]);
    }
    throw new Error(`faijs execution failed at ${f.callee} (line ${f.lineNo ?? '?'}): ${f.message}`);
  }

  // 静态门禁：转换期 OCCT 自检无效的 Shape 不得写缓存发货（如 occt-wasm 布尔退化结果）。
  // 排除 import_brep/import_step（外部 BREP 可为开壳，BRepCheck 会报 invalid 但仍是
  // 忠实导入）、compound（容器，成员无效由成员自身语句拦截，避免同一原因重复放大）
  // 与 clone（变为 App::Link 无 Shape 缓存，几何来自链接源；cloneMembers 对导入开壳
  // 形状做结构复制的 invalid 旗标继承自被排除的 import_brep 源，不应误报为退化结果）。
  const invalidShapes = [...facts.shapes.entries()]
    .filter(([name, f]) => {
      if (!f.invalid) return false;
      const line = frontend.lines.find((l) => l.receiver === name || l.outputs?.includes(name));
      if (!line) return false;
      return line.callee !== 'import_brep' && line.callee !== 'import_step'
        && line.callee !== 'compound' && line.callee !== 'clone';
    })
    .map(([name]) => name);
  if (invalidShapes.length > 0) {
    const first = invalidShapes[0]!;
    const line = frontend.lines.find((l) => l.receiver === first || l.outputs?.includes(first));
    throw new FcGapError([{
      statementId: line?.id ?? `var:${first}`,
      callee: line?.callee ?? 'brep-check',
      reason: `invalid-shape:${invalidShapes.join(',')}`,
    }]);
  }

  let model = planFcstd({ frontend, facts, libs: opts.libs });

  // 运行时门禁 1：发射模板 schema 校验（未登记类型/属性/扩展 → 转换失败，不是 gap）。
  const schemaProblems = validateModelSchema(model);
  if (schemaProblems.length > 0) {
    throw new Error(`faijs → FCStd template schema check failed: ${schemaProblems.join('; ')}`);
  }

  // 隐式草图（beginSketch 终端，无 JS 变量）没有现成 Shape 事实：转换期追加 `.build()` 导出局部 BREP 缓存。
  // SketchObject 无 Shape 缓存时 FreeCAD 读盘会丢弃 Placement（实测），所以缓存必须补齐。
  const hiddenSketches = model.nodes.filter((n) => n.brepFromBuilder && !n.brep);
  if (hiddenSketches.length > 0) {
    const specs = hiddenSketches.map((n) => {
      const pl = n.props.get('Placement');
      if (!pl || pl.tag !== 'placement') throw new Error(`implicit sketch ${n.name} has no Placement`);
      return { builderVar: n.brepFromBuilder!, placement: pl.value };
    });
    const breps = await exportBuilderSketchBreps(frontend.specializedCode, opts.params, specs, opts.assets, opts.libs);
    hiddenSketches.forEach((n, i) => {
      const local = breps[i];
      if (!local) throw new Error(`faijs implicit-sketch pass produced no BREP for ${n.name}`);
      n.brep = applyBrepLocation(local, specs[i]!.placement);
      n.props.set('Shape', fprops.partShape(`${n.name}.Shape.brp`));
    });
  }

  // 带非单位 Placement 且带 Shape 缓存的节点：缓存必须写成「局部分 + BREP 顶层 Location=Placement」
  // （FreeCAD 读盘会用 Shape 缓存的 Location 覆盖 Placement；世界系烘焙会让 Placement 丢）。
  const toLocalize: { node: FcNode; varName: string; placement: { px: number; py: number; pz: number; q0: number; q1: number; q2: number; q3: number } }[] = [];
  // 重赋值变量的中间节点无法再用脚本变量名定位（二次执行只能拿到同名变量的最终值）。
  // 对这类带非单位 Placement 的原生可重算节点，不写 Shape 缓存，交给 FreeCAD 按参数重算。
  const producerCount = new Map<string, number>();
  for (const n of model.nodes) if (n.outputVar) producerCount.set(n.outputVar, (producerCount.get(n.outputVar) ?? 0) + 1);
  const reassigned = new Set<string>([...producerCount.entries()].filter(([, c]) => c > 1).map(([v]) => v));
  for (const n of model.nodes) {
    if (!n.outputVar || !n.brep) continue;
    const pl = n.props.get('Placement');
    if (!pl || pl.tag !== 'placement') continue;
    const p = pl.value;
    const nonIdentity =
      p.px !== IDENTITY_PLACEMENT.px || p.py !== IDENTITY_PLACEMENT.py || p.pz !== IDENTITY_PLACEMENT.pz ||
      p.q0 !== IDENTITY_PLACEMENT.q0 || p.q1 !== IDENTITY_PLACEMENT.q1 || p.q2 !== IDENTITY_PLACEMENT.q2 || p.q3 !== IDENTITY_PLACEMENT.q3;
    if (nonIdentity) {
      if (reassigned.has(n.outputVar) && n.fidelity === 'native') {
        n.brep = undefined;
        n.props.delete('Shape');
        continue;
      }
      toLocalize.push({ node: n, varName: n.outputVar, placement: p });
    }
  }
  if (toLocalize.length > 0) {
    const localBreps = await exportLocalizedBreps(
      frontend.specializedCode,
      opts.params,
      toLocalize.map((t) => ({ varName: t.varName, placement: t.placement })),
      opts.assets,
      opts.libs,
    );
    for (const t of toLocalize) {
      const local = localBreps.get(t.varName);
      if (!local) throw new Error(`faijs localization pass produced no BREP for ${t.varName}`);
      if (!local.includes('Locations 0\n')) {
        // 局部化结果仍带内部 Location（如 place 包着多实体 compound）：
        // 单一顶层 Placement 无法注入，按原规则不写 Shape 缓存，交 FreeCAD 用 Links/参数重算。
        t.node.brep = undefined;
        t.node.props.delete('Shape');
        t.node.notes = [...(t.node.notes ?? []), 'shape-cache-omitted:localized-brep-has-locations'];
        continue;
      }
      t.node.brep = applyBrepLocation(local, t.placement);
    }
  }

  if (opts.liftBody) {
    model = liftToBodies(model, (n) => {
      const vis = n.props.get('Visibility');
      if (!vis || vis.tag !== 'bool' || !vis.value) return false;
      if (n.type === 'Sketcher::SketchObject' || n.fidelity === 'datum') return false;
      const f = n.outputVar ? facts.shapes.get(n.outputVar) : undefined;
      return !!f && f.volume > 1e-9;
    });
  }

  const documentXml = buildDocumentXml({
    label: opts.label ?? 'faijs',
    objects: model.nodes.map(toObjectXml),
    created: opts.created,
  });

  const entries: Record<string, Uint8Array> = { 'Document.xml': new TextEncoder().encode(documentXml) };
  if (model.nodes.some((n) => n.appearance && (n.appearance.color || n.appearance.opacity !== undefined))) {
    const guiXml = buildGuiDocumentXml(model.nodes.map((n) => {
      const vis = n.props.get('Visibility');
      const visible = vis && vis.tag === 'bool' ? vis.value : true;
      return { name: n.name, visible, ...(n.appearance?.color ? { color: n.appearance.color } : {}), ...(n.appearance?.opacity !== undefined ? { opacity: n.appearance.opacity } : {}) };
    }));
    entries['GuiDocument.xml'] = new TextEncoder().encode(guiXml);
  }
  for (const n of model.nodes) {
    if (n.brep) entries[`${n.name}.Shape.brp`] = new TextEncoder().encode(n.brep);
    for (const p of n.props.values()) {
      if (p.tag === 'filletEdges') entries[p.file] = encodeFilletEdges(p.entries);
    }
  }

  // 写后自读回校验（静态层级：结构/引用/草图约束合法性），不过不发货。
  const problems = [...(await verifyFcstdDocument(documentXml, model)), ...verifyFcstdEntries(entries)];
  if (problems.length > 0) {
    throw new Error(`faijs → FCStd self-verification failed: ${problems.join('; ')}`);
  }

  // 固定 ZIP 条目 mtime，保证跨进程/跨时间/跨时区字节级确定性（golden hash 门禁）。
  // 注意：fflate 写 DOS 时间用的是 **本地时区** getter（见 fflate/lib/node.cjs 的
  // dt.getMonth()/getHours()）。直接传 `Date.UTC(...)` 会让同一文档在 UTC+8 与 UTC
  // 的机器上写出不同字节（成员内容完全一致、仅容器头不同）。这里传一个「本地挂钟
  // 恒为 WALL」的瞬间：instant = WALL + getTimezoneOffset()*60s，于是任何时区下
  // DOS 字段都相同。WALL 取 2026-01-01 20:00，既有 golden 哈希保持不变。
  const ZIP_MTIME_WALL_MS = Date.UTC(2026, 0, 1, 20, 0, 0);
  const zipMtime = new Date(ZIP_MTIME_WALL_MS + new Date(ZIP_MTIME_WALL_MS).getTimezoneOffset() * 60000);
  const bytes = zipSync(entries, { level: 6, mtime: zipMtime });
  const expected: ConvertToFcstdResult['expected'] = {};
  // 含草图的 Compound：FreeCAD 的 Sketch.Shape bbox 含构造几何，与 faijs 侧口径不同；只校验体积。
  const containsSketch = new Set(model.nodes.filter((n) => n.type === 'Sketcher::SketchObject').map((n) => n.name));
  for (let changed = true; changed;) {
    changed = false;
    for (const n of model.nodes) {
      if (containsSketch.has(n.name)) continue;
      for (const p of n.props.values()) {
        const refs = (p.tag === 'link' || p.tag === 'xlink') && p.value ? [p.value] : p.tag === 'linkList' ? p.value : [];
        if (refs.some((r) => r && containsSketch.has(r))) {
          containsSketch.add(n.name);
          changed = true;
          break;
        }
      }
    }
  }
  for (const n of model.nodes) {
    if (!n.outputVar || n.fidelity === 'datum') continue;
    // 哨兵长度挤出体在转换期被裁到覆盖上界（防 FreeCAD 布尔极端长径比失效），
    // 其自身 BREP 缓存也不写入，故不参与逐对象几何比对；最终结果由下游节点比对覆盖。
    if (n.notes?.includes('extrude-length-clamped')) continue;
    const f = facts.statementShapes.get(n.statementId ?? '')?.get(n.outputVar) ?? facts.shapes.get(n.outputVar);
    if (f) {
      // SketchObject.Shape 是平面线框/面，FreeCAD 报 Volume=0；只比 bbox（及后续几何）。
      const volume = n.type === 'Sketcher::SketchObject' ? 0 : f.volume;
      const bboxDegenerate = f.bbox.every((c) => Math.abs(c) < 1e-12);
      // 无厚度平面/曲线不是实体：faijs 三角网格体积会把平面三角形误算成非零（实测 face translate → 333.33），FreeCAD Volume=0。
      const flat = f.bbox[3] - f.bbox[0] < 1e-9 || f.bbox[4] - f.bbox[1] < 1e-9 || f.bbox[5] - f.bbox[2] < 1e-9;
      const omitBbox = n.type === 'Sketcher::SketchObject' || (n.type === 'Part::Compound' && containsSketch.has(n.name));
      expected[n.name] = bboxDegenerate && volume < 1e-9
        ? { volume: 0 }
        : { volume: flat ? 0 : volume, ...(omitBbox ? {} : { bbox: f.bbox }) };
    }
  }
  return { bytes, ledger: model.ledger, documentXml, entries, model, expected };
}

export { FcGapError };
export type { FcLedger, FcModel };