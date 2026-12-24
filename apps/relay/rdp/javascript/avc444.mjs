import {avc420Frame} from './avc420.mjs';

// MS-RDPEGFX 2.2.4.5/6: the same H.264 decoder receives both subframes in order.
// Index identifies the composition role, not a separate decoder or stream.
export function avc444Frame(bytes, width, height, codec) {
  if (![14,15].includes(codec) || bytes.length < 9 || bytes.length > 16 * 1024 * 1024)
    throw Error('Invalid RDP AVC444 payload');
  const info = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength).getUint32(0,true);
  const operation = info >>> 30, firstLength = info & 0x3fffffff;
  if (operation === 3 || operation === 2 && firstLength !== 0)
    throw Error('Invalid RDP AVC444 subframe selection');
  if (operation === 0) {
    if (firstLength < 5 || firstLength >= bytes.length - 4)
      throw Error('Invalid RDP AVC444 first subframe size');
    return {codec,operation,streams:[
      {index:0,...avc420Frame(bytes.subarray(4,4 + firstLength),width,height)},
      {index:1,...avc420Frame(bytes.subarray(4 + firstLength),width,height)},
    ]};
  }
  // A single view consumes the remaining payload. Only LC=0 uses its size
  // to split two concatenated AVC420 structures.
  if (operation === 1 && firstLength !== 0 && firstLength !== bytes.length - 4)
    throw Error('Invalid RDP AVC444 single subframe size');
  return {codec,operation,streams:[{index:operation === 2 ? 1 : 0,
    ...avc420Frame(bytes.subarray(4),width,height)}]};
}
