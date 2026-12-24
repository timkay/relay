// Apple can use standard HEVC RTP or its DONL-bearing variant. Determine the
// layout from a structurally complete aggregate, separately for each source.
(() => {
  class VideoPackets {
    constructor(picture, recover, announce) {
      this.picture = picture; this.recover = recover; this.announce = announce; this.sources = new Map();
      this.markers = this.pictures = this.gaps = 0; this.types = new Set();
      this.skipped = this.late = this.fullWindowGaps = 0;
      this.payloadTypes = new Set();
    }
    acceptsPayload(type) { return type === 100; }
    unitType(unit) { return unit[0] >> 1 & 63; }
    isPicture(unit) { return this.unitType(unit) <= 31; }
    isParameter(unit) { const type = this.unitType(unit); return type >= 32 && type <= 34; }
    receive(packet) {
      this.payloadTypes.add(packet.type);
      if (!this.acceptsPayload(packet.type)) return;
      if (packet.marker) this.markers++;
      let source = this.sources.get(packet.source);
      if (!source) {
        if (this.sources.size >= 8) throw Error('Too many video sources');
        source = {expected: packet.sequence, packets: new Map(), parameters: new Map(), units: [], size: 0};
        this.sources.set(packet.source, source);
      }
      if (packet.sequence < source.expected) { this.late++; return; }
      // The arriving packet may fill the hole even when the window is full.
      source.packets.set(packet.sequence, packet);
      if (source.packets.size > 128 && !source.packets.has(source.expected)) {
        this.fullWindowGaps++;
        this.gap(source, packet.source);
      }
      this.drain(source, packet.source);
    }
    drain(source, id) {
      // A different missing sequence gets its own reordering interval.
      if (source.timer && source.packets.has(source.expected)) {
        clearTimeout(source.timer);
        source.timer = null;
      }
      while (source.packets.has(source.expected)) {
        const packet = source.packets.get(source.expected++);
        source.packets.delete(packet.sequence);
        if (source.timestamp !== packet.timestamp) {
          if (source.units.some(unit => this.isPicture(unit)) || source.fragment) this.recover(id);
          // Parameter sets can precede the picture on separate timestamps.
          source.units = source.units.filter(unit => !this.isPicture(unit));
          source.size = source.units.reduce((size, unit) => size + unit.length, 0);
          source.fragment = null; source.timestamp = packet.timestamp; source.damaged = false;
        }
        this.payload(source, packet);
        if (packet.marker && !source.fragment && !source.damaged && source.units.some(unit => this.isPicture(unit))) {
          this.pictures++;
          this.picture({source: id, timestamp: packet.timestamp, units: [...source.parameters.values(), ...source.units]});
          source.units = []; source.size = 0;
        }
      }
      if (!source.packets.size) { clearTimeout(source.timer); source.timer = null; }
      else if (!source.timer) source.timer = setTimeout(() => {
        source.timer = null; this.gap(source, id); this.drain(source, id);
      }, 25);
    }
    gap(source, id) {
      this.gaps++;
      source.units = []; source.size = 0; source.fragment = null;
      source.damaged = true;
      const next = Math.min(...source.packets.keys());
      this.skipped += next - source.expected;
      source.expected = next;
      this.recover(id);
    }
    add(source, unit) {
      const type = this.unitType(unit);
      this.types.add(type);
      if (this.isParameter(unit)) {
        if (unit.length > 65535) throw Error('Oversized video parameter set');
        source.parameters.set(type, unit);
      }
      source.size += unit.length;
      if (source.size > 16 * 1024 * 1024 || source.units.length >= 512) throw Error('Video picture exceeds limit');
      source.units.push(unit);
    }
    payload(source, packet) {
      const bytes = packet.payload;
      if (bytes.length < 2 || bytes[0] & 128 || !(bytes[1] & 7)) throw Error('Invalid HEVC RTP payload');
      const type = bytes[0] >> 1 & 63;
      const add = unit => this.add(source, unit);
      if (type !== 48 && source.donl === undefined) { this.recover(packet.source); source.damaged = true; return; }
      if (type < 48) {
        if (!source.donl) add(bytes.slice());
        else {
          if (bytes.length < 4) throw Error('Truncated HEVC NAL');
          const unit = new Uint8Array(bytes.length - 2);
          unit.set(bytes.subarray(0, 2)); unit.set(bytes.subarray(4), 2); add(unit);
        }
      } else if (type === 48) {
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
        const parse = offset => {
          const units = [];
          while (offset < bytes.length) {
            if (offset + 2 > bytes.length) return null;
            const length = view.getUint16(offset); offset += 2;
            if (!length && offset === bytes.length) break;
            if (length < 2 || offset + length > bytes.length || bytes[offset] & 128 ||
                !(bytes[offset + 1] & 7) || (bytes[offset] >> 1 & 63) >= 48) return null;
            units.push(bytes.subarray(offset, offset + length)); offset += length;
          }
          return units.length ? units : null;
        };
        let units;
        if (source.donl === undefined) {
          const standard = parse(2), apple = parse(4);
          if (!!standard === !!apple) throw Error('Ambiguous HEVC aggregation layout');
          source.donl = !!apple; units = apple || standard;
          this.announce?.(source.donl ? 'HEVC RTP with DONL' : 'HEVC RTP without DONL');
        } else units = parse(source.donl ? 4 : 2);
        if (!units) throw Error('Invalid HEVC aggregation');
        for (const unit of units) add(unit.slice());
      } else if (type === 49) {
        const offset = source.donl ? 5 : 3;
        if (bytes.length <= offset) throw Error('Truncated HEVC fragment');
        const start = !!(bytes[2] & 128), end = !!(bytes[2] & 64), kind = bytes[2] & 63;
        const order = source.donl ? bytes[3] * 256 + bytes[4] : packet.timestamp;
        if (start) source.fragment = {order, kind, parts: [new Uint8Array([(bytes[0] & 129) | kind << 1, bytes[1]])], size: 2};
        const fragment = source.fragment;
        if (!fragment || fragment.order !== order || fragment.kind !== kind) { this.recover(packet.source); source.fragment = null; source.damaged = true; return; }
        fragment.size += bytes.length - offset;
        if (fragment.size > 16 * 1024 * 1024) throw Error('HEVC fragment exceeds limit');
        fragment.parts.push(bytes.subarray(offset));
        if (end) {
          add(window.RelayApple.join(...fragment.parts)); source.fragment = null;
        }
      } else throw Error('Unsupported HEVC RTP payload type');
    }
    close() { for (const source of this.sources.values()) clearTimeout(source.timer); this.sources.clear(); }
  }
  window.RelayApple.VideoPackets = VideoPackets;
})();
