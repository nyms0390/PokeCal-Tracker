// The picture of a window or screen shared from the browser, on its way to the reader. The page posts one JPEG at a
// time; the reader's ffmpeg gets them as one endless multipart stream (`track.mjs --url`).
// The stream runs at a fixed rate and repeats the last picture when no new one has come. So ffmpeg can count frames
// for time, and a share that broke off and was started again goes on in the same capture.
import { FEED_FPS } from '../reader/source.mjs';
import { jpegSize } from '../reader/locate.mjs';

const BOUNDARY = 'frame';
const isJpeg = (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8;

export function createFeed({ fps = FEED_FPS, key = null } = {}) {
  const readers = new Set();
  let last = null, at = Date.now(), closed = false, shape = null;
  const send = (res) => {
    if (!last || res.writableNeedDrain) return; // a reader that is behind skips pictures instead of queueing them
    res.write(Buffer.concat([Buffer.from(`--${BOUNDARY}\r\nContent-Type: image/jpeg\r\nContent-Length: ${last.length}\r\n\r\n`), last, Buffer.from('\r\n')]));
  };
  const timer = setInterval(() => { for (const res of readers) send(res); }, 1000 / fps);
  return {
    key, // what a request for the stream has to bring
    // Takes the newest picture. False when it is not a JPEG.
    push(jpeg) {
      if (!isJpeg(jpeg)) return false;
      at = Date.now();
      // A picture of another shape than the reader was started for is one the page drew before it knew (only()).
      const size = shape && jpegSize(jpeg);
      if (!size || Math.abs(size.width / size.height / shape - 1) <= 0.02) last = jpeg;
      return true;
    },
    // From here on the pictures are for a reader of a screen of this shape (width by height): the last picture is
    // forgotten and others of another shape are left out, because a reader sizes everything on the first one it gets.
    only(aspect) { shape = aspect; last = null; },
    // Milliseconds since the page last sent a picture (or since the start).
    idle: () => Date.now() - at,
    // Answers a reader's request with the stream, until the feed closes or the reader goes away.
    attach(res) {
      res.writeHead(200, { 'content-type': `multipart/x-mixed-replace;boundary=${BOUNDARY}`, 'cache-control': 'no-store' });
      if (closed) { res.end(); return; }
      res.flushHeaders();
      readers.add(res);
      res.on('close', () => readers.delete(res)).on('error', () => readers.delete(res));
    },
    close() {
      closed = true;
      clearInterval(timer);
      for (const res of readers) res.end();
      readers.clear();
    },
  };
}
