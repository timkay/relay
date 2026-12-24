// MS-RDPBCGR 2.2.9.2: legacy primary-surface commands. No compressed bitmap
// codecs are advertised: codec zero carries bottom-up BGRX pixels directly.
export class SurfaceCommands {
  constructor(size, event, acknowledge) {
    this.size = size;
    this.event = event;
    this.sendAcknowledgement = acknowledge;
    this.pending = [];
  }
  receive(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let at = 0, pixels = 0;
    const require = length => {
      if (at + length > bytes.length) throw Error('Truncated RDP surface command');
    };
    while (at < bytes.length) {
      require(2);
      const type = view.getUint16(at, true);
      if (type === 4) {
        require(8);
        const action = view.getUint16(at + 2, true), frame = view.getUint32(at + 4, true);
        if (action === 0) {
          if (this.frame !== undefined) throw Error('Overlapping RDP surface frames');
          this.frame = frame;
        } else if (action === 1) {
          if (this.frame !== frame) throw Error('RDP surface frame mismatch');
          if (this.pending.length >= 64) throw Error('RDP surface presentation backlog exceeds 64 frames');
          this.frame = undefined;
          this.pending.push(frame);
          this.event({stage:'graphics', message:{type:'end', frameId:frame}});
        } else throw Error('Invalid RDP surface frame action');
        at += 8;
        continue;
      }
      if (type !== 1 && type !== 6) throw Error('Unsupported RDP surface command ' + type);
      require(22);
      const left = view.getUint16(at + 2, true), top = view.getUint16(at + 4, true);
      const bpp = bytes[at + 10], flags = bytes[at + 11], codec = bytes[at + 13];
      const width = view.getUint16(at + 14, true), height = view.getUint16(at + 16, true);
      const length = view.getUint32(at + 18, true), header = 22 + (flags & 1 ? 24 : 0);
      const desktop = this.size();
      // Destination right/bottom are informational; the bitmap dimensions are
      // authoritative, as specified by Set/Stream Surface Bits.
      if (codec !== 0) throw Object.assign(Error('Unadvertised RDP surface bitmap codec ' + codec),
        {graphicsCodecUnsupported:true});
      if (bpp !== 32 || flags & ~1 || !width || !height ||
          width > 4096 || height > 4096 || left + width > desktop.width || top + height > desktop.height ||
          length !== width * height * 4 || (pixels += width * height) > 4096 * 4096)
        throw Error('Invalid RDP raw surface bitmap');
      require(header + length);
      const source = bytes.subarray(at + header, at + header + length), rgba = new Uint8Array(length);
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const input = ((height - y - 1) * width + x) * 4, output = (y * width + x) * 4;
          rgba[output] = source[input + 2]; rgba[output + 1] = source[input + 1];
          rgba[output + 2] = source[input]; rgba[output + 3] = 255;
        }
      }
      this.event({stage:'bitmap', rectangles:[{left, top, width, height, rgba}]});
      at += header + length;
    }
  }
  acknowledge(frameId) {
    if (this.pending[0] !== frameId) throw Error('Unexpected RDP surface presentation acknowledgement');
    this.pending.shift();
    this.sendAcknowledgement(frameId);
  }
}
