// MS-RDPBCGR 2.2.9.1.2: TLS-protected fast-path output alongside TPKT.
// One bounded packet is buffered; legacy RDP encryption is not negotiated.
export class GraphicsTransport {
  constructor() { this.pending = new Uint8Array(); }
  feed(input, receive) {
    if (!(input instanceof Uint8Array)) throw Error('Expected RDP bytes');
    let offset = 0;
    while (offset < input.length || this.pending.length >= 2) {
      const pending = this.pending;
      let needed = 2, headerSize = 0, packetSize = 0;
      const slow = pending[0] === 3;
      if (pending.length >= 2) {
        if (slow) {
          if (pending[1] !== 0) throw Error('Invalid TPKT reserved byte');
          headerSize = 4;
          if (pending.length >= 4) packetSize = pending[2] * 256 + pending[3];
        } else {
          if (pending[0] !== 0) throw Error('Unexpected fast-path security or action');
          headerSize = pending[1] & 128 ? 3 : 2;
          if (pending.length >= headerSize)
            packetSize = headerSize === 2 ? pending[1] : (pending[1] & 127) * 256 + pending[2];
        }
        if (pending.length >= headerSize) {
          if (packetSize < (slow ? 7 : headerSize + 3)) throw Error('Invalid RDP transport length');
          needed = packetSize;
        } else needed = headerSize;
      }
      if (packetSize && pending.length === packetSize) {
        this.pending = new Uint8Array();
        receive({fast:!slow,bytes:slow ? pending : pending.subarray(headerSize)});
        continue;
      }
      if (offset === input.length) return;
      const count = Math.min(needed - pending.length,input.length - offset);
      const next = new Uint8Array(pending.length + count);
      next.set(pending); next.set(input.subarray(offset,offset + count),pending.length);
      this.pending = next;
      offset += count;
      // Process a completed packet even when this was the input's final byte.
      if (packetSize && next.length === packetSize) {
        this.pending = new Uint8Array();
        receive({fast:!slow,bytes:slow ? next : next.subarray(headerSize)});
      }
    }
  }
}

export const MAX_FAST_PATH_UPDATE = 65536;

// One update may span several fast-path packets, notably a high-DPI cursor.
export class FastPathFragments {
  accept(type, bytes, fragment, receive) {
    if (fragment === 0) {
      if (this.parts) throw Error('Unfinished fast-path update');
      receive(type,bytes); return;
    }
    if (fragment === 2) {
      if (this.parts) throw Error('Overlapping fast-path updates');
      this.type = type; this.parts = []; this.length = 0;
    } else if (!this.parts || this.type !== type) throw Error('Unexpected fast-path fragment');
    if (this.length + bytes.length > MAX_FAST_PATH_UPDATE) throw Error('Fast-path update exceeds negotiated limit');
    this.parts.push(bytes.slice()); this.length += bytes.length;
    if (fragment === 1) {
      const complete = new Uint8Array(this.length);
      let offset = 0;
      for (const part of this.parts) { complete.set(part,offset); offset += part.length; }
      this.parts = null; this.length = 0;
      receive(type,complete);
    }
  }
}

export function fastPathUpdates(bytes, receive, fragments) {
  let at = 0;
  while (at < bytes.length) {
    if (at + 3 > bytes.length) throw Error('Truncated fast-path update');
    const header = bytes[at++], type = header & 15;
    const fragment = (header >> 4) & 3;
    if (fragment && !fragments) throw Error('Unrequested fast-path fragmentation');
    const compression = header >> 6;
    if (compression !== 0 && compression !== 2) throw Error('Invalid fast-path compression');
    if (compression === 2) {
      if (at + 3 > bytes.length) throw Error('Truncated fast-path compression header');
      if (bytes[at++] !== 0) throw Error('Unrequested fast-path bulk compression');
    }
    const length = bytes[at] | (bytes[at + 1] << 8);
    at += 2;
    if (at + length > bytes.length) throw Error('Truncated fast-path payload');
    const payload = bytes.subarray(at,at + length);
    if (fragments) fragments.accept(type,payload,fragment,receive);
    else receive(type,payload);
    at += length;
  }
}
