// Minimal PNG writer (RGB, no filtering), for --content-png and the line-splitting debug pictures.
import { writeFileSync } from 'node:fs';
import { crc32, deflateSync } from 'node:zlib';

// f: { data (packed RGB), width, height }; box: [x, y, w, h] to write (default the whole frame).
export function writePNG(path, f, box) {
  const [x0, y0, w, h] = box && box[2] ? box : [0, 0, f.width, f.height];
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) Buffer.from(f.data.buffer, f.data.byteOffset, f.data.length).copy(raw, y * (w * 3 + 1) + 1, ((y0 + y) * f.width + x0) * 3, ((y0 + y) * f.width + x0 + w) * 3);
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  writeFileSync(path, Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
}
