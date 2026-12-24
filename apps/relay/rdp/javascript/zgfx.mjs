// MS-RDPEGFX 2.2.5 / 3.1.9.1: RDP 8 bulk compression (ZGFX).
// One instance belongs to one server-to-client graphics channel. History is
// shared by compressed and raw segments, including segments in later messages.
// Protocol: https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-rdpegfx/2681e919-443d-4689-a1c6-9af4bfcc1d5a
const HISTORY_SIZE = 2500000;
const SEGMENT_LIMIT = 65535;
const MESSAGE_LIMIT = 64 * 1024 * 1024;

// Static Huffman assignments: prefix, extra distance bits, distance base.
// Literal codes use a negative bit count and store the literal as their base.
const TOKENS = [
  ['10001',5,0], ['10010',7,32], ['10011',9,160],
  ['10100',10,672], ['10101',12,1696],
  ['11000',-1,0x00], ['11001',-1,0x01],
  ['101100',14,5792], ['101101',15,22176],
  ['110100',-1,0x02], ['110101',-1,0x03], ['110110',-1,0xff],
  ['1011100',18,54944], ['1011101',20,317088],
  ['1101110',-1,0x04], ['1101111',-1,0x05], ['1110000',-1,0x06],
  ['1110001',-1,0x07], ['1110010',-1,0x08], ['1110011',-1,0x09],
  ['1110100',-1,0x0a], ['1110101',-1,0x0b], ['1110110',-1,0x3a],
  ['1110111',-1,0x3b], ['1111000',-1,0x3c], ['1111001',-1,0x3d],
  ['1111010',-1,0x3e], ['1111011',-1,0x3f], ['1111100',-1,0x40],
  ['1111101',-1,0x80],
  ['10111100',20,1365664], ['10111101',21,2414240],
  ['11111100',-1,0x0c], ['11111101',-1,0x38],
  ['11111110',-1,0x39], ['11111111',-1,0x66],
  ['101111100',22,4511392], ['101111101',23,8705696],
  ['101111110',24,17094304],
];
// Nine bits cover every prefix. A leading zero encodes the next eight
// bits literally. Shorter prefixes share an entry for every possible suffix.
const TOKEN_CODES = new Array(512);
for (let byte = 0; byte < 256; byte++)
  TOKEN_CODES[byte] = {length:9, bits:-1, base:byte};
for (const [prefix,bits,base] of TOKENS) {
  const count = 1 << (9 - prefix.length);
  const start = parseInt(prefix, 2) * count;
  TOKEN_CODES.fill({length:prefix.length, bits, base}, start, start + count);
}

class Bits {
  constructor(bytes) {
    const padding = bytes.at(-1);
    if (bytes.length < 1 || padding > 7) throw Error('Invalid ZGFX padding');
    this.bytes = bytes;
    this.end = (bytes.length - 1) * 8 - padding;
    this.at = 0;
    if (this.end < 0) throw Error('Truncated ZGFX bit stream');
  }
  read(count) {
    if (this.at + count > this.end) throw Error('Truncated ZGFX token');
    let result = 0;
    while (count) {
      const available = 8 - this.at % 8, take = Math.min(count,available);
      const value = (this.bytes[this.at >> 3] >> (available - take)) & ((1 << take) - 1);
      result = result * (1 << take) + value;
      this.at += take; count -= take;
    }
    return result;
  }
  raw(count) {
    this.at = Math.ceil(this.at / 8) * 8;
    if (this.at + count * 8 > this.end) throw Error('Truncated ZGFX unencoded run');
    const start = this.at / 8;
    this.at += count * 8;
    return this.bytes.subarray(start,start + count);
  }
}

export class Zgfx {
  constructor() {
    this.history = new Uint8Array(HISTORY_SIZE);
    this.position = 0;
  }
  remember(bytes) {
    const first = Math.min(bytes.length,HISTORY_SIZE - this.position);
    this.history.set(bytes.subarray(0,first),this.position);
    this.history.set(bytes.subarray(first),0);
    this.position = (this.position + bytes.length) % HISTORY_SIZE;
  }
  segment(bytes) {
    if (bytes.length < 2 || bytes.length > SEGMENT_LIMIT + 1001)
      throw Error('Invalid ZGFX segment size');
    if (bytes[0] !== 0x04 && bytes[0] !== 0x24) throw Error('Unsupported ZGFX compression flags');
    if (bytes[0] === 0x04) {
      const raw = bytes.subarray(1);
      if (raw.length > SEGMENT_LIMIT) throw Error('ZGFX segment exceeds output limit');
      this.remember(raw);
      return raw;
    }
    const input = new Bits(bytes.subarray(1)), output = new Uint8Array(SEGMENT_LIMIT);
    let used = 0;
    while (input.at < input.end) {
      // The final byte holds the padding count, so a two-byte peek is
      // always in bounds. Only consume a prefix contained in the bit stream.
      const index = input.at >>> 3;
      const pair = (input.bytes[index] << 8) | input.bytes[index + 1];
      const token = TOKEN_CODES[(pair >>> (7 - (input.at & 7))) & 511];
      if (!token) throw Error('Unknown ZGFX token');
      input.at += token.length;
      if (input.at > input.end) throw Error('Truncated ZGFX token');
      if (token.bits < 0) {
        if (used === SEGMENT_LIMIT) throw Error('ZGFX segment exceeds output limit');
        output[used++] = token.base;
        this.history[this.position++] = token.base;
        if (this.position === HISTORY_SIZE) this.position = 0;
        continue;
      }
      const value = token.base + input.read(token.bits);
      if (value === 0) {
        const count = input.read(15);
        if (used + count > SEGMENT_LIMIT) throw Error('ZGFX run exceeds output limit');
        const raw = input.raw(count);
        output.set(raw,used); used += count;
        this.remember(raw);
        continue;
      }
      if (value > HISTORY_SIZE) throw Error('ZGFX match exceeds history limit');
      let count = 3;
      if (input.read(1)) {
        let extra = 2;
        count = 4;
        while (input.read(1)) {
          count *= 2; extra++;
          if (count > SEGMENT_LIMIT) throw Error('ZGFX match exceeds output limit');
        }
        count += input.read(extra);
      }
      if (used + count > SEGMENT_LIMIT) throw Error('ZGFX match exceeds output limit');
      // Read up to one distance from history, then repeat already copied bytes
      // for overlapping matches. Only the resulting run updates the ring.
      const start = (this.position + HISTORY_SIZE - value) % HISTORY_SIZE;
      const fromHistory = Math.min(count,value);
      const first = Math.min(fromHistory,HISTORY_SIZE - start);
      output.set(this.history.subarray(start,start + first),used);
      output.set(this.history.subarray(0,fromHistory - first),used + first);
      let copied = fromHistory;
      while (copied < count) {
        const take = Math.min(copied,count - copied);
        output.copyWithin(used + copied,used,used + take);
        copied += take;
      }
      this.remember(output.subarray(used,used + count));
      used += count;
    }
    return output.subarray(0,used);
  }
  decode(bytes) {
    if (!(bytes instanceof Uint8Array) || !bytes.length) throw Error('Missing ZGFX message');
    if (bytes[0] === 0xe0) return this.segment(bytes.subarray(1)).slice();
    if (bytes[0] !== 0xe1 || bytes.length < 7) throw Error('Invalid ZGFX segmented header');
    const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    const count = view.getUint16(1,true), size = view.getUint32(3,true);
    if (!count || !size || size > MESSAGE_LIMIT || size > count * SEGMENT_LIMIT)
      throw Error('Invalid ZGFX multipart output size');
    // Check framing before allocating from a declared, remotely supplied size.
    const segments = [];
    for (let index = 0, at = 7; index < count; index++) {
      if (at + 4 > bytes.length) throw Error('Truncated ZGFX segment header');
      const length = view.getUint32(at,true); at += 4;
      if (length < 2 || length > SEGMENT_LIMIT + 1001 || at + length > bytes.length)
        throw Error('Invalid ZGFX segment length');
      segments.push(bytes.subarray(at,at + length)); at += length;
      if (index === count - 1 && at !== bytes.length) throw Error('Trailing ZGFX multipart data');
    }
    const output = new Uint8Array(size);
    let used = 0;
    for (const segment of segments) {
      const decoded = this.segment(segment);
      if (used + decoded.length > size) throw Error('ZGFX multipart exceeds declared size');
      output.set(decoded,used); used += decoded.length;
    }
    if (used !== size) throw Error('ZGFX multipart does not match declared size');
    return output;
  }
}
