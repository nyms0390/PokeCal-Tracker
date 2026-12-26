import { Buffer } from 'buffer';
import { sha256 } from '@noble/hashes/sha2.js';

export const randomBytes = (n) => Buffer.from(crypto.getRandomValues(new Uint8Array(n)));
export function createHash(name) {
  if (name !== 'sha256') throw new Error(`No ${name} here.`);
  const h = sha256.create();
  return { update(d) { h.update(typeof d === 'string' ? Buffer.from(d) : d); return this; }, digest: (enc) => Buffer.from(h.digest()).toString(enc) };
}
