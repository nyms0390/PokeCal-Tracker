// OCR model files: downloaded on first use into a cache folder, checked by SHA-256, never in git.
//   POKECAL_MODELS=<dir> overrides the folder. `node reader/models.mjs [name]` fetches a model ahead of time.
// Recognition models come from RapidOCR's ONNX exports of PaddleOCR (Apache-2.0), with the SHA-256s RapidOCR lists in
// its default_models.yaml (rapidocr 3.10.1). The same files ship inside the rapidocr wheel on PyPI, which is the
// fallback source where modelscope.cn can't be reached. Dictionaries come from PaddleOCR's repo at a fixed tag.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

const MS = 'https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0/onnx';
const WHEEL = 'https://files.pythonhosted.org/packages/95/6b/9867b4316ef83931a631470c9a79145a4f1206866085363b012b7bf58c75/rapidocr-3.10.1-py3-none-any.whl';
const DICT = 'https://raw.githubusercontent.com/PaddlePaddle/PaddleOCR/v3.8.0/ppocr/utils/dict';

const V6_DICT = { file: 'ppocrv6_dict.txt', url: `${DICT}/ppocrv6_dict.txt`, sha256: 'b5f2bfe2bdd9448429e3e82b51c789775d9b42f2403d082b00662eb77e401c5d' };
const V5_DICT = { file: 'ppocrv5_dict.txt', url: `${DICT}/ppocrv5_dict.txt`, sha256: 'd1979e9f794c464c0d2e0b70a7fe14dd978e9dc644c0e71f14158cdf8342af1b' };

export const MODELS = {
  'ppocrv6-small': {
    rec: { file: 'PP-OCRv6_rec_small.onnx', sha256: '6f327246b50388f3c176ae304bd95767ea6dc0c9ae92153ef8cbe210b3c14884',
      urls: [`${MS}/PP-OCRv6/rec/PP-OCRv6_rec_small.onnx`], wheel: 'rapidocr/models/PP-OCRv6_rec_small.onnx' },
    dict: V6_DICT,
  },
  'ppocrv6-tiny': {
    rec: { file: 'PP-OCRv6_rec_tiny.onnx', sha256: 'e16e242de5937ad92609223f19bc2aff3727ee40b095f996907c24749bad251b',
      urls: [`${MS}/PP-OCRv6/rec/PP-OCRv6_rec_tiny.onnx`] },
    dict: V6_DICT,
  },
  'ppocrv5-mobile': {
    rec: { file: 'ch_PP-OCRv5_rec_mobile.onnx', sha256: '5825fc7ebf84ae7a412be049820b4d86d77620f204a041697b0494669b1742c5',
      urls: [`${MS}/PP-OCRv5/rec/ch_PP-OCRv5_rec_mobile.onnx`] },
    dict: V5_DICT,
  },
};
export const DEFAULT_MODEL = 'ppocrv6-small';

export function modelsDir() {
  if (process.env.POKECAL_MODELS) return process.env.POKECAL_MODELS;
  if (process.platform === 'win32') return join(process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'poke-cal-tracker', 'models');
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Caches', 'poke-cal-tracker', 'models');
  return join(process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache'), 'poke-cal-tracker', 'models');
}

const sha = (buf) => createHash('sha256').update(buf).digest('hex');

async function fetchBuf(url) {
  const r = await fetch(url, { redirect: 'follow' });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return Buffer.from(await r.arrayBuffer());
}

// One member of a zip file (the wheel), found through the central directory.
function unzipMember(zip, name) {
  let eocd = zip.length - 22;
  while (eocd >= 0 && zip.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  if (eocd < 0) throw new Error('not a zip');
  let p = zip.readUInt32LE(eocd + 16);
  const n = zip.readUInt16LE(eocd + 10);
  for (let i = 0; i < n; i++) {
    const method = zip.readUInt16LE(p + 10), csize = zip.readUInt32LE(p + 20);
    const nlen = zip.readUInt16LE(p + 28), elen = zip.readUInt16LE(p + 30), clen = zip.readUInt16LE(p + 32), local = zip.readUInt32LE(p + 42);
    if (zip.toString('utf8', p + 46, p + 46 + nlen) === name) {
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const data = zip.subarray(start, start + csize);
      return method === 0 ? data : inflateRawSync(data);
    }
    p += 46 + nlen + elen + clen;
  }
  throw new Error(`${name} not in the zip`);
}

async function ensure(spec, log) {
  const dir = modelsDir();
  const path = join(dir, spec.file);
  if (existsSync(path)) {
    if (sha(readFileSync(path)) === spec.sha256) return path;
    log(`${spec.file}: checksum mismatch, downloading again`);
  }
  mkdirSync(dir, { recursive: true });
  const errors = [];
  const sources = [...(spec.urls ?? (spec.url ? [spec.url] : [])).map((u) => ({ u })), ...(spec.wheel ? [{ u: WHEEL, member: spec.wheel }] : [])];
  for (const { u, member } of sources) {
    try {
      log(`downloading ${spec.file} from ${new URL(u).host}${member ? ' (PyPI wheel)' : ''}…`);
      let buf = await fetchBuf(u);
      if (member) buf = unzipMember(buf, member);
      const got = sha(buf);
      if (got !== spec.sha256) throw new Error(`checksum ${got} ≠ ${spec.sha256}`);
      writeFileSync(`${path}.part`, buf);
      renameSync(`${path}.part`, path);
      return path;
    } catch (e) { errors.push(`${u}: ${e.message}`); }
  }
  throw new Error(`could not get ${spec.file}:\n  ${errors.join('\n  ')}\nPut the file in ${dir} by hand, or set POKECAL_MODELS.`);
}

// Paths of a model's files, downloading what's missing. name: a key of MODELS, or a path to an .onnx (then dict is required).
export async function modelFiles(name = DEFAULT_MODEL, { dict, log = (s) => process.stderr.write(`${s}\n`) } = {}) {
  if (name.endsWith('.onnx')) return { model: name, dict };
  const m = MODELS[name];
  if (!m) throw new Error(`unknown model ${name} (have ${Object.keys(MODELS).join(', ')})`);
  return { model: await ensure(m.rec, log), dict: dict ?? (await ensure(m.dict, log)) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const n of process.argv.slice(2).length ? process.argv.slice(2) : [DEFAULT_MODEL]) console.log(n, await modelFiles(n));
}
