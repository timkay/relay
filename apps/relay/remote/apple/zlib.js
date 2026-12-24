// Standard RFB zlib encoding (6): one continuous inflate stream per connection.
(() => {
  class Zlib {
    constructor(error) {
      const stream = new DecompressionStream('deflate');
      this.writer = stream.writable.getWriter(); this.reader = stream.readable.getReader();
      this.pump().catch(problem => { if (!this.closed) { this.current?.reject(problem); error(problem.message); } });
    }
    decode(bytes, width, height) {
      if (this.current || this.closed) return Promise.reject(Error('Invalid Apple zlib state'));
      return new Promise((resolve, reject) => {
        this.current = {pixels: new Uint8ClampedArray(width * height * 4), offset: 0, width, height, resolve, reject};
        this.writer.write(bytes).catch(reject);
      });
    }
    async pump() {
      while (!this.closed) {
        const {value, done} = await this.reader.read();
        if (done) { if (!this.closed) throw Error('Apple zlib stream ended'); return; }
        const current = this.current;
        if (!current || value.length > current.pixels.length - current.offset) throw Error('Apple zlib output exceeds rectangle');
        current.pixels.set(value, current.offset); current.offset += value.length;
        if (current.offset !== current.pixels.length) continue;
        for (let index = 3; index < current.pixels.length; index += 4) current.pixels[index] = 255;
        this.current = null;
        current.resolve(new ImageData(current.pixels, current.width, current.height));
      }
    }
    close() {
      this.closed = true; this.current?.reject(Error('Apple zlib closed')); this.current = null;
      this.reader.cancel().catch(() => {}); this.writer.abort().catch(() => {});
    }
  }
  window.RelayApple.Zlib = Zlib;
})();
