/**
 * 写侧校验：
 * 1) 静态自读回：用本仓现有 FCStd 读层（parseDocumentXml / parseSketchObject）读自己写出的
 *    Document.xml，核对对象/链接/草图约束；核对 zip 成员与 Shape 缓存引用。
 * 2) FreeCAD headless 重算校验（可选，检测到 freecadcmd 时启用）：打开 .FCStd、touch 全部对象、
 *    recompute，逐对象比对 volume/bbox —— 验证发射的属性确实能被 FreeCAD 重算成同一几何。
 */
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
      if ((p.tag === 'link' || p.tag === 'hiddenLink') && p.value && !names.has(p.value)) {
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

/** 找本机 freecadcmd（env FREECADCMD 优先，其次常见安装位置）。 */
export function findFreeCadCmd(): string | undefined {
  if (process.env.FREECADCMD && existsSync(process.env.FREECADCMD)) return process.env.FREECADCMD;
  const candidates: string[] = [];
  const local = process.env.LOCALAPPDATA;
  if (local) {
    const programs = join(local, 'Programs');
    if (existsSync(programs)) {
      for (const d of readdirSync(programs)) {
        if (/^FreeCAD/i.test(d)) {
          candidates.push(join(programs, d, 'bin', 'freecadcmd.exe'));
          candidates.push(join(programs, d, 'bin', 'FreeCADCmd.exe'));
        }
      }
    }
  }
  for (const root of [process.env.ProgramFiles, process.env['ProgramFiles(x86)']]) {
    if (!root) continue;
    if (existsSync(root)) {
      for (const d of readdirSync(root)) {
        if (/^FreeCAD/i.test(d)) {
          candidates.push(join(root, d, 'bin', 'freecadcmd.exe'));
          candidates.push(join(root, d, 'bin', 'FreeCADCmd.exe'));
        }
      }
    }
  }
  return candidates.find((p) => existsSync(p));
}

const FC_VERIFY_SCRIPT = `import os, json
import FreeCAD

path = os.environ['FC_VERIFY_FILE']
doc = FreeCAD.openDocument(path)
for o in doc.Objects:
    try:
        o.touch()
    except Exception:
        pass
doc.recompute()
res = {}
for o in doc.Objects:
    entry = {'type': o.TypeId}
    sh = getattr(o, 'Shape', None)
    try:
        if sh is not None and not sh.isNull():
            try:
                bb = sh.optimalBoundingBox()
            except Exception:
                bb = sh.BoundBox
            try:
                entry['volume'] = sh.Volume
            except Exception:
                entry['volume'] = 0.0
            entry['bbox'] = [bb.XMin, bb.YMin, bb.ZMin, bb.XMax, bb.YMax, bb.ZMax]
        else:
            entry['null'] = True
    except Exception as e:
        entry['error'] = str(e)
    res[o.Name] = entry
print('FCVERIFY_JSON:' + json.dumps(res))
`;

export interface FreeCadExpected {
  volume: number;
  /** 1D 曲线在 faijs 侧无网格包围盒（全零），此时省略 bbox 只校验重算成功。 */
  bbox?: [number, number, number, number, number, number];
}

export interface FreeCadVerifyResult {
  ran: boolean;
  ok: boolean;
  problems: string[];
  report?: Record<string, { type?: string; volume?: number; bbox?: number[]; null?: boolean; error?: string }>;
}

/**
 * 用真实 FreeCAD 打开产物、强制 touch + recompute，比对期望几何。
 * 未检测到 freecadcmd 时返回 `{ran:false, ok:true}`（可选门禁）。
 */
export async function verifyWithFreeCad(
  bytes: Uint8Array,
  expected: Record<string, FreeCadExpected>,
  opts: { timeoutMs?: number; relTol?: number; absTol?: number } = {},
): Promise<FreeCadVerifyResult> {
  const exe = findFreeCadCmd();
  if (!exe) return { ran: false, ok: true, problems: [] };
  const dir = mkdtempSync(join(tmpdir(), 'faijs-fcstd-verify-'));
  try {
    const fcPath = join(dir, 'doc.FCStd');
    const scriptPath = join(dir, 'verify.py');
    writeFileSync(fcPath, bytes);
    writeFileSync(scriptPath, FC_VERIFY_SCRIPT);
    const stdout = await new Promise<string>((resolve, reject) => {
      execFile(exe, [scriptPath], {
        env: { ...process.env, FC_VERIFY_FILE: fcPath },
        timeout: opts.timeoutMs ?? 120000,
        maxBuffer: 16 * 1024 * 1024,
      }, (err, out, errOut) => {
        if (err) reject(new Error(`freecadcmd failed: ${err.message}\n${String(out)}\n${String(errOut)}`));
        else resolve(String(out));
      });
    });
    const line = stdout.split(/\r?\n/).find((l) => l.startsWith('FCVERIFY_JSON:'));
    if (!line) return { ran: true, ok: false, problems: ['freecadcmd produced no FCVERIFY_JSON output'] };
    const report = JSON.parse(line.slice('FCVERIFY_JSON:'.length)) as FreeCadVerifyResult['report'] & Record<string, { type?: string; volume?: number; bbox?: number[]; null?: boolean; error?: string }>;
    const problems: string[] = [];
    const relTol = opts.relTol ?? 0.01;
    const absTol = opts.absTol ?? 1e-3;
    for (const [name, exp] of Object.entries(expected)) {
      const got = report?.[name];
      if (!got) {
        problems.push(`FreeCAD report missing object ${name}`);
        continue;
      }
      if (got.null || got.error) {
        problems.push(`FreeCAD object ${name} has no valid shape${got.error ? `: ${got.error}` : ''}`);
        continue;
      }
      const vol = got.volume ?? 0;
      if (exp.volume > 1e-9) {
        const diff = Math.abs(vol - exp.volume);
        if (diff > Math.max(absTol, relTol * Math.max(Math.abs(vol), Math.abs(exp.volume)))) {
          problems.push(`volume mismatch for ${name}: FreeCAD ${vol.toFixed(4)} vs faijs ${exp.volume.toFixed(4)}`);
        }
      }
      // 草图跳过 bbox：FreeCAD 的 Sketch.Shape 包围盒包含构造几何，faijs 侧三角化只覆盖实线轮廓，
      // 两侧对同一份忠实几何给出的包围盒口径不同（非几何错误）。
      if (got.bbox && exp.bbox && got.type !== 'Sketcher::SketchObject') {
        for (let i = 0; i < 6; i++) {
          const d = Math.abs((got.bbox[i] ?? 0) - exp.bbox[i]!);
          if (d > Math.max(absTol, 0.02, 1e-3 * Math.max(1, Math.abs(exp.bbox[i]!)))) {
            problems.push(`bbox[${i}] mismatch for ${name}: FreeCAD ${got.bbox[i]} vs faijs ${exp.bbox[i]}`);
            break;
          }
        }
      }
    }
    return { ran: true, ok: problems.length === 0, problems, report };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}