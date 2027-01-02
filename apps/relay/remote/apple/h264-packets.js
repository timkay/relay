// RFC 6184 single NAL, STAP and FU packets, plus Apple's avcC announcement.
// Reordering, bounded assembly and loss recovery are shared with HEVC.
(() => {
  class H264Packets extends window.RelayApple.VideoPackets {
    constructor(...args) {
      super(...args);
      this.idr = {single:0, aggregate:0, fragmentStarts:0, fragmentEnds:0,
        fragmentMiddle:0, completePictures:0};
    }
    receive(packet) {
      if (this.acceptsPayload(packet.type)) {
        const bytes = packet.payload;
        const type = bytes[0] & 31;
        if (type === 5) this.idr.single++;
        if ((type === 28 || type === 29) && bytes.length > 2 && (bytes[1] & 31) === 5) {
          if (bytes[1] & 128) this.idr.fragmentStarts++;
          else if (bytes[1] & 64) this.idr.fragmentEnds++;
          else this.idr.fragmentMiddle++;
        }
      }
      super.receive(packet);
    }
    // Apple assigns payload type 123 to the selected H.264 bank (HEVC is 100).
    acceptsPayload(type) { return type === 123; }
    unitType(unit) { return unit[0] & 31; }
    isPicture(unit) { const type = this.unitType(unit); return type >= 1 && type <= 5; }
    isParameter(unit) { const type = this.unitType(unit); return type === 7 || type === 8; }
    payload(source, packet) {
      const bytes = packet.payload;
      if (bytes[0] === 0x92) { this.configuration(source, bytes); return; }
      if (bytes.length < 2 || bytes[0] & 128) throw Error('Invalid H.264 RTP payload');
      const type = bytes[0] & 31;
      if (type >= 1 && type <= 23) {
        this.add(source, bytes.slice());
      } else if (type === 24 || type === 25) {
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
        const parse = start => {
          const units = [];
          for (let offset = start; offset < bytes.length;) {
            if (offset + 2 > bytes.length) return null;
            const length = view.getUint16(offset); offset += 2;
            if (!length || offset + length > bytes.length || bytes[offset] & 128 ||
                !(bytes[offset] & 31) || (bytes[offset] & 31) >= 24) return null;
            units.push(bytes.subarray(offset, offset + length)); offset += length;
          }
          return units.length ? units : null;
        };
        const units = type === 25 ? parse(3) : parse(1) || parse(3);
        if (!units) throw Error('Invalid H.264 aggregation');
        for (const unit of units) {
          if (this.unitType(unit) === 5) this.idr.aggregate++;
          this.add(source, unit.slice());
        }
      } else if (type === 28 || type === 29) {
        const offset = type === 29 ? 4 : 2;
        if (bytes.length <= offset || bytes[1] & 32) throw Error('Invalid H.264 fragment');
        const start = !!(bytes[1] & 128), end = !!(bytes[1] & 64), kind = bytes[1] & 31;
        if (!kind || kind >= 24 || start && end) throw Error('Invalid H.264 fragment flags');
        if (start) source.fragment = {kind, parts: [new Uint8Array([(bytes[0] & 224) | kind])], size: 1};
        const fragment = source.fragment;
        if (!fragment || fragment.kind !== kind) {
          this.recover(packet.source); source.fragment = null; source.damaged = true; return;
        }
        fragment.size += bytes.length - offset;
        if (fragment.size > 16 * 1024 * 1024) throw Error('H.264 fragment exceeds limit');
        fragment.parts.push(bytes.subarray(offset));
        if (end) { this.add(source, window.RelayApple.join(...fragment.parts)); source.fragment = null; }
      } else throw Error('Unsupported H.264 RTP payload type');
    }
    configuration(source, bytes) {
      // The Apple wrapper contains an ISO BMFF sample entry. Locate a bounded
      // avcC box, then validate every length and NAL type before accepting it.
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
      for (let box = 1; box + 15 <= bytes.length; box++) {
        if (view.getUint32(box + 4) !== 0x61766343) continue; // avcC
        const length = view.getUint32(box), end = box + length;
        if (length < 15 || end > bytes.length || bytes[box + 8] !== 1) continue;
        let offset = box + 13;
        const count = bytes[offset++] & 31;
        const units = [];
        const read = (count, type) => {
          for (let index = 0; index < count; index++) {
            if (offset + 2 > end) throw Error('Truncated H.264 configuration');
            const size = view.getUint16(offset); offset += 2;
            if (!size || offset + size > end || bytes[offset] & 128 || (bytes[offset] & 31) !== type) {
              throw Error('Invalid H.264 configuration NAL');
            }
            units.push(bytes.slice(offset, offset + size)); offset += size;
          }
        };
        read(count, 7);
        if (offset >= end) throw Error('Missing H.264 picture parameters');
        read(bytes[offset++], 8);
        for (const unit of units) this.add(source, unit);
        this.announce?.('H.264 RTP, avcC parameter sets');
        return;
      }
      throw Error('Missing Apple H.264 configuration');
    }
  }
  window.RelayApple.H264Packets = H264Packets;
})();
