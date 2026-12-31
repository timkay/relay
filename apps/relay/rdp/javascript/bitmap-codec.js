(() => {
// Baseline RGB565 updates. Wire order is bottom-up; callers receive top-down RGBA.
// MS-RDPBCGR 2.2.9.1.1.3.1.2 and 3.1.9. No DOM or native dependencies.
function dimensions(width, height) {
  if (![width, height].every(value => Number.isInteger(value) && value > 0 && value <= 4096))
    throw Error('Invalid RDP bitmap dimensions');
}

function decodeRle16(bytes, width, height) {
  dimensions(width, height);
  const pixels = new Uint16Array(width * height);
  let source = 0, destination = 0, foreground = 0xffff;
  let previousBackground = false, firstRow = true;
  function byte() {
    if (source >= bytes.length) throw Error('Truncated RDP bitmap run');
    return bytes[source++];
  }
  function word() { return byte() | (byte() << 8); }
  function emit(color) {
    if (destination >= pixels.length) throw Error('RDP bitmap run exceeds dimensions');
    pixels[destination++] = color;
  }
  function background() { return destination < width ? 0 : pixels[destination - width]; }
  function maskPixels(mask, count) {
    for (let bit = 0; bit < count; bit++) emit(background() ^ ((mask & (1 << bit)) ? foreground : 0));
  }
  while (source < bytes.length) {
    if (firstRow && destination >= width) {
      firstRow = false;
      previousBackground = false;
    }
    const header = byte();
    const code = header < 0xc0 ? header >> 5 : header < 0xf0 ? header >> 4 : header;
    const imageMask = code === 2 || code === 13;
    let count;
    if (header < 0xf0) {
      const mask = header < 0xc0 ? 31 : 15;
      count = header & mask;
      count = imageMask ? (count ? count * 8 : byte() + 1) : (count || byte() + mask + 1);
    } else if (code <= 0xf8) {
      count = word();
    } else {
      count = code === 0xf9 || code === 0xfa ? 8 : 1;
    }
    if (!count) throw Error('Empty RDP bitmap run');
    const kind = ({0xf0:0, 0xf1:1, 0xf2:2, 0xf3:3, 0xf4:4, 0xf6:12, 0xf7:13, 0xf8:14})[code] ?? code;
    const outputCount = kind === 14 ? count * 2 : count;
    if (outputCount > pixels.length - destination) throw Error('RDP bitmap run exceeds dimensions');
    if (kind === 0) {
      if (previousBackground) { emit(background() ^ foreground); count--; }
      while (count--) emit(background());
      previousBackground = true;
      continue;
    }
    previousBackground = false;
    if (kind === 12 || kind === 13) foreground = word();
    if (kind === 1 || kind === 12) {
      while (count--) emit(background() ^ foreground);
    } else if (kind === 2 || kind === 13) {
      while (count > 0) {
        const bits = Math.min(count, 8);
        maskPixels(byte(), bits);
        count -= bits;
      }
    } else if (kind === 3) {
      const color = word();
      while (count--) emit(color);
    } else if (kind === 4) {
      // Literal runs are contiguous little-endian words. The output limit
      // was checked above. Validate the entire input before copying.
      const end = source + count * 2;
      if (end > bytes.length) throw Error('Truncated RDP bitmap run');
      for (let i = source; i < end; i += 2)
        pixels[destination++] = bytes[i] | (bytes[i + 1] << 8);
      source = end;
    } else if (kind === 14) {
      const first = word(), second = word();
      while (count--) { emit(first); emit(second); }
    } else if (kind === 0xf9 || kind === 0xfa) {
      maskPixels(kind === 0xf9 ? 3 : 5, 8);
    } else if (kind === 0xfd || kind === 0xfe) {
      emit(kind === 0xfd ? 0xffff : 0);
    } else throw Error('Unsupported RDP bitmap run 0x' + code.toString(16));
  }
  if (destination !== pixels.length) throw Error('Incomplete RDP bitmap');
  return pixels;
}

function bitmapUpdate(bytes, desktopWidth, desktopHeight) {
  dimensions(desktopWidth, desktopHeight);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 4 || view.getUint16(0, true) !== 1) throw Error('Expected bitmap update');
  const count = view.getUint16(2, true), rectangles = [];
  let at = 4, decodedPixels = 0;
  for (let index = 0; index < count; index++) {
    if (at + 18 > bytes.length) throw Error('Truncated bitmap rectangle');
    const values = Array.from({length:9}, (_, i) => view.getUint16(at + i * 2, true));
    const [left, top, right, bottom, width, height, bpp, flags, length] = values;
    dimensions(width, height);
    decodedPixels += width * height;
    if (decodedPixels > 4096 * 4096) throw Error('Bitmap update exceeds allocation limit');
    if (bpp !== 16 || (flags & ~0x401) || right < left || bottom < top ||
        right >= desktopWidth || bottom >= desktopHeight || right - left + 1 > width || bottom - top + 1 > height)
      throw Error('Invalid RGB565 bitmap rectangle');
    at += 18;
    if (at + length > bytes.length) throw Error('Truncated bitmap pixels');
    let data = bytes.subarray(at, at + length), pixels;
    at += length;
    if (flags & 1) {
      if (!(flags & 0x400)) {
        if (data.length < 8) throw Error('Missing bitmap compression header');
        const header = new DataView(data.buffer, data.byteOffset, data.byteLength);
        if (header.getUint16(0, true) !== 0 || header.getUint16(2, true) !== data.length - 8 ||
            header.getUint16(4, true) !== width * 2 || header.getUint16(6, true) !== width * height * 2)
          throw Error('Invalid bitmap compression header');
        data = data.subarray(8);
      }
      pixels = decodeRle16(data, width, height);
    } else {
      if (flags) throw Error('Compression flag without compression');
      const stride = (width * 2 + 3) & ~3;
      if (data.length !== stride * height) throw Error('Invalid uncompressed bitmap length');
      pixels = new Uint16Array(width * height);
      const raw = new DataView(data.buffer, data.byteOffset, data.byteLength);
      for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) pixels[y * width + x] = raw.getUint16(y * stride + x * 2, true);
    }
    const drawWidth = right - left + 1, drawHeight = bottom - top + 1;
    const rgba = new Uint8Array(drawWidth * drawHeight * 4);
    for (let y = 0; y < drawHeight; y++) {
      for (let x = 0; x < drawWidth; x++) {
        const color = pixels[(height - 1 - y) * width + x], offset = (y * drawWidth + x) * 4;
        const red = color >> 11, green = (color >> 5) & 63, blue = color & 31;
        rgba[offset] = (red << 3) | (red >> 2);
        rgba[offset + 1] = (green << 2) | (green >> 4);
        rgba[offset + 2] = (blue << 3) | (blue >> 2);
        rgba[offset + 3] = 255;
      }
    }
    rectangles.push({left, top, width:drawWidth, height:drawHeight, rgba});
  }
  if (at !== bytes.length) throw Error('Trailing bitmap update bytes');
  return rectangles;
}

globalThis.RelayRdpBitmap = {decodeRle16, bitmapUpdate};
})();
