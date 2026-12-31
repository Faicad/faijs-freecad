export function fileURLToPath(url) {
  let s = String(url);
  if (!s.startsWith('file:')) return s;
  s = s.replace(/^file:\/\//i, '');
  s = decodeURIComponent(s);
  if (/^\/[A-Za-z]:/.test(s)) s = s.slice(1);
  return s.replace(/\//g, '\\');
}
