// MS-RDPBCGR pointer updates. The desktop bridge carries RGBA shapes; the local
// viewer positions its cursor, so server position updates never warp the mouse.
export const POINTER_CACHE_SIZE = 20;
export class PointerUpdates {
  constructor(announce) { this.announce = announce; this.cache = new Map(); }
  clear() { this.cache.clear(); }
  slow(bytes) {
    if (bytes.length < 4) throw Error('Truncated RDP pointer header');
    const type = bytes[0] | bytes[1] << 8;
    this.update(type, bytes.subarray(4));
  }
  fast(type, bytes) {
    if (type === 5 || type === 6) {
      if (bytes.length) throw Error('Invalid RDP system pointer length');
      this.announce({system:type === 5 ? 'none' : 'default'});
    } else this.update({8:3,9:6,10:7,11:8}[type], bytes);
  }
  update(type, bytes) {
    const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    if (type === 1) {
      if (bytes.length !== 4) throw Error('Invalid RDP system pointer');
      const systemCode = view.getUint32(0,true);
      this.announce({system:systemCode === 0 ? 'none' : 'default',systemCode});
    } else if (type === 3) {
      if (bytes.length !== 4) throw Error('Invalid RDP pointer position');
    } else if (type === 7) {
      if (bytes.length !== 2) throw Error('Invalid RDP cached pointer');
      const cursor = this.cache.get(view.getUint16(0,true));
      this.announce(cursor ?? {system:'default'});
    } else if (type === 6) this.color(bytes,24);
    else if (type === 8) {
      if (bytes.length < 2) throw Error('Truncated RDP pointer depth');
      this.color(bytes.subarray(2),view.getUint16(0,true));
    }
  }
  color(bytes, depth) {
    if (bytes.length < 14) throw Error('Truncated RDP color pointer');
    if (![1,16,24,32].includes(depth)) throw Error('Unsupported RDP pointer depth ' + depth);
    const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    const index = view.getUint16(0,true), x = view.getUint16(2,true), y = view.getUint16(4,true);
    const width = view.getUint16(6,true), height = view.getUint16(8,true);
    const andLength = view.getUint16(10,true), xorLength = view.getUint16(12,true);
    // The 96x96 Large Pointer capability uses the ordinary color/new format.
    // Both rows have 2-byte alignment.
    if (index >= POINTER_CACHE_SIZE || !width || !height || width > 96 || height > 96 || x >= width || y >= height) {
      // The enclosing update already delimits this shape. Discard it before
      // allocating pixels and prevent a later cache hit on the old shape.
      this.cache.delete(index);
      this.announce({system:'default'});
      return;
    }
    const xorStride = Math.ceil(width * depth / 16) * 2, andStride = Math.ceil(width / 16) * 2;
    const size = 14 + xorLength + andLength;
    if (xorLength !== xorStride * height ||
        (andLength !== andStride * height && !(depth === 32 && andLength === 0)) ||
        (bytes.length !== size && bytes.length !== size + 1))
      throw Error('Invalid RDP pointer mask lengths');
    const pixels = new Uint8Array(width * height * 4);
    for (let row = 0; row < height; row++) {
      const xorRow = 14 + (height - row - 1) * xorStride;
      const andRow = 14 + xorLength + (height - row - 1) * andStride;
      for (let column = 0; column < width; column++) {
        const mask = 128 >> (column & 7);
        const transparent = andLength && (bytes[andRow + (column >> 3)] & mask);
        const at = xorRow + column * (depth / 8);
        let red, green, blue, alpha = 255;
        if (depth === 1) {
          red = green = blue = bytes[xorRow + (column >> 3)] & mask ? 255 : 0;
        } else if (depth === 16) {
          const color = view.getUint16(at,true); // Pointer RGB555, not desktop RGB565.
          const expand = value => (value << 3) | (value >> 2);
          red = expand((color >> 10) & 31); green = expand((color >> 5) & 31); blue = expand(color & 31);
        } else {
          blue = bytes[at]; green = bytes[at + 1]; red = bytes[at + 2];
          if (depth === 32) alpha = bytes[at + 3];
        }
        if (transparent) {
          if (red === 0 && green === 0 && blue === 0) alpha = 0;
          else if (red === 255 && green === 255 && blue === 255 && alpha === 255) {
            // CSS cursors cannot invert the desktop beneath a pixel. Use the
            // same visible black/white checkerboard convention as FreeRDP.
            red = green = blue = (column + row) & 1 ? 0 : 255;
          } else if (depth !== 32) alpha = 0;
        }
        pixels.set([red,green,blue,alpha],(row * width + column) * 4);
      }
    }
    const cursor = {width,height,x,y,pixels};
    this.cache.set(index,cursor);
    this.announce(cursor);
  }
}
