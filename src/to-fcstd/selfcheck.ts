/**
 * 运行时静态自检（纯 TS，禁止子进程 / 文件系统系统模块 —— 浏览器/手机/Node 共用）。
 * 开发期 FreeCAD 重算校验在 verify.ts（仅测试/开发脚本引用）。
 */
import { parseDocumentXml } from '../document.js';
import { parseSketchObject } from '../sketch-parse.js';
import type { FcModel } from './ir.js';
import { isFreeCadConstraintType } from './xml.js';

/** 静态结构自检：返回问题列表（空 = 通过）。 */
export async function verifyFcstdDocument(xml: string, model: FcModel): Promise<string[]> {
  const problems: string[] = [];
  const parsed = await parseDocumentXml(xml);
  if (!parsed.ok) return [`Document.xml parse failed: ${parsed.error.message}`];
  const doc = parsed.value;

  const byName = new Map(doc.objects.map((o) => [o.name, o]));
  if (doc.objects.length !== model.nodes.length) {
    problems.push(`object count mismatch: parsed ${doc.objects.length}, model ${model.nodes.length}`);
  }
  const names = new Set(model.nodes.map((n) => n.name));
  for (const n of model.nodes) {
    const o = byName.get(n.name);
    if (!o) {
      problems.push(`missing object in Document.xml: ${n.name}`);
      continue;
    }
    if (o.type !== n.type) problems.push(`type mismatch for ${n.name}: parsed ${o.type}, model ${n.type}`);
    for (const [propName, p] of n.props) {
      if ((p.tag === 'link' || p.tag === 'xlink' || p.tag === 'hiddenLink') && p.value && !names.has(p.value)) {
        problems.push(`${n.name}.${propName} links unknown object ${p.value}`);
      }
      if (p.tag === 'linkList') {
        for (const v of p.value) if (v && !names.has(v)) problems.push(`${n.name}.${propName} links unknown object ${v}`);
      }
      if (p.tag === 'linkSub' && p.base && !names.has(p.base)) {
        problems.push(`${n.name}.${propName} links unknown object ${p.base}`);
      }
    }
    if (n.type === 'Sketcher::SketchObject') {
      const geoProp = o.properties.get('Geometry');
      const conProp = o.properties.get('Constraints');
      try {
        const sk = parseSketchObject(geoProp, conProp, false);
        const expGeoms = n.props.get('Geometry');
        const expCons = n.props.get('Constraints');
        const wantG = expGeoms && expGeoms.tag === 'geometryList' ? expGeoms.geoms.length : 0;
        const wantC = expCons && expCons.tag === 'constraintList' ? expCons.constraints.length : 0;
        if (sk.geoms.length !== wantG) problems.push(`sketch ${n.name} geometry count: parsed ${sk.geoms.length}, model ${wantG}`);
        if (sk.constraints.length !== wantC) problems.push(`sketch ${n.name} constraint count: parsed ${sk.constraints.length}, model ${wantC}`);
        for (const c of sk.constraints) {
          if (!isFreeCadConstraintType(c.type)) problems.push(`sketch ${n.name} has illegal constraint type ${c.type}`);
        }
      } catch (e) {
        problems.push(`sketch ${n.name} parse failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }
  return problems;
}

/** zip 成员自检：Shape 缓存引用必须存在且非空。 */
export function verifyFcstdEntries(entries: Record<string, Uint8Array>): string[] {
  const problems: string[] = [];
  const xmlBytes = entries['Document.xml'];
  if (!xmlBytes) return ['missing Document.xml'];
  const xml = new TextDecoder().decode(xmlBytes);
  const files = [...xml.matchAll(/<Part [^>]*file="([^"]+)"/g)].map((m) => m[1]!);
  for (const f of files) {
    const b = entries[f];
    if (!b || b.length === 0) problems.push(`missing or empty Shape cache member: ${f}`);
  }
  const filletFiles = [...xml.matchAll(/<FilletEdges file="([^"]+)"\/>/g)].map((m) => m[1]!);
  for (const f of filletFiles) {
    const b = entries[f];
    if (!b || b.length < 4) problems.push(`missing or empty FilletEdges member: ${f}`);
    else {
      const count = new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(0, true);
      if (b.length !== 4 + count * 24) problems.push(`malformed FilletEdges member ${f}: count=${count}, bytes=${b.length}`);
    }
  }
  for (const [k, v] of Object.entries(entries)) {
    if (k.endsWith('.brp') && v.length === 0) problems.push(`empty brp member: ${k}`);
  }
  return problems;
}