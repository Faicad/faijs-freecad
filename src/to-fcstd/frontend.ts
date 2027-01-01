/**
 * 前端：消费 faijs L0（expandChains + extractMetadata），产出带参数环境的语句表。
 * 不重写语法解析器——链式语句先由 faijs 的 expandChains 展开成逐步语句。
 */
import { expandChains, extractMetadata } from '@faicad/faijs/env-agnostic';
import { parse as acornParse } from 'acorn';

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
  /**
   * 顶层纯别名声明 `let a = b;`（b 为裸标识符）。FCStd→faijs 生成的模块终端会写
   * `let assembly = LinearPattern;` 再被入口 import，分析器的语句表不含这种无调用
   * 语句，转换期需要单独拿到才能把别名解析回目标形状变量。
   */
  aliases: { name: string; target: string }[];
}

type HostRefLike = { kind?: string; name?: string };

function isHostRef(v: unknown): v is HostRefLike {
  if (!v || typeof v !== 'object') return false;
  const k = (v as { kind?: unknown }).kind;
  return typeof k === 'string' && k.endsWith('-ref');
}

type AstNode = Record<string, any>;
export type StaticEvalResult = { ok: true; value: unknown } | { ok: false };

const BLOCKED_PROPS = new Set(['__proto__', 'prototype', 'constructor']);
const MATH_FUNCS: Record<string, (...args: number[]) => number> = {
  abs: Math.abs, acos: Math.acos, asin: Math.asin, atan: Math.atan, atan2: Math.atan2,
  ceil: Math.ceil, cos: Math.cos, exp: Math.exp, floor: Math.floor, hypot: Math.hypot,
  log: Math.log, log10: Math.log10, max: Math.max, min: Math.min, pow: Math.pow,
  round: Math.round, sign: Math.sign, sin: Math.sin, sqrt: Math.sqrt, tan: Math.tan,
  trunc: Math.trunc,
};

/** 安全哨兵：全局构造器/函数或闭包，只允许白名单调用，不暴露宿主对象。 */
interface FnSentinel { __fn: (args: unknown[], scope: Record<string, unknown>) => StaticEvalResult }
function isFnSentinel(v: unknown): v is FnSentinel {
  return !!v && typeof v === 'object' && typeof (v as FnSentinel).__fn === 'function';
}
interface GlobalSentinel { __global: 'Math' | 'Object' | 'Array' }
function isGlobalSentinel(v: unknown): v is GlobalSentinel {
  return !!v && typeof v === 'object' && typeof (v as GlobalSentinel).__global === 'string';
}

function bindPatternNames(pattern: AstNode | undefined, value: unknown, scope: Record<string, unknown>): boolean {
  if (!pattern) return true;
  if (pattern.type === 'Identifier') {
    scope[String(pattern.name)] = value;
    return true;
  }
  if (pattern.type === 'AssignmentPattern') {
    if (value !== undefined) return bindPatternNames(pattern.left, value, scope);
    const def = evalAst(pattern.right, scope, 1);
    return def.ok && bindPatternNames(pattern.left, def.value, scope);
  }
  if (pattern.type === 'ObjectPattern' && value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    for (const prop of (pattern.properties ?? []) as AstNode[]) {
      if (prop.type === 'RestElement') {
        const rest: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(obj)) if (!BLOCKED_PROPS.has(k)) rest[k] = v;
        if (!bindPatternNames(prop.argument, rest, scope)) return false;
        continue;
      }
      const keyNode = prop.key;
      const key = keyNode.type === 'Identifier' ? keyNode.name : keyNode.value;
      if (typeof key !== 'string' || BLOCKED_PROPS.has(key)) return false;
      if (!bindPatternNames(prop.value, obj[key], scope)) return false;
    }
    return true;
  }
  if (pattern.type === 'ArrayPattern' && Array.isArray(value)) {
    for (let i = 0; i < ((pattern.elements ?? []) as unknown[]).length; i++) {
      const el = (pattern.elements as unknown[])[i] as AstNode | null;
      if (!el) continue;
      if (el.type === 'RestElement') {
        if (!bindPatternNames(el.argument, value.slice(i), scope)) return false;
        break;
      }
      if (!bindPatternNames(el, value[i], scope)) return false;
    }
    return true;
  }
  return false;
}

function makeArrowFn(node: AstNode, closure: Record<string, unknown>): FnSentinel {
  return {
    __fn: (args, callScope) => {
      const local = Object.assign(Object.create(null), closure, callScope);
      const params = (node.params ?? []) as AstNode[];
      for (let i = 0; i < params.length; i++) {
        if (!bindPatternNames(params[i], args[i], local)) return { ok: false };
      }
      if (node.body?.type !== 'BlockStatement') return evalAst(node.body, local, 1);
      const body = (node.body.body ?? []) as AstNode[];
      for (const stmt of body) {
        if (stmt.type === 'ReturnStatement') {
          return stmt.argument ? evalAst(stmt.argument, local, 1) : { ok: true, value: undefined };
        }
        if (stmt.type === 'VariableDeclaration') {
          if (!execSimpleDeclaration(stmt, local, 1)) return { ok: false };
          continue;
        }
        return { ok: false };
      }
      return { ok: true, value: undefined };
    },
  };
}

function execSimpleDeclaration(stmt: AstNode, scope: Record<string, unknown>, depth: number): boolean {
  for (const decl of (stmt.declarations ?? []) as AstNode[]) {
    if (!decl.init) {
      if (!bindPatternNames(decl.id, undefined, scope)) return false;
      continue;
    }
    const r = evalAst(decl.init, scope, depth + 1);
    if (!r.ok) return false;
    if (!bindPatternNames(decl.id, r.value, scope)) return false;
  }
  return true;
}

function safeGet(obj: unknown, key: unknown): StaticEvalResult {
  if (typeof key !== 'string' && typeof key !== 'number') return { ok: false };
  if (typeof key === 'string' && BLOCKED_PROPS.has(key)) return { ok: false };
  if (Array.isArray(obj)) {
    if (key === 'length') return { ok: true, value: obj.length };
    if (typeof key === 'string' && /^\d+$/.test(key)) return { ok: true, value: obj[Number(key)] };
    if (typeof key === 'number') return { ok: true, value: obj[key] };
    return { ok: false };
  }
  if (typeof obj === 'string' || typeof obj === 'number' || typeof obj === 'boolean') {
    if (key === 'length' && typeof obj === 'string') return { ok: true, value: obj.length };
    if (key === 'toString' || key === 'toFixed' || key === 'trim' || key === 'split'
      || key === 'toUpperCase' || key === 'toLowerCase') return { ok: true, value: { __fn: (args: unknown[]) => callValueMethod(obj, key, args) } };
    return { ok: false };
  }
  if (obj && typeof obj === 'object') {
    const rec = obj as Record<string, unknown>;
    if (Object.prototype.hasOwnProperty.call(rec, key)) return { ok: true, value: rec[key] };
    return { ok: true, value: undefined };
  }
  return { ok: false };
}

function callValueMethod(obj: unknown, method: string, args: unknown[]): StaticEvalResult {
  try {
    if (method === 'toString') return { ok: true, value: String(obj) };
    if (method === 'toFixed' && typeof obj === 'number') return { ok: true, value: obj.toFixed(Number(args[0] ?? 0)) };
    if (typeof obj === 'string') {
      if (method === 'trim') return { ok: true, value: obj.trim() };
      if (method === 'split') return { ok: true, value: obj.split(String(args[0] ?? '')) };
      if (method === 'toUpperCase') return { ok: true, value: obj.toUpperCase() };
      if (method === 'toLowerCase') return { ok: true, value: obj.toLowerCase() };
    }
    return { ok: false };
  } catch {
    return { ok: false };
  }
}

function evalAst(node: AstNode | undefined, scope: Record<string, unknown>, depth: number): StaticEvalResult {
  if (!node || depth > 40) return { ok: false };
  switch (node.type) {
    case 'Literal':
      return { ok: true, value: node.value };
    case 'Identifier': {
      const name = String(node.name);
      if (name === 'undefined') return { ok: true, value: undefined };
      if (name === 'NaN') return { ok: true, value: NaN };
      if (name === 'Infinity') return { ok: true, value: Infinity };
      if (name === 'Math') return { ok: true, value: { __global: 'Math' } };
      if (name === 'Object') return { ok: true, value: { __global: 'Object' } };
      if (name === 'Array') return { ok: true, value: { __global: 'Array' } };
      if (name in scope) return { ok: true, value: scope[name] };
      if (name === 'DEGREE') return { ok: true, value: { __fn: ([x]: unknown[]) => {
        const n = Number(x);
        return Number.isFinite(n) ? { ok: true, value: (n * Math.PI) / 180 } : { ok: false };
      } } };
      if (name === 'RADIAN') return { ok: true, value: { __fn: ([x]: unknown[]) => {
        const n = Number(x);
        return Number.isFinite(n) ? { ok: true, value: n } : { ok: false };
      } } };
      if (name === 'toRadians' || name === 'toDegrees') return { ok: true, value: { __fn: ([x]: unknown[]) => {
        const n = Number(x);
        if (!Number.isFinite(n)) return { ok: false };
        return { ok: true, value: name === 'toRadians' ? (n * Math.PI) / 180 : (n * 180) / Math.PI };
      } } };
      if (name === 'Number' || name === 'String' || name === 'Boolean') {
        return { ok: true, value: { __fn: ([x]: unknown[]) => {
          try {
            const v = name === 'Number' ? Number(x) : name === 'String' ? String(x) : Boolean(x);
            return { ok: true, value: v };
          } catch { return { ok: false }; }
        } } };
      }
      if (name === 'parseInt' || name === 'parseFloat' || name === 'isNaN' || name === 'isFinite') {
        return { ok: true, value: { __fn: (args: unknown[]) => {
          try {
            const first = args[0] as string | number;
            const v = name === 'parseInt' ? Number.parseInt(String(first), args[1] === undefined ? undefined : Number(args[1]))
              : name === 'parseFloat' ? Number.parseFloat(String(first))
              : name === 'isNaN' ? Number.isNaN(Number(first)) : Number.isFinite(Number(first));
            return { ok: true, value: v };
          } catch { return { ok: false }; }
        } } };
      }
      if (Object.prototype.hasOwnProperty.call(scope, name)) return { ok: true, value: scope[name] };
      return { ok: false };
    }
    case 'ArrayExpression': {
      const out: unknown[] = [];
      for (const el of (node.elements ?? []) as (AstNode | null)[]) {
        if (!el) { out.push(undefined); continue; }
        if (el.type === 'SpreadElement') {
          const r = evalAst(el.argument, scope, depth + 1);
          if (!r.ok || !Array.isArray(r.value)) return { ok: false };
          out.push(...r.value);
          continue;
        }
        const r = evalAst(el, scope, depth + 1);
        if (!r.ok) return { ok: false };
        out.push(r.value);
      }
      return { ok: true, value: out };
    }
    case 'ObjectExpression': {
      const out: Record<string, unknown> = {};
      for (const prop of (node.properties ?? []) as AstNode[]) {
        if (prop.type === 'SpreadElement') {
          const r = evalAst(prop.argument, scope, depth + 1);
          if (!r.ok || !r.value || typeof r.value !== 'object') return { ok: false };
          Object.assign(out, r.value);
          continue;
        }
        const keyNode = prop.key;
        const key = keyNode.type === 'Identifier' && !prop.computed ? keyNode.name : keyNode.type === 'Literal' ? keyNode.value : undefined;
        if (typeof key !== 'string' || BLOCKED_PROPS.has(key)) return { ok: false };
        const r = evalAst(prop.value, scope, depth + 1);
        if (!r.ok) return { ok: false };
        out[key] = r.value;
      }
      return { ok: true, value: out };
    }
    case 'TemplateLiteral': {
      let out = '';
      const exprs = (node.expressions ?? []) as AstNode[];
      const quasis = (node.quasis ?? []) as AstNode[];
      for (let i = 0; i < quasis.length; i++) {
        out += String(quasis[i]?.value?.cooked ?? '');
        if (i < exprs.length) {
          const r = evalAst(exprs[i], scope, depth + 1);
          if (!r.ok) return { ok: false };
          out += String(r.value);
        }
      }
      return { ok: true, value: out };
    }
    case 'UnaryExpression': {
      const r = evalAst(node.argument, scope, depth + 1);
      if (!r.ok) return { ok: false };
      const v = r.value;
      if (node.operator === '-') return { ok: true, value: -Number(v) };
      if (node.operator === '+') return { ok: true, value: Number(v) };
      if (node.operator === '!') return { ok: true, value: !v };
      if (node.operator === '~') return { ok: true, value: ~Number(v) };
      if (node.operator === 'typeof') return { ok: true, value: typeof v };
      return { ok: false };
    }
    case 'BinaryExpression': {
      const l = evalAst(node.left, scope, depth + 1);
      if (!l.ok) return { ok: false };
      const r = evalAst(node.right, scope, depth + 1);
      if (!r.ok) return { ok: false };
      const a = l.value as any; const b = r.value as any;
      switch (node.operator) {
        case '+': return { ok: true, value: a + b };
        case '-': return { ok: true, value: a - b };
        case '*': return { ok: true, value: a * b };
        case '/': return { ok: true, value: a / b };
        case '%': return { ok: true, value: a % b };
        case '**': return { ok: true, value: a ** b };
        case '<': return { ok: true, value: a < b };
        case '<=': return { ok: true, value: a <= b };
        case '>': return { ok: true, value: a > b };
        case '>=': return { ok: true, value: a >= b };
        case '==': return { ok: true, value: a == b };
        case '!=': return { ok: true, value: a != b };
        case '===': return { ok: true, value: a === b };
        case '!==': return { ok: true, value: a !== b };
        case '&': return { ok: true, value: Number(a) & Number(b) };
        case '|': return { ok: true, value: Number(a) | Number(b) };
        case '^': return { ok: true, value: Number(a) ^ Number(b) };
        default: return { ok: false };
      }
    }
    case 'LogicalExpression': {
      const l = evalAst(node.left, scope, depth + 1);
      if (!l.ok) return { ok: false };
      if (node.operator === '&&') return l.value ? evalAst(node.right, scope, depth + 1) : l;
      if (node.operator === '||') return l.value ? l : evalAst(node.right, scope, depth + 1);
      if (node.operator === '??') return l.value !== null && l.value !== undefined ? l : evalAst(node.right, scope, depth + 1);
      return { ok: false };
    }
    case 'ConditionalExpression': {
      const c = evalAst(node.test, scope, depth + 1);
      if (!c.ok) return { ok: false };
      return evalAst(c.value ? node.consequent : node.alternate, scope, depth + 1);
    }
    case 'SequenceExpression': {
      let last: StaticEvalResult = { ok: true, value: undefined };
      for (const e of (node.expressions ?? []) as AstNode[]) {
        last = evalAst(e, scope, depth + 1);
        if (!last.ok) return last;
      }
      return last;
    }
    case 'ChainExpression':
      return evalAst(node.expression, scope, depth + 1);
    case 'MemberExpression': {
      if (node.object?.type === 'Identifier') {
        const objName = String(node.object.name);
        if (objName === 'Math' || objName === 'Object' || objName === 'Array') {
          let key: unknown;
          if (node.computed) {
            const k = evalAst(node.property, scope, depth + 1);
            if (!k.ok) return { ok: false };
            key = k.value;
          } else key = node.property?.name;
          if (typeof key !== 'string' || BLOCKED_PROPS.has(key)) return { ok: false };
          if (objName === 'Math') {
            if (key === 'PI') return { ok: true, value: Math.PI };
            if (key === 'E') return { ok: true, value: Math.E };
            const f = MATH_FUNCS[key];
            return f ? { ok: true, value: { __fn: (args: unknown[]) => {
              try {
                const nums = args.map(Number);
                if (nums.some((n: number) => Number.isNaN(n))) return { ok: false };
                return { ok: true, value: f(...nums) };
              } catch { return { ok: false }; }
            } } } : { ok: false };
          }
          if (objName === 'Object') {
            if (key === 'keys' || key === 'values' || key === 'entries') {
              return { ok: true, value: { __fn: ([x]: unknown[]) => {
                if (!x || typeof x !== 'object') return { ok: false };
                if (key === 'keys') return { ok: true, value: Object.keys(x) };
                if (key === 'values') return { ok: true, value: Object.values(x) };
                return { ok: true, value: Object.entries(x) };
              } } };
            }
            return { ok: false };
          }
          if (objName === 'Array') {
            if (key === 'isArray') return { ok: true, value: { __fn: ([x]: unknown[]) => ({ ok: true, value: Array.isArray(x) }) } };
            if (key === 'from') return { ok: true, value: { __fn: ([x, fn]: unknown[]) => {
              try {
                const arr = Array.from(x as Iterable<unknown>);
                if (fn === undefined) return { ok: true, value: arr };
                if (!isFnSentinel(fn)) return { ok: false };
                const out: unknown[] = [];
                for (let i = 0; i < arr.length; i++) {
                  const r = fn.__fn([arr[i], i], scope);
                  if (!r.ok) return r;
                  out.push(r.value);
                }
                return { ok: true, value: out };
              } catch { return { ok: false }; }
            } } };
            return { ok: false };
          }
        }
      }
      const obj = evalAst(node.object, scope, depth + 1);
      if (!obj.ok) return { ok: false };
      if (isGlobalSentinel(obj.value)) {
        // 全局哨兵仅允许在 CallExpression 路径中整段解析；单独取成员不暴露宿主实现。
        return { ok: false };
      }
      let key: unknown;
      if (node.computed) {
        const k = evalAst(node.property, scope, depth + 1);
        if (!k.ok) return { ok: false };
        key = k.value;
      } else key = node.property?.name;
      if (typeof key === 'string' && Array.isArray(obj.value)) {
        if (['map', 'filter', 'reduce', 'some', 'every', 'find', 'join', 'includes', 'indexOf', 'slice', 'concat'].includes(key)) {
          return { ok: true, value: { __fn: (args: unknown[]) => callArrayMethod(obj.value as unknown[], key, args) } };
        }
      }
      return safeGet(obj.value, key);
    }
    case 'CallExpression': {
      // 全局构造器调用（Number/String/Boolean/parseInt…）与命名空间方法（Math.max、Object.keys…）
      let callee = evalAst(node.callee, scope, depth + 1);
      if (!callee.ok && node.callee?.type === 'MemberExpression') {
        // 数组/字符串实例方法：先求对象，再走 MemberExpression 的实例方法分支
        callee = evalAst(node.callee, scope, depth + 1);
      }
      if (!callee.ok || !isFnSentinel(callee.value)) return { ok: false };
      const args: unknown[] = [];
      for (const a of (node.arguments ?? []) as AstNode[]) {
        if (a.type === 'SpreadElement') {
          const r = evalAst(a.argument, scope, depth + 1);
          if (!r.ok || !Array.isArray(r.value)) return { ok: false };
          args.push(...r.value);
          continue;
        }
        const r = evalAst(a, scope, depth + 1);
        if (!r.ok) return { ok: false };
        args.push(r.value);
      }
      return callee.value.__fn(args, scope);
    }
    case 'ArrowFunctionExpression':
    case 'FunctionExpression':
      return { ok: true, value: makeArrowFn(node, scope) };
    case 'AssignmentPattern': {
      // 仅用于参数默认值；作为普通表达式不支持
      return { ok: false };
    }
    default:
      return { ok: false };
  }
}

function callArrayMethod(arr: unknown[], method: string, args: unknown[]): StaticEvalResult {
  try {
    if (method === 'join') return { ok: true, value: arr.join(args[0] === undefined ? ',' : String(args[0])) };
    if (method === 'includes') return { ok: true, value: arr.includes(args[0]) };
    if (method === 'indexOf') return { ok: true, value: arr.indexOf(args[0]) };
    if (method === 'slice') return { ok: true, value: arr.slice(args[0] as number | undefined, args[1] as number | undefined) };
    if (method === 'concat') return { ok: true, value: arr.concat(...(args as unknown[][])) };
    const fn = args[0];
    if (!isFnSentinel(fn)) return { ok: false };
    if (method === 'map') {
      const out: unknown[] = [];
      for (let i = 0; i < arr.length; i++) {
        const r = fn.__fn([arr[i], i, arr], {});
        if (!r.ok) return r;
        out.push(r.value);
      }
      return { ok: true, value: out };
    }
    if (method === 'filter') {
      const out: unknown[] = [];
      for (let i = 0; i < arr.length; i++) {
        const r = fn.__fn([arr[i], i, arr], {});
        if (!r.ok) return r;
        if (r.value) out.push(arr[i]);
      }
      return { ok: true, value: out };
    }
    if (method === 'some' || method === 'every' || method === 'find') {
      for (let i = 0; i < arr.length; i++) {
        const r = fn.__fn([arr[i], i, arr], {});
        if (!r.ok) return r;
        if (method === 'some' && r.value) return { ok: true, value: true };
        if (method === 'every' && !r.value) return { ok: true, value: false };
        if (method === 'find' && r.value) return { ok: true, value: arr[i] };
      }
      return { ok: true, value: method === 'some' ? false : method === 'every' ? true : undefined };
    }
    if (method === 'reduce') {
      if (args.length < 1 || !isFnSentinel(args[0])) return { ok: false };
      const reducer = args[0];
      let acc = args.length > 1 ? args[1] : arr[0];
      const start = args.length > 1 ? 0 : 1;
      for (let i = start; i < arr.length; i++) {
        const r = reducer.__fn([acc, arr[i], i, arr], {});
        if (!r.ok) return r;
        acc = r.value;
      }
      return { ok: true, value: acc };
    }
    return { ok: false };
  } catch {
    return { ok: false };
  }
}

/** 安全的静态表达式求值器：支持字面量/数组/对象、成员与下标访问、三元与比较、
 * Math/Number/String/Boolean/parseInt/Object.keys/Array.from 及简单数组方法。
 * 判不了返回 {ok:false}（→ gap），绝不执行任意脚本代码。 */
export function evalStaticExpr(expr: string, env: Record<string, unknown>): StaticEvalResult {
  let program: unknown;
  try {
    program = acornParse(`(${expr})`, { ecmaVersion: 'latest' });
  } catch {
    return { ok: false };
  }
  const stmt = ((program as { body?: unknown[] }).body?.[0]) as AstNode | undefined;
  if (!stmt || stmt.type !== 'ExpressionStatement') return { ok: false };
  return evalAst(stmt.expression, Object.assign(Object.create(null), env), 0);
}

function evalScalarExpr(expr: string, env: Record<string, number | string | boolean>): number | undefined {
  const r = evalStaticExpr(expr, env);
  return r.ok && typeof r.value === 'number' && Number.isFinite(r.value) ? r.value : undefined;
}

function parseScriptAst(code: string): { body?: unknown[] } | null {
  for (const sourceType of ['module', 'script'] as const) {
    try {
      return acornParse(code, { ecmaVersion: 'latest', sourceType, allowAwaitOutsideFunction: true, allowReturnOutsideFunction: true }) as { body?: unknown[] };
    } catch { /* try next */ }
  }
  return null;
}

function chainRootName(node: unknown): string | null {
  let cur = node as Record<string, any> | undefined;
  while (cur) {
    if (cur.type === 'CallExpression') cur = cur.callee;
    else if (cur.type === 'MemberExpression') cur = cur.object;
    else break;
  }
  return cur && cur.type === 'Identifier' ? String(cur.name) : null;
}

/**
 * 把参数位置里嵌套的 cad 链（`cad.translate(cad.beginSketch(...).circle(3).build(), ...)`）
 * 提升到语句前的临时变量：faijs expandChains 只展开顶层链，嵌套在实参里的链需先提升，
 * 才能被 L0 元数据识别为独立语句。
 */
function hoistNestedCadChains(code: string): string {
  const ast = parseScriptAst(code);
  if (!ast || !Array.isArray(ast.body)) return code;
  const statements = ast.body as AstNode[];
  const hoistJobs: { stmt: AstNode; chains: AstNode[] }[] = [];
  const visit = (node: unknown, topLevel: boolean, out: AstNode[]): void => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item, false, out);
      return;
    }
    const n = node as AstNode;
    if (topLevel && n.type === 'AssignmentExpression') {
      // 顶层重赋值右侧的 cad.op() 必须保持为 RHS（faijs 要求重赋值 RHS 是 cad.op() 调用），
      // 只把实参里的嵌套链提升出去。
      visit(n.right, true, out);
      return;
    }
    if (topLevel && n.type === 'AwaitExpression') {
      visit(n.argument, true, out);
      return;
    }
    if (n.type === 'CallExpression' && chainRootName(n) === 'cad') {
      if (topLevel) {
        for (const arg of (n.arguments ?? []) as unknown[]) visit(arg, false, out);
      } else {
        out.push(n);
      }
      return;
    }
    for (const [k, v] of Object.entries(n)) {
      if (k === 'type' || k === 'start' || k === 'end' || k === 'loc' || k === 'range') continue;
      if (v && typeof v === 'object') visit(v, false, out);
    }
  };
  for (const stmt of statements) {
    const out: AstNode[] = [];
    if (stmt.type === 'VariableDeclaration') {
      for (const decl of (stmt.declarations ?? []) as AstNode[]) visit(decl.init, true, out);
    } else if (stmt.type === 'ExpressionStatement') {
      visit(stmt.expression, true, out);
    } else if (stmt.type === 'ExportNamedDeclaration' && stmt.declaration?.type === 'VariableDeclaration') {
      for (const decl of (stmt.declaration.declarations ?? []) as AstNode[]) visit(decl.init, true, out);
    }
    if (out.length > 0) {
      out.sort((a, b) => Number(a.start) - Number(b.start));
      hoistJobs.push({ stmt, chains: out });
    }
  }
  if (hoistJobs.length === 0) return code;
  let counter = 0;
  const parts: string[] = [];
  let cursor = 0;
  for (const { stmt, chains } of hoistJobs) {
    const start = Number(stmt.start);
    const end = Number(stmt.end);
    parts.push(code.slice(cursor, start));
    let stmtText = code.slice(start, end);
    const decls: string[] = [];
    // 从后往前替换，避免区间偏移失效。
    for (let i = chains.length - 1; i >= 0; i--) {
      const ch = chains[i]!;
      let tempName = `__inline_chain_${++counter}`;
      while (code.includes(tempName)) tempName = `__inline_chain_${++counter}`;
      const chStart = Number(ch.start) - start;
      const chEnd = Number(ch.end) - start;
      decls.unshift(`const ${tempName} = ${stmtText.slice(chStart, chEnd)}`);
      stmtText = stmtText.slice(0, chStart) + tempName + stmtText.slice(chEnd);
    }
    parts.push(`${decls.join('\n')}\n${stmtText}`);
    cursor = end;
  }
  parts.push(code.slice(cursor));
  return parts.join('');
}

/** 脚本内本地函数（`function mk(n){...}`）的静态展开：
 *  - 支持简单函数体：局部 let/const/var、if/else、嵌套函数声明、对象/数组返回、尾随对象按参数名绑定；
 *  - 函数内的 cad.op() 调用在转换期静态求值成扁平化顶层语句，交给既有 L0/plan 管线；
 *  - 遇到重复函数名、函数体内调用本地函数等不支持形态时保持原文不变（交由后续阶段如实判定）。 */
const SYM_KIND: unique symbol = Symbol('faijsLocalSym');
interface SymBase { [SYM_KIND]: 'shapevar' | 'cadcall' }
interface ShapeVarSym extends SymBase { [SYM_KIND]: 'shapevar'; name: string }
interface CadCallSym extends SymBase { [SYM_KIND]: 'cadcall'; source: string }

function isSym(v: unknown): v is SymBase {
  return !!v && typeof v === 'object' && SYM_KIND in (v as object);
}
function isShapeVarSym(v: unknown): v is ShapeVarSym {
  return isSym(v) && v[SYM_KIND] === 'shapevar';
}
function isCadCallSym(v: unknown): v is CadCallSym {
  return isSym(v) && v[SYM_KIND] === 'cadcall';
}
function containsCadCall(v: unknown, depth = 0, seen = new Set<object>()): boolean {
  if (isCadCallSym(v)) return true;
  if (isShapeVarSym(v)) return false;
  if (!v || typeof v !== 'object' || depth > 6) return false;
  if (seen.has(v)) return false;
  seen.add(v);
  if (Array.isArray(v)) return v.some((x) => containsCadCall(x, depth + 1, seen));
  return Object.values(v as object).some((x) => containsCadCall(x, depth + 1, seen));
}
function containsSym(v: unknown): boolean {
  if (isSym(v)) return true;
  if (!v || typeof v !== 'object') return false;
  if (Array.isArray(v)) return v.some(containsSym);
  return Object.values(v as object).some(containsSym);
}
function renderConcrete(v: unknown): string {
  if (isShapeVarSym(v)) return v.name;
  if (isCadCallSym(v)) return v.source;
  if (v === undefined) return 'undefined';
  if (v === null) return 'null';
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (typeof v === 'string') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(renderConcrete).join(', ')}]`;
  if (v && typeof v === 'object') {
    const parts = Object.entries(v as Record<string, unknown>).map(([k, val]) =>
      `${/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k)}: ${renderConcrete(val)}`);
    return `{ ${parts.join(', ')} }`;
  }
  return 'undefined';
}
function concreteOf(v: unknown): { ok: true; value: unknown } | { ok: false } {
  if (containsSym(v)) return { ok: false };
  return { ok: true, value: v };
}
function plainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v) && !isSym(v);
}

type LocalFnNode = AstNode;
interface ExecResult { returned: boolean; value?: unknown }

function paramNameOf(param: AstNode | undefined): string | undefined {
  if (!param) return undefined;
  if (param.type === 'Identifier') return String(param.name);
  if (param.type === 'AssignmentPattern') return paramNameOf(param.left);
  return undefined;
}

function inlineLocalFunctions(code: string): string {
  const ast = parseScriptAst(code);
  if (!ast || !Array.isArray(ast.body)) return code;
  const statements = ast.body as AstNode[];
  const topFns = new Map<string, LocalFnNode>();
  let hasFn = false;
  let duplicateTopFn = false;
  for (const stmt of statements) {
    if (stmt.type !== 'FunctionDeclaration') continue;
    hasFn = true;
    const name = stmt.id?.type === 'Identifier' ? String(stmt.id.name) : '';
    if (!name) continue;
    if (topFns.has(name)) duplicateTopFn = true;
    topFns.set(name, stmt);
  }
  if (!hasFn || duplicateTopFn) return code;
  // 函数参数只允许普通标识符（解构参数是负向语法用例）：遇到时保持原文，交给后续阶段如实拒绝。
  for (const fn of topFns.values()) {
    for (const p of (fn.params ?? []) as AstNode[]) {
      if (p.type !== 'Identifier') return code;
    }
  }
  // 函数体内再调用本地函数属于负向语法用例：保持原文交给后续阶段判定。
  const hasNestedLocalCall = (fn: LocalFnNode, allNames: Set<string>): boolean => {
    let found = false;
    const walk = (node: unknown, inFn: boolean): void => {
      if (!node || typeof node !== 'object' || found) return;
      if (Array.isArray(node)) { for (const x of node) walk(x, inFn); return; }
      const n = node as AstNode;
      if (n.type === 'FunctionDeclaration') {
        const nm = n.id?.type === 'Identifier' ? String(n.id.name) : '';
        if (nm) allNames.add(nm);
        if (n !== fn) { for (const p of (n.params ?? []) as AstNode[]) walk(p, inFn); walk(n.body, inFn); return; }
      }
      if (n.type === 'CallExpression' && n.callee?.type === 'Identifier') {
        const nm = String(n.callee.name);
        if (allNames.has(nm)) { found = true; return; }
      }
      for (const [k, v] of Object.entries(n)) {
        if (k === 'type' || k === 'start' || k === 'end' || k === 'loc' || k === 'range') continue;
        if (v && typeof v === 'object') walk(v, inFn);
      }
    };
    walk(fn.body, true);
    return found;
  };
  const fnNames = new Set(topFns.keys());
  for (const fn of topFns.values()) {
    if (hasNestedLocalCall(fn, new Set(fnNames))) return code;
  }

  const evalSym = (node: AstNode | undefined, env: Record<string, unknown>, fns: Map<string, LocalFnNode>): StaticEvalResult => {
    if (!node) return { ok: true, value: undefined };
    switch (node.type) {
      case 'Literal': return { ok: true, value: node.value };
      case 'Identifier': {
        const name = String(node.name);
        if (name === 'undefined') return { ok: true, value: undefined };
        if (name === 'NaN') return { ok: true, value: NaN };
        if (name === 'Infinity') return { ok: true, value: Infinity };
        if (Object.prototype.hasOwnProperty.call(env, name)) return { ok: true, value: env[name] };
        return { ok: false };
      }
      case 'ArrayExpression': {
        const out: unknown[] = [];
        for (const el of (node.elements ?? []) as (AstNode | null)[]) {
          if (!el) { out.push(undefined); continue; }
          if (el.type === 'SpreadElement') {
            const r = evalSym(el.argument, env, fns);
            if (!r.ok || !Array.isArray(r.value)) return { ok: false };
            out.push(...r.value);
            continue;
          }
          const r = evalSym(el, env, fns);
          if (!r.ok) return r;
          out.push(r.value);
        }
        return { ok: true, value: out };
      }
      case 'ObjectExpression': {
        const out: Record<string, unknown> = {};
        for (const prop of (node.properties ?? []) as AstNode[]) {
          if (prop.type === 'SpreadElement') {
            const r = evalSym(prop.argument, env, fns);
            if (!r.ok || !plainObject(r.value)) return { ok: false };
            Object.assign(out, r.value);
            continue;
          }
          const keyNode = prop.key;
          const key = keyNode?.type === 'Identifier' && !prop.computed ? keyNode.name : keyNode?.value;
          if (typeof key !== 'string') return { ok: false };
          const r = evalSym(prop.value, env, fns);
          if (!r.ok) return r;
          out[key] = r.value;
        }
        return { ok: true, value: out };
      }
      case 'UnaryExpression': {
        const r = evalSym(node.argument, env, fns); if (!r.ok) return r; const c = concreteOf(r.value); if (!c.ok) return c;
        const v = c.value as any;
        if (node.operator === '-') return { ok: true, value: -Number(v) };
        if (node.operator === '+') return { ok: true, value: Number(v) };
        if (node.operator === '!') return { ok: true, value: !v };
        return { ok: false };
      }
      case 'BinaryExpression': {
        const l = evalSym(node.left, env, fns); if (!l.ok) return l;
        const r = evalSym(node.right, env, fns); if (!r.ok) return r;
        const lc = concreteOf(l.value); if (!lc.ok) return lc;
        const rc = concreteOf(r.value); if (!rc.ok) return rc;
        const a = lc.value as any; const b = rc.value as any;
        switch (node.operator) {
          case '+': return { ok: true, value: a + b };
          case '-': return { ok: true, value: a - b };
          case '*': return { ok: true, value: a * b };
          case '/': return { ok: true, value: a / b };
          case '%': return { ok: true, value: a % b };
          case '**': return { ok: true, value: a ** b };
          case '<': return { ok: true, value: a < b };
          case '<=': return { ok: true, value: a <= b };
          case '>': return { ok: true, value: a > b };
          case '>=': return { ok: true, value: a >= b };
          case '==': return { ok: true, value: a == b };
          case '!=': return { ok: true, value: a != b };
          case '===': return { ok: true, value: a === b };
          case '!==': return { ok: true, value: a !== b };
          default: return { ok: false };
        }
      }
      case 'LogicalExpression': {
        const l = evalSym(node.left, env, fns); if (!l.ok) return l;
        if (node.operator === '&&') return l.value ? evalSym(node.right, env, fns) : l;
        if (node.operator === '||') return l.value ? l : evalSym(node.right, env, fns);
        if (node.operator === '??') return l.value !== null && l.value !== undefined ? l : evalSym(node.right, env, fns);
        return { ok: false };
      }
      case 'ConditionalExpression': {
        const c = evalSym(node.test, env, fns); if (!c.ok) return c;
        return evalSym(c.value ? node.consequent : node.alternate, env, fns);
      }
      case 'TemplateLiteral': {
        let out = '';
        const exprs = (node.expressions ?? []) as AstNode[];
        const quasis = (node.quasis ?? []) as AstNode[];
        for (let i = 0; i < quasis.length; i++) {
          out += String(quasis[i]?.value?.cooked ?? '');
          if (i < exprs.length) {
            const r = evalSym(exprs[i], env, fns); if (!r.ok) return r;
            const c = concreteOf(r.value); if (!c.ok) return c;
            out += String(c.value);
          }
        }
        return { ok: true, value: out };
      }
      case 'MemberExpression': {
        if (node.object?.type === 'Identifier' && String(node.object.name) === 'Math') {
          let key: unknown;
          if (node.computed) {
            const kR = evalSym(node.property, env, fns); if (!kR.ok) return kR;
            key = kR.value;
          } else key = node.property?.name;
          if (key === 'PI') return { ok: true, value: Math.PI };
          if (key === 'E') return { ok: true, value: Math.E };
          return { ok: false };
        }
        const objR = evalSym(node.object, env, fns); if (!objR.ok) return objR;
        let key: unknown;
        if (node.computed) {
          const kR = evalSym(node.property, env, fns); if (!kR.ok) return kR;
          const kc = concreteOf(kR.value); if (!kc.ok) return kc;
          key = kc.value;
        } else key = node.property?.name;
        const obj = objR.value;
        if (Array.isArray(obj)) {
          if (key === 'length') return { ok: true, value: obj.length };
          if (typeof key === 'number' || (typeof key === 'string' && /^\d+$/.test(key))) return { ok: true, value: obj[Number(key)] };
        }
        if (obj && typeof obj === 'object' && !isSym(obj) && (typeof key === 'string' || typeof key === 'number')) {
          return { ok: true, value: (obj as Record<string, unknown>)[key] };
        }
        return { ok: false };
      }
      case 'CallExpression': {
        if (node.callee?.type === 'Identifier') {
          const name = String(node.callee.name);
          const argVals: unknown[] = [];
          for (const a of (node.arguments ?? []) as AstNode[]) {
            const r = evalSym(a, env, fns); if (!r.ok) return r;
            argVals.push(r.value);
          }
          if (fns.has(name)) return callLocalFn(fns.get(name)!, argVals, env, fns);
          if (name === 'DEGREE' || name === 'RADIAN' || name === 'toRadians' || name === 'toDegrees') {
            const c = concreteOf(argVals[0]); if (!c.ok) return c;
            const n = Number(c.value);
            if (!Number.isFinite(n)) return { ok: false };
            const v = name === 'DEGREE' || name === 'toRadians' ? (n * Math.PI) / 180 : name === 'RADIAN' ? n : (n * 180) / Math.PI;
            return { ok: true, value: v };
          }
          if (name === 'Number' || name === 'String' || name === 'Boolean' || name === 'parseInt' || name === 'parseFloat') {
            const c = argVals.map(concreteOf); if (c.some((x) => !x.ok)) return { ok: false };
            const vals = c.map((x) => (x as { ok: true; value: unknown }).value);
            try {
              const v = name === 'Number' ? Number(vals[0])
                : name === 'String' ? String(vals[0])
                : name === 'Boolean' ? Boolean(vals[0])
                : name === 'parseInt' ? Number.parseInt(String(vals[0]), vals[1] === undefined ? undefined : Number(vals[1]))
                : Number.parseFloat(String(vals[0]));
              return { ok: true, value: v };
            } catch { return { ok: false }; }
          }
          return { ok: false };
        }
        if (node.callee?.type === 'MemberExpression') {
          const propName = node.callee.computed
            ? undefined
            : node.callee.property?.type === 'Identifier' ? String(node.callee.property.name) : undefined;
          const objNode = node.callee.object;
          if (objNode?.type === 'Identifier' && String(objNode.name) === 'cad' && propName) {
            const argVals: unknown[] = [];
            for (const a of (node.arguments ?? []) as AstNode[]) {
              const r = evalSym(a, env, fns); if (!r.ok) return r;
              argVals.push(r.value);
            }
            return { ok: true, value: { [SYM_KIND]: 'cadcall', source: `cad.${propName}(${argVals.map(renderConcrete).join(', ')})` } };
          }
          if (objNode?.type === 'Identifier' && String(objNode.name) === 'Math' && propName) {
            const argVals: unknown[] = [];
            for (const a of (node.arguments ?? []) as AstNode[]) {
              const r = evalSym(a, env, fns); if (!r.ok) return r;
              const c = concreteOf(r.value); if (!c.ok) return c;
              argVals.push(Number(c.value));
            }
            if (propName === 'max') return { ok: true, value: Math.max(...(argVals as number[])) };
            if (propName === 'min') return { ok: true, value: Math.min(...(argVals as number[])) };
            if (propName === 'abs') return { ok: true, value: Math.abs(Number(argVals[0])) };
            if (propName === 'sin') return { ok: true, value: Math.sin(Number(argVals[0])) };
            if (propName === 'cos') return { ok: true, value: Math.cos(Number(argVals[0])) };
            return { ok: false };
          }
          if (objNode?.type === 'Identifier' && String(objNode.name) === 'Object' && propName) {
            const r = evalSym((node.arguments ?? [])[0], env, fns); if (!r.ok || !plainObject(r.value)) return { ok: false };
            if (propName === 'keys') return { ok: true, value: Object.keys(r.value) };
            if (propName === 'values') return { ok: true, value: Object.values(r.value) };
            if (propName === 'entries') return { ok: true, value: Object.entries(r.value) };
          }
          return { ok: false };
        }
        return { ok: false };
      }
      case 'ChainExpression':
        return evalSym(node.expression, env, fns);
      default:
        return { ok: false };
    }
  };

  const execBlock = (
    stmts: AstNode[],
    scope: Record<string, unknown>,
    fns: Map<string, LocalFnNode>,
  ): { ok: true; result: ExecResult } | { ok: false } => {
    for (const stmt of stmts) {
      switch (stmt.type) {
        case 'VariableDeclaration': {
          for (const decl of (stmt.declarations ?? []) as AstNode[]) {
            let val: unknown = undefined;
            if (decl.init) {
              const r = evalSym(decl.init, scope, fns);
              if (!r.ok) return { ok: false };
              val = r.value;
            }
            const ok = bindLocalPattern(decl.id, val, scope, evalSym, fns);
            if (!ok) return { ok: false };
          }
          break;
        }
        case 'FunctionDeclaration': {
          const nm = stmt.id?.type === 'Identifier' ? String(stmt.id.name) : '';
          if (nm) fns.set(nm, stmt);
          break;
        }
        case 'ReturnStatement': {
          if (!stmt.argument) return { ok: true, result: { returned: true, value: undefined } };
          const r = evalSym(stmt.argument, scope, fns);
          if (!r.ok) return { ok: false };
          return { ok: true, result: { returned: true, value: r.value } };
        }
        case 'IfStatement': {
          const c = evalSym(stmt.test, scope, fns);
          if (!c.ok) return { ok: false };
          const branch = c.value ? stmt.consequent : stmt.alternate;
          if (!branch) break;
          const sub = execBlock(branch.type === 'BlockStatement' ? (branch.body ?? []) as AstNode[] : [branch], scope, fns);
          if (!sub.ok) return sub;
          if (sub.result.returned) return sub;
          break;
        }
        case 'BlockStatement': {
          const sub = execBlock((stmt.body ?? []) as AstNode[], scope, fns);
          if (!sub.ok || sub.result.returned) return sub;
          break;
        }
        case 'ExpressionStatement': {
          const r = evalSym(stmt.expression, scope, fns);
          if (!r.ok) return { ok: false };
          break;
        }
        default:
          return { ok: false };
      }
    }
    return { ok: true, result: { returned: false } };
  };

  function bindLocalPattern(
    pattern: AstNode | undefined,
    value: unknown,
    scope: Record<string, unknown>,
    ev: typeof evalSym,
    fns: Map<string, LocalFnNode>,
  ): boolean {
    if (!pattern) return true;
    if (pattern.type === 'Identifier') {
      scope[String(pattern.name)] = value;
      return true;
    }
    if (pattern.type === 'AssignmentPattern') {
      if (value !== undefined) return bindLocalPattern(pattern.left, value, scope, ev, fns);
      const r = ev(pattern.right, scope, fns); if (!r.ok) return false;
      return bindLocalPattern(pattern.left, r.value, scope, ev, fns);
    }
    if (pattern.type === 'ObjectPattern') {
      if (!value || typeof value !== 'object' || isSym(value)) return false;
      const obj = value as Record<string, unknown>;
      for (const prop of (pattern.properties ?? []) as AstNode[]) {
        if (prop.type === 'RestElement') return false;
        const keyNode = prop.key;
        const key = keyNode?.type === 'Identifier' ? keyNode.name : keyNode?.value;
        if (typeof key !== 'string') return false;
        if (!bindLocalPattern(prop.value, obj[key], scope, ev, fns)) return false;
      }
      return true;
    }
    if (pattern.type === 'ArrayPattern') {
      if (!Array.isArray(value)) return false;
      const elems = (pattern.elements ?? []) as (AstNode | null)[];
      for (let i = 0; i < elems.length; i++) {
        const el = elems[i];
        if (!el) continue;
        if (el.type === 'RestElement') return bindLocalPattern(el.argument, value.slice(i), scope, ev, fns);
        if (!bindLocalPattern(el, value[i], scope, ev, fns)) return false;
      }
      return true;
    }
    return false;
  }

  function callLocalFn(
    fnNode: LocalFnNode,
    args: unknown[],
    callerEnv: Record<string, unknown>,
    visibleFns: Map<string, LocalFnNode>,
  ): StaticEvalResult {
    const scope: Record<string, unknown> = Object.assign(Object.create(null), callerEnv);
    const fns = new Map(visibleFns);
    const params = (fnNode.params ?? []) as AstNode[];
    let positional = args;
    let extras: Record<string, unknown> | undefined;
    const last = args[args.length - 1];
    if (params.length > 0 && args.length > 0 && plainObject(last) && args.length <= params.length) {
      const remainingNames = params.slice(args.length - 1).map(paramNameOf).filter((x): x is string => !!x);
      if (remainingNames.some((nm) => Object.prototype.hasOwnProperty.call(last, nm))) {
        positional = args.slice(0, args.length - 1);
        extras = last;
      }
    }
    for (let i = 0; i < params.length; i++) {
      const p = params[i]!;
      const nm = paramNameOf(p);
      let val: unknown;
      if (i < positional.length) val = positional[i];
      else if (extras && nm && Object.prototype.hasOwnProperty.call(extras, nm)) val = extras[nm];
      else val = undefined;
      if (!bindLocalPattern(p, val, scope, evalSym, fns)) return { ok: false };
    }
    const exec = execBlock((fnNode.body?.body ?? []) as AstNode[], scope, fns);
    if (!exec.ok) return { ok: false };
    return { ok: true, value: exec.result.returned ? exec.result.value : undefined };
  }

  // 顶层环境：保留脚本参数/标量/已建模形状变量（ShapeVar）。
  const topEnv: Record<string, unknown> = {};
  const isDirectCadCall = (node: AstNode | undefined): boolean =>
    !!node && node.type === 'CallExpression' && chainRootName(node) === 'cad';
  const needsRewrite = (node: AstNode | undefined, env: Record<string, unknown>): boolean => {
    let hit = false;
    const walk = (n: unknown): void => {
      if (!n || typeof n !== 'object' || hit) return;
      if (Array.isArray(n)) { for (const x of n) walk(x); return; }
      const cur = n as AstNode;
      if (cur.type === 'CallExpression' && cur.callee?.type === 'Identifier') {
        if (topFns.has(String(cur.callee.name))) { hit = true; return; }
      }
      if (cur.type === 'Identifier') {
        const nm = String(cur.name);
        if (Object.prototype.hasOwnProperty.call(env, nm) && containsCadCall(env[nm])) { hit = true; return; }
      }
      for (const [k, v] of Object.entries(cur)) {
        if (k === 'type' || k === 'start' || k === 'end' || k === 'loc' || k === 'range') continue;
        if (v && typeof v === 'object') walk(v);
      }
    };
    walk(node);
    return hit;
  };

  let tempCounter = 0;
  const emitByPattern = (
    pattern: AstNode,
    value: unknown,
    keyword: string,
  ): string[] => {
    if (pattern.type === 'ObjectPattern') {
      if (!plainObject(value)) return [];
      const lines: string[] = [];
      for (const prop of (pattern.properties ?? []) as AstNode[]) {
        if (prop.type === 'RestElement' || prop.value?.type !== 'Identifier') return [];
        const keyNode = prop.key;
        const key = keyNode?.type === 'Identifier' ? keyNode.name : keyNode?.value;
        if (typeof key !== 'string') return [];
        const v = (value as Record<string, unknown>)[key];
        const nm = String(prop.value.name);
        if (containsCadCall(v) || containsSym(v)) {
          if (isCadCallSym(v)) {
            lines.push(`${keyword} ${nm} = ${v.source}`);
            topEnv[nm] = { [SYM_KIND]: 'shapevar', name: nm } as ShapeVarSym;
          } else if (Array.isArray(v) || plainObject(v)) {
            topEnv[nm] = v;
          } else return [];
        } else {
          lines.push(`${keyword} ${nm} = ${renderConcrete(v)}`);
          topEnv[nm] = v;
        }
      }
      return lines;
    }
    if (pattern.type !== 'Identifier') return [];
    const nm = String(pattern.name);
    if (containsCadCall(value)) {
      if (isCadCallSym(value)) {
        topEnv[nm] = { [SYM_KIND]: 'shapevar', name: nm } as ShapeVarSym;
        return [`${keyword} ${nm} = ${value.source}`];
      }
      // 延迟物化：数组/对象中的 cad 调用等后续按索引/属性取用时再落成具体变量。
      topEnv[nm] = value;
      return [];
    }
    if (containsSym(value)) {
      if (isShapeVarSym(value)) {
        topEnv[nm] = value;
        return [];
      }
      return [];
    }
    topEnv[nm] = value;
    return [`${keyword} ${nm} = ${renderConcrete(value)}`];
  };

  const parts: string[] = [];
  let cursor = 0;
  let changedAny = false;
  const emitReplacement = (stmt: AstNode, lines: string[]): void => {
    parts.push(code.slice(cursor, Number(stmt.start)));
    if (lines.length > 0) parts.push(lines.join('\n'));
    parts.push('');
    cursor = Number(stmt.end);
    changedAny = true;
  };
  const keepStatement = (stmt: AstNode): void => {
    parts.push(code.slice(cursor, Number(stmt.end)));
    cursor = Number(stmt.end);
  };

  for (const stmt of statements) {
    if (stmt.type === 'FunctionDeclaration') {
      // 顶层函数定义不再出现在扁平化脚本里（只在调用点展开）。
      emitReplacement(stmt, []);
      continue;
    }
    if (stmt.type === 'ImportDeclaration') {
      keepStatement(stmt);
      continue;
    }
    if (stmt.type === 'VariableDeclaration') {
      const decls = (stmt.declarations ?? []) as AstNode[];
      const rewritten = decls.some((d) => needsRewrite(d.init, topEnv));
      if (rewritten) {
        const lines: string[] = [];
        let ok = true;
        for (const decl of decls) {
          const r = decl.init ? evalSym(decl.init, topEnv, topFns) : { ok: true as const, value: undefined };
          if (!r.ok) { ok = false; break; }
          const kw = String(stmt.kind ?? 'const');
          const out = emitByPattern(decl.id, r.value, kw);
          if (out.length === 0 && decl.id?.type === 'Identifier' && !(decl.id.name in topEnv)) { ok = false; break; }
          lines.push(...out);
        }
        if (ok) {
          emitReplacement(stmt, lines);
          continue;
        }
      }
      // 保留原文并登记顶层符号
      for (const decl of decls) {
        if (decl.id?.type === 'Identifier' && decl.init) {
          const nm = String(decl.id.name);
          if (isDirectCadCall(decl.init)) topEnv[nm] = { [SYM_KIND]: 'shapevar', name: nm } as ShapeVarSym;
          else {
            const r = evalSym(decl.init, topEnv, topFns);
            if (r.ok && !containsSym(r.value)) topEnv[nm] = r.value;
          }
        }
      }
      keepStatement(stmt);
      continue;
    }
    if (stmt.type === 'ExpressionStatement') {
      const expr = stmt.expression as AstNode;
      const rewrittenCall = expr.type === 'CallExpression'
        && expr.callee?.type === 'Identifier' && topFns.has(String(expr.callee.name));
      const rewrittenAssign = expr.type === 'AssignmentExpression'
        && expr.operator === '=' && expr.left?.type === 'Identifier'
        && needsRewrite(expr.right, topEnv);
      if (rewrittenCall || rewrittenAssign) {
        if (rewrittenCall) {
          const r = evalSym(expr, topEnv, topFns);
          if (r.ok) {
            if (isCadCallSym(r.value)) {
              const temp = `__inline_fn_result_${++tempCounter}`;
              emitReplacement(stmt, [`const ${temp} = ${r.value.source}`]);
              continue;
            }
            if (!containsSym(r.value)) {
              emitReplacement(stmt, []); // 无几何副作用的调用忽略
              continue;
            }
          }
        } else {
          const nm = String(expr.left.name);
          const r = evalSym(expr.right, topEnv, topFns);
          if (r.ok && isCadCallSym(r.value)) {
            emitReplacement(stmt, [`${nm} = ${r.value.source}`]);
            topEnv[nm] = { [SYM_KIND]: 'shapevar', name: nm } as ShapeVarSym;
            continue;
          }
          if (r.ok && !containsSym(r.value)) {
            emitReplacement(stmt, [`${nm} = ${renderConcrete(r.value)}`]);
            topEnv[nm] = r.value;
            continue;
          }
        }
      } else if (expr.type === 'CallExpression') {
        // 非本地函数调用，但仍可能引用待物化的符号数组/对象：尝试求值
        if (needsRewrite(expr, topEnv)) {
          const r = evalSym(expr, topEnv, topFns);
          if (r.ok && isCadCallSym(r.value)) {
            const temp = `__inline_fn_result_${++tempCounter}`;
            emitReplacement(stmt, [`const ${temp} = ${r.value.source}`]);
            continue;
          }
        }
      }
      keepStatement(stmt);
      continue;
    }
    keepStatement(stmt);
  }
  parts.push(code.slice(cursor));
  if (!changedAny) return code;
  return parts.join('');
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
  /** 宿主注册的自定义命名空间库（import * as <name> from ... 的 binding 表）。 */
  libs?: Record<string, unknown>;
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

function langError(code: string, message: string, extraCodes: string[] = []): never {
  const suffix = extraCodes.length > 0 ? ` (${extraCodes.join('|')})` : '';
  const err = new Error(`${code}${suffix}: ${message}`) as Error & { code?: string };
  err.code = code;
  throw err;
}

/** 把调用实参里的 `...[literal, literal]` 静态展平为普通位置实参（不改变行数）。 */
function foldSpreadArrayLiterals(code: string): string {
  const ast = parseScriptAstFull(code);
  if (!ast) return code;
  const edits: { start: number; end: number; text: string }[] = [];
  const walk = (node: unknown): void => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const x of node) walk(x); return; }
    const n = node as AstNode;
    if (n.type === 'CallExpression' && Array.isArray(n.arguments)) {
      for (const arg of n.arguments as AstNode[]) {
        if (arg.type !== 'SpreadElement' || arg.argument?.type !== 'ArrayExpression') continue;
        const els = (arg.argument.elements ?? []) as (AstNode | null)[];
        if (els.some((el) => !el || el.type === 'SpreadElement')) continue;
        const text = els.map((el) => code.slice(Number(el!.start), Number(el!.end))).join(', ');
        const raw = code.slice(Number(arg.start), Number(arg.end));
        const pad = '\n'.repeat((raw.match(/\n/g) ?? []).length);
        edits.push({ start: Number(arg.start), end: Number(arg.end), text: `${text}${pad}` });
      }
    }
    for (const [k, v] of Object.entries(n)) {
      if (k === 'type' || k === 'start' || k === 'end' || k === 'loc' || k === 'range') continue;
      if (v && typeof v === 'object') walk(v);
    }
  };
  walk(ast);
  if (edits.length === 0) return code;
  let out = code;
  for (const e of edits.sort((a, b) => b.start - a.start)) {
    out = out.slice(0, e.start) + e.text + out.slice(e.end);
  }
  return out;
}

function parseScriptAstFull(code: string): AstNode | null {
  for (const sourceType of ['module', 'script'] as const) {
    try {
      return acornParse(code, { ecmaVersion: 'latest', sourceType, allowAwaitOutsideFunction: true, allowReturnOutsideFunction: true }) as unknown as AstNode;
    } catch { /* try next */ }
  }
  return null;
}

/**
 * faijs 语言级静态校验（在 extractMetadata / rehearsal 之前）：
 * 把属于语言语义拒绝、但 JS 引擎/metadata 层会放行或给出不同错误码的负向语法用例
 * 在转换期以规范错误码显式判掉；不引入运行期尝试。
 */
function validateFaijsLanguage(code: string, opts: FrontendOptions): void {
  let ast: AstNode;
  try {
    ast = acornParse(code, {
      ecmaVersion: 'latest', sourceType: 'module', locations: true,
      allowAwaitOutsideFunction: true, allowReturnOutsideFunction: true,
    }) as unknown as AstNode;
  } catch (e) {
    const err = e as Error & { loc?: { line?: number } };
    const msg = String(err.message ?? '');
    if (/Unsyntactic (break|continue)/i.test(msg)) {
      langError('E_CONTROL_FLOW', msg);
    }
    if (/may only appear at the top level/i.test(msg)) {
      const lineNo = err.loc?.line ?? 1;
      const srcLine = code.split(/\r?\n/)[lineNo - 1] ?? '';
      if (/\bimport\b/.test(srcLine)) langError('E_IMPORT', 'import is only allowed at top level');
      langError('E_SYNTAX', msg);
    }
    if (/has already been declared/i.test(msg)) {
      langError('E_STATEMENT', msg);
    }
    langError('E_SYNTAX', msg);
  }
  const body = (ast.body ?? []) as AstNode[];

  // ── 顶层 import 规则：只能连续出现在最前面；仅支持 import * as <ns> from 'lib'，且库已注册 ──
  const libs = opts.libs ?? {};
  let seenNonImport = false;
  for (const stmt of body) {
    if (stmt.type === 'ImportDeclaration') {
      if (seenNonImport) langError('E_IMPORT', 'imports must be contiguous at the top of the script');
      const specs = (stmt.specifiers ?? []) as AstNode[];
      const local = specs.length === 1 && specs[0]!.type === 'ImportNamespaceSpecifier'
        ? String(specs[0]!.local?.name ?? '')
        : '';
      const source = typeof stmt.source?.value === 'string' ? String(stmt.source.value) : '';
      if (!local || !(Object.prototype.hasOwnProperty.call(libs, local) || Object.prototype.hasOwnProperty.call(libs, source))) {
        langError('E_IMPORT', `module import is not a registered library: ${source || local || '?'}`);
      }
    } else {
      seenNonImport = true;
    }
  }

  // ── 顶层本地函数名表 + 重名检查 ──
  const topFnNames = new Map<string, number>();
  for (const stmt of body) {
    if (stmt.type !== 'FunctionDeclaration') continue;
    const nm = stmt.id?.type === 'Identifier' ? String(stmt.id.name) : '';
    if (!nm) continue;
    if (topFnNames.has(nm)) langError('E_STATEMENT', `duplicate function declaration "${nm}"`);
    topFnNames.set(nm, 1);
  }
  const allFnNames = new Set<string>([...topFnNames.keys()]);
  const collectFnNames = (node: unknown): void => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const x of node) collectFnNames(x); return; }
    const n = node as AstNode;
    if (n.type === 'FunctionDeclaration' && n.id?.type === 'Identifier') allFnNames.add(String(n.id.name));
    for (const [k, v] of Object.entries(n)) {
      if (k === 'type' || k === 'start' || k === 'end' || k === 'loc' || k === 'range') continue;
      if (v && typeof v === 'object') collectFnNames(v);
    }
  };
  collectFnNames(ast);

  const declaredNames = new Set<string>([...allFnNames]);
  for (const stmt of body) {
    if (stmt.type === 'VariableDeclaration') {
      for (const decl of (stmt.declarations ?? []) as AstNode[]) {
        if (decl.id?.type === 'Identifier') declaredNames.add(String(decl.id.name));
      }
    } else if (stmt.type === 'ImportDeclaration') {
      for (const sp of (stmt.specifiers ?? []) as AstNode[]) {
        if (sp.local?.name) declaredNames.add(String(sp.local.name));
      }
    }
  }
  const SAFE_GLOBALS = new Set([
    'DEGREE', 'RADIAN', 'toRadians', 'toDegrees',
    'Number', 'String', 'Boolean', 'parseInt', 'parseFloat',
    'Object', 'Array', 'Math', 'JSON', 'isNaN', 'isFinite', 'Date',
  ]);
  const PATTERN_TAG_KEYS = ['mode', 'kind', 'type'];
  const PATTERN_MODE_KEYS: Record<string, string[]> = {
    linear: ['dir', 'count', 'spacing'],
    grid: ['x', 'y'],
    polar: ['center', 'count', 'step', 'rotate'],
  };
  const BOX_OPTION_KEYS = new Set(['width', 'depth', 'height', 'size', 'pnt', 'segments', 'at', 'center']);
  const CONTROL_FLOW_NODES = new Set([
    'BreakStatement', 'ContinueStatement', 'ThrowStatement',
    'ForStatement', 'ForInStatement', 'ForOfStatement',
    'WhileStatement', 'DoWhileStatement', 'SwitchStatement',
    'TryStatement', 'LabeledStatement', 'WithStatement',
  ]);
  const objectProps = (node: AstNode | undefined): { key: string; valueNode: AstNode }[] | null => {
    if (!node || node.type !== 'ObjectExpression') return null;
    const out: { key: string; valueNode: AstNode }[] = [];
    for (const prop of (node.properties ?? []) as AstNode[]) {
      if (prop.type !== 'Property' || prop.computed) return null;
      const key = prop.key?.type === 'Identifier' ? String(prop.key.name)
        : prop.key?.type === 'Literal' ? String(prop.key.value) : '';
      if (!key) return null;
      out.push({ key, valueNode: prop.value });
    }
    return out;
  };

  const walk = (node: unknown, fnDepth: number): void => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const x of node) walk(x, fnDepth); return; }
    const n = node as AstNode;
    if (CONTROL_FLOW_NODES.has(n.type)) langError('E_CONTROL_FLOW', `${n.type} is not allowed in faijs scripts`);
    if (n.type === 'ImportExpression') langError('E_IMPORT', 'dynamic import() is not allowed');
    if (n.type === 'NewExpression') langError('E_SYNTAX', 'new expressions are not allowed in faijs scripts');

    let nextDepth = fnDepth;
    if (n.type === 'FunctionDeclaration' || n.type === 'FunctionExpression' || n.type === 'ArrowFunctionExpression') {
      nextDepth = fnDepth + 1;
    }

    if (n.type === 'CallExpression') {
      const callee = n.callee as AstNode | undefined;
      const args = (n.arguments ?? []) as AstNode[];
      if (callee?.type === 'Identifier') {
        const name = String(callee.name);
        if (name === 'eval') langError('E_SYNTAX', 'eval() is not allowed');
        if (fnDepth > 0 && allFnNames.has(name)) {
          langError('E_STATEMENT', `calling local function "${name}" inside another function body is not allowed`);
        }
        if (fnDepth === 0 && !declaredNames.has(name) && !SAFE_GLOBALS.has(name)) {
          // 未知本地函数名 / 未声明裸标识符：同时保留 E_REFERENCE 与 SEC_FREE_IDENT 两类判定码。
          langError('E_REFERENCE', `unknown local function or identifier "${name}"`, ['SEC_FREE_IDENT']);
        }
      }
      if (callee?.type === 'MemberExpression' && callee.object?.type === 'Identifier' && String(callee.object.name) === 'cad'
        && callee.property?.type === 'Identifier' && !callee.computed) {
        const op = String(callee.property.name);
        if (op === 'box') {
          for (const arg of args) {
            const props = objectProps(arg);
            if (!props) continue;
            const unknown = props.map((p) => p.key).filter((k) => !BOX_OPTION_KEYS.has(k));
            if (unknown.length > 0) langError('E_ARGS_UNKNOWN_KEY', `box has unknown option key(s): ${unknown.join(', ')}`);
          }
        }
        if (op === 'pattern') {
          const props = objectProps(args[1]);
          if (props) {
            const tags = props.filter((p) => PATTERN_TAG_KEYS.includes(p.key)
              && p.valueNode.type === 'Literal' && typeof p.valueNode.value === 'string');
            const distinct = new Set(tags.map((p) => String(p.valueNode.value).toLowerCase()));
            if (distinct.size > 1) {
              langError('E_ARGS_CONFLICT', 'pattern: mode / kind / type disagree — give only one tag');
            }
            const modeRaw = tags[0] ? String(tags[0].valueNode.value).toLowerCase() : undefined;
            if (modeRaw !== undefined) {
              const modeKeys = PATTERN_MODE_KEYS[modeRaw];
              if (!modeKeys) langError('E_SKETCH_PATTERN_MODE', `unknown pattern mode "${modeRaw}"`);
              const allowed = new Set([...PATTERN_TAG_KEYS, ...modeKeys]);
              const unknown = props.map((p) => p.key).filter((k) => !allowed.has(k));
              if (unknown.length > 0) langError('E_ARGS_UNKNOWN_KEY', `pattern.${unknown.join(', pattern.')} is not a valid key for ${modeRaw}`);
            }
          }
        }
      }
    }

    for (const [k, v] of Object.entries(n)) {
      if (k === 'type' || k === 'start' || k === 'end' || k === 'loc' || k === 'range') continue;
      if (v && typeof v === 'object') walk(v, nextDepth);
    }
  };
  walk(ast, 0);
}

/**
 * W6 阶段 2（2027-01-01）：`cad.childShapes(base)[idx]` 取子件的回放线补全。
 *
 * faijs metadata 提取器只把「RHS 是直接 cad 调用」的赋值当语句；`let c0 =
 * cad.childShapes(base)[0]` 会被 hoistNestedCadChains 拆成
 *   const __inline_chain_1 = cad.childShapes(base)
 *   let c0 = __inline_chain_1[0]
 * 其中索引赋值不是 metadata 语句，计划器看不到 c0。这里把 hoist 出来的
 * childShapes 临时量 + 对它的整数字面量下标取项识别出来，替换为一条合成的
 * `childShapes` 行（positional = [base var-ref, index 字面量]），让 to-fcstd
 * 能按 faijs 内核 rehearsal 的 BREP 事实为 c0 生成 computed Part::Feature 快照。
 * 仅当临时量除声明与取项外无其它引用时才改写；其它形态保持原样（照旧显式 gap）。
 */
function rewriteChildShapesPickLines(code: string, lines: FrontendLine[]): FrontendLine[] {
  const ast = parseScriptAstFull(code);
  if (!ast || !Array.isArray(ast.body)) return lines;
  const temps = new Map<string, { base: string; start: number }>();
  const picks = new Map<string, { varName: string; index: number; start: number }[]>();
  for (const stmt of ast.body as AstNode[]) {
    if (stmt.type !== 'VariableDeclaration') continue;
    const decls = (stmt.declarations ?? []) as AstNode[];
    if (decls.length !== 1) continue;
    const d = decls[0]!;
    if (d.id?.type !== 'Identifier' || !d.init) continue;
    const varName = String(d.id.name);
    const init = d.init;
    if (init.type === 'CallExpression') {
      const callee = init.callee;
      const isCadChildShapes = callee?.type === 'MemberExpression'
        && callee.computed !== true
        && callee.object?.type === 'Identifier' && String(callee.object.name) === 'cad'
        && callee.property?.type === 'Identifier' && String(callee.property.name) === 'childShapes';
      const args = (init.arguments ?? []) as AstNode[];
      if (isCadChildShapes && args.length === 1 && args[0]?.type === 'Identifier') {
        temps.set(varName, { base: String(args[0].name), start: Number(stmt.start ?? 0) });
        continue;
      }
    }
    if (init.type === 'MemberExpression' && init.computed === true && init.object?.type === 'Identifier') {
      const tname = String(init.object.name);
      const prop = init.property;
      if (prop && prop.type === 'Literal' && typeof prop.value === 'number'
        && Number.isInteger(prop.value) && prop.value >= 0 && temps.has(tname)) {
        const list = picks.get(tname) ?? [];
        list.push({ varName, index: prop.value, start: Number(stmt.start ?? 0) });
        picks.set(tname, list);
      }
    }
  }
  if (picks.size === 0) return lines;
  const out: FrontendLine[] = [];
  const rewrittenTemps = new Set<string>();
  for (const line of lines) {
    if (line.callee !== 'childShapes' || line.outputs.length !== 1) { out.push(line); continue; }
    const tname = line.outputs[0]!;
    const temp = temps.get(tname);
    const itsPicks = picks.get(tname);
    if (!temp || !itsPicks || itsPicks.length === 0) { out.push(line); continue; }
    // 其它引用（如显式 keep(__inline_chain_1) 或传参）出现时不改写，保持显式 gap。
    const refCount = (code.match(new RegExp(`\\b${tname}\\b`, 'g')) ?? []).length;
    if (refCount !== 1 + itsPicks.length) { out.push(line); continue; }
    rewrittenTemps.add(tname);
    const sorted = [...itsPicks].sort((a, b) => a.start - b.start);
    for (let k = 0; k < sorted.length; k++) {
      const pick = sorted[k]!;
      out.push({
        id: `${line.id}p${k}`,
        callee: 'childShapes',
        namespace: line.namespace ?? 'cad',
        positional: [{ kind: 'var-ref', name: temp.base }, pick.index],
        args: {},
        outputs: [pick.varName],
        refs: [temp.base],
        hasComputedArgs: false,
      });
    }
  }
  // 存在 picks 但对应 childShapes 行未被改写的临时量：保守退回原行（前面已 out.push）。
  void rewrittenTemps;
  return out;
}

/**
 * 解析 faijs 源码为转换前端结果。
 */
export function analyzeFaijs(code: string, opts: FrontendOptions = {}): FrontendResult {
  validateFaijsLanguage(code, opts);
  const expandedCode = expandChains(hoistNestedCadChains(inlineLocalFunctions(foldSpreadArrayLiterals(code)))).code;
  // 与核心运行时 extractMetadata 的 knownNames 对齐：内置 cad、网格面 cad_mesh
  // 以及 fai/occt/smlib。遗漏 cad 会让合法表达式（如 cad.pmiGeneralNotes(x)[0]）
  // 被误判为 unknown identifier "cad" in expression。
  const md = extractMetadata(expandedCode, {
    namespaces: ['cad', 'cad_mesh', 'fai', 'occt', 'smlib', ...Object.keys(opts.libs ?? {})],
  });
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

  const rawLines: FrontendLine[] = md.lines.map((l) => {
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
  // W6：`cad.childShapes(base)[idx]` 取子件的合成行（见 rewriteChildShapesPickLines）。
  const lines: FrontendLine[] = rewriteChildShapesPickLines(expandedCode, rawLines);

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

  return { expandedCode, specializedCode, lines, paramValues, paramRhs: Object.fromEntries(rhs), argSources, keep, aliases: extractAliases(specializedCode) };
}

/** 顶层 `let a = b;`（b 为裸标识符）别名表；其余形态（表达式/成员访问）不猜。 */
function extractAliases(code: string): { name: string; target: string }[] {
  const ast = acornParse(code, {
    ecmaVersion: 'latest', sourceType: 'module', locations: true,
  }) as unknown as AstNode;
  const out: { name: string; target: string }[] = [];
  for (const stmt of (ast.body ?? []) as AstNode[]) {
    if (stmt.type !== 'VariableDeclaration') continue;
    for (const decl of (stmt.declarations ?? []) as AstNode[]) {
      if (decl.id?.type === 'Identifier' && decl.init?.type === 'Identifier') {
        out.push({ name: String(decl.id.name), target: String(decl.init.name) });
      }
    }
  }
  return out;
}

export { isHostRef, evalScalarExpr };
