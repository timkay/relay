// Private local viewer handshake, sent before the RFB greeting. The viewer
// performs a real decoder preflight before asserting AVC420 support.
export class ViewerCapabilities {
  constructor() { this.bytes = new Uint8Array(8); this.length = 0; }
  receive(bytes) {
    if (!(bytes instanceof Uint8Array) || this.length + bytes.length > 8)
      throw Error('Invalid RDP viewer capability packet');
    this.bytes.set(bytes, this.length);
    this.length += bytes.length;
    if (this.length < 8) return null;
    const data = this.bytes;
    if (data[0] !== 0x52 || data[1] !== 0x44 || data[2] !== 0x50 || data[3] !== 0x43 ||
        data[4] !== 1 || (data[5] & ~3) !== 0 || data[5] === 2 || data[6] !== 0 || data[7] !== 0)
      throw Error('Unsupported RDP viewer capability packet');
    return {avc420:(data[5] & 1) !== 0,avc444:(data[5] & 2) !== 0};
  }
}
