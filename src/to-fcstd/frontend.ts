/**
 * 前端：消费 faijs L0（expandChains + extractMetadata），产出带参数环境的语句表。
 * 不重写语法解析器——链式语句先由 faijs 的 expandChains 展开成逐步语句。
 */
import { expandChains, extractMetadata } from '@faicad/faijs/env-agnostic';

export interface FrontendLine {
  id: string;
  callee: string;
  namespace?: string;
  receiver?: string;
  positional: unknown[];
  args: Record<string, unknown>;
  outputs: string[];
  refs: string[];
  hasComputedArgs: boolean;
}

export interface FrontendArgSource {
  stmtId: string;
  path: string;
  text: string;
  params: string[];
  refs: string[];
  isExpression: boolean;
}

export interface FrontendResult {
  /** 展开链式调用后的源码（rehearsal 执行这份）。 */
  expandedCode: string;
  /** 应用 --params 覆盖后的执行源码（行号不变；几何求值与参数值一致）。 */
  specializedCode: string;
  lines: FrontendLine[];
  /** 参数名 → 可静态解析的数值/布尔/字符串值（含转换期 --params 覆盖）。 */
  paramValues: Record<string, number | string | boolean>;
  /** 顶层参数声明 RHS 源码文本（用于表达式提升）。 */
  paramRhs: Record<string, string>;
  /** 每个实参的源码来源（metadata.argSources）：stmtId + path → 表达式文本。 */
  argSources: FrontendArgSource[];
  /** 顶层 keep 的变量名。 */
  keep: string[];
}

type HostRefLike = { kind?: string; name?: string };

function isHostRef(v: unknown): v is HostRefLike {
  if (!v || typeof v !== 'object') return false;
  const k = (v as { kind?: unknown }).kind;
  return typeof k === 'string' && k.endsWith('-ref');
}

/** 极简算术求值器：数字/参数名/Math.PI/+ - * / 括号/单位常量。判不了返回 undefined（→ gap）。 */
function evalScalarExpr(expr: string, env: Record<string, number | string | boolean>): number | undefined {
  let i = 0;
  const s = expr.trim();
  const skip = () => {
    while (i < s.length && /\s/.test(s[i]!)) i++;
  };
  function parseExpr(): number | undefined {
    let left = parseTerm();
    if (left === undefined) return undefined;
    for (;;) {
      skip();
      const ch = s[i];
      if (ch === '+' || ch === '-') {
        i++;
        const right = parseTerm();
        if (right === undefined) return undefined;
        left = ch === '+' ? left + right : left - right;
      } else return left;
    }
  }
  function parseTerm(): number | undefined {
    let left = parseFactor();
    if (left === undefined) return undefined;
    for (;;) {
      skip();
      const ch = s[i];
      if (ch === '*' || ch === '/') {
        i++;
        const right = parseFactor();
        if (right === undefined) return undefined;
        left = ch === '*' ? left * right : left / right;
      } else return left;
    }
  }
  function parseFactor(): number | undefined {
    skip();
    if (s[i] === '-') {
      i++;
      const v = parseFactor();
      return v === undefined ? undefined : -v;
    }
    if (s[i] === '+') {
      i++;
      return parseFactor();
    }
    if (s[i] === '(') {
      i++;
      const v = parseExpr();
      skip();
      if (s[i] !== ')') return undefined;
      i++;
      return v;
    }
    const num = /^\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(s.slice(i));
    if (num) {
      i += num[0].length;
      return Number(num[0]);
    }
    const id = /^[A-Za-z_$][A-Za-z0-9_$.]*/.exec(s.slice(i));
    if (id) {
      i += id[0].length;
      const name = id[0];
      if (name === 'Math.PI') return Math.PI;
      if (name === 'MM') return 1;
      if (name === 'DEGREE') {
        skip();
        if (s[i] !== '(') return Math.PI / 180;
        i++;
        const arg = parseExpr();
        skip();
        if (arg === undefined || s[i] !== ')') return undefined;
        i++;
        return (arg * Math.PI) / 180;
      }
      if (name === 'RADIAN') {
        skip();
        if (s[i] !== '(') return 1;
        i++;
        const arg = parseExpr();
        skip();
        if (arg === undefined || s[i] !== ')') return undefined;
        i++;
        return arg;
      }
      if (name === 'toRadians' || name === 'toDegrees') {
        skip();
        if (s[i] !== '(') return undefined;
        i++;
        const arg = parseExpr();
        skip();
        if (arg === undefined || s[i] !== ')') return undefined;
        i++;
        return name === 'toRadians' ? (arg * Math.PI) / 180 : (arg * 180) / Math.PI;
      }
      const v = env[name];
      return typeof v === 'number' ? v : undefined;
    }
    return undefined;
  }
  const v = parseExpr();
  skip();
  if (v === undefined || i !== s.length) return undefined;
  return v;
}

/** 从展开后的源码取每个参数声明的 RHS 文本。 */
function extractParamRhs(code: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const rawLine of code.split(/\r?\n/)) {
    const m = /^\s*(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*(.+?)\s*;?\s*$/.exec(rawLine);
    if (m) out.set(m[1]!, m[2]!);
  }
  return out;
}

export interface FrontendOptions {
  /** 转换期参数覆盖（参数特化）。 */
  params?: Record<string, unknown>;
}

/** 把显式 --params 覆盖的标量参数声明行改写为覆盖值（保持行数不变）。 */
function specializeParamLines(code: string, params: string[], overrides?: Record<string, unknown>): string {
  if (!overrides) return code;
  const names = new Set(params.filter((n) => {
    const v = overrides[n];
    return typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean';
  }));
  if (names.size === 0) return code;
  return code.split('\n').map((line) => {
    const m = line.match(/^(\s*)(export\s+)?(const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*[^,;]+;?\s*$/);
    if (!m || !names.has(m[4]!)) return line;
    return `${m[1]}${m[2] ?? ''}const ${m[4]} = ${JSON.stringify(overrides[m[4]!])}`;
  }).join('\n');
}

/**
 * 解析 faijs 源码为转换前端结果。
 */
export function analyzeFaijs(code: string, opts: FrontendOptions = {}): FrontendResult {
  const expandedCode = expandChains(code).code;
  // 与核心运行时 extractMetadata 的 knownNames 对齐：内置 cad、网格面 cad_mesh
  // 以及 fai/occt/smlib。遗漏 cad 会让合法表达式（如 cad.pmiGeneralNotes(x)[0]）
  // 被误判为 unknown identifier "cad" in expression。
  const md = extractMetadata(expandedCode, { namespaces: ['cad', 'cad_mesh', 'fai', 'occt', 'smlib'] });
  const rhs = extractParamRhs(expandedCode);

  // 参数环境：先按声明顺序解析字面量，再叠加 --params 覆盖，最后对计算型参数求值（迭代到不动点）。
  const paramValues: Record<string, number | string | boolean> = {};
  for (const p of md.params) {
    if (p.value !== undefined && p.value !== null) {
      if (typeof p.value === 'number' || typeof p.value === 'string' || typeof p.value === 'boolean') {
        paramValues[p.name] = p.value;
      }
    }
  }
  if (opts.params) {
    for (const [k, v] of Object.entries(opts.params)) {
      if (typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean') paramValues[k] = v;
    }
  }
  // 计算型参数（value 缺省）按源码 RHS 做一次算术求值（迭代到不动点，覆盖前向引用）。
  const computed = md.params.filter((p) => p.value === undefined || p.value === null);
  for (let pass = 0; pass < 4 && computed.length > 0; pass++) {
    let progressed = false;
    for (const p of computed) {
      if (p.name in paramValues) continue;
      const src = rhs.get(p.name);
      if (!src) continue;
      const v = evalScalarExpr(src, paramValues);
      if (v !== undefined) {
        paramValues[p.name] = v;
        progressed = true;
      }
    }
    if (!progressed) break;
  }
  const specializedCode = specializeParamLines(expandedCode, md.params.map((p) => p.name), opts.params);

  const lines: FrontendLine[] = md.lines.map((l) => {
    const anyLine = l as unknown as { receiver?: string; namespace?: string };
    return {
      id: l.id,
      callee: l.callee,
      namespace: anyLine.namespace,
      receiver: anyLine.receiver,
      positional: (l.positional ?? []) as unknown[],
      args: (l.args ?? {}) as Record<string, unknown>,
      outputs: [...(l.outputs ?? [])],
      refs: [...(l.refs ?? [])],
      hasComputedArgs: !!l.hasComputedArgs,
    };
  });

  const keep: string[] = [];
  for (const k of (md.keep ?? []) as unknown[]) {
    if (typeof k === 'string') keep.push(k);
    else if (k && typeof k === 'object') {
      const name = (k as { name?: string; target?: string }).name ?? (k as { target?: string }).target;
      if (name) keep.push(name);
    }
  }

  const rawArgSources = ((md as unknown as { argSources?: unknown[] }).argSources ?? []);
  const argSources: FrontendArgSource[] = [];
  for (const raw of rawArgSources) {
    if (!raw || typeof raw !== 'object') continue;
    const r = raw as Record<string, unknown>;
    if (typeof r.stmtId !== 'string' || typeof r.path !== 'string' || typeof r.text !== 'string') continue;
    argSources.push({
      stmtId: r.stmtId,
      path: r.path,
      text: r.text,
      params: Array.isArray(r.params) ? r.params.filter((x): x is string => typeof x === 'string') : [],
      refs: Array.isArray(r.refs) ? r.refs.filter((x): x is string => typeof x === 'string') : [],
      isExpression: r.isExpression === true,
    });
  }

  return { expandedCode, specializedCode, lines, paramValues, paramRhs: Object.fromEntries(rhs), argSources, keep };
}

export { isHostRef, evalScalarExpr };