function host() {
  const h = globalThis.FaijsHost;
  if (!h) throw new Error('[faijs-freecad-native] FaijsHost is not initialized');
  return h;
}
export async function initOcctWasm() { return await host().initOcctWasm(); }
export function getOcctKernel() { return host().getOcctKernel(); }
