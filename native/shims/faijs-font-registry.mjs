// '@faicad/faijs/brep/text/fontRegistry' shim：直接转到 native runtime 实际的 fontRegistry。
function registry() {
  const r = globalThis.FaijsHost?.subpaths?.['@faicad/faijs/brep/text/fontRegistry'];
  if (!r) throw new Error('[faijs-freecad-native] fontRegistry subpath is unavailable');
  return r;
}
export function setFontLoader(loader) { return registry().setFontLoader(loader); }
export function getFontLoader() { return registry().getFontLoader(); }
export function ensureDefaultFont() { return registry().ensureDefaultFont(); }
export function ensureFont(name) { return registry().ensureFont(name); }
export function clearFonts() { return registry().clearFonts(); }
