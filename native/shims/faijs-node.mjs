// '@faicad/faijs/node' shim：native bundle 无 Node fs，字体字节经 __headlessFs 读取。
function fsRead(path) {
  const fs = globalThis.__headlessFs;
  if (!fs) throw new Error('[faijs-freecad-native] __headlessFs is unavailable');
  const raw = fs.readBytes(path);
  if (raw instanceof ArrayBuffer) return raw.slice(0);
  if (ArrayBuffer.isView(raw)) {
    return raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
  }
  throw new Error(`[faijs-freecad-native] unexpected readBytes result for ${path}`);
}

function exists(p) {
  try { return !!globalThis.__headlessFs?.exists(String(p)); } catch { return false; }
}

export class NodeFontProvider {
  constructor(opts) {
    this.defaultFontPath = opts && opts.defaultFontPath ? opts.defaultFontPath : '';
    this.cache = new Map();
    this.keys = new Map([
      ['default', this.defaultFontPath],
      ['OpenSans', this.defaultFontPath],
      ['OpenSans-Regular', this.defaultFontPath],
    ]);
  }
  __load(path) {
    if (!path) throw new Error('[faijs-freecad-native] default font path is not configured');
    if (this.cache.has(path)) return this.cache.get(path);
    const buf = fsRead(path);
    this.cache.set(path, buf);
    return buf;
  }
  async loadFont(key) {
    const p = this.keys.get(key);
    if (!p) throw new Error(`[NodeFontProvider] font key "${key}" not found. Available: ${this.listFonts().join(', ')}`);
    return this.__load(p);
  }
  async loadDefaultFont() {
    return this.__load(this.defaultFontPath);
  }
  listFonts() {
    return [...this.keys.keys()];
  }
  async resolveFont(nameOrPath) {
    const s = String(nameOrPath || '');
    if (s && exists(s)) return this.__load(s);
    const direct = this.keys.get(s);
    if (direct) return this.__load(direct);
    const stem = s.replace(/\.[a-z0-9]+$/i, '');
    for (const [k, p] of this.keys) {
      if (k.toLowerCase() === s.toLowerCase() || k.toLowerCase() === stem.toLowerCase()) return this.__load(p);
    }
    for (const base of ['C:/Windows/Fonts', 'C:\\Windows\\Fonts']) {
      for (const ext of ['.ttf', '.otf']) {
        const p = `${base}/${stem}${ext}`;
        if (exists(p)) return this.__load(p);
      }
    }
    return null;
  }
}
