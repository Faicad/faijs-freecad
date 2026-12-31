// '@faicad/faijs/shape' shim：同一 FaijsHost 运行时里的形状槽访问。
function shapeNs() {
  const ns = globalThis.FaijsHost?.subpaths?.['@faicad/faijs/shape'];
  if (!ns) throw new Error('[faijs-freecad-native] shape subpath is unavailable');
  return ns;
}
export function brepOf(shape) { return globalThis.FaijsHost.brepOf(shape); }
export function getSlot(shape) { return shapeNs().getSlot(shape); }
