// node:path for paths with "/".
export const isAbsolute = (p) => p.startsWith('/');
export function join(...parts) {
  const out = [], all = parts.filter(Boolean).join('/');
  for (const s of all.split('/')) { if (s === '..') out.pop(); else if (s && s !== '.') out.push(s); }
  return `${isAbsolute(all) ? '/' : ''}${out.join('/')}${all.endsWith('/') && out.length ? '/' : ''}`;
}
export function resolve(...parts) { let at = '/'; for (const p of parts) at = isAbsolute(p) ? p : `${at}/${p}`; return join(at).replace(/(.)\/$/, '$1'); }
export const dirname = (p) => { const s = p.replace(/\/+$/, ''), i = s.lastIndexOf('/'); return i > 0 ? s.slice(0, i) : i === 0 ? '/' : '.'; };
export const basename = (p, ext = '') => { const b = p.replace(/\/+$/, '').split('/').at(-1); return ext && b !== ext && b.endsWith(ext) ? b.slice(0, -ext.length) : b; };
export const extname = (p) => basename(p).match(/.(\.[^.]*)$/)?.[1] ?? '';
