function host() {
  const h = globalThis.FaijsHost;
  if (!h) throw new Error('[faijs-freecad-native] FaijsHost is not initialized');
  return h;
}
export function resolveEdgeSelection(...args) { return host().resolveEdgeSelection(...args); }
export function subShapeHandles(...args) { return host().subShapeHandles(...args); }
export function resolveStepHandles(...args) { return host().resolveStepHandles(...args); }
