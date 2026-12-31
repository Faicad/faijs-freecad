/**
 * W3-1 附带修复：同核等价门在同一 pass 内多个根失败时，冻结顺序会影响
 * 「下游根」的候选几何。
 *
 * 场景（library/006，2026-12-31）：上游 Fillet 的参数化试验与源几何仅差
 * 4.35e-8 mm³（超过 1e-8 绝对体积容差）被门拒绝冻结；而下游 Part::Mirroring
 * 镜像的正是 Fillet 的**试验候选**，于是同 pass 连带失败并被冻结成 L3′ import
 * （基线它本可凭 Fillet 的 L3′ 导入通过认证）。冻结上游后重生成，下游只剩
 * 源资产输入、可以重新通过门 —— 因此同一 pass 内**只冻结失败集合里最上游
 * 的一层**，把依赖另一个失败根的下游根推迟到下一 pass 重新裁决（fail-closed
 * 不变：下一 pass 仍失败就冻结）。
 *
 * 依赖关系取「生成变量 → 直接消费变量」的传递闭包；判定只影响冻结时机，
 * 不影响证书/裁剪/发射的判定逻辑。
 */

/** 由生成代码/对象调用表构建「变量 → 直接输入变量」依赖表（并集，过近似）。 */
export function collectVariableDeps(
  codeSources: readonly string[],
  objects?: readonly {
    calls?: readonly { out: string; inputs: readonly string[] }[];
  }[],
): Map<string, Set<string>> {
  const deps = new Map<string, Set<string>>();
  const add = (out: string, inputs: Iterable<string>): void => {
    let set = deps.get(out);
    if (!set) deps.set(out, (set = new Set()));
    for (const i of inputs) if (i && i !== out) set.add(i);
  };
  for (const o of objects ?? []) {
    for (const c of o.calls ?? []) if (c.out) add(c.out, c.inputs ?? []);
  }
  for (const src of codeSources) {
    for (const rawLine of src.split(/\r?\n/)) {
      const line = rawLine.replace(/\/\/.*$/, '');
      const m = /^\s*(?:let|const|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(.+?);?\s*$/.exec(line);
      if (!m) continue;
      const rhs = m[2]!;
      // 标识符引用（去掉字符串字面量，避免把 "asset" 名等当依赖）
      const cleaned = rhs.replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/g, ' ');
      const refs = cleaned.match(/[A-Za-z_$][\w$]*/g) ?? [];
      // 排除属性访问 `x.y` 的 `.y` 与对象字面量键 `key:`（保守跳过）
      const inputs: string[] = [];
      for (const r of refs) {
        if (r === m[1]) continue;
        const idx = cleaned.indexOf(r);
        const prev = idx > 0 ? cleaned[idx - 1] : '';
        const after = cleaned.slice(idx + r.length).trimStart();
        if (prev === '.') continue;
        if (after.startsWith(':')) continue;
        inputs.push(r);
      }
      add(m[1]!, inputs);
    }
  }
  return deps;
}

function reachableVars(start: string, deps: ReadonlyMap<string, ReadonlySet<string>>): Set<string> {
  const seen = new Set<string>();
  const stack = [start];
  while (stack.length > 0) {
    const v = stack.pop()!;
    const next = deps.get(v);
    if (!next) continue;
    for (const n of next) {
      if (seen.has(n)) continue;
      seen.add(n);
      stack.push(n);
    }
  }
  return seen;
}

export interface GateFailureRoot {
  /** 根对象名（唯一 key） */
  key: string;
  /** 该根发射产生的变量名 */
  varName: string;
}

/**
 * 把同一 pass 的失败根分成「本 pass 冻结」与「推迟到下一 pass 重裁」。
 * 若一个失败根的变量传递依赖另一个失败根的变量 ⇒ 它是下游，推迟。
 * 若失败集合构成依赖环（或变量重名）导致没有任何上游可冻结 ⇒ 全部冻结，
 * 保证循环必然收敛（最坏下一 pass 仍按原逻辑冻结）。
 */
export function partitionGateFailures(
  failing: readonly GateFailureRoot[],
  deps: ReadonlyMap<string, ReadonlySet<string>>,
): { freeze: Set<string>; defer: Set<string> } {
  const freeze = new Set<string>();
  const defer = new Set<string>();
  if (failing.length <= 1) {
    for (const f of failing) freeze.add(f.key);
    return { freeze, defer };
  }
  const reach = new Map<string, Set<string>>();
  for (const f of failing) reach.set(f.key, reachableVars(f.varName, deps));
  for (const f of failing) {
    const downstream = failing.some(
      (g) => g.key !== f.key && (g.varName === f.varName || reach.get(f.key)!.has(g.varName)),
    );
    if (downstream) defer.add(f.key);
    else freeze.add(f.key);
  }
  if (freeze.size === 0) {
    // 纯环/重名：全部冻结，避免死循环
    for (const k of defer) freeze.add(k);
    defer.clear();
  }
  return { freeze, defer };
}
