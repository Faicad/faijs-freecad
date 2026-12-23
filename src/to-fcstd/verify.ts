/**
 * 开发期 FreeCAD 校验（仅测试/开发脚本引用；不进入浏览器/手机运行时依赖闭包）：
 * 用真实 freecadcmd 打开产物、touch 全部对象、recompute，逐对象比对 volume/bbox。
 * 纯静态自检已拆到 selfcheck.ts（convert.ts 运行时门禁只依赖 selfcheck.ts）。
 */
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

export { verifyFcstdDocument, verifyFcstdEntries } from './selfcheck.js';

/** 找本机 freecadcmd（env FREECADCMD 优先，其次常见安装位置）。 */
export function findFreeCadCmd(): string | undefined {
  if (process.env.FREECADCMD && existsSync(process.env.FREECADCMD)) return process.env.FREECADCMD;
  // Linux/macOS：freecadcmd 通常只出现在 PATH 里（发行版/PPA 包），先扫一遍。
  if (process.platform !== 'win32') {
    for (const dir of (process.env.PATH ?? '').split(delimiter)) {
      if (!dir) continue;
      for (const name of ['freecadcmd', 'FreeCADCmd']) {
        const p = join(dir, name);
        if (existsSync(p)) return p;
      }
    }
  }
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
                # 与 faijs 侧 OCCT BRepBndLib（纯几何、不依赖三角化）同口径；
                # 默认 useTriangulation=True 会按网格离散步长外扩包围盒。
                bb = sh.optimalBoundingBox(False)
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
          // exp.bbox 来自 faijs 三角化网格（linearDeflection ~0.1mm），而 FreeCAD 取
          // optimalBoundingBox：带圆角/曲面的形状两者可差 ~0.03mm（实测 005/006 语料 Fillet
          // 0.033mm，体积一致），故 bbox 容差取 0.05mm；非曲面错误通常远大于此。
          if (d > Math.max(absTol, 0.05, 1e-3 * Math.max(1, Math.abs(exp.bbox[i]!)))) {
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