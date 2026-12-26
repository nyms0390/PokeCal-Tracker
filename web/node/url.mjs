// A path is a file of the site where one is asked for as an address: /app/x is served at <base>app/x, so that
// `import(pathToFileURL(path))` loads it. fs.mjs reads such an address back as the path.
import { T } from './shared.mjs';

export const fileURLToPath = (u) => decodeURIComponent(new URL(u).pathname);
export const pathToFileURL = (p) => new URL(encodeURI(p.replace(/^\//, '')), T.base || 'file:///');
