// MS-RDPBCGR static virtual channels. Compression is not advertised.
export class VirtualChannel {
  constructor(send, receive, limit, showProtocol = false, sendLimit = limit) {
    this.send = send;
    this.deliver = receive;
    this.limit = limit;
    this.sendLimit = sendLimit;
    this.outgoing = [];
    this.queuedBytes = 0;
    this.showProtocol = showProtocol;
    this.pending = null;
  }
  write(bytes) {
    if (!bytes.length || bytes.length > this.sendLimit) throw Error('Invalid RDP channel message size');
    if (this.queuedBytes + bytes.length > this.sendLimit + 65536) throw Error('RDP channel output queue full');
    this.outgoing.push({bytes, offset:0});
    this.queuedBytes += bytes.length;
    if (!this.blocked) this.drain();
  }
  drain() {
    this.blocked = false;
    while (this.outgoing.length) {
      const {bytes, offset} = this.outgoing[0];
      const end = Math.min(offset + 1600, bytes.length);
      const packet = new Uint8Array(8 + end - offset), view = new DataView(packet.buffer);
      view.setUint32(0, bytes.length, true);
      view.setUint32(4, (this.showProtocol ? 0x10 : 0) | (offset === 0 ? 1 : 0) | (end === bytes.length ? 2 : 0), true);
      packet.set(bytes.subarray(offset, end), 8);
      this.queuedBytes -= end - offset;
      if (end === bytes.length) this.outgoing.shift();
      else this.outgoing[0].offset = end;
      // A false write result means this fragment was accepted. Resume with
      // the next one when TLS drains, leaving room for interactive input.
      if (this.send(packet) === false) { this.blocked = true; return; }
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
