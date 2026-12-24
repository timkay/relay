import {VirtualChannel} from './virtual-channel.mjs';

// MS-RDPEDYC v1. Each service owns its payload; this layer only multiplexes
// bounded messages. Neither static-channel nor DVC compression is advertised.
export class DynamicChannels {
  constructor(send, limit = 16 * 1024 * 1024) {
    this.limit = limit;
    this.services = new Map(); this.channels = new Map();
    this.wire = new VirtualChannel(send, bytes => this.message(bytes), limit);
  }
  register(name, service) { this.services.set(name, service); }
  pendingBytes(name) {
    const service = this.services.get(name);
    for (const channel of this.channels.values()) {
      if (channel.service === service && channel.pending) return channel.offset;
    }
    return 0;
  }
  receive(bytes) { this.wire.receive(bytes); }
  reply(header, idBytes, payload) {
    const bytes = new Uint8Array(1 + idBytes.length + payload.length);
    bytes[0] = header; bytes.set(idBytes, 1); bytes.set(payload, 1 + idBytes.length);
    this.wire.write(bytes);
  }
  message(bytes) {
    if (!bytes.length) throw Error('Empty dynamic-channel message');
    const header = bytes[0], command = header >> 4;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (command === 5) {
      if (bytes.length < 4 || ![1,2,3].includes(view.getUint16(2,true))) throw Error('Invalid dynamic-channel capabilities');
      this.wire.write(new Uint8Array([0x50,0,1,0]));
      return;
    }
    const idSize = [1,2,4][header & 3], at = 1 + idSize;
    if (!idSize || bytes.length < at) throw Error('Invalid dynamic-channel ID');
    const read = (offset,size) => size === 1 ? view.getUint8(offset) : size === 2 ? view.getUint16(offset,true) : view.getUint32(offset,true);
    const id = read(1,idSize), idBytes = bytes.slice(1,at);
    if (command === 1) {
      const nameBytes = bytes.subarray(at);
      if (!nameBytes.length || nameBytes.length > 256 || nameBytes.at(-1) !== 0) throw Error('Invalid dynamic-channel name');
      const name = String.fromCharCode(...nameBytes.subarray(0,-1));
      const service = this.services.get(name);
      const accepted = service && !this.channels.has(id) && ![...this.channels.values()].some(channel => channel.service === service);
      const status = new Uint8Array(4);
      new DataView(status.buffer).setUint32(0,accepted ? 0 : 0xc0000001,true);
      if (accepted) this.channels.set(id,{service});
      this.reply(0x10 | (header & 3),idBytes,status);
      if (accepted) service.open(payload => {
        if (!payload.length || payload.length > this.limit) throw Error('Invalid dynamic-channel message size');
        this.reply(0x30 | (header & 3),idBytes,payload);
      });
      return;
    }
    const channel = this.channels.get(id);
    if (!channel) throw Error('Data for unopened dynamic channel');
    if (command === 4) {
      this.channels.delete(id); channel.service.close(); return;
    }
    if (command !== 2 && command !== 3) throw Error('Unsupported dynamic-channel message');
    let payload = bytes.subarray(at);
    if (command === 2) {
      const size = [1,2,4][(header >> 2) & 3];
      if (!size || bytes.length < at + size || channel.pending) throw Error('Invalid dynamic-channel data header');
      const total = read(at,size);
      if (!total || total > this.limit) throw Error('Dynamic-channel message exceeds limit');
      channel.pending = new Uint8Array(total); channel.offset = 0;
      payload = bytes.subarray(at + size);
    }
    if (channel.pending) {
      if (channel.offset + payload.length > channel.pending.length) throw Error('Dynamic-channel data exceeds declared length');
      channel.pending.set(payload,channel.offset); channel.offset += payload.length;
      if (channel.offset !== channel.pending.length) return;
      payload = channel.pending; channel.pending = null;
    }
    channel.service.receive(payload);
  }
}
