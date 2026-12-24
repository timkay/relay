// RFB clipboard extension shared by the viewer and the RDP bridge.
(() => {
  const {size, image} = globalThis.NicotineClipboardImage;
  function packet(value, pixels, offset) {
    const length = Math.min(65536, pixels.length - offset), bytes = new Uint8Array(24 + length), view = new DataView(bytes.buffer);
    bytes[0] = 249; view.setUint32(4, value.width); view.setUint32(8, value.height);
    view.setUint32(12, pixels.length); view.setUint32(16, offset); view.setUint32(20, length);
    bytes.set(pixels.subarray(offset, offset + length), 24);
    return bytes;
  }
  class Receiver {
    reset() { this.pixels = null; this.offset = 0; }
    receive(bytes) {
      if (bytes.length < 24) throw Error('Invalid clipboard image packet');
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const width = view.getUint32(4), height = view.getUint32(8), total = view.getUint32(12);
      const offset = view.getUint32(16), length = view.getUint32(20);
      if (!size(width, height) || total !== width * height * 4 || !length || length > 65536 ||
          offset + length > total || bytes.length !== 24 + length) throw Error('Invalid clipboard image packet');
      if (!offset) { this.pixels = new Uint8Array(total); this.width = width; this.height = height; this.offset = 0; }
      if (!this.pixels || offset !== this.offset || width !== this.width || height !== this.height) throw Error('Out-of-order clipboard image');
      this.pixels.set(bytes.subarray(24), offset); this.offset += length;
      if (this.offset !== total) return null;
      const value = image(width, height, this.pixels); this.reset(); return value;
    }
  }
  globalThis.RelayClipboardPackets = {packet, Receiver};
})();
