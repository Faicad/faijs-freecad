/**
 * faijs → FCStd 转换管线：前端 → 转换期求值 → 规划（静态映射）→ 发射 → 自读回校验 → 打包。
 */
import { writeZipEntries } from '@faicad/faijs/io/zip';
import { analyzeFaijs } from './frontend.js';
import { rehearse } from './rehearse.js';
import { planFcstd } from './plan.js';
import { buildDocumentXml, type FcObjectXml } from './xml.js';
import { verifyFcstdDocument, verifyFcstdEntries } from './verify.js';
import type { FcLedger, FcModel, FcNode } from './ir.js';
import { FcGapError } from './ir.js';

export interface ConvertToFcstdOptions {
  /** 转换期参数覆盖（参数特化）。 */
  params?: Record<string, unknown>;
  /** 未映射 op 是否允许降级为 frozen Part::Feature（D1 默认严格 false）。 */
  allowFrozen?: boolean;
  /** 文档 Label（默认 'faijs'）。 */
  label?: string;
  /** 固定 CreationDate/Label 用于确定性测试。 */
  created?: string;
}

export interface ConvertToFcstdResult {
  bytes: Uint8Array;
  ledger: FcLedger;
  documentXml: string;
  entries: Record<string, Uint8Array>;
  model: FcModel;
  /** 每个有输出变量的节点的期望几何（来自转换期求值，供 FreeCAD 重算校验/报告）。 */
  expected: Record<string, { volume: number; bbox: [number, number, number, number, number, number] }>;
}

function toObjectXml(n: FcNode): FcObjectXml {
  return {
    type: n.type,
    name: n.name,
    props: n.props,
    extensions: n.type === 'Sketcher::SketchObject'
      ? [{ type: 'Part::AttachExtension', name: 'AttachExtension' }]
      : undefined,
  };
}

/**
 * 把一份 faijs 源码转换为 `.FCStd` 字节。
 *
 * - 静态映射表无法覆盖的语句默认抛 {@link FcGapError}（不产生半成品文件）；
 * - `allowFrozen: true` 时此类语句（单输出且有 BREP）降级为 `Part::Feature` 冻结形状并记账。
 */
export async function convertFaijsToFcstd(code: string, opts: ConvertToFcstdOptions = {}): Promise<ConvertToFcstdResult> {
  const frontend = analyzeFaijs(code, { params: opts.params });
  const facts = await rehearse(frontend.expandedCode, opts.params);
  if (facts.failedAt) {
    const f = facts.failedAt;
    throw new Error(`faijs execution failed at ${f.callee} (line ${f.lineNo ?? '?'}): ${f.message}`);
  }

  const model = planFcstd({ frontend, facts, options: { allowFrozen: opts.allowFrozen === true } });
  const documentXml = buildDocumentXml({
    label: opts.label ?? 'faijs',
    objects: model.nodes.map(toObjectXml),
    created: opts.created,
  });

  const entries: Record<string, Uint8Array> = { 'Document.xml': new TextEncoder().encode(documentXml) };
  for (const n of model.nodes) {
    if (n.brep) entries[`${n.name}.Shape.brp`] = new TextEncoder().encode(n.brep);
  }

  // 写后自读回校验（静态层级：结构/引用/草图约束合法性），不过不发货。
  const problems = [...(await verifyFcstdDocument(documentXml, model)), ...verifyFcstdEntries(entries)];
  if (problems.length > 0) {
    throw new Error(`faijs → FCStd self-verification failed: ${problems.join('; ')}`);
  }

  const bytes = writeZipEntries(entries);
  const expected: ConvertToFcstdResult['expected'] = {};
  for (const n of model.nodes) {
    if (!n.outputVar || n.fidelity === 'datum') continue;
    const f = facts.shapes.get(n.outputVar);
    if (f) expected[n.name] = { volume: f.volume, bbox: f.bbox };
  }
  return { bytes, ledger: model.ledger, documentXml, entries, model, expected };
}

export { FcGapError };
export type { FcLedger, FcModel };