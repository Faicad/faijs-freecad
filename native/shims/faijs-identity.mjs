function host() {
  const h = globalThis.FaijsHost;
  if (!h) throw new Error('[faijs-freecad-native] FaijsHost is not initialized');
  return h;
}
export function asPartName(...args) { return host().asPartName(...args); }
export function asSelectorKey(...args) { return host().asSelectorKey(...args); }
