// Lossless ZRLE tiles and the connection's continuous zlib stream.
// Decompression runs in the WebView's standard browser API, not the runtime.
(() => {
  const NEED_MORE = Symbol('incomplete tile');
  class ZRLE {
    constructor(draw, complete, error) {
      this.draw = draw; this.complete = complete; this.error = error;
      this.buffer = new Uint8Array(0);
      const stream = new DecompressionStream('deflate');
      this.writer = stream.writable.getWriter(); this.reader = stream.readable.getReader();
      this.pump().catch(error => { if (!this.closed) this.error(error.message); });
    }
    decode(bytes, rectangle) {
      if (this.current || this.closed) throw Error('Invalid ZRLE stream state');
      this.current = {...rectangle, column: 0, row: 0, inflated: 0};
      this.image = new ImageData(new Uint8ClampedArray(rectangle.width * rectangle.height * 4), rectangle.width, rectangle.height);
      this.pixels = new Uint32Array(this.image.data.buffer);
      this.writer.write(bytes).catch(error => { if (!this.closed) this.error(error.message); });
    }
    async pump() {
      while (!this.closed) {
        const {value, done} = await this.reader.read();
        if (done) return;
        if (!this.current) throw Error('Unexpected ZRLE output');
        this.current.inflated += value.length;
        if (this.current.inflated > this.current.width * this.current.height * 5 + 1048576) throw Error('ZRLE output exceeds desktop limit');
        // Browser implementations may emit a whole frame in one read. Feed
        // small pieces to the tile parser instead of treating that as a tile.
        for (let start = 0; start < value.length; start += 65536) {
          const piece = value.subarray(start, start + 65536);
          if (this.buffer.length + piece.length > 131072) throw Error('ZRLE tile exceeds buffer limit');
          const combined = new Uint8Array(this.buffer.length + piece.length);
          combined.set(this.buffer); combined.set(piece, this.buffer.length); this.buffer = combined;
          while (this.current && this.tile()) {}
          if (this.current.row >= this.current.height && (this.buffer.length || start + piece.length < value.length)) throw Error('Extra ZRLE rectangle data');
        }
        if (this.current && this.current.row >= this.current.height) {
          if (this.buffer.length) throw Error('Extra ZRLE rectangle data');
          this.draw(this.image, this.current.x, this.current.y);
          this.image = this.pixels = null;
          this.current = null; this.complete();
        }
      }
    }
    tile() {
      const tile = this.current;
      if (tile.row >= tile.height) return false;
      const width = Math.min(64, tile.width - tile.column), height = Math.min(64, tile.height - tile.row);
      // Decode into the rectangle itself, avoiding temporary tile images and
      // a second pixel copy. Each tile row uses the rectangle's wider stride.
      const count = width * height, pixels = this.pixels;
      const start = tile.row * tile.width + tile.column;
      let offset = 0;
      const byte = () => { if (offset >= this.buffer.length) throw NEED_MORE; return this.buffer[offset++]; };
      const color = () => (byte() | byte() << 8 | byte() << 16 | 0xff000000) >>> 0;
      const runLength = () => {
        let length = 1, value;
        do { value = byte(); length += value; if (length > count) throw Error('Invalid ZRLE run length'); } while (value === 255);
        return length;
      };
      try {
        const mode = byte();
        if (mode === 0) {
          // Raw tiles contain three bytes per pixel. Check the whole tile once
          // instead of calling the checked byte reader for every color channel.
          const end = offset + count * 3;
          if (end > this.buffer.length) return false;
          const bytes = this.buffer;
          for (let row = 0; row < height; row++) {
            const destination = start + row * tile.width;
            for (let column = 0; column < width; column++, offset += 3) {
              pixels[destination + column] = bytes[offset] | bytes[offset + 1] << 8 | bytes[offset + 2] << 16 | 0xff000000;
            }
          }
        }
        else if (mode === 1) {
          const value = color();
          for (let row = 0; row < height; row++) {
            const destination = start + row * tile.width;
            pixels.fill(value, destination, destination + width);
          }
        }
        else if (mode >= 2 && mode <= 16) {
          const palette = Array.from({length: mode}, color), bits = mode === 2 ? 1 : mode <= 4 ? 2 : 4;
          for (let row = 0; row < height; row++) {
            const destination = start + row * tile.width;
            let packed = 0, remaining = 0;
            for (let column = 0; column < width; column++) {
              if (!remaining) { packed = byte(); remaining = 8; }
              remaining -= bits;
              const index = packed >>> remaining & ((1 << bits) - 1);
              if (index >= palette.length) throw Error('Invalid ZRLE palette index');
              pixels[destination + column] = palette[index];
            }
          }
        } else if (mode === 128 || mode >= 130) {
          const palette = mode === 128 ? null : Array.from({length: mode - 128}, color);
          let position = 0, column = 0, destination = start;
          while (position < count) {
            const index = palette ? byte() : 0;
            if (palette && (index & 127) >= palette.length) throw Error('Invalid ZRLE palette index');
            const value = palette ? palette[index & 127] : color();
            let length = !palette || index & 128 ? runLength() : 1;
            if (position + length > count) throw Error('Invalid ZRLE pixel run');
            while (length) {
              const span = Math.min(length, width - column);
              if (span === 1) pixels[destination] = value;
              else pixels.fill(value, destination, destination + span);
              position += span; length -= span; column += span; destination += span;
              if (column === width) { column = 0; destination += tile.width - width; }
            }
          }
        } else throw Error('Unsupported ZRLE tile mode');
      } catch (error) { if (error === NEED_MORE) return false; throw error; }
      // The next inflate chunk copies only the unconsumed tail. A view here
      // avoids copying that tail again after every 64 × 64 tile.
      this.buffer = this.buffer.subarray(offset);
      tile.column += 64;
      if (tile.column >= tile.width) { tile.column = 0; tile.row += 64; }
      return true;
    }
    close() {
      this.closed = true; this.current = null; this.buffer = new Uint8Array(0);
      this.image = this.pixels = null;
      this.reader.cancel().catch(() => {}); this.writer.abort().catch(() => {});
    }
  }
  if (typeof DecompressionStream === 'function') window.RelayZRLE = ZRLE;
})();
