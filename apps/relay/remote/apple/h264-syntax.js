// Bounded H.264 bitstream helpers shared by app-owned header adaptations.
(() => {
  class Bits {
    constructor(bytes) { this.bytes = bytes; this.position = 0; }
    read(count) {
      if (count > 32 || this.position + count > this.bytes.length * 8 || this.position + count > 4096) {
        throw Error('Invalid H.264 reference header');
      }
      let value = 0;
      while (count--) {
        value = value * 2 + (this.bytes[this.position >> 3] >> (7 - (this.position & 7)) & 1);
        this.position++;
      }
      return value;
    }
    unsigned() {
      let zeros = 0;
      while (!this.read(1)) if (++zeros > 16) throw Error('Oversized H.264 header integer');
      return 2 ** zeros - 1 + this.read(zeros);
    }
    signed() { const value = this.unsigned(); return value & 1 ? (value + 1) / 2 : -value / 2; }
  }
  class Header {
    constructor() { this.bits = []; }
    write(value, count = 1) {
      for (let bit = count - 1; bit >= 0; bit--) this.bits.push(value >>> bit & 1);
    }
    unsigned(value) {
      if (!Number.isInteger(value) || value < 0 || value > 65535) throw Error('Invalid H.264 reference number');
      const width = Math.floor(Math.log2(value + 1)) + 1;
      this.write(0, width - 1); this.write(value + 1, width);
    }
    copy(bytes, start, end) {
      for (let bit = start; bit < end; bit++) this.bits.push(bytes[bit >> 3] >> (7 - (bit & 7)) & 1);
    }
    bytes(padding = 1) {
      // CABAC uses one padding bits; SPS rbsp_trailing_bits uses zeros.
      while (this.bits.length % 8) this.bits.push(padding);
      const bytes = new Uint8Array(this.bits.length / 8);
      for (let bit = 0; bit < this.bits.length; bit++) bytes[bit >> 3] |= this.bits[bit] << (7 - (bit & 7));
      return bytes;
    }
  }
  function unescape(unit) {
    const bytes = new Uint8Array(unit.length - 1);
    let length = 0;
    for (let index = 1; index < unit.length; index++) {
      if (index >= 3 && unit[index] === 3 && unit[index - 1] === 0 && unit[index - 2] === 0) continue;
      bytes[length++] = unit[index];
    }
    return bytes.subarray(0, length);
  }
  function escape(header, bytes) {
    const unit = new Uint8Array(1 + bytes.length + Math.ceil(bytes.length / 2));
    let length = 1, zeros = 0; unit[0] = header;
    for (const byte of bytes) {
      if (zeros === 2 && byte <= 3) { unit[length++] = 3; zeros = 0; }
      unit[length++] = byte; zeros = byte === 0 ? zeros + 1 : 0;
    }
    return unit.subarray(0, length);
  }
  // Parse through frame cropping; callers can inspect or adapt metadata while
  // retaining every remaining VUI field and the original encoded picture data.
  function sequenceHeader(unit) {
    const bytes = unescape(unit), bits = new Bits(bytes);
    const profile = bits.read(8); bits.read(16); bits.unsigned();
    if ([100,110,122,244,44,83,86,118,128,138,139,134,135].includes(profile)) {
      const chroma = bits.unsigned();
      if (chroma > 3) throw Error('Invalid RDP H.264 chroma format');
      if (chroma === 3) bits.read(1);
      bits.unsigned(); bits.unsigned(); bits.read(1);
      if (bits.read(1)) for (let list = 0; list < (chroma === 3 ? 12 : 8); list++) {
        if (!bits.read(1)) continue;
        let last = 8, next = 8;
        for (let index = 0; index < (list < 6 ? 16 : 64); index++) {
          if (next) next = (last + bits.signed() + 256) % 256;
          if (next) last = next;
        }
      }
    }
    bits.unsigned();
    const order = bits.unsigned();
    if (order === 0) bits.unsigned();
    else if (order === 1) {
      bits.read(1); bits.signed(); bits.signed();
      const count = bits.unsigned();
      if (count > 255) throw Error('Invalid RDP H.264 picture order');
      for (let index = 0; index < count; index++) bits.signed();
    } else if (order !== 2) throw Error('Invalid RDP H.264 picture order');
    bits.unsigned(); bits.read(1);
    const width = (bits.unsigned() + 1) * 16, mapHeight = (bits.unsigned() + 1) * 16;
    const frameOnly = bits.read(1);
    if (!frameOnly) bits.read(1);
    const height = mapHeight * (2 - frameOnly);
    bits.read(1);
    const cropStart = bits.position, crop = [];
    if (bits.read(1)) for (let index = 0; index < 4; index++) crop.push(bits.unsigned());
    return {bytes,bits,width,height,cropStart,cropEnd:bits.position,crop};

  }
  const syntax = {Bits, Header, unescape, escape, sequenceHeader};
  globalThis.RelayH264Syntax = syntax;
  if (typeof window !== 'undefined' && window.RelayApple) window.RelayApple.H264Syntax = syntax;
})();
