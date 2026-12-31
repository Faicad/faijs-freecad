/**
 * 转换期 invalid-shape 门禁的静态判定：
 * - 保留外部导入（import_brep/import_step）以及结构容器/克隆（compound/clone）的既有豁免；
 * - 对从被豁免的无效导入源派生出来的结果（如镜像/布尔仍继承 invalid 旗标）一并豁免，
 *   避免把源档自带的外部 BREP invalidity 误报为本仓制造的内核退化。
 */

export interface InvalidShapeLineLike {
  callee: string;
  outputs: readonly string[];
  receiver?: string;
  refs: readonly string[];
}

const EXEMPT_CALLEES = new Set(['import_brep', 'import_step', 'compound', 'clone']);

export function invalidShapesToReject(
  shapes: Iterable<readonly [string, { invalid?: boolean }]>,
  lines: readonly InvalidShapeLineLike[],
): string[] {
  const shapeEntries = [...shapes];
  const lineByName = new Map<string, InvalidShapeLineLike>();
  for (const line of lines) {
    if (line.receiver) lineByName.set(line.receiver, line);
    for (const output of line.outputs) lineByName.set(output, line);
  }

  const inheritedImportInvalid = new Set<string>();
  for (const [name, f] of shapeEntries) {
    const line = lineByName.get(name);
    if (f.invalid && (line?.callee === 'import_brep' || line?.callee === 'import_step')) {
      inheritedImportInvalid.add(name);
    }
  }
  for (let changed = true; changed;) {
    changed = false;
    for (const [name, f] of shapeEntries) {
      if (!f.invalid || inheritedImportInvalid.has(name)) continue;
      const line = lineByName.get(name);
      if (!line) continue;
      const deps = new Set<string>([...(line.receiver ? [line.receiver] : []), ...line.refs]);
      deps.delete(name);
      for (const dep of deps) {
        if (inheritedImportInvalid.has(dep)) {
          inheritedImportInvalid.add(name);
          changed = true;
          break;
        }
      }
    }
  }

  return shapeEntries
    .filter(([name, f]) => {
      if (!f.invalid) return false;
      if (inheritedImportInvalid.has(name)) return false;
      const line = lineByName.get(name);
      if (!line) return false;
      return !EXEMPT_CALLEES.has(line.callee);
    })
    .map(([name]) => name);
}
