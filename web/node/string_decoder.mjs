export class StringDecoder {
  #d;
  constructor(enc = 'utf8') { this.#d = new TextDecoder(enc === 'utf8' ? 'utf-8' : enc); }
  write(chunk) { return this.#d.decode(chunk, { stream: true }); }
  end() { return this.#d.decode(); }
}
