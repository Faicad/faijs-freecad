function host() {
  const h = globalThis.FaijsHost;
  if (!h) throw new Error('[faijs-freecad-native] FaijsHost is not initialized');
  return h;
}
export function getBrepApi() { return host().getBrepApi(); }
