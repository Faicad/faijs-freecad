// 最小 node:path shim：rehearse-core 只用到 resolve(process.cwd(), '../faijs/...')。
const DRIVE = /^[A-Za-z]:/;
function toBackslashes(p) { return String(p).replace(/\//g, '\\'); }
export function resolve(...segments) {
  const cwd = (globalThis.process?.cwd && globalThis.process.cwd()) || 'C:\\';
  let resolved = '';
  for (let i = segments.length - 1; i >= -1; i--) {
    const seg = i >= 0 ? segments[i] : cwd;
    if (seg === undefined || seg === null || seg === '') continue;
    const s = toBackslashes(seg);
    resolved = resolved ? s.replace(/\\+$/, '') + '\\' + resolved : s;
    if (/^[A-Za-z]:\\/.test(resolved) || resolved.startsWith('\\\\')) break;
  }
  const parts = [];
  let prefix = '';
  let s = resolved;
  if (DRIVE.test(s)) { prefix = s.slice(0, 2); s = s.slice(2); }
  for (const seg of s.split('\\')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') { if (parts.length) parts.pop(); continue; }
    parts.push(seg);
  }
  return prefix ? `${prefix}\\${parts.join('\\')}` : `\\${parts.join('\\')}`;
}
export default { resolve };
