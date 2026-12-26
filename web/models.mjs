// Stands in for reader/models.mjs on the site: the model is one of the site's own files (web/build.mjs puts it there,
// checked as the reader checks it), and what the reader downloads later (the Pokémon icons) is kept in the browser.
import { T } from './node/shared.mjs';

export const DEFAULT_MODEL = 'ppocrv6-small';
export const FILES = { model: 'models/PP-OCRv6_rec_small.onnx', dict: 'app/models/ppocrv6_dict.txt' };
export const cacheDir = () => '/cache';
export const modelsDir = () => '/app/models';
export async function modelFiles() {
  return { model: new URL(FILES.model, T.base).href, dict: `/${FILES.dict}` };
}
