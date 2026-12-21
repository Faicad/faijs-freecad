/**
 * 本地 .fai.js 模块静态打包（model/main.fai.js + model/Body.fai.js 这类多文件容器）。
 *
 * FCStd→faijs 对多 Body 文档会拆成多个模块，入口只有 `import { x } from './Body.fai.js'`。
 * faijs→FCStd 的分析器只吃单文件脚本，因此这里在转换期把所有**相对路径本地模块**
 * 按依赖顺序静态内联成一份源码：
 *   - 只做静态拼接与顶层重名检查，不执行代码；
 *   - 顶层同名且声明文本完全一致的参数声明去重；同名但文本不同 ⇒ 显式 E_IMPORT，不猜；
 *   - 非相对 import（已注册的命名空间库）原样保留并提升到文件顶部。
 */
import { parse as acornParse } from 'acorn';

type AstNode = Record<string, any>;

export class ModuleBundleError extends Error {
  code: string;
  constructor(message: string) {
    super(`E_IMPORT: ${message}`);
    this.name = 'ModuleBundleError';
    this.code = 'E_IMPORT';
  }
}

function parseModule(code: string, label: string): AstNode {
  try {
    return acornParse(code, {
      ecmaVersion: 'latest', sourceType: 'module', locations: true,
      allowAwaitOutsideFunction: true, allowReturnOutsideFunction: true,
    }) as unknown as AstNode;
  } catch (e) {
    throw new ModuleBundleError(`${label}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

const normKey = (spec: string): string => spec.replace(/^\.\//, '').replace(/^model\//, '');

function lookupModule(modules: Record<string, string>, spec: string): string | undefined {
  const candidates = [spec, normKey(spec), `./${normKey(spec)}`];
  for (const c of candidates) {
    if (Object.prototype.hasOwnProperty.call(modules, c)) return modules[c];
  }
  return undefined;
}

interface ModuleInfo {
  label: string;
  code: string;
  ast: AstNode;
  imports: { source: string; specifiers: { imported: string; local: string }[] }[];
  declared: string[];
  body: string[];
}

function analyzeModule(label: string, code: string): ModuleInfo {
  const ast = parseModule(code, label);
  const body = (ast.body ?? []) as AstNode[];
  const imports: ModuleInfo['imports'] = [];
  const declared: string[] = [];
  const keptStatements: string[] = [];
  for (const stmt of body) {
    if (stmt.type === 'ImportDeclaration') {
      const source = String(stmt.source?.value ?? '');
      const specs: { imported: string; local: string }[] = [];
      for (const sp of (stmt.specifiers ?? []) as AstNode[]) {
        if (sp.type === 'ImportSpecifier') {
          specs.push({
            imported: String(sp.imported?.name ?? sp.imported?.value ?? ''),
            local: String(sp.local?.name ?? ''),
          });
        } else if (sp.type === 'ImportDefaultSpecifier' || sp.type === 'ImportNamespaceSpecifier') {
          throw new ModuleBundleError(`${label}: unsupported local import specifier from ${source}`);
        }
      }
      imports.push({ source, specifiers: specs });
      continue;
    }
    if (stmt.type === 'ExportNamedDeclaration' || stmt.type === 'ExportDefaultDeclaration') {
      throw new ModuleBundleError(`${label}: export declarations are not supported in local model modules`);
    }
    if (stmt.type === 'VariableDeclaration') {
      for (const decl of (stmt.declarations ?? []) as AstNode[]) {
        if (decl.id?.type === 'Identifier') declared.push(String(decl.id.name));
        else throw new ModuleBundleError(`${label}: destructuring declaration is not supported in local model modules`);
      }
    } else if (stmt.type === 'FunctionDeclaration' && stmt.id?.type === 'Identifier') {
      declared.push(String(stmt.id.name));
    }
    keptStatements.push(code.slice(Number(stmt.start), Number(stmt.end)));
  }
  return { label, code, ast, imports, declared, body: keptStatements };
}

function isRelativeSpecifier(spec: string): boolean {
  return spec.startsWith('./') || spec.startsWith('../');
}

/**
 * 把入口代码中的相对路径本地模块 import 静态展开为单文件脚本。
 * 没有相对 import 或没有 modules 表时原样返回。
 */
export function bundleLocalModules(entryCode: string, modules?: Record<string, string>): string {
  if (!modules || Object.keys(modules).length === 0) return entryCode;
  const entryAst = parseModule(entryCode, 'main');
  const entryStmts = (entryAst.body ?? []) as AstNode[];
  const hasLocalImport = entryStmts.some((s) => s.type === 'ImportDeclaration'
    && isRelativeSpecifier(String(s.source?.value ?? '')));
  if (!hasLocalImport) return entryCode;

  const infos = new Map<string, ModuleInfo>();
  const order: string[] = [];
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const runtimeImports: string[] = [];

  const infoFor = (key: string, code: string): ModuleInfo => {
    let info = infos.get(key);
    if (!info) {
      info = analyzeModule(key, code);
      infos.set(key, info);
    }
    return info;
  };

  const visit = (label: string, code: string): ModuleInfo => {
    const key = label === 'main' ? label : normKey(label);
    if (visited.has(key)) return infos.get(key)!;
    if (visiting.has(key)) throw new ModuleBundleError(`circular local import: ${key}`);
    visiting.add(key);
    const info = infoFor(key, code);
    for (const imp of info.imports) {
      if (!isRelativeSpecifier(imp.source)) {
        runtimeImports.push(info.code.slice(
          Number((info.ast.body as AstNode[]).find((s) => s.type === 'ImportDeclaration' && String(s.source?.value ?? '') === imp.source)?.start ?? 0),
          Number((info.ast.body as AstNode[]).find((s) => s.type === 'ImportDeclaration' && String(s.source?.value ?? '') === imp.source)?.end ?? 0),
        ));
        continue;
      }
      const childCode = lookupModule(modules!, imp.source);
      if (childCode === undefined) {
        throw new ModuleBundleError(`${label}: local module not found: ${imp.source}`);
      }
      const childKey = normKey(imp.source);
      const child = visit(childKey, childCode);
      for (const sp of imp.specifiers) {
        if (!child.declared.includes(sp.imported)) {
          throw new ModuleBundleError(`${label}: module ${imp.source} does not declare "${sp.imported}"`);
        }
        if (sp.local !== sp.imported) {
          throw new ModuleBundleError(`${label}: aliased import "${sp.imported} as ${sp.local}" is not supported`);
        }
      }
    }
    visiting.delete(key);
    visited.add(key);
    if (key !== 'main') order.push(key);
    return info;
  };

  visit('main', entryCode);

  // 顶层声明合并：同名同文本（参数声明）去重；同名不同文本显式报错。
  const seenDecl = new Map<string, { stmtText: string; kind: string }>();
  const outStatements: string[] = [];
  const pushModule = (info: ModuleInfo): void => {
    const bodyStmts = (info.ast.body ?? []) as AstNode[];
    for (const stmt of bodyStmts) {
      if (stmt.type === 'ImportDeclaration') continue;
      const raw = info.code.slice(Number(stmt.start), Number(stmt.end));
      if (stmt.type === 'VariableDeclaration') {
        const decls = (stmt.declarations ?? []) as AstNode[];
        const names = decls.map((d) => String(d.id?.name ?? ''));
        const duplicate = names.find((n) => seenDecl.has(n));
        if (duplicate) {
          const prev = seenDecl.get(duplicate)!;
          if (prev.kind === String(stmt.kind) && prev.stmtText === raw) {
            continue; // 完全相同的重复声明（如共享参数 const），去重
          }
          throw new ModuleBundleError(`duplicate top-level declaration "${duplicate}" with different definitions`);
        }
        for (const n of names) seenDecl.set(n, { stmtText: raw, kind: String(stmt.kind) });
        outStatements.push(raw);
        continue;
      }
      if (stmt.type === 'FunctionDeclaration' && stmt.id?.type === 'Identifier') {
        const nm = String(stmt.id.name);
        if (seenDecl.has(nm)) throw new ModuleBundleError(`duplicate top-level declaration "${nm}"`);
        seenDecl.set(nm, { stmtText: raw, kind: 'function' });
        outStatements.push(raw);
        continue;
      }
      outStatements.push(raw);
    }
  };

  for (const key of order) pushModule(infos.get(key)!);
  pushModule(infoFor('main', entryCode));

  const header = runtimeImports.length > 0 ? `${[...new Set(runtimeImports)].join('\n')}\n` : '';
  return `${header}${outStatements.join('\n')}\n`;
}