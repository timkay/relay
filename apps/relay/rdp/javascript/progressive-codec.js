(() => {
// MS-RDPEGFX progressive full-quality tiles, as emitted by GNOME's baseline
// encoder. RLGR1 entropy decoding, inverse quantization, 5/3 wavelets, YCbCr.
// Intermediate coefficients use signed 16-bit storage, matching the wire codec.
function rlgr1(bytes, count = 4096) {
  if (!bytes.length) throw Error('Empty progressive component');
  const result = new Int16Array(count);
  let bit = 0, out = 0, kp = 8, krp = 8;
  const read = width => {
    if (bit + width > bytes.length * 8) throw Error('Truncated progressive entropy stream');
    let value = 0;
    for (let end = bit + width; bit < end; bit++) value = value * 2 + ((bytes[bit >> 3] >> (7 - (bit & 7))) & 1);
    return value;
  };
  const rice = () => {
    const kr = krp >> 3;
    let quotient = 0;
    while (read(1)) if (++quotient > 65535) throw Error('Progressive entropy quotient exceeds limit');
    const value = (quotient << kr) + read(kr);
    krp = quotient === 0 ? Math.max(0,krp - 2) : quotient === 1 ? krp : Math.min(80,krp + quotient);
    if (value > 65535) throw Error('Progressive entropy value exceeds limit');
    return value;
  };
  while (out < count && bit < bytes.length * 8) {
    let k = kp >> 3;
    if (k) {
      let run = 0;
      while (read(1) === 0) {
        run += 1 << k; kp = Math.min(80,kp + 4); k = kp >> 3;
        // The final zero run may extend beyond the tile and needs no symbol.
        if (run >= count - out) return result;
      }
      run += read(k);
      if (run >= count - out) return result;
      const sign = read(1), value = rice() + 1;
      if (value > 32767) throw Error('Progressive coefficient exceeds signed range');
      out += run; result[out++] = sign ? -value : value;
      kp = Math.max(0,kp - 6);
    } else {
      const value = rice();
      kp = value === 0 ? Math.min(80,kp + 3) : Math.max(0,kp - 3);
      result[out++] = value & 1 ? -((value + 1) >> 1) : value >> 1;
    }
  }
  // The codec permits the final unrepresented coefficients to be zero.
  return result;
}

// Reconstruct an even sample, then interpolate the odd sample to its left.
// Read the stored Int16 values back so overflow wraps before interpolation.
function horizontalBand(data, low, high, temp, row, n) {
  for (let y = 0; y < n; y++) {
    temp[row] = data[low] - data[high];
    for (let x = 1; x < n; x++) {
      const at = row + 2 * x;
      temp[at] = data[low + x] - ((data[high + x - 1] + data[high + x] + 1) >> 1);
      temp[at - 1] = 2 * data[high + x - 1] + ((temp[at - 2] + temp[at]) >> 1);
    }
    row += 2 * n;
    low += n;
    high += n;
    temp[row - 1] = 2 * data[high - 1] + temp[row - 2];
  }
}

function inverseLevel(data, temp, offset, n) {
  const size = n * n, stride = n * 2;
  horizontalBand(data, offset + 3 * size, offset, temp, 0, n);
  horizontalBand(data, offset + size, offset + 2 * size, temp, 2 * size, n);

  // Process contiguous rows instead of walking the tile one column at a time.
  const band = 2 * size;
  for (let x = 0; x < stride; x++) data[offset + x] = temp[x] - temp[band + x];
  for (let y = 1; y < n; y++) {
    const low = y * stride, high = low + band;
    const row = offset + 2 * low;
    for (let x = 0; x < stride; x++) {
      const previous = temp[high - stride + x];
      data[row + x] = temp[low + x] - ((previous + temp[high + x] + 1) >> 1);
      data[row - stride + x] = 2 * previous + ((data[row - 2 * stride + x] + data[row + x]) >> 1);
    }
  }
  const last = offset + 4 * size - stride;
  for (let x = 0; x < stride; x++)
    data[last + x] = 2 * temp[4 * size - stride + x] + data[last - stride + x];
}

function inverseWavelet(coefficients, temp = new Int16Array(4096)) {
  inverseLevel(coefficients, temp, 3840, 8);
  inverseLevel(coefficients, temp, 3072, 16);
  inverseLevel(coefficients, temp, 0, 32);
  return coefficients;
}

function component(bytes, quant, temp) {
  const data = rlgr1(bytes);
  for (let i = 4033; i < 4096; i++) data[i] += data[i - 1];
  // Progressive quantizer order: LL3, HL3, LH3, HH3, HL2, LH2, HH2, HL1, LH1, HH1.
  const bands = [[0,1024,7],[1024,1024,8],[2048,1024,9],[3072,256,4],[3328,256,5],
    [3584,256,6],[3840,64,1],[3904,64,2],[3968,64,3],[4032,64,0]];
  for (const [start,length,index] of bands) {
    const shift = quant[index] - 1;
    if (shift < 0 || shift > 14) throw Error('Invalid progressive quantizer');
    for (let i = start; i < start + length; i++) data[i] <<= shift;
  }
  return inverseWavelet(data, temp);
}

function progressiveTiles(bytes, width, height) {
  const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const temp = new Int16Array(4096);
  const output = [];
  let at = 0, outputBytes = 0;
  while (at < bytes.length) {
    if (at + 6 > bytes.length) throw Error('Truncated progressive block');
    const type = view.getUint16(at,true), length = view.getUint32(at + 2,true), end = at + length;
    if (length < 6 || end > bytes.length) throw Error('Invalid progressive block size');
    if (type === 0xccc0) {
      if (length !== 12 || view.getUint32(at + 6,true) !== 0xcaccacca || view.getUint16(at + 10,true) !== 0x100)
        throw Error('Unsupported progressive synchronization');
    } else if (type === 0xccc3) {
      if (length !== 10 || view.getUint16(at + 7,true) !== 64 || bytes[at + 9] !== 0)
        throw Error('Unsupported progressive context');
    } else if (type === 0xccc1) {
      if (length !== 12) throw Error('Invalid progressive frame header');
    } else if (type === 0xccc2) {
      if (length !== 6) throw Error('Invalid progressive frame end');
    } else if (type === 0xccc4) {
      if (length < 18 || bytes[at + 6] !== 64 || bytes[at + 10] || bytes[at + 11])
        throw Error('Unsupported progressive region mode');
      const rectCount = view.getUint16(at + 7,true), quantCount = bytes[at + 9];
      const tileCount = view.getUint16(at + 12,true), tileBytes = view.getUint32(at + 14,true);
      let pos = at + 18;
      if (!rectCount || !quantCount || pos + rectCount * 8 + quantCount * 5 > end) throw Error('Invalid progressive region');
      const rects = [];
      for (let i = 0; i < rectCount; i++, pos += 8) {
        const x = view.getUint16(pos,true), y = view.getUint16(pos + 2,true);
        const w = view.getUint16(pos + 4,true), h = view.getUint16(pos + 6,true);
        if (!w || !h || x + w > width || y + h > height) throw Error('Progressive region outside surface');
        rects.push({x,y,right:x+w,bottom:y+h});
      }
      const quants = [];
      for (let i = 0; i < quantCount; i++) {
        const quant = [];
        for (let j = 0; j < 5; j++) { const value = bytes[pos++]; quant.push(value & 15,value >> 4); }
        quants.push(quant);
      }
      if (pos + tileBytes !== end) throw Error('Invalid progressive tile data size');
      for (let tile = 0; tile < tileCount; tile++) {
        if (pos + 22 > end || view.getUint16(pos,true) !== 0xccc5) throw Error('Unsupported progressive tile type');
        const tileLength = view.getUint32(pos + 2,true), tileEnd = pos + tileLength;
        if (tileLength < 22 || tileEnd > end || bytes[pos + 13] || view.getUint16(pos + 20,true))
          throw Error('Unsupported progressive tile flags or size');
        const x = view.getUint16(pos + 9,true) * 64, y = view.getUint16(pos + 11,true) * 64;
        if (x >= width || y >= height) throw Error('Progressive tile outside surface');
        let dataAt = pos + 22;
        const planes = [];
        for (let plane = 0; plane < 3; plane++) {
          const quant = quants[bytes[pos + 6 + plane]], length = view.getUint16(pos + 14 + plane * 2,true);
          if (!quant || dataAt + length > tileEnd) throw Error('Invalid progressive tile component');
          planes.push(component(bytes.subarray(dataAt,dataAt + length),quant, temp)); dataAt += length;
        }
        if (dataAt !== tileEnd) throw Error('Unexpected progressive tile data');
        const pixels = new Uint8ClampedArray(64 * 64 * 4);
        for (let i = 0; i < 4096; i++) {
          const Y = (planes[0][i] + 4096) * 65536, Cb = planes[1][i], Cr = planes[2][i];
          pixels[4*i] = Math.floor((Y + Cr * 91916) / 2097152);
          pixels[4*i+1] = Math.floor((Y - Cb * 22527 - Cr * 46819) / 2097152);
          pixels[4*i+2] = Math.floor((Y + Cb * 115992) / 2097152);
          pixels[4*i+3] = 255;
        }
        // Tiles include padding and pixels outside the damaged region. Emit
        // only intersections; repainting the rest can overwrite newer content.
        for (const rect of rects) {
          const left = Math.max(x,rect.x), top = Math.max(y,rect.y);
          const right = Math.min(x+64,rect.right), bottom = Math.min(y+64,rect.bottom);
          if (right <= left || bottom <= top) continue;
          const w = right-left, h = bottom-top;
          outputBytes += w*h*4;
          if (outputBytes > 64 * 1024 * 1024) throw Error('Progressive decoded update exceeds 64 MiB');
          let rgba;
          if (w === 64 && h === 64) {
            rgba = new Uint8Array(pixels.buffer);
          } else {
            rgba = new Uint8Array(w*h*4);
            for (let row = 0; row < h; row++) {
              const offset = ((top-y+row)*64+left-x)*4;
              rgba.set(pixels.subarray(offset,offset+w*4),row*w*4);
            }
          }
          output.push({left,top,width:w,height:h,rgba});
        }
        pos = tileEnd;
      }
      if (pos !== end) throw Error('Progressive tile count mismatch');
    } else throw Error('Unsupported progressive block 0x' + type.toString(16));
    at = end;
  }
  return output;
}

globalThis.RelayRdpProgressive = {rlgr1, inverseWavelet, progressiveTiles};
})();
