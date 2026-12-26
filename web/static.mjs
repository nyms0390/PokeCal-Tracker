// The files the tracker's code reads from disk (screen profiles, PokéCal's catalogs, the model's character list): the
// site serves them under app/, and each worker puts them where the code looks, before any of it runs.
import { T } from './node/shared.mjs';
import { mkdirSync, writeFileSync } from './node/fs.mjs';
import { dirname } from './node/path.mjs';

async function fetched(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} for ${url}`);
  return new Uint8Array(await res.arrayBuffer());
}
export async function loadFiles(load = fetched) {
  const at = (path) => new URL(path, T.base).href;
  const list = JSON.parse(new TextDecoder().decode(await load(at('files.json'))));
  await Promise.all(list.map(async (path) => {
    const data = await load(at(path));
    mkdirSync(dirname(`/${path}`), { recursive: true });
    writeFileSync(`/${path}`, data);
  }));
}
