// Bounded byte streams and big-endian fields for Apple's RFB extension.
(() => {
  const text = value => new TextEncoder().encode(value);
  function join(...parts) {
    const result = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
    let offset = 0;
    for (const part of parts) { result.set(part, offset); offset += part.length; }
    return result;
  }
  function number(value, length) {
    const result = new Uint8Array(length), view = new DataView(result.buffer);
    if (length === 1) view.setUint8(0, value);
    else if (length === 2) view.setUint16(0, value);
    else if (length === 4) view.setUint32(0, value);
    else throw Error('Unsupported Apple integer width');
    return result;
  }
  const field = (value, width) => join(number(value.length, width), value);
  class Fields {
    constructor(bytes) { this.bytes = bytes; this.offset = 0; }
    take(length) {
      if (!Number.isInteger(length) || length < 0 || length > this.bytes.length - this.offset) {
        throw Error(`Truncated Apple message at byte ${this.offset}: requested ${length}, available ${this.bytes.length - this.offset}`);
      }
      const value = this.bytes.subarray(this.offset, this.offset + length);
      this.offset += length;
      return value;
    }
    number(length) {
      const bytes = this.take(length), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
      if (length === 1) return view.getUint8(0);
      if (length === 2) return view.getUint16(0);
      if (length === 4) return view.getUint32(0);
      if (length === 8) return view.getBigUint64(0);
      throw Error('Unsupported Apple integer width');
    }
    field(width) { return this.take(this.number(width)); }
    get remaining() { return this.bytes.length - this.offset; }
  }
  class ByteStream {
    constructor(drain) {
      this.chunks = []; this.index = this.offset = this.available = this.consumed = 0;
      this.drain = drain;
    }
    feed(bytes) {
      if (this.closed) return;
      if (this.available + bytes.length > 8 * 1024 * 1024) throw Error('Apple receive queue exceeds limit');
      if (bytes.length) { this.chunks.push(bytes); this.available += bytes.length; }
      this.deliver();
    }
    read(length) {
      if (this.closed) return Promise.reject(Error('Apple connection closed'));
      if (this.pending || !Number.isInteger(length) || length < 0 || length > 1048576) return Promise.reject(Error('Invalid Apple stream read'));
      return new Promise((resolve, reject) => {
        this.pending = {length, resolve, reject}; this.deliver();
      });
    }
    deliver() {
      const pending = this.pending;
      if (!pending || this.available < pending.length) return;
      this.pending = null;
      const result = new Uint8Array(pending.length);
      let copied = 0;
      while (copied < result.length) {
        const chunk = this.chunks[this.index];
        const length = Math.min(result.length - copied, chunk.length - this.offset);
        result.set(chunk.subarray(this.offset, this.offset + length), copied);
        copied += length; this.offset += length;
        if (this.offset === chunk.length) { this.index++; this.offset = 0; }
      }
      if (this.index === this.chunks.length || this.index >= 128) {
        this.chunks = this.chunks.slice(this.index); this.index = 0;
      }
      this.available -= result.length; this.consumed += result.length;
      pending.resolve(result); this.drain?.();
    }
    async number(length) { return new Fields(await this.read(length)).number(length); }
    async frame() {
      const length = await this.number(4);
      if (!length || length > 65536) throw Error('Invalid Apple authentication frame');
      return this.read(length);
    }
    close() {
      this.closed = true; this.pending?.reject(Error('Apple connection closed'));
      this.pending = null; this.chunks = []; this.available = 0;
    }
  }
  window.RelayApple = {text, join, number, field, Fields, ByteStream};
})();
