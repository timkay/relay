import { H264Decoder } from '../../../../js/nicotine/media/h264-decoder-linux.js';
import { uncroppedRdpPicture } from './rdp-h264-planes.js';

export class RdpGStreamerDecoder extends H264Decoder {
  prepare(bytes) { return uncroppedRdpPicture(bytes); }
  // AVC444 packs chroma in 16-row groups. Empty damage still updates the
  // decoder's references and preserves command and acknowledgement order.
  pictureRows(context, height) {
    const regions = context?.regions;
    if (!regions) return {top:0, bottom:height};
    if (!regions.length) return {top:0, bottom:0};
    const top = Math.floor(Math.min(...regions.map(rect => rect.top)) / 16) * 16;
    const bottom = Math.min(height, Math.ceil(Math.max(...regions.map(rect => rect.bottom)) / 16) * 16);
    return {top, bottom};
  }
}
