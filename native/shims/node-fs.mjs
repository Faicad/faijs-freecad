export function existsSync(path) {
  try { return !!globalThis.__headlessFs?.exists(String(path)); } catch { return false; }
}
export function readFileSync() {
  throw new Error('[faijs-freecad-native] readFileSync is not available in the native bundle; use __headlessFs');
}
