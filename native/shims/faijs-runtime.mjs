// faijs runtime 入口 shim（native bundle 内）：复用 FaijsHost 的完整 cad-runtime，
// 但固定走「defer 三角化 + 不物化 + 不建拓扑」模式：转换期只需要 BREP/精确度量，
// 不需要显示网格。
function host() {
  const h = globalThis.FaijsHost;
  if (!h) throw new Error('[faijs-freecad-native] FaijsHost is not initialized');
  return h;
}

export function createRuntime(ports, libs, options) {
  const h = host();
  const rt = h.createRuntime(ports, libs, { ...(options || {}), tessellationTiming: 'defer' });
  rt.materializeDeferredTessellations = () => {};
  const origExecute = rt.execute.bind(rt);
  rt.execute = (code, opts) => origExecute(code, { ...(opts || {}), topology: 'off' });
  return rt;
}
