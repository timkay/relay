// MS-RDPBCGR static virtual channels. Compression is not advertised.
export class VirtualChannel {
  constructor(send, receive, limit, showProtocol = false) {
    this.send = send;
    this.deliver = receive;
    this.limit = limit;
    this.showProtocol = showProtocol;
    this.pending = null;
  }
  write(bytes) {
    if (!bytes.length || bytes.length > this.limit) throw Error('Invalid RDP channel message size');
    for (let offset = 0; offset < bytes.length; offset += 1600) {
      const end = Math.min(offset + 1600, bytes.length);
      const packet = new Uint8Array(8 + end - offset), view = new DataView(packet.buffer);
      view.setUint32(0, bytes.length, true);
      view.setUint32(4, (this.showProtocol ? 0x10 : 0) | (offset === 0 ? 1 : 0) | (end === bytes.length ? 2 : 0), true);
      packet.set(bytes.subarray(offset, end), 8);
      this.send(packet);
    }
  }
  receive(bytes) {
    if (bytes.length < 8) throw Error('Truncated RDP channel header');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const length = view.getUint32(0, true), flags = view.getUint32(4, true);
    if (!length || length > this.limit || (flags & ~0x13)) throw Error('Unsupported RDP channel size or flags');
    if (flags & 1) {
      if (this.pending) throw Error('Overlapping RDP channel messages');
      this.pending = new Uint8Array(length);
      this.offset = 0;
    }
    if (!this.pending || this.pending.length !== length || this.offset + bytes.length - 8 > length)
      throw Error('Invalid RDP channel fragment');
    this.pending.set(bytes.subarray(8), this.offset);
    this.offset += bytes.length - 8;
    if (flags & 2) {
      if (this.offset !== length) throw Error('Incomplete RDP channel message');
      const message = this.pending;
      this.pending = null;
      this.deliver(message);
    } else if (this.offset === length) throw Error('Missing final RDP channel fragment');
  }
}
