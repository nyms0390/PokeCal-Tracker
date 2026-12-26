import { deflateSync as deflateRaw, inflateSync as inflateRaw, unzlibSync, zlibSync } from 'fflate';
import { Buffer } from 'buffer';

const out = (u) => Buffer.from(u.buffer, u.byteOffset, u.byteLength);
export const inflateSync = (d) => out(unzlibSync(d));
export const inflateRawSync = (d) => out(inflateRaw(d));
export const deflateSync = (d) => out(zlibSync(d));
export const deflateRawSync = (d) => out(deflateRaw(d));
let table = null;
export function crc32(data, value = 0) {
  table ??= Uint32Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  let c = ~value >>> 0;
  for (const b of typeof data === 'string' ? Buffer.from(data) : data) c = table[(c ^ b) & 255] ^ (c >>> 8);
  return ~c >>> 0;
}
